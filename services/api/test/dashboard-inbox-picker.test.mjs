/**
 * The property picker in a team-inbox chat (2026-12-21 design-bona.md, PR-3), through the real HTTP server over a fake Evolution that
 * counts every request: the catalogue (`/picker`), the send (`/property`, a PDF by URL or a link) and the thumbnail proxy. The data is
 * the repo's own public listings; numbers and names are made up here.
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createApp } from '../index.mjs';
import { openDb } from '../lib/db.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import { DEFAULT_ORIGINS } from '../lib/cors.mjs';
import { createTeam } from '../lib/team.mjs';
import { createInboxStore } from '../lib/inbox/store.mjs';
import { createSender, SEND_PER_MIN, PER_RECIPIENT_PER_MIN } from '../lib/wa-send.mjs';
import { SENDS_PER_MINUTE, LIST_FACTSHEET_HEADS } from '../lib/dashboard/inbox-picker-routes.mjs';
import { createFactsheetCheck, factsheetUrls, listPickerItems } from '../lib/property-catalog.mjs';
import { stopClock } from './helpers/stop-clock.mjs';

const NOW = 1_790_500_000_000;
const ENV = { EVOLUTION_API_URL: 'http://evo.test/', EVOLUTION_API_KEY: 'k', BONA_WA_INSTANCE: 'abdulaziz-personal' };
const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: 'https://bona.azoz.uk' });
const STAFF_PHONE = '966500000001';
const CLIENT = '966500000077';
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(64, 1)]);

// Listings of this repo's public data: a brochure, a held-back brochure, none.
const WITH_PDF = 'BONA-W003';
const WITH_PDF_URL = 'https://bona-real-estate.com/listings/al-wareef-townhouse-jeddah/brochure.pdf';
const HELD = 'BONA-W011';
const NO_PDF = 'BONA-005';

let sidCounter = 0;
const sid = () => `pick${String(++sidCounter).padStart(8, '0')}abcdefghijkl`;

/**
 * `factsheets(url)` answers the HEAD of a fact sheet: a truthy value = 200 application/pdf, null = 404, an Error = a failed request,
 * 'hold' = no answer until `fsRelease()` (all held) or `fsReleaseOne()` (the oldest). Every app here gets this fake check, so no test
 * asks the real site; `fsMax()` is the most HEADs it ever had out at once. `appCheck: true` lets createApp build its own check instead,
 * through `appFetch` (handed in as the app's `fetchImpl`). `inv` replaces the inventory (a test that changes it).
 */
async function withApp(fn, { wrap = null, picker = true, attach = false, pickerFetch = null, onRefresh = null, factsheets = () => null, appCheck = false, appFetch = null, inv = inventory, cfg = {} } = {}) {
  const db = openDb(':memory:');
  let clock = NOW;
  const now = () => clock;
  const logs = [];
  const log = (e) => logs.push(e);
  const fsCalls = [];
  const fsHeld = [];
  let fsOut = 0;
  let fsMax = 0;
  const fsFetch = async (url, init = {}) => {
    fsCalls.push({ url: String(url), method: init.method });
    fsOut += 1;
    fsMax = Math.max(fsMax, fsOut);
    const a = factsheets(String(url));
    if (a === 'hold') return new Promise((resolve) => { fsHeld.push(() => { fsOut -= 1; resolve(new Response(null, { status: 200, headers: { 'content-type': 'application/pdf' } })); }); });
    fsOut -= 1;
    if (a instanceof Error) throw a;
    if (!a) return new Response(null, { status: 404, headers: { 'content-type': 'text/html' } });
    return new Response(null, { status: 200, headers: { 'content-type': 'application/pdf' } });
  };
  const realCheck = createFactsheetCheck({ siteUrl: 'https://bona.azoz.uk', fetchImpl: fsFetch, now, log });
  /** The addresses a send asked the check for (`check()`, the call it waits on). */
  const fsAsked = [];
  const factsheetCheck = appCheck ? undefined : { ...realCheck, check: (u) => { fsAsked.push(u); return realCheck.check(u); } };
  const team = createTeam(db, { now });
  team.setSetting('inbox_replies', '1');
  if (picker) team.setSetting('inbox_picker', '1');
  if (attach) team.setSetting('inbox_attach', '1');
  const inboxStore = createInboxStore(db, { now });
  const evo = { calls: [], reply: (n) => ({ status: 201, body: { key: { id: `KEY-${n}` } } }), gate: null };
  evo.hold = () => {
    let release; let entered;
    const released = new Promise((r) => { release = r; });
    const reached = new Promise((r) => { entered = r; });
    evo.gate = { released, entered };
    return { reached, release };
  };
  const fetchImpl = async (url, init) => {
    evo.calls.push({ url, body: JSON.parse(init.body) });
    const gate = evo.gate;
    if (gate) { evo.gate = null; gate.entered(); await gate.released; }
    const r = evo.reply(evo.calls.length);
    if (r === 'timeout') throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => JSON.stringify(r.body ?? {}) };
  };
  const real = createSender({ env: ENV, team, inbox: inboxStore, db, fetchImpl, now, log, siteUrl: 'https://bona.azoz.uk' });
  const sender = wrap ? wrap(real) : real;
  const backfill = { configured: true, phoneJidOf: (l) => (l?.phone_e164 ? `${l.phone_e164}@s.whatsapp.net` : null), async history() { return { stored: 0, scanned: 0, truncated: false }; }, async refresh(lead) { if (onRefresh) await onRefresh(lead); return { stored: 0, scanned: 0, truncated: false }; } };
  const codes = [];
  const thumbCalls = [];
  const app = createApp({
    config: {
      port: 0, host: '127.0.0.1', siteUrl: 'https://bona.azoz.uk', publicApi: 'https://bona-api.azoz.uk',
      dataDir: null, inventoryFile: WORKTREE_LISTINGS, origins: DEFAULT_ORIGINS, toolToken: 'a'.repeat(32),
      retellApiKey: 'test', retellMock: true, chatAgentId: 'agent_chat', voiceAgentId: 'agent_voice',
      maxBodyBytes: 16 * 1024, chatRatePerMin: 30, tokenRatePerMin: 6, env: ENV, ids: {}, version: '1.0.0',
      toolRatePerMin: 600, toolAuthFailRatePerMin: 10, allowQueryToken: false, trustedProxies: [],
      maxChatsPerDay: 300, maxCallsPerDay: 60, maxTurnsPerSession: 40, dashCookieDays: 30, ...cfg,
      pickerLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      pickerFetch: pickerFetch ?? (async (u, init) => { thumbCalls.push({ url: u, init }); return { status: 200, headers: new Headers(), arrayBuffer: async () => WEBP.buffer.slice(WEBP.byteOffset, WEBP.byteOffset + WEBP.length) }; }),
    },
    inventory: inv, db, team, inboxStore, sender, backfill, now, log,
    ...(appCheck ? { fetchImpl: appFetch } : { factsheetCheck }),
    probeRetell: async () => 'ok',
    sendWhatsApp: async () => ({ ok: true }),
    sendCode: async ({ text }) => { codes.push(text); return { ok: true }; },
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const go = (p, init = {}) => fetch(base + p, { redirect: 'manual', ...init });
  const cookieOf = (res, name) => {
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(';')[0];
      if (pair.slice(0, pair.indexOf('=')) === name && !c.includes('Max-Age=0')) return pair.slice(pair.indexOf('=') + 1);
    }
    return null;
  };
  const form = (p, fields, cookie) => go(p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(cookie ? { Cookie: cookie } : {}) }, body: new URLSearchParams({ _dash: '1', ...fields }).toString() });
  async function login(phone) {
    const before = codes.length;
    const asked = await form('/dashboard/login/code', { phone });
    await app.dashboard.auth.flush();
    assert.equal(codes.length, before + 1);
    const code = /(\d{6})/.exec(codes.at(-1))[1];
    const verified = await form('/dashboard/login/verify', { code }, `bona_dash_try=${cookieOf(asked, 'bona_dash_try')}`);
    return `bona_dash=${cookieOf(verified, 'bona_dash')}`;
  }
  const staffUser = team.addUser({ name: 'Sara', phone: STAFF_PHONE, role: 'staff' });
  const rowsOf = (sql, ...a) => db.db.prepare(sql).all(...a);

  /** GET the catalogue, as inbox-picker.js asks for it. */
  async function list({ lead = 'LEAD-A', cookie, q, headers = {} } = {}) {
    const qs = new URLSearchParams({ lead, ...(q === undefined ? {} : { q }) });
    const res = await go(`/v1/admin/inbox/picker?${qs}`, { headers: { 'X-Bona-Dash': '1', ...(cookie ? { Cookie: cookie } : {}), ...headers } });
    let json = null;
    try { json = await res.clone().json(); } catch { json = null; }
    return { res, json, status: res.status };
  }
  /** One send, as inbox-picker.js sends it. */
  async function send({ lead = 'LEAD-A', cookie, listing = WITH_PDF, mode = 'pdf', lang, caption, sendId = sid(), rev, extra = {}, headers = {}, raw = null, type = 'application/json' } = {}) {
    const r = rev ?? inboxStore.revision(lead);
    const body = raw ?? JSON.stringify({ send_id: sendId, seen_rev: r, listing_id: listing, mode, ...(lang ? { lang } : {}), ...(caption === undefined ? {} : { caption }), ...extra });
    const res = await go(`/v1/admin/inbox/${lead}/property`, {
      method: 'POST', headers: { 'Content-Type': type, 'X-Bona-Dash': '1', ...(cookie ? { Cookie: cookie } : {}), ...headers }, body,
    });
    let json = null;
    try { json = await res.clone().json(); } catch { json = null; }
    return { res, json, sendId, status: res.status };
  }
  try {
    await fn({
      app, db, team, inboxStore, evo, logs, staffUser, go, list, send, rowsOf, thumbCalls, clockTick: (ms) => { clock += ms; },
      fsCalls, fsRelease: () => { while (fsHeld.length) fsHeld.shift()(); }, settle: () => new Promise((r) => setImmediate(r)),
      fsReleaseOne: () => fsHeld.shift()?.(), fsHeldCount: () => fsHeld.length, fsMax: () => fsMax, fsAsked,
      /** Answers every held HEAD, and the ones they let start, until none is left. */
      async drain() { for (let i = 0; i < 100 && fsHeld.length; i += 1) { while (fsHeld.length) fsHeld.shift()(); await new Promise((r) => setImmediate(r)); } },
      staff: () => login('0500000001'), boss: () => login('0593296933'),
      get: (p, { cookie } = {}) => go(p, { headers: cookie ? { Cookie: cookie } : {} }),
    });
  } finally {
    while (fsHeld.length) fsHeld.shift()(); // no HEAD left waiting on its 5 s timer
    await app.dashboard.auth.flush();
    await new Promise((resolve) => app.server.close(resolve));
    db.close();
  }
}

