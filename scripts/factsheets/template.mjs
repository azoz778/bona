/**
 * The fact sheet of one listing (design-bona.md §2.7, PR-5): the HTML page that Chrome prints to
 * dist/listings/<slug>/factsheet-<lang>.pdf, for a listing that has no brochure. Pure: no file, no network, no clock
 * (the date, the site data and the asset URLs come in as arguments). scripts/factsheets/build.mjs finds the listings,
 * fetches the photos and runs Chrome.
 *
 * What a sheet may show is what the listing's public page already shows (ListingPage.astro, RegaBlock.astro):
 * publicView() copies only the fields in PUBLIC_FIELDS out of the listing, so an unknown or private field (an owner's
 * number, internal notes, a price the publication caps hide, the escrow account the page does not print) never
 * reaches the template. The price text comes from the site's own formatPrice / formatSubsidisedPrice
 * (src/lib/i18n.ts), so the sheet says exactly what the page says (Western digits in both languages, as the page).
 *
 * Listing text is cleaned (control and bidi-override marks, emoji off; length capped) and HTML-escaped. The page
 * holds no script, loads nothing from the network (a CSP allows only file: and data: images and fonts), and every
 * font is one of the repo's OFL fonts (services/intake/assets/fonts), under a "Bona ..." family name that no system
 * font has, so the PDF never depends on a font of the machine that printed it.
 */
import { formatPrice, formatSubsidisedPrice, formatNumber, localePath, t, ui } from '../../src/lib/i18n.ts';
import { encodeQr, qrSvg } from '../../src/lib/qr.ts';

export const LANGS = Object.freeze(['en', 'ar']);
/** A listing slug as the site builds its URLs with it (validate.mjs: URL-safe, English). Also the folder name of the PDF. */
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SLUG_MAX = 100;
export const ID_RE = /^BONA-W?\d{3,5}$/;
export const validSlug = (slug) => typeof slug === 'string' && slug.length <= SLUG_MAX && SLUG_RE.test(slug);

const S = 'string';
const N = 'number';
const B = 'boolean';
const LOC = { en: S, ar: S };
const LIST = { en: [S], ar: [S] };
/**
 * Every listing field a fact sheet reads, with its type. Each one is printed on the public listing page:
 * the header (kind, category, type, status badge, title, location, project/developer/unit, price, the Sakani line),
 * the specs row (beds, baths, built area, plot, year built, floors, floor, block), "About this residence",
 * "Highlights", the gallery (photos, their focus point, the photo note) and the REGA block (advertising licence,
 * its expiry, the Wafi licence). Nothing else of a listing is read: not `sourceRef`, `map`, `licence.escrowAccount`,
 * `_intake`, `models`, `faq` or any field a future change adds.
 */
export const PUBLIC_FIELDS = Object.freeze({
  id: S, slug: S, status: S, category: S, type: S, kind: S,
  title: LOC,
  location: { district: LOC, city: LOC, country: LOC },
  price: { amount: N, currency: S, from: B, period: S, onRequest: B, subsidisedAmount: N },
  specs: { beds: N, baths: N, areaSqm: N, plotSqm: N, yearBuilt: N, floors: N },
  unit: { floor: [S, N], block: S, unitRef: S },
  project: { name: LOC, developer: LOC },
  description: LOC,
  highlights: LIST,
  images: [{ src: S, thumb: S, focus: { x: N, y: N } }],
  photoNote: LOC,
  licence: { adNumber: S, adExpiry: S, wafiNumber: S },
});
/** The fields of site.json a sheet prints: the brand, the contact lines of the site's footer, and the REGA advertiser. */
export const SITE_FIELDS = Object.freeze({
  name: S, nameAr: S, legalName: S, url: S,
  phone: { e164: S, display: S },
  whatsapp: { display: S },
  email: S,
  licences: { fal: S },
  advertiser: { name: LOC, fal: S },
});

