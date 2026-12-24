/**
 * The website voice call's browser routes (plan 2026-12-12 Task 6): GET /v1/call/status, POST /v1/call/start,
 * POST /v1/call/end, wired in index.mjs. Most cases run on a fake `webcalls` (options.webcalls); one rig runs the real
 * lib/webcall.mjs with the real brain's prompt (a temp key file), a fake OpenAI fetch and a fake sideband. No network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp, BROWSER_ROUTES, BILLABLE_ROUTES } from '../index.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import { DEFAULT_ORIGINS } from '../lib/cors.mjs';
import { stopClock } from './helpers/stop-clock.mjs';
import { createFakeBrain } from '../lib/brain/fake.mjs';
import { KEY_NAME } from '../lib/brain.mjs';
import { createBudget } from '../lib/budget.mjs';
import { endsAt } from './helpers/time.mjs';

const ORIGIN = 'https://bona.azoz.uk';
const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: ORIGIN });
const KEY = 'sk-test-webcall-http-not-a-real-key-00';
const OFFER = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n';
const ANSWER = 'v=0\r\no=- 9 2 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';
const ATTR = { anon_id: '9f1c'.repeat(8), session_id: 'mf3k2a-7b1c', ref: 'K7Q2XR' };

/** A `webcalls` double: records what the routes hand it; answers what the test sets. */
function fakeWebcalls() {
  const seen = { start: [], end: [], status: 0 };
  const fake = {
    seen,
    statusAnswer: { available: true },
    startAnswer: null,
    status() { seen.status += 1; return fake.statusAnswer; },
    async start(input) {
      seen.start.push(input);
      if (fake.startAnswer instanceof Error) throw fake.startAnswer;
      return fake.startAnswer ?? { sdp: ANSWER, callId: 'rtc_fake', maxSeconds: 300 };
    },
    async end(callId, why) { seen.end.push([callId, why]); return callId === 'rtc_fake'; },
    endAll: async () => [],
    live: () => 0,
    polled(callId) { (seen.polled ??= []).push(callId); return callId === 'rtc_fake'; },
  };
  return fake;
}

