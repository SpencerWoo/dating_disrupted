import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRatings } from '../server/ratings.js';

// In-memory subset of the existing tables. No app, auth, fixtures, or network.
function fixture(t, path=':memory:') {
  const db = new DatabaseSync(path, {enableForeignKeyConstraints:true});
  if (path===':memory:') t.after(() => db.close());
  db.exec(`
    CREATE TABLE users(id TEXT PRIMARY KEY);
    CREATE TABLE matches(id TEXT PRIMARY KEY,user_a TEXT,user_b TEXT);
    CREATE TABLE interests(match_id TEXT,user_id TEXT,profile_interest INTEGER,photo_interest INTEGER,
      updated_at INTEGER,PRIMARY KEY(match_id,user_id));
    CREATE TABLE dates(id TEXT PRIMARY KEY,match_id TEXT,agreed_at INTEGER);
    CREATE TABLE feedback(date_id TEXT,author_id TEXT,body_json TEXT,created_at INTEGER,
      PRIMARY KEY(date_id,author_id));
    INSERT INTO users VALUES('a'),('b'),('c'),('d');
    INSERT INTO matches VALUES('ab','a','b'),('ac','a','c'),('ad','a','d');
    INSERT INTO dates VALUES('date','ab',1),('repeat','ab',2),('declined','ab',NULL);
  `);
  const report = (author,body,dateId='date',time=1) =>
    db.prepare('INSERT INTO feedback VALUES(?,?,?,?)').run(dateId,author,JSON.stringify(body),time);
  return {db,report};
}
const met = (punctuality='on-time') => ({attendance:'met',punctuality});
const absent = {attendance:'did-not-meet',notice:'none'};
const cancelled = {attendance:'cancelled',cancellation:'day-of',notice:'advance'};
const initial = {profileElo:1500,reliabilityElo:1500};
const zero = {yes:0,total:0};
const empty = {age:zero,photo:zero,profile:zero};

test('private fractional profile votes change only their subject, once per direction', t=>{
  for (const [value,profileElo] of [1488,1496,1504,1512].entries()) {
    const {db}=fixture(t);
    const ratings=createRatings(db);
    assert.deepEqual(ratings.scores('a'),initial);
    ratings.profileVote('ab','a','b',value);
    ratings.profileVote('ab','a','b',value);
    assert.deepEqual(ratings.scores('a'),initial);
    assert.deepEqual(ratings.scores('b'),{profileElo,reliabilityElo:1500});
    ratings.profileVote('ab','b','a',0);
    assert.ok(ratings.scores('a').profileElo<1500);
    assert.throws(()=>ratings.profileVote('ac','b','c',1));
    assert.throws(()=>ratings.profileVote('ac','a','a',1));
    assert.throws(()=>ratings.profileVote('ac','a','c',4));
    assert.throws(()=>ratings.profileVote('ac','a','c',1.5));
    assert.deepEqual(ratings.scores('c'),initial);
  }
});

test('historical votes replay by time against the rater’s Elo, ignoring photos and nulls', t=>{
  const {db}=fixture(t);
  db.exec(`INSERT INTO interests VALUES
    ('ab','a',3,0,3),('ac','c',3,NULL,1),('ad','d',3,1,2),('ad','a',NULL,3,4)`);
  const ratings=createRatings(db);
  assert.equal(ratings.scores('a').profileElo,1524);
  assert.equal(ratings.scores('b').profileElo,1513);
  assert.deepEqual(ratings.scores('d'),initial);
  db.exec('UPDATE interests SET photo_interest=3,updated_at=99');
  ratings.profileVote('ab','a','b',3);
  const before=['a','b','c','d'].map(ratings.scores);
  const restarted=createRatings(db);
  assert.deepEqual(['a','b','c','d'].map(restarted.scores),before);
  assert.equal(restarted.scores('b').profileElo,1513);
  assert.equal(restarted.scores('a').profileElo,1524);
});

