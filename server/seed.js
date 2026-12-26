import { readFileSync } from 'node:fs';
import { createRatings } from './ratings.js';
import { randomUUID } from 'node:crypto';
import { SCENARIO_ACCOUNTS, seedScenarios } from './seed-scenarios.js';
import { seedImpressions } from './seed-impressions.js';

export const SAMPLE_ACCOUNTS = [
  {key:'alex',name:'Alex',age:30,gender:'Nonbinary',pronouns:'they / them',city:'Brooklyn, NY',bio:'Happiest around a dinner table with friends, or getting happily lost in a new neighborhood.',interests:'Bookshops, cooking, long walks',photo:'theo'},
  {key:'maya',name:'Maya',age:29,gender:'Women',pronouns:'she / her',city:'Brooklyn, NY',bio:'Architect by day, ambitious home cook by night. Usually cooking for more friends than my apartment can fit.',interests:'Architecture, fresh pasta, long walks',photo:'maya'},
  {key:'theo',name:'Theo',age:31,gender:'Men',pronouns:'he / him',city:'Manhattan, NY',bio:'I edit stories for a living and collect good ones by getting out of the house. Currently keeping three houseplants alive.',interests:'Reading, live music, good coffee',photo:'theo'},
  {key:'sofia',name:'Sofia',age:28,gender:'Women',pronouns:'she / her',city:'Brooklyn, NY',bio:'My perfect weekend starts with a run and ends with friends around a table. Always learning a new recipe.',interests:'Running, cooking, museums',photo:'maya'},
  {key:'jordan',name:'Jordan',age:32,gender:'Nonbinary',pronouns:'they / them',city:'Queens, NY',bio:'Curious about everything. I love a good question, a neighborhood café, and an excuse to see a new part of the city.',interests:'Photography, cycling, film',photo:'theo'},
  {key:'casey',name:'Casey',age:30,gender:'Men',pronouns:'he / him',city:'Brooklyn, NY',bio:'Music, good food, and people who say what they mean. Looking for something that starts with showing up.',interests:'Music, food, travel',photo:'theo'},
];
const report = (punctuality='on-time') => ({attendance:'met',punctuality,cancellation:'',notice:''});

