/**
 * Structured-data and on-page SEO checks over the BUILT site (dist/), not the source: the assertions
 * are made against what actually ships, so they cannot pass on code that never reached the output.
 *
 *   npm run build && node --test test/seo-jsonld.test.mjs      (or: npm run test:dist)
 *
 * Why these checks exist (Search Console + live-SERP review, 2026-09-24):
 *   - URL inspection of six content pages listed the detected BreadcrumbList under the label "Unnamed item".
 *     That label is cosmetic: Search Console names a detected entity by its `name`, and a BreadcrumbList
 *     carried none. The breadcrumbs were valid and eligible; the label is not an error, a warning, or a
 *     ranking factor. Giving the list a `name` only makes the report readable.
 *   - The homepage meta description was 214 characters, well past the ~155–160 a conventional snippet shows.
 *   - The off-plan section ranks ~22 for its branded-residences query while its title/H1 said only
 *     "Off-plan residences", although the page's own intro copy is about branded residences.
 * Everything else here is a semantic guard: breadcrumb JSON-LD must mirror the visible trail, point at
 * pages that exist, and be referenced by the page's WebPage node; FAQPage questions must be the visible
 * ones; the bilingual canonical/hreflang pairing on the opportunity pages must stay intact.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { liveSummary, localFaq, recordFor, sheetDateText, sheetVars } from '../src/lib/units-summary.mjs';
import { isBedLabel, parsePublishedUnits } from '../services/api/lib/published-units.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const SITE = 'https://bona-real-estate.com';

assert.ok(existsSync(path.join(dist, 'index.html')), `dist/ is missing — run \`npm run build\` first (looked in ${dist})`);

// ---- load every built page once ------------------------------------------------------------------

function* htmlFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* htmlFiles(p);
    else if (e.name === 'index.html') yield p;
  }
}

const decode = (s) => s
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'").replace(/&nbsp;/g, ' ');
const text = (html) => decode(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

function loadPage(file) {
  const html = readFileSync(file, 'utf8');
  const rel = path.relative(dist, path.dirname(file)).split(path.sep).filter(Boolean).join('/');
  const route = rel ? `/${rel}/` : '/';
  const ld = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  let graph = null;
  if (ld) {
    const doc = JSON.parse(ld[1]);
    graph = Array.isArray(doc['@graph']) ? doc['@graph'] : [doc];
  }
  const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1] ?? null;
  const description = html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? null;
  const title = html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? null;
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? null;
  const noindex = /<meta name="robots" content="noindex/.test(html);
  const nav = html.match(/<nav aria-label="(?:Breadcrumb|مسار التنقل)"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? null;
  const visibleTrail = nav ? [...nav.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => text(m[1])) : null;
  const lang = html.match(/<html lang="([^"]+)" dir="([^"]+)"/);
  return {
    file, route, html, graph, canonical, noindex,
    description: description == null ? null : decode(description),
    title: title == null ? null : text(title),
    h1: h1 == null ? null : text(h1),
    visibleTrail,
    lang: lang?.[1] ?? null, dir: lang?.[2] ?? null,
    hreflang: Object.fromEntries([...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)].map((m) => [m[1], m[2]])),
  };
}

const pages = [...htmlFiles(dist)].map(loadPage);
const indexable = pages.filter((p) => !p.noindex);
const byRoute = new Map(pages.map((p) => [p.route, p]));
const page = (route) => {
  const p = byRoute.get(route);
  assert.ok(p, `no built page for ${route}`);
  return p;
};
const nodesOf = (p, type) => (p.graph ?? []).filter((n) => (Array.isArray(n['@type']) ? n['@type'] : [n['@type']]).includes(type));
const withBreadcrumbs = indexable.filter((p) => nodesOf(p, 'BreadcrumbList').length);

assert.ok(pages.length > 20, `expected a full site in dist/, found ${pages.length} pages`);

// ---- source-of-truth for listing routes ------------------------------------------------------------
// src/pages/properties/[slug].astro (and /ar/) build an EN + AR page for every listings.json entry whose
// slug is not reserved, whatever its status. Read the JSON directly (no TS import) so the test decides
// "should this route exist?" from the same data the build used.

const listingsSource = JSON.parse(readFileSync(path.join(root, 'src', 'data', 'listings.json'), 'utf8'));
const sourceSlugs = new Set(listingsSource.map((l) => l.slug));
// Mirrors `reservedSlugs` in src/lib/listings.ts: kindSlug + categorySlug values, which are routes of their own.
const RESERVED_SLUGS = new Set(['houses', 'apartments', 'land', 'buildings', 'for-sale', 'for-rent', 'off-plan', 'international']);

/** Skip reason when the source data cannot produce a listing page for `slug`; null when the route must be built. */
function listingSkipReason(slug, source = sourceSlugs, reserved = RESERVED_SLUGS) {
  if (!source.has(slug)) return `"${slug}" is not in src/data/listings.json — the listing was delisted, so this listing-specific check no longer applies`;
  if (reserved.has(slug)) return `"${slug}" is a reserved section slug, so the route rule never builds a listing page for it`;
  return null;
}

/** The built page for a route the source says must exist; a missing route is a build regression, not a skip. */
function requireBuiltListing(route, built = byRoute) {
  const p = built.get(route);
  assert.ok(p, `${route}: the listing is in src/data/listings.json, so the route rule should have built it, but it is missing from dist/`);
  return p;
}

// ---- the cosmetic "Unnamed item" label in Search Console -----------------------------------------
// A nameless BreadcrumbList is still valid; Search Console just cannot label it. The `name` is a
// readability nicety for the report, not a fix for an error or an eligibility problem.

function assertNamedBreadcrumb(node, where) {
  assert.equal(typeof node.name, 'string', `${where}: BreadcrumbList has no \`name\`, so Search Console would label it "Unnamed item" (cosmetic, not an error)`);
  assert.ok(node.name.trim().length > 0, `${where}: BreadcrumbList name is empty`);
}

test('self-check: the "named breadcrumb" assertion can fail', () => {
  assert.throws(() => assertNamedBreadcrumb({ '@type': 'BreadcrumbList', itemListElement: [] }, 'probe'));
  assert.throws(() => assertNamedBreadcrumb({ '@type': 'BreadcrumbList', name: '  ' }, 'probe'));
});

test('every BreadcrumbList carries a name, so Search Console shows a label instead of "Unnamed item"', () => {
  assert.ok(withBreadcrumbs.length >= 6, `expected breadcrumbs on the content pages, found them on ${withBreadcrumbs.length}`);
  for (const p of withBreadcrumbs) {
    for (const node of nodesOf(p, 'BreadcrumbList')) assertNamedBreadcrumb(node, p.route);
  }
});

test('the breadcrumb name is the trail itself, in the page language', () => {
  for (const p of withBreadcrumbs) {
    const [node] = nodesOf(p, 'BreadcrumbList');
    // Same normalisation as breadcrumbJsonLd() in src/lib/seo.ts: trim each name, drop empties, join.
    // A failure here is a real trail mismatch, not a whitespace artefact of the implementation.
    const trail = node.itemListElement.map((it) => (it.name ?? '').trim()).filter(Boolean).join(' › ');
    assert.equal(node.name, trail, `${p.route}: the name should read as the visible trail`);
  }
});

// ---- breadcrumb semantics --------------------------------------------------------------------------

test('breadcrumb items are complete: ordered positions, non-empty names, absolute item URLs', () => {
  for (const p of withBreadcrumbs) {
    const [node] = nodesOf(p, 'BreadcrumbList');
    assert.ok(Array.isArray(node.itemListElement) && node.itemListElement.length >= 2, `${p.route}: a breadcrumb needs at least Home and the page`);
    node.itemListElement.forEach((it, i) => {
      assert.equal(it['@type'], 'ListItem', `${p.route} #${i + 1}`);
      assert.equal(it.position, i + 1, `${p.route} #${i + 1}: positions must be 1..n in order`);
      assert.equal(typeof it.name, 'string', `${p.route} #${i + 1}: ListItem without a name`);
      assert.ok(it.name.trim(), `${p.route} #${i + 1}: empty ListItem name`);
      assert.equal(typeof it.item, 'string', `${p.route} #${i + 1}: item must be the page URL`);
      assert.ok(it.item.startsWith(`${SITE}/`), `${p.route} #${i + 1}: item must be absolute on the canonical origin, got ${it.item}`);
    });
  }
});

