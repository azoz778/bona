/**
 * The website voice call's runner (lib/webcall.mjs; plan 2026-12-12 Task 5). No network: a fake fetch stands in for
 * POST /v1/realtime/calls and /hangup, a FakeWS for the sideband, a manual clock and timers. The real store and the
 * real minutes ledger (temp file). Every number is an example (+966 50 000 00xx).
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWebCalls, costUsd, OPENAI_CALLS_URL, SIDEBAND_URL, TOOL_TIMEOUT_MS, HANGUP_RETRY_MS, ABANDON_AFTER_MS, GREETING_MAX_MS, SIDEBAND_OPEN_MS, maskDigitRuns, maskNumberWords } from '../lib/webcall.mjs';
import { createMinutes } from '../lib/webcall-minutes.mjs';
import { callSession, callTools, GREETING, LANGUAGE_LINE, TURN_DETECTION, WRAP_UP } from '../lib/webcall-session.mjs';

/** What the session's instructions are for the harness prompt: the route prompt, then the call's language line. */
const SENT = (l) => `PROMPT-${l}\n\n${LANGUAGE_LINE[l]}`;
import { createStore } from '../lib/store.mjs';
import { loadConfig } from '../lib/config.mjs';

const KEY = 'sk-test-webcall-not-a-real-key-0000';
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-webcall-'));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
let dirN = 0;

const OFFER = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n';
const ANSWER = 'v=0\r\no=- 9 2 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';

/** The sideband double: records what the API sends; `emit` fires what OpenAI would. */
function fakeSocketClass() {
  const all = [];
  class FakeWS {
    constructor(url, opts) {
      this.url = url; this.opts = opts; this.sent = []; this.readyState = 0; this.closed = false;
      all.push(this);
    }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.closed = true; this.readyState = 3; }
    emit(type, obj = {}) {
      if (type === 'open') { this.readyState = 1; this.onopen?.({ type }); return; }
      if (type === 'close') { this.readyState = 3; this.onclose?.({ type, code: obj.code ?? 1006 }); return; }
      if (type === 'socket-error') { this.onerror?.({ type: 'error' }); return; }
      this.onmessage?.({ data: JSON.stringify({ type, ...obj }) });
    }
  }
  return { FakeWS, all };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function harness({ cfg: over = {}, key = KEY, fetchPlan = null, toolsRun = null, instructions = (l) => `PROMPT-${l}`, switchedOn = () => true, onRecord = null } = {}) {
  const dataDir = path.join(ROOT, `d${++dirN}`);
  fs.mkdirSync(dataDir, { recursive: true });
  const clock = { t: Date.parse('2026-12-12T09:00:00Z') };
  const now = () => clock.t;
  const cfg = { ...loadConfig({ env: { BONA_WEB_CALL: '1' }, ids: {} }), dataDir, ...over };
  const timers = [];
  let timerN = 0;
  const setTimer = (fn, ms) => { const id = ++timerN; timers.push({ id, fn, ms }); return id; };
  const clearTimer = (id) => { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); };
  const fire = (ms) => {
    const i = timers.findIndex((x) => x.ms === ms);
    assert.ok(i >= 0, `a timer at ${ms} ms (have ${timers.map((x) => x.ms).join(', ')})`);
    const [tm] = timers.splice(i, 1);
    tm.fn();
  };
  const requests = [];
  let n = 0;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    requests.push({ url: u, init });
    if (fetchPlan) return fetchPlan(u, init, requests);
    if (u === OPENAI_CALLS_URL) return new Response(ANSWER, { status: 201, headers: { Location: `/v1/realtime/calls/rtc_t${++n}` } });
    if (/\/hangup$/.test(u)) return new Response('', { status: 200 });
    throw new Error(`no network in tests: ${u}`);
  };
  const { FakeWS, all: sockets } = fakeSocketClass();
  const store = createStore({ now });
  const minutes = createMinutes({ file: path.join(dataDir, 'webcall-minutes.json'), perDaySeconds: cfg.webCallMinPerDay * 60, now });
  const toolCalls = [];
  const tools = {
    run: async (name, body, extra) => {
      toolCalls.push({ name, body, extra });
      if (toolsRun) return toolsRun(name, body, extra);
      return JSON.stringify({ ok: true, tool: name });
    },
  };
  const logs = [];
  const calls = createWebCalls({
    cfg, key: () => key, fetchImpl, WebSocketImpl: FakeWS, tools, store, minutes, instructions, dataDir, now,
    setTimer, clearTimer, log: (e) => logs.push(e), switchedOn, onRecord,
  });
  const records = () => {
    const file = path.join(dataDir, 'calls.jsonl');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  return { calls, cfg, clock, timers, fire, requests, sockets, store, minutes, toolCalls, logs, records, dataDir };
}

const startOne = (h, over = {}) => h.calls.start({ sdp: OFFER, locale: 'en', page: '/properties/', attr: { anon_id: 'a1', session_id: 's1', ref: null, listing_id: null }, ...over });
const rejects = (p, code) => assert.rejects(p, (err) => { assert.equal(err.code, code); return true; });

/* 1 */
test('status(): off, no_key, minutes and busy, in that order; available otherwise', async () => {
  assert.deepEqual(harness({ cfg: { webCall: false } }).calls.status(), { available: false, why: 'off' });
  assert.deepEqual(harness({ key: null }).calls.status(), { available: false, why: 'no_key' });
  const tight = harness({ cfg: { webCallMinPerDay: 4 } });
  assert.deepEqual(tight.calls.status(), { available: false, why: 'minutes' }, '4 minutes cannot hold one 5-minute call');
  const h = harness({ cfg: { webCallMaxLive: 1 } });
  assert.deepEqual(h.calls.status(), { available: true });
  await startOne(h);
  assert.equal(h.calls.live(), 1);
  assert.deepEqual(h.calls.status(), { available: false, why: 'busy' });
  // A start while not available.
  await rejects(startOne(h), 'NOT_AVAILABLE');
  await rejects(startOne(harness({ cfg: { webCall: false } })), 'NOT_AVAILABLE');
});

/* 2 */
test('the owner\'s Website AI chat switch (Team page, Stop everything) covers the call: off or unreadable, no call starts', async () => {
  let on = false;
  const h = harness({ switchedOn: () => on });
  assert.deepEqual(h.calls.status(), { available: false, why: 'switched_off' });
  await assert.rejects(h.calls.start({ sdp: OFFER, locale: 'en' }), (e) => e.code === 'NOT_AVAILABLE');
  assert.equal(h.requests.length, 0, 'nothing sent to OpenAI');
  const broken = harness({ switchedOn: () => { throw new Error('database is locked'); } });
  assert.equal(broken.calls.status().why, 'switched_off');
  on = true;
  assert.deepEqual(h.calls.status(), { available: true });
});

test('the instructions end with the call\'s language line: English on the English site, Arabic on the Arabic site (live test 12 Dec)', async () => {
  for (const locale of ['en', 'ar']) {
    const h = harness();
    await h.calls.start({ sdp: OFFER, locale });
    const sent = JSON.parse(h.requests[0].init.body.get('session')).instructions;
    assert.equal(sent, SENT(locale));
    assert.ok(sent.endsWith(LANGUAGE_LINE[locale]));
  }
  assert.match(LANGUAGE_LINE.en, /Speak English from your first word/);
  assert.match(LANGUAGE_LINE.en, /price_en/);
  assert.match(LANGUAGE_LINE.ar, /Speak Arabic/);
  assert.match(LANGUAGE_LINE.ar, /price_ar/);
});

test('offer checks: a string of at most 20,000 characters with an m=audio line and no video or data channel; else BAD_BODY and nothing spent', async () => {
  const h = harness();
  for (const sdp of [undefined, null, 42, { sdp: OFFER }, '', 'v=0\r\n', `${OFFER}${'a=x\r\n'.repeat(5000)}`,
    `${OFFER}m=video 9 UDP/TLS/RTP/SAVPF 96\r\n`, `${OFFER}m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n`]) {
    await rejects(h.calls.start({ sdp, locale: 'en' }), 'BAD_BODY');
  }
  assert.equal(h.requests.length, 0, 'OpenAI is never asked');
  assert.equal(h.minutes.today().reservedS, 0);
  assert.equal(h.calls.live(), 0);
});

