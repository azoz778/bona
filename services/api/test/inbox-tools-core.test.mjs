/** The pure rules of the inbox's Attach / Voice script (lib/dashboard/assets/inbox-tools.js): loaded in a bare context, no page. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../lib/dashboard/assets/inbox-tools.js');
const SRC = fs.readFileSync(FILE, 'utf8');
function load() {
  const sandbox = { module: { exports: {} }, crypto: globalThis.crypto, Uint8Array };
  vm.runInNewContext(SRC, sandbox, { filename: 'inbox-tools.js' });
  return sandbox.module.exports;
}
const core = load();
/** The script runs in its own context: compare plain data, not objects of another realm. */
const run = async (...a) => JSON.parse(JSON.stringify(await core.sendItem(...a)));

test('the script loads with no page and exposes the rules; with no document it does nothing else', () => {
  assert.equal(typeof core.sendItem, 'function');
  assert.equal(core.MAX_BYTES, 25 * 1024 * 1024);
  assert.equal(core.MAX_FILES, 6);
  assert.equal(core.MAX_CAPTION, 500);
});

test('checkFile: size and type words match the server; an empty file, a script and a page are refused before any upload', () => {
  assert.equal(core.checkFile({ name: 'a.pdf', size: 10 }, 'file'), null);
  assert.equal(core.checkFile({ name: 'a.JPG', size: 10 }, 'file'), null);
  assert.equal(core.checkFile({ name: 'a.pdf', size: core.MAX_BYTES + 1 }, 'file'), 'File too large (max 25 MB).');
  assert.equal(core.checkFile({ name: 'a.pdf', size: core.MAX_BYTES }, 'file'), null);
  assert.equal(core.checkFile({ name: 'a.pdf', size: 0 }, 'file'), 'The file is empty.');
  for (const n of ['a.svg', 'a.html', 'a.js', 'a.exe', 'a', 'a.sh', 'a.pdf.exe']) assert.equal(core.checkFile({ name: n, size: 5 }, 'file'), 'This file type cannot be sent.', n);
  assert.equal(core.checkFile({ name: 'whatever', size: 5 }, 'voice'), null, 'a recording has no real name');
  assert.equal(core.checkFile(null, 'file'), 'This file type cannot be sent.');
});

test('newSendId: 24 characters the server accepts, different every time', () => {
  const ids = new Set();
  for (let i = 0; i < 200; i += 1) {
    const id = core.newSendId();
    assert.match(id, /^[A-Za-z0-9_-]{24}$/);
    ids.add(id);
  }
  assert.equal(ids.size, 200);
});

test('headersFor: the marker, the send id, the revision, the encoded name and caption; a voice note has its kind and no caption', () => {
  const h = core.headersFor({ sendId: 'S'.repeat(24), name: 'عرض سعر.pdf', caption: 'مرحبا & hello', kind: 'file' }, 42);
  assert.equal(h['X-Bona-Dash'], '1');
  assert.equal(h['X-Bona-Send-Id'], 'S'.repeat(24));
  assert.equal(h['X-Bona-Seen-Rev'], '42');
  assert.equal(decodeURIComponent(h['X-Bona-File-Name']), 'عرض سعر.pdf');
  assert.equal(decodeURIComponent(h['X-Bona-Caption']), 'مرحبا & hello');
  assert.ok(!('X-Bona-Kind' in h));
  assert.doesNotMatch(Object.values(h).join(''), /[^\x20-\x7e]/, 'headers are plain ASCII');
  const v = core.headersFor({ sendId: 'S'.repeat(24), name: 'voice-note.webm', caption: 'x', kind: 'voice', duration: 7.4 }, 1);
  assert.equal(v['X-Bona-Kind'], 'voice');
  assert.equal(v['X-Bona-Duration'], '7');
  assert.ok(!('X-Bona-Caption' in v));
  assert.equal(decodeURIComponent(core.headersFor({ sendId: 'S'.repeat(24), name: 'n'.repeat(300), kind: 'file' }, 1)['X-Bona-File-Name']).length, 120);
});

