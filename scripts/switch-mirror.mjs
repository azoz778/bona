#!/usr/bin/env node
// The PC mirror of the dashboard switches (Bona controls Phase 2, part S2).
// Every 60 s (bona-switch-mirror.timer): GET /v1/switches from bona-api, write one file per key
// into ~/bona-data/switches/<key> (value + newline, temp file + rename), then report back with
// POST /v1/switches/applied what was written and which keys also have a local off-file.
// On ANY error the files stay as they are and nothing is half-written. Jobs read the files with
// scripts/lib/pc-switch.mjs. Logs carry counts only: no token, no URL, no switch value.
//
// Env (the unit's EnvironmentFile, mode 600, under ~/.secrets; never in git):
//   BONA_API_BASE              https://<the bona-api host> (plain http only for 127.0.0.1 / localhost)
//   BONA_SWITCHES_TOKEN        at least 32 characters
//   BONA_SWITCHES_KUMA_PUSH_URL  optional Uptime Kuma push URL (https), pushed after each good run
//   BONA_SWITCHES_DIR          optional (tests); default ~/bona-data/switches
//   BONA_LOCAL_OFF_PHONE_AI    optional; default ~/bona-line/OFF
//   BONA_LOCAL_OFF_COLD_EMAIL  optional; Sellbird's data/auto-off (no default: its folder is not in git)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SWITCH_KEYS, switchesDir } from './lib/pc-switch.mjs';

const NUMBER_KEY = 'phone_ai_minutes_day';
const validValue = (key, v) => (key === NUMBER_KEY
  ? typeof v === 'string' && (v === '' || (/^[1-9]\d{0,3}$/.test(v) && Number(v) <= 1440))
  : v === '0' || v === '1');
const validRevision = (r) => typeof r === 'string' && /^[0-9A-Za-z._-]{1,64}$/.test(r);
/**
 * Keys an answer may lack, and the value written for them then. Only phone_dial (the Call button, 2026-12-18): this
 * checkout (~/bona-publish) follows main and may update before the API's deploy, and an API without the key must not
 * freeze every PC switch. Missing = '0' (the feature ships off). Every other key missing still refuses the whole answer.
 */
const OPTIONAL = Object.freeze({ phone_dial: '0' });

/** Keys that have an existing local off-file, and where it is. Only keys that have one appear. */
export function localOffFiles(env = process.env) {
  const home = os.homedir();
  const map = { phone_ai_enabled: env.BONA_LOCAL_OFF_PHONE_AI || path.join(home, 'bona-line', 'OFF') };
  if (env.BONA_LOCAL_OFF_COLD_EMAIL) map.cold_email_enabled = env.BONA_LOCAL_OFF_COLD_EMAIL;
  return map;
}
function localOffKeys(env) {
  return Object.entries(localOffFiles(env)).filter(([, file]) => {
    try { fs.statSync(file); return true; } catch (e) { return e?.code !== 'ENOENT'; }
  }).map(([key]) => key);
}

function apiBase(env) {
  let u;
  try { u = new URL(String(env.BONA_API_BASE || '')); } catch { return null; }
  const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.username || u.password || (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback))) return null;
  return u.origin;
}

/** Write all changed files: every temp first, then the renames; a failed temp removes the temps and renames nothing. */
function writeAll(dir, values) {
  fs.mkdirSync(dir, { recursive: true });
  const temps = [];
  try {
    for (const key of SWITCH_KEYS) {
      const text = `${values[key]}\n`;
      let current = null;
      try { current = fs.readFileSync(path.join(dir, key), 'utf8'); } catch { /* missing or unreadable: write it */ }
      if (current === text) continue;
      const tmp = path.join(dir, `.${key}.tmp-${process.pid}`);
      fs.writeFileSync(tmp, text, { mode: 0o644 });
      temps.push([tmp, path.join(dir, key)]);
    }
  } catch (e) {
    for (const [tmp] of temps) { try { fs.unlinkSync(tmp); } catch { /* gone */ } }
    throw e;
  }
  for (const [tmp, file] of temps) fs.renameSync(tmp, file);
  return temps.length;
}

/** The push URL with status=up, or null when it is not a plain https URL. */
function kumaUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    u.search = new URLSearchParams({ status: 'up', msg: 'ok' }).toString();
    return u.href;
  } catch { return null; }
}

