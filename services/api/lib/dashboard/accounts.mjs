/**
 * Who a Google / Zoho / Microsoft account is (2026-12-13 easy-staff-sign-in design §4.2): the sign-in emails the owner
 * types for a person, and the accounts linked to a person.
 *
 * - `signin_emails` (db.mjs v13): up to three per person, lower-case, each unique among ACTIVE people. A provider's
 *   VERIFIED email equal to one of them names that person once (oidc.mjs decides "verified"); the account is then
 *   linked, so from then on the account itself names them, whatever its email becomes.
 * - `linked_identities`: (provider, iss, sub) → one person. One person per account; at most three accounts per
 *   provider per person. The email the provider showed at link time is kept for My devices to show.
 * - Turning a person off deletes their linked accounts (lib/team.mjs deactivateUser). Their typed emails stay (the
 *   owner's own words), and match only while the person is active.
 *
 * Emails and subjects are never logged or audited: an audit row names a provider and a person's id only.
 */
export const MAX_EMAILS = 3;
export const MAX_PER_PROVIDER = 3;
export const PROVIDER_NAMES = ['google', 'zoho', 'microsoft'];

const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
/** One plain email address, trimmed and lower-case, or null. */
export function cleanEmail(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  return s.length <= 254 && EMAIL_RE.test(s) ? s : null;
}

/**
 * @param {object} o
 * @param {ReturnType<import('../db.mjs').openDb>} o.db
 * @param {ReturnType<import('../team.mjs').createTeam>} o.team
 */
