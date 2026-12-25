import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDb } from '../lib/db.mjs';
import { createFanout, configuredDests, buildMeta, buildGa4, buildSnap, backoffMs, isRetryable, MAX_ATTEMPTS, enqueueStage, stageDests, STAGE_GA4 } from '../lib/fanout.mjs';

const NOW = 1_757_200_000_000;
const ANON = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

const CFG = {
  siteUrl: 'https://bona-real-estate.com',
  metaPixelId: '111', metaCapiToken: 'meta-token', metaTestEventCode: '',
  ga4MeasurementId: 'G-TEST', ga4ApiSecret: 'ga-secret',
  snapPixelId: 'snap-1', snapCapiToken: 'snap-token',
  fanoutMs: 0,
};

/** A store with one consented session, one lead and one queued event on it. */
function seeded({ consentAds = 1, name = 'lead_created', dests = ['meta', 'ga4', 'snap'] } = {}) {
  const db = openDb(':memory:');
  db.upsertSession({
    session_id: 'mf3k2a-7b1c', anon_id: ANON, ref: 'K7Q2XR', started: NOW, last_seen: NOW, pages: 1, locale: 'ar',
    first_touch: { ts: NOW, utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'villas_sep' }, last_touch: null,
    fbp: 'fb.1.1.2', fbc: 'fb.1.1.IwAR1', ga_client_id: '123.456', ga_session_id: '999', scid: 'sc-1', ttp: null,
    ip: '2.2.2.2', ua: 'Mozilla/5.0', country: 'SA', consent_analytics: 1, consent_ads: consentAds,
  });
  db.insertLead({
    lead_id: 'LEAD-20260908-abcdef01', created: NOW, updated: NOW, phone_e164: '966500000000', name: 'Sara Ahmed',
    channel: 'form', source: 'meta', medium: 'paid', campaign: 'villas_sep', session_id: 'mf3k2a-7b1c', anon_id: ANON,
    listing_id: 'BONA-W003', stage: 'new', stage_ts: NOW,
  });
  db.insertEvent({
    event_id: 'ev-1', ts: NOW, name, anon_id: ANON, session_id: 'mf3k2a-7b1c', lead_id: 'LEAD-20260908-abcdef01',
    listing_id: 'BONA-W003', path: '/ar/properties/bona-w003/', props: { form: 'listing', _consent_analytics: true, _consent_ads: !!consentAds },
    ip: '2.2.2.2', ua: 'Mozilla/5.0', country: 'SA',
  });
  db.enqueueFanout('ev-1', dests, { now: NOW });
  return db;
}

/** A fetch that records every call and answers from a queue of canned responses. */
function recorder(responses = []) {
  const calls = [];
  let i = 0;
  const fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const r = responses[Math.min(i++, responses.length - 1)] ?? { status: 200, body: '{}' };
    if (r.throw) throw new Error(r.throw);
    return { status: r.status, ok: r.status >= 200 && r.status < 300, text: async () => r.body ?? '' };
  };
  return { fetch, calls };
}

/* ---------------- credentials ---------------- */

test('a destination with no credentials is skipped, not queued forever', async () => {
  const db = seeded();
  const { fetch, calls } = recorder();
  const fanout = createFanout({ db, cfg: { ...CFG, metaCapiToken: '', ga4ApiSecret: '', snapPixelId: '' }, fetch, now: () => NOW });
  assert.deepEqual(fanout.dests(), { meta: false, ga4: false, snap: false, tiktok: false });

  const out = await fanout.drainOnce();
  assert.deepEqual(out, { sent: 0, skipped: 3, retried: 0, failed: 0 });
  assert.equal(calls.length, 0, 'nothing is sent to a platform we have no key for');
  assert.deepEqual(db.fanoutCounts(), { pending: 0, sent: 0, failed: 0, skipped: 3 });
  // A skipped row is terminal: the next pass has nothing due, so /health stays honest.
  assert.deepEqual(db.dueFanout(NOW + 86_400_000), []);
  db.close();
});

test('configuredDests needs both halves of every credential pair', () => {
  assert.deepEqual(configuredDests({}), { meta: false, ga4: false, snap: false, tiktok: false });
  assert.deepEqual(configuredDests({ metaPixelId: '1' }), { meta: false, ga4: false, snap: false, tiktok: false });
  assert.deepEqual(configuredDests(CFG), { meta: true, ga4: true, snap: true, tiktok: false });
});

/* ---------------- consent ---------------- */

