/**
 * POST /v1/mcp/action (lib/mcp-action.mjs, 2026-12-16 MCP spec §3, contract B1): the owner's Claude app changes leads and
 * sends WhatsApp replies through the bridge. Dark without its key, the key checked before any body, the two Team-page
 * switches (and Stop everything) obeyed, the dashboard's own rules and helpers reused, actor `claude:owner` recorded, 20
 * sends a Riyadh day, one run per request_id. All numbers and names here are made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { openDb } from '../lib/db.mjs';
import { createTeam } from '../lib/team.mjs';
import { createInboxStore } from '../lib/inbox/store.mjs';
import { createAudit } from '../lib/audit.mjs';
import { createSender } from '../lib/wa-send.mjs';
import { createLimiter } from '../lib/ratelimit.mjs';
import { createMcpAction, MCP_ACTION_PATH, SEND_CAP_PER_DAY, riyadhDayStart } from '../lib/mcp-action.mjs';
import { createApp } from '../index.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import { DEFAULT_ORIGINS } from '../lib/cors.mjs';

const NOW = 1_790_500_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const KEY = 'mcp-test-key-'.padEnd(48, 'q');
const KEY_SHA = createHash('sha256').update(KEY, 'utf8').digest('hex');
const OWNER_PHONE = '966500000010';
const CLIENT = '966500000021';
const CLIENT_JID = `${CLIENT}@s.whatsapp.net`;
const ENV = { EVOLUTION_API_URL: 'http://evo.test/', EVOLUTION_API_KEY: 'k', BONA_WA_INSTANCE: 'bona-test' };
const auth = (k = KEY) => ({ Authorization: `Bearer ${k}` });
const JSON_H = { 'Content-Type': 'application/json' };
const INVENTORY = { exact: (ref) => (ref === 'BONA-001' ? { id: 'BONA-001' } : null) };
const iso = (ms) => new Date(ms).toISOString();

async function withMcp(opts = {}, fn) {
  const { keySha256 = KEY_SHA, reply = () => ({ status: 201, body: { key: { id: 'WA-KEY-1' } } }), inventory = INVENTORY, perMin = 600, failPerMin = 10, onRefresh = null } = opts;
  const s = openDb(':memory:');
  let clock = NOW;
  const now = () => clock;
  const team = createTeam(s, { now });
  const owner = team.ensureOwner({ phone: OWNER_PHONE, name: 'Owner' });
  const inbox = createInboxStore(s, { now });
  const audit = createAudit(s, { now });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const r = await reply(calls.length);
    if (r.throws) throw r.throws;
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => JSON.stringify(r.body ?? {}) };
  };
  const sender = createSender({ env: ENV, team, inbox, db: s, fetchImpl, now });
  const refreshed = [];
  const backfill = { refresh: async (lead) => { refreshed.push(lead.lead_id); if (onRefresh) await onRefresh({ s, lead, tick: (ms) => { clock += ms; }, now }); } };
  const logs = [];
  const mcp = createMcpAction({
    db: s, team, inbox, sender, backfill, audit, fanout: null, inventory, ownerTest: null, ownerPhone: OWNER_PHONE, keySha256,
    limiter: createLimiter({ capacity: perMin, perMs: 60_000, now }), authLimiter: createLimiter({ capacity: failPerMin, perMs: 60_000, now }),
    now, log: (o) => logs.push(o),
  });
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (!mcp.owns(p)) { res.writeHead(418); res.end(); return; }
    mcp.handle({ req, res, p, ip: '127.0.0.1' }).catch(() => { res.writeHead(500); res.end(); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body, headers = { ...auth(), ...JSON_H }, suffix = '') => fetch(`${base}${MCP_ACTION_PATH}${suffix}`, {
    method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const act = async (action, args = {}, extra = {}) => {
    const res = await post({ action, args, actor: 'owner', request_id: randomUUID(), ...extra });
    return { status: res.status, body: await res.json() };
  };
  const on = (...keys) => { for (const k of keys) team.setSetting(k, '1', { by: owner.user_id }); };
  const logRows = () => s.db.prepare('SELECT * FROM mcp_action_log ORDER BY created, rowid').all().map((r) => ({ ...r }));
  const auditRows = () => s.db.prepare('SELECT * FROM audit_log ORDER BY ts, rowid').all().map((r) => ({ ...r, meta: r.meta ? JSON.parse(r.meta) : null }));
  /** An inbox chat with a phone jid and one client message an hour ago. */
  const seedChat = (patch = {}) => {
    const lead = s.insertLead({
      lead_id: 'L-1', created: NOW - DAY, updated: NOW - DAY, phone_e164: CLIENT, wa_jid: CLIENT_JID, name: 'Client One',
      channel: 'whatsapp', match_method: 'ref', stage: 'new', inbox_state: 'in', inbox_since: NOW - DAY, ...patch,
    });
    inbox.upsertMessage({ key_id: `IN-${lead.lead_id}`, lead_id: lead.lead_id, jid: CLIENT_JID, direction: 'in', sender_kind: 'client', text: 'hi', ts: NOW - HOUR });
    return lead;
  };
  try {
    await fn({ s, team, owner, inbox, calls, refreshed, logs, post, act, on, logRows, auditRows, seedChat, base, tick: (ms) => { clock += ms; } });
  } finally {
    await new Promise((r) => server.close(r));
    s.close();
  }
}

/* ---------------- the door: dark, key, method, body ---------------- */

test('dark: without a 64-hex key digest the route is 404 for anyone, the right key included, and nothing is logged', async () => {
  for (const keySha256 of [null, '', 'abc', 'z'.repeat(64), KEY]) {
    await withMcp({ keySha256 }, async ({ post, logRows }) => {
      const res = await post({ action: 'lead.note', args: {}, actor: 'owner', request_id: randomUUID() });
      assert.equal(res.status, 404, String(keySha256));
      assert.deepEqual(await res.json(), { error: 'not_found' });
      assert.deepEqual(logRows(), []);
    });
  }
});