export function createAccounts({ db, team, now = () => Date.now() } = {}) {
  if (!db || !team) throw new TypeError('createAccounts needs the store and the team');
  const stmts = new Map();
  const prep = (sql) => {
    let s = stmts.get(sql);
    if (!s) { s = db.db.prepare(sql); stmts.set(sql, s); }
    return s;
  };

  /* -------------------- sign-in emails -------------------- */

  const emailsOf = (userId) => prep('SELECT email FROM signin_emails WHERE user_id = ? ORDER BY created, rowid')
    .all(String(userId ?? '')).map((r) => r.email);

  /**
   * Replace a person's sign-in emails with `list` (empty entries skipped, repeats folded). Refused whole when one is
   * not an email, there are more than three, or one belongs to another active person.
   * @returns {{ ok: true, emails: string[] } | { ok: false, error: 'not_found'|'bad_email'|'too_many_emails'|'email_taken' }}
   */
  function setEmails(userId, list) {
    const raw = (Array.isArray(list) ? list : []).filter((v) => typeof v === 'string' && v.trim() !== '');
    const emails = [];
    for (const v of raw) {
      const e = cleanEmail(v);
      if (!e) return { ok: false, error: 'bad_email' };
      if (!emails.includes(e)) emails.push(e);
    }
    if (emails.length > MAX_EMAILS) return { ok: false, error: 'too_many_emails' };
    return db.transaction(() => {
      const user = team.getUser(userId);
      if (!user) return { ok: false, error: 'not_found' };
      for (const e of emails) {
        const taken = prep(`SELECT 1 FROM signin_emails s JOIN users u ON u.user_id = s.user_id
          WHERE s.email = ? AND s.user_id <> ? AND u.active = 1`).get(e, user.user_id);
        if (taken) return { ok: false, error: 'email_taken' };
      }
      prep('DELETE FROM signin_emails WHERE user_id = ?').run(user.user_id);
      const t = now();
      emails.forEach((e, i) => prep('INSERT INTO signin_emails (user_id, email, created) VALUES (?,?,?)').run(user.user_id, e, t + i));
      return { ok: true, emails };
    });
  }

  /** The one ACTIVE person with this sign-in email, or null (none, or two: fail closed). */
  function userByEmail(email) {
    const e = cleanEmail(email);
    if (!e) return null;
    const rows = prep(`SELECT u.user_id FROM signin_emails s JOIN users u ON u.user_id = s.user_id
      WHERE s.email = ? AND u.active = 1 LIMIT 2`).all(e);
    return rows.length === 1 ? team.getUser(rows[0].user_id) : null;
  }

  /* -------------------- linked accounts -------------------- */

  const validKey = ({ provider, iss, sub } = {}) => PROVIDER_NAMES.includes(provider)
    && typeof iss === 'string' && iss.length > 0 && iss.length <= 200
    && typeof sub === 'string' && sub.length > 0 && sub.length <= 255;

  /** The linked row for an account, or null. */
  function findIdentity(key) {
    if (!validKey(key)) return null;
    const row = prep('SELECT * FROM linked_identities WHERE provider = ? AND iss = ? AND sub = ?').get(key.provider, key.iss, key.sub);
    return row ? { ...row } : null;
  }

  /** A person's linked accounts as My devices and the People tab list them (the row id is what Remove posts). */
  const identitiesOf = (userId) => prep(`SELECT rowid AS id, provider, email, created, last_used FROM linked_identities
    WHERE user_id = ? ORDER BY created, rowid`).all(String(userId ?? '')).map((r) => ({ ...r }));

  /**
   * Link an account to an active person. Already theirs: fine (`created: false`). Someone else's: `taken`.
   * @returns {{ ok: true, created: boolean } | { ok: false, error: 'bad_input'|'no_user'|'taken'|'limit' }}
   */
  function link({ provider, iss, sub, userId, email = null } = {}) {
    if (!validKey({ provider, iss, sub }) || typeof userId !== 'string' || !userId) return { ok: false, error: 'bad_input' };
    return db.transaction(() => {
      const user = team.getUser(userId);
      if (!user || !user.active) return { ok: false, error: 'no_user' };
      const existing = findIdentity({ provider, iss, sub });
      if (existing) return existing.user_id === user.user_id ? { ok: true, created: false } : { ok: false, error: 'taken' };
      const n = prep('SELECT COUNT(*) AS n FROM linked_identities WHERE user_id = ? AND provider = ?').get(user.user_id, provider).n;
      if (n >= MAX_PER_PROVIDER) return { ok: false, error: 'limit' };
      const shown = cleanEmail(email);
      prep('INSERT INTO linked_identities (provider, iss, sub, user_id, email, created, last_used) VALUES (?,?,?,?,?,?,NULL)')
        .run(provider, iss, sub, user.user_id, shown, now());
      return { ok: true, created: true };
    });
  }

  /** After a sign-in with the account. */
  function touch({ provider, iss, sub } = {}) {
    if (!validKey({ provider, iss, sub })) return false;
    return prep('UPDATE linked_identities SET last_used = ? WHERE provider = ? AND iss = ? AND sub = ?').run(now(), provider, iss, sub).changes === 1;
  }

  /**
   * Remove one linked account by its row id, only when it is `userId`'s: the person's own, or for an owner the
   * person whose People row the form came from. A row id can be used again after a delete, so an id alone could
   * name someone else's newer link (a People page opened before a remove and a new connect).
   * @returns {{ user_id: string, provider: string } | null}
   */
  function remove({ id, userId } = {}) {
    const n = typeof id === 'number' ? id : (typeof id === 'string' && /^\d{1,15}$/.test(id) ? Number(id) : NaN);
    if (!Number.isSafeInteger(n) || n <= 0 || typeof userId !== 'string' || !userId) return null;
    return db.transaction(() => {
      const row = prep('SELECT user_id, provider FROM linked_identities WHERE rowid = ?').get(n);
      if (!row || row.user_id !== userId) return null;
      prep('DELETE FROM linked_identities WHERE rowid = ?').run(n);
      return { user_id: row.user_id, provider: row.provider };
    });
  }

  return { emailsOf, setEmails, userByEmail, findIdentity, identitiesOf, link, touch, remove };
}
