/**
 * First-party events (`POST /v1/events`).
 *
 * The site posts one small JSON object per thing a visitor does — page view,
 * gallery open, WhatsApp click… — as `text/plain` so there is no preflight and
 * `keepalive` survives the tab closing. This module is the contract: the allowlist
 * of names, the shape of every id, the caps, and the two writes each event makes
 * (a session upsert and an event row).
 *
 * The site's `attribution.js` mirrors `EVENT_NAMES` and the id shapes; keep them in step.
 */
import { FANOUT_DESTS } from './db.mjs';

/** What a browser may send. */
export const EVENT_NAMES = [
  'page_view', 'listing_view', 'gallery_open', 'tour_open', 'video_play', 'brochure_download',
  'whatsapp_click', 'call_click', 'form_submit', 'consent_update', 'concierge_open', 'map_click', 'enquiry_open',
];

/** What only this server writes. A browser sending one of these is refused (concierge_webcall_start: review 148 #10). */
export const SERVER_EVENT_NAMES = ['concierge_chat_start', 'concierge_call_start', 'concierge_webcall_start', 'lead_created', 'lead_stage'];

/** Where a WhatsApp click is re-sent from the server (see lib/fanout.mjs for the mapping). */
export const CLICK_FANOUT = ['meta', 'ga4', 'snap', 'tiktok'];

export const ID_RE = {
  anon_id: /^[0-9a-f]{32}$/,
  session_id: /^[a-z0-9-]{6,24}$/,
  ref: /^[A-HJ-NP-Z2-9]{5,6}$/,
  event_id: /^[a-z0-9-]{8,40}$/,
  listing_id: /^BONA-W?\d{3}$/,
};

export const MAX_STRING = 300;
export const MAX_PROPS_BYTES = 2 * 1024;
export const MAX_BODY_BYTES = 8 * 1024;
/** A client clock more than a week out is not believed. */
export const TS_WINDOW_MS = 7 * 86_400_000;

const TOUCH_STRINGS = ['landing', 'referrer', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id'];
const CLICK_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A string capped at `max`, or null for anything that is not a non-empty string. */
function str(v, max = MAX_STRING) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s ? s.slice(0, max) : null;
}

function id(kind, v, { upper = false } = {}) {
  let s = str(v, 64);
  if (!s) return null;
  if (upper) s = s.toUpperCase();
  return ID_RE[kind].test(s) ? s : null;
}

/**
 * The four ids the concierge routes and the enquiry form may carry alongside an
 * event. Malformed or missing values become null — never an error — because these
 * are hints for attribution, not the request itself.
 */
export function cleanAttrIds(obj) {
  const o = isObject(obj) ? obj : {};
  return {
    anon_id: id('anon_id', o.anon_id),
    session_id: id('session_id', o.session_id),
    ref: id('ref', o.ref, { upper: true }),
    listing_id: id('listing_id', o.listing_id, { upper: true }),
  };
}

function cleanClickIds(v) {
  if (!isObject(v)) return null;
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    const s = str(val);
    if (s && CLICK_KEY_RE.test(k)) out[k] = s;
  }
  return Object.keys(out).length ? out : null;
}

/** One touch bundle (`attr.first` / `attr.last`): known keys only, strings capped. */
export function cleanTouch(v) {
  if (!isObject(v)) return null;
  const out = { ts: Number.isFinite(v.ts) ? Math.round(v.ts) : null };
  for (const k of TOUCH_STRINGS) out[k] = str(v[k]);
  out.click_ids = cleanClickIds(v.click_ids);
  return out;
}

/** The `attr` bundle: the two touches plus the ad-platform ids. */
export function cleanAttr(v) {
  const a = isObject(v) ? v : {};
  const ga = isObject(a.ga) ? { client_id: str(a.ga.client_id, 64), session_id: str(a.ga.session_id, 64) } : null;
  return {
    first: cleanTouch(a.first),
    last: cleanTouch(a.last),
    fbp: str(a.fbp, 64),
    fbc: str(a.fbc, 500),
    ga,
    scid: str(a.scid, 200),
    ttp: str(a.ttp, 200),
  };
}

