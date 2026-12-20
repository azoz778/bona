// Sitemap <lastmod> from the site's own data (src/lib/sitemap-lastmod.mjs): listing pages and the privacy notice get
// the date their data holds; every other page gets none; a bad or future date is never published.
import test from 'node:test';
import assert from 'node:assert/strict';
import { listingPageDates, sitemapLastmod, withLastmod } from '../../src/lib/sitemap-lastmod.mjs';

const NOW = new Date('2026-12-20T12:00:00Z');
// One priced unit: unitSummary() needs a cash price and an area, else there is no sheet on the page.
const sheetRecord = (listingId, updated) => ({ listingId, updated, currency: 'SAR', delivery: '2028-06',
  units: [{ beds: 1, class: 'Standard', areaSqm: 75, price: { cash: 950000 } }] });

test('listingPageDates: published = listedAt; modified only with a sheet, the later of the two', () => {
  const l = { listedAt: '2026-09-10' };
  assert.deepEqual(listingPageDates(l, null), { published: '2026-09-10', modified: undefined });
  assert.deepEqual(listingPageDates(l, { updated: '2026-11-02' }), { published: '2026-09-10', modified: '2026-11-02' });
  assert.deepEqual(listingPageDates(l, { updated: '2026-08-01' }), { published: '2026-09-10', modified: '2026-09-10' });
  assert.deepEqual(listingPageDates({}, { updated: '2026-08-01' }), { published: undefined, modified: undefined });
});

test('sitemapLastmod: every listing page, EN and AR, gets its listedAt', () => {
  const m = sitemapLastmod({ listings: [{ id: 'A', slug: 'villa-a', status: 'available', listedAt: '2026-12-01' }], unitsData: [], privacy: {} }, NOW);
  assert.equal(m.get('/properties/villa-a/'), '2026-12-01');
  assert.equal(m.get('/ar/properties/villa-a/'), '2026-12-01');
  assert.equal(m.size, 2);
});

test('sitemapLastmod: a live developer sheet newer than listedAt moves the date, as the page dateModified does', () => {
  const listings = [{ id: 'W', slug: 'tower-w', status: 'available', listedAt: '2026-09-01' }];
  const m = sitemapLastmod({ listings, unitsData: sheetRecord('W', '2026-12-05'), privacy: {} }, NOW);
  assert.equal(m.get('/properties/tower-w/'), '2026-12-05');
  // A listing that is not available shows no sheet (liveSummary), so its date stays listedAt.
  const sold = sitemapLastmod({ listings: [{ ...listings[0], status: 'sold' }], unitsData: sheetRecord('W', '2026-12-05'), privacy: {} }, NOW);
  assert.equal(sold.get('/properties/tower-w/'), '2026-09-01');
});

test('sitemapLastmod: impossible or future dates are left out, never published', () => {
  const listings = [
    { id: '1', slug: 'bad-day', status: 'available', listedAt: '2026-02-30' },
    { id: '2', slug: 'future', status: 'available', listedAt: '2026-12-21' },
    { id: '3', slug: 'no-date', status: 'available' },
    { id: '4', listedAt: '2026-12-01' }, // no slug: no page
  ];
  const m = sitemapLastmod({ listings, unitsData: [], privacy: { updated: '2027-01-01' } }, NOW);
  assert.equal(m.size, 0);
  // A future sheet date falls back to listedAt (liveSummary already hides a future sheet).
  const f = sitemapLastmod({ listings: [{ id: 'W', slug: 'w', status: 'available', listedAt: '2026-10-01' }],
    unitsData: sheetRecord('W', '2026-12-25'), privacy: {} }, NOW);
  assert.equal(f.get('/properties/w/'), '2026-10-01');
});

test('sitemapLastmod: the privacy notice gets privacy.updated (EN + AR)', () => {
  const m = sitemapLastmod({ listings: [], unitsData: [], privacy: { updated: '2026-12-19' } }, NOW);
  assert.equal(m.get('/privacy/'), '2026-12-19');
  assert.equal(m.get('/ar/privacy/'), '2026-12-19');
});

test('withLastmod: sets lastmod only for a known path, leaves every other item untouched', () => {
  const m = new Map([['/properties/villa-a/', '2026-12-01']]);
  const item = { url: 'https://bona-real-estate.com/properties/villa-a/', links: [] };
  assert.deepEqual(withLastmod(item, m), { ...item, lastmod: '2026-12-01' });
  const home = { url: 'https://bona-real-estate.com/', links: [] };
  assert.equal(withLastmod(home, m), home);
});