function seedChat(h, { id, name, phone = CLIENT, jid = phone ? `${phone}@s.whatsapp.net` : null, lid = null, state = 'in', language = null, messages = [] }) {
  h.db.insertLead({
    lead_id: id, created: NOW - 3_600_000, updated: NOW - 3_600_000, phone_e164: phone, wa_jid: jid, wa_lid: lid, name, language,
    channel: 'whatsapp', source: 'meta', medium: 'paid', match_method: state === 'in' ? 'ad_meta' : 'keyword',
    stage: 'new', stage_ts: NOW - 3_600_000, first_inbound_ts: NOW - 3_600_000,
    inbox_state: state, inbox_since: state === 'in' ? NOW - 3_600_000 : null,
  });
  for (const m of messages) h.inboxStore.upsertMessage({ lead_id: id, jid: jid ?? lid, direction: 'in', sender_kind: 'client', ...m });
  return id;
}
function seedScene(h) {
  seedChat(h, { id: 'LEAD-A', name: 'Alya Client', language: 'ar', messages: [{ key_id: 'A-1', text: 'hello', ts: NOW + 60_000 }] });
  seedChat(h, { id: 'LEAD-E', name: 'Eve English', phone: '966500000091', messages: [{ key_id: 'E-1', text: 'Is the villa still free?', ts: NOW + 60_000 }] });
  seedChat(h, { id: 'LEAD-L', name: 'Layla Lid', phone: null, lid: '123456789012345@lid', messages: [{ key_id: 'L-1', text: 'hi from a lid chat', ts: NOW + 50_000 }] });
  seedChat(h, { id: 'LEAD-O', name: 'Omar Out', phone: '966500000079', state: 'out' });
  seedChat(h, { id: 'LEAD-T', name: 'Tariq Team', phone: STAFF_PHONE, messages: [{ key_id: 'T-1', text: 'team words', ts: NOW + 30_000 }] });
}
const sentCalls = (h) => h.evo.calls.filter((c) => /sendMedia|sendText/.test(c.url));
const ledgerOf = (h, lead = 'LEAD-A') => h.rowsOf('SELECT * FROM chat_property_files WHERE lead_id = ? ORDER BY id', lead);

/* ---------------- the switch ---------------- */

test('switch OFF: the list, the send and the thumbnail answer the 404 they always did, and the page has no picker', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const boss = await h.boss();
    assert.equal((await h.list({ cookie: boss })).status, 404);
    const s = await h.send({ cookie: boss });
    assert.equal(s.status, 404);
    assert.deepEqual(s.json, { error: 'not_found' });
    assert.equal((await h.get(`/dashboard/picker-thumb/${WITH_PDF}`, { cookie: boss })).status, 404);
    assert.equal(h.evo.calls.length, 0);
    assert.equal(ledgerOf(h).length, 0);
    const page = await (await h.get('/dashboard/inbox/LEAD-A', { cookie: boss })).text();
    assert.doesNotMatch(page, /data-bona-tools|inbox-picker\.js|pkr-/);
  }, { picker: false });
});

test('the thread page: picker ON draws the slot, the script and its own style; with attach also on both styles are there once', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const boss = await h.boss();
    const page = await (await h.get('/dashboard/inbox/LEAD-A', { cookie: boss })).text();
    assert.match(page, /data-bona-tools data-picker="1" hidden/);
    assert.match(page, /<script src="\/dashboard\/inbox-picker\.js" defer>/);
    assert.doesNotMatch(page, /inbox-tools\.js/);
    assert.equal((page.match(/staff files in a thread and the Attach/g) ?? []).length, 0, 'no attach style while attach is off');
    assert.equal((page.match(/the property picker window/g) ?? []).length, 1);
    h.team.setSetting('inbox_attach', '1');
    const both = await (await h.get('/dashboard/inbox/LEAD-A', { cookie: boss })).text();
    assert.match(both, /data-attach="1" data-picker="1"/);
    assert.equal((both.match(/the property picker window/g) ?? []).length, 1);
    assert.equal((both.match(/staff files in a thread and the Attach/g) ?? []).length, 1);
  });
});

/* ---------------- who may ask, and what may be asked ---------------- */

test('signed out, a foreign origin and a missing marker are refused before anything is read or sent', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const boss = await h.boss();
    assert.equal((await h.list({})).status, 401);
    assert.equal((await h.list({ cookie: boss, headers: { Origin: 'https://evil.example' } })).status, 403);
    const noMarker = await h.list({ cookie: boss, headers: { 'X-Bona-Dash': '0' } });
    assert.equal(noMarker.status, 403);
    assert.equal(noMarker.json.error, 'forbidden');
    assert.equal((await h.send({})).status, 401);
    assert.equal((await h.send({ cookie: boss, headers: { Origin: 'https://evil.example' } })).status, 403);
    const nm = await h.send({ cookie: boss, headers: { 'X-Bona-Dash': '0' } });
    assert.equal(nm.status, 403);
    assert.equal(nm.json.error, 'forbidden');
    assert.equal(h.evo.calls.length, 0);
    assert.equal(ledgerOf(h).length, 0);
  });
});

test('the chat gate: a colleague\'s number, a "Not a client" chat, an unknown chat refuse; a lid-only chat cannot be sent to; replies off refuses', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    for (const lead of ['LEAD-T', 'LEAD-O', 'LEAD-NOPE']) {
      const l = await h.list({ cookie: staff, lead });
      assert.equal(l.status, 404, lead);
      assert.equal(l.json.error, 'not_found');
      const s = await h.send({ cookie: staff, lead, rev: 0 });
      assert.equal(s.status, 404, lead);
      assert.equal(s.json.message, 'This chat is not open for replies.');
    }
    const lid = await h.send({ cookie: staff, lead: 'LEAD-L' });
    assert.equal(lid.status, 409);
    assert.equal(lid.json.error, 'lid_only');
    assert.equal(h.evo.calls.length, 0);
    assert.equal(ledgerOf(h, 'LEAD-L').length, 0);
    h.team.setSetting('inbox_replies', '0');
    const off = await h.send({ cookie: staff });
    assert.equal(off.status, 503);
    assert.equal(off.json.error, 'replies_off');
    h.team.setSetting('inbox_replies', '1');
    h.team.setSetting('sending_enabled', '0');
    const sendingOff = await h.send({ cookie: staff });
    assert.equal(sendingOff.status, 503);
    assert.equal(sendingOff.json.error, 'sending_disabled');
    assert.equal(h.evo.calls.length, 0);
  });
});

test('a stale page is refused, nothing is sent and nothing is written to the ledger', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const stale = await h.send({ cookie: staff, rev: h.inboxStore.revision('LEAD-A') - 1 });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.error, 'stale');
    assert.equal(h.evo.calls.length, 0);
    assert.equal(ledgerOf(h).length, 0);
  });
});

/* ---------------- the list ---------------- */

test('the list: every offered listing with both languages, the client\'s name and language, no brochure address that is not public', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.list({ cookie: staff });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.ok, true);
    assert.equal(r.json.client, 'Alya Client');
    assert.equal(r.json.lang, 'ar', 'the lead\'s own language');
    assert.equal(r.res.headers.get('cache-control'), 'no-store');
    assert.equal(r.json.items.length, listPickerItems({ inventory }).length);
    assert.ok(r.json.items.length >= 24, `${r.json.items.length} items`); // validate.mjs MIN_LISTINGS
    assert.equal(r.json.ledger, true);
    const w = r.json.items.find((i) => i.id === WITH_PDF);
    assert.equal(w.thumb, `/dashboard/picker-thumb/${WITH_PDF}`);
    assert.equal(w.pdf.en, 'brochure');
    assert.equal(w.pdf_url.en, WITH_PDF_URL);
    assert.equal(w.pdf_name.en, `${WITH_PDF}-brochure.pdf`);
    assert.match(w.url.en, /^https:\/\/bona\.azoz\.uk\/properties\//);
    assert.match(w.url.ar, /\/ar\/properties\//);
    assert.match(w.link_text.ar, /https:\/\/bona\.azoz\.uk\/ar\/properties\//);
    assert.match(w.caption.en, /^Malfa Jeddah/);
    assert.equal(w.sent, null);
    const held = r.json.items.find((i) => i.id === HELD);
    assert.deepEqual([held.held, held.pdf.en, held.pdf.ar, held.pdf_url.en], [true, null, null, null], 'a held brochure is never offered, not even its address');
    const none = r.json.items.find((i) => i.id === NO_PDF);
    assert.deepEqual([none.pdf.en, none.pdf.ar, none.pdf_url.en], [null, null, null]);
    const flat = JSON.stringify(r.json);
    assert.doesNotMatch(flat, /966\d{9}/, 'no phone number');
    assert.doesNotMatch(flat, /hello/, 'no message text');
    const eng = await h.list({ cookie: staff, lead: 'LEAD-E' });
    assert.equal(eng.json.lang, 'en', 'no stored language: the script of the last client message');
  });
});

