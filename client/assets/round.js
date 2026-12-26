import { eventArt } from './event-art.js';
const eastern = {timeZone:'America/New_York'};
const day=new Intl.DateTimeFormat('en-US',{...eastern,month:'short',day:'numeric'});
const time=new Intl.DateTimeFormat('en-US',{...eastern,weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
export const deadline = state=>time.format(state.round.cutoff)+' ET';
export const weekLabel = state=>day.format(state.round.start)+' – '+day.format(state.round.end-1);
export const assigned = state=>state.matches.flatMap(m=>m.dates).filter(d=>d.assigned && d.status==='agreed' && !d.due).sort((a,b)=>a.startsAt-b.startsAt);

export function roundNotice(state,e,link,button,draw=false) {
  const upcoming=assigned(state);
  const mutual=state.matches.filter(m=>m.stage==='eligible').length;
  const date=upcoming[0];
  return (date ? link('dates',`<strong>${upcoming.length===1?'You have a date!':upcoming.length+' upcoming dates'}</strong>
    <span>${e(date.activity)} with ${e(date.partnerName)} · ${time.format(date.startsAt)} ET</span><b>View dates →</b>`,'round-alert'):'')+
    (mutual?`<div class="round-alert tentative"><strong>${mutual} mutual ${mutual===1?'choice':'choices'}</strong>
      <span>${state.paused?'Paused · You won’t receive new dates.':'Assignment · '+deadline(state)}</span>
      ${draw?(state.testing?button('draw','Run test draw →','secondary-button'):''):
        link('matches/mutual','Rank choices →','plain-link')}</div>`:'');
}
const moment = new Intl.DateTimeFormat('en-US',{...eastern,weekday:'short',hour:'numeric',minute:'2-digit'});
export const shortTime=ms=>moment.format(ms).replace(':00','');
export function myEvents(state) {
  return state.catalog.events.filter(item=>state.profile.eventRatings[item.id]);
}

const eventDay=new Intl.DateTimeFormat('en-US',{...eastern,weekday:'short',month:'short',day:'numeric'});
export const eventDate=ms=>eventDay.format(ms);
export const eventTime=ms=>time.format(ms).replace(':00','').replace(/, (?=\d+(:\d+)? [AP]M$)/, ' · ');

export function eventMenu(state,chosen,people,e,button,view='review',type='') {
  const counts=new Map();
  for(const p of people) {
    for(const event of p.shared) if(!type || event.type===type) counts.set(event.id,(counts.get(event.id)||0)+1);
  }
  const badge=n=>`<b aria-label="${n} ${view==='picks'?'saved picks':'profiles to review'}">${n}</b>`;
  const items=myEvents(state).map(item=>{
    const n=counts.get(item.id)||0;
    const text=`${eventArt(item.type)}
      <span><strong>${e(item.label)}</strong> <span class="event-area">${e(item.area)}</span><small>${eventTime(item.startsAt)}</small></span>
      ${item.available?badge(n):'<small>Off this week</small>'}`;
    return button('pool',text,'event-tab',`data-pool="${item.id}" aria-pressed="${item.id===chosen}"${item.available?'':' disabled'}`);
  });
  return `<aside class="event-menu" data-view="${view}" aria-label="Filter by event">
    <div class="event-heading"><h2 class="eyebrow">My events</h2><a href="#onboarding/times">Edit events ↗</a></div>
    <div class="event-list">
      ${button('pool',`<span>All events</span>${badge(people.length)}`,'event-tab all-events',`data-pool="" aria-pressed="${!chosen}"`)}
      ${items.join('')}
    </div></aside>`;
}
export function meetingOptions(p,state,e) {
  if(p.stage==='matched') return '';
  const mine=!p.id;
  const events=mine?myEvents(state):p.shared;
  return `<p class="eyebrow">${mine?'My weekly events':'Events you share'} · NYC</p>
    <div class="pool-times">${events.map(o=>{
      const when=mine?shortTime(o.startsAt):time.format(o.startsAt).replace(':00','');
      const rating=mine?' · '+(o.available?['','Open','Interested','Favorite'][p.eventRatings[o.id]]:'Off this week'):'';
      return `<div>${eventArt(o.type)}<span><strong>${e(o.label)}</strong> · ${e(o.area)}<br>${when}${rating}</span></div>`;
    }).join('')||'No shared events this week.'}</div>
    ${mine?'<a class="plain-link edit-events" href="#onboarding/times">Edit events ↗</a>':''}`;
}
export function accuracy(h) {
  const items=[['profile','Profile'],['age','Age'],['photo','Photo']];
  return `<div class="accuracy">${items.map(([key,name])=>{
    const {yes,total}=h.accuracy[key];
    return `<span>${name} accurate <strong>${total?yes+' of '+total:'—'}</strong></span>`;
  }).join('')}</div>`;
}
export function newRanks(state,{slot,move,id}) {
  const ids=[...(state.ranks[slot]||[])];
  const i=ids.indexOf(id);
  if(move==='add' && i===-1 && ids.length<3) ids.push(id);
  if(move==='remove' && i!==-1) ids.splice(i,1);
  if(i!==-1 && (move==='up'||move==='down')) {
    const j=i+(move==='up'?-1:1);
    if(j>=0 && j<ids.length) [ids[i],ids[j]]=[ids[j],ids[i]];
  }
  return {week:state.round.week,slot,ids};
}
