/** The time helpers of the other tests (helpers/time.mjs) go red when they must: a slow reading, a wait of the wrong length. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertLinear, endsAt } from './helpers/time.mjs';

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms, 'done'); });

test('endsAt: a wait that ends at the limit passes and gives its answer; one that ends earlier, later or never is red', async (t) => {
  assert.equal(await endsAt(t, 30, () => wait(30)), 'done');
  await assert.rejects(endsAt(t, 30, () => wait(29), 'early'), /early: over after 29 ms, before the limit of 30 ms/);
  await assert.rejects(endsAt(t, 30, () => wait(31), 'late'), /late: still waiting at the limit of 30 ms/);
  await assert.rejects(endsAt(t, 30, () => new Promise(() => {}), 'never'), /never: still waiting at the limit of 30 ms/);
  await assert.rejects(endsAt(t, 30, async () => 'at once', 'no wait'), /no wait: over after 0 ms/);
});

test('endsAt: a timer set when an earlier one fires counts from that moment, Date goes with the timers, a refusal is passed on, and the real timers are back', async (t) => {
  const from = Date.now();
  const took = await endsAt(t, 75, async () => { const at = Date.now(); await wait(45); await wait(30); return Date.now() - at; });
  assert.equal(took, 75);
  await assert.rejects(endsAt(t, 5, async () => { await wait(5); throw new Error('refused'); }), /refused/);
  assert.equal(await wait(1), 'done');
  assert.ok(Date.now() >= from);
});

test('assertLinear: a linear reading passes, a quadratic one is red', () => {
  let steps = 0;
  const spin = (n) => { for (let i = 0; i < n; i += 1) steps = (steps + i) % 1_000_003; };
  assertLinear('linear', (n) => spin(n * 10_000), 2_000, 2_000);
  assert.throws(() => assertLinear('quadratic', (n) => spin(n * n * 400), 2_000, 60_000), /not linear/);
  assert.throws(() => assertLinear('slow', (n) => spin(n * 10_000), 2_000, 0), /slow: 2000 units took/);
});
