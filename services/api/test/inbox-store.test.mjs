/**
 * The inbox store: every SQL statement behind the Bona inbox — stored messages, the send
 * outbox, read marks, unloadable-message gaps and the inbox columns on a lead. The clock
 * is injected, so every timestamp is exact.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../lib/db.mjs';
import { createTeam } from '../lib/team.mjs';
import {
  createInboxStore, RETENTION_MS, MAX_STORED_TEXT, SENDER_KINDS, OUTBOX_KINDS, OUTBOX_STATUSES, CANDIDATE_KEEP_MS, DISMISSED_KEEP_MS,
} from '../lib/inbox/store.mjs';
import { JOIN_HISTORY_MS, OWNER_HISTORY_MS } from '../lib/inbox/backfill.mjs';

const NOW = 1_790_500_000_000;
const DAY = 86_400_000;
const JID = '966500000001@s.whatsapp.net';
const OWNER_JID = '966593296933@s.whatsapp.net';

function harness() {
  const s = openDb(':memory:');
  let clock = NOW;
  const inbox = createInboxStore(s, { now: () => clock });
  const team = createTeam(s, { now: () => clock });
  return { s, inbox, team, tick: (ms) => { clock += ms; }, at: (t) => { clock = t; } };
}

/** A lead with only what a test needs; `over` wins. */
const lead = (s, id, over = {}) => s.insertLead({ lead_id: id, created: NOW - DAY, updated: NOW - DAY, channel: 'whatsapp', stage: 'new', ...over });
/** A chat in the Bona inbox. */
const chat = (s, id, over = {}) => lead(s, id, { wa_jid: JID, inbox_state: 'in', inbox_since: NOW - DAY, ...over });
const msg = (over = {}) => ({ key_id: 'K-1', lead_id: 'L-1', jid: JID, direction: 'in', sender_kind: 'client', text: 'hello', ts: NOW, ...over });
const out = (over = {}) => ({ send_id: 'SND-1', lead_id: 'L-1', jid: JID, text: 'on my way', user_id: 'USR-1', sender_kind: 'staff', ...over });
const count = (s, table) => s.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const row = (s, keyId) => ({ ...s.db.prepare('SELECT * FROM wa_messages WHERE key_id = ?').get(keyId) });

test('the vocabularies are the ones the schema allows, and retention is five years', () => {
  assert.deepEqual(SENDER_KINDS, ['client', 'staff', 'dana', 'owner_number']);
  assert.deepEqual(OUTBOX_KINDS, ['staff', 'dana', 'code', 'note']);
  assert.deepEqual(OUTBOX_STATUSES, ['pending', 'accepted', 'failed', 'uncertain']);
  assert.equal(MAX_STORED_TEXT, 8000);
  assert.equal(RETENTION_MS, 157_788_000_000);
});

test('upsertMessage stores a message once; seen again it is not a second row', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  assert.deepEqual(inbox.upsertMessage(msg()), { inserted: true });
  assert.deepEqual(row(s, 'K-1'), {
    key_id: 'K-1', lead_id: 'L-1', jid: JID, direction: 'in', sender_kind: 'client', sender_user_id: null,
    text: 'hello', media_type: null, ts: NOW, status: null,
  });
  assert.equal(s.getLead('L-1').last_msg_ts, NOW);
  assert.deepEqual(inbox.upsertMessage(msg()), { inserted: false });
  assert.equal(count(s, 'wa_messages'), 1);
  s.close();
});

test('a message stored as the owner\'s number is upgraded to the staff member or Dana who sent it, never the other way', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  inbox.upsertMessage(msg({ key_id: 'K-out', direction: 'out', sender_kind: 'owner_number', text: 'on my way' }));
  inbox.upsertMessage(msg({ key_id: 'K-out', direction: 'out', sender_kind: 'staff', sender_user_id: 'USR-1', text: 'on my way' }));
  assert.equal(row(s, 'K-out').sender_kind, 'staff');
  assert.equal(row(s, 'K-out').sender_user_id, 'USR-1');
  // A later poll that cannot find the outbox row must not demote a known sender.
  inbox.upsertMessage(msg({ key_id: 'K-out', direction: 'out', sender_kind: 'owner_number', text: 'on my way' }));
  assert.equal(row(s, 'K-out').sender_kind, 'staff');
  assert.equal(row(s, 'K-out').sender_user_id, 'USR-1');
  inbox.upsertMessage(msg({ key_id: 'K-out', direction: 'out', sender_kind: 'dana', text: 'on my way' }));
  assert.equal(row(s, 'K-out').sender_kind, 'staff', 'only owner_number is ever upgraded');

  inbox.upsertMessage(msg({ key_id: 'K-dana', direction: 'out', sender_kind: 'owner_number', text: 'Hello from Bona' }));
  inbox.upsertMessage(msg({ key_id: 'K-dana', direction: 'out', sender_kind: 'dana', text: 'Hello from Bona' }));
  assert.equal(row(s, 'K-dana').sender_kind, 'dana');
  assert.equal(row(s, 'K-dana').sender_user_id, null);

  inbox.upsertMessage(msg({ key_id: 'K-in' }));
  inbox.upsertMessage(msg({ key_id: 'K-in', direction: 'out', sender_kind: 'staff', sender_user_id: 'USR-1', text: 'changed', jid: 'x@lid', ts: NOW + 5, media_type: '[image]' }));
  assert.deepEqual(row(s, 'K-in'), {
    key_id: 'K-in', lead_id: 'L-1', jid: JID, direction: 'in', sender_kind: 'client', sender_user_id: null,
    text: 'hello', media_type: null, ts: NOW, status: null,
  }, "a client's message is never anyone else's, and nothing else about it changes");
  s.close();
});

test('status is filled in or moved on by a write that carries one, and kept by a write that does not', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  inbox.upsertMessage(msg({ direction: 'out', sender_kind: 'owner_number' }));
  assert.equal(row(s, 'K-1').status, null);
  inbox.upsertMessage(msg({ direction: 'out', sender_kind: 'staff', sender_user_id: 'USR-1', status: 'sent' }));
  assert.equal(row(s, 'K-1').status, 'sent');
  inbox.upsertMessage(msg({ direction: 'out', sender_kind: 'owner_number' }));
  assert.equal(row(s, 'K-1').status, 'sent');
  inbox.upsertMessage(msg({ direction: 'out', sender_kind: 'owner_number', status: 'read' }));
  assert.equal(row(s, 'K-1').status, 'read');
  s.close();
});

test('the chat\'s last-message time only moves forward, and a message seen again keeps its first time', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  inbox.upsertMessage(msg({ key_id: 'K-1', ts: NOW }));
  inbox.upsertMessage(msg({ key_id: 'K-2', ts: NOW - 5000 }));
  assert.equal(s.getLead('L-1').last_msg_ts, NOW, 'an older message arriving late does not move it back');
  inbox.upsertMessage(msg({ key_id: 'K-3', ts: NOW + 5000 }));
  assert.equal(s.getLead('L-1').last_msg_ts, NOW + 5000);
  inbox.upsertMessage(msg({ key_id: 'K-1', ts: NOW + 99_999 }));
  assert.equal(s.getLead('L-1').last_msg_ts, NOW + 5000);
  assert.equal(row(s, 'K-1').ts, NOW);
  s.close();
});

test('stored text is capped at MAX_STORED_TEXT code points, never splitting a pair; a media message may have none', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  inbox.upsertMessage(msg({ key_id: 'K-long', text: 'a'.repeat(9000) }));
  assert.equal(row(s, 'K-long').text, 'a'.repeat(MAX_STORED_TEXT));
  inbox.upsertMessage(msg({ key_id: 'K-emoji', text: `${'a'.repeat(7999)}\u{1F600}b` }));
  const kept = row(s, 'K-emoji').text;
  assert.equal([...kept].length, MAX_STORED_TEXT);
  assert.ok(kept.endsWith('\u{1F600}'), 'the emoji is kept whole');
  inbox.upsertMessage(msg({ key_id: 'K-media', text: null, media_type: '[voice note]' }));
  assert.equal(row(s, 'K-media').text, null);
  assert.equal(row(s, 'K-media').media_type, '[voice note]');
  s.close();
});

test('upsertMessage refuses a bad direction or sender, and a missing key, lead or time', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  for (const bad of [
    { direction: 'sideways' }, { sender_kind: 'lisa' }, { sender_kind: undefined },
    // Only the client writes `in` (the schema's CHECK says so too): a mismatch is a bad sender.
    { direction: 'out' }, { sender_kind: 'staff' },
    { key_id: undefined }, { key_id: '' }, { lead_id: null },
    { ts: undefined }, { ts: null }, { ts: 'soon' },
  ]) {
    assert.throws(() => inbox.upsertMessage(msg(bad)), RangeError, JSON.stringify(bad));
  }
  assert.equal(count(s, 'wa_messages'), 0);
  assert.equal(s.getLead('L-1').last_msg_ts, null);
  s.close();
});

test('messagesFor returns the newest N of one chat, oldest first; a tie keeps the order they were stored in', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  chat(s, 'L-2');
  for (const [key, ts] of [['K-3', NOW + 3000], ['K-1', NOW + 1000], ['K-5', NOW + 5000], ['K-2', NOW + 2000], ['K-4a', NOW + 4000], ['K-4b', NOW + 4000]]) {
    inbox.upsertMessage(msg({ key_id: key, ts }));
  }
  inbox.upsertMessage(msg({ key_id: 'K-other', lead_id: 'L-2', ts: NOW + 9000 }));
  assert.deepEqual(inbox.messagesFor('L-1', { limit: 3 }).map((m) => m.key_id), ['K-4a', 'K-4b', 'K-5']);
  assert.deepEqual(inbox.messagesFor('L-1').map((m) => m.key_id), ['K-1', 'K-2', 'K-3', 'K-4a', 'K-4b', 'K-5']);
  assert.deepEqual(inbox.messagesFor('L-nope'), []);
  s.close();
});

test('newestTs and hasMessages look at one chat only', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  chat(s, 'L-2');
  assert.equal(inbox.newestTs('L-1'), null);
  assert.equal(inbox.hasMessages('L-1'), false);
  inbox.upsertMessage(msg({ key_id: 'K-1', ts: NOW }));
  inbox.upsertMessage(msg({ key_id: 'K-2', ts: NOW + 700, direction: 'out', sender_kind: 'owner_number' }));
  assert.equal(inbox.newestTs('L-1'), NOW + 700, 'either direction counts');
  assert.equal(inbox.hasMessages('L-1'), true);
  assert.equal(inbox.newestTs('L-2'), null);
  assert.equal(inbox.hasMessages('L-2'), false);
  s.close();
});

test('revision is the chat\'s own counter on its lead row: one up for every message, gap and staff or Dana send written for it and every such send leaving pending, never for one seen again', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  chat(s, 'L-2', { wa_jid: '966500000002@s.whatsapp.net' });
  assert.equal(inbox.revision('L-1'), 0, 'nothing stored yet');
  let last = 0;
  const grew = (label) => {
    const r = inbox.revision('L-1');
    assert.equal(r, last + 1, `${label}: ${r} is one more than ${last}`);
    assert.equal(s.getLead('L-1').chat_rev, r, `${label}: kept on the lead row`);
    last = r;
  };
  const same = (label) => assert.equal(inbox.revision('L-1'), last, label);

  inbox.upsertMessage(msg({ key_id: 'K-1', ts: NOW }));
  grew('a message');
  // Timestamps cannot tell these apart from what a page already showed; the revision can.
  inbox.upsertMessage(msg({ key_id: 'K-2', ts: NOW, direction: 'out', sender_kind: 'owner_number' }));
  grew('a message in the same second as the newest');
  inbox.upsertMessage(msg({ key_id: 'K-0', ts: NOW - 5_000 }));
  grew('a message stamped before the newest');
  inbox.upsertMessage(msg({ key_id: 'K-2', ts: NOW, direction: 'out', sender_kind: 'staff', sender_user_id: 'USR-1', status: 'sent' }));
  same('a message seen again — its sender corrected, its status set — is nothing new');

  inbox.insertOutbox(out({ send_id: 'SND-1' }));
  grew('a staff send on its way');
  inbox.insertOutbox(out({ send_id: 'SND-1', text: 'a double submit' }));
  same('a double submit of the same send id writes nothing');
  // A page drawn while the send was on its way showed it pending; whatever became of it
  // (failed, or "not sure it went") is news that page does not have.
  inbox.updateOutbox('SND-1', { status: 'uncertain', error: 'timeout' });
  grew('a send leaving pending');
  inbox.updateOutbox('SND-1', { status: 'uncertain', error: 'timeout again' });
  same('a settled send written again with the same status');
  inbox.updateOutbox('SND-1', { status: 'accepted', key_id: 'K-2' });
  same('only leaving pending counts, not moving between settled statuses');
  assert.equal(inbox.updateOutbox('SND-nope', { status: 'failed' }), false);
  same('a send id with no row');
  // A pending send cut off by a restart is marked "not sure it went": the same news.
  inbox.insertOutbox(out({ send_id: 'SND-cut' }));
  grew('another staff send on its way');
  assert.equal(inbox.markStalePending(Number.MAX_SAFE_INTEGER), 1, 'the one pending send');
  assert.equal(inbox.getOutbox('SND-cut').status, 'uncertain');
  grew('a pending send marked interrupted');
  assert.equal(inbox.markStalePending(Number.MAX_SAFE_INTEGER), 0);
  same('nothing left pending, nothing marked');
  inbox.insertOutbox(out({ send_id: 'SND-2', sender_kind: 'dana', status: 'failed' }));
  grew('a Dana send, whatever its status');
  inbox.insertOutbox(out({ send_id: 'SND-3', sender_kind: 'dana' }));
  grew('a Dana send on its way');
  inbox.updateOutbox('SND-3', { status: 'failed', error: 'http_400' });
  grew('a Dana send leaving pending');

  inbox.upsertMessage(msg({ key_id: 'K-other', lead_id: 'L-2', jid: '966500000002@s.whatsapp.net' }));
  inbox.insertOutbox(out({ send_id: 'SND-other', lead_id: 'L-2' }));
  inbox.insertOutbox(out({ send_id: 'SND-other-2', lead_id: 'L-2' }));
  inbox.insertOutbox(out({ send_id: 'SND-code', lead_id: null, sender_kind: 'code', text: null }));
  inbox.insertOutbox(out({ send_id: 'SND-code-2', lead_id: null, sender_kind: 'code', text: null }));
  inbox.insertOutbox(out({ send_id: 'SND-note', sender_kind: 'note' }));
  inbox.insertOutbox(out({ send_id: 'SND-note-2', sender_kind: 'note' }));
  inbox.insertOutbox(out({ send_id: 'SND-nolead', lead_id: null }));
  same("another chat's messages and sends, a login code, a note and a send with no chat are not this chat's thread");
  assert.equal(inbox.revision('L-2'), 3);
  inbox.updateOutbox('SND-code', { status: 'accepted', key_id: 'K-code' });
  inbox.updateOutbox('SND-note', { status: 'accepted', key_id: 'K-note' });
  inbox.updateOutbox('SND-nolead', { status: 'failed', error: 'http_400' });
  same('a login code, a note of this chat or a send with no chat leaving pending');
  assert.equal(inbox.revision('L-2'), 3);
  assert.equal(inbox.markStalePending(Number.MAX_SAFE_INTEGER), 4, "L-2's two sends, a login code and a note");
  same('a note of this chat marked interrupted is not a send to its client');
  assert.equal(inbox.revision('L-2'), 4, "L-2's two sends marked interrupted move L-2 on, once");
  inbox.upsertMessage(msg({ key_id: 'K-3', ts: NOW + 1_000 }));
  grew('a message after rows of other chats');
  // "A message could not be loaded" is a line in the thread a replier must see.
  assert.equal(inbox.addGap({ key_id: 'K-gap', lead_id: 'L-1', ts: NOW, reason: 'failed' }), true);
  grew('a gap');
  assert.equal(inbox.addGap({ key_id: 'K-gap', lead_id: 'L-1', ts: NOW, reason: 'failed' }), false);
  same('the same gap again writes nothing');
  inbox.addGap({ key_id: 'K-gap-2', lead_id: 'L-2', ts: NOW, reason: 'failed' });
  inbox.addGap({ key_id: 'K-gap-3', lead_id: null, ts: NOW, reason: 'failed' });
  assert.equal(inbox.revision('L-2'), 5, "L-2's gap moves L-2");
  inbox.markRead('USR-1', 'L-1', NOW + 1_000);
  inbox.setHandler('L-1', 'USR-1');
  same("another chat's gap, a gap of no chat, a read mark or a handler is not this chat's thread");

  assert.equal(inbox.revision('L-nope'), 0);
  assert.equal(inbox.revision(null), 0);
  s.close();
});

test('revision never goes down and never comes back: leaving the inbox, a purge and each retention delete move it on', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  chat(s, 'L-2', { wa_jid: '966500000002@s.whatsapp.net' });
  chat(s, 'L-3', { wa_jid: '966500000003@s.whatsapp.net' });
  // L-1's rows are the newest in both tables, so the rowids a purge frees are its own:
  // a revision read off rowids would hand out the same numbers again after it.
  inbox.upsertMessage(msg({ key_id: 'K-2a', lead_id: 'L-2', jid: '966500000002@s.whatsapp.net', ts: NOW + 10 * DAY }));
  inbox.insertOutbox(out({ send_id: 'SND-2a', lead_id: 'L-2' }));
  inbox.upsertMessage(msg({ key_id: 'K-1' }));
  inbox.insertOutbox(out({ send_id: 'SND-1' }));
  const seen = [inbox.revision('L-1')];
  const moved = (label) => {
    const r = inbox.revision('L-1');
    assert.ok(Number.isSafeInteger(r), `${label}: a whole number`);
    assert.ok(r > Math.max(...seen), `${label}: ${r} is above every revision this chat had before (${seen.join(', ')})`);
    seen.push(r);
  };
  const l2 = inbox.revision('L-2');

  inbox.leaveInbox('L-1');
  moved('Not a client: the thread is emptied');
  inbox.setInboxState('L-1', 'in');
  inbox.upsertMessage(msg({ key_id: 'K-again' }));
  moved('moved back in, the client writes again');
  inbox.insertOutbox(out({ send_id: 'SND-again' }));
  moved('and is answered again');
  inbox.purgeLead('L-1');
  moved('a purge on its own (a number put on the never list)');
  inbox.upsertMessage(msg({ key_id: 'K-late', ts: NOW + 60_000 }));
  moved('a message after it');

  // Retention (D11): L-1's last message (NOW + 60 s) is past the cutoff, L-2's is not.
  const before = inbox.revision('L-1');
  // `outbox`: the two stubs L-1's earlier purges left (no text, no chat) go with it.
  assert.deepEqual(inbox.retentionPurge(NOW + DAY), { leads: 1, messages: 1, outbox: 2 });
  moved('the retention purge takes its messages');
  assert.ok(inbox.revision('L-1') > before);
  assert.equal(inbox.revision('L-2'), l2, 'a chat the purge did not touch keeps its revision');

  // A chat with no message left keeps only its sends, and retention deletes those directly.
  inbox.insertOutbox(out({ send_id: 'SND-3', lead_id: 'L-3', jid: '966500000003@s.whatsapp.net', status: 'failed' }));
  const l3 = inbox.revision('L-3');
  const l1 = inbox.revision('L-1');
  assert.deepEqual(inbox.retentionPurge(NOW + DAY), { leads: 0, messages: 0, outbox: 1 }, "L-3's failed send");
  assert.equal(inbox.revision('L-3'), l3 + 1, 'a send deleted by retention moves its chat on');
  assert.equal(inbox.revision('L-1'), l1, 'nothing of L-1 was left to delete');
  assert.equal(inbox.revision('L-2'), l2);
  assert.deepEqual(inbox.retentionPurge(NOW + DAY), { leads: 0, messages: 0, outbox: 0 });
  assert.equal(inbox.revision('L-3'), l3 + 1, 'a purge that deletes nothing moves nothing');
  s.close();
});

