/**
 * PR-F2b (PLAN T05; DESIGN §2, §7.1, §8.4; DESIGN-brain §3.2): the module seams the later PRs
 * fill. Every stub keeps today's behaviour, and createApp builds each one, injects it where its
 * real version will be read, and lets a test hand in its own. Nothing leaves the process: every
 * fetch is a fake and no test listens on a public address.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../index.mjs';
import { openDb } from '../lib/db.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import { DEFAULT_ORIGINS } from '../lib/cors.mjs';
import { leadNote } from '../lib/leads.mjs';
import { BATCH_MS, PER_DAY, PER_CHAT_PER_HOUR, MAX_LINKS } from '../lib/dana-wa.mjs';
import { SEND_PER_MIN, SEND_PER_DAY } from '../lib/wa-send.mjs';
import { createOwnerTest } from '../lib/owner-test.mjs';
import { createOwnerNotes, FORM_NOTIFY_WAIT_MS } from '../lib/owner-notes.mjs';
import { createViewing } from '../lib/viewing.mjs';
import { createWaLink } from '../lib/wa-link.mjs';
import { createPacing } from '../lib/pacing.mjs';
import { createPushPolicy } from '../lib/push-policy.mjs';
import { endsAt } from './helpers/time.mjs';
import { createDanaCommit } from '../lib/dana-commit.mjs';
import { createMail } from '../lib/mail/index.mjs';
import { createBrain } from '../lib/brain.mjs';

const NOW = 1_790_500_000_000;
const DAY = 86_400_000;
const SITE = 'https://bona.azoz.uk';
/** A test owner (BONA_OWNER_JID): the note goes to him, never to the code's default owner. */
const OWNER_DIGITS = '966500000009';
const ENV = { EVOLUTION_API_URL: 'http://evo.test/', EVOLUTION_API_KEY: 'k', BONA_WA_INSTANCE: 'abdulaziz-personal', BONA_OWNER_JID: `${OWNER_DIGITS}@s.whatsapp.net` };
const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: SITE });

/* ---------------- each stub keeps today's behaviour ---------------- */

test('owner-test stub: no test, no own rule, no auto mode, no command', () => {
  const t = createOwnerTest();
  assert.equal(t.active(), false);
  assert.equal(t.ownNumberOk(), false);
  assert.equal(t.autoMode({ lead_id: 'L-1', inbox_via: 'owner_test' }), false);
  assert.equal(t.autoMode(null), false);
  assert.equal(t.ownRuleFor({ jid: '966500000001@s.whatsapp.net' }), false);
  assert.equal(t.ownerLid(), null);
  assert.equal(t.command({ id: 'R-1', text: '#dana test on', fromMe: false }), false);
  assert.equal(t.onSettingChanged('owner_as_client', '1'), undefined);
  assert.deepEqual(t.health(), { rule: 'shared', ownerAsClient: false });
});

test('wa-link stub: identity fails closed, the link is taken as up, start/stop arm nothing', () => {
  const l = createWaLink();
  assert.equal(l.identityOk(), false);
  assert.equal(l.linkOk(), true);
  assert.equal(l.start(), undefined);
  assert.equal(l.stop(), undefined);
  assert.deepEqual(l.health(), { linkOk: true, identityOk: false });
});

test('viewing stub: nothing is bookable or booked; every hook is a no-op', async () => {
  const v = createViewing();
  assert.equal(v.configured, false);
  assert.deepEqual(await v.slots({ leadId: 'L-1' }), { bookable: false });
  assert.deepEqual(v.validate({ leadId: 'L-1' }), { ok: false, reason: 'off' });
  assert.deepEqual(await v.commitBooking({ leadId: 'L-1' }), { ok: false, reason: 'off' });
  assert.equal(v.cancelForLead('L-1'), 0);
  for (const fn of ['onTaskChange', 'onLeadLeaving', 'onPurge', 'tick']) assert.equal(v[fn]('L-1'), undefined, fn);
  assert.deepEqual(v.health(), { enabled: false, gcal: { configured: false, ok: false, lastErrorCode: null } });
});