class FakeWS {
  static all = [];
  constructor(url, opts) { this.url = url; this.opts = opts; this.sent = []; this.readyState = 0; FakeWS.all.push(this); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
}

async function withCalls({ config = {}, options = {}, realBrain = false, fetchImpl = null } = {}, fn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-webcall-http-'));
  const logs = [];
  let env = {};
  if (realBrain) {
    const home = path.join(dataDir, 'home');
    fs.mkdirSync(path.join(home, '.secrets'), { recursive: true });
    fs.writeFileSync(path.join(home, '.secrets', 'bona-brain.env'), `${KEY_NAME}=${KEY}\n`, { mode: 0o600 });
    env = { HOME: home };
  }
  const budget = createBudget({ maxChats: 300, maxCalls: 60 });
  const app = createApp({
    config: {
      port: 0, host: '127.0.0.1', siteUrl: ORIGIN, publicApi: 'https://bona-api.azoz.uk',
      dataDir, inventoryFile: WORKTREE_LISTINGS, origins: DEFAULT_ORIGINS, toolToken: 'a'.repeat(32),
      retellApiKey: 'test', retellMock: false, chatAgentId: 'agent_chat', voiceAgentId: 'agent_voice',
      maxBodyBytes: 16 * 1024, chatRatePerMin: 1000, tokenRatePerMin: 6, env, ids: {}, version: '1.0.0',
      toolRatePerMin: 600, toolAuthFailRatePerMin: 10, allowQueryToken: false, trustedProxies: [],
      maxChatsPerDay: 300, maxCallsPerDay: 60, maxTurnsPerSession: 40,
      ...config,
    },
    inventory, probeRetell: async () => 'ok', sendWhatsApp: async () => ({ ok: true }), log: (e) => logs.push(e), budget,
    fetchImpl: fetchImpl ?? (async (u) => { throw new Error(`no network in tests: ${String(u).slice(0, 40)}`); }),
    ...(realBrain ? {} : { brain: createFakeBrain() }),
    ...options,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = (p, body, init = {}) => fetch(base + p, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    ...init,
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...(init.headers ?? {}) },
  });
  try {
    await fn({ app, call, logs, budget, dataDir });
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

test('the routes are registered: start and end are browser POST routes, start spends a calls unit', () => {
  assert.ok(BROWSER_ROUTES.has('/v1/call/start'));
  assert.ok(BROWSER_ROUTES.has('/v1/call/end'));
  assert.equal(BILLABLE_ROUTES.get('/v1/call/start'), 'calls');
  assert.equal(BILLABLE_ROUTES.has('/v1/call/end'), false);
  assert.equal(BILLABLE_ROUTES.has('/v1/call/status'), false);
  assert.equal(BILLABLE_ROUTES.get('/v1/call/token'), 'calls', 'the dead Retell route is left as it is');
});

test('switch off (the default): status says not available, start is 503 not_available and the day\'s unit is given back', async () => {
  await withCalls({}, async ({ call, budget }) => {
    const st = await call('/v1/call/status');
    assert.equal(st.status, 200);
    assert.deepEqual(await st.json(), { available: false });
    const start = await call('/v1/call/start', { sdp: OFFER, locale: 'en', page: '/' });
    assert.equal(start.status, 503);
    assert.deepEqual(await start.json(), { error: 'not_available' });
    assert.equal(budget.counters().calls, 0);
    const end = await call('/v1/call/end', { callId: 'rtc_x' });
    assert.equal(end.status, 200);
    assert.deepEqual(await end.json(), { ok: false });
  });
});

test('GET /v1/call/<id>/context tells the web calls the page is still there (the abandoned-page timer)', async () => {
  const webcalls = fakeWebcalls();
  await withCalls({ config: { webCall: true }, options: { webcalls } }, async ({ call }) => {
    const res = await call('/v1/call/rtc_fake/context');
    assert.equal(res.status, 200);
    assert.deepEqual(webcalls.seen.polled, ['rtc_fake']);
  });
});

test('a context poll the per-IP limiter refuses (429) still tells the web calls the page is there (review 151 r1 L1)', async () => {
  const webcalls = fakeWebcalls();
  await withCalls({ config: { webCall: true }, options: { webcalls } }, async ({ call }) => {
    // The per-IP bucket (120 a minute) refills on the real clock, two a second: on a busy machine 121 polls that take
    // over half a second all pass (VPS deploy 16 Dec 2026). So poll until the first refusal; 121 is the least it takes.
    let last = null;
    let sent = 0;
    while (sent < 600) {
      last = await call('/v1/call/rtc_fake/context');
      sent += 1;
      if (last.status === 429) break;
      assert.equal(last.status, 200, `poll ${sent}`);
    }
    assert.equal(last.status, 429, 'a poll over the per-IP limit is refused');
    assert.ok(sent >= 121, `the first ${sent - 1} polls pass (120 a minute)`);
    assert.equal(webcalls.seen.polled.length, sent, 'and the refused one still counts as a sign of life');
  });
});

test('every route is origin-checked, fail-closed', async () => {
  const webcalls = fakeWebcalls();
  await withCalls({ options: { webcalls } }, async ({ call }) => {
    for (const origin of ['https://evil.example', 'null']) {
      const init = { headers: { Origin: origin } };
      assert.equal((await call('/v1/call/status', undefined, init)).status, 403, `status ${origin}`);
      assert.equal((await call('/v1/call/start', { sdp: OFFER }, init)).status, 403, `start ${origin}`);
      assert.equal((await call('/v1/call/end', { callId: 'rtc_fake' }, init)).status, 403, `end ${origin}`);
    }
    // No Origin header at all.
    const base = (await call('/v1/call/status')).url.replace(/\/v1\/call\/status$/, '');
    assert.equal((await fetch(`${base}/v1/call/status`)).status, 403);
    assert.equal(webcalls.seen.start.length, 0);
    assert.equal(webcalls.seen.end.length, 0);
  });
});

test('status answers { available } only (the reason stays in the log, once per change); GET or POST', async () => {
  const webcalls = fakeWebcalls();
  webcalls.statusAnswer = { available: false, why: 'minutes' };
  await withCalls({ options: { webcalls } }, async ({ call, logs }) => {
    const res = await call('/v1/call/status');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { available: false });
    await call('/v1/call/status');
    assert.deepEqual(logs.filter((e) => e.evt === 'webcall.status').map((e) => e.why), ['minutes'], 'logged once, not per ask');
    webcalls.statusAnswer = { available: true };
    assert.deepEqual(await (await call('/v1/call/status')).json(), { available: true });
    assert.deepEqual(await (await call('/v1/call/status', {})).json(), { available: true });
    assert.equal((await call('/v1/call/status', undefined, { method: 'DELETE' })).status, 405);
  });
});

test('start passes the offer through (locale, page and attr cleaned), charges one calls unit and records the start', async () => {
  const webcalls = fakeWebcalls();
  await withCalls({ options: { webcalls } }, async ({ call, budget, app }) => {
    const res = await call('/v1/call/start', { sdp: OFFER, locale: 'ar-SA', page: '/ar/properties/', attr: { ...ATTR, evil: 'x' } });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { sdp: ANSWER, callId: 'rtc_fake', maxSeconds: 300 });
    assert.equal(webcalls.seen.start.length, 1);
    const [input] = webcalls.seen.start;
    assert.equal(input.sdp, OFFER);
    assert.equal(input.locale, 'ar');
    assert.equal(input.page, '/ar/properties/');
    assert.deepEqual(input.attr, { anon_id: ATTR.anon_id, session_id: ATTR.session_id, ref: ATTR.ref, listing_id: null });
    assert.equal(budget.counters().calls, 1);
    const ev = app.db.db.prepare("SELECT name, props FROM events WHERE name = 'concierge_webcall_start'").all();
    assert.equal(ev.length, 1);
    assert.equal(JSON.parse(ev[0].props).conversation_id, 'rtc_fake');
    // A page the site does not have is no page.
    await call('/v1/call/start', { sdp: OFFER, locale: 'en', page: 'https://evil.example/x' });
    assert.equal(webcalls.seen.start[1].page, null);
  });
});

test('start failures give the unit back: NOT_AVAILABLE 503 not_available, AI_UNAVAILABLE 503 ai_unavailable, BAD_BODY 400', async () => {
  const webcalls = fakeWebcalls();
  await withCalls({ options: { webcalls } }, async ({ call, budget }) => {
    for (const [code, status, error] of [['NOT_AVAILABLE', 503, 'not_available'], ['AI_UNAVAILABLE', 503, 'ai_unavailable'], ['BAD_BODY', 400, 'bad_request']]) {
      webcalls.startAnswer = Object.assign(new Error('x'), { code });
      const res = await call('/v1/call/start', { sdp: OFFER, locale: 'en' });
      assert.equal(res.status, status, code);
      assert.equal((await res.json()).error, error, code);
      assert.equal(budget.counters().calls, 0, `${code}: the unit is given back`);
    }
    // A body of the wrong shape never reaches the runner and spends nothing.
    const bad = await call('/v1/call/start', { sdp: OFFER, locale: 7 });
    assert.equal(bad.status, 400);
    assert.equal(webcalls.seen.start.length, 3);
    assert.equal(budget.counters().calls, 0);
  });
});

test('end passes the call id through as a string; ok says whether a live call ended; a text/plain beacon is taken too', async () => {
  const webcalls = fakeWebcalls();
  await withCalls({ options: { webcalls } }, async ({ call }) => {
    assert.deepEqual(await (await call('/v1/call/end', { callId: 'rtc_fake' })).json(), { ok: true });
    const beacon = await call('/v1/call/end', JSON.stringify({ callId: 'rtc_fake' }), { headers: { 'Content-Type': 'text/plain;charset=UTF-8' } });
    assert.equal(beacon.status, 200);
    webcalls.seen.end.pop();
    // Only end: start and status stay JSON-only.
    assert.equal((await call('/v1/call/start', JSON.stringify({ sdp: OFFER }), { headers: { 'Content-Type': 'text/plain' } })).status, 415);
    assert.equal((await call('/v1/call/status', '{}', { headers: { 'Content-Type': 'text/plain' } })).status, 415);
    assert.deepEqual(await (await call('/v1/call/end', { callId: 42 })).json(), { ok: false });
    assert.deepEqual(await (await call('/v1/call/end', {})).json(), { ok: false });
    assert.deepEqual(webcalls.seen.end, [['rtc_fake', 'visitor'], ['42', 'visitor'], ['', 'visitor']]);
  });
});

test('a 25 KB offer is accepted on start; the other call routes keep the 16 KB body cap (413)', async () => {
  const webcalls = fakeWebcalls();
  await withCalls({ options: { webcalls } }, async ({ call }) => {
    const big = `${OFFER}${'a=x-padding\r\n'.repeat(2000)}`;
    assert.ok(big.length > 25_000);
    const start = await call('/v1/call/start', { sdp: big, locale: 'en' });
    assert.equal(start.status, 200, 'not refused for its size (the runner checks the offer itself)');
    assert.equal(webcalls.seen.start[0].sdp, big);
    assert.equal((await call('/v1/call/end', { callId: 'rtc_fake', pad: big })).status, 413);
    assert.equal((await call('/v1/call/status', { pad: big })).status, 413);
    assert.equal((await call('/v1/call/start', { sdp: `${big}${'b'.repeat(20 * 1024)}` })).status, 413, 'start has a cap too (32 KB)');
  });
});

test('start sits on the tight token limiter (6 a minute per IP), like the old call token', async (t) => {
  stopClock(t);
  const webcalls = fakeWebcalls();
  // A share of the day (lib/budget.mjs) bigger than the limiter, so the limiter is what this sees.
  await withCalls({ options: { webcalls, budget: createBudget({ maxCalls: 60, maxCallsPerIp: 60 }) } }, async ({ call }) => {
    const codes = [];
    for (let i = 0; i < 7; i++) codes.push((await call('/v1/call/start', { sdp: OFFER, locale: 'en' })).status);
    assert.deepEqual(codes, [200, 200, 200, 200, 200, 200, 429]);
    assert.equal((await call('/v1/call/status')).status, 200, 'status is on the chat limiter');
  });
});

test('end to end: the real runner with the brain\'s call prompt, a fake OpenAI and a fake sideband; the key appears nowhere', async () => {
  FakeWS.all.length = 0;
  const openai = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    openai.push({ url: u, init });
    if (u === 'https://api.openai.com/v1/realtime/calls') return new Response(ANSWER, { status: 201, headers: { Location: '/v1/realtime/calls/rtc_e2e' } });
    if (u === 'https://api.openai.com/v1/realtime/calls/rtc_e2e/hangup') return new Response('', { status: 200 });
    throw new Error(`no network in tests: ${u.slice(0, 40)}`);
  };
  await withCalls({ realBrain: true, config: { webCall: true, webCallMaxS: 300, webCallMaxLive: 3, webCallMinPerDay: 120, webCallModel: 'gpt-realtime-2.1', webCallVoice: 'marin', webCallEffort: 'none' }, options: { WebSocketImpl: FakeWS }, fetchImpl }, async ({ call, logs, dataDir, budget }) => {
    assert.deepEqual(await (await call('/v1/call/status')).json(), { available: true });
    const res = await call('/v1/call/start', { sdp: OFFER, locale: 'en', page: '/properties/', attr: ATTR });
    const text = await res.text();
    assert.equal(res.status, 200, text);
    assert.deepEqual(JSON.parse(text), { sdp: ANSWER, callId: 'rtc_e2e', maxSeconds: 300 });
    assert.equal(text.includes(KEY), false);
    assert.equal(budget.counters().calls, 1);
    const [created] = openai;
    assert.equal(created.init.headers.Authorization, `Bearer ${KEY}`);
    const session = JSON.parse(created.init.body.get('session'));
    assert.ok(session.instructions.includes('## On a website voice call'));
    assert.equal(session.instructions.includes('## On the website\n'), false);
    assert.deepEqual(session.tools.map((t) => t.name), ['search_properties', 'show_property', 'listing_details', 'search_units', 'create_lead']);
    assert.equal(FakeWS.all.length, 1);
    assert.equal(FakeWS.all[0].url, 'wss://api.openai.com/v1/realtime?call_id=rtc_e2e');
    const ctx = await (await call('/v1/call/rtc_e2e/context')).json();
    assert.deepEqual([ctx.listings, ctx.ended], [[], false]);
    assert.deepEqual(await (await call('/v1/call/end', { callId: 'rtc_e2e' })).json(), { ok: true });
    assert.ok(openai.some((r) => r.url.endsWith('/rtc_e2e/hangup')));
    assert.equal((await (await call('/v1/call/rtc_e2e/context')).json()).ended, true);
    const rec = JSON.parse(fs.readFileSync(path.join(dataDir, 'calls.jsonl'), 'utf8').trim());
    assert.equal(rec.callId, 'rtc_e2e');
    assert.equal(rec.endedBy, 'visitor');
    assert.equal(JSON.stringify(logs).includes(KEY), false, 'the key is in no log line');
    assert.ok(logs.some((e) => e.evt === 'webcall.start'));
    assert.ok(logs.some((e) => e.evt === 'webcall.end'));
  });
});

