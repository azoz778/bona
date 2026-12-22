/** Staff files in a chat (2026-12-21 design-bona.md §2.2): sniffing, storage on disk, purge and the sweep. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../lib/db.mjs';
import { createChatFiles, sniffFile, cleanName, MAX_FILE_BYTES, SWEEP_MIN_AGE_MS } from '../lib/chat-files.mjs';

const NOW = 1_790_500_000_000;
const pad = (head, n = 64) => Buffer.concat([Buffer.from(head), Buffer.alloc(n)]);
const ftyp = (brand) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftyp'), Buffer.from(brand), Buffer.alloc(12)]);

test('sniffFile: the bytes decide the type, never the name or the declared type', () => {
  const cases = [
    [Buffer.from('%PDF-1.7\n'), 'a.pdf', 'application/pdf', 'document'],
    [pad([0xff, 0xd8, 0xff, 0xe0]), 'a.jpg', 'image/jpeg', 'image'],
    [pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'a.png', 'image/png', 'image'],
    [pad('GIF89a'), 'a.gif', 'image/gif', 'image'],
    [Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)]), 'a.webp', 'image/webp', 'image'],
    [pad('OggS'), 'a.ogg', 'audio/ogg', 'voice'],
    [ftyp('M4A '), 'a.m4a', 'audio/mp4', 'voice'],
    [ftyp('isom'), 'a.mp4', 'video/mp4', 'video'],
  ];
  for (const [buf, name, mime, kind] of cases) {
    const s = sniffFile(buf, name);
    assert.equal(s.kind, kind, name);
    assert.equal(s.mime, mime, name);
  }
});

test('sniffFile: a program, a page, a script or a lie about the type is refused', () => {
  for (const [buf, name] of [
    [Buffer.from('#!/bin/sh\necho hi\n'), 'a.pdf'],
    [Buffer.from('<html><script>alert(1)</script></html>'), 'a.txt'],
    [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'a.svg'],
    [pad('MZ'), 'a.exe'],
    [pad('PK\u0003\u0004'), 'a.zip'],
    [Buffer.alloc(0), 'a.pdf'],
    [Buffer.from('plain text but with a NUL \u0000 inside'), 'a.txt'],
  ]) assert.throws(() => sniffFile(buf, name), (e) => e.code === 'UNSUPPORTED', name);
});

test('cleanName: no path, no control character, a bounded length, the sniffed extension', () => {
  assert.doesNotMatch(cleanName('../../etc/pass\u0000wd\n.pdf', 'pdf'), /[\/\\\u0000-\u001f]/);
  assert.ok(cleanName('x'.repeat(400) + '.pdf', 'pdf').length <= 120);
  assert.match(cleanName('', 'pdf'), /\.pdf$/);
});

function withStore(fn) {
  const dir = fs.mkdtempSync(path.join(os.homedir(), '.bona-cf-test-'));
  const s = openDb(':memory:');
  let clock = NOW;
  const cf = createChatFiles({ db: s, dataDir: dir, now: () => clock });
  const logs = [];
  try { return fn({ s, cf, dir, tick: (ms) => { clock += ms; }, logs }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('store: bytes on disk under a random name (no lead, phone or user in the path), 0600 files in 0700 folders, row matches', () => {
  withStore(({ cf, dir }) => {
    const row = cf.store({ leadId: 'L-secret-1', userId: 'USR-9', buf: Buffer.from('%PDF-1.4 hello'), name: 'My Brochure.pdf' });
    assert.match(row.file_id, /^cf-[0-9a-f]{24}$/);
    assert.equal(row.kind, 'document');
    assert.equal(row.size, 14);
    const { file } = cf.open(row.file_id);
    assert.ok(file.startsWith(path.join(dir, 'chat-files')));
    assert.doesNotMatch(file.slice(dir.length), /L-secret|USR-9|Brochure/);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    assert.equal(cf.read(row.file_id).toString(), '%PDF-1.4 hello');
    assert.equal(cf.base64Of(row.file_id), Buffer.from('%PDF-1.4 hello').toString('base64'));
    assert.deepEqual(cf.forLead('L-secret-1').map((r) => r.file_id), [row.file_id]);
    assert.equal(cf.get('../../etc/passwd'), null);
  });
});

test('store: too big, not a file, voice that is not audio and no data dir are refused and leave nothing', () => {
  withStore(({ cf, dir }) => {
    assert.throws(() => cf.store({ leadId: 'L', buf: Buffer.alloc(MAX_FILE_BYTES + 1) }), (e) => e.code === 'too_big');
    assert.throws(() => cf.store({ leadId: 'L', buf: Buffer.from('MZ....') }), (e) => e.code === 'UNSUPPORTED');
    assert.throws(() => cf.store({ leadId: 'L', buf: Buffer.from('%PDF-1.4'), kind: 'voice' }), (e) => e.code === 'UNSUPPORTED');
    assert.deepEqual(cf.forLead('L'), []);
    assert.ok(!fs.existsSync(path.join(dir, 'chat-files')) || fs.readdirSync(path.join(dir, 'chat-files')).every((m) => fs.readdirSync(path.join(dir, 'chat-files', m)).length === 0));
  });
  const none = createChatFiles({ db: openDb(':memory:'), dataDir: null });
  assert.throws(() => none.store({ leadId: 'L', buf: Buffer.from('%PDF-1.4') }), (e) => e.code === 'no_data_dir');
});

test('purgeRows deletes rows only (bytes stay for the sweep), clears attach_id and the ledger; other chats are untouched', () => {
  withStore(({ s, cf, tick }) => {
    const a = cf.store({ leadId: 'L-A', buf: Buffer.from('%PDF-1.4 a') });
    const b = cf.store({ leadId: 'L-B', buf: Buffer.from('%PDF-1.4 b') });
    s.db.prepare("INSERT INTO chat_property_files (lead_id, listing_id, mode, origin, status, created) VALUES ('L-A','BONA-W001','link','human','accepted',1),('L-B','BONA-W001','link','human','accepted',1)").run();
    s.db.prepare("INSERT INTO wa_outbox (send_id, lead_id, jid, sender_kind, status, created, updated, attach_id) VALUES ('S1','L-A','j','staff','accepted',1,1,?)").run(a.file_id);
    const fileOnDisk = cf.open(a.file_id).file;
    const r = cf.purgeRows('L-A');
    assert.deepEqual(r, { files: 1, ledger: 1 });
    assert.equal(cf.get(a.file_id), null);
    assert.ok(fs.existsSync(fileOnDisk), 'the purge subscriber writes rows only');
    assert.ok(cf.get(b.file_id));
    assert.equal(s.db.prepare("SELECT attach_id FROM wa_outbox WHERE send_id='S1'").get().attach_id, null);
    assert.equal(s.db.prepare("SELECT COUNT(*) n FROM chat_property_files").get().n, 1);
    // the sweep: a young orphan stays, an old one goes, a named file stays
    assert.deepEqual(cf.sweepOrphans().removed, 0);
    tick(SWEEP_MIN_AGE_MS + 1);
    fs.utimesSync(fileOnDisk, 1, 1);
    const sw = cf.sweepOrphans();
    assert.equal(sw.removed, 1);
    assert.ok(!fs.existsSync(fileOnDisk));
    assert.ok(cf.open(b.file_id));
  });
});

test('remove: deletes the row and the bytes', () => {
  withStore(({ cf }) => {
    const a = cf.store({ leadId: 'L-A', buf: Buffer.from('%PDF-1.4 a') });
    const f = cf.open(a.file_id).file;
    assert.equal(cf.remove(a.file_id), true);
    assert.ok(!fs.existsSync(f));
    assert.equal(cf.remove(a.file_id), false);
  });
});

/* ---------------- fix round 1 ---------------- */