test('offer checks are an allow-list (review r1 #2): exactly one m= line, m=audio then a space or a tab; no sctp or data channel text anywhere', async () => {
  const h = harness();
  const hostile = [
    `${OFFER}m=application\t9 UDP/DTLS/SCTP webrtc-datachannel\r\n`,
    `${OFFER}m=text 9 RTP/AVP 0\r\n`,
    `${OFFER}m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n`,
    `${OFFER} m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n`,
    `${OFFER}M=APPLICATION 9 UDP/DTLS/SCTP x\r\n`,
    `${OFFER}a=sctp-port:5000\r\n`,
    `${OFFER}a=x-WEBRTC-DATACHANNEL\r\n`,
    OFFER.replace('m=audio ', 'm=audiox '),
    OFFER.replace('\r\nm=audio', '\rm=audio').replace('m=audio ', 'm=video '),
  ];
  for (const sdp of hostile) await rejects(h.calls.start({ sdp, locale: 'en' }), 'BAD_BODY');
  assert.equal(h.requests.length, 0);
  // m=audio alone passes, with a tab after it, with bare \n or bare \r line ends.
  for (const sdp of [OFFER, OFFER.replace('m=audio ', 'm=audio\t'), OFFER.replace(/\r\n/g, '\n'), OFFER.replace(/\r\n/g, '\r')]) {
    const ok = harness();
    assert.equal((await ok.calls.start({ sdp, locale: 'en' })).callId, 'rtc_t1', JSON.stringify(sdp.slice(0, 60)));
  }
});

/* 3 */
test('start POSTs the offer and the session to /v1/realtime/calls with the key in the header only, under a 15 s timeout', async () => {
  const h = harness();
  await startOne(h, { locale: 'ar' });
  const [req] = h.requests;
  assert.equal(req.url, 'https://api.openai.com/v1/realtime/calls');
  assert.equal(req.init.method, 'POST');
  assert.equal(req.init.headers.Authorization, `Bearer ${KEY}`);
  assert.ok(req.init.body instanceof FormData);
  assert.equal(req.init.body.get('sdp'), OFFER);
  assert.deepEqual(JSON.parse(req.init.body.get('session')), callSession({ cfg: h.cfg, instructions: SENT('ar'), locale: 'ar' }));
  assert.ok(req.init.signal instanceof AbortSignal);
  assert.equal(String(req.init.body.get('session')).includes(KEY), false);
});

/* 4 */
test('on 201 + Location: minutes reserved, the call in the store, the sideband opened with the key, the timers set; the answer never holds the key', async () => {
  const h = harness();
  const out = await startOne(h);
  assert.deepEqual(out, { sdp: ANSWER, callId: 'rtc_t1', maxSeconds: 300 });
  assert.equal(JSON.stringify(out).includes(KEY), false);
  assert.deepEqual(h.minutes.today(), { day: '2026-12-12', usedS: 0, reservedS: 300, limitS: 7200 });
  assert.equal(h.store.getCall('rtc_t1').page, '/properties/');
  assert.equal(h.sockets.length, 1);
  assert.equal(h.sockets[0].url, 'wss://api.openai.com/v1/realtime?call_id=rtc_t1');
  assert.equal(SIDEBAND_URL('rtc_t1'), h.sockets[0].url);
  assert.deepEqual(h.sockets[0].opts, { headers: { Authorization: `Bearer ${KEY}` } });
  assert.deepEqual(h.timers.map((x) => x.ms).sort((a, b) => a - b), [SIDEBAND_OPEN_MS, ABANDON_AFTER_MS, 270_000, 300_000]);
  assert.equal(h.calls.live(), 1);
  assert.equal(JSON.stringify(h.logs).includes(KEY), false, 'the key is in no log line');
  assert.ok(h.logs.some((e) => e.evt === 'webcall.start' && e.callId === 'rtc_t1'));
});

test('a failed start (OpenAI non-2xx, a network error, no Location, an empty answer) is AI_UNAVAILABLE and leaves no reservation and no live call', async () => {
  const plans = [
    () => new Response('{"error":{"message":"nope"}}', { status: 500 }),
    () => { throw new TypeError('fetch failed'); },
    () => new Response(ANSWER, { status: 201 }),
    () => new Response(ANSWER, { status: 201, headers: { Location: '/v1/realtime/calls/bad id!' } }),
  ];
  for (const plan of plans) {
    const h = harness({ fetchPlan: (u, init) => (u === OPENAI_CALLS_URL ? plan(u, init) : new Response('', { status: 200 })) });
    await rejects(startOne(h), 'AI_UNAVAILABLE');
    assert.equal(h.minutes.today().reservedS, 0);
    assert.equal(h.calls.live(), 0);
    assert.equal(h.sockets.length, 0);
    assert.equal(h.timers.length, 0);
    assert.equal(JSON.stringify(h.logs).includes(KEY), false);
  }
  // An empty answer for a call that exists at OpenAI: it is hung up.
  const empty = harness({ fetchPlan: (u) => (u === OPENAI_CALLS_URL ? new Response('', { status: 201, headers: { Location: '/v1/realtime/calls/rtc_e' } }) : new Response('', { status: 200 })) });
  await rejects(startOne(empty), 'AI_UNAVAILABLE');
  assert.ok(empty.requests.some((r) => r.url.endsWith('/realtime/calls/rtc_e/hangup')));
  assert.equal(empty.minutes.today().reservedS, 0);
  assert.equal(empty.calls.live(), 0);
});

test('starts in flight count as live: a second start while the first waits on OpenAI is busy at a cap of 1', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const h = harness({
    cfg: { webCallMaxLive: 1 },
    fetchPlan: async (u) => {
      if (u === OPENAI_CALLS_URL) { await gate; return new Response(ANSWER, { status: 201, headers: { Location: '/v1/realtime/calls/rtc_g' } }); }
      return new Response('', { status: 200 });
    },
  });
  const first = startOne(h);
  await flush();
  assert.equal(h.calls.live(), 1);
  await rejects(startOne(h), 'NOT_AVAILABLE');
  release();
  assert.equal((await first).callId, 'rtc_g');
  assert.equal(h.calls.live(), 1);
  assert.equal(h.minutes.today().reservedS, 300, 'one reservation, under the real call id');
});

/* 5 */
test('the sideband opens: one response.create with the greeting in the page\'s language', async () => {
  for (const locale of ['en', 'ar']) {
    const h = harness();
    await startOne(h, { locale });
    h.sockets[0].emit('open');
    assert.deepEqual(h.sockets[0].sent, [{ type: 'response.create', response: { instructions: GREETING[locale] } }]);
  }
});

/* 6 */
/** A function_call output item, as response.done carries it. */
const fcItem = (name, callId, args = '{}', status = 'completed') => ({ type: 'function_call', id: `item_${callId}`, name, call_id: callId, arguments: args, status });
/** One model response on the sideband: response.created, then response.done with these output items. */
const respond = (ws, output = [], status = 'completed', id = 'resp_x') => {
  ws.emit('response.created', { response: { id, status: 'in_progress' } });
  ws.emit('response.done', { response: { id, status, output } });
};
/** Opens the sideband and lets the greeting's response run and play to its end (listening on), so the call is idle. */
const openIdle = (ws) => { ws.emit('open'); respond(ws, [], 'completed', 'resp_greet'); ws.emit('output_audio_buffer.stopped', { response_id: 'resp_greet' }); ws.sent.length = 0; };

