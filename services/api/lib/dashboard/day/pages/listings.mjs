/**
 * Listings: every home on the public site as a card, with the clients who ask about it; and one home's page (its photos, facts, ad
 * licence, what the website counted, its clients). Prices and photos are the public listing's own (inventory.mjs): a price that is on
 * request is never shown as a number, whatever stands beside it. The clients are the ones this person may see (`leadsWith`).
 * Works without a script; day-homes.js sends a filter when it is picked and turns the photos.
 */
import { box, personName, avatar, homePhoto, homeTitle, empty, esc, icon } from '../parts.mjs';
import { dateShort, waitText, stageWord, DAY_MS } from '../texts.mjs';
import { waHref, telHref } from '../../render.mjs';
import { KINDS, kindOf, typeLabel, CATEGORY_LABELS, formatPrice, sortablePrice, propertyPath, absoluteUrl } from '../../../inventory.mjs';
import { fold, wordsOf } from '../../../fold.mjs';

const HERE = '/dashboard/day/listings';
const OLD_TABLE = '/dashboard/listings?look=old';
/** Clients on a home's page; the last line leads to the rest. */
const HOME_CLIENTS = 40;

export const HOME_TEXTS = Object.freeze({
  homes_1: ['1 home', 'عقار واحد'], homes_n: ['{n} homes', 'العقارات: {n}'], homes_of: ['{n} of {all} homes', '{n} من {all} عقارًا'],
  all: ['All', 'الكل'], k_house: ['Houses', 'منازل'], k_apartment: ['Apartments', 'شقق'], k_land: ['Land', 'أراضٍ'], k_building: ['Buildings', 'عمائر'],
  kind: ['Kind', 'النوع'], district: ['District', 'الحي'], any_district: ['Any district', 'كل الأحياء'], price: ['Price', 'السعر'], any_price: ['Any price', 'كل الأسعار'],
  p_0_2: ['Under SAR 2 million', 'أقل من 2 مليون ر.س'], p_2_5: ['SAR 2 to 5 million', 'من 2 إلى 5 ملايين ر.س'], p_5_10: ['SAR 5 to 10 million', 'من 5 إلى 10 ملايين ر.س'], p_10: ['Over SAR 10 million', 'أكثر من 10 ملايين ر.س'], p_ask: ['Price on request', 'السعر عند الطلب'],
  sale: ['Sale', 'العرض'], any_sale: ['Sale and off-plan', 'كل العروض'], state: ['State', 'الحالة'], any_state: ['Any state', 'كل الحالات'],
  st_available: ['Available', 'متاح'], st_reserved: ['Reserved', 'محجوز'], st_sold: ['Sold', 'مباع'], st_asked: ['Clients are asking', 'عليه طلبات'], st_quiet: ['Nobody asks yet', 'بلا طلبات'], st_licence: ['Ad licence to check', 'ترخيص الإعلان يحتاج مراجعة'],
  sort: ['Order', 'الترتيب'], by_asked: ['Most asked first', 'الأكثر طلبًا أولًا'], by_new: ['Newest first', 'الأحدث أولًا'], by_up: ['Lowest price first', 'الأقل سعرًا أولًا'], by_down: ['Highest price first', 'الأعلى سعرًا أولًا'],
  show: ['Show', 'عرض'], clear: ['Clear the filters', 'مسح التصفية'], licence_n: ['{n} with an ad licence to check', 'ترخيص الإعلان يحتاج مراجعة: {n}'],
  no_match: ['No home matches', 'لا يوجد عقار مطابق'], no_match_2: ['Take one filter away', 'أزل أحد خيارات التصفية'], no_homes: ['No homes are loaded', 'لم تُحمَّل العقارات'], no_homes_2: ['The list comes from the public site. Try again in a few minutes', 'القائمة تأتي من الموقع العام. حاول مجددًا بعد دقائق'],
  full_table: ['Every number and licence as a table, in the old look', 'كل الأرقام والتراخيص في جدول، بالشكل القديم'],
  c_1: ['1 client', 'عميل واحد'], c_n: ['{n} clients', 'العملاء: {n}'], c_wait: ['{n} waiting', 'بانتظار الرد: {n}'],
  beds: ['Bedrooms', 'غرف النوم'], baths: ['Bathrooms', 'دورات المياه'], sqm: ['{n} m²', '{n} م²'],
  photos: ['Photos', 'الصور'], photo_n: ['Photo {n} of {all}', 'الصورة {n} من {all}'], prev: ['Photo before', 'الصورة السابقة'], next: ['Next photo', 'الصورة التالية'],
  askers: ['Clients who ask', 'العملاء المهتمون'], askers_0: ['Nobody has asked about this home yet', 'لم يسأل أحد عن هذا العقار بعد'], askers_all: ['See them all in Pipeline', 'عرض الكل في الصفقات'],
  waiting: ['Waiting {t}', 'ينتظر منذ {t}'], a_missed: ['Missed call', 'مكالمة فائتة'], a_media: ['Sent a photo or a file', 'أرسل صورة أو ملفًا'],
  chat: ['Open the chat', 'فتح المحادثة'], whatsapp: ['WhatsApp', 'واتساب'], call: ['Call', 'اتصال'],
  facts: ['Facts', 'البيانات'], number: ['Number', 'الرقم'], city: ['City', 'المدينة'], type: ['Type', 'النوع'], area: ['Area', 'المساحة'], plot: ['Plot', 'مساحة الأرض'], year: ['Built in', 'سنة البناء'], floors: ['Floors', 'الأدوار'], project: ['Project', 'المشروع'], since: ['On the site since', 'على الموقع منذ'],
  licence: ['Ad licence', 'ترخيص الإعلان'], wafi: ['Wafi number', 'رقم وافي'], ends: ['ends {d}', 'ينتهي {d}'], f_no_ad_licence: ['missing', 'غير موجود'], f_expired: ['ended {d}', 'انتهى {d}'], f_wafi_missing: ['missing', 'غير موجود'],
  counted: ['On the website', 'على الموقع'], n_views: ['Page views', 'مشاهدات الصفحة'], n_gallery: ['Photos opened', 'فتح الصور'], n_tour: ['Tour opened', 'فتح الجولة'], n_brochure: ['Brochure downloads', 'تنزيل الكتيب'], n_wa_clicks: ['WhatsApp taps', 'ضغطات واتساب'],
  public_page: ['Public page', 'الصفحة العامة'], brochure: ['Brochure', 'الكتيب'], tour: ['Virtual tour', 'جولة افتراضية'], about: ['Description', 'الوصف'], back: ['All listings', 'كل العقارات'], not_here: ['This home is not on the site', 'هذا العقار ليس على الموقع'], not_here_2: ['It was taken off, or the number is wrong', 'أُزيل من الموقع أو أن الرقم غير صحيح'],
});

