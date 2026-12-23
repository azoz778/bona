/** `replyMedia`: a team member's file through the one sender (2026-12-21 design-bona.md §2.1). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../lib/db.mjs';
import { createTeam } from '../lib/team.mjs';
import { createInboxStore } from '../lib/inbox/store.mjs';
import { createSender } from '../lib/wa-send.mjs';

const NOW = 1_790_500_000_000;
const ENV = { EVOLUTION_API_URL: 'http://evo.test/', EVOLUTION_API_KEY: 'k', BONA_WA_INSTANCE: 'abdulaziz-personal' };
const CLIENT = '966511111111';
const CLIENT_JID = `${CLIENT}@s.whatsapp.net`;
const SID = 'sid_0123456789abcdef';
const B64 = Buffer.from('%PDF-1.4 test').toString('base64');
const DOC = { type: 'document', mimetype: 'application/pdf', fileName: 'plan.pdf', base64: B64 };

function harness({ reply = () => ({ status: 201, body: { key: { id: 'KEY-1' } } }), attach = true, picker = false, replies = true } = {}) {
  const s = openDb(':memory:');
  let clock = NOW;
  const team = createTeam(s, { now: () => clock });
  if (replies) team.setSetting('inbox_replies', '1');
  if (attach) team.setSetting('inbox_attach', '1');
  if (picker) team.setSetting('inbox_picker', '1');
  const inbox = createInboxStore(s, { now: () => clock });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), pending: s.db.prepare("SELECT COUNT(*) n FROM wa_outbox WHERE status='pending'").get().n });
    const r = await reply(calls.length);
    if (r.throws) throw r.throws;
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => JSON.stringify(r.body ?? {}) };
  };
  const sender = createSender({ env: ENV, team, inbox, db: s, fetchImpl, now: () => clock, log: () => {} });
  const tick = (ms) => { clock += ms; };
  s.insertLead({ lead_id: 'L-1', created: NOW - 3.6e6, updated: NOW - 3.6e6, phone_e164: CLIENT, wa_jid: CLIENT_JID, channel: 'whatsapp', match_method: 'ref', inbox_state: 'in', inbox_since: NOW - 3.6e6 });
  inbox.upsertMessage({ key_id: 'IN-1', lead_id: 'L-1', jid: CLIENT_JID, direction: 'in', sender_kind: 'client', text: 'hi', ts: NOW - 60_000 });
  const staff = team.addUser({ name: 'Sara', phone: '966500000077' });
  const args = (patch = {}) => ({ sendId: SID, leadId: 'L-1', userId: staff.user_id, seenRev: 1, feature: 'inbox_attach', caption: '', media: DOC, ...patch });
  return { s, team, inbox, sender, calls, staff, args, tick };
}

test('a document goes out as sendMedia with base64, one outbox row written BEFORE the call, attach_id kept, media_kind never set', async () => {
  const h = harness();
  const out = await h.sender.replyMedia(h.args({ attachId: 'cf-aaaaaaaaaaaaaaaaaaaaaaaa', caption: 'The plan' }));
  assert.deepEqual({ ok: out.ok, status: out.status, keyId: out.keyId }, { ok: true, status: 'accepted', keyId: 'KEY-1' });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, 'http://evo.test/message/sendMedia/abdulaziz-personal');
  assert.deepEqual(h.calls[0].body, { number: CLIENT, mediatype: 'document', mimetype: 'application/pdf', media: B64, fileName: 'plan.pdf', caption: 'The plan' });
  assert.equal(h.calls[0].pending, 1, 'the row was pending during the call');
  const row = h.inbox.getOutbox(SID);
  assert.equal(row.status, 'accepted');
  assert.equal(row.attach_id, 'cf-aaaaaaaaaaaaaaaaaaaaaaaa');
  assert.equal(row.media_kind, null, "the AI's PDF caps never see a team file");
  const msg = h.s.db.prepare("SELECT * FROM wa_messages WHERE key_id='KEY-1'").get();
  assert.equal(msg.sender_kind, 'staff');
  assert.equal(msg.text, 'The plan');
  assert.match(msg.media_type, /^\[document: plan\.pdf\]$/);
  h.s.close();
});

test('a voice note uses sendWhatsAppAudio with the audio only; an image and a video use sendMedia with their type', async () => {
  const h = harness();
  const v = await h.sender.replyMedia(h.args({ media: { type: 'voice', base64: B64, encoding: true } }));
  assert.equal(v.ok, true);
  assert.equal(h.calls[0].url, 'http://evo.test/message/sendWhatsAppAudio/abdulaziz-personal');
  assert.deepEqual(h.calls[0].body, { number: CLIENT, audio: B64, encoding: true });
  assert.equal(h.inbox.getOutbox(SID).media_kind, null);
  const h2 = harness();
  assert.equal((await h2.sender.replyMedia(h2.args({ media: { type: 'image', mimetype: 'image/jpeg', fileName: 'a.jpg', base64: B64 }, caption: 'Look' }))).ok, true);
  assert.equal(h2.calls[0].url, 'http://evo.test/message/sendMedia/abdulaziz-personal');
  assert.equal(h2.calls[0].body.mediatype, 'image');
  assert.equal(h2.s.db.prepare("SELECT media_type FROM wa_messages WHERE key_id='KEY-1'").get().media_type, '[image]');
  h2.s.close();
  h.s.close();
});

test('the same send id is answered from the outbox, never sent twice', async () => {
  const h = harness();
  assert.equal((await h.sender.replyMedia(h.args())).ok, true);
  const again = await h.sender.replyMedia(h.args());
  assert.equal(h.calls.length, 1);
  assert.equal(again.duplicate, true);
  h.s.close();
});

test('feature off, replies off, a wrong switch for the source: refused, nothing sent, no row', async () => {
  for (const [opts, patch, error] of [
    [{ attach: false }, {}, 'feature_off'],
    [{ replies: false }, {}, 'replies_off'],
    [{ attach: true }, { feature: 'inbox_bogus' }, 'feature_off'],
    [{ attach: true, picker: false }, { feature: 'inbox_picker' }, 'feature_off'],
    [{ attach: true, picker: true }, { feature: 'inbox_picker' }, 'bad_media'], // bytes through the picker's switch
    [{ attach: true }, { media: { ...DOC, base64: undefined, url: 'https://bona.azoz.uk/x.pdf' } }, 'bad_media'], // a URL through the attach switch
  ]) {
    const h = harness(opts);
    const out = await h.sender.replyMedia(h.args(patch));
    assert.equal(out.ok, false);
    assert.equal(out.error, error, JSON.stringify(patch));
    assert.equal(h.calls.length, 0);
    assert.equal(h.inbox.getOutbox(SID), null, 'no row for a refusal before the gate');
    h.s.close();
  }
});

test('picker: a brochure by https URL works, a non-https or non-PDF URL does not', async () => {
  const h = harness({ attach: false, picker: true });
  const url = { type: 'document', mimetype: 'application/pdf', fileName: 'b.pdf', url: 'https://bona-real-estate.com/b.pdf' };
  assert.equal((await h.sender.replyMedia(h.args({ feature: 'inbox_picker', media: url }))).ok, true);
  assert.equal(h.calls[0].body.media, 'https://bona-real-estate.com/b.pdf');
  for (const bad of [{ ...url, url: 'https://evil.example/b.pdf' }, { ...url, url: 'http://bona.azoz.uk/b.pdf' }, { ...url, url: 'https://u:p@bona.azoz.uk/b.pdf' }, { ...url, mimetype: 'image/png' }, { ...url, fileName: 'b' }]) {
    const out = await h.sender.replyMedia(h.args({ sendId: 'sid_2222222222222222', feature: 'inbox_picker', media: bad }));
    assert.equal(out.error, 'bad_media');
  }
  h.s.close();
});

test('lead gate is the same as reply: unknown chat, stale revision, inactive author', async () => {
  const h = harness();
  assert.equal((await h.sender.replyMedia(h.args({ leadId: 'L-nope' }))).error, 'not_found');
  assert.equal((await h.sender.replyMedia(h.args({ seenRev: 0 }))).error, 'stale');
  h.team.deactivateUser(h.staff.user_id);
  assert.equal((await h.sender.replyMedia(h.args({ sendId: 'sid_3333333333333333' }))).error, 'inactive_user');
  assert.equal(h.calls.length, 0);
  h.s.close();
});

test('the revision of an accepted send counts this send only: a "stop" stored while file 1 is on its way makes file 2 stale', async () => {
  const quiet = harness();
  const q = await quiet.sender.replyMedia(quiet.args());
  assert.equal(q.rev, quiet.inbox.revision('L-1'), 'nothing else happened: the next file of the batch goes');
  assert.equal((await quiet.sender.replyMedia(quiet.args({ sendId: 'sid_4444444444444444', seenRev: q.rev }))).ok, true);
  quiet.s.close();

  let h;
  const stop = () => h.inbox.upsertMessage({ key_id: 'IN-2', lead_id: 'L-1', jid: CLIENT_JID, direction: 'in', sender_kind: 'client', text: 'stop, not interested', ts: NOW });
  h = harness({ reply: (n) => { if (n === 1) stop(); return { status: 201, body: { key: { id: `KEY-${n}` } } }; } });
  const one = await h.sender.replyMedia(h.args());
  assert.equal(one.ok, true);
  assert.ok(one.rev < h.inbox.revision('L-1'), 'the message the member has not seen is not counted as seen');
  assert.equal((await h.sender.replyMedia(h.args({ sendId: 'sid_4444444444444444', seenRev: one.rev }))).error, 'stale');
  assert.equal(h.calls.length, 1, 'file 2 did not go');
  const again = await h.sender.replyMedia(h.args());
  assert.deepEqual([again.duplicate, again.rev], [true, one.rev], 'the same answer again gives the same number');
  h.s.close();
});

test('a step that was not written gives no number: a "stop" can never hide behind it', async () => {
  // The thread row is not written (its write fails), and the client's message lands in the same moment: 3 steps, but not ours.
  let h;
  h = harness({ reply: (n) => {
    if (n === 1) h.inbox.upsertMessage({ key_id: 'IN-2', lead_id: 'L-1', jid: CLIENT_JID, direction: 'in', sender_kind: 'client', text: 'stop', ts: NOW });
    return { status: 201, body: { key: { id: `KEY-${n}` } } };
  } });
  const own = h.inbox.setNeedsHuman;
  h.inbox.setNeedsHuman = () => { throw new Error('disk full'); };
  const one = await h.sender.replyMedia(h.args());
  h.inbox.setNeedsHuman = own;
  assert.deepEqual([one.ok, one.rev, h.inbox.messageByKey('KEY-1')], [true, undefined, null]);
  assert.equal(h.inbox.revision('L-1'), 4, 'as many steps as a clean send would have made');
  assert.equal((await h.sender.replyMedia(h.args())).rev, undefined, 'nor does a repeat give one');
  assert.equal((await h.sender.replyMedia(h.args({ sendId: 'sid_4444444444444444' }))).error, 'stale');
  h.s.close();
});

test('the poller stores our own message first: the number is still right, the next file goes', async () => {
  let h;
  h = harness({ reply: (n) => {
    if (n === 1) h.inbox.upsertMessage({ key_id: 'KEY-1', lead_id: 'L-1', jid: CLIENT_JID, direction: 'out', sender_kind: 'owner_number', media_type: '[image]', ts: NOW });
    return { status: 201, body: { key: { id: `KEY-${n}` } } };
  } });
  const one = await h.sender.replyMedia(h.args());
  assert.equal(one.rev, h.inbox.revision('L-1'));
  assert.equal((await h.sender.replyMedia(h.args({ sendId: 'sid_4444444444444444', seenRev: one.rev }))).ok, true);
  h.s.close();
});

test('5xx = uncertain, never retried; a 4xx = failed', async () => {
  const h = harness({ reply: () => ({ status: 500, body: {} }) });
  const out = await h.sender.replyMedia(h.args());
  assert.equal(out.ok, false);
  assert.equal(out.status, 'uncertain');
  assert.equal(h.inbox.getOutbox(SID).status, 'uncertain');
  assert.equal(h.calls.length, 1);
  const h2 = harness({ reply: () => ({ status: 400, body: {} }) });
  const o2 = await h2.sender.replyMedia(h2.args());
  assert.equal(o2.status, 'failed');
  h.s.close(); h2.s.close();
});

test('bad input: caption too long, a caption on a voice note, a bad type, a bad name, base64 with junk', async () => {
  const h = harness();
  const cases = [
    [{ caption: 'x'.repeat(1025) }, 'bad_text'],
    [{ media: { type: 'voice', base64: B64 }, caption: 'hello' }, 'bad_text'],
    [{ media: { ...DOC, type: 'executable' } }, 'bad_media'],
    [{ media: { ...DOC, fileName: '../x.pdf' } }, 'bad_media'],
    [{ media: { ...DOC, base64: 'not base64 !!' } }, 'bad_media'],
    [{ media: { ...DOC, url: 'https://x.test/a.pdf' } }, 'bad_media'],
    [{ sendId: 'x' }, 'bad_send_id'],
  ];
  for (const [patch, error] of cases) assert.equal((await h.sender.replyMedia(h.args(patch))).error, error, JSON.stringify(Object.keys(patch)));
  assert.equal(h.calls.length, 0);
  h.s.close();
});

test('sendTo: media is a staff-only argument (Dana, a code or a bare call cannot use it)', async () => {
  const h = harness();
  for (const kind of ['dana', 'code', 'note']) {
    const out = await h.sender.sendTo({ jid: CLIENT_JID, text: '', kind, media: DOC });
    assert.equal(out.ok, false);
  }
  assert.equal((await h.sender.sendTo({ jid: CLIENT_JID, text: '', kind: 'staff', media: DOC })).error, 'bad_media', 'no outbox row, no send');
  assert.equal(h.calls.length, 0);
  h.s.close();
});

test('two media sends at once run one after the other (one file in memory at a time)', async () => {
  let release;
  let active = 0; let peak = 0;
  const h = harness({ reply: async (n) => { active += 1; peak = Math.max(peak, active); if (n === 1) await new Promise((r) => { release = r; }); active -= 1; return { status: 201, body: { key: { id: `K-${n}` } } }; } });
  h.s.insertLead({ lead_id: 'L-2', created: NOW, updated: NOW, phone_e164: '966522222222', wa_jid: '966522222222@s.whatsapp.net', channel: 'whatsapp', inbox_state: 'in', inbox_since: NOW });
  h.inbox.upsertMessage({ key_id: 'IN-2', lead_id: 'L-2', jid: '966522222222@s.whatsapp.net', direction: 'in', sender_kind: 'client', text: 'hi', ts: NOW - 1000 });
  const a = h.sender.replyMedia(h.args());
  const b = h.sender.replyMedia(h.args({ sendId: 'sid_4444444444444444', leadId: 'L-2', seenRev: 1 }));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.calls.length, 1, 'the second waits for the first');
  release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.ok, true);
  assert.equal(rb.ok, true);
  assert.equal(peak, 1);
  h.s.close();
});

/* ---------------- fix round 1: the slot is taken first; bounded queue; lazy bytes; marks ---------------- */

