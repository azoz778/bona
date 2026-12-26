// Validation rules shared by the site validator (scripts/curate/validate.mjs), the site
// builder and the WhatsApp intake (services/intake/lib/{claude,listing}.mjs). One
// definition, so a listing the intake accepts can never fail the build afterwards.

import fs from 'node:fs';
import path from 'node:path';
import { FAQ_PLACEHOLDERS, isDeliveryDate, isSheetDate, MAX_SHEET_AGE_DAYS, sheetAgeDays } from '../../src/lib/units-summary.mjs';

/** Words the house voice never uses. */
export const HYPE_WORDS = ['amazing', 'stunning', 'breathtaking', 'unparalleled', "don't miss", 'dream home'];
export const HYPE = new RegExp(`\\b(${HYPE_WORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i');

/**
 * Any telephone number: Saudi mobile in international form (+9665…), Saudi local (05…),
 * or any international number (+<country code>…). Listings carry no contact details — the
 * site renders those itself — so a number in the copy is always a leak from someone else's
 * brochure.
 */
export const PHONE_RE = /(?:\+?966[\s.-]?5\d(?:[\s.-]?\d){7}|(?<![\d+])0[\s.-]?5(?:[\s.-]?\d){8}(?!\d)|\+\d{1,3}[\s.-]?\d(?:[\s.-]?\d){6,13})/;

/**
 * Other contact details that leak from a developer's brochure: Saudi unified numbers (9200 +
 * 5 digits), toll-free 800 numbers, Saudi landlines (01x + 6-7 digits), URLs, bare domains,
 * e-mail addresses and social handles. The site renders its own contact block.
 * A bare domain needs a TLD written all lower-case ("acme.com", "ACME.com") or all upper-case
 * ("ACME.COM", "Acme.COM.SA"): "3 bedrooms.Net area" is a missing space, not an address. The label
 * before the dot starts with a letter and has 2+ characters, so "Building 2.co-working" and "K.S.A"
 * are not addresses. A word glued to a lower-case TLD ("more.info", "apt.io") IS treated as one —
 * decided 2026-11-17 (curate.test.mjs): a listing never needs it, and the copy gets its space back.
 */
export const UNIFIED_NUMBER_RE = /(?<![\d+])9200(?:[\s-]?\d){5}(?!\d)/;
export const TOLL_FREE_RE = /(?<![\d+])800(?:[\s-]?\d){7}(?!\d)/;
export const LANDLINE_RE = /(?<![\d+])0[\s-]?1[1-9](?:[\s-]?\d){6,7}(?!\d)/;
export const URL_RE = /https?:\/\/|\bwww\./i;
const DOMAIN_TLDS = ['sa', 'com', 'net', 'org', 'ae', 'co', 'io', 'info', 'me'];
export const DOMAIN_RE = new RegExp(`\\b[A-Za-z][A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.(?:${[...DOMAIN_TLDS, ...DOMAIN_TLDS.map((t) => t.toUpperCase())].join('|')})\\b`);
export const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
export const HANDLE_RE = /(?<![\w@])@\w{3,}/;
export const CONTACT_RES = [UNIFIED_NUMBER_RE, TOLL_FREE_RE, LANDLINE_RE, URL_RE, DOMAIN_RE, EMAIL_RE, HANDLE_RE];

/**
 * The old brand, other agencies, and contact details. The number rules read ASCII digits only:
 * test text through forbiddenHits(), which normalises it first (asciiDigits), never directly.
 */
export const FORBIDDEN = [/\bTK\b/i, /tk[- ]?estates?/i, /tk-estates\.com/i, PHONE_RE, ...CONTACT_RES];

/**
 * Arabic-Indic (U+0660–0669) and Persian (U+06F0–06F9) digits -> ASCII, and the Arabic decimal
 * (٫ U+066B) and thousands (٬ U+066C) separators -> "." and ",". A brochure that prints its
 * number as ٠٥٥١٢٣٤٥٦٧ is the same leak as 0551234567. The Arabic comma (، U+060C) separates
 * words, not digits, and is left alone.
 */
export function asciiDigits(text) {
  return String(text ?? '').replace(/[\u0660-\u0669\u06F0-\u06F9\u066B\u066C]/g, (c) => {
    const n = c.charCodeAt(0);
    if (n === 0x066B) return '.';
    if (n === 0x066C) return ',';
    return String(n - (n >= 0x06F0 ? 0x06F0 : 0x0660));
  });
}

/**
 * What a FORBIDDEN rule finds in `text` once its digits are ASCII: one match per rule that hits
 * (empty = clean), reported as the ORIGINAL text — "٠٥٥١٢٣٤٥٦٧", not "0551234567" (asciiDigits maps
 * one character to one, so the match's place in the ASCII text is its place in the original). The
 * ONE way both the site validator and the WhatsApp intake test copy. Never throws: text that is not
 * a string (or a number, read as its digits) is clean; `rules` that is not an array means FORBIDDEN
 * (a broken call must not turn the check off), and an entry that is not a RegExp is skipped.
 * @param {string} text
 * @param {RegExp[]} [rules]  FORBIDDEN, or FORBIDDEN plus a caller's own extras
 */
export function forbiddenHits(text, rules = FORBIDDEN) {
  if (typeof text !== 'string' && typeof text !== 'number') return [];
  const original = String(text);
  const t = asciiDigits(original);
  const out = [];
  for (const re of Array.isArray(rules) ? rules : FORBIDDEN) {
    if (!(re instanceof RegExp)) continue;
    // A global or sticky rule keeps state in lastIndex; a fresh copy without those flags never does.
    const once = re.global || re.sticky ? new RegExp(re.source, re.flags.replace(/[gy]/g, '')) : re;
    const m = once.exec(t);
    if (m) out.push(original.slice(m.index, m.index + m[0].length));
  }
  return out;
}

// ---- bilingual fact lists --------------------------------------------------------------
/** Any character of the Arabic block (U+0600–U+06FF): the "is this the Arabic side" test, here and for faq / seoTitle. */
const ARABIC_SCRIPT = /[\u0600-\u06FF]/;
const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;
/**
 * `{en:[…], ar:[…]}` — equal length, non-empty strings, Arabic script in `ar`, optional caps.
 * Returns EVERY problem (empty array = fine), each naming the item index. null/undefined is fine.
 */
export function bilingualListProblems(value, field, { max = 0, maxItemLength = 0 } = {}) {
  if (value === null || value === undefined) return [];
  if (!value || typeof value !== 'object' || !Array.isArray(value.en) || !Array.isArray(value.ar)) {
    return [`${field} must be { en:[strings], ar:[strings] }`];
  }
  const out = [];
  for (const lang of ['en', 'ar']) {
    value[lang].forEach((x, i) => {
      if (!nonEmpty(x)) { out.push(`${field}.${lang}[${i}] must be a non-empty string`); return; }
      if (lang === 'ar' && !ARABIC_SCRIPT.test(x)) out.push(`${field}.ar[${i}] must be Arabic script`);
      if (maxItemLength && x.length > maxItemLength) out.push(`${field}.${lang}[${i}] is ${x.length} characters — at most ${maxItemLength}`);
    });
  }
  if (value.en.length !== value.ar.length) out.push(`${field}.en and .ar must have the same length (${value.en.length} vs ${value.ar.length})`);
  const n = Math.max(value.en.length, value.ar.length);
  if (max && n > max) out.push(`${field} has ${n} items — at most ${max}`);
  return out;
}

// ---- identifiers ---------------------------------------------------------------------
// BONA-### is a curated listing (positional, from listings.source.mjs); BONA-W### is one
// published from WhatsApp (counter in scripts/curate/inbox/_index.json). Up to 5 digits so
// the intake counter has somewhere to go.
export const LISTING_ID_RE = /^(BONA-\d{3}|BONA-W\d{3,5})$/;
export const INTAKE_ID_RE = /^BONA-W\d{3,5}$/;

// ---- site-local image paths ------------------------------------------------------------
// Exactly two shapes are served straight out of public/, and nothing else:
//   /land/map/<PLOT>.jpg                 map drawings of land (scripts/media/land-maps.mjs)
//   /listings/<slug>/<nn>.jpg            WhatsApp-intake photos (services/intake)
//   /listings/<slug>/<nn>-thumb.webp     …and their thumbnails
// Consumers must not prefix these with a CDN host.
export const LOCAL_LAND_STILL = /^\/land\/map\/[A-Za-z0-9-]+\.jpg$/;
export const LOCAL_LISTING_SRC = /^\/listings\/[a-z0-9]+(?:-[a-z0-9]+)*\/\d{2,3}\.jpg$/;
export const LOCAL_LISTING_THUMB = /^\/listings\/[a-z0-9]+(?:-[a-z0-9]+)*\/\d{2,3}-thumb\.webp$/;
// /listings/<slug>/v-<nn>.mp4          walkthrough videos added post-publish (services/intake,
// /listings/<slug>/v-<nn>-poster.jpg    lib/video.mjs) and the poster frame ffmpeg cut out of
// each one. A separate `v-` prefix from the photos' <nn>.jpg so the two numbering tracks can
// never collide.
export const LOCAL_LISTING_VIDEO = /^\/listings\/[a-z0-9]+(?:-[a-z0-9]+)*\/v-\d{2,3}\.mp4$/;
export const LOCAL_LISTING_VIDEO_POSTER = /^\/listings\/[a-z0-9]+(?:-[a-z0-9]+)*\/v-\d{2,3}-poster\.jpg$/;

/**
 * Every site-local file a listing points at, with the field that names it: each image's src and
 * thumb, each video's src and poster, each unit model's floor plan and its thumbnail. Only paths
 * served out of public/ ("/…") are listed; a remote URL or an empty value is not. ONE list for
 * build.mjs (both its loops) and validate.mjs --head, so a new kind of file cannot be stat-checked by
 * one and forgotten by the other.
 * @returns {Array<{field:string, path:string}>}
 */
export function localFilesOf(listing) {
  const l = listing && typeof listing === 'object' ? listing : {};
  const each = (v) => (Array.isArray(v) ? v : []);
  const out = [];
  const add = (field, p) => { if (typeof p === 'string' && p.startsWith('/')) out.push({ field, path: p }); };
  each(l.images).forEach((im, i) => { add(`images[${i}].src`, im?.src); add(`images[${i}].thumb`, im?.thumb); });
  each(l.videos).forEach((v, i) => { add(`videos[${i}].src`, v?.src); add(`videos[${i}].poster`, v?.poster); });
  each(l.models).forEach((m, i) => { add(`models[${i}].floorPlan.src`, m?.floorPlan?.src); add(`models[${i}].floorPlan.thumb`, m?.floorPlan?.thumb); });
  return out;
}

/**
 * One entry of `videos[]`: `{ src, poster }`. `src` is a site-local clip or a full https URL
 * (for a future non-intake source); `poster` is the site-local poster frame beside it, an
 * https URL, or null when ffmpeg could not cut one (the page then falls back to the hero
 * photo). ONE definition, shared by scripts/curate/validate.mjs and the intake's own
 * checkListing(), so the intake can never write something the site build then rejects.
 * @returns {string[]} problems (empty = good)
 */
export function videoEntryProblems(v, i) {
  const e = [];
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    return [`videos[${i}] must be { src, poster } — a bare string is the pre-2026-09-06 shape`];
  }
  if (!(LOCAL_LISTING_VIDEO.test(v.src ?? '') || /^https:\/\//.test(v.src ?? ''))) {
    e.push(`videos[${i}].src is not /listings/<slug>/v-nn.mp4 or an https URL: ${v.src}`);
  }
  if (!(v.poster === null || v.poster === undefined
        || LOCAL_LISTING_VIDEO_POSTER.test(v.poster) || /^https:\/\//.test(v.poster))) {
    e.push(`videos[${i}].poster must be null, /listings/<slug>/v-nn-poster.jpg or an https URL: ${v.poster}`);
  }
  return e;
}
export const isLocalSrc = (s) => LOCAL_LAND_STILL.test(s) || LOCAL_LISTING_SRC.test(s);

/**
 * A photo's focus point (optional): the centre of its subject as fractions of width (x) and
 * height (y) from the top-left. The site crops every photo into a wide frame and uses this as
 * the CSS object-position, so a tall façade shot keeps the building instead of the sky.
 * Written by the WhatsApp intake (2026-11-17); absent = centred, as before.
 */
export const isImageFocus = (f) => Boolean(f) && typeof f === 'object' && !Array.isArray(f)
  && [f.x, f.y].every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1);
export function imageFocusProblems(focus, i) {
  if (focus === undefined) return [];
  return isImageFocus(focus) ? [] : [`images[${i}].focus must be { x, y } with both numbers between 0 and 1`];
}

/**
 * The price for housing-subsidy (Sakani) beneficiaries (optional), printed by NHC-style
 * brochures beside the regular price ("السعر لمستفيدي الدعم" / "السعر لغير مستفيدي الدعم").
 * `amount` stays the regular price; this is the lower figure, same currency, shown as a
 * second line. Only on a sale with a published price (owner decision 2026-11-17).
 */
export function subsidisedPriceProblems(price, category) {
  const s = price?.subsidisedAmount;
  if (s === undefined) return [];
  if (!(typeof s === 'number' && Number.isFinite(s) && s > 0)) return ['price.subsidisedAmount must be a number > 0 when present'];
  const e = [];
  if (price.onRequest || !(typeof price.amount === 'number' && price.amount > 0)) e.push('price.subsidisedAmount needs a published price.amount');
  else if (s >= price.amount) e.push('price.subsidisedAmount must be lower than price.amount');
  if (category === 'rent') e.push('price.subsidisedAmount is for sales only');
  return e;
}

// ---- unit models and the project fact lists (2026-11-17) ------------------------------------
// A development brochure prints several unit models, each with its own area, rooms, floor plan and
// (often two) prices. The WhatsApp intake publishes them as `models[]`, beside three short bilingual
// fact lists (`amenities`, `nearby`, `warranties`). All four are optional. ONE rule for the intake's
// checkListing() and the site validator; it also applies the copy rules (FORBIDDEN through
// forbiddenHits, and HYPE) to every model string and list item, because a hand edit or the backfill
// never passes the intake's AI-step copy check (services/intake/lib/claude.mjs copyProblems).
//   /listings/<slug>/plan-<nn>.jpg          a model's floor plan on white (services/intake images.mjs)
//   /listings/<slug>/plan-<nn>-thumb.webp   …and its thumbnail
// <nn> is the model's 1-based position when the intake wrote it. LOCAL_LISTING_SRC does not match
// these names, so a floor plan can never stand in for a gallery photo.
export const LOCAL_PLAN_SRC = /^\/listings\/[a-z0-9]+(?:-[a-z0-9]+)*\/plan-\d{2,3}\.jpg$/;
export const LOCAL_PLAN_THUMB = /^\/listings\/[a-z0-9]+(?:-[a-z0-9]+)*\/plan-\d{2,3}-thumb\.webp$/;
/**
 * Every limit on a unit model and the fact lists, ONE set of numbers for the AI contract
 * (services/intake/lib/claude.mjs validateAiResult), this rule (modelsProblems) and the prompt that
 * states them (services/intake/lib/prompt.md, pinned by claude.test.mjs).
 */
export const MODEL_LIMITS = Object.freeze({
  maxModels: 24,             // models per listing
  nameMax: 60,               // characters, each language
  roomsMax: 12,              // items in `rooms`
  roomItemMax: 40,           // characters per room
  availabilityMax: 160,      // characters, each language
  factLists: Object.freeze({ amenities: 16, nearby: 8, warranties: 8 }), // items per list
  factItemMax: 80,           // characters per fact item
  roomCount: Object.freeze({ min: 0, max: 20 }),       // bedrooms, bathrooms (whole numbers)
  areaSqm: Object.freeze({ min: 10, max: 100000 }),
});
export const MAX_MODELS = MODEL_LIMITS.maxModels;
/** The three fact lists and how many items each may hold; every item is at most FACT_ITEM_MAX characters. */
export const FACT_LISTS = MODEL_LIMITS.factLists;
export const FACT_ITEM_MAX = MODEL_LIMITS.factItemMax;
/** Every field a published model may carry. Anything else — the AI's internal `evidence` above all — is refused. */
export const MODEL_FIELDS = Object.freeze(['name', 'bedrooms', 'bathrooms', 'areaSqm', 'rooms', 'availability', 'price', 'subsidisedPrice', 'floorPlan']);

/** A price figure: a positive finite number. The ONE definition (services/intake/lib/model-prices.mjs imports it). */
export const isFigure = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const absent = (v) => v === null || v === undefined;
const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('en-US') : String(n));
/** The <slug> of a site-local /listings/<slug>/… path. */
const slugOfPath = (p) => /^\/listings\/([^/]+)\//.exec(p)?.[1] ?? null;

/** The copy rules for one string, worded as validate.mjs words them for the rest of the listing. */
function copyRuleHits(label, s) {
  if (!nonEmpty(s)) return [];
  const out = forbiddenHits(s).map((hit) => `${label} mentions a contact detail or another brand: ${hit}`);
  const hype = s.match(HYPE);
  if (hype) out.push(`${label} uses hype wording: "${hype[0]}"`);
  return out;
}

/**
 * Is a listing's headline its cheapest unit model, "from"? Only for a whole development sold as unit
 * models: a `project`, no specific `unit`, and at least two unit models. A single property with one
 * "model" — or per-floor rows — keeps its own headline, checked like any other price: it must never
 * become "From SAR …". The ONE rule for the pipeline (which aligns the headline) and the validator.
 */
export function headlineFollowsModels(listing) {
  const l = listing && typeof listing === 'object' ? listing : {};
  return !absent(l.project) && absent(l.unit) && Array.isArray(l.models) && l.models.length >= 2;
}

/** `{ en, ar }`: both non-empty, Arabic script in `ar`, each at most `max` characters. */
function bilingualTextProblems(v, field, max) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || !nonEmpty(v.en) || !nonEmpty(v.ar) || !ARABIC_SCRIPT.test(v.ar)) {
    return [`${field} must be { en, ar } (ar in Arabic script)`];
  }
  return ['en', 'ar'].filter((k) => v[k].length > max).map((k) => `${field}.${k} is ${v[k].length} characters — at most ${max}`);
}

/**
 * `models`, `amenities`, `nearby` and `warranties` of a listing (limits: MODEL_LIMITS). Each model: a
 * bilingual name (≤ 60), bedrooms/bathrooms null or 0–20, areaSqm null or 10–100000, rooms a bilingual
 * list (≤ 12 × 40), availability null or bilingual (≤ 160), price/subsidisedPrice null or > 0 with the
 * Sakani price below the model's own price (sales only), floorPlan null or `{ src, thumb }` in this
 * listing's own folder, the thumb the one of its own plan (plan-NN.jpg -> plan-NN-thumb.webp), each
 * plan and thumb used once, and no other field. The headline of a whole development is its cheapest model,
 * "from" (services/intake/lib/model-prices.mjs alignHeadline, applied by the pipeline), so the From
 * figure and the table never disagree: whenever a model has a price, `price.amount` is the lowest one,
 * `price.from` is true, and `price.subsidisedAmount` is the lowest model Sakani price when that is below
 * the amount, else absent. Only a whole development (headlineFollowsModels): a single property — one
 * "model", or a villa whose brochure prints a row per floor — and one specific unit keep their own price,
 * and the pipeline never aligns them.
 * @returns {string[]} problems (empty = good)
 */
export function modelsProblems(listing) {
  const l = listing && typeof listing === 'object' ? listing : {};
  const out = [];
  const prices = [];
  const subs = [];
  if (!absent(l.models)) {
    if (!Array.isArray(l.models)) out.push('models must be an array of unit models when present');
    else {
      const L = MODEL_LIMITS;
      if (l.models.length > L.maxModels) out.push(`models has ${l.models.length} entries — at most ${L.maxModels}`);
      const plans = new Set();
      l.models.forEach((m, i) => {
        const at = `models[${i}]`;
        if (!m || typeof m !== 'object' || Array.isArray(m)) { out.push(`${at} must be an object`); return; }
        for (const k of Object.keys(m)) if (!MODEL_FIELDS.includes(k)) out.push(`${at} has an unknown field "${k}"`);
        out.push(...bilingualTextProblems(m.name, `${at}.name`, L.nameMax));
        const { min: rMin, max: rMax } = L.roomCount;
        for (const k of ['bedrooms', 'bathrooms']) {
          if (!absent(m[k]) && !(Number.isInteger(m[k]) && m[k] >= rMin && m[k] <= rMax)) out.push(`${at}.${k} must be null or a whole number ${rMin}–${rMax}`);
        }
        const { min: aMin, max: aMax } = L.areaSqm;
        if (!absent(m.areaSqm) && !(typeof m.areaSqm === 'number' && Number.isFinite(m.areaSqm) && m.areaSqm >= aMin && m.areaSqm <= aMax)) {
          out.push(`${at}.areaSqm must be null or a number between ${aMin} and ${aMax}`);
        }
        out.push(...bilingualListProblems(m.rooms, `${at}.rooms`, { max: L.roomsMax, maxItemLength: L.roomItemMax }));
        if (!absent(m.availability)) out.push(...bilingualTextProblems(m.availability, `${at}.availability`, L.availabilityMax));

        if (!absent(m.price) && !isFigure(m.price)) out.push(`${at}.price must be null or a number above 0`);
        if (!absent(m.subsidisedPrice)) {
          if (!isFigure(m.subsidisedPrice)) out.push(`${at}.subsidisedPrice must be null or a number above 0`);
          else if (!isFigure(m.price)) out.push(`${at}.subsidisedPrice needs the model's regular price`);
          else if (m.subsidisedPrice >= m.price) out.push(`${at}.subsidisedPrice must be lower than its price`);
          if (l.category === 'rent') out.push(`${at}.subsidisedPrice is for sales only`);
        }
        if (isFigure(m.price)) prices.push(m.price);
        // Only a Sakani price valid against its own model's price counts for the headline (as in
        // alignHeadline): an invalid one is reported above, once, not again as a headline mismatch.
        if (isFigure(m.price) && isFigure(m.subsidisedPrice) && m.subsidisedPrice < m.price) subs.push(m.subsidisedPrice);

        if (!absent(m.floorPlan)) {
          const fp = m.floorPlan;
          if (!fp || typeof fp !== 'object' || Array.isArray(fp)) out.push(`${at}.floorPlan must be null or { src, thumb }`);
          else {
            for (const k of Object.keys(fp)) if (!['src', 'thumb'].includes(k)) out.push(`${at}.floorPlan has an unknown field "${k}"`);
            for (const [k, re, shape] of [['src', LOCAL_PLAN_SRC, 'plan-nn.jpg'], ['thumb', LOCAL_PLAN_THUMB, 'plan-nn-thumb.webp']]) {
              if (!(typeof fp[k] === 'string' && re.test(fp[k]) && slugOfPath(fp[k]) === l.slug)) {
                out.push(`${at}.floorPlan.${k} is not /listings/${l.slug}/${shape}: ${fp[k]}`);
              }
            }
            if (LOCAL_PLAN_SRC.test(fp.src ?? '') && LOCAL_PLAN_THUMB.test(fp.thumb ?? '')) {
              const own = fp.src.replace(/\.jpg$/, '-thumb.webp');
              if (fp.thumb !== own) out.push(`${at}.floorPlan.thumb ${fp.thumb} is not the thumbnail of ${fp.src} (${own})`);
            }
            const files = [fp.src, fp.thumb].filter((f) => typeof f === 'string');
            const taken = files.find((f) => plans.has(f));
            if (taken) out.push(`${at}.floorPlan ${taken} is already used by another model`);
            for (const f of files) plans.add(f);
          }
        }

        for (const lang of ['en', 'ar']) {
          out.push(...copyRuleHits(`${at}.name.${lang}`, m.name?.[lang]), ...copyRuleHits(`${at}.availability.${lang}`, m.availability?.[lang]));
          (Array.isArray(m.rooms?.[lang]) ? m.rooms[lang] : []).forEach((x, j) => out.push(...copyRuleHits(`${at}.rooms.${lang}[${j}]`, x)));
        }
      });
    }
  }

  if (prices.length && headlineFollowsModels(l)) {
    const p = l.price && typeof l.price === 'object' ? l.price : {};
    const low = Math.min(...prices);
    if (p.onRequest || p.amount !== low) {
      out.push(`price.amount must be the lowest unit-model price (${fmt(low)}) when the models carry prices, not ${p.onRequest ? 'on request' : absent(p.amount) ? 'absent' : fmt(p.amount)}`);
    }
    if (p.from !== true) out.push('price.from must be true when the headline is the lowest unit-model price');
    // A rental's headline never has a Sakani price at all (subsidisedPriceProblems); nothing to align.
    if (l.category !== 'rent') {
      const lowSub = subs.length ? Math.min(...subs) : null;
      if (lowSub !== null && lowSub < low) {
        if (p.subsidisedAmount !== lowSub) {
          out.push(`price.subsidisedAmount must be the lowest unit-model Sakani price (${fmt(lowSub)}), not ${absent(p.subsidisedAmount) ? 'absent' : fmt(p.subsidisedAmount)}`);
        }
      } else if (!absent(p.subsidisedAmount)) {
        out.push(`price.subsidisedAmount must be absent: ${lowSub === null
          ? 'no unit model has a Sakani price'
          : `the lowest unit-model Sakani price (${fmt(lowSub)}) is not below the lowest price (${fmt(low)})`}`);
      }
    }
  }

  for (const [k, max] of Object.entries(MODEL_LIMITS.factLists)) {
    out.push(...bilingualListProblems(l[k], k, { max, maxItemLength: MODEL_LIMITS.factItemMax }));
    for (const lang of ['en', 'ar']) (Array.isArray(l[k]?.[lang]) ? l[k][lang] : []).forEach((x, j) => out.push(...copyRuleHits(`${k}.${lang}[${j}]`, x)));
  }
  return out;
}

