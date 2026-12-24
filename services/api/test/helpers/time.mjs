/**
 * Time in tests, without the clock: a full CI machine stretches 0.8 s of work to 10.8 s (bona PR 261), so a test that
 * measures the clock goes red by chance. Work that must be fast is measured in CPU time, one size against a quarter of it
 * (assertLinear); a wait that must end at a limit is counted by the test itself, on mock timers (endsAt).
 */
import assert from 'node:assert/strict';

/** CPU time of this test process in ms (node --test runs each file in its own process). */
export const cpuMs = (run) => {
  const c0 = process.cpuUsage();
  run();
  const c = process.cpuUsage(c0);
  return (c.user + c.system) / 1000;
};

/**
 * `run(n)` works on a crafted text of n units: linear means 4 times the text costs about 4 times the CPU, a quadratic reading
 * costs 16 times. Smallest text first, so a slow pattern is red after seconds, before the full text takes minutes. 300 ms is
 * the room for a garbage collection or for compiling the patterns; `limit` is the loose bound on the full text.
 */
export function assertLinear(label, run, full, limit) {
  let before = cpuMs(() => run(Math.ceil(full / 64)));
  for (const n of [Math.ceil(full / 16), Math.ceil(full / 4), full]) {
    const ms = cpuMs(() => run(n));
    assert.ok(ms < 10 * before + 300, `${label}: ${n} units took ${Math.round(ms)} ms CPU, a quarter of it ${Math.round(before)} ms: not linear`);
    before = ms;
  }
  assert.ok(before < limit, `${label}: ${full} units took ${Math.round(before)} ms CPU`);
}

/** Every promise that can go on has gone on. */
const turn = () => new Promise((resolve) => { setImmediate(resolve); });

/**
 * `start()` begins a wait that a timer ends: it still waits 1 ms before `ms` and is over at `ms`, whatever the machine does.
 * The mocked time goes 1 ms at a time, so a timer that is set when an earlier one fires counts from that moment. Only what
 * runs inside `start()` may need a timer; a wait that never ends is red, not a test that hangs. `Date` stands still between
 * the steps, for code that reads its deadline from it. Blocking work inside the wait is not seen (assertLinear is for that).
 * After a real `fetch`, the socket that goes idle while the mock is on loses its idle timeout and stays open until the server
 * closes it; later fetches are not affected.
 * @returns what `start()` resolves to
 */
export async function endsAt(t, ms, start, label = 'the wait') {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  try {
    let over = false;
    const wait = Promise.resolve(start()).finally(() => { over = true; });
    wait.catch(() => {}); // told by the await below
    await turn();
    for (let at = 1; at <= ms; at += 1) {
      assert.equal(over, false, `${label}: over after ${at - 1} ms, before the limit of ${ms} ms`);
      t.mock.timers.tick(1);
      await turn();
    }
    assert.equal(over, true, `${label}: still waiting at the limit of ${ms} ms`);
    return await wait;
  } finally {
    t.mock.timers.reset();
  }
}
