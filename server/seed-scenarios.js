import { randomUUID } from 'node:crypto';
import { weekOf } from './rounds.js';
import { validateFeedback } from './dating.js';

const HOUR=3600000, DAY=24*HOUR;
const levels=['Not interested','Open','Interested','Very interested'];
const groups={ratings:'Interest ratings',dates:'Dates and feedback locks',history:'Attendance and reputation',intent:'Demonstrated intent',onboarding:'Onboarding'};
const names=['Amara','Ben','Cleo','Dev','Elena','Finn','Grace','Hugo','Imani','Jules','Kai','Leah','Mateo','Nina','Omar','Priya'];
const intros = [
  ['I always leave the farmers market with a loaf of bread and a bunch of flowers.', 'Baking, markets, flowers'],
  ['I’m slowly walking every street in Queens with a film camera.', 'Film, photography, walks'],
  ['I’ve been playing jazz piano since I was eight. I still get nervous playing for friends.', 'Jazz, piano, cycling'],
  ['I keep a list of diners with good pie in the back of my sketchbook.', 'Drawing, diners, baking'],
  ['Sunday mornings are for pickup soccer and a very late breakfast.', 'Soccer, brunch, hiking'],
  ['I read the same three mystery novels every summer on the train to the beach.', 'Books, swimming, trains'],
  ['The best thing I’ve made this year is a tiny blue bowl with a very wobbly rim.', 'Pottery, ceramics, art'],
  ['I make elaborate playlists for very ordinary things, including a trip to the laundromat.', 'Music, vinyl, films'],
  ['I teach fifth grade and occasionally bring my students’ best jokes to open mic night.', 'Comedy, teaching, theater'],
  ['I can spot a kingfisher across a river, but I always lose my bike keys.', 'Birding, cycling, parks'],
  ['My balcony has just enough room for a tomato plant and two chairs.', 'Gardening, food, reading'],
  ['I’ve spent the last year learning to salsa dance. The turns still get me.', 'Dancing, salsa, music'],
  ['I host a tiny supper club on the last Friday of every month.', 'Dinner parties, travel, jazz'],
  ['I’ve been keeping a watercolor diary of the view from my window.', 'Painting, museums, history'],
  ['I volunteer at a rescue and know all the dogs in my building by name.', 'Dogs, volunteering, parks'],
  ['I’m trying to convince my friends to enter our neighborhood trivia league.', 'Trivia, games, comedy'],
  ['I took a bike repair class and now I fix flats for my whole block.', 'Bikes, coffee, camping'],
];
const invitations = [
  'What’s the last thing you learned for fun?',
  'Show me your favorite corner of the city.',
  'I’d love to trade book recommendations over coffee.',
  'An ideal first date ends with a long walk home.',
  'Let’s share a plate of something neither of us has tried.',
];
let sample = 0;
function account(key,name,group,scenario,index=0,extra={}) {
  const [story, interests] = intros[sample % intros.length];
  const invitation = invitations[Math.floor(sample++ / intros.length)];
  return {
    key, name, group:groups[group], scenario, age:24+index%22,
    gender:['Women','Men','Nonbinary'][index%3],
    pronouns:['she / her','he / him','they / them'][index%3],
    city:['Brooklyn, NY','Queens, NY','Manhattan, NY','Jersey City, NJ'][index%4],
    bio:story+' '+invitation, interests, photo:key==='profile-0'?'amara':key==='photo-0'?'ana':index%2?'theo':'maya',
    seeking:['Everyone','Women','Men','Everyone'][index%4],
    pace:['Within a week','After a few conversations','This weekend','Taking it slowly'][index%4],
    availability:['Weekends','Weekday evenings','Sunday afternoons','Flexible'][index%4],
    lookingFor:['A long-term relationship, with time for real dates.','A thoughtful connection and shared adventures.','Someone kind and curious who follows through.','Meeting new people and seeing what grows.'][index%4],
    ...extra
  };
}
const photoNames=['Ana','Brett','Cora','Dan','Eli','Farah','Gia','Hari','Indra','Joy','Ken','Liam','Mila','Noor','Oliver','Pia'];
export const SCENARIO_ACCOUNTS=[
  account('ratings','Riley','ratings','Anchor: all 16 profile ratings and all 16 photo ratings. Open Connections or Discover.'),
  ...['profile','photo'].flatMap((stage,s)=>Array.from({length:16},(_,i)=>account(`${stage}-${i}`,(s?photoNames:names)[i],'ratings',`${stage==='photo'?'Photo':'Profile'}: Riley = ${levels[Math.floor(i/4)]}; this person = ${levels[i%4]}.`,i))),
  account('profile-wait','Dakota','ratings','Riley is Interested; waiting for Dakota’s profile response.'),
  account('photo-wait-me','Emery','ratings','Mutual profile interest; Emery rated photos, Riley has not.'),
  account('photo-wait-them','Lennon','ratings','Mutual profile interest; Riley rated photos, Lennon has not.'),
  account('planner','Morgan','dates','Anchor: outgoing/incoming invitations, counter, decline, expired, agreed and in-progress dates.'),
  ...[
    ['outgoing','Avery','Invitation from Morgan; waiting for Avery.'],
    ['incoming','Blake','Invitation to Morgan; Morgan can accept, decline or counter.'],
    ['counter','Cameron','Countered Morgan’s invitation; awaiting Morgan.'],
    ['declined','Drew','Declined Morgan’s invitation; chat stays open.'],
    ['expired','Ellis','Unaccepted invitation expired; propose another date.'],
    ['agreed','Frankie','Upcoming agreed date with Morgan.'],
    ['in-progress','Harper','Date with Morgan is happening now; feedback is not due.'],
    ['cancelled','Indigo','Cancelled an agreed future date with Morgan; notice recorded.'],
    ['both-owe','Jamie','Date with Parker ended; both owe feedback and are blocked.'],
    ['waiting','Parker','Two elapsed dates: owes Jamie feedback; already submitted for Remy.'],
    ['one-owes','Remy','Owes Parker feedback; Parker’s chat waits for Remy.'],
    ['unrated','Sage','One-sided profile interest in Morgan; photos stay hidden.'],
  ].map(([key,name,scenario],i)=>account(key,name,'dates',scenario,i)),
  account('record','Quinn','history','Anchor: mixed history, late arrivals, cancellations, no-show, disputed report, private chemistry.'),
  ...[
    ['on-time','Rowan','Confirmed date with Quinn; both on time; mutual chemistry.'],
    ['late-short','Skyler','Confirmed date; Quinn admits arriving under 15 minutes late.'],
    ['late-medium','Tatum','Confirmed date; Quinn arrived 15–30 minutes late.'],
    ['late-long','Uma','Confirmed date; Quinn arrived over 30 minutes late; chemistry differs.'],
    ['no-show','Val','Quinn admitted a no-show without notice; Val reports it too.'],
    ['day-cancel','Wren','Quinn cancelled day-of; notice after start.'],
    ['early-cancel','Xander','Quinn cancelled before the day with advance notice.'],
    ['disputed','Yara','Disagreement: Quinn says met; Yara reports a no-show.'],
  ].map(([key,name,scenario],i)=>account(key,name,'history',scenario,i)),
  ...[
    ['active','Zara','Ready to meet: five conversations/invitations, five completed dates.'],
    ['chat-only','Noel','Mostly conversation: five matches/chats, five declined invitations, no dates.'],
    ['mixed','Oakley','Mixed pace: five matches/chats, only one agreed date.'],
    ...Array.from({length:5},(_,i)=>[`intent-partner-${i}`,['Paige','Reese','Sam','Teagan','Vera'][i],'Shared counterpart for the three intent histories.']),
  ].map(([key,name,scenario],i)=>account(key,name,'intent',scenario,i)),
  account('new','Winter','onboarding','New account: no completed profile and no photo.',0,{onboarding:'new'}),
  account('draft','Arden','onboarding','Draft profile with missing photo; onboarding remains incomplete.',1,{onboarding:'draft'}),
  account('photo-ready','Bellamy','onboarding','Private photo uploaded; profile still needs completion.',2,{onboarding:'photo-ready'}),
];

