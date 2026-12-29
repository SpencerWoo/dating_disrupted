import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createApp } from '../server/app.js';
import { createDating } from '../server/dating.js';
import { openDatabase } from '../server/database.js';
import { seedTestAccounts } from '../server/seed.js';
import { eraseAccount } from '../server/accounts.js';

const queue='/api/admin/cases';
async function setup(t,options={}) {
  const store=openDatabase(':memory:'),{db}=store;
  t.after(()=>store.close());
  let now=Date.now();
  const dating=createDating(store,{now:()=>now});
  const add=name=>store.upsertGoogleUser({sub:'google-'+name,given_name:name,email:name+'@example.test'}).id;
  const admin=add('Mod'),a=add('Robin'),b=add('Logan'),c=add('Sam');
  const config={origin:'https://example.test',production:true,adminSubjects:['google-Mod'],...options};
  const server=createApp({store,dating,config,google:{configured:false}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>{server.close(done);server.closeAllConnections();}));
  const base='http://127.0.0.1:'+server.address().port;
  const as=id=>{
    const session=id&&store.createSession(id);
    const headers=session?{cookie:'dd_session='+session.token,origin:config.origin,
      'x-csrf-token':session.csrfToken,'content-type':'application/json'}:{};
    const get=url=>fetch(base+url,{headers,redirect:'manual'});
    const post=(url,body,overrides={})=>fetch(base+url,{
      method:'POST',headers:{...headers,...overrides},body:JSON.stringify(body),
    });
    async function read(url) {
      const response=await get(url);
      assert.equal(response.status,200);
      assert.match(response.headers.get('cache-control'),/no-store/);
      return response.json();
    }
    return {get,post,read};
  };
  const report=(reporter=a,subject=b)=>{
    const id=randomUUID();
    db.prepare('INSERT INTO safety_reports VALUES(?,?,?,?,?,?)')
      .run(id,reporter,subject,'Harassment','Private details <b>test</b>',now);
    return queue+'/report/'+id;
  };
  const pair=(left,right)=>{
    const id=randomUUID();
    db.prepare("INSERT INTO matches VALUES(?,?,?,'matched',?,?)").run(id,...[left,right].sort(),now,now);
    return id;
  };
  return {store,db,dating,admin,a,b,c,as,report,pair,add,advance:n=>{now+=n;}};
}
const reason='Review decision';
const resolve={action:'resolve',reason,revision:0};

test('moderation is closed by default and test identities cannot be enabled as production reviewers',async t=>{
  const {as,db,store,admin,dating}=await setup(t,{adminSubjects:['Mod@example.test','local-test:alex']});
  seedTestAccounts(store,dating);
  const alex=db.prepare("SELECT id FROM users WHERE google_sub='local-test:alex'").get().id;
  for(const path of ['/admin',queue,queue+'/report/test']) {
    assert.equal((await as(null).get(path)).status,401);
    for(const id of [admin,alex]) assert.equal((await as(id).get(path)).status,403);
  }
});

test('local Alex can review only sample disputes, projected down to the conflicting logistics',async t=>{
  const {as,db,store,admin,dating,report}=await setup(t,{production:false,enableTestAccounts:true});
  const real=report();
  seedTestAccounts(store,dating);
  const alex=db.prepare("SELECT id FROM users WHERE google_sub='local-test:alex'").get().id;
  const local=as(alex), moderator=as(admin);
  assert.equal((await local.get('/admin')).status,200);
  assert.equal((await local.get(real)).status,404);
  assert.equal((await local.post(real,resolve)).status,404);
  const cases=await local.read(queue);
  assert.equal(cases.testing,true);
  const conflict=cases.items.find(item=>item.type==='dispute'&&[item.firstName,item.secondName].includes('Yara'));
  assert.ok(conflict);
  const url=queue+'/dispute/'+conflict.id;
  assert.equal((await moderator.get(url)).status,404);
  assert.deepEqual((await moderator.read(queue)).counts,{open:1,resolved:0,suspended:0});
  const review=await local.read(url);
  assert.ok(review.conflicts.some(row=>row.key==='attendance'&&row.self==='met'&&row.other==='did-not-meet'));
  assert.doesNotMatch(JSON.stringify(review),/chemical|chemistry|respectful|enjoyment|private to this account|@example|notes|traits|photoAccurate/);
  const before=db.prepare('SELECT * FROM feedback WHERE date_id=?').all(conflict.id);
  assert.equal((await local.post(url,resolve)).status,200);
  assert.equal((await local.read(url)).status,'resolved');
  assert.deepEqual(db.prepare('SELECT * FROM feedback WHERE date_id=?').all(conflict.id),before);
});