// ---- withholding listings from the public site --------------------------------------
// Two separate owner rules, deliberately not merged:
//   land   — a SAR 50,000,000 cap (2026-09-06, in build.mjs): exact plot locations are
//            gated in TK's register, so the cap stands as a standing rule.
//   houses — a NAMED LIST (below): specific homes the owner took down, one decision each.
// A withheld listing is excluded ENTIRELY by scripts/curate/build.mjs — it gets no
// listings.json entry, so no page, card, sitemap entry or OG image can leak it. Enquiries
// are how those homes are shared.

/** Approximate SAR rates, for comparing prices against a cap. Mirrors src/lib/listings.ts. */
export const SAR_RATE = { SAR: 1, AED: 1.02, USD: 3.75, EUR: 4.05, GBP: 4.75, OMR: 9.75 };

/**
 * A listing's asking price in SAR, or null when there is no number to compare.
 *
 * Null is the important case: a price of "on request" is unknown, not cheap and not dear.
 * Every caller must decide for itself what to do with an unknown, and none may treat it as
 * zero. Monthly rents are annualised so a cap means the same thing for them.
 */
export function sarAmount(price) {
  // `onRequest` is the owner's word that no price is published. A number may still sit in
  // `amount` beside it — buildListing's `price.amount = price.amount ?? null` never clears
  // one — but it is not a price we may act on, so the answer is "unknown", not that figure.
  if (price?.onRequest) return null;
  const amount = price?.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return null;
  const rate = SAR_RATE[price.currency];
  // Never fall back to 1: treating an unknown currency as SAR would under-count a price by
  // up to ~12x and publish a home the cap exists to hide. Fail loudly instead.
  if (!rate) throw new Error(`sarAmount: unknown currency "${price.currency}" (known: ${Object.keys(SAR_RATE).join(', ')})`);
  const annual = price.period === 'month' ? amount * 12 : amount;
  return annual * rate;
}

