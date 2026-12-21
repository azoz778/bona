/**
 * The property picker's catalogue (design-bona.md §2): pure functions over the inventory (lib/inventory.mjs), no I/O.
 * A row says what a team member needs to choose a listing: its id, title and district in both languages, price text, status,
 * the PDF the client would get (a real brochure, or a fact sheet made at site-build time) and the website page in each language.
 * Sold listings are not offered. A brochure that is held back (tools.mjs BLOCKED_BROCHURES) is never offered, not even as a link to
 * the file; the web page link stays.
 */
import { BLOCKED_BROCHURES, brochureUrlOn } from './tools.mjs';
import { propertyPath, formatPrice } from './inventory.mjs';

const STATUS_OFFERED = new Set(['available', 'reserved']);
const ID_RE = /^BONA-W?\d{3,5}$/;

const siteBase = (siteUrl) => String(siteUrl ?? '').replace(/\/+$/, '');

/** The page of a listing in one language, absolute, or null without a slug. */
export function pageUrl(listing, lang, siteUrl) {
  if (!listing?.slug) return null;
  return `${siteBase(siteUrl)}${propertyPath(listing.slug, lang === 'ar' ? 'ar' : 'en')}`;
}

/** The fact sheet file the site build makes for a listing without a brochure (PR-5): `/listings/<slug>/factsheet-<lang>.pdf`. */
export function factsheetUrl(listing, lang, siteUrl) {
  if (!listing?.slug || !/^[a-z0-9-]+$/.test(listing.slug)) return null;
  return `${siteBase(siteUrl)}/listings/${listing.slug}/factsheet-${lang === 'ar' ? 'ar' : 'en'}.pdf`;
}

/**
 * The PDF a client would get for a listing: `{ source: 'brochure'|'factsheet', url, fileName }`, or `{ source: null }`.
 * A brochure must be an https URL on Bona's site and not held back. A fact sheet is offered only when the caller says the file exists
 * (`factsheetExists(url) === true`; the default says no), because the file is made at build time and may not be there yet.
 */
export function pdfFor(listing, lang, { siteUrl = null, factsheetExists = () => false, blocked = BLOCKED_BROCHURES } = {}) {
  if (!listing || (Array.isArray(blocked) ? blocked : [...blocked]).includes(listing.id)) return { source: null };
  const brochure = brochureUrlOn(listing.brochureUrl, siteUrl);
  if (brochure) return { source: 'brochure', url: brochure, fileName: `${listing.id}-brochure.pdf` };
  const fs = factsheetUrl(listing, lang, siteUrl);
  if (fs && factsheetExists(fs) === true) return { source: 'factsheet', url: fs, fileName: `${listing.id}-fact-sheet-${lang === 'ar' ? 'ar' : 'en'}.pdf` };
  return { source: null };
}

/** The picker's row of one listing. `thumb` is the listing's own thumbnail URL: the page never loads it (a same-origin proxy does). */
export function toPickerItem(listing, { siteUrl = null, factsheetExists = () => false } = {}) {
  const enPdf = pdfFor(listing, 'en', { siteUrl, factsheetExists });
  const arPdf = pdfFor(listing, 'ar', { siteUrl, factsheetExists });
  const district = (l) => listing.location?.district?.[l] ?? listing.location?.district?.en ?? '';
  const title = (l) => listing.title?.[l] ?? listing.title?.en ?? '';
  const item = {
    id: listing.id,
    slug: listing.slug,
    status: String(listing.status ?? 'available'),
    title: { en: title('en'), ar: title('ar') },
    district: { en: district('en'), ar: district('ar') },
    city: listing.location?.city?.en ?? '',
    price: { en: formatPrice(listing.price, 'en'), ar: formatPrice(listing.price, 'ar') },
    thumb: listing.images?.[0]?.thumb ?? listing.images?.[0]?.src ?? null,
    pdf: { en: enPdf.source, ar: arPdf.source },
    held: (BLOCKED_BROCHURES).includes(listing.id),
    url: { en: pageUrl(listing, 'en', siteUrl), ar: pageUrl(listing, 'ar', siteUrl) },
  };
  item.search = normaliseQuery([item.id, item.slug, item.title.en, item.title.ar, item.district.en, item.district.ar, item.city, item.price.en, item.price.ar].join(' '));
  return item;
}

/** Every listing a team member may send: not sold, with an id. Order of the inventory. */
export function listPickerItems({ inventory, siteUrl = inventory?.siteUrl ?? null, factsheetExists = () => false } = {}) {
  const all = typeof inventory?.all === 'function' ? inventory.all() ?? [] : [];
  return all.filter((l) => l && ID_RE.test(String(l.id)) && STATUS_OFFERED.has(String(l.status ?? 'available')))
    .map((l) => toPickerItem(l, { siteUrl, factsheetExists }));
}

/** One offered listing by its exact id (never a loose match), as `{ listing, item }`, or null. Sold and unknown ids are null. */
export function getPickerItem(inventory, id, { siteUrl = inventory?.siteUrl ?? null, factsheetExists = () => false } = {}) {
  const ref = String(id ?? '').trim().toUpperCase();
  if (!ID_RE.test(ref)) return null;
  const listing = typeof inventory?.exact === 'function' ? inventory.exact(ref) : null;
  if (!listing || listing.id !== ref || !STATUS_OFFERED.has(String(listing.status ?? 'available'))) return null;
  return { listing, item: toPickerItem(listing, { siteUrl, factsheetExists }) };
}

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
/** Search text: lower case, Arabic diacritics and tatweel off, أإآ -> ا, ة -> ه, ى -> ي, Arabic digits -> western, spaces folded. */
export function normaliseQuery(input) {
  return String(input ?? '')
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Items matching every word of `q` (an empty query = all). */
export function searchItems(items, q) {
  const words = normaliseQuery(q).split(' ').filter(Boolean);
  return words.length ? items.filter((it) => words.every((w) => it.search.includes(w))) : items;
}

/** The language a client reads: the lead's stored language, else the script of their last message, else Arabic. */
export function clientLang(lead, lastClientText = '') {
  const l = String(lead?.language ?? '').toLowerCase();
  if (l === 'ar' || l === 'en') return l;
  const t = String(lastClientText ?? '');
  const ar = (t.match(/[؀-ۿ]/g) ?? []).length;
  const en = (t.match(/[A-Za-z]/g) ?? []).length;
  if (ar + en === 0) return 'ar';
  return en > ar ? 'en' : 'ar';
}

/** The text of "Send link": title, price, page (the client's language). */
export function linkText(item, lang) {
  const l = lang === 'en' ? 'en' : 'ar';
  return [item.title[l] || item.title.en, item.price[l], item.url[l]].filter(Boolean).join('\n');
}
