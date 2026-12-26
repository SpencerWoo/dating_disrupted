import { eventArt } from './event-art.js';

// Decode before upload and send only a freshly rendered image, without the
// original file's EXIF data (including camera model or location).
export async function preparePhoto(file) {
  if (!file?.size || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Choose a JPEG, PNG, or WebP photo.');
  }
  let image;
  try {
    image = await createImageBitmap(file);
  } catch {
    throw new Error('We couldn’t read that photo. Try a different image.');
  }
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1440 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(scale * image.width));
    canvas.height = Math.max(1, Math.round(scale * image.height));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Unable to process your photo in this browser.');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.9, 0.8, 0.65, 0.5]) {
      const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (jpeg?.type === 'image/jpeg' && jpeg.size && jpeg.size < 2 * 1024 * 1024) return jpeg;
    }
    throw new Error('We couldn’t shrink that photo to 2 MB. Try a smaller image.');
  } finally {
    image.close();
  }
}

const ratings = ['Skip', 'Open', 'Interested', 'Favorite'];
const nyc = { timeZone: 'America/New_York' };
const weekday = new Intl.DateTimeFormat('en-US', { ...nyc, weekday: 'long' });
const eventTime = new Intl.DateTimeFormat('en-US', { ...nyc, weekday: 'short', hour: 'numeric', minute: '2-digit' });

function choiceCount(count) {
  return count === 1 ? '1 event selected' : count + ' events selected';
}

function dateChoices(catalog, profile, e) {
  const selected = profile.eventRatings || {};
  const main = [];
  const more = new Map();
  for (const item of catalog.events) {
    const day = weekday.format(item.startsAt);
    if (item.featured || selected[item.id]) main.push(item);
    else {
      if (!more.has(day)) more.set(day, []);
      more.get(day).push(item);
    }
  }

  function row(item) {
    const choice = selected[item.id] || 0;
    const when = eventTime.format(item.startsAt).replace(':00', '');
    return `<label class="event-choice">
      ${eventArt(item.type)}
      <span>
        <span class="event-label">${e(item.label)}</span>
        <span class="event-info">${when} · ${e(item.area)}</span>
        ${item.available ? '' : '<span class="event-off">Off this week</span>'}
      </span>
      <select data-event="${e(item.id)}">
        ${ratings.map((label, i) => `<option value="${i}"${choice === i ? ' selected' : ''}>${label}</option>`).join('')}
      </select>
    </label>`;
  }
  return `<div class="event-picker">
    <div class="picker-heading">
      <p>Choose <strong>Open</strong> or higher for events you can attend weekly. All times are in New York.</p>
      <span role="status" class="picker-count">${choiceCount(main.filter(item => selected[item.id]).length)}</span>
    </div>
    <div class="event-grid">${main.map(row).join('')}</div>
    ${more.size ? `<details class="more-events">
      <summary>More times and activities</summary>
      ${[...more].map(([day, items]) => `<details>
        <summary>${day} <span>· ${items.length} more</span></summary>
        <div class="event-grid">${items.map(row).join('')}</div>
      </details>`).join('')}
    </details>` : ''}
    <p class="fine-print">Every Thursday at 6 pm ET, we pair mutual picks for next week. You can get one date per time slot. Chat opens one hour before your confirmed date.</p>
  </div>`;
}

export function readChoices(form, validate = true) {
  const choices = [...form.querySelectorAll('select[data-event]')];
  const selected = choices.filter(input => Number(input.value) > 0);
  if (validate && !selected.length) {
    choices[0]?.focus();
    throw new Error('Choose Open, Interested, or Favorite for at least one event.');
  }
  return { eventRatings: Object.fromEntries(selected.map(input => [input.dataset.event, Number(input.value)])) };
}

if (typeof document !== 'undefined') {
  document.addEventListener('change', event => {
    const input = event.target;
    if (input.form?.id !== 'onboarding-form' || !input.matches('select[data-event]')) return;
    const { eventRatings } = readChoices(input.form, false);
    input.form.querySelector('.picker-count').textContent = choiceCount(Object.keys(eventRatings).length);
  });
}