const MAX_ITEMS = 12;
/** A copy of `value` with only the keys of `spec`, each of its type (a number must be finite); undefined when none. */
function pick(value, spec) {
  if (typeof spec === 'string') {
    if (spec === N) return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    return typeof value === spec ? value : undefined; // eslint-disable-line valid-typeof
  }
  if (Array.isArray(spec)) {
    // [S, N]: one of these scalar types. [spec]: a list of spec.
    if (spec.length > 1) return spec.map((s) => pick(value, s)).find((v) => v !== undefined);
    if (!Array.isArray(value)) return undefined;
    return value.slice(0, MAX_ITEMS).map((v) => pick(v, spec[0])).filter((v) => v !== undefined);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out = {};
  for (const [k, s] of Object.entries(spec)) {
    if (!Object.prototype.hasOwnProperty.call(value, k)) continue;
    const v = pick(value[k], s);
    if (v !== undefined) out[k] = v;
  }
  return out;
}
/** The listing as a fact sheet may see it: only PUBLIC_FIELDS. */
export const publicView = (listing) => pick(listing, PUBLIC_FIELDS) ?? {};
/** site.json as a fact sheet may see it: only SITE_FIELDS. */
export const siteView = (site) => pick(site, SITE_FIELDS) ?? {};

/**
 * Listing text made safe to set: NFC, control characters and the bidi marks that reorder text (LRM/RLM/ALM,
 * embeddings, overrides, isolates) off, emoji off (no font of the repo has them, and the PDF must not use one of the
 * machine), spaces folded, at most `max` characters (cut at a word, with an ellipsis). Line breaks stay only when
 * `keepLines`.
 */
export function cleanText(value, max = 400, { keepLines = false } = {}) {
  let s = String(value ?? '').normalize('NFC')
    .replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\uFE0E\uFE0F\u20E3\u{E0020}-\u{E007F}]/gu, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u2028\u2029]/g, ' ');
  s = keepLines
    ? s.split('\n').map((l) => l.replace(/ {2,}/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim()
    : s.replace(/\s+/g, ' ').trim();
  const chars = [...s];
  if (chars.length <= max) return s;
  const cut = chars.slice(0, max).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.7 ? cut.slice(0, space) : cut).replace(/[\s,.;:،؛-]+$/u, '')}…`;
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
/** Cleaned and escaped: the only way listing text gets into the page. */
const txt = (value, max, opts) => escapeHtml(cleanText(value, max, opts));

/** The absolute URL of the listing's page in `lang`, as ListingPage.astro builds it (its `absUrl`), or null. */
export function pageUrlFor(slug, lang, siteUrl) {
  if (!validSlug(slug)) return null;
  let base;
  try { base = new URL(String(siteUrl ?? '')); } catch { return null; }
  if (base.protocol !== 'https:' || base.username || base.password) return null;
  return new URL(localePath(lang === 'ar' ? 'ar' : 'en', `/properties/${slug}/`), base).href;
}

/* ---- Fonts: the repo's OFL files (services/intake/assets/fonts/OFL.txt), each under its own "Bona ..." family ---- */
export const FONT_FILES = Object.freeze({
  'montserrat-400': 'Montserrat-400.ttf',
  'montserrat-600': 'Montserrat-600.ttf',
  'cormorant-500': 'CormorantGaramond-500.ttf',
  'tajawal-400': 'Tajawal-Regular.ttf',
  'tajawal-500': 'Tajawal-Medium.ttf',
  'amiri-400': 'Amiri-Regular.ttf',
});
const FACES = {
  'montserrat-400': ['Bona Sans', 400], 'montserrat-600': ['Bona Sans', 600], 'cormorant-500': ['Bona Display', 500],
  'tajawal-400': ['Bona Arabic', 400], 'tajawal-500': ['Bona Arabic', 500], 'amiri-400': ['Bona Arabic Display', 400],
};
/**
 * The fonts each language's sheet loads. Each sheet has both scripts: the Arabic one sets ids, numbers and addresses in
 * the Latin face, and the English one falls back to the Arabic face for any Arabic word, so no glyph comes from a font of
 * the machine (Chrome embeds only the glyphs it used, so an unused face adds nothing to the PDF).
 */
export const FONTS_BY_LANG = Object.freeze({
  en: Object.freeze(['montserrat-400', 'montserrat-600', 'cormorant-500', 'tajawal-400']),
  ar: Object.freeze(['tajawal-400', 'tajawal-500', 'amiri-400', 'montserrat-400', 'montserrat-600']),
});
/** The family names the stylesheet may use (font-family values hold nothing else). */
export const FAMILIES = Object.freeze(['Bona Sans', 'Bona Display', 'Bona Arabic', 'Bona Arabic Display']);
/**
 * The PostScript family each sheet's PDF must embed (build.mjs reads the PDF's /BaseFont names): proof that Chrome
 * set the text with the repo's fonts and not with one of the machine.
 */
export const PDF_FONTS_BY_LANG = Object.freeze({ en: Object.freeze(['Montserrat', 'Cormorant']), ar: Object.freeze(['Tajawal']) });

/** Only a page-local URL may be loaded: a file: or data: URL. Anything else is a bug of the caller, so it throws. */
function localUrl(url, what) {
  const u = String(url ?? '');
  if (!/^(file:\/\/\/|data:(image|font)\/)/.test(u)) throw new Error(`factsheet: ${what} must be a file: or data: URL`);
  return escapeHtml(u);
}

/* ---- Labels the site does not have (the rest come from src/lib/i18n.ts `ui`, as on the page) ---- */
const L = {
  sheet: { en: 'Fact sheet', ar: 'بطاقة العقار' },
  scan: { en: 'Scan to open this home’s page', ar: 'امسح الرمز لفتح صفحة العقار' },
  contact: { en: 'Contact Bona', ar: 'تواصل مع بونا' },
  phone: { en: 'Phone', ar: 'الهاتف' },
  whatsapp: { en: 'WhatsApp', ar: 'واتساب' },
  email: { en: 'Email', ar: 'البريد الإلكتروني' },
  website: { en: 'Website', ar: 'الموقع الإلكتروني' },
  listed: { en: 'Listed {date}.', ar: 'تاريخ الإدراج {date}.' },
  caution: { en: 'Prices and availability can change: please confirm with Bona.', ar: 'الأسعار والتوفر قابلة للتغيير، يُرجى التأكيد مع بونا.' },
  photos: { en: 'Photos', ar: 'الصور' },
};
/**
 * Category and kind labels, as src/lib/listings.ts `categoryLabel` / `kindLabel` (that module imports listings.json
 * without an import attribute, so plain Node cannot load it; scripts/test/factsheets-template.test.mjs checks the copy).
 */
export const CATEGORY_LABEL = Object.freeze({
  buy: { en: 'For Sale', ar: 'للبيع' }, rent: { en: 'For Rent', ar: 'للإيجار' },
  'off-plan': { en: 'Off-Plan', ar: 'على الخارطة' }, international: { en: 'International', ar: 'عقارات دولية' },
});
export const KIND_LABEL = Object.freeze({
  house: { en: 'House', ar: 'منزل' }, apartment: { en: 'Apartment', ar: 'شقة' }, land: { en: 'Land', ar: 'أرض' }, building: { en: 'Building', ar: 'عمارة' },
});

const pct = (v) => `${Math.round(Math.min(1, Math.max(0, Number(v))) * 100)}%`;
/** object-position from an image's focus point (src/lib/listings.ts focusStyle), centred when it has none. */
const focusCss = (f) => (f && Number.isFinite(f.x) && Number.isFinite(f.y) ? `object-position:${pct(f.x)} ${pct(f.y)}` : 'object-position:50% 50%');

/** The specs row of the page (ListingPage.astro `specs`), in its order, with its labels and number format. */
function factsOf(v, lang) {
  const sp = v.specs ?? {};
  const sqm = t(ui.sqm, lang);
  const unit = v.unit ?? {};
  const floor = unit.floor !== undefined && unit.floor !== '' ? cleanText(unit.floor, 40) : '';
  return [
    sp.beds ? [t(ui.bedrooms, lang), String(sp.beds)] : null,
    sp.baths ? [t(ui.bathrooms, lang), String(sp.baths)] : null,
    sp.areaSqm ? [t(ui.builtArea, lang), `${formatNumber(sp.areaSqm)} ${sqm}`] : null,
    sp.plotSqm ? [t(ui.plot, lang), `${formatNumber(sp.plotSqm)} ${sqm}`] : null,
    sp.yearBuilt ? [t(ui.yearBuilt, lang), String(sp.yearBuilt)] : null,
    sp.floors ? [t(ui.floors, lang), String(sp.floors)] : null,
    floor ? [t(ui.floor, lang), floor] : null,
    unit.block ? [t(ui.block, lang), cleanText(unit.block, 40)] : null,
  ].filter(Boolean);
}

const TYPE_LABEL = {
  villa: { en: 'Villa', ar: 'فيلا' }, apartment: { en: 'Apartment', ar: 'شقة' }, penthouse: { en: 'Penthouse', ar: 'بنتهاوس' },
  mansion: { en: 'Mansion', ar: 'قصر' }, land: { en: 'Land', ar: 'أرض' }, building: { en: 'Building', ar: 'عمارة' },
  duplex: { en: 'Duplex', ar: 'دوبلكس' }, townhouse: { en: 'Townhouse', ar: 'تاون هاوس' }, chalet: { en: 'Chalet', ar: 'شاليه' },
  office: { en: 'Office', ar: 'مكتب' }, residence: { en: 'Residence', ar: 'مسكن' },
};

const DESCRIPTION_MAX = 1300;
const PARAGRAPHS_MAX = 6;
/** "About this residence": the page's paragraphs (ListingPage.astro), cleaned, at most DESCRIPTION_MAX characters in all. */
function paragraphsOf(v, lang) {
  const all = cleanText(t(v.description, lang), 4000, { keepLines: true }).split(/\n\s*\n|\n/).map((p) => p.trim()).filter(Boolean);
  const out = [];
  let left = DESCRIPTION_MAX;
  for (const p of all.slice(0, PARAGRAPHS_MAX)) {
    if (left < 60) break;
    const c = cleanText(p, left);
    out.push(c);
    left -= [...c].length;
  }
  return out;
}

/**
 * The fact sheet's HTML.
 * @param {object} a
 * @param {object} a.listing  a row of the public listings.json (read through publicView)
 * @param {'en'|'ar'} a.lang
 * @param {object} a.site  src/data/site.json (read through siteView)
 * @param {{fonts: Record<string,string>, logoSvg?: string, photos?: {url: string, focus?: {x:number,y:number}|null}[]}} a.assets
 *   font URLs by FONT_FILES key, the trusted wordmark SVG of public/logo.svg, and the photos the build fetched
 *   (the first is the cover), each a file: or data: URL
 * @param {Date|null} a.date  the day the listing was listed (listing.listedAt, build.mjs listedDate), printed as "Listed ...".
 *   It is the sheet's only date, never the day it is printed: the same data gives the same sheet (review R4).
 * @returns {{ html: string, pageUrl: string, qrText: string }}
 */
export function renderFactsheet({ listing, lang, site, assets, date }) {
  if (!LANGS.includes(lang)) throw new Error('factsheet: lang must be en or ar');
  const v = publicView(listing);
  const s = siteView(site);
  if (!validSlug(v.slug)) throw new Error('factsheet: the listing has no valid slug');
  if (!ID_RE.test(String(v.id ?? ''))) throw new Error('factsheet: the listing has no valid id');
  const pageUrl = pageUrlFor(v.slug, lang, s.url);
  if (!pageUrl) throw new Error('factsheet: site.json url must be an https URL');
  const ar = lang === 'ar';
  const fonts = FONTS_BY_LANG[lang].map((key) => {
    const [family, weight] = FACES[key];
    return `@font-face{font-family:"${family}";font-weight:${weight};font-style:normal;src:url("${localUrl(assets?.fonts?.[key], `font ${key}`)}") format("truetype");}`;
  }).join('\n');
  const photos = (assets?.photos ?? []).slice(0, 5).map((p) => ({ url: localUrl(p?.url, 'photo'), focus: p?.focus ?? null }));
  const [cover, ...rest] = photos;
  const gallery = rest.slice(0, 4);

  const title = txt(t(v.title, lang), 140);
  const kind = KIND_LABEL[v.kind] ?? null;
  const typeText = TYPE_LABEL[String(v.type ?? '').toLowerCase()]?.[lang] ?? '';
  const kindText = kind ? kind[lang] : '';
  const category = CATEGORY_LABEL[v.category]?.[lang] ?? '';
  const label = [kindText, [category, typeText && typeText.toLowerCase() !== kindText.toLowerCase() ? typeText : ''].filter(Boolean).join(' — ')]
    .filter(Boolean).map(escapeHtml).join('<span class="dot">·</span>');
  const badge = v.status === 'reserved' ? t(ui.reserved, lang) : null;
  const location = [t(v.location?.district, lang), t(v.location?.city, lang), t(v.location?.country, lang)]
    .map((x) => cleanText(x, 80)).filter(Boolean).join(ar ? '، ' : ', ');
  const project = v.project?.name ? cleanText(t(v.project.name, lang), 100) : '';
  const developer = v.project?.developer ? cleanText(t(v.project.developer, lang), 100) : '';
  const unitRef = v.unit?.unitRef ? cleanText(v.unit.unitRef, 40) : '';
  const price = v.price ? formatPrice(v.price, lang) : formatPrice(null, lang);
  const sakani = v.price ? formatSubsidisedPrice(v.price, lang) : '';
  const facts = factsOf(v, lang);
  const paragraphs = paragraphsOf(v, lang);
  const highlights = (v.highlights?.[lang] ?? v.highlights?.en ?? []).map((h) => cleanText(h, 90)).filter(Boolean).slice(0, 8);
  const note = v.photoNote ? cleanText(t(v.photoNote, lang), 160) : '';
  const licence = v.licence ?? {};
  const adNumber = licence.adNumber ? cleanText(licence.adNumber, 64) : '';
  const expiryIso = adNumber && /^\d{4}-\d{2}-\d{2}$/.test(licence.adExpiry ?? '') ? licence.adExpiry : null;
  const fmtDate = (d) => new Intl.DateTimeFormat(ar ? 'ar-u-nu-latn-ca-gregory' : 'en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(d);
  const expiryText = expiryIso ? fmtDate(new Date(`${expiryIso}T00:00:00Z`)) : '';
  const wafi = licence.wafiNumber ? cleanText(licence.wafiNumber, 64) : '';
  const advertiserName = s.advertiser?.name ? cleanText(t(s.advertiser.name, lang), 80) : cleanText(s.legalName, 80);
  const fal = cleanText(s.advertiser?.fal ?? s.licences?.fal ?? '', 40);
  const brand = cleanText(ar ? (s.nameAr ?? s.name) : (s.legalName ?? s.name), 60);
  const host = (() => { try { return new URL(s.url).host; } catch { return ''; } })();
  const day = date instanceof Date && Number.isFinite(date.getTime()) ? fmtDate(date) : '';
  const qrText = pageUrl;
  const qr = qrSvg(encodeQr(qrText), { size: 96, quiet: 2, fg: '#0f1214', title: qrText });
  const ltr = (x) => `<span dir="ltr" class="ltr">${escapeHtml(x)}</span>`;
  // The wordmark is public/logo.svg, a repo file; still only a plain <svg> without script or event handlers is inlined.
  const svg = typeof assets?.logoSvg === 'string' ? assets.logoSvg.trim() : '';
  const logo = /^<svg[\s>]/.test(svg) && !/<script|<foreignObject|\son[a-z]+\s*=|javascript:|href\s*=/i.test(svg) ? svg : `<span class="brand-word">${escapeHtml(brand)}</span>`;
  const img = (p, cls) => `<img class="${cls}" src="${p.url}" alt="" style="${focusCss(p.focus)}">`;
  const head = `<header class="bar"><div class="logo">${logo}</div><div class="bar-r"><span class="label">${escapeHtml(t(L.sheet, lang))}</span>${ltr(v.id)}</div></header>`;

  const page1 = `<section class="page p1">
