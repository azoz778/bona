/**
 * The website voice call's minutes for one day (owner 12 Dec 2026: 120 minutes a day, 5 minutes a call).
 *
 * A call reserves its full length when it starts and settles to the real seconds when it ends, so a call starts only
 * while a whole call still fits in the day: used + reserved + callSeconds <= perDaySeconds. The day is the Jeddah day
 * (lib/budget.mjs riyadhDay). The used seconds are kept in `file` as `{ day, usedS }` (written after every settle, tmp
 * file + rename) so a restart does not hand the day back; reservations are memory only, because a restart ends every
 * live call. A file of another day, or one that cannot be read, starts the day at 0. No file (null): memory only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { riyadhDay } from './budget.mjs';

const wholeSeconds = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

/**
 * @param {{ file: string|null, perDaySeconds: number, now?: () => number, log?: (e: object) => void }} opts
 * @returns {{ canStart(callSeconds: number): boolean, reserve(callId: string, callSeconds: number): boolean,
 *   settle(callId: string, realSeconds: number): void, release(callId: string): void,
 *   today(): { day: string, usedS: number, reservedS: number, limitS: number } }}
 */
export function createMinutes({ file, perDaySeconds, now = () => Date.now(), log = () => {} }) {
  let day = riyadhDay(now());
  let usedS = 0;
  /** callId -> reserved seconds (today's calls only). */
  const reserved = new Map();

  try {
    const saved = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    if (saved?.day === day) usedS = wholeSeconds(saved.usedS);
  } catch { /* missing or unreadable: the day starts at 0 */ }

  function roll() {
    const today = riyadhDay(now());
    if (today === day) return;
    day = today;
    usedS = 0;
    reserved.clear();
  }

  function persist() {
    if (!file) return;
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, `${JSON.stringify({ day, usedS })}\n`, 'utf8');
      fs.renameSync(tmp, file);
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
      log({ level: 'warn', evt: 'webcall.minutes_write_failed', error: err?.code ?? String(err?.message ?? err) });
    }
  }

  const reservedS = () => [...reserved.values()].reduce((a, b) => a + b, 0);
  const canStart = (callSeconds) => { roll(); return usedS + reservedS() + wholeSeconds(callSeconds) <= perDaySeconds; };

  return {
    canStart,
    reserve(callId, callSeconds) {
      roll();
      if (reserved.has(callId)) return true;
      if (!canStart(callSeconds)) return false;
      reserved.set(callId, wholeSeconds(callSeconds));
      return true;
    },
    settle(callId, realSeconds) {
      roll();
      if (!reserved.has(callId)) return;
      const held = reserved.get(callId);
      reserved.delete(callId);
      usedS += Math.min(wholeSeconds(realSeconds), held);
      persist();
    },
    release(callId) {
      roll();
      reserved.delete(callId);
    },
    today() {
      roll();
      return { day, usedS, reservedS: reservedS(), limitS: perDaySeconds };
    },
  };
}
