/**
 * Photos, files and voice notes in a team-inbox chat (2026-12-21 design-bona.md, PR-2), through the real HTTP server over a fake
 * Evolution that counts every request: the upload route (`/attach`), the signed-in file route (`/file/:id`), the thread's media
 * bubbles. Fixtures are made here from bytes; no real number, name or client text.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../index.mjs';
import { openDb } from '../lib/db.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import { DEFAULT_ORIGINS } from '../lib/cors.mjs';
import { createTeam } from '../lib/team.mjs';
import { createInboxStore } from '../lib/inbox/store.mjs';
import { createSender } from '../lib/wa-send.mjs';
import { MAX_FILE_BYTES } from '../lib/chat-files.mjs';
import { ATTACH_PER_MINUTE } from '../lib/dashboard/inbox-attach-routes.mjs';
import { stopClock } from './helpers/stop-clock.mjs';

const NOW = 1_790_500_000_000;
const ENV = { EVOLUTION_API_URL: 'http://evo.test/', EVOLUTION_API_KEY: 'k', BONA_WA_INSTANCE: 'abdulaziz-personal' };
const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: 'https://bona.azoz.uk' });
const OWNER_PHONE = '966593296933';
const STAFF_PHONE = '966500000001';
const CLIENT = '966500000077';

// ---- bytes made here
const pad = (head, n = 64) => Buffer.concat([Buffer.from(head), Buffer.alloc(n)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(2000, 0x20)]);
const JPG = pad([0xff, 0xd8, 0xff, 0xe0], 300);
const PNG = pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 300);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(300)]);
const OGG_OPUS = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24), Buffer.from('OpusHead'), Buffer.alloc(60)]);
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(200, 1)]);
const TXT = Buffer.from('plain words of a note\n');
function wav() {
  const n = 8000;
  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i += 1) pcm.writeInt16LE(Math.round(3000 * Math.sin((2 * Math.PI * 440 * i) / 8000)), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(8000, 24); h.writeUInt32LE(16000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
let realFfmpeg = false;
try { realFfmpeg = /libopus/.test(execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 10_000 })); } catch { realFfmpeg = false; }

let sidCounter = 0;
const sid = () => `send${String(++sidCounter).padStart(8, '0')}abcdefghij`;

/**
 * `wrap(realSender)` may return a stand-in sender (to force an answer of `replyMedia`); `env` is the config env;
 * `switches` the settings turned on (inbox_attach is on unless a test says otherwise).
 */
async function withApp(fn, { wrap = null, env = ENV, attach = true, pendingMs = 0 } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.homedir(), '.bona-attach-test-'));
  const db = openDb(':memory:');
  let clock = NOW;
  const now = () => clock;
  const logs = [];
  const log = (e) => logs.push(e);
  const team = createTeam(db, { now });
  team.setSetting('inbox_replies', '1');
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
  const real = createSender({ env, team, inbox: inboxStore, db, fetchImpl, now, log, siteUrl: 'https://bona.azoz.uk' });
  const sender = wrap ? wrap(real) : real;
  const backfill = { configured: true, phoneJidOf: (l) => (l?.phone_e164 ? `${l.phone_e164}@s.whatsapp.net` : null), async history() { return { stored: 0, scanned: 0, truncated: false }; }, async refresh() { return { stored: 0, scanned: 0, truncated: false }; } };
  const codes = [];
  const app = createApp({
    config: {
      port: 0, host: '127.0.0.1', siteUrl: 'https://bona.azoz.uk', publicApi: 'https://bona-api.azoz.uk',
      dataDir, inventoryFile: WORKTREE_LISTINGS, origins: DEFAULT_ORIGINS, toolToken: 'a'.repeat(32),
      retellApiKey: 'test', retellMock: true, chatAgentId: 'agent_chat', voiceAgentId: 'agent_voice',
      maxBodyBytes: 16 * 1024, chatRatePerMin: 30, tokenRatePerMin: 6, env, ids: {}, version: '1.0.0',
      toolRatePerMin: 600, toolAuthFailRatePerMin: 10, allowQueryToken: false, trustedProxies: [],
      maxChatsPerDay: 300, maxCallsPerDay: 60, maxTurnsPerSession: 40, dashCookieDays: 30,
      ...(pendingMs ? { attachPendingMs: pendingMs } : {}),
    },
    inventory, db, team, inboxStore, sender, backfill, now, log,
    probeRetell: async () => 'ok',
    sendWhatsApp: async () => ({ ok: true }),
    sendCode: async ({ text }) => { codes.push(text); return { ok: true }; },
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;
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

  /** One upload, as inbox-tools.js sends it. */
  async function up(h, { lead = 'LEAD-A', cookie, bytes = PDF, name = 'offer.pdf', caption = '', sendId = sid(), rev, kind, duration, headers = {}, type = 'application/octet-stream' } = {}) {
    const r = rev ?? inboxStore.revision(lead);
    const res = await go(`/v1/admin/inbox/${lead}/attach`, {
      method: 'POST',
      headers: {
        'Content-Type': type, 'X-Bona-Dash': '1', 'X-Bona-Send-Id': sendId, 'X-Bona-Seen-Rev': String(r),
        'X-Bona-File-Name': encodeURIComponent(name), ...(caption ? { 'X-Bona-Caption': encodeURIComponent(caption) } : {}),
        ...(kind ? { 'X-Bona-Kind': kind } : {}), ...(duration ? { 'X-Bona-Duration': String(duration) } : {}),
        ...(cookie ? { Cookie: cookie } : {}), ...headers,
      },
      body: bytes,
    });
    let json = null;
    try { json = await res.clone().json(); } catch { json = null; }
    return { res, json, sendId, status: res.status };
  }
  try {
    await fn({
      app, db, team, inboxStore, evo, logs, staffUser, go, up, rowsOf, port, dataDir, tick: (ms) => { clock += ms; },
      staff: () => login('0500000001'), boss: () => login('0593296933'), base,
      get: (p, { cookie } = {}) => go(p, { headers: cookie ? { Cookie: cookie } : {} }),
    });
  } finally {
    await app.dashboard.auth.flush();
    await new Promise((resolve) => app.server.close(resolve));
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

function seedChat(h, { id, name, phone = CLIENT, jid = phone ? `${phone}@s.whatsapp.net` : null, lid = null, state = 'in', messages = [] }) {
  h.db.insertLead({
    lead_id: id, created: NOW - 3_600_000, updated: NOW - 3_600_000, phone_e164: phone, wa_jid: jid, wa_lid: lid, name,
    channel: 'whatsapp', source: 'meta', medium: 'paid', match_method: state === 'in' ? 'ad_meta' : 'keyword',
    stage: 'new', stage_ts: NOW - 3_600_000, first_inbound_ts: NOW - 3_600_000,
    inbox_state: state, inbox_since: state === 'in' ? NOW - 3_600_000 : null,
  });
  for (const m of messages) h.inboxStore.upsertMessage({ lead_id: id, jid: jid ?? lid, direction: 'in', sender_kind: 'client', ...m });
  return id;
}
function seedScene(h) {
  seedChat(h, { id: 'LEAD-A', name: 'Alya Client', messages: [{ key_id: 'A-1', text: 'Is BONA-012 still free?', ts: NOW + 60_000 }] });
  seedChat(h, { id: 'LEAD-B', name: 'Bader Client', phone: '966500000090', messages: [{ key_id: 'B-1', text: 'hello', ts: NOW + 61_000 }] });
  seedChat(h, { id: 'LEAD-L', name: 'Layla Lid', phone: null, lid: '123456789012345@lid', messages: [{ key_id: 'L-1', text: 'hi from a lid chat', ts: NOW + 50_000 }] });
  seedChat(h, { id: 'LEAD-O', name: 'Omar Out', phone: '966500000079', state: 'out' });
  seedChat(h, { id: 'LEAD-T', name: 'Tariq Team', phone: STAFF_PHONE, messages: [{ key_id: 'T-1', text: 'team words', ts: NOW + 30_000 }] });
}
const filesOf = (h, lead) => h.rowsOf('SELECT * FROM chat_files WHERE lead_id = ?', lead);
const mediaCalls = (h) => h.evo.calls.filter((c) => /sendMedia|sendWhatsAppAudio/.test(c.url));
const raw = (h, p, { cookie, claimed, head = '', body = Buffer.alloc(0), extra = [] }) => new Promise((resolve, reject) => {
  const socket = net.connect(h.port, '127.0.0.1');
  const got = [];
  socket.setTimeout(4000, () => { socket.destroy(); reject(new Error('the server kept the connection open')); });
  socket.on('data', (c) => got.push(c));
  socket.on('error', reject);
  socket.on('end', () => {
    socket.end();
    const all = Buffer.concat(got).toString('utf8');
    const cut = all.indexOf('\r\n\r\n');
    const [statusLine, ...lines] = all.slice(0, cut).split('\r\n');
    const headers = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf(':')).trim().toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]));
    resolve({ status: Number(statusLine.split(' ')[1]), headers, text: all.slice(cut + 4) });
  });
  socket.write([`POST ${p} HTTP/1.1`, 'Host: 127.0.0.1', 'Connection: keep-alive', 'X-Bona-Dash: 1', `X-Bona-Send-Id: ${sid()}`,
    `X-Bona-Seen-Rev: ${h.inboxStore.revision('LEAD-A')}`, 'X-Bona-File-Name: big.pdf', 'Content-Type: application/octet-stream',
    ...(claimed === undefined ? [] : [`Content-Length: ${claimed}`]), ...extra, `Cookie: ${cookie}`, '', ''].join('\r\n'));
  socket.write(body);
  void head;
});

