import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../lib/db.mjs';
import { createOrMergeLead, leadNote, appendLead, CHANNELS, MATCH_METHODS, OWNER_METHODS } from '../lib/leads.mjs';

const NOW = Date.UTC(2026, 8, 6, 12, 0, 0);
const ANON = '9f1c'.repeat(8);
const touch = (over = {}) => ({
  ts: NOW - 10_000, landing: '/properties/bona-w003/', referrer: 'https://l.instagram.com/',
  utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'villas_sep', utm_content: 'reels', utm_term: null, utm_id: '1203',
  click_ids: { fbclid: 'IwAR1' }, ...over,
});

function harness() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-leads-'));
  const db = openDb(':memory:');
  db.upsertSession({
    session_id: 'mf3k2a-7b1c', anon_id: ANON, ref: 'K7Q2XR', started: NOW - 60_000, last_seen: NOW - 1000, pages: 3, locale: 'ar',
    first_touch: touch({ utm_campaign: 'villas_aug', referrer: 'https://www.google.com/' }), last_touch: touch(),
    fbp: 'fb.1.1.2', fbc: 'fb.1.3.IwAR1', ip: '203.0.113.9', ua: 'Mozilla/5.0', country: 'SA', consent_analytics: true, consent_ads: true,
  });
  const jsonl = () => {
    const f = path.join(dataDir, 'leads.jsonl');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  };
  return { db, dataDir, jsonl, cleanup: () => { db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

test('the channel and match vocabularies are the ones the spec names', () => {
  assert.deepEqual(CHANNELS, ['whatsapp', 'form', 'concierge_chat', 'concierge_voice', 'phone', 'manual']);
  assert.deepEqual(MATCH_METHODS, ['ref', 'phone', 'keyword', 'time_window', 'concierge', 'form', 'ad_meta', 'owner_outbound', 'owner_added', 'own_number', 'owner_test', 'reach']);
  assert.deepEqual([...OWNER_METHODS], ['owner_outbound', 'owner_added', 'owner_test', 'reach']);
});

test('a WhatsApp lead with a Ref inherits the session: source from the last touch, both touches, consent', () => {
  const h = harness();
  const { lead, created } = createOrMergeLead(h.db,
    { name: 'Sara', phone: '+966 50 000 0000', waJid: '966500000000@s.whatsapp.net', interest: 'villa in Al Shati', listingId: 'BONA-W003', snippet: 'Hi, Ref BONA-W003 · K7Q2XR', notes: 'evenings' },
    { channel: 'whatsapp', matchMethod: 'ref', sessionId: 'mf3k2a-7b1c', ref: 'K7Q2XR', now: NOW, dataDir: h.dataDir });
  assert.equal(created, true);
  assert.match(lead.lead_id, /^LEAD-20260906-[0-9a-f]{8}$/);
  assert.equal(lead.phone_e164, '966500000000');
  assert.equal(lead.wa_jid, '966500000000@s.whatsapp.net');
  assert.equal(lead.name, 'Sara');
  assert.equal(lead.channel, 'whatsapp');
  assert.equal(lead.match_method, 'ref');
  assert.equal(lead.source, 'meta');
  assert.equal(lead.medium, 'paid');
  assert.equal(lead.campaign, 'villas_sep', 'the LAST touch names the campaign');
  assert.equal(lead.campaign_id, '1203');
  assert.equal(lead.content, 'reels');
  assert.deepEqual(lead.click_ids, { fbclid: 'IwAR1' });
  assert.equal(lead.ref, 'K7Q2XR');
  assert.equal(lead.session_id, 'mf3k2a-7b1c');
  assert.equal(lead.anon_id, ANON);
  assert.equal(lead.listing_id, 'BONA-W003');
  assert.equal(lead.first_touch.utm_campaign, 'villas_aug', 'the first touch is kept alongside');
  assert.equal(lead.last_touch.utm_campaign, 'villas_sep');
  assert.equal(lead.consent_ads, 1);
  assert.equal(lead.consent_analytics, 1);
  assert.equal(lead.language, 'ar', 'defaults to the session locale');
  assert.equal(lead.stage, 'new');
  assert.equal(lead.stage_ts, NOW);
  assert.equal(lead.created, NOW);
  assert.equal(lead.first_inbound_ts, NOW);
  assert.equal(lead.notes, 'evenings');

  const tps = h.db.touchpointsForLead(lead.lead_id);
  assert.equal(tps.length, 1);
  assert.equal(tps[0].event_type, 'lead_created');
  assert.equal(tps[0].channel, 'whatsapp');
  assert.equal(tps[0].source, 'meta');
  assert.equal(tps[0].campaign, 'villas_sep');
  assert.equal(tps[0].listing_id, 'BONA-W003');
  assert.equal(tps[0].meta.match_method, 'ref');
  assert.equal(tps[0].meta.snippet, 'Hi, Ref BONA-W003 · K7Q2XR');

  assert.deepEqual(h.db.stageHistory(lead.lead_id).map((r) => [r.stage, r.actor]), [['new', 'system']]);

  const ev = h.db.recentEvents({ name: 'lead_created' });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].lead_id, lead.lead_id);
  assert.equal(ev[0].session_id, 'mf3k2a-7b1c');
  assert.equal(ev[0].anon_id, ANON);
  assert.equal(ev[0].listing_id, 'BONA-W003');
  assert.equal(ev[0].src_last.utm_campaign, 'villas_sep');
  assert.equal(ev[0].ip, '203.0.113.9', 'the session\'s client context rides along for CAPI');
  assert.deepEqual(h.db.dueFanout(NOW).map((f) => [f.event_id, f.dest]), [[ev[0].event_id, 'meta'], [ev[0].event_id, 'ga4'], [ev[0].event_id, 'snap'], [ev[0].event_id, 'tiktok']]);

  const raw = h.jsonl();
  assert.equal(raw.length, 1, 'the append-only raw log continues');
  assert.equal(raw[0].id, lead.lead_id);
  assert.equal(raw[0].phone, '+966 50 000 0000', 'the raw log keeps the number as typed');
  assert.equal(raw[0].channel, 'whatsapp');
  assert.equal(raw[0].source, 'meta');
  assert.equal(raw[0].ref, 'K7Q2XR');
  h.cleanup();
});

