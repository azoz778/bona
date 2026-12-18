/**
 * GET /v1/switches and POST /v1/switches/applied (lib/switches.mjs): the PC mirror's two routes. Off without a long token,
 * the token checked before any body is read, limits per IP, no CORS (preflight included), no-store, a 2 KB cap, and a report
 * that stores nothing unless every entry is known.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../lib/db.mjs';
import { createTeam, PC_KEYS } from '../lib/team.mjs';
import { createLimiter } from '../lib/ratelimit.mjs';
import { createSwitches } from '../lib/switches.mjs';
import { createApp } from '../index.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import { DEFAULT_ORIGINS } from '../lib/cors.mjs';

const TOKEN = 'k'.repeat(40);
const NOW = 1_790_500_000_000;
const auth = (t = TOKEN) => ({ Authorization: `Bearer ${t}` });
const JSON_H = { 'Content-Type': 'application/json' };

async function withSwitches({ token = TOKEN, perMin = 60, failPerMin = 10 } = {}, fn) {
  const s = openDb(':memory:');
  let clock = NOW;
  const team = createTeam(s, { now: () => clock });
  const logs = [];
  const sw = createSwitches({
    team, token,
    limiter: createLimiter({ capacity: perMin, perMs: 60_000, now: () => clock }),
    authLimiter: createLimiter({ capacity: failPerMin, perMs: 60_000, now: () => clock }),
    log: (o) => logs.push(o),
  });
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (!sw.owns(p)) { res.writeHead(418); res.end(); return; }
    sw.handle({ req, res, p, ip: '127.0.0.1' }).catch(() => { res.writeHead(500); res.end(); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ team, s, base, logs, tick: (ms) => { clock += ms; }, get: (h = auth()) => fetch(`${base}/v1/switches`, { headers: h }), post: (body, h = { ...auth(), ...JSON_H }) => fetch(`${base}/v1/switches/applied`, { method: 'POST', headers: h, body: typeof body === 'string' ? body : JSON.stringify(body) }) });
  } finally {
    await new Promise((r) => server.close(r));
    s.close();
  }
}

test('off: no token, or one under 32 characters, answers 404 on both routes, even with a matching header', async () => {
  for (const token of [null, '', 'a'.repeat(31)]) {
    await withSwitches({ token }, async ({ get, post, s }) => {
      for (const res of [await get(auth(token ?? 'x')), await post({ revision: '0', applied: {}, local_off: [] }, { ...auth(token ?? 'x'), ...JSON_H })]) {
        assert.equal(res.status, 404, String(token));
        assert.equal(res.headers.get('cache-control'), 'no-store');
      }
      assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'pc_%'").get().n, 0);
    });
  }
});

test('GET: 401 without or with a wrong token (checked first), then the eleven keys and a revision', async () => {
  await withSwitches({}, async ({ get, team, tick }) => {
    assert.equal((await get({})).status, 401);
    assert.equal((await get(auth('w'.repeat(40)))).status, 401);
    assert.equal((await get({ Authorization: 'Basic abc' })).status, 401);
    assert.equal((await get({ 'X-Bona-Token': TOKEN })).status, 401, 'only the Bearer header');
    const res = await get();
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^application\/json/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.deepEqual(Object.keys(body.switches).sort(), [...PC_KEYS].sort());
    assert.equal(body.switches.post_instagram, '1');
    assert.equal(body.switches.phone_ai_minutes_day, '');
    assert.equal(body.switches.phone_dial, '0', 'the Call button ships off');
    assert.deepEqual(Object.keys(body).sort(), ['ok', 'revision', 'switches'], 'nothing else: no client data');
    tick(1000);
    team.setSetting('post_instagram', '0');
    const again = await (await get()).json();
    assert.equal(again.switches.post_instagram, '0');
    assert.notEqual(again.revision, body.revision, 'a change moves the revision');
    assert.equal((await (await get()).json()).revision, again.revision, 'no change, same revision');
  });
});

test('no CORS and no preflight answer: OPTIONS gets no CORS headers, and never the data', async () => {
  await withSwitches({}, async ({ base }) => {
    for (const headers of [{ Origin: 'https://bona-real-estate.com', 'Access-Control-Request-Method': 'GET' }, { ...auth(), Origin: 'https://bona-real-estate.com' }]) {
      for (const p of ['/v1/switches', '/v1/switches/applied']) {
        const res = await fetch(base + p, { method: 'OPTIONS', headers });
        assert.notEqual(res.status, 200);
        assert.equal(res.status >= 400 || res.status === 204, true);
        for (const [k] of res.headers) assert.doesNotMatch(k, /^access-control-/i);
        assert.equal(res.headers.get('cache-control'), 'no-store');
      }
    }
    const withOrigin = await fetch(`${base}/v1/switches`, { headers: { ...auth(), Origin: 'https://bona-real-estate.com' } });
    assert.equal(withOrigin.headers.get('access-control-allow-origin'), null);
  });
});

test('wrong method or path: 405 after the token, 404 for another path', async () => {
  await withSwitches({}, async ({ base }) => {
    assert.equal((await fetch(`${base}/v1/switches`, { method: 'POST', headers: { ...auth(), ...JSON_H }, body: '{}' })).status, 405);
    assert.equal((await fetch(`${base}/v1/switches/applied`, { headers: auth() })).status, 405);
    assert.equal((await fetch(`${base}/v1/switches`, { method: 'DELETE', headers: auth() })).status, 405);
    assert.equal((await fetch(`${base}/v1/switches/other`, { headers: auth() })).status, 418, 'not owned: the router decides');
  });
});

test('rate limits: 60 requests a minute per address (429), 10 failed tokens a minute (429, even for the right token then)', async () => {
  await withSwitches({ perMin: 5 }, async ({ get, tick }) => {
    for (let i = 0; i < 5; i += 1) assert.equal((await get()).status, 200);
    const limited = await get();
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
    tick(60_000);
    assert.equal((await get()).status, 200, 'the bucket refills');
  });
  await withSwitches({ failPerMin: 3 }, async ({ get, tick, logs }) => {
    for (let i = 0; i < 3; i += 1) assert.equal((await get(auth('w'.repeat(40)))).status, 401);
    assert.equal((await get(auth('w'.repeat(40)))).status, 429);
    assert.equal((await get()).status, 429, 'a lock-out from this address, whatever the token');
    assert.doesNotMatch(JSON.stringify(logs), new RegExp(TOKEN));
    tick(60_000);
    assert.equal((await get()).status, 200);
  });
});

test('POST: the token is checked before the body is read', async () => {
  await withSwitches({}, async ({ base, s }) => {
    // A wrong token with a body the size of a megabyte: answered 401 at once, nothing buffered or parsed.
    const res = await fetch(`${base}/v1/switches/applied`, { method: 'POST', headers: { ...auth('w'.repeat(40)), ...JSON_H }, body: 'x'.repeat(1_000_000) });
    assert.equal(res.status, 401);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'pc_switch_report'").get().n, 0);
  });
});

test('POST: a good report is kept in the one row and answers {ok:true}; the next replaces it', async () => {
  await withSwitches({}, async ({ post, team, tick, get }) => {
    tick(5000);
    const rev = (await (await get()).json()).revision;
    const res = await post({ revision: rev, applied: { post_instagram: '1', phone_ai_minutes_day: '' }, local_off: ['phone_ai_enabled'] });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    assert.deepEqual(team.pcReport(), { at: NOW + 5000, revision: rev, applied: { post_instagram: '1', phone_ai_minutes_day: '' }, local_off: ['phone_ai_enabled'] });
    assert.equal((await post({ revision: rev, applied: {}, local_off: [] })).status, 200);
    assert.deepEqual(team.pcReport().applied, {});
  });
});

test('POST: anything unknown or malformed is 400 and nothing is stored (and what was stored stays)', async () => {
  await withSwitches({}, async ({ post, team, s }) => {
    const good = { revision: '0', applied: { post_tiktok: '0' }, local_off: [] };
    assert.equal((await post(good)).status, 200);
    const before = JSON.stringify(team.pcReport());
    const bad = [
      { ...good, applied: { sending_enabled: '0' } }, { ...good, applied: { post_tiktok: '2' } }, { ...good, applied: { post_tiktok: 0 } },
      { ...good, applied: { phone_ai_minutes_day: '5000' } }, { ...good, local_off: ['sending_enabled'] }, { ...good, local_off: 'post_tiktok' },
      { ...good, revision: 7 }, { ...good, revision: 'x' }, { ...good, extra: 1 }, { applied: {}, local_off: [] }, [], 'x', null, 5,
    ];
    for (const b of bad) assert.equal((await post(JSON.stringify(b))).status, 400, JSON.stringify(b));
    assert.equal((await post('{not json')).status, 400);
    assert.equal((await post('')).status, 400);
    assert.equal(JSON.stringify(team.pcReport()), before);
    assert.equal(s.db.prepare('SELECT value FROM settings WHERE key = ?').get('post_tiktok'), undefined, 'a report never writes a switch');
  });
});

test('POST: JSON only, 2 KB at most (declared or streamed), nothing stored when refused', async () => {
  await withSwitches({}, async ({ base, post, team }) => {
    assert.equal((await post(JSON.stringify({ revision: '0', applied: {}, local_off: [] }), { ...auth(), 'Content-Type': 'text/plain' })).status, 415);
    const pad = { revision: '0', applied: {}, local_off: [], pad: 'x'.repeat(2100) };
    const big = await post(pad);
    assert.equal(big.status, 413);
    // Chunked, no declared length: still stopped.
    const chunked = await new Promise((resolve, reject) => {
      const req = http.request(`${base}/v1/switches/applied`, { method: 'POST', headers: { ...auth(), ...JSON_H, 'Transfer-Encoding': 'chunked' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', (e) => (e.code === 'ECONNRESET' ? resolve(413) : reject(e)));
      req.write('{"pad":"'); req.write('y'.repeat(1500)); req.write('y'.repeat(1500)); req.end('"}');
    });
    assert.equal(chunked, 413);
    assert.equal(team.pcReport(), null);
  });
});

test('logs hold counts only: no token, no value, no key list', async () => {
  await withSwitches({}, async ({ post, get, logs }) => {
    await get(auth('w'.repeat(40)));
    await get();
    await post({ revision: '0', applied: { post_instagram: '0' }, local_off: ['intake_enabled'] });
    await post({ revision: '0', applied: { nope: '0' }, local_off: [] });
    const text = JSON.stringify(logs);
    assert.ok(logs.length >= 1);
    assert.doesNotMatch(text, new RegExp(`${TOKEN}|w{40}|post_instagram|intake_enabled|nope`));
  });
});

/* ---------------- wired into the app ---------------- */