export function seedTestAccounts(store, dating) {
  const fresh=dating && !store.db.prepare("SELECT 1 FROM users WHERE google_sub='local-test:jordan'").get();
  const db=store.db, ids={};
  const presets=[
    {slots:['wed-19','thu-19','sat-10','sat-15','sun-14'],dateTypes:{coffee:3,dinner:3,museum:2},
      eventRatings:{'wed-19-dinner':2,'thu-19-dinner':3,'sat-10-coffee':3,'sat-15-coffee':2,'sun-14-museum':2}},
    {slots:['thu-19','sat-10'],dateTypes:{coffee:3,dinner:3,brunch:2}},
    {slots:['wed-19','thu-19','sun-14'],dateTypes:{dinner:2,museum:3,dessert:1}},
    {slots:['wed-10','sat-10','sat-15','sun-10','sun-13','sun-14'],dateTypes:{coffee:2,walk:2,museum:2}},
    {slots:['thu-19','sat-10'],dateTypes:{dinner:2,coffee:2,dessert:3}},
    {slots:['mon-19','fri-19','sun-14'],dateTypes:{dessert:3,museum:2,dinner:1,drinks:3}},
    {slots:['wed-19','thu-19'],dateTypes:{dessert:3,dinner:1}}
  ];
  const accounts=[...SAMPLE_ACCOUNTS,...SCENARIO_ACCOUNTS];
  for(const [index,a] of accounts.entries()){
    const sub='local-test:'+a.key;
    let user=db.prepare('SELECT id FROM users WHERE google_sub=?').get(sub);
    if(!user){
      user=store.upsertGoogleUser({sub,email:a.key+'@example.test',given_name:a.name});
      store.saveProfile(user.id,{displayName:a.name,city:a.city,bio:a.bio,interests:a.interests,lookingFor:a.lookingFor||'A thoughtful relationship, starting with a good conversation and a real date.'});
      db.prepare('UPDATE profiles SET details_json=? WHERE user_id=?').run(JSON.stringify({age:a.age,gender:a.gender,seeking:a.seeking||'Everyone',pronouns:a.pronouns,pace:a.pace||'Within a week',availability:a.availability||'Weekends',completed:!a.onboarding}),user.id);
      if(!['new','draft'].includes(a.onboarding))db.prepare('INSERT INTO profile_photos VALUES(?,?,?)').run(user.id,'image/jpeg',readFileSync(new URL(`./sample-photos/${a.photo}.jpg`,import.meta.url)));
      if(a.onboarding==='new')db.prepare("UPDATE profiles SET city='',bio='',interests='',looking_for='',details_json='{}' WHERE user_id=?").run(user.id);
    }
    const details=JSON.parse(db.prepare('SELECT details_json FROM profiles WHERE user_id=?').get(user.id).details_json);
    if(details.completed && !details.slots) {
      // Riley's open sample decisions share Wednesday. Jordan's examples use Thursday and Saturday.
      const matrix=a.group==='Interest ratings' && !['ratings','profile-0','photo-0'].includes(a.key);
      const choices=matrix?{seeking:'Everyone',slots:['wed-19'],dateTypes:{dinner:3,dessert:2}}:presets[index%presets.length];
      db.prepare('UPDATE profiles SET details_json=? WHERE user_id=?').run(
        JSON.stringify({...details,...choices}),user.id);
    }
    ids[a.key]=user.id;db.prepare('INSERT OR IGNORE INTO test_accounts VALUES(?)').run(user.id);
  }
  db.exec('CREATE TABLE IF NOT EXISTS sample_seed(key TEXT PRIMARY KEY) STRICT;');
  if(!db.prepare("SELECT 1 FROM sample_seed WHERE key='history-v1'").get()){
    db.exec('BEGIN IMMEDIATE');
    try{
      // Real stored records, not invented counters. Alex starts with a clean slate.
      for(let i=0;i<8;i++){
        const [a,b]=[ids.maya, i%2?ids.theo:ids.sofia].sort();
        let m=db.prepare('SELECT * FROM matches WHERE user_a=? AND user_b=?').get(a,b);
        const t=Date.now()-(10+i)*86400000;
        if(!m){const id=randomUUID();db.prepare("INSERT INTO matches VALUES(?,?,?,'matched',?,?)").run(id,a,b,t-86400000,t-86400000);m={id};
          for(const u of[a,b])db.prepare('INSERT INTO interests VALUES(?,?,2,2,?)').run(id,u,t-86400000);
          for(const u of[a,b])db.prepare('INSERT INTO messages VALUES(?,?,?,?,?)').run(randomUUID(),id,u,'That little courtyard looks perfect. Let’s meet there.',t-3600000);
        }
        const id=randomUUID();
        db.prepare("INSERT INTO dates(id,match_id,proposer_id,starts_at,ends_at,time_zone,place,activity,status,created_at,agreed_at,feedback_requested_at) VALUES(?,?,?,?,?,?,?,?,'completed',?,?,?)")
          .run(id,m.id,a,t,t+3600000,'America/New_York','Neighborhood café','Historical sample coffee date',t-7200000,t-3600000,t+3600000);
        const lateUser=i===0?ids.maya:null;
        for(const u of[a,b]){
          const partner=u===a?b:a;
          const body={self:report(u===lateUser?'under-15':'on-time'),other:report(partner===lateUser?'under-15':'on-time'),accurate:'Yes',ageAccurate:'Yes',photoAccurate:i===3?'No':'Yes',respectful:'Yes',chemistry:'No',notes:'Seeded test history.'};
          db.prepare('INSERT INTO feedback VALUES(?,?,?,?)').run(id,u,JSON.stringify(body),t+7200000);
        }
        for(const [kind,actor,payload] of [['proposed',a,{recipientId:b}],['accepted',b,{}],['feedback_submitted',a,{}],['feedback_submitted',b,{}]])
          db.prepare('INSERT INTO date_events VALUES(?,?,?,?,?,?)').run(randomUUID(),id,actor,kind,JSON.stringify({...payload,seeded:true}),t);
      }
      db.prepare("INSERT INTO sample_seed VALUES('history-v1')").run();db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
  }
  if(!db.prepare("SELECT 1 FROM sample_seed WHERE key='conduct-v1'").get()){
    db.exec('BEGIN IMMEDIATE');
    try{
      for(const [partner,outcome] of [[ids.jordan,'no-show'],[ids.theo,'cancellation']]){
        const [a,b]=[ids.casey,partner].sort(),t=Date.now()-3*86400000;
        const mid=randomUUID(),did=randomUUID();
        db.prepare("INSERT INTO matches VALUES(?,?,?,'matched',?,?)").run(mid,a,b,t-86400000,t-86400000);
        for(const u of[a,b])db.prepare('INSERT INTO interests VALUES(?,?,2,2,?)').run(mid,u,t-86400000);
        db.prepare("INSERT INTO dates(id,match_id,proposer_id,starts_at,ends_at,time_zone,place,activity,status,created_at,agreed_at,feedback_requested_at) VALUES(?,?,?,?,?,?,?,?,'completed',?,?,?)")
          .run(did,mid,partner,t,t+3600000,'America/New_York','Public café','Historical sample follow-through',t-7200000,t-3600000,t+3600000);
        const caseyReport=outcome==='no-show'?{attendance:'did-not-meet',punctuality:'',cancellation:'',notice:'none'}:{attendance:'cancelled',punctuality:'',cancellation:'day-of',notice:'advance'};
        const partnerReport=outcome==='no-show'?report():{attendance:'prefer-not',punctuality:'',cancellation:'',notice:''};
        for(const u of[a,b]){
          const body={self:u===ids.casey?caseyReport:partnerReport,other:u===ids.casey?partnerReport:caseyReport,accurate:'Prefer not to answer',respectful:'Prefer not to answer',chemistry:'Prefer not to answer',notes:'Seeded conduct test history.'};
          db.prepare('INSERT INTO feedback VALUES(?,?,?,?)').run(did,u,JSON.stringify(body),t+7200000);
        }
        for(const [kind,actor,payload] of [['proposed',partner,{recipientId:ids.casey}],['accepted',ids.casey,{}],['feedback_submitted',a,{}],['feedback_submitted',b,{}]])
          db.prepare('INSERT INTO date_events VALUES(?,?,?,?,?,?)').run(randomUUID(),did,actor,kind,JSON.stringify({...payload,seeded:true}),t);
      }
      db.prepare("INSERT INTO sample_seed VALUES('conduct-v1')").run();db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
  }
  seedScenarios(db,ids);
  createRatings(db);
  if(dating) seedImpressions(db,accounts,ids);
  // Fresh previews can exercise ranking without four account switches per pair.
  // Use the real votes so the cutoffs, shared options and photo rules still apply.
  if(fresh) {
    for(const id of [ids.ratings,ids['profile-0'],ids['photo-0']]) {
      for(const stage of ['profile','photo']) {
        dating.vote(ids.jordan,id,stage,2);
        dating.vote(id,ids.jordan,stage,2);
      }
    }
  }
  return accounts.map(a=>({id:ids[a.key],name:a.name,email:a.key+'@example.test'}));
}

export function describeTestAccount(account) {
  const key=account.google_sub.replace('local-test:','');
  const sample=SCENARIO_ACCOUNTS.find(a=>a.key===key);
  return {id:account.id,name:account.name,email:account.email,group:sample?.group||'Original accounts',scenario:sample?.scenario||({alex:'Start here. Open Maya’s profile and choose Interested.',maya:'Respond to Alex in Connections, then rate their photo.',jordan:'Ready to rank. Three mutual choices on Thursday and one on Saturday.',casey:'Reported no-show and day-of cancellation.'}[key]||'Original sample profile and history.')};
}
