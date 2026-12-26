/**
 * The private dashboard and the admin JSON behind it.
 *
 * Mounted ahead of the browser routes for two prefixes: `/dashboard` (HTML the owner
 * reads) and `/v1/admin` (the same data as JSON, and every write). Both are gated by
 * the `bona_dash` cookie; HTML without one is redirected to the login, JSON without
 * one is 401. Nothing here is CORS-enabled, so no other origin can read a byte of it.
 *
 * Three things are deliberate:
 *
 *   1. Every response carries `default-src 'none'`. An HTML page (P3-1) opens exactly
 *      four things to itself and nothing else: our own `/dashboard/app.js`, our own
 *      `/dashboard/sw.js`, fetches to this API and our own manifest. Nothing inline —
 *      `script-src 'self'` has no `'unsafe-inline'` — so a lead named `<script>` still
 *      has nowhere to run even if an escape were missed. JSON answers and redirects
 *      keep the plain `default-src 'none'`.
 *   2. What actually stops a cross-site write is `SameSite=Lax` — the cookie does not
 *      ride a cross-site POST at all — backed by the `Origin`/`Referer` check below.
 *      On top of that every write carries a marker: `X-Bona-Dash: 1` on a JSON call, a
 *      hidden `_dash=1` on a form. The header half is a real barrier (a cross-origin
 *      form cannot set one, and a `fetch` that does needs a preflight this API never
 *      answers for). The form field half is **not** a CSRF token — anyone can copy a
 *      hidden field — it is there so one code path serves both callers, and so a write
 *      that arrives without it is visibly not from one of our pages. The Call button's
 *      `POST /v1/admin/dial` takes the header half only, on a JSON body (dialStart).
 *   3. `Origin` and `Referer`, when the browser states them, must be this API's own.
 *      Enforced on every `/v1/admin` request and on every dashboard write — but not on
 *      a dashboard page GET, because following a link from the site to the login is a
 *      normal way to arrive and would otherwise be refused.
 *
 * Phone numbers are masked everywhere a list is rendered and whole only on the one
 * page (and the one JSON route) that exists to show a single person's record.
 */
import { isIP } from 'node:net';
import { getSystemErrorMap } from 'node:util';
import { enquiryNotifications } from '../enquiry-receipt.mjs';
import { normaliseHost } from '../legacy.mjs';
import { tasksForLead, openTasks, countOpenTasks, addTask, updateTask, hourTaken, taskRow, CALENDAR_BOOKED } from '../lead-tasks.mjs';
import { STAGES, tokenHash } from '../db.mjs';
import { createLimiter } from '../ratelimit.mjs';
import { enqueueStage, STAGE_HOLD_MS } from '../fanout.mjs';
import { createStageUndo } from './stage-undo.mjs';
import { createStats, dayKey } from './stats.mjs';
import { createAuth, parseCookies, ipBucket, CODE_TTL_MS } from './auth.mjs';
import { createPasskeys, labelFromUa, pkCookieValue, clearedPkCookie, PK_COOKIE_NAME, CHALLENGE_TTL_MS } from './passkeys.mjs';
import { verifyRegistration, verifyAssertion, WebAuthnError, ALG_ES256, ALG_RS256 } from './webauthn.mjs';
import { createTiktokAccounts, AccountsError } from '../tiktok-accounts.mjs';
import { createSigninRoutes, maskPath, codeResult } from './routes-signin.mjs';
import { tiktokAccountsPage, tiktokContinuePage, validateTiktokDraft } from './render-tiktok.mjs';
import { teamPage, controlWarnings, stopAllPage, confirmSwitchPage, SWITCH_ROWS, BIG_SWITCHES } from './render-team.mjs';
import { inboxPage, unsurePage, threadPage, INBOX_OK } from './render-inbox.mjs';
import { ASSETS } from './assets.mjs';
import { callsPage, callDetailPage, leadCallsPanel, CALLS_PAGE } from './render-calls.mjs';
import { SHOWS as CALL_SHOWS, CALL_ID_RE } from '../calls.mjs';
import { dialNumber, mintDialTicket, dialUrl, last4, DIAL_LIMITS, DESK_ORIGIN_DEFAULT } from '../dial.mjs';
import { phoneForms } from '../phone.mjs';
import { propertyPath } from '../inventory.mjs';
import fs from 'node:fs';
import { TeamError, isExcludedLead, STOP_ALL_KEYS, PC_ROWS_SHOWN } from '../team.mjs';
import { effectiveStops } from '../spend-limits.mjs';
import { createOrMergeLead } from '../leads.mjs';
import { normalisePhone } from '../phone.mjs';
import { randomId } from '../store.mjs';
import { replyJidFor } from '../wa-send.mjs';
import { OWNER_HISTORY_MS } from '../inbox/backfill.mjs';
import { fundsOutSince, fundsAlertedAt } from '../dana-funds.mjs';
import {
  knownError, mayDial,
  loginPage, logoutPage, overviewPage, leadsPage, leadDetailPage, listingsPage, spendPage, integrationsPage, messagePage, waitState,
  maskPhone, linkPage, linkApprovePage, linkDonePage, linkMismatchPage, linkGonePage, linkLimitedPage,
} from './render.mjs';
import { createInboxMediaRoutes, ADMIN_MEDIA_POST, FILE_PATH, THUMB_PATH, PICKER_LIST_PATH } from './inbox-media-routes.mjs';
import { threadFiles } from './inbox-attach-routes.mjs';
import { createLook, LOOK_KEY } from './day/look.mjs';
import { createDayRoutes } from './day/routes.mjs';

/** Set on every dashboard and admin response, HTML or JSON, success or failure. */
export const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  // `base-uri` does not inherit from `default-src`: without it an injected `<base>` would
  // redirect every root-relative link and form on the page.
  'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'",
  'X-Frame-Options': 'DENY',
  // `no-referrer` here is what broke the login: with no referrer at all Chrome sends
  // `Origin: null` on the login form's own same-origin POST, which is indistinguishable
  // from a sandboxed iframe and was refused. `same-origin` keeps the referrer off every
  // cross-site request — the reason the header is here — while still letting our own
  // pages identify themselves to our own endpoints.
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
};

/**
 * The CSP of an HTML page (design §5, P3-1): as locked as before, plus our own script, our
 * own service worker, fetches to ourselves (the pulse, the push subscription) and our own
 * manifest. Still no inline script: a lead's name that slipped past an escape cannot run.
 * JSON answers and redirects keep SECURITY_HEADERS' `default-src 'none'`.
 * `'self'` trusts every same-origin GET, so every route that answers a body must keep
 * `X-Content-Type-Options: nosniff`. `media-src 'self'` (13 Dec 2026): the Calls page plays a call's recording from
 * its own signed-in route, /dashboard/calls/<id>/audio.
 */
export const PAGE_CSP = "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'; manifest-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'; form-action 'self'";
export const PAGE_SECURITY_HEADERS = { ...SECURITY_HEADERS, 'Content-Security-Policy': PAGE_CSP };
/**
 * The service worker's own CSP: it loads nothing but the notification icon, and makes one
 * same-origin request per push, to learn which of its two fixed notifications to show (U3).
 */
const WORKER_CSP = "default-src 'none'; connect-src 'self'; img-src 'self'";

export const MAX_NOTE = 2000;
/**
 * The full automation's switches (2026-11-27 DESIGN §5.1), all owner-only on the Team page
 * like the three before them. Each ships off except owner_notes and owner_mail_copy, and
 * each is read only by the module its own task builds.
 */
export const GO_LIVE_SWITCHES = ['own_inbox', 'owner_as_client', 'calendar_booking', 'owner_notes', 'email_replies', 'owner_mail_copy', 'dana_brain'];
/**
 * The Bona controls (2026-12-11 design §3): owner-only switches for features that run with nobody watching, each read
 * by its own module when it acts. They ship in the state each feature ran in on 11 Dec. Later phases add the PC jobs'.
 */
export const CONTROL_SWITCHES = ['web_chat_enabled', 'ad_data_enabled', 'telegram_handoff', 'daily_summary'];
/**
 * The PC jobs' switches that have a row (Phase 2 step 1, team.mjs PC_ROWS_SHOWN): owner-only like the rest. The PC mirror
 * reads them over GET /v1/switches and reports back (lib/switches.mjs); the Team page says what it confirmed.
 */
export const PC_SWITCHES = PC_ROWS_SHOWN;
/**
 * The owner's Claude app (2026-12-16 MCP spec §3, lib/mcp-action.mjs): Claude's changes to leads and its WhatsApp replies to
 * inbox clients. Owner-only like the rest, small switches (one tap), both off until the owner turns them on, both in Stop everything.
 */
export const MCP_SWITCHES = ['mcp_writes', 'mcp_sends'];
/**
 * Files, voice notes and the property picker in the inbox, and the AI's "brochure only when asked" rule (2026-12-21
 * design-bona.md §3). All off until the owner turns them on; none is in Stop everything (they need a person, or only restrict).
 */
export const INBOX_FILE_SWITCHES = ['inbox_attach', 'inbox_picker', 'bot_brochure_ask'];
/** The built-in error classes a hook failure may be named by: their names are never data. */
const ERROR_CLASSES = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError', 'AbortError', 'TimeoutError']);
/**
 * The system codes a hook failure may be named by, as a list, never a pattern: a code shaped
 * like one (`ERR_966…`, `ESARA`) can carry anything. The errno names are Node's own table
 * (libuv's, `ECONNRESET`, `EAI_AGAIN`, …); SQLite's primary result codes; and the Node codes
 * these seams can meet, `ERR_SQLITE_ERROR` (node:sqlite) first.
 */
const SYSTEM_CODES = new Set([
  ...[...getSystemErrorMap().values()].map(([name]) => name),
  ...['ERROR', 'INTERNAL', 'PERM', 'ABORT', 'BUSY', 'LOCKED', 'NOMEM', 'READONLY', 'INTERRUPT', 'IOERR', 'CORRUPT', 'NOTFOUND', 'FULL',
    'CANTOPEN', 'PROTOCOL', 'EMPTY', 'SCHEMA', 'TOOBIG', 'CONSTRAINT', 'MISMATCH', 'MISUSE', 'NOLFS', 'AUTH', 'FORMAT', 'RANGE', 'NOTADB']
    .map((c) => `SQLITE_${c}`),
  'ERR_SQLITE_ERROR', 'ERR_INVALID_STATE', 'ERR_INVALID_ARG_TYPE', 'ERR_INVALID_ARG_VALUE', 'ERR_OUT_OF_RANGE', 'ABORT_ERR',
]);
/**
 * What a failed hook is logged as: a known system code, else a built-in class name, else
 * `Error`. Each property is read once, so the value checked is the value logged; and an error
 * that throws when read (a getter, a Proxy) is plain `Error`, so naming a failure never fails,
 * not in a catch and not in a rejection handler.
 */
const errorLabel = (err) => {
  try {
    const code = err?.code;
    if (typeof code === 'string' && SYSTEM_CODES.has(code)) return code;
    const name = err?.name;
    return typeof name === 'string' && ERROR_CLASSES.has(name) ? name : 'Error';
  } catch {
    return 'Error';
  }
};
/**
 * The kinds of function whose body does not run, or does not finish, when it is called, by
 * tag and by prototype: a tag of its own can hide what a function is from the first check,
 * and only a swapped prototype as well gets past both (Codex r4). A bound function or a
 * Proxy around one keeps both, so it is caught too.
 */
const NOT_SYNC_TAGS = new Set(['[object AsyncFunction]', '[object GeneratorFunction]', '[object AsyncGeneratorFunction]']);
const NOT_SYNC_PROTOS = [async function () {}, function* () {}, async function* () {}].map((f) => Object.getPrototypeOf(f));
const isNotSync = (fn) => NOT_SYNC_TAGS.has(Object.prototype.toString.call(fn))
  || NOT_SYNC_PROTOS.some((proto) => Object.prototype.isPrototypeOf.call(proto, fn));
/**
 * Watch a hook's thenable without trusting its `then` (Codex r4). `then` is the value already
 * read from it, so it is not read again, and it is called now, as before. A native promise is
 * what settles: `onRejected` runs at most once, when the thenable rejects, when its `then`
 * throws before settling it, or when its `then` is itself async and the promise that `then`
 * hands back rejects (a rejection no one else would ever handle). One that has resolved, or a
 * second callback, settles nothing more, and a resolution with a promise is followed, all as
 * the language does it. Never throws, and nothing it is handed ends as an unhandled rejection.
 */
function watchThenable(out, then, onRejected) {
  let reject;
  let back;
  const settled = new Promise((resolve, rej) => {
    reject = rej;
    back = then.call(out, resolve, rej); // a throw here rejects `settled`, unless it has settled
  });
  // Only a genuine promise can reject unhandled; Promise.prototype.then refuses anything else.
  try { Promise.prototype.then.call(back, undefined, reject); } catch { /* not a promise: nothing to watch */ }
  settled.then(undefined, (err) => {
    try { onRejected(err); } catch { /* the log itself failed: nothing left to tell */ }
  });
}
/** After an owner's join, Dana answers the waiting message only when it is this recent (U5). */
export const MOVE_ANSWER_WINDOW_MS = 6 * 3_600_000;
/**
 * The reply route's body cap. A reply may be 4,096 characters (lib/wa-send.mjs
 * MAX_TEXT_LEN), and a form percent-encodes each one to at most nine bytes (a three-byte
 * UTF-8 character; a four-byte one is two of the 4,096): 36,864 bytes before the other
 * fields. Every other write keeps `cfg.maxBodyBytes`.
 */
export const REPLY_MAX_BODY_BYTES = 64 * 1024;
/**
 * How far past `REPLY_MAX_BODY_BYTES` a FORM reply is still read (and thrown away), so the
 * thread can be answered on a connection that stays. A refusal made mid-body has to close
 * the socket while the browser is still sending, and that close can cut the answer off —
 * a connection error instead of the page. Past this the rest is never read, and the
 * connection goes with the answer.
 */
export const REPLY_DRAIN_MAX_BYTES = 1024 * 1024;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** `2026-09-08` and a date that exists. `9999-99-99` matches the shape and nothing else. */
export function isDay(value) {
  const s = String(value ?? '').trim();
  if (!DAY_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * Where a login may return to (DESIGN §3.3): a lead's page or an inbox chat, by id, so the link
 * in an owner note opens that lead after a re-login. Nothing else is ever followed: no other
 * page, no `..`, no second slash, no scheme, nothing encoded, nothing over 80 characters of id.
 */
export const LOGIN_NEXT_RE = /^\/dashboard\/(leads|inbox)\/[A-Za-z0-9-]{1,80}$/;
/** The return-to path when `value` is one (a string matching LOGIN_NEXT_RE), else null. */
export const loginNext = (value) => (typeof value === 'string' && LOGIN_NEXT_RE.test(value) ? value : null);
/**
 * The return-to rides the code step in this cookie as well as in the forms' hidden field, so a
 * redirect that cannot read the form (a refusal before the body) or an old code tab keeps it.
 * Scoped like the try nonce (auth.mjs): only the login routes ever see it, for the code's life.
 */
export const NEXT_COOKIE_NAME = 'bona_dash_next';

/**
 * Where the WhatsApp code message's sign-in link points (2026-12-13 spec §2.1): this API's public
 * address, https only — a link on anything else is not sent at all (auth.mjs then writes the old
 * one-line message). Under /dashboard/login/ so the try nonce and return-to cookies ride along.
 */
export function linkBaseFor(publicApi) {
  if (typeof publicApi !== 'string' || !publicApi) return null;
  try {
    const u = new URL(publicApi);
    return u.protocol === 'https:' && u.hostname ? `${u.origin}/dashboard/login/link/` : null;
  } catch {
    return null;
  }
}

/**
 * The sign-in link's address (2026-12-13 spec §2): its token, and `/approve` for the number pick.
 * Any token shape is taken here and checked by auth.mjs, so a bad one gets the same "no longer
 * works" page as an expired one, never a 404 that would tell them apart.
 */
const LINK_PATH = /^\/dashboard\/login\/link\/([^/]+)(\/approve)?$/;
/** What a log line says for any address under the link: the token is never written to a log. */
const LINK_LOG_PATH = '/dashboard/login/link/:token';
const loggedPath = (p) => (typeof p === 'string' && p.startsWith('/dashboard/login/link/') ? LINK_LOG_PATH : maskPath(p));
/**
 * The link pages' own referrer rule. Their address holds the token, so no request they make may
 * carry it: `strict-origin` sends our origin and never a path. Not `no-referrer`: that makes
 * Chrome send `Origin: null` on the page's own form POST, which `sameOrigin` refuses (see
 * SECURITY_HEADERS). Responses stay `no-store` like every dashboard answer.
 */
const LINK_HEADERS = { 'Referrer-Policy': 'strict-origin' };

/** Does this request belong to the dashboard? Used by the server before anything else runs. */
const ownsDashboardPath = (p) => p === '/dashboard' || p.startsWith('/dashboard/') || p === '/v1/admin' || p.startsWith('/v1/admin/');

/** A host with no name to move away from (publicPageFor): `localhost` or any IP literal, `[::1]` included. Tests and local runs. */
const isLocalOrIp = (host) => host === 'localhost' || isIP(host.replace(/^\[(.*)\]$/, '$1')) !== 0;

const isForm = (ct) => /^application\/x-www-form-urlencoded\s*(?:;|$)/i.test(String(ct ?? '').trim());
const isJson = (ct) => /^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i.test(String(ct ?? '').trim());

const trimTo = (v, max) => {
  // A JSON caller can put an object where a string belongs; `String({})` would store
  // "[object Object]" as if the owner had typed it.
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v).replace(/\r\n?/g, '\n').trim();
  return s ? s.slice(0, max) : null;
};
/** A JSON caller can send an object where a form field would be text; that is no text at all. */
const asText = (v) => (typeof v === 'string' ? v : '');
const posInt = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};
/**
 * The reply form's `seen_rev`: digits from a form, a number from JSON. Anything else is
 * NaN, which the sender reads as "cannot tell what you saw" and holds as stale.
 */
const asRev = (v) => {
  if (typeof v === 'number') return v;
  const s = typeof v === 'string' ? v.trim() : '';
  return /^\d{1,15}$/.test(s) ? Number(s) : NaN;
};

/**
 * Read a body with a hard cap; an oversized one is refused rather than buffered.
 *
 * With `drainTo` above `maxBytes`, a body over the cap but not past `drainTo` is still read
 * to its end — every byte past the cap thrown away — and refused only then, with
 * `drained: true`: nothing is left unread on the connection. Past `drainTo` (or with no
 * `drainTo`) reading stops at once and the refusal says `drained: false`.
 */