test('unauthorized: no key, a wrong key, the key in another header or the query is 401, before the body, and nothing is logged', async () => {
  await withMcp({}, async ({ post, logRows, logs }) => {
    const body = { action: 'lead.note', args: { lead_id: 'L-1', text: 'x' }, actor: 'owner', request_id: randomUUID() };
    for (const headers of [JSON_H, { ...auth('wrong'), ...JSON_H }, { ...auth(KEY.slice(0, -1)), ...JSON_H }, { 'X-Bona-Token': KEY, ...JSON_H }, { Authorization: KEY, ...JSON_H }]) {
      const res = await post(body, headers);
      assert.equal(res.status, 401);
      assert.deepEqual(await res.json(), { ok: false, error: 'unauthorized', message: 'Missing or wrong key.' });
    }
    assert.equal((await post(body, JSON_H, `?key=${KEY}`)).status, 401);
    assert.deepEqual(logRows(), []);
    assert.ok(!JSON.stringify(logs).includes(KEY), 'the key is never logged');
  });
});

test('ten wrong keys a minute lock the address out (429), the right key included, until the minute passes', async () => {
  await withMcp({ failPerMin: 3 }, async ({ post, tick, on }) => {
    on('mcp_writes');
    const body = () => ({ action: 'lead.note', args: { lead_id: 'NOPE', text: 'x' }, actor: 'owner', request_id: randomUUID() });
    for (let i = 0; i < 3; i += 1) assert.equal((await post(body(), { ...auth('wrong'), ...JSON_H })).status, 401);
    const locked = await post(body());
    assert.equal(locked.status, 429);
    assert.equal((await locked.json()).error, 'rate_limited');
    tick(61_000);
    assert.equal((await post(body())).status, 404, 'the right key works again (an unknown lead)');
  });
});

test('only POST, only JSON, only the four fields, a uuid v4 request_id and a known actor; a bad body is 400 and not logged', async () => {
  await withMcp({}, async ({ post, base, logRows }) => {
    const get = await fetch(`${base}${MCP_ACTION_PATH}`, { headers: auth() });
    assert.equal(get.status, 405);
    assert.equal(get.headers.get('allow'), 'POST');
    const good = { action: 'lead.note', args: { lead_id: 'L-1', text: 'x' }, actor: 'owner', request_id: randomUUID() };
    const bad = [
      ['not json', JSON_H], [JSON.stringify([good]), JSON_H], [JSON.stringify(good), { 'Content-Type': 'text/plain' }],
      [JSON.stringify({ ...good, extra: 1 }), JSON_H], [JSON.stringify({ ...good, request_id: undefined }), JSON_H],
      [JSON.stringify({ ...good, request_id: 'not-a-uuid' }), JSON_H],
      [JSON.stringify({ ...good, request_id: '123e4567-e89b-12d3-a456-426614174000' }), JSON_H], // a v1 uuid
      [JSON.stringify({ ...good, actor: 'someone' }), JSON_H], [JSON.stringify({ ...good, actor: undefined }), JSON_H],
      [JSON.stringify({ ...good, args: ['L-1'] }), JSON_H], [JSON.stringify({ ...good, action: 7 }), JSON_H],
      [JSON.stringify({ ...good, args: { lead_id: 'L-1', text: 'x'.repeat(20_000) } }), JSON_H],
      [JSON.stringify({ ...good, args: undefined }), JSON_H], [JSON.stringify({ ...good, args: null }), JSON_H],
    ];
    for (const [body, headers] of bad) {
      const res = await post(body, { ...auth(), ...headers });
      assert.equal(res.status, 400, body.slice(0, 80));
      const out = await res.json();
      assert.equal(out.ok, false);
      assert.equal(out.error, 'bad_args', body.slice(0, 80));
      assert.equal(typeof out.message, 'string');
    }
    assert.deepEqual(logRows(), []);
  });
});

/* ---------------- the switches, the actor, the lead ---------------- */

test('a bad body never takes its request_id: an unknown action or bad arguments are answered and not logged, and the corrected request runs', async () => {
  await withMcp({}, async ({ post, seedChat, on, s, logRows }) => {
    seedChat();
    on('mcp_writes');
    const request_id = randomUUID();
    const send = async (body) => { const res = await post({ actor: 'owner', request_id, ...body }); return { status: res.status, body: await res.json() }; };
    const unknown = await send({ action: 'lead.delete', args: { lead_id: 'L-1' } });
    assert.deepEqual([unknown.status, unknown.body.error], [400, 'unknown_action']);
    for (const args of [{}, { lead_id: 'L-1' }, { lead_id: 'L-1', stage: 'deleted' }, { lead_id: 'L-1', stage: 'won', phone: CLIENT }]) {
      const bad = await send({ action: 'lead.stage', args });
      assert.deepEqual([bad.status, bad.body.error, bad.body.duplicate], [400, 'bad_args', undefined], JSON.stringify(args));
    }
    assert.deepEqual(logRows(), [], 'nothing logged, the request_id is still free');
    const ok = await send({ action: 'lead.stage', args: { lead_id: 'L-1', stage: 'won' } });
    assert.deepEqual([ok.status, ok.body.ok, ok.body.duplicate], [200, true, undefined]);
    assert.equal(s.getLead('L-1').stage, 'won');
  });
});

test('writes_off by default: the switch ships off; the refusal is logged as claude:owner and nothing changes', async () => {
  await withMcp({}, async ({ act, seedChat, logRows, s }) => {
    seedChat();
    const out = await act('lead.stage', { lead_id: 'L-1', stage: 'won' });
    assert.equal(out.status, 403);
    assert.equal(out.body.error, 'writes_off');
    assert.equal(s.getLead('L-1').stage, 'new');
    const [row] = logRows();
    assert.deepEqual([row.action, row.actor, row.ok, row.error, row.lead_id], ['lead.stage', 'claude:owner', 0, 'writes_off', null]);
  });
});

