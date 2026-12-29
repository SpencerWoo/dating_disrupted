import { randomUUID } from 'node:crypto';

export function migrateModeration(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_suspensions (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL UNIQUE,
      reason TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS moderation_actions (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      subject_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      report_id TEXT REFERENCES safety_reports(id) ON DELETE CASCADE,
      date_id TEXT REFERENCES dates(id) ON DELETE CASCADE,
      action TEXT NOT NULL CHECK (action IN ('resolve','reopen','suspend','restore')),
      reason TEXT NOT NULL,
      alerts INTEGER,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS review_reports ON moderation_actions(report_id,seq);
    CREATE INDEX IF NOT EXISTS review_dates ON moderation_actions(date_id,seq);
    CREATE TABLE IF NOT EXISTS review_respondents (
      subject_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY(subject_id,user_id)
    ) STRICT;
  `);
}

// Project only the factual disagreements. Private notes, chemistry and subjective
// ratings must stay out of a review, even when the author is suspended.
const fields = ['attendance', 'punctuality', 'cancellation', 'notice'];
const discrepancy = (author, partner) => `(
  json_extract(${author}.body_json,'$.self.attendance') != 'prefer-not' AND
  (${fields.map(field => `json_extract(${author}.body_json,'$.self.${field}')
      IS NOT json_extract(${partner}.body_json,'$.other.${field}')`).join(' OR ')})
)`;

// Both the list and the detail/action endpoint use the same scoping rules.
// Sample administrators never see live cases, and reviewers cannot see their own.
const queue = `WITH sources(type,id,createdAt,firstId,secondId) AS (
  SELECT 'report',id,created_at,subject_id,reporter_id FROM safety_reports
  UNION ALL
  SELECT 'dispute',d.id,MAX(a.created_at,b.created_at),m.user_a,m.user_b
    FROM dates d JOIN matches m ON m.id=d.match_id
    JOIN feedback a ON a.date_id=d.id AND a.author_id=m.user_a
    JOIN feedback b ON b.date_id=d.id AND b.author_id=m.user_b
    WHERE d.agreed_at IS NOT NULL AND (${discrepancy('a','b')} OR ${discrepancy('b','a')})
  UNION ALL
  SELECT 'suspension',id,created_at,user_id,user_id FROM account_suspensions
), scoped AS (
  SELECT s.*,p.display_name AS firstName,q.display_name AS secondName,
    CASE WHEN type='suspension' THEN 'suspended'
         WHEN (SELECT action FROM moderation_actions
               WHERE ((s.type='report' AND report_id=s.id) OR (s.type='dispute' AND date_id=s.id))
                  AND action IN ('resolve','reopen') ORDER BY seq DESC LIMIT 1)='resolve' THEN 'resolved'
         ELSE 'open' END AS status
    FROM sources s JOIN profiles p ON p.user_id=s.firstId JOIN profiles q ON q.user_id=s.secondId
    WHERE $actor NOT IN (s.firstId,s.secondId)
      AND EXISTS(SELECT 1 FROM test_accounts WHERE user_id=s.firstId)=$testing
      AND EXISTS(SELECT 1 FROM test_accounts WHERE user_id=s.secondId)=$testing
)`;

// Only actual replies count. An earlier outgoing message alone is insufficient.
const replies=`SELECT DISTINCT r.sender_id AS id
    FROM messages r JOIN matches m ON r.match_id=m.id
    WHERE (m.user_a=$subject OR m.user_b=$subject) AND r.sender_id<>$subject
      AND EXISTS(SELECT 1 FROM messages sent WHERE sent.match_id=m.id AND sent.sender_id=$subject
        AND (sent.created_at,sent.rowid)<(r.created_at,r.rowid))`;

function underReview(db,id) {
  return db.prepare(`SELECT 1 FROM safety_reports r WHERE subject_id=? AND
    (SELECT action FROM moderation_actions WHERE report_id=r.id AND action IN ('resolve','reopen')
      ORDER BY seq DESC LIMIT 1) IS NOT 'resolve' LIMIT 1`).get(id);
}
function forgetRespondents(db,subjectId) {
  db.prepare('DELETE FROM review_respondents WHERE subject_id=?').run(subjectId);
}

// Called within account erasure, before deleting the messages. For an open
// report keep only the IDs needed to deliver a later safety warning.
export function preserveFraudRecipients(db,userId) {
  db.prepare('DELETE FROM review_respondents WHERE user_id=?').run(userId);
  if(underReview(db,userId)) {
    db.prepare(`INSERT OR IGNORE INTO review_respondents SELECT $subject,id FROM (${replies})`).run({$subject:userId});
  } else forgetRespondents(db,userId);
}

function alertRespondents(db, subjectId, now) {
  const recipients=db.prepare(`${replies} UNION SELECT user_id FROM review_respondents WHERE subject_id=$subject`)
    .all({$subject:subjectId});
  const label=db.prepare(`SELECT display_name FROM profiles JOIN users ON users.id=profiles.user_id
    WHERE user_id=? AND google_sub NOT LIKE 'erased:%'`).get(subjectId)?.display_name;
  const insert=db.prepare(`INSERT INTO account_alerts(id,user_id,kind,label,created_at)
    VALUES(?,?,'fraud',?,?)`);
  for(const {id} of recipients) insert.run(randomUUID(),id,label||subjectId,now);
  forgetRespondents(db,subjectId);
  return recipients.length;
}

function suspend(db, subjectId, reason, now) {
  db.prepare('INSERT INTO account_suspensions VALUES(?,?,?,?)').run(subjectId,randomUUID(),reason,now);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(subjectId);
  db.prepare('DELETE FROM pool_entries WHERE match_id IN (SELECT id FROM matches WHERE user_a=? OR user_b=?)')
    .run(subjectId,subjectId);
  db.prepare("UPDATE matches SET stage='closed' WHERE (user_a=? OR user_b=?) AND stage!='expired'")
    .run(subjectId,subjectId);
  const plans=db.prepare(`SELECT d.id,d.status,d.starts_at,m.user_a,m.user_b FROM dates d JOIN matches m ON m.id=d.match_id
    WHERE (m.user_a=? OR m.user_b=?) AND (d.status='proposed' OR (d.status='agreed' AND d.ends_at>?))`)
    .all(subjectId,subjectId,now);
  for (const plan of plans) {
    // A moderation cancellation must not attach fault or force feedback for
    // a meeting the service itself stopped. Never reveal the moderator's note.
    const confirmed=plan.status==='agreed';
    const kind=confirmed?'cancelled':'withdrawn';
    db.prepare('UPDATE dates SET status=?,cancelled_at=?,cancelled_by=NULL WHERE id=?')
      .run(confirmed?'voided':kind,now,plan.id);
    db.prepare("INSERT INTO date_events VALUES(?,?,NULL,?,'{}',?)").run(randomUUID(),plan.id,kind,now);
    const partner=subjectId===plan.user_a?plan.user_b:plan.user_a;
    db.prepare('INSERT OR IGNORE INTO notifications VALUES(?,?,?,?,?,NULL)').run(randomUUID(),partner,plan.id,kind,now);
    if(confirmed) db.prepare("INSERT INTO account_alerts(id,user_id,kind,label,created_at) VALUES(?,?,'cancelled',?,?)")
      .run(randomUUID(),partner,String(plan.starts_at),now);
  }
}

export function installModeration({app,config,store,dating,requireUser,requireCsrf,writeLimit,clientDir,localTesting}) {
  const {db}=store;
  const configured=new Set(Array.isArray(config.adminSubjects)?config.adminSubjects:[]);
  const suspended=db.prepare('SELECT 1 FROM account_suspensions WHERE user_id=?');
  const isSuspended=id=>Boolean(suspended.get(id));
  const identity=db.prepare('SELECT google_sub FROM users WHERE id=?');
  function isAdmin(id,req) {
    const sub=identity.get(id)?.google_sub;
    if(!sub || isSuspended(id)) return false;
    if(dating.isTest(id)) return sub==='local-test:alex' && !config.production && Boolean(localTesting(req));
    return !sub.startsWith('local-test:') && configured.has(sub);
  }
  function guard(req,res,next) {
    if(!isAdmin(req.session.userId,req)) return res.status(403).json({error:'Moderator access required.'});
    next();
  }
  const scope=req=>({$actor:req.session.userId,$testing:Number(dating.isTest(req.session.userId))});
  const counts=db.prepare(`${queue} SELECT status,COUNT(*) AS total FROM scoped GROUP BY status`);
  const list=db.prepare(`${queue} SELECT type,id,createdAt,firstName,secondName FROM scoped
    WHERE status=$status ORDER BY createdAt DESC,id LIMIT 25 OFFSET $offset`);
  const lookup=db.prepare(`${queue} SELECT * FROM scoped WHERE type=$type AND id=$id`);
  const history=db.prepare(`SELECT seq,subject_id AS subjectId,action,reason,alerts,created_at AS createdAt
    FROM moderation_actions WHERE report_id=? OR date_id=? ORDER BY seq DESC`);
  const report=db.prepare('SELECT reason,details FROM safety_reports WHERE id=?');
  const incident=db.prepare(`SELECT starts_at AS startsAt,cancelled_at AS cancelledAt FROM dates WHERE id=?`);
  const readFacts=db.prepare('SELECT body_json FROM feedback WHERE date_id=? AND author_id=?');

  function details(req) {
    const {type,id}=req.params;
    const row=lookup.get({...scope(req),$type:type,$id:id});
    if(!row) return null;
    const item={type,id,status:row.status,createdAt:row.createdAt};
    if(type==='suspension') {
      item.reason=db.prepare('SELECT reason FROM account_suspensions WHERE id=?').get(id).reason;
    } else if(type==='report') {
      Object.assign(item,report.get(id));
    } else {
      Object.assign(item,incident.get(id));
      const answers=[row.firstId,row.secondId].map(userId=>JSON.parse(readFacts.get(id,userId).body_json));
      item.conflicts=[];
      for(const [person,answer] of answers.entries()) {
        if(answer.self.attendance==='prefer-not') continue;
        const other=answers[1-person].other;
        for(const key of fields) {
          if(answer.self[key]!==other[key]) item.conflicts.push({person,key,self:answer.self[key],other:other[key]});
        }
      }
    }
    item.members=(type==='suspension'?['first']:['first','second']).map(key=>{
      const userId=row[key+'Id'];
      return {
        id:userId, name:row[key+'Name'], suspended:isSuspended(userId),
        canSuspend:row.status==='open' && (type==='dispute'||key==='first') && !isAdmin(userId,req) && !isSuspended(userId),
      };
    });
    item.history=history.all(type==='report'?id:null,type==='dispute'?id:null);
    item.revision=item.history[0]?.seq??0;
    return item;
  }

  app.get('/admin', (req,res,next)=>{res.set('Cache-Control','private, no-store');next();},
    requireUser,guard,(_req,res)=>res.sendFile(clientDir+'moderation.html'));
  app.get('/api/admin/cases',requireUser,guard,(req,res)=>{
    const {status='open',page='1'}=req.query;
    if(!['open','resolved','suspended'].includes(status)||typeof page!=='string'||!/^[1-9]\d{0,6}$/.test(page))
      return res.status(400).json({error:'Choose a valid queue and page.'});
    const params=scope(req);
    const totals={open:0,resolved:0,suspended:0};
    for(const row of counts.all(params)) totals[row.status]=row.total;
    const items=list.all({...params,$status:status,$offset:(Number(page)-1)*25});
    res.json({items,counts:totals,pages:Math.ceil(totals[status]/25),csrfToken:req.session.csrfToken,testing:Boolean(params.$testing)});
  });
  const path='/api/admin/cases/:type/:id';
  app.get(path,requireUser,guard,(req,res)=>{
    const item=details(req);
    if(!item) return res.status(404).json({error:'Case unavailable.'});
    res.json(item);
  });
  app.post(path,requireUser,guard,requireCsrf,writeLimit,(req,res)=>{
    const {action,reason,subjectId,revision,fraud=false}=req.body??{};
    if(typeof fraud!=='boolean'||(fraud&&action!=='suspend'))
      return res.status(400).json({error:'Fraud alerts require an explicit fraud suspension.'});
    if(!['resolve','reopen','suspend','restore'].includes(action) || typeof reason!=='string' ||
       !reason.trim() || reason.trim().length>1000)
      return res.status(400).json({error:'Choose an action and add a private reason of up to 1,000 characters.'});
    const item=details(req);
    if(!item) return res.status(404).json({error:'Case unavailable.'});
    const allowed={open:['resolve','suspend'],resolved:['reopen'],suspended:['restore']};
    if(item.revision!==revision||!allowed[item.status].includes(action))
      return res.status(409).json({error:'This case changed. Refresh and review it again.'});
    if(action==='suspend'&&!item.members.some(p=>p.id===subjectId && p.canSuspend))
      return res.status(403).json({error:'This person cannot be suspended from this case.'});
    const target=action==='restore'?item.members[0].id:action==='suspend'?subjectId:null;
    const time=dating.now();
    let alerts=null;
    db.exec('BEGIN IMMEDIATE');
    try {
      if(fraud) alerts=alertRespondents(db,target,time);
      if(action==='suspend') suspend(db,target,reason.trim(),time);
      if(action==='restore') {
        db.prepare('DELETE FROM account_suspensions WHERE id=?').run(item.id);
        db.prepare('DELETE FROM deletion_tickets WHERE user_id=?').run(target);
      }
      db.prepare(`INSERT INTO moderation_actions(actor_id,subject_id,report_id,date_id,action,reason,alerts,created_at)
        VALUES(?,?,?,?,?,?,?,?)`).run(req.session.userId,target,item.type==='report'?item.id:null,
          item.type==='dispute'?item.id:null,action,reason.trim(),alerts,time);
      if(action==='resolve' && item.type==='report' && !underReview(db,item.members[0].id))
        forgetRespondents(db,item.members[0].id);
      db.exec('COMMIT');
    } catch(error) {
      db.exec('ROLLBACK');
      throw error;
    }
    res.json({ok:true,alerts});
  });
  return {isAdmin,isSuspended};
}
