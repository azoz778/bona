/**
 * Server-side fan-out: the events the browser cannot be trusted to deliver.
 *
 * A pixel in a browser is blocked, throttled and consent-gated; the interesting
 * moments (a WhatsApp click, a lead) are exactly the ones an ad blocker eats. So
 * `db.enqueueFanout()` queues those events here and this worker re-sends them from the
 * server, carrying the same `event_id` the browser pixel used. Meta, Snap and TikTok
 * use it for deduplication; GA4 carries it for downstream reconciliation, not automatic deduplication.
 *
 * Everything is optional. A destination with no credentials is not an error and not a
 * backlog: its rows are marked `skipped` the first time they come due, so the queue
 * stays empty and `/health` keeps telling the truth. Fill the ids and tokens into
 * `~/.secrets/bona-marketing.env` and the same rows start flowing on the next event —
 * no code change, no restart beyond the service picking up the env file.
 *
 * Consent: ad-platform destinations are for advertising, so a row is sent only when the
 * visitor's session recorded `consent_ads`. No session, or no ads consent, and the row
 * is `skipped` with the reason on it. `BONA_FANOUT_REQUIRE_CONSENT=0` lifts that for a
 * deployment whose legal basis is different; the default is to require it (PDPL).
 */
import crypto from 'node:crypto';
import { newId } from './db.mjs';
import { buildTiktok, tiktokResponse } from './tiktok.mjs';

/** Where a queued event goes, per destination. An event with no mapping is skipped. */
export const META_EVENT = {
  lead_created: 'Lead',
  form_submit: 'Lead',
  whatsapp_click: 'Contact',
  call_click: 'Contact',
  concierge_chat_start: 'Contact',
  concierge_call_start: 'Contact',
  listing_view: 'ViewContent',
};

export const GA4_EVENT = {
  lead_created: 'generate_lead',
  form_submit: 'generate_lead',
  whatsapp_click: 'whatsapp_click',
  call_click: 'call_click',
  concierge_chat_start: 'concierge_open',
  concierge_call_start: 'concierge_open',
  listing_view: 'view_item',
};

export const SNAP_EVENT = {
  lead_created: 'SIGN_UP',
  form_submit: 'SIGN_UP',
  whatsapp_click: 'CUSTOM_EVENT_1',
  listing_view: 'VIEW_CONTENT',
};

/**
 * A pipeline move is one event name — `lead_stage` — carrying the stage in its props,
 * so the mapping is by stage rather than by event name.
 *
 * The point of sending these at all is that the ad platforms optimise on what they are
 * told is *good*. A campaign judged on `Lead` buys the cheapest leads there are; the
 * same campaign judged on `Purchase` buys the ones that close. So the stages that mean
 * something commercially travel, and the intermediate ones the owner uses for his own
 * bookkeeping (`new`, `contacted`) stay here — a platform that hears about every
 * clerical move learns nothing from any of them.
 *
 * Google's lead-lifecycle vocabulary (`qualify_lead` -> `working_lead` ->
 * `close_convert_lead` / `close_unconvert_lead`) is a chain, so GA4 hears the whole
 * pipeline; Meta and Snap have names only for the two moments they can bid on.
 */
export const STAGE_META = { viewing: 'Schedule', won: 'Purchase' };
export const STAGE_GA4 = {
  qualified: 'qualify_lead',
  viewing: 'working_lead', offer: 'working_lead', negotiation: 'working_lead',
  won: 'close_convert_lead', lost: 'close_unconvert_lead',
};
export const STAGE_SNAP = { won: 'PURCHASE' };

/** A mapping lookup that cannot answer with a prototype member. */
const mapped = (table, key) => (typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : null);

/** Which destinations have a name for this stage. `[]` means the move stays private. */
export function stageDests(stage) {
  const out = [];
  if (mapped(STAGE_META, stage)) out.push('meta');
  if (mapped(STAGE_GA4, stage)) out.push('ga4');
  if (mapped(STAGE_SNAP, stage)) out.push('snap');
  return out;
}

