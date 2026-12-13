/**
 * QR sign-in on the PC (2026-12-13 easy-staff-sign-in design §5): rows of `qr_logins` (db.mjs v13).
 *
 * The PC's login page asks for a row (`create`): two random secrets, 32 bytes each, only their sha256 kept. The
 * token goes into the QR (the phone opens `/dashboard/login/qr/<token>`); the poll secret goes into an HttpOnly cookie
 * of the PC's browser, which polls with it. A row lives two minutes. A signed-in phone approves (`approve`: waiting,
 * in time, an active person) or cancels (`deny`); the PC then collects once (`collect`) and is signed in as the
 * person who approved. An approval made in the row's last seconds gets 30 seconds for the PC to collect.
 * In a row's last 10 seconds the phone can no longer open or approve it (QR_LAST_MS): by then the PC is about to show
 * a new QR (login.js renews 5 s before the end) and would never collect an approval of the old one.
 */
import crypto from 'node:crypto';

export const QR_TTL_MS = 2 * 60_000;
export const QR_COLLECT_GRACE_MS = 30_000;
export const QR_LAST_MS = 10_000;
const sha256 = (v) => crypto.createHash('sha256').update(String(v), 'utf8').digest('hex');
const isSecret = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);

/**
 * @param {object} o
 * @param {ReturnType<import('../db.mjs').openDb>} o.db
 * @param {ReturnType<import('../team.mjs').createTeam>} o.team
 */
export function createQrLogins({ db, team, now = () => Date.now() } = {}) {
  if (!db || !team) throw new TypeError('createQrLogins needs the store and the team');
  const stmts = new Map();
  const prep = (sql) => {
    let s = stmts.get(sql);
    if (!s) { s = db.db.prepare(sql); stmts.set(sql, s); }
    return s;
  };
  const byToken = (token) => (isSecret(token) ? prep('SELECT * FROM qr_logins WHERE token_hash = ?').get(sha256(token)) : null);
  const activeUser = (id) => {
    const u = typeof id === 'string' && id ? team.getUser(id) : null;
    return u && u.active ? u : null;
  };

  /** A new waiting row for the PC that asks. */
  function create({ label = null } = {}) {
    const t = now();
    prune(t);
    const token = crypto.randomBytes(32).toString('base64url');
    const poll = crypto.randomBytes(32).toString('base64url');
    prep("INSERT INTO qr_logins (token_hash, poll_hash, label, created, expires, state) VALUES (?,?,?,?,?,'waiting')")
      .run(sha256(token), sha256(poll), typeof label === 'string' && label ? label.slice(0, 60) : null, t, t + QR_TTL_MS);
    return { token, poll, expires: t + QR_TTL_MS };
  }

  /** What the phone's page shows about a waiting row in time, else null. Reads only. */
  function view(token) {
    const row = byToken(token);
    if (!row || row.state !== 'waiting' || row.expires - now() < QR_LAST_MS) return null;
    return { label: row.label, created: row.created, expires: row.expires };
  }

  /** The signed-in phone's person says yes. True once, for a waiting row in time and an active person. */
  function approve(token, user) {
    const t = now();
    return db.transaction(() => {
      const row = byToken(token);
      const who = activeUser(user?.user_id);
      if (!row || !who || row.state !== 'waiting' || row.expires - t < QR_LAST_MS) return false;
      prep("UPDATE qr_logins SET state = 'approved', approver_id = ?, decided = ?, expires = ? WHERE token_hash = ? AND state = 'waiting'")
        .run(who.user_id, t, Math.max(row.expires, t + QR_COLLECT_GRACE_MS), row.token_hash);
      return true;
    });
  }

  /** The phone's person says no (or "Cancel"). True once, for a waiting row in time. */
  function deny(token) {
    const t = now();
    return db.transaction(() => {
      const row = byToken(token);
      if (!row || row.state !== 'waiting' || row.expires < t) return false;
      prep("UPDATE qr_logins SET state = 'denied', decided = ? WHERE token_hash = ?").run(t, row.token_hash);
      return true;
    });
  }

  /**
   * The PC asks with its poll secret. `{ state: 'in', user }` once for an approved row in time whose person is still
   * active (the row becomes `used`); `{ state: 'waiting' }` while nobody has decided; anything else `{ state: 'expired' }`.
   */
  function collect(poll) {
    const t = now();
    return db.transaction(() => {
      const row = isSecret(poll) ? prep('SELECT * FROM qr_logins WHERE poll_hash = ?').get(sha256(poll)) : null;
      if (!row || row.expires < t) return { state: 'expired' };
      if (row.state === 'waiting') return { state: 'waiting' };
      if (row.state !== 'approved') return { state: 'expired' };
      const user = activeUser(row.approver_id);
      if (!user) return { state: 'expired' };
      if (prep("UPDATE qr_logins SET state = 'used' WHERE token_hash = ? AND state = 'approved'").run(row.token_hash).changes !== 1) return { state: 'expired' };
      return { state: 'in', user };
    });
  }

  const prune = (t = now()) => prep('DELETE FROM qr_logins WHERE expires < ?').run(t).changes;

  return { create, view, approve, deny, collect, prune };
}
