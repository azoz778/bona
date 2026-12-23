// lib/published-listings.mjs: bona-api quotes the price the LIVE SITE shows (DESIGN §1.1: published prices only), and a
// listing as on sale only when the site and the committed file both say so, read from the site's /social-catalogue.json, not the committed listings.json the deploy's TK sync never
// writes back (5 Dec 2026: BONA-005 was SAR 6,700,000 in bona-api and 7,150,000 on the site). Fake fetch only: no test
// touches the network. Ids, slugs and figures are made up, except where a test names the real BONA-005 case.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  applyPublished, catalogueUrl, createPublishedListings, parseCatalogue,
  CATALOGUE_PATH, FETCH_TIMEOUT_MS, MAX_AGE_MS, MAX_CATALOGUE_BYTES, MAX_LISTINGS, MIN_LISTINGS, REFRESH_MS, RETRY_MS,
} from '../lib/published-listings.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import { loadConfig } from '../lib/config.mjs';
import { createApp } from '../index.mjs';

const SITE = 'https://site.example.com';
const price = (amount, extra = {}) => ({ amount, currency: 'SAR', from: false, period: null, onRequest: false, ...extra });
const committed = (id, extra = {}) => ({
  id, slug: id.toLowerCase(), status: 'available', category: 'buy', type: 'villa', kind: 'house',
  title: { en: `Villa ${id}`, ar: `فيلا ${id}` }, location: { district: { en: 'Al Khalidiyah', ar: 'الخالدية' }, city: { en: 'Jeddah', ar: 'جدة' } },
  price: price(1_000_000), specs: { beds: 4, baths: 5, areaSqm: 400 }, images: [], description: { en: ['A villa.'], ar: ['فيلا.'] },
  sourceRef: `VIL-${id.slice(-3)}`, ...extra,
});
/**
 * Houses no test commits (BONA-W9####), so applyPublished never serves them: a catalogue of fewer listings than the site
 * builds (validate.mjs: 24 to 80, MIN_LISTINGS) is padded with them (fix round after 3c72509: a smaller one is refused).
 */
const filler = (n) => Array.from({ length: Math.max(0, n) }, (_, i) => committed(`BONA-W9${String(i).padStart(4, '0')}`));
const isFiller = (id) => /^BONA-W9\d{4}$/.test(id);
/** The ids of a parsed catalogue (or a list of listings) without the filler. */
const own = (x) => (x instanceof Map ? [...x.keys()] : x.map((l) => l.id)).filter((id) => !isFiller(id));
/**
 * What src/pages/social-catalogue.json.ts publishes: version 1, every built listing through publicListing(), at least
 * MIN_LISTINGS of them (filler after the test's own).
 */
const catalogue = (listings) => ({
  version: 1, generatedAt: '2026-12-05T16:22:00.000Z', advertiser: { name: 'fixture' },
  listings: [...listings, ...filler(MIN_LISTINGS - listings.length)].map((l) => ({ id: l.id, slug: l.slug, status: l.status, category: l.category, type: l.type, title: l.title, location: l.location, price: l.price, specs: l.specs, highlights: null, images: [], licence: null })),
});
/** A cache as the feed writes it (id, status, category, type and price), padded like catalogue(). */
const cacheOf = (listings, savedAt) => JSON.stringify({ version: 1, savedAt,
  listings: [...listings, ...filler(MIN_LISTINGS - listings.length).map((l) => ({ id: l.id, status: l.status, category: l.category, type: l.type, price: l.price }))] });

