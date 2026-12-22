/**
 * Migration v14 (2026-12-16 MCP spec §2): the `ai_*` views the owner's Claude app reads through the bridge (bona.db opened
 * read-only), and the `mcp_action_log` table lib/mcp-action.mjs writes. The views show names, full phones, message text,
 * call transcripts and notes (owner decision 16 Dec 2026) and NEVER an id number, a deed number, a password, a token, a
 * secret, a one-time code, a passkey, a push subscription, a tracking id (ip, ua, fbp, fbc, click ids, the visitor's session
 * and anon ids) or a recording's file. All data here is made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb, migrate, SCHEMA_VERSION } from '../lib/db.mjs';
import { createTeam, SWITCH_KEYS, SETTINGS_DEFAULTS } from '../lib/team.mjs';
import { addTask } from '../lib/lead-tasks.mjs';
import { createInboxStore, RETENTION_MS } from '../lib/inbox/store.mjs';

const NOW = 1_790_500_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const EXPECTED_VIEWS = [
  'ai_ad_spend', 'ai_calls', 'ai_events_daily', 'ai_leads', 'ai_mcp_actions', 'ai_owner_notes', 'ai_reach', 'ai_stage_history',
  'ai_switches', 'ai_tasks', 'ai_team', 'ai_touchpoints', 'ai_viewings', 'ai_wa_messages',
];

/** Column names no ai_ view may have (the spec's banned list, plus the tracking and auth columns the tables hold). */
const BANNED = [
  /^id_number/, /deed_number/, /password/, /token/, /secret/, /^otp/, /passkey/, /webauthn/, /p256dh/, /^auth$/, /endpoint/,
  /^ip$/, /^ua$/, /user_agent/, /^fbp$/, /^fbc$/, /click_id/, /gclid/, /^ttp$/, /^scid$/, /dana_chat_id/, /audio_file/,
  /audio_sha256/, /^meta$/, /first_touch/, /last_touch/, /session_id/, /anon_id/, /^jid$/, /wa_jid/, /wa_lid/, /event_id/,
  /code_hash/, /nonce/, /verifier/, /device_hash/, /^ref$/,
];
/** Tables a view must never read: sign-in, sessions, devices, push, and the files a team member sent into a chat (client files, their names). */
const AUTH_READ = /\b(?:FROM|JOIN)\s+(?:auth_\w+|passkeys|push_subscriptions|signin_\w+|linked_identities|oauth_states|known_devices|qr_logins|sessions|chat_files|chat_property_files)\b/i;

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-ai-views-'));
  const file = path.join(dir, 'bona.db');
  const s = openDb(file);
  return { s, file, done: () => { s.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

const views = (s) => s.db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view' AND name LIKE 'ai\\_%' ESCAPE '\\' ORDER BY name").all();
const columnsOf = (s, view) => s.db.prepare(`PRAGMA table_info(${view})`).all().map((c) => c.name);
const rowsOf = (s, view, where = '', ...args) => s.db.prepare(`SELECT * FROM ${view} ${where}`).all(...args).map((r) => ({ ...r }));

test('v17: the ai_ views are exactly the agreed set, on a file the migrations built', () => {
  const { s, done } = tempDb();
  try {
    assert.equal(SCHEMA_VERSION, 17);
    assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, 17);
    assert.deepEqual(views(s).map((v) => v.name), EXPECTED_VIEWS);
  } finally { done(); }
});

test('no ai_ view has a banned column name, and none reads a sign-in, session, device or push table', () => {
  const { s, done } = tempDb();
  try {
    for (const { name, sql } of views(s)) {
      const cols = columnsOf(s, name);
      assert.ok(cols.length > 0, `${name} has columns`);
      for (const col of cols) {
        for (const re of BANNED) assert.doesNotMatch(col, re, `${name}.${col} is banned (${re})`);
      }
      assert.doesNotMatch(sql, AUTH_READ, `${name} reads an auth table`);
    }
  } finally { done(); }
});

/** A file with one of everything, each tracking or secret value a marker the views must never show. */
function seedEverything(s) {
  const team = createTeam(s, { now: () => NOW });
  const owner = team.ensureOwner({ phone: '966500000010', name: 'Owner' });
  s.upsertSession({ session_id: 'S-1', anon_id: 'ANON-MARK', started: NOW - DAY, last_seen: NOW, ip: '203.0.113.77', ua: 'UA-MARK', fbp: 'FBP-MARK', fbc: 'FBC-MARK', ttp: 'TTP-MARK', scid: 'SCID-MARK' });
  s.insertLead({
    lead_id: 'L-A', created: NOW - 2 * DAY, updated: NOW - DAY, phone_e164: '966500000021', wa_jid: '966500000021@s.whatsapp.net', wa_lid: 'LID-MARK@lid',
    name: 'Client A', channel: 'whatsapp', source: 'meta', click_ids: { gclid: 'GCLID-MARK', fbclid: 'FBCLID-MARK' }, session_id: 'S-1', anon_id: 'ANON-MARK',
    first_touch: { gclid: 'GCLID-MARK2' }, last_touch: { ttclid: 'TTCLID-MARK' }, stage: 'new', inbox_state: 'in', dana_chat_id: 'DANA-CHAT-MARK',
    first_inbound_ts: NOW - 2 * DAY + 60_000, handler_user_id: owner.user_id, notes: 'Wants a villa',
  });
  s.addTouchpoint({ lead_id: 'L-A', ts: NOW - 2 * DAY, channel: 'whatsapp', event_type: 'lead_created', meta: { snippet: 'Hello about BONA-001', ad_meta: { ctwa_clid: 'CTWA-MARK' } } });
  s.addTouchpoint({ lead_id: 'L-A', ts: NOW - DAY, channel: 'manual', event_type: 'note', meta: { note: 'Called back', actor: 'Owner', actor_id: owner.user_id } });
  // A damaged row must not make a view raise.
  s.db.prepare("INSERT INTO touchpoints (id, lead_id, ts, channel, event_type, meta) VALUES ('tp-bad', 'L-A', ?, 'x', 'x', '{not json')").run(NOW);
  s.setStage('L-A', 'contacted', { actor: 'ACTOR-MARK', note: 'first call', now: NOW - DAY });
  s.insertEvent({ event_id: 'EV-MARK', ts: NOW - HOUR, name: 'page_view', anon_id: 'ANON-MARK', session_id: 'S-1', listing_id: 'BONA-001', ip: '203.0.113.78', ua: 'UA-MARK2' });
  s.db.prepare(`INSERT INTO wa_messages (key_id, lead_id, jid, direction, sender_kind, text, ts, status) VALUES ('K-1', 'L-A', 'LID-MARK2@lid', 'in', 'client', 'Is it still available?', ?, 'read')`).run(NOW - HOUR);
  s.db.prepare(`INSERT INTO calls (call_id, kind, started, seconds, caller_e164, lead_id, summary, turns, page, audio_status, audio_file, audio_sha256, received)
                VALUES ('C-1', 'web', ?, 60, NULL, 'L-A', 'Asked about BONA-001', '[]', '/en/listings/bona-001?gclid=GCLID-MARK3', 'none', 'AUDIO-FILE-MARK.mp3', 'AUDIO-SHA-MARK', ?)`).run(NOW - HOUR, NOW);
  s.db.prepare(`INSERT INTO auth_sessions (token_hash, created, expires, ua, user_id) VALUES ('TOKEN-HASH-MARK', ?, ?, 'UA-MARK3', ?)`).run(NOW, NOW + DAY, owner.user_id);
  s.db.prepare(`INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, user_id, created, updated) VALUES ('PS-1', 'https://push.example/ENDPOINT-MARK', 'P256-MARK', 'AUTH-MARK', ?, ?, ?)`).run(owner.user_id, NOW, NOW);
  s.upsertSpend({ day: '2026-09-27', platform: 'meta', campaign_id: 'c1', campaign_name: 'Villas', spend_sar: 12.5, clicks: 3, impressions: 100 });
  s.db.prepare(`INSERT INTO owner_notes (note_id, kind, lead_id, dedupe_key, due_ts, status, send_id, meta, created, updated) VALUES ('N-1', 'new_client', 'L-A', 'new_client:L-A', ?, 'sent', 'SEND-MARK', '{"code":"x"}', ?, ?)`).run(NOW, NOW, NOW);
  s.db.prepare(`INSERT INTO reach_days (day, status, dry, created, updated) VALUES ('2026-09-28', 'done', 0, ?, ?)`).run(NOW, NOW);
  s.db.prepare(`INSERT INTO reach_contacts (phone_e164, first_name, plan_day, item_no, status, created, updated) VALUES ('966500000031', 'Reach One', '2026-09-28', 1, 'sent', ?, ?), ('966500000032', 'Reach Two', '2026-09-28', 2, 'declined', ?, ?)`).run(NOW, NOW, NOW, NOW);
  return { team, owner };
}

test('values never leak: no tracking id, token, push key, recording file or staff actor reaches any ai_ view, and every view answers', () => {
  const { s, done } = tempDb();
  try {
    seedEverything(s);
    const all = JSON.stringify(Object.fromEntries(views(s).map(({ name }) => [name, rowsOf(s, name)])));
    for (const mark of ['ANON-MARK', 'UA-MARK', 'FBP-MARK', 'FBC-MARK', 'TTP-MARK', 'SCID-MARK', '203.0.113.', 'GCLID-MARK', 'FBCLID-MARK', 'TTCLID-MARK',
      'CTWA-MARK', 'DANA-CHAT-MARK', 'LID-MARK', 'EV-MARK', 'TOKEN-HASH-MARK', 'ENDPOINT-MARK', 'P256-MARK', 'AUTH-MARK', 'AUDIO-FILE-MARK', 'AUDIO-SHA-MARK',
      'ACTOR-MARK', 'SEND-MARK']) {
      assert.ok(!all.includes(mark), `${mark} leaked`);
    }
    // What the owner decided to show is there.
    for (const shown of ['Client A', '966500000021', 'Wants a villa', 'Called back', 'Hello about BONA-001', 'Is it still available?', 'Asked about BONA-001', 'first call']) {
      assert.ok(all.includes(shown), `${shown} is shown`);
    }
    const [call] = rowsOf(s, 'ai_calls');
    assert.equal(call.page, '/en/listings/bona-001', 'the page without its query string');
    const tps = rowsOf(s, 'ai_touchpoints', 'ORDER BY ts');
    assert.equal(tps.find((t) => t.id === 'tp-bad').note, null, 'a damaged meta reads as nothing');
    assert.equal(tps.find((t) => t.event_type === 'note').note, 'Called back');
    assert.equal(tps.find((t) => t.event_type === 'lead_created').snippet, 'Hello about BONA-001');
    const [lead] = rowsOf(s, 'ai_leads');
    assert.equal(lead.handler_name, 'Owner');
    assert.equal(lead.on_whatsapp, 1);
    assert.equal(lead.created_at, new Date(Math.floor((NOW - 2 * DAY) / 1000) * 1000).toISOString().replace('.000Z', 'Z'));
    const [reach] = rowsOf(s, 'ai_reach');
    assert.deepEqual({ day: reach.day, contacts: reach.contacts, sent: reach.sent, declined: reach.declined }, { day: '2026-09-28', contacts: 2, sent: 1, declined: 1 });
    assert.equal(rowsOf(s, 'ai_team').length, 1);
  } finally { done(); }
});

test('ai_leads.waiting is the dashboard queue (WAITING_WHERE) and the wait runs from the first inbound message, else from creation', () => {
  const { s, done } = tempDb();
  try {
    const lead = (id, patch) => s.insertLead({ lead_id: id, created: NOW - DAY, updated: NOW - DAY, phone_e164: null, channel: 'form', ...patch });
    lead('W-new', { stage: 'new', first_inbound_ts: NOW - 20 * HOUR });
    lead('W-null', { stage: null });
    lead('W-viewing', { stage: 'viewing' });
    lead('N-won', { stage: 'won' });
    lead('N-lost', { stage: 'lost' });
    lead('N-replied', { stage: 'new', first_reply_ts: NOW - HOUR });
    const rows = Object.fromEntries(rowsOf(s, 'ai_leads').map((r) => [r.lead_id, r]));
    const waiting = Object.keys(rows).filter((id) => rows[id].waiting === 1).sort();
    assert.deepEqual(waiting, s.waitingLeads({ limit: 500 }).map((l) => l.lead_id).sort());
    assert.deepEqual(waiting, ['W-new', 'W-null', 'W-viewing']);
    assert.equal(rows['W-new'].wait_since, NOW - 20 * HOUR);
    assert.equal(rows['W-null'].wait_since, NOW - DAY, 'no inbound message: from creation');
    assert.equal(rows['N-won'].wait_since, null);
  } finally { done(); }
});

test('a chat the owner marked Not a client is not waiting (v17): out of waitingLeads, countWaitingLeads and ai_leads.waiting; a normal chat stays; moved back in, it waits again', () => {
  const { s, done } = tempDb();
  try {
    const inbox = createInboxStore(s, { now: () => NOW });
    // Four unanswered chats, the oldest first: n hours of wait = 10 - n.
    const chat = (id, n, inboxState) => s.insertLead({
      lead_id: id, created: NOW - DAY, updated: NOW - DAY, phone_e164: `96650000005${n}`, wa_jid: `96650000005${n}@s.whatsapp.net`,
      channel: 'whatsapp', stage: 'new', first_inbound_ts: NOW - (10 - n) * HOUR, inbox_state: inboxState,
    });
    chat('NORMAL', 1, 'in');
    chat('MARKED', 2, 'in');
    chat('UNSURE', 3, 'unsure');
    chat('NO-STATE', 4, null);
    const queue = () => s.waitingLeads({ limit: 50 }).map((l) => l.lead_id);
    const staffQueue = () => s.waitingLeads({ limit: 500, inboxState: 'in' }).map((l) => l.lead_id);
    const view = () => Object.fromEntries(rowsOf(s, 'ai_leads').map((r) => [r.lead_id, r]));
    const viewWaiting = () => Object.values(view()).filter((r) => r.waiting === 1).map((r) => r.lead_id).sort();

    // Before the mark every one of them is owed a reply.
    assert.deepEqual(queue(), ['NORMAL', 'MARKED', 'UNSURE', 'NO-STATE']);
    assert.equal(s.countWaitingLeads(), 4);
    assert.deepEqual(viewWaiting(), ['MARKED', 'NO-STATE', 'NORMAL', 'UNSURE']);

    // Not a client (lib/dashboard/routes.mjs inboxOut): leaveInbox. The stage and the reply clock stay as they were.
    inbox.leaveInbox('MARKED');
    const marked = s.getLead('MARKED');
    assert.deepEqual([marked.inbox_state, marked.stage, marked.first_reply_ts, marked.first_inbound_ts], ['out', 'new', null, NOW - 8 * HOUR]);
    assert.deepEqual(queue(), ['NORMAL', 'UNSURE', 'NO-STATE'], 'the marked chat is off the list; the others keep their order');
    assert.equal(s.countWaitingLeads(), 3, 'and off the count');
    assert.deepEqual(viewWaiting(), ['NO-STATE', 'NORMAL', 'UNSURE'], 'and off ai_leads.waiting');
    assert.deepEqual([view().MARKED.waiting, view().MARKED.wait_since, view().MARKED.wait_since_at], [0, null, null]);
    assert.equal(view().MARKED.inbox_state, 'out', 'the row itself is still listed');
    // A normal chat, one on the Unsure list and one no rule has placed are as before.
    assert.deepEqual([view().NORMAL.waiting, view().NORMAL.wait_since], [1, NOW - 9 * HOUR]);
    assert.deepEqual([view().UNSURE.waiting, view()['NO-STATE'].waiting], [1, 1]);
    assert.deepEqual(staffQueue(), ['NORMAL'], "a staff member's list (inboxState 'in') works as before");

    // The owner's Move to Bona inbox (inboxMove): in again, so it is owed a reply again, timed from its first message.
    inbox.setInboxState('MARKED', 'in', { since: NOW });
    assert.deepEqual(queue(), ['NORMAL', 'MARKED', 'UNSURE', 'NO-STATE']);
    assert.equal(s.countWaitingLeads(), 4);
    assert.deepEqual([view().MARKED.waiting, view().MARKED.wait_since], [1, NOW - 8 * HOUR]);
    assert.deepEqual(staffQueue(), ['NORMAL', 'MARKED']);
    // The view and the dashboard's list agree at the end too.
    assert.deepEqual(viewWaiting(), s.waitingLeads({ limit: 500 }).map((l) => l.lead_id).sort());
  } finally { done(); }
});

test("fifty old Not a client chats do not push a real waiting client off the owner's 50-row list, and the total counts only the client", () => {
  const { s, done } = tempDb();
  try {
    const inbox = createInboxStore(s, { now: () => NOW });
    const chat = (id, since) => s.insertLead({ lead_id: id, created: since, updated: since, phone_e164: null, channel: 'whatsapp', stage: 'new', first_inbound_ts: since, inbox_state: 'unsure' });
    for (let i = 0; i < 50; i += 1) chat(`DEAD-${String(i).padStart(2, '0')}`, NOW - 30 * DAY + i);
    chat('CLIENT', NOW - HOUR);
    for (let i = 0; i < 50; i += 1) inbox.leaveInbox(`DEAD-${String(i).padStart(2, '0')}`);
    // routes.mjs overview, the owner's path: waitingLeads({ limit: 50 }) and countWaitingLeads().
    assert.deepEqual(s.waitingLeads({ limit: 50 }).map((l) => l.lead_id), ['CLIENT']);
    assert.equal(s.countWaitingLeads(), 1);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM ai_leads WHERE waiting = 1').get().n, 1);
    assert.equal(s.countLeads(), 51, 'no lead row is gone');
  } finally { done(); }
});

test('ai_calls leaves out a call the owner deleted', () => {
  const { s, done } = tempDb();
  try {
    const add = s.db.prepare("INSERT INTO calls (call_id, kind, started, received) VALUES (?, 'phone', ?, ?)");
    add.run('C-keep', NOW, NOW);
    add.run('C-gone', NOW, NOW);
    s.db.prepare('INSERT INTO calls_deleted (call_id, ts) VALUES (?, ?)').run('C-gone', NOW);
    assert.deepEqual(rowsOf(s, 'ai_calls').map((c) => c.call_id), ['C-keep']);
  } finally { done(); }
});

test('ai_viewings: a calendar booking counts only with its task; a hold is a hold; a viewing task without a booking is listed once', () => {
  const { s, done } = tempDb();
  try {
    for (const id of ['V-1', 'V-2', 'V-3']) s.insertLead({ lead_id: id, created: NOW, updated: NOW, channel: 'whatsapp' });
    const booked = addTask(s, { leadId: 'V-1', kind: 'viewing', dueTs: NOW + DAY, now: NOW });
    s.db.prepare("UPDATE lead_tasks SET status = 'confirmed', details = ? WHERE task_id = ?").run(JSON.stringify({ booking_id: 'B-1', listing_id: 'BONA-001', slot_start: 'x' }), booked.task_id);
    const book = s.db.prepare(`INSERT INTO viewing_bookings (booking_id, lead_id, task_id, listing_id, start_ts, end_ts, event_id, status, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    book.run('B-1', 'V-1', booked.task_id, 'BONA-001', NOW + DAY, NOW + DAY + HOUR, 'EVT-1', 'booked', NOW, NOW);
    book.run('B-2', 'V-2', null, 'BONA-002', NOW + 2 * DAY, NOW + 2 * DAY + HOUR, 'EVT-2', 'booked', NOW, NOW);
    const asked = addTask(s, { leadId: 'V-3', kind: 'viewing', details: { note: 'after work' }, dueTs: NOW + 3 * DAY, now: NOW });
    s.db.prepare("UPDATE lead_tasks SET details = json_set(details, '$.listing_id', 'BONA-003') WHERE task_id = ?").run(asked.task_id);
    const rows = Object.fromEntries(rowsOf(s, 'ai_viewings').map((r) => [r.viewing_id, r]));
    assert.deepEqual(Object.keys(rows).sort(), ['B-1', 'B-2', asked.task_id].sort(), 'the booked task is not listed a second time');
    assert.deepEqual([rows['B-1'].kind, rows['B-1'].status, rows['B-1'].active, rows['B-1'].lead_id], ['calendar', 'booked', 1, 'V-1']);
    assert.deepEqual([rows['B-2'].status, rows['B-2'].active], ['hold', 0]);
    const t = rows[asked.task_id];
    assert.deepEqual([t.kind, t.status, t.active, t.listing_id, t.start_ts, t.note], ['task', 'requested', 1, 'BONA-003', NOW + 3 * DAY, 'after work']);
  } finally { done(); }
});

test('ai_switches lists every switch with its state (only an exact 1 is on) and who changed it, never a user id', () => {
  const { s, done } = tempDb();
  try {
    const team = createTeam(s, { now: () => NOW });
    const owner = team.ensureOwner({ phone: '966500000010', name: 'Owner' });
    team.setSetting('dana_enabled', '1', { by: owner.user_id });
    team.setSetting('web_chat_enabled', '0', { by: 'system' });
    team.setSetting('reach_enabled', '0', { by: `stop-all:${owner.user_id}` });
    s.db.prepare("INSERT INTO settings (key, value, updated, updated_by) VALUES ('owner_notes', 'yes', ?, '')").run(NOW);
    const rows = Object.fromEntries(rowsOf(s, 'ai_switches').map((r) => [r.key, r]));
    assert.deepEqual(Object.keys(rows).sort(), [...SWITCH_KEYS].sort(), 'exactly the switches (a new switch needs a migration that recreates the view)');
    for (const key of SWITCH_KEYS) {
      assert.equal(rows[key].default_on, SETTINGS_DEFAULTS[key] === '1' ? 1 : 0, `${key} default`);
      assert.equal(rows[key].is_on, team.isOn(key) ? 1 : 0, `${key} reads as team.isOn does`);
    }
    assert.deepEqual([rows.dana_enabled.is_on, rows.dana_enabled.changed_by], [1, 'person']);
    assert.equal(rows.web_chat_enabled.changed_by, 'system');
    assert.equal(rows.reach_enabled.changed_by, 'stop-all');
    assert.deepEqual([rows.owner_notes.is_on, rows.owner_notes.changed_by], [0, 'unknown'], 'a damaged value is off');
    assert.deepEqual([rows.mcp_writes.is_on, rows.mcp_writes.changed_by], [0, null]);
    assert.ok(!JSON.stringify(rows).includes(owner.user_id));
  } finally { done(); }
});

test('ai_events_daily counts by Riyadh day, with no visitor in it', () => {
  const { s, done } = tempDb();
  try {
    // 2026-09-27 22:30 UTC is 2026-09-28 01:30 in Riyadh.
    const late = Date.UTC(2026, 8, 27, 22, 30);
    s.insertEvent({ event_id: 'e1', ts: late, name: 'page_view', session_id: 'S-1', listing_id: 'BONA-001' });
    s.insertEvent({ event_id: 'e2', ts: late + 60_000, name: 'page_view', session_id: 'S-2', listing_id: 'BONA-001' });
    s.insertEvent({ event_id: 'e3', ts: Date.UTC(2026, 8, 27, 12, 0), name: 'page_view', session_id: 'S-1', listing_id: 'BONA-001' });
    const rows = rowsOf(s, 'ai_events_daily', 'ORDER BY day');
    assert.deepEqual(rows.map((r) => [r.day, r.name, r.listing_id, r.events, r.sessions]), [
      ['2026-09-27', 'page_view', 'BONA-001', 1, 1],
      ['2026-09-28', 'page_view', 'BONA-001', 2, 2],
    ]);
  } finally { done(); }
});

test('a v13 file upgrades to the current version with its rows, and mcp_action_log takes one row per request_id', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-ai-views-'));
  const file = path.join(dir, 'bona.db');
  try {
    const raw = new DatabaseSync(file);
    migrate(raw, { upTo: 13 });
    raw.prepare("INSERT INTO leads (lead_id, created, updated, name, stage) VALUES ('OLD-1', ?, ?, 'Old', 'new')").run(NOW, NOW);
    raw.close();
    const s = openDb(file);
    try {
      assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
      assert.deepEqual(rowsOf(s, 'ai_leads').map((r) => [r.lead_id, r.waiting]), [['OLD-1', 1]]);
      const ins = s.db.prepare("INSERT INTO mcp_action_log (id, request_id, action, actor, ok, created) VALUES (?, 'r-1', 'lead.note', 'claude:owner', 1, ?)");
      ins.run('M-1', NOW);
      assert.throws(() => ins.run('M-2', NOW), /UNIQUE/);
      assert.deepEqual(rowsOf(s, 'ai_mcp_actions').map((r) => [r.request_id, r.action, r.actor, r.ok]), [['r-1', 'lead.note', 'claude:owner', 1]]);
    } finally { s.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a chat the owner threw out shows no text: Not a client, a never-list number, a colleague (before and after the purge), and none past retention', () => {
  const { s, done } = tempDb();
  try {
    const team = createTeam(s, { now: () => NOW });
    team.ensureOwner({ phone: '966500000010', name: 'Owner' });
    const inbox = createInboxStore(s, { now: () => NOW });
    const chat = (id, phone) => {
      s.insertLead({ lead_id: id, created: NOW, updated: NOW, phone_e164: phone, wa_jid: `${phone}@s.whatsapp.net`, name: id, channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
      s.addTouchpoint({ lead_id: id, ts: NOW, channel: 'whatsapp', event_type: 'lead_created', meta: { snippet: `FIRST-${id}` } });
      inbox.upsertMessage({ key_id: `K-${id}`, lead_id: id, jid: `${phone}@s.whatsapp.net`, direction: 'in', sender_kind: 'client', text: `TEXT-${id}`, ts: NOW });
    };
    chat('KEEP', '966500000041');
    chat('NOT-A-CLIENT', '966500000042');
    chat('NEVER', '966500000043');
    chat('COLLEAGUE', '966500000044');
    const text = () => JSON.stringify([rowsOf(s, 'ai_touchpoints'), rowsOf(s, 'ai_wa_messages')]);
    // Not a client (lib/dashboard/routes.mjs inboxOut): leaveInbox.
    inbox.leaveInbox('NOT-A-CLIENT');
    // A never-list number and a colleague: hidden from the moment the number is added, before the daily sweep purges it.
    team.addNever({ phone: '966500000043', note: 'family' });
    team.addUser({ name: 'Colleague', phone: '966500000044' });
    for (const id of ['NOT-A-CLIENT', 'NEVER', 'COLLEAGUE']) {
      assert.ok(!text().includes(`FIRST-${id}`), `${id}: no first message`);
      assert.ok(!text().includes(`TEXT-${id}`), `${id}: no chat text`);
    }
    // ... and after the purge the Team page (leaveInboxFor) and the daily sweep run.
    for (const id of ['NEVER', 'COLLEAGUE']) inbox.leaveInbox(id);
    for (const id of ['NOT-A-CLIENT', 'NEVER', 'COLLEAGUE']) assert.ok(!text().includes(`FIRST-${id}`), `${id} after the purge`);
    assert.ok(text().includes('FIRST-KEEP') && text().includes('TEXT-KEEP'), 'a chat still in shows its text');
    assert.equal(rowsOf(s, 'ai_touchpoints', "WHERE lead_id = 'NOT-A-CLIENT'").length, 1, 'the touchpoint stays, without its text');
    // Moved back in by the owner: its first message shows again, as in the inbox.
    s.db.prepare("UPDATE leads SET inbox_state = 'in' WHERE lead_id = 'NOT-A-CLIENT'").run();
    assert.ok(text().includes('FIRST-NOT-A-CLIENT'));
    // Retention (5 years, inbox/store.mjs RETENTION_MS): a first message older than that is gone from the view too.
    const real = Date.now();
    s.addTouchpoint({ lead_id: 'KEEP', ts: real - RETENTION_MS - DAY, channel: 'whatsapp', event_type: 'lead_created', meta: { snippet: 'TOO-OLD' } });
    s.addTouchpoint({ lead_id: 'KEEP', ts: real - RETENTION_MS + DAY, channel: 'whatsapp', event_type: 'lead_created', meta: { snippet: 'NOT-TOO-OLD' } });
    assert.ok(!text().includes('"TOO-OLD"'), 'older than retention: hidden');
    assert.ok(text().includes('NOT-TOO-OLD'));
  } finally { done(); }
});

test('v15: a v14 file gets the Call button switch (phone_dial) in ai_switches, off by default, and keeps every other row', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-ai-views-'));
  const file = path.join(dir, 'bona.db');
  try {
    const raw = new DatabaseSync(file);
    migrate(raw, { upTo: 14 });
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM ai_switches WHERE key = 'phone_dial'").get().n, 0, 'a genuine v14 file');
    raw.prepare("INSERT INTO settings (key, value, updated, updated_by) VALUES ('mcp_writes', '1', ?, 'USR-1')").run(NOW);
    raw.close();
    const s = openDb(file);
    try {
      assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, 17);
      const rows = Object.fromEntries(rowsOf(s, 'ai_switches').map((r) => [r.key, r]));
      assert.deepEqual(Object.keys(rows).sort(), [...SWITCH_KEYS].sort());
      assert.deepEqual([rows.phone_dial.is_on, rows.phone_dial.default_on, rows.phone_dial.changed_by], [0, 0, null]);
      assert.deepEqual([rows.mcp_writes.is_on, rows.mcp_writes.changed_by], [1, 'person'], 'the other rows read as before');
      s.db.prepare("INSERT INTO settings (key, value, updated, updated_by) VALUES ('phone_dial', '1', ?, 'USR-1')").run(NOW);
      assert.equal(rowsOf(s, 'ai_switches', "WHERE key = 'phone_dial'")[0].is_on, 1);
    } finally { s.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