test('private reports require an independent moderator, CSRF, valid reasons and a current case revision',async t=>{
  const {as,admin,a,b,report}=await setup(t);
  const cases=as(admin), path=report(), own=report(b,admin);
  assert.equal((await cases.get(own)).status,404);
  assert.equal((await cases.post(own,resolve)).status,404);
  assert.equal((await as(a).post(path,resolve)).status,403);
  assert.equal((await cases.post(path,resolve,{origin:'https://other.test'})).status,403);
  assert.equal((await cases.post(path,resolve,{'x-csrf-token':''})).status,403);
  assert.equal((await cases.post(path,{...resolve,reason:' '})).status,400);
  assert.equal((await cases.post(path,{...resolve,fraud:true})).status,400);
  const item=await cases.read(path);
  assert.match(item.details,/Private details/);
  assert.equal(item.members[0].name,'Logan');
  assert.equal(item.members[1].canSuspend,false);
  assert.doesNotMatch(JSON.stringify(await cases.read(queue)),/Private details|@example/);
  assert.equal((await cases.post(path,resolve)).status,200);
  assert.equal((await cases.post(path,resolve)).status,409);
  assert.equal((await cases.post(path,{...resolve,action:'reopen'})).status,409);
  const reviewed=await cases.read(path);
  assert.equal(reviewed.status,'resolved');
  assert.equal(reviewed.history[0].reason,reason);
  assert.equal((await cases.post(path,{...resolve,action:'reopen',revision:reviewed.revision})).status,200);
  assert.equal((await cases.read(path)).status,'open');
  assert.doesNotMatch(JSON.stringify(await as(b).read('/api/state')),/Private details|Review decision/);
});

test('suspension revokes every session, closes connections, removes plans and alerts the partner without assigning fault',async t=>{
  const {as,admin,db,a,b,c,report,dating,pair,advance,add}=await setup(t);
  const path=report(), adminClient=as(admin), first=as(b),second=as(b);
  const m=pair(b,c),extra=add('Max'), other=pair(extra,b);
  const plan={startsAt:new Date(dating.now()+3600000).toISOString(),endsAt:new Date(dating.now()+7200000).toISOString(),
    activity:'Coffee',place:'Cafe',timeZone:'America/New_York'};
  const date=dating.propose(b,m,plan);
  dating.respond(c,date.id,{action:'accept'});
  const proposal=dating.propose(b,other,plan);
  db.prepare('INSERT INTO pool_entries VALUES(?,?,0)').run(m,dating.now());
  const suspend={action:'suspend',subjectId:b,reason,revision:0};
  for(const id of [a,c,admin]) assert.equal((await adminClient.post(path,{...suspend,subjectId:id})).status,403);
  assert.deepEqual(await (await adminClient.post(path,suspend)).json(),{ok:true,alerts:null});
  assert.equal((await first.get('/api/me')).status,401);
  assert.equal((await second.get('/api/account')).status,401);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id=?').get(b).n,0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pool_entries WHERE match_id=?').get(m).n,0);
  assert.equal(db.prepare('SELECT status FROM dates WHERE id=?').get(date.id).status,'voided');
  assert.equal(db.prepare('SELECT status FROM dates WHERE id=?').get(proposal.id).status,'withdrawn');
  const partner=await as(c).read('/api/state');
  assert.deepEqual(partner.matches,[]);
  assert.ok(partner.alerts.some(x=>x.kind==='cancelled'&&x.label===String(date.startsAt)));
  assert.doesNotMatch(JSON.stringify(partner),/Review decision|suspension|Private details/);
  assert.equal((await as(b).get('/api/state')).status,401);
  advance(7200001);
  assert.deepEqual(dating.state(c).pendingFeedback,[]);
  const suspended=await adminClient.read(queue+'?status=suspended');
  assert.equal(suspended.items.length,1);
  const restore=queue+'/suspension/'+suspended.items[0].id;
  assert.equal((await adminClient.post(restore,{action:'restore',reason,revision:0})).status,200);
  assert.equal((await adminClient.post(restore,{action:'restore',reason,revision:0})).status,404);
  assert.equal((await first.get('/api/me')).status,401);
  assert.equal((await as(b).get('/api/me')).status,200);
  assert.deepEqual(dating.matches(c),[]);
});

test('explicit fraud alerts reach only actual replies, once per person, even across equal timestamps',async t=>{
  const {as,admin,db,a,b,c,report,pair,add,dating}=await setup(t);
  const path=report(), reviewer=as(admin), other=add('Dee');
  const left=pair(a,b),right=pair(b,c),oneWay=pair(b,other);
  const send=(m,user)=>db.prepare('INSERT INTO messages VALUES(?,?,?,?,?)').run(randomUUID(),m,user,'Hello',dating.now());
  send(left,b);send(left,a);send(left,a);
  send(right,c);send(right,b);send(oneWay,b);
  const action={action:'suspend',subjectId:b,reason,revision:0,fraud:true};
  assert.equal((await reviewer.post(path,{...action,fraud:'false'})).status,400);
  assert.deepEqual(await (await reviewer.post(path,action)).json(),{ok:true,alerts:1});
  assert.equal((await reviewer.post(path,action)).status,409);
  const rows=db.prepare("SELECT * FROM account_alerts WHERE kind='fraud'").all();
  assert.equal(rows.length,1);
  assert.equal(rows[0].user_id,a);
  assert.equal(rows[0].label,'Logan');
  assert.equal((await reviewer.read(path)).history[0].alerts,1);
});