test('the same phone, spelled differently, merges: a touchpoint, no second lead, nothing emptied', () => {
  const h = harness();
  const first = createOrMergeLead(h.db, { name: 'Sara', phone: '0500000000', notes: 'evenings', budget: '8m' }, { channel: 'whatsapp', matchMethod: 'ref', sessionId: 'mf3k2a-7b1c', now: NOW, dataDir: h.dataDir });
  const again = createOrMergeLead(h.db, { name: '', phone: '+966500000000', notes: 'Saturday works', interest: 'villa', budget: '' }, { channel: 'whatsapp', matchMethod: 'phone', now: NOW + 5000, dataDir: h.dataDir });
  assert.equal(again.created, false);
  assert.equal(again.lead.lead_id, first.lead.lead_id);
  assert.equal(again.lead.name, 'Sara', 'an empty name never overwrites a real one');
  assert.equal(again.lead.budget, '8m');
  assert.equal(again.lead.interest, 'villa', 'an empty field is filled');
  assert.equal(again.lead.notes, 'evenings\nSaturday works', 'notes accumulate');
  assert.equal(again.lead.updated, NOW + 5000);
  assert.equal(again.lead.source, 'meta', 'the lead\'s own source is fixed at creation');
  assert.equal(again.lead.first_inbound_ts, NOW);
  assert.deepEqual(h.db.touchpointsForLead(first.lead.lead_id).map((t) => t.event_type), ['lead_created', 'inbound_message']);
  assert.equal(h.db.touchpointsForLead(first.lead.lead_id)[1].source, 'whatsapp_organic', 'this touch had no session of its own');
  assert.equal(h.db.recentEvents({ name: 'lead_created' }).length, 1);
  assert.equal(h.db.fanoutCounts().pending, 4, 'no second fan-out');
  assert.equal(h.db.listLeads().length, 1);
  assert.equal(h.jsonl().length, 1, 'the raw log records enquiries, not repeats');
  h.cleanup();
});

test('a landline is one person in its two forms: as the phone line writes it, and as somebody types it in a form', () => {
  const h = harness();
  const said = (phone, channel) => createOrMergeLead(h.db, { name: 'Demo Caller', phone }, { channel, now: NOW, adRows: false });
  const call = said('966110000001', 'phone');
  const form = said('011 000 0001', 'form');
  assert.deepEqual([form.created, form.lead.lead_id, form.lead.phone_e164], [false, call.lead.lead_id, '966110000001']);
  assert.equal(said('+966 11 000 0001', 'form').created, false);
  assert.equal(said('011 000 0002', 'form').created, true, 'another landline is somebody else');
  h.cleanup();
});

