// Use unrounded Elo internally. An expectation of 0.5 and K=24 means a
// decisive first result moves a score by 12 points in either direction.
const BASE = 1500;
const K = 24;
function update(rating, opponent, result) {
  const expected = 1 / (1 + 10 ** ((opponent - rating) / 400));
  return rating + K * (result - expected);
}

// Compare the two accounts of ONE person's conduct. Unknown, declined,
// conflicting, or early cancellations carry no evidence either way.
function reliability(self, observed) {
  if (!self || !observed || self.attendance !== observed.attendance) return null;
  switch (self.attendance) {
    case 'met':
      if (self.punctuality !== observed.punctuality) return null;
      switch (self.punctuality) {
        case 'on-time': return 1;
        case 'under-15': return 0.375;
        case '15-30': return 0.25;
        case 'over-30': return 0.125;
        default: return null;
      }
    case 'cancelled':
      return self.cancellation === 'day-of' && observed.cancellation === 'day-of' ? 0.125 : null;
    case 'did-not-meet':
      return self.notice === 'none' && observed.notice === 'none' ? 0 : null;
    default: return null;
  }
}

// A savepoint composes with the transaction that writes the original vote
// or report. It also makes a standalone startup backfill atomic.
function atomic(db, fn) {
  db.exec('SAVEPOINT apply_rating');
  try {
    fn();
    db.exec('RELEASE apply_rating');
  } catch (error) {
    db.exec('ROLLBACK TO apply_rating; RELEASE apply_rating');
    throw error;
  }
}

