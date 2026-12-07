/**
 * Published listings: the price of every listing AS THE LIVE SITE SHOWS IT (DESIGN §1.1: answer from the website only,
 * published prices, never an unpublished one), and a listing on sale only when the site and the committed file both
 * say so.
 *
 * Why this exists. src/data/listings.json in git is not what the site shows. The deploy (.github/workflows/deploy.yml,
 * on every push to main and daily at 06:00 Riyadh) runs scripts/sync-listings.mjs in the build runner: status, price
 * and tour come from TK's public list, plots that cross the land cap are dropped, and the site is built from that copy.
 * Nothing is committed back. A sync that cannot read TK's whole list fails the deploy, so the site, and this catalogue,
 * stay as they were. bona-api reads the committed file (the VPS checkout, pulled every 5 min), so on
 * 5 Dec 2026 it quoted BONA-005 at SAR 6,700,000 while the site said 7,150,000. The site publishes the listings it was
 * built from at /social-catalogue.json (src/pages/social-catalogue.json.ts: every listing, through publicListing()),
 * so bona-api reads that, the same refreshed data the pages were built from.
 *
 * Rules:
 *   - price and category come from the catalogue; every other field from the committed file (the catalogue carries no
 *     descriptions, brochure or map). The category comes with the price because the site's validator checks the two
 *     together (a period on a rent only), and it is the section the site lists the listing in (Codex review of PR #108,
 *     fix round after 4b72bf5: a sale search served a rent at "SAR 23,000 / month"). A listing the catalogue does not
 *     list is not served: the site's sync took it off (the land cap), or it was committed after the last build and is
 *     not on the site yet. Nor is one whose committed type is not the catalogue's (a type change one side has not
 *     caught up with): the site's price never goes out under another type (Codex review of PR #108 at 278bf0b, item 1:
 *     a fresh catalogue's land at SAR 49,000,000 was served as a villa at that price);
 *   - the status is 'available' only when the committed file AND the catalogue both say so (servedStatus): the committed
 *     status can only take a listing off sale, never put one back, as in tools.mjs search_units (PR #86, round 6). A
 *     listing committed as sold or reserved while the site has not rebuilt yet (a delayed or failed Pages deploy) keeps
 *     its committed status (fix round after a43b7c5, Codex finding 1 and Claude must-fix 1: the catalogue's "available"
 *     won, and search_units quoted it and viewing_slots offered viewings); one committed as available that the site
 *     has off sale takes the site's. Off sale on both sides, the committed status is kept (committed reserved, site
 *     sold: reserved; neither is quoted or booked).
 *     So a listing committed as sold that TK puts back on sale stays off sale here until listings.json says available;
 *   - the last good catalogue is kept on disk (`cacheFile`, BONA_DATA/published-listings.json: id, status, category,
 *     type and price only) and a restart starts from it, so a plot the site took off stays off while the site cannot
 *     be reached (Codex review of PR #108). A cache that does not parse is ignored, and one that cannot be written is
 *     logged;
 *   - no catalogue yet and no cache (the first start, the site unreachable since): the committed file without its
 *     land plots (lib/inventory.mjs served(); Codex review of PR #108, round 2), since a plot is the one kind the
 *     deploy's sync takes off the site; the switch off: the committed file, as before;
 *   - a catalogue is used whole or not at all (parseCatalogue): one that does not parse, lists fewer listings than the
 *     site builds or more (validate.mjs: 24 to 80; fix round after 3c72509) or carries one value it cannot vouch for
 *     (a listing without a `price` field, an id, a type or a price the site's validator refuses, a plot at or above
 *     the land cap among them) is a failed refresh, and the last good one stays; a committed plot is served only at a
 *     price under the cap (applyPublished);
 *   - a last good catalogue no GET has confirmed for MAX_AGE_MS is stale (stale()): bona-api then serves it without its
 *     land plots, as with no catalogue, until the site answers again (Codex review of PR #108, round 3: a deploy that
 *     took a plot off while the GETs failed left bona-api quoting it, exact pin and all, for as long as they failed); a
 *     plot here is a listing the catalogue or the committed file calls land, and since both must give it the same type
 *     (above), that is the committed type (fix round after 44a1881: one the catalogue lists as land at SAR 49,000,000
 *     and the file as a villa was still served stale; fix round after 278bf0b: and fresh, now held back either way).
 *     Every GET that answers with a good catalogue rewrites the cache, the same content or not, so its savedAt is the last
 *     confirmation, and a cache read back after a restart counts from it (Codex review of PR #108, round 5: it counted
 *     from when the content was first seen); a cache without a usable savedAt is stale until the first GET answers;
 *   - refreshed every REFRESH_MS (start(): the real server's own loop, like lib/wa-link.mjs) and on use when due,
 *     RETRY_MS after a failure; callers never wait on the network. Logs carry counts and reasons, never content.
 * Zero dependencies: global fetch, AbortController, TextDecoder.
 */