test('pacing (PR-B3 replaced the stub; test/pacing.test.mjs pins it): with no BONA_WA_LINKED_AT the strictest tier, the exported caps', async () => {
  const p = createPacing();
  assert.notEqual(p.batchMs(), BATCH_MS, 'the brain path batches 4-7 s; BATCH_MS stays the legacy window');
  assert.equal(p.typingFloorMs({ chars: 400, newestTs: NOW }), 0, 'long past: no floor');
  assert.equal(await p.fifo(async () => 'sent later'), 'sent later');
  const t = p.tier(NOW);
  assert.deepEqual([t.PER_DAY, t.PER_CHAT_PER_HOUR, t.MAX_LINKS, t.SEND_PER_MIN, t.SEND_PER_DAY], [PER_DAY, PER_CHAT_PER_HOUR, MAX_LINKS, SEND_PER_MIN, SEND_PER_DAY]);
  assert.deepEqual(p.tier(NOW + 30 * DAY), t, 'no anchor: the strictest at any date');
  p.tier(NOW).PER_DAY = 1;
  assert.equal(p.tier(NOW).PER_DAY, PER_DAY, 'a caller cannot change the caps for the next one');
});

test("push-policy stub: today's poller hook, the phone alert first and then Dana's wake", () => {
  const seen = [];
  const policy = createPushPolicy({
    alerts: { notify: (...a) => seen.push(['notify', ...a]) },
    dana: { wake: (...a) => seen.push(['wake', ...a]) },
  });
  assert.equal(policy.onClientMessage('L-1', NOW), undefined);
  assert.deepEqual(seen, [['notify', 'L-1', { ts: NOW }], ['wake', 'L-1', NOW]]);
  assert.throws(() => createPushPolicy({ dana: { wake() {} } }), TypeError);
});

test('dana-commit stub: an answer is its text, one text bubble', async () => {
  const c = createDanaCommit();
  assert.deepEqual(await c.afterPreSend({ lead: { lead_id: 'L-1' }, turn: { messages: [] }, text: 'Hello', language: 'en', coversTs: NOW }),
    { bubbles: [{ kind: 'text', text: 'Hello' }] });
});

test('mail stub: not configured, nothing started', () => {
  const m = createMail();
  assert.equal(m.start(), undefined);
  assert.equal(m.stop(), undefined);
  assert.deepEqual(m.health(), { configured: false, ok: false, lastErrorCode: null, replies: false });
});

test("brain stub (DESIGN-brain §3.2): not configured; a turn is 'off', never a network call", async () => {
  let fetched = 0;
  const b = createBrain({ fetchImpl: async () => { fetched += 1; }, runTool: async () => { throw new Error('no tool may run'); } });
  assert.equal(b.configured, false);
  assert.deepEqual(await b.turn({ route: 'wa', leadId: 'L-1', language: 'en', history: [], batchText: 'hi' }), { ok: false, code: 'off' });
  assert.deepEqual(await b.classify({ text: 'hi' }), { error: 'off' });
  assert.deepEqual(b.health(), { configured: false, ok: false, backup: false });
  assert.deepEqual(b.ops(), {});
  assert.equal(fetched, 0);
});

test('owner-notes stub: only leadEvent does anything; every other kind is a no-op, and the health has nothing queued', async () => {
  const sent = [];
  const n = createOwnerNotes({ siteUrl: SITE, sendNote: async (t) => { sent.push(t); return { ok: true }; } });
  for (const [fn, args] of [['handover', [{ lead_id: 'L-1' }, { kind: 'request_human' }]], ['booking', ['B-1', { told: true }]],
    ['stopped', [{ lead_id: 'L-1' }, 'stop']], ['alert', ['wa_link_down', {}]], ['mail', [{ id: 'M-1' }]], ['command', ['R-1', '#dana status']],
    ['onPurge', ['L-1']], ['tick', []]]) {
    assert.equal(n[fn](...args), undefined, fn);
  }
  assert.equal(sent.length, 0);
  assert.deepEqual(n.health(), { enabled: true, ok: true });
  assert.equal(FORM_NOTIFY_WAIT_MS, 4000, "today's wait for the form's note");
});

/** A lead as the store returns it, with what leadNote prints. */
const LEAD = {
  lead_id: 'LEAD-20261127-0000aaaa', name: 'Sara Example', phone_e164: '966500000000', interest: 'villa', district: 'Al Rawdah',
  budget: '3M', listing_id: 'BONA-W003', source: 'form', medium: '(none)', channel: 'form', match_method: 'form', created: NOW,
};