test('the revision moves in the same transaction as the write it counts: when it cannot move, nothing is written', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  chat(s, 'L-2', { wa_jid: '966500000002@s.whatsapp.net' });
  inbox.upsertMessage(msg({ key_id: 'K-1', ts: NOW + 10 * DAY }));
  inbox.insertOutbox(out({ send_id: 'SND-1' }));
  inbox.insertOutbox(out({ send_id: 'SND-2', lead_id: 'L-2', jid: '966500000002@s.whatsapp.net', status: 'failed' }));
  s.db.exec("CREATE TRIGGER no_rev BEFORE UPDATE OF chat_rev ON leads BEGIN SELECT RAISE(ABORT, 'no_rev'); END");

  assert.throws(() => inbox.upsertMessage(msg({ key_id: 'K-new' })), /no_rev/);
  assert.equal(inbox.messageByKey('K-new'), null, 'the message is not stored');
  assert.equal(s.getLead('L-1').last_msg_ts, NOW + 10 * DAY);
  assert.throws(() => inbox.insertOutbox(out({ send_id: 'SND-new' })), /no_rev/);
  assert.equal(inbox.getOutbox('SND-new'), null, 'the send is not written');
  assert.throws(() => inbox.updateOutbox('SND-1', { status: 'accepted', key_id: 'K-1' }), /no_rev/);
  assert.deepEqual([inbox.getOutbox('SND-1').status, inbox.getOutbox('SND-1').key_id], ['pending', null], 'the send is not settled');
  assert.throws(() => inbox.markStalePending(Number.MAX_SAFE_INTEGER), /no_rev/);
  assert.equal(inbox.getOutbox('SND-1').status, 'pending', 'nor marked interrupted');
  assert.throws(() => inbox.addGap({ key_id: 'K-gap', lead_id: 'L-1', ts: NOW, reason: 'failed' }), /no_rev/);
  assert.deepEqual(inbox.gapsFor('L-1'), [], 'the gap is not written');
  assert.throws(() => inbox.leaveInbox('L-1'), /no_rev/);
  assert.equal(inbox.countMessages('L-1'), 1, 'the thread is not purged');
  assert.equal(s.getLead('L-1').inbox_state, 'in', 'and the chat has not left');
  // L-1's last message is ten days out, so only L-2's lone send is due: the direct delete.
  assert.throws(() => inbox.retentionPurge(NOW + DAY), /no_rev/);
  assert.equal(inbox.getOutbox('SND-2').status, 'failed', "retention's send delete is undone");
  assert.equal(inbox.revision('L-1'), 2);

  // What the revision does not count still goes through.
  inbox.upsertMessage(msg({ key_id: 'K-1', status: 'read' }));
  assert.equal(inbox.updateOutbox('SND-2', { status: 'failed', error: 'http_400' }), true, 'a settled send written again');
  assert.equal(row(s, 'K-1').status, 'read');
  assert.equal(inbox.getOutbox('SND-2').error, 'http_400');
  s.db.exec('DROP TRIGGER no_rev');
  s.close();
});

test('messageByKey returns the stored message with that WhatsApp id, or null', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  inbox.upsertMessage(msg({ key_id: 'K-1', direction: 'out', sender_kind: 'owner_number' }));
  assert.deepEqual([inbox.messageByKey('K-1').lead_id, inbox.messageByKey('K-1').sender_kind], ['L-1', 'owner_number']);
  assert.equal(inbox.messageByKey('K-nope'), null);
  assert.equal(inbox.messageByKey(null), null);
  assert.equal(inbox.messageByKey(''), null);
  s.close();
});

test('insertOutbox writes a pending row once; a second insert of the same send_id returns the row already there', () => {
  const { s, inbox, tick } = harness();
  const first = inbox.insertOutbox(out());
  assert.equal(first.inserted, true);
  assert.deepEqual(first.row, {
    send_id: 'SND-1', lead_id: 'L-1', jid: JID, text: 'on my way', user_id: 'USR-1', sender_kind: 'staff',
    status: 'pending', key_id: null, created: NOW, updated: NOW, error: null, covers_ts: null,
    media_kind: null, guarded: 0, attach_id: null, staff_media: null, // v8 (db.mjs): a text send, never through the reply guard
    origin: null, // v9 (db.mjs): no Bona Reach send
  });
  tick(1000);
  const again = inbox.insertOutbox(out({ text: 'something else', user_id: 'USR-2' }));
  assert.equal(again.inserted, false);
  assert.deepEqual(again.row, first.row);
  assert.equal(count(s, 'wa_outbox'), 1);
  s.close();
});

test('a login-code row never stores its text, whatever the caller passes', () => {
  const { s, inbox } = harness();
  const { row: code } = inbox.insertOutbox({ send_id: 'SND-code', jid: '966500000002@s.whatsapp.net', text: 'Bona dashboard code: 123456 (valid 10 min)', sender_kind: 'code' });
  assert.equal(code.text, null);
  assert.equal(code.lead_id, null);
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM wa_outbox WHERE text LIKE '%123456%'").get().n, 0);
  s.close();
});

test('insertOutbox refuses an unknown kind or status and a missing send_id or jid', () => {
  const { s, inbox } = harness();
  for (const bad of [{ sender_kind: 'sms' }, { status: 'sent' }, { send_id: undefined }, { send_id: '' }, { jid: null }, { jid: '' }]) {
    assert.throws(() => inbox.insertOutbox(out(bad)), RangeError, JSON.stringify(bad));
  }
  assert.equal(count(s, 'wa_outbox'), 0);
  s.close();
});

test('getOutbox, outboxByKey and updateOutbox: a key is recorded, an error is capped, a missing field is kept', () => {
  const { s, inbox, tick } = harness();
  inbox.insertOutbox(out());
  inbox.insertOutbox(out({ send_id: 'SND-2' }));
  assert.equal(inbox.getOutbox('SND-nope'), null);
  assert.equal(inbox.outboxByKey(null), null);
  assert.equal(inbox.outboxByKey(''), null, 'rows still waiting for a key are not "the row for" an empty key');

  tick(2000);
  assert.equal(inbox.updateOutbox('SND-1', { status: 'accepted', key_id: 'KEY-9' }), true);
  const accepted = inbox.getOutbox('SND-1');
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.key_id, 'KEY-9');
  assert.equal(accepted.updated, NOW + 2000);
  assert.equal(accepted.created, NOW);
  assert.equal(inbox.outboxByKey('KEY-9').send_id, 'SND-1');
  assert.equal(inbox.outboxByKey('KEY-nope'), null);

  assert.equal(inbox.updateOutbox('SND-2', { status: 'failed', error: 'x'.repeat(500) }), true);
  assert.equal(inbox.getOutbox('SND-2').error.length, 200);
  inbox.updateOutbox('SND-2', { status: 'uncertain' });
  assert.equal(inbox.getOutbox('SND-2').error, 'x'.repeat(200), 'left out means kept');
  assert.equal(inbox.getOutbox('SND-2').key_id, null);
  inbox.updateOutbox('SND-2', { status: 'uncertain', error: null });
  assert.equal(inbox.getOutbox('SND-2').error, null, 'null clears');

  assert.equal(inbox.updateOutbox('SND-nope', { status: 'failed' }), false);
  assert.throws(() => inbox.updateOutbox('SND-1', { status: 'sent' }), RangeError);
  assert.throws(() => inbox.updateOutbox('SND-1', {}), RangeError);
  s.close();
});

test('a second "accepted" never moves the first acceptance time: updated stays, whichever of the two comes first (PLAN T07, PR-B2 #94)', () => {
  const { s, inbox, tick } = harness();
  chat(s, 'L-1');
  inbox.insertOutbox(out({ send_id: 'SND-1', sender_kind: 'dana' }));
  const rev = inbox.revision('L-1');
  // The first acceptance (the poller's match of WhatsApp's copy, or the HTTP 2xx) is the answer time.
  tick(3000);
  assert.equal(inbox.updateOutbox('SND-1', { status: 'accepted', key_id: 'K-1' }), true);
  assert.equal(inbox.revision('L-1'), rev + 1, 'leaving pending moves the chat on once');
  // The other one comes back nine seconds later with the same key: nothing changes, and the row is there.
  tick(9000);
  assert.equal(inbox.updateOutbox('SND-1', { status: 'accepted', key_id: 'K-1' }), true);
  const fields = (r) => ({ status: r.status, key_id: r.key_id, updated: r.updated, error: r.error });
  assert.deepEqual(fields(inbox.getOutbox('SND-1')), { status: 'accepted', key_id: 'K-1', updated: NOW + 3000, error: null });
  // A 2xx names its send exactly (wa-send.mjs), so its key is still recorded, but not as a new time.
  tick(1000);
  inbox.updateOutbox('SND-1', { status: 'accepted', key_id: 'K-exact' });
  assert.deepEqual(fields(inbox.getOutbox('SND-1')), { status: 'accepted', key_id: 'K-exact', updated: NOW + 3000, error: null });
  assert.equal(inbox.revision('L-1'), rev + 1, 'a send accepted again is no news');
  // Any other move still stamps its own time: uncertain → accepted, accepted → failed.
  inbox.insertOutbox(out({ send_id: 'SND-2' }));
  inbox.updateOutbox('SND-2', { status: 'uncertain' });
  tick(2000);
  inbox.updateOutbox('SND-2', { status: 'accepted', key_id: 'K-2' });
  assert.equal(inbox.getOutbox('SND-2').updated, NOW + 15_000);
  tick(2000);
  inbox.updateOutbox('SND-2', { status: 'failed' });
  assert.equal(inbox.getOutbox('SND-2').updated, NOW + 17_000);
  s.close();
});

test('resolveUncertain finds the oldest unresolved send of the same lead with the same text; accepted and keyed rows never match', () => {
  const { s, inbox, at } = harness();
  const text = 'see you at 5';
  at(NOW - 1000);
  inbox.insertOutbox(out({ send_id: 'SND-accepted', text, status: 'accepted' }));
  inbox.insertOutbox(out({ send_id: 'SND-keyed', text, status: 'uncertain' }));
  inbox.updateOutbox('SND-keyed', { status: 'uncertain', key_id: 'KEY-7' });
  inbox.insertOutbox(out({ send_id: 'SND-failed', text, status: 'failed' }));
  at(NOW);
  inbox.insertOutbox(out({ send_id: 'SND-old', text, status: 'uncertain' }));
  inbox.insertOutbox(out({ send_id: 'SND-other-text', text: 'see you at 6', status: 'uncertain' }));
  inbox.insertOutbox(out({ send_id: 'SND-other-lead', lead_id: 'L-2', text, status: 'uncertain' }));
  at(NOW + 10_000);
  inbox.insertOutbox(out({ send_id: 'SND-new', text }));

  assert.equal(inbox.resolveUncertain({ leadId: 'L-1', text, ts: NOW + 5000 }).send_id, 'SND-old', 'the oldest wins');
  assert.equal(inbox.resolveUncertain({ leadId: 'L-2', text, ts: NOW + 5000 }).send_id, 'SND-other-lead');
  assert.equal(inbox.resolveUncertain({ leadId: 'L-1', text: 'see you at 6', ts: NOW }).send_id, 'SND-other-text');
  assert.equal(inbox.resolveUncertain({ leadId: 'L-1', text: 'see you at 5 ', ts: NOW }), null, 'the text must be identical');
  assert.equal(inbox.resolveUncertain({ leadId: 'L-1', text: 'See you at 5', ts: NOW }), null);
  assert.equal(inbox.resolveUncertain({ leadId: 'L-1', text: null, ts: NOW }), null);
  assert.equal(inbox.resolveUncertain({ leadId: 'L-3', text, ts: NOW }), null);
  assert.equal(inbox.getOutbox('SND-old').status, 'uncertain', 'read-only: nothing is resolved here');
  assert.equal(inbox.getOutbox('SND-old').key_id, null);
  s.close();
});

test('resolveUncertain matches within two minutes of the send either way, edges included', () => {
  const { s, inbox } = harness();
  inbox.insertOutbox(out({ send_id: 'SND-edge', lead_id: 'L-3', text: 'ok', status: 'pending' }));
  const find = (ts, extra = {}) => inbox.resolveUncertain({ leadId: 'L-3', text: 'ok', ts, ...extra })?.send_id ?? null;
  assert.equal(find(NOW + 120_000), 'SND-edge');
  assert.equal(find(NOW + 120_001), null);
  assert.equal(find(NOW - 120_000), 'SND-edge');
  assert.equal(find(NOW - 120_001), null);
  assert.equal(find(NOW + 1000, { windowMs: 1000 }), 'SND-edge');
  assert.equal(find(NOW + 1001, { windowMs: 1000 }), null);
  s.close();
});

test('resolveUncertain keeps a caption to brochure rows and a text to text rows (document: true → a Dana row with media_kind document only)', () => {
  const { s, inbox, at } = harness();
  const text = 'Here is the brochure';
  // The oldest of each kind first, so "the oldest wins" alone would pick the wrong one every time.
  at(NOW - 2000);
  inbox.insertOutbox(out({ send_id: 'SND-staff', text, status: 'uncertain' }));
  at(NOW - 1000);
  inbox.insertOutbox(out({ send_id: 'SND-dana-text', text, sender_kind: 'dana', user_id: null, status: 'uncertain' }));
  at(NOW);
  inbox.insertOutbox(out({ send_id: 'SND-doc', text, sender_kind: 'dana', user_id: null, status: 'uncertain', media_kind: 'document' }));
  // A staff row can never carry a document (only Dana sends brochures), so a hand-made one is no match either.
  inbox.insertOutbox(out({ send_id: 'SND-staff-doc', text, status: 'uncertain', media_kind: 'document' }));
  const find = (o) => inbox.resolveUncertain({ leadId: 'L-1', text, ts: NOW + 5000, ...o })?.send_id ?? null;
  assert.equal(find({ document: true }), 'SND-doc');
  assert.equal(find({}), 'SND-staff', 'a text record: the oldest text row');
  inbox.updateOutbox('SND-staff', { status: 'accepted', key_id: 'K-staff' });
  inbox.updateOutbox('SND-dana-text', { status: 'accepted', key_id: 'K-dana' });
  assert.equal(find({}), null, 'a text record never takes a brochure row');
  assert.equal(find({ document: true }), 'SND-doc');
  inbox.updateOutbox('SND-doc', { status: 'accepted', key_id: 'K-doc' });
  assert.equal(find({ document: true }), null, "a document record never takes a text row, nor a staff row's document");
  s.close();
});

test('openOutboxFor lists the staff and Dana sends of one chat that did not surely go: newest 20, oldest first', () => {
  const { s, inbox, tick } = harness();
  inbox.insertOutbox(out({ send_id: 'SND-p' }));
  tick(1000);
  inbox.insertOutbox(out({ send_id: 'SND-u', sender_kind: 'dana', user_id: null, status: 'uncertain' }));
  tick(1000);
  inbox.insertOutbox(out({ send_id: 'SND-f', status: 'failed' }));
  tick(1000);
  inbox.insertOutbox(out({ send_id: 'SND-a', status: 'accepted' }));
  inbox.insertOutbox(out({ send_id: 'SND-code', sender_kind: 'code', status: 'failed' }));
  inbox.insertOutbox(out({ send_id: 'SND-note', sender_kind: 'note', status: 'failed' }));
  inbox.insertOutbox(out({ send_id: 'SND-x', lead_id: 'L-2', status: 'failed' }));
  assert.deepEqual(inbox.openOutboxFor('L-1').map((r) => r.send_id), ['SND-p', 'SND-u', 'SND-f']);
  assert.deepEqual(inbox.openOutboxFor('L-1', { sinceTs: NOW + 1000 }).map((r) => r.send_id), ['SND-u', 'SND-f']);

  for (let i = 1; i <= 20; i += 1) {
    tick(1000);
    inbox.insertOutbox(out({ send_id: `SND-f${String(i).padStart(2, '0')}`, status: 'failed' }));
  }
  const open = inbox.openOutboxFor('L-1').map((r) => r.send_id);
  assert.equal(open.length, 20);
  assert.equal(open[0], 'SND-f01');
  assert.equal(open[19], 'SND-f20');
  s.close();
});

test('countSentSince counts what may have gone in the window, and can leave the owner\'s own chat out', () => {
  const { s, inbox, at } = harness();
  const since = NOW - DAY;
  at(since - 1);
  inbox.insertOutbox(out({ send_id: 'SND-before', status: 'accepted' }));
  at(since);
  inbox.insertOutbox(out({ send_id: 'SND-edge', status: 'accepted' }));
  at(NOW);
  inbox.insertOutbox(out({ send_id: 'SND-p' }));
  inbox.insertOutbox(out({ send_id: 'SND-a', jid: '966500000002@s.whatsapp.net', status: 'accepted' }));
  inbox.insertOutbox(out({ send_id: 'SND-u', jid: '966500000003@s.whatsapp.net', status: 'uncertain' }));
  inbox.insertOutbox(out({ send_id: 'SND-f', jid: '966500000004@s.whatsapp.net', status: 'failed' }));
  inbox.insertOutbox({ send_id: 'SND-own', jid: OWNER_JID, sender_kind: 'code', status: 'accepted' });
  assert.equal(inbox.countSentSince(since), 5, 'the edge row counts; the failed one and the older one do not');
  assert.equal(inbox.countSentSince(since, { excludeJid: OWNER_JID }), 4);
  assert.equal(inbox.countSentSince(since + 1), 4);
  assert.equal(inbox.countSentSince(since, { excludeJid: null }), 5);
  s.close();
});

