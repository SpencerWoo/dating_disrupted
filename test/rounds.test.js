import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../server/database.js';
import {createDating, AppError} from '../server/dating.js';
import {weekOf, roundFor, startOf, arrange} from '../server/rounds.js';
import {compatible, types} from '../server/pools.js';

const photo = readFileSync(new URL('../server/sample-photos/maya.jpg', import.meta.url));
const cutoff = Date.parse('2027-03-04T23:00:00Z'); // Thursday, 6 pm EST
const status = code => error => error instanceof AppError && error.status === code;
const morning = {slots:['mon-10'], dateTypes:{coffee:3}};

function fixture(t, deadline = cutoff, persistent = false) {
  const dir = persistent ? mkdtempSync(join(tmpdir(), 'dating-round-')) : null;
  const path = dir ? join(dir, 'test.sqlite') : ':memory:';
  let time = deadline - 1;
  const now = () => time;
  let store = openDatabase(path);
  let api = createDating(store, {now});
  t.after(() => {
    store.close();
    if (dir) rmSync(dir, {recursive:true, force:true});
  });
  function restart() {
    store.close();
    store = openDatabase(path);
    api = createDating(store, {now});
  }
  function user(name, choices = morning, testAccount = false) {
    const {id} = store.upsertGoogleUser({sub:name, email:name+'@example.test', given_name:name});
    if (testAccount) store.db.prepare('INSERT INTO test_accounts VALUES(?)').run(id);
    api.putPhoto(id, 'image/jpeg', photo);
    api.saveOnboarding(id, {
      displayName:name, age:27, gender:'Nonbinary', seeking:'Everyone', city:'New York',
      bio:'About '+name, interests:'Walking', lookingFor:'A relationship', ...choices
    });
    return id;
  }
  function mutual(a, b, score = 2) {
    const week = weekOf(time);
    assert.equal(api.vote(a,b,'profile',score,week).stage, 'profile');
    assert.equal(api.vote(b,a,'profile',score,week).stage, 'photos');
    assert.equal(api.vote(a,b,'photo',score,week).stage, 'photos');
    const result = api.vote(b,a,'photo',score,week);
    assert.equal(result.stage, 'eligible');
    return result.matchId;
  }
  const dates = id => api.state(id).matches.flatMap(m => m.dates);
  return {user, mutual, dates, restart, get api(){return api;}, setTime(ms){time = ms;}};
}