import fs from 'node:fs';

export const CATALOGUE_PATH = '/social-catalogue.json';
/** The inventory's own reload interval (lib/inventory.mjs RELOAD_MS). */
export const REFRESH_MS = 10 * 60_000;
export const RETRY_MS = 60_000;
export const FETCH_TIMEOUT_MS = 8_000;
/** How long the last good catalogue may go unconfirmed before its plots are held back: three refreshes, ~25 retries. */
export const MAX_AGE_MS = 30 * 60_000;
/** The live catalogue is ~200 KB for 55 listings. */
export const MAX_CATALOGUE_BYTES = 8 * 1024 * 1024;
/**
 * validate.mjs's listing count ("expected 24–80 listings"): the site builds from 24 to 80 listings, and its catalogue
 * lists every one (src/pages/social-catalogue.json.ts), so a catalogue of fewer or more is not one the site built. Fix
 * round after 3c72509 (Codex finding 2, Claude must-fix 2): 1 to 5,000 passed, so a catalogue of one listing was a good
 * refresh, bona-api served 1 of its 55 listings, and the cache kept that through a restart.
 */
export const MIN_LISTINGS = 24;
export const MAX_LISTINGS = 80;
const STATUSES = new Set(['available', 'reserved', 'sold']);
const PERIODS = new Set(['month', 'year']);
/*
 * The site's own rules, copied: the VPS runs bona-api from a sparse checkout (services + src/data, install-vps.sh) with
 * no scripts/, so it cannot import them. scripts/test/published-listings-parity.test.mjs holds each copy to its original
 * (validate.mjs CURRENCY, CATEGORY, TYPE and its listing count; rules.mjs LISTING_ID_RE, SAR_RATE, LAND_PRICE_CAP,
 * isLandKind, isLandPublic and subsidisedPriceProblems).
 */
/**
 * rules.mjs LISTING_ID_RE: the ids validate.mjs lets the site build (BONA-### curated, BONA-W### WhatsApp intake). Codex
 * review of PR #108, fix round after 4b72bf5 (finding 2): the looser shape the site-facts index trusts
 * (/^BONA-[A-Z0-9-]{1,20}$/) let "BONA-046-TYPO" through, and a refresh that listed the plot under it stopped bona-api
 * serving BONA-046, its confirmed quote gone, through a restart too.
 */
export const LISTING_ID_RE = /^(BONA-\d{3}|BONA-W\d{3,5})$/;
/** validate.mjs TYPE: the types a listing on the site may carry ("unlisted" passed before, fix round after 4b72bf5). */
export const TYPES = Object.freeze(['villa', 'apartment', 'penthouse', 'mansion', 'land', 'building', 'duplex']);
/** validate.mjs CURRENCY: the currencies a listing on the site may carry. */
export const CURRENCIES = Object.freeze(['SAR', 'AED', 'EUR', 'USD', 'OMR']);
/** validate.mjs CATEGORY. */
export const CATEGORIES = Object.freeze(['buy', 'rent', 'off-plan', 'international']);
/** rules.mjs SAR_RATE (the land cap compares in SAR). */
export const SAR_RATE = Object.freeze({ SAR: 1, AED: 1.02, USD: 3.75, EUR: 4.05, GBP: 4.75, OMR: 9.75 });
/** rules.mjs LAND_PRICE_CAP (owner rule 2026-09-06): a plot at or above it is off the site. */
export const LAND_PRICE_CAP = 50_000_000;
/** rules.mjs isLandKind: a plot by its kind or by its type. */
export const isLandKind = (l) => l?.kind === 'land' || ['land', 'plot'].includes(String(l?.type ?? '').toLowerCase());
/**
 * rules.mjs isLandPublic for a plot's price: a published price under the cap, in SAR (a monthly rent for 12 months). No
 * price, an on-request one, or a currency with no rate (rules.mjs sarAmount throws: the site does not build) is not.
 */
