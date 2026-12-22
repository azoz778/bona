import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBudget, riyadhDay, RIYADH_OFFSET_MS, ipShareKey, secondsToRiyadhMidnight,
  MAX_CHATS_PER_DAY, MAX_CALLS_PER_DAY, MAX_CHATS_PER_IP_PER_DAY, MAX_CALLS_PER_IP_PER_DAY,
} from '../lib/budget.mjs';

const HOUR = 60 * 60 * 1000;

test('the day boundary is midnight in Jeddah, not midnight UTC', () => {
  // 2026-09-06 21:30 UTC is already 2026-09-07 in Riyadh (UTC+3).
  assert.equal(riyadhDay(Date.parse('2026-09-06T21:30:00Z')), '2026-09-07');
  assert.equal(riyadhDay(Date.parse('2026-09-06T20:59:59Z')), '2026-09-06');
  assert.equal(RIYADH_OFFSET_MS, 3 * HOUR);
});

test('a budget spends exactly its ceiling, then refuses', () => {
  const budget = createBudget({ maxChats: 2, maxCalls: 1, now: () => 0 });
  assert.deepEqual([budget.takeChat(), budget.takeChat(), budget.takeChat()], [true, true, false]);
  assert.deepEqual([budget.takeCall(), budget.takeCall()], [true, false]);
  const c = budget.counters();
  assert.equal(c.chats, 2);
  assert.equal(c.calls, 1);
});

test('chat and call ceilings are independent', () => {
  const budget = createBudget({ maxChats: 1, maxCalls: 5, now: () => 0 });
  assert.equal(budget.takeChat(), true);
  assert.equal(budget.takeChat(), false);
  assert.equal(budget.takeCall(), true, 'a spent chat budget must not close voice as well');
});

test('an exhausted budget is logged once, not once per rejected request', () => {
  const lines = [];
  const budget = createBudget({ maxChats: 1, now: () => 0, log: (o) => lines.push(o) });
  budget.takeChat();
  for (let i = 0; i < 5; i += 1) budget.takeChat();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].evt, 'budget.exhausted');
  assert.equal(lines[0].kind, 'chats');
  assert.equal(lines[0].level, 'warn');
});

test('counters reset at the Riyadh midnight, and can trip again the next day', () => {
  let t = Date.parse('2026-09-06T12:00:00Z');
  const lines = [];
  const budget = createBudget({ maxChats: 1, now: () => t, log: (o) => lines.push(o) });
  assert.equal(budget.takeChat(), true);
  assert.equal(budget.takeChat(), false);
  t = Date.parse('2026-09-06T20:59:00Z');
  assert.equal(budget.takeChat(), false, 'still the same day in Jeddah');
  t = Date.parse('2026-09-06T21:01:00Z');
  assert.equal(budget.takeChat(), true, 'a new day in Jeddah, a fresh budget');
  assert.equal(budget.counters().day, '2026-09-07');
  assert.equal(budget.takeChat(), false);
  assert.equal(lines.length, 2, 'each day gets its own warning');
});

test('a refunded unit goes back into the day — a failed call cost the owner nothing', () => {
  const budget = createBudget({ maxChats: 3, maxCalls: 2, now: () => 0 });
  assert.equal(budget.take('chats'), true);
  assert.equal(budget.counters().chats, 1);
  budget.refund('chats');
  assert.equal(budget.counters().chats, 0);
  // Chat and call stay independent through a refund too.
  budget.take('calls');
  budget.refund('chats');
  assert.equal(budget.counters().calls, 1, 'a chat refund must not hand back a call');
});

test('a refund never pushes a counter below zero', () => {
  const budget = createBudget({ maxChats: 2, now: () => 0 });
  budget.refund('chats');
  budget.refund('chats');
  assert.equal(budget.counters().chats, 0);
  assert.equal(budget.takeChat(), true, 'and the ceiling is still the ceiling');
  assert.equal(budget.takeChat(), true);
  assert.equal(budget.takeChat(), false);
});

