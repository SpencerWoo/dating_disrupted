import { createMailer } from './mail.js';
import { loadConfig } from './config.js';
import { openDatabase } from './database.js';
import { createGoogleProvider } from './google.js';
import { createApp } from './app.js';
import { createDating } from './dating.js';
import { seedTestAccounts } from './seed.js';

const config = loadConfig();
// Keep database, journal, and temporary files private on multi-user hosts.
process.umask(0o077);
const store = openDatabase(config.databasePath);
store.prune();
const dating = createDating(store);
if(config.enableTestAccounts)seedTestAccounts(store, dating);
const app = createApp({ config, store, google: createGoogleProvider(config), dating });
const mailer=createMailer({store,config});
dating.sweep();
const server = app.listen(config.port, config.host, () => {
  console.log(`Dating Disrupted: ${config.origin}`);
  if(config.enableTestAccounts)console.log(`Local test accounts: ${config.origin}/testing`);
  if (!config.googleClientId || !config.googleClientSecret) {
    console.log('Google sign-in needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env. See README.md.');
  }
});
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${config.port} is already in use.` : 'Server failed to start.');
  store.close();
  process.exit(1);
});
const cleanup = setInterval(() => store.prune(), 60 * 60 * 1000);
cleanup.unref();
let dispatch;
function processDates() {
  try { dating.sweep(); }
  catch(error) { console.error('Feedback scheduler:',error.code||error.name); return; }
  if (!dispatch) dispatch=mailer.tick().catch(()=>console.error('Mail dispatch unavailable.')).finally(()=>{dispatch=null;});
}
const feedbackScheduler=setInterval(processDates,15000);
feedbackScheduler.unref();
function shutdown() {
  clearInterval(cleanup);
  clearInterval(feedbackScheduler);
  server.close(async () => { await dispatch; store.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
