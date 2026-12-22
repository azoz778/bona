import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateEvent, cleanAttrIds, recordEvent, EVENT_NAMES, SERVER_EVENT_NAMES, MAX_BODY_BYTES, MAX_PROPS_BYTES,
  pruneOld, EVENTS_KEEP_MS, FANOUT_KEEP_MS, AUDIT_KEEP_MS, PRUNE_BATCH, PRUNE_MAX_BATCHES,
} from '../lib/events.mjs';
import { openDb } from '../lib/db.mjs';

const NOW = 1757150000000;
const ANON = '9f1c'.repeat(8);
const touch = (over = {}) => ({
  ts: NOW - 10_000, landing: '/properties/bona-w003/', referrer: 'https://l.instagram.com/',
  utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'villas_sep', utm_content: 'reels', utm_term: null, utm_id: '1203',
  click_ids: { fbclid: 'IwAR1' }, ...over,
});
const sample = (over = {}) => ({
  v: 1, event_id: 'mf3k2a1b-9c4e7f21', ts: NOW, event: 'whatsapp_click',
  anon_id: ANON, session_id: 'mf3k2a-7b1c', ref: 'K7Q2XR', page: '/properties/bona-w003/', locale: 'en',
  listing_id: 'BONA-W003', props: { cta: 'listing_whatsapp', href: 'https://wa.me/966593296933' },
  attr: { first: touch(), last: touch({ ts: NOW - 1000 }), fbp: 'fb.1.1.2', fbc: 'fb.1.3.IwAR1', ga: { client_id: '123.456', session_id: '1757149000' }, scid: null, ttp: null },
  consent: { analytics: true, ads: true },
  ...over,
});

test('the taxonomy is split between what a browser may send and what only the server writes', () => {
  assert.deepEqual(EVENT_NAMES, ['page_view', 'listing_view', 'gallery_open', 'tour_open', 'video_play', 'brochure_download', 'whatsapp_click', 'call_click', 'form_submit', 'consent_update', 'concierge_open', 'map_click', 'enquiry_open']);
  assert.deepEqual(SERVER_EVENT_NAMES, ['concierge_chat_start', 'concierge_call_start', 'concierge_webcall_start', 'lead_created', 'lead_stage']);
  assert.equal(MAX_BODY_BYTES, 8 * 1024);
  assert.equal(MAX_PROPS_BYTES, 2 * 1024);
});

test('the C1 sample validates and comes back normalised', () => {
  const r = validateEvent(sample(), { now: NOW });
  assert.equal(r.ok, true);
  const e = r.event;
  assert.equal(e.event, 'whatsapp_click');
  assert.equal(e.event_id, 'mf3k2a1b-9c4e7f21');
  assert.equal(e.ts, NOW);
  assert.equal(e.anon_id, ANON);
  assert.equal(e.session_id, 'mf3k2a-7b1c');
  assert.equal(e.ref, 'K7Q2XR');
  assert.equal(e.listing_id, 'BONA-W003');
  assert.equal(e.page, '/properties/bona-w003/');
  assert.equal(e.locale, 'en');
  assert.deepEqual(e.props, { cta: 'listing_whatsapp' });
  assert.equal(e.attr.first.utm_campaign, 'villas_sep');
  assert.deepEqual(e.attr.first.click_ids, { fbclid: 'IwAR1' });
  assert.equal(e.attr.last.ts, NOW - 1000);
  assert.deepEqual(e.attr.ga, { client_id: '123.456', session_id: '1757149000' });
  assert.equal(e.attr.scid, null);
  assert.deepEqual(e.consent, { analytics: true, ads: true });
});

test('every browser event name is accepted, every server-only name is refused', () => {
  for (const name of EVENT_NAMES) assert.equal(validateEvent(sample({ event: name }), { now: NOW }).ok, true, name);
  for (const name of SERVER_EVENT_NAMES) {
    const r = validateEvent(sample({ event: name }), { now: NOW });
    assert.equal(r.ok, false, name);
    assert.equal(r.error, 'bad_event');
    assert.equal(r.reason, 'server_only');
  }
  assert.equal(validateEvent(sample({ event: 'purchase' }), { now: NOW }).ok, false);
  assert.equal(validateEvent(sample({ event: '' }), { now: NOW }).ok, false);
});

