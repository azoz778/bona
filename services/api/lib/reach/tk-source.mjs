/**
 * Bona Reach (2026-12-11 owner order; PR 1): the old TK leads, read from TK's `bona_reach_v1` view.
 *
 * TK (a separate company system on Supabase) gives Bona one read-only view: a row per person whose last inbound
 * contact with TK was 60-365 days ago, with opt-outs, do-not-call, closed stages and TK's team already removed, the
 * first name only and the needs text cut short (the view's SQL lives in the TK repo). Bona reads it through
 * PostgREST as the `bona_reader` role:
 *
 *   GET {BONA_REACH_TK_URL}/rest/v1/bona_reach_v1?select=<named columns>&order=phone.asc&limit=500&offset=…
 *   apikey: BONA_REACH_TK_APIKEY        Authorization: Bearer BONA_REACH_TK_JWT
 *
 * The three values live in <HOME>/.secrets/bona-reach.env (0600, on the VPS). Like bona-brain.env and
 * bona-mail.env they are read here only, never into `cfg.env` (which every tool handler sees), and the file is read
 * again on every call, so a token written or rotated after the start is picked up without a restart. No systemd
 * EnvironmentFile line is needed.
 *
 * WHY each guard:
 *   - the URL must be https without user info, and no redirect is ever followed: the token goes to TK's host only.
 *     One exception (2026-12-11): plain http to the loopback address 127.0.0.1 or [::1], because TK's Supabase runs on
 *     the same VPS and listens only there (Kong 127.0.0.1:8000, as TK's own app uses it): that traffic never leaves
 *     the machine. Any other http host, `localhost` (a name, resolved by the hosts file) included, is refused; and
 *     plain http is refused outright while an http proxy variable is set (HTTP_PROXY/http_proxy, whatever the Node
 *     flags say; NO_PROXY is not trusted): fetch could then hand the request, the token in clear, to that proxy (Codex
 *     PR 135 r1-r2). The live unit sets none of these;
 *   - pages are ordered by phone: limit/offset over an unordered view can skip or repeat a row between pages;
 *   - the 60-365 day window is checked again here, on Bona's clock: the owner's rule must hold even if the view
 *     changes;
 *   - one phone is one candidate (the newest contact), a phone that is no phone is dropped;
 *   - every failure is a TkSourceError with a code (not_configured, http, network, timeout, bad_response,
 *     too_many) and never the body, a token or a number: the planner then makes no list that day (fail closed)
 *     and alerts the owner once.
 */
import path from 'node:path';
import { loadEnvFile } from '../env.mjs';
import { normalisePhone } from '../phone.mjs';

export const SECRETS_FILE_NAME = 'bona-reach.env';
export const TK_VIEW = 'bona_reach_v1';
/** The view's columns, named: a column TK adds later is never read by accident. */
export const TK_COLUMNS = Object.freeze(['phone', 'tk_id', 'first_name', 'language', 'lead_created_at', 'last_inbound_at', 'interest', 'budget', 'location', 'interests', 'memory']);
export const PAGE_SIZE = 500;
/** The owner's window: last inbound contact at least 60 and at most 365 days ago. */
export const WINDOW_MIN_DAYS = 60;
export const WINDOW_MAX_DAYS = 365;
const DAY_MS = 86_400_000;
/** 20 pages = 10,000 people; TK's view had 871 on 2026-12-11. More is a broken view, not a bigger list. */
const MAX_PAGES = 20;
const TIMEOUT_MS = 15_000;
const TOKEN_RE = /^[\x21-\x7e]{8,4096}$/;
const INTEREST_FIELDS = Object.freeze({ intent: 40, type: 80, location: 120, budget: 80, bedrooms: 40, size: 60, requirements: 200 });

/** A failure to read TK: `code` says which; the message never carries a body, a token or a number. */
export class TkSourceError extends Error {
  constructor(code, message, status = null) {
    super(message);
    this.name = 'TkSourceError';
    this.code = code;
    this.status = status;
  }
}

