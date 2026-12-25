// The ten Kian Al-Masiah apartments BONA-033 to BONA-042 are off the site since 25 Dec 2026. The developer renumbered
// its stock and took these unit numbers off its list, so TK unlisted them. The daily sync did not take them off: ten of
// the 32 listings from TK at once is over its limit of a quarter (notInTk, a brake that stays), so it is done by hand.
// Their addresses are in Google and in clients' chats: they open the list of apartments (src/data/moved-listings.json).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LISTINGS } from '../curate/listings.source.mjs';
import { soldInSource } from '../curate/sold.mjs';
import { movedRedirects } from '../../src/lib/moved-listings.mjs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const json = (p) => JSON.parse(read(p));
const IDS = Array.from({ length: 10 }, (_, i) => `BONA-0${33 + i}`);
const SOURCE = LISTINGS.slice(32, 42);
const MOVED = json('src/data/moved-listings.json');

test('the ten units are not available in the source, and their entries keep their place', () => {
  assert.deepEqual(SOURCE.map((l) => l.sourceRef), ['KIA-128A', 'KIA-127A', 'KIA-113A', 'KIA-113B', 'KIA-113C', 'KIA-114B', 'KIA-114C', 'KIA-117B', 'KIA-117C', 'KIA-115A']);
  SOURCE.forEach((l, i) => assert.equal(soldInSource({ id: IDS[i], slug: l.slug }), 'withdrawn', IDS[i]));
});

test('none of them is in the listings, the files for AI search or the post queue', () => {
  const published = json('src/data/listings.json');
  const queue = json('marketing/queue/queue.json');
  for (const [i, l] of SOURCE.entries()) {
    assert.ok(!published.some((p) => p.id === IDS[i] || p.slug === l.slug), IDS[i]);
    for (const f of ['public/llms.txt', 'public/llms-full.txt']) assert.ok(!read(f).includes(l.slug), `${f}: ${l.slug}`);
    assert.ok(!queue.entries.some((e) => e.listingRef === IDS[i]), `queue: ${IDS[i]}`);
  }
  assert.equal(queue.counts.entries, queue.entries.length);
});

test('every old address opens the list of apartments, in its own language', () => {
  const redirects = movedRedirects(MOVED, json('src/data/listings.json'));
  for (const l of SOURCE) {
    assert.equal(redirects[`/properties/${l.slug}`], '/properties/apartments/', l.slug);
    assert.equal(redirects[`/ar/properties/${l.slug}`], '/ar/properties/apartments/', l.slug);
  }
});

test('a listing that is on the site again keeps its own page', () => {
  const [slug] = Object.keys(MOVED);
  const redirects = movedRedirects(MOVED, [{ slug }]);
  assert.equal(redirects[`/properties/${slug}`], undefined);
  assert.equal(redirects[`/ar/properties/${slug}`], undefined);
  assert.equal(Object.keys(redirects).length, 2 * (Object.keys(MOVED).length - 1));
});

// 25 Dec 2026: no paper of the developer gives an apartment its own lift, and its floor plan draws four lifts in the shared
// core for the twelve apartments of a floor. These entries are off the site; the claim must not come back with them.
test('no Kayan Residence text promises a private lift', () => {
  const src = read('scripts/curate/listings.source.mjs');
  const entries = src.split(/\n  \{\n/).filter((e) => /slug: 'kayan-residence-al-nahda/.test(e));
  assert.ok(entries.length >= 3, 'the project and its units');
  for (const e of entries) assert.ok(!/private (?:elevator|lift)|مصعد خاص/i.test(e), /slug: '([^']+)'/.exec(e)[1]);
});
