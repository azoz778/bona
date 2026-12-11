/**
 * Bona Reach PR 1: the planner (lib/reach/index.mjs) and its owner note (lib/reach/note.mjs, rendered by the
 * notes ledger). TK, the model and Evolution are fakes; the store and the team are real. Nothing is sent to anyone:
 * PR 1 has no send path. Numbers are the 9665000001xx test range; names and listings are made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../lib/db.mjs';
import { createTeam } from '../lib/team.mjs';
import { createOwnerNotes, HEADERS } from '../lib/owner-notes.mjs';
import { createReach, PER_DAY, START_MINUTE, LAST_PLAN_MINUTE } from '../lib/reach/index.mjs';
import { reachListText, budgetText, VETO_LINE } from '../lib/reach/note.mjs';
import { TkSourceError } from '../lib/reach/tk-source.mjs';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** Riyadh = UTC+3. Fri 11, Sat 12, Sun 13 Dec 2026. */
const riyadh = (d, h, m = 0) => Date.UTC(2026, 11, d, h - 3, m);
const SAT_0900 = riyadh(12, 9);
const OWNER = '966500000009';
const SELF = '966500000008';
const phone = (i) => `9665000001${String(i).padStart(2, '0')}`;

const SA = { en: 'Saudi Arabia', ar: 'المملكة العربية السعودية' };
const JED = { en: 'Jeddah', ar: 'جدة' };
const LISTINGS = [
  { id: 'BONA-T01', status: 'available', category: 'buy', type: 'villa', kind: 'house', location: { district: { en: 'Al Shati', ar: 'الشاطئ' }, city: JED, country: SA },
    price: { amount: 3_000_000, currency: 'SAR', onRequest: false }, specs: { beds: 4 } },
  { id: 'BONA-T02', status: 'available', category: 'buy', type: 'land', kind: 'land', location: { district: { en: 'Al Khalidiyah', ar: 'الخالدية' }, city: JED, country: SA },
    price: { amount: 2_000_000, currency: 'SAR', onRequest: false }, specs: {} },
];
const buyer = (o = {}) => ({ intent: 'buy', kinds: ['house'], districts: ['Al Shati'], city: null, budgetMin: null, budgetMax: 3_500_000, bedsMin: 4, summary_en: 's', summary_ar: 's', ...o });
const seller = (o = {}) => ({ intent: 'sell', kinds: ['house'], districts: ['Obhur'], city: null, budgetMin: null, budgetMax: null, bedsMin: null, summary_en: 's', summary_ar: 's', ...o });

function cand(i, o = {}) {
  return { phone: phone(i), tkId: `tk-${i}`, firstName: `Name${i}`, language: 'ar', leadCreatedTs: SAT_0900 - 300 * DAY, lastInboundTs: SAT_0900 - (60 + i) * DAY, interest: 'x', budget: '', location: '', interests: [], memory: '', ...o };
}

/**
 * @param {{ cands?: object[], needs?: Record<string, object|null>, off?: string[], lids?: Record<string,string>, at?: number, on?: boolean, ledger?: boolean, tkFail?: Error|null }} o
 */
function harness(o = {}) {
  let clock = o.at ?? SAT_0900;
  const now = () => clock;
  const store = openDb(':memory:');
  const team = createTeam(store, { now });
  if (o.on !== false) team.setSetting('reach_enabled', '1');
  let cands = o.cands ?? Array.from({ length: 3 }, (_, i) => cand(i + 1));
  const needs = o.needs ?? Object.fromEntries(cands.map((c) => [c.phone, buyer()]));
  const tkCalls = [];
  const tkSource = {
    configured: () => true,
    async candidates() { tkCalls.push(now()); if (o.tkFail) throw o.tkFail; return cands.map((c) => ({ ...c })); },
  };
  const needCalls = [];
  const need = {
    async needsFor(list, stats) { needCalls.push(list.map((c) => c.phone)); if (o.needFail) throw o.needFail; if (stats && o.needStats) Object.assign(stats, o.needStats); return new Map(list.map((c) => [c.phone, needs[c.phone] ?? null])); },
  };
  const off = new Set(o.off ?? []);
  const lids = o.lids ?? {};
  const checks = [];
  const evolution = {
    async checkNumbers(numbers) {
      checks.push([...numbers]);
      if (o.checkWait) await o.checkWait();
      if (o.checkFail) throw o.checkFail;
      return numbers.map((d) => ({ digits: d, exists: !off.has(d), lid: lids[d] ?? null }));
    },
  };
  const sent = [];
  const alerts = [];
  const noteCalls = [];
  let notes;
  if (o.ledger) {
    notes = createOwnerNotes({ ledger: true, db: store, team, now, setTimer: null, sendNote: async (text) => { sent.push(text); return { ok: true, sendId: `S-${sent.length}` }; } });
  } else {
    notes = {
      reachList(x) { noteCalls.push(x); return { queued: true, noteId: `NOTE-${noteCalls.length}` }; },
      alert(code, meta) { alerts.push([code, meta]); return { queued: true }; },
    };
  }
  const logs = [];
  const reach = createReach({
    db: store, settings: team, inventory: { all: () => LISTINGS }, tkSource, need, evolution, notes: () => notes, clock: now, log: (e) => logs.push(e),
    config: { ownerDigits: OWNER, selfDigits: SELF },
  });
  const rows = () => store.db.prepare('SELECT * FROM reach_contacts ORDER BY plan_day, item_no, phone_e164').all().map((r) => ({ ...r }));
  const planned = () => rows().filter((r) => r.status === 'planned').map((r) => [r.item_no, r.phone_e164]);
  const days = () => store.db.prepare('SELECT * FROM reach_days ORDER BY day').all().map((r) => ({ ...r }));
  return {
    store, team, reach, tkCalls, needCalls, checks, sent, alerts, noteCalls, notes, logs, rows, planned, days,
    at: (t) => { clock = t; }, setCands: (c) => { cands = c; },
  };
}

