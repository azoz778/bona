/**
 * property.send and file.send (Inbox files PR-4; design-bona.md §2.8): two more WhatsApp sends of the Claude app, under the SAME two
 * switches (mcp_writes + mcp_sends), through ONE preflight, counted with message.send in the day's 20 and in "one on its way".
 * Fake Evolution, fake site, in-memory db. Names and numbers are made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { openDb } from '../lib/db.mjs';
import { createTeam } from '../lib/team.mjs';
import { createInboxStore } from '../lib/inbox/store.mjs';
import { createAudit } from '../lib/audit.mjs';
import { createSender } from '../lib/wa-send.mjs';
import { createLimiter } from '../lib/ratelimit.mjs';
import { createLedger } from '../lib/property-ledger.mjs';
import { createMcpAction, MCP_ACTION_PATH, SEND_CAP_PER_DAY, SEND_ACTIONS, ACTIONS, checkFileUrl } from '../lib/mcp-action.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import { createFactsheetCheck } from '../lib/property-catalog.mjs';

const SITE = 'https://bona-real-estate.com';
const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: SITE });
const W3 = inventory.find('BONA-W003');
const HELD = inventory.find('BONA-W011');
const NO_PDF = inventory.all().find((l) => !l.brochureUrl && l.status === 'available');
const NOW = 1_790_500_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MB = 1024 * 1024;
const KEY = 'mcp-test-key-'.padEnd(48, 'q');
const KEY_SHA = createHash('sha256').update(KEY, 'utf8').digest('hex');
const OWNER_PHONE = '966500000010';
const CLIENT = '966500000021';
const CLIENT_JID = `${CLIENT}@s.whatsapp.net`;
const ENV = { EVOLUTION_API_URL: 'http://evo.test/', EVOLUTION_API_KEY: 'k', BONA_WA_INSTANCE: 'bona-test' };
const auth = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const iso = (ms) => new Date(ms).toISOString();

/** A site answer: the headers a real file has. */
const siteOk = (type, size, body = null) => (url, init) => {
  if (init.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-type': type, 'content-length': String(size) } });
  return new Response(body, { status: 200, headers: { 'content-type': type } });
};

async function withMcp(opts = {}, fn) {
  const { reply = () => ({ status: 201, body: { key: { id: 'WA-KEY-1' } } }), site = siteOk('application/pdf', 3 * MB), senderWrap = null, withLedger = true, inv = inventory, inboxWrap = null, ledgerWrap = null, mcpSite = SITE, withCheck = false, onRefresh = async () => {} } = opts;
  const s = openDb(':memory:');
  let clock = NOW;
  const now = () => clock;
  const team = createTeam(s, { now });
  const owner = team.ensureOwner({ phone: OWNER_PHONE, name: 'Owner' });
  const inbox = createInboxStore(s, { now });
  const audit = createAudit(s, { now });
  const calls = [];
  const evo = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const r = await reply(calls.length, JSON.parse(init.body));
    if (r.throws) throw r.throws;
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => JSON.stringify(r.body ?? {}) };
  };
  const real = createSender({ env: ENV, team, inbox, db: s, siteUrl: SITE, fetchImpl: evo, now });
  const sender = senderWrap ? senderWrap(real) : real;
  const ledger = createLedger({ db: s, now });
  const siteCalls = [];
  const fetchImpl = async (url, init) => { siteCalls.push([init?.method, url, init?.redirect]); return site(url, init); };
  const logs = [];
  const mcp = createMcpAction({
    db: s, team, inbox: inboxWrap ? inboxWrap(inbox) : inbox, sender, backfill: { refresh: onRefresh }, audit, fanout: null, inventory: inv, ownerTest: null, ownerPhone: OWNER_PHONE, keySha256: KEY_SHA,
    limiter: createLimiter({ capacity: 600, perMs: 60_000, now }), authLimiter: createLimiter({ capacity: 10, perMs: 60_000, now }),
    now, log: (o) => logs.push(o), ...(withLedger ? { propertyLedger: ledgerWrap ? ledgerWrap(ledger) : ledger } : {}), siteUrl: mcpSite, fetchImpl,
    ...(withCheck ? { factsheetCheck: createFactsheetCheck({ siteUrl: SITE, fetchImpl, now }) } : {}),
  });
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (!mcp.owns(p)) { res.writeHead(418); res.end(); return; }
    mcp.handle({ req, res, p, ip: '127.0.0.1' }).catch(() => { res.writeHead(500); res.end(); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body) => fetch(`${base}${MCP_ACTION_PATH}`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
  const act = async (action, args = {}, extra = {}) => {
    const res = await post({ action, args, actor: 'owner', request_id: randomUUID(), ...extra });
    return { status: res.status, body: await res.json() };
  };
  const on = (...keys) => { for (const k of ['inbox_replies', ...keys]) team.setSetting(k, '1', { by: owner.user_id }); };
  const all = () => on('mcp_writes', 'mcp_sends', 'inbox_picker', 'inbox_attach');
  const logRows = () => s.db.prepare('SELECT * FROM mcp_action_log ORDER BY created, rowid').all().map((r) => ({ ...r }));
  const auditRows = () => s.db.prepare('SELECT * FROM audit_log ORDER BY ts, rowid').all().map((r) => ({ ...r }));
  const outbox = () => s.db.prepare('SELECT * FROM wa_outbox ORDER BY created, rowid').all().map((r) => ({ ...r }));
  const seedChat = (patch = {}) => {
    const lead = s.insertLead({
      lead_id: 'L-1', created: NOW - DAY, updated: NOW - DAY, phone_e164: CLIENT, wa_jid: CLIENT_JID, name: 'Client One',
      channel: 'whatsapp', match_method: 'ref', stage: 'new', inbox_state: 'in', inbox_since: NOW - DAY, ...patch,
    });
    inbox.upsertMessage({ key_id: `IN-${lead.lead_id}`, lead_id: lead.lead_id, jid: CLIENT_JID, direction: 'in', sender_kind: 'client', text: 'hi', ts: NOW - HOUR });
    return lead;
  };
  try {
    await fn({ s, team, owner, inbox, calls, siteCalls, logs, post, act, on, all, logRows, auditRows, outbox, seedChat, ledger, tick: (ms) => { clock += ms; }, now });
  } finally {
    await new Promise((r) => server.close(r));
    s.close();
  }
}

const PROP = (over = {}) => ({ lead_id: 'L-1', property_id: 'BONA-W003', ...over });
const FILE = (over = {}) => ({ lead_id: 'L-1', url: `${SITE}/listings/example/photo.png`, ...over });
const PDF_FILE = (over = {}) => ({ lead_id: 'L-1', url: `${SITE}/docs/price-list.pdf`, ...over });
const mediaCalls = (calls) => calls.filter((c) => c.url.includes('/message/sendMedia/'));

test('the two new actions are known and are send actions', () => {
  assert.deepEqual([...SEND_ACTIONS], ['message.send', 'property.send', 'file.send']);
  for (const a of SEND_ACTIONS) assert.ok(ACTIONS.includes(a), a);
});

/* ---------------- switches: the new actions answer like message.send ---------------- */

test('switches: mcp_writes off and mcp_sends off answer property.send and file.send exactly as message.send, and send nothing', async () => {
  await withMcp({}, async ({ act, on, seedChat, calls, siteCalls }) => {
    seedChat();
    const args = { 'message.send': { lead_id: 'L-1', text: 'hello' }, 'property.send': PROP(), 'file.send': FILE() };
    const off1 = {};
    for (const a of SEND_ACTIONS) off1[a] = await act(a, args[a]);
    for (const a of SEND_ACTIONS) assert.deepEqual([off1[a].status, off1[a].body], [off1['message.send'].status, off1['message.send'].body], `${a}: writes off`);
    assert.equal(off1['message.send'].body.error, 'writes_off');
    on('mcp_writes');
    const off2 = {};
    for (const a of SEND_ACTIONS) off2[a] = await act(a, args[a]);
    for (const a of SEND_ACTIONS) assert.deepEqual([off2[a].status, off2[a].body], [off2['message.send'].status, off2['message.send'].body], `${a}: sends off`);
    assert.equal(off2['message.send'].body.error, 'sends_off');
    assert.equal(calls.length + siteCalls.length, 0, 'no WhatsApp call, no site call');
  });
});

/* ---------------- property.send ---------------- */

test('property.send pdf: the listing\'s brochure goes as a document by its URL, the ledger gets origin mcp, the answer holds no number or text', async () => {
  await withMcp({}, async ({ act, all, seedChat, calls, ledger, outbox, auditRows, logRows, logs }) => {
    seedChat();
    all();
    const out = await act('property.send', PROP({ caption: 'Here is the brochure you asked about' }));
    assert.equal(out.status, 200);
    assert.deepEqual(Object.keys(out.body.result).sort(), ['lead_id', 'mode', 'property_id', 'send_id', 'status']);
    assert.deepEqual([out.body.result.property_id, out.body.result.mode, out.body.result.status], ['BONA-W003', 'pdf', 'accepted']);
    const media = mediaCalls(calls);
    assert.equal(media.length, 1);
    assert.deepEqual([media[0].body.mediatype, media[0].body.mimetype, media[0].body.media, media[0].body.fileName, media[0].body.caption],
      ['document', 'application/pdf', W3.brochureUrl, 'BONA-W003-brochure.pdf', 'Here is the brochure you asked about']);
    assert.deepEqual(ledger.listForLead('L-1').map((r) => [r.listing_id, r.mode, r.origin, r.status, r.source]), [['BONA-W003', 'pdf', 'mcp', 'accepted', 'brochure']]);
    assert.equal(outbox()[0].media_kind, null, 'a staff-side send never counts as the AI\'s PDF');
    assert.equal(auditRows().filter((a) => a.action === 'reply_sent').length, 1);
    // No client number, name or message text in the answer, the log rows, the audit or the process log.
    const everything = JSON.stringify([out.body, logRows().map((r) => ({ ...r, created: 0 })), auditRows(), logs]);
    for (const secret of [CLIENT, 'Client One', 'Here is the brochure you asked about']) assert.ok(!everything.includes(secret), `no ${secret.slice(0, 8)} in: ${everything.slice(0, 0)}`);
  });
});

test('property.send pdf needs the picker switch (the sender\'s own gate): off = sends_off with a clear message, nothing sent, no ledger row', async () => {
  await withMcp({}, async ({ act, on, seedChat, calls, ledger }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends');
    const out = await act('property.send', PROP());
    assert.equal(out.status, 403);
    assert.equal(out.body.error, 'sends_off');
    assert.match(out.body.message, /Send a property/);
    assert.equal(calls.length, 0);
    assert.deepEqual(ledger.listForLead('L-1'), []);
  });
});

test('property.send link: the page link goes as a text, the ledger gets a link row; a held brochure is link-only', async () => {
  await withMcp({}, async ({ act, on, seedChat, calls, ledger }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends');
    const out = await act('property.send', PROP({ property_id: 'BONA-W011', mode: 'link', lang: 'en', caption: 'This one' }));
    assert.equal(out.status, 200, JSON.stringify(out.body));
    const text = calls.find((c) => c.url.includes('/message/sendText/')).body.text;
    assert.match(text, /^This one\n\n/);
    assert.match(text, /https:\/\/[^\s]+\/properties\//);
    assert.deepEqual(ledger.listForLead('L-1').map((r) => [r.listing_id, r.mode, r.origin, r.source]), [['BONA-W011', 'link', 'mcp', 'page']]);
    assert.equal(HELD.id, 'BONA-W011');
  });
});

test('property.send refusals: unknown id 404, held brochure and no PDF are clear refusals, bad arguments 400; nothing is sent', async () => {
  await withMcp({}, async ({ act, all, seedChat, calls, logRows }) => {
    seedChat();
    all();
    const unknown = await act('property.send', PROP({ property_id: 'BONA-W999' }));
    assert.deepEqual([unknown.status, unknown.body.error], [404, 'not_found']);
    const held = await act('property.send', PROP({ property_id: 'BONA-W011' }));
    assert.deepEqual([held.status, held.body.error], [403, 'not_allowed']);
    assert.match(held.body.message, /held back/);
    const none = await act('property.send', PROP({ property_id: NO_PDF.id }));
    assert.deepEqual([none.status, none.body.error], [400, 'bad_args']);
    assert.match(none.body.message, /no PDF/);
    for (const bad of [{ mode: 'zip' }, { lang: 'fr' }, { caption: 'x'.repeat(301) }, { caption: '' }, { property_id: 'villa' }, { property_id: 5 }, { phone: CLIENT }, { unchanged_since: 'yesterday' }]) {
      const r = await act('property.send', PROP(bad));
      assert.deepEqual([r.status, r.body.error], [400, 'bad_args'], JSON.stringify(bad));
    }
    assert.equal(calls.length, 0);
    assert.ok(logRows().length >= 3, 'the well-formed refusals are logged (a replay gives them again)');
  });
});

test('property.send once per chat: a ledger row of any sender refuses with the date; the same request_id gets its first answer and sends nothing twice', async () => {
  await withMcp({}, async ({ act, post, all, seedChat, calls, ledger }) => {
    seedChat();
    all();
    const rid = randomUUID();
    const body = { action: 'property.send', args: PROP(), actor: 'owner', request_id: rid };
    const first = await (await post(body)).json();
    assert.equal(first.ok, true);
    const replay = await (await post(body)).json();
    assert.deepEqual(replay, { ...first, duplicate: true });
    assert.equal(mediaCalls(calls).length, 1, 'a repeat never sends twice');
    const again = await act('property.send', PROP());
    assert.deepEqual([again.status, again.body.error], [403, 'not_allowed']);
    assert.match(again.body.message, /Already sent to this chat on \d{4}-\d{2}-\d{2}/);
    assert.equal(mediaCalls(calls).length, 1);
    // A send by the bot or a staff member counts the same.
    for (const origin of ['bot', 'human']) {
      ledger.record({ leadId: 'L-1', listingId: 'BONA-W004', mode: 'pdf', origin, status: 'accepted' });
      const r = await act('property.send', PROP({ property_id: 'BONA-W004' }));
      assert.equal(r.body.error, 'not_allowed', origin);
      assert.match(r.body.message, /Already sent/);
    }
    // The link of the same home is its own mode.
    const link = await act('property.send', PROP({ mode: 'link' }));
    assert.equal(link.status, 200);
  });
});

test('property.send: an unreadable ledger fails closed (nothing sent)', async () => {
  await withMcp({}, async ({ act, all, seedChat, calls, s }) => {
    seedChat();
    all();
    s.db.exec('DROP TABLE chat_property_files');
    const out = await act('property.send', PROP());
    assert.deepEqual([out.status, out.body.error], [503, 'send_failed']);
    assert.match(out.body.message, /nothing was sent/);
    assert.equal(calls.length, 0);
  });
});

test('property.send outcomes: an unsure send (500) answers "uncertain" 202, is on the ledger as uncertain, is never resent by itself; a refused one (400) leaves no ledger row', async () => {
  await withMcp({ reply: () => ({ status: 500 }) }, async ({ act, post, all, seedChat, calls, ledger }) => {
    seedChat();
    all();
    const rid = randomUUID();
    const body = { action: 'property.send', args: PROP(), actor: 'owner', request_id: rid };
    const out = await (await post(body)).json();
    assert.deepEqual([out.ok, out.error], [false, 'send_uncertain']);
    assert.deepEqual(ledger.listForLead('L-1').map((r) => r.status), ['uncertain']);
    const replay = await (await post(body)).json();
    assert.equal(replay.duplicate, true);
    assert.equal(mediaCalls(calls).length, 1, 'a repeat of an unsure send is not sent again');
    const other = await act('property.send', PROP());
    assert.equal(other.body.error, 'not_allowed', 'a new request id is refused too: it may have gone');
  });
  await withMcp({ reply: () => ({ status: 400 }) }, async ({ act, all, seedChat, ledger }) => {
    seedChat();
    all();
    const out = await act('property.send', PROP());
    assert.deepEqual([out.status, out.body.error], [503, 'send_failed']);
    assert.deepEqual(ledger.listForLead('L-1'), []);
  });
});

test('property.send: replyMedia "in_progress" answers "still sending" (uncertain), never a failure that invites a new request', async () => {
  const wrap = (real) => ({ ...real, replyMedia: async ({ sendId }) => ({ ok: false, error: 'in_progress', sendId }) });
  await withMcp({ senderWrap: wrap }, async ({ act, all, seedChat }) => {
    seedChat();
    all();
    const out = await act('property.send', PROP());
    assert.deepEqual([out.status, out.body.error], [202, 'send_uncertain']);
    assert.match(out.body.message, /still on its way/);
  });
});

test('the shared preflight: opt-out, unchanged_since, a colleague number and a chat outside the inbox refuse property.send and file.send like message.send', async () => {
  await withMcp({}, async ({ act, all, seedChat, calls, s, tick, inbox }) => {
    seedChat();
    all();
    // unchanged_since: the chat has a client message at NOW - 1 h; a read from before it is stale.
    for (const [action, args] of [['property.send', PROP()], ['file.send', PDF_FILE()], ['message.send', { lead_id: 'L-1', text: 'hi' }]]) {
      const r = await act(action, { ...args, unchanged_since: iso(NOW - 2 * HOUR) });
      assert.deepEqual([r.status, r.body.error], [409, 'changed'], action);
    }
    // Reach opt-out.
    s.db.prepare("INSERT INTO reach_contacts (phone_e164, lead_id, plan_day, item_no, status, created, updated) VALUES (?, 'L-1', '2026-09-20', 1, 'opted_out', ?, ?)").run(CLIENT, NOW, NOW);
    for (const [action, args] of [['property.send', PROP()], ['file.send', PDF_FILE()], ['message.send', { lead_id: 'L-1', text: 'hi' }]]) {
      const r = await act(action, args);
      assert.deepEqual([r.status, r.body.error], [403, 'not_allowed'], action);
      assert.match(r.body.message, /opted out/);
    }
    s.db.prepare('DELETE FROM reach_contacts').run();
    s.db.prepare("UPDATE leads SET inbox_state = 'out' WHERE lead_id = 'L-1'").run();
    for (const [action, args] of [['property.send', PROP()], ['file.send', PDF_FILE()]]) {
      const r = await act(action, args);
      assert.equal(r.body.error, 'not_allowed', action);
    }
    assert.equal(calls.length, 0);
    void tick; void inbox;
  });
});

test('the day cap and "one on its way" count all three actions together', async () => {
  await withMcp({}, async ({ act, all, seedChat, calls, s, logRows }) => {
    seedChat();
    all();
    const ins = s.db.prepare("INSERT INTO mcp_action_log (id, request_id, action, actor, lead_id, ok, error, created) VALUES (?, ?, ?, 'claude:owner', 'L-9', 1, NULL, ?)");
    // 19 earlier sends today: seven of each kind plus five more messages.
    const kinds = ['message.send', 'property.send', 'file.send'];
    for (let i = 0; i < SEND_CAP_PER_DAY - 1; i += 1) ins.run(`X${i}`, randomUUID(), kinds[i % 3], NOW - 60_000 + i);
    const ok = await act('property.send', PROP());
    assert.equal(ok.status, 200, 'the 20th goes');
    for (const [action, args] of [['property.send', PROP({ mode: 'link' })], ['file.send', PDF_FILE()], ['message.send', { lead_id: 'L-1', text: 'one more' }]]) {
      const r = await act(action, args);
      assert.deepEqual([r.status, r.body.error], [429, 'send_cap'], action);
    }
    assert.equal(calls.length, 1);
    void logRows;
  });
  // One on its way: a pending row of ANY send action blocks the others in that chat.
  await withMcp({}, async ({ act, all, seedChat, calls, s }) => {
    seedChat();
    all();
    s.db.prepare("INSERT INTO mcp_action_log (id, request_id, action, actor, lead_id, ok, error, created) VALUES ('P1', ?, 'file.send', 'claude:owner', 'L-1', NULL, 'pending', ?)").run(randomUUID(), NOW);
    for (const [action, args] of [['property.send', PROP()], ['message.send', { lead_id: 'L-1', text: 'hi' }], ['file.send', PDF_FILE()]]) {
      const r = await act(action, args);
      assert.deepEqual([r.status, r.body.error], [403, 'not_allowed'], action);
      assert.match(r.body.message, /still on its way/);
    }
    assert.equal(calls.length, 0);
  });
});

/* ---------------- file.send ---------------- */

test('file.send URL check: other host, look-alike, user part, IP literal, http, redirect-looking path, escapes, query, port, odd types are refused before anything is read', async () => {
  const bad = [
    'https://evil.example/listings/a/photo.png',
    'https://bona-real-estate.com.evil.example/a.png',
    'https://evil-bona-real-estate.com/a.png',
    'https://sub.bona-real-estate.com/a.png',
    'https://bona-real-estate.com@evil.example/a.png',
    'https://user:pw@bona-real-estate.com/a.png',
    'https://127.0.0.1/a.png', 'https://[::1]/a.png', 'https://192.168.1.5/a.png',
    'http://bona-real-estate.com/a.png',
    'ftp://bona-real-estate.com/a.png',
    'https://bona-real-estate.com:8443/a.png',
    'https://bona-real-estate.com/listings/../../etc/passwd.png',
    'https://bona-real-estate.com/a/./b.png',
    'https://bona-real-estate.com/a%2fb.png', 'https://bona-real-estate.com/%2e%2e/a.png',
    'https://bona-real-estate.com/a.png?x=1', 'https://bona-real-estate.com/a.png#frag',
    'https://bona-real-estate.com\\@evil.example/a.png', 'https://bona-real-estate.com/a b.png',
    'https://bona-real-estate.com//evil.example/a.png',
    'https://bona-real-estate.com/a.exe', 'https://bona-real-estate.com/a.svg', 'https://bona-real-estate.com/a.html', 'https://bona-real-estate.com/a.png.exe', 'https://bona-real-estate.com/a',
    'bona-real-estate.com/a.png', '', 'javascript:alert(1)', 'data:image/png;base64,AAAA',
  ];
  for (const u of bad) assert.ok(checkFileUrl(u, SITE).problem, `should refuse: ${u}`);
  for (const u of [`${SITE}/a.png`, `${SITE}/listings/x/y/brochure.pdf`, 'https://www.bona-real-estate.com/a.JPG', `${SITE}/clip.mp4`, `${SITE}/p.webp`]) assert.ok(checkFileUrl(u, SITE).url, u);
  await withMcp({}, async ({ act, all, seedChat, calls, siteCalls }) => {
    seedChat();
    all();
    for (const u of bad.slice(0, 12)) {
      const r = await act('file.send', { lead_id: 'L-1', url: u });
      assert.deepEqual([r.status, r.body.error], [400, 'bad_args'], u);
    }
    for (const extra of [{ file_name: '../x.png' }, { file_name: '' }, { caption: 'x'.repeat(301) }, { to: CLIENT }, { number: CLIENT }]) {
      assert.equal((await act('file.send', FILE(extra))).status, 400, JSON.stringify(extra));
    }
    assert.equal(siteCalls.length + calls.length, 0, 'nothing fetched, nothing sent');
  });
});

test('file.send site checks: a redirect, a missing file, no size, over 25 MB, a type that does not fit the extension are refused; nothing is sent', async () => {
  const cases = [
    ['a redirect', () => new Response(null, { status: 302, headers: { location: 'https://evil.example/a.png' } }), /redirects/],
    ['a 404', () => new Response(null, { status: 404 }), /cannot be read/],
    ['no size', () => new Response(null, { status: 200, headers: { 'content-type': 'image/png' } }), /how big/],
    ['over 25 MB', () => new Response(null, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(26 * MB) } }), /25 MB/],
    ['html as a png', () => new Response(null, { status: 200, headers: { 'content-type': 'text/html', 'content-length': '100' } }), /another type/],
    ['jpeg as a png', () => new Response(null, { status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': '100' } }), /another type/],
  ];
  for (const [what, site, re] of cases) {
    await withMcp({ site }, async ({ act, all, seedChat, calls }) => {
      seedChat();
      all();
      const r = await act('file.send', FILE());
      assert.ok(r.status >= 400, what);
      assert.match(r.body.message, re, what);
      assert.equal(calls.length, 0, what);
    });
  }
  await withMcp({ site: () => { throw new TypeError('fetch failed'); } }, async ({ act, all, seedChat, calls }) => {
    seedChat();
    all();
    const r = await act('file.send', FILE());
    assert.deepEqual([r.status, r.body.error], [503, 'send_failed']);
    assert.equal(calls.length, 0);
  });
});

test('file.send photo: the bytes are read (no redirect), checked against the extension, and sent as an image; needs the files switch', async () => {
  await withMcp({ site: siteOk('image/png', PNG.length, PNG) }, async ({ act, on, seedChat, calls, siteCalls, ledger }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends');
    const off = await act('file.send', FILE());
    assert.equal(off.body.error, 'sends_off');
    assert.match(off.body.message, /Photos, files and voice notes/);
    on('inbox_attach');
    const out = await act('file.send', FILE({ file_name: 'Living room.png', caption: 'The living room' }));
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.deepEqual([out.body.result.kind, out.body.result.ext, out.body.result.status], ['image', 'png', 'accepted']
    );
    assert.ok(!JSON.stringify(out.body).includes('Living room'), 'the caller\'s file name is not in the answer (R1 M4)');
    const m = mediaCalls(calls)[0].body;
    assert.deepEqual([m.mediatype, m.mimetype, m.fileName, m.caption, m.media], ['image', 'image/png', 'Living room.png', 'The living room', PNG.toString('base64')]);
    assert.ok(siteCalls.every(([, , redirect]) => redirect === 'manual'), 'no redirect is ever followed');
    assert.deepEqual(ledger.listForLead('L-1'), [], 'a photo is no property PDF');
  });
});

test('file.send photo: bytes that are not the named type, a body larger than it said, and a redirect on the GET are refused', async () => {
  const lie = (body, headers = {}) => (url, init) => (init.method === 'HEAD'
    ? new Response(null, { status: 200, headers: { 'content-type': 'image/png', 'content-length': '500' } })
    : new Response(body, { status: 200, headers: { 'content-type': 'image/png', ...headers } }));
  const html = Buffer.from('<html><script>alert(1)</script></html>');
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(50)]);
  for (const [what, site, re] of [
    ['html', lie(html), /not a real \.png/],
    ['a jpeg named png', lie(jpeg), /not a real \.png/],
    ['a redirect on the GET', (url, init) => (init.method === 'HEAD' ? lie(PNG)(url, init) : new Response(null, { status: 301 })), /redirects/],
  ]) {
    await withMcp({ site }, async ({ act, all, seedChat, calls }) => {
      seedChat();
      all();
      const r = await act('file.send', FILE());
      assert.ok(r.status >= 400, what);
      assert.match(r.body.message, re, what);
      assert.equal(calls.length, 0, what);
    });
  }
  // A body that keeps coming past 25 MB while the HEAD said 500 bytes: stopped at the cap, never sent.
  const chunk = new Uint8Array(MB);
  chunk.set(PNG, 0);
  const endless = () => new ReadableStream({ pull(c) { c.enqueue(chunk); } });
  await withMcp({ site: (url, init) => (init.method === 'HEAD' ? lie(PNG)(url, init) : new Response(endless(), { status: 200, headers: { 'content-type': 'image/png' } })) }, async ({ act, all, seedChat, calls }) => {
    seedChat();
    all();
    const r = await act('file.send', FILE());
    assert.match(r.body.message, /bigger than 25 MB/);
    assert.equal(calls.length, 0);
  });
});

test('file.send pdf: sent by URL (nothing downloaded), needs the picker switch; a held brochure is refused; a listing\'s brochure writes the ledger and is sent once per chat', async () => {
  await withMcp({}, async ({ act, on, seedChat, calls, siteCalls, ledger }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_picker');
    const held = await act('file.send', { lead_id: 'L-1', url: HELD.brochureUrl });
    assert.deepEqual([held.status, held.body.error], [403, 'not_allowed']);
    assert.match(held.body.message, /held back/);
    assert.equal(siteCalls.length, 0);
    const out = await act('file.send', { lead_id: 'L-1', url: W3.brochureUrl, file_name: 'Brochure' });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.result.ext, 'pdf');
    assert.ok(!JSON.stringify(out.body).includes('Brochure.pdf'), 'no caller name in the answer (R1 M4)');
    assert.deepEqual(siteCalls.map((c) => c[0]), ['HEAD'], 'a PDF is only measured, never downloaded');
    const m = mediaCalls(calls)[0].body;
    assert.deepEqual([m.mediatype, m.mimetype, m.media], ['document', 'application/pdf', W3.brochureUrl]);
    assert.deepEqual(ledger.listForLead('L-1').map((r) => [r.listing_id, r.mode, r.origin, r.source]), [['BONA-W003', 'pdf', 'mcp', 'file']]);
    const again = await act('file.send', { lead_id: 'L-1', url: W3.brochureUrl });
    assert.equal(again.body.error, 'not_allowed');
    assert.match(again.body.message, /Already sent/);
    assert.equal(mediaCalls(calls).length, 1);
    // Another PDF of the site (not a listing's brochure) is not on the ledger.
    const other = await act('file.send', { lead_id: 'L-1', url: `${SITE}/docs/price-list.pdf` });
    assert.equal(other.status, 200);
    assert.equal(ledger.listForLead('L-1').length, 1);
  });
});

