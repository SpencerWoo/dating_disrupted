import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../server/database.js';
import { createDating } from '../server/dating.js';
import { eraseAccount } from '../server/accounts.js';
import { createMailer, installMail, loadMailConfig, verifyMailAddress } from '../server/mail.js';

const env = { NODE_ENV: 'production', ENABLE_DATE_EMAILS: 'true', EMAIL_FROM: 'hello@example.test', RESEND_API_KEY: 'fake-test-key' };
const hour = 3_600_000;
const start = Date.parse('2027-03-04T23:00:00Z');
const ok = () => new Response(null, { status: 200 });

// Synthetic Google identities, a disposable database and a local transport.
// No provider or real environment variables are used.
function fixture(t, { enabled = true, persistent = false, transport } = {}) {
  const config = { origin: 'https://dating.example.test', ...loadMailConfig(enabled ? env : {}) };
  const dir = persistent ? mkdtempSync(join(tmpdir(), 'dating-mail-')) : null;
  const requests = [], warnings = [];
  let time = start - 3 * hour, store, db, dating, mailer;
  const now = () => time;
  function open() {
    store = openDatabase(dir ? join(dir, 'mail.sqlite') : ':memory:');
    db = store.db;
    dating = createDating(store, { now });
    installMail(db, config);
    mailer = createMailer({ store, config, now, warn: (...args) => warnings.push(args),
      fetchImpl: async (url, options) => {
        requests.push({ url, ...options, body: JSON.parse(options.body) });
        return transport ? transport(requests.length) : ok();
      },
    });
  }
  open();
  t.after(() => {
    store.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  const ids = ['first', 'second'].map(sub => store.upsertGoogleUser({
    sub, given_name: 'PrivateName', email: sub + '@example.test',
  }).id);
  const [a, b] = ids;
  const verify = () => ids.forEach(id => verifyMailAddress(db, id));
  db.prepare(`INSERT INTO matches VALUES('pair',?,?,'matched',?,?)`).run(...[...ids].sort(), time, time);
  function assign() {
    db.prepare(`INSERT INTO dates(id,match_id,proposer_id,starts_at,ends_at,time_zone,place,activity,
      status,created_at,agreed_at) VALUES('plan','pair',?,?,?,'America/New_York','PrivatePlace',
      'PrivateActivity','agreed',?,?)`).run(a, start, start + hour, time, time);
  }
  return { a, b, verify, assign, requests, warnings, get db() { return db; }, get dating() { return dating; },
    tick: () => mailer.tick(), setTime: value => { time = value; },
    restart: () => { store.close(); open(); } };
}

test('sender credentials alone cannot enable date emails', () => {
  const { ENABLE_DATE_EMAILS, ...credentials } = env;
  assert.deepEqual(loadMailConfig(credentials), { emailEnabled: false });
  for (const flag of ['false','1','TRUE','']) {
    assert.deepEqual(loadMailConfig({ ...credentials, ENABLE_DATE_EMAILS: flag }), { emailEnabled: false });
  }
  assert.throws(() => loadMailConfig({ NODE_ENV:'production', ENABLE_DATE_EMAILS }), /RESEND_API_KEY/);
});

test('mail stays off without configuration and rejects partial, malformed or dev configuration', async t => {
  assert.equal(loadMailConfig({}).emailEnabled, false);
  assert.throws(() => loadMailConfig({ ...env, NODE_ENV: 'development' }), /production/);
  assert.throws(() => loadMailConfig({ ...env, ENABLE_TEST_ACCOUNTS: 'true' }), /test accounts/);
  assert.throws(() => loadMailConfig({ ...env, RESEND_API_KEY: '' }), /RESEND_API_KEY/);
  assert.throws(() => loadMailConfig({ ...env, EMAIL_FROM: 'bad\nfrom' }), /EMAIL_FROM/);
  const f = fixture(t, { enabled: false });
  f.verify();
  f.assign();
  await f.tick();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM email_queue').get().n, 0);
  assert.equal(f.requests.length, 0);
});

test('confirmation and one-hour reminder are private, separate and durable across restarts', async t => {
  const f = fixture(t, { persistent: true });
  f.verify();
  f.assign();
  f.restart();
  await Promise.all([f.tick(), f.tick()]);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.requests.map(r => r.body.to[0]).sort(), ['first@example.test', 'second@example.test']);
  for (const req of f.requests) {
    assert.equal(req.url, 'https://api.resend.com/emails');
    assert.equal(req.method, 'POST');
    assert.equal(req.redirect, 'error');
    assert.equal(req.headers.Authorization, 'Bearer fake-test-key');
    assert.equal(req.body.to.length, 1);
    assert.match(req.body.subject, /confirmed/);
    assert.match(req.body.text, /6:00 PM EST/);
    assert.match(req.body.text, /https:\/\/dating.example.test\/app#dates/);
    assert.doesNotMatch(JSON.stringify(req.body), /Private|fake-test-key/);
  }
  f.restart();
  f.setTime(start - hour - 1);
  await f.tick();
  assert.equal(f.requests.length, 2);
  f.setTime(start - hour);
  await f.tick();
  await f.tick();
  assert.equal(f.requests.length, 4);
  assert.ok(f.requests.slice(2).every(r => r.body.subject.includes('starts soon')));
  assert.equal(new Set(f.requests.map(r => r.headers['Idempotency-Key'])).size, 4);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM email_queue').get().n, 0);
});

test('proposals send nothing until accepted and last-hour confirmations absorb the reminder', async t => {
  const f = fixture(t);
  f.verify();
  f.setTime(start - hour);
  const date = f.dating.propose(f.a, 'pair', {
    startsAt: new Date(start).toISOString(), endsAt: new Date(start + hour).toISOString(),
    timeZone: 'America/New_York', place: 'PrivatePlace', activity: 'PrivateActivity',
  });
  await f.tick();
  assert.equal(f.requests.length, 0);
  f.dating.respond(f.b, date.id, { action: 'accept' });
  await f.tick();
  f.setTime(start - 1);
  await f.tick();
  assert.equal(f.requests.length, 2);
  assert.ok(f.requests.every(r => r.body.subject.includes('confirmed')));
});

test('cancellation replaces pending confirmation and reminder, notifying only the counterpart', async t => {
  const f = fixture(t);
  f.verify();
  f.assign();
  f.dating.cancel(f.a, 'plan');
  await f.tick();
  f.setTime(start - hour);
  await f.tick();
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.requests[0].body.to, ['second@example.test']);
  assert.match(f.requests[0].body.subject, /cancelled/);
});

for (const action of ['suspension', 'deletion']) {
  test(action + ' only sends a generic cancellation to the remaining member', async t => {
    const f = fixture(t);
    f.verify();
    f.assign();
    if (action === 'suspension') {
      f.db.prepare("INSERT INTO account_suspensions VALUES(?,'id','reason',?)").run(f.a, start - hour);
      f.db.exec("UPDATE dates SET status='voided', cancelled_by=NULL");
      f.db.exec("DELETE FROM account_suspensions");
    } else {
      eraseAccount(f.db, f.a, start - hour);
      assert.equal(f.db.prepare('SELECT 1 FROM email_queue WHERE user_id=?').get(f.a), undefined);
    }
    await f.tick();
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.requests[0].body.to, ['second@example.test']);
    assert.match(f.requests[0].body.subject, /cancelled/);
    assert.doesNotMatch(f.requests[0].body.text, /suspend|delete|report|block/i);
  });
}