test('a landline: the client whose WhatsApp it is comes before the one that has only the other form of the number', () => {
  const h = harness();
  const said = (lead, channel) => createOrMergeLead(h.db, { name: 'Demo Caller', ...lead }, { channel, now: NOW, adRows: false });
  const chat = said({ waLid: '222000000000001@lid' }, 'whatsapp');
  const form = said({ phone: '011 000 0001' }, 'form');
  assert.notEqual(form.lead.lead_id, chat.lead.lead_id);
  const wrote = said({ waLid: '222000000000001@lid', phone: '966110000001' }, 'whatsapp');
  assert.deepEqual([wrote.created, wrote.lead.lead_id, wrote.lead.phone_e164], [false, chat.lead.lead_id, '966110000001']);
  // The number as it stands still comes first, and the other form is still found when nothing else is.
  assert.equal(said({ waLid: '222000000000001@lid', phone: '0110000001' }, 'whatsapp').lead.lead_id, form.lead.lead_id);
  assert.equal(said({ waLid: '222000000000002@lid', phone: '966110000001' }, 'whatsapp').lead.lead_id, chat.lead.lead_id);
  h.cleanup();
});

test('a returning lead keeps earliest first touch and adopts the latest valid last touch', () => {
  const h = harness();
  const first = createOrMergeLead(h.db, { phone: '0500000099', listingId: 'BONA-001' }, {
    channel: 'form', matchMethod: 'form', sessionId: 'mf3k2a-7b1c', now: NOW,
  });
  h.db.upsertSession({
    session_id: 'sess-return', anon_id: ANON, ref: 'M4TR7P', started: NOW + 1000, last_seen: NOW + 2000,
    first_touch: touch({ ts: NOW + 1000, utm_campaign: 'later-first', utm_id: '2200' }),
    last_touch: touch({ ts: NOW + 2000, utm_campaign: 'retargeting', utm_id: '3300', utm_content: 'story' }),
    consent_ads: 1, consent_analytics: 1,
  });
  const again = createOrMergeLead(h.db, { phone: '0500000099', listingId: 'BONA-002' }, {
    channel: 'form', matchMethod: 'form', sessionId: 'sess-return', now: NOW + 2000,
  });
  assert.equal(again.created, false);
  assert.equal(again.lead.lead_id, first.lead.lead_id);
  assert.equal(again.lead.first_touch.utm_campaign, 'villas_aug');
  assert.equal(again.lead.last_touch.utm_campaign, 'retargeting');
  assert.equal(again.lead.campaign, 'retargeting');
  assert.equal(again.lead.campaign_id, '3300');
  assert.equal(again.lead.content, 'story');
  assert.equal(again.lead.listing_id, 'BONA-001', 'a later path cannot replace a populated listing id');
  h.cleanup();
});

test('a stale session touch cannot regress a newer, more specific campaign attribution', () => {
  const h = harness();
  const first = createOrMergeLead(h.db, { phone: '0500000097' }, {
    channel: 'form', matchMethod: 'form', sessionId: 'mf3k2a-7b1c', now: NOW,
  });
  // A session whose last_touch timestamp is OLDER than the lead's own recorded last
  // touch (NOW - 10_000) — reusing a stale Ref code must not regress attribution.
  h.db.upsertSession({
    session_id: 'sess-stale', anon_id: ANON, ref: 'M4TR7S', started: NOW - 25_000, last_seen: NOW - 20_000,
    first_touch: touch({ ts: NOW - 25_000, utm_campaign: 'old-campaign', utm_id: '9000' }),
    last_touch: touch({ ts: NOW - 20_000, utm_campaign: 'old-campaign', utm_id: '9000' }),
  });
  const again = createOrMergeLead(h.db, { phone: '0500000097' }, {
    channel: 'form', matchMethod: 'form', sessionId: 'sess-stale', now: NOW + 2000,
  });
  assert.equal(again.created, false);
  assert.equal(again.lead.lead_id, first.lead.lead_id);
  assert.equal(again.lead.campaign, 'villas_sep', 'the newer, already-recorded campaign is kept over an older session touch');
  h.cleanup();
});

test('a direct return cannot erase a lead\'s existing deterministic campaign', () => {
  const h = harness();
  const first = createOrMergeLead(h.db, { phone: '0500000098' }, {
    channel: 'form', matchMethod: 'form', sessionId: 'mf3k2a-7b1c', now: NOW,
  });
  h.db.upsertSession({
    session_id: 'sess-direct', anon_id: ANON, ref: 'M4TR7Q', started: NOW + 1000, last_seen: NOW + 2000,
    first_touch: { ts: NOW + 1000, landing: '/', referrer: null },
    last_touch: { ts: NOW + 2000, landing: '/properties/', referrer: null },
  });
  const again = createOrMergeLead(h.db, { phone: '0500000098' }, {
    channel: 'form', matchMethod: 'form', sessionId: 'sess-direct', now: NOW + 2000,
  });
  assert.equal(again.created, false);
  assert.equal(again.lead.lead_id, first.lead.lead_id);
  assert.equal(again.lead.source, 'meta');
  assert.equal(again.lead.campaign_id, '1203');
  assert.equal(again.lead.last_touch.utm_id, '1203');
  h.cleanup();
});

