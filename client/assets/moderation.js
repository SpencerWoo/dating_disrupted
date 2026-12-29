const $=selector=>document.querySelector(selector);
const dialog=$('dialog'), list=$('#list'), panel=$('#detail');
const queues={open:'Open',resolved:'Resolved',suspended:'Suspended'};
const kind={report:'Safety report',dispute:'Date dispute',suspension:'Suspension'};
const labels={resolve:'Resolve case',reopen:'Reopen case',suspend:'Suspend account',restore:'Restore access'};
const results={resolve:'Case resolved.',reopen:'Case reopened.',suspend:'Account suspended.',restore:'Access restored.'};
const values={
  attendance:'Attendance',punctuality:'Arrival',cancellation:'Cancellation',notice:'Notice',
  'did-not-meet':'Didn’t meet','on-time':'On time','under-15':'Under 15 min late','15-30':'15–30 min late',
  'over-30':'Over 30 min late','prefer-not':'Declined to answer','day-of':'Same day','before-day':'Earlier',
  'after-start':'After the start',advance:'In advance',met:'Met',cancelled:'Cancelled',unknown:'Unknown',none:'None',
};
const date=(ms,short=false)=>new Date(ms).toLocaleString('en-US',{
  timeZone:'America/New_York',month:'short',day:'numeric',
  ...(!short&&{year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'}),
});
let queue='open',page=1,token,decision,requestId=0;
function node(tag,text,cls) {
  const el=document.createElement(tag);
  if(text!=null) el.textContent=text;
  if(cls) el.className=cls;
  return el;
}
function button(label,onClick,cls='') {
  const el=node('button',label,cls);
  el.type='button';
  el.addEventListener('click',onClick);
  return el;
}
function status(text,error=false) {
  $('#status').setAttribute('role',error?'alert':'status');
  $('#status').textContent=text;
}
const path=item=>'/api/admin/cases/'+item.type+'/'+encodeURIComponent(item.id);

async function request(url,body) {
  const response=await fetch(url,body?{
    method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':token},
    body:JSON.stringify(body),
  }:{cache:'no-store'});
  if(response.status===401 || (response.status===403 && !body)) {
    panel.replaceChildren();
    list.replaceChildren();
    location.replace(response.status===401?'/login':'/app');
    throw new Error('Access ended.');
  }
  const data=await response.json();
  if(!response.ok) throw new Error(data.error||'Please refresh and try again.');
  return data;
}
function render(item) {
  const members=item.members;
  const name=members[0].name;
  const title=item.type==='dispute'?name+' & '+members[1].name:name;
  const row=node('div',null,'row');
  row.append(node('span',kind[item.type],'flag'),node('time',date(item.createdAt)));
  panel.replaceChildren(row,node('h2',title));
  if(item.type==='report') {
    panel.append(node('p','Reported by '+members[1].name,'note'));
    const report=node('section');
    report.append(node('h3',item.reason),node('blockquote',item.details||'No additional details.'));
    panel.append(report);
  } else if(item.type==='dispute') {
    panel.append(node('p','Scheduled for '+date(item.startsAt),'note'));
    if(item.cancelledAt) panel.append(node('p','Cancellation recorded '+date(item.cancelledAt),'note'));
    for(const [index,member] of members.entries()) {
      const conflicts=item.conflicts.filter(f=>f.person===index);
      if(!conflicts.length) continue;
      const section=node('section'), table=node('table');
      section.append(node('h3','About '+member.name));
      const head=table.createTHead().insertRow();
      for(const text of ['Question',member.name+' said',members[1-index].name+' said']) head.append(node('th',text));
      const body=table.createTBody();
      for(const conflict of conflicts) {
        const tr=body.insertRow();
        for(const text of [conflict.key,conflict.self,conflict.other]) tr.insertCell().textContent=values[text]||'—';
      }
      section.append(table);
      panel.append(section);
    }
  } else {
    panel.append(node('p','Private reason','eyebrow'),node('p',item.reason,'reason'));
  }
  for(const member of members) {
    if(member.suspended && item.type!=='suspension')
      panel.append(node('p',member.name+' is suspended. Manage access in Suspended.','note'));
  }
  const actions=node('div',null,'actions');
  const action={open:'resolve',resolved:'reopen',suspended:'restore'}[item.status];
  actions.append(button(labels[action],()=>ask(item,action),'pill primary'));
  for(const member of members.filter(m=>m.canSuspend)) {
    actions.append(button('Suspend '+member.name,()=>ask(item,'suspend',member),'pill danger'));
  }
  panel.append(actions);
  if(item.history.length) {
    const history=node('section');
    history.append(node('h3','Private review history'));
    for(const entry of item.history) {
      const person=members.find(m=>m.id===entry.subjectId);
      const note=node('div',null,'history');
      note.append(node('strong',person?person.name+' suspended':results[entry.action]),
        node('time',date(entry.createdAt)),node('p',entry.reason,'reason'));
      if(entry.alerts!=null) note.append(node('p','Fraud alerts sent · '+entry.alerts,'note'));
      history.append(note);
    }
    panel.append(history);
  }
}
function ask(item,action,member=item.members[0]) {
  const effects={
    resolve:'Move this case to Resolved. The original report, any blocks and account access stay as they are.',
    reopen:'Return this case to the open queue for another review.',
    suspend:'This signs them out, hides their profile, closes connections and cancels upcoming dates. The case stays open.',
    restore:'They can sign in again. Previous connections and dates stay closed. Personal blocks still apply.',
  };
  decision={item,action,subjectId:member.id};
  $('#action').reset();
  $('#error').textContent='';
  $('#decision').textContent=action==='suspend'?'Suspend '+member.name+'?':
    action==='restore'?'Restore access for '+member.name+'?':labels[action]+'?';
  $('#effect').textContent=effects[action];
  $('#confirm').textContent=labels[action];
  $('#confirm').classList.toggle('danger',action==='suspend');
  $('#fraud-option').hidden=action!=='suspend';
  dialog.showModal();
  $('#reason').focus();
}
$('#cancel').onclick=()=>dialog.close();
dialog.oncancel=event=>{if($('#confirm').disabled) event.preventDefault();};
$('#action').onsubmit=async event=>{
  event.preventDefault();
  if($('#confirm').disabled) return;
  const {item,action,subjectId}=decision;
  const reason=$('#reason').value.trim();
  if(!reason) {$('#error').textContent='A private reason is required.';return;}
  $('#confirm').disabled=$('#cancel').disabled=true;
  try {
    const result=await request(path(item),{action,reason,subjectId,revision:item.revision,fraud:$('#fraud').checked});
    dialog.close();
    const text=results[action]+(result.alerts==null?'':' Fraud alerts sent · '+result.alerts+'.');
    await load(action==='suspend'?item:null,text);
  } catch(error) {
    $('#error').textContent=error.message;
  } finally {
    $('#confirm').disabled=$('#cancel').disabled=false;
  }
};
async function inspect(item,el,focus=false) {
  const id=++requestId;
  for(const b of list.children) b.removeAttribute('aria-current');
  el.setAttribute('aria-current','true');
  panel.hidden=false;
  panel.textContent='Opening case…';
  try {
    const data=await request(path(item));
    if(id!==requestId) return;
    render(data);
    if(focus) panel.focus();
  } catch(error) {
    if(id===requestId) panel.textContent=error.message;
  }
}
async function load(preferred=null,notice='') {
  const id=++requestId;
  panel.hidden=true;
  panel.replaceChildren();
  list.replaceChildren();
  $('#pages').replaceChildren();
  status('Loading cases…');
  try {
    const data=await request('/api/admin/cases?status='+queue+'&page='+page);
    if(id!==requestId) return;
    if(page>1&&page>data.pages) {page--;return load(preferred,notice);}
    token=data.csrfToken;
    $('#mode').textContent=data.testing?'Local test · Sample cases':'Private · Moderators';
    $('#queues').replaceChildren(...Object.entries(queues).map(([key,label])=>{
      const tab=button(label,()=>{queue=key;page=1;load();});
      if(key===queue) tab.setAttribute('aria-current','true');
      tab.append(node('span',data.counts[key]));
      return tab;
    }));
    for(const item of data.items) {
      const entry=button('',()=>{status('');inspect(item,entry,true);});
      const info=node('div',null,'row');
      info.append(node('span',kind[item.type],'eyebrow'),node('time',date(item.createdAt,true)));
      const title=item.type==='dispute'?item.firstName+' & '+item.secondName:item.firstName;
      entry.append(info,node('strong',title));
      list.append(entry);
    }
    if(data.pages>1) {
      const prev=button('Previous',()=>{page--;load();}),next=button('Next',()=>{page++;load();});
      prev.disabled=page===1;
      next.disabled=page===data.pages;
      $('#pages').append(prev,node('span',page+' / '+data.pages,'note'),next);
    }
    status(notice);
    if(!data.items.length) {
      list.append(node('p',queue==='suspended'?'No suspended accounts.':'No '+queues[queue].toLowerCase()+' cases.','note'));
      return;
    }
    const index=Math.max(0,data.items.findIndex(i=>i.type===preferred?.type && i.id===preferred?.id));
    await inspect(data.items[index],list.children[index]);
  } catch(error) {
    if(id===requestId) status(error.message,true);
  }
}
$('#refresh').onclick=()=>load();
window.addEventListener('pageshow',event=>{if(event.persisted) location.reload();});
load();