test('each id has to match its shape', () => {
  const bad = (over) => assert.equal(validateEvent(sample(over), { now: NOW }).ok, false, JSON.stringify(over));
  bad({ anon_id: 'ABC' });
  bad({ anon_id: 'g'.repeat(32) });
  bad({ anon_id: undefined });
  bad({ session_id: 'ab' });
  bad({ session_id: 'a'.repeat(25) });
  bad({ session_id: 'UPPER-1' });
  bad({ ref: 'K7Q2XRZZ' });
  bad({ ref: '0O1I' });
  bad({ event_id: 'short' });
  bad({ event_id: 'a'.repeat(41) });
  bad({ listing_id: 'TK-001' });
  bad({ listing_id: 'BONA-W0003' });
  bad({ v: 2 });
  assert.equal(validateEvent(null, { now: NOW }).ok, false);
  assert.equal(validateEvent([], { now: NOW }).ok, false);
  assert.equal(validateEvent('str', { now: NOW }).ok, false);
  // …and the optional ones may be absent or null.
  const r = validateEvent(sample({ ref: null, listing_id: null, page: undefined, locale: undefined, props: undefined, attr: undefined, consent: undefined, v: undefined }), { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.event.ref, null);
  assert.equal(r.event.listing_id, null);
  assert.equal(r.event.page, null);
  assert.equal(r.event.locale, 'en');
  assert.deepEqual(r.event.props, {});
  assert.deepEqual(r.event.consent, { analytics: false, ads: false });
  assert.equal(r.event.attr.first, null);
  assert.equal(validateEvent(sample({ ref: 'k7q2xr', listing_id: 'bona-w003' }), { now: NOW }).event.ref, 'K7Q2XR', 'lower case is folded, not refused');
  assert.equal(validateEvent(sample({ ref: 'k7q2xr', listing_id: 'bona-w003' }), { now: NOW }).event.listing_id, 'BONA-W003');
});

test('strings are capped, unknown keys are dropped, consent is coerced', () => {
  const r = validateEvent(sample({
    page: `/${'x'.repeat(500)}`, locale: 'ar-SA', evil: 'x', consent: { analytics: 'yes', ads: 0, other: true },
    props: { cta: 'x'.repeat(500), n: 3, b: false, z: null, nested: { a: 1 }, arr: [1], fn: 'y' },
    attr: { first: touch({ utm_source: 'u'.repeat(400), evil: 1, click_ids: { fbclid: 'f', 'bad key!': 'x', gclid: '' } }), last: 'nope', fbp: 42, ga: { client_id: 'c', extra: 1 }, evil: 1 },
  }), { now: NOW });
  assert.equal(r.ok, true);
  const e = r.event;
  assert.equal(e.page.length, 300);
  assert.equal(e.locale, 'ar');
  assert.equal('evil' in e, false);
  assert.deepEqual(e.consent, { analytics: true, ads: false });
  assert.deepEqual(e.props, { cta: 'x'.repeat(300), n: 3, b: false, z: null, fn: 'y' });
  assert.equal(e.attr.first.utm_source.length, 300);
  assert.equal('evil' in e.attr.first, false);
  assert.deepEqual(e.attr.first.click_ids, { fbclid: 'f' });
  assert.equal(e.attr.last, null, 'a touch that is not an object is dropped');
  assert.equal(e.attr.fbp, null, 'a non-string id is dropped');
  assert.deepEqual(e.attr.ga, { client_id: 'c', session_id: null });
  assert.equal('evil' in e.attr, false);
});

test('props over 2 KB serialised are refused', () => {
  const r = validateEvent(sample({ props: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, 'v'.repeat(200)])) }), { now: NOW });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'props_too_large');
});

