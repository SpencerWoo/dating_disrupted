import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createApp } from '../server/app.js';
import { createDating } from '../server/dating.js';
import { openDatabase } from '../server/database.js';

const photo = readFileSync(new URL('../server/sample-photos/maya.jpg', import.meta.url));
const feedback = {
  self:{attendance:'prefer-not'}, other:{attendance:'prefer-not'}, chemistry:'No',
  respectful:'Yes', accurate:'Yes', ageAccurate:'Yes', photoAccurate:'Yes', notes:'Confidential notes'
};

function setup(t) {
  const store = openDatabase(':memory:');
  t.after(() => store.close());
  let time = Date.now();
  const dating = createDating(store, {now:()=>time});
  function person(name, seeking='Everyone') {
    const {id} = store.upsertGoogleUser({sub:name,email:name+'@example.test'});
    dating.putPhoto(id,'image/jpeg',photo);
    dating.saveOnboarding(id,{displayName:name,gender:'Nonbinary',seeking,age:31,city:'Portland',
      bio:'Pianist',interests:'Music',lookingFor:'Something serious',slots:['sat-10'],dateTypes:{coffee:3}});
    return id;
  }
  const a=person('Alex'), b=person('Sam'), c=person('Casey');
  function match(left=a,right=b) {
    // A legacy introduction can plan a date but has no chat window yet.
    const id=randomUUID(), users=[left,right].sort();
    store.db.prepare("INSERT INTO matches(id,user_a,user_b,stage,created_at,matched_at) VALUES(?,?,?,'matched',?,?)")
      .run(id,...users,time,time);
    for (const [user,value] of [[left,2],[right,1]]) {
      store.db.prepare('INSERT INTO interests(match_id,user_id,profile_interest,photo_interest,updated_at) VALUES(?,?,?,?,?)')
        .run(id,user,value,value,time);
    }
    return id;
  }
  const invite = (matchId,from=a)=>dating.propose(from,matchId,{
    startsAt:new Date(time+3600000).toISOString(), endsAt:new Date(time+7200000).toISOString(),
    place:'Public courtyard',activity:'Jazz show',timeZone:'UTC'
  });
  return {a,b,c,store,dating,person,match,invite,advance:ms=>{time+=ms;}};
}

test('profile privacy applies to discovery, direct profile URLs, new interest and existing connections', t=>{
  const {a,b,c,person,dating,match,store,invite}=setup(t);
  const excluded=person('Pat','Men');
  assert.ok(!dating.discover(a).some(p=>p.id===excluded));
  assert.throws(()=>dating.person(a,excluded),{status:404});
  assert.throws(()=>dating.vote(a,excluded,'profile',3),{status:404});
  const before=dating.discover(a).find(p=>p.id===b);
  const id=match();
  dating.respond(b,invite(id).id,{action:'accept'});
  for (const p of [before,dating.person(a,b),dating.matches(a)[0].partner]) {
    for (const field of ['email','seeking','updatedAt','distance','intentScore','private']) assert.ok(!(field in p));
  }
  assert.throws(()=>dating.setPaused(a,'true'),{status:400});
  dating.setPaused(a,true);
  assert.equal(createDating(store).state(a).paused,true);
  assert.deepEqual(dating.discover(a),[]);
  assert.ok(!dating.discover(c).some(p=>p.id===a));
  for (const [me,them] of [[a,c],[c,a]]) {
    assert.throws(()=>dating.person(me,them),{status:404});
    assert.throws(()=>dating.vote(me,them,'profile',1),{status:404});
  }
  dating.send(b,id,{text:'Still here'});
  assert.equal(dating.messages(a,id)[0].text,'Still here');
  dating.setPaused(a,false);
  assert.ok(dating.discover(c).some(p=>p.id===a));
});