/* ---------------- the switch ---------------- */

test('switch OFF: the upload and the file routes answer the 404 they always did; the page has no tools', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const boss = await h.boss();
    const a = await h.up(h, { cookie: boss });
    assert.equal(a.status, 404);
    assert.deepEqual(a.json, { error: 'not_found' });
    assert.equal((await h.get('/dashboard/inbox/LEAD-A/file/cf-0123456789abcdef01234567', { cookie: boss })).status, 404);
    assert.equal(h.evo.calls.length, 0);
    assert.equal(filesOf(h, 'LEAD-A').length, 0);
    assert.doesNotMatch(await (await h.get('/dashboard/inbox/LEAD-A', { cookie: boss })).text(), /data-bona-tools/);
  }, { attach: false });
});

/* ---------------- who may send, and what may be sent ---------------- */

test('signed out, a foreign origin and a missing marker are refused before any byte is used', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const boss = await h.boss();
    const out = await h.up(h, {});
    assert.equal(out.status, 401);
    const foreign = await h.up(h, { cookie: boss, headers: { Origin: 'https://evil.example' } });
    assert.equal(foreign.status, 403);
    const noMarker = await h.up(h, { cookie: boss, headers: { 'X-Bona-Dash': '0' } });
    assert.equal(noMarker.status, 403);
    assert.equal(noMarker.json.error, 'forbidden');
    assert.equal(h.evo.calls.length, 0);
    assert.equal(filesOf(h, 'LEAD-A').length, 0);
  });
});

test('a document goes out as a named document with its caption; the row, the file and the thread bubble follow', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.up(h, { cookie: staff, bytes: PDF, name: 'Price list.pdf', caption: 'As you asked' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.ok, true);
    assert.equal(r.json.status, 'accepted');
    assert.equal(r.json.rev, h.inboxStore.revision('LEAD-A'));
    assert.equal(r.json.file.kind, 'document');
    assert.equal(r.res.headers.get('cache-control'), 'no-store');
    const calls = mediaCalls(h);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/message\/sendMedia\//);
    assert.equal(calls[0].body.mediatype, 'document');
    assert.equal(calls[0].body.mimetype, 'application/pdf');
    assert.equal(calls[0].body.fileName, 'Price list.pdf');
    assert.equal(calls[0].body.caption, 'As you asked');
    assert.equal(Buffer.from(calls[0].body.media, 'base64').equals(PDF), true, 'the bytes that were uploaded');
    const files = filesOf(h, 'LEAD-A');
    assert.equal(files.length, 1);
    assert.equal(files[0].user_id, h.staffUser.user_id);
    const outbox = h.rowsOf('SELECT * FROM wa_outbox WHERE send_id = ?', r.sendId)[0];
    assert.equal(outbox.attach_id, files[0].file_id);
    assert.equal(outbox.media_kind, null, 'the AI\'s PDF caps never see a staff file');
    assert.equal(outbox.status, 'accepted');
    const page = await (await h.get('/dashboard/inbox/LEAD-A', { cookie: staff })).text();
    assert.match(page, new RegExp(`href="/dashboard/inbox/LEAD-A/file/${files[0].file_id}" download="Price list.pdf"`));
    assert.match(page, /As you asked/);
  });
});