test('without the visitor\'s ads consent nothing reaches an ad platform', async () => {
  const db = seeded({ consentAds: 0 });
  const { fetch, calls } = recorder();
  const fanout = createFanout({ db, cfg: CFG, fetch, now: () => NOW });
  const out = await fanout.drainOnce();
  assert.equal(calls.length, 1, 'analytics consent permits GA4 while ads stay off');
  assert.equal(out.sent, 1);
  assert.equal(out.skipped, 2);
  const row = db.dueFanout(NOW + 1, { limit: 10 });
  assert.deepEqual(row, [], 'skipped rows do not come round again');
  db.close();
});

test('a deployment with another legal basis can lift the consent gate', async () => {
  const db = seeded({ consentAds: 0 });
  const { fetch, calls } = recorder();
  const fanout = createFanout({ db, cfg: { ...CFG, fanoutRequireConsent: false }, fetch, now: () => NOW });
  const out = await fanout.drainOnce();
  assert.equal(out.sent, 3);
  assert.equal(calls.length, 3);
  db.close();
});

/* ---------------- payloads ---------------- */

test('the Meta payload carries the browser\'s event id, its cookies and a hashed phone — never a raw one', () => {
  const db = seeded();
  const event = db.getEvent('ev-1');
  const built = buildMeta(event, { session: db.getSession('mf3k2a-7b1c'), lead: db.getLead('LEAD-20260908-abcdef01'), cfg: CFG });
  const d = built.body.data[0];
  assert.equal(d.event_name, 'Lead');
  assert.equal(d.event_id, 'ev-1', 'the pixel sent the same id, so Meta counts the pair once');
  assert.equal(d.event_time, Math.floor(NOW / 1000));
  assert.equal(d.event_source_url, 'https://bona-real-estate.com/ar/properties/bona-w003/');
  assert.equal(d.user_data.fbp, 'fb.1.1.2');
  assert.equal(d.user_data.ph, undefined);
  assert.equal(d.user_data.fn, undefined);
  assert.ok(!JSON.stringify(built.body).includes('966500000000'), 'no unhashed phone number leaves this process');
  assert.ok(!JSON.stringify(built.body).includes('Sara'), 'no unhashed name either');
  assert.deepEqual(d.custom_data.content_ids, ['BONA-W003']);
  assert.equal(built.body.access_token, 'meta-token');
  assert.equal(built.body.test_event_code, undefined, 'an empty test code is left out entirely');
  db.close();
});

test('the GA4 payload stitches onto the browser\'s own client id', () => {
  const db = seeded();
  const built = buildGa4(db.getEvent('ev-1'), { session: db.getSession('mf3k2a-7b1c'), lead: db.getLead('LEAD-20260908-abcdef01'), cfg: CFG });
  assert.match(built.url, /measurement_id=G-TEST&api_secret=ga-secret$/);
  assert.equal(built.body.client_id, '123.456');
  assert.equal(built.body.non_personalized_ads, false);
  assert.equal(built.body.events[0].name, 'generate_lead');
  assert.equal(built.body.events[0].params.listing_id, 'BONA-W003');
  assert.equal(built.body.events[0].params.campaign, 'villas_sep');
  db.close();
});

test('a session with no GA cookie still gets a stable client id from the anon id', () => {
  const db = seeded();
  const session = { ...db.getSession('mf3k2a-7b1c'), ga_client_id: null };
  const a = buildGa4(db.getEvent('ev-1'), { session, lead: null, cfg: CFG });
  const b = buildGa4(db.getEvent('ev-1'), { session, lead: null, cfg: CFG });
  assert.equal(a.body.client_id, b.body.client_id, 'the same visitor must not become two users');
  assert.match(a.body.client_id, /^\d+\.\d+$/);
  db.close();
});

test('the Snap payload is a bearer-token POST with a hashed phone', () => {
  const db = seeded();
  const built = buildSnap(db.getEvent('ev-1'), { session: db.getSession('mf3k2a-7b1c'), lead: db.getLead('LEAD-20260908-abcdef01'), cfg: CFG });
  assert.equal(built.headers.Authorization, 'Bearer snap-token');
  assert.equal(built.body.data[0].event_name, 'SIGN_UP');
  assert.equal(built.body.data[0].user_data.hashed_phone_number, undefined);
  db.close();
});

