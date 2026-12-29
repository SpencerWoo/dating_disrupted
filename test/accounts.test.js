import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createApp } from '../server/app.js';
import { openDatabase } from '../server/database.js';
import { createDating } from '../server/dating.js';
import { eraseAccount } from '../server/accounts.js';

const origin='https://dating.example.test';
const photo=readFileSync(new URL('../server/sample-photos/maya.jpg',import.meta.url));
const confirm={confirm:'DELETE'};
const cookie=(r,name)=>r.headers.getSetCookie().find(c=>c.startsWith(name+'=')&&!c.startsWith(name+'=;'))?.split(';')[0];
async function setup(t) {
  const store=openDatabase(':memory:'), {db}=store;
  let clock=Date.now();
  const dating=createDating(store,{now:()=>clock});
  const google={configured:true,
    async authorization({state}) {return {url:'https://accounts.example.test/?state='+state,codeVerifier:'test'};},
    async identity(code,{nonce}) {return {nonce,sub:code,email:code+'@example.test',email_verified:true,given_name:code};}
  };
  const server=createApp({store,dating,config:{origin,production:true},google}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});store.close();});
  const base='http://127.0.0.1:'+server.address().port;
  function request(path,token='',csrf='',method='GET',body,headers={}) {
    return fetch(base+path,{redirect:'manual',method,body:JSON.stringify(body),
      headers:{origin,'Content-Type':'application/json',cookie:token,'x-csrf-token':csrf,...headers}});
  }
  async function authenticate(sub) {
    const start=await request('/auth/google');
    const state=new URL(start.headers.get('location')).searchParams.get('state');
    const done=await request('/auth/google/callback?state='+state+'&code='+sub,cookie(start,'dd_oauth'));
    const token=cookie(done,'dd_session')||cookie(done,'dd_delete');
    if(!token)return {done};
    const settings=await (await request('/api/account',token)).json();
    const api=(path,method='GET',body,headers)=>request(path,token,settings.csrfToken,method,body,headers);
    return {api,done,token,settings,id:db.prepare('SELECT id FROM users WHERE google_sub=?').get(sub)?.id,
      erase:(body=confirm,headers)=>api('/api/account','DELETE',body,headers)};
  }
  function complete(user) {
    dating.putAlbum(user.id,[1,2].map(()=>({mime:'image/jpeg',bytes:photo})));
    dating.saveOnboarding(user.id,{displayName:'Private name',city:'New York',age:29,gender:'Nonbinary',seeking:'Everyone',
      bio:'Private bio',interests:'Plants',lookingFor:'Dating',eventRatings:{'sat-10-coffee':3}});
  }
  function pair(a,b) {
    complete(a);complete(b);
    for(const stage of ['profile','photo']) {
      dating.vote(a.id,b.id,stage,3);
      dating.vote(b.id,a.id,stage,3);
    }
    const {round,matches}=dating.state(a.id);
    for(const u of [a,b]) dating.rank(u.id,{week:round.week,slot:'sat-10',ids:[matches[0].id]});
    clock=round.cutoff+1;
    dating.sweep();
    const match=dating.matches(a.id)[0];
    const date=match.dates[0];
    clock=date.startsAt-60_000;
    const msg=dating.send(a.id,match.id,{text:'Private message'});
    dating.markRead(b.id,match.id,msg.id);
    return date;
  }
  return {store,db,dating,request,authenticate,pair,complete,advance:ms=>clock+=ms};
}

test('terms, privacy, and login are public while account data requires a session',async t=>{
  const {request}=await setup(t);
  for(const path of ['/','/login','/privacy','/terms']) {
    const r=await request(path);
    assert.equal(r.status,200);
    const body=await r.text();
    assert.doesNotMatch(body,/@(?:gmail|outlook|yahoo)\./i);
    if(path==='/'||path==='/login') {
      assert.match(body,/href="\/terms"/);
      assert.match(body,/href="\/privacy"/);
    } else assert.match(body,/dating-disrupted-support@googlegroups\.com/);
  }
  assert.equal((await request('/api/account')).status,401);
  assert.equal((await request('/api/account','','','DELETE',confirm)).status,401);
});

test('email preference is private, durable and gated by CSRF, with live delivery off',async t=>{
  const {authenticate}=await setup(t);
  const a=await authenticate('Robin'), b=await authenticate('Sky');
  assert.equal(a.settings.deliveryEnabled,false);
  assert.equal(a.settings.admin,false);
  assert.ok(!JSON.stringify(a.settings).includes('@'));
  const change=(enabled,headers)=>a.api('/api/account/email','POST',{enabled},headers);
  assert.equal((await change('false')).status,400);
  assert.equal((await change(false,{'x-csrf-token':''})).status,403);
  assert.equal((await change(false)).status,200);
  assert.equal((await (await a.api('/api/account')).json()).dateEmails,false);
  assert.equal((await (await b.api('/api/account')).json()).dateEmails,true);
  assert.equal((await (await change(true)).json()).dateEmails,true);
});

