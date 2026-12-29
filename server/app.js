import express from 'express';
import { installAccounts, previousAccount } from './accounts.js';
import { installMail, verifyMailAddress } from './mail.js';
import { installModeration } from './moderation.js';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { parseCookie } from 'cookie';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { randomToken, SESSION_TTL, OAUTH_TTL } from './database.js';
import { createDating, AppError } from './dating.js';
import { weekOf, roundFor } from './rounds.js';
import { weeklyCatalog } from './pools.js';
import { describeTestAccount } from './seed.js';

const publicDir = fileURLToPath(new URL('../dist/', import.meta.url));
const clientDir = fileURLToPath(new URL('../client/', import.meta.url));
const sessionCookie = 'dd_session';
const oauthCookie = 'dd_oauth';
const fields = { displayName: 80, city: 120, bio: 2000, interests: 500, lookingFor: 500 };

function constantEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createApp({ config, store, google, dating = createDating(store) }) {
  const app = express();
  app.disable('x-powered-by');
  if(config.trustProxyHops)app.set('trust proxy',config.trustProxyHops);
  app.use(helmet({
    strictTransportSecurity: config.production ? undefined : false,
    contentSecurityPolicy: { directives: {
      'default-src': ["'self'"],
      'script-src': ["'self'"],
      'style-src': ["'self'", 'https://fonts.googleapis.com'],
      'font-src': ["'self'", 'https://fonts.gstatic.com'],
      'img-src': ["'self'", 'data:', 'blob:'],
      'connect-src': ["'self'"],
      'form-action': ["'self'"],
      'upgrade-insecure-requests': config.production ? [] : null,
    } },
    referrerPolicy: { policy: 'no-referrer' },
  }));
  app.use(express.json({ limit: '16kb' }));
  app.use((req, res, next) => {
    req.cookies = parseCookie(req.headers.cookie || '');
    if (/^\/(api|auth|dev)(\/|$)/.test(req.path) || ['/app', '/account', '/admin', '/login', '/preview', '/testing'].includes(req.path)) {
      res.set('Cache-Control', 'no-store');
    }
    next();
  });

  const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: config.production, path: '/' };
  const clearCookie = (res, name) => res.clearCookie(name, cookieOptions);
  const loginError = (res, code) => res.redirect(`/login?error=${code}`);
  const localTesting = req => config.enableTestAccounts && !config.production && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  const requireTesting = (req, res, next) => localTesting(req) ? next() : res.status(404).send('Not found.');

  function requireUser(req, res, next) {
    req.session = store.getSession(req.cookies[sessionCookie]);
    if (!req.session || moderation.isSuspended(req.session.userId)) {
      if (['/app', '/account'].includes(req.path)) return res.redirect('/login');
      return res.status(401).json({ error: 'Please sign in with Google.' });
    }
    next();
  }
  function requireCsrf(req, res, next) {
    if (req.get('origin') !== config.origin ||
        !constantEqual(req.get('x-csrf-token'), req.session.csrfToken)) {
      return res.status(403).json({ error: 'Please refresh the page and try again.' });
    }
    next();
  }
  const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, res) => res.status(429).send('Too many sign-in attempts. Please try again in 15 minutes.') });
  const writeLimit = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: 'Please wait a minute before trying again.' }) });

  installMail(store.db,config);
  const routeOptions={app,config,store,dating,requireUser,requireCsrf,writeLimit,clientDir,localTesting};
  const moderation=installModeration(routeOptions);
  const accounts=installAccounts({...routeOptions,moderation,sessionCookie,cookieOptions,clearCookie});

  app.get('/api/events', (_req,res)=>{
    const week=weekOf(dating.now());
    const events=weeklyCatalog(week).events.filter(item=>item.featured && item.available);
    res.json({cutoff:roundFor(week).cutoff,events});
  });
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/api/auth/config', (req, res) => res.json({ googleEnabled: google.configured, gmailOnly: config.gmailOnly, testAccountsEnabled:Boolean(localTesting(req)) }));
  app.get('/auth/google', authLimit, async (req, res) => {
    if (!google.configured) return loginError(res, 'not-configured');
    store.prune();
    const state = randomToken(), nonce = randomToken();
    const { url, codeVerifier } = await google.authorization({ state, nonce });
    const token = store.createOAuthAttempt({ state, nonce, codeVerifier });
    res.cookie(oauthCookie, token, { ...cookieOptions, maxAge: OAUTH_TTL });
    res.redirect(url);
  });
  app.get('/auth/google/callback', authLimit, async (req, res) => {
    clearCookie(res, oauthCookie);
    if (!google.configured) return loginError(res, 'not-configured');
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const attempt = store.consumeOAuthAttempt(req.cookies[oauthCookie], state);
    if (!attempt) return loginError(res, 'expired');
    if (req.query.error) return loginError(res, 'cancelled');
    if (typeof req.query.code !== 'string' || !req.query.code) return loginError(res, 'failed');
    let identity;
    try {
      identity = await google.identity(req.query.code, attempt);
    } catch {
      return loginError(res, 'failed');
    }
    if (!identity || typeof identity.sub !== 'string' || !identity.sub ||
        typeof identity.email !== 'string' || !identity.email || identity.email_verified !== true ||
        !constantEqual(identity.nonce, attempt.nonce)) {
      return loginError(res, 'failed');
    }
    if (config.gmailOnly && !identity.email.toLowerCase().endsWith('@gmail.com')) {
      return loginError(res, 'gmail-required');
    }
    accounts.clearRestricted(res);
    const prior=previousAccount(store.db,identity.sub);
    store.deleteSession(req.cookies[sessionCookie]);
    if(prior && moderation.isSuspended(prior.id)) {
      clearCookie(res,sessionCookie);
      if(!prior.erased) accounts.restrictedAccess(res,prior.id);
      return loginError(res,prior.erased?'restricted':'suspended');
    }
    const user = store.upsertGoogleUser(identity,prior?.erased?prior.id:undefined);
    verifyMailAddress(store.db,user.id);
    const session = store.createSession(user.id);
    res.cookie(sessionCookie, session.token, { ...cookieOptions, maxAge: SESSION_TTL });
    res.redirect('/app');
  });

  app.get('/api/me', requireUser, (req, res) => {
    res.json({ user: store.getUser(req.session.userId), csrfToken: req.session.csrfToken });
  });
  app.get('/api/profile', requireUser, (req, res) => {dating.assertReady(req.session.userId);res.json({ profile: store.getProfile(req.session.userId) });});
  app.put('/api/profile', requireUser, requireCsrf, writeLimit, (req, res) => {
    dating.assertReady(req.session.userId);
    if (!req.is('application/json') || !req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Send profile fields as JSON.' });
    }
    const profile = {};
    for (const [key, max] of Object.entries(fields)) {
      const value = req.body[key];
      if (typeof value !== 'string' || value.trim().length > max) {
        return res.status(400).json({ error: `${key} must be text of ${max} characters or fewer.` });
      }
      profile[key] = value.trim();
    }
    if (!profile.displayName) return res.status(400).json({ error: 'Please enter a display name.' });
    const previous=dating.rawProfile(req.session.userId);
    if (previous.completed) {
      dating.saveOnboarding(req.session.userId,{...previous,...profile});
      return res.json({profile:store.getProfile(req.session.userId)});
    }
    res.json({ profile: store.saveProfile(req.session.userId, profile) });
  });
  app.post('/auth/logout', requireUser, requireCsrf, (req, res) => {
    store.deleteSession(req.cookies[sessionCookie]);
    clearCookie(res, sessionCookie);
    res.status(204).end();
  });

  app.get('/dev/accounts', requireTesting, (_req,res) => res.json({accounts:store.db.prepare(`SELECT u.id,p.display_name AS name,u.email,u.google_sub FROM test_accounts t JOIN users u ON u.id=t.user_id JOIN profiles p ON p.user_id=u.id WHERE length(u.email)>0 ORDER BY p.display_name`).all().map(describeTestAccount)}));
  app.post('/dev/login', requireTesting, authLimit, (req,res) => {
    if(req.get('origin')!==config.origin || !req.is('application/json')) return res.status(403).json({error:'Open the test account picker on this site.'});
    const id=req.body?.userId;
    if(typeof id==='string' && moderation.isSuspended(id))return res.status(403).json({error:'This account is suspended.'});
    if(typeof id!=='string'||!dating.isTest(id)||!store.getUser(id)?.email)return res.status(404).json({error:'Test account not found.'});
    accounts.clearRestricted(res);
    store.deleteSession(req.cookies[sessionCookie]);const session=store.createSession(id);
    res.cookie(sessionCookie,session.token,{...cookieOptions,maxAge:SESSION_TTL});res.json({ok:true});
  });
  app.get('/api/state', requireUser, (req,res) => res.json({user:store.getUser(req.session.userId),csrfToken:req.session.csrfToken,
    testing:Boolean(localTesting(req)&&dating.isTest(req.session.userId)),...dating.state(req.session.userId),alerts:accounts.alerts(req.session.userId)}));
  app.get('/api/discover',requireUser,(req,res)=>res.json({people:dating.discover(req.session.userId)}));
  app.post('/api/discovery',requireUser,requireCsrf,writeLimit,(req,res)=>res.json(dating.setPaused(req.session.userId,req.body?.paused)));
  app.post('/api/people/:id/block',requireUser,requireCsrf,writeLimit,(req,res)=>res.json(dating.block(req.session.userId,req.params.id)));
  app.post('/api/people/:id/unblock',requireUser,requireCsrf,writeLimit,(req,res)=>res.json(dating.unblock(req.session.userId,req.params.id)));
  app.post('/api/people/:id/report',requireUser,requireCsrf,writeLimit,(req,res)=>res.json(dating.report(req.session.userId,req.params.id,req.body)));
  app.get('/api/people/:id',requireUser,(req,res)=>res.json({person:dating.person(req.session.userId,req.params.id)}));
  app.get('/api/people/:id/photo',requireUser,(req,res)=>{
    const index=req.query.index??'0';
    if(typeof index!=='string'||!/^[0-4]$/.test(index)) throw new AppError(400,'Choose a valid photo.');
    const p=dating.photo(req.session.userId,req.params.id,Number(index));
    res.set('Cache-Control','private, no-store').type(p.mime).send(Buffer.from(p.bytes));
  });
  app.put('/api/profile/photos',requireUser,requireCsrf,writeLimit,
    express.raw({type:'multipart/form-data',limit:'11mb'}),async(req,res)=>{
      let files;
      try {
        const response=new Response(req.body,{headers:{'Content-Type':req.get('content-type')}});
        files=(await response.formData()).getAll('photos');
      } catch {throw new AppError(400,'Choose photos to upload.');}
      if(!files.length || files.length>5 || files.some(f=>!(f instanceof File) || f.size>2*1024*1024))
        throw new AppError(400,'Choose up to 5 photos, each up to 2 MB.');
      const pictures=await Promise.all(files.map(async file=>({mime:file.type,bytes:Buffer.from(await file.arrayBuffer())})));
      // An account may have been deleted or suspended while decoding the multipart body.
      if(store.getSession(req.cookies[sessionCookie])?.userId!==req.session.userId)
        return res.status(401).json({error:'Please sign in again.'});
      dating.putAlbum(req.session.userId,pictures);
      res.json({ok:true});
    });
  app.put('/api/profile/photo',requireUser,requireCsrf,writeLimit,express.raw({type:['image/jpeg','image/png','image/webp'],limit:'2mb'}),(req,res)=>{
    dating.putPhoto(req.session.userId,req.get('content-type')?.split(';')[0],req.body);res.json({ok:true});
  });
  app.put('/api/onboarding',requireUser,requireCsrf,writeLimit,(req,res)=>res.json({profile:dating.saveOnboarding(req.session.userId,req.body)}));
  app.post('/api/people/:id/interest',requireUser,requireCsrf,writeLimit,(req,res)=>res.json(dating.vote(req.session.userId,req.params.id,req.body?.stage,req.body?.value,req.body?.week)));
  app.put('/api/rounds/ranks',requireUser,requireCsrf,writeLimit,(req,res)=>res.json(dating.rank(req.session.userId,req.body)));
  app.post('/dev/rounds/draw',requireTesting,requireUser,requireCsrf,writeLimit,(req,res)=>res.json(dating.drawTestRound(req.session.userId,req.body?.week)));
  app.get('/api/matches',requireUser,(req,res)=>res.json({matches:dating.matches(req.session.userId)}));
  app.get('/api/matches/:id/messages',requireUser,(req,res)=>res.json({messages:dating.messages(req.session.userId,req.params.id)}));
  app.post('/api/matches/:id/read',requireUser,requireCsrf,writeLimit,(req,res)=>res.json(dating.markRead(req.session.userId,req.params.id,req.body?.messageId)));
  app.post('/api/matches/:id/messages',requireUser,requireCsrf,writeLimit,(req,res)=>res.status(201).json({message:dating.send(req.session.userId,req.params.id,req.body)}));
  app.post('/api/matches/:id/dates',requireUser,requireCsrf,writeLimit,(req,res)=>res.status(201).json({date:dating.propose(req.session.userId,req.params.id,req.body)}));
  app.post('/api/dates/:id/respond',requireUser,requireCsrf,writeLimit,(req,res)=>res.json({date:dating.respond(req.session.userId,req.params.id,req.body)}));
  app.post('/api/dates/:id/cancel',requireUser,requireCsrf,writeLimit,(req,res)=>res.json({date:dating.cancel(req.session.userId,req.params.id)}));
  app.post('/api/dates/:id/feedback',requireUser,requireCsrf,writeLimit,(req,res)=>{dating.sweep();res.json({date:dating.submitFeedback(req.session.userId,req.params.id,req.body)});});
  app.post('/dev/dates/:id/chat-window',requireTesting,requireUser,requireCsrf,writeLimit,(req,res)=>{
    dating.advanceTestDate(req.session.userId,req.params.id,true);res.json({ok:true});
  });
  app.post('/dev/dates/:id/elapse',requireTesting,requireUser,requireCsrf,(req,res)=>{dating.advanceTestDate(req.session.userId,req.params.id);res.json({ok:true});});

  app.get('/login', (_req, res) => res.sendFile(`${clientDir}login.html`));
  app.get('/preview', (req, res) => res.redirect(localTesting(req)?'/testing':'/app'));
  app.get('/testing',requireTesting,(_req,res)=>res.sendFile(`${clientDir}testing.html`));
  app.get('/app', requireUser, (_req, res) => res.sendFile(`${clientDir}live.html`));
  app.get('/privacy',(_req,res)=>res.sendFile(clientDir+'privacy.html'));
  app.get('/terms',(_req,res)=>res.sendFile(clientDir+'terms.html'));
  app.get('/about', (_req, res) => res.sendFile(`${publicDir}index.html`));
  app.use('/assets', express.static(`${clientDir}assets`, { index: false }));
  app.use(express.static(publicDir, { extensions: ['html'] }));
  app.use((_req, res) => res.status(404).send('Page not found.'));
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return;
    if(error instanceof AppError)return res.status(error.status).json({error:error.message,...(error.feedbackRequired?{feedbackRequired:error.feedbackRequired}:{})});
    const status = error.status === 400 ? 400 : error.status === 413 ? 413 : 500;
    if (status === 500) console.error('Request failed:', error.code || error.name);
    res.status(status).json({ error: status === 500 ? 'Something went wrong. Please try again.' :
      status === 413 ? 'That request is too large.' : 'Invalid JSON request.' });
  });
  return app;
}