test('a lead with no usable phone still merges on its WhatsApp jid or lid', () => {
  const h = harness();
  const a = createOrMergeLead(h.db, { waJid: '12345@lid', waLid: '12345@lid', name: 'Omar' }, { channel: 'whatsapp', matchMethod: 'keyword', now: NOW, dataDir: h.dataDir });
  assert.equal(a.created, true);
  assert.equal(a.lead.phone_e164, null);
  assert.equal(a.lead.source, 'whatsapp_organic');
  assert.equal(a.lead.medium, '(none)');
  const b = createOrMergeLead(h.db, { waJid: '12345@lid', phone: 'abc' }, { channel: 'whatsapp', matchMethod: 'phone', now: NOW + 1 });
  assert.equal(b.created, false);
  assert.equal(b.lead.lead_id, a.lead.lead_id);
  // the same person later shows up with a real number: it is attached, not duplicated
  const c = createOrMergeLead(h.db, { waLid: '12345@lid', phone: '0555555555' }, { channel: 'whatsapp', matchMethod: 'phone', now: NOW + 2 });
  assert.equal(c.created, false);
  assert.equal(c.lead.phone_e164, '966555555555');
  assert.equal(h.db.getLeadByPhone('966555555555').lead_id, a.lead.lead_id);
  h.cleanup();
});

test('merging by phone wins over a jid, and merge by jid also fills a missing phone', () => {
  const h = harness();
  const a = createOrMergeLead(h.db, { phone: '0500000001', name: 'A' }, { channel: 'form', now: NOW });
  const b = createOrMergeLead(h.db, { phone: '0500000001', waJid: '966500000001@s.whatsapp.net' }, { channel: 'whatsapp', now: NOW + 1 });
  assert.equal(b.created, false);
  assert.equal(b.lead.lead_id, a.lead.lead_id);
  assert.equal(b.lead.wa_jid, '966500000001@s.whatsapp.net');
  h.cleanup();
});

test('without a session the source is the channel itself', () => {
  const h = harness();
  const f = createOrMergeLead(h.db, { phone: '0500000002', name: 'Form' }, { channel: 'form', matchMethod: 'form', now: NOW });
  assert.deepEqual([f.lead.source, f.lead.medium, f.lead.campaign, f.lead.session_id], ['form', '(none)', null, null]);
  const c = createOrMergeLead(h.db, { phone: '0500000003', name: 'Chat' }, { channel: 'concierge_chat', matchMethod: 'concierge', now: NOW });
  assert.equal(c.lead.source, 'concierge');
  assert.equal(c.lead.match_method, 'concierge');
  const v = createOrMergeLead(h.db, { phone: '0500000004' }, { channel: 'concierge_voice', matchMethod: 'concierge', now: NOW });
  assert.equal(v.lead.source, 'concierge');
  assert.equal(v.lead.channel, 'concierge_voice');
  const w = createOrMergeLead(h.db, { phone: '0500000005' }, { channel: 'whatsapp', matchMethod: 'keyword', now: NOW });
  assert.equal(w.lead.source, 'whatsapp_organic');
  const m = createOrMergeLead(h.db, { phone: '0500000006' }, { channel: 'bogus', matchMethod: 'bogus', now: NOW });
  assert.equal(m.lead.channel, 'manual');
  assert.equal(m.lead.match_method, 'phone');
  h.cleanup();
});

test('a Ref alone finds the session when no session id was given', () => {
  const h = harness();
  const { lead } = createOrMergeLead(h.db, { phone: '0500000007' }, { channel: 'whatsapp', matchMethod: 'ref', ref: 'k7q2xr', now: NOW });
  assert.equal(lead.session_id, 'mf3k2a-7b1c');
  assert.equal(lead.source, 'meta');
  assert.equal(lead.ref, 'K7Q2XR');
  const unknown = createOrMergeLead(h.db, { phone: '0500000008' }, { channel: 'whatsapp', matchMethod: 'ref', ref: 'ZZZZZZ', now: NOW });
  assert.equal(unknown.lead.session_id, null);
  assert.equal(unknown.lead.ref, 'ZZZZZZ', 'the code the visitor typed is kept even when it matches nothing');
  h.cleanup();
});