export function cleanConsent(v) {
  const c = isObject(v) ? v : {};
  return { analytics: Boolean(c.analytics), ads: Boolean(c.ads) };
}

/** Flat props: strings (capped), finite numbers, booleans, null. Anything else is dropped. */
function cleanProps(v) {
  if (!isObject(v)) return {};
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    if (!CLICK_KEY_RE.test(k) || ['href','url','text','name','phone','message','email'].includes(k.toLowerCase())) continue;
    if (typeof val === 'string') out[k] = val.slice(0, MAX_STRING);
    else if (typeof val === 'number' && Number.isFinite(val)) out[k] = val;
    else if (typeof val === 'boolean' || val === null) out[k] = val;
  }
  return out;
}

/**
 * Validate and normalise one browser event.
 * @returns {{ ok: true, event: object } | { ok: false, error: 'bad_event', reason: string }}
 */
export function validateEvent(body, { now = Date.now() } = {}) {
  const bad = (reason) => ({ ok: false, error: 'bad_event', reason });
  if (!isObject(body)) return bad('not_an_object');
  if (body.v !== undefined && body.v !== null && body.v !== 1) return bad('version');

  const name = typeof body.event === 'string' ? body.event : '';
  if (SERVER_EVENT_NAMES.includes(name)) return bad('server_only');
  if (!EVENT_NAMES.includes(name)) return bad('event');

  const event_id = id('event_id', body.event_id);
  if (!event_id) return bad('event_id');
  const anon_id = id('anon_id', body.anon_id);
  if (!anon_id) return bad('anon_id');
  const session_id = id('session_id', body.session_id);
  if (!session_id) return bad('session_id');

  let ref = null;
  if (body.ref !== undefined && body.ref !== null) {
    ref = id('ref', body.ref, { upper: true });
    if (!ref) return bad('ref');
  }
  let listing_id = null;
  if (body.listing_id !== undefined && body.listing_id !== null) {
    listing_id = id('listing_id', body.listing_id, { upper: true });
    if (!listing_id) return bad('listing_id');
  }

  const props = cleanProps(body.props);
  if (JSON.stringify(props).length > MAX_PROPS_BYTES) return bad('props_too_large');

  const ts = Number.isFinite(body.ts) && Math.abs(body.ts - now) <= TS_WINDOW_MS ? Math.round(body.ts) : now;
  const locale = String(body.locale ?? '').toLowerCase().startsWith('ar') ? 'ar' : 'en';

  return {
    ok: true,
    event: {
      v: 1, event_id, ts, event: name, anon_id, session_id, ref,
      page: str(body.page), locale, listing_id, props,
      attr: cleanAttr(body.attr), consent: cleanConsent(body.consent),
    },
  };
}

/**
 * Write one validated event: the session upsert (first touch kept, last touch and
 * consent moved, ids refreshed) and the event row carrying the server's view of the
 * request. A WhatsApp click is queued for Meta's Conversions API; the browser pixel
 * sends the same `event_id`, so Meta de-duplicates the pair.
 * @param {ReturnType<import('./db.mjs').openDb>} db
 * @param {object} event  from `validateEvent().event`
 * @param {{ ip?: string|null, ua?: string|null, country?: string|null, received?: number }} server
 * @returns {{ inserted: boolean }}
 */
