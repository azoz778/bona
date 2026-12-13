/**
 * Known devices and the new-device WhatsApp alert (2026-12-13 easy-staff-sign-in design §7).
 *
 * - A device is a browser: the `bona_dev` cookie, 32 random bytes (base64url), HttpOnly, Secure, SameSite=Lax,
 *   Path=/, 400 days, set when the login page is opened without one (or at a sign-in that finds none). Only its sha256
 *   is stored. It proves nothing on its own: it only says "this browser has been here before".
 * - `known_devices` (db.mjs v13): the devices each person has signed in on, with a plain label ("Chrome on Windows").
 * - At each sign-in (`noteSignIn`, called by the routes after the session is made): a device the person has used
 *   before is touched. A new one is remembered, and when the person already had another device (not their very first
 *   sign-in) an alert link is made: 32 random bytes (only the sha256 kept), seven days, one use. The routes send it to
 *   the person's own WhatsApp from Bona's number AFTER the sign-in has committed; a send that fails never fails or
 *   blocks the sign-in.
 * - The link (`/dashboard/login/alert/<token>`): a GET only shows a button. Its POST signs that one session out
 *   (`alertSignOut`) and then offers "Sign out all my devices" (`alertSignOutAll`, the same token, ten more minutes,
 *   once). Neither needs a session: the link in the person's own WhatsApp is the proof, as the code is.
 *
 * No token, cookie value or phone number is ever logged; a label is never personal (it names a browser and a system).
 */
import crypto from 'node:crypto';
import { parseCookies } from './auth.mjs';
import { TZ_OFFSET_MS } from './stats.mjs';

export const DEVICE_COOKIE = 'bona_dev';
/** 400 days: the longest a browser keeps a cookie. */
export const DEVICE_COOKIE_DAYS = 400;
export const ALERT_TTL_MS = 7 * 86_400_000;
/** After the one session is signed out, "Sign out all my devices" stays open this long. */
export const ALERT_ALL_MS = 10 * 60_000;

const sha256 = (v) => crypto.createHash('sha256').update(String(v), 'utf8').digest('hex');
const isToken = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);
const isHash = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

/* -------------------- the label -------------------- */

const BROWSERS = [
  [/Edg(?:e|A|iOS)?\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Version\/[\d.]+.*Safari\//, 'Safari'],
];
const SYSTEMS = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/CrOS/, 'ChromeOS'],
  [/Windows/, 'Windows'],
  [/Macintosh|Mac OS X/, 'Mac'],
  [/Linux|X11/, 'Linux'],
];

/**
 * "Chrome on Windows", "Safari on iPhone": the browser and the system a user agent names, in plain words. An unknown
 * one is "Browser on a device". Only these fixed words ever come out, so a label can be shown and sent as it is.
 */
export function deviceLabel(ua) {
  const s = typeof ua === 'string' ? ua : '';
  const browser = BROWSERS.find(([re]) => re.test(s))?.[1];
  const system = SYSTEMS.find(([re]) => re.test(s))?.[1];
  if (!browser && !system) return 'Browser on a device';
  return `${browser ?? 'Browser'} on ${system ?? 'a device'}`;
}

/* -------------------- the cookie -------------------- */

export const newDeviceValue = () => crypto.randomBytes(32).toString('base64url');
export const deviceHash = (raw) => sha256(raw);
export const deviceCookieValue = (raw) => `${DEVICE_COOKIE}=${raw}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${DEVICE_COOKIE_DAYS * 86_400}`;
/** This browser's device cookie, or null when it has none of the right shape. */
export function readDevice(req) {
  const v = parseCookies(req?.headers?.cookie)[DEVICE_COOKIE];
  return isToken(v) ? v : null;
}

