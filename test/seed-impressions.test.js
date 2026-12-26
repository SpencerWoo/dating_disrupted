import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDatabase } from '../server/database.js';
import { createDating } from '../server/dating.js';
import { createPhotos } from '../server/photos.js';
import { seedTestAccounts } from '../server/seed.js';

test('local preview enriches sample profiles once and preserves edited albums and scenario histories', t => {
  const store = openDatabase(':memory:');
  t.after(() => store.close());
  const dating = createDating(store);
  const photos = createPhotos(store.db);
  const accounts = seedTestAccounts(store);
  const id = key => accounts.find(a => a.email === key+'@example.test').id;
  const metrics = key => dating.metrics(id(key)).public;
  assert.equal(metrics('maya').confirmedDates,8);
  assert.equal(photos.count(id('maya')),1);
  photos.replace(id('casey'),[photos.get(id('maya'))]);
  const anchors = ['alex','casey','record','active','chat-only','mixed','new','draft','photo-ready'];
  const before = anchors.map(metrics);

  seedTestAccounts(store,dating);
  assert.deepEqual(anchors.map(metrics),before);
  assert.equal(photos.count(id('casey')),1);
  assert.equal(photos.count(id('new')),0);
  assert.equal(photos.count(id('draft')),0);
  assert.equal(photos.count(id('photo-ready')),1);
  assert.ok(photos.count(id('alex')) > 1);
  assert.equal(photos.count(id('maya')),5);
  const maya = metrics('maya');
  assert.equal(maya.confirmedDates,18);
  assert.equal(maya.lateArrivals,1);
  assert.equal(maya.cancellations,1);
  assert.equal(maya.reliability,94);
  assert.equal(maya.enjoyment,90);
  assert.deepEqual(maya.traits,['Warm','Funny','Charming']);
  for (const key of ['maya','theo','sofia','jordan']) {
    const stats = metrics(key);
    assert.ok(stats.sampleHistory);
    assert.equal(stats.traits.length,3);
    assert.ok(stats.enjoyment > 0 && stats.reliability > 0);
  }

  // Removing all extras while keeping the original cover must survive a restart.
  photos.replace(id('maya'),[photos.get(id('maya'))]);
  seedTestAccounts(store,dating);
  assert.equal(photos.count(id('maya')),1);
  assert.deepEqual(metrics('maya'),maya);
});