test('an event id passed in is linked to the lead, and a lead without any contact is still a lead', () => {
  const h = harness();
  h.db.insertEvent({ event_id: 'mf3k2a1b-form0001', ts: NOW, name: 'form_submit', anon_id: ANON, session_id: 'mf3k2a-7b1c' });
  const { lead } = createOrMergeLead(h.db, { name: 'Only a name' }, { channel: 'concierge_chat', matchMethod: 'concierge', eventId: 'mf3k2a1b-form0001', now: NOW });
  assert.equal(h.db.getEvent('mf3k2a1b-form0001').lead_id, lead.lead_id);
  assert.equal(lead.phone_e164, null);
  const second = createOrMergeLead(h.db, { name: 'Only a name' }, { channel: 'concierge_chat', matchMethod: 'concierge', now: NOW + 1 });
  assert.equal(second.created, true, 'nothing to merge on, so it is another enquiry');
  h.cleanup();
});

test('the owner note carries the source line and flags an inferred match', () => {
  const full = leadNote({
    lead_id: 'LEAD-20260906-abcdef12', name: 'Sara', phone_e164: '966500000000', interest: 'villa', district: 'Al Shati', listing_id: 'BONA-W003',
    source: 'meta', medium: 'paid', campaign: 'villas_sep', ref: 'K7Q2XR', match_method: 'ref', channel: 'whatsapp', created: NOW,
  });
  assert.match(full, /^\*Bona — new enquiry\*/);
  assert.match(full, /Phone: \+966500000000/);
  assert.match(full, /Property: BONA-W003/);
  assert.match(full, /Source: meta \/ paid · villas_sep · Ref K7Q2XR · BONA-W003/);
  assert.doesNotMatch(full, /Match:/);
  assert.match(full, /Channel: whatsapp · 2026-09-06T12:00:00\.000Z/);
  assert.match(full, /bona\.azoz\.uk/);
  assert.ok(!full.includes('{'));

  const inferred = leadNote({ phone_e164: '966500000000', source: 'meta', medium: 'paid', match_method: 'time_window', channel: 'whatsapp', created: NOW });
  assert.match(inferred, /Source: meta \/ paid\n/);
  assert.match(inferred, /Match: inferred \(time window\)/);

  const legacy = leadNote({ name: 'Sara', phone: '+966500000000', interest: 'villa', ts: '2026-09-05T20:00:00Z', source: 'concierge', channel: 'chat' });
  assert.match(legacy, /Source: concierge\n/);
  assert.match(legacy, /Channel: chat · 2026-09-05T20:00:00Z/);

  const plain = leadNote({ name: 'Sara' });
  assert.doesNotMatch(plain, /Source:/);
});

test('appendLead takes an id and a time when the caller already has them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-leads-'));
  const rec = appendLead(dir, { phone: '0500000000' }, { id: 'LEAD-20260906-deadbeef', ts: NOW, channel: 'whatsapp', source: 'meta', extra: { ref: 'K7Q2XR' } });
  assert.equal(rec.id, 'LEAD-20260906-deadbeef');
  assert.equal(rec.ts, '2026-09-06T12:00:00.000Z');
  assert.equal(rec.ref, 'K7Q2XR');
  const auto = appendLead(dir, { phone: '0500000000' });
  assert.match(auto.id, /^LEAD-\d{8}-[0-9a-f]{8}$/);
  fs.rmSync(dir, { recursive: true, force: true });
});

/* ---------------- the Bona inbox state (2026-09-28 plan P2-5; P2-6 superseded 2026-09-29) ---------------- */

test('a chat the owner started is in the inbox from birth, already answered, and never reported as an ad lead', () => {
  const h = harness();
  const cases = [['owner_outbound', '0522222222', '966522222222@s.whatsapp.net'], ['owner_added', '0533333333', '966533333333@s.whatsapp.net']];
  for (const [matchMethod, phone, waJid] of cases) {
    const { lead, created } = createOrMergeLead(h.db, { phone, waJid }, { channel: 'whatsapp', matchMethod, now: NOW, dataDir: h.dataDir });
    assert.equal(created, true, matchMethod);
    assert.equal(lead.match_method, matchMethod);
    assert.equal(lead.channel, 'whatsapp');
    assert.equal(lead.inbox_state, 'in', `${matchMethod}: the owner already vouched for it`);
    assert.equal(lead.inbox_since, NOW);
    // Its history floor: 24 h before his message (an automatic join, like a client's),
    // 30 days when he added the number himself.
    assert.equal(lead.history_from, NOW - (matchMethod === 'owner_added' ? 30 * 86_400_000 : 24 * 3_600_000), matchMethod);
    assert.equal(lead.first_inbound_ts, null, `${matchMethod}: the client has not written in — the owner did`);
    assert.equal(lead.first_reply_ts, NOW, `${matchMethod}: so nobody is waiting for a first reply`);
    assert.deepEqual(h.db.touchpointsForLead(lead.lead_id).map((t) => [t.event_type, t.meta.match_method]), [['lead_created', matchMethod]]);
  }
  assert.deepEqual(h.db.dueFanout(NOW + 1000), [], 'no click behind either, so the ad platforms hear nothing');
  assert.equal(h.db.fanoutCounts().pending, 0);
  assert.equal(h.db.countWaitingLeads(), 0, 'neither is in the waiting queue the Hermes watchdog reads');
  assert.equal(h.db.recentEvents({ name: 'lead_created' }).length, 2, 'each keeps its own history row; only the ad queue is skipped');
  assert.equal(h.jsonl().length, 2, 'both are still enquiries in the raw log');
  h.cleanup();
});

