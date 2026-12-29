const list = document.querySelector('#test-account-list');
const message = document.querySelector('#test-status');
const search = document.querySelector('#test-search');
const group = document.querySelector('#test-group');
const count = document.querySelector('#test-count');
const starters = ['Alex', 'Maya', 'Jordan', 'Winter', 'Theo', 'Sofia'];
let accounts = [];
let switching = false;

async function selectAccount(account, button) {
  if (switching) return;
  switching = true;
  button.disabled = true;
  message.textContent = '';
  try {
    const response = await fetch('/dev/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: account.id }),
    });
    if (response.status === 403) throw new Error('This test account is suspended. Choose Alex to review suspensions in Account settings.');
    if (response.status === 429) throw new Error('Too many sign-ins. Try again in 15 minutes.');
    if (!response.ok) throw new Error('Couldn’t select this test account. Please try again.');
    location.assign('/app');
  } catch (error) {
    message.textContent = error.message;
    message.scrollIntoView({ block: 'nearest' });
    button.disabled = false;
    switching = false;
  }
}

function render() {
  const query = search.value.trim().toLowerCase();
  const visible = accounts.filter(a =>
    (!group.value || a.group === group.value) &&
    [a.name, a.email, a.scenario, a.group].join(' ').toLowerCase().includes(query)
  );
  count.textContent = visible.length + ' of ' + accounts.length;
  list.replaceChildren();
  for (const account of visible) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'test-account-button';
    button.setAttribute('aria-label', 'Continue as ' + account.name);
    const label = document.createElement('span');
    label.className = 'eyebrow';
    label.textContent = account.group;
    const title = document.createElement('strong');
    title.textContent = account.name;
    const description = document.createElement('span');
    description.id = 'scenario-' + account.id;
    description.className = 'description';
    description.textContent = account.scenario;
    button.setAttribute('aria-describedby', description.id);
    button.addEventListener('click', () => selectAccount(account, button));
    button.append(label, title, description);
    list.append(button);
  }
  if (!visible.length) list.textContent = 'No matches. Try a different name or scenario.';
}

async function load() {
  try {
    const response = await fetch('/dev/accounts');
    if (!response.ok) throw new Error('Local test accounts are unavailable.');
    ({ accounts } = await response.json());
    const rank = account => starters.includes(account.name) ? starters.indexOf(account.name) : starters.length;
    accounts.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    for (const name of [...new Set(accounts.map(a => a.group))].sort()) {
      group.add(new Option(name, name));
    }
    search.addEventListener('input', render);
    group.addEventListener('change', render);
    render();
  } catch (error) {
    message.textContent = error.message;
    count.textContent = '';
  }
}

window.addEventListener('pageshow', event => {
  if (event.persisted) {
    switching = false;
    render();
  }
});
load();
