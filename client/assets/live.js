import { eventLists, turn } from './discovery.js';
import { ranking } from './ranks.js';
import { deadline, weekLabel, assigned, roundNotice, myEvents, eventMenu, eventTime, eventDate, meetingOptions, accuracy, newRanks } from './round.js';
import { dateScreens } from './dates.js';
import { profileEditor, preparePhoto, readChoices } from './editor.js';

const $ = selector => document.querySelector(selector);
const screen = $('#screen'), modal = $('#modal');
const e = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const link = (route, text, cls='primary-button') => `<a href="#${route}" class="${cls}">${text}</a>`;
const button = (action, text, cls='primary-button', attrs='') =>
  `<button type="button" class="${cls}" data-action="${action}" ${attrs}>${text}</button>`;
const paths = {
  check:'M4 12l5 5L20 6',
  pass:'M6 6l12 12M6 18L18 6',
  info:'M12 22a10 10 0 1 0-.01 0M12 11v5M12 7.5v.2',
  discover:'M12 2a10 10 0 1 0 .01 0M16 8l-2.5 5.5L8 16l2.5-5.5z',
  matches:'M12 21S2 14 2 8a5.5 5.5 0 0 1 10-3 5.5 5.5 0 0 1 10 3c0 6-10 13-10 13Z',
  dates:'M3 5h18v16H3zM7 3v4m10-4v4M3 10h18m-14 5h3',
  me:'M12 3a4 4 0 1 1-.01 0M4 21a8 7 0 0 1 16 0',
  search:'M10 3a7 7 0 1 1-.01 0M15 15l6 6',
  filter:'M3 7h6m4 0h8M3 17h9m4 0h5M9 4v6h4V4zm3 10v6h4v-6z',
  impressions:'M21 11a9 8 0 0 1-9 8c-1.3 0-2.4-.2-3.5-.6L3 21l1.5-5.5A8 8 0 0 1 3 11a9 8 0 1 1 18 0ZM8 10v2m3-2v2m4-2v2',
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2',
  place:'M12 22S4 13 4 10a8 8 0 1 1 16 0c0 3-8 12-8 12Zm0-15a3 3 0 1 0 .01 0',
};
const icon = name => `<svg aria-hidden="true" viewBox="0 0 24 24" class="icon"><path d="${paths[name]}"/></svg>`;
const levels = ['Not interested','Open','Interested','Very interested'];
let state, route, target, toastTimer, busy=false, revision=0, polling=false;
let pool='', view='review', profileSource='', animateVote=false;
let query='', filters={}, inbox='All', step=0, draft, pictures=[], photoURLs=[], processing=false;
const connection = id => state.matches.find(m => m.id === id);
const allDates = () => state.matches.flatMap(m => m.dates).sort((a,b) => b.startsAt-a.startsAt);
const findDate = id => state.pendingFeedback.find(d => d.id === id) || allDates().find(d => d.id === id);
const initials = p => (p.displayName||'?').split(/\s+/).map(s=>s[0]).slice(0,2).join('');
const heading = (tag,title,description='',aside='') => `<div class="page-heading"><div>
    ${tag?`<p class="eyebrow">${tag}</p>`:''}<h1>${title}</h1>${description?`<p>${description}</p>`:''}
    </div>${aside}</div>`;
function empty(title, description, r='discover', text='Discover people') {
  return `<div class="surface empty"><img src="/assets/mark.svg" width="48" alt="">
    <h2>${title}</h2><p>${description}</p>${r?link(r,text):text}</div>`;
}
function toast(message,tone='') {
  const box=$('#toast');
  box.className=tone;
  box.textContent=message;
  if(tone) box.insertAdjacentHTML('afterbegin',icon(tone==='success'?'check':'pass'));
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>box.textContent='',4200);
}
async function api(path,method='GET',body) {
  const headers={}, file=body instanceof Blob, form=body instanceof FormData;
  if(method!=='GET') {
    headers['X-CSRF-Token']=state.csrfToken;
    if(!form) headers['Content-Type']=file?body.type:'application/json';
  }
  const response=await fetch(path,{method,headers,body:file||form?body:JSON.stringify(body)});
  if(response.status===401) {
    location.replace('/login');
    throw Error('Please sign in again.');
  }
  if(response.status===204) return;
  const result=await response.json().catch(()=>({}));
  if(!response.ok) throw Object.assign(Error(result.error || 'Please try again.'),{status:response.status});
  return result;
}
const post = (path,body={}) => api(path,'POST',body);

function setupNav() {
  const current = ['person','photos'].includes(route)?'discover':
    ['chat','plan','counter'].includes(route)?'matches':['date','feedback'].includes(route)?'dates':route;
  const gated=state.pendingFeedback.length>0;
  const counts = {
    matches:state.matches.reduce((n,m)=>n+(turn(m)?1:m.unreadCount||0),0),
    dates:assigned(state).length+allDates().filter(d=>d.status==='proposed' && d.proposerId!==state.user.id).length
  };
  const titles = {discover:'Discover',matches:'Connections',dates:'Dates',me:'Profile'};
  $('#main-nav').innerHTML = gated || !state.profile.completed ? '' : Object.entries(titles).map(([r,label])=>
    `<a href="#${r}" ${current===r?'aria-current="page"':''}>${icon(r)}${label}${counts[r]?`<b>${counts[r]}</b>`:''}</a>`).join('');
  $('#settings').hidden=false;
  showAlerts();
  $('#settings').textContent=initials(state.profile);
  $('#logout').hidden=!gated;
  $('#switch-account').hidden=!state.testing;
  document.title=(gated?'Feedback':titles[current]||'Your profile')+' · Dating Disrupted';
}

