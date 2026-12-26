import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync,rmSync,readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../server/database.js';
import { createDating,AppError } from '../server/dating.js';
import { createApp } from '../server/app.js';
import { seedTestAccounts } from '../server/seed.js';
import { loadConfig } from '../server/config.js';
const photo=readFileSync(new URL('../server/sample-photos/maya.jpg',import.meta.url));
const met=(late='on-time')=>({attendance:'met',punctuality:late,cancellation:'',notice:''});
const report=()=>({self:met(),other:met(),accurate:'Yes',ageAccurate:'Yes',photoAccurate:'Yes',respectful:'Yes',chemistry:'No',notes:'Private note from this author.'});
const positive=()=>({...report(),chemistry:'Yes',enjoyment:'Yes'});
const isStatus=n=>error=>error instanceof AppError&&error.status===n;
function fixture(t,path=':memory:'){
 const store=openDatabase(path);let time=Date.now();const dating=createDating(store,{now:()=>time});let sequence=0;
 const user=(name='Person')=>{
  const u=store.upsertGoogleUser({sub:'test-sub-'+(++sequence),email:sequence+'@example.test',given_name:name});
  dating.putPhoto(u.id,'image/jpeg',photo);
  dating.saveOnboarding(u.id,{displayName:name,age:30,gender:'Nonbinary',seeking:'Everyone',city:'Brooklyn',bio:'About '+name,interests:'Coffee',lookingFor:'A relationship',pronouns:'they / them',slots:['sat-10'],dateTypes:{coffee:3}});
  return u;
 };
 // Existing conversations predate the weekly draw. They retain follow-up planning.
 function match(a,b) {
  const id=randomUUID(), users=[a.id,b.id].sort();
  store.db.prepare("INSERT INTO matches(id,user_a,user_b,stage,created_at,matched_at) VALUES(?,?,?,'matched',?,?)")
    .run(id,...users,time,time);
  for (const user of users) store.db.prepare('INSERT INTO interests(match_id,user_id,profile_interest,photo_interest,updated_at) VALUES(?,?,1,1,?)').run(id,user,time);
  return id;
 }
 const plan=(a,matchId,day=0)=>dating.propose(a.id,matchId,{startsAt:new Date(time+day*86400000+3600000).toISOString(),endsAt:new Date(time+day*86400000+7200000).toISOString(),timeZone:'America/New_York',place:'Public café',activity:'Coffee and a walk'});
 t.after(()=>store.close());return {store,dating,user,match,plan,get time(){return time;},advance(ms){time+=ms;}};
}

test('profile-first mutual stage gates protect photos and messages; no interest is a veto',t=>{
 const f=fixture(t),a=f.user('Alex'),b=f.user('Maya');
 assert.throws(()=>f.dating.photo(a.id,b.id),isStatus(403));
 assert.throws(()=>f.dating.vote(a.id,b.id,'photo',1),isStatus(403));
 const first=f.dating.vote(a.id,b.id,'profile',1);
 assert.equal(first.stage,'profile');assert.throws(()=>f.dating.messages(a.id,first.matchId),isStatus(403));
 assert.equal(f.dating.vote(b.id,a.id,'profile',1).stage,'photos');
 assert.equal(f.dating.photo(a.id,b.id).mime,'image/jpeg');
 assert.equal(f.dating.vote(a.id,b.id,'photo',3).stage,'photos');
 const waiting=f.dating.matches(a.id);
 assert.equal(f.dating.vote(b.id,a.id,'photo',0).stage,'closed');
 assert.deepEqual(f.dating.matches(a.id),waiting);
 assert.equal(f.dating.photo(a.id,b.id).mime,'image/jpeg');
 assert.deepEqual(f.dating.matches(b.id),[]);
 assert.throws(()=>f.dating.photo(b.id,a.id),isStatus(403));
 assert.throws(()=>f.dating.send(a.id,first.matchId,{text:'Not allowed'}),isStatus(403));
});