test('F4 (Codex C4, Claude C15): with no site base at all, a listing\'s brochure and fact sheet still go (the own-file paths resolve against the checked URL)', async () => {
  const noSite = { ...inventory, siteUrl: null };
  await withMcp({ inv: noSite, mcpSite: null }, async ({ act, on, seedChat, calls, ledger }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_picker');
    const out = await act('file.send', { lead_id: 'L-1', url: W3.brochureUrl });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    const fs = await act('file.send', { lead_id: 'L-1', url: `${SITE}/listings/${NO_PDF.slug}/factsheet-en.pdf` });
    assert.equal(fs.status, 200, JSON.stringify(fs.body));
    assert.deepEqual(mediaCalls(calls).map((c) => c.body.media), [W3.brochureUrl, `${SITE}/listings/${NO_PDF.slug}/factsheet-en.pdf`]);
    assert.deepEqual(ledger.listForLead('L-1').map((r) => r.listing_id).sort(), [NO_PDF.id, 'BONA-W003'].sort());
    // A PDF under the listing that is not its own brochure or fact sheet is still refused.
    const foreign = await act('file.send', { lead_id: 'L-1', url: `${SITE}/listings/${NO_PDF.slug}/other.pdf` });
    assert.deepEqual([foreign.status, foreign.body.error], [403, 'not_allowed']);
    assert.equal(mediaCalls(calls).length, 2);
  });
});