test('every breadcrumb URL is a page that was actually built, and the last one is this page', () => {
  for (const p of withBreadcrumbs) {
    const [node] = nodesOf(p, 'BreadcrumbList');
    for (const it of node.itemListElement) {
      const route = it.item.slice(SITE.length);
      assert.ok(byRoute.has(route), `${p.route}: breadcrumb points at ${route}, which is not in dist/`);
    }
    const last = node.itemListElement.at(-1);
    assert.equal(last.item, p.canonical, `${p.route}: the last crumb must be the canonical URL`);
    assert.equal(node['@id'], `${p.canonical}#breadcrumb`, `${p.route}: BreadcrumbList @id`);
  }
});

test("the page's WebPage node references its BreadcrumbList by @id", () => {
  for (const p of withBreadcrumbs) {
    const [crumb] = nodesOf(p, 'BreadcrumbList');
    const webPage = (p.graph ?? []).find((n) => n['@id'] === `${p.canonical}#webpage`);
    assert.ok(webPage, `${p.route}: no WebPage-family node with @id ${p.canonical}#webpage`);
    assert.deepEqual(webPage.breadcrumb, { '@id': crumb['@id'] }, `${p.route}: WebPage.breadcrumb must point at the BreadcrumbList`);
  }
});

test('where a breadcrumb is visible, the JSON-LD names match it item for item', () => {
  const visible = withBreadcrumbs.filter((p) => p.visibleTrail);
  assert.ok(visible.length >= 4, `expected visible breadcrumbs on listing, FAQ and privacy pages; found ${visible.length}`);
  for (const p of visible) {
    const [node] = nodesOf(p, 'BreadcrumbList');
    assert.deepEqual(node.itemListElement.map((it) => it.name), p.visibleTrail, `${p.route}: JSON-LD breadcrumb differs from the one the visitor sees`);
  }
});

test('one BreadcrumbList per page, and the JSON-LD on every indexable page parses', () => {
  for (const p of indexable) {
    assert.ok(Array.isArray(p.graph) && p.graph.length > 0, `${p.route}: no JSON-LD @graph`);
    assert.ok(nodesOf(p, 'BreadcrumbList').length <= 1, `${p.route}: more than one BreadcrumbList`);
  }
});

// ---- image URLs in the JSON-LD are absolute ------------------------------------------------------------
// GEO audit 8 Dec 2026: listing `image`, ItemList `image` and the tour `thumbnailUrl` were "/listings/…"
// paths. Search engines resolve them against the page, but other readers of the JSON-LD (AI answer
// engines, feeds) take the value as is. Every image-bearing key, at any depth, must be an https URL.

const IMAGE_KEYS = new Set(['image', 'thumbnailUrl', 'contentUrl', 'logo']);
/** An absolute https URL with a host, written exactly as the URL parser serialises it ("https://", "https:/x",
 * "/x" or strings the parser would repair, such as a backslash or a tab after "https://", are not). */
const isAbsoluteHttps = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && x.hostname !== '' && x.href === u; } catch { return false; } };
const typesOf = (n) => (Array.isArray(n['@type']) ? n['@type'] : [n['@type']]);
function relativeImageUrls(node, where = '', out = []) {
  if (Array.isArray(node)) { node.forEach((n, i) => relativeImageUrls(n, `${where}[${i}]`, out)); return out; }
  if (!node || typeof node !== 'object') return out;
  for (const [k, v] of Object.entries(node)) {
    const imageValue = IMAGE_KEYS.has(k) || (k === 'url' && typesOf(node).includes('ImageObject'));
    if (imageValue) for (const u of Array.isArray(v) ? v : [v]) if (typeof u === 'string' && !isAbsoluteHttps(u)) out.push(`${where}.${k}: ${u}`);
    if (v && typeof v === 'object') relativeImageUrls(v, `${where}.${k}`, out);
  }
  return out;
}

test('self-check: the absolute-image assertion can fail', () => {
  assert.deepEqual(relativeImageUrls([{ image: ['/listings/x/01.jpg', 'https://bona-real-estate.com/a.jpg', 'https://', 'https:///x.jpg', 'https://\\x.jpg', 'https://\t/x.jpg', 'http://bona-real-estate.com/b.jpg'], thumbnailUrl: '/t.jpg',
    primaryImageOfPage: { '@type': 'ImageObject', url: 'og.jpg' }, logo: { '@type': ['ImageObject', 'Thing'], url: '/logo.png' }, url: '/not-an-image/' }], '/p/'),
  ['/p/[0].image: /listings/x/01.jpg', '/p/[0].image: https://', '/p/[0].image: https:///x.jpg', '/p/[0].image: https://\\x.jpg', '/p/[0].image: https://\t/x.jpg', '/p/[0].image: http://bona-real-estate.com/b.jpg', '/p/[0].thumbnailUrl: /t.jpg',
    '/p/[0].primaryImageOfPage.url: og.jpg', '/p/[0].logo.url: /logo.png']);
});

test('every image URL in the JSON-LD is an absolute https URL, on every indexable page', () => {
  const bad = indexable.flatMap((p) => relativeImageUrls(p.graph ?? [], p.route));
  assert.deepEqual(bad.slice(0, 10), [], `${bad.length} relative image URL(s) in the JSON-LD`);
});

// ---- homepage snippet --------------------------------------------------------------------------------

test('the homepage title names Bona Real Estate and Jeddah once; the hero keeps the tagline', () => {
  const en = page('/');
  const ar = page('/ar/');
  // 22 Dec 2026: "Bona Real Estate — Jeddah" had no search words; the part after the brand says what the site offers.
  assert.equal(en.title, 'Bona Real Estate — Luxury villas and apartments in Jeddah');
  // Arabic: nameAr (no Arabic legal name on file) plus what the site has; "بونا — جدة" was too short for Bing (8 Dec 2026).
  assert.equal(ar.title, 'بونا — فلل وشقق فاخرة للبيع في جدة');
  for (const p of [en, ar]) assert.ok(p.title.length <= 60, `${p.route}: title is ${p.title.length} characters`);
  // The hero puts each tagline word in its own span. Join those spans, so the
  // check is the tagline itself.
  const heroWords = (html) => {
    const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? '';
    return [...h1.matchAll(/<span[^>]*>([\s\S]*?)<\/span>/g)].map((m) => text(m[1])).join(' ');
  };
  assert.equal(heroWords(en.html), 'Exceptional homes, quietly.');
  assert.equal(heroWords(ar.html), 'منازل استثنائية، بهدوء.');
  // The H1 text itself has the spaces too (a real space between the spans, not only the CSS gap): the geo-optimizer
  // audit of 22 Dec 2026 read "Exceptionalhomes,quietly.", and so do crawlers, AI readers and screen readers.
  assert.equal(en.h1, 'Exceptional homes, quietly.');
  assert.equal(ar.h1, 'منازل استثنائية، بهدوء.');
  assert.match(en.html, /property="og:title" content="Bona Real Estate — Luxury villas and apartments in Jeddah"/);
  assert.match(ar.html, /property="og:title" content="بونا — فلل وشقق فاخرة للبيع في جدة"/);
});