const num = (n) => Number(n).toLocaleString('en-US');
const fill = (words, values) => words.replace(/\{([a-z]+)\}/g, (all, key) => (Object.hasOwn(values, key) ? String(values[key]) : all));
const of = (pair, lang) => pair?.[lang] || pair?.en || pair?.ar || '';

/* ---------------- what the pages (and the search) say about a home ---------------- */

/** One district however it is written: "Al Shati", "Al-Shati District" and "Al Shati, Corniche" are `shati`. */
export function districtKey(listing) {
  const name = fold(of(listing?.location?.district, 'en'));
  const key = name.split(/[,،]/)[0].replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\b(al|district|suburb)\b/g, ' ').trim().replace(/\s+/g, ' ').replace(/\s\d+$/, '').replace(/h$/, '');
  return /[^\d\s]/.test(key) ? key : name.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * Whether every word stands somewhere in what the public page says of this home in short: title, place, project, kind, sale, and for a word
 * of three letters or more its number ("014"; a lone "5" stands in too many numbers).
 */
export function homeMatches(listing, words) {
  const pairs = [listing.title, listing.location?.district, listing.location?.city, listing.project?.name ?? listing.project, typeOf(listing), CATEGORY_LABELS[listing.category]];
  const joined = (list) => fold(list.filter((x) => typeof x === 'string').join('\n'));
  const said = joined(pairs.flatMap((p) => (typeof p === 'string' ? [p] : [p?.en, p?.ar])));
  const ids = joined([listing.id, listing.slug]);
  return words.length > 0 && words.every((w) => said.includes(w) || (w.length > 2 && ids.includes(w)));
}
const typeOf = (l) => ({ en: typeLabel(l.type, 'en'), ar: typeLabel(l.type, 'ar') });

const spec = (name, words, value) => (value ? `<span>${icon(name, 'sm')}<span class="vh">${esc(words)} </span><bdi>${esc(value)}</bdi></span>` : '');
const areaOf = (l) => (kindOf(l) === 'land' ? l.specs?.plotSqm ?? l.specs?.areaSqm : l.specs?.areaSqm ?? l.specs?.plotSqm) ?? null;
/** Bedrooms, bathrooms and area, each only when it is known. */
export const specsOf = (t, l) => `<span class="sp">${spec('bed-double', t('beds'), l.specs?.beds)}${spec('bath', t('baths'), l.specs?.baths)}${spec('maximize', t('area'), areaOf(l) ? fill(t('sqm'), { n: num(areaOf(l)) }) : null)}</span>`;
const placeOf = (t, l) => [of(l.location?.district, t.lang), l.category === 'buy' ? '' : of(CATEGORY_LABELS[l.category], t.lang)].filter(Boolean).join(' · ');
const clientsLine = (t, n, waiting) => (n ? `<span class="who">${esc(n === 1 ? t('c_1') : fill(t('c_n'), { n: num(n) }))}${waiting ? ` · <em>${esc(fill(t('c_wait'), { n: num(waiting) }))}</em>` : ''}</span>` : '');

