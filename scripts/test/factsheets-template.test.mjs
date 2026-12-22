// scripts/factsheets/template.mjs: the HTML of a listing's fact sheet (PR-5). What it may show (only the public page's
// fields), how listing text gets in (cleaned and escaped), the price text (the site's own formatPrice), the QR target (the
// listing's public page in that language), the fonts (the repo's only) and the page's isolation (no script, no network).
// Fixtures only: a fake site on example.test and made-up listings; the last test renders every row of the real
// listings.json with fake asset URLs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  renderFactsheet, publicView, siteView, cleanText, escapeHtml, pageUrlFor, validSlug, PUBLIC_FIELDS, FONT_FILES, FONTS_BY_LANG,
  FAMILIES, CATEGORY_LABEL, KIND_LABEL,
} from '../factsheets/template.mjs';
import { formatPrice, formatSubsidisedPrice } from '../../src/lib/i18n.ts';
import { encodeQr, qrSvgPath } from '../../src/lib/qr.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cp = (...codes) => String.fromCodePoint(...codes);
const RLO = cp(0x202e);
const LRI = cp(0x2066);
const LRM = cp(0x200e);
const RLM = cp(0x200f);
const LS = cp(0x2028);
const HOUSE = cp(0x1f3e0);
const SPARKLES = cp(0x2728);
const FLAG_SA = cp(0x1f1f8, 0x1f1e6);

const SITE = {
  name: 'Bona', nameAr: 'بونا', legalName: 'Bona Real Estate', url: 'https://example.test',
  phone: { e164: '+966500000001', display: '+966 50 000 0001' },
  whatsapp: { e164: '+966500000001', display: '+966 50 000 0001', wa: '966500000001' },
  email: 'info@example.test',
  licences: { fal: '1000000001', cr: null },
  advertiser: { name: { en: 'Test Broker', ar: 'وسيط تجريبي' }, fal: '1000000002', phone: '+966500000008' },
  analytics: { ga4: 'G-NOT-PRINTED' },
};
const FONTS = Object.fromEntries(Object.keys(FONT_FILES).map((k) => [k, `file:///fonts/${FONT_FILES[k]}`]));
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 2"><title>Bona</title><path d="M0 0h10v2H0z"/></svg>';
const PHOTOS = [
  { url: 'file:///work/img/BONA-900-0.jpg', focus: { x: 0.5, y: 0.8 } },
  { url: 'file:///work/img/BONA-900-1.jpg' }, { url: 'file:///work/img/BONA-900-2.jpg' },
  { url: 'file:///work/img/BONA-900-3.jpg' }, { url: 'file:///work/img/BONA-900-4.jpg' },
];
const DATE = new Date('2026-12-22T09:00:00Z');

function listing(over = {}) {
  return {
    id: 'BONA-900', slug: 'garden-villa-test-district', status: 'available', category: 'buy', type: 'villa', kind: 'house',
    title: { en: 'Garden Villa, Test District', ar: 'فيلا بحديقة، حي التجربة' },
    location: { district: { en: 'Test District', ar: 'حي التجربة' }, city: { en: 'Jeddah', ar: 'جدة' }, country: { en: 'Saudi Arabia', ar: 'المملكة العربية السعودية' }, countryCode: 'SA' },
    price: { amount: 4250000, currency: 'SAR', from: false, period: null, onRequest: false },
    specs: { beds: 5, baths: 6, areaSqm: 540, plotSqm: 600, yearBuilt: null, floors: 2 },
    images: [{ src: 'https://tk-storage.azoz.uk/tk-estate-media/media/x/a.jpg', thumb: null, alt: { en: 'Front', ar: 'الواجهة' } }],
    description: { en: 'A quiet villa with a garden.\n\nClose to schools.', ar: 'فيلا هادئة بحديقة.\n\nقريبة من المدارس.' },
    highlights: { en: ['Garden', 'Pool'], ar: ['حديقة', 'مسبح'] },
    virtualTourUrl: null, brochureUrl: null, project: null, unit: null, map: null, mapPrecision: null, licence: null,
    sourceRef: 'VIL-999', listedAt: '2026-12-01', featured: false,
    ...over,
  };
}
const render = (l, lang, assets = {}) => renderFactsheet({ listing: l, lang, site: SITE, assets: { fonts: FONTS, logoSvg: LOGO, photos: PHOTOS, ...assets }, date: DATE });

