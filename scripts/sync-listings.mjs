#!/usr/bin/env node
// Refreshes status + price.amount + virtualTourUrl in src/data/listings.json from the TK public API.
// Node 22+, ESM, no dependencies. The API is paged; the sync reads every page (fetchAllRows).
// Any failure exits 1 and leaves listings.json as it was (owner decision 6 Dec 2026 on PR #108, "Stop the deploy"):
// a page that fails (an HTTP status other than 200, no answer in time, a body that is not UTF-8 or not JSON), a page
// sequence that does not add up, a row that is not TK's (no id, no price field, no status TK sends, no currency, an id,
// price, status, currency or tour of a type TK never sends) or a list that moved while it was read (fetchAllRows), or a
// crash.
// deploy.yml runs this before it builds and does not catch the exit code, so the deploy stops and the live site, and the
// catalogue bona-api reads from it, stay as they were until a run reads the whole list.
// Only listings with a `sourceRef` matching an API `id` are touched; only `status`, `price.amount`,
// `price.onRequest` (a row TK sends without a price) and `virtualTourUrl` are ever written, and listings the
// publication rules keep off the site are dropped, and so is a listing from TK that TK no longer lists (notInTk, with its
// guards); the file is rewritten only if something changed. A price is written
// only when the validator's price rules still pass for that listing (priceProblems).
// virtualTourUrl is filled from the API's `virtual_tour_url` only when the local value is null
// (a non-null local value is never overwritten, and an empty API value never clears ours).
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLandKind, isLandPublic, isPublishable, LAND_PRICE_CAP, loadRegisterWithdrawals, modelsProblems, SAR_RATE, sarAmount, subsidisedPriceProblems, withdrawnAdvertising } from './curate/rules.mjs';
import { soldInSource } from './curate/sold.mjs';

const API = process.env.TK_PUBLIC_API || 'https://dashboard.azoz.uk/api/public/properties';
/** Per page. */
const TIMEOUT_MS = 10_000;
/** Rows asked for per page: TK's MAX_LIMIT (src/public-properties.js), so today's ~70 rows come in one request. */
export const PAGE_SIZE = 200;
/**
 * The most pages of rows one read takes (8,000 rows at TK's page size), plus the empty page that ends it: at most
 * MAX_PAGES + 1 requests a read. A longer list fails the run instead of paging forever.
 */
export const MAX_PAGES = 40;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'src', 'data', 'listings.json');
/** Written in CI when a listing that TK no longer lists stays on the site (notInTk warnings): one line each. */
const HELD_FILE = path.join(ROOT, '.tk-sync-held');