export function landPricePublic(p) {
  if (p?.onRequest) return false;
  const amount = p?.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return false;
  const rate = typeof p.currency === 'string' && Object.hasOwn(SAR_RATE, p.currency) ? SAR_RATE[p.currency] : null;
  if (!rate) return false;
  return (p.period === 'month' ? amount * 12 : amount) * rate < LAND_PRICE_CAP;
}
/** The cache's name in BONA_DATA (createApp). */
export const CACHE_FILE = 'published-listings.json';

class CatalogueError extends Error {
  constructor(reason, detail = reason) { super(`catalogue: ${detail}`); this.reason = reason; }
}

/** The catalogue on `siteUrl` (bona-api's cfg.siteUrl), or null for a URL it cannot trust. */
export function catalogueUrl(siteUrl) {
  if (typeof siteUrl !== 'string') return null;
  let base;
  try { base = new URL(siteUrl); } catch { return null; }
  if ((base.protocol !== 'https:' && base.protocol !== 'http:') || base.username || base.password) return null;
  return `${base.origin}${base.pathname.replace(/\/+$/, '')}${CATALOGUE_PATH}`;
}

const isAmount = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

/**
 * The price exactly as the site prints it (src/lib/i18n.ts formatPrice), or a CatalogueError. The bar is the site's own
 * validator (scripts/curate/validate.mjs, its price rules), never stricter: a catalogue the site builds is one bona-api
 * accepts (the dist test test/published-listings-catalogue.test.mjs holds that). The price is an object (validate.mjs
 * rejects null) with `onRequest` and `from` as Booleans, `period` null, "year" or "month", its amount a number or null,
 * and a number > 0 unless the price is on request (an on-request price may carry any number: the site prints none).
 * Codex review of PR #108, fix round after 500a6c0: a price with its amount left out (or null) and onRequest false
 * passed, so a confirmed SAR 7,150,000 quote became "Price on request", and the refresh counted as a good one; a price of
 * null did the same. Fix round after ac562cc: a price with `onRequest` left out passed as a quote, so an on-request
 * listing whose amount the site hides was quoted at that amount (and `from` and `period` could be left out too, which
 * validate.mjs refuses). The site builds none of these.
 * Fix round after 90355da (Codex finding 2, Claude non-blocking B): the rest of validate.mjs's price rules, which need
 * the listing's `category`: the currency one of CURRENCIES (any three capitals passed, "ZZZ" among them), a period on a
 * rent and on nothing else (a sale quoted "/ month" passed), and a Sakani price (`subsidisedAmount`) a number > 0 under
 * a published asking price, on a sale only (rules.mjs subsidisedPriceProblems; one above the asking price, or null,
 * passed).
 */
function checkPrice(p, id, category) {
  if (typeof p !== 'object' || p === null || Array.isArray(p)) throw new CatalogueError('invalid', `${id} price is not an object`);
  if (typeof p.onRequest !== 'boolean' || typeof p.from !== 'boolean') throw new CatalogueError('invalid', `${id} price flags`);
  const amountOk = (p.amount === null || (typeof p.amount === 'number' && Number.isFinite(p.amount)))
    && (p.onRequest || isAmount(p.amount));
  if (!amountOk) throw new CatalogueError('invalid', `${id} price amount`);
  if (!(typeof p.currency === 'string' && CURRENCIES.includes(p.currency))) throw new CatalogueError('invalid', `${id} price currency`);
  if (!(p.period === null || PERIODS.has(p.period))) throw new CatalogueError('invalid', `${id} price period`);
  if ((category === 'rent') !== (p.period !== null)) throw new CatalogueError('invalid', `${id} price period`);
  const s = p.subsidisedAmount;
  if (s !== undefined && (!isAmount(s) || p.onRequest || !isAmount(p.amount) || s >= p.amount || category === 'rent')) {
    throw new CatalogueError('invalid', `${id} subsidised amount`);
  }
  return { ...p };
}