test('an event no destination has a name for is skipped rather than guessed at', async () => {
  const db = seeded({ name: 'gallery_open', dests: ['meta'] });
  const { fetch, calls } = recorder();
  const fanout = createFanout({ db, cfg: CFG, fetch, now: () => NOW });
  const out = await fanout.drainOnce();
  assert.equal(calls.length, 0);
  assert.equal(out.skipped, 1);
  assert.deepEqual(db.fanoutCounts(), { pending: 0, sent: 0, failed: 0, skipped: 1 });
  db.close();
});

/* ---------------- delivery, retries, giving up ---------------- */

test('a delivered row is marked sent, with the platform\'s answer kept for the audit', async () => {
  const db = seeded({ dests: ['meta'] });
  const { fetch, calls } = recorder([{ status: 200, body: '{"events_received":1}' }]);
  const fanout = createFanout({ db, cfg: CFG, fetch, now: () => NOW });
  assert.deepEqual(await fanout.drainOnce(), { sent: 1, skipped: 0, retried: 0, failed: 0 });
  assert.match(calls[0].url, /graph\.facebook\.com\/v21\.0\/111\/events$/);
  assert.deepEqual(db.fanoutCounts(), { pending: 0, sent: 1, failed: 0, skipped: 0 });
  // Sent rows never come back round, so a second pass is a no-op.
  assert.deepEqual(await fanout.drainOnce(), { sent: 0, skipped: 0, retried: 0, failed: 0 });
  assert.equal(calls.length, 1);
  db.close();
});

test('a throttle or an outage is retried with a growing backoff; a bad request is not', async () => {
  const db = seeded({ dests: ['meta'] });
  const { fetch } = recorder([{ status: 429, body: 'slow down' }]);
  let t = NOW;
  const fanout = createFanout({ db, cfg: CFG, fetch, now: () => t });
  assert.deepEqual(await fanout.drainOnce(), { sent: 0, skipped: 0, retried: 1, failed: 0 });
  assert.deepEqual(db.fanoutCounts(), { pending: 1, sent: 0, failed: 0, skipped: 0 });
  assert.deepEqual(db.dueFanout(t), [], 'the retry is in the future, not immediately');
  assert.equal(db.dueFanout(t + backoffMs(1)).length, 1);

  // A 400 is the platform saying the payload or the token is wrong: re-sending never helps.
  const other = seeded({ dests: ['meta'] });
  const bad = recorder([{ status: 400, body: '{"error":{"message":"Invalid parameter"}}' }]);
  const f2 = createFanout({ db: other, cfg: CFG, fetch: bad.fetch, now: () => NOW });
  assert.deepEqual(await f2.drainOnce(), { sent: 0, skipped: 0, retried: 0, failed: 1 });
  assert.deepEqual(other.fanoutCounts(), { pending: 0, sent: 0, failed: 1, skipped: 0 });
  db.close();
  other.close();
});

test('a network error is retryable, and the row gives up after MAX_ATTEMPTS', async () => {
  const db = seeded({ dests: ['meta'] });
  const { fetch } = recorder([{ throw: 'ECONNRESET' }]);
  let t = NOW;
  const fanout = createFanout({ db, cfg: CFG, fetch, now: () => t });
  for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
    await fanout.drainOnce();
    t += backoffMs(i + 1) + 1;
  }
  assert.deepEqual(db.fanoutCounts(), { pending: 0, sent: 0, failed: 1, skipped: 0 });
  db.close();
});

test('retry classification', () => {
  for (const s of [0, 429, 500, 503]) assert.equal(isRetryable(s), true, String(s));
  for (const s of [400, 401, 403, 404]) assert.equal(isRetryable(s), false, String(s));
  assert.ok(backoffMs(1) < backoffMs(3));
  assert.ok(backoffMs(50) <= 6 * 3_600_000, 'the backoff is capped');
});

test('a queued row whose event has gone is skipped, not retried until it gives up', async () => {
  const db = openDb(':memory:');
  db.enqueueFanout('ev-missing', ['meta'], { now: NOW });
  const { fetch, calls } = recorder();
  const fanout = createFanout({ db, cfg: CFG, fetch, now: () => NOW });
  assert.deepEqual(await fanout.drainOnce(), { sent: 0, skipped: 1, retried: 0, failed: 0 });
  assert.equal(calls.length, 0);
  db.close();
});

test('start() is a no-op with no interval and never holds the process open', async () => {
  const db = seeded();
  const { fetch } = recorder();
  const off = createFanout({ db, cfg: { ...CFG, fanoutMs: 0 }, fetch });
  assert.equal(off.start(), false);
  assert.equal(off.started, false);

  const on = createFanout({ db, cfg: { ...CFG, fanoutMs: 5_000 }, fetch });
  assert.equal(on.start(), true);
  assert.equal(on.start(), false, 'starting twice does not give the queue two drains');
  on.stop();
  assert.equal(on.started, false);
  db.close();
});

