/**
 * Bot brochure rule (switch `bot_brochure_ask`): the assistant sends a property PDF only when the client asked, and once per home
 * per chat whoever sent the first one. OFF = today's behaviour. Fake people, fake fetch, in-memory db; nothing leaves the process.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createToolHandlers } from '../lib/tools.mjs';
import { createDanaCommit } from '../lib/dana-commit.mjs';
import { botPdfInOutbox, brochureCaption, createLedger } from '../lib/property-ledger.mjs';
import { askedInBatch, createBrochureRule } from '../lib/brochure-ask.mjs';
import { brainReply } from '../lib/brain/fake.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import { createStore } from '../lib/store.mjs';
import { createPublishedUnits } from '../lib/published-units.mjs';
import { openDb } from '../lib/db.mjs';

const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: 'https://bona.example.com' });
const NOW = Date.UTC(2026, 11, 2, 6);
const LEAD_ID = 'LEAD-20261201-0000b4aa';
const MB = 1024 * 1024;
const W3 = inventory.find('BONA-W003');
const W4 = inventory.all().find((l) => l.brochureUrl && l.id !== 'BONA-W003' && !['BONA-W011', 'BONA-W018', 'BONA-W024'].includes(l.id));
const heads = (n = 3) => new Response(null, { status: 200, headers: { 'content-length': String(n * MB) } });

function rig({ on = true, asked = () => true, ledger = true, introduced = 1 } = {}) {
  const db = openDb(':memory:');
  const led = createLedger({ db, now: () => NOW });
  const calls = { asked: 0, heads: 0, ledgerReads: 0 };
  const realRead = led.alreadySent;
  const wrapped = { ...led, alreadySent: (...a) => { calls.ledgerReads += 1; return realRead(...a); } };
  const rule = { on: () => (typeof on === 'function' ? on() : on), asked: (lead) => { calls.asked += 1; return asked(lead); }, ledger: ledger === true ? wrapped : ledger };
  const tools = createToolHandlers({
    inventory, store: createStore(), db, siteUrl: 'https://bona.example.com', env: {}, sendWhatsApp: async () => ({ ok: true }),
    publishedUnits: createPublishedUnits({ fetch: async () => { throw new Error('no network'); } }),
    ownerTest: { autoMode: () => true }, now: () => NOW,
    fetchImpl: async () => { calls.heads += 1; return heads(); },
    ...(rule && ledger !== 'none' ? { brochureRule: rule } : {}),
  });
  db.insertLead({ lead_id: LEAD_ID, created: NOW - 3_600_000, updated: NOW - 3_600_000, stage: 'new', phone_e164: '966500000041', name: 'Sara Example', channel: 'whatsapp', inbox_state: 'in', inbox_since: NOW - 3_600_000, inbox_via: 'own_number', dana_introduced: introduced });
  const brochure = async (id = 'BONA-W003') => JSON.parse(await tools.run('send_brochure', {
    chat: { chat_id: `wa:${LEAD_ID}`, metadata: { source: 'bona-whatsapp', lead_id: LEAD_ID }, retell_llm_dynamic_variables: { language: 'en', locale: 'en' } }, args: { listing_id: id },
  }, { inProcess: true }));
  return { db, led, calls, brochure, tools, cleanup: () => db.close() };
}
const PDF_OK = { will_send: 'pdf', reason: 'ok', note: 'The PDF goes right after your message: say one short line that you are sending it.' };

test('OFF: send_brochure answers exactly as without the rule, and the rule is never asked (no ask check, no ledger read)', async () => {
  const off = rig({ on: false, asked: () => { throw new Error('must not be asked'); }, ledger: { alreadySent() { throw new Error('must not be read'); } } });
  const none = rig({ ledger: 'none' });
  try {
    for (const id of ['BONA-W003', 'BONA-W011', 'BONA-W999', W4.id, 'BONA-W003']) {
      assert.deepEqual(await off.brochure(id), await none.brochure(id), id);
    }
    assert.equal(off.calls.asked, 0);
    // Unreadable switch = OFF.
    const broken = rig({ on: () => { throw new Error('db gone'); } });
    try { assert.deepEqual(await broken.brochure(), PDF_OK); assert.equal(broken.calls.asked, 0); } finally { broken.cleanup(); }
  } finally { off.cleanup(); none.cleanup(); }
});

test('ON, the client did not ask: will_send false / not_asked, no HEAD, no promise; a later ask gets the PDF', async () => {
  let asked = false;
  const r = rig({ asked: () => asked });
  try {
    const out = await r.brochure();
    assert.equal(out.will_send, false);
    assert.equal(out.reason, 'not_asked');
    assert.equal(r.calls.heads, 0, 'no HEAD for a PDF nobody asked for');
    asked = true;
    assert.deepEqual(await r.brochure(), PDF_OK);
  } finally { r.cleanup(); }
});

test('ON: an ask check that throws counts as "not asked" (fail closed)', async () => {
  const r = rig({ asked: () => { throw new Error('boom'); } });
  try { assert.equal((await r.brochure()).reason, 'not_asked'); } finally { r.cleanup(); }
});

test('ON, once per home per chat: a ledger row of ANY sender turns the PDF into the link (reason already_sent); another home is free', async () => {
  for (const origin of ['bot', 'human', 'mcp']) {
    const r = rig();
    try {
      r.led.record({ leadId: LEAD_ID, listingId: 'BONA-W003', mode: 'pdf', origin, status: 'accepted' });
      const out = await r.brochure('BONA-W003');
      assert.deepEqual([out.will_send, out.reason, out.url], ['link', 'already_sent', W3.brochureUrl], origin);
      assert.equal(r.calls.heads, 0, 'no HEAD, no promise');
      assert.equal((await r.brochure(W4.id)).will_send, 'pdf', `${origin}: another home is a different PDF`);
    } finally { r.cleanup(); }
  }
  // An uncertain send counts as sent; a LINK-only row does not block the PDF.
  const u = rig();
  try {
    u.led.record({ leadId: LEAD_ID, listingId: 'BONA-W003', mode: 'link', origin: 'human', status: 'accepted' });
    assert.equal((await u.brochure()).will_send, 'pdf');
    u.led.record({ leadId: LEAD_ID, listingId: 'BONA-W003', mode: 'pdf', origin: 'bot', status: 'uncertain' });
    assert.equal((await u.brochure()).reason, 'already_sent');
  } finally { u.cleanup(); }
});

test('ON: an unreadable ledger fails closed to the link (never a second PDF)', async () => {
  const r = rig({ ledger: { alreadySent() { throw new Error('no such table'); } } });
  try {
    const out = await r.brochure();
    assert.deepEqual([out.will_send, out.reason], ['link', 'ledger_unreadable']);
  } finally { r.cleanup(); }
});

test('ON: the old limits still win in their own order (held, no brochure, unknown home, first message = link)', async () => {
  const r = rig({ introduced: 0 });
  try {
    assert.equal((await r.brochure('BONA-W011')).reason, 'held');
    assert.equal((await r.brochure('BONA-W999')).reason, 'not_found');
    const first = await r.brochure();
    assert.deepEqual([first.will_send, first.reason], ['link', 'first_message']);
  } finally { r.cleanup(); }
});

/* ---------------- the commit hook ---------------- */

