/**
 * Passkeys, "Face ID / fingerprint" (2026-12-13 spec §3): the store behind the dashboard's third way in.
 *
 * - `passkeys` rows (db.mjs v11): a credential's id (base64url), whose it is, its public key (SPKI DER, base64), its
 *   algorithm (ES256 -7 or RS256 -257), its signature counter, when it was added and last used, and a plain label
 *   from the browser that added it ("iPhone", "Windows PC"). A person has at most ten. None of it signs anyone in on
 *   its own (the private key never leaves the device); still, a credential id, a public key and a WebAuthn user id
 *   are never written to a log line or an audit row.
 * - `users.webauthn_id`: the WebAuthn user handle, 16 random bytes made at a person's first passkey. Never their
 *   phone or user id: a browser shows it to nobody, but it is stored on the device with the passkey.
 * - WebAuthn challenges live in memory: 32 random bytes each, two minutes, single use, at most 200 live (the oldest
 *   is dropped first). Each is bound to a `bona_dash_pk` cookie nonce, and the map holds only the nonce's sha256, so
 *   a challenge is spent only from the browser it was handed to. A challenge is made for one ceremony (`create`:
 *   adding a passkey, bound to the signed-in member; `get`: signing in) and any try of it, the right kind or not,
 *   burns it. A restart forgets them all: a ceremony in flight then fails and is simply started again.
 *
 * The WebAuthn checks themselves are webauthn.mjs; the routes (routes.mjs) join the two.
 */
import crypto from 'node:crypto';

export const PK_COOKIE_NAME = 'bona_dash_pk';
export const CHALLENGE_TTL_MS = 120_000;
export const MAX_LIVE_CHALLENGES = 200;
export const MAX_PASSKEYS = 10;
/** A credential id is at most 1023 bytes (webauthn.mjs): 1364 base64url characters. */
const MAX_CRED_ID_CHARS = 1364;
const KINDS = new Set(['create', 'get']);
const ALGS = new Set([-7, -257]);