/* -------------------- the message -------------------- */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "13 Dec 21:40" on the Riyadh clock (UTC+3, no daylight saving). */
export function riyadhShort(ms) {
  const d = new Date(Number(ms) + TZ_OFFSET_MS);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${hh}:${mm}`;
}

/** The WhatsApp the person gets for a sign-in on a new device: the only place the alert link's token is written. */
export const alertMessage = ({ label, at, link }) =>
  `New sign-in to Bona dashboard: ${label}, ${riyadhShort(at)} Riyadh. Not you? Tap to sign it out: ${link}`;

/**
 * True for the text of an `alertMessage`: the inbox never stores one (lib/inbox/ingest.mjs), as with a code message,
 * since it carries a live link.
 */
export const isAlertMessage = (text) => typeof text === 'string'
  && /^New sign-in to Bona dashboard: [A-Za-z ]{1,60}, \d{1,2} [A-Z][a-z]{2} \d{2}:\d{2} Riyadh\. Not you\? Tap to sign it out: https?:\/\/\S+\/dashboard\/login\/alert\/[A-Za-z0-9_-]{43}$/
    .test(text.trim());

/* -------------------- the store -------------------- */

/**
 * @param {object} o
 * @param {ReturnType<import('../db.mjs').openDb>} o.db
 */
export function createDevices({ db, now = () => Date.now() } = {}) {
  if (!db) throw new TypeError('createDevices needs the store');
  const stmts = new Map();
  const prep = (sql) => {
    let s = stmts.get(sql);
    if (!s) { s = db.db.prepare(sql); stmts.set(sql, s); }
    return s;
  };

  /**
   * A sign-in on `deviceHash` by `userId` (the session `sessionHash` just made). Returns `{ alert: { token } }` when
   * the device is new and the person had another one before, else `{ alert: null }`. "Another one" is a remembered
   * device, or a live session somewhere else: v13 starts with no device for anyone, so the first sign-in after the
   * upgrade still alerts when the person is signed in on another browser (a session from before, or one that sent no
   * device cookie).
   */
  function noteSignIn({ userId, deviceHash: dh, label = null, sessionHash = null } = {}) {
    if (typeof userId !== 'string' || !userId || !isHash(dh)) return { alert: null };
    const t = now();
    const shown = typeof label === 'string' && label ? label.slice(0, 60) : null;
    return db.transaction(() => {
      const known = prep('SELECT 1 FROM known_devices WHERE user_id = ? AND device_hash = ?').get(userId, dh);
      if (known) {
        prep('UPDATE known_devices SET last_seen = ?, label = COALESCE(?, label) WHERE user_id = ? AND device_hash = ?').run(t, shown, userId, dh);
        return { alert: null };
      }
      const before = prep('SELECT COUNT(*) AS n FROM known_devices WHERE user_id = ?').get(userId).n;
      prep('INSERT INTO known_devices (user_id, device_hash, label, first_seen, last_seen) VALUES (?,?,?,?,?)').run(userId, dh, shown, t, t);
      if (before === 0) {
        const elsewhere = prep(`SELECT 1 FROM auth_sessions WHERE user_id = ? AND token_hash IS NOT ? AND expires >= ?
          AND (device_hash IS NULL OR device_hash <> ?) LIMIT 1`).get(userId, isHash(sessionHash) ? sessionHash : null, t, dh);
        if (!elsewhere) return { alert: null };
      }
      const token = crypto.randomBytes(32).toString('base64url');
      prep('INSERT INTO signin_alerts (token_hash, user_id, session_hash, label, created, expires, used, all_until, device_hash) VALUES (?,?,?,?,?,?,0,NULL,?)')
        .run(sha256(token), userId, isHash(sessionHash) ? sessionHash : null, shown, t, t + ALERT_TTL_MS, dh);
      return { alert: { token } };
    });
  }

  const rowOf = (token) => (isToken(token) ? prep('SELECT * FROM signin_alerts WHERE token_hash = ?').get(sha256(token)) : null);

  /**
   * What the link's page shows. 'live': not used, not expired (the button signs that session out); 'all': used within
   * the last ten minutes (the button signs every device out); 'gone': anything else. Reads only.
   * @returns {{ state: 'live'|'all'|'gone', label?: string|null, at?: number }}
   */
  function alertState(token) {
    const row = rowOf(token);
    const t = now();
    if (!row) return { state: 'gone' };
    if (!row.used && row.expires >= t) return { state: 'live', label: row.label, at: row.created };
    if (row.used && Number(row.all_until) > t) return { state: 'all', label: row.label, at: row.created };
    return { state: 'gone' };
  }

  /**
   * Sign out the session the alert was about, and every other session of that person on the same device (a second
   * sign-in there would otherwise stay in), and forget that device, so a sign-in from it alerts again; once. Opens
   * "all my devices" for ten minutes.
   */
  function alertSignOut(token) {
    const t = now();
    return db.transaction(() => {
      const row = rowOf(token);
      if (!row || row.used || row.expires < t) return { ok: false };
      prep('UPDATE signin_alerts SET used = 1, all_until = ? WHERE token_hash = ?').run(t + ALERT_ALL_MS, row.token_hash);
      const dh = isHash(row.device_hash) ? row.device_hash : null;
      // `ended`: the session hashes signed out, so the caller can end their phone alerts too.
      const ended = prep(`SELECT token_hash FROM auth_sessions WHERE user_id = ? AND (token_hash = ? OR (? IS NOT NULL AND device_hash = ?))
        ORDER BY token_hash`).all(row.user_id, row.session_hash, dh, dh).map((r) => r.token_hash);
      const drop = prep('DELETE FROM auth_sessions WHERE token_hash = ? AND user_id = ?');
      for (const h of ended) drop.run(h, row.user_id);
      if (dh) prep('DELETE FROM known_devices WHERE user_id = ? AND device_hash = ?').run(row.user_id, dh);
      return { ok: true, userId: row.user_id, label: row.label, signedOut: ended.length, ended };
    });
  }

  /** Every session of that person, within ten minutes of `alertSignOut`; once. */
  function alertSignOutAll(token) {
    const t = now();
    return db.transaction(() => {
      const row = rowOf(token);
      if (!row || !row.used || !(Number(row.all_until) > t)) return { ok: false };
      prep('UPDATE signin_alerts SET all_until = 0 WHERE token_hash = ?').run(row.token_hash);
      const ended = prep('SELECT token_hash FROM auth_sessions WHERE user_id = ? ORDER BY token_hash').all(row.user_id).map((r) => r.token_hash);
      prep('DELETE FROM auth_sessions WHERE user_id = ?').run(row.user_id);
      return { ok: true, userId: row.user_id, label: row.label, signedOut: ended.length, ended };
    });
  }

  /** Alert rows past both their seven days and their ten minutes. */
  const prune = (t = now()) => prep('DELETE FROM signin_alerts WHERE expires < ? AND (all_until IS NULL OR all_until < ?)').run(t, t).changes;

  return { noteSignIn, alertState, alertSignOut, alertSignOutAll, prune };
}
