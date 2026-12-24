/**
 * Bona Reach PR 2: the send path. A day's list is released 2 h after WhatsApp took its owner note; from 10:30 to
 * 19:30 Riyadh, Saturday to Thursday, one opener goes per tick, at least 25 min (+0-15 min) after the last one, ten a
 * day at most, each through the one sender (lib/wa-send.mjs) and only when reach vouches for that exact row. A send
 * that is not accepted, an own number or link that is not right, the assistant off, a stop, or two declines in a day
 * pause it all (reach_enabled '0' by the system, one owner alert). The store, the team, the inbox store and the sender
 * are real; Evolution is a fake fetch; TK and the model are fakes. Nothing reaches anyone.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../lib/db.mjs';
import { importJsonl } from '../lib/import-legacy.mjs';
import { createTeam } from '../lib/team.mjs';
import { createInboxStore } from '../lib/inbox/store.mjs';
import { createIngest } from '../lib/inbox/ingest.mjs';
import { createSender } from '../lib/wa-send.mjs';
import { createOwnerNotes } from '../lib/owner-notes.mjs';
import { createOwnerTest } from '../lib/owner-test.mjs';
import { ensureHandoff } from '../lib/lead-tasks.mjs';
import {
  createReach, SEND_START_MINUTE, SEND_END_MINUTE, GAP_MS, JITTER_MS, RELEASE_AFTER_MS, DECLINES_TO_PAUSE, reachReport, testSource, testNeeds,
} from '../lib/reach/index.mjs';
import { openerFor } from '../lib/reach/messages.mjs';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** Riyadh = UTC+3. Fri 11, Sat 12, Sun 13 Dec 2026. */
const riyadh = (d, h, m = 0) => Date.UTC(2026, 11, d, h - 3, m);
const SAT = '2026-12-12';
const OWNER = '966500000009';
const SELF = '966500000008';
const phone = (i) => `9665000001${String(i).padStart(2, '0')}`;
const jid = (i) => `${phone(i)}@s.whatsapp.net`;
const ENV = { EVOLUTION_API_URL: 'http://evo.test/', EVOLUTION_API_KEY: 'k', BONA_WA_INSTANCE: 'bona-test' };

const SA = { en: 'Saudi Arabia', ar: 'المملكة العربية السعودية' };
const JED = { en: 'Jeddah', ar: 'جدة' };
const LISTINGS = [
  { id: 'BONA-T01', status: 'available', category: 'buy', type: 'villa', kind: 'house', location: { district: { en: 'Al Shati', ar: 'الشاطئ' }, city: JED, country: SA },
    price: { amount: 3_000_000, currency: 'SAR', onRequest: false }, specs: { beds: 4 } },
];
const buyer = (o = {}) => ({ intent: 'buy', kinds: ['house'], districts: ['Al Shati'], city: null, budgetMin: null, budgetMax: 3_500_000, bedsMin: 4, summary_en: 's', summary_ar: 's', ...o });
function cand(i, o = {}) {
  return { phone: phone(i), tkId: `tk-${i}`, firstName: 'Ahmed', language: 'en', leadCreatedTs: riyadh(12, 9) - 300 * DAY, lastInboundTs: riyadh(12, 9) - (60 + i) * DAY, ...o };
}

/**
 * The reach module with the real sender behind it. `reply(n)` answers Evolution's n-th call. `own` is what the own-number
 * check says ('ok' | 'wait' | 'bad'), `brain` whether the brain is configured; both can change mid-test.
 */
function harness(o = {}) {
  let clock = o.at ?? riyadh(12, 10, 30);
  const now = () => clock;
  const store = o.store ?? openDb(':memory:');
  const team = createTeam(store, { now });
  if (!o.store) {
    team.setSetting('reach_enabled', '1');
    team.setSetting('dana_enabled', '1');
    team.setSetting('sending_enabled', '1');
  }
  const inbox = createInboxStore(store, { now });
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), body });
    const r = (o.reply ?? (() => ({ status: 201, body: { key: { id: `KEY-${calls.length}` } } })))(calls.length, String(url));
    if (r.throws) throw r.throws;
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => JSON.stringify(r.body ?? {}) };
  };
  let reach = null;
  const sender = createSender({ env: ENV, team, inbox, db: store, fetchImpl, now, firstContact: (row, post) => reach?.vouch(row, post) === true });
  // poll: when the WhatsApp poller's last good poll started ('fresh' = a second ago, a number, or null = never).
  // slow: how much longer than asked a "typing…" wait takes (a busy event loop); typing: run during that wait.
  const state = { own: 'ok', brain: true, poll: 'fresh', slow: 0, typing: null, ...o.state };
  const alerts = [];
  const logs = [];
  const sleeps = [];
  const notes = o.notes ?? {
    reachList: () => ({ queued: true, noteId: null }),
    alert: (code, meta) => { alerts.push([code, meta]); return { queued: true }; },
  };
  const cands = o.cands ?? [cand(1), cand(2), cand(3)];
  reach = createReach({
    db: store, settings: team, inventory: { all: () => LISTINGS },
    tkSource: { configured: () => true, candidates: async () => cands.map((c) => ({ ...c })) },
    need: { needsFor: async (list) => new Map(list.map((c) => [c.phone, buyer()])) },
    evolution: { checkNumbers: async (ns) => ns.map((d) => ({ digits: d, exists: true, lid: null })) },
    notes: () => notes, clock: now, log: (e) => logs.push(e),
    config: { ownerDigits: OWNER, selfDigits: SELF, testPhones: o.testPhones ?? null },
    sender, inbox, health: { ownNumber: () => state.own }, brain: { get configured() { return state.brain; } },
    poll: { lastOk: () => (state.poll === 'fresh' ? clock - 1000 : state.poll) },
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms + state.slow;
      const fn = state.typing;
      state.typing = null;
      if (fn) await fn(api);
    },
  });
  const rows = () => store.db.prepare('SELECT * FROM reach_contacts ORDER BY plan_day, item_no, phone_e164').all().map((r) => ({ ...r }));
  const row = (i) => ({ ...store.db.prepare('SELECT * FROM reach_contacts WHERE phone_e164 = ?').get(phone(i)) });
  const days = () => store.db.prepare('SELECT * FROM reach_days ORDER BY day').all().map((r) => ({ ...r }));
  const outbox = () => store.db.prepare('SELECT * FROM wa_outbox ORDER BY created, rowid').all().map((r) => ({ ...r }));
  const sends = () => calls.filter((c) => c.url.includes('/message/sendText/'));
  const api = {
    store, team, inbox, sender, reach, calls, sends, alerts, logs, sleeps, state, rows, row, days, outbox, now,
    at: (t) => { clock = t; }, tick: () => reach.tick(),
  };
  return api;
}

/** A released list for `day`: people 1..n planned, the day released at `release`. */
function seedReleased(h, { day = SAT, n = 3, release = riyadh(12, 10, 0), dry = 0, status = 'released', from = 1, lang = 'en' } = {}) {
  const t = release - 2 * HOUR;
  h.store.db.prepare(`INSERT INTO reach_days (day, status, note_id, noted_ts, release_ts, dry, created, updated) VALUES (?, ?, 'NOTE-1', ?, ?, ?, ?, ?)
                      ON CONFLICT(day) DO UPDATE SET status = excluded.status, release_ts = excluded.release_ts, dry = excluded.dry`)
    .run(day, status, t, status === 'released' ? release : null, dry, t, t);
  const put = h.store.db.prepare(`INSERT INTO reach_contacts (phone_e164, tk_id, lead_id, intent, language, first_name, need, best_listing, score,
      last_inbound_ts, tk_created_ts, plan_day, item_no, due_ts, status, send_id, variant, lid, created, updated)
      VALUES (?, ?, NULL, 'buy', ?, 'Ahmed', ?, 'BONA-T01', 95, ?, ?, ?, ?, NULL, 'planned', NULL, NULL, NULL, ?, ?)`);
  for (let i = from; i < from + n; i += 1) put.run(phone(i), `tk-${i}`, lang, JSON.stringify(buyer()), t - 70 * DAY, t - 300 * DAY, day, i - from + 1, t, t);
}

const LOG_NEEDLES = [/9665000001/, /Ahmed/, /assistant\. You were/];
const assertCleanLogs = (h) => { const s = JSON.stringify(h.logs); for (const re of LOG_NEEDLES) assert.doesNotMatch(s, re); };

test('the send window and pacing constants are the owner\'s', () => {
  assert.equal(SEND_START_MINUTE, 10 * 60 + 30);
  assert.equal(SEND_END_MINUTE, 19 * 60 + 30);
  assert.equal(GAP_MS, 25 * MIN);
  assert.equal(JITTER_MS, 15 * MIN);
  assert.equal(RELEASE_AFTER_MS, 2 * HOUR);
  assert.equal(DECLINES_TO_PAUSE, 2);
});