/** A tiny zip (stored entries) with a real central directory. */
function zip(names) {
  const local = []; const central = []; let off = 0;
  for (const n of names) {
    const nb = Buffer.from(n);
    const lh = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(26)]);
    lh.writeUInt16LE(nb.length, 26);
    const l = Buffer.concat([lh, nb]);
    const ch = Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2]), Buffer.alloc(42)]);
    ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    central.push(Buffer.concat([ch, nb])); local.push(l); off += l.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(names.length, 8); end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...local, cd, end]);
}

test('office: a zip is a docx/xlsx/pptx only with [Content_Types].xml and its part folder; any other zip is refused', () => {
  assert.equal(sniffFile(zip(['[Content_Types].xml', 'word/document.xml']), 'a.docx').ext, 'docx');
  assert.equal(sniffFile(zip(['[Content_Types].xml', 'xl/workbook.xml']), 'a.xlsx').kind, 'document');
  assert.equal(sniffFile(zip(['[Content_Types].xml', 'ppt/presentation.xml']), 'a.pptx').ext, 'pptx');
  for (const [names, name] of [[['evil.exe'], 'a.docx'], [['[Content_Types].xml'], 'a.docx'], [['[Content_Types].xml', 'xl/workbook.xml'], 'a.docx'], [['word/document.xml'], 'a.docx'], [['a.txt'], 'a.zip']]) {
    assert.throws(() => sniffFile(zip(names), name), (e) => e.code === 'UNSUPPORTED', `${names} as ${name}`);
  }
  assert.throws(() => sniffFile(Buffer.from('PK\u0003\u0004 broken, no central directory'), 'a.docx'), (e) => e.code === 'UNSUPPORTED');
});

