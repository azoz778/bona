/**
 * The owner's sign-in history (2026-12-13 easy-staff-sign-in design §9): `signin_events` (db.mjs v13), one row per
 * sign-in try the server can tell apart: when, who (a person's id, or none when nobody could be named), how, the
 * result, and the device's plain label. Never a phone number, a code, an email, an address or a token.
 *
 * Kept 90 days: rows older than that are deleted at most once a day, by the first `record` of the day (no timers,
 * like the challenge sweep in auth.mjs).
 */
export const METHODS = ['code', 'link', 'qr', 'passkey', 'google', 'zoho', 'microsoft', 'alert'];
export const RESULTS = ['ok', 'wrong_code', 'not_on_team', 'expired', 'refused', 'alert_signout'];
export const HISTORY_DAYS = 90;
export const PAGE = 100;
const DAY_MS = 86_400_000;

/**
 * @param {object} o
 * @param {ReturnType<import('../db.mjs').openDb>} o.db
 */
export function createSigninLog({ db, now = () => Date.now() } = {}) {
  if (!db) throw new TypeError('createSigninLog needs the store');
  const stmts = new Map();
  const prep = (sql) => {
    let s = stmts.get(sql);
    if (!s) { s = db.db.prepare(sql); stmts.set(sql, s); }
    return s;
  };
  let lastPrune = -Infinity;

  /** Delete rows past the 90 days; at most once a day unless forced. */
  function prune({ force = false } = {}) {
    const t = now();
    if (!force && t - lastPrune < DAY_MS) return 0;
    lastPrune = t;
    return prep('DELETE FROM signin_events WHERE ts < ?').run(t - HISTORY_DAYS * DAY_MS).changes;
  }

  /** One try. A method or result outside the lists is a wiring bug: thrown, never stored. */
  function record({ userId = null, method, result, label = null } = {}) {
    if (!METHODS.includes(method)) throw new TypeError(`signin-log: unknown method ${String(method)}`);
    if (!RESULTS.includes(result)) throw new TypeError(`signin-log: unknown result ${String(result)}`);
    prune();
    prep('INSERT INTO signin_events (ts, user_id, method, result, device_label) VALUES (?,?,?,?,?)').run(
      now(), typeof userId === 'string' && userId ? userId : null, method, result,
      typeof label === 'string' && label ? label.slice(0, 60) : null,
    );
  }

  /**
   * One page of the history, newest first. `userId` narrows to one person; `failedOnly` leaves out the sign-ins that
   * worked. `more` says whether an older page exists.
   * @returns {{ rows: { ts: number, user_id: string|null, method: string, result: string, device_label: string|null }[], more: boolean }}
   */
  function list({ userId = null, failedOnly = false, page = 0 } = {}) {
    const n = Number(page);
    const p = Number.isInteger(n) && n >= 0 && n <= 10_000 ? n : 0;
    const where = [];
    const vals = [];
    if (typeof userId === 'string' && userId) { where.push('user_id = ?'); vals.push(userId); }
    if (failedOnly === true) where.push("result <> 'ok'");
    const rows = prep(`SELECT ts, user_id, method, result, device_label FROM signin_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?`).all(...vals, PAGE + 1, p * PAGE).map((r) => ({ ...r }));
    return { rows: rows.slice(0, PAGE), more: rows.length > PAGE };
  }

  /** When and how a person last signed in, or null. */
  function lastOk(userId) {
    const row = prep("SELECT ts, method FROM signin_events WHERE user_id = ? AND result = 'ok' ORDER BY ts DESC, id DESC LIMIT 1").get(String(userId ?? ''));
    return row ? { ts: row.ts, method: row.method } : null;
  }

  return { record, list, lastOk, prune };
}