test('matched participants exchange real persisted messages; outsiders cannot read or act',t=>{
 const f=fixture(t),a=f.user('Alex'),b=f.user('Maya'),c=f.user('Outsider'),id=f.match(a,b);
 const date=f.plan(a,id);
 assert.throws(()=>f.dating.respond(a.id,date.id,{action:'accept'}),isStatus(409));
 assert.throws(()=>f.dating.respond(c.id,date.id,{action:'accept'}),isStatus(404));
 assert.equal(f.dating.respond(b.id,date.id,{action:'accept'}).status,'agreed');
 f.dating.send(a.id,id,{text:'Hello from Alex'});f.dating.send(b.id,id,{text:'Hello from Maya'});
 assert.deepEqual(f.dating.messages(a.id,id).map(m=>m.text),['Hello from Alex','Hello from Maya']);
 assert.equal(f.dating.metrics(a.id).private.conversations,1);
 assert.throws(()=>f.dating.messages(c.id,id),isStatus(404));
 assert.throws(()=>f.dating.send(c.id,id,{text:'Intrusion'}),isStatus(404));
});

test('elapsed dates lock both accounts on the server even before scheduler runs; notifications are durable and unique',t=>{
 const f=fixture(t),a=f.user('Alex'),b=f.user('Maya'),id=f.match(a,b),d=f.plan(a,id);
 f.dating.respond(b.id,d.id,{action:'accept'});
 assert.throws(()=>f.dating.submitFeedback(a.id,d.id,report()),isStatus(409));
 f.advance(7199999);
 f.dating.send(a.id,id,{text:'One millisecond before the end'});
 f.advance(1);
 for(const u of[a,b]){
  assert.throws(()=>f.dating.send(u.id,id,{text:'Cannot bypass'}),isStatus(423));
  assert.throws(()=>f.dating.discover(u.id),isStatus(423));
  assert.throws(()=>f.plan(u,id),isStatus(423));
  assert.equal(f.dating.pending(u.id).length,1);
 }
 f.dating.sweep();f.dating.sweep();
 assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind='feedback_due'").get().n,2);
 assert.equal(f.dating.state(a.id).matches.length,0);
 assert.equal(f.dating.state(b.id).pendingFeedback[0].id,d.id);
});

test('individual reports unlock personal use and mutually positive feedback reopens chat without exposing answers',t=>{
 const f=fixture(t),a=f.user('Alex'),b=f.user('Maya'),id=f.match(a,b),d=f.plan(a,id);
 f.dating.respond(b.id,d.id,{action:'accept'});f.advance(7200001);f.dating.sweep();
 const first=positive();first.self.punctuality='under-15';first.notes='A secret only Alex should see.';
 f.dating.submitFeedback(a.id,d.id,first);
 assert.equal(f.dating.pending(a.id).length,0);
 assert.equal(f.dating.pending(b.id).length,1);
 assert.equal(f.dating.discover(a.id).length,0);
 assert.throws(()=>f.dating.send(a.id,id,{text:'Still locked'}),isStatus(423));
 assert.equal(f.dating.metrics(a.id).public.confirmedDates,0);
 const before=f.dating.state(b.id);assert.equal(before.pendingFeedback[0].myFeedback,null);
 assert.ok(!JSON.stringify(before).includes('A secret only Alex should see.'));
 const second={...positive(),chemistry:'Open to it',enjoyment:'No'};second.other.punctuality='under-15';
 f.dating.submitFeedback(b.id,d.id,second);
 assert.equal(f.dating.matches(a.id)[0].chatOpen,true);
 f.dating.send(a.id,id,{text:'Chat reopened'});
 assert.equal(f.dating.messages(b.id,id).at(-1).text,'Chat reopened');
 assert.equal(f.dating.metrics(a.id).public.confirmedDates,1);
 assert.equal(f.dating.metrics(a.id).public.lateArrivals,1);
 assert.equal(f.dating.metrics(b.id).public.lateArrivals,0);
 assert.equal(f.dating.metrics(a.id).private.matchToDatePercent,100);
 assert.throws(()=>f.dating.submitFeedback(a.id,d.id,first),isStatus(409));
 assert.equal(f.dating.metrics(a.id).public.confirmedDates,1);
});