export function recordEvent(db, event, server = {}) {
  const ip = server.ip ?? null;
  const ua = server.ua ? String(server.ua).slice(0, MAX_STRING) : null;
  const country = server.country ?? null;
  const received = server.received ?? Date.now();
  const a = event.attr ?? cleanAttr(null);
  return db.transaction(() => {
    db.upsertSession({
      session_id: event.session_id, anon_id: event.anon_id, ref: event.ref,
      started: event.ts, last_seen: event.ts, pages: event.event === 'page_view' ? 1 : 0, locale: event.locale,
      first_touch: a.first, last_touch: a.last, fbp: a.fbp, fbc: a.fbc,
      ga_client_id: a.ga?.client_id ?? null, ga_session_id: a.ga?.session_id ?? null, scid: a.scid, ttp: a.ttp,
      ip, ua, country, consent_analytics: event.consent.analytics, consent_ads: event.consent.ads,
    });
    const inserted = db.insertEvent({
      event_id: event.event_id, ts: event.ts, name: event.event, anon_id: event.anon_id, session_id: event.session_id,
      lead_id: null, listing_id: event.listing_id, path: event.page, props: { ...event.props, _consent_ads: event.consent.ads === true, _consent_analytics: event.consent.analytics === true },
      src_first: a.first, src_last: a.last, ip, ua, country,
    });
    // A WhatsApp click is the strongest intent signal the site has, and it is exactly the
    // one an ad blocker eats — so every destination that has a name for it hears it from
    // the server as well, under the same event_id the browser pixel used. Credentials and
    // ads consent are still checked at send time; a destination that has neither simply
    // marks its row skipped.
    if (inserted && event.event === 'whatsapp_click') db.enqueueFanout(event.event_id, CLICK_FANOUT, { now: received });
    return { inserted };
  });
}

/* ------------------------------------------------------------------ */
/* Retention (audit bona.u09.ops.1, 22 Dec 2026)                       */
/* ------------------------------------------------------------------ */

const DAY_MS = 86_400_000;
/** Events and site sessions: 13 months (docs/checklists/pdpl.md, "Retention"). */
export const EVENTS_KEEP_MS = Math.round(13 * (365.25 / 12) * DAY_MS);
/** A fan-out row that is done (sent, skipped or failed): 30 days. A pending one stays until the worker settles it. */
export const FANOUT_KEEP_MS = 30 * DAY_MS;
/** The dashboard's audit log: 13 months, like the events. */
export const AUDIT_KEEP_MS = EVENTS_KEEP_MS;
/** Rows per DELETE: each statement holds the write lock for one batch only, and the API serves between two. */
export const PRUNE_BATCH = 500;
/** At most this many batches a table in one run (1,000,000 rows); what is left goes in the next day's run. */
export const PRUNE_MAX_BATCHES = 2000;

const LEAD_SESSIONS = 'SELECT session_id FROM leads WHERE session_id IS NOT NULL';
const PENDING_FANOUT = "SELECT event_id FROM fanout WHERE status = 'pending' AND event_id IS NOT NULL";
/**
 * The newest sent row of each destination, asked again by every statement: a row the fan-out worker sends between two
 * batches can be the new newest one (Codex r1 C2).
 */
const NEWEST_SENT = `SELECT k.id FROM (SELECT (SELECT n.rowid FROM fanout n WHERE n.dest = d.column1 AND n.status = 'sent'
  ORDER BY n.ts DESC, n.rowid DESC LIMIT 1) AS id FROM (VALUES ${FANOUT_DESTS.map((x) => `('${x}')`).join(', ')}) d) k WHERE k.id IS NOT NULL`;
/**
 * What each table loses, as a WHERE on its row `t`, with the values it binds (the cut = the oldest time kept). Kept for
 * good: a session a lead names (`leads.session_id`: the lead page and the attribution backfill read it), every event
 * of such a session and every event a lead was linked to (the same two readers), an event a pending fan-out row still
 * has to send (the worker reads the event and its session), a session that still has an event, every pending fan-out
 * row, the newest sent row of each destination (the Integrations page's "last accepted"), and every `inbox_out` audit
 * row (*Not a client*: the poller and the dashboard read its time, with no age limit).
 *
 * A session goes only when no event names it any more (Codex r1 C1): not one that stays, not one a capped events step
 * left for the next run, not one whose pending row was sent meanwhile. Off, nothing was deleted, so its count (`dryWhere`)
 * asks instead for no event that a whole events step keeps; and a run whose events step is capped deletes no session.
 */
