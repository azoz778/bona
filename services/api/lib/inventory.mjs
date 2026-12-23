/**
 * Inventory: read `src/data/listings.json` from a repo checkout, search it, and turn
 * a listing into the compact `Card` the concierge widget renders.
 *
 * The file is generated (`scripts/curate/build.mjs`), so the service only ever reads
 * it. Price formatting mirrors `src/lib/i18n.ts` exactly — Western digits in both
 * locales, "Price on request" / "السعر عند الطلب" when there is no printed price.
 * Bona never estimates a price (TAQEEM), so an absent amount stays absent.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyPublished } from './published-listings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** `services/api/lib` → repo root of this worktree. */
export const WORKTREE_LISTINGS = path.resolve(HERE, '../../../src/data/listings.json');

export const RELOAD_MS = 10 * 60 * 1000;
/** How often the file's mtime may be checked — one cheap stat, at most twice a minute. */
export const STAT_MS = 30 * 1000;

/* ------------------------------------------------------------------ */
/* Locale helpers (mirrors of src/lib/i18n.ts + src/lib/listings.ts)    */
/* ------------------------------------------------------------------ */

const CURRENCY = {
  SAR: { en: 'SAR', ar: 'ر.س' },
  AED: { en: 'AED', ar: 'د.إ' },
  EUR: { en: '€', ar: '€' },
  USD: { en: '$', ar: '$' },
  OMR: { en: 'OMR', ar: 'ر.ع' },
};

/** Approximate SAR rates used ONLY for range filtering and sorting — never displayed. */
const SAR_RATE = { SAR: 1, AED: 1.02, USD: 3.75, EUR: 4.05, GBP: 4.75, OMR: 9.75 };

/** Mirrors src/data/kind-map.json; used only when a row has no explicit `kind`. */
export const KIND_BY_TYPE = {
  villa: 'house', mansion: 'house', duplex: 'house', palais: 'house', townhouse: 'house',
  chalet: 'house', house: 'house', apartment: 'apartment', penthouse: 'apartment',
  residence: 'apartment', studio: 'apartment', flat: 'apartment', land: 'land',
  plot: 'land', building: 'building', tower: 'building', office: 'building',
};
export const KINDS = ['house', 'apartment', 'land', 'building'];

export function kindOf(listing) {
  if (listing?.kind && KINDS.includes(listing.kind)) return listing.kind;
  return KIND_BY_TYPE[String(listing?.type ?? '').toLowerCase()] ?? 'house';
}

/** A land plot by its kind or by its type (scripts/curate/rules.mjs isLandKind): either one is enough to hold it back. */
const isPlot = (listing) => kindOf(listing) === 'land' || KIND_BY_TYPE[String(listing?.type ?? '').toLowerCase()] === 'land';
/** served()'s view key while the published feed has no catalogue. */
const NO_CATALOGUE = 'none';

const TYPE_LABELS = {
  villa: { en: 'Villa', ar: 'فيلا' }, apartment: { en: 'Apartment', ar: 'شقة' },
  penthouse: { en: 'Penthouse', ar: 'بنتهاوس' }, mansion: { en: 'Mansion', ar: 'قصر' },
  land: { en: 'Land', ar: 'أرض' }, building: { en: 'Building', ar: 'عمارة' },
  duplex: { en: 'Duplex', ar: 'دوبلكس' }, townhouse: { en: 'Townhouse', ar: 'تاون هاوس' },
  chalet: { en: 'Chalet', ar: 'شاليه' }, office: { en: 'Office', ar: 'مكتب' },
  residence: { en: 'Residence', ar: 'مسكن' },
};
export const CATEGORY_LABELS = {
  buy: { en: 'For Sale', ar: 'للبيع' }, rent: { en: 'For Rent', ar: 'للإيجار' },
  'off-plan': { en: 'Off-Plan', ar: 'على الخارطة' }, international: { en: 'International', ar: 'عقارات دولية' },
};

export function typeLabel(type, locale = 'en') {
  const key = String(type ?? '').toLowerCase();
  const l = TYPE_LABELS[key];
  if (l) return l[locale] ?? l.en;
  return key ? key.charAt(0).toUpperCase() + key.slice(1) : '';
}