test('deletion needs a recent sign-in, matching CSRF and explicit confirmation and targets only the caller',async t=>{
  const {store,authenticate,request}=await setup(t);
  const a=await authenticate('Robin'), b=await authenticate('Sky');
  const old=store.createSession(a.id,Date.now()-16*60_000);
  const second=store.createSession(a.id);
  assert.equal((await a.erase({confirm:'delete'})).status,400);
  assert.equal((await a.erase(confirm,{'x-csrf-token':b.settings.csrfToken})).status,403);
  assert.equal((await a.erase(confirm,{Origin:'https://elsewhere.example.test',origin:'https://elsewhere.example.test'})).status,403);
  assert.equal((await request('/api/account','dd_session='+old.token,old.csrfToken,'DELETE',confirm)).status,403);
  const done=await a.erase({...confirm,userId:b.id});
  assert.equal(done.status,204);
  assert.match(done.headers.get('set-cookie'),/dd_session=;/);
  assert.equal(store.getSession(second.token),null);
  assert.equal(store.getUser(a.id),undefined);
  assert.equal((await a.erase()).status,401);
  assert.equal((await b.api('/api/account')).status,200);
});

test('deleting a confirmed match clears both sides, ranks, photos and chat, with one private cancellation',async t=>{
  const {authenticate,pair,db}=await setup(t);
  const a=await authenticate('Robin'), b=await authenticate('Sky'), c=await authenticate('Mica');
  const date=pair(a,b);
  assert.equal((await a.erase()).status,204);
  for (const table of ['dates','matches','assignments','date_events','messages','chat_reads','rated_profiles','interests'])
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n,0,table);
  assert.equal(db.prepare('SELECT ids FROM pool_ranks WHERE user_id=?').get(b.id).ids,'[]');
  for (const table of ['profile_photos','profile_photo_extras','profiles','rating_totals','email_verified'])
    assert.equal(db.prepare('SELECT 1 FROM '+table+' WHERE user_id=?').get(a.id),undefined);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  const state=await (await b.api('/api/state')).json();
  assert.deepEqual(state.matches,[]);
  assert.equal(state.alerts.length,1);
  const [alert]=state.alerts;
  assert.equal(alert.kind,'cancelled');
  assert.equal(alert.label,String(date.startsAt));
  const path='/api/account/alerts/'+alert.id+'/read';
  await c.api(path,'POST',{});
  assert.equal((await (await b.api('/api/state')).json()).alerts.length,1);
  await b.api(path,'POST',{});
  assert.equal((await (await b.api('/api/state')).json()).alerts.length,0);
});

test('feedback lock cannot trap account settings or survive a partner deletion',async t=>{
  const {authenticate,pair,advance,dating,db}=await setup(t);
  const a=await authenticate('Robin'), b=await authenticate('Sky');
  pair(a,b);advance(2*3600_000);dating.sweep();
  assert.equal(dating.pending(a.id).length,1);
  assert.equal((await a.api('/account')).status,200);
  assert.equal((await a.erase()).status,204);
  assert.equal(dating.pending(b.id).length,0);
  assert.deepEqual((await (await b.api('/api/state')).json()).alerts,[]);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('a suspended member gets deletion-only access, and deletion cannot bypass suspension or a block',async t=>{
  const {authenticate,complete,db,dating,store}=await setup(t);
  const a=await authenticate('Robin'), b=await authenticate('Sky');
  complete(a);complete(b);
  dating.report(b.id,a.id,{reason:'Safety concern'});
  db.prepare("INSERT INTO account_suspensions VALUES(?,'id','private',?)").run(a.id,Date.now());
  const limited=await authenticate('Robin');
  assert.equal(limited.done.headers.get('location'),'/login?error=suspended');
  assert.equal(limited.settings.deletionOnly,true);
  assert.equal((await limited.api('/api/state')).status,401);
  assert.equal((await limited.api('/api/account/email','POST',{enabled:false})).status,401);
  assert.equal((await limited.erase()).status,204);
  assert.equal((await limited.erase()).status,401);
  assert.equal(store.getUser(a.id).email,'');
  assert.equal(store.getProfile(a.id).displayName,'Deleted member');
  assert.equal(db.prepare("SELECT 1 FROM users WHERE google_sub='Robin'").get(),undefined);
  assert.equal(db.prepare('SELECT count(*) AS n FROM safety_reports').get().n,1);
  const retry=await authenticate('Robin');
  assert.equal(retry.token,undefined);
  assert.equal(retry.done.headers.get('location'),'/login?error=restricted');
  db.exec('DELETE FROM account_suspensions');
  const rejoined=await authenticate('Robin');
  assert.equal(rejoined.id,a.id);
  assert.equal(store.getProfile(a.id).bio,'');
  assert.equal(dating.rawProfile(a.id).completed,undefined);
  complete(rejoined);
  assert.throws(()=>dating.person(b.id,a.id),{status:404});
  assert.throws(()=>dating.person(a.id,b.id),{status:404});
});

test('a failed erasure rolls back messages, membership, alerts and sessions together',async t=>{
  const {authenticate,db,pair,dating}=await setup(t);
  const a=await authenticate('Robin'), b=await authenticate('Sky');
  pair(a,b);
  db.exec("CREATE TEMP TRIGGER abort_erasure BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT,'failed'); END");
  assert.throws(()=>eraseAccount(db,a.id,dating.now()),/failed/);
  assert.equal((await a.api('/api/account')).status,200);
  assert.equal(db.prepare('SELECT count(*) AS n FROM messages').get().n,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM account_alerts').get().n,0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});
