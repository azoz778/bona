/**
 * HTTP for the easy staff sign-in (2026-12-13 easy-staff-sign-in design §4-§9), kept out of routes.mjs, which only
 * wires it: routes.mjs hands in its response and gate helpers (`kit`), sends the paths below here, and calls
 * `deviceFor` + `afterSignIn` on every way in it owns (code, link, wait, passkey).
 *
 * - Every way in: the browser's device (`bona_dev`, devices.mjs) goes into the session row; after the session has
 *   committed, `afterSignIn` writes the history row and, for a device new to a person who had another, sends the
 *   WhatsApp alert from Bona's number (`sendAlert`, the code sender's kind) after the response. A send that fails is
 *   logged and never fails the sign-in.
 * - `/dashboard/login/alert/<token>[/all]`: the alert link. A GET reads only; a POST (our origin + the write marker)
 *   signs that session out, then, within ten minutes, every session of that person.
 * - `/dashboard/login/oauth/<provider>/start|callback` (§4): Continue with Google / Zoho / Microsoft, and "Connect"
 *   from My devices (`?mode=link`). A provider without both its client id and secret is 404 here and has no button.
 *   The state rides an HttpOnly `bona_oauth` cookie (SameSite=Lax: the callback is a top-level GET from the
 *   provider) on its own path, and must match a live, unused row (oidc.mjs). Who it is: a linked account, else (link
 *   mode) the signed-in person, else a verified email the owner typed, else nobody ("not on the team"; audited by
 *   provider only).
 * - `/dashboard/login/qr/…` (§5): the PC's login page asks for a QR (`new`, JSON + the X-Bona-Dash header) and polls
 *   (`wait`) with the HttpOnly `bona_qr` poll cookie; the phone opens `qr/<token>` (signed in: Approve / Cancel, both
 *   POST with our origin + the marker + the session). The approved PC gets a session for the approver (method qr).
 *
 * - `/dashboard/account` (§8, every person) and its writes under `/v1/admin/account/…` (behind routes.mjs handleAdmin's
 *   gates: signed in, our origin, the marker, the person read again after the body): sign out one of my sessions, all
 *   others, remove a linked account (only my own; an owner anyone's, from the People tab).
 *
 * Token paths are never logged (`maskPath`) and are sent with `Referrer-Policy: strict-origin` like the sign-in link.
 */
import { tokenHash } from '../db.mjs';
import { createLimiter } from '../ratelimit.mjs';
import { ipBucket, sendErrorLabel, parseCookies } from './auth.mjs';
import { createAccounts, cleanEmail } from './accounts.mjs';
import { createOidc, providersFrom, OidcError, canonicalIssuer } from './oidc.mjs';
import { createQrLogins, QR_TTL_MS } from './qr-login.mjs';
import { qrDataUrl } from './qrcode.mjs';
import {
  createDevices, deviceLabel, readDevice, deviceCookieValue, newDeviceValue, deviceHash, alertMessage,
} from './devices.mjs';
import { createSigninLog } from './signin-log.mjs';
import { createSessions } from './sessions.mjs';
import { messagePage } from './render.mjs';
import {
  alertPage, alertDonePage, alertAllPage, alertAllDonePage, alertGonePage, limitedPage, oauthPage,
  qrSignInFirstPage, qrApprovePage, qrDonePage, qrCancelledPage, qrGonePage, accountPage, signoutEverywherePage,
} from './render-signin.mjs';

const ALERT_PATH = /^\/dashboard\/login\/alert\/([^/]+)(\/all)?$/;
const OAUTH_PATH = /^\/dashboard\/login\/oauth\/([a-z]{1,20})\/(start|callback)$/;
export const OAUTH_COOKIE = 'bona_oauth';
const OAUTH_ATTRS = 'HttpOnly; Secure; SameSite=Lax; Path=/dashboard/login/oauth';
const ZOHO_ACCOUNTS = 'https://accounts.zoho.com';
const QR_PATH = /^\/dashboard\/login\/qr\/([^/]+)(?:\/(approve|cancel))?$/;
export const QR_COOKIE = 'bona_qr';
const QR_ATTRS = 'HttpOnly; Secure; SameSite=Lax; Path=/dashboard/login';
const isJsonType = (ct) => /^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i.test(String(ct ?? '').trim());
const LINK_HEADERS = { 'Referrer-Policy': 'strict-origin' };
const TEN_MIN = 10 * 60_000;

