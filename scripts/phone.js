// Runs the app and serves it over HTTPS on the local network, for testing on a phone.
// Phones only allow the camera over HTTPS, so this makes a certificate that the phone installs once.
// The authority's private key is deleted right after signing, so what the phone trusts can never
// vouch for anything except this one computer.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { hostname, networkInterfaces } from 'node:os';
import path from 'node:path';

const addresses = Object.entries(networkInterfaces())
  .flatMap(([name, list]) => list.map((entry) => ({ name, ...entry })))
  .filter((a) => a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address));
const ip = process.env.PHONE_IP || (addresses.find((a) => /^(en|eth|wl)/.test(a.name)) ?? addresses[0])?.address;
if (!ip) {
  console.error('No local network found. Connect to Wi-Fi and try again.');
  process.exit(1);
}

// Routers hand out new addresses now and then. The .local name stays the same.
const name = `${process.platform === 'darwin'
  ? execFileSync('scutil', ['--get', 'LocalHostName'], { encoding: 'utf8' }).trim()
  : hostname().split('.')[0]}.local`;

process.env.HOST = '127.0.0.1'; // only the HTTPS side is reachable from the network
await import('../server/index.js');

const dir = path.resolve(process.env.DATA_DIR || 'data', 'phone-certificate', name);
const file = (item) => path.join(dir, item);
if (!existsSync(file('site.crt'))) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const openssl = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
  writeFileSync(file('ca.cnf'), '[req]\ndistinguished_name=dn\nx509_extensions=ca\nprompt=no\n[dn]\nCN=Nutrition phone test\n'
    + '[ca]\nbasicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n');
  writeFileSync(file('site.cnf'), `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:${name},IP:${ip}\n`);
  try {
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '90', '-config', 'ca.cnf', '-keyout', 'ca.key', '-out', 'ca.crt');
    openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${name}`, '-keyout', 'site.key', '-out', 'site.csr');
    openssl('x509', '-req', '-sha256', '-days', '90', '-in', 'site.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-set_serial', String(Date.now()), '-extfile', 'site.cnf', '-out', 'site.crt');
  } finally {
    for (const item of ['ca.key', 'ca.cnf', 'site.cnf', 'site.csr']) rmSync(file(item), { force: true });
  }
}

const port = Number(process.env.PHONE_PORT || 3443);
const setupPort = port + 1;
https.createServer({ key: readFileSync(file('site.key')), cert: readFileSync(file('site.crt')) }, (req, res) => {
  const upstream = http.request({
    host: '127.0.0.1', port: Number(process.env.PORT || 3080), method: req.method, path: req.url,
    headers: { ...req.headers, 'x-forwarded-for': req.socket.remoteAddress },
  }, (answer) => {
    res.writeHead(answer.statusCode, answer.headers);
    answer.pipe(res);
  });
  upstream.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
  req.pipe(upstream);
}).on('error', stop).listen(port, () => {
  console.log(`\nFirst time on this phone:  http://${ip}:${setupPort}`);
  console.log(`After that:                https://${name}:${port}\n\nUse the same Wi-Fi. Stop with Ctrl+C.\n`);
});

// Plain HTTP, because the phone cannot trust the HTTPS address until this is installed.
const authority = readFileSync(file('ca.crt'));
http.createServer((req, res) => {
  if (req.url === '/nutrition.crt') return res.writeHead(200, { 'content-type': 'application/x-x509-ca-cert', 'content-disposition': 'attachment; filename="nutrition.crt"' }).end(authority);
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Set up this phone</title>
<style>body{font:18px/1.5 -apple-system,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#12211D;background:#E6ECE9}h1{line-height:1.1}li{margin:0 0 14px}a{display:block;padding:14px;border-radius:8px;background:#FFD23F;color:#12211D;font-weight:700;text-align:center;text-decoration:none}</style>
<h1>Set up this iPhone</h1>
<ol><li><a href="/nutrition.crt">Download certificate</a>Tap Allow when asked.</li>
<li>Open <b>Settings</b>, tap <b>Profile Downloaded</b> at the top, then <b>Install</b>.</li>
<li>Go to <b>Settings → General → About → Certificate Trust Settings</b> and switch on <b>Nutrition phone test</b>.</li>
<li><a href="https://${name}:${port}">Open the app</a></li></ol>
<p>To undo this later: Settings → General → VPN &amp; Device Management → Nutrition phone test → Remove.</p></html>`);
}).on('error', stop).listen(setupPort);

function stop(error) {
  console.error(`Could not open the network address: ${error.message}`);
  process.exit(1);
}
