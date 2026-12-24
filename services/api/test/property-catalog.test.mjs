/** The picker's catalogue (design-bona.md §2.3): pure over the inventory. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import {
  pageUrl, factsheetUrl, pdfFor, toPickerItem, listPickerItems, getPickerItem, normaliseQuery, searchItems, clientLang, linkText,
  pdfForChecked, createFactsheetCheck, FACTSHEET_CACHE_MS, FACTSHEET_FAIL_CACHE_MS, FACTSHEET_HEAD_MS, FACTSHEET_MAX_IN_FLIGHT, factsheetUrls,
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

test('search also finds a listing by its project and developer, in either language', () => {
  const withProject = L({ project: { name: { en: 'Malfa Jeddah', ar: 'ملفى جدة' }, developer: { en: 'Faisal Bin Saedan Real Estate', ar: 'فيصل بن سعيدان للتطوير' } } });
  const items = listPickerItems({ inventory: stub([withProject, L({ id: 'BONA-W052', slug: 'other', title: { en: 'Other', ar: 'اخر' } })]) });
  for (const q of ['saedan', 'malfa', 'فيصل بن سعيدان', 'ملفي']) assert.deepEqual(searchItems(items, q).map((i) => i.id), ['BONA-W050'], q);
  assert.ok(!('project' in items[0]), 'the row itself carries no project data');
});

// PR-5: the fact sheet the site build makes for a listing without a brochure (scripts/factsheets/build.mjs). A HEAD on its address
// decides; the answer is cached like the brochure size (tools.mjs brochureSize): 12 h for a yes, 10 min for a no.
const FS_EN = `${SITE}/listings/garden-villa/factsheet-en.pdf`;
const FS_AR = `${SITE}/listings/garden-villa/factsheet-ar.pdf`;
/** A HEAD stand-in: answers by URL, counts the calls, and checks every call is a HEAD with no redirect. */
function heads(answers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(url);
    assert.equal(init.method, 'HEAD');
    assert.equal(init.redirect, 'error', 'no redirect: the HEAD stays on the site');
    const a = typeof answers === 'function' ? answers(url) : answers[url];
    if (a instanceof Error) throw a;
    if (!a) return new Response(null, { status: 404, headers: { 'content-type': 'text/html' } });
    return new Response(null, { status: a.status ?? 200, headers: { 'content-type': a.type ?? 'application/pdf' } });
  };
  return { calls, fetchImpl };
}
const clock = (start = 1_000_000) => { let t = start; const now = () => t; now.add = (ms) => { t += ms; }; return now; };

test('fact sheet: the brochure wins; the sheet only on the site\'s own https origin and only when the file is there', () => {
  const yes = () => true;
  assert.equal(pdfFor(L({ brochureUrl: `${SITE}/b.pdf` }), 'en', { siteUrl: SITE, factsheetExists: yes }).source, 'brochure');
  assert.deepEqual(pdfFor(L(), 'en', { siteUrl: SITE, factsheetExists: yes }), { source: 'factsheet', url: FS_EN, fileName: 'BONA-W050-fact-sheet-en.pdf' });
  assert.equal(pdfFor(L(), 'en', { siteUrl: 'http://bona.azoz.uk', factsheetExists: yes }).source, null, 'not https: no sheet');
  assert.equal(pdfFor(L(), 'en', { siteUrl: null, factsheetExists: yes }).source, null, 'no site: no sheet');
  assert.equal(pdfFor(L({ id: 'BONA-W011' }), 'en', { siteUrl: SITE, factsheetExists: yes }).source, null, 'held back: nothing');
});

