/**
 * The AI spend stops (Bona controls, 2026-12-11 design §3). The server's env values (BONA_BRAIN_DAY_STOP_USD and
 * BONA_BRAIN_MONTH_STOP_USD, defaults 20 and 300) are the ceiling; the owner may set a lower stop on the Team page
 * (settings brain_day_stop_usd / brain_month_stop_usd, whole USD, '' = the ceiling). Read at every check, so a saved
 * limit applies from the next AI answer. An unreadable value falls back to the ceiling: the env cap is the safety net.
 *
 * The ceiling keeps its meaning exactly: config.mjs (positiveAmount) reads an unset, empty, 0, negative or malformed env
 * value as the default (20 / 300), so there is no "no ceiling" and no "0 = stop" in the env; only the owner's 0 here
 * stops the AI (every check then reads the stop as reached).
 */
import { BRAIN_DEFAULTS } from './config.mjs';

/** A whole number of USD written the one way (team.mjs SETTINGS_ALLOWED, without its '' = the ceiling). */
const WHOLE = /^(?:0|[1-9]\d{0,5})$/;

function pick(team, key, ceiling) {
  let raw = '';
  try { raw = String(team?.getSetting?.(key) ?? ''); } catch { raw = ''; }
  if (!WHOLE.test(raw)) return { stop: ceiling, set: null };
  const n = Number(raw);
  // Never above the ceiling. A ceiling that is no finite number (never from loadConfig) cannot make min() NaN, a stop
  // no spend reaches: the owner's lower value then holds.
  return { stop: Number.isFinite(ceiling) && ceiling < n ? ceiling : n, set: n };
}

export function effectiveStops({ cfg = {}, team = null } = {}) {
  const dayCeiling = cfg?.brainDayStopUsd ?? BRAIN_DEFAULTS.dayStopUsd;
  const monthCeiling = cfg?.brainMonthStopUsd ?? BRAIN_DEFAULTS.monthStopUsd;
  const day = pick(team, 'brain_day_stop_usd', dayCeiling);
  const month = pick(team, 'brain_month_stop_usd', monthCeiling);
  return { dayStop: day.stop, monthStop: month.stop, dayCeiling, monthCeiling, daySet: day.set, monthSet: month.set };
}