/** A harness whose first Evolution call waits for `release()`, so later sends queue behind it. */
function slowHarness(opts = {}) {
  let release;
  const h = harness({ ...opts, reply: async (n) => { if (n === 1) await new Promise((r) => { release = r; }); return { status: 201, body: { key: { id: `K-${n}` } } }; } });
  const lead = (id, phone) => {
    h.s.insertLead({ lead_id: id, created: NOW, updated: NOW, phone_e164: phone, wa_jid: `${phone}@s.whatsapp.net`, channel: 'whatsapp', inbox_state: 'in', inbox_since: NOW });
    h.inbox.upsertMessage({ key_id: `IN-${id}`, lead_id: id, jid: `${phone}@s.whatsapp.net`, direction: 'in', sender_kind: 'client', text: 'hi', ts: NOW - 1000 });
  };
  lead('L-2', '966522222222'); lead('L-3', '966533333333'); lead('L-4', '966544444444');
  return { ...h, release: () => release(), lead };
}
const SIDS = ['sid_aaaaaaaaaaaaaaaa', 'sid_bbbbbbbbbbbbbbbb', 'sid_cccccccccccccccc', 'sid_dddddddddddddddd'];
const wait = (ms = 30) => new Promise((r) => setTimeout(r, r === 0 ? 0 : ms));