/** A home as a card that is one link; the search shows the same. `asks`: `{ n, waiting }`. */
export function homeCard(t, l, asks = { n: 0, waiting: 0 }) {
  const state = l.status && l.status !== 'available' ? `<span class="st">${esc(Object.hasOwn(HOME_TEXTS, `st_${l.status}`) ? t(`st_${l.status}`) : l.status)}</span>` : '';
  return `<li class="home" data-home="${esc(l.id)}"><a href="${HERE}/${encodeURIComponent(l.id)}">${homePhoto(t, l)}<span class="tx">${state}<b class="pr"><bdi>${esc(formatPrice(l.price, t.lang))}</bdi></b><span class="ti" dir="auto">${esc(homeTitle(l, t.lang))}</span><span class="sub">${esc(placeOf(t, l))}</span>${specsOf(t, l)}${clientsLine(t, asks.n, asks.waiting)}</span></a></li>`;
}

export const HOME_STYLES = `
.homes { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 16px; }
.home > a { display: flex; flex-direction: column; block-size: 100%; overflow: hidden; border: 1px solid var(--line-2); border-radius: var(--r-card); background: var(--surface); transition: border-color .15s var(--ease); } .home > a:hover { border-color: var(--muted); }
.home .ph { aspect-ratio: 4 / 3; border-radius: 0; } .home .tx { position: relative; display: grid; align-content: start; gap: 4px; padding: 12px 16px 16px; min-inline-size: 0; }
.home .pr { font-size: var(--fs-lg); } .home .ti { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; text-align: -webkit-match-parent; text-align: match-parent; }
.sp { display: flex; flex-wrap: wrap; gap: 4px 12px; color: var(--text-2); font-size: var(--fs-sm); } .sp > span { display: inline-flex; align-items: center; gap: 4px; }
.who { color: var(--accent); font-weight: 500; font-size: var(--fs-sm); } .who em { font-style: normal; color: var(--attn); }
.home .st { position: absolute; inset-block-start: -36px; inset-inline-start: 12px; padding: 2px 10px; border-radius: 6px; background: var(--toast); color: var(--toast-t); font-size: var(--fs-xs); }
@media (max-width: 760px) {
  .homes { grid-template-columns: minmax(0, 1fr); gap: 10px; } .home > a { flex-direction: row; } .home .ph { inline-size: 124px; aspect-ratio: auto; min-block-size: 124px; flex: none; } .home .tx { flex: 1; padding: 10px 14px 12px; gap: 2px; }
  .home .pr { font-size: var(--fs-md); } .home .st { position: static; justify-self: start; }
}
`;

/* ---------------- who asks ---------------- */

/** Who waits, by lead: the one order of the new look (needs.mjs), the ones longer than a week after it. */
function waitersOf(c) {
  const { list, late } = c.section('listings.waiting', () => c.needs(), { list: [], late: [] });
  return new Map([...list, ...late].filter((n) => n.lead).map((n) => [n.lead.lead_id, n]));
}
/** Listing id → `{ n, waiting }`, over the clients this person may see. */
export function asksOf(c) {
  const waiters = waitersOf(c);
  const by = new Map();
  for (const lead of c.section('listings.clients', () => c.leadsWith({ withHome: true }), [])) {
    const a = by.get(lead.listing_id) ?? { n: 0, waiting: 0 };
    a.n += 1;
    if (waiters.has(lead.lead_id)) a.waiting += 1;
    by.set(lead.listing_id, a);
  }
  return by;
}

/* ---------------- the filters ---------------- */

const PRICES = Object.freeze({ '0-2': [0, 2e6, 'p_0_2'], '2-5': [2e6, 5e6, 'p_2_5'], '5-10': [5e6, 1e7, 'p_5_10'], '10-': [1e7, Infinity, 'p_10'], ask: [null, null, 'p_ask'] });
const STATES = ['available', 'reserved', 'sold'];
const SORTS = Object.freeze({ price_up: 'by_up', price_down: 'by_down', new: 'by_new' });
const hidden = (l) => sortablePrice(l) === Number.MAX_SAFE_INTEGER;
const inPrice = (l, key) => (key === 'ask' ? hidden(l) : !hidden(l) && sortablePrice(l) >= PRICES[key][0] && sortablePrice(l) < PRICES[key][1]);
/** A price nobody may see stands last, whichever way the prices run. */
const byPrice = (way) => (a, b) => hidden(a) - hidden(b) || (sortablePrice(a) - sortablePrice(b)) * way;