const clip = (v, max) => (typeof v === 'string' ? Array.from(v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()).slice(0, max).join('') : '');
const toMs = (v) => {
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/** Plain http is allowed only to these hosts (URL-normalised: http://127.1 reads as 127.0.0.1). */
const LOOPBACK_HOSTS = Object.freeze(['127.0.0.1', '[::1]']);

/**
 * Whether a proxy could carry a plain-http request off the machine: an http proxy variable (HTTP_PROXY / http_proxy)
 * is set at all. Whether Node's proxy support is on is NOT parsed (NODE_USE_ENV_PROXY, --use-env-proxy, its quoted or
 * --use_env_proxy spellings in the flags or NODE_OPTIONS: Codex PR 135 r2 found two the flag check missed), and
 * NO_PROXY is not trusted: the variable alone refuses plain http (fail closed). https is never affected.
 */
export function envProxyMayCarryHttp({ env = process.env } = {}) {
  const set = (v) => typeof v === 'string' && v.trim() !== '';
  return set(env?.HTTP_PROXY) || set(env?.http_proxy);
}

/** The view's credentials from a parsed env file, or null when any is missing or malformed. */
function credentialsOf(values, proxied = false) {
  const url = typeof values?.BONA_REACH_TK_URL === 'string' ? values.BONA_REACH_TK_URL.trim() : '';
  const apikey = values?.BONA_REACH_TK_APIKEY;
  const jwt = values?.BONA_REACH_TK_JWT;
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  const secure = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && LOOPBACK_HOSTS.includes(parsed.hostname) && !proxied);
  if (!secure || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (typeof apikey !== 'string' || !TOKEN_RE.test(apikey) || typeof jwt !== 'string' || !TOKEN_RE.test(jwt)) return null;
  return { root: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`, apikey, jwt };
}

/** One `interests` entry: the known fields, clipped; `at` in ms. Anything else is dropped. */
function interestOf(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const out = {};
  for (const [k, max] of Object.entries(INTEREST_FIELDS)) out[k] = clip(x[k], max);
  out.at = toMs(x.at);
  return out;
}

/** One view row as a candidate, or null when it is no person in the window. */
function candidateOf(r, now) {
  if (!r || typeof r !== 'object') return null;
  const phone = typeof r.phone === 'string' ? normalisePhone(r.phone) : null;
  if (!phone || phone.length < 10) return null;
  const lastInboundTs = toMs(r.last_inbound_at);
  if (lastInboundTs == null) return null;
  const age = now - lastInboundTs;
  if (age < WINDOW_MIN_DAYS * DAY_MS || age > WINDOW_MAX_DAYS * DAY_MS) return null;
  return {
    phone,
    tkId: r.tk_id == null ? null : clip(String(r.tk_id), 64) || null,
    firstName: clip(r.first_name, 80).split(/\s+/)[0].slice(0, 40) || null,
    language: r.language === 'en' ? 'en' : 'ar',
    leadCreatedTs: toMs(r.lead_created_at),
    lastInboundTs,
    interest: clip(r.interest, 300),
    budget: clip(r.budget, 120),
    location: clip(r.location, 200),
    interests: (Array.isArray(r.interests) ? r.interests : []).map(interestOf).filter(Boolean).slice(0, 5),
    memory: clip(r.memory, 1200),
  };
}

/**
 * @param {object} deps
 * @param {Record<string,string>} [deps.env]  the config env: only HOME is read (the secrets file's folder)
 * @param {string} [deps.file]  default <HOME>/.secrets/bona-reach.env
 * @param {() => Record<string,string>} [deps.secrets]  test seam: the parsed file
 * @param {typeof globalThis.fetch} [deps.fetchImpl]
 * @param {() => number} [deps.now]
 * @param {number} [deps.timeoutMs]  per request
 * @param {number} [deps.maxPages]
 * @param {() => boolean} [deps.proxied]  test seam: whether an env proxy could carry plain http (envProxyMayCarryHttp)
 */
export function createTkSource(deps = {}) {
  const home = deps.env?.HOME;
  const file = deps.file ?? (home ? path.join(home, '.secrets', SECRETS_FILE_NAME) : null);
  const readSecrets = deps.secrets ?? (() => (file ? loadEnvFile(file) : {}));
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;
  const maxPages = deps.maxPages ?? MAX_PAGES;

  const proxied = deps.proxied ?? (() => envProxyMayCarryHttp());
  const credentials = () => {
    let p;
    try { p = proxied() !== false; } catch { p = true; }
    return credentialsOf(readSecrets(), p);
  };

  async function page(creds, offset, signal) {
    const u = new URL(`${creds.root}/rest/v1/${TK_VIEW}`);
    u.searchParams.set('select', TK_COLUMNS.join(','));
    u.searchParams.set('order', 'phone.asc');
    u.searchParams.set('limit', String(PAGE_SIZE));
    u.searchParams.set('offset', String(offset));
    const deadline = AbortSignal.timeout(timeoutMs);
    let res;
    try {
      res = await fetchImpl(u.toString(), {
        method: 'GET',
        headers: { apikey: creds.apikey, Authorization: `Bearer ${creds.jwt}`, Accept: 'application/json' },
        redirect: 'error',
        signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
      });
    } catch (err) {
      if (deadline.aborted || err?.name === 'TimeoutError') throw new TkSourceError('timeout', `TK view: no answer within ${timeoutMs} ms`);
      throw new TkSourceError('network', `TK view: request failed (${err?.name ?? 'Error'})`);
    }
    if (res.status !== 200) {
      try { await res.body?.cancel(); } catch { /* the body is never read */ }
      throw new TkSourceError('http', `TK view: HTTP ${res.status}`, res.status);
    }
    let json;
    try { json = JSON.parse(await res.text()); } catch { json = undefined; }
    if (!Array.isArray(json)) throw new TkSourceError('bad_response', 'TK view: the answer is not a list', res.status);
    return json;
  }

  return {
    /** True when the secrets file holds a usable URL, apikey and token (read now). */
    configured: () => credentials() !== null,
    /**
     * Every person in the window, newest contact first, one per phone. Rejects with a TkSourceError; never
     * resolves with a partial list.
     * @param {{ signal?: AbortSignal }} [o]
     */
    async candidates({ signal = null } = {}) {
      const creds = credentials();
      if (!creds) throw new TkSourceError('not_configured', `TK view: ${SECRETS_FILE_NAME} is missing or incomplete`);
      const t = now();
      const byPhone = new Map();
      for (let n = 0; ; n += 1) {
        if (n >= maxPages) throw new TkSourceError('too_many', `TK view: more than ${maxPages * PAGE_SIZE} rows`);
        const rows = await page(creds, n * PAGE_SIZE, signal);
        for (const r of rows) {
          const c = candidateOf(r, t);
          if (!c) continue;
          const had = byPhone.get(c.phone);
          if (!had || c.lastInboundTs > had.lastInboundTs) byPhone.set(c.phone, c);
        }
        if (rows.length < PAGE_SIZE) break;
      }
      return [...byPhone.values()].sort((a, b) => b.lastInboundTs - a.lastInboundTs || (a.phone < b.phone ? -1 : 1));
    },
  };
}