for (const [season, thursday, monday, saturdayCoffee, sundayCoffee, sunday, hours] of [
  ['spring', '2027-03-04T23:00Z', '2027-03-08T15:00Z', '2027-03-13T20:00Z', '2027-03-14T17:00Z', '2027-03-14T23:30Z', 167],
  ['fall', '2027-10-28T22:00Z', '2027-11-01T14:00Z', '2027-11-06T19:00Z', '2027-11-07T18:00Z', '2027-11-08T00:30Z', 169]
]) {
  test('Thursday 6 pm New York cutoff and '+season+' DST week preserve local date times', t => {
    const end = Date.parse(thursday), week = weekOf(end - 1);
    const range = roundFor(week);
    assert.equal(range.cutoff, end);
    assert.equal(range.end - range.start, hours * 3600000);
    assert.equal(startOf(week,'mon-10'), Date.parse(monday));
    assert.equal(startOf(week,'sat-15'), Date.parse(saturdayCoffee));
    assert.equal(startOf(week,'sun-13'), Date.parse(sundayCoffee));
    assert.equal(startOf(week,'sun-19'), Date.parse(sunday));
    assert.equal(weekOf(end), week + 7 * 86400000);
    const f = fixture(t, end);
    const dinner = {slots:['sun-19'], dateTypes:{dinner:3}};
    const a = f.user('A', dinner), b = f.user('B', dinner);
    const pair = f.mutual(a,b);
    const before = f.api.state(a);
    assert.equal(before.round.cutoff, end);
    assert.equal(before.metrics.private.fullMatches, 0);
    assert.deepEqual(before.matches[0].dates, []);
    assert.throws(() => f.api.send(a,pair,{text:'Too soon'}), status(403));
    assert.throws(() => f.api.propose(b,pair,{}), status(403));

    f.setTime(end);
    f.api.sweep();
    const [date] = f.dates(a);
    assert.equal(date.startsAt, Date.parse(sunday));
    assert.equal(date.timeZone, 'America/New_York');
    assert.equal(date.agreedAt, end);
    assert.equal(date.status, 'agreed');
    assert.equal(date.assigned, true);
    assert.equal(date.proposerId, null);
    assert.equal(date.activity, 'Dinner');
    assert.equal(date.place, types.find(x=>x.id === 'dinner').place);
    assert.equal(f.dates(b)[0].id, date.id);
    assert.equal(f.api.state(b).metrics.private.fullMatches, 1);
    const opensAt=date.startsAt-3600000;
    assert.equal(f.api.state(a).matches[0].chatOpensAt,opensAt);
    assert.equal(f.api.state(a).matches[0].chatDateId,date.id);
    assert.throws(() => f.api.send(a,pair,{text:'Just assigned'}), status(403));
    f.setTime(opensAt-1);
    assert.equal(f.api.state(b).matches[0].chatOpen,false);
    assert.throws(() => f.api.messages(b,pair), status(403));
    assert.throws(() => f.api.send(a,pair,{text:'One millisecond early'}), status(403));
    f.setTime(opensAt);
    assert.equal(f.api.state(b).matches[0].chatOpen,true);
    f.api.send(a,pair,{text:'See you there!'});
    assert.equal(f.api.messages(b,pair)[0].text, 'See you there!');
    assert.throws(() => f.api.respond(b,date.id,{action:'accept'}), status(409));
    assert.throws(() => f.api.rank(a,{week,slot:'sun-19',ids:[pair]}), status(409));
  });
}

test('restart preserves the queue and ranking, catches up once, and retains one notification per person', t => {
  const f = fixture(t, cutoff, true);
  const a = f.user('A'), b = f.user('B');
  const id = f.mutual(a,b);
  const week = f.api.state(a).round.week;
  f.api.rank(a,{week,slot:'mon-10',ids:[id]});
  f.restart();
  assert.deepEqual(f.api.state(a).ranks, {'mon-10':[id]});
  f.setTime(cutoff + 60000);
  f.restart();
  const date = f.dates(a)[0];
  f.restart();
  f.api.sweep();
  f.api.sweep();
  for (const user of [a,b]) {
    assert.deepEqual(f.dates(user).map(d=>d.id), [date.id]);
    assert.deepEqual(f.api.state(user).notifications.filter(n=>n.kind==='assigned').map(n=>n.dateId), [date.id]);
    assert.deepEqual(f.api.state(user).ranks, {});
  }
});

test('private per-slot rankings favor mutual picks, retain unranked alternatives and avoid double booking', t => {
  const f = fixture(t);
  const a = f.user('A',{...morning,slots:['mon-10','tue-10']});
  const b = f.user('B'), c = f.user('C'), d = f.user('D',{...morning,slots:['tue-10']});
  const first = f.mutual(a,b,3), second = f.mutual(a,c,1), later = f.mutual(a,d);
  const week = f.api.state(a).round.week;
  const rank = (user,ids) => f.api.rank(user,{week,slot:'mon-10',ids});
  assert.throws(()=>rank(a,[first,second,first,later]), status(400));
  assert.throws(()=>rank(a,[first,first]), status(400));
  assert.throws(()=>rank(a,[later]), status(409));
  assert.throws(()=>rank(b,[second]), status(404));
  rank(a,[first,second]);
  rank(c,[second]);
  assert.deepEqual(f.api.state(a).ranks, {'mon-10':[first,second]});
  assert.deepEqual(f.api.state(b).ranks, {});
  assert.deepEqual(f.api.state(c).ranks, {'mon-10':[second]});
  const otherView = f.api.state(b).matches[0].partner;
  for (const key of ['ranks','dateTypes','slots','profileElo','reliabilityElo']) assert.ok(!(key in otherView));
  assert.deepEqual(otherView.shared.map(x=>x.slot), ['mon-10']);
  assert.ok(!('score' in otherView.shared[0]));
  f.setTime(cutoff);
  const dates = f.dates(a).sort((x,y)=>x.startsAt-y.startsAt);
  assert.deepEqual(dates.map(x=>x.partnerId), [c,d]);
  assert.ok(dates[0].endsAt <= dates[1].startsAt);
  assert.equal(f.dates(b).length, 0);
  assert.throws(()=>f.api.messages(b,first), status(403));
  // A positive vote from the previous round cannot unlock photos or chat.
  assert.throws(()=>f.api.photo(a,b), status(403));
  assert.equal(f.api.vote(b,a,'profile',2).stage, 'profile');
});