test('an owner method merging into a lead never moves when the client first wrote, and vouching is not answering', () => {
  const h = harness();
  const wrote = createOrMergeLead(h.db, { phone: '0500000010' }, { channel: 'whatsapp', matchMethod: 'keyword', now: NOW });
  assert.equal(wrote.lead.first_inbound_ts, NOW);
  const added = createOrMergeLead(h.db, { phone: '0500000010' }, { channel: 'whatsapp', matchMethod: 'owner_added', now: NOW + 5000 });
  assert.equal(added.created, false);
  assert.equal(added.lead.lead_id, wrote.lead.lead_id);
  assert.equal(added.lead.first_inbound_ts, NOW, "still measured from the client's own first message");
  assert.equal(added.lead.first_reply_ts, null, 'the owner vouching for a chat does not answer it');
  assert.equal(added.lead.inbox_state, 'in');
  assert.equal(added.lead.inbox_since, NOW + 5000);
  assert.equal(added.lead.history_from, NOW + 5000 - 30 * 86_400_000, 'lifted in by the owner: 30 days back');
  assert.deepEqual(h.db.touchpointsForLead(wrote.lead.lead_id).map((t) => t.event_type), ['lead_created', 'owner_contact'], 'the owner reaching out is not an inbound message');

  // A lead that never wrote in at all keeps no inbound time through an owner merge either.
  const form = createOrMergeLead(h.db, { phone: '0500000011' }, { channel: 'form', matchMethod: 'form', now: NOW });
  const reached = createOrMergeLead(h.db, { phone: '0500000011', waJid: '966500000011@s.whatsapp.net' }, { channel: 'whatsapp', matchMethod: 'owner_outbound', now: NOW + 1 });
  assert.equal(reached.lead.lead_id, form.lead.lead_id);
  assert.equal(reached.lead.first_inbound_ts, null);
  assert.equal(reached.lead.wa_jid, '966500000011@s.whatsapp.net', 'the merge still fills what is empty');
  assert.equal(h.db.fanoutCounts().pending, 8, 'only the two creations fanned out; the merges added nothing');
  h.cleanup();
});

test('a form or a concierge lead is born undecided: a phone nobody verified never decides a WhatsApp chat (D9)', () => {
  const h = harness();
  for (const [channel, matchMethod, phone] of [['form', 'form', '0500000020'], ['concierge_chat', 'concierge', '0500000021'], ['concierge_voice', 'concierge', '0500000022']]) {
    const { lead } = createOrMergeLead(h.db, { phone }, { channel, matchMethod, now: NOW });
    // Anyone can type anyone's number into the form or tell it to Dana: the chat under that
    // number is decided by a certain signal on WhatsApp, or by the owner, never by this.
    assert.equal(lead.inbox_state, null, channel);
    assert.equal(lead.inbox_since, null, channel);
    assert.equal(lead.first_reply_ts, null, `${channel}: a real enquiry is still owed a reply`);
  }
  assert.equal(h.db.fanoutCounts().pending, 12, 'and each is still reported to the ad platforms');
  h.cleanup();
});

test('a form or concierge merge never lifts a missing or unsure state, and never moves an in or out chat', () => {
  const h = harness();
  const make = (phone, state) => {
    const { lead } = createOrMergeLead(h.db, { phone }, { channel: 'whatsapp', matchMethod: 'keyword', now: NOW });
    if (state) h.db.updateLead(lead.lead_id, { inbox_state: state, inbox_since: state === 'in' ? NOW : null });
    return lead.lead_id;
  };
  const none = make('0500000030', null);
  const unsure = make('0500000031', 'unsure');
  const out = make('0500000032', 'out');
  const already = make('0500000033', 'in');
  createOrMergeLead(h.db, { phone: '0500000030' }, { channel: 'form', matchMethod: 'form', now: NOW + 1000 });
  createOrMergeLead(h.db, { phone: '0500000031' }, { channel: 'concierge_chat', matchMethod: 'concierge', now: NOW + 1000 });
  createOrMergeLead(h.db, { phone: '0500000032' }, { channel: 'form', matchMethod: 'form', now: NOW + 1000 });
  createOrMergeLead(h.db, { phone: '0500000033' }, { channel: 'concierge_voice', matchMethod: 'concierge', now: NOW + 1000 });
  const state = (id) => { const l = h.db.getLead(id); return [l.inbox_state, l.inbox_since]; };
  assert.deepEqual(state(none), [null, null], 'a number typed into the form proves nothing about the chat under it');
  assert.deepEqual(state(unsure), ['unsure', null], 'still the owner\'s to decide');
  assert.deepEqual(state(out), ['out', null], '"not a client" is the owner\'s word, and a form cannot overrule it');
  assert.deepEqual(state(already), ['in', NOW], 'already in: the date it joined stays');
  h.cleanup();
});