test('publicView: only the fields the public page prints; unknown, private and nested extras are dropped', () => {
  const l = listing({
    ownerPhone: '966500000009', internalNotes: 'INTERNAL-NOTE-XYZ', _intake: { caption: 'CAPTION-SECRET', pdfSha256: 'abc' },
    price: { amount: 4250000, currency: 'SAR', from: false, period: null, onRequest: false, uncappedAmount: 98765432 },
    licence: { adNumber: 'AD-1', adExpiry: '2027-01-31', wafiNumber: null, escrowAccount: 'ESCROW-123' },
    images: [{ src: 'https://tk-storage.azoz.uk/tk-estate-media/media/x/a.jpg', thumb: null, alt: { en: 'A' }, secret: 'IMG-SECRET', focus: { x: 0.1, y: 0.2, z: 9 } }],
    specs: { beds: 5, baths: 'six', areaSqm: Infinity, plotSqm: 600, rawDeed: 'DEED-1' },
  });
  const v = publicView(l);
  for (const k of Object.keys(v)) assert.ok(k in PUBLIC_FIELDS, `field ${k}`);
  for (const k of ['ownerPhone', 'internalNotes', '_intake', 'sourceRef', 'map', 'listedAt', 'featured', 'virtualTourUrl', 'brochureUrl']) assert.equal(k in v, false, k);
  assert.deepEqual(v.price, { amount: 4250000, currency: 'SAR', from: false, onRequest: false });
  assert.deepEqual(v.licence, { adNumber: 'AD-1', adExpiry: '2027-01-31' });
  assert.deepEqual(v.images, [{ src: 'https://tk-storage.azoz.uk/tk-estate-media/media/x/a.jpg', focus: { x: 0.1, y: 0.2 } }]);
  assert.deepEqual(v.specs, { beds: 5, plotSqm: 600 }, 'a number must be a finite number');
  assert.deepEqual(Object.keys(siteView(SITE)).sort(), ['advertiser', 'email', 'legalName', 'licences', 'name', 'nameAr', 'phone', 'url', 'whatsapp']);
  assert.equal('phone' in siteView(SITE).advertiser, false, 'the advertiser\'s own number is not on the page');

  for (const lang of ['en', 'ar']) {
    const { html } = render(l, lang);
    for (const secret of ['966500000009', '500000009', 'INTERNAL-NOTE-XYZ', 'CAPTION-SECRET', '98765432', '98,765,432', 'ESCROW-123', 'IMG-SECRET', 'DEED-1', 'VIL-999', '500000008', 'G-NOT-PRINTED']) {
      assert.equal(html.includes(secret), false, `${lang}: ${secret} must not be in the sheet`);
    }
  }
});

test('escaping: markup, quotes and ampersands in listing text stay text; the page has one style block, no script, only its own images', () => {
  const hostile = '<script>alert(1)</script> "q" \'a\' & <b>b</b> "><img src=x onerror=alert(1)> </style><style>body{display:none}</style>';
  const l = listing({
    title: { en: hostile, ar: hostile }, description: { en: hostile, ar: hostile }, highlights: { en: [hostile], ar: [hostile] },
    location: { district: { en: hostile, ar: hostile }, city: { en: 'Jeddah', ar: 'جدة' }, country: { en: 'Saudi Arabia', ar: 'السعودية' } },
    project: { name: { en: hostile, ar: hostile }, developer: { en: hostile, ar: hostile } }, unit: { floor: hostile, block: hostile, unitRef: hostile },
    photoNote: { en: hostile, ar: hostile }, licence: { adNumber: hostile, adExpiry: '2027-01-31', wafiNumber: hostile },
  });
  for (const lang of ['en', 'ar']) {
    const { html } = render(l, lang);
    assert.doesNotMatch(html, /<script/i);
    assert.equal((html.match(/<style>/g) ?? []).length, 1);
    assert.equal((html.match(/<\/style>/g) ?? []).length, 1);
    assert.equal((html.match(/<b>/g) ?? []).length, 1, 'only the template\'s own <b> (project name)');
    const imgs = html.match(/<img\b[^>]*>/g) ?? [];
    assert.equal(imgs.length, 5);
    for (const tag of imgs) assert.match(tag, /^<img class="(cover-img|ph-img)" src="file:\/\/\/work\/img\/BONA-900-\d\.jpg" alt="" style="object-position:\d+% \d+%">$/);
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &quot;q&quot; &#39;a&#39; &amp; &lt;b&gt;b&lt;/b&gt;'), lang);
    for (const tag of html.match(/<[a-z][^>]*>/gi) ?? []) assert.doesNotMatch(tag, /\son[a-z]+\s*=/i, `no event handler attribute: ${tag}`);
  }
});