test('a flexible pair can move to another shared time to accommodate a second date', t => {
  const f = fixture(t);
  const flexible = {...morning,slots:['mon-10','tue-10']};
  // The higher scoring A/B pair initially gets Monday. C cannot move.
  const a = f.user('A',flexible), b = f.user('B',flexible), c = f.user('C',{...morning,dateTypes:{coffee:2}});
  f.mutual(a,b);
  f.mutual(a,c);
  f.setTime(cutoff);
  const dates = f.dates(a);
  assert.equal(dates.length, 2);
  assert.equal(f.dates(c)[0].startsAt, Date.parse('2027-03-08T15:00Z'));
  assert.equal(f.dates(b)[0].startsAt, Date.parse('2027-03-09T15:00Z'));
});

test('first choice beats higher interest when both candidates reciprocate the ranking', t => {
  const f = fixture(t);
  const a = f.user('A'), b = f.user('B'), c = f.user('C');
  const ab = f.mutual(a,b,1), ac = f.mutual(a,c,3);
  const rank = (id,ids) => f.api.rank(id,{week:weekOf(cutoff-1),slot:'mon-10',ids});
  rank(a,[ac,ab]);
  rank(a,[ab,ac]);
  rank(b,[ab]);
  rank(c,[ac]);
  f.setTime(cutoff);
  assert.deepEqual(f.dates(a).map(d=>d.partnerId), [b]);
});

test('existing reservations block partial overlaps for either participant but permit adjacent slots', () => {
  const profile = {...morning,slots:['mon-10','tue-10']};
  const options = compatible(profile,profile,weekOf(cutoff-1));
  const pair = {user_a:'A',user_b:'B',options};
  const existing = [
    {user_a:'C',user_b:'A',starts_at:options[0].endsAt-1,ends_at:options[0].endsAt+60000},
    {user_a:'B',user_b:'D',starts_at:options[1].startsAt-60000,ends_at:options[1].startsAt}
  ];
  assert.equal(arrange([pair],existing)[0].option.slot,'tue-10');
  existing[1].ends_at++;
  assert.deepEqual(arrange([pair],existing), []);
});

test('incompatible profiles stay out of discovery and cannot be rated by ID', t => {
  const f = fixture(t);
  const a = f.user('A');
  for (const [name,choices] of [
    ['B',{...morning,slots:['wed-10']}],
    ['C',{...morning,dateTypes:{coffee:0,walk:3}}],
    ['D',{...morning,seeking:'Women'}]
  ]) {
    const b = f.user(name, choices);
    assert.throws(()=>f.api.vote(a,b,'profile',1), status(404));
  }
  assert.deepEqual(f.api.discover(a), []);
  const museum = {slots:['thu-14'],dateTypes:{museum:3}};
  assert.deepEqual(compatible(museum,museum,Date.UTC(2027,10,22)), []);
  assert.equal(compatible(museum,museum,Date.UTC(2027,10,29)).length, 1);
});