test('the planner timer is 60 s and the day is Sat-Thu from 08:30, ten at most', () => {
  assert.equal(PER_DAY, 10);
  assert.equal(START_MINUTE, 8 * 60 + 30);
  assert.ok(LAST_PLAN_MINUTE > START_MINUTE && LAST_PLAN_MINUTE <= 17 * 60, 'no list so late that nothing could go before 19:30');
});

test('Saturday 09:00, switch on: one plan for the day, the matched buyers numbered 1..n, one note, no second plan', async () => {
  const h = harness();
  await h.reach.tick();
  assert.equal(h.tkCalls.length, 1);
  assert.deepEqual(h.planned(), [[1, phone(1)], [2, phone(2)], [3, phone(3)]], 'ties on score: the newest contact first');
  const r = h.rows()[0];
  assert.equal(r.plan_day, '2026-12-12');
  assert.equal(r.best_listing, 'BONA-T01');
  assert.equal(r.intent, 'buy');
  assert.equal(r.first_name, 'Name1');
  assert.equal(r.tk_id, 'tk-1');
  assert.equal(r.language, 'ar');
  assert.ok(r.score >= 60);
  assert.deepEqual(JSON.parse(r.need), buyer());
  assert.equal(r.last_inbound_ts, SAT_0900 - 61 * DAY);
  assert.equal(r.send_id, null, 'nothing is sent in PR 1');
  assert.deepEqual(h.days().map((d) => [d.day, d.status, d.dry, d.note_id]), [['2026-12-12', 'planned', 0, 'NOTE-1']]);
  assert.deepEqual(h.noteCalls, [{ day: '2026-12-12', dry: false, key: 'reach:2026-12-12' }]);
  h.at(SAT_0900 + 2 * HOUR);
  await h.reach.tick();
  assert.equal(h.tkCalls.length, 1, 'one list a day');
  assert.equal(h.noteCalls.length, 1);
  assert.doesNotMatch(JSON.stringify(h.logs), /9665000001|Name\d/, 'no number and no name in the journal');
});

test('no plan on a Friday, before 08:30, after the last planning time, or with the switch off', async () => {
  for (const [at, on, why] of [[riyadh(11, 10), true, 'Friday'], [riyadh(12, 8, 29), true, 'before 08:30'], [riyadh(12, 17, 1), true, 'too late to send today'], [SAT_0900, false, 'switch off']]) {
    const h = harness({ at, on });
    await h.reach.tick();
    assert.equal(h.tkCalls.length, 0, why);
    assert.deepEqual(h.rows(), [], why);
    assert.deepEqual(h.days(), [], why);
  }
  const h = harness({ at: riyadh(12, 8, 30) });
  await h.reach.tick();
  assert.equal(h.tkCalls.length, 1, '08:30 sharp plans');
});

