// District pages (/districts/…, src/lib/districts.ts + src/data/districts.json): what may stand on them.
// Homes and plots that are for sale and available now; never an off-plan project (no Bona listing has a Wafi number,
// 24 Dec 2026); every figure in our own words has to be in the listing it is about; prices only come from the listing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  districtCover, districtKey, districtListings, districtMeta, districtTitle, districtsMeta, districtsOf, emptyPagePaths, noteFor, perSqm, priceLines, provenBy, sharedFact,
} from '../../src/lib/districts.ts';
import { forbiddenHits, HYPE } from '../curate/rules.mjs';

const read = (p) => JSON.parse(fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8'));
const DISTRICTS = read('src/data/districts.json');
const LISTINGS = read('src/data/listings.json');

const listing = (over = {}) => ({
  id: 'BONA-900', slug: 'x', status: 'available', category: 'buy', type: 'land', kind: 'land',
  title: { en: 'Plot', ar: 'أرض' },
  location: { district: { en: 'Al Shati', ar: 'الشاطئ' }, city: { en: 'Jeddah', ar: 'جدة' }, country: { en: 'Saudi Arabia', ar: 'السعودية' }, countryCode: 'SA' },
  price: { amount: 3000000, currency: 'SAR', from: false, period: null, onRequest: false },
  specs: { plotSqm: 500 }, description: { en: 'On a 16 m street.', ar: 'على شارع بعرض ١٦ متراً.' }, highlights: { en: [], ar: [] }, ...over,
});
const shati = { slug: 'al-shati', name: { en: 'Al Shati', ar: 'الشاطئ' }, place: { en: 'Al Shati', ar: 'حي الشاطئ' }, match: ['الشاطئ'], intro: { en: 'a', ar: 'ب' }, notes: {} };

test('the ways the site writes one district give one key', () => {
  for (const s of ['الشاطئ', 'حي الشاطئ', 'الشاطئ 1', 'الشاطئ، الكورنيش', ' الشاطئ ٦ ']) assert.equal(districtKey(s), districtKey('الشاطئ'), s);
  assert.notEqual(districtKey('درة البساتين'), districtKey('البساتين'));
  assert.equal(districtKey('السلامه'), districtKey('السلامة'));
  assert.equal(districtKey(undefined), '');
});

test('a page shows what is for sale and available in that Jeddah district, and nothing else', () => {
  const list = [
    listing({ id: 'A' }),
    listing({ id: 'B', category: 'off-plan' }),
    listing({ id: 'C', status: 'sold' }),
    listing({ id: 'D', status: 'reserved' }),
    listing({ id: 'E', location: { ...listing().location, city: { en: 'Riyadh', ar: 'الرياض' } } }),
    listing({ id: 'F', location: { ...listing().location, district: { en: 'Al Rawdah', ar: 'الروضة' } } }),
    listing({ id: 'G', location: { ...listing().location, district: { en: 'Al-Shati District', ar: 'حي الشاطئ' } } }),
    listing({ id: 'H', category: 'rent' }),
  ];
  assert.deepEqual(districtListings(shati, list).map((l) => l.id), ['A', 'G']);
});

test('a listing named by id is on the page too, under the same rules', () => {
  const far = { ...listing().location, district: { en: 'Al Mohammadiyah', ar: 'المحمدية' } };
  const d = { ...shati, ids: ['N', 'O'] };
  assert.deepEqual(districtListings(d, [listing({ id: 'N', location: far }), listing({ id: 'O', location: far, category: 'off-plan' })]).map((l) => l.id), ['N']);
});

test('houses first, then apartments, then land; the lowest price first; no price last', () => {
  const p = (amount, onRequest = false) => ({ amount, currency: 'SAR', from: false, period: null, onRequest });
  const list = [
    listing({ id: 'land-hi', price: p(9000000) }), listing({ id: 'land-none', price: p(null, true) }), listing({ id: 'land-lo', price: p(2000000) }),
    listing({ id: 'apt', kind: 'apartment', type: 'apartment', price: p(5000000) }), listing({ id: 'villa', kind: 'house', type: 'villa', price: p(8000000) }),
  ];
  assert.deepEqual(districtListings(shati, list).map((l) => l.id), ['villa', 'apt', 'land-lo', 'land-hi', 'land-none']);
});

test('the title says what is on the page, in both languages', () => {
  const villa = listing({ kind: 'house', type: 'villa' });
  const town = listing({ kind: 'house', type: 'townhouse' });
  const apt = listing({ kind: 'apartment', type: 'apartment' });
  assert.equal(districtTitle(shati, [listing()], 'en'), 'Land for sale in Al Shati, Jeddah');
  assert.equal(districtTitle(shati, [listing()], 'ar'), 'أراضٍ للبيع في حي الشاطئ، جدة');
  assert.equal(districtTitle(shati, [villa, listing()], 'en'), 'Villas and land for sale in Al Shati, Jeddah');
  assert.equal(districtTitle(shati, [villa, listing()], 'ar'), 'فلل وأراضٍ للبيع في حي الشاطئ، جدة');
  assert.equal(districtTitle(shati, [villa, town, apt, listing()], 'en'), 'Houses, apartments and land for sale in Al Shati, Jeddah');
  assert.equal(districtTitle(shati, [], 'en'), 'Property for sale in Al Shati, Jeddah');
  assert.equal(districtTitle(shati, [], 'ar'), 'عقارات للبيع في حي الشاطئ، جدة');
});

test('price per square metre: land and apartments with one fixed price in SAR, never a "from" price, a villa or no price', () => {
  assert.equal(perSqm(listing()), 6000);
  assert.equal(perSqm(listing({ kind: 'apartment', type: 'apartment', specs: { areaSqm: 174 }, price: { amount: 750000, currency: 'SAR' } })), 4310);
  assert.equal(perSqm(listing({ price: { amount: 3000000, currency: 'SAR', from: true } })), null);
  assert.equal(perSqm(listing({ price: { amount: null, currency: 'SAR', onRequest: true } })), null);
  assert.equal(perSqm(listing({ price: { amount: 3000000, currency: 'EUR' } })), null);
  assert.equal(perSqm(listing({ kind: 'house', type: 'villa', specs: { areaSqm: 500, plotSqm: 300 } })), null);
  assert.equal(perSqm(listing({ specs: { plotSqm: null } })), null);
});

test('the price lines: a range, one property, and a starting price', () => {
  const two = [listing(), listing({ price: { amount: 10200000, currency: 'SAR' }, specs: { plotSqm: 1200 } })];
  assert.deepEqual(priceLines(two, 'en'), ['Asking prices for the plots here run from SAR 6,000 to SAR 8,500 per sqm, for sizes from 500 to 1,200 sqm.']);
  assert.deepEqual(priceLines(two, 'ar'), ['الأسعار المطلوبة للقطع هنا من 6,000 إلى 8,500 ر.س للمتر المربع، بمساحات من 500 إلى 1,200 م².']);
  assert.deepEqual(priceLines([listing()], 'en'), ['The asking price of the plot here is SAR 6,000 per sqm, for 500 sqm.']);
  assert.deepEqual(priceLines([listing()], 'ar'), ['السعر المطلوب للقطعة هنا 6,000 ر.س للمتر المربع، بمساحة 500 م².']);
  const apts = [
    listing({ kind: 'apartment', type: 'apartment', price: { amount: 950000, currency: 'SAR' }, specs: { areaSqm: 180 } }),
    listing({ kind: 'apartment', type: 'apartment', price: { amount: 1200000, currency: 'SAR', from: true }, specs: { areaSqm: 160.5 } }),
  ];
  assert.deepEqual(priceLines(apts, 'en'), ['Asking prices for the apartments here start at SAR 950,000, for sizes from 160.5 to 180 sqm.']);
  assert.deepEqual(priceLines(apts, 'ar'), ['تبدأ الأسعار المطلوبة للشقق هنا من 950,000 ر.س، بمساحات من 160.5 إلى 180 م².']);
  const villas = [
    listing({ kind: 'house', type: 'villa', price: { amount: 7150000, currency: 'SAR' }, specs: { areaSqm: 640, plotSqm: 375 } }),
    listing({ kind: 'house', type: 'villa', price: { amount: 6200000, currency: 'SAR' }, specs: { areaSqm: 490, plotSqm: 323 } }),
  ];
  assert.deepEqual(priceLines(villas, 'en'), ['Asking prices for the villas here run from SAR 6,200,000 to SAR 7,150,000, for 490 to 640 sqm built.']);
  assert.deepEqual(priceLines(villas, 'ar'), ['الأسعار المطلوبة للفلل هنا من 6,200,000 إلى 7,150,000 ر.س، بمساحات بناء من 490 إلى 640 م².']);
  assert.deepEqual(priceLines(villas.slice(0, 1), 'ar'), ['السعر المطلوب للفيلا هنا 7,150,000 ر.س، بمساحة بناء 640 م².']);
});

test('two properties at one price: one figure, still the plural', () => {
  assert.deepEqual(priceLines([listing(), listing()], 'en'), ['The asking price of the plots here is SAR 6,000 per sqm, for 500 sqm.']);
  assert.deepEqual(priceLines([listing(), listing()], 'ar'), ['السعر المطلوب للقطع هنا 6,000 ر.س للمتر المربع، بمساحة 500 م².']);
});

test('no line where a price or a size is missing: the page never guesses', () => {
  assert.deepEqual(priceLines([listing({ price: { amount: null, currency: 'SAR', onRequest: true } })], 'en'), []);
  assert.deepEqual(priceLines([listing({ kind: 'house', type: 'villa', specs: {} })], 'en'), []);
  assert.deepEqual(priceLines([], 'ar'), []);
  // One plot has no price: the line speaks for the others only, so it is left out.
  assert.deepEqual(priceLines([listing(), listing({ price: { amount: null, currency: 'SAR', onRequest: true } })], 'en'), []);
});

test('a figure in a note has to be in the listing, whatever digits or commas either one uses', () => {
  const l = listing({ specs: { plotSqm: 1200 }, description: { en: 'On a 16 m street, 21.25 m wide.', ar: 'بعرض ١٦ متراً.' } });
  assert.equal(provenBy('1,200 m² on a 16 m street', [l]), true);
  assert.equal(provenBy('واجهة 21.25 متراً على شارع بعرض 16 متراً', [l]), true);
  assert.equal(provenBy('No figures at all', [l]), true);
  assert.equal(provenBy('On a 20 m street', [l]), false);
  assert.equal(provenBy('Anything', []), false);
  const home = listing({ kind: 'house', type: 'villa', specs: { beds: 4, areaSqm: 490 } });
  assert.equal(provenBy('Four master bedrooms', [home]), true);
  assert.equal(provenBy('Five bedrooms', [home]), false);
  assert.equal(provenBy('Three-bedroom apartments', [home]), false);
});

test('a note that the listing no longer proves is not shown, in either language', () => {
  const d = { ...shati, notes: { 'BONA-900': { en: 'On a 16 m street.', ar: 'على شارع بعرض 16 متراً.' }, X: { en: 'On a 20 m street.', ar: 'على شارع بعرض 16 متراً.' } } };
  assert.equal(noteFor(d, listing(), 'en'), 'On a 16 m street.');
  assert.equal(noteFor(d, listing(), 'ar'), 'على شارع بعرض 16 متراً.');
  assert.equal(noteFor(d, listing({ id: 'X' }), 'en'), null);
  assert.equal(noteFor(d, listing({ id: 'X' }), 'ar'), null);
  assert.equal(noteFor(d, listing({ id: 'NEW' }), 'en'), null);
});

test('a fact about the whole page goes when one property on it is not covered or does not prove it', () => {
  const d = { ...shati, shared: { from: ['A', 'B'], text: { en: 'Each is on a 16 m street.', ar: 'كلها على شارع بعرض 16 متراً.' } } };
  const [a, b, c] = ['A', 'B', 'C'].map((id) => listing({ id }));
  assert.equal(sharedFact(d, [a, b], 'en'), 'Each is on a 16 m street.');
  assert.equal(sharedFact(d, [a], 'ar'), 'كلها على شارع بعرض 16 متراً.');
  assert.equal(sharedFact(d, [a, c], 'en'), null);
  assert.equal(sharedFact(d, [a, listing({ id: 'B', description: { en: 'Changed.', ar: 'تغيّر.' } })], 'en'), null);
  assert.equal(sharedFact(d, [], 'en'), null);
  assert.equal(sharedFact(shati, [a], 'en'), null);
});

test('the picture of the page: never one that stands in for another building', () => {
  const pic = (src) => [{ src, thumb: null }];
  const unit = listing({ id: 'U', unit: { block: '113' }, images: pic('/gym.jpg') });
  const noted = listing({ id: 'N', photoNote: { en: 'x', ar: 'س' }, images: pic('/other.jpg') });
  assert.equal(districtCover([unit, noted, listing({ images: pic('/own.jpg') })]), '/own.jpg');
  assert.equal(districtCover([unit, noted]), undefined);
  assert.equal(districtCover([]), undefined);
});

test('an empty district does not promise prices in its search description', () => {
  assert.doesNotMatch(districtMeta(shati, [], 'en'), /Compare|asking price/);
  assert.doesNotMatch(districtMeta(shati, [], 'ar'), /السعر المطلوب/);
});

test('districtsOf: the districts with something on their page, for the links on the index pages', () => {
  const rawdah = { ...shati, slug: 'al-rawdah', match: ['الروضة'] };
  assert.deepEqual(districtsOf([shati, rawdah], [listing()]).map((x) => [x.district.slug, x.items.length]), [['al-shati', 1]]);
});

test('a page with nothing on it is off the sitemap in both languages, and back as soon as a home arrives', () => {
  const rawdah = { ...shati, slug: 'al-rawdah', match: ['الروضة'] };
  const inRawdah = { ...listing().location, district: { en: 'Al Rawdah', ar: 'الروضة' } };
  const rental = listing({ category: 'rent' });
  const emptyRawdah = ['/districts/al-rawdah/', '/ar/districts/al-rawdah/'];
  const emptyRent = ['/properties/for-rent/', '/ar/properties/for-rent/'];
  assert.deepEqual(emptyPagePaths([shati, rawdah], [listing(), rental]), emptyRawdah);
  assert.deepEqual(emptyPagePaths([shati, rawdah], [listing(), rental, listing({ location: inRawdah, category: 'off-plan' }), listing({ location: inRawdah, status: 'sold' })]), emptyRawdah, 'off-plan and sold do not count');
  assert.deepEqual(emptyPagePaths([shati, rawdah], [listing(), rental, listing({ location: inRawdah })]), []);
  assert.deepEqual(emptyPagePaths([shati], [listing()]), emptyRent, 'no rental on the site');
});

test('the search description of /districts/ reads well with one district, and with none', () => {
  assert.equal(districtsMeta([shati], 'en'), 'Homes and land for sale in Jeddah by district: Al Shati. Compare sizes and asking prices, then ask Bona on WhatsApp.');
  assert.equal(districtsMeta([shati], 'ar'), 'عقارات للبيع في جدة حسب الحي: الشاطئ. قارن المساحات والأسعار المطلوبة لكل عقار، واسأل بونا عبر واتساب.');
  for (const locale of ['en', 'ar']) assert.doesNotMatch(districtsMeta([], locale), /undefined|: ?\./);
});

// ---- the real data ------------------------------------------------------------------------------

test('districts.json: whole records, unique addresses, both languages, no price and no contact detail in our words', () => {
  assert.ok(DISTRICTS.length >= 3 && DISTRICTS.length <= 5);
  assert.equal(new Set(DISTRICTS.map((d) => d.slug)).size, DISTRICTS.length);
  for (const d of DISTRICTS) {
    assert.match(d.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    const texts = [d.name, d.place, d.intro, ...(d.shared ? [d.shared.text] : []), ...Object.values(d.notes)];
    for (const x of texts) {
      assert.ok(x.en?.trim() && /[\u0600-\u06FF]/.test(x.ar ?? ''), `${d.slug}: a text without English or Arabic`);
      for (const s of [x.en, x.ar]) {
        assert.doesNotMatch(s, /SAR|ريال|ر\.س|\bprice of\b/, `${d.slug}: a price belongs to the listing: ${s}`);
        assert.doesNotMatch(s, /[—–]/, `${d.slug}: ${s}`);
        assert.doesNotMatch(s, HYPE, `${d.slug}: ${s}`);
        assert.deepEqual(forbiddenHits(s), [], `${d.slug}: ${s}`);
      }
    }
  }
});

test('titles and search descriptions fit, whatever is for sale that day', () => {
  const villa = listing({ kind: 'house', type: 'villa' });
  const town = listing({ kind: 'house', type: 'townhouse' });
  const apt = listing({ kind: 'apartment', type: 'apartment' });
  for (const d of DISTRICTS) for (const locale of ['en', 'ar']) for (const items of [[], [listing()], [apt], [villa], [villa, listing()], [town, apt, listing()]]) {
    const title = districtTitle(d, items, locale);
    const meta = districtMeta(d, items, locale);
    assert.ok(title.length <= 70, `${title.length}: ${title}`);
    assert.ok(meta.length >= 100 && meta.length <= 155, `${d.slug} ${locale} ${meta.length}: ${meta}`);
  }
});

// Every stock: the page names only the districts with something for sale, test:dist wants 100 to 155 characters on the built
// page, and a home that sells must never stop the deploy.
test('the search description of the list of districts names them all and fits, whichever districts have something for sale', () => {
  for (let mask = 0; mask < 1 << DISTRICTS.length; mask++) for (const locale of ['en', 'ar']) {
    const some = DISTRICTS.filter((_, i) => (mask >> i) & 1);
    const meta = districtsMeta(some, locale);
    for (const d of some) assert.ok(meta.includes(d.name[locale]), d.slug);
    assert.ok(meta.length >= 100 && meta.length <= 155, `${meta.length}: ${meta}`);
  }
});

// Curated listings only: an intake listing's words are edited from WhatsApp, and a data edit must never stop a deploy.
// noteFor() drops such a note by itself.
test('every note is about a listing on that page and is proven by it', (t) => {
  for (const d of DISTRICTS) {
    const byId = new Map(districtListings(d, LISTINGS).map((l) => [l.id, l]));
    for (const [id, note] of Object.entries(d.notes)) {
      const l = byId.get(id);
      if (!l || id.startsWith('BONA-W')) { if (!l) t.diagnostic(`${d.slug}: ${id} is not on the page now`); continue; }
      for (const s of [note.en, note.ar]) assert.equal(provenBy(s, [l]), true, `${id}: a figure the listing does not have: ${s}`);
    }
  }
});