function fakeFetch(answers) {
  const calls = [];
  const queue = [...answers];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next(url, init);
    const body = typeof next === 'string' ? next : JSON.stringify(next);
    return new Response(body, { status: next?.status ?? 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls };
}

/* ---------------- the catalogue ---------------- */

test('catalogueUrl: the site origin (and path) + /social-catalogue.json; nothing for a URL it cannot trust', () => {
  assert.equal(CATALOGUE_PATH, '/social-catalogue.json');
  assert.equal(catalogueUrl('https://bona-real-estate.com'), 'https://bona-real-estate.com/social-catalogue.json');
  assert.equal(catalogueUrl('https://bona-real-estate.com/'), 'https://bona-real-estate.com/social-catalogue.json');
  assert.equal(catalogueUrl('http://127.0.0.1:4321/base/'), 'http://127.0.0.1:4321/base/social-catalogue.json');
  for (const bad of ['', 'not a url', 'ftp://site.example.com', 'https://user:pw@site.example.com', null, 42]) assert.equal(catalogueUrl(bad), null, String(bad));
});

test('parseCatalogue: id → the price and status the site shows', () => {
  const byId = parseCatalogue(catalogue([committed('BONA-005', { price: price(7_150_000) }), committed('BONA-W014', { status: 'reserved', price: price(701_500, { from: true, subsidisedAmount: 650_000 }) })]));
  assert.deepEqual(own(byId), ['BONA-005', 'BONA-W014']);
  assert.equal(byId.size, MIN_LISTINGS, 'the filler too');
  assert.deepEqual(byId.get('BONA-005'), { status: 'available', category: 'buy', type: 'villa', price: price(7_150_000) });
  assert.deepEqual(byId.get('BONA-W014'), { status: 'reserved', category: 'buy', type: 'villa', price: price(701_500, { from: true, subsidisedAmount: 650_000 }) });
  const onRequest = parseCatalogue(catalogue([committed('BONA-007', { price: { amount: null, currency: 'SAR', from: false, period: null, onRequest: true } })]));
  assert.equal(onRequest.get('BONA-007').price.amount, null);
  const zeroOnRequest = parseCatalogue(catalogue([committed('BONA-008', { price: price(0, { onRequest: true }) })]));
  assert.equal(zeroOnRequest.get('BONA-008').price.onRequest, true, 'what validate.mjs lets the site build, bona-api accepts');
});

test('parseCatalogue refuses anything it cannot vouch for, whole: a catalogue is used entire or not at all', () => {
  const good = catalogue([committed('BONA-001'), committed('BONA-002')]);
  assert.equal(good.listings.length, MIN_LISTINGS);
  /** `good` with its first listing replaced: as many listings, one changed. */
  const first = (l) => ({ ...good, listings: [l, ...good.listings.slice(1)] });
  const bad = {
    'not an object': 'x',
    'another version': { ...good, version: 2 },
    'no listings': { ...good, listings: undefined },
    'an empty list': { ...good, listings: [] },
    'an id that is not a listing id': first({ ...good.listings[0], id: 'TK-001' }),
    'a duplicate id': { ...good, listings: [good.listings[0], ...good.listings.slice(0, -1)] },
    'an unknown status': first({ ...good.listings[0], status: 'unlisted' }),
    'a price that is not a number': first({ ...good.listings[0], price: price('7,150,000') }),
    'a zero price': first({ ...good.listings[0], price: price(0) }),
    'a price without a currency': first({ ...good.listings[0], price: { ...price(1), currency: undefined } }),
    'a period the site never prints': first({ ...good.listings[0], price: price(1, { period: 'week' }) }),
    'a price that is not an object': first({ ...good.listings[0], price: 7150000 }),
    // Codex review of PR #108, fix round after f99b9b2 (finding 3): read as null ("on request") before.
    'a listing without a price field': first((({ price: _, ...rest }) => rest)(good.listings[0])),
    // Codex review of PR #108, fix round after 500a6c0 (finding 3): read as "on request" before. validate.mjs lets the site
    // build neither: price.amount is a number or null, and a number > 0 unless the price is on request; price is an object.
    'a price without an amount, not on request': first({ ...good.listings[0], price: (({ amount: _, ...rest }) => rest)(price(7_150_000)) }),
    'a price without an amount or an onRequest flag': first({ ...good.listings[0], price: { currency: 'SAR', from: false, period: null } }),
    'a price without an amount, on request': first({ ...good.listings[0], price: (({ amount: _, ...rest }) => rest)(price(null, { onRequest: true })) }),
    'an amount of null, not on request': first({ ...good.listings[0], price: price(null) }),
    'an amount of null, no onRequest flag': first({ ...good.listings[0], price: (({ onRequest: _, ...rest }) => rest)(price(null)) }),
    'a price of null': first({ ...good.listings[0], price: null }),
    // Codex review of PR #108, fix round after ac562cc (finding 4): a price without `onRequest` was read as a quote, so a
    // stored amount the site hides ("Price on request") became "SAR 7,150,000". validate.mjs (price rules) needs
    // `onRequest` and `from` as Booleans and `period` as null, "year" or "month" on every listing, so the site builds
    // no such price (Claude review of ac562cc: `from` and `period` were optional here too).
    'a price without an onRequest flag': first({ ...good.listings[0], price: (({ onRequest: _, ...rest }) => rest)(price(7_150_000)) }),
    'an onRequest flag of null': first({ ...good.listings[0], price: price(7_150_000, { onRequest: null }) }),
    'an onRequest flag that is a string': first({ ...good.listings[0], price: price(7_150_000, { onRequest: 'false' }) }),
    'an onRequest flag that is a number': first({ ...good.listings[0], price: price(7_150_000, { onRequest: 0 }) }),
    'a price without a from flag': first({ ...good.listings[0], price: (({ from: _, ...rest }) => rest)(price(7_150_000)) }),
    'a from flag that is a string': first({ ...good.listings[0], price: price(7_150_000, { from: 'false' }) }),
    'a price without a period': first({ ...good.listings[0], price: (({ period: _, ...rest }) => rest)(price(7_150_000)) }),
    // Codex review of PR #108, fix round after 90355da (finding 2), and the Claude review of 90355da (non-blocking B): the
    // price rules here were looser than validate.mjs's, so a catalogue the site cannot build was a good refresh and was
    // cached. validate.mjs (price rules): the currency one of SAR, AED, EUR, USD and OMR; a period on a rent and on nothing
    // else; a Sakani price (subsidisedAmount) a number > 0 under a published asking price, on a sale only.
    'a currency the site does not build': first({ ...good.listings[0], price: price(7_150_000, { currency: 'ZZZ' }) }),
    'a currency SAR_RATE knows but validate.mjs does not': first({ ...good.listings[0], price: price(7_150_000, { currency: 'GBP' }) }),
    'a currency in lower case': first({ ...good.listings[0], price: price(7_150_000, { currency: 'sar' }) }),
    'a period on a sale': first({ ...good.listings[0], price: price(9_000, { period: 'month' }) }),
    'a yearly period on a sale': first({ ...good.listings[0], price: price(90_000, { period: 'year' }) }),
    'a rent without a period': first({ ...good.listings[0], category: 'rent', price: price(90_000) }),
    'a Sakani price at the asking price': first({ ...good.listings[0], price: price(7_150_000, { subsidisedAmount: 7_150_000 }) }),
    'a Sakani price above the asking price': first({ ...good.listings[0], price: price(7_150_000, { subsidisedAmount: 9_000_000 }) }),
    'a Sakani price on request': first({ ...good.listings[0], price: price(7_150_000, { onRequest: true, subsidisedAmount: 650_000 }) }),
    'a Sakani price with no asking price': first({ ...good.listings[0], price: price(null, { onRequest: true, subsidisedAmount: 650_000 }) }),
    'a Sakani price on a rent': first({ ...good.listings[0], category: 'rent', price: price(90_000, { period: 'year', subsidisedAmount: 50_000 }) }),
    'a Sakani price of null': first({ ...good.listings[0], price: price(7_150_000, { subsidisedAmount: null }) }),
    'a Sakani price of 0': first({ ...good.listings[0], price: price(7_150_000, { subsidisedAmount: 0 }) }),
    'a Sakani price that is a string': first({ ...good.listings[0], price: price(7_150_000, { subsidisedAmount: '650000' }) }),
    // The rules above need the listing's category, and the land cap its type: both are on every catalogue listing.
    'a listing without a category': first((({ category: _, ...rest }) => rest)(good.listings[0])),
    'a category the site does not build': first({ ...good.listings[0], category: 'lease' }),
    'a listing without a type': first((({ type: _, ...rest }) => rest)(good.listings[0])),
    'a type that is not a string': first({ ...good.listings[0], type: ['land'] }),
    'an empty type': first({ ...good.listings[0], type: '' }),
    // Codex review of PR #108, fix round after 90355da (finding 3): validate.mjs refuses a plot at or above the SAR 50m land
    // cap, or with no published price (rules.mjs isLandPublic), so the site never builds one, and bona-api served it.
    'a plot at EUR 13,000,000 (SAR 52,650,000 eq.)': first({ ...good.listings[0], type: 'land', price: price(13_000_000, { currency: 'EUR' }) }),
    'a plot at the cap itself': first({ ...good.listings[0], type: 'land', price: price(50_000_000) }),
    'a plot over the cap, its type in capitals': first({ ...good.listings[0], type: 'Land', price: price(60_000_000) }),
    'a plot of the type plot over the cap': first({ ...good.listings[0], type: 'plot', price: price(60_000_000) }),
    'a plot on request': first({ ...good.listings[0], type: 'land', price: price(null, { onRequest: true }) }),
    'a plot on request with an amount under the cap': first({ ...good.listings[0], type: 'land', price: price(9_000_000, { onRequest: true }) }),
    'a plot rented by the month over the cap in a year': first({ ...good.listings[0], category: 'rent', type: 'land', price: price(4_200_000, { period: 'month' }) }),
    'a listing of the kind land over the cap': first({ ...good.listings[0], kind: 'land', price: price(60_000_000) }),
    // Codex review of PR #108, fix round after 4b72bf5 (finding 2): an id or a type validate.mjs refuses (its id rule is
    // rules.mjs LISTING_ID_RE, BONA-### or BONA-W###, and its TYPE list) passed, so a catalogue the site cannot build was
    // a good refresh: BONA-046-TYPO replaced the listing BONA-046, which was then not served, and the cache kept that.
    'an id with a suffix': first({ ...good.listings[0], id: 'BONA-046-TYPO' }),
    'an id the site does not build': first({ ...good.listings[0], id: 'BONA-T1' }),
    'an id of four digits': first({ ...good.listings[0], id: 'BONA-0461' }),
    'an id in lower case': first({ ...good.listings[0], id: 'bona-046' }),
    'a type the site does not build': first({ ...good.listings[0], type: 'unlisted' }),
    'a type in capitals': first({ ...good.listings[0], type: 'Villa' }),
    'a type kind-map.json knows but validate.mjs does not': first({ ...good.listings[0], type: 'townhouse' }),
  };
  for (const [why, value] of Object.entries(bad)) {
    if (Array.isArray(value.listings) && value.listings.length) assert.equal(value.listings.length, MIN_LISTINGS, `${why}: only the one change is under test`);
    assert.throws(() => parseCatalogue(value), (e) => /^catalogue: /.test(e.message) && !/listings \(the site builds/.test(e.message), why);
  }
  // Fix round after 3c72509 (Codex finding 2, Claude must-fix 2): a catalogue of fewer listings than the site builds, or
  // more (validate.mjs: 24 to 80), is refused; a catalogue of one listing made bona-api serve 1 of its 55.
  for (const n of [1, MIN_LISTINGS - 1, MAX_LISTINGS + 1]) {
    const listings = filler(n).map((l) => catalogue([l]).listings[0]);
    assert.throws(() => parseCatalogue({ ...good, listings }), new RegExp(`^Error: catalogue: ${n} listings \\(the site builds 24 to 80\\)$`), String(n));
  }
  for (const n of [MIN_LISTINGS, 55, MAX_LISTINGS]) assert.equal(parseCatalogue({ ...good, listings: filler(n).map((l) => catalogue([l]).listings[0]) }).size, n);
  assert.throws(() => parseCatalogue(bad['a price without an onRequest flag']), /catalogue: BONA-001 price flags$/);
  assert.throws(() => parseCatalogue(bad['a price without a period']), /catalogue: BONA-001 price period$/);
  for (const [why, re] of [
    ['a currency the site does not build', /catalogue: BONA-001 price currency$/], ['a period on a sale', /catalogue: BONA-001 price period$/],
    ['a rent without a period', /catalogue: BONA-001 price period$/], ['a Sakani price above the asking price', /catalogue: BONA-001 subsidised amount$/],
    ['a Sakani price on a rent', /catalogue: BONA-001 subsidised amount$/], ['a listing without a category', /catalogue: BONA-001 category$/],
    ['a listing without a type', /catalogue: BONA-001 type$/], ['a plot at EUR 13,000,000 (SAR 52,650,000 eq.)', /catalogue: BONA-001 land price$/],
    ['a plot on request', /catalogue: BONA-001 land price$/],
    ['an id with a suffix', /catalogue: a listing without a listing id$/], ['an id the site does not build', /catalogue: a listing without a listing id$/],
    ['a type the site does not build', /catalogue: BONA-001 type$/], ['a type in capitals', /catalogue: BONA-001 type$/],
  ]) assert.throws(() => parseCatalogue(bad[why]), re, why);
  // Every id shape and type the site builds passes (validate.mjs: rules.mjs LISTING_ID_RE, its TYPE list).
  for (const id of ['BONA-001', 'BONA-999', 'BONA-W014', 'BONA-W1234', 'BONA-W12345']) assert.ok(parseCatalogue(catalogue([committed(id)])).has(id), id);
  for (const type of ['villa', 'apartment', 'penthouse', 'mansion', 'land', 'building', 'duplex']) {
    assert.equal(parseCatalogue(catalogue([committed('BONA-001', { type, price: price(2_000_000) })])).get('BONA-001').type, type);
  }
  // What the site builds passes: every flag present, a rent's period, an on-request price with or without an amount, each
  // currency validate.mjs knows, a Sakani price under the asking price, every category, a plot under the cap.
  for (const [p, extra] of [
    [price(7_150_000)], [price(90_000, { period: 'year' }), { category: 'rent' }], [price(9_000, { period: 'month', from: true }), { category: 'rent' }],
    [price(null, { onRequest: true })], [price(7_150_000, { onRequest: true })], [price(0, { onRequest: true })],
    ...['SAR', 'AED', 'EUR', 'USD', 'OMR'].map((currency) => [price(2_000_000, { currency })]),
    [price(701_500, { from: true, subsidisedAmount: 650_000 })], [price(701_500, { subsidisedAmount: 701_499 }), { category: 'off-plan' }],
    [price(2_000_000), { category: 'international' }], [price(null, { period: 'year', onRequest: true }), { category: 'rent' }],
    [price(49_999_999), { type: 'land' }], [price(12_000_000, { currency: 'EUR' }), { type: 'land' }], [price(4_166_666, { period: 'month' }), { category: 'rent', type: 'land' }],
    [price(60_000_000), { type: 'villa' }], [price(13_000_000, { currency: 'EUR' }), { type: 'building' }],
  ]) {
    const got = parseCatalogue(catalogue([committed('BONA-001', { ...extra, price: p })])).get('BONA-001');
    assert.deepEqual(got.price, p, `${JSON.stringify(p)} ${JSON.stringify(extra ?? {})}`);
    assert.deepEqual([got.category, got.type], [extra?.category ?? 'buy', extra?.type ?? 'villa']);
  }
});

test('applyPublished: price and category from the site, a status the site has off sale too, everything else from listings.json; a listing the site does not list is not served', () => {
  const plot = committed('BONA-055', { kind: 'land', type: 'land', price: price(48_000_000) });
  const raw = [committed('BONA-005', { price: price(6_700_000) }), plot, committed('BONA-010')];
  const site = parseCatalogue(catalogue([
    committed('BONA-005', { price: price(7_150_000) }),
    committed('BONA-010', { status: 'sold' }),
    committed('BONA-099'), // built from a newer commit than this checkout: never added from the catalogue
  ]));
  const served = applyPublished(raw, site);
  assert.deepEqual(served.map((l) => l.id), ['BONA-005', 'BONA-010'], "the site's TK sync took BONA-055 off (land cap): so does bona-api");
  assert.equal(served[0].price.amount, 7_150_000);
  assert.equal(served[1].status, 'sold');
  assert.equal(served[0].category, 'buy');
  assert.deepEqual(served[0].description, raw[0].description, 'descriptions, images, map … stay the committed ones');
  assert.equal(served[0].sourceRef, 'VIL-005');
  assert.equal(raw[0].price.amount, 6_700_000, 'the loaded copy is not mutated');
  served[0].price.amount = 1;
  assert.equal(site.get('BONA-005').price.amount, 7_150_000, 'nor the catalogue');
});

// Codex and Claude reviews of PR #108 at a43b7c5 (the same finding): applyPublished took the status from the site alone,
// so a catalogue the site had not rebuilt yet (a delayed or failed Pages deploy; with "Stop the deploy" a failed deploy
// lasts as long as TK cannot be read) put a listing the committed file had marked sold or reserved back on sale:
// search_units quoted its units and viewing_slots offered viewings (tools.test.mjs). tools.mjs states the rule (PR #86,
// round 6): the local status can only remove a quote, never add one. The status served is 'available' only when both
// say so; otherwise the committed status when it is not 'available', else the site's. The price stays the site's.
test('applyPublished: a listing is available only when the committed file and the site both say so; the price stays the site\'s', () => {
  const STATUSES = ['available', 'reserved', 'sold'];
  for (const mine of STATUSES) {
    for (const shown of STATUSES) {
      const what = `committed ${mine}, site ${shown}`;
      const raw = [committed('BONA-030', { status: mine, price: price(2_000_000) })];
      const site = parseCatalogue(catalogue([committed('BONA-030', { status: shown, price: price(2_250_000) })]));
      const [served] = applyPublished(raw, site);
      assert.equal(served.status, mine === 'available' ? shown : mine, what);
      assert.equal(served.status === 'available', mine === 'available' && shown === 'available', `${what}: available only when both say so`);
      assert.deepEqual(served.price, price(2_250_000), `${what}: the price the site shows`);
      assert.equal(raw[0].status, mine, `${what}: the loaded copy is not mutated`);
      assert.equal(site.get('BONA-030').status, shown, `${what}: nor the catalogue`);
    }
  }
  // Through the inventory, as every tool reads it: committed sold, the site not rebuilt yet (available).
  const raw = [committed('BONA-031', { status: 'sold', price: price(3_000_000) }), committed('BONA-032', { status: 'reserved' }),
    committed('BONA-033', { price: price(4_000_000) }), committed('BONA-034')];
  const inv = createInventory({ file: '/virtual.json', read: () => raw, published: liveFeed(catalogue([
    committed('BONA-031', { price: price(3_100_000) }), committed('BONA-032'), committed('BONA-033', { price: price(4_400_000) }),
    committed('BONA-034', { status: 'sold' }),
  ])) });
  assert.deepEqual(inv.all().map((l) => [l.id, l.status]), [['BONA-031', 'sold'], ['BONA-032', 'reserved'], ['BONA-033', 'available'], ['BONA-034', 'sold']]);
  assert.equal(inv.find('BONA-031').status, 'sold', 'committed sold: not back on sale from a catalogue the site has not rebuilt');
  assert.equal(inv.details('BONA-032', 'en').status, 'reserved', 'listing_details says reserved too');
  assert.equal(inv.exact('BONA-031').price.amount, 3_100_000, 'the price is still the one the site shows');
  assert.equal(inv.exact('BONA-033').price.amount, 4_400_000, 'both available: available, at the price the site shows');
  assert.equal(inv.find('BONA-034').status, 'sold', 'the site took it off sale: sold');
});

// Codex review of PR #108, fix round after 4b72bf5 (finding 3), and the Claude review of 4b72bf5 (non-blocking 2):
// parseCatalogue checks a price against the catalogue's category, but applyPublished put it on the committed category.
// A site built from a newer commit that moved a listing to rent, with the VPS checkout still saying "buy", served a sale
// at "SAR 23,000 / month" (a sale search found it), and the other way round a rent with no period. The price and the
// category now both come from the site: the pair the site's validator checked, the section the site lists it in.
test('applyPublished: the category comes from the site with its price, so a category change between the two revisions never mixes them', () => {
  const raw = [committed('BONA-020', { price: price(2_300_000) }), committed('BONA-021', { category: 'rent', price: price(23_000, { period: 'month' }) })];
  const site = parseCatalogue(catalogue([
    committed('BONA-020', { category: 'rent', price: price(23_000, { period: 'month' }) }),
    committed('BONA-021', { price: price(2_300_000) }),
  ]));
  const served = applyPublished(raw, site);
  assert.deepEqual(served.map((l) => [l.id, l.category, l.price.amount, l.price.period]), [['BONA-020', 'rent', 23_000, 'month'], ['BONA-021', 'buy', 2_300_000, null]]);
  assert.equal(raw[0].category, 'buy', 'the loaded copy is not mutated');
  const inv = createInventory({ file: '/virtual.json', read: () => raw, published: liveFeed(catalogue([
    committed('BONA-020', { category: 'rent', price: price(23_000, { period: 'month' }) }),
    committed('BONA-021', { price: price(2_300_000) }),
  ])) });
  assert.deepEqual(inv.search({ category: 'buy' }).map((l) => l.id), ['BONA-021'], 'a sale search finds no rent');
  assert.deepEqual(inv.search({ category: 'rent' }).map((l) => l.id), ['BONA-020']);
  assert.equal(inv.row(inv.exact('BONA-020')).category, 'rent', 'the tool row says rent');
  assert.match(inv.row(inv.exact('BONA-020')).price_en, /23,000/);
});

// Codex review of PR #108, fix round after 90355da (finding 3): a catalogue that priced a plot at EUR 13m (SAR 52.65m eq.)
// was a good refresh, and bona-api served the plot at that price with its committed exact pin. parseCatalogue now refuses
// such a catalogue (the site's validator refuses the plot). A catalogue that gives the plot another type than the
// committed file does (a newer commit, or a catalogue not built by the site) passes that check, so applyPublished holds
// the plot back too: a committed plot (by its kind or its type) is served only at a price under the land cap. Since the
// fix round after 278bf0b a listing the two give different types is held back whatever its price (next test); the cap
// check still holds a committed plot by its kind alone (a `kind: 'land'` the catalogue types as a villa).
test('applyPublished: a committed plot the catalogue prices at or above the land cap, or on request, is not served, whatever type the catalogue gives it', () => {
  const plot = (id, p) => committed(id, { kind: 'land', type: 'land', price: price(9_000_000), map: { lat: 21.5, lng: 39.1 }, mapPrecision: 'exact', ...p });
  // BONA-052 to -054: land by the committed kind alone, typed a villa on both sides, so the type check lets them through.
  const raw = [plot('BONA-046'), plot('BONA-047'), plot('BONA-048'), committed('BONA-049', { type: 'plot', kind: undefined }), plot('BONA-050'),
    plot('BONA-051'), plot('BONA-052', { type: 'villa' }), plot('BONA-053', { type: 'villa' }), plot('BONA-054', { type: 'villa' }), committed('BONA-005')];
  const site = parseCatalogue(catalogue([
    committed('BONA-046', { price: price(13_000_000, { currency: 'EUR' }) }),
    committed('BONA-047', { price: price(null, { onRequest: true }) }),
    committed('BONA-048', { price: price(50_000_000) }),
    committed('BONA-049', { price: price(51_000_000) }),
    committed('BONA-050', { price: price(49_000_000) }),
    committed('BONA-051', { kind: 'land', type: 'land', price: price(49_000_000) }),
    committed('BONA-052', { price: price(13_000_000, { currency: 'EUR' }) }),
    committed('BONA-053', { price: price(null, { onRequest: true }) }),
    committed('BONA-054', { price: price(49_000_000) }),
    committed('BONA-005', { price: price(13_000_000, { currency: 'EUR' }) }),
  ]));
  assert.equal(site.get('BONA-046').type, 'villa', 'the catalogue calls it a villa, so parseCatalogue has no cap to check');
  const served = applyPublished(raw, site);
  assert.deepEqual(served.map((l) => l.id), ['BONA-051', 'BONA-054', 'BONA-005'],
    'the plots at EUR 13m, on request, at SAR 50m and over it are held back, and so is one the catalogue types otherwise (BONA-050)');
  assert.equal(served[0].price.amount, 49_000_000, 'a plot under the cap is served at the site\'s price');
  assert.equal(served[1].price.amount, 49_000_000, 'land by its kind alone, under the cap: served');
  assert.deepEqual(served[2].price, price(13_000_000, { currency: 'EUR' }), 'a house has no cap');
  const inv = createInventory({ file: '/virtual.json', read: () => raw, published: liveFeed(catalogue([committed('BONA-046', { price: price(13_000_000, { currency: 'EUR' }) })])) });
  assert.equal(inv.exact('BONA-046'), null, 'no quote, no pin');
  assert.deepEqual(inv.search({ kind: 'land' }).map((l) => l.id), []);
});

// Codex review of PR #108 at 278bf0b (item 1): applyPublished took the site's price and category and kept the committed
// type and kind. A fresh catalogue that lists a listing as land at SAR 49,000,000 (under the cap, so parseCatalogue
// passes it) while the committed file calls it a villa (a newer commit, or a type change the site has not been rebuilt
// from) was served as "Villa, SAR 49,000,000": by its id, and by a house search. Only the stale view held it back. A
// listing whose committed type is not the catalogue's is now held back, fresh or stale, until the two agree: the
// served record never puts the site's price under another type than the one the site lists it as.
test('applyPublished: a listing the committed file and the catalogue give different types is not served, fresh or stale, until they agree', () => {
  const raw = [
    committed('BONA-001', { price: price(6_000_000) }), // the file: a villa
    committed('BONA-002', { kind: 'land', type: 'land', price: price(3_000_000) }), // the file: land
    committed('BONA-003', { kind: 'apartment', type: 'apartment', price: price(2_000_000) }), // the file: an apartment
    committed('BONA-004', { kind: 'land', type: 'land', price: price(9_000_000) }), // land on both sides
    committed('BONA-005', { price: price(6_700_000) }), // a villa on both sides
  ];
  const site = catalogue([
    committed('BONA-001', { kind: 'land', type: 'land', price: price(49_000_000) }),
    committed('BONA-002', { price: price(3_000_000) }),
    committed('BONA-003', { price: price(2_100_000) }),
    committed('BONA-004', { kind: 'land', type: 'land', price: price(9_500_000) }),
    committed('BONA-005', { price: price(7_150_000) }),
  ]);
  const served = applyPublished(raw, parseCatalogue(site));
  assert.deepEqual(served.map((l) => l.id), ['BONA-004', 'BONA-005'], 'held back: the site land / file villa, the site villa / file land, the site villa / file apartment');
  assert.deepEqual(served.map((l) => [l.type, l.price.amount]), [['land', 9_500_000], ['villa', 7_150_000]], 'the same type: the site\'s price');

  // Through the inventory on a fresh catalogue (Codex's case: find gave a villa at 49m, a house search listed it).
  const inv = createInventory({ file: '/virtual.json', read: () => raw, published: liveFeed(site) });
  for (const id of ['BONA-001', 'BONA-002', 'BONA-003']) {
    assert.equal(inv.exact(id), null, `${id}: not served by its id`);
    assert.equal(inv.find(id), null, `${id}: not found`);
  }
  assert.deepEqual(inv.search({}).map((l) => l.id).sort(), ['BONA-004', 'BONA-005']);
  assert.deepEqual(inv.search({ kind: 'house' }).map((l) => l.id), ['BONA-005'], 'no villa at the plot\'s SAR 49,000,000');
  assert.deepEqual(inv.search({ kind: 'land' }).map((l) => l.id), ['BONA-004']);
  assert.deepEqual(inv.search({ kind: 'apartment' }).map((l) => l.id), []);

  // Once the committed file gives the site's type (the VPS pulled the newer commit), the listing is served again.
  const aligned = [
    committed('BONA-001', { kind: 'land', type: 'land', price: price(49_000_000) }),
    committed('BONA-002', { price: price(3_000_000) }),
    committed('BONA-003', { price: price(2_000_000) }),
  ];
  assert.deepEqual(applyPublished(aligned, parseCatalogue(site)).map((l) => [l.id, l.type, l.price.amount]),
    [['BONA-001', 'land', 49_000_000], ['BONA-002', 'villa', 3_000_000], ['BONA-003', 'villa', 2_100_000]]);
});

/* ---------------- the feed ---------------- */

test('the feed: GETs the catalogue in the background and serves the last good one; callers never wait on the network', async () => {
  let t = 1_000_000;
  const f = fakeFetch([catalogue([committed('BONA-005', { price: price(7_150_000) })])]);
  const logs = [];
  const feed = createPublishedListings({ siteUrl: SITE, fetch: f.fetch, now: () => t, log: (o) => logs.push(o) });
  assert.equal(feed.current(), null, 'nothing yet: the caller gets the committed file');
  assert.equal(feed.current(), null);
  assert.equal(await feed.refresh(), true, 'refresh() joins the GET in flight');
  assert.equal(f.calls.length, 1, 'one GET: the first call started it, the second and refresh() joined it');
  assert.equal(feed.current().get('BONA-005').price.amount, 7_150_000);
  assert.equal(feed.version(), 1);
  assert.equal(f.calls[0].url, `${SITE}/social-catalogue.json`);
  assert.equal(f.calls[0].init.method, 'GET');
  assert.match(f.calls[0].init.headers['user-agent'], /bona-api/);
  assert.ok(f.calls[0].init.signal, 'bounded by a timeout');
  assert.deepEqual(logs.map((l) => l.evt), ['listings.published']);
  assert.equal(logs[0].count, MIN_LISTINGS);

  t += REFRESH_MS - 1;
  feed.current();
  assert.equal(f.calls.length, 1, 'not again before REFRESH_MS');
  t += 1;
  feed.current();
  await feed.refresh();
  assert.equal(f.calls.length, 2, 'refreshed after REFRESH_MS');
  assert.equal(feed.version(), 1, 'the same catalogue again is no new version');
  assert.equal(logs.length, 1, 'and no new log line');
  assert.equal(REFRESH_MS, 10 * 60_000);
});

test('the feed keeps the last good catalogue through failures, retries after RETRY_MS, and logs reasons, never content', async () => {
  let t = 5_000_000;
  const good = catalogue([committed('BONA-005', { price: price(7_150_000) })]);
  const answers = [good, new Error('ECONNRESET'), Object.assign(['nope'], { status: 503 }), '{"version":1,"listings":[]}', 'not json',
    catalogue([committed('BONA-005', { price: price(7_200_000) })])];
  let i = 0;
  const fetch = async () => {
    const a = answers[i++];
    if (a instanceof Error) throw a;
    if (Array.isArray(a)) return new Response('', { status: a.status });
    return new Response(typeof a === 'string' ? a : JSON.stringify(a), { status: 200 });
  };
  const logs = [];
  const feed = createPublishedListings({ siteUrl: SITE, fetch, now: () => t, log: (o) => logs.push(o) });
  assert.equal(await feed.refresh(), true);
  for (const reason of ['network', 'http_503', 'invalid', 'bad_json']) {
    t += REFRESH_MS;
    assert.equal(await feed.refresh(), false, reason);
    assert.equal(feed.current().get('BONA-005').price.amount, 7_150_000, `the last good catalogue stays after ${reason}`);
    assert.equal(logs.at(-1).evt, 'listings.published_failed');
    assert.equal(logs.at(-1).reason, reason);
  }
  assert.equal(logs.at(-1).failures, 4);
  assert.doesNotMatch(JSON.stringify(logs), /7150000|7,150,000|ECONNRESET/, 'counts and reasons only');
  // A failure is retried after RETRY_MS, not REFRESH_MS.
  const calls = i;
  t += RETRY_MS - 1;
  feed.current();
  assert.equal(i, calls);
  t += 1;
  feed.current();
  await feed.refresh();
  assert.equal(i, calls + 1);
  assert.equal(feed.current().get('BONA-005').price.amount, 7_200_000);
  assert.equal(feed.version(), 2);
  assert.equal(RETRY_MS, 60_000);
});

test('the feed gives up on a slow or oversized answer', async () => {
  const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
  const logs = [];
  const slow = createPublishedListings({ siteUrl: SITE, fetch: hang, timeoutMs: 20, log: (o) => logs.push(o) });
  assert.equal(await slow.refresh(), false);
  assert.equal(logs.at(-1).reason, 'timeout');
  assert.equal(FETCH_TIMEOUT_MS, 8_000);
  const big = createPublishedListings({ siteUrl: SITE, maxBytes: 100, log: (o) => logs.push(o), fetch: async () => new Response('x'.repeat(500), { status: 200 }) });
  assert.equal(await big.refresh(), false);
  assert.equal(logs.at(-1).reason, 'too_big');
  assert.ok(MAX_CATALOGUE_BYTES >= 4 * 1024 * 1024, 'the live catalogue is ~200 KB');
  const none = createPublishedListings({ siteUrl: 'not a url', fetch: async () => { throw new Error('never'); } });
  assert.equal(none.current(), null);
  assert.equal(await none.refresh(), false, 'no site URL: no catalogue, never a GET');
});

test('start(): a first GET now, then one every REFRESH_MS on an unref\'d timer; stop() clears it', async () => {
  const f = fakeFetch([catalogue([committed('BONA-001')])]);
  const feed = createPublishedListings({ siteUrl: SITE, fetch: f.fetch });
  const timers = [];
  feed.start({ every: (ms, fn) => { const h = { ms, fn, cleared: false }; timers.push(h); return h; }, clear: (h) => { h.cleared = true; } });
  await feed.refresh();
  assert.equal(f.calls.length, 1, 'start() made the first GET; refresh() joined it');
  assert.deepEqual(timers.map((h) => h.ms), [REFRESH_MS]);
  feed.start({ every: () => assert.fail('a second start starts nothing') });
  feed.stop();
  assert.equal(timers[0].cleared, true);
});

/* ---------------- the inventory serves what the site shows ---------------- */

function liveFeed(byIdCatalogue) {
  let version = 1;
  let map = byIdCatalogue ? parseCatalogue(byIdCatalogue) : null;
  return {
    current: () => map,
    version: () => version,
    publish(next) { map = parseCatalogue(next); version += 1; },
  };
}

test('BONA-005: bona-api quotes the SAR 7,150,000 the site shows, not the 6,700,000 in the committed file, in every tool shape', () => {
  const raw = [committed('BONA-005', { price: price(6_700_000) }), committed('BONA-010')];
  const feed = liveFeed(catalogue([committed('BONA-005', { price: price(7_150_000) }), committed('BONA-010', { status: 'reserved' })]));
  const inv = createInventory({ file: '/virtual.json', read: () => raw, published: feed });
  const l = inv.exact('BONA-005');
  assert.equal(l.price.amount, 7_150_000);
  assert.equal(inv.row(l).price_en, 'SAR 7,150,000');
  assert.equal(inv.row(l, { assistant: true }).price_ar, '7,150,000 ر.س');
  assert.equal(inv.card(inv.find('bona-005')).price.en, 'SAR 7,150,000');
  assert.equal(inv.details('BONA-010', 'en').status, 'reserved', 'listing_details carries the status the site shows');
  assert.deepEqual(inv.search({ maxPrice: '7m', includeSold: true }).map((x) => x.id), ['BONA-010'], 'price filters use the site price too (BONA-010 is reserved: only includeSold lists it)');
  assert.deepEqual(inv.search({ minPrice: '7.1m' }).map((x) => x.id), ['BONA-005']);
  assert.equal(inv.count(), 2);
});

// Codex review of PR #108, round 2: with no catalogue yet (the first start, no cache, the site not answered or not
// reachable) bona-api served the committed file, so a plot the deploy's sync had taken off the site for crossing the
// land cap was quoted again, exact pin and all. Until the site's catalogue arrives, the committed file is served WITHOUT
// its land: a plot is the one kind a TK change takes off the site, and only the site knows which plots it shows.
test('a listing the site does not list is not served; with no catalogue yet the committed file is served without its land', () => {
  const raw = [committed('BONA-005', { price: price(6_700_000) }), committed('BONA-055', { kind: 'land', type: 'land', price: price(48_000_000) }),
    committed('BONA-060', { kind: 'land', type: 'land', price: price(2_150_000) })];
  const feed = liveFeed(null);
  const inv = createInventory({ file: '/virtual.json', read: () => raw, published: feed });
  assert.equal(inv.exact('BONA-005').price.amount, 6_700_000, 'no catalogue yet: the committed house');
  assert.equal(inv.exact('BONA-055'), null, 'no catalogue yet: no plot, the site may have taken it off');
  assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005']);
  assert.deepEqual(inv.search({ kind: 'land' }).map((l) => l.id), []);
  assert.equal(inv.count(), 1);
  assert.equal(inv.all(), inv.all(), 'the same view while nothing changed');
  assert.equal(inv.ok(), true, 'ok() still speaks for the file');
  feed.publish(catalogue([committed('BONA-005', { price: price(7_150_000) }), committed('BONA-060', { kind: 'land', type: 'land', price: price(2_150_000) })]));
  assert.equal(inv.exact('BONA-055'), null, 'off the site, off bona-api');
  assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005', 'BONA-060'], 'a plot the site shows is served once the catalogue says so');
  assert.equal(inv.exact('BONA-005').price.amount, 7_150_000, 'a new catalogue applies on the next call');
  assert.equal(inv.ok(), true);
});

test('with a feed that has no catalogue, a plot is held back whether the GET is pending or failed; the restart cache lifts it at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-published-cache-'));
  try {
    const raw = [committed('BONA-005'), committed('BONA-060', { kind: 'land', type: 'land', price: price(2_150_000) })];
    let answer;
    const pending = new Promise((r) => { answer = r; });
    const slow = createPublishedListings({ siteUrl: SITE, cacheFile: path.join(dir, 'published-listings.json'),
      fetch: async () => { await pending; throw new Error('ECONNREFUSED'); } });
    const inv = createInventory({ file: '/virtual.json', read: () => raw, published: slow });
    assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005'], 'the first GET is in flight');
    answer();
    assert.equal(await slow.refresh(), false);
    assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005'], 'and it failed');
    const ok = createPublishedListings({ siteUrl: SITE, cacheFile: path.join(dir, 'published-listings.json'), fetch: fakeFetch([catalogue(raw)]).fetch });
    assert.equal(await ok.refresh(), true);
    const restarted = createPublishedListings({ siteUrl: SITE, cacheFile: path.join(dir, 'published-listings.json'), fetch: fakeFetch([new Error('down')]).fetch });
    const again = createInventory({ file: '/virtual.json', read: () => raw, published: restarted });
    assert.deepEqual(again.all().map((l) => l.id), ['BONA-005', 'BONA-060'], 'the cached catalogue lists the plot: served before any GET');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a new committed file and a new catalogue each re-apply; neither is applied twice', () => {
  let t = 0;
  let raw = [committed('BONA-005', { price: price(6_700_000) })];
  const feed = liveFeed(catalogue([committed('BONA-005', { price: price(7_150_000) })]));
  let reads = 0;
  const inv = createInventory({ file: '/virtual.json', reloadMs: 1000, now: () => t, read: () => { reads += 1; return raw; }, published: feed });
  const first = inv.all();
  assert.equal(inv.all(), first, 'the same view while nothing changed');
  raw = [committed('BONA-005', { price: price(6_700_000) }), committed('BONA-W026')];
  t += 1000;
  assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005'], 'BONA-W026 is committed but not on the site yet');
  assert.equal(reads, 2);
  feed.publish(catalogue([committed('BONA-005', { price: price(7_150_000) }), committed('BONA-W026')]));
  assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005', 'BONA-W026'], 'listed once the site shows it');
});

