/** The picker's catalogue (design-bona.md §2.3): pure over the inventory. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import {
  pageUrl, factsheetUrl, pdfFor, toPickerItem, listPickerItems, getPickerItem, normaliseQuery, searchItems, clientLang, linkText,
} from '../lib/property-catalog.mjs';

const SITE = 'https://bona.azoz.uk';
const L = (over = {}) => ({
  id: 'BONA-W050', slug: 'garden-villa', status: 'available', title: { en: 'Garden Villa', ar: 'فيلا الحديقة' }, price: { amount: 2_500_000, currency: 'SAR' },
  location: { district: { en: 'Al Olaya', ar: 'العليا' }, city: { en: 'Riyadh' } }, images: [{ src: '/a.jpg' }], ...over,
});
const stub = (list) => ({ siteUrl: SITE, all: () => list, exact: (id) => list.find((l) => l.id === id) ?? null });

test('urls: page and fact-sheet paths are absolute, per language, and refuse an odd slug', () => {
  assert.match(pageUrl(L(), 'en', SITE), /^https:\/\/bona\.azoz\.uk\/.*garden-villa/);
  assert.notEqual(pageUrl(L(), 'en', SITE), pageUrl(L(), 'ar', SITE));
  assert.equal(pageUrl({ id: 'x' }, 'en', SITE), null);
  assert.equal(factsheetUrl(L(), 'ar', SITE), `${SITE}/listings/garden-villa/factsheet-ar.pdf`);
  assert.equal(factsheetUrl(L({ slug: '../x' }), 'en', SITE), null);
});

test('pdfFor: a brochure on Bona\'s own https site wins; a held one never; a fact sheet only when the file is there', () => {
  assert.deepEqual(pdfFor(L({ brochureUrl: `${SITE}/b.pdf` }), 'en', { siteUrl: SITE }), { source: 'brochure', url: `${SITE}/b.pdf`, fileName: 'BONA-W050-brochure.pdf' });
  assert.equal(pdfFor(L({ brochureUrl: 'https://evil.test/b.pdf' }), 'en', { siteUrl: SITE }).source, null);
  assert.equal(pdfFor(L({ brochureUrl: `${SITE}/b.pdf` }), 'en', { siteUrl: SITE, blocked: ['BONA-W050'] }).source, null);
  assert.equal(pdfFor(L(), 'en', { siteUrl: SITE }).source, null, 'a fact sheet nobody has built is not offered');
  const fs = pdfFor(L(), 'ar', { siteUrl: SITE, factsheetExists: (u) => u.endsWith('factsheet-ar.pdf') });
  assert.deepEqual([fs.source, fs.fileName], ['factsheet', 'BONA-W050-fact-sheet-ar.pdf']);
  assert.equal(pdfFor(null, 'en').source, null);
});

test('the list: sold and odd ids are left out, a held brochure is marked held, the page never gets an internal field', () => {
  const inv = stub([L(), L({ id: 'BONA-W051', status: 'sold' }), L({ id: 'BONA-W052', status: 'reserved' }), L({ id: 'bad id' }), L({ id: 'BONA-W011', slug: 'held-one' })]);
  const items = listPickerItems({ inventory: inv });
  assert.deepEqual(items.map((i) => i.id), ['BONA-W050', 'BONA-W052', 'BONA-W011']);
  assert.equal(items.find((i) => i.id === 'BONA-W011').held, true);
  assert.equal(items[0].held, false);
  assert.ok(items[0].search.includes('garden'));
  assert.ok(!('brochureUrl' in items[0]) && !('description' in items[0]));
});

test('getPickerItem: an exact id only, upper-cased; sold, unknown or loose text is null', () => {
  const inv = stub([L(), L({ id: 'BONA-W051', status: 'sold' })]);
  assert.equal(getPickerItem(inv, ' bona-w050 ').item.id, 'BONA-W050');
  assert.equal(getPickerItem(inv, 'BONA-W051'), null);
  assert.equal(getPickerItem(inv, 'garden'), null);
  assert.equal(getPickerItem(inv, 'BONA-W999'), null);
  assert.equal(getPickerItem(inv, null), null);
});

test('search: Arabic letters and digits fold, every word must match, an empty query is everything', () => {
  assert.equal(normaliseQuery('  فيلا  الحَدِيقَة١٢ '), 'فيلا الحديقه12');
  const items = listPickerItems({ inventory: stub([L(), L({ id: 'BONA-W052', slug: 'tower-flat', title: { en: 'Tower Flat', ar: 'شقة البرج' } })]) });
  assert.deepEqual(searchItems(items, 'garden villa').map((i) => i.id), ['BONA-W050']);
  assert.deepEqual(searchItems(items, 'فيلا الحديقة').map((i) => i.id), ['BONA-W050']);
  assert.deepEqual(searchItems(items, 'garden tower'), []);
  assert.equal(searchItems(items, '').length, 2);
});

test('clientLang and linkText: stored language first, then the script of the last message, else Arabic; the text is title, price, page', () => {
  assert.equal(clientLang({ language: 'EN' }), 'en');
  assert.equal(clientLang({}, 'Is this still available?'), 'en');
  assert.equal(clientLang({}, 'هل متاح'), 'ar');
  assert.equal(clientLang({}, '12345'), 'ar');
  const item = toPickerItem(L(), { siteUrl: SITE });
  const en = linkText(item, 'en').split('\n');
  assert.equal(en[0], 'Garden Villa');
  assert.equal(en.at(-1), item.url.en);
  assert.ok(linkText(item, 'ar').startsWith('فيلا الحديقة'));
});

test('the real inventory builds a list with no throw and no sold item', () => {
  const inv = createInventory({ file: WORKTREE_LISTINGS, siteUrl: SITE });
  const items = listPickerItems({ inventory: inv });
  assert.ok(items.length > 10);
  assert.ok(items.every((i) => /^BONA-W?\d{3,5}$/.test(i.id) && i.url.en?.startsWith(SITE)));
});