function askedFor(c, all) {
  const get = (key) => c.url.searchParams.get(key) ?? '';
  const one = (key, known) => (known.includes(get(key)) ? get(key) : '');
  return {
    q: get('q').slice(0, 100).trim(), kind: one('kind', KINDS), d: one('d', all.map(districtKey)), price: one('price', Object.keys(PRICES)),
    sale: one('sale', all.map((l) => l.category)), state: one('state', [...STATES, 'asked', 'quiet', 'licence']), sort: one('sort', Object.keys(SORTS)),
  };
}
const address = (f) => { const sp = new URLSearchParams(Object.entries(f).filter(([, v]) => v)); return sp.size ? `${HERE}?${sp}` : HERE; };

const select = (name, label, first, options, now) => `<select class="field${now ? ' on' : ''}" name="${name}" aria-label="${esc(label)}"><option value="">${esc(first)}</option>${options}</select>`;
const option = (value, words, now) => `<option value="${esc(value)}"${value === now ? ' selected' : ''}>${esc(words)}</option>`;

/** The districts by city, the city with the most homes first; each under its shortest name. */
function districts(t, all, now) {
  const cities = new Map();
  for (const l of all) {
    const city = of(l.location?.city, t.lang);
    const map = cities.get(city) ?? new Map();
    const key = districtKey(l);
    const name = of(l.location?.district, t.lang);
    const d = map.get(key) ?? { name, n: 0 };
    map.set(key, { name: name.length < d.name.length ? name : d.name, n: d.n + 1 });
    cities.set(city, map);
  }
  const size = (map) => [...map.values()].reduce((n, d) => n + d.n, 0);
  return [...cities].sort((a, b) => size(b[1]) - size(a[1])).map(([city, map]) => `<optgroup label="${esc(city)}">${
    [...map].sort((a, b) => a[1].name.localeCompare(b[1].name, t.lang)).map(([key, d]) => option(key, `${d.name} · ${num(d.n)}`, now)).join('')}</optgroup>`).join('');
}

function filterForm(t, all, f) {
  const sales = [...new Set(all.map((l) => l.category))].filter((s) => Object.hasOwn(CATEGORY_LABELS, s));
  const states = STATES.filter((s) => s === 'available' || all.some((l) => l.status === s));
  return `<form class="flt" id="filters" method="get" action="${HERE}" autocomplete="off" data-filters>${f.kind ? `<input type="hidden" name="kind" value="${esc(f.kind)}">` : ''}${f.q ? `<input type="hidden" name="q" value="${esc(f.q)}">` : ''}${
    select('d', t('district'), t('any_district'), districts(t, all, f.d), f.d)}${
    select('price', t('price'), t('any_price'), Object.entries(PRICES).map(([k, p]) => option(k, t(p[2]), f.price)).join(''), f.price)}${
    select('sale', t('sale'), t('any_sale'), sales.map((s) => option(s, of(CATEGORY_LABELS[s], t.lang), f.sale)).join(''), f.sale)}${
    select('state', t('state'), t('any_state'), [...states, 'asked', 'quiet', 'licence'].map((s) => option(s, t(`st_${s}`), f.state)).join(''), f.state)}${
    select('sort', t('sort'), t('by_asked'), Object.entries(SORTS).map(([k, w]) => option(k, t(w), f.sort)).join(''), f.sort)}<button class="btn" type="submit" data-go-f>${esc(t('show'))}</button></form>`;
}

const LIST_STYLES = `
.kinds { display: flex; gap: 2px; padding: 2px; border-radius: var(--r-row); background: var(--raised); overflow-x: auto; scrollbar-width: none; }
.kinds a { display: flex; align-items: center; justify-content: center; gap: 6px; min-block-size: 32px; padding: 0 12px; border-radius: var(--r-ctl); color: var(--text-2); white-space: nowrap; } .kinds a:hover { color: var(--text); }
.kinds a b { font-weight: 400; font-variant-numeric: tabular-nums; } .kinds a[aria-current] { background: var(--surface); color: var(--sel-t); font-weight: 500; box-shadow: 0 0 0 1px var(--accent); }
.bar { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-block-end: 20px; } .flt { display: flex; flex-wrap: wrap; gap: 8px; } .flt .field { max-inline-size: 190px; } .flt .on { border-color: var(--accent); color: var(--sel-t); font-weight: 500; }
.clear, .old-t { color: var(--accent); font-weight: 500; } .clear:hover, .old-t:hover { text-decoration: underline; } .old-t { display: inline-block; margin-block-start: 20px; }
.page-h .sub a { color: var(--accent); }
@media (max-width: 760px) {
  .page-h { margin-block-end: 12px; } .bar { gap: 10px; margin-block-end: 14px; } .kinds { inline-size: 100%; } .kinds a { flex: 1 0 auto; min-block-size: 44px; padding: 0 10px; }
  .flt { flex-wrap: nowrap; inline-size: calc(100% + 32px); margin-inline: -16px; padding-inline: 16px; overflow-x: auto; scrollbar-width: none; } .flt .field { flex: none; max-inline-size: 170px; } .clear, .old-t { display: inline-flex; align-items: center; min-block-size: 44px; } .old-t { margin-block-start: 8px; }
}
`;