test('a dry run plans on any day with the switch off, says DRY RUN, and a later real list replaces it', async () => {
  const h = harness({ at: riyadh(11, 22), on: false });
  const reply = h.reach.requestDry();
  assert.match(reply, /dry run/i);
  await h.reach.tick();
  assert.deepEqual(h.planned().map(([n]) => n), [1, 2, 3]);
  assert.deepEqual(h.days().map((d) => [d.day, d.dry]), [['2026-12-11', 1]]);
  assert.match(h.noteCalls[0].key, /^reach-dry:2026-12-11:\d+$/);
  assert.equal(h.noteCalls[0].dry, true);
  // A second dry run re-plans: the first dry list's rows are expired, never left planned twice.
  h.reach.requestDry();
  await h.reach.tick();
  assert.equal(h.noteCalls.length, 2);
  assert.deepEqual(h.planned().map(([n]) => n), [1, 2, 3]);
  assert.equal(h.rows().filter((r) => r.status === 'planned').length, 3);
  // Saturday: the dry rows of Friday expire at the day's end and the real list takes the same people.
  h.team.setSetting('reach_enabled', '1');
  h.at(SAT_0900);
  await h.reach.tick();
  assert.deepEqual(h.days().map((d) => [d.day, d.status, d.dry]), [['2026-12-11', 'done', 1], ['2026-12-12', 'planned', 0]]);
  assert.deepEqual(h.planned(), [[1, phone(1)], [2, phone(2)], [3, phone(3)]]);
  assert.ok(h.rows().every((r) => r.plan_day === '2026-12-12'));
  // A dry run on a day whose real list exists is refused.
  assert.match(h.reach.requestDry(), /already/i);
  await h.reach.tick();
  assert.equal(h.noteCalls.length, 3);
});

test('a dry run the same morning is replaced by the real list at 08:30', async () => {
  const h = harness({ at: riyadh(12, 7) });
  h.reach.requestDry();
  await h.reach.tick();
  assert.deepEqual(h.days().map((d) => [d.status, d.dry]), [['planned', 1]]);
  h.at(riyadh(12, 8, 31));
  await h.reach.tick();
  assert.deepEqual(h.days().map((d) => [d.status, d.dry]), [['planned', 0]]);
  assert.equal(h.planned().length, 3);
  assert.equal(h.rows().length, 3, 'the same three people, planned for real');
  assert.equal(h.noteCalls.at(-1).key, 'reach:2026-12-12');
});

test('ten at most: the best scores first, sellers after every matched buyer, unmatched and unknown never', async () => {
  const cands = Array.from({ length: 16 }, (_, i) => cand(i + 1));
  const needs = {};
  cands.forEach((c, i) => {
    if (i < 3) needs[c.phone] = seller();
    else if (i < 5) needs[c.phone] = buyer({ districts: [], bedsMin: null }); // a lower score: no district, no beds
    else if (i < 13) needs[c.phone] = buyer();
    else if (i === 13) needs[c.phone] = buyer({ budgetMax: 500_000 }); // nothing at that price
    else if (i === 14) needs[c.phone] = buyer({ intent: 'unknown' });
    else needs[c.phone] = null; // the model could not read it
  });
  const h = harness({ cands, needs });
  await h.reach.tick();
  const list = h.rows().filter((r) => r.status === 'planned');
  assert.equal(list.length, 10);
  assert.deepEqual(list.map((r) => r.phone_e164), [6, 7, 8, 9, 10, 11, 12, 13, 4, 5].map(phone), 'full matches (newest first), then the weaker ones');
  const h2 = harness({ cands: cands.slice(0, 5), needs });
  await h2.reach.tick();
  assert.deepEqual(h2.rows().map((r) => [r.item_no, r.phone_e164, r.intent, r.best_listing]),
    [[1, phone(4), 'buy', 'BONA-T01'], [2, phone(5), 'buy', 'BONA-T01'], [3, phone(1), 'sell', null], [4, phone(2), 'sell', null], [5, phone(3), 'sell', null]]);
});

test('exclusions: team, never-list, the owner, the instance, a Bona lead or inbox chat by number, jid or lid; 05 and 966 are one person', async () => {
  const cands = Array.from({ length: 12 }, (_, i) => cand(i + 1));
  cands.push(cand(13, { phone: phone(1) })); // TK twice: one person
  cands.push(cand(14, { phone: OWNER }));
  cands.push(cand(15, { phone: SELF }));
  const h = harness({ cands, lids: { [phone(7)]: '111111111111111@lid', [phone(8)]: '222222222222222@lid', [phone(12)]: '333333333333333@lid' } });
  h.team.addUser({ name: 'Staff One', phone: phone(2) });
  h.team.addNever({ phone: `0${phone(3).slice(3)}` }); // added as 05…: the same person
  h.store.insertLead({ lead_id: 'L-4', created: 1, updated: 1, phone_e164: phone(4) });
  h.store.insertLead({ lead_id: 'L-5', created: 1, updated: 1, wa_jid: `${phone(5)}@s.whatsapp.net` });
  h.store.db.prepare("INSERT INTO inbox_candidates (cand_id, phone_e164, first_ts, last_ts, updated) VALUES ('C-6', ?, 1, 1, 1)").run(phone(6));
  h.store.insertLead({ lead_id: 'L-7', created: 1, updated: 1, wa_lid: '111111111111111@lid' }); // known only by the lid WhatsApp gives phone 7
  h.store.db.prepare("INSERT INTO inbox_candidates (cand_id, lid, first_ts, last_ts, updated) VALUES ('C-8', '222222222222222@lid', 1, 1, 1)").run();
  h.store.db.prepare("UPDATE users SET wa_lid = '333333333333333@lid' WHERE phone_e164 = ?").run(phone(2)); // phone 12 is staff's other number
  await h.reach.tick();
  assert.deepEqual(h.planned().map(([, p]) => p), [1, 9, 10, 11].map(phone));
  assert.equal(h.rows().find((r) => r.phone_e164 === phone(1)).tk_id, 'tk-1', 'one row per person: the newest contact');
  for (const p of [OWNER, SELF, phone(2), phone(3), phone(4), phone(5), phone(6)]) assert.ok(!h.checks.flat().includes(p), `${p} is never even looked up`);
});

