/**
 * Unit models ("Residences & prices", src/components/UnitModels.astro), checked over the BUILT site (dist/).
 *
 * Today (whatever the data): a listing page with no models and no fact lists has no section, and the built CSS
 * carries the 48rem container query that switches cards to the table. For every listing that carries `models`,
 * on its English and Arabic page: one table row and one mobile card per model; plan links and images only from
 * the listing's own /listings/<slug>/plan-… files; the Sakani column and note only with a Sakani price; a rental
 * shows its period on every price; zero bedrooms reads "Studio"; row headers hold the model names only. A listing
 * priced by the developer's unit sheet (src/data/units.json, "Units and prices") prints no price in this section:
 * no Price or Sakani column, no "On request", no price on a card; it points to the sheet's table instead.
 *
 *   npm run build && node --test test/unit-models.test.mjs      (or: npm run test:dist)
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { liveSummary, recordFor } from '../src/lib/units-summary.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const built = existsSync(path.join(dist, 'index.html'));
const skip = !built && 'dist/ missing: run `npm run build`';
const listings = JSON.parse(readFileSync(path.join(root, 'src/data/listings.json'), 'utf8'));
const LOCALES = [['en', ''], ['ar', 'ar/']];
const hasModels = (l) => Array.isArray(l.models) && l.models.length > 0;
const withModels = listings.filter(hasModels);
const unitsData = JSON.parse(readFileSync(path.join(root, 'src/data/units.json'), 'utf8'));
/* Priced by the developer's unit sheet: the same test UnitModels.astro makes (a units.json record for the listing). */
const sheetOf = (l) => recordFor(unitsData, l.id);
const count = (html, re) => (html.match(re) ?? []).length;
const pageFile = (l, prefix) => path.join(dist, `${prefix}properties/${l.slug}/index.html`);
const page = (l, prefix) => {
  const file = pageFile(l, prefix);
  assert.ok(existsSync(file), `missing ${path.relative(root, file)}`);
  return readFileSync(file, 'utf8');
};
/* The fact lists as UnitModels.astro reads them: the locale's list, else the English one, blank items dropped. */
const factItems = (l, locale) => ['amenities', 'nearby', 'warranties']
  .flatMap((k) => (l[k]?.[locale] ?? l[k]?.en ?? []).filter((x) => typeof x === 'string' && x.trim()));