test('Stop everything turns Claude off: both switches go off and every action answers writes_off', async () => {
  await withMcp({}, async ({ act, seedChat, on, team, owner }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    assert.equal((await act('lead.note', { lead_id: 'L-1', text: 'before' })).status, 200);
    team.stopAll({ by: owner.user_id });
    for (const [action, args] of [['lead.note', { lead_id: 'L-1', text: 'after' }], ['message.send', { lead_id: 'L-1', text: 'hello' }]]) {
      const out = await act(action, args);
      assert.equal(out.status, 403, action);
      assert.equal(out.body.error, 'writes_off', action);
    }
  });
});

test('sends_off: with only changes on, message.send is refused and the other actions work', async () => {
  await withMcp({}, async ({ act, seedChat, on, calls }) => {
    seedChat();
    on('mcp_writes', 'inbox_replies');
    const out = await act('message.send', { lead_id: 'L-1', text: 'hello' });
    assert.deepEqual([out.status, out.body.error], [403, 'sends_off']);
    assert.equal(calls.length, 0);
    assert.equal((await act('lead.note', { lead_id: 'L-1', text: 'still fine' })).status, 200);
  });
});

test('unknown_action, Saleh (More only), an inactive owner account and an unknown lead are refused and logged', async () => {
  await withMcp({}, async ({ act, seedChat, on, team, owner, logRows }) => {
    seedChat();
    on('mcp_writes');
    assert.deepEqual(Object.values((({ status, body }) => ({ status, error: body.error }))(await act('lead.delete', { lead_id: 'L-1' }))), [400, 'unknown_action']);
    const saleh = await act('lead.note', { lead_id: 'L-1', text: 'x' }, { actor: 'saleh' });
    assert.deepEqual([saleh.status, saleh.body.error], [403, 'not_allowed']);
    const unknown = await act('lead.note', { lead_id: 'L-404', text: 'x' });
    assert.deepEqual([unknown.status, unknown.body.error], [404, 'not_found']);
    // The mapped owner account turned off (another owner stays, as the team page requires).
    team.addUser({ name: 'Second', phone: '966500000011', role: 'owner' });
    team.deactivateUser(owner.user_id);
    const off = await act('lead.note', { lead_id: 'L-1', text: 'x' });
    assert.deepEqual([off.status, off.body.error], [403, 'not_allowed']);
    assert.deepEqual(logRows().map((r) => [r.action, r.actor, r.ok, r.error]), [
      ['lead.note', 'claude:saleh', 0, 'not_allowed'],
      ['lead.note', 'claude:owner', 0, 'not_found'], ['lead.note', 'claude:owner', 0, 'not_allowed'],
    ]);
  });
});

/* ---------------- the actions ---------------- */

test('lead.stage: the dashboard path (history with actor claude:owner, the ad-platform event, the audit row)', async () => {
  await withMcp({}, async ({ act, seedChat, on, s, owner, auditRows, logRows }) => {
    seedChat();
    on('mcp_writes');
    const out = await act('lead.stage', { lead_id: 'L-1', stage: 'viewing' });
    assert.equal(out.status, 200);
    assert.equal(out.body.ok, true);
    assert.deepEqual([out.body.result.lead_id, out.body.result.stage, out.body.result.stage_ts], ['L-1', 'viewing', NOW]);
    assert.equal(s.getLead('L-1').stage, 'viewing');
    const history = s.stageHistory('L-1');
    assert.deepEqual([history.at(-1).stage, history.at(-1).actor, history.at(-1).id], ['viewing', 'claude:owner', out.body.result.history_id]);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM events WHERE name = 'lead_stage' AND lead_id = 'L-1'").get().n, 1);
    const [a] = auditRows();
    assert.deepEqual([a.user_id, a.action, a.target, a.meta], [owner.user_id, 'stage', 'L-1', { stage: 'viewing', via: 'claude:owner' }]);
    assert.deepEqual(logRows().map((r) => [r.action, r.ok, r.error, r.lead_id, JSON.parse(r.result_json)]), [['lead.stage', 1, null, 'L-1', out.body]], 'the first answer, kept for a replay');
    for (const args of [{ lead_id: 'L-1', stage: 'deleted' }, { lead_id: 'L-1' }, { lead_id: 'L-1', stage: 'won', phone: CLIENT }, { lead_id: 'L 1', stage: 'won' }]) {
      const bad = await act('lead.stage', args);
      assert.deepEqual([bad.status, bad.body.error], [400, 'bad_args'], JSON.stringify(args));
    }
  });
});

test('lead.note: a note touchpoint and the lead\'s notes, as the dashboard writes them; empty or over 2000 characters is bad_args', async () => {
  await withMcp({}, async ({ act, seedChat, on, s, owner, auditRows }) => {
    seedChat({ notes: 'Wants a villa' });
    on('mcp_writes');
    const out = await act('lead.note', { lead_id: 'L-1', text: '  Called, will visit Friday \r\n ' });
    assert.equal(out.status, 200);
    const tp = s.touchpointsForLead('L-1').find((t) => t.id === out.body.result.touchpoint_id);
    assert.deepEqual([tp.channel, tp.event_type, tp.meta], ['manual', 'note', { note: 'Called, will visit Friday', actor: 'claude:owner', actor_id: owner.user_id }]);
    assert.equal(s.getLead('L-1').notes, 'Wants a villa\nCalled, will visit Friday');
    assert.deepEqual(auditRows().map((a) => [a.action, a.meta]), [['note', { via: 'claude:owner' }]]);
    assert.equal((await act('lead.note', { lead_id: 'L-1', text: 'x'.repeat(2000) })).status, 200);
    for (const text of ['', '   ', 'x'.repeat(2001), 42, null]) {
      const bad = await act('lead.note', { lead_id: 'L-1', text });
      assert.deepEqual([bad.status, bad.body.error], [400, 'bad_args'], String(text).slice(0, 10));
    }
  });
});