test('the list searches Arabic and English, an id, a developer; Arabic letters and digits fold; a missing word finds nothing', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const ids = async (q) => (await h.list({ cookie: staff, q })).json.items.map((i) => i.id);
    assert.ok((await ids('الشاطئ')).includes('BONA-W014'));
    assert.deepEqual(await ids('W014'), ['BONA-W014']);
    assert.deepEqual(await ids('bona-w014'), ['BONA-W014']);
    assert.ok((await ids('Darco')).includes('BONA-W014'));
    assert.ok((await ids('داركو')).includes('BONA-W014'));
    assert.ok((await ids('saedan')).includes(WITH_PDF), 'by developer');
    assert.ok((await ids('فيصل بن سعيدان')).includes(WITH_PDF));
    assert.ok((await ids('الوريف')).includes(WITH_PDF));
    assert.deepEqual(await ids('BONA-٠١٤'), ['BONA-014'], 'Arabic digits');
    assert.deepEqual(await ids('zzzz no such listing'), []);
    assert.equal((await ids('')).length, (await ids(undefined)).length);
    assert.equal((await h.list({ cookie: staff, q: 'x'.repeat(5000) })).status, 200, 'a long query is cut, not refused');
  });
});

/* ---------------- sending a PDF ---------------- */

test('Send PDF: Evolution gets the brochure by its address on Bona\'s site, a named document with the default caption; one ledger row; the page revision moves', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.send({ cookie: staff, mode: 'pdf', lang: 'en' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.ok, r.json.status, r.json.mode, r.json.listing_id], [true, 'accepted', 'pdf', WITH_PDF]);
    assert.equal(r.json.rev, h.inboxStore.revision('LEAD-A'));
    assert.equal(r.res.headers.get('cache-control'), 'no-store');
    const calls = sentCalls(h);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/message\/sendMedia\//);
    assert.equal(calls[0].body.mediatype, 'document');
    assert.equal(calls[0].body.mimetype, 'application/pdf');
    assert.equal(calls[0].body.media, WITH_PDF_URL);
    assert.equal(calls[0].body.fileName, `${WITH_PDF}-brochure.pdf`);
    assert.match(calls[0].body.caption, /^Malfa Jeddah, Maren Townhouse, Al-Wareef\nPrice on request$/);
    const led = ledgerOf(h);
    assert.equal(led.length, 1);
    assert.deepEqual([led[0].listing_id, led[0].mode, led[0].origin, led[0].actor, led[0].source, led[0].status, led[0].send_id],
      [WITH_PDF, 'pdf', 'human', h.staffUser.user_id, 'brochure', 'accepted', r.sendId]);
    const outbox = h.rowsOf('SELECT * FROM wa_outbox WHERE send_id = ?', r.sendId)[0];
    assert.equal(outbox.status, 'accepted');
    assert.equal(outbox.media_kind, null, 'the AI\'s PDF caps never see a staff send');
    const msg = h.rowsOf('SELECT * FROM wa_messages WHERE lead_id = ? AND direction = ?', 'LEAD-A', 'out');
    assert.equal(msg.length, 1);
    assert.match(msg[0].media_type, /^\[document: BONA-W003-brochure\.pdf\]$/);
  });
});

test('Send PDF: the member\'s own caption replaces the default; the Arabic brochure caption follows the chosen language; the page cannot name a file or an address', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.send({ cookie: staff, mode: 'pdf', lang: 'ar', caption: 'تفضل البروشور', extra: { url: 'https://evil.example/x.pdf', file_name: 'evil.pdf', media: 'https://evil.example/y.pdf', fileName: 'z.pdf' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const c = sentCalls(h)[0].body;
    assert.equal(c.caption, 'تفضل البروشور');
    assert.equal(c.media, WITH_PDF_URL, 'the server takes the address from the listing');
    assert.equal(c.fileName, `${WITH_PDF}-brochure.pdf`);
    const dflt = await h.send({ cookie: staff, listing: 'BONA-W014', mode: 'pdf', lang: 'ar' });
    assert.equal(dflt.status, 200, JSON.stringify(dflt.json));
    assert.match(sentCalls(h)[1].body.caption, /^داركو برايم/);
  });
});

test('a held-back brochure cannot be sent as a PDF (422, nothing out, no ledger row) but its link can', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.send({ cookie: staff, listing: HELD, mode: 'pdf' });
    assert.equal(r.status, 422);
    assert.equal(r.json.error, 'pdf_held');
    assert.equal(r.json.message, 'The PDF of this property is held back. Send the link instead.');
    assert.equal(h.evo.calls.length, 0);
    assert.equal(ledgerOf(h).length, 0);
    const link = await h.send({ cookie: staff, listing: HELD, mode: 'link', lang: 'en' });
    assert.equal(link.status, 200, JSON.stringify(link.json));
    const t = sentCalls(h)[0];
    assert.match(t.url, /sendText/);
    assert.doesNotMatch(JSON.stringify(t.body), /brochure\.pdf/, 'the link text does not carry the held file');
    assert.match(t.body.text, /https:\/\/bona\.azoz\.uk\/properties\/sadana-townhouse-al-rawdah/);
  });
});

test('a listing with no PDF refuses the PDF route (422 no_pdf) and still sends its link', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.send({ cookie: staff, listing: NO_PDF, mode: 'pdf' });
    assert.equal(r.status, 422);
    assert.equal(r.json.error, 'no_pdf');
    assert.equal(h.evo.calls.length, 0);
    assert.equal(ledgerOf(h).length, 0);
    const link = await h.send({ cookie: staff, listing: NO_PDF, mode: 'link' });
    assert.equal(link.status, 200, JSON.stringify(link.json));
    assert.equal(ledgerOf(h)[0].mode, 'link');
  });
});

/* ---------------- sending a link ---------------- */

test('Send link: one text with title, price and the page address in the chosen language; the note goes in front; one ledger row of mode link', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.send({ cookie: staff, mode: 'link', lang: 'ar', caption: 'هذا ما تحدثنا عنه' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const calls = sentCalls(h);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /sendText/);
    const text = calls[0].body.text;
    assert.match(text, /^هذا ما تحدثنا عنه\n\nملفى جدة، تاون هاوس مرن، الوريف\n/);
    assert.match(text, /https:\/\/bona\.azoz\.uk\/ar\/properties\/al-wareef-townhouse-jeddah/);
    const led = ledgerOf(h);
    assert.deepEqual([led.length, led[0].mode, led[0].source, led[0].origin, led[0].status], [1, 'link', 'page', 'human', 'accepted']);
    const en = await h.send({ cookie: staff, mode: 'link', lang: 'en' });
    assert.equal(en.status, 200, JSON.stringify(en.json));
    assert.match(sentCalls(h)[1].body.text, /^Malfa Jeddah[^\n]*\nPrice on request\nhttps:\/\/bona\.azoz\.uk\/properties\//);
  });
});

test('without a language the client\'s own is used', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.send({ cookie: staff, lead: 'LEAD-E', mode: 'link' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.match(sentCalls(h)[0].body.text, /\/properties\/al-wareef/);
    assert.doesNotMatch(sentCalls(h)[0].body.text, /\/ar\/properties/);
  });
});

/* ---------------- what the server decides ---------------- */

test('the listing id is checked against the inventory: unknown, malformed, a sold-style odd id, loose text and a slug all fail; nothing is sent', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const unknown = await h.send({ cookie: staff, listing: 'BONA-W999' });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.error, 'unknown_listing');
    for (const bad of ['garden villa', 'al-wareef-townhouse-jeddah', '../etc/passwd', 'BONA-W003; DROP', '']) {
      const r = await h.send({ cookie: staff, listing: bad });
      assert.equal(r.status, 400, bad);
      assert.equal(r.json.error, 'bad_listing', bad);
    }
    const odd = await h.send({ cookie: staff, raw: JSON.stringify({ send_id: sid(), seen_rev: 1, listing_id: 12345, mode: 'pdf' }) });
    assert.equal(odd.json.error, 'bad_listing');
    assert.equal(h.evo.calls.length, 0);
    assert.equal(ledgerOf(h).length, 0);
  });
});

test('the body is checked: JSON only, small, a send id of the right shape, a mode, a language, a caption of at most 500', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const code = async (o) => (await h.send({ cookie: staff, ...o })).json?.error;
    assert.equal((await h.send({ cookie: staff, type: 'text/plain' })).status, 415);
    assert.equal(await code({ raw: 'not json' }), 'bad_body');
    assert.equal(await code({ raw: '[]' }), 'bad_body');
    assert.equal(await code({ raw: 'null' }), 'bad_body');
    assert.equal(await code({ sendId: 'short' }), 'bad_send_id');
    assert.equal(await code({ mode: 'file' }), 'bad_mode');
    assert.equal(await code({ lang: 'fr' }), 'bad_lang');
    assert.equal(await code({ caption: 'x'.repeat(501) }), 'bad_text');
    assert.equal(await code({ caption: 12 }), 'bad_text');
    assert.equal(await code({ rev: 'abc' }), 'bad_seen_rev');
    const big = await h.send({ cookie: staff, raw: JSON.stringify({ pad: 'x'.repeat(20_000) }) });
    assert.equal(big.status, 413);
    assert.equal(big.json.error, 'body_too_big');
    assert.equal(h.evo.calls.length, 0);
  });
});

/* ---------------- idempotency ---------------- */

test('a message that arrives while a property is on its way is not in the number of the answer, nor in the answer to a repeat', async () => {
  for (const mode of ['link', 'pdf']) {
    await withApp(async (h) => {
      seedScene(h);
      const staff = await h.staff();
      const sendId = sid();
      const rev = h.inboxStore.revision('LEAD-A');
      h.evo.reply = (n) => {
        if (n === 1) h.inboxStore.upsertMessage({ key_id: 'IN-STOP', lead_id: 'LEAD-A', jid: 'x@s.whatsapp.net', direction: 'in', sender_kind: 'client', text: 'stop', ts: Date.now() });
        return { status: 201, body: { key: { id: `KEY-${n}` } } };
      };
      const a = await h.send({ cookie: staff, sendId, mode, rev });
      assert.deepEqual([a.status, a.json.rev, h.inboxStore.revision('LEAD-A')], [200, rev + 3, rev + 4], mode);
      const again = await h.send({ cookie: staff, sendId, mode, rev });
      assert.deepEqual([again.json.duplicate, again.json.rev], [true, rev + 3], mode);
      const b = await h.send({ cookie: staff, mode, rev: a.json.rev });
      assert.deepEqual([b.status, b.json.error], [409, 'stale'], mode);
    });
  }
});