function listView(c) {
  const { t, now } = c;
  const all = c.inventory?.all?.() ?? [];
  const f = askedFor(c, all);
  // The order of the old table: most asked, then WhatsApp taps, then views.
  const rows = c.section('listings.numbers', () => c.homeNumbers(), []);
  const place = new Map(rows.map((r, i) => [r.listing_id, i]));
  const flagged = new Set(rows.filter((r) => r.flags.length).map((r) => r.listing_id));
  const asks = asksOf(c);
  const words = wordsOf(f.q);
  const test = {
    q: (l) => homeMatches(l, words), kind: (l) => kindOf(l) === f.kind, d: (l) => districtKey(l) === f.d, price: (l) => inPrice(l, f.price), sale: (l) => l.category === f.sale,
    state: (l) => (f.state === 'asked' ? asks.has(l.id) : f.state === 'quiet' ? !asks.has(l.id) : f.state === 'licence' ? flagged.has(l.id) : l.status === f.state),
  };
  const pass = (l, but = '') => Object.keys(test).every((k) => k === but || !f[k] || test[k](l));
  const sorts = {
    '': (a, b) => (asks.get(b.id)?.n ?? 0) - (asks.get(a.id)?.n ?? 0) || (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0),
    price_up: byPrice(1), price_down: byPrice(-1), new: (a, b) => String(b.listedAt ?? '').localeCompare(String(a.listedAt ?? '')),
  };
  const shown = all.filter((l) => pass(l)).sort(sorts[f.sort]);
  const near = all.filter((l) => pass(l, 'kind'));
  const tab = (kind, n) => `<a href="${esc(address({ ...f, kind }))}"${kind === f.kind ? ' aria-current="true"' : ''}>${esc(t(kind ? `k_${kind}` : 'all'))} <b>${num(n)}</b></a>`;
  const kinds = KINDS.map((k) => [k, near.filter((l) => kindOf(l) === k).length]).filter(([k, n]) => n || k === f.kind || all.some((l) => kindOf(l) === k));
  const filtered = Object.entries(f).some(([k, v]) => v && k !== 'sort');
  const count = filtered ? fill(t('homes_of'), { n: num(shown.length), all: num(all.length) }) : all.length === 1 ? t('homes_1') : fill(t('homes_n'), { n: num(all.length) });
  const licence = flagged.size ? ` · <a href="${esc(address({ state: 'licence' }))}">${esc(fill(t('licence_n'), { n: num(flagged.size) }))}</a>` : '';
  const none = filtered ? empty('building-2', t('no_match'), t('no_match_2')) : empty('building-2', t('no_homes'), t('no_homes_2'));
  return {
    title: t('listings'),
    top: `<div class="page-h"><h1>${esc(t('listings'))}</h1></div><div class="bar"><nav class="kinds" id="kinds" data-again aria-label="${esc(t('kind'))}">${tab('', near.length)}${kinds.map(([k, n]) => tab(k, n)).join('')}</nav>${filterForm(t, all, f)}${filtered || f.sort ? `<a class="clear" href="${HERE}">${esc(t('clear'))}</a>` : ''}</div>`,
    body: `<p class="sum">${f.q ? `<b><bdi>${esc(f.q)}</bdi></b> · ` : ''}${esc(count)}${licence}</p>${shown.length ? `<ul class="homes">${shown.map((l) => homeCard(t, l, asks.get(l.id))).join('')}</ul>` : none}<a class="old-t" href="${OLD_TABLE}">${esc(t('full_table'))}</a>`,
    styles: `${LIST_STYLES}.sum { margin-block-end: 12px; color: var(--text-2); } .sum a { color: var(--accent); } @media (max-width: 760px) { .sum { margin-block-end: 0; } .sum a { display: inline-block; padding-block: 12px; } }`,
  };
}

export const listingsPage = { texts: HOME_TEXTS, styles: HOME_STYLES, script: '/dashboard/day-homes.js', render: listView };

/* ---------------- one home ---------------- */