/** What a log line says for an address that holds a token. */
export function maskPath(p) {
  if (typeof p !== 'string') return p;
  if (p.startsWith('/dashboard/login/alert/')) return p.endsWith('/all') ? '/dashboard/login/alert/:token/all' : '/dashboard/login/alert/:token';
  const qr = QR_PATH.exec(p);
  if (qr && qr[1] !== 'new' && qr[1] !== 'wait') return `/dashboard/login/qr/:token${qr[2] ? `/${qr[2]}` : ''}`;
  return p;
}

/** The result a refused code sign-in is in the history as (auth.mjs `verify` errors); null = no row. */
export function codeResult(error) {
  if (error === 'bad_code') return 'wrong_code';
  if (error === 'attempts') return 'refused';
  if (error === 'expired' || error === 'used') return 'expired';
  return null;
}

/**
 * The base the alert link is written on: this API's public address, https only (a localhost address is allowed for a
 * local run), else null and no alert link is ever sent.
 */
export function siteFor(publicApi) {
  try {
    const u = new URL(publicApi);
    if (u.protocol === 'https:' && u.hostname) return u.origin;
    if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return u.origin;
  } catch { /* none */ }
  return null;
}

/**
 * @param {object} o
 * @param {object} o.kit  routes.mjs helpers: sendHtml, sendJson, redirect, addSetCookie, sameOrigin, hasMarker, fieldsOf,
 *                        refuseBody
 */