/** Exactly the output of `formatPrice()` in src/lib/i18n.ts. */
export function formatPrice(price, locale = 'en') {
  if (!price || price.onRequest || price.amount == null) {
    return locale === 'ar' ? 'السعر عند الطلب' : 'Price on request';
  }
  const n = new Intl.NumberFormat('en-US').format(price.amount);
  const cur = CURRENCY[price.currency]?.[locale] ?? price.currency;
  const core = locale === 'ar' ? `${n} ${cur}` : cur.length === 1 ? `${cur}${n}` : `${cur} ${n}`;
  const from = price.from ? (locale === 'ar' ? 'ابتداءً من ' : 'From ') : '';
  const period = price.period
    ? locale === 'ar'
      ? price.period === 'year' ? ' / سنوياً' : ' / شهرياً'
      : price.period === 'year' ? ' / year' : ' / month'
    : '';
  return `${from}${core}${period}`;
}

/** Comparable SAR value for range filters; monthly rents annualised; unknown sorts last. */
export function sortablePrice(listing) {
  const p = listing?.price;
  if (!p || p.onRequest || p.amount == null) return Number.MAX_SAFE_INTEGER;
  const rate = SAR_RATE[p.currency] ?? 1;
  return Math.round((p.period === 'month' ? p.amount * 12 : p.amount) * rate);
}

/* ------------------------------------------------------------------ */
/* Text normalisation + free-text price parsing                        */
/* ------------------------------------------------------------------ */

const AR_INDIC = /[٠-٩۰-۹]/g;
const ARABIC_DIACRITICS = /[ً-ٰٟـ]/g;

/** Arabic-Indic (and extended) digits → ASCII; Arabic decimal/thousands marks → . and , */
export function toAsciiDigits(input) {
  return String(input ?? '')
    .replace(AR_INDIC, (d) => {
      const c = d.codePointAt(0);
      return String(c >= 0x06f0 ? c - 0x06f0 : c - 0x0660);
    })
    .replace(/٫/g, '.')
    .replace(/٬/g, ',');
}

/** Fold a string for matching: lowercase, ASCII digits, Arabic letters unified, no punctuation. */
export function normalise(input) {
  return toAsciiDigits(input)
    .toLowerCase()
    .replace(ARABIC_DIACRITICS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'in', 'at', 'on', 'for', 'with', 'me', 'my', 'i', 'want', 'need',
  'looking', 'look', 'show', 'find', 'please', 'about', 'is', 'are', 'of', 'to', 'and',
  'al', 'and', 'any', 'you', 'have', 'do', 'got', 'near',
  'في', 'من', 'على', 'عن', 'الى', 'ابغى', 'ابي', 'اريد', 'ودي', 'عندكم', 'عندك', 'لو', 'سمحت', 'ممكن', 'هل', 'ال',
  // Words of a general question that name no home (owner 11 Dec 2026): "what homes do you have", "real estate", "بيت",
  // "ايش العقارات المتوفرة". As free text each one left 0 or 1 home of the whole portfolio, because a query word must
  // appear in a listing. Arabic as normalise() folds it (ة -> ه).
  'what', 'whats', 'which', 'there', 'your', 'our', 'some', 'anything', 'something', 'available', 'now', 'currently',
  'today', 'tell', 'see', 'can', 'get', 'options', 'offers', 'best', 'luxury', 'property', 'properties', 'listing',
  'listings', 'home', 'homes', 'real', 'estate', 'buy', 'buying', 'purchase', 'invest', 'investment', 'investing',
  'وش', 'ايش', 'شو', 'ماذا', 'متوفر', 'متوفره', 'المتوفر', 'المتوفره', 'متاح', 'متاحه', 'المتاح', 'المتاحه', 'حاليا',
  'الحين', 'الان', 'عقار', 'عقارات', 'العقار', 'العقارات', 'بيت', 'بيوت', 'البيت', 'اشتري', 'شراء', 'للشراء',
  // The brand names no home (every id starts with it, and the haystack now holds the id).
  'bona', 'بونا',
  // Folded as the tokens are: 'ابغى', 'على', 'الى' never matched a token ('ابغي', 'علي', 'الي') before this.
].map((w) => normalise(w)));

/** Query tokens worth matching on. Drops stopwords and 1–2 character noise. */
export function tokenise(query) {
  return normalise(query)
    .split(' ')
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    .map((w) => (w.length >= 6 && w.startsWith('ال') ? w.slice(2) : w));
}

/** Latin suffixes that may sit straight after the digits ("4.5m", "750k"). */
const SUFFIX_MULTIPLIER = {
  k: 1e3, thousand: 1e3, thousands: 1e3,
  m: 1e6, mn: 1e6, mm: 1e6, mil: 1e6, million: 1e6, millions: 1e6,
  b: 1e9, bn: 1e9, billion: 1e9, billions: 1e9,
};