test("owner-notes stub, why 'form': today's note byte for byte, notify_status sent or uncertain, the request waits at most the limit", async (t) => {
  const db = openDb(':memory:');
  try {
    db.insertLead({ lead_id: LEAD.lead_id, created: NOW, updated: NOW, channel: 'form', stage: 'new' });
    const receipt = (id) => db.db.prepare('INSERT INTO enquiry_receipts(event_id,payload_hash,lead_id,created) VALUES(?,?,?,?)').run(id, 'h', LEAD.lead_id, NOW);
    const status = (id) => db.db.prepare('SELECT notify_status FROM enquiry_receipts WHERE event_id=?').get(id).notify_status;
    const logs = [];
    const sent = [];
    const ok = createOwnerNotes({ db, siteUrl: SITE, log: (e) => logs.push(e), sendNote: async (text) => { sent.push(text); return { ok: true }; } });
    receipt('ev-ok-0000000001');
    await ok.leadEvent(LEAD, { why: 'form', created: true, eventId: 'ev-ok-0000000001' });
    assert.deepEqual(sent, [leadNote(LEAD, { siteUrl: SITE })]);
    // Pinned literally as well, so a change to leadNote() itself (not only to who calls it) fails here.
    assert.equal(sent[0], [
      '*Bona — new enquiry*', 'Name: Sara Example', 'Phone: +966500000000', 'Interest: villa', 'Area: Al Rawdah', 'Budget: 3M',
      'Property: BONA-W003', 'Source: form / (none) · BONA-W003', 'Channel: form · 2026-09-27T09:06:40.000Z', SITE,
    ].join('\n'));
    assert.equal(status('ev-ok-0000000001'), 'sent');
    // A merge is told too, as today (PR-B2 makes it `skipped`).
    await ok.leadEvent(LEAD, { why: 'form', created: false, eventId: 'ev-ok-0000000001' });
    assert.equal(sent.length, 2);

    const failed = createOwnerNotes({ db, siteUrl: SITE, log: (e) => logs.push(e), sendNote: async () => ({ ok: false, error: 'network' }) });
    receipt('ev-failed-000001');
    await failed.leadEvent(LEAD, { why: 'form', created: true, eventId: 'ev-failed-000001' });
    assert.equal(status('ev-failed-000001'), 'uncertain');
    assert.deepEqual(logs.at(-1), { evt: 'lead.wa_failed', id: LEAD.lead_id, error: 'network' });

    const threw = createOwnerNotes({ db, siteUrl: SITE, log: (e) => logs.push(e), sendNote: async () => { throw new Error('evolution down'); } });
    receipt('ev-threw-0000001');
    await threw.leadEvent(LEAD, { why: 'form', created: true, eventId: 'ev-threw-0000001' });
    assert.equal(status('ev-threw-0000001'), 'uncertain');
    assert.deepEqual(logs.at(-1), { evt: 'lead.wa_error', id: LEAD.lead_id, error: 'evolution down' });

    const slow = createOwnerNotes({ db, siteUrl: SITE, log: (e) => logs.push(e), formWaitMs: 30, sendNote: () => new Promise(() => {}) });
    receipt('ev-slow-00000001');
    await endsAt(t, 30, () => slow.leadEvent(LEAD, { why: 'form', created: true, eventId: 'ev-slow-00000001' }), 'the form request');
    assert.equal(status('ev-slow-00000001'), 'uncertain');
    assert.deepEqual(logs.at(-1), { evt: 'lead.wa_error', id: LEAD.lead_id, error: 'owner notification unconfirmed' });
    assert.doesNotMatch(JSON.stringify(logs), /Sara|966500000000|Rawdah/, 'never a name, a number or a word of the note');
  } finally {
    db.close();
  }
});

test("owner-notes stub, why 'wa' and 'concierge': the poller's and the concierge tool's notes, as they send them today", async () => {
  const logs = [];
  const sent = [];
  const n = createOwnerNotes({ siteUrl: SITE, log: (e) => logs.push(e), sendNote: async (t) => { sent.push(t); return { ok: false, error: 'disabled' }; } });
  await n.leadEvent(LEAD, { why: 'wa', created: false });
  assert.equal(sent.length, 0, 'the poller tells the owner only about a lead it created');
  await n.leadEvent(LEAD, { why: 'wa', created: true });
  assert.deepEqual(sent, [leadNote(LEAD, { siteUrl: SITE })]);
  assert.deepEqual(logs.at(-1), { level: 'warn', evt: 'wa.note.failed', leadId: LEAD.lead_id, error: 'disabled' });
  await n.leadEvent(LEAD, { why: 'joined', created: true });
  assert.equal(sent.length, 2, "an own-number join (PR-A1) is the poller's create until PR-B2");
  await n.leadEvent(LEAD, { why: 'concierge', created: false });
  assert.equal(sent.length, 3, 'the concierge tool tells the owner about every saved lead, as today');
  assert.deepEqual(logs.at(-1), { evt: 'lead.wa_failed', id: LEAD.lead_id, error: 'disabled' });
  const none = createOwnerNotes({ siteUrl: SITE, sendNote: null });
  assert.equal(await none.leadEvent(LEAD, { why: 'form', created: true }), undefined, 'no transport, nothing to do');
});