test('read acknowledgements are private, ordered, match-scoped and locked until both reports arrive', t=>{
  const {a,b,c,store,dating,invite,match,advance,person}=setup(t);
  const fourth=person('Drew'), id=match(), other=match(c,fourth);
  const d=invite(id);
  dating.respond(b,d.id,{action:'accept'});
  dating.respond(fourth,invite(other,c).id,{action:'accept'});
  const latest=()=>dating.matches(a).find(m=>m.id===id);
  const first=dating.send(b,id,{text:'Hello'});
  const second=dating.send(b,id,{text:'Same timestamp'});
  const foreign=dating.send(c,other,{text:'Wrong thread'});
  assert.equal(latest().lastMessage.text,second.text);
  assert.equal(latest().unreadCount,2);
  assert.equal(dating.matches(b)[0].unreadCount,0);
  assert.throws(()=>dating.markRead(a,id,foreign.id),{status:404});
  assert.throws(()=>dating.markRead(c,id,second.id),{status:404});
  dating.markRead(a,id,first.id);
  assert.equal(createDating(store).matches(a).find(m=>m.id===id).unreadCount,1);
  dating.markRead(a,id,second.id);
  dating.markRead(a,id,first.id);
  assert.equal(latest().unreadCount,0);
  const last=dating.send(b,id,{text:'Before the lock'});
  advance(7200001);
  const met={attendance:'met',punctuality:'on-time'};
  const positive={...feedback,self:met,other:met,chemistry:'Yes',enjoyment:'Yes'};
  dating.submitFeedback(a,d.id,positive);
  assert.equal(latest().lastMessage,null);
  assert.equal(latest().unreadCount,0);
  assert.throws(()=>dating.markRead(a,id,last.id),{status:423});
  dating.submitFeedback(b,d.id,positive);
  assert.equal(latest().unreadCount,1);
  assert.equal(latest().lastMessage.id,last.id);
});

test('pending invitations and cancellations cannot expose chat, even inside the hour',t=>{
  const {a,b,dating,invite,match}=setup(t);
  const id=match();
  function closed(messageId) {
    for(const u of [a,b]) {
      const thread=dating.state(u).matches.find(m=>m.id===id);
      assert.equal(thread.chatOpen,false);
      assert.equal(thread.chatOpensAt,null);
      assert.equal(thread.lastMessage,null);
      assert.equal(thread.unreadCount,0);
      assert.equal(thread.lastMessageAt,null);
      assert.equal(thread.messageCount,0);
      assert.throws(()=>dating.messages(u,id),{status:403});
      assert.throws(()=>dating.send(u,id,{text:'Not available'}),{status:403});
      assert.throws(()=>dating.markRead(u,id,messageId),{status:403});
    }
  }
  closed('no-message');
  const invitation=invite(id);
  closed('no-message');
  dating.respond(b,invitation.id,{action:'decline'});
  closed('no-message');
  const plan=invite(id);
  closed('no-message');
  dating.respond(b,plan.id,{action:'accept'});
  const message=dating.send(a,id,{text:'Are you at the front?'});
  assert.equal(dating.matches(b)[0].lastMessage.text,message.text);
  dating.cancel(b,plan.id);
  closed(message.id);
  assert.equal(dating.matches(b)[0].canPlan,false);
});

test('private reports close the match both ways and cancel upcoming dates without losing required feedback', t=>{
  const {a,b,store,dating,invite,match,advance}=setup(t);
  const id=match(), plan=invite(id);
  dating.respond(b,plan.id,{action:'accept'});
  const message=dating.send(b,id,{text:'Test'});
  assert.throws(()=>dating.report(a,b,{reason:' '}),{status:400});
  assert.throws(()=>dating.report(a,b,{reason:'Spam',details:'x'.repeat(2001)}),{status:400});
  assert.equal(dating.matches(a).length,1);
  dating.report(a,b,{reason:'Spam',details:'Private report text'});
  assert.equal(store.db.prepare('SELECT details FROM safety_reports').get().details,'Private report text');
  assert.equal(store.db.prepare('SELECT status FROM dates WHERE id=?').get(plan.id).status,'cancelled');
  assert.equal(createDating(store).state(a).blocked[0].displayName,'Sam');
  assert.deepEqual(dating.state(b).blocked,[]);
  for (const [me,them] of [[a,b],[b,a]]) {
    const state=dating.state(me);
    assert.doesNotMatch(JSON.stringify(state),/Private report text/);
    assert.deepEqual(state.matches,[]);
    assert.ok(!state.discover.some(p=>p.id===them));
    assert.throws(()=>dating.person(me,them),{status:404});
    assert.throws(()=>dating.photo(me,them),{status:403});
    assert.throws(()=>dating.vote(me,them,'profile',2),{status:404});
    assert.throws(()=>dating.messages(me,id),{status:404});
    assert.throws(()=>dating.markRead(me,id,message.id),{status:404});
    assert.throws(()=>dating.send(me,id,{text:'Test'}),{status:404});
    assert.throws(()=>dating.cancel(me,plan.id),{status:404});
    assert.throws(()=>dating.respond(me,plan.id,{action:'accept'}),{status:404});
  }
  advance(7200001);
  assert.equal(dating.state(a).pendingFeedback[0].id,plan.id);
  dating.block(b,a);
  dating.submitFeedback(a,plan.id,feedback);
  assert.doesNotMatch(JSON.stringify(dating.state(b)),/Confidential notes|Private report text/);
  dating.submitFeedback(b,plan.id,feedback);
  dating.unblock(a,b);
  assert.equal(dating.state(b).blocked.length,1);
  dating.unblock(b,a);
  assert.deepEqual(dating.matches(b),[]);
  assert.throws(()=>dating.messages(b,id),{status:403});
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM safety_reports').get().n,1);
});

