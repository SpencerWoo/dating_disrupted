import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createPhotos,seedAlbum} from '../server/photos.js';

// Synthetic headers and in-memory tables only, with one legacy primary.
const jpeg = n => ({mime:'image/jpeg',bytes:Buffer.from([255,216,255,n,...Array(12).fill(0)])});
const png = {mime:'image/png',bytes:Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,0,0,0,0,0])};
const webp = {mime:'image/webp',bytes:Buffer.from('RIFF0000WEBP0000')};
function fixture(t) {
  const db = new DatabaseSync(':memory:',{enableForeignKeyConstraints:true});
  t.after(()=>db.close());
  db.exec(`
    CREATE TABLE users(id TEXT PRIMARY KEY) STRICT;
    CREATE TABLE test_accounts(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE) STRICT;
    CREATE TABLE profile_photos(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      mime TEXT NOT NULL, bytes BLOB NOT NULL) STRICT;
    INSERT INTO users VALUES ('sample'),('blank'),('real');
    INSERT INTO test_accounts VALUES ('sample'),('blank');
  `);
  db.prepare("INSERT INTO profile_photos VALUES('sample','image/jpeg',?)").run(jpeg(1).bytes);
  return {db,photos:createPhotos(db)};
}

test('legacy primary is index zero, extras are ordered and replacement removes old photos', t=>{
  const {photos,db}=fixture(t);
  assert.equal(photos.count('sample'),1);
  assert.equal(photos.get('sample').bytes[3],1);
  assert.equal(photos.get('blank'),null);
  photos.replace('sample',[jpeg(2),png,webp,jpeg(3),jpeg(4)]);
  const reopened=createPhotos(db);
  assert.equal(reopened.count('sample'),5);
  assert.equal(reopened.get('sample').bytes[3],2);
  assert.equal(reopened.get('sample',1).mime,'image/png');
  assert.equal(reopened.get('sample',2).mime,'image/webp');
  assert.equal(reopened.get('sample',4).bytes[3],4);
  assert.equal(reopened.get('real',4),null);
  for (const i of [-1,0.5,'1',5,NaN,null]) assert.equal(photos.get('sample',i),null);
  photos.replace('sample',[jpeg(8)]);
  assert.equal(photos.count('sample'),1);
  assert.equal(photos.get('sample',1),null);
  assert.equal(photos.get('sample').bytes[3],8);
});

test('invalid image, type, count or size throws TypeError before any change', t=>{
  const {photos}=fixture(t);
  const bytes=Buffer.alloc(2*1024*1024+1);
  bytes.set(jpeg(1).bytes);
  for (const items of [[],null,{},Array(6).fill(jpeg(2)),[jpeg(2),null],
      [jpeg(2),{mime:'image/jpeg',bytes}],[{mime:'image/png',bytes:jpeg(1).bytes}],
      [{mime:'image/webp',bytes:webp.bytes.subarray(0,12)}],[{mime:'image/gif',bytes:png.bytes}]]) {
    assert.throws(()=>photos.replace('sample',items),TypeError);
    assert.equal(photos.get('sample').bytes[3],1);
    assert.equal(photos.count('sample'),1);
  }
  photos.replace('blank',[{mime:'image/jpeg',bytes:bytes.subarray(0,2*1024*1024)}]);
  assert.equal(photos.count('blank'),1);
});

test('a database failure rolls back the entire replacement including old extras', t=>{
  const {photos,db}=fixture(t);
  photos.replace('sample',[jpeg(2),jpeg(3)]);
  db.exec(`CREATE TRIGGER fail_extra BEFORE INSERT ON profile_photo_extras
    WHEN NEW.position=2 BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;`);
  assert.throws(()=>photos.replace('sample',[jpeg(4),jpeg(5),jpeg(6)]),/synthetic failure/);
  assert.equal(photos.count('sample'),2);
  assert.equal(photos.get('sample').bytes[3],2);
  assert.equal(photos.get('sample',1).bytes[3],3);
  db.exec("DELETE FROM users WHERE id='sample'");
  assert.equal(photos.count('sample'),0);
});

test('seeding only appends once to populated test accounts and joins the caller transaction', t=>{
  const {photos,db}=fixture(t);
  photos.replace('real',[jpeg(8)]);
  assert.equal(seedAlbum(db,'real',[jpeg(1)]),false);
  assert.equal(seedAlbum(db,'blank',[jpeg(1)]),false);
  assert.throws(()=>seedAlbum(db,'sample',Array(5).fill(jpeg(2))),TypeError);
  db.exec('BEGIN');
  assert.equal(seedAlbum(db,'sample',[jpeg(2),jpeg(3),png,webp]),true);
  assert.equal(photos.count('sample'),5);
  db.exec('ROLLBACK');
  assert.equal(photos.count('sample'),1);
  assert.equal(seedAlbum(db,'sample',[jpeg(2),jpeg(3)]),true);
  assert.equal(seedAlbum(db,'sample',[jpeg(9)]),false);
  assert.equal(photos.get('sample').bytes[3],1);
  assert.equal(photos.get('sample',1).bytes[3],2);
  assert.equal(photos.count('sample'),3);
  assert.equal(photos.count('real'),1);
  assert.equal(photos.count('blank'),0);
});
