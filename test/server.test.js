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
import { expandLabel, findProblems, parseCell, partialLabel } from '../server/label.js';
import { servingOptions, toUsLabel } from '../public/js/facts.js';
import { biscuits, biscuitsAnswer } from './fixture.js';

const PASSWORD = 'correct horse battery';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]);
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)));

/** What OpenAI streams for an answer, cut into small pieces. */
const answerWith = (answer) => {
  const text = JSON.stringify(answer);
  return { events: [
    ...text.match(/.{1,40}/gs).map((delta) => ({ type: 'response.output_text.delta', delta })),
    { type: 'response.completed', response: { status: 'completed', output: [{ content: [{ type: 'output_text', text }] }], usage: { output_tokens: 9 } } },
  ] };
};
const misread = () => {
  const answer = biscuitsAnswer();
  answer.rows[2].cells[0] = '80 g'; // saturates above fat
  return answer;
};

async function setup(t, reply = () => answerWith(biscuitsAnswer()), effort = 'low') {
  const dir = mkdtempSync(path.join(tmpdir(), 'nutrition-'));
  const requests = [];
  const openai = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({ headers: req.headers, body: JSON.parse(raw) });
    const answer = await reply(requests.length);
    if (!answer.events) return res.writeHead(answer.http ?? 200).end(JSON.stringify(answer));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of answer.events) {
      if (event.wait) await event.wait;
      else res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    }
    res.end();
  });
  const baseUrl = await listen(openai);
  const app = createApp({
    auth: createAuth({ password: PASSWORD, secret: loadSecret(dir) }), store: createStore(dir), maxScansPerDay: 3,
    readLabel: createReader({ apiKey: 'test-key', model: 'gpt-6.1-terra', effort, baseUrl }),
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
  assert.deepEqual([body.model, body.reasoning.effort, body.store, body.text.format.strict], ['gpt-6.1-terra', 'low', false, true]);
  assert.match(body.input[0].content[1].image_url, /^data:image\/jpeg;base64,/);
  assert.equal(requests.length, 1);

  await fetch(`${url}/api/labels/${id}`, { method: 'PATCH', headers, body: JSON.stringify({ name: '  Cookies ' }) });
  const list = await (await fetch(`${url}/api/labels`, { headers })).json();
  assert.deepEqual([list.length, list[0].name, list[0].color], [1, 'Cookies', '#C8102E']);
  await fetch(`${url}/api/labels/${id}`, { method: 'DELETE', headers });
  assert.equal((await fetch(`${url}/api/labels/${id}`, { headers })).status, 404);
});

test('reports rows while the model is still writing', async (t) => {
  let release;
  const wait = new Promise((r) => { release = r; });
  const { events } = answerWith(biscuitsAnswer());
  const half = events.findIndex((_, i) => partialLabel(events.slice(0, i + 1).map((e) => e.delta).join(''))?.rows.length === 3) + 1;
  const { url, cookie } = await setup(t, () => ({ events: [...events.slice(0, half), { wait }, ...events.slice(half)] }));
  const headers = { cookie: await cookie() };
  const { id } = await (await fetch(`${url}/api/scans`, { method: 'POST', headers, body: JPEG })).json();
  const next = async (version) => (await fetch(`${url}/api/scans/${id}?after=${version}`, { headers })).json();
  let job = await next(-1);
  while (!(job.partial?.rows.length >= 3)) job = await next(job.version);
  assert.equal(job.status, 'working');
  assert.equal(job.partial.complete, false);
  const early = toUsLabel(job.partial, servingOptions(job.partial)[0]);
  const final = toUsLabel(biscuits(), servingOptions(biscuits())[0]);
  assert.deepEqual([early.calories, early.servings, early.servingSize, early.rows[1]], [final.calories, final.servings, final.servingSize, final.rows[1]]);

  const pending = next(job.version); // held until there is news
  assert.equal(await Promise.race([pending, new Promise((r) => setTimeout(r, 100, 'waiting'))]), 'waiting');
  release();
  for (job = await pending; job.status === 'working';) job = await next(job.version);
  assert.deepEqual(job, { status: 'done' });
});

test('looks again with more care when the numbers do not add up', async (t) => {
  const { url, cookie, requests, finish } = await setup(t, (n) => answerWith(n === 1 ? misread() : biscuitsAnswer()));
  const headers = { cookie: await cookie() };
  const { id } = await (await fetch(`${url}/api/scans`, { method: 'POST', headers, body: JPEG })).json();
  assert.equal((await finish(id, headers)).status, 'done');
  assert.deepEqual(requests.map((r) => r.body.reasoning.effort), ['low', 'medium']);
  assert.match(requests[1].body.input[0].content[0].text, /saturates is more than fat/);
  const { label } = await (await fetch(`${url}/api/labels/${id}`, { headers })).json();
  assert.equal(label.rows[2].cells[0].values[0].amount, 8);
});

