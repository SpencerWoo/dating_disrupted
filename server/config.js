import { loadMailConfig } from './mail.js';
import { resolve } from 'node:path';

export function loadConfig(env = process.env) {
  const port = Number(env.PORT || 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be between 1 and 65535.');
  }
  const trustProxyHops=Number(env.TRUST_PROXY_HOPS||0);
  if(![0,1].includes(trustProxyHops))throw new Error('TRUST_PROXY_HOPS must be 0 or 1.');
  const url = new URL(env.APP_URL || `http://localhost:${port}`);
  const production = env.NODE_ENV === 'production';
  if (production && env.ENABLE_TEST_ACCOUNTS === 'true') throw new Error('Test account login must be disabled in production.');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('APP_URL must be a plain HTTP(S) origin.');
  }
  if (production && url.protocol !== 'https:') {
    throw new Error('Production requires an HTTPS APP_URL.');
  }
  return {
    ...loadMailConfig(env),
    adminSubjects:(env.ADMIN_GOOGLE_SUBJECTS || '').split(',').map(item=>item.trim()).filter(Boolean),
    port,
    host: env.HOST || (production ? '0.0.0.0' : '127.0.0.1'),
    origin: url.origin,
    production,
    trustProxyHops,
    enableTestAccounts: !production && env.ENABLE_TEST_ACCOUNTS === 'true',
    databasePath: resolve(env.DATABASE_PATH || './data/dating-disrupted.sqlite'),
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: env.GOOGLE_CLIENT_SECRET || '',
    gmailOnly: env.GOOGLE_GMAIL_ONLY === 'true',
  };
}