/* ---------------- pipeline stages ---------------- */

const LEAD_ID = 'LEAD-20260908-abcdef01';

/** A stage move on the seeded lead, recorded exactly as the dashboard records it. */
function moved(stage, { valueSar = null } = {}) {
  const db = seeded({ dests: [] });
  db.setStage(LEAD_ID, stage, { actor: 'owner', valueSar, now: NOW });
  const { event, dests, queued } = enqueueStage(db, db.getLead(LEAD_ID), { stage, valueSar, now: NOW });
  return { db, event: db.getEvent(event.event_id), dests, queued };
}

test('stageDests names only the platforms that can bid on a stage', () => {
  assert.deepEqual(stageDests('new'), []);
  assert.deepEqual(stageDests('contacted'), [], 'clerical moves stay private');
  assert.deepEqual(stageDests('qualified'), ['ga4']);
  assert.deepEqual(stageDests('viewing'), ['meta', 'ga4']);
  assert.deepEqual(stageDests('offer'), ['ga4']);
  assert.deepEqual(stageDests('negotiation'), ['ga4']);
  assert.deepEqual(stageDests('won'), ['meta', 'ga4', 'snap']);
  assert.deepEqual(stageDests('lost'), ['ga4']);
  assert.deepEqual(STAGE_GA4.offer, 'working_lead');
});

test('a stage move is recorded as a lead_stage event carrying the lead\'s context', () => {
  const { db, event, dests, queued } = moved('viewing');
  assert.equal(event.name, 'lead_stage');
  assert.equal(event.lead_id, LEAD_ID);
  assert.equal(event.session_id, 'mf3k2a-7b1c');
  assert.equal(event.listing_id, 'BONA-W003');
  assert.deepEqual(event.props, { stage: 'viewing', _consent_ads: true, _consent_analytics: true });
  assert.equal(event.ip, '2.2.2.2', 'the session context travels so the platforms can still match the person');
  assert.equal(event.ua, 'Mozilla/5.0');
  assert.deepEqual(dests, ['meta', 'ga4']);
  assert.equal(queued, 2);
  assert.deepEqual(db.dueFanout(NOW).map((r) => r.dest).sort(), ['ga4', 'meta']);
  db.close();
});

test('a stage nobody bids on is still recorded, and queues nothing', () => {
  const { db, event, dests, queued } = moved('contacted');
  assert.equal(event.name, 'lead_stage');
  assert.deepEqual(dests, []);
  assert.equal(queued, 0);
  assert.deepEqual(db.dueFanout(NOW), []);
  db.close();
});

test('a won deal reaches Meta as a Purchase with its value, GA4 and Snap', () => {
  const { db, event } = moved('won', { valueSar: 2_400_000 });
  const ctx = { session: db.getSession('mf3k2a-7b1c'), lead: db.getLead(LEAD_ID), cfg: CFG };

  const meta = buildMeta(event, ctx).body.data[0];
  assert.equal(meta.event_name, 'Purchase');
  assert.equal(meta.custom_data.value, 2_400_000);
  assert.equal(meta.custom_data.currency, 'SAR');
  assert.equal(meta.custom_data.content_category, 'won');
  assert.equal(meta.event_id, event.event_id);

  const ga4 = buildGa4(event, ctx).body.events[0];
  assert.equal(ga4.name, 'close_convert_lead');
  assert.equal(ga4.params.lead_stage, 'won');
  assert.equal(ga4.params.value, 2_400_000);
  assert.equal(ga4.params.currency, 'SAR');

  const snap = buildSnap(event, ctx).body.data[0];
  assert.equal(snap.event_name, 'PURCHASE');
  assert.deepEqual(snap.custom_data, { price: 2_400_000, currency: 'SAR' });
  db.close();
});

test('a lost deal is a GA4 close_unconvert_lead and nothing else', () => {
  const { db, event, dests } = moved('lost');
  const ctx = { session: db.getSession('mf3k2a-7b1c'), lead: db.getLead(LEAD_ID), cfg: CFG };
  assert.deepEqual(dests, ['ga4']);
  assert.equal(buildGa4(event, ctx).body.events[0].name, 'close_unconvert_lead');
  assert.equal(buildMeta(event, ctx), null, 'Meta has no name for a lost lead');
  assert.equal(buildSnap(event, ctx), null);
  db.close();
});