const section = (html) => {
  const at = html.indexOf('<section id="residences"');
  assert.ok(at >= 0, 'no <section id="residences">');
  return html.slice(at, html.indexOf('</section>', at) + '</section>'.length);
};
const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;/g, "'").replace(/&amp;/g, '&');
const text = (s) => decode(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const isFigure = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;

test('dist/ is built when any listing carries unit models', () => {
  if (!withModels.length) return;
  assert.ok(built, `dist/ is missing — run \`npm run build\` first (looked in ${dist})`);
});

test('a listing with no models and no fact lists has no Residences & prices section', { skip }, () => {
  let checked = 0;
  for (const l of listings.filter((x) => !hasModels(x))) {
    for (const [locale, prefix] of LOCALES) {
      if (factItems(l, locale).length) continue;
      assert.ok(!page(l, prefix).includes('data-unit-models'), `${l.id} (${locale}) shows an empty section`);
      checked++;
    }
  }
  assert.ok(checked > 0, 'no listing page without models and fact lists was checked');
});

test('a listing with fact lists but no models shows them, with no table or cards', { skip }, () => {
  for (const l of listings.filter((x) => !hasModels(x))) {
    for (const [locale, prefix] of LOCALES) {
      if (!factItems(l, locale).length) continue;
      const html = section(page(l, prefix));
      assert.ok(html.includes('data-unit-facts'), `${l.id} (${locale}): no fact lists`);
      assert.equal(count(html, /data-model-row=/g), 0, `${l.id} (${locale}): model rows without models`);
    }
  }
});

test('the built CSS switches cards to the table on a 48rem container', { skip }, () => {
  const dir = path.join(dist, '_astro');
  const css = readdirSync(dir).filter((f) => f.endsWith('.css')).map((f) => readFileSync(path.join(dir, f), 'utf8')).join('\n');
  assert.ok(/\.\\@container\s*\{[^}]*container-type:\s*inline-size/.test(css), '.@container { container-type: inline-size } is missing');
  // the rules inside every `@container (width >= 48rem) { … }` block (one level of nested braces)
  const rules = [...css.matchAll(/@container\s*\((?:min-width:\s*48rem|width\s*>=\s*48rem)\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)].map((x) => x[1]).join('');
  assert.ok(/\.\\@3xl\\:block\s*\{\s*display:\s*block/.test(rules), '@container (width >= 48rem) { .@3xl:block } is missing');
  assert.ok(/\.\\@3xl\\:hidden\s*\{\s*display:\s*none/.test(rules), '@container (width >= 48rem) { .@3xl:hidden } is missing');
});

for (const l of withModels) {
  for (const [locale, prefix] of LOCALES) {
    const ar = locale === 'ar';
    const other = ar ? 'en' : 'ar';

    test(`${l.id} (${locale}): Residences & prices shows all ${l.models.length} models as table rows and cards`, () => {
      const html = page(l, prefix);
      assert.ok(html.includes('data-unit-models'), 'no data-unit-models section');
      assert.equal(count(html, /data-model-row="table"/g), l.models.length, 'table rows');
      assert.equal(count(html, /data-model-row="card"/g), l.models.length, 'mobile cards');
    });

    test(`${l.id} (${locale}): plans, Sakani, rent period, studio and row headers`, () => {
      const html = section(page(l, prefix));
      // plan links and images only from the listing's own folder (never javascript: or another listing's file);
      // under a unit sheet, also the one in-page link to its table (#units)
      const own = `/listings/${l.slug}/plan-`;
      for (const [, attr, url] of html.matchAll(/\s(href|src)="([^"]*)"/g)) {
        if (sheetOf(l) && attr === 'href' && url === '#units') continue;
        assert.ok(decode(url).startsWith(own), `${attr}="${url}" is not under ${own}`);
      }
      // Sakani column and note only when a model has a Sakani price (and never under a unit sheet: it prices the listing)
      const sakani = !sheetOf(l) && l.models.some((m) => isFigure(m.subsidisedPrice));
      assert.equal(html.includes('data-models-sakani-note'), sakani, 'Sakani note');
      assert.equal(count(html, ar ? /<th scope="col"[^>]*>سعر مستفيدي الدعم<\/th>/g : /<th scope="col"[^>]*>Sakani price<\/th>/g), sakani ? 1 : 0, 'Sakani column');
      // a rental's prices carry its period, like the header price
      const priced = sheetOf(l) ? 0 : l.models.filter((m) => isFigure(m.price)).length + l.models.filter((m) => isFigure(m.subsidisedPrice)).length;
      if (l.category === 'rent' && l.price?.period && priced) {
        const suffix = ar ? (l.price.period === 'year' ? '/ سنوياً' : '/ شهرياً') : (l.price.period === 'year' ? '/ year' : '/ month');
        assert.equal(html.split(suffix).length - 1, priced * 2, `"${suffix}" on every price in the table and on the cards`);
        assert.ok(html.includes(ar ? '>الإيجار<' : '>Rent<'), 'the price column is labelled Rent');
      }
      // zero bedrooms reads "Studio" in the table cell
      const studios = l.models.filter((m) => m.bedrooms === 0).length;
      assert.equal(count(html, ar ? />استوديو<\/td>/g : />Studio<\/td>/g), studios, 'Studio cells');
      // a row header holds the model's name(s) only (rooms and availability are not repeated on every cell)
      const headers = [...html.matchAll(/<th scope="row"[^>]*>([\s\S]*?)<\/th>/g)].map((x) => text(x[1]));
      const names = l.models.map((m) => {
        const n = m.name?.[locale] ?? m.name?.en ?? '';
        const o = m.name?.[other]?.trim();
        return [n, o && o !== n.trim() ? o : ''].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
      });
      assert.deepEqual(headers, names, 'row headers');
    });
  }
}

/* A listing with the developer's unit sheet (units.json): the sheet's "Units and prices" table is its only price list.
   Darco (BONA-W014) showed the sheet's cash prices AND a "Residences & prices" table of seven "On request" rows. */
const PRICE_COLS = { en: ['Price', 'Rent', 'Sakani price'], ar: ['السعر', 'الإيجار', 'سعر مستفيدي الدعم'] };
for (const l of withModels) {
  for (const [locale, prefix] of LOCALES) {
    const sheet = sheetOf(l);
    test(`${l.id} (${locale}): ${sheet ? 'unit sheet: no price in Residences, a pointer to Units and prices' : 'no unit sheet: Residences & prices with its Price column'}`, { skip }, () => {
      const full = page(l, prefix);
      const html = section(full);
      const heading = text(html.match(/<h2 id="residences-[^"]*"[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? '');
      const cols = [...html.matchAll(/<th scope="col"[^>]*>([\s\S]*?)<\/th>/g)].map((x) => text(x[1]));
      if (!sheet) {
        assert.equal(heading, locale === 'ar' ? 'النماذج والأسعار' : 'Residences & prices');
        assert.equal(cols.filter((c) => PRICE_COLS[locale].slice(0, 2).includes(c)).length, 1, `one Price (or Rent) column: ${cols.join(' | ')}`);
        assert.ok(!html.includes('data-models-sheet-note'), 'no pointer to a sheet the listing does not have');
        return;
      }
      assert.equal(heading, locale === 'ar' ? 'النماذج' : 'Residences', 'the heading promises no prices');
      assert.deepEqual(cols.filter((c) => PRICE_COLS[locale].includes(c)), [], `no price column: ${cols.join(' | ')}`);
      assert.equal(cols.length, 5, `Layout, Bedrooms, Bathrooms, Area, Plan: ${cols.join(' | ')}`);
      assert.ok(!text(html).includes(locale === 'ar' ? 'عند الطلب' : 'On request'), '"On request" beside the sheet\'s prices');
      assert.ok(!html.includes('data-models-note'), 'no "prices as printed in the brochure" note');
      assert.equal(count(html, /<dt\b/g), 0, 'no price on a mobile card');
      for (const m of l.models) {
        for (const n of [m.price, m.subsidisedPrice].filter(isFigure)) {
          assert.ok(!text(html).includes(n.toLocaleString('en-US')), `${n} printed beside the sheet`);
        }
      }
      // While the sheet is published (ProjectDetails.astro: an available listing, a sheet dated today or earlier),
      // a line points to its table; otherwise there is no table to point to, and no line.
      const live = liveSummary(sheet, l);
      assert.equal(html.includes('data-models-sheet-note'), Boolean(live), 'the pointer to Units and prices');
      if (live) {
        const note = html.match(/<p[^>]*data-models-sheet-note[^>]*>([\s\S]*?)<\/p>/)[1];
        assert.match(note, /<a href="#units"[^>]*>/, 'it links to the sheet\'s table');
        assert.ok(text(note).includes(locale === 'ar' ? 'الوحدات والأسعار' : 'Units and prices'), text(note));
        assert.ok(full.includes('<section id="units"'), 'the table it links to is on the page');
      }
    });
  }
}

/* Darco's unit models, as the developer's brochure names them, in each language: no "|" separators, no
   "Option 1: … / Option 2: …", no English words in the Arabic name and no Arabic in the English one. */
test('BONA-W014 (Darco): clean model names in English and Arabic', () => {
  const darco = listings.find((l) => l.id === 'BONA-W014');
  if (!darco) return;
  assert.ok(hasModels(darco), 'Darco has its unit models');
  for (const m of darco.models) {
    const { en, ar } = m.name;
    assert.doesNotMatch(en, /[؀-ۿ|]|Option \d/, `en: ${en}`);
    assert.doesNotMatch(ar, /[A-Za-z|]/, `ar: ${ar}`);
    assert.match(ar, /[؀-ۿ]/, `ar: ${ar}`);
  }
  assert.deepEqual(darco.models.map((m) => m.name.en), [
    'Standard, 1 bedroom', 'Premium, 1 or 2 bedrooms', 'Standard, 2 bedrooms', 'Premium, 2 or 3 bedrooms',
    'Standard, 3 bedrooms', 'Premium, 3 or 4 bedrooms', 'The Jewel duplex, 3 bedrooms',
  ]);
});