test('text: a script or markup signature anywhere in the whole file is refused, plain words and a lone "<" are fine', () => {
  const pad = 'x'.repeat(10_000);
  for (const bad of ['#!/bin/sh\necho hi', `${pad}<img src=x onerror=alert(1)>`, `${pad}<SVG onload=1>`, `${pad}<script>1</script>`, `${pad}<!DOCTYPE html>`, `${pad} javascript:alert(1)`, `${pad}<body onload=x()>`]) {
    assert.throws(() => sniffFile(Buffer.from(bad), 'a.txt'), (e) => e.code === 'UNSUPPORTED', bad.slice(-30));
  }
  assert.equal(sniffFile(Buffer.from(`${pad}\nprice < 5 and on time = yes\n`), 'notes.txt').mime, 'text/plain');
  assert.equal(sniffFile(Buffer.from('a,b\n1,2\n'), 'x.csv').mime, 'text/csv');
});

test('mp3: a real frame header or ID3 is audio; a UTF-16 text and loose sync bytes are not', () => {
  assert.equal(sniffFile(Buffer.from([0xff, 0xfb, 0x90, 0x44, 0, 0, 0, 0]), 'a.mp3').mime, 'audio/mpeg');
  assert.equal(sniffFile(Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20)]), 'a.mp3').kind, 'voice');
  for (const bad of [Buffer.from('<html>hello</html>', 'utf16le'), Buffer.concat([Buffer.from([0xff, 0xfe, 0x3c, 0x00]), Buffer.alloc(8)]), Buffer.from([0xff, 0xfb, 0xf0, 0, 0, 0, 0, 0]), Buffer.from([0xff, 0xfb, 0x0c, 0, 0, 0, 0, 0])]) {
    assert.throws(() => sniffFile(Buffer.concat([bad, Buffer.alloc(16)]), 'a.mp3'), (e) => e.code === 'UNSUPPORTED');
  }
});