test('a contact is written once ever: sent, sending, skipped and vetoed are never planned again; expired is', async () => {
  const cands = Array.from({ length: 6 }, (_, i) => cand(i + 1));
  const h = harness({ cands });
  const put = h.store.db.prepare("INSERT INTO reach_contacts (phone_e164, status, plan_day, item_no, created, updated) VALUES (?, ?, '2026-12-01', ?, 1, 1)");
  ['sent', 'sending', 'skipped', 'vetoed', 'opted_out', 'expired'].forEach((st, i) => put.run(phone(i + 1), st, i + 1));
  await h.reach.tick();
  assert.deepEqual(h.planned(), [[1, phone(6)]]);
  const status = (p) => h.rows().find((r) => r.phone_e164 === p).status;
  assert.deepEqual([1, 2, 3, 4, 5].map((i) => status(phone(i))), ['sent', 'sending', 'skipped', 'vetoed', 'opted_out']);
});

test('the planner itself never moves a row past planning back: a row that went to sending between the read and the write is left alone', async () => {
  const h = harness({ cands: [cand(1), cand(2)] });
  // Simulate PR 2 claiming phone 1 after the planner read it: the upsert only takes expired rows, and the trigger backs it.
  const orig = h.store.transaction;
  let once = true;
  h.store.transaction = (fn, opts) => {
    if (once) {
      once = false;
      h.store.db.prepare("INSERT INTO reach_contacts (phone_e164, status, created, updated) VALUES (?, 'sending', 1, 1)").run(phone(1));
    }
    return orig(fn, opts);
  };
  await h.reach.tick();
  assert.equal(h.rows().find((r) => r.phone_e164 === phone(1)).status, 'sending');
  assert.deepEqual(h.planned(), [[1, phone(2)]], 'numbered without the gap');
});

test('whatsappNumbers: ten a call, a number not on WhatsApp is dropped for the day only and the list refilled; two calls at most; the lid is kept', async () => {
  const cands = Array.from({ length: 25 }, (_, i) => cand(i + 1));
  const h = harness({ cands, off: [phone(2), phone(5), phone(11), phone(12), phone(13), phone(14), phone(15), phone(16), phone(17), phone(18), phone(19), phone(20)], lids: { [phone(1)]: '444444444444444@lid' } });
  await h.reach.tick();
  assert.equal(h.checks.length, 2);
  assert.deepEqual(h.checks[0], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(phone));
  assert.deepEqual(h.checks[1], [11, 12, 13, 14, 15, 16, 17, 18, 19, 20].map(phone), 'a refill asks for ten again, never more');
  assert.deepEqual(h.planned().map(([, p]) => p), [1, 3, 4, 6, 7, 8, 9, 10].map(phone), 'two calls used: eight today, not ten');
  assert.equal(h.rows().find((r) => r.phone_e164 === phone(1)).lid, '444444444444444@lid');
  assert.equal(h.rows().find((r) => r.phone_e164 === phone(2)), undefined, 'not written: tomorrow may find it on WhatsApp');
  const h2 = harness({ cands: cands.slice(0, 12), off: [phone(3)] });
  await h2.reach.tick();
  assert.deepEqual(h2.checks.map((c) => c.length), [10, 2], 'the refill asks for the next ones, up to ten');
  assert.equal(h2.planned().length, 10);
});