test('a WhatsApp message never decides the inbox here — the poller does — and neither does a manual lead', () => {
  const h = harness();
  ['ref', 'phone', 'keyword', 'time_window', 'ad_meta'].forEach((matchMethod, i) => {
    const { lead } = createOrMergeLead(h.db, { phone: `05000000${40 + i}` }, { channel: 'whatsapp', matchMethod, now: NOW });
    assert.deepEqual([lead.inbox_state, lead.inbox_since], [null, null], matchMethod);
  });
  const manual = createOrMergeLead(h.db, { phone: '0500000050' }, { channel: 'manual', now: NOW });
  assert.equal(manual.lead.inbox_state, null);

  const guessed = createOrMergeLead(h.db, { phone: '0500000051' }, { channel: 'whatsapp', matchMethod: 'keyword', now: NOW });
  h.db.updateLead(guessed.lead.lead_id, { inbox_state: 'unsure' });
  const again = createOrMergeLead(h.db, { phone: '0500000051' }, { channel: 'whatsapp', matchMethod: 'ref', ref: 'K7Q2XR', now: NOW + 1 });
  assert.equal(again.lead.inbox_state, 'unsure', 'even a Ref line merging here leaves the state to the poller');
  h.cleanup();
});

test('a number the owner only added is owed a reply once the client writes; a chat he opened by writing is not', () => {
  const h = harness();
  const added = createOrMergeLead(h.db, { phone: '0500000060', waJid: '966500000060@s.whatsapp.net' }, { channel: 'whatsapp', matchMethod: 'owner_added', now: NOW });
  const opened = createOrMergeLead(h.db, { phone: '0500000061', waJid: '966500000061@s.whatsapp.net' }, { channel: 'whatsapp', matchMethod: 'owner_outbound', now: NOW });
  assert.equal(h.db.countWaitingLeads(), 0, 'nobody has written in yet, so nobody is waiting');

  const wrote = createOrMergeLead(h.db, { phone: '0500000060' }, { channel: 'whatsapp', matchMethod: 'phone', now: NOW + 60_000 });
  assert.equal(wrote.lead.lead_id, added.lead.lead_id);
  assert.equal(wrote.lead.first_inbound_ts, NOW + 60_000);
  assert.equal(wrote.lead.first_reply_ts, null, 'adding a number is not answering it: the client\'s own message starts the clock');
  assert.equal(wrote.lead.inbox_state, 'in');

  const answered = createOrMergeLead(h.db, { phone: '0500000061' }, { channel: 'whatsapp', matchMethod: 'phone', now: NOW + 60_000 });
  assert.equal(answered.lead.lead_id, opened.lead.lead_id);
  assert.equal(answered.lead.first_inbound_ts, NOW + 60_000);
  assert.equal(answered.lead.first_reply_ts, NOW, 'the owner wrote first, so this client is answering him');

  assert.deepEqual(h.db.waitingLeads().map((l) => l.lead_id), [added.lead.lead_id], 'the Hermes watchdog reads this queue');
  assert.equal(h.db.countWaitingLeads(), 1);

  // Once somebody has answered, a later message never takes that answer back.
  h.db.updateLead(added.lead.lead_id, { first_reply_ts: NOW + 120_000 });
  const later = createOrMergeLead(h.db, { phone: '0500000060' }, { channel: 'whatsapp', matchMethod: 'phone', now: NOW + 180_000 });
  assert.equal(later.lead.first_reply_ts, NOW + 120_000);
  assert.equal(later.lead.first_inbound_ts, NOW + 60_000);
  assert.equal(h.db.countWaitingLeads(), 0);
  h.cleanup();
});