/**
 * The catalogue (parsed JSON) → Map(id → { status, category, type, price }), in its order. Throws a CatalogueError
 * (reason 'invalid') for anything it cannot vouch for, so a catalogue is never used in part: a listing count validate.mjs
 * refuses (outside MIN_LISTINGS to MAX_LISTINGS; fix round after 3c72509), anything validate.mjs's id, status,
 * category, type and price rules refuse (the id and type since the fix round after 4b72bf5, finding 2), and a plot
 * (isLandKind) whose price is not under the land cap (Codex review of PR #108, fix round after 90355da, finding 3:
 * a catalogue that priced a plot at EUR 13m, SAR 52.65m eq., was a good refresh, and bona-api served the plot with its
 * exact pin; validate.mjs refuses it, so the site builds no such catalogue).
 */
export function parseCatalogue(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new CatalogueError('invalid', 'not an object');
  if (json.version !== 1) throw new CatalogueError('invalid', `version ${json.version}`);
  const list = json.listings;
  if (!Array.isArray(list) || list.length === 0) throw new CatalogueError('invalid', 'no listings');
  if (list.length < MIN_LISTINGS || list.length > MAX_LISTINGS) {
    throw new CatalogueError('invalid', `${list.length} listings (the site builds ${MIN_LISTINGS} to ${MAX_LISTINGS})`);
  }
  const byId = new Map();
  for (const l of list) {
    const id = l?.id;
    if (typeof id !== 'string' || !LISTING_ID_RE.test(id)) throw new CatalogueError('invalid', 'a listing without a listing id');
    if (byId.has(id)) throw new CatalogueError('invalid', `${id} twice`);
    if (!STATUSES.has(l.status)) throw new CatalogueError('invalid', `${id} status`);
    // The site writes `price` on every listing (publicListing(); validate.mjs needs a price object, `onRequest` and an
    // amount of null for none), and so does the cache. Codex review of PR #108, fix round after f99b9b2: a listing
    // without it was read as null, "on request", and replaced a confirmed quote while the refresh counted as good.
    if (!Object.hasOwn(l, 'price')) throw new CatalogueError('invalid', `${id} has no price field`);
    // publicListing() writes both on every listing; validate.mjs needs a category and a type it knows.
    if (!CATEGORIES.includes(l.category)) throw new CatalogueError('invalid', `${id} category`);
    if (!TYPES.includes(l.type)) throw new CatalogueError('invalid', `${id} type`);
    const price = checkPrice(l.price, id, l.category);
    if (isLandKind(l) && !landPricePublic(price)) throw new CatalogueError('invalid', `${id} land price`);
    byId.set(id, { status: l.status, category: l.category, type: l.type, price });
  }
  return byId;
}

/**
 * The status bona-api serves for a listing: 'available' only when the committed file and the site both say so;
 * otherwise the committed status when it is not 'available' (sold or reserved in a newer commit the site has not been
 * rebuilt from yet), else the site's. The committed status can only take a listing off sale, never put it back on.
 * @param {unknown} committed  the committed listing's status
 * @param {string} site  the catalogue's status (parseCatalogue: one of STATUSES)
 */
export function servedStatus(committed, site) {
  if (committed === 'available' && site === 'available') return 'available';
  return committed !== 'available' ? committed : site;
}

