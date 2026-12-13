/**
 * Google / Zoho / Microsoft sign-in, the protocol part (2026-12-13 easy-staff-sign-in design §4, §12): state + PKCE
 * rows, the token exchange, every ID-token check, the JWKS cache, and which emails count as verified. The provider is
 * the in-memory fake (test/helpers/fake-oidc.mjs); nothing leaves the process.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDb } from '../lib/db.mjs';
import { createOidc, providersFrom, PROVIDERS, OidcError, redirectUri, canonicalIssuer } from '../lib/dashboard/oidc.mjs';
import { loadConfig, redacted } from '../lib/config.mjs';
import { createFakeOidc, MS_PERSONAL_TID } from './helpers/fake-oidc.mjs';

const NOW = 1_790_500_000_000;
const API = 'https://api.example.test';
const sha256 = (v) => crypto.createHash('sha256').update(String(v), 'utf8').digest('hex');
const CFG = {
  signin: {
    google: { clientId: 'g-client', clientSecret: 'g-secret' },
    zoho: { clientId: 'z-client', clientSecret: 'z-secret' },
    microsoft: { clientId: 'm-client', clientSecret: 'm-secret' },
  },
};

function harness({ cfg = CFG } = {}) {
  let clock = NOW;
  const db = openDb(':memory:');
  const fake = createFakeOidc({ now: () => clock });
  const logs = [];
  const log = { info: (...a) => logs.push(a), warn: (...a) => logs.push(a), error: (...a) => logs.push(a) };
  const overrides = Object.fromEntries(['google', 'zoho', 'microsoft'].map((n) => [n, fake.endpoints(n)]));
  const providers = providersFrom(cfg, overrides);
  const oidc = createOidc({ db, providers, publicApi: API, fetchImpl: fake.fetchImpl, now: () => clock, log });
  /** A whole round: begin, the provider's answer, consume, exchange. */
  async function round(provider, { claims, tamper, mode = 'signin', userId = null, returnPath = null, cookie } = {}) {
    const { state, url } = oidc.begin({ provider, mode, userId, returnPath });
    const params = new URL(url).searchParams;
    const code = fake.authorize({ provider, params, claims, tamper });
    const row = oidc.consume({ provider, state, cookieState: cookie ?? state });
    if (!row) return { row: null };
    return { row, ...(await oidc.exchange(provider, row, code)) };
  }
  return { db, fake, oidc, logs, round, tick: (ms) => { clock += ms; }, get clock() { return clock; } };
}

const codeOf = async (p) => {
  try { await p; } catch (e) { return e instanceof OidcError ? e.code : `not OidcError: ${e?.message}`; }
  return 'no error';
};

/* -------------------- config -------------------- */

test('O4-1 config: SIGNIN_<P>_CLIENT_ID + _SECRET make a provider; one missing hides it; redacted() names providers only; the secrets are not in cfg.env', () => {
  const env = {
    SIGNIN_GOOGLE_CLIENT_ID: ' g-id ', SIGNIN_GOOGLE_CLIENT_SECRET: 'g-sec-123',
    SIGNIN_ZOHO_CLIENT_ID: 'z-id',
    SIGNIN_MICROSOFT_CLIENT_SECRET: 'm-sec-456',
  };
  const cfg = loadConfig({ env, ids: {} });
  assert.deepEqual(cfg.signin.google, { clientId: 'g-id', clientSecret: 'g-sec-123' });
  assert.equal(cfg.signin.zoho, null);
  assert.equal(cfg.signin.microsoft, null);
  assert.deepEqual(redacted(cfg).signinProviders, ['google']);
  assert.doesNotMatch(JSON.stringify(redacted(cfg)), /g-sec|m-sec|g-id/);
  assert.equal('SIGNIN_GOOGLE_CLIENT_SECRET' in cfg.env, false, 'a client secret is not handed to every tool');
  assert.equal('SIGNIN_MICROSOFT_CLIENT_SECRET' in cfg.env, false);
  assert.deepEqual(Object.keys(providersFrom(cfg)), ['google']);
  assert.deepEqual(redacted(loadConfig({ env: {}, ids: {} })).signinProviders, []);
});