test('the type is decided by the bytes: a png named .pdf with a html type goes as a png photo', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.up(h, { cookie: staff, bytes: PNG, name: 'harmless.pdf', type: 'text/html' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const c = mediaCalls(h)[0].body;
    assert.equal(c.mediatype, 'image');
    assert.equal(c.mimetype, 'image/png');
    assert.equal(c.fileName, 'harmless.png');
    assert.equal(filesOf(h, 'LEAD-A')[0].mime, 'image/png');
    const page = await (await h.get('/dashboard/inbox/LEAD-A', { cookie: staff })).text();
    assert.match(page, /<img src="\/dashboard\/inbox\/LEAD-A\/file\/cf-[0-9a-f]{24}" alt="harmless\.png" loading="lazy">/);
  });
});

test('video and a plain text file: video bubble with a player, text as a document', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const v = await h.up(h, { cookie: staff, bytes: MP4, name: 'tour.mp4' });
    assert.equal(v.status, 200, JSON.stringify(v.json));
    assert.equal(mediaCalls(h)[0].body.mediatype, 'video');
    const t = await h.up(h, { cookie: staff, bytes: TXT, name: 'note.txt' });
    assert.equal(t.status, 200, JSON.stringify(t.json));
    assert.equal(mediaCalls(h)[1].body.mediatype, 'document');
    const page = await (await h.get('/dashboard/inbox/LEAD-A', { cookie: staff })).text();
    assert.match(page, /<video class="mf" controls preload="metadata" playsinline src="\/dashboard\/inbox\/LEAD-A\/file\/cf-/);
    assert.match(page, /class="mf doc"[^>]*download="note\.txt"/);
  });
});

test('refused: svg, html, a script, an exe, an empty file; nothing is stored or sent', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const cases = [
      [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'a.svg'],
      [Buffer.from('<html><script>alert(1)</script></html>'), 'a.html'],
      [Buffer.from('#!/bin/sh\necho hi\n'), 'a.sh'],
      [pad('MZ'), 'a.exe'],
      [Buffer.from('<html></html>'), 'a.txt'],
    ];
    for (const [bytes, name] of cases) {
      const r = await h.up(h, { cookie: staff, bytes, name });
      assert.equal(r.status, 415, name);
      assert.equal(r.json.error, 'file_type');
      assert.equal(r.json.message, 'This file type cannot be sent.');
    }
    const empty = await h.up(h, { cookie: staff, bytes: Buffer.alloc(0), name: 'x.pdf' });
    assert.equal(empty.status, 400);
    assert.equal(empty.json.error, 'empty_file');
    assert.equal(filesOf(h, 'LEAD-A').length, 0);
    assert.equal(h.evo.calls.length, 0);
    assert.equal(h.rowsOf('SELECT * FROM wa_outbox').length, 0);
  });
});

test('too big is refused from the header, before any body byte is read; no length is refused too', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const big = await raw(h, '/v1/admin/inbox/LEAD-A/attach', { cookie: staff, claimed: MAX_FILE_BYTES + 1, body: Buffer.alloc(10) });
    assert.equal(big.status, 413);
    assert.match(big.text, /file_too_big/);
    assert.match(big.text, /File too large \(max 25 MB\)/);
    assert.equal(big.headers.connection, 'close');
    assert.equal(h.evo.calls.length, 0);
    // A chunked upload says no length: refused before reading as well.
    const chunked = await raw(h, '/v1/admin/inbox/LEAD-A/attach', { cookie: staff, extra: ['Transfer-Encoding: chunked'], body: Buffer.from('0\r\n\r\n') });
    assert.equal(chunked.status, 411);
    assert.equal(filesOf(h, 'LEAD-A').length, 0);
    assert.equal(h.evo.calls.length, 0);
  });
});

test('an excluded (colleague) number, a "Not a client" chat and an unknown chat answer 404 like the text reply; a lid-only chat is 409', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    for (const lead of ['LEAD-T', 'LEAD-O', 'LEAD-NOPE']) {
      const r = await h.up(h, { cookie: staff, lead, rev: 0 });
      assert.equal(r.status, 404, lead);
      assert.equal(r.json.error, 'not_found');
    }
    const lid = await h.up(h, { cookie: staff, lead: 'LEAD-L' });
    assert.equal(lid.status, 409);
    assert.equal(lid.json.error, 'lid_only');
    assert.equal(h.evo.calls.length, 0);
    assert.equal(filesOf(h, 'LEAD-L').length, 0, 'a refused file is not kept');
  });
});

test('replies off and sending off are refused before the body is used', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    h.team.setSetting('inbox_replies', '0');
    assert.equal((await h.up(h, { cookie: staff })).json.error, 'replies_off');
    h.team.setSetting('inbox_replies', '1');
    h.team.setSetting('sending_enabled', '0');
    const r = await h.up(h, { cookie: staff });
    assert.equal(r.status, 503);
    assert.equal(r.json.error, 'sending_disabled');
    assert.equal(h.evo.calls.length, 0);
    assert.equal(filesOf(h, 'LEAD-A').length, 0);
  });
});