test('deleting a reported profile preserves the warning recipients without retaining messages or names',async t=>{
  const {as,db,admin,a,b,report,dating,pair}=await setup(t);
  const path=report(),reviewer=as(admin);
  const match=pair(a,b);
  for(const id of [b,a]) db.prepare('INSERT INTO messages VALUES(?,?,?,?,?)').run(randomUUID(),match,id,'Hi',dating.now());
  eraseAccount(db,b,dating.now());
  assert.equal(db.prepare('SELECT count(*) AS n FROM messages').get().n,0);
  assert.deepEqual({...db.prepare('SELECT * FROM review_respondents').get()},{subject_id:b,user_id:a});
  const item=await reviewer.read(path);
  assert.equal(item.members[0].name,'Deleted member');
  const review=await reviewer.post(path,{action:'suspend',subjectId:b,reason,revision:0,fraud:true});
  assert.deepEqual(await review.json(),{ok:true,alerts:1});
  assert.ok(db.prepare('SELECT 1 FROM account_suspensions WHERE user_id=?').get(b));
  assert.equal(db.prepare("SELECT label FROM account_alerts WHERE kind='fraud' AND user_id=?").get(a).label,b);
  assert.equal(db.prepare('SELECT count(*) AS n FROM review_respondents').get().n,0);
});

test('closing the last open report or deleting a recipient releases the last warning references',async t=>{
  const {as,db,admin,a,b,c,report,dating,pair}=await setup(t);
  const reviewer=as(admin),one=report(a,b),two=report(c,b);
  for(const user of [a,c]) {
    const match=pair(user,b);
    for(const id of [b,user]) db.prepare('INSERT INTO messages VALUES(?,?,?,?,?)').run(randomUUID(),match,id,'Hi',dating.now());
  }
  const rows=()=>db.prepare('SELECT count(*) AS n FROM review_respondents').get().n;
  eraseAccount(db,b,dating.now());
  assert.equal(rows(),2);
  eraseAccount(db,c,dating.now());
  assert.equal(rows(),1);
  assert.equal((await reviewer.post(one,resolve)).status,200);
  assert.equal(rows(),1);
  assert.equal((await reviewer.post(two,resolve)).status,200);
  assert.equal(rows(),0);
});

test('local moderators can suspend a reported account while preserving blocks and closing introductions',async t=>{
  const {as,db,store,dating}=await setup(t,{production:false,enableTestAccounts:true});
  seedTestAccounts(store,dating);
  const testId=name=>db.prepare('SELECT id FROM users WHERE google_sub=?').get('local-test:'+name).id;
  const alex=testId('alex'), maya=testId('maya'), theo=testId('theo'), jordan=testId('jordan');
  const client=as(alex);
  assert.ok(dating.discover(alex).some(p=>p.id===maya));
  dating.report(theo,maya,{reason:'Safety concern'});
  dating.vote(alex,maya,'profile',2);
  const item=(await client.read(queue)).items.find(i=>i.type==='report'&&i.firstName==='Maya');
  const url=queue+'/report/'+item.id;
  assert.equal((await client.post(url,{action:'suspend',subjectId:maya,reason,revision:0})).status,200);
  assert.equal((await as(maya).post('/dev/login',{userId:maya})).status,403);
  for(const viewer of [alex,jordan]) {
    assert.ok(!dating.discover(viewer).some(p=>p.id===maya));
    assert.throws(()=>dating.person(viewer,maya),{status:404});
    assert.throws(()=>dating.vote(viewer,maya,'profile',3),{status:404});
    assert.throws(()=>dating.photo(viewer,maya),{status:403});
  }
  assert.equal(dating.matches(alex).some(m=>m.partner.id===maya),false);
  const suspended=(await client.read(queue+'?status=suspended')).items[0];
  assert.equal((await client.post(queue+'/suspension/'+suspended.id,{action:'restore',reason,revision:0})).status,200);
  assert.ok(dating.discover(jordan).some(p=>p.id===maya));
  assert.ok(dating.state(theo).blocked.some(p=>p.id===maya));
  assert.equal(dating.matches(alex).some(m=>m.partner.id===maya),false);
});

test('a failed safety action rolls back sign-out and every downstream alert',async t=>{
  const {db,admin,a,b,as,pair,report,dating}=await setup(t);
  const path=report(), client=as(b), id=pair(a,b);
  for(const user of [b,a]) db.prepare('INSERT INTO messages VALUES(?,?,?,?,?)').run(randomUUID(),id,user,'Hi',dating.now());
  db.exec("CREATE TEMP TRIGGER abort_action BEFORE INSERT ON moderation_actions BEGIN SELECT RAISE(ABORT,'unavailable'); END;");
  const response=await as(admin).post(path,{action:'suspend',subjectId:b,reason,revision:0,fraud:true});
  assert.equal(response.status,500);
  assert.equal((await client.get('/api/me')).status,200);
  assert.equal(db.prepare('SELECT stage FROM matches WHERE id=?').get(id).stage,'matched');
  for(const table of ['account_alerts','account_suspensions','moderation_actions'])
    assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,0);
});