const STATUS_MAP = { available: 'available', sold: 'sold', reserved: 'reserved' };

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
 * No listing is priced under this (the lowest on TK's list on 5 Dec 2026 is a SAR 90,000 yearly rent), so a smaller
 * figure is a shorthand the parser cannot read ("SAR 55" for 55m, "EUR 13.000" for 13 thousand).
 */
export const MIN_PRICE = 1_000;
/**
 * The words a plot's price may carry besides its figure and its currency (parsePrice, `land`): TK's own words around a
 * price ("starting from SAR 1,200,000", "SAR 6,200,000 net", "Price: SAR 2,000,000 only"), none of which changes the
 * figure or the currency. (A house may also carry them in brackets, "SAR 550,000 (Starting)"; a plot may not, LAND_SIGNS.)
 */
export const PRICE_WORDS = new Set(['from', 'starting', 'starts', 'start', 'price', 'asking', 'total', 'net', 'only']);
/** One whole figure: digits with commas in groups of three ("8,499,000") or without ("3552000"), and a decimal part. */
const FIGURE = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/;
/** A scale word right after the figure ("55m", "7.5 million", "750k", "1.2bn", "55 مليون"); a currency code is none. */
const SCALE = /^\s*(?:k|m|mm|mn|mio|mil|mill|million|millions|thousand|thousands|b|bn|bil|billion|billions|lakh|lakhs|crore|crores)(?![A-Za-z])|^\s*(?:ألف|الف|آلاف|الاف|مليون|ملايين|مليار)/i;
const ARABIC_INDIC_DIGIT = /[\u0660-\u0669\u06F0-\u06F9]/;
/**
 * Any other number sign than 0-9: a decimal digit (full-width "１", Devanagari ...), a superscript, subscript or circled
 * digit, a fraction, a Roman numeral ("¹", "①", "½", "Ⅻ": \p{No}, \p{Nl}). FIGURE does not see it, so it is skipped.
 * Claude review of 90355da (non-blocking D): only \p{Nd} was checked, so "SAR ¹,⁵⁰⁰,⁰⁰⁰" left no figure and read as "no
 * price", and a house went on request.
 */
const OTHER_DIGIT = /(?![0-9])\p{N}/u;
/** A currency sign other than the three currenciesIn reads (CURRENCY_SYMBOLS): "￡", "＄", "﹩", "₤", "¥", "₹", "﷼" ... */
const UNKNOWN_CURRENCY_SIGN = /(?![€£$])\p{Sc}/gu;
/** A minus sign or a dash: "-", the minus sign "−", and every Unicode dash ("–", "—", the full-width "－", ...). */
const DASH = String.raw`[\p{Pd}\u2212\u207B\u208B]`;
/** A currency next to the figure: a code or short form of two or three letters ("SAR", "US", "ＳＡＲ"), or a currency sign. */
const CURRENCY_NEXT = String.raw`(?:(?<!\p{L})\p{L}{2,3}(?!\p{L})|\p{Sc})`;
/**
 * The text before the figure ends in a minus sign: right before the figure ("SAR -100,000", "SAR - 100,000"), or before
 * the currency next to it, when the minus touches that currency ("-SAR 100,000", "from −£100,000") or nothing but space,
 * a bracket or a colon comes before the minus ("- SAR 100,000", "(- SAR 100,000)", "Price: - SAR 100,000"). A dash
 * between a word and the currency is no minus sign ("Villa - SAR 2,000,000", a house; a plot reads no dash at all).
 */
const MINUS_BEFORE = new RegExp(String.raw`${DASH}\s*$|${DASH}(?:${CURRENCY_NEXT}\s*)+$|(?:^|[^\p{L}\s])\s*${DASH}\s*(?:${CURRENCY_NEXT}\s*)+$`, 'u');
/**
 * For a plot (parsePrice, `land`), every character other than letters (each word checked on its own), white space, the
 * figure's digits, "," and ".", a colon and €, £ and $: a dash, a plus, a slash, an invisible mark, a bracket ...
 * Codex review of PR #108, fix round after ac562cc: brackets were read, so the label "(SAR 11,000,000)", which an
 * accountant reads as minus 11 million, confirmed the price 11000000. For a plot a bracket now makes the price unreadable.
 */
const LAND_SIGNS = /[^\p{L}\s0-9.,:€£$]/gu;
/** A sign as a log line shows it: itself when it is visible punctuation or a symbol, else its code point ("U+200F"). */
const shownSign = (c) => (/[\p{P}\p{S}]/u.test(c) ? c : `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`);

/**
 * "SAR 8,499,000", "starting from SAR 1,200,000", "1,450,000", "GBP 11,000,000", "£11,000,000", 3552000 ->
 * { amount, currency, currencies } (`currency` = the first named, null for none: TK's currency then; `currencies` = all of
 * them, see currenciesIn); null for no price: TK's own words for that ("Upon Request", "Price on request"), null, empty,
 * no figure, or a figure of 0.
 *
 * A figure the parser cannot read in full is { unreadable: why, currency, currencies }, with no amount: a second figure
 * ("GBP 11 000 000", "EUR 13.000.000", "55٬000٬000", a range), a scale word after it ("SAR 55m", "7.5 million"), a minus
 * sign before it (MINUS_BEFORE: a space between them too, "SAR - 100,000", Codex review of PR #108, round 6; or the
 * currency, "-SAR 100,000", round 7), Arabic-Indic digits or any other digits than 0-9 (full-width "１１,０００,０００"), a
 * currency sign other than €, £ and $ ("￡11,000,000", "＄14,000,000", "₤", "¥": the parser cannot tell the currency, and
 * never reads it as SAR; Codex review of PR #108, round 7, and the Claude review of 4248deb), a figure under MIN_PRICE,
 * three digits after its decimal point ("SAR 60,000.000": maybe 60 million; Claude review of f99b9b2), or a negative
 * number (-100000, as "SAR -100,000"; Codex review of PR #108, fix round after f99b9b2).
 * Codex review of PR #108, round 5 (and the Claude review of 356ca67): the parser took the first run of digits, so a plot
 * over the cap in one of these shapes went on the site at the small figure ("GBP 11 000 000" as GBP 11, "SAR -100,000" as
 * SAR 100,000); round 7: "￡11,000,000" (GBP 11m, SAR 52.25m) went on as SAR 11m.
 *
 * `land` (a plot): any word other than a currency currenciesIn reads and PRICE_WORDS makes the price unreadable too, and
 * so does any sign other than the figure's own ("," and "."), a colon and €, £ and $ (LAND_SIGNS: a dash, a plus, a
 * slash, an invisible mark, round 7; a bracket, fix round after ac562cc), and a "," or "." before the figure ("SAR
 * ,500,000": digits are missing; Claude review of 4b72bf5).
 * Codex review of PR #108, round 6 (and the Claude review of e071b73): "kwd 5,000,000" read as SAR 5m (a lowercase code
 * with no rate in SAR_RATE is no currency: "all", "top", "try", "mad" and "cup" are ISO codes too), and so did currency
 * words ("13,000,000 euros"), short forms ("KD", "RO") and a price per square metre ("SAR 4,500 per sqm"). The owner's land
 * rule keeps a plot off the site unless its price is read for sure, so such a plot comes off. A house is read as before:
 * it has no cap, and TK's words around a house price ("SAR 1,100,000 (Starting per unit)") must not stop its updates.
 */
export function parsePrice(text, { land = false } = {}) {
  // tk src/public-properties.js documents `price` as "numeric or string": a bare number is a price in TK's currency.
  if (typeof text === 'number') {
    const cannotNumber = (why) => ({ unreadable: why, currency: null, currencies: [] });
    // Codex review of PR #108, fix round after f99b9b2: a negative number was "no price", so a house went on request
    // while the text "SAR -100,000" kept its price. Both are unreadable; 0 is no price, as "SAR 0" is.
    if (!Number.isFinite(text)) return cannotNumber('a number that is not finite');
    if (text < 0) return cannotNumber('a negative number');
    if (text === 0) return null;
    if (text < MIN_PRICE) return cannotNumber(`a figure under ${MIN_PRICE.toLocaleString('en-US')}`);
    return { amount: text, currency: null, currencies: [] };
  }
  if (typeof text !== 'string') return null;
  const t = text.trim();
  if (!t || /request/i.test(t)) return null;
  const currencies = currenciesIn(t);
  const cannot = (why) => ({ unreadable: why, currency: currencies[0] ?? null, currencies });
  if (ARABIC_INDIC_DIGIT.test(t)) return cannot('Arabic-Indic digits');
  if (OTHER_DIGIT.test(t)) return cannot('digits other than 0-9');
  const signs = [...new Set(t.match(UNKNOWN_CURRENCY_SIGN) ?? [])];
  if (signs.length) return cannot(`a currency sign it does not read (${signs.join(' ')})`);
  const m = t.match(FIGURE);
  if (!m) return null;
  const after = t.slice(m.index + m[0].length);
  if (MINUS_BEFORE.test(t.slice(0, m.index))) return cannot('a minus sign before the figure');
  if (/\d/.test(after)) return cannot('more than one figure');
  if (SCALE.test(after)) return cannot('a scale word after the figure');
  if (land) {
    // Claude review of 4b72bf5 (non-blocking 1): "SAR ,500,000" and "SAR .500,000" read as SAR 500,000, and the plot stayed
    // on; a separator before the figure means digits are missing (SAR 1,500,000? 2,500,000?).
    if (/[,.]\s*$/.test(t.slice(0, m.index))) return cannot('a "," or "." before the figure');
    const words = [...t.matchAll(/\p{L}+/gu)].map((w) => w[0])
      .filter((w) => !PRICE_WORDS.has(w.toLowerCase()) && !(w.length === 3 && currenciesIn(w).length));
    if (words.length) return cannot(`a word it does not read (${words.join(', ')})`);
    const odd = [...new Set(t.match(LAND_SIGNS) ?? [])];
    if (odd.length) return cannot(`a sign it does not read (${odd.map(shownSign).join(' ')})`);
  }
  const amount = Number(m[0].replace(/,/g, ''));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (amount < MIN_PRICE) return cannot(`a figure under ${MIN_PRICE.toLocaleString('en-US')}`);
  // "SAR 60,000.000" may be 60 million written with a point between the thousands (Claude review of f99b9b2).
  if (/\.\d{3}$/.test(m[0])) return cannot('three digits after the decimal point');
  return { amount, currency: currencies[0] ?? null, currencies };
}

/** TK's `currency` field on every row today: its table has no currency column, so tk src/public-properties.js sends
 * `row.currency || 'SAR'`. */
export const TK_DEFAULT_CURRENCY = 'SAR';

/**
 * The price on a TK row: { parsed, shown } (`parsed` = parsePrice's answer with `currency` settled against TK's
 * `currency` field, `shown` = the text a log line quotes). `price` first, as before; an empty one falls back to
 * `price_text`, TK's pre-formatted label (its table has neither column today, so the label is always null:
 * tk src/public-properties.js).
 *
 * When TK sends both, the label is read too. Codex review of PR #108, fix round after 500a6c0: `price` 11000000 (a bare
 * number, no currency) with the label "GBP 11,000,000" put a plot on the site at SAR 11m, TK's default currency, and
 * GBP 11m is SAR 52.25m, over the cap. So a currency the label names counts as one the price names, for every kind (the
 * currency checks in main() then apply), and for a plot (`land`) the label must give the same figure, read for sure: a
 * label with another figure, with none, or with one the parser cannot read in full makes the price unreadable, and the
 * plot comes off (the owner's land rule). A house keeps the figure of `price` (no cap applies to it).
 *
 * The currency (withCurrencyField): the one the price or its label names, else TK's `currency` field, else none. A
 * currency the text names overrides the field's default SAR (Codex round 4: TK sends SAR on every row, so a GBP price
 * read as SAR). Codex review of PR #108, fix round after ac562cc: `price` 11000000, the label "SAR 11,000,000" and the
 * field GBP put a plot on the site at SAR 11m (GBP 11m is SAR 52.25m). A field other than SAR that disagrees with a
 * currency the text names is a conflict the sync cannot settle: a plot's price is unreadable (the plot comes off), and a
 * house takes the field, as TK's own statement of its currency.
 */
export function readTkPrice(api, { land = false } = {}) {
  return withCurrencyField(readTkText(api, land), api.currency, land);
}

/** readTkPrice before the currency field: the price, its label, and for a plot the label's agreement. */
function readTkText(api, land) {
  const blank = (v) => v == null || (typeof v === 'string' && !v.trim());
  const quote = (v) => JSON.stringify(String(v).trim());
  if (blank(api.price)) return { parsed: parsePrice(api.price_text, { land }), shown: quote(api.price_text) };
  const parsed = parsePrice(api.price, { land });
  if (blank(api.price_text) || !parsed || parsed.unreadable) return { parsed, shown: quote(api.price) };
  const shown = `${quote(api.price)} (label ${quote(api.price_text)})`;
  const label = parsePrice(api.price_text, { land });
  const currencies = [...new Set([...parsed.currencies, ...currenciesIn(String(api.price_text))])];
  const currency = currencies[0] ?? null;
  if (land && (!label || label.unreadable || label.amount !== parsed.amount)) {
    const why = !label ? 'gives no price'
      : label.unreadable ? `cannot be read in full: ${label.unreadable}`
        : `gives another figure: ${label.amount.toLocaleString('en-US')}`;
    return { parsed: { unreadable: `TK's label ${quote(api.price_text)} ${why}`, currency, currencies }, shown };
  }
  return { parsed: { ...parsed, currency, currencies }, shown };
}

/**
 * A price read (readTkText) with its currency settled against TK's `currency` field (readTkPrice): `currencies` stays
 * the ones the text names. No price, or one that cannot be read, is left as it is.
 */
function withCurrencyField({ parsed, shown }, value, land) {
  if (!parsed || parsed.unreadable) return { parsed, shown };
  const field = typeof value === 'string' && value.trim() ? value.trim().toUpperCase() : null;
  const named = parsed.currencies;
  if (field && field !== TK_DEFAULT_CURRENCY && named.some((c) => c !== field)) {
    if (land) {
      return { parsed: { unreadable: `TK's currency field ${field} disagrees with the currency its price names (${named.join(', ')})`, currency: null, currencies: named }, shown };
    }
    return { parsed: { ...parsed, currency: field }, shown };
  }
  return { parsed: { ...parsed, currency: parsed.currency ?? field }, shown };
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

/** Strict UTF-8: bytes that are not UTF-8 throw (res.text() replaced them with U+FFFD). A BOM is skipped, as before. */
const UTF8 = new TextDecoder('utf-8', { fatal: true });

/**
 * One GET of a page of TK's list, parsed. Throws, saying which: `HTTP <status>`, no answer in time, a body that is not
 * UTF-8 or not JSON.
 * TK's handler answers 200 (tk src/public-properties.js: res.json(), 400 or 500 for an error), so any other status is not
 * its answer, a 2xx one too. Codex review of PR #108, fix round after 4b72bf5: `res.ok` took any 2xx, and a later page
 * answered 206 Partial Content with an empty envelope ended the read, so the rows after it were never read (exit 0).
 * A redirect is not its answer either, so it is not followed (redirect: 'manual' hands back the 3xx itself, which fails
 * as `HTTP 3xx`). Fix round after ac3371e (Codex finding 2, Claude must-fix 1): fetch followed it by default, and a later
 * page answered 302 to a URL that answered 200 with an empty envelope at the asked offset ended the read (exit 0).
 * The body must be UTF-8 (JSON text is, RFC 8259), decoded strictly: a body that is not fails as `a body that is not
 * UTF-8`. Fix round after a43b7c5 (Codex finding 2, Claude must-fix 2): res.text() turned the bad bytes into U+FFFD,
 * so a later page whose plot id had one (0xFF, a cut 0xC3, an overlong "-") read as an id that matched no listing, and
 * the plot kept its committed price (exit 0).
 * Every page is asked for fresh: no cache of fetch's own is used or filled (cache: 'no-store'), and any cache on the way
 * is told to ask TK (Cache-Control: no-cache, and Pragma: no-cache for an HTTP/1.0 one). Those headers are only a request:
 * a cache may ignore them (Cloudflare's does), so what keeps one from answering is readPages' unique `fresh` parameter on
 * every page's URL, which no earlier request had (a cache keys by URL). Codex review of PR #108 at
 * c3d7f04: TK's handler answers Cache-Control: public, max-age=60 (tk src/public-properties.js), so a shared cache in
 * front of TK (a CDN cache rule, a caching proxy) could answer fetchAllRows' second read from the first; the two reads
 * then agree whatever TK's list did between them, and its change check is defeated (exit 0, an over-cap plot kept at its
 * committed price). Not reachable on 7 Dec 2026: TK's answers carry cf-cache-status DYNAMIC (Cloudflare does not cache
 * them).
 */
export async function fetchJson(url, timeoutMs = TIMEOUT_MS) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      cache: 'no-store',
      redirect: 'manual',
      signal: ac.signal,
      headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache', accept: 'application/json', 'user-agent': 'bona-sync/1.0' },
    });
    if (res.status !== 200) {
      res.body?.cancel?.().catch(() => {});
      throw new Error(`HTTP ${res.status}`);
    }
    const bytes = await res.arrayBuffer();
    let body;
    try { body = UTF8.decode(bytes); } catch { throw new Error(`a body that is not UTF-8 (${bytes.byteLength} bytes)`); }
    try { return JSON.parse(body); } catch { throw new Error(`a body that is not JSON (${bytes.byteLength} bytes)`); }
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
 * What TK sends in `price` and `price_text` (tk src/public-properties.js: "numeric or string price", `?? null`): a finite
 * number, as isTkId takes one. Fix round after 44a1881 (Codex finding 1, Claude should-fix): any number passed, so 1e400
 * in the JSON (JSON.parse reads it as Infinity) on a later page took a plot off, or kept a house's committed price, exit 0.
 */