for(const [condition,answer] of [
  ['no interest in meeting again',{chemistry:'No'}],
  ['no consent to reconnect',{chemistry:'Prefer not to answer'}],
  ['a report of disrespect',{respectful:'No'}],
  ['unconfirmed attendance',{other:{attendance:'prefer-not'}}],
]) test(condition+' keeps both chat and follow-up planning closed without revealing answers',t=>{
 const f=fixture(t),a=f.user('Alex'),b=f.user('Maya'),id=f.match(a,b),d=f.plan(a,id);
 f.dating.respond(b.id,d.id,{action:'accept'});
 const sent=f.dating.send(a.id,id,{text:'Meet outside'});
 f.advance(7200000);
 f.dating.submitFeedback(a.id,d.id,positive());
 f.dating.submitFeedback(b.id,d.id,{...positive(),...answer,notes:'Known only to Maya'});
 for(const u of [a,b]){
  const state=f.dating.state(u.id),thread=state.matches.find(m=>m.id===id);
  assert.equal(thread.chatOpen,false);
  assert.equal(thread.lastMessage,null);
  assert.equal(thread.unreadCount,0);
  assert.throws(()=>f.dating.messages(u.id,id),isStatus(403));
  assert.throws(()=>f.dating.send(u.id,id,{text:'Try again'}),isStatus(403));
  assert.throws(()=>f.dating.markRead(u.id,id,sent.id),isStatus(403));
  assert.throws(()=>f.plan(u,id),isStatus(403));
  if(u===a) assert.doesNotMatch(JSON.stringify(state),/Known only to Maya|"chemistry":"No"/);
 }
});

test('counterpart reports drive no-show counts; self-admission alone does not fabricate a second report',t=>{
 const f=fixture(t),a=f.user('Alex'),b=f.user('Maya'),id=f.match(a,b),d=f.plan(a,id);
 f.dating.respond(b.id,d.id,{action:'accept'});f.advance(7200001);
 const noShow={attendance:'did-not-meet',punctuality:'',cancellation:'',notice:'none'};
 const mine=report();mine.self=noShow;f.dating.submitFeedback(a.id,d.id,mine);
 assert.equal(f.dating.metrics(a.id).public.reportedNoShows,0);
 const theirs=report();theirs.other=noShow;f.dating.submitFeedback(b.id,d.id,theirs);
 assert.equal(f.dating.metrics(a.id).public.reportedNoShows,1);
 assert.equal(f.dating.metrics(a.id).public.confirmedDates,0);
 assert.equal(f.dating.metrics(a.id).public.attendancePercent,0);
});

test('day-of cancellations and late arrivals remain separate; cancellation events record notice time',t=>{
 const f=fixture(t),a=f.user('Alex'),b=f.user('Maya'),id=f.match(a,b),d=f.plan(a,id);
 f.dating.respond(b.id,d.id,{action:'accept'});f.dating.cancel(a.id,d.id);
 const event=f.store.db.prepare("SELECT * FROM date_events WHERE date_id=? AND kind='cancelled'").get(d.id);
 assert.equal(JSON.parse(event.payload_json).noticeAt,f.time);
 f.advance(7200001);
 const cancellation={attendance:'cancelled',cancellation:'day-of',notice:'advance',punctuality:''};
 const first=report();first.self=cancellation;first.other={attendance:'prefer-not',punctuality:'',cancellation:'',notice:''};
 const second=report();second.other=cancellation;
 f.dating.submitFeedback(a.id,d.id,first);f.dating.submitFeedback(b.id,d.id,second);
 const h=f.dating.metrics(a.id).public;
 assert.equal(h.dayOfCancellations,1);assert.equal(h.reportedNoShows,0);assert.equal(h.lateArrivals,0);assert.equal(h.attendancePercent,null);
});

test('disagreements remain reported and flagged; they never become mutually confirmed dates',t=>{
 const f=fixture(t),a=f.user('Alex'),b=f.user('Maya'),id=f.match(a,b),d=f.plan(a,id);
 f.dating.respond(b.id,d.id,{action:'accept'});f.advance(7200001);
 f.dating.submitFeedback(a.id,d.id,report());const second=report();second.other={attendance:'did-not-meet',notice:'none'};f.dating.submitFeedback(b.id,d.id,second);
 const h=f.dating.metrics(a.id).public;assert.equal(h.confirmedDates,0);assert.equal(h.reportedNoShows,1);assert.equal(h.disputedReports,1);
});

