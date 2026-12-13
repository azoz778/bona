/**
 * A fake OpenID Connect provider for the tests (2026-12-13 easy-staff-sign-in design §12): its own RSA keys, a JWKS,
 * an authorize step, a token endpoint and Zoho's userinfo. Nothing leaves the process: `fetchImpl` answers the
 * provider URLs from memory, and `endpoints(name)` gives the URLs to point a provider at (test-only config; the
 * production endpoints stay fixed in lib/dashboard/oidc.mjs).
 *
 * The ID token carries the REAL issuer of each provider (the code under test checks it exactly), signed with the
 * fake's key. Every way a token can be wrong is a `tamper` option on `authorize`.
 */
import crypto from 'node:crypto';

export const MS_PERSONAL_TID = '9188040d-6c67-4c5b-b112-36a304b66dad';
const ISS = {
  google: 'https://accounts.google.com',
  zoho: 'https://accounts.zoho.com',
  microsoft: `https://login.microsoftonline.com/${MS_PERSONAL_TID}/v2.0`,
};

const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

let sharedKeys = null;
/** Two RSA keys made once per test process (making one takes a moment). */
function keys() {
  if (!sharedKeys) {
    const make = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    sharedKeys = { k1: make(), k2: make(), other: make(), small: crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }) };
  }
  return sharedKeys;
}

/** A JWT signed with `key`: SHA-384 when the header says RS384, else SHA-256; `raw` replaces the signature. */
export function signJwt(header, payload, key, { raw = null } = {}) {
  const input = `${b64url(header)}.${b64url(payload)}`;
  const sig = raw ?? crypto.sign(header.alg === 'RS384' ? 'RSA-SHA384' : 'RSA-SHA256', Buffer.from(input), key).toString('base64url');
  return `${input}.${sig}`;
}

/**
 * `base`: where the fake's URLs live. The tests keep the default (answered from memory only); the local browser run
 * gives a real http://localhost port and serves the authorize page there itself, while the token, JWKS and userinfo
 * calls still go through `fetchImpl` in memory.
 */
