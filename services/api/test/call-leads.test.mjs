/**
 * An unknown caller who left details becomes a lead (lib/call-leads.mjs, 26 Dec 2026), only with BONA_CALL_LEADS=1. Every name and number is made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../index.mjs';
import { createCallLeads } from '../lib/call-leads.mjs';
import { createCalls, signUpload } from '../lib/calls.mjs';
import { loadConfig, redacted, siteNumbers } from '../lib/config.mjs';
import { DEFAULT_ORIGINS } from '../lib/cors.mjs';
import { openDb } from '../lib/db.mjs';
import { createInboxStore } from '../lib/inbox/store.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import { createTeam } from '../lib/team.mjs';

const NOW = Date.parse('2026-12-24T10:00:00Z');
const CALLER = '966500000177';
const SECRET = 's'.repeat(40);
const idOf = (n) => `bona-20261224-101500-${String(n).padStart(6, '0')}`;
const DETAILS = {
  name: 'Demo Caller', need: 'a home to buy', property_type: 'villa', area: 'Obhur', budget: '4 million', timing: 'this month', viewing_times: 'Thursday evening',
  notes: 'has two cars', listing_ids: ['BONA-W003'], recording_declined: false,
};

function record(n, { details = DETAILS, ...over } = {}) {
  return {
    schema: 'bona-call-record/1', call_id: idOf(n), direction: 'inbound', caller: `+${CALLER}`, started_at: new Date(NOW - 60_000).toISOString(), ended_at: new Date(NOW).toISOString(),
    duration_s: 57, end_reason: 'goodbye', language: 'Arabic', turns: [], details, listings: { found: [], shown: [] }, summary: 'Inbound call.', audio: { status: 'ok' }, ...over,
  };
}

/** The store and the rule over it; `call(record)` saves the call and gives it to the rule, as the upload does, and returns the lead or null. */
function withLeads(fn) {
  const db = openDb(':memory:');
  const now = () => NOW;
  const team = createTeam(db, { now });
  const inbox = createInboxStore(db, { now });
  const calls = createCalls({ db, now });
  const logs = [];
  const toLead = createCallLeads({ db, team, inbox, ownNumbers: new Set(['966500000900']), now, log: (o) => logs.push(o) });
  const call = (rec) => { calls.upsertPhone(rec); const id = toLead(calls.get(rec.call_id)); return id ? db.getLead(id) : null; };
  const count = () => db.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n;
  try { return fn({ db, team, inbox, calls, call, count, logs }); } finally { db.close(); }
}

test('an unknown caller who left details becomes a lead with what they said', () => withLeads(({ db, call }) => {
  const lead = call(record(1));
  assert.deepEqual([lead.phone_e164, lead.name, lead.channel, lead.source, lead.stage], [CALLER, 'Demo Caller', 'phone', 'phone', 'new']);
  assert.deepEqual([lead.interest, lead.district, lead.budget, lead.timeline, lead.listing_id, lead.language], ['a home to buy, villa', 'Obhur', '4 million', 'this month', 'BONA-W003', 'ar']);
  assert.equal(lead.notes, 'has two cars\nViewing times: Thursday evening');
  assert.equal(lead.first_reply_ts, null, 'nobody at Bona has talked with them yet');
  assert.equal(lead.inbox_state, null, 'a call says nothing about the WhatsApp chat');
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM fanout').get().n, 0, 'no ad platform is told');
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM lead_tasks').get().n, 0, 'no task and so no message to the team');
}));

test('a name, or what they want, is enough; nothing said is no lead', () => withLeads(({ call, count }) => {
  const only = (n, details) => call(record(n, { caller: `+96650000020${n}`, details }));
  assert.equal(only(1, { name: 'Demo Caller' }).name, 'Demo Caller');
  assert.equal(only(2, { need: 'a flat' }).interest, 'a flat');
  assert.equal(only(3, { listing_ids: ['BONA-W003'] }).listing_id, 'BONA-W003');
  assert.equal(only(4, {}), null);
  assert.equal(only(5, { notes: 'wrong number' }), null);
  assert.equal(count(), 3);
}));