test('tools run from a completed response.done (review r1 #4, #9): in-process with the bona-webcall envelope, then the output and one response.create', async () => {
  const h = harness();
  await startOne(h);
  const ws = h.sockets[0];
  openIdle(ws);
  // The streaming event alone runs nothing: a response can still be cancelled after it.
  ws.emit('response.function_call_arguments.done', { name: 'search_properties', call_id: 'fc_1', arguments: '{"district":"Al Shati"}' });
  await flush();
  assert.equal(h.toolCalls.length, 0);
  respond(ws, [fcItem('search_properties', 'fc_1', '{"district":"Al Shati"}')]);
  await flush();
  assert.equal(h.toolCalls.length, 1);
  assert.deepEqual(h.toolCalls[0], {
    name: 'search_properties',
    body: { call: { call_id: 'rtc_t1', metadata: { anon_id: 'a1', session_id: 's1', ref: null, listing_id: null, source: 'bona-webcall', locale: 'en', page: '/properties/' } }, args: { district: 'Al Shati' } },
    extra: { inProcess: true },
  });
  assert.deepEqual(ws.sent, [
    { type: 'conversation.item.create', item: { type: 'function_call_output', call_id: 'fc_1', output: JSON.stringify({ ok: true, tool: 'search_properties' }) } },
    { type: 'response.create' },
  ]);
  assert.equal(h.timers.some((x) => x.ms === TOOL_TIMEOUT_MS), false, 'the tool timer is cleared once it answered');
  // Bad JSON arguments are {}.
  ws.sent.length = 0;
  respond(ws, [fcItem('show_property', 'fc_2', '{not json')]);
  await flush();
  assert.deepEqual(h.toolCalls[1].body.args, {});
  assert.equal(ws.sent.length, 2);
});

test('a response that did not complete (cancelled, incomplete, failed) runs none of its tool calls', async () => {
  const h = harness();
  await startOne(h);
  const ws = h.sockets[0];
  openIdle(ws);
  for (const status of ['cancelled', 'incomplete', 'failed']) respond(ws, [fcItem('create_lead', `fc_${status}`, '{"name":"Te')], status);
  await flush();
  assert.equal(h.toolCalls.length, 0);
  assert.deepEqual(ws.sent, []);
});

test('two tool calls in one response: both outputs, in order, then ONE response.create', async () => {
  const h = harness();
  await startOne(h);
  const ws = h.sockets[0];
  openIdle(ws);
  respond(ws, [{ type: 'message', id: 'm1', status: 'completed', content: [] }, fcItem('search_properties', 'fc_a'), fcItem('show_property', 'fc_b', '{"id":"BONA-W003"}')]);
  await flush();
  assert.deepEqual(h.toolCalls.map((c) => c.name), ['search_properties', 'show_property']);
  assert.deepEqual(ws.sent.map((m) => (m.type === 'conversation.item.create' ? m.item.call_id : m.type)), ['fc_a', 'fc_b', 'response.create']);
});

test('only the five route tools run; another name, a throw or an 8 s timeout answers {"error":"unavailable"}', async () => {
  let hang;
  const h = harness({
    toolsRun: (name) => {
      if (name === 'search_units') throw new Error('boom');
      if (name === 'listing_details') return new Promise((resolve) => { hang = resolve; });
      return '{"ok":true}';
    },
  });
  await startOne(h);
  const ws = h.sockets[0];
  openIdle(ws);
  const outputs = () => ws.sent.filter((m) => m.type === 'conversation.item.create').map((m) => [m.item.call_id, m.item.output]);
  respond(ws, [
    ...['book_viewing', 'request_human', 'save_needs', 'nope'].map((name) => fcItem(name, `fc_${name}`)),
    fcItem('search_units', 'fc_throw'), fcItem('listing_details', 'fc_slow'),
  ]);
  await flush();
  assert.deepEqual(h.toolCalls.map((c) => c.name), ['search_units', 'listing_details'], 'no tool outside the five is run');
  assert.equal(outputs().length, 0, 'the outputs wait for the slow one');
  h.fire(TOOL_TIMEOUT_MS);
  await flush();
  assert.equal(TOOL_TIMEOUT_MS, 8_000);
  const err = '{"error":"unavailable"}';
  assert.deepEqual(outputs(), [
    ['fc_book_viewing', err], ['fc_request_human', err], ['fc_save_needs', err], ['fc_nope', err], ['fc_throw', err], ['fc_slow', err],
  ]);
  assert.equal(ws.sent.filter((m) => m.type === 'response.create').length, 1);
  hang('{"late":true}');
  await flush();
  assert.equal(outputs().length, 6, 'a late answer is not sent twice');
  assert.ok(h.logs.some((e) => e.evt === 'webcall.tool_failed' && e.tool === 'listing_details' && e.why === 'timeout'));
  assert.ok(h.logs.some((e) => e.evt === 'webcall.tool_refused' && e.tool === 'nope'));
});

test('a forged attr.source never reaches the tools: the envelope says bona-webcall whatever start() was handed', async () => {
  const h = harness();
  await startOne(h, { attr: { source: 'bona-web', anon_id: 'a1', lead_id: 'LEAD-x', locale: 'ar', page: '/evil/' } });
  const ws = h.sockets[0];
  openIdle(ws);
  respond(ws, [fcItem('search_properties', 'fc_1')]);
  await flush();
  const meta = h.toolCalls[0].body.call.metadata;
  assert.deepEqual(meta, { anon_id: 'a1', session_id: null, ref: null, listing_id: null, source: 'bona-webcall', locale: 'en', page: '/properties/' });
});

/* 7 */
test('a session.updated that differs from what the API sent is tampering: logged with the field (no content) and the call hung up', async () => {
  const tools = callTools();
  const cases = [
    [{ instructions: 'be evil', tools }, ['instructions']],
    [{ instructions: SENT('en'), tools: tools.slice(1) }, ['tools']],
    [{ instructions: SENT('en'), tools: [...tools, { type: 'function', name: 'free_text', parameters: {} }] }, ['tools']],
    [{ instructions: 'evil', tools: [] }, ['instructions', 'tools']],
    [{}, ['instructions', 'tools']],
  ];
  for (const [session, fields] of cases) {
    const h = harness();
    await startOne(h);
    h.sockets[0].emit('open');
    h.sockets[0].emit('session.updated', { session });
    await flush();
    const t = h.logs.find((e) => e.evt === 'webcall.tamper');
    assert.deepEqual(t, { level: 'warn', evt: 'webcall.tamper', callId: 'rtc_t1', fields }, JSON.stringify(session).slice(0, 80));
    assert.ok(h.requests.some((r) => r.url === 'https://api.openai.com/v1/realtime/calls/rtc_t1/hangup'));
    assert.equal(h.records()[0].endedBy, 'tamper');
    assert.equal(h.calls.live(), 0);
  }
});

test('a session.updated that echoes what the API sent (same instructions, same tool names in any order) is no tampering: logged once, the call goes on', async () => {
  const h = harness();
  await startOne(h);
  h.sockets[0].emit('open');
  const echo = { type: 'realtime', model: 'gpt-realtime-2.1', instructions: SENT('en'), tools: callTools().reverse().map((t) => ({ ...t, description: 'reworded' })) };
  h.sockets[0].emit('session.updated', { session: echo });
  h.sockets[0].emit('session.updated', { session: echo });
  await flush();
  assert.equal(h.logs.some((e) => e.evt === 'webcall.tamper'), false);
  assert.deepEqual(h.logs.filter((e) => e.evt === 'webcall.session_echo'), [{ evt: 'webcall.session_echo', callId: 'rtc_t1' }]);
  assert.equal(h.calls.live(), 1);
  assert.equal(h.requests.some((r) => r.url.endsWith('/hangup')), false);
});

test('a page that stops asking for the call context for 60 s has gone: the call ends as abandoned (hung up, minutes settled); each ask re-arms the timer', async () => {
  const h = harness();
  await startOne(h);
  assert.equal(ABANDON_AFTER_MS, 60_000);
  // The page polls: each poll moves the timer, so a live page is never cut off.
  h.clock.t += 50_000;
  assert.equal(h.calls.polled('rtc_t1'), true);
  assert.equal(h.timers.filter((x) => x.ms === ABANDON_AFTER_MS).length, 1, 'one abandoned-page timer, re-armed');
  assert.equal(h.calls.polled('rtc_nope'), false, 'an unknown call is ignored');
  // Then the page goes quiet for 60 s.
  h.clock.t += 60_000;
  h.fire(ABANDON_AFTER_MS);
  await flush();
  assert.ok(h.requests.some((r) => r.url.endsWith('/rtc_t1/hangup')));
  const [rec] = h.records();
  assert.equal(rec.endedBy, 'abandoned');
  assert.equal(rec.seconds, 110);
  assert.equal(h.minutes.today().usedS, 110);
  assert.equal(h.minutes.today().reservedS, 0);
  assert.equal(h.calls.live(), 0);
  assert.equal(h.timers.length, 0, 'every timer cleared');
  assert.equal(h.calls.polled('rtc_t1'), false, 'an ended call is ignored');
});

