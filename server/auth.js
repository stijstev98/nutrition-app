import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const COOKIE = 'nf_session';
const MAX_AGE = 400 * 24 * 60 * 60; // seconds; 400 days is the longest browsers allow
const WINDOW = 15 * 60 * 1000;
const MAX_FAILURES = 8;

const sha = (value) => createHash('sha256').update(String(value)).digest();
const same = (a, b) => timingSafeEqual(sha(a), sha(b));

/** Signed, stateless sessions. The key mixes in the password, so changing it revokes every token. */
export function createAuth({ password, secret, secure = true, now = Date.now }) {
  const key = createHmac('sha256', secret).update(password).digest();
  const sign = (payload) => createHmac('sha256', key).update(payload).digest('base64url');
  const failures = new Map();

  const recent = (ip) => (failures.get(ip) ?? []).filter((t) => now() - t < WINDOW);
  const cookie = (value, maxAge) =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

  return {
    /** Returns { ok, setCookie } or { ok: false, blocked }. */
    login(ip, attempt) {
      const past = recent(ip);
      if (past.length >= MAX_FAILURES) return { ok: false, blocked: true };
      if (typeof attempt !== 'string' || !same(attempt, password)) {
        failures.set(ip, [...past, now()]);
        if (failures.size > 5000) for (const k of failures.keys()) if (!recent(k).length) failures.delete(k);
        return { ok: false, blocked: false };
      }
      failures.delete(ip);
      const payload = `${now()}.${randomBytes(12).toString('base64url')}`;
      return { ok: true, setCookie: cookie(`${payload}.${sign(payload)}`, MAX_AGE) };
    },
    check(cookieHeader = '') {
      const raw = cookieHeader.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
      if (!raw) return false;
      const token = raw.slice(COOKIE.length + 1);
      const cut = token.lastIndexOf('.');
      if (cut < 1) return false;
      const payload = token.slice(0, cut);
      if (!same(token.slice(cut + 1), sign(payload))) return false;
      const issued = Number(payload.split('.')[0]);
      return issued <= now() + 60_000 && now() - issued < MAX_AGE * 1000;
    },
    logoutCookie: () => cookie('', 0),
  };
}
