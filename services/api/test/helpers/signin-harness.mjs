/**
 * The real dashboard routes on a local port, for the easy-sign-in route tests (2026-12-13 easy-staff-sign-in design):
 * an in-memory store with an owner and one staff member, a spy code sender, a spy alert sender, the in-memory OIDC
 * provider (helpers/fake-oidc.mjs) for Google / Zoho / Microsoft, and a clock the test moves.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { openDb } from '../../lib/db.mjs';
import { createTeam } from '../../lib/team.mjs';
import { createAudit } from '../../lib/audit.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../../lib/inventory.mjs';
import { createDashboardRoutes } from '../../lib/dashboard/routes.mjs';
import { providersFrom } from '../../lib/dashboard/oidc.mjs';
import { createFakeOidc } from './fake-oidc.mjs';

export const ORIGIN = 'https://api.example.test';
export const OWNER_PHONE = '966593296933';
export const STAFF_PHONE = '966500000001';
export const MARK = { 'X-Bona-Dash': '1' };
export const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};
export const SIGNIN_CFG = {
  google: { clientId: 'g-client', clientSecret: 'g-secret-value' },
  zoho: { clientId: 'z-client', clientSecret: 'z-secret-value' },
  microsoft: { clientId: 'm-client', clientSecret: 'm-secret-value' },
};
export const sha256 = (v) => crypto.createHash('sha256').update(String(v), 'utf8').digest('hex');
/** A device cookie value of the right shape. */
export const devValue = (ch) => ch.repeat(43);

const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: 'https://bona.example.test' });

/**
 * @param {(h: object) => Promise<void>} fn
 * @param {object} [o]
 * @param {string[]} [o.providers]  which providers are configured (default all three)
 * @param {Function} [o.sendAlert]  replaces the spy alert sender
 * @param {Function} [o.onEnd]  called as each response is finished, with { p, events }
 */
