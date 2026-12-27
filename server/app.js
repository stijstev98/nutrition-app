import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ScanError } from './openai.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const MODULES = path.join(ROOT, 'node_modules');
// Only these package folders are reachable from the browser.
const VENDOR = {
  '/vendor/tesseract/': path.join(MODULES, 'tesseract.js/dist'),
  '/vendor/tesseract-core/': path.join(MODULES, 'tesseract.js-core'),
  '/vendor/ocr-data/': path.join(MODULES, '@tesseract.js-data/eng/4.0.0_best_int'),
  '/vendor/archivo/': path.join(MODULES, '@fontsource-variable/archivo/files'),
};
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json', '.gz': 'application/octet-stream',
};
const HEADERS = {
  'content-security-policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' blob: data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'permissions-policy': 'camera=(self), microphone=(), geolocation=()',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
};
const MAX_IMAGE = 8 * 1024 * 1024;
const HOLD_MS = 20_000; // how long a progress request may wait for news

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'That file is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  try {
    const value = JSON.parse((await readBody(req, 16_384)).toString());
    if (value && typeof value === 'object') return value;
  } catch (error) {
    if (error instanceof HttpError) throw error;
  }
  throw new HttpError(400, 'Invalid request.');
}

function imageType(buffer) {
  if (buffer.length > 12) {
    if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'image/jpeg';
    if (buffer.readUInt32BE(0) === 0x89504e47) return 'image/png';
    if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  }
  throw new HttpError(415, 'Use a JPEG, PNG or WebP photo.');
}

/** Trust the forwarded address only when the request comes from a local proxy such as Caddy. */
function clientIp(req) {
  const direct = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  const local = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd])/i.test(direct);
  const forwarded = req.headers['x-forwarded-for']?.split(',').at(-1).trim();
  return (local && forwarded) || direct;
}

const summary = ({ id, name, brand, createdAt, label }) => ({
  id, name, brand, createdAt, color: label.style.package_color,
});