/**
 * Listings the owner has taken off the public site. Shared on enquiry instead.
 *
 * This began (2026-09-08) as a price cap — houses over SAR 10,000,000 — but the owner's
 * intent was to take these two homes down ONCE, not to install a standing rule. Corrected
 * the same day. A permanent cap is the wrong instrument for a luxury brand: it would
 * silently suppress the most valuable stock forever, including any brochure the WhatsApp
 * intake publishes months from now, and the reason would be long forgotten by then. Naming
 * the listings keeps each decision explicit, reversible, and visible in review.
 *
 * To publish one again, delete its id here.
 *
 * To withhold another, it matters where the listing came from. A curated BONA-### is TK
 * stock and owns nothing in this repo, so naming it here is the whole takedown. A BONA-W###
 * came from the WhatsApp intake, which committed its photos and brochure.pdf under
 * public/listings/<slug>/ — paths GitHub Pages serves directly — so naming it here would
 * hide the page and leave the brochure downloadable. Send `remove BONA-W###` in the group
 * instead; that deletes the files. build.mjs refuses to build if the two are confused.
 *
 * A listing whose developer WITHDREW permission to advertise it is not withheld but withdrawn
 * (WITHDRAWN_ADVERTISING below): a full takedown, off the site and off every social channel.
 */
