/**
 * District pages over the BUILT site (dist/): /districts/, /districts/<slug>/ and their Arabic twins.
 *   npm run build && node --test test/districts.test.mjs      (or: npm run test:dist)
 * The words and rules are tested in scripts/test/districts.test.mjs; here: what a buyer and Google get.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { districtCover, districtListings, districtTitle, districtsMeta, districtsOf } from '../src/lib/districts.ts';
import { formatPrice, ui } from '../src/lib/i18n.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const json = (p) => JSON.parse(readFileSync(path.join(root, p), 'utf8'));
const districts = json('src/data/districts.json');
const listings = json('src/data/listings.json');
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const text = (html) => decode(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const page = (route) => {
  const file = path.join(dist, route, 'index.html');
  assert.ok(existsSync(file), `${route} is not built`);
  return readFileSync(file, 'utf8');
};
const main = (html) => html.slice(html.indexOf('<main'), html.indexOf('</main>'));
const both = [['en', ''], ['ar', '/ar']];

for (const [locale, prefix] of both) {
  for (const d of districts) {
    const route = `${prefix}/districts/${d.slug}/`;
    const items = districtListings(d, listings);

    test(`${route}: one H1 and a title that say what is for sale there`, () => {
      const html = page(route);
      const h1 = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)].map((m) => text(m[1]));
      assert.deepEqual(h1, [districtTitle(d, items, locale)]);
      assert.ok(decode(html.match(/<title>([^<]*)/)[1]).startsWith(districtTitle(d, items, locale)));
    });

    test(`${route}: open to Google only while something is for sale there`, () => {
      const robots = page(route).match(/<meta name="robots" content="([^"]+)"/)[1];
      assert.match(robots, items.length ? /^index, follow/ : /^noindex/);
    });

    test(`${route}: exactly the ready listings of the district, each with its price from the listing`, () => {
      const body = main(page(route));
      const linked = new Set([...body.matchAll(/href="(?:\/ar)?\/properties\/([^/"]+)\/"/g)].map((m) => m[1]).filter((s) => listings.some((l) => l.slug === s)));
      assert.deepEqual([...linked].sort(), items.map((l) => l.slug).sort());
      const rows = [...body.matchAll(/<(tr|li)[^>]*data-district-row="([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g)];
      for (const l of items) {
        const mine = rows.filter((r) => r[2] === l.id);
        assert.ok(mine.length >= 1, `${l.id} has no row`);
        for (const r of mine) assert.ok(text(r[3]).includes(formatPrice(l.price, locale)), `${l.id}: ${text(r[3])}`);
      }
      for (const l of listings.filter((x) => x.category === 'off-plan')) assert.ok(!linked.has(l.slug), `${l.id} is off-plan`);
    });

    test(`${route}: the share picture is of a property on the page, never a stand-in from another building`, () => {
      const html = page(route);
      const og = html.match(/<meta property="og:image" content="([^"]+)"/)[1];
      assert.ok(og.endsWith(districtCover(items) ?? '/og-default.png'), og);
      const node = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'].find((n) => n['@type'] === 'CollectionPage');
      assert.equal(node.primaryImageOfPage?.url ?? og, og);
      // An empty cell stays empty. Only the cell: names come from the listings and may have a dash.
      assert.doesNotMatch(main(html), /<td[^>]*>\s*—\s*<\/td>/);
    });

    test(`${route}: structured data is the page, its list and its breadcrumb, nothing it does not show`, () => {
      const html = page(route);
      const graph = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'];
      const node = graph.find((n) => n['@type'] === 'CollectionPage');
      assert.ok(node, 'no CollectionPage');
      assert.equal(node.url, `https://bona-real-estate.com${route}`);
      assert.deepEqual((node.mainEntity.itemListElement ?? []).map((x) => new URL(x.url).pathname), items.map((l) => `${prefix}/properties/${l.slug}/`));
      const crumb = graph.find((n) => n['@type'] === 'BreadcrumbList');
      assert.equal(node.breadcrumb['@id'], crumb['@id']);
      assert.deepEqual(crumb.itemListElement.map((x) => new URL(x.item).pathname), [`${prefix}/`, `${prefix}/districts/`, route]);
      assert.equal(graph.some((n) => n['@type'] === 'FAQPage'), false);
    });

    test(`${route}: says the prices are asking prices, and links the two answers buyers need next`, () => {
      const body = main(page(route));
      assert.match(text(body), locale === 'ar' ? /السعر الذي يطلبه البائع/ : /the seller's asking price/);
      for (const id of ['non-saudi-ownership', 'costs']) {
        assert.ok(body.includes(`href="${prefix}/faq/#${id}"`), id);
        assert.match(page(`${prefix}/faq/`), new RegExp(`id="${id}"`), `/faq/ has no #${id}`);
      }
    });
  }

  test(`${prefix}/districts/ links every district page`, () => {
    const body = main(page(`${prefix}/districts/`));
    for (const d of districts) assert.ok(body.includes(`href="${prefix}/districts/${d.slug}/"`), d.slug);
  });

  test(`${prefix || '/en'}: the property pages and the footer lead to the districts`, () => {
    // A page of one kind leads only to the districts that have that kind.
    for (const [p, kind] of [['properties'], ['properties/for-sale'], ['properties/land', 'land'], ['properties/houses', 'house'], ['properties/apartments', 'apartment']]) {
      // The land page is built only while a plot is listed; the daily sync may take the last one off and must still deploy
      // (same rule in seo-jsonld.test.mjs, Codex review of PR #108).
      if (p === 'properties/land' && !listings.some((l) => l.kind === 'land')) continue;
      const linked = [...main(page(`${prefix}/${p}/`)).matchAll(/href="(?:\/ar)?\/districts\/([^/"]+)\/"/g)].map((m) => m[1]);
      const want = districts.filter((d) => districtListings(d, listings).some((l) => !kind || l.kind === kind)).map((d) => d.slug);
      assert.deepEqual(linked, want, p);
    }
    // An off-plan or foreign page has nothing to do with a page of ready Jeddah homes.
    for (const p of ['properties/off-plan', 'properties/international']) assert.ok(!main(page(`${prefix}/${p}/`)).includes('/districts/'), p);
    const home = page(`${prefix}/`);
    assert.ok(home.slice(home.indexOf('<footer')).includes(`href="${prefix}/districts/"`));
  });
}

for (const [locale, prefix] of both) {
  test(`${prefix || '/en'}: a listing links its district page exactly when that page shows it`, () => {
    for (const l of listings) {
      const want = districts.filter((d) => districtListings(d, listings).some((x) => x.id === l.id)).map((d) => `${prefix}/districts/${d.slug}/`);
      const got = [...main(page(`${prefix}/properties/${l.slug}/`)).matchAll(/href="((?:\/ar)?\/districts\/[^"]+)"/g)].map((m) => m[1]);
      assert.deepEqual(got, want, `${l.id} ${locale}`);
    }
  });
}

test('the search description of /districts/ names the districts with something for sale, and no empty one', () => {
  for (const [locale, prefix] of both) {
    const meta = decode(page(`${prefix}/districts/`).match(/<meta name="description" content="([^"]*)"/)[1]);
    assert.equal(meta, districtsMeta(districtsOf(districts, listings).map((x) => x.district), locale));
  }
});

test('the sitemap has every district page with something for sale and no empty one, without a date we cannot prove', () => {
  const xml = readFileSync(path.join(dist, 'sitemap-0.xml'), 'utf8');
  for (const [, prefix] of both) for (const d of [null, ...districts]) {
    const loc = `https://bona-real-estate.com${prefix}/districts/${d ? `${d.slug}/` : ''}`;
    const entry = xml.match(new RegExp(`<url><loc>${loc}</loc>[\\s\\S]*?</url>`))?.[0];
    if (d && !districtListings(d, listings).length) { assert.ok(!xml.includes(loc), `${loc} is empty and in the sitemap`); continue; }
    assert.ok(entry, `${loc} is not in the sitemap`);
    assert.doesNotMatch(entry, /<lastmod>/);
  }
});

test('the rentals page: open to Google only while there is a rental; without one it says so and offers WhatsApp', () => {
  const rentals = listings.filter((l) => l.category === 'rent');
  const xml = readFileSync(path.join(dist, 'sitemap-0.xml'), 'utf8');
  const llms = readFileSync(path.join(dist, 'llms.txt'), 'utf8');
  for (const [locale, prefix] of both) {
    const route = `${prefix}/properties/for-rent/`;
    const html = page(route);
    assert.match(html.match(/<meta name="robots" content="([^"]+)"/)[1], rentals.length ? /^index, follow/ : /^noindex/, route);
    assert.equal(xml.includes(`<loc>https://bona-real-estate.com${route}</loc>`), rentals.length > 0, `${route}: sitemap`);
    assert.equal(html.includes('data-properties'), rentals.length > 0, `${route}: filters and the count stand only over homes`);
    if (rentals.length) continue;
    assert.ok(decode(main(html)).includes(ui.forRentEmpty[locale]), `${route}: says that there is no home for rent now`);
    assert.match(main(html), /<a href="https:\/\/wa\.me\/[^"]+"[^>]*data-cta="rent_whatsapp"/, `${route}: offers the contact`);
  }
  assert.equal(llms.includes('(https://bona-real-estate.com/properties/for-rent/)'), rentals.length > 0, 'llms.txt');
});

test('llms.txt names every district page with something for sale, and no empty one', () => {
  const llms = readFileSync(path.join(dist, 'llms.txt'), 'utf8');
  for (const d of districts) assert.equal(llms.includes(`https://bona-real-estate.com/districts/${d.slug}/`), districtListings(d, listings).length > 0, d.slug);
});