const ONE_STYLES = `
.crumb { display: inline-flex; align-items: center; gap: 4px; min-block-size: 36px; color: var(--accent); font-weight: 500; } .crumb .i { transform: scaleX(-1); } [dir=rtl] .crumb .i { transform: none; }
.one-h { display: grid; gap: 8px; } .one-h h1 { overflow-wrap: anywhere; } .one-h .pr { font-size: 20px; } .one-h .sp { font-size: var(--fs-base); } .one-h .acts { margin-block-start: 4px; } .one-h .st { justify-self: start; padding: 2px 10px; border-radius: 6px; background: var(--toast); color: var(--toast-t); font-size: var(--fs-sm); }
.gal { min-inline-size: 0; } .view { position: relative; } .strip { display: flex; overflow-x: auto; scroll-snap-type: x mandatory; border-radius: var(--r-card); scrollbar-width: none; background: var(--raised); } .strip::-webkit-scrollbar { display: none; }
.strip .ph { flex: 0 0 100%; aspect-ratio: 16 / 10; max-block-size: 64dvh; border-radius: 0; scroll-snap-align: start; scroll-snap-stop: always; scroll-margin-block-start: 100px; } .strip .ph img { object-fit: contain; }
.view .icon-btn { position: absolute; inset-block-start: calc(50% - 22px); inline-size: 44px; block-size: 44px; background: var(--surface); color: var(--text); box-shadow: var(--shadow-1); } .view [data-prev] { inset-inline-start: 12px; } .view [data-next] { inset-inline-end: 12px; } .view .icon-btn:disabled { opacity: .4; cursor: default; }
.view .at { position: absolute; inset-block-end: 12px; inset-inline-end: 12px; padding: 2px 10px; border-radius: 6px; background: var(--toast); color: var(--toast-t); font-size: var(--fs-sm); font-variant-numeric: tabular-nums; }
.thumbs { display: flex; gap: 8px; margin-block-start: 8px; } .thumbs a { flex: 1 1 0; max-inline-size: 104px; border-radius: 8px; } .thumbs .ph { aspect-ratio: 4 / 3; } .thumbs a[aria-current] { outline: 2px solid var(--accent); outline-offset: 2px; }
.facts { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px 20px; margin: 0; padding: 0 16px 16px; } .facts dt { color: var(--text-2); } .facts dd { margin: 0; overflow-wrap: anywhere; } .facts .no { color: var(--attn); font-weight: 500; }
.nums { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; padding: 0 16px 16px; } .nums b { display: block; font-size: 20px; font-variant-numeric: tabular-nums; } .nums span { color: var(--text-2); font-size: var(--fs-sm); }
.ask { display: grid; grid-template-columns: minmax(0, 1fr); } .ask li { position: relative; display: flex; align-items: center; gap: 12px; padding: 10px 8px 10px 16px; border-block-start: 1px solid var(--line); } [dir=rtl] .ask li { padding: 10px 16px 10px 8px; } .ask li:hover { background: var(--raised); } .ask li:last-child { border-end-start-radius: var(--r-card); border-end-end-radius: var(--r-card); } .ask .nm { font-weight: 500; } .ask .nm::after { content: ''; position: absolute; inset: 0; } .ask .icon-btn { z-index: 1; } .ask .nm:hover { text-decoration: underline; } .ask time { color: var(--attn); font-weight: 500; }
.about { padding: 0 16px 16px; white-space: pre-line; max-inline-size: 72ch; }
.p-home main { display: grid; grid-template-columns: minmax(0, 1fr) minmax(320px, 400px); grid-template-rows: auto auto auto 1fr; align-items: start; gap: 20px 24px; } .p-home .crumb, .p-home .one-h { grid-column: 1 / -1; } .p-home .crumb { justify-self: start; margin-block-end: -12px; }
.p-home #live { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; } @media (min-width: 1101px) { .p-home #live { grid-column: 2; grid-row: 3 / span 2; } } .more-h { display: grid; gap: 16px; min-inline-size: 0; } .p-home .flash { grid-column: 1 / -1; }
@media (max-width: 1100px) { .p-home main { grid-template-columns: minmax(0, 1fr); grid-template-rows: none; } .p-home #live, .more-h { gap: 16px; } }
@media (max-width: 760px) { .p-home main { gap: 16px; } .crumb { min-block-size: 44px; } .p-home .gal { order: -1; margin: -16px -16px 0; } .strip { border-radius: 0; } .strip .ph { aspect-ratio: 4 / 3; } .strip .ph img { object-fit: cover; } .thumbs, .view .icon-btn { display: none; } .ask .icon-btn { inline-size: 44px; block-size: 44px; } }
`;