test('file.send: a repeat of the same request_id never sends twice; an unsure send is not resent', async () => {
  await withMcp({ reply: () => ({ status: 500 }) }, async ({ post, all, seedChat, calls }) => {
    seedChat();
    all();
    const body = { action: 'file.send', args: { lead_id: 'L-1', url: `${SITE}/docs/price-list.pdf` }, actor: 'owner', request_id: randomUUID() };
    const first = await (await post(body)).json();
    assert.equal(first.error, 'send_uncertain');
    const replay = await (await post(body)).json();
    assert.deepEqual(replay, { ...first, duplicate: true });
    assert.equal(mediaCalls(calls).length, 1);
  });
});

test('no client number, name or text reaches the audit, the log rows or the process log from the new actions', async () => {
  await withMcp({ site: siteOk('image/png', PNG.length, PNG) }, async ({ act, all, seedChat, auditRows, logRows, logs }) => {
    seedChat();
    all();
    const a = await act('property.send', PROP({ caption: 'secret caption words' }));
    const b = await act('file.send', FILE({ caption: 'another secret caption' }));
    const c = await act('property.send', PROP({ property_id: 'BONA-W999' }));
    const everything = JSON.stringify([a, b, c, auditRows(), logRows().map((r) => ({ ...r, created: 0 })), logs]);
    for (const secret of [CLIENT, 'Client One', 'secret caption words', 'another secret caption']) assert.ok(!everything.includes(secret), secret);
  });
});