export function readBody(req, maxBytes, { drainTo = 0 } = {}) {
  const ceiling = Math.max(maxBytes, drainTo);
  const tooLarge = (drained) => Object.assign(new Error('body too large'), { code: 'BODY_TOO_LARGE', drained });
  return new Promise((resolve, reject) => {
    let size = 0;
    let over = false;
    let chunks = [];
    const onData = (chunk) => {
      size += chunk.length;
      if (size > ceiling) {
        req.off('data', onData);
        req.pause();
        reject(tooLarge(false));
        return;
      }
      if (size > maxBytes) {
        over = true;
        chunks = [];
        return;
      }
      chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => (over ? reject(tooLarge(true)) : resolve(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
  });
}

/**
 * @param {object} o
 * @param {ReturnType<import('../db.mjs').openDb>} o.db
 * @param {object} o.cfg
 * @param {object} [o.inventory]                       the listings holder
 * @param {object} [o.fanout]                          createFanout() — only `enqueueStage` and `dests` are used
 * @param {object} [o.app]                             the app object, read defensively for `poller`
 * @param {(text: string) => Promise<object>} [o.sendWhatsApp]
 * @param {() => Promise<string>} [o.probeRetell]
 * @param {ReturnType<import('../team.mjs').createTeam>} o.team   who may log in, and the Team page's data
 * @param {ReturnType<import('../audit.mjs').createAudit>} [o.audit]
 * @param {Function} [o.sendCode]                     the shared sender's `sendTo`, for login codes
 * @param {ReturnType<import('../inbox/store.mjs').createInboxStore>} [o.inbox]     the Bona inbox; without it the inbox pages are 404
 * @param {ReturnType<import('../wa-send.mjs').createSender>} [o.sender]             the one sender; its `reply` answers a chat
 * @param {ReturnType<import('../inbox/backfill.mjs').createBackfill>} [o.backfill]  per-chat Evolution reads: refresh, join history
 * @param {ReturnType<import('../alerts.mjs').createAlerts>} [o.alerts]              phone alerts (design §5); without it push is off and the pulse still works
 * @param {(key: string, value: string) => unknown} [o.onSettingChanged]  told once per real change of a Team-page switch,
 *   after it is saved (2026-11-27 DESIGN §3.2: the test switch's lifecycle). index.mjs wires it (T05); default a no-op
 * @param {{ onTaskChange?: (task: object, patch: { status: string, dueTs: number|undefined }) => unknown,
 *   onLeadLeaving?: (leadId: string) => void }} [o.hooks]  the viewing seam (DESIGN §8.4): a task the owner changed,
 *   and a chat about to leave the inbox (Not a client, a new colleague's or never-list number). Defaults are no-ops.
 *   Each is called on `hooks` itself, so a module's methods keep their `this`
 * @param {() => object} [o.ops]                         the Team page's Ops panel counts (DESIGN §5.4); T14 wires the real one
 *
 * onSettingChanged, onTaskChange and ops never decide the owner's action: they run after the
 * write, and one that throws or rejects is logged as `dash.hook_failed` while the action goes
 * through as it would without it. onLeadLeaving is the one gate (DESIGN §8.4: the purge marks
 * first, then deletes; like the store's onPurge): it must be a plain synchronous function, since
 * it only writes rows and never calls the network, and it runs inside the transaction of the step
 * that takes the chat out. When it throws (whatever it throws), nothing of that step is kept: the
 * chat stays in with its transcript, a new colleague or never-list number is not added, no audit
 * row is written, the hook's own row writes go back, and the request fails (500); the owner can
 * simply try again. That holds because `team` and `inbox` are built on this same `db`
 * (index.mjs); the step's audit rows are written once it has committed, best-effort as
 * everywhere (lib/audit.mjs). An async or generator function is refused the same way before it
 * is called (known by its tag or its prototype), so none of its work starts; one disguised past
 * both is refused when it returns, a generator by the iterator it hands back (its body has not
 * run) and an async one by its promise. A plain function that returns a promise is refused
 * too, but only what it wrote before returning goes back: the rollback covers synchronous
 * writes, and refusing the promise cannot cancel work it has already started. Every failure is
 * logged by hook name, target id and a known class or system code only, never with the error's
 * words. Hooks are read inside the guard too, so a getter that throws is a failed hook.
 */
export function createDashboardRoutes({
  db, cfg = {}, inventory = null, fanout = null, app = null,
  sendWhatsApp = null, probeRetell = null,
  team = null, audit = null, sendCode = null,
  inbox = null, sender = null, backfill = null, alerts = null, ownerTest = null,
  onSettingChanged = () => {}, hooks = {}, ops = () => ({}),
  auth = null, stats = null, tiktokAccounts = null, passkeys = null, log = () => {}, now = () => Date.now(),
  // The easy staff sign-in (routes-signin.mjs): the new-device alert's sender (default: the code sender, Bona's number),
  // and for tests and the local run only, the fetch and the provider table the sign-in providers use.
  sendAlert = null, fetchImpl = globalThis.fetch, oidcProviders = null,
  calls = null, chatFiles = null, propertyLedger = null,
  // The picker's fact-sheet check (property-catalog.mjs createFactsheetCheck), one per process, made by index.mjs.
  factsheetCheck = null,
  // The Call button's limits (lib/dial.mjs DIAL_LIMITS); replaceable for the tests only, like `now`.
  dialLimits = DIAL_LIMITS,
  // The new look's photos (day/photo.mjs): its own thumb proxy unless a test gives one.
  photoProxy = null,
} = {}) {
  const statistics = stats ?? createStats({ db, now });
  const accounts = tiktokAccounts ?? createTiktokAccounts({ cfg, now });
  // Without the team store nobody can be identified. index.mjs always builds one (and
  // seeds the owner) before this runs, so a missing one is a wiring bug: say so at start-up
  // rather than serve a dashboard that can only ever refuse.
  if (!team) throw new TypeError('createDashboardRoutes needs the team store');
  const authenticator = auth ?? createAuth({ db, team, audit, cfg: { ...cfg, linkBase: cfg.linkBase ?? linkBaseFor(cfg.publicApi) }, sendCode, now, log });
  // Made on first use, once (it holds the live WebAuthn challenges): a bare test build without a database never needs it.
  let madePasskeys = passkeys ?? null;
  const passkeyStore = () => (madePasskeys ??= createPasskeys({ db, team, now }));
  /**
   * The WebAuthn relying party (2026-12-13 spec §3): this API's public address. Its origin is what every clientDataJSON
   * must name, its host the rpId. Without one (a bare test build) every passkey answer is the generic refusal.
   */
  const webauthnSite = (() => {
    try {
      const u = new URL(cfg.publicApi);
      // Only a web address: another scheme (ftp:, javascript:) is no relying party and no place to move the dashboard to.
      return u.hostname && (u.protocol === 'https:' || u.protocol === 'http:') ? { origin: u.origin, rpId: u.hostname } : null;
    } catch {
      return null;
    }
  })();
  /**
   * One address for the dashboard: the public one. This API also answers on its old host (bona-api.azoz.uk, the same
   * tunnel), but Face ID is tied to the public host (webauthnSite) and the WhatsApp sign-in link points there, so a page
   * opened anywhere else can use neither. Where a GET or HEAD for a dashboard page on another host goes instead: the
   * same path and query on the public origin, from the parsed URL (the host is always ours, whatever the target said).
   * Null, so the request is answered where it is, for a write (answered as before; `ownOrigins` counts the host it was
   * asked on as ours), the public host however spelled, a loopback or IP host (tests, local runs), no Host at all, a
   * build without a public address, and STAY_PATHS: the TikTok callback, which refuses any host but the public one by
   * itself and must never hop with its one-time code, and the alert worker's script and its push question.
   */
  const publicHost = webauthnSite ? normaliseHost(webauthnSite.rpId) : '';
  // Answered where they are asked, never moved: the TikTok callback (above), and the alert worker's own file and its one
  // question per push, so an alert subscription made on the old host keeps showing the right alert (a worker cannot
  // follow a redirect to another origin for its script or a fetch with its cookie).
  // The icon is the worker's notification icon (a public static file the worker names by path), so it stays put with it.
  const STAY_PATHS = new Set(['/dashboard/tiktok/callback', '/dashboard/sw.js', '/dashboard/push/latest', '/dashboard/icon-192.png']);
  function publicPageFor(req, url, p) {
    if (!publicHost || (req.method !== 'GET' && req.method !== 'HEAD')) return null;
    if ((url.pathname !== '/dashboard' && !url.pathname.startsWith('/dashboard/')) || STAY_PATHS.has(p)) return null;
    const host = normaliseHost(req.headers.host);
    if (!host || host === publicHost || isLocalOrIp(host)) return null;
    return `${webauthnSite.origin}${url.pathname}${url.search}`;
  }
  const maxBodyBytes = Number(cfg.maxBodyBytes ?? 16 * 1024);
  const limiters = {
    // The login is the one surface a stranger reaches, so guessing is capped separately
    // from the code sender (which `createAuth` limits by itself).
    verify: createLimiter({ capacity: 20, perMs: 60_000, now }),
    page: createLimiter({ capacity: 240, perMs: 60_000, now }),
    // The sign-in link (2026-12-13 spec §2.5): its page, its form and the number pick share one
    // bucket per address; the wait is polled every 2 s by one tab for the code's ten minutes (300).
    link: createLimiter({ capacity: 20, perMs: 10 * 60_000, now }),
    wait: createLimiter({ capacity: 400, perMs: 10 * 60_000, now }),
    // Passkey sign-in (spec §3.3): its options and its verify, 20 each per address in 10 minutes.
    passkey: createLimiter({ capacity: 20, perMs: 10 * 60_000, now }),
    // The Call button (2026-12-18 design D6): dial tickets per owner and for the whole dashboard. In memory (accepted).
    dialUser: createLimiter({ ...dialLimits.perUser, now }),
    dialAll: createLimiter({ ...dialLimits.total, now }),
  };

  /** Which look the dashboard has, and who may open the new one while it is `old` (day/look.mjs). */
  const look = createLook({ team, ownerTest });

  /* -------------------- seams for the modules other tasks build -------------------- */

  /**
   * A hook's failure, by name and target id only: its message could carry a calendar id or a
   * name, and so could a `code` or `name` it set itself. Only a built-in error class or a
   * system code on the list (`SQLITE_BUSY`, `ERR_SQLITE_ERROR`, `ECONNRESET`) is named;
   * anything else is `Error`.
   */
  const hookFailed = (hook, target, err) => log({
    level: 'warn', evt: 'dash.hook_failed', hook, target: target ?? null, error: errorLabel(err),
  });
  /**
   * Run one injected hook, sync or async, without letting it decide the owner's action: a
   * throw or a rejection is logged and swallowed. `self` is the object the hook came from,
   * so a method keeps its `this`. Returns what the hook returned, or undefined when it threw
   * or returned a promise (nothing here waits for one). Its `then` is read once, here, so a
   * caller never reads the hook's result outside this guard to ask again; and a thenable is
   * logged at most once, whatever its `then` does (watchThenable).
   */
  function callHook(hook, target, fn, self, args) {
    if (typeof fn !== 'function') return undefined;
    try {
      const out = fn.apply(self, args);
      if (out === null || (typeof out !== 'object' && typeof out !== 'function')) return out;
      const then = out.then;
      if (typeof then !== 'function') return out;
      watchThenable(out, then, (err) => hookFailed(hook, target, err));
      return undefined;
    } catch (err) {
      hookFailed(hook, target, err);
      return undefined;
    }
  }
  /**
   * callHook for the method `name` of `self`, read inside the guard: a getter or a Proxy that
   * throws when the hook is looked up is a failed hook (logged), never a failed action (Codex r4).
   */
  function callMethod(self, name, target, args) {
    let fn;
    try {
      fn = self?.[name];
    } catch (err) {
      hookFailed(name, target, err);
      return undefined;
    }
    return callHook(name, target, fn, self, args);
  }
  /**
   * The chat is about to leave the inbox and lose its transcript: the viewing seam marks the
   * lead's bookings first (DESIGN §8.4, T10). Unlike the other hooks this one gates, and it
   * runs inside the transaction of the step it guards (`inboxOut`, `addPerson`, the never
   * list's add): a throw is logged by name and rethrown in fixed words (the 500's `dash.failed`
   * line never carries the hook's own), so the purge after it does not run and every row the
   * step wrote so far, the hook's own marks included, goes back. Whether it threw is kept apart
   * from what it threw: `throw undefined` (or null, 0, '', false) blocks the step like an Error.
   *
   * A hook that is not a plain synchronous function broke the contract, and is refused like a
   * throw (logged as a TypeError). An async or generator function is refused before it is
   * called, by its tag or its prototype, so none of its work starts: an async body would write
   * its marks after the step's rollback, a generator body never. One disguised past both (its
   * own tag and a swapped prototype) is refused when it returns: a generator by the iterator it
   * hands back, whose body has not run, so the purge never goes ahead without its marks. A
   * function that returns a promise is refused once it has returned, since nothing says it has
   * marked anything; only its synchronous writes go back, and how the promise settles later is
   * dropped (watchThenable), never an unhandled rejection.
   */
  function beforeLeadLeaves(leadId) {
    let threw = false;
    let failure;
    const refuse = (err) => { if (!threw) { threw = true; failure = err; } };
    try {
      const fn = hooks?.onLeadLeaving;
      if (typeof fn !== 'function') return;
      if (isNotSync(fn)) {
        refuse(new TypeError('onLeadLeaving is not a synchronous function'));
      } else {
        const out = fn.call(hooks, leadId);
        if (out !== null && (typeof out === 'object' || typeof out === 'function')) {
          const then = out.then;
          if (typeof then === 'function') {
            refuse(new TypeError('onLeadLeaving returned a promise'));
            watchThenable(out, then, () => {});
          } else if (typeof out.next === 'function') {
            refuse(new TypeError('onLeadLeaving returned an iterator'));
          }
        }
      }
    } catch (err) {
      refuse(err);
    }
    if (threw) {
      hookFailed('onLeadLeaving', leadId, failure);
      throw new Error('onLeadLeaving failed; the chat stays in the inbox');
    }
  }

  /* -------------------- responses -------------------- */

  /** A page: the one kind of answer whose CSP opens our own script, worker, fetches and manifest (P3-1). */
  function sendHtml(res, status, html, extra = {}) {
    const body = Buffer.from(html, 'utf8');
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': body.length,
      ...PAGE_SECURITY_HEADERS,
      ...extra,
    });
    res.end(body);
  }

  /** One of the fixed app files (P3-2): public, GET/HEAD only, never cached. */
  function sendAsset(req, res, asset, p) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, HEAD' });
    res.writeHead(200, {
      'Content-Type': asset.type,
      'Content-Length': asset.body.length,
      ...SECURITY_HEADERS,
      ...(p === '/dashboard/sw.js' ? { 'Content-Security-Policy': WORKER_CSP } : {}),
    });
    res.end(req.method === 'HEAD' ? undefined : asset.body);
  }

  function sendJson(res, status, payload, extra = {}) {
    const body = Buffer.from(JSON.stringify(payload ?? null), 'utf8');
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
      ...SECURITY_HEADERS,
      ...extra,
    });
    res.end(body);
  }

  /**
   * Answer a body this route would not take.
   *
   * An oversized one is never finished being read, so the connection goes with the
   * answer: `Connection: close` makes Node end the socket once the 413 is out, rather
   * than leaving the unread remainder sitting on a keep-alive connection until the
   * request timeout clears it. The close is a FIN after the response — destroying the
   * socket outright would race the client's read of the very answer explaining why.
   */
  function refuseBody(req, res, parsed) {
    if (parsed.status === 413) return sendJson(res, 413, { error: parsed.error }, { Connection: 'close' });
    return sendJson(res, parsed.status, { error: parsed.error });
  }

  /** 303, so a re-load of the result page does not re-post the form. */
  function redirect(res, location, status = 303, extra = {}) {
    res.writeHead(status, { Location: location, 'Content-Length': '0', ...SECURITY_HEADERS, ...extra });
    res.end();
  }

  /** 302 for a navigation that never got started; 303 after a form post. */
  const toLogin = (res, query = '', status = 302) => redirect(res, `/dashboard/login${query}`, status);

  /* -------------------- login return-to (DESIGN §3.3) -------------------- */

  /** `query` with the return-to added, when there is one. */
  const withNext = (query, next) => (next ? `${query}${query ? '&' : '?'}next=${encodeURIComponent(next)}` : query);
  const nextAttributes = 'HttpOnly; Secure; SameSite=Lax; Path=/dashboard/login';
  function addSetCookie(res, value) {
    const existing = res.getHeader?.('Set-Cookie');
    const list = existing === undefined ? [] : (Array.isArray(existing) ? existing : [existing]);
    res.setHeader('Set-Cookie', [...list, value]);
  }
  const cookiesOf = (req) => parseCookies(req.headers.cookie);
  /** The browser's return-to cookie, checked like the field: the server set it, but a sibling host can plant one. */
  const nextCookie = (req) => {
    const jar = cookiesOf(req);
    return Object.hasOwn(jar, NEXT_COOKIE_NAME) ? loginNext(jar[NEXT_COOKIE_NAME]) : null;
  };
  const hasNextCookie = (req) => Object.hasOwn(cookiesOf(req), NEXT_COOKIE_NAME);
  const setNextCookie = (res, next) => addSetCookie(res, `${NEXT_COOKIE_NAME}=${encodeURIComponent(next)}; ${nextAttributes}; Max-Age=${CODE_TTL_MS / 1000}`);
  /** Cleared only when the browser has one: a login without a return-to sends exactly the cookies it did before. */
  const clearNextCookie = (req, res) => { if (hasNextCookie(req)) addSetCookie(res, `${NEXT_COOKIE_NAME}=; ${nextAttributes}; Max-Age=0`); };

  /* -------------------- gates -------------------- */

  /** The origins this API answers on: its public name, and the host it was asked for. */
  function ownOrigins(req) {
    const host = String(req.headers.host ?? '').trim();
    const out = new Set();
    if (cfg.publicApi) out.add(String(cfg.publicApi).replace(/\/+$/, ''));
    if (host) { out.add(`https://${host}`); out.add(`http://${host}`); }
    return out;
  }

  /** True unless the browser stated an origin (or referer) that is not ours. */
  function sameOrigin(req) {
    const own = ownOrigins(req);
    // `Origin` is authoritative when the browser sends it, which it does on every
    // cross-origin POST. `Origin: null` — a sandboxed iframe, a `data:` URL — is not
    // one of ours, so it is refused like any other foreign origin. `SameSite=Lax`
    // would keep the cookie off those requests anyway; this is the check not
    // depending on it.
    //
    // This is only safe to state that plainly because `Referrer-Policy` is now
    // `same-origin`. Under `no-referrer` Chrome sent `Origin: null` on the login
    // form's OWN same-origin POST — the browser has no referrer to derive an origin
    // from — so the owner's real login was indistinguishable from a sandboxed frame
    // and was refused. Verified in a real browser: `no-referrer` produced
    // `Origin: null`, `same-origin` produced the page's own origin.
    const origin = req.headers.origin;
    if (origin !== undefined) return own.has(String(origin).trim().replace(/\/+$/, ''));
    // No `Origin` header at all — some browsers omit it on a same-site form POST. A
    // `Referer` naming a different site is still evidence of a cross-site post; an
    // unparseable one is not evidence of anything, and the cookie and the write
    // marker still stand behind this check.
    const referer = req.headers.referer;
    if (!referer) return true;
    try { return own.has(new URL(referer).origin); } catch { return true; }
  }

  /**
   * The write marker. See the module header for what it is and is not worth: the header
   * form is a barrier, the hidden field is not a token. A proxy that adds the header to
   * one that is already there hands us `"1, 1"`, so only the first value is read.
   */
  const hasMarker = (req, fields) =>
    String(req.headers['x-bona-dash'] ?? '').split(',')[0].trim() === '1' ||
    String(fields?._dash ?? '') === '1';

  const sessionToken = (req) => authenticator.readCookie(req);
  /**
   * The active member behind this request's cookie, or null. `check()` reads the
   * `users` row every time, so a deactivated person is out on their very next request.
   */
  const currentUser = (req) => {
    const token = sessionToken(req);
    return token ? authenticator.check(token) : null;
  };
  const signedIn = (req) => Boolean(currentUser(req));

  /**
   * Read and parse a write body. `drainFormTo` applies to a form body only (readBody's
   * `drainTo`); a JSON one over `maxBytes` is always left unread.
   * A form's `repeated`: the names it carries more than once (`fields` keeps the last; the AI spend limits refuse them).
   * @returns {{ ok: true, fields: object, form: boolean, repeated?: Set<string> } | { ok: false, status: number, error: string, form?: boolean, drained?: boolean }}
   */
  async function fieldsOf(req, maxBytes = maxBodyBytes, { drainFormTo = 0 } = {}) {
    const ct = req.headers['content-type'];
    const form = isForm(ct);
    if (!form && !isJson(ct)) return { ok: false, status: 415, error: 'unsupported_media_type' };
    let text;
    try {
      text = await readBody(req, maxBytes, { drainTo: form ? drainFormTo : 0 });
    } catch (err) {
      if (err?.code === 'BODY_TOO_LARGE') return { ok: false, status: 413, error: 'payload_too_large', form, drained: err.drained === true };
      return { ok: false, status: 400, error: 'bad_request' };
    }
    if (form) {
      const params = new URLSearchParams(text);
      // The names a form sends more than once (one pass: a body is up to maxBodyBytes of names).
      const seen = new Set();
      const repeated = new Set();
      for (const k of params.keys()) (seen.has(k) ? repeated : seen).add(k);
      return { ok: true, form: true, fields: Object.fromEntries(params), repeated };
    }
    try {
      const parsed = text.trim() ? JSON.parse(text) : {};
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, status: 400, error: 'bad_request' };
      return { ok: true, form: false, fields: parsed };
    } catch {
      return { ok: false, status: 400, error: 'invalid_json' };
    }
  }

  /* -------------------- login -------------------- */

  const uaOf = (req) => String(req.headers['user-agent'] ?? '').slice(0, 300) || null;

  function loginView(req, url) {
    const step = url.searchParams.get('step') === 'code' ? 'code' : 'request';
    const error = url.searchParams.get('error');
    const sent = url.searchParams.get('sent') === '1';
    // The number a phone approving by the link must pick, while this browser's challenge is live
    // (a decoy has one too: the page reads the same for anyone).
    const match = step === 'code' ? authenticator.matchNumber(authenticator.readTryCookie(req)) : null;
    const next = loginNext(url.searchParams.get('next'));
    // Continue with Google / Zoho / Microsoft (2026-12-13 easy-staff-sign-in design §1): the configured ones only.
    return loginPage({ step, error: knownError(error), sent, next, match, providers: signin.loginProviders(next), qr: signin.loginQr() });
  }

  async function loginCode({ req, res, ip }) {
    // Origin first: the login is the one surface a stranger reaches, and a stranger must
    // not be able to make this process buffer and parse their body before being refused.
    if (!sameOrigin(req)) {
      log({ level: 'warn', evt: 'dash.origin_rejected', path: '/dashboard/login/code', ip });
      return toLogin(res, '?error=forbidden', 303);
    }
    const parsed = await fieldsOf(req);
    if (!parsed.ok) return refuseBody(req, res, parsed);
    // The login form's hidden return-to (DESIGN §3.3); anything else is no return-to at all.
    const next = loginNext(parsed.fields.next);
    const out = await authenticator.requestCode({ phone: parsed.fields.phone, ip });
    // Every code request decides the return-to, whatever its outcome: a refused one (a limit)
    // leaves the earlier code and its try nonce live, so an earlier lead's cookie must not
    // outlast a request that did not name it. A valid next sets it; anything else clears it.
    if (next) setNextCookie(res, next);
    else clearNextCookie(req, res);
    if (!out.ok) {
      // A number that is not a number goes back to the first step to be retyped; a limit
      // stays on the code step (a code may already be on its way).
      const step = out.error === 'bad_phone' ? '' : 'step=code&';
      return toLogin(res, withNext(`?${step}error=${encodeURIComponent(out.error)}`, next), 303);
    }
    // The nonce is what lets this browser — and only this browser — spend the code's
    // five attempts. See the header of `auth.mjs`.
    authenticator.setTryCookie(res, out.nonce);
    return toLogin(res, withNext('?step=code&sent=1', next), 303);
  }

  async function loginVerify({ req, res, ip }) {
    // Before the body is read only the cookie can say where the login was going.
    const carried = nextCookie(req);
    if (!sameOrigin(req)) {
      log({ level: 'warn', evt: 'dash.origin_rejected', path: '/dashboard/login/verify', ip });
      return toLogin(res, withNext('?step=code&error=forbidden', carried), 303);
    }
    if (!limiters.verify.take(`dashverify:${ip}`).ok) return toLogin(res, withNext('?step=code&error=rate_limited', carried), 303);
    const parsed = await fieldsOf(req);
    if (!parsed.ok) return refuseBody(req, res, parsed);
    // A form that names a return-to decides it: one that is not a deep link is none at all, and
    // an earlier login's cookie must not take its place. Only a form without the field uses it.
    const given = Object.hasOwn(parsed.fields, 'next');
    const next = given ? loginNext(parsed.fields.next) : carried;
    let dropped = false;
    const dropNext = () => { if (!dropped) { dropped = true; clearNextCookie(req, res); } };
    if (given && !next) dropNext();

    const nonce = authenticator.readTryCookie(req);
    const device = signin.deviceFor(req);
    const out = authenticator.verify(parsed.fields.code, uaOf(req), { nonce, device });
    if (!out.ok) {
      // The owner's history (design §9): a refused try of a member's code; a decoy's or a missing one writes nothing.
      // Written after the response, so the answer takes no longer for a member than for a decoy.
      signin.recordFailure({ userId: authenticator.challengeUser(nonce), method: 'code', result: codeResult(out.error), label: device.label }, { later: true });
      // A burnt or spent code is finished; take its nonce with it rather than leaving a
      // cookie that can only ever produce the same refusal.
      if (out.error === 'attempts' || out.error === 'used' || out.error === 'expired') {
        authenticator.clearTryCookie(res);
        dropNext();
      }
      return toLogin(res, withNext(`?step=code&error=${encodeURIComponent(out.error)}`, next), 303);
    }
    authenticator.clearTryCookie(res);
    dropNext();
    authenticator.setCookie(res, out.token);
    signin.afterSignIn({ res, user: out.user, method: 'code', device, token: out.token });
    return redirect(res, next ?? '/dashboard');
  }

  /* -------------------- the tap-to-sign-in link (2026-12-13 spec §2) -------------------- */

  /**
   * `/dashboard/login/link/<token>` and its `/approve`. A GET or HEAD only reads: the live link's
   * page is one "Sign in" button posting back here, so a link preview or a scanner changes
   * nothing. A POST, behind our origin and the write marker like every write, either signs in the
   * browser that asked for the code (its try nonce) or, anywhere else, offers the number pick; the
   * pick approves the waiting browser or burns the challenge. The token goes only to auth.mjs:
   * never into a log line (LINK_LOG_PATH), a redirect, a cookie or a page other than the form
   * posting back to this same address.
   */
  async function linkRoute({ req, res, ip, token, approve }) {
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (req.method !== 'POST' && (approve || !read)) return sendJson(res, 405, { error: 'method_not_allowed' }, LINK_HEADERS);
    const logPath = approve ? `${LINK_LOG_PATH}/approve` : LINK_LOG_PATH;
    const forbidden = () => redirect(res, '/dashboard/login?error=forbidden', 303, LINK_HEADERS);
    if (!read && !sameOrigin(req)) {
      log({ level: 'warn', evt: 'dash.origin_rejected', path: logPath, ip });
      return forbidden();
    }
    if (!limiters.link.take(`dashlink:${ipBucket(ip)}`).ok) {
      return sendHtml(res, 429, linkLimitedPage(), { ...LINK_HEADERS, 'Retry-After': '60' });
    }
    // Only a live link's token is ever written back, and only as the form's own address.
    const self = `/dashboard/login/link/${token}`;
    if (read) return sendHtml(res, 200, authenticator.linkState(token) === 'live' ? linkPage({ action: self }) : linkGonePage(), LINK_HEADERS);

    const parsed = await fieldsOf(req);
    if (!parsed.ok) return refuseBody(req, res, parsed);
    if (!hasMarker(req, parsed.fields)) {
      log({ level: 'warn', evt: 'dash.marker_missing', path: logPath, ip });
      return forbidden();
    }
    if (approve) {
      const out = authenticator.linkApprove(token, parsed.fields.pick);
      const page = out.ok ? linkDonePage() : out.error === 'mismatch' ? linkMismatchPage() : linkGonePage();
      return sendHtml(res, 200, page, LINK_HEADERS);
    }
    const device = signin.deviceFor(req);
    const out = authenticator.linkSignIn(token, { nonce: authenticator.readTryCookie(req), ua: uaOf(req), device });
    if (out.ok) {
      signin.afterSignIn({ res, user: out.user, method: 'link', device, token: out.token });
      // The browser that asked: in at once, to where its login was going (the return-to cookie the
      // code step set; this form carries no field), its try nonce and return-to spent with the code.
      const next = nextCookie(req);
      authenticator.clearTryCookie(res);
      clearNextCookie(req, res);
      authenticator.setCookie(res, out.token);
      return redirect(res, next ?? '/dashboard', 303, LINK_HEADERS);
    }
    if (out.error === 'other_browser') {
      return sendHtml(res, 200, linkApprovePage({ action: `${self}/approve`, choices: out.choices }), LINK_HEADERS);
    }
    return sendHtml(res, 200, linkGonePage(), LINK_HEADERS);
  }

  /**
   * `POST /dashboard/login/wait`: the asking browser's question "has my phone approved?", by its
   * try nonce and nothing else. login.js asks it as JSON every 2 s; the code page's "I approved it"
   * button asks it once as a form. A decoy is 'waiting' until it expires, like a real one nobody
   * approved. Approved → the session cookie here, the try nonce and return-to cleared.
   */
  async function loginWait({ req, res, ip }) {
    const form = isForm(req.headers['content-type']);
    const carried = nextCookie(req);
    const toCode = (error) => toLogin(res, withNext(`?step=code&error=${error}`, carried), 303);
    if (!sameOrigin(req)) {
      log({ level: 'warn', evt: 'dash.origin_rejected', path: '/dashboard/login/wait', ip });
      return form ? toCode('forbidden') : sendJson(res, 403, { error: 'forbidden' });
    }
    if (!limiters.wait.take(`dashwait:${ipBucket(ip)}`).ok) {
      return form ? toCode('rate_limited') : sendJson(res, 429, { error: 'rate_limited' }, { 'Retry-After': '30' });
    }
    const parsed = await fieldsOf(req);
    if (!parsed.ok) return refuseBody(req, res, parsed);
    if (!hasMarker(req, parsed.fields)) return parsed.form ? toCode('forbidden') : sendJson(res, 403, { error: 'forbidden' });
    // Already signed in (the link tapped in another tab of this browser, say): the old code tab goes to the Desk. No new
    // session, and the challenge is neither collected nor burnt.
    if (currentUser(req)) return parsed.form ? redirect(res, '/dashboard') : sendJson(res, 200, { state: 'in', next: '/dashboard' });
    const device = signin.deviceFor(req);
    const out = authenticator.collect(authenticator.readTryCookie(req), uaOf(req), { device });
    if (out.state === 'in') {
      signin.afterSignIn({ res, user: out.user, method: 'link', device, token: out.token });
      authenticator.clearTryCookie(res);
      clearNextCookie(req, res);
      authenticator.setCookie(res, out.token);
      const next = carried ?? '/dashboard';
      return parsed.form ? redirect(res, next) : sendJson(res, 200, { state: 'in', next });
    }
    if (parsed.form) return toCode(out.state === 'waiting' ? 'not_yet' : 'expired');
    return sendJson(res, 200, { state: out.state === 'waiting' ? 'waiting' : 'expired' });
  }

  /* -------------------- passkeys (2026-12-13 spec §3) -------------------- */

  /** Every passkey refusal, whatever went wrong: one answer, so no failure tells one case from another. */
  const PASSKEY_FAILED = { error: 'passkey_failed' };
  const readPkCookie = (req) => cookiesOf(req)[PK_COOKIE_NAME] ?? null;
  /** A refusal, logged by its step and a fixed reason (a WebAuthnError code or the route's own word), never an input. */
  const passkeyFailed = (res, step, reason) => {
    log({ level: 'warn', evt: 'dash.passkey_failed', step, reason });
    return sendJson(res, 400, PASSKEY_FAILED);
  };

  /**
   * `POST /dashboard/login/passkey/options` and `/verify` (spec §3.3), signed out. Our origin, the `X-Bona-Dash`
   * header (no form can set it: a field is not enough here) and a JSON body, 20 a 10 minutes per address for each.
   *
   * Options: a `get` challenge bound to a fresh `bona_dash_pk` cookie, `userVerification: 'required'` and an empty
   * `allowCredentials` (the device offers its own passkeys for this site: no list of anyone's credentials is ever sent).
   *
   * Verify: the challenge behind the cookie is spent first, whatever follows (and the cookie cleared). Then the
   * credential by its id, its member (active), and webauthn.mjs `verifyAssertion` with the user handle required (an
   * empty allowCredentials is the discoverable flow, where WebAuthn §7.2 step 6 says the handle MUST be present). The
   * new counter and the session (auth.mjs `sessionFor`: thirty days, touchLogin, audit `login` via passkey) are one
   * transaction. A counter that went back is a possible clone: refused and logged as `dash.passkey_counter`. Every
   * failure is the same 400; the log line names the step and a fixed reason only.
   */
  async function passkeyLogin({ req, res, ip, step }) {
    const path = `/dashboard/login/passkey/${step}`;
    if (!sameOrigin(req)) {
      log({ level: 'warn', evt: 'dash.origin_rejected', path, ip });
      return sendJson(res, 403, { error: 'forbidden' });
    }
    if (!hasMarker(req, null)) {
      log({ level: 'warn', evt: 'dash.marker_missing', path, ip });
      return sendJson(res, 403, { error: 'forbidden' });
    }
    if (!limiters.passkey.take(`dashpk:${step}:${ipBucket(ip)}`).ok) return sendJson(res, 429, { error: 'rate_limited' }, { 'Retry-After': '60' });
    if (!isJson(req.headers['content-type'])) return sendJson(res, 415, { error: 'unsupported_media_type' });
    const parsed = await fieldsOf(req);
    if (!parsed.ok) return refuseBody(req, res, parsed);

    if (step === 'options') {
      if (!webauthnSite) return passkeyFailed(res, 'signin', 'no_site');
      const { nonce, challenge } = passkeyStore().newChallenge('get');
      addSetCookie(res, pkCookieValue(nonce));
      return sendJson(res, 200, { publicKey: { challenge, rpId: webauthnSite.rpId, userVerification: 'required', allowCredentials: [], timeout: CHALLENGE_TTL_MS } });
    }

    const f = parsed.fields;
    const ch = passkeyStore().takeChallenge(readPkCookie(req), 'get');
    addSetCookie(res, clearedPkCookie());
    if (!ch || !webauthnSite) return passkeyFailed(res, 'signin', 'challenge');
    const key = passkeyStore().find(f.credId);
    if (!key) return passkeyFailed(res, 'signin', 'unknown');
    const user = team.getUser(key.user_id);
    // From here the key names a person: a refusal is a Sign-ins row for them (design §9), written after the answer.
    // An unknown key names nobody and writes none.
    const refused = (reason) => {
      if (user) signin.recordFailure({ userId: user.user_id, method: 'passkey', result: 'refused', label: signin.deviceFor(req).label }, { later: true });
      return passkeyFailed(res, 'signin', reason);
    };
    if (!user || !user.active || !user.webauthn_id) return refused('user');
    let signCount;
    try {
      ({ signCount } = verifyAssertion({
        clientDataJSON: f.clientDataJSON, authenticatorData: f.authenticatorData, signature: f.signature, userHandle: f.userHandle ?? null,
        expectedChallenge: ch.challenge, origin: webauthnSite.origin, rpId: webauthnSite.rpId,
        publicKey: key.public_key, alg: key.alg, storedCount: key.sign_count, expectedUserHandle: user.webauthn_id, requireUserHandle: true,
      }));
    } catch (err) {
      const reason = err instanceof WebAuthnError ? err.code : 'error';
      if (reason === 'counter') log({ level: 'warn', evt: 'dash.passkey_counter', role: user.role });
      return refused(reason);
    }
    const device = signin.deviceFor(req);
    const out = db.transaction(() => {
      if (!passkeyStore().touch(key.cred_id, signCount, { from: key.sign_count })) return { ok: false, error: 'moved' };
      return authenticator.sessionFor(user.user_id, uaOf(req), 'passkey', { device });
    });
    if (!out.ok) return refused(out.error);
    signin.afterSignIn({ res, user: out.user, method: 'passkey', device, token: out.token });
    // In, to where the login was going: the login page's hidden return-to (login.js sends it; a signed-out deep link sets
    // no cookie), else the cookie the code step set; only a return-to path counts. Any code step of this browser spent.
    const next = loginNext(f.next) ?? nextCookie(req) ?? '/dashboard';
    authenticator.clearTryCookie(res);
    clearNextCookie(req, res);
    authenticator.setCookie(res, out.token);
    return sendJson(res, 200, { ok: true, next });
  }

  /**
   * Logging out ends a session on the server, so it is a POST behind the same marker
   * and origin check as every other write. `SameSite=Lax` sends the cookie on a
   * top-level GET navigation, which would have let any page on the internet log the
   * owner out with a link; the GET here only offers the button.
   */
  async function logout({ req, res, ip }) {
    if (!sameOrigin(req)) {
      log({ level: 'warn', evt: 'dash.origin_rejected', path: '/dashboard/logout', ip });
      return toLogin(res, '?error=forbidden', 303);
    }
    const parsed = await fieldsOf(req);
    if (!parsed.ok) return refuseBody(req, res, parsed);
    if (!hasMarker(req, parsed.fields)) return toLogin(res, '?error=forbidden', 303);
    const token = sessionToken(req);
    if (token) {
      // This device's alerts end with its session (P3-5); the member's other devices keep
      // theirs. The subscriptions are keyed by the session's hash, never the token itself.
      alerts?.forgetSession(tokenHash(token));
      authenticator.logout(token, currentUser(req));
    }
    authenticator.clearCookie(res);
    authenticator.clearTryCookie(res);
    // Always: the browser never sends this cookie here (its Path is /dashboard/login), so the request cannot show it (Codex r4).
    addSetCookie(res, `${NEXT_COOKIE_NAME}=; ${nextAttributes}; Max-Age=0`);
    return toLogin(res, '', 303);
  }

  /* -------------------- read models -------------------- */

  const listingRows = () => statistics.listingFunnel(inventory);

  /** Which keys this process can see. Booleans only — never a value, never a prefix. */
  function keyPresence() {
    const env = cfg.env ?? {};
    return [
      { label: 'Meta — pixel id', present: Boolean(cfg.metaPixelId) },
      { label: 'Meta — Conversions API token', present: Boolean(cfg.metaCapiToken) },
      { label: 'Meta — test event code', present: Boolean(cfg.metaTestEventCode), note: 'optional, for Events Manager testing' },
      { label: 'GA4 — measurement id', present: Boolean(cfg.ga4MeasurementId) },
      { label: 'GA4 — Measurement Protocol secret', present: Boolean(cfg.ga4ApiSecret) },
      { label: 'Snapchat — pixel id', present: Boolean(cfg.snapPixelId) },
      { label: 'Snapchat — Conversions API token', present: Boolean(cfg.snapCapiToken) },
      { label: 'TikTok Accounts — app id', present: Boolean(cfg.tiktokAccountsAppId) },
      { label: 'TikTok Accounts — app secret', present: Boolean(cfg.tiktokAccountsAppSecret) },
      { label: 'TikTok Accounts — authorization URL', present: Boolean(cfg.tiktokAccountsAuthUrl) },
      { label: 'TikTok — Pixel ID', present: Boolean(cfg.tiktokPixelId) },
      { label: 'TikTok — Events API token', present: Boolean(cfg.tiktokEventsToken) },
      { label: 'TikTok — test mode', present: Boolean(cfg.tiktokTestEventCode), note: cfg.tiktokTestEventCode ? 'Test events only; remove code before production measurement' : 'No test code' },
      { label: 'Retell — API key', present: Boolean(cfg.retellApiKey) },
      { label: 'Retell — tool token', present: Boolean(cfg.toolToken) },
      { label: 'Evolution — owner WhatsApp', present: Boolean(env.EVOLUTION_API_URL && env.EVOLUTION_API_KEY), note: 'sends the login code and the lead notes' },
      { label: 'Phone alerts — VAPID keys', present: Boolean(alerts?.configured), note: 'generated once on the VPS by bin/vapid-keys.mjs' },
    ];
  }

  /**
   * The last row each destination accepted. `fanout.ts` is when the row was queued
   * rather than when it went out, which for a queue that drains every twenty seconds
   * is the same answer to within a coffee sip.
   */
  function lastAccepted() {
    const out = {};
    const stmt = db.db.prepare("SELECT event_id, ts FROM fanout WHERE dest = ? AND status = 'sent' ORDER BY ts DESC, rowid DESC LIMIT 1");
    for (const dest of ['meta', 'ga4', 'snap', 'tiktok']) {
      const row = stmt.get(dest);
      out[dest] = row ? { event_id: row.event_id, ts: row.ts } : null;
    }
    return out;
  }

  /**
   * The WhatsApp poller lives on another branch, so its shape is read defensively:
   * a missing poller is "not running here", never a 500 on the Integrations page.
   */
  function pollerStatus() {
    const poller = app?.poller;
    if (!poller) return null;
    try {
      // The real poller (lib/wa-poller.mjs) reports `status()` with `lagS` in seconds; an older
      // or injected shape may offer `health()` with `lag` in milliseconds. Read either.
      const raw = typeof poller.status === 'function' ? poller.status()
        : typeof poller.health === 'function' ? poller.health() : poller;
      const health = raw && typeof raw === 'object' && raw.lagS !== undefined && raw.lag === undefined
        ? { ...raw, lag: raw.lagS === null ? null : raw.lagS * 1000 } : raw;
      if (!health || typeof health !== 'object') return null;
      const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
      const lastRun = n(health.lastRun ?? health.last_run);
      return {
        lastRun,
        lag: n(health.lag) ?? (lastRun === null ? null : Math.max(0, now() - lastRun)),
        unmatched: n(health.unmatched),
      };
    } catch (err) {
      log({ level: 'warn', evt: 'dash.poller_health_failed', error: String(err?.message ?? err).slice(0, 200) });
      return null;
    }
  }

  function fanoutView() {
    const counts = (() => { try { return db.fanoutCounts(); } catch { return { pending: 0, sent: 0, failed: 0, skipped: 0 }; } })();
    const dests = (() => { try { return fanout?.dests?.() ?? { meta: false, ga4: false, snap: false, tiktok: false }; } catch { return { meta: false, ga4: false, snap: false, tiktok: false }; } })();
    return { counts, dests };
  }

  /* -------------------- who sees which lead -------------------- */
  //
  // An owner sees every lead. Anyone else sees only the leads of the Bona inbox: `in`, and
  // not under a colleague's or a never-list number (lib/team.mjs `isExcludedLead`). Every
  // other lead — a guess on the Unsure list, "not a client", one nobody has placed yet, a
  // TK or private chat that is a lead only for the statistics — is to them a lead that does
  // not exist: on no list, in no count, and 404 on its page, its JSON and its stage and
  // note writes. Its touchpoints keep the first message's snippet, so they are never shown
  // either. The aggregates (charts, sources, pipeline counts, response times) stay as they
  // are: numbers, with no person in them.

  const ownerSees = (me) => me?.role === 'owner';
  /** A lead of the Bona inbox: the only kind a staff member sees. */
  const inBonaInbox = (lead) => Boolean(lead) && lead.inbox_state === 'in' && !isExcludedLead(team, db, lead);
  /** The lead as `me` may see it, else null — the same null as a lead that does not exist. */
  function leadFor(me, leadId) {
    const lead = db.getLead(leadId);
    return lead && (ownerSees(me) || inBonaInbox(lead)) ? lead : null;
  }
  /** Rows per read of a staff member's filtered list: the most `waitingLeads` gives at once. */
  const STAFF_PAGE = 500;
  /**
   * Every lead `page` gives that a staff member may see, in its order: `in` leads from SQL,
   * each then put to the exclusion test, read to the end so a count is a count, not a slice.
   * @param {(o: { inboxState: 'in', limit: number, offset: number }) => object[]} page
   */
  function staffRows(page) {
    const out = [];
    for (let offset = 0; ; offset += STAFF_PAGE) {
      const rows = page({ inboxState: 'in', limit: STAFF_PAGE, offset });
      for (const lead of rows) if (inBonaInbox(lead)) out.push(lead);
      if (rows.length < STAFF_PAGE) return out;
    }
  }

  /** Every row `page` gives, read to the end: an owner's own list, with no exclusion test (they see every lead). */
  function everyRow(page) {
    const out = [];
    for (let offset = 0; ; offset += STAFF_PAGE) {
      const rows = page({ limit: STAFF_PAGE, offset });
      out.push(...rows);
      if (rows.length < STAFF_PAGE) return out;
    }
  }

  /* -------------------- HTML pages -------------------- */

  /** The Desk's "Use Face ID next time" card (spec §3.2): no passkey yet, and no "Not now" from this browser in 30 days. */
  const PK_LATER_COOKIE = 'bona_pk_later';
  const pkOfferFor = (req, me) => Boolean(webauthnSite) && cookiesOf(req)[PK_LATER_COOKIE] !== '1' && passkeyStore().count(me.user_id) === 0;

  function overview({ req, res, url, me }) {
    const days = Math.max(1, Math.min(90, Number(url.searchParams.get('days')) || 14));
    // Every section is fetched defensively: one failing aggregate must not take the
    // whole desk page down, and the queue at the top is the part the owner actually
    // needs. `waitingTotal` is a real COUNT(*) — `waiting` is capped at 50, so its
    // length is a slice and must never be rendered as the headline number. A staff
    // member's queue is the Bona inbox's leads only, counted row by row.
    const safe = (label, fn, fallback) => {
      try {
        return fn();
      } catch (err) {
        log({ level: 'warn', evt: 'dash.section_failed', section: label, error: String(err?.message ?? err).slice(0, 200) });
        return fallback;
      }
    };
    const tasksPage = Math.max(0,Math.min(100000,Math.floor(Number(url.searchParams.get('tasks_page')))||0));
    const staffWaiting = ownerSees(me) ? null : safe('waiting', () => staffRows((o) => db.waitingLeads(o)), null);
    return sendHtml(res, 200, overviewPage({
      days,
      tasks: ownerSees(me) ? safe('tasks', () => openTasks(db,{offset:tasksPage*100}), []) : [],
      tasksPage, tasksTotal: ownerSees(me) ? safe('tasksTotal', () => countOpenTasks(db), 0) : 0,
      // A task's Telegram state shows only while the Telegram hand-off is on (2026-12-13 spec §1.6).
      telegramOn: safe('telegramOn', () => team.isOn('telegram_handoff') === true, false),
      daily: safe('daily', () => statistics.overviewDaily(days), []),
      sources: safe('sources', () => statistics.sources(), []),
      matchQuality: safe('matchQuality', () => statistics.matchQuality(), []),
      pipeline: safe('pipeline', () => statistics.pipeline(), []),
      responseTimes: safe('responseTimes', () => statistics.responseTimes(), { median_min: null, p90_min: null, count: 0 }),
      waiting: ownerSees(me) ? safe('waiting', () => db.waitingLeads({ limit: 50 }), []) : (staffWaiting ?? []).slice(0, 50),
      waitingTotal: ownerSees(me) ? safe('waitingTotal', () => db.countWaitingLeads(), null) : (staffWaiting?.length ?? null),
      now: now(),
      me,
      pkOffer: safe('pkOffer', () => pkOfferFor(req, me), false),
    }));
  }

  /**
   * "Not now" on the Desk's Face ID card: a cookie for this browser, 30 days, read only by the Desk (Path=/dashboard).
   * A write like any other: signed in, our origin, the marker.
   */
  async function pkLater({ req, res, ip, me }) {
    const refuse = () => sendHtml(res, 403, messagePage({ title: 'Not done', message: 'That request did not come from this page. Go back to the dashboard and try again.', me }));
    if (!sameOrigin(req)) {
      log({ level: 'warn', evt: 'dash.origin_rejected', path: '/dashboard/pk-later', ip });
      return refuse();
    }
    const parsed = await fieldsOf(req);
    if (!parsed.ok) return refuseBody(req, res, parsed);
    if (!hasMarker(req, parsed.fields)) return refuse();
    addSetCookie(res, `${PK_LATER_COOKIE}=1; HttpOnly; Secure; SameSite=Lax; Path=/dashboard; Max-Age=${30 * 86_400}`);
    // The card stands on both looks; `back` is one word, never an address.
    return redirect(res, parsed.fields.back === 'day' && look.mayOpen(me) ? '/dashboard/day' : '/dashboard');
  }

  /** Cards per column. The counts beside them are a COUNT(*), never this slice. */
  const BOARD_CARDS = 500;
  /** Leads on one page of the Leads list (?page=0, 1, ...). */
  const LIST_PAGE = 200;

  /** The Leads page's data for this person: the filter, one page of the list, and the counts. Both looks read it. */
  function leadList({ url, me }) {
    const stage = STAGES.includes(url.searchParams.get('stage')) ? url.searchParams.get('stage') : '';
    const q = String(url.searchParams.get('q') ?? '').slice(0, 100);
    const board = Object.fromEntries(STAGES.map((s) => [s, []]));
    // A staff member's board, list and total are the Bona inbox's leads only; the stage
    // counts are the pipeline's aggregate for everyone.
    const mine = ownerSees(me) ? null : staffRows((o) => db.listLeads(o));
    for (const lead of mine ? mine.slice(0, BOARD_CARDS) : db.listLeads({ limit: BOARD_CARDS })) board[lead.stage]?.push(lead);
    // The cards are the newest few hundred leads; the number on the column heading is the
    // truth. A count that quietly becomes a slice is worse than a slow page.
    const counts = Object.fromEntries(statistics.pipeline().map((p) => [p.stage, p.count]));
    const filter = { stage: stage || null, q: q || null };
    // The list is one page of LIST_PAGE; the "of N" and the waiting count are of every lead the filter matches, so
    // an old lead still owed a reply is counted even when it is not on this page (LOW wave bona-1-P2).
    const asked = Math.max(0, Math.min(100_000, Math.trunc(Number(url.searchParams.get('page'))) || 0));
    // A page past the end shows the last page (review r1, Codex C3).
    const lastPage = (n) => Math.max(0, Math.ceil(n / LIST_PAGE) - 1);
    const t = now();
    let page;
    let list;
    let listTotal;
    let waitingTotal;
    if (mine) {
      const all = staffRows((o) => db.listLeads({ ...o, ...filter }));
      listTotal = all.length;
      page = Math.min(asked, lastPage(listTotal));
      list = all.slice(page * LIST_PAGE, (page + 1) * LIST_PAGE);
      waitingTotal = all.filter((l) => waitState(l, t).waiting).length;
    } else {
      listTotal = db.countLeads(filter);
      page = Math.min(asked, lastPage(listTotal));
      list = db.listLeads({ ...filter, limit: LIST_PAGE, offset: page * LIST_PAGE });
      waitingTotal = db.countUnrepliedLeads(filter);
    }
    return {
      board,
      counts,
      leads: list,
      stage, q, now: t, total: mine ? mine.length : db.countLeads(),
      listTotal, waitingTotal, page, pageSize: LIST_PAGE,
    };
  }
  const leads = ({ res, url, me }) => sendHtml(res, 200, leadsPage({ ...leadList({ url, me }), me }));

  /**
   * The new look's board: `limit` leads of each stage, who moved or wrote last first, so a stage of old deals has its cards however
   * many new leads there are. Who sees what is `leadList`'s rule: `rows`, `mine` and `value` are of the leads this person may see,
   * `count` is the whole pipeline's for everyone.
   * @returns {{ total: number, stages: object[] }}
   */
  function boardFor(me, limit) {
    const values = ownerSees(me) ? statistics.stageValues() : null;
    const seen = ownerSees(me) ? null : staffRows((o) => db.listLeads({ ...o, active: true }));
    const stages = statistics.pipeline().map(({ stage, count }) => {
      if (!seen) return { stage, count, mine: count, value: values[stage] ?? 0, rows: db.listLeads({ stage, limit, active: true }) };
      const own = seen.filter((l) => l.stage === stage);
      return { stage, count, mine: own.length, value: own.reduce((n, l) => n + (Number(l.value_sar) || 0), 0), rows: own.slice(0, limit) };
    });
    return { total: seen ? seen.length : db.countLeads(), stages };
  }

  /** Everything one lead's page shows, for this person; null when they may not see it. Both looks read it. */
  function leadRecord(me, leadId) {
    const lead = leadFor(me, leadId);
    if (!lead) return null;
    const chatHidden = viaHidden(lead);
    return {
      lead, chatHidden, journey: statistics.leadJourney(leadId), tasks: tasksForLead(db, leadId), notifications: enquiryNotifications(db, leadId), calls: calls ? calls.forLead(lead) : [],
      agent: lead.handler_user_id ? team.getUser(lead.handler_user_id)?.name ?? null : null,
      canOpen: Boolean(inbox) && lead.inbox_state === 'in' && Boolean(lead.wa_jid || lead.wa_lid) && !chatHidden,
    };
  }

  function leadDetail({ res, url, me }, leadId) {
    const record = leadRecord(me, leadId);
    if (!record) return sendHtml(res, 404, messagePage({ title: 'Not found', message: 'No lead with that id.', me }));
    const saved = url.searchParams.get('ok');
    const error = url.searchParams.get('error');
    return sendHtml(res, 200, leadDetailPage({
      lead: record.lead,
      journey: record.journey,
      tasks: record.tasks,
      notifications: record.notifications,
      chatHidden: record.chatHidden,
      callsHtml: leadCallsPanel(record.calls),
      canDial: ownerSees(me) && dialOn(),
      saved: saved === 'stage' || saved === 'note' || saved === 'task' ? saved : null,
      error: knownError(error),
      now: now(),
      me,
    }));
  }

  /* -------------------- calls (2026-12-13 plan: every team member reads and listens; the owner deletes) -------------------- */

  /** The lead a call shows, as `me` may see it: the website call's own lead, else the lead with the caller's number. */
  function leadOfCall(me, call) {
    // A caller from a landline also finds a lead kept in the domestic form (lib/phone.mjs phoneForms).
    const lead = call.lead_id ? db.getLead(call.lead_id)
      : phoneForms(call.caller_e164).reduce((found, form) => found ?? db.getLeadByPhone(form), null);
    return lead ? leadFor(me, lead.lead_id) : null;
  }

  /** One page of the calls for this person: the filter, its count, and each call with the lead they may see. Both looks read it. */
  function callList({ url, me }) {
    const asked = url.searchParams.get('show');
    const show = CALL_SHOWS.includes(asked) ? asked : 'all';
    const q = String(url.searchParams.get('q') ?? '').trim().slice(0, 100);
    const found = q ? calls.search(q, { show, leadOf: (call) => leadOfCall(me, call) }) : null;
    const total = found ? found.length : calls.count(show);
    const pages = Math.max(1, Math.ceil(total / CALLS_PAGE));
    const page = Math.min(pages, Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1));
    const offset = (page - 1) * CALLS_PAGE;
    const rows = (found?.slice(offset, offset + CALLS_PAGE) ?? calls.list({ show, limit: CALLS_PAGE, offset })).map((call) => ({ call, lead: leadOfCall(me, call) }));
    const left = Math.min(999, Math.max(0, Number.parseInt(url.searchParams.get('left') ?? '0', 10) || 0));
    return { rows, show, q, page, total, ok: url.searchParams.get('ok') === 'deleted' ? 'deleted' : null, left };
  }

  function callsList({ res, url, me }) {
    if (!calls) return sendHtml(res, 404, messagePage({ title: 'Not found', message: 'There is no such page.', me }));
    return sendHtml(res, 200, callsPage({ ...callList({ url, me }), me }));
  }

  /** The homes a call asked about (else the ones it found), with their public page when the listing is still on the site. */
  function homesOf(call) {
    const d = call.details ?? {};
    const l = call.listings ?? {};
    let wanted = [...new Set([...(l.shown ?? []), ...(d.listing_ids ?? [])])];
    if (!wanted.length) wanted = [...new Set(l.found ?? [])];
    return wanted.slice(0, 20).map((id) => {
      let listing = null;
      try { listing = inventory?.find?.(id) ?? null; } catch { listing = null; }
      const found = listing && String(listing.id ?? '').toUpperCase() === id ? listing : null;
      const site = String(cfg.siteUrl ?? '').replace(/\/+$/, '');
      return {
        id, title: found?.title?.en ?? found?.title?.ar ?? null,
        url: found?.slug && site ? `${site}${propertyPath(found.slug, 'en')}` : null,
      };
    });
  }

  /** One call with the lead this person may see and the homes it was about, or null. Both looks read it. */
  function callRecord(me, callId) {
    const call = calls?.get(callId) ?? null;
    return call ? { call, lead: leadOfCall(me, call), homes: homesOf(call) } : null;
  }

  function callDetail({ res, url, me }, callId) {
    const record = callRecord(me, callId);
    if (!record) return sendHtml(res, 404, messagePage({ title: 'Not found', message: 'No call with that id.', me }));
    return sendHtml(res, 200, callDetailPage({ ...record, me, error: url.searchParams.get('error') ? 'failed' : null, canDial: ownerSees(me) && dialOn() }));
  }

  /**
   * A call's recording, to a signed-in member only (the dispatcher answers 401 before this). Byte ranges are served
   * (Safari on an iPhone plays nothing without them); never cached, never sniffed.
   */
  function callAudio({ req, res }, callId) {
    const found = calls?.audioFile(callId) ?? null;
    if (!found) return sendJson(res, 404, { error: 'not_found' });
    const size = found.bytes;
    const headers = { ...SECURITY_HEADERS, 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline' };
    let start = 0;
    let end = size - 1;
    let status = 200;
    const range = req.headers.range;
    if (typeof range === 'string') {
      const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(range.trim());
      if (m && (m[1] !== '' || m[2] !== '')) {
        if (m[1] === '') start = Math.max(0, size - Number(m[2]));
        else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
      }
      if (!m || (m[1] === '' && m[2] === '') || (m[1] === '' && Number(m[2]) === 0) || start > end || start >= size) {
        res.writeHead(416, { ...SECURITY_HEADERS, 'Content-Range': `bytes */${size}`, 'Content-Length': 0 });
        return res.end();
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    headers['Content-Length'] = end - start + 1;
    if (start === 0) log({ evt: 'dash.call_audio', callId });
    res.writeHead(status, headers);
    if (req.method === 'HEAD') return res.end();
    return new Promise((resolve) => {
      const stream = fs.createReadStream(found.file, { start, end });
      stream.on('error', () => { res.destroy(); resolve(); });
      res.on('close', () => { stream.destroy(); resolve(); });
      stream.pipe(res);
    });
  }

  /** The owner's delete of a call, or of every call from that person (a deletion request). */
  function callDelete({ res, fields, form, me }, callId) {
    if (!calls) return sendJson(res, 404, { error: 'not_found' });
    const scope = fields.scope === 'caller' ? 'caller' : 'call';
    const list = fields.back === 'day' && look.mayOpen(me) ? '/dashboard/day/calls' : '/dashboard/calls';
    // The new page's question names how many calls go (`count`): one that came since is not deleted unseen.
    if (scope === 'caller' && Object.hasOwn(fields, 'count') && asText(fields.count) !== String(calls.callerCount(callId))) {
      return answer(res, { form, back: `${list}/${encodeURIComponent(callId)}?error=calls_changed`, status: 409, payload: { error: 'calls_changed', stale: true } });
    }
    const out = calls.remove(callId, { scope });
    if (!out.ok) return answer(res, { form, back: `${list}/${encodeURIComponent(callId)}?error=failed`, status: out.status ?? 400, payload: { error: out.error } });
    audit?.record({ userId: me.user_id, action: 'call_delete', target: callId, meta: { scope, calls: out.calls, recordings: out.recordings, left: out.left ?? 0 } });
    return answer(res, { form, back: `${list}?ok=deleted${out.left ? `&left=${out.left}` : ''}`, status: 200, payload: { ok: true, calls: out.calls, recordings: out.recordings, left: out.left ?? 0 } });
  }

  /* -------------------- the Call button (2026-12-18 design §4.2) -------------------- */

  /** On only with the switch on AND a dial key (config: 32+ characters, distinct from every other setting). */
  const dialOn = () => Boolean(cfg.dialKey) && team.isOn('phone_dial');
  const DIAL_ID = /^[A-Za-z0-9_-]{1,64}$/;
  /**
   * `POST /v1/admin/dial` `{ lead_id }` or `{ call_id }` (exactly one), owner only (OWNER_WRITES), our origin, and the
   * `X-Bona-Dash: 1` HEADER on a JSON body: the `_dash` form field is not enough here, since a form is what another site
   * could post. The number is always the one this server holds (the lead's phone, or the phone call's caller), never one
   * from the body, and only a Saudi mobile or 011-017 landline (dial.mjs). -> 200 `{ ok, url }`: Bona's phone page with a
   * 2-minute signed ticket in the fragment, so no server log and no Referer sees it. 404 `off` (switch off or no key),
   * 404 `not_found`, 409 `no_number`, 429 `too_many`, 400 `bad_request`. The limits are only spent on a ticket: a refused
   * lookup spends nothing, and both buckets are asked before either is charged. Audited with the last 4 digits only.
   */
  function dialStart({ req, res, fields, form, me }) {
    const no = (status, error, extra) => sendJson(res, status, { ok: false, error }, extra);
    if (form || String(req.headers['x-bona-dash'] ?? '').split(',')[0].trim() !== '1') {
      log({ level: 'warn', evt: 'dash.marker_missing', path: '/v1/admin/dial' });
      return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'X-Bona-Dash: 1 is required on a JSON request' });
    }
    if (!dialOn()) return no(404, 'off');
    const hasLead = Object.hasOwn(fields, 'lead_id');
    const hasCall = Object.hasOwn(fields, 'call_id');
    if (hasLead === hasCall) return no(400, 'bad_request');
    const id = hasLead ? fields.lead_id : fields.call_id;
    if (typeof id !== 'string' || !(hasLead ? DIAL_ID.test(id) : CALL_ID_RE.test(id))) return no(400, 'bad_request');
    let number = null;
    let lead = null;
    let label = '';
    if (hasLead) {
      lead = leadFor(me, id);
      if (!lead) return no(404, 'not_found');
      number = dialNumber(lead.phone_e164);
      label = lead.name ?? '';
    } else {
      const call = calls ? calls.get(id) : null;
      if (!call) return no(404, 'not_found');
      // A website call has no number; a hidden-number call stores none.
      number = call.kind === 'phone' ? dialNumber(call.caller_e164) : null;
      lead = number ? leadOfCall(me, call) : null;
      label = lead?.name ?? (typeof call.details?.name === 'string' ? call.details.name : '');
    }
    if (!number) return no(409, 'no_number');
    const userKey = `dial:${me.user_id}`;
    const mine = limiters.dialUser.peek(userKey);
    const all = limiters.dialAll.peek('dial');
    if (!mine.ok || !all.ok) {
      log({ level: 'warn', evt: 'dash.dial_limited', which: mine.ok ? 'hour' : 'owner' });
      return no(429, 'too_many', { 'Retry-After': String(Math.max(mine.retryAfterS, all.retryAfterS)) });
    }
    limiters.dialUser.take(userKey);
    limiters.dialAll.take('dial');
    const ticket = mintDialTicket({ number, leadId: lead?.lead_id ?? '', label, userId: me.user_id, key: cfg.dialKey,
      now: Math.floor(now() / 1000) });
    const meta = { via: hasLead ? 'lead' : 'call', lead_id: lead?.lead_id ?? null, last4: last4(number) };
    audit?.record({ userId: me.user_id, action: 'dial', target: id, meta });
    log({ evt: 'dash.dial', ...meta });
    return sendJson(res, 200, { ok: true, url: dialUrl(cfg.deskOrigin || DESK_ORIGIN_DEFAULT, ticket) });
  }

  const listings = ({ res, me }) => sendHtml(res, 200, listingsPage({ rows: listingRows(), me }));

  /** How much of the spend ledger the page shows. The CPL table is unbounded and cheap. */
  const SPEND_WINDOW_DAYS = 90;

  /** The Ad spend page's data for the dates of the address. Both looks read it. */
  function spendView(url) {
    const today = dayKey(now());
    const fallbackFrom = dayKey(now() - SPEND_WINDOW_DAYS * 86_400_000);
    const requestedFrom = url.searchParams.get('from');
    const requestedTo = url.searchParams.get('to');
    let fromDay = isDay(requestedFrom) ? requestedFrom : fallbackFrom;
    let toDay = isDay(requestedTo) ? requestedTo : today;
    if (fromDay > toDay) [fromDay, toDay] = [toDay, fromDay];
    return {
      rows: db.listSpend({ fromDay, toDay }).reverse(), windowDays: SPEND_WINDOW_DAYS, campaigns: statistics.cplByCampaign(),
      roi: statistics.roi({ fromDay, toDay }), fromDay, toDay, today,
    };
  }

  function spend({ res, url, me }) {
    return sendHtml(res, 200, spendPage({ ...spendView(url), saved: url.searchParams.get('ok') === '1', error: knownError(url.searchParams.get('error')), me }));
  }

  async function integrations({ res, url, me }) {
    let retell = 'unknown';
    try { retell = probeRetell ? await probeRetell() : (cfg.retellApiKey ? 'unknown' : 'error'); } catch { retell = 'error'; }
    let dbOk = false;
    try { dbOk = db.ping(); } catch { dbOk = false; }
    // Read like the Desk's sections: a failing read is logged and the page opens without the list.
    let passkeys = [];
    try {
      passkeys = passkeyStore().list(me.user_id);
    } catch (err) {
      log({ level: 'warn', evt: 'dash.section_failed', section: 'passkeys', error: String(err?.message ?? err).slice(0, 200) });
    }
    return sendHtml(res, 200, integrationsPage({
      keys: keyPresence(),
      fanout: fanoutView(),
      retell,
      poller: pollerStatus(),
      lastAccepted: lastAccepted(),
      db: { ok: dbOk, file: db.file ?? null },
      me,
      // The member's own passkeys, never anyone else's (spec §3.4): staff manage theirs here.
      passkeys,
      ok: url.searchParams.get('ok'),
      error: url.searchParams.get('error'),
    }));
  }

  /**
   * The Ops panel's counts; a failing `ops()` is logged and the page opens with the placeholder.
   * callHook has already turned a promise into undefined, so nothing of the result is read here.
   */
  function opsCounts() {
    const out = callHook('ops', null, ops, undefined, []);
    return out !== null && typeof out === 'object' ? out : {};
  }

  /**
   * The Team page (owner only), one of its four tabs (2026-12-13 spec §1.1): /dashboard/team draws Switches, so old links
   * and the funds-alert redirect keep working. Every tab gets the same data: the warnings count rides on the strip.
   */
  function teamView({ res, url, me, tab = 'switches' }) {
    if (me.role !== 'owner') return sendHtml(res, 403, messagePage({ title: 'Owners only', message: 'Only an owner can open the Team page.', me }));
    // The Telegram hand-off is set up only when the running one (index.mjs `handoffTelegram`, lib/telegram-handoff.mjs)
    // is both enabled (its env flag) and configured (the chat id and a well-formed token): a set flag with a bad token
    // sends nothing, so it reads as not set up.
    const telegramReady = Boolean(app?.handoffTelegram?.enabled && app?.handoffTelegram?.configured);
    const users = team.listUsers();
    return sendHtml(res, 200, teamPage({
      me,
      tab,
      users,
      never: team.listNever(),
      // Each member's passkeys, for the People tab only (spec §3.4).
      passkeys: tab === 'people' ? Object.fromEntries(users.map((u) => [u.user_id, passkeyStore().list(u.user_id)])) : {},
      // Each active member's sign-in part, and the Sign-ins tab's page (2026-12-13 easy-staff-sign-in design §8, §9).
      signin: tab === 'people' ? signin.peopleExtras(users) : {},
      history: tab === 'signins' ? signin.historyPage(url, users) : null,
      sendingEnabled: team.sendingEnabled(),
      repliesEnabled: team.repliesEnabled(),
      danaEnabled: team.danaEnabled(),
      danaStopped: danaStoppedByStopAll(),
      danaSeen: (() => { try { return team.danaStamp(); } catch { return ''; } })(),
      danaConfigured: Boolean(app?.dana?.configured),
      danaTests: inbox ? inbox.countDanaTests() : 0,
      // Bona Reach (old TK leads, lib/reach/): its switch, and whether the system paused it.
      reachEnabled: team.reachEnabled(),
      reachPaused: team.reachPausedBySystem(),
      // Since when Retell has refused Dana for lack of credit (2026-10-05 R2): the red banner, drawn only while some chat
      // still goes to the Retell agent (2026-12-13 spec §1.5); /health keeps saying fundsOut either way.
      fundsOut: retellInUse() ? fundsOutSince(team) : null,
      // Since when the AI service has not answered (the `brain_out` marker): its own banner.
      brainOut: team.brainOutSince(),
      // The go-live switches (DESIGN §5.1), each read fail-closed: only an exact '1' is on.
      switches: Object.fromEntries([...GO_LIVE_SWITCHES, ...PC_SWITCHES, ...MCP_SWITCHES, ...INBOX_FILE_SWITCHES].map((k) => [k, team.isOn(k)])),
      // What the PC mirror last confirmed for each PC key (lib/switches.mjs): shown under its row, on the Switches tab only.
      pc: tab === 'switches' ? team.pcStatuses(PC_SWITCHES) : {},
      // The Bona controls (2026-12-11), read fail-closed like the go-live switches.
      controls: Object.fromEntries(CONTROL_SWITCHES.map((k) => [k, team.isOn(k)])),
      // The Telegram hand-off needs its env too (lib/telegram-handoff.mjs); the page says when it is missing.
      telegramReady,
      // Who last changed each switch (a person, the system, or Stop everything): a line under each one.
      who: Object.fromEntries(SWITCHES.map((k) => [k, team.changedBy(k)])),
      // Switches that are on but cannot act (Reach without Notes or the assistant, and the like): a box at the top.
      warnings: controlWarnings({
        sending: team.sendingEnabled(), notes: team.isOn('owner_notes'), dana: team.danaEnabled(), reach: team.reachEnabled(),
        summary: team.isOn('daily_summary'), ownInbox: team.isOn('own_inbox'), ownerAsClient: team.isOn('owner_as_client'),
        telegramOn: team.isOn('telegram_handoff'), telegramReady,
        // Since when the PC mirror has not reported, once that is more than 5 minutes (null while it reports).
        pcStaleSince: team.pcStaleSince(),
      }),
      ops: opsCounts(),
      // Which look the staff dashboard has (day/look.mjs), who changed it last, and whether this account may open the new one now.
      look: { isNew: look.isNew(), mayOpen: look.mayOpen(me), mayTurn: look.isNew() || look.isOwnerAccount(me), who: team.changedBy(LOOK_KEY) },
      // The AI spend limits (lib/spend-limits.mjs): the stops in force, the env ceilings, the owner's values, and what the
      // AI has spent today and this month (brain.ops(), null when it cannot be read), so the owner sees what a number means.
      // `webChatBrain`: the website chat runs on the AI (BONA_WEB_CHAT_BRAIN=1); else on Retell, which the limits do not cover.
      limits: { ...effectiveStops({ cfg, team }), ...aiSpent(), webChatBrain: cfg.webChatBrain === true },
      ok: url.searchParams.get('ok'),
      error: url.searchParams.get('error'),
    }));
  }

  /**
   * Does any chat still go to the Retell agent (2026-12-13 spec §1.5)? WhatsApp: chats outside auto mode use it while
   * `dana_brain` is not '1' and the assistant answers someone (on, or a chat under test; lib/dana-wa.mjs useBrain).
   * Website: the chat runs on Retell while it is on and BONA_WEB_CHAT_BRAIN is not set. The Retell funds box is drawn
   * only then (Team page, owners' inbox list). Fails open (true) on a read error, so a real outage is never hidden.
   */
  function retellInUse() {
    try {
      // A chat under test is answered only while Stop everything has not turned the assistant off (dana-wa.mjs).
      const whatsapp = team.getSetting('dana_brain') !== '1'
        && (team.danaEnabled() === true || (!danaStoppedByStopAll() && (inbox ? inbox.countDanaTests() : 0) > 0));
      const website = team.isOn('web_chat_enabled') === true && cfg.webChatBrain !== true;
      return whatsapp || website;
    } catch {
      return true;
    }
  }

  /** What the AI has spent (the brain's restart-safe counters, USD), or null for a part that cannot be read. */
  function aiSpent() {
    const usd = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
    try {
      const o = app?.brain?.ops?.();
      return { spentToday: usd(o?.usdToday), spentMonth: usd(o?.usdMonth) };
    } catch {
      return { spentToday: null, spentMonth: null };
    }
  }

  async function tiktokCallback({ req, res, url }) {
    const noRef = { 'Referrer-Policy': 'no-referrer' };
    if (req.method !== 'GET') return sendHtml(res, 405, messagePage({ title: 'Invalid callback', message: 'Use the owner authorization flow.' }), noRef);
    const me = currentUser(req);
    let canonicalHost;
    try { canonicalHost = new URL(cfg.publicApi).host; } catch { /* fail closed */ }
    if (url.pathname !== '/dashboard/tiktok/callback/' || !me || me.role !== 'owner' || req.headers.host !== canonicalHost || !url.searchParams.has('state'))
      return sendHtml(res, 400, messagePage({ title: 'Authorization not completed', message: 'Start from the signed-in owner TikTok setup page. This callback does not accept unsolicited authorization codes.' }), noRef);
    try {
      await accounts.finish({ params: url.searchParams, session: sessionToken(req) });
      return redirect(res, '/dashboard/tiktok?ok=connected', 303, noRef);
    } catch (err) {
      const code = err instanceof AccountsError ? err.code : 'provider_failed';
      // Do not log the request URL, code, state, token or provider exception.
      return redirect(res, `/dashboard/tiktok?error=${encodeURIComponent(code)}`, 303, noRef);
    }
  }
  async function tiktokWrite({ req, res, me, fields }, operation) {
    if (operation === 'preview') return sendHtml(res, 200, tiktokAccountsPage({ me, state: accounts.status(), draft: validateTiktokDraft(fields, cfg.siteUrl, now()) }));
    try {
      if (operation === 'connect') return sendHtml(res, 200, tiktokContinuePage({ me, authorizationUrl: accounts.begin(sessionToken(req)) }), { 'Referrer-Policy': 'no-referrer' });
      if (operation === 'forget' && fields.confirm !== 'remove-local-grant') return sendJson(res, 400, { error: 'confirmation_required' });
      await accounts[operation]();
      return redirect(res, `/dashboard/tiktok?ok=${operation === 'refresh' ? 'refreshed' : operation === 'forget' ? 'forgotten' : 'revoked'}`);
    } catch (err) {
      const code = err instanceof AccountsError ? err.code : 'provider_failed';
      return redirect(res, `/dashboard/tiktok?error=${encodeURIComponent(code)}`);
    }
  }

  /* -------------------- writes -------------------- */

  /**
   * A form post came from one of our own pages and must land back on it; a JSON call
   * wants JSON. One helper so every write answers both callers correctly.
   */
  const answer = (res, { form, back, status, payload }) =>
    (form ? redirect(res, back) : sendJson(res, status, payload));

  const stageUndo = createStageUndo({ db, now });

  /**
   * `from` (both looks send it): the stage the person saw. Somebody moved the lead since: they are told, nothing is written over.
   * `undo`: takes this person's own last move back, whole or not at all (stage-undo.mjs).
   */
  function setStage({ res, fields, form, me }, leadId) {
    const lead = leadFor(me, leadId);
    if (!lead) return answer(res, { form, back: '/dashboard/leads', status: 404, payload: { error: 'not_found' } });

    const stage = String(fields.stage ?? '');
    const back = `/dashboard/leads/${encodeURIComponent(leadId)}`;
    // A form of the new look's Pipeline, sent without a script, comes back to the board, or to its panel with the reason.
    const board = fields.back === 'day' && look.mayOpen(me) ? '/dashboard/day/pipeline' : null;
    const refused = (code) => (board ? `${board}?move=${encodeURIComponent(leadId)}&error=${code}` : `${back}?error=${code}`);
    if (!STAGES.includes(stage)) return answer(res, { form, back: refused('bad_stage'), status: 400, payload: { error: 'bad_stage', stages: STAGES } });

    if (String(fields.undo ?? '') === '1') {
      if (!stageUndo.take(leadId, { userId: me.user_id, stage, from: fields.from })) return answer(res, { form, back: refused('undo_late'), status: 409, payload: { error: 'undo_late' } });
      const after = db.getLead(leadId);
      log({ evt: 'dash.stage_undo', leadId, stage: after.stage, from: stage });
      audit?.record({ userId: me.user_id, action: 'stage_undo', target: leadId, meta: { stage: after.stage, from: stage } });
      return answer(res, { form, back: `${back}?ok=stage`, status: 200, payload: { ok: true, undone: true, lead: withFullPhone(after), stage: null, event_id: null, dests: [] } });
    }
    const saved = board ? `${board}?stage=${stage}` : `${back}?ok=stage`;
    const rawValue = fields.value_sar;
    const valueSar = rawValue === undefined || rawValue === null || String(rawValue).trim() === '' ? undefined : Number(rawValue);
    const note = trimTo(fields.note, MAX_NOTE);
    if (STAGES.includes(fields.from) && lead.stage !== fields.from) {
      // A form sent twice (a double tap): the first one saved all of it, so the person reads "saved", and nothing is written again.
      const again = form && lead.stage === stage && (valueSar === undefined || valueSar === lead.value_sar) && note === (db.stageHistory(leadId).at(-1)?.note ?? null);
      if (again) return redirect(res, saved);
      return answer(res, { form, back: refused('moved_since'), status: 409, payload: { error: 'moved_since', stage: lead.stage } });
    }

    if (valueSar !== undefined && !(Number.isFinite(valueSar) && valueSar >= 0)) {
      return answer(res, { form, back: refused('bad_value'), status: 400, payload: { error: 'bad_value' } });
    }
    const t = now();

    const history = db.setStage(leadId, stage, { actor: me.name, note, valueSar, now: t });
    const updated = db.getLead(leadId);
    // The ad platforms hear about the moves they can bid on; the rest is just history.
    // The worker's bound method and the bare function are the same code — `fanout` is
    // optional in this factory only so a test can construct routes without a worker.
    const queue = fanout?.enqueueStage ?? ((lead, opts) => enqueueStage(db, lead, opts));
    const queued = queue(updated, { stage, valueSar: updated.value_sar, now: t, holdMs: STAGE_HOLD_MS });
    stageUndo.remember({ before: lead, stage, userId: me.user_id, historyId: history.id, eventId: queued.event.event_id, at: t });
    log({ evt: 'dash.stage', leadId, stage, dests: queued.dests });
    audit?.record({ userId: me.user_id, action: 'stage', target: leadId, meta: { stage } });

    return answer(res, {
      form, back: saved, status: 200,
      payload: { ok: true, lead: withFullPhone(updated), stage: history, event_id: queued.event.event_id, dests: queued.dests },
    });
  }

  /**
   * `seen` (the new look sends it): when the task was last changed, as the person saw it. Somebody changed it since: they are told, nothing
   * is written over, and `stale` has day.js draw the page again. A viewing saved within the hour of another one is saved, and `notice` says so.
   */
  function saveTask({res,fields,form,me},leadId) {
    const back=`/dashboard/leads/${encodeURIComponent(leadId)}`;
    if(me.role!=='owner'||!leadFor(me,leadId))return answer(res,{form,back,status:403,payload:{error:'forbidden'}});
    const before=fields.task_id&&fields.seen?taskRow(db,fields.task_id):null;
    if(before?.lead_id===leadId&&String(before.updated)!==String(fields.seen))return answer(res,{form,back:back+'?error=task_changed',status:409,payload:{error:'task_changed',stale:true}});
    const raw=String(fields.due_at??'').trim();
    const dueTs=raw ? (/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw)&&isDay(raw.slice(0,10))?Date.parse(raw+':00+03:00'):NaN) : undefined;
    try {
      let task;
      if(fields.task_id)task=updateTask(db,{leadId,taskId:String(fields.task_id),status:String(fields.status),actor:me.name,dueTs,now:now()});
      else {
        if(!['followup','viewing'].includes(fields.kind)||!dueTs)throw new RangeError('Choose task and date');
        task=addTask(db,{leadId,kind:fields.kind,source:'owner',details:{note:String(fields.note??'')},dueTs,now:now()});
      }
      if(!task)throw new RangeError('Task not found');
      audit?.record({userId:me.user_id,action:'lead_task',target:leadId,meta:{taskId:task.task_id,kind:task.kind,status:task.status}});
      // A changed task (not a new one) goes to the viewing seam: a cancelled booked viewing
      // cancels its calendar event there (DESIGN §8.4, T10). Its failure never fails the save,
      // not even when looking the hook up throws (callMethod reads it inside the guard).
      if(fields.task_id)callMethod(hooks,'onTaskChange',task.task_id,[task,{status:String(fields.status),dueTs}]);
      return answer(res,{form,back:back+'?ok=task',status:200,payload:{ok:true,task,...(hourTaken(db,task)?{notice:'same_time'}:{})}});
    }catch(err){
      // A viewing the assistant booked on the calendar moves in Google Calendar only; the
      // daily reconcile brings its new time back (DESIGN §3.3, §8.4; lead-tasks updateTask).
      if(err?.code===CALENDAR_BOOKED)return answer(res,{form,back:back+'?error=calendar_booked',status:409,payload:{error:'calendar_booked'}});
      return answer(res,{form,back:back+'?error=bad_task',status:400,payload:{error:'bad_task'}});
    }
  }

  function addNote({ res, fields, form, me }, leadId) {
    const lead = leadFor(me, leadId);
    const back = `/dashboard/leads/${encodeURIComponent(leadId)}`;
    if (!lead) return answer(res, { form, back: '/dashboard/leads', status: 404, payload: { error: 'not_found' } });
    const note = trimTo(fields.note, MAX_NOTE);
    if (!note) return answer(res, { form, back: `${back}?error=empty_note`, status: 400, payload: { error: 'empty_note' } });

    const t = now();
    const touchpoint = db.transaction(() => {
      const tp = db.addTouchpoint({
        lead_id: leadId, ts: t, channel: 'manual', event_type: 'note',
        listing_id: lead.listing_id ?? null, meta: { note, actor: me.name, actor_id: me.user_id },
      });
      // Kept on the lead as well as in the journey: the owner's WhatsApp brief reads
      // `notes`, and a note nobody sees again is not worth typing.
      db.updateLead(leadId, { notes: lead.notes ? `${lead.notes}\n${note}` : note, updated: t });
      return tp;
    });
    log({ evt: 'dash.note', leadId });
    audit?.record({ userId: me.user_id, action: 'note', target: leadId });
    return answer(res, { form, back: `${back}?ok=note`, status: 200, payload: { ok: true, touchpoint_id: touchpoint.id } });
  }

  // A spend save is audited by who made it. The amount is typed text (the form) or a JSON number; a blank box,
  // null, true or a list is refused, not read as Number('') = 0 over a saved (or imported) row.
  function saveSpend({ res, fields, form, me }) {
    const day = String(fields.day ?? '').trim();
    const platform = trimTo(fields.platform, 32)?.toLowerCase() ?? null;
    const raw = fields.spend_sar;
    const typed = typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '');
    const spendSar = typed ? Number(raw) : NaN;
    const bad = !isDay(day) || !platform || !Number.isFinite(spendSar) || spendSar < 0;
    // The new look's form comes back to its own page, in the dates it was showing.
    const ofDay = fields.back === 'day' && look.mayOpen(me);
    const back = (k, v) => `${ofDay ? '/dashboard/day/spend' : '/dashboard/spend'}?${new URLSearchParams([...(ofDay ? ['from', 'to'].filter((f) => isDay(fields[f])).map((f) => [f, fields[f]]) : []), [k, v]])}`;
    if (bad) return answer(res, { form, back: back('error', 'bad_request'), status: 400, payload: { error: 'bad_request' } });

    db.upsertSpend({
      day,
      platform,
      campaign_id: trimTo(fields.campaign_id, 64) ?? '',
      campaign_name: trimTo(fields.campaign_name, 200),
      spend_sar: spendSar,
      clicks: posInt(fields.clicks),
      impressions: posInt(fields.impressions),
    });
    log({ evt: 'dash.spend', day, platform });
    audit?.record({ userId: me.user_id, action: 'spend', target: `${day}:${platform}`, meta: { spend_sar: spendSar } });
    return answer(res, { form, back: back('ok', '1'), status: 200, payload: { ok: true } });
  }

  /* -------------------- JSON views -------------------- */

  /** A list never carries a whole number; a record does. */
  const withMaskedPhone = (lead) => ({ ...lead, phone_e164: maskPhone(lead.phone_e164), phone_masked: true });
  const withFullPhone = (lead) => ({ ...lead, phone_masked: false });

  function adminStats({ res, url }) {
    const days = Math.max(1, Math.min(90, Number(url.searchParams.get('days')) || 14));
    return sendJson(res, 200, statistics.overview(days));
  }

  function adminLeads({ res, url, me }) {
    const stageParam = url.searchParams.get('stage');
    const stage = STAGES.includes(stageParam) ? stageParam : null;
    const q = String(url.searchParams.get('q') ?? '').slice(0, 100) || null;
    const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 100));
    if (!ownerSees(me)) {
      // `total` counts by stage alone, as the owner's does; both only what staff may see.
      const rows = staffRows((o) => db.listLeads({ ...o, stage, q }));
      const total = q ? staffRows((o) => db.listLeads({ ...o, stage })).length : rows.length;
      const shown = rows.slice(0, limit);
      return sendJson(res, 200, { count: shown.length, total, leads: shown.map(withMaskedPhone) });
    }
    const rows = db.listLeads({ stage, q, limit });
    return sendJson(res, 200, { count: rows.length, total: db.countLeads({ stage }), leads: rows.map(withMaskedPhone) });
  }

  function adminLead({ res, me }, leadId) {
    const lead = leadFor(me, leadId);
    if (!lead) return sendJson(res, 404, { error: 'not_found' });
    return sendJson(res, 200, {
      lead: withFullPhone(lead),
      journey: statistics.leadJourney(leadId),
      stage_history: db.stageHistory(leadId),
      touchpoints: db.touchpointsForLead(leadId),
      tasks: tasksForLead(db, leadId),
      notifications: enquiryNotifications(db, leadId),
    });
  }

  const adminListings = ({ res }) => sendJson(res, 200, { listings: listingRows() });

  /* -------------------- team (owner only) -------------------- */

  // The audit log records WHO acted and on WHICH id — never a phone number, a name or a
  // note: those live in `users` / `never_list`, and the log is not a second copy of them.
  //
  // A form write goes back to its own tab of the Team page (2026-12-13 spec §1.1): the tab is fixed here by the action
  // (people for members and the never list, switches for a switch and Stop everything, money for a limit), never read
  // from the form.
  const TEAM_BACK_TABS = new Set(['people', 'switches', 'money']);
  const teamBack = (tab, query) => `/dashboard/team/${TEAM_BACK_TABS.has(tab) ? tab : 'switches'}?${query}`;
  function teamWrite({ res, form }, fn, okKey, tab = 'people') {
    try {
      fn();
      return answer(res, { form, back: teamBack(tab, `ok=${okKey}`), status: 200, payload: { ok: true } });
    } catch (err) {
      if (!(err instanceof TeamError)) throw err;
      return answer(res, {
        form, back: teamBack(tab, `error=${encodeURIComponent(err.code)}`),
        status: err.code === 'not_found' || err.code === 'never_not_found' ? 404 : 400, payload: { error: err.code },
      });
    }
  }

  /**
   * A number that has just become a colleague's or a never-list one is never a client
   * (§3.5, P2-7): the chat stored under it, if any, leaves the inbox and its transcript
   * goes now, not at the next daily upkeep, and it leaves the owner's list of real-estate
   * chats to check (D17). Built without the inbox (older tests, tools), there is nothing
   * stored to take out. Returns the id of the lead it took out, or null; the caller audits it
   * (`inbox_out`, by lead id only) once the step has committed.
   *
   * Its caller runs it in the same transaction as the write that made the number excluded,
   * so the two are one step: when the viewing seam refuses, the new account or never-list row
   * goes back with the rest, and the owner's retry is a clean first try (no `duplicate_phone`,
   * no excluded chat left for the daily sweep to purge without its marks). The audit rows stay
   * outside it: lib/audit.mjs swallows a failed insert, and an error that makes SQLite roll the
   * whole transaction back (SQLITE_FULL, SQLITE_IOERR) must not undo, or half undo, the step
   * that already happened.
   */
  function leaveInboxFor(digits) {
    if (!inbox || !digits) return null;
    inbox.removeCandidatesFor({ phone: digits, jid: `${digits}@s.whatsapp.net` });
    const lead = db.getLeadByPhone(digits) ?? db.getLeadByJid(`${digits}@s.whatsapp.net`);
    if (!lead || lead.inbox_state === 'out') return null;
    // Before the purge, so the viewing seam still finds what it must cancel (DESIGN §8.4, T10);
    // when it throws, the whole step goes back and the request fails.
    beforeLeadLeaves(lead.lead_id);
    inbox.leaveInbox(lead.lead_id);
    return lead.lead_id;
  }

  function addPerson(ctx) {
    const { fields, me } = ctx;
    return teamWrite(ctx, () => {
      const { u, left } = db.transaction(() => {
        const added = team.addUser({ name: asText(fields.name), phone: asText(fields.phone), role: fields.role === 'owner' ? 'owner' : 'staff' });
        return { u: added, left: leaveInboxFor(added.phone_e164) };
      });
      audit?.record({ userId: me.user_id, action: 'team_add', target: u.user_id, meta: { role: u.role } });
      if (left) audit?.record({ userId: me.user_id, action: 'inbox_out', target: left });
    }, 'added');
  }

  /**
   * An owner can act on any account but their own, for the two moves that would take
   * their own access away — deactivating themselves or dropping their own role to
   * `staff`. This holds even with a second (or third) active owner in the room: the
   * point is not "would this leave zero owners" (`team.mjs`'s `last_owner` already
   * covers that) but "an owner's own access is someone else's to remove, never their
   * own click" — ask another owner, on purpose, rather than one mis-tap.
   */
  function guardSelfChange(userId, what, role, me) {
    if (userId !== me.user_id) return;
    if (what === 'deactivate' || (what === 'role' && role !== 'owner')) throw new TeamError('self_change');
  }

  function changePerson(ctx, userId, what) {
    const { fields, me } = ctx;
    const role = what === 'role' ? asText(fields.role) : null;
    return teamWrite(ctx, () => {
      guardSelfChange(userId, what, role, me);
      if (what === 'deactivate') {
        team.deactivateUser(userId);
        audit?.record({ userId: me.user_id, action: 'team_deactivate', target: userId });
        return;
      }
      if (what === 'reactivate') {
        team.reactivateUser(userId);
        audit?.record({ userId: me.user_id, action: 'team_reactivate', target: userId });
        return;
      }
      team.setRole(userId, role);
      audit?.record({ userId: me.user_id, action: 'team_role', target: userId, meta: { role } });
    }, what === 'deactivate' ? 'deactivated' : what === 'reactivate' ? 'reactivated' : 'role');
  }

  function neverWrite(ctx, remove) {
    const { fields, me } = ctx;
    if (remove) {
      return teamWrite(ctx, () => {
        const removed = team.removeNever(asText(fields.phone));
        if (!removed) throw new TeamError('never_not_found');
        audit?.record({ userId: me.user_id, action: 'never_remove' });
      }, 'never_removed');
    }
    return teamWrite(ctx, () => {
      const left = db.transaction(() => {
        const row = team.addNever({ phone: asText(fields.phone), note: asText(fields.note), by: me.user_id });
        return leaveInboxFor(row.phone_e164);
      });
      audit?.record({ userId: me.user_id, action: 'never_add' });
      if (left) audit?.record({ userId: me.user_id, action: 'inbox_out', target: left });
    }, 'never_added');
  }

  /**
   * The owner's switches, as the Team page posts them: one per form. The markers
   * (`brain_out`, `owner_summary_day`, `mail_from_ok`, …) are not here, so the form can never
   * set one; code and, later, their own audited actions do.
   */
  const SWITCHES = ['sending_enabled', 'inbox_replies', 'dana_enabled', 'reach_enabled', ...GO_LIVE_SWITCHES, ...CONTROL_SWITCHES, ...PC_SWITCHES, ...MCP_SWITCHES, ...INBOX_FILE_SWITCHES];

  function saveSetting(ctx) {
    const { fields, me } = ctx;
    let changed = null;
    const answered = teamWrite(ctx, () => {
      // Exactly one switch per post, the way the Team page's buttons send it: none, or
      // two at once, is refused rather than guessed at.
      const keys = SWITCHES.filter((k) => Object.hasOwn(fields, k));
      if (keys.length !== 1) throw new TeamError('bad_setting');
      const [key] = keys;
      // Fails closed: `asText` turns anything that is not literally a string (a JSON
      // `false`, `null`, a number) into `''`, and `team.setSetting` itself refuses any
      // value outside `SETTINGS_ALLOWED` — including `''`, `"off"`, `"true"` — before
      // it ever reaches the row. Coercing here (the old `=== '0' ? '0' : '1'`) would
      // have defeated that check by handing it only ever '0' or '1' to approve.
      const value = asText(fields[key]);
      const before = team.getSetting(key);
      let after = before;
      if (key === 'reach_enabled') {
        // Bona Reach (lib/reach/) sends to clients, so its switch changes only on the word of a page that showed it as it
        // is now (PR 138 reviews r1-r2):
        // - the form carries the switch's stamp as the page drew it (`reach_seen`, team.reachStamp). A post whose stamp
        //   is no longer the row's comes from a page drawn before the last change (another tab, the form sent again after
        //   the system paused Reach, a `#dana reach` command since). When the switch already holds what it asks (a double
        //   tap, a retried post) it is answered as saved; otherwise it changes nothing and is refused (reach_changed), and
        //   the page shows the state now. So a system pause is undone only by an owner who saw it.
        // - Only a real change writes, and it stamps `updated` at its own time like every Team-page switch: a post that
        //   changes nothing never moves the order of the owner's words, so a `#dana reach on|off` keeps its place.
        // - A repeat writes no `updated` either: Reach reads it as the owner's last resume (lib/reach/send.mjs counts the
        //   failures and declines that pause it from then), as a repeated `#dana reach on` leaves it.
        let seen = null;
        try { seen = team.reachStamp(); } catch { seen = null; }
        if (before !== value) {
          if (seen === null || asText(fields.reach_seen) !== seen) throw new TeamError('reach_changed');
          after = team.setSetting(key, value, { by: me.user_id });
        }
      } else {
        // "Back to test chats only" (render-team.mjs) carries the stamp of the Stop everything it was drawn for. It writes
        // only while that same stop holds: a page drawn before the send breaker tripped, or before another Stop
        // everything, must not clear the newer stop (review r1 Codex C1). Other assistant forms carry no stamp.
        if (key === 'dana_enabled' && Object.hasOwn(fields, 'dana_seen')) {
          let held = false;
          try { held = team.changedBy('dana_enabled')?.by === 'stop-all' && team.danaStamp() === asText(fields.dana_seen); } catch { held = false; }
          if (!held || value !== '0') throw new TeamError('dana_changed');
        }
        after = team.setSetting(key, value, { by: me.user_id });
      }
      audit?.record({ userId: me.user_id, action: 'setting', target: key, meta: { value } });
      if (after !== before) changed = [key, after];
    }, 'setting', 'switches');
    // Once per real change, after the row is saved and its audit recorded: a repeat of the
    // same value, or a refused one, tells nobody. (The audit is best-effort here as for every
    // audited action: lib/audit.mjs logs a failed insert as `audit.failed` and never undoes
    // the owner's write, so a saved change is still a change the hook must hear.)
    if (changed) callHook('onSettingChanged', changed[0], onSettingChanged, undefined, changed);
    return answered;
  }

  /**
   * Which look the staff dashboard has (day/look.mjs): owner only (OWNER_WRITES). The field `look` is exactly `old` or `new`;
   * team.setSetting refuses anything else. Not through /v1/admin/settings: that form takes the 0/1 switches.
   * `new` changes the dashboard for the whole team, so only the owner's own account turns it on; the way back is any owner's.
   */
  function saveLook(ctx) {
    return teamWrite(ctx, () => {
      const value = asText(ctx.fields.look);
      if (value === 'new' && !look.isOwnerAccount(ctx.me)) throw new TeamError('owner_only');
      team.setSetting(LOOK_KEY, value, { by: ctx.me.user_id });
      audit?.record({ userId: ctx.me.user_id, action: 'setting', target: LOOK_KEY, meta: { value } });
    }, 'setting', 'switches');
  }

  /**
   * The AI spend limits (2026-12-11 design §3, lib/spend-limits.mjs): owner only (OWNER_WRITES), behind the same origin
   * check and marker as every write. One limit per post: '' (= the server's env ceiling) or whole USD written the one way,
   * from 0 up to that ceiling, so a limit can only lower the AI's spend. Only an exactly empty value clears it. Anything
   * else (no key or both, the key twice in a form, a value that is not text, spaces alone, a sign, a fraction, a leading
   * zero, an exponent, above the ceiling) is refused as bad_limit and writes nothing (fix round 1, Codex HIGH).
   * Audited as `limit` with the key and the value. Never through /v1/admin/settings: the keys are not in SWITCHES.
   */
  const LIMIT_CEILING = { brain_day_stop_usd: 'dayCeiling', brain_month_stop_usd: 'monthCeiling' };
  function saveLimit(ctx) {
    const { fields, me, repeated, form } = ctx;
    return teamWrite(ctx, () => {
      // Only the Team page's form (fix round 2, Codex r2): JSON.parse keeps the last of a repeated key, so a JSON body could
      // send a 0 and an empty one and clear the 0 unseen. The page never posts JSON.
      if (!form) throw new TeamError('bad_limit');
      const keys = Object.keys(LIMIT_CEILING).filter((k) => Object.hasOwn(fields, k));
      if (keys.length !== 1) throw new TeamError('bad_limit');
      const [key] = keys;
      // Not text (a JSON number, null, a list) is refused, never read as '' (which would clear the limit); so is a form
      // that carries it twice (a 0 and an empty one: which one was meant?).
      if (typeof fields[key] !== 'string' || repeated?.has(key)) throw new TeamError('bad_limit');
      // Spaces around a number are dropped; spaces alone are no number, and never clear the limit.
      const value = fields[key] === '' ? '' : fields[key].trim();
      const ceiling = effectiveStops({ cfg, team })[LIMIT_CEILING[key]];
      if (fields[key] !== '' && (!/^(?:0|[1-9]\d{0,5})$/.test(value) || Number(value) > ceiling)) throw new TeamError('bad_limit');
      team.setSetting(key, value, { by: me.user_id });
      audit?.record({ userId: me.user_id, action: 'limit', target: key, meta: { value } });
    }, 'limit', 'money');
  }

  /**
   * The confirm page of a big switch (2026-12-13 spec §1.3): owner only, like the Team page, and it only reads. `key` must
   * be one of BIG_SWITCHES and `to` exactly '0' or '1'; anything else is a 400. Each switch is read the way the Team
   * page reads it; Bona Reach's form carries the stamp drawn now ('' when unreadable: the post is then refused as stale).
   * As on the Switches tab: the AI assistant's page counts the chats under test (they keep their answers while it is off
   * by hand), and Bona Reach's says whether the system paused it.
   */
  const BIG_STATE = {
    sending_enabled: () => team.sendingEnabled(), dana_enabled: () => team.danaEnabled(),
    reach_enabled: () => team.reachEnabled(), web_chat_enabled: () => team.isOn('web_chat_enabled'),
  };
  function confirmView({ res, url, me }) {
    if (me.role !== 'owner') return sendHtml(res, 403, messagePage({ title: 'Owners only', message: 'Only an owner can change a switch.', me }));
    const key = url.searchParams.get('key');
    const to = url.searchParams.get('to');
    if (!BIG_SWITCHES.includes(key) || !Object.hasOwn(BIG_STATE, key) || (to !== '0' && to !== '1')) {
      return sendHtml(res, 400, messagePage({ title: 'Not a switch', message: 'That switch cannot be changed from here. Go back to the Team page.', me }));
    }
    const def = SWITCH_ROWS.find((r) => r.key === key);
    const reachSeen = key === 'reach_enabled' ? (() => { try { return team.reachStamp(); } catch { return ''; } })() : '';
    const tests = key === 'dana_enabled' && inbox ? inbox.countDanaTests() : 0;
    const reachPaused = key === 'reach_enabled' && team.reachPausedBySystem() === true;
    return sendHtml(res, 200, confirmSwitchPage({ me, def, to, isOn: BIG_STATE[key]() === true, reachSeen, tests, reachPaused }));
  }

  /** Stop everything turned the assistant off (lib/dana-wa.mjs then answers no chat, a test chat included). */
  const danaStoppedByStopAll = () => !team.danaEnabled() && team.changedBy('dana_enabled')?.by === 'stop-all';

  /**
   * Stop everything's confirm page (2026-12-11 design §3): owner only, like the Team page. It only reads: the switches
   * on the list that are on now, and the chats under test it would stop.
   */
  function stopAllView({ res, me }) {
    if (me.role !== 'owner') return sendHtml(res, 403, messagePage({ title: 'Owners only', message: 'Only an owner can stop everything.', me }));
    // The chats under test answer while the assistant is off by hand, not after the breaker or an earlier stop.
    const by = team.changedBy('dana_enabled')?.by;
    const testsAnswer = !team.danaEnabled() && by !== 'system' && by !== 'stop-all';
    // Off by hand: the assistant only when a person turned it off (the stop-all mark and the breaker are not by hand).
    const off = STOP_ALL_KEYS.filter((k) => !team.isOn(k) && (k !== 'dana_enabled' || testsAnswer));
    return sendHtml(res, 200, stopAllPage({ me, on: STOP_ALL_KEYS.filter((k) => team.isOn(k)), off, tests: testsAnswer && inbox ? inbox.countDanaTests() : 0 }));
  }

  /**
   * Stop everything (2026-12-11 design §3): owner only (OWNER_WRITES), behind the same origin check and marker as every
   * write, and only with the confirm page's `confirm=stop`; any other answer writes nothing. team.stopAll turns the
   * switches off in one transaction, then one audit row names them. Each switch it wrote is told like a Team-page flip
   * (the assistant already off by hand too: its stop-all mark now holds the chats under test), after the commit and its
   * audit: a hook that throws is logged by callHook and neither undoes the stop nor keeps the next key's hook from running.
   */
  function stopAllPost(ctx) {
    const { fields, me } = ctx;
    let off = [];
    const answered = teamWrite(ctx, () => {
      if (asText(fields.confirm) !== 'stop') throw new TeamError('stop_not_confirmed');
      off = team.stopAll({ by: me.user_id });
      audit?.record({ userId: me.user_id, action: 'stop_all', target: 'switches', meta: { off } });
    }, 'stopped', 'switches');
    for (const key of off) callHook('onSettingChanged', key, onSettingChanged, undefined, [key, '0']);
    return answered;
  }

  /* -------------------- the Bona inbox -------------------- */
  //
  // Phase 2 of the 2026-09-27 design (§4). Three rules hold on every route here; the
  // sender (lib/wa-send.mjs `reply`) checks the send-side ones again on its own:
  //
  //   1. A chat can be read or answered only while it is `in`, has a WhatsApp jid or lid
  //      (P2-1), and its number is neither a team member's nor on the never list (§3.5,
  //      P2-7). Anything else is the same 404, so no page tells anyone which numbers are
  //      guesses, private, or colleagues.
  //   2. Message text stays on the page it was typed on. A refused reply is drawn again
  //      with the words still in the box (P2-9); a redirect, the audit log and the
  //      process log carry ids and outcomes — never words, never numbers.
  //   3. The Unsure list, Move, Not a client and Add by phone are the owner's (D9).

  /** A colleague's or a never-list number, however the lead row holds it (lib/team.mjs). */
  const excludedLead = (lead) => isExcludedLead(team, db, lead);

  /**
   * The rollback guard (DESIGN §3.2 and §13.2 step 2, critic round 2 #13): a chat that joined
   * under the own-number rule (`inbox_via` set) is not in the inbox while Bona's number is not
   * checked (ownerTest.ownNumberOk() false), as ingest refuses its records then: never listed,
   * opened, read from WhatsApp or answered (on the personal number, after a rollback). It stays
   * on the Leads page. Fails closed: no ownerTest, or one that throws, reads as not checked. A
   * chat joined by proof (`inbox_via` NULL) is untouched.
   */
  const ownNumberOk = () => {
    try { return ownerTest?.ownNumberOk?.() === true; } catch { return false; }
  };
  /** True when the rollback guard keeps this lead out of the inbox right now. */
  const viaHidden = (lead, checked = null) => Boolean(lead?.inbox_via) && !(checked ?? ownNumberOk());

  /** Rule 1: the one test every inbox read and write goes through first (the rollback guard included). */
  const openChat = (lead) => Boolean(lead && lead.inbox_state === 'in' && (lead.wa_jid || lead.wa_lid) && !excludedLead(lead) && !viaHidden(lead));

  /**
   * One person's Inbox rows, with rule 1 and the rollback guard applied. While the guard is on
   * the store leaves the own-number chats out in its SQL (`proofOnly`), before its limit, so
   * they cannot crowd older proof-joined chats off the list; the filter here stays as a belt.
   * The guard is asked once a list.
   */
  const inboxRows = (user, limit) => {
    const checked = ownNumberOk();
    return inbox.listInbox({ userId: user.user_id, userCreated: user.created ?? 0, limit, proofOnly: !checked })
      .filter((l) => !excludedLead(l) && !viaHidden(l, checked));
  };

  /**
   * The push key rides on `me` (P3-13): the VAPID public key when push is configured,
   * nothing otherwise. `layout` prints it as a meta tag for app.js; the inbox list draws
   * its Phone alerts panel only when it is there. Public by design — it is what every
   * browser hands the push service — so it is no secret on a page.
   */
  const withKey = (u) => ({ ...u, ...(alerts?.configured ? { pushKey: alerts.publicKey } : {}), ...(look.mayOpen(u) ? { newLook: true } : {}) });

  /**
   * The signed-in person as a page draws them: their row plus `unread`, the Inbox badge,
   * and `pushKey`. The badge is summed over the very rows the inbox list shows, so it never
   * counts a chat rule 1 hides (the store's `unreadTotal` knows nothing of the team or the
   * never list). Unread chats sort first, so the list's cap only ever leaves out chats that
   * add 0. Built without the inbox (older tests, tools), the row stays as it was. A count
   * that fails is a missing badge, never a page that will not open.
   */
  function withUnread(user) {
    if (!inbox) return withKey(user);
    try {
      const rows = inboxRows(user, 1000);
      return withKey({ ...user, unread: rows.reduce((n, r) => n + (Number(r.unread) || 0), 0) });
    } catch (err) {
      log({ level: 'warn', evt: 'dash.unread_failed', error: String(err?.message ?? err).slice(0, 200) });
      return withKey({ ...user, unread: 0 });
    }
  }

  /** `?ok=` codes the inbox pages know; own properties only, like `knownError`. */
  const inboxOk = (v) => (typeof v === 'string' && Object.hasOwn(INBOX_OK, v) ? v : null);
  const noSuchPage = (res, me) => sendHtml(res, 404, messagePage({ title: 'Not found', message: 'There is no such page.', me }));
  const notInInbox = (res, me) => sendHtml(res, 404, messagePage({ title: 'Not in the inbox', message: 'That chat is not in the Bona inbox.', me }));
  /** Rule 1's refusal for both callers: a form gets the page, JSON gets the code. */
  const refuseChat = (res, form, me) => (form ? notInInbox(res, withUnread(me)) : sendJson(res, 404, { error: 'not_in_inbox' }));
  /** One reply form's id: 24 hex characters, inside wa-send's SEND_ID_RE. */
  const newSendId = () => randomId(12);

  /**
   * Fetch the chat from WhatsApp before it is drawn or answered (P2-10), so a reply is
   * checked against what is really there rather than the last poll. The backfill bounds
   * it (amendment A2) and promises never to throw; this catch is for one that breaks the
   * promise. Either way a slow Evolution leaves the page with what is already stored.
   */
  async function refreshChat(lead) {
    if (!backfill) return;
    try {
      await backfill.refresh(lead);
    } catch (err) {
      log({ level: 'warn', evt: 'dash.refresh_failed', leadId: lead.lead_id, error: String(err?.message ?? err).slice(0, 200) });
    }
  }

  /** The owner vouched for this chat, so it brings its last 30 days (design §4.1). */
  async function joinHistory(leadId, t) {
    if (!backfill) return;
    try {
      await backfill.history(db.getLead(leadId), { sinceTs: t - OWNER_HISTORY_MS, untilTs: t });
    } catch (err) {
      log({ level: 'warn', evt: 'dash.history_failed', leadId, error: String(err?.message ?? err).slice(0, 200) });
    }
  }

  /**
   * The owner just vouched for this chat (Move, a candidate's Move, Add by number) and its
   * history is in: if the client's newest unanswered message is recent, Dana answers it now
   * under all her own rules (U5). Never awaited; `answer` never rejects. An older message is
   * the team's to answer — a bot must not answer a two-week-old "hi". Logged by lead id only.
   */
  function wakeDanaAfterJoin(leadId) {
    const dana = app?.dana;
    if (!dana || dana.configured !== true || typeof dana.answer !== 'function') return false;
    const waiting = inbox.unansweredClientMessages(leadId, { limit: 1 });
    const newest = waiting.length ? Number(waiting[waiting.length - 1].ts) : NaN;
    if (!Number.isFinite(newest) || newest < now() - MOVE_ANSWER_WINDOW_MS) return false;
    dana.answer(leadId, { ts: now() });
    log({ evt: 'dash.dana_woken', leadId });
    return true;
  }

  /**
   * A thread draws at least this many messages, every message from the oldest unread one
   * on plus this much before them, and never more than the most.
   */
  const THREAD_MESSAGES = 200;
  const THREAD_CONTEXT = 20;
  const THREAD_MOST = 1000;

  /**
   * Draw one chat and mark it read — up to the newest message the page drew, never "now":
   * a message the poller stores a moment later with an earlier WhatsApp timestamp must
   * still count as unread. `seenRev`, the chat's revision read with the messages drawn (no
   * await between them), rides in the form for the sender's stale-view guard; `seenTs`,
   * the newest message drawn, is the read mark and rides along too.
   *
   * Every unread message is drawn, not only the newest 200: the newest max(200, span + 20)
   * messages, at most 1,000, where the span is every message, both directions, from this
   * person's oldest unread one on — replies between unread messages take room on the page
   * too. The page says how many older ones it leaves out.
   */
  function threadData(user, lead) {
    const span = inbox.unreadSpan(lead.lead_id, { userId: user.user_id, userCreated: user.created ?? 0 });
    const messages = inbox.messagesFor(lead.lead_id, { limit: Math.min(THREAD_MOST, Math.max(THREAD_MESSAGES, span + THREAD_CONTEXT)) });
    const seenRev = inbox.revision(lead.lead_id);
    const hidden = Math.max(0, inbox.countMessages(lead.lead_id) - messages.length);
    const seenTs = messages.reduce((max, m) => (Number(m.ts) > max ? Number(m.ts) : max), 0);
    if (seenTs) inbox.markRead(user.user_id, lead.lead_id, seenTs);
    return {
      lead,
      messages,
      hidden,
      gaps: inbox.gapsFor(lead.lead_id),
      outbox: inbox.openOutboxFor(lead.lead_id),
      // Everyone, not only the active: a reply keeps its author's name after they leave.
      // The page offers only active people as handlers.
      users: team.listUsers(),
      sendId: newSendId(),
      seenTs,
      seenRev,
      sendingEnabled: team.sendingEnabled(),
      canReply: replyJidFor(lead) !== null,
      repliesEnabled: team.repliesEnabled(),
      danaEnabled: team.danaEnabled(),
      danaStopped: danaStoppedByStopAll(),
      danaConfigured: Boolean(app?.dana?.configured),
      tools: { attach: team.isOn('inbox_attach'), picker: team.isOn('inbox_picker') },
      // PR-2: the staff files of this chat (null while the switch is off: the page is then the same bytes as before).
      files: team.isOn('inbox_attach') ? threadFiles({ db, chatFiles }, lead.lead_id) : null,
      // The same revision the reply form's stale guard carries: what the pulse compares (P3-12).
      pulseToken: String(seenRev),
    };
  }
  /** The recording's preview plays from a blob: URL; only a chat's page, only while the switch is on, only `media-src` (PR-2). */
  const threadHeaders = () => (team.isOn('inbox_attach') ? { 'Content-Security-Policy': PAGE_CSP.replace("media-src 'self'", "media-src 'self' blob:") } : {});

  function renderThread(res, { status = 200, user, lead, draft = '', ok = null, error = null }) {
    const data = threadData(user, lead);
    return sendHtml(res, status, threadPage({ me: withUnread(user), ...data, draft, ok: inboxOk(ok), error: knownError(error), now: now() }), threadHeaders());
  }

  /**
   * A chat for the new look: the same tests and the same data as the old page (`inboxThread`), or null when it may not be opened.
   * WhatsApp is asked for what is new as there, but the page waits for it at most `OPEN_WAIT_MS`: what comes later moves the chat's
   * revision, and the open page asks for that by itself. A reply still waits for the whole read (`inboxReply`).
   */
  const OPEN_WAIT_MS = 400;
  async function openThread(user, leadId) {
    if (!inbox || !openChat(db.getLead(leadId))) return null;
    let timer;
    await Promise.race([refreshChat(db.getLead(leadId)), new Promise((resolve) => { timer = setTimeout(resolve, OPEN_WAIT_MS); })]);
    clearTimeout(timer);
    const lead = db.getLead(leadId);
    return openChat(lead) ? threadData(user, lead) : null;
  }

  /**
   * A real-estate chat to check (D17) whose number is a colleague's or a never-list one is
   * on no list and in no count, like a lead rule 1 hides: the store knows no team.
   */
  const excludedCandidate = (c) => excludedLead({ phone_e164: c.phone_e164, wa_jid: c.jid, wa_lid: c.lid });
  /**
   * The lead a chat to check has become since it was noted (a web form, *Add chat by phone
   * number* …), if any: that lead's own inbox state decides the chat from then on.
   */
  const leadOfCandidate = (c) => (c.phone_e164 ? db.getLeadByPhone(c.phone_e164) : null)
    ?? (c.jid ? db.getLeadByJid(c.jid) : null) ?? (c.lid ? db.getLeadByJid(c.lid) : null);
  /** The most chats to check the Unsure tab lists, and counts: one list for both. */
  const CANDIDATES_SHOWN = 200;
  /**
   * The owner's real-estate chats to check, as his Unsure tab lists and counts them. The
   * store already leaves out, in SQL, a chat that has become a lead; a colleague's or a
   * never-list number is left out here (one team check per row, at most 200 rows).
   */
  const candidatesShown = () => inbox.listCandidates({ limit: CANDIDATES_SHOWN }).filter((c) => !excludedCandidate(c));

  /** How far back "Chats to check" lists the old out leads that wrote (DESIGN §3.1). */
  const OLD_OUT_MS = 30 * 86_400_000;
  let oldOutStmt = null;
  /**
   * An out lead the owner marked before the move that wrote under the own rule (DESIGN §3.1,
   * critic round 2 #12): the poller keeps nothing it wrote and raises the `old_out_wrote` alert,
   * one ledger row a lead a day (`al:old_out_wrote:<lead>:<day>`). Listed from those rows of
   * the last 30 days, whatever became of the note: the lead id and the newest time only, the
   * name read from the lead row, never a word it wrote. Only a lead still `out` (Move brings it
   * in, as today), in the SQL before the limit, and not a colleague's or a never-list number,
   * read page by page until the list is full, so neither kind can crowd an eligible lead out.
   * An alert older than the lead's newest *Not a client* (its latest `inbox_out` audit row) is
   * handled: the owner moved it in and marked it out again since, so only a newer one lists it.
   * A dismissed chat to check that wrote (a candidate's row, no lead) is not listed: it has no
   * lead to name or move, and it stays dismissed. A read that fails is an empty list, never a
   * page that will not open.
   */
  function oldOutShown() {
    try {
      oldOutStmt ??= db.db.prepare(`SELECT n.lead_id AS lead_id, MAX(n.created) AS ts FROM owner_notes n
        JOIN leads l ON l.lead_id = n.lead_id AND l.inbox_state = 'out'
        LEFT JOIN (SELECT target, MAX(ts) AS out_ts FROM audit_log WHERE action = 'inbox_out' GROUP BY target) o ON o.target = n.lead_id
        WHERE n.kind = 'alert' AND n.dedupe_key GLOB 'al:old_out_wrote:*' AND n.created >= ?
          AND (o.out_ts IS NULL OR n.created > o.out_ts)
        GROUP BY n.lead_id ORDER BY ts DESC, n.lead_id LIMIT ? OFFSET ?`);
      const since = now() - OLD_OUT_MS;
      const out = [];
      for (let offset = 0; out.length < CANDIDATES_SHOWN; offset += CANDIDATES_SHOWN) {
        const rows = oldOutStmt.all(since, CANDIDATES_SHOWN, offset);
        for (const row of rows) {
          const lead = db.getLead(row.lead_id);
          if (lead && !excludedLead(lead) && out.length < CANDIDATES_SHOWN) out.push({ lead_id: lead.lead_id, name: lead.name, ts: row.ts });
        }
        if (rows.length < CANDIDATES_SHOWN) break;
      }
      return out;
    } catch (err) {
      log({ level: 'warn', evt: 'dash.section_failed', section: 'old_out', error: errorLabel(err) });
      return [];
    }
  }

  /** The Inbox list's rows for one person, in the list's own order, with rule 1 applied. */
  const inboxRowsFor = (me) => inboxRows(me, undefined);
  /** What the Inbox list is drawn from (P3-12): a change in any of it redraws the list. */
  const listToken = (rows) => `${rows.length}:${rows.reduce((n, r) => n + (Number(r.unread) || 0), 0)}:${rows.reduce((m, r) => Math.max(m, Number(r.last_msg_ts) || 0), 0)}`;

  /**
   * `GET /v1/admin/inbox/pulse[?lead=]`: what app.js compares with the page it has (P3-12).
   * The list's token is over exactly the rows the page draws; a thread's is its revision,
   * the number the reply form's stale guard uses. A chat the member may not read is 404
   * here as everywhere (rule 1): the pulse must not say whether a hidden chat moved.
   */
  function inboxPulse({ res, url, me }) {
    if (!inbox) return sendJson(res, 404, { error: 'not_found' });
    const leadId = url.searchParams.get('lead');
    if (leadId === null) return sendJson(res, 200, { token: listToken(inboxRowsFor(me)) });
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(leadId) || !openChat(db.getLead(leadId))) return sendJson(res, 404, { error: 'not_in_inbox' });
    return sendJson(res, 200, { token: String(inbox.revision(leadId)) });
  }

  /**
   * Retell out of credit (2026-10-05 R2), for this member's worker: an active owner, the flag
   * still set, a funds push that reached a device under an hour ago (the push TTL), and no
   * push about a chat to this member since — that one is what the phone shows now, and the tap
   * should open its chat. All but the last are durable, so a restart changes nothing.
   */
  function fundsDue(me) {
    if (me.role !== 'owner' || typeof alerts?.fundsPending !== 'function') return false;
    if (fundsOutSince(team) === null) return false;
    return alerts.fundsPending(me.user_id, fundsAlertedAt(team));
  }

  /**
   * Which of the worker's three fixed notifications a push is (U3/U4, R2): Retell out of
   * credit, for an owner it was pushed to (above all else: Dana is down for every client);
   * else an owner's newest "chat to check" while it is newer than their newest unread inbox
   * message; otherwise an inbox message. Decided here, signed in: the push itself carries
   * nothing.
   */
  function alertKind(me) {
    if (fundsDue(me)) return { kind: 'funds', check: null };
    const check = me.role === 'owner' && alerts ? alerts.pendingCheck(me.user_id) : null;
    if (!check) return { kind: 'inbound', check: null };
    const rows = inbox ? inboxRowsFor(me) : [];
    const newestUnread = rows.filter((r) => (Number(r.unread) || 0) > 0).reduce((m, r) => Math.max(m, Number(r.last_msg_ts) || 0), 0);
    // Like with like: the check's triggering message against the newest unread message.
    return check.msgTs > newestUnread ? { kind: 'check', check } : { kind: 'inbound', check: null };
  }

  /** `GET /dashboard/push/latest`: the worker's one question per push (U3). A kind, never a name or text. */
  function pushLatest({ res, me }) { return sendJson(res, 200, { kind: alertKind(me).kind }); }

  /**
   * `GET /dashboard/push/open`: where a tapped alert lands (P3-4, U4, R2). Retell out of
   * credit opens the first unread chat like an inbox alert (the list carries the banner), or
   * the Team page when nothing is unread. An owner's pending
   * "chat to check", when it is newer than their unread messages, opens the Unsure page with
   * that chat first. Otherwise the first row with unread messages of the member's own list
   * (unread first, newest first, rule 1 applied); with nothing unread — a colleague read it
   * first, or the tap came late — the newest chat, which is the list's first row; with no
   * chat at all, the list. The notification carries nothing, so the chat is chosen here,
   * signed in.
   */
  function pushOpen({ res, me }) {
    const { kind, check } = alertKind(me);
    if (kind === 'check') return redirect(res, `/dashboard/inbox?tab=unsure&focus=${encodeURIComponent(check.leadId)}`, 302);
    const rows = inbox ? inboxRowsFor(me) : [];
    const unread = rows.find((r) => (Number(r.unread) || 0) > 0) ?? null;
    // Funds: a client may be waiting (the 402's own hand-over), so an unread chat comes first;
    // with nothing unread, the Team page, where the banner says what to do.
    if (kind === 'funds' && !unread) return redirect(res, '/dashboard/team', 302);
    const first = unread ?? rows[0] ?? null;
    return redirect(res, first ? `/dashboard/inbox/${encodeURIComponent(first.lead_id)}` : '/dashboard/inbox', 302);
  }

  /**
   * The owner's Unsure tab: the guesses, the chats to check, the old out leads that wrote. A tapped "chat to check" (U4) comes
   * first: only an id of a chat the list would show anyway (Unsure, not excluded); anything else is ignored, so a focus can never
   * change the page — no telling an excluded or unknown id apart at the 200-row cut.
   */
  function unsureLists(asked) {
    const focusLead = /^[A-Za-z0-9_-]{1,64}$/.test(asked ?? '') ? db.getLead(asked) : null;
    const focus = focusLead && inbox.isUnsureChat(focusLead.lead_id) && !excludedLead(focusLead) ? focusLead.lead_id : null;
    return { rows: inbox.listUnsure({ first: focus }).filter((l) => !excludedLead(l)), candidates: candidatesShown(), oldOut: oldOutShown(), focus };
  }
  /** Counted from the rows the Unsure tab shows (T08), never the store's raw counts. For an owner only: the tab is not the team's. */
  const unsureCount = () => inbox.listUnsure({ limit: 1000 }).filter((l) => !excludedLead(l)).length + candidatesShown().length + oldOutShown().length;
  /** Since when Retell is out of credit, while some chat still goes to Retell (2026-12-13 spec §1.5), else null. Owners only. */
  const fundsOutNow = () => (retellInUse() ? fundsOutSince(team) : null);

  function inboxList({ res, url, me }) {
    if (!inbox) return noSuchPage(res, me);
    const ok = inboxOk(url.searchParams.get('ok'));
    const error = knownError(url.searchParams.get('error'));
    const owner = me.role === 'owner';
    if (url.searchParams.get('tab') === 'unsure') {
      if (!owner) return sendHtml(res, 403, messagePage({ title: 'Owners only', message: 'Only an owner can see the Unsure list.', me }));
      return sendHtml(res, 200, unsurePage({ me, ...unsureLists(url.searchParams.get('focus')), ok, error, now: now() }));
    }
    const rows = inboxRowsFor(me);
    return sendHtml(res, 200, inboxPage({
      me,
      rows,
      unsureCount: owner ? unsureCount() : 0,
      ok,
      error,
      now: now(),
      pulseToken: listToken(rows),
      fundsOut: owner ? fundsOutNow() : null,
    }));
  }

  async function inboxThread({ res, url, user }, leadId) {
    if (!inbox) return noSuchPage(res, withUnread(user));
    if (!openChat(db.getLead(leadId))) return notInInbox(res, withUnread(user));
    await refreshChat(db.getLead(leadId));
    // Read again: the refresh may have learned the chat's lid or phone jid.
    const lead = db.getLead(leadId);
    if (!openChat(lead)) return notInInbox(res, withUnread(user));
    return renderThread(res, { user, lead, ok: url.searchParams.get('ok'), error: url.searchParams.get('error') });
  }

  /** How each of `sender.reply`'s refusals is answered: HTTP status, then the page's message code. */
  const REPLY_REFUSALS = {
    stale: [409, 'stale'],
    lid_only: [409, 'lid_only'],
    bad_text: [400, 'bad_text'],
    bad_send_id: [400, 'bad_send_id'],
    sending_disabled: [503, 'sending_disabled'],
    replies_off: [503, 'replies_off'],
    rate_limited: [429, 'reply_rate_limited'],
  };
  /** Refusals that mean the chat itself may not be answered (rule 1): no page of it is drawn. */
  const NOT_ANSWERABLE = new Set(['not_found', 'not_in_inbox', 'excluded']);
  /** A writer who is no longer signed in: a form goes to the login, JSON gets a 401. */
  const signedOut = (res, form) => (form ? toLogin(res, '', 303) : sendJson(res, 401, { error: 'unauthorised' }));

  async function inboxReply({ req, res, fields, form, me }, leadId) {
    if (!sender) return sendJson(res, 404, { error: 'not_found' });
    const back = `/dashboard/inbox/${encodeURIComponent(leadId)}`;
    // Asked here as well as in the sender, and before the refresh: a chat that is not in
    // the inbox must not cost an Evolution read, let alone a send.
    if (!openChat(db.getLead(leadId))) return refuseChat(res, form, me);
    await refreshChat(db.getLead(leadId));
    // The session, asked again now the refresh is done: it can take seconds, and a person
    // deactivated (or signed out) meanwhile must not send on the strength of a check made
    // before. The sender reads the member again right before its outbox row as well.
    if (!currentUser(req)) return signedOut(res, form);
    // And the chat, asked again for the same reason: the identity check can fail while the
    // refresh is out, and the sender has no own-number gate of its own (DESIGN §13.2).
    if (!openChat(db.getLead(leadId))) return refuseChat(res, form, me);

    const text = asText(fields.text).replace(/\r\n?/g, '\n').trim();
    const out = await sender.reply({ sendId: asText(fields.send_id), leadId, userId: me.user_id, text, seenRev: asRev(fields.seen_rev) });
    if (out.error === 'inactive_user') return signedOut(res, form);
    const inFlight = out.duplicate && (out.status === 'pending' || out.status === 'uncertain');
    const outcome = out.ok ? 'accepted' : (out.uncertain || inFlight) ? 'uncertain' : 'failed';
    // Audited once per request that reached WhatsApp (sent, perhaps sent, or turned away
    // by it) — never a refusal made here first, never a resubmit — with the outcome only.
    const attempted = out.ok || out.uncertain || out.error === 'network' || String(out.error ?? '').startsWith('http_');
    if (!out.duplicate && attempted) {
      audit?.record({ userId: me.user_id, action: 'reply_sent', target: leadId, meta: { status: outcome } });
      log({ evt: 'dash.reply', leadId, status: outcome });
    }
    if (outcome === 'accepted') return answer(res, { form, back: `${back}?ok=sent`, status: 200, payload: { ok: true, status: outcome, send_id: out.sendId } });
    // It may well have gone. Say so and let the person look at WhatsApp: never retried,
    // and the words are not kept for a resubmit that could send them twice.
    if (outcome === 'uncertain') return answer(res, { form, back: `${back}?error=send_uncertain`, status: 202, payload: { ok: false, error: 'send_uncertain', send_id: out.sendId } });
    if (NOT_ANSWERABLE.has(out.error)) return refuseChat(res, form, me);
    // Anything else was turned away upstream (Evolution, the gate) or is a resubmit of a
    // send that failed: 503, never 502 or 504 — Cloudflare puts its own page in place of
    // those, and the thread with the words still in the box would never reach the writer.
    const [status, error] = !out.duplicate && Object.hasOwn(REPLY_REFUSALS, out.error) ? REPLY_REFUSALS[out.error] : [503, 'send_failed'];
    if (!form) return sendJson(res, status, { error });
    const lead = db.getLead(leadId);
    if (!openChat(lead)) return notInInbox(res, withUnread(me));
    // The page again, the words still in the box and a fresh send_id: nothing in a URL (P2-9).
    return renderThread(res, { status, user: me, lead, draft: text, error });
  }

  /**
   * A form reply whose body is over `REPLY_MAX_BODY_BYTES`: the thread again with `bad_text`
   * (the words were thrown away unread, so there is no draft to keep). Only a page is drawn
   * — no write, nothing sent — so it asks only what a page asks: a signed-in person, an open
   * chat.
   *
   * `drained`: the body was read to its end (it stopped short of `REPLY_DRAIN_MAX_BYTES`),
   * so this is the ordinary over-long-reply answer on a connection that stays. Otherwise the
   * rest was never read: 413, and the connection goes with the answer (refuseBody).
   */
  function replyTooLarge(req, res, leadId, drained) {
    if (!drained) res.setHeader('Connection', 'close');
    const me = currentUser(req);
    if (!me) return toLogin(res, '', 303);
    if (!inbox || !sender) return sendJson(res, 404, { error: 'not_found' });
    const lead = db.getLead(leadId);
    if (!openChat(lead)) return notInInbox(res, withUnread(me));
    const [status, error] = drained ? REPLY_REFUSALS.bad_text : [413, 'bad_text'];
    return renderThread(res, { status, user: me, lead, error });
  }

  function inboxHandler({ res, fields, form, me }, leadId) {
    const back = `/dashboard/inbox/${encodeURIComponent(leadId)}`;
    if (!openChat(db.getLead(leadId))) return refuseChat(res, form, me);
    // Anyone on the team may hand a chat to any active person, or to nobody (P2-15).
    const raw = asText(fields.user_id).trim();
    const target = raw ? team.getUser(raw) : null;
    if (raw && !(target && target.active)) return answer(res, { form, back: `${back}?error=bad_handler`, status: 400, payload: { error: 'bad_handler' } });
    const to = target ? target.user_id : null;
    inbox.setHandler(leadId, to);
    audit?.record({ userId: me.user_id, action: 'handler', target: leadId, meta: { to } });
    log({ evt: 'dash.handler', leadId });
    return answer(res, { form, back: `${back}?ok=handler`, status: 200, payload: { ok: true, handler_user_id: to } });
  }

  /**
   * The chat's Dana switches (P4-4): `dana_off` is anyone's on the team, `dana_test` — she
   * answers here even while off everywhere, the owner's way to try her on his own second
   * phone's chat — is the owner's alone. Exactly one of the two, '0' or '1', or nothing is
   * written. A test on a chat where she is off is refused (`bad_dana`): the page never offers
   * it, and "off here" wins. Audited with the switch and its value; the log line carries the
   * lead id only.
   */
  function inboxDana({ res, fields, form, me }, leadId) {
    const back = `/dashboard/inbox/${encodeURIComponent(leadId)}`;
    const lead = db.getLead(leadId);
    if (!openChat(lead)) return refuseChat(res, form, me);
    const keys = ['dana_off', 'dana_test'].filter((k) => Object.hasOwn(fields, k));
    const value = keys.length === 1 ? asText(fields[keys[0]]) : '';
    if (keys.length !== 1 || !['0', '1'].includes(value)) return answer(res, { form, back: `${back}?error=bad_dana`, status: 400, payload: { error: 'bad_dana' } });
    const [key] = keys;
    if (key === 'dana_test' && me.role !== 'owner') {
      log({ level: 'warn', evt: 'dash.owner_only', path: '/v1/admin/inbox/:id/dana' });
      return sendJson(res, 403, { error: 'owner_only' });
    }
    if (key === 'dana_test' && value === '1' && Number(lead.dana_off) === 1) return answer(res, { form, back: `${back}?error=bad_dana`, status: 400, payload: { error: 'bad_dana' } });
    // The kill switch ends a test too (P4-4 amended): "off here" wins, and the page never
    // shows the two at once.
    const patch = key === 'dana_off' && value === '1' ? { dana_off: 1, dana_test: 0 } : { [key]: Number(value) };
    db.updateLead(leadId, patch);
    audit?.record({ userId: me.user_id, action: 'dana_chat', target: leadId, meta: patch });
    log({ evt: 'dash.dana_chat', leadId, [key]: Number(value) });
    return answer(res, { form, back: `${back}?ok=dana`, status: 200, payload: { ok: true, ...patch } });
  }

  /**
   * "Let the AI answer again" (DESIGN §3.3): anyone on the team, in a chat of the inbox (rule
   * 1), clears the chat's stop (`dana_off`, the client's own since PR-B3) and the assistant's
   * hold (`dana_hold_until`, `dana_hold_reason`). The page says to use it only if the client
   * asked. It writes the lead row and the audit row (`dana_chat`, the patch as meta) and nothing
   * else: no message, no wake; the assistant answers the client's next message under its usual
   * rules. Logged by lead id only.
   */
  function inboxAnswerAgain({ res, form, me }, leadId) {
    const back = `/dashboard/inbox/${encodeURIComponent(leadId)}`;
    if (!openChat(db.getLead(leadId))) return refuseChat(res, form, me);
    const patch = { dana_off: 0, dana_hold_until: null, dana_hold_reason: null };
    db.updateLead(leadId, patch);
    audit?.record({ userId: me.user_id, action: 'dana_chat', target: leadId, meta: patch });
    log({ evt: 'dash.dana_again', leadId });
    return answer(res, { form, back: `${back}?ok=again`, status: 200, payload: { ok: true, ...patch } });
  }

  async function inboxMove({ res, form, me }, leadId) {
    const lead = db.getLead(leadId);
    const leadPage = `/dashboard/leads/${encodeURIComponent(leadId)}`;
    if (!lead) return answer(res, { form, back: '/dashboard/inbox?error=not_a_chat', status: 404, payload: { error: 'not_found' } });
    if (excludedLead(lead)) return answer(res, { form, back: `${leadPage}?error=excluded`, status: 400, payload: { error: 'excluded' } });
    // The rollback guard (DESIGN §13.2): an own-number client is not brought in, nor its history
    // read, while Bona's number is not checked.
    if (viaHidden(lead)) return answer(res, { form, back: `${leadPage}?error=number_unchecked`, status: 409, payload: { error: 'number_unchecked' } });
    // Nothing to read a chat by: no jid, no lid, no phone to make a jid of.
    if (!lead.wa_jid && !lead.wa_lid && !lead.phone_e164) return answer(res, { form, back: `${leadPage}?error=not_a_chat`, status: 400, payload: { error: 'not_a_chat' } });
    const t = now();
    // He vouched for it: its last 30 days may be stored, and nothing older (ingest's floor).
    inbox.setInboxState(leadId, 'in', { since: t, historyFrom: t - OWNER_HISTORY_MS });
    // Off the owner's list of real-estate chats to check, if it was there (D17).
    inbox.removeCandidatesFor({ phone: lead.phone_e164, jid: lead.wa_jid, lid: lead.wa_lid });
    audit?.record({ userId: me.user_id, action: 'inbox_move', target: leadId });
    log({ evt: 'dash.inbox_move', leadId });
    await joinHistory(leadId, t);
    wakeDanaAfterJoin(leadId);
    // A phone-only lead becomes a chat once its history names a jid; until then, the list.
    const back = openChat(db.getLead(leadId)) ? `/dashboard/inbox/${encodeURIComponent(leadId)}?ok=moved` : '/dashboard/inbox?ok=moved';
    return answer(res, { form, back, status: 200, payload: { ok: true, lead_id: leadId } });
  }

  function inboxOut({ res, form, me }, leadId) {
    const lead = db.getLead(leadId);
    if (!lead) return answer(res, { form, back: '/dashboard/inbox?error=not_a_chat', status: 404, payload: { error: 'not_found' } });
    // Not a client (design §4.1): out now, the transcript gone now, and it never comes
    // back on its own — only the owner's Move or Add brings it in again. The viewing seam
    // hears first, while the lead is still as it was (DESIGN §8.4, T10), in one transaction
    // with the purge: when either fails, the chat stays in with its transcript, the marks go
    // back with it, and the request fails, rather than lose one half of the pair. The audit
    // row follows the commit, as on main (see leaveInboxFor).
    const purged = db.transaction(() => {
      beforeLeadLeaves(leadId);
      return inbox.leaveInbox(leadId);
    });
    audit?.record({ userId: me.user_id, action: 'inbox_out', target: leadId });
    log({ evt: 'dash.inbox_out', leadId, messages: purged.messages });
    const back = lead.inbox_state === 'in' ? '/dashboard/inbox?ok=out' : '/dashboard/inbox?tab=unsure&ok=out';
    return answer(res, { form, back, status: 200, payload: { ok: true, purged } });
  }

  async function inboxAdd({ res, fields, form, me }) {
    const raw = asText(fields.phone);
    // A number the owner typed: never a lid or a jid, and international once normalised.
    const digits = /[@:a-zA-Z]/.test(raw) ? null : normalisePhone(raw);
    if (!digits || digits.startsWith('0')) return answer(res, { form, back: '/dashboard/inbox?error=bad_phone', status: 400, payload: { error: 'bad_phone' } });
    if (team.isExcludedPhone(digits)) return answer(res, { form, back: '/dashboard/inbox?error=excluded', status: 400, payload: { error: 'excluded' } });
    if (viaHidden(db.getLeadByPhone(digits))) return answer(res, { form, back: '/dashboard/inbox?error=number_unchecked', status: 409, payload: { error: 'number_unchecked' } });
    const t = now();
    // The one lead write path; `owner_added` never fans out and is born in the inbox (P2-5).
    const { lead } = createOrMergeLead(db, { phone: digits, waJid: `${digits}@s.whatsapp.net` }, {
      channel: 'whatsapp', matchMethod: 'owner_added', now: t, dataDir: cfg.dataDir,
    });
    inbox.setInboxState(lead.lead_id, 'in', { since: t, historyFrom: t - OWNER_HISTORY_MS });
    // A lead now: off the owner's list of real-estate chats to check (D17).
    inbox.removeCandidatesFor({ phone: digits, jid: `${digits}@s.whatsapp.net` });
    audit?.record({ userId: me.user_id, action: 'inbox_add', target: lead.lead_id });
    log({ evt: 'dash.inbox_add', leadId: lead.lead_id });
    await joinHistory(lead.lead_id, t);
    wakeDanaAfterJoin(lead.lead_id);
    return answer(res, { form, back: `/dashboard/inbox/${encodeURIComponent(lead.lead_id)}?ok=added`, status: 200, payload: { ok: true, lead_id: lead.lead_id } });
  }

  /**
   * *Move to Bona inbox* on a real-estate chat to check (D17). The owner vouches for it, so
   * it becomes an `owner_added` lead through the one lead write path — no ad fan-out, no
   * new-lead note, born answered (P2-5) — goes `in`, brings its last 30 days, and leaves
   * the list. A colleague's or a never-list number is refused and taken off the list, and
   * so is a row with no phone number (a lid alone, or a WhatsApp channel's jid): A7 makes no
   * lead of one, and the poller notes none. Audited and logged by the candidate's and the
   * lead's ids, never a number.
   */
  async function candidateMove({ res, form, me }, candId) {
    const unsure = '/dashboard/inbox?tab=unsure';
    const c = inbox.getCandidate(candId);
    if (!c || c.state !== 'open') return answer(res, { form, back: `${unsure}&error=candidate_gone`, status: 404, payload: { error: 'not_found' } });
    if (!c.phone_e164 || (c.jid && !c.jid.endsWith('@s.whatsapp.net'))) {
      inbox.removeCandidate(c.cand_id);
      return answer(res, { form, back: `${unsure}&error=candidate_no_number`, status: 400, payload: { error: 'candidate_no_number' } });
    }
    const ids = { phone: c.phone_e164, jid: c.jid, lid: c.lid };
    const existing = leadOfCandidate(c);
    if (excludedCandidate(c) || (existing && excludedLead(existing))) {
      inbox.removeCandidatesFor(ids);
      return answer(res, { form, back: `${unsure}&error=excluded`, status: 400, payload: { error: 'excluded' } });
    }
    if (viaHidden(existing)) return answer(res, { form, back: `${unsure}&error=number_unchecked`, status: 409, payload: { error: 'number_unchecked' } });
    const t = now();
    const { lead } = createOrMergeLead(db, { name: c.name, phone: c.phone_e164, waJid: c.jid, waLid: c.lid }, {
      channel: 'whatsapp', matchMethod: 'owner_added', now: t, dataDir: cfg.dataDir,
    });
    inbox.setInboxState(lead.lead_id, 'in', { since: t, historyFrom: t - OWNER_HISTORY_MS });
    inbox.removeCandidatesFor(ids);
    audit?.record({ userId: me.user_id, action: 'inbox_move', target: c.cand_id, meta: { lead_id: lead.lead_id } });
    log({ evt: 'dash.candidate_move', candId: c.cand_id, leadId: lead.lead_id });
    await joinHistory(lead.lead_id, t);
    wakeDanaAfterJoin(lead.lead_id);
    const back = openChat(db.getLead(lead.lead_id)) ? `/dashboard/inbox/${encodeURIComponent(lead.lead_id)}?ok=moved` : '/dashboard/inbox?ok=moved';
    return answer(res, { form, back, status: 200, payload: { ok: true, lead_id: lead.lead_id } });
  }

  /** *Not a client* on a real-estate chat to check: off the list, and not listed again (D17). */
  function candidateDismiss({ res, form, me }, candId) {
    const unsure = '/dashboard/inbox?tab=unsure';
    if (!inbox.dismissCandidate(candId)) return answer(res, { form, back: `${unsure}&error=candidate_gone`, status: 404, payload: { error: 'not_found' } });
    audit?.record({ userId: me.user_id, action: 'inbox_out', target: candId });
    log({ evt: 'dash.candidate_dismiss', candId });
    return answer(res, { form, back: `${unsure}&ok=dismissed`, status: 200, payload: { ok: true } });
  }

  /* -------------------- phone alerts -------------------- */

  /**
   * A member's own device, alerts on or off (P3-5, P3-6). Meant for JSON (a form body cannot
   * carry the nested keys and is refused as `bad_keys`); the row is bound to the session
   * making the call, so logging out here ends alerts here. The session is named by its hash
   * — what `auth_sessions` holds — never by the cookie's token. The endpoint and the keys are
   * validated in lib/alerts.mjs (only the real push services, a real P-256 point) and never
   * logged: the endpoint is a bearer capability. app.js re-posts a device on every page load
   * (P3-11), so only a device seen for the first time, or one that has changed hands (a
   * shared phone signed in as someone else), makes a log line.
   */
  function pushWrite({ req, res, fields, me }, p) {
    if (p === '/v1/admin/push/unsubscribe') {
      const removed = alerts ? alerts.unsubscribe({ userId: me.user_id, endpoint: fields.endpoint }) : false;
      if (removed) log({ evt: 'push.unsubscribed', userId: me.user_id });
      return sendJson(res, 200, { ok: true, removed });
    }
    if (!alerts?.configured) return sendJson(res, 503, { error: 'push_off' });
    const out = alerts.subscribe({ userId: me.user_id, sessionHash: tokenHash(sessionToken(req)), endpoint: fields.endpoint, keys: fields.keys });
    if (!out.ok) return sendJson(res, 400, { error: out.error });
    if (out.created || out.moved) log({ evt: 'push.subscribed', userId: me.user_id, moved: out.moved });
    return sendJson(res, 200, { ok: true });
  }

  /**
   * A member's own passkeys (spec §3.2, §3.4), behind handleAdmin's gates (signed in, our origin, the marker, the member
   * read again after the body):
   * - `/v1/admin/passkeys/options`: creation options for the signed-in member (their WebAuthn user handle, never the
   *   phone or the user id; ES256 or RS256; a discoverable credential with user verification; no attestation; their
   *   own passkeys excluded) and a `create` challenge bound to them and to a fresh `bona_dash_pk` cookie.
   * - `/v1/admin/passkeys` (JSON): the browser's credential. The challenge is spent first (the cookie cleared) and must
   *   be this member's; webauthn.mjs `verifyRegistration` with our origin and rpId; then the store (one row per
   *   credential, ten a person). Audited `passkey_add` with the device label only. Any failure: the one 400.
   * - `/v1/admin/passkeys/remove` (form or JSON, `cred`): an owner removes anyone's, anyone else only their own (any
   *   other is refused like one that is not there: 403). The credential id rides in the body, not the address, so no
   *   log line that names a path ever holds one. A form goes back to the People tab only for an owner who came from
   *   it (`from=people`), else to Setup. Audited `passkey_remove` with whose it was.
   */
  function passkeyWrite({ req, res, fields, form, me }, p) {
    if (p === '/v1/admin/passkeys/remove') {
      const owner = me.role === 'owner';
      const back = owner && fields.from === 'people' ? '/dashboard/team/people'
        : fields.from === 'account' ? '/dashboard/account' : '/dashboard/integrations';
      const removed = passkeyStore().remove(asText(fields.cred), { userId: owner ? null : me.user_id });
      if (!removed) {
        return answer(res, {
          form, back: `${back}?error=passkey_not_found`,
          status: owner ? 404 : 403, payload: { error: owner ? 'passkey_not_found' : 'forbidden' },
        });
      }
      audit?.record({ userId: me.user_id, action: 'passkey_remove', target: removed.user_id });
      return answer(res, { form, back: `${back}?ok=passkey_removed`, status: 200, payload: { ok: true } });
    }
    if (p === '/v1/admin/passkeys/options') {
      const handle = webauthnSite ? passkeyStore().webauthnId(me.user_id) : null;
      if (!handle) return passkeyFailed(res, 'add', 'no_site');
      const { nonce, challenge } = passkeyStore().newChallenge('create', { userId: me.user_id });
      addSetCookie(res, pkCookieValue(nonce));
      const name = typeof me.name === 'string' && me.name ? me.name : 'Bona';
      return sendJson(res, 200, { publicKey: {
        challenge,
        rp: { id: webauthnSite.rpId, name: 'Bona' },
        user: { id: handle, name, displayName: name },
        pubKeyCredParams: [{ type: 'public-key', alg: ALG_ES256 }, { type: 'public-key', alg: ALG_RS256 }],
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        attestation: 'none',
        excludeCredentials: passkeyStore().list(me.user_id).map((k) => ({ type: 'public-key', id: k.cred_id })),
        timeout: CHALLENGE_TTL_MS,
      } });
    }
    const ch = passkeyStore().takeChallenge(readPkCookie(req), 'create');
    addSetCookie(res, clearedPkCookie());
    if (form) return passkeyFailed(res, 'add', 'form');
    if (!ch || ch.userId !== me.user_id || !webauthnSite) return passkeyFailed(res, 'add', 'challenge');
    let reg;
    try {
      reg = verifyRegistration({
        clientDataJSON: fields.clientDataJSON, attestationObject: fields.attestationObject,
        expectedChallenge: ch.challenge, origin: webauthnSite.origin, rpId: webauthnSite.rpId,
      });
    } catch (err) {
      return passkeyFailed(res, 'add', err instanceof WebAuthnError ? err.code : 'error');
    }
    const label = labelFromUa(req.headers['user-agent']);
    const out = passkeyStore().add({ userId: me.user_id, credId: reg.credId, publicKey: reg.publicKey, alg: reg.alg, signCount: reg.signCount, label });
    if (!out.ok) return passkeyFailed(res, 'add', out.error);
    audit?.record({ userId: me.user_id, action: 'passkey_add', target: me.user_id, meta: { label } });
    log({ evt: 'dash.passkey_added', role: me.role });
    return sendJson(res, 200, { ok: true });
  }

  /* -------------------- the easy staff sign-in (2026-12-13 design §4-§9) -------------------- */

  // Its routes live in routes-signin.mjs; it gets this file's responses and gates, nothing else.
  const signin = createSigninRoutes({
    db, cfg, team, audit, authenticator, alerts, sendAlert: sendAlert ?? sendCode, fetchImpl, oidcProviders, log, now,
    kit: { sendHtml, sendJson, redirect, addSetCookie, sameOrigin, hasMarker, fieldsOf, refuseBody, currentUser, uaOf, loginNext, answer, sessionToken },
    passkeyStore,
  });

  /* -------------------- dispatch -------------------- */

  const LEAD_PATH = /^\/dashboard\/leads\/([A-Za-z0-9_-]{1,64})$/;
  const CALL_PATH = /^\/dashboard\/calls\/([A-Za-z0-9_-]{1,140})$/;
  /** A phone call's recording (only phone calls have one; a missed ring's id never does). */
  const CALL_AUDIO_PATH = /^\/dashboard\/calls\/(bona-\d{8}-\d{6}-[0-9a-f]{6})\/audio$/;
  /** The owner's delete of a call (a deletion request). */
  const ADMIN_CALL = /^\/v1\/admin\/calls\/([A-Za-z0-9_-]{1,140})\/delete$/;
  const INBOX_PATH = /^\/dashboard\/inbox\/([A-Za-z0-9_-]{1,64})$/;
  /** The Team page and its four tabs (2026-12-13 spec §1.1); /dashboard/team alone is the Switches tab. */
  const TEAM_TAB_PATH = /^\/dashboard\/team(?:\/(people|switches|money|stats|signins))?$/;
  /** The confirm page before "Sign out everywhere" for one member (2026-12-13 easy-staff-sign-in design §8). */
  const TEAM_SIGNOUT_PATH = /^\/dashboard\/team\/people\/([A-Za-z0-9_-]{1,64})\/signout$/;
  const ADMIN_LEAD = /^\/v1\/admin\/leads\/([A-Za-z0-9_-]{1,64})(?:\/(stage|note|task))?$/;
  const ADMIN_TEAM = /^\/v1\/admin\/team\/([A-Za-z0-9_-]{1,64})\/(deactivate|reactivate|role|emails|signout-all)$/;
  const ADMIN_INBOX = /^\/v1\/admin\/inbox\/([A-Za-z0-9_-]{1,64})\/(reply|handler|move|out|dana|answer_again)$/;
  /** Inbox writes only an owner makes (D9); reply, handler, the Dana switch and "Let the AI answer again" are anyone's on the team. */
  const OWNER_INBOX_WRITES = new Set(['move', 'out']);
  /** The owner's decisions on a real-estate chat to check (D17): his alone. */
  const ADMIN_CANDIDATE = /^\/v1\/admin\/inbox\/candidates\/([A-Za-z0-9_-]{1,64})\/(move|dismiss)$/;
  const OWNER_WRITES = new Set(['/v1/admin/team', '/v1/admin/never', '/v1/admin/never/remove', '/v1/admin/settings', '/v1/admin/stop-all', '/v1/admin/limits', '/v1/admin/inbox/add',
    '/v1/admin/dial', '/v1/admin/look']);
  /** A member's own device's alerts (P3-5): anyone on the team, their own subscriptions only. */
  const PUSH_WRITES = new Set(['/v1/admin/push/subscribe', '/v1/admin/push/unsubscribe']);
  /** Passkeys (spec §3.2, §3.4): anyone on the team adds their own; removing another's is the owner's (passkeyWrite). */
  const PASSKEY_WRITES = new Set(['/v1/admin/passkeys/options', '/v1/admin/passkeys', '/v1/admin/passkeys/remove']);
  /** My devices (2026-12-13 easy-staff-sign-in design §8): anyone on the team, their own sessions and accounts only. */
  const ACCOUNT_WRITES = new Set(['/v1/admin/account/signout', '/v1/admin/account/signout-others', '/v1/admin/account/identity/remove']);

  const owns = ownsDashboardPath;

  async function handleHtml({ req, res, url, p, ip }) {
    /* --- the app's fixed files: public, whoever asks (P3-2) --- */
    // `p` has its trailing slash stripped by index.mjs; `/dashboard/sw.js/` is not a file.
    const asset = ASSETS.get(p);
    if (asset && !url.pathname.endsWith('/')) return sendAsset(req, res, asset, p);
    if (p === '/dashboard/tiktok/callback') return tiktokCallback({ req, res, url });
    /* --- login, the only pages reachable signed out --- */
    if (p === '/dashboard/login') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method_not_allowed' });
      // A page that names a return-to decides it, as the forms do: one that is not a deep link
      // is none, and an earlier login's cookie must not stand in for it at the verify.
      if (url.searchParams.has('next') && !loginNext(url.searchParams.get('next'))) clearNextCookie(req, res);
      if (signedIn(req)) return redirect(res, loginNext(url.searchParams.get('next')) ?? '/dashboard', 302);
      // A browser's device cookie (2026-12-13 easy-staff-sign-in design §7), once.
      signin.ensureDevice(req, res);
      return sendHtml(res, 200, loginView(req, url));
    }
    if (p === '/dashboard/login/code') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
      return loginCode({ req, res, ip });
    }
    if (p === '/dashboard/login/verify') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
      return loginVerify({ req, res, ip });
    }
    if (p === '/dashboard/login/wait') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
      return loginWait({ req, res, ip });
    }
    if (p === '/dashboard/login/passkey/options' || p === '/dashboard/login/passkey/verify') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
      return passkeyLogin({ req, res, ip, step: p.endsWith('/options') ? 'options' : 'verify' });
    }
    if (signin.ownsPublic(p)) return signin.handle({ req, res, url, p, ip });
    const linkMatch = LINK_PATH.exec(p);
    if (linkMatch) return linkRoute({ req, res, ip, token: linkMatch[1], approve: Boolean(linkMatch[2]) });
    if (p === '/dashboard/logout') {
      if (req.method === 'POST') return logout({ req, res, ip });
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method_not_allowed' });
      if (!signedIn(req)) return toLogin(res);
      return sendHtml(res, 200, logoutPage());
    }

    /* --- everything else needs a signed-in, active member --- */
    const user = currentUser(req);
    if (p === '/dashboard/pk-later') {
      if (!user) return toLogin(res);
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
      return pkLater({ req, res, ip, me: user });
    }
    // The worker's question (U3): JSON both ways — its caller is the service worker, which
    // cannot follow a login page, so signed out is a plain 401 and it shows the generic alert.
    if (p === '/dashboard/push/latest') {
      if (!user) return sendJson(res, 401, { error: 'unauthorised' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method_not_allowed' });
      return pushLatest({ res, me: user });
    }
    // A call's recording: signed out is a plain 401 with no bytes (an <audio> element cannot follow a login page).
    const callAudioMatch = CALL_AUDIO_PATH.exec(p);
    if (callAudioMatch) {
      if (!user) return sendJson(res, 401, { error: 'unauthorised' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, HEAD' });
      return callAudio({ req, res }, callAudioMatch[1]);
    }
    // A deep link to a lead or a chat (a note's lead link) keeps where it was going (DESIGN §3.3).
    if (!user) return toLogin(res, withNext('', loginNext(p)));
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method_not_allowed' });
    // The new look (day/): its own pages, and the old addresses whose new page is ready while the look is `new`.
    if (day.owns(p)) return day.handle({ req, res, url, p, me: user });
    const moved = day.movedTo(p, url);
    if (moved) return redirect(res, moved, 302);
    // A thread marks itself read before it is drawn, so it counts its own badge.
    const threadMatch = INBOX_PATH.exec(p);
    if (threadMatch) return inboxThread({ res, url, user }, threadMatch[1]);
    // Every other signed-in page carries the person's unread count for the Inbox badge.
    const me = withUnread(user);

    // A tapped alert (P3-4): a redirect, so the notification itself carries nothing.
    if (p === '/dashboard/push/open') return pushOpen({ res, me });
    if (p === '/dashboard') return overview({ req, res, url, me });
    if (p === '/dashboard/leads') return leads({ res, url, me });
    const leadMatch = LEAD_PATH.exec(p);
    if (leadMatch) return leadDetail({ res, url, me }, leadMatch[1]);
    if (p === '/dashboard/calls') return callsList({ res, url, me });
    const callMatch = CALL_PATH.exec(p);
    if (callMatch) return callDetail({ res, url, me }, callMatch[1]);
    if (p === '/dashboard/listings') return listings({ res, me });
    if (p === '/dashboard/spend') return spend({ res, url, me });
    if (p === '/dashboard/integrations') return integrations({ res, url, me });
    if (p === '/dashboard/account') return signin.accountView({ req, res, url, me });
    if (p === '/dashboard/tiktok') {
      if (me.role !== 'owner') return sendHtml(res, 403, messagePage({ title: 'Owners only', message: 'Only an owner can manage TikTok authorization.', me }));
      return sendHtml(res, 200, tiktokAccountsPage({ me, state: accounts.status(), error: url.searchParams.get('error'), ok: url.searchParams.get('ok') }));
    }
    if (p === '/dashboard/team/stop-all') return stopAllView({ res, me });
    if (p === '/dashboard/team/confirm') return confirmView({ res, url, me });
    const teamTab = TEAM_TAB_PATH.exec(p);
    if (teamTab) return teamView({ res, url, me, tab: teamTab[1] ?? 'switches' });
    const signoutMatch = TEAM_SIGNOUT_PATH.exec(p);
    if (signoutMatch) return signin.signoutConfirmView({ res, me, userId: signoutMatch[1] });
    if (p === '/dashboard/inbox') return inboxList({ res, url, me });
    // A staff file of a chat, a picker thumbnail (PR-2, PR-3): only while the switch is on and the handler exists.
    const fileMatch = FILE_PATH.exec(p);
    if (fileMatch) { const h = media.handler('file'); if (h) return h({ req, res, url, me }, fileMatch[1], fileMatch[2]); }
    const thumbMatch = THUMB_PATH.exec(p);
    if (thumbMatch) { const h = media.handler('thumb'); if (h) return h({ req, res, url, me }, thumbMatch[1]); }
    return sendHtml(res, 404, messagePage({ title: 'Not found', message: 'There is no such page.', me }));
  }

  // The inbox's files and property picker (design-bona.md §2.4): handlers are built by PR-2 / PR-3 (inbox-attach-routes.mjs,
  // inbox-picker-routes.mjs); until then every one of these paths answers what it always did.
  const media = createInboxMediaRoutes({
    team, deps: { team, inbox, sender, chatFiles, propertyLedger, inventory, db, log, now, cfg, openChat, currentUser, sameOrigin, hasMarker,
      // PR-2 (attach + file routes) also needs these:
      sendJson, audit, refreshChat, securityHeaders: SECURITY_HEADERS, factsheetCheck },
  });

  // The new look reads through the same rules as the pages above: who sees which lead, chat and call is decided here only.
  const day = createDayRoutes({
    look, db, inbox, calls, inventory, siteUrl: cfg.siteUrl ?? null, photoProxy, photoHeaders: SECURITY_HEADERS, now, log,
    sendHtml, sendJson, redirect, addSetCookie, cookiesOf, notFound: noSuchPage,
    // Not the 200 rows of the Inbox page: past them somebody who waits would be missing without a word.
    withUnread, leadFor, chatsFor: (me) => inboxRows(me, 1000), leadOfCall, offerFaceId: pkOfferFor, leadList, boardFor,
    waitingFor: (me) => (ownerSees(me) ? everyRow((o) => db.waitingLeads(o)) : staffRows((o) => db.waitingLeads(o))),
    leadsWith: (me, filter) => (ownerSees(me) ? everyRow : staffRows)((o) => db.listLeads({ ...filter, ...o })),
    homeNumbers: listingRows,
    // The clients a search finds, by the rule of the Leads list: an owner every lead, staff the inbox's, counted after the exclusion test.
    findClients(me, q, limit) {
      if (ownerSees(me)) return { total: db.countLeads({ q }), rows: db.listLeads({ q, limit, active: true }) };
      const all = staffRows((o) => db.listLeads({ ...o, q, active: true }));
      return { total: all.length, rows: all.slice(0, limit) };
    },
    // The Inbox pages' own reads, one rule for both looks. The chat list's token is over the old page's rows: the pulse answers that.
    desk: {
      callList: (me, url) => (calls ? callList({ url, me }) : null), callRecord, spendView, statistics,
      leadRecord, openThread, threadHeaders, unsureLists, unsureCount, fundsOut: fundsOutNow, listToken: (me) => listToken(inboxRowsFor(me)),
      pushKey: () => (alerts?.configured ? alerts.publicKey : null),
      alertDevices: (me) => alerts?.countFor?.(me.user_id) ?? 0,
      mayDial: (me, digits) => mayDial(me, ownerSees(me) && dialOn(), digits),
    },
  });

  async function handleAdmin({ req, res, url, p, ip }) {
    const viewer = currentUser(req);
    if (!viewer) return sendJson(res, 401, { error: 'unauthorised' });
    // A stated foreign origin on a route that answers with the owner's leads is refused
    // whatever the method — CORS would stop a browser reading it, but not a script that
    // is not a browser, and this costs nothing.
    if (!sameOrigin(req)) {
      log({ level: 'warn', evt: 'dash.origin_rejected', path: p, ip });
      return sendJson(res, 403, { error: 'forbidden_origin' });
    }

    const leadMatch = ADMIN_LEAD.exec(p);

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (p === '/v1/admin/stats') return adminStats({ res, url });
      if (p === '/v1/admin/leads') return adminLeads({ res, url, me: viewer });
      if (p === '/v1/admin/listings') return adminListings({ res });
      if (p === '/v1/admin/inbox/pulse') return inboxPulse({ res, url, me: viewer });
      // The property picker's list (PR-3): a function only while its switch is on and the handler exists; else the 404 below.
      if (p === PICKER_LIST_PATH) { const h = media.handler('list'); if (h) return h({ req, res, url, me: viewer }); }
      if (leadMatch && !leadMatch[2]) return adminLead({ res, me: viewer }, leadMatch[1]);
      return sendJson(res, 404, { error: 'not_found' });
    }

    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });

    // A file or a property from a chat (PR-2, PR-3): their own body readers, so before `fieldsOf`. A function only while the
    // switch is on and the handler exists; otherwise the path falls through to the same 404 it always had.
    const mediaPost = ADMIN_MEDIA_POST.exec(p);
    if (mediaPost) { const h = media.handler(mediaPost[2]); if (h) return h({ req, res, url, ip, me: viewer }, mediaPost[1]); }

    const tiktokMatch = /^\/v1\/admin\/tiktok\/(connect|refresh|revoke|forget|preview)$/.exec(p);
    if (tiktokMatch) {
      let origin;
      try { origin = new URL(cfg.publicApi).origin; } catch { /* fail closed */ }
      if (!origin || req.headers.origin !== origin) return sendHtml(res, 403, messagePage({ title: 'Request origin could not be verified', message: 'Open the TikTok setup page on the canonical API address in your signed-in owner browser and try again. Your browser must send its same-origin Origin header.' }));
    }
    const teamMatch = ADMIN_TEAM.exec(p);
    const inboxMatch = ADMIN_INBOX.exec(p);
    const candMatch = ADMIN_CANDIDATE.exec(p);
    const callDelMatch = ADMIN_CALL.exec(p);
    const ownerWrite = Boolean((leadMatch && leadMatch[2] === 'task') || teamMatch || tiktokMatch || candMatch || callDelMatch || OWNER_WRITES.has(p) || (inboxMatch && OWNER_INBOX_WRITES.has(inboxMatch[2])));
    const writes = (leadMatch && leadMatch[2]) || (p === '/v1/admin/spend' ? 'spend' : null)
      || ((inboxMatch || candMatch || p === '/v1/admin/inbox/add') ? 'inbox' : null) || (PUSH_WRITES.has(p) ? 'push' : null)
      || (PASSKEY_WRITES.has(p) ? 'passkey' : null) || (ACCOUNT_WRITES.has(p) ? 'account' : null) || (callDelMatch ? 'calls' : null) || (ownerWrite ? 'team' : null);
    if (!writes) return sendJson(res, 404, { error: 'not_found' });

    const replyWrite = Boolean(inboxMatch && inboxMatch[2] === 'reply');
    const parsed = replyWrite
      ? await fieldsOf(req, Math.max(maxBodyBytes, REPLY_MAX_BODY_BYTES), { drainFormTo: REPLY_DRAIN_MAX_BYTES })
      : await fieldsOf(req, maxBodyBytes);
    if (!parsed.ok) {
      // A form reply too big even for its own cap comes back as the thread, with a message
      // a person can act on — never a raw JSON answer in the browser.
      if (replyWrite && parsed.status === 413 && parsed.form) return replyTooLarge(req, res, inboxMatch[1], parsed.drained);
      return refuseBody(req, res, parsed);
    }
    if (!hasMarker(req, parsed.fields)) {
      log({ level: 'warn', evt: 'dash.marker_missing', path: p, ip });
      return sendJson(res, 403, { error: 'forbidden', message: 'X-Bona-Dash: 1 (or _dash=1) is required on a write' });
    }
    // Asked again now the body is in: reading it can take as long as the client likes,
    // and a person deactivated (or demoted) meanwhile must not get the write through on
    // the strength of a check made before they were.
    const me = currentUser(req);
    if (!me) return sendJson(res, 401, { error: 'unauthorised' });
    if (ownerWrite && me.role !== 'owner') {
      const shown = teamMatch ? '/v1/admin/team/:id' : callDelMatch ? '/v1/admin/calls/:id/delete' : inboxMatch ? `/v1/admin/inbox/:id/${inboxMatch[2]}`
        : candMatch ? `/v1/admin/inbox/candidates/:id/${candMatch[2]}` : p;
      log({ level: 'warn', evt: 'dash.owner_only', path: shown });
      return sendJson(res, 403, { error: 'owner_only' });
    }

    const ctx = { res, fields: parsed.fields, form: parsed.form, repeated: parsed.repeated ?? null, me };
    if (tiktokMatch) return tiktokWrite({ ...ctx, req, me: withUnread(me) }, tiktokMatch[1]);
    if (writes === 'push') return pushWrite({ ...ctx, req }, p);
    if (writes === 'passkey') return passkeyWrite({ ...ctx, req }, p);
    if (writes === 'account') return signin.accountWrite({ ...ctx, req }, p);
    if (writes === 'calls') return callDelete(ctx, callDelMatch[1]);
    if (writes === 'inbox') {
      // index.mjs always wires the inbox; routes built without it (older tests, tools) have none.
      if (!inbox) return sendJson(res, 404, { error: 'not_found' });
      if (candMatch) return candMatch[2] === 'move' ? candidateMove(ctx, candMatch[1]) : candidateDismiss(ctx, candMatch[1]);
      if (!inboxMatch) return inboxAdd(ctx);
      const [, leadId, what] = inboxMatch;
      if (what === 'reply') return inboxReply({ ...ctx, req }, leadId);
      if (what === 'handler') return inboxHandler(ctx, leadId);
      if (what === 'dana') return inboxDana(ctx, leadId);
      if (what === 'answer_again') return inboxAnswerAgain(ctx, leadId);
      if (what === 'move') return inboxMove(ctx, leadId);
      return inboxOut(ctx, leadId);
    }
    if (writes === 'task') return saveTask(ctx, leadMatch[1]);
    if (writes === 'stage') return setStage(ctx, leadMatch[1]);
    if (writes === 'note') return addNote(ctx, leadMatch[1]);
    if (writes === 'spend') return saveSpend(ctx);
    if (teamMatch && (teamMatch[2] === 'emails' || teamMatch[2] === 'signout-all')) return signin.teamWrite(ctx, teamMatch[1], teamMatch[2]);
    if (teamMatch) return changePerson(ctx, teamMatch[1], teamMatch[2]);
    if (p === '/v1/admin/team') return addPerson(ctx);
    if (p === '/v1/admin/never') return neverWrite(ctx, false);
    if (p === '/v1/admin/never/remove') return neverWrite(ctx, true);
    if (p === '/v1/admin/settings') return saveSetting(ctx);
    if (p === '/v1/admin/stop-all') return stopAllPost(ctx);
    if (p === '/v1/admin/limits') return saveLimit(ctx);
    if (p === '/v1/admin/look') return saveLook(ctx);
    if (p === '/v1/admin/dial') return dialStart({ ...ctx, req });
    return sendJson(res, 404, { error: 'not_found' });
  }

  /**
   * The entry point `index.mjs` mounts. Returns a promise that resolves once the
   * response has been written.
   */
  async function handle({ req, res, url, p, ip }) {
    if (!limiters.page.take(`dash:${ip}`).ok) return sendJson(res, 429, { error: 'rate_limited' }, { 'Retry-After': '5' });
    try {
      // A page on another host goes to the public address first, before any cookie or session is read (publicPageFor).
      const moved = publicPageFor(req, url, p);
      if (moved) return redirect(res, moved, 302);
      if (p === '/v1/admin' || p.startsWith('/v1/admin/')) return await handleAdmin({ req, res, url, p, ip });
      return await handleHtml({ req, res, url, p, ip });
    } catch (err) {
      log({ level: 'error', evt: 'dash.failed', path: loggedPath(p), error: String(err?.message ?? err) });
      if (res.headersSent) return res.end();
      return sendJson(res, 500, { error: 'internal_error' });
    }
  }

  return { handle, owns, auth: authenticator, stats: statistics, signin };
}