export function createFakeOidc({ now = () => Date.now(), clientIds = {}, base = 'https://fake-idp.test' } = {}) {
  const origin = new URL(base).origin;
  const k = keys();
  const codes = new Map();
  const tokens = new Map();
  const jwksFetches = { google: 0, zoho: 0, microsoft: 0 };
  const requests = [];
  let publish = ['k1', 'k2'];
  /** Per published key, what its JWKS entry says besides the key (default use sig, alg RS256; undefined drops it). */
  const meta = new Map();
  /** Runs (and is awaited) before the userinfo answer: a test does something while the server waits. */
  let beforeUserinfo = null;

  const endpoints = (name) => ({
    authUrl: `${origin}/${name}/authorize`,
    tokenUrl: `${origin}/${name}/token`,
    jwksUrl: `${origin}/${name}/jwks`,
    userinfoUrl: `${origin}/${name}/userinfo`,
  });

  /**
   * The person picked an account at the provider. `params` is the authorize URL's query (from the redirect the code
   * under test made). Returns the code the provider would send back. `claims` are merged over the defaults;
   * `tamper`: { header, payload, kid, signWith: 'other'|'small', alg, rawSig, status, body, noIdToken, userinfo }.
   */
  function authorize({ provider, params, claims = {}, tamper = {} }) {
    const p = params instanceof URLSearchParams ? params : new URLSearchParams(params);
    const code = crypto.randomBytes(16).toString('hex');
    codes.set(code, { provider, claims, tamper, nonce: p.get('nonce'), challenge: p.get('code_challenge'), redirectUri: p.get('redirect_uri'), clientId: p.get('client_id') });
    return code;
  }

  function idTokenFor(entry) {
    const t = Math.floor(now() / 1000);
    const clientId = entry.clientId ?? clientIds[entry.provider];
    const base = {
      iss: ISS[entry.provider], aud: clientId, sub: `${entry.provider}-sub-1`, iat: t, exp: t + 3600, nonce: entry.nonce,
      ...(entry.provider === 'google' ? { azp: clientId, email: 'sara@gmail.com', email_verified: true } : {}),
      ...(entry.provider === 'zoho' ? { email: 'sara@zohomail.com', email_verified: true } : {}),
      ...(entry.provider === 'microsoft' ? { tid: MS_PERSONAL_TID, email: 'sara@outlook.com', xms_edov: true, ver: '2.0' } : {}),
    };
    const payload = { ...base, ...entry.claims, ...(entry.tamper.payload ?? {}) };
    for (const [key, v] of Object.entries(payload)) if (v === undefined) delete payload[key];
    const kid = entry.tamper.kid ?? 'k1';
    const header = { alg: entry.tamper.alg ?? 'RS256', kid, typ: 'JWT', ...(entry.tamper.header ?? {}) };
    const key = entry.tamper.signWith === 'other' ? k.other.privateKey : entry.tamper.signWith === 'small' ? k.small.privateKey
      : (k[kid] ?? k.k1).privateKey;
    return signJwt(header, payload, key, { raw: entry.tamper.rawSig ?? null });
  }

  const jwk = (name) => {
    const out = { ...(k[name] ?? k.k1).publicKey.export({ format: 'jwk' }), kid: name, use: 'sig', alg: 'RS256', ...(meta.get(name) ?? {}) };
    for (const [key, v] of Object.entries(out)) if (v === undefined) delete out[key];
    return out;
  };
  const json = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  /** Answers the fake provider's URLs like `fetch` would. */
  async function fetchImpl(url, init = {}) {
    const u = new URL(String(url));
    requests.push({ url: String(url), method: init.method ?? 'GET', redirect: init.redirect, hasSignal: Boolean(init.signal) });
    const [, name, what] = u.pathname.split('/');
    if (u.origin !== origin) throw new TypeError(`fake-oidc: no such host ${u.hostname}`);
    if (what === 'jwks') {
      jwksFetches[name] += 1;
      return json(200, { keys: publish.map(jwk) });
    }
    if (what === 'token') {
      const body = new URLSearchParams(String(init.body ?? ''));
      const entry = codes.get(body.get('code'));
      if (!entry || entry.provider !== name) return json(400, { error: 'invalid_grant' });
      codes.delete(body.get('code'));
      if (body.get('grant_type') !== 'authorization_code' || body.get('redirect_uri') !== entry.redirectUri
        || body.get('client_id') !== entry.clientId || !body.get('client_secret')) return json(400, { error: 'invalid_request' });
      const challenge = crypto.createHash('sha256').update(String(body.get('code_verifier') ?? '')).digest('base64url');
      if (challenge !== entry.challenge) return json(400, { error: 'invalid_grant', error_description: 'pkce' });
      if (entry.tamper.status) return json(entry.tamper.status, entry.tamper.body ?? { error: 'server_error' });
      if (entry.tamper.body !== undefined) return json(200, entry.tamper.body);
      const access = crypto.randomBytes(16).toString('hex');
      tokens.set(access, entry);
      return json(200, { token_type: 'Bearer', access_token: access, expires_in: 3600, ...(entry.tamper.noIdToken ? {} : { id_token: idTokenFor(entry) }) });
    }
    if (what === 'userinfo') {
      const auth = String(init.headers?.Authorization ?? init.headers?.authorization ?? '');
      const entry = tokens.get(auth.replace(/^Bearer /, ''));
      if (!entry) return json(401, { error: 'invalid_token' });
      if (beforeUserinfo) await beforeUserinfo();
      return json(200, entry.tamper.userinfo ?? { sub: `${entry.provider}-sub-1`, email: 'sara@zohomail.com', email_verified: true });
    }
    return json(404, { error: 'not_found' });
  }

  return {
    endpoints, authorize, fetchImpl, jwksFetches, requests,
    /** Which keys the JWKS publishes (a key rotation: publish a new kid). */
    publishKeys: (names) => { publish = names; },
    /** What one key's JWKS entry says: e.g. { alg: 'RS384' }, { use: 'enc' }, { alg: undefined } (no alg at all). */
    keyMeta: (name, m) => { meta.set(name, m); },
    onUserinfo: (fn) => { beforeUserinfo = fn; },
    signJwt: (header, payload, keyName = 'k1') => signJwt(header, payload, k[keyName].privateKey),
    ISS,
  };
}