/* ---------------- fix round 1, M1 (+ Claude C1): a listing PDF is resolved by its path ---------------- */

test('R1 M1: a held-back or already-sent brochure cannot be reached by a URL variant (?, #, %3F, www, upper-case slug)', async () => {
  const heldPath = new URL(HELD.brochureUrl).pathname;
  const w3Path = new URL(W3.brochureUrl).pathname;
  for (const u of [`${SITE}${heldPath}?`, `${SITE}${heldPath}#`, `${SITE}${heldPath}?x=1`, `${SITE}${heldPath}%3F`, `${SITE}${heldPath}/`, `${SITE}${heldPath}.`]) {
    assert.ok(checkFileUrl(u, SITE).problem, `refused: ${u}`);
  }
  await withMcp({}, async ({ act, on, seedChat, calls, ledger }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_picker');
    for (const u of [HELD.brochureUrl, `https://www.bona-real-estate.com${heldPath}`, `${SITE}${heldPath.toUpperCase().replace('/LISTINGS/', '/listings/')}`, `${SITE}${heldPath.replace(/brochure\.pdf$/, 'factsheet-en.pdf')}`]) {
      const r = await act('file.send', { lead_id: 'L-1', url: u });
      assert.deepEqual([r.status, r.body.error], [403, 'not_allowed'], u);
      assert.match(r.body.message, /held back/);
    }
    // Already sent: property.send first, then the same PDF through every variant.
    assert.equal((await act('property.send', PROP())).status, 200);
    for (const u of [`https://www.bona-real-estate.com${w3Path}`, `${SITE}${w3Path.replace(/^\/listings\/([^/]+)/, (m0, slug) => `/listings/${slug.toUpperCase()}`)}`, `${SITE}${w3Path}?`, `${SITE}${w3Path}#`]) {
      const r = await act('file.send', { lead_id: 'L-1', url: u });
      assert.ok(r.status >= 400 && r.body.ok === false, u);
    }
    assert.equal(mediaCalls(calls).length, 1, 'one PDF in the chat, whatever the spelling');
    assert.equal(ledger.listForLead('L-1').length, 1);
    // An unknown slug: a listing PDF that cannot be resolved is refused.
    const unknown = await act('file.send', { lead_id: 'L-1', url: `${SITE}/listings/no-such-home/brochure.pdf` });
    assert.deepEqual([unknown.status, unknown.body.error], [404, 'not_found']);
  });
  // An unreadable catalogue fails closed for a listing PDF; other PDFs and photos are not listing files.
  for (const broken of [{ exact: () => null }, { all: () => { throw new Error('x'); } }]) {
    await withMcp({ inv: broken }, async ({ act, on, seedChat, calls }) => {
      seedChat();
      on('mcp_writes', 'mcp_sends', 'inbox_picker');
      const r = await act('file.send', { lead_id: 'L-1', url: W3.brochureUrl });
      assert.deepEqual([r.status, r.body.error], [503, 'send_failed']);
      assert.equal(calls.length, 0);
      assert.equal((await act('file.send', PDF_FILE())).status, 200);
    });
  }
});

