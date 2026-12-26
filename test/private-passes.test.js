import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {eventLists, turn} from '../client/assets/discovery.js';
import {openDatabase} from '../server/database.js';
import {createDating} from '../server/dating.js';

const image = {mime:'image/jpeg',bytes:readFileSync(new URL('../server/sample-photos/maya.jpg',import.meta.url))};
const cutoff = Date.parse('2027-03-04T23:00Z'); // Thursday, 6 pm in New York

function fixture(t, stage) {
  const store = openDatabase(':memory:');
  t.after(() => store.close());
  let time = cutoff - 3600000;
  const open = () => createDating(store,{now:()=>time});
  let api = open();
  function user(name) {
    const {id} = store.upsertGoogleUser({sub:name,email:name+'@example.test',given_name:name});
    api.putAlbum(id,[image,image]);
    api.saveOnboarding(id,{
      displayName:name,age:29,gender:'Nonbinary',seeking:'Everyone',city:'New York',
      bio:'Collecting stories',interests:'Music',lookingFor:'A relationship',
      slots:['mon-10','sat-10'],dateTypes:{coffee:3},
    });
    return id;
  }
  const viewer = user('Alex'), passer = user('Avery');
  if (stage === 'photo') {
    api.vote(viewer,passer,'profile',3);
    api.vote(passer,viewer,'profile',2);
  }
  return {
    viewer,passer,get api(){return api;},
    pass:()=>api.vote(passer,viewer,stage,0),
    pick:()=>api.vote(viewer,passer,stage,stage === 'photo' ? 1 : 3),
    restart(){api=open();},
    draw(){time=cutoff;api.sweep();},
  };
}

// Compare every client-facing projection. A match ID, a changed score or a
// lost photo permission can give away a pass even without an explicit notice.
function visibleToViewer({api,viewer,passer}) {
  const {catalog, ...state} = api.state(viewer);
  assert.deepEqual(api.matches(viewer),state.matches);
  assert.deepEqual(api.discover(viewer),state.discover);
  return {state,person:api.person(viewer,passer)};
}

function checkWaiting({api,viewer,passer}, stage) {
  const photos = stage === 'photo';
  const state = api.state(viewer);
  assert.equal(state.matches.length,1);
  const [m] = state.matches;
  assert.equal(m.stage,photos?'photos':'profile');
  assert.equal(m.partner.stage,m.stage);
  assert.equal(m.partner.id,passer);
  assert.equal(m.myProfileInterest,3);
  assert.equal(m.myPhotoInterest,photos?1:null);
  assert.equal(turn(m),false);
  assert.deepEqual(m.dates,[]);
  assert.equal(api.person(viewer,passer).photoUnlocked,photos);
  for (const index of [0,1]) {
    if (photos) assert.deepEqual(Buffer.from(api.photo(viewer,passer,index).bytes),image.bytes);
    else assert.throws(()=>api.photo(viewer,passer,index),{status:403});
  }
  for (const pool of ['','mon-10-coffee','sat-10-coffee']) {
    const {picks,review} = eventLists(state,{pool});
    assert.deepEqual(picks.map(p=>p.id),[passer]);
    assert.deepEqual(review,[]);
  }
  assert.throws(()=>api.send(viewer,m.id,{text:'Hello'}),{status:403});
  assert.throws(()=>api.rank(viewer,{week:state.round.week,slot:'mon-10',ids:[m.id]}),{status:409});
}

function checkHidden(api,me,them) {
  const state = api.state(me);
  assert.deepEqual(state.discover,[]);
  assert.deepEqual(state.matches,[]);
  assert.deepEqual(state.notifications,[]);
  assert.equal(state.metrics.private.fullMatches,0);
  assert.throws(()=>api.person(me,them),{status:404});
  assert.throws(()=>api.photo(me,them),{status:403});
}

function checkClosed({api,viewer,passer}) {
  for (const [me,them] of [[viewer,passer],[passer,viewer]]) {
    checkHidden(api,me,them);
    assert.throws(()=>api.vote(me,them,'profile',3),error=>[404,409].includes(error.status));
  }
}

for (const stage of ['profile','photo']) {
  for (const passFirst of [false,true]) {
    test('a '+stage+' pass '+(passFirst?'before':'after')+' a positive choice remains private through the draw', t=>{
      const f = fixture(t,stage);
      const expected = stage === 'photo' ? 'photos' : 'profile';
      if (!passFirst) assert.equal(f.pick().stage,expected);
      const before = visibleToViewer(f);
      f.pass();
      checkHidden(f.api,f.passer,f.viewer);
      assert.deepEqual(visibleToViewer(f),before);
      f.restart();
      assert.deepEqual(visibleToViewer(f),before);
      if (passFirst) {
        assert.deepEqual(eventLists(before.state).review.map(p=>p.id),[f.passer]);
        if (stage === 'photo') assert.equal(f.api.photo(f.viewer,f.passer,1).mime,'image/jpeg');
        assert.equal(f.pick().stage,expected);
      }
      checkWaiting(f,stage);
      checkHidden(f.api,f.passer,f.viewer);
      f.draw();
      checkClosed(f);
    });
  }

  test('an unanswered '+stage+' pass cannot produce a new introduction next round', t=>{
    const f = fixture(t,stage);
    f.pass();
    f.draw();
    f.restart();
    checkClosed(f);
  });
}

for (const action of ['block','report']) {
  test(action+' immediately overrides a private pass and revokes photo access', t=>{
    const f = fixture(t,'photo');
    f.pick();
    f.pass();
    checkWaiting(f,'photo');
    if (action === 'block') f.api.block(f.viewer,f.passer);
    else f.api.report(f.viewer,f.passer,{reason:'Spam',details:'Fake account'});
    checkClosed(f);
    f.api.unblock(f.viewer,f.passer);
    checkClosed(f);
  });
}