test('fail closed: TK unreadable or the WhatsApp check failing makes no list that day, one alert, and no retry until tomorrow', async () => {
  const h = harness({ tkFail: new TkSourceError('http', 'TK view: HTTP 401', 401) });
  await h.reach.tick();
  h.at(SAT_0900 + 10 * MIN);
  await h.reach.tick();
  assert.equal(h.tkCalls.length, 1, 'no retry the same day');
  assert.deepEqual(h.rows(), []);
  assert.deepEqual(h.days(), []);
  assert.deepEqual(h.alerts, [['reach', { step: 'tk', code: 'http' }]]);
  h.at(riyadh(13, 9));
  await h.reach.tick();
  assert.equal(h.tkCalls.length, 2, 'the next day tries again');
  const w = harness({ checkFail: new Error('connection closed') });
  await w.reach.tick();
  assert.deepEqual(w.rows(), []);
  assert.deepEqual(w.alerts, [['reach', { step: 'whatsapp', code: 'error' }]]);
  const thrown = harness({ tkFail: new TypeError('boom') });
  await thrown.reach.tick();
  assert.deepEqual(thrown.alerts, [['reach', { step: 'tk', code: 'error' }]], 'an unexpected throw is a failure too, never an escape');
});

test('the tick never throws, and nothing at all happens when there is no one to write to', async () => {
  const h = harness({ cands: [] });
  await h.reach.tick();
  assert.deepEqual(h.days().map((d) => [d.status, d.note_id]), [['done', null]], 'the day is planned once, with no note');
  assert.equal(h.noteCalls.length, 0);
  const broken = harness();
  broken.store.db.exec('DROP TABLE reach_days');
  await broken.reach.tick(); // resolves
  assert.ok(broken.logs.some((e) => e.evt === 'reach.failed'));
});

test('the day\'s end: planned rows expire and the day is done; an expired person can be planned again', async () => {
  const h = harness({ cands: [cand(1)] });
  await h.reach.tick();
  h.at(riyadh(13, 0, 1));
  await h.reach.tick();
  assert.deepEqual(h.rows().map((r) => [r.phone_e164, r.status]), [[phone(1), 'expired']]);
  assert.deepEqual(h.days().map((d) => d.status), ['done']);
  h.at(riyadh(13, 9));
  await h.reach.tick();
  assert.deepEqual(h.planned(), [[1, phone(1)]]);
});