test('decide: each answer of the server has one outcome', () => {
  const d = core.decide;
  assert.equal(d(200, { ok: true }, 1).kind, 'done');
  assert.equal(d(202, { error: 'send_uncertain', message: 'm' }, 1).kind, 'uncertain');
  assert.deepEqual([d(429, { error: 'busy', retry_after_s: 3 }, 1).kind, d(429, { error: 'busy', retry_after_s: 3 }, 1).waitMs], ['retry_same', 3000]);
  assert.equal(d(429, { error: 'busy' }, 6).kind, 'fail');
  assert.equal(d(429, { error: 'busy' }, 6).keepId, true);
  assert.equal(d(429, { error: 'attach_rate_limited', retry_after_s: 30 }, 1).waitMs, 30000);
  assert.equal(d(429, { error: 'whatsapp_limit', retry_after_s: 30 }, 1).kind, 'retry_new');
  assert.equal(d(429, { error: 'whatsapp_limit', retry_after_s: 0 }, 1).kind, 'fail', 'the day is full: no waiting');
  assert.equal(d(409, { error: 'stale' }, 1).kind, 'stale');
  for (const e of ['lid_only', 'not_found', 'replies_off', 'sending_disabled']) assert.equal(d(409, { error: e }, 1).kind, 'stop', e);
  assert.equal(d(429, { error: 'in_progress', retry_after_s: 3 }, 1).kind, 'retry_same');
  assert.equal(d(429, { error: 'in_progress' }, 6).keepId, true);
  assert.equal(d(401, { error: 'unauthorised' }, 1).kind, 'stop');
  for (const [s, e] of [[415, 'file_type'], [413, 'file_too_big'], [503, 'send_failed'], [503, 'voice_unavailable']]) assert.equal(d(s, { error: e }, 1).kind, 'fail', e);
  // Not a definite answer of ours: a lost answer, never a refusal.
  for (const [st, b] of [[500, null], [502, null], [503, null], [504, '<html>bad gateway</html>'], [524, null], [200, null], [400, {}], [503, { error: 'something_new' }], [403, { error: 'cloudflare' }], [200, { ok: false }], [202, { ok: false }]]) {
    assert.equal(d(st, b, 1).kind, 'lost', `${st} ${JSON.stringify(b)}`);
  }
});

function harness(script) {
  const log = [];
  const states = [];
  const io = {
    async upload(item, headers) { log.push({ sendId: headers['X-Bona-Send-Id'], rev: headers['X-Bona-Seen-Rev'] }); const r = script.shift(); if (r instanceof Error) throw r; return r; },
    sleep: async (ms) => { log.push({ sleep: ms }); },
    onState: (item, state, text) => states.push([state, text]),
  };
  return { log, states, io };
}
const item = () => ({ sendId: 'A'.repeat(24), name: 'a.pdf', kind: 'file', caption: '', file: { size: 1 } });

test('sendItem: a sent file ends "sent" and moves the revision on to the next file', async () => {
  const h = harness([{ status: 200, body: { ok: true, rev: 8 } }]);
  const ctx = { rev: 7 };
  assert.deepEqual(await run(item(), ctx, h.io), { state: 'sent' });
  assert.equal(ctx.rev, 8);
  assert.equal(h.log[0].rev, '7');
});

test('sendItem: "busy" retries with the SAME send id; "whatsapp limit" waits and retries with a NEW one; both end in the one message', async () => {
  const h = harness([
    { status: 429, body: { error: 'busy', message: 'wait', retry_after_s: 3 } },
    { status: 429, body: { error: 'busy', message: 'wait', retry_after_s: 3 } },
    { status: 200, body: { ok: true, rev: 3 } },
  ]);
  const it = item();
  assert.deepEqual(await run(it, { rev: 1 }, h.io), { state: 'sent' });
  const ids = h.log.filter((l) => l.sendId).map((l) => l.sendId);
  assert.deepEqual(ids, ['A'.repeat(24), 'A'.repeat(24), 'A'.repeat(24)]);
  assert.deepEqual(h.log.filter((l) => l.sleep).map((l) => l.sleep), [3000, 3000]);

  const h2 = harness([{ status: 429, body: { error: 'whatsapp_limit', retry_after_s: 30 } }, { status: 200, body: { ok: true } }]);
  const it2 = item();
  assert.deepEqual(await run(it2, { rev: 1 }, h2.io), { state: 'sent' });
  const ids2 = h2.log.filter((l) => l.sendId).map((l) => l.sendId);
  assert.equal(ids2.length, 2);
  assert.notEqual(ids2[0], ids2[1], 'a send the server turned down for good is retried as a new send');
});

test('sendItem: every kind of lost answer asks again with the SAME send id; after three losses it stops, keeps the id and says so', async () => {
  const lost = [new Error('network'), new Error('timeout'), { status: 502, body: null }, { status: 524, body: null }, { status: 503, body: { error: 'x' } }, { status: 200, body: null }];
  for (const l of lost) {
    const h = harness([l, { status: 200, body: { ok: true } }]);
    assert.deepEqual(await run(item(), { rev: 1 }, h.io), { state: 'sent' });
    assert.deepEqual(h.log.filter((x) => x.sendId).map((x) => x.sendId), ['A'.repeat(24), 'A'.repeat(24)]);
  }
  const h2 = harness([lost[0], lost[2], lost[3], lost[1]]);
  const r = await run(item(), { rev: 1 }, h2.io);
  assert.deepEqual(r, { state: 'failed', keepId: true });
  assert.equal(h2.log.filter((l) => l.sendId).length, 4);
  assert.equal(h2.states.at(-1)[1], core.TEXT.unsure);
  assert.match(core.TEXT.unsure, /Not sure it went/);
});