${head}
${cover ? `<div class="cover">${img(cover, 'cover-img')}</div>` : '<div class="cover none"></div>'}
<div class="body">
  ${note && cover ? `<p class="note cover-note t" data-photo-note>${escapeHtml(note)}</p>` : ''}
  <p class="label kind">${label}${badge ? `<span class="badge">${escapeHtml(badge)}</span>` : ''}</p>
  <h1 class="title t">${title}</h1>
  ${location ? `<p class="loc t">${escapeHtml(location)}</p>` : ''}
  ${project ? `<p class="proj t"><b>${escapeHtml(project)}</b>${developer ? ` · ${escapeHtml(t(ui.developer, lang))}: ${escapeHtml(developer)}` : ''}${unitRef ? ` · ${escapeHtml(t(ui.unit, lang))} ${ltr(unitRef)}` : ''}</p>` : ''}
  <p class="price" data-price>${escapeHtml(price)}</p>
  ${sakani ? `<p class="sakani" data-subsidised-price>${escapeHtml(sakani)}</p>` : ''}
  ${facts.length ? `<dl class="facts">${facts.map(([k, val]) => `<div><dt class="label">${escapeHtml(k)}</dt><dd>${escapeHtml(val)}</dd></div>`).join('')}</dl>` : ''}
</div>
<footer class="foot">
  <div class="qr" data-qr="${escapeHtml(qrText)}">${qr}</div>
  <div class="foot-t"><p class="label">${escapeHtml(t(L.scan, lang))}</p><p class="url">${ltr(qrText)}</p><p class="small">${escapeHtml(t(ui.reference, lang))} ${ltr(v.id)}</p></div>