test('a timestamp far from now is replaced by now', () => {
  assert.equal(validateEvent(sample({ ts: NOW - 6 * 86_400_000 }), { now: NOW }).event.ts, NOW - 6 * 86_400_000);
  assert.equal(validateEvent(sample({ ts: NOW - 8 * 86_400_000 }), { now: NOW }).event.ts, NOW);
  assert.equal(validateEvent(sample({ ts: NOW + 8 * 86_400_000 }), { now: NOW }).event.ts, NOW);
  assert.equal(validateEvent(sample({ ts: 'yesterday' }), { now: NOW }).event.ts, NOW);
  assert.equal(validateEvent(sample({ ts: undefined }), { now: NOW }).event.ts, NOW);
});

test('cleanAttrIds keeps what matches and silently drops the rest', () => {
  assert.deepEqual(cleanAttrIds({ anon_id: ANON, session_id: 'mf3k2a-7b1c', ref: 'k7q2xr', listing_id: 'BONA-W003', evil: 1 }), { anon_id: ANON, session_id: 'mf3k2a-7b1c', ref: 'K7Q2XR', listing_id: 'BONA-W003' });
  assert.deepEqual(cleanAttrIds({ anon_id: 'nope', session_id: 42, ref: 'K7Q2XRZZ', listing_id: 'TK-1' }), { anon_id: null, session_id: null, ref: null, listing_id: null });
  assert.deepEqual(cleanAttrIds(null), { anon_id: null, session_id: null, ref: null, listing_id: null });
  assert.deepEqual(cleanAttrIds('x'), { anon_id: null, session_id: null, ref: null, listing_id: null });
});

test('recordEvent upserts the session, stores the event with the server context, and queues the fan-out for a WhatsApp click', () => {
  const db = openDb(':memory:');
  const server = { ip: '203.0.113.9', ua: 'Mozilla/5.0', country: 'SA', received: NOW + 5 };
  const view = validateEvent(sample({ event: 'page_view', event_id: 'mf3k2a1b-view0001', ts: NOW - 5000, consent: { analytics: false, ads: false } }), { now: NOW }).event;
  assert.deepEqual(recordEvent(db, view, server), { inserted: true });
  const click = validateEvent(sample(), { now: NOW }).event;
  assert.deepEqual(recordEvent(db, click, server), { inserted: true });
  assert.deepEqual(recordEvent(db, click, server), { inserted: false }, 'a keepalive retry does not double count');

  const s = db.getSession('mf3k2a-7b1c');
  assert.equal(s.anon_id, ANON);
  assert.equal(s.ref, 'K7Q2XR');
  assert.equal(s.pages, 1, 'only page views count as pages');
  assert.equal(s.started, NOW - 5000);
  assert.equal(s.last_seen, NOW);
  assert.equal(s.first_touch.utm_campaign, 'villas_sep');
  assert.equal(s.last_touch.ts, NOW - 1000);
  assert.equal(s.fbp, 'fb.1.1.2');
  assert.equal(s.ga_client_id, '123.456');
  assert.equal(s.ip, '203.0.113.9');
  assert.equal(s.ua, 'Mozilla/5.0');
  assert.equal(s.country, 'SA');
  assert.equal(s.consent_ads, 1, 'consent moved to granted on the later event');
  assert.equal(s.locale, 'en');

  const rows = db.eventsForSession('mf3k2a-7b1c');
  assert.deepEqual(rows.map((r) => r.name), ['page_view', 'whatsapp_click']);
  assert.equal(rows[1].event_id, 'mf3k2a1b-9c4e7f21');
  assert.equal(rows[1].listing_id, 'BONA-W003');
  assert.equal(rows[1].path, '/properties/bona-w003/');
  assert.deepEqual(rows[1].props, { cta: 'listing_whatsapp', _consent_ads: true, _consent_analytics: true });
  assert.equal(rows[1].src_first.utm_campaign, 'villas_sep');
  assert.equal(rows[1].src_last.ts, NOW - 1000);
  assert.equal(rows[1].ip, '203.0.113.9');
  assert.equal(rows[1].country, 'SA');
  assert.equal(rows[1].lead_id, null);

  assert.deepEqual(
    db.dueFanout(NOW + 5).map((f) => [f.event_id, f.dest]),
    [['mf3k2a1b-9c4e7f21', 'meta'], ['mf3k2a1b-9c4e7f21', 'ga4'], ['mf3k2a1b-9c4e7f21', 'snap'], ['mf3k2a1b-9c4e7f21', 'tiktok']],
    'only the click fans out — but to every destination that has a name for it, since a WhatsApp click is the event an ad blocker most often eats',
  );
  db.close();
});


