/**
 * Bona Reach PR 1: lib/reach/tk-source.mjs, the read of TK's bona_reach_v1 view (PostgREST). Every request here goes
 * to a fetch double: no test reaches TK. The numbers are the 9665000000xx test range; the token values are made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTkSource, envProxyMayCarryHttp, TkSourceError, TK_COLUMNS, PAGE_SIZE, SECRETS_FILE_NAME } from '../lib/reach/tk-source.mjs';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 12, 6, 0, 0);
const SECRETS = { BONA_REACH_TK_URL: 'https://tk.example.supabase.co/', BONA_REACH_TK_APIKEY: 'anon-key-abcdef', BONA_REACH_TK_JWT: 'jwt.header.payload-sig' };
const iso = (ms) => new Date(ms).toISOString();

function row(i, o = {}) {
  return {
    phone: `9665000001${String(i).padStart(2, '0')}`,
    tk_id: `tk-${i}`,
    first_name: 'Client',
    language: 'ar',
    lead_created_at: iso(NOW - 400 * DAY),
    last_inbound_at: iso(NOW - 100 * DAY),
    interest: 'villa',
    budget: '3m',
    location: 'Al Shati',
    interests: [{ intent: 'buy', type: 'villa', location: 'Al Shati', budget: '3m', bedrooms: '4', size: '', requirements: '', at: iso(NOW - 120 * DAY) }],
    memory: 'wants a villa near the sea',
    ...o,
  };
}

/** A fetch double: answers from `pages` (an array of {status, body}) in order; records each request. */
function recorder(pages) {
  const calls = [];
  let i = 0;
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const p = pages[Math.min(i, pages.length - 1)];
    i += 1;
    if (p instanceof Error) throw p;
    return new Response(typeof p.body === 'string' ? p.body : JSON.stringify(p.body), { status: p.status ?? 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, calls };
}

const source = (pages, o = {}) => {
  const r = recorder(pages);
  return { ...r, tk: createTkSource({ secrets: () => SECRETS, now: () => NOW, ...o, fetchImpl: o.fetchImpl ?? r.fetchImpl }) };
};

test('one GET per page of 500, named columns, ordered, with the apikey and the bearer token; stops at a short page', async () => {
  const first = Array.from({ length: PAGE_SIZE }, (_, i) => row(i % 90, { phone: `96650${String(1_000_000 + i).padStart(7, '0')}` }));
  const { tk, calls } = source([{ body: first }, { body: [row(1)] }]);
  const out = await tk.candidates();
  assert.equal(calls.length, 2);
  for (const [n, c] of calls.entries()) {
    const u = new URL(c.url);
    assert.equal(`${u.origin}${u.pathname}`, 'https://tk.example.supabase.co/rest/v1/bona_reach_v1');
    assert.equal(u.searchParams.get('select'), TK_COLUMNS.join(','));
    assert.equal(u.searchParams.get('limit'), String(PAGE_SIZE));
    assert.equal(u.searchParams.get('offset'), String(n * PAGE_SIZE));
    assert.equal(u.searchParams.get('order'), 'phone.asc', 'a stable order, or limit/offset pages can skip or repeat a row');
    assert.equal(c.init.method ?? 'GET', 'GET');
    assert.equal(c.init.headers.apikey, SECRETS.BONA_REACH_TK_APIKEY);
    assert.equal(c.init.headers.Authorization, `Bearer ${SECRETS.BONA_REACH_TK_JWT}`);
    assert.equal(c.init.redirect, 'error', 'never follows a redirect with the token');
    assert.ok(c.init.signal, 'every request has a deadline');
  }
  assert.deepEqual(TK_COLUMNS, ['phone', 'tk_id', 'first_name', 'language', 'lead_created_at', 'last_inbound_at', 'interest', 'budget', 'location', 'interests', 'memory']);
  assert.equal(out.length, PAGE_SIZE + 1);
});

test('each row comes back normalised: digits, ms times, the language ar or en, text clipped, interests a short list', async () => {
  const { tk } = source([{ body: [row(1, { phone: '0500000101', first_name: '  Client   Name  ', language: 'fr', memory: 'x'.repeat(5000), interests: 'junk' })] }]);
  const [c] = await tk.candidates();
  assert.equal(c.phone, '966500000101', 'a local 05 number is the same E.164 key as the inbox uses');
  assert.equal(c.tkId, 'tk-1');
  assert.equal(c.firstName, 'Client', 'one word');
  assert.equal(c.language, 'ar', 'anything but en is ar (TK\'s view says the same)');
  assert.equal(c.leadCreatedTs, NOW - 400 * DAY);
  assert.equal(c.lastInboundTs, NOW - 100 * DAY);
  assert.equal(c.memory.length, 1200);
  assert.deepEqual(c.interests, []);
  const { tk: tk2 } = source([{ body: [row(2, { language: 'en', interests: [{ intent: 'buy', type: 'land', at: iso(NOW - 70 * DAY), extra: 'dropped' }, 'junk', null] })] }]);
  const [d] = await tk2.candidates();
  assert.equal(d.language, 'en');
  assert.deepEqual(d.interests, [{ intent: 'buy', type: 'land', location: '', budget: '', bedrooms: '', size: '', requirements: '', at: NOW - 70 * DAY }]);
});

test('the 60-365 day window is checked again here, a bad phone or time is dropped, and one phone is one candidate (the newest)', async () => {
  const { tk } = source([{ body: [
    row(1, { last_inbound_at: iso(NOW - 59 * DAY) }),
    row(2, { last_inbound_at: iso(NOW - 60 * DAY) }),
    row(3, { last_inbound_at: iso(NOW - 365 * DAY) }),
    row(4, { last_inbound_at: iso(NOW - 366 * DAY) }),
    row(5, { last_inbound_at: null }),
    row(6, { last_inbound_at: 'not a date' }),
    row(7, { phone: 'meta:123' }),
    row(8, { phone: '12' }),
    row(9, { last_inbound_at: iso(NOW - 200 * DAY) }),
    row(9, { last_inbound_at: iso(NOW - 90 * DAY), tk_id: 'tk-9-newer' }),
  ] }]);
  const out = await tk.candidates();
  assert.deepEqual(out.map((c) => c.phone), ['966500000102', '966500000109', '966500000103'], 'in the window, newest first');
  assert.equal(out.find((c) => c.phone === '966500000109').tkId, 'tk-9-newer');
});

test('fails closed with a typed error, and the error carries no body, no token and no number', async () => {
  const cases = [
    [[{ status: 401, body: { message: 'JWT expired', hint: 'jwt.header.payload-sig 966500000101' } }], 'http'],
    [[{ status: 500, body: 'oops' }], 'http'],
    [[{ status: 200, body: '{"not":"a list"}' }], 'bad_response'],
    [[{ status: 200, body: 'not json' }], 'bad_response'],
    [[{ status: 302, body: '' }], 'http'],
    [[new TypeError('fetch failed: getaddrinfo tk.example.supabase.co')], 'network'],
    [[{ body: Array.from({ length: PAGE_SIZE }, (_, i) => row(i)) }, { status: 503, body: 'down' }], 'http'],
  ];
  for (const [pages, code] of cases) {
    const { tk } = source(pages);
    await assert.rejects(tk.candidates(), (err) => {
      assert.ok(err instanceof TkSourceError, `${code}: ${err}`);
      assert.equal(err.code, code);
      assert.doesNotMatch(`${err.message} ${JSON.stringify(err)}`, /JWT expired|payload-sig|anon-key|9665000001|oops/);
      return true;
    }, code);
  }
  // A page that never ends is refused too: no more than maxPages.
  const full = { body: Array.from({ length: PAGE_SIZE }, (_, i) => row(i)) };
  const { tk, calls } = source([full], { maxPages: 3 });
  await assert.rejects(tk.candidates(), (err) => err instanceof TkSourceError && err.code === 'too_many');
  assert.equal(calls.length, 3);
});

test('a timeout is a typed error too', async () => {
  const fetchImpl = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const tk = createTkSource({ secrets: () => SECRETS, now: () => NOW, fetchImpl, timeoutMs: 20 });
  await assert.rejects(tk.candidates(), (err) => err instanceof TkSourceError && err.code === 'timeout');
});

test('not configured: no file, a missing value, a non-https URL or a token with spaces is refused before any request', async () => {
  const bad = [
    {},
    { ...SECRETS, BONA_REACH_TK_URL: '' },
    { ...SECRETS, BONA_REACH_TK_URL: 'http://tk.example.supabase.co' },
    // Plain http only to the loopback address: never another host, a private address, a name or a look-alike.
    { ...SECRETS, BONA_REACH_TK_URL: 'http://localhost:8000' },
    { ...SECRETS, BONA_REACH_TK_URL: 'http://10.0.0.5:8000' },
    { ...SECRETS, BONA_REACH_TK_URL: 'http://127.0.0.1.example.com:8000' },
    { ...SECRETS, BONA_REACH_TK_URL: 'http://0.0.0.0:8000' },
    { ...SECRETS, BONA_REACH_TK_URL: 'http://user:pw@127.0.0.1:8000' },
    { ...SECRETS, BONA_REACH_TK_URL: 'ftp://127.0.0.1:8000' },
    { ...SECRETS, BONA_REACH_TK_URL: 'https://user:pw@tk.example.supabase.co' },
    { ...SECRETS, BONA_REACH_TK_APIKEY: '' },
    { ...SECRETS, BONA_REACH_TK_JWT: 'has space' },
  ];
  for (const s of bad) {
    const { fetchImpl, calls } = recorder([{ body: [] }]);
    const tk = createTkSource({ secrets: () => s, now: () => NOW, fetchImpl });
    assert.equal(tk.configured(), false, JSON.stringify(Object.keys(s)));
    await assert.rejects(tk.candidates(), (err) => err instanceof TkSourceError && err.code === 'not_configured');
    assert.equal(calls.length, 0);
  }
  const { tk } = source([{ body: [] }]);
  assert.equal(tk.configured(), true);
  assert.deepEqual(await tk.candidates(), []);
});

test('the secrets come from <HOME>/.secrets/bona-reach.env, read when asked, never from the shared config env', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-reach-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.equal(SECRETS_FILE_NAME, 'bona-reach.env');
  const { fetchImpl, calls } = recorder([{ body: [row(1)] }]);
  const tk = createTkSource({ env: { HOME: home, ...SECRETS }, now: () => NOW, fetchImpl });
  assert.equal(tk.configured(), false, 'the values in the config env are not read: only the file');
  fs.mkdirSync(path.join(home, '.secrets'), { mode: 0o700 });
  fs.writeFileSync(path.join(home, '.secrets', SECRETS_FILE_NAME), Object.entries(SECRETS).map(([k, v]) => `${k}=${v}`).join('\n'), { mode: 0o600 });
  assert.equal(tk.configured(), true, 'read again when asked: a file written after the start is picked up');
  assert.equal((await tk.candidates()).length, 1);
  assert.equal(calls.length, 1);
  const none = createTkSource({ env: {}, now: () => NOW, fetchImpl });
  assert.equal(none.configured(), false, 'no HOME, no file');
});