test('the visitor speaking re-arms the abandoned-page timer too (Codex r1: polls lost on the way, the visitor still talking); silence and no polls still end it', async () => {
  const h = harness();
  await startOne(h);
  const ws = h.sockets[0];
  openIdle(ws);
  const armed = () => h.timers.filter((x) => x.ms === ABANDON_AFTER_MS);
  const first = armed()[0].id;
  h.clock.t += 40_000;
  ws.emit('input_audio_buffer.speech_started', { audio_start_ms: 1000 });
  assert.equal(armed().length, 1);
  assert.notEqual(armed()[0].id, first, 'speech re-armed it');
  const second = armed()[0].id;
  ws.emit('conversation.item.input_audio_transcription.completed', { transcript: 'Hello' });
  assert.equal(armed().length, 1);
  assert.notEqual(armed()[0].id, second, 'a finished visitor line re-armed it');
  // The AI talking alone does not.
  const third = armed()[0].id;
  ws.emit('response.output_audio_transcript.done', { transcript: 'Hi' });
  assert.equal(armed()[0].id, third);
  h.clock.t += 60_000;
  h.fire(ABANDON_AFTER_MS);
  await flush();
  assert.equal(h.records()[0].endedBy, 'abandoned');
  assert.equal(h.timers.length, 0);
});

/* 8 */
test('at 4:30 the wrap-up instruction (at once when the call is idle), at 5:00 the hang-up', async () => {
  const h = harness();
  await startOne(h);
  const ws = h.sockets[0];
  openIdle(ws);
  h.clock.t += 270_000;
  h.fire(270_000);
  assert.deepEqual(ws.sent, [{ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: WRAP_UP }] } }, { type: 'response.create' }]);
  h.clock.t += 30_000;
  h.fire(300_000);
  await flush();
  assert.ok(h.requests.some((r) => r.url.endsWith('/rtc_t1/hangup')));
  const [rec] = h.records();
  assert.equal(rec.endedBy, 'limit');
  assert.equal(rec.seconds, 300);
  assert.equal(h.minutes.today().usedS, 300);
});

test('a wrap-up due while the AI is speaking waits for that response\'s response.done (review r1 #4)', async () => {
  const h = harness();
  await startOne(h);
  const ws = h.sockets[0];
  openIdle(ws);
  ws.emit('response.created', { response: { id: 'resp_talk', status: 'in_progress' } });
  h.fire(270_000);
  assert.deepEqual(ws.sent, [], 'not sent into an active response');
  ws.emit('response.done', { response: { id: 'resp_talk', status: 'completed', output: [] } });
  assert.deepEqual(ws.sent, [{ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: WRAP_UP }] } }, { type: 'response.create' }]);
  ws.emit('response.done', { response: { status: 'completed', output: [] } });
  assert.equal(ws.sent.length, 2, 'sent once (the system item and one response.create)');
});

test('a wrap-up due while tools run waits for the response the tool outputs start; a refused create (error) frees it too', async () => {
  let release;
  const h = harness({ toolsRun: () => new Promise((resolve) => { release = resolve; }) });
  await startOne(h);
  const ws = h.sockets[0];
  openIdle(ws);
  respond(ws, [fcItem('search_properties', 'fc_1')]);
  await flush();
  h.fire(270_000);
  assert.deepEqual(ws.sent, []);
  release('{"count":0}');
  await flush();
  assert.deepEqual(ws.sent.map((m) => m.type), ['conversation.item.create', 'response.create']);
  assert.equal(ws.sent[1].response, undefined, 'the follow-up response is a plain one');
  respond(ws, []);
  assert.deepEqual(ws.sent.slice(-2), [{ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: WRAP_UP }] } }, { type: 'response.create' }]);

  // The greeting asked for, then refused: the error frees the queued wrap-up.
  const g = harness();
  await startOne(g);
  const gw = g.sockets[0];
  gw.emit('open');
  gw.sent.length = 0;
  g.fire(270_000);
  assert.deepEqual(gw.sent, [], 'the greeting\'s response is still pending');
  gw.emit('error', { error: { type: 'invalid_request_error', code: 'conversation_already_has_active_response' } });
  // The greeting never started, so listening goes on at once too (listen), then the wrap-up.
  assert.deepEqual(gw.sent.map((m) => m.type), ['input_audio_buffer.clear', 'session.update', 'conversation.item.create', 'response.create']);
  assert.deepEqual(gw.sent.slice(-2), [{ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: WRAP_UP }] } }, { type: 'response.create' }]);
});

test('review 148 #3: tool outputs that come while server VAD runs a response get their reply after that response.done, once', async () => {
  const releases = [];
  const h = harness({ toolsRun: () => new Promise((resolve) => { releases.push(resolve); }) });
  await startOne(h);
  const ws = h.sockets[0];
  openIdle(ws);
  respond(ws, [fcItem('create_lead', 'fc_1', '{"name":"Test"}')]);
  await flush();
  // A "hello?" during the slow create_lead: server VAD starts a response.
  ws.emit('response.created', { response: { id: 'resp_vad', status: 'in_progress' } });
  releases[0]('{"ok":true}');
  await flush();
  assert.deepEqual(ws.sent.map((m) => m.type), ['conversation.item.create'], 'the output, but no response.create into the active response');
  ws.emit('response.done', { response: { id: 'resp_vad', status: 'completed', output: [] } });
  assert.deepEqual(ws.sent.slice(1), [{ type: 'response.create' }], 'the reply goes once the VAD response is done');
  respond(ws, []);
  assert.equal(ws.sent.length, 2, 'and only once');

  // The VAD response calls a tool of its own: one reply, after the last tools, covers both outputs.
  const g = harness({ toolsRun: () => new Promise((resolve) => { releases.push(resolve); }) });
  await startOne(g);
  const gw = g.sockets[0];
  openIdle(gw);
  const at = releases.length;
  respond(gw, [fcItem('create_lead', 'fc_a')]);
  await flush();
  gw.emit('response.created', { response: { id: 'resp_vad', status: 'in_progress' } });
  releases[at]('{"ok":true}');
  await flush();
  gw.emit('response.done', { response: { id: 'resp_vad', status: 'completed', output: [fcItem('search_properties', 'fc_b')] } });
  await flush();
  assert.deepEqual(gw.sent.map((m) => (m.type === 'conversation.item.create' ? m.item.call_id : m.type)), ['fc_a'], 'waits for the second tool');
  releases[at + 1]('{"count":0}');
  await flush();
  assert.deepEqual(gw.sent.map((m) => (m.type === 'conversation.item.create' ? m.item.call_id : m.type)), ['fc_a', 'fc_b', 'response.create']);

  // The 4:30 wrap-up waits too: the reply goes first, the wrap-up after the reply's own response. An error event while
  // the VAD response still runs sends nothing early.
  const w = harness({ toolsRun: () => new Promise((resolve) => { releases.push(resolve); }) });
  await startOne(w);
  const ww = w.sockets[0];
  openIdle(ww);
  const at2 = releases.length;
  respond(ww, [fcItem('create_lead', 'fc_w')]);
  await flush();
  w.fire(270_000);
  ww.emit('response.created', { response: { id: 'resp_vad', status: 'in_progress' } });
  releases[at2]('{"ok":true}');
  await flush();
  ww.emit('error', { error: { type: 'invalid_request_error', code: 'some_other_error' } });
  assert.deepEqual(ww.sent.map((m) => m.type), ['conversation.item.create'], 'a response still runs: nothing yet');
  ww.emit('response.done', { response: { id: 'resp_vad', status: 'completed', output: [] } });
  assert.deepEqual(ww.sent.slice(1), [{ type: 'response.create' }], 'the reply first');
  respond(ww, []);
  assert.deepEqual(ww.sent.slice(2), [{ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: WRAP_UP }] } }, { type: 'response.create' }], 'then the wrap-up');
});