/** Arabic multiplier words, matched as whole words (optionally prefixed by ب/و/ل). */
const AR_MULTIPLIERS = [
  [/^[بول]?(?:مليار|مليارات)$/u, 1e9],
  [/^[بول]?(?:مليون|ملايين|مليونين)$/u, 1e6],
  [/^[بول]?(?:الف|الاف|الفين)$/u, 1e3],
];

/** Arabic count words (after the alef/diacritic normalisation) that stand before a million/thousand word. They are added up:
 *  "خمسة وعشرين الف" = 25 thousand, "ثلاثة عشر مليون" = 13 million. Hundreds words are not read (see parsePriceValue). */
const AR_COUNT_WORDS = new Map([
  ['واحد', 1], ['احد', 1], ['اثنان', 2], ['اثنين', 2], ['اثنا', 2], ['اثني', 2],
  ['ثلاثة', 3], ['ثلاث', 3], ['اربعة', 4], ['اربع', 4], ['خمسة', 5], ['خمس', 5], ['ستة', 6], ['ست', 6],
  ['سبعة', 7], ['سبع', 7], ['ثمانية', 8], ['ثماني', 8], ['ثمان', 8], ['تسعة', 9], ['تسع', 9], ['عشرة', 10], ['عشر', 10],
  ['ثلاثه', 3], ['اربعه', 4], ['خمسه', 5], ['سته', 6], ['سبعه', 7], ['ثمانيه', 8], ['تسعه', 9], ['عشره', 10],
  ['عشرين', 20], ['ثلاثين', 30], ['اربعين', 40], ['خمسين', 50], ['ستين', 60], ['سبعين', 70], ['ثمانين', 80], ['تسعين', 90],
]);
const DUAL_RE = /(?:^|\s)[بول]?(?:مليونين|الفين)(?:\s|$)/u;
const AR_HALF = /^(?:نصف|نص)$/u;
const AR_AND_HALF = /^(?:ونصف|ونص)$/u;
const AR_HUNDREDS = /مائة|مئة|مائتين|مئتين|مئات/u;
/** Colloquial hundreds (مية, ميه, ميتين) as a whole word, optionally prefixed by و/ب/ل. */
const AR_HUNDREDS_COLLOQUIAL = /^[ولب]?(?:مية|ميه|ميتين)$/u;

/**
 * Best-effort price parsing of free text: "4.5m", "4,500,000", "SAR 4.5 million",
 * "٤ ملايين", "٤٫٥ مليون", "750k". Returns a number in the listing currency (SAR
 * assumed) or null. Deliberately conservative — a wrong number is worse than none,
 * and Bona never estimates a price.
 */
export function parsePriceValue(input) {
  if (input == null) return null;
  if (typeof input === 'number') return Number.isFinite(input) ? input : null;
  const raw = toAsciiDigits(input)
    .toLowerCase()
    .replace(ARABIC_DIACRITICS, '')
    .replace(/[أإآٱ]/gu, 'ا');
  if (!raw.trim()) return null;

  const m = raw.match(/(\d[\d,]*(?:\.\d+)?)\s*([a-z]*)/);
  let value = m ? Number(m[1].replace(/,/g, '')) : null;
  let multiplier = m && SUFFIX_MULTIPLIER[m[2]] ? SUFFIX_MULTIPLIER[m[2]] : 1;

  if (multiplier === 1) {
    const words = raw.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    outer: for (const w of words) {
      if (SUFFIX_MULTIPLIER[w]) { multiplier = SUFFIX_MULTIPLIER[w]; break; }
      for (const [re, mult] of AR_MULTIPLIERS) {
        if (re.test(w)) { multiplier = mult; break outer; }
      }
    }
  }

  if (value == null) {
    if (multiplier === 1) return null;
    // A million/thousand word and no digit: read the Arabic count words before it. "ثلاثة ملايين" is 3 million, not 1
    // (the old default of 1 turned a 3m budget into a 1m filter). A hundreds word is not read: null, the filter is skipped.
    if (AR_HUNDREDS.test(raw)) return null;
    // a lone waw ("مليون و نص") is the prefix of the next word: join it so the half word reads as "ونص"
    const rawJ = raw.replace(/(^|\s)و\s+/gu, '$1و');
    const wordList = rawJ.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (wordList.some((w) => AR_HUNDREDS_COLLOQUIAL.test(w))) return null;
    // two multiplier words ("ثلاثة ملايين وخمسين الف"): adding the count words across them is wrong; skip the filter
    if (wordList.filter((w) => SUFFIX_MULTIPLIER[w] || AR_MULTIPLIERS.some(([re]) => re.test(w))).length > 1) return null;
    let count = 0;
    let half = false;
    let andHalf = false;
    for (const w of wordList) {
      if (AR_HALF.test(w)) { half = true; continue; }
      if (AR_AND_HALF.test(w)) { andHalf = true; continue; }
      const c = AR_COUNT_WORDS.get(w) ?? (w.startsWith('و') ? AR_COUNT_WORDS.get(w.slice(1)) : undefined);
      if (c) count += c;
    }
    if (count > 0) value = count + (half || andHalf ? 0.5 : 0);
    else if (andHalf && DUAL_RE.test(raw)) value = 2.5; // "مليونين ونصف"
    else if (andHalf) value = 1.5; // "مليون ونصف"
    else if (half) value = 0.5; // "نصف مليون"
    else value = DUAL_RE.test(raw) ? 2 : 1;
  }
  if (!Number.isFinite(value)) return null;
  const out = Math.round(value * multiplier);
  return out > 0 ? out : null;
}