const isTkPrice = (v) => v === null || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
/** What TK sends as a row's id: a string (all 69 rows on 6 Dec 2026), a number at most. */
const isTkId = (v) => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
/**
 * An id (as the sync matches it, String(id)) with a letter or a digit, and no space or invisible character anywhere.
 * TK's ids are references (all 69 live rows on 6 Dec 2026: LND-006, VIL-012A, letters, digits and a hyphen). Fix round
 * after 3c72509 (Codex finding 1, Claude must-fix 1): only "" was refused, so a later page whose plot row had the id
 * "   " (a tab, a no-break space and U+200B the same) matched no listing; the plot counted as "not in TK's list", kept
 * its committed price although TK said SAR 55,000,000, and the run exited 0. A padded id (" LND-62") does the same.
 * Invisible here: a space, a control or format character (\p{C}), a combining mark (\p{M}), a default-ignorable one
 * (Hangul fillers such as U+3164 are letters to Unicode but are drawn as nothing) and U+2800 (braille blank). Fix round
 * after ac3371e (Codex finding 1, Claude must-fix 2): "LND-006" with U+034F, U+FE0F, U+0301 or U+3164 after it passed
 * and did the same. The letter or digit must be one that is not invisible: "\u3164" alone has no id.
 */
const ID_CHAR = /[\p{L}\p{N}]/u;
const ID_BLANK = /[\s\p{Z}\p{C}\p{M}\p{Default_Ignorable_Code_Point}\u2800]/u;
const ID_BLANKS = new RegExp(ID_BLANK.source, 'gu');
/** An id for a reason line: JSON, its spaces and invisible characters as \u escapes, at most 40 characters. */
const shownId = (id) => JSON.stringify(id.slice(0, 40)).replace(ID_BLANKS, (c) => {
  const hex = c.codePointAt(0).toString(16);
  return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, '0')}`;
});
/**
 * The other fields the sync reads, and what TK sends in them (tk src/public-properties.js): `status` (one of available,
 * sold, reserved) and `currency` (`row.currency || 'SAR'`: never null or empty) as strings, `virtual_tour_url` a string
 * or null.
 */
const TK_TEXT_FIELDS = ['status', 'currency', 'virtual_tour_url'];
const isTkText = (v) => v === null || typeof v === 'string';
/** A status TK sends (STATUS_MAP's own keys, in any case), as the listing takes it; null for anything else. */
const tkStatus = (v) => {
  const key = typeof v === 'string' ? v.toLowerCase() : null;
  return key !== null && Object.hasOwn(STATUS_MAP, key) ? STATUS_MAP[key] : null;
};
const kindOf = (v) => (Array.isArray(v) ? 'an array' : typeof v === 'number' ? (Number.isFinite(v) ? 'a number' : 'a number that is not finite')
  : typeof v === 'object' ? 'an object' : `a ${typeof v}`);

/**
 * A page's rows, checked: a data array, every row with an id and a `price` field, no id twice. Throws fail(why). TK sends
 * `price` on every row (tk src/public-properties.js: `price: row.price ?? null`), null for none; a row without it is not
 * TK's answer (Codex review of PR #108, round 6: a plot on such a row kept its committed price and its place). Nor is a
 * `price` or `price_text` that is not a number, a string or null (Codex review of PR #108, fix round after f99b9b2: an
 * object for a villa's price and a Boolean for a plot's read as "no price": the villa went on request, the plot came off),
 * or that is a number that is not finite (fix round after 44a1881: isTkPrice),
 * or an id that is not a string or a number (fix round after 500a6c0: String() turned the id ["LND-006"] into the real
 * plot's id, and a later page took the plot off with exit 0), or a `status`, `currency` or `virtual_tour_url` that is not
 * a string or null (fix round after ac562cc: String() read the status ["sold"] and the currency ["SAR"], and a later page
 * set a plot sold and applied its price with exit 0), or a row without a status TK sends (fix round after 90355da: TK
 * sends `status` on every row, available, sold or reserved, and drops a row with any other status before it is sent;
 * a later page with the status left out or "unlisted" kept a plot available with exit 0, and "constructor" or
 * "__proto__" read Object.prototype through STATUS_MAP). Every field the sync reads is checked here, on every page,
 * before any row is used. Nor is a row without a currency (fix round after 4b72bf5: TK sends `currency` on every row,
 * `row.currency || 'SAR'`; a later page with the currency null or left out read as "no currency named", and a plot priced
 * as a bare number came off the site with exit 0). `virtual_tour_url` may be left out (TK sends it on every row): a row
 * without it names no tour, which changes nothing (main() never clears a tour). Nor is an id with no letter or digit, or
 * with a space or an invisible character in it (fix round after 3c72509: ID_CHAR, ID_BLANK).
 */
function pageRows(list, fail) {
  if (!Array.isArray(list)) throw fail('unexpected payload shape (no data array)');
  const ids = new Set();
  list.forEach((r, i) => {
    if (r == null || typeof r !== 'object' || r.id == null || r.id === '') throw fail(`row ${i + 1} has no id`);
    if (!isTkId(r.id)) throw fail(`row ${i + 1} has an id that is ${kindOf(r.id)} (TK sends a string or a number)`);
    const id = String(r.id);
    if (!ID_CHAR.test(id.replace(ID_BLANKS, ''))) throw fail(`row ${i + 1} has no id (${shownId(id)}: no letter or digit)`);
    if (ID_BLANK.test(id)) throw fail(`row ${i + 1} has the id ${shownId(id)}, with a space or an invisible character in it (TK's ids have neither)`);
    if (ids.has(id)) throw fail(`row ${id} twice on one page`);
    if (!Object.hasOwn(r, 'price')) throw fail(`row ${id} has no price field (TK sends \`price\` on every row, null for none)`);
    for (const k of ['price', 'price_text']) {
      if (Object.hasOwn(r, k) && !isTkPrice(r[k])) throw fail(`row ${id} has a \`${k}\` that is ${kindOf(r[k])} (TK sends a number, a string or null)`);
    }
    for (const k of TK_TEXT_FIELDS) {
      if (Object.hasOwn(r, k) && !isTkText(r[k])) throw fail(`row ${id} has a \`${k}\` that is ${kindOf(r[k])} (TK sends a string or null)`);
    }
    if (r.status == null) throw fail(`row ${id} has no status (TK sends available, sold or reserved on every row)`);
    if (!tkStatus(r.status)) throw fail(`row ${id} has the status ${JSON.stringify(r.status.slice(0, 40))} (TK sends available, sold or reserved)`);
    if (typeof r.currency !== 'string' || !r.currency.trim()) throw fail(`row ${id} has no currency (TK sends one on every row, SAR when the row names none)`);
    ids.add(id);
  });
  return list;
}