test('O4-2 providersFrom: endpoints are fixed in code; an override changes only the endpoints (tests and the local run)', () => {
  assert.equal(PROVIDERS.google.authUrl, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(PROVIDERS.google.tokenUrl, 'https://oauth2.googleapis.com/token');
  assert.equal(PROVIDERS.google.jwksUrl, 'https://www.googleapis.com/oauth2/v3/certs');
  assert.equal(PROVIDERS.microsoft.authUrl, 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
  assert.equal(PROVIDERS.microsoft.tokenUrl, 'https://login.microsoftonline.com/common/oauth2/v2.0/token');
  assert.equal(PROVIDERS.microsoft.jwksUrl, 'https://login.microsoftonline.com/common/discovery/v2.0/keys');
  assert.equal(PROVIDERS.zoho.authUrl, 'https://accounts.zoho.com/oauth/v2/auth');
  assert.equal(PROVIDERS.zoho.tokenUrl, 'https://accounts.zoho.com/oauth/v2/token');
  assert.equal(PROVIDERS.zoho.jwksUrl, 'https://accounts.zoho.com/oauth/v2/keys');
  assert.equal(PROVIDERS.zoho.userinfoUrl, 'https://accounts.zoho.com/oauth/v2/userinfo');
  const p = providersFrom(CFG, { google: { authUrl: 'http://localhost:1/a', clientId: 'evil', label: 'x' } });
  assert.equal(p.google.authUrl, 'http://localhost:1/a');
  assert.equal(p.google.clientId, 'g-client', 'an override never changes the client');
  assert.equal(p.google.label, 'Google');
  assert.equal(p.zoho.authUrl, PROVIDERS.zoho.authUrl);
  assert.equal(redirectUri(API, 'zoho'), `${API}/dashboard/login/oauth/zoho/callback`);
});

/* -------------------- begin / consume -------------------- */

test('O4-3 begin: the redirect asks for a code with state, nonce and an S256 challenge; only hashes and the verifier are stored', () => {
  const h = harness();
  const { state, url } = h.oidc.begin({ provider: 'google', mode: 'signin', returnPath: '/dashboard/leads' });
  const u = new URL(url);
  const q = u.searchParams;
  assert.equal(`${u.origin}${u.pathname}`, h.fake.endpoints('google').authUrl);
  assert.equal(q.get('response_type'), 'code');
  assert.equal(q.get('client_id'), 'g-client');
  assert.equal(q.get('redirect_uri'), `${API}/dashboard/login/oauth/google/callback`);
  assert.equal(q.get('scope'), 'openid email profile');
  assert.equal(q.get('state'), state);
  assert.match(state, /^[A-Za-z0-9_-]{43}$/);
  assert.match(q.get('nonce'), /^[A-Za-z0-9_-]{43}$/);
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.equal(q.get('prompt'), 'select_account');
  const row = h.db.db.prepare('SELECT * FROM oauth_states').get();
  assert.equal(row.state_hash, sha256(state));
  assert.equal(crypto.createHash('sha256').update(row.verifier).digest('base64url'), q.get('code_challenge'));
  assert.deepEqual([row.provider, row.mode, row.user_id, row.return_path, row.expires, row.used], ['google', 'signin', null, '/dashboard/leads', NOW + 600_000, 0]);
  assert.equal(new URL(h.oidc.begin({ provider: 'zoho', mode: 'signin' }).url).searchParams.has('prompt'), false, 'Zoho has no account picker prompt');
  assert.equal(new URL(h.oidc.begin({ provider: 'zoho', mode: 'signin' }).url).searchParams.get('scope'), 'openid,email,profile', 'Zoho: commas, as its docs say');
  assert.equal(new URL(h.oidc.begin({ provider: 'microsoft', mode: 'signin' }).url).searchParams.get('scope'), 'openid email profile');
  assert.equal(new URL(h.oidc.begin({ provider: 'microsoft', mode: 'signin' }).url).searchParams.get('prompt'), 'select_account');
  assert.throws(() => h.oidc.begin({ provider: 'apple', mode: 'signin' }), OidcError);
  assert.throws(() => h.oidc.begin({ provider: 'google', mode: 'admin' }), OidcError);
  assert.throws(() => h.oidc.begin({ provider: 'google', mode: 'link' }), OidcError, 'a link needs the person');
  h.db.close();
});

test('O4-4 consume: the state must match the cookie and a live, unused row of that provider; once', () => {
  const h = harness();
  const { state } = h.oidc.begin({ provider: 'google', mode: 'signin' });
  const other = h.oidc.begin({ provider: 'google', mode: 'signin' }).state;
  assert.equal(h.oidc.consume({ provider: 'google', state, cookieState: other }), null, 'not this browser');
  assert.equal(h.oidc.consume({ provider: 'google', state, cookieState: null }), null);
  assert.equal(h.oidc.consume({ provider: 'zoho', state, cookieState: state }), null, 'another provider');
  assert.equal(h.oidc.consume({ provider: 'google', state: 'x', cookieState: 'x' }), null);
  const row = h.oidc.consume({ provider: 'google', state, cookieState: state });
  assert.equal(row.mode, 'signin');
  assert.equal(h.oidc.consume({ provider: 'google', state, cookieState: state }), null, 'once');
  h.tick(600_001);
  assert.equal(h.oidc.consume({ provider: 'google', state: other, cookieState: other }), null, 'expired');
  h.oidc.prune(h.clock);
  assert.equal(h.db.db.prepare('SELECT COUNT(*) AS n FROM oauth_states').get().n, 0);
  h.db.close();
});

/* -------------------- the ID token -------------------- */

test('O4-5 a good Google round: the claims come back, the code is swapped with the verifier and the secret, nothing secret is logged', async () => {
  const h = harness();
  const { claims, accessToken, row } = await h.round('google');
  assert.equal(claims.sub, 'google-sub-1');
  assert.equal(claims.iss, 'https://accounts.google.com');
  assert.equal(typeof accessToken, 'string');
  assert.equal(row.provider, 'google');
  const tokenCall = h.fake.requests.find((r) => r.url.endsWith('/google/token'));
  assert.deepEqual([tokenCall.method, tokenCall.redirect, tokenCall.hasSignal], ['POST', 'error', true]);
  assert.ok(h.fake.requests.filter((r) => r.url.endsWith('/jwks')).every((r) => r.redirect === 'error' && r.hasSignal));
  assert.doesNotMatch(JSON.stringify(h.logs), /g-secret|google-sub-1|sara@/);
  h.db.close();
});

test('O4-6 Google iss may also be the bare host (given back as https://accounts.google.com, one identity key); anything else is refused', async () => {
  const h = harness();
  assert.equal((await h.round('google', { claims: { iss: 'accounts.google.com' } })).claims.iss, 'https://accounts.google.com');
  assert.equal((await h.round('google')).claims.iss, 'https://accounts.google.com');
  assert.equal(await codeOf(h.round('google', { claims: { iss: 'https://evil.example' } })), 'iss');
  assert.equal(await codeOf(h.round('zoho', { claims: { iss: 'https://accounts.zoho.eu' } })), 'iss', 'another Zoho data centre');
  h.db.close();
});

test('O4-7 aud, azp, exp, iat, nonce and sub are checked', async () => {
  const h = harness();
  assert.equal(await codeOf(h.round('google', { claims: { aud: 'other-client' } })), 'aud');
  assert.equal(await codeOf(h.round('google', { claims: { aud: ['g-client', 'other-client'] } })), 'aud');
  assert.equal((await h.round('google', { claims: { aud: ['g-client'] } })).claims.sub, 'google-sub-1', 'an array with only ours is fine');
  assert.equal(await codeOf(h.round('google', { claims: { azp: 'other-client' } })), 'azp');
  const t = Math.floor(NOW / 1000);
  assert.equal(await codeOf(h.round('google', { claims: { exp: t - 61 } })), 'exp');
  assert.equal((await h.round('google', { claims: { exp: t - 59 } })).claims.sub, 'google-sub-1', '60 s of clock skew');
  assert.equal(await codeOf(h.round('google', { claims: { exp: undefined } })), 'exp');
  assert.equal(await codeOf(h.round('google', { claims: { iat: t + 61 } })), 'iat');
  assert.equal(await codeOf(h.round('google', { claims: { nonce: 'not-the-nonce' } })), 'nonce');
  assert.equal(await codeOf(h.round('google', { claims: { nonce: undefined } })), 'nonce');
  assert.equal(await codeOf(h.round('google', { claims: { sub: '' } })), 'sub');
  h.db.close();
});

test('O4-8 only RS256: none, HS256 and RS384 are refused; a bad signature or another key is refused', async () => {
  const h = harness();
  assert.equal(await codeOf(h.round('google', { tamper: { alg: 'none', rawSig: '' } })), 'alg');
  assert.equal(await codeOf(h.round('google', { tamper: { alg: 'HS256', rawSig: crypto.createHmac('sha256', 'x').update('y').digest('base64url') } })), 'alg');
  assert.equal(await codeOf(h.round('google', { tamper: { alg: 'RS384' } })), 'alg');
  assert.equal(await codeOf(h.round('google', { tamper: { signWith: 'other' } })), 'signature');
  assert.equal(await codeOf(h.round('google', { tamper: { rawSig: 'AAAA' } })), 'signature');
  assert.equal(await codeOf(h.oidc.verifyIdToken('google', 'not.a.jwt', { nonce: 'n' })), 'id_token');
  assert.equal(await codeOf(h.oidc.verifyIdToken('google', 'abc', { nonce: 'n' })), 'id_token');
  h.db.close();
});

test('O4-9 JWKS: cached an hour; an unknown kid refetches once, and not again within a minute; small RSA keys are not used', async () => {
  const h = harness();
  await h.round('google');
  await h.round('google', { tamper: { kid: 'k2' } });
  assert.equal(h.fake.jwksFetches.google, 1, 'one fetch serves both keys');
  // A new key the cache has not seen: exactly one refetch.
  h.fake.publishKeys(['k1', 'k2', 'other']);
  h.tick(61_000);
  assert.equal((await h.round('google', { tamper: { kid: 'other', signWith: 'other' } })).claims.sub, 'google-sub-1');
  assert.equal(h.fake.jwksFetches.google, 2);
  // An unknown kid twice within the minute: one refetch, then none.
  h.tick(61_000);
  assert.equal(await codeOf(h.round('google', { tamper: { kid: 'nope' } })), 'kid');
  assert.equal(await codeOf(h.round('google', { tamper: { kid: 'nope' } })), 'kid');
  assert.equal(h.fake.jwksFetches.google, 3);
  h.tick(3_600_001);
  await h.round('google');
  assert.equal(h.fake.jwksFetches.google, 4, 'after an hour the cache is fetched again');
  // A 1024-bit key in the JWKS is never trusted.
  h.fake.publishKeys(['small']);
  h.tick(3_600_001);
  assert.equal(await codeOf(h.round('google', { tamper: { kid: 'small', signWith: 'small' } })), 'kid');
  h.db.close();
});

test('O4-10 the token endpoint: not 200, not JSON, or no id_token is a token error', async () => {
  const h = harness();
  assert.equal(await codeOf(h.round('google', { tamper: { status: 500 } })), 'token');
  assert.equal(await codeOf(h.round('google', { tamper: { body: 'not json' } })), 'token');
  assert.equal(await codeOf(h.round('google', { tamper: { noIdToken: true } })), 'token');
  // A code the provider does not know (replayed): its 400 is a token error too.
  const { state, url } = h.oidc.begin({ provider: 'google', mode: 'signin' });
  h.fake.authorize({ provider: 'google', params: new URL(url).searchParams });
  const row = h.oidc.consume({ provider: 'google', state, cookieState: state });
  assert.equal(await codeOf(h.oidc.exchange('google', row, 'made-up-code')), 'token');
  h.db.close();
});

test('O4-11 Microsoft: iss carries the token\'s own tenant GUID; anything else is refused', async () => {
  const h = harness();
  const ok = await h.round('microsoft');
  assert.equal(ok.claims.iss, `https://login.microsoftonline.com/${MS_PERSONAL_TID}/v2.0`);
  const otherTid = '72f988bf-86f1-41af-91ab-2d7cd011db47';
  assert.equal(await codeOf(h.round('microsoft', { claims: { tid: otherTid } })), 'iss', 'iss of one tenant, tid of another');
  assert.equal((await h.round('microsoft', { claims: { tid: otherTid, iss: `https://login.microsoftonline.com/${otherTid}/v2.0` } })).claims.tid, otherTid);
  assert.equal(await codeOf(h.round('microsoft', { claims: { tid: 'common', iss: 'https://login.microsoftonline.com/common/v2.0' } })), 'iss', 'GUID only');
  assert.equal(await codeOf(h.round('microsoft', { claims: { tid: undefined } })), 'iss');
  h.db.close();
});

/* -------------------- verified emails -------------------- */

test('O4-12 Google: email_verified exactly true; false or missing is no email', async () => {
  const h = harness();
  const v = async (claims) => { const r = await h.round('google', { claims }); return h.oidc.verifiedEmail('google', r.claims, r.accessToken); };
  assert.equal(await v({ email: 'Sara@Gmail.com', email_verified: true }), 'sara@gmail.com');
  assert.equal(await v({ email_verified: false }), null);
  assert.equal(await v({ email_verified: 'true' }), null);
  assert.equal(await v({ email_verified: undefined }), null);
  assert.equal(await v({ email: undefined }), null);
  h.db.close();
});

test('O4-13 Zoho: the claim when present; without it, userinfo (same sub, verified) decides', async () => {
  const h = harness();
  const v = async (o) => { const r = await h.round('zoho', o); return h.oidc.verifiedEmail('zoho', r.claims, r.accessToken); };
  assert.equal(await v({ claims: { email_verified: true } }), 'sara@zohomail.com');
  assert.equal(await v({ claims: { email_verified: false } }), null, 'a false claim is final');
  const before = h.fake.requests.filter((r) => r.url.endsWith('/userinfo')).length;
  assert.equal(await v({ claims: { email_verified: undefined } }), 'sara@zohomail.com');
  assert.equal(h.fake.requests.filter((r) => r.url.endsWith('/userinfo')).length, before + 1);
  assert.equal(await v({ claims: { email_verified: undefined }, tamper: { userinfo: { sub: 'someone-else', email: 'x@y.com', email_verified: true } } }), null, 'another sub');
  assert.equal(await v({ claims: { email_verified: undefined }, tamper: { userinfo: { sub: 'zoho-sub-1', email: 'x@y.com' } } }), null, 'no claim there either = not verified');
  assert.equal(await v({ claims: { email_verified: undefined }, tamper: { userinfo: { sub: 'zoho-sub-1', email: 'x@y.com', email_verified: 'true' } } }), null);
  h.db.close();
});

test('O4-14 Microsoft: only with xms_edov true', async () => {
  const h = harness();
  const v = async (claims) => { const r = await h.round('microsoft', { claims }); return h.oidc.verifiedEmail('microsoft', r.claims, r.accessToken); };
  assert.equal(await v({ xms_edov: true }), 'sara@outlook.com');
  assert.equal(await v({ xms_edov: undefined }), null);
  assert.equal(await v({ xms_edov: false }), null);
  assert.equal(await v({ xms_edov: true, email: 'not an email' }), null);
  h.db.close();
});

/* ---------------- Zoho's own token shape (ZOHO-NOTES 13 Dec 2026); Google and Microsoft unchanged ---------------- */

test('O4-15 Zoho: iss bare or https (one form back); key id in kid, else key_id; neither is refused', async () => {
  const h = harness();
  assert.equal((await h.round('zoho')).claims.iss, 'https://accounts.zoho.com');
  assert.equal((await h.round('zoho', { claims: { iss: 'accounts.zoho.com' } })).claims.iss, 'https://accounts.zoho.com');
  assert.equal((await h.round('zoho', { tamper: { header: { kid: undefined, key_id: 'k2' }, kid: 'k2' } })).claims.sub, 'zoho-sub-1', 'key_id');
  assert.equal(await codeOf(h.round('zoho', { tamper: { header: { kid: undefined } } })), 'kid', 'no key id at all');
  assert.equal(await codeOf(h.round('zoho', { claims: { iss: 'http://accounts.zoho.com' } })), 'iss');
  // Google and Microsoft read only kid.
  assert.equal(await codeOf(h.round('google', { tamper: { header: { kid: undefined, key_id: 'k1' } } })), 'kid');
  assert.equal(await codeOf(h.round('microsoft', { tamper: { header: { kid: undefined, key_id: 'k1' } } })), 'kid');
  assert.deepEqual(['google', 'zoho', 'microsoft'].map((p) => canonicalIssuer(p, p === 'microsoft' ? 'https://login.microsoftonline.com/x/v2.0' : `accounts.${p}.com`)),
    ['https://accounts.google.com', 'https://accounts.zoho.com', 'https://login.microsoftonline.com/x/v2.0']);
  h.db.close();
});

test('O4-16 Zoho: RS256 or RS384, and a key that names its alg signs only with it; Google and Microsoft stay RS256', async () => {
  const h = harness();
  assert.equal(await codeOf(h.round('zoho', { tamper: { alg: 'RS384' } })), 'alg', 'the default keys say RS256');
  h.fake.keyMeta('k1', { alg: undefined });
  h.tick(3_600_001);
  assert.equal((await h.round('zoho', { tamper: { alg: 'RS384' } })).claims.sub, 'zoho-sub-1', 'RS384 with a key that names no alg');
  assert.equal((await h.round('zoho')).claims.sub, 'zoho-sub-1', 'RS256 with the same key');
  h.fake.keyMeta('k1', { alg: 'RS384' });
  h.fake.keyMeta('k2', { alg: 'RS256' });
  h.tick(3_600_001);
  assert.equal((await h.round('zoho', { tamper: { alg: 'RS384' } })).claims.sub, 'zoho-sub-1', 'an RS384 key, an RS384 token');
  assert.equal(await codeOf(h.round('zoho', { tamper: { alg: 'RS256' } })), 'alg', 'an RS384 key never checks an RS256 token');
  assert.equal(await codeOf(h.round('zoho', { tamper: { alg: 'RS384', kid: 'k2' } })), 'alg', 'an RS256 key never checks an RS384 token');
  assert.equal(await codeOf(h.round('zoho', { tamper: { alg: 'RS512' } })), 'alg');
  assert.equal(await codeOf(h.round('zoho', { tamper: { alg: 'HS256', rawSig: 'AAAA' } })), 'alg');
  assert.equal(await codeOf(h.round('google', { tamper: { alg: 'RS384', kid: 'k1' } })), 'alg');
  assert.equal(await codeOf(h.round('microsoft', { tamper: { alg: 'RS384', kid: 'k1' } })), 'alg');
  // A Google key whose JWKS entry says RS384 is not loaded at all.
  assert.equal(await codeOf(h.round('google', { tamper: { kid: 'k1' } })), 'kid');
  h.db.close();
});

test('O4-17 Zoho: only keys for signing (use absent or sig); an enc key is never used', async () => {
  const h = harness();
  h.fake.keyMeta('k1', { use: 'enc' });
  h.fake.keyMeta('k2', { use: undefined, alg: undefined });
  assert.equal(await codeOf(h.round('zoho', { tamper: { kid: 'k1' } })), 'kid');
  assert.equal((await h.round('zoho', { tamper: { kid: 'k2' } })).claims.sub, 'zoho-sub-1', 'no use, no alg: a signing key');
  h.db.close();
});

test('O4-18 nonce: Zoho checks one it sends and accepts none; Google and Microsoft require it', async () => {
  const h = harness();
  const zoho = await h.round('zoho', { claims: { nonce: undefined } });
  assert.equal(zoho.claims.sub, 'zoho-sub-1', 'no nonce claim from Zoho');
  assert.equal(await codeOf(h.round('zoho', { claims: { nonce: 'not-the-nonce' } })), 'nonce');
  assert.equal(await codeOf(h.round('zoho', { claims: { nonce: '' } })), 'nonce', 'an empty nonce is a nonce, and wrong');
  assert.equal(await codeOf(h.round('google', { claims: { nonce: undefined } })), 'nonce');
  assert.equal(await codeOf(h.round('microsoft', { claims: { nonce: undefined } })), 'nonce');
  h.db.close();
});

test('O4-19 the email an owner-typed sign-in email may match: Google only for @gmail.com or a Workspace hd equal to the domain; Zoho and Microsoft as verified', async () => {
  const h = harness();
  const m = async (provider, claims) => { const r = await h.round(provider, { claims }); return h.oidc.matchableEmail(provider, r.claims, r.accessToken); };
  assert.equal(await m('google', { email: 'Sara@Gmail.com' }), 'sara@gmail.com');
  assert.equal(await m('google', { email: 'sara@office.example' }), null, 'a Google account on an outside mailbox');
  assert.equal(await m('google', { email: 'sara@office.example', hd: 'office.example' }), 'sara@office.example', 'Workspace for that domain');
  assert.equal(await m('google', { email: 'sara@office.example', hd: 'Office.Example' }), 'sara@office.example');
  assert.equal(await m('google', { email: 'sara@office.example', hd: 'other.example' }), null, 'another Workspace');
  assert.equal(await m('google', { email: 'sara@office.example', hd: ' office.example' }), null, 'hd exactly the domain (case aside)');
  assert.equal(await m('google', { email: 'sara@gmail.com.evil.example' }), null);
  assert.equal(await m('google', { email: 'sara@gmail.com', email_verified: false }), null, 'still verified first');
  // verifiedEmail itself (what My devices shows) is unchanged.
  const r = await h.round('google', { claims: { email: 'sara@office.example' } });
  assert.equal(await h.oidc.verifiedEmail('google', r.claims, r.accessToken), 'sara@office.example');
  assert.equal(await m('zoho', { email: 'sara@office.example' }), 'sara@office.example');
  assert.equal(await m('microsoft', { email: 'sara@office.example' }), 'sara@office.example');
  assert.equal(await m('microsoft', { email: 'sara@office.example', xms_edov: false }), null);
  h.db.close();
});

test('O4-20 Microsoft: a JWKS key that names its issuer checks only tokens of that issuer ({tenantid} = the token\'s tid); a key without one any tenant', async () => {
  const h = harness();
  const otherTid = '72f988bf-86f1-41af-91ab-2d7cd011db47';
  const issOf = (tid) => `https://login.microsoftonline.com/${tid}/v2.0`;
  h.fake.keyMeta('k1', { issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0' });
  h.fake.keyMeta('k2', { issuer: issOf(MS_PERSONAL_TID) });
  assert.equal((await h.round('microsoft')).claims.tid, MS_PERSONAL_TID, 'the {tenantid} template, any tenant');
  assert.equal((await h.round('microsoft', { claims: { tid: otherTid, iss: issOf(otherTid) } })).claims.tid, otherTid);
  assert.equal((await h.round('microsoft', { tamper: { kid: 'k2', signWith: 'k2' } })).claims.tid, MS_PERSONAL_TID, 'its own tenant');
  assert.equal(await codeOf(h.round('microsoft', { tamper: { kid: 'k2', signWith: 'k2' }, claims: { tid: otherTid, iss: issOf(otherTid) } })), 'iss', 'a tenant key, another tenant\'s token');
  // Google keys are not checked this way.
  assert.equal((await h.round('google', { tamper: { kid: 'k2', signWith: 'k2' } })).claims.sub, 'google-sub-1');
  h.db.close();
});