// Each motif stands in for a private photo until both people opt in.
const motifs = [
  '<path d="M16 55q-7-13 2-23l-3-6h15l-3 6q10 10 2 23ZM22 26Q18 10 6 9m16 16Q34 7 45 9M21 24V5"/><path fill="#d4462f" stroke="none" d="M8 9q-14 1-5-5 2-9 7-3 8-3 5 4 4 9-7 4M43 9q-8-6 0-8 7-6 8 3 6 6-1 6-4 7-7-1"/><path d="M22 20Q7 20 9 14q6-3 13 6m2-1q9-5 13-2-2 6-13 2" fill="currentColor"/>',
  '<path d="M5 18h36v8q0 19-18 19T5 26zM41 21q17-4 8 10-4 4-9 3M2 48q24 4 47-1M15 12q-4-4 1-10m8 10q-4-4 1-10m8 10q-4-4 1-10"/><path d="M19 32q-7-10 3-7 8-5 6 3l-6 8z" fill="#d4462f" stroke="none"/>',
  '<path d="M26 15Q16 6 2 10l1 34q11-4 23 5 9-9 25-6V9q-13-4-25 6v34M8 19l11 3M8 26l11 3m-11 4 8 2m16-14 12-3m-12 10 12-3m-12 10 9-3"/><path fill="#d4462f" stroke="none" d="M35 10v14l4-4 4 2V8Z"/>',
  '<path d="M14 33Q10 4 37 4q-5 20 5 29m-8-27Q19 24 16 34"/><path fill="#ce4029" d="M14 30a11 11 0 1 0 .1 0M41 30a11 11 0 1 0 .1 0"/><path d="M35 5Q42 1 52 17 36 15 35 5Z" fill="currentColor"/>'
];
function motif(p) {
  return `<svg viewBox="-5 -5 65 65" aria-hidden="true" class="motif">${motifs[Array.from(p.displayName).reduce((n,c)=>n+c.codePointAt(0),p.age)%motifs.length]}</svg>`;
}
function tags(p,limit=10) {
  const common=state.profile.interests.toLowerCase().split(',').map(x=>x.trim());
  return `<div class="tags">${p.interests.split(',').map(x=>x.trim()).filter(Boolean).slice(0,limit)
    .map(x=>`<span class="${p.id&&common.includes(x.toLowerCase())?'shared':''}">${e(x)}</span>`).join('')}</div>`;
}
function avatar(p) {
  return p.photoUnlocked && p.hasPhoto
    ? `<img class="avatar" alt="" src="/api/people/${p.id}/photo">`
    : `<span class="avatar">${e(initials(p))}</span>`;
}
const browsePath=(mode='review',event=pool)=>'discover'+(mode==='picks'||event?'/'+mode:'')+(event?'/'+event:'');
const inPool=o=>(!pool||o.id===pool) && (!filters.type||o.type===filters.type);
const choice=m=>levels[m.myPhotoInterest??m.myProfileInterest];
function pickStatus(m) {
  if(m.stage==='eligible') return 'Mutual · In the draw';
  if(m.stage==='photos') return turn(m)?'Your turn to review photos':'Waiting for '+m.partner.displayName+'’s photo choice';
  return 'Waiting for '+m.partner.displayName;
}
function sharedEvents(p) {
  const options=p.shared.filter(inPool), saved=view==='picks';
  const more=!saved && options.length>1?' +'+(options.length-1)+' more':'';
  return (saved?options:options.slice(0,1)).map(o=>`<div class="person-slot">${p.matchId&&!saved?'Your turn · ':''}${e(o.label)} · ${e(o.area)}${more}
    <span>${eventTime(o.startsAt)}</span></div>`).join('');
}
function results(lists) {
  const saved=view==='picks', people=lists[view];
  const tabs=`<div class="pick-tabs" role="group" aria-label="Profiles for this event">
    ${['review','picks'].map(mode=>`<a href="#${browsePath(mode)}" ${mode===view?'aria-current="page"':''}>
      ${mode==='picks'?'My picks':'To review'} <b>${lists[mode].length}</b></a>`).join('')}
    </div>`;
  if(!people.length) {
    if(!saved && lists.picks.length) return tabs+empty('You’ve reviewed everyone here.', 'See your saved choices and who you’re waiting for.',browsePath('picks'),'View my picks →');
    if(query||Object.keys(filters).length)
      return tabs+empty('No one fits those filters.', 'Try another search or clear the filters.',null,button('clear','Clear filters'));
    if(saved) return tabs+empty(pool?'No picks for this event yet.':'No picks yet.', 'Choose Open, Interested or Very interested to save a profile here.',browsePath(),'Review profiles →');
    if(pool) return tabs+empty('No new profiles for this event.', 'Check back before the draw or choose another event.',browsePath('review',''),'See all events');
    return tabs+empty('You’re all caught up.', 'You’ll see new profiles when someone joins one of your events.', 'onboarding/times','Explore more events');
  }
  return tabs+`<div class="people">${people.map(p=>{
    const m=saved?connection(p.matchId):null;
    const suffix='/'+view+(pool?'/'+pool:'');
    return `<a class="person" href="#${p.photoUnlocked?'photos':'person'}/${p.id}${suffix}">
      <div class="person-head"><div><h2>${e(p.displayName)}<span>, ${p.age}</span></h2>
        <span class="place">${icon('place')} ${e(p.city)}</span></div>${motif(p)}</div>
      ${m?`<div class="pick-status">${icon('check')} <div><b>${m.myPhotoInterest?'Photos · ':''}${choice(m)}</b><span>${e(pickStatus(m))}</span></div></div>`:''}
      ${sharedEvents(p)}
      <p>${e(p.bio)}</p>
      <div class="card-history">${surveySummary(p.history)}</div>
      <div class="foot">${photoLabel(p)}<strong>${p.photoUnlocked?'View photos':'Read profile'} →</strong></div>
    </a>`;
  }).join('')}</div>`;
}
function eventBrowser() {
  const lists=eventLists(state,{pool,filters,query});
  return eventMenu(state,pool,view==='picks'?lists.picksAll:lists.reviewAll,e,button,view,filters.type)+
    `<div id="results">${results(lists)}</div>`;
}
function updateBrowser() {
  const browser=$('.event-browser');
  if(!browser) return;
  const list=$('.event-list');
  const left=list.scrollLeft, top=$('.event-menu').scrollTop;
  const focused=document.activeElement?.dataset.pool;
  browser.innerHTML=eventBrowser();
  $('.event-list').scrollLeft=left;
  $('.event-menu').scrollTop=top;
  if(focused!==undefined) $('.event-tab[aria-pressed=true]')?.focus({preventScroll:true});
}
function discover() {
  if(state.profile.needsChoices) return empty('When can you meet?', 'Choose the weekly NYC events you’d like to join.', 'onboarding/times','Choose events');
  if(state.paused) return empty('Discovery is paused.', 'New assignments are paused. Existing dates and chats stay open.', null,button('resume','Resume discovery'));
  const count=Object.keys(filters).length;
  return roundNotice(state,e,link,button)+heading('New York · '+weekLabel(state), 'Who’s <em>going?</em>', 'Choose each other by '+deadline(state)+'. One date per time slot.',
    `<div class="searchbar"><label>${icon('search')}<input type="search" id="search" value="${e(query)}" aria-label="Search profiles" placeholder="Name, city, interest"></label>
    ${button('filter',icon('filter')+' Filters'+(count?' · '+count:''),'secondary-button')}</div>`) +
    `<div class="event-browser">${eventBrowser()}</div>`;
}
function filterForm() {
  function choices(key) {
    const list = [...new Set(state.discover.map(p=>p[key]).filter(Boolean))].sort();
    return `<select name="${key}"><option value="">Any</option>${list.map(v=>
      `<option ${filters[key]===v?'selected':''} value="${e(v)}">${e(v)}</option>`).join('')}</select>`;
  }
  return `<form id="filters"><div class="pair">${['min','max'].map((key,i)=>`<label>${i?'Maximum':'Minimum'} age
    <input type="number" min="18" max="120" name="${key}" value="${e(filters[key])}" placeholder="${i?120:18}"></label>`).join('')}</div>
    <label>City or neighborhood${choices('city')}</label><label>Date type<select name="type"><option value="">Any</option>${state.catalog.types.map(t=>`<option value="${t.id}" ${t.id===filters.type?'selected':''}>${t.label}</option>`).join('')}</select></label>
    <div class="button-row"><button class="primary-button">Apply filters</button>${button('clear','Reset','plain-button')}</div></form>`;
}