test('markStalePending turns pending rows older than the cutoff into uncertain (interrupted), once', () => {
  const { s, inbox, at } = harness();
  at(NOW - 200_000);
  inbox.insertOutbox(out({ send_id: 'SND-stale' }));
  inbox.insertOutbox(out({ send_id: 'SND-accepted', status: 'accepted' }));
  at(NOW - 300_000);
  inbox.insertOutbox(out({ send_id: 'SND-uncertain', status: 'uncertain' }));
  at(NOW - 120_000);
  inbox.insertOutbox(out({ send_id: 'SND-edge' }));
  at(NOW);
  inbox.insertOutbox(out({ send_id: 'SND-fresh' }));
  assert.equal(inbox.markStalePending(NOW - 120_000), 1);
  const stale = inbox.getOutbox('SND-stale');
  assert.equal(stale.status, 'uncertain');
  assert.equal(stale.error, 'interrupted');
  assert.equal(stale.updated, NOW);
  assert.equal(inbox.getOutbox('SND-edge').status, 'pending', 'exactly at the cutoff is not older than it');
  assert.equal(inbox.getOutbox('SND-fresh').status, 'pending');
  assert.equal(inbox.getOutbox('SND-accepted').status, 'accepted');
  assert.equal(inbox.getOutbox('SND-uncertain').error, null);
  assert.equal(inbox.markStalePending(NOW - 120_000), 0);
  s.close();
});

test('pruneCodeRows deletes login-code rows and purge stubs older than the cutoff, never a chat\'s sends', () => {
  const { s, inbox, at } = harness();
  at(NOW - 3 * DAY);
  inbox.insertOutbox({ send_id: 'SND-code-old', jid: JID, sender_kind: 'code', status: 'accepted' });
  inbox.insertOutbox(out({ send_id: 'SND-staff-old', status: 'accepted' }));
  // What purgeLead leaves of a send: no text, no chat.
  inbox.insertOutbox(out({ send_id: 'SND-stub-old', lead_id: null, text: null, status: 'accepted' }));
  at(NOW - DAY);
  inbox.insertOutbox({ send_id: 'SND-code-new', jid: JID, sender_kind: 'code', status: 'accepted' });
  inbox.insertOutbox(out({ send_id: 'SND-stub-new', lead_id: null, text: null, status: 'accepted' }));
  assert.equal(inbox.pruneCodeRows(NOW - 2 * DAY), 2);
  assert.equal(inbox.getOutbox('SND-code-old'), null);
  assert.equal(inbox.getOutbox('SND-stub-old'), null);
  assert.ok(inbox.getOutbox('SND-code-new'));
  assert.ok(inbox.getOutbox('SND-stub-new'));
  assert.ok(inbox.getOutbox('SND-staff-old'));
  s.close();
});

test('markRead never moves backwards, is per person, and shrugs off a chat with nothing to mark', () => {
  const { s, inbox } = harness();
  const mark = (user, leadId) => s.db.prepare('SELECT last_read_ts FROM inbox_reads WHERE user_id = ? AND lead_id = ?').get(user, leadId)?.last_read_ts ?? null;
  assert.equal(inbox.markRead('USR-1', 'L-1', NOW), true);
  assert.equal(mark('USR-1', 'L-1'), NOW);
  inbox.markRead('USR-1', 'L-1', NOW - 50);
  assert.equal(mark('USR-1', 'L-1'), NOW, 'an old page submitted late does not un-read anything');
  inbox.markRead('USR-1', 'L-1', NOW + 200);
  assert.equal(mark('USR-1', 'L-1'), NOW + 200);
  inbox.markRead('USR-2', 'L-1', NOW - 999);
  assert.equal(mark('USR-2', 'L-1'), NOW - 999);
  assert.equal(mark('USR-1', 'L-1'), NOW + 200);
  assert.equal(inbox.markRead('USR-1', 'L-1', null), false);
  assert.equal(inbox.markRead(null, 'L-1', NOW), false);
  assert.equal(inbox.markRead('USR-1', '', NOW), false);
  assert.equal(count(s, 'inbox_reads'), 2);
  s.close();
});

/**
 * Chats for the list tests. For a reader with no read marks and an account from before
 * every message: B has 2 unread, G 1; A was read up to its last inbound message; C has no
 * messages yet. D (no WhatsApp id), E (unsure) and F (out) are not inbox chats.
 */
function listScene() {
  const h = harness();
  const { s, inbox, team } = h;
  const owner = team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const sara = team.addUser({ name: 'Sara', phone: '0500000011' });
  const gone = team.addUser({ name: 'Gone', phone: '0500000012' });
  team.deactivateUser(gone.user_id);
  chat(s, 'A', { wa_jid: '966500000021@s.whatsapp.net', handler_user_id: sara.user_id, click_ids: { fbclid: 'IwAR1' } });
  chat(s, 'B', { wa_jid: null, wa_lid: '272516946294519@lid' });
  chat(s, 'C', { wa_jid: '966500000023@s.whatsapp.net', inbox_since: NOW - 1000 });
  chat(s, 'D', { wa_jid: null, phone_e164: '966500000024', channel: 'form' });
  chat(s, 'E', { wa_jid: '966500000025@s.whatsapp.net', inbox_state: 'unsure', inbox_since: null });
  chat(s, 'F', { wa_jid: '966500000026@s.whatsapp.net', inbox_state: 'out', inbox_since: null });
  chat(s, 'G', { wa_jid: '966500000027@s.whatsapp.net', handler_user_id: gone.user_id });
  inbox.upsertMessage(msg({ key_id: 'A-1', lead_id: 'A', text: 'is the villa free?', ts: NOW - 5000 }));
  inbox.upsertMessage(msg({ key_id: 'A-2', lead_id: 'A', direction: 'out', sender_kind: 'staff', sender_user_id: sara.user_id, text: 'yes, come on Sunday', ts: NOW - 4000 }));
  inbox.upsertMessage(msg({ key_id: 'B-1', lead_id: 'B', text: 'hello', ts: NOW - 9000 }));
  inbox.upsertMessage(msg({ key_id: 'B-2', lead_id: 'B', text: null, media_type: '[image]', ts: NOW - 8000 }));
  inbox.upsertMessage(msg({ key_id: 'E-1', lead_id: 'E', ts: NOW - 100 }));
  inbox.upsertMessage(msg({ key_id: 'F-1', lead_id: 'F', ts: NOW - 100 }));
  inbox.upsertMessage(msg({ key_id: 'G-1', lead_id: 'G', ts: NOW - 20_000 }));
  inbox.markRead(owner.user_id, 'A', NOW - 5000);
  return { ...h, owner, sara };
}

test('listInbox shows inbox chats only: unread first, then the most recent, with the last message and the handler', () => {
  const { s, inbox, owner } = listScene();
  const rows = inbox.listInbox({ userId: owner.user_id });
  assert.deepEqual(rows.map((r) => r.lead_id), ['B', 'G', 'C', 'A']);
  assert.deepEqual(rows.map((r) => r.unread), [2, 1, 0, 0]);

  const a = rows.find((r) => r.lead_id === 'A');
  assert.equal(a.last_text, 'yes, come on Sunday');
  assert.equal(a.last_media, null);
  assert.equal(a.last_direction, 'out');
  assert.equal(a.last_sender_kind, 'staff');
  assert.equal(a.handler_name, 'Sara');
  assert.equal(a.stage, 'new');
  assert.equal(a.inbox_state, 'in');
  assert.equal(a.last_msg_ts, NOW - 4000);
  assert.deepEqual(a.click_ids, { fbclid: 'IwAR1' }, 'JSON columns read the way getLead() reads them');

  const b = rows.find((r) => r.lead_id === 'B');
  assert.equal(b.last_text, null);
  assert.equal(b.last_media, '[image]');
  assert.equal(b.last_direction, 'in');
  assert.equal(b.last_sender_kind, 'client');
  assert.equal(b.handler_name, null);

  const c = rows.find((r) => r.lead_id === 'C');
  assert.equal(c.last_text, null);
  assert.equal(c.last_direction, null);
  assert.equal(rows.find((r) => r.lead_id === 'G').handler_name, null, 'a deactivated handler is nobody');

  assert.deepEqual(inbox.listInbox({ userId: owner.user_id, limit: 2 }).map((r) => r.lead_id), ['B', 'G']);
  s.close();
});

test('unread counts only messages after the person\'s read mark, or after their account was made', () => {
  const { s, inbox, owner, sara } = listScene();
  // Sara's account is newer than G's message: it is not unread for her.
  const late = inbox.listInbox({ userId: sara.user_id, userCreated: NOW - 10_000 });
  assert.deepEqual(late.map((r) => r.lead_id), ['A', 'B', 'C', 'G']);
  assert.deepEqual(late.map((r) => r.unread), [1, 2, 0, 0], 'A-1 is unread for Sara: the owner\'s read mark is his own');
  inbox.markRead(owner.user_id, 'B', NOW - 9000);
  assert.equal(inbox.listInbox({ userId: owner.user_id }).find((r) => r.lead_id === 'B').unread, 1);
  s.close();
});

test('unreadSpan and countMessages: every message from the oldest unread one on (the list\'s unread rule, both directions), and every message a chat holds', () => {
  const { s, inbox, owner, sara } = listScene();
  // B, C and G hold client messages only: the span is the unread count the list shows.
  for (const leadId of ['B', 'C', 'G']) {
    const listed = (userId, userCreated) => inbox.listInbox({ userId, userCreated }).find((r) => r.lead_id === leadId).unread;
    assert.equal(inbox.unreadSpan(leadId, { userId: owner.user_id }), listed(owner.user_id, 0), `${leadId} for the owner`);
    assert.equal(inbox.unreadSpan(leadId, { userId: sara.user_id, userCreated: NOW - 10_000 }), listed(sara.user_id, NOW - 10_000), `${leadId} for Sara`);
  }
  // A: the owner read A-1, so Sara's reply after it is not unread and there is no span.
  assert.equal(inbox.unreadSpan('A', { userId: owner.user_id }), 0);
  // Sara never opened A: A-1 is unread and her reply after it is inside the span.
  assert.equal(inbox.unreadSpan('A', { userId: sara.user_id, userCreated: NOW - 10_000 }), 2);
  // A new client message: the owner's span starts at it, not at the reply before it.
  inbox.upsertMessage(msg({ key_id: 'A-3', lead_id: 'A', text: 'and the price?', ts: NOW - 3000 }));
  assert.equal(inbox.unreadSpan('A', { userId: owner.user_id }), 1);
  assert.equal(inbox.unreadSpan('A', { userId: sara.user_id, userCreated: NOW - 10_000 }), 3);
  inbox.markRead(owner.user_id, 'B', NOW - 9000);
  assert.equal(inbox.unreadSpan('B', { userId: owner.user_id }), 1);
  assert.equal(inbox.unreadSpan('nope', { userId: owner.user_id }), 0);
  assert.equal(inbox.countMessages('B'), s.db.prepare("SELECT COUNT(*) AS n FROM wa_messages WHERE lead_id = 'B'").get().n);
  assert.ok(inbox.countMessages('B') >= 2);
  assert.equal(inbox.countMessages('nope'), 0);
  s.close();
});

test('unreadTotal is the same rule summed over every inbox chat, and nothing outside it', () => {
  const { s, inbox, owner, sara } = listScene();
  const sum = (rows) => rows.reduce((n, r) => n + r.unread, 0);
  assert.equal(inbox.unreadTotal({ userId: owner.user_id }), 3, 'E and F have unread messages but are not inbox chats');
  assert.equal(inbox.unreadTotal({ userId: owner.user_id }), sum(inbox.listInbox({ userId: owner.user_id })));
  assert.equal(inbox.unreadTotal({ userId: sara.user_id, userCreated: NOW - 10_000 }), 3);
  assert.equal(inbox.unreadTotal({ userId: sara.user_id, userCreated: NOW - 10_000 }), sum(inbox.listInbox({ userId: sara.user_id, userCreated: NOW - 10_000 })));
  inbox.markRead(owner.user_id, 'B', NOW);
  inbox.markRead(owner.user_id, 'G', NOW);
  assert.equal(inbox.unreadTotal({ userId: owner.user_id }), 0);
  assert.equal(inbox.unreadTotal({}), 4, 'no reader: every inbound message of every chat');
  s.close();
});

test('listInbox proofOnly (T08, DESIGN §13.2): only chats joined by proof, filtered before the limit; without it the list is exactly as before', () => {
  const { s, inbox, owner } = listScene();
  const before = inbox.listInbox({ userId: owner.user_id });
  // B (the unread one first) and G joined under the own-number rule; A and C by proof.
  s.updateLead('B', { inbox_via: 'own_number' });
  s.updateLead('G', { inbox_via: 'owner_test' });
  const all = inbox.listInbox({ userId: owner.user_id });
  assert.deepEqual(all.map((r) => r.lead_id), ['B', 'G', 'C', 'A'], 'inbox_via changes nothing without the option');
  assert.deepEqual(all.map(({ inbox_via: _via, ...r }) => r), before.map(({ inbox_via: _via, ...r }) => r));
  for (const off of [undefined, false, 0, null, 'true', 1]) {
    assert.deepEqual(inbox.listInbox({ userId: owner.user_id, proofOnly: off }), all, `proofOnly ${String(off)}: the old list, byte for byte`);
  }
  const proof = inbox.listInbox({ userId: owner.user_id, proofOnly: true });
  assert.deepEqual(proof.map((r) => r.lead_id), ['C', 'A'], 'the same order, own-number chats left out');
  assert.deepEqual(proof, all.filter((r) => r.inbox_via === null), 'the same rows as before, unread counts and last message included');
  assert.deepEqual(inbox.listInbox({ userId: owner.user_id, limit: 1, proofOnly: true }).map((r) => r.lead_id), ['C'], 'the limit counts only what is left');
  s.close();
});

test('listInbox breaks a tie by the newest row', () => {
  const { s, inbox } = harness();
  chat(s, 'T-1', { inbox_since: NOW - 1000 });
  chat(s, 'T-2', { inbox_since: NOW - 1000 });
  assert.deepEqual(inbox.listInbox({ userId: 'USR-1' }).map((r) => r.lead_id), ['T-2', 'T-1']);
  s.close();
});

test('listUnsure and countUnsure: unsure or unplaced chats only, newest first, with the first message\'s snippet', () => {
  const { s, inbox } = harness();
  lead(s, 'U1', { created: NOW - 3000, wa_jid: '966500000031@s.whatsapp.net', inbox_state: 'unsure' });
  s.addTouchpoint({ lead_id: 'U1', ts: NOW - 3000, channel: 'whatsapp', event_type: 'lead_created', meta: { match_method: 'keyword', snippet: 'is this bona?' } });
  lead(s, 'U2', { created: NOW - 2000, wa_lid: '111222333@lid' });
  s.db.prepare('INSERT INTO touchpoints (id, lead_id, ts, event_type, meta) VALUES (?,?,?,?,?)').run('tp-bad', 'U2', NOW - 2000, 'lead_created', '{not json');
  lead(s, 'U3', { created: NOW - 500, phone_e164: '966500000033', inbox_state: 'unsure' });
  lead(s, 'U4', { created: NOW - 400, wa_jid: '966500000034@s.whatsapp.net', inbox_state: 'in' });
  lead(s, 'U5', { created: NOW - 300, wa_jid: '966500000035@s.whatsapp.net', inbox_state: 'out' });
  lead(s, 'U6', { created: NOW - 1000, wa_jid: '966500000036@s.whatsapp.net', inbox_state: 'unsure' });
  s.addTouchpoint({ lead_id: 'U6', ts: NOW - 900, channel: 'whatsapp', event_type: 'stage_change', meta: { snippet: 'not the first message' } });

  const rows = inbox.listUnsure();
  assert.deepEqual(rows.map((r) => r.lead_id), ['U6', 'U2', 'U1']);
  assert.deepEqual(rows.map((r) => r.snippet), [null, null, 'is this bona?'], 'bad JSON meta shows no snippet instead of failing');
  assert.equal(rows[1].inbox_state, null, 'a chat not placed yet counts as unsure');
  assert.equal(inbox.countUnsure(), 3);
  assert.deepEqual(inbox.listUnsure({ limit: 1 }).map((r) => r.lead_id), ['U6']);
  s.close();
});

test('listUnsure({ first }): the tapped chat is always on the page and first, however many newer Unsure chats there are (U4)', () => {
  const { s, inbox } = harness();
  lead(s, 'OLD', { created: NOW - 30 * DAY, wa_jid: '966500000090@s.whatsapp.net', inbox_state: 'unsure' });
  for (let i = 0; i < 205; i += 1) lead(s, `N${i}`, { created: NOW - i, wa_jid: `9665100${String(i).padStart(5, '0')}@s.whatsapp.net`, inbox_state: 'unsure' });
  assert.ok(!inbox.listUnsure().some((r) => r.lead_id === 'OLD'), 'without first, the oldest falls off the 200');
  const rows = inbox.listUnsure({ first: 'OLD' });
  assert.equal(rows.length, 200);
  assert.equal(rows[0].lead_id, 'OLD');
  assert.deepEqual(rows.slice(1, 3).map((r) => r.lead_id), ['N0', 'N1'], 'the rest newest first');
  assert.equal(inbox.listUnsure({ first: 'NOPE' })[0].lead_id, 'N0', 'a first that matches nothing changes nothing');
  assert.equal(inbox.listUnsure({ first: 'OLD', limit: 1 })[0].lead_id, 'OLD');
  s.close();
});