test('without a feed the inventory is exactly the committed file (the eval, the tests, BONA_PUBLISHED_LISTINGS=0)', () => {
  const inv = createInventory({ file: WORKTREE_LISTINGS });
  const file = JSON.parse(fs.readFileSync(WORKTREE_LISTINGS, 'utf8'));
  assert.deepEqual(inv.all(), file);
});

/* ---------------- the cache on disk (Codex review of PR #108) ---------------- */
// Without it, a restart while the site cannot be reached served the committed file again: a plot the deploy's sync had
// taken off the site for crossing the land cap was back in bona-api, exact pin and all, until a GET succeeded. The feed
// now keeps its last good catalogue in BONA_DATA and starts from it.

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bona-published-cache-'));

test('the feed keeps its last good catalogue on disk; after a restart it serves that one before any GET, and through a failed one', async () => {
  const dir = scratch();
  const cacheFile = path.join(dir, 'published-listings.json');
  try {
    const raw = [committed('BONA-005', { price: price(6_700_000) }), committed('BONA-055', { kind: 'land', type: 'land', price: price(48_000_000) })];
    const first = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([catalogue([committed('BONA-005', { price: price(7_150_000) })])]).fetch });
    assert.equal(await first.refresh(), true);
    const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    assert.equal(saved.version, 1);
    assert.deepEqual(saved.listings[0], { id: 'BONA-005', status: 'available', category: 'buy', type: 'villa', price: price(7_150_000) },
      'id, status, category, type and price only (the price rules need the category, the land cap the type)');
    assert.deepEqual(own(saved.listings), ['BONA-005']);
    assert.equal(saved.listings.length, MIN_LISTINGS);
    assert.deepEqual(fs.readdirSync(dir), ['published-listings.json'], 'no temp file left behind');

    // The restart: the site cannot be reached.
    const down = fakeFetch([new Error('ECONNREFUSED')]);
    const logs = [];
    const feed = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: down.fetch, log: (o) => logs.push(o) });
    assert.equal(feed.version(), 1);
    assert.deepEqual(logs, [{ level: 'info', evt: 'listings.published_cached', count: MIN_LISTINGS }]);
    const inv = createInventory({ file: '/virtual.json', read: () => raw, published: feed });
    assert.equal(inv.exact('BONA-055'), null, 'the plot the site took off stays off, before any GET has answered');
    assert.equal(inv.exact('BONA-005').price.amount, 7_150_000);
    assert.equal(await feed.refresh(), false);
    assert.equal(down.calls.length, 1, 'the first use still asks the site at once');
    assert.equal(logs.at(-1).serving, 'last_catalogue');
    assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005'], 'and a failed GET keeps it');

    // A new catalogue replaces the file; the same one again rewrites it too, with the time of that GET (round 5, below).
    const up = fakeFetch([catalogue([committed('BONA-005', { price: price(7_200_000) })])]);
    const again = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: up.fetch });
    await again.refresh();
    assert.equal(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).listings[0].price.amount, 7_200_000);
    fs.utimesSync(cacheFile, new Date(0), new Date(0));
    await createPublishedListings({ siteUrl: SITE, cacheFile, fetch: up.fetch }).refresh();
    assert.ok(fs.statSync(cacheFile).mtimeMs > 0, 'the same content, confirmed again: written again with the new time');
    assert.equal(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).listings[0].price.amount, 7_200_000);
    assert.deepEqual(fs.readdirSync(dir), ['published-listings.json'], 'no temp file left behind');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, fix round after 4b72bf5 (finding 2), Codex's case: a refresh whose catalogue lists the plot as
