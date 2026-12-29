import { hashToken } from './database.js';

const hour = 3_600_000;
const address = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const recipientTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric',
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

export function loadMailConfig(env) {
  if (env.ENABLE_DATE_EMAILS !== 'true') return { emailEnabled: false };
  const { RESEND_API_KEY: resendKey, EMAIL_FROM: emailFrom } = env;
  if (env.NODE_ENV !== 'production' || env.ENABLE_TEST_ACCOUNTS === 'true') {
    throw new Error('Email delivery requires production with test accounts disabled.');
  }
  if (!resendKey || /\s/.test(resendKey) || !address.test(emailFrom)) {
    throw new Error('Set RESEND_API_KEY and a verified EMAIL_FROM address or disable ENABLE_DATE_EMAILS.');
  }
  return { emailEnabled: true, resendKey, emailFrom };
}

// Only called after Google has verified this exact address. Legacy rows and test
// accounts are never assumed to have a verified inbox.
export function verifyMailAddress(db, userId) {
  const user = db.prepare(`SELECT email FROM users WHERE id=?
    AND NOT EXISTS (SELECT 1 FROM test_accounts WHERE user_id=users.id)`).get(userId);
  if (user && address.test(user.email)) {
    db.prepare('INSERT OR REPLACE INTO email_verified VALUES(?,?)').run(userId, hashToken(user.email));
  }
}

export function clearMailAccount(db, userId) {
  db.prepare('DELETE FROM email_queue WHERE user_id=?').run(userId);
  db.prepare('DELETE FROM email_verified WHERE user_id=?').run(userId);
  db.prepare('DELETE FROM email_opt_out WHERE user_id=?').run(userId);
}

// These SQL fragments are static. The triggers run in the same transaction as
// the plan, including the weekly draw, safety actions and account deletion.
function enqueue(row, kind, due, expiry, condition = '1') {
  return `INSERT INTO email_queue(user_id,date_id,kind,address_hash,starts_at,next_at,expires_at)
    SELECT v.user_id,${row}.id,'${kind}',v.address_hash,${row}.starts_at,${due},${expiry}
    FROM matches m JOIN email_verified v ON v.user_id IN (m.user_a,m.user_b)
    WHERE m.id=${row}.match_id AND ${condition}
      AND NOT EXISTS (SELECT 1 FROM test_accounts WHERE user_id IN (m.user_a,m.user_b))
      AND NOT EXISTS (SELECT 1 FROM email_opt_out WHERE user_id=v.user_id)
      AND NOT EXISTS (SELECT 1 FROM account_suspensions WHERE user_id=v.user_id)
    ON CONFLICT DO NOTHING;`;
}

export function installMail(db, config) {
  // No FK to dates. A surviving member still needs a cancellation notice if
  // the other person deletes their account and the date itself is removed.
  db.exec(`
    CREATE TABLE IF NOT EXISTS email_verified (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, address_hash TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS email_opt_out (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS email_queue (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date_id TEXT NOT NULL, kind TEXT NOT NULL, address_hash TEXT NOT NULL,
      starts_at INTEGER NOT NULL, next_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(user_id,date_id,kind)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS email_due ON email_queue(next_at);
    CREATE INDEX IF NOT EXISTS email_date ON email_queue(date_id);
    CREATE TRIGGER IF NOT EXISTS email_unsubscribe AFTER INSERT ON email_opt_out
      BEGIN DELETE FROM email_queue WHERE user_id=NEW.user_id; END;
  `);
  if (!config.emailEnabled) return;
  // Connection-local triggers only enqueue while the single writer is enabled.
  // A confirmation in the last hour already serves as the reminder.
  const reminder = `NEW.starts_at-${hour}`;
  const confirm = enqueue('NEW', 'confirmed', 'NEW.agreed_at',
    `CASE WHEN NEW.agreed_at < ${reminder} THEN ${reminder} ELSE NEW.starts_at END`);
  const remind = enqueue('NEW', 'reminder', reminder, 'NEW.starts_at', `NEW.agreed_at < ${reminder}`);
  db.exec(`
    CREATE TEMP TRIGGER IF NOT EXISTS email_assigned AFTER INSERT ON main.dates
      WHEN NEW.status='agreed' AND NEW.agreed_at IS NOT NULL
      BEGIN ${confirm} ${remind} END;
    CREATE TEMP TRIGGER IF NOT EXISTS email_accepted AFTER UPDATE OF status ON main.dates
      WHEN NEW.status='agreed' AND OLD.status<>'agreed' AND NEW.agreed_at IS NOT NULL
      BEGIN ${confirm} ${remind} END;
    CREATE TEMP TRIGGER IF NOT EXISTS email_cancelled AFTER UPDATE OF status ON main.dates
      WHEN OLD.status='agreed' AND NEW.status IN ('cancelled','voided')
      BEGIN
        DELETE FROM email_queue WHERE date_id=NEW.id;
        ${enqueue('NEW', 'cancelled', 'coalesce(NEW.cancelled_at,0)', 'NEW.ends_at', 'v.user_id IS NOT NEW.cancelled_by')}
      END;
    CREATE TEMP TRIGGER IF NOT EXISTS email_removed BEFORE DELETE ON main.dates
      WHEN OLD.status='agreed' AND OLD.agreed_at IS NOT NULL
      BEGIN
        DELETE FROM email_queue WHERE date_id=OLD.id;
        ${enqueue('OLD', 'cancelled', '0', 'OLD.ends_at')}
      END;
  `);
}