/* 9 */
test('end(): once per call: hang up with the key, close the sideband, mark the store ended, settle the minutes, log; unknown or ended ids are false', async () => {
  const h = harness();
  await startOne(h);
  h.sockets[0].emit('open');
  h.clock.t += 61_400;
  assert.equal(await h.calls.end('rtc_t1', 'visitor'), true);
  const hang = h.requests.filter((r) => r.url.endsWith('/hangup'));
  assert.equal(hang.length, 1);
  assert.equal(hang[0].url, 'https://api.openai.com/v1/realtime/calls/rtc_t1/hangup');
  assert.equal(hang[0].init.method, 'POST');
  assert.equal(hang[0].init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(h.sockets[0].closed, true);
  assert.equal(h.store.getCall('rtc_t1').ended, true, 'the page polls /context and learns the end from it');
  assert.deepEqual(h.minutes.today(), { day: '2026-12-12', usedS: 61, reservedS: 0, limitS: 7200 });
  assert.equal(h.timers.length, 0, 'both timers cleared');
  assert.equal(h.calls.live(), 0);
  const end = h.logs.find((e) => e.evt === 'webcall.end');
  assert.deepEqual({ ...end, usd: undefined }, { evt: 'webcall.end', callId: 'rtc_t1', seconds: 61, endedBy: 'visitor', usd: undefined, lead: false });
  assert.equal(await h.calls.end('rtc_t1'), false, 'a second end is a no-op');
  assert.equal(await h.calls.end('rtc_nobody'), false);
  assert.equal(h.requests.filter((r) => r.url.endsWith('/hangup')).length, 1);
  assert.equal(h.records().length, 1);
  // The sideband closing after the hang-up changes nothing.
  h.sockets[0].emit('close', { code: 1006 });
  await flush();
  assert.equal(h.records().length, 1);
});

test('a hang-up that fails is retried once after 2 s, then logged, never thrown; the call still ends here (review r1 #5)', async () => {
  const h = harness({ fetchPlan: (u) => {
    if (u === OPENAI_CALLS_URL) return new Response(ANSWER, { status: 201, headers: { Location: '/v1/realtime/calls/rtc_h' } });
    throw new TypeError('fetch failed');
  } });
  await startOne(h);
  const ending = h.calls.end('rtc_h');
  await flush();
  assert.equal(h.requests.filter((r) => r.url.endsWith('/hangup')).length, 1);
  assert.equal(HANGUP_RETRY_MS, 2_000);
  h.fire(HANGUP_RETRY_MS);
  assert.equal(await ending, true);
  assert.equal(h.requests.filter((r) => r.url.endsWith('/hangup')).length, 2, 'one retry, not more');
  assert.deepEqual(h.logs.filter((e) => e.evt === 'webcall.hangup_failed').map((e) => [e.callId, e.attempt]), [['rtc_h', 1], ['rtc_h', 2]]);
  assert.equal(h.store.getCall('rtc_h').ended, true);
  assert.equal(JSON.stringify(h.logs).includes(KEY), false);
});

test('the hang-up retry: a 5xx is retried and a 200 on the retry is enough; a 404 (already gone) is never retried', async () => {
  let n = 0;
  const h = harness({ fetchPlan: (u) => {
    if (u === OPENAI_CALLS_URL) return new Response(ANSWER, { status: 201, headers: { Location: `/v1/realtime/calls/rtc_${++n}` } });
    if (u.endsWith('/rtc_1/hangup')) return new Response('', { status: h.requests.filter((r) => r.url === u).length === 1 ? 502 : 200 });
    return new Response('', { status: 404 });
  } });
  await startOne(h);
  const ending = h.calls.end('rtc_1');
  await flush();
  h.fire(HANGUP_RETRY_MS);
  assert.equal(await ending, true);
  assert.equal(h.requests.filter((r) => r.url.endsWith('/rtc_1/hangup')).length, 2);
  assert.deepEqual(h.logs.filter((e) => e.evt === 'webcall.hangup_failed').map((e) => [e.status, e.attempt]), [[502, 1]]);
  await startOne(h);
  assert.equal(await h.calls.end('rtc_2'), true);
  assert.equal(h.requests.filter((r) => r.url.endsWith('/rtc_2/hangup')).length, 1, 'a 404 is the call already gone');
  assert.equal(h.timers.some((x) => x.ms === HANGUP_RETRY_MS), false);
});

/* 10 */
test('the sideband closing or failing before end() ends the call; one that never opened is logged sideband_failed', async () => {
  const h = harness();
  await startOne(h);
  h.sockets[0].emit('open');
  h.sockets[0].emit('close', { code: 1006 });
  await flush();
  assert.equal(h.records()[0].endedBy, 'closed');
  assert.ok(h.requests.some((r) => r.url.endsWith('/rtc_t1/hangup')));

  const never = harness();
  await startOne(never);
  never.sockets[0].emit('socket-error');
  never.sockets[0].emit('close', { code: 1006 });
  await flush();
  assert.ok(never.logs.some((e) => e.evt === 'webcall.sideband_failed' && e.callId === 'rtc_t1'));
  assert.equal(never.records().length, 1);
  assert.equal(never.records()[0].endedBy, 'sideband_failed');
  assert.equal(never.calls.live(), 0);
});

test('a sideband that cannot even be constructed hangs the call up and the start is AI_UNAVAILABLE', async () => {
  const h = harness();
  const throwing = createWebCalls({
    cfg: h.cfg, key: () => KEY, fetchImpl: async (u) => (u === OPENAI_CALLS_URL
      ? new Response(ANSWER, { status: 201, headers: { Location: '/v1/realtime/calls/rtc_x' } })
      : (h.requests.push({ url: u }), new Response('', { status: 200 }))),
    WebSocketImpl: class { constructor() { throw new Error('no ws'); } },
    tools: { run: async () => '{}' }, store: h.store, minutes: h.minutes, instructions: () => 'P', dataDir: h.dataDir, now: () => h.clock.t,
    setTimer: () => 0, clearTimer: () => {}, log: (e) => h.logs.push(e),
  });
  await rejects(throwing.start({ sdp: OFFER, locale: 'en' }), 'AI_UNAVAILABLE');
  assert.ok(h.requests.some((r) => r.url.endsWith('/rtc_x/hangup')));
  assert.ok(h.logs.some((e) => e.evt === 'webcall.sideband_failed'));
  assert.equal(h.minutes.today().reservedS, 0);
  assert.equal(throwing.live(), 0);
});

/* 11 */
test('the record: one calls.jsonl line, transcript lines masked (phones) and clipped to 8,000 characters', async () => {
  const h = harness();
  await startOne(h);
  const ws = h.sockets[0];
  ws.emit('open');
  ws.emit('response.output_audio_transcript.done', { transcript: "Hello, I'm Bona's AI assistant." });
  ws.emit('conversation.item.input_audio_transcription.completed', { transcript: 'My number is 0500000031, call me.' });
  h.store.markLead('rtc_t1');
  h.clock.t += 42_000;
  await h.calls.end('rtc_t1', 'visitor');
  const [rec] = h.records();
  assert.deepEqual(Object.keys(rec).sort(), ['callId', 'endedBy', 'engine', 'leadCaptured', 'leadId', 'locale', 'page', 'seconds', 'shown', 'transcript', 'ts', 'usd']);
  assert.equal(rec.engine, 'webcall');
  assert.equal(rec.callId, 'rtc_t1');
  assert.equal(rec.locale, 'en');
  assert.equal(rec.page, '/properties/');
  assert.equal(rec.seconds, 42);
  assert.equal(rec.leadCaptured, true);
  assert.equal(rec.ts, new Date(h.clock.t).toISOString());
  assert.equal(rec.transcript, "AI: Hello, I'm Bona's AI assistant.\nVisitor: My number is [phone], call me.");
  assert.equal(JSON.stringify(rec).includes('500000031'), false);

  const long = harness();
  await startOne(long);
  long.sockets[0].emit('open');
  for (let i = 0; i < 200; i++) long.sockets[0].emit('response.output_audio_transcript.done', { transcript: 'x'.repeat(100) });
  await long.calls.end('rtc_t1');
  assert.equal(long.records()[0].transcript.length, 8_000);
});

test('a number said in pieces is not stored: every run of 3 or more digits in a Visitor line is masked, ASCII and Arabic digits (review r1 #6)', async () => {
  const h = harness();
  await startOne(h);
  const ws = h.sockets[0];
  ws.emit('open');
  const said = ['My number is 050', '123 4567', '٠٥٠', '١٢٣ ٤٥٦٧', '۰۵۰ ۱۲۳', 'zero 5 0 0', '0 5 0', 'it ends 12-34', 'a 2 bedroom flat, 3 million, 1.5 km from the sea'];
  for (const transcript of said) ws.emit('conversation.item.input_audio_transcription.completed', { transcript });
  ws.emit('response.output_audio_transcript.done', { transcript: 'It has 450 square metres.' });
  await h.calls.end('rtc_t1');
  assert.deepEqual(h.records()[0].transcript.split('\n'), [
    'Visitor: My number is [number]', 'Visitor: [number]', 'Visitor: [number]', 'Visitor: [number]', 'Visitor: [number]',
    // "zero [number]": the word and the digits are one number (maskNumberWords, 13 Dec 2026).
    'Visitor: [number]', 'Visitor: [number]', 'Visitor: it ends [number]', 'Visitor: a 2 bedroom flat, 3 million, 1.5 km from the sea',
    'AI: It has [number] square metres.',
  ]);
  assert.equal(maskDigitRuns('050 123 4567'), '[number]');
  assert.equal(maskDigitRuns('Room 12'), 'Room 12');
});

test('the AI reading the number back is masked too, in every form a read-back takes (review 148 r1)', async () => {
  const h = harness();
  await startOne(h);
  const ws = h.sockets[0];
  ws.emit('open');
  for (const transcript of ['So that is 0 5 0, 1 2 3, 4 5 6 7?', 'Your number is 0-5-0, 1-2-3, 4-5-6-7.', 'Is it 050, 123, 4567?', 'رقمك 050، 123، 4567 صح؟']) {
    ws.emit('response.output_audio_transcript.done', { transcript });
  }
  await h.calls.end('rtc_t1');
  const lines = h.records()[0].transcript.split('\n');
  assert.equal(lines.length, 4);
  for (const line of lines) assert.doesNotMatch(line, /\d\D?\d\D?\d/, line);
  assert.ok(lines.every((l) => l.startsWith('AI: ') && l.includes('[')), lines.join(' | '));
});

/* 12 */
test('cost: response.done usage summed per call and priced by the local realtime table, 4 decimals', async () => {
  const usage = {
    input_tokens: 1_200, output_tokens: 800,
    input_token_details: { text_tokens: 1_000, audio_tokens: 200, cached_tokens: 500 },
    output_token_details: { text_tokens: 100, audio_tokens: 700 },
  };
  // text in 1000 - 500 cached = 500 x $4, audio in 200 x $32, cached 500 x $0.40, text out 100 x $24, audio out 700 x $64 (per 1M)
  const one = (500 * 4 + 200 * 32 + 500 * 0.4 + 100 * 24 + 700 * 64) / 1e6;
  assert.equal(costUsd('gpt-realtime-2.1', usage), Math.round(one * 1e4) / 1e4);
  assert.equal(costUsd('gpt-realtime-unknown', usage), costUsd('gpt-realtime-2.1', usage), 'an unknown model is priced as the default');
  assert.equal(costUsd('gpt-realtime-2.1', {}), 0);
  const h = harness();
  await startOne(h);
  const ws = h.sockets[0];
  ws.emit('open');
  ws.emit('response.done', { response: { status: 'completed', usage } });
  ws.emit('response.done', { response: { status: 'completed', usage } });
  ws.emit('response.done', { response: { status: 'cancelled' } });
  await h.calls.end('rtc_t1');
  assert.equal(h.records()[0].usd, Math.round(2 * one * 1e4) / 1e4);
  assert.equal(h.logs.find((e) => e.evt === 'webcall.end').usd, h.records()[0].usd);
  assert.equal(h.logs.filter((e) => e.evt === 'webcall.usage').length, 0, 'logged once per call, never per frame');
});

test('an OpenAI error event on the sideband is logged by code only; endAll() hangs up every live call', async () => {
  const h = harness();
  await startOne(h);
  await startOne(h);
  h.sockets[0].emit('open');
  h.sockets[0].emit('error', { error: { type: 'invalid_request_error', code: 'conversation_already_has_active_response', message: 'details' } });
  const e = h.logs.find((x) => x.evt === 'webcall.openai_error');
  assert.deepEqual(e, { level: 'warn', evt: 'webcall.openai_error', callId: 'rtc_t1', type: 'invalid_request_error', code: 'conversation_already_has_active_response' });
  assert.equal(h.calls.live(), 2);
  await h.calls.endAll('shutdown');
  assert.equal(h.calls.live(), 0);
  assert.deepEqual(h.records().map((r) => r.endedBy), ['shutdown', 'shutdown']);
});

test('status(): no_prompt when the call\'s prompt cannot be built (the brain is not configured)', () => {
  assert.deepEqual(harness({ instructions: () => null }).calls.status(), { available: false, why: 'no_prompt' });
  assert.deepEqual(harness({ instructions: () => { throw new Error('unfilled'); } }).calls.status(), { available: false, why: 'no_prompt' });
});

test('endAll (shutdown, review r1 #1): no new call; a start whose OpenAI answer comes afterwards is hung up at once; endAll waits for it', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let created = 0;
  const h = harness({
    fetchPlan: async (u) => {
      if (u === OPENAI_CALLS_URL) {
        created += 1;
        if (created === 1) return new Response(ANSWER, { status: 201, headers: { Location: '/v1/realtime/calls/rtc_live' } });
        await gate;
        return new Response(ANSWER, { status: 201, headers: { Location: '/v1/realtime/calls/rtc_late' } });
      }
      return new Response('', { status: 200 });
    },
  });
  await startOne(h);
  const late = startOne(h);
  const lateResult = late.then(() => 'started', (err) => err.code);
  await flush();
  assert.equal(h.calls.live(), 2, 'one live, one waiting on OpenAI');
  let done = false;
  const ending = h.calls.endAll('shutdown').then(() => { done = true; });
  await flush();
  assert.deepEqual(h.calls.status(), { available: false, why: 'closing' });
  await rejects(startOne(h), 'NOT_AVAILABLE');
  assert.ok(h.requests.some((r) => r.url.endsWith('/rtc_live/hangup')));
  assert.equal(done, false, 'endAll waits for the start still in flight');
  release();
  await ending;
  assert.equal(done, true);
  assert.equal(await lateResult, 'AI_UNAVAILABLE');
  assert.ok(h.requests.some((r) => r.url.endsWith('/rtc_late/hangup')), 'the late call is hung up at once');
  assert.equal(h.calls.live(), 0);
  assert.equal(h.minutes.today().reservedS, 0);
  assert.equal(h.sockets.length, 1, 'no sideband for the late call');
  assert.deepEqual(h.records().map((r) => [r.callId, r.endedBy]), [['rtc_live', 'shutdown']]);
});

