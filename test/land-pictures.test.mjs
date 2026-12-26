/**
 * The land plots on the BUILT site (dist/): two map drawings each, the credit of OpenStreetMap beside them wherever they
 * are shown small, and no other land picture in the site.
 *
 *   npm run build && node --test test/land-pictures.test.mjs      (or: npm run test:dist)
 *
 * The deploy's TK sync can take a plot off before the build, or all of them, and a plot from a brochure of the WhatsApp
 * intake comes with its own photos: nothing here counts on a plot being there, or on every plot being drawn.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const SITE = 'https://bona-real-estate.com';
assert.ok(existsSync(path.join(dist, 'index.html')), `dist/ is missing — run \`npm run build\` first (looked in ${dist})`);
const listings = JSON.parse(readFileSync(path.join(root, 'src/data/listings.json'), 'utf8'));
const land = listings.filter((l) => l.images.some((i) => i.src.startsWith('/land/map/')));
const LINK = /<a\b[^>]*href="https:\/\/www\.openstreetmap\.org\/copyright"[^>]*>© OpenStreetMap contributors<\/a>/;
function* files(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) yield* files(path.join(dir, e.name));
    else yield path.join(dir, e.name);
  }
}
const page = (l, locale) => readFileSync(path.join(dist, ...(locale === 'ar' ? ['ar'] : []), 'properties', l.slug, 'index.html'), 'utf8');
/** The gallery of a listing page without its cards of similar listings. */
const gallery = (html) => { const a = html.indexOf('data-gallery'); return html.slice(a, html.indexOf('</dialog>', a)); };

test('the page of a drawn plot: the close drawing is its link preview, and a linked credit stands under the gallery', () => {
  for (const l of land) for (const locale of ['en', 'ar']) {
    const html = page(l, locale);
    for (const m of ['property="og:image"', 'name="twitter:image"']) assert.ok(html.includes(`<meta ${m} content="${SITE}/land/map/${l.sourceRef}.jpg"`), `${locale} ${l.slug} ${m}`);
    assert.match(gallery(html).match(/<p\b[^>]*data-map-credit[\s\S]*?<\/p>/)?.[0] ?? '', LINK, `${locale} ${l.slug}`);
    assert.ok(gallery(html).includes(locale === 'ar' ? '>خريطتان</p>' : '>2 maps</p>'), `${locale} ${l.slug}: the counter says maps, not photos`);
  }
});

test('a page with photos has no such credit at its gallery', () => {
  for (const l of listings.filter((x) => !land.includes(x))) assert.ok(!gallery(page(l, 'en')).includes('data-map-credit'), l.slug);
});

test('every card with a drawing carries the credit as text, on every page; no other card does', () => {
  const slugs = new Set(land.map((l) => l.slug));
  let drawn = 0;
  for (const f of files(dist)) {
    if (path.basename(f) !== 'index.html') continue;
    for (const [card] of readFileSync(f, 'utf8').matchAll(/<article\b[^>]*data-listing[\s\S]*?<\/article>/g)) {
      const slug = card.match(/\/properties\/([a-z0-9-]+)\/"/)?.[1];
      assert.equal(/data-map-credit[^>]*>\s*(<bdi[^>]*>)?© OpenStreetMap contributors/.test(card), slugs.has(slug), `${path.relative(dist, f)}: ${slug}`);
      if (slugs.has(slug)) drawn += 1;
    }
  }
  if (land.some((l) => l.status !== 'sold')) assert.ok(drawn > 0, 'cards with a drawing');
});

test('the built site has no land picture beside land/map/ and names none', () => {
  if (existsSync(path.join(dist, 'land'))) assert.deepEqual(readdirSync(path.join(dist, 'land')), ['map']);
  for (const f of files(dist)) if (/\.(html|json|txt|xml|js|css)$/.test(f)) assert.doesNotMatch(readFileSync(f, 'utf8'), /\/land\/LND-/, path.relative(dist, f));
});

test('a drawing has a thin edge line: its ground is the colour of the page', () => {
  const css = [...files(path.join(dist, '_astro'))].filter((f) => f.endsWith('.css')).map((f) => readFileSync(f, 'utf8')).join('\n');
  assert.match(css, /\.img-zoom:has\(img\[src\*=["']?\/land\/map\/["']?\]\):{1,2}after\s*\{[^}]*border:/);
  for (const l of land) assert.match(gallery(page(l, 'en')), /class="strip-slide img-zoom"[\s\S]*?<img src="[^"]*\/land\/map\//, l.slug);
});