test('createFactsheetCheck: 200 application/pdf = there, kept 12 h; a 404 or a wrong type = no PDF, kept 10 min only', async () => {
  const now = clock();
  const h = heads({ [FS_EN]: { type: 'application/pdf; charset=binary' }, [FS_AR]: { type: 'text/html' } });
  const c = createFactsheetCheck({ siteUrl: SITE, fetchImpl: h.fetchImpl, now });
  assert.equal(await c.check(FS_EN), true);
  assert.equal(await c.check(FS_AR), false, 'a page that is not a PDF (e.g. the site\'s 404 page with 200) is no PDF');
  assert.equal(await c.check(FS_EN), true);
  assert.equal(h.calls.length, 2, 'cached');
  now.add(FACTSHEET_FAIL_CACHE_MS + 1);
  await c.check(FS_EN);
  await c.check(FS_AR);
  assert.deepEqual(h.calls, [FS_EN, FS_AR, FS_AR], 'a no is asked again after 10 min, a yes is not');
  now.add(FACTSHEET_CACHE_MS);
  await c.check(FS_EN);
  assert.equal(h.calls.at(-1), FS_EN, 'a yes is asked again after 12 h');
  assert.equal(FACTSHEET_CACHE_MS, 12 * 3_600_000);
  assert.ok(FACTSHEET_FAIL_CACHE_MS <= 15 * 60_000, 'the failure is not kept for 12 h');

  const notThere = heads({});
  const c2 = createFactsheetCheck({ siteUrl: SITE, fetchImpl: notThere.fetchImpl, now: clock() });
  assert.equal(await c2.check(FS_EN), false);
  assert.equal(pdfFor(L(), 'en', { siteUrl: SITE, factsheetExists: c2.exists }).source, null, '404 = No PDF');
});

test('createFactsheetCheck: a failed or slow HEAD is a no, never a throw; one HEAD in flight per address', async () => {
  const boom = heads(() => new Error('ECONNREFUSED'));
  const logs = [];
  const c = createFactsheetCheck({ siteUrl: SITE, fetchImpl: boom.fetchImpl, log: (e) => logs.push(e) });
  assert.equal(await c.check(FS_EN), false);
  assert.deepEqual(logs, [{ evt: 'catalog.factsheet_head', status: 'error' }]);
  const sync = createFactsheetCheck({ siteUrl: SITE, fetchImpl: () => { throw new Error('sync'); } });
  assert.equal(await sync.check(FS_EN), false);
  const slow = createFactsheetCheck({ siteUrl: SITE, headMs: 20, fetchImpl: (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))) });
  assert.equal(await slow.check(FS_EN), false);
  assert.ok(FACTSHEET_HEAD_MS <= 5_000);
  let release;
  let n = 0;
  const gate = createFactsheetCheck({ siteUrl: SITE, fetchImpl: () => { n += 1; return new Promise((r) => { release = r; }); } });
  const both = Promise.all([gate.check(FS_EN), gate.check(FS_EN)]);
  await new Promise((r) => setImmediate(r));
  release(new Response(null, { status: 200, headers: { 'content-type': 'application/pdf' } }));
  assert.deepEqual(await both, [true, true]);
  assert.equal(n, 1);
});

test('createFactsheetCheck: no request to any address but a fact sheet on the configured site', async () => {
  const h = heads(() => ({}));
  const c = createFactsheetCheck({ siteUrl: SITE, fetchImpl: h.fetchImpl });
  for (const url of [
    'https://evil.test/listings/garden-villa/factsheet-en.pdf', 'http://bona.azoz.uk/listings/garden-villa/factsheet-en.pdf',
    'https://bona-real-estate.com/listings/garden-villa/factsheet-en.pdf', 'https://bona.azoz.uk:8443/listings/garden-villa/factsheet-en.pdf',
    `${SITE}/listings/garden-villa/brochure.pdf`, `${SITE}/listings/garden-villa/factsheet-fr.pdf`, `${SITE}/listings/../etc/factsheet-en.pdf`,
    `${FS_EN}?x=1`, `${FS_EN}#p`, 'https://user@bona.azoz.uk/listings/garden-villa/factsheet-en.pdf', '', null, 42,
  ]) {
    assert.equal(await c.check(url), false, String(url));
    assert.equal(c.exists(url), false, String(url));
  }
  assert.deepEqual(h.calls, []);
  const off = createFactsheetCheck({ siteUrl: 'http://bona.azoz.uk', fetchImpl: h.fetchImpl });
  assert.equal(await off.check('http://bona.azoz.uk/listings/garden-villa/factsheet-en.pdf'), false, 'a site that is not https gets no HEAD');
  assert.deepEqual(h.calls, []);
});