test('plain http to the loopback address is allowed (TK Supabase on the same VPS, 127.0.0.1:8000); the request goes there', async () => {
  for (const [url, origin] of [['http://127.0.0.1:8000', 'http://127.0.0.1:8000'], ['http://127.0.0.1:8000/', 'http://127.0.0.1:8000'], ['http://[::1]:8000', 'http://[::1]:8000']]) {
    const { fetchImpl, calls } = recorder([{ body: [row(1)] }]);
    const tk = createTkSource({ secrets: () => ({ ...SECRETS, BONA_REACH_TK_URL: url }), now: () => NOW, fetchImpl, proxied: () => false });
    assert.equal(tk.configured(), true, url);
    assert.equal((await tk.candidates()).length, 1, url);
    const u = new URL(calls[0].url);
    assert.equal(`${u.origin}${u.pathname}`, `${origin}/rest/v1/bona_reach_v1`);
    assert.equal(calls[0].init.redirect, 'error', 'never follows a redirect with the token');
  }
});

test('plain http is refused while an env proxy could carry it (Codex PR 135 r1); https is not affected', async () => {
  const loop = { ...SECRETS, BONA_REACH_TK_URL: 'http://127.0.0.1:8000' };
  for (const proxied of [() => true, () => { throw new Error('x'); }]) {
    const { fetchImpl, calls } = recorder([{ body: [] }]);
    const tk = createTkSource({ secrets: () => loop, now: () => NOW, fetchImpl, proxied });
    assert.equal(tk.configured(), false);
    await assert.rejects(tk.candidates(), (err) => err instanceof TkSourceError && err.code === 'not_configured');
    assert.equal(calls.length, 0, 'no request at all');
  }
  const { fetchImpl } = recorder([{ body: [] }]);
  assert.equal(createTkSource({ secrets: () => SECRETS, now: () => NOW, fetchImpl, proxied: () => true }).configured(), true, 'https goes through a proxy encrypted');
});

test('envProxyMayCarryHttp: any http proxy variable refuses plain http, whatever the Node flags say; NO_PROXY is not trusted', () => {
  const P = 'http://proxy.example:3128';
  const yes = [
    { HTTP_PROXY: P },
    { http_proxy: P },
    { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: P },
    { NODE_USE_ENV_PROXY: '0', HTTP_PROXY: P },
    { NODE_OPTIONS: '"--use-env-proxy"', HTTP_PROXY: P },
    { HTTP_PROXY: P, NO_PROXY: '127.0.0.1,localhost' },
  ];
  const no = [
    {},
    { NODE_USE_ENV_PROXY: '1' },
    { NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: P },
    { HTTP_PROXY: '' },
    { HTTP_PROXY: '   ' },
  ];
  for (const env of yes) assert.equal(envProxyMayCarryHttp({ env }), true, JSON.stringify(env));
  for (const env of no) assert.equal(envProxyMayCarryHttp({ env }), false, JSON.stringify(env));
});