test('the property indexes have a search title of their own and keep the short H1 label', async () => {
  // Search Console, 22 Dec 2026: "Apartments — Bona" (17 characters), "الشقق — بونا" and the other one-word index titles
  // had no search words. The <title> now comes from the `…Title` key and the H1 from the `…Heading` key (ui.properties
  // on /properties/). The words are free to change (the site gardener edits the `…Title` keys), so this checks where
  // each string goes and its length, not the words. 20–53 characters before the 7-character brand suffix = at most 60.
  const { ui } = await import('../src/lib/i18n.ts');
  const indexes = {
    '/properties/': ['propertiesPageTitle', 'properties'],
    '/properties/for-sale/': ['forSaleTitle', 'forSaleHeading'],
    '/properties/for-rent/': ['forRentTitle', 'forRentHeading'],
    '/properties/international/': ['internationalTitle', 'internationalHeading'],
    '/properties/houses/': ['housesPageTitle', 'housesPageHeading'],
    '/properties/apartments/': ['apartmentsPageTitle', 'apartmentsPageHeading'],
  };
  for (const [route, [titleKey, headingKey]] of Object.entries(indexes)) {
    for (const lang of ['en', 'ar']) {
      const p = page(lang === 'ar' ? `/ar${route}` : route);
      const seoTitle = ui[titleKey]?.[lang];
      assert.ok(seoTitle, `ui.${titleKey}.${lang} is missing`);
      assert.ok(seoTitle.length >= 20 && seoTitle.length <= 53, `ui.${titleKey} (${lang}) is ${seoTitle.length} characters`);
      assert.equal(p.title, `${seoTitle} — ${lang === 'ar' ? 'بونا' : 'Bona'}`, `${p.route}: <title>`);
      assert.equal(p.h1, ui[headingKey][lang], `${p.route}: the H1 stays the short label`);
      assert.notEqual(p.title.replace(/ — (?:Bona|بونا)$/, ''), p.h1, `${p.route}: the search title is still the H1 label`);
      const [crumb] = nodesOf(p, 'BreadcrumbList');
      assert.equal(crumb.itemListElement.at(-1).name, route === '/properties/' ? ui.properties[lang] : p.h1, `${p.route}: breadcrumb`);
    }
  }
});

test('the footer credits A2Z IT Solutions once, with a followed link to its Bona page in the page language', () => {
  // SEO audit, 22 Dec 2026: nothing linked to a2zitsa.com, the studio that built and runs this site.
  const withFooter = pages.filter((p) => p.html.includes('<footer'));
  assert.ok(withFooter.length >= 30, `expected the footer on the site's pages, found it on ${withFooter.length}`);
  for (const p of withFooter) {
    const links = [...p.html.matchAll(/<a [^>]*\bdata-credit\b[^>]*>([\s\S]*?)<\/a>/g)];
    assert.equal(links.length, 1, `${p.route}: ${links.length} credit links`);
    const [tag, label] = links[0];
    const href = `https://a2zitsa.com/${p.lang === 'ar' ? 'ar' : 'en'}/work/bona/`;
    assert.ok(tag.includes(`href="${href}"`), `${p.route}: credit link should go to ${href}: ${tag}`);
    assert.doesNotMatch(tag, /\brel="[^"]*\b(?:nofollow|sponsored|ugc)\b/, `${p.route}: the credit link must be a followed link`);
    assert.equal(text(label), 'A2Z IT Solutions');
  }
});