export const WITHHELD_LISTINGS = new Set(['BONA-002', 'BONA-028']);

// ---- withdrawn advertising -----------------------------------------------------------------
// A developer can withdraw the permission to advertise a project. That is not a hidden page: it
// is a FULL takedown — off src/data/listings.json and so every page, index, sitemap, feed and
// llms.txt; its photos and brochure deleted from public/listings/<slug>/ (Pages serves those
// paths directly); off every social channel's candidate list; and no route may bring it back —
// not the deploy's TK sync, not a WhatsApp `show`/`brochure`/`video`, not the same brochure (or a
// re-export of it) sent to the intake again, not the approve script.
//
// Two places say a listing is withdrawn, and every route reads both:
//   1. WITHDRAWN_ADVERTISING here — permanent records, matched by id, slug, the brochure's SHA-256
//      and the project's NAME, so a re-import under a fresh BONA-W id is still caught;
//   2. a `withdrawnAdvertising` flag on the listing's marketing/daily/property-reviews.json entry
//      (status "withdrawn", the review's photos removed): registerWithdrawals() /
//      loadRegisterWithdrawals(). The flag may carry `slug`, `names` and `pdfSha256` too.
// Putting one back needs an explicit owner decision that the developer's permission is renewed:
// delete the record here AND the register flag, then re-review it like a new listing.