test('counter-proposals need a new acceptance; expired proposals cannot be accepted',t=>{
 const f=fixture(t),a=f.user('Alex'),b=f.user('Maya'),id=f.match(a,b),d=f.plan(a,id);
 const counter=f.dating.respond(b.id,d.id,{action:'counter',startsAt:new Date(f.time+10800000).toISOString(),endsAt:new Date(f.time+14400000).toISOString(),timeZone:'UTC',place:'Another public café',activity:'Tea'});
 assert.equal(counter.proposerId,b.id);assert.throws(()=>f.dating.respond(b.id,d.id,{action:'accept'}),isStatus(409));
 assert.equal(f.dating.respond(a.id,d.id,{action:'accept'}).status,'agreed');
 assert.equal(f.dating.metrics(a.id).private.invitationsReceived,1);
 const c=f.user('Third'),m2=f.match(a,c),expired=f.plan(a,m2);f.advance(3600001);f.dating.sweep();
 assert.throws(()=>f.dating.respond(c.id,expired.id,{action:'accept'}),isStatus(409));
});

test('ranking waits for adequate evidence and separates never-agreeing users from active daters',t=>{
 const f=fixture(t),a=f.user('Active'),b=f.user('Chat-only');const others=Array.from({length:5},(_,i)=>f.user('Partner '+i));
 assert.equal(f.dating.metrics(a.id).private.intentScore,null);
 // Preserve historical conversations that predate the 60-minute chat rule.
 const insert=f.store.db.prepare('INSERT INTO messages VALUES(?,?,?,?,?)');
 for(const [day,p] of others.entries()){
  for(const u of [a,b]){
   const id=f.match(u,p);
   for(const sender of [u,p]) insert.run(randomUUID(),id,sender.id,'Hello',f.time);
   const d=f.plan(p,id,day);
   f.dating.respond(u.id,d.id,{action:u.id===a.id?'accept':'decline'});
  }
 }
 const active=f.dating.metrics(a.id).private,chat=f.dating.metrics(b.id).private;
 assert.equal(active.activeDater,true);assert.equal(active.intentScore,100);assert.equal(chat.neverAgrees,true);assert.equal(chat.intentScore,0);
 assert.ok(!f.dating.discover(a.id).some(p=>p.id===b.id));
 assert.ok(!f.dating.discover(b.id).some(p=>p.id===a.id));
 const publicB=f.dating.publicPerson(b.id,a.id);assert.equal(publicB.intentScore,undefined);assert.equal(publicB.history.ranking,undefined);
});

test('sample users and actual historical records seed idempotently, leaving Alex clean',t=>{
 const f=fixture(t);const one=seedTestAccounts(f.store),two=seedTestAccounts(f.store);
 assert.equal(one.length,75);assert.deepEqual(one,two);
 const maya=one.find(a=>a.name==='Maya'),alex=one.find(a=>a.name==='Alex');
 assert.equal(f.dating.metrics(maya.id).public.confirmedDates,8);assert.equal(f.dating.metrics(maya.id).public.lateArrivals,1);
 assert.equal(f.dating.metrics(maya.id).public.onTimeArrivals,7);
 assert.equal(f.dating.metrics(alex.id).public.confirmedDates,0);
 assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM dates').get().n,44);
 const casey=one.find(a=>a.name==='Casey');
 assert.equal(f.dating.metrics(casey.id).public.reportedNoShows,1);
 assert.equal(f.dating.metrics(casey.id).public.dayOfCancellations,1);
});

test('dates, messages, independent feedback and calculated reputation survive restart',t=>{
 const dir=mkdtempSync(join(tmpdir(),'dating-live-'));const path=join(dir,'app.sqlite');
 let store=openDatabase(path),dating=createDating(store);const accounts=seedTestAccounts(store),maya=accounts.find(a=>a.name==='Maya');
 const id=maya.id;store.close();store=openDatabase(path);dating=createDating(store);
 assert.equal(dating.metrics(id).public.confirmedDates,8);
 assert.equal(store.db.prepare('PRAGMA user_version').get().user_version,2);
 assert.ok(store.db.prepare('SELECT COUNT(*) AS n FROM messages').get().n>0);
 store.close();rmSync(dir,{recursive:true,force:true});
});