const PRUNE_STEPS = [
  {
    key: 'fanout', table: 'fanout',
    where: `t.status IN ('sent', 'skipped', 'failed') AND t.ts < ? AND t.rowid NOT IN (${NEWEST_SENT})`,
    args: (now) => [now - FANOUT_KEEP_MS],
  },
  {
    key: 'events', table: 'events',
    where: `t.ts < ? AND t.lead_id IS NULL AND (t.session_id IS NULL OR t.session_id NOT IN (${LEAD_SESSIONS}))
      AND t.event_id NOT IN (${PENDING_FANOUT})`,
    args: (now) => [now - EVENTS_KEEP_MS],
  },
  {
    key: 'sessions', table: 'sessions',
    where: `t.last_seen < ? AND t.session_id NOT IN (${LEAD_SESSIONS})
      AND NOT EXISTS (SELECT 1 FROM events e WHERE e.session_id = t.session_id)`,
    args: (now) => [now - EVENTS_KEEP_MS],
    dryWhere: `t.last_seen < ? AND t.session_id NOT IN (${LEAD_SESSIONS})
      AND NOT EXISTS (SELECT 1 FROM events e WHERE e.session_id = t.session_id
        AND (e.ts IS NULL OR e.ts >= ? OR e.lead_id IS NOT NULL OR e.event_id IS NULL OR e.event_id IN (${PENDING_FANOUT})))`,
    dryArgs: (now) => [now - EVENTS_KEEP_MS, now - EVENTS_KEEP_MS],
  },
  {
    key: 'audit', table: 'audit_log',
    where: "t.ts < ? AND t.action <> 'inbox_out'",
    args: (now) => [now - AUDIT_KEEP_MS],
  },
];

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

/**
 * The daily prune of the first-party records (audit bona.u09.ops.1): events and site sessions older than 13 months,
 * fan-out rows done and queued more than 30 days ago, audit rows older than 13 months, minus what PRUNE_STEPS keeps. It
 * deletes only with `on` (BONA_EVENTS_PRUNE=1, off by default: the owner's yes, it deletes live rows); off, it deletes
 * nothing and only counts the rows a run that is on would delete, the cap included. On, it deletes in batches of
 * `batch` rows, one statement each, and gives the event loop a turn between two, at most `maxBatches` batches a table;
 * `capped` says rows are left for the next day's run. Counts only, never a row's content.
 * @param {ReturnType<import('./db.mjs').openDb>} db
 * @returns {Promise<{ on: boolean, fanout: number, events: number, sessions: number, audit: number, capped: boolean }>}
 */
export async function pruneOld(db, { now = Date.now(), on = false, batch = PRUNE_BATCH, maxBatches = PRUNE_MAX_BATCHES, pause = nextTurn } = {}) {
  const raw = db.db;
  const cap = batch * maxBatches;
  const out = { on: on === true, fanout: 0, events: 0, sessions: 0, audit: 0, capped: false };
  let eventsLeft = false;
  for (const s of PRUNE_STEPS) {
    // The sessions of events a capped step left wait for the run that deletes those events.
    if (s.key === 'sessions' && eventsLeft) continue;
    let left = false;
    if (!out.on) {
      const where = s.dryWhere ?? s.where;
      const args = (s.dryArgs ?? s.args)(now);
      const n = Number(raw.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${s.table} t WHERE ${where} LIMIT ?)`).get(...args, cap + 1).n);
      out[s.key] = Math.min(n, cap);
      left = n > cap;
    } else {
      const args = s.args(now);
      const del = raw.prepare(`DELETE FROM ${s.table} WHERE rowid IN (SELECT t.rowid FROM ${s.table} t WHERE ${s.where} LIMIT ?)`);
      for (let i = 0; ; i += 1) {
        if (i >= maxBatches) {
          left = Boolean(raw.prepare(`SELECT 1 AS x FROM ${s.table} t WHERE ${s.where} LIMIT 1`).get(...args));
          break;
        }
        const gone = Number(del.run(...args, batch).changes);
        out[s.key] += gone;
        if (gone < batch) break;
        await pause();
      }
    }
    if (left) out.capped = true;
    if (s.key === 'events') eventsLeft = left;
  }
  return out;
}