function photoField(state, photoURLs, e) {
  const saved = state.profile.photoCount ?? (state.profile.hasPhoto ? 1 : 0);
  const previews = photoURLs?.length ? photoURLs : Array.from({ length: saved },
    (_, i) => `/api/people/${state.user.id}/photo?index=${i}`);
  return `<div class="photo-field">
    <div class="photo-controls">
      <label class="photo-picker secondary-button">${previews.length ? 'Replace photos' : 'Choose photos'}
        <input type="file" id="profile-photo" multiple accept="image/jpeg,image/png,image/webp"
          aria-describedby="photo-count photo-note"${previews.length ? '' : ' required'}>
      </label>
      <span id="photo-count" role="status">${previews.length} of 5 photos${photoURLs?.length ? ' ready to save' : ''}</span>
    </div>
    ${previews.length ? `<div class="photo-previews">
      ${previews.map((url, i) => `<img src="${e(url)}" alt="${i ? 'Your profile photo ' + (i + 1) : 'Your main profile photo'}">`).join('')}
    </div>` : ''}
    <p class="fine-print" id="photo-note">Select 1–5 photos together (JPEG, PNG or WebP). Only the count is visible until you both like each other’s profiles.</p>
  </div>`;
}

export function profileEditor({ state, draft, step, e, button, heading, photoURLs }) {
  const profile = draft || state.profile;
  const eventsOnly = step === 2 && state.profile.completed && location.hash === '#onboarding/times';
  const options = (name, values, labels = {}) => {
    const current = profile[name];
    if (current && !values.includes(current)) values.push(current);
    return values.map(value => `<option value="${e(value)}"${value === current ? ' selected' : ''}>${
      e(Object.hasOwn(labels, value) ? labels[value] : value)
    }</option>`).join('');
  };

  const titles = ['The <em>basics.</em>', 'In your <em>words.</em>', 'Your <em>weekly events.</em>'];
  const fields = [
    `<div class="pair">
      <label>First name<input name="displayName" required maxlength="80" autocomplete="given-name" value="${e(profile.displayName)}"></label>
      <label>Age<input name="age" required type="number" min="18" max="120" inputmode="numeric" value="${e(profile.age || '')}"></label>
    </div>
    <div class="pair">
      <label>Gender<select required name="gender">
        <option value="" disabled${profile.gender ? '' : ' selected'}>Choose one</option>
        ${options('gender', ['Women', 'Men', 'Nonbinary'], { Women: 'Woman', Men: 'Man' })}
      </select></label>
      <label>I’d like to meet<select required name="seeking">${options('seeking', ['Everyone', 'Women', 'Men'])}</select></label>
    </div>
    <div class="pair">
      <label>Pronouns <span class="fine-print">(optional)</span>
        <input name="pronouns" maxlength="40" value="${e(profile.pronouns)}">
      </label>
      <label>City or neighborhood<input name="city" required maxlength="120" value="${e(profile.city)}"></label>
    </div>`,

    `<label>A little about you
      <textarea name="bio" required maxlength="2000" rows="4" placeholder="What’s a day you’d love to share with someone?">${e(profile.bio)}</textarea>
    </label>
    <label>Your interests
      <input name="interests" required maxlength="500" value="${e(profile.interests)}" placeholder="Bookshops, hiking, live music">
    </label>
    <label>What are you looking for?
      <textarea name="lookingFor" required maxlength="500" rows="3">${e(profile.lookingFor)}</textarea>
    </label>`,

    step === 2 && !eventsOnly ? photoField(state, photoURLs, e) : ''
  ];

  const cancel = state.profile.completed
    ? `<a class="plain-link" href="#${eventsOnly ? 'discover' : 'me'}">Cancel edits</a>`
    : '';
  const submit = eventsOnly ? 'Save events' : step === 2 ? 'Save my profile' : 'Continue →';
  return `<div class="editor${step === 2 ? ' date-editor' : ''}">
    ${heading(eventsOnly ? 'New York City' : `Step ${step + 1} of 3`, titles[step], '', cancel)}
    <form id="onboarding-form" class="surface">
      ${eventsOnly ? '' : `<div class="editor-progress" aria-hidden="true">
        ${titles.map((_, index) => `<span class="${index <= step ? 'filled' : ''}"></span>`).join('')}
      </div>`}
      ${step === 2 ? dateChoices(state.catalog, profile, e) : ''}
      ${eventsOnly ? '' : fields[step]}
      <div class="button-row">
        ${step && !eventsOnly ? button('back-step', '← Back', 'plain-button') : ''}
        <button type="submit" class="primary-button">${submit}</button>
      </div>
    </form>
  </div>`;
}