/**
 * How long a move made on the dashboard stands in the queue before it is due: the time in which Undo can take it back whole
 * (lib/dashboard/stage-undo.mjs). The due time is in the row, so a restart loses nothing; the event keeps the time of the move.
 */
export const STAGE_HOLD_MS = 60_000;

/** Give up after this many tries; the row then reads `failed` on the Integrations board. */
export const MAX_ATTEMPTS = 6;
/** 1 min, 2, 4, 8, 16, 32 — capped, so a long outage does not push a row a day out. */
export const backoffMs = (attempts) => Math.min(2 ** Math.max(0, attempts) * 60_000, 6 * 3_600_000);

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
/** Country matching is hashed; contact names and phones are never matched. */
const hashText = (v) => {
  const s = String(v ?? '').trim().toLowerCase();
  return s ? sha256(s) : null;
};
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ''));

/**
 * The platform's name for this event: by stage for `lead_stage`, by event name
 * otherwise. Both lookups go through `mapped`, so a row carrying `constructor` where a
 * name belongs is an event nobody has a name for rather than a function.
 */
const nameFor = (byEvent, byStage, event) =>
  (event.name === 'lead_stage' ? mapped(byStage, event.props?.stage) : mapped(byEvent, event.name));

/** The deal value a `won` move carries, in SAR. Anything else has none. */
function stageValue(event) {
  if (event.name !== 'lead_stage') return null;
  const v = Number(event.props?.value_sar);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * A retryable failure is one that could plausibly work later: a network error, a
 * throttle, or anything 5xx. A 4xx is the platform telling us the payload or the token
 * is wrong, and re-sending it a hundred times will not change that.
 */
export const isRetryable = (status) => status === 0 || status === 429 || status >= 500;

/**
 * A key the platform does not take (expired, withdrawn, a permission gone) says nothing about the result it came with:
 * the result waits for the new key instead of being thrown away (audit bona.u14.ops.1). It is tried again every hour,
 * without using up its attempts, until it is too old to send:
 *  - 7 days for what only this server reports (a new lead, a stage move). Meta refuses a request with an older
 *    event_time, and Snap takes nothing older either;
 *  - 48 hours for what the browser's pixel reported too (a form, a WhatsApp click): Meta counts the two as one only
 *    when they arrive within 48 hours of each other, so a later one would be counted twice.
 */
export const KEY_RETRY_MS = 3_600_000;
const KEY_WAIT_MS = 7 * 24 * 3_600_000;
const KEY_WAIT_TWIN_MS = 48 * 3_600_000;
const SERVER_ONLY = new Set(['lead_created', 'lead_stage']);
const tooLateAt = (event) => event.ts + (SERVER_ONLY.has(event.name) ? KEY_WAIT_MS : KEY_WAIT_TWIN_MS);
const KEY_REFUSED = 'key_refused';

/** Meta's error code: 190 and 102 are the token, 10 and 200-299 a permission it lacks. */
const META_KEY_CODE = (code) => code === 190 || code === 102 || code === 10 || (code >= 200 && code <= 299);
/** TikTok's: 40001 no permission, 40102 expired, 40104 empty, 40105 wrong or withdrawn. 40002 is a bad parameter, not the key. */
const TIKTOK_KEY_CODES = new Set([40001, 40102, 40104, 40105]);

/**
 * Whether this answer refuses the key: null, or what the row keeps about it. Codes only, never the platform's words:
 * Meta can repeat the token in them. A code the platform gave decides; without one the HTTP status does.
 */
function keyRefused(dest, res) {
  if (res.ok || !['meta', 'snap', 'tiktok'].includes(dest)) return null;
  let code = null;
  if (dest !== 'snap') {
    try { const body = JSON.parse(res.text); code = dest === 'meta' ? body?.error?.code : body?.code; } catch { /* no code to read */ }
  }
  if (!Number.isInteger(code)) return res.status === 401 || res.status === 403 ? `${KEY_REFUSED} HTTP ${res.status}` : null;
  return (dest === 'meta' ? META_KEY_CODE(code) : TIKTOK_KEY_CODES.has(code)) ? `${KEY_REFUSED} HTTP ${res.status} code ${code}` : null;
}

/* ------------------------------------------------------------------ payloads */

/**
 * The client context a Conversions API needs to match the event to a person: the
 * platform's own cookie ids where the browser handed them over. Contact names and
 * phone numbers, including hashes of them, stay in the private lead store.
 */
function userData(session, lead, dest) {
  const ip = session?.ip ?? null;
  const ua = session?.ua ?? null;
  if (dest === 'meta') {
    return compact({
      client_ip_address: ip, client_user_agent: ua,
      fbp: session?.fbp ?? null, fbc: session?.fbc ?? null,
      country: hashText(session?.country),
    });
  }
  if (dest === 'snap') {
    return compact({
      client_ip_address: ip, client_user_agent: ua,
      uuid_c1: session?.scid ?? null,
    });
  }
  return compact({ client_ip_address: ip, client_user_agent: ua });
}

/** `https://<site>/<path>` for the page the event happened on, when it happened on one. */
function sourceUrl(event, siteUrl) {
  const path = typeof event.path === 'string' && event.path.startsWith('/') ? event.path : null;
  if (!siteUrl) return null;
  return path ? `${String(siteUrl).replace(/\/+$/, '')}${path}` : `${String(siteUrl).replace(/\/+$/, '')}/`;
}

export function buildMeta(event, { session, lead, cfg }) {
  const name = nameFor(META_EVENT, STAGE_META, event);
  if (!name) return null;
  const value = stageValue(event);
  return {
    url: `https://graph.facebook.com/v21.0/${encodeURIComponent(cfg.metaPixelId)}/events`,
    body: compact({
      data: [compact({
        event_name: name,
        event_time: Math.floor(event.ts / 1000),
        event_id: event.event_id,
        action_source: 'website',
        event_source_url: sourceUrl(event, cfg.siteUrl),
        user_data: userData(session, lead, 'meta'),
        custom_data: compact({
          content_ids: event.listing_id ? [event.listing_id] : undefined,
          content_type: event.listing_id ? 'product' : undefined,
          content_category: event.props?.form ?? event.props?.stage ?? undefined,
          // A Purchase with no value is an optimisation target Meta cannot rank, so the
          // deal size travels with the won stage. Everything else has none, and sending
          // a zero would be worse than sending nothing.
          value: value ?? undefined,
          currency: value ? 'SAR' : undefined,
        }),
      })],
      test_event_code: cfg.metaTestEventCode || undefined,
      access_token: cfg.metaCapiToken,
    }),
  };
}

export function buildGa4(event, { session, lead, cfg }) {
  const name = nameFor(GA4_EVENT, STAGE_GA4, event);
  if (!name) return null;
  const value = stageValue(event);
  // GA4 needs a client id. The browser's `_ga` value is the one that stitches this
  // event onto the same user the gtag pixel reported; the anon id is the fallback so a
  // consented visitor with no GA cookie yet is still counted once, consistently.
  const clientId = session?.ga_client_id || (event.anon_id ? `${parseInt(event.anon_id.slice(0, 8), 16)}.${Math.floor(event.ts / 1000)}` : null);
  if (!clientId) return null;
  return {
    url: `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(cfg.ga4MeasurementId)}&api_secret=${encodeURIComponent(cfg.ga4ApiSecret)}`,
    body: {
      client_id: String(clientId),
      non_personalized_ads: !(session?.consent_ads === 1),
      events: [{
        name,
        params: compact({
          engagement_time_msec: 1,
          // GA4 does not de-duplicate a Measurement Protocol hit against a gtag hit the way
          // Meta does — but it cannot even be done downstream (in BigQuery, or by a report
          // filter) unless the id travels. The browser sends the same value as an event
          // parameter, so the pair is at least recognisable as one event.
          event_id: event.event_id,
          session_id: session?.ga_session_id ?? undefined,
          listing_id: event.listing_id ?? undefined,
          ref: session?.ref ?? undefined,
          source: lead?.source ?? undefined,
          medium: lead?.medium ?? undefined,
          campaign: lead?.campaign ?? undefined,
          lead_stage: event.props?.stage ?? undefined,
          value: value ?? undefined,
          currency: value ? 'SAR' : undefined,
        }),
      }],
    },
  };
}

export function buildSnap(event, { session, lead, cfg }) {
  const name = nameFor(SNAP_EVENT, STAGE_SNAP, event);
  if (!name) return null;
  const value = stageValue(event);
  return {
    url: `https://tr.snapchat.com/v3/${encodeURIComponent(cfg.snapPixelId)}/events`,
    headers: { Authorization: `Bearer ${cfg.snapCapiToken}` },
    body: {
      data: [compact({
        event_name: name,
        event_time: event.ts,
        event_id: event.event_id,
        action_source: 'WEB',
        event_source_url: sourceUrl(event, cfg.siteUrl),
        user_data: userData(session, lead, 'snap'),
        custom_data: value ? { price: value, currency: 'SAR' } : undefined,
      })],
    },
  };
}

const BUILDERS = { meta: buildMeta, ga4: buildGa4, snap: buildSnap, tiktok: buildTiktok };

/** Which destinations have everything they need. Missing credentials are normal. */
export function configuredDests(cfg) {
  return {
    meta: Boolean(cfg.metaPixelId && cfg.metaCapiToken),
    ga4: Boolean(cfg.ga4MeasurementId && cfg.ga4ApiSecret),
    snap: Boolean(cfg.snapPixelId && cfg.snapCapiToken),
    tiktok: Boolean(cfg.tiktokPixelId?.trim() && cfg.tiktokEventsToken?.trim()),
  };
}

/* ------------------------------------------------------------------ stage moves */

/**
 * Record a pipeline move and queue it for whichever platforms have a name for it.
 *
 * The dashboard is the only caller: the owner drags a lead to `won`, and this is what
 * turns that click into a `Purchase` at Meta and a `close_convert_lead` at Google. The
 * event row is written whatever the stage is — it is the lead's own history and the
 * dashboard reads it back — but only the mapped stages are queued, so `contacted` costs
 * one insert and no outbound request.
 *
 * The event carries the lead's session context (ip, ua, the touch bundles) so the
 * Conversions APIs can still match the person months after the click that found them.
 *
 * @param {ReturnType<import('./db.mjs').openDb>} db
 * @param {object} lead                              a `leads` row
 * @param {{ stage: string, valueSar?: number|null, now?: number, holdMs?: number }} o  `holdMs`: queued now, due that much later
 * @returns {{ event: object, dests: string[], queued: number }}
 */
export function enqueueStage(db, lead, { stage, valueSar = null, now = Date.now(), holdMs = 0 } = {}) {
  // A stage saved again (a double tap, a form resent, a value correction) is not a new conversion:
  // the platforms could not dedupe it (new event_id) and would count the sale twice. The caller has
  // already written the history row, so the last two rows both naming this stage mean "no move".
  const hist = lead?.lead_id ? db.stageHistory(lead.lead_id) : [];
  if (hist.length >= 2 && hist[hist.length - 1].stage === stage && hist[hist.length - 2].stage === stage) {
    return { event: { event_id: null, name: 'lead_stage', lead_id: lead.lead_id }, dests: [], queued: 0, repeated: true };
  }
  const session = lead?.session_id ? db.getSession(lead.session_id) : null;
  const value = Number(valueSar);
  const event = {
    event_id: newId('ev'),
    ts: now,
    name: 'lead_stage',
    anon_id: lead?.anon_id ?? session?.anon_id ?? null,
    session_id: lead?.session_id ?? null,
    lead_id: lead?.lead_id ?? null,
    listing_id: lead?.listing_id ?? null,
    path: null,
    props: compact({ stage, _consent_analytics: session?.consent_analytics === 1, _consent_ads: session?.consent_ads === 1, value_sar: Number.isFinite(value) && value > 0 ? value : null }),
    src_first: lead?.first_touch ?? session?.first_touch ?? null,
    src_last: lead?.last_touch ?? session?.last_touch ?? null,
    ip: session?.ip ?? null,
    ua: session?.ua ?? null,
    country: session?.country ?? null,
  };
  db.insertEvent(event);
  const dests = stageDests(stage);
  const queued = dests.length ? db.enqueueFanout(event.event_id, dests, { now, holdMs }) : 0;
  return { event, dests, queued };
}

/* ------------------------------------------------------------------ worker */

/**
 * @param {object} o
 * @param {ReturnType<import('./db.mjs').openDb>} o.db
 * @param {object} o.cfg                 loadConfig() — ids and tokens, all optional
 * @param {(obj: object) => void} [o.log]
 * @param {typeof globalThis.fetch} [o.fetch]
 * @param {() => number} [o.now]
 * @param {() => boolean} [o.enabled]   the owner's switch, read once per due row
 * @param {(dest: string) => void} [o.alert]  a platform refused its key: once a pass and platform (the notes ledger makes it one a day)
 */
export function createFanout({ db, cfg, log = () => {}, fetch: doFetch = globalThis.fetch, now = () => Date.now(), timeoutMs = 10_000, enabled = () => true, alert = null } = {}) {
  const requireConsent = cfg.fanoutRequireConsent !== false;
  let timer = null;
  let running = false;
  /** The owner's "Lead data to ad platforms" switch (Team page, 2026-12-11): only a real true sends. */
  const switchedOn = () => { try { return enabled() === true; } catch { return false; } };

  const dests = () => configuredDests(cfg);

  /** Is this destination allowed to hear about this event at all? */
  function verdict(dest, event, session) {
    if (!dests()[dest]) return { skip: 'no_credentials' };
    if (!BUILDERS[dest]) return { skip: 'unknown_dest' };
    if (dest === 'ga4') {
      if (event.props?._consent_analytics !== true) return {skip:'no_event_analytics_consent'};
      if (session?.consent_analytics !== 1) return {skip:'no_analytics_consent'};
      return {skip:null};
    }
    if (requireConsent && event.props?._consent_ads === false) return {skip:'no_event_ads_consent'};
    if (dest === 'tiktok' && event.props?._consent_ads !== true) return { skip: 'no_event_ads_consent' };
    if ((requireConsent || dest === 'tiktok') && session?.consent_ads !== 1) return { skip: 'no_ads_consent' };
    return { skip: null };
  }

  async function post({ url, body, headers }) {
    try {
      const res = await doFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text().catch(() => '');
      return { status: res.status, ok: res.ok, text: text.slice(0, 2000) };
    } catch (err) {
      return { status: 0, ok: false, text: String(err?.message ?? err).slice(0, 500) };
    }
  }

  /**
   * Send every row that is due. Safe to call at any time; a second call while the first
   * is still in flight returns immediately rather than sending anything twice.
   * @returns {Promise<{ sent: number, skipped: number, retried: number, failed: number }>}
   */
  async function drainOnce({ limit = 100 } = {}) {
    if (running) return { sent: 0, skipped: 0, retried: 0, failed: 0, busy: true };
    running = true;
    const tally = { sent: 0, skipped: 0, retried: 0, failed: 0 };
    try {
      const t = now();
      /** The platforms that refused their key in this pass, and with what: one refusal is enough, the rest wait uncalled. */
      const refused = new Map();
      /**
       * The row waits for the key, its attempts untouched, or is closed when the next try would come too late. The one
       * that was asked comes due after the ones that were not: were it refused for itself, it holds nobody back twice.
       */
      const waitForKey = (row, event, lastError, { asked = false } = {}) => {
        const nextAt = t + KEY_RETRY_MS - (asked ? 0 : 1);
        const wait = nextAt < tooLateAt(event);
        db.markFanout(row.event_id, row.dest, { status: wait ? 'pending' : 'failed', nextAt: wait ? nextAt : undefined, lastError });
        if (wait) tally.retried += 1; else tally.failed += 1;
        log({ level: wait ? 'warn' : 'error', evt: 'fanout.key_refused', dest: row.dest, eventId: row.event_id, wait });
      };
      for (const row of db.dueFanout(t, { limit })) {
        // Off: the row is closed, not kept: what happened while the owner had it off is never sent later.
        if (!switchedOn()) {
          db.markFanout(row.event_id, row.dest, { status: 'skipped', lastError: 'switched_off' });
          tally.skipped += 1;
          continue;
        }
        const event = db.getEvent(row.event_id);
        if (!event) {
          db.markFanout(row.event_id, row.dest, { status: 'skipped', lastError: 'event_missing' });
          tally.skipped += 1;
          continue;
        }
        const session = event.session_id ? db.getSession(event.session_id) : null;
        const lead = event.lead_id ? db.getLead(event.lead_id) : null;

        const { skip } = verdict(row.dest, event, session);
        if (skip) {
          db.markFanout(row.event_id, row.dest, { status: 'skipped', lastError: skip });
          tally.skipped += 1;
          continue;
        }
        const req = BUILDERS[row.dest](event, { session, lead, cfg });
        if (!req) {
          db.markFanout(row.event_id, row.dest, { status: 'skipped', lastError: 'no_mapping' });
          tally.skipped += 1;
          continue;
        }

        // It waited for a new key past its time (the server was down, or the platform once the key was new): closed, never
        // sent late.
        const waited = String(row.last_error ?? '').startsWith(KEY_REFUSED);
        if (waited && t >= tooLateAt(event)) {
          db.markFanout(row.event_id, row.dest, { status: 'failed' });
          tally.failed += 1;
          log({ level: 'error', evt: 'fanout.key_refused', dest: row.dest, eventId: row.event_id, wait: false });
          continue;
        }
        if (refused.has(row.dest)) {
          waitForKey(row, event, refused.get(row.dest));
          continue;
        }

        let res = await post(req);
        if (row.dest === 'tiktok') res = tiktokResponse(res);
        const noKey = keyRefused(row.dest, res);
        if (noKey) {
          refused.set(row.dest, noKey);
          waitForKey(row, event, noKey, { asked: true });
          try { alert?.(row.dest); } catch (err) { log({ level: 'error', evt: 'fanout.alert_failed', dest: row.dest, name: err?.name ?? 'Error' }); }
          continue;
        }
        const attempts = (row.attempts ?? 0) + 1;
        if (res.ok) {
          db.markFanout(row.event_id, row.dest, { status: 'sent', attempts, lastError: null, response: res.text });
          tally.sent += 1;
          continue;
        }
        const retry = (res.retryable ?? isRetryable(res.status)) && attempts < MAX_ATTEMPTS;
        db.markFanout(row.event_id, row.dest, {
          status: retry ? 'pending' : 'failed',
          attempts,
          nextAt: retry ? t + backoffMs(attempts) : undefined,
          // The mark of the key wait stays, and its limit with it.
          lastError: `${waited ? `${KEY_REFUSED}, then ` : ''}HTTP ${res.status} ${res.text}`.slice(0, 500),
        });
        if (retry) tally.retried += 1; else tally.failed += 1;
        log({ level: retry ? 'warn' : 'error', evt: 'fanout.failed', dest: row.dest, eventId: row.event_id, status: res.status, attempts, retry });
      }
    } finally {
      running = false;
    }
    if (tally.sent || tally.failed || tally.retried) log({ evt: 'fanout.drain', ...tally });
    return tally;
  }

  function start({ intervalMs = cfg.fanoutMs ?? 20_000 } = {}) {
    if (timer || !(intervalMs > 0)) return false;
    timer = setInterval(() => { drainOnce().catch((err) => log({ level: 'error', evt: 'fanout.drain_failed', error: String(err?.message ?? err) })); }, intervalMs);
    // The queue must never be the reason the process stays alive.
    if (typeof timer.unref === 'function') timer.unref();
    return true;
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return {
    drainOnce, start, stop, dests,
    /** The same `enqueueStage` bound to this worker's store and clock. */
    enqueueStage: (lead, opts) => enqueueStage(db, lead, { now: now(), ...opts }),
    counts: () => db.fanoutCounts(),
    get started() { return Boolean(timer); },
  };
}