test('the same send id twice, one after the other: one message, one ledger row, the second answer is the first one marked duplicate', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const sendId = sid();
    const a = await h.send({ cookie: staff, sendId, mode: 'link' });
    assert.equal(a.status, 200);
    const b = await h.send({ cookie: staff, sendId, mode: 'link', rev: a.json.rev });
    assert.equal(b.status, 200, JSON.stringify(b.json));
    assert.equal(b.json.ok, true);
    assert.equal(b.json.duplicate, true);
    assert.equal(sentCalls(h).length, 1);
    assert.equal(ledgerOf(h).length, 1);
    // A PDF the same way
    const pid = sid();
    const p1 = await h.send({ cookie: staff, sendId: pid, mode: 'pdf' });
    const p2 = await h.send({ cookie: staff, sendId: pid, mode: 'pdf', rev: p1.json.rev });
    assert.deepEqual([p1.status, p2.status, p2.json.duplicate], [200, 200, true]);
    assert.equal(sentCalls(h).length, 2);
    assert.equal(ledgerOf(h).length, 2);
  });
});

test('a double tap while the first request is still out: both get the one answer, one message, one ledger row', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const gate = h.evo.hold();
    const sendId = sid();
    const first = h.send({ cookie: staff, sendId, mode: 'pdf' });
    await gate.reached;
    const second = h.send({ cookie: staff, sendId, mode: 'pdf' });
    await new Promise((r) => setTimeout(r, 30));
    gate.release();
    const [a, b] = await Promise.all([first, second]);
    assert.deepEqual([a.status, b.status], [200, 200], JSON.stringify([a.json, b.json]));
    assert.equal(b.json.duplicate, true);
    assert.equal(a.json.duplicate, undefined);
    assert.equal(sentCalls(h).length, 1);
    assert.equal(ledgerOf(h).length, 1);
  });
});

test('another member cannot reuse someone else\'s send id: it is refused and nothing is sent', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const boss = await h.boss();
    const sendId = sid();
    assert.equal((await h.send({ cookie: staff, sendId, mode: 'link' })).status, 200);
    const other = await h.send({ cookie: boss, sendId, mode: 'link' });
    assert.equal(other.status, 400);
    assert.equal(other.json.error, 'bad_send_id');
    assert.equal(sentCalls(h).length, 1);
    assert.equal(ledgerOf(h).length, 1);
  });
});

test('"busy" keeps the send id: the page retries with the same one and it sends once, with one ledger row', async () => {
  let busyFirst = true;
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const sendId = sid();
    const a = await h.send({ cookie: staff, sendId, mode: 'pdf' });
    assert.equal(a.status, 429);
    assert.equal(a.json.error, 'busy');
    assert.equal(a.res.headers.get('retry-after'), '3');
    assert.equal(a.json.send_id, sendId, 'the same id comes back');
    assert.equal(ledgerOf(h).length, 0, 'nothing went, nothing is written');
    assert.equal(h.evo.calls.length, 0);
    const b = await h.send({ cookie: staff, sendId, mode: 'pdf' });
    assert.equal(b.status, 200, JSON.stringify(b.json));
    assert.equal(sentCalls(h).length, 1);
    assert.equal(ledgerOf(h).length, 1);
    assert.equal(ledgerOf(h)[0].send_id, sendId);
  }, { wrap: (real) => ({ ...real, replyMedia: async (o) => { if (busyFirst) { busyFirst = false; return { ok: false, error: 'busy' }; } return real.replyMedia(o); } }) });
});

test('"in_progress" from the sender (a send that still waits) answers 429 with Retry-After, writes nothing, and the same id works after', async () => {
  let waiting = true;
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const sendId = sid();
    const a = await h.send({ cookie: staff, sendId, mode: 'pdf' });
    assert.equal(a.status, 429);
    assert.equal(a.json.error, 'in_progress');
    assert.equal(a.json.message, 'This is still sending. Wait a moment.');
    assert.equal(a.res.headers.get('retry-after'), '3');
    assert.equal(ledgerOf(h).length, 0);
    const b = await h.send({ cookie: staff, sendId, mode: 'pdf' });
    assert.equal(b.status, 200, JSON.stringify(b.json));
    assert.equal(ledgerOf(h).length, 1);
  }, { wrap: (real) => ({ ...real, replyMedia: async (o) => { if (waiting) { waiting = false; return { ok: false, error: 'in_progress' }; } return real.replyMedia(o); } }) });
});

test('the member limiter: past the cap a send is refused before the listing is even looked up', async (t) => {
  stopClock(t);
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    for (let i = 0; i < SENDS_PER_MINUTE; i += 1) assert.equal((await h.send({ cookie: staff, listing: 'BONA-W999' })).status, 404);
    const r = await h.send({ cookie: staff, listing: 'BONA-W999' });
    assert.equal(r.status, 429);
    assert.equal(r.json.error, 'picker_rate_limited');
    assert.ok(r.res.headers.get('retry-after'));
    const boss = await h.boss();
    assert.equal((await h.send({ cookie: boss, listing: 'BONA-W999' })).status, 404, 'another member has their own allowance');
  });
});

/* ---------------- when WhatsApp does not say yes ---------------- */

test('a timeout is "not sure it went": 202, a ledger row marked uncertain, and a retry with the same id sends nothing more and writes nothing more', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    h.evo.reply = () => 'timeout';
    const sendId = sid();
    const a = await h.send({ cookie: staff, sendId, mode: 'pdf' });
    assert.equal(a.status, 202, JSON.stringify(a.json));
    assert.equal(a.json.error, 'send_uncertain');
    assert.equal(a.json.message, 'Not sure it went. Check WhatsApp before sending it again.');
    assert.equal(ledgerOf(h).length, 1);
    assert.equal(ledgerOf(h)[0].status, 'uncertain');
    h.evo.reply = (n) => ({ status: 201, body: { key: { id: `KEY-${n}` } } });
    const b = await h.send({ cookie: staff, sendId, mode: 'pdf' });
    assert.equal(b.status, 202);
    assert.equal(sentCalls(h).length, 1);
    assert.equal(ledgerOf(h).length, 1);
  });
});

test('a send WhatsApp turned down writes no ledger row, and the next try is a new send', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    h.evo.reply = () => ({ status: 400, body: { message: 'bad' } });
    const a = await h.send({ cookie: staff, mode: 'link' });
    assert.equal(a.status, 503);
    assert.equal(a.json.error, 'send_failed');
    assert.equal(ledgerOf(h).length, 0);
    h.evo.reply = (n) => ({ status: 201, body: { key: { id: `KEY-${n}` } } });
    const b = await h.send({ cookie: staff, mode: 'link' });
    assert.equal(b.status, 200);
    assert.equal(ledgerOf(h).length, 1);
  });
});

test('the ledger being unreadable does not stop a send, and the list says so', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    h.db.db.exec('ALTER TABLE chat_property_files RENAME TO chat_property_files_gone');
    const l = await h.list({ cookie: staff });
    assert.equal(l.status, 200);
    assert.equal(l.json.ledger, false);
    const r = await h.send({ cookie: staff, mode: 'link' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(sentCalls(h).length, 1);
    assert.ok(h.logs.some((e) => e.evt === 'dash.picker.ledger_failed'));
  });
});

/* ---------------- "already sent" ---------------- */

test('the list marks what this chat already got: PDF and link, when and by whom; another chat is not marked', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    assert.equal((await h.send({ cookie: staff, mode: 'pdf' })).status, 200);
    const sent2 = await h.send({ cookie: staff, mode: 'link', lang: 'en' });
    assert.equal(sent2.status, 200);
    const l = await h.list({ cookie: staff });
    const row = l.json.items.find((i) => i.id === WITH_PDF);
    assert.deepEqual([row.sent.pdf.by, row.sent.pdf.origin, row.sent.pdf.status, row.sent.link.by], ['Sara', 'human', 'accepted', 'Sara']);
    assert.equal(typeof row.sent.pdf.at, 'number');
    assert.equal(l.json.items.find((i) => i.id === 'BONA-W014').sent, null);
    const other = await h.list({ cookie: staff, lead: 'LEAD-E' });
    assert.equal(other.json.items.find((i) => i.id === WITH_PDF).sent, null);
    // the bot's and the Claude app's rows show too, without a name
    h.db.db.prepare("INSERT INTO chat_property_files (lead_id, listing_id, mode, origin, actor, source, status, send_id, created) VALUES ('LEAD-A','BONA-W014','pdf','bot',NULL,'brochure','accepted',NULL,?)").run(NOW);
    const l2 = await h.list({ cookie: staff });
    const bot = l2.json.items.find((i) => i.id === 'BONA-W014').sent.pdf;
    assert.deepEqual([bot.origin, bot.by], ['bot', null]);
    // staff may still send it again (the bot may not)
    assert.equal((await h.send({ cookie: staff, mode: 'pdf', listing: 'BONA-W014' })).status, 200);
  });
});

/* ---------------- privacy ---------------- */

test('no client number, name or text and no caption in a log line', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    await h.list({ cookie: staff });
    await h.send({ cookie: staff, mode: 'link', caption: 'secret caption words' });
    await h.send({ cookie: staff, mode: 'pdf', caption: 'another secret caption' });
    h.evo.reply = () => ({ status: 400, body: {} });
    await h.send({ cookie: staff, mode: 'link', caption: 'failing secret caption' });
    const flat = JSON.stringify(h.logs);
    assert.ok(h.logs.some((e) => e.evt === 'dash.picker'), 'a line was written');
    for (const bad of [CLIENT, '0500000077', 'Alya', 'secret caption', 'another secret', 'failing secret', 'hello']) assert.ok(!flat.includes(bad), `log has ${bad}`);
    const audit = JSON.stringify(h.rowsOf('SELECT * FROM audit_log'));
    for (const bad of [CLIENT, 'Alya', 'secret caption']) assert.ok(!audit.includes(bad), `audit has ${bad}`);
  });
});

