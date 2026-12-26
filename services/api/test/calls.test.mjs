/**
 * The Calls page (docs/superpowers/plans/2026-12-13-bona-calls-page.md): the store, the PC's signed upload, the
 * website call's row, the pages, who hears a recording, the owner's delete, retention and the one-time backfill.
 * Every number here is made up (this repo is public).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { openDb, migrate, SCHEMA_VERSION } from '../lib/db.mjs';
import {
  createCalls, parsePhoneRecord, verifyUpload, signUpload, webTurns, looksLikeMp3, AUDIO_KEEP_MS, CALL_KEEP_MS,
  audioExpired, PHONE_CALL_ID_RE, CALL_ID_RE,
} from '../lib/calls.mjs';
import { createCallUpload } from '../lib/calls-upload.mjs';
import { createDashboardRoutes } from '../lib/dashboard/routes.mjs';
import { createTeam } from '../lib/team.mjs';
import { createAudit } from '../lib/audit.mjs';
import { createStore } from '../lib/store.mjs';
import { webRows, backfill } from '../bin/calls-backfill.mjs';

const SECRET = 's'.repeat(40);
const OWNER_PHONE = '966500000009';
const STAFF_PHONE = '966500000001';
const CALLER = '+966500000077';
const T0 = Date.parse('2026-12-13T15:20:51Z');
const MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(4000, 7)]);

const tmpDir = () => fs.mkdtempSync(path.join(os.homedir(), '.bona-calls-test-'));

function record(over = {}) {
  return {
    schema: 'bona-call-record/1', call_id: 'bona-20261213-182051-ee74ea', line: '+966500000000', direction: 'inbound',
    caller: CALLER, started_at: '2026-12-13T18:20:51+03:00', ended_at: '2026-12-13T18:21:48+03:00', duration_s: 57.2,
    end_reason: 'goodbye', language: 'Arabic', voice: 'v', model: 'm',
    turns: [{ role: 'assistant', text: 'أهلاً، معك بونا', t: 0.4 }, { role: 'caller', text: 'I want a villa in Abhur', t: 3.1 }],
    details: { name: 'Test Caller', need: 'buy', property_type: 'villa', area: 'Abhur', budget: '', timing: '', viewing_times: '',
      callback_number: '', notes: '', listing_ids: ['BONA-W003', 'not-an-id'], recording_declined: false },
    listings: { found: ['BONA-W003', 'BONA-W004'], shown: ['BONA-W003'] },
    summary: 'Inbound call, 0 min 57 s, Arabic, ended: goodbye.',
    audio: { wav: 'x.wav', caller_tsr: 'a', assistant_tsr: 'b', transcript: 'c', status: 'ok' },
    upload: { status: 'pending' },
    ...over,
  };
}

/* ---------------- migration ---------------- */

