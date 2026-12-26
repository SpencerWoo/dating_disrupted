const HOUR = 3_600_000;
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const dateText = (ms, options, timeZone = zone()) =>
  new Date(ms).toLocaleString(undefined, { timeZone, ...options });
const dayText = (ms, tz) => dateText(ms, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }, tz);
const timeText = (ms, tz) => dateText(ms, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }, tz);
const displayZone = d => d.assigned ? d.timeZone : zone();

function timeRange(d, timeZone = zone()) {
  const formatter = new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', year: 'numeric', weekday: 'short',
    hour: 'numeric', minute: '2-digit', timeZone, timeZoneName: 'short',
  });
  return formatter.formatRange(d.startsAt, d.endsAt);
}

// datetime-local stores wall time. Apply the offset at the selected instant.
function localValue(ms) {
  const time = new Date(ms);
  return new Date(ms - time.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

document.addEventListener('change', event => {
  const field = event.target;
  if (field.form?.id === 'feedback-form' && field.dataset.attendance) {
    const section = field.form.querySelector('[data-impressions]');
    const met = ['self', 'other'].every(key => field.form.elements[key + '-attendance'].value === 'met');
    section.hidden = !met;
    for (const group of section.querySelectorAll('fieldset')) group.disabled = !met;
    return;
  }
  if (field.form?.id !== 'date-form' || !['startsAt', 'endsAt'].includes(field.name)) return;
  const form = field.form;
  const { startsAt, endsAt } = form.elements;
  const start = Date.parse(startsAt.value);
  if (field === startsAt && Number.isFinite(start)) {
    endsAt.value = localValue(start + Number(form.dataset.duration));
  }
  const end = Date.parse(endsAt.value);
  for (const input of [startsAt, endsAt]) {
    const ms = Date.parse(input.value);
    input.setCustomValidity(Number.isFinite(ms) && input.value !== localValue(ms)
      ? 'Choose a valid local time outside the daylight saving change.' : '');
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || !endsAt.validity.valid) return;
  if (end <= start || end - start > 8 * HOUR) {
    endsAt.setCustomValidity('End the date after it starts and within eight hours.');
  } else {
    form.dataset.duration = end - start;
  }
});

const answers = {
  attendance: { met: 'Attended', cancelled: 'Canceled', 'did-not-meet': 'Did not attend', 'prefer-not': 'Prefer not to answer' },
  punctuality: { 'on-time': 'On time', 'under-15': 'Under 15 minutes late', '15-30': '15–30 minutes late', 'over-30': 'Over 30 minutes late', 'prefer-not': 'Prefer not to answer' },
  cancellation: { 'day-of': 'On the day of the date', 'before-day': 'Before the day', unknown: 'Not sure' },
  notice: { advance: 'Notice before the start', 'after-start': 'Notice after the start', none: 'No notice', unknown: 'Not sure' },
};

function attendanceFields(key, title) {
  function select(type, label) {
    const options = Object.entries(answers[type]).map(([value, name]) =>
      `<option value="${value}">${name}</option>`).join('');
    const attendance = type === 'attendance';
    const field = `<label>${label}
      <select name="${key}-${type}" ${attendance ? `data-attendance="${key}" required` : ''}>
        <option value="">Choose an answer</option>${options}
      </select></label>`;
    return attendance ? field : `<div class="conditional ${type}" data-for="${key}" hidden>${field}</div>`;
  }
  return `<fieldset>
    <legend>${title}</legend>
    ${select('attendance', 'Attendance')}
    ${select('punctuality', 'Arrival')}
    ${select('cancellation', 'When was it canceled?')}
    ${select('notice', key === 'self' ? 'Did you give notice?' : 'Did they give notice?')}
  </fieldset>`;
}

function attendanceSummary(row) {
  return Object.keys(answers).filter(key => row[key]).map(key => answers[key][row[key]]).join(' · ');
}

export function dateScreens({ state, e, link, button, empty, heading, connection, findDate, allDates }) {
  const missing = () => empty('Plan unavailable', 'Choose another date.', 'dates', 'Your dates');
  const incoming = d => d.status === 'proposed' && d.proposerId !== state.user.id;
  const active = d => !d.due && ['agreed', 'proposed'].includes(d.status);
  const partner = d => e(d.partnerName || 'your match');
  const safety = d => d.closed ? '' : button('safety', 'Block or report', 'plain-button',
    `data-person="${d.partnerId}" data-name="${partner(d)}"`);
  const calendar = d => `<span class="day-stamp" aria-hidden="true">
    <span>${e(dateText(d.startsAt, { month: 'short' }, displayZone(d)))}</span>${e(dateText(d.startsAt, { day: 'numeric' }, displayZone(d)))}</span>`;

  function status(d) {
    if (d.due && !d.submitted) return 'Feedback due';
    if (d.due && !d.bothSubmitted) return 'Feedback sent';
    if (d.status === 'withdrawn') return 'Withdrawn';
    if (d.cancelledBy) return 'Canceled';
    if (incoming(d)) return d.events.some(x => x.kind === 'countered') ? 'New suggestion' : 'Your turn';
    if (d.status === 'proposed') return 'Invite sent';
    if (d.status === 'agreed') return d.assigned ? 'Assigned' : 'Confirmed';
    return ({ completed: 'Feedback in', declined: 'Declined', expired: 'Expired', cancelled: 'Canceled' })[d.status] || e(d.status);
  }

  function dateRow(d) {
    const tz = displayZone(d);
    const sameDay = dayText(d.startsAt, tz) === dayText(d.endsAt, tz);
    return link('date/' + d.id, `
      ${calendar(d)}
      <span class="agenda-who">
        <strong>${partner(d)}</strong>
        <span>${e(d.activity)}</span>
      </span>
      <span class="agenda-when">
        <span>${e(sameDay ? dayText(d.startsAt, tz) + ' · ' + timeText(d.startsAt, tz) : timeRange(d, tz))}</span>
        <span>${e(d.place)}</span>
      </span>
      <span class="agenda-status">${status(d)}</span>
      <span class="agenda-arrow" aria-hidden="true">→</span>`, d.assigned && active(d) ? 'agenda-row assigned' : 'agenda-row');
  }

  function dates() {
    const items = allDates().sort((a, b) => a.startsAt - b.startsAt);
    if (!items.length) {
      return empty('No dates yet.', 'When you match, we’ll use your shared availability to pick a time and a public meeting spot.', 'discover', 'Discover people');
    }
    const sections = [
      ['On the calendar', items.filter(d => d.status === 'agreed' && !d.due)],
      ['Invitations to answer', items.filter(incoming)],
      ['Waiting for a reply', items.filter(d => d.status === 'proposed' && !incoming(d))],
      ['Past & closed', items.filter(d => !active(d)).reverse()],
    ];
    return heading('', 'Your <em>dates.</em>') +
      `<div class="date-agenda">${sections.filter(([, rows]) => rows.length).map(([title, rows]) => `
        <section><h2 class="eyebrow">${title}</h2>
        <div class="surface">${rows.map(dateRow).join('')}</div></section>`).join('')}</div>`;
  }

  function plan(id, counter = false) {
    const d = counter ? findDate(id) : null;
    if (counter && (!d || !incoming(d))) return missing();
    const match = connection(counter ? d.matchId : id);
    if (!match || match.stage !== 'matched') {
      return empty('Plan unavailable', 'Choose a current match to suggest another date.', 'matches', 'View connections');
    }
    const current = match.dates.find(active);
    if (!counter && current) {
      return empty('You already have a plan.', 'Open your current plan before making another one.', 'date/' + current.id, 'View plan');
    }

    if (!counter && !match.canPlan) return empty('Plan unavailable', 'Choose a current match.', 'matches', 'View connections');
    const suggestion = new Date();
    suggestion.setHours(18, 30, 0, 0);
    const reserved = allDates().filter(active);
    do {
      suggestion.setDate(suggestion.getDate() + 1);
    } while (reserved.some(slot => slot.startsAt < suggestion.getTime() + HOUR && slot.endsAt > suggestion.getTime()));
    const start = d?.startsAt ?? suggestion.getTime();
    const end = d?.endsAt ?? start + HOUR;
    const back = counter ? 'date/' + d.id : match.chatOpen ? 'chat/' + match.id : 'matches';
    const name = e(match.partner.displayName);
    return heading(counter ? 'Suggest a change' : 'Follow-up invitation', `A plan with <em>${name}.</em>`, '',
      link(back, counter ? '← Invitation' : match.chatOpen ? '← Chat' : '← Connections', 'plain-link')) +
      `<div class="date-columns">
        <form id="date-form" class="surface" data-match="${match.id}" data-duration="${end - start}"
          ${counter ? `data-counter="${d.id}"` : ''}>
          <div class="schedule-time">
            <div class="date-pair">
              <label>Starts<input name="startsAt" type="datetime-local" required min="${localValue(Date.now() + 60000)}" value="${localValue(start)}"></label>
              <label>Ends<input name="endsAt" type="datetime-local" required value="${localValue(end)}"></label>
            </div>
            <p class="fine-print">Your local time (${e(zone().replaceAll('_', ' '))}) · Up to 8 hours</p>
          </div>
          <label>A public place<input name="place" required maxlength="200" value="${e(d?.place)}" placeholder="Venue and neighborhood"></label>
          <label>The plan<textarea name="activity" required maxlength="500" rows="3"
            placeholder="Coffee and a walk through the park">${e(d?.activity ?? 'Coffee and a walk')}</textarea></label>
          <div class="plan-actions">
            <button type="submit" class="primary-button">${counter ? 'Send new proposal' : 'Send date invitation'} →</button>
            ${link(back, 'Cancel', 'secondary-button cancel-plan')}
          </div>
        </form>
        <aside class="date-note">
          <p class="eyebrow">${counter ? 'Original invitation' : 'Making plans'}</p>
          ${counter ? `<h2>${e(d.activity)}</h2><p>${e(d.place)}<br>${e(timeRange(d))}</p>
            <p>Your suggestion will replace this invitation. ${name} can accept, decline or suggest another plan.</p>`
          : `<h2>Pick a place you both know.</h2>
            <p>Include the address and a spot to meet. ${name} will see the invitation in their local time and can suggest a change.</p>`}
          <p>Once you both agree, you’ll each get a feedback request at the scheduled end time.</p>
        </aside>
      </div>`;
  }

  function dateActions(d) {
    const attr = `data-id="${d.id}"`;
    if (d.due) return link('feedback/' + d.id, d.submitted ? 'View your feedback' : 'Complete feedback');
    if (incoming(d)) return `<div class="button-row">
      ${button('respond', 'Accept date', 'primary-button', attr + ' data-response="accept"')}
      ${link('counter/' + d.id, 'Suggest a change', 'secondary-button')}
      ${button('respond', 'Decline', 'plain-button', attr + ' data-response="decline"')}
    </div>`;
    if (d.status === 'agreed') return `
      <details class="cancel-date">
        <summary>Cancel date</summary>
        <p>This will let ${partner(d)} know you’ve canceled. You’ll both still receive a feedback request at the original end time.</p>
        ${button('cancel', 'Cancel with notice', 'secondary-button', attr)}
      </details>
      ${state.testing && d.canAdvanceTestTime ? `<div class="test-time">
        ${connection(d.matchId)?.chatOpensAt && !connection(d.matchId)?.chatOpen ?
          button('chat-window','Advance test date to chat →','plain-button',attr):''}
        ${button('elapse', 'Advance test date to feedback →', 'plain-button', attr)}</div>` : ''}`;
    if (d.status === 'proposed') return `
      <p>Waiting for ${partner(d)} to reply.</p>
      <details class="cancel-date">
        <summary>Withdraw invitation</summary>
        <p>${partner(d)} will see that you’ve withdrawn your invitation. You can send a new one later.</p>
        ${button('cancel', 'Confirm withdrawal', 'secondary-button', attr)}
      </details>`;
    return '';
  }

  function datePage(id) {
    const d = findDate(id);
    if (!d) return missing();
    const action = d.status === 'withdrawn' ? 'withdrew the invitation' : 'canceled';
    const canceled = d.cancelledAt
      ? `<p>${d.cancelledBy === state.user.id ? 'You' : partner(d)} ${action} on ${e(dayText(d.cancelledAt))} at ${e(timeText(d.cancelledAt))}.</p>`
      : '';
    const assigned = d.assigned && active(d);
    const when = d.timeZone === zone() ? '' : d.assigned
      ? `<p class="fine-print">Your time · ${e(timeRange(d))}</p>`
      : `<p class="fine-print">In ${e(d.timeZone.replaceAll('_', ' '))} · ${e(timeRange(d, d.timeZone))}</p>`;
    const match = connection(d.matchId);
    const confirmed = d.status === 'agreed' && !d.closed && !d.due;
    const chatOpen = confirmed && match?.chatOpen && match.chatDateId === d.id;
    const opensAt = confirmed && match?.chatDateId === d.id && match.chatOpensAt;
    const headingText = incoming(d) ? 'Does this work for you?' : confirmed ? 'Your date is set.'
      : d.status === 'proposed' ? 'Invitation sent' : d.due ? 'After the date' : 'This plan has ended.';
    return heading(status(d), `You &amp; <em>${partner(d)}.</em>`, '', link('dates', 'All dates', 'plain-link')) +
      `<div class="date-columns">
        <article class="surface plan-card${assigned ? ' assigned' : ''}">
          <header>${calendar(d)}<h2>${e(d.activity)}</h2></header>
          <dl>
            <div><dt>${d.assigned ? 'New York time' : 'When'}</dt><dd>${e(timeRange(d, displayZone(d)))}${when}</dd></div>
            <div><dt>Where</dt><dd>${e(d.place)}</dd></div>
          </dl>
          ${chatOpen ? link('chat/' + d.matchId, 'Coordinate in chat →') : ''}
          ${canceled}${dateActions(d)}
        </article>
        <aside class="date-note">
          <h2>${headingText}</h2>
          ${assigned ? `<p>No reservation has been made.</p>
            ${d.venueUrl ? `<a class="plain-link" href="${e(d.venueUrl)}" target="_blank" rel="noopener noreferrer">Check venue hours ↗</a>` : ''}` : ''}
          ${incoming(d) ? '<p>Accept the invitation, or suggest a time and place that work better for you.</p>' : ''}
          ${chatOpen ? '<p>Chat is open until the date ends.</p>'
            : opensAt ? `<p>Chat opens ${e(dayText(opensAt, displayZone(d)))} at ${e(timeText(opensAt, displayZone(d)))}, one hour before your date.</p>` : ''}
          ${safety(d)}
        </aside>
      </div>`;
  }

  function submitted(d) {
    const f = d.myFeedback;
    const rows = [
      ['You', attendanceSummary(f.self)], [d.partnerName, attendanceSummary(f.other)],
      ['Accurate profile', f.accurate], ['Accurate age', f.ageAccurate || 'Not asked'],
      ['Accurate photo', f.photoAccurate || 'Not asked'],
      ['Glad you went', f.enjoyment], ['Traits you chose', f.traits?.join(' · ')],
      ['Respected boundaries · private', f.respectful],
      ['Meet again · private', f.chemistry], ['Your private notes', f.notes],
    ];
    const chatOpen = !d.closed && d.bothSubmitted && connection(d.matchId)?.chatOpen;
    const summary = d.closed ? 'This connection is closed.' : chatOpen
      ? 'You can chat again.' : 'You can keep using the app.';
    return heading('Your report', 'Feedback <em>saved.</em>', summary) +
      `<section class="surface plan-card saved-feedback">
        <h2>${partner(d)} · ${e(dayText(d.startsAt, displayZone(d)))}</h2>
        <dl>${rows.filter(([, v]) => v).map(([key, value]) =>
          `<div><dt>${e(key)}</dt><dd>${e(value)}</dd></div>`).join('')}</dl>
        <div class="button-row">
          ${chatOpen ? link('chat/' + d.matchId, 'Back to conversation') :
            state.testing && !d.closed ? '<a class="secondary-button" href="/testing">Switch test account</a>' : ''}
          ${link('dates', 'Your dates', 'plain-link')}
          ${link('me', 'Your record', 'plain-link')}
        </div>
      </section>`;
  }

  function feedback(id) {
    const d = findDate(id);
    if (!d) return missing();
    if (d.submitted) return submitted(d);
    if (!d.due) return empty('Feedback opens after the date.', 'Check back after the agreed end time.', 'date/' + d.id, 'View plan');
    const answer = (name, label) => `<label>${label}
      <select name="${name}" required>
        <option value="">Choose an answer</option><option>Yes</option><option>No</option><option>Prefer not to answer</option>
      </select></label>`;
    return heading(state.pendingFeedback.length > 1 ? `${state.pendingFeedback.length} reports remaining` : 'Date feedback',
      'How did <em>it go?</em>', d.closed ? 'Submit your report to continue. This connection will stay closed.' :
        'Submit your own report to continue.') +
      `<div class="date-columns">
        <form id="feedback-form" class="surface" data-id="${d.id}">
          <section>
            <h2>Who showed up?</h2>
            <p>Both people must confirm attendance for a date to count. Reports of lateness, cancellations and no-shows can affect public totals.</p>
            <div class="date-pair">
              ${attendanceFields('self', 'You')}
              ${attendanceFields('other', partner(d))}
            </div>
          </section>
          <section>
            <h2>How did the profile compare?</h2>
            <p>If both of you confirm you met, yes and no answers about the profile, age and photo count toward public accuracy totals. Choose “Prefer not to answer” if you’re unsure.</p>
            <div class="date-pair">
              ${answer('accurate', 'Was their profile accurate?')}
              ${answer('ageAccurate', 'Was their listed age accurate?')}
              ${answer('photoAccurate', 'Did their photo look like them?')}
            </div>
          </section>
          <section data-impressions hidden>
            <h2>What stood out?</h2>
            <p>Optional. Their profile shows an enjoyment score after 3 different people answer yes or no. A trait appears once 3 different people choose it. Individual answers stay private.</p>
            <fieldset class="date-options" disabled>
              <legend>Are you glad you went on this date?</legend>
              ${['Yes', 'No', 'Prefer not to answer'].map(option =>
                `<label><input type="radio" name="enjoyment" value="${option}">${option}</label>`
              ).join('')}
            </fieldset>
            <fieldset class="date-options" disabled>
              <legend>How would you describe them? Choose any that fit.</legend>
              ${['Warm', 'Funny', 'Charming', 'Intelligent', 'Curious', 'Thoughtful', 'Good listener', 'Easy to talk to'].map(trait =>
                `<label><input type="checkbox" name="traits" value="${trait}">${trait}</label>`
              ).join('')}
            </fieldset>
          </section>
          <section>
            <h2>How did you feel?</h2>
            <p>Your answers and notes stay private. Chat reopens if you both confirm you met, felt respected and would consider meeting again.</p>
            ${answer('respectful', 'Did they respect your boundaries?')}
            <fieldset class="date-options date-chemistry">
              <legend>Would you meet again?</legend>
              ${['Yes', 'Open to it', 'No', 'Prefer not to answer'].map(option =>
                `<label><input type="radio" required name="chemistry" value="${option}">${option}</label>`
              ).join('')}
            </fieldset>
            <label>Private notes (optional)<textarea name="notes" maxlength="1000" rows="2"></textarea></label>
          </section>
          <div class="button-row"><button type="submit" class="primary-button">Submit my feedback →</button>
            <span class="fine-print">Answers are final once sent.</span>
          </div>
        </form>
        <aside class="date-note">
          <p class="eyebrow">${e(dayText(d.startsAt, displayZone(d)))} · ${e(timeText(d.startsAt, displayZone(d)))}</p>
          <h2>With ${partner(d)}</h2>
          <p>${e(d.activity)} · ${e(d.place)}</p>
          ${d.cancelledAt ? `<p>This date was canceled on ${e(dayText(d.cancelledAt))} at ${e(timeText(d.cancelledAt))}.</p>` : ''}
          ${safety(d)}
        </aside>
      </div>`;
  }

  return { dates, datePage, plan, feedback };
}