test('a caller a person at Bona took is not waiting for a first reply', () => withLeads(({ call }) => {
  assert.equal(call(record(1, { staff: { user: 'u1', name: 'Demo Owner', spans: [{ from: 5, to: 40 }] } })).first_reply_ts, NOW);
}));

test('no lead: a declined recording, a call Bona placed, a missed call, a hidden number', () => withLeads(({ call, count }) => {
  assert.equal(call(record(1, { details: { ...DETAILS, recording_declined: true } })), null);
  assert.equal(call(record(2, { audio: { status: 'declined' } })), null);
  assert.equal(call(record(3, { direction: 'outbound' })), null);
  assert.equal(call(record(4, { end_reason: 'missed' })), null);
  assert.equal(call(record(5, { caller: 'hidden', details: { ...DETAILS, callback_number: '0500000399' } })), null);
  assert.equal(count(), 0);
}));

test('no lead: somebody not to be contacted, however Bona knows it, a landline in both its forms', () => withLeads(({ db, team, call, count }) => {
  team.addNever({ phone: '0500000301', note: 'made up' });
  team.addNever({ phone: '966110000001', note: 'made up' });
  const reach = db.db.prepare('INSERT INTO reach_contacts (phone_e164, status, created, updated) VALUES (?,?,?,?)');
  reach.run('966500000302', 'opted_out', NOW, NOW);
  reach.run('966500000303', 'declined', NOW, NOW);
  db.db.prepare("INSERT INTO inbox_candidates (cand_id, phone_e164, first_ts, last_ts, state, updated) VALUES ('c1','966500000304',?,?,'dismissed',?)").run(NOW, NOW, NOW);
  ['+966500000301', '0110000001', '+966500000302', '+966500000303', '+966500000304'].forEach((caller, i) => assert.equal(call(record(i + 1, { caller })), null, caller));
  assert.equal(count(), 0);
}));

test('no lead: a number of the team, past or present, or one of Bona’s own', () => withLeads(({ team, call, count }) => {
  team.ensureOwner({ phone: '966500000401', name: 'Demo Owner' });
  const gone = team.addUser({ name: 'Demo Staff', phone: '966500000402', role: 'staff' });
  team.deactivateUser(gone.user_id);
  ['+966500000401', '+966500000402', '+966500000900'].forEach((caller, i) => assert.equal(call(record(i + 1, { caller })), null, caller));
  assert.equal(count(), 0);
}));

test('a client Bona has already is left as they are, by number, by WhatsApp or by a landline’s other form', () => withLeads(({ db, call, count }) => {
  const client = (id, o) => db.insertLead({ lead_id: id, created: 1, updated: 1, stage: 'lost', name: 'As Before', ...o });
  client('LEAD-A', { phone_e164: CALLER });
  client('LEAD-B', { wa_jid: '966500000501@s.whatsapp.net' });
  client('LEAD-C', { phone_e164: '0110000001' });
  [`+${CALLER}`, '+966500000501', '+966110000001'].forEach((caller, i) => assert.equal(call(record(i + 1, { caller })), null, caller));
  assert.equal(count(), 3);
  assert.deepEqual([db.getLead('LEAD-A').updated, db.getLead('LEAD-A').interest, db.getLead('LEAD-A').stage], [1, null, 'lost']);
}));

test('a lead that cannot be saved never reaches the caller of the rule; the log has the call and no person', () => withLeads(({ db, call, logs }) => {
  db.db.exec('DROP TABLE touchpoints');
  assert.equal(call(record(1)), null);
  assert.deepEqual(logs.map((l) => [l.evt, l.callId]), [['calls.lead_failed', idOf(1)]]);
  assert.doesNotMatch(JSON.stringify(logs), /Demo|500000177/);
}));

/* ---------------- the switch, through the whole app ---------------- */