/**
 * One read of TK's paged list, page after page, to an empty page: { rows, pages, full } (`pages` = the pages that had
 * rows; `full` = some page had as many rows as the page size TK answered with). Throws on the first page that does not
 * add up.
 */
async function readPages(api, fetchPage, pageSize, maxPages) {
  const rows = [];
  const seen = new Set();
  let offset = 0;
  /** The last page that came back short: { offset, rows, limit }. The page after it must be empty. */
  let short = null;
  let full = false;
  for (let page = 1; ; page++) {
    const fail = (why) => new Error(`TK page ${page} (offset ${offset}): ${why}`);
    const u = new URL(api);
    u.searchParams.set('limit', String(pageSize));
    u.searchParams.set('offset', String(offset));
    // A cache can ignore the request's no-cache (Cloudflare's does), but it keys by URL: a parameter no earlier request
    // had makes every request a cache miss. TK ignores parameters it does not know.
    u.searchParams.set('fresh', randomUUID());
    let json;
    try { json = await fetchPage(u.href); } catch (e) { throw fail(e instanceof Error ? e.message : String(e)); }
    if (Array.isArray(json)) throw fail("a bare list, not TK's paged answer { data, limit, offset, count }");
    const list = pageRows(json?.data, fail);
    if (!Number.isInteger(json.limit) || json.limit < 1 || json.limit > pageSize) throw fail(`limit ${JSON.stringify(json.limit)} (asked for ${pageSize})`);
    if (json.offset !== offset) throw fail(`TK answered offset ${JSON.stringify(json.offset)} when asked for ${offset}`);
    if (json.count !== list.length) throw fail(`count ${JSON.stringify(json.count)} but ${list.length} row(s)`);
    if (list.length > json.limit) throw fail(`${list.length} rows on a page of ${json.limit}`);
    if (short && list.length) {
      throw fail(`${list.length} row(s) after a short page (offset ${short.offset} answered ${short.rows} of ${short.limit}): TK cut a page short, or its list changed while it was read`);
    }
    if (!list.length) return { rows, pages: page - 1, full };
    // The page after the last one allowed is always asked for, so a list of exactly maxPages full pages ends on its
    // empty page (Codex review of PR #108, round 7: 8,000 rows failed before that page was read). Rows there fail.
    if (page > maxPages) throw fail(`TK's list has more than ${maxPages} pages (${list.length} row(s) after page ${maxPages})`);
    for (const r of list) {
      const id = String(r.id);
      if (seen.has(id)) throw fail(`row ${id} was on an earlier page (TK's list changed while it was read)`);
      seen.add(id);
      rows.push(r);
    }
    if (list.length < json.limit) {
      // TK's answer has no total, so a short page may be the end or a page cut short (Codex review of PR #108, round 6):
      // ask for the row after it, which must not exist.
      short = { offset, rows: list.length, limit: json.limit };
      offset += list.length;
    } else {
      full = true;
      offset += json.limit;
    }
  }
}

