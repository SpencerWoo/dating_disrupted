// Index 0 stays in profile_photos so existing accounts need no data copy.
// Removing that primary also removes its additional photos.
const schema = `CREATE TABLE IF NOT EXISTS profile_photo_extras (
  user_id TEXT NOT NULL REFERENCES profile_photos(user_id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 4),
  mime TEXT NOT NULL, bytes BLOB NOT NULL,
  PRIMARY KEY(user_id,position)
) STRICT;`;
const png = Buffer.from([137,80,78,71,13,10,26,10]);

function validate(photos, limit) {
  if (!Array.isArray(photos) || !photos.length || photos.length > limit)
    throw new TypeError('Choose between 1 and ' + limit + ' photos.');
  for (const photo of photos) {
    const {mime, bytes} = photo || {};
    if (bytes instanceof Uint8Array && bytes.length >= 16 && bytes.length <= 2*1024*1024) {
      const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (mime === 'image/jpeg' && b[0] === 255 && b[1] === 216 && b[2] === 255) continue;
      if (mime === 'image/png' && b.subarray(0,8).equals(png)) continue;
      if (mime === 'image/webp' && b.toString('latin1',0,4) === 'RIFF' && b.toString('latin1',8,12) === 'WEBP') continue;
    }
    throw new TypeError('Choose a JPEG, PNG, or WebP up to 2 MB per photo.');
  }
}

function writeAlbum(db, userId, extras, primary) {
  // Savepoints allow the sample-data transaction to encompass multiple albums.
  db.exec('SAVEPOINT write_album');
  try {
    if (primary) {
      db.prepare(`INSERT INTO profile_photos(user_id,mime,bytes) VALUES(?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET mime=excluded.mime,bytes=excluded.bytes`)
        .run(userId,primary.mime,primary.bytes);
      db.prepare('DELETE FROM profile_photo_extras WHERE user_id=?').run(userId);
    }
    const insert = db.prepare('INSERT INTO profile_photo_extras(user_id,position,mime,bytes) VALUES(?,?,?,?)');
    extras.forEach(({mime,bytes}, i) => insert.run(userId,i+1,mime,bytes));
    db.exec('RELEASE write_album');
  } catch (error) {
    db.exec('ROLLBACK TO write_album; RELEASE write_album');
    throw error;
  }
}

export function createPhotos(db) {
  db.exec(schema);
  const count = db.prepare(`SELECT
    (SELECT COUNT(*) FROM profile_photos WHERE user_id=?) +
    (SELECT COUNT(*) FROM profile_photo_extras WHERE user_id=?) AS total`);
  const primary = db.prepare('SELECT mime,bytes FROM profile_photos WHERE user_id=?');
  const extra = db.prepare('SELECT mime,bytes FROM profile_photo_extras WHERE user_id=? AND position=?');
  return {
    count(userId) {
      return count.get(userId,userId).total;
    },
    get(userId,index=0) {
      if (!Number.isInteger(index) || index<0 || index>4) return null;
      return (index === 0 ? primary.get(userId) : extra.get(userId,index)) ?? null;
    },
    replace(userId,photos) {
      validate(photos,5);
      writeAlbum(db,userId,photos.slice(1),photos[0]);
    }
  };
}

export function seedAlbum(db,userId,extras) {
  db.exec(schema);
  const eligible = db.prepare(`SELECT 1 FROM test_accounts t JOIN profile_photos p USING(user_id)
    WHERE t.user_id=? AND NOT EXISTS (
      SELECT 1 FROM profile_photo_extras WHERE user_id=t.user_id
    )`).get(userId);
  if (!eligible) return false;
  validate(extras,4);
  writeAlbum(db,userId,extras);
  return true;
}