export function createRatings(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rating_totals (
      user_id TEXT PRIMARY KEY REFERENCES users(id),
      profile REAL NOT NULL DEFAULT 1500, reliability REAL NOT NULL DEFAULT 1500,
      age_yes INTEGER NOT NULL DEFAULT 0, age_total INTEGER NOT NULL DEFAULT 0,
      photo_yes INTEGER NOT NULL DEFAULT 0, photo_total INTEGER NOT NULL DEFAULT 0,
      profile_yes INTEGER NOT NULL DEFAULT 0, profile_total INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS rated_profiles (
      match_id TEXT NOT NULL REFERENCES matches(id), voter_id TEXT NOT NULL REFERENCES users(id),
      PRIMARY KEY(match_id,voter_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS rated_dates (
      date_id TEXT PRIMARY KEY REFERENCES dates(id)
    ) STRICT;
  `);
  const totals = db.prepare('SELECT * FROM rating_totals WHERE user_id=?');
  const ensure = db.prepare('INSERT INTO rating_totals(user_id) VALUES(?) ON CONFLICT DO NOTHING');
  const claimVote = db.prepare(`INSERT INTO rated_profiles VALUES(?,?)
    ON CONFLICT DO NOTHING RETURNING match_id`);
  const claimDate = db.prepare(`INSERT INTO rated_dates VALUES(?)
    ON CONFLICT DO NOTHING RETURNING date_id`);
  const members = db.prepare('SELECT user_a,user_b FROM matches WHERE id=?');
  const pairedReports = db.prepare(`SELECT m.user_a,m.user_b,a.body_json AS a,b.body_json AS b
    FROM dates d JOIN matches m ON m.id=d.match_id
    JOIN feedback a ON a.date_id=d.id AND a.author_id=m.user_a
    JOIN feedback b ON b.date_id=d.id AND b.author_id=m.user_b
    WHERE d.id=? AND d.agreed_at IS NOT NULL`);
  const setProfile = db.prepare('UPDATE rating_totals SET profile=? WHERE user_id=?');
  const recordDate = db.prepare(`UPDATE rating_totals SET reliability=?,
    age_yes=age_yes+?, age_total=age_total+?, photo_yes=photo_yes+?, photo_total=photo_total+?,
    profile_yes=profile_yes+?, profile_total=profile_total+? WHERE user_id=?`);

  function profileVote(matchId, voterId, subjectId, value) {
    if (!Number.isInteger(value) || value < 0 || value > 3) throw new RangeError('Invalid profile rating.');
    atomic(db, () => {
      const pair = members.get(matchId);
      if (!pair || voterId === subjectId ||
          ![pair.user_a,pair.user_b].every(id => id === voterId || id === subjectId)) {
        throw new Error('Invalid rating participants.');
      }
      if (!claimVote.get(matchId,voterId)) return;
      ensure.run(subjectId);
      const rater = totals.get(voterId)?.profile ?? BASE;
      // A private 0–3 vote is a fractional result against the rater.
      // Only the person evaluated changes score. Photo votes never enter.
      setProfile.run(update(totals.get(subjectId).profile, rater, value / 3), subjectId);
    });
  }

  function feedback(dateId) {
    atomic(db, () => {
      const pair = pairedReports.get(dateId);
      if (!pair || !claimDate.get(dateId)) return;
      const a = JSON.parse(pair.a), b = JSON.parse(pair.b);
      const met = [a.self,a.other,b.self,b.other].every(r => r?.attendance === 'met');
      const counts = answer => [
        Number(met && answer === 'Yes'),
        Number(met && (answer === 'Yes' || answer === 'No'))
      ];
      for (const [id,mine,theirs] of [[pair.user_a,a,b],[pair.user_b,b,a]]) {
        ensure.run(id);
        const previous = totals.get(id).reliability;
        const result = reliability(mine.self,theirs.other);
        // Both people can be reliable on one date. A constant standard avoids
        // taking points from a partner when someone else arrives on time.
        const next = result === null ? previous : update(previous, BASE, result);
        recordDate.run(next, ...counts(theirs.ageAccurate), ...counts(theirs.photoAccurate),
          ...counts(theirs.accurate), id);
      }
    });
  }

  // A live drop in the owner's rating could reveal an otherwise private pass.
  // Settle zero votes with the round, including across process restarts.
  function settlePasses(matchId) {
    const m=members.get(matchId);
    for(const {user_id} of db.prepare('SELECT user_id FROM interests WHERE match_id=? AND profile_interest=0').all(matchId))
      profileVote(matchId,user_id,user_id===m.user_a?m.user_b:m.user_a,0);
  }
  // Import only missing events (including fixtures added after initial setup).
  // Legacy interests have a single timestamp shared with any later photo vote.
  // Break ties by insertion order; never use the photo score itself.
  atomic(db, () => {
    const votes = db.prepare(`SELECT i.match_id,i.user_id,i.profile_interest,
        CASE WHEN i.user_id=m.user_a THEN m.user_b ELSE m.user_a END AS subject_id
      FROM interests i JOIN matches m ON m.id=i.match_id
      LEFT JOIN rated_profiles r ON r.match_id=i.match_id AND r.voter_id=i.user_id
      WHERE i.profile_interest IS NOT NULL AND r.match_id IS NULL
      ORDER BY i.updated_at,i.rowid`).all();
    const pending=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pool_entries'").get() &&
      db.prepare('SELECT 1 FROM pool_entries WHERE match_id=?');
    for (const v of votes) {
      if(v.profile_interest===0 && pending?.get(v.match_id)) continue;
      profileVote(v.match_id,v.user_id,v.subject_id,v.profile_interest);
    }
    const dates = db.prepare(`SELECT f.date_id FROM feedback f
      LEFT JOIN rated_dates r ON r.date_id=f.date_id WHERE r.date_id IS NULL
      GROUP BY f.date_id HAVING COUNT(*)=2 ORDER BY MAX(f.created_at),MAX(f.rowid)`).all();
    for (const date of dates) feedback(date.date_id);
  });

  return {
    profileVote, feedback, settlePasses,
    scores(userId) {
      const row = totals.get(userId);
      return {profileElo:Math.round(row?.profile ?? BASE), reliabilityElo:Math.round(row?.reliability ?? BASE)};
    },
    accuracy(userId) {
      const row = totals.get(userId);
      const counts = key => ({yes:row?.[key+'_yes'] ?? 0, total:row?.[key+'_total'] ?? 0});
      return {age:counts('age'), photo:counts('photo'), profile:counts('profile')};
    }
  };
}