test('transaction rollback, test membership, unverified or changed address, opt-out and stale dates suppress mail', async t => {
  const f = fixture(t);
  f.assign();
  await f.tick();
  assert.equal(f.requests.length, 0);
  f.db.exec('DELETE FROM dates');
  f.verify();
  f.db.exec('BEGIN');
  f.assign();
  f.db.exec('ROLLBACK');
  await f.tick();
  assert.equal(f.requests.length, 0);
  f.db.prepare('INSERT INTO test_accounts VALUES(?)').run(f.a);
  f.assign();
  await f.tick();
  assert.equal(f.requests.length, 0);
  f.db.exec('DELETE FROM dates; DELETE FROM test_accounts;');
  f.assign();
  f.db.prepare('INSERT INTO email_opt_out VALUES(?)').run(f.a);
  f.db.prepare("UPDATE users SET email='new@example.test' WHERE id=?").run(f.b);
  await f.tick();
  assert.equal(f.requests.length, 0);
  f.verify();
  f.setTime(start);
  await f.tick();
  assert.equal(f.requests.length, 0);
});

test('rate limits, network failures and retries reuse the same request key without logging personal data', async t => {
  const f = fixture(t, { persistent: true, transport: n => {
    if (n === 1) return new Response('private provider error', { status: 429, headers: { 'retry-after': '120' } });
    if (n === 2) throw Error('private network error');
    return ok();
  } });
  f.verify();
  f.db.prepare('INSERT INTO email_opt_out VALUES(?)').run(f.a);
  f.assign();
  await f.tick();
  f.restart();
  f.setTime(start - 3 * hour + 119_999);
  await f.tick();
  assert.equal(f.requests.length, 1);
  f.setTime(start - 3 * hour + 120_000);
  await f.tick();
  assert.equal(f.requests.length, 2);
  f.setTime(start - 3 * hour + 240_000);
  await f.tick();
  await f.tick();
  assert.equal(f.requests.length, 3);
  assert.equal(new Set(f.requests.map(r => r.headers['Idempotency-Key'])).size, 1);
  assert.deepEqual(f.warnings, [['Date notification failed',429], ['Date notification failed','network']]);
});

test('a cancellation during dispatch suppresses the second stale confirmation and its retry', async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const f = fixture(t, { transport: n => n === 1 ? pending : ok() });
  f.verify();
  f.assign();
  const sending = f.tick();
  assert.equal(f.requests.length, 1);
  const recipient = f.requests[0].body.to[0];
  f.dating.cancel(recipient === 'first@example.test' ? f.b : f.a, 'plan');
  finish(new Response(null, { status: 503 }));
  await sending;
  await f.tick();
  f.setTime(start - hour);
  await f.tick();
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.requests[1].body.to, [recipient]);
  assert.match(f.requests[1].body.subject, /cancelled/);
});

test('a failed delivery is never retried past the provider idempotency window', async t => {
  const f = fixture(t, { transport: () => new Response(null, { status: 503 }) });
  f.verify();
  f.setTime(start - 48 * hour);
  f.assign();
  await f.tick();
  assert.equal(f.requests.length, 2);
  f.setTime(start - 24 * hour);
  await f.tick();
  assert.equal(f.requests.length, 2);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM email_queue WHERE kind='confirmed'").get().n, 0);
});