test('lead.task: a follow-up task with the title as its note and an optional due time; an assignee is not_allowed', async () => {
  await withMcp({}, async ({ act, seedChat, on, s, auditRows }) => {
    seedChat();
    on('mcp_writes');
    const due = NOW + 2 * DAY;
    const out = await act('lead.task', { lead_id: 'L-1', title: 'Send the floor plan', due_at: iso(due) });
    assert.equal(out.status, 200);
    const task = s.db.prepare('SELECT * FROM lead_tasks WHERE task_id = ?').get(out.body.result.task_id);
    assert.deepEqual([task.kind, task.status, task.source, task.due_ts, JSON.parse(task.details).note], ['followup', 'open', 'claude:owner', due, 'Send the floor plan']);
    assert.deepEqual([out.body.result.kind, out.body.result.status, out.body.result.due_ts, out.body.result.due_at], ['followup', 'open', due, iso(due)]);
    assert.deepEqual(auditRows().map((a) => [a.action, a.meta]), [['lead_task', { taskId: task.task_id, kind: 'followup', status: 'open', via: 'claude:owner' }]]);
    // A time without a zone is Riyadh time, as on the dashboard.
    const local = await act('lead.task', { lead_id: 'L-1', title: 'Call back', due_at: '2026-10-01T10:00' });
    assert.equal(local.body.result.due_ts, Date.parse('2026-10-01T10:00:00+03:00'));
    const none = await act('lead.task', { lead_id: 'L-1', title: 'No date' });
    assert.equal(none.body.result.due_ts, null);
    const assigned = await act('lead.task', { lead_id: 'L-1', title: 'For Sara', assignee: 'USR-x' });
    assert.deepEqual([assigned.status, assigned.body.error], [403, 'not_allowed']);
    assert.match(assigned.body.message, /lead\.assign/);
    for (const args of [{ lead_id: 'L-1', title: 'x'.repeat(201) }, { lead_id: 'L-1', title: '' }, { lead_id: 'L-1', title: 'x', due_at: 'tomorrow' },
      { lead_id: 'L-1', title: 'x', due_at: '2026-02-31T10:00:00Z' }]) {
      const bad = await act('lead.task', args);
      assert.deepEqual([bad.status, bad.body.error], [400, 'bad_args'], JSON.stringify(args).slice(0, 60));
    }
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM lead_tasks').get().n, 3);
  });
});

test('lead.assign: the inbox chat\'s handler, by user id or sign-in email; never outside the inbox, never an inactive person', async () => {
  await withMcp({}, async ({ act, seedChat, on, s, team, auditRows }) => {
    seedChat();
    on('mcp_writes');
    const sara = team.addUser({ name: 'Sara', phone: '966500000077' });
    const out = await act('lead.assign', { lead_id: 'L-1', agent: sara.user_id });
    assert.equal(out.status, 200);
    assert.deepEqual(out.body.result, { lead_id: 'L-1', handler_user_id: sara.user_id, handler_name: 'Sara' });
    assert.equal(s.getLead('L-1').handler_user_id, sara.user_id);
    assert.deepEqual(auditRows().map((a) => [a.action, a.meta]), [['handler', { to: sara.user_id, via: 'claude:owner' }]]);
    const omar = team.addUser({ name: 'Omar', phone: '966500000078' });
    s.db.prepare('INSERT INTO signin_emails (user_id, email, created) VALUES (?, ?, ?)').run(omar.user_id, 'omar@example.com', NOW);
    assert.equal((await act('lead.assign', { lead_id: 'L-1', agent: ' Omar@Example.com ' })).body.result.handler_user_id, omar.user_id);
    team.deactivateUser(sara.user_id);
    for (const agent of [sara.user_id, 'USR-none', 'nobody@example.com', '']) {
      const bad = await act('lead.assign', { lead_id: 'L-1', agent });
      assert.deepEqual([bad.status, bad.body.error], [400, 'bad_args'], agent);
    }
    s.insertLead({ lead_id: 'L-2', created: NOW, updated: NOW, phone_e164: '966500000022', channel: 'form', inbox_state: 'unsure' });
    const outside = await act('lead.assign', { lead_id: 'L-2', agent: omar.user_id });
    assert.deepEqual([outside.status, outside.body.error], [403, 'not_allowed']);
    assert.equal(s.getLead('L-2').handler_user_id, null);
  });
});

test('viewing.book: a viewing task (requested, not on the calendar) at a future time, with a known property', async () => {
  await withMcp({}, async ({ act, seedChat, on, s }) => {
    seedChat();
    on('mcp_writes');
    const at = NOW + 3 * DAY;
    const out = await act('viewing.book', { lead_id: 'L-1', at: iso(at), property_id: 'bona-001', notes: 'Bring the keys' });
    assert.equal(out.status, 200);
    assert.deepEqual(out.body.result, {
      lead_id: 'L-1', task_id: out.body.result.task_id, kind: 'viewing', status: 'requested', due_ts: at, due_at: iso(at), property_id: 'BONA-001', on_calendar: false,
    });
    const task = s.db.prepare('SELECT * FROM lead_tasks WHERE task_id = ?').get(out.body.result.task_id);
    assert.deepEqual([task.kind, task.status, task.source, task.due_ts, JSON.parse(task.details)], ['viewing', 'requested', 'claude:owner', at, { note: 'Bring the keys', listing_id: 'BONA-001' }]);
    const view = s.db.prepare("SELECT * FROM ai_viewings WHERE kind = 'task'").get();
    assert.deepEqual([view.viewing_id, view.listing_id, view.active], [task.task_id, 'BONA-001', 1]);
    const plain = await act('viewing.book', { lead_id: 'L-1', at: iso(at + DAY) });
    assert.equal(plain.body.result.property_id, null);
    for (const args of [{ lead_id: 'L-1', at: iso(NOW - HOUR) }, { lead_id: 'L-1' }, { lead_id: 'L-1', at: iso(at), property_id: 'BONA-999' },
      { lead_id: 'L-1', at: iso(at), property_id: 'villa' }, { lead_id: 'L-1', at: iso(at), notes: 'x'.repeat(501) }]) {
      const bad = await act('viewing.book', args);
      assert.deepEqual([bad.status, bad.body.error], [400, 'bad_args'], JSON.stringify(args).slice(0, 70));
    }
  });
});