const pdfCall = { name: 'send_brochure', args: { listing_id: 'BONA-W003' }, result: { will_send: 'pdf', reason: 'ok' } };
const LEAD = { lead_id: LEAD_ID };
const commit = (o = {}) => createDanaCommit({ inventory, log: () => {}, ...o });

test('commit: no ask → the PDF bubble is dropped, the text stays; an ask → the document; no dep or OFF (dep says true) → today', async () => {
  const seen = [];
  const no = await commit({ asked: (lead, ts) => { seen.push([lead.lead_id, ts]); return false; } }).afterPreSend({ lead: LEAD, turn: brainReply('Here you go.', { tools: [pdfCall] }), text: 'Here you go.', language: 'en', coversTs: 123 });
  assert.deepEqual(no.bubbles, [{ kind: 'text', text: 'Here you go.' }]);
  assert.deepEqual(seen, [[LEAD_ID, 123]], 'asked(lead, coversTs)');
  for (const dep of [{ asked: () => true }, {}]) {
    const out = await commit(dep).afterPreSend({ lead: LEAD, turn: brainReply('Here you go.', { tools: [pdfCall] }), text: 'Here you go.', language: 'en', coversTs: 123 });
    assert.deepEqual(out.bubbles.map((b) => b.kind), ['text', 'document']);
  }
  const boom = await commit({ asked: () => { throw new Error('x'); } }).afterPreSend({ lead: LEAD, turn: brainReply('Hi.', { tools: [pdfCall] }), text: 'Hi.', language: 'en', coversTs: 1 });
  assert.deepEqual(boom.bubbles, [{ kind: 'text', text: 'Hi.' }], 'a throwing check never sends');
});

test('commit: the ask check runs only when a PDF is wanted; a link or no brochure call never asks', async () => {
  let n = 0;
  const c = commit({ asked: () => { n += 1; return false; } });
  await c.afterPreSend({ lead: LEAD, turn: brainReply('Hi.'), text: 'Hi.', language: 'en' });
  await c.afterPreSend({ lead: LEAD, turn: brainReply('Hi.', { tools: [{ ...pdfCall, result: { will_send: 'link', url: W3.brochureUrl } }] }), text: 'Hi.', language: 'en' });
  assert.equal(n, 0);
});

/* ---------------- which messages count as "the client asked" (R1 B3: exactly Dana's batch) ---------------- */

test('askedInBatch: only the batch counts; nothing registered or a non-batch is "not asked"', () => {
  const m = (ts, text) => ({ direction: 'in', ts, text });
  assert.equal(askedInBatch([m(1, 'hello'), m(2, 'ابي البروشور')]), true);
  assert.equal(askedInBatch([m(1, 'what is the price?')]), false);
  assert.equal(askedInBatch([]), false);
  assert.equal(askedInBatch(null), false);
  assert.equal(askedInBatch([null, { ts: 'x', text: 5 }]), false);
});

