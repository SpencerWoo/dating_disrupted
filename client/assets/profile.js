const statusMessage = document.querySelector('#profile-status');
const controls = document.querySelector('#controls');
const discovery = document.querySelector('#discovery');
const blockedList = document.querySelector('#blocked-list');
let token, paused, busy = false;

async function request(path, body) {
  const response = await fetch(path, body && {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
    body: JSON.stringify(body),
  });
  if (response.status === 401 || response.status === 423) {
    location.replace(response.status === 401 ? '/login' : '/app');
    throw new Error('Redirecting…');
  }
  if (response.status === 204) return;
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Please try again.');
  return data;
}

function showDiscovery(value) {
  paused = value;
  discovery.textContent = paused ? 'Resume discovery' : 'Pause discovery';
  document.querySelector('#discovery-state').textContent = paused
    ? 'You’re hidden from new people and won’t receive new assignments. Existing dates and chats stay open.'
    : 'Pause to hide your profile and stop new assignments. Existing dates and chats stay open.';
}

function updateBlockedNote() {
  document.querySelector('#blocked-note').textContent = blockedList.childElementCount
    ? 'Unblocking won’t restore old conversations.'
    : 'You haven’t blocked anyone.';
}

function showBlocked({ id, displayName }) {
  const row = document.createElement('li');
  const unblock = document.createElement('button');
  const name = document.createElement('span');
  name.textContent = displayName;
  unblock.type = 'button';
  unblock.textContent = 'Unblock';
  unblock.className = 'pill';
  unblock.setAttribute('aria-label', 'Unblock ' + displayName);
  unblock.addEventListener('click', () => change(async () => {
    await request('/api/people/' + encodeURIComponent(id) + '/unblock', {});
    row.remove();
    updateBlockedNote();
    statusMessage.textContent = displayName + ' unblocked.';
  }));
  row.append(name, unblock);
  blockedList.append(row);
}

async function change(callback) {
  if (busy) return;
  busy = true;
  statusMessage.textContent = '';
  const buttons = controls.querySelectorAll('button');
  buttons.forEach(button => { button.disabled = true; });
  try {
    await callback();
  } catch (error) {
    statusMessage.textContent = error.message;
  } finally {
    buttons.forEach(button => { button.disabled = false; });
    busy = false;
  }
}

discovery.addEventListener('click', () => change(async () => {
  await request('/api/discovery', { paused: !paused });
  showDiscovery(!paused);
  statusMessage.textContent = paused ? 'Discovery paused.' : 'Discovery resumed.';
}));

document.querySelector('#logout').addEventListener('click', () => change(async () => {
  await request('/auth/logout', {});
  location.replace('/login');
}));

async function load() {
  try {
    const state = await request('/api/state');
    if (state.pendingFeedback.length) return location.replace('/app');
    token = state.csrfToken;
    document.querySelector('#account-name').textContent = state.profile.displayName || 'Your profile';
    document.querySelector('#account-email').textContent = state.user.email;
    document.querySelector('#switch').hidden = !state.testing;
    if (!state.profile.completed) document.querySelector('#edit').textContent = 'Finish profile';
    showDiscovery(state.paused);
    blockedList.replaceChildren();
    state.blocked.forEach(showBlocked);
    updateBlockedNote();
    statusMessage.textContent = '';
    controls.hidden = false;
  } catch {
    statusMessage.textContent = 'Couldn’t load your account. Refresh to try again.';
  }
}

window.addEventListener('pageshow', load);
window.addEventListener('pagehide', () => { controls.hidden = true; });