async function withApp(config, fn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-call-leads-'));
  const db = openDb(':memory:');
  const sent = [];
  const app = createApp({
    config: {
      port: 0, host: '127.0.0.1', siteUrl: 'https://bona.example', publicApi: 'https://api.example.com', dataDir, inventoryFile: WORKTREE_LISTINGS, origins: DEFAULT_ORIGINS,
      toolToken: 'a'.repeat(32), retellApiKey: 'test', retellMock: true, chatAgentId: 'agent_chat', voiceAgentId: 'agent_voice', maxBodyBytes: 16 * 1024, chatRatePerMin: 30,
      tokenRatePerMin: 6, toolRatePerMin: 600, toolAuthFailRatePerMin: 10, allowQueryToken: false, maxChatsPerDay: 300, maxCallsPerDay: 60, maxTurnsPerSession: 40,
      dashCookieDays: 30, env: {}, ids: {}, version: '1.0.0', trustedProxies: [], callsUploadSecret: SECRET, ...config,
    },
    db, inventory: createInventory({ file: WORKTREE_LISTINGS, siteUrl: 'https://bona.example' }), log: () => {}, probeRetell: async () => 'ok',
    fetchImpl: async (url) => { sent.push(String(url)); throw new Error('no network in tests'); },
    sendWhatsApp: async (t) => { sent.push(t); return { ok: true }; },
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const upload = async (rec) => {
    const body = JSON.stringify(rec);
    const ts = String(Math.floor(Date.now() / 1000));
    const res = await fetch(`http://127.0.0.1:${app.server.address().port}/v1/calls`, {
      method: 'POST', body, headers: { 'Content-Type': 'application/json', 'X-Bona-Timestamp': ts, 'X-Bona-Signature': signUpload({ secret: SECRET, timestamp: ts, method: 'POST', path: '/v1/calls', body }) },
    });
    return { status: res.status, body: await res.json() };
  };
  const leads = () => db.db.prepare('SELECT phone_e164 FROM leads').all().map((r) => r.phone_e164);
  try { await fn({ db, upload, leads, sent }); } finally {
    await app.dana.stop();
    await app.dashboard.auth.flush();
    await new Promise((resolve) => app.server.close(resolve));
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}
const old = () => new Date(Date.now() - 60_000).toISOString();

test('the switch is off unless BONA_CALL_LEADS is exactly 1', () => {
  for (const v of [undefined, '', '0', 'true', 'on', ' 1']) assert.equal(loadConfig({ env: v === undefined ? {} : { BONA_CALL_LEADS: v }, ids: {} }).callLeads, false, String(v));
  const on = loadConfig({ env: { BONA_CALL_LEADS: '1' }, ids: {} });
  assert.equal(on.callLeads, true);
  assert.equal(redacted(on).callLeads, true);
});

test('switched off, a call makes no lead', () => withApp({}, async ({ upload, leads }) => {
  assert.deepEqual(await upload(record(1, { started_at: old() })), { status: 200, body: { ok: true, audio: 'wanted' } });
  assert.deepEqual(leads(), []);
}));

test('switched on, a new call makes one lead and sends nothing; a call from before, sent again, makes none', () => withApp({ callLeads: true }, async ({ db, upload, leads, sent }) => {
  createCalls({ db }).upsertPhone(record(1, { started_at: old(), caller: '+966500000188' }));
  assert.equal((await upload(record(1, { started_at: old(), caller: '+966500000188' }))).status, 200);
  assert.deepEqual(leads(), [], 'no back-fill');
  for (let i = 0; i < 2; i += 1) assert.equal((await upload(record(2, { started_at: old() }))).status, 200);
  assert.deepEqual(leads(), [CALLER]);
  assert.equal((await upload(record(3, { started_at: old(), caller: `+${siteNumbers()[0]}` }))).status, 200);
  assert.deepEqual(leads(), [CALLER], 'Bona’s own number is nobody’s');
  assert.deepEqual(sent, [], 'no message and no call to anybody');
}));
