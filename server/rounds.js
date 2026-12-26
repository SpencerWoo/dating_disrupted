// Recurring availability is expressed in the launch market's civil time.
// Advance calendar days before resolving the UTC offset (including DST weeks).
import { randomUUID } from 'node:crypto';

export const zone = 'America/New_York';
const day = 86400000, hour = 3600000;
const clock = new Intl.DateTimeFormat('en-US', {
  timeZone:zone, year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'
});
export function civil(ms) {
  const parts = Object.fromEntries(clock.formatToParts(ms).map(x=>[x.type,Number(x.value)]));
  return Date.UTC(parts.year,parts.month-1,parts.day,parts.hour);
}
function instant(wall) {
  const estimate=wall+5*hour;
  return estimate + wall-civil(estimate);
}
const weekdays = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const times = {10:'10 AM',13:'1 PM',14:'2 PM',15:'3 PM',19:'7:30 PM'};
const schedule = new Map();
export const slots = weekdays.flatMap((dayName,dayIndex) => {
  const hours = dayName==='Sat' ? [10,14,15,19] : dayName==='Sun' ? [10,13,14,19] : [10,14,19];
  return hours.map(h=>{
    const id=dayName.toLowerCase()+'-'+h;
    schedule.set(id,{offset:dayIndex*day+h*hour,minutes:h===19?30:0});
    return {id,label:dayName+' '+times[h]};
  });
});

export function weekOf(ms) {
  const today = civil(ms);
  const monday = Math.floor(today/day)*day - ((new Date(today).getUTCDay()+6)%7)*day;
  // Thursday at 6 pm assigns the following Monday through Sunday.
  return monday + (today>=monday+3*day+18*hour?14:7)*day;
}
export function roundFor(week) {
  return { week, cutoff:instant(week-4*day+18*hour), start:instant(week), end:instant(week+7*day) };
}
export function startOf(week,slot) {
  const spec=schedule.get(slot);
  if(!spec) throw new Error('Unknown time slot');
  return instant(week+spec.offset)+spec.minutes*60000;
}

// When slots compete, reserve the least flexible pairs first within each
// preference tier. Move a flexible assignment to another mutually rated
// slot if that frees a place for a second pair.
export function arrange(pairs, existing) {
  const busy=(who,opt)=>existing.some(d=>(who===d.user_a||who===d.user_b)
    && opt.startsAt<d.ends_at && opt.endsAt>d.starts_at);
  const plans=[];
  const participants = p=>[p.user_a,p.user_b];
  const overlap=(p,q)=>participants(p).some(id=>participants(q).includes(id));
  const available=(p,option,ignore)=>!plans.some(plan=>plan!==ignore && overlap(p,plan.pair)
    && plan.option.startsAt===option.startsAt);
  const candidates=pairs.map(p=>({...p,options:p.options.filter(o=>!participants(p).some(w=>busy(w,o)))}))
    .filter(p=>p.options.length)
    .sort((a,b)=>b.options[0].score-a.options[0].score || a.options.length-b.options.length ||
      b.interest-a.interest || a.eloGap-b.eloGap || a.id.localeCompare(b.id));
  for(const p of candidates) {
    let choice=p.options.find(o=>available(p,o));
    if(!choice) {
      for(const o of p.options) {
        const conflicts=plans.filter(x=>overlap(p,x.pair)&&x.option.startsAt===o.startsAt);
        if(conflicts.length!==1) continue;
        const other=conflicts[0];
        const replacement=other.pair.options.find(x=>x.startsAt!==o.startsAt && x.score+o.score>=other.option.score && available(other.pair,x,other));
        if(replacement) {other.option=replacement;choice=o;break;}
      }
    }
    if(choice) plans.push({pair:p,option:choice});
  }
  return plans;
}

