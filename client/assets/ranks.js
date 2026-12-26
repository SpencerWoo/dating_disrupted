const slotTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short', month: 'short', day: 'numeric',
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
});

// A person can share several activities at one time, but gets one rank per slot.
function groupSlots(matches) {
  const slots = new Map();
  for (const match of matches) {
    for (const { slot, startsAt, type, label, area } of match.partner.shared || []) {
      if (!slots.has(slot)) {
        slots.set(slot, { slot, startsAt, people: new Map() });
      }
      const { people } = slots.get(slot);
      if (!people.has(match.id)) people.set(match.id, { match, activities: new Set() });
      people.get(match.id).activities.add((label || type) + ' · ' + area);
    }
  }
  return [...slots.values()].sort((a, b) => a.startsAt - b.startsAt);
}

export function ranking({ state, e, link, avatar, button }) {
  const mutual = state.matches.filter(match => match.stage === 'eligible');
  const slots = groupSlots(mutual);
  if (!slots.length) {
    return mutual.length
      ? `<section class="surface empty"><h2>No shared times.</h2>
        <p>Check your availability and date preferences to find a time that works for both of you.</p>
        ${link('onboarding', 'Edit profile')}</section>`
      : `<section class="surface empty"><h2>No mutual interest yet.</h2>
        <p>When you both choose to meet after seeing each other’s photos, you can rank your choices here.</p>
        ${link('discover', 'Discover people')}</section>`;
  }

  function renderSlot({ slot, startsAt, people }) {
    const picks = (state.ranks?.[slot] || []).filter(id => people.has(id));
    const remaining = [...people.keys()].filter(id => !picks.includes(id))
      .sort((a, b) => people.get(a).match.partner.displayName.localeCompare(people.get(b).match.partner.displayName));
    const full = picks.length >= 3;

    function row(id, index) {
      const { match, activities } = people.get(id);
      const person = match.partner;
      const name = e(person.displayName);
      const rank = index < picks.length ? index + 1 : 0;
      const profile = link('photos/' + person.id, `
          ${avatar(person)}
          <span><strong>${name}</strong>
          <small>${[...activities].map(e).join('<br>')}</small></span>`, 'rank-person');
      function control(move, text, hint, disabled = false) {
        return button('rank', text, 'rank-button rank-' + move,
          `data-slot="${e(slot)}" data-id="${e(id)}" data-move="${move}"
           aria-label="${hint}" title="${hint}"${disabled ? ' disabled' : ''}`);
      }
      return `<li class="rank-row">
        <span class="rank-number">${rank ? '#' + rank : ''}</span>
        ${profile}
        <div class="rank-controls">
          ${rank ? `
            ${control('up', '↑', 'Move ' + name + ' up', rank === 1)}
            ${control('down', '↓', 'Move ' + name + ' down', rank === picks.length)}
            ${control('remove', '×', 'Remove ' + name + ' from your ranking')}`
          : control('add', '+ Rank', 'Rank ' + name, full)}
        </div>
      </li>`;
    }

    return `<section class="surface rank-slot" aria-labelledby="rank-${e(slot)}">
      <header>
        <h2 id="rank-${e(slot)}">${e(slotTime.format(startsAt))}</h2>
        <span>${picks.length} / 3 ranked</span>
      </header>
      <ul>${[...picks, ...remaining].map(row).join('')}</ul>
      ${full && remaining.length ? '<p class="fine-print">Remove a pick to rank someone else at this time.</p>' : ''}
    </section>`;
  }

  return `<div class="rank-intro">
      <h2>Who would you like to meet?</h2>
      <p>Privately rank up to three people per slot. Mutual picks come first, then combined rankings. Unranked people stay eligible. You can have one date per slot.</p>
    </div>
    <div class="rank-slots">${slots.map(renderSlot).join('')}</div>`;
}