/**
 * Permanent advertising withdrawals. `names` are matched as whole words, ignoring case, Arabic
 * alef forms and diacritics, in the title, the project name and the slug.
 */
export const WITHDRAWN_ADVERTISING = Object.freeze([
  Object.freeze({
    id: 'BONA-W009',
    slug: 'elvira-murjan-townhouses-in-al-murjan',
    pdfSha256: '7f6e4e4a4410e714fd9d717e1cad53dcd40fa4ddad0293de6a0f01cae5d403ea',
    names: Object.freeze(['Elvira', 'إلفيرا']),
    requestedBy: 'Tarek',
    withdrawnAt: '2026-10-20T18:00:00.000Z',
    reason: 'the developer does not permit advertising Elvira Murjan',
  }),
  // A duplicate, not a developer's withdrawal: W028 is the same project as W021 (same developer,
  // same from-price). The owner kept W021 (22 Dec 2026). So this record has NO `names`: W021 is also
  // "The River", and a name match would take W021 down with W028. id, slug and the brochure's
  // SHA-256 catch W028 and a re-send of its file, and nothing else.
  Object.freeze({
    id: 'BONA-W028',
    slug: 'the-river-al-salamah',
    pdfSha256: '3473fbe297e813d6324dd916770ed282cf5f4a483fc59a7b852d7d892280bf0f',
    names: Object.freeze([]),
    requestedBy: 'owner',
    withdrawnAt: '2026-12-21T22:13:00.000Z',
    reason: 'duplicate of BONA-W021, the owner kept W021',
  }),
]);