test('message.send: the dashboard reply, from Bona\'s number, under the owner\'s account, logged and audited; text only, no number', async () => {
  await withMcp({}, async ({ act, seedChat, on, s, owner, calls, refreshed, auditRows, logRows }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    const out = await act('message.send', { lead_id: 'L-1', text: 'Hello, the villa is still available.' });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.result.status, 'accepted');
    assert.match(out.body.result.send_id, /^mcp_[0-9a-f]{32}$/);
    assert.deepEqual(refreshed, ['L-1'], 'the chat is read from WhatsApp first, as the dashboard does');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].body, { number: CLIENT, text: 'Hello, the villa is still available.' });
    const outbox = s.db.prepare('SELECT * FROM wa_outbox').all();
    assert.deepEqual(outbox.map((r) => [r.send_id, r.sender_kind, r.user_id, r.status]), [[out.body.result.send_id, 'staff', owner.user_id, 'accepted']]);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM wa_messages WHERE direction = 'out' AND lead_id = 'L-1'").get().n, 1);
    assert.deepEqual(auditRows().map((a) => [a.user_id, a.action, a.target, a.meta]), [[owner.user_id, 'reply_sent', 'L-1', { status: 'accepted', via: 'claude:owner' }]]);
    const [row] = logRows();
    assert.deepEqual([row.action, row.ok, row.error], ['message.send', 1, null]);
    assert.ok(!row.result_json.includes('villa'), 'the log never holds the text');
    for (const args of [{ lead_id: 'L-1', text: 'x', phone: CLIENT }, { lead_id: 'L-1', text: 'x', to: CLIENT_JID }, { phone: CLIENT, text: 'x' },
      { lead_id: 'L-1', text: 'x'.repeat(1001) }, { lead_id: 'L-1', text: ' ' }]) {
      const bad = await act('message.send', args);
      assert.deepEqual([bad.status, bad.body.error], [400, 'bad_args'], JSON.stringify(args).slice(0, 50));
    }
    assert.equal(calls.length, 1);
  });
});

test('message.send obeys the dashboard\'s rules: never-list and team numbers, chats outside the inbox, lid-only chats, the Replies switch', async () => {
  await withMcp({}, async ({ act, seedChat, on, s, team, calls }) => {
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    seedChat();
    team.addNever({ phone: CLIENT, note: 'family' });
    const never = await act('message.send', { lead_id: 'L-1', text: 'hello' });
    assert.deepEqual([never.status, never.body.error], [403, 'not_allowed']);
    s.insertLead({ lead_id: 'L-2', created: NOW, updated: NOW, phone_e164: '966500000022', wa_jid: '966500000022@s.whatsapp.net', channel: 'whatsapp', inbox_state: 'unsure' });
    const unsure = await act('message.send', { lead_id: 'L-2', text: 'hello' });
    assert.deepEqual([unsure.status, unsure.body.error], [403, 'not_allowed']);
    s.insertLead({ lead_id: 'L-3', created: NOW, updated: NOW, phone_e164: null, wa_lid: '1234567890@lid', channel: 'whatsapp', inbox_state: 'in' });
    const lid = await act('message.send', { lead_id: 'L-3', text: 'hello' });
    assert.deepEqual([lid.status, lid.body.error], [403, 'not_allowed']);
    s.insertLead({ lead_id: 'L-4', created: NOW, updated: NOW, phone_e164: '966500000024', wa_jid: '966500000024@s.whatsapp.net', channel: 'whatsapp', inbox_state: 'in' });
    team.setSetting('inbox_replies', '0');
    const replies = await act('message.send', { lead_id: 'L-4', text: 'hello' });
    assert.deepEqual([replies.status, replies.body.error], [403, 'sends_off']);
    assert.equal(calls.length, 0, 'nothing went to WhatsApp');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM wa_outbox').get().n, 0);
  });
});

test('message.send refuses a client who opted out of Bona Reach (by lead or by number), before and after the chat refresh', async () => {
  const optOut = (s, { phone = CLIENT, leadId = 'L-1' } = {}) => s.db.prepare(`INSERT INTO reach_contacts (phone_e164, lead_id, plan_day, item_no, status, created, updated)
      VALUES (?, ?, '2026-09-20', 1, 'opted_out', ?, ?)`).run(phone, leadId, NOW, NOW);
  await withMcp({}, async ({ act, seedChat, on, s, calls }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    optOut(s, { leadId: null });
    const byNumber = await act('message.send', { lead_id: 'L-1', text: 'hello' });
    assert.deepEqual([byNumber.status, byNumber.body.error], [403, 'not_allowed']);
    assert.match(byNumber.body.message, /opted out/);
    s.db.prepare('DELETE FROM reach_contacts').run();
    optOut(s, { phone: '966500000099' });
    const byLead = await act('message.send', { lead_id: 'L-1', text: 'hello' });
    assert.deepEqual([byLead.status, byLead.body.error], [403, 'not_allowed']);
    for (const status of ['sent', 'declined']) {
      s.db.prepare('UPDATE reach_contacts SET status = ?').run(status);
      assert.equal((await act('message.send', { lead_id: 'L-1', text: `after ${status}` })).status, 200, status);
    }
    assert.equal(calls.length, 2);
  });
  // The stop arrives while the chat is being read again.
  await withMcp({ onRefresh: ({ s }) => optOut(s) }, async ({ act, seedChat, on, calls }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    const late = await act('message.send', { lead_id: 'L-1', text: 'hello' });
    assert.deepEqual([late.status, late.body.error], [403, 'not_allowed']);
    assert.equal(calls.length, 0);
  });
});

