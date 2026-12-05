#!/usr/bin/env node
// Refreshes status + price.amount + virtualTourUrl in src/data/listings.json from the TK public API.
// Node 22+, ESM, no dependencies. The API is paged; the sync reads every page (fetchAllRows).
// Any failure exits 1 and leaves listings.json as it was (owner decision 6 Dec 2026 on PR #108, "Stop the deploy"):
// a page that fails (HTTP error, no answer in time, a body that is not JSON), a page sequence that does not add up
// (fetchAllRows), or a crash. deploy.yml runs this before it builds and does not catch the exit code, so the deploy
// stops and the live site, and the catalogue bona-api reads from it, stay as they were until a run reads the whole list.
// Only listings with a `sourceRef` matching an API `id` are touched; only `status`, `price.amount`,
// `price.onRequest` (a row TK sends without a price) and `virtualTourUrl` are ever written, and listings the
// publication rules keep off the site are dropped; the file is rewritten only if something changed.
// virtualTourUrl is filled from the API's `virtual_tour_url` only when the local value is null
// (a non-null local value is never overwritten, and an empty API value never clears ours).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLandKind, isLandPublic, isPublishable, LAND_PRICE_CAP, loadRegisterWithdrawals, SAR_RATE, sarAmount, withdrawnAdvertising } from './curate/rules.mjs';

const API = process.env.TK_PUBLIC_API || 'https://dashboard.azoz.uk/api/public/properties';
/** Per page. */
const TIMEOUT_MS = 10_000;
/** Rows asked for per page: TK's MAX_LIMIT (src/public-properties.js), so today's ~70 rows come in one request. */
export const PAGE_SIZE = 200;
/** The most pages one run reads (8,000 rows at TK's page size). A longer list fails the run instead of paging forever. */
export const MAX_PAGES = 40;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'src', 'data', 'listings.json');

const STATUS_MAP = { available: 'available', sold: 'sold', reserved: 'reserved' };

/**
 * Does this TK row say anything about its price? TK always sends `price` (tk src/public-properties.js: `row.price ??
 * null`), so a null there is TK saying it has none. A row with neither field (a fake, a cut-down payload) says nothing,
 * and the listing keeps its price.
 */
export const hasPriceField = (row) => row != null && typeof row === 'object' && ('price' in row || 'price_text' in row);

/** Every ISO 4217 code the runtime knows (Node's ICU: ~160). */
const ISO_CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
const CURRENCY_SYMBOLS = { '€': 'EUR', '£': 'GBP', '$': 'USD' };

/**
 * The currencies a TK price text names, in order, each once. A code SAR_RATE has a rate for, in any case; any other
 * ISO 4217 code in capitals (KWD, QAR: a currency the cap has no rate for, never SAR); and €, £, $. A code may touch the
 * figure ("GBP11,000,000") but not another letter ("SARS" is no code). Codex review of PR #108, round 4: the list was
 * written out by hand (SAR, AED, EUR, USD, OMR) and missed GBP, which SAR_RATE has; TK's `currency` field is always SAR
 * (its table has no currency column, so tk src/public-properties.js defaults it), so a GBP price was read as SAR. The
 * codes now come from SAR_RATE itself.
 */
export function currenciesIn(text) {
  const out = [];
  for (const m of String(text).matchAll(/(?<![A-Za-z])([A-Za-z]{3})(?![A-Za-z])|([€£$])/g)) {
    const word = m[1];
    const code = m[2] ? CURRENCY_SYMBOLS[m[2]] : word.toUpperCase();
    const known = m[2] || Object.hasOwn(SAR_RATE, code) || (word === code && ISO_CURRENCIES.has(code));
    if (known && !out.includes(code)) out.push(code);
  }
  return out;
}

/**
 * "SAR 8,499,000", "starting from SAR 1,200,000", "1,450,000", "GBP 11,000,000", "£11,000,000", 3552000 ->
 * { amount, currency, currencies } (`currency` = the first named, null for none: TK's currency then; `currencies` = all of
 * them, see currenciesIn); null for no price: TK's own words for that ("Upon Request", "Price on request"), null, empty,
 * or no figure.
 */