test('cleaning: bidi marks, control characters and emoji are taken out; a very long word is capped and may wrap anywhere', () => {
  const title = `${RLO}Villa${LRM}${RLM} ${LRI}Beach${cp(0x2069)}${LS}${cp(0)}${cp(7)} ${HOUSE} ${SPARKLES} ${FLAG_SA}${cp(0xfe0f)}`;
  assert.equal(cleanText(title), 'Villa Beach');
  const l = listing({ title: { en: title, ar: `${RLO}فيلا ${HOUSE}` }, description: { en: 'x'.repeat(5000), ar: 'س'.repeat(5000) } });
  for (const lang of ['en', 'ar']) {
    const { html } = render(l, lang);
    for (const c of [RLO, LRI, cp(0x2069), LRM, RLM, LS, cp(0), cp(7), cp(0xfe0f)]) assert.equal(html.includes(c), false, `${lang}: U+${c.codePointAt(0).toString(16)}`);
    assert.doesNotMatch(html, /\p{Extended_Pictographic}|\p{Regional_Indicator}/u, `${lang}: no emoji at all`);
    assert.match(html, /\.t,p,li,dd,h1,h2,h3\{overflow-wrap:anywhere/, 'long words wrap instead of widening the page');
    const prose = html.match(/<div class="prose">([\s\S]*?)<\/div>/)[1].replace(/<[^>]+>/g, '');
    assert.ok([...prose].length <= 1301, `${lang}: description capped (${[...prose].length})`);
  }
  const long = 'a'.repeat(500);
  const h1 = render(listing({ title: { en: long, ar: long } }), 'en').html.match(/<h1 class="title t">([^<]*)<\/h1>/)[1];
  assert.equal([...h1].length, 141, 'title capped at 140 characters and an ellipsis');
  assert.equal(cleanText('one two three four', 15), 'one two three…', 'cut at a word');
  assert.equal(cleanText('a\n\n\n\nb  c', 50, { keepLines: true }), 'a\n\nb c');
});

test('Arabic sheet: lang ar, dir rtl, Western digits in the price as on the site; the English sheet ltr', () => {
  const ar = render(listing(), 'ar').html;
  const en = render(listing(), 'en').html;
  assert.match(ar, /^<!doctype html>\n<html lang="ar" dir="rtl">/);
  assert.match(en, /^<!doctype html>\n<html lang="en" dir="ltr">/);
  const price = ar.match(/<p class="price" data-price>([^<]*)<\/p>/)[1];
  assert.equal(price, '4,250,000 ر.س');
  assert.doesNotMatch(price, /[٠-٩]/, 'no Arabic-Indic digits: the page prints prices in Western digits');
  assert.match(ar, /<dd>540 م²<\/dd>/);
});

test('price band: exactly the page\'s formatPrice and Sakani line, "from", on request, rent periods', () => {
  const cases = [
    { amount: 4250000, currency: 'SAR', from: false, period: null, onRequest: false },
    { amount: 1700000, currency: 'SAR', from: true, period: null, onRequest: false, subsidisedAmount: 1500000 },
    { amount: null, currency: 'SAR', from: false, period: null, onRequest: true },
    { amount: 120000, currency: 'SAR', from: false, period: 'year', onRequest: false },
    { amount: 950000, currency: 'EUR', from: false, period: null, onRequest: false },
  ];
  for (const price of cases) {
    for (const lang of ['en', 'ar']) {
      const { html } = render(listing({ price }), lang);
      assert.equal(html.match(/<p class="price" data-price>([^<]*)<\/p>/)[1], escapeHtml(formatPrice(price, lang)), `${lang} ${JSON.stringify(price)}`);
      const sakani = formatSubsidisedPrice(price, lang);
      const line = html.match(/<p class="sakani" data-subsidised-price>([^<]*)<\/p>/)?.[1] ?? '';
      assert.equal(line, escapeHtml(sakani));
    }
  }
  assert.match(render(listing({ price: cases[2] }), 'en').html, /data-price>Price on request</);
  assert.match(render(listing({ price: cases[2] }), 'ar').html, /data-price>السعر عند الطلب</);
});

test('QR: it encodes the listing\'s public page in the sheet\'s language, the URL the page itself builds', () => {
  for (const lang of ['en', 'ar']) {
    const { html, pageUrl, qrText } = render(listing(), lang);
    const want = lang === 'ar' ? 'https://example.test/ar/properties/garden-villa-test-district/' : 'https://example.test/properties/garden-villa-test-district/';
    assert.equal(pageUrl, want);
    assert.equal(qrText, want, 'the string given to the encoder');
    assert.ok(html.includes(`data-qr="${want}"`));
    assert.ok(html.includes(`d="${qrSvgPath(encodeQr(want), 2)}"`), 'the drawn modules are the encoding of that URL');
    assert.ok(html.includes(`<title>${want}</title>`));
  }
  const en = render(listing(), 'en').html.match(/d="(M[^"]+)"/g);
  const ar = render(listing(), 'ar').html.match(/d="(M[^"]+)"/g);
  assert.notDeepEqual(en, ar, 'two languages, two different codes');
  assert.equal(pageUrlFor('../etc', 'en', 'https://example.test'), null);
  assert.equal(pageUrlFor('ok-slug', 'en', 'http://example.test'), null, 'https only');
  for (const bad of ['../x', 'A-B', 'a--b', '-a', 'a/b', 'a b', 'x'.repeat(101), '', null]) assert.equal(validSlug(bad), false, String(bad));
});