test('v12: a v11 file opens with the calls table, and the v11 rows are untouched', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'bona.db');
    const seed = new DatabaseSync(file);
    migrate(seed, { upTo: 11 });
    seed.exec("INSERT INTO settings (key, value, updated) VALUES ('k', 'v', 1)");
    seed.close();
    const db = openDb(file);
    try {
      // v13 (easy staff sign-in) follows; this test pins what v12 itself adds.
      assert.ok(SCHEMA_VERSION >= 12);
      assert.equal(db.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
      assert.equal(db.db.prepare("SELECT value FROM settings WHERE key = 'k'").get().value, 'v');
      const cols = db.db.prepare('PRAGMA table_info(calls)').all().map((c) => c.name);
      assert.ok(cols.includes('audio_file') && cols.includes('caller_e164') && cols.includes('turns'));
      assert.throws(() => db.db.prepare("INSERT INTO calls (call_id, kind, started, received) VALUES ('x', 'fax', 1, 1)").run(), /CHECK/);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------- the record ---------------- */

test('a phone record is checked, capped and reduced to its known keys', () => {
  const ok = parsePhoneRecord(record());
  assert.equal(ok.ok, true);
  assert.equal(ok.row.caller_e164, '966500000077');
  assert.equal(ok.row.seconds, 57);
  assert.equal(ok.row.started, Date.parse('2026-12-13T15:20:51Z'));
  assert.deepEqual(JSON.parse(ok.row.details).listing_ids, ['BONA-W003'], 'only Bona ids');
  assert.equal(ok.row.audio_status, 'ok');
  assert.equal(parsePhoneRecord(record({ caller: 'hidden' })).row.caller_e164, null);
  assert.equal(parsePhoneRecord(record({ schema: 'other/1' })).error, 'bad_schema');
  assert.equal(parsePhoneRecord(record({ call_id: '../etc/passwd' })).error, 'bad_call_id');
  assert.equal(parsePhoneRecord(record({ started_at: 'yesterday' })).error, 'bad_time');
  assert.equal(parsePhoneRecord([]).error, 'bad_record');
  const long = parsePhoneRecord(record({ turns: [{ role: 'caller', text: 'x'.repeat(9000), t: 1 }] }));
  assert.equal(JSON.parse(long.row.turns)[0].text.length, 2000);
  const declined = parsePhoneRecord(record({ details: { ...record().details, recording_declined: true } }));
  assert.equal(declined.declined, true);
  assert.equal(declined.row.audio_status, 'declined', 'a declined flag wins over audio "ok"');
  const missed = parsePhoneRecord(record({ call_id: 'bona-20261213-182051-m00012', end_reason: 'missed', audio: { status: 'none' } }));
  assert.equal(missed.row.missed, 1);
});

test('the signature covers the timestamp, the method, the path and the exact body', () => {
  const body = Buffer.from('{"a":1}');
  const ts = String(Math.floor(T0 / 1000));
  const sig = signUpload({ secret: SECRET, timestamp: ts, method: 'POST', path: '/v1/calls', body });
  const base = { secret: SECRET, timestamp: ts, signature: sig, method: 'POST', path: '/v1/calls', body, now: T0 };
  assert.equal(verifyUpload(base), true);
  assert.equal(verifyUpload({ ...base, body: Buffer.from('{"a":2}') }), false, 'another body');
  assert.equal(verifyUpload({ ...base, path: '/v1/calls/x/audio' }), false, 'another path');
  assert.equal(verifyUpload({ ...base, method: 'PUT' }), false, 'another method');
  assert.equal(verifyUpload({ ...base, now: T0 + 301_000 }), false, 'too old');
  assert.equal(verifyUpload({ ...base, now: T0 - 301_000 }), false, 'from the future');
  assert.equal(verifyUpload({ ...base, secret: 'x'.repeat(40) }), false, 'another secret');
  assert.equal(verifyUpload({ ...base, secret: 'short' }), false, 'a short secret is none');
  assert.equal(verifyUpload({ ...base, signature: sig.toUpperCase() }), false);
  assert.equal(verifyUpload({ ...base, signature: undefined }), false);
  assert.equal(verifyUpload({ ...base, timestamp: undefined }), false);
});

test('MP3 sniffing: an ID3 tag or a frame sync', () => {
  assert.equal(looksLikeMp3(MP3), true);
  assert.equal(looksLikeMp3(Buffer.from('ID3\x04rest')), true);
  assert.equal(looksLikeMp3(Buffer.from('<html>')), false);
  assert.equal(looksLikeMp3(Buffer.from('RIFF....WAVE')), false);
});

/* ---------------- the store ---------------- */

function withStore(fn) {
  const dir = tmpDir();
  const db = openDb(':memory:');
  let t = T0;
  const calls = createCalls({ db, dataDir: dir, now: () => t });
  try {
    return fn({ db, calls, dir, setNow: (v) => { t = v; } });
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('upsert, audio, resend: the audio is wanted once, stored 0600 in a 0700 folder, and a resend keeps it', () => withStore(({ calls, dir }) => {
  assert.deepEqual(calls.upsertPhone(record()), { ok: true, audio: 'wanted', created: true });
  const stored = calls.storeAudio('bona-20261213-182051-ee74ea', MP3);
  assert.equal(stored.ok, true);
  assert.equal(stored.bytes, MP3.length);
  const file = path.join(dir, 'call-audio', 'bona-20261213-182051-ee74ea.mp3');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(dir, 'call-audio')).mode & 0o777, 0o700);
  assert.equal(calls.storeAudio('bona-20261213-182051-ee74ea', MP3).ok, true, 'the same bytes again: ok');
  const again = calls.upsertPhone(record({ summary: 'changed' }));
  assert.equal(again.audio, 'stored');
  const row = calls.get('bona-20261213-182051-ee74ea');
  assert.equal(row.summary, 'changed');
  assert.equal(row.has_audio, true);
  assert.equal(row.audio_status, 'stored');
  assert.equal(calls.audioFile('bona-20261213-182051-ee74ea').bytes, MP3.length);
  assert.equal(calls.count(), 1);
}));

test('a declined recording is never stored, and a record that turns declined deletes the stored file', () => withStore(({ calls, dir }) => {
  const declined = record({ call_id: 'bona-20261213-182253-e51c80', audio: { status: 'declined' } });
  assert.equal(calls.upsertPhone(declined).audio, 'none');
  assert.deepEqual(calls.storeAudio('bona-20261213-182253-e51c80', MP3), { ok: false, status: 409, error: 'declined' });
  assert.equal(fs.existsSync(path.join(dir, 'call-audio', 'bona-20261213-182253-e51c80.mp3')), false);
  calls.upsertPhone(record());
  calls.storeAudio('bona-20261213-182051-ee74ea', MP3);
  const turned = calls.upsertPhone(record({ details: { ...record().details, recording_declined: true } }));
  assert.equal(turned.audio, 'none');
  assert.equal(fs.existsSync(path.join(dir, 'call-audio', 'bona-20261213-182051-ee74ea.mp3')), false);
  assert.equal(calls.get('bona-20261213-182051-ee74ea').audio_status, 'declined');
}));

test('audio for an unknown call, a missed ring, a call with no audio, or not an MP3 is refused', () => withStore(({ calls }) => {
  assert.equal(calls.storeAudio('bona-20261213-182051-ee74ea', MP3).status, 404);
  calls.upsertPhone(record({ call_id: 'bona-20261213-182051-m00012', end_reason: 'missed', audio: { status: 'none' } }));
  assert.equal(calls.storeAudio('bona-20261213-182051-m00012', MP3).status, 404);
  calls.upsertPhone(record({ audio: { status: 'missing' } }));
  assert.equal(calls.storeAudio('bona-20261213-182051-ee74ea', MP3).error, 'not_wanted');
  calls.upsertPhone(record());
  assert.equal(calls.storeAudio('bona-20261213-182051-ee74ea', Buffer.from('<script>')).status, 415);
}));

test('a website call row: turns from the transcript lines, the lead, no audio, written once', () => withStore(({ calls }) => {
  assert.deepEqual(webTurns('Visitor: hello\nAI: مرحبا\nnoise'), [
    { role: 'caller', text: 'hello', t: null }, { role: 'assistant', text: 'مرحبا', t: null },
  ]);
  const r = { callId: 'rtc_u0_Test1', startedAt: T0, seconds: 45, locale: 'en', page: '/', endedBy: 'visitor', leadId: 'LEAD-1', transcript: 'Visitor: hi\nAI: hello' };
  assert.equal(calls.addWeb(r), true);
  assert.equal(calls.addWeb(r), false, 'once');
  const row = calls.get('rtc_u0_Test1');
  assert.equal(row.kind, 'web');
  assert.equal(row.lead_id, 'LEAD-1');
  assert.equal(row.audio_status, 'none');
  assert.equal(row.turns.length, 2);
  assert.match(row.summary, /Website call, 0 min 45 s, English page/);
  assert.equal(calls.addWeb({ ...r, callId: 'bona-20261213-182051-ee74ea' }), false, 'a phone id is not a web id');
}));

test('list filters, newest first; a lead sees its own calls', () => withStore(({ db, calls }) => {
  calls.upsertPhone(record());
  calls.upsertPhone(record({ call_id: 'bona-20261213-190000-m00001', started_at: '2026-12-13T19:00:00+03:00', end_reason: 'missed', audio: { status: 'none' } }));
  calls.addWeb({ callId: 'rtc_u0_Test1', startedAt: T0 + 10 * 3600_000, seconds: 10, locale: 'ar', leadId: 'LEAD-X' });
  assert.deepEqual(calls.list().map((c) => c.call_id), ['rtc_u0_Test1', 'bona-20261213-190000-m00001', 'bona-20261213-182051-ee74ea']);
  assert.deepEqual(calls.list({ show: 'missed' }).map((c) => c.call_id), ['bona-20261213-190000-m00001']);
  assert.deepEqual(calls.list({ show: 'web' }).map((c) => c.call_id), ['rtc_u0_Test1']);
  assert.equal(calls.count('phone'), 2);
  db.insertLead({ lead_id: 'LEAD-X', created: T0, updated: T0, phone_e164: '966500000077', stage: 'new' });
  assert.equal(calls.forLead(db.getLead('LEAD-X')).length, 3, 'its web call and both calls from its number');
}));

test('delete: one call, or every call of the person (their number and their lead), files too', () => withStore(({ db, calls, dir }) => {
  db.insertLead({ lead_id: 'LEAD-X', created: T0, updated: T0, phone_e164: '966500000077', stage: 'new' });
  calls.upsertPhone(record());
  calls.storeAudio('bona-20261213-182051-ee74ea', MP3);
  calls.upsertPhone(record({ call_id: 'bona-20261213-190000-aaaaaa' }));
  calls.addWeb({ callId: 'rtc_u0_Test1', startedAt: T0, seconds: 10, leadId: 'LEAD-X' });
  calls.upsertPhone(record({ call_id: 'bona-20261213-200000-bbbbbb', caller: '+966500000055' }));
  assert.deepEqual(calls.remove('bona-20261213-190000-aaaaaa'), { ok: true, calls: 1, recordings: 0, left: 0 });
  assert.deepEqual(calls.remove('bona-20261213-182051-ee74ea', { scope: 'caller' }), { ok: true, calls: 2, recordings: 1, left: 0 });
  assert.equal(fs.existsSync(path.join(dir, 'call-audio', 'bona-20261213-182051-ee74ea.mp3')), false);
  assert.deepEqual(calls.list().map((c) => c.call_id), ['bona-20261213-200000-bbbbbb'], 'another person is untouched');
  assert.equal(calls.remove('nope').status, 404);
}));

test('delete every call of a person: a landline stored in both forms goes in both, nobody else does', () => withStore(({ db, calls }) => {
  // The phone line records 966110000001; a web-form lead keeps the domestic 0110000001 (lib/phone.mjs phoneForms).
  db.insertLead({ lead_id: 'LEAD-L', created: T0, updated: T0, phone_e164: '0110000001', stage: 'new' });
  calls.upsertPhone(record({ call_id: 'bona-20261213-180000-aaaaa1', caller: '+966110000001' }));
  calls.upsertPhone(record({ call_id: 'bona-20261213-181000-aaaaa2', caller: '0110000001' }));
  calls.addWeb({ callId: 'rtc_u0_Land1', startedAt: T0, seconds: 10, leadId: 'LEAD-L' });
  // other people: a different landline in both forms, a mobile, a longer number that starts the same
  calls.upsertPhone(record({ call_id: 'bona-20261213-182000-bbbbb1', caller: '+966110000002' }));
  calls.upsertPhone(record({ call_id: 'bona-20261213-183000-bbbbb2', caller: '0110000002' }));
  calls.upsertPhone(record({ call_id: 'bona-20261213-184000-bbbbb3', caller: '+966500000001' }));
  calls.upsertPhone(record({ call_id: 'bona-20261213-185000-bbbbb4', caller: '+9661100000011' }));
  assert.deepEqual(calls.remove('bona-20261213-180000-aaaaa1', { scope: 'caller' }), { ok: true, calls: 3, recordings: 0, left: 0 });
  assert.deepEqual(calls.list().map((c) => c.call_id).sort(), [
    'bona-20261213-182000-bbbbb1', 'bona-20261213-183000-bbbbb2', 'bona-20261213-184000-bbbbb3', 'bona-20261213-185000-bbbbb4',
  ]);
}));

test('delete every call of a person, from the domestic form: the 966 form goes too (no lead needed)', () => withStore(({ calls }) => {
  calls.upsertPhone(record({ call_id: 'bona-20261213-180000-aaaaa1', caller: '+966110000001' }));
  calls.upsertPhone(record({ call_id: 'bona-20261213-181000-aaaaa2', caller: '0110000001' }));
  calls.upsertPhone(record({ call_id: 'bona-20261213-182000-bbbbb1', caller: '+966110000002' }));
  assert.equal(calls.remove('bona-20261213-181000-aaaaa2', { scope: 'caller' }).calls, 2);
  assert.deepEqual(calls.list().map((c) => c.call_id), ['bona-20261213-182000-bbbbb1']);
}));

test('delete every call of a person: a hidden number matches nothing but its own call', () => withStore(({ calls }) => {
  calls.upsertPhone(record({ call_id: 'bona-20261213-180000-abcde1', caller: 'hidden' }));
  calls.upsertPhone(record({ call_id: 'bona-20261213-181000-abcde2', caller: 'hidden' }));
  calls.upsertPhone(record({ call_id: 'bona-20261213-182000-bbbbb1', caller: '+966110000002' }));
  assert.equal(calls.remove('bona-20261213-180000-abcde1', { scope: 'caller' }).calls, 1);
  assert.deepEqual(calls.list().map((c) => c.call_id).sort(), ['bona-20261213-181000-abcde2', 'bona-20261213-182000-bbbbb1']);
}));

test('retention: a recording goes after two years (the row says expired), a call after five, stray files after an hour', () => withStore(({ calls, dir }) => {
  calls.upsertPhone(record());
  calls.storeAudio('bona-20261213-182051-ee74ea', MP3);
  const stray = path.join(dir, 'call-audio', '.bona-x.1.2.tmp');
  fs.writeFileSync(stray, 'x');
  const old = new Date(T0 - 2 * 3600_000);
  fs.utimesSync(stray, old, old);
  assert.deepEqual(calls.retention(T0 + 1000), { rows: 0, recordings: 0, lines: 0, orphans: 1, stuck: 0 });
  assert.deepEqual(calls.retention(T0 + AUDIO_KEEP_MS + 1000), { rows: 0, recordings: 1, lines: 0, orphans: 0, stuck: 0 }, 'a call from before 14 Dec keeps two years too (owner, 22 Dec 2026)');
  assert.equal(calls.get('bona-20261213-182051-ee74ea').audio_status, 'expired');
  assert.equal(fs.existsSync(path.join(dir, 'call-audio', 'bona-20261213-182051-ee74ea.mp3')), false);
  assert.deepEqual(calls.retention(T0 + CALL_KEEP_MS + 1000), { rows: 1, recordings: 0, lines: 0, orphans: 0, stuck: 0 });
  assert.equal(calls.count(), 0);
}));

/* ---------------- the upload route ---------------- */

async function withUpload({ secret = SECRET } = {}, fn) {
  const dir = tmpDir();
  const db = openDb(':memory:');
  const logs = [];
  // The store's clock stays at the fixtures' day: their recordings would be past their limit later on.
  const calls = createCalls({ db, dataDir: dir, now: () => T0 });
  const upload = createCallUpload({ calls, secret, log: (o) => logs.push(o) });
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    upload.handle({ req, res, p, ip: '127.0.0.1' }).catch(() => { res.writeHead(500); res.end(); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (method, p, body, { type, sign = secret, ts = Math.floor(Date.now() / 1000) } = {}) => fetch(base + p, {
    method, body,
    headers: {
      'Content-Type': type ?? (p === '/v1/calls' ? 'application/json' : 'audio/mpeg'),
      'X-Bona-Timestamp': String(ts),
      'X-Bona-Signature': signUpload({ secret: sign, timestamp: String(ts), method, path: p, body }),
    },
  });
  try {
    await fn({ calls, send, base, logs, dir });
  } finally {
    await new Promise((r) => server.close(r));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('upload: a signed record then its audio; a bad signature changes nothing; nothing private in the log', async () => {
  await withUpload({}, async ({ calls, send, logs }) => {
    const body = Buffer.from(JSON.stringify(record()));
    const bad = await send('POST', '/v1/calls', body, { sign: 'x'.repeat(40) });
    assert.equal(bad.status, 401);
    assert.equal(calls.count(), 0);
    const old = await send('POST', '/v1/calls', body, { ts: Math.floor(Date.now() / 1000) - 3600 });
    assert.equal(old.status, 401);
    const ok = await send('POST', '/v1/calls', body);
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, audio: 'wanted' });
    const put = await send('PUT', '/v1/calls/bona-20261213-182051-ee74ea/audio', MP3);
    assert.equal(put.status, 200);
    const got = await put.json();
    assert.equal(got.bytes, MP3.length);
    assert.match(got.sha256, /^[0-9a-f]{64}$/);
    const again = await send('POST', '/v1/calls', body);
    assert.deepEqual(await again.json(), { ok: true, audio: 'stored' });
    const text = JSON.stringify(logs);
    assert.doesNotMatch(text, /500000077|Test Caller|villa|Abhur/);
  });
});

test('upload: off without a secret, wrong method, wrong type, too big, declined', async () => {
  await withUpload({ secret: null }, async ({ send }) => {
    assert.equal((await send('POST', '/v1/calls', Buffer.from('{}'), { sign: SECRET })).status, 404);
  });
  await withUpload({}, async ({ send, base }) => {
    assert.equal((await fetch(`${base}/v1/calls`)).status, 405);
    assert.equal((await send('POST', '/v1/calls', Buffer.from('{}'), { type: 'text/plain' })).status, 415);
    assert.equal((await send('POST', '/v1/calls', Buffer.alloc(600 * 1024, 32))).status, 413);
    assert.equal((await send('POST', '/v1/calls', Buffer.from('{bad'))).status, 400);
    assert.equal((await send('POST', '/v1/calls/other', Buffer.from('{}'))).status, 404);
    const declined = Buffer.from(JSON.stringify(record({ audio: { status: 'declined' } })));
    assert.deepEqual(await (await send('POST', '/v1/calls', declined)).json(), { ok: true, audio: 'none' });
    const put = await send('PUT', '/v1/calls/bona-20261213-182051-ee74ea/audio', MP3);
    assert.equal(put.status, 409);
    assert.deepEqual(await put.json(), { error: 'declined' });
  });
});

/* ---------------- the pages ---------------- */

async function withPages(fn) {
  const dir = tmpDir();
  const db = openDb(':memory:');
  const team = createTeam(db);
  const owner = team.ensureOwner({ phone: OWNER_PHONE, name: 'Owner' });
  team.addUser({ name: 'Sara', phone: STAFF_PHONE, role: 'staff' });
  const audit = createAudit(db);
  const calls = createCalls({ db, dataDir: dir, now: () => T0 });   // the fixtures' day (see withUpload)
  const sent = [];
  const routes = createDashboardRoutes({
    db, cfg: { publicApi: 'https://bona-api.azoz.uk', siteUrl: 'https://bona.example', dashCookieDays: 30, maxBodyBytes: 16 * 1024 },
    team, audit, calls, log: (o) => { if (o.level === 'error') console.error(JSON.stringify(o)); },
    sendCode: async ({ jid, text }) => { sent.push({ jid, text }); return { ok: true }; },
  });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const p = url.pathname.replace(/\/+$/, '') || '/';
    routes.handle({ req, res, url, p, ip: '127.0.0.1' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const go = (p, init = {}) => fetch(base + p, { redirect: 'manual', ...init });
  const get = (p, { cookie, headers = {} } = {}) => go(p, { headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });
  const postForm = (p, fields, { cookie } = {}) => go(p, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base, ...(cookie ? { Cookie: cookie } : {}) },
    body: new URLSearchParams(fields).toString(),
  });
  const cookieOf = (res, name) => {
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(';')[0];
      if (pair.slice(0, pair.indexOf('=')) === name && !c.includes('Max-Age=0')) return pair.slice(pair.indexOf('=') + 1);
    }
    return null;
  };
  async function login(phone) {
    const before = sent.length;
    const asked = await postForm('/dashboard/login/code', { _dash: '1', phone });
    await routes.auth.flush();
    assert.equal(sent.length, before + 1);
    const code = /(\d{6})/.exec(sent.at(-1).text)[1];
    const verified = await postForm('/dashboard/login/verify', { _dash: '1', code }, { cookie: `bona_dash_try=${cookieOf(asked, 'bona_dash_try')}` });
    return `bona_dash=${cookieOf(verified, 'bona_dash')}`;
  }
  try {
    await fn({ db, calls, audit, owner, get, postForm, login, dir });
  } finally {
    await routes.auth.flush();
    await new Promise((r) => server.close(r));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the Calls page: every member sees the list and the call; the transcript, the lead and the player are there', async () => {
  await withPages(async ({ db, calls, get, login }) => {
    db.insertLead({ lead_id: 'LEAD-X', created: T0, updated: T0, phone_e164: '966500000077', name: 'Lead Name', stage: 'new' });
    calls.upsertPhone(record());
    calls.storeAudio('bona-20261213-182051-ee74ea', MP3);
    calls.addWeb({ callId: 'rtc_u0_Test1', startedAt: T0 + 60_000, seconds: 45, locale: 'en', transcript: 'Visitor: <b>hi</b>' });
    const owner = await login('0500000009');
    const staff = await login('0500000001');
    for (const cookie of [owner, staff]) {
      const list = await get('/dashboard/calls', { cookie });
      assert.equal(list.status, 200);
      const html = await list.text();
      assert.match(html, /href="\/dashboard\/calls"[^>]*aria-current="page"/, 'the rail names the page');
      assert.match(html, /…0077/, 'the list masks the number');
      assert.doesNotMatch(html, /500000077/);
      assert.match(html, /Website/);
      const detail = await (await get('/dashboard/calls/bona-20261213-182051-ee74ea', { cookie })).text();
      assert.match(detail, /\+966 50 000 0077/);
      assert.match(detail, /<audio controls preload="none" src="\/dashboard\/calls\/bona-20261213-182051-ee74ea\/audio"/);
      assert.match(detail, /أهلاً، معك بونا/);
      assert.match(detail, /BONA-W003/);
      const web = await (await get('/dashboard/calls/rtc_u0_Test1', { cookie })).text();
      assert.match(web, /&lt;b&gt;hi&lt;\/b&gt;/, 'escaped');
      assert.doesNotMatch(web, /<audio/);
    }
    const ownerDetail = await (await get('/dashboard/calls/bona-20261213-182051-ee74ea', { cookie: owner })).text();
    assert.match(ownerDetail, /Lead Name/, 'the owner sees the lead with the caller\'s number');
    assert.match(ownerDetail, /Delete every call from this person/);
    assert.match(ownerDetail, /Only calls are deleted here: the saved client stays, with their name, number and wishes\./);
    const staffDetail = await (await get('/dashboard/calls/bona-20261213-182051-ee74ea', { cookie: staff })).text();
    assert.doesNotMatch(staffDetail, /Lead Name/, 'a lead outside the Bona inbox stays hidden from staff');
    assert.doesNotMatch(staffDetail, /Delete this call/);
    const missed = await (await get('/dashboard/calls?show=missed', { cookie: owner })).text();
    assert.match(missed, /No calls yet/);
    assert.equal((await get('/dashboard/calls/rtc_nope', { cookie: owner })).status, 404);
    const lead = await (await get('/dashboard/leads/LEAD-X', { cookie: owner })).text();
    assert.match(lead, /<h2>Calls<\/h2>/);
  });
});

test('the recording: signed out 401 with no bytes; signed in, whole or by range, never cached', async () => {
  await withPages(async ({ calls, get, login }) => {
    calls.upsertPhone(record());
    calls.storeAudio('bona-20261213-182051-ee74ea', MP3);
    const p = '/dashboard/calls/bona-20261213-182051-ee74ea/audio';
    const out = await get(p);
    assert.equal(out.status, 401);
    assert.deepEqual(await out.json(), { error: 'unauthorised' });
    const page = await get('/dashboard/calls');
    assert.equal(page.status, 302, 'the page itself goes to the login');
    const cookie = await login('0500000001');
    const whole = await get(p, { cookie });
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('content-type'), 'audio/mpeg');
    assert.equal(whole.headers.get('cache-control'), 'private, no-store');
    assert.equal(whole.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(whole.headers.get('accept-ranges'), 'bytes');
    assert.deepEqual(Buffer.from(await whole.arrayBuffer()), MP3);
    const part = await get(p, { cookie, headers: { Range: 'bytes=0-1' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes 0-1/${MP3.length}`);
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), MP3.subarray(0, 2));
    const tail = await get(p, { cookie, headers: { Range: 'bytes=-4' } });
    assert.deepEqual(Buffer.from(await tail.arrayBuffer()), MP3.subarray(-4));
    const bad = await get(p, { cookie, headers: { Range: `bytes=${MP3.length}-` } });
    assert.equal(bad.status, 416);
    assert.equal((await get('/dashboard/calls/bona-20261213-000000-aaaaaa/audio', { cookie })).status, 404);
  });
});

test('delete is the owner\'s: staff get 403, the owner\'s delete takes the rows and the file and leaves an audit line without a number', async () => {
  await withPages(async ({ db, calls, postForm, login, dir }) => {
    calls.upsertPhone(record());
    calls.storeAudio('bona-20261213-182051-ee74ea', MP3);
    const staff = await login('0500000001');
    const refused = await postForm('/v1/admin/calls/bona-20261213-182051-ee74ea/delete', { _dash: '1', scope: 'call' }, { cookie: staff });
    assert.equal(refused.status, 403);
    assert.equal(calls.count(), 1);
    const owner = await login('0500000009');
    const done = await postForm('/v1/admin/calls/bona-20261213-182051-ee74ea/delete', { _dash: '1', scope: 'caller' }, { cookie: owner });
    assert.equal(done.status, 303);
    assert.equal(done.headers.get('location'), '/dashboard/calls?ok=deleted');
    assert.equal(calls.count(), 0);
    assert.equal(fs.existsSync(path.join(dir, 'call-audio', 'bona-20261213-182051-ee74ea.mp3')), false);
    const row = db.db.prepare("SELECT * FROM audit_log WHERE action = 'call_delete'").get();
    assert.ok(row);
    assert.doesNotMatch(JSON.stringify(row), /500000077/);
  });
});

/* ---------------- the website call's lead, the backfill ---------------- */

test('the store keeps the lead id a call saved', () => {
  const store = createStore();
  store.createCall({ callId: 'rtc_u0_Test1', locale: 'en', page: '/' });
  store.markLead('rtc_u0_Test1', 'LEAD-1');
  assert.equal(store.getCall('rtc_u0_Test1').leadId, 'LEAD-1');
  assert.equal(store.getCall('rtc_u0_Test1').leadCaptured, true);
});

test('backfill: only webcall rows, once; Retell rows are skipped', () => {
  const dir = tmpDir();
  try {
    const lines = [
      JSON.stringify({ ts: '2026-12-12T10:00:45.000Z', callId: 'rtc_u0_Old1', engine: 'webcall', locale: 'ar', page: '/ar/', seconds: 45, endedBy: 'visitor', leadCaptured: false, usd: 0.1, transcript: 'Visitor: مرحبا' }),
      JSON.stringify({ event: 'call_ended', call_id: 'call_retell' }),
      '{broken',
    ];
    fs.writeFileSync(path.join(dir, 'calls.jsonl'), `${lines.join('\n')}\n`);
    assert.equal(webRows(fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8')).length, 1);
    const quiet = () => {};
    assert.deepEqual(backfill({ dataDir: dir, apply: false, log: quiet }), { added: 1, there: 0, read: 1 });
    assert.deepEqual(backfill({ dataDir: dir, apply: true, log: quiet }), { added: 1, there: 0, read: 1 });
    assert.deepEqual(backfill({ dataDir: dir, apply: true, log: quiet }), { added: 0, there: 1, read: 1 });
    const db = openDb(path.join(dir, 'bona.db'));
    try {
      const row = db.db.prepare("SELECT * FROM calls WHERE call_id = 'rtc_u0_Old1'").get();
      assert.equal(row.started, Date.parse('2026-12-12T10:00:00.000Z'));
      assert.equal(row.kind, 'web');
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('retention: a recording is kept two years, not a year or 90 days (owner, 22 Dec 2026)', () => withStore(({ calls }) => {
  assert.equal(AUDIO_KEEP_MS, 730 * 86_400_000, 'two years (owner, 22 Dec 2026)');
  const later = Date.parse('2026-12-20T10:00:00+03:00');
  calls.upsertPhone(record({ call_id: 'bona-20261220-100000-cccccc', started_at: '2026-12-20T10:00:00+03:00', ended_at: '2026-12-20T10:01:00+03:00' }));
  calls.storeAudio('bona-20261220-100000-cccccc', MP3);
  assert.equal(calls.retention(later + 90 * 86_400_000 + 1000).recordings, 0);
  assert.equal(calls.retention(later + 365 * 86_400_000 + 1000).recordings, 0, 'a year is no longer the limit');
  assert.equal(calls.retention(later + AUDIO_KEEP_MS - 1000).recordings, 0);
  assert.equal(calls.retention(later + AUDIO_KEEP_MS + 1000).recordings, 1);
}));

/* ---------------- review r1 fixes (Codex C2-C8) ---------------- */

test('C3: a deleted call is not brought back by a late upload or by the website row again', () => withStore(({ calls }) => {
  calls.upsertPhone(record());
  calls.addWeb({ callId: 'rtc_u0_Gone1', startedAt: T0, seconds: 5 });
  calls.remove('bona-20261213-182051-ee74ea');
  calls.remove('rtc_u0_Gone1');
  assert.deepEqual(calls.upsertPhone(record()), { ok: true, audio: 'none', created: false, deleted: true });
  assert.equal(calls.get('bona-20261213-182051-ee74ea'), null);
  assert.equal(calls.storeAudio('bona-20261213-182051-ee74ea', MP3).status, 404);
  assert.equal(calls.addWeb({ callId: 'rtc_u0_Gone1', startedAt: T0, seconds: 5 }), false);
  assert.equal(calls.count(), 0);
  calls.retention(T0 + AUDIO_KEEP_MS + 1000);
  assert.equal(calls.upsertPhone(record()).created, true, 'the mark goes after two years');
}));

test('C4: deleting a website call also takes its line out of calls.jsonl, and only its line', () => withStore(({ calls, dir }) => {
  const file = path.join(dir, 'calls.jsonl');
  const keep = JSON.stringify({ event: 'call_ended', call_id: 'call_retell' });
  fs.writeFileSync(file, `${JSON.stringify({ callId: 'rtc_u0_Gone1', engine: 'webcall', transcript: 'Visitor: secret' })}\n${keep}\n${JSON.stringify({ callId: 'rtc_u0_Keep1', engine: 'webcall' })}\n`, { mode: 0o600 });
  calls.addWeb({ callId: 'rtc_u0_Gone1', startedAt: T0, seconds: 5 });
  calls.remove('rtc_u0_Gone1');
  const after = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(after, /rtc_u0_Gone1|secret/);
  assert.match(after, /call_retell/);
  assert.match(after, /rtc_u0_Keep1/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
}));

test('C5/C6: a website call keeps the homes it showed and whether it saved a lead', () => withStore(({ calls }) => {
  calls.addWeb({ callId: 'rtc_u0_Web1', startedAt: T0, seconds: 50, leadCaptured: true, shown: ['BONA-W003', 'junk'] });
  const row = calls.get('rtc_u0_Web1');
  assert.deepEqual(row.listings, { found: [], shown: ['BONA-W003'] });
  assert.equal(row.details.lead_saved, true);
  assert.match(row.summary, /Details saved as a lead/);
}));

test('C7: the list preview masks a number in the summary', async () => {
  const { maskNumbers } = await import('../lib/dashboard/render-calls.mjs');
  assert.equal(maskNumbers('Caller +966500000077. Budget 2 m'), 'Caller …0077. Budget 2 m');
  assert.equal(maskNumbers('0 min 57 s'), '0 min 57 s');
});

test('C8: no fresh, well-formed signature headers: 401 before the body is read', async () => {
  await withUpload({}, async ({ base }) => {
    const res = await fetch(`${base}/v1/calls`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 401);
    const stale = await fetch(`${base}/v1/calls`, {
      method: 'POST', body: '{}',
      headers: { 'Content-Type': 'application/json', 'X-Bona-Timestamp': '1000000000', 'X-Bona-Signature': `v1=${'0'.repeat(64)}` },
    });
    assert.equal(stale.status, 401);
  });
});

test('C9: the backfill dry run never creates or migrates the database; a deleted call is not brought back', () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'calls.jsonl'), `${JSON.stringify({ ts: '2026-12-12T10:00:45.000Z', callId: 'rtc_u0_Old1', engine: 'webcall', seconds: 45, leadCaptured: true })}\n`);
    const quiet = () => {};
    assert.deepEqual(backfill({ dataDir: dir, apply: false, log: quiet }), { added: 1, there: 0, read: 1 });
    assert.equal(fs.existsSync(path.join(dir, 'bona.db')), false, 'the dry run made no database');
    backfill({ dataDir: dir, apply: true, log: quiet });
    const db = openDb(path.join(dir, 'bona.db'));
    try {
      const calls = createCalls({ db, dataDir: dir });
      assert.match(calls.get('rtc_u0_Old1').summary, /Details saved as a lead/, 'leadCaptured kept (C6)');
      calls.remove('rtc_u0_Old1');
    } finally {
      db.close();
    }
    fs.writeFileSync(path.join(dir, 'calls.jsonl'), `${JSON.stringify({ ts: '2026-12-12T10:00:45.000Z', callId: 'rtc_u0_Old1', engine: 'webcall', seconds: 45 })}\n`);
    assert.deepEqual(backfill({ dataDir: dir, apply: false, log: quiet }), { added: 0, there: 0, read: 1 });
    assert.deepEqual(backfill({ dataDir: dir, apply: true, log: quiet }), { added: 0, there: 0, read: 1 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('C9: a decline is for good: an older copy of the record sent again does not ask for audio', () => withStore(({ calls }) => {
  calls.upsertPhone(record());
  const d = record();
  d.audio.status = 'declined';
  d.details.recording_declined = true;
  assert.equal(calls.upsertPhone(d).audio, 'none');
  assert.equal(calls.upsertPhone(record()).audio, 'none');
  assert.equal(calls.get('bona-20261213-182051-ee74ea').audio_status, 'declined');
  assert.equal(calls.storeAudio('bona-20261213-182051-ee74ea', MP3).ok, false);
}));

test('review r2 (Codex C3): calls.jsonl not rewritten -> nothing deleted, the owner can try again', () => withStore(({ calls, dir }) => {
  calls.addWeb({ callId: 'rtc_u0_Keep2', startedAt: T0, seconds: 5 });
  fs.mkdirSync(path.join(dir, 'calls.jsonl'));               // a read error that is not "missing"
  assert.deepEqual(calls.remove('rtc_u0_Keep2'), { ok: false, status: 500, error: 'not_deleted' });
  assert.ok(calls.get('rtc_u0_Keep2'), 'the row stays');
  assert.equal(calls.addWeb({ callId: 'rtc_u0_Keep2', startedAt: T0, seconds: 5 }), false, 'not a tombstone: still there');
  fs.rmdirSync(path.join(dir, 'calls.jsonl'));
  assert.equal(calls.remove('rtc_u0_Keep2').ok, true);
  assert.equal(calls.get('rtc_u0_Keep2'), null);
}));

test('review r2 (Codex C5, Claude C2): the preview masks hyphenated and Arabic-Indic numbers, not prices or dates', async () => {
  const { maskNumbers } = await import('../lib/dashboard/render-calls.mjs');
  assert.equal(maskNumbers('Call back on 050-000-0077 please'), 'Call back on …0077 please');
  assert.equal(maskNumbers('رقمي ٠٥٠٠٠٠٠٠٧٧'), 'رقمي …0077');
  assert.equal(maskNumbers('Budget 1500000, or 1 500 000; on 2026-12-13; BONA-W003'), 'Budget 1500000, or 1 500 000; on 2026-12-13; BONA-W003');
});

test('review r2 (Codex C1): the backfill keeps the lead id and the homes shown from calls.jsonl', () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'calls.jsonl'), `${JSON.stringify({ ts: '2026-12-13T10:00:45.000Z', callId: 'rtc_u0_New1', engine: 'webcall', seconds: 45, leadCaptured: true, leadId: 'LEAD-20261213-abcd0003', shown: ['BONA-W003'] })}\n`);
    backfill({ dataDir: dir, apply: true, log: () => {} });
    const db = openDb(path.join(dir, 'bona.db'));
    try {
      const row = createCalls({ db, dataDir: dir }).get('rtc_u0_New1');
      assert.equal(row.lead_id, 'LEAD-20261213-abcd0003');
      assert.deepEqual(row.listings.shown, ['BONA-W003']);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------- follow-ups after go-live (13 Dec 2026) ---------------- */

test('follow-up: a missed ring id with 6 or more digits is a call id; it never takes audio', () => withStore(({ calls }) => {
  assert.ok(PHONE_CALL_ID_RE.test('bona-20261213-182051-m123456'));
  assert.ok(CALL_ID_RE.test('bona-20261213-182051-m123456789'));
  assert.ok(!PHONE_CALL_ID_RE.test('bona-20261213-182051-m1234567890'), 'ten digits is not a row id');
  assert.ok(!PHONE_CALL_ID_RE.test('bona-20261213-182051-m1234'));
  const missed = record({ call_id: 'bona-20261213-182051-m123456', end_reason: 'missed', duration_s: 0, turns: [], audio: { status: 'none' } });
  assert.deepEqual(calls.upsertPhone(missed), { ok: true, audio: 'none', created: true });
  assert.equal(calls.storeAudio('bona-20261213-182051-m123456', MP3).status, 404);
}));

test('follow-up: past the privacy limit no recording is asked for, taken or played, and a stored copy goes', () => withStore(({ calls, dir, setNow }) => {
  const id = 'bona-20261213-182051-ee74ea';
  assert.equal(audioExpired(T0, T0 + 90 * 86_400_000 + 1000), false, 'a call before 14 Dec: no longer 90 days');
  assert.equal(audioExpired(T0, T0 + AUDIO_KEEP_MS - 1000), false);
  assert.equal(audioExpired(T0, T0 + AUDIO_KEEP_MS + 1000), true, 'a call before 14 Dec: two years too');
  const later = Date.parse('2026-12-20T10:00:00+03:00');
  assert.equal(audioExpired(later, later + 365 * 86_400_000 + 1000), false, 'from 14 Dec on: two years, not a year');
  assert.equal(audioExpired(later, later + AUDIO_KEEP_MS + 1000), true);
  assert.equal(audioExpired(Number.NaN, T0), false);

  assert.equal(calls.upsertPhone(record()).audio, 'wanted');
  setNow(T0 + AUDIO_KEEP_MS + 1000);
  assert.deepEqual(calls.storeAudio(id, MP3), { ok: false, status: 409, error: 'expired' }, 'a late PUT is refused');
  assert.equal(calls.upsertPhone(record()).audio, 'none', 'a late resend is told: no audio');
  assert.equal(calls.get(id).audio_status, 'expired');
  assert.equal(calls.upsertPhone(record()).audio, 'none', 'and stays so');

  // A copy stored in time, still here when a late resend comes (before the daily upkeep): it goes.
  setNow(T0);
  calls.upsertPhone(record({ call_id: 'bona-20261213-182051-aaaaaa' }));
  calls.storeAudio('bona-20261213-182051-aaaaaa', MP3);
  setNow(T0 + AUDIO_KEEP_MS + 1000);
  assert.equal(calls.audioFile('bona-20261213-182051-aaaaaa'), null, 'not played past the limit');
  assert.equal(calls.upsertPhone(record({ call_id: 'bona-20261213-182051-aaaaaa' })).audio, 'none');
  assert.equal(calls.get('bona-20261213-182051-aaaaaa').has_audio, false);
  assert.equal(fs.existsSync(path.join(dir, 'call-audio', 'bona-20261213-182051-aaaaaa.mp3')), false);

  // A call that never had audio keeps its own status (not "expired").
  setNow(T0 + AUDIO_KEEP_MS + 1000);
  calls.upsertPhone(record({ call_id: 'bona-20261213-182051-bbbbbb', audio: { status: 'missing' } }));
  assert.equal(calls.get('bona-20261213-182051-bbbbbb').audio_status, 'missing');
}));

test('follow-up: the desk\'s staff key shows who had the call (name and how), nothing else', async () => {
  const answered = parsePhoneRecord(record({ staff: { user: 'u1', name: '  Owner   Name ', extra: 'x' } }));
  assert.deepEqual(JSON.parse(answered.row.details).staff, { name: 'Owner Name', took_over: false });
  const took = parsePhoneRecord(record({ staff: { user: 'u1', name: 'Owner', spans: [{ from: 12.5, to: 40 }] } }));
  assert.deepEqual(JSON.parse(took.row.details).staff, { name: 'Owner', took_over: true });
  assert.equal(JSON.parse(parsePhoneRecord(record()).row.details).staff, undefined);
  assert.equal(JSON.parse(parsePhoneRecord(record({ staff: ['x'] })).row.details).staff, undefined);
  const { callDetailPage } = await import('../lib/dashboard/render-calls.mjs');
  const base = { call_id: 'bona-20261213-182051-ee74ea', kind: 'phone', started: T0, seconds: 50, end_reason: 'owner took over', turns: [], listings: {}, has_audio: false, audio_status: 'none' };
  assert.match(callDetailPage({ call: { ...base, details: { staff: { name: 'Owner', took_over: true } } } }), /Person on the call<\/dt><dd dir="auto"><bdi>Owner<\/bdi>: took over from the AI/);
  assert.match(callDetailPage({ call: { ...base, details: { staff: { name: '', took_over: false } } } }), /<bdi>A team member<\/bdi>: answered the call/);
  assert.doesNotMatch(callDetailPage({ call: { ...base, details: {} } }), /Person on the call/);
});

test('display: "Person on the call" keeps name, ":", action in order for Arabic and English names (the name in its own <bdi>)', async () => {
  // In the field's dir="auto" a bare Arabic name turned the whole English line right-to-left on the phone
  // ("answered the call :المالك", 14 Dec 2026). A <bdi> is skipped when dir="auto" picks the line's direction, so
  // the line's first strong letter is the English action's and it stays left-to-right; the name keeps its own.
  const { callDetailPage, personOnCall } = await import('../lib/dashboard/render-calls.mjs');
  const base = { call_id: 'bona-20261213-182051-ee74ea', kind: 'phone', started: T0, seconds: 50, end_reason: 'goodbye', turns: [], listings: {}, has_audio: false, audio_status: 'none' };
  const field = (staff) => /Person on the call<\/dt><dd dir="auto">(.*?)<\/dd>/.exec(callDetailPage({ call: { ...base, details: { staff } } }))[1];
  // Arabic, English, mixed both ways, Arabic with a digit, no name: always <bdi>name</bdi> first, then the action.
  assert.equal(field({ name: 'المالك', took_over: false }), '<bdi>المالك</bdi>: answered the call');
  assert.equal(field({ name: 'المالك', took_over: true }), '<bdi>المالك</bdi>: took over from the AI');
  assert.equal(field({ name: 'Sara Ahmed', took_over: false }), '<bdi>Sara Ahmed</bdi>: answered the call');
  assert.equal(field({ name: 'Sara Ahmed', took_over: true }), '<bdi>Sara Ahmed</bdi>: took over from the AI');
  assert.equal(field({ name: 'سارة Sara', took_over: false }), '<bdi>سارة Sara</bdi>: answered the call');
  assert.equal(field({ name: 'Sara سارة', took_over: false }), '<bdi>Sara سارة</bdi>: answered the call');
  assert.equal(field({ name: 'محمد 2', took_over: false }), '<bdi>محمد 2</bdi>: answered the call');
  assert.equal(field({ name: '', took_over: false }), '<bdi>A team member</bdi>: answered the call');
  // Outside the <bdi> there is no right-to-left letter, so dir="auto" resolves the line left-to-right.
  for (const name of ['المالك', 'سارة Sara', 'محمد 2']) {
    const outside = field({ name, took_over: false }).replace(/<bdi>.*?<\/bdi>/g, '');
    assert.doesNotMatch(outside, /[֐-ࣿיִ-﷿ﹰ-﻿]/, name);
    assert.match(outside, /^: [a-z]/, 'the first letter outside the name is the English action');
  }
  // The name is still escaped, inside its <bdi>; the helper is the one the page uses.
  assert.equal(personOnCall({ name: '<b>x</b>', took_over: false }), '<bdi>&lt;b&gt;x&lt;/b&gt;</bdi>: answered the call');
  assert.equal(personOnCall(null), '<bdi>A team member</bdi>: answered the call');
  // Review r1 C1: invisible direction controls are dropped from the shown name (an unmatched isolate initiator would
  // pair with the <bdi>'s end); a name of controls only shows as "A team member". The stored name is not touched.
  assert.equal(personOnCall({ name: '⁧المالك', took_over: true }), '<bdi>المالك</bdi>: took over from the AI');
  assert.equal(personOnCall({ name: 'Sara⁦ ‮سارة‬⁩', took_over: false }), '<bdi>Sara سارة</bdi>: answered the call');
  assert.equal(personOnCall({ name: '⁨‫⁩', took_over: false }), '<bdi>A team member</bdi>: answered the call');
  assert.equal(personOnCall({ name: '‏المالك', took_over: false }), '<bdi>‏المالك</bdi>: answered the call', 'a plain mark stays');
});

test('follow-up: retention drops calls.jsonl lines past five years, keeps the rest and lines it cannot read', () => withStore(({ calls, dir }) => {
  const file = path.join(dir, 'calls.jsonl');
  const old = { ts: new Date(T0).toISOString(), callId: 'rtc_u0_Old1', engine: 'webcall', seconds: 60, transcript: 'Visitor: old' };
  const retell = { ts: new Date(T0 - 1000).toISOString(), event: 'call_ended', callId: 'call_retell_old' };
  const fresh = { ts: new Date(T0 + 400 * 86_400_000).toISOString(), callId: 'rtc_u0_New1', engine: 'webcall', seconds: 10 };
  fs.writeFileSync(file, `${JSON.stringify(old)}\n${JSON.stringify(retell)}\nnot json\n${JSON.stringify({ callId: 'no-ts' })}\n${JSON.stringify(fresh)}\n`, { mode: 0o600 });
  assert.equal(calls.retention(T0 + 1000).lines, 0);
  const r = calls.retention(T0 + CALL_KEEP_MS + 1000);
  assert.equal(r.lines, 2);
  const after = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(after, /rtc_u0_Old1|call_retell_old/);
  assert.match(after, /not json/);
  assert.match(after, /no-ts/);
  assert.match(after, /rtc_u0_New1/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.rmSync(file);
  assert.equal(calls.retention(T0 + CALL_KEEP_MS + 1000).lines, 0, 'no file: nothing to do');
}));

test('follow-up: a recording file that cannot be deleted is counted, shown to the owner, and tried again', async () => {
  if (process.getuid?.() === 0) return;   // root deletes from a read-only folder
  await withPages(async ({ calls, postForm, get, login, dir }) => {
    calls.upsertPhone(record());
    calls.storeAudio('bona-20261213-182051-ee74ea', MP3);
    const audioDir = path.join(dir, 'call-audio');
    fs.chmodSync(audioDir, 0o500);
    try {
      const owner = await login('0500000009');
      const done = await postForm('/v1/admin/calls/bona-20261213-182051-ee74ea/delete', { _dash: '1', scope: 'call' }, { cookie: owner });
      assert.equal(done.status, 303);
      assert.equal(done.headers.get('location'), '/dashboard/calls?ok=deleted&left=1');
      assert.equal(calls.count(), 0);
      assert.equal(calls.audioFile('bona-20261213-182051-ee74ea'), null, 'nobody can open it');
      const page = await (await get('/dashboard/calls?ok=deleted&left=1', { cookie: owner })).text();
      assert.match(page, /1 recording could not be removed from the server yet/);
      const old = new Date(T0 - 2 * 3600_000);
      fs.utimesSync(path.join(audioDir, 'bona-20261213-182051-ee74ea.mp3'), old, old);
      assert.equal(calls.retention(T0 + 86_400_000).stuck, 1, 'the sweep counts what it could not delete');
    } finally {
      fs.chmodSync(audioDir, 0o700);
    }
    assert.equal(calls.retention(T0 + 86_400_000).orphans, 1, 'and deletes it the next day');
  });
});

test('follow-up: the owner\'s delete takes the write lock first (IMMEDIATE), and the page names the hidden-number limit', async () => {
  await withStore(({ db, calls }) => {
    const seen = [];
    const real = db.transaction;
    db.transaction = (fn, opts) => { seen.push(opts ?? null); return real(fn, opts); };
    calls.upsertPhone(record());
    calls.remove('bona-20261213-182051-ee74ea', { scope: 'caller' });
    db.transaction = real;
    assert.deepEqual(seen.at(-1), { immediate: true });
  });
  const { callDetailPage, callsPage } = await import('../lib/dashboard/render-calls.mjs');
  const call = { call_id: 'bona-20261213-182051-ee74ea', kind: 'phone', started: T0, seconds: 50, end_reason: 'goodbye', turns: [], details: {}, listings: {}, has_audio: false, audio_status: 'none', caller_e164: null };
  const html = callDetailPage({ call, me: { role: 'owner' } });
  assert.match(html, /Calls from a hidden number are never in “every call from this person”/);
  assert.doesNotMatch(html, /the saved client stays/, 'no client, no word about one');
  assert.doesNotMatch(callDetailPage({ call, me: { role: 'staff' } }), /hidden number are never/);
  assert.match(callsPage({ ok: 'deleted' }), /the calls and their recordings are gone/);
  assert.match(callsPage({ ok: 'deleted', left: 2 }), /2 recordings could not be removed/);
});

/* ---------------- follow-ups, review r1 fixes ---------------- */

test('review r1 (Codex C1): a recordings folder that cannot be read counts as left, and the sweep says so', () => {
  if (process.getuid?.() === 0) return;
  const dir = tmpDir();
  const db = openDb(':memory:');
  const logs = [];
  const calls = createCalls({ db, dataDir: dir, now: () => T0, log: (o) => logs.push(o) });
  const audioDir = path.join(dir, 'call-audio');
  try {
    calls.upsertPhone(record());
    calls.storeAudio('bona-20261213-182051-ee74ea', MP3);
    fs.chmodSync(audioDir, 0o000);                 // a restore that left the folder unreadable
    const out = calls.remove('bona-20261213-182051-ee74ea');
    assert.equal(out.ok, true);
    assert.equal(out.left, 1, 'not "gone"');
    const r = calls.retention(T0 + 86_400_000);
    assert.equal(r.stuck, 1);
    assert.ok(logs.some((l) => l.evt === 'calls.sweep_failed' && l.code === 'EACCES'));
    assert.doesNotMatch(JSON.stringify(logs), /500000077|call-audio/);
  } finally {
    fs.chmodSync(audioDir, 0o700);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('review r1 (Claude C1, Codex C5): past the limit the list and the call page offer no player, before the upkeep too', () => withStore(({ db, calls, setNow }) => {
  db.insertLead({ lead_id: 'LEAD-X', created: T0, updated: T0, phone_e164: '966500000077', stage: 'new' });
  calls.upsertPhone(record());
  calls.storeAudio('bona-20261213-182051-ee74ea', MP3);
  assert.equal(calls.list()[0].has_audio, true);
  assert.equal(calls.get('bona-20261213-182051-ee74ea').has_audio, true);
  setNow(T0 + AUDIO_KEEP_MS + 1000);
  assert.equal(calls.list()[0].has_audio, false);
  assert.equal(calls.get('bona-20261213-182051-ee74ea').has_audio, false);
  assert.equal(calls.forLead({ lead_id: 'LEAD-X', phone_e164: '966500000077' })[0].has_audio, false);
}));

test('review r1 (Claude C2, Codex line C2): a recording that never came is marked expired at its limit, not "on its way"', () => withStore(({ calls, setNow }) => {
  calls.upsertPhone(record());                                                     // "wanted", never sent
  calls.upsertPhone(record({ call_id: 'bona-20261213-182051-aaaaaa', audio: { status: 'pending' } }));
  calls.upsertPhone(record({ call_id: 'bona-20261213-182051-bbbbbb', audio: { status: 'failed' } }));
  calls.retention(T0 + AUDIO_KEEP_MS - 1000);
  assert.equal(calls.get('bona-20261213-182051-ee74ea').audio_status, 'ok', 'inside the limit: untouched');
  calls.retention(T0 + AUDIO_KEEP_MS + 1000);
  assert.equal(calls.get('bona-20261213-182051-ee74ea').audio_status, 'expired');
  assert.equal(calls.get('bona-20261213-182051-aaaaaa').audio_status, 'expired');
  assert.equal(calls.get('bona-20261213-182051-bbbbbb').audio_status, 'failed', 'its own status');
  // A "pending" record the PC sends past its limit (an interrupted call): no audio wanted, marked expired.
  setNow(T0 + AUDIO_KEEP_MS + 1000);
  assert.deepEqual(calls.upsertPhone(record({ call_id: 'bona-20261213-182051-cccccc', audio: { status: 'pending' } })),
    { ok: true, audio: 'none', created: true });
  assert.equal(calls.get('bona-20261213-182051-cccccc').audio_status, 'expired');
}));

test('review r2 (Codex C2, Claude C1): a file the upkeep cannot delete counts once', () => {
  if (process.getuid?.() === 0) return;
  const dir = tmpDir();
  const db = openDb(':memory:');
  const calls = createCalls({ db, dataDir: dir, now: () => T0 });
  const audioDir = path.join(dir, 'call-audio');
  try {
    calls.upsertPhone(record());
    calls.storeAudio('bona-20261213-182051-ee74ea', MP3);
    const old = new Date(T0 - 2 * 3600_000);
    fs.utimesSync(path.join(audioDir, 'bona-20261213-182051-ee74ea.mp3'), old, old);
    fs.chmodSync(audioDir, 0o500);                 // readable, not writable
    const r = calls.retention(T0 + AUDIO_KEEP_MS + 1000);
    assert.equal(r.recordings, 1);
    assert.equal(r.stuck, 1);
    assert.equal(r.orphans, 0);
  } finally {
    fs.chmodSync(audioDir, 0o700);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------- last LOW follow-ups (14 Dec 2026) ---------------- */

test('follow-up: the daily calls.jsonl pass stops at a first line inside five years, and reads the file whole otherwise', () => withStore(({ calls, dir }) => {
  const file = path.join(dir, 'calls.jsonl');
  const day = 86_400_000;
  const line = (ts, id, seconds) => JSON.stringify({ ts: new Date(ts).toISOString(), callId: id, engine: 'webcall', seconds });
  // The first line is inside the window: nothing is due, so even a later old line (out of order) waits.
  fs.writeFileSync(file, `${line(T0 + 10 * day, 'rtc_u0_New1', 5)}\n${line(T0, 'rtc_u0_Old1', 5)}\n`, { mode: 0o600 });
  const t = T0 + CALL_KEEP_MS + day;
  assert.equal(calls.retention(t).lines, 0);
  assert.match(fs.readFileSync(file, 'utf8'), /rtc_u0_Old1/);
  // An old first line: the whole file is read and every old line goes.
  fs.writeFileSync(file, `${line(T0, 'rtc_u0_Old1', 5)}\n${line(T0 + 10 * day, 'rtc_u0_New1', 5)}\n${line(T0 + day, 'rtc_u0_Old2', 5)}\n`, { mode: 0o600 });
  assert.equal(calls.retention(t).lines, 2);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /Old1|Old2/);
  // A first line that is not JSON, has no time, or is JSON null: the whole file is read.
  for (const head of ['not json', JSON.stringify({ callId: 'no-ts' }), 'null', '']) {
    fs.writeFileSync(file, `${head}\n${line(T0, 'rtc_u0_Old3', 5)}\n`, { mode: 0o600 });
    assert.equal(calls.retention(t).lines, 1, `first line ${JSON.stringify(head)}`);
  }
  // An empty file, or none: nothing to do.
  fs.writeFileSync(file, '', { mode: 0o600 });
  assert.equal(calls.retention(t).lines, 0);
  fs.rmSync(file);
  assert.equal(calls.retention(t).lines, 0);
}));

test('retention horizon: a recording whose limit is within the horizon goes now, a later one stays (one rule for every call since 22 Dec 2026)', () => withStore(({ calls, dir, setNow }) => {
  const H = 25 * 3600_000;
  const file = (id) => path.join(dir, 'call-audio', `${id}.mp3`);
  // A call before 14 Dec and one after it (both two years since 22 Dec 2026); each at 10 h and 30 h before its limit.
  const mk = (id, started) => {
    setNow(started + 120_000);                       // stored when the call was fresh
    calls.upsertPhone(record({ call_id: id, started_at: new Date(started).toISOString(), ended_at: new Date(started + 60_000).toISOString() }));
    calls.storeAudio(id, MP3);
  };
  const oldNear = 'bona-20261110-100000-aaaaa1', oldFar = 'bona-20261111-100000-aaaaa2';
  const newNear = 'bona-20261220-100000-bbbbb1', newFar = 'bona-20261221-100000-bbbbb2';
  const tOld = Date.parse('2026-12-10T00:00:00Z');
  const tNew = Date.parse('2028-12-20T00:00:00Z');                // its calls fall after 14 Dec 2026
  mk(oldNear, tOld - AUDIO_KEEP_MS + 10 * 3600_000);
  mk(oldFar, tOld - AUDIO_KEEP_MS + 30 * 3600_000);
  setNow(tOld);
  assert.equal(calls.retention(tOld, { horizonMs: 0 }).recordings, 0, 'horizon 0 is today');
  assert.equal(calls.retention(tOld).recordings, 0, 'no option is horizon 0');
  assert.equal(calls.retention(tOld, { horizonMs: H }).recordings, 1);
  assert.equal(calls.get(oldNear).audio_status, 'expired');
  assert.equal(fs.existsSync(file(oldNear)), false);
  assert.equal(fs.existsSync(file(oldFar)), true);
  assert.notEqual(calls.get(oldFar).audio_status, 'expired');
  mk(newNear, tNew - AUDIO_KEEP_MS + 10 * 3600_000);
  mk(newFar, tNew - AUDIO_KEEP_MS + 30 * 3600_000);
  setNow(tNew);
  assert.equal(calls.retention(tNew, { horizonMs: H }).recordings, 2, 'the far old one is long past, the near new one goes');
  assert.equal(fs.existsSync(file(newNear)), false);
  assert.equal(calls.get(newNear).audio_status, 'expired');
  assert.equal(fs.existsSync(file(newFar)), true);
  assert.notEqual(calls.get(newFar).audio_status, 'expired');
}));

test('retention horizon: it never reaches the calls themselves (five years) or the stray-file sweep', () => withStore(({ calls, dir }) => {
  calls.upsertPhone(record());
  calls.storeAudio('bona-20261213-182051-ee74ea', MP3);
  const stray = path.join(dir, 'call-audio', '.bona-x.1.2.tmp');
  fs.writeFileSync(stray, 'x');
  const fresh = new Date(T0 + CALL_KEEP_MS - 3600_000 - 1000);
  fs.utimesSync(stray, fresh, fresh);
  const r = calls.retention(T0 + CALL_KEEP_MS - 3600_000, { horizonMs: 25 * 3600_000 });
  assert.equal(r.rows, 0, 'the call stays a few hours before its five years');
  assert.equal(r.orphans, 0, 'a fresh temp file is not swept early');
  assert.equal(calls.count(), 1);
}));

test('upload cut-off (review r2 Codex C12): inside the early window a record wants no audio and a PUT is refused', () => {
  const dir = tmpDir();
  const db = openDb(':memory:');
  const H = 25 * 3600_000;
  let t = 0;
  const early = createCalls({ db, dataDir: dir, now: () => t, audioEarlyMs: H });
  const plain = createCalls({ db, dataDir: dir, now: () => t });
  try {
    const tOld = Date.parse('2026-12-10T00:00:00Z');
    const at = (id, started) => record({ call_id: id, started_at: new Date(started).toISOString(), ended_at: new Date(started + 60_000).toISOString() });
    const near = 'bona-20261110-100000-ccccc1', far = 'bona-20261111-100000-ccccc2';
    const nearRec = at(near, tOld - AUDIO_KEEP_MS + 10 * 3600_000);
    const farRec = at(far, tOld - AUDIO_KEEP_MS + 30 * 3600_000);
    t = tOld;
    // Without the option: today's rule (the exact limit), so the near call is still wanted.
    assert.equal(plain.upsertPhone(nearRec).audio, 'wanted');
    // With it: the near call is past the cut-off, so no audio is wanted and a PUT is refused (the PC sends none).
    assert.equal(early.upsertPhone(nearRec).audio, 'none');
    assert.equal(early.get(near).audio_status, 'expired');
    assert.deepEqual(early.storeAudio(near, MP3), { ok: false, status: 409, error: 'expired' });
    assert.equal(fs.existsSync(path.join(dir, 'call-audio', `${near}.mp3`)), false);
    // The far call is outside the window: wanted and stored as before.
    assert.equal(early.upsertPhone(farRec).audio, 'wanted');
    assert.equal(early.storeAudio(far, MP3).ok, true);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------- The Call button (2026-12-18 design §4.5): outbound calls ---------------- */

test('outbound: the record\'s direction is stored only when it says exactly "outbound"; anything else is inbound', () => {
  assert.equal(parsePhoneRecord(record({ direction: 'outbound' })).row.direction, 'outbound');
  for (const direction of ['inbound', 'Outbound', 'OUTBOUND', 'out', '', null, undefined, 1, ['outbound']]) {
    assert.equal(parsePhoneRecord(record({ direction })).row.direction, 'inbound', JSON.stringify(direction));
  }
  const { direction: _, ...noKey } = record();
  assert.equal(parsePhoneRecord(noKey).row.direction, 'inbound', 'no key at all');
  // An unanswered call we placed is not a missed call (the "Missed" list is calls to Bona nobody answered).
  assert.equal(parsePhoneRecord(record({ direction: 'outbound', end_reason: 'missed' })).row.missed, 0);
  assert.equal(parsePhoneRecord(record({ end_reason: 'missed' })).row.missed, 1, 'an inbound missed call is as before');
});

test('outbound: stored and read back with its direction; a resend keeps the recording; old inbound records unchanged', () => withStore(({ calls }) => {
  const out = record({ call_id: 'bona-20261218-101500-aa00b1', direction: 'outbound', caller: '+966500000042', end_reason: 'customer hung up',
    staff: { user: 'u1', name: 'Owner', spans: [] }, summary: 'Outbound call, 1 min 00 s, Arabic, ended: customer hung up.' });
  assert.equal(calls.upsertPhone(out).ok, true);
  assert.equal(calls.upsertPhone(record()).ok, true);
  assert.equal(calls.get('bona-20261218-101500-aa00b1').direction, 'outbound');
  assert.equal(calls.get('bona-20261213-182051-ee74ea').direction, 'inbound');
  assert.deepEqual(calls.list({ show: 'all' }).map((c) => [c.call_id, c.direction]).sort(), [
    ['bona-20261213-182051-ee74ea', 'inbound'], ['bona-20261218-101500-aa00b1', 'outbound']]);
  assert.equal(calls.forLead({ lead_id: 'LEAD-x', phone_e164: '966500000042' })[0].direction, 'outbound');
  // A landline lead kept in the domestic form sees the calls the PC records in the 966 form (PR 179 review r2).
  calls.upsertPhone(record({ call_id: 'bona-20261218-111500-aa00b2', direction: 'outbound', caller: '+966110000001', end_reason: 'customer hung up' }));
  assert.deepEqual(calls.forLead({ lead_id: 'LEAD-land', phone_e164: '0110000001' }).map((c) => c.call_id), ['bona-20261218-111500-aa00b2']);
  assert.deepEqual(calls.forLead({ lead_id: 'LEAD-land', phone_e164: '0120000001' }), [], 'another landline: none');
  assert.ok(calls.storeAudio('bona-20261218-101500-aa00b1', MP3).ok);
  assert.equal(calls.upsertPhone(out).ok, true, 'a resend');
  const again = calls.get('bona-20261218-101500-aa00b1');
  assert.deepEqual([again.direction, again.has_audio, again.audio_status], ['outbound', true, 'stored']);
  // A resend that (wrongly) drops the key goes back to inbound: the record is the truth, as for every other field.
  assert.equal(calls.upsertPhone({ ...out, direction: undefined }).ok, true);
  assert.equal(calls.get('bona-20261218-101500-aa00b1').direction, 'inbound');
  calls.addWeb({ callId: 'rtc_dialtest1', startedAt: T0, seconds: 30, locale: 'en' });
  assert.equal(calls.get('rtc_dialtest1').direction, 'inbound', 'a website call is a call to Bona');
}));