export function parsePrice(text) {
  // tk src/public-properties.js documents `price` as "numeric or string": a bare number is a price in TK's currency.
  if (typeof text === 'number') return Number.isFinite(text) && text > 0 ? { amount: text, currency: null, currencies: [] } : null;
  if (typeof text !== 'string') return null;
  const t = text.trim();
  if (!t || /request/i.test(t)) return null;
  const num = t.replace(/[^\d.,]/g, ' ').match(/\d[\d,]*(?:\.\d+)?/);
  if (!num) return null;
  const amount = Number(num[0].replace(/,/g, ''));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const currencies = currenciesIn(t);
  return { amount, currency: currencies[0] ?? null, currencies };
}

/**
 * Why a plot must come off when TK prices it in a currency other than the listing's, or null when it may stay. The
 * listing keeps its own price then (a currency change is not applied), so its own price says nothing about the cap:
 * TK's figure does. At or above the cap, or in a currency the cap cannot compare (no rate in sarAmount, or none named),
 * the plot is off (Codex review of PR #108, round 3: a plot TK priced EUR 13,000,000 stayed on at its old SAR price).
 */
export function landCurrencyHold(amount, currency, period = null) {
  const figure = Math.round(amount).toLocaleString('en-US');
  if (!currency) return `land: TK asks ${figure} in no named currency`;
  let sar;
  try { sar = sarAmount({ amount, currency, period }); } catch { return `land: TK asks ${currency} ${figure} (no SAR rate for it)`; }
  if (sar === null || sar >= LAND_PRICE_CAP) {
    return `land: TK asks ${currency} ${figure} (${sar === null ? 'no SAR equivalent' : `${Math.round(sar).toLocaleString('en-US')} SAR eq.`}), at/above the SAR ${LAND_PRICE_CAP.toLocaleString('en-US')} cap`;
  }
  return null;
}

function matterportIdOf(value) {
  if (typeof value !== 'string') return null;
  try {
    const u = new URL(value.trim());
    if (!/^(my\.)?matterport\.com$/i.test(u.hostname) || !/^\/show\/?$/.test(u.pathname)) return null;
    const id = u.searchParams.get('m');
    return id && /^[A-Za-z0-9_-]{4,64}$/.test(id) ? id : null;
  } catch { return null; }
}
/** Accepts only a full https Matterport URL whose m= id parses exactly like the site's matterportId(); anything else -> null. */
export function parseTourUrl(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return v.startsWith('https://') && matterportIdOf(v) ? v : null;
}