/**
 * Every row of TK's public list. The API is paged — `?limit=&offset=`, 50 rows by default, at most 200 a page,
 * answering `{ data, limit, offset, count }` with `count` = the rows on that page — and until 2026-12-05 the sync read
 * only the first page: with 68 rows, 18 listings never got a status or price update. So: page after page, stepping the
 * offset by the page size TK answered with (which may be smaller than the one asked for, never larger), until a page
 * comes back empty. TK's answer has no total, so a page shorter than its size may be the end of the list or a page cut
 * short (Codex review of PR #108, round 6: offset 2 answered one row of 2 on both reads, and the over-cap plot at offset
 * 3 was never read). After a short page the read asks for the next row (offset + the rows read): that page must be empty
 * (TK answers it { data: [], limit, offset, count: 0 }; live API checked 2026-12-06), and a row there fails the read.
 *
 * TK's pages never share a row: its filters (status, requires_approval) run in the database query, before the offset,
 * and its sanitizer drops nothing more (tk src/public-properties.js). A row on two pages means the list moved between
 * two reads (an edit moves a row to the top, order=updated_at.desc, and the row pushed across the page boundary is read
 * twice while the edited one is read on neither page), so it fails the read (Codex review of PR #108, round 5). A row
 * that leaves the list between two pages leaves no such trace (the rows after it shift up one, and one is read on
 * neither page), so a read with a full page is read twice, and both reads must list the same rows in the same order; the
 * second read's rows are used. A full page counts even when the page after it is empty (Claude + Codex reviews of PR #108
 * at bef3263: the second read was made only for rows on two pages or more, so with 201 rows at page size 200 a page-1
 * row that left between the two requests moved row 201 into page 1's range, the page at offset 200 came back empty, and
 * row 201, an over-cap plot say, was never read: exit 0). Only a list whose one page is short (69 of 200 on 6 Dec 2026)
 * comes from one query and is read once (two requests: the page and the empty one after it).
 *
 * Anything else throws too, naming the page and its offset (owner decision 6 Dec 2026: any page that fails stops the
 * deploy): a page that fails (fetchPage throws), an answer without TK's whole envelope (a bare list, or no integer
 * `limit`, `offset` or `count`), a row without an id or without a `price` field, an id that is not a string or a number,
 * a `price` or `price_text` that is not a number, a string or null, a `status`, `currency` or `virtual_tour_url` that is
 * not a string or null, an id with no letter or digit or with a space or an invisible character in it, a row without a
 * status TK sends (available, sold or reserved) or without a currency, an id
 * twice, an offset TK did not honour, a `limit` larger than the page size asked for, a `count` that is not the rows on
 * the page, more rows than `limit`, rows after a short page, rows on the page after `maxPages` pages (that page is always asked for, so a list
 * of exactly `maxPages` full pages ends on it; Codex review of PR #108, round 7), or a list with no row at all. Only a
 * source that cannot page (a data: URL in the tests) is the whole list in one request, a bare array or `{ data }` (its
 * rows checked the same).
 *
 * @param {string} api  TK_PUBLIC_API
 * @param {{ fetchPage?: (url: string) => Promise<unknown>, pageSize?: number, maxPages?: number }} [o]
 * @returns {Promise<object[]>} the rows, in TK's order
 */
