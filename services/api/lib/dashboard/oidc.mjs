/**
 * Continue with Google / Zoho / Microsoft: the OpenID Connect part (2026-12-13 easy-staff-sign-in design §4).
 * Authorization code flow with PKCE (S256), server-side state rows, and every ID-token check done here with
 * node:crypto (no npm package): RS256 (Zoho also RS384), a key from the provider's JWKS, iss, aud, azp, exp, iat, nonce,
 * sub. Zoho's own token shape (ZOHO-NOTES, 13 Dec 2026): the issuer bare or with https, the key id in `kid` or
 * `key_id`, and no `nonce` claim (not in its claims_supported): a Zoho nonce is checked when present. Google and
 * Microsoft keep RS256 and a nonce that must match. The issuer is put in one form (`canonicalIssuer`) before it is
 * part of an identity's key, so one account is one key whichever form its provider sent.
 *
 * Endpoints are fixed in code. Checked against each provider's live discovery document on 13 Dec 2026:
 *   Google     https://accounts.google.com/.well-known/openid-configuration
 *   Microsoft  https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration
 *   Zoho (US)  https://accounts.zoho.com/.well-known/openid-configuration
 * Only the JWKS is fetched at run time (cached an hour; an unknown kid fetches again at most once a minute).
 * `providersFrom(cfg, overrides)` may point the endpoints somewhere else: the tests and the local browser run do that,
 * through code only (there is no env for it), so production always talks to the addresses below.
 *
 * The state, nonce and PKCE verifier are 32 random bytes each. The row is keyed by sha256(state) and lives 10 minutes;
 * the state also sits in an HttpOnly cookie on the browser that started (routes-signin.mjs), and must match it. The
 * nonce and verifier are kept as they are: they are single-use, die with the row, and are useless without the code.
 *
 * Nothing secret is logged: no code, token, state, nonce, verifier, secret, email or subject; an error is a provider
 * name and an `OidcError` code.
 */
import crypto from 'node:crypto';
import { cleanEmail, PROVIDER_NAMES } from './accounts.mjs';

export const PROVIDERS = Object.freeze({
  google: Object.freeze({
    name: 'google', label: 'Google',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
    issuers: Object.freeze(['https://accounts.google.com', 'accounts.google.com']),
    algs: Object.freeze(['RS256']),
    scope: 'openid email profile',
    prompt: 'select_account',
  }),
  zoho: Object.freeze({
    name: 'zoho', label: 'Zoho',
    // The US data centre only, where TK and More mail is; another Zoho data centre's token fails the iss check.
    authUrl: 'https://accounts.zoho.com/oauth/v2/auth',
    tokenUrl: 'https://accounts.zoho.com/oauth/v2/token',
    jwksUrl: 'https://accounts.zoho.com/oauth/v2/keys',
    userinfoUrl: 'https://accounts.zoho.com/oauth/v2/userinfo',
    issuers: Object.freeze(['https://accounts.zoho.com', 'accounts.zoho.com']),
    // Zoho signs ID tokens with RS256 or RS384 and may name the key `key_id`; it lists no `nonce` claim.
    algs: Object.freeze(['RS256', 'RS384']),
    keyIdHeaders: Object.freeze(['kid', 'key_id']),
    nonceOptional: true,
    // Zoho's docs: several scopes are separated by commas (Google and Microsoft use spaces, as OAuth says).
    scope: 'openid,email,profile',
    prompt: null,
  }),
  microsoft: Object.freeze({
    name: 'microsoft', label: 'Microsoft',
    // Personal and work accounts. The iss names the account's own tenant: checked against the token's tid.
    authUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    jwksUrl: 'https://login.microsoftonline.com/common/discovery/v2.0/keys',
    issuers: null,
    algs: Object.freeze(['RS256']),
    scope: 'openid email profile',
    prompt: 'select_account',
  }),
});

/** node:crypto's name for each JWS algorithm we accept. */
const HASH_OF = Object.freeze({ RS256: 'RSA-SHA256', RS384: 'RSA-SHA384' });

/**
 * The one form of a provider's issuer that goes into an identity's key: Google's and Zoho's bare host gets its https://;
 * Microsoft's tenant URL is already one form. Anything else is returned as it is (the token check refused it already).
 */
export function canonicalIssuer(provider, iss) {
  if (typeof iss !== 'string') return iss;
  if (provider === 'google' && iss === 'accounts.google.com') return 'https://accounts.google.com';
  if (provider === 'zoho' && iss === 'accounts.zoho.com') return 'https://accounts.zoho.com';
  return iss;
}

