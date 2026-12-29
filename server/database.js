import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID, randomBytes, createHash } from 'node:crypto';

export const randomToken = () => randomBytes(32).toString('base64url');
export const hashToken = token => createHash('sha256').update(token).digest('hex');
export const erasedKey = sub => 'erased:' + hashToken('dating-disrupted:safety:' + sub);
export const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
export const OAUTH_TTL = 10 * 60 * 1000;

export function openDatabase(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  if (path !== ':memory:') chmodSync(path, 0o600);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      google_sub TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_login_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS profiles (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      display_name TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      interests TEXT NOT NULL DEFAULT '',
      looking_for TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf_token TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS oauth_attempts (
      token_hash TEXT PRIMARY KEY,
      state_hash TEXT NOT NULL,
      nonce TEXT NOT NULL,
      code_verifier TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
  `);
  if (db.prepare('PRAGMA user_version').get().user_version < 1) db.exec('PRAGMA user_version = 1');

  const getUser = id => db.prepare(`
    SELECT id, email, created_at AS createdAt FROM users WHERE id = ?
  `).get(id);
  const getProfile = id => db.prepare(`
    SELECT display_name AS displayName, city, bio, interests,
      looking_for AS lookingFor, updated_at AS updatedAt
    FROM profiles WHERE user_id = ?
  `).get(id);

  return {
    db,
    close: () => db.close(),
    getUser,
    getProfile,
    upsertGoogleUser(identity, erasedId) {
      const now = new Date().toISOString();
      db.exec('BEGIN IMMEDIATE');
      try {
        // Google subject is the identity; email addresses may change.
        let user = db.prepare('SELECT id FROM users WHERE google_sub = ?').get(identity.sub);
        if (!user && erasedId) {
          const result=db.prepare(`UPDATE users SET google_sub=?,email=?,created_at=?,last_login_at=?
            WHERE id=? AND google_sub=? AND email=''`).run(identity.sub,identity.email,now,now,erasedId,
              erasedKey(identity.sub));
          if (result.changes!==1) throw new Error('Invalid returning account');
          db.prepare('UPDATE profiles SET display_name=?,updated_at=? WHERE user_id=?')
            .run((identity.given_name || identity.name || '').slice(0,80),now,erasedId);
          user={id:erasedId};
        } else if (!user) {
          user = { id: randomUUID() };
          db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?)')
            .run(user.id, identity.sub, identity.email, now, now);
          db.prepare('INSERT INTO profiles (user_id, display_name, updated_at) VALUES (?, ?, ?)')
            .run(user.id, (identity.given_name || identity.name || '').slice(0, 80), now);
        } else {
          db.prepare('UPDATE users SET email = ?, last_login_at = ? WHERE id = ?')
            .run(identity.email, now, user.id);
        }
        db.exec('COMMIT');
        return getUser(user.id);
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    saveProfile(id, profile) {
      db.prepare(`UPDATE profiles SET display_name = ?, city = ?, bio = ?, interests = ?,
        looking_for = ?, updated_at = ? WHERE user_id = ?`)
        .run(profile.displayName, profile.city, profile.bio, profile.interests,
          profile.lookingFor, new Date().toISOString(), id);
      return getProfile(id);
    },
    createSession(userId, now = Date.now()) {
      const token = randomToken();
      const csrfToken = randomToken();
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)')
        .run(hashToken(token), userId, csrfToken, now + SESSION_TTL);
      return { token, csrfToken };
    },
    getSession(token, now = Date.now()) {
      if (!token) return null;
      return db.prepare(`SELECT user_id AS userId, csrf_token AS csrfToken
        FROM sessions WHERE token_hash = ? AND expires_at > ?`).get(hashToken(token), now) || null;
    },
    deleteSession(token) {
      if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
    },
    createOAuthAttempt({ state, nonce, codeVerifier }, now = Date.now()) {
      const token = randomToken();
      db.prepare('INSERT INTO oauth_attempts VALUES (?, ?, ?, ?, ?)')
        .run(hashToken(token), hashToken(state), nonce, codeVerifier, now + OAUTH_TTL);
      return token;
    },
    consumeOAuthAttempt(token, state, now = Date.now()) {
      if (!token || !state) return null;
      // Atomic delete/return makes every attempt single-use, including invalid callbacks.
      const attempt = db.prepare(`DELETE FROM oauth_attempts WHERE token_hash = ?
        RETURNING state_hash AS stateHash, nonce, code_verifier AS codeVerifier,
          expires_at AS expiresAt`).get(hashToken(token));
      if (!attempt || attempt.stateHash !== hashToken(state) || attempt.expiresAt <= now) return null;
      return attempt;
    },
    prune(now = Date.now()) {
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
      db.prepare('DELETE FROM oauth_attempts WHERE expires_at <= ?').run(now);
    },
  };
}