/** One GET of a page of TK's list, parsed. Throws, saying which: `HTTP <status>`, no answer in time, a body that is not JSON. */
export async function fetchJson(url, timeoutMs = TIMEOUT_MS) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ac.signal, headers: { accept: 'application/json', 'user-agent': 'bona-sync/1.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.text();
    try { return JSON.parse(body); } catch { throw new Error(`a body that is not JSON (${body.length} bytes)`); }
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error(`no answer within ${timeoutMs / 1000}s`);
    const cause = e?.cause?.code ?? e?.cause?.message; // fetch's own "fetch failed" says nothing more
    if (cause) throw new Error(`${e.message} (${cause})`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Every row of TK's public list. The API is paged — `?limit=&offset=`, 50 rows by default, at most 200 a page,
 * answering `{ data, limit, offset, count }` with `count` = the rows on that page — and until 2026-12-05 the sync read
 * only the first page: with 68 rows, 18 listings never got a status or price update. So: page after page until one comes
 * back shorter than the page size TK answered with (which may be smaller than the one asked for), stepping the offset
 * by that size.
 *
 * TK's offset counts its rows before it filters them (public-properties.js), so two pages can share a row; one row per
 * id is kept, the first. Anything else throws, naming the page and its offset (owner decision 6 Dec 2026: any page
 * that fails stops the deploy): a page that fails (fetchPage throws), a payload of the wrong shape, a row without an
 * id, an offset TK did not honour, a `count` that is not the rows on the page, more rows than the page size, a full
 * page with nothing new, more than `maxPages` pages, or a list with no row at all.
 * A bare array, or a source that cannot page (a data: URL in the tests), is the whole list in one request.
 *
 * @param {string} api  TK_PUBLIC_API
 * @param {{ fetchPage?: (url: string) => Promise<unknown>, pageSize?: number, maxPages?: number }} [o]
 * @returns {Promise<object[]>} the rows, in TK's order
 */
export async function fetchAllRows(api, { fetchPage = fetchJson, pageSize = PAGE_SIZE, maxPages = MAX_PAGES } = {}) {
  const paged = /^https?:$/.test(new URL(api).protocol);
  const byId = new Map();
  const keep = (list) => {
    let fresh = 0;
    for (const r of list) {
      const id = String(r.id);
      if (byId.has(id)) continue;
      byId.set(id, r);
      fresh++;
    }
    return fresh;
  };
  let offset = 0;
  for (let page = 1; ; page++) {
    if (page > maxPages) throw new Error(`TK list has more than ${maxPages} pages`);
    const fail = (why) => new Error(`TK page ${page} (offset ${offset}): ${why}`);
    let url = api;
    if (paged) {
      const u = new URL(api);
      u.searchParams.set('limit', String(pageSize));
      u.searchParams.set('offset', String(offset));
      url = u.href;
    }
    let json;
    try { json = await fetchPage(url); } catch (e) { throw fail(e instanceof Error ? e.message : String(e)); }
    const list = Array.isArray(json) ? json : json?.data;
    if (!Array.isArray(list)) throw fail('unexpected payload shape (no data array)');
    const noId = list.findIndex((r) => r == null || typeof r !== 'object' || r.id == null || String(r.id) === '');
    if (noId >= 0) throw fail(`row ${noId + 1} has no id`);
    if (!paged || Array.isArray(json)) {
      keep(list);
      break;
    }
    if (json.offset !== undefined && json.offset !== offset) throw fail(`TK answered offset ${json.offset} when asked for ${offset}`);
    const size = Number.isInteger(json.limit) && json.limit > 0 ? json.limit : pageSize;
    if (list.length > size) throw fail(`${list.length} rows on a page of ${size}`);
    if (json.count !== undefined && json.count !== list.length) throw fail(`count ${JSON.stringify(json.count)} but ${list.length} row(s)`);
    const fresh = keep(list);
    if (list.length < size) break;
    if (fresh === 0) throw fail('a full page with no row not seen before (TK repeated a page)');
    offset += size;
  }
  if (byId.size === 0) throw new Error("TK's list came back empty");
  return [...byId.values()];
}

/** What a failed run prints (stderr) before it exits 1. */
const failed = (why) => `sync FAILED: ${why}. listings.json is left as it was and this run exits 1, so the deploy stops `
  + 'before it builds: the live site stays as it was until a run reads all of TK\'s list (re-run the deploy once TK answers).';

async function main() {
  let rows;
  let pages = 0;
  try {
    rows = await fetchAllRows(API, { fetchPage: (url) => { pages++; return fetchJson(url); } });
  } catch (e) {
    // Owner decision 6 Dec 2026 on PR #108 ("Stop the deploy"). Review round 1 applied the pages that did arrive
    // ("sync partial"); Codex rounds 2-4 showed that a listing on the page that failed then kept its committed price,
    // which may not be the one the live site shows (a plot over the cap among them). Nothing is applied now.
    console.error(failed(e.message));
    return 1;
  }
  const byId = new Map(rows.map((r) => [String(r.id), r]));

  let listings = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const changes = [];
  let matched = 0;
  const missing = [];
  /** id -> why: plots TK prices in another currency at or over the cap (landCurrencyHold). */
  const heldOff = new Map();

  for (const l of listings) {
    if (!l.sourceRef) continue;
    const api = byId.get(String(l.sourceRef));
    if (!api) { missing.push(l.sourceRef); continue; }
    matched++;

    const status = STATUS_MAP[String(api.status || '').toLowerCase()];
    if (status && status !== l.status) {
      changes.push(`${l.id} status ${l.status} -> ${status}`);
      l.status = status;
    }

    // `price` first, as before; an empty one falls back to `price_text` (TK's pre-formatted label, null today).
    const priceText = api.price == null || (typeof api.price === 'string' && !api.price.trim()) ? api.price_text : api.price;
    const parsed = parsePrice(priceText);
    const apiCurrency = (parsed && parsed.currency) || (api.currency ? String(api.currency).toUpperCase() : null);
    if (parsed && parsed.currencies.length > 1 && isLandKind(l)) {
      // "EUR 2,000,000 (SAR 8,100,000)": the parser takes the first figure, and it cannot tell which currency that is
      // in, so the cap cannot be checked. Fail closed for a plot; a house keeps the first currency (no cap applies).
      heldOff.set(l.id, `land: TK names more than one currency (${parsed.currencies.join(', ')}) in "${String(priceText).trim()}", so the cap cannot be checked`);
    }
    if (!parsed && hasPriceField(api) && l.price && !l.price.onRequest) {
      // TK publishes no price for this row: its words for that ("Upon Request", "Price on request"), or null, empty
      // or no figure at all. Codex reviews of PR #108: the old number used to stay, so a plot stayed on the site
      // although land without a published price is off it (isLandPublic, below), and a house went on quoting a price
      // TK no longer shows (BONA-005 at SAR 7,150,000). Now every kind is "on request", in the shape of every
      // on-request listing in the file (amount null); the plot then comes off below, a house or apartment stays on.
      changes.push(`${l.id} price ${l.price.amount ?? 'null'} -> on request`);
      l.price.onRequest = true;
      l.price.amount = null;
    } else if (parsed && apiCurrency !== l.price.currency) {
      console.log(`sync: ${l.id} currency mismatch (API ${apiCurrency ?? 'none'} vs local ${l.price.currency}) — price left unchanged`);
      const hold = isLandKind(l) ? landCurrencyHold(parsed.amount, apiCurrency, l.price.period ?? null) : null;
      if (hold && !heldOff.has(l.id)) heldOff.set(l.id, hold);
    } else if (parsed) {
      if (l.price.amount !== parsed.amount) {
        changes.push(`${l.id} price ${l.price.amount ?? 'null'} -> ${parsed.amount}`);
        l.price.amount = parsed.amount;
      }
    }

    const tour = parseTourUrl(api.virtual_tour_url);
    if (tour && (l.virtualTourUrl === null || l.virtualTourUrl === undefined)) {
      changes.push(`${l.id} virtualTourUrl null -> ${tour}`);
      l.virtualTourUrl = tour;
    }
  }

  // Two rules, both enforced here as well as in build.mjs: land at or above SAR 50,000,000
  // (2026-09-06) stays off the public site, and homes the owner has named are withheld
  // (2026-09-08, replacing a blanket house price cap). A price rise from TK can push a plot
  // over its cap, and the daily deploy runs this script and then builds WITHOUT re-running
  // scripts/curate/build.mjs — so without this, a sync would quietly republish what the rule
  // exists to hide. (Codex review 2026-09-08: land was missing.) The same goes for a listing whose
  // advertising permission was withdrawn (rules.mjs, or a flag in the review register), and for a plot
  // TK now prices in another currency at or over the cap (heldOff, landCurrencyHold above).
  const withdrawals = loadRegisterWithdrawals(ROOT);
  const overCap = listings.filter((l) => heldOff.has(l.id) || !isPublishable(l, withdrawals) || !isLandPublic(l));
  if (overCap.length) {
    for (const l of overCap) {
      const sar = sarAmount(l.price);
      const which = withdrawnAdvertising(l, withdrawals)
        ? 'advertising permission withdrawn'
        : !isPublishable(l)
          ? 'withheld from the public site by owner decision'
          : heldOff.has(l.id) && isLandPublic(l)
            ? heldOff.get(l.id)
            : `land at/above the SAR ${LAND_PRICE_CAP.toLocaleString('en-US')} cap (${sar === null ? 'no published price' : `${Math.round(sar).toLocaleString('en-US')} SAR eq.`})`;
      changes.push(`${l.id} REMOVED — ${which}`);
    }
    const drop = new Set(overCap.map((l) => l.id));
    listings = listings.filter((l) => !drop.has(l.id));
  }

  if (changes.length) {
    // Atomic replace: write a temp file next to the target, fsync, then rename over it.
    const tmp = `${FILE}.${process.pid}.tmp`;
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeSync(fd, JSON.stringify(listings, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, FILE);
  }
  const extra = missing.length ? `, ${missing.length} sourceRef(s) not in API: ${missing.join(' ')}` : '';
  console.log(`sync: ${rows.length} API rows in ${pages} page${pages === 1 ? '' : 's'}, ${matched} matched, ${changes.length} change(s)${changes.length ? ' — ' + changes.join('; ') : ''}${extra}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code)).catch((e) => {
    console.error(failed(`crashed: ${e?.message ?? e}`));
    if (e?.stack) console.error(e.stack);
    process.exit(1);
  });
}