/** Where the review register lives, relative to the repository root. */
export const REVIEW_REGISTER = 'marketing/daily/property-reviews.json';

/** Lower-case words separated by single spaces, padded with one space each side for whole-word search. */
const foldWords = (v) => ` ${String(v ?? '').normalize('NFKC').toLowerCase()
  .replace(/[ً-ٰٟـ]/g, '')            // Arabic diacritics, dagger alef, tatweel
  .replace(/[آأإٱ]/g, 'ا')         // آ أ إ ٱ → ا
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/**
 * The withdrawal records flagged in a review register (`{ [id]: review }`). An entry counts when it
 * carries a `withdrawnAdvertising` object or has status "withdrawn" — either one is enough.
 */
export function registerWithdrawals(register) {
  if (!register || typeof register !== 'object') return [];
  return Object.entries(register)
    .filter(([, r]) => r && (r.withdrawnAdvertising || r.status === 'withdrawn'))
    .map(([id, r]) => {
      const f = r.withdrawnAdvertising && typeof r.withdrawnAdvertising === 'object' ? r.withdrawnAdvertising : {};
      return Object.freeze({
        id, slug: f.slug ?? null, pdfSha256: f.pdfSha256 ?? null, names: Object.freeze([...(f.names ?? [])]),
        requestedBy: f.requestedBy ?? null, withdrawnAt: f.at ?? null, reason: f.reason ?? 'flagged in the review register',
      });
    });
}

/**
 * registerWithdrawals() of the register in this repository checkout. No register file means no
 * flags; a register that cannot be read or parsed THROWS — a takedown never fails open.
 */
export function loadRegisterWithdrawals(root) {
  let raw;
  try {
    raw = fs.readFileSync(path.join(root, REVIEW_REGISTER), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return registerWithdrawals(JSON.parse(raw));
}

/**
 * The withdrawal record this listing falls under, or null. Checks WITHDRAWN_ADVERTISING and any
 * `extra` records (registerWithdrawals()). A listing matches by id, by slug, by the SHA-256 of the
 * brochure it was published from (`_intake.pdfSha256`), or by a name in its title, project name
 * or slug.
 */
export function withdrawnAdvertising(l, extra = []) {
  if (!l || typeof l !== 'object') return null;
  const id = String(l.id ?? '').toUpperCase();
  const sha = l._intake?.pdfSha256 ?? null;
  const words = [l.title?.en, l.title?.ar, l.project?.name?.en, l.project?.name?.ar, l.slug].map(foldWords);
  return [...WITHDRAWN_ADVERTISING, ...extra].find((w) =>
    (w.id && id === String(w.id).toUpperCase())
    || (w.slug && l.slug === w.slug)
    || (w.pdfSha256 && sha === w.pdfSha256)
    || namedIn(w, words)) ?? null;
}

/** Does one of `w`'s names occur, as whole words, in one of the folded texts? */
function namedIn(w, folded) {
  return (w.names ?? []).some((name) => {
    const n = foldWords(name);
    return n.trim() !== '' && folded.some((t) => t.includes(n));
  });
}

/**
 * The withdrawal record whose NAME occurs in any of `texts`, or null — the same whole-word, any-case,
 * any-alef match as withdrawnAdvertising(), over free text instead of a listing's fields: a brochure's
 * text layer, its PDF metadata, the file name it was sent under, the copy a model wrote about it.
 * Anything that is not a string is skipped. A re-exported brochure has new bytes, and a model can
 * title it generically and leave `project` empty; what the document itself says still names it.
 */
export function withdrawnNamedIn(texts, extra = []) {
  const folded = (Array.isArray(texts) ? texts : [texts]).filter((t) => typeof t === 'string' && t.trim() !== '').map(foldWords);
  if (!folded.length) return null;
  return [...WITHDRAWN_ADVERTISING, ...extra].find((w) => namedIn(w, folded)) ?? null;
}

/** Where the WhatsApp intake keeps its listing records, relative to the repository root. */
export const INTAKE_INBOX = 'scripts/curate/inbox';

/**
 * The intake records in this checkout that a withdrawal catches (WITHDRAWN_ADVERTISING plus `extra`),
 * as `{ id, slug, withdrawal }`. A re-import caught by NAME under a fresh slug, or a listing withdrawn
 * by a register flag that carries no slug, is tied to its public/listings/<slug>/ files only by its
 * inbox record — so this is what a check for leftover public files reads. No inbox directory means
 * none; a record that cannot be read or parsed THROWS: it could be a withdrawn listing, and a takedown
 * never fails open.
 */
export function withdrawnInboxListings(root, extra = []) {
  const dir = path.join(root, INTAKE_INBOX);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const name of names.filter((n) => n.endsWith('.json') && n !== '_index.json').sort()) {
    let l;
    try {
      l = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    } catch (err) {
      throw new Error(`${INTAKE_INBOX}/${name} cannot be read (${err.message}) — it could be a withdrawn listing`);
    }
    const withdrawal = withdrawnAdvertising(l, extra);
    if (withdrawal) out.push({ id: l.id ?? name, slug: typeof l.slug === 'string' ? l.slug : null, withdrawal });
  }
  return out;
}

/** One line, for a WhatsApp reply, a build error or a refused approval. */
export const withdrawnNotice = (w) => `marketing permission withdrawn for ${w.id}${w.withdrawnAt ? ` on ${String(w.withdrawnAt).slice(0, 10)}` : ''} (${w.reason}) — not advertised again without a new explicit owner approval`;

/**
 * May this listing be published on the public site? Not when the owner withheld it, and not when
 * its advertising was withdrawn — pass loadRegisterWithdrawals(ROOT) as `withdrawals` so the review
 * register's flags count as well as the permanent records.
 */
export function isPublishable(l, withdrawals = []) {
  return !WITHHELD_LISTINGS.has(l?.id) && !withdrawnAdvertising(l, withdrawals);
}

/**
 * Owner decision 2026-09-06: land plots publish only under SAR 50,000,000. Plots at or above
 * stay off-market — their exact locations are gated in TK's land register — and the Land
 * page carries a CTA for enquiries instead.
 */
export const LAND_PRICE_CAP = 50_000_000;

/** A land listing: by `kind` (the built form) or by `type` (curated/intake rows before build). */
export const isLandKind = (l) => l?.kind === 'land' || ['land', 'plot'].includes(String(l?.type ?? '').toLowerCase());

/**
 * May this listing be published, as far as the LAND cap is concerned?
 *
 * ONE rule for the three routes that write listings.json: build.mjs, the daily deploy's
 * sync-listings.mjs (which updates prices in place and never rebuilds) and validate.mjs (the
 * last gate before deploy). Codex review 2026-09-08: while the cap lived only in build.mjs, a
 * plot whose TK price crossed the line was republished by the next scheduled deploy.
 *
 * Unlike a house, a plot with NO published price is not kept: every public plot comes from
 * the hand-curated land pool with its figure, so an unknown price on land means off-market —
 * exactly what the cap protects. Compared in SAR equivalent like the house cap.
 */
export function isLandPublic(l) {
  if (!isLandKind(l)) return true;
  const sar = sarAmount(l.price);
  return sar !== null && sar < LAND_PRICE_CAP;
}

/** Every file under public/land/, however deep, as posix paths relative to it: "map/LND-004.jpg". */
export function landFilesIn(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory()
    ? landFilesIn(path.join(dir, e.name)).map((f) => `${e.name}/${f}`) : [e.name])).sort();
}

/**
 * Owner decision 2026-12-06 ("Remove going forward"): a plot the land cap keeps off the site keeps its
 * exact pin and the pictures centred on it out of this PUBLIC repo as well. Leaving them out of
 * listings.json was not enough: anyone could read the pin in scripts/curate/listings.source.mjs, and
 * Pages serves every file under public/land/ whether a page links it or not. Their
 * exact locations stay in the owner's private data (src/data/LISTING-SCHEMA.md, "Land over the cap").
 *
 * Returns one line per problem (empty = nothing leaks):
 *   - a land listing failing isLandPublic() that carries a `map`, or names a /land/ still;
 *   - a file under public/land/ that no land listing UNDER the cap names (an orphan is served all the same).
 *
 * @param {object}   input
 * @param {object[]} input.listings  every committed listing that could be land, in any shape: curated
 *   LISTINGS entries (stills as `{ local }`), scripts/curate/inbox/*.json — hidden and withdrawn ones
 *   too, they are committed all the same — (images as `{ src }`) and built listings (`kind: 'land'`).
 * @param {string[]} input.landFiles the files under public/land/ (landFilesIn).
 * @returns {string[]}
 */
export function overCapLandLeaks({ listings = [], landFiles = [] } = {}) {
  const STILL = '/land/';
  const stillsOf = (l) => (Array.isArray(l?.images) ? l.images : [])
    .map((e) => (e && typeof e === 'object' && !Array.isArray(e) ? (e.local ?? e.src) : null))
    .filter((s) => typeof s === 'string' && s.startsWith(STILL));
  const problems = [];
  const named = new Set();
  for (const l of listings) {
    if (!isLandKind(l)) continue;
    if (isLandPublic(l)) {
      for (const s of stillsOf(l)) named.add(s.slice(STILL.length));
      continue;
    }
    const who = [l.id, l.sourceRef].filter(Boolean).join(' / ') || l.slug || '(unnamed plot)';
    if (l.map !== null && l.map !== undefined) {
      problems.push(`${who}: over the land cap, so its exact pin may not be committed — set \`map: null\` (the pin stays in the owner's private data)`);
    }
    for (const s of stillsOf(l)) {
      problems.push(`${who}: over the land cap, so its picture ${s} may not be committed — drop it from \`images\` and delete public${s}`);
    }
  }
  for (const f of landFiles) {
    if (!named.has(f)) problems.push(`public/land/${f}: no land listing under the cap names this picture, and Pages serves it to anyone — delete it (an over-cap plot's place stays in the owner's private data)`);
  }
  return problems;
}