export async function fetchAllRows(api, { fetchPage = fetchJson, pageSize = PAGE_SIZE, maxPages = MAX_PAGES } = {}) {
  let rows;
  if (!/^https?:$/.test(new URL(api).protocol)) {
    const fail = (why) => new Error(`TK page 1 (offset 0): ${why}`);
    let json;
    try { json = await fetchPage(api); } catch (e) { throw fail(e instanceof Error ? e.message : String(e)); }
    rows = pageRows(Array.isArray(json) ? json : json?.data, fail);
  } else {
    const first = await readPages(api, fetchPage, pageSize, maxPages);
    rows = first.rows;
    // Any full page: the list may go on past it (a row left before the next page was asked for), so read it again. A
    // read of two pages or more always has one (rows after a short page fail the read).
    if (first.full) {
      const again = await readPages(api, fetchPage, pageSize, maxPages);
      const ids = (list) => JSON.stringify(list.map((r) => String(r.id)));
      if (ids(again.rows) !== ids(first.rows)) {
        const pages = `${first.pages} page${first.pages === 1 ? '' : 's'}`;
        throw new Error(`TK's list changed while it was read: a second read of its ${pages} listed other rows`);
      }
      rows = again.rows;
    }
  }
  if (rows.length === 0) throw new Error("TK's list came back empty");
  return rows;
}

/**
 * The validator's rules on a listing's price that a price from TK can break (validate.mjs runs them before the build): a
 * Sakani price needs a published price above it (subsidisedPriceProblems), and a development whose unit models carry
 * prices quotes the lowest of them (modelsProblems). Codex review of PR #108, round 6: a valid `price: null` for such a
 * listing (BONA-W023 in its fixture) set the headline on request, the validator then rejected the file, and the deploy
 * stopped on a valid answer from TK, which no owner decision covers.
 */