test('keeps the second reading as printed and never tries a third', async (t) => {
  const { url, cookie, requests, finish } = await setup(t, () => answerWith(misread()));
  const headers = { cookie: await cookie() };
  const { id } = await (await fetch(`${url}/api/scans`, { method: 'POST', headers, body: JPEG })).json();
  assert.equal((await finish(id, headers)).status, 'done');
  assert.equal(requests.length, 2);
});

test('fails cleanly when the stream breaks off', async (t) => {
  const { url, cookie, finish } = await setup(t, () => ({ events: answerWith(biscuitsAnswer()).events.slice(0, 5) }));
  const headers = { cookie: await cookie() };
  const { id } = await (await fetch(`${url}/api/scans`, { method: 'POST', headers, body: JPEG })).json();
  assert.match((await finish(id, headers)).error, /incomplete/);
});

test('takes only finished parts from a half-written answer', () => {
  const answer = biscuitsAnswer();
  answer.rows[1].printed[0] = 'Vet "}]{" \\\\';
  const text = JSON.stringify(answer);
  let rows = 0;
  for (let i = 0; i <= text.length; i++) {
    const label = partialLabel(text.slice(0, i));
    if (!label) continue;
    assert.ok(label.rows.length >= rows && label.rows.every((r) => r.cells.length === 2));
    rows = label.rows.length;
    if (label.complete) assert.equal(rows, answer.rows.length);
  }
  assert.equal(partialLabel(text).complete, true);
  assert.equal(partialLabel(JSON.stringify({ ...answer, status: 'unreadable' })), null);
});

test('expands the short answer into the stored label', () => {
  assert.deepEqual(expandLabel(biscuitsAnswer()), biscuits());
  assert.ok(JSON.stringify(biscuitsAnswer()).length < JSON.stringify(biscuits()).length * 0.65);
});

test('reads the ways packages print a value', () => {
  const read = (...args) => parseCell(...args).values.map((v) => `${v.less_than ? '<' : ''}${v.amount} ${v.unit}`);
  assert.deepEqual(read('2046 kJ / 488 kcal'), ['2046 kJ', '488 kcal']);
  assert.deepEqual(read('1643kJ/396kcal'), ['1643 kJ', '396 kcal']);
  assert.deepEqual(read('kJ 3 / kcal 1'), ['3 kJ', '1 kcal']);
  assert.deepEqual(read('kJ 3 kcal 1'), ['3 kJ', '1 kcal']);
  assert.deepEqual(read('2.046 kJ (488 kcal)'), ['2046 kJ', '488 kcal']);
  assert.deepEqual(read('2 046 kJ'), ['2046 kJ']);
  assert.deepEqual(read('< 0,5 g'), ['<0.5 g']);
  assert.deepEqual(read('24 mg (30%*)'), ['24 mg', '30 %']);
  assert.deepEqual(read('0,75 μg'), ['0.75 µg']);
  assert.deepEqual(read('1,2 г'), ['1.2 g']);
  assert.deepEqual(read('2046 / 488', [], ['kJ', 'kcal']), ['2046 kJ', '488 kcal']);
  assert.deepEqual(read('19'), ['19 other']);
  assert.deepEqual(read(''), []);
  assert.deepEqual(parseCell('minder dan 0,5 g', [{ printed: 'minder dan', english: 'less than' }]), {
    printed: 'minder dan 0,5 g', english: 'less than 0.5 g', values: [{ amount: 0.5, unit: 'g', less_than: true }],
  });
  assert.equal(parseCell('sporen', [{ printed: 'sporen', english: 'traces' }]).english, 'traces');
});

test('spots misread digits but accepts normal rounding', () => {
  assert.deepEqual(findProblems(biscuits()), []);
  const change = (row, column, printed) => {
    const answer = biscuitsAnswer();
    answer.rows[row].cells[column] = printed;
    return findProblems(expandLabel(answer)).join(' ');
  };
  assert.match(change(0, 0, '2046 kJ / 438 kcal'), /2046 kJ and 438 kcal/);
  assert.match(change(1, 0, '79 g'), /add up to about/);
  assert.match(change(7, 1, '0,83 g'), /Salt: 0.91 g and 0.83 g/);
  assert.match(change(6, 0, '4,9'), /no unit/);
  const missing = biscuitsAnswer();
  missing.rows.pop();
  missing.rows.pop();
  assert.match(findProblems(expandLabel(missing)).join(' '), /no row for salt/);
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