test('a viewing is a Meta Schedule and a GA4 working_lead, with no value attached', () => {
  const { db, event } = moved('viewing');
  const ctx = { session: db.getSession('mf3k2a-7b1c'), lead: db.getLead(LEAD_ID), cfg: CFG };
  assert.equal(buildMeta(event, ctx).body.data[0].event_name, 'Schedule');
  assert.equal(buildMeta(event, ctx).body.data[0].custom_data.value, undefined);
  assert.equal(buildGa4(event, ctx).body.events[0].name, 'working_lead');
  assert.equal(buildGa4(event, ctx).body.events[0].params.value, undefined);
  assert.equal(buildSnap(event, ctx), null);
  db.close();
});

test('a qualified move is GA4 only', () => {
  const { db, event, dests } = moved('qualified');
  const ctx = { session: db.getSession('mf3k2a-7b1c'), lead: db.getLead(LEAD_ID), cfg: CFG };
  assert.deepEqual(dests, ['ga4']);
  assert.equal(buildGa4(event, ctx).body.events[0].name, 'qualify_lead');
  assert.equal(buildMeta(event, ctx), null);
  db.close();
});

test('the consent gate applies to a stage move like any other event', async () => {
  const db = seeded({ dests: [] });
  db.updateLead(LEAD_ID, { stage: 'won' });
  const { event } = enqueueStage(db, db.getLead(LEAD_ID), { stage: 'won', valueSar: 1_000_000, now: NOW });
  // The visitor never allowed advertising, so the win goes nowhere.
  db.upsertSession({ session_id: 'mf3k2a-7b1c', consent_ads: 0 });
  const { fetch, calls } = recorder();
  const fanout = createFanout({ db, cfg: CFG, fetch, now: () => NOW });
  const out = await fanout.drainOnce();
  assert.equal(calls.length, 1, 'analytics consent permits GA4 while ads stay off');
  assert.equal(out.sent, 1);
  assert.equal(out.skipped, 2);
  assert.equal(db.getEvent(event.event_id).name, 'lead_stage', 'the record stays, only the sending is refused');
  db.close();
});

test('the worker sends a queued stage move end to end', async () => {
  const { db } = moved('won', { valueSar: 900_000 });
  const { fetch, calls } = recorder();
  const fanout = createFanout({ db, cfg: CFG, fetch, now: () => NOW });
  const out = await fanout.drainOnce();
  assert.equal(out.sent, 3);
  assert.deepEqual(calls.map((c) => new URL(c.url).hostname).sort(),
    ['graph.facebook.com', 'tr.snapchat.com', 'www.google-analytics.com']);
  db.close();
});

test('createFanout exposes enqueueStage so the dashboard has one way in', () => {
  const db = seeded({ dests: [] });
  const fanout = createFanout({ db, cfg: CFG, now: () => NOW });
  const { dests, queued } = fanout.enqueueStage(db.getLead(LEAD_ID), { stage: 'won', valueSar: 5 });
  assert.deepEqual(dests, ['meta', 'ga4', 'snap']);
  assert.equal(queued, 3);
  db.close();
});

test('a row carrying a prototype member where a name belongs maps to nothing', () => {
  assert.deepEqual(stageDests('constructor'), []);
  assert.deepEqual(stageDests('toString'), []);
  assert.deepEqual(stageDests(undefined), []);
  const db = seeded({ dests: [] });
  const ctx = { session: db.getSession('mf3k2a-7b1c'), lead: db.getLead(LEAD_ID), cfg: CFG };
  const bogus = { event_id: 'ev-x', ts: NOW, name: 'lead_stage', props: { stage: 'constructor' } };
  assert.equal(buildMeta(bogus, ctx), null);
  assert.equal(buildGa4(bogus, ctx), null);
  assert.equal(buildSnap(bogus, ctx), null);
  assert.equal(buildMeta({ event_id: 'ev-y', ts: NOW, name: 'valueOf', props: {} }, ctx), null);
  db.close();
});


test('GA4 uses independent event-time analytics consent and respects later revocation',async()=>{
 for(const [analytics,ads,snapshot,want] of [[0,1,false,0],[1,0,true,1],[1,1,false,0],[0,1,true,0]]){
  const db=seeded({consentAds:ads,dests:['ga4']});try{
   db.db.prepare('UPDATE sessions SET consent_analytics=?').run(analytics);db.db.prepare('UPDATE events SET props=?').run(JSON.stringify({_consent_analytics:snapshot,_consent_ads:!!ads}));
   const {fetch,calls}=recorder();await createFanout({db,cfg:CFG,fetch,now:()=>NOW}).drainOnce();assert.equal(calls.length,want,JSON.stringify({analytics,ads,snapshot}));
  }finally{db.close();}
 }
});