test('a send that waits for the slot stops if its chat leaves the inbox meanwhile: no send, no outbox row', async () => {
  const h = slowHarness();
  const first = h.sender.replyMedia(h.args({ sendId: SIDS[0] }));
  await wait();
  const second = h.sender.replyMedia(h.args({ sendId: SIDS[1], leadId: 'L-2', seenRev: 1 }));
  await wait();
  h.s.db.prepare("UPDATE leads SET inbox_state = 'out' WHERE lead_id = 'L-2'").run();
  h.release();
  assert.equal((await first).ok, true);
  const r2 = await second;
  assert.equal(r2.ok, false);
  assert.equal(r2.error, 'not_in_inbox');
  assert.equal(h.calls.length, 1);
  assert.equal(h.inbox.getOutbox(SIDS[1]), null);
  h.s.close();
});

test('a switch turned off or an author deactivated while a send waits stops that send', async () => {
  const h = slowHarness();
  const first = h.sender.replyMedia(h.args({ sendId: SIDS[0] }));
  await wait();
  const second = h.sender.replyMedia(h.args({ sendId: SIDS[1], leadId: 'L-2', seenRev: 1 }));
  const third = h.sender.replyMedia(h.args({ sendId: SIDS[2], leadId: 'L-3', seenRev: 1 }));
  await wait();
  h.team.setSetting('inbox_attach', '0');
  h.release();
  await first;
  assert.equal((await second).error, 'feature_off');
  assert.equal((await third).error, 'feature_off');
  assert.equal(h.calls.length, 1);
  h.s.close();
});

