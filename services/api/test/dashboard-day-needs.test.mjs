/** Who waits for us, in one order (lib/dashboard/day/needs.mjs). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { collectNeeds, nextNeed } from '../lib/dashboard/day/needs.mjs';

const NOW = 1_800_000_000_000; const MIN = 60_000; const H = 60 * MIN; const D = 24 * H;
const lead = (id, over = {}) => ({ lead_id: id, name: id, phone_e164: `9665${id}`, inbox_state: 'in', created: NOW - D, first_reply_ts: null, stage: 'new', ...over });
const chat = (id, minutes, over = {}) => ({ ...lead(id), last_direction: 'in', last_text: `hello from ${id}`, last_msg_ts: NOW - minutes * MIN, ...over });
const base = { now: NOW, chats: [], firstUnanswered: () => null, waiting: [], missed: [], later: [], leadOfCall: () => null, viewings: [] };
const ids = (r) => r.list.map((n) => n.lead?.lead_id ?? n.call.call_id);

test('the longest wait first, counted from the first message nobody answered', () => {
  const r = collectNeeds({ ...base, chats: [chat('a', 5), chat('b', 3)], firstUnanswered: (id) => (id === 'b' ? NOW - 90 * MIN : NOW - 5 * MIN) });
  assert.deepEqual(ids(r), ['b', 'a']);
  assert.equal(r.list[0].ms, 90 * MIN);
  assert.equal(r.list[0].text, 'hello from b');
});

test('a chat we answered does not wait; one the assistant handed to a person does', () => {
  const r = collectNeeds({ ...base, firstUnanswered: (id) => (id === 'sent' ? null : NOW - H),
    chats: [chat('done', 10, { last_direction: 'out' }), chat('sent', 10), chat('hand', 20, { last_direction: 'out', needs_human: 1 })] });
  assert.deepEqual(ids(r), ['hand']);
});

test('a visit within two hours comes first, however short the wait; a visit later today or already begun does not', () => {
  const r = collectNeeds({ ...base, chats: [chat('long', 300), chat('soon', 2), chat('late', 1), chat('past', 3)],
    firstUnanswered: (id) => ({ long: NOW - 300 * MIN, soon: NOW - 2 * MIN, late: NOW - MIN, past: NOW - 3 * MIN }[id]),
    viewings: [{ lead_id: 'soon', due_ts: NOW + 50 * MIN }, { lead_id: 'late', due_ts: NOW + 3 * H }, { lead_id: 'past', due_ts: NOW - MIN }] });
  assert.deepEqual(ids(r), ['soon', 'long', 'past', 'late']);
  assert.equal(r.list[0].soon, NOW + 50 * MIN);
  assert.equal(r.list[1].soon, null);
});

test('a lead without a chat waits from its first message or its making; a lead whose chat we answered does not', () => {
  const r = collectNeeds({ ...base, chats: [chat('answered', 5, { last_direction: 'out' }), { ...lead('empty'), last_direction: null }],
    waiting: [lead('form', { inbox_state: null, created: NOW - 2 * H }), lead('answered'), lead('empty', { first_inbound_ts: NOW - 3 * H })] });
  assert.deepEqual(ids(r), ['empty', 'form']);
});

test('a missed call waits until somebody spoke to the caller, on the phone or in the chat', () => {
  const m = (id, minutes, caller) => ({ call_id: id, caller_e164: caller, started: NOW - minutes * MIN, missed: 1, seconds: 0 });
  const r = collectNeeds({ ...base,
    missed: [m('c1', 10, '1'), m('c1b', 40, '1'), m('c2', 60, '2'), m('c3', 90, '3'), m('c4', 120, '4')],
    later: [{ caller_e164: '2', started: NOW - 30 * MIN, missed: 0, seconds: 45 }, { caller_e164: '4', started: NOW - 30 * MIN, missed: 0, seconds: 0 }],
    leadOfCall: (c) => (c.caller_e164 === '3' ? lead('spoke', { last_human_out_ts: NOW - 5 * MIN }) : c.caller_e164 === '1' ? lead('ring') : null) });
  assert.deepEqual(ids(r), ['c4', 'ring']);
  assert.equal(r.list[1].ms, 40 * MIN, 'two rings: from the first');
  assert.equal(r.list[1].missed, true);
});

test('a later call that the line cut when it answered is no talk: the missed call still waits', () => {
  const r = collectNeeds({ ...base, missed: [{ call_id: 'c1', caller_e164: '1', started: NOW - 60 * MIN, missed: 1, seconds: 0 }],
    later: [{ caller_e164: '1', started: NOW - 30 * MIN, missed: 0, seconds: 12, end_reason: 'answer failed' }] });
  assert.deepEqual(ids(r), ['c1']);
});

test('a client who wrote and rang is one line', () => {
  const r = collectNeeds({ ...base, chats: [chat('a', 5)], firstUnanswered: () => NOW - 5 * MIN,
    missed: [{ call_id: 'c', caller_e164: '1', started: NOW - 30 * MIN, missed: 1 }], leadOfCall: () => lead('a') });
  assert.equal(r.list.length, 1);
  assert.equal(r.list[0].missed, true);
  assert.equal(r.list[0].text, 'hello from a');
  assert.equal(r.list[0].ms, 30 * MIN);
});

test('each says whether there is a chat to open', () => {
  const hidden = lead('hidden');
  const r = collectNeeds({ ...base, chats: [chat('a', 5)], firstUnanswered: () => NOW - 5 * MIN, waiting: [hidden, lead('a')],
    missed: [{ call_id: 'c1', caller_e164: '9665a', started: NOW - 60 * MIN, missed: 1, seconds: 0 }], leadOfCall: () => lead('a') });
  assert.deepEqual(r.list.map((n) => [n.lead.lead_id, n.chat]).sort(), [['a', true], ['hidden', false]]);
});

test('older than a week is counted, not listed, unless that client has a visit soon', () => {
  const r = collectNeeds({ ...base, chats: [chat('old', 1), chat('oldsoon', 1), chat('new', 1)], firstUnanswered: (id) => (id === 'new' ? NOW - H : NOW - 8 * D),
    viewings: [{ lead_id: 'oldsoon', due_ts: NOW + H }] });
  assert.deepEqual(ids(r), ['oldsoon', 'new']);
  assert.equal(r.older, 1);
});

test('Next is the first in the order who is not the client just answered, and has a chat or a page', () => {
  const r = collectNeeds({ ...base, chats: [chat('a', 9), chat('b', 5)], firstUnanswered: (id) => NOW - (id === 'a' ? 9 : 5) * MIN });
  assert.equal(nextNeed(r.list, 'a').lead.lead_id, 'b');
  assert.equal(nextNeed(r.list, 'x').lead.lead_id, 'a');
  assert.equal(nextNeed(r.list.slice(0, 1), 'a'), null);
});

test('a missed call steps back after a day: it no longer stands before a client who wrote today, and it is still listed', () => {
  const m = (id, hours) => ({ call_id: id, caller_e164: id, started: NOW - hours * H, missed: 1, seconds: 0 });
  const r = collectNeeds({ ...base, chats: [chat('today', 20), chat('older', 30 * 60)], firstUnanswered: (id) => (id === 'today' ? NOW - 20 * MIN : NOW - 30 * H),
    missed: [m('old1', 50), m('old2', 26), m('fresh', 5)] });
  assert.deepEqual(ids(r), ['older', 'fresh', 'today', 'old1', 'old2']);
  assert.equal(r.older, 0);
});

test('an old missed call of a client who also wrote, or who has a visit soon, does not step back', () => {
  const m = (id) => ({ call_id: id, caller_e164: id, started: NOW - 40 * H, missed: 1, seconds: 0 });
  const r = collectNeeds({ ...base, chats: [chat('wrote', 5), chat('b', 60)], firstUnanswered: (id) => (id === 'wrote' ? NOW - 5 * MIN : NOW - H),
    missed: [m('wrote'), m('visit')], leadOfCall: (c) => lead(c.caller_e164), viewings: [{ lead_id: 'visit', due_ts: NOW + H }] });
  assert.deepEqual(ids(r), ['visit', 'wrote', 'b']);
});