// BONA-046-TYPO (or gives a listing the type "unlisted") was a good one, so bona-api stopped serving BONA-046, its
// confirmed quote replaced, and the cache kept it through a restart. Such a catalogue is now a failed refresh.
test('a catalogue with an id or a type the site does not build is a failed refresh: the last good one stays, on disk too', async () => {
  const dir = scratch();
  const cacheFile = path.join(dir, 'published-listings.json');
  try {
    const plot = (id) => committed(id, { kind: 'land', type: 'land', price: price(9_000_000), map: { lat: 21.5, lng: 39.1 }, mapPrecision: 'exact' });
    const raw = [plot('BONA-046'), committed('BONA-005', { price: price(6_700_000) })];
    const good = catalogue([plot('BONA-046'), committed('BONA-005', { price: price(7_150_000) })]);
    for (const bad of [catalogue([plot('BONA-046-TYPO'), committed('BONA-005', { price: price(7_150_000) })]),
      catalogue([plot('BONA-046'), committed('BONA-005', { type: 'unlisted', price: price(1_000_000) })])]) {
      fs.rmSync(cacheFile, { force: true });
      const logs = [];
      const feed = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([good, bad]).fetch, log: (o) => logs.push(o) });
      const inv = createInventory({ file: '/virtual.json', read: () => raw, published: feed });
      assert.equal(await feed.refresh(), true);
      assert.equal(await feed.refresh(), false, 'the second catalogue is refused whole');
      assert.equal(logs.at(-1).reason, 'invalid');
      assert.deepEqual(inv.all().map((l) => [l.id, l.price.amount]), [['BONA-046', 9_000_000], ['BONA-005', 7_150_000]], 'the last good catalogue is served');
      const restarted = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([new Error('down')]).fetch });
      assert.deepEqual(own(restarted.current()), ['BONA-046', 'BONA-005'], 'and the cache still holds it after a restart');
      assert.equal(restarted.current().get('BONA-005').price.amount, 7_150_000);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Fix round after 3c72509 (Codex finding 2, Claude must-fix 2), the reviewers' case: parseCatalogue took 1 to 5,000