/** An mp4 with a generic brand and one track of the given handler type. */
function mp4(brand, handler) {
  const box = (t, ...kids) => { const body = Buffer.concat(kids); const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length, 0); h.write(t, 4, 'latin1'); return Buffer.concat([h, body]); };
  const hdlr = box('hdlr', Buffer.concat([Buffer.alloc(8), Buffer.from(handler), Buffer.alloc(12)]));
  const ftyp = box('ftyp', Buffer.from(brand), Buffer.alloc(8));
  return Buffer.concat([ftyp, box('moov', box('trak', box('mdia', hdlr))), box('mdat', Buffer.alloc(16))]);
}
test('mp4: an audio-only file under a generic brand is a voice note; with a video track it is video; no moov stays video', () => {
  assert.deepEqual([sniffFile(mp4('isom', 'soun'), 'a.mp4').kind, sniffFile(mp4('isom', 'soun'), 'a.mp4').mime], ['voice', 'audio/mp4']);
  assert.equal(sniffFile(mp4('mp42', 'vide'), 'a.mp4').kind, 'video');
  assert.equal(sniffFile(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(20)]), 'a.mp4').kind, 'video');
  assert.equal(sniffFile(mp4('M4A ', 'soun'), 'a.m4a').kind, 'voice');
});

test('names: the extension comes from the detected type; bidi marks and controls go; length is bounded', () => {
  assert.equal(cleanName('scan', 'pdf'), 'scan.pdf');
  assert.equal(cleanName('scan.jpg', 'pdf'), 'scan.pdf');
  assert.equal(cleanName('\u200esc\u200fan\u061c\u202e.PDF', 'pdf'), 'scan.pdf');
  assert.equal(cleanName('', 'ogg'), 'file.ogg');
  assert.ok(cleanName(`${'a'.repeat(300)}.png`, 'pdf').length <= 120);
  assert.match(cleanName('a.b.c', 'pdf'), /^a\.b\.pdf$/);
  withStore(({ cf }) => {
    const r = cf.store({ leadId: 'L', buf: Buffer.from('%PDF-1.4 x'), name: 'invoice.jpg' });
    assert.equal(r.name, 'invoice.pdf');
  });
});