/* ---------------- the thumbnail ---------------- */

test('a thumbnail comes through the proxy: signed in, the listing\'s own file, type from the bytes, private cache, nosniff, nothing of the member on the fetch', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const out = await h.get(`/dashboard/picker-thumb/${WITH_PDF}`);
    assert.equal(out.status, 302, 'signed out: the page router sends to the login');
    assert.match(out.headers.get('location'), /login/);
    assert.equal(h.thumbCalls.length, 0);
    const r = await h.get(`/dashboard/picker-thumb/${WITH_PDF}`, { cookie: staff });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/webp');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('cache-control'), 'private, max-age=86400');
    assert.equal(Buffer.from(await r.arrayBuffer()).equals(WEBP), true);
    assert.equal(h.thumbCalls[0].url, 'https://bona.azoz.uk/listings/al-wareef-townhouse-jeddah/01-thumb.webp');
    assert.deepEqual(Object.keys(h.thumbCalls[0].init.headers).sort(), ['Accept', 'User-Agent']);
    assert.equal(JSON.stringify(h.thumbCalls[0].init).includes('bona_dash'), false, 'no cookie of the member');
    // a remote one (the older listings)
    const far = await h.get(`/dashboard/picker-thumb/${NO_PDF}`, { cookie: staff });
    assert.equal(far.status, 200);
    assert.match(h.thumbCalls.at(-1).url, /^https:\/\/tk-storage\.azoz\.uk\//);
    // a second ask is served from memory
    const n = h.thumbCalls.length;
    await h.get(`/dashboard/picker-thumb/${WITH_PDF}`, { cookie: staff });
    assert.equal(h.thumbCalls.length, n);
  });
});

test('a thumbnail that cannot be had is a plain 404: unknown id, a bad id, a failing host, an image that is not an image', async () => {
  let mode = 'fail';
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    assert.equal((await h.get('/dashboard/picker-thumb/BONA-W999', { cookie: staff })).status, 404);
    assert.equal((await h.get('/dashboard/picker-thumb/not-an-id', { cookie: staff })).status, 404);
    assert.equal((await h.get(`/dashboard/picker-thumb/${WITH_PDF}`, { cookie: staff })).status, 404);
    mode = 'html';
    assert.equal((await h.get('/dashboard/picker-thumb/BONA-W006', { cookie: staff })).status, 404);
  }, {
    pickerFetch: async () => (mode === 'fail' ? { status: 500, headers: new Headers() }
      : { status: 200, headers: new Headers({ 'content-type': 'image/webp' }), arrayBuffer: async () => Buffer.from('<html><script>1</script></html>').buffer }),
  });
});

test('a sender answer this route does not know is "not sure it went" (202, ledger uncertain), never a refusal; a sender that throws is the same', async () => {
  let mode = 'unknown';
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const a = await h.send({ cookie: staff, mode: 'pdf' });
    assert.equal(a.status, 202, JSON.stringify(a.json));
    assert.equal(a.json.error, 'send_uncertain');
    assert.equal(ledgerOf(h).length, 1);
    assert.equal(ledgerOf(h)[0].status, 'uncertain');
    mode = 'throw';
    const b = await h.send({ cookie: staff, mode: 'pdf', listing: 'BONA-W014' });
    assert.equal(b.status, 202, JSON.stringify(b.json));
    assert.equal(b.json.error, 'send_uncertain');
    assert.equal(ledgerOf(h).length, 2);
  }, { wrap: (real) => ({ ...real, replyMedia: async (o) => { await real.replyMedia(o); if (mode === 'throw') throw new Error('boom'); return { ok: false, error: 'something_new', sendId: o.sendId }; } }) });
});

/* ---------------- fix round 1 ---------------- */

test('C3: the caption loses control characters and bidi override marks before it reaches the provider; line breaks stay', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.send({ cookie: staff, mode: 'pdf', caption: 'Hello\u0000 there‮ evil⁦x⁩\r\nnext line\u0007' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(sentCalls(h)[0].body.caption, 'Hello there evilx\nnext line');
    const l = await h.send({ cookie: staff, mode: 'link', lang: 'en', caption: 'a‮b\u0000c' });
    assert.equal(l.status, 200);
    assert.match(sentCalls(h)[1].body.text, /^abc\n\n/);
  });
});

test('P3: no caption in the body = the default built from the listing at send time; what the member SAW must still be it, else 409 and nothing is sent', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const l = await h.list({ cookie: staff });
    const shown = l.json.items.find((i) => i.id === WITH_PDF).caption.en;
    const ok = await h.send({ cookie: staff, mode: 'pdf', lang: 'en', extra: { shown } });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(sentCalls(h)[0].body.caption, shown);
    // the price changes while the window is open
    const listing = inventory.exact(WITH_PDF);
    const was = listing.price;
    listing.price = { amount: 1_234_000, currency: 'SAR' };
    try {
      const changed = await h.send({ cookie: staff, mode: 'pdf', lang: 'en', listing: WITH_PDF, extra: { shown } });
      assert.equal(changed.status, 409);
      assert.equal(changed.json.error, 'listing_changed');
      assert.equal(sentCalls(h).length, 1, 'nothing went');
      assert.equal(ledgerOf(h).length, 1);
      const link = await h.send({ cookie: staff, mode: 'link', lang: 'en', extra: { shown: 'old link text' } });
      assert.equal(link.json.error, 'listing_changed', 'the link text is checked too');
      // the member sees the new text and sends again: the NEW price goes out, not a stale one
      const l2 = await h.list({ cookie: staff });
      const shown2 = l2.json.items.find((i) => i.id === WITH_PDF).caption.en;
      assert.notEqual(shown2, shown);
      const again = await h.send({ cookie: staff, mode: 'pdf', lang: 'en', extra: { shown: shown2 } });
      assert.equal(again.status, 200, JSON.stringify(again.json));
      assert.equal(sentCalls(h)[1].body.caption, shown2);
      assert.match(sentCalls(h)[1].body.caption, /1,234,000|1\.234|1234/);
      // the member's own caption has no default to compare
      const own = await h.send({ cookie: staff, mode: 'pdf', lang: 'en', caption: 'mine', extra: { shown: 'anything' } });
      assert.equal(own.status, 200);
    } finally { listing.price = was; }
    assert.equal((await h.send({ cookie: staff, mode: 'link', extra: { shown: 5 } })).json.error, 'bad_body');
  });
});

test('P4: a send that ends after the chat left the inbox writes no ledger row (and says why in the log)', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    h.evo.reply = (n) => { h.db.updateLead('LEAD-A', { inbox_state: 'out' }); return { status: 201, body: { key: { id: `KEY-${n}` } } }; };
    const r = await h.send({ cookie: staff, mode: 'link' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(ledgerOf(h).length, 0, 'the purged chat gets no new row');
    assert.ok(h.logs.some((e) => e.evt === 'dash.picker.ledger_skipped' && e.code === 'chat_gone'));
    assert.doesNotMatch(JSON.stringify(h.logs), /LEAD-A.*ledger_skipped/);
  });
});

test('P5: a finished send id used again for ANOTHER listing or mode is refused (409 send_id_reused), never "accepted"; the same request still gets its first answer', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const sendId = sid();
    const a = await h.send({ cookie: staff, sendId, mode: 'pdf', listing: WITH_PDF });
    assert.equal(a.status, 200);
    for (const [listing, mode] of [['BONA-W014', 'pdf'], [WITH_PDF, 'link'], ['BONA-W014', 'link']]) {
      const r = await h.send({ cookie: staff, sendId, mode, listing, rev: a.json.rev });
      assert.equal(r.status, 409, `${listing} ${mode}`);
      assert.equal(r.json.error, 'send_id_reused');
    }
    const same = await h.send({ cookie: staff, sendId, mode: 'pdf', listing: WITH_PDF, rev: a.json.rev });
    assert.deepEqual([same.status, same.json.duplicate, same.json.listing_id, same.json.mode], [200, true, WITH_PDF, 'pdf']);
    assert.equal(sentCalls(h).length, 1);
    assert.equal(ledgerOf(h).length, 1);
  });
});

test('P5: while the first request is still out, the same id for another listing is refused too', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const gate = h.evo.hold();
    const sendId = sid();
    const first = h.send({ cookie: staff, sendId, mode: 'pdf', listing: WITH_PDF });
    await gate.reached;
    const other = await h.send({ cookie: staff, sendId, mode: 'pdf', listing: 'BONA-W014' });
    assert.equal(other.status, 409);
    assert.equal(other.json.error, 'send_id_reused');
    gate.release();
    assert.equal((await first).status, 200);
    assert.equal(sentCalls(h).length, 1);
  });
});

/* ---------------- follow-up of the picker PR (G1-G7) ---------------- */

/*
 * The page's own send rules (assets/inbox-picker.js, its core) against this real server. Unlike `send()` above, which reads the chat's
 * current revision on every call, this fake page keeps ITS OWN revision: the one the thread was drawn with, then only what a 200 says
 * (as the page does). That is what showed G1: a refusal that wrote the page's own outbox row leaves the page one step behind.
 */