// listings, so a refresh whose catalogue listed one listing was a good one: bona-api served 1 of its 55 listings, and the
// cache kept that through a restart. The site builds 24 to 80 listings (validate.mjs), and its catalogue lists every one,
// so a catalogue of fewer or more is a failed refresh now: the last good one stays, in memory, on disk and after a restart.
test('a catalogue of fewer listings than the site builds, or more, is a failed refresh: the last good one stays, on disk too', async () => {
  const raw = Array.from({ length: 55 }, (_, i) => committed(`BONA-${String(i + 1).padStart(3, '0')}`, { price: price(1_000_000 + i) }));
  const good = catalogue(raw);
  assert.equal(good.listings.length, 55);
  const extra = Array.from({ length: 26 }, (_, i) => committed(`BONA-${String(i + 101).padStart(3, '0')}`));
  for (const [why, next] of [['one listing', catalogue([raw[4]]).listings.slice(0, 1)], ['23 listings', good.listings.slice(0, 23)],
    ['81 listings', catalogue([...raw, ...extra]).listings]]) {
    const dir = scratch();
    try {
      const cacheFile = path.join(dir, 'published-listings.json');
      let t = 9_000_000;
      const logs = [];
      const feed = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([good, { ...good, listings: next }]).fetch, now: () => t, log: (o) => logs.push(o) });
      const inv = createInventory({ file: '/virtual.json', read: () => raw, published: feed });
      assert.equal(await feed.refresh(), true, why);
      assert.equal(inv.count(), 55, why);
      t += REFRESH_MS;
      assert.equal(await feed.refresh(), false, `${why}: not a good refresh`);
      assert.deepEqual([logs.at(-1).evt, logs.at(-1).reason], ['listings.published_failed', 'invalid'], why);
      assert.equal(feed.version(), 1, why);
      assert.equal(inv.count(), 55, `${why}: bona-api still serves the 55 listings the site confirmed`);
      assert.equal(inv.exact('BONA-005').price.amount, 1_000_004, why);
      assert.equal(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).listings.length, 55, `${why}: the cache too`);
      const restarted = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([new Error('down')]).fetch, now: () => t });
      assert.equal(createInventory({ file: '/virtual.json', read: () => raw, published: restarted }).count(), 55, `${why}: and after a restart`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('a cache it cannot vouch for is ignored (the committed file until a GET succeeds); a cache that cannot be written is logged, never thrown', async () => {
  const dir = scratch();
  try {
    const cacheFile = path.join(dir, 'published-listings.json');
    const quiet = [];
    assert.equal(createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([new Error('x')]).fetch, log: (o) => quiet.push(o) }).current(), null);
    assert.deepEqual(quiet.filter((o) => o.evt !== 'listings.published_failed'), [], 'no cache yet is not worth a line');
    for (const [body, reason] of [['not json', 'bad_json'], [JSON.stringify({ version: 2, listings: [] }), 'invalid'], [cacheOf([{ id: 'BONA-001', status: 'gone' }]), 'invalid'],
      // A cache written before the category and the type were kept: the price rules cannot be checked, so it is not read.
      [cacheOf([{ id: 'BONA-001', status: 'available', price: price(1_000_000) }], new Date().toISOString()), 'invalid'],
      // Fix round after 3c72509 (Codex finding 2): a cache of fewer listings than the site builds is not read back either.
      [JSON.stringify({ version: 1, savedAt: new Date().toISOString(), listings: [{ id: 'BONA-001', status: 'available', category: 'buy', type: 'villa', price: price(1_000_000) }] }), 'invalid']]) {
      fs.writeFileSync(cacheFile, body);
      const logs = [];
      const feed = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([new Error('x')]).fetch, log: (o) => logs.push(o) });
      assert.equal(feed.version(), 0, reason);
      assert.equal(feed.current(), null, `${reason}: the committed file, as with no catalogue`);
      assert.deepEqual(logs[0], { level: 'warn', evt: 'listings.published_cache_failed', reason }, reason);
    }
    const logs = [];
    const unwritable = createPublishedListings({ siteUrl: SITE, cacheFile: path.join(dir, 'missing-dir', 'published-listings.json'),
      fetch: fakeFetch([catalogue([committed('BONA-005')])]).fetch, log: (o) => logs.push(o) });
    assert.equal(await unwritable.refresh(), true, 'the catalogue is still used');
    assert.equal(unwritable.current().size, MIN_LISTINGS);
    assert.deepEqual(logs.map((o) => [o.evt, o.reason]), [['listings.published', undefined], ['listings.published_cache_failed', 'write']]);
    assert.equal(createPublishedListings({ siteUrl: SITE }).cacheFile, null, 'no cache unless asked for');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, fix round after f99b9b2 (finding 3): a catalogue listing without a `price` key was read as null