test('createFactsheetCheck: exists() answers now and asks in the background; warm() asks for the listings without a brochure', async () => {
  const h = heads({ [FS_EN]: {}, [FS_AR]: {} });
  const c = createFactsheetCheck({ siteUrl: SITE, fetchImpl: h.fetchImpl });
  assert.equal(c.exists(FS_EN), false, 'not known yet');
  await new Promise((r) => setImmediate(r));
  assert.equal(c.exists(FS_EN), true, 'known once the HEAD is back');
  assert.equal(h.calls.length, 1);

  const h2 = heads(() => ({}));
  const w = createFactsheetCheck({ siteUrl: SITE, fetchImpl: h2.fetchImpl });
  await w.warm([L(), L({ id: 'BONA-W051', slug: 'with-brochure', brochureUrl: `${SITE}/b.pdf` }), L({ id: 'BONA-W011', slug: 'held-one' }), L({ id: 'BONA-W052', slug: 'other-home' }), null]);
  assert.deepEqual(h2.calls.sort(), [FS_AR, FS_EN, `${SITE}/listings/other-home/factsheet-ar.pdf`, `${SITE}/listings/other-home/factsheet-en.pdf`].sort());
  const item = toPickerItem(L(), { siteUrl: SITE, factsheetExists: w.exists });
  assert.deepEqual(item.pdf, { en: 'factsheet', ar: 'factsheet' });

  const h3 = heads({ [FS_AR]: {} });
  const fresh = createFactsheetCheck({ siteUrl: SITE, fetchImpl: h3.fetchImpl });
  assert.equal((await pdfForChecked(L(), 'ar', { siteUrl: SITE, check: fresh })).source, 'factsheet');
  assert.equal((await pdfForChecked(L(), 'en', { siteUrl: SITE, check: fresh })).source, null);
  assert.equal((await pdfForChecked(L({ brochureUrl: `${SITE}/b.pdf` }), 'en', { siteUrl: SITE, check: fresh })).source, 'brochure');
  assert.equal((await pdfForChecked(L(), 'ar', { siteUrl: SITE })).source, null, 'no check: no sheet');
});

test('pdfForChecked: a brochure, a held-back listing and no listing are decided with no HEAD; a failed HEAD is no sheet', async () => {
  const h = heads(() => ({}));
  const c = createFactsheetCheck({ siteUrl: SITE, fetchImpl: h.fetchImpl });
  assert.equal((await pdfForChecked(L({ brochureUrl: `${SITE}/b.pdf` }), 'en', { siteUrl: SITE, check: c })).source, 'brochure');
  assert.equal((await pdfForChecked(L({ id: 'BONA-W011', slug: 'held-one' }), 'en', { siteUrl: SITE, check: c })).source, null);
  assert.equal((await pdfForChecked(null, 'en', { siteUrl: SITE, check: c })).source, null);
  assert.deepEqual(h.calls, [], 'no HEAD when the answer does not depend on the sheet');
  const boom = createFactsheetCheck({ siteUrl: SITE, fetchImpl: () => Promise.reject(new Error('ECONNRESET')) });
  assert.equal((await pdfForChecked(L(), 'en', { siteUrl: SITE, check: boom })).source, null, 'a HEAD error: no sheet');
});