test('Bona is a service area in Jeddah: no street address, postcode, map pin or office map on any page or in llms.txt', () => {
  // Owner, 22 Dec 2026: "Service area, no pin". The site gave an office in Al Rawdah District, Jeddah 23432, with its
  // coordinates in the meta tags and the JSON-LD and a Google map on /contact/. Phone, WhatsApp, email and the form stay.
  const OLD = /21\.5433|39\.1728|\b23432\b|Al Rawdah District/;
  for (const p of pages) {
    assert.doesNotMatch(p.html, /<meta name="(?:geo\.position|ICBM)"/, `${p.route}: a map-pin meta tag`);
    assert.doesNotMatch(p.html, OLD, `${p.route}: the old office address or pin`);
  }
  for (const [route, area, note] of [['/', 'Jeddah, Saudi Arabia', 'Viewings and meetings by appointment'], ['/ar/', 'جدة، المملكة العربية السعودية', 'المعاينات واللقاءات بموعد مسبق']]) {
    const p = page(route);
    const org = nodesOf(p, 'RealEstateAgent')[0];
    assert.ok(org, `${route}: no RealEstateAgent node`);
    assert.equal(org.geo, undefined, `${route}: the organisation still has geo`);
    assert.deepEqual(Object.keys(org.address).sort(), ['@type', 'addressCountry', 'addressLocality', 'addressRegion'], `${route}: city-level address only`);
    assert.deepEqual(org.areaServed.map((a) => a['@type']), ['City', 'Country']);
    assert.equal(org.areaServed[0].name, area.split(/[،,]/)[0]);
    const footer = p.html.match(/<footer[\s\S]*<\/footer>/)?.[0] ?? '';
    assert.doesNotMatch(footer, /<address/, `${route}: the footer still has an address block`);
    const footerArea = footer.match(/<p[^>]*data-service-area[^>]*>([\s\S]*?)<\/p>/)?.[1];
    assert.ok(footerArea, `${route}: no service area in the footer`);
    assert.equal(text(footerArea.replace(/<br\s*\/?>/g, ' ')), `${area} ${note}`);
    const contact = page(route === '/' ? '/contact/' : '/ar/contact/');
    assert.doesNotMatch(contact.html, /<iframe[^>]+google\.com\/maps/, `${contact.route}: the office map is still there`);
    assert.doesNotMatch(contact.html, /data-cta="contact_map"/, `${contact.route}: the map link is still there`);
    const contactArea = contact.html.match(/<dd[^>]*data-service-area[^>]*>([\s\S]*?)<\/dd>/)?.[1];
    assert.ok(contactArea, `${contact.route}: no service area`);
    assert.equal(text(contactArea.replace(/<br\s*\/?>/g, ' ')), `${area} ${note}`);
    assert.match(contact.html, /href="tel:\+966/, `${contact.route}: the phone link`);
  }
  for (const file of ['llms.txt', 'llms-full.txt']) {
    const body = readFileSync(path.join(dist, file), 'utf8');
    assert.doesNotMatch(body, OLD, `${file}: the old office address or pin`);
  }
  assert.match(readFileSync(path.join(dist, 'llms-full.txt'), 'utf8'), /- Service area: Jeddah, Makkah Province, Saudi Arabia; no public office address/);
});

test('the land index names Jeddah in the title, H1 and description', () => {
  // The land index is built only while the site lists a plot (src/pages/properties/[slug].astro: kindsPresent()), and
  // the deploy's TK sync can take every plot off (TK sends no price for any of them, or prices them all over the cap).
  // The site must still deploy then, without the index and without an llms.txt entry for it. Codex review of PR #108,
  // fix round after 500a6c0 (finding 4): this test failed on such a build, stopped the deploy, and the old site went on
  // listing the plots. validate.mjs keeps `kind` in step with `type`, so `kind` says which listings are plots.
  if (!listingsSource.some((l) => l.kind === 'land')) {
    for (const route of ['/properties/land/', '/ar/properties/land/']) assert.ok(!byRoute.has(route), `no plot is listed, yet ${route} was built`);
    const llms = readFileSync(path.join(dist, 'llms.txt'), 'utf8');
    assert.ok(!llms.includes(`${SITE}/properties/land/`), 'no plot is listed, yet llms.txt links the land index');
    return;
  }
  const en = page('/properties/land/');
  const ar = page('/ar/properties/land/');
  assert.equal(en.title, 'Land & Plots for Sale in Jeddah — Bona');
  assert.equal(en.h1, 'Land & Plots for Sale in Jeddah');
  assert.match(en.description, /in Jeddah/);
  assert.match(en.description, /aerial views and location maps/);
  assert.equal(ar.title, 'أراضٍ وقطع للبيع في جدة — بونا');
  assert.equal(ar.h1, 'أراضٍ وقطع للبيع في جدة');
  assert.match(ar.description, /في جدة/);
  const llms = readFileSync(path.join(dist, 'llms.txt'), 'utf8');
  const line = llms.split('\n').find((l) => l.includes(`](${SITE}/properties/land/)`));
  assert.ok(line, 'llms.txt has no entry for /properties/land/');
  assert.equal(line.match(/^- \[([^\]]+)\]\(/)?.[1], en.h1);
});

test('the notes restate cited answers, and llms.txt says when to use the site', () => {
  const index = page('/journal/');
  assert.equal(index.h1, 'Notes');
  assert.match(index.html, /\/journal\/licensed-brokerage\//);
  const article = page('/journal/licensed-brokerage/');
  // FAL 1100313556 is the broker's licence, not Bona's (owner 2026-12-08): the note says Bona works through him.
  assert.match(article.h1, /licensed broker\b/);
  assert.match(article.html, /1100313556/);
  assert.match(article.html, /href="\/faq\/#licence"/);
  const ar = page('/ar/journal/non-saudi-ownership-jeddah/');
  assert.equal(ar.dir, 'rtl');
  assert.match(ar.h1, /غير السعودي/);
  // The note once said a non-Saudi could buy "only" inside the zones; Art. 2(3) gives a legal resident one home
  // outside them (owner 2026-12-08), so neither title may say "only" again.
  assert.doesNotMatch(ar.h1, /فقط/);
  assert.doesNotMatch(page('/journal/non-saudi-ownership-jeddah/').h1, /\bonly\b/i);
  const llms = readFileSync(path.join(dist, 'llms.txt'), 'utf8');
  assert.match(llms, /## When to use Bona/);
  assert.match(llms, /Do not use this site for a valuation/);
  const line = llms.split('\n').find((l) => l.includes(`](${SITE}/journal/licensed-brokerage/)`));
  assert.ok(line, 'llms.txt has no entry for the licence note');
  assert.equal(line.match(/^- \[([^\]]+)\]\(/)?.[1], article.h1);
});

test('every fixed page has a search description of 100–155 characters', () => {
  // Bing Webmaster (2026-12-08) flagged 13 category, contact and journal pages as "meta description too
  // short": they reused a one-line visible intro of 53–99 characters. Single listing pages (the route rule of
  // listingSkipReason: a listings.json slug that is not a reserved section) are left out because their
  // description comes from listing data the intake writes, and a data edit must never fail a deploy.
  // metaDescription() cuts anything over 155 characters (ending it in "…"), so this check
  // catches short descriptions; over-long source copy is caught by the source test below for property indexes.
  const listingSlug = (route) => route.match(/^\/(?:ar\/)?properties\/([^/]+)\/$/)?.[1];
  const isListing = (route) => { const slug = listingSlug(route); return Boolean(slug) && listingSkipReason(slug) === null; };
  const fixed = indexable.filter((p) => !isListing(p.route));
  assert.ok(fixed.length >= 30, `expected at least 30 fixed pages, found ${fixed.length}`);
  const bad = fixed
    .filter((p) => !p.description || p.description.length < 100 || p.description.length > 155)
    .map((p) => `${p.route} (${p.description?.length ?? 0} chars)`);
  assert.deepEqual(bad, [], `descriptions outside 100–155 characters: ${bad.join(', ')}`);
});

test('every property index description is 100–155 characters, including indexes not built today', async () => {
  // /properties/buildings/ (and any other kind or category index) is built as soon as the intake publishes a
  // listing of that kind, so its description is checked from the copy itself, not only from dist/.
  const { ui } = await import('../src/lib/i18n.ts');
  const page = readFileSync(path.join(root, 'src/components/pages/PropertiesPage.astro'), 'utf8');
  const wiring = {
    forSaleMetaDesc: 'buy', forRentMetaDesc: 'rent', offPlanMetaDesc: "'off-plan'", internationalMetaDesc: 'international',
    housesPageMetaDesc: 'house', apartmentsPageMetaDesc: 'apartment', landPageMetaDesc: 'land', buildingsPageMetaDesc: 'building',
  };
  for (const key of ['propertiesMetaDesc', ...Object.keys(wiring)]) {
    assert.ok(ui[key], `ui.${key} is missing from src/lib/i18n.ts`);
    for (const lang of ['en', 'ar']) {
      // Measured the way metaDescription() renders it: whitespace runs collapsed, ends trimmed.
      const len = (ui[key][lang] ?? '').replace(/\s+/g, ' ').trim().length;
      assert.ok(len >= 100 && len <= 155, `ui.${key} (${lang}) is ${len} chars`);
    }
  }
  // Each index maps to its own description, and the <meta> description is built from those mappings.
  // Whitespace is removed first, so reformatting the page never fails this check; a trailing comma after the
  // meta entry (`meta: ui.x, }`) is allowed too.
  const code = page.replace(/\s+/g, '');
  for (const [key, entry] of Object.entries(wiring)) {
    const esc = entry.replace(/[-']/g, (c) => `\\${c}`);
    assert.match(code, new RegExp(`${esc}:\\{[^}]*\\bmeta:ui\\.${key},?\\}`), `${entry} does not use ui.${key} as its meta`);
  }
  assert.ok(code.includes('constmetaDesc=metaDescription(kind?t(kindCopy[kind].meta,locale):all?t(ui.propertiesMetaDesc,locale):t(copy[category!].meta,locale));'),
    'PropertiesPage.astro no longer builds metaDesc from the meta keys');
  assert.match(code, /<Base[^>]*description=\{metaDesc\}/);
});

test('the homepage meta description fits a conventional snippet and keeps the positioning', () => {
  const en = page('/');
  const ar = page('/ar/');
  assert.ok(en.description, 'homepage has no meta description');
  assert.ok(en.description.length <= 160, `EN homepage description is ${en.description.length} chars; Google shows ~155–160 before cutting it off`);
  assert.match(en.description, /private luxury real estate boutique in Jeddah/, 'the positioning sentence must survive the cut');
  assert.match(en.description, /off-market/, 'off-market is part of the proposition');
  assert.ok(ar.description, 'Arabic homepage has no meta description');
  assert.ok(ar.description.length <= 160, `AR homepage description is ${ar.description.length} chars`);
  assert.match(ar.description, /بوتيك عقاري فاخر في جدة/);
  // The long-form description still belongs to the Organization / WebSite nodes, unchanged.
  const org = nodesOf(en, 'RealEstateAgent')[0];
  assert.match(org.description, /select international destinations/);
});

// ---- the off-plan opportunity page ----------------------------------------------------------------

test('the off-plan section names branded residences in its title, H1 and breadcrumb (EN)', () => {
  const p = page('/properties/off-plan/');
  assert.match(p.title, /^Off-plan and branded residences — Bona$/);
  assert.equal(p.h1, 'Off-plan and branded residences');
  const [crumb] = nodesOf(p, 'BreadcrumbList');
  assert.equal(crumb.itemListElement.at(-1).name, 'Off-plan and branded residences');
  const collection = nodesOf(p, 'CollectionPage')[0];
  assert.equal(collection.mainEntity.name, 'Off-plan and branded residences');
  assert.equal(collection.mainEntity.numberOfItems, collection.mainEntity.itemListElement.length);
});

// llms.txt is generated by scripts/og/gen-llms.mjs (page titles from marketing/page-meta.json, falling
// back to the generator's own labels) and copied from public/ into dist/. The site title comes from
// src/lib/i18n.ts, a separate source, so this check keeps the two from drifting apart. It compares the
// llms line against the BUILT page rather than a literal, so a future retitle only has to change one side
// for the test to point at the other.
test('llms.txt describes the off-plan page with the same title the built page carries', () => {
  const p = page('/properties/off-plan/');
  const llms = readFileSync(path.join(dist, 'llms.txt'), 'utf8');
  const line = llms.split('\n').find((l) => l.includes(`](${SITE}/properties/off-plan/)`));
  assert.ok(line, 'llms.txt has no entry for /properties/off-plan/');
  const llmsTitle = line.match(/^- \[([^\]]+)\]\(/)?.[1];
  assert.ok(llmsTitle, `could not parse the page title out of: ${line}`);
  const builtTitle = p.title.replace(/\s+—\s+Bona$/, '');
  assert.equal(llmsTitle, builtTitle, `llms.txt calls the off-plan page "${llmsTitle}" but the built <title> says "${builtTitle}"`);
  assert.equal(llmsTitle, p.h1, `llms.txt calls the off-plan page "${llmsTitle}" but the built H1 says "${p.h1}"`);
});

test('the Arabic off-plan section is unchanged and still the hreflang twin', () => {
  const p = page('/ar/properties/off-plan/');
  assert.equal(p.h1, 'مشاريع على الخارطة');
  assert.equal(p.dir, 'rtl');
  assert.equal(p.hreflang.en, `${SITE}/properties/off-plan/`);
  assert.equal(page('/properties/off-plan/').hreflang.ar, `${SITE}/ar/properties/off-plan/`);
});

// ---- the two Arabic listing opportunities: title, H1 and breadcrumb carry the exact names -------------
// Listings come and go with the portfolio sync, so whether one of these pages should exist is decided by
// the SOURCE data, not by what happens to be in dist/. The route rule (src/pages/properties/[slug].astro
// and its /ar/ twin) builds an EN and an AR page for every entry in src/data/listings.json whose slug is
// not a reserved section slug, regardless of status. So:
//   - slug absent from listings.json (or reserved)  → the listing was delisted; skip with an explicit reason.
//   - slug present in listings.json but not in dist/ → a build regression; fail loudly, never skip.
// While the page exists, every assertion below still applies in full.

test('self-check: the listing skip rule tells "absent from source" apart from "in source but not built"', () => {
  const source = new Set(['dari-q-al-salamah']);
  assert.match(listingSkipReason('no-such-listing', source), /not in src\/data\/listings\.json/);
  assert.equal(listingSkipReason('dari-q-al-salamah', source), null, 'a source-present slug must not be skipped');
  assert.match(listingSkipReason('houses', new Set(['houses'])), /reserved/);
  // The non-skipped path must FAIL, not pass quietly, when the built route is missing.
  assert.throws(() => requireBuiltListing('/properties/dari-q-al-salamah/', new Map()), /missing from dist\//);
  assert.equal(requireBuiltListing('/', byRoute).route, '/');
});

for (const [route, name] of [
  ['/ar/properties/dari-q-al-salamah/', 'شقق داري كيو، السلامة'],
  ['/ar/properties/darco-prime-waterfront-al-shati/', 'داركو برايم الواجهة البحرية، الشاطئ'],
  ['/properties/dari-q-al-salamah/', 'Dari Q Apartments, Al Salamah'],
  ['/properties/darco-prime-waterfront-al-shati/', 'Darco Prime Waterfront, Al-Shati'],
]) {
  const slug = route.replace(/^(?:\/ar)?\/properties\//, '').replace(/\/$/, '');
  const skip = listingSkipReason(slug) ?? false;
  test(`${route}: title, H1, breadcrumb and listing node all name "${name}"`, { skip }, () => {
    const p = requireBuiltListing(route);
    const ar = route.startsWith('/ar/');
    assert.equal(p.h1, name);
    // A listing may carry an seoTitle (project pages, 2026-10-02): then the title tag leads with that instead
    // of the listing name; H1, breadcrumb and the listing node still carry the name.
    const seoTitle = listingsSource.find((l) => l.slug === slug)?.seoTitle?.[ar ? 'ar' : 'en'];
    assert.ok(p.title.startsWith(seoTitle ?? name), `title "${p.title}" should start with ${seoTitle ? 'the seoTitle' : 'the listing name'}`);
    assert.ok(p.title.includes(ar ? 'جدة' : 'Jeddah'), 'the title carries the city');
    assert.ok(p.title.endsWith(ar ? '| بونا' : '| Bona'), 'brand suffix');
    const [crumb] = nodesOf(p, 'BreadcrumbList');
    assert.equal(crumb.itemListElement.at(-1).name, name);
    assert.equal(nodesOf(p, 'RealEstateListing')[0].name, name);
    assert.equal(p.canonical, `${SITE}${route}`);
    assert.equal(p.lang, ar ? 'ar' : 'en');
    assert.equal(p.dir, ar ? 'rtl' : 'ltr');
    assert.equal(p.hreflang['x-default'], `${SITE}${route.replace(/^\/ar\//, '/')}`);
  });
}

// ---- FAQ: schema only where the questions are visible ----------------------------------------------

test('FAQPage appears only where questions are visible (/faq/ and listings with an faq), matching them', () => {
  for (const p of indexable) {
    const isFaq = /^(\/ar)?\/faq\/$/.test(p.route);
    const listingSlug = p.route.match(/^(?:\/ar)?\/properties\/([^/]+)\/$/)?.[1];
    const listing = listingSlug && listingsSource.find((l) => l.slug === listingSlug);
    const lang = p.route.startsWith('/ar/') ? 'ar' : 'en';
    const expected = isFaq || (listing && Array.isArray(listing.faq) && faqFor(listing, lang).length) ? 1 : 0;
    assert.equal(nodesOf(p, 'FAQPage').length, expected, `${p.route}: FAQPage where ${expected ? 'expected' : 'no FAQ is visible'}`);
  }
  for (const route of ['/faq/', '/ar/faq/']) {
    const p = page(route);
    const [faq] = nodesOf(p, 'FAQPage');
    const questions = faq.mainEntity.map((q) => q.name);
    const visible = [...p.html.matchAll(/<summary[^>]*>[\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => text(m[1]));
    assert.ok(questions.length >= 10, `${route}: only ${questions.length} questions`);
    assert.deepEqual(questions, visible, `${route}: FAQPage questions must be exactly the visible ones, in order`);
    for (const q of faq.mainEntity) {
      assert.equal(q['@type'], 'Question');
      assert.equal(q.acceptedAnswer['@type'], 'Answer');
      assert.ok(q.acceptedAnswer.text.length > 40, `${route}: thin answer for "${q.name}"`);
    }
  }
});

// ---- entity: no invented profiles ------------------------------------------------------------------
// TikTok, LinkedIn and Facebook verified live 2026-10-20 (owner-admin sessions + Graph page lookup).

test('Organization sameAs lists only verified, live profiles', () => {
  const org = nodesOf(page('/'), 'RealEstateAgent')[0];
  assert.ok(Array.isArray(org.sameAs) && org.sameAs.includes('https://www.instagram.com/bonarealestatesa/'));
  for (const u of org.sameAs) {
    assert.ok(/^https:\/\/(www\.instagram\.com\/bonarealestatesa\/|www\.tiktok\.com\/@bonarealestatesa|www\.linkedin\.com\/company\/bonarealestate\/|www\.facebook\.com\/1245646955305748|wa\.me\/966576267694)$/.test(u), `unverified profile in sameAs: ${u}`);
  }
});

// The FAL brokerage licence is the founder's personal licence, not Bona's (owner 2026-12-08): the graph must
// not credit it to the organisation on any page, and the founder Person keeps it.
test('the FAL licence is credited to the founder Person, never to the Bona organisation', () => {
  const site = JSON.parse(readFileSync(path.join(root, 'src', 'data', 'site.json'), 'utf8'));
  const about = JSON.parse(readFileSync(path.join(root, 'src', 'data', 'about.json'), 'utf8'));
  const fal = about.team?.[0]?.licence ?? site.advertiser?.fal ?? site.licences.fal;
  assert.ok(fal, 'no FAL number in about.json or site.json');
  for (const p of pages) {
    // Any organisation-typed node, not only the RealEstateAgent one (a node typed just Organization counts too).
    for (const org of new Set([...nodesOf(p, 'RealEstateAgent'), ...nodesOf(p, 'Organization')])) {
      assert.equal(org.hasCredential, undefined, `${p.route}: the organisation carries a credential`);
      // schema.org identifier may be a PropertyValue, a plain string or number, or an array of either.
      const ids = [org.identifier ?? []].flat(Infinity);
      const isFal = (i) => (i !== null && typeof i === 'object')
        ? /FAL/i.test(String(i.propertyID ?? '')) || String(i.value ?? '').includes(String(fal))
        : String(i).includes(String(fal));
      assert.ok(!ids.some(isFal), `${p.route}: the organisation carries the FAL number as an identifier`);
    }
  }
  for (const route of ['/', '/ar/']) {
    const [person] = nodesOf(page(route), 'Person');
    assert.ok(person, `${route}: no founder Person node`);
    assert.equal(person.hasCredential?.identifier, String(fal), `${route}: the founder Person lost the FAL credential`);
    assert.equal(person.hasCredential?.credentialCategory, 'license');
  }
});

// ---- project pages: unit sheet + listing FAQ (2026-10-02) -------------------------------------------
// Expectations are DERIVED from the sheet date and the listing status, exactly as the build decides them
// (units-summary.mjs::liveSummary). A hard-coded "the table must be there" would fail the daily deploy the
// day Darco is marked sold — and a failed deploy leaves the previous build live.

const unitsData = JSON.parse(readFileSync(path.join(root, 'src', 'data', 'units.json'), 'utf8'));
const NOW = new Date();
/** The live summary for a listing as the build saw it, plus whether the build may have run on the other side
    of a date boundary from this test (a sheet dated "today" becomes valid at UTC midnight; allow 6 hours). */
function liveFor(listing) {
  const rec = recordFor(unitsData, listing.id);
  const a = liveSummary(rec, listing, NOW);
  const b = liveSummary(rec, listing, new Date(NOW.getTime() - 6 * 3600_000));
  return { live: a, boundary: Boolean(a) !== Boolean(b) };
}
const faqFor = (listing, lang) => localFaq(listing.faq, lang, sheetVars(liveFor(listing).live, lang));

for (const [route, lang] of [['/properties/darco-prime-waterfront-al-shati/', 'en'], ['/ar/properties/darco-prime-waterfront-al-shati/', 'ar']]) {
  const slug = 'darco-prime-waterfront-al-shati';
  const src = listingsSource.find((l) => l.slug === slug);
  const skip = listingSkipReason(slug) ?? (src && liveFor(src).boundary ? 'the unit sheet date becomes valid within hours of now' : undefined);
  test(`${route}: seoTitle, units table while the sheet is valid, FAQ filled from it, #faq beside the ItemPage`, { skip }, () => {
    const p = requireBuiltListing(route);
    const { live } = liveFor(src);
    assert.ok(p.title.startsWith(src.seoTitle[lang]), `${route}: title "${p.title}" should start with the seoTitle`);
    if (live) {
      assert.match(p.html, /data-project-details/, 'units block missing while the sheet is live');
      // Rows of the units block only: a listing with unit models also has a "Residences & prices" table
      // (its own rows) earlier on the page.
      const block = p.html.match(/<section[^>]*data-project-details[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? '';
      const rows = [...block.matchAll(/<tr[^>]*>\s*<th scope="row"[^>]*>([\s\S]*?)<\/th>/g)].map((m) => text(m[1]));
      assert.equal(rows.length, live.rows.length + 1, 'one row per summary row, plus the total');
      const note = text(p.html.match(/<p[^>]*data-units-note[^>]*>([\s\S]*?)<\/p>/)[1]);
      assert.ok(note.includes(sheetDateText(live.updated, lang)), `sheet note "${note}" should carry the sheet date`);
    } else {
      assert.doesNotMatch(p.html, /data-project-details/, 'a sold/reserved listing or a sheet with an impossible date must not show the table');
    }
    const expected = faqFor(src, lang);
    const url = `${SITE}${route}`;
    const visible = [...p.html.matchAll(/<section[^>]*data-listing-faq[\s\S]*?<\/section>/g)].flatMap((sec) => [...sec[0].matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>/g)].map((m) => text(m[1])));
    assert.deepEqual(visible, expected.map((it) => it.q), 'visible questions = the ones the sheet can answer');
    const faqs = nodesOf(p, 'FAQPage');
    if (!expected.length) { assert.equal(faqs.length, 0); return; }
    const [faq] = faqs;
    assert.equal(faq['@id'], `${url}#faq`);
    assert.equal(faq.isPartOf['@id'], `${url}#webpage`, 'FAQPage must point at the page node that exists');
    assert.deepEqual(faq.mainEntity.map((q) => q.name), visible, 'FAQ JSON-LD must match the visible questions');
    const answers = faq.mainEntity.map((q) => q.acceptedAnswer.text).join(' ');
    assert.doesNotMatch(answers, /[{}]/, 'every FAQ placeholder must be filled');
    if (live) assert.ok(answers.includes(new Intl.NumberFormat('en-US').format(live.cashFrom)), 'the price answer quotes the live sheet');
    assert.equal(nodesOf(p, 'RealEstateListing').length, 1, 'listing node must survive');
    assert.equal(nodesOf(p, 'ItemPage')[0]?.['@id'], `${url}#webpage`, 'the automatic ItemPage node must survive');
  });
}

// ---- the units table's machine-readable copy (2026-11-27) -------------------------------------------------------
// The units table's container carries data-units-summary: the summary the table prints, as JSON. bona-api's
// search_units quotes exactly that from the LIVE page (services/api/lib/published-units.mjs; DESIGN §4.5), so it must
// be on every page with the table, on no other, say what the cells say and carry nothing the page does not print.
// Every comparison is a boolean (figures stay out of the log).

const UNITS_ATTR_RE = /\sdata-units-summary="([^"]*)"/g;

// Every figure the units block prints is parsed out of its WHOLE cell and compared exactly with the attribute's value.
// A substring check would let a cell "SAR 1,700,000" pass for an attribute saying 700,000, and search_units would
// quote 700,000. The parsing is written here, not borrowed from the page's formatters, so it checks them too.
const NUM = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const toNum = (s) => Number(s.replace(/,/g, ''));
/** A cell that is one number and nothing else, else null. */
const cellNumber = (cell) => (new RegExp(`^${NUM}$`).test(cell) ? toNum(cell) : null);
/** An area cell, "80.5" or "80.5–95" and nothing else, as [min, max], else null. */
function cellArea(cell) {
  const m = cell.match(new RegExp(`^(${NUM})(?:–(${NUM}))?$`));
  return m ? [toNum(m[1]), toNum(m[2] ?? m[1])] : null;
}
/** A cash cell, "SAR 700,000" / "700,000 ر.س" and nothing else, as a number, else null. The summary search_units
    quotes carries no currency (the unit sheet is in SAR), so the page must print SAR. */
function cellCash(cell, lang) {
  const m = cell.match(lang === 'ar' ? new RegExp(`^(${NUM}) ر\\.س$`) : new RegExp(`^SAR (${NUM})$`));
  return m ? toNum(m[1]) : null;
}
/** Month names as sheetDateText prints them, January first. */
const MONTHS = Object.fromEntries(['en', 'ar'].map((lang) => [lang,
  Array.from({ length: 12 }, (_, i) => sheetDateText(`2000-${String(i + 1).padStart(2, '0')}`, lang).replace(/ 2000$/, ''))]));
const dateCore = (lang) => `(?:(\\d{1,2}) )?(${MONTHS[lang].join('|')}) (\\d{4})`;
const isoOf = (m, lang) => {
  const mm = String(MONTHS[lang].indexOf(m[2]) + 1).padStart(2, '0');
  return m[1] ? `${m[3]}-${mm}-${m[1].padStart(2, '0')}` : `${m[3]}-${mm}`;
};
/** Every date written in a text ("2 September 2026", "June 2028"), as the ISO date it names ("2026-09-02", "2028-06"). */
const datesIn = (s, lang) => [...s.matchAll(new RegExp(`(?<![\\d.,])${dateCore(lang)}(?!\\d)`, 'g'))].map((m) => isoOf(m, lang));
/** A cell that is one date and nothing else, as its ISO date, else null. */
const cellDate = (cell, lang) => { const m = cell.match(new RegExp(`^${dateCore(lang)}$`)); return m ? isoOf(m, lang) : null; };
const HANDOVER_LABEL = { en: 'Expected handover', ar: 'التسليم المتوقع' }; // ui.factHandover in src/lib/i18n.ts

/** What a units block (the data-project-details section's inner HTML) prints differently from its
    data-units-summary: a list of labels such as 'row 0 "from" price', never a figure. */
function unitsBlockMismatches(block, data, lang) {
  const out = [];
  const body = block.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? '';
  const rows = [...body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((c) => text(c[1])));
  if (rows.length !== data.rows.length + 1) return ['row count'];
  const expect = [...data.rows.map((r) => [r.label[lang], r]), [null, data]];
  expect.forEach(([label, r], i) => {
    const name = label === null ? 'total row' : `row ${i}`;
    if (rows[i].length !== 4) { out.push(`${name} cells`); return; }
    const [cLabel, cArea, cCash, cCount] = rows[i];
    if (label !== null && cLabel !== label) out.push(`${name} label`);
    const area = cellArea(cArea);
    if (!area || area[0] !== r.areaMin || area[1] !== r.areaMax) out.push(`${name} area`);
    if (cellCash(cCash, lang) !== r.cashFrom) out.push(`${name} "from" price`);
    if (cellNumber(cCount) !== r.count) out.push(`${name} count`);
  });
  // The note under the table names exactly one date, the sheet's; the handover fact is exactly that date.
  const note = block.match(/<p[^>]*data-units-note[^>]*>([\s\S]*?)<\/p>/)?.[1];
  if (!isDeepStrictEqual(note == null ? [] : datesIn(text(note), lang), data.updated ? [data.updated] : [])) out.push('sheet date');
  const handover = [...block.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/g)]
    .filter((m) => text(m[1]) === HANDOVER_LABEL[lang]).map((m) => cellDate(text(m[2]), lang));
  if (!isDeepStrictEqual(handover, data.delivery ? [data.delivery] : [])) out.push('handover');
  return out;
}

// The checker itself, on a units block in ProjectDetails.astro's markup with example figures: the exact block passes
// and every wrong figure is caught, including a cell that merely contains the attribute's figure (1,700,000 vs 700,000).
const EXAMPLE_UNITS = {
  listingId: 'BONA-W000', count: 4, areaMin: 80.5, areaMax: 140, cashFrom: 700000, delivery: '2028-06', updated: '2026-09-02',
  rows: [
    { label: { en: '1 bedroom', ar: 'غرفة نوم واحدة' }, count: 3, areaMin: 80.5, areaMax: 95, cashFrom: 700000 },
    { label: { en: '2 bedrooms', ar: 'غرفتا نوم' }, count: 1, areaMin: 140, areaMax: 140, cashFrom: 1250000 },
  ],
};
const EXAMPLE_CELLS = {
  en: {
    rows: [['1 bedroom', '80.5–95', 'SAR 700,000', '3'], ['2 bedrooms', '140', 'SAR 1,250,000', '1'], ['All units', '80.5–140', 'SAR 700,000', '4']],
    note: 'Cash prices and availability from the developer’s unit sheet dated 2 September 2026. The developer also offers instalment plans.',
    handover: 'June 2028',
  },
  ar: {
    rows: [['غرفة نوم واحدة', '80.5–95', '700,000 ر.س', '3'], ['غرفتا نوم', '140', '1,250,000 ر.س', '1'], ['جميع الوحدات', '80.5–140', '700,000 ر.س', '4']],
    note: 'أسعار الكاش والتوافر من كشف وحدات المطور بتاريخ 2 سبتمبر 2026. يقدم المطور أيضاً خطط تقسيط.',
    handover: 'يونيو 2028',
  },
};
function unitsBlockHtml(lang, { rows, note, handover }) {
  const tr = rows.map(([l, a, ...more]) => `<tr class="border-b"><th scope="row" class="py-3">${l}</th><td class="py-3"><span dir="ltr">${a}</span></td>${more.map((c) => `<td class="py-3">${c}</td>`).join('')}</tr>`).join('');
  return `<h2 class="label">Units</h2><div class="mt-5" data-units-summary="{}"><table><thead><tr><th scope="col">Type</th></tr></thead><tbody>${tr}</tbody></table></div>`
    + (note == null ? '' : `<p class="mt-4" data-units-note>${note}</p>`) + '<dl><div><dt>Developer</dt><dd>Example Developer</dd></div>'
    + (handover == null ? '' : `<div><dt class="text-xs">${HANDOVER_LABEL[lang]}</dt><dd class="mt-1">${handover}</dd></div>`) + '</dl>';
}
const withCell = (cells, i, j, v) => ({ ...cells, rows: cells.rows.map((r, ri) => (ri === i ? r.map((c, ci) => (ci === j ? v : c)) : r)) });

test('the units-block check compares every printed figure exactly: a cell saying SAR 1,700,000 is not 700,000', () => {
  for (const lang of ['en', 'ar']) {
    assert.deepEqual(unitsBlockMismatches(unitsBlockHtml(lang, EXAMPLE_CELLS[lang]), EXAMPLE_UNITS, lang), [], `${lang}: the exact block`);
  }
  const { en, ar } = EXAMPLE_CELLS;
  const cases = [
    ['en', withCell(en, 0, 2, 'SAR 1,700,000'), ['row 0 "from" price']],
    ['en', withCell(en, 2, 2, 'SAR 1,700,000'), ['total row "from" price']],
    ['ar', withCell(ar, 0, 2, '1,700,000 ر.س'), ['row 0 "from" price']],
    ['en', withCell(en, 0, 2, 'SAR 700,000.5'), ['row 0 "from" price']],
    ['en', withCell(en, 0, 2, 'SAR 700,000 / month'), ['row 0 "from" price']],
    ['en', withCell(en, 0, 2, 'AED 700,000'), ['row 0 "from" price']],
    ['en', withCell(en, 0, 0, '1 bedrooms'), ['row 0 label']],
    ['en', withCell(en, 0, 1, '180.5–95'), ['row 0 area']],
    ['en', withCell(en, 0, 1, '80.5–95.5'), ['row 0 area']],
    ['en', withCell(en, 1, 1, '1,140'), ['row 1 area']],
    ['en', withCell(en, 0, 3, '13'), ['row 0 count']],
    ['en', withCell(en, 2, 3, '14'), ['total row count']],
    ['en', { ...en, rows: en.rows.slice(1) }, ['row count']],
    ['en', { ...en, note: en.note.replace('2 September', '12 September') }, ['sheet date']],
    ['ar', { ...ar, note: ar.note.replace('2 سبتمبر', '12 سبتمبر') }, ['sheet date']],
    ['en', { ...en, note: en.note.replace('2026', '20261') }, ['sheet date']],
    ['en', { ...en, handover: '30 June 2028' }, ['handover']],
    ['ar', { ...ar, handover: '30 يونيو 2028' }, ['handover']],
    ['en', { ...en, note: null }, ['sheet date']],
    ['en', { ...en, handover: null }, ['handover']],
    ['en', en, ['handover'], { ...EXAMPLE_UNITS, delivery: null }],
    ['en', { ...en, handover: null }, [], { ...EXAMPLE_UNITS, delivery: null }],
    ['en', { ...en, rows: [...en.rows.slice(0, 2), [...en.rows[2], '4']] }, ['total row cells']],
  ];
  for (const [lang, cells, want, data = EXAMPLE_UNITS] of cases) {
    assert.deepEqual(unitsBlockMismatches(unitsBlockHtml(lang, cells), data, lang), want, `${lang}: ${want.join(', ') || 'no mismatch'}`);
  }
});

test('data-units-summary is on every units table and nowhere else, says what the table\'s cells say, and the API reads it back', () => {
  let withTable = 0;
  for (const p of pages) {
    const sections = [...p.html.matchAll(/<section[^>]*data-project-details[^>]*>([\s\S]*?)<\/section>/g)];
    const all = [...p.html.matchAll(UNITS_ATTR_RE)];
    const inTables = sections.flatMap((sec) => [...sec[1].matchAll(UNITS_ATTR_RE)]);
    assert.equal(all.length, sections.length, `${p.route}: one data-units-summary per units table, and none without one`);
    assert.equal(inTables.length, all.length, `${p.route}: the attribute sits inside the units block`);
    if (!sections.length) continue;
    withTable += 1;
    const slug = p.route.replace(/^\/(?:ar\/)?properties\//, '').replace(/\/$/, '');
    const listing = listingsSource.find((l) => l.slug === slug);
    assert.ok(listing, `${p.route}: a units table on a page that is not a listing`);
    const json = decode(inTables[0][1]);
    const data = JSON.parse(json);
    assert.deepEqual(Object.keys(data).sort(), ['areaMax', 'areaMin', 'cashFrom', 'count', 'delivery', 'listingId', 'rows', 'updated'], `${p.route}: attribute keys`);
    for (const r of data.rows) {
      assert.deepEqual(Object.keys(r).sort(), ['areaMax', 'areaMin', 'cashFrom', 'count', 'label'], `${p.route}: row keys`);
      assert.deepEqual(Object.keys(r.label).sort(), ['ar', 'en'], `${p.route}: label keys`);
    }
    assert.ok(data.listingId === listing.id, `${p.route}: the attribute names this page's listing`);
    assert.ok(!/"(key|ref|units|plan|plans|cash|half|year|twoYear|price[^"]*)"\s*:/.test(json), `${p.route}: a unit, plan or instalment key in the attribute`);
    assert.ok(!/\bB\d{2}-\d+\b/.test(json), `${p.route}: a unit reference in the attribute`);
    // The table's body rows cell by cell (one per summary row, then the total), the sheet date and the handover.
    const lang = p.lang === 'ar' ? 'ar' : 'en';
    assert.deepEqual(unitsBlockMismatches(sections[0][1], data, lang), [], `${p.route}: the units block prints what data-units-summary says`);
    // bona-api's reader takes exactly this from the built page. It refuses a row label that is not a whole bedroom
    // count (a malformed sheet: "null bedrooms"); that only makes search_units say "not published", so it does not
    // fail the deploy, but any other refusal or difference is a format drift between the page and the API.
    const read = parsePublishedUnits(p.html, listing.id);
    const oddLabel = !data.rows.every((r) => isBedLabel(r.label));
    assert.ok(read === null ? oddLabel : isDeepStrictEqual(read, data), `${p.route}: search_units reads the attribute back exactly`);
  }
  // Not a vacuous pass: while the Darco sheet is live, both of its pages carry the table.
  const darco = listingsSource.find((l) => l.id === 'BONA-W014');
  if (darco && liveFor(darco).live && !liveFor(darco).boundary) assert.ok(withTable >= 2, 'the Darco pages carry the units table');
});

test('a listing without a unit sheet or faq has neither block', () => {
  const plain = listingsSource.find((l) => !l.faq && l.id !== 'BONA-W014');
  const p = requireBuiltListing(`/properties/${plain.slug}/`);
  assert.doesNotMatch(p.html, /data-project-details|data-listing-faq/);
  assert.equal(nodesOf(p, 'FAQPage').length, 0);
});

// F2 part 2 (geo audit 2026-12-08 #4): the WebPage node carries the dates the data really has, and nothing else.
// A listing page: datePublished = listedAt (as datePosted); dateModified only when a live developer sheet is on the
// page: the later of listedAt and the sheet date. A journal post: datePublished = its date. Other pages: no dates.
// After liveFor (above): a sheet whose date turns valid within hours of now is skipped, as in the units-table tests.
test('F2 part 2: WebPage datePublished / dateModified come only from real data', () => {
  const webPageOf = (p) => (p.graph ?? []).find((n) => n['@id'] === `${p.canonical}#webpage`);
  let sheets = 0;
  for (const l of listingsSource) {
    if (listingSkipReason(l.slug)) continue;
    const { live, boundary } = liveFor(l);
    if (boundary) continue;
    for (const route of [`/properties/${l.slug}/`, `/ar/properties/${l.slug}/`]) {
      const p = requireBuiltListing(route);
      if (p.noindex) continue;
      const wp = webPageOf(p);
      assert.ok(wp, `${route}: no WebPage node`);
      assert.equal(wp.datePublished, l.listedAt, `${route}: datePublished must be listedAt`);
      if (live?.updated) {
        sheets += 1;
        const want = live.updated > l.listedAt ? live.updated : l.listedAt;
        assert.equal(wp.dateModified, want, `${route}: dateModified = the later of listedAt and the sheet date`);
      } else {
        assert.equal(wp.dateModified, undefined, `${route}: no sheet, no dateModified`);
      }
    }
  }
  // Not a vacuous pass, and no gate on a takedown (review r1 C1): only while some listing's sheet is live.
  const anyLive = listingsSource.some((l) => !listingSkipReason(l.slug) && liveFor(l).live && !liveFor(l).boundary);
  if (anyLive) assert.ok(sheets >= 2, 'a listing with a live sheet (EN + AR) carries dateModified');
  const journal = JSON.parse(readFileSync(path.join(root, 'src', 'data', 'journal.json'), 'utf8'));
  for (const post of journal.posts) {
    for (const route of [`/journal/${post.slug}/`, `/ar/journal/${post.slug}/`]) {
      const wp = webPageOf(page(route));
      assert.equal(wp.datePublished, post.date, `${route}: datePublished = the post date`);
      assert.equal(wp.dateModified, undefined, `${route}: no edit date in the data`);
    }
  }
  for (const route of ['/', '/ar/', '/about/', '/contact/']) {
    const wp = webPageOf(page(route));
    assert.equal(wp.datePublished, undefined, `${route}: no date`);
    assert.equal(wp.dateModified, undefined, `${route}: no date`);
  }
});

// Sitemap <lastmod> (index audit 2026-12-20; src/lib/sitemap-lastmod.mjs): a listing page carries the date its WebPage
// node carries (dateModified, else datePublished), the privacy notice its updated date, and no other URL any date.
// A date after today (UTC) is never published. Checked on the built sitemap against the built pages, so the sitemap
// and the JSON-LD cannot drift apart.
test('sitemap <lastmod>: listing pages = their WebPage date, privacy = its updated date, nothing else dated', () => {
  const xml = readFileSync(path.join(dist, 'sitemap-0.xml'), 'utf8');
  const today = new Date().toISOString().slice(0, 10);
  const privacy = JSON.parse(readFileSync(path.join(root, 'src', 'data', 'privacy.json'), 'utf8'));
  const webPageOf = (p) => (p.graph ?? []).find((n) => n['@id'] === `${p.canonical}#webpage`);
  const listingRoutes = new Set(listingsSource.flatMap((l) => [`/properties/${l.slug}/`, `/ar/properties/${l.slug}/`]));
  let dated = 0;
  const entries = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => m[1]);
  assert.ok(entries.length > 20, `expected a full sitemap, found ${entries.length} URLs`);
  for (const e of entries) {
    const loc = e.match(/<loc>([^<]+)<\/loc>/)[1];
    const lastmod = e.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1];
    const route = new URL(loc).pathname;
    let want;
    if (listingRoutes.has(route)) {
      const wp = webPageOf(page(route));
      want = [wp?.dateModified, wp?.datePublished].find((d) => d && d <= today);
    } else if (route === '/privacy/' || route === '/ar/privacy/') {
      want = privacy.updated <= today ? privacy.updated : undefined;
    }
    // @astrojs/sitemap writes the date as midnight UTC (2026-12-19T00:00:00.000Z): compare the day.
    if (lastmod) assert.match(lastmod, /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/, `${route}: lastmod is a whole day`);
    assert.equal(lastmod?.slice(0, 10), want, `${route}: sitemap lastmod`);
    if (lastmod) dated += 1;
  }
  assert.ok(dated >= 10, `not a vacuous pass: only ${dated} dated URLs`);
});