test('local account selection cannot authenticate arbitrary or Google users and is absent in production',async t=>{
 const f=fixture(t),accounts=seedTestAccounts(f.store),real=f.user('Google user');
 const config={origin:'http://localhost:4173',production:false,enableTestAccounts:true};
 const server=createApp({config,store:f.store,google:{configured:false},dating:f.dating}).listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));const base='http://127.0.0.1:'+server.address().port;
 const post=(userId,origin=config.origin)=>fetch(base+'/dev/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify({userId})});
 assert.equal((await post(real.id)).status,404);assert.equal((await post(accounts[0].id,'https://attacker.test')).status,403);
 assert.throws(()=>f.dating.publicPerson(real.id,accounts[0].id),isStatus(404));
 assert.throws(()=>f.dating.vote(accounts[0].id,real.id,'profile',1),isStatus(403));
 const catalog=await(await fetch(base+'/dev/accounts')).json();
 assert.equal(catalog.accounts.length,75);
 assert.equal(catalog.accounts.find(a=>a.email==='ratings@example.test').group,'Interest ratings');
 assert.ok(catalog.accounts.every(a=>a.scenario&&!('google_sub' in a)));
 const login=await post(accounts[0].id);assert.equal(login.status,200);
 const cookie=login.headers.getSetCookie().find(c=>c.startsWith('dd_session=')).split(';')[0];
 const state=await(await fetch(base+'/api/state',{headers:{Cookie:cookie}})).json();assert.equal(state.testing,true);assert.equal(state.user.id,accounts[0].id);
 assert.throws(()=>loadConfig({NODE_ENV:'production',APP_URL:'https://example.test',ENABLE_TEST_ACCOUNTS:'true'}),/disabled/);
 const prod=createApp({config:{...config,production:true},store:f.store,google:{configured:false},dating:f.dating}).listen(0,'127.0.0.1');await once(prod,'listening');
 t.after(()=>new Promise(resolve=>{prod.close(resolve);prod.closeAllConnections();}));
 assert.equal((await fetch('http://127.0.0.1:'+prod.address().port+'/dev/accounts')).status,404);
});