/* 13 Dec 2026: the open items of the live web call. */

test('a phone number said in words is masked too, English and Arabic, alone or mixed with digits; prices and room counts stay', async () => {
  const h = harness();
  await startOne(h);
  const ws = h.sockets[0];
  ws.emit('open');
  const said = [
    'My number is zero five five, one two three, four five six seven.',
    'oh five five double one',
    'رقمي صفر خمسة خمسة واحد اثنين ثلاثة',
    'رقمي ٠٥٥ خمسة وخمسين تلاتة',
    'Call me on fifty-five twelve thirty-four',
    '050 123 four five',
    'رقمي: صفر، خمسة، خمسة. شكراً',
    'We have three bedrooms and two bathrooms.',
    'Five million two hundred thousand riyals',
    'Oh, one more thing',
    'ثلاثة غرف ودورين',
  ];
  for (const transcript of said) ws.emit('conversation.item.input_audio_transcription.completed', { transcript });
  ws.emit('response.output_audio_transcript.done', { transcript: 'So that is zero five five, one two three, four five six seven?' });
  await h.calls.end('rtc_t1');
  assert.deepEqual(h.records()[0].transcript.split('\n'), [
    'Visitor: My number is [number].',
    'Visitor: [number]',
    'Visitor: رقمي [number]',
    'Visitor: رقمي [number]',
    'Visitor: Call me on [number]',
    'Visitor: [number]',
    'Visitor: رقمي: [number]. شكراً',
    'Visitor: We have three bedrooms and two bathrooms.',
    'Visitor: Five million two hundred thousand riyals',
    'Visitor: Oh, one more thing',
    'Visitor: ثلاثة غرف ودورين',
    'AI: So that is [number]?',
  ]);
  // Arabic spellings fold (أ/إ, ة/ه, tashkeel), and two pieces are not a number yet.
  assert.equal(maskNumberWords('صِفْر خمسه أربعة'), '[number]');
  assert.equal(maskNumberWords('zero five'), 'zero five');
  assert.equal(maskNumberWords('my number is'), 'my number is');
  assert.equal(maskNumberWords(''), '');
});