test('two may wait; the third is told busy before it reads its file; the slot is free again after', async () => {
  const h = slowHarness();
  let loads = 0;
  const lazy = (sendId, leadId) => h.sender.replyMedia(h.args({ sendId, leadId, seenRev: 1, media: { type: 'document', mimetype: 'application/pdf', fileName: 'a.pdf' }, loadBase64: () => { loads += 1; return B64; } }));
  const first = h.sender.replyMedia(h.args({ sendId: SIDS[0] }));
  await wait();
  const w1 = lazy(SIDS[1], 'L-2');
  const w2 = lazy(SIDS[2], 'L-3');
  await wait();
  const busy = await lazy(SIDS[3], 'L-4');
  assert.deepEqual([busy.ok, busy.error], [false, 'busy']);
  assert.equal(loads, 0, 'nobody has read a file yet, the busy one never will');
  assert.equal(h.inbox.getOutbox(SIDS[3]), null);
  h.release();
  assert.equal((await first).ok, true);
  assert.equal((await w1).ok, true);
  assert.equal((await w2).ok, true);
  assert.equal(loads, 2);
  assert.equal(h.calls[1].body.media, B64);
  const after = await lazy('sid_eeeeeeeeeeeeeeee', 'L-4');
  assert.equal(after.ok, true, 'the slot was released');
  h.s.close();
});

