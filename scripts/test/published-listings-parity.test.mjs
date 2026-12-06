// services/api/lib/published-listings.mjs checks the site's catalogue with copies of the site's own price rules
// (validate.mjs CURRENCY and CATEGORY, rules.mjs SAR_RATE, LAND_PRICE_CAP, isLandKind, isLandPublic and
// subsidisedPriceProblems): the VPS runs bona-api from a sparse checkout (services + src/data) with no scripts/, so it
// cannot import them. Codex review of PR #108, fix round after 90355da (findings 2 and 3): the copy was looser than
// validate.mjs (any three capitals as a currency, a period on a sale, a Sakani price above the asking price, no land
// cap), so a catalogue the site cannot build was a good refresh. This test holds each copy to its original, so a change
// to the site's rules that bona-api does not follow fails here (npm test runs in the full checkout: CI, the PC).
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

test('the copies in bona-api are the site\'s: currencies, categories, SAR rates, the land cap', () => {
  assert.deepEqual([...api.CURRENCIES].sort(), validateSet('CURRENCY').sort(), 'validate.mjs CURRENCY');
  assert.deepEqual([...api.CATEGORIES].sort(), validateSet('CATEGORY').sort(), 'validate.mjs CATEGORY');
  assert.deepEqual(validateSet('PERIOD'), [null, 'year', 'month'], 'validate.mjs PERIOD: null or a rent\'s period, as checkPrice reads it');
  assert.deepEqual(validateSet('STATUS').sort(), ['available', 'reserved', 'sold'], 'validate.mjs STATUS');
  assert.deepEqual(api.SAR_RATE, rules.SAR_RATE, 'rules.mjs SAR_RATE');
  assert.equal(api.LAND_PRICE_CAP, rules.LAND_PRICE_CAP, 'rules.mjs LAND_PRICE_CAP');
  // The lines checkPrice mirrors, so a change to them is seen here too.
  for (const line of [
    "if (!CURRENCY.has(p.currency)) err(id, `bad currency ${p.currency}`);",
    "if (l.category === 'rent' && !p.period) err(id, 'rent listings need price.period');",
    "if (l.category !== 'rent' && p.period) err(id, 'only rent listings may have price.period');",
    'for (const m of subsidisedPriceProblems(p, l.category)) err(id, m);',
    'if (!isLandPublic(l)) {',
  ]) assert.ok(VALIDATE.includes(line), `validate.mjs still says: ${line}`);
});

const price = (amount, extra = {}) => ({ amount, currency: 'SAR', from: false, period: null, onRequest: false, ...extra });
/** validate.mjs's verdict on one listing's price, from its own sets and rules.mjs (its lines 119-128 and 226). */
function siteBuilds({ category, type, price: p }) {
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

test('parseCatalogue accepts a listing\'s price exactly when validate.mjs and the land cap let the site build it', () => {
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
    for (const type of ['villa', 'land', 'apartment', 'building']) {
      for (const p of prices) {
        const l = { id: 'BONA-001', slug: 'x', status: 'available', category, type, price: p };
        let ok = true;
        try { api.parseCatalogue({ version: 1, listings: [l] }); } catch (e) { assert.match(e.message, /^catalogue: BONA-001 /); ok = false; }
        assert.equal(ok, siteBuilds(l), `${category} ${type} ${JSON.stringify(p)}`);
        if (ok) accepted += 1; else refused += 1;
      }
    }
  }
  assert.ok(accepted > 100 && refused > 100, `both verdicts are exercised (${accepted} accepted, ${refused} refused)`);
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