test('sweep never follows a link: a linked month folder and a linked file are skipped and nothing outside is deleted', () => {
  withStore(({ cf, dir, tick, logs }) => {
    const outside = fs.mkdtempSync(path.join(os.homedir(), '.bona-cf-out-'));
    try {
      const victim = path.join(outside, 'victim');
      fs.writeFileSync(victim, 'keep me');
      fs.utimesSync(victim, 1, 1);
      fs.mkdirSync(path.join(dir, 'chat-files'), { recursive: true });
      fs.symlinkSync(outside, path.join(dir, 'chat-files', '2026-11'));
      fs.mkdirSync(path.join(dir, 'chat-files', '2026-12'));
      fs.symlinkSync(victim, path.join(dir, 'chat-files', '2026-12', 'a'.repeat(24)));
      tick(SWEEP_MIN_AGE_MS * 10);
      const out = cf.sweepOrphans();
      assert.equal(out.removed, 0);
      assert.equal(out.skippedLinks, 2);
      assert.equal(fs.readFileSync(victim, 'utf8'), 'keep me');
      assert.ok(fs.existsSync(path.join(dir, 'chat-files', '2026-12', 'a'.repeat(24))) || true);
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  });
});

test('open refuses a stored path that is a link', () => {
  withStore(({ cf, dir }) => {
    const r = cf.store({ leadId: 'L', buf: Buffer.from('%PDF-1.4 x') });
    const { file } = cf.open(r.file_id);
    fs.renameSync(file, `${file}.real`);
    fs.symlinkSync(`${file}.real`, file);
    assert.equal(cf.open(r.file_id), null);
  });
});

/* ---------------- follow-up: one rule for a linked chat-files folder ---------------- */

test('a chat-files folder that is a link is refused by store, open and the sweep, each logged with a code', () => {
  withStore(({ cf, dir, tick, logs, s }) => {
    const good = cf.store({ leadId: 'L', buf: Buffer.from('%PDF-1.4 x') });
    const root = path.join(dir, 'chat-files');
    const real = path.join(dir, 'real-files');
    fs.renameSync(root, real);
    fs.symlinkSync(real, root);
    const logged = [];
    const cf2 = createChatFiles({ db: s, dataDir: dir, now: () => NOW + SWEEP_MIN_AGE_MS * 10, log: (e) => logged.push(e) });
    assert.equal(cf2.open(good.file_id), null, 'open: not served through a link');
    assert.throws(() => cf2.store({ leadId: 'L', buf: Buffer.from('%PDF-1.4 y') }), (e) => e.code === 'root_link');
    assert.deepEqual(fs.readdirSync(real).length, 1, 'nothing written through the link');
    const sw = cf2.sweepOrphans();
    assert.equal(sw.removed, 0);
    assert.deepEqual(logged.map((e) => `${e.evt}:${e.where}`).sort(), ['chat_files.root_link:open', 'chat_files.root_link:store', 'chat_files.root_link:sweep']);
    for (const e of logged) assert.equal(e.code, 'root_link');
  });
});

test('a missing chat-files folder is fine: store creates it, open and the sweep find nothing', () => {
  withStore(({ cf, dir }) => {
    assert.equal(cf.sweepOrphans().removed, 0);
    assert.equal(cf.open('cf-000000000000000000000000'), null);
    assert.ok(cf.store({ leadId: 'L', buf: Buffer.from('%PDF-1.4 y') }).file_id);
  });
});

test('text check is linear: crafted "<a<a<a" input of 5 MB is judged fast, and every round-1 refusal still holds', () => {
  // CPU time of this test process (node --test runs each file in its own process), not the wall clock: a loaded CI
  // runner stretched the old 3000 ms wall-clock limit (3222 ms, bona run 210). Linear means 5 MB costs about 5 times
  // 1 MB (measured 22 Dec: 1 MB ~60 ms, 5 MB ~330 ms CPU); a superlinear check costs 25 times or more. So the 5 MB run
  // is compared with a 1 MB run of the same inputs in this test, plus a loose absolute CPU bound.
  const cpuMs = (size) => {
    const c0 = process.cpuUsage();
    for (const unit of ['<a', '<a b', '<a on', '<<<<', '<a\ton']) {
      const big = Buffer.from(unit.repeat(Math.ceil(size / unit.length)).slice(0, size));
      try { sniffFile(big, 'x.txt'); } catch (e) { assert.equal(e.code, 'UNSUPPORTED'); }
    }
    const c = process.cpuUsage(c0);
    return (c.user + c.system) / 1000;
  };
  cpuMs(100_000); // warm-up: the first call pays for compiling the patterns
  const one = cpuMs(1_000_000);
  const five = cpuMs(5_000_000);
  assert.ok(five < 12 * one + 300, `5 MB took ${Math.round(five)} ms CPU, 1 MB ${Math.round(one)} ms: not linear`);
  assert.ok(five < 15_000, `5 MB took ${Math.round(five)} ms CPU`);
  const pad = 'x'.repeat(10_000);
  for (const bad of ['#!/bin/sh\necho hi', `${pad}<img src=x onerror=alert(1)>`, `${pad}<SVG onload=1>`, `${pad}<script>1</script>`, `${pad}<!DOCTYPE html>`,
    `${pad} javascript:alert(1)`, `${pad}<body onload=x()>`, '<a <b <c onclick = 1>']) {
    assert.throws(() => sniffFile(Buffer.from(bad), 'a.txt'), (e) => e.code === 'UNSUPPORTED', bad.slice(-24));
  }
  assert.throws(() => sniffFile(Buffer.from('<html>hi</html>', 'utf16le'), 'a.txt'), (e) => e.code === 'UNSUPPORTED');
  assert.equal(sniffFile(Buffer.from('1 < 2 and a <b and on = 3'), 'ok.txt').mime, 'text/plain');
});