test("owner-notes stub: one transport, asked once: whatever it answers is the answer (no second way out; the form's note is on today's transport)", async () => {
  // Rollout decision for PR-F2b (Codex r2 P1 over Codex r1b #1): the stub has no fallback. Its
  // transport is today's (index.mjs `sendWhatsApp`), so no gate today's note never had stands in
  // its way, and nothing it refuses may go out another way. PR-B2 (T11) holds a refused note.
  const db = openDb(':memory:');
  try {
    db.insertLead({ lead_id: LEAD.lead_id, created: NOW, updated: NOW, channel: 'form', stage: 'new' });
    const receipt = (id) => db.db.prepare('INSERT INTO enquiry_receipts(event_id,payload_hash,lead_id,created) VALUES(?,?,?,?)').run(id, 'h', LEAD.lead_id, NOW);
    const status = (id) => db.db.prepare('SELECT notify_status FROM enquiry_receipts WHERE event_id=?').get(id).notify_status;
    const text = leadNote(LEAD, { siteUrl: SITE });
    let seq = 0;
    for (const why of ['form', 'concierge', 'wa']) {
      for (const error of ['sending_disabled', 'rate_limited', 'bad_text', 'bad_recipient', 'disabled', 'evolution-not-configured']) {
        const tried = [];
        const other = [];
        const n = createOwnerNotes({
          db, siteUrl: SITE,
          sendNote: async (t) => { tried.push(t); return { ok: false, error }; },
          // The round-1 option: handed in, it is not a transport any more.
          legacySend: async (t) => { other.push(t); return { ok: true }; },
        });
        seq += 1;
        const eventId = `ev-once-${String(seq).padStart(8, '0')}`;
        receipt(eventId);
        await n.leadEvent(LEAD, { why, created: true, eventId });
        assert.deepEqual(tried, [text], `${why}/${error}: asked once`);
        assert.deepEqual(other, [], `${why}/${error}: no second transport`);
        assert.equal(status(eventId), why === 'form' ? 'uncertain' : 'pending', `${why}/${error}: only the form's note writes the receipt`);
      }
    }
  } finally {
    db.close();
  }
});

/* ---------------- createApp builds and injects every seam ---------------- */