function gallery(t, l) {
  const all = l.images ?? [];
  if (!all.some((i) => i?.src)) return `<div class="gal">${homePhoto(t, null, { className: 'none' })}</div>`;
  const says = (i) => fill(t('photo_n'), { n: i + 1, all: all.length });
  const alt = (image, i) => `${says(i)}${of(image.alt, t.lang) ? `: ${of(image.alt, t.lang)}` : ''}`;
  const turn = (way, name, words) => `<button class="icon-btn" type="button" data-${way} aria-label="${esc(t(words))}" hidden>${icon(name, 'dir')}</button>`;
  return `<section class="gal" aria-label="${esc(t('photos'))}" data-gallery><div class="view"><div class="strip" tabindex="0" data-strip>${
    all.map((image, i) => homePhoto(t, l, { n: i + 1, large: true, lazy: i > 0, alt: alt(image, i), id: `photo-${i + 1}` })).join('')}</div>${
    all.length > 1 ? `${turn('prev', 'chevron-left', 'prev')}${turn('next', 'chevron-right', 'next')}<span class="at" aria-hidden="true"><bdi dir="ltr"><span data-at>1</span> / ${all.length}</bdi></span>` : ''}</div>${
    all.length > 1 ? `<nav class="thumbs" aria-label="${esc(t('photos'))}">${all.map((image, i) => `<a href="#photo-${i + 1}" data-to="${i}"${i ? '' : ' aria-current="true"'}>${homePhoto(t, l, { n: i + 1, alt: says(i) })}</a>`).join('')}</nav>` : ''}</section>`;
}

const chatIds = new WeakMap();
/** The ids of the chats this person may open, read once for a page; none when they cannot be read. */
function ownChats(c) {
  if (!chatIds.has(c)) chatIds.set(c, new Set(c.inbox ? c.section('reach.chats', () => c.chats(), []).map((x) => x.lead_id) : []));
  return chatIds.get(c);
}
/** The ways to a client: the chat here when it is on this person's own list (a colleague's own number is not), else WhatsApp itself; and a call. */
export function reach(c, lead) {
  const { t } = c;
  const tel = telHref(lead.phone_e164);
  const way = (href, name, words, more = '') => `<a class="icon-btn" href="${esc(href)}"${more} aria-label="${esc(t(words))}">${icon(name)}</a>`;
  const talk = ownChats(c).has(lead.lead_id) ? way(c.href('chat', lead.lead_id), 'message-circle', 'chat') : tel ? way(waHref(lead.phone_e164), 'message-circle', 'whatsapp', ' rel="noreferrer"') : '';
  return `${talk}${tel ? way(tel, 'phone', 'call') : ''}`;
}

function askersBox(c, l) {
  const { t } = c;
  const waiters = waitersOf(c);
  const leads = c.section('listing.clients', () => c.leadsWith({ listingId: l.id }), null);
  if (leads === null) return box({ id: 'askers', title: t('askers'), body: empty('circle-alert', t('part_failed'), t('part_failed_2')) });
  const last = (x) => Math.max(Number(x.last_msg_ts) || 0, Number(x.created) || 0);
  const order = [...waiters.keys()];
  const rank = (x) => (waiters.has(x.lead_id) ? order.indexOf(x.lead_id) : Infinity);
  const sorted = [...leads].sort((a, b) => (rank(a) === rank(b) ? last(b) - last(a) : rank(a) - rank(b)));
  const row = (lead) => {
    const need = waiters.get(lead.lead_id);
    const said = need?.text ? need.text : need?.missed ? t('a_missed') : need?.media ? t('a_media') : '';
    const wait = need?.ms ? `<time>${esc(fill(t('waiting'), { t: waitText(need.ms, t.lang) }))}</time>` : '';
    return `<li>${avatar(lead.name)}<div class="grow"><a class="nm" href="${esc(c.href('client', lead.lead_id))}">${personName(t, lead.name, lead.phone_e164)}</a><span class="sub">${[wait, esc(stageWord(t, lead.stage))].filter(Boolean).join(' · ')}</span>${said ? `<span class="sub" dir="auto">${esc(said)}</span>` : ''}</div>${reach(c, lead)}</li>`;
  };
  const rest = sorted.length > HOME_CLIENTS ? `<p class="rest"><a href="${esc(`${c.href('pipeline')}?${new URLSearchParams({ list: '1', q: l.id })}`)}">${esc(t('askers_all'))}</a></p>` : '';
  return box({ id: 'askers', title: `${t('askers')}${sorted.length ? ` ${num(sorted.length)}` : ''}`, body: sorted.length ? `<ul class="ask">${sorted.slice(0, HOME_CLIENTS).map(row).join('')}</ul>${rest}` : empty('users', t('askers_0')) });
}

