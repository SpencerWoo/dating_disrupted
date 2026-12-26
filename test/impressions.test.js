import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeImpressions, validateImpressions } from '../server/impressions.js';

const fail = (status, message) => { throw Object.assign(new Error(message), {status}); };
const arrival = (punctuality='on-time') => ({attendance:'met', punctuality});
const cancelled = cancellation => ({attendance:'cancelled', cancellation});
const missed = notice => ({attendance:'did-not-meet', notice});
const none = {reliability:null, enjoyment:null, traits:[], cancellations:0};

function date(partnerId, answers={}, self=arrival(), observed=self) {
  return {
    partnerId,
    mine:{self,other:arrival(),enjoyment:'No',traits:['Intelligent']},
    theirs:{self:arrival(),other:observed,notes:'private',chemistry:'Yes',...answers},
  };
}

test('optional survey fields are validated and discarded if the author did not meet the partner', () => {
  const body = {self:arrival(),other:arrival()};
  const empty = {enjoyment:null,traits:[]};
  assert.deepEqual(validateImpressions(body,fail),empty);
  assert.deepEqual(validateImpressions({...body,enjoyment:''},fail),empty);
  const valid = {enjoyment:'Prefer not to answer',traits:['Charming','Easy to talk to']};
  assert.deepEqual(validateImpressions({...body,...valid},fail),valid);
  for (const unobserved of [{self:missed('none')},{other:cancelled('day-of')}]) {
    assert.deepEqual(validateImpressions({...body,...valid,...unobserved},fail),empty);
  }
  for (const invalid of [
    {enjoyment:true}, {enjoyment:'yes'}, {traits:null}, {traits:'Funny'},
    {traits:['Warm','Warm']}, {traits:['Unknown']}, {traits:[{}]},
  ]) {
    assert.throws(()=>validateImpressions({...body,...invalid},fail),{status:400});
  }
});

test('repeat dates cannot meet the three-person threshold for any public signal', () => {
  const yes = {enjoyment:'Yes',traits:['Warm','Funny']};
  const reports = [date('A',yes),date('A',yes),date('B',yes),date('B',yes)];
  assert.deepEqual(summarizeImpressions(reports),none);
  reports.push(date('C',{},arrival('under-15')));
  assert.deepEqual(summarizeImpressions(reports),{...none,reliability:80});
});

test('only partners’ latest explicit answers count, and no names, notes or individual votes escape', () => {
  const reports = [
    date('a',{enjoyment:'No',traits:['Funny','Charming','Warm','Curious']}),
    date('b',{enjoyment:'No',traits:['Funny','Charming','Warm','Curious']}),
    date('c',{enjoyment:'Yes',traits:['Funny','Charming','Warm','Curious']}),
    date('a',{enjoyment:'Yes',traits:['Funny']}),
    date('a',{enjoyment:'Prefer not to answer'}),
    date('d',{traits:['Curious','Funny','<unexpected>']}),
  ];
  assert.deepEqual(summarizeImpressions(reports),{
    reliability:100, enjoyment:67, traits:['Funny','Curious','Warm'], cancellations:0,
  });
});

test('missing, disputed or unconfirmed meetings never count as enjoyment or trait evidence', () => {
  const yes = {enjoyment:'Yes',traits:['Warm']};
  const partial = date('C',yes);
  const reports = [date('A',yes),date('B',yes),
    {...partial,mine:null}, {...partial,theirs:null},
    date('D',yes,missed('none'),arrival()),
    date('E',{...yes,self:cancelled('before-day')},arrival('prefer-not')),
    {...partial,mine:{...partial.mine,other:missed('none')},partnerId:null},
    {...partial,mine:{...partial.mine,other:missed('none')}},
  ];
  assert.deepEqual(summarizeImpressions(reports),{...none,reliability:100});
  assert.deepEqual(summarizeImpressions([date('a'),date('b'),date('c')]),{...none,reliability:100});
});

test('reliability counts corroborated outcomes while cancellation totals include advance notice', () => {
  const reports = [
    date(1),date(2),date(3,{},arrival('over-30')),
    date(4,{},missed('none')),date(5,{},cancelled('day-of')),
    date(6,{},arrival('15-30'),arrival('under-15')),
    date(7,{},arrival('prefer-not')),date(8,{},missed('advance')),
    date(9,{},cancelled('before-day')),date(10,{},arrival(),cancelled('unknown')),
  ];
  assert.deepEqual(summarizeImpressions(reports),{...none,reliability:40,cancellations:3});
  const no = {enjoyment:'No'};
  assert.deepEqual(summarizeImpressions([1,2,3].map(id=>date(id,no,arrival('15-30')))),
    {...none,reliability:0,enjoyment:0});
});