test('addGap records a message that could not be read, once; gapsFor lists one chat oldest first', () => {
  const { s, inbox } = harness();
  assert.equal(inbox.addGap({ key_id: 'G-2', lead_id: 'L-1', jid: JID, ts: NOW + 10, reason: 'failed' }), true);
  assert.equal(inbox.addGap({ key_id: 'G-1', lead_id: 'L-1', ts: NOW, reason: 'failed' }), true);
  assert.equal(inbox.addGap({ key_id: 'G-1', lead_id: 'L-1', ts: NOW, reason: 'failed' }), false);
  inbox.addGap({ key_id: 'G-x', lead_id: 'L-2', ts: NOW, reason: 'failed' });
  assert.deepEqual(inbox.gapsFor('L-1'), [
    { key_id: 'G-1', lead_id: 'L-1', jid: null, ts: NOW, reason: 'failed' },
    { key_id: 'G-2', lead_id: 'L-1', jid: JID, ts: NOW + 10, reason: 'failed' },
  ]);
  assert.throws(() => inbox.addGap({ lead_id: 'L-1', ts: NOW, reason: 'failed' }), RangeError);
  s.close();
});

test('clearGap removes one gap by its key and says whether there was one', () => {
  const { s, inbox } = harness();
  inbox.addGap({ key_id: 'join:L-1:1', lead_id: 'L-1', ts: NOW - 1, reason: 'history_failed' });
  inbox.addGap({ key_id: 'K-2', lead_id: 'L-1', jid: JID, ts: NOW + 1, reason: 'failed' });
  assert.equal(inbox.clearGap('join:L-1:1'), true);
  assert.equal(inbox.clearGap('join:L-1:1'), false, 'already gone');
  assert.equal(inbox.clearGap(null), false);
  assert.deepEqual(inbox.gapsFor('L-1').map((g) => g.key_id), ['K-2']);
  s.close();
});

test('a message stored after all clears the gap its failure left; any other gap stays', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  inbox.addGap({ key_id: 'K-1', lead_id: 'L-1', jid: JID, ts: NOW, reason: 'failed' });
  inbox.addGap({ key_id: 'join:L-1:1', lead_id: 'L-1', ts: NOW - 1, reason: 'history_failed' });
  inbox.addGap({ key_id: 'K-2', lead_id: 'L-1', jid: JID, ts: NOW + 1, reason: 'failed' });
  inbox.upsertMessage(msg());
  assert.deepEqual(inbox.gapsFor('L-1').map((g) => g.key_id), ['join:L-1:1', 'K-2'],
    'the thread would otherwise show the message and "could not be loaded" for the same id');
  s.close();
});

test('setInboxState keeps the first joining time, sets it on joining, and clears it on leaving', () => {
  const { s, inbox, tick } = harness();
  lead(s, 'X', { wa_jid: JID, inbox_state: 'unsure' });
  lead(s, 'Y', { wa_jid: '966500000041@s.whatsapp.net' });
  lead(s, 'Z', { wa_jid: '966500000042@s.whatsapp.net', inbox_state: 'in', inbox_since: null });

  tick(1000);
  assert.equal(inbox.setInboxState('X', 'in', { since: NOW - 500 }), true);
  assert.equal(s.getLead('X').inbox_state, 'in');
  assert.equal(s.getLead('X').inbox_since, NOW - 500);
  assert.equal(s.getLead('X').updated, NOW + 1000);

  tick(1000);
  inbox.setInboxState('X', 'in', { since: NOW + 999 });
  assert.equal(s.getLead('X').inbox_since, NOW - 500, 'already in: the first joining time stays');
  assert.equal(s.getLead('X').updated, NOW + 2000);

  inbox.setInboxState('Y', 'in');
  assert.equal(s.getLead('Y').inbox_since, NOW + 2000, 'since defaults to now');
  inbox.setInboxState('Z', 'in', { since: NOW - 7 });
  assert.equal(s.getLead('Z').inbox_since, NOW - 7, 'an in chat missing its time gets one');

  inbox.setInboxState('X', 'unsure');
  assert.equal(s.getLead('X').inbox_state, 'unsure');
  assert.equal(s.getLead('X').inbox_since, null);
  inbox.setInboxState('X', 'in', { since: NOW + 3000 });
  assert.equal(s.getLead('X').inbox_since, NOW + 3000, 'joining again starts again');
  inbox.setInboxState('X', 'out');
  assert.equal(s.getLead('X').inbox_state, 'out');
  assert.equal(s.getLead('X').inbox_since, null);

  assert.throws(() => inbox.setInboxState('X', 'maybe'), RangeError);
  assert.throws(() => inbox.setInboxState('X', null), RangeError);
  assert.equal(s.getLead('X').inbox_state, 'out');
  assert.equal(inbox.setInboxState('L-nope', 'in'), false);
  s.close();
});

test('setInboxState records the history floor on joining, keeps it while the chat stays in, and clears it on leaving', () => {
  const { s, inbox } = harness();
  lead(s, 'X', { wa_jid: JID, inbox_state: 'unsure' });
  lead(s, 'Y', { wa_jid: '966500000041@s.whatsapp.net' });
  lead(s, 'Z', { wa_jid: '966500000042@s.whatsapp.net', inbox_state: 'in', inbox_since: NOW - DAY });

  assert.equal(inbox.setInboxState('X', 'in', { since: NOW, historyFrom: NOW - OWNER_HISTORY_MS }), true);
  assert.equal(s.getLead('X').history_from, NOW - OWNER_HISTORY_MS, 'the owner vouched: 30 days back');
  inbox.setInboxState('X', 'in', { since: NOW + 5, historyFrom: NOW + 5 - JOIN_HISTORY_MS });
  assert.equal(s.getLead('X').history_from, NOW - OWNER_HISTORY_MS, 'already in: the floor it joined with stays');
  inbox.setInboxState('Y', 'in', { since: NOW - 100 });
  assert.equal(s.getLead('Y').history_from, NOW - 100 - JOIN_HISTORY_MS, 'a join always has a floor: by default the 24 h an automatic join keeps');
  inbox.setInboxState('Z', 'in', { since: NOW, historyFrom: NOW - 7 });
  assert.equal(s.getLead('Z').history_from, NOW - 7, 'an in chat missing its floor gets one');

  inbox.setInboxState('X', 'unsure');
  assert.equal(s.getLead('X').history_from, null, 'back on the Unsure list: no floor');
  inbox.setInboxState('X', 'in', { since: NOW + 10, historyFrom: NOW + 10 - JOIN_HISTORY_MS });
  assert.equal(s.getLead('X').history_from, NOW + 10 - JOIN_HISTORY_MS, 'joining again starts again');
  inbox.setInboxState('X', 'out');
  assert.equal(s.getLead('X').history_from, null, 'out: no floor');
  inbox.setInboxState('Y', 'in', { since: NOW, historyFrom: NOW - DAY });
  inbox.leaveInbox('Y');
  assert.equal(s.getLead('Y').history_from, null, 'Not a client clears it too');
  s.close();
});

test('setHandler and setNeedsHuman write the lead and say whether there was one', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  assert.equal(inbox.setHandler('L-1', 'USR-1'), true);
  assert.equal(s.getLead('L-1').handler_user_id, 'USR-1');
  assert.equal(inbox.setHandler('L-1', null), true);
  assert.equal(s.getLead('L-1').handler_user_id, null);
  assert.equal(inbox.setHandler('L-nope', 'USR-1'), false);

  assert.equal(inbox.setNeedsHuman('L-1', 1), true);
  assert.equal(s.getLead('L-1').needs_human, 1);
  inbox.setNeedsHuman('L-1', 0);
  assert.equal(s.getLead('L-1').needs_human, 0);
  inbox.setNeedsHuman('L-1', true);
  assert.equal(s.getLead('L-1').needs_human, 1);
  assert.equal(inbox.setNeedsHuman('L-nope', 1), false);
  s.close();
});

/** Two chats with a transcript each; L-1 also has a login-code row that names it. */
function purgeScene() {
  const h = harness();
  const { s, inbox } = h;
  chat(s, 'L-1', { handler_user_id: 'USR-1', needs_human: 1 });
  chat(s, 'L-2', { wa_jid: '966500000002@s.whatsapp.net' });
  inbox.upsertMessage(msg({ key_id: 'K-1', ts: NOW - 2000 }));
  inbox.upsertMessage(msg({ key_id: 'K-2', direction: 'out', sender_kind: 'staff', sender_user_id: 'USR-1', ts: NOW - 1000 }));
  inbox.upsertMessage(msg({ key_id: 'K-9', lead_id: 'L-2', ts: NOW - 500 }));
  inbox.insertOutbox(out({ send_id: 'SND-staff' }));
  inbox.insertOutbox(out({ send_id: 'SND-dana', sender_kind: 'dana', user_id: null }));
  inbox.insertOutbox({ send_id: 'SND-code-lead', lead_id: 'L-1', jid: JID, sender_kind: 'code' });
  inbox.insertOutbox({ send_id: 'SND-code', jid: JID, sender_kind: 'code' });
  inbox.insertOutbox(out({ send_id: 'SND-l2', lead_id: 'L-2' }));
  inbox.addGap({ key_id: 'G-1', lead_id: 'L-1', ts: NOW - 1500, reason: 'failed' });
  inbox.addGap({ key_id: 'G-9', lead_id: 'L-2', ts: NOW - 400, reason: 'failed' });
  inbox.markRead('USR-1', 'L-1', NOW);
  inbox.markRead('USR-2', 'L-1', NOW);
  inbox.markRead('USR-1', 'L-2', NOW);
  return h;
}

test('purgeLead deletes one chat\'s transcript and keeps login-code rows and every other chat', () => {
  const { s, inbox } = purgeScene();
  assert.deepEqual(inbox.purgeLead('L-1'), { messages: 2, outbox: 2, gaps: 1, reads: 2 });
  const l1 = s.getLead('L-1');
  assert.equal(l1.last_msg_ts, null);
  assert.equal(l1.inbox_state, 'in', 'purging is not leaving');
  assert.equal(inbox.hasMessages('L-1'), false);
  assert.ok(inbox.getOutbox('SND-code-lead'));
  assert.ok(inbox.getOutbox('SND-code'));
  // A send of the last 24 hours stays as a stub: no text, no chat — still counted against
  // the day, and its send id still never goes out a second time.
  for (const id of ['SND-staff', 'SND-dana']) {
    const stub = inbox.getOutbox(id);
    assert.deepEqual(
      { lead_id: stub.lead_id, text: stub.text, jid: stub.jid, status: stub.status, created: stub.created },
      { lead_id: null, text: null, jid: JID, status: 'pending', created: NOW },
      id,
    );
  }
  assert.deepEqual(inbox.openOutboxFor('L-1'), []);
  assert.deepEqual(inbox.gapsFor('L-1'), []);

  assert.deepEqual(inbox.messagesFor('L-2').map((m) => m.key_id), ['K-9']);
  assert.equal(s.getLead('L-2').last_msg_ts, NOW - 500);
  assert.ok(inbox.getOutbox('SND-l2'));
  assert.equal(inbox.gapsFor('L-2').length, 1);
  assert.equal(count(s, 'inbox_reads'), 1);
  assert.deepEqual(inbox.purgeLead('L-1'), { messages: 0, outbox: 0, gaps: 0, reads: 0 });
  s.close();
});

test('purgeLead deletes a send older than 24 hours outright; one of exactly 24 hours is still a stub', () => {
  const { s, inbox, at } = harness();
  chat(s, 'L-1');
  at(NOW - DAY - 1);
  inbox.insertOutbox(out({ send_id: 'SND-older', status: 'accepted' }));
  at(NOW - DAY);
  inbox.insertOutbox(out({ send_id: 'SND-edge', status: 'accepted' }));
  at(NOW);
  const counted = inbox.countSentSince(NOW - DAY);
  assert.deepEqual(inbox.purgeLead('L-1'), { messages: 0, outbox: 2, gaps: 0, reads: 0 });
  assert.equal(inbox.getOutbox('SND-older'), null, 'out of the day window: nothing left to guard');
  assert.equal(inbox.getOutbox('SND-edge').text, null);
  assert.equal(inbox.countSentSince(NOW - DAY), counted, 'the day count is what it was before the purge');
  s.close();
});

test('leaveInbox moves a chat out, purges it, and clears its handler and needs-human flag', () => {
  const { s, inbox } = purgeScene();
  assert.deepEqual(inbox.leaveInbox('L-1'), { messages: 2, outbox: 2, gaps: 1, reads: 2 });
  const l1 = s.getLead('L-1');
  assert.equal(l1.inbox_state, 'out');
  assert.equal(l1.inbox_since, null);
  assert.equal(l1.handler_user_id, null);
  assert.equal(l1.needs_human, 0);
  assert.equal(l1.last_msg_ts, null);
  assert.equal(inbox.hasMessages('L-1'), false);
  assert.equal(inbox.hasMessages('L-2'), true);
  s.close();
});

test('leaveInbox keeps the stop: a client who asked the assistant to stop is not answered by it when the chat comes back', () => {
  const { s, inbox } = purgeScene();
  s.updateLead('L-1', { dana_off: 1, dana_test: 1 });
  inbox.leaveInbox('L-1');
  assert.deepEqual([s.getLead('L-1').dana_off, s.getLead('L-1').dana_test], [1, 0], 'the stop stays; the test switch goes');
  // The owner moves it back in (nothing else brings an `out` chat back): still stopped, until a person lets it answer.
  inbox.setInboxState('L-1', 'in');
  assert.equal(s.getLead('L-1').dana_off, 1);
  // A chat nobody stopped leaves as before.
  inbox.leaveInbox('L-2');
  assert.equal(s.getLead('L-2').dana_off, 0);
  s.close();
});

test('leaveInbox is all or nothing: a failure half-way leaves the chat in, with its transcript', () => {
  const { s, inbox } = purgeScene();
  s.db.exec('DROP TABLE inbox_reads');
  assert.throws(() => inbox.leaveInbox('L-1'), /inbox_reads/);
  const l1 = s.getLead('L-1');
  assert.equal(l1.inbox_state, 'in');
  assert.equal(l1.handler_user_id, 'USR-1');
  assert.equal(l1.needs_human, 1);
  assert.equal(l1.last_msg_ts, NOW - 1000);
  assert.deepEqual(inbox.messagesFor('L-1').map((m) => m.key_id), ['K-1', 'K-2']);
  assert.ok(inbox.getOutbox('SND-staff'));
  s.close();
});

test('retentionPurge deletes the transcripts of chats silent since before the cutoff; lead rows stay', () => {
  const { s, inbox, at } = harness();
  const cutoff = NOW - RETENTION_MS;
  chat(s, 'OLD');
  chat(s, 'EDGE', { wa_jid: '966500000051@s.whatsapp.net' });
  chat(s, 'NEW', { wa_jid: '966500000052@s.whatsapp.net' });
  chat(s, 'EMPTY', { wa_jid: '966500000053@s.whatsapp.net', last_msg_ts: cutoff - 99 });
  inbox.upsertMessage(msg({ key_id: 'O-1', lead_id: 'OLD', ts: cutoff - 5000 }));
  inbox.upsertMessage(msg({ key_id: 'O-2', lead_id: 'OLD', ts: cutoff - 1 }));
  at(cutoff - 1);
  inbox.insertOutbox(out({ send_id: 'SND-old', lead_id: 'OLD' }));
  at(NOW);
  inbox.upsertMessage(msg({ key_id: 'E-1', lead_id: 'EDGE', ts: cutoff }));
  inbox.upsertMessage(msg({ key_id: 'N-1', lead_id: 'NEW', ts: NOW - 1000 }));

  assert.deepEqual(inbox.retentionPurge(cutoff), { leads: 1, messages: 2, outbox: 1 });
  assert.ok(s.getLead('OLD'), 'the lead row stays: it is attribution data');
  assert.equal(s.getLead('OLD').last_msg_ts, null);
  assert.equal(inbox.hasMessages('OLD'), false);
  assert.equal(inbox.getOutbox('SND-old'), null);
  assert.equal(inbox.hasMessages('EDGE'), true, 'exactly at the cutoff is not older than it');
  assert.equal(inbox.hasMessages('NEW'), true);
  assert.equal(s.getLead('EMPTY').last_msg_ts, cutoff - 99, 'nothing to delete: not counted, not touched');
  assert.deepEqual(inbox.retentionPurge(cutoff), { leads: 0, messages: 0, outbox: 0 });
  s.close();
});

test('retentionPurge also deletes the staff and Dana sends older than the cutoff of a chat with no stored message', () => {
  const { s, inbox, at } = harness();
  const cutoff = NOW - RETENTION_MS;
  // A chat whose replies never became messages (failed, or never read back), one that has
  // left the inbox, and one still talking: only the last keeps its old sends.
  chat(s, 'NOMSG');
  lead(s, 'GONE', { wa_jid: '966500000061@s.whatsapp.net', inbox_state: 'out' });
  chat(s, 'ALIVE', { wa_jid: '966500000062@s.whatsapp.net' });
  at(cutoff - 5000);
  inbox.insertOutbox(out({ send_id: 'SND-dana', lead_id: 'NOMSG', sender_kind: 'dana', user_id: null, text: 'Dana here' }));
  inbox.insertOutbox(out({ send_id: 'SND-gone', lead_id: 'GONE', jid: '966500000061@s.whatsapp.net', status: 'failed' }));
  inbox.insertOutbox(out({ send_id: 'SND-alive', lead_id: 'ALIVE', jid: '966500000062@s.whatsapp.net', status: 'accepted' }));
  inbox.insertOutbox(out({ send_id: 'SND-code', lead_id: null, jid: OWNER_JID, sender_kind: 'code', user_id: null, text: null, status: 'accepted' }));
  at(cutoff - 1);
  inbox.insertOutbox(out({ send_id: 'SND-staff', lead_id: 'NOMSG', status: 'failed' }));
  at(cutoff);
  inbox.insertOutbox(out({ send_id: 'SND-edge', lead_id: 'NOMSG', status: 'failed' }));
  at(NOW);
  inbox.upsertMessage(msg({ key_id: 'A-1', lead_id: 'ALIVE', ts: NOW - 1000 }));

  assert.deepEqual(inbox.retentionPurge(cutoff), { leads: 0, messages: 0, outbox: 3 });
  for (const id of ['SND-dana', 'SND-staff', 'SND-gone']) assert.equal(inbox.getOutbox(id), null, `${id}: its text is five years old`);
  assert.ok(inbox.getOutbox('SND-edge'), 'exactly at the cutoff is not older than it');
  assert.ok(inbox.getOutbox('SND-alive'), 'a chat with a recent message keeps its transcript, sends included');
  assert.ok(inbox.getOutbox('SND-code'), 'a login-code row holds no text: pruneCodeRows is its purge');
  assert.ok(s.getLead('NOMSG') && s.getLead('GONE'), 'lead rows stay');
  assert.deepEqual(inbox.retentionPurge(cutoff), { leads: 0, messages: 0, outbox: 0 });
  s.close();
});