test('event consent snapshot cannot be forged through props or upgraded by later session consent', () => {
  const db = openDb(':memory:');
  const denied = validateEvent(sample({ consent: { analytics: true, ads: false }, props: { _consent_ads: true } }), { now: NOW }).event;
  recordEvent(db, denied, { received: NOW });
  const granted = validateEvent(sample({ event_id: 'later-event-123', ts: NOW + 1 }), { now: NOW + 1 }).event;
  recordEvent(db, granted, { received: NOW + 1 });
  assert.equal(db.getSession(denied.session_id).consent_ads, 1);
  assert.equal(db.getEvent(denied.event_id).props._consent_ads, false);
  db.close();
});

test('contact details and prefilled message URLs never enter event props', () => {
 const r=validateEvent(sample({props:{cta:'form_whatsapp',name:'Private',phone:'0500000000',email:'private@example.test',message:'Private needs',text:'Private',url:'https://x/?text=private',href:'https://wa.me/1?text=private'}}),{now:NOW});
 assert.deepEqual(r.event.props,{cta:'form_whatsapp'});
});

/* ---------------- retention: the daily prune (audit bona.u09.ops.1, 22 Dec 2026) ---------------- */

const DAY = 86_400_000;
const T = 1_790_500_000_000;
const OLD = T - EVENTS_KEEP_MS - DAY;
const KEPT = T - EVENTS_KEEP_MS + DAY;
const FAN_OLD = T - FANOUT_KEEP_MS - DAY;
const FAN_NEW = T - FANOUT_KEEP_MS + DAY;