test('send cap: the day is the one the message goes out on (a refresh across Riyadh midnight), and the send counts there', async () => {
  const add = (s, n, created) => {
    const ins = s.db.prepare("INSERT INTO mcp_action_log (id, request_id, action, actor, lead_id, ok, created) VALUES (?, ?, 'message.send', 'claude:owner', 'L-9', 1, ?)");
    for (let i = 0; i < n; i += 1) ins.run(`X-${created}-${i}`, randomUUID(), created + i);
  };
  const midnight = riyadhDayStart(NOW) + DAY;
  for (const [already, want] of [[20, 429], [19, 200]]) {
    await withMcp({ onRefresh: ({ s, tick }) => { tick(2000); add(s, already, midnight); } }, async ({ act, seedChat, on, tick, calls, logRows }) => {
      tick(midnight - 1000 - NOW);
      seedChat();
      on('mcp_writes', 'mcp_sends', 'inbox_replies');
      const out = await act('message.send', { lead_id: 'L-1', text: 'just after midnight' });
      assert.equal(out.status, want, `${already} already sent on the new day`);
      assert.equal(calls.length, want === 200 ? 1 : 0);
      const own = logRows().find((r) => r.lead_id === 'L-1');
      if (want === 200) assert.ok(own.created >= midnight, 'the send is counted on the day it went');
      else assert.equal(own.error, 'send_cap');
    });
  }
});

test('send cap: 20 messages a Riyadh day (sent, maybe sent or on the way); yesterday\'s do not count', async () => {
  await withMcp({}, async ({ act, seedChat, on, s, calls }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    assert.equal(SEND_CAP_PER_DAY, 20);
    const start = riyadhDayStart(NOW);
    assert.equal(new Date(start + 3 * HOUR).getUTCHours(), 0, 'Riyadh midnight');
    assert.ok(start <= NOW && NOW - start < DAY);
    const add = s.db.prepare("INSERT INTO mcp_action_log (id, request_id, action, actor, lead_id, ok, error, created) VALUES (?, ?, 'message.send', 'claude:owner', 'L-1', ?, ?, ?)");
    for (let i = 0; i < 20; i += 1) add.run(`Y-${i}`, randomUUID(), 1, null, start - 1);
    for (let i = 0; i < 18; i += 1) add.run(`T-${i}`, randomUUID(), 1, null, start + i);
    add.run('T-u', randomUUID(), 0, 'send_uncertain', start + 30);
    add.run('T-f', randomUUID(), 0, 'send_failed', start + 31);
    const last = await act('message.send', { lead_id: 'L-1', text: 'the twentieth' });
    assert.equal(last.status, 200, 'a failed send does not count; 18 sent + 1 maybe = 19');
    const over = await act('message.send', { lead_id: 'L-1', text: 'the twenty-first' });
    assert.deepEqual([over.status, over.body.error], [429, 'send_cap']);
    assert.equal(calls.length, 1);
  });
});

test('message.send: WhatsApp refusing is send_failed (503), no answer is send_uncertain (202); both logged', async () => {
  const replies = [{ status: 400, body: {} }, { status: 500, body: {} }];
  await withMcp({ reply: (n) => replies[n - 1] }, async ({ act, seedChat, on, logRows, tick }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    const failed = await act('message.send', { lead_id: 'L-1', text: 'one' });
    assert.deepEqual([failed.status, failed.body.error], [503, 'send_failed']);
    tick(5 * 60_000);
    const unsure = await act('message.send', { lead_id: 'L-1', text: 'two' });
    assert.deepEqual([unsure.status, unsure.body.error], [202, 'send_uncertain']);
    assert.deepEqual(logRows().map((r) => [r.ok, r.error]), [[0, 'send_failed'], [0, 'send_uncertain']]);
  });
});

/* ---------------- message.send: the optional unchanged_since guard ---------------- */

const SEEN = NOW - HOUR; // the seedChat message's ts (ms)
const addOutbox = (s, status, created, id = `OB-${status}-${created}`) => s.db.prepare(
  "INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, created, updated) VALUES (?, 'L-1', ?, 'x', NULL, 'staff', ?, ?, ?)",
).run(id, CLIENT_JID, status, created, created);

test('message.send unchanged_since: a newer wa_messages row refuses with 409 changed, nothing is sent', async () => {
  await withMcp({}, async ({ act, seedChat, on, s, inbox, calls, logRows }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    inbox.upsertMessage({ key_id: 'IN-2', lead_id: 'L-1', jid: CLIENT_JID, direction: 'in', sender_kind: 'client', text: 'one more', ts: SEEN + 1 });
    const out = await act('message.send', { lead_id: 'L-1', text: 'hello', unchanged_since: iso(SEEN) });
    assert.deepEqual([out.status, out.body.error], [409, 'changed']);
    assert.match(out.body.message, /new messages since you read it/);
    assert.equal(calls.length, 0);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM wa_outbox').get().n, 0);
    assert.deepEqual(logRows().map((r) => [r.ok, r.error]), [[0, 'changed']]);
  });
});

test('message.send unchanged_since: a pending wa_outbox row refuses whatever its time; a failed one does not', async () => {
  await withMcp({}, async ({ act, seedChat, on, s, calls }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    addOutbox(s, 'failed', NOW - 1000);
    addOutbox(s, 'pending', SEEN - DAY);
    const out = await act('message.send', { lead_id: 'L-1', text: 'hello', unchanged_since: iso(SEEN) });
    assert.deepEqual([out.status, out.body.error], [409, 'changed']);
    assert.equal(calls.length, 0);
    s.db.prepare("DELETE FROM wa_outbox WHERE status = 'pending'").run();
    const ok = await act('message.send', { lead_id: 'L-1', text: 'hello', unchanged_since: iso(SEEN) });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(calls.length, 1);
  });
});

