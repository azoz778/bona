/**
 * The AI spend stops (Bona controls, 2026-12-11 design §3): the owner's lower limit on the Team page, never above the
 * server's env ceiling; an empty, junk or unreadable setting is the ceiling.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { effectiveStops } from '../lib/spend-limits.mjs';

const team = (vals) => ({ getSetting: (k) => vals[k] ?? '' });
test('the effective stop is the owner\'s value, never above the server ceiling; empty or junk = the ceiling', () => {
  const cfg = { brainDayStopUsd: 20, brainMonthStopUsd: 300 };
  assert.deepEqual(effectiveStops({ cfg, team: team({}) }), { dayStop: 20, monthStop: 300, dayCeiling: 20, monthCeiling: 300, daySet: null, monthSet: null });
  assert.equal(effectiveStops({ cfg, team: team({ brain_day_stop_usd: '5' }) }).dayStop, 5);
  assert.equal(effectiveStops({ cfg, team: team({ brain_day_stop_usd: '0' }) }).dayStop, 0);
  assert.equal(effectiveStops({ cfg, team: team({ brain_month_stop_usd: '900' }) }).monthStop, 300, 'capped at the ceiling');
  assert.equal(effectiveStops({ cfg, team: team({ brain_day_stop_usd: 'x' }) }).dayStop, 20);
  assert.equal(effectiveStops({ cfg, team: { getSetting: () => { throw new Error('db'); } } }).dayStop, 20);
  assert.equal(effectiveStops({ cfg: {}, team: null }).dayStop, 20, 'BRAIN_DEFAULTS when cfg has none');
});

test('each limit is read on its own; junk in the row, a value at the ceiling, and fractional env ceilings', () => {
  const cfg = { brainDayStopUsd: 20, brainMonthStopUsd: 300 };
  const both = effectiveStops({ cfg, team: team({ brain_day_stop_usd: '3', brain_month_stop_usd: '40' }) });
  assert.deepEqual(both, { dayStop: 3, monthStop: 40, dayCeiling: 20, monthCeiling: 300, daySet: 3, monthSet: 40 });
  for (const junk of ['-1', '07', '1.5', '1e3', ' 5', '5\n', '1000000', 'null']) {
    const out = effectiveStops({ cfg, team: team({ brain_day_stop_usd: junk }) });
    assert.equal(out.dayStop, 20, JSON.stringify(junk));
    assert.equal(out.daySet, null, JSON.stringify(junk));
  }
  assert.equal(effectiveStops({ cfg, team: team({ brain_day_stop_usd: '20' }) }).dayStop, 20);
  // The env takes amounts like 2.5 (config.mjs positiveAmount): a whole-dollar limit above it is capped there.
  const frac = effectiveStops({ cfg: { brainDayStopUsd: 2.5, brainMonthStopUsd: 50 }, team: team({ brain_day_stop_usd: '3' }) });
  assert.equal(frac.dayStop, 2.5);
  assert.equal(frac.daySet, 3);
  // A team without getSetting, or one that answers null, is the ceiling.
  assert.equal(effectiveStops({ cfg, team: {} }).monthStop, 300);
  assert.equal(effectiveStops({ cfg, team: { getSetting: () => null } }).monthStop, 300);
});

test('a ceiling that is no number never lets the owner\'s lower limit be ignored', () => {
  // loadConfig always gives a positive finite ceiling; a hand-built cfg might not. Math.min(5, NaN) is NaN, a stop no
  // spend reaches, so the owner's value must still hold.
  const out = effectiveStops({ cfg: { brainDayStopUsd: Number.NaN, brainMonthStopUsd: Infinity }, team: team({ brain_day_stop_usd: '5', brain_month_stop_usd: '7' }) });
  assert.equal(out.dayStop, 5);
  assert.equal(out.monthStop, 7);
});