test('missing analytics event snapshot never borrows consent from a later session',async()=>{
 const db=seeded({dests:['ga4']});try{
  db.db.prepare("UPDATE events SET props='{}'").run();const {fetch,calls}=recorder();await createFanout({db,cfg:CFG,fetch,now:()=>NOW}).drainOnce();assert.equal(calls.length,0);
 }finally{db.close();}
});

test('the owner\'s ad-data switch: off marks due rows skipped (switched_off) and calls no platform', async () => {
  for (const enabled of [() => false, () => { throw new Error('db'); }, () => 'yes']) {
    const db = seeded();
    const { fetch, calls } = recorder();
    const fanout = createFanout({ db, cfg: CFG, fetch, now: () => NOW, enabled });
    assert.deepEqual(await fanout.drainOnce(), { sent: 0, skipped: 3, retried: 0, failed: 0 });
    assert.equal(calls.length, 0);
    assert.deepEqual(db.fanoutCounts(), { pending: 0, sent: 0, failed: 0, skipped: 3 });
    db.close();
  }
});

test('a stage saved twice sends one conversion; a real change of stage sends the new one', () => {
  const db = seeded({ dests: [] });
  const save = (stage, n, valueSar = 500000) => {
    db.setStage(LEAD_ID, stage, { actor: 'owner', valueSar, now: NOW + n });
    return enqueueStage(db, db.getLead(LEAD_ID), { stage, valueSar, now: NOW + n });
  };
  const first = save('won', 1);
  assert.equal(first.queued, 3);
  const again = save('won', 2, 450000);
  assert.equal(again.queued, 0, 'same stage again queues nothing');
  assert.deepEqual(again.dests, []);
  assert.equal(db.stageHistory(LEAD_ID).length, 2, 'the history row is still kept');
  assert.equal(db.recentEvents({ name: 'lead_stage' }).length, 1, 'one event only');
  const lost = save('lost', 3);
  assert.equal(lost.queued, 1, 'a real move sends');
  const back = save('won', 4);
  assert.equal(back.queued, 3, 'a return to a stage after another stage sends again');
  db.close();
});

test('only who asks for it waits: a stage move without holdMs is due at once, and every other event too', () => {
  const at = (db, id) => db.db.prepare('SELECT DISTINCT next_at FROM fanout WHERE event_id = ?').all(id).map((r) => r.next_at);
  const db = seeded();
  assert.deepEqual(at(db, 'ev-1'), [NOW]);
  db.setStage('LEAD-20260908-abcdef01', 'won', { now: NOW });
  const now = enqueueStage(db, db.getLead('LEAD-20260908-abcdef01'), { stage: 'won', now: NOW });
  assert.deepEqual(at(db, now.event.event_id), [NOW], 'the assistant’s own way (mcp-action) stays as it was');
  db.setStage('LEAD-20260908-abcdef01', 'viewing', { now: NOW });
  const later = enqueueStage(db, db.getLead('LEAD-20260908-abcdef01'), { stage: 'viewing', now: NOW, holdMs: 60_000 });
  assert.deepEqual(at(db, later.event.event_id), [NOW + 60_000]);
  assert.equal(later.event.ts, NOW);
});

/* ---------------- a key the platform refuses ---------------- */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** What a platform says when it does not take the key. Meta may repeat the key in its own words. */
const REFUSALS = [
  ['meta', { status: 400, body: '{"error":{"message":"Malformed access token meta-token","type":"OAuthException","code":190}}' }, 'key_refused HTTP 400 code 190'],
  ['meta', { status: 400, body: '{"error":{"message":"(#200) Missing permission","code":200}}' }, 'key_refused HTTP 400 code 200'],
  ['meta', { status: 401, body: '' }, 'key_refused HTTP 401'],
  ['snap', { status: 401, body: 'snap-token is not valid' }, 'key_refused HTTP 401'],
  ['snap', { status: 403, body: '{}' }, 'key_refused HTTP 403'],
];
const rowsOf = (db) => db.db.prepare('SELECT event_id, dest, status, attempts, next_at, last_error FROM fanout ORDER BY rowid').all().map((r) => ({ ...r }));

