import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { openDatabase } from '../server/database.js';
import { createDating } from '../server/dating.js';
import { createMailer } from '../server/mail.js';
import { createGoogleProvider } from '../server/google.js';

function cookie(response, name) {
  const value = response.headers.getSetCookie().find(c => c.startsWith(name + '='));
  assert.ok(value, 'Expected ' + name + ' cookie');
  assert.match(value, /HttpOnly/);
  assert.match(value, /Secure/);
  return value.split(';')[0];
}

// Stub both external services. Browser requests only reach loopback.
async function fixture(t, now) {
  const config = loadConfig({
    ENABLE_DATE_EMAILS:'true', RESEND_API_KEY:'fixture-only', EMAIL_FROM:'dates@example.test',
    NODE_ENV: 'production', APP_URL: 'https://dating.example.test',
    GOOGLE_CLIENT_ID: 'fixture.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'fixture-only',
  });
  const identities = new Map();
  const google = {
    ...createGoogleProvider(config),
    async identity(code) {
      const result = identities.get(code);
      identities.delete(code);
      return result;
    },
  };
  const store = openDatabase(':memory:');
  const dating = createDating(store, { now });
  const server = createApp({ config, google, store, dating }).listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    store.close();
  });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, options) => fetch(base + path, { redirect: 'manual', ...options });

  async function signIn(name) {
    const start = await request('/auth/google');
    assert.equal(start.status, 302);
    const auth = new URL(start.headers.get('location')).searchParams;
    assert.equal(auth.get('redirect_uri'), config.origin + '/auth/google/callback');
    const email = name.toLowerCase() + '@example.test';
    identities.set(name, {
      sub: 'fixture-' + name, given_name: name, email, email_verified: true, nonce: auth.get('nonce'),
    });
    const callback = await request('/auth/google/callback?state=' + auth.get('state') + '&code=' + name,
      { headers: { Cookie: cookie(start, 'dd_oauth') } });
    assert.equal(callback.headers.get('location'), '/app');
    const headers = { Cookie: cookie(callback, 'dd_session'), Origin: config.origin };
    assert.equal((await request('/app', { headers })).status, 200);

    async function api(path, method = 'GET', input, expected = 200) {
      const options = { method, headers: { ...headers } };
      if (input instanceof FormData) options.body = input;
      else if (input !== undefined) {
        options.headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(input);
      }
      const response = await request(path, options);
      assert.equal(response.status, expected, method + ' ' + path + ' returned ' + response.status);
      if (response.headers.get('content-type')?.startsWith('image/')) return Buffer.from(await response.arrayBuffer());
      return response.json();
    }
    const state = () => api('/api/state');
    const initial = await state();
    assert.equal(initial.user.email, email);
    assert.equal(initial.testing, false);
    assert.ok(!initial.profile.completed);
    headers['X-CSRF-Token'] = initial.csrfToken;
    return { name, email, id: initial.user.id, api, state };
  }
  const sent=[];
  const mailer=createMailer({store,config,now,fetchImpl:async (_url,{body})=>{
    sent.push(JSON.parse(body));
    return new Response(null,{status:200});
  }});
  return { request, signIn, sent, tick:mailer.tick };
}

async function onboard(member, filename) {
  const bytes = readFileSync(new URL('../server/sample-photos/' + filename, import.meta.url));
  const album = new FormData();
  album.append('photos', new Blob([bytes], { type: 'image/jpeg' }), 'photo-0.jpg');
  await member.api('/api/profile/photos', 'PUT', album);
  const { profile } = await member.api('/api/onboarding', 'PUT', {
    displayName: member.name, age: 30, gender: 'Nonbinary', seeking: 'Everyone',
    city: 'New York', interests: 'Hiking, museums', lookingFor: 'A relationship',
    bio: 'Always up for a walk along the river.',
    eventRatings: { 'thu-19-dinner': 2, 'sat-10-coffee': 3 },
  });
  assert.equal(profile.completed, true);
  return bytes;
}