/* ---------------- fix round 1, B6: second source + the ledger row exists BEFORE the provider call ---------------- */

test('R1 B6: the AI\'s outbox rows refuse a connector PDF; the ledger row is written before the send and deleted when the send definitely failed', async () => {
  await withMcp({}, async ({ act, all, seedChat, s, ledger }) => {
    seedChat();
    all();
    s.db.prepare(`INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, key_id, created, updated, media_kind)
      VALUES ('SND-OLD', 'L-1', ?, 'BONA-W003 brochure', NULL, 'dana', 'accepted', NULL, ?, ?, 'document')`).run(CLIENT_JID, NOW - HOUR, NOW - HOUR);
    const r = await act('property.send', PROP());
    assert.deepEqual([r.status, r.body.error], [403, 'not_allowed']);
    assert.match(r.body.message, /by the assistant/);
    const f = await act('file.send', { lead_id: 'L-1', url: W3.brochureUrl });
    assert.equal(f.body.error, 'not_allowed');
  });
  let seenInside = null;
  const wrap = (real) => ({ ...real, replyMedia: async (o) => { seenInside = JSON.stringify(wrapLedger.rows()); return real.replyMedia(o); } });
  const wrapLedger = { rows: () => [] };
  await withMcp({ senderWrap: wrap }, async ({ act, all, seedChat, ledger }) => {
    wrapLedger.rows = () => ledger.listForLead('L-1').map((r) => r.status);
    seedChat();
    all();
    assert.equal((await act('property.send', PROP())).status, 200);
    assert.equal(seenInside, '["uncertain"]', 'the row is there before the provider call');
    assert.deepEqual(ledger.listForLead('L-1').map((r) => r.status), ['accepted']);
  });
  await withMcp({ reply: () => ({ status: 400 }) }, async ({ act, all, seedChat, ledger }) => {
    seedChat();
    all();
    assert.equal((await act('property.send', PROP())).body.error, 'send_failed');
    assert.deepEqual(ledger.listForLead('L-1'), [], 'a send that definitely failed leaves no row');
  });
});