test('createFactsheetCheck: peek() reads the cache and never asks; start() asks once per address with no answer and none in flight', async () => {
  const now = clock();
  let release;
  const h = heads({ [FS_EN]: {} });
  const gated = (url, init) => new Promise((r) => { release = () => r(h.fetchImpl(url, init)); });
  const c = createFactsheetCheck({ siteUrl: SITE, fetchImpl: gated, now });
  assert.equal(c.peek(FS_EN), null, 'no answer yet');
  assert.equal(c.peek('https://evil.test/listings/garden-villa/factsheet-en.pdf'), false, 'not a sheet of the site: a plain no');
  assert.equal(h.calls.length, 0, 'peek never asks');
  assert.equal(c.start(FS_EN), true, 'started');
  assert.equal(c.start(FS_EN), false, 'in flight: not started again');
  assert.equal(c.start(`${SITE}/listings/garden-villa/brochure.pdf`), false, 'not a sheet: nothing started');
  assert.equal(c.peek(FS_EN), null, 'still no answer while the HEAD runs');
  await new Promise((r) => setImmediate(r));
  assert.equal(c.start(FS_EN), false, 'still in flight');
  release();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(c.peek(FS_EN), true);
  assert.equal(c.start(FS_EN), false, 'a fresh answer: nothing started');
  assert.equal(h.calls.length, 1);
  now.add(FACTSHEET_CACHE_MS);
  assert.equal(c.peek(FS_EN), null, 'an old answer is no answer');
});

test('factsheetUrls: the pdfFor rule for both languages (no brochure on the site, not held, a good slug), in the listings\' order', () => {
  const list = [L(), L({ id: 'BONA-W051', slug: 'with-brochure', brochureUrl: `${SITE}/b.pdf` }), L({ id: 'BONA-W011', slug: 'held-one' }), L({ id: 'BONA-W052', slug: '../x' }), null, L({ id: 'BONA-W053', slug: 'other-home' })];
  assert.deepEqual(factsheetUrls(list, SITE), [FS_EN, FS_AR, `${SITE}/listings/other-home/factsheet-en.pdf`, `${SITE}/listings/other-home/factsheet-ar.pdf`]);
  assert.deepEqual(factsheetUrls(null, SITE), []);
});

test('createFactsheetCheck: at most 4 HEADs in flight for the whole check; a waiting send goes first, then a row a list shows, then the background warm', async () => {
  assert.equal(FACTSHEET_MAX_IN_FLIGHT, 4);
  const started = [];
  const open = new Map();
  let cur = 0;
  let max = 0;
  const fetchImpl = (url) => {
    started.push(url);
    cur += 1;
    max = Math.max(max, cur);
    return new Promise((r) => { open.set(url, () => { cur -= 1; r(new Response(null, { status: 200, headers: { 'content-type': 'application/pdf' } })); }); });
  };
  const tick = () => new Promise((r) => setImmediate(r));
  const releaseOne = async () => { const [u, r] = open.entries().next().value; open.delete(u); r(); await tick(); };
  const c = createFactsheetCheck({ siteUrl: SITE, fetchImpl });
  const homes = Array.from({ length: 10 }, (_, i) => L({ id: `BONA-W${100 + i}`, slug: `home-${i}` }));
  const all = c.warm(homes);
  await tick();
  assert.deepEqual([started.length, max], [4, 4], '20 sheets asked, 4 out');
  const rowUrl = `${SITE}/listings/home-9/factsheet-en.pdf`;
  const sendUrl = `${SITE}/listings/home-8/factsheet-ar.pdf`;
  assert.equal(c.start(rowUrl), true, 'a row moves ahead of the background warm');
  assert.equal(c.start(rowUrl), false, 'already ahead: nothing more');
  assert.equal(c.start(started[0]), false, 'out already: nothing more');
  const sent = c.check(sendUrl);
  await tick();
  assert.equal(started.length, 4, 'nothing more starts until one ends');
  await releaseOne();
  assert.equal(started[4], sendUrl, 'the send first');
  await releaseOne();
  assert.equal(started[5], rowUrl, 'then the row');
  open.get(sendUrl)();
  open.delete(sendUrl);
  assert.equal(await sent, true);
  while (open.size) await releaseOne();
  assert.equal(await all, 20, 'warm() ends when every sheet it asked for has its answer');
  assert.deepEqual([started.length, new Set(started).size, max], [20, 20, 4], 'each sheet once, never more than 4 at a time');
  assert.equal(c.peek(rowUrl), true);
  assert.equal(await c.warm(homes), 0, 'all known: nothing asked');
  assert.equal(started.length, 20);
});

