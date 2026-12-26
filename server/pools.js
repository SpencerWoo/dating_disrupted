import {civil, slots, startOf, zone} from './rounds.js';

// Public meeting points only. Selecting an event never books a table.
const diner={area:'Midtown',place:'Brooklyn Diner, 212 W 57th St, Manhattan',
  url:'https://www.brooklyndiner.com/location/brooklyn-diner-57th-street/'};
const villageCafe={area:'West Village',place:'The Elk, 128 Charles St, Manhattan',
  url:'https://www.theelknyc.com/contact-us'};
const brooklynDinner={area:'Park Slope',place:'Bareburger, 170 7th Ave, Brooklyn',
  url:'https://bareburger.com/locations/park-slope/'};
export const types=[
  {id:'coffee',label:'Coffee',hours:[10,13,14,15],area:'Gramercy',place:'Think Coffee, 280 3rd Ave, Manhattan',
    url:'https://thinkcoffee.com/pages/locations-catering'},
  {id:'brunch',label:'Brunch',hours:[10],...diner},
  {id:'walk',label:'Park walk',hours:[10,14],area:'Midtown',place:'Bryant Park, Sixth Ave entrance at W 41st St, Manhattan',
    url:'https://bryantpark.org/the-park/hours-and-directions'},
  {id:'museum',label:'Museum',hours:[14],area:'Midtown',place:'MoMA, 11 W 53rd St, Manhattan',
    url:'https://www.moma.org/visit/'},
  {id:'dinner',label:'Dinner',hours:[19],...diner},
  {id:'dessert',label:'Dessert',hours:[14,19],area:'Upper West Side',place:'Levain Bakery, 351 Amsterdam Ave, Manhattan',
    url:'https://levainbakery.com/pages/upper-west-side'},
  {id:'drinks',label:'Drinks & bites',hours:[19],only:'fri-19',area:'West Village',
    place:'Rosemary’s, 18 Greenwich Ave, Manhattan',url:'https://www.rosemarysnyc.com/west-village/'}
];

// A weekly lineup concentrates people into recurring events. Existing profiles
// keep their other compatible slots, which are also available in the editor.
const featured = new Set([
  'mon-19-dinner', 'wed-10-coffee', 'wed-19-dinner',
  'thu-19-dinner', 'thu-19-dessert', 'fri-19-dinner', 'fri-19-drinks',
  'sat-10-brunch', 'sat-10-coffee', 'sat-15-coffee',
  'sun-10-walk', 'sun-13-coffee', 'sun-14-museum'
]);
const locations = new Map([
  ['wed-19-dinner',brooklynDinner],['sat-15-coffee',villageCafe],['sun-13-coffee',villageCafe]
]);
const events = slots.flatMap(({id:slot})=>types
  .filter(t=>t.hours.includes(Number(slot.split('-')[1])) && (!t.only || t.only===slot))
  .map(t=>{
    const id=slot+'-'+t.id;
    const {area,place,url}=locations.get(id) || t;
    return {id,slot,type:t.id,label:t.label,area,place,url,featured:featured.has(id)};
  }));
const byId = new Map(events.map(event=>[event.id,event]));
export function assignedVenue(place) {
  const venue=events.find(item=>item.place===place);
  return venue ? {area:venue.area,venueUrl:venue.url} : {};
}

function isOpen(type,ms) {
  // Evening events can fall on the next UTC day. Use the venue’s local day.
  const date=new Date(civil(ms)), month=date.getUTCMonth()+1, day=date.getUTCDate();
  const christmas=month===12 && day===25;
  const thanksgiving=month===11 && day>=22 && day<=28 && date.getUTCDay()===4;
  if(type==='museum' && (christmas||thanksgiving)) return false;
  // https://levainbakery.com/pages/careers
  if(type==='dessert' && (christmas||thanksgiving||(month===1&&day===1))) return false;
  // https://www.rosemarysnyc.com/blog/christmas-eve-dinner-west-village/
  return !(type==='drinks' && christmas);
}