/* ---------------- fix round 1: M2 (recheck inside the slot), M3 (lock), M5 (throw before handoff) ---------------- */

test('R1 M2: a photo that waited for the media slot is checked again INSIDE it: switch off, opt-out, closed chat = no provider call, reservation released', async () => {
  for (const [what, flip, code] of [
    ['mcp_sends off', ({ team, owner }) => team.setSetting('mcp_sends', '0', { by: owner.user_id }), 'sends_off'],
    ['mcp_writes off', ({ team, owner }) => team.setSetting('mcp_writes', '0', { by: owner.user_id }), 'writes_off'],
    ['chat left the inbox', ({ s }) => s.db.prepare("UPDATE leads SET inbox_state = 'out' WHERE lead_id = 'L-1'").run(), 'not_allowed'],
  ]) {
    let ctxRef = null;
    const wrap = (real) => ({ ...real, replyMedia: async (o) => { flip(ctxRef); return real.replyMedia(o); } });
    await withMcp({ site: siteOk('image/png', PNG.length, PNG), senderWrap: wrap }, async (c) => {
      ctxRef = c;
      c.seedChat();
      c.all();
      const r = await c.act('file.send', FILE());
      assert.equal(r.body.ok, false, what);
      assert.equal(r.body.error, code, what);
      assert.equal(mediaCalls(c.calls).length, 0, `${what}: no provider call`);
      assert.equal(c.outbox().length, 0, `${what}: no outbox row`);
      const row = c.logRows().at(-1);
      assert.notEqual(row.ok, 1);
      assert.ok(!['pending', 'send_uncertain'].includes(row.error), `${what}: the reservation is released (${row.error})`);
    });
  }
});

test('R1 M3: the reading lock is held until the send has ended and released on every path', async () => {
  let ctxRef = null; let second = null;
  const wrap = (real) => ({ ...real, replyMedia: async (o) => { second = await ctxRef.act('file.send', FILE({ lead_id: 'L-2' })); return real.replyMedia(o); } });
  await withMcp({ site: siteOk('image/png', PNG.length, PNG), senderWrap: wrap }, async (c) => {
    ctxRef = c;
    c.seedChat();
    c.seedChat({ lead_id: 'L-2', phone_e164: '966500000022', wa_jid: '966500000022@s.whatsapp.net' });
    c.all();
    const r = await c.act('file.send', FILE());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(second.body.error, 'not_allowed', 'a second photo during the send is told to wait');
    assert.match(second.body.message, /Another file is being prepared/);
    const again = await c.act('file.send', FILE({ lead_id: 'L-2' }));
    assert.ok(!/Another file/.test(again.body.message ?? ''), 'released after success');
  });
  // after a throw
  const boom = (real) => ({ ...real, replyMedia: async () => { throw new Error('x'); } });
  await withMcp({ site: siteOk('image/png', PNG.length, PNG), senderWrap: boom }, async (c) => {
    c.seedChat();
    c.all();
    await c.act('file.send', FILE());
    const r = await c.act('file.send', FILE());
    assert.ok(!/Another file/.test(r.body.message ?? ''), 'released after a throw');
  });
});