test('a refund reopens an exhausted day, and the ceiling can be announced again', () => {
  const lines = [];
  const budget = createBudget({ maxChats: 1, now: () => 0, log: (o) => lines.push(o) });
  assert.equal(budget.takeChat(), true);
  assert.equal(budget.takeChat(), false);
  assert.equal(lines.length, 1);
  budget.refund('chats');
  assert.equal(budget.takeChat(), true, 'the returned unit is spendable');
  assert.equal(budget.takeChat(), false);
  assert.equal(lines.length, 2, 'the second exhaustion is worth saying out loud');
});

test('a refund that lands after midnight in Jeddah is dropped, not carried over', () => {
  let t = Date.parse('2026-09-06T12:00:00Z');
  const budget = createBudget({ maxChats: 2, now: () => t });
  assert.equal(budget.takeChat(), true);
  t = Date.parse('2026-09-06T21:01:00Z');   // a new day in Riyadh
  budget.refund('chats');
  assert.equal(budget.counters().chats, 0, "yesterday's unit cannot be spent today");
  assert.equal(budget.counters().day, '2026-09-07');
});

/* One address's share of the day (audit bona.u01.sec.1): one host must not close the concierge for everybody. */

test('past its share an address is refused and the day does not move; another address is untouched', () => {
  const lines = [];
  const budget = createBudget({ maxChats: 300, maxCalls: 60, maxChatsPerIp: 2, maxCallsPerIp: 1, now: () => 0, log: (o) => lines.push(o) });
  assert.deepEqual([budget.takeFor('chats', '203.0.113.7'), budget.takeFor('chats', '203.0.113.7'), budget.takeFor('chats', '203.0.113.7')], ['ok', 'ok', 'ip']);
  assert.deepEqual([budget.takeFor('calls', '203.0.113.7'), budget.takeFor('calls', '203.0.113.7')], ['ok', 'ip']);
  for (let i = 0; i < 50; i += 1) assert.equal(budget.takeFor('chats', '203.0.113.7'), 'ip');
  assert.equal(budget.counters().chats, 2, 'the refused asks never reached the day');
  assert.equal(budget.counters().calls, 1);
  assert.deepEqual([budget.takeFor('chats', '198.51.100.9'), budget.takeFor('calls', '198.51.100.9')], ['ok', 'ok'], 'a second address has its own share');
  assert.equal(budget.counters().chats, 3);
  const used = lines.filter((l) => l.evt === 'budget.ip_share_used');
  assert.equal(used.length, 2, 'logged once per address and kind, not per refused ask');
  assert.deepEqual(used.map((l) => [l.kind, l.max, l.ip, l.level]), [['chats', 2, '203.0.113.7', 'warn'], ['calls', 1, '203.0.113.7', 'warn']]);
});

test('the day still stops everybody, and a day that is used up charges no address', () => {
  const budget = createBudget({ maxChats: 2, maxChatsPerIp: 1, now: () => 0 });
  assert.equal(budget.takeFor('chats', '203.0.113.1'), 'ok');
  assert.equal(budget.takeFor('chats', '203.0.113.2'), 'ok');
  for (let i = 0; i < 3; i += 1) assert.equal(budget.takeFor('chats', '203.0.113.3'), 'day');
  budget.refundFor('chats', '203.0.113.2');
  // .3 has a share of one: had a 'day' answer charged it, this would be 'ip'.
  assert.equal(budget.takeFor('chats', '203.0.113.3'), 'ok');
  assert.equal(budget.take('chats'), false, 'Dana spends the same day (take, no address)');
});

test('a refund gives the unit back to the day and to the address', () => {
  const budget = createBudget({ maxChats: 300, maxCalls: 60, maxCallsPerIp: 1, now: () => 0 });
  assert.equal(budget.takeFor('calls', '203.0.113.7'), 'ok');
  assert.equal(budget.takeFor('calls', '203.0.113.7'), 'ip');
  budget.refundFor('calls', '203.0.113.7');
  assert.equal(budget.counters().calls, 0);
  assert.equal(budget.takeFor('calls', '203.0.113.7'), 'ok', 'a failed call does not use up the visitor\'s share');
  assert.equal(budget.takeFor('calls', '203.0.113.7'), 'ip');
  budget.refundFor('chats', '203.0.113.7');
  assert.equal(budget.takeFor('calls', '203.0.113.7'), 'ip', 'a chat refund does not hand back a call');
});