test('createBrochureRule: tool time and commit time read the SAME registered batch; unregistered = not asked; OFF = true', () => {
  let on = true;
  const r = createBrochureRule({ isOn: () => on });
  const lead = { lead_id: 'L-1' };
  const batch = [{ ts: 1, text: 'send me the brochure' }];
  assert.equal(r.toolAsked(lead), false, 'no batch registered');
  r.setBatch('L-1', batch);
  assert.equal(r.toolAsked(lead), true);
  assert.equal(r.askedUnlessOff(lead, 1, batch), true);
  assert.equal(r.askedUnlessOff(lead, 1, [{ ts: 2, text: 'price?' }]), false, 'the commit judges the batch it is given');
  assert.equal(r.askedUnlessOff(lead, 1, null), false);
  r.clearBatch('L-1');
  assert.equal(r.toolAsked(lead), false, 'cleared after the turn');
  on = false;
  assert.equal(r.askedUnlessOff(lead, 1, null), true, 'OFF changes nothing');
  assert.equal(r.on(), false);
  assert.equal(createBrochureRule({ isOn: () => { throw new Error('x'); } }).on(), false);
});

/* ---------------- fix round 1: B4 (commit hook drops a PDF that already went), B6 (second source: the outbox) ---------------- */

test('R1 B4: the commit hook drops a PDF that already went (any sender); unreadable = drop; false or no dep = today', async () => {
  const turn = () => brainReply('Here you go.', { tools: [pdfCall] });
  const seen = [];
  const went = await commit({ pdfWent: (lead, id) => { seen.push([lead.lead_id, id]); return true; } }).afterPreSend({ lead: LEAD, turn: turn(), text: 'Here you go.', language: 'en', coversTs: 1 });
  assert.deepEqual(went.bubbles, [{ kind: 'text', text: 'Here you go.' }]);
  assert.deepEqual(seen, [[LEAD_ID, 'BONA-W003']]);
  const boom = await commit({ pdfWent: () => { throw new Error('db'); } }).afterPreSend({ lead: LEAD, turn: turn(), text: 'x', language: 'en', coversTs: 1 });
  assert.deepEqual(boom.bubbles.map((b) => b.kind), ['text']);
  for (const dep of [{ pdfWent: () => false }, {}]) {
    const out = await commit(dep).afterPreSend({ lead: LEAD, turn: turn(), text: 'x', language: 'en', coversTs: 1 });
    assert.deepEqual(out.bubbles.map((b) => b.kind), ['text', 'document']);
  }
});

test('R1 B6: the AI\'s own document rows in the outbox are a second source; a team member\'s document counts for the chat\'s day while the rule is ON only', async () => {
  const outbox = (r, over) => r.db.db.prepare(`INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, key_id, created, updated, media_kind, staff_media)
    VALUES (?,?,?,?,NULL,?,?,NULL,?,?,?,?)`).run(over.id, LEAD_ID, '966500000041@s.whatsapp.net', over.text, over.kind, over.status ?? 'accepted', NOW - 3_600_000, NOW - 3_600_000, over.media ?? null, over.staff ?? null);
  // The ledger knows nothing (older PDF, or its write failed): the outbox caption still says which brochure went.
  const a = rig();
  try {
    outbox(a, { id: 'SND-OLD-1', text: 'BONA-W003 brochure', kind: 'dana', media: 'document' });
    const out = await a.brochure('BONA-W003');
    assert.deepEqual([out.will_send, out.reason], ['link', 'already_sent']);
    // The same for the caption of an Arabic chat, and only for that listing.
    assert.equal(botPdfInOutbox(a.db, LEAD_ID, 'BONA-W005'), false);
    outbox(a, { id: 'SND-AR-1', text: brochureCaption('BONA-W005', 'ar'), kind: 'dana', media: 'document' });
    outbox(a, { id: 'SND-AR-2', text: brochureCaption('BONA-W0061', 'ar'), kind: 'dana', media: 'document' });
    assert.deepEqual(['BONA-W005', 'BONA-W006', 'BONA-W0061'].map((id) => botPdfInOutbox(a.db, LEAD_ID, id)), [true, false, true]);
    outbox(a, { id: 'SND-OLD-2', text: 'BONA-W004 brochure', kind: 'dana', media: 'document', status: 'failed' });
    assert.notEqual((await a.brochure(W4.id)).reason, 'already_sent', 'a failed row is no send');
  } finally { a.cleanup(); }
  // A team member's document an hour ago: today's gate counts only the AI's rows, the rule ON also counts that one.
  const on = rig();
  const off = rig({ on: false });
  try {
    for (const r of [on, off]) outbox(r, { id: 'SND-STAFF-1', text: 'look', kind: 'staff', staff: 'document' });
    assert.equal((await on.brochure()).reason, 'pdf_today');
    assert.equal((await off.brochure()).will_send, 'pdf', 'OFF = today');
  } finally { on.cleanup(); off.cleanup(); }
});