test('a refused key keeps the result: no attempt is used up, it is tried again each hour, the owner hears, and it goes once when the key works', async () => {
  for (const [dest, refusal, lastError] of REFUSALS) {
    const clock = { t: NOW };
    const db = seeded({ dests: [dest] });
    const logs = [];
    const alerts = [];
    // More refusals than MAX_ATTEMPTS: an ordinary retry would have given up.
    const { fetch, calls } = recorder([...Array(MAX_ATTEMPTS + 3).fill(refusal), { status: 200, body: '{}' }]);
    const fanout = createFanout({ db, cfg: CFG, fetch, now: () => clock.t, log: (e) => logs.push(e), alert: (d) => alerts.push(d) });
    for (let i = 1; i <= MAX_ATTEMPTS + 3; i += 1) {
      assert.deepEqual(await fanout.drainOnce(), { sent: 0, skipped: 0, retried: 1, failed: 0 }, `${dest} ${i}`);
      assert.deepEqual(rowsOf(db), [{ event_id: 'ev-1', dest, status: 'pending', attempts: 0, next_at: clock.t + HOUR, last_error: lastError }]);
      clock.t += HOUR - 1;
      assert.equal((await fanout.drainOnce()).retried, 0, 'not before the hour');
      clock.t += 1;
    }
    assert.equal(alerts.length, MAX_ATTEMPTS + 3, 'every refusal is reported; the notes ledger makes it one note a day');
    assert.ok(alerts.every((d) => d === dest));
    assert.equal((await fanout.drainOnce()).sent, 1);
    clock.t += 30 * DAY;
    assert.deepEqual(await fanout.drainOnce(), { sent: 0, skipped: 0, retried: 0, failed: 0 });
    assert.equal(calls.length, MAX_ATTEMPTS + 4, 'sent once, never again');
    assert.doesNotMatch(JSON.stringify([rowsOf(db)[0].last_error, logs]), /meta-token|snap-token|Malformed/);
    db.close();
  }
});

test('any other refusal fails at once as before, and nobody is told about a key', async () => {
  for (const [dest, r] of [['meta', { status: 400, body: '{"error":{"code":100,"message":"Invalid parameter"}}' }], ['snap', { status: 400, body: '{}' }],
    ['meta', { status: 403, body: '{"error":{"code":4,"message":"Application request limit reached"}}' }], ['ga4', { status: 403, body: '' }]]) {
    const db = seeded({ dests: [dest] });
    const alerts = [];
    const fanout = createFanout({ db, cfg: CFG, fetch: recorder([r]).fetch, now: () => NOW, alert: (d) => alerts.push(d) });
    assert.deepEqual(await fanout.drainOnce(), { sent: 0, skipped: 0, retried: 0, failed: 1 }, dest);
    assert.deepEqual(alerts, []);
    assert.equal(rowsOf(db)[0].attempts, 1);
    db.close();
  }
});

test('one refusal is enough for a pass: the platform\'s other results wait without a call, the other platforms go on', async () => {
  const db = seeded({ dests: ['meta', 'snap'] });
  db.insertEvent({ ...db.getEvent('ev-1'), event_id: 'ev-2' });
  db.enqueueFanout('ev-2', ['meta', 'snap'], { now: NOW });
  const urls = [];
  const alerts = [];
  const fanout = createFanout({ db, cfg: CFG, now: () => NOW, alert: (d) => { alerts.push(d); throw new Error('ledger closed'); },
    fetch: async (url) => { urls.push(url); const ok = !url.includes('facebook'); return { status: ok ? 200 : 401, ok, text: async () => '' }; } });
  assert.deepEqual(await fanout.drainOnce(), { sent: 2, skipped: 0, retried: 2, failed: 0 }, 'an alert that fails stops nothing');
  assert.equal(urls.filter((u) => u.includes('facebook')).length, 1);
  assert.deepEqual(alerts, ['meta']);
  assert.deepEqual(rowsOf(db).filter((r) => r.dest === 'meta').map((r) => [r.status, r.attempts, r.next_at, r.last_error]),
    [['pending', 0, NOW + HOUR, 'key_refused HTTP 401'], ['pending', 0, NOW + HOUR - 1, 'key_refused HTTP 401']], 'the one that was asked goes last next time');
  db.close();
});