/** The wait before the second try of a GET whose fetch threw. */
export const GET_RETRY_MS = 5_000;

/**
 * GET /v1/switches. When the fetch itself throws (network error, refused or reset connection, the 10 s time-out), ONE
 * more try after GET_RETRY_MS; an answer (any http status, any body) is returned as it is and never tried again.
 * ATO-231 follow-up, 22 Dec 2026: 12 runs in 14 h failed with "GET failed (network)" within 1 s of the start, and the
 * run 60 s later was good each time. Worst case with the retry: 10 + 5 + 10 s for the GETs, inside the unit's 45 s
 * together with the report (10 s) and the Kuma push (10 s) only when not all of them time out.
 */
async function getSwitches(fetchImpl, url, headers, sleep, log) {
  const once = () => fetchImpl(url, { headers, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  try {
    return await once();
  } catch {
    log(`switch-mirror: GET failed (network); one more try in ${GET_RETRY_MS / 1000} s`);
    await sleep(GET_RETRY_MS);
    return once();
  }
}

/**
 * One mirror run. Returns { ok, changed? }. Never throws.
 * `kuma(url)`, `fetchImpl` and `sleep(ms)` are replaceable for tests.
 */
export async function runMirror({ env = process.env, fetchImpl = fetch, kuma = null, log = console.log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const base = apiBase(env);
  const token = String(env.BONA_SWITCHES_TOKEN || '');
  if (!base) { log('switch-mirror: BONA_API_BASE missing or not https; nothing done'); return { ok: false }; }
  if (token.length < 32) { log('switch-mirror: token missing or too short; nothing done'); return { ok: false }; }
  const headers = { authorization: `Bearer ${token}` };
  let revision, switches, served;
  try {
    const res = await getSwitches(fetchImpl, `${base}/v1/switches`, headers, sleep, log);
    if (!res.ok) { log(`switch-mirror: GET failed (http ${res.status}); files kept`); return { ok: false }; }
    const json = await res.json();
    if (json?.ok !== true || !validRevision(json.revision) || !json.switches || typeof json.switches !== 'object') throw new Error('shape');
    served = SWITCH_KEYS.filter((k) => !(Object.hasOwn(OPTIONAL, k) && !Object.hasOwn(json.switches, k)));
    for (const key of served) if (!validValue(key, json.switches[key])) throw new Error('value');
    revision = json.revision;
    switches = Object.fromEntries(SWITCH_KEYS.map((k) => [k, served.includes(k) ? json.switches[k] : OPTIONAL[k]]));
  } catch (e) {
    log(`switch-mirror: GET ${e?.message === 'shape' || e?.message === 'value' ? 'answer not valid' : 'failed (network)'}; files kept`);
    return { ok: false };
  }
  let changed;
  try { changed = writeAll(switchesDir(env), switches); }
  catch { log('switch-mirror: write failed; files kept'); return { ok: false }; }
  const localOff = localOffKeys(env);
  try {
    const res = await fetchImpl(`${base}/v1/switches/applied`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, redirect: 'error',
      // `applied` names only the keys the answer carried: an API that does not know a key refuses a report naming it.
      body: JSON.stringify({ revision, applied: Object.fromEntries(served.map((k) => [k, switches[k]])), local_off: localOff }), signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) { log(`switch-mirror: report refused (http ${res.status}); files kept`); return { ok: false, changed }; }
  } catch { log('switch-mirror: report failed (network); files kept'); return { ok: false, changed }; }
  log(`switch-mirror: ok, ${changed} changed, ${localOff.length} local off`);
  if (env.BONA_SWITCHES_KUMA_PUSH_URL) {
    const url = kumaUrl(env.BONA_SWITCHES_KUMA_PUSH_URL);
    try {
      if (!url) throw new Error('bad url');
      await (kuma ?? (async (u) => { const res = await fetchImpl(u, { redirect: 'error', signal: AbortSignal.timeout(10_000) }); if (!res.ok) throw new Error('push'); }))(url);
    } catch { log('switch-mirror: Kuma push failed'); }
  }
  return { ok: true, changed };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = await runMirror();
  process.exitCode = r.ok ? 0 : 1;
}