test('bad headers: send id, revision, caption length', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    assert.equal((await h.up(h, { cookie: staff, sendId: 'short' })).json.error, 'bad_send_id');
    assert.equal((await h.up(h, { cookie: staff, headers: { 'X-Bona-Seen-Rev': 'abc' } })).json.error, 'bad_seen_rev');
    const long = await h.up(h, { cookie: staff, caption: 'x'.repeat(501) });
    assert.equal(long.status, 400);
    assert.equal(long.json.error, 'bad_text');
    assert.equal(filesOf(h, 'LEAD-A').length, 0);
  });
});

test('a stale page (the chat moved on) is 409 stale and keeps no file', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.up(h, { cookie: staff, rev: 99999 });
    assert.equal(r.status, 409);
    assert.equal(r.json.error, 'stale');
    assert.equal(filesOf(h, 'LEAD-A').length, 0);
    assert.equal(h.evo.calls.length, 0);
  });
});

/* ---------------- exactly once ---------------- */

test('a double tap (two requests with one send id at the same time) sends once and both get the one answer', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const sendId = sid();
    const rev = h.inboxStore.revision('LEAD-A');
    const held = h.evo.hold();
    const first = h.up(h, { cookie: staff, sendId, rev });
    await held.reached;
    const second = h.up(h, { cookie: staff, sendId, rev });
    await new Promise((r) => setTimeout(r, 30));
    held.release();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(b.json.duplicate, true);
    assert.equal(mediaCalls(h).length, 1, 'one message to WhatsApp');
    assert.equal(filesOf(h, 'LEAD-A').length, 1, 'one stored file');
    assert.equal(h.rowsOf('SELECT * FROM wa_outbox WHERE send_id = ?', sendId).length, 1);
  });
});

test('a message that arrives while file 1 is on its way is not in the number of its answer, nor in the answer to a repeat: file 2 is stale', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const sendId = sid();
    const rev = h.inboxStore.revision('LEAD-A');
    h.evo.reply = (n) => {
      if (n === 1) h.inboxStore.upsertMessage({ key_id: 'IN-STOP', lead_id: 'LEAD-A', jid: 'x@s.whatsapp.net', direction: 'in', sender_kind: 'client', text: 'stop', ts: NOW });
      return { status: 201, body: { key: { id: `KEY-${n}` } } };
    };
    const a = await h.up(h, { cookie: staff, sendId, rev });
    assert.deepEqual([a.status, a.json.rev, h.inboxStore.revision('LEAD-A')], [200, rev + 3, rev + 4]);
    const again = await h.up(h, { cookie: staff, sendId, rev });
    assert.deepEqual([again.json.duplicate, again.json.rev], [true, rev + 3]);
    const b = await h.up(h, { cookie: staff, rev: a.json.rev });
    assert.deepEqual([b.status, b.json.error, mediaCalls(h).length], [409, 'stale', 1]);
  });
});

test('a retry with the same send id after the answer is lost is answered from the first send: the row says accepted, no second message', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const sendId = sid();
    const rev = h.inboxStore.revision('LEAD-A');
    const a = await h.up(h, { cookie: staff, sendId, rev });
    assert.equal(a.status, 200);
    const again = await h.up(h, { cookie: staff, sendId, rev });
    assert.equal(again.status, 200);
    assert.equal(again.json.duplicate, true);
    assert.equal(again.json.file.id, a.json.file.id);
    assert.equal(mediaCalls(h).length, 1);
    assert.equal(filesOf(h, 'LEAD-A').length, 1);
  });
});

test('a timeout at WhatsApp is 202 "not sure it went"; a retry with the same id never sends again and keeps the file', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    h.evo.reply = () => 'timeout';
    const sendId = sid();
    const rev = h.inboxStore.revision('LEAD-A');
    const a = await h.up(h, { cookie: staff, sendId, rev });
    assert.equal(a.status, 202);
    assert.equal(a.json.error, 'send_uncertain');
    assert.match(a.json.message, /Check WhatsApp/);
    h.evo.reply = (n) => ({ status: 201, body: { key: { id: `KEY-${n}` } } });
    const b = await h.up(h, { cookie: staff, sendId, rev: h.inboxStore.revision('LEAD-A') });
    assert.equal(b.status, 202);
    assert.equal(mediaCalls(h).length, 1, 'never resent by itself');
    assert.equal(filesOf(h, 'LEAD-A').length, 1, 'the file stays: the message may have gone');
  });
});

test('a retry after "busy" reuses the same send id and the stored file: one message in the end, one file, no second read of the body', async () => {
  let busyOnce = true;
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const sendId = sid();
    const rev = h.inboxStore.revision('LEAD-A');
    const a = await h.up(h, { cookie: staff, sendId, rev });
    assert.equal(a.status, 429);
    assert.equal(a.json.error, 'busy');
    assert.equal(a.json.message, 'Another file is being sent. Wait a moment.');
    assert.equal(a.res.headers.get('retry-after'), '3');
    assert.equal(filesOf(h, 'LEAD-A').length, 1, 'kept for the retry');
    assert.equal(h.evo.calls.length, 0);
    // The retry carries NO body (it may not be read): the stored file is sent.
    const b = await h.up(h, { cookie: staff, sendId, rev, bytes: Buffer.from('x'), name: 'other.pdf' });
    assert.equal(b.status, 200, JSON.stringify(b.json));
    assert.equal(mediaCalls(h).length, 1);
    assert.equal(Buffer.from(mediaCalls(h)[0].body.media, 'base64').equals(PDF), true, 'the first upload went, not the retry body');
    assert.equal(filesOf(h, 'LEAD-A').length, 1);
    const c = await h.up(h, { cookie: staff, sendId, rev });
    assert.equal(c.json.duplicate, true);
    assert.equal(mediaCalls(h).length, 1);
  }, { wrap: (real) => ({ ...real, replyMedia: async (a) => { if (busyOnce) { busyOnce = false; return { ok: false, error: 'busy' }; } return real.replyMedia(a); } }) });
});