test('a message older than the owner\'s add, read late, neither starts the clock nor takes the add\'s answer back', () => {
  // A poller days behind (an outage) reads a message sent before the owner added the chat.
  // On time it would have been read while there was no lead to merge into, so the added
  // chat would still be answered: late, it must come out the same. Its later messages do
  // start the clock.
  const h = harness();
  const added = createOrMergeLead(h.db, { phone: '0500000062', waJid: '966500000062@s.whatsapp.net' }, { channel: 'whatsapp', matchMethod: 'owner_added', now: NOW });
  const old = createOrMergeLead(h.db, { phone: '0500000062' }, { channel: 'whatsapp', matchMethod: 'phone', now: NOW - 40 * 86_400_000 });
  assert.equal(old.lead.lead_id, added.lead.lead_id);
  assert.equal(old.lead.first_inbound_ts, null, 'the clock does not start 40 days before the chat was added');
  assert.equal(old.lead.first_reply_ts, NOW, 'the add\'s stamp stays');
  assert.equal(h.db.countWaitingLeads(), 0);
  const recent = createOrMergeLead(h.db, { phone: '0500000062' }, { channel: 'whatsapp', matchMethod: 'phone', now: NOW - 1 });
  assert.equal(recent.lead.first_inbound_ts, null, 'nor a millisecond before');
  const after = createOrMergeLead(h.db, { phone: '0500000062' }, { channel: 'whatsapp', matchMethod: 'phone', now: NOW + 60_000 });
  assert.equal(after.lead.first_inbound_ts, NOW + 60_000, 'a message after the add is owed a reply');
  assert.equal(after.lead.first_reply_ts, null);
  assert.equal(h.db.countWaitingLeads(), 1);
  // Any other lead keeps the Phase 1 rule: a late message sets an empty clock whenever it was sent.
  const form = createOrMergeLead(h.db, { phone: '0500000063' }, { channel: 'form', matchMethod: 'form', now: NOW });
  const late = createOrMergeLead(h.db, { phone: '0500000063' }, { channel: 'whatsapp', matchMethod: 'phone', now: NOW - 86_400_000 });
  assert.equal(late.lead.lead_id, form.lead.lead_id);
  assert.equal(late.lead.first_inbound_ts, NOW - 86_400_000);
  h.cleanup();
});

/* ---------------- PR-F2b (DESIGN §3.1-3.2, §11.1): the own-number and owner-test match methods ---------------- */

test("'own_number' is stored as itself and is a client's own enquiry: reported to the ad queue, no inbox state from here", () => {
  const h = harness();
  const { lead, created } = createOrMergeLead(h.db, { phone: '0500000071', waJid: '966500000071@s.whatsapp.net' }, { channel: 'whatsapp', matchMethod: 'own_number', now: NOW, dataDir: h.dataDir });
  assert.equal(created, true);
  assert.equal(lead.match_method, 'own_number', 'a known method, not the phone fallback');
  assert.equal(lead.inbox_state, null, 'the poller decides the inbox state (PR-A1)');
  assert.equal(lead.first_inbound_ts, NOW, 'the client wrote in');
  assert.equal(lead.first_reply_ts, null);
  assert.equal(h.db.fanoutCounts().pending, 4);
  h.cleanup();
});

test("'reach' (Bona Reach wrote first to an old TK lead) is an owner method: in from birth, already answered, never an ad lead", () => {
  const h = harness();
  const { lead, created } = createOrMergeLead(h.db, { phone: '966500000073', waJid: '966500000073@s.whatsapp.net', language: 'ar' }, { channel: 'whatsapp', matchMethod: 'reach', now: NOW, dataDir: h.dataDir });
  assert.equal(created, true);
  assert.deepEqual([lead.match_method, lead.inbox_state, lead.first_inbound_ts, lead.first_reply_ts], ['reach', 'in', null, NOW]);
  assert.equal(h.db.fanoutCounts().pending, 0, 'Bona writing first is no ad conversion');
  assert.equal(h.db.countWaitingLeads(), 0, 'nobody is waiting on a reply from Bona');
  h.cleanup();
});

test("'owner_test' (the owner's own test chat) is an owner method: in from birth, already answered, never an ad lead", () => {
  const h = harness();
  const { lead, created } = createOrMergeLead(h.db, { phone: '0500000072', waJid: '966500000072@s.whatsapp.net' }, { channel: 'whatsapp', matchMethod: 'owner_test', now: NOW, dataDir: h.dataDir });
  assert.equal(created, true);
  assert.equal(lead.match_method, 'owner_test');
  assert.equal(lead.inbox_state, 'in');
  assert.equal(lead.history_from, NOW - 24 * 3_600_000, 'the automatic-join floor; PR-A1 sets the test floor itself');
  assert.equal(lead.first_inbound_ts, null);
  assert.equal(lead.first_reply_ts, NOW, 'the Hermes watchdog never waits on the owner');
  assert.equal(h.db.fanoutCounts().pending, 0, 'the owner testing is no ad conversion');
  assert.equal(h.db.countWaitingLeads(), 0);
  h.cleanup();
});
