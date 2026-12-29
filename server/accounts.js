import { randomUUID } from 'node:crypto';
import { erasedKey, hashToken, randomToken, SESSION_TTL } from './database.js';
import { preserveFraudRecipients } from './moderation.js';
import { clearMailAccount } from './mail.js';

const recent = 15 * 60 * 1000;

export function migrateAccounts(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_alerts (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, label TEXT NOT NULL, created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_alert_recipient ON account_alerts(user_id,created_at);
    CREATE TABLE IF NOT EXISTS deletion_tickets (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf_token TEXT NOT NULL, expires_at INTEGER NOT NULL
    ) STRICT;
  `);
}

// A verified returning subject may start over, but cannot bypass a block,
// an outstanding report or a suspension by deleting and signing in again.
export function previousAccount(db, sub) {
  return db.prepare('SELECT id, email = ? AS erased FROM users WHERE google_sub IN (?,?)')
    .get('', sub, erasedKey(sub));
}

export function eraseAccount(db, userId, now) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const user = db.prepare('SELECT google_sub FROM users WHERE id=?').get(userId);
    if (!user) throw new Error('Missing account');
    preserveFraudRecipients(db,userId);
    const matches = db.prepare('SELECT id,user_a,user_b FROM matches WHERE user_a=? OR user_b=?').all(userId,userId);
    const removed = new Set(matches.map(row=>row.id));
    // Ranks are private JSON lists shared across a slot. Keep everyone else's order.
    db.prepare('DELETE FROM pool_ranks WHERE user_id=?').run(userId);
    for (const row of db.prepare('SELECT rowid,ids FROM pool_ranks').all()) {
      const ids = JSON.parse(row.ids);
      const remaining = ids.filter(id=>!removed.has(id));
      if (remaining.length!==ids.length) db.prepare('UPDATE pool_ranks SET ids=? WHERE rowid=?').run(JSON.stringify(remaining),row.rowid);
    }
    for (const match of matches) {
      const other = match.user_a===userId ? match.user_b : match.user_a;
      for (const date of db.prepare('SELECT * FROM dates WHERE match_id=?').all(match.id)) {
        if (date.status==='agreed' && date.ends_at>now) {
          db.prepare('INSERT INTO account_alerts VALUES(?,?,?,?,?)')
            .run(randomUUID(),other,'cancelled',String(date.starts_at),now);
        }
        for (const table of ['notifications','date_events','feedback','rated_dates','assignments']) {
          db.prepare('DELETE FROM '+table+' WHERE date_id=?').run(date.id);
        }
        // Cancellation mail is queued by the date trigger while the pair still exists.
        db.prepare('DELETE FROM dates WHERE id=?').run(date.id);
      }
      for (const table of ['chat_reads','messages','interests','rated_profiles','pool_entries']) {
        db.prepare('DELETE FROM '+table+' WHERE match_id=?').run(match.id);
      }
      db.prepare('DELETE FROM matches WHERE id=?').run(match.id);
    }
    clearMailAccount(db,userId);
    for (const table of ['sessions','deletion_tickets','profiles','profile_photos','rating_totals',
      'notifications','discovery_pauses','account_alerts']) {
      db.prepare('DELETE FROM '+table+' WHERE user_id=?').run(userId);
    }
    const retained = db.prepare(`SELECT 1 FROM blocks WHERE owner_id=? OR subject_id=?
      UNION ALL SELECT 1 FROM safety_reports WHERE reporter_id=? OR subject_id=?
      UNION ALL SELECT 1 FROM account_suspensions WHERE user_id=? LIMIT 1`).get(userId,userId,userId,userId,userId);
    if (retained) {
      db.prepare("UPDATE blocks SET display_name='Deleted member' WHERE subject_id=? OR owner_id=?").run(userId,userId);
      db.prepare("UPDATE users SET email='',google_sub=?,created_at='',last_login_at='' WHERE id=?")
        .run(erasedKey(user.google_sub),userId);
      db.prepare("INSERT INTO profiles(user_id,display_name,updated_at) VALUES(?,'Deleted member','')").run(userId);
    } else {
      db.prepare('DELETE FROM users WHERE id=?').run(userId);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function installAccounts({app,store,config,dating,requireUser,requireCsrf,writeLimit,moderation,
    sessionCookie,cookieOptions,clearCookie,clientDir}) {
  const {db}=store;
  const restricted='dd_delete';
  const optedOut = db.prepare('SELECT 1 FROM email_opt_out WHERE user_id=?');
  function preferences(id) {
    return {dateEmails:!optedOut.get(id),deliveryEnabled:Boolean(config.emailEnabled)};
  }
  function deleteAccess(req,res,next) {
    const token = req.cookies[restricted];
    if (token) {
      const ticket = db.prepare('SELECT user_id AS userId,csrf_token AS csrfToken FROM deletion_tickets WHERE token_hash=? AND expires_at>?')
        .get(hashToken(token),Date.now());
      if (ticket && moderation.isSuspended(ticket.userId)) {
        req.session=ticket;
        req.deletionOnly=true;
        return next();
      }
    }
    return requireUser(req,res,next);
  }
  app.get('/account',deleteAccess,(_req,res)=>res.sendFile(clientDir+'profile.html'));
  app.get('/api/account',deleteAccess,(req,res)=>{
    const id=req.session.userId;
    if (req.deletionOnly) return res.json({deletionOnly:true,csrfToken:req.session.csrfToken});
    const session=req.session;
    const profile=dating.rawProfile(id);
    res.json({csrfToken:session.csrfToken,profile:{displayName:profile.displayName,completed:profile.completed},
      ...preferences(id),admin:moderation.isAdmin(id,req),testing:dating.isTest(id),
      paused:Boolean(db.prepare('SELECT 1 FROM discovery_pauses WHERE user_id=?').get(id)),
      blocked:db.prepare('SELECT subject_id AS id, display_name AS displayName FROM blocks WHERE owner_id=? ORDER BY created_at DESC').all(id)});
  });
  app.post('/api/account/email',requireUser,requireCsrf,writeLimit,(req,res)=>{
    const enabled=req.body?.enabled;
    if(typeof enabled!=='boolean')return res.status(400).json({error:'Choose whether to receive date emails.'});
    const id=req.session.userId;
    db.prepare(enabled?'DELETE FROM email_opt_out WHERE user_id=?':'INSERT OR IGNORE INTO email_opt_out VALUES(?)').run(id);
    res.json(preferences(id));
  });
  app.post('/api/account/alerts/:id/read',requireUser,requireCsrf,writeLimit,(req,res)=>{
    db.prepare('DELETE FROM account_alerts WHERE user_id=? AND id=?').run(req.session.userId,req.params.id);
    res.status(204).end();
  });
  app.delete('/api/account',deleteAccess,requireCsrf,writeLimit,(req,res)=>{
    if(req.body?.confirm!=='DELETE')return res.status(400).json({error:'Type DELETE to confirm.'});
    const id=req.session.userId;
    if (!req.deletionOnly) {
      const session=db.prepare('SELECT expires_at FROM sessions WHERE token_hash=?').get(hashToken(req.cookies[sessionCookie]));
      if (!session || session.expires_at - SESSION_TTL < Date.now() - recent)
        return res.status(403).json({error:'Sign out and sign in again before deleting your account.'});
    }
    eraseAccount(db,id,dating.now());
    for (const cookie of [sessionCookie,restricted,'dd_oauth']) clearCookie(res,cookie);
    res.status(204).end();
  });
  return {
    alerts:id=>db.prepare('SELECT id,kind,label FROM account_alerts WHERE user_id=? ORDER BY created_at').all(id),
    // No app session for a suspended member. Short-lived access to erasure only.
    restrictedAccess(res,id) {
      const token=randomToken();
      db.prepare('DELETE FROM deletion_tickets WHERE expires_at<=? OR user_id=?').run(Date.now(),id);
      db.prepare('INSERT INTO deletion_tickets VALUES(?,?,?,?)').run(hashToken(token),id,randomToken(),Date.now()+recent);
      res.cookie(restricted,token,{...cookieOptions,maxAge:recent});
    },
    clearRestricted:res=>clearCookie(res,restricted)
  };
}
