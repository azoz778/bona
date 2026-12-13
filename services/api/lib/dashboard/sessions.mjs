/**
 * A person's own sessions (2026-12-13 easy-staff-sign-in design §8): My devices lists them and signs them out one by
 * one or all but this one; the owner's People tab counts them and signs a person out everywhere.
 *
 * A session is named by its public `sid` (db.mjs v13), never by its token's hash, which never leaves the server.
 * Every write is scoped to the person: a sid that is not theirs is nothing. What was ended is returned as token
 * hashes, so the caller can end those devices' phone alerts too (lib/alerts.mjs `forgetSession`).
 */
import { deviceLabel } from './devices.mjs';

const isSid = (v) => typeof v === 'string' && /^[0-9a-f]{24}$/.test(v);
const isHash = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

/**
 * @param {object} o
 * @param {ReturnType<import('../db.mjs').openDb>} o.db
 */
export function createSessions({ db, now = () => Date.now() } = {}) {
  if (!db) throw new TypeError('createSessions needs the store');
  const stmts = new Map();
  const prep = (sql) => {
    let s = stmts.get(sql);
    if (!s) { s = db.db.prepare(sql); stmts.set(sql, s); }
    return s;
  };

  /**
   * A person's live sessions, newest first: `{ sid, method, label, created, last_used, current }`. A session from
   * before v13 has no label of its own: it is read from the browser that opened it.
   */
  function listFor(userId, currentHash = null) {
    return prep(`SELECT token_hash, sid, method, device_label, ua, created, last_used FROM auth_sessions
      WHERE user_id = ? AND expires >= ? ORDER BY created DESC, rowid DESC`).all(String(userId ?? ''), now())
      .map((r) => ({
        sid: r.sid, method: r.method ?? null, label: r.device_label || deviceLabel(r.ua),
        created: r.created, last_used: r.last_used ?? null, current: isHash(currentHash) && r.token_hash === currentHash,
      }));
  }

  const countFor = (userId) => prep('SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ? AND expires >= ?').get(String(userId ?? ''), now()).n;

  /** End one of `userId`'s own sessions by its sid. The token hash it ended, or null. */
  function signOut({ userId, sid } = {}) {
    if (typeof userId !== 'string' || !userId || !isSid(sid)) return null;
    return db.transaction(() => {
      const row = prep('SELECT token_hash FROM auth_sessions WHERE sid = ? AND user_id = ?').get(sid, userId);
      if (!row) return null;
      prep('DELETE FROM auth_sessions WHERE token_hash = ?').run(row.token_hash);
      return row.token_hash;
    });
  }

  /** End every session of `userId` but `currentHash`. Without a current one, nothing is ended. */
  function signOutOthers(userId, currentHash) {
    if (typeof userId !== 'string' || !userId || !isHash(currentHash)) return [];
    return db.transaction(() => {
      const ended = prep('SELECT token_hash FROM auth_sessions WHERE user_id = ? AND token_hash <> ?').all(userId, currentHash).map((r) => r.token_hash);
      prep('DELETE FROM auth_sessions WHERE user_id = ? AND token_hash <> ?').run(userId, currentHash);
      return ended;
    });
  }

  /** End every session of `userId`. */
  function signOutAll(userId) {
    if (typeof userId !== 'string' || !userId) return [];
    return db.transaction(() => {
      const ended = prep('SELECT token_hash FROM auth_sessions WHERE user_id = ?').all(userId).map((r) => r.token_hash);
      prep('DELETE FROM auth_sessions WHERE user_id = ?').run(userId);
      return ended;
    });
  }

  return { listFor, countFor, signOut, signOutOthers, signOutAll };
}