test('the slot is released on every error path (refusal, throw in the loader, failed send)', async () => {
  const h = harness({ reply: () => ({ status: 400, body: {} }) });
  assert.equal((await h.sender.replyMedia(h.args({ leadId: 'L-nope' }))).error, 'not_found');
  const boom = await h.sender.replyMedia(h.args({ sendId: SIDS[1], media: { type: 'document', mimetype: 'application/pdf', fileName: 'a.pdf' }, loadBase64: () => { throw new Error('disk'); } }));
  assert.equal(boom.error, 'file_missing');
  assert.equal(h.inbox.getOutbox(SIDS[1]), null);
  assert.equal((await h.sender.replyMedia(h.args({ sendId: SIDS[2] }))).status, 'failed');
  h.team.setSetting('inbox_attach', '0');
  assert.equal((await h.sender.replyMedia(h.args({ sendId: SIDS[3] }))).error, 'feature_off');
  h.team.setSetting('inbox_attach', '1');
  const last = await h.sender.replyMedia(h.args({ sendId: 'sid_ffffffffffffffff' }));
  assert.notEqual(last.error, 'busy', 'still not stuck behind a lost slot');
  assert.equal(last.ok, false);
  h.s.close();
});

test('a media row carries staff_media (never media_kind); a text row does not', async () => {
  const h = harness();
  await h.sender.replyMedia(h.args({ media: { type: 'image', mimetype: 'image/jpeg', fileName: 'a.jpg', base64: B64 } }));
  const row = h.inbox.getOutbox(SID);
  assert.deepEqual([row.staff_media, row.media_kind], ['image', null]);
  h.s.close();
});