test('two new members sign in, rank an event, get a scheduled date and reconnect after feedback', async t => {
  let time = Date.parse('2027-03-04T22:00Z');
  const { request, signIn, sent, tick } = await fixture(t, () => time);
  assert.equal((await request('/dev/accounts')).status, 404);
  const { cutoff, events } = await (await request('/api/events')).json();
  const dinner = events.find(e => e.id === 'thu-19-dinner');
  assert.equal(cutoff, Date.parse('2027-03-04T23:00Z'));
  assert.ok(dinner && !('place' in dinner));

  const [a, b] = await Promise.all([signIn('Robin'), signIn('Casey')]);
  assert.notEqual(a.id, b.id);
  const portraitA = await onboard(a, 'maya.jpg');
  assert.deepEqual((await a.state()).discover, []);
  const portraitB = await onboard(b, 'theo.jpg');
  const { week } = (await a.state()).round;
  const photo = id => '/api/people/' + id + '/photo';
  const vote = (from, to, stage) => from.api('/api/people/' + to.id + '/interest', 'POST',
    { week, stage, value: 3 });
  for (const [viewer, partner] of [[a, b], [b, a]]) {
    const { discover } = await viewer.state();
    assert.deepEqual(discover.map(p => p.id), [partner.id]);
    assert.equal(discover[0].photoCount, 1);
    assert.equal(discover[0].photoUnlocked, false);
    assert.equal(discover[0].isTest, false);
    assert.ok(!JSON.stringify(discover).includes(partner.email));
    assert.deepEqual(discover[0].shared.map(s => s.id), [dinner.id, 'sat-10-coffee']);
  }
  const { matchId, stage } = await vote(a, b, 'profile');
  assert.equal(stage, 'profile');
  await a.api(photo(b.id), 'GET', undefined, 403);
  assert.equal((await vote(b, a, 'profile')).stage, 'photos');
  assert.deepEqual(await a.api(photo(b.id)), portraitB);
  assert.deepEqual(await b.api(photo(a.id)), portraitA);
  assert.equal((await vote(b, a, 'photo')).stage, 'photos');
  assert.equal((await vote(a, b, 'photo')).stage, 'eligible');

  // Mutual ranking for dinner should beat the stronger unranked coffee preference.
  const rank = member => member.api('/api/rounds/ranks', 'PUT', { week, slot: dinner.slot, ids: [matchId] });
  await rank(a);
  assert.deepEqual((await b.state()).ranks, {});
  await rank(b);
  const chat = '/api/matches/' + matchId + '/messages';
  time = cutoff - 1;
  assert.deepEqual((await a.state()).matches[0].dates, []);
  await b.api(chat, 'POST', { text: 'Before assignment' }, 403);

  // State polling uses the normal due-round sweep. No test draw or date override.
  await tick();
  assert.equal(sent.length,0);
  time = cutoff;
  const [left, right] = await Promise.all([a.state(), b.state()]);
  const [date] = left.matches[0].dates;
  assert.equal(date.startsAt, dinner.startsAt);
  assert.equal(date.area, dinner.area);
  assert.ok(date.place && date.venueUrl);
  assert.equal(date.status, 'agreed');
  assert.equal(date.assigned, true);
  assert.equal(date.canAdvanceTestTime, false);
  for (const state of [left, right]) {
    assert.equal(state.matches[0].stage, 'matched');
    assert.deepEqual(state.matches[0].dates.map(d => d.id), [date.id]);
    assert.equal(state.matches[0].dates[0].place, date.place);
    assert.deepEqual(state.notifications.filter(n => n.kind === 'assigned').map(n => n.dateId), [date.id]);
  }
  await tick();
  assert.deepEqual(sent.map(mail=>mail.to[0]).sort(),[a.email,b.email].sort());
  assert.ok(sent.every(mail=>mail.subject.includes('confirmed')&&!mail.text.includes(date.place)));
  time = date.startsAt - 3600000 - 1;
  await tick();
  assert.equal(sent.length,2);
  await a.api(chat, 'GET', undefined, 403);
  await b.api(chat, 'POST', { text: 'Too early' }, 403);
  time++;
  await tick();
  assert.equal(sent.length,4);
  assert.deepEqual(sent.slice(2).map(mail=>mail.to[0]).sort(),[a.email,b.email].sort());
  assert.ok(sent.slice(2).every(mail=>mail.subject.includes('starts soon')));
  const { message } = await a.api(chat, 'POST', { text: 'See you at the entrance!' }, 201);
  assert.deepEqual((await b.api(chat)).messages, [message]);

  time = date.endsAt;
  const feedback = '/api/dates/' + date.id + '/feedback';
  const met = { attendance: 'met', punctuality: 'on-time', cancellation: '', notice: '' };
  const answers = { self: met, other: met, accurate: 'Yes', ageAccurate: 'Yes',
    photoAccurate: 'Yes', respectful: 'Yes', enjoyment: 'Yes' };
  await a.api(chat, 'GET', undefined, 423);
  await a.api(feedback, 'POST', { ...answers, chemistry: 'Yes', notes: 'Private impression' });
  await a.api(chat, 'POST', { text: 'Still waiting' }, 423);
  const pending = await b.state();
  assert.deepEqual(pending.pendingFeedback.map(d => d.id), [date.id]);
  assert.ok(!JSON.stringify(pending).includes('Private impression'));
  await b.api(feedback, 'POST', { ...answers, chemistry: 'Open to it', notes: '' });
  assert.ok(!JSON.stringify(await b.state()).includes('Private impression'));
  await b.api(chat, 'POST', { text: 'Let’s do this again.' }, 201);
  assert.equal((await a.api(chat)).messages.at(-1).senderId, b.id);
  assert.equal((await a.state()).metrics.public.confirmedDates, 1);
});