const PICKER_JS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../lib/dashboard/assets/inbox-picker.js');
function pickerCore() {
  const sandbox = { module: { exports: {} }, crypto: globalThis.crypto, Uint8Array };
  vm.runInNewContext(fs.readFileSync(PICKER_JS, 'utf8'), sandbox, { filename: 'inbox-picker.js' });
  return sandbox.module.exports;
}
async function pageOf(h, { cookie, lead = 'LEAD-A' }) {
  const core = pickerCore();
  const ctx = { rev: h.inboxStore.revision(lead) }; // the revision in the thread page's reply form
  const rows = (await h.list({ cookie, lead })).json.items;
  const posts = [];
  const waits = [];
  const io = {
    post: async (body) => {
      posts.push(JSON.parse(JSON.stringify(body)));
      const res = await h.go(`/v1/admin/inbox/${lead}/property`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bona-Dash': '1', Cookie: cookie }, body: JSON.stringify(body),
      });
      let json = null;
      try { json = await res.json(); } catch { json = null; }
      return { status: res.status, body: json };
    },
    sleep: async (ms) => { waits.push(ms); },
    onState: () => {},
  };
  /** One tap on Send in a fresh confirm step (a new send id), as the page does it. */
  const send = async (listing, mode = 'link', lang = 'en', sendId = core.newSendId()) => {
    const sel = { row: rows.find((r) => r.id === listing), mode, lang, caption: '', edited: false, sendId };
    return JSON.parse(JSON.stringify(await core.sendPick(sel, ctx, io)));
  };
  return { core, ctx, posts, waits, send, reload: () => { ctx.rev = h.inboxStore.revision(lead); } };
}
const clientMessages = (h, lead = 'LEAD-A') => h.rowsOf("SELECT COUNT(*) AS n FROM wa_messages WHERE lead_id = ? AND direction = 'in'", lead)[0].n;

test('G1: a WhatsApp limit (the real limiter) on the page\'s own revision: nothing more goes, no automatic retry, the page asks for a reload', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const page = await pageOf(h, { cookie: staff });
    const cap = Math.min(SEND_PER_MIN, PER_RECIPIENT_PER_MIN);
    for (let i = 0; i < cap; i += 1) assert.equal((await page.send(WITH_PDF, 'link')).state, 'sent', `send ${i + 1}`);
    assert.equal(page.ctx.rev, h.inboxStore.revision('LEAD-A'), 'the page follows its own sends from their 200');
    const clientIn = clientMessages(h);
    const r = await page.send(WITH_PDF, 'link');
    assert.equal(r.state, 'reload', JSON.stringify(r));
    assert.equal(r.message, page.core.TEXT.limit);
    assert.equal(page.posts.length, cap + 1, 'no automatic retry (it could only be refused as "stale")');
    assert.deepEqual(page.waits, [], 'no 30 s wait with the window locked');
    assert.equal(sentCalls(h).length, cap, 'nothing more went');
    // Why a reload: the refused send's own outbox row moved the chat on, and no client message came in.
    assert.ok(h.inboxStore.revision('LEAD-A') > page.ctx.rev);
    assert.equal(clientMessages(h), clientIn);
  });
});

test('G1: a send WhatsApp turned down, on the page\'s own revision: "Reload the chat, then send again" (not "a new message arrived"); after the reload the next send goes', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const page = await pageOf(h, { cookie: staff });
    const clientIn = clientMessages(h);
    h.evo.reply = () => ({ status: 400, body: { message: 'bad' } });
    const r = await page.send(WITH_PDF, 'link');
    assert.deepEqual([r.state, r.message], ['reload', 'Not sent. WhatsApp did not take it. Reload the chat, then send again.'], JSON.stringify(r));
    assert.equal(page.posts.length, 1);
    assert.ok(h.inboxStore.revision('LEAD-A') > page.ctx.rev, 'the refused send\'s own row moved the chat on');
    assert.equal(clientMessages(h), clientIn, 'no client message arrived');
    h.evo.reply = (n) => ({ status: 201, body: { key: { id: `KEY-${n}` } } });
    page.reload();
    const again = await page.send(WITH_PDF, 'link');
    assert.equal(again.state, 'sent', JSON.stringify(again));
    assert.equal(sentCalls(h).length, 2, 'the turned-down call and the one that went');
    assert.equal(ledgerOf(h).length, 1);
  });
});

test('G2: a sender that throws BEFORE any outbox row: 503 send_failed with keep_id ("Not sent. Send it again."), nothing written, no "chat_gone" line; the SAME id then sends once', async () => {
  let boom = true;
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const sendId = sid();
    const a = await h.send({ cookie: staff, sendId, mode: 'pdf' });
    assert.equal(a.status, 503, JSON.stringify(a.json));
    assert.deepEqual([a.json.error, a.json.message, a.json.keep_id, a.json.send_id], ['send_failed', 'Not sent. Send it again.', true, sendId]);
    assert.equal(h.rowsOf('SELECT * FROM wa_outbox').length, 0);
    assert.equal(ledgerOf(h).length, 0);
    assert.equal(h.evo.calls.length, 0);
    assert.ok(h.logs.some((e) => e.evt === 'dash.picker.send_threw'));
    assert.ok(!h.logs.some((e) => e.evt === 'dash.picker.ledger_skipped'), 'a send that never started is not a skipped ledger row');
    boom = false;
    const b = await h.send({ cookie: staff, sendId, mode: 'pdf' });
    assert.equal(b.status, 200, JSON.stringify(b.json));
    assert.equal(sentCalls(h).length, 1);
    assert.equal(ledgerOf(h).length, 1);
  }, { wrap: (real) => ({ ...real, replyMedia: async (o) => { if (boom) throw new Error('boom'); return real.replyMedia(o); } }) });
});

test('G2: a sender that throws and an outbox lookup that throws too: 202 "not sure it went" (we do not know), no keep_id', async () => {
  let armed = false;
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const real = h.inboxStore.getOutbox;
    h.inboxStore.getOutbox = (id) => { if (armed) throw new Error('db locked'); return real(id); };
    const r = await h.send({ cookie: staff, mode: 'link' });
    armed = false;
    h.inboxStore.getOutbox = real;
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.error, 'send_uncertain');
    assert.equal(r.json.keep_id, undefined);
  }, { wrap: (real) => ({ ...real, reply: async () => { armed = true; throw new Error('boom'); } }) });
});

test('G2: the route itself throws before the sender (a database error after the chat refresh): 503 send_failed with keep_id, nothing went', async () => {
  let armed = false;
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const real = h.db.getLead;
    h.db.getLead = (...a) => { if (armed) { armed = false; throw new Error('db locked'); } return real.apply(h.db, a); };
    const r = await h.send({ cookie: staff, mode: 'link' });
    h.db.getLead = real;
    assert.equal(r.status, 503, JSON.stringify(r.json));
    assert.deepEqual([r.json.error, r.json.message, r.json.keep_id], ['send_failed', 'Not sent. Send it again.', true]);
    assert.equal(h.evo.calls.length, 0);
    assert.equal(h.rowsOf('SELECT * FROM wa_outbox').length, 0);
    assert.ok(h.logs.some((e) => e.evt === 'dash.picker.failed'));
  }, { onRefresh: () => { armed = true; } });
});

test('G2: the log names why no ledger row was written: an answer with no outbox row of this send is "no_row", not "chat_gone"', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.send({ cookie: staff, mode: 'link' });
    assert.equal(r.status, 202, 'an answer the route does not know: not sure');
    assert.equal(ledgerOf(h).length, 0);
    const skipped = h.logs.filter((e) => e.evt === 'dash.picker.ledger_skipped');
    assert.deepEqual(skipped.map((e) => e.code), ['no_row']);
  }, { wrap: (real) => ({ ...real, reply: async (o) => ({ ok: false, error: 'something_new', sendId: o.sendId }) }) });
});

test('G2: on the page\'s own revision a "Not sent" with keep_id is not a reload: the next tap sends the SAME id with the same revision, once', async () => {
  let boom = true;
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const page = await pageOf(h, { cookie: staff });
    const sendId = page.core.newSendId();
    const a = await page.send(WITH_PDF, 'pdf', 'en', sendId);
    assert.deepEqual([a.state, a.keepId, a.message], ['failed', true, 'Not sent. Send it again.'], JSON.stringify(a));
    assert.equal(page.posts.length, 1, 'a definite answer: no automatic retry');
    boom = false;
    const b = await page.send(WITH_PDF, 'pdf', 'en', sendId);
    assert.equal(b.state, 'sent', JSON.stringify(b));
    assert.deepEqual(page.posts.map((p) => p.send_id), [sendId, sendId]);
    assert.equal(page.posts[0].seen_rev, page.posts[1].seen_rev, 'nothing moved the chat');
    assert.equal(sentCalls(h).length, 1);
    assert.equal(ledgerOf(h).length, 1);
  }, { wrap: (real) => ({ ...real, replyMedia: async (o) => { if (boom) throw new Error('boom'); return real.replyMedia(o); } }) });
});

test('G3: the dashboard\'s own refusals before the route (a foreign origin; the per-address limiter, which the thumbnails fill too) are definite for the page: one post, its own text, no "not sure"', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const page = await pageOf(h, { cookie: staff });
    const foreign = await h.send({ cookie: staff, headers: { Origin: 'https://evil.example' } });
    assert.deepEqual([foreign.status, foreign.json], [403, { error: 'forbidden_origin' }]);
    assert.deepEqual(JSON.parse(JSON.stringify(page.core.decide(foreign.status, foreign.json, 1))), { kind: 'stop', message: 'Reload the page and sign in again.' });
    // The clock stands still from the first thumbnail to the send: the limiter hands out a new token every fraction of a
    // second, and on a slow machine (CI, 23 Dec) one came in between and the send went out.
    const at = Date.now();
    const still = mock.method(Date, 'now', () => at);
    const sendId = page.core.newSendId();
    let r;
    try {
      let asked = 0;
      for (;;) {
        const t = await h.get('/dashboard/picker-thumb/BONA-W999', { cookie: staff });
        await t.text();
        asked += 1;
        if (t.status === 429) break;
        assert.ok(asked < 400, 'the per-address limiter never answered');
      }
      r = await page.send(WITH_PDF, 'link', 'en', sendId);
    } finally { still.mock.restore(); }
    assert.deepEqual([r.state, r.keepId, r.message], ['failed', true, 'Too many requests. Wait a minute.'], JSON.stringify(r));
    assert.equal(page.posts.length, 1, 'not asked 3 more times');
    assert.equal(h.evo.calls.length, 0);
    assert.equal(h.rowsOf('SELECT * FROM wa_outbox WHERE send_id = ?', sendId).length, 0, 'the route never saw it: the kept id is still a fresh send');
    // (The dashboard's limiter runs on the real clock, so the later tap with the same id is shown by the page test, not here.)
  });
});

