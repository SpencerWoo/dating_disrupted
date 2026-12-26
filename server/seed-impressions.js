import { readFileSync } from 'node:fs';
import { validateFeedback } from './dating.js';
import { seedAlbum } from './photos.js';

// Preserve the clean slate, conduct scenarios and intent benchmarks.
const existingHistory = new Set(['alex','casey','record','active','chat-only','mixed']);
const highlights = [
  ['Good listener','Intelligent','Warm'],
  ['Warm','Funny','Charming'],
  ['Intelligent','Curious','Good listener'],
  ['Funny','Thoughtful','Easy to talk to'],
  ['Charming','Intelligent','Warm'],
  ['Curious','Easy to talk to','Funny'],
  ['Thoughtful','Warm','Good listener'],
];
const skip = 'Prefer not to answer';
const onTime = {attendance:'met',punctuality:'on-time'};

// Rotate the fixture attributes independently so people in a pool have
// different histories. These observations never create matches or events.
function history(index) {
  const met = 6 + (index * 7 + 12) % 15;
  const late = [2,0,1,0,1,2,1,2,0][index % 9];
  const cancelled = [0,1,2,0,1][index % 5];
  const glad = met - Math.min(index % 4, Math.floor(met / 4));
  const traits = highlights[(index + Math.floor(index/7)) % highlights.length];
  return Array.from({length:met + cancelled}, (_,i) => {
    const attended = i < met;
    const mine = attended
      ? (i < late ? {attendance:'met',punctuality:'under-15'} : onTime)
      : {attendance:'cancelled',cancellation:i === met ? 'before-day' : 'day-of',notice:'advance'};
    const theirs = attended ? onTime : {attendance:'prefer-not'};
    const answer = attended ? 'Yes' : skip;
    const survey = {accurate:answer,ageAccurate:answer,photoAccurate:answer,respectful:answer,chemistry:skip};
    return {
      partnerId:'sample:' + (i+1),
      mine:validateFeedback({...survey,self:mine,other:theirs}),
      theirs:validateFeedback({
        ...survey,self:theirs,other:mine,
        accurate:i === 0 && index % 4 === 0 ? 'No' : answer,
        photoAccurate:i === 1 && index % 3 === 2 ? 'No' : answer,
        enjoyment:i < glad ? 'Yes' : 'No',
        traits:i < glad ? traits.slice(0,i < 3 ? 3 : 1 + i % 3) : [],
      }),
    };
  });
}

export function seedImpressions(db,accounts,ids) {
  if (db.prepare("SELECT 1 FROM sample_seed WHERE key='impressions-v1'").get()) return;
  const photos = ['park','bike','skyline','pasta'].map(name => ({
    mime:'image/jpeg', bytes:readFileSync(new URL(`./sample-photos/${name}.jpg`,import.meta.url)),
  }));
  const primary = db.prepare('SELECT bytes FROM profile_photos WHERE user_id=?');
  const insert = db.prepare('INSERT OR IGNORE INTO sample_impressions(user_id,reports_json) VALUES(?,?)');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [index,account] of accounts.entries()) {
      if (account.onboarding) continue;
      const id = ids[account.key];
      if (!existingHistory.has(account.key)) insert.run(id,JSON.stringify(history(index)));
      const photo = primary.get(id);
      if (!photo || !readFileSync(new URL(`./sample-photos/${account.photo}.jpg`,import.meta.url)).equals(photo.bytes)) continue;
      const count = [2,4,1,3][index % 4];
      seedAlbum(db,id,Array.from({length:count}, (_,i) => photos[(index+i) % photos.length]));
    }
    db.prepare("INSERT INTO sample_seed VALUES ('impressions-v1')").run();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
