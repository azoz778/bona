/**
 * Bona Reach PR 1: lib/reach/match.mjs, the pure scorer of one old lead's need against Bona's listings.
 * The listings below are made up (no real listing data is needed for a rule); the last test runs the committed
 * listings.json once so a rule that no real listing can meet shows up here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { scoreCandidate, isEligible, MATCH_THRESHOLD, SELLER_SCORE } from '../lib/reach/match.mjs';
import { WORKTREE_LISTINGS } from '../lib/inventory.mjs';

const SA = { en: 'Saudi Arabia', ar: 'المملكة العربية السعودية' };
const JEDDAH = { en: 'Jeddah', ar: 'جدة' };
function listing(id, o = {}) {
  return {
    id,
    status: 'available',
    category: 'buy',
    type: 'villa',
    kind: 'house',
    location: { district: { en: 'Al Shati', ar: 'الشاطئ' }, city: JEDDAH, country: SA, countryCode: 'SA' },
    price: { amount: 3_000_000, currency: 'SAR', from: false, period: null, onRequest: false },
    specs: { beds: 4 },
    ...o,
  };
}
const need = (o = {}) => ({
  intent: 'buy', kinds: ['house'], districts: [], city: null, budgetMin: null, budgetMax: 3_200_000, bedsMin: null, summary_en: 's', summary_ar: 's', ...o,
});

test('the threshold and the seller band are exported, and a seller sits below every matched buyer', () => {
  assert.equal(MATCH_THRESHOLD, 60);
  assert.ok(SELLER_SCORE < MATCH_THRESHOLD);
  assert.equal(SELLER_SCORE, 40);
});

test('a buyer whose kind, city and budget fit matches; a district and the bedrooms add points', () => {
  const plain = scoreCandidate(need(), [listing('L-1')]);
  assert.equal(plain.listingId, 'L-1');
  assert.ok(plain.score >= MATCH_THRESHOLD, `score ${plain.score}`);
  assert.deepEqual(plain.reasons, ['kind', 'city', 'price']);
  const district = scoreCandidate(need({ districts: ['Shati'] }), [listing('L-1')]);
  assert.ok(district.score > plain.score);
  assert.ok(district.reasons.includes('district'));
  const beds = scoreCandidate(need({ districts: ['الشاطئ'], bedsMin: 5 }), [listing('L-1')]);
  assert.ok(beds.reasons.includes('beds'), '4 beds is within one of 5');
  assert.ok(beds.score > district.score);
  assert.ok(beds.score <= 100);
  const tooFew = scoreCandidate(need({ districts: ['الشاطئ'], bedsMin: 6 }), [listing('L-1')]);
  assert.equal(tooFew.reasons.includes('beds'), false, '4 beds is two short of 6: no points, but no veto either');
  assert.equal(tooFew.score, district.score);
  assert.equal(isEligible(need(), plain), true);
});

test('the best listing wins: the higher score, then the lower id', () => {
  const r = scoreCandidate(need({ districts: ['Al Rawdah'] }), [
    listing('L-2'),
    listing('L-3', { location: { district: { en: 'Al Rawdah', ar: 'الروضة' }, city: JEDDAH, country: SA } }),
    listing('L-1'),
  ]);
  assert.equal(r.listingId, 'L-3');
  assert.equal(scoreCandidate(need(), [listing('L-2'), listing('L-1')]).listingId, 'L-1');
});

test('only an available listing that is not held: reserved, sold, a held brochure, a withheld row never match', () => {
  for (const o of [{ status: 'reserved' }, { status: 'sold' }, { status: undefined }, { withheld: true }]) {
    const r = scoreCandidate(need(), [listing('L-1', o)]);
    assert.equal(r.listingId, null, JSON.stringify(o));
    assert.equal(isEligible(need(), r), false);
  }
  assert.equal(scoreCandidate(need(), [listing('BONA-W011')]).listingId, null, 'BLOCKED_BROCHURES by default');
  assert.equal(scoreCandidate(need(), [listing('L-1')], { heldIds: ['L-1'] }).listingId, null);
  assert.equal(scoreCandidate(need(), [listing('BONA-W011')], { heldIds: [] }).listingId, 'BONA-W011');
});

test('the kind must match: land to land, house to a villa or any house, apartment to apartment; no kind, no match', () => {
  const land = listing('P-1', { type: 'land', kind: 'land', specs: {} });
  const flat = listing('A-1', { type: 'apartment', kind: 'apartment' });
  const duplex = listing('D-1', { type: 'duplex', kind: undefined });
  assert.equal(scoreCandidate(need({ kinds: ['land'] }), [listing('V-1'), flat, land]).listingId, 'P-1');
  assert.equal(scoreCandidate(need({ kinds: ['apartment'] }), [listing('V-1'), land, flat]).listingId, 'A-1');
  assert.equal(scoreCandidate(need({ kinds: ['house'] }), [land, flat, duplex]).listingId, 'D-1');
  assert.equal(scoreCandidate(need({ kinds: ['land'] }), [listing('V-1'), flat]).listingId, null);
  assert.equal(scoreCandidate(need({ kinds: [] }), [listing('V-1'), flat, land]).listingId, null);
  assert.equal(scoreCandidate(need({ kinds: ['house', 'land'] }), [land]).listingId, 'P-1', 'either kind of a two-kind need');
});

test('the city must match; Jeddah when the need names none', () => {
  const riyadh = listing('R-1', { location: { district: { en: 'SEDRA', ar: 'سدرة' }, city: { en: 'Riyadh', ar: 'الرياض' }, country: SA } });
  assert.equal(scoreCandidate(need(), [riyadh]).listingId, null, 'no city named: Jeddah, so a Riyadh villa is no match');
  assert.equal(scoreCandidate(need({ city: 'الرياض' }), [riyadh, listing('J-1')]).listingId, 'R-1');
  assert.equal(scoreCandidate(need({ city: 'Jeddah' }), [riyadh, listing('J-1')]).listingId, 'J-1');
  assert.equal(scoreCandidate(need({ city: 'جدة' }), [riyadh, listing('J-1')]).listingId, 'J-1');
});

test('an international listing matches only a need that names its city or its country', () => {
  const muscat = listing('I-1', { category: 'international', location: { district: { en: 'AIDA', ar: 'آيدا' }, city: { en: 'Muscat', ar: 'مسقط' }, country: { en: 'Oman', ar: 'عُمان' } } });
  const offPlanAbroad = listing('I-2', { category: 'off-plan', location: { district: { en: 'AIDA', ar: 'آيدا' }, city: { en: 'Muscat', ar: 'مسقط' }, country: { en: 'Oman', ar: 'عُمان' } } });
  assert.equal(scoreCandidate(need(), [muscat, offPlanAbroad]).listingId, null);
  assert.equal(scoreCandidate(need({ city: 'Jeddah' }), [muscat]).listingId, null);
  assert.equal(scoreCandidate(need({ city: 'Muscat' }), [muscat]).listingId, 'I-1');
  assert.equal(scoreCandidate(need({ city: 'عمان' }), [offPlanAbroad]).listingId, 'I-2', 'the country names it');
  assert.equal(scoreCandidate(need({ city: 'Oman' }), [muscat]).listingId, 'I-1');
});

test('the price band: [budgetMin x 0.6 (or budgetMax x 0.6), budgetMax x 1.15]; one figure is both ends', () => {
  const at = (amount) => listing('L-1', { price: { amount, currency: 'SAR', from: false, period: null, onRequest: false } });
  const n = need({ budgetMin: 2_000_000, budgetMax: 3_000_000 });
  assert.equal(scoreCandidate(n, [at(1_200_000)]).listingId, 'L-1', '0.6 x min is in');
  assert.equal(scoreCandidate(n, [at(1_199_999)]).listingId, null);
  assert.equal(scoreCandidate(n, [at(3_450_000)]).listingId, 'L-1', '1.15 x max is in');
  assert.equal(scoreCandidate(n, [at(3_450_001)]).listingId, null);
  const maxOnly = need({ budgetMin: null, budgetMax: 3_000_000 });
  assert.equal(scoreCandidate(maxOnly, [at(1_800_000)]).listingId, 'L-1', '0.6 x max when there is no min');
  assert.equal(scoreCandidate(maxOnly, [at(1_799_999)]).listingId, null);
  const minOnly = need({ budgetMin: 3_000_000, budgetMax: null });
  assert.equal(scoreCandidate(minOnly, [at(3_450_000)]).listingId, 'L-1', 'a lone min is the max too');
  assert.equal(scoreCandidate(minOnly, [at(3_450_001)]).listingId, null);
  const swapped = need({ budgetMin: 3_000_000, budgetMax: 2_000_000 });
  assert.equal(scoreCandidate(swapped, [at(1_200_000)]).listingId, 'L-1', 'min over max is read the other way round');
  // A foreign currency is compared in SAR (lib/inventory.mjs sortablePrice).
  const eur = listing('E-1', { price: { amount: 700_000, currency: 'EUR', from: false, period: null, onRequest: false } });
  assert.equal(scoreCandidate(need({ budgetMax: 3_000_000 }), [eur]).listingId, 'E-1');
});

test('price on request, or a need with no budget, is allowed with a lower score: it passes only with a district', () => {
  const onRequest = listing('L-1', { price: { amount: null, currency: 'SAR', from: false, period: null, onRequest: true } });
  const priced = scoreCandidate(need({ districts: ['Al Shati'] }), [listing('L-2')]);
  const r = scoreCandidate(need({ districts: ['Al Shati'] }), [onRequest]);
  assert.equal(r.listingId, 'L-1');
  assert.ok(r.reasons.includes('price-on-request'));
  assert.ok(r.score < priced.score);
  assert.ok(r.score >= MATCH_THRESHOLD);
  const vague = scoreCandidate(need(), [onRequest]);
  assert.ok(vague.score < MATCH_THRESHOLD, 'kind and city alone are not enough');
  assert.equal(isEligible(need(), vague), false);
  const noBudget = scoreCandidate(need({ budgetMax: null, districts: ['Shati'] }), [listing('L-1')]);
  assert.ok(noBudget.reasons.includes('no-budget'));
  assert.ok(noBudget.score >= MATCH_THRESHOLD);
  assert.ok(scoreCandidate(need({ budgetMax: null }), [listing('L-1')]).score < MATCH_THRESHOLD);
});

test('rent intent matches only rent listings, and a buyer never a rent listing', () => {
  const rent = listing('R-1', { category: 'rent', price: { amount: 120_000, currency: 'SAR', from: false, period: 'year', onRequest: false } });
  assert.equal(scoreCandidate(need({ intent: 'rent', budgetMax: 130_000 }), [listing('B-1'), rent]).listingId, 'R-1');
  assert.equal(scoreCandidate(need({ intent: 'rent', budgetMax: 3_200_000 }), [listing('B-1')]).listingId, null, 'no rent stock: no renter');
  assert.equal(scoreCandidate(need({ budgetMax: 130_000 }), [rent]).listingId, null);
  assert.equal(scoreCandidate(need({ intent: 'invest', kinds: ['land'] }), [listing('P-1', { kind: 'land', type: 'land' })]).listingId, 'P-1', 'an investor is a buyer');
});

test('a seller (or landlord) needs no listing: a fixed band below every buyer, listingId null, always eligible', () => {
  const r = scoreCandidate(need({ intent: 'sell' }), [listing('L-1')]);
  assert.deepEqual(r, { score: SELLER_SCORE, listingId: null, reasons: ['sell'] });
  assert.equal(isEligible(need({ intent: 'sell' }), r), true);
  assert.deepEqual(scoreCandidate(need({ intent: 'sell' }), []), r);
});

test('unknown intent, no need, or junk is never eligible and never throws', () => {
  for (const n of [need({ intent: 'unknown' }), null, undefined, {}, { intent: 'buy' }, 'x']) {
    const r = scoreCandidate(n, [listing('L-1')]);
    assert.equal(r.listingId, null, JSON.stringify(n));
    assert.equal(isEligible(n, r), false);
  }
  assert.equal(scoreCandidate(need(), null).listingId, null);
  assert.equal(scoreCandidate(need(), [null, 5, {}]).listingId, null);
});

test('against the committed listings: a Jeddah villa buyer and a Jeddah land buyer each find a listing, a renter none', () => {
  const all = JSON.parse(fs.readFileSync(WORKTREE_LISTINGS, 'utf8'));
  assert.ok(scoreCandidate(need({ kinds: ['house'], budgetMax: 7_500_000, districts: ['Al Khalidiyah'] }), all).listingId);
  assert.ok(scoreCandidate(need({ kinds: ['land'], budgetMax: 4_000_000, districts: ['الشاطئ'] }), all).listingId);
  assert.ok(scoreCandidate(need({ kinds: ['apartment'], budgetMax: 800_000 }), all).listingId);
  assert.equal(scoreCandidate(need({ intent: 'rent', kinds: ['apartment'], budgetMax: 80_000 }), all).listingId, null);
});