test('REPLAY (both reviewers): a proxy error page after a send that went, then a stale chat, then another tap = ONE provider call', async () => {
  // A fake server with the real rules: a send id is processed once; a wrong revision is "stale"; a repeat gets the first answer.
  const server = { rev: 5, providerCalls: 0, done: new Map(), loseNext: true };
  const io = {
    async upload(it, headers) {
      const id = headers['X-Bona-Send-Id'];
      if (server.done.has(id)) return { status: 200, body: { ok: true, duplicate: true, rev: server.rev } };
      if (Number(headers['X-Bona-Seen-Rev']) !== server.rev) return { status: 409, body: { ok: false, error: 'stale', rev: server.rev } };
      server.providerCalls += 1; server.done.set(id, 1); server.rev += 1;
      if (server.loseNext) { server.loseNext = false; return { status: 524, body: null }; }
      return { status: 200, body: { ok: true, rev: server.rev } };
    },
    sleep: async () => {}, onState: () => {},
  };
  const it = item();
  const ctx = { rev: 5 };
  assert.deepEqual(await run(it, ctx, io), { state: 'sent' });
  assert.equal(server.providerCalls, 1);
  // The same item tapped again (or a manual retry) is the same send id: still one call.
  assert.deepEqual(await run(it, ctx, io), { state: 'sent' });
  assert.equal(server.providerCalls, 1);
  // A stale answer does not move the revision the page uses.
  server.rev = 9;
  const other = { ...item(), sendId: 'B'.repeat(24) };
  const ctx2 = { rev: 6 };
  assert.deepEqual(await run(other, ctx2, io), { state: 'stale', message: core.TEXT.stale });
  assert.equal(ctx2.rev, 6, 'the refused answer\'s revision is NOT adopted');
  assert.equal(server.providerCalls, 1);
  const again = await run(other, ctx2, io);
  assert.equal(again.state, 'stale', 'a second tap with no reload is refused again, still no send');
  assert.equal(server.providerCalls, 1);
});

test('parseRev reads the revision of a fresh thread page; isBusy is computed from the items (G7)', () => {
  assert.equal(core.parseRev('<input type="hidden" name="seen_rev" value="42">'), 42);
  assert.equal(core.parseRev('<input name="seen_rev" value="x">'), null);
  assert.equal(core.parseRev(''), null);
  const b = core.isBusy;
  assert.equal(b([], null, null), false);
  assert.equal(b([{ state: 'queued' }], null, null), true);
  assert.equal(b([{ state: 'uploading' }], null, null), true);
  assert.equal(b([{ state: 'waiting' }], null, null), true);
  assert.equal(b([{ state: 'failed' }], null, null), true, 'a failed file still on the list holds the page');
  // The exact sequence: one file went, the last one failed and was removed by hand: nothing left to hold.
  const queue = [{ state: 'sent' }, { state: 'failed' }];
  assert.equal(b(queue, null, null), true);
  queue.splice(1, 1);
  assert.equal(b(queue, null, null), false);
  assert.equal(b([{ state: 'sent' }, { state: 'uncertain' }], null, null), false);
  assert.equal(b([], {}, null), true);
  assert.equal(b([], null, {}), true);
});

test('sendItem: "not sure it went" is never retried; a stale chat stops the batch; a refused type fails only that file', async () => {
  const h = harness([{ status: 202, body: { error: 'send_uncertain', message: 'Check WhatsApp', rev: 5 } }]);
  const ctx = { rev: 4 };
  assert.deepEqual(await run(item(), ctx, h.io), { state: 'uncertain' });
  assert.equal(h.log.length, 1, 'one request only');
  assert.equal(ctx.rev, 4, 'an unsure answer does not move the revision either');
  const h2 = harness([{ status: 409, body: { error: 'stale', message: 'Reload', rev: 77 } }]);
  const c2 = { rev: 1 };
  assert.deepEqual(await run(item(), c2, h2.io), { state: 'stale', message: core.TEXT.stale });
  assert.equal(c2.rev, 1);
  const h3 = harness([{ status: 415, body: { error: 'file_type', message: 'This file type cannot be sent.' } }]);
  assert.deepEqual(await run(item(), { rev: 1 }, h3.io), { state: 'failed', keepId: false });
});

