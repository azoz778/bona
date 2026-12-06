// services/api/lib/published-listings.mjs checks the site's catalogue with copies of the site's own price rules
// (validate.mjs CURRENCY, CATEGORY and TYPE, rules.mjs LISTING_ID_RE, SAR_RATE, LAND_PRICE_CAP, isLandKind, isLandPublic
// and subsidisedPriceProblems): the VPS runs bona-api from a sparse checkout (services + src/data) with no scripts/, so it
// cannot import them. Codex review of PR #108, fix round after 90355da (findings 2 and 3): the copy was looser than
// validate.mjs (any three capitals as a currency, a period on a sale, a Sakani price above the asking price, no land
// cap), so a catalogue the site cannot build was a good refresh. This test holds each copy to its original, so a change
// to the site's rules that bona-api does not follow fails here (npm test runs in the full checkout: CI, the PC). Fix round
// after 3c72509 (Codex finding 2, Claude must-fix 2): the listing count too (validate.mjs: 24 to 80).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as rules from '../curate/rules.mjs';
import * as api from '../../services/api/lib/published-listings.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const VALIDATE = fs.readFileSync(path.join(ROOT, 'scripts/curate/validate.mjs'), 'utf8');
/** A `const NAME = new Set([...])` of validate.mjs, as written there. */
function validateSet(name) {
  const m = VALIDATE.match(new RegExp(`^const ${name} = new Set\\((\\[[^\\]]*\\])\\);$`, 'm'));
  assert.ok(m, `validate.mjs declares ${name} as a Set of literals`);
  return JSON.parse(m[1].replace(/'/g, '"'));
}

/** validate.mjs's listing count, as written there: [the fewest, the most]. */
function validateCount() {
  const m = VALIDATE.match(/^if \(data\.length < (\d+) \|\| data\.length > (\d+)\) err\('file', `expected \d+–\d+ listings, got \$\{data\.length\}`\);$/m);
  assert.ok(m, 'validate.mjs checks the listing count with literals');
  return [Number(m[1]), Number(m[2])];
}
/**
 * The other listings of a catalogue that tests one listing: houses the site builds, BONA-W9####, so that the catalogue
 * has as many listings as validate.mjs lets the site build and the one listing is the only thing under test.
 */
const others = (n = api.MIN_LISTINGS - 1) => Array.from({ length: n }, (_, i) => ({ id: `BONA-W9${String(i).padStart(4, '0')}`, status: 'available',
  category: 'buy', type: 'villa', price: { amount: 1_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }));

test('the copies in bona-api are the site\'s: currencies, categories, SAR rates, the land cap', () => {
  assert.deepEqual([...api.CURRENCIES].sort(), validateSet('CURRENCY').sort(), 'validate.mjs CURRENCY');
  assert.deepEqual([...api.CATEGORIES].sort(), validateSet('CATEGORY').sort(), 'validate.mjs CATEGORY');
  assert.deepEqual(validateSet('PERIOD'), [null, 'year', 'month'], 'validate.mjs PERIOD: null or a rent\'s period, as checkPrice reads it');
  assert.deepEqual(validateSet('STATUS').sort(), ['available', 'reserved', 'sold'], 'validate.mjs STATUS');
  // Codex review of PR #108, fix round after 4b72bf5 (finding 2): the id and type rules too.
  assert.deepEqual([...api.TYPES].sort(), validateSet('TYPE').sort(), 'validate.mjs TYPE');
  assert.equal(api.LISTING_ID_RE.source, rules.LISTING_ID_RE.source, 'rules.mjs LISTING_ID_RE');
  assert.equal(api.LISTING_ID_RE.flags, rules.LISTING_ID_RE.flags);
  assert.deepEqual(api.SAR_RATE, rules.SAR_RATE, 'rules.mjs SAR_RATE');
  assert.equal(api.LAND_PRICE_CAP, rules.LAND_PRICE_CAP, 'rules.mjs LAND_PRICE_CAP');
  // Fix round after 3c72509 (Codex finding 2, Claude must-fix 2): the listing count.
  assert.deepEqual([api.MIN_LISTINGS, api.MAX_LISTINGS], validateCount(), 'validate.mjs: expected 24–80 listings');
  // The lines checkPrice mirrors, so a change to them is seen here too.
  for (const line of [
    "if (!LISTING_ID_RE.test(l.id ?? '')) err(id, 'id must match BONA-### (curated) or BONA-W### (WhatsApp intake)');",
    'if (!TYPE.has(l.type)) err(id, `bad type ${l.type}`);',
    "if (!CURRENCY.has(p.currency)) err(id, `bad currency ${p.currency}`);",
    "if (l.category === 'rent' && !p.period) err(id, 'rent listings need price.period');",
    "if (l.category !== 'rent' && p.period) err(id, 'only rent listings may have price.period');",
    'for (const m of subsidisedPriceProblems(p, l.category)) err(id, m);',
    'if (!isLandPublic(l)) {',
  ]) assert.ok(VALIDATE.includes(line), `validate.mjs still says: ${line}`);
});

const price = (amount, extra = {}) => ({ amount, currency: 'SAR', from: false, period: null, onRequest: false, ...extra });
/** validate.mjs's verdict on one listing's type and price, from its own sets and rules.mjs (its type and price lines and 226). */
function siteBuilds({ category, type, price: p }) {
  if (!validateSet('TYPE').includes(type)) return false;
  const CURRENCY = new Set(validateSet('CURRENCY'));
  const PERIOD = new Set(validateSet('PERIOD'));
  if (!CURRENCY.has(p.currency) || typeof p.from !== 'boolean' || typeof p.onRequest !== 'boolean' || !PERIOD.has(p.period)) return false;
  if (!(p.amount === null || (typeof p.amount === 'number' && Number.isFinite(p.amount)))) return false;
  if (!p.onRequest && !(typeof p.amount === 'number' && p.amount > 0)) return false;
  if (category === 'rent' && !p.period) return false;
  if (category !== 'rent' && p.period) return false;
  if (rules.subsidisedPriceProblems(p, category).length) return false;
  try { return rules.isLandPublic({ type, kind: type === 'land' ? 'land' : undefined, price: p }); } catch { return false; }
}

test('parseCatalogue accepts a listing\'s type and price exactly when validate.mjs and the land cap let the site build it', () => {
  const prices = [];
  for (const currency of ['SAR', 'AED', 'EUR', 'USD', 'OMR', 'GBP', 'ZZZ', 'sar']) {
    for (const amount of [null, 0, 1, 650_000, 701_500, 12_345_679, 12_345_678, 4_166_666, 4_166_667, 49_999_999, 50_000_000, 52_000_000]) {
      for (const period of [null, 'year', 'month']) {
        for (const onRequest of [false, true]) prices.push(price(amount, { currency, period, onRequest }));
      }
    }
  }
  for (const subsidisedAmount of [null, 0, 650_000, 701_500, 9_000_000, '650000']) {
    for (const p of [price(701_500), price(701_500, { onRequest: true }), price(null, { onRequest: true }), price(90_000, { period: 'year' })]) {
      prices.push({ ...p, subsidisedAmount });
    }
  }
  let accepted = 0;
  let refused = 0;
  for (const category of ['buy', 'rent', 'off-plan', 'international']) {
    for (const type of ['villa', 'land', 'apartment', 'building', 'plot', 'Land', 'unlisted']) {
      for (const p of prices) {
        const l = { id: 'BONA-001', slug: 'x', status: 'available', category, type, price: p };
        let ok = true;
        try { api.parseCatalogue({ version: 1, listings: [l, ...others()] }); } catch (e) { assert.match(e.message, /^catalogue: BONA-001 /); ok = false; }
        assert.equal(ok, siteBuilds(l), `${category} ${type} ${JSON.stringify(p)}`);
        if (ok) accepted += 1; else refused += 1;
      }
    }
  }
  assert.ok(accepted > 100 && refused > 100, `both verdicts are exercised (${accepted} accepted, ${refused} refused)`);
});

test('parseCatalogue accepts an id exactly when validate.mjs (rules.mjs LISTING_ID_RE) does', () => {
  for (const id of ['BONA-001', 'BONA-W014', 'BONA-W1234', 'BONA-W12345', 'BONA-W123456', 'BONA-W12', 'BONA-0461', 'BONA-01', 'BONA-046-TYPO',
    'BONA-T1', 'bona-046', 'BONA-046 ', 'BONA-W014X', 'XBONA-001', 'BONA-٠٠١']) {
    let ok = true;
    try { api.parseCatalogue({ version: 1, listings: [{ id, status: 'available', category: 'buy', type: 'villa', price: price(1_000_000) }, ...others()] }); } catch (e) {
      assert.match(e.message, /^catalogue: a listing without a listing id$/, id);
      ok = false;
    }
    assert.equal(ok, rules.LISTING_ID_RE.test(id), id);
  }
});

// Fix round after 3c72509 (Codex finding 2, Claude must-fix 2): parseCatalogue took 1 to 5,000 listings, so a catalogue of
// one listing was a good refresh: bona-api served 1 of its 55 listings, and the cache kept that through a restart. The
// site's validator refuses a file of fewer than 24 or more than 80 listings, and the catalogue lists every listing of that
// file (src/pages/social-catalogue.json.ts), so the site builds no such catalogue.
test('parseCatalogue accepts a catalogue of as many listings as validate.mjs lets the site build, and no other', () => {
  const [fewest, most] = validateCount();
  for (const n of [1, 2, fewest - 1, fewest, fewest + 1, 55, most - 1, most, most + 1, 200, 5_000]) {
    let ok = true;
    try { api.parseCatalogue({ version: 1, listings: others(n) }); } catch (e) {
      assert.equal(e.message, `catalogue: ${n} listings (the site builds ${fewest} to ${most})`, String(n));
      ok = false;
    }
    assert.equal(ok, n >= fewest && n <= most, String(n));
  }
  assert.throws(() => api.parseCatalogue({ version: 1, listings: [] }), /^Error: catalogue: no listings$/);
});

test('isLandKind and landPricePublic are rules.mjs isLandKind and isLandPublic', () => {
  for (const l of [{ kind: 'land' }, { type: 'land' }, { type: 'Plot' }, { type: 'villa' }, { kind: 'house', type: 'land' }, {}, null]) {
    assert.equal(api.isLandKind(l), rules.isLandKind(l), JSON.stringify(l));
  }
  for (const p of [price(49_999_999), price(50_000_000), price(12_345_679, { currency: 'EUR' }), price(12_345_678, { currency: 'EUR' }),
    price(4_166_667, { period: 'month' }), price(4_166_666, { period: 'month' }), price(null, { onRequest: true }), price(9_000_000, { onRequest: true }),
    price(0), price(-1), price(10_000_000, { currency: 'GBP' }), price(11_000_000, { currency: 'GBP' })]) {
    assert.equal(api.landPricePublic(p), rules.isLandPublic({ kind: 'land', price: p }), JSON.stringify(p));
  }
  assert.equal(api.landPricePublic(price(1_000_000, { currency: 'ZZZ' })), false, 'no rate: rules.mjs sarAmount throws, the site does not build');
  assert.throws(() => rules.isLandPublic({ kind: 'land', price: price(1_000_000, { currency: 'ZZZ' }) }), /unknown currency/);
});