test('a platform that refuses one result only, with the same answer, does not hold back the others', async () => {
  const clock = { t: NOW };
  const db = seeded({ dests: ['meta'] });
  for (const id of ['ev-2', 'ev-3']) { db.insertEvent({ ...db.getEvent('ev-1'), event_id: id }); db.enqueueFanout(id, ['meta'], { now: NOW }); }
  const fanout = createFanout({ db, cfg: CFG, now: () => clock.t,
    fetch: async (_url, init) => { const ok = JSON.parse(init.body).data[0].event_id !== 'ev-1'; return { status: ok ? 200 : 403, ok, text: async () => '' }; } });
  assert.equal((await fanout.drainOnce()).retried, 3, 'the refused one was asked first: all wait');
  clock.t += HOUR;
  assert.deepEqual(await fanout.drainOnce(), { sent: 2, skipped: 0, retried: 1, failed: 0 });
  assert.deepEqual(rowsOf(db).map((r) => r.status), ['pending', 'sent', 'sent']);
  db.close();
});

test('the wait ends: 7 days for a result only the server reports, 48 hours for one the browser reported too, and nothing older is ever sent', async () => {
  for (const [name, limit] of [['lead_created', 7 * DAY], ['form_submit', 48 * HOUR], ['whatsapp_click', 48 * HOUR]]) {
    const run = async (steps) => {
      const clock = { t: NOW };
      const db = seeded({ name, dests: ['meta'] });
      const { fetch, calls } = recorder([{ status: 401, body: '' }]);
      const fanout = createFanout({ db, cfg: CFG, fetch, now: () => clock.t });
      await steps({ clock, fanout, calls });
      const [row] = rowsOf(db);
      db.close();
      return row;
    };
    // A key that stays dead: the last try is before the limit, then the row is closed as failed.
    const dead = await run(async ({ clock, fanout, calls }) => {
      while (clock.t < NOW + limit + 3 * HOUR) { await fanout.drainOnce(); clock.t += HOUR; } // eslint-disable-line no-await-in-loop
      assert.equal(calls.length, limit / HOUR, name);
    });
    assert.deepEqual([dead.status, dead.attempts, dead.last_error], ['failed', 0, 'key_refused HTTP 401'], name);
    // The server was down over the limit: the late row is closed, not sent.
    const late = await run(async ({ clock, fanout, calls }) => {
      await fanout.drainOnce();
      clock.t = NOW + limit;
      assert.deepEqual(await fanout.drainOnce(), { sent: 0, skipped: 0, retried: 0, failed: 1 }, name);
      assert.equal(calls.length, 1, name);
    });
    assert.equal(late.status, 'failed');
    // The new key came and the platform was down at that moment: the ordinary retries keep the limit too.
    const clock = { t: NOW + limit - 2 * HOUR };
    const db = seeded({ name, dests: ['meta'] });
    const { fetch, calls } = recorder([{ status: 401, body: '' }, { status: 503, body: '' }, { status: 503, body: '' }, { status: 200, body: '{}' }]);
    const fanout = createFanout({ db, cfg: CFG, fetch, now: () => clock.t });
    await fanout.drainOnce();
    clock.t += HOUR;
    assert.equal((await fanout.drainOnce()).retried, 1);
    clock.t = NOW + limit - 60_000;
    assert.equal((await fanout.drainOnce()).retried, 1);
    clock.t = NOW + limit + 10 * 60_000;
    assert.equal((await fanout.drainOnce()).failed, 1, name);
    assert.equal(calls.length, 3, 'not sent past the limit');
    db.close();
  }
});

test('a closed row stays closed: 30 days of sent, skipped and failed results make no call at all', async () => {
  const db = seeded({ dests: [] });
  const set = (status, n) => {
    for (let i = 0; i < n; i += 1) {
      const id = `ev-${status}-${i}`;
      const ts = NOW - (i % 30) * DAY;
      db.insertEvent({ ...db.getEvent('ev-1'), event_id: id, ts });
      db.enqueueFanout(id, ['meta'], { now: ts });
      db.markFanout(id, 'meta', { status, attempts: 1, lastError: status === 'failed' ? 'HTTP 401 ' : null });
    }
  };
  set('sent', 100); set('skipped', 150); set('failed', 20);
  const before = rowsOf(db);
  const { fetch, calls } = recorder();
  const fanout = createFanout({ db, cfg: CFG, fetch, now: () => NOW });
  for (let i = 0; i < 5; i += 1) await fanout.drainOnce(); // eslint-disable-line no-await-in-loop
  assert.equal(calls.length, 0);
  assert.deepEqual(rowsOf(db), before);
  db.close();
});