/* ------------------------------------------------------------------ */
/* Cards                                                               */
/* ------------------------------------------------------------------ */

export const propertyPath = (slug, locale) =>
  locale === 'ar' ? `/ar/properties/${slug}/` : `/properties/${slug}/`;

/** Local `/listings/…` and `/land/…` paths become absolute; remote URLs pass through. */
export function absoluteUrl(src, siteUrl) {
  if (!src) return null;
  const s = String(src);
  if (/^https?:\/\//i.test(s) || s.startsWith('data:')) return s;
  const base = String(siteUrl ?? '').replace(/\/+$/, '');
  return `${base}${s.startsWith('/') ? '' : '/'}${s}`;
}

/**
 * The Card contract consumed by the concierge widget (spec §3).
 * @returns {{id,slug,title,district,price,beds,baths,areaSqm,image,url}}
 */
export function toCard(listing, { siteUrl = 'https://bona.azoz.uk' } = {}) {
  if (!listing) return null;
  const img = listing.images?.[0] ?? null;
  const site = String(siteUrl).replace(/\/+$/, '');
  return {
    id: listing.id,
    slug: listing.slug,
    title: { en: listing.title?.en ?? '', ar: listing.title?.ar ?? listing.title?.en ?? '' },
    district: {
      en: listing.location?.district?.en ?? '',
      ar: listing.location?.district?.ar ?? listing.location?.district?.en ?? '',
    },
    price: { en: formatPrice(listing.price, 'en'), ar: formatPrice(listing.price, 'ar') },
    beds: listing.specs?.beds ?? null,
    baths: listing.specs?.baths ?? null,
    areaSqm: listing.specs?.areaSqm ?? null,
    image: {
      src: absoluteUrl(img?.src, site),
      thumb: absoluteUrl(img?.thumb ?? img?.src, site),
    },
    url: {
      en: `${site}${propertyPath(listing.slug, 'en')}`,
      ar: `${site}${propertyPath(listing.slug, 'ar')}`,
    },
  };
}

/**
 * How a listing's location may be shown (DESIGN §4.1, §4.3): `exact` (a pin somebody published, with valid
 * coordinates: a maps link is allowed), `district` (a district centroid: words only, never a pin) or `none`.
 * The same rule as lib/viewing.mjs pinOf (the booking confirmation); a test keeps the two equal.
 */
export function pinOf(listing) {
  const lat = Number(listing?.map?.lat);
  const lng = Number(listing?.map?.lng);
  const valid = listing?.map != null && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  if (listing?.mapPrecision === 'exact' && valid) return 'exact';
  if (listing?.mapPrecision === 'district') return 'district';
  return 'none';
}

/**
 * Compact row handed to the LLM by `search_properties` (kept small on purpose). With `assistant` (PR-B4: the
 * brain's in-process route only) it also carries `has_brochure` (listings.json has the URL only, no size:
 * send_brochure measures it, critic round 2 #18), `pin`, and the coordinates only for an exact pin. Without it,
 * the row is exactly today's, for the concierge, the legacy WhatsApp agent and the phone line (PLAN §2 row 8).
 */
export function toToolRow(listing, { siteUrl = 'https://bona.azoz.uk', assistant = false } = {}) {
  const card = toCard(listing, { siteUrl });
  const row = {
    id: card.id,
    slug: card.slug,
    title_en: card.title.en,
    title_ar: card.title.ar,
    type: typeLabel(listing.type, 'en'),
    category: listing.category,
    district_en: card.district.en,
    district_ar: card.district.ar,
    city: listing.location?.city?.en ?? null,
    price_en: card.price.en,
    price_ar: card.price.ar,
    beds: card.beds,
    baths: card.baths,
    area_sqm: card.areaSqm,
    url_en: card.url.en,
    url_ar: card.url.ar,
  };
  if (assistant !== true) return row;
  const pin = pinOf(listing);
  return {
    ...row,
    has_brochure: typeof listing.brochureUrl === 'string' && listing.brochureUrl.trim() !== '',
    pin,
    ...(pin === 'exact' ? { lat: Number(listing.map.lat), lng: Number(listing.map.lng) } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* listing_details (PR-B4; brain/DESIGN-brain.md §5.2)                  */
/* ------------------------------------------------------------------ */

/** listing_details answers at most this many characters of JSON (the tool result cap is 4,000). */
export const DETAILS_MAX_CHARS = 3800;
/** A FAQ answer the site fills from the developer's unit sheet (src/lib/units-summary.mjs FAQ_PLACEHOLDERS). */
const SHEET_PLACEHOLDER_RE = /\{\w+\}/;

const textIn = (o, lang) => {
  const v = o?.[lang] ?? o?.en;
  return typeof v === 'string' ? v.trim() : '';
};
const listIn = (o, lang) => {
  const v = Array.isArray(o?.[lang]) && o[lang].length ? o[lang] : o?.en;
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [];
};
/** Cut at a word in the second half, with an ellipsis: whole characters only. */
function clipText(s, max) {
  if (s.length <= max) return s;
  let cut = '';
  for (const ch of s) {
    if (cut.length + ch.length > max - 1) break;
    cut += ch;
  }
  const at = cut.lastIndexOf(' ');
  return `${(at > max / 2 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

/**
 * What one published home is like, for the assistant (listing_details): in the conversation language, from
 * listings.json ONLY, never units.json. A FAQ answer that needs the unit sheet's figures (`{sheetDate}`,
 * `{cashFrom}`, …) is dropped whole, as the site drops it when there is no sheet (units-summary.mjs localFaq):
 * a half-filled answer is worse than none, and those figures come from search_units. Clipped to
 * DETAILS_MAX_CHARS of JSON: the FAQ's last answers go first, then the lists' last items, then the
 * description is cut; the title, the place, the kind and the link always stay.
 * @returns {object} `{ found: true, id, title, district, city, kind, status, description, highlights,
 *   amenities, projectFacts, nearby, faq, url }`, or `{ found: false }` for a listing with no page
 */
export function listingDetails(listing, lang = 'en', { siteUrl = 'https://bona.azoz.uk' } = {}) {
  if (!listing || typeof listing !== 'object' || !listing.id || !listing.slug) return { found: false };
  const l = lang === 'ar' ? 'ar' : 'en';
  const facts = {};
  for (const [k, v] of Object.entries(listing.projectFacts && typeof listing.projectFacts === 'object' ? listing.projectFacts : {})) {
    if ((typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.trim())) facts[k] = v;
  }
  const faq = [];
  for (const item of Array.isArray(listing.faq) ? listing.faq : []) {
    const q = textIn(item?.q, l);
    const parts = listIn(item?.a, l);
    const a = parts.join(' ');
    if (q && a && !SHEET_PLACEHOLDER_RE.test(q) && !SHEET_PLACEHOLDER_RE.test(a)) faq.push({ q, a });
  }
  const out = {
    found: true,
    id: listing.id,
    title: textIn(listing.title, l) || listing.id,
    district: textIn(listing.location?.district, l),
    city: textIn(listing.location?.city, l),
    kind: kindOf(listing),
    status: typeof listing.status === 'string' ? listing.status : null,
    description: textIn(listing.description, l),
    highlights: listIn(listing.highlights, l),
    amenities: listIn(listing.amenities, l),
    projectFacts: facts,
    nearby: listIn(listing.nearby, l),
    faq,
    url: `${String(siteUrl).replace(/\/+$/, '')}${propertyPath(listing.slug, l)}`,
  };
  const size = () => JSON.stringify(out).length;
  while (size() > DETAILS_MAX_CHARS && out.faq.length) out.faq.pop();
  // The description keeps at least a real part before the lists give way.
  if (size() > DETAILS_MAX_CHARS) out.description = clipText(out.description, Math.max(600, out.description.length - (size() - DETAILS_MAX_CHARS)));
  for (const k of ['nearby', 'amenities', 'highlights']) while (size() > DETAILS_MAX_CHARS && out[k].length) out[k].pop();
  if (size() > DETAILS_MAX_CHARS) out.description = clipText(out.description, Math.max(0, out.description.length - (size() - DETAILS_MAX_CHARS)));
  return out;
}

/** The listing with exactly this id or slug (case-insensitive), never a loose title match. */
export function exactListing(listings, ref) {
  const want = String(ref ?? '').trim().toLowerCase();
  if (!want) return null;
  return listings.find((l) => String(l?.id ?? '').toLowerCase() === want || String(l?.slug ?? '').toLowerCase() === want) ?? null;
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

function haystack(listing) {
  const parts = [
    // The id (BONA-W010 folds to "bona w010"): a client who types it finds that home (owner 11 Dec 2026).
    listing.id,
    listing.title?.en, listing.title?.ar,
    listing.location?.district?.en, listing.location?.district?.ar,
    listing.location?.city?.en, listing.location?.city?.ar,
    listing.location?.country?.en, listing.location?.country?.ar,
    listing.type, typeLabel(listing.type, 'en'), typeLabel(listing.type, 'ar'),
    kindOf(listing),
    CATEGORY_LABELS[listing.category]?.en, CATEGORY_LABELS[listing.category]?.ar,
    listing.project?.name?.en, listing.project?.name?.ar,
    ...(listing.highlights?.en ?? []), ...(listing.highlights?.ar ?? []),
  ];
  return normalise(parts.filter(Boolean).join(' '));
}

const HAYSTACKS = new WeakMap();
function haystackOf(listing) {
  let h = HAYSTACKS.get(listing);
  if (h === undefined) { h = haystack(listing); HAYSTACKS.set(listing, h); }
  return h;
}

const STATUS_RANK = { available: 0, reserved: 1, sold: 2 };

/**
 * `category: 'buy'` is what a client who wants to buy asks for, so it means every home for sale: ready, off-plan
 * and abroad (nearly half of the live homes are off-plan, and a villa to buy in Al Shati answered "nothing"
 * while the off-plan one stood there, 10 Dec 2026). Ready homes rank first. The other categories are exact.
 */
const FOR_SALE = new Set(['buy', 'off-plan', 'international']);
const inCategory = (listing, category) => listing.category === category || (category === 'buy' && FOR_SALE.has(listing.category));
/** Words that match a home as any other word does, but must not rank it in a `buy` search. "Ready" is as often the client ("I am ready to buy") or a date
 *  ("ready 2027"); a word for the kind already filtered on is in some homes' texts and not in others'. */
const wordSet = (words) => new Set(words.flatMap((w) => tokenise(w)));
const READY_WORDS = wordSet(['ready', 'جاهز', 'جاهزة']);
const KIND_WORDS = {
  house: wordSet(['villa', 'villas', 'house', 'houses', 'home', 'homes', 'فيلا', 'فلل', 'فلة', 'بيت', 'بيوت']),
  apartment: wordSet(['apartment', 'apartments', 'flat', 'flats', 'home', 'homes', 'شقة', 'شقق']),
  land: wordSet(['land', 'lands', 'plot', 'plots', 'أرض', 'أراضي']),
  building: wordSet(['building', 'buildings', 'عمارة', 'عمائر']),
};

/**
 * Filter + rank listings.
 * @param {Array} listings
 * @param {{kind?,type?,district?,category?,minPrice?,maxPrice?,beds?,query?,limit?,includeSold?}} q
 */
export function search(listings, q = {}) {
  const limit = Number.isFinite(q.limit) ? Math.max(1, Math.min(20, q.limit)) : 5;
  const wantKind = q.kind ? String(q.kind).toLowerCase().replace(/s$/, '') : null;
  const kind = wantKind && KINDS.includes(wantKind) ? wantKind : KIND_BY_TYPE[wantKind] ?? null;
  const typeKind = q.type ? KIND_BY_TYPE[String(q.type).toLowerCase()] ?? null : null;
  const wantType = q.type ? normalise(q.type) : null;
  const district = q.district ? normalise(q.district) : null;
  const category = q.category ? String(q.category).toLowerCase() : null;
  const minPrice = parsePriceValue(q.minPrice);
  const maxPrice = parsePriceValue(q.maxPrice);
  const beds = Number.isFinite(Number(q.beds)) && q.beds !== null && q.beds !== '' ? Number(q.beds) : null;
  const tokens = q.query ? tokenise(q.query) : [];
  const ranking = category === 'buy' ? tokens.filter((t) => !READY_WORDS.has(t) && !KIND_WORDS[kind ?? typeKind]?.has(t)) : tokens;

  const scored = [];
  for (const l of listings) {
    if (!l || typeof l !== 'object') continue;
    // A reserved home is not offered as available either (viewing refuses its slot): the site lists it with a badge, the assistant does not quote it.
    if (!q.includeSold && (l.status === 'sold' || l.status === 'reserved')) continue;
    if (kind && kindOf(l) !== kind) continue;
    if (!kind && typeKind && kindOf(l) !== typeKind) continue;
    if (category && !inCategory(l, category)) continue;
    if (beds != null && !(Number(l.specs?.beds ?? 0) >= beds)) continue;

    const price = sortablePrice(l);
    const known = price !== Number.MAX_SAFE_INTEGER;
    if (minPrice != null && (!known || price < minPrice)) continue;
    if (maxPrice != null && (!known || price > maxPrice)) continue;

    const hay = haystackOf(l);
    let score = 0;
    if (district) {
      const d = normalise(`${l.location?.district?.en ?? ''} ${l.location?.district?.ar ?? ''} ${l.location?.city?.en ?? ''} ${l.location?.city?.ar ?? ''}`);
      const dTokens = tokenise(district);
      const hit = dTokens.length ? dTokens.some((t) => d.includes(t)) : d.includes(district);
      if (!hit) continue;
      score += 3;
    }
    if (wantType) {
      if (!hay.includes(wantType)) {
        if (!kind && !typeKind) continue;
      } else score += 2;
    }
    if (tokens.length) {
      if (!tokens.some((t) => hay.includes(t))) continue;
      const matched = ranking.filter((t) => hay.includes(t)).length;
      score += matched * 2 + (matched === ranking.length ? 2 : 0);
    }
    if (l.featured) score += 1;
    if (category === 'buy' && l.category === 'buy') score += 2; // above a featured home that is not ready
    scored.push({ listing: l, score, price });
  }

  scored.sort((a, b) =>
    b.score - a.score ||
    (STATUS_RANK[a.listing.status] ?? 3) - (STATUS_RANK[b.listing.status] ?? 3) ||
    a.price - b.price ||
    String(b.listing.listedAt ?? '').localeCompare(String(a.listing.listedAt ?? '')));

  return scored.slice(0, limit).map((s) => s.listing);
}

/** Exact lookup by id or slug (case-insensitive), then a loose title match. */
export function findOne(listings, ref) {
  if (!ref) return null;
  const needle = String(ref).trim().toLowerCase();
  const bare = needle.replace(/\/+$/, '').split('/').pop();
  const exact = listings.find(
    (l) => String(l.id).toLowerCase() === needle ||
      String(l.slug).toLowerCase() === needle ||
      String(l.slug).toLowerCase() === bare,
  );
  if (exact) return exact;
  const n = normalise(ref);
  if (n.length < 3) return null;
  return listings.find((l) => normalise(l.title?.en ?? '').includes(n) || normalise(l.title?.ar ?? '').includes(n)) ?? null;
}

/* ------------------------------------------------------------------ */
/* File source + hot reload                                           */
/* ------------------------------------------------------------------ */

/**
 * Which listings.json to serve.
 *   1. BONA_INVENTORY_FILE  2. $BONA_REPO/src/data/listings.json  3. this worktree's copy
 */
export function resolveInventoryFile(env = {}, { exists = fs.existsSync } = {}) {
  if (env.BONA_INVENTORY_FILE) return env.BONA_INVENTORY_FILE;
  if (env.BONA_REPO) {
    const candidate = path.join(env.BONA_REPO, 'src', 'data', 'listings.json');
    if (exists(candidate)) return candidate;
  }
  return WORKTREE_LISTINGS;
}

export function readInventoryFile(file) {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed)) throw new TypeError(`${file} is not a JSON array of listings`);
  return parsed;
}

/**
 * Inventory holder.
 *
 * The file is re-read as soon as its mtime changes — the mtime is checked with one
 * cheap `stat`, at most every 30 s — so a WhatsApp-intake publish is being served
 * within half a minute without a restart. Failing that, it is re-read every
 * `reloadMs` (10 minutes) anyway. A failed reload keeps the last good copy in memory.
 *
 * `ok()` is false when the very first load produced no listings at all (missing file,
 * broken JSON, or a publisher caught mid-write): serving an empty portfolio quietly
 * is worse than saying the service is degraded.
 *
 * `published` (lib/published-listings.mjs, BONA_PUBLISHED_LISTINGS): what is served is
 * then what the live site shows: each listing the site lists, with the site's price and
 * category (the deploy's TK sync never writes them back to the file), and available only
 * when the site and the file both say so (applyPublished: a listing committed as sold or
 * reserved stays so until the site has rebuilt), and only when the file and the site give it
 * the same type. Until the first
 * catalogue arrives (and with no cache from before a restart), the file without its land
 * plots; while the catalogue is stale (no GET has confirmed it lately), that catalogue
 * without its land plots. `ok()` still speaks for the file.
 */
export function createInventory({ file, siteUrl = 'https://bona.azoz.uk', reloadMs = RELOAD_MS, statMs = STAT_MS, now = () => Date.now(), read = readInventoryFile, published = null } = {}) {
  let listings = [];
  let loaded = false;
  let loadedAt = 0;
  let statedAt = 0;
  let mtimeMs = 0;
  let lastError = null;
  let firstLoadEmpty = false;

  function load() {
    try {
      listings = read(file);
      lastError = null;
      try { mtimeMs = fs.statSync(file).mtimeMs; } catch { mtimeMs = 0; }
    } catch (err) {
      lastError = err;
      if (!listings.length) listings = [];
    }
    if (!loaded) firstLoadEmpty = listings.length === 0;
    loaded = true;
    loadedAt = now();
    statedAt = loadedAt;
    return listings;
  }

  function maybeReload() {
    if (!loaded) return load();
    const t = now();
    if (t - statedAt >= statMs) {
      statedAt = t;
      let m = mtimeMs;
      try { m = fs.statSync(file).mtimeMs; } catch { m = mtimeMs; }
      if (m !== mtimeMs) return load();
    }
    if (t - loadedAt >= reloadMs) return load();
    return listings;
  }

  /** The file's listings as the site shows them (see `published` above), rebuilt only when either side changed. */
  let view = null;
  let viewOf = null;
  let viewVersion = null;
  function served() {
    const raw = maybeReload();
    if (!published) return raw;
    const byId = published.current() ?? null;
    // No catalogue yet (the first start, no cache, the site not answered or not reachable): the file without its land.
    // Codex review of PR #108, round 2: serving the whole file then quoted a plot the deploy's sync had taken off the
    // site for crossing the land cap. A plot is the one kind a TK change takes off; only the site knows which it shows.
    // Round 3: the same for a catalogue no GET has confirmed for MAX_AGE_MS (stale()): the site may have taken a plot
    // off since, so the plots are held back; houses and apartments keep the last price the site showed. applyPublished
    // serves a listing only when its committed type is the catalogue's (fix round after 278bf0b, Codex item 1), so a plot
    // by the catalogue's type is one by the committed type here too (fix round after 44a1881, Codex finding 2, Claude
    // must-fix: a listing the catalogue lists as land at SAR 49,000,000 and the file as a villa was served, by its id and
    // in search; it is now held back fresh or stale).
    const stale = byId !== null && published.stale?.() === true;
    const key = byId ? `${published.version()}${stale ? ':stale' : ''}` : NO_CATALOGUE;
    if (view === null || viewOf !== raw || viewVersion !== key) {
      const shown = byId ? applyPublished(raw, byId) : raw;
      view = byId && !stale ? shown : shown.filter((l) => !isPlot(l));
      viewOf = raw;
      viewVersion = key;
    }
    return view;
  }

  return {
    file,
    siteUrl,
    get lastError() { return lastError; },
    /** False while the first load has produced nothing — `/health` answers 503. */
    ok() { return maybeReload().length > 0 || !firstLoadEmpty; },
    all() { return served(); },
    count() { return served().length; },
    reload: load,
    search(q) { return search(served(), q); },
    find(ref) { return findOne(served(), ref); },
    card(listing) { return toCard(listing, { siteUrl }); },
    /** `{ assistant: true }`: the brain route's row (PR-B4); otherwise today's. */
    row(listing, { assistant = false } = {}) { return toToolRow(listing, { siteUrl, assistant }); },
    /** The listing with exactly this id or slug, or null (no loose title match). */
    exact(ref) { return exactListing(served(), ref); },
    /** listing_details (PR-B4): one published listing by its exact id or slug, in `lang`; `{ found: false }` otherwise. */
    details(ref, lang = 'en') { return listingDetails(exactListing(served(), ref), lang, { siteUrl }); },
  };
}