test('a file kept for a retry that never comes is removed after its time', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const a = await h.up(h, { cookie: staff, rev: h.inboxStore.revision('LEAD-A') });
    assert.equal(a.json.error, 'busy');
    assert.equal(filesOf(h, 'LEAD-A').length, 1);
    await new Promise((r) => setTimeout(r, 120));
    const b = await h.up(h, { cookie: staff, lead: 'LEAD-B', rev: h.inboxStore.revision('LEAD-B') });
    assert.equal(b.json.error, 'busy');
    assert.equal(filesOf(h, 'LEAD-A').length, 0, 'the old one is gone');
    assert.equal(filesOf(h, 'LEAD-B').length, 1, 'the new one waits for its retry');
  }, { pendingMs: 60, wrap: (real) => ({ ...real, replyMedia: async () => ({ ok: false, error: 'busy' }) }) });
});

test('another member cannot use someone else\'s send id', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const boss = await h.boss();
    const sendId = sid();
    const a = await h.up(h, { cookie: staff, sendId });
    assert.equal(a.status, 200);
    const b = await h.up(h, { cookie: boss, sendId, rev: h.inboxStore.revision('LEAD-A') });
    assert.equal(b.status, 400);
    assert.equal(b.json.error, 'bad_send_id');
    assert.equal(mediaCalls(h).length, 1);
  });
});

test('another member\'s send id with a sender that throws is 400 bad_send_id and shows no file data (F2)', async () => {
  let thrower = false;
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const boss = await h.boss();
    const sendId = sid();
    const a = await h.up(h, { cookie: staff, sendId, name: 'secret-offer.pdf' });
    assert.equal(a.status, 200);
    thrower = true;
    const b = await h.up(h, { cookie: boss, sendId, rev: h.inboxStore.revision('LEAD-A') });
    assert.equal(b.status, 400);
    assert.equal(b.json.error, 'bad_send_id');
    assert.equal(b.json.file, undefined);
    const text = JSON.stringify(b.json);
    assert.ok(!/secret-offer|"size"|"kind"|file_id|"id"/.test(text), text);
    // the owner of the id still gets the answer of the first send
    const c = await h.up(h, { cookie: staff, sendId });
    assert.equal(c.status, 202, 'the owner, with the lookup failing, is told "not sure"');
  }, { wrap: (real) => ({ ...real, replyMedia: (a) => { if (thrower) throw new Error('boom'); return real.replyMedia(a); } }) });
});

test('R2: a KNOWN send id whose row is gone by the time the sender throws stays 202 "not sure" (never a false "Not sent")', async () => {
  let thrower = false;
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const sendId = sid();
    assert.equal((await h.up(h, { cookie: staff, sendId })).status, 200);
    thrower = true;
    const real = h.inboxStore.getOutbox;
    let calls = 0;
    h.inboxStore.getOutbox = (id) => { calls += 1; return calls === 1 ? real(id) : null; }; // known at first, gone after the wait
    const r = await h.up(h, { cookie: staff, sendId });
    h.inboxStore.getOutbox = real;
    assert.equal(r.status, 202);
    assert.equal(r.json.error, 'send_uncertain');
    assert.notEqual(r.json.keep_id, true);
  }, { wrap: (real) => ({ ...real, replyMedia: (a) => { if (thrower) throw new Error('boom'); return real.replyMedia(a); } }) });
});

/* ---------------- what replyMedia says, and what happens to the file ---------------- */

test('every answer of the sender maps to a clear code; a file that was never sent is deleted, one that may have gone is kept', async () => {
  const table = [
    [{ ok: false, error: 'busy' }, 429, 'busy', true],
    [{ ok: false, error: 'in_progress' }, 429, 'in_progress', true],
    [{ ok: false, error: 'a_code_from_a_newer_sender' }, 202, 'send_uncertain', 'uncertain'],
    [{ ok: false, error: 'x', status: 'failed' }, 503, 'send_failed', false],
    [{ ok: false, error: 'rate_limited', limit: 'minute' }, 429, 'whatsapp_limit', false],
    [{ ok: false, error: 'rate_limited', limit: 'day' }, 429, 'whatsapp_limit', false],
    [{ ok: false, error: 'stale' }, 409, 'stale', false],
    [{ ok: false, error: 'lid_only' }, 409, 'lid_only', false],
    [{ ok: false, error: 'excluded' }, 404, 'not_found', false],
    [{ ok: false, error: 'not_in_inbox' }, 404, 'not_found', false],
    [{ ok: false, error: 'replies_off' }, 503, 'replies_off', false],
    [{ ok: false, error: 'sending_disabled' }, 503, 'sending_disabled', false],
    [{ ok: false, error: 'bad_media' }, 415, 'file_type', false],
    [{ ok: false, error: 'file_missing' }, 410, 'file_missing', false],
    [{ ok: false, error: 'bad_text' }, 400, 'bad_text', false],
    [{ ok: false, error: 'inactive_user' }, 401, 'unauthorised', false],
    [{ ok: false, error: 'http_500' }, 503, 'send_failed', false],
    [{ ok: false, error: 'timeout', uncertain: true, status: 'uncertain' }, 202, 'send_uncertain', 'uncertain'],
  ];
  for (const [answer, status, code, kept] of table) {
    await withApp(async (h) => {
      seedScene(h);
      const staff = await h.staff();
      const r = await h.up(h, { cookie: staff });
      assert.equal(r.status, status, code);
      assert.equal(r.json.error, code);
      assert.equal(typeof r.json.message, 'string');
      assert.equal(filesOf(h, 'LEAD-A').length, kept ? 1 : 0, `${code}: file ${kept ? 'kept' : 'deleted'}`);
      if (code === 'in_progress') { assert.equal(r.res.headers.get('retry-after'), '3'); assert.equal(r.json.message, 'Still sending. Wait a moment.'); }
      if (code === 'whatsapp_limit') assert.equal(r.json.retry_after_s, answer.limit === 'day' ? 0 : 30);
    }, { wrap: (real) => ({ ...real, replyMedia: async () => ({ ...answer, sendId: 'x' }) }) });
  }
});