test('statements are prepared once per store, not on every call', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  let prepares = 0;
  const realPrepare = s.db.prepare.bind(s.db);
  s.db.prepare = (sql) => { prepares += 1; return realPrepare(sql); };
  inbox.newestTs('L-1');
  inbox.newestTs('L-1');
  inbox.hasMessages('L-1');
  inbox.hasMessages('L-1');
  assert.equal(prepares, 2);
  s.db.prepare = realPrepare;
  s.close();
});

test('inChatsWithoutMessages: in chats with nothing stored yet, oldest joiner first (amendment A3)', () => {
  const { s, inbox } = harness();
  chat(s, 'L-new', { wa_jid: '966500000002@s.whatsapp.net', inbox_since: NOW - DAY });
  chat(s, 'L-old', { wa_jid: '966500000003@s.whatsapp.net', inbox_since: NOW - 3 * DAY });
  chat(s, 'L-lid', { wa_jid: null, wa_lid: '123456789@lid', inbox_since: NOW - 2 * DAY });
  chat(s, 'L-talked', { wa_jid: '966500000004@s.whatsapp.net' });
  inbox.upsertMessage(msg({ lead_id: 'L-talked' }));
  lead(s, 'L-form', { phone_e164: '966500000005', inbox_state: 'in', inbox_since: NOW - 4 * DAY });
  lead(s, 'L-unsure', { wa_jid: '966500000006@s.whatsapp.net', inbox_state: 'unsure' });
  lead(s, 'L-out', { wa_jid: '966500000007@s.whatsapp.net', inbox_state: 'out' });
  assert.deepEqual(inbox.inChatsWithoutMessages().map((l) => l.lead_id), ['L-old', 'L-lid', 'L-new'],
    'a chat with a message, a form lead with no chat, a guess and a "not a client" are not in it');
  assert.deepEqual(inbox.inChatsWithoutMessages({ limit: 1 }).map((l) => l.lead_id), ['L-old']);
  s.close();
});

test('listedLeads: every in lead (a chat or not) and every lead on the Unsure list, for the upkeep\'s exclusion sweep', () => {
  const { s, inbox } = harness();
  chat(s, 'L-in', { phone_e164: '966500000002', wa_jid: '966500000002@s.whatsapp.net' });
  lead(s, 'L-form', { phone_e164: '966500000005', inbox_state: 'in' });
  lead(s, 'L-unsure', { wa_jid: '966500000006@s.whatsapp.net', inbox_state: 'unsure' });
  lead(s, 'L-unplaced', { wa_lid: '123456789@lid' });
  lead(s, 'L-out', { wa_jid: '966500000007@s.whatsapp.net', inbox_state: 'out' });
  lead(s, 'L-legacy', { phone_e164: '966500000008', channel: 'form' });
  assert.deepEqual(inbox.listedLeads().map((l) => l.lead_id).sort(), ['L-form', 'L-in', 'L-unplaced', 'L-unsure'],
    'an in lead with no chat is swept too; a "not a client", and a lead that is neither in nor a chat, are not');
  assert.deepEqual(inbox.listedLeads().find((l) => l.lead_id === 'L-in'),
    { lead_id: 'L-in', phone_e164: '966500000002', wa_jid: '966500000002@s.whatsapp.net', wa_lid: null, inbox_state: 'in' },
    'only what the exclusion test reads');
  s.close();
});

/* ---------------- real-estate chats to check (D17) ---------------- */

const PHONE = '966500000077';
const PJID = `${PHONE}@s.whatsapp.net`;
const LID = '272516946294519@lid';
const cand = (s, id) => ({ ...s.db.prepare('SELECT * FROM inbox_candidates WHERE cand_id = ?').get(id) });

test('a candidate is kept 30 days after its last property message, a dismissed one a year', () => {
  assert.equal(CANDIDATE_KEEP_MS, 30 * DAY);
  assert.equal(DISMISSED_KEEP_MS, 365 * DAY);
});

test('noteCandidate makes one row per chat: who, when, which words and who wrote last — never what was written', () => {
  const { s, inbox, at } = harness();
  const first = inbox.noteCandidate({ jid: PJID, phone: PHONE, name: '  Umm   Khalid ', ts: NOW - 5000, words: ['شقة', 'إيجار'], dir: 'in' });
  assert.equal(first.state, 'open');
  assert.equal(first.created, true);
  assert.match(first.cand_id, /^CND-[0-9a-z]+-[0-9a-f]{12}$/);
  assert.deepEqual(cand(s, first.cand_id), {
    cand_id: first.cand_id, jid: PJID, lid: null, phone_e164: PHONE, name: 'Umm Khalid',
    first_ts: NOW - 5000, last_ts: NOW - 5000, hits: 1, words: 'شقة,إيجار', last_dir: 'in', state: 'open', updated: NOW,
  });

  // The same chat again, now by its lid with the phone jid alongside: the same row.
  at(NOW + 1000);
  const again = inbox.noteCandidate({ jid: PJID, lid: LID, name: 'Someone Else', ts: NOW - 1000, words: ['villa', 'شقة'], dir: 'out' });
  assert.deepEqual(again, { state: 'open', cand_id: first.cand_id, created: false });
  assert.deepEqual(cand(s, first.cand_id), {
    cand_id: first.cand_id, jid: PJID, lid: LID, phone_e164: PHONE, name: 'Umm Khalid',
    first_ts: NOW - 5000, last_ts: NOW - 1000, hits: 2, words: 'شقة,إيجار,villa', last_dir: 'out', state: 'open', updated: NOW + 1000,
  }, 'a name it has is kept; the lid it lacked is filled');

  // An older message read late (the poll overlap) counts, but moves neither the last time nor the last writer.
  inbox.noteCandidate({ lid: LID, ts: NOW - 9000, words: [], dir: 'in' });
  const row = cand(s, first.cand_id);
  assert.deepEqual([row.first_ts, row.last_ts, row.last_dir, row.hits], [NOW - 9000, NOW - 1000, 'out', 3]);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM inbox_candidates').get().n, 1);
  s.close();
});

test('noteCandidate keeps at most eight words, each once, no commas, strings only', () => {
  const { s, inbox } = harness();
  const { cand_id } = inbox.noteCandidate({ phone: PHONE, ts: NOW, words: ['villa', 'villa', 'a,b', 42, null, '  ', 'flat'], dir: 'in' });
  assert.equal(cand(s, cand_id).words, 'villa,a b,flat');
  inbox.noteCandidate({ phone: PHONE, ts: NOW, words: ['land', 'plot', 'rent', 'lease', 'sqm', 'broker', 'duplex'], dir: 'in' });
  assert.equal(cand(s, cand_id).words, 'villa,a b,flat,land,plot,rent,lease,sqm', 'the first eight, in order');
  assert.deepEqual(inbox.getCandidate(cand_id).words, ['villa', 'a b', 'flat', 'land', 'plot', 'rent', 'lease', 'sqm']);
  const none = inbox.noteCandidate({ jid: 'x@s.whatsapp.net', ts: NOW, dir: 'out' });
  assert.equal(cand(s, none.cand_id).words, null);
  assert.deepEqual(inbox.getCandidate(none.cand_id).words, []);
  s.close();
});

test('noteCandidate never fills an id another row already holds, and refuses a chat with no id, no time or no direction', () => {
  const { s, inbox } = harness();
  const byLid = inbox.noteCandidate({ lid: LID, ts: NOW, words: ['villa'], dir: 'in' });
  const byPhone = inbox.noteCandidate({ phone: PHONE, ts: NOW, words: ['flat'], dir: 'in' });
  // A record that shows both: found by its number first, and the lid stays with its own row.
  assert.equal(inbox.noteCandidate({ phone: PHONE, lid: LID, ts: NOW + 1, words: [], dir: 'in' }).cand_id, byPhone.cand_id);
  assert.equal(cand(s, byPhone.cand_id).lid, null);
  assert.equal(cand(s, byLid.cand_id).lid, LID);
  assert.throws(() => inbox.noteCandidate({ ts: NOW, dir: 'in' }), RangeError);
  assert.throws(() => inbox.noteCandidate({ phone: '  ', jid: '', ts: NOW, dir: 'in' }), RangeError);
  assert.throws(() => inbox.noteCandidate({ phone: PHONE, ts: 'soon', dir: 'in' }), RangeError);
  assert.throws(() => inbox.noteCandidate({ phone: PHONE, ts: NOW, dir: 'sideways' }), RangeError);
  assert.throws(() => inbox.noteCandidate(), RangeError);
  s.close();
});

test('a dismissed candidate stays dismissed: a later message neither reopens nor counts it, and only its ids are left', () => {
  const { s, inbox, at } = harness();
  const { cand_id } = inbox.noteCandidate({ jid: PJID, phone: PHONE, name: 'Umm Khalid', ts: NOW - 9000, words: ['villa'], dir: 'in' });
  inbox.noteCandidate({ phone: PHONE, ts: NOW - 1000, words: ['شقة'], dir: 'out' });
  at(NOW + 5000);
  assert.equal(inbox.dismissCandidate(cand_id), true);
  assert.equal(inbox.dismissCandidate(cand_id), false, 'once');
  assert.equal(inbox.dismissCandidate('CND-nope'), false);
  const row = cand(s, cand_id);
  assert.deepEqual(row, {
    cand_id, jid: PJID, lid: null, phone_e164: PHONE, name: null,
    first_ts: NOW + 5000, last_ts: NOW + 5000, hits: 0, words: null, last_dir: null, state: 'dismissed', updated: NOW + 5000,
  }, 'no name, words, count, last writer or message times: only the ids and when it was dismissed');
  at(NOW + 9000);
  assert.deepEqual(inbox.noteCandidate({ phone: PHONE, name: 'Umm Khalid', ts: NOW + 8000, words: ['شقة'], dir: 'in' }), { state: 'dismissed', cand_id, created: false });
  assert.deepEqual(cand(s, cand_id), row, 'not touched at all');
  assert.equal(inbox.countCandidates(), 0);
  assert.deepEqual(inbox.listCandidates(), []);
  s.close();
});

test('listCandidates and countCandidates: open rows only, the latest message first', () => {
  const { s, inbox } = harness();
  const a = inbox.noteCandidate({ phone: '966500000001', ts: NOW - 3000, words: ['villa'], dir: 'in' });
  const b = inbox.noteCandidate({ phone: '966500000002', ts: NOW - 1000, words: ['flat'], dir: 'out' });
  const c = inbox.noteCandidate({ phone: '966500000003', ts: NOW - 2000, words: ['land'], dir: 'in' });
  const d = inbox.noteCandidate({ phone: '966500000004', ts: NOW, words: ['plot'], dir: 'in' });
  inbox.dismissCandidate(d.cand_id);
  assert.deepEqual(inbox.listCandidates().map((r) => r.cand_id), [b.cand_id, c.cand_id, a.cand_id]);
  assert.deepEqual(inbox.listCandidates({ limit: 1 }).map((r) => r.cand_id), [b.cand_id]);
  assert.equal(inbox.countCandidates(), 3);
  assert.deepEqual(inbox.listCandidates()[0].words, ['flat']);
  assert.equal(inbox.getCandidate('CND-nope'), null);
  s.close();
});

test('listCandidates and countCandidates leave out a chat that has become a lead since, by its number, jid or lid', () => {
  const { s, inbox } = harness();
  const byPhone = inbox.noteCandidate({ phone: '966500000001', ts: NOW - 1000, words: ['villa'], dir: 'in' });
  const byJid = inbox.noteCandidate({ phone: '966500000002', jid: '966500000002@s.whatsapp.net', ts: NOW - 2000, words: ['villa'], dir: 'in' });
  const byLid = inbox.noteCandidate({ phone: '966500000003', lid: LID, ts: NOW - 3000, words: ['villa'], dir: 'in' });
  const stays = inbox.noteCandidate({ phone: '966500000004', ts: NOW - 4000, words: ['villa'], dir: 'in' });
  assert.equal(inbox.countCandidates(), 4);
  lead(s, 'LEAD-p', { phone_e164: '966500000001' });
  lead(s, 'LEAD-j', { wa_jid: '966500000002@s.whatsapp.net' });
  lead(s, 'LEAD-l', { wa_lid: LID });
  assert.deepEqual(inbox.listCandidates().map((r) => r.cand_id), [stays.cand_id]);
  assert.equal(inbox.countCandidates(), 1, 'the count is the list');
  // Still there to be read and removed: the lead decides, the row waits for the poller or the prune.
  for (const c of [byPhone, byJid, byLid]) assert.equal(inbox.getCandidate(c.cand_id).state, 'open');
  s.close();
});

test('removeCandidate and removeCandidatesFor: one row, or every row of a chat by any of its ids, open or dismissed', () => {
  const { s, inbox } = harness();
  const byPhone = inbox.noteCandidate({ phone: PHONE, ts: NOW, words: ['villa'], dir: 'in' });
  const byLid = inbox.noteCandidate({ lid: LID, ts: NOW, words: ['villa'], dir: 'in' });
  const other = inbox.noteCandidate({ phone: '966500000001', jid: '966500000001@s.whatsapp.net', ts: NOW, words: ['flat'], dir: 'in' });
  inbox.dismissCandidate(byLid.cand_id);
  assert.equal(inbox.removeCandidatesFor({ phone: PHONE, jid: PJID, lid: LID }), 2);
  assert.equal(inbox.getCandidate(byPhone.cand_id), null);
  assert.equal(inbox.getCandidate(byLid.cand_id), null);
  assert.ok(inbox.getCandidate(other.cand_id), 'another chat stays');
  assert.equal(inbox.removeCandidatesFor({}), 0, 'no id, nothing removed');
  assert.equal(inbox.removeCandidatesFor({ phone: null, jid: '', lid: undefined }), 0);
  assert.equal(inbox.removeCandidatesFor({ jid: '966500000001@s.whatsapp.net' }), 1);
  const last = inbox.noteCandidate({ phone: PHONE, ts: NOW, words: [], dir: 'in' });
  assert.equal(inbox.removeCandidate(last.cand_id), true);
  assert.equal(inbox.removeCandidate(last.cand_id), false);
  s.close();
});

test('pruneCandidates: open rows by their last message, dismissed rows by when they were dismissed; a cutoff is not older than itself', () => {
  const { s, inbox, at } = harness();
  const openOld = inbox.noteCandidate({ phone: '966500000001', ts: NOW - 31 * DAY, words: ['villa'], dir: 'in' });
  const openEdge = inbox.noteCandidate({ phone: '966500000002', ts: NOW - 30 * DAY, words: ['villa'], dir: 'in' });
  const openNew = inbox.noteCandidate({ phone: '966500000003', ts: NOW - DAY, words: ['villa'], dir: 'in' });
  const gone = inbox.noteCandidate({ phone: '966500000004', ts: NOW - 400 * DAY, words: ['villa'], dir: 'in' });
  const kept = inbox.noteCandidate({ phone: '966500000005', ts: NOW - 400 * DAY, words: ['villa'], dir: 'in' });
  at(NOW - 366 * DAY);
  inbox.dismissCandidate(gone.cand_id);
  at(NOW - 365 * DAY);
  inbox.dismissCandidate(kept.cand_id);
  at(NOW);
  assert.deepEqual(inbox.pruneCandidates({ openBefore: NOW - 30 * DAY, dismissedBefore: NOW - 365 * DAY }), { open: 1, dismissed: 1 });
  assert.equal(inbox.getCandidate(openOld.cand_id), null);
  assert.ok(inbox.getCandidate(openEdge.cand_id), 'exactly 30 days is not older than the cutoff');
  assert.ok(inbox.getCandidate(openNew.cand_id));
  assert.equal(inbox.getCandidate(gone.cand_id), null);
  assert.ok(inbox.getCandidate(kept.cand_id), 'dismissed exactly a year ago stays, so it is still not listed again');
  assert.deepEqual(inbox.pruneCandidates({ openBefore: 'x', dismissedBefore: null }), { open: 0, dismissed: 0 }, 'garbage deletes nothing');
  assert.deepEqual(inbox.pruneCandidates(), { open: 0, dismissed: 0 });
  s.close();
});