const ENDPOINT_KEYS = ['authUrl', 'tokenUrl', 'jwksUrl', 'userinfoUrl'];
export const STATE_TTL_MS = 10 * 60_000;
export const JWKS_TTL_MS = 60 * 60_000;
export const JWKS_REFETCH_MS = 60_000;
const SKEW_S = 60;
const HTTP_TIMEOUT_MS = 10_000;
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRandom = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);
const sha256 = (v) => crypto.createHash('sha256').update(String(v), 'utf8').digest('hex');
const random = () => crypto.randomBytes(32).toString('base64url');
/** Constant-time equality of two strings of any alphabet (auth.mjs hashEquals is for hex only). */
export function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
}

export class OidcError extends Error {
  constructor(code) {
    super(`oidc: ${code}`);
    this.name = 'OidcError';
    this.code = code;
  }
}

/** The one redirect URI per provider, registered at the provider exactly so. */
export const redirectUri = (publicApi, name) => `${String(publicApi).replace(/\/+$/, '')}/dashboard/login/oauth/${name}/callback`;

/**
 * The providers that are switched on: both a client id and a secret in `cfg.signin` (lib/config.mjs). `overrides`
 * may change a provider's endpoints only, never its client, label or checks.
 */
export function providersFrom(cfg, overrides = {}) {
  const out = {};
  for (const name of PROVIDER_NAMES) {
    const c = cfg?.signin?.[name];
    if (!c || typeof c.clientId !== 'string' || !c.clientId || typeof c.clientSecret !== 'string' || !c.clientSecret) continue;
    const endpoints = Object.fromEntries(ENDPOINT_KEYS.filter((k) => typeof overrides?.[name]?.[k] === 'string').map((k) => [k, overrides[name][k]]));
    out[name] = Object.freeze({ ...PROVIDERS[name], ...endpoints, clientId: c.clientId, clientSecret: c.clientSecret });
  }
  return out;
}