test('pause, block and a changed schedule disqualify previously eligible pairs before assignment', t => {
  const f = fixture(t);
  const a = f.user('A'), b = f.user('B'), c = f.user('C'), d = f.user('D');
  const paused = f.mutual(a,b);
  f.mutual(a,c);
  f.mutual(a,d);
  f.api.setPaused(b,true);
  f.api.block(c,a);
  f.api.saveOnboarding(d,{...f.api.rawProfile(d),slots:['thu-10']});
  assert.throws(()=>f.api.rank(a,{week:weekOf(cutoff-1),slot:'mon-10',ids:[paused]}), status(409));
  f.setTime(cutoff);
  for (const id of [a,b,c,d]) assert.deepEqual(f.dates(id), []);
  assert.deepEqual(f.api.state(a).matches, []);
});

test('early test draw leaves real users in their original round and rejects retries', t => {
  const f = fixture(t);
  const a = f.user('A'), b = f.user('B');
  const x = f.user('X',morning,true), y = f.user('Y',morning,true);
  const week = f.api.state(a).round.week;
  f.mutual(a,b);
  f.mutual(x,y);
  assert.throws(()=>f.api.drawTestRound(a,week), status(404));
  assert.throws(()=>f.api.vote(a,x,'profile',3), status(403));
  assert.deepEqual(f.api.drawTestRound(x,week), {assigned:1});
  assert.throws(()=>f.api.drawTestRound(y,week), status(409));
  assert.equal(f.api.state(x).round.week, week+7*86400000);
  assert.equal(f.api.state(a).round.week, week);
  assert.equal(f.dates(x).length, 1);
  assert.equal(f.dates(a).length, 0);
  f.setTime(cutoff);
  assert.equal(f.dates(a).length, 1);
  assert.equal(f.dates(x).length, 1);
});

test('an evening filter prioritizes evening preferences independently of weekend coffee', t => {
  const f=fixture(t);
  const both={slots:['thu-19','sat-10'],dateTypes:{coffee:3,dinner:3}};
  const viewer=f.user('Viewer',both);
  const coffee=f.user('Coffee',{...both,dateTypes:{coffee:3,dinner:1}});
  const dinner=f.user('Dinner',{...both,dateTypes:{coffee:2,dinner:2}});
  const pool=f.api.state(viewer).discover;
  assert.deepEqual(pool.map(p=>p.id),[coffee,dinner]);
  assert.deepEqual(pool.map(p=>p.slotOrder['thu-19']),[1,0]);
  assert.deepEqual(pool.map(p=>p.slotOrder['sat-10']),[0,1]);
  assert.ok(!pool.some(p=>p.shared.some(option=>'score' in option)));
});

test('event choices never recombine a time with an activity selected for a different day', t => {
  const f=fixture(t);
  const a=f.user('A',{eventRatings:{'wed-19-dinner':3,'thu-19-dessert':2}});
  const b=f.user('B',{eventRatings:{'wed-19-dessert':2,'thu-19-dinner':3}});
  assert.deepEqual(f.api.discover(a),[]);
  assert.deepEqual(f.api.discover(b),[]);
  assert.throws(()=>f.api.vote(a,b,'profile',2),status(404));

  const legacy=f.user('Legacy',{slots:['wed-19','thu-19'],dateTypes:{dinner:2}});
  assert.deepEqual(f.api.state(legacy).profile.eventRatings,{'wed-19-dinner':2,'thu-19-dinner':2});
  assert.deepEqual(f.api.person(a,legacy).shared.map(o=>o.id),['wed-19-dinner']);
  assert.deepEqual(f.api.person(legacy,b).shared.map(o=>o.id),['thu-19-dinner']);
  f.mutual(a,legacy);
  f.setTime(cutoff);
  const [date]=f.dates(legacy);
  assert.equal(date.startsAt,startOf(weekOf(cutoff-1),'wed-19'));
  assert.equal(date.area,'Park Slope');
  assert.match(date.place,/Bareburger/);
});