// ---- REGA advertising licence ------------------------------------------------------------
// `licence: { adNumber, adExpiry, wafiNumber, escrowAccount } | null` — the advertisement
// licence REGA issues per listing on the FAL platform, and the Wafi licence / escrow account
// for an off-plan project. ONE definition, shared by scripts/curate/validate.mjs and the
// intake's own checkListing() + `licence`/`wafi` commands, so a number the owner records from
// WhatsApp can never fail the site build afterwards.
export const LICENCE_FIELDS = ['adNumber', 'adExpiry', 'wafiNumber', 'escrowAccount'];

/**
 * The shape of a licence number as REGA prints it: digits, letters, `/` and `-`.
 * The lookahead is what earns the `-` and `/` their place: they are in the alphabet because
 * REGA prints them, but a "number" made of nothing else is punctuation, and it would go onto
 * a page as a compliance line. At least one digit or letter is required.
 */
export const LICENCE_NUMBER_RE = /^(?=.*[A-Za-z0-9])[A-Za-z0-9/-]{4,32}$/;

/**
 * A REAL calendar date in YYYY-MM-DD — `2027-02-31` is not one.
 *
 * Deliberately not `Date.parse`: V8 ROLLS OVER an out-of-range day in a date-only ISO string
 * (`Date.parse('2027-02-31')` answers the 3rd of March, not NaN), so the obvious check would
 * have published an expiry the owner never typed. The components are compared back instead.
 */
export function isCalendarDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * The licence block of a listing. `null`/absent is always fine — whether a listing actually
 * NEEDS a licence is the owner's call (docs/checklists/rega-ad-licences.md), not a build rule.
 * @returns {string[]} problems (empty = good)
 */
export function licenceProblems(lc) {
  if (lc === null || lc === undefined) return [];
  if (!lc || typeof lc !== 'object' || Array.isArray(lc)) {
    return ['licence must be null or { adNumber, adExpiry, wafiNumber, escrowAccount }'];
  }
  const e = [];
  for (const k of Object.keys(lc)) if (!LICENCE_FIELDS.includes(k)) e.push(`licence has an unknown field "${k}"`);
  for (const k of LICENCE_FIELDS) {
    const v = lc[k];
    if (!(v === null || v === undefined || (typeof v === 'string' && v.trim().length > 0 && v.length <= 64))) {
      e.push(`licence.${k} must be null or a non-empty string of at most 64 characters`);
    }
  }
  if (typeof lc.adExpiry === 'string' && !isCalendarDate(lc.adExpiry)) e.push(`licence.adExpiry must be YYYY-MM-DD, got ${lc.adExpiry}`);
  if (typeof lc.adExpiry === 'string' && !lc.adNumber) e.push('licence.adExpiry without licence.adNumber');
  return e;
}