export function createApp({ auth, store, readLabel, maxScansPerDay = 100 }) {
  const jobs = new Map();
  let day = '';
  let scansToday = 0;

  function send(res, status, body, headers = {}) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...HEADERS, ...headers });
    res.end(body === undefined ? '' : JSON.stringify(body));
  }

  function announce(job) {
    job.version++;
    for (const wake of job.waiting) wake();
  }

  /** Resolves when the job has something newer than `version`, or after a while so no proxy cuts the connection. */
  function news(job, version, res) {
    if (job.status !== 'working' || job.version !== version) return;
    return new Promise((resolve) => {
      const wake = () => { clearTimeout(timer); job.waiting.delete(wake); res.off('close', wake); resolve(); };
      const timer = setTimeout(wake, HOLD_MS);
      job.waiting.add(wake);
      res.on('close', wake);
    });
  }

  function startScan(image, mime) {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) { day = today; scansToday = 0; }
    if (scansToday >= maxScansPerDay) throw new HttpError(429, `The daily limit of ${maxScansPerDay} scans is reached. Try again tomorrow.`);
    if ([...jobs.values()].filter((j) => j.status === 'working').length >= 4) throw new HttpError(429, 'Other scans are still running. Try again in a moment.');
    scansToday++;

    const id = randomUUID();
    const job = { status: 'working', version: 0, partial: null, checking: false, waiting: new Set(), controller: new AbortController() };
    jobs.set(id, job);
    readLabel(image, mime, job.controller.signal, (progress) => { Object.assign(job, progress); announce(job); })
      .then(async (label) => {
        if (job.controller.signal.aborted) return;
        await store.put({ id, name: label.product.name ?? '', brand: label.product.brand ?? '', createdAt: new Date().toISOString(), label });
        job.status = 'done';
      })
      .catch((error) => {
        if (job.controller.signal.aborted) return;
        if (!(error instanceof ScanError)) console.error('Scan failed:', error);
        job.status = 'failed';
        job.error = error instanceof ScanError ? error.message : 'Something went wrong while reading the label. Try again.';
      })
      .finally(() => {
        announce(job);
        setTimeout(() => jobs.delete(id), 15 * 60 * 1000).unref();
      });
    return id;
  }

  async function api(req, res, pathname, query) {
    const route = `${req.method} ${pathname}`;
    // Browsers label cross-site requests; none of those are ours.
    if (req.method !== 'GET' && ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) throw new HttpError(403, 'Forbidden.');

    if (route === 'POST /api/login') {
      const { password } = await readJson(req);
      const result = auth.login(clientIp(req), password);
      if (result.ok) return send(res, 200, { ok: true }, { 'set-cookie': result.setCookie });
      if (result.blocked) throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.');
      throw new HttpError(401, 'That password is not right.');
    }

    // Everything below needs a valid session.
    if (!auth.check(req.headers.cookie)) throw new HttpError(401, 'Log in first.');

    if (route === 'GET /api/session') return send(res, 200, { ok: true });
    if (route === 'POST /api/logout') return send(res, 200, { ok: true }, { 'set-cookie': auth.logoutCookie() });
    if (route === 'POST /api/scans') {
      const image = await readBody(req, MAX_IMAGE);
      return send(res, 202, { id: startScan(image, imageType(image)) });
    }
    if (route === 'GET /api/labels') return send(res, 200, (await store.list()).map(summary));

    const [, kind, id] = pathname.match(/^\/api\/(scans|labels)\/([0-9a-f-]{36})$/) ?? [];
    if (kind === 'scans') {
      const job = jobs.get(id);
      if (req.method === 'GET') {
        if (job) {
          // With ?after=<version> the answer waits for the next change, so the phone hears about it at once.
          if (query.has('after')) await news(job, Number(query.get('after')), res);
          const { status, error, version, partial, checking } = job;
          return send(res, 200, status === 'working' ? { status, version, partial, checking } : { status, error });
        }
        if (await store.get(id)) return send(res, 200, { status: 'done' });
        throw new HttpError(404, 'That scan was interrupted. Take the photo again.');
      }
      if (req.method === 'DELETE') {
        job?.controller.abort();
        if (job) announce(job);
        jobs.delete(id);
        return send(res, 200, { ok: true });
      }
    }
    if (kind === 'labels') {
      const record = await store.get(id);
      if (!record) throw new HttpError(404, 'This label no longer exists.');
      if (req.method === 'GET') return send(res, 200, record);
      if (req.method === 'PATCH') {
        const { name } = await readJson(req);
        if (typeof name !== 'string') throw new HttpError(400, 'Invalid name.');
        record.name = name.trim().slice(0, 120);
        await store.put(record);
        return send(res, 200, summary(record));
      }
      if (req.method === 'DELETE') {
        await store.remove(id);
        return send(res, 200, { ok: true });
      }
    }
    throw new HttpError(404, 'Not found.');
  }

  async function files(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
    const prefix = Object.keys(VENDOR).find((p) => pathname.startsWith(p));
    const base = prefix ? VENDOR[prefix] : PUBLIC;
    const relative = prefix ? pathname.slice(prefix.length) : pathname === '/' ? 'index.html' : pathname.slice(1);
    const file = path.resolve(base, relative);
    const type = TYPES[path.extname(file)];
    if (!file.startsWith(base + path.sep) || !type) throw new HttpError(404, 'Not found.');
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new HttpError(404, 'Not found.');
    const etag = `"${info.size.toString(36)}-${Math.round(info.mtimeMs).toString(36)}"`;
    const headers = { ...HEADERS, etag, 'cache-control': prefix ? 'public, max-age=604800' : 'no-cache' };
    if (req.headers['if-none-match'] === etag) return res.writeHead(304, headers).end();
    res.writeHead(200, { ...headers, 'content-type': type, 'content-length': info.size });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = decodeURIComponent(url.pathname);
      await (pathname.startsWith('/api/') ? api : files)(req, res, pathname, url.searchParams);
    } catch (error) {
      const known = error instanceof HttpError || error instanceof URIError || error instanceof TypeError && error.code === 'ERR_INVALID_URL';
      if (!known) console.error(error);
      if (res.headersSent) return res.destroy();
      const status = error.status ?? (known ? 400 : 500);
      send(res, status, { error: known && error.status ? error.message : status === 400 ? 'Invalid request.' : 'Something went wrong on the server.' }, status === 413 ? { connection: 'close' } : {});
    }
  });
}
