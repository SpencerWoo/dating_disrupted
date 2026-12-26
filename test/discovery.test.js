import {test} from 'node:test';
import assert from 'node:assert/strict';
import {eventLists, turn} from '../client/assets/discovery.js';
import {openDatabase} from '../server/database.js';
import {createDating} from '../server/dating.js';
import {seedTestAccounts} from '../server/seed.js';

const dinner = {id:'wed-19-dinner',slot:'wed-19',type:'dinner'};
const dessert = {id:'wed-19-dessert',slot:'wed-19',type:'dessert'};
const person = (id, extra = {}) => ({
  id, displayName:id, age:30, city:'Brooklyn', interests:'Music', shared:[dinner,dessert],
  eventOrder:{[dinner.id]:1,[dessert.id]:0}, matchId:id, ...extra,
});
const match = (id,stage,myProfileInterest,myPhotoInterest=null) =>
  ({id,stage,myProfileInterest,myPhotoInterest});
const ids = people => people.map(p => p.id);

test('only active choices are picks, and photo review can be both a pick and my turn', () => {
  const matches = [
    match('incoming','profile',null), match('outgoing','profile',3),
    match('photos-ready','photos',2), match('photos-sent','photos',1,3),
    match('mutual','eligible',1,1), match('assigned','matched',1,1),
    match('closed','closed',2,0), match('expired','expired',2), match('pass','profile',0),
  ];
  const discover = [person('new',{matchId:null}), ...matches.map(m => person(m.id)), person('missing')];
  matches.push(match('paused','profile',3));
  const {review,picks} = eventLists({matches,discover});
  assert.deepEqual(ids(review), ['new','incoming','photos-ready']);
  assert.deepEqual(ids(picks), ['outgoing','photos-ready','photos-sent','mutual']);
  assert.deepEqual(ids(matches.filter(turn)), ['incoming','photos-ready']);
  assert.equal(picks[0], discover[2]);
  assert.equal('myProfileInterest' in picks[0], false);
});

test('event IDs, ordering and filters apply to both lists while totals span other events', () => {
  const discover = [
    person('first'),
    person('second',{age:29,city:'Queens',bio:'Film lover',eventOrder:{[dinner.id]:0,[dessert.id]:1}}),
    person('third',{shared:[dessert],age:31,eventOrder:{[dessert.id]:2}}),
  ];
  const state = {discover,matches:discover.map(p=>match(p.id,'photos',3))};
  const byDinner = eventLists(state,{pool:dinner.id});
  for (const key of ['review','picks']) {
    assert.deepEqual(ids(byDinner[key]), ['second','first']);
    assert.deepEqual(ids(byDinner[key+'All']), ['first','second','third']);
    assert.deepEqual(ids(eventLists(state,{pool:dessert.id})[key]), ['first','second','third']);
    assert.deepEqual(ids(eventLists(state,{query:'  FiLM '})[key]), ['second']);
    assert.deepEqual(ids(eventLists(state,{filters:{min:'30',max:'30',city:'Brooklyn'}})[key]), ['first']);
    assert.deepEqual(ids(eventLists(state,{filters:{city:'Queens'}})[key]), ['second']);
    assert.deepEqual(ids(eventLists(state,{filters:{type:'dinner'}})[key+'All']), ['first','second']);
    assert.deepEqual(ids(eventLists(state,{pool:dessert.id,filters:{type:'dinner'}})[key]), []);
  }
  assert.deepEqual(ids(state.discover), ['first','second','third']);
});

test('Alex sees Avery in both shared events and Pia in Wednesday dinner until the draw', t => {
  const store = openDatabase(':memory:');
  t.after(()=>store.close());
  const dating = createDating(store,{now:()=>Date.parse('2026-12-14T16:00Z')});
  const accounts = seedTestAccounts(store,dating);
  const id = name => accounts.find(a=>a.name===name).id;
  const alex = id('Alex'), avery = id('Avery'), pia = id('Pia');
  dating.vote(alex,avery,'profile',3);
  dating.vote(alex,pia,'profile',2);
  const state = dating.state(alex);
  assert.deepEqual(ids(eventLists(state).picks).sort(), [avery,pia].sort());
  assert.deepEqual(ids(eventLists(state,{pool:'thu-19-dinner'}).picks), [avery]);
  assert.deepEqual(ids(eventLists(state,{pool:'sat-10-coffee'}).picks), [avery]);
  assert.deepEqual(ids(eventLists(state,{pool:dinner.id}).picks), [pia]);
  assert.equal(eventLists(dating.state(avery)).picks.some(p=>p.id===alex), false);
  assert.equal(eventLists(dating.state(avery)).review.some(p=>p.id===alex), true);
  dating.vote(avery,alex,'profile',2);
  const unlocked = eventLists(dating.state(alex),{query:'Avery'});
  assert.deepEqual(ids(unlocked.review), [avery]);
  assert.deepEqual(ids(unlocked.picks), [avery]);
  dating.vote(alex,avery,'photo',3);
  dating.vote(avery,alex,'photo',3);
  assert.deepEqual(ids(eventLists(dating.state(alex),{query:'Avery'}).picks), [avery]);
  dating.drawTestRound(alex,state.round.week);
  assert.deepEqual(eventLists(dating.state(alex)).picks, []);
});