test('sendTo with media and no gate is refused, even for a staff row that exists', async () => {
  const h = harness();
  h.inbox.insertOutbox({ send_id: SID, lead_id: 'L-1', jid: CLIENT_JID, text: null, sender_kind: 'staff', status: 'pending' });
  const out = await h.sender.sendTo({ jid: CLIENT_JID, text: '', kind: 'staff', leadId: 'L-1', sendId: SID, media: DOC });
  assert.equal(out.error, 'bad_media');
  assert.equal(h.calls.length, 0);
  h.s.close();
});

/* ---------------- follow-up: a known send id is answered before the queue is asked ---------------- */

test('a retry of a send id that runs, waits or is finished gets its own answer, never busy and never a second send', async () => {
  const h = slowHarness();
  const first = h.sender.replyMedia(h.args({ sendId: SIDS[0] }));
  await wait();
  const w1 = h.sender.replyMedia(h.args({ sendId: SIDS[1], leadId: 'L-2', seenRev: 1 }));
  const w2 = h.sender.replyMedia(h.args({ sendId: SIDS[2], leadId: 'L-3', seenRev: 1 }));
  await wait();
  // queue full (one runs, two wait): a different id is busy, the same ids are not
  assert.equal((await h.sender.replyMedia(h.args({ sendId: SIDS[3], leadId: 'L-4', seenRev: 1 }))).error, 'busy');
  const rRun = await h.sender.replyMedia(h.args({ sendId: SIDS[0] }));
  assert.deepEqual([rRun.ok, rRun.duplicate, rRun.uncertain], [false, true, true], 'the running send: its row says pending');
  const rWait = await h.sender.replyMedia(h.args({ sendId: SIDS[2], leadId: 'L-3', seenRev: 1 }));
  assert.deepEqual([rWait.ok, rWait.error], [false, 'in_progress'], 'a waiting send has no row yet: in progress');
  h.release();
  assert.equal((await first).ok, true);
  assert.equal((await w1).ok, true);
  assert.equal((await w2).ok, true);
  assert.equal(h.calls.length, 3, 'three sends in all, no retry went out');
  assert.equal(h.s.db.prepare('SELECT COUNT(*) n FROM wa_outbox').get().n, 3, 'no second row');
  const done = await h.sender.replyMedia(h.args({ sendId: SIDS[0] }));
  assert.deepEqual([done.ok, done.duplicate, done.status], [true, true, 'accepted']);
  h.s.close();
});