test('release: a real list becomes released 2 h after its note went (release_ts set); never before, never a dry, vetoed or cancelled day', async () => {
  const h = harness({ at: riyadh(12, 9, 0) });
  // The note went at 08:40 (the day is noted).
  h.store.db.prepare(`INSERT INTO reach_days (day, status, note_id, noted_ts, release_ts, dry, created, updated) VALUES (?, 'noted', 'N', ?, NULL, 0, ?, ?)`)
    .run(SAT, riyadh(12, 8, 40), riyadh(12, 8, 30), riyadh(12, 8, 40));
  await h.tick();
  assert.equal(h.days()[0].status, 'noted');
  h.at(riyadh(12, 10, 39));
  await h.tick();
  assert.equal(h.days()[0].status, 'noted', 'one minute early');
  h.at(riyadh(12, 10, 40));
  await h.tick();
  assert.deepEqual([h.days()[0].status, h.days()[0].release_ts], ['released', riyadh(12, 8, 40) + RELEASE_AFTER_MS]);
  // 18:00: past the planning hours, so no real list replaces a dry one meanwhile.
  for (const [status, dry] of [['noted', 1], ['vetoed', 0], ['cancelled', 1], ['planned', 0]]) {
    const g = harness({ at: riyadh(12, 18) });
    g.store.db.prepare(`INSERT INTO reach_days (day, status, note_id, noted_ts, release_ts, dry, created, updated) VALUES (?, ?, 'N', ?, NULL, ?, ?, ?)`)
      .run(SAT, status, riyadh(12, 8, 40), dry, riyadh(12, 8, 30), riyadh(12, 8, 40));
    await g.tick();
    assert.equal(g.days()[0].status, status, `${status} dry=${dry}`);
    assert.equal(g.days()[0].release_ts, null);
  }
});