test('fonts: only the repo\'s fonts, under family names no system font has; the page loads nothing from the network', () => {
  for (const lang of ['en', 'ar']) {
    const { html } = render(listing(), lang);
    const faces = [...html.matchAll(/@font-face\{font-family:"([^"]+)";font-weight:(\d+);font-style:normal;src:url\("([^"]+)"\) format\("truetype"\);\}/g)];
    assert.deepEqual(faces.map((m) => m[3]), FONTS_BY_LANG[lang].map((k) => FONTS[k]));
    const families = [...html.matchAll(/font-family:([^;}]+)/g)].flatMap((m) => m[1].split(',')).map((f) => f.trim().replace(/^"|"$/g, ''));
    assert.ok(families.length > 10);
    for (const f of families) assert.ok(FAMILIES.includes(f), `${lang}: font-family ${f}`);
    assert.doesNotMatch(html, /font-family:[^;}]*(serif|sans-serif|system-ui|Arial|Helvetica|Georgia|Times)/i, 'no generic or system family');
    assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file: data:; font-src file: data:; style-src 'unsafe-inline'">/);
    assert.doesNotMatch(html, /\s(src|href)="https?:/i);
    assert.doesNotMatch(html, /url\("?https?:/i);
    assert.doesNotMatch(html, /<link\b|<iframe\b|<object\b|<embed\b|<base\b/i);
  }
  assert.ok(FONTS_BY_LANG.ar.includes('tajawal-400') && FONTS_BY_LANG.ar.includes('amiri-400'));
  assert.ok(FONTS_BY_LANG.en.includes('montserrat-400') && FONTS_BY_LANG.en.includes('cormorant-500'));
  for (const f of Object.values(FONT_FILES)) assert.ok(fs.existsSync(path.join(ROOT, 'services/intake/assets/fonts', f)), `${f} ships with the repo`);
  assert.match(fs.readFileSync(path.join(ROOT, 'services/intake/assets/fonts/OFL.txt'), 'utf8'), /SIL Open Font License/);
  assert.throws(() => render(listing(), 'en', { fonts: { ...FONTS, 'montserrat-400': 'https://fonts.example/m.ttf' } }), /file: or data:/);
  assert.throws(() => render(listing(), 'en', { photos: [{ url: 'https://tk-storage.azoz.uk/x.jpg' }] }), /file: or data:/);
  const evil = '<svg onload="x()"><script>1</script></svg>';
  assert.doesNotMatch(render(listing(), 'en', { logoSvg: evil }).html, /onload|<script/, 'a logo with script is not inlined');
});