test('the app serves the routes ahead of the CORS preflight and the browser routes, and stays off without the token', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-sw-'));
  const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: 'https://bona.azoz.uk' });
  const mk = (switchesToken) => createApp({
    config: {
      port: 0, host: '127.0.0.1', siteUrl: 'https://bona.azoz.uk', publicApi: 'https://bona-api.azoz.uk',
      dataDir, inventoryFile: WORKTREE_LISTINGS, origins: DEFAULT_ORIGINS, toolToken: 'a'.repeat(32),
      retellApiKey: 'test', retellMock: true, chatAgentId: 'agent_chat', voiceAgentId: 'agent_voice',
      maxBodyBytes: 16 * 1024, chatRatePerMin: 30, tokenRatePerMin: 6, env: {}, ids: {}, version: '1.0.0',
      toolRatePerMin: 600, toolAuthFailRatePerMin: 10, allowQueryToken: false, trustedProxies: [],
      maxChatsPerDay: 300, maxCallsPerDay: 60, maxTurnsPerSession: 40, switchesToken,
    },
    inventory, db: openDb(':memory:'), probeRetell: async () => 'ok', sendWhatsApp: async () => ({ ok: true }), log: () => {},
  });
  try {
    for (const [token, want] of [[TOKEN, 200], [undefined, 404], ['short', 404]]) {
      const app = mk(token);
      await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
      const base = `http://127.0.0.1:${app.server.address().port}`;
      try {
        const res = await fetch(`${base}/v1/switches`, { headers: { ...auth(), Origin: 'https://bona-real-estate.com' } });
        assert.equal(res.status, want, String(token));
        assert.equal(res.headers.get('access-control-allow-origin'), null);
        const pre = await fetch(`${base}/v1/switches`, { method: 'OPTIONS', headers: { Origin: 'https://bona-real-estate.com', 'Access-Control-Request-Method': 'GET' } });
        for (const [k] of pre.headers) assert.doesNotMatch(k, /^access-control-/i, `preflight ${String(token)}`);
        const post = await fetch(`${base}/v1/switches/applied`, { method: 'POST', headers: { ...auth(), ...JSON_H }, body: JSON.stringify({ revision: '0', applied: {}, local_off: [] }) });
        assert.equal(post.status, want === 200 ? 200 : 404);
      } finally {
        await new Promise((r) => app.server.close(r));
      }
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