test('a real WhatsApp refusal (http 400) deletes the stored file and the row says failed', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    h.evo.reply = () => ({ status: 400, body: { message: 'bad' } });
    const r = await h.up(h, { cookie: staff });
    assert.equal(r.status, 503);
    assert.equal(r.json.error, 'send_failed');
    assert.equal(filesOf(h, 'LEAD-A').length, 0);
    assert.equal(h.rowsOf('SELECT status, attach_id FROM wa_outbox WHERE send_id = ?', r.sendId)[0].status, 'failed');
    assert.equal(h.rowsOf('SELECT attach_id FROM wa_outbox WHERE send_id = ?', r.sendId)[0].attach_id, null);
    // The same id again: the first answer (failed), not a new try.
    const again = await h.up(h, { cookie: staff, sendId: r.sendId });
    assert.equal(again.status, 503);
    assert.equal(again.json.duplicate, true);
    assert.equal(h.evo.calls.length, 1);
  });
});

test('the limit per member and chat: the eleventh file in a minute is 429 before its body is read', async (t) => {
  stopClock(t);
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    for (let i = 0; i < ATTACH_PER_MINUTE; i += 1) {
      const r = await h.up(h, { cookie: staff, bytes: TXT, name: `n${i}.txt` });
      assert.equal(r.status, 200, `${i} ${JSON.stringify(r.json)}`);
    }
    const eleventh = await h.up(h, { cookie: staff, bytes: TXT, name: 'late.txt' });
    assert.equal(eleventh.status, 429);
    assert.equal(eleventh.json.error, 'attach_rate_limited');
    assert.ok(Number(eleventh.res.headers.get('retry-after')) > 0);
    assert.equal(filesOf(h, 'LEAD-A').length, ATTACH_PER_MINUTE, 'the refused one stored nothing');
  }, { wrap: (real) => ({ ...real, replyMedia: async (a) => ({ ok: true, status: 'accepted', sendId: a.sendId, keyId: 'K' }) }) });
});

/* ---------------- voice notes ---------------- */

test('a recording that is already ogg/opus goes as a voice note through sendWhatsAppAudio, with no caption', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.up(h, { cookie: staff, bytes: OGG_OPUS, name: 'recording.ogg', kind: 'voice', duration: 7 });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const c = mediaCalls(h)[0];
    assert.match(c.url, /sendWhatsAppAudio/);
    assert.equal(c.body.encoding, false);
    assert.equal(Buffer.from(c.body.audio, 'base64').equals(OGG_OPUS), true);
    const row = filesOf(h, 'LEAD-A')[0];
    assert.equal(row.kind, 'voice');
    assert.equal(JSON.parse(row.meta).duration_s, 7);
    assert.match(row.name, /\.ogg$/);
    const page = await (await h.get('/dashboard/inbox/LEAD-A', { cookie: staff })).text();
    assert.match(page, /<audio class="mf" controls preload="none" src="\/dashboard\/inbox\/LEAD-A\/file\/cf-/);
    const withCaption = await h.up(h, { cookie: staff, bytes: OGG_OPUS, name: 'r.ogg', kind: 'voice', caption: 'hello' });
    assert.equal(withCaption.status, 400);
    assert.equal(withCaption.json.error, 'voice_caption');
    const notAudio = await h.up(h, { cookie: staff, bytes: PDF, name: 'r.pdf', kind: 'voice' });
    assert.equal(notAudio.status, 415);
  });
});

test('no ffmpeg on the server: a webm recording is 503 voice_unavailable and nothing is stored or sent', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.up(h, { cookie: staff, bytes: WEBM, name: 'r.webm', kind: 'voice' });
    assert.equal(r.status, 503);
    assert.equal(r.json.error, 'voice_unavailable');
    assert.equal(filesOf(h, 'LEAD-A').length, 0);
    assert.equal(h.evo.calls.length, 0);
  }, { env: { ...ENV, BONA_FFMPEG: '/nonexistent/ffmpeg' } });
});

test('a real ffmpeg: a wav recording becomes an ogg/opus voice note that is sent and stored (skipped without ffmpeg)', { skip: !realFfmpeg && 'ffmpeg with libopus not installed' }, async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.up(h, { cookie: staff, bytes: wav(), name: 'recording.wav', kind: 'voice', duration: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const sent = Buffer.from(mediaCalls(h)[0].body.audio, 'base64');
    assert.equal(sent.subarray(0, 4).toString(), 'OggS');
    assert.ok(sent.includes(Buffer.from('OpusHead')));
    assert.equal(filesOf(h, 'LEAD-A')[0].mime, 'audio/ogg');
  });
});

/* ---------------- the file route ---------------- */

async function sendOne(h, cookie, opts = {}) {
  const r = await h.up(h, { cookie, ...opts });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.file.id;
}

test('the file route: a member who may open the chat gets the bytes with no-store, nosniff, a fixed type and a safe disposition', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const boss = await h.boss();
    const pdf = await sendOne(h, staff, { bytes: PDF, name: 'Offer "A".pdf' });
    const img = await sendOne(h, staff, { bytes: JPG, name: 'p.jpg' });
    const txt = await sendOne(h, staff, { bytes: TXT, name: 'n.txt' });
    const ogg = await sendOne(h, staff, { bytes: OGG_OPUS, name: 'v.ogg', kind: 'voice' });
    for (const [id, type, disp, bytes] of [[pdf, 'application/pdf', 'inline', PDF], [img, 'image/jpeg', 'inline', JPG], [txt, 'text/plain', 'attachment', TXT], [ogg, 'audio/ogg', 'inline', OGG_OPUS]]) {
      for (const cookie of [staff, boss]) {
        const r = await h.get(`/dashboard/inbox/LEAD-A/file/${id}`, { cookie });
        assert.equal(r.status, 200, id);
        assert.equal(r.headers.get('content-type'), type);
        assert.equal(r.headers.get('cache-control'), 'no-store');
        assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(r.headers.get('accept-ranges'), 'bytes');
        assert.match(r.headers.get('content-disposition'), new RegExp(`^${disp}; filename="`));
        assert.equal(Buffer.from(await r.arrayBuffer()).equals(bytes), true);
      }
    }
    const cd = (await h.get(`/dashboard/inbox/LEAD-A/file/${pdf}`, { cookie: staff })).headers.get('content-disposition');
    assert.doesNotMatch(cd, /"A"/, 'a quote in a name cannot end the filename early');
    const head = await h.go(`/dashboard/inbox/LEAD-A/file/${pdf}`, { method: 'HEAD', headers: { Cookie: staff } });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(PDF.length));
    const post = await h.go(`/dashboard/inbox/LEAD-A/file/${pdf}`, { method: 'POST', headers: { Cookie: staff } });
    assert.equal(post.status, 405);
  });
});