test('the Team page\'s Website AI chat switch off (web_chat_enabled 0): /v1/call/status says switched_off, no call starts; on again, available', async () => {
  const openai = [];
  const fetchImpl = async (url) => { openai.push(String(url)); throw new Error(`no network in tests: ${String(url).slice(0, 40)}`); };
  const config = { webCall: true, webCallMaxS: 300, webCallMaxLive: 3, webCallMinPerDay: 120, webCallModel: 'gpt-realtime-2.1', webCallVoice: 'marin', webCallEffort: 'none' };
  await withCalls({ realBrain: true, config, options: { WebSocketImpl: FakeWS }, fetchImpl }, async ({ app, call, logs, budget }) => {
    // Stop everything (or the switch itself) turns it off; the real lib/webcall.mjs reads it through index.mjs.
    app.team.setSetting('web_chat_enabled', '0', { by: 'system' });
    const sockets = FakeWS.all.length;
    // The page's GET, and the POST form the chat pipeline serves.
    for (const st of [await call('/v1/call/status'), await call('/v1/call/status', {})]) {
      assert.equal(st.status, 200);
      assert.deepEqual(await st.json(), { available: false }, 'the reason stays on the server');
    }
    assert.deepEqual(logs.filter((e) => e.evt === 'webcall.status').map((e) => e.why), ['switched_off']);
    const start = await call('/v1/call/start', { sdp: OFFER, locale: 'en', page: '/' });
    assert.equal(start.status, 503);
    assert.deepEqual(await start.json(), { error: 'not_available' });
    assert.equal(budget.counters().calls, 0, 'the day\'s unit is given back');
    assert.deepEqual(openai, [], 'OpenAI is never asked');
    assert.equal(FakeWS.all.length, sockets, 'and no sideband opens');
    // On again: the same rig answers yes, so it was the switch.
    app.team.setSetting('web_chat_enabled', '1', { by: 'system' });
    assert.deepEqual(await (await call('/v1/call/status')).json(), { available: true });
    assert.deepEqual(logs.filter((e) => e.evt === 'webcall.status').map((e) => e.why), ['switched_off', null]);
  });
});