// ---- Optional listing fields for project pages (2026-10-02, SEO audit rec. 1) --------------------
// faq / seoTitle / projectFacts are optional on any listing; when present both languages are required,
// because the page renders whichever locale it is building and a blank half would ship silently.
// "Arabic" = ARABIC_SCRIPT, the one Arabic-block test in this file (bilingual fact lists, above).

export function faqProblems(faq) {
  if (faq === undefined || faq === null) return [];
  if (!Array.isArray(faq) || faq.length < 3 || faq.length > 8) return ['faq must be an array of 3–8 items'];
  const out = []; const seen = new Set();
  faq.forEach((it, i) => {
    const at = `faq[${i}]`;
    if (!it || typeof it !== 'object' || Array.isArray(it)) { out.push(`${at} must be an object`); return; }
    for (const lang of ['en', 'ar']) if (/[{}]/.test(String(it.q?.[lang] ?? ''))) out.push(`${at}.q.${lang} may not contain { } — only answers take sheet placeholders`);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(it?.id ?? '')) out.push(`${at}.id must be lowercase-hyphenated`);
    else if (seen.has(it.id)) out.push(`${at}.id "${it.id}" is a duplicate`);
    seen.add(it?.id);
    if (!nonEmpty(it?.q?.en)) out.push(`${at}.q.en required`);
    if (!nonEmpty(it?.q?.ar) || !ARABIC_SCRIPT.test(it.q.ar)) out.push(`${at}.q.ar required (Arabic)`);
    for (const lang of ['en', 'ar']) {
      const a = it?.a?.[lang];
      if (!Array.isArray(a) || !a.length || !a.every(nonEmpty)) out.push(`${at}.a.${lang} must be a non-empty array of paragraphs`);
      else if (lang === 'ar' && !a.every((p) => ARABIC_SCRIPT.test(p))) out.push(`${at}.a.ar must be Arabic`);
      for (const p of Array.isArray(a) ? a : []) {
        for (const [, k] of String(p).matchAll(/\{([^{}]*)\}/g)) if (!FAQ_PLACEHOLDERS.includes(k)) out.push(`${at}.a.${lang} uses unknown placeholder {${k}} (allowed: ${FAQ_PLACEHOLDERS.join(', ')})`);
        if (/[{}]/.test(String(p).replace(/\{[^{}]*\}/g, ''))) out.push(`${at}.a.${lang} has an unbalanced { or }`);
      }
    }
  });
  return out;
}

/**
 * photoNote: set only when the owner has confirmed the photos show something other than the listing itself
 * (for example the developer's completed sister project). One sentence per language; it is shown under the
 * gallery, appended to every image label, and opens the daily post's caption.
 */
const letters = (s, re) => (typeof s === 'string' ? s.match(re) ?? [] : []).length;
/** Arabic letters proper: not the block's punctuation (،), digits (١) or tatweel (ـ, U+0640), which say nothing. */
const AR_LETTER_RE = /[\u0621-\u063A\u0641-\u064A\u0671-\u06D3]/g; // global: used with .match() only
const EN_LETTER_RE = /[A-Za-z]/g;
export function photoNoteProblems(n) {
  if (n === undefined || n === null) return [];
  if (typeof n !== 'object' || Array.isArray(n)) return ['photoNote must be { en, ar }'];
  const out = [];
  if (!nonEmpty(n.en) || letters(n.en, EN_LETTER_RE) < 3) out.push('photoNote.en required (English)');
  if (!nonEmpty(n.ar) || letters(n.ar, AR_LETTER_RE) < 3) out.push('photoNote.ar required (Arabic)');
  for (const lang of ['en', 'ar']) if (nonEmpty(n[lang]) && n[lang].length > 140) out.push(`photoNote.${lang} is ${n[lang].length} characters, keep it to one sentence of at most 140`);
  return out;
}

export function seoTitleProblems(t) {
  if (t === undefined || t === null) return [];
  if (typeof t !== 'object' || Array.isArray(t)) return ['seoTitle must be { en, ar }'];
  const out = [];
  if (!nonEmpty(t.en)) out.push('seoTitle.en required');
  if (!nonEmpty(t.ar) || !ARABIC_SCRIPT.test(t.ar)) out.push('seoTitle.ar required (Arabic)');
  for (const lang of ['en', 'ar']) if (nonEmpty(t[lang]) && t[lang].length > 70) out.push(`seoTitle.${lang} is ${t[lang].length} characters, keep it to 70 (the brand is appended)`);
  return out;
}

export function projectFactsProblems(f) {
  if (f === undefined || f === null) return [];
  if (typeof f !== 'object' || Array.isArray(f)) return ['projectFacts must be an object'];
  const out = [];
  for (const k of Object.keys(f)) if (!['totalUnits', 'buildings'].includes(k)) out.push(`projectFacts.${k} is unknown`);
  for (const k of ['totalUnits', 'buildings']) if (k in f && !(Number.isInteger(f[k]) && f[k] > 0)) out.push(`projectFacts.${k} must be a positive integer`);
  return out;
}

/** Warnings (never errors) about a developer unit sheet. An old sheet stays on the site with its date
    (owner decision 2026-10-02); these only say it is time for a fresh one. Failing the validator here would
    block every deploy and every WhatsApp-intake command (sold, hide, price) as well. */
export function unitsSheetProblems(record, now = new Date()) {
  if (!isSheetDate(record?.updated)) return [`units.json sheet for ${record?.listingId} has no real YYYY-MM-DD date, so the site does not show it`];
  const age = sheetAgeDays(record.updated, now);
  if (age < 0) return [`units.json sheet for ${record.listingId} is dated in the future (${record.updated}), so the site does not show it`];
  if (age > MAX_SHEET_AGE_DAYS) return [`units.json sheet for ${record.listingId} is ${age} days old (over ${MAX_SHEET_AGE_DAYS}): still shown with its date, ask the owner for a fresh developer sheet`];
  if (record.delivery != null && !isDeliveryDate(record.delivery)) return [`units.json sheet for ${record.listingId} has an impossible delivery "${record.delivery}", so the handover date is not shown`];
  if (age > MAX_SHEET_AGE_DAYS - 15) return [`units.json sheet for ${record.listingId} is ${age} days old: nearly ${MAX_SHEET_AGE_DAYS}, ask the owner for a fresh developer sheet`];
  return [];
}