function build({ env = {}, config = {}, ...options } = {}) {
  const db = options.db ?? openDb(':memory:');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-seams-'));
  const logs = [];
  const app = createApp({
    config: {
      port: 0, host: '127.0.0.1', siteUrl: SITE, publicApi: 'https://bona-api.azoz.uk',
      dataDir, inventoryFile: WORKTREE_LISTINGS, origins: DEFAULT_ORIGINS, toolToken: 'a'.repeat(32),
      retellApiKey: 'test', retellMock: true, chatAgentId: 'agent_chat', voiceAgentId: 'agent_voice',
      maxBodyBytes: 16 * 1024, chatRatePerMin: 30, tokenRatePerMin: 6, toolRatePerMin: 600, toolAuthFailRatePerMin: 10,
      allowQueryToken: false, maxChatsPerDay: 300, maxCallsPerDay: 60, maxTurnsPerSession: 40, dashCookieDays: 30,
      env, ids: {}, version: '1.0.0', trustedProxies: [],
      ...config,
    },
    inventory, probeRetell: async () => 'ok', log: (e) => logs.push(e), now: () => NOW,
    danaOnMock: true, danaBatchMs: 0,
    ...options,
    db,
  });
  return {
    app, db, logs,
    listen: () => new Promise((resolve) => app.server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${app.server.address().port}`))),
    close: async () => {
      if (app.server.listening) await new Promise((resolve) => app.server.close(resolve));
      await app.dana.stop();
      await app.dashboard.auth.flush();
      db.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

const enquiry = (base, over = {}) => fetch(`${base}/v1/enquiry`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: SITE },
  body: JSON.stringify({ form: 'contact', name: 'Sara Example', phone: '0500000000', message: 'Interested in a villa', event_id: 'seams-form-0000001', ...over }),
});

test('createApp builds every seam module and exposes it; a module handed in is the one it uses', async () => {
  const mine = {
    ownerTest: createOwnerTest(), notes: createOwnerNotes(), viewing: createViewing(), waLink: createWaLink(), pacing: createPacing(),
    danaCommit: createDanaCommit(), mail: createMail(), brain: createBrain(),
  };
  const built = build({ sendWhatsApp: async () => ({ ok: true }) });
  const given = build({ sendWhatsApp: async () => ({ ok: true }), ...mine });
  try {
    for (const name of ['ownerTest', 'notes', 'viewing', 'waLink', 'pacing', 'pushPolicy', 'danaCommit', 'mail', 'brain']) {
      assert.ok(built.app[name] && typeof built.app[name] === 'object', `${name} is built`);
    }
    for (const [name, mod] of Object.entries(mine)) assert.equal(given.app[name], mod, `${name}: the one handed in`);
    assert.equal(built.app.brain.configured, false, 'no brain until PR-BR');
    assert.equal(built.app.viewing.configured, false);
  } finally {
    await built.close();
    await given.close();
  }
});

test("the form's owner note goes through notes.leadEvent (why 'form', created, the event id), then the Telegram hand-off as before", async () => {
  const calls = [];
  const notes = { ...createOwnerNotes(), leadEvent: async (lead, o) => { calls.push({ leadId: lead.lead_id, ...o }); } };
  const h = build({ sendWhatsApp: async () => { throw new Error('the form must not send its own note'); }, notes });
  try {
    const base = await h.listen();
    const res = await enquiry(base);
    assert.equal(res.status, 200);
    const { lead_id: leadId } = await res.json();
    assert.deepEqual(calls, [{ leadId, why: 'form', created: true, eventId: 'seams-form-0000001' }]);
    const again = await enquiry(base, { event_id: 'seams-form-0000002' });
    assert.equal(again.status, 200);
    assert.deepEqual(calls.at(-1), { leadId, why: 'form', created: false, eventId: 'seams-form-0000002' }, 'a merge is handed over too; the stub decides');
  } finally {
    await h.close();
  }
});

test("with a sendWhatsApp handed to createApp (the test seam), the form's note is today's lines plus the Lead link through it (PR-INT: the notes ledger), and the receipt says sent", async () => {
  const sent = [];
  const h = build({ sendWhatsApp: async (t) => { sent.push(t); return { ok: true }; } });
  try {
    const base = await h.listen();
    const { lead_id: leadId } = await (await enquiry(base)).json();
    assert.equal(sent.length, 1);
    assert.ok(sent[0].startsWith(`${leadNote(h.db.getLead(leadId), { siteUrl: SITE })}\nLead: `), sent[0]);
    assert.match(sent[0], new RegExp(`\\nLead: \\S+/dashboard/leads/${leadId}$`));
    assert.equal(h.db.db.prepare('SELECT notify_status FROM enquiry_receipts').get().notify_status, 'sent');
  } finally {
    await h.close();
  }
});

/**
 * Today's transport for the owner's note (index.mjs at 13e4954): lib/wa.mjs `sendText` over the
 * GLOBAL fetch, to BONA_OWNER_JID. It answers ok on any 2xx, key or no key. Here the global fetch
 * is a fake Evolution for evo.test, the loopback passes through (the test's own requests), and
 * anything else throws, so nothing leaves the process. The fetch handed to createApp is the one
 * sender's: the form's note must never reach it.
 */
async function withTodaysTransport(fn) {
  const real = globalThis.fetch;
  const posts = [];
  const sender = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('http://127.0.0.1:')) return real(url, init);
    if (!u.startsWith('http://evo.test/')) throw new Error(`no network in this test: ${u}`);
    posts.push({ url: u, apikey: init.headers?.apikey, body: JSON.parse(init.body) });
    return { ok: true, status: 201, text: async () => '{}' };
  };
  const senderFetch = async (url, init) => {
    sender.push({ url: String(url), body: JSON.parse(init.body) });
    return { ok: true, status: 201, text: async () => JSON.stringify({ key: { id: `KEY-${sender.length}` } }) };
  };
  try {
    return await fn({
      senderFetch,
      sends: () => posts.filter((p) => p.url === 'http://evo.test/message/sendText/abdulaziz-personal').map((p) => p.body),
      posts: () => posts,
      senderCalls: () => sender,
    });
  } finally {
    globalThis.fetch = real;
  }
}
const receiptOf = (h, eventId) => h.db.db.prepare('SELECT notify_status FROM enquiry_receipts WHERE event_id=?').get(eventId).notify_status;
const outboxRows = (h) => h.db.db.prepare('SELECT COUNT(*) AS n FROM wa_outbox').get().n;

test("without one, the form's note goes through the one sender as kind note (PR-INT): one outbox row without text or lead, nothing through lib/wa.mjs, sent", async () => {
  await withTodaysTransport(async (evo) => {
    const h = build({ env: ENV, fetchImpl: evo.senderFetch });
    try {
      const base = await h.listen();
      const { lead_id: leadId } = await (await enquiry(base)).json();
      assert.deepEqual(evo.posts(), [], 'never lib/wa.mjs sendText any more');
      assert.equal(evo.senderCalls().length, 1);
      assert.equal(evo.senderCalls()[0].url, 'http://evo.test/message/sendText/abdulaziz-personal');
      assert.equal(evo.senderCalls()[0].body.number, OWNER_DIGITS);
      assert.ok(evo.senderCalls()[0].body.text.startsWith(leadNote(h.db.getLead(leadId), { siteUrl: SITE })));
      const rows = h.db.db.prepare('SELECT sender_kind, text, lead_id, status FROM wa_outbox').all().map((r) => ({ ...r }));
      assert.deepEqual(rows, [{ sender_kind: 'note', text: null, lead_id: null, status: 'accepted' }]);
      assert.equal(receiptOf(h, 'seams-form-0000001'), 'sent');
    } finally {
      await h.close();
    }
  });
});

test("with BONA_WA_NOTIFY=0 the form's note is today's 'disabled': nothing posted, the receipt says uncertain", async () => {
  await withTodaysTransport(async (evo) => {
    const logs = [];
    const h = build({ env: { ...ENV, BONA_WA_NOTIFY: '0' }, fetchImpl: evo.senderFetch, log: (e) => logs.push(e) });
    try {
      const base = await h.listen();
      const { lead_id: leadId } = await (await enquiry(base)).json();
      assert.deepEqual(evo.posts(), []);
      assert.deepEqual(evo.senderCalls(), []);
      assert.equal(receiptOf(h, 'seams-form-0000001'), 'uncertain');
      assert.deepEqual(logs.find((e) => e.evt === 'lead.wa_failed'), { evt: 'lead.wa_failed', id: leadId, error: 'disabled' });
    } finally {
      await h.close();
    }
  });
});

test("the Sending switch governs the form's note now (PR-INT, the ledger): with Sending off it is held (pending), and goes once Sending is back on", async () => {
  await withTodaysTransport(async (evo) => {
    const h = build({ env: ENV, fetchImpl: evo.senderFetch });
    try {
      const base = await h.listen();
      h.app.team.setSetting('sending_enabled', '0');
      const { lead_id: leadId } = await (await enquiry(base)).json();
      assert.deepEqual(evo.senderCalls(), []);
      assert.deepEqual(evo.posts(), []);
      assert.equal(receiptOf(h, 'seams-form-0000001'), 'pending');
      h.app.team.setSetting('sending_enabled', '1');
      await h.app.notes.tick();
      assert.equal(evo.senderCalls().length, 1, 'sent once Sending is back on');
      assert.ok(evo.senderCalls()[0].body.text.startsWith(leadNote(h.db.getLead(leadId), { siteUrl: SITE })));
      assert.equal(receiptOf(h, 'seams-form-0000001'), 'sent');
    } finally {
      await h.close();
    }
  });
});

test("the form's note is on the one sender's note minute now (PR-INT): with the 6 used up, the 7th note in the minute is held (pending), never lost", async () => {
  await withTodaysTransport(async (evo) => {
    const h = build({ env: ENV, fetchImpl: evo.senderFetch });
    try {
      const base = await h.listen();
      const owner = `${OWNER_DIGITS}@s.whatsapp.net`;
      for (let i = 0; i < 6; i += 1) assert.equal((await h.app.sender.sendTo({ jid: owner, text: `note ${i}`, kind: 'note' })).ok, true, `note ${i}`);
      await (await enquiry(base)).json();
      assert.equal(evo.senderCalls().length, 6, 'only the six notes went');
      assert.equal(outboxRows(h), 6, 'the refused send wrote no row');
      assert.equal(receiptOf(h, 'seams-form-0000001'), 'pending', 'held by the ledger for the next free minute');
      assert.equal(h.db.db.prepare("SELECT status FROM owner_notes WHERE kind = 'new_client'").get().status, 'queued');
    } finally {
      await h.close();
    }
  });
});

test("a form that merges into an existing lead sends no note of its own (PR-INT ledger, DESIGN §7.2): nothing posted, the receipt says skipped", async () => {
  await withTodaysTransport(async (evo) => {
    const h = build({ env: ENV, fetchImpl: evo.senderFetch });
    try {
      const base = await h.listen();
      // Three earlier forms of 1,500 characters each, already merged into the lead's notes.
      h.db.insertLead({
        lead_id: 'LEAD-20261127-0000dddd', created: NOW - DAY, updated: NOW - DAY, phone_e164: '966500000000', channel: 'form', stage: 'new',
        notes: ['a', 'b', 'c'].map((c) => `${c}`.repeat(1500)).join('\n'),
      });
      const res = await enquiry(base);
      assert.equal(res.status, 200);
      const { lead_id: leadId } = await res.json();
      assert.equal(leadId, 'LEAD-20261127-0000dddd', 'a merge');
      assert.deepEqual(evo.posts(), []);
      assert.deepEqual(evo.senderCalls(), []);
      assert.equal(outboxRows(h), 0);
      assert.equal(receiptOf(h, 'seams-form-0000001'), 'skipped');
    } finally {
      await h.close();
    }
  });
});

test('a sendWhatsApp handed to createApp (the test seam) is the only transport: a definite refusal is asked once, and the receipt waits (pending) for the ledger\'s one retry', async () => {
  const sent = [];
  const h = build({ env: ENV, sendWhatsApp: async (t) => { sent.push(t); return { ok: false, error: 'rate_limited' }; } });
  try {
    const base = await h.listen();
    await (await enquiry(base)).json();
    assert.equal(sent.length, 1);
    assert.equal(receiptOf(h, 'seams-form-0000001'), 'pending');
  } finally {
    await h.close();
  }
});

test('a chat purged from the inbox reaches viewing and owner-notes through the onPurge fan-out, once each, inside the purge', async () => {
  const seen = [];
  let db = null;
  const spy = (who) => (leadId) => seen.push({ who, leadId, inTx: db.db.isTransaction });
  db = openDb(':memory:');
  const h = build({
    db, sendWhatsApp: async () => ({ ok: true }),
    viewing: { ...createViewing(), onPurge: spy('viewing') },
    notes: { ...createOwnerNotes(), onPurge: spy('notes') },
  });
  try {
    db.insertLead({
      lead_id: 'LEAD-P', created: NOW - DAY, updated: NOW - DAY, phone_e164: '966500000077', wa_jid: '966500000077@s.whatsapp.net',
      channel: 'whatsapp', match_method: 'ref', stage: 'new', inbox_state: 'in', inbox_since: NOW - DAY,
    });
    h.app.inboxStore.leaveInbox('LEAD-P');
    assert.deepEqual(seen, [{ who: 'viewing', leadId: 'LEAD-P', inTx: true }, { who: 'notes', leadId: 'LEAD-P', inTx: true }]);
  } finally {
    await h.close();
  }
});

test("a client message the poller stores goes to the push policy's onClientMessage (today's alert + wake live there now)", async () => {
  const LEAD_ID = 'LEAD-20261127-0000cccc';
  const JID = '966500000066@s.whatsapp.net';
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    const records = body.where?.messageTimestamp ? [{
      key: { id: 'POLL-S1', fromMe: false, remoteJid: JID }, pushName: null, messageType: 'conversation',
      message: { conversation: 'is it still available?' }, messageTimestamp: Math.floor((NOW - 5_000) / 1000),
    }] : [];
    return { ok: true, status: 200, text: async () => JSON.stringify({ messages: { total: records.length, pages: 1, currentPage: 1, records } }) };
  };
  const seen = [];
  const h = build({ env: ENV, config: { waPoll: true }, fetchImpl, sendWhatsApp: async () => ({ ok: true }), pushPolicy: { onClientMessage: (...a) => seen.push(a) } });
  try {
    h.db.insertLead({
      lead_id: LEAD_ID, created: NOW - DAY, updated: NOW - DAY, phone_e164: '966500000066', wa_jid: JID,
      channel: 'whatsapp', match_method: 'ref', stage: 'new', stage_ts: NOW - DAY, inbox_state: 'in', inbox_since: NOW - DAY,
    });
    assert.equal((await h.app.poller.tick()).stored, 1);
    assert.deepEqual(seen, [[LEAD_ID, Math.floor((NOW - 5_000) / 1000) * 1000]]);
    assert.equal(h.app.dana.status().pending, 0, 'the injected policy decided: no wake behind its back');
  } finally {
    await h.close();
  }
});

test('a WhatsApp lead the poller creates queues one new-client note (PR-INT ledger): due at its first message + 3 min, not sent at once', async () => {
  const SENDER = '966500000055@s.whatsapp.net';
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    const records = body.where?.messageTimestamp ? [{
      key: { id: 'POLL-NEW-1', fromMe: false, remoteJid: SENDER }, pushName: 'Sara', messageType: 'conversation',
      message: { conversation: 'Hi, is this still available?\n\nRef BONA-W003 · K7Q2XR' }, messageTimestamp: Math.floor((NOW - 60_000) / 1000),
    }] : [];
    return { ok: true, status: 200, text: async () => JSON.stringify({ messages: { total: records.length, pages: 1, currentPage: 1, records } }) };
  };
  const sent = [];
  const h = build({ env: ENV, config: { waPoll: true }, fetchImpl, sendWhatsApp: async (t) => { sent.push(t); return { ok: true }; } });
  try {
    h.db.upsertSession({ session_id: 'seams-session-1', anon_id: 'b'.repeat(32), ref: 'K7Q2XR', started: NOW - 900_000, last_seen: NOW - 600_000, pages: 2, locale: 'en' });
    const tally = await h.app.poller.tick();
    assert.equal(tally.created, 1);
    const [lead] = h.db.listLeads({ limit: 5 });
    await h.app.notes.tick();
    assert.deepEqual(sent, [], 'not yet: a WhatsApp client\'s note waits for the first answer, or 3 min');
    const rows = h.db.db.prepare("SELECT kind, lead_id, status, due_ts FROM owner_notes").all().map((r) => ({ ...r }));
    assert.deepEqual(rows, [{ kind: 'new_client', lead_id: lead.lead_id, status: 'queued', due_ts: rows[0].due_ts }]);
  } finally {
    await h.close();
  }
});

test('a module without an onPurge hook has nothing to forget: the purge still runs', async () => {
  const h = build({ sendWhatsApp: async () => ({ ok: true }), viewing: { ...createViewing(), onPurge: undefined }, notes: { ...createOwnerNotes(), onPurge: undefined } });
  try {
    h.db.insertLead({
      lead_id: 'LEAD-Q', created: NOW - DAY, updated: NOW - DAY, phone_e164: '966500000078', wa_jid: '966500000078@s.whatsapp.net',
      channel: 'whatsapp', match_method: 'ref', stage: 'new', inbox_state: 'in', inbox_since: NOW - DAY,
    });
    h.app.inboxStore.leaveInbox('LEAD-Q');
    assert.equal(h.db.getLead('LEAD-Q').inbox_state, 'out');
  } finally {
    await h.close();
  }
});

test('/health reads each module through a filter: one that throws or answers text reads false / null, never a 500 or a leak', async () => {
  const h = build({
    sendWhatsApp: async () => ({ ok: true }),
    brain: { ...createBrain(), health: () => { throw new Error('sk-live-secret'); } },
    viewing: { ...createViewing(), health: () => ({ enabled: 'yes', gcal: { configured: true, ok: 1, lastErrorCode: 'calendar owner@example.com not found' } }) },
    mail: { ...createMail(), health: () => ({ configured: true, ok: true, lastErrorCode: 'timeout', replies: false }) },
    waLink: { ...createWaLink(), health: () => null },
  });
  try {
    const base = await h.listen();
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.dana.brainOk, false);
    assert.deepEqual(body.booking, { enabled: false, gcal: { configured: true, ok: false, lastErrorCode: null } });
    assert.deepEqual(body.mail, { configured: true, ok: true, lastErrorCode: 'timeout', replies: false }, 'a fixed enum code passes');
    assert.deepEqual(body.wa, { linkOk: false });
    assert.doesNotMatch(JSON.stringify(body), /sk-live|example\.com/);
  } finally {
    await h.close();
  }
});

test('/health: a health() that is async reads false / null as well, and one that rejects leaves no unhandled rejection behind', async () => {
  const rejections = [];
  const onRejection = (err) => rejections.push(err);
  process.on('unhandledRejection', onRejection);
  const h = build({
    sendWhatsApp: async () => ({ ok: true }),
    brain: { ...createBrain(), health: async () => { throw new Error('sk-live-secret'); } },
    mail: { ...createMail(), health: () => Promise.resolve({ configured: true, ok: true, lastErrorCode: null, replies: true }) },
  });
  try {
    const base = await h.listen();
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.deepEqual([body.dana.brainOk, body.dana.brainBackup], [false, false]);
    assert.deepEqual(body.mail, { configured: false, ok: false, lastErrorCode: null, replies: false }, 'a promise is not an answer: health() is synchronous');
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(rejections, [], 'the rejection was caught');
    assert.doesNotMatch(JSON.stringify(body), /sk-live/);
  } finally {
    process.off('unhandledRejection', onRejection);
    await h.close();
  }
});