test('R1 M5: a throw BEFORE anything reached the sender is a definite error and frees the reservation; after an outbox row it stays send_uncertain', async () => {
  const before = (real) => ({ ...real, replyMedia: async () => { throw new Error('x'); }, reply: async () => { throw new Error('x'); } });
  await withMcp({ senderWrap: before }, async (c) => {
    c.seedChat();
    c.all();
    const r = await c.act('property.send', PROP({ mode: 'link' }));
    assert.deepEqual([r.status, r.body.error], [500, 'internal']);
    assert.ok(!['pending', 'send_uncertain'].includes(c.logRows().at(-1).error));
    const p = await c.act('property.send', PROP());
    assert.equal(p.body.error, 'internal');
    assert.deepEqual(c.ledger.listForLead('L-1'), [], 'no ledger row for a send that never started');
  });
  const after = (real) => ({ ...real, reply: async (o) => { real.inbox?.insertOutbox?.(o); throw new Error('x'); } });
  let ref = null;
  const wrap = (real) => ({ ...real, reply: async (o) => { ref.inbox.insertOutbox({ send_id: o.sendId, lead_id: 'L-1', jid: CLIENT_JID, text: o.text, user_id: null, sender_kind: 'staff', status: 'pending' }); throw new Error('x'); } });
  await withMcp({ senderWrap: wrap }, async (c) => {
    ref = c;
    c.seedChat();
    c.all();
    const r = await c.act('property.send', PROP({ mode: 'link' }));
    assert.equal(r.body.error, 'send_uncertain');
    void after;
  });
});

test('R1 B5 b: a chat that left the inbox while the send ran keeps no ledger row; the answer is unchanged', async () => {
  let ref = null;
  const wrap = (real) => ({ ...real, replyMedia: async (o) => { const out = await real.replyMedia(o); ref.s.db.prepare("UPDATE leads SET inbox_state = 'out' WHERE lead_id = 'L-1'").run(); return out; } });
  await withMcp({ senderWrap: wrap }, async (c) => {
    ref = c;
    c.seedChat();
    c.all();
    const r = await c.act('property.send', PROP());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(c.ledger.listForLead('L-1'), []);
    assert.ok(c.logs.some((l) => l.evt === 'mcp.ledger_skipped' && l.code === 'chat_gone'));
  });
});

test('R1 M6: an explicit port, :443 included, is refused', () => {
  for (const u of [`${SITE}:443/docs/a.pdf`, `${SITE}:/docs/a.pdf`, `${SITE}:8443/docs/a.pdf`]) assert.ok(checkFileUrl(u, SITE).problem, u);
  assert.ok(checkFileUrl(`${SITE}/docs/a.pdf`, SITE).url);
});

/* ---------------- fix round 2: S1, S2 ---------------- */