export function createSigninRoutes({
  db, cfg = {}, team, audit = null, authenticator = null, passkeyStore = null, alerts = null, sendAlert = null,
  fetchImpl = globalThis.fetch, oidcProviders = null, log = () => {}, now = () => Date.now(), kit,
} = {}) {
  if (!kit) throw new TypeError('createSigninRoutes needs the route kit');
  // Each store is made on its first use, like routes.mjs's passkeyStore: routes built without a store (tests of other
  // pages) still start, and a sign-in path without one fails loudly then (each factory's own TypeError).
  const lazy = (make) => {
    let made = null;
    return new Proxy({}, { get: (_, key) => (made ??= make())[key] });
  };
  const devices = lazy(() => createDevices({ db, now }));
  const history = lazy(() => createSigninLog({ db, now }));
  const accounts = lazy(() => createAccounts({ db, team, now }));
  const sessions = lazy(() => createSessions({ db, now }));
  // Production: the providers config switches on (lib/config.mjs cfg.signin), at their fixed endpoints. Tests and the
  // local run hand in their own table (oidc.mjs providersFrom with endpoint overrides).
  const providers = oidcProviders ?? providersFrom(cfg);
  const oidc = lazy(() => createOidc({ db, providers, publicApi: cfg.publicApi, fetchImpl, now, log: { warn: (msg, o) => log({ level: 'warn', evt: 'dash.oidc', ...o }) } }));
  const site = siteFor(cfg.publicApi);
  const limiters = {
    alert: createLimiter({ capacity: 20, perMs: TEN_MIN, now }),
    oauth: createLimiter({ capacity: 20, perMs: TEN_MIN, now }),
    // QR sign-in (design §5): a login page makes a new QR every 2 minutes and polls every 2 s.
    qrNew: createLimiter({ capacity: 30, perMs: TEN_MIN, now }),
    qrWait: createLimiter({ capacity: 400, perMs: TEN_MIN, now }),
    qrApprove: createLimiter({ capacity: 20, perMs: TEN_MIN, now }),
  };
  const qr = lazy(() => createQrLogins({ db, team, now }));
  const inFlight = new Set();
  /** Resolves once every alert send and late history row started so far has finished. Tests and shutdown use it. */
  const flush = () => Promise.all([...inFlight]);

  /* -------------------- devices and the history -------------------- */

  /** Give a browser that has no device cookie one (the login page). */
  function ensureDevice(req, res) {
    if (!readDevice(req)) kit.addSetCookie(res, deviceCookieValue(newDeviceValue()));
  }

  /**
   * This browser's device for a sign-in: its cookie's hash and a plain label. A browser without the cookie gets a new
   * value here, set by `afterSignIn` only once the sign-in worked: a refused try answers with exactly the cookies it
   * did before (the same for a member and a stranger).
   */
  function deviceFor(req) {
    const had = readDevice(req);
    const raw = had ?? newDeviceValue();
    return { hash: deviceHash(raw), label: deviceLabel(req?.headers?.['user-agent']), fresh: had ? null : raw };
  }

  /** A history row; a failure to write one is logged and never fails the request. */
  function remember(row) {
    try {
      history.record(row);
    } catch (err) {
      log({ level: 'warn', evt: 'dash.signin_log_failed', error: err?.name ?? 'Error' });
    }
  }

  /**
   * A refused try of a known person (a decoy or an unknown try has no person and writes no row). `later`: the row is
   * written after the response has gone, so a member's refused code answers as fast as a stranger's, which writes
   * nothing (the write's time would otherwise tell the two apart).
   */
  function recordFailure({ userId = null, method, result, label = null }, { later = false } = {}) {
    if (!result || ((typeof userId !== 'string' || !userId) && result !== 'not_on_team')) return;
    if (!later) {
      remember({ userId, method, result, label });
      return;
    }
    const job = new Promise((resolve) => setImmediate(resolve)).then(() => remember({ userId, method, result, label }));
    const tracked = job.finally(() => inFlight.delete(tracked));
    inFlight.add(tracked);
  }

  function sendLater(user, label, token) {
    const at = now();
    const send = typeof sendAlert === 'function' ? sendAlert : null;
    const job = new Promise((resolve) => setImmediate(resolve)).then(async () => {
      if (!site || !send) {
        log({ level: 'warn', evt: 'dash.alert_not_sent', reason: site ? 'no_sender' : 'no_site' });
        return;
      }
      if (typeof user.wa_jid !== 'string' || !user.wa_jid) {
        log({ level: 'warn', evt: 'dash.alert_no_number', role: user.role });
        return;
      }
      try {
        const out = await send({
          jid: user.wa_jid, text: alertMessage({ label, at, link: `${site}/dashboard/login/alert/${token}` }),
          kind: 'code', bypassSwitch: user.role === 'owner',
        });
        if (out?.ok) log({ evt: 'dash.alert_sent', role: user.role });
        else log({ level: 'error', evt: 'dash.alert_send_failed', reason: sendErrorLabel(out?.error) });
      } catch (err) {
        log({ level: 'error', evt: 'dash.alert_send_failed', reason: sendErrorLabel(err?.code) });
      }
    });
    const tracked = job.finally(() => inFlight.delete(tracked));
    inFlight.add(tracked);
  }

  /**
   * Called once a session has committed, by every way in: the history row, the device remembered, and for a device
   * new to a person who had another, the alert after the response.
   */
  function afterSignIn({ res = null, user, method, device = null, token = null }) {
    if (!user?.user_id) return;
    if (res && device?.fresh) kit.addSetCookie(res, deviceCookieValue(device.fresh));
    remember({ userId: user.user_id, method, result: 'ok', label: device?.label ?? null });
    let alert = null;
    try {
      ({ alert } = devices.noteSignIn({
        userId: user.user_id, deviceHash: device?.hash ?? null, label: device?.label ?? null,
        sessionHash: typeof token === 'string' && token ? tokenHash(token) : null,
      }));
    } catch (err) {
      log({ level: 'warn', evt: 'dash.device_note_failed', error: err?.name ?? 'Error' });
    }
    if (alert) sendLater(user, device?.label ?? 'A browser', alert.token);
  }

  /* -------------------- the alert link (§7) -------------------- */

  async function alertRoute({ req, res, ip, token, all }) {
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (!read && req.method !== 'POST') return kit.sendJson(res, 405, { error: 'method_not_allowed' }, LINK_HEADERS);
    const shown = all ? '/dashboard/login/alert/:token/all' : '/dashboard/login/alert/:token';
    const forbidden = () => kit.redirect(res, '/dashboard/login?error=forbidden', 303, LINK_HEADERS);
    if (!read && !kit.sameOrigin(req)) {
      log({ level: 'warn', evt: 'dash.origin_rejected', path: shown, ip });
      return forbidden();
    }
    if (!limiters.alert.take(`dashalert:${ipBucket(ip)}`).ok) return kit.sendHtml(res, 429, limitedPage(), { ...LINK_HEADERS, 'Retry-After': '60' });
    const self = `/dashboard/login/alert/${token}`;
    const page = (st) => {
      if (st.state === 'live') return alertPage({ action: self, label: st.label, at: st.at });
      if (st.state === 'all') return alertAllPage({ allAction: `${self}/all` });
      return alertGonePage();
    };
    if (read) return kit.sendHtml(res, 200, page(devices.alertState(token)), LINK_HEADERS);

    const parsed = await kit.fieldsOf(req);
    if (!parsed.ok) return kit.refuseBody(req, res, parsed);
    if (!kit.hasMarker(req, parsed.fields)) {
      log({ level: 'warn', evt: 'dash.marker_missing', path: shown, ip });
      return forbidden();
    }
    const out = all ? devices.alertSignOutAll(token) : devices.alertSignOut(token);
    if (!out.ok) return kit.sendHtml(res, 200, page(devices.alertState(token)), LINK_HEADERS);
    for (const h of out.ended) alerts?.forgetSession?.(h);
    audit?.record({ userId: out.userId, action: 'alert_signout', target: out.userId, meta: { signedOut: out.signedOut, all } });
    remember({ userId: out.userId, method: 'alert', result: 'alert_signout', label: out.label });
    log({ evt: 'dash.alert_signout', all, signedOut: out.signedOut });
    return kit.sendHtml(res, 200, all ? alertAllDonePage() : alertDonePage({ allAction: `${self}/all` }), LINK_HEADERS);
  }

  /* -------------------- Google / Zoho / Microsoft (§4) -------------------- */

  /** The login page's buttons: the configured providers, each carrying the page's return-to. */
  function loginProviders(next = null) {
    const q = next ? `?next=${encodeURIComponent(next)}` : '';
    return Object.values(providers).map((p) => ({ name: p.name, label: p.label, href: `/dashboard/login/oauth/${p.name}/start${q}` }));
  }

  const clearOauthCookie = (res) => kit.addSetCookie(res, `${OAUTH_COOKIE}=; ${OAUTH_ATTRS}; Max-Age=0`);
  const oauthAnswer = (res, status, kind) => kit.sendHtml(res, status, oauthPage(kind), LINK_HEADERS);

  /** `GET …/oauth/<provider>/start[?mode=link][&next=…]`: a new state, its cookie, and off to the provider. */
  function oauthStart({ req, res, url, provider }) {
    const mode = url.searchParams.get('mode') === 'link' ? 'link' : 'signin';
    let userId = null;
    if (mode === 'link') {
      const me = kit.currentUser(req);
      if (!me) return kit.redirect(res, '/dashboard/login', 302);
      userId = me.user_id;
    }
    const returnPath = mode === 'link' ? '/dashboard/account' : kit.loginNext(url.searchParams.get('next'));
    const { state, url: to } = oidc.begin({ provider, mode, userId, returnPath });
    kit.addSetCookie(res, `${OAUTH_COOKIE}=${state}; ${OAUTH_ATTRS}; Max-Age=600`);
    return kit.redirect(res, to, 302, LINK_HEADERS);
  }

  /** The email the account showed, for My devices: the verified one, else a plain email claim, else none. */
  const shownEmail = (verified, claims) => verified ?? cleanEmail(claims?.email) ?? cleanEmail(claims?.preferred_username) ?? null;

  /** `GET …/oauth/<provider>/callback?code&state` (or `?error`). */
  async function oauthCallback({ req, res, url, provider }) {
    clearOauthCookie(res);
    const q = url.searchParams;
    const cookieState = parseCookies(req.headers.cookie)[OAUTH_COOKIE] ?? null;
    const burn = () => oidc.consume({ provider, state: q.get('state'), cookieState });
    // Another Zoho data centre: refused before anything is swapped (its tokens would fail the issuer check anyway).
    if (provider === 'zoho' && q.has('accounts-server') && q.get('accounts-server') !== ZOHO_ACCOUNTS) {
      burn();
      return oauthAnswer(res, 403, 'zoho_region');
    }
    if (q.has('error')) {
      burn();
      return oauthAnswer(res, 200, 'cancelled');
    }
    const row = burn();
    if (!row) return oauthAnswer(res, 400, 'expired');
    let claims;
    let accessToken;
    try {
      ({ claims, accessToken } = await oidc.exchange(provider, row, q.get('code')));
    } catch (err) {
      log({ level: 'warn', evt: 'dash.oauth_failed', provider, code: err instanceof OidcError ? err.code : 'error' });
      return oauthAnswer(res, 400, 'failed');
    }
    // One form of the issuer per provider (verifyIdToken already gives it; kept here so the key never depends on that).
    const key = { provider, iss: canonicalIssuer(provider, claims.iss), sub: claims.sub };
    const device = deviceFor(req);

    if (row.mode === 'link') {
      // Connect from My devices: the person who started it, still signed in on this browser and still active.
      const me = kit.currentUser(req);
      if (!me || me.user_id !== row.user_id) return oauthAnswer(res, 403, 'link_session');
      const email = shownEmail(await oidc.verifiedEmail(provider, claims, accessToken), claims);
      // Asked again after that wait (Zoho's userinfo can take seconds): signed out or turned off meanwhile = no link.
      const still = kit.currentUser(req);
      if (!still || still.user_id !== row.user_id) return oauthAnswer(res, 403, 'link_session');
      const out = accounts.link({ ...key, userId: me.user_id, email });
      if (!out.ok) return kit.redirect(res, `/dashboard/account?error=identity_${out.error}`, 302, LINK_HEADERS);
      if (out.created) audit?.record({ userId: me.user_id, action: 'identity_link', target: me.user_id, meta: { provider, via: 'self' } });
      return kit.redirect(res, `/dashboard/account?ok=connected_${provider}`, 302, LINK_HEADERS);
    }

    let user = null;
    const linked = accounts.findIdentity(key);
    if (linked) {
      const u = team.getUser(linked.user_id);
      if (!u || !u.active) {
        recordFailure({ userId: linked.user_id, method: provider, result: 'refused', label: device.label });
        return oauthAnswer(res, 403, 'refused');
      }
      user = u;
    } else {
      // Google only where it is authoritative for the address (oidc.mjs matchableEmail).
      const email = await oidc.matchableEmail(provider, claims, accessToken);
      const match = email ? accounts.userByEmail(email) : null;
      if (match) {
        const out = accounts.link({ ...key, userId: match.user_id, email });
        if (!out.ok) {
          recordFailure({ userId: match.user_id, method: provider, result: 'refused', label: device.label });
          return oauthAnswer(res, 403, 'refused');
        }
        audit?.record({ userId: match.user_id, action: 'identity_link', target: match.user_id, meta: { provider, via: 'owner_email' } });
        user = match;
      }
    }
    if (!user) {
      audit?.record({ action: 'oauth_unknown', meta: { provider } });
      recordFailure({ userId: null, method: provider, result: 'not_on_team', label: device.label });
      log({ level: 'warn', evt: 'dash.oauth_unknown', provider });
      return oauthAnswer(res, 403, 'not_on_team');
    }
    const out = authenticator.sessionFor(user.user_id, kit.uaOf(req), provider, { device });
    if (!out.ok) {
      recordFailure({ userId: user.user_id, method: provider, result: 'refused', label: device.label });
      return oauthAnswer(res, 403, 'refused');
    }
    accounts.touch(key);
    authenticator.setCookie(res, out.token);
    afterSignIn({ res, user: out.user, method: provider, device, token: out.token });
    return kit.redirect(res, kit.loginNext(row.return_path) ?? '/dashboard', 302, LINK_HEADERS);
  }

  async function oauthRoute({ req, res, url, ip, provider, step }) {
    if (!oidc.configured(provider)) return kit.sendJson(res, 404, { error: 'not_found' });
    // GET only: a HEAD would make a state row (start) or spend one (callback) without a person behind it.
    if (req.method !== 'GET') return kit.sendJson(res, 405, { error: 'method_not_allowed' });
    if (!limiters.oauth.take(`dashoauth:${step}:${ipBucket(ip)}`).ok) return kit.sendHtml(res, 429, limitedPage(), { ...LINK_HEADERS, 'Retry-After': '60' });
    return step === 'start' ? oauthStart({ req, res, url, provider }) : oauthCallback({ req, res, url, provider });
  }

  /* -------------------- QR sign-in (§5) -------------------- */

  /** The gates of the PC's two JSON calls: our origin, the X-Bona-Dash header (no form can set it), JSON, a limit. */
  function qrGate(req, res, ip, path, limiter) {
    if (!kit.sameOrigin(req)) {
      log({ level: 'warn', evt: 'dash.origin_rejected', path, ip });
      kit.sendJson(res, 403, { error: 'forbidden' });
      return false;
    }
    if (!kit.hasMarker(req, null)) {
      log({ level: 'warn', evt: 'dash.marker_missing', path, ip });
      kit.sendJson(res, 403, { error: 'forbidden' });
      return false;
    }
    if (!limiter.take(`${path}:${ipBucket(ip)}`).ok) {
      kit.sendJson(res, 429, { error: 'rate_limited' }, { 'Retry-After': '30' });
      return false;
    }
    if (!isJsonType(req.headers['content-type'])) {
      kit.sendJson(res, 415, { error: 'unsupported_media_type' });
      return false;
    }
    return true;
  }

  /** `POST /dashboard/login/qr/new`: a QR for this PC (its link to the phone page) and the poll cookie. */
  async function qrNew({ req, res, ip }) {
    if (!qrGate(req, res, ip, '/dashboard/login/qr/new', limiters.qrNew)) return undefined;
    const parsed = await kit.fieldsOf(req);
    if (!parsed.ok) return kit.refuseBody(req, res, parsed);
    if (!site) return kit.sendJson(res, 404, { error: 'not_found' });
    const { token, poll } = qr.create({ label: deviceLabel(req.headers['user-agent']) });
    kit.addSetCookie(res, `${QR_COOKIE}=${poll}; ${QR_ATTRS}; Max-Age=${QR_TTL_MS / 1000}`);
    return kit.sendJson(res, 200, { img: qrDataUrl(`${site}/dashboard/login/qr/${token}`), ttl: QR_TTL_MS });
  }

  /** `POST /dashboard/login/qr/wait`: has a phone approved this PC? Approved → the session cookie here. */
  async function qrWait({ req, res, ip }) {
    if (!qrGate(req, res, ip, '/dashboard/login/qr/wait', limiters.qrWait)) return undefined;
    const parsed = await kit.fieldsOf(req);
    if (!parsed.ok) return kit.refuseBody(req, res, parsed);
    const poll = parseCookies(req.headers.cookie)[QR_COOKIE] ?? null;
    const got = qr.collect(poll);
    if (got.state === 'waiting') return kit.sendJson(res, 200, { state: 'waiting' });
    kit.addSetCookie(res, `${QR_COOKIE}=; ${QR_ATTRS}; Max-Age=0`);
    if (got.state !== 'in') return kit.sendJson(res, 200, { state: 'expired' });
    const device = deviceFor(req);
    const out = authenticator.sessionFor(got.user.user_id, kit.uaOf(req), 'qr', { device });
    if (!out.ok) return kit.sendJson(res, 200, { state: 'expired' });
    authenticator.setCookie(res, out.token);
    afterSignIn({ res, user: out.user, method: 'qr', device, token: out.token });
    return kit.sendJson(res, 200, { state: 'in', next: kit.loginNext(parsed.fields.next) ?? '/dashboard' });
  }

  /** `/dashboard/login/qr/<token>` on the phone, and its `/approve` and `/cancel`. */
  async function qrPhone({ req, res, ip, token, action }) {
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (action ? req.method !== 'POST' : !read) return kit.sendJson(res, 405, { error: 'method_not_allowed' }, LINK_HEADERS);
    const shown = `/dashboard/login/qr/:token${action ? `/${action}` : ''}`;
    const self = `/dashboard/login/qr/${token}`;
    if (read) {
      if (!kit.currentUser(req)) return kit.sendHtml(res, 200, qrSignInFirstPage(), LINK_HEADERS);
      const view = qr.view(token);
      return kit.sendHtml(res, 200, view ? qrApprovePage({ action: self, label: view.label, at: view.created }) : qrGonePage(), LINK_HEADERS);
    }
    const forbidden = () => kit.redirect(res, '/dashboard/login?error=forbidden', 303, LINK_HEADERS);
    if (!kit.sameOrigin(req)) {
      log({ level: 'warn', evt: 'dash.origin_rejected', path: shown, ip });
      return forbidden();
    }
    if (!limiters.qrApprove.take(`dashqr:${ipBucket(ip)}`).ok) return kit.sendHtml(res, 429, limitedPage(), { ...LINK_HEADERS, 'Retry-After': '60' });
    const parsed = await kit.fieldsOf(req);
    if (!parsed.ok) return kit.refuseBody(req, res, parsed);
    if (!kit.hasMarker(req, parsed.fields)) {
      log({ level: 'warn', evt: 'dash.marker_missing', path: shown, ip });
      return forbidden();
    }
    // Read again after the body: a person turned off meanwhile approves nothing.
    const me = kit.currentUser(req);
    if (!me) return kit.sendHtml(res, 200, qrSignInFirstPage(), LINK_HEADERS);
    if (action === 'cancel') return kit.sendHtml(res, 200, qr.deny(token) ? qrCancelledPage() : qrGonePage(), LINK_HEADERS);
    const view = qr.view(token);
    if (!view || !qr.approve(token, me)) return kit.sendHtml(res, 200, qrGonePage(), LINK_HEADERS);
    audit?.record({ userId: me.user_id, action: 'qr_approve', target: me.user_id, meta: { label: view.label } });
    log({ evt: 'dash.qr_approved', role: me.role });
    return kit.sendHtml(res, 200, qrDonePage(), LINK_HEADERS);
  }

  async function qrRoute({ req, res, ip, p }) {
    if (p === '/dashboard/login/qr/new' || p === '/dashboard/login/qr/wait') {
      if (req.method !== 'POST') return kit.sendJson(res, 405, { error: 'method_not_allowed' });
      return p.endsWith('/new') ? qrNew({ req, res, ip }) : qrWait({ req, res, ip });
    }
    const m = QR_PATH.exec(p);
    if (!m) return kit.sendJson(res, 404, { error: 'not_found' });
    return qrPhone({ req, res, ip, token: m[1], action: m[2] ?? null });
  }

  /** The login page's QR panel: only where a QR link can be written (this API's https address). */
  const loginQr = () => Boolean(site);

  /* -------------------- My devices (§8) -------------------- */

  /** The hash of this request's own session, for "this device" and "all other devices". */
  const currentHash = (req) => {
    const token = kit.sessionToken(req);
    return typeof token === 'string' && token ? tokenHash(token) : null;
  };

  /** `GET /dashboard/account` for the signed-in person (routes.mjs has checked the session). */
  function accountView({ req, res, url, me }) {
    return kit.sendHtml(res, 200, accountPage({
      me,
      sessions: sessions.listFor(me.user_id, currentHash(req)),
      passkeys: passkeyStore ? passkeyStore().list(me.user_id) : [],
      identities: accounts.identitiesOf(me.user_id),
      providers: Object.values(providers).map((p) => ({ name: p.name, label: p.label })),
      ok: url.searchParams.get('ok'), error: url.searchParams.get('error'), now: now(),
    }));
  }

  /** The person's sessions that ended: their phone alerts go with them, and the audit says how many. */
  function ended(me, hashes, target = me.user_id) {
    for (const h of hashes) alerts?.forgetSession?.(h);
    audit?.record({ userId: me.user_id, action: 'session_signout', target, meta: { count: hashes.length } });
  }

  /** `/v1/admin/account/…` writes; `ctx` is routes.mjs handleAdmin's (fields, form, me read again after the body). */
  function accountWrite({ req, res, fields, form, me }, p) {
    const back = '/dashboard/account';
    if (p === '/v1/admin/account/signout') {
      const hash = sessions.signOut({ userId: me.user_id, sid: typeof fields.sid === 'string' ? fields.sid : null });
      if (!hash) return kit.answer(res, { form, back: `${back}?error=session_not_found`, status: 404, payload: { error: 'session_not_found' } });
      ended(me, [hash]);
      return kit.answer(res, { form, back: `${back}?ok=signed_out`, status: 200, payload: { ok: true } });
    }
    if (p === '/v1/admin/account/signout-others') {
      const hashes = sessions.signOutOthers(me.user_id, currentHash(req));
      ended(me, hashes);
      return kit.answer(res, { form, back: `${back}?ok=signed_out_others`, status: 200, payload: { ok: true, count: hashes.length } });
    }
    // Remove a linked account: my own; an owner's also a member's from the People tab, which sends from=people and
    // that member's id (the row must still be theirs) and comes back there.
    const owner = me.role === 'owner';
    const to = owner && fields.from === 'people' ? '/dashboard/team/people' : back;
    const whose = owner && fields.from === 'people' ? (typeof fields.user === 'string' ? fields.user : null) : me.user_id;
    const removed = accounts.remove({ id: fields.id, userId: whose });
    if (!removed) {
      return kit.answer(res, { form, back: `${to}?error=identity_not_found`, status: owner ? 404 : 403, payload: { error: owner ? 'identity_not_found' : 'forbidden' } });
    }
    audit?.record({ userId: me.user_id, action: 'identity_remove', target: removed.user_id, meta: { provider: removed.provider } });
    return kit.answer(res, { form, back: `${to}?ok=identity_removed`, status: 200, payload: { ok: true } });
  }

  /* -------------------- the owner's People and Sign-ins tabs (§8, §9) -------------------- */

  /** Each active member's sign-in part for the People tab. */
  function peopleExtras(users) {
    return Object.fromEntries((Array.isArray(users) ? users : []).filter((u) => u.active).map((u) => [u.user_id, {
      emails: accounts.emailsOf(u.user_id),
      identities: accounts.identitiesOf(u.user_id),
      sessions: sessions.countFor(u.user_id),
      last: history.lastOk(u.user_id),
    }]));
  }

  /** The Sign-ins tab's rows for `?person=&failed=1&page=`; a person who is not on the list is everyone. */
  function historyPage(url, users) {
    const raw = url.searchParams.get('person');
    const person = typeof raw === 'string' && (Array.isArray(users) ? users : []).some((u) => u.user_id === raw) ? raw : '';
    const failedOnly = url.searchParams.get('failed') === '1';
    const n = Number(url.searchParams.get('page'));
    const page = Number.isInteger(n) && n > 0 && n <= 10_000 ? n : 0;
    const { rows, more } = history.list({ userId: person || null, failedOnly, page });
    return { rows, more, page, person, failedOnly };
  }

  /** `GET /dashboard/team/people/<id>/signout`: the owner's confirm page. */
  function signoutConfirmView({ res, me, userId }) {
    if (me.role !== 'owner') return kit.sendHtml(res, 403, messagePage({ title: 'Owners only', message: 'Only an owner can open the Team page.', me }));
    const user = team.getUser(userId);
    if (!user || !user.active) return kit.sendHtml(res, 404, messagePage({ title: 'Not found', message: 'There is no such person.', me }));
    return kit.sendHtml(res, 200, signoutEverywherePage({ me, user, sessions: sessions.countFor(user.user_id) }));
  }

  /**
   * The owner's writes for one member (routes.mjs has checked owner, origin, marker, and read the person again):
   * `emails` saves the sign-in emails (email1..email3), `signout-all` ends every session of theirs.
   */
  function teamWrite({ res, fields, form, me }, userId, what) {
    const back = '/dashboard/team/people';
    const user = team.getUser(userId);
    if (!user || !user.active) return kit.answer(res, { form, back: `${back}?error=not_found`, status: 404, payload: { error: 'not_found' } });
    if (what === 'signout-all') {
      const hashes = sessions.signOutAll(user.user_id);
      for (const h of hashes) alerts?.forgetSession?.(h);
      audit?.record({ userId: me.user_id, action: 'session_signout', target: user.user_id, meta: { count: hashes.length, everywhere: true } });
      return kit.answer(res, { form, back: `${back}?ok=signed_out_all`, status: 200, payload: { ok: true, count: hashes.length } });
    }
    const list = ['email1', 'email2', 'email3'].map((k) => fields[k]);
    const out = accounts.setEmails(user.user_id, list);
    if (!out.ok) return kit.answer(res, { form, back: `${back}?error=${out.error}`, status: out.error === 'not_found' ? 404 : 400, payload: { error: out.error } });
    audit?.record({ userId: me.user_id, action: 'signin_emails', target: user.user_id, meta: { count: out.emails.length } });
    return kit.answer(res, { form, back: `${back}?ok=signin_emails`, status: 200, payload: { ok: true, count: out.emails.length } });
  }

  /**
   * The daily cleanup (index.mjs's upkeep): spent alert links, OAuth states and QR rows, and history past 90 days.
   * Counts only. Each store also cleans as it writes; this covers the quiet days.
   */
  function prune() {
    const t = now();
    return { alerts: devices.prune(t), oauth: oidc.prune(t), qr: qr.prune(t), history: history.prune({ force: true }) };
  }

  /* -------------------- dispatch -------------------- */

  /** The signed-out addresses this module answers (under /dashboard/login/). */
  const ownsPublic = (p) => ALERT_PATH.test(p) || p.startsWith('/dashboard/login/oauth/') || p.startsWith('/dashboard/login/qr/');

  async function handle({ req, res, url, p, ip }) {
    const alertMatch = ALERT_PATH.exec(p);
    if (alertMatch) return alertRoute({ req, res, ip, token: alertMatch[1], all: Boolean(alertMatch[2]) });
    const oauthMatch = OAUTH_PATH.exec(p);
    if (oauthMatch) return oauthRoute({ req, res, url, ip, provider: oauthMatch[1], step: oauthMatch[2] });
    if (p.startsWith('/dashboard/login/qr/')) return qrRoute({ req, res, ip, p });
    return kit.sendJson(res, 404, { error: 'not_found' });
  }

  return {
    ownsPublic, handle, ensureDevice, deviceFor, afterSignIn, recordFailure, flush, loginProviders, loginQr,
    accountView, accountWrite, peopleExtras, historyPage, signoutConfirmView, teamWrite, prune,
    devices, history, accounts, sessions, providers, qr,
  };
}