test('paired reports count only explicit accuracy answers about the other participant', t=>{
  const {db,report}=fixture(t);
  const ratings=createRatings(db);
  report('a',{self:met(),other:met(),ageAccurate:'Yes',photoAccurate:'No',accurate:'Prefer not to answer',chemistry:'Yes',notes:'Keep private'});
  ratings.feedback('date');
  assert.deepEqual(ratings.accuracy('b'),empty);
  assert.deepEqual(ratings.scores('a'),initial);
  report('b',{self:met(),other:met(),accurate:'No',chemistry:'No',respectful:'No'});
  ratings.feedback('date');
  ratings.feedback('date');
  const restarted=createRatings(db);
  assert.deepEqual(restarted.accuracy('a'),{age:zero,photo:zero,profile:{yes:0,total:1}});
  assert.deepEqual(restarted.accuracy('b'),{age:{yes:1,total:1},photo:{yes:0,total:1},profile:zero});
  for (const id of ['a','b']) assert.deepEqual(restarted.scores(id),{profileElo:1500,reliabilityElo:1512});
  report('a',{self:met(),other:met(),accurate:'Yes',photoAccurate:'Yes'},'repeat',2);
  report('b',{self:met(),other:met(),accurate:'Yes'},'repeat',2);
  const replay=createRatings(db);
  assert.deepEqual(replay.accuracy('a').profile,{yes:1,total:2});
  assert.deepEqual(replay.accuracy('b').photo,{yes:1,total:2});
  assert.equal(replay.scores('b').reliabilityElo,1524);
});

test('reliability ignores subjective feedback and disputed outcomes and penalizes corroborated incidents', t=>{
  for (const [self,observed,expected] of [
    [met(),met(),1512],
    [met('under-15'),met('under-15'),1497],
    [met('15-30'),met('15-30'),1494],
    [met('over-30'),met('over-30'),1491],
    [cancelled,cancelled,1491],
    [absent,absent,1488],
    [met(),absent,1500],
    [met(),met('over-30'),1500],
    [met('prefer-not'),met('prefer-not'),1500],
    [cancelled,{...cancelled,cancellation:'before-day'},1500],
    [{...cancelled,cancellation:'before-day'},{...cancelled,cancellation:'before-day'},1500],
    [absent,{...absent,notice:'advance'},1500],
    [{attendance:'prefer-not'},absent,1500]
  ]) {
    const {db,report}=fixture(t);
    report('a',{self,other:met(),chemistry:'No',notes:'irrelevant'});
    report('b',{self:met(),other:observed,accurate:'No',photoAccurate:'Yes',ageAccurate:'Yes',respectful:'No'});
    const ratings=createRatings(db);
    assert.deepEqual(ratings.scores('a'),{profileElo:1500,reliabilityElo:expected});
    if (self.attendance!=='met' || observed.attendance!=='met') assert.deepEqual(ratings.accuracy('a'),empty);
  }
});

test('caller rollback covers score, counts and replay markers; unagreed dates cannot count', t=>{
  const {db,report}=fixture(t);
  const ratings=createRatings(db);
  const answers={self:met(),other:met(),accurate:'Yes'};
  for (const id of ['a','b']) {
    report(id,answers,'declined');
    report(id,answers);
  }
  ratings.feedback('declined');
  assert.deepEqual(ratings.scores('a'),initial);
  db.exec('BEGIN IMMEDIATE');
  ratings.profileVote('ab','b','a',3);
  ratings.feedback('date');
  assert.deepEqual(ratings.scores('a'),{profileElo:1512,reliabilityElo:1512});
  db.exec('ROLLBACK');
  assert.deepEqual(ratings.scores('a'),initial);
  assert.deepEqual(ratings.accuracy('a'),empty);
  ratings.profileVote('ab','b','a',3);
  ratings.feedback('date');
  assert.deepEqual(ratings.scores('a'),{profileElo:1512,reliabilityElo:1512});
  assert.deepEqual(ratings.accuracy('a').profile,{yes:1,total:1});
});

test('scores and aggregate counts persist on disk with no duplicates across a database reopen', t=>{
  const dir=mkdtempSync(join(tmpdir(),'ratings-'));
  const path=join(dir,'test.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {db,report}=fixture(t,path);
  try {
    const ratings=createRatings(db);
    db.exec("INSERT INTO interests VALUES('ab','a',3,0,1)");
    ratings.profileVote('ab','a','b',3);
    for (const id of ['a','b']) report(id,{self:met(),other:met(),accurate:'Yes'});
    ratings.feedback('date');
  } finally { db.close(); }
  const reopened=new DatabaseSync(path);
  try {
    const ratings=createRatings(reopened);
    assert.deepEqual(ratings.scores('b'),{profileElo:1512,reliabilityElo:1512});
    assert.deepEqual(ratings.accuracy('b').profile,{yes:1,total:1});
  } finally { reopened.close(); }
});