test('a listing with no photo renders (no image, the cover space closes); one with a photo note says so under its photos', () => {
  for (const lang of ['en', 'ar']) {
    const { html } = render(listing({ images: [] }), lang, { photos: [] });
    assert.doesNotMatch(html, /<img\b/);
    assert.match(html, /<div class="cover none"><\/div>/);
    assert.equal((html.match(/<section class="page /g) ?? []).length, 2);
  }
  const note = { en: 'The photos show the developer\'s completed sister project.', ar: 'تُظهر الصور مشروعاً شقيقاً مكتملاً للمطوّر نفسه.' };
  for (const lang of ['en', 'ar']) {
    const { html } = render(listing({ photoNote: note }), lang);
    const notes = html.match(/data-photo-note>([^<]*)</g) ?? [];
    assert.equal(notes.length, 2, `${lang}: under the cover and under the photos`);
    assert.ok(html.includes(escapeHtml(note[lang])));
  }
});

test('facts, labels and the REGA lines: as the page prints them; a zero or missing spec is not shown', () => {
  const l = listing({
    category: 'off-plan', status: 'reserved', specs: { beds: 0, baths: 3, areaSqm: 1250, plotSqm: null, yearBuilt: 2025, floors: null },
    unit: { floor: '1st, 2nd or 3rd', block: 'B08', unitRef: 'B08-19' }, project: { name: { en: 'Test Residence', ar: 'سكن التجربة' }, developer: { en: 'Test Developer', ar: 'مطوّر التجربة' } },
    licence: { adNumber: '7200000001', adExpiry: '2027-03-05', wafiNumber: 'W-1', escrowAccount: 'ESCROW-1' },
  });
  const en = render(l, 'en').html;
  const dl = en.match(/<dl class="facts">([\s\S]*?)<\/dl>/)[1];
  assert.deepEqual([...dl.matchAll(/<dt class="label">([^<]*)<\/dt><dd>([^<]*)<\/dd>/g)].map((m) => [m[1], m[2]]),
    [['Bathrooms', '3'], ['Built area', '1,250 sqm'], ['Year built', '2025'], ['Floor', '1st, 2nd or 3rd'], ['Block', 'B08']]);
  assert.match(en, /<p class="label kind">House<span class="dot">·<\/span>Off-Plan — Villa<span class="badge">Reserved<\/span><\/p>/);
  assert.match(en, /<b>Test Residence<\/b> · Developer: Test Developer · Unit <span dir="ltr" class="ltr">B08-19<\/span>/);
  assert.match(en, /data-ad-licence><span class="k">Advertising licence<\/span> <span dir="ltr" class="ltr">7200000001<\/span> · valid until 5 March 2027/);
  assert.match(en, /data-wafi><span class="k">Wafi project licence<\/span> <span dir="ltr" class="ltr">W-1<\/span>/);
  assert.match(en, /Advertiser<\/span> Test Broker · FAL licence <span dir="ltr" class="ltr">1000000002<\/span>/);
  // The date is the listing's own (build.mjs passes listedAt), never the day of the print (review R4).
  assert.match(en, /<p class="asof">Listed 22 December 2026\. Prices and availability can change: please confirm with Bona\.<\/p>/);
  const undated = renderFactsheet({ listing: l, lang: 'en', site: SITE, assets: { fonts: FONTS, logoSvg: LOGO, photos: PHOTOS }, date: null }).html;
  assert.match(undated, /<p class="asof">Prices and availability can change: please confirm with Bona\.<\/p>/);
  assert.doesNotMatch(undated, /Listed|As of/);
  const ar = render(l, 'ar').html;
  assert.match(ar, /data-ad-licence>[^\n]*5 مارس 2027/, 'the expiry date in Latin digits, as the page (ar-u-nu-latn)');
  assert.match(ar, /<p class="asof">تاريخ الإدراج 22 ديسمبر 2026\. الأسعار والتوفر قابلة للتغيير، يُرجى التأكيد مع بونا\.<\/p>/);
  assert.match(ar, /<span class="badge">محجوز<\/span>/);
  for (const html of [en, ar]) assert.equal(html.includes('ESCROW-1'), false);
});

test('the copied labels match src/lib/listings.ts (categoryLabel, kindLabel)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/lib/listings.ts'), 'utf8');
  for (const [k, v] of Object.entries(CATEGORY_LABEL)) {
    const key = /^[a-z]+$/.test(k) ? k : `'${k}'`;
    assert.ok(src.includes(`${key}: { en: '${v.en}', ar: '${v.ar}' }`), `categoryLabel ${k}`);
  }
  for (const [k, v] of Object.entries(KIND_LABEL)) assert.ok(src.includes(`${k}: { en: '${v.en}', ar: '${v.ar}' }`), `kindLabel ${k}`);
});

test('every listing of the real listings.json renders in both languages (fake assets), QR to its own page', () => {
  const listings = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/listings.json'), 'utf8'));
  const site = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/site.json'), 'utf8'));
  assert.ok(listings.length > 0);
  for (const l of listings) {
    for (const lang of ['en', 'ar']) {
      const { html, pageUrl } = renderFactsheet({ listing: l, lang, site, assets: { fonts: FONTS, photos: [] }, date: DATE });
      assert.equal(pageUrl, new URL(`${lang === 'ar' ? '/ar' : ''}/properties/${l.slug}/`, site.url).href, l.id);
      assert.doesNotMatch(html, /<script/i, l.id);
      assert.equal((html.match(/<section class="page /g) ?? []).length, 2, l.id);
    }
  }
});