test('invalid event choices cannot fall back to old slots or replace saved preferences', t => {
  const f=fixture(t), a=f.user('A');
  const profile=f.api.rawProfile(a);
  for (const eventRatings of [null,[],{}, {'thu-19-drinks':2}, {'wed-10-coffee':0},
    ...[-1,1.5,4,'2'].map(value=>({'fri-19-drinks':value}))]) {
    assert.throws(()=>f.api.saveOnboarding(a,{...profile,eventRatings}),status(400));
  }
  assert.deepEqual(f.api.state(a).profile.eventRatings,{'mon-10-coffee':3});
  f.api.saveOnboarding(a,{...profile,eventRatings:{'sat-15-coffee':3,'sun-13-coffee':1,'sat-10-brunch':0}});
  const saved=f.api.state(a).profile;
  assert.deepEqual(saved.slots,['sat-15','sun-13']);
  assert.deepEqual(saved.eventRatings,{'sat-15-coffee':3,'sun-13-coffee':1});
});

test('two events at the same time have independent discovery orders and share one date limit', t => {
  const f=fixture(t);
  const a=f.user('A',{eventRatings:{'thu-19-dinner':3,'thu-19-dessert':3}});
  const b=f.user('B',{eventRatings:{'thu-19-dinner':3,'thu-19-dessert':1}});
  const c=f.user('C',{eventRatings:{'thu-19-dinner':1,'thu-19-dessert':2}});
  const people=f.api.discover(a);
  assert.deepEqual(people.map(p=>p.id),[b,c]);
  assert.deepEqual(people.map(p=>p.eventOrder['thu-19-dinner']),[0,1]);
  assert.deepEqual(people.map(p=>p.eventOrder['thu-19-dessert']),[1,0]);
  assert.ok(people.every(p=>!('eventRatings' in p)));
  f.mutual(a,b);
  const ac=f.mutual(a,c);
  f.api.rank(a,{week:weekOf(cutoff-1),slot:'thu-19',ids:[ac]});
  f.setTime(cutoff);
  assert.deepEqual(f.dates(a).map(d=>[d.partnerId,d.activity]),[[c,'Dessert']]);
  assert.deepEqual(f.dates(b),[]);
});

test('Friday drinks use the NYC holiday date and reveal the exact venue only at assignment', t => {
  const event='fri-19-drinks', choices={eventRatings:{[event]:3}};
  const christmas=fixture(t,Date.parse('2026-12-17T23:00Z'));
  const x=christmas.user('X',choices), y=christmas.user('Y',choices);
  const state=christmas.api.state(x);
  assert.equal(state.catalog.events.find(o=>o.id===event).available,false);
  assert.deepEqual(state.discover,[]);
  assert.throws(()=>christmas.api.vote(x,y,'profile',2),status(404));

  // Christmas Eve at 7:30 pm in New York is already Christmas Day in UTC.
  const deadline=Date.parse('2027-12-16T23:00Z'), f=fixture(t,deadline);
  const a=f.user('A',choices), b=f.user('B',choices);
  f.mutual(a,b);
  const {catalog,matches}=f.api.state(a);
  const listing=catalog.events.find(o=>o.id===event);
  assert.equal(listing.available,true);
  assert.equal(listing.startsAt,Date.parse('2027-12-25T00:30Z'));
  assert.equal(matches[0].partner.shared[0].area,'West Village');
  for(const item of [...catalog.types,...catalog.events,...matches[0].partner.shared]) {
    for(const key of ['place','url','venueUrl']) assert.ok(!(key in item));
  }
  f.setTime(deadline);
  const [date]=f.dates(a);
  assert.equal(date.startsAt,listing.startsAt);
  assert.equal(date.area,listing.area);
  assert.match(date.place,/18 Greenwich Ave/);
  assert.match(date.venueUrl,/rosemarysnyc\.com/);
  assert.equal(f.dates(b)[0].place,date.place);
});