test('#dana reach skip and stop act on today\'s list; status reads it', async () => {
  const h = harness({ cands: Array.from({ length: 5 }, (_, i) => cand(i + 1)) });
  assert.match(h.reach.statusText(), /Bona Reach: ON/);
  assert.match(h.reach.statusText(), /no list yet/i);
  await h.reach.tick();
  assert.match(h.reach.skip([3, 5, 9]), /Skipped: 3, 5\.[\s\S]*Not on today's list: 9/);
  const status = (p) => h.rows().find((r) => r.phone_e164 === p).status;
  assert.deepEqual([1, 2, 3, 4, 5].map((i) => status(phone(i))), ['planned', 'planned', 'skipped', 'planned', 'skipped']);
  assert.match(h.reach.statusText(), /3 of 5 still planned/);
  assert.match(h.reach.stop(), /stopped/i);
  assert.deepEqual([1, 2, 3, 4, 5].map((i) => status(phone(i))), ['expired', 'expired', 'skipped', 'expired', 'skipped'], 'the day is stopped, its people are not lost');
  assert.deepEqual(h.days().map((d) => d.status), ['vetoed']);
  assert.match(h.reach.skip([1]), /Not on today's list: 1/);
  h.at(SAT_0900 + HOUR);
  await h.reach.tick();
  assert.equal(h.tkCalls.length, 1, 'a stopped day is not planned again');
  // The next day the expired ones come back; the skipped ones never.
  h.at(riyadh(13, 9));
  await h.reach.tick();
  assert.deepEqual(h.planned().map(([, p]) => p), [1, 2, 4].map(phone));
});

test('the note: one line per person, the veto line, DRY RUN on a dry list; rendered at send time by the ledger, so a skip shows', async () => {
  const cands = [cand(1, { firstName: 'Ahmed' }), cand(2, { firstName: null }), cand(3, { firstName: 'Sara' })];
  const needs = { [phone(1)]: buyer(), [phone(2)]: buyer({ kinds: ['land'], districts: ['الخالدية'], budgetMin: 1_500_000, budgetMax: 2_500_000, bedsMin: null }), [phone(3)]: seller() };
  const h = harness({ cands, needs, ledger: true });
  await h.reach.tick();
  h.reach.skip([2]);
  await h.notes.tick();
  assert.equal(h.sent.length, 1);
  const lines = h.sent[0].split('\n');
  assert.equal(lines[0], HEADERS.alert, 'the poller knows its own note by this header');
  assert.match(lines[1], /^Bona Reach, Sat 12 Dec: 3 old TK leads$/);
  assert.match(lines[2], /^1\. Ahmed - buy house, Al Shati, <= 3\.5M -> BONA-T01 \(\d{2,3}\)$/);
  assert.match(lines[3], /^2\. \(no name\) - buy land, الخالدية, 1\.5M-2\.5M -> BONA-T02 \(\d{2,3}\) \(skipped\)$/);
  assert.equal(lines[4], '3. Sara - sell house, Obhur');
  assert.equal(lines[5], VETO_LINE);
  assert.equal(VETO_LINE, 'Sends start 2 h after this note, one at a time. Veto: #dana reach skip 3 7 / #dana reach stop.');
  // The day is noted once WhatsApp took the note: PR 2 releases from that moment, never before.
  await h.reach.tick();
  const d = h.days()[0];
  assert.equal(d.status, 'noted');
  assert.ok(Number.isFinite(d.noted_ts));
  assert.equal(d.release_ts, null, 'PR 1 releases nothing');

  const dry = harness({ cands, needs, ledger: true, at: riyadh(11, 20), on: false });
  dry.reach.requestDry();
  await dry.reach.tick();
  await dry.notes.tick();
  assert.match(dry.sent[0], /^\*Bona — alert\*\nBona Reach DRY RUN, Fri 11 Dec: 3 old TK leads\n/);
  assert.match(dry.sent[0], /\nDRY RUN, nothing will be sent\.$/);
  assert.doesNotMatch(dry.sent[0], /Sends start/);
});

test('a dry note that has not gone when the real list replaces it is dropped, never sent stale; an empty dry run still answers', async () => {
  const h = harness({ ledger: true, at: riyadh(12, 8, 20) });
  h.reach.requestDry();
  await h.reach.tick();
  h.at(riyadh(12, 8, 30));
  await h.reach.tick();
  await h.notes.tick();
  assert.equal(h.sent.length, 1);
  assert.doesNotMatch(h.sent[0], /DRY RUN/);
  const empty = harness({ ledger: true, cands: [], on: false, at: riyadh(11, 20) });
  empty.reach.requestDry();
  await empty.reach.tick();
  await empty.notes.tick();
  assert.match(empty.sent[0], /DRY RUN[\s\S]*no one fits/i);
});

test('the note text helpers: budgets in M and K, the line clipped, no control characters', () => {
  assert.equal(budgetText({ budgetMax: 3_500_000 }), '<= 3.5M');
  assert.equal(budgetText({ budgetMin: 800_000 }), '>= 800K');
  assert.equal(budgetText({ budgetMin: 1_000_000, budgetMax: 2_000_000 }), '1M-2M');
  // 11 Dec dry run: a 1,450,000 budget read '<= 1.5M' (rounded up past the budget). Up to three decimals now.
  assert.equal(budgetText({ budgetMax: 1_450_000 }), '<= 1.45M');
  assert.equal(budgetText({ budgetMax: 12_500_000 }), '<= 12.5M');
  assert.equal(budgetText({ budgetMin: 7_150_000 }), '>= 7.15M');
  // Codex r1 P3: never past the cap by rounding, never '1000K'.
  assert.equal(budgetText({ budgetMax: 1_005_000 }), '<= 1.005M');
  assert.equal(budgetText({ budgetMax: 999_999 }), '<= 999K');
  // Codex r2 P3: a cap is rounded down and a floor up (never a wider budget than the one read).
  assert.equal(budgetText({ budgetMax: 1_005_500 }), '<= 1.005M');
  assert.equal(budgetText({ budgetMin: 1_005_500 }), '>= 1.006M');
  assert.equal(budgetText({ budgetMin: 999_001 }), '>= 1M');
  assert.equal(budgetText({ budgetMax: 999_400 }), '<= 999K');
  // Claude r1 P3: 1,455,000 was '1.46M' (past the cap); a narrow range keeps both ends apart.
  assert.equal(budgetText({ budgetMax: 1_455_000 }), '<= 1.455M');
  assert.equal(budgetText({ budgetMin: 1_450_000, budgetMax: 1_454_000 }), '1.45M-1.454M');
  assert.equal(budgetText({}), '');
  const text = reachListText({ day: '2026-12-12', dry: false, rows: [{ item_no: 1, first_name: 'A\u0000‮B', intent: 'buy', need: JSON.stringify(buyer({ districts: ['x'.repeat(100)] })), best_listing: 'BONA-T01', score: 90, status: 'planned' }] });
  assert.doesNotMatch(text, /[\u0000‮]/);
  assert.match(text.split('\n')[1], /^1\. A B - buy house, x{30}, <= 3\.5M -> BONA-T01 \(90\)$/);
});

test('the reach alert: a fixed sentence per step with only a known code, once a Riyadh day per step', async () => {
  const h = harness({ ledger: true });
  assert.equal(h.notes.alert('reach', { step: 'tk', code: 'http' }).queued, true);
  assert.equal(h.notes.alert('reach', { step: 'tk', code: 'timeout' }).queued, false, 'once a day');
  assert.equal(h.notes.alert('reach', { step: 'whatsapp', code: 'Bearer abc 966500000101' }).queued, true);
  await h.notes.tick();
  assert.equal(h.sent.length, 1, 'the two went as one message');
  assert.match(h.sent[0], /^\*Bona — alert\*\nBona Reach could not read TK's lead list \(code: http\)\. No list today; it tries again tomorrow\./);
  assert.match(h.sent[0], /Bona Reach could not check today's numbers on WhatsApp\. No list today/);
  assert.doesNotMatch(h.sent[0], /Bearer|966500000101/);
  // Without the ledger (today's stub) no list is queued, and the planner says so in the journal only.
  const { createOwnerNotes: stubOf } = await import('../lib/owner-notes.mjs');
  assert.deepEqual(stubOf({}).reachList({ day: '2026-12-12', key: 'reach:2026-12-12' }), { queued: false, reason: 'no_ledger', noteId: null });
});

test('an unexpected failure inside a plan (not TK, not WhatsApp) fails closed too: one alert (step plan), no list, not tried again that day', async () => {
  const h = harness({ needFail: new RangeError('boom 966500000101') });
  await h.reach.tick();
  assert.deepEqual(h.alerts, [['reach', { step: 'plan', code: 'error' }]]);
  assert.deepEqual(h.days(), []);
  assert.deepEqual(h.rows(), []);
  assert.ok(h.logs.some((e) => e.evt === 'reach.failed' && e.error === 'RangeError'));
  assert.doesNotMatch(JSON.stringify(h.logs), /966500000101|boom/);
  h.at(SAT_0900 + 60_000);
  await h.reach.tick();
  assert.equal(h.tkCalls.length, 1, 'not every minute');
  assert.match(h.reach.statusText(), /no list \(the plan failed: error\)/i);
  const l = harness({ ledger: true });
  assert.equal(l.notes.alert('reach', { step: 'plan', code: 'error' }).queued, true);
  await l.notes.tick();
  assert.match(l.sent[0], /Bona Reach could not make today's list \(code: error\)\. No list today; it tries again tomorrow\./);
});

/* ---------------- PR 133 review round 1 (Codex P0/P1, Claude P3) ---------------- */

test('Codex r1 P1: #dana reach stop or off while a plan is out (here the WhatsApp check) writes nothing and queues no note', async () => {
  for (const act of ['stop', 'off', 'stop-dry']) {
    let release;
    const gate = new Promise((r) => { release = r; });
    const h = harness({ checkWait: () => gate, on: act !== 'stop-dry' });
    if (act === 'stop-dry') h.reach.requestDry();
    const run = h.reach.tick();
    await new Promise((r) => setImmediate(r));
    assert.equal(h.checks.length, 1, `${act}: the check is out`);
    if (act === 'off') h.team.setSetting('reach_enabled', '0');
    else assert.match(h.reach.stop(), /stopped/i, act);
    release();
    await run;
    assert.deepEqual(h.rows(), [], act);
    assert.equal(h.noteCalls.length, 0, act);
    assert.deepEqual(h.days().map((d) => [d.status, d.dry]), act === 'off' ? [] : [['vetoed', 0]], act);
    h.at(SAT_0900 + 5 * MIN);
    await h.reach.tick();
    assert.deepEqual(h.rows(), [], `${act}: nothing later the same day`);
    assert.equal(h.tkCalls.length, 1, act);
  }
  // A stop before any list: the day is stopped; a dry run then says so instead of planning.
  const early = harness({ at: riyadh(12, 7) });
  assert.match(early.reach.stop(), /stopped/i);
  assert.match(early.reach.requestDry(), /stopped/i);
  early.at(SAT_0900);
  await early.reach.tick();
  assert.equal(early.tkCalls.length, 0, 'a stopped day is never planned');
  // Codex r2 P1: a stop on a dry list stops the day too ("nothing today"): no real list at 08:30.
  const dry = harness({ at: riyadh(12, 7) });
  dry.reach.requestDry();
  await dry.reach.tick();
  assert.match(dry.reach.stop(), /stopped/i);
  assert.deepEqual(dry.days().map((d) => [d.status, d.dry]), [['vetoed', 0]]);
  assert.deepEqual(dry.planned(), []);
  dry.at(SAT_0900);
  await dry.reach.tick();
  assert.deepEqual(dry.days().map((d) => [d.status, d.dry]), [['vetoed', 0]]);
  assert.deepEqual(dry.planned(), []);
  assert.equal(dry.tkCalls.length, 1, 'only the dry run read TK');
  assert.match(dry.reach.requestDry(), /stopped/i);
});

test('Codex r2 P1: a dry list, then the real plan in flight, then #dana reach stop: no real rows and no note, at this tick or the next', async () => {
  let gate = null;
  let release = null;
  const h = harness({ at: riyadh(12, 7), checkWait: () => gate });
  h.reach.requestDry();
  await h.reach.tick();
  assert.equal(h.planned().length, 3);
  assert.equal(h.noteCalls.length, 1, 'the dry note');
  h.at(SAT_0900);
  gate = new Promise((r) => { release = r; });
  const run = h.reach.tick();
  await new Promise((r) => setImmediate(r));
  assert.equal(h.checks.length, 2, 'the real plan\'s check is out');
  assert.match(h.reach.stop(), /stopped/i);
  release();
  await run;
  assert.deepEqual(h.planned(), []);
  assert.equal(h.noteCalls.length, 1, 'no real note');
  assert.deepEqual(h.days().map((d) => [d.status, d.dry]), [['vetoed', 0]]);
  h.at(SAT_0900 + MIN);
  await h.reach.tick();
  assert.deepEqual(h.planned(), []);
  assert.equal(h.noteCalls.length, 1);
  assert.equal(h.tkCalls.length, 2, 'a stopped day is never planned again');
  assert.match(h.reach.requestDry(), /today is stopped/i);
  assert.match(h.reach.stop(), /already stopped/i);
});


test('Codex r1 P1: the exclusions are read again inside the write: a person who became known while the plan ran is left out', async () => {
  let h = null;
  h = harness({
    cands: Array.from({ length: 5 }, (_, i) => cand(i + 1)),
    lids: { [phone(4)]: '444444444444444@lid' },
    checkWait: async () => {
      h.store.insertLead({ lead_id: 'L-1', created: 1, updated: 1, phone_e164: phone(1) });
      h.team.addNever({ phone: phone(2) });
      h.store.db.prepare("INSERT INTO reach_contacts (phone_e164, status, created, updated) VALUES (?, 'sending', 1, 1)").run(phone(3));
      h.store.insertLead({ lead_id: 'L-4', created: 1, updated: 1, wa_lid: '444444444444444@lid' });
    },
  });
  await h.reach.tick();
  assert.deepEqual(h.planned(), [[1, phone(5)]]);
  assert.equal(h.rows().find((r) => r.phone_e164 === phone(3)).status, 'sending');
});

test('Claude r1 P3: a day where every need read failed is one alert (step need), not a silent empty day; no calls at all stays a quiet empty day', async () => {
  const h = harness({ needs: {}, needStats: { calls: 3, failed: 3, hits: 0, capped: 0, stopped: 'quota' } });
  await h.reach.tick();
  assert.deepEqual(h.alerts, [['reach', { step: 'need', code: 'quota' }]]);
  assert.deepEqual(h.days(), []);
  assert.equal(h.noteCalls.length, 0);
  h.at(SAT_0900 + 5 * MIN);
  await h.reach.tick();
  assert.equal(h.tkCalls.length, 1, 'not again today');
  const quiet = harness({ needs: {}, needStats: { calls: 0, failed: 0, hits: 0, capped: 3, stopped: null } });
  await quiet.reach.tick();
  assert.deepEqual(quiet.alerts, []);
  assert.deepEqual(quiet.days().map((d) => d.status), ['done']);
  const l = harness({ ledger: true });
  l.notes.alert('reach', { step: 'need', code: 'quota' });
  await l.notes.tick();
  assert.match(l.sent[0], /Bona Reach could not read the old enquiries \(code: quota\)\. No list today; it tries again tomorrow\./);
});

test('Claude r1 P3: a failed dry run has its own alert (never the real day\'s key) and does not say it tries again tomorrow; no owner text says PR 2', async () => {
  const d = harness({ on: false, tkFail: new TkSourceError('http', 'TK view: HTTP 401', 401) });
  d.reach.requestDry();
  await d.reach.tick();
  assert.deepEqual(d.alerts, [['reach', { step: 'tk', code: 'http', dry: true }]]);
  const l = harness({ ledger: true });
  assert.equal(l.notes.alert('reach', { step: 'tk', code: 'http', dry: true }).queued, true);
  l.at(SAT_0900 + MIN);
  assert.equal(l.notes.alert('reach', { step: 'tk', code: 'http', dry: true }).queued, true, 'each dry run its own');
  assert.equal(l.notes.alert('reach', { step: 'tk', code: 'http' }).queued, true, 'the real day\'s alert is still free');
  await l.notes.tick();
  const all = l.sent.join('\n');
  assert.match(all, /Bona Reach dry run: could not read TK's lead list \(code: http\)\. No dry list\./);
  assert.equal((all.match(/tries again tomorrow/g) ?? []).length, 1, 'only the real day says it');
  const h = harness();
  await h.reach.tick();
  assert.doesNotMatch(h.reach.statusText(), /PR ?\d/);
  assert.doesNotMatch(VETO_LINE, /PR ?\d/);
});
