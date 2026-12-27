import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { createAuth } from '../server/auth.js';
import { createReader, normalize } from '../server/openai.js';
import { createStore, loadSecret } from '../server/store.js';
import { LABEL_SCHEMA } from '../server/schema.js';
import { biscuits } from './fixture.js';

const PASSWORD = 'correct horse battery';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]);
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)));

async function setup(t, reply = () => ({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(biscuits()) }] }] })) {
  const dir = mkdtempSync(path.join(tmpdir(), 'nutrition-'));
  const requests = [];
  const openai = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({ headers: req.headers, body: JSON.parse(raw) });
    const answer = reply();
    res.writeHead(answer.http ?? 200).end(JSON.stringify(answer));
  });
  const baseUrl = await listen(openai);
  const app = createApp({
    auth: createAuth({ password: PASSWORD, secret: loadSecret(dir) }), store: createStore(dir), maxScansPerDay: 3,
    readLabel: createReader({ apiKey: 'test-key', model: 'gpt-6.1-terra', effort: 'medium', baseUrl }),
  });
  const url = await listen(app);
  t.after(() => { for (const s of [app, openai]) { s.close(); s.closeAllConnections(); } rmSync(dir, { recursive: true }); });
  const login = async (password = PASSWORD, headers = {}) => fetch(`${url}/api/login`, { method: 'POST', headers, body: JSON.stringify({ password }) });
  const cookie = async () => (await login()).headers.get('set-cookie').split(';')[0];
  const finish = async (id, headers) => {
    for (;;) {
      const job = await (await fetch(`${url}/api/scans/${id}`, { headers })).json();
      if (job.status !== 'working') return job;
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  return { url, login, cookie, requests, finish };
}

test('nothing but login works without a session', async (t) => {
  const { url, requests } = await setup(t);
  const id = '00000000-0000-0000-0000-000000000000';
  for (const [method, route] of [['GET', 'session'], ['POST', 'scans'], ['GET', `scans/${id}`], ['GET', 'labels'], ['GET', `labels/${id}`], ['PATCH', `labels/${id}`], ['DELETE', `labels/${id}`]]) {
    const response = await fetch(`${url}/api/${route}`, { method, body: method === 'GET' ? undefined : JPEG, headers: { cookie: 'nf_session=1.abc.forged' } });
    assert.equal(response.status, 401, `${method} ${route}`);
  }
  assert.equal(requests.length, 0);
});

test('login sets a protected long-lived cookie and slows guessing per address', async (t) => {
  const { login } = await setup(t);
  assert.match((await login()).headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Max-Age=34560000; Secure/);
  const from = { 'x-forwarded-for': '203.0.113.9' };
  for (let i = 0; i < 8; i++) assert.equal((await login('wrong', from)).status, 401);
  assert.equal((await login(PASSWORD, from)).status, 429);
  assert.equal((await login(PASSWORD, { 'x-forwarded-for': '203.0.113.10' })).status, 200);
});

test('changing the password ends existing sessions', () => {
  const before = createAuth({ password: PASSWORD, secret: 's' });
  const token = before.login('ip', PASSWORD).setCookie.split(';')[0];
  assert.equal(before.check(token), true);
  assert.equal(createAuth({ password: 'another password', secret: 's' }).check(token), false);
});

test('scans, stores, renames and deletes a label', async (t) => {
  const { url, cookie, requests, finish } = await setup(t);
  const headers = { cookie: await cookie() };
  const { id } = await (await fetch(`${url}/api/scans`, { method: 'POST', headers, body: JPEG })).json();
  assert.deepEqual(await finish(id, headers), { status: 'done' });

  const [{ body, headers: sent }] = requests;
  assert.equal(sent.authorization, 'Bearer test-key');
  assert.deepEqual([body.model, body.reasoning.effort, body.store, body.text.format.strict], ['gpt-6.1-terra', 'medium', false, true]);
  assert.match(body.input[0].content[1].image_url, /^data:image\/jpeg;base64,/);

  await fetch(`${url}/api/labels/${id}`, { method: 'PATCH', headers, body: JSON.stringify({ name: '  Cookies ' }) });
  const list = await (await fetch(`${url}/api/labels`, { headers })).json();
  assert.deepEqual([list.length, list[0].name, list[0].color], [1, 'Cookies', '#C8102E']);
  await fetch(`${url}/api/labels/${id}`, { method: 'DELETE', headers });
  assert.equal((await fetch(`${url}/api/labels/${id}`, { headers })).status, 404);
});

test('explains failed scans, rejects other files and enforces the daily limit', async (t) => {
  const { url, cookie, finish } = await setup(t, () => ({ http: 400, error: 'secret detail' }));
  const headers = { cookie: await cookie() };
  const post = (body) => fetch(`${url}/api/scans`, { method: 'POST', headers, body });
  assert.equal((await post('<svg>not a photo</svg>')).status, 415);
  assert.equal((await post(Buffer.alloc(9 * 1024 * 1024, 1)).catch(() => ({ status: 413 }))).status, 413);
  for (let i = 0; i < 3; i++) {
    const job = await finish((await (await post(JPEG)).json()).id, headers);
    assert.equal(job.status, 'failed');
    assert.doesNotMatch(job.error, /secret/);
  }
  assert.equal((await post(JPEG)).status, 429);
});

test('serves the app but not files outside it', async (t) => {
  const { url } = await setup(t);
  assert.equal((await fetch(`${url}/`)).status, 200);
  assert.equal((await fetch(`${url}/vendor/archivo/archivo-latin-wdth-normal.woff2`)).status, 200);
  for (const file of ['/..%2fpackage.json', '/%2e%2e/server/app.js', '/vendor/tesseract/..%2f..%2f..%2fpackage.json', '/.env', '/%zz']) {
    assert.ok([400, 404].includes((await fetch(url + file)).status), file);
  }
});

test('normalize pads short rows, fixes colours and reports unreadable photos', () => {
  const label = biscuits();
  label.rows[1].cells.pop();
  label.style.package_color = 'red;}';
  const fixed = normalize(label);
  assert.equal(fixed.rows[1].cells.length, 2);
  assert.equal(fixed.style.package_color, '#9FB4AA');
  assert.throws(() => normalize({ ...label, status: 'unreadable', problem: 'The salt row is cut off.' }), /salt row/);
});

test('the schema meets the strict mode rules', () => {
  (function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (node.properties) {
      assert.equal(node.additionalProperties, false);
      assert.deepEqual(node.required, Object.keys(node.properties));
    }
    Object.values(node).forEach(walk);
  })(LABEL_SCHEMA);
});
