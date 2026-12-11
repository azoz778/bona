/**
 * Bona Reach (2026-12-11 owner order; PR 1): how well one old TK lead's need fits Bona's stock today.
 *
 * The owner's rule: a buyer (or a land buyer, or an investor) is written to only when an available listing fits;
 * a renter only when rent stock exists; a seller or a landlord always, ranked after every matched buyer. So:
 *
 *   scoreCandidate(need, listings) → { score 0-100, listingId, reasons[] }
 *
 * A listing can fit only when it is `available`, not held (a withheld row, a brochure held back, BLOCKED_BROCHURES
 * in lib/tools.mjs, or the caller's `heldIds`), of a kind the need names (land → land, house → any house kind, a
 * villa or a duplex, apartment → apartment, building → building), in the need's city (Jeddah when it names none;
 * a listing abroad only when the need names its city or its country, lib/reach/districts.mjs sameCity), of the
 * need's category (a renter: rent listings only; a buyer or an investor: never a rent listing), and priced within
 * [budgetMin × 0.6 (budgetMax × 0.6 with no min), budgetMax × 1.15] in SAR (one figure is both ends; min over max
 * is read the other way round). A listing on request, or a need with no budget, cannot be checked on price: it
 * may still fit, with fewer points.
 *
 * Points (WHY this split: kind, city and a checked price alone pass the threshold; an unchecked price needs a
 * district as well, so a lead who named neither a budget nor an area is not written to on a guess):
 *   fit (kind, city, category, available)  40
 *   price checked and in the band           25   (on request or no budget: 5)
 *   a district of the need matches         25
 *   bedrooms ≥ bedsMin − 1                  10   (only when the need names bedsMin)
 *
 * The best listing is the highest score, ties to the lower id (deterministic, so a plan is the same twice).
 * `reasons` are short codes, never client text: kind, city, price | price-on-request | no-budget, district, beds.
 *
 * Pure: no I/O, no clock. Never throws.
 */
import { kindOf, sortablePrice } from '../inventory.mjs';
import { BLOCKED_BROCHURES } from '../tools.mjs';
import { sameCity, sameDistrict } from './districts.mjs';

/** The score from which a buyer's (or renter's) listing is good enough to write to them about it. */
export const MATCH_THRESHOLD = 60;
/** A seller's fixed score: below the threshold, so below every matched buyer, and still eligible (isEligible). */
export const SELLER_SCORE = 40;
/** The city a need means when it names none: TK's leads are Jeddah's. */
export const DEFAULT_CITY = 'Jeddah';

const BUYER_INTENTS = new Set(['buy', 'invest']);
const POINTS = Object.freeze({ fit: 40, price: 25, priceUnchecked: 5, district: 25, beds: 10 });
const NONE = Object.freeze({ score: 0, listingId: null, reasons: Object.freeze(['no-match']) });

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const positive = (v) => (Number.isFinite(v) && v > 0 ? v : null);

/** The band a price must sit in, or null when the need gives no budget. */
function priceBand(need) {
  let min = positive(need.budgetMin);
  let max = positive(need.budgetMax);
  if (min == null && max == null) return null;
  if (min == null) min = max;
  if (max == null) max = min;
  if (min > max) [min, max] = [max, min];
  // In percent first: 3_000_000 * 1.15 is 3449999.9999999995 in floating point, and the band's edge is in.
  return { lo: (min * 60) / 100, hi: (max * 115) / 100 };
}

/** Whether a listing may be offered at all: available, not withheld, not held by id. */
function offerable(listing, held) {
  return isObject(listing) && typeof listing.id === 'string' && listing.status === 'available' && listing.withheld !== true && !held.has(listing.id);
}

/** Whether a listing's category fits the intent: a renter rents, a buyer or an investor never rents. */
function categoryFits(intent, listing) {
  return intent === 'rent' ? listing.category === 'rent' : listing.category !== 'rent';
}

/** One listing's score for a need, or null when it cannot fit. */
function scoreOne(need, listing, band, kinds, city, districts) {
  if (!kinds.has(kindOf(listing))) return null;
  if (!categoryFits(need.intent, listing)) return null;
  if (!sameCity(city, listing.location)) return null;
  const reasons = ['kind', 'city'];
  let score = POINTS.fit;
  const price = sortablePrice(listing);
  if (price === Number.MAX_SAFE_INTEGER) {
    score += POINTS.priceUnchecked;
    reasons.push('price-on-request');
  } else if (!band) {
    score += POINTS.priceUnchecked;
    reasons.push('no-budget');
  } else if (price >= band.lo && price <= band.hi) {
    score += POINTS.price;
    reasons.push('price');
  } else {
    return null;
  }
  const where = listing.location?.district;
  if (districts.some((d) => sameDistrict(d, where?.en) || sameDistrict(d, where?.ar))) {
    score += POINTS.district;
    reasons.push('district');
  }
  const bedsMin = positive(need.bedsMin);
  const beds = listing.specs?.beds;
  if (bedsMin != null && Number.isFinite(beds) && beds >= bedsMin - 1) {
    score += POINTS.beds;
    reasons.push('beds');
  }
  return { score: Math.min(100, score), listingId: listing.id, reasons };
}

/**
 * @param {object} need  lib/reach/need.mjs needFor's result
 * @param {object[]} listings  the inventory's listings (already the published view)
 * @param {{ heldIds?: string[] }} [opts]  ids never to offer (default BLOCKED_BROCHURES)
 * @returns {{ score: number, listingId: string|null, reasons: string[] }}
 */
export function scoreCandidate(need, listings, { heldIds = BLOCKED_BROCHURES } = {}) {
  if (!isObject(need)) return { ...NONE, reasons: ['unknown-intent'] };
  if (need.intent === 'sell') return { score: SELLER_SCORE, listingId: null, reasons: ['sell'] };
  if (!BUYER_INTENTS.has(need.intent) && need.intent !== 'rent') return { ...NONE, reasons: ['unknown-intent'] };
  const kinds = new Set(Array.isArray(need.kinds) ? need.kinds : []);
  if (!kinds.size || !Array.isArray(listings)) return { ...NONE, reasons: [...NONE.reasons] };
  const held = new Set(Array.isArray(heldIds) ? heldIds : []);
  const band = priceBand(need);
  const city = typeof need.city === 'string' && need.city.trim() ? need.city : DEFAULT_CITY;
  const districts = (Array.isArray(need.districts) ? need.districts : []).filter((d) => typeof d === 'string' && d.trim());
  let best = null;
  for (const listing of listings) {
    if (!offerable(listing, held)) continue;
    const r = scoreOne(need, listing, band, kinds, city, districts);
    if (!r) continue;
    if (!best || r.score > best.score || (r.score === best.score && r.listingId < best.listingId)) best = r;
  }
  return best ?? { ...NONE, reasons: [...NONE.reasons] };
}

/** Whether a scored need may go on a day's list: a seller always; a buyer or a renter only with a listing at the threshold. */
export function isEligible(need, result) {
  if (!isObject(need) || !isObject(result)) return false;
  if (need.intent === 'sell') return true;
  return (BUYER_INTENTS.has(need.intent) || need.intent === 'rent') && typeof result.listingId === 'string' && result.score >= MATCH_THRESHOLD;
}
