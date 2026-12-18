// The PC side of the dashboard switches (Bona controls Phase 2). The mirror
// (scripts/switch-mirror.mjs) writes one file per key into ~/bona-data/switches/<key>;
// every PC job reads its own key here. Node, zero dependencies.
//
// Reading rule (shared with the Python jobs): file missing -> ON (today's behaviour);
// content, trimmed, '1' -> ON; anything else (0, garbage, a read error other than
// not-found) -> OFF. A job is also OFF while its own old local off-file exists; the mirror
// never writes those, so the dashboard cannot undo a local stop.
//
// The one exception: phone_dial (the Call button, 2026-12-18 design D5) is a new feature, so a
// missing file is OFF. The PC phone program (bona-line `bona_dial.switch_on`) reads that file
// itself with the same rule (at most 64 bytes, whitespace stripped, ON only for "1"); isOn here
// follows it so no Node job can ever read it the other way.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Switches are exactly '0' or '1'; the number key carries minutes (not read by a Node job). */
export const SWITCH_KEYS = Object.freeze([
  'phone_ai_enabled', 'phone_voice_eleven', 'phone_ai_minutes_day',
  'post_instagram', 'post_facebook', 'post_tiktok', 'post_linkedin',
  'cold_email_enabled', 'intake_enabled', 'call_alert', 'phone_dial',
]);
/** The keys whose missing file is OFF (new features that ship off), unlike the jobs that ran before the switches. */
export const MISSING_IS_OFF = Object.freeze(['phone_dial']);

const expandHome = (p) => path.resolve(String(p).replace(/^~(?=\/|$)/, os.homedir()));

/** BONA_SWITCHES_DIR (tests), else $BONA_DATA/switches, else ~/bona-data/switches. */
export function switchesDir(env = process.env) {
  if (env.BONA_SWITCHES_DIR) return expandHome(env.BONA_SWITCHES_DIR);
  return path.join(expandHome(env.BONA_DATA || path.join(os.homedir(), 'bona-data')), 'switches');
}

/** The raw state of one switch file: { state: 'missing'|'on'|'off'|'error' }. */
export function readSwitchFile(dir, key) {
  if (!SWITCH_KEYS.includes(key)) return { state: 'error' };
  let text;
  try { text = fs.readFileSync(path.join(dir, key), 'utf8'); }
  catch (e) { return { state: e?.code === 'ENOENT' ? 'missing' : 'error' }; }
  return { state: text.trim() === '1' ? 'on' : 'off' };
}

/** Is a local off-file present? Any content counts; an unreadable path other than not-found counts too. */
function localOffPresent(file) {
  try { fs.statSync(file); return true; }
  catch (e) { return e?.code !== 'ENOENT'; }
}

/** True when the job may run: its switch is on (or missing, except MISSING_IS_OFF) and none of its local off-files exists. */
export function isOn(key, { env = process.env, dir = null, localOff = [] } = {}) {
  if (localOff.some(localOffPresent)) return false;
  const { state } = readSwitchFile(dir ?? switchesDir(env), key);
  return state === 'on' || (state === 'missing' && !MISSING_IS_OFF.includes(key));
}
