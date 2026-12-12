import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMinutes } from '../lib/webcall-minutes.mjs';
import { riyadhDay } from '../lib/budget.mjs';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-webcall-min-'));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const fileFor = () => path.join(ROOT, `m${++n}`, 'webcall-minutes.json');

// 2026-12-12 12:00 Jeddah (09:00 UTC).
const NOON = Date.parse('2026-12-12T09:00:00Z');
const clock = (t = NOON) => { const c = { t, now: () => c.t }; return c; };
const PER_DAY = 120 * 60;
const CALL = 300;

test('120 minutes a day, 5-minute calls: 24 reservations fit, the 25th does not', () => {
  const m = createMinutes({ file: fileFor(), perDaySeconds: PER_DAY, now: clock().now });
  for (let i = 1; i <= 24; i++) {
    assert.equal(m.canStart(CALL), true, `call ${i}`);
    assert.equal(m.reserve(`rtc_${i}`, CALL), true, `call ${i}`);
  }
  assert.equal(m.canStart(CALL), false);
  assert.equal(m.reserve('rtc_25', CALL), false);
  assert.deepEqual(m.today(), { day: '2026-12-12', usedS: 0, reservedS: 7200, limitS: 7200 });
});

test('reserve is idempotent per call id: the same id twice holds one reservation', () => {
  const m = createMinutes({ file: fileFor(), perDaySeconds: PER_DAY, now: clock().now });
  assert.equal(m.reserve('rtc_a', CALL), true);
  assert.equal(m.reserve('rtc_a', CALL), true);
  assert.equal(m.today().reservedS, 300);
});

test('settle turns a reservation into the real seconds and frees the rest (clamped 0..reserved)', () => {
  const m = createMinutes({ file: fileFor(), perDaySeconds: PER_DAY, now: clock().now });
  for (let i = 1; i <= 24; i++) m.reserve(`rtc_${i}`, CALL);
  m.settle('rtc_1', 61);
  // 61 used + 23 x 300 reserved = 6961: 239 s left, not a full call yet.
  assert.equal(m.canStart(CALL), false);
  m.settle('rtc_2', 61);
  // 122 used + 22 x 300 reserved = 6722: 478 s left, one more full call fits, not two.
  assert.equal(m.canStart(CALL), true);
  assert.equal(m.reserve('rtc_25', CALL), true);
  assert.equal(m.canStart(CALL), false);
  m.settle('rtc_3', 9_999);
  m.settle('rtc_4', -5);
  assert.deepEqual(m.today(), { day: '2026-12-12', usedS: 122 + 300 + 0, reservedS: 21 * 300, limitS: 7200 });
  m.settle('rtc_3', 10);
  assert.equal(m.today().usedS, 422, 'a call settles once; a second settle of the same id is a no-op');
});

test('release drops a reservation without using any seconds (a start that failed)', () => {
  const file = fileFor();
  const m = createMinutes({ file, perDaySeconds: PER_DAY, now: clock().now });
  m.reserve('pending', CALL);
  m.release('pending');
  assert.deepEqual(m.today(), { day: '2026-12-12', usedS: 0, reservedS: 0, limitS: 7200 });
  m.release('nobody');
});

test('the used seconds are persisted: a new ledger on the same file sees them (reservations are memory only)', () => {
  const file = fileFor();
  const c = clock();
  const a = createMinutes({ file, perDaySeconds: PER_DAY, now: c.now });
  a.reserve('rtc_1', CALL);
  a.reserve('rtc_2', CALL);
  a.settle('rtc_1', 95);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { day: '2026-12-12', usedS: 95 });
  assert.equal(fs.readdirSync(path.dirname(file)).filter((f) => f !== 'webcall-minutes.json').length, 0, 'no temp file left behind');
  const b = createMinutes({ file, perDaySeconds: PER_DAY, now: c.now });
  assert.deepEqual(b.today(), { day: '2026-12-12', usedS: 95, reservedS: 0, limitS: 7200 });
});

test('the day rolls at 21:00 UTC (00:00 Jeddah): used goes to 0 and the old day\'s reservations settle into nothing', () => {
  const file = fileFor();
  const c = clock(Date.parse('2026-12-12T20:58:00Z'));
  const m = createMinutes({ file, perDaySeconds: PER_DAY, now: c.now });
  m.reserve('rtc_old', CALL);
  m.reserve('rtc_done', CALL);
  m.settle('rtc_done', 120);
  assert.equal(m.today().usedS, 120);
  c.t = Date.parse('2026-12-12T21:00:00Z');
  assert.equal(riyadhDay(c.t), '2026-12-13');
  assert.deepEqual(m.today(), { day: '2026-12-13', usedS: 0, reservedS: 0, limitS: 7200 });
  m.settle('rtc_old', 200);
  assert.equal(m.today().usedS, 0, 'a call over midnight settles into nothing');
  // A file of another day starts at 0.
  const d = createMinutes({ file, perDaySeconds: PER_DAY, now: c.now });
  assert.equal(d.today().usedS, 0);
});

test('a settle of an unknown id is a no-op; a corrupt or missing file starts at 0', () => {
  const file = fileFor();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{not json');
  const m = createMinutes({ file, perDaySeconds: PER_DAY, now: clock().now });
  assert.equal(m.today().usedS, 0);
  m.settle('rtc_unknown', 100);
  assert.equal(m.today().usedS, 0);
  fs.writeFileSync(file, JSON.stringify({ day: '2026-12-12', usedS: 'lots' }));
  assert.equal(createMinutes({ file, perDaySeconds: PER_DAY, now: clock().now }).today().usedS, 0, 'a used value that is not a number is 0');
  const missing = createMinutes({ file: path.join(ROOT, 'never', 'x.json'), perDaySeconds: PER_DAY, now: clock().now });
  assert.equal(missing.today().usedS, 0);
});

test('a write that fails is logged, never thrown; the ledger in memory stays right', () => {
  const blocker = path.join(ROOT, `blocker${++n}`);
  fs.writeFileSync(blocker, 'a file where a directory should be');
  const logs = [];
  const m = createMinutes({ file: path.join(blocker, 'sub', 'm.json'), perDaySeconds: PER_DAY, now: clock().now, log: (e) => logs.push(e) });
  m.reserve('rtc_1', CALL);
  assert.doesNotThrow(() => m.settle('rtc_1', 50));
  assert.equal(m.today().usedS, 50);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].evt, 'webcall.minutes_write_failed');
});

test('no file (null): the ledger works in memory only and writes nothing', () => {
  const m = createMinutes({ file: null, perDaySeconds: PER_DAY, now: clock().now, log: () => assert.fail('nothing to write') });
  m.reserve('rtc_1', CALL);
  m.settle('rtc_1', 30);
  assert.deepEqual(m.today(), { day: '2026-12-12', usedS: 30, reservedS: 0, limitS: 7200 });
});