</footer>
</section>`;

  const contact = [
    s.phone?.display ? [t(L.phone, lang), s.phone.display] : null,
    s.whatsapp?.display ? [t(L.whatsapp, lang), s.whatsapp.display] : null,
    s.email ? [t(L.email, lang), s.email] : null,
    host ? [t(L.website, lang), host] : null,
  ].filter(Boolean).map(([k, val]) => `<p><span class="k">${escapeHtml(k)}</span> ${ltr(cleanText(val, 80))}</p>`).join('');
  const page2 = `<section class="page p2">
${head}
<div class="body">
  <h2 class="name t">${title}</h2>
  ${paragraphs.length ? `<section class="about"><h3 class="label">${escapeHtml(t(ui.aboutThisResidence, lang))}</h3><div class="prose">${paragraphs.map((p) => `<p class="t">${escapeHtml(p)}</p>`).join('')}</div></section>` : ''}
  ${highlights.length ? `<section class="hl"><h3 class="label">${escapeHtml(t(ui.highlights, lang))}</h3><ul>${highlights.map((h) => `<li class="t">${escapeHtml(h)}</li>`).join('')}</ul></section>` : ''}
  ${gallery.length ? `<section class="photos"><h3 class="label">${escapeHtml(t(L.photos, lang))}</h3><div class="grid n${gallery.length}">${gallery.map((p) => `<div class="ph">${img(p, 'ph-img')}</div>`).join('')}</div>${note ? `<p class="note t" data-photo-note>${escapeHtml(note)}</p>` : ''}</section>` : (note && cover ? `<p class="note t" data-photo-note>${escapeHtml(note)}</p>` : '')}