test('HTTP clients enter the weekly draw, unlock chat 60 minutes before the date and complete both reports before a follow-up',async t=>{
 const f=fixture(t),accounts=seedTestAccounts(f.store),alex=accounts.find(a=>a.name==='Alex'),maya=accounts.find(a=>a.name==='Maya');
 const origin='http://localhost:4173',server=createApp({config:{origin,enableTestAccounts:true,production:false},store:f.store,google:{configured:false},dating:f.dating}).listen(0,'127.0.0.1');
 await once(server,'listening');t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
 const base='http://127.0.0.1:'+server.address().port;
 const session=async userId=>{
  const r=await fetch(base+'/dev/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({userId})});
  const cookie=r.headers.getSetCookie().find(c=>c.startsWith('dd_session=')).split(';')[0];
  const s=await(await fetch(base+'/api/state',{headers:{Cookie:cookie}})).json();
  return {id:userId,request:(path,method='GET',body)=>fetch(base+path,{method,headers:{Cookie:cookie,Origin:origin,'X-CSRF-Token':s.csrfToken,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)})};
 };
 const a=await session(alex.id),b=await session(maya.id);
 assert.equal((await a.request('/api/people/'+maya.id+'/photo')).status,403);
 for(const stage of['profile','photo'])for(const [u,p] of[[a,maya],[b,alex]])assert.equal((await u.request('/api/people/'+p.id+'/interest','POST',{stage,value:1})).status,200);
 const ownState=await(await a.request('/api/state')).json(),id=ownState.matches[0].id;
 assert.equal(ownState.matches[0].stage,'eligible');
 assert.equal(ownState.matches[0].dates.length,0);
 assert.equal((await a.request('/api/people/'+maya.id+'/photo')).status,200);
 for (const u of [a,b]) {
  assert.equal((await u.request('/api/matches/'+id+'/messages')).status,403);
  assert.equal((await u.request('/api/matches/'+id+'/messages','POST',{text:'Too early'})).status,403);
 }
 assert.equal((await a.request('/dev/rounds/draw','POST',{week:ownState.round.week})).status,200);
 const connection=(await (await a.request('/api/state')).json()).matches.find(m=>m.id===id);
 assert.equal(connection.stage,'matched');
 assert.equal(connection.dates.length,1);
 const assigned=connection.dates[0],did=assigned.id;
 assert.equal(assigned.assigned,true);
 assert.equal(assigned.status,'agreed');
 assert.equal(assigned.proposerId,null);
 const partner=(await (await b.request('/api/state')).json()).matches.find(m=>m.id===id);
 assert.equal(partner.dates[0].id,did);
 assert.equal(partner.chatOpen,false);
 assert.equal(partner.chatOpensAt,assigned.startsAt-3600000);
 assert.equal(partner.chatDateId,did);
 f.advance(assigned.startsAt-3600001-f.time);
 for(const u of [a,b]){
  assert.equal((await u.request('/api/matches/'+id+'/messages')).status,403);
  assert.equal((await u.request('/api/matches/'+id+'/messages','POST',{text:'Too early'})).status,403);
  assert.equal((await u.request('/api/matches/'+id+'/read','POST',{messageId:'no-message'})).status,403);
 }
 f.advance(1);
 assert.equal((await a.request('/api/matches/'+id+'/messages')).status,200);
 assert.equal((await a.request('/api/matches/'+id+'/messages','POST',{text:'Hi Maya'})).status,201);
 assert.equal((await b.request('/api/matches/'+id+'/messages','POST',{text:'Hi Alex'})).status,201);
 assert.equal((await(await a.request('/api/state')).json()).matches[0].messageCount,2);
 assert.equal((await a.request('/dev/dates/'+did+'/elapse','POST',{})).status,200);
 for(const u of[a,b]){
  assert.equal((await u.request('/api/matches/'+id+'/messages','POST',{text:'Blocked'})).status,423);
  assert.equal((await u.request('/api/discover')).status,423);
  assert.equal((await u.request('/api/profile')).status,423);
  assert.equal((await u.request('/api/state')).status,200);
 }
 assert.equal((await a.request('/api/dates/'+did+'/feedback','POST',positive())).status,200);
 assert.equal((await a.request('/api/matches/'+id+'/messages')).status,423);
 assert.equal((await b.request('/api/dates/'+did+'/feedback','POST',positive())).status,200);
 assert.equal((await a.request('/api/matches/'+id+'/messages','POST',{text:'Both reports are in.'})).status,201);
 assert.equal((await(await a.request('/api/state')).json()).metrics.public.confirmedDates,1);
 const proposed=await a.request('/api/matches/'+id+'/dates','POST',{startsAt:new Date(f.time+3600000).toISOString(),endsAt:new Date(f.time+7200000).toISOString(),timeZone:'UTC',place:'Public café',activity:'Coffee'});
 assert.equal(proposed.status,201);
 const followUp=(await proposed.json()).date.id;
 assert.equal((await b.request('/api/matches/'+id+'/messages')).status,403);
 assert.equal((await a.request('/api/dates/'+followUp+'/respond','POST',{action:'accept'})).status,409);
 assert.equal((await b.request('/api/dates/'+followUp+'/respond','POST',{action:'accept'})).status,200);
 assert.equal((await b.request('/api/matches/'+id+'/messages')).status,200);
});

test('expanded samples cover the rating matrix, partial decisions, date transitions and mandatory feedback locks',t=>{
 const f=fixture(t),accounts=seedTestAccounts(f.store);
 const id=key=>accounts.find(a=>a.email===key+'@example.test').id;
 const pair=(left,right)=>f.store.db.prepare('SELECT * FROM matches WHERE (user_a=? AND user_b=?) OR (user_a=? AND user_b=?)').get(id(left),id(right),id(right),id(left));
 for(let i=0;i<16;i++){
  const a=Math.floor(i/4),b=i%4;
  assert.equal(pair('ratings','profile-'+i).stage,a===0||b===0?'closed':'photos');
  const photoMatch=pair('ratings','photo-'+i);
  assert.equal(photoMatch.stage,a===0||b===0?'closed':'eligible');
  if(photoMatch.stage==='eligible')assert.throws(()=>f.dating.messages(id('ratings'),photoMatch.id),isStatus(403));
 }
 assert.equal(pair('ratings','profile-wait').stage,'profile');
 for(const key of ['photo-wait-me','photo-wait-them']){
  const m=pair('ratings',key);assert.equal(m.stage,'photos');
  assert.equal(f.dating.photo(id('ratings'),id(key)).mime,'image/jpeg');
  assert.throws(()=>f.dating.messages(id('ratings'),m.id),isStatus(403));
 }
 const plans=f.dating.matches(id('planner')).flatMap(m=>m.dates);
 assert.deepEqual(new Set(plans.map(d=>d.status)),new Set(['proposed','agreed','declined','expired','cancelled']));
 const counter=plans.find(d=>d.partnerId===id('counter'));
 assert.equal(counter.proposerId,id('counter'));assert.ok(counter.events.some(e=>e.kind==='countered'));
 const inProgress=plans.find(d=>d.partnerId===id('in-progress'));assert.equal(inProgress.due,false);
 for(const key of ['both-owe','waiting','one-owes'])assert.equal(f.dating.pending(id(key)).length,1);
 const waitingMatch=pair('waiting','one-owes');
 assert.throws(()=>f.dating.messages(id('one-owes'),waitingMatch.id),isStatus(423));
 const due=f.dating.pending(id('waiting'))[0];
 f.dating.submitFeedback(id('waiting'),due.id,report());
 assert.equal(f.dating.pending(id('waiting')).length,0);
 assert.throws(()=>f.dating.messages(id('waiting'),waitingMatch.id),isStatus(423));
 f.dating.submitFeedback(id('one-owes'),f.dating.pending(id('one-owes'))[0].id,report());
 assert.throws(()=>f.dating.messages(id('waiting'),waitingMatch.id),isStatus(403));
 assert.equal(f.dating.matches(id('waiting')).find(m=>m.id===waitingMatch.id).lastMessage,null);
});

test('expanded histories calculate distinct public records and private intent tiers; incomplete profiles stay out of discovery',t=>{
 const f=fixture(t),accounts=seedTestAccounts(f.store),id=key=>accounts.find(a=>a.email===key+'@example.test').id;
 const h=f.dating.metrics(id('record')).public;
 assert.equal(h.confirmedDates,4);assert.equal(h.lateArrivals,3);assert.equal(h.reportedNoShows,2);
 assert.equal(h.dayOfCancellations,1);assert.equal(h.disputedReports,1);assert.equal(h.attendancePercent,67);
 for(const [key,ranking,score] of [['active','Ready to meet',100],['chat-only','Mostly conversation',0],['mixed','Mixed pace',20]]){
  const metrics=f.dating.metrics(id(key));assert.equal(metrics.private.ranking,ranking);assert.equal(metrics.private.intentScore,score);
 }
 assert.ok(!f.dating.discover(id('active')).some(p=>p.id===id('chat-only')));
 assert.ok(!f.dating.discover(id('chat-only')).some(p=>p.id===id('active')));
 const discovered=f.dating.discover(id('alex'));
 assert.ok(discovered.length>20);assert.ok(discovered.some(p=>p.id===id('maya')));
 for(const key of ['new','draft','photo-ready']){
  assert.ok(!discovered.some(p=>p.id===id(key)));
  assert.ok(!f.dating.rawProfile(id(key)).completed);
 }
 assert.equal(f.store.db.prepare('SELECT 1 FROM profile_photos WHERE user_id=?').get(id('new')),undefined);
 assert.ok(f.store.db.prepare('SELECT 1 FROM profile_photos WHERE user_id=?').get(id('photo-ready')));
 // A restart does not undo a user's edits or replenish already-submitted feedback.
 const p=f.store.getProfile(id('record'));f.store.saveProfile(id('record'),{...p,bio:'My edited test biography.'});
 const counts=()=>['matches','dates','feedback','date_events','notifications'].map(table=>f.store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
 const before=counts();seedTestAccounts(f.store);assert.deepEqual(counts(),before);
 assert.equal(f.dating.rawProfile(id('record')).bio,'My edited test biography.');
 for(const a of accounts)assert.doesNotThrow(()=>f.dating.state(a.id));
});

test('fresh previews give Jordan three distinct Thursday choices and one Saturday date option',t=>{
 const f=fixture(t);
 // Exercise a standard week regardless of holiday closures on the host.
 f.advance(Date.parse('2027-03-01T15:00Z')-f.time);
 const accounts=seedTestAccounts(f.store,f.dating);
 const id=key=>accounts.find(a=>a.email===key+'@example.test').id;
 const jordan=id('jordan');
 const {matches,round}=f.dating.state(jordan);
 const eligible=matches.filter(m=>m.stage==='eligible');
 assert.equal(eligible.length,3);
 assert.equal(new Set(eligible.map(m=>createHash('sha256').update(f.dating.photo(jordan,m.partner.id).bytes).digest('hex'))).size,3);
 const rank=(slot,keys)=>f.dating.rank(jordan,{week:round.week,slot,
    ids:keys.map(k=>eligible.find(m=>m.partner.id===id(k)).id)});
 rank('thu-19',['ratings','photo-0','profile-0']);
 rank('sat-10',['profile-0']);
 assert.equal(f.dating.drawTestRound(jordan,round.week).assigned,2);
 seedTestAccounts(f.store,f.dating);
 const current=f.dating.state(jordan);
 assert.equal(current.matches.some(m=>m.stage==='eligible'),false);
 const dates=current.matches.flatMap(m=>m.dates).filter(d=>d.assigned).sort((a,b)=>a.startsAt-b.startsAt);
 assert.deepEqual(dates.map(d=>[d.partnerName,d.activity]),[['Riley','Dessert'],['Amara','Coffee']]);
});

test('profile summary updates after three distinct partners and keeps individual survey answers private',t=>{
  const f=fixture(t), subject=f.user('Subject'), outsider=f.user('Reader');
  for(let i=0;i<3;i++) {
    const peer=f.user('Partner '+i), mid=f.match(subject,peer), date=f.plan(subject,mid);
    f.dating.respond(peer.id,date.id,{action:'accept'});
    f.advance(7200001);
    const arrival=met(i===2?'under-15':'on-time');
    const answer={...report(),other:arrival,enjoyment:i===2?'No':'Yes',
      traits:i===0?['Warm','Charming']:['Warm'],notes:'Only for the submitter'};
    f.dating.submitFeedback(peer.id,date.id,answer);
    assert.equal(f.dating.metrics(subject.id).public.enjoyment,null);
    f.dating.submitFeedback(subject.id,date.id,{...report(),self:arrival,chemistry:'Yes'});
    const p=f.dating.publicPerson(subject.id,outsider.id);
    assert.equal(p.history.confirmedDates,i+1);
    assert.equal(p.history.reliability,i<2?null:67);
    assert.equal(p.history.enjoyment,i<2?null:67);
    assert.deepEqual(p.history.traits,i<2?[]:['Warm']);
    assert.doesNotMatch(JSON.stringify(p),/Charming|Only for the submitter|chemistry|partnerId|sampleHistory/);
    assert.doesNotMatch(JSON.stringify(f.dating.state(subject.id)),/Charming|Only for the submitter/);
    assert.equal(f.dating.metrics(peer.id).public.enjoyment,null);
    assert.equal(f.dating.state(peer.id).matches[0].dates[0].myFeedback.enjoyment,answer.enjoyment);
    f.advance(86400000);
  }
});

test('multi-photo uploads replace atomically, each image requires mutual interest, and blocking locks them again',async t=>{
  const f=fixture(t), owner=f.user('Owner'), viewer=f.user('Viewer');
  const origin='http://localhost:4173', server=createApp({config:{origin,production:false},store:f.store,google:{configured:false},dating:f.dating}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const base='http://127.0.0.1:'+server.address().port;
  const session=user=> {
    const auth=f.store.createSession(user.id);
    return {Cookie:'dd_session='+auth.token,Origin:origin,'X-CSRF-Token':f.store.getSession(auth.token).csrfToken};
  };
  const sender=session(owner), reader=session(viewer);
  const put=async (n,headers=sender,damaged=false)=>{
    const body=new FormData();
    for(let i=0;i<n;i++) body.append('photos',new Blob([i===2&&damaged?'invalid':photo],{type:'image/jpeg'}),'test.jpg');
    return (await fetch(base+'/api/profile/photos',{headers,method:'PUT',body})).status;
  };
  const get=(index,headers=reader)=>fetch(base+'/api/people/'+owner.id+'/photo?index='+index,{headers});
  assert.equal(await put(3,{}),401);
  assert.equal(await put(3,{...sender,'X-CSRF-Token':''}),403);
  assert.equal(await put(5),200);
  assert.equal(await put(6),400);
  assert.equal(await put(3,sender,true),400);
  assert.equal(f.dating.state(owner.id).profile.photoCount,5);
  assert.equal(f.dating.discover(viewer.id)[0].photoCount,5);
  assert.equal((await get('0&index=3')).status,400);
  assert.equal((await get(5)).status,400);
  assert.equal((await get(4,sender)).status,200);
  assert.equal((await get(4)).status,403);
  f.dating.vote(viewer.id,owner.id,'profile',2);
  assert.equal((await get(4)).status,403);
  f.dating.vote(owner.id,viewer.id,'profile',1);
  for(let i=0;i<5;i++) {
    const response=await get(i);
    assert.equal(response.status,200);
    assert.match(response.headers.get('cache-control'),/no-store/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),photo);
  }
  f.dating.block(owner.id,viewer.id);
  assert.equal((await get(4)).status,403);
  assert.equal(await put(1),200);
  assert.equal((await get(4,sender)).status,404);
});