function message(job, config) {
  const when = recipientTime.format(job.starts_at);
  const [subject, summary] = {
    confirmed: ['Your date is confirmed', `You have a match for ${when}. Sign in for the meeting place and details.`],
    reminder: ['Your date starts soon', `Your date starts ${when}. Check the latest details before you leave.`],
    cancelled: ['Your date was cancelled', `The date scheduled for ${when} has been cancelled. Please skip this meeting.`],
  }[job.kind];
  return {
    from: `Dating Disrupted <${config.emailFrom}>`, to: [job.email], subject,
    text: `${summary}\n\nView dates at ${config.origin}/app#dates\n\nManage email notifications in your account settings.`,
  };
}

export function createMailer({ store, config, now = Date.now, fetchImpl = globalThis.fetch, warn = console.warn }) {
  if (!config.emailEnabled) return { tick: async () => {} };
  const { db } = store;
  const expire = db.prepare('DELETE FROM email_queue WHERE expires_at<=?');
  const due = db.prepare(`SELECT user_id,date_id,kind FROM email_queue WHERE next_at<=?
    ORDER BY kind='cancelled' DESC, expires_at, rowid LIMIT 8`);
  const claim = db.prepare(`UPDATE email_queue SET attempts=attempts+1, next_at=?,
    expires_at=min(expires_at,?) WHERE user_id=? AND date_id=? AND kind=?
    AND next_at<=? AND expires_at>? RETURNING *`);
  const remove = db.prepare('DELETE FROM email_queue WHERE user_id=? AND date_id=? AND kind=?');
  const retry = db.prepare('UPDATE email_queue SET next_at=? WHERE user_id=? AND date_id=? AND kind=?');
  const recipient = db.prepare(`SELECT u.email FROM users u JOIN email_verified v ON v.user_id=u.id
    WHERE u.id=? AND v.address_hash=?
      AND NOT EXISTS (SELECT 1 FROM test_accounts WHERE user_id=u.id)
      AND NOT EXISTS (SELECT 1 FROM email_opt_out WHERE user_id=u.id)
      AND NOT EXISTS (SELECT 1 FROM account_suspensions WHERE user_id=u.id)`);
  const active = db.prepare(`SELECT 1 FROM dates d JOIN matches m ON m.id=d.match_id
    WHERE d.id=? AND d.status='agreed' AND d.starts_at=? AND d.agreed_at IS NOT NULL
      AND m.stage='matched' AND ? IN (m.user_a,m.user_b)
      AND NOT EXISTS (SELECT 1 FROM test_accounts WHERE user_id IN (m.user_a,m.user_b))`);
  let busy = false, pausedUntil = 0;
  async function tick() {
    if (busy || pausedUntil > now()) return;
    busy = true;
    try {
      expire.run(now());
      for (const item of due.all(now())) {
        // Persist a short lease before any network I/O. Retry only within
        // Resend's 24-hour idempotency window, even after a process crash.
        const time = now();
        const key = [item.user_id, item.date_id, item.kind];
        const job = claim.get(time + 60_000, time + 23 * hour, ...key, time, time);
        if (!job) continue;
        const user = recipient.get(job.user_id, job.address_hash);
        if (!user || hashToken(user.email) !== job.address_hash ||
          (job.kind !== 'cancelled' && !active.get(job.date_id, job.starts_at, job.user_id))) {
          remove.run(...key);
          continue;
        }
        let status = 0, wait = 0;
        try {
          const response = await fetchImpl('https://api.resend.com/emails', {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8_000),
            headers: {
              Authorization: `Bearer ${config.resendKey}`, 'Content-Type': 'application/json',
              'Idempotency-Key': hashToken(JSON.stringify(key)),
            },
            body: JSON.stringify(message({ ...job, email: user.email }, config)),
          });
          status = response.status;
          wait = Number(response.headers.get('retry-after')) * 1000;
          await response.body?.cancel();
        } catch {
          // Never log request data, provider responses, credentials or addresses.
        }
        if (status >= 200 && status < 300) {
          remove.run(...key);
          continue;
        }
        warn('Date notification failed', status || 'network');
        if (!status || status >= 500 || [408,409,429].includes(status)) {
          const delay = Math.min(hour, 60_000 * 2 ** (job.attempts - 1));
          const next = now() + Math.max(delay, Number.isFinite(wait) ? wait : 0);
          retry.run(next, ...key);
          if (status === 429) {
            pausedUntil = next;
            break;
          }
        } else remove.run(...key);
      }
    } finally {
      busy = false;
    }
  }
  return { tick };
}