test('R2 S1: an outbox lookup that throws after a send went is 202 send_uncertain (never the definite 500); the repeat gets the first answer; one provider call', async () => {
  const sender = (real) => ({ ...real, reply: async (o) => { await real.reply(o); throw new Error('after'); } });
  const inboxWrap = (i) => new Proxy(i, { get: (t, k) => (k === 'getOutbox' ? () => { throw new Error('db busy'); } : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
  await withMcp({ senderWrap: sender, inboxWrap }, async (c) => {
    c.seedChat();
    c.all();
    const rid = '11111111-1111-4111-8111-111111111111';
    const r = await c.act('property.send', PROP({ mode: 'link' }), { request_id: rid });
    assert.deepEqual([r.status, r.body.error], [202, 'send_uncertain']);
    assert.equal(c.logRows().at(-1).error, 'send_uncertain', 'the reservation stays counted');
    assert.deepEqual(c.ledger.listForLead('L-1').map((x) => x.status), ['uncertain'], 'the ledger row stays');
    const again = await c.act('property.send', PROP({ mode: 'link' }), { request_id: rid });
    assert.equal(again.body.error, 'send_uncertain');
    assert.equal(c.calls.filter((x) => x.url.includes('/sendText/')).length, 1, 'one provider call in all');
  });
});

test('R2 S2: no ledger reservation = no provider call (503 send_failed, reservation released); the next request sends once, the third is refused', async () => {
  let fail = 1;
  const ledgerWrap = (l) => ({ ...l, record: (o) => { if (fail-- > 0) throw new Error('disk'); return l.record(o); } });
  await withMcp({ ledgerWrap }, async (c) => {
    c.seedChat();
    c.all();
    const a = await c.act('property.send', PROP());
    assert.deepEqual([a.status, a.body.error], [503, 'send_failed']);
    assert.equal(c.calls.length, 0, 'no provider call');
    assert.equal(c.outbox().length, 0, 'no outbox row');
    assert.ok(!['pending', 'send_uncertain'].includes(c.logRows().at(-1).error), 'reservation released');
    assert.equal((await c.act('property.send', PROP())).status, 200);
    assert.equal((await c.act('property.send', PROP())).body.error, 'not_allowed');
    assert.equal(c.calls.length, 1);
  });
});

test('R2 S3: a listing sold or removed between the first lookup and the send is not sent (file.send of its PDF); property.send already looks again', async () => {
  // A catalogue that changes after the first lookup of a request (the preflight awaits in between).
  const flaky = (change) => {
    let n = 0;
    const base = (l) => ({ ...inventory, exact: (id) => inventory.exact(id), all: () => (n++ === 0 ? inventory.all() : inventory.all().map(change)), find: (id) => inventory.find(id) });
    return base;
  };
  const sold = (l) => (l.id === 'BONA-W003' ? { ...l, status: 'sold' } : l);
  const gone = (l) => (l.id === 'BONA-W003' ? { ...l, slug: 'withdrawn-meanwhile' } : l);
  for (const [what, change, code] of [['sold', sold, 'not_found'], ['removed', gone, 'not_found']]) {
    await withMcp({ inv: flaky(change)() }, async ({ act, all, seedChat, calls, ledger }) => {
      seedChat();
      all();
      const r = await act('file.send', { lead_id: 'L-1', url: W3.brochureUrl });
      assert.deepEqual([r.status, r.body.error], [404, code], what);
      assert.equal(calls.length, 0, `${what}: nothing sent`);
      assert.deepEqual(ledger.listForLead('L-1'), [], `${what}: no ledger row`);
    });
  }
  // property.send: the plan is made again after the preflight (mcp-action.mjs propertySend), so a listing sold meanwhile is refused.
  let calls2 = 0;
  const inv2 = { ...inventory, exact: (id) => { calls2++; const l = inventory.exact(id); return calls2 > 1 && l ? { ...l, status: 'sold' } : l; } };
  await withMcp({ inv: inv2 }, async ({ act, all, seedChat, calls }) => {
    seedChat();
    all();
    const r = await act('property.send', PROP());
    assert.equal(r.body.error, 'not_found');
    assert.equal(calls.length, 0);
  });
});

test('R2 S6: any PDF under /listings/<slug>/ belongs to that listing: a nested held-back PDF is held, a foreign PDF there is refused, photos stay allowed', async () => {
  const base = new URL(W3.brochureUrl).pathname.replace(/\/[^/]+$/, '');
  const heldBase = new URL(HELD.brochureUrl).pathname.replace(/\/[^/]+$/, '');
  await withMcp({ site: siteOk('application/pdf', 3 * MB) }, async ({ act, on, seedChat, calls, ledger }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends', 'inbox_picker');
    const nestedHeld = await act('file.send', { lead_id: 'L-1', url: `${SITE}${heldBase}/docs/x.pdf` });
    assert.deepEqual([nestedHeld.status, nestedHeld.body.error], [403, 'not_allowed']);
    assert.match(nestedHeld.body.message, /held back/);
    const foreign = await act('file.send', { lead_id: 'L-1', url: `${SITE}${base}/docs/x.pdf` });
    assert.deepEqual([foreign.status, foreign.body.error], [403, 'not_allowed']);
    assert.match(foreign.body.message, /property\.send/);
    const foreign2 = await act('file.send', { lead_id: 'L-1', url: `${SITE}${base}/other.pdf` });
    assert.equal(foreign2.body.error, 'not_allowed');
    assert.equal(calls.length, 0);
    assert.deepEqual(ledger.listForLead('L-1'), []);
    assert.equal((await act('file.send', { lead_id: 'L-1', url: W3.brochureUrl })).status, 200, 'its own brochure still goes');
  });
  await withMcp({ site: siteOk('image/png', PNG.length, PNG) }, async ({ act, all, seedChat }) => {
    seedChat();
    all();
    assert.equal((await act('file.send', { lead_id: 'L-1', url: `${SITE}${base}/images/photo.png` })).status, 200, 'a photo under the listing is allowed');
  });
});

test('R2 S7: the raw text must be "https://" + the host as written + "/": three or four slashes, a tab or newline, an upper-case scheme, a trailing dot, a port', () => {
  const host = new URL(SITE).host;
  for (const u of [`https:///${host}:443/docs/a.pdf`, `https:///${host}/docs/a.pdf`, `https:////${host}/docs/a.pdf`, `https://${host}\t/docs/a.pdf`, `https://${host}/docs/\na.pdf`,
    `HTTPS://${host}/docs/a.pdf`, `Https://${host}/docs/a.pdf`, `https://${host}./docs/a.pdf`, `https://${host}:443/docs/a.pdf`, `https://.${host}/docs/a.pdf`]) {
    assert.ok(checkFileUrl(u, SITE).problem, JSON.stringify(u));
  }
  assert.ok(checkFileUrl(`https://${host}/docs/a.pdf`, SITE).url);
});

/* ---------------- R7: the fact sheet of a listing without a brochure, on the word of the picker's own check ---------------- */

const sheetOf = (lang) => `${SITE}/listings/${NO_PDF.slug}/factsheet-${lang}.pdf`;

test('R7: property.send of a listing with no brochure sends its fact sheet once ONE HEAD confirmed it, as the picker does; the ledger says factsheet; a brochure asks no HEAD', async () => {
  await withMcp({ withCheck: true }, async ({ act, all, seedChat, calls, siteCalls, ledger }) => {
    seedChat();
    all();
    const r = await act('property.send', PROP({ property_id: NO_PDF.id, lang: 'en' }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(siteCalls.map((c) => c.slice(0, 2)), [['HEAD', sheetOf('en')]], 'asked once, the second look uses that answer');
    const m = mediaCalls(calls);
    assert.deepEqual(m.map((c) => [c.body.media, c.body.fileName]), [[sheetOf('en'), `${NO_PDF.id}-fact-sheet-en.pdf`]]);
    assert.deepEqual(ledger.listForLead('L-1').map((x) => [x.listing_id, x.mode, x.source, x.status]), [[NO_PDF.id, 'pdf', 'factsheet', 'accepted']]);
    const again = await act('property.send', PROP({ property_id: NO_PDF.id, lang: 'ar' }));
    assert.equal(again.body.error, 'not_allowed', 'one PDF of a home per chat, whatever language');
    const brochure = await act('property.send', PROP());
    assert.equal(brochure.status, 200);
    assert.equal(siteCalls.filter((c) => c[1] === W3.brochureUrl).length, 0);
    assert.equal(mediaCalls(calls).length, 2);
  });
});

test('R7: a sheet the site does not have, a held-back brochure, a link and the picker switch OFF send no sheet and (but for the first) ask nothing', async () => {
  await withMcp({ withCheck: true, site: () => new Response(null, { status: 404 }) }, async ({ act, all, seedChat, calls, siteCalls, ledger }) => {
    seedChat();
    all();
    const none = await act('property.send', PROP({ property_id: NO_PDF.id, lang: 'en' }));
    assert.deepEqual([none.status, none.body.error], [400, 'bad_args']);
    assert.match(none.body.message, /no PDF/);
    assert.equal(siteCalls.length, 1);
    assert.equal(calls.length, 0);
    assert.deepEqual(ledger.listForLead('L-1'), []);
    assert.equal((await act('property.send', PROP({ property_id: HELD.id }))).body.error, 'not_allowed');
    assert.equal((await act('property.send', PROP({ property_id: NO_PDF.id, mode: 'link' }))).status, 200);
    assert.equal(siteCalls.length, 1, 'no HEAD for a held-back listing or a link');
  });
  await withMcp({ withCheck: true }, async ({ act, on, seedChat, calls, siteCalls }) => {
    seedChat();
    on('mcp_writes', 'mcp_sends');
    const off = await act('property.send', PROP({ property_id: NO_PDF.id, lang: 'en' }));
    assert.deepEqual([off.status, off.body.error], [400, 'bad_args']);
    assert.deepEqual([siteCalls.length, calls.length], [0, 0], 'the picker switch OFF: as before, no request to the site');
  });
});

test('R7: only the sheet the first look confirmed can go: when the client\'s language changes during the refresh, the other sheet is not sent unasked', async () => {
  const seen = {};
  const onRefresh = async () => { seen.inbox.upsertMessage({ key_id: 'IN-late', lead_id: 'L-1', jid: CLIENT_JID, direction: 'in', sender_kind: 'client', text: 'هل الفيلا متاحة؟', ts: NOW - 1000 }); };
  await withMcp({ withCheck: true, onRefresh }, async ({ act, all, seedChat, calls, siteCalls, ledger, inbox }) => {
    seen.inbox = inbox;
    seedChat();
    all();
    const r = await act('property.send', PROP({ property_id: NO_PDF.id }));
    assert.deepEqual(siteCalls.map((c) => c[1]), [sheetOf('en')]);
    assert.deepEqual([r.status, r.body.error], [400, 'bad_args'], 'the Arabic sheet was never confirmed');
    assert.equal(calls.length, 0);
    assert.deepEqual(ledger.listForLead('L-1'), []);
  });
});
