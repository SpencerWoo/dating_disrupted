const intro = document.querySelector('#intro');
const message = document.querySelector('#login-status');
const errors = {
  suspended: 'Your account is suspended. You can still manage your data or contact support through our Privacy Policy.',
  restricted: 'This account cannot sign in. Contact support through our Privacy Policy.',
  'not-configured': 'Google sign-in is unavailable right now.',
  expired: 'Your sign-in attempt expired. Please try again.',
  cancelled: 'Sign-in canceled. You can try again whenever you’re ready.',
  failed: 'We couldn’t verify your Google account. Please try again.',
  'gmail-required': 'Please choose an account with a Gmail address.',
};

async function load() {
  try {
    const [config, session] = await Promise.all([fetch('/api/auth/config'), fetch('/api/me')]);
    if (session.ok) return location.replace('/app');
    if (!config.ok || session.status !== 401) throw new Error();
    const { googleEnabled, gmailOnly, testAccountsEnabled } = await config.json();
    document.querySelector('#google-signin').hidden = !googleEnabled;
    document.querySelector('#test-accounts-link').hidden = !testAccountsEnabled;
    const error = new URLSearchParams(location.search).get('error');
    document.querySelector('#restricted-access').hidden = error !== 'suspended';
    if (new URLSearchParams(location.search).get('deleted') === '1') message.textContent = 'Account deleted. You’ve been signed out everywhere.';
    if (Object.hasOwn(errors, error)) message.textContent = errors[error];
    const note = document.querySelector('#login-note');
    if (googleEnabled) {
      intro.textContent = 'Use your ' + (gmailOnly ? 'Gmail' : 'Google') + ' account to sign in or create a profile.';
      note.textContent = 'Your email stays private. Manage date emails in account settings.';
    } else if (testAccountsEnabled) {
      intro.textContent = 'Try matching, rank your picks and run a test draw with fictional profiles.';
      note.textContent = 'Local preview only. Google sign-in is unavailable here.';
    } else {
      intro.textContent = 'Google sign-in is temporarily unavailable. Please check back later.';
      message.textContent = '';
      document.querySelector('#retry').hidden = false;
    }
  } catch {
    intro.textContent = 'We couldn’t reach the server.';
    document.querySelector('#retry').hidden = false;
  }
}

load();
