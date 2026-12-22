/** The upload handler on its own, with stand-ins for everything around it (2026-12-21 PR-2, fix round 1): one transcode at a time,
 *  a cut body stores nothing, the buffer is dropped once stored. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createAttachHandlers, MAX_TRANSCODING } from '../lib/dashboard/inbox-attach-routes.mjs';

const OGG_WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(100, 1)]);

function rig({ transcode, bodyOf = (b) => b, claimed } = {}) {
  const stored = [];
  const answers = [];
  const deps = {
    team: { repliesEnabled: () => true, sendingEnabled: () => true },
    inbox: { getOutbox: () => null, revision: () => 7 },
    sender: { replyMedia: async (a) => ({ ok: true, status: 'accepted', sendId: a.sendId, keyId: 'K' }) },
    chatFiles: {
      store: ({ buf, name }) => { stored.push(buf.length); return { file_id: `cf-${'0'.repeat(23)}${stored.length}`, kind: 'voice', mime: 'audio/ogg', name, size: buf.length }; },
      get: (id) => ({ file_id: id, kind: 'voice', mime: 'audio/ogg', name: 'v.ogg', size: 1 }),
      remove: () => true, base64Of: () => 'AAAA',
    },
    db: { getLead: () => ({ lead_id: 'L' }) },
    openChat: () => true, currentUser: () => ({ user_id: 'U' }), hasMarker: () => true,
    sendJson: (res, status, payload) => answers.push({ status, payload }),
    transcode,
  };
  const h = createAttachHandlers(deps);
  const call = async (n, { body = OGG_WEBM, kind = 'voice', id } = {}) => {
    const data = bodyOf(body);
    const req = Readable.from([data]);
    req.headers = {
      'x-bona-send-id': id ?? `unitsend${String(n).padStart(8, '0')}abcdefgh`, 'x-bona-seen-rev': '7', 'x-bona-kind': kind,
      'content-length': String(claimed ?? body.length), 'x-bona-file-name': 'r.webm',
    };
    req.complete = true;
    await h.attach({ req, res: {}, me: { user_id: 'U' } }, 'L');
  };
  return { call, stored, answers };
}

test('one ffmpeg at a time: three voice notes at once never overlap in the transcoder', async () => {
  let running = 0;
  let peak = 0;
  const transcode = async () => { running += 1; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 15)); running -= 1; return Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24), Buffer.from('OpusHead'), Buffer.alloc(40)]); };
  const r = rig({ transcode });
  await Promise.all([r.call(1), r.call(2), r.call(3)]);
  assert.equal(peak, 1);
  assert.equal(r.stored.length, 3);
  assert.deepEqual(r.answers.map((a) => a.status), [200, 200, 200]);
});

test('F6: at most 3 voice conversions wait or run at once; the fourth is answered busy (with a retry time) and nothing is stored for it', async () => {
  assert.equal(MAX_TRANSCODING, 3);
  let release; const gate = new Promise((r) => { release = r; });
  let started = 0;
  const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24), Buffer.from('OpusHead'), Buffer.alloc(40)]);
  const transcode = async () => { started += 1; await gate; return OGG; };
  const r = rig({ transcode });
  const three = Promise.all([r.call(1), r.call(2), r.call(3)]);
  await new Promise((res) => setTimeout(res, 30)); // all three have read their body; one runs, two wait
  assert.equal(started, 1);
  await r.call(4);
  assert.equal(r.answers.length, 1, 'only the fourth has answered');
  assert.equal(r.answers[0].status, 429);
  assert.equal(r.answers[0].payload.error, 'busy');
  assert.equal(r.answers[0].payload.retry_after_s, 3);
  assert.equal(r.stored.length, 0);
  release();
  await three;
  assert.deepEqual(r.answers.slice(1).map((a) => a.status), [200, 200, 200]);
  // the count goes back down: a fifth call now goes through
  await r.call(5);
  assert.equal(r.answers.at(-1).status, 200);
});

test('a transcoder that fails does not hold up the next voice note', async () => {
  let n = 0;
  const transcode = async () => { n += 1; if (n === 1) throw Object.assign(new Error('x'), { code: 'FFMPEG_FAILED' }); return Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24), Buffer.from('OpusHead'), Buffer.alloc(40)]); };
  const r = rig({ transcode });
  await Promise.all([r.call(1), r.call(2)]);
  assert.deepEqual(r.answers.map((a) => a.status).sort(), [200, 415]);
});

test('a body shorter than its Content-Length (the stream ended early) stores nothing and sends nothing', async () => {
  const r = rig({ transcode: async () => assert.fail('no'), claimed: OGG_WEBM.length + 50 });
  await r.call(1);
  assert.equal(r.answers[0].status, 400);
  assert.equal(r.answers[0].payload.error, 'upload_aborted');
  assert.equal(r.stored.length, 0);
});

/* ---------------- the upkeep sweep of uploads nobody sent (G4) ---------------- */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../lib/db.mjs';
import { createChatFiles } from '../lib/chat-files.mjs';
import { createInboxStore } from '../lib/inbox/store.mjs';
import { sweepUnsentAttach, PENDING_TTL_MS, SWEEP_MARGIN_MS } from '../lib/dashboard/inbox-attach-routes.mjs';