test('only the proposer may withdraw an unexpired invitation and blocking withdraws pending plans', t=>{
  const {a,b,store,dating,invite,match,advance}=setup(t);
  const id=match(), first=invite(id);
  assert.throws(()=>dating.cancel(b,first.id),{status:409});
  const withdrawn=dating.cancel(a,first.id);
  assert.equal(withdrawn.status,'withdrawn');
  assert.equal(withdrawn.events.at(-1).kind,'withdrawn');
  assert.throws(()=>dating.respond(b,first.id,{action:'accept'}),{status:409});
  const second=invite(id);
  advance(3600001);
  assert.throws(()=>dating.cancel(a,second.id),{status:409});
  dating.sweep();
  const third=invite(id);
  dating.block(b,a);
  assert.equal(store.db.prepare('SELECT status FROM dates WHERE id=?').get(third.id).status,'withdrawn');
  advance(7200001);
  assert.deepEqual(dating.pending(a),[]);
});

test('HTTP controls require an authenticated session, origin and CSRF token and persist on refresh', async t=>{
  const {a,b,c,store,dating,match,invite}=setup(t);
  const id=match();
  dating.respond(b,invite(id).id,{action:'accept'});
  const message=dating.send(b,id,{text:'Hello'});
  const origin='http://localhost:4173';
  const server=createApp({config:{origin,production:false},store,dating,google:{configured:false}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve); server.closeAllConnections();}));
  const base='http://127.0.0.1:'+server.address().port;
  const {token,csrfToken}=store.createSession(a);
  const headers={Origin:origin,Cookie:'dd_session='+token,'X-CSRF-Token':csrfToken,'Content-Type':'application/json'};
  const post=(path,body,overrides)=>fetch(base+path,{method:'POST',body:JSON.stringify(body),headers:{...headers,...overrides}});
  const state=async()=> (await fetch(base+'/api/state',{headers})).json();
  assert.equal((await state()).profile.hasPhoto,true);
  for (const key of ['displayName','city','bio','interests','lookingFor']) {
    const response=await fetch(base+'/api/profile',{method:'PUT',headers,
      body:JSON.stringify({...store.getProfile(a),[key]:' '})});
    assert.equal(response.status,400);
  }
  assert.equal((await state()).profile.bio,'Pianist');
  for (const [path,body] of [
    ['/api/discovery',{paused:true}],
    ['/api/discovery',{paused:false}],
    ['/api/matches/'+id+'/read',{messageId:message.id}],
    ['/api/people/'+c+'/block',{}],
    ['/api/people/'+c+'/unblock',{}],
    ['/api/people/'+b+'/report',{reason:'Harassment'}]
  ]) {
    assert.equal((await post(path,body,{Cookie:''})).status,401);
    assert.equal((await post(path,body,{Origin:'https://example.test'})).status,403);
    assert.equal((await post(path,body,{'X-CSRF-Token':''})).status,403);
    assert.deepEqual(await (await post(path,body)).json(),{ok:true});
    const result=await state();
    if ('paused' in body) assert.equal(result.paused,body.paused);
    if ('messageId' in body) assert.equal(result.matches[0].unreadCount,0);
    if (path.endsWith('/block')) assert.ok(!result.discover.some(p=>p.id===c));
    if (path.endsWith('/unblock')) assert.ok(result.discover.some(p=>p.id===c));
  }
  assert.deepEqual((await state()).blocked,[{id:b,displayName:'Sam'}]);
});

test('onboarding accurately reports a saved private photo before profile completion', t=>{
  const {store,dating}=setup(t);
  const {id}=store.upsertGoogleUser({sub:'new',email:'new@example.test'});
  assert.equal(dating.state(id).profile.hasPhoto,false);
  dating.putPhoto(id,'image/jpeg',photo);
  assert.equal(dating.state(id).profile.hasPhoto,true);
  assert.ok(!dating.state(id).profile.completed);
});

test('ties favor distinct shared interests, then the same city', t=>{
  const {a,b,c,person,dating}=setup(t);
  const d=person('Avery');
  dating.saveOnboarding(a,{...dating.rawProfile(a),interests:'Music, food'});
  dating.saveOnboarding(b,{...dating.rawProfile(b),interests:'food, MUSIC',city:'Seattle'});
  dating.saveOnboarding(c,{...dating.rawProfile(c),interests:'Music, Music'});
  dating.saveOnboarding(d,{...dating.rawProfile(d),city:'Seattle'});
  assert.deepEqual(dating.discover(a).map(p=>p.id),[b,c,d]);
});