test('shares reset at the Riyadh midnight with the day', () => {
  let t = Date.parse('2026-09-06T12:00:00Z');
  const budget = createBudget({ maxChatsPerIp: 1, now: () => t });
  assert.equal(budget.takeFor('chats', '203.0.113.7'), 'ok');
  assert.equal(budget.takeFor('chats', '203.0.113.7'), 'ip');
  t = Date.parse('2026-09-06T20:59:00Z');
  assert.equal(budget.takeFor('chats', '203.0.113.7'), 'ip', 'still the same day in Jeddah');
  t = Date.parse('2026-09-06T21:01:00Z');
  assert.equal(budget.takeFor('chats', '203.0.113.7'), 'ok', 'a new day in Jeddah, a new share');
});

test('an IPv6 address is counted as its /64; IPv4 and IPv4-mapped are the address itself', () => {
  assert.equal(ipShareKey('203.0.113.7'), '203.0.113.7');
  assert.equal(ipShareKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(ipShareKey('2001:db8:aa:bb:1:2:3:4'), '2001:db8:aa:bb::/64');
  assert.equal(ipShareKey('2001:0DB8:00aa:00bb:ffff::9'), '2001:db8:aa:bb::/64');
  assert.equal(ipShareKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(ipShareKey('2001:db8:0:0:5::1'), '2001:db8:0:0::/64');
  assert.notEqual(ipShareKey('2001:db8:aa:bc::1'), ipShareKey('2001:db8:aa:bb::1'));
  assert.equal(ipShareKey('unknown'), 'unknown');
  assert.equal(ipShareKey('1:2:3:4:5:6:7:8:9'), '1:2:3:4:5:6:7:8:9', 'junk is itself, never a shared /64');
  const budget = createBudget({ maxChatsPerIp: 2, now: () => 0 });
  assert.equal(budget.takeFor('chats', '2001:db8:aa:bb::1'), 'ok');
  assert.equal(budget.takeFor('chats', '2001:db8:aa:bb::2'), 'ok');
  assert.equal(budget.takeFor('chats', '2001:db8:aa:bb:dead:beef:0:3'), 'ip', 'a new address in the same /64 is the same visitor');
  assert.equal(budget.takeFor('chats', '2001:db8:aa:bc::1'), 'ok');
});

test('the default share lets a real visitor chat and call, and is a small part of the day', () => {
  const budget = createBudget({ now: () => 0 });
  for (let i = 0; i < 3; i += 1) assert.equal(budget.takeFor('chats', '203.0.113.7'), 'ok', `conversation ${i + 1}`);
  for (let i = 0; i < 2; i += 1) assert.equal(budget.takeFor('calls', '203.0.113.7'), 'ok', `call ${i + 1}`);
  assert.ok(MAX_CHATS_PER_IP_PER_DAY * 10 <= MAX_CHATS_PER_DAY, 'one address takes a tenth of the chats at most');
  assert.ok(MAX_CALLS_PER_IP_PER_DAY * 10 <= MAX_CALLS_PER_DAY, 'one address takes a tenth of the calls at most');
  for (const bad of [0, -1, null, Number.NaN, '5']) {
    const b = createBudget({ maxChatsPerIp: bad, maxCallsPerIp: bad, now: () => 0 });
    assert.equal(b.takeFor('chats', '203.0.113.7'), 'ok', `share ${String(bad)} is the default, never a closed door`);
    assert.equal(b.takeFor('calls', '203.0.113.7'), 'ok');
  }
});

test('Retry-After of a used share runs to the next midnight in Jeddah', () => {
  assert.equal(secondsToRiyadhMidnight(Date.parse('2026-09-06T20:59:00Z')), 60);
  assert.equal(secondsToRiyadhMidnight(Date.parse('2026-09-06T21:00:00Z')), 24 * 60 * 60);
  assert.equal(secondsToRiyadhMidnight(Date.parse('2026-09-06T20:59:59.900Z')), 1);
});