test('the file route: the file of another chat, an unknown id, a chat that may not be opened and a signed-out caller get no bytes', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const id = await sendOne(h, staff, { bytes: PDF, name: 'secret.pdf' });
    const other = await h.get(`/dashboard/inbox/LEAD-B/file/${id}`, { cookie: staff });
    assert.equal(other.status, 404, 'the file of chat A asked through chat B');
    assert.ok(!(await other.text()).includes('%PDF'));
    assert.equal((await h.get('/dashboard/inbox/LEAD-A/file/cf-aaaaaaaaaaaaaaaaaaaaaaaa', { cookie: staff })).status, 404);
    assert.equal((await h.get(`/dashboard/inbox/LEAD-NOPE/file/${id}`, { cookie: staff })).status, 404);
    const signedOut = await h.get(`/dashboard/inbox/LEAD-A/file/${id}`);
    assert.ok([301, 302, 303, 401].includes(signedOut.status), String(signedOut.status));
    assert.ok(!(await signedOut.text()).includes('%PDF'));
    // The chat leaves the inbox (Not a client): its files are not served any more.
    h.db.updateLead('LEAD-A', { inbox_state: 'out' });
    assert.equal((await h.get(`/dashboard/inbox/LEAD-A/file/${id}`, { cookie: staff })).status, 404);
  });
});

