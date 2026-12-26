import { eventArt } from './event-art.js';

const zone = 'America/New_York';
const day = new Intl.DateTimeFormat('en-US', {
  timeZone:zone, weekday:'short', month:'short', day:'numeric'
});
const clock = new Intl.DateTimeFormat('en-US', {
  timeZone:zone, hour:'numeric', minute:'2-digit'
});

function eventRow({ type, label, area, startsAt }) {
  const row = document.createElement('li');
  // Only our local SVGs use markup. Treat all schedule copy as plain text.
  row.innerHTML = eventArt(type);
  const info = document.createElement('div');
  const name = document.createElement('strong');
  const place = document.createElement('span');
  name.textContent = label;
  place.textContent = area;
  info.append(name, place);
  const time = document.createElement('time');
  time.dateTime = new Date(startsAt).toISOString();
  time.textContent = day.format(startsAt);
  const hour = document.createElement('span');
  hour.textContent = clock.format(startsAt) + ' ET';
  time.append(hour);
  row.append(info, time);
  return row;
}

async function showLineup() {
  const response = await fetch('/api/events');
  if (!response.ok) return;
  const { cutoff, events } = await response.json();
  if (!events.length || !Number.isFinite(cutoff)) return;

  // Preview a mix of activities while preserving the weekly calendar order.
  const types = new Set();
  const rows = events.map(event => {
    const row = eventRow(event);
    row.hidden = types.has(event.type) || types.size >= 5;
    types.add(event.type);
    return row;
  });
  const extra = rows.filter(row => row.hidden);
  const toggle = document.getElementById('more-events');
  document.getElementById('event-cutoff').textContent =
    'Choose by ' + day.format(cutoff) + ' at ' + clock.format(cutoff) + ' ET.';
  document.getElementById('weekly-events').replaceChildren(...rows);
  document.getElementById('event-examples').hidden = true;
  if (!extra.length) return;
  toggle.hidden = false;
  toggle.addEventListener('click', () => {
    const expand = toggle.getAttribute('aria-expanded') === 'false';
    for (const row of extra) row.hidden = !expand;
    toggle.setAttribute('aria-expanded', String(expand));
    toggle.textContent = expand ? 'Show fewer events' : 'See full week';
  });
}

showLineup().catch(() => {
  // Keep the recurring examples and weekly cutoff if the service is unavailable.
});