test('one opener per tick: the lead, the outbox row (dana, origin reach, no covers_ts), the reach row sent, typing first, the text the owner approved', async () => {
  const h = harness();
  seedReleased(h);
  await h.tick();
  assert.equal(h.sends().length, 1, 'one send per tick');
  const r = h.row(1);
  assert.equal(r.status, 'sent');
  assert.match(r.send_id, /^SND-/);
  assert.equal(r.variant, 0);
  assert.equal(r.due_ts, riyadh(12, 10, 30) + h.sleeps[0], 'when it went: after "typing…"');
  const lead = h.store.getLead(r.lead_id);
  assert.deepEqual(
    [lead.phone_e164, lead.wa_jid, lead.match_method, lead.inbox_state, lead.inbox_via, lead.source, lead.language, lead.name, lead.budget],
    [phone(1), jid(1), 'reach', 'in', 'reach', 'reengagement', 'en', null, null],
  );
  assert.equal(lead.interest, 'Buy: house');
  assert.equal(lead.district, 'الشاطئ', 'the canonical name of a known district only');
  assert.equal(lead.dana_introduced, 1, 'the opener said who she is: no disclosure prefix on her first answer');
  const [ob] = h.outbox();
  assert.deepEqual([ob.send_id, ob.lead_id, ob.jid, ob.sender_kind, ob.origin, ob.covers_ts, ob.status, ob.key_id], [r.send_id, r.lead_id, jid(1), 'dana', 'reach', null, 'accepted', 'KEY-2']);
  const text = openerFor({ language: 'en', intent: 'buy', variant: 0, firstName: 'Ahmed' });
  assert.equal(ob.text, text);
  // Typing first (sendPresence, not awaited), then the wait, then the text.
  assert.match(h.calls[0].url, /\/chat\/sendPresence\//);
  assert.equal(h.sleeps.length, 1);
  assert.ok(h.sleeps[0] >= 3000 && h.sleeps[0] <= 9000);
  assert.deepEqual(h.sends()[0].body, { number: phone(1), text });
  const msgs = h.inbox.messagesFor(r.lead_id);
  assert.deepEqual(msgs.map((m) => [m.direction, m.sender_kind, m.key_id, m.text]), [['out', 'dana', 'KEY-2', text]]);
  assert.deepEqual(h.alerts, []);
  assertCleanLogs(h);
});

test('the gap: 25 min plus a 0-15 min jitter from the last send, read from the store, so a restart keeps it; the next item goes next', async () => {
  const h = harness();
  seedReleased(h);
  await h.tick();
  const first = h.row(1);
  h.at(riyadh(12, 10, 54));
  await h.tick();
  assert.equal(h.sends().length, 1, '24 min later: nothing');
  // A restart: a new module on the same store.
  // (+10 s: the gap runs from the dispatch, after up to 9 s of "typing…".)
  const g = harness({ store: h.store, at: riyadh(12, 10, 30) + GAP_MS + JITTER_MS + 10_000 });
  await g.tick();
  assert.equal(g.sends().length, 1, 'the new process waited out the gap from the store, then sent');
  assert.equal(g.row(2).status, 'sent');
  assert.equal(g.row(2).variant, 1, 'the next form');
  assert.ok(g.row(2).due_ts - first.due_ts >= GAP_MS);
  // The exact due time: between 25 and 40 min after, the same in every process.
  const due = [];
  for (let m = 25; m <= 41; m += 1) {
    const k = harness({ at: riyadh(12, 10, 30) });
    seedReleased(k);
    await k.tick();
    k.at(riyadh(12, 10, 30) + m * MIN);
    await k.tick();
    due.push(k.sends().length);
  }
  assert.equal(due[0] <= due.at(-1) && due.at(-1) === 2, true, 'by 40 min after the dispatch the second has gone');
});

test('no send on a Friday, before 10:30, from 19:30, before the release, on a dry or vetoed day, or with the switch off', async () => {
  const cases = [
    ['Friday', riyadh(11, 12), { day: '2026-12-11' }],
    ['10:29', riyadh(12, 10, 29), {}],
    ['19:30', riyadh(12, 19, 30), {}],
    ['not released yet', riyadh(12, 12), { status: 'noted', release: riyadh(12, 13) }],
    ['released later', riyadh(12, 11), { release: riyadh(12, 11, 30) }],
    ['dry', riyadh(12, 12), { dry: 1 }],
    ['vetoed', riyadh(12, 12), { status: 'vetoed' }],
  ];
  for (const [why, at, seed] of cases) {
    const h = harness({ at });
    seedReleased(h, seed);
    await h.tick();
    assert.equal(h.sends().length, 0, why);
    assert.equal(h.outbox().length, 0, why);
  }
  const off = harness({ at: riyadh(12, 12) });
  seedReleased(off);
  off.team.setSetting('reach_enabled', '0');
  await off.tick();
  assert.equal(off.sends().length, 0, 'switch off');
  assert.deepEqual(off.alerts, [], 'off is not a failure');
});

test('ten a day at most, counted from the store (any outcome)', async () => {
  const h = harness({ at: riyadh(12, 18) });
  seedReleased(h, { n: 11 });
  // Ten already went today (sent, failed, unsure, declined: each counts).
  h.store.db.prepare(`UPDATE reach_contacts SET status = CASE WHEN item_no % 3 = 0 THEN 'failed' WHEN item_no % 3 = 1 THEN 'sent' ELSE 'uncertain' END,
                      send_id = 'SND-seed-' || item_no, due_ts = ? WHERE item_no <= 10`).run(riyadh(12, 11));
  await h.tick();
  assert.equal(h.sends().length, 0);
  assert.equal(h.row(11).status, 'planned');
});

test('kill switch: Evolution refusing the opener fails it (never sent again) and pauses reach with one owner alert; nothing more goes', async () => {
  for (const [reply, status, why] of [
    [{ status: 400 }, 'failed', 'not_accepted'], [{ status: 500 }, 'uncertain', 'uncertain'], [{ throws: Object.assign(new Error('x'), { name: 'AbortError' }) }, 'uncertain', 'uncertain'],
  ]) {
    const h = harness({ reply: (n, url) => (url.includes('sendText') ? reply : { status: 201, body: {} }) });
    seedReleased(h);
    await h.tick();
    assert.equal(h.row(1).status, status, why);
    assert.equal(h.team.getSetting('reach_enabled'), '0');
    assert.equal(h.store.db.prepare("SELECT updated_by FROM settings WHERE key = 'reach_enabled'").get().updated_by, 'system');
    assert.deepEqual(h.alerts, [['reach_paused', { why }]]);
    h.at(riyadh(12, 12));
    await h.tick();
    assert.equal(h.sends().length, 1, `${why}: nothing more`);
    assert.equal(h.store.getLead(h.row(1).lead_id).dana_introduced, status === 'uncertain' ? 1 : 0);
  }
});

test('kill switch at send time: own number wrong or link down, the assistant off, its breaker open, no brain, Sending off; an unproven number only waits', async () => {
  const cases = [
    ['own_number', (h) => { h.state.own = 'bad'; }],
    ['assistant_off', (h) => { h.team.setSetting('dana_enabled', '0'); }],
    ['breaker', (h) => { h.team.setSetting('dana_enabled', '0', { by: 'system' }); }],
    ['brain', (h) => { h.state.brain = false; }],
    ['sending_off', (h) => { h.team.setSetting('sending_enabled', '0'); }],
  ];
  for (const [why, set] of cases) {
    const h = harness();
    seedReleased(h);
    set(h);
    await h.tick();
    assert.equal(h.calls.length, 0, why);
    assert.equal(h.outbox().length, 0, `${why}: nothing written`);
    assert.equal(h.row(1).status, 'planned', `${why}: the person is untouched`);
    assert.equal(h.team.getSetting('reach_enabled'), '0', why);
    assert.deepEqual(h.alerts, [['reach_paused', { why }]]);
    await h.tick();
    assert.equal(h.alerts.length, 1, `${why}: one alert, the switch is already off`);
  }
  const w = harness();
  seedReleased(w);
  w.state.own = 'wait';
  await w.tick();
  assert.deepEqual([w.calls.length, w.team.getSetting('reach_enabled'), w.alerts.length], [0, '1', 0], 'not proven yet (a restart): it waits');
  w.state.own = 'ok';
  await w.tick();
  assert.equal(w.sends().length, 1);
});

test('at send time a person Bona knows by now, or on the never list, is left (expired) and the next one goes in the same tick', async () => {
  const h = harness();
  seedReleased(h);
  h.store.insertLead({ lead_id: 'LEAD-known', created: 1, updated: 1, phone_e164: phone(1), channel: 'whatsapp', stage: 'new' });
  h.team.addNever({ phone: phone(2) });
  await h.tick();
  assert.deepEqual([h.row(1).status, h.row(2).status, h.row(3).status], ['expired', 'expired', 'sent']);
  assert.equal(h.sends().length, 1);
  assert.equal(h.sends()[0].body.number, phone(3));
  assert.equal(h.row(3).variant, 2, 'its own item number decides the form');
});

test('a row at sending or later is never sent again, and the sender refuses a reach row nobody vouched for', async () => {
  const h = harness();
  seedReleased(h, { n: 1 });
  await h.tick();
  const id = h.row(1).send_id;
  h.at(riyadh(12, 15));
  await h.tick();
  assert.equal(h.sends().length, 1);
  // The same row handed to the sender again: decided once, never twice.
  assert.equal((await h.sender.sendTo({ jid: jid(1), text: 'x', kind: 'dana', sendId: id, leadId: h.row(1).lead_id })).error, 'duplicate');
  // A reach row written by anyone else: reach does not vouch for it.
  h.inbox.insertOutbox({ send_id: 'SND-forged-000000001', lead_id: h.row(1).lead_id, jid: jid(1), text: 'x', sender_kind: 'dana', origin: 'reach' });
  assert.equal((await h.sender.sendTo({ jid: jid(1), text: 'x', kind: 'dana', sendId: 'SND-forged-000000001', leadId: h.row(1).lead_id })).error, 'not_vouched');
  assert.equal(h.sends().length, 1);
});

test('vouch: only the exact row reach is sending now, for a released real day, with the switch on, the number checked and no message yet', () => {
  const h = harness();
  seedReleased(h, { n: 1 });
  const lead = 'LEAD-v';
  h.store.insertLead({ lead_id: lead, created: 1, updated: 1, phone_e164: phone(1), wa_jid: jid(1), channel: 'whatsapp', stage: 'new', inbox_state: 'in', inbox_via: 'reach' });
  h.store.db.prepare("UPDATE reach_contacts SET status = 'sending', send_id = 'SND-v-0000000000001', lead_id = ? WHERE phone_e164 = ?").run(lead, phone(1));
  const row = { send_id: 'SND-v-0000000000001', lead_id: lead, jid: jid(1), text: 'Hello', sender_kind: 'dana', origin: 'reach', status: 'pending' };
  const vouch = (r) => h.reach.vouch(r, { jid: jid(1), text: 'Hello' });
  assert.equal(vouch(row), true);
  const no = [
    ['another send id', { ...row, send_id: 'SND-v-0000000000002' }],
    ['another lead', { ...row, lead_id: 'LEAD-x' }],
    ['another jid', { ...row, jid: jid(2) }],
    ['no origin', { ...row, origin: null }],
    ['not a Dana row', { ...row, sender_kind: 'staff' }],
    ['nothing', null],
  ];
  for (const [why, r] of no) assert.equal(vouch(r), false, why);
  const flip = [
    ['switch off', () => h.team.setSetting('reach_enabled', '0'), () => h.team.setSetting('reach_enabled', '1')],
    ['number not checked', () => { h.state.own = 'wait'; }, () => { h.state.own = 'ok'; }],
    ['day vetoed', () => h.store.db.prepare("UPDATE reach_days SET status = 'vetoed'").run(), () => h.store.db.prepare("UPDATE reach_days SET status = 'released'").run()],
    ['row sent already', () => h.store.db.prepare("UPDATE reach_contacts SET status = 'sent'").run(), () => h.store.db.prepare("UPDATE reach_contacts SET status = 'sending'").run()],
    ['another day', () => h.at(riyadh(13, 11)), () => h.at(riyadh(12, 10, 30))],
    ['the lead has a message', () => h.inbox.upsertMessage({ key_id: 'IN-1', lead_id: lead, jid: jid(1), direction: 'in', sender_kind: 'client', text: 'hi', ts: 1 }),
      () => h.store.db.prepare('DELETE FROM wa_messages').run()],
  ];
  for (const [why, on, back] of flip) {
    on();
    assert.equal(vouch(row), false, why);
    back();
    assert.equal(vouch(row), true, `${why}: back`);
  }
  // A store that throws is a no.
  const broken = { ...row, get send_id() { throw new Error('boom'); } };
  assert.equal(vouch(broken), false);
});

test('test-numbers mode: only a listed phone is ever written to (hard guard at send time and in vouch); the owner only with his test on', async () => {
  const h = harness({ testPhones: [phone(2), OWNER] });
  seedReleased(h);
  // The owner's number on the list too (a test row), while his test switch is off.
  h.store.db.prepare(`INSERT INTO reach_contacts (phone_e164, intent, language, first_name, need, plan_day, item_no, status, created, updated)
                      VALUES (?, 'buy', 'ar', NULL, '{}', ?, 4, 'planned', 1, 1)`).run(OWNER, SAT);
  await h.tick();
  assert.equal(h.row(1).status, 'expired', 'not a test phone: never written to');
  assert.equal(h.row(2).status, 'sent');
  assert.deepEqual(h.sends().map((c) => c.body.number), [phone(2)]);
  h.at(riyadh(12, 12));
  await h.tick();
  assert.equal(h.row(3).status, 'expired');
  const owner = { ...h.store.db.prepare('SELECT * FROM reach_contacts WHERE phone_e164 = ?').get(OWNER) };
  assert.equal(owner.status, 'expired', 'the owner while his test is off');
  assert.equal(h.sends().length, 1);
});

test('test-numbers mode fails closed: a list where no phone reads as one writes to nobody (never the real list)', async () => {
  const h = harness({ testPhones: ['not a phone', '12'] });
  seedReleased(h);
  await h.tick();
  assert.equal(h.sends().length, 0);
  assert.equal(h.row(1).status, 'expired');
  assert.match(h.reach.statusText(), /TEST NUMBERS ONLY \(0\)/);
});

test('test-numbers mode: the source is the test phones with a buyer need that a real available listing meets', async () => {
  const listings = [{ ...LISTINGS[0] }, { ...LISTINGS[0], id: 'BONA-T09', status: 'sold' }];
  const src = testSource({ phones: [phone(5), phone(6)], now: () => riyadh(12, 9) });
  const rows = await src.candidates();
  assert.deepEqual(rows.map((r) => r.phone), [phone(5), phone(6)]);
  assert.ok(rows.every((r) => r.firstName === null && r.language === 'ar' && r.lastInboundTs < riyadh(12, 9) - 60 * DAY));
  const needs = await testNeeds({ inventory: { all: () => listings } }).needsFor(rows);
  const { scoreCandidate, isEligible } = await import('../lib/reach/match.mjs');
  for (const r of rows) {
    const n = needs.get(r.phone);
    assert.equal(n.intent, 'buy');
    const s = scoreCandidate(n, listings);
    assert.equal(isEligible(n, s), true);
    assert.equal(s.listingId, 'BONA-T01');
  }
  assert.equal((await testNeeds({ inventory: { all: () => [] } }).needsFor(rows)).get(phone(5)), null, 'no stock: no need, no list');
});

test('reconcile: a send cut off by a restart is unsure and pauses; a late WhatsApp copy makes it sent', async () => {
  const h = harness();
  seedReleased(h, { n: 1 });
  // What a crash between the row and the answer leaves: the reach row sending, its outbox row pending.
  h.store.insertLead({ lead_id: 'LEAD-r', created: 1, updated: 1, phone_e164: phone(1), wa_jid: jid(1), channel: 'whatsapp', stage: 'new', inbox_state: 'in', inbox_via: 'reach' });
  h.inbox.insertOutbox({ send_id: 'SND-r-0000000000001', lead_id: 'LEAD-r', jid: jid(1), text: 'x', sender_kind: 'dana', origin: 'reach' });
  h.store.db.prepare("UPDATE reach_contacts SET status = 'sending', send_id = 'SND-r-0000000000001', lead_id = 'LEAD-r', due_ts = ? WHERE phone_e164 = ?").run(riyadh(12, 10, 20), phone(1));
  // The start-up turns a pending row unsure (wa-send recoverInterrupted).
  h.sender.recoverInterrupted();
  await h.tick();
  assert.equal(h.row(1).status, 'uncertain');
  assert.deepEqual(h.alerts, [['reach_paused', { why: 'uncertain' }]]);
  // The poller later matched WhatsApp's copy: it went.
  h.inbox.updateOutbox('SND-r-0000000000001', { status: 'accepted', key_id: 'K-late' });
  await h.tick();
  assert.equal(h.row(1).status, 'sent');
  assert.equal(h.alerts.length, 1);
});

test('declined: a reach chat the assistant stopped on a polite no (request_human declined) is declined; two in a day pause reach; stop words are opted_out and pause at once', async () => {
  const h = harness();
  seedReleased(h, { n: 3 });
  // 41 min apart: the gap (25 min + up to 15 min of jitter) runs from the dispatch, a few seconds after the tick.
  for (const [i, at] of [[1, riyadh(12, 10, 30)], [2, riyadh(12, 11, 11)], [3, riyadh(12, 11, 52)]]) {
    h.at(at);
    await h.tick();
    assert.equal(h.row(i).status, 'sent');
  }
  const stopChat = (i, text) => {
    const leadId = h.row(i).lead_id;
    h.inbox.upsertMessage({ key_id: `IN-${i}`, lead_id: leadId, jid: jid(i), direction: 'in', sender_kind: 'client', text, ts: h.now() });
    ensureHandoff(h.store, { leadId, source: 'dana', reason: 'declined', now: h.now() });
    h.store.updateLead(leadId, { dana_off: 1 });
  };
  stopChat(1, 'No thanks, not interested');
  h.at(riyadh(12, 12));
  await h.tick();
  assert.equal(h.row(1).status, 'declined');
  assert.equal(h.team.getSetting('reach_enabled'), '1', 'one decline is a client saying no');
  // A person turning the assistant off in a chat that went well is not a decline.
  h.store.updateLead(h.row(3).lead_id, { dana_off: 1 });
  stopChat(2, 'not for me, thanks');
  await h.tick();
  assert.deepEqual([h.row(2).status, h.row(3).status], ['declined', 'sent']);
  assert.equal(h.team.getSetting('reach_enabled'), '0');
  assert.deepEqual(h.alerts, [['reach_paused', { why: 'declined' }]]);

  const g = harness();
  seedReleased(g, { n: 1 });
  await g.tick();
  const leadId = g.row(1).lead_id;
  g.inbox.upsertMessage({ key_id: 'IN-s', lead_id: leadId, jid: jid(1), direction: 'in', sender_kind: 'client', text: 'stop', ts: g.now() });
  ensureHandoff(g.store, { leadId, source: 'dana', reason: 'stop', now: g.now() });
  g.store.updateLead(leadId, { dana_off: 1 });
  await g.tick();
  assert.equal(g.row(1).status, 'opted_out');
  assert.deepEqual(g.alerts, [['reach_paused', { why: 'opted_out' }]]);
});

test('#dana reach stop on a released day: vetoed, the rest not written to today; status shows today\'s sends and the totals', async () => {
  const h = harness();
  seedReleased(h, { n: 3 });
  await h.tick();
  assert.match(h.reach.stop(), /today is stopped; nothing will be planned or sent today \(2 taken off today's list\)/);
  assert.deepEqual([h.days()[0].status, h.row(2).status, h.row(3).status], ['vetoed', 'expired', 'expired']);
  h.at(riyadh(12, 12));
  await h.tick();
  assert.equal(h.sends().length, 1);
  const s = h.reach.statusText();
  assert.match(s, /Today: vetoed/);
  assert.match(s, /Sent today: 1 of 10 \(0 unsure, 0 failed\)/);
  assert.match(s, /All time: written to 1, replied 0, declined 0/);
  assert.doesNotMatch(s, /PR 2/);
});

test('a purged lead keeps its reach row (one message ever), without the name or the need', async () => {
  const h = harness();
  seedReleased(h, { n: 1 });
  await h.tick();
  const leadId = h.row(1).lead_id;
  h.reach.onPurge(leadId);
  const r = h.row(1);
  assert.deepEqual([r.status, r.phone_e164, r.first_name, r.need], ['sent', phone(1), null, null]);
});

test('the pause alert, through the notes ledger: why it stopped and how to resume', async () => {
  const db = openDb(':memory:');
  const t = riyadh(12, 11);
  const team = createTeam(db, { now: () => t });
  team.setSetting('owner_notes', '1');
  const sent = [];
  const notes = createOwnerNotes({ ledger: true, db, team, now: () => t, setTimer: null, sendNote: async (text) => { sent.push(text); return { ok: true }; } });
  for (const why of ['not_accepted', 'declined', 'own_number', 'nonsense']) assert.equal(notes.alert('reach_paused', { why }).queued, true, why);
  await notes.tick();
  assert.equal(sent.length >= 1, true);
  const all = sent.join('\n');
  assert.match(all, /Bona Reach is paused: WhatsApp did not accept an opener\./);
  assert.match(all, /#dana reach on/);
  assert.doesNotMatch(all, /nonsense/);
});

test('reachReport: sent, replied, interested, declined and handed over for a span of days', async () => {
  const h = harness();
  seedReleased(h, { n: 3 });
  for (const at of [riyadh(12, 10, 30), riyadh(12, 11, 11), riyadh(12, 11, 52)]) { h.at(at); await h.tick(); }
  const reply = (i, text) => h.inbox.upsertMessage({ key_id: `IN-${i}`, lead_id: h.row(i).lead_id, jid: jid(i), direction: 'in', sender_kind: 'client', text, ts: h.now() });
  reply(1, 'yes please');
  ensureHandoff(h.store, { leadId: h.row(1).lead_id, source: 'dana', reason: 'request_human', now: h.now() });
  reply(2, 'no');
  ensureHandoff(h.store, { leadId: h.row(2).lead_id, source: 'dana', reason: 'stop', now: h.now() });
  h.store.updateLead(h.row(2).lead_id, { dana_off: 1 });
  h.at(riyadh(12, 12));
  await h.tick();
  assert.deepEqual(reachReport(h.store, { fromDay: SAT, toDay: SAT }), { sent: 3, replied: 2, interested: 1, declined: 1, handedOver: 1 });
  assert.deepEqual(reachReport(h.store, { fromDay: '2026-12-13', toDay: '2026-12-13' }), { sent: 0, replied: 0, interested: 0, declined: 0, handedOver: 0 });
});

test('end to end: plan, note accepted, released 2 h later, 10:30 send, the reply wakes the assistant, stop, declined, never planned again', async () => {
  let clock = riyadh(12, 8, 30);
  const now = () => clock;
  const db = openDb(':memory:');
  const team = createTeam(db, { now });
  for (const k of ['reach_enabled', 'dana_enabled', 'sending_enabled', 'owner_notes']) team.setSetting(k, '1');
  const inbox = createInboxStore(db, { now });
  const evo = [];
  const fetchImpl = async (url, init) => { evo.push({ url: String(url), body: JSON.parse(init.body) }); return { ok: true, status: 201, text: async () => JSON.stringify({ key: { id: `K-${evo.length}` } }) }; };
  let reach = null;
  const sender = createSender({ env: ENV, team, inbox, db, fetchImpl, now, firstContact: (row, post) => reach?.vouch(row, post) === true });
  const noteTexts = [];
  const notes = createOwnerNotes({ ledger: true, db, team, now, setTimer: null, sendNote: async (text) => { noteTexts.push(text); return { ok: true, sendId: `N-${noteTexts.length}` }; } });
  const cands = [cand(1)];
  reach = createReach({
    db, settings: team, inventory: { all: () => LISTINGS },
    tkSource: { configured: () => true, candidates: async () => cands.map((c) => ({ ...c })) },
    need: { needsFor: async (list) => new Map(list.map((c) => [c.phone, buyer()])) },
    evolution: { checkNumbers: async (ns) => ns.map((d) => ({ digits: d, exists: true, lid: null })) },
    notes: () => notes, clock: now, config: { ownerDigits: OWNER, selfDigits: SELF },
    sender, inbox, health: { ownNumber: () => 'ok' }, brain: { configured: true }, sleep: async () => {},
    poll: { lastOk: () => clock - 1000 },
  });
  // 08:30 the plan; its note goes at 08:31.
  await reach.tick();
  clock = riyadh(12, 8, 31);
  await notes.tick();
  assert.equal(noteTexts.length, 1);
  await reach.tick();
  const day = () => ({ ...db.db.prepare('SELECT * FROM reach_days WHERE day = ?').get(SAT) });
  assert.equal(day().status, 'noted');
  // 10:30: not yet (released at 10:31); 10:31 released, and the first send at max(10:30, release) plus the day's jitter.
  clock = riyadh(12, 10, 30);
  await reach.tick();
  assert.equal(day().status, 'noted');
  clock = riyadh(12, 10, 46);
  await reach.tick();
  assert.equal(day().status, 'released');
  const row = () => ({ ...db.db.prepare('SELECT * FROM reach_contacts WHERE phone_e164 = ?').get(phone(1)) });
  assert.equal(row().status, 'sent');
  const leadId = row().lead_id;
  // The reply: stored by ingest (the poller's path) and, in auto mode, the assistant's to answer.
  const ownerTest = createOwnerTest({ cfg: { env: {} }, team, wa: { ownNumberFrom: 'instance' }, link: { identityOk: () => true, linkOk: () => true }, db, now });
  assert.equal(ownerTest.autoMode(db.getLead(leadId)), true, 'a reach chat is in auto mode on Bona\'s own number');
  const { ingest } = createIngest({ db, inbox, ownerTest, now });
  clock = riyadh(12, 11);
  const out = ingest(db.getLead(leadId), { id: 'IN-yes', jid: jid(1), jidAlt: null, fromMe: false, ts: clock, text: 'Who is this?', pushName: null, contextInfo: null, messageType: 'conversation', media: null, noise: false });
  assert.deepEqual(out, { stored: true, inserted: true, senderKind: 'client' });
  // The assistant hands over with kind declined (the prompt's kind for "not interested now").
  ensureHandoff(db, { leadId, source: 'dana', reason: 'declined', now: clock });
  db.updateLead(leadId, { dana_off: 1 });
  await reach.tick();
  assert.equal(row().status, 'declined');
  // Sunday: the same person is in TK's list again, and is never planned again.
  clock = riyadh(13, 9);
  await reach.tick();
  assert.equal(row().status, 'declined');
  assert.equal(row().plan_day, SAT);
  assert.equal(day().status, 'done');
  assert.equal(evo.filter((e) => e.url.includes('sendText')).length, 1, 'one message to the person, ever');
});

/* ---------------- PR 134 round 1 (Codex P0/P1, Claude P3) ---------------- */

const fillOutbox = (h, n, at) => {
  const put = h.store.db.prepare(`INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, created, updated)
                                  VALUES (?, NULL, '966500009999@s.whatsapp.net', 'x', 'U1', 'staff', 'accepted', ?, ?)`);
  for (let i = 0; i < n; i += 1) put.run(`SND-fill-${String(i).padStart(4, '0')}`, at, at);
};
const nothingWritten = (h, why) => {
  assert.equal(h.sends().length, 0, `${why}: no text`);
  assert.equal(h.outbox().filter((o) => o.origin === 'reach').length, 0, `${why}: no outbox row`);
  assert.equal(h.store.db.prepare("SELECT COUNT(*) AS n FROM leads WHERE match_method = 'reach'").get().n, 0, `${why}: no lead`);
};

test('r1 final gate: typing first, then ONE write that checks again; a tick at 19:29:58 shows nothing, a typing wait that crosses 19:30 sends nothing', async () => {
  const late = harness({ at: Date.UTC(2026, 11, 12, 16, 29, 58) });
  seedReleased(late);
  await late.tick();
  assert.equal(late.calls.length, 0, 'not even "typing…": the opener could not start before 19:30');
  // 19:29:45: "typing…" fits before 19:30, but the wait ran 20 s long: the dispatch would start after 19:30.
  const slow = harness({ at: Date.UTC(2026, 11, 12, 16, 29, 45), state: { slow: 20_000 } });
  seedReleased(slow);
  await slow.tick();
  assert.match(slow.calls[0].url, /sendPresence/);
  nothingWritten(slow, '19:30 crossed');
  assert.equal(slow.row(1).status, 'planned', 'the person is untouched (tomorrow is another list)');
  assert.deepEqual(slow.alerts, []);
  // In time: written and dispatched together, due_ts = the dispatch time, not the tick's.
  const ok = harness();
  seedReleased(ok);
  await ok.tick();
  assert.equal(ok.row(1).due_ts, riyadh(12, 10, 30) + ok.sleeps[0], 'the stored dispatch time');
  assert.equal(ok.outbox()[0].created, ok.row(1).due_ts, 'written at the dispatch, after "typing…"');
});

test('r1 final gate: what changed during "typing…" stops the send with nothing written (skip, stop, switch off, breaker, Sending off, the tenth, another send); only the breaker kinds pause', async () => {
  const cases = [
    ['skipped', (h) => { h.store.db.prepare("UPDATE reach_contacts SET status = 'skipped' WHERE phone_e164 = ?").run(phone(1)); }, null],
    ['day stopped', (h) => { h.reach.stop(); }, null],
    ['switch off', (h) => { h.team.setSetting('reach_enabled', '0'); }, null],
    ['breaker', (h) => { h.team.setSetting('dana_enabled', '0', { by: 'system' }); }, 'breaker'],
    ['assistant off', (h) => { h.team.setSetting('dana_enabled', '0'); }, 'assistant_off'],
    ['sending off', (h) => { h.team.setSetting('sending_enabled', '0'); }, 'sending_off'],
    ['own number', (h) => { h.state.own = 'bad'; }, 'own_number'],
    ['own number unproven', (h) => { h.state.own = 'wait'; }, null],
    ['poller behind', (h) => { h.state.poll = h.now() - 10 * MIN; }, null],
    ['the tenth went', (h) => {
      h.store.db.prepare(`UPDATE reach_contacts SET status = 'sent', send_id = 'SND-x-' || item_no, due_ts = ? WHERE item_no > 1`).run(riyadh(12, 9));
      seedReleased(h, { n: 8, from: 20 });
      h.store.db.prepare(`UPDATE reach_contacts SET status = 'sent', send_id = 'SND-y-' || phone_e164, due_ts = ? WHERE item_no IS NOT NULL AND phone_e164 <> ? AND status = 'planned'`).run(riyadh(12, 9), phone(1));
    }, null],
    ['another send just went', (h) => {
      h.store.db.prepare("UPDATE reach_contacts SET status = 'sent', send_id = 'SND-z-1', due_ts = ? WHERE phone_e164 = ?").run(h.now() - 1000, phone(2));
    }, null],
    ['the person became a lead', (h) => {
      h.store.insertLead({ lead_id: 'LEAD-new', created: 1, updated: 1, phone_e164: phone(1), channel: 'whatsapp', stage: 'new' });
    }, null],
  ];
  for (const [why, change, pausedFor] of cases) {
    const h = harness({ state: { typing: change } });
    seedReleased(h);
    await h.tick();
    assert.match(h.calls[0]?.url ?? '', /sendPresence/, `${why}: "typing…" went first`);
    assert.equal(h.sends().length, 0, `${why}: no text`);
    assert.equal(h.outbox().length, 0, `${why}: no outbox row`);
    assert.equal(h.store.db.prepare("SELECT COUNT(*) AS n FROM leads WHERE match_method = 'reach'").get().n, 0, `${why}: no lead`);
    assert.ok(['planned', 'skipped', 'expired'].includes(h.row(1).status), `${why}: ${h.row(1).status}`);
    assert.deepEqual(h.alerts, pausedFor ? [['reach_paused', { why: pausedFor }]] : [], why);
    if (!pausedFor && why !== 'switch off') assert.equal(h.team.getSetting('reach_enabled'), '1', `${why}: waits, never pauses`);
  }
});

test('r1 the gap is measured from the stored dispatch time of the last reach send, so a restart can never shorten it', async () => {
  const { jitterOf } = await import('../lib/reach/send.mjs');
  const h = harness();
  seedReleased(h);
  await h.tick();
  const first = h.row(1);
  const due = first.due_ts + GAP_MS + jitterOf(first.send_id);
  const g = harness({ store: h.store, at: due - 1 });
  await g.tick();
  assert.equal(g.calls.length, 0, 'a new process one ms early: not even "typing…"');
  g.at(due);
  await g.tick();
  assert.equal(g.sends().length, 1);
  assert.ok(g.row(2).due_ts - first.due_ts >= GAP_MS + jitterOf(first.send_id));
});

test('r1 poll lag: a day releases only after a good WhatsApp poll that started after the note was accepted; each send needs a poll in the last minutes; behind = wait, never a pause', async () => {
  const { POLL_FRESH_MS } = await import('../lib/reach/send.mjs');
  assert.ok(POLL_FRESH_MS >= 60_000 && POLL_FRESH_MS <= 5 * MIN);
  const h = harness({ at: riyadh(12, 10, 40), state: { poll: riyadh(12, 8, 39) } });
  seedReleased(h, { status: 'noted', release: riyadh(12, 10, 40) }); // the note was accepted at 08:40
  await h.tick();
  assert.equal(h.days()[0].status, 'noted', 'the last good poll started before the note: a veto may be unread');
  h.state.poll = null;
  await h.tick();
  assert.equal(h.days()[0].status, 'noted', 'no good poll at all');
  h.state.poll = riyadh(12, 8, 41);
  await h.tick();
  assert.equal(h.days()[0].status, 'released');
  assert.equal(h.sends().length, 0, 'released, but that poll is two hours old: the send waits');
  assert.deepEqual([h.team.getSetting('reach_enabled'), h.alerts.length], ['1', 0]);
  assert.equal(h.logs.filter((e) => e.evt === 'reach.waiting_poll').length, 1);
  await h.tick();
  assert.equal(h.logs.filter((e) => e.evt === 'reach.waiting_poll').length, 1, 'said once a day');
  // Fresh at the tick (and after the 10:40 deadline) but stale by the end of "typing…": the final write sees it.
  h.at(riyadh(12, 10, 50));
  h.state.poll = h.now() - POLL_FRESH_MS + 1000;
  await h.tick();
  assert.equal(h.sends().length, 0);
  assert.equal(h.row(1).status, 'planned');
  h.state.poll = h.now() - POLL_FRESH_MS + 30_000;
  await h.tick();
  assert.equal(h.sends().length, 1);
});

test('r1/r2 the sender\'s day: openers count toward its cap but go only while the full client reserve of max(20, 25%) stays free AFTER the send (cap 100: at most 74 sent before it); else they wait, with no pause', async () => {
  const { senderHeadroom } = await import('../lib/reach/send.mjs');
  assert.deepEqual([senderHeadroom(100), senderHeadroom(180), senderHeadroom(300), senderHeadroom(40)], [25, 45, 75, 20]);
  const full = harness();
  seedReleased(full);
  fillOutbox(full, 76, riyadh(12, 9));
  assert.deepEqual(full.sender.dayBudget(), { sent: 76, cap: 100 });
  await full.tick();
  assert.equal(full.calls.length, 0);
  assert.deepEqual([full.team.getSetting('reach_enabled'), full.alerts.length], ['1', 0]);
  // At 75 it waits (Codex r2 P1): after an opener only 24 would be left, one short of the reserve.
  const at75 = harness();
  seedReleased(at75);
  fillOutbox(at75, 75, riyadh(12, 9));
  await at75.tick();
  assert.equal(at75.calls.length, 0, '75 of 100: waits');
  assert.deepEqual([at75.team.getSetting('reach_enabled'), at75.alerts.length], ['1', 0]);
  // At 74 the opener goes (75): the 25 slots left are the clients'.
  const edge = harness();
  seedReleased(edge);
  fillOutbox(edge, 74, riyadh(12, 9));
  await edge.tick();
  assert.equal(edge.sends().length, 1);
  assert.equal(edge.sender.dayBudget().sent, 75, 'the opener counts toward the ban-safety cap');
  // An opener never takes the last slot a client reply needs: with 99 sent, the last slot is still free for one.
  const last = harness();
  seedReleased(last);
  fillOutbox(last, 99, riyadh(12, 9));
  await last.tick();
  assert.equal(last.calls.length, 0);
  assert.equal(last.sender.dayFull(), false, 'the 100th send is still there for a client');
  // During "typing…" the day filled up: the final write sees it.
  const race = harness({ state: { typing: (h) => fillOutbox(h, 80, h.now()) } });
  seedReleased(race);
  await race.tick();
  nothingWritten(race, 'filled during typing');
});

test('r1 a failed send and the pause are one write: the alert goes after it, and a lost alert or a crash between leaves reach paused', async () => {
  // The alert throws: the row is failed and reach is off all the same.
  const notes = { reachList: () => ({ queued: true }), alert: () => { throw new Error('notes down'); } };
  const h = harness({ notes, reply: (n, url) => (url.includes('sendText') ? { status: 400 } : { status: 201, body: {} }) });
  seedReleased(h);
  await h.tick();
  assert.deepEqual([h.row(1).status, h.team.getSetting('reach_enabled')], ['failed', '0']);
  // An older crash left a failed (or unsure) row with reach still on: the next tick pauses it.
  for (const status of ['failed', 'uncertain']) {
    const g = harness({ at: riyadh(12, 11) });
    seedReleased(g, { n: 2 });
    g.store.db.prepare("UPDATE reach_contacts SET status = ?, send_id = 'SND-old-1', due_ts = ?, updated = ? WHERE phone_e164 = ?")
      .run(status, riyadh(12, 10, 30), riyadh(12, 10, 31), phone(1));
    g.store.db.prepare("UPDATE settings SET updated = ? WHERE key = 'reach_enabled'").run(riyadh(12, 9));
    await g.tick();
    assert.equal(g.team.getSetting('reach_enabled'), '0', status);
    assert.equal(g.sends().length, 0, status);
    assert.deepEqual(g.alerts, [['reach_paused', { why: status === 'failed' ? 'not_accepted' : 'uncertain' }]]);
    // The owner read it and resumed: that row is older than his #dana reach on, so it pauses nothing more.
    g.at(riyadh(12, 11, 30));
    g.team.setSetting('reach_enabled', '1', { by: 'owner' });
    await g.tick();
    assert.equal(g.team.getSetting('reach_enabled'), '1', `${status}: resumed`);
    assert.equal(g.sends().length, 1, `${status}: the next one goes`);
  }
});

test('r1 reconcile: a pause it wrote is never undone by a later error in the same reconcile', async () => {
  const h = harness();
  seedReleased(h, { n: 1 });
  h.store.insertLead({ lead_id: 'LEAD-r', created: 1, updated: 1, phone_e164: phone(1), wa_jid: jid(1), channel: 'whatsapp', stage: 'new', inbox_state: 'in', inbox_via: 'reach' });
  h.inbox.insertOutbox({ send_id: 'SND-r-0000000000001', lead_id: 'LEAD-r', jid: jid(1), text: 'x', sender_kind: 'dana', origin: 'reach' });
  h.inbox.updateOutbox('SND-r-0000000000001', { status: 'failed', error: 'http_400' });
  h.store.db.prepare("UPDATE reach_contacts SET status = 'sending', send_id = 'SND-r-0000000000001', lead_id = 'LEAD-r', due_ts = ? WHERE phone_e164 = ?").run(riyadh(12, 10, 20), phone(1));
  // The chat read after it breaks (its table gone).
  h.store.db.exec('ALTER TABLE wa_messages RENAME TO wa_messages_gone');
  await h.tick();
  h.store.db.exec('ALTER TABLE wa_messages_gone RENAME TO wa_messages');
  assert.equal(h.row(1).status, 'failed');
  assert.equal(h.team.getSetting('reach_enabled'), '0');
  assert.deepEqual(h.alerts, [['reach_paused', { why: 'not_accepted' }]]);
  assert.ok(h.logs.some((e) => e.evt === 'reach.reconcile_failed'));
});

test('r1 stops are read from the chat itself, whatever an older hand-over\'s reason: an opt-out is opted_out and pauses at once; her stop is declined; a staff switch-off is neither', async () => {
  const sentChat = async (o = {}) => {
    const h = harness(o);
    seedReleased(h, { n: 1 });
    await h.tick();
    assert.equal(h.row(1).status, 'sent');
    const leadId = h.row(1).lead_id;
    // An older hand-over (a viewing question) is open: ensureHandoff keeps its reason on a later stop.
    ensureHandoff(h.store, { leadId, source: 'dana', reason: 'person', now: h.now() });
    return { h, leadId };
  };
  const said = (h, leadId, text, n = 1) => h.inbox.upsertMessage({ key_id: `IN-${n}`, lead_id: leadId, jid: jid(1), direction: 'in', sender_kind: 'client', text, ts: h.now() + n });
  // The assistant stopped on "no thanks": lib/dana-wa.mjs marks the row declined in its stop (dana-wa.test pins it),
  // whatever the open task's reason; reconcile leaves it declined, and one decline pauses nothing.
  {
    const { h, leadId } = await sentChat();
    said(h, leadId, 'No thanks');
    h.store.updateLead(leadId, { dana_off: 1 });
    h.store.db.prepare("UPDATE reach_contacts SET status = 'declined', updated = ? WHERE lead_id = ?").run(h.now(), leadId);
    h.at(riyadh(12, 11));
    await h.tick();
    assert.equal(h.row(1).status, 'declined');
    assert.equal(h.team.getSetting('reach_enabled'), '1');
  }
  // Her stop on an opt-out ("take me off your list"): declined by dana-wa, then opted_out here, paused at once.
  {
    const { h, leadId } = await sentChat();
    said(h, leadId, 'Take me off your list please');
    h.store.updateLead(leadId, { dana_off: 1 });
    h.store.db.prepare("UPDATE reach_contacts SET status = 'declined', updated = ? WHERE lead_id = ?").run(h.now(), leadId);
    h.at(riyadh(12, 11));
    await h.tick();
    assert.equal(h.row(1).status, 'opted_out');
    assert.deepEqual(h.alerts, [['reach_paused', { why: 'opted_out' }]]);
  }
  // An explicit opt-out, even while the assistant has not answered (no dana_off): opted_out, paused at once.
  for (const text of ['Please take me off your list', 'رقم غلط', 'لا تراسلني', 'unsubscribe', 'stop']) {
    const { h, leadId } = await sentChat();
    said(h, leadId, text);
    h.at(riyadh(12, 11));
    await h.tick();
    assert.equal(h.row(1).status, 'opted_out', text);
    assert.deepEqual(h.alerts, [['reach_paused', { why: 'opted_out' }]], text);
  }
  // A team member switched the assistant off in the chat (taking it over, usually a good sign): still sent.
  {
    const { h, leadId } = await sentChat();
    h.store.updateLead(leadId, { dana_off: 1 });
    h.at(riyadh(12, 11));
    await h.tick();
    assert.equal(h.row(1).status, 'sent');
    assert.deepEqual([h.team.getSetting('reach_enabled'), h.alerts.length], ['1', 0]);
  }
  // An answer that is no stop leaves it sent.
  {
    const { h, leadId } = await sentChat();
    said(h, leadId, 'Yes, still looking. What number of rooms?');
    h.at(riyadh(12, 11));
    await h.tick();
    assert.equal(h.row(1).status, 'sent');
  }
});

test('r1 test numbers: BONA_REACH_TEST_PHONES present but empty is test mode that writes to nobody', async () => {
  for (const list of [[], ['', ' ']]) {
    const h = harness({ testPhones: list });
    seedReleased(h);
    await h.tick();
    assert.equal(h.sends().length, 0);
    assert.equal(h.row(1).status, 'expired');
    assert.match(h.reach.statusText(), /TEST NUMBERS ONLY \(0\)/);
  }
});

test('r1 test numbers: the owner\'s number with his test on is planned AND written to (the write re-check honours it); a test number Bona already knows is named in the status', async () => {
  const h = harness({ at: riyadh(12, 8, 30), testPhones: [OWNER, phone(2)], cands: [cand(1, { phone: OWNER }), cand(2)] });
  h.team.setSetting('owner_as_client', '1');
  h.store.insertLead({ lead_id: 'LEAD-known-2', created: 1, updated: 1, phone_e164: phone(2), channel: 'whatsapp', stage: 'new' });
  await h.tick();
  const owner = h.store.db.prepare('SELECT status, item_no FROM reach_contacts WHERE phone_e164 = ?').get(OWNER);
  assert.equal(owner?.status, 'planned', 'the owner, his test on, is on the test list');
  assert.match(h.reach.statusText(), /1 test number is already known to Bona/);
});

test('r1 vouch: the number and the text being posted must be the stored lead\'s and the outbox row\'s', () => {
  const h = harness();
  seedReleased(h, { n: 1 });
  const lead = 'LEAD-v';
  h.store.insertLead({ lead_id: lead, created: 1, updated: 1, phone_e164: phone(1), wa_jid: jid(1), channel: 'whatsapp', stage: 'new', inbox_state: 'in', inbox_via: 'reach' });
  h.store.db.prepare("UPDATE reach_contacts SET status = 'sending', send_id = 'SND-v-0000000000001', lead_id = ? WHERE phone_e164 = ?").run(lead, phone(1));
  const row = { send_id: 'SND-v-0000000000001', lead_id: lead, jid: jid(1), text: 'Hello', sender_kind: 'dana', origin: 'reach', status: 'pending' };
  assert.equal(h.reach.vouch(row, { jid: jid(1), text: 'Hello' }), true);
  assert.equal(h.reach.vouch(row, { jid: jid(2), text: 'Hello' }), false, 'another number posted');
  assert.equal(h.reach.vouch(row, { jid: jid(1), text: 'Hello!' }), false, 'another text posted');
  assert.equal(h.reach.vouch(row), false, 'no post named');
  h.store.updateLead(lead, { wa_jid: jid(3) });
  assert.equal(h.reach.vouch(row, { jid: jid(1), text: 'Hello' }), false, 'the lead\'s number moved');
});

test('r1 fix: two staff takeovers in one day (dana_off, no stop) leave reach on, the rows sent, and count as handed over', async () => {
  const h = harness();
  seedReleased(h, { n: 3 });
  for (const [i, at] of [[1, riyadh(12, 10, 30)], [2, riyadh(12, 11, 11)]]) {
    h.at(at);
    await h.tick();
    assert.equal(h.row(i).status, 'sent');
  }
  for (const i of [1, 2]) {
    const leadId = h.row(i).lead_id;
    h.inbox.upsertMessage({ key_id: `IN-${i}`, lead_id: leadId, jid: jid(i), direction: 'in', sender_kind: 'client', text: 'Yes, I want to see it', ts: h.now() });
    h.store.updateLead(leadId, { dana_off: 1 });
  }
  h.at(riyadh(12, 11, 52));
  await h.tick();
  assert.deepEqual([h.row(1).status, h.row(2).status], ['sent', 'sent']);
  assert.equal(h.team.getSetting('reach_enabled'), '1');
  assert.deepEqual(h.alerts, []);
  assert.equal(h.row(3).status, 'sent', 'and the next opener went');
  assert.deepEqual(reachReport(h.store, { fromDay: SAT, toDay: SAT }), { sent: 3, replied: 2, interested: 2, declined: 0, handedOver: 2 });
});

/* ---------------- PR 134 round 2 (Codex P0/P1, Claude P3) ---------------- */

test('r2 veto deadline: an opener goes only after a completed poll that STARTED at or after the release deadline (noted + 2 h); a poll that ended 10 s before it never covers a veto sent 1 s before it', async () => {
  const D = riyadh(12, 11, 0); // the day's release deadline: noted at 09:00
  const h = harness({ at: D + 5_000, state: { poll: D - 20_000 } }); // the last good poll ran D-20 s .. D-10 s
  seedReleased(h, { release: D });
  // A veto went at D-1 s: no poll has read it yet. Nothing may go, not even "typing…".
  await h.tick();
  assert.equal(h.calls.length, 0);
  assert.equal(h.row(1).status, 'planned');
  assert.deepEqual([h.team.getSetting('reach_enabled'), h.alerts.length], ['1', 0], 'a wait, never a pause');
  // The next poll starts at D+10 s and reads the veto: the day is stopped, nothing goes.
  h.state.poll = D + 10_000;
  h.reach.stop();
  h.at(D + 20_000);
  await h.tick();
  assert.equal(h.calls.length, 0);
  // Without a veto, that poll lets the first opener go.
  const g = harness({ at: D + 20_000, state: { poll: D } });
  seedReleased(g, { release: D });
  await g.tick();
  assert.equal(g.sends().length, 1, 'a poll that started exactly at the deadline covers it');
});

test('r2 an opt-out stored during "typing…", or the day\'s second decline, blocks that opener: reach pauses before the write', async () => {
  // An earlier person writes "unsubscribe" while the next opener is being typed.
  const h = harness();
  seedReleased(h, { n: 2 });
  await h.tick();
  assert.equal(h.row(1).status, 'sent');
  h.state.typing = (x) => x.inbox.upsertMessage({ key_id: 'IN-u', lead_id: x.row(1).lead_id, jid: jid(1), direction: 'in', sender_kind: 'client', text: 'unsubscribe', ts: x.now() });
  h.at(riyadh(12, 11, 11));
  await h.tick();
  assert.match(h.calls.at(-1).url, /sendPresence/, '"typing…" went');
  assert.equal(h.sends().length, 1, 'only the first opener');
  assert.equal(h.row(2).status, 'planned');
  assert.equal(h.row(1).status, 'opted_out');
  assert.equal(h.team.getSetting('reach_enabled'), '0');
  assert.deepEqual(h.alerts, [['reach_paused', { why: 'opted_out' }]]);
  // The day's second decline, recorded by the assistant while the third opener is typed.
  const g = harness();
  seedReleased(g, { n: 3 });
  for (const at of [riyadh(12, 10, 30), riyadh(12, 11, 11)]) { g.at(at); await g.tick(); }
  const declined = (x, i) => x.store.db.prepare("UPDATE reach_contacts SET status = 'declined', updated = ? WHERE phone_e164 = ?").run(x.now(), phone(i));
  g.at(riyadh(12, 11, 30));
  declined(g, 1);
  await g.tick();
  assert.equal(g.team.getSetting('reach_enabled'), '1', 'one decline');
  g.state.typing = (x) => declined(x, 2);
  g.at(riyadh(12, 11, 52));
  await g.tick();
  assert.equal(g.sends().length, 2);
  assert.equal(g.row(3).status, 'planned');
  assert.equal(g.team.getSetting('reach_enabled'), '0');
  assert.deepEqual(g.alerts, [['reach_paused', { why: 'declined' }]]);
});

test('r2 an opt-out the assistant recorded (request_human stop: the reach row opted_out by lib/dana-wa.mjs) pauses reach at the next tick, before any other opener', async () => {
  const h = harness();
  seedReleased(h, { n: 2 });
  await h.tick();
  h.at(riyadh(12, 10, 40));
  h.store.db.prepare("UPDATE reach_contacts SET status = 'opted_out', updated = ? WHERE phone_e164 = ?").run(h.now(), phone(1));
  await h.tick();
  assert.equal(h.team.getSetting('reach_enabled'), '0');
  assert.deepEqual(h.alerts, [['reach_paused', { why: 'opted_out' }]]);
  h.at(riyadh(12, 12));
  await h.tick();
  assert.equal(h.sends().length, 1, 'nothing more');
  // The owner resumes later: that opt-out is older than his #dana reach on and pauses nothing more.
  h.team.setSetting('reach_enabled', '1', { by: 'owner' });
  h.at(riyadh(12, 12, 1));
  await h.tick();
  assert.equal(h.team.getSetting('reach_enabled'), '1');
  assert.equal(h.sends().length, 2);
});

test('r2 a failed opener later proved delivered (its outbox row accepted) is sent again in the store, so its chat is watched for an opt-out; reach stays paused until #dana reach on', async () => {
  const h = harness({ reply: (n, url) => (url.includes('sendText') ? { status: 500 } : { status: 201, body: {} }) });
  seedReleased(h, { n: 2 });
  await h.tick();
  assert.equal(h.row(1).status, 'uncertain');
  // What wa-send writes for some 5xx: failed. The opener's copy read back (store.reachOpenerFor) flips it to accepted.
  h.store.db.prepare("UPDATE reach_contacts SET status = 'failed' WHERE phone_e164 = ?").run(phone(1));
  h.inbox.updateOutbox(h.row(1).send_id, { status: 'accepted', key_id: 'K-late' });
  h.at(riyadh(12, 11));
  await h.tick();
  assert.equal(h.row(1).status, 'sent');
  assert.equal(h.store.getLead(h.row(1).lead_id).dana_introduced, 1);
  assert.equal(h.team.getSetting('reach_enabled'), '0', 'still paused: only the owner resumes');
  h.inbox.upsertMessage({ key_id: 'IN-x', lead_id: h.row(1).lead_id, jid: jid(1), direction: 'in', sender_kind: 'client', text: 'wrong number', ts: h.now() });
  await h.tick();
  assert.equal(h.row(1).status, 'opted_out');
});

test('r2/r3 a stop recorded only by its hand-over (the row was not sent when the assistant stopped, e.g. a failed opener proved later): a stop or deletion hand-over is opted_out and pauses; a declined one is declined; a privacy one is a hand-over, no stop', async () => {
  const stoppedBefore = async (reason) => {
    const h = harness({ reply: (n, url) => (url.includes('sendText') ? { status: 500 } : { status: 201, body: {} }) });
    seedReleased(h, { n: 1 });
    await h.tick();
    h.store.db.prepare("UPDATE reach_contacts SET status = 'failed' WHERE phone_e164 = ?").run(phone(1));
    const leadId = h.row(1).lead_id;
    // She answered "no" and the assistant stopped while the row read failed: lib/dana-wa.mjs wrote nothing to it.
    h.inbox.upsertMessage({ key_id: 'IN-1', lead_id: leadId, jid: jid(1), direction: 'in', sender_kind: 'client', text: 'no', ts: h.now() });
    ensureHandoff(h.store, { leadId, source: 'dana', reason, now: h.now() });
    h.store.updateLead(leadId, { dana_off: 1 });
    h.inbox.updateOutbox(h.row(1).send_id, { status: 'accepted', key_id: 'K-late' });
    h.team.setSetting('reach_enabled', '1', { by: 'owner' }); // the owner resumed after the failure
    h.alerts.length = 0;
    h.at(riyadh(12, 11));
    await h.tick();
    return h;
  };
  for (const reason of ['stop', 'deletion']) {
    const h = await stoppedBefore(reason);
    assert.equal(h.row(1).status, 'opted_out', reason);
    assert.equal(h.team.getSetting('reach_enabled'), '0', reason);
    assert.deepEqual(h.alerts, [['reach_paused', { why: 'opted_out' }]], reason);
    assert.deepEqual(reachReport(h.store, { fromDay: SAT, toDay: SAT }), { sent: 1, replied: 1, interested: 0, declined: 1, handedOver: 0 }, reason);
  }
  // Privacy (PR 134 r3, the coordinator's call): a question about their data is a hand-over, never an opt-out.
  const p = await stoppedBefore('privacy');
  assert.equal(p.row(1).status, 'sent');
  assert.deepEqual([p.team.getSetting('reach_enabled'), p.alerts.length], ['1', 0]);
  assert.deepEqual(reachReport(p.store, { fromDay: SAT, toDay: SAT }), { sent: 1, replied: 1, interested: 1, declined: 0, handedOver: 1 });
  const d = await stoppedBefore('declined');
  assert.equal(d.row(1).status, 'declined');
  assert.deepEqual([d.team.getSetting('reach_enabled'), d.alerts.length], ['1', 0], 'one decline pauses nothing');
  assert.deepEqual(reachReport(d.store, { fromDay: SAT, toDay: SAT }), { sent: 1, replied: 1, interested: 0, declined: 1, handedOver: 0 });
  // A declined hand-over task is never a hand-over in the daily summary, like a stop's: a row it did not end (the
  // assistant back on) reads as a reply, not a hand-over.
  d.store.db.prepare("UPDATE reach_contacts SET status = 'sent' WHERE phone_e164 = ?").run(phone(1));
  d.store.updateLead(d.row(1).lead_id, { dana_off: 0 });
  assert.deepEqual(reachReport(d.store, { fromDay: SAT, toDay: SAT }), { sent: 1, replied: 1, interested: 1, declined: 0, handedOver: 0 });
});

/* ---------------- PR 134 round 3 (Codex P0/P1, Claude P2/P3, the coordinator's privacy call) ---------------- */

test('r3 a privacy question stored during "typing…" pauses nothing and blocks nothing: the opener goes', async () => {
  const h = harness();
  seedReleased(h, { n: 2 });
  await h.tick();
  h.state.typing = (x) => x.inbox.upsertMessage({ key_id: 'IN-p', lead_id: x.row(1).lead_id, jid: jid(1), direction: 'in', sender_kind: 'client', text: "What's your privacy policy?", ts: x.now() });
  h.at(riyadh(12, 11, 11));
  await h.tick();
  assert.equal(h.sends().length, 2, 'the second opener went');
  assert.deepEqual([h.row(1).status, h.row(2).status], ['sent', 'sent']);
  assert.deepEqual([h.team.getSetting('reach_enabled'), h.alerts.length], ['1', 0]);
});

test('r3 in a reach chat only the reach matcher reads the client\'s words: an enquiry the global stop list would take ("Stop by the villa") pauses nothing; a deletion request is opted_out and pauses', async () => {
  for (const text of ['Stop by the villa', 'لا ترسل أراضي، أبغى فيلا', 'wrong number of rooms?', 'لا ترسل صور', "What's your privacy policy?"]) {
    const h = harness();
    seedReleased(h, { n: 1 });
    await h.tick();
    h.inbox.upsertMessage({ key_id: 'IN-1', lead_id: h.row(1).lead_id, jid: jid(1), direction: 'in', sender_kind: 'client', text, ts: h.now() });
    h.at(riyadh(12, 11));
    await h.tick();
    assert.equal(h.row(1).status, 'sent', text);
    assert.deepEqual([h.team.getSetting('reach_enabled'), h.alerts.length], ['1', 0], text);
  }
  const h = harness();
  seedReleased(h, { n: 1 });
  await h.tick();
  h.inbox.upsertMessage({ key_id: 'IN-1', lead_id: h.row(1).lead_id, jid: jid(1), direction: 'in', sender_kind: 'client', text: 'احذف بياناتي', ts: h.now() });
  h.at(riyadh(12, 11));
  await h.tick();
  assert.equal(h.row(1).status, 'opted_out');
  assert.deepEqual(h.alerts, [['reach_paused', { why: 'opted_out' }]]);
});

/** What a reach try writes, counted: the lead and what createOrMergeLead writes with it, and reach's outbox rows. */
const footprint = (h) => {
  const n = (q) => h.store.db.prepare(q).get().n;
  return {
    leads: n('SELECT COUNT(*) AS n FROM leads'),
    stages: n('SELECT COUNT(*) AS n FROM lead_stage_history'),
    touchpoints: n('SELECT COUNT(*) AS n FROM touchpoints'),
    events: n('SELECT COUNT(*) AS n FROM events'),
    reachOutbox: n("SELECT COUNT(*) AS n FROM wa_outbox WHERE origin = 'reach'"),
  };
};

test('LOW wave bona-2-P2: a full sender minute during "typing…" (refused rate_limited, limit minute, before any call) is a wait: the person stays planned with nothing of the try left, reach stays on; a later tick sends the one opener, once', async () => {
  const { SEND_PER_MIN } = await import('../lib/wa-send.mjs');
  // Staff replies to other clients fill the shared minute while "typing…" shows.
  const busy = async (x) => {
    for (let i = 0; i < SEND_PER_MIN; i += 1) {
      const r = await x.sender.sendTo({ jid: `9665000099${String(i).padStart(2, '0')}@s.whatsapp.net`, text: 'x', kind: 'staff', userId: 'U1' });
      assert.equal(r.ok, true);
    }
  };
  const h = harness({ state: { typing: busy } });
  seedReleased(h, { n: 2 });
  const before = h.row(1);
  const was = footprint(h);
  await h.tick();
  const toPerson = () => h.sends().filter((s) => s.body.number === phone(1)).length;
  assert.equal(h.sends().length, SEND_PER_MIN, 'the staff replies went');
  assert.equal(toPerson(), 0, 'nothing went to the person');
  assert.deepEqual(h.row(1), before, 'the reach row is back as it was: planned, no send id, no lead, no dispatch time');
  assert.deepEqual(footprint(h), was, 'no lead, stage, touchpoint, event or reach outbox row of the try is left');
  assert.deepEqual([h.team.getSetting('reach_enabled'), h.alerts], ['1', []], 'reach is not paused');
  assert.equal(h.logs.filter((e) => e.evt === 'reach.not_sent').length, 0);
  assert.equal(h.logs.filter((e) => e.evt === 'reach.waiting_minute').length, 1, 'a wait, said once');
  assert.equal(h.row(2).status, 'planned', 'one opener a tick: the next person is untouched');
  // Later the sender's minute has room again: the same person gets the one opener.
  h.at(riyadh(12, 10, 32));
  await h.tick();
  assert.equal(toPerson(), 1);
  assert.equal(h.row(1).status, 'sent');
  assert.equal(h.outbox().filter((o) => o.origin === 'reach').length, 1, 'one reach outbox row: the one that went');
  assert.equal(h.store.db.prepare("SELECT COUNT(*) AS n FROM leads WHERE match_method = 'reach'").get().n, 1);
  // Never twice: later ticks never write to that person again.
  for (const hour of [12, 13, 14]) {
    h.at(riyadh(12, hour));
    await h.tick();
  }
  assert.equal(toPerson(), 1);
  assert.deepEqual([h.team.getSetting('reach_enabled'), h.alerts], ['1', []]);
  assertCleanLogs(h);
});

test('an undone try is no lead at the next start of the API; the send that went comes back in a restored store', async () => {
  const { SEND_PER_MIN } = await import('../lib/wa-send.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-reach-log-'));
  try {
    const store = openDb(path.join(dir, 'bona.db'));
    const busy = async (x) => { for (let i = 0; i < SEND_PER_MIN; i += 1) await x.sender.sendTo({ jid: `9665000099${String(i).padStart(2, '0')}@s.whatsapp.net`, text: 'x', kind: 'staff', userId: 'U1' }); };
    const h = harness({ store, state: { typing: busy } });
    for (const k of ['reach_enabled', 'dana_enabled', 'sending_enabled']) h.team.setSetting(k, '1');
    seedReleased(h, { n: 1 });
    await h.tick();
    assert.equal(h.row(1).status, 'planned', 'undone');
    const leads = () => store.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n;
    assert.deepEqual([importJsonl(store, dir, { now: h.now() }).imported, leads()], [0, 0], 'the person stays unknown, so the opener can still go');
    h.at(riyadh(12, 10, 32));
    await h.tick();
    assert.equal(h.row(1).status, 'sent');
    const restored = openDb(':memory:');
    assert.equal(importJsonl(restored, dir).imported, 1);
    assert.deepEqual(restored.listLeads().map((l) => [l.lead_id, l.phone_e164]), [[h.row(1).lead_id, phone(1)]]);
    restored.close();
    store.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('LOW wave bona-2-P2: every other refusal keeps the old path (the row failed, never sent again, reach paused, one alert): a full sender day, another local refusal, a minute refusal the store does not back, an answer from Evolution', async () => {
  const cases = [
    ['a full day', { error: 'rate_limited', failure: 'local', limit: 'day' }, true, 'refused'],
    ['the notify switch', { error: 'disabled', failure: 'local' }, true, 'refused'],
    ['a minute refusal whose outbox row the sender did not close', { error: 'rate_limited', failure: 'local', limit: 'minute' }, false, 'refused'],
    ['a minute answer from Evolution', { error: 'rate_limited', failure: 'evolution', limit: 'minute' }, true, 'not_accepted'],
  ];
  for (const [name, answer, closes, why] of cases) {
    const h = harness();
    seedReleased(h, { n: 2 });
    // The sender's answer; `closes`: the caller's outbox row closed `failed` with the error, as wa-send's refuse() does.
    h.sender.sendTo = async ({ sendId }) => {
      if (closes) h.inbox.updateOutbox(sendId, { status: 'failed', error: answer.error });
      return { ok: false, ...answer, sendId };
    };
    await h.tick();
    assert.equal(h.row(1).status, 'failed', name);
    assert.ok(h.row(1).send_id && h.row(1).lead_id, `${name}: the row keeps its send and its lead`);
    assert.deepEqual([h.team.getSetting('reach_enabled'), h.alerts], ['0', [['reach_paused', { why }]]], name);
    assert.equal(h.logs.filter((e) => e.evt === 'reach.not_sent').length, 1, name);
    h.at(riyadh(12, 12));
    await h.tick();
    assert.deepEqual([h.row(1).status, h.row(2).status, h.alerts.length], ['failed', 'planned', 1], `${name}: nothing more`);
  }
});