test('the file route: Range for audio and video (206, 416), a path of a file that left the disk is 404', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const id = await sendOne(h, staff, { bytes: MP4, name: 'tour.mp4' });
    const p = `/dashboard/inbox/LEAD-A/file/${id}`;
    const part = await h.go(p, { headers: { Cookie: staff, Range: 'bytes=4-11' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes 4-11/${MP4.length}`);
    assert.equal(Buffer.from(await part.arrayBuffer()).equals(MP4.subarray(4, 12)), true);
    const tail = await h.go(p, { headers: { Cookie: staff, Range: 'bytes=-10' } });
    assert.equal(tail.status, 206);
    assert.equal(Buffer.from(await tail.arrayBuffer()).equals(MP4.subarray(MP4.length - 10)), true);
    for (const bad of ['bytes=999999-', 'bytes=9-2', 'bytes=-0', 'bytes=a-b', 'bytes=0-1,5-6']) {
      const r = await h.go(p, { headers: { Cookie: staff, Range: bad } });
      assert.equal(r.status, 416, bad);
      await r.arrayBuffer();
    }
    const row = filesOf(h, 'LEAD-A')[0];
    fs.unlinkSync(path.join(h.dataDir, 'chat-files', row.rel_path));
    assert.equal((await h.get(p, { cookie: staff })).status, 404);
  });
});

/* ---------------- the thread and the logs ---------------- */

test('the thread shows a send that is not confirmed yet with its file, and a hostile file name is escaped', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    h.evo.reply = () => 'timeout';
    const r = await h.up(h, { cookie: staff, bytes: TXT, name: '<img src=x onerror=alert(1)>.txt' });
    assert.equal(r.status, 202);
    const page = await (await h.get('/dashboard/inbox/LEAD-A', { cookie: staff })).text();
    assert.match(page, /Not sure it went/);
    assert.match(page, /class="mf doc"/);
    assert.doesNotMatch(page, /<img src=x/);
    assert.match(page, /&lt;img src=x onerror=alert\(1\)&gt;/);
  });
});

test('no number, name, caption or file name reaches a log line', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.up(h, { cookie: staff, bytes: PDF, name: 'Alya-private-offer.pdf', caption: 'private caption words' });
    assert.equal(r.status, 200);
    h.evo.reply = () => ({ status: 400, body: {} });
    await h.up(h, { cookie: staff, bytes: PDF, name: 'Alya-private-offer.pdf', caption: 'private caption words' });
    const text = JSON.stringify(h.logs);
    for (const secret of [CLIENT, 'Alya', 'private', 'caption words', STAFF_PHONE]) assert.ok(!text.includes(secret), secret);
    assert.ok(h.logs.some((l) => l.evt === 'dash.attach'), 'the send itself is logged, with ids and a status only');
    const files = fs.readdirSync(path.join(h.dataDir, 'chat-files'), { recursive: true }).join('/');
    assert.ok(!files.includes('Alya') && !files.includes(CLIENT), 'no number or name in a path on disk');
  });
});

test('the thread of a chat with no staff files is unchanged when the switch is on (no media markup)', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const page = await (await h.get('/dashboard/inbox/LEAD-A', { cookie: staff })).text();
    assert.doesNotMatch(page, /class="mf/);
    assert.match(page, /Is BONA-012 still free\?/);
  });
});

test('a sender that throws BEFORE any outbox row is a definite "Not sent" (503): the file is dropped, nothing can have gone (F1)', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const r = await h.up(h, { cookie: staff });
    assert.equal(r.status, 503);
    assert.equal(r.json.error, 'send_failed');
    assert.equal(r.json.message, 'Not sent. Send it again.');
    assert.equal(r.json.keep_id, true, 'the page may ask again with the same send id');
    assert.equal(filesOf(h, 'LEAD-A').length, 0);
    assert.equal(h.rowsOf('SELECT * FROM wa_outbox').length, 0);
  }, { wrap: (real) => ({ ...real, replyMedia: async () => { throw new Error('boom'); } }) });
});

test('a sender that throws AFTER its outbox row is "not sure it went" (202): the file stays (F1)', async () => {
  let H = null;
  await withApp(async (h) => {
    H = h;
    seedScene(h);
    const staff = await h.staff();
    const r = await h.up(h, { cookie: staff });
    assert.equal(r.status, 202);
    assert.equal(r.json.error, 'send_uncertain');
    assert.equal(filesOf(h, 'LEAD-A').length, 1);
  }, {
    wrap: (real) => ({
      ...real,
      replyMedia: async (a) => {
        H.inboxStore.insertOutbox({ send_id: a.sendId, lead_id: a.leadId, jid: `${CLIENT}@s.whatsapp.net`, user_id: a.userId, sender_kind: 'staff', status: 'pending', attach_id: a.attachId, staff_media: 'document' });
        throw new Error('boom');
      },
    }),
  });
});

test('a sender that throws and an outbox lookup that throws too: 202, we do not know, the file stays (F1)', async () => {
  let armed = false;
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const real = h.inboxStore.getOutbox;
    h.inboxStore.getOutbox = (id) => { if (armed) throw new Error('db locked'); return real(id); };
    const r = await h.up(h, { cookie: staff });
    h.inboxStore.getOutbox = real;
    assert.equal(r.status, 202);
    assert.equal(r.json.error, 'send_uncertain');
    assert.equal(filesOf(h, 'LEAD-A').length, 1);
  }, { wrap: (real) => ({ ...real, replyMedia: async () => { armed = true; throw new Error('boom'); } }) });
});

test('in_progress: the same send id keeps its stored file and the retry sends it once, with no second read of the body', async () => {
  let first = true;
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const sendId = sid();
    const rev = h.inboxStore.revision('LEAD-A');
    const a = await h.up(h, { cookie: staff, sendId, rev });
    assert.equal(a.status, 429);
    assert.equal(a.json.error, 'in_progress');
    assert.equal(filesOf(h, 'LEAD-A').length, 1);
    const b = await h.up(h, { cookie: staff, sendId, rev, bytes: Buffer.from('x') });
    assert.equal(b.status, 200, JSON.stringify(b.json));
    assert.equal(mediaCalls(h).length, 1);
    assert.equal(filesOf(h, 'LEAD-A').length, 1);
  }, { wrap: (real) => ({ ...real, replyMedia: async (a) => { if (first) { first = false; return { ok: false, error: 'in_progress' }; } return real.replyMedia(a); } }) });
});

test('the session and the chat are asked again INSIDE the send slot: a member signed out or a chat closed while the file waited sends nothing', async () => {
  for (const what of ['session', 'chat']) {
    let ctrl;
    await withApp(async (h) => {
      seedScene(h);
      const staff = await h.staff();
      ctrl = { out: async () => { if (what === 'chat') h.db.updateLead('LEAD-A', { inbox_state: 'out' }); else h.team.deactivateUser(h.staffUser.user_id); } };
      const r = await h.up(h, { cookie: staff });
      assert.equal(r.status, what === 'session' ? 401 : 404, what);
      assert.equal(h.evo.calls.length, 0, 'no provider call');
      assert.equal(filesOf(h, 'LEAD-A').length, 0, 'the stored file is deleted');
      assert.equal(h.rowsOf('SELECT * FROM wa_outbox').length, 0);
    }, {
      // A sender that, like the real one, calls the loader inside its slot, after the page's checks and a wait.
      wrap: (real) => ({ ...real, replyMedia: async (a) => {
        await ctrl.out();
        const b = a.loadBase64();
        return b ? real.replyMedia({ ...a, loadBase64: () => b }) : { ok: false, error: 'file_missing' };
      } }),
    });
  }
});

test('honest texts and order (G12): a long file name, a recording over its own limit, a caption on a voice note before the body', async () => {
  await withApp(async (h) => {
    seedScene(h);
    const staff = await h.staff();
    const name = await h.up(h, { cookie: staff, headers: { 'X-Bona-File-Name': encodeURIComponent('n'.repeat(130)) } });
    assert.equal(name.status, 400);
    assert.equal(name.json.error, 'bad_name');
    assert.match(name.json.message, /file name is too long/);
    const undecodable = await h.up(h, { cookie: staff, headers: { 'X-Bona-File-Name': '%E0%A4%A' } });
    assert.equal(undecodable.status, 400);
    assert.equal(undecodable.json.error, 'bad_name');
    assert.match(undecodable.json.message, /file name cannot be read/);
    assert.doesNotMatch(undecodable.json.message, /too long/);
    const big = await raw(h, '/v1/admin/inbox/LEAD-A/attach', { cookie: staff, claimed: 13 * 1024 * 1024, body: Buffer.alloc(10), extra: ['X-Bona-Kind: voice'] });
    assert.equal(big.status, 413);
    assert.match(big.text, /voice_too_big/);
    assert.match(big.text, /max 12 MB/);
    // The caption of a voice note: refused from the headers, with a body that never arrives.
    const cap = await raw(h, '/v1/admin/inbox/LEAD-A/attach', { cookie: staff, claimed: 100000, body: Buffer.alloc(10), extra: ['X-Bona-Kind: voice', 'X-Bona-Caption: hello'] });
    assert.equal(cap.status, 400);
    assert.match(cap.text, /voice_caption/);
    assert.equal(filesOf(h, 'LEAD-A').length, 0);
    assert.equal(h.evo.calls.length, 0);
  });
});

test('CSP (G6): blob: is allowed for media ONLY on the thread page with the switch on, and only in media-src; every other page is unchanged', async () => {
  const csp = async (h, p, cookie) => (await h.get(p, { cookie })).headers.get('content-security-policy');
  let base;
  await withApp(async (h) => {
    seedScene(h);
    const boss = await h.boss();
    base = await csp(h, '/dashboard/inbox/LEAD-A', boss);
    assert.match(base, /media-src 'self'; /);
    assert.doesNotMatch(base, /blob:/);
  }, { attach: false });
  await withApp(async (h) => {
    seedScene(h);
    const boss = await h.boss();
    const on = await csp(h, '/dashboard/inbox/LEAD-A', boss);
    assert.equal(on, base.replace("media-src 'self'", "media-src 'self' blob:"), 'one directive, nothing else');
    for (const p of ['/dashboard', '/dashboard/inbox', '/dashboard/calls']) assert.equal(await csp(h, p, boss), base, p);
    assert.doesNotMatch(await csp(h, '/dashboard/inbox', boss), /blob:/);
  });
});