const b64json = (part) => {
  try {
    const v = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};

/**
 * @param {object} o
 * @param {ReturnType<import('../db.mjs').openDb>} o.db
 * @param {Record<string, object>} o.providers  from providersFrom()
 * @param {string} o.publicApi  e.g. https://api.bona-real-estate.com
 */
export function createOidc({ db, providers = {}, publicApi, fetchImpl = globalThis.fetch, now = () => Date.now(), log = null } = {}) {
  if (!db) throw new TypeError('createOidc needs the store');
  const stmts = new Map();
  const prep = (sql) => {
    let s = stmts.get(sql);
    if (!s) { s = db.db.prepare(sql); stmts.set(sql, s); }
    return s;
  };
  const providerOf = (name) => (Object.hasOwn(providers, name) ? providers[name] : null);
  const configured = (name) => Boolean(providerOf(name));

  /* -------------------- start -------------------- */

  /** A new state row and the provider address to send the browser to. */
  function begin({ provider, mode, userId = null, returnPath = null } = {}) {
    const p = providerOf(provider);
    if (!p) throw new OidcError('provider');
    if (mode !== 'signin' && mode !== 'link') throw new OidcError('mode');
    if (mode === 'link' && (typeof userId !== 'string' || !userId)) throw new OidcError('mode');
    const t = now();
    prune(t);
    const state = random();
    const nonce = random();
    const verifier = random();
    prep(`INSERT INTO oauth_states (state_hash, provider, mode, user_id, nonce, verifier, return_path, created, expires, used)
      VALUES (?,?,?,?,?,?,?,?,?,0)`).run(sha256(state), p.name, mode, mode === 'link' ? userId : null, nonce, verifier,
      typeof returnPath === 'string' && returnPath ? returnPath.slice(0, 300) : null, t, t + STATE_TTL_MS);
    const q = new URLSearchParams({
      client_id: p.clientId,
      redirect_uri: redirectUri(publicApi, p.name),
      response_type: 'code',
      scope: p.scope,
      state,
      nonce,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    if (p.prompt) q.set('prompt', p.prompt);
    return { state, url: `${p.authUrl}?${q}` };
  }

  /**
   * The callback's state: it must equal the state cookie of this browser (constant time) and name a live, unused row
   * of this provider. The row is marked used before anything else happens. The row, or null.
   */
  function consume({ provider, state, cookieState } = {}) {
    if (!configured(provider) || !isRandom(state) || !isRandom(cookieState) || !sameText(state, cookieState)) return null;
    const t = now();
    return db.transaction(() => {
      const row = prep('SELECT * FROM oauth_states WHERE state_hash = ?').get(sha256(state));
      if (!row || row.provider !== provider || row.used || row.expires < t) return null;
      if (prep('UPDATE oauth_states SET used = 1 WHERE state_hash = ? AND used = 0').run(row.state_hash).changes !== 1) return null;
      return { ...row, used: 1 };
    });
  }

  const prune = (t = now()) => prep('DELETE FROM oauth_states WHERE expires < ?').run(t).changes;

  /* -------------------- HTTP -------------------- */

  async function getJson(url, init, code) {
    let res;
    try {
      res = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
    } catch {
      throw new OidcError(code);
    }
    if (!res || res.status !== 200) throw new OidcError(code);
    try {
      const body = await res.json();
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('shape');
      return body;
    } catch {
      throw new OidcError(code);
    }
  }

  /* -------------------- the keys -------------------- */

  /**
   * provider → { keys: Map<kid, { key, alg, issuer }>, fetchedAt }. `issuer`: Microsoft's JWKS may tie a key to one
   * issuer (with `{tenantid}` in it); such a key only checks tokens of that issuer.
   */
  const jwks = new Map();

  async function fetchKeys(p) {
    const body = await getJson(p.jwksUrl, { method: 'GET', headers: { Accept: 'application/json' } }, 'jwks');
    const keys = new Map();
    for (const k of Array.isArray(body.keys) ? body.keys : []) {
      if (!k || k.kty !== 'RSA' || typeof k.kid !== 'string' || typeof k.n !== 'string' || typeof k.e !== 'string') continue;
      if (k.use !== undefined && k.use !== 'sig') continue;
      if (k.alg !== undefined && !p.algs.includes(k.alg)) continue;
      try {
        const key = crypto.createPublicKey({ key: { kty: 'RSA', n: k.n, e: k.e }, format: 'jwk' });
        if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) continue;
        keys.set(k.kid, { key, alg: k.alg ?? null, issuer: typeof k.issuer === 'string' && k.issuer ? k.issuer : null });
      } catch { /* a key that does not load is not used */ }
    }
    return keys;
  }

  async function keyFor(p, kid) {
    const t = now();
    let entry = jwks.get(p.name);
    const stale = !entry || t - entry.fetchedAt >= JWKS_TTL_MS;
    if (!stale && entry.keys.has(kid)) return entry.keys.get(kid);
    if (stale || t - entry.fetchedAt >= JWKS_REFETCH_MS) {
      try {
        entry = { keys: await fetchKeys(p), fetchedAt: t };
      } catch (e) {
        // A failed fetch still counts as a fetch: no hammering the provider.
        jwks.set(p.name, { keys: entry?.keys ?? new Map(), fetchedAt: t });
        throw e;
      }
      jwks.set(p.name, entry);
    }
    const key = entry.keys.get(kid);
    if (!key) throw new OidcError('kid');
    return key;
  }

  /* -------------------- the ID token -------------------- */

  function checkIssuer(p, claims) {
    if (p.name === 'microsoft') {
      const tid = claims.tid;
      return typeof tid === 'string' && GUID_RE.test(tid) && claims.iss === `https://login.microsoftonline.com/${tid}/v2.0`;
    }
    return p.issuers.includes(claims.iss);
  }

  /** The claims of a valid ID token for `provider` with this `nonce`; else an OidcError naming the check. */
  async function verifyIdToken(provider, jwt, { nonce } = {}) {
    const p = providerOf(provider);
    if (!p) throw new OidcError('provider');
    const parts = typeof jwt === 'string' ? jwt.split('.') : [];
    if (parts.length !== 3) throw new OidcError('id_token');
    const header = b64json(parts[0]);
    const claims = b64json(parts[1]);
    if (!header || !claims) throw new OidcError('id_token');
    if (typeof header.alg !== 'string' || !p.algs.includes(header.alg)) throw new OidcError('alg');
    // The key id: `kid`; for Zoho, `key_id` when there is no `kid`.
    const kid = (p.keyIdHeaders ?? ['kid']).map((h) => header[h]).find((v) => typeof v === 'string' && v);
    if (!kid) throw new OidcError('kid');
    const { key, alg: keyAlg, issuer: keyIssuer } = await keyFor(p, kid);
    // A key that names its algorithm signs only with that one.
    if (keyAlg !== null && keyAlg !== header.alg) throw new OidcError('alg');
    let good = false;
    try {
      good = crypto.verify(HASH_OF[header.alg], Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
    } catch {
      good = false;
    }
    if (!good) throw new OidcError('signature');
    if (!checkIssuer(p, claims)) throw new OidcError('iss');
    // Microsoft's multi-tenant rule: a key that names its issuer signs only for that issuer, {tenantid} = the token's tid.
    if (p.name === 'microsoft' && keyIssuer !== null && keyIssuer.replace('{tenantid}', claims.tid) !== claims.iss) throw new OidcError('iss');
    const aud = claims.aud;
    const audOk = typeof aud === 'string' ? aud === p.clientId
      : Array.isArray(aud) && aud.length > 0 && aud.every((a) => a === p.clientId);
    if (!audOk) throw new OidcError('aud');
    if (claims.azp !== undefined && claims.azp !== p.clientId) throw new OidcError('azp');
    const nowS = Math.floor(now() / 1000);
    if (typeof claims.exp !== 'number' || !(claims.exp > nowS - SKEW_S)) throw new OidcError('exp');
    if (typeof claims.iat !== 'number' || claims.iat > nowS + SKEW_S) throw new OidcError('iat');
    // The nonce: required and equal for Google and Microsoft. Zoho lists no nonce claim: one it sends must be equal,
    // none at all is accepted (code flow: the token came straight from Zoho's token endpoint with our secret and the
    // PKCE verifier, for a state bound to this browser).
    const noNonce = p.nonceOptional === true && !Object.hasOwn(claims, 'nonce');
    if (!noNonce && (typeof claims.nonce !== 'string' || typeof nonce !== 'string' || !nonce || !sameText(claims.nonce, nonce))) throw new OidcError('nonce');
    if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) throw new OidcError('sub');
    return { ...claims, iss: canonicalIssuer(p.name, claims.iss) };
  }

  /**
   * Swap the callback's code for tokens (client_secret_post + the PKCE verifier) and check the ID token against the
   * row's nonce. `{ claims, accessToken }`.
   */
  async function exchange(provider, row, code) {
    const p = providerOf(provider);
    if (!p || !row || row.provider !== provider) throw new OidcError('provider');
    if (typeof code !== 'string' || !code || code.length > 2048) throw new OidcError('token');
    const body = new URLSearchParams({
      grant_type: 'authorization_code', code, redirect_uri: redirectUri(publicApi, p.name),
      client_id: p.clientId, client_secret: p.clientSecret, code_verifier: row.verifier,
    });
    const tokens = await getJson(p.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    }, 'token');
    if (typeof tokens.id_token !== 'string' || !tokens.id_token) throw new OidcError('token');
    const claims = await verifyIdToken(provider, tokens.id_token, { nonce: row.nonce });
    return { claims, accessToken: typeof tokens.access_token === 'string' ? tokens.access_token : null };
  }

  /**
   * The account's email when the provider vouches for it, else null (design §4.2 step 3):
   * Google `email_verified === true`; Zoho the same claim, or, when the token has none, Zoho's userinfo for the same
   * subject; Microsoft only `xms_edov === true`.
   */
  async function verifiedEmail(provider, claims, accessToken = null) {
    const p = providerOf(provider);
    if (!p || !claims) return null;
    if (p.name === 'google') return claims.email_verified === true ? cleanEmail(claims.email) : null;
    if (p.name === 'microsoft') return claims.xms_edov === true ? cleanEmail(claims.email) : null;
    if (Object.hasOwn(claims, 'email_verified')) return claims.email_verified === true ? cleanEmail(claims.email) : null;
    if (!p.userinfoUrl || typeof accessToken !== 'string' || !accessToken) return null;
    try {
      const info = await getJson(p.userinfoUrl, { method: 'GET', headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } }, 'userinfo');
      if (info.sub !== claims.sub || info.email_verified !== true) return null;
      return cleanEmail(info.email);
    } catch {
      log?.warn?.('oidc: userinfo failed', { provider: p.name });
      return null;
    }
  }

  /**
   * The email an owner-typed sign-in email may be matched with, to link the account by itself (design §4.2 step 3):
   * the verified email, and for Google only where Google is authoritative for the address: an @gmail.com address, or a
   * Workspace account whose `hd` is the address's domain. Any other Google account (made on an outside mailbox) may
   * show past ownership only, so a reused mailbox could let its former holder in: that person connects the account
   * themselves from My devices. Zoho and Microsoft (`xms_edov`) as verifiedEmail.
   */
  async function matchableEmail(provider, claims, accessToken = null) {
    const email = await verifiedEmail(provider, claims, accessToken);
    if (!email || provider !== 'google') return email;
    const domain = email.slice(email.lastIndexOf('@') + 1);
    if (domain === 'gmail.com') return email;
    return typeof claims.hd === 'string' && claims.hd.toLowerCase() === domain ? email : null;
  }

  return { configured, begin, consume, exchange, verifyIdToken, verifiedEmail, matchableEmail, prune };
}