</div>
<footer class="panel">
  <div class="panel-t">
    <p class="label">${escapeHtml(t(L.contact, lang))}</p>
    <p class="brand">${escapeHtml(brand)}</p>
    <div class="contact">${contact}</div>
    <p class="lic"><span class="k">${escapeHtml(t(ui.regaAdvertiser, lang))}</span> ${escapeHtml(advertiserName)} · ${escapeHtml(t(ui.regaFal, lang))} ${ltr(fal)}</p>
    ${adNumber ? `<p class="lic" data-ad-licence><span class="k">${escapeHtml(t(ui.regaAdLicence, lang))}</span> ${ltr(adNumber)}${expiryText ? ` · ${escapeHtml(t(ui.regaValidUntil, lang))} ${escapeHtml(expiryText)}` : ''}</p>` : ''}
    ${wafi ? `<p class="lic" data-wafi><span class="k">${escapeHtml(t(ui.regaWafi, lang))}</span> ${ltr(wafi)}</p>` : ''}
    <p class="asof">${day ? `${escapeHtml(t(L.listed, lang).replace('{date}', day))} ` : ''}${escapeHtml(t(L.caution, lang))}</p>
  </div>
  <div class="qr">${qr}<p class="url">${ltr(qrText)}</p></div>
</footer>
</section>`;

  const html = `<!doctype html>