const sha256 = (v) => crypto.createHash('sha256').update(String(v), 'utf8').digest('hex');
const isHex32 = (v) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
/** A credential id as the browser posts it and the table keys it: base64url, no padding, within bounds. */
export const isCredId = (v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_CRED_ID_CHARS && /^[A-Za-z0-9_-]+$/.test(v);

/**
 * The device a passkey was added on, in plain words, from its user agent. An iPhone's says "like Mac OS X", so the
 * phones are asked first; an iPad in desktop mode reads as a Mac, which is what it then says it is.
 */
export function labelFromUa(ua) {
  const s = typeof ua === 'string' ? ua : '';
  if (/iPhone/.test(s)) return 'iPhone';
  if (/iPad/.test(s)) return 'iPad';
  if (/Android/.test(s)) return 'Android phone';
  if (/Windows/.test(s)) return 'Windows PC';
  if (/Macintosh|Mac OS X/.test(s)) return 'Mac';
  return 'Device';
}

/* -------------------- the bona_dash_pk cookie -------------------- */

// Path=/ because one ceremony ends at /v1/admin/passkeys (adding) and the other at /dashboard/login/passkey/verify.
const COOKIE_ATTRIBUTES = 'HttpOnly; Secure; SameSite=Lax; Path=/';
export const pkCookieValue = (nonce) => `${PK_COOKIE_NAME}=${nonce}; ${COOKIE_ATTRIBUTES}; Max-Age=${CHALLENGE_TTL_MS / 1000}`;
export const clearedPkCookie = () => `${PK_COOKIE_NAME}=; ${COOKIE_ATTRIBUTES}; Max-Age=0`;

/**
 * @param {object} o
 * @param {ReturnType<import('../db.mjs').openDb>} o.db
 * @param {ReturnType<import('../team.mjs').createTeam>} o.team
 */
export function createPasskeys({ db, team, now = () => Date.now() } = {}) {
  if (!db || !team) throw new TypeError('createPasskeys needs the store and the team');
  const stmts = new Map();
  const prep = (sql) => {
    let s = stmts.get(sql);
    if (!s) { s = db.db.prepare(sql); stmts.set(sql, s); }
    return s;
  };
  const plain = (row) => (row ? { ...row } : null);

  /* -------------------- the WebAuthn user id -------------------- */

  /** The person's WebAuthn user handle, made (and kept) on first use; null for no such person. */
  function webauthnId(userId) {
    if (typeof userId !== 'string' || !userId) return null;
    return db.transaction(() => {
      const row = prep('SELECT webauthn_id FROM users WHERE user_id = ?').get(userId);
      if (!row) return null;
      if (row.webauthn_id) return row.webauthn_id;
      const id = crypto.randomBytes(16).toString('base64url');
      prep('UPDATE users SET webauthn_id = ? WHERE user_id = ? AND webauthn_id IS NULL').run(id, userId);
      return prep('SELECT webauthn_id FROM users WHERE user_id = ?').get(userId).webauthn_id;
    });
  }

  /* -------------------- challenges (in memory) -------------------- */

  /** sha256(nonce) → { kind, challenge, userId, expires }. A Map keeps insertion order: the first key is the oldest. */
  const live = new Map();

  function sweep(t) {
    for (const [k, v] of live) if (v.expires <= t) live.delete(k);
  }

  /**
   * A new challenge for one ceremony. `userId` binds a `create` one to the signed-in member who asked.
   * @returns {{ nonce: string, challenge: string }}  the nonce goes in the cookie, the challenge in the options
   */
  function newChallenge(kind, { userId = null } = {}) {
    if (!KINDS.has(kind)) throw new TypeError(`unknown challenge kind: ${kind}`);
    const t = now();
    sweep(t);
    // Full: the oldest sign-in ('get') challenge goes first, so a flood of those from a few addresses cannot evict a
    // member's live 'create' one. Only when none is left does the oldest of any kind go.
    while (live.size >= MAX_LIVE_CHALLENGES) {
      let victim;
      for (const [k, v] of live) { if (v.kind === 'get') { victim = k; break; } }
      live.delete(victim ?? live.keys().next().value);
    }
    const nonce = crypto.randomBytes(16).toString('hex');
    const challenge = crypto.randomBytes(32).toString('base64url');
    live.set(sha256(nonce), { kind, challenge, userId: typeof userId === 'string' && userId ? userId : null, expires: t + CHALLENGE_TTL_MS });
    return { nonce, challenge };
  }

  /**
   * Spend the challenge behind `nonce`: `{ challenge, userId }` while it is live and of `kind`, else null. Asked once,
   * it is gone, whatever the answer.
   */
  function takeChallenge(nonce, kind) {
    if (!isHex32(nonce)) return null;
    const key = sha256(nonce);
    const entry = live.get(key);
    if (!entry) return null;
    live.delete(key);
    if (entry.expires <= now() || entry.kind !== kind) return null;
    return { challenge: entry.challenge, userId: entry.userId };
  }

  const liveChallenges = () => live.size;

  /* -------------------- the passkeys table -------------------- */

  const count = (userId) => prep('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?').get(String(userId ?? '')).n;

  /**
   * Store a passkey that webauthn.mjs `verifyRegistration` accepted, for an active member.
   * @returns {{ ok: true } | { ok: false, error: 'bad_input'|'no_user'|'exists'|'too_many' }}
   */
  function add({ userId, credId, publicKey, alg, signCount = 0, label = null } = {}) {
    if (typeof userId !== 'string' || !userId || !isCredId(credId) || typeof publicKey !== 'string' || !publicKey
      || !ALGS.has(alg) || !Number.isSafeInteger(signCount) || signCount < 0 || signCount > 0xffffffff
      || (label !== null && typeof label !== 'string')) {
      return { ok: false, error: 'bad_input' };
    }
    return db.transaction(() => {
      const user = team.getUser(userId);
      if (!user || !user.active) return { ok: false, error: 'no_user' };
      if (prep('SELECT 1 FROM passkeys WHERE cred_id = ?').get(credId)) return { ok: false, error: 'exists' };
      if (count(userId) >= MAX_PASSKEYS) return { ok: false, error: 'too_many' };
      prep('INSERT INTO passkeys (cred_id, user_id, public_key, alg, sign_count, created, last_used, label) VALUES (?,?,?,?,?,?,NULL,?)')
        .run(credId, userId, publicKey, alg, signCount, now(), label === null ? null : label.slice(0, 40));
      return { ok: true };
    });
  }

  /** A person's passkeys as the pages list them, oldest first. */
  const list = (userId) => prep('SELECT cred_id, label, created, last_used FROM passkeys WHERE user_id = ? ORDER BY created, rowid')
    .all(String(userId ?? '')).map(plain);

  /** The whole row for a credential id, or null. */
  const find = (credId) => (isCredId(credId) ? plain(prep('SELECT * FROM passkeys WHERE cred_id = ?').get(credId)) : null);

  /**
   * After a sign-in: the new counter and when. Written only over the count it was read with (`from`), so a second
   * sign-in that read the same row cannot move it back. True when it was written.
   */
  function touch(credId, signCount, { from = null } = {}) {
    if (!isCredId(credId) || !Number.isSafeInteger(signCount) || signCount < 0 || !Number.isSafeInteger(from)) return false;
    return prep('UPDATE passkeys SET sign_count = ?, last_used = ? WHERE cred_id = ? AND sign_count = ?')
      .run(signCount, now(), credId, from).changes === 1;
  }

  /**
   * Remove one passkey: anyone's, or with `userId` only that person's. Returns `{ user_id }` of whose it was, or null
   * when there was none to remove.
   */
  function remove(credId, { userId = null } = {}) {
    if (!isCredId(credId)) return null;
    return db.transaction(() => {
      const row = prep('SELECT user_id FROM passkeys WHERE cred_id = ?').get(credId);
      if (!row || (userId !== null && row.user_id !== userId)) return null;
      prep('DELETE FROM passkeys WHERE cred_id = ?').run(credId);
      return { user_id: row.user_id };
    });
  }

  /** Every passkey of one person (team.deactivateUser does the same inside its own transaction). */
  const removeAllFor = (userId) => prep('DELETE FROM passkeys WHERE user_id = ?').run(String(userId ?? '')).changes;

  return {
    webauthnId, newChallenge, takeChallenge, liveChallenges,
    add, list, find, touch, remove, removeAllFor, count,
  };
}