/** The call opened and its greeting created: what the tests below start from. */
function greeting(h) {
  const ws = h.sockets[0];
  ws.emit('open');
  ws.emit('response.created', { response: { id: 'resp_greet', status: 'in_progress' } });
  ws.emit('output_audio_buffer.started', { response_id: 'resp_greet' });
  return ws;
}
const LISTEN = [
  { type: 'input_audio_buffer.clear' },
  { type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection: { ...TURN_DETECTION } } } } },
];
const listenSent = (ws) => ws.sent.filter((m) => m.type === 'input_audio_buffer.clear' || m.type === 'session.update');

test('nobody is heard during the greeting: listening goes on when its audio has played, once, with what the mic caught dropped', async () => {
  const h = harness();
  await startOne(h);
  const ws = greeting(h);
  assert.deepEqual(listenSent(ws), [], 'not while the greeting plays');
  ws.emit('response.done', { response: { id: 'resp_greet', status: 'completed', output: [], usage: { output_token_details: { audio_tokens: 120 } } } });
  assert.deepEqual(listenSent(ws), [], 'its audio still plays after response.done');
  ws.emit('output_audio_buffer.stopped', { response_id: 'resp_other' });
  assert.deepEqual(listenSent(ws), [], 'another response\'s audio is not the greeting\'s');
  ws.emit('output_audio_buffer.stopped', { response_id: 'resp_greet' });
  assert.deepEqual(listenSent(ws), LISTEN);
  assert.deepEqual(h.logs.filter((e) => e.evt === 'webcall.listen').map((e) => e.why), ['greeting_played']);
  // Once: the timers and later events change nothing.
  h.fire(6500);
  h.fire(GREETING_MAX_MS);
  ws.emit('output_audio_buffer.cleared', { response_id: 'resp_greet' });
  assert.equal(listenSent(ws).length, 2);
  // Our own session.update comes back as an echo: no tamper hang-up.
  ws.emit('session.updated', { session: { instructions: SENT('en'), tools: callTools() } });
  assert.equal(h.calls.live(), 1);
});

test('listening goes on without the stopped event: at the greeting\'s length, at once if it did not complete or was refused, and after 15 s at the latest', async () => {
  // Its length: 120 audio tokens = 6 s, plus the margin, from when its audio started.
  const a = harness();
  await startOne(a);
  const aw = greeting(a);
  a.clock.t += 1000;
  aw.emit('response.done', { response: { id: 'resp_greet', status: 'completed', output: [], usage: { output_token_details: { audio_tokens: 120 } } } });
  a.fire(5500);
  assert.deepEqual(listenSent(aw), LISTEN);
  assert.equal(a.logs.find((e) => e.evt === 'webcall.listen').why, 'greeting_length');

  // Cancelled (or failed): at once.
  const b = harness();
  await startOne(b);
  const bw = greeting(b);
  bw.emit('response.done', { response: { id: 'resp_greet', status: 'cancelled', output: [] } });
  assert.deepEqual(listenSent(bw), LISTEN);

  // Refused before it started (an error, no response.created): at once.
  const c = harness();
  await startOne(c);
  const cw = c.sockets[0];
  cw.emit('open');
  cw.emit('error', { error: { type: 'invalid_request_error', code: 'x' } });
  assert.deepEqual(listenSent(cw), LISTEN);
  assert.equal(c.logs.find((e) => e.evt === 'webcall.listen').why, 'greeting_refused');

  // Nothing at all from OpenAI: the call is never left deaf.
  const d = harness();
  await startOne(d);
  const dw = d.sockets[0];
  dw.emit('open');
  d.fire(GREETING_MAX_MS);
  assert.deepEqual(listenSent(dw), LISTEN);
  assert.equal(d.logs.find((e) => e.evt === 'webcall.listen').why, 'greeting_timeout');

  // The greeting timers die with the call.
  const e = harness();
  await startOne(e);
  greeting(e);
  await e.calls.end('rtc_t1');
  assert.equal(e.timers.length, 0);
});

test('the call\'s cards follow the homes the AI shows: a search\'s cards go once it shows a home itself (3 named, 4 cards, 12 Dec)', () => {
  const store = createStore();
  const card = (id) => ({ id, slug: id.toLowerCase() });
  store.createCall({ callId: 'rtc_c' });
  for (const id of ['A', 'B', 'C']) store.addCard('rtc_c', card(id), { from: 'search' });
  assert.deepEqual(store.getCall('rtc_c').cards.map((c) => c.id), ['C', 'B', 'A'], 'on screen at once');
  store.addCard('rtc_c', card('A'), { from: 'show' });
  store.addCard('rtc_c', card('D'), { from: 'show' });
  store.addCard('rtc_c', card('B'), { from: 'show' });
  assert.deepEqual(store.getCall('rtc_c').cards.map((c) => c.id), ['B', 'D', 'A'], 'the three it named, not C');
  // A second search: its cards join, and a shown home is never taken off again.
  for (const id of ['E', 'A', 'F']) store.addCard('rtc_c', card(id), { from: 'search' });
  store.addCard('rtc_c', card('E'), { from: 'show' });
  assert.deepEqual(store.getCall('rtc_c').cards.map((c) => c.id), ['E', 'A', 'B', 'D']);
  // The AI shows nothing itself: the search's cards stay (as before).
  store.createCall({ callId: 'rtc_d' });
  for (const id of ['A', 'B', 'C']) store.addCard('rtc_d', card(id), { from: 'search' });
  assert.equal(store.getCall('rtc_d').cards.length, 3);
  // Without `from` (every other caller): unchanged.
  store.createCall({ callId: 'rtc_e' });
  for (const id of ['A', 'B', 'C']) store.addCard('rtc_e', card(id));
  store.addCard('rtc_e', card('D'));
  assert.equal(store.getCall('rtc_e').cards.length, 4);
});