test('createFactsheetCheck: warmAll() warms the whole catalogue once; again only after 10 min (the life of a "no") or when its sheet addresses change', async () => {
  const now = clock();
  const h = heads(() => null);
  const c = createFactsheetCheck({ siteUrl: SITE, fetchImpl: h.fetchImpl, now });
  const homes = [L(), L({ id: 'BONA-W051', slug: 'with-brochure', brochureUrl: `${SITE}/b.pdf` }), L({ id: 'BONA-W052', slug: 'other-home' })];
  const tick = () => new Promise((r) => setImmediate(r));
  assert.equal(c.warmAll(homes), 4, 'the first: every sheet (2 listings, 2 languages)');
  await tick();
  assert.equal(h.calls.length, 4);
  now.add(FACTSHEET_FAIL_CACHE_MS - 1);
  assert.equal(c.warmAll(homes), null, 'within 10 min, the same sheets: nothing');
  const more = [...homes, L({ id: 'BONA-W053', slug: 'new-home' })];
  assert.equal(c.warmAll(more), 6, 'a listing came: warmed again');
  await tick();
  assert.deepEqual(h.calls.slice(4), [`${SITE}/listings/new-home/factsheet-en.pdf`, `${SITE}/listings/new-home/factsheet-ar.pdf`], 'only the sheets with no answer are asked');
  assert.equal(c.warmAll(more), null);
  now.add(FACTSHEET_FAIL_CACHE_MS);
  assert.equal(c.warmAll(more), 6, '10 min later: again');
  await tick();
  assert.equal(h.calls.length, 12, 'every "no" asked again');
});

test('R5: with the picker\'s switch OFF (active() says no) the background asks that wait are dropped, not kept as an answer; a send still gets its answer; ON again warms again', async () => {
  let on = true;
  const started = [];
  const open = [];
  const fetchImpl = (url) => {
    started.push(url);
    return new Promise((r) => { open.push(() => r(new Response(null, { status: 200, headers: { 'content-type': 'application/pdf' } }))); });
  };
  const tick = () => new Promise((r) => setImmediate(r));
  const c = createFactsheetCheck({ siteUrl: SITE, fetchImpl, now: clock(), active: () => { if (on === 'throws') throw new Error('settings unreadable'); return on; } });
  const homes = Array.from({ length: 10 }, (_, i) => L({ id: `BONA-W${100 + i}`, slug: `home-${i}` }));
  const urls = factsheetUrls(homes, SITE);
  assert.equal(c.warmAll(homes), 20);
  await tick();
  assert.equal(started.length, 4, '4 out, 16 wait');
  const row = urls[18];
  assert.equal(c.start(row), true, 'a row a list shows waits too');
  on = false;
  const sent = c.check(urls[19]);
  open.shift()();
  await tick();
  assert.deepEqual(started.slice(4), [urls[19]], 'only the send goes on while the switch is OFF');
  while (open.length) { open.shift()(); await tick(); }
  assert.equal(await sent, true, 'the send has its answer');
  assert.equal(started.length, 5, 'nothing else was asked');
  assert.equal(c.peek(row), null, 'a dropped ask is no answer: not "no PDF" for 10 minutes');
  assert.equal(c.peek(urls[10]), null);
  const later = c.check(urls[10]);
  await tick();
  assert.equal(started.length, 6, 'a dropped address can be asked again');
  open.shift()();
  assert.equal(await later, true);
  on = 'throws';
  assert.equal(c.warmAll(homes), 20, 'the dropped warm does not count as done');
  await tick();
  assert.equal(started.length, 6, 'a switch that cannot be read is OFF');
  on = true;
  assert.equal(c.warmAll(homes), 20, 'ON again: warmed again, though 10 min have not passed');
  await tick();
  while (open.length) { open.shift()(); await tick(); }
  assert.deepEqual([started.length, new Set(started).size], [20, 20], 'every sheet once');
  assert.equal(c.warmAll(homes), null, 'a warm that ran to its end counts');
});