// (l.price ?? null), so it replaced a confirmed SAR 7,150,000 quote with "Price on request", and the refresh counted as a
// good one. The site always writes the key (publicListing(): `p.price ?? null`; validate.mjs needs a price object), and so
// does the cache, so a listing without it is a catalogue bona-api cannot vouch for: a failed refresh, and the last good
// quote stays.
test('a catalogue listing without a price field is a failed refresh: the last good quote stays, in memory and on disk', async () => {
  const dir = scratch();
  try {
    const cacheFile = path.join(dir, 'published-listings.json');
    let t = 9_000_000;
    const good = catalogue([committed('BONA-005', { price: price(7_150_000) }), committed('BONA-006', { price: price(null, { onRequest: true }) })]);
    const noPrice = structuredClone(good);
    delete noPrice.listings[0].price;
    assert.throws(() => parseCatalogue(noPrice), /catalogue: BONA-005 has no price field$/);
    assert.equal(parseCatalogue(good).get('BONA-006').price.onRequest, true, 'the site says "on request" with the flag, amount null');
    const logs = [];
    const feed = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([good, noPrice]).fetch, now: () => t, log: (o) => logs.push(o) });
    assert.equal(await feed.refresh(), true);
    t += REFRESH_MS;
    assert.equal(await feed.refresh(), false, 'not a good refresh');
    assert.deepEqual([logs.at(-1).evt, logs.at(-1).reason], ['listings.published_failed', 'invalid']);
    assert.deepEqual(feed.current().get('BONA-005'), { status: 'available', category: 'buy', type: 'villa', price: price(7_150_000) }, 'the confirmed quote stays');
    assert.equal(feed.version(), 1);
    const inv = createInventory({ file: '/virtual.json', read: () => [committed('BONA-005', { price: price(6_700_000) })], published: feed });
    assert.equal(inv.exact('BONA-005').price.amount, 7_150_000, 'bona-api quotes the SAR 7,150,000 the site confirmed');
    assert.equal(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).listings[0].price.amount, 7_150_000, 'the cache keeps it too');
    // A cache whose listing has no price field is not read back either.
    fs.writeFileSync(cacheFile, cacheOf([{ id: 'BONA-005', status: 'available', category: 'buy', type: 'villa' }], new Date(t).toISOString()));
    const restarted = [];
    const again = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([new Error('x')]).fetch, now: () => t, log: (o) => restarted.push(o) });
    assert.equal(again.version(), 0);
    assert.deepEqual(restarted[0], { level: 'warn', evt: 'listings.published_cache_failed', reason: 'invalid' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, fix round after 500a6c0 (finding 3): a catalogue price with its `amount` deleted and
// onRequest:false passed checkPrice (a missing amount counted as null), so a confirmed SAR 7,150,000 quote became
// "Price on request", the refresh counted as good, and the disk cache kept it after a restart. The bar is the site's own
// validator: an amount is a number or null, and a number > 0 unless the price is on request.
test('a catalogue price with no amount that is not on request is a failed refresh: the last good quote stays, and a restart keeps it', async () => {
  const dir = scratch();
  try {
    const cacheFile = path.join(dir, 'published-listings.json');
    let t = 9_000_000;
    const good = catalogue([committed('BONA-005', { price: price(7_150_000) })]);
    const noAmount = structuredClone(good);
    delete noAmount.listings[0].price.amount;
    assert.equal(noAmount.listings[0].price.onRequest, false);
    assert.throws(() => parseCatalogue(noAmount), /catalogue: BONA-005 price amount$/);
    const logs = [];
    const feed = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([good, noAmount]).fetch, now: () => t, log: (o) => logs.push(o) });
    assert.equal(await feed.refresh(), true);
    t += REFRESH_MS;
    assert.equal(await feed.refresh(), false, 'not a good refresh');
    assert.deepEqual([logs.at(-1).evt, logs.at(-1).reason], ['listings.published_failed', 'invalid']);
    assert.deepEqual(feed.current().get('BONA-005'), { status: 'available', category: 'buy', type: 'villa', price: price(7_150_000) }, 'the confirmed quote stays');
    const raw = [committed('BONA-005', { price: price(6_700_000) })];
    assert.equal(createInventory({ file: '/virtual.json', read: () => raw, published: feed }).exact('BONA-005').price.amount, 7_150_000);
    // After a restart the cache gives the same quote, and a cache holding the bad price is not read back.
    const restarted = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([new Error('x')]).fetch, now: () => t });
    assert.deepEqual(restarted.current().get('BONA-005'), { status: 'available', category: 'buy', type: 'villa', price: price(7_150_000) }, 'the cache kept the confirmed quote');
    fs.writeFileSync(cacheFile, cacheOf([{ id: 'BONA-005', status: 'available', category: 'buy', type: 'villa', price: noAmount.listings[0].price }], new Date(t).toISOString()));
    const logs2 = [];
    const again = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([new Error('x')]).fetch, now: () => t, log: (o) => logs2.push(o) });
    assert.equal(again.version(), 0);
    assert.deepEqual(logs2[0], { level: 'warn', evt: 'listings.published_cache_failed', reason: 'invalid' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, fix round after ac562cc (finding 4): a refresh whose price had only `onRequest: true` removed,
// with the amount the site hides still stored, turned bona-api's "Price on request" into "SAR 7,150,000", and the cache
// kept it across a restart. validate.mjs needs the flag as a Boolean, so such a catalogue is a failed refresh now.
test('a catalogue price without its onRequest flag is a failed refresh: "on request" stays, in memory, on disk and after a restart', async () => {
  const dir = scratch();
  try {
    const cacheFile = path.join(dir, 'published-listings.json');
    let t = 9_000_000;
    const good = catalogue([committed('BONA-006', { price: price(7_150_000, { onRequest: true }) })]);
    const noFlag = structuredClone(good);
    delete noFlag.listings[0].price.onRequest;
    assert.throws(() => parseCatalogue(noFlag), /catalogue: BONA-006 price flags$/);
    const logs = [];
    const feed = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([good, noFlag]).fetch, now: () => t, log: (o) => logs.push(o) });
    assert.equal(await feed.refresh(), true);
    t += REFRESH_MS;
    assert.equal(await feed.refresh(), false, 'not a good refresh');
    assert.deepEqual([logs.at(-1).evt, logs.at(-1).reason], ['listings.published_failed', 'invalid']);
    assert.equal(feed.current().get('BONA-006').price.onRequest, true, 'still on request');
    const inv = createInventory({ file: '/virtual.json', read: () => [committed('BONA-006', { price: price(7_150_000, { onRequest: true }) })], published: feed });
    assert.equal(inv.exact('BONA-006').price.onRequest, true, 'bona-api says "on request", as the site does');
    assert.equal(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).listings[0].price.onRequest, true, 'the cache keeps it too');
    const restarted = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([new Error('x')]).fetch, now: () => t });
    assert.equal(restarted.current().get('BONA-006').price.onRequest, true, 'after a restart too');
    // A cache holding the price without its flag is not read back.
    fs.writeFileSync(cacheFile, cacheOf([{ id: 'BONA-006', status: 'available', category: 'buy', type: 'villa', price: noFlag.listings[0].price }], new Date(t).toISOString()));
    const logs2 = [];
    const again = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([new Error('x')]).fetch, now: () => t, log: (o) => logs2.push(o) });
    assert.equal(again.version(), 0);
    assert.deepEqual(logs2[0], { level: 'warn', evt: 'listings.published_cache_failed', reason: 'invalid' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, fix round after 90355da (findings 2 and 3): a catalogue the site cannot build was a good
// refresh, cached on disk and served: a currency validate.mjs refuses ("ZZZ"), a period on a sale, a Sakani price above
// the asking price, and a plot at EUR 13m (SAR 52.65m eq., over the land cap) with its committed pin. Each is a failed
// refresh now: the last good catalogue stays, in memory and on disk, until a GET answers with one the site can build (or,
// MAX_AGE_MS without one, its plots are held back, as for any failed refresh).
test('a catalogue the site cannot build is a failed refresh: the last good quote stays, in memory, on disk and after a restart', async () => {
  const plot = committed('BONA-046', { kind: 'land', type: 'land', price: price(40_000_000), map: { lat: 21.5, lng: 39.1 }, mapPrecision: 'exact' });
  const good = catalogue([committed('BONA-005', { price: price(7_150_000) }), plot]);
  const raw = [committed('BONA-005', { price: price(6_700_000) }), plot];
  const edit = (fn) => { const c = structuredClone(good); fn(c.listings); return c; };
  for (const [why, next] of [
    ['a currency validate.mjs refuses', edit((l) => { l[0].price.currency = 'ZZZ'; })],
    ['a period on a sale', edit((l) => { l[0].price.period = 'month'; })],
    ['a Sakani price above the asking price', edit((l) => { l[0].price.subsidisedAmount = 9_000_000; })],
    ['a plot at EUR 13m', edit((l) => { l[1].price = price(13_000_000, { currency: 'EUR' }); })],
  ]) {
    const dir = scratch();
    try {
      const cacheFile = path.join(dir, 'published-listings.json');
      let t = 9_000_000;
      const logs = [];
      const feed = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([good, next]).fetch, now: () => t, log: (o) => logs.push(o) });
      assert.equal(await feed.refresh(), true, why);
      t += REFRESH_MS;
      assert.equal(await feed.refresh(), false, `${why}: not a good refresh`);
      assert.deepEqual([logs.at(-1).evt, logs.at(-1).reason], ['listings.published_failed', 'invalid'], why);
      assert.equal(feed.version(), 1, why);
      const inv = createInventory({ file: '/virtual.json', read: () => raw, published: feed });
      assert.deepEqual(inv.exact('BONA-005').price, price(7_150_000), `${why}: the confirmed quote stays`);
      assert.deepEqual(inv.exact('BONA-046').price, price(40_000_000), `${why}: the plot at the price the site confirmed`);
      const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')).listings;
      assert.deepEqual(cached.filter((l) => !isFiller(l.id)).map((l) => [l.id, l.price.amount, l.price.currency]), [['BONA-005', 7_150_000, 'SAR'], ['BONA-046', 40_000_000, 'SAR']], `${why}: the cache too`);
      // A cache holding that catalogue is not read back after a restart.
      fs.writeFileSync(cacheFile, JSON.stringify({ version: 1, savedAt: new Date(t).toISOString(),
        listings: next.listings.map((l) => ({ id: l.id, status: l.status, category: l.category, type: l.type, price: l.price })) }));
      const logs2 = [];
      const again = createPublishedListings({ siteUrl: SITE, cacheFile, fetch: fakeFetch([new Error('x')]).fetch, now: () => t, log: (o) => logs2.push(o) });
      assert.equal(again.version(), 0, why);
      assert.deepEqual(logs2[0], { level: 'warn', evt: 'listings.published_cache_failed', reason: 'invalid' }, why);
      assert.equal(createInventory({ file: '/virtual.json', read: () => raw, published: again }).exact('BONA-046'), null, `${why}: no catalogue: no plot`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

/* ---------------- a catalogue the site has not confirmed lately (Codex review of PR #108, round 3) ---------------- */
// The last good catalogue never aged: when the GETs kept failing after a deploy had taken a plot off the site, bona-api
// went on quoting the plot, exact pin and all, for as long as the site could not be reached. A catalogue no GET has
// confirmed for MAX_AGE_MS is now served without its plots (as with no catalogue at all); houses and apartments keep its
// prices. The next GET that answers lifts it. A cache read back after a restart counts from its savedAt: every GET that
// answers with a good catalogue writes the cache with its time (round 5, below), so savedAt is the last confirmation.

test('a catalogue no GET has confirmed for MAX_AGE_MS: its plots are held back until the site answers again', async () => {
  let t = 10_000_000;
  let down = false;
  const site = catalogue([committed('BONA-005', { price: price(7_150_000) }), committed('BONA-060', { kind: 'land', type: 'land', price: price(2_150_000) })]);
  const fetch = async () => { if (down) throw new Error('ECONNREFUSED'); return new Response(JSON.stringify(site), { status: 200 }); };
  const logs = [];
  const feed = createPublishedListings({ siteUrl: SITE, fetch, now: () => t, log: (o) => logs.push(o) });
  const raw = [committed('BONA-005', { price: price(6_700_000) }), committed('BONA-060', { kind: 'land', type: 'land', price: price(2_150_000) })];
  const inv = createInventory({ file: '/virtual.json', read: () => raw, published: feed });
  assert.equal(await feed.refresh(), true);
  assert.equal(feed.stale(), false);
  assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005', 'BONA-060']);

  down = true;
  t += MAX_AGE_MS - 1;
  inv.all();
  assert.equal(await feed.refresh(), false);
  assert.equal(logs.at(-1).serving, 'last_catalogue');
  assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005', 'BONA-060'], 'not yet MAX_AGE_MS since the site last answered');
  t += 1;
  assert.equal(feed.stale(), true);
  assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005'], 'the plot is held back: the site may have taken it off since');
  assert.equal(inv.exact('BONA-060'), null);
  assert.deepEqual(inv.search({ kind: 'land' }).map((l) => l.id), []);
  assert.equal(inv.exact('BONA-005').price.amount, 7_150_000, 'a house keeps the last price the site showed');
  await feed.refresh();
  assert.equal(logs.at(-1).serving, 'last_catalogue_without_land');

  down = false;
  t += RETRY_MS;
  assert.equal(await feed.refresh(), true);
  assert.equal(feed.stale(), false);
  assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005', 'BONA-060'], 'the site answered: the plot it lists is back');
  assert.equal(feed.version(), 1, 'the same content: no new version, only a fresh confirmation');
  assert.equal(MAX_AGE_MS, 30 * 60_000);
});

// Fix round after 44a1881 (Codex finding 2, Claude must-fix): the stale view held a plot back by the committed type
// only. A listing the catalogue lists as land (SAR 49,000,000, under the cap) and the committed file as a villa (a newer
// commit, or a type change the site has not been rebuilt from) was still served at 49m, in search and by its id, after
// the catalogue went stale; the site may have taken that plot off since. Fix round after 278bf0b (Codex item 1): it was
// still served while the catalogue was fresh, so applyPublished now holds back any listing the two give different types,
// fresh or stale (the test above); a stale catalogue then holds back the plots both sides call land, and keeps the rest.
test('a listing the committed file and the catalogue type differently is held back fresh and stale; a stale catalogue holds back its plots, in memory and after a restart', async () => {
  let t = 10_000_000;
  let down = false;
  const site = catalogue([
    committed('BONA-001', { kind: 'land', type: 'land', price: price(49_000_000) }),
    committed('BONA-002', { price: price(3_000_000) }),
    committed('BONA-003', { kind: 'land', type: 'land', price: price(9_500_000) }),
    committed('BONA-005', { price: price(7_150_000) }),
  ]);
  const raw = [
    committed('BONA-001', { price: price(6_000_000) }),
    committed('BONA-002', { kind: 'land', type: 'land', price: price(3_000_000) }),
    committed('BONA-003', { kind: 'land', type: 'land', price: price(9_000_000) }),
    committed('BONA-005', { price: price(6_700_000) }),
  ];
  const fetch = async () => { if (down) throw new Error('ECONNREFUSED'); return new Response(JSON.stringify(site), { status: 200 }); };
  const feed = createPublishedListings({ siteUrl: SITE, fetch, now: () => t });
  const inv = createInventory({ file: '/virtual.json', read: () => raw, published: feed });
  assert.equal(await feed.refresh(), true);
  assert.equal(feed.stale(), false);
  assert.deepEqual(inv.all().map((l) => l.id), ['BONA-003', 'BONA-005'], 'fresh: what the site lists, without the two the sides type differently');
  assert.equal(inv.exact('BONA-001'), null, 'fresh: the catalogue calls it land, the file a villa: no villa at 49m');
  assert.equal(inv.find('BONA-001'), null);
  assert.equal(inv.exact('BONA-002'), null, 'fresh: the file calls it land, the catalogue a villa');
  assert.deepEqual(inv.search({ kind: 'house' }).map((l) => l.id), ['BONA-005']);
  assert.equal(inv.exact('BONA-003').price.amount, 9_500_000, 'fresh: a plot both call land, at the price the site shows');

  down = true;
  t += MAX_AGE_MS;
  assert.equal(feed.stale(), true);
  assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005'], 'stale: the plot is held back too');
  assert.equal(inv.exact('BONA-001'), null);
  assert.equal(inv.exact('BONA-003'), null, 'stale: no quote for the plot, no pin');
  assert.deepEqual(inv.search({}).map((l) => l.id), ['BONA-005'], 'nor listed by a search');
  assert.deepEqual(inv.search({ kind: 'land' }).map((l) => l.id), []);
  assert.equal(inv.exact('BONA-005').price.amount, 7_150_000, 'a house both call a house keeps the last price the site showed');

  down = false;
  t += RETRY_MS;
  assert.equal(await feed.refresh(), true);
  assert.deepEqual(inv.all().map((l) => l.id), ['BONA-003', 'BONA-005'], 'the site answered: the plot is back; the two typed differently stay off');

  // The same after a restart from a cache no GET has confirmed for MAX_AGE_MS.
  const dir = scratch();
  const cacheFile = path.join(dir, 'published-listings.json');
  try {
    const t0 = Date.parse('2026-12-05T12:00:00Z');
    fs.writeFileSync(cacheFile, cacheOf(site.listings.filter((l) => !isFiller(l.id))
      .map((l) => ({ id: l.id, status: l.status, category: l.category, type: l.type, price: l.price })), new Date(t0).toISOString()));
    const old = createPublishedListings({ siteUrl: SITE, cacheFile, now: () => t0 + MAX_AGE_MS, fetch: fakeFetch([new Error('down')]).fetch });
    assert.equal(old.version(), 1);
    assert.equal(old.stale(), true);
    const restarted = createInventory({ file: '/virtual.json', read: () => raw, published: old });
    assert.deepEqual(restarted.all().map((l) => l.id), ['BONA-005']);
    assert.equal(restarted.exact('BONA-001'), null);
    assert.equal(restarted.exact('BONA-003'), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a cache older than MAX_AGE_MS after a restart serves its houses but holds back its plots until a GET answers', async () => {
  const dir = scratch();
  const cacheFile = path.join(dir, 'published-listings.json');
  try {
    const t0 = Date.parse('2026-12-05T12:00:00Z');
    const site = catalogue([committed('BONA-005', { price: price(7_150_000) }), committed('BONA-060', { kind: 'land', type: 'land', price: price(2_150_000) })]);
    assert.equal(await createPublishedListings({ siteUrl: SITE, cacheFile, now: () => t0, fetch: fakeFetch([site]).fetch }).refresh(), true);
    assert.equal(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).savedAt, '2026-12-05T12:00:00.000Z');
    const raw = [committed('BONA-005', { price: price(6_700_000) }), committed('BONA-060', { kind: 'land', type: 'land', price: price(2_150_000) })];

    const recent = createPublishedListings({ siteUrl: SITE, cacheFile, now: () => t0 + MAX_AGE_MS - 1, fetch: fakeFetch([new Error('down')]).fetch });
    assert.equal(recent.stale(), false);
    assert.deepEqual(createInventory({ file: '/virtual.json', read: () => raw, published: recent }).all().map((l) => l.id), ['BONA-005', 'BONA-060']);

    let t = t0 + MAX_AGE_MS;
    const up = { ok: false };
    const old = createPublishedListings({ siteUrl: SITE, cacheFile, now: () => t,
      fetch: async () => { if (!up.ok) throw new Error('down'); return new Response(JSON.stringify(site), { status: 200 }); } });
    assert.equal(old.stale(), true);
    const inv = createInventory({ file: '/virtual.json', read: () => raw, published: old });
    assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005'], 'the plot is held back before any GET');
    assert.equal(inv.exact('BONA-005').price.amount, 7_150_000);
    assert.equal(await old.refresh(), false);
    assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005'], 'and through a failed one');
    up.ok = true;
    t += RETRY_MS;
    assert.equal(await old.refresh(), true);
    assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005', 'BONA-060'], 'a GET that answers lifts it');

    for (const savedAt of [undefined, 'yesterday', new Date(t0 + 60 * 60_000).toISOString()]) {
      fs.writeFileSync(cacheFile, cacheOf([{ id: 'BONA-060', status: 'available', category: 'buy', type: 'land', price: price(2_150_000) }], savedAt));
      const feed = createPublishedListings({ siteUrl: SITE, cacheFile, now: () => t0, fetch: fakeFetch([new Error('down')]).fetch });
      assert.equal(feed.version(), 1, String(savedAt));
      assert.equal(feed.stale(), true, `a savedAt of ${savedAt} is not a confirmation time`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, round 5: a GET that confirmed the same catalogue moved the confirmation time in memory only;
// the cache kept the time its content was first seen. A restart, then one 503, held the plots back although the site had
// confirmed them a minute before the restart.
test('after a restart the cache counts from the last GET that confirmed it, not from when its content was first seen', async () => {
  const dir = scratch();
  const cacheFile = path.join(dir, 'published-listings.json');
  try {
    const t0 = Date.parse('2026-12-05T12:00:00Z');
    let t = t0;
    const site = catalogue([committed('BONA-005', { price: price(7_150_000) }), committed('BONA-060', { kind: 'land', type: 'land', price: price(2_150_000) })]);
    const raw = [committed('BONA-005', { price: price(6_700_000) }), committed('BONA-060', { kind: 'land', type: 'land', price: price(2_150_000) })];
    const before = createPublishedListings({ siteUrl: SITE, cacheFile, now: () => t, fetch: fakeFetch([site]).fetch });
    assert.equal(await before.refresh(), true);
    t = t0 + MAX_AGE_MS - 60_000;
    assert.equal(await before.refresh(), true, 'the same catalogue, confirmed again 29 minutes later');
    assert.equal(before.version(), 1, 'the same content: no new version');
    assert.equal(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).savedAt, new Date(t).toISOString(), 'the cache carries that confirmation');

    t += 2 * 60_000; // the restart, a minute after the 30 minutes from the first GET; the site answers 503
    const down = fakeFetch([{ status: 503 }]);
    const restarted = createPublishedListings({ siteUrl: SITE, cacheFile, now: () => t, fetch: down.fetch });
    const inv = createInventory({ file: '/virtual.json', read: () => raw, published: restarted });
    assert.equal(restarted.stale(), false, 'confirmed 2 minutes ago');
    assert.equal(await restarted.refresh(), false);
    assert.equal(down.calls.length, 1);
    assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005', 'BONA-060'], 'the plot the site confirmed 2 minutes ago is served');
    t = t0 + 2 * MAX_AGE_MS - 60_000; // 30 minutes after that confirmation
    assert.equal(restarted.stale(), true);
    assert.deepEqual(inv.all().map((l) => l.id), ['BONA-005'], 'and held back MAX_AGE_MS after it, as before');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/* ---------------- config + wiring ---------------- */

test('BONA_PUBLISHED_LISTINGS: on in production (the VPS unit sets NODE_ENV=production), off elsewhere, 0/1 override', () => {
  const on = (env) => loadConfig({ env, ids: {} }).publishedListings;
  assert.equal(on({}), false, 'tests and the eval never reach the network');
  assert.equal(on({ NODE_ENV: 'production' }), true);
  assert.equal(on({ NODE_ENV: 'production', BONA_PUBLISHED_LISTINGS: '0' }), false, 'the kill switch');
  assert.equal(on({ BONA_PUBLISHED_LISTINGS: '1' }), true);
});

test('createApp: the inventory reads through the feed when the config turns it on, and not otherwise', async () => {
  const raw = [committed('BONA-005', { price: price(6_700_000) })];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-published-'));
  const file = path.join(dir, 'listings.json');
  fs.writeFileSync(file, JSON.stringify(raw));
  const feed = liveFeed(catalogue([committed('BONA-005', { price: price(7_150_000) })]));
  const config = {
    port: 0, host: '127.0.0.1', siteUrl: SITE, publicApi: 'https://api.example.com', dataDir: dir, inventoryFile: file,
    origins: [SITE], maxBodyBytes: 16 * 1024, env: {}, retellMock: true, chatRatePerMin: 30, tokenRatePerMin: 6,
    toolRatePerMin: 600, toolAuthFailRatePerMin: 10, maxChatsPerDay: 300, maxCallsPerDay: 60, maxTurnsPerSession: 40, trustedProxies: [],
  };
  const apps = [];
  try {
    const on = createApp({ config: { ...config, publishedListings: true }, publishedListings: feed, sendWhatsApp: async () => ({ ok: true }), log: () => {} });
    apps.push(on);
    assert.equal(on.publishedListings, feed);
    assert.equal(on.inventory.exact('BONA-005').price.amount, 7_150_000);
    const own = createApp({ config: { ...config, dataDir: fs.mkdtempSync(path.join(dir, 'own-')), publishedListings: true }, sendWhatsApp: async () => ({ ok: true }), log: () => {} });
    apps.push(own);
    assert.equal(own.publishedListings.cacheFile, path.join(own.cfg.dataDir, 'published-listings.json'), 'its own feed keeps the cache in BONA_DATA');
    const off = createApp({ config: { ...config, dataDir: fs.mkdtempSync(path.join(dir, 'off-')), publishedListings: false }, sendWhatsApp: async () => ({ ok: true }), log: () => {} });
    apps.push(off);
    assert.equal(off.publishedListings, null);
    assert.equal(off.inventory.exact('BONA-005').price.amount, 6_700_000);
  } finally {
    for (const app of apps) {
      await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
      await new Promise((r) => app.server.close(r));
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