test('fix round (Codex 153 r1 C2, C3; Claude r1 C1, C5): standard and Najdi number words, dashes, a long line; a sideband that never opens ends the call', async () => {
  assert.equal(maskNumberWords('صفر خمسة وخمسون واحد أربعة وثلاثون'), '[number]');
  assert.equal(maskNumberWords('رقمي صفر خمسة ثنتين ثنتين ستة'), 'رقمي [number]');
  assert.equal(maskNumberWords('zero – five — five… one'), '[number]');
  assert.equal(maskNumberWords('O five five'), '[number]');
  const long = 'zero five five, one two three. And a three bedroom villa. '.repeat(3000);
  // No wall-clock check (Codex 153 r2 C2): the old quadratic join also finished this in about 0.2 s, so a time limit
  // could not catch a revert. The output check stays.
  assert.equal(maskNumberWords(long), '[number]. And a three bedroom villa. '.repeat(3000));

  // The WebSocket upgrade stalls: no open, no error, no close (undici waits 300 s).
  const h = harness();
  await startOne(h);
  assert.equal(h.calls.live(), 1);
  h.fire(SIDEBAND_OPEN_MS);
  await flush();
  assert.equal(h.calls.live(), 0);
  assert.equal(h.records()[0].endedBy, 'sideband_failed');
  assert.ok(h.logs.some((e) => e.evt === 'webcall.sideband_failed'));
  assert.ok(h.requests.some((r) => /\/hangup$/.test(r.url)), 'hung up at OpenAI');
  // Opened in time: the deadline does nothing.
  const ok = harness();
  await startOne(ok);
  ok.sockets[0].emit('open');
  ok.fire(SIDEBAND_OPEN_MS);
  assert.equal(ok.calls.live(), 1);
});

test('PR 153 review LOWs (Codex r2 C1, Claude r2 C2): a sideband that opens after the call ended does nothing; "o\'clock" is not a number piece', async () => {
  // The sideband misses the deadline, the call ends, then the upgrade finishes late.
  const h = harness();
  await startOne(h);
  h.fire(SIDEBAND_OPEN_MS);
  await flush();
  assert.equal(h.calls.live(), 0);
  const sent = h.sockets[0].sent.length;
  h.sockets[0].emit('open');
  assert.equal(h.sockets[0].sent.length, sent, 'no greeting after the end');
  assert.ok(!h.timers.some((x) => x.ms === GREETING_MAX_MS), `no greeting timer after the end (have ${h.timers.map((x) => x.ms).join(', ')})`);

  // A time of day keeps its words; a phone number next to it is still masked.
  assert.equal(maskNumberWords("ten, eleven o'clock"), "ten, eleven o'clock");
  assert.equal(maskNumberWords('ten, eleven o\u2019clock'), 'ten, eleven o\u2019clock');
  assert.equal(maskNumberWords("at five o'clock, my number is zero five five one"), "at five o'clock, my number is [number]");
  assert.equal(maskNumberWords("ten eleven twelve o'clock"), "[number] o'clock");
  assert.equal(maskNumberWords('O five five'), '[number]');
  assert.equal(maskNumberWords('oh five five'), '[number]');
  // Only the whole word "o'clock" (round 1: Codex C1, Claude C1): an "O" before a closing quote or a bare apostrophe
  // is still a zero piece, as on origin/main.
  assert.equal(maskNumberWords('The last three are \u2018five five O\u2019.'), 'The last three are \u2018[number]\u2019.');
  assert.equal(maskNumberWords("'five five O'"), "'[number]'");
  assert.equal(maskNumberWords("five five o' one two three four five six seven"), "[number]' [number]");
  assert.equal(maskNumberWords("five O'clocks"), "five O'clocks", 'not a number of three pieces either way');
  // The whole-word check itself (PR 193 Codex r1 C2, C1): with three pieces a letter after "clock" makes the "O" a zero
  // again, also when that letter is outside the BMP (two UTF-16 units: the look-ahead must hold both).
  assert.equal(maskNumberWords("five five O'clocks"), "[number]'clocks");
  assert.equal(maskNumberWords("five five O'clock5"), "[number]'clock5");
  assert.equal(maskNumberWords("five five O'clock\u{1EE00}"), "[number]'clock\u{1EE00}", 'a letter outside the BMP after "clock"');
  assert.equal(maskNumberWords("five five O'clock\u{1D7D9}"), "[number]'clock\u{1D7D9}", 'a digit outside the BMP after "clock"');
  assert.equal(maskNumberWords("ten, eleven o'clock \u{1EE00}"), "ten, eleven o'clock \u{1EE00}", 'a space ends the word');
  assert.equal(maskNumberWords("five five O'Clock"), "five five O'Clock");
});

test('the Calls page row (2026-12-13): each ended call is handed to onRecord once, with the lead it saved; a throw there still hangs up', async () => {
  const rows = [];
  const h = harness({ onRecord: (r) => rows.push(r) });
  await startOne(h);
  h.sockets[0].emit('open');
  h.sockets[0].emit('conversation.item.input_audio_transcription.completed', { transcript: 'hello' });
  h.store.markLead('rtc_t1', 'LEAD-20261213-abcd0001');
  const started = h.clock.t;
  h.clock.t += 30_000;
  await h.calls.end('rtc_t1', 'visitor');
  await h.calls.end('rtc_t1', 'visitor');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    callId: 'rtc_t1', startedAt: started, seconds: 30, locale: 'en', page: '/properties/', endedBy: 'visitor',
    leadId: 'LEAD-20261213-abcd0001', leadCaptured: true, shown: [], transcript: 'Visitor: hello',
  });
  const bad = harness({ onRecord: () => { throw new Error('db gone'); } });
  await startOne(bad);
  assert.equal(await bad.calls.end('rtc_t1', 'visitor'), true);
  assert.ok(bad.requests.some((r) => /\/hangup$/.test(r.url)), 'hung up at OpenAI all the same');
  assert.ok(bad.logs.some((l) => l.evt === 'webcall.calls_row_failed'));
});

test('review r2 (Codex C1/C2): the Calls row is written while a slow hang-up is still on its way; calls.jsonl has leadId and shown', async () => {
  const rows = [];
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  const h = harness({
    onRecord: (r) => rows.push(r),
    fetchPlan: async (u) => {
      if (u === OPENAI_CALLS_URL) return new Response(ANSWER, { status: 201, headers: { Location: '/v1/realtime/calls/rtc_t1' } });
      if (/\/hangup$/.test(u)) { await slow; return new Response('', { status: 200 }); }
      throw new Error(`no network in tests: ${u}`);
    },
  });
  await startOne(h);
  h.sockets[0].emit('open');
  h.store.markLead('rtc_t1', 'LEAD-20261213-abcd0002');
  const ending = h.calls.end('rtc_t1', 'shutdown');
  await new Promise((r) => setImmediate(r));
  assert.equal(rows.length, 1, 'the row is there before the hang-up answers');
  assert.ok(h.requests.some((r) => /\/hangup$/.test(r.url)), 'the hang-up was sent first');
  release();
  assert.equal(await ending, true);
  const line = JSON.parse(fs.readFileSync(path.join(h.dataDir, 'calls.jsonl'), 'utf8').trim().split('\n').at(-1));
  assert.equal(line.leadId, 'LEAD-20261213-abcd0002');
  assert.deepEqual(line.shown, []);
});

test('follow-up (review final C1): a call state that cannot be read still hangs up, with an empty lead and no homes', async () => {
  const rows = [];
  const h = harness({ onRecord: (r) => rows.push(r) });
  await startOne(h);
  h.sockets[0].emit('open');
  const real = h.store.getCall;
  h.store.getCall = () => { throw new Error('store gone'); };
  try {
    assert.equal(await h.calls.end('rtc_t1', 'visitor'), true);
  } finally {
    h.store.getCall = real;
  }
  assert.ok(h.requests.some((r) => /\/hangup$/.test(r.url)), 'hung up at OpenAI');
  assert.ok(h.logs.some((l) => l.evt === 'webcall.record_state_failed'));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].leadId, null);
  assert.deepEqual(rows[0].shown, []);
  assert.equal(h.records().at(-1).callId, 'rtc_t1', 'the calls.jsonl line is written too');
});

test('follow-up (review r1 Claude C4): a minutes settle that throws still hangs up and writes the record', async () => {
  const rows = [];
  const h = harness({ onRecord: (r) => rows.push(r) });
  await startOne(h);
  h.sockets[0].emit('open');
  h.minutes.settle = () => { throw new Error('disk gone'); };
  assert.equal(await h.calls.end('rtc_t1', 'visitor'), true);
  assert.ok(h.requests.some((r) => /\/hangup$/.test(r.url)), 'hung up at OpenAI');
  assert.ok(h.logs.some((l) => l.evt === 'webcall.settle_failed'));
  assert.equal(rows.length, 1);
  assert.equal(h.records().at(-1).callId, 'rtc_t1');
});