test('G6: a known send id with NO ledger row (its write failed, or the ledger cannot be read) cannot prove which listing went: a repeat is 202 "not sure", never "accepted"; nothing more is sent', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const sendId = sid();
    const a = await h.send({ cookie: staff, sendId, mode: 'link', listing: WITH_PDF });
    assert.equal(a.status, 200);
    h.db.db.exec('DELETE FROM chat_property_files'); // as if the ledger write had failed
    const other = await h.send({ cookie: staff, sendId, mode: 'link', listing: 'BONA-W014', rev: a.json.rev });
    assert.equal(other.status, 202, JSON.stringify(other.json));
    assert.deepEqual([other.json.ok, other.json.error, other.json.duplicate, other.json.listing_id], [false, 'send_uncertain', true, 'BONA-W014']);
    const same = await h.send({ cookie: staff, sendId, mode: 'link', listing: WITH_PDF, rev: a.json.rev });
    assert.equal(same.status, 202, 'the first listing cannot be proven either: not sure, never "accepted" on a guess');
    assert.ok(h.logs.some((e) => e.evt === 'dash.picker.repeat_unproven'));
    h.db.db.exec('ALTER TABLE chat_property_files RENAME TO chat_property_files_gone');
    const unreadable = await h.send({ cookie: staff, sendId, mode: 'link', listing: 'BONA-W014', rev: a.json.rev });
    assert.equal(unreadable.status, 202, JSON.stringify(unreadable.json));
    const pdf = await h.send({ cookie: staff, sendId, mode: 'pdf', listing: WITH_PDF, rev: a.json.rev });
    assert.deepEqual([pdf.status, pdf.json.error], [409, 'send_id_reused'], 'a mode that differs is still told by the outbox row');
    assert.equal(sentCalls(h).length, 1);
  });
});

test('G6: a refused first send has no ledger row by design: its repeat (any listing of that mode) still says what its row says, "Not sent"', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    h.evo.reply = () => ({ status: 400, body: { message: 'bad' } });
    const sendId = sid();
    const a = await h.send({ cookie: staff, sendId, mode: 'link', listing: WITH_PDF });
    assert.deepEqual([a.status, a.json.error], [503, 'send_failed']);
    assert.equal(ledgerOf(h).length, 0);
    const other = await h.send({ cookie: staff, sendId, mode: 'link', listing: 'BONA-W014' });
    assert.deepEqual([other.status, other.json.error, other.json.duplicate], [503, 'send_failed', true], JSON.stringify(other.json));
    assert.equal(sentCalls(h).length, 1);
  });
});

/* ---------------- fact sheets (PR-5 files, design-bona.md §2.7) ---------------- */

const SITE = 'https://bona.azoz.uk';
const NO_PDF_SLUG = inventory.exact(NO_PDF).slug;
const sheetOf = (lang, slug = NO_PDF_SLUG) => `${SITE}/listings/${slug}/factsheet-${lang}.pdf`;
const allSheets = () => ({});

test('fact sheet, switch OFF: the list, a PDF send and a thumbnail fetch nothing at all, from the check or anywhere', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const boss = await h.boss();
    assert.equal((await h.list({ cookie: boss })).status, 404);
    assert.equal((await h.send({ cookie: boss, listing: NO_PDF, mode: 'pdf', lang: 'en' })).status, 404);
    assert.equal((await h.get(`/dashboard/picker-thumb/${NO_PDF}`, { cookie: boss })).status, 404);
    await h.settle();
    assert.deepEqual(h.fsCalls, []);
    assert.equal(h.evo.calls.length, 0);
    assert.equal(h.thumbCalls.length, 0);
  }, { picker: false, factsheets: allSheets });
});

test('fact sheet: createApp makes ONE check through its own fetch; it asks nothing while the switch is OFF and asks the site once it is ON', async () => {
  const calls = [];
  const appFetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET' });
    return new Response(null, { status: 200, headers: { 'content-type': 'application/pdf' } });
  };
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    assert.equal((await h.list({ cookie: staff })).status, 404);
    assert.equal((await h.send({ cookie: staff, listing: NO_PDF, mode: 'pdf', lang: 'en' })).status, 404);
    await h.settle();
    assert.deepEqual(calls, [], 'switch OFF: not one request');
    h.team.setSetting('inbox_picker', '1');
    const r = await h.send({ cookie: staff, listing: NO_PDF, mode: 'pdf', lang: 'en' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(calls, [{ url: sheetOf('en'), method: 'HEAD' }], 'the HEAD went through the app\'s fetch');
    assert.equal(sentCalls(h)[0].body.media, sheetOf('en'));
  }, { picker: false, appCheck: true, appFetch });
});

test('fact sheet: Send PDF of a listing with no brochure confirms the sheet with a HEAD first; Evolution gets it by its address, named BONA-xxx-fact-sheet-<lang>.pdf; one ledger row of source factsheet', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const en = await h.send({ cookie: staff, listing: NO_PDF, mode: 'pdf', lang: 'en' });
    assert.equal(en.status, 200, JSON.stringify(en.json));
    const ar = await h.send({ cookie: staff, listing: NO_PDF, mode: 'pdf', lang: 'ar' });
    assert.equal(ar.status, 200, JSON.stringify(ar.json));
    assert.deepEqual(h.fsCalls, [{ url: sheetOf('en'), method: 'HEAD' }, { url: sheetOf('ar'), method: 'HEAD' }]);
    const calls = sentCalls(h);
    assert.equal(calls.length, 2);
    assert.deepEqual([calls[0].body.mediatype, calls[0].body.mimetype, calls[0].body.media, calls[0].body.fileName],
      ['document', 'application/pdf', sheetOf('en'), `${NO_PDF}-fact-sheet-en.pdf`]);
    assert.deepEqual([calls[1].body.media, calls[1].body.fileName], [sheetOf('ar'), `${NO_PDF}-fact-sheet-ar.pdf`]);
    const led = ledgerOf(h);
    assert.deepEqual(led.map((r) => [r.listing_id, r.mode, r.source, r.status]), [[NO_PDF, 'pdf', 'factsheet', 'accepted'], [NO_PDF, 'pdf', 'factsheet', 'accepted']]);
    const again = await h.send({ cookie: staff, listing: NO_PDF, mode: 'pdf', lang: 'en' });
    assert.equal(again.status, 200);
    assert.equal(h.fsCalls.length, 2, 'a confirmed sheet is kept: no second HEAD');
  }, { factsheets: allSheets });
});

test('fact sheet: a sheet the HEAD does not confirm (404, not a PDF, a failed request) is never sent: 422 no_pdf, nothing out, no ledger row; its link still goes', async () => {
  for (const [name, answer] of [['404', () => null], ['error', () => new Error('ECONNRESET')]]) {
    await withApp(async (h) => {
      seedScene(h);
      const staff = await h.staff();
      const r = await h.send({ cookie: staff, listing: NO_PDF, mode: 'pdf', lang: 'en' });
      assert.equal(r.status, 422, name);
      assert.deepEqual([r.json.error, r.json.message], ['no_pdf', 'This property has no PDF. Send the link instead.'], name);
      assert.equal(h.fsCalls.length, 1, name);
      assert.equal(h.evo.calls.length, 0, name);
      assert.equal(ledgerOf(h).length, 0, name);
      assert.ok(h.logs.some((e) => e.evt === 'dash.picker.factsheet_unconfirmed' && e.listing === NO_PDF && e.lang === 'en'), name);
      const link = await h.send({ cookie: staff, listing: NO_PDF, mode: 'link', lang: 'en' });
      assert.equal(link.status, 200, name);
      assert.match(sentCalls(h)[0].url, /sendText/);
      assert.doesNotMatch(sentCalls(h)[0].body.text, /factsheet/, 'the link text carries the page, not the sheet');
    }, { factsheets: answer });
  }
  // A sheet that is there in one language only goes in that language only.
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    assert.equal((await h.send({ cookie: staff, listing: NO_PDF, mode: 'pdf', lang: 'ar' })).json.error, 'no_pdf');
    assert.equal((await h.send({ cookie: staff, listing: NO_PDF, mode: 'pdf', lang: 'en' })).status, 200);
  }, { factsheets: (u) => (u === sheetOf('en') ? {} : null) });
});

test('fact sheet: a brochure send is unchanged (no HEAD); a held-back brochure is still link-only (no HEAD)', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const b = await h.send({ cookie: staff, listing: WITH_PDF, mode: 'pdf', lang: 'en' });
    assert.equal(b.status, 200, JSON.stringify(b.json));
    assert.deepEqual([sentCalls(h)[0].body.media, sentCalls(h)[0].body.fileName], [WITH_PDF_URL, `${WITH_PDF}-brochure.pdf`]);
    assert.equal(ledgerOf(h)[0].source, 'brochure');
    const held = await h.send({ cookie: staff, listing: HELD, mode: 'pdf', lang: 'en' });
    assert.deepEqual([held.status, held.json.error], [422, 'pdf_held']);
    const link = await h.send({ cookie: staff, listing: HELD, mode: 'link', lang: 'en' });
    assert.equal(link.status, 200);
    await h.settle();
    assert.deepEqual(h.fsCalls, [], 'neither asked for a sheet');
  }, { factsheets: allSheets });
});

/* The catalogue's sheets as the picker sees them: the offered listings, the pdfFor rule (two for each listing without a
   brochure: 44 on 25 Dec 2026, when ten apartments left the site). */
const SHEETS = factsheetUrls(listPickerItems({ inventory }).map((i) => inventory.exact(i.id)), SITE);
const LATE_SLUG = /\/listings\/([a-z0-9-]+)\//.exec(SHEETS.at(-1))[1];
const warmLines = (h) => h.logs.filter((e) => e.evt === 'dash.picker.factsheet_warm');