export const priceProblems = (l) => [...subsidisedPriceProblems(l.price, l.category), ...modelsProblems(l)];

/**
 * A curated listing from TK: a BONA-NNN id with a TK reference in `sourceRef`. A WhatsApp intake listing (BONA-W###,
 * sourceRef WA-<date>-<id>) is the owner's own, not TK stock (build.mjs exempts it from the TK rule), and a listing with
 * no sourceRef has no row on TK's list to miss: neither ever comes off for being absent from TK's list.
 */
export const isFromTk = (l) => /^BONA-\d{3}$/.test(String(l?.id ?? '')) && typeof l.sourceRef === 'string'
  && l.sourceRef.trim() !== '' && !/^WA-/i.test(l.sourceRef.trim());
/** More than this share of the listings from TK absent from one read of TK's list: none comes off (notInTk). */
export const MAX_NOT_IN_TK_SHARE = 0.25;
/** validate.mjs's floors (24–80 listings, 6–9 featured), which the deploy runs next: notInTk never breaks either. */
export const MIN_LISTINGS = 24;
export const MIN_FEATURED = 6;

/**
 * The listings from TK (isFromTk) whose sourceRef is not on a full read of TK's list: { drop, warnings } (`drop` = the
 * listing objects to take off, `warnings` = lines the run prints). Owner rule 2026-09-05 (src/data/LISTING-SCHEMA.md,
 * "Publication rule"): the site shows only listings that are live in TK's list. build.mjs applies it, but the daily
 * deploy runs only this sync, which used to log such a listing ("not in API") and keep it on the site, the social
 * catalogue, the property posts and the assistant as available (audit findings bona.u28.cor.1, bona.u90.flow.2, 22 Dec
 * 2026). TK drops a row with any status but available, sold and reserved (withdrawn, rented) before it sends its list.
 * main() calls this only after fetchAllRows read the whole list: a read that fails or comes back empty exits 1 first.
 * Guards, so that a list that lost rows by mistake cannot empty the site (none fails the deploy; each says why):
 * - more than MAX_NOT_IN_TK_SHARE of the listings from TK absent at once: none comes off (HOLD);
 * - a featured listing stays while taking it off would leave fewer than MIN_FEATURED featured (WARNING);
 * - the removals would leave fewer than MIN_LISTINGS listings: none comes off (HOLD).
 * The removal is not committed (the deploy builds from this run's file), so a listing TK lists again is back on the next
 * run.
 */
export function notInTk(listings, tkIds) {
  const fromTk = listings.filter(isFromTk);
  const gone = fromTk.filter((l) => !tkIds.has(String(l.sourceRef)));
  if (!gone.length) return { drop: [], warnings: [] };
  const hold = (why) => ({ drop: [], warnings: [`sync HOLD: ${why}, so none of them is taken off the site: `
    + `${gone.map((l) => `${l.id} (${l.sourceRef})`).join(', ')}. Check TK's public list; if TK took them off, curate them off by hand (scripts/curate/build.mjs).`] });
  if (gone.length > fromTk.length * MAX_NOT_IN_TK_SHARE) {
    return hold(`${gone.length} of the ${fromTk.length} listings from TK are not in TK's list, more than a quarter at once`);
  }
  const drop = [];
  const warnings = [];
  let featured = listings.filter((l) => l.featured).length;
  for (const l of gone) {
    if (l.featured && featured <= MIN_FEATURED) {
      warnings.push(`sync WARNING: ${l.id} (${l.sourceRef}) is not in TK's list but stays on the site: it is featured, and taking it off `
        + `would leave ${featured - 1} featured listings (validate.mjs needs ${MIN_FEATURED}–9). Feature another listing; the next run then takes it off.`);
      continue;
    }
    if (l.featured) featured--;
    drop.push(l);
  }
  if (drop.length && listings.length - drop.length < MIN_LISTINGS) {
    return hold(`taking ${drop.length} off would leave ${listings.length - drop.length} listings (validate.mjs needs at least ${MIN_LISTINGS})`);
  }
  return { drop, warnings };
}

/** What a failed run prints (stderr) before it exits 1. */
const failed = (why) => `sync FAILED: ${why}. listings.json is left as it was and this run exits 1, so the deploy stops `
  + 'before it builds: the live site stays as it was until a run reads all of TK\'s list (re-run the deploy once TK answers).';