test('sweepUnsentAttach: an old upload no send row names goes (row and bytes); a named one, a young one and a foreign one stay', () => {
  const dir = fs.mkdtempSync(path.join(os.homedir(), '.bona-sweep-test-'));
  try {
    let t = 1_790_500_000_000;
    const db = openDb(':memory:');
    const files = createChatFiles({ db, dataDir: dir, now: () => t });
    const inbox = createInboxStore(db, { now: () => t });
    const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(100, 32)]);
    const mk = (meta) => files.store({ leadId: 'L1', userId: 'U1', buf: PDF, name: 'a.pdf', meta });
    const named = mk({ source: 'dashboard' });
    inbox.insertOutbox({ send_id: 'send-named-0000000000', lead_id: 'L1', jid: '966500000077@s.whatsapp.net', text: null, user_id: 'U1', sender_kind: 'staff', status: 'uncertain', attach_id: named.file_id, staff_media: 'document' });
    const orphan = mk({ source: 'dashboard' });
    const foreign = mk({ source: 'something-else' });
    t += PENDING_TTL_MS + SWEEP_MARGIN_MS - 1000;
    const young = mk({ source: 'dashboard' });
    t += 2000; // orphan, named and foreign are now older than the window + margin; young is not
    const out = sweepUnsentAttach({ db, chatFiles: files, now: () => t });
    assert.deepEqual(out, { removed: 1 });
    assert.equal(files.get(orphan.file_id), null);
    assert.equal(fs.existsSync(path.join(dir, 'chat-files', orphan.rel_path)), false);
    for (const keep of [named, foreign, young]) assert.ok(files.get(keep.file_id), keep.file_id);
    assert.deepEqual(sweepUnsentAttach({ db, chatFiles: files, now: () => t }), { removed: 0 });
    // A broken store never throws out of the upkeep.
    assert.deepEqual(sweepUnsentAttach({ db: { db: null }, chatFiles: files }), { removed: 0 });
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F5: the sweep leaves a file alone for the retry window + 5 minutes, so a retry in the last seconds of its window never meets the upkeep', () => {
  const dir = fs.mkdtempSync(path.join(os.homedir(), '.bona-sweep-test-'));
  try {
    let t = 1_790_500_000_000;
    const db = openDb(':memory:');
    const files = createChatFiles({ db, dataDir: dir, now: () => t });
    const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(100, 32)]);
    const f = files.store({ leadId: 'L1', userId: 'U1', buf: PDF, name: 'a.pdf', meta: { source: 'dashboard' } });
    t += PENDING_TTL_MS + 1000; // past the in-memory retry window
    assert.deepEqual(sweepUnsentAttach({ db, chatFiles: files, now: () => t }), { removed: 0 });
    assert.ok(files.get(f.file_id));
    t += SWEEP_MARGIN_MS;
    assert.deepEqual(sweepUnsentAttach({ db, chatFiles: files, now: () => t }), { removed: 1 });
    // a shorter window (cfg.attachPendingMs) moves the sweep with it
    const g = files.store({ leadId: 'L1', userId: 'U1', buf: PDF, name: 'b.pdf', meta: { source: 'dashboard' } });
    t += 61_000;
    assert.deepEqual(sweepUnsentAttach({ db, chatFiles: files, now: () => t, olderThanMs: 60_000 }), { removed: 0 });
    t += SWEEP_MARGIN_MS;
    assert.deepEqual(sweepUnsentAttach({ db, chatFiles: files, now: () => t, olderThanMs: 60_000 }), { removed: 1 });
    assert.equal(files.get(g.file_id), null);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