<html lang="${lang}" dir="${ar ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file: data:; font-src file: data:; style-src 'unsafe-inline'">
<title>${title} · ${escapeHtml(t(L.sheet, lang))}</title>
<style>
${fonts}
${css(ar)}
</style>
</head>
<body>
${page1}
${page2}
</body>
</html>
`;
  return { html, pageUrl, qrText };
}

/** The stylesheet: A4, two pages of fixed size (nothing can push a third), Bona's colours (src/styles/global.css). */
function css(ar) {
  const sans = ar ? '"Bona Arabic","Bona Sans"' : '"Bona Sans","Bona Arabic"';
  const display = ar ? '"Bona Arabic Display","Bona Arabic","Bona Sans"' : '"Bona Display","Bona Sans","Bona Arabic"';
  return `@page{size:A4;margin:0}
*{margin:0;padding:0;box-sizing:border-box}
html,body{background:#fff;color:#0f1214;font-family:${sans};font-weight:400;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{width:210mm;height:297mm;position:relative;overflow:hidden;page-break-after:always;break-after:page}
.page:last-child{page-break-after:auto;break-after:auto}
.t,p,li,dd,h1,h2,h3{overflow-wrap:anywhere;word-break:normal;hyphens:manual}
.ltr{font-family:"Bona Sans","Bona Arabic";unicode-bidi:isolate;direction:ltr}
.label{font-family:${sans};font-weight:600;font-size:7pt;letter-spacing:${ar ? '0' : '.16em'};text-transform:${ar ? 'none' : 'uppercase'};color:#5f5a53}
.bar{position:absolute;top:0;left:0;right:0;height:16mm;padding:0 14mm;display:flex;align-items:center;justify-content:space-between;background:#f5f1ea;border-bottom:.6pt solid #c8a96a}
.logo svg{display:block;height:6mm;width:auto}
.brand-word{font-family:${display};font-size:16pt}
.bar-r{display:flex;align-items:baseline;gap:3mm;font-size:8pt}
.cover{position:absolute;top:16mm;left:0;right:0;height:112mm;background:#ede7dc;overflow:hidden}
.cover.none{height:6mm;background:#c8a96a}
.cover-img{width:100%;height:100%;object-fit:cover;display:block}
.p1 .body{position:absolute;top:136mm;left:14mm;right:14mm;bottom:44mm;overflow:hidden}
.p1 .cover.none ~ .body{top:30mm}
.kind{display:flex;flex-wrap:wrap;align-items:center;gap:2mm}
.dot{color:#c8a96a;padding:0 1mm}
.badge{background:#0f1214;color:#f5f1ea;font-size:6.5pt;padding:.8mm 2mm;letter-spacing:${ar ? '0' : '.12em'}}
.title{font-family:${display};font-weight:${ar ? 400 : 500};font-size:${ar ? '21pt' : '25pt'};line-height:${ar ? 1.5 : 1.12};margin-top:3mm;max-height:${ar ? '30mm' : '27mm'};overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3}
.loc{font-size:9pt;color:#5f5a53;margin-top:2mm;max-height:11mm;overflow:hidden}
.proj{font-size:8.5pt;color:#5f5a53;margin-top:1.5mm;max-height:10mm;overflow:hidden}
.proj b{color:#0f1214;font-weight:600}
.price{font-family:${sans};font-weight:600;font-size:17pt;margin-top:5mm}
.sakani{font-size:8.5pt;color:#5f5a53;margin-top:1mm}
.facts{display:flex;flex-wrap:wrap;gap:4mm 0;margin-top:6mm;border-top:.6pt solid #d9d0c1;border-bottom:.6pt solid #d9d0c1;padding:4mm 0}
.facts>div{width:25%;padding-inline-end:3mm}
.facts dd{font-family:${sans};font-weight:600;font-size:12pt;margin-top:1mm}
.foot{position:absolute;left:14mm;right:14mm;bottom:12mm;height:28mm;display:flex;align-items:center;gap:6mm;border-top:.6pt solid #c8a96a;padding-top:4mm}
.qr svg{display:block;width:24mm;height:24mm}
.foot-t .url,.panel .url{font-size:7.5pt;margin-top:1mm;overflow-wrap:anywhere}
.small{font-size:7pt;color:#5f5a53;margin-top:1mm}
.p2 .body{position:absolute;top:24mm;left:14mm;right:14mm;bottom:70mm;overflow:hidden}
.name{font-family:${display};font-weight:${ar ? 400 : 500};font-size:${ar ? '15pt' : '17pt'};line-height:1.3;max-height:15mm;overflow:hidden}
.about{margin-top:5mm}
.prose{margin-top:2.5mm;font-size:${ar ? '9.5pt' : '9pt'};line-height:${ar ? 1.75 : 1.6};color:#1b1f22;max-height:60mm;overflow:hidden}
.prose p+p{margin-top:2mm}
.hl{margin-top:5mm}
.hl ul{list-style:none;display:flex;flex-wrap:wrap;margin-top:2mm;font-size:8.5pt;max-height:18mm;overflow:hidden}
.hl li{width:50%;padding-inline-end:4mm;margin-top:1mm;position:relative;padding-inline-start:4mm}
.hl li::before{content:"";position:absolute;inset-inline-start:0;top:2.2mm;width:2.5mm;height:.6pt;background:#c8a96a}
.photos{margin-top:5mm}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:3mm;margin-top:2.5mm}
.grid.n1{grid-template-columns:1fr}
.ph{height:34mm;overflow:hidden;background:#ede7dc}
.grid.n1 .ph,.grid.n2 .ph{height:52mm}
.ph-img{width:100%;height:100%;object-fit:cover;display:block}
.note{font-size:7.5pt;color:#5f5a53;margin-top:2mm}
.cover-note{margin:0 0 2mm}
.panel{position:absolute;left:0;right:0;bottom:0;height:62mm;background:#f5f1ea;border-top:.6pt solid #c8a96a;padding:7mm 14mm;display:flex;gap:8mm;align-items:flex-start;justify-content:space-between}
.panel-t{flex:1;min-width:0}
.brand{font-family:${display};font-size:${ar ? '15pt' : '16pt'};margin-top:1.5mm}
.contact{display:flex;flex-wrap:wrap;margin-top:2mm;font-size:8pt}
.contact p{width:50%;margin-top:1mm}
.k{color:#5f5a53}
.lic{font-size:7.5pt;margin-top:1.5mm}
.asof{font-size:6.5pt;color:#5f5a53;margin-top:3mm}
.panel .qr{width:30mm;text-align:center}
.panel .qr svg{margin:0 auto}`;
}