test('shutdown (app.drain, review r1 #1) waits for the live calls\' hang-ups, bounded, and no new call starts meanwhile', async (t) => {
  let releaseHangup;
  const hangGate = new Promise((resolve) => { releaseHangup = resolve; });
  const openai = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    openai.push(u);
    if (u === 'https://api.openai.com/v1/realtime/calls') return new Response(ANSWER, { status: 201, headers: { Location: `/v1/realtime/calls/rtc_sd${openai.length}` } });
    if (u.endsWith('/hangup')) { await hangGate; return new Response('', { status: 200 }); }
    throw new Error(`no network in tests: ${u.slice(0, 40)}`);
  };
  const config = { webCall: true, webCallMaxS: 300, webCallMaxLive: 3, webCallMinPerDay: 120, webCallModel: 'gpt-realtime-2.1', webCallVoice: 'marin', webCallEffort: 'none' };
  await withCalls({ realBrain: true, config, options: { WebSocketImpl: FakeWS }, fetchImpl }, async ({ app, call }) => {
    assert.equal((await call('/v1/call/start', { sdp: OFFER, locale: 'en' })).status, 200);
    let drained = false;
    const draining = app.drain({ waitMs: 3000 }).then(() => { drained = true; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(openai.some((u) => u.endsWith('/rtc_sd1/hangup')), 'the hang-up has left');
    assert.equal(drained, false, 'the drain waits for it');
    assert.deepEqual(await (await call('/v1/call/status')).json(), { available: false });
    assert.equal((await call('/v1/call/start', { sdp: OFFER, locale: 'en' })).status, 503);
    releaseHangup();
    await draining;
    assert.equal(drained, true);
  });
  // Bounded: a hang-up that never answers holds the drain no longer than waitMs.
  await withCalls({ realBrain: true, config, options: { WebSocketImpl: FakeWS }, fetchImpl: async (url) => {
    const u = String(url);
    if (u === 'https://api.openai.com/v1/realtime/calls') return new Response(ANSWER, { status: 201, headers: { Location: '/v1/realtime/calls/rtc_stuck' } });
    return new Promise(() => {});
  } }, async ({ app, call }) => {
    const start = await call('/v1/call/start', { sdp: OFFER, locale: 'en' });
    assert.equal(start.status, 200);
    await start.text(); // the request is over before the test takes the timers
    await endsAt(t, 100, () => app.drain({ waitMs: 100 }), 'the drain');
  });
});