test('sendItem: "busy" that never clears gives up after six tries and keeps the send id', async () => {
  const busy = () => ({ status: 429, body: { error: 'busy', retry_after_s: 3 } });
  const h = harness([busy(), busy(), busy(), busy(), busy(), busy()]);
  const r = await run(item(), { rev: 1 }, h.io);
  assert.deepEqual(r, { state: 'failed', keepId: true });
  assert.equal(h.log.filter((l) => l.sendId).length, 6);
});

test('recorder helpers: the first supported type, a file extension per type, a clock', () => {
  const R = { isTypeSupported: (t) => t === 'audio/webm' || t === 'audio/mp4' };
  assert.equal(core.pickMime(R), 'audio/webm');
  assert.equal(core.pickMime({ isTypeSupported: (t) => t === 'audio/mp4' }), 'audio/mp4');
  assert.equal(core.pickMime({ isTypeSupported: () => false }), '');
  assert.equal(core.pickMime(undefined), '');
  assert.equal(core.pickMime({ isTypeSupported() { throw new Error('x'); } }), '');
  assert.equal(core.extForMime('audio/ogg'), 'ogg');
  assert.equal(core.extForMime('audio/mp4'), 'm4a');
  assert.equal(core.extForMime('audio/webm'), 'webm');
  assert.equal(core.clock(0), '0:00');
  assert.equal(core.clock(65.9), '1:05');
  assert.equal(core.clock(300), '5:00');
});

