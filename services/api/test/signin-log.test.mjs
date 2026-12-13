/**
 * The owner's sign-in history (2026-12-13 easy-staff-sign-in design §9): one row per try, newest first, 100 a page,
 * filters, 90 days.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../lib/db.mjs';
import { createSigninLog, RESULTS, METHODS, HISTORY_DAYS, PAGE } from '../lib/dashboard/signin-log.mjs';

const NOW = 1_790_500_000_000;
const DAY = 86_400_000;

function harness() {
  let clock = NOW;
  const db = openDb(':memory:');
  const log = createSigninLog({ db, now: () => clock });
  return { db, log, tick: (ms) => { clock += ms; }, get clock() { return clock; } };
}

test('H9-1 record and list: newest first, every field; unknown person is null; an unknown method or result is refused', () => {
  const h = harness();
  h.log.record({ userId: 'U1', method: 'code', result: 'ok', label: 'Chrome on Windows' });
  h.tick(1000);
  h.log.record({ userId: null, method: 'google', result: 'not_on_team', label: 'Safari on iPhone' });
  h.tick(1000);
  h.log.record({ userId: 'U2', method: 'code', result: 'wrong_code', label: null });
  const { rows, more } = h.log.list({});
  assert.equal(more, false);
  assert.deepEqual(rows.map((r) => [r.ts, r.user_id, r.method, r.result, r.device_label]), [
    [NOW + 2000, 'U2', 'code', 'wrong_code', null],
    [NOW + 1000, null, 'google', 'not_on_team', 'Safari on iPhone'],
    [NOW, 'U1', 'code', 'ok', 'Chrome on Windows'],
  ]);
  assert.deepEqual(METHODS, ['code', 'link', 'qr', 'passkey', 'google', 'zoho', 'microsoft', 'alert']);
  assert.deepEqual(RESULTS, ['ok', 'wrong_code', 'not_on_team', 'expired', 'refused', 'alert_signout']);
  assert.throws(() => h.log.record({ userId: 'U1', method: 'fax', result: 'ok' }), TypeError);
  assert.throws(() => h.log.record({ userId: 'U1', method: 'code', result: 'maybe' }), TypeError);
  h.db.close();
});

test('H9-2 filters: one person, failed only, both; 100 a page with a next-page flag', () => {
  const h = harness();
  for (let i = 0; i < 130; i += 1) {
    h.log.record({ userId: i % 2 ? 'U1' : 'U2', method: 'code', result: i % 3 ? 'ok' : 'wrong_code', label: null });
    h.tick(1);
  }
  const first = h.log.list({ page: 0 });
  assert.equal(PAGE, 100);
  assert.equal(first.rows.length, 100);
  assert.equal(first.more, true);
  const second = h.log.list({ page: 1 });
  assert.equal(second.rows.length, 30);
  assert.equal(second.more, false);
  assert.ok(first.rows[99].ts > second.rows[0].ts, 'pages continue in order');
  assert.ok(h.log.list({ userId: 'U1' }).rows.every((r) => r.user_id === 'U1'));
  assert.equal(h.log.list({ userId: 'U1' }).rows.length, 65);
  const failed = h.log.list({ failedOnly: true });
  assert.ok(failed.rows.length > 0 && failed.rows.every((r) => r.result !== 'ok'));
  assert.ok(h.log.list({ userId: 'U2', failedOnly: true }).rows.every((r) => r.user_id === 'U2' && r.result !== 'ok'));
  for (const bad of [-1, 'x', 1e9, NaN]) assert.ok(Array.isArray(h.log.list({ page: bad }).rows), String(bad));
  h.db.close();
});

test('H9-3 rows older than 90 days go, at most once a day, from a record', () => {
  const h = harness();
  assert.equal(HISTORY_DAYS, 90);
  h.log.record({ userId: 'U1', method: 'code', result: 'ok' });
  h.tick(91 * DAY);
  h.log.record({ userId: 'U1', method: 'link', result: 'ok' });
  assert.deepEqual(h.log.list({}).rows.map((r) => r.method), ['link'], 'the old row went with the first record of the day');
  h.db.db.prepare("INSERT INTO signin_events (ts, user_id, method, result) VALUES (?, 'U1', 'qr', 'ok')").run(h.clock - 100 * DAY);
  h.tick(1000);
  h.log.record({ userId: 'U1', method: 'code', result: 'ok' });
  assert.equal(h.log.list({}).rows.length, 3, 'not again the same day');
  h.tick(DAY);
  h.log.record({ userId: 'U1', method: 'code', result: 'ok' });
  assert.equal(h.log.list({}).rows.some((r) => r.method === 'qr'), false, 'the next day it goes');
  h.db.close();
});

test('H9-4 lastOk: when and how a person last signed in', () => {
  const h = harness();
  assert.equal(h.log.lastOk('U1'), null);
  h.log.record({ userId: 'U1', method: 'passkey', result: 'ok' });
  h.tick(5);
  h.log.record({ userId: 'U1', method: 'code', result: 'wrong_code' });
  assert.deepEqual(h.log.lastOk('U1'), { ts: NOW, method: 'passkey' });
  h.db.close();
});