export async function withSignin(fn, { ip = '127.0.0.1', providers = ['google', 'zoho', 'microsoft'], sendAlert = null, start = 1_790_500_000_000, onEnd = null } = {}) {
  let clock = start;
  const now = () => clock;
  const db = openDb(':memory:');
  const team = createTeam(db, { now });
  const owner = team.ensureOwner({ phone: OWNER_PHONE, name: 'Abdulaziz' });
  const staff = team.addUser({ name: 'Sara', phone: STAFF_PHONE, role: 'staff' });
  const audit = createAudit(db, { now });
  const sent = [];
  const alertsSent = [];
  const logs = [];
  const fake = createFakeOidc({ now });
  const signinCfg = Object.fromEntries(providers.map((n) => [n, SIGNIN_CFG[n]]));
  const oidcProviders = providersFrom({ signin: signinCfg }, Object.fromEntries(providers.map((n) => [n, fake.endpoints(n)])));
  const routes = createDashboardRoutes({
    db, cfg: { publicApi: ORIGIN, dashCookieDays: 30, maxBodyBytes: 16 * 1024 },
    inventory, team, audit,
    sendCode: async ({ jid, text }) => { sent.push({ jid, text }); return { ok: true }; },
    sendAlert: sendAlert ?? (async (o) => { alertsSent.push(o); return { ok: true }; }),
    fetchImpl: fake.fetchImpl, oidcProviders,
    log: (o) => logs.push(o), now,
  });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const p = url.pathname.replace(/\/+$/, '') || '/';
    // A test may name the caller's address (X-Test-Ip): each code request comes from its own, so the per-address code
    // limit (3 in 10 minutes) never decides a test that is about something else.
    // `onEnd` sees the store at the moment a response is finished (what was written before the answer went).
    if (onEnd) {
      const end = res.end;
      res.end = function endSpy(...args) { onEnd({ p, events: () => events() }); return end.apply(this, args); };
    }
    routes.handle({ req, res, url, p, ip: req.headers['x-test-ip'] ?? ip });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const go = (p, init = {}) => fetch(base + p, { redirect: 'manual', ...init });
  const headersOf = (cookies, headers) => ({ ...(cookies.length ? { Cookie: cookies.filter(Boolean).join('; ') } : {}), ...headers });
  const get = (p, { cookies = [], headers = {} } = {}) => go(p, { headers: headersOf(cookies, headers) });
  const postJson = (p, body, { cookies = [], headers = MARK } = {}) => go(p, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headersOf(cookies, headers) }, body: JSON.stringify(body),
  });
  const postForm = (p, fields, { cookies = [], headers = {} } = {}) => go(p, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headersOf(cookies, headers) },
    body: new URLSearchParams(fields).toString(),
  });
  /** The value a response set for `name`: a string, null when it cleared it, undefined when it said nothing. */
  const cookieOf = (res, name) => {
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(';')[0];
      if (pair.slice(0, pair.indexOf('=')) !== name) continue;
      return c.includes('Max-Age=0') ? null : pair.slice(pair.indexOf('=') + 1);
    }
    return undefined;
  };
  const setCookieOf = (res, name) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) ?? null;
  /** Ask for a code for `phone` from a browser with `dev` (a device cookie value or null) and `ua`; the code and nonce. */
  let asks = 0;
  async function askCode(phone, { dev = null, ua = UA.iphone } = {}) {
    const before = sent.length;
    asks += 1;
    const asked = await postForm('/dashboard/login/code', { _dash: '1', phone },
      { cookies: [dev ? `bona_dev=${dev}` : null], headers: { 'User-Agent': ua, 'X-Test-Ip': `198.51.${asks}.7` } });
    await routes.auth.flush();
    assert.equal(sent.length, before + 1, 'one code went out');
    const code = /(\d{6})/.exec(sent.at(-1).text)[1];
    const link = /(https:\/\/\S+\/dashboard\/login\/link\/\S+)/.exec(sent.at(-1).text)?.[1] ?? null;
    return { code, nonce: cookieOf(asked, 'bona_dash_try'), link };
  }
  /** A whole code sign-in; the session cookie pair and the verify response. */
  async function login(phone, { dev = null, ua = UA.iphone } = {}) {
    const { code, nonce } = await askCode(phone, { dev, ua });
    const verified = await postForm('/dashboard/login/verify', { _dash: '1', code },
      { cookies: [`bona_dash_try=${nonce}`, dev ? `bona_dev=${dev}` : null], headers: { 'User-Agent': ua } });
    assert.equal(verified.status, 303, 'signed in');
    await routes.signin.flush();
    return { session: `bona_dash=${cookieOf(verified, 'bona_dash')}`, res: verified, token: cookieOf(verified, 'bona_dash') };
  }
  /**
   * A whole Google / Zoho / Microsoft round from this browser: start, the provider's answer (the fake), the callback.
   * `claims` / `tamper` shape the ID token; `callbackQuery` replaces the callback's query.
   */
  async function oauthRound(provider, { claims, tamper, cookies = [], startQuery = '', callbackQuery = null, ua = UA.windows } = {}) {
    const start = await get(`/dashboard/login/oauth/${provider}/start${startQuery}`, { cookies, headers: { 'User-Agent': ua } });
    const loc = start.headers.get('location');
    if (start.status !== 302 || !loc || !loc.startsWith('https://fake-idp.test/')) return { start, cb: null };
    const params = new URL(loc).searchParams;
    const state = cookieOf(start, 'bona_oauth');
    const code = fake.authorize({ provider, params, claims, tamper });
    const q = callbackQuery ?? `code=${encodeURIComponent(code)}&state=${encodeURIComponent(params.get('state'))}`;
    const cb = await get(`/dashboard/login/oauth/${provider}/callback?${q}`, { cookies: [...cookies, state ? `bona_oauth=${state}` : null], headers: { 'User-Agent': ua } });
    await routes.signin.flush();
    return { start, cb, state, params, code };
  }
  const sessionRows = (userId) => db.db.prepare('SELECT * FROM auth_sessions WHERE user_id = ? ORDER BY created, rowid').all(userId).map((r) => ({ ...r }));
  const events = () => db.db.prepare('SELECT * FROM signin_events ORDER BY id').all().map((r) => ({ ...r }));
  const auditRows = (action) => audit.recent(500).filter((r) => r.action === action);
  /** Nothing secret in a log line or an audit row. */
  const assertNothingLeaked = (secrets) => {
    const text = JSON.stringify(logs) + JSON.stringify(audit.recent(500));
    for (const s of secrets.filter((v) => typeof v === 'string' && v.length >= 8)) assert.ok(!text.includes(s), `leaked: ${s.slice(0, 12)}…`);
  };
  try {
    await fn({
      db, team, audit, owner, staff, logs, sent, alertsSent, fake, routes, base,
      get, postJson, postForm, cookieOf, setCookieOf, askCode, login, oauthRound, sessionRows, events, auditRows, assertNothingLeaked,
      tick: (ms) => { clock += ms; }, get clock() { return clock; },
    });
  } finally {
    await routes.auth.flush();
    await routes.signin.flush();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
}