test('message.send unchanged_since: declined, failed or accepted outbox rows newer than the read do not block; uncertain does', async () => {
  await withMcp({}, async ({ act, seedChat, on, s, calls }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    addOutbox(s, 'accepted', SEEN + 5);
    addOutbox(s, 'failed', SEEN + 6);
    const ok = await act('message.send', { lead_id: 'L-1', text: 'hello', unchanged_since: iso(SEEN) });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(calls.length, 1);
    addOutbox(s, 'uncertain', SEEN - DAY);
    const out = await act('message.send', { lead_id: 'L-1', text: 'again', unchanged_since: iso(NOW + DAY) });
    assert.deepEqual([out.status, out.body.error], [409, 'changed']);
    assert.equal(calls.length, 1);
  });
});

test('message.send unchanged_since: the newest time unchanged sends as today; absent is as today', async () => {
  await withMcp({}, async ({ act, seedChat, on, calls }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    const same = await act('message.send', { lead_id: 'L-1', text: 'one', unchanged_since: iso(SEEN) });
    assert.equal(same.status, 200, JSON.stringify(same.body));
    assert.equal(same.body.result.status, 'accepted');
    const none = await act('message.send', { lead_id: 'L-1', text: 'two' });
    assert.equal(none.status, 200, JSON.stringify(none.body));
    assert.equal(calls.length, 2);
  });
});

test('message.send unchanged_since "empty": sends with no rows, refuses with any row', async () => {
  await withMcp({}, async ({ act, seedChat, on, s, calls }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    s.db.prepare('DELETE FROM wa_messages').run();
    const ok = await act('message.send', { lead_id: 'L-1', text: 'first', unchanged_since: 'empty' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(calls.length, 1);
    // the send itself left a wa_messages row: "empty" is now stale
    const stale = await act('message.send', { lead_id: 'L-1', text: 'second', unchanged_since: 'empty' });
    assert.deepEqual([stale.status, stale.body.error], [409, 'changed']);
    assert.equal(calls.length, 1);
  });
});

test('message.send unchanged_since "empty": a chat with a message refuses', async () => {
  await withMcp({}, async ({ act, seedChat, on, calls }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    const out = await act('message.send', { lead_id: 'L-1', text: 'hello', unchanged_since: 'empty' });
    assert.deepEqual([out.status, out.body.error], [409, 'changed']);
    assert.equal(calls.length, 0);
  });
});

test('message.send unchanged_since: a malformed value is bad_args', async () => {
  await withMcp({}, async ({ act, seedChat, on, calls }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    for (const bad of ['yesterday', '', 'EMPTY', '2026-12-19', '2026-12-19T10:00:00', 'x'.repeat(41), `2026-12-19T10:00:00.000Z${' '.repeat(30)}`, 12345, null, {}]) {
      const out = await act('message.send', { lead_id: 'L-1', text: 'hello', unchanged_since: bad });
      assert.deepEqual([out.status, out.body.error], [400, 'bad_args'], JSON.stringify(bad));
    }
    assert.equal(calls.length, 0);
  });
});

test('message.send unchanged_since: the same request_id after a refusal gets the same refusal, nothing is sent', async () => {
  await withMcp({}, async ({ post, seedChat, on, inbox, calls, s }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    inbox.upsertMessage({ key_id: 'IN-2', lead_id: 'L-1', jid: CLIENT_JID, direction: 'in', sender_kind: 'client', text: 'more', ts: SEEN + 1 });
    const msg = { action: 'message.send', args: { lead_id: 'L-1', text: 'hello', unchanged_since: iso(SEEN) }, actor: 'owner', request_id: randomUUID() };
    const first = await post(msg);
    assert.equal(first.status, 409);
    const again = await post(msg);
    const body = await again.json();
    assert.equal(body.error, 'changed');
    assert.equal(body.ok, false);
    assert.equal(body.duplicate, true, 'the stored answer is replayed, as for every logged request');
    assert.equal(calls.length, 0);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM wa_outbox').get().n, 0);
  });
});

/* ---------------- one run per request_id ---------------- */

test('dedupe: the same request_id within 24 h answers 200 with the first answer and runs nothing; later it is refused', async () => {
  await withMcp({}, async ({ post, seedChat, on, s, tick, calls, team }) => {
    seedChat();
    const send = async (body) => { const res = await post(body); return { status: res.status, body: await res.json() }; };
    const refusedId = randomUUID();
    const refused = await send({ action: 'lead.note', args: { lead_id: 'L-1', text: 'x' }, actor: 'owner', request_id: refusedId });
    assert.equal(refused.body.error, 'writes_off');
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    const again = await send({ action: 'lead.note', args: { lead_id: 'L-1', text: 'x' }, actor: 'owner', request_id: refusedId });
    assert.deepEqual([again.status, again.body], [200, { ...refused.body, duplicate: true }], 'the first answer, whatever it was');
    const id = randomUUID();
    const body = { action: 'lead.stage', args: { lead_id: 'L-1', stage: 'qualified' }, actor: 'owner', request_id: id };
    const first = await send(body);
    const second = await send({ ...body, args: { stage: 'qualified', lead_id: 'L-1' } });
    assert.deepEqual([second.status, second.body], [200, { ...first.body, duplicate: true }], 'the same call (keys in any order)');
    assert.equal(s.getLead('L-1').stage, 'qualified');
    assert.equal(s.stageHistory('L-1').filter((h) => h.actor === 'claude:owner').length, 1);
    const sendId = randomUUID();
    const msg = { action: 'message.send', args: { lead_id: 'L-1', text: 'once' }, actor: 'owner', request_id: sendId };
    assert.equal((await send(msg)).status, 200);
    assert.equal((await send(msg)).body.duplicate, true);
    assert.equal(calls.length, 1, 'one message, however often it is asked');
    tick(DAY + 1);
    const late = await send(body);
    assert.deepEqual([late.status, late.body.error], [400, 'bad_args']);
    assert.equal(team.isOn('mcp_writes'), true);
  });
});

test('dedupe: a request_id reused for ANOTHER call is refused (400) and never given the first answer, nor run', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  await withMcp({ reply: async (n) => { if (n === 1) await gate; return { status: 201, body: { key: { id: `WA-KEY-${n}` } } }; } }, async ({ post, seedChat, on, s, calls, logRows }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    const send = async (body) => { const res = await post(body); return { status: res.status, body: await res.json() }; };
    const id = randomUUID();
    const first = await send({ action: 'lead.stage', args: { lead_id: 'L-1', stage: 'qualified' }, actor: 'owner', request_id: id });
    assert.equal(first.status, 200);
    for (const other of [
      { action: 'lead.stage', args: { lead_id: 'L-1', stage: 'lost' }, actor: 'owner' },
      { action: 'lead.note', args: { lead_id: 'L-1', text: 'x' }, actor: 'owner' },
      { action: 'message.send', args: { lead_id: 'L-1', text: 'hello' }, actor: 'owner' },
      { action: 'lead.stage', args: { lead_id: 'L-1', stage: 'qualified' }, actor: 'saleh' },
    ]) {
      const out = await send({ ...other, request_id: id });
      assert.deepEqual([out.status, out.body.ok, out.body.error, out.body.duplicate, out.body.result], [400, false, 'bad_args', undefined, undefined], JSON.stringify(other));
      assert.match(out.body.message, /another call/);
    }
    assert.equal(s.getLead('L-1').stage, 'qualified');
    assert.equal(calls.length, 0, 'no message went');
    // While a send is still on its way, another call under its id is refused too (not "in progress").
    const sendId = randomUUID();
    const pending = post({ action: 'message.send', args: { lead_id: 'L-1', text: 'slow' }, actor: 'owner', request_id: sendId });
    while (calls.length === 0) await new Promise((r) => setTimeout(r, 5));
    const crossed = await send({ action: 'message.send', args: { lead_id: 'L-1', text: 'other words' }, actor: 'owner', request_id: sendId });
    assert.deepEqual([crossed.status, crossed.body.error], [400, 'bad_args']);
    release();
    assert.equal((await pending).status, 200);
    assert.equal(calls.length, 1);
    assert.equal(logRows().length, 2, 'the refusals took no row');
  });
});

test('dedupe: a second request with the same id while the first is still sending is in_progress (409), and only one message goes', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  await withMcp({ reply: async () => { await gate; return { status: 201, body: { key: { id: 'WA-KEY-9' } } }; } }, async ({ post, seedChat, on, calls }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_replies');
    const msg = { action: 'message.send', args: { lead_id: 'L-1', text: 'slow' }, actor: 'owner', request_id: randomUUID() };
    const first = post(msg);
    while (calls.length === 0) await new Promise((r) => setTimeout(r, 5));
    const second = await post(msg);
    assert.equal(second.status, 409);
    assert.equal((await second.json()).error, 'in_progress');
    release();
    assert.equal((await first).status, 200);
    assert.equal(calls.length, 1);
  });
});