async function main() {
  let rows;
  const offsets = [];
  /** The offsets whose page had rows (the empty page that ends a read is no page of the list). */
  const withRows = new Set();
  const fetchPage = async (url) => {
    const offset = new URL(url).searchParams.get('offset');
    offsets.push(offset);
    const json = await fetchJson(url);
    if ((Array.isArray(json) ? json : json?.data)?.length) withRows.add(offset);
    return json;
  };
  try {
    rows = await fetchAllRows(API, { fetchPage });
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
  /** id -> why: plots whose cap cannot be checked at TK's price, or TK prices in another currency at or over it. */
  const heldOff = new Map();

  for (const l of listings) {
    if (!l.sourceRef) continue;
    const api = byId.get(String(l.sourceRef));
    if (!api) { missing.push(l.sourceRef); continue; }
    matched++;

    // pageRows let only TK's three statuses through; tkStatus reads STATUS_MAP's own keys only.
    const status = tkStatus(api.status);
    if (status && status !== l.status) {
      changes.push(`${l.id} status ${l.status} -> ${status}`);
      l.status = status;
    }

    // `price` first, as before; an empty one falls back to `price_text` (TK's pre-formatted label, null today), and a
    // label sent beside a price is read too (readTkPrice).
    const { parsed, shown } = readTkPrice(api, { land: isLandKind(l) });
    const priceBefore = structuredClone(l.price);
    const problemsBefore = priceProblems(l);
    const priceChanges = [];
    // The currency the price or its label names, else TK's `currency` field (readTkPrice settles the two).
    const apiCurrency = parsed ? parsed.currency : null;
    if (parsed && parsed.currencies.length > 1 && isLandKind(l)) {
      // "EUR 2,000,000 (SAR 8,100,000)", "EUR/SAR 2,000,000": the parser cannot tell which currency the figure is in,
      // so the cap cannot be checked. Fail closed for a plot; a house keeps the first currency (no cap applies).
      heldOff.set(l.id, `land: TK names more than one currency (${parsed.currencies.join(', ')}) in ${shown}, so the cap cannot be checked`);
    }
    if (parsed?.unreadable) {
      // A figure the parser cannot read in full (parsePrice: "GBP 11 000 000", "SAR 55m", "SAR -100,000"), or a plot's
      // label that does not give the same figure (readTkPrice). Codex review of PR #108, round 5: it used to read the
      // first digits, and a plot over the cap went on at that small figure. Nothing is written; a plot comes off the site
      // (the cap cannot be checked), a house keeps its price, as for a currency change.
      console.log(`sync: ${l.id} price ${shown} cannot be read in full (${parsed.unreadable}) — price left unchanged`);
      if (isLandKind(l) && !heldOff.has(l.id)) heldOff.set(l.id, `land: TK's price ${shown} cannot be read in full (${parsed.unreadable}), so the cap cannot be checked`);
    } else if (!parsed && l.price && !l.price.onRequest) {
      // TK publishes no price for this row: its words for that ("Upon Request", "Price on request"), or null, empty
      // or no figure at all. Codex reviews of PR #108: the old number used to stay, so a plot stayed on the site
      // although land without a published price is off it (isLandPublic, below), and a house went on quoting a price
      // TK no longer shows (BONA-005 at SAR 7,150,000). Now every kind is "on request", in the shape of every
      // on-request listing in the file (amount null); the plot then comes off below, a house or apartment stays on.
      priceChanges.push(`${l.id} price ${l.price.amount ?? 'null'} -> on request`);
      l.price.onRequest = true;
      l.price.amount = null;
    } else if (parsed && apiCurrency !== l.price.currency) {
      console.log(`sync: ${l.id} currency mismatch (API ${apiCurrency ?? 'none'} vs local ${l.price.currency}) — price left unchanged`);
      const hold = isLandKind(l) ? landCurrencyHold(parsed.amount, apiCurrency, l.price.period ?? null) : null;
      if (hold && !heldOff.has(l.id)) heldOff.set(l.id, hold);
    } else if (parsed) {
      if (l.price.amount !== parsed.amount) {
        priceChanges.push(`${l.id} price ${l.price.amount ?? 'null'} -> ${parsed.amount}`);
        l.price.amount = parsed.amount;
      }
    }
    if (priceChanges.length) {
      // Applied only if the validator's price rules still pass for this listing (priceProblems); a problem it already
      // had is not the sync's. Otherwise the price is left as it was, and a plot comes off (its cap cannot be checked).
      const added = priceProblems(l).filter((p) => !problemsBefore.includes(p));
      if (added.length) {
        l.price = priceBefore;
        console.log(`sync: ${priceChanges.join('; ')} not applied: the validator would reject it (${added.join('; ')}) — price left unchanged`);
        if (isLandKind(l) && !heldOff.has(l.id)) heldOff.set(l.id, `land: TK's price cannot be applied (${added.join('; ')}), so the cap cannot be checked`);
      } else {
        changes.push(...priceChanges);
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
  // advertising permission was withdrawn (rules.mjs, or a flag in the review register), for a plot
  // TK now prices in another currency at or over the cap (heldOff, landCurrencyHold above), and for a curated
  // listing the owner marked sold in listings.source.mjs while TK still lists it as available (sold.mjs).
  const withdrawals = loadRegisterWithdrawals(ROOT);
  const overCap = listings.filter((l) => heldOff.has(l.id) || !isPublishable(l, withdrawals) || !isLandPublic(l) || soldInSource(l));
  if (overCap.length) {
    for (const l of overCap) {
      const sar = sarAmount(l.price);
      const which = withdrawnAdvertising(l, withdrawals)
        ? 'advertising permission withdrawn'
        : soldInSource(l)
          ? `${soldInSource(l)} in scripts/curate/listings.source.mjs`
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

  // A listing from TK that TK no longer lists comes off too, by the listing itself (never by position: ids are
  // positional), unless a guard holds it (notInTk). The rows were all read: a failed or empty read exited 1 above.
  const gone = notInTk(listings, new Set(byId.keys()));
  for (const l of gone.drop) changes.push(`${l.id} REMOVED — not in TK's list any more (sourceRef ${l.sourceRef})`);
  if (gone.drop.length) listings = listings.filter((l) => !gone.drop.includes(l));
  for (const w of gone.warnings) {
    console.error(w);
    if (process.env.GITHUB_ACTIONS === 'true') console.log(`::warning title=TK sync::${w}`);
  }
  // In CI: a mark for the site job's Kuma message, which then says down (scripts/ci/kuma-push.mjs). The run stays green.
  if (gone.warnings.length && process.env.GITHUB_ACTIONS === 'true') fs.writeFileSync(HELD_FILE, `${gone.warnings.join('\n')}\n`);

  if (changes.length) {
    // Atomic replace: write a temp file next to the target, fsync, then rename over it.
    const tmp = `${FILE}.${process.pid}.tmp`;
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeSync(fd, JSON.stringify(listings, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, FILE);
  }
  const extra = missing.length ? `, ${missing.length} sourceRef(s) not in API: ${missing.join(' ')}` : '';
  const pages = withRows.size;
  const twice = offsets.length > new Set(offsets).size ? ' (read twice)' : '';
  console.log(`sync: ${rows.length} API rows in ${pages} page${pages === 1 ? '' : 's'}${twice}, ${matched} matched, ${changes.length} change(s)${changes.length ? ' — ' + changes.join('; ') : ''}${extra}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code)).catch((e) => {
    console.error(failed(`crashed: ${e?.message ?? e}`));
    if (e?.stack) console.error(e.stack);
    process.exit(1);
  });
}