/** A store with one row of every kind the prune must delete or keep. */
function pruneSeed() {
  const db = openDb(':memory:');
  const raw = db.db;
  const session = (id, lastSeen) => raw.prepare('INSERT INTO sessions (session_id, anon_id, started, last_seen, pages) VALUES (?, ?, ?, ?, 0)').run(id, ANON, lastSeen, lastSeen);
  const event = (id, ts, sessionId, leadId = null, name = 'page_view') => raw.prepare('INSERT INTO events (event_id, ts, name, anon_id, session_id, lead_id) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, ts, name, ANON, sessionId, leadId);
  const fan = (eventId, dest, status, ts) => raw.prepare('INSERT INTO fanout (event_id, dest, status, attempts, next_at, ts) VALUES (?, ?, ?, 0, ?, ?)').run(eventId, dest, status, ts, ts);
  const audit = (id, ts, action) => raw.prepare('INSERT INTO audit_log (id, ts, user_id, action, target, meta) VALUES (?, ?, ?, ?, ?, NULL)').run(id, ts, 'USR-1', action, 'LEAD-1');

  // An old visit nobody followed up: its session and both events go.
  session('old-visit', OLD); event('ev-old-1', OLD, 'old-visit'); event('ev-old-2', OLD - DAY, 'old-visit');
  // An old visit that became a lead (leads.session_id): the session and its event stay.
  session('lead-visit', OLD); event('ev-lead-visit', OLD, 'lead-visit');
  db.insertLead({ lead_id: 'LEAD-1', created: OLD, updated: OLD, phone_e164: '966500000001', session_id: 'lead-visit', channel: 'web', stage: 'new', stage_ts: OLD });
  // An old event a lead was linked to, in a session no lead names: the event stays, and so does its session.
  session('linked-visit', OLD); event('ev-linked', OLD, 'linked-visit', 'LEAD-1');
  // An old click a pending fan-out row still has to send: the row, the event and its session stay.
  session('pending-visit', OLD); event('ev-pending', OLD, 'pending-visit', null, 'whatsapp_click'); fan('ev-pending', 'meta', 'pending', OLD);
  // An old session with a recent event (last_seen is the client's clock): the session stays, its old event goes.
  session('lagging', OLD); event('ev-lag-old', OLD, 'lagging'); event('ev-lag-new', KEPT, 'lagging');
  // A visit inside the 13 months: all of it stays.
  session('recent', KEPT); event('ev-recent', KEPT, 'recent');
  // An old event with no session: it goes.
  event('ev-no-session', OLD, null, null, 'concierge_chat_start');
  // Fan-out: done rows past 30 days go, but the newest sent row of a destination stays; pending and recent rows stay.
  fan('ev-recent', 'meta', 'sent', FAN_OLD - DAY);
  fan('ev-recent', 'ga4', 'skipped', FAN_OLD);
  fan('ev-recent', 'snap', 'failed', FAN_OLD);
  fan('ev-lag-new', 'meta', 'sent', FAN_OLD);
  fan('ev-lag-new', 'ga4', 'sent', FAN_NEW);
  fan('ev-lag-new', 'tiktok', 'pending', FAN_OLD);
  // Audit rows past 13 months go, except a *Not a client* (inbox_out): the poller and the dashboard read its time.
  audit('AUD-old-login', T - AUDIT_KEEP_MS - DAY, 'login');
  audit('AUD-old-dana', T - AUDIT_KEEP_MS - DAY, 'dana_chat');
  audit('AUD-old-out', T - AUDIT_KEEP_MS - DAY, 'inbox_out');
  audit('AUD-new', T - AUDIT_KEEP_MS + DAY, 'login');
  return db;
}

const ids = (db, sql) => db.db.prepare(sql).all().map((r) => Object.values(r).join('/')).sort();
const pruneState = (db) => ({
  events: ids(db, 'SELECT event_id FROM events'),
  sessions: ids(db, 'SELECT session_id FROM sessions'),
  fanout: ids(db, 'SELECT event_id, dest FROM fanout'),
  audit: ids(db, 'SELECT id FROM audit_log'),
});

test('retention: 13 months for events, sessions and audit rows, 30 days for done fan-out rows, 500 rows a statement', () => {
  assert.equal(EVENTS_KEEP_MS, Math.round(13 * (365.25 / 12) * DAY));
  assert.ok(EVENTS_KEEP_MS > 395 * DAY && EVENTS_KEEP_MS < 396 * DAY);
  assert.equal(AUDIT_KEEP_MS, EVENTS_KEEP_MS);
  assert.equal(FANOUT_KEEP_MS, 30 * DAY);
  assert.equal(PRUNE_BATCH, 500);
  assert.equal(PRUNE_MAX_BATCHES, 2000);
});

test('the prune is off by default: it deletes nothing and counts exactly the rows a run that is on deletes', async () => {
  const db = pruneSeed();
  try {
    const before = pruneState(db);
    const counts = { fanout: 3, events: 4, sessions: 1, audit: 2, capped: false };
    assert.deepEqual(await pruneOld(db, { now: T }), { on: false, ...counts }, 'no `on`: off');
    for (const on of [0, 1, 'true', '1', null]) assert.deepEqual(await pruneOld(db, { now: T, on }), { on: false, ...counts }, `on: ${JSON.stringify(on)} is off`);
    assert.deepEqual(pruneState(db), before, 'not one row went');
  } finally { db.close(); }
});

test('the prune, on: old unlinked rows go; a lead\'s session and events, pending fan-out, the newest sent row and *Not a client* stay', async () => {
  const db = pruneSeed();
  try {
    const lead = { ...db.getLead('LEAD-1') };
    assert.deepEqual(await pruneOld(db, { now: T, on: true }), { on: true, fanout: 3, events: 4, sessions: 1, audit: 2, capped: false });
    assert.deepEqual(pruneState(db), {
      events: ['ev-lag-new', 'ev-lead-visit', 'ev-linked', 'ev-pending', 'ev-recent'],
      sessions: ['lagging', 'lead-visit', 'linked-visit', 'pending-visit', 'recent'],
      fanout: ['ev-lag-new/ga4', 'ev-lag-new/meta', 'ev-lag-new/tiktok', 'ev-pending/meta'],
      audit: ['AUD-new', 'AUD-old-out'],
    });
    assert.deepEqual({ ...db.getLead('LEAD-1') }, lead, 'the lead row is not touched');
    assert.equal(db.getSession('lead-visit').session_id, 'lead-visit', 'the attribution backfill still finds the lead\'s session');
    // Nothing is left to go: a second run deletes nothing, and an off run counts nothing.
    assert.deepEqual(await pruneOld(db, { now: T, on: true }), { on: true, fanout: 0, events: 0, sessions: 0, audit: 0, capped: false });
    assert.deepEqual(await pruneOld(db, { now: T }), { on: false, fanout: 0, events: 0, sessions: 0, audit: 0, capped: false });
  } finally { db.close(); }
});

test('the prune deletes in batches with a turn between two, and stops at the batch cap; the next run takes the rest', async () => {
  const db = openDb(':memory:');
  try {
    const ins = db.db.prepare("INSERT INTO events (event_id, ts, name) VALUES (?, ?, 'page_view')");
    for (let i = 0; i < 7; i += 1) ins.run(`ev-old-${i}`, OLD - i);
    ins.run('ev-new', KEPT);
    let turns = 0;
    const pause = async () => { turns += 1; };
    // Off, the count is what a run that is on deletes, the cap included (Codex r1 C3).
    assert.deepEqual(await pruneOld(db, { now: T, batch: 3, maxBatches: 2 }),
      { on: false, fanout: 0, events: 6, sessions: 0, audit: 0, capped: true }, 'off: 6 of the 7 fit under the cap');
    assert.deepEqual(await pruneOld(db, { now: T, on: true, batch: 3, maxBatches: 2, pause }),
      { on: true, fanout: 0, events: 6, sessions: 0, audit: 0, capped: true }, 'two batches of 3, then the cap');
    assert.equal(turns, 2, 'a turn after each full batch');
    assert.deepEqual(await pruneOld(db, { now: T, batch: 3 }), { on: false, fanout: 0, events: 1, sessions: 0, audit: 0, capped: false });
    turns = 0;
    assert.deepEqual(await pruneOld(db, { now: T, on: true, batch: 3, maxBatches: 2, pause }),
      { on: true, fanout: 0, events: 1, sessions: 0, audit: 0, capped: false });
    assert.equal(turns, 0, 'a batch that was not full ends the table');
    assert.deepEqual(ids(db, 'SELECT event_id FROM events'), ['ev-new']);
  } finally { db.close(); }
});

test('capped means rows are left: exactly the cap\'s worth of rows is not capped, off or on (Claude r1 C6)', async () => {
  const db = openDb(':memory:');
  try {
    const ins = db.db.prepare("INSERT INTO events (event_id, ts, name) VALUES (?, ?, 'page_view')");
    for (let i = 0; i < 6; i += 1) ins.run(`ev-old-${i}`, OLD - i);
    const caps = { now: T, batch: 3, maxBatches: 2, pause: async () => {} };
    assert.deepEqual(await pruneOld(db, caps), { on: false, fanout: 0, events: 6, sessions: 0, audit: 0, capped: false });
    assert.deepEqual(await pruneOld(db, { ...caps, on: true }), { on: true, fanout: 0, events: 6, sessions: 0, audit: 0, capped: false });
    assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 0);
  } finally { db.close(); }
});