test('a send cut off by a restart: at start-up it becomes send_uncertain, counts against the day, and its request_id never sends again', async () => {
  const s = openDb(':memory:');
  try {
    const id = randomUUID();
    s.db.prepare("INSERT INTO mcp_action_log (id, request_id, action, actor, lead_id, ok, error, created) VALUES ('P-1', ?, 'message.send', 'claude:owner', 'L-1', NULL, 'pending', ?)").run(id, NOW);
    const team = createTeam(s, { now: () => NOW });
    createMcpAction({ db: s, team, keySha256: KEY_SHA, now: () => NOW });
    const row = s.db.prepare('SELECT * FROM mcp_action_log WHERE request_id = ?').get(id);
    assert.deepEqual([row.ok, row.error, JSON.parse(row.result_json).error], [0, 'send_uncertain', 'send_uncertain']);
  } finally { s.close(); }
});

/* ---------------- wired into the app ---------------- */

test('the app serves the route ahead of the CORS preflight, with no CORS headers, and stays dark without BONA_MCP_ACTION_KEY_SHA256', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-mcp-'));
  const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: 'https://bona.azoz.uk' });
  const mk = (mcpActionKeySha256) => createApp({
    config: {
      port: 0, host: '127.0.0.1', siteUrl: 'https://bona.azoz.uk', publicApi: 'https://bona-api.azoz.uk',
      dataDir, inventoryFile: WORKTREE_LISTINGS, origins: DEFAULT_ORIGINS, toolToken: 'a'.repeat(32),
      retellApiKey: 'test', retellMock: true, chatAgentId: 'agent_chat', voiceAgentId: 'agent_voice',
      maxBodyBytes: 16 * 1024, chatRatePerMin: 30, tokenRatePerMin: 6, env: {}, ids: {}, version: '1.0.0',
      toolRatePerMin: 600, toolAuthFailRatePerMin: 10, allowQueryToken: false, trustedProxies: [],
      maxChatsPerDay: 300, maxCallsPerDay: 60, maxTurnsPerSession: 40, mcpActionKeySha256,
    },
    inventory, db: openDb(':memory:'), probeRetell: async () => 'ok', sendWhatsApp: async () => ({ ok: true }), log: () => {},
  });
  try {
    for (const [digest, want] of [[KEY_SHA, 401], [undefined, 404], ['short', 404]]) {
      const app = mk(digest);
      await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
      const base = `http://127.0.0.1:${app.server.address().port}`;
      try {
        const res = await fetch(`${base}${MCP_ACTION_PATH}`, { method: 'POST', headers: { ...JSON_H, Origin: 'https://bona-real-estate.com' }, body: '{}' });
        assert.equal(res.status, want, String(digest));
        assert.equal(res.headers.get('access-control-allow-origin'), null);
        const pre = await fetch(`${base}${MCP_ACTION_PATH}`, { method: 'OPTIONS', headers: { Origin: 'https://bona-real-estate.com', 'Access-Control-Request-Method': 'POST' } });
        for (const [k] of pre.headers) assert.doesNotMatch(k, /^access-control-/i, `preflight ${String(digest)}`);
      } finally {
        await new Promise((r) => app.server.close(r));
      }
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