test('the human clock: noteHumanOutbound only ever moves forward', () => {
  const { s, inbox } = harness();
  s.insertLead({ lead_id: 'LEAD-H', created: 1, updated: 1, phone_e164: '966500000031', wa_jid: '966500000031@s.whatsapp.net', channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
  assert.equal(inbox.noteHumanOutbound('LEAD-H', 5000), true);
  assert.equal(s.getLead('LEAD-H').last_human_out_ts, 5000);
  inbox.noteHumanOutbound('LEAD-H', 3000);
  assert.equal(s.getLead('LEAD-H').last_human_out_ts, 5000, 'a history read of an older message never moves it back');
  inbox.noteHumanOutbound('LEAD-H', 9000);
  assert.equal(s.getLead('LEAD-H').last_human_out_ts, 9000);
  assert.equal(inbox.noteHumanOutbound('LEAD-none', 1), false);
});

test("Dana's sends are counted from the outbox, per chat and in all, failed ones left out", () => {
  const { s, inbox } = harness();
  const NOW_ = 1_790_600_000_000;
  const row = (send_id, lead_id, created, status = 'accepted', kind = 'dana') => s.db.prepare(
    'INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, key_id, created, updated) VALUES (?,?,?,?,NULL,?,?,NULL,?,?)',
  ).run(send_id, lead_id, '966500000031@s.whatsapp.net', 't', kind, status, created, created);
  row('D1', 'LEAD-A', NOW_ - 10_000);
  row('D2', 'LEAD-A', NOW_ - 20_000, 'uncertain');
  row('D3', 'LEAD-A', NOW_ - 30_000, 'pending');
  row('D4', 'LEAD-A', NOW_ - 40_000, 'failed');
  row('D5', 'LEAD-B', NOW_ - 50_000);
  row('S1', 'LEAD-A', NOW_ - 5_000, 'accepted', 'staff');
  row('D6', 'LEAD-A', NOW_ - 2 * 3_600_000);
  assert.equal(inbox.countDanaSends({ leadId: 'LEAD-A', sinceTs: NOW_ - 3_600_000 }), 3, 'accepted + uncertain + pending, not failed, not staff, not older');
  assert.equal(inbox.countDanaSends({ sinceTs: NOW_ - 3_600_000 }), 4, 'every chat');
  assert.equal(inbox.countDanaSends({ sinceTs: NOW_ - 86_400_000 }), 5);
});

test('humanOutboundAfter: a stored staff/owner message newer than the time, or a staff send on its way', () => {
  const { s, inbox } = harness();
  s.insertLead({ lead_id: 'LEAD-A', created: 1, updated: 1, phone_e164: '966500000031', wa_jid: '966500000031@s.whatsapp.net', channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
  const T = 1_790_600_000_000;
  inbox.upsertMessage({ key_id: 'C1', lead_id: 'LEAD-A', direction: 'in', sender_kind: 'client', text: 'hi', ts: T });
  assert.equal(inbox.humanOutboundAfter('LEAD-A', T), false);
  inbox.upsertMessage({ key_id: 'D1', lead_id: 'LEAD-A', direction: 'out', sender_kind: 'dana', text: 'hello', ts: T + 1000 });
  assert.equal(inbox.humanOutboundAfter('LEAD-A', T), false, 'Dana is not a human');
  inbox.upsertMessage({ key_id: 'O1', lead_id: 'LEAD-A', direction: 'out', sender_kind: 'owner_number', text: 'typed', ts: T + 2000 });
  assert.equal(inbox.humanOutboundAfter('LEAD-A', T), true);
  assert.equal(inbox.humanOutboundAfter('LEAD-A', T + 2000), false, 'strictly newer');
  s.db.prepare("INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, created, updated) VALUES ('SND-s1','LEAD-A','966500000031@s.whatsapp.net','on its way','U1','staff','pending',?,?)").run(T + 3000, T + 3000);
  assert.equal(inbox.humanOutboundAfter('LEAD-A', T + 2000), true, 'a pending staff reply counts');
  inbox.updateOutbox('SND-s1', { status: 'failed', error: 'x' });
  assert.equal(inbox.humanOutboundAfter('LEAD-A', T + 2000), false, 'a failed one does not');
});

test('unansweredClientMessages: the client messages after the newest outbound, oldest first, at most the newest limit', () => {
  const { s, inbox } = harness();
  s.insertLead({ lead_id: 'LEAD-A', created: 1, updated: 1, phone_e164: '966500000031', wa_jid: '966500000031@s.whatsapp.net', channel: 'whatsapp', stage: 'new', inbox_state: 'in' });
  const T = 1_790_600_000_000;
  const c = (k, ts, text) => inbox.upsertMessage({ key_id: k, lead_id: 'LEAD-A', direction: 'in', sender_kind: 'client', text, ts });
  c('C1', T, 'one');
  inbox.upsertMessage({ key_id: 'O1', lead_id: 'LEAD-A', direction: 'out', sender_kind: 'owner_number', text: 'answered', ts: T + 1000 });
  c('C2', T + 2000, 'two');
  c('C3', T + 3000, 'three');
  assert.deepEqual(inbox.unansweredClientMessages('LEAD-A').map((m) => m.text), ['two', 'three']);
  assert.deepEqual(inbox.unansweredClientMessages('LEAD-A', { limit: 1 }).map((m) => m.text), ['three'], 'the newest ones');
  s.db.prepare("INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, created, updated) VALUES ('SND-d1','LEAD-A','966500000031@s.whatsapp.net','dana',NULL,'dana','pending',?,?)").run(T + 4000, T + 4000);
  assert.deepEqual(inbox.unansweredClientMessages('LEAD-A'), [], 'a Dana send just written counts as an answer');
  inbox.updateOutbox('SND-d1', { status: 'failed', error: 'x' });
  assert.deepEqual(inbox.unansweredClientMessages('LEAD-A').map((m) => m.text), ['two', 'three'], 'a failed send answered nothing');
  assert.deepEqual(inbox.unansweredClientMessages('LEAD-none'), []);
});

test('a purge forgets the Retell chat and the introduction; leaving the inbox also clears the test switch and keeps the stop', () => {
  const { s, inbox } = harness();
  s.insertLead({ lead_id: 'LEAD-A', created: 1, updated: 1, phone_e164: '966500000031', wa_jid: '966500000031@s.whatsapp.net', channel: 'whatsapp', stage: 'new', inbox_state: 'in',
    dana_off: 1, dana_test: 1, dana_chat_id: 'chat_1', dana_chat_ts: 5, dana_introduced: 1 });
  inbox.purgeLead('LEAD-A');
  let l = s.getLead('LEAD-A');
  assert.deepEqual([l.dana_chat_id, l.dana_chat_ts, l.dana_introduced, l.dana_off, l.dana_test], [null, null, 0, 1, 1]);
  s.updateLead('LEAD-A', { dana_chat_id: 'chat_2', dana_chat_ts: 6, dana_introduced: 1 });
  inbox.leaveInbox('LEAD-A');
  l = s.getLead('LEAD-A');
  assert.deepEqual([l.inbox_state, l.dana_chat_id, l.dana_chat_ts, l.dana_introduced, l.dana_off, l.dana_test], ['out', null, null, 0, 1, 0]);
});

/** Task 3 review: covers_ts, the guards, the owner_number correction. */
const IN_CHAT = { created: 1, updated: 1, phone_e164: '966500000031', wa_jid: '966500000031@s.whatsapp.net', channel: 'whatsapp', stage: 'new', inbox_state: 'in' };
const T3 = 1_790_600_000_000;
function rawOutbox(s, { send_id, lead_id, created, kind = 'dana', status = 'accepted', covers_ts = null }) {
  s.db.prepare(`INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, key_id, created, updated, covers_ts)
                VALUES (?,?,?,?,NULL,?,?,NULL,?,?,?)`).run(send_id, lead_id, '966500000031@s.whatsapp.net', 't', kind, status, created, created, covers_ts);
}
const clientMsg = (inbox, lead_id, key_id, ts, text) => inbox.upsertMessage({ key_id, lead_id, direction: 'in', sender_kind: 'client', text, ts });

test('unansweredClientMessages: a client message that arrives while Dana composes stays unanswered (covers_ts); a staff send answers it', () => {
  const { s, inbox } = harness();
  s.insertLead({ lead_id: 'LEAD-A', ...IN_CHAT });
  clientMsg(inbox, 'LEAD-A', 'C1', T3, 'batch');
  rawOutbox(s, { send_id: 'SND-d1', lead_id: 'LEAD-A', created: T3 + 8000, covers_ts: T3 });
  inbox.upsertMessage({ key_id: 'D1', lead_id: 'LEAD-A', direction: 'out', sender_kind: 'dana', text: 'answer', ts: T3 + 8000 });
  clientMsg(inbox, 'LEAD-A', 'C2', T3 + 3000, 'while she composed');
  assert.deepEqual(inbox.unansweredClientMessages('LEAD-A').map((m) => m.key_id), ['C2'], "neither her stored message nor her row's created bounds it");
  rawOutbox(s, { send_id: 'SND-s1', lead_id: 'LEAD-A', created: T3 + 9000, kind: 'staff' });
  assert.deepEqual(inbox.unansweredClientMessages('LEAD-A'), [], "a staff row answers up to its created");
});

test('unansweredClientMessages: a client message stamped the same second as covers_ts counts as answered', () => {
  const { s, inbox } = harness();
  s.insertLead({ lead_id: 'LEAD-A', ...IN_CHAT });
  clientMsg(inbox, 'LEAD-A', 'C1', T3 - 1000, 'earlier');
  clientMsg(inbox, 'LEAD-A', 'C2', T3, 'the batch newest');
  rawOutbox(s, { send_id: 'SND-d1', lead_id: 'LEAD-A', created: T3 + 5000, covers_ts: T3 });
  clientMsg(inbox, 'LEAD-A', 'C3', T3, 'same second');
  assert.deepEqual(inbox.unansweredClientMessages('LEAD-A'), []);
});

test("another chat's Dana row bounds nothing here: not the counts, not the batch", () => {
  const { s, inbox } = harness();
  s.insertLead({ lead_id: 'LEAD-A', ...IN_CHAT });
  s.insertLead({ lead_id: 'LEAD-B', ...IN_CHAT, phone_e164: '966500000032', wa_jid: '966500000032@s.whatsapp.net' });
  clientMsg(inbox, 'LEAD-A', 'C1', T3, 'a');
  rawOutbox(s, { send_id: 'SND-b1', lead_id: 'LEAD-B', created: T3 + 5000, covers_ts: T3 + 4000 });
  assert.deepEqual(inbox.unansweredClientMessages('LEAD-A').map((m) => m.key_id), ['C1']);
  assert.equal(inbox.countDanaSends({ leadId: 'LEAD-A', sinceTs: T3 - 3_600_000 }), 0);
  assert.equal(inbox.countDanaSends({ leadId: 'LEAD-B', sinceTs: T3 - 3_600_000 }), 1);
});

test('countDanaSends: a row exactly at sinceTs counts; a missing sinceTs is a RangeError, never an open cap', () => {
  const { s, inbox } = harness();
  rawOutbox(s, { send_id: 'SND-d1', lead_id: 'LEAD-A', created: T3 });
  assert.equal(inbox.countDanaSends({ leadId: 'LEAD-A', sinceTs: T3 }), 1);
  assert.equal(inbox.countDanaSends({ leadId: 'LEAD-A', sinceTs: T3 + 1 }), 0);
  assert.throws(() => inbox.countDanaSends({ leadId: 'LEAD-A', sinceTs: undefined }), RangeError);
  assert.throws(() => inbox.countDanaSends(), RangeError);
});

test('noteHumanOutbound: a time that is not a number changes nothing', () => {
  const { s, inbox } = harness();
  s.insertLead({ lead_id: 'LEAD-H', ...IN_CHAT });
  inbox.noteHumanOutbound('LEAD-H', 5000);
  assert.equal(inbox.noteHumanOutbound('LEAD-H', NaN), false);
  assert.equal(inbox.noteHumanOutbound('LEAD-H', undefined), false);
  assert.equal(s.getLead('LEAD-H').last_human_out_ts, 5000);
});

test('humanOutboundAfter ignores a Dana outbox row', () => {
  const { s, inbox } = harness();
  s.insertLead({ lead_id: 'LEAD-A', ...IN_CHAT });
  rawOutbox(s, { send_id: 'SND-d1', lead_id: 'LEAD-A', created: T3 + 5000, status: 'pending', covers_ts: T3 });
  assert.equal(inbox.humanOutboundAfter('LEAD-A', T3), false);
});

test('an owner_number message corrected to dana recomputes the human clock; corrected to staff it stays', () => {
  const { s, inbox } = harness();
  s.insertLead({ lead_id: 'LEAD-A', ...IN_CHAT });
  inbox.upsertMessage({ key_id: 'O9', lead_id: 'LEAD-A', direction: 'out', sender_kind: 'owner_number', text: 'read back early', ts: 9000 });
  inbox.noteHumanOutbound('LEAD-A', 9000);
  inbox.upsertMessage({ key_id: 'S5', lead_id: 'LEAD-A', direction: 'out', sender_kind: 'staff', text: 'older', ts: 5000 });
  inbox.noteHumanOutbound('LEAD-A', 5000);
  assert.equal(s.getLead('LEAD-A').last_human_out_ts, 9000);
  inbox.upsertMessage({ key_id: 'O9', lead_id: 'LEAD-A', direction: 'out', sender_kind: 'dana', text: 'read back early', ts: 9000 });
  assert.equal(s.getLead('LEAD-A').last_human_out_ts, 5000, "it was Dana's: the clock falls back to the newest human message");

  s.insertLead({ lead_id: 'LEAD-B', ...IN_CHAT, phone_e164: '966500000032', wa_jid: '966500000032@s.whatsapp.net' });
  inbox.upsertMessage({ key_id: 'P9', lead_id: 'LEAD-B', direction: 'out', sender_kind: 'owner_number', text: 'x', ts: 9000 });
  inbox.noteHumanOutbound('LEAD-B', 9000);
  inbox.upsertMessage({ key_id: 'P9', lead_id: 'LEAD-B', direction: 'out', sender_kind: 'staff', text: 'x', ts: 9000 });
  assert.equal(s.getLead('LEAD-B').last_human_out_ts, 9000, 'a staff message is still a human one');
});

test('insertOutbox keeps covers_ts as given, NULL when left out', () => {
  const { inbox } = harness();
  inbox.insertOutbox({ send_id: 'SND-c1', lead_id: 'LEAD-A', jid: '966500000031@s.whatsapp.net', text: 'd', sender_kind: 'dana', covers_ts: T3 });
  inbox.insertOutbox({ send_id: 'SND-c2', lead_id: 'LEAD-A', jid: '966500000031@s.whatsapp.net', text: 's', user_id: 'USR-1', sender_kind: 'staff' });
  assert.equal(inbox.getOutbox('SND-c1').covers_ts, T3);
  assert.equal(inbox.getOutbox('SND-c2').covers_ts, null);
});

test('countDanaTests counts the chats in the Bona inbox under a Dana test, and nothing else', () => {
  const { s, inbox } = harness();
  assert.equal(inbox.countDanaTests(), 0);
  chat(s, 'LEAD-T1');
  chat(s, 'LEAD-T2');
  chat(s, 'LEAD-N');
  lead(s, 'LEAD-U', { inbox_state: 'unsure' });
  for (const id of ['LEAD-T1', 'LEAD-T2', 'LEAD-U']) s.updateLead(id, { dana_test: 1 });
  assert.equal(inbox.countDanaTests(), 2, 'an Unsure lead flagged by hand does not count');
  inbox.leaveInbox('LEAD-T2');
  assert.equal(inbox.countDanaTests(), 1, 'leaving the inbox ends the test');
  s.updateLead('LEAD-T1', { dana_off: 1 });
  assert.equal(inbox.countDanaTests(), 0, 'a test on a chat where Dana is off is no test');
});

test('countSentSince can leave two jids out: the owner\'s and the instance\'s own', () => {
  const { s, inbox, at } = harness();
  at(NOW);
  inbox.insertOutbox(out({ send_id: 'SND-a', jid: '966500000002@s.whatsapp.net', status: 'accepted' }));
  inbox.insertOutbox({ send_id: 'SND-own', jid: OWNER_JID, sender_kind: 'code', status: 'accepted' });
  inbox.insertOutbox({ send_id: 'SND-self', jid: '966576267694@s.whatsapp.net', sender_kind: 'code', status: 'accepted' });
  assert.equal(inbox.countSentSince(NOW - DAY), 3);
  assert.equal(inbox.countSentSince(NOW - DAY, { excludeJids: [OWNER_JID, '966576267694@s.whatsapp.net'] }), 1);
  assert.equal(inbox.countSentSince(NOW - DAY, { excludeJids: [OWNER_JID, OWNER_JID] }), 2, 'a repeated jid is one jid');
  assert.equal(inbox.countSentSince(NOW - DAY, { excludeJid: OWNER_JID }), 2, 'the one-jid form still works');
  assert.throws(() => inbox.countSentSince(NOW - DAY, { excludeJids: ['a', 'b', 'c'] }), TypeError);
  s.close();
});

/* -------------------- PR-F2b (DESIGN §6.3, §7.1, §8.4): note rows, turns, the purge seam -------------------- */

test("a 'note' outbox row stores no text, whatever the caller passes (a note about a client never sits in the outbox)", () => {
  const { s, inbox } = harness();
  const { inserted, row: r } = inbox.insertOutbox({ send_id: 'SND-note', jid: OWNER_JID, text: '*Bona — new enquiry*\nName: Sara', sender_kind: 'note' });
  assert.equal(inserted, true);
  assert.equal(r.text, null);
  assert.equal(r.lead_id, null);
  assert.equal(s.db.prepare("SELECT text FROM wa_outbox WHERE send_id = 'SND-note'").get().text, null);
  s.close();
});

test("a 'note' outbox row belongs to no chat, even when the caller names a real client's lead", () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  const rev = s.getLead('L-1').chat_rev;
  const { row: r } = inbox.insertOutbox({ send_id: 'SND-note-lead', lead_id: 'L-1', jid: OWNER_JID, text: '*Bona — new enquiry*\nName: Sara', sender_kind: 'note' });
  assert.deepEqual([r.lead_id, r.text], [null, null], "a note about client L-1 is never in L-1's outbox");
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM wa_outbox WHERE lead_id = 'L-1'").get().n, 0);
  assert.equal(s.getLead('L-1').chat_rev, rev, "the client's chat does not move");
  s.close();
});

test('pruneCodeRows also prunes note rows older than the cutoff, and keeps a younger one', () => {
  const { s, inbox, at } = harness();
  at(NOW - 3 * DAY);
  inbox.insertOutbox({ send_id: 'SND-note-old', jid: OWNER_JID, sender_kind: 'note', status: 'accepted' });
  inbox.insertOutbox(out({ send_id: 'SND-staff-old', status: 'accepted' }));
  at(NOW - DAY);
  inbox.insertOutbox({ send_id: 'SND-note-new', jid: OWNER_JID, sender_kind: 'note', status: 'accepted' });
  assert.equal(inbox.pruneCodeRows(NOW - 2 * DAY), 1);
  assert.equal(inbox.getOutbox('SND-note-old'), null);
  assert.ok(inbox.getOutbox('SND-note-new'));
  assert.ok(inbox.getOutbox('SND-staff-old'), "a chat's send is never a code or note row");
  s.close();
});

test("countSentSince leaves out only the free kinds (code, note) to an excluded jid: Dana and staff to the owner count (critic C13)", () => {
  const { s, inbox, at } = harness();
  at(NOW);
  inbox.insertOutbox({ send_id: 'SND-code', jid: OWNER_JID, sender_kind: 'code', status: 'accepted' });
  inbox.insertOutbox({ send_id: 'SND-note', jid: OWNER_JID, sender_kind: 'note', status: 'accepted' });
  inbox.insertOutbox(out({ send_id: 'SND-dana', jid: OWNER_JID, user_id: null, sender_kind: 'dana', status: 'accepted', covers_ts: NOW - 1000 }));
  inbox.insertOutbox(out({ send_id: 'SND-staff', jid: OWNER_JID, status: 'uncertain' }));
  assert.equal(inbox.countSentSince(NOW - DAY), 4);
  assert.equal(inbox.countSentSince(NOW - DAY, { excludeJids: [OWNER_JID] }), 2, "the owner's code and note rows are outside the budget; his Dana and staff rows are not");
  s.close();
});

test('countDanaTurns counts distinct turns (covers_ts) per chat and in all, never a failed row', () => {
  const { s, inbox } = harness();
  const T = 1_790_600_000_000;
  const row = (send_id, lead_id, covers, created, status = 'accepted', kind = 'dana') => s.db.prepare(
    'INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, key_id, created, updated, covers_ts) VALUES (?,?,?,?,NULL,?,?,NULL,?,?,?)',
  ).run(send_id, lead_id, '966500000031@s.whatsapp.net', 't', kind, status, created, created, covers);
  // One turn of chat A answered in two bubbles (text + brochure): one turn.
  row('A1a', 'LEAD-A', T - 60_000, T - 50_000);
  row('A1b', 'LEAD-A', T - 60_000, T - 45_000);
  // A second turn of chat A, uncertain: it may have gone, so it counts.
  row('A2', 'LEAD-A', T - 30_000, T - 20_000, 'uncertain');
  // A failed turn sent nothing.
  row('A3', 'LEAD-A', T - 10_000, T - 5_000, 'failed');
  // Chat B answered a message stamped the same second as chat A's first turn: a different turn.
  row('B1', 'LEAD-B', T - 60_000, T - 40_000);
  // A staff row is never a Dana turn; an older turn is out of the window.
  row('S1', 'LEAD-A', T - 1_000, T - 1_000, 'accepted', 'staff');
  row('A0', 'LEAD-A', T - 3 * 3_600_000, T - 3 * 3_600_000);
  assert.equal(inbox.countDanaTurns({ leadId: 'LEAD-A', sinceTs: T - 3_600_000 }), 2);
  assert.equal(inbox.countDanaTurns({ sinceTs: T - 3_600_000 }), 3, 'every chat; two chats with one covers_ts are two turns');
  assert.equal(inbox.countDanaTurns({ sinceTs: T - DAY }), 4);
  assert.equal(inbox.countDanaSends({ leadId: 'LEAD-A', sinceTs: T - 3_600_000 }), 3, 'the per-send count is unchanged');
  assert.throws(() => inbox.countDanaTurns({ sinceTs: undefined }), RangeError, 'a cap read never fails open');
  s.close();
});

test("countDanaTurns: a purged chat's stubs stay their own chat's turns (by their jid), and a row without covers_ts is a turn of its own", () => {
  const { s, inbox } = harness();
  const T = 1_790_600_000_000;
  const row = (send_id, lead_id, jid, covers, created) => s.db.prepare(
    "INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, key_id, created, updated, covers_ts) VALUES (?,?,?,NULL,NULL,'dana','accepted',NULL,?,?,?)",
  ).run(send_id, lead_id, jid, created, created, covers);
  const P = '966500000041@s.whatsapp.net';
  const Q = '966500000042@s.whatsapp.net';
  // Two purged chats (lead_id NULL), each answered for a message of the same second: two turns,
  // and P's turn in two bubbles is still one.
  row('P1a', null, P, T - 60_000, T - 50_000);
  row('P1b', null, P, T - 60_000, T - 45_000);
  row('Q1', null, Q, T - 60_000, T - 40_000);
  // Two rows of one chat with no covers_ts (written before the column): nothing groups them, so
  // each is a turn, never one for the pair, never none (a cap read must not fail open).
  row('C1', 'LEAD-C', '966500000043@s.whatsapp.net', null, T - 30_000);
  row('C2', 'LEAD-C', '966500000043@s.whatsapp.net', null, T - 20_000);
  assert.equal(inbox.countDanaTurns({ sinceTs: T - 3_600_000 }), 4);
  assert.equal(inbox.countDanaTurns({ leadId: 'LEAD-C', sinceTs: T - 3_600_000 }), 2);
  s.close();
});

test('purgeLead calls onPurge once per lead, inside its transaction, before anything is deleted', () => {
  const s = openDb(':memory:');
  const seen = [];
  let inbox = null;
  inbox = createInboxStore(s, {
    now: () => NOW,
    onPurge: (leadId) => seen.push({ leadId, inTx: s.db.isTransaction, messages: inbox.countMessages(leadId) }),
  });
  chat(s, 'L-1');
  chat(s, 'L-2', { wa_jid: '966500000002@s.whatsapp.net', last_msg_ts: NOW - 10 * DAY });
  inbox.upsertMessage(msg());
  inbox.upsertMessage(msg({ key_id: 'K-2', lead_id: 'L-2', jid: '966500000002@s.whatsapp.net', ts: NOW - 10 * DAY }));
  inbox.purgeLead('L-1');
  assert.deepEqual(seen, [{ leadId: 'L-1', inTx: true, messages: 1 }]);
  seen.length = 0;
  inbox.leaveInbox('L-2');
  assert.deepEqual(seen, [{ leadId: 'L-2', inTx: true, messages: 1 }], 'leaveInbox reaches it through purgeLead, once');
  seen.length = 0;
  chat(s, 'L-3', { wa_jid: '966500000003@s.whatsapp.net' });
  inbox.upsertMessage(msg({ key_id: 'K-3', lead_id: 'L-3', jid: '966500000003@s.whatsapp.net', ts: NOW - 6 * 365 * DAY }));
  inbox.retentionPurge(NOW - RETENTION_MS);
  assert.deepEqual(seen.map((e) => e.leadId), ['L-3'], 'the retention purge reaches it once per purged chat');
  s.close();
});

test('a throwing onPurge subscriber rolls the whole purge back: nothing of the chat is deleted', () => {
  const s = openDb(':memory:');
  const inbox = createInboxStore(s, { now: () => NOW, onPurge: () => { throw new Error('subscriber failed'); } });
  chat(s, 'L-1');
  inbox.upsertMessage(msg());
  inbox.insertOutbox(out());
  const revBefore = inbox.revision('L-1');
  assert.throws(() => inbox.leaveInbox('L-1'), /subscriber failed/);
  assert.equal(inbox.countMessages('L-1'), 1);
  assert.ok(inbox.getOutbox('SND-1'));
  assert.equal(s.getLead('L-1').inbox_state, 'in', 'leaveInbox rolled back with it');
  assert.equal(inbox.revision('L-1'), revBefore);
  s.close();
});

test('createInboxStore without onPurge purges exactly as before (the default is a no-op)', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  inbox.upsertMessage(msg());
  assert.deepEqual(inbox.purgeLead('L-1'), { messages: 1, outbox: 0, gaps: 0, reads: 0 });
  s.close();
});

/* ---------------- PR-A2 (PLAN T07 tests 7, 11, 12, 15, 16; DESIGN §3.1-3.2) ---------------- */

const T_OWNER = '966500000010';
const T_OWNER_JID = `${T_OWNER}@s.whatsapp.net`;

test("reopenOwnerTest resets the owner's lead for a new test, and refuses any lead whose phone is not his", () => {
  const { s, inbox } = harness();
  const held = {
    phone_e164: T_OWNER, wa_jid: T_OWNER_JID, inbox_state: 'out', inbox_via: 'owner_test', history_from: NOW - DAY,
    needs_human: 1, dana_off: 1, dana_hold_until: NOW + DAY, dana_hold_reason: 'loop', last_human_out_ts: NOW - 60_000,
    dana_chat_id: 'chat_old', dana_chat_ts: NOW - 60_000,
  };
  lead(s, 'L-owner', held);
  lead(s, 'L-client', { ...held, phone_e164: '966500000001', wa_jid: JID });
  lead(s, 'L-nophone', { ...held, phone_e164: null, wa_jid: T_OWNER_JID });
  assert.equal(inbox.reopenOwnerTest('L-client', { ownerPhone: T_OWNER }), false, "a client's lead is never touched");
  assert.equal(inbox.reopenOwnerTest('L-nophone', { ownerPhone: T_OWNER }), false, 'the guard is the phone, not the jid');
  assert.equal(inbox.reopenOwnerTest('L-owner', { ownerPhone: null }), false, 'no owner number: nothing');
  assert.equal(inbox.reopenOwnerTest('L-owner', {}), false);
  assert.equal(inbox.reopenOwnerTest('L-nope', { ownerPhone: T_OWNER }), false);
  for (const id of ['L-client', 'L-nophone']) assert.equal(s.getLead(id).dana_off, 1, id);
  assert.equal(inbox.reopenOwnerTest('L-owner', { ownerPhone: T_OWNER }), true);
  const l = s.getLead('L-owner');
  assert.deepEqual(
    [l.inbox_state, l.inbox_since, l.history_from, l.needs_human, l.dana_off, l.dana_hold_until, l.dana_hold_reason, l.last_human_out_ts, l.dana_chat_id, l.dana_chat_ts],
    [null, null, null, 0, 0, null, null, null, null, null],
  );
  assert.equal(l.inbox_via, 'owner_test', 'stamped at the join, never rewritten');
  assert.equal(s.getLead('L-owner').updated, NOW);
  s.close();
});

test('clearHumanHold clears only a hold that waits for a person; a timed hold and other leads stay', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1', { dana_hold_reason: 'loop', dana_hold_until: null });
  chat(s, 'L-2', { wa_jid: '966500000002@s.whatsapp.net', dana_hold_reason: 'cap_chat', dana_hold_until: NOW + 60_000 });
  chat(s, 'L-3', { wa_jid: '966500000003@s.whatsapp.net', dana_hold_reason: 'send_failed', dana_hold_until: null });
  assert.equal(inbox.clearHumanHold('L-1'), true);
  assert.equal(inbox.clearHumanHold('L-1'), false, 'nothing left to clear');
  assert.equal(inbox.clearHumanHold('L-2'), false);
  assert.deepEqual([s.getLead('L-1').dana_hold_reason, s.getLead('L-2').dana_hold_reason, s.getLead('L-3').dana_hold_reason], [null, 'cap_chat', 'send_failed']);
  assert.equal(inbox.clearHumanHold(null), false);
  s.close();
});

test("clearHumanHold with the answer's time ends the hold only when the answer is newer than every assistant send of the chat; client messages never keep it (Codex T07 r2, r3)", () => {
  const { s, inbox, at } = harness();
  const held = () => s.getLead('L-1').dana_hold_reason;
  const hold = () => s.updateLead('L-1', { dana_hold_reason: 'send_failed', dana_hold_until: null });
  chat(s, 'L-1');
  chat(s, 'L-2', { wa_jid: '966500000002@s.whatsapp.net' });
  // The client at NOW - 3 min; the assistant's send written at NOW - 2 min, failed at NOW - 1 min; then the hold.
  inbox.upsertMessage(msg({ key_id: 'C-1', ts: NOW - 180_000 }));
  at(NOW - 120_000);
  inbox.insertOutbox(out({ send_id: 'SND-d', sender_kind: 'dana', user_id: null }));
  at(NOW - 60_000);
  inbox.updateOutbox('SND-d', { status: 'failed' });
  hold();
  at(NOW);
  // The answer's own stored row and another chat's messages count for nothing.
  inbox.upsertMessage(msg({ key_id: 'H-old', direction: 'out', sender_kind: 'owner_number', ts: NOW - 240_000 }));
  inbox.upsertMessage(msg({ key_id: 'X-1', lead_id: 'L-2', ts: NOW + 60_000 }));
  for (const [label, ts] of [['before the client message and the send', NOW - 240_000], ['before the send was written', NOW - 150_000],
    ['before the send failed', NOW - 90_000], ['the same moment it failed', NOW - 60_000], ['no number', NaN], ['null', null]]) {
    assert.equal(inbox.clearHumanHold('L-1', { ts }), false, label);
    assert.equal(held(), 'send_failed', label);
  }
  assert.equal(inbox.clearHumanHold('L-1', { ts: NOW - 30_000 }), true, 'after everything');
  assert.equal(held(), null);
  // A client message newer than the answer, stored before the answer was found (Codex T07 r3),
  // does not keep the hold: what set it is the assistant's send, and the answer is newer than that.
  hold();
  inbox.upsertMessage(msg({ key_id: 'C-2', ts: NOW - 10_000 }));
  assert.equal(inbox.clearHumanHold('L-1', { ts: NOW - 20_000 }), true, 'a newer client message blocks nothing');
  assert.equal(held(), null);
  // Nor does another person's message stored after it: only the assistant's sends bound the hold.
  hold();
  inbox.upsertMessage(msg({ key_id: 'H-4', direction: 'out', sender_kind: 'owner_number', ts: NOW - 2_000 }));
  assert.equal(inbox.clearHumanHold('L-1', { ts: NOW - 20_000 }), true, 'a newer human message blocks nothing');
  // Another chat's assistant send counts for nothing.
  hold();
  at(NOW - 1_000);
  inbox.insertOutbox(out({ send_id: 'SND-x', lead_id: 'L-2', jid: '966500000002@s.whatsapp.net', sender_kind: 'dana', user_id: null }));
  at(NOW);
  assert.equal(inbox.clearHumanHold('L-1', { ts: NOW - 20_000 }), true, "another chat's send");
  // An assistant send of the chat newer than the answer keeps it: by when it failed, or when it was written.
  for (const [label, written, failed, before, after] of [
    ['failed after the answer', NOW - 25_000, NOW - 15_000, NOW - 20_000, NOW - 10_000],
    ['written after the answer', NOW - 5_000, null, NOW - 7_000, NOW - 3_000]]) {
    hold();
    at(written);
    inbox.insertOutbox(out({ send_id: `SND-${written}`, sender_kind: 'dana', user_id: null }));
    if (failed !== null) {
      at(failed);
      inbox.updateOutbox(`SND-${written}`, { status: 'failed' });
    }
    at(NOW);
    assert.equal(inbox.clearHumanHold('L-1', { ts: before }), false, label);
    assert.equal(held(), 'send_failed', label);
    assert.equal(inbox.clearHumanHold('L-1', { ts: after }), true, `${label}: a newer answer ends it`);
  }
  // A staff send is a person's, not the assistant's: it never bounds the hold.
  hold();
  at(NOW + 30_000);
  inbox.insertOutbox(out({ send_id: 'SND-s' }));
  assert.equal(inbox.clearHumanHold('L-1', { ts: NOW }), true);
  // Without a time, as before.
  hold();
  assert.equal(inbox.clearHumanHold('L-1'), true);
  s.close();
});

test("clearHumanHold bounds an accepted assistant send by when it was written: accepting it later (its copy read in a catch-up) moves no bound; an unsure or failed one still counts by when that happened (Claude T07 r6)", () => {
  const { s, inbox, at } = harness();
  const held = () => s.getLead('L-1').dana_hold_reason;
  const hold = () => s.updateLead('L-1', { dana_hold_reason: 'send_failed', dana_hold_until: null });
  chat(s, 'L-1');
  // The assistant's send written at NOW - 60 s, unsure at NOW - 45 s; then the hold.
  at(NOW - 60_000);
  inbox.insertOutbox(out({ send_id: 'SND-u', sender_kind: 'dana', user_id: null }));
  at(NOW - 45_000);
  inbox.updateOutbox('SND-u', { status: 'uncertain', error: 'timeout' });
  hold();
  at(NOW);
  // While it is unsure, an answer from before it went unsure leaves the hold.
  assert.equal(inbox.clearHumanHold('L-1', { ts: NOW - 50_000 }), false, 'unsure: before it went unsure');
  assert.equal(held(), 'send_failed');
  // A catch-up at NOW + 5 min reads its copy and accepts it: its `updated` is now the read time.
  at(NOW + 300_000);
  assert.equal(inbox.updateOutbox('SND-u', { status: 'accepted', key_id: 'WA-D-1' }), true);
  assert.equal(inbox.getOutbox('SND-u').updated, NOW + 300_000);
  // An answer from before the send was written, or of the same moment, still leaves the hold ...
  for (const [label, ts] of [['before the send was written', NOW - 70_000], ['the same moment it was written', NOW - 60_000]]) {
    assert.equal(inbox.clearHumanHold('L-1', { ts }), false, `accepted: ${label}`);
    assert.equal(held(), 'send_failed', label);
  }
  // ... and one written after it ends it, though it is older than the read that accepted the send.
  assert.equal(inbox.clearHumanHold('L-1', { ts: NOW }), true, 'accepted: after the send, before the read');
  assert.equal(held(), null);
  // A later send that went unsure, or failed, after the answer keeps the hold by that time.
  for (const [label, status] of [['unsure', 'uncertain'], ['failed', 'failed']]) {
    hold();
    at(NOW + 400_000);
    inbox.insertOutbox(out({ send_id: `SND-${status}`, sender_kind: 'dana', user_id: null }));
    at(NOW + 420_000);
    inbox.updateOutbox(`SND-${status}`, { status, error: 'timeout' });
    at(NOW + 500_000);
    assert.equal(inbox.clearHumanHold('L-1', { ts: NOW + 410_000 }), false, `${label}: after it was written, before it went ${label}`);
    assert.equal(held(), 'send_failed', label);
    assert.equal(inbox.clearHumanHold('L-1', { ts: NOW + 430_000 }), true, `${label}: a newer answer ends it`);
  }
  s.close();
});

test("recheckHumanHold asks clearHumanHold again with the newest stored human reply stamped while an accepted send was unsure: after it was written, no later than it went unsure (Codex T07 r4)", () => {
  /**
   * The assistant's send written at NOW - 60 s, unsure at NOW - 45 s, then the hold (timed
   * with `until`); `stored` are the chat's stored messages; `other` adds a second send, written
   * at NOW - 55 s and unsure at NOW - 40 s, that stays unsure. A catch-up at NOW + 5 min accepts
   * the first one, then asks again with the span it had.
   */
  const run = ({ stored = [], other = false, until = null, accept = true } = {}) => {
    const { s, inbox, at } = harness();
    chat(s, 'L-1');
    at(NOW - 60_000);
    inbox.insertOutbox(out({ send_id: 'SND-u', sender_kind: 'dana', user_id: null }));
    if (other) {
      at(NOW - 55_000);
      inbox.insertOutbox(out({ send_id: 'SND-v', sender_kind: 'dana', user_id: null, text: 'and more' }));
    }
    at(NOW - 45_000);
    inbox.updateOutbox('SND-u', { status: 'uncertain', error: 'timeout' });
    if (other) {
      at(NOW - 40_000);
      inbox.updateOutbox('SND-v', { status: 'uncertain', error: 'timeout' });
    }
    s.updateLead('L-1', { dana_hold_reason: 'send_failed', dana_hold_until: until });
    stored.forEach(([kind, ts], i) => inbox.upsertMessage(msg({
      key_id: `M-${i}`, direction: kind === 'client' ? 'in' : 'out', sender_kind: kind, ts,
    })));
    const before = inbox.getOutbox('SND-u');
    at(NOW + 300_000);
    if (accept) inbox.updateOutbox('SND-u', { status: 'accepted', key_id: 'WA-D-1' });
    const cleared = inbox.recheckHumanHold('L-1', { after: before.created, upTo: before.updated });
    const left = s.getLead('L-1').dana_hold_reason;
    s.close();
    return { cleared, left };
  };
  const ends = { cleared: true, left: null };
  const stays = { cleared: false, left: 'send_failed' };
  assert.deepEqual(run({ stored: [['owner_number', NOW - 50_000]] }), ends, "the owner's phone, in the span");
  assert.deepEqual(run({ stored: [['staff', NOW - 50_000]] }), ends, 'a staff reply, in the span');
  assert.deepEqual(run({ stored: [['owner_number', NOW - 45_000]] }), ends, 'the moment it went unsure');
  assert.deepEqual(run({ stored: [['owner_number', NOW - 60_000]] }), stays, 'the moment it was written: no newer than the send');
  assert.deepEqual(run({ stored: [['owner_number', NOW - 70_000]] }), stays, 'before it was written');
  assert.deepEqual(run({ stored: [['owner_number', NOW - 10_000]] }), stays, 'after the span (it was asked when it was read; no time of its own, stored at its read time): not asked here');
  assert.deepEqual(run({ stored: [['client', NOW - 50_000], ['dana', NOW - 50_000]] }), stays, "a client's message or the assistant's own is no person answering");
  assert.deepEqual(run({ stored: [['owner_number', NOW - 70_000], ['owner_number', NOW - 50_000], ['client', NOW - 48_000]] }), ends, 'the newest human reply in the span decides');
  assert.deepEqual(run({ stored: [['owner_number', NOW - 50_000]], other: true }), stays, 'another send still unsure since after the reply');
  assert.deepEqual(run({ stored: [['owner_number', NOW - 50_000]], accept: false }), stays, 'not accepted: the same rule, the unsure send still holds');
  assert.deepEqual(run({ stored: [['owner_number', NOW - 50_000]], until: NOW + 3_600_000 }), { cleared: false, left: 'send_failed' }, 'a timed hold runs to its end');
  // A span that is no span asks nothing.
  const { s, inbox } = harness();
  chat(s, 'L-1');
  s.updateLead('L-1', { dana_hold_reason: 'send_failed', dana_hold_until: null });
  inbox.upsertMessage(msg({ key_id: 'M-1', direction: 'out', sender_kind: 'owner_number', ts: NOW }));
  for (const span of [{}, { after: NOW - 60_000 }, { upTo: NOW }, { after: 'x', upTo: NOW }, { after: NOW, upTo: NOW }, { after: NOW + 1, upTo: NOW }]) {
    assert.equal(inbox.recheckHumanHold('L-1', span), false, JSON.stringify(span));
  }
  assert.equal(inbox.recheckHumanHold('L-1'), false);
  assert.equal(s.getLead('L-1').dana_hold_reason, 'send_failed');
  s.close();
});

test('pruneCandidates({ phones: true }) also deletes every OPEN row with a number; dismissed and lid-only rows stay; without it, as before', () => {
  const { s, inbox, at } = harness();
  const withPhone = inbox.noteCandidate({ phone: '966500000001', jid: JID, ts: NOW - DAY, words: ['villa'], dir: 'in' });
  const jidOnly = inbox.noteCandidate({ jid: '966500000002@s.whatsapp.net', ts: NOW - DAY, words: ['villa'], dir: 'in' });
  const lidOnly = inbox.noteCandidate({ lid: '100000000000001@lid', name: 'Sara', ts: NOW - DAY, words: ['lid-only'], dir: 'in' });
  const phoneAndLid = inbox.noteCandidate({ phone: '966500000004', lid: '100000000000004@lid', ts: NOW - DAY, words: ['villa'], dir: 'in' });
  const dismissed = inbox.noteCandidate({ phone: '966500000005', ts: NOW - DAY, words: ['villa'], dir: 'in' });
  at(NOW - 1000);
  inbox.dismissCandidate(dismissed.cand_id);
  at(NOW);
  // Without the option: the cutoffs alone, exactly the old results.
  assert.deepEqual(inbox.pruneCandidates({ openBefore: NOW - 30 * DAY, dismissedBefore: NOW - 365 * DAY }), { open: 0, dismissed: 0 });
  assert.equal(inbox.countCandidates(), 4);
  assert.deepEqual(inbox.pruneCandidates({ phones: true }), { open: 0, dismissed: 0, phones: 3 });
  assert.equal(inbox.getCandidate(withPhone.cand_id), null);
  assert.equal(inbox.getCandidate(jidOnly.cand_id), null, 'a phone jid is a number too');
  assert.equal(inbox.getCandidate(phoneAndLid.cand_id), null);
  assert.ok(inbox.getCandidate(lidOnly.cand_id), 'a hidden-number row stays');
  assert.equal(inbox.getCandidate(dismissed.cand_id).state, 'dismissed', "the owner's Not a client stays");
  assert.deepEqual(inbox.pruneCandidates({ phones: true }), { open: 0, dismissed: 0, phones: 0 }, 'once is enough');
  // `phones` must be exactly true: anything else is the old call.
  inbox.noteCandidate({ phone: '966500000006', ts: NOW - DAY, words: ['villa'], dir: 'in' });
  assert.deepEqual(inbox.pruneCandidates({ phones: 'yes' }), { open: 0, dismissed: 0 });
  assert.equal(inbox.countCandidates(), 2);
  s.close();
});

test('dismissedCandidateFor: the dismissed row that holds any of the ids, by phone, jid or lid; an open row or no id → null', () => {
  const { s, inbox } = harness();
  const byPhone = inbox.noteCandidate({ phone: '966500000001', jid: JID, ts: NOW - DAY, words: ['villa'], dir: 'in' });
  const byLid = inbox.noteCandidate({ lid: '100000000000002@lid', ts: NOW - DAY, words: ['lid-only'], dir: 'in' });
  const open = inbox.noteCandidate({ phone: '966500000003', lid: '100000000000003@lid', ts: NOW - DAY, words: ['villa'], dir: 'in' });
  inbox.dismissCandidate(byPhone.cand_id);
  inbox.dismissCandidate(byLid.cand_id);
  assert.equal(inbox.dismissedCandidateFor({ phone: '966500000001' })?.cand_id, byPhone.cand_id);
  assert.equal(inbox.dismissedCandidateFor({ jid: JID })?.cand_id, byPhone.cand_id);
  assert.equal(inbox.dismissedCandidateFor({ phone: '966500000099', jid: null, lid: '100000000000002@lid' })?.cand_id, byLid.cand_id, 'any of them');
  assert.equal(inbox.dismissedCandidateFor({ phone: '966500000001', lid: '100000000000002@lid' })?.cand_id, byPhone.cand_id, 'the number first');
  const row = inbox.dismissedCandidateFor({ lid: '100000000000002@lid' });
  assert.deepEqual([row.state, row.name, row.hits], ['dismissed', null, 0], 'a dismissed row keeps its ids only');
  assert.equal(inbox.dismissedCandidateFor({ phone: '966500000003' }), null, 'an open row is not a dismissal');
  assert.equal(inbox.dismissedCandidateFor({ lid: '100000000000003@lid' }), null);
  assert.equal(inbox.dismissedCandidateFor({ phone: '', jid: '  ', lid: null }), null, 'no id');
  assert.equal(inbox.dismissedCandidateFor(), null);
  assert.equal(open.state, 'open');
  // One prepared statement per id, cached like findCandidate's: a second call prepares nothing.
  let prepares = 0;
  const real = s.db.prepare.bind(s.db);
  s.db.prepare = (sql) => { prepares += 1; return real(sql); };
  inbox.dismissedCandidateFor({ phone: '966500000088', jid: '966500000088@s.whatsapp.net', lid: '100000000000088@lid' });
  assert.equal(prepares, 0, 'the three statements were prepared by the calls above');
  s.db.prepare = real;
  s.close();
});

test("an outbox row keeps its media kind ('document' or none); resolveUncertainDocument finds a lead's oldest open document send near a time", () => {
  const { s, inbox, at } = harness();
  chat(s, 'L-1');
  chat(s, 'L-2', { wa_jid: '966500000002@s.whatsapp.net' });
  assert.equal(inbox.insertOutbox(out({ send_id: 'SND-t', sender_kind: 'dana', user_id: null })).row.media_kind, null);
  assert.equal(inbox.insertOutbox(out({ send_id: 'SND-d1', sender_kind: 'dana', user_id: null, media_kind: 'document', status: 'uncertain', text: 'BONA-W003 brochure' })).row.media_kind, 'document');
  at(NOW + 10_000);
  inbox.insertOutbox(out({ send_id: 'SND-d2', sender_kind: 'dana', user_id: null, media_kind: 'document', status: 'pending', text: 'BONA-W004 brochure' }));
  inbox.insertOutbox(out({ send_id: 'SND-d3', lead_id: 'L-2', sender_kind: 'dana', user_id: null, media_kind: 'document', status: 'uncertain' }));
  assert.throws(() => inbox.insertOutbox(out({ send_id: 'SND-bad', sender_kind: 'dana', media_kind: 'location' })), RangeError);
  assert.equal(inbox.getOutbox('SND-bad'), null);
  assert.equal(inbox.resolveUncertainDocument({ leadId: 'L-1', ts: NOW + 60_000 })?.send_id, 'SND-d1', 'the oldest');
  assert.equal(inbox.resolveUncertainDocument({ leadId: 'L-1', ts: NOW + 125_000 })?.send_id, 'SND-d2', 'the first is out of the window by then');
  assert.equal(inbox.resolveUncertainDocument({ leadId: 'L-1', ts: NOW + 131_000 }), null);
  assert.equal(inbox.resolveUncertainDocument({ leadId: 'L-2', ts: NOW + 10_000 })?.send_id, 'SND-d3');
  inbox.updateOutbox('SND-d1', { status: 'accepted', key_id: 'K-D1' });
  assert.equal(inbox.resolveUncertainDocument({ leadId: 'L-1', ts: NOW + 60_000 })?.send_id, 'SND-d2', 'a resolved row is not open');
  assert.equal(inbox.resolveUncertainDocument({ leadId: 'L-1', ts: 'x' }), null);
  assert.equal(inbox.resolveUncertainDocument({ leadId: null, ts: NOW }), null);
  // A staff row is never one (a brochure is the assistant's).
  inbox.insertOutbox(out({ send_id: 'SND-s', lead_id: 'L-2', media_kind: 'document', status: 'uncertain' }));
  inbox.updateOutbox('SND-d3', { status: 'accepted', key_id: 'K-D3' });
  assert.equal(inbox.resolveUncertainDocument({ leadId: 'L-2', ts: NOW + 10_000 }), null);
  // A note or a code keeps no media kind, as it keeps no text.
  assert.equal(inbox.insertOutbox({ send_id: 'SND-n', jid: OWNER_JID, sender_kind: 'note', media_kind: 'document' }).row.media_kind, null);
  s.close();
});

test('Bona Reach: insertOutbox keeps an origin of reach (a Dana row only), refuses any other origin, and reachOpenerFor finds the lead\'s one unresolved opener by its text, at any age', () => {
  const { s, inbox, tick } = harness();
  chat(s, 'L-R');
  const r = inbox.insertOutbox(out({ send_id: 'SND-R1', lead_id: 'L-R', sender_kind: 'dana', user_id: null, text: 'Hello from Bona', origin: 'reach' }));
  assert.equal(r.row.origin, 'reach');
  assert.equal(r.row.covers_ts, null);
  assert.throws(() => inbox.insertOutbox(out({ send_id: 'SND-R2', sender_kind: 'dana', origin: 'campaign' })), RangeError, 'only reach');
  assert.throws(() => inbox.insertOutbox(out({ send_id: 'SND-R3', sender_kind: 'staff', origin: 'reach' })), RangeError, 'a reach row is a Dana row');
  assert.equal(inbox.insertOutbox(out({ send_id: 'SND-R4' })).row.origin, null, 'every other row as before');
  // Days later, still found: there is one opener per lead, so no time window.
  tick(5 * DAY);
  assert.equal(inbox.reachOpenerFor({ leadId: 'L-R', text: 'Hello from Bona' })?.send_id, 'SND-R1');
  assert.equal(inbox.reachOpenerFor({ leadId: 'L-R', text: 'Other words' }), null, 'only its own text');
  assert.equal(inbox.reachOpenerFor({ leadId: 'L-1', text: 'Hello from Bona' }), null, 'only its own lead');
  assert.equal(inbox.reachOpenerFor({ leadId: 'L-R', text: '' }), null);
  inbox.updateOutbox('SND-R1', { status: 'uncertain', error: 'timeout' });
  assert.equal(inbox.reachOpenerFor({ leadId: 'L-R', text: 'Hello from Bona' })?.send_id, 'SND-R1', 'an unsure one too');
  inbox.updateOutbox('SND-R1', { status: 'accepted', key_id: 'KEY-R1' });
  assert.equal(inbox.reachOpenerFor({ leadId: 'L-R', text: 'Hello from Bona' }), null, 'a settled one is found by its key, not here');
  inbox.insertOutbox(out({ send_id: 'SND-R5', lead_id: 'L-R', sender_kind: 'dana', user_id: null, text: 'Plain', status: 'pending' }));
  assert.equal(inbox.reachOpenerFor({ leadId: 'L-R', text: 'Plain' }), null, 'a Dana row with no origin is never a reach opener');
});

test('Bona Reach (PR 134 r1): reachOpenerFor also finds an opener marked failed when the failure may have delivered it (5xx, network, timeout), never a refusal', () => {
  const { s, inbox } = harness();
  chat(s, 'L-R');
  inbox.insertOutbox(out({ send_id: 'SND-RF1', lead_id: 'L-R', sender_kind: 'dana', user_id: null, text: 'Hello from Bona', origin: 'reach' }));
  for (const error of ['http_500', 'http_503', 'network', 'timeout']) {
    inbox.updateOutbox('SND-RF1', { status: 'failed', error });
    assert.equal(inbox.reachOpenerFor({ leadId: 'L-R', text: 'Hello from Bona' })?.send_id, 'SND-RF1', error);
  }
  for (const error of ['http_400', 'http_401', 'not_vouched', 'rate_limited', 'error', null]) {
    inbox.updateOutbox('SND-RF1', { status: 'failed', error });
    assert.equal(inbox.reachOpenerFor({ leadId: 'L-R', text: 'Hello from Bona' }), null, String(error));
  }
});

/* ---------------- files in a chat (schema v16, fix round 1) ---------------- */

test('a team member\'s file with a caption is never settled by a plain text of the same words; a real text still is', () => {
  const { s, inbox, at } = harness();
  at(NOW);
  const caption = 'the plan, as promised';
  inbox.insertOutbox(out({ send_id: 'SND-file', text: caption, status: 'uncertain', staff_media: 'document', attach_id: 'cf-aaaaaaaaaaaaaaaaaaaaaaaa' }));
  assert.equal(inbox.getOutbox('SND-file').staff_media, 'document');
  assert.equal(inbox.getOutbox('SND-file').media_kind, null);
  assert.equal(inbox.resolveUncertain({ leadId: 'L-1', text: caption, ts: NOW + 1000 }), null, 'a text echo does not settle a file');
  inbox.insertOutbox(out({ send_id: 'SND-text', text: caption, status: 'uncertain' }));
  assert.equal(inbox.resolveUncertain({ leadId: 'L-1', text: caption, ts: NOW + 1000 }).send_id, 'SND-text');
  inbox.insertOutbox(out({ send_id: 'SND-bad', sender_kind: 'dana', text: 'x', staff_media: 'image' }));
  assert.equal(inbox.getOutbox('SND-bad').staff_media, null, 'only a staff row carries the mark');
  s.close();
});

test('retention removes the file and property rows of a chat with no message, with its outbox rows, and leaves other chats', () => {
  const { s, inbox } = harness();
  const addFiles = (id) => {
    s.db.prepare("INSERT INTO chat_files (file_id, lead_id, kind, mime, name, size, rel_path, sha256, created) VALUES (?,?,'document','application/pdf','a.pdf',1,?, 'x', ?)").run(`cf-${id.padEnd(24, '0')}`, id, `2026-12/${id}`, NOW);
    s.db.prepare("INSERT INTO chat_property_files (lead_id, listing_id, mode, origin, status, created) VALUES (?,'BONA-W001','link','human','accepted',?)").run(id, NOW);
  };
  chat(s, 'L-1'); chat(s, 'L-2', { wa_jid: '966500000002@s.whatsapp.net' }); chat(s, 'L-3', { wa_jid: '966500000003@s.whatsapp.net' });
  // L-1: only a send, no message (failed). L-2: a message, young. L-3: files but no send and no message.
  inbox.insertOutbox(out({ send_id: 'SND-1', status: 'failed' }));
  inbox.upsertMessage(msg({ key_id: 'K-2', lead_id: 'L-2', jid: '966500000002@s.whatsapp.net', ts: NOW + 3 * DAY }));
  for (const id of ['L-1', 'L-2', 'L-3']) addFiles(id);
  inbox.retentionPurge(NOW + 2 * DAY - 1000);
  const left = (t) => s.db.prepare(`SELECT lead_id FROM ${t} ORDER BY lead_id`).all().map((r) => r.lead_id);
  assert.deepEqual(left('chat_files'), ['L-2']);
  assert.deepEqual(left('chat_property_files'), ['L-2']);
  s.close();
});

test('retention: a message-less chat keeps the file and ledger rows newer than the cutoff, even when an older send of it expires', () => {
  const { s, inbox } = harness();
  chat(s, 'L-1');
  inbox.insertOutbox(out({ send_id: 'SND-old', status: 'failed' })); // created NOW
  const file = (id, created) => s.db.prepare("INSERT INTO chat_files (file_id, lead_id, kind, mime, name, size, rel_path, sha256, created) VALUES (?,'L-1','document','application/pdf','a.pdf',1,?,'x',?)").run(id, `2026-12/${id}`, created);
  const ledger = (created) => s.db.prepare("INSERT INTO chat_property_files (lead_id, listing_id, mode, origin, status, created) VALUES ('L-1','BONA-W001','link','human','accepted',?)").run(created);
  file('cf-old000000000000000000000', NOW); ledger(NOW);
  file('cf-new000000000000000000000', NOW + 3 * DAY); ledger(NOW + 3 * DAY);
  inbox.retentionPurge(NOW + DAY);
  assert.deepEqual(s.db.prepare('SELECT file_id FROM chat_files').all().map((r) => r.file_id), ['cf-new000000000000000000000']);
  assert.deepEqual(s.db.prepare('SELECT created FROM chat_property_files').all().map((r) => r.created), [NOW + 3 * DAY]);
  s.close();
});