function safety(p) {
  return button('safety','Block or report','plain-button',`data-person="${p.id}" data-name="${e(p.displayName)}"`);
}
const countLabel=(n,word)=>n+' '+word+(n===1?'':'s');
const percent=n=>n==null?'—':n+'%';
function photoLabel(p) {
  return `<span class="photo-status">${p.photoUnlocked?'':icon('lock')}${countLabel(p.photoCount,'photo')} ${p.photoUnlocked?'available':'hidden'}</span>`;
}
function surveySummary(h,full=false) {
  const arrivals=h.onTimeArrivals+h.lateArrivals;
  const onTime=arrivals?`${h.onTimeArrivals} of ${arrivals} on time`:'No arrivals reported';
  const line=[onTime,countLabel(h.cancellations,'cancellation')];
  if(full || h.reportedNoShows) line.push(countLabel(h.reportedNoShows,'no-show'));
  return `<div class="date-scores">
      <div><b>${h.confirmedDates}</b>${h.confirmedDates===1?'Date':'Dates'}</div>
      <div><b>${percent(h.reliability)}</b>Reliability</div>
      <div><b>${percent(h.enjoyment)}</b>Enjoyment</div>
    </div>
    <div class="arrival-counts">${h.reportsReceived?line.join(' · '):'No date feedback yet'}</div>
    ${h.traits?.length?`<div class="traits">${icon('impressions')}<span><span class="trait-label">Often described as </span>${h.traits.map(e).join(' · ')}</span></div>`:
      !full?'<div class="traits muted">Traits appear after 3 people agree</div>':''}`;
}
function record(h) {
  return `<div class="record">
    <div class="survey-heading">After the date${h.sampleHistory?'<span>Includes sample feedback</span>':''}</div>
    ${surveySummary(h,true)}
    ${h.enjoyment!=null?`<p class="glad">${h.enjoyment}% of those who answered were glad they went.</p>`:''}
    ${h.reportsReceived?accuracy(h):''}
    <details><summary>How these scores work</summary>
      <p>Dates count when both people confirm they met. Arrival and cancellation counts come from partners’ reports. ${h.disputedReports?countLabel(h.disputedReports,'report')+' disputed.':''}</p>
      ${h.reportsReceived?`<p>${h.lateArrivals} late · ${countLabel(h.dayOfCancellations,'same-day cancellation')}${h.attendancePercent==null?'':' · '+h.attendancePercent+'% attendance'}</p>`:''}
      <p><b>Reliability</b> is the share of on-time arrivals among agreed reports of arrival times, same-day cancellations and no-shows without notice. Early cancellations and disputed outcomes don’t lower it.</p>
      <p><b>Enjoyment</b> is the share of partners glad they went. Only the most recent yes or no per person counts. Chemistry stays private.</p>
      <p>Each score needs feedback from 3 different people. A dash means there isn’t enough yet. Traits appear when at least 3 people chose the same word.</p>
      ${h.reportsReceived?'<p>Accuracy counts yes or no answers from confirmed dates. Attendance compares confirmed dates with reported no-shows.</p>':''}
    </details></div>`;
}
function bio(p) {
  return `<article class="surface bio">
    <h1>${e(p.displayName)}<span>, ${p.age}</span></h1>
    <div class="place">${icon('place')} ${e(p.city)}${p.pronouns?' · '+e(p.pronouns):''}</div>
    ${record(p.history)}
    ${meetingOptions(p,state,e)}
    <p class="quote">${e(p.bio)}</p>${tags(p)}
    <p class="eyebrow">Looking for</p><p class="prose">${e(p.lookingFor)}</p>
    </article>`;
}
function voteSummary(p,m,revealed) {
  if(!m?.myProfileInterest || !['profile','photos','eligible'].includes(m.stage)) return '';
  const name=e(p.displayName), hasPhotos=m.myPhotoInterest>0;
  const events=p.shared.map(o=>e(o.label)+' · '+eventDate(o.startsAt));
  const scope=events.length>2?events.length+' shared events':events.join('  /  ');
  const title=`${hasPhotos?'Photo choice saved':'Saved'} “${choice(m)}” for ${name}`;
  const unlocked=m.stage==='photos'&&turn(m);
  const status=unlocked?'Photos unlocked':e(pickStatus(m));
  let destination='';
  if(unlocked) destination=revealed?button('review-photos','Review photos ↓','picks-link'):
    link('photos/'+p.id+profileSource,'Review photos →','picks-link');
  else if(view!=='picks' && state.discover.some(person=>person.id===p.id))
    destination=link(browsePath('picks',p.shared.some(o=>o.id===pool)?pool:''),'My picks →','picks-link');
  return `<div class="vote-confirmation${animateVote?' just-saved':''}" role="status">
    <span class="confirmed-mark">${icon('check')}</span>
    <div><strong>${title}</strong><span>${status}${scope?' · '+scope:''}</span></div>
    ${destination}
  </div>`;
}
function decision(p,m,photos) {
  if(m?.stage==='matched') {
    if(m.chatOpen) return link('chat/'+m.id,'Go to chat →');
    const plan=currentPlan(m);
    if(plan) return link('date/'+plan.id,plan.status==='proposed'?'View invitation →':'View date →');
    if(m.canPlan) return link('plan/'+m.id,'Schedule a date →');
    return link('dates','View dates →');
  }
  if(m?.stage==='eligible') return `<h2>It’s mutual.</h2><p>Rank your choices before ${deadline(state)}. Chat opens one hour before a confirmed date.</p>${link('matches/mutual','Rank choices →')}`;
  if(p.photoUnlocked && !photos) return link('photos/'+p.id+profileSource,`See ${countLabel(p.photoCount,'photo')} →`);
  const saved=photos?m?.myPhotoInterest:m?.myProfileInterest;
  if(saved!=null) return link(browsePath(),'Keep browsing →','primary-button');
  const info=photos?'If you both choose Open or higher, you enter the draw for any shared event this week. Chat opens one hour before your date.':
    'If you both choose Open or higher, your photos unlock. Your choice applies to every event you share this week.';
  return `<div class="vote-title">
      <h2>${photos?'Still curious?':'Interested in meeting?'}</h2>
      ${button('explain',icon('info'),'vote-info','aria-label="How interest works" aria-expanded="false" aria-controls="vote-help" aria-describedby="vote-help"')}
      <div id="vote-help" role="tooltip" hidden>${info} Choosing Not interested ends this introduction. Your response is private and final.</div>
    </div>
    <div class="ratings">${levels.map((l,i)=>button('vote',l,'secondary-button',
      `data-person="${p.id}" data-name="${e(p.displayName)}" data-stage="${photos?'photo':'profile'}" data-value="${i}"`)).join('')}</div>`;
}
function gallery(p) {
  const url=`/api/people/${p.id}/photo`;
  const label=state.testing?'Sample photos':'Photos';
  return `<div class="album">
    <img class="portrait" tabindex="-1" src="${url}" alt="${e(p.displayName)}, photo 1">
    ${p.photoCount>1?`<div class="photo-strip" role="group" aria-label="${label}">
      ${Array.from({length:p.photoCount},(_,i)=>button('photo-select',
        `<img src="${url}${i?'?index='+i:''}" alt="">`,'photo-thumb',
        `data-index="${i}" aria-label="Show photo ${i+1} of ${p.photoCount}" aria-pressed="${i===0}"`)).join('')}
    </div>`:''}
    <small aria-live="polite">${label} · <span>1</span> of ${p.photoCount}</small>
    </div>`;
}
async function profilePage(id,photos) {
  if(id===state.user.id) return me();
  const {person:p}=await api('/api/people/'+encodeURIComponent(id));
  const m=state.matches.find(m=>m.partner.id===id);
  if(photos&&!p.photoUnlocked) return empty('Photos are still private.', 'Read the profile first.', 'person/'+p.id,'Read profile');
  const revealed=p.photoUnlocked && (photos||['matched','eligible'].includes(m?.stage));
  const back=profileSource?link(browsePath(view),view==='picks'?'← My picks':'← To review','plain-link'):
    m?link('matches','← Connections','plain-link'):link('discover','← Introductions','plain-link');
  return `<div class="back">${back} ${safety(p)}</div>
    ${voteSummary(p,m,revealed)}
    <div class="columns">${bio(p)}
      <aside class="surface choices">
        ${revealed?gallery(p):`<div class="hidden-photo">${motif(p)}${photoLabel(p)}</div>`}
        ${decision(p,m,photos)}
      </aside>
    </div>`;
}
function me() {
  const m=state.metrics.private;
  const rows=[
    ['Profile Elo',m.profileElo],['Reliability Elo',m.reliabilityElo],
    ['Full matches',m.fullMatches],['Two-way chats',m.conversations],['Agreed connections',m.agreedConnections],
    ['Matches leading to a date',m.matchToDatePercent===null?'—':m.matchToDatePercent+'%'],
    ['Chats leading to a date',m.conversationToDatePercent===null?'—':m.conversationToDatePercent+'%'],
    ['Accepted invitations',m.invitationsAccepted+' / '+m.invitationsReceived]
  ];
  return `<div class="back"><a class="plain-link" href="/account">Account settings ↗</a>
    ${link('onboarding','Edit profile','secondary-button')}</div>
    <div class="columns">${bio({...state.profile,history:state.metrics.public})}
      <aside class="surface mine">
        <div class="private-photo"><img class="avatar" src="/api/people/${state.user.id}/photo" alt="Your photo">
          <p>${state.paused?'Discovery paused':countLabel(state.profile.photoCount,'photo')+' · Visible after mutual interest.'}</p></div>
        <p class="eyebrow">Only you can see this</p><h2>Your ratings</h2>
        <dl>${rows.map(([label,value])=>`<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
        <p class="fine-print">Both ratings start at 1500. Private profile votes affect profile Elo. Consistent reports of attendance and timing affect reliability Elo. Chemistry has no effect.</p>
      </aside>
    </div>`;
}
const currentPlan=m=>m.dates.find(d=>d.status==='proposed' || (d.status==='agreed' && !d.due));
function connectionRow(m) {
  const p=m.partner, photos=['photos','eligible'].includes(m.stage);
  const plan=currentPlan(m);
  let path=(photos?'photos/':'person/')+p.id;
  let preview=turn(m)?(photos?'Photos unlocked · Your turn':'Read their introduction'):'Waiting for a reply';
  if(m.stage==='matched') {
    if(m.chatOpen) {
      path='chat/'+m.id;
      preview=m.lastMessage?(m.lastMessage.senderId===state.user.id?'You · ':'')+m.lastMessage.text:'Chat is open';
    } else if(plan) {
      path='date/'+plan.id;
      preview=plan.status==='proposed'?(plan.proposerId===state.user.id?'Invitation sent':'Reply to invitation'):
        m.chatOpensAt?'Chat opens '+eventTime(m.chatOpensAt)+' ET':'View date';
    } else if(m.canPlan) {
      path='plan/'+m.id;
      preview='Schedule a date';
    } else {
      if(m.dates.length) path='date/'+m.dates[0].id;
      preview=m.chatLocked?'Feedback pending':'View date history';
    }
  } else if(m.stage==='eligible') preview='Mutual · Awaiting date assignment';
  else if(!turn(m) && m.myProfileInterest) {
    const first=p.shared[0];
    const when=first?' · '+first.label+' · '+eventDate(first.startsAt)+(p.shared.length>1?' +'+(p.shared.length-1):''):'';
    preview=choice(m)+when;
  }
  return link(path,`${avatar(p)}<div><h3>${e(p.displayName)}</h3><p>${e(preview)}</p></div>
    ${m.unreadCount?`<b>${m.unreadCount}</b>`:turn(m)?'<b>Your turn</b>':''}<span aria-hidden="true">→</span>`,'thread');
}
function matches() {
  const ms=state.matches;
  if(!ms.length) return empty('No connections yet.', 'When you or someone else shows interest, you’ll find the introduction here.');
  const groups={
    'Your turn':ms.filter(turn),
    'Date plans':ms.filter(m=>m.stage==='matched' && !m.chatOpen && (currentPlan(m)||m.canPlan)),
    'Past dates':ms.filter(m=>m.stage==='matched' && !m.chatOpen && !currentPlan(m) && !m.canPlan),
    'Chats':ms.filter(m=>m.chatOpen).sort((a,b)=>Number(!!b.unreadCount)-Number(!!a.unreadCount) || b.lastMessageAt-a.lastMessageAt),
    'Waiting':ms.filter(m=>!['matched','eligible'].includes(m.stage)&&!turn(m)),
    'Mutual':ms.filter(m=>m.stage==='eligible')
  };
  const tabs=['All','Your turn','Mutual','Chats','Waiting'];
  return roundNotice(state,e,link,button,inbox==='Mutual')+heading('','Your <em>connections.</em>','',`<div class="tabs">${tabs.map(t=>
    button('tab',t,'plain-button',`data-tab="${t}" aria-pressed="${inbox===t}"`)).join('')}</div>`)+
    (inbox==='Mutual'?ranking({state,e,link,avatar,button}):Object.entries(groups).map(([label,items])=>{
      if(inbox!=='All'&&inbox!==label) return '';
      if(!items.length) return inbox==='All'?'':empty('Nothing here yet.', 'Check your other connections.',null,button('tab','All connections','secondary-button','data-tab="All"'));
      return `<section class="thread-group"><h2 class="eyebrow">${label} · ${items.length}</h2>
        <div class="surface threads">${items.map(connectionRow).join('')}</div></section>`;
    }).join(''));
}
async function chat(id) {
  const m=connection(id);
  if(!m) return empty('Conversation unavailable.', 'Choose a current connection.', 'matches','Connections');
  if(m.stage!=='matched') return profilePage(m.partner.id,m.stage==='photos');
  const p=m.partner;
  if(!m.chatOpen) {
    const plan=currentPlan(m);
    if(plan) return dateScreens({state,e,link,button,empty,heading,connection,findDate,allDates}).datePage(plan.id);
    return `<div class="back">${link('matches','← Connections','plain-link')}${safety(p)}</div>`+
      empty('Chat is unavailable.',m.chatLocked?'Feedback is pending.':'You can still view your dates.', 'dates','View dates');
  }
  const {messages}=await api('/api/matches/'+id+'/messages');
  const active=currentPlan(m);
  const when=active && new Date(active.startsAt).toLocaleString(undefined,{timeZone:active.assigned?active.timeZone:undefined,timeZoneName:'short',weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
  const action=!active?'Schedule a date':active.status==='agreed'?'View date':active.proposerId===state.user.id?'View invitation':'Reply to invitation';
  return `<div class="back">${link('matches','← Connections','plain-link')}${safety(p)}</div>
    <div class="surface conversation">
      <header>${link('person/'+p.id,avatar(p)+'<h2>'+e(p.displayName)+'</h2>','chat-person')}
        ${link(active?'date/'+active.id:'plan/'+id,icon('dates')+action,'primary-button')}</header>
      ${active?link('date/'+active.id,e(active.place)+' · '+e(when),'plan-strip'):''}
      <div class="messages" role="log" aria-label="Conversation" tabindex="0">${messages.length?messages.map(x=>
        `<div class="bubble ${x.senderId===state.user.id?'sent':''}" data-message="${x.id}"><p>${e(x.text)}</p>
        <time>${new Date(x.createdAt).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}</time></div>`).join(''):
        `<div class="hello"><img src="/assets/mark.svg" width="44" alt=""><h2>It’s mutual.</h2><p>${active?.assigned?`Tell ${e(p.displayName)} where to meet you at the venue.`:`Ask ${e(p.displayName)} about ${e(p.interests.split(',')[0].trim()||'their profile')}.`}</p></div>`}
      </div>
      <form id="message-form" data-id="${id}"><input type="text" autocomplete="off" maxlength="2000" name="text" aria-label="Your message" required placeholder="Write a message…">
        <button class="primary-button">Send ↑</button></form>
    </div>`;
}

function resetEditor() {
  photoURLs.forEach(url=>URL.revokeObjectURL(url));
  pictures=[];
  photoURLs=[];
  draft=null;
  step=0;
}
function go(r) {
  if(location.hash!=='#'+r) history.pushState(null,'','#'+r);
}
function render() {
  if(!state) return '';
  const screens=dateScreens({state,e,link,button,empty,heading,connection,findDate,allDates});
  switch(route) {
    case 'discover': return discover();
    case 'matches': return matches();
    case 'chat': return chat(target);
    case 'me': return me();
    case 'photos':
    case 'person': return profilePage(target,route==='photos');
    case 'dates': return screens.dates();
    case 'date': return screens.datePage(target);
    case 'plan':
    case 'counter': return screens.plan(target,route==='counter');
    case 'feedback': return screens.feedback(target);
    case 'onboarding':
      draft ??= {...state.profile};
      return profileEditor({state,draft,step,e,button,heading,photoURLs});
    default: return empty('Page unavailable.', 'Choose a new introduction.');
  }
}
async function paint({quiet=false,refocus=false}={}) {
  if(!state) return;
  const ticket=++revision;
  const previous=route;
  const parts=location.hash.slice(1).split('/');
  [route,target]=parts;
  route ||= 'discover';
  profileSource='';
  if(route==='discover' || route==='person' || route==='photos') {
    const mode=route==='discover'?target:parts[2];
    view=mode==='picks'?'picks':'review';
    const event=route==='discover'?parts[2]:parts[3];
    pool=myEvents(state).some(item=>item.id===event && item.available)?event:'';
    if(pool) delete filters.type;
    if(route!=='discover' && ['review','picks'].includes(mode)) profileSource='/'+view+(pool?'/'+pool:'');
  }
  if(state.pendingFeedback.length) {
    route='feedback';
    target=state.pendingFeedback[0].id;
  } else if(!state.profile.completed) route='onboarding';
  if(route==='matches') inbox=target==='mutual'?'Mutual':target==='turn'?'Your turn':target==='chat'?'Chats':target==='waiting'?'Waiting':'All';
  if(route==='onboarding' && !draft && target==='times' && state.profile.completed) step=2;
  if(previous==='onboarding' && route!=='onboarding') resetEditor();
  if(!quiet) modal.close();
  if(previous!==route && !busy) $('#toast').textContent='';
  setupNav();
  try {
    const html=await render();
    if(ticket!==revision) return;
    const input=$('#message-form input');
    const scroller=$('.messages');
    const scroll=quiet && scroller && scroller.scrollHeight-scroller.clientHeight-scroller.scrollTop>60 ? scroller.scrollTop:null;
    const restore=quiet && input && route==='chat' && target===input.form.dataset.id;
    const focused=restore && input===document.activeElement;
    screen.innerHTML=html;
    animateVote=false;
    if(route==='discover' && pool) {
      const list=$('.event-list'), active=$('.event-tab[aria-pressed=true]');
      if(list && active && list.scrollWidth>list.clientWidth) list.scrollLeft=active.offsetLeft-list.offsetLeft;
    }
    if(!quiet) {
      window.scrollTo(0,0);
      screen.focus({preventScroll:true});
    }
    const box=$('.messages');
    if(box) {
      box.scrollTop=scroll??box.scrollHeight;
      const field=$('#message-form input');
      if(restore) field.value=input.value;
      if(focused||refocus) {
        field.focus({preventScroll:true});
        if(focused) field.setSelectionRange(input.selectionStart,input.selectionEnd);
      }
      readMessages();
    }
  } catch(error) {
    if(ticket!==revision) return;
    if(error.status===423 && !state.pendingFeedback.length && !quiet) return refresh(false,{quiet:true});
    screen.innerHTML=empty('Couldn’t open that page.',e(error.message),null,button('retry','Try again'));
  }
}
let reading=false;
async function readMessages() {
  const box=$('.messages'), m=connection(target);
  if(reading || !box || !m?.unreadCount || document.hidden || box.scrollHeight-box.scrollTop-box.clientHeight>60) return;
  const messageId=box.lastElementChild?.dataset.message;
  if(!messageId) return;
  reading=true;
  try {
    await post('/api/matches/'+m.id+'/read',{messageId});
    m.unreadCount=0;
    setupNav();
  } catch(error) { toast(error.message); }
  finally { reading=false; }
}
screen.addEventListener('scroll',event=>{if(event.target.matches('.messages')) readMessages();},true);

async function refresh(poll=false,options={}) {
  const ticket=revision;
  const fresh=await api('/api/state');
  if(state && state.user.id!==fresh.user.id) {
    location.replace('/app');
    return;
  }
  if(poll && (busy||ticket!==revision||modal.open)) return;
  const old=state;
  state=fresh;
  if(!poll || !old) return paint(options);
  if(JSON.stringify(old)===JSON.stringify(state)) return;
  if(state.pendingFeedback[0]?.id!==old.pendingFeedback[0]?.id ||
     state.profile.completed!==old.profile.completed) return paint();
  setupNav();
  if(route==='onboarding') return;
  if(route==='feedback' && old.pendingFeedback.length && old.pendingFeedback[0].closed===state.pendingFeedback[0]?.closed) return;
  if(route==='plan' && connection(target)?.canPlan) return;
  if(route==='counter' && findDate(target)?.status==='proposed' && findDate(target).proposerId!==state.user.id) return;
  if(route==='discover' && old.round.week===state.round.week && JSON.stringify(old.matches)===JSON.stringify(state.matches) && $('#results') && old.paused===state.paused) {
    if(JSON.stringify(old.discover)===JSON.stringify(state.discover) &&
       JSON.stringify(old.profile.eventRatings)===JSON.stringify(state.profile.eventRatings)) return;
    if(JSON.stringify(old.profile.eventRatings)!==JSON.stringify(state.profile.eventRatings)) return paint({quiet:true});
    updateBrowser();
    return;
  }
  if(route==='chat' && JSON.stringify(old.matches.find(m=>m.id===target))===JSON.stringify(connection(target))) return;
  await paint({quiet:true});
}
async function poll() {
  if(busy||polling||document.hidden||!state||modal.open) return;
  polling=true;
  try { await refresh(true); }
  catch { toast('Connection interrupted. Retrying…'); }
  finally { polling=false; }
}
async function change(task,options) {
  if(busy || processing) return;
  busy=true;
  ++revision;
  try {
    await task();
    modal.close();
    await refresh(false,options);
  } catch(error) {
    if(modal.open) $('#dialog-error').textContent=error.message;
    else toast(error.message,'error');
    if([403,404,409,423].includes(error.status)) await refresh().catch(()=>{});
  } finally { busy=false; }
}
function openModal(title,body) {
  modal.innerHTML=`<div class="back"><h2 id="modal-title">${title}</h2>
    ${button('close','×','plain-button','aria-label="Close"')}</div>
    ${body}<p id="dialog-error" role="alert"></p>`;
  modal.showModal();
}
function safetyDialog({name,person}) {
  openModal('Block '+e(name)+'?',`<form id="safety" data-person="${person}">
    <p>You’ll disappear from each other’s lists. This ends your connection and cancels plans, even if you unblock later. Feedback on agreed dates is still required.</p>
    <label>Include a private report
      <select name="reason"><option value="">No report, just block</option>
        <option>Harassment</option><option>Misleading profile</option><option>Underage</option>
        <option>Spam or scam</option><option>Unsafe behavior</option><option>Other</option>
      </select></label>
    <div hidden id="report"><label>Details (optional)<textarea name="details" maxlength="2000"></textarea></label>
      <p class="fine-print">Reports are stored privately. There’s no live monitoring or emergency response.</p></div>
    <div class="button-row"><button class="primary-button">Block</button>${button('close','Cancel','plain-button')}</div></form>`);
}
function showVoteHelp(visible) {
  const info=$('.vote-info');
  if(!info) return;
  info.setAttribute('aria-expanded',String(visible));
  $('#vote-help').hidden=!visible;
}
document.addEventListener('pointerover',event=>{
  if(event.pointerType==='mouse' && event.target.closest('.vote-info')) showVoteHelp(true);
});
document.addEventListener('pointerout',event=>{
  const title=event.target.closest('.vote-title');
  if(event.pointerType==='mouse' && title && !title.contains(event.relatedTarget)) showVoteHelp(false);
});
document.addEventListener('focusin',event=>{
  if(event.target.matches('.vote-info:focus-visible')) showVoteHelp(true);
  else if(!event.target.closest('.vote-title')) showVoteHelp(false);
});
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape') return;
  showVoteHelp(false);
  if(!busy && !modal.open && $('.cancel-plan')) {
    event.preventDefault();
    $('.cancel-plan').click();
  }
});
document.addEventListener('click',event=>{
  if(!event.target.closest('.vote-title')) showVoteHelp(false);
  const b=event.target.closest('[data-action]');
  if(!b || busy || processing) return;
  const {action,id,person,stage,value,response,tab}=b.dataset;
  switch(action) {
    case 'review-photos': {
      const album=$('.album');
      if(album) {
        album.querySelector('button, img')?.focus({preventScroll:true});
        album.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
      }
      return;
    }
    case 'explain': return showVoteHelp(event.pointerType==='mouse' || $('#vote-help').hidden);
    case 'photo-select': {
      const album=b.closest('.album'), n=Number(b.dataset.index)+1;
      const main=album.querySelector('.portrait');
      main.src=b.querySelector('img').src;
      main.alt=main.alt.replace(/photo \d+$/,'photo '+n);
      album.querySelector('small span').textContent=n;
      for(const thumb of album.querySelectorAll('.photo-thumb')) thumb.setAttribute('aria-pressed',String(thumb===b));
      return;
    }
    case 'read-alert': return change(()=>post('/api/account/alerts/'+encodeURIComponent(b.dataset.id)+'/read'),{quiet:true});
    case 'close': return modal.close();
    case 'retry': return change(async()=>{});
    case 'filter': return openModal('Filter introductions',filterForm());
    case 'pool': {
      pool=b.dataset.pool;
      history.replaceState(null,'','#'+browsePath(view));
      if(pool && filters.type) {
        delete filters.type;
        return paint();
      }
      b.scrollIntoView({block:'nearest',inline:'nearest'});
      updateBrowser();
      return;
    }
    case 'rank': return change(()=>api('/api/rounds/ranks','PUT',newRanks(state,b.dataset)),{quiet:true});
    case 'draw': return openModal('Assign test dates?',`<p>This closes the current round for all local test accounts. Only mutually interested pairs can receive dates. No one is contacted and no bookings are made.</p><div class="button-row">${button('confirm-draw','Assign dates')}${button('close','Cancel','plain-button')}</div>`);
    case 'clear': filters={}; query=''; return paint();
    case 'tab': go(({All:'matches','Your turn':'matches/turn',Mutual:'matches/mutual',Chats:'matches/chat',Waiting:'matches/waiting'})[tab]); return paint();
    case 'safety': return safetyDialog(b.dataset);
    case 'back-step':
      Object.assign(draft,step===2?readChoices($('#onboarding-form'),false):Object.fromEntries(new FormData($('#onboarding-form'))));
      step=Math.max(0,step-1);
      return paint();
    case 'logout': return post('/auth/logout').then(()=>location.replace('/login')).catch(error=>toast(error.message));
  }
  change(async()=>{
    if(action==='confirm-draw') {
      const result=await post('/dev/rounds/draw',{week:state.round.week});
      go(result.assigned?'dates':'discover');
      toast(result.assigned?'Your dates are ready.':'No date assigned this round.');
    }
    if(action==='vote') {
      const before=location.hash, name=b.dataset.name;
      const buttons=b.closest('.ratings').querySelectorAll('button');
      for(const item of buttons) item.disabled=true;
      b.setAttribute('aria-busy','true');
      b.textContent='Saving…';
      try {
        const result=await post('/api/people/'+person+'/interest',{stage,value:Number(value),week:state.round.week});
        b.removeAttribute('aria-busy');
        b.textContent=value==='0'?'Passed':'Saved';
        b.classList.add('vote-saved');
        if(location.hash!==before) return;
        query='';
        if(result.stage==='closed') {
          go(browsePath());
          toast('You passed on '+name+'.','pass');
        } else if(result.stage==='eligible') {
          go('matches/mutual');
          toast('Saved “'+levels[value]+'” for '+name+'. It’s mutual!','success');
        } else {
          animateVote=true;
          go((result.stage==='photos'?'photos/':'person/')+person+profileSource);
        }
      } catch(error) {
        for(const item of buttons) item.disabled=false;
        b.removeAttribute('aria-busy');
        b.textContent=levels[value];
        throw error;
      }
    }
    if(action==='resume') await post('/api/discovery',{paused:false});
    if(action==='respond') {
      await post('/api/dates/'+id+'/respond',{action:response});
      toast(response==='accept'?'Date confirmed.':'Invitation declined.');
    }
    if(action==='cancel') {
      const {date}=await post('/api/dates/'+id+'/cancel');
      toast(date.status==='withdrawn'?'Invitation withdrawn.':'Date canceled.');
    }
    if(action==='chat-window') {
      await post('/dev/dates/'+id+'/chat-window');
      toast('Test date moved to one hour from now.','success');
    }
    if(action==='elapse') await post('/dev/dates/'+id+'/elapse');
  });
});
document.addEventListener('input',event=>{
  const t=event.target;
  if(t.id==='search') {query=t.value; updateBrowser();}
  if(t.required && t.value.trim()) t.setCustomValidity('');
});
document.addEventListener('change',async event=>{
  const t=event.target;
  if(t.name==='reason') {
    $('#report').hidden=!t.value;
    $('#safety .primary-button').textContent=t.value?'Report and block':'Block';
  }
  if(t.dataset.attendance) {
    const show={met:['punctuality'],cancelled:['cancellation','notice'],'did-not-meet':['notice']}[t.value]||[];
    for(const el of screen.querySelectorAll(`.conditional[data-for="${t.dataset.attendance}"]`)) {
      el.hidden=!show.some(c=>el.classList.contains(c));
      el.querySelector('select').required=!el.hidden;
    }
  }
  if(t.id==='profile-photo' && t.files.length) {
    processing=true;
    const form=t.form;
    Object.assign(draft,readChoices(form,false));
    form.querySelector('[type="submit"]').disabled=true;
    t.disabled=true;
    try {
      if(t.files.length>5) throw Error('Choose up to 5 photos.');
      const prepared=[];
      for(const file of t.files) {
        prepared.push(await preparePhoto(file));
        if(!t.isConnected) return;
      }
      photoURLs.forEach(url=>URL.revokeObjectURL(url));
      pictures=prepared;
      photoURLs=pictures.map(file=>URL.createObjectURL(file));
    } catch(error) { toast(error.message); }
    finally {
      processing=false;
      if(t.isConnected) paint({quiet:true});
    }
  }
});
document.addEventListener('submit',event=>{
  event.preventDefault();
  if(busy||processing) return;
  const form=event.target, data=Object.fromEntries(new FormData(form)), id=form.dataset.id;
  for(const t of form.querySelectorAll('input[required],textarea[required]')) {
    if(!t.value.trim()) {t.setCustomValidity('Enter a value.'); t.reportValidity(); return;}
  }
  if(form.id==='filters') {
    if(data.min && data.max && +data.min>+data.max) {
      $('#dialog-error').textContent='The minimum age must be at or below the maximum.';
      return;
    }
    filters=Object.fromEntries(Object.entries(data).filter(([,v])=>v));
    if(filters.type) history.replaceState(null,'','#'+browsePath(view,''));
    return paint();
  }
  if(form.id==='onboarding-form') {
    try { Object.assign(draft,step===2?readChoices(form):data); }
    catch(error) {toast(error.message);return;}
    if(step<2) {step++;return paint();}
  }
  change(async()=>{
    if(form.id==='safety') {
      await post('/api/people/'+form.dataset.person+(data.reason?'/report':'/block'),data.reason?data:{});
      go('discover');
      toast(data.reason?'Report saved and person blocked.':'Blocked.');
    }
    if(form.id==='onboarding-form') {
      if(pictures.length) {
        const album=new FormData();
        pictures.forEach((file,i)=>album.append('photos',file,'photo-'+i+'.jpg'));
        await api('/api/profile/photos','PUT',album);
      }
      await api('/api/onboarding','PUT',draft);
      const eventsOnly=target==='times' && state.profile.completed;
      if(eventsOnly) {pool='';query='';filters={};}
      go(state.profile.completed && !eventsOnly?'me':'discover');
      resetEditor();
      toast(eventsOnly?'Weekly events saved.':'Profile saved.');
    }
    if(form.id==='message-form') {
      await post('/api/matches/'+id+'/messages',{text:data.text});
      form.reset();
    }
    if(form.id==='date-form') {
      const body={...data,startsAt:new Date(data.startsAt).toISOString(),endsAt:new Date(data.endsAt).toISOString(),
        timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone};
      const {date}=form.dataset.counter?
        await post('/api/dates/'+form.dataset.counter+'/respond',{...body,action:'counter'}):
        await post('/api/matches/'+form.dataset.match+'/dates',body);
      go('date/'+date.id);
      toast('Invitation sent.');
    }
    if(form.id==='feedback-form') {
      const body={enjoyment:data.enjoyment,traits:new FormData(form).getAll('traits'),
        accurate:data.accurate,ageAccurate:data.ageAccurate,photoAccurate:data.photoAccurate,respectful:data.respectful,chemistry:data.chemistry,notes:data.notes};
      for(const key of ['self','other']) {
        body[key]=Object.fromEntries(['attendance','punctuality','cancellation','notice'].map(k=>[k,data[key+'-'+k]]));
      }
      const closed=findDate(id).closed;
      await post('/api/dates/'+id+'/feedback',body);
      go(closed?'dates':'feedback/'+id);
      toast('Feedback saved.');
    }
  },{refocus:form.id==='message-form'});
});
$('.skip').addEventListener('click',event=>{event.preventDefault();screen.focus();});
window.addEventListener('hashchange',()=>paint());
window.addEventListener('pageshow',event=>{if(event.persisted) location.reload();});
document.addEventListener('visibilitychange',()=>{if(!document.hidden) poll().then(readMessages);});
setInterval(poll,5000);
refresh().catch(error=>{
  screen.innerHTML=empty('Couldn’t load the app.',e(error.message),null,button('retry','Retry'));
});

function showAlerts() {
  const box=$('#account-alerts');
  const alerts=state.alerts||[];
  box.hidden=!alerts.length;
  box.innerHTML=alerts.map(({label,id,kind})=>{
    const message=kind==='fraud'
      ? `<strong>Safety warning</strong><p>We suspended ${e(label)} for possible use of a false identity or attempts to obtain money. Never send money or personal financial information to another member. <a href="https://consumer.ftc.gov/articles/what-know-about-romance-scams" target="_blank" rel="noopener noreferrer">How to avoid romance scams ↗</a></p>`
      : `<strong>Date cancelled</strong><p>Your date on ${e(new Date(Number(label)).toLocaleString('en-US',{timeZone:'America/New_York',weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'}))} is off. Please skip this meeting.</p>`;
    return `<div><div>${message}</div>${button('read-alert','Got it','secondary-button',`data-id="${e(id)}"`)}</div>`;
  }).join('');
}