test('a session goes only when no event names it: not while a capped events step left some, nor after its pending row was sent (Codex r1 C1)', async () => {
  const session = (db, id) => db.db.prepare('INSERT INTO sessions (session_id, anon_id, started, last_seen, pages) VALUES (?, ?, ?, ?, 0)').run(id, ANON, OLD, OLD);
  const event = (db, id, sessionId) => db.db.prepare("INSERT INTO events (event_id, ts, name, anon_id, session_id) VALUES (?, ?, 'page_view', ?, ?)").run(id, OLD, ANON, sessionId);
  const orphans = (db) => db.db.prepare('SELECT COUNT(*) AS n FROM events e WHERE NOT EXISTS (SELECT 1 FROM sessions s WHERE s.session_id = e.session_id)').get().n;

  // The events step stops at its cap with two of the visit's three events left: the session waits for them.
  const db = openDb(':memory:');
  try {
    session(db, 'old-visit');
    for (const id of ['ev-1', 'ev-2', 'ev-3']) event(db, id, 'old-visit');
    const capped = { now: T, batch: 1, maxBatches: 1, pause: async () => {} };
    assert.deepEqual(await pruneOld(db, capped), { on: false, fanout: 0, events: 1, sessions: 0, audit: 0, capped: true }, 'off says the same');
    assert.deepEqual(await pruneOld(db, { ...capped, on: true }), { on: true, fanout: 0, events: 1, sessions: 0, audit: 0, capped: true });
    assert.ok(db.getSession('old-visit'), 'the session stays while its events are there');
    assert.equal(orphans(db), 0, 'no event is left without its session');
    assert.deepEqual(await pruneOld(db, { ...capped, on: true, maxBatches: 10 }), { on: true, fanout: 0, events: 2, sessions: 1, audit: 0, capped: false });
    assert.equal(db.getSession('old-visit'), null, 'the next run takes the events, then the session');
  } finally { db.close(); }

  // A pending row the worker sends between two session batches: its event stays this run, so its session stays too.
  const db2 = openDb(':memory:');
  try {
    session(db2, 'a-quiet-visit');
    session(db2, 'b-pending-visit');
    event(db2, 'ev-pending', 'b-pending-visit');
    db2.db.prepare("INSERT INTO fanout (event_id, dest, status, attempts, next_at, ts) VALUES ('ev-pending', 'meta', 'pending', 0, ?, ?)").run(OLD, OLD);
    let sent = false;
    const pause = async () => {
      if (sent) return;
      sent = true;
      db2.db.prepare("UPDATE fanout SET status = 'sent' WHERE event_id = 'ev-pending'").run();
    };
    const r = await pruneOld(db2, { now: T, on: true, batch: 1, pause });
    assert.equal(sent, true, 'the worker sent it between two batches');
    assert.equal(r.sessions, 1);
    assert.equal(db2.getSession('a-quiet-visit'), null);
    assert.ok(db2.getEvent('ev-pending'), 'the event stays this run');
    assert.ok(db2.getSession('b-pending-visit'), 'and so does its session');
    assert.equal(orphans(db2), 0);
  } finally { db2.close(); }
});

