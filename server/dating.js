import {migrateModeration} from './moderation.js';
import {migrateAccounts} from './accounts.js';
import {createConversationPolicy} from './conversation.js';
import {validateImpressions, summarizeImpressions} from './impressions.js';
import {createPhotos} from './photos.js';
import {createRatings} from './ratings.js';
import {createRounds} from './rounds.js';
import {catalog,weeklyCatalog,eventRatings,assignedVenue,validateChoices,compatible,sharedOptions,eloGap} from './pools.js';
import { randomUUID } from 'node:crypto';

export const INTEREST = ['Not interested', 'Open', 'Interested', 'Very interested'];
export class AppError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}
const fail = (status, message, extra) => { throw new AppError(status, message, extra); };
const parse = value => JSON.parse(value);
const localDay = (time, zone) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(time));

export function migrateDating(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS app_migrations(version INTEGER PRIMARY KEY) STRICT;`);
  if (!db.prepare('SELECT version FROM app_migrations WHERE version = 2').get()) {
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE profiles ADD COLUMN details_json TEXT NOT NULL DEFAULT '{}';
      CREATE TABLE test_accounts(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE) STRICT;
      CREATE TABLE profile_photos(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, mime TEXT NOT NULL, bytes BLOB NOT NULL) STRICT;
      CREATE TABLE matches(id TEXT PRIMARY KEY, user_a TEXT NOT NULL REFERENCES users(id), user_b TEXT NOT NULL REFERENCES users(id),
        stage TEXT NOT NULL DEFAULT 'profile', created_at INTEGER NOT NULL, matched_at INTEGER, UNIQUE(user_a,user_b), CHECK(user_a < user_b)) STRICT;
      CREATE TABLE interests(match_id TEXT NOT NULL REFERENCES matches(id), user_id TEXT NOT NULL REFERENCES users(id),
        profile_interest INTEGER, photo_interest INTEGER, updated_at INTEGER NOT NULL, PRIMARY KEY(match_id,user_id)) STRICT;
      CREATE TABLE messages(id TEXT PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id), sender_id TEXT NOT NULL REFERENCES users(id),
        text TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
      CREATE INDEX messages_match ON messages(match_id,created_at);
      CREATE TABLE dates(id TEXT PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id), proposer_id TEXT NOT NULL REFERENCES users(id),
        starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, time_zone TEXT NOT NULL, place TEXT NOT NULL, activity TEXT NOT NULL,
        status TEXT NOT NULL, created_at INTEGER NOT NULL, agreed_at INTEGER, cancelled_by TEXT REFERENCES users(id), cancelled_at INTEGER,
        feedback_requested_at INTEGER, CHECK(ends_at > starts_at)) STRICT;
      CREATE INDEX dates_due ON dates(status,ends_at);
      CREATE TABLE date_events(id TEXT PRIMARY KEY, date_id TEXT NOT NULL REFERENCES dates(id), actor_id TEXT REFERENCES users(id),
        kind TEXT NOT NULL, payload_json TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
      CREATE TABLE feedback(date_id TEXT NOT NULL REFERENCES dates(id), author_id TEXT NOT NULL REFERENCES users(id),
        body_json TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(date_id,author_id)) STRICT;
      CREATE TABLE notifications(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), date_id TEXT REFERENCES dates(id),
        kind TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER, UNIQUE(user_id,date_id,kind)) STRICT;
      INSERT INTO app_migrations VALUES(2); PRAGMA user_version = 2; COMMIT;`);
  }
  // Additive changes only. Keep the v2 profile / dating data format readable.
  if (!db.prepare('SELECT 1 FROM app_migrations WHERE version = 3').get()) {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE discovery_pauses(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE) STRICT;
      CREATE TABLE blocks(
        owner_id TEXT NOT NULL REFERENCES users(id), subject_id TEXT NOT NULL REFERENCES users(id),
        display_name TEXT NOT NULL, created_at INTEGER NOT NULL,
        PRIMARY KEY(owner_id,subject_id), CHECK(owner_id <> subject_id)
      ) STRICT;
      CREATE TABLE safety_reports(
        id TEXT PRIMARY KEY, reporter_id TEXT NOT NULL REFERENCES users(id), subject_id TEXT NOT NULL REFERENCES users(id),
        reason TEXT NOT NULL, details TEXT NOT NULL, created_at INTEGER NOT NULL, CHECK(reporter_id <> subject_id)
      ) STRICT;
      CREATE TABLE chat_reads(
        match_id TEXT NOT NULL REFERENCES matches(id), user_id TEXT NOT NULL REFERENCES users(id),
        message_id TEXT NOT NULL REFERENCES messages(id), PRIMARY KEY(match_id,user_id)
      ) STRICT;
      CREATE INDEX matches_user_b ON matches(user_b);
      CREATE INDEX dates_match ON dates(match_id,created_at);
      CREATE INDEX events_date ON date_events(date_id,created_at);
      INSERT INTO app_migrations VALUES(3);
      COMMIT;`);
  }
  migrateAccounts(db);
  migrateModeration(db);
}

export function validateFeedback(body) {
  const out = {};
  for (const key of ['self', 'other']) {
    const r = body?.[key];
    if (!r || !['met','cancelled','did-not-meet','prefer-not'].includes(r.attendance)) fail(400, 'Answer attendance for both people.');
    const attendance = r.attendance;
    const punctuality = attendance === 'met' ? r.punctuality : '';
    const cancellation = attendance === 'cancelled' ? r.cancellation : '';
    const notice = ['cancelled','did-not-meet'].includes(attendance) ? r.notice : '';
    if (attendance === 'met' && !['on-time','under-15','15-30','over-30','prefer-not'].includes(punctuality)) fail(400, 'Choose punctuality for each attendee.');
    if (attendance === 'cancelled' && !['day-of','before-day','unknown'].includes(cancellation)) fail(400, 'Choose when the cancellation happened.');
    if (['cancelled','did-not-meet'].includes(attendance) && !['advance','after-start','none','unknown'].includes(notice)) fail(400, 'Answer whether notice was given.');
    out[key] = { attendance, punctuality, cancellation, notice };
  }
  for (const key of ['accurate','ageAccurate','photoAccurate','respectful']) {
    if (!['Yes','No','Prefer not to answer'].includes(body[key])) fail(400, 'Complete the conduct questions.');
    out[key] = body[key];
  }
  if (!['Yes','Open to it','No','Prefer not to answer'].includes(body.chemistry)) fail(400, 'Choose your private chemistry response.');
  Object.assign(out, validateImpressions(body,fail));
  out.chemistry = body.chemistry;
  out.notes = text(body.notes || '', 1000, 'Notes');
  return out;
}
export function text(value, max, label, required = false) {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) fail(400, `${label} must be ${required?'nonempty ':''}text of ${max} characters or fewer.`);
  return value.trim();
}

export function createDating(store, { now = () => Date.now() } = {}) {
  const db = store.db;
  migrateDating(db);
  const ratings=createRatings(db), rounds=createRounds(db,ratings.settlePasses), photos=createPhotos(db);
  const conversation=createConversationPolicy(db,now);
  db.exec(`CREATE TABLE IF NOT EXISTS sample_impressions (
    user_id TEXT PRIMARY KEY REFERENCES test_accounts(user_id) ON DELETE CASCADE, reports_json TEXT NOT NULL
  ) STRICT;`);
  const sampleHistory=db.prepare('SELECT reports_json FROM sample_impressions JOIN test_accounts USING(user_id) WHERE user_id=?');
  function putAlbum(userId,pictures) {
    assertReady(userId);
    try {photos.replace(userId,pictures);}
    catch(error) {
      if (error instanceof TypeError) fail(400,error.message);
      throw error;
    }
  }
  const round=id=>rounds.current(now(),isTest(id));
  const transaction = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const event = (dateId, actorId, kind, payload = {}) => db.prepare('INSERT INTO date_events VALUES(?,?,?,?,?,?)').run(randomUUID(),dateId,actorId,kind,JSON.stringify(payload),now());
  const matchFor = (id, userId) => {
    const m = db.prepare('SELECT * FROM matches WHERE id = ?').get(id);
    if (!m || ![m.user_a,m.user_b].includes(userId)) fail(404, 'Connection not found.');
    return m;
  };
  const otherId = (m, id) => m.user_a === id ? m.user_b : m.user_a;
  const rawConnection = (a,b) => db.prepare("SELECT * FROM matches WHERE user_a=? AND user_b=? AND stage!='expired'").get(...[a,b].sort());
  // A zero permanently closes the pair for assignment. Until the draw, the
  // other person sees exactly their own side of an unanswered introduction.
  const privateDecision=db.prepare(`SELECT mine.profile_interest AS profile,mine.photo_interest AS photo,
    theirs.profile_interest AS otherProfile,theirs.photo_interest AS otherPhoto
    FROM pool_entries p JOIN interests theirs ON theirs.match_id=p.match_id AND theirs.user_id<>?
    LEFT JOIN interests mine ON mine.match_id=p.match_id AND mine.user_id=?
    WHERE p.match_id=? AND p.week=? AND (theirs.profile_interest=0 OR theirs.photo_interest=0)`);
  function viewerMatch(m,viewer) {
    if(m?.stage!=='closed' || m.matched_at!==null || blocked(m.user_a,m.user_b)) return m;
    const vote=privateDecision.get(viewer,viewer,m.id,round(viewer).week);
    if(!vote || vote.profile===0 || vote.photo===0) return m;
    if(vote.otherProfile===0 && vote.profile===null) return null;
    return {...m,stage:vote.otherPhoto===0?'photos':'profile'};
  }
  const connection = (viewer,other) => viewerMatch(rawConnection(viewer,other),viewer);
  const blocked = (a,b) => Boolean(db.prepare(`SELECT 1 FROM blocks WHERE
    (owner_id=? AND subject_id=?) OR (owner_id=? AND subject_id=?)
    UNION ALL SELECT 1 FROM account_suspensions WHERE user_id IN (?,?)`).get(a,b,b,a,a,b));
  const paused = id => Boolean(db.prepare('SELECT 1 FROM discovery_pauses WHERE user_id=?').get(id));
  const dateFor = (id, userId) => {
    const d = db.prepare('SELECT * FROM dates WHERE id = ?').get(id);
    if (!d) fail(404, 'Date not found.');
    const m = matchFor(d.match_id,userId);
    return { d, m };
  };
  const reports = id => db.prepare('SELECT * FROM feedback WHERE date_id = ?').all(id).map(r=>({...r,body:parse(r.body_json)}));
  const due = d => d.agreed_at !== null && d.ends_at <= now() && ['agreed','cancelled','completed'].includes(d.status);
  const pending = userId => db.prepare(`SELECT d.* FROM dates d JOIN matches m ON m.id=d.match_id
    WHERE (m.user_a=? OR m.user_b=?) AND d.agreed_at IS NOT NULL AND d.ends_at<=?
    AND d.status IN ('agreed','cancelled','completed')
    AND NOT EXISTS(SELECT 1 FROM feedback f WHERE f.date_id=d.id AND f.author_id=?) ORDER BY d.ends_at`).all(userId,userId,now(),userId);
  const assertReady = userId => {
    const items = pending(userId);
    if (items.length) fail(423, 'Please complete your post-date feedback before continuing.', { feedbackRequired: items.map(d=>d.id) });
  };
  function assertMatched(m,userId) {
    assertReady(userId);
    if (blocked(m.user_a,m.user_b)) fail(404,'Connection not found.');
    if (m.stage!=='matched') fail(403,'A match is required.');
    const access=conversation(m);
    if(access.chatLocked) fail(423,'Feedback is pending for this date.');
    return access;
  }
  function assertChatOpen(m,userId) {
    if(!assertMatched(m,userId).chatOpen) fail(403,'Chat is unavailable.');
  }
  const isTest = id => Boolean(db.prepare('SELECT 1 FROM test_accounts WHERE user_id=?').get(id));
  const photoInfo = id => {const photoCount=photos.count(id);return {hasPhoto:photoCount>0,photoCount};};
  const rawProfile = id => {
    const p = db.prepare('SELECT * FROM profiles WHERE user_id=?').get(id);
    return p ? { ...store.getProfile(id), ...parse(p.details_json) } : null;
  };
  function metrics(userId) {
    const ms = db.prepare('SELECT * FROM matches WHERE user_a=? OR user_b=?').all(userId,userId);
    const ds = db.prepare(`SELECT d.match_id,d.agreed_at,own.body_json AS mine,
      partner.author_id AS partnerId,partner.body_json AS theirs
      FROM dates d JOIN matches m ON m.id=d.match_id
      LEFT JOIN feedback own ON own.date_id=d.id AND own.author_id=?
      LEFT JOIN feedback partner ON partner.date_id=d.id AND partner.author_id<>?
      WHERE m.user_a=? OR m.user_b=? ORDER BY d.ends_at,d.id`).all(userId,userId,userId,userId);
    const history = { accuracy:ratings.accuracy(userId), confirmedDates:0, reportedNoShows:0, dayOfCancellations:0, onTimeArrivals:0, lateArrivals:0, disputedReports:0, reportsReceived:0 };
    const datedMatches = new Set(), agreedMatches = new Set();
    // Local sample history is older than real feedback. It never creates
    // connections, changes Elo or adds to the private intent counts.
    const sample = sampleHistory.get(userId);
    const observations = sample ? parse(sample.reports_json) : [];
    for (const d of ds) {
      if (d.agreed_at !== null) agreedMatches.add(d.match_id);
      observations.push({partnerId:d.partnerId,matchId:d.match_id,
        mine:d.mine && parse(d.mine),theirs:d.theirs && parse(d.theirs)});
    }
    for (const {mine,theirs,matchId} of observations) {
      if (mine && theirs && mine.self.attendance==='met' && mine.other.attendance==='met' && theirs.self.attendance==='met' && theirs.other.attendance==='met') {
        history.confirmedDates++;
        if (matchId) datedMatches.add(matchId);
        else for(const [key,answer] of [['age',theirs.ageAccurate],['photo',theirs.photoAccurate],['profile',theirs.accurate]]) {
          if(answer==='Yes'||answer==='No') history.accuracy[key].total++;
          if(answer==='Yes') history.accuracy[key].yes++;
        }
      }
      if (theirs) {
        history.reportsReceived++;
        const r=theirs.other;
        if (r.attendance==='did-not-meet' && r.notice==='none') history.reportedNoShows++;
        if (r.attendance==='cancelled' && r.cancellation==='day-of') history.dayOfCancellations++;
        if (r.attendance==='met' && r.punctuality==='on-time') history.onTimeArrivals++;
        if (r.attendance==='met' && ['under-15','15-30','over-30'].includes(r.punctuality)) history.lateArrivals++;
        if (mine && mine.self.attendance!=='prefer-not' && ['attendance','punctuality','cancellation','notice'].some(k=>mine.self[k]!==r[k])) history.disputedReports++;
      }
    }
    const conversations = db.prepare(`SELECT m.id FROM matches m JOIN messages x ON x.match_id=m.id
      WHERE m.user_a=? OR m.user_b=? GROUP BY m.id HAVING COUNT(DISTINCT x.sender_id)=2`).all(userId,userId).map(r=>r.id);
    const events=db.prepare(`SELECT e.* FROM date_events e JOIN dates d ON d.id=e.date_id JOIN matches m ON m.id=d.match_id WHERE m.user_a=? OR m.user_b=?`).all(userId,userId);
    const invitations=events.filter(e=>['proposed','countered'].includes(e.kind)&&parse(e.payload_json).recipientId===userId).length;
    const accepted=events.filter(e=>e.kind==='accepted'&&e.actor_id===userId).length;
    const matches=ms.filter(m=>m.matched_at!==null).length;
    const qualified=matches>=5 && conversations.length>=3 && invitations>=3;
    const conversationAgreements=conversations.filter(id=>agreedMatches.has(id)).length;
    const score=qualified?Math.round(100*(0.6*(accepted/invitations)+0.4*(conversations.length?conversationAgreements/conversations.length:0))):null;
    const neverAgrees=qualified && agreedMatches.size===0;
    const activeDater=qualified && agreedMatches.size>=2 && conversationAgreements/Math.max(1,conversations.length)>=0.5;
    const denominator=history.confirmedDates+history.reportedNoShows;
    return { public: { ...history, ...summarizeImpressions(observations), ...(sample?{sampleHistory:true}:{}), attendancePercent:denominator?Math.round(history.confirmedDates/denominator*100):null },
      private: { ...ratings.scores(userId), fullMatches:matches, conversations:conversations.length, agreedConnections:agreedMatches.size,
        confirmedConnections:datedMatches.size, invitationsReceived:invitations, invitationsAccepted:accepted,
        matchToDatePercent:matches?Math.round(datedMatches.size/matches*100):null,
        conversationToDatePercent:conversations.length?Math.round(conversations.filter(id=>datedMatches.has(id)).length/conversations.length*100):null,
        intentScore:score, ranking:!qualified?'Learning':neverAgrees?'Mostly conversation':activeDater?'Ready to meet':'Mixed pace', qualified, neverAgrees, activeDater,
        policy:'Intent ranking starts after 5 full matches, 3 two-way conversations, and 3 invitations. Scores combine acceptance (60%) and conversations reaching agreement (40%).' } };
  }
  // Public profiles are an allowlist. Never return private seeking preferences,
  // scoring inputs, or new fields added to the owner's profile by default.
  const profileView = (id, viewerId, p, m, history, options=[]) => {
    const {displayName,age,gender,pronouns,city,bio,interests,lookingFor}=p;
    return { id,displayName,age,gender,pronouns,city,bio,interests,lookingFor,history,
      shared:sharedOptions(options),isTest:isTest(id),...photoInfo(id),
      photoUnlocked:viewerId===id || Boolean(m&&['photos','eligible','matched'].includes(m.stage)),
      matchId:m?.id||null,stage:m?.stage||'profile' };
  };
  const publicPerson = (id, viewerId) => {
    const p=rawProfile(id), m=connection(viewerId,id);
    if (!p || (id!==viewerId && (!p.completed || isTest(id)!==isTest(viewerId) || blocked(id,viewerId)
      || m?.stage==='closed' || (!m && (paused(id)||paused(viewerId)))))) fail(404,'Profile not found.');
    const options=m?.stage==='matched'?[]:compatible(rawProfile(viewerId),p,round(viewerId).week);
    return profileView(id,viewerId,p,m,metrics(id).public,options);
  };
  // Recheck symmetric preferences and availability at assignment time.
  function pairing(viewerId,id,week,me=rawProfile(viewerId),mine=metrics(viewerId).private) {
    const p=rawProfile(id);
    if(!me?.completed || !p?.completed || id===viewerId || isTest(id)!==isTest(viewerId)
      || paused(viewerId) || paused(id) || blocked(id,viewerId)
      || (me.seeking!=='Everyone' && me.seeking!==p.gender)
      || (p.seeking!=='Everyone' && p.seeking!==me.gender)) return null;
    const options=compatible(me,p,week);
    if(!options.length) return null;
    const stats=metrics(id),theirs=stats.private;
    if ((mine.activeDater && theirs.neverAgrees) || (mine.neverAgrees && theirs.activeDater)) return null;
    return {options,eloGap:eloGap(mine,theirs),profile:p,history:stats.public};
  }
  function introduction(viewerId,id,me,mine,week=round(viewerId).week) {
    const m=connection(viewerId,id);
    if(m && ['closed','matched'].includes(m.stage)) return null;
    const info=pairing(viewerId,id,week,me,mine);
    if(!info) return null;
    return {person:profileView(id,viewerId,info.profile,m,info.history,info.options),
      fit:info.options[0].score,distance:info.eloGap,options:info.options};
  }
  const visiblePerson = (userId,id) => {
    if(id===userId || connection(userId,id)) return publicPerson(id,userId);
    return introduction(userId,id)?.person ?? fail(404,'Profile not found.');
  };
  function evaluate(m,week) {
    if(pending(m.user_a).length || pending(m.user_b).length) return null;
    const info=pairing(m.user_a,m.user_b,week);
    if(!info) return null;
    info.options=info.options.filter(o=>o.startsAt>=now()+24*3600000);
    return info;
  }
  function assertFree(m,startsAt,endsAt,exceptId='') {
    if(db.prepare(`SELECT 1 FROM dates d JOIN matches m ON d.match_id=m.id
      WHERE d.status='agreed' AND d.id<>? AND d.starts_at<? AND d.ends_at>?
      AND (m.user_a IN (?,?) OR m.user_b IN (?,?))`)
      .get(exceptId,endsAt,startsAt,m.user_a,m.user_b,m.user_a,m.user_b))
      fail(409,'This conflicts with another date. Choose a different time.');
  }
  const dateView = (d, userId) => {
    const m=matchFor(d.match_id,userId), partner=otherId(m,userId), rs=reports(d.id);
    const assigned=Boolean(db.prepare('SELECT 1 FROM assignments WHERE date_id=?').get(d.id));
    return { id:d.id, matchId:m.id, assigned, ...(assigned?assignedVenue(d.place):{}), proposerId:assigned?null:d.proposer_id, partnerId:partner, partnerName:m.stage==='closed'?'Former connection':rawProfile(partner)?.displayName,
      startsAt:d.starts_at, endsAt:d.ends_at, timeZone:d.time_zone, place:d.place, activity:d.activity, status:d.status, closed:m.stage==='closed',
      agreedAt:d.agreed_at, cancelledBy:d.cancelled_by, cancelledAt:d.cancelled_at, due:due(d),
      submitted:Boolean(rs.find(r=>r.author_id===userId)), bothSubmitted:rs.length===2,
      // Never send a counterpart's private answers or chemistry to this client.
      myFeedback:rs.find(r=>r.author_id===userId)?.body||null,
      events:db.prepare('SELECT kind,created_at AS createdAt FROM date_events WHERE date_id=? ORDER BY created_at').all(d.id),
      canAdvanceTestTime:isTest(m.user_a)&&isTest(m.user_b) };
  };
  function sweep() {
    transaction(()=>{
      rounds.sweep(now(),evaluate);
      const ds=db.prepare(`SELECT * FROM dates WHERE agreed_at IS NOT NULL AND ends_at<=? AND status IN ('agreed','cancelled') AND feedback_requested_at IS NULL`).all(now());
      db.prepare("UPDATE dates SET status='expired' WHERE status='proposed' AND starts_at<=?").run(now());
      for (const d of ds) {
        db.prepare('UPDATE dates SET feedback_requested_at=? WHERE id=?').run(now(),d.id);
        const m=db.prepare('SELECT * FROM matches WHERE id=?').get(d.match_id);
        for (const user of [m.user_a,m.user_b]) db.prepare(`INSERT OR IGNORE INTO notifications VALUES(?,?,?,?,?,NULL)`).run(randomUUID(),user,d.id,'feedback_due',now());
        event(d.id,null,'feedback_requested');
      }
    });
  }
  function plan(body) {
    if(!body||typeof body!=='object'||Array.isArray(body))fail(400,'Send a date plan as JSON.');
    const startsAt=Date.parse(body.startsAt), endsAt=Date.parse(body.endsAt);
    if (!Number.isFinite(startsAt)||!Number.isFinite(endsAt)||startsAt<=now()||endsAt<=startsAt||endsAt-startsAt>8*60*60*1000) fail(400,'Choose a future date with an end time, lasting no more than 8 hours.');
    const timeZone=text(body.timeZone||'UTC',80,'Time zone',true);
    try { localDay(startsAt,timeZone); } catch { fail(400,'Choose a valid time zone.'); }
    return { startsAt,endsAt,timeZone,place:text(body.place,200,'Public place',true),activity:text(body.activity,500,'Plan',true) };
  }
  function endPlan(d,userId,withdraw=false) {
    const time=now(), status=withdraw?'withdrawn':'cancelled';
    db.prepare('UPDATE dates SET status=?,cancelled_by=?,cancelled_at=? WHERE id=?').run(status,userId,time,d.id);
    if(!withdraw) {
      const m=matchFor(d.match_id,userId);
      db.prepare('INSERT INTO account_alerts VALUES(?,?,?,?,?)').run(randomUUID(),otherId(m,userId),'cancelled',String(d.starts_at),time);
    }
    event(d.id,userId,status,{dayOf:localDay(time,d.time_zone)===localDay(d.starts_at,d.time_zone),noticeAt:time});
  }
  function block(userId,id,report) {
    if (userId===id) fail(400,'Choose someone else.');
    return transaction(()=>{
      const m=rawConnection(userId,id);
      // A safety action must remain available during the feedback gate, even
      // when the other person has already ended the connection.
      const name=m?.stage==='closed'?'Former connection':visiblePerson(userId,id).displayName;
      db.prepare('INSERT OR IGNORE INTO blocks VALUES(?,?,?,?)').run(userId,id,name,now());
      if (report) {
        db.prepare('INSERT INTO safety_reports VALUES(?,?,?,?,?,?)')
          .run(randomUUID(),userId,id,report.reason,report.details,now());
      }
      // Safety actions override a private pass, even after a later unblock.
      if(m) db.prepare('DELETE FROM pool_entries WHERE match_id=?').run(m.id);
      if (m && m.stage!=='closed') {
        db.prepare("UPDATE matches SET stage='closed' WHERE id=?").run(m.id);
        const upcoming=db.prepare(`SELECT * FROM dates WHERE match_id=? AND
          ((status='proposed' AND starts_at>?) OR (status='agreed' AND ends_at>?))`).all(m.id,now(),now());
        for (const d of upcoming) endPlan(d,userId,d.status==='proposed');
      }
      return {ok:true};
    });
  }
  function readCursor(matchId,userId) {
    return db.prepare(`SELECT m.created_at AS time,m.rowid AS sequence FROM chat_reads r
      JOIN messages m ON r.message_id=m.id WHERE r.match_id=? AND r.user_id=?`).get(matchId,userId)
      ?? {time:-1,sequence:-1};
  }
  function chatPreview(matchId,userId) {
    const {time,sequence}=readCursor(matchId,userId);
    const {unreadCount}=db.prepare(`SELECT COUNT(*) AS unreadCount FROM messages
      WHERE match_id=? AND sender_id<>? AND (created_at,rowid)>(?,?)`).get(matchId,userId,time,sequence);
    const lastMessage=db.prepare(`SELECT id,sender_id AS senderId,text,created_at AS createdAt FROM messages
      WHERE match_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(matchId)??null;
    return {unreadCount,lastMessage};
  }
  return {
    now, db, isTest, assertReady, sweep, metrics, rawProfile, publicPerson,
    pending: id=>pending(id).map(d=>dateView(d,id)),
    drawTestRound(userId,week) {
      if(!isTest(userId))fail(404,'Not found.');
      sweep();
      assertReady(userId);
      if(week!==round(userId).week)fail(409,'This round has closed.');
      return transaction(()=>{
        const plans=rounds.draw(week,1,now(),evaluate);
        return {assigned:plans.filter(p=>[p.pair.user_a,p.pair.user_b].includes(userId)).length};
      });
    },
    rank(userId,body) {
      sweep();
      assertReady(userId);
      const {week,slot,ids}=body||{};
      if(week!==round(userId).week)fail(409,'This round has closed.');
      if(!catalog.slots.some(s=>s.id===slot)||!Array.isArray(ids)||ids.length>3||
        new Set(ids).size!==ids.length||!ids.every(i=>typeof i==='string'))fail(400,'Choose up to three distinct matches.');
      for(const id of ids) {
        const m=matchFor(id,userId);
        if(m.stage!=='eligible'||!pairing(userId,otherId(m,userId),week)?.options.some(o=>o.slot===slot))
          fail(409,'These matches are no longer available together.');
      }
      rounds.saveRanks(userId,week,slot,ids);
      return {ok:true};
    },
    setPaused(userId,value) {
      sweep();
      if (typeof value!=='boolean') fail(400,'Choose whether to pause discovery.');
      if (value) db.prepare('INSERT OR IGNORE INTO discovery_pauses VALUES(?)').run(userId);
      else db.prepare('DELETE FROM discovery_pauses WHERE user_id=?').run(userId);
      return {ok:true};
    },
    block(userId,id) {return block(userId,id);},
    report(userId,id,body) {
      const reason=text(body?.reason,100,'Reason',true);
      const details=text(body?.details??'',2000,'Report details');
      return block(userId,id,{reason,details});
    },
    unblock(userId,id) {
      db.prepare('DELETE FROM blocks WHERE owner_id=? AND subject_id=?').run(userId,id);
      return {ok:true};
    },
    markRead(userId,matchId,messageId) {
      const m=matchFor(matchId,userId);
      assertChatOpen(m,userId);
      return transaction(()=>{
        const target=db.prepare('SELECT created_at AS time,rowid AS sequence FROM messages WHERE id=? AND match_id=?')
          .get(text(messageId,100,'Message ID',true),matchId);
        if (!target) fail(404,'Message not found.');
        const cursor=readCursor(matchId,userId);
        // Never acknowledge a message which arrived after the client rendered,
        // or rewind if a stale tab acknowledges an older message.
        if (target.time>cursor.time || (target.time===cursor.time && target.sequence>cursor.sequence)) {
          db.prepare(`INSERT INTO chat_reads VALUES(?,?,?) ON CONFLICT(match_id,user_id)
            DO UPDATE SET message_id=excluded.message_id`).run(matchId,userId,messageId.trim());
        }
        return {ok:true};
      });
    },
    saveOnboarding(userId,body) {
      assertReady(userId);
      if(!body||typeof body!=='object'||Array.isArray(body))fail(400,'Send your profile as JSON.');
      const age=Number(body.age);
      if (!Number.isInteger(age)||age<18||age>120) fail(400,'You must be 18 or older. Enter a valid age.');
      const gender=text(body.gender,40,'Gender',true),seeking=text(body.seeking,40,'Who you would like to meet',true);
      if (!['Women','Men','Nonbinary'].includes(gender)||!['Women','Men','Everyone'].includes(seeking)) fail(400,'Choose valid matching preferences.');
      if(!photos.count(userId))fail(400,'Add your private photo before completing your profile.');
      const profile={};for(const [k,max] of Object.entries({displayName:80,city:120,bio:2000,interests:500,lookingFor:500}))profile[k]=text(body[k],max,k,true);
      const details={age,gender,seeking,pronouns:text(body.pronouns||'',40,'Pronouns'),...validateChoices(body,fail),completed:true};
      sweep();
      transaction(()=>{
        store.saveProfile(userId,profile);
        db.prepare('UPDATE profiles SET details_json=? WHERE user_id=?').run(JSON.stringify(details),userId);
        for(const m of db.prepare(`SELECT * FROM matches WHERE (user_a=? OR user_b=?)
          AND (stage IN ('profile','photos','eligible') OR
            (stage='closed' AND id IN (SELECT match_id FROM pool_entries)))`).all(userId,userId)) {
          const other=otherId(m,userId),p=rawProfile(other);
          if(!compatible(details,p,round(userId).week).length ||
             (seeking!=='Everyone' && seeking!==p.gender) || (p.seeking!=='Everyone' && p.seeking!==gender)) {
            if(m.stage==='closed') db.prepare('DELETE FROM pool_entries WHERE match_id=?').run(m.id);
            else db.prepare("UPDATE matches SET stage='expired' WHERE id=?").run(m.id);
          }
        }
      });
      return rawProfile(userId);
    },
    photo(userId,subjectId,index=0) {
      assertReady(userId);
      if (userId!==subjectId && (blocked(userId,subjectId) || !['photos','eligible','matched'].includes(connection(userId,subjectId)?.stage))) {
        fail(403,'Photos stay hidden until mutual profile interest.');
      }
      const photo=photos.get(subjectId,index);
      if(!photo)fail(404,'No photo yet.');
      return photo;
    },
    putAlbum,
    putPhoto(userId,mime,bytes) { putAlbum(userId,[{mime,bytes}]); },
    discover(userId) {
      assertReady(userId);
      const me=rawProfile(userId);if(!me.completed||paused(userId))return [];
      const myStats=metrics(userId).private, week=round(userId).week;
      const interests=p=>new Set(p.interests.toLowerCase().split(',').map(tag=>tag.trim()).filter(Boolean));
      const mine=interests(me);
      const people=db.prepare('SELECT user_id FROM profiles WHERE user_id<>?').all(userId)
        .map(row=>introduction(userId,row.user_id,me,myStats,week)).filter(Boolean)
        .map(item=>({
          ...item,
          shared:[...interests(item.person)].filter(tag=>mine.has(tag)).length,
          local:item.person.city.toLowerCase()===me.city.toLowerCase(),
        }));
      const ties=(a,b)=>a.distance-b.distance || b.shared-a.shared || b.local-a.local ||
        a.person.displayName.localeCompare(b.person.displayName);
      const eventPools=new Map();
      for(const item of people) {
        item.person.slotOrder={};
        item.person.eventOrder={};
        for(const {id,score} of item.options) {
          if(!eventPools.has(id)) eventPools.set(id,[]);
          eventPools.get(id).push({item,score});
        }
      }
      for(const [event,entries] of eventPools) {
        entries.sort((a,b)=>b.score-a.score || ties(a.item,b.item))
          .forEach(({item},index)=>{item.person.eventOrder[event]=index;});
      }
      // Send each slot's ordering, keeping the underlying preferences private.
      for(const slot of me.slots||[]) {
        people.map(item=>({item,score:item.options.find(o=>o.slot===slot)?.score}))
          .filter(row=>row.score)
          .sort((a,b)=>b.score-a.score || ties(a.item,b.item))
          .forEach(({item},index)=>{item.person.slotOrder[slot]=index;});
      }
      return people.sort((a,b)=>b.fit-a.fit || ties(a,b)).map(item=>item.person);
    },
    person(userId,id) {assertReady(userId);return visiblePerson(userId,id);},
    matches(userId) {
      assertReady(userId);
      return db.prepare('SELECT * FROM matches WHERE user_a=? OR user_b=? ORDER BY created_at DESC').all(userId,userId)
        .map(row=>viewerMatch(row,userId)).filter(m=>m && !['closed','expired'].includes(m.stage) && !blocked(m.user_a,m.user_b)).map(m=>{
        const mine=db.prepare('SELECT * FROM interests WHERE match_id=? AND user_id=?').get(m.id,userId);
        const ds=db.prepare('SELECT * FROM dates WHERE match_id=? ORDER BY created_at DESC').all(m.id).map(d=>dateView(d,userId));
        const access=conversation(m);
        const activity=access.chatOpen?db.prepare('SELECT COUNT(*) AS count, MAX(created_at) AS lastAt FROM messages WHERE match_id=?').get(m.id):{count:0,lastAt:null};
        const preview=access.chatOpen?chatPreview(m.id,userId):{unreadCount:0,lastMessage:null};
        return {id:m.id,stage:m.stage,partner:publicPerson(otherId(m,userId),userId),myProfileInterest:mine?.profile_interest??null,myPhotoInterest:mine?.photo_interest??null,dates:ds,
          messageCount:activity.count,lastMessageAt:activity.lastAt,...access,...preview};
      });
    },
    vote(userId,subjectId,stage,value,week) {
      sweep();
      assertReady(userId);
      const current=round(userId);
      if(week!==undefined && week!==current.week) fail(409,'This round has closed. Please review the new dates.');
      if(isTest(userId)!==isTest(subjectId))fail(403,'Test accounts and real accounts cannot be connected.');
      if(userId===subjectId||!rawProfile(subjectId)?.completed||!rawProfile(userId)?.completed)fail(400,'Complete both profiles before matching.');
      if(!['profile','photo'].includes(stage)||!Number.isInteger(value)||value<0||value>3)fail(400,'Choose a valid interest level.');
      return transaction(()=>{
        const [a,b]=[userId,subjectId].sort();let m=db.prepare('SELECT * FROM matches WHERE user_a=? AND user_b=?').get(a,b);
        if(blocked(a,b)) fail(404,'Profile not found.');
        const hiddenPass=m?.stage==='closed';
        if(hiddenPass) {
          const visible=viewerMatch(m,userId);
          if(visible?.stage==='closed') fail(409,'This matching decision is already complete.');
          m=visible??{...m,stage:'profile'};
          if(!visible) db.prepare('UPDATE matches SET created_at=? WHERE id=?').run(now(),m.id);
        }
        if (!['eligible','matched'].includes(m?.stage) && !introduction(userId,subjectId)) fail(404,'Profile not found.');
        if(!m){const id=randomUUID();db.prepare('INSERT INTO matches(id,user_a,user_b,created_at) VALUES(?,?,?,?)').run(id,a,b,now());m=matchFor(id,userId);}
        if(m.stage==='expired') {
          db.prepare('DELETE FROM interests WHERE match_id=?').run(m.id);
          db.prepare("UPDATE matches SET stage='profile',created_at=? WHERE id=?").run(now(),m.id);
          m.stage='profile';
        }
        rounds.enroll(m.id,current.week,isTest(userId));
        if(m.stage==='closed'||m.stage==='eligible'||m.stage==='matched')fail(409,'This matching decision is already complete.');
        if(stage==='photo'&&m.stage!=='photos')fail(403,'Mutual profile interest comes first.');
        if(stage==='profile'&&m.stage!=='profile')fail(409,'The profile stage is complete.');
        db.prepare('INSERT OR IGNORE INTO interests(match_id,user_id,updated_at) VALUES(?,?,?)').run(m.id,userId,now());
        const column=stage==='profile'?'profile_interest':'photo_interest';
        const existing=db.prepare(`SELECT ${column} AS value FROM interests WHERE match_id=? AND user_id=?`).get(m.id,userId);
        if(existing.value!==null&&existing.value!==value)fail(409,'Your response is already recorded.');
        db.prepare(`UPDATE interests SET ${column}=?,updated_at=? WHERE match_id=? AND user_id=?`).run(value,now(),m.id,userId);
        if(stage==='profile' && value>0)ratings.profileVote(m.id,userId,subjectId,value);
        if(hiddenPass) return {matchId:m.id,stage:value===0?'closed':m.stage};
        const votes=db.prepare(`SELECT ${column} AS value FROM interests WHERE match_id=?`).all(m.id);
        let next=m.stage;if(votes.some(v=>v.value===0))next='closed';else if(votes.length===2&&votes.every(v=>v.value>0))next=stage==='profile'?'photos':'eligible';
        db.prepare('UPDATE matches SET stage=? WHERE id=?').run(next,m.id);
        return {matchId:m.id,stage:next};
      });
    },
    messages(userId,id) {const m=matchFor(id,userId);assertChatOpen(m,userId);return db.prepare('SELECT id,sender_id AS senderId,text,created_at AS createdAt FROM messages WHERE match_id=? ORDER BY created_at DESC,rowid DESC LIMIT 500').all(id).reverse();},
    send(userId,id,body) {const m=matchFor(id,userId);assertChatOpen(m,userId);const value=text(body?.text,2000,'Message',true);const message={id:randomUUID(),senderId:userId,text:value,createdAt:now()};db.prepare('INSERT INTO messages VALUES(?,?,?,?,?)').run(message.id,id,userId,value,message.createdAt);return message;},
    propose(userId,id,body) {
      const m=matchFor(id,userId);const access=assertMatched(m,userId);const p=plan(body);
      if(db.prepare("SELECT 1 FROM dates WHERE match_id=? AND (status='agreed' OR (status='proposed' AND starts_at>?))").get(id,now()))fail(409,'You already have an active invitation or date.');
      if(!access.canPlan) fail(403,'Another invitation is unavailable.');
      return transaction(()=>{const did=randomUUID();db.prepare(`INSERT INTO dates(id,match_id,proposer_id,starts_at,ends_at,time_zone,place,activity,status,created_at) VALUES(?,?,?,?,?,?,?,?,'proposed',?)`).run(did,id,userId,p.startsAt,p.endsAt,p.timeZone,p.place,p.activity,now());event(did,userId,'proposed',{recipientId:otherId(m,userId),...p});return dateView(db.prepare('SELECT * FROM dates WHERE id=?').get(did),userId);});
    },
    respond(userId,id,body) {
      const {d,m}=dateFor(id,userId);assertMatched(m,userId);
      if(d.status!=='proposed'||d.proposer_id===userId)fail(409,'Only the invited person can respond to a pending invitation.');
      if(d.starts_at<=now())fail(409,'This invitation has expired. Propose a new future time.');
      return transaction(()=>{
        if(body?.action==='accept'){assertFree(m,d.starts_at,d.ends_at);db.prepare("UPDATE dates SET status='agreed',agreed_at=? WHERE id=?").run(now(),id);event(id,userId,'accepted');}
        else if(body?.action==='decline'){db.prepare("UPDATE dates SET status='declined' WHERE id=?").run(id);event(id,userId,'declined');}
        else if(body?.action==='counter'){const p=plan(body);db.prepare('UPDATE dates SET proposer_id=?,starts_at=?,ends_at=?,time_zone=?,place=?,activity=? WHERE id=?').run(userId,p.startsAt,p.endsAt,p.timeZone,p.place,p.activity,id);event(id,userId,'countered',{recipientId:otherId(m,userId),...p});}
        else fail(400,'Choose accept, decline, or counter.');
        return dateView(db.prepare('SELECT * FROM dates WHERE id=?').get(id),userId);
      });
    },
    cancel(userId,id) {
      const {d,m}=dateFor(id,userId);
      assertMatched(m,userId);
      const withdraw=d.status==='proposed' && d.proposer_id===userId && d.starts_at>now();
      if (!withdraw && (d.status!=='agreed' || d.ends_at<=now())) fail(409,'Only your pending invitation or an upcoming agreed date can be canceled.');
      return transaction(()=>{
        endPlan(d,userId,withdraw);
        return dateView(db.prepare('SELECT * FROM dates WHERE id=?').get(id),userId);
      });
    },
    submitFeedback(userId,id,body) {
      const {d}=dateFor(id,userId);if(!due(d))fail(409,'Feedback opens after the agreed end time.');const feedback=validateFeedback(body);
      return transaction(()=>{
        if(db.prepare('SELECT 1 FROM feedback WHERE date_id=? AND author_id=?').get(id,userId))fail(409,'Your feedback has already been submitted.');
        db.prepare('INSERT INTO feedback VALUES(?,?,?,?)').run(id,userId,JSON.stringify(feedback),now());event(id,userId,'feedback_submitted');
        db.prepare("UPDATE notifications SET read_at=? WHERE user_id=? AND date_id=? AND kind='feedback_due'").run(now(),userId,id);
        if(reports(id).length===2) {
          db.prepare("UPDATE dates SET status='completed' WHERE id=?").run(id);
          ratings.feedback(id);
        }
        return dateView(db.prepare('SELECT * FROM dates WHERE id=?').get(id),userId);
      });
    },
    advanceTestDate(userId,id,toChat=false) {
      const {d,m}=dateFor(id,userId);
      if(!isTest(m.user_a)||!isTest(m.user_b)||d.agreed_at===null||d.status!=='agreed'||d.ends_at<=now())
        fail(403,'Time controls are only available for agreed test dates.');
      transaction(()=>{
        const start=toChat?now()+3600000:now()-3600001;
        const end=toChat?start+(d.ends_at-d.starts_at):start+3600000;
        if(toChat) {
          if(start>=d.starts_at) fail(409,'The chat window has already started.');
          assertFree(m,start,end,id);
        }
        event(id,userId,'test_time_advanced',{originalStartsAt:d.starts_at,originalEndsAt:d.ends_at});
        db.prepare('UPDATE dates SET starts_at=?,ends_at=? WHERE id=?').run(start,end,id);
      });
      sweep();
    },
    state(userId) {
      sweep();const needs=pending(userId).map(d=>dateView(d,userId));
      const current=round(userId),profile=rawProfile(userId);
      const matches=needs.length?[]:this.matches(userId);
      const ranks=rounds.ranks(userId,current.week);
      for(const slot of Object.keys(ranks)) {
        ranks[slot]=ranks[slot].filter(id=>matches.some(m=>m.id===id && m.stage==='eligible' && m.partner.shared.some(o=>o.slot===slot)));
      }
      return {catalog:weeklyCatalog(current.week),round:current,ranks,profile:{...profile,eventRatings:eventRatings(profile),needsChoices:!!profile.completed&&!profile.slots,...photoInfo(userId)},metrics:metrics(userId),pendingFeedback:needs,
        paused:paused(userId),
        blocked:db.prepare('SELECT subject_id AS id,display_name AS displayName FROM blocks WHERE owner_id=? ORDER BY created_at DESC').all(userId),
        matches,discover:needs.length?[]:this.discover(userId),
        notifications:db.prepare('SELECT id,date_id AS dateId,kind,created_at AS createdAt,read_at AS readAt FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 50').all(userId)};
    },
  };
}