/** The ad licence: its number and last day, or what is wrong with it (the flags of the old table). */
function licenceRows(t, l, flags) {
  const day = l.licence?.adExpiry ? Date.parse(`${l.licence.adExpiry}T12:00:00+03:00`) : NaN;
  const d = Number.isFinite(day) ? `${dateShort(day, t.lang)} ${new Date(day).getUTCFullYear()}` : String(l.licence?.adExpiry ?? '');
  const warn = (words) => `<span class="no">${esc(words)}</span>`;
  const ad = flags.includes('no_ad_licence') ? warn(t('f_no_ad_licence')) : `<bdi>${esc(l.licence.adNumber)}</bdi>`;
  const end = !d ? '' : flags.includes('expired') ? warn(fill(t('f_expired'), { d })) : flags.includes('expiring_30d') ? warn(fill(t('ends'), { d })) : esc(fill(t('ends'), { d }));
  const wafi = flags.includes('wafi_missing') ? warn(t('f_wafi_missing')) : l.licence?.wafiNumber ? `<bdi>${esc(l.licence.wafiNumber)}</bdi>` : '';
  return [[t('licence'), [ad, end].filter(Boolean).join(' · ')], [t('wafi'), wafi]];
}

function oneView(c) {
  const { t } = c;
  const l = c.homeOf(c.id);
  const crumb = `<a class="crumb" href="${HERE}">${icon('chevron-right')}${esc(t('back'))}</a>`;
  if (!l) return { status: 404, title: t('listings'), top: crumb, body: empty('building-2', t('not_here'), t('not_here_2')) };
  const numbers = c.section('listing.numbers', () => c.homeNumbers().find((r) => r.listing_id === l.id) ?? null, null);
  const link = (url, words, name) => { const to = /^(https:\/\/|\/(?!\/))/i.test(String(url ?? '')) ? absoluteUrl(url, c.siteUrl) : ''; return to ? `<a class="btn" href="${esc(to)}" target="_blank" rel="noopener noreferrer">${icon(name)}${esc(words)}</a>` : ''; };
  const state = l.status && l.status !== 'available' ? `<span class="st">${esc(Object.hasOwn(HOME_TEXTS, `st_${l.status}`) ? t(`st_${l.status}`) : l.status)}</span>` : '';
  const area = (n) => (n ? esc(fill(t('sqm'), { n: num(n) })) : '');
  const listed = Date.parse(l.listedAt ?? '');
  const facts = [
    [t('number'), `<bdi>${esc(l.id)}</bdi>`], [t('type'), esc(of(typeOf(l), t.lang))], [t('sale'), esc(of(CATEGORY_LABELS[l.category], t.lang))], [t('state'), esc(Object.hasOwn(HOME_TEXTS, `st_${l.status}`) ? t(`st_${l.status}`) : l.status ?? '')],
    [t('district'), esc(of(l.location?.district, t.lang))], [t('city'), esc(of(l.location?.city, t.lang))], [t('project'), esc(typeof l.project === 'string' ? l.project : of(l.project?.name ?? l.project, t.lang))],
    [t('area'), area(l.specs?.areaSqm)], [t('plot'), area(l.specs?.plotSqm)], [t('floors'), esc(l.specs?.floors ?? '')], [t('year'), esc(l.specs?.yearBuilt ?? '')],
    [t('since'), Number.isFinite(listed) ? esc(`${dateShort(listed, t.lang)} ${new Date(listed).getUTCFullYear()}`) : ''], ...(numbers ? licenceRows(t, l, numbers.flags) : []),
  ].filter(([, v]) => v).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('');
  const counted = numbers ? box({ id: 'counted', title: t('counted'), body: `<div class="nums">${['views', 'gallery', 'wa_clicks', ...(l.brochureUrl ? ['brochure'] : []), ...(l.virtualTourUrl ? ['tour'] : [])].map((k) => `<div><b>${num(numbers[k])}</b><span>${esc(t(`n_${k}`))}</span></div>`).join('')}</div>` }) : '';
  const about = of(l.description, t.lang);
  return {
    title: homeTitle(l, t.lang),
    pageClass: 'p-home',
    top: `${crumb}<header class="one-h">${state}<h1 dir="auto">${esc(homeTitle(l, t.lang))}</h1><b class="pr"><bdi>${esc(formatPrice(l.price, t.lang))}</bdi></b>${specsOf(t, l)}<div class="acts">${link(propertyPath(l.slug, t.lang), t('public_page'), 'external-link')}${link(l.brochureUrl, t('brochure'), 'file-text')}${link(l.virtualTourUrl, t('tour'), 'play')}</div></header>${gallery(t, l)}`,
    body: `${askersBox(c, l)}${counted}`,
    after: `<div class="more-h">${box({ id: 'facts', title: t('facts'), body: `<dl class="facts">${facts}</dl>` })}${about ? box({ id: 'about', title: t('about'), body: `<p class="about" dir="auto">${esc(about)}</p>` }) : ''}</div>`,
  };
}

export const listingPage = { texts: HOME_TEXTS, styles: ONE_STYLES + HOME_STYLES.split('\n').filter((r) => r.startsWith('.sp')).join('\n'), script: '/dashboard/day-homes.js', render: oneView };