// Fixtures are inserted atomically once. Later restarts never reset dates, votes or edits.
export function seedScenarios(db,ids,now=Date.now()) {
  if(db.prepare("SELECT 1 FROM sample_seed WHERE key='scenarios-v1'").get())return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const event=(date,actor,kind,payload={},at=now-DAY)=>db.prepare('INSERT INTO date_events VALUES(?,?,?,?,?,?)').run(randomUUID(),date,actor,kind,JSON.stringify({...payload,seeded:true}),at);
    const connection=(left,right,profile=[2,2],photo=[2,2],chat=true)=>{
      const l=ids[left],r=ids[right],[a,b]=[l,r].sort(),id=randomUUID();
      const stage=profile.includes(0)?'closed':profile.includes(null)?'profile':photo.includes(0)?'closed':photo.includes(null)?'photos':left==='ratings'?'eligible':'matched';
      db.prepare('INSERT INTO matches VALUES(?,?,?,?,?,?)').run(id,a,b,stage,now-4*DAY,stage==='matched'?now-3*DAY:null);
      [l,r].forEach((u,i)=>db.prepare('INSERT INTO interests VALUES(?,?,?,?,?)').run(id,u,profile[i],stage==='profile'||profile.includes(0)?null:photo[i],now-3*DAY));
      if(left==='ratings' && stage!=='closed') {
        db.prepare('INSERT INTO pool_entries VALUES(?,?,1)').run(id,weekOf(now));
      }
      if(chat&&stage==='matched'){
        for(const [i,u] of [l,r].entries())db.prepare('INSERT INTO messages VALUES(?,?,?,?,?)').run(randomUUID(),id,u,i?'Yes, let’s find a time and a public place.':'Would you like to meet for coffee?',now-2*DAY+i*1000);
      }
      return {id,left:l,right:r};
    };
    const plan=(m,{status='proposed',start=now+3*DAY,end=start+HOUR,proposer=m.left,cancelledBy=null,cancelledAt=null,counter=false}={})=>{
      const id=randomUUID(),created=Math.min(start-2*DAY,now-DAY),agreed=['agreed','cancelled','completed'].includes(status)?created+HOUR:null;
      db.prepare(`INSERT INTO dates(id,match_id,proposer_id,starts_at,ends_at,time_zone,place,activity,status,created_at,agreed_at,cancelled_by,cancelled_at,feedback_requested_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`)
        .run(id,m.id,proposer,start,end,'America/New_York','Neighborhood public café','Coffee and a walk in the park',status,created,agreed,cancelledBy,cancelledAt);
      const recipient=proposer===m.left?m.right:m.left;
      event(id,counter?recipient:proposer,'proposed',{recipientId:counter?proposer:recipient,startsAt:start,endsAt:end},created);
      if(counter)event(id,proposer,'countered',{recipientId:recipient,startsAt:start,endsAt:end},created+HOUR/2);
      if(agreed!==null)event(id,recipient,'accepted',{},agreed);
      if(status==='declined')event(id,recipient,'declined',{},created+HOUR);
      if(cancelledBy)event(id,cancelledBy,'cancelled',{noticeAt:cancelledAt,dayOf:new Date(cancelledAt).toLocaleDateString('en-US',{timeZone:'America/New_York'})===new Date(start).toLocaleDateString('en-US',{timeZone:'America/New_York'})},cancelledAt);
      return {id,m,end};
    };
    const met=(punctuality='on-time')=>({attendance:'met',punctuality,cancellation:'',notice:''});
    const absent=(attendance,cancellation='',notice='none')=>({attendance,punctuality:'',cancellation,notice});
    const feedback=(d,user,self=met(),other=met(),extra={})=>{
      const body=validateFeedback({self,other,accurate:'Yes',ageAccurate:'Yes',photoAccurate:'Yes',respectful:'Yes',chemistry:'Open to it',notes:'Fictional test feedback; private to this account.',...extra});
      db.prepare('INSERT INTO feedback VALUES(?,?,?,?)').run(d.id,user,JSON.stringify(body),d.end+HOUR);
      event(d.id,user,'feedback_submitted',{},d.end+HOUR);
    };
    const complete=(d,self=met(),other=met(),extras=[{},{}])=>{
      feedback(d,d.m.left,self,other,extras[0]);feedback(d,d.m.right,other,self,extras[1]);
    };
    for(let i=0;i<16;i++){
      connection('ratings',`profile-${i}`,[Math.floor(i/4),i%4],[null,null],false);
      connection('ratings',`photo-${i}`,[1+i%3,1+(i+1)%3],[Math.floor(i/4),i%4],false);
    }
    connection('ratings','profile-wait',[2,null],[null,null],false);
    connection('ratings','photo-wait-me',[2,2],[null,3],false);
    connection('ratings','photo-wait-them',[2,2],[1,null],false);
    for(const kind of ['outgoing','incoming','counter','declined','expired','agreed','in-progress','cancelled']){
      const m=connection('planner',kind);
      const opts={proposer:['incoming','counter'].includes(kind)?m.right:m.left};
      // Invitations must be independently acceptable in Morgan’s test flow.
      if(kind==='incoming')opts.start=now+5*DAY;
      if(kind==='counter'){opts.counter=true;opts.start=now+6*DAY;}
      if(kind==='declined')opts.status='declined';
      if(kind==='expired'){opts.status='expired';opts.start=now-2*DAY;}
      if(kind==='agreed'){opts.status='agreed';opts.start=now+4*DAY;}
      if(kind==='in-progress'){opts.status='agreed';opts.start=now-HOUR;opts.end=now+HOUR;}
      if(kind==='cancelled'){opts.status='cancelled';opts.cancelledBy=m.right;opts.cancelledAt=now-HOUR;}
      plan(m,opts);
    }
    connection('unrated','planner',[3,null],[null,null],false);
    plan(connection('both-owe','waiting'),{status:'agreed',start:now-2*DAY});
    const one=plan(connection('waiting','one-owes'),{status:'agreed',start:now-DAY});
    feedback(one,one.m.left);
    // Leave feedback_requested_at unset: the real sweep creates both durable notifications.
    for(const [i,key] of ['on-time','late-short','late-medium','late-long','no-show','day-cancel','early-cancel','disputed'].entries()){
      const m=connection('record',key),start=now-(12+i)*DAY;
      const cancel=key==='day-cancel'||key==='early-cancel';
      const cancelledAt=key==='day-cancel'?start+15*60000:key==='early-cancel'?start-DAY:null;
      const d=plan(m,{status:'completed',start,cancelledBy:cancel?m.left:null,cancelledAt});
      if(i<4){complete(d,met(['on-time','under-15','15-30','over-30'][i]),met(i===2?'prefer-not':'on-time'),[{chemistry:['Yes','Open to it','No','Prefer not to answer'][i]},{chemistry:i===0?'Yes':'No',accurate:i===3?'No':'Yes',respectful:i===3?'No':'Yes'}]);}
      else if(key==='no-show')complete(d,absent('did-not-meet'),met());
      else if(cancel)complete(d,absent('cancelled',key==='day-cancel'?'day-of':'before-day',key==='day-cancel'?'after-start':'advance'),absent('prefer-not','',''));
      else {feedback(d,m.left);feedback(d,m.right,met(),absent('did-not-meet'),{accurate:'Prefer not to answer',respectful:'Prefer not to answer',chemistry:'Prefer not to answer'});}
    }
    for(const kind of ['active','chat-only','mixed'])for(let i=0;i<5;i++){
      const m=connection(kind,`intent-partner-${i}`),accepted=kind==='active'||(kind==='mixed'&&i===0);
      const d=plan(m,{status:accepted?'completed':'declined',start:now-(25+i)*DAY,proposer:m.right});
      if(accepted)complete(d);
    }
    // Additional unknown timing/notice reports exercise every feedback enum without altering the core mixed record.
    const unknown=plan(connection('early-cancel','day-cancel'),{status:'completed',start:now-30*DAY});
    complete(unknown,absent('cancelled','unknown','unknown'),absent('did-not-meet','','advance'),[{accurate:'Prefer not to answer',respectful:'Prefer not to answer'},{chemistry:'Prefer not to answer'}]);
    db.prepare("INSERT INTO sample_seed VALUES('scenarios-v1')").run();
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
}
