// The built site: the old address of a listing that is off opens a list, not a 404 (src/data/moved-listings.json).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8');
const listings = JSON.parse(read('src/data/listings.json'));
const moved = Object.entries(JSON.parse(read('src/data/moved-listings.json'))).filter(([slug]) => !listings.some((l) => l.slug === slug));

test('each old address is a page that sends the visitor on, in both languages, to a page that exists', () => {
  assert.ok(moved.length > 0);
  for (const [slug, to] of moved) {
    for (const lang of ['', 'ar/']) {
      const html = read(`dist/${lang}properties/${slug}/index.html`);
      const dest = `/${lang}${to.slice(1)}`;
      assert.match(html, new RegExp(`<meta http-equiv="refresh" content="0;\\s?url=${dest}"`), `${lang}${slug}`);
      assert.ok(html.includes(`rel="canonical" href="https://bona-real-estate.com${dest}"`), `canonical of ${lang}${slug}`);
      assert.doesNotMatch(html, /SAR|ريال|\d{3},\d{3}/, `${lang}${slug} shows no price`);
      assert.ok(fs.existsSync(new URL(`dist${dest}index.html`, root)), dest);
    }
  }
});

test('no page, feed or sitemap of the built site links an old address', () => {
  const files = fs.readdirSync(new URL('dist/', root), { recursive: true }).map(String).filter((f) => /\.(html|xml|json|txt)$/.test(f));
  assert.ok(files.length > 100);
  for (const f of files) {
    const text = read(`dist/${f}`);
    for (const [slug] of moved) if (!f.includes(slug)) assert.ok(!text.includes(slug), `${f} names ${slug}`);
  }
});