// Resolve each wall time once per week. Keep addresses server-side until assignment.
let cached;
function schedule(week) {
  if(cached?.week!==week) {
    const starts=new Map(slots.map(s=>[s.id,startOf(week,s.id)]));
    const items=events.map(({place,url,...item})=>{
      const startsAt=starts.get(item.slot);
      return {...item,startsAt,available:isOpen(item.type,startsAt)};
    });
    cached={week,items,byId:new Map(items.map(item=>[item.id,item]))};
  }
  return cached;
}
export const catalog={types:types.map(({id,label})=>({id,label})),slots,zone};
export const weeklyCatalog=week=>({...catalog,events:schedule(week).items});

// Old profiles chose times and activities separately. Treat exactly those
// combinations as opted in. Newly edited profiles pick each event individually.
export function eventRatings(profile) {
  if(profile?.eventRatings) return profile.eventRatings;
  if(!profile?.slots || !profile.dateTypes) return {};
  return Object.fromEntries(events.filter(o=>profile.slots.includes(o.slot) && profile.dateTypes[o.type]>0)
    .map(o=>[o.id,profile.dateTypes[o.type]]));
}
export function validateChoices(input,fail) {
  if(input.eventRatings!==undefined) {
    const ratings=input.eventRatings;
    if(!ratings||Array.isArray(ratings)||typeof ratings!=='object'||
       !Object.entries(ratings).every(([id,v])=>byId.has(id)&&Number.isInteger(v)&&v>=0&&v<=3))
      fail(400,'Choose events from the weekly schedule and rate each from Skip to Favorite.');
    const chosen=events.filter(o=>ratings[o.id]>0);
    if(!chosen.length) fail(400,'Choose at least one event you can attend.');
    return {
      slots:[...new Set(chosen.map(o=>o.slot))],
      dateTypes:Object.fromEntries(types.map(t=>[t.id,Math.max(0,...chosen.filter(o=>o.type===t.id).map(o=>ratings[o.id]))])),
      eventRatings:Object.fromEntries(chosen.map(o=>[o.id,ratings[o.id]]))
    };
  }
  const times=input.slots, ratings=input.dateTypes;
  if(!Array.isArray(times)||!times.length||times.length>slots.length||new Set(times).size!==times.length||
    !times.every(t=>slots.some(s=>s.id===t))) fail(400,'Choose one or more available weekly time slots.');
  if(!ratings || typeof ratings!=='object'||Array.isArray(ratings)||
     !Object.entries(ratings).every(([k,v])=>types.some(t=>t.id===k)&&Number.isInteger(v)&&v>=0&&v<=3))
    fail(400,'Rate dates using the activity list.');
  if(!Object.keys(eventRatings(input)).length)
    fail(400,'Choose at least one date type that fits your available hours.');
  return {
    slots:slots.filter(s=>times.includes(s.id)).map(s=>s.id),
    dateTypes:Object.fromEntries(types.map(t=>[t.id,ratings[t.id]??0]))
  };
}

export function compatible(a,b,week) {
  const left=eventRatings(a),right=eventRatings(b),calendar=schedule(week);
  const options=[];
  for(const [id,rating] of Object.entries(left)) {
    if(!right[id]) continue;
    const event=calendar.byId.get(id);
    if(!event?.available) continue;
    options.push({...event,place:byId.get(id).place,endsAt:event.startsAt+3600000,score:rating*right[id]});
  }
  return options.sort((x,y)=>y.score-x.score || x.startsAt-y.startsAt);
}

export function sharedOptions(options) {
  return options.map(({id,slot,type,label,area,startsAt})=>({id,slot,type,label,area,startsAt}))
    .sort((a,b)=>a.startsAt-b.startsAt || a.type.localeCompare(b.type));
}

export function eloGap(a,b) {
  return Math.abs(a.profileElo-b.profileElo)+Math.abs(a.reliabilityElo-b.reliabilityElo);
}
