import path from 'node:path';
import { createApp } from './app.js';
import { createAuth } from './auth.js';
import { createReader } from './openai.js';
import { createStore, loadSecret } from './store.js';

const env = process.env;
const fail = (message) => { console.error(message); process.exit(1); };

if ((env.APP_PASSWORD ?? '').length < 10) fail('Set APP_PASSWORD to at least 10 characters. See .env.example.');
if (!env.OPENAI_API_KEY) fail('Set OPENAI_API_KEY. See .env.example.');

const dataDir = path.resolve(env.DATA_DIR || 'data');
const host = env.HOST || '127.0.0.1';
const port = Number(env.PORT || 3080);

const server = createApp({
  // Safari drops Secure cookies on http://localhost. INSECURE_COOKIE=1 is for local development only.
  auth: createAuth({ password: env.APP_PASSWORD, secret: loadSecret(dataDir), secure: env.INSECURE_COOKIE !== '1' }),
  store: createStore(dataDir),
  readLabel: createReader({
    apiKey: env.OPENAI_API_KEY,
    model: env.OPENAI_MODEL || 'gpt-6.1-terra',
    effort: env.OPENAI_REASONING || 'medium',
    baseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
  }),
  maxScansPerDay: Number(env.MAX_SCANS_PER_DAY || 100),
});
server.listen(port, host, () => console.log(`Nutrition app on http://${host}:${port}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { server.close(() => process.exit(0)); server.closeAllConnections(); });
}