test('the script has no inline-script, eval or innerHTML use (every node is built from text)', () => {
  assert.doesNotMatch(SRC, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
});

/* ---------------- the microphone (G5) ---------------- */

const fakeStream = () => { const s = { stopped: 0, getTracks: () => [{ stop: () => { s.stopped += 1; } }, { stop: () => { s.stopped += 1; } }] }; return s; };

test('micGate: two taps while the prompt is open start ONE recorder; the second tap is ignored', () => {
  const g = core.micGate();
  const first = g.begin();
  assert.ok(first);
  assert.equal(g.begin(), null, 'a second tap while the prompt is open');
  const stream = fakeStream();
  assert.equal(g.arrived(first, stream), true);
  assert.equal(stream.stopped, 0, 'the one stream is kept');
  g.current = {};
  assert.equal(g.begin(), null, 'a recording runs');
  g.current = null;
  assert.ok(g.begin(), 'free again when it is over');
});

test('micGate: a stream that arrives after Cancel or pagehide is stopped at once, and the gate stays shut until it does', () => {
  const g = core.micGate();
  const t = g.begin();
  g.cancel();
  assert.equal(g.begin(), null, 'the prompt is still open: no second one');
  const late = fakeStream();
  assert.equal(g.arrived(t, late), false);
  assert.equal(late.stopped, 2, 'every track stopped');
  assert.ok(g.begin(), 'open again after the late stream was dealt with');
  const t2 = g.begin();
  assert.equal(t2, null);
});

test('micGate: a refused prompt reopens the gate; stopStream tolerates odd input', () => {
  const g = core.micGate();
  const t = g.begin();
  g.failed(t);
  assert.ok(g.begin());
  core.stopStream(null);
  core.stopStream({});
  const s = { getTracks: () => [{ stop() { throw new Error('gone'); } }] };
  core.stopStream(s);
});

test('the recorder stops its OWN stream and touches shared state only while it is the current recording (static rule)', () => {
  assert.match(SRC, /stopStream\(stream\);\s*\n\s*if \(recording !== me\) return;/);
  assert.match(SRC, /var token = mic\.begin\(\);/);
  assert.match(SRC, /if \(!mic\.arrived\(token, stream\)\) return;/);
});

test('F1: a "send_failed" with keep_id (no outbox row) keeps the send id; a plain send_failed does not; a 202 is never shown as "Sent"', async () => {
  const kept = JSON.parse(JSON.stringify(core.decide(503, { ok: false, error: 'send_failed', message: 'Not sent. WhatsApp did not take it.', keep_id: true }, 1)));
  assert.equal(kept.kind, 'fail');
  assert.equal(kept.keepId, true);
  const plain = JSON.parse(JSON.stringify(core.decide(503, { ok: false, error: 'send_failed', message: 'x' }, 1)));
  assert.equal(plain.keepId, false);
  const unsure = JSON.parse(JSON.stringify(core.finishLine([{ state: 'sent' }, { state: 'uncertain' }])));
  assert.equal(unsure.text, 'Not sure it went. Check WhatsApp before sending it again.');
  assert.equal(unsure.bad, true);
  assert.ok(unsure.delayMs > 700, 'the line stays long enough to be read');
  const ok = JSON.parse(JSON.stringify(core.finishLine([{ state: 'sent' }])));
  assert.equal(ok.text, 'Sent. Reloading the chat.');
  assert.equal(ok.delayMs, 700);
});

test('F3: removing the last file empties the caption (a hidden caption would count as a draft and stop the live reload)', () => {
  assert.equal(core.captionAfterRemove(0, 'hello'), '');
  assert.equal(core.captionAfterRemove(1, 'hello'), 'hello');
  assert.equal(core.captionAfterRemove(0, ''), '');
});

test('F4: the thread address is built from the reply form\'s action, never from the page address (a refused reply draws the page at the POST address)', () => {
  assert.equal(core.threadUrl('/v1/admin/inbox/LEAD-A/reply'), '/dashboard/inbox/LEAD-A');
  assert.equal(core.threadUrl('/v1/admin/inbox/LEAD_b-1/reply'), '/dashboard/inbox/LEAD_b-1');
  assert.equal(core.threadUrl('/somewhere/else'), null);
  assert.equal(core.threadUrl(''), null);
});

test('F4: refreshThread fetches the thread address, also when the page sits at the reply address', () => {
  assert.match(SRC, /var back = threadUrl\(action\);[\s\S]*?fetch\(back,/);
  assert.doesNotMatch(SRC, /fetch\(location\.pathname/);
});

test('R1: the timed reload happens only when nothing new was started meanwhile', () => {
  const calm = { items: [{ state: 'sent' }, { state: 'uncertain' }], recording: null, preview: null, caption: '', reply: '' };
  assert.equal(core.mayReload(calm), true);
  assert.equal(core.mayReload({ ...calm, items: [...calm.items, { state: 'queued' }] }), false, 'a file picked meanwhile');
  assert.equal(core.mayReload({ ...calm, items: [...calm.items, { state: 'failed' }] }), false, 'a refused file still listed');
  assert.equal(core.mayReload({ ...calm, caption: ' hello' }), false, 'a caption typed meanwhile');
  assert.equal(core.mayReload({ ...calm, reply: 'text' }), false, 'a reply typed meanwhile');
  assert.equal(core.mayReload({ ...calm, recording: {} }), false, 'a recording started meanwhile');
  assert.equal(core.mayReload({ ...calm, preview: {} }), false, 'a recording preview is open');
  assert.equal(core.mayReload({ ...calm, caption: '   ' }), true);
});

test('R3: threadUrl accepts only an id of the server\'s own pattern [A-Za-z0-9_-]{1,64}', () => {
  for (const bad of ['%2e%2e', '..', '.', 'a.b', '%20x', 'a%2Fb', '', 'x'.repeat(65)]) assert.equal(core.threadUrl(`/v1/admin/inbox/${bad}/reply`), null, bad);
  assert.equal(core.threadUrl(`/v1/admin/inbox/${'x'.repeat(64)}/reply`), `/dashboard/inbox/${'x'.repeat(64)}`);
});

test('R4: the caption is emptied when no file is LEFT TO SEND, also when a sent file stays in the queue', () => {
  assert.equal(core.leftToSend([{ state: 'sent' }, { state: 'uncertain' }]), 0);
  assert.equal(core.leftToSend([{ state: 'sent' }, { state: 'failed' }, { state: 'queued' }]), 2);
  const mixed = [{ state: 'sent' }]; // the refused file was just removed
  assert.equal(core.captionAfterRemove(core.leftToSend(mixed), 'hello'), '');
  assert.equal(core.captionAfterRemove(core.leftToSend([{ state: 'sent' }, { state: 'failed' }]), 'hello'), 'hello');
});

test('L1: the caption just sent is emptied only if the field still holds exactly it; the line promises a reload only when one comes', () => {
  assert.equal(core.captionAfterSend('Floor plan', 'Floor plan'), '');
  assert.equal(core.captionAfterSend('Floor plan', '  Floor plan '), '');
  assert.equal(core.captionAfterSend('Floor plan', 'Floor plan 2'), 'Floor plan 2');
  assert.equal(core.captionAfterSend('', 'typed meanwhile'), 'typed meanwhile');
  assert.equal(core.finishLine([{ state: 'sent' }], true).text, 'Sent. Reloading the chat.');
  assert.equal(core.finishLine([{ state: 'sent' }], false).text, 'Sent.');
  assert.equal(core.finishLine([{ state: 'uncertain' }], false).text, 'Not sure it went. Check WhatsApp before sending it again.');
});