/**
 * What bona-api serves: each committed listing the site lists, with the site's price and category (parseCatalogue
 * checked the price against that category; fix round after 4b72bf5, finding 3: the price went on the committed
 * category, so a site built from a newer commit that moved a listing to rent served a sale at "SAR 23,000 / month") and
 * the status servedStatus() gives (fix round after a43b7c5: the site's status alone put a listing committed as sold back
 * on sale until the site rebuilt); a listing the site does not list is left out, and the catalogue never adds one. A
 * committed plot (isLandKind, by its kind or its type) is served only at a price under the land cap: a catalogue that
 * gives the plot another type than the committed file does (a newer commit, or a catalogue the site did not build)
 * passes parseCatalogue's land check, and the plot would be quoted, exact pin and all (fix round after 90355da,
 * finding 3). A listing whose committed type is not the catalogue's is not served either, fresh or stale, until the two
 * agree (Codex review of PR #108 at 278bf0b, item 1: the site's price went out under the committed type, so a fresh
 * catalogue that lists a listing as land at SAR 49,000,000 while the file calls it a villa served "Villa, SAR
 * 49,000,000", by its id and in a house search). The deploy's sync never changes a type and publicListing() copies it,
 * so the two differ only between a commit that changes a type and the next build or pull. Neither input is mutated.
 * @param {object[]} listings  the committed listings.json
 * @param {Map<string, { status: string, category: string, type: string, price: object }>} byId  parseCatalogue()
 */
export function applyPublished(listings, byId) {
  const out = [];
  for (const l of Array.isArray(listings) ? listings : []) {
    const site = byId.get(l?.id);
    if (!site) continue;
    if (l.type !== site.type) continue;
    if (isLandKind(l) && !landPricePublic(site.price)) continue;
    out.push({ ...l, status: servedStatus(l.status, site.status), category: site.category, price: { ...site.price } });
  }
  return out;
}