test('fact sheet, the list: a cold cache answers at once with "No PDF"; ONE background warm then asks every sheet once, never more than 4 at a time, the 8 rows shown first; then the rows say factsheet', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    assert.ok(SHEETS.length > 16 && SHEETS.length % 2 === 0, `${SHEETS.length} sheets`);
    const cold = await h.list({ cookie: staff });
    assert.equal(cold.status, 200);
    const row = (r, id = NO_PDF) => r.json.items.find((i) => i.id === id);
    assert.deepEqual([row(cold).pdf.en, row(cold).pdf.ar, row(cold).pdf_name.ar], [null, null, null], 'cold: No PDF');
    assert.equal(cold.json.warming, SHEETS.length, 'every listing without a brochure, 2 languages, none known yet');
    await h.settle();
    assert.equal(h.fsCalls.length, 4, 'the cap: 4 out, the rest wait');
    assert.deepEqual(warmLines(h), [{ evt: 'dash.picker.factsheet_warm', sheets: SHEETS.length }]);
    await h.drain();
    assert.equal(h.fsMax(), 4, 'never more than 4 HEADs out at once');
    const order = h.fsCalls.map((c) => c.url);
    assert.equal(order.length, SHEETS.length);
    assert.deepEqual([...order].sort(), [...SHEETS].sort(), 'every sheet asked once');
    assert.ok(h.fsCalls.every((c) => c.method === 'HEAD'));
    assert.equal(LIST_FACTSHEET_HEADS, 8);
    assert.deepEqual(order.slice(0, 8), SHEETS.filter((u) => u.endsWith('-ar.pdf')).slice(0, 8), 'the rows shown first: the first 8, in the client\'s language (Arabic)');
    assert.equal(order[8], sheetOf('en'), 'then the background warm in its own order: the 9th Arabic row was not moved ahead');
    const warm = await h.list({ cookie: staff });
    assert.equal(warm.json.warming, 0);
    assert.deepEqual([row(warm).pdf.ar, row(warm).pdf_name.ar, row(warm).pdf_url.ar], ['factsheet', `${NO_PDF}-fact-sheet-ar.pdf`, sheetOf('ar')]);
    assert.deepEqual([row(warm).pdf.en, row(warm).pdf_name.en, row(warm).pdf_url.en], ['factsheet', `${NO_PDF}-fact-sheet-en.pdf`, sheetOf('en')]);
    assert.equal(warm.json.items.filter((i) => i.pdf.en === 'factsheet' && i.pdf.ar === 'factsheet').length, SHEETS.length / 2);
    assert.equal(row(warm, WITH_PDF).pdf.en, 'brochure', 'a brochure row is unchanged');
    assert.deepEqual([row(warm, HELD).pdf.en, row(warm, HELD).held], [null, true], 'a held row is unchanged');
    await h.list({ cookie: staff });
    await h.settle();
    assert.equal(h.fsCalls.length, SHEETS.length, 'all known: no HEAD');
    assert.equal(warmLines(h).length, 1, 'a list within 10 min starts no other warm');
  }, { factsheets: () => 'hold' });
});

test('fact sheet, the list: a search\'s rows go ahead of the background warm that waits; a sheet already out is not asked again; thumbnails ask nothing', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    await h.list({ cookie: staff, lead: 'LEAD-E', q: WITH_PDF }); // a brochure row: only the background warm asks
    await h.settle();
    assert.equal(h.fsCalls.length, 4);
    assert.equal(warmLines(h).length, 1);
    const late = await h.list({ cookie: staff, lead: 'LEAD-E', q: LATE_SLUG });
    assert.ok(late.json.items.length >= 1);
    await h.settle();
    assert.equal(h.fsCalls.length, 4, 'still 4 out: the search waits for a slot like everyone');
    h.fsRelease();
    await h.settle();
    const lateSheets = [SHEETS.at(-2), SHEETS.at(-1)];
    assert.match(lateSheets[0], /-en\.pdf$/);
    assert.deepEqual(h.fsCalls.slice(4, 6).map((c) => c.url), lateSheets, 'the searched row next, English first (the client\'s), before the older background asks');
    assert.equal(h.fsCalls.length, 8);
    await h.list({ cookie: staff, lead: 'LEAD-E', q: LATE_SLUG });
    for (const id of [NO_PDF, WITH_PDF, 'BONA-014']) assert.equal((await h.get(`/dashboard/picker-thumb/${id}`, { cookie: staff })).status, 200);
    await h.settle();
    assert.equal(h.fsCalls.length, 8, 'out already: not asked again; a thumbnail asks for no sheet');
    await h.drain();
    assert.deepEqual([h.fsCalls.length, new Set(h.fsCalls.map((c) => c.url)).size, h.fsMax()], [SHEETS.length, SHEETS.length, 4]);
  }, { factsheets: () => 'hold' });
});

test('fact sheet, the list: a send waiting for its sheet goes ahead of the background warm', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    await h.list({ cookie: staff, q: WITH_PDF });
    await h.settle();
    assert.equal(h.fsCalls.length, 4);
    const lateId = inventory.all().find((l) => l.slug === LATE_SLUG).id;
    const sending = h.send({ cookie: staff, listing: lateId, mode: 'pdf', lang: 'ar' });
    for (let i = 0; i < 200 && !h.fsAsked.length; i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(h.fsAsked, [SHEETS.at(-1)], 'the send waits on its sheet');
    assert.equal(h.fsCalls.length, 4, 'behind the 4 out');
    h.fsReleaseOne();
    await h.settle();
    assert.equal(h.fsCalls[4].url, SHEETS.at(-1), 'the send\'s sheet starts in the first free slot');
    await h.drain();
    const r = await sending;
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(sentCalls(h)[0].body.media, SHEETS.at(-1));
    assert.equal(h.fsMax(), 4);
  }, { factsheets: () => 'hold' });
});

test('fact sheet, the list: a sheet that is not there stays "No PDF"; the background warm runs again only after 10 minutes or when the inventory changes', async () => {
  const extra = { on: false, listing: { ...inventory.exact(NO_PDF), id: 'BONA-998', slug: 'test-new-villa' } };
  const inv = new Proxy(inventory, {
    get(t, k) {
      if (k === 'all') return () => (extra.on ? [...t.all(), extra.listing] : t.all());
      const v = Reflect.get(t, k);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const q = WITH_PDF; // a brochure row: only the background warm asks
    await h.list({ cookie: staff, q });
    await h.settle();
    assert.equal(h.fsCalls.length, SHEETS.length);
    const all = await h.list({ cookie: staff });
    assert.equal(all.json.warming, 0);
    assert.ok(all.json.items.filter((i) => i.pdf.en || i.pdf.ar).every((i) => i.pdf.en === 'brochure'), 'no fact sheet offered');
    await h.list({ cookie: staff, q });
    await h.settle();
    assert.deepEqual([h.fsCalls.length, warmLines(h).length], [SHEETS.length, 1], 'a "no" is kept, and no second warm within 10 min');
    extra.on = true;
    await h.list({ cookie: staff, q });
    await h.settle();
    assert.equal(warmLines(h).length, 2, 'the inventory changed: a new warm');
    assert.deepEqual(h.fsCalls.slice(SHEETS.length).map((c) => c.url), [sheetOf('en', 'test-new-villa'), sheetOf('ar', 'test-new-villa')], 'only the new sheets: the others are known');
    await h.list({ cookie: staff, q });
    await h.settle();
    assert.deepEqual([h.fsCalls.length, warmLines(h).length], [SHEETS.length + 2, 2]);
    h.clockTick(10 * 60_000 + 1);
    const again = await h.list({ cookie: staff, q });
    await h.settle();
    assert.equal(warmLines(h).length, 3, 'after 10 min: warmed again');
    assert.equal(h.fsCalls.length, 2 * (SHEETS.length + 2), 'every "no" asked again');
    assert.equal(again.json.warming, 0, 'the brochure row shown has no sheet to warm');
  }, { inv });
});

test('fact sheet: createApp\'s check reads the picker\'s switch: turned OFF, the background warm that still waits is dropped', async () => {
  const held = [];
  const asked = [];
  const appFetch = (url) => { asked.push(String(url)); return new Promise((r) => { held.push(() => r(new Response(null, { status: 200, headers: { 'content-type': 'application/pdf' } }))); }); };
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    assert.equal((await h.list({ cookie: staff })).status, 200);
    await h.settle();
    assert.equal(asked.length, 4);
    h.team.setSetting('inbox_picker', '0');
    while (held.length) { held.shift()(); await h.settle(); }
    assert.equal(asked.length, 4, 'switch OFF: only what was out already');
  }, { appCheck: true, appFetch });
});

test('fact sheet: the Claude app\'s property.send uses the same check of the process: one HEAD for both', async () => {
  const key = 'k'.repeat(48);
  const heads = [];
  const appFetch = async (url, init = {}) => {
    heads.push([init.method, String(url)]);
    return new Response(null, { status: 200, headers: { 'content-type': 'application/pdf' } });
  };
  await withApp(async (h) => {
    seedScene(h);
    for (const k of ['mcp_writes', 'mcp_sends']) h.team.setSetting(k, '1');
    const act = async (args) => {
      const res = await h.go('/v1/mcp/action', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify({ action: 'property.send', args, actor: 'owner', request_id: randomUUID() }) });
      return { status: res.status, json: await res.json() };
    };
    const r = await act({ lead_id: 'LEAD-A', property_id: NO_PDF, lang: 'en' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(heads, [['HEAD', sheetOf('en')]]);
    const staff = await h.staff();
    assert.equal((await h.send({ cookie: staff, lead: 'LEAD-E', listing: NO_PDF, mode: 'pdf', lang: 'en' })).status, 200);
    assert.equal(heads.length, 1, 'the picker already knows it');
    assert.deepEqual(sentCalls(h).map((c) => c.body.media), [sheetOf('en'), sheetOf('en')]);
  }, { appCheck: true, appFetch, cfg: { mcpActionKeySha256: createHash('sha256').update(key).digest('hex') } });
});