test('the newest sent row of a destination is asked again by every batch: a row the worker sends meanwhile is the one kept (Codex r1 C2)', async () => {
  const db = openDb(':memory:');
  try {
    const fan = (eventId, dest, status, ts) => db.db.prepare('INSERT INTO fanout (event_id, dest, status, attempts, next_at, ts) VALUES (?, ?, ?, 0, ?, ?)').run(eventId, dest, status, ts, ts);
    fan('ev-older-sent', 'meta', 'sent', FAN_OLD - 10 * DAY);
    fan('ev-filler-1', 'ga4', 'skipped', FAN_OLD - 20 * DAY);
    fan('ev-filler-2', 'ga4', 'skipped', FAN_OLD - 20 * DAY);
    fan('ev-late', 'meta', 'pending', FAN_OLD - DAY);
    let sent = false;
    const pause = async () => {
      if (sent) return;
      sent = true;
      db.db.prepare("UPDATE fanout SET status = 'sent' WHERE event_id = 'ev-late'").run();
    };
    const r = await pruneOld(db, { now: T, on: true, batch: 1, pause });
    assert.equal(sent, true, 'the worker sent the late row between two batches');
    assert.equal(r.fanout, 3);
    assert.deepEqual(ids(db, 'SELECT event_id, dest FROM fanout'), ['ev-late/meta'], 'the newest accepted row stays; the one it replaced goes');
  } finally { db.close(); }
});