/** The body as text, at most `maxBytes` (by its header, then by what arrives). */
async function readCapped(res, maxBytes) {
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    res.body?.cancel?.().catch(() => {});
    throw new CatalogueError('too_big');
  }
  if (!res.body?.getReader) {
    const text = await res.text();
    if (Buffer.byteLength(text) > maxBytes) throw new CatalogueError('too_big');
    return text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      reader.cancel().catch(() => {});
      throw new CatalogueError('too_big');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * A catalogue as the cache keeps it: what parseCatalogue reads back, id, status, category, type and price only (the
 * price rules need the category, the land cap the type).
 */
const cacheBody = (byId, savedAt) => JSON.stringify({ version: 1, savedAt,
  listings: [...byId].map(([id, v]) => ({ id, status: v.status, category: v.category, type: v.type, price: v.price })) });

/** A cache's savedAt as a time it may be counted from: a valid ISO time not after `at`, else null. */
function savedAtOf(json, at) {
  const t = typeof json?.savedAt === 'string' ? Date.parse(json.savedAt) : NaN;
  return Number.isFinite(t) && t <= at ? t : null;
}

/**
 * @param {{ siteUrl?: string, cacheFile?: string|null, fetch?: typeof globalThis.fetch, now?: () => number, refreshMs?: number,
 *   retryMs?: number, timeoutMs?: number, maxBytes?: number, maxAgeMs?: number, log?: (o: object) => void }} [opts]
 * @returns {{ url: string|null, cacheFile: string|null, current(): Map|null, version(): number, stale(): boolean,
 *   refresh(): Promise<boolean>, start(o?: { every?: Function, clear?: Function }): void, stop(): void }}
 *   current: the last good catalogue (null before the first, unless the cache had one), starting a refresh when one is
 *   due; version: +1 each time a catalogue with different content is accepted; stale: no catalogue, or none a GET has
 *   confirmed for `maxAgeMs`; refresh: one GET now, or the one in flight.
 */
export function createPublishedListings({
  siteUrl, cacheFile = null, fetch = globalThis.fetch, now = () => Date.now(), refreshMs = REFRESH_MS, retryMs = RETRY_MS,
  timeoutMs = FETCH_TIMEOUT_MS, maxBytes = MAX_CATALOGUE_BYTES, maxAgeMs = MAX_AGE_MS, log = () => {},
} = {}) {
  const url = catalogueUrl(siteUrl);
  let byId = null;
  let signature = '';
  let version = 0;
  /** When a GET last answered with a good catalogue (or the cache's savedAt); null: never. */
  let confirmedAt = null;
  if (cacheFile) {
    // The last good catalogue from before the restart. The first use still asks the site at once (attemptedAt is null).
    try {
      const json = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      const cached = parseCatalogue(json);
      byId = cached;
      signature = JSON.stringify([...cached]);
      version = 1;
      confirmedAt = savedAtOf(json, now());
      log({ level: 'info', evt: 'listings.published_cached', count: cached.size });
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        log({ level: 'warn', evt: 'listings.published_cache_failed', reason: err instanceof CatalogueError ? err.reason : err instanceof SyntaxError ? 'bad_json' : 'read' });
      }
    }
  }
  let attemptedAt = null;
  let lastOk = false;
  let failures = 0;
  let inflight = null;
  let loop = null;

  /** Replace the cache with `next` (temp file + rename); a failure is logged and changes nothing else. */
  function save(next) {
    if (!cacheFile) return;
    const tmp = `${cacheFile}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, cacheBody(next, new Date(now()).toISOString()), { mode: 0o600 });
      fs.renameSync(tmp, cacheFile);
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
      log({ level: 'warn', evt: 'listings.published_cache_failed', reason: 'write' });
    }
  }

  async function getOnce() {
    const ac = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { ac.abort(); reject(new CatalogueError('timeout')); }, timeoutMs);
    });
    timeout.catch(() => {});
    let res = null;
    try {
      res = await Promise.race([
        Promise.resolve().then(() => fetch(url, {
          method: 'GET', redirect: 'follow', signal: ac.signal,
          headers: { accept: 'application/json', 'user-agent': 'bona-api (published listings)' },
        })),
        timeout,
      ]);
      if (res.status !== 200) {
        res.body?.cancel?.().catch(() => {});
        throw new CatalogueError(`http_${res.status}`);
      }
      const text = await Promise.race([readCapped(res, maxBytes), timeout]);
      let json;
      try { json = JSON.parse(text); } catch { throw new CatalogueError('bad_json'); }
      return parseCatalogue(json);
    } catch (err) {
      if (ac.signal.aborted) res?.body?.cancel?.().catch(() => {});
      throw err instanceof CatalogueError ? err : new CatalogueError(ac.signal.aborted ? 'timeout' : 'network');
    } finally {
      clearTimeout(timer);
    }
  }

  function refresh() {
    if (!url) return Promise.resolve(false);
    if (inflight) return inflight;
    attemptedAt = now();
    inflight = getOnce().then((next) => {
      lastOk = true;
      failures = 0;
      confirmedAt = now();
      const sig = JSON.stringify([...next]);
      if (sig !== signature) {
        signature = sig;
        byId = next;
        version += 1;
        log({ level: 'info', evt: 'listings.published', count: next.size, version });
      }
      // Every good GET, the same content or not: the cache's savedAt is then the last confirmation, and a restart counts
      // from it (Codex review of PR #108, round 5: the cache kept the time the content was first seen, so a restart and
      // one 503 held the plots back although the site had confirmed them a minute before). One small file per refresh.
      save(next);
      return true;
    }, (err) => {
      lastOk = false;
      failures += 1;
      const serving = byId ? (stale() ? 'last_catalogue_without_land' : 'last_catalogue') : 'committed_file_without_land';
      log({ level: 'warn', evt: 'listings.published_failed', reason: err?.reason ?? 'network', failures, serving });
      return false;
    }).finally(() => { inflight = null; });
    return inflight;
  }

  function stale() {
    return byId === null || confirmedAt === null || now() - confirmedAt >= maxAgeMs;
  }

  function due() {
    if (!url || inflight) return false;
    if (attemptedAt === null) return true;
    return now() - attemptedAt >= (lastOk ? refreshMs : retryMs);
  }

  return {
    url,
    cacheFile,
    current() {
      if (due()) refresh();
      return byId;
    },
    version: () => version,
    stale,
    refresh,
    /** The real server's loop: a first GET now, then one every `refreshMs` (unref'd). A second call starts nothing. */
    start({ every = null, clear = null } = {}) {
      if (loop || !url) return;
      const on = every ?? ((ms, fn) => { const h = setInterval(fn, ms); h.unref?.(); return h; });
      loop = { clear: clear ?? ((h) => clearInterval(h)), handle: on(refreshMs, () => { refresh(); }) };
      refresh();
    },
    stop() {
      if (!loop) return;
      loop.clear(loop.handle);
      loop = null;
    },
  };
}