export function createRounds(db,settlePasses) {
  db.exec(`CREATE TABLE IF NOT EXISTS pool_entries(
    match_id TEXT PRIMARY KEY REFERENCES matches(id), week INTEGER NOT NULL, testing INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS pool_due ON pool_entries(week,testing);
  CREATE TABLE IF NOT EXISTS pool_draws(
    week INTEGER NOT NULL, testing INTEGER NOT NULL, drawn_at INTEGER NOT NULL,
    PRIMARY KEY(week,testing)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS assignments(
    date_id TEXT PRIMARY KEY REFERENCES dates(id), week INTEGER NOT NULL,
    type TEXT NOT NULL, slot TEXT NOT NULL
  ) STRICT;`);
  db.exec(`CREATE TABLE IF NOT EXISTS pool_ranks(
    user_id TEXT NOT NULL REFERENCES users(id), week INTEGER NOT NULL, slot TEXT NOT NULL,
    ids TEXT NOT NULL, PRIMARY KEY(user_id,week,slot)
  ) STRICT;`);
  const rankRows=db.prepare('SELECT slot,ids FROM pool_ranks WHERE user_id=? AND week=?');
  const ranks=(id,week)=>Object.fromEntries(rankRows.all(id,week).map(row=>[row.slot,JSON.parse(row.ids)]));
  function saveRanks(user,week,slot,ids) {
    db.prepare('INSERT OR REPLACE INTO pool_ranks VALUES(?,?,?,?)').run(user,week,slot,JSON.stringify(ids));
  }
  const drawn=db.prepare('SELECT 1 FROM pool_draws WHERE week=? AND testing=?');
  const latest=db.prepare('SELECT MAX(week) AS week FROM pool_draws WHERE testing=1');
  const current=(now,testing)=>roundFor(testing ?
    Math.max(weekOf(now), (latest.get().week||0)+7*day) : weekOf(now));
  function enroll(id,week,testing) {
    db.prepare('INSERT OR REPLACE INTO pool_entries VALUES(?,?,?)').run(id,week,Number(testing));
  }
  // Caller holds an IMMEDIATE transaction. No draw can commit partially.
  function draw(week,testing,now,evaluate) {
    if(drawn.get(week,testing)) return [];
    const rows=db.prepare(`SELECT m.* FROM pool_entries p JOIN matches m ON m.id=p.match_id
      WHERE p.week=? AND p.testing=?`).all(week,testing);
    const pairs=[];
    for(const row of rows) {
      if(row.stage!=='eligible') continue;
      const match=evaluate(row,week);
      if(!match) continue;
      const interest=db.prepare(`SELECT SUM(profile_interest+photo_interest) AS score
        FROM interests WHERE match_id=? AND profile_interest>0 AND photo_interest>0 HAVING COUNT(*)=2`).get(row.id);
      const orders=[ranks(row.user_a,week),ranks(row.user_b,week)];
      for(const o of match.options) {
        const points=orders.map(order=>{
          const i=order[o.slot]?.indexOf(row.id)??-1;
          return i<0?0:3-i;
        });
        // Mutual shortlist, then combined rank, then shared activity strength.
        o.score+=(points.every(Boolean)?100:0)+(points[0]+points[1])*10;
      }
      match.options.sort((a,b)=>b.score-a.score || a.startsAt-b.startsAt);
      if(interest) pairs.push({...row,...match,interest:interest.score});
    }
    const {start,end}=roundFor(week);
    const existing=db.prepare(`SELECT user_a,user_b,starts_at,ends_at FROM dates JOIN matches
      ON matches.id=dates.match_id WHERE status='agreed' AND starts_at<? AND ends_at>?`).all(end,start);
    const plans=arrange(pairs,existing);
    for(const {pair,option:o} of plans) {
      const id=randomUUID();
      db.prepare("UPDATE matches SET stage='matched',matched_at=? WHERE id=?").run(now,pair.id);
      // The legacy schema requires a participant here. Assigned dates have
      // no human proposer, which the API represents with a null proposerId.
      db.prepare(`INSERT INTO dates(id,match_id,proposer_id,starts_at,ends_at,time_zone,place,activity,
        status,created_at,agreed_at) VALUES(?,?,?,?,?,?,?,?,'agreed',?,?)`)
        .run(id,pair.id,pair.user_a,o.startsAt,o.endsAt,zone,o.place,o.label,now,now);
      db.prepare('INSERT INTO assignments VALUES(?,?,?,?)').run(id,week,o.type,o.slot);
      db.prepare("INSERT INTO date_events VALUES(?,?,NULL,'assigned',?,?)").run(randomUUID(),id,JSON.stringify({week}),now);
      for(const who of [pair.user_a,pair.user_b]) {
        db.prepare("INSERT INTO notifications VALUES(?,?,?,'assigned',?,NULL)").run(randomUUID(),who,id,now);
      }
    }
    // Positive choices never roll over into an unintended future date.
    for(const row of rows) {
      if(row.stage==='closed') settlePasses?.(row.id);
      db.prepare("UPDATE matches SET stage='expired' WHERE id=? AND stage IN ('profile','photos','eligible')").run(row.id);
    }
    db.prepare('DELETE FROM pool_entries WHERE week=? AND testing=?').run(week,testing);
    db.prepare('INSERT INTO pool_draws VALUES(?,?,?)').run(week,testing,now);
    return plans;
  }
  function sweep(now,evaluate) {
    for(const {week,testing} of db.prepare('SELECT DISTINCT week,testing FROM pool_entries WHERE week<? ORDER BY week').all(weekOf(now))) {
      draw(week,testing,now,evaluate);
    }
  }
  return {current, enroll, draw, sweep, ranks, saveRanks};
}
