// 25 Dec 2026: two texts said more than their source.
// - BONA-014 (NOBAL 5): "a private elevator". The CRM row says only that there is an elevator, and our photos show one, in the
//   shared lobby on the ground floor.
// - BONA-W010 (Alhayat Residence): "four bedrooms". The seller's sheet says "(4) rooms", and its floor plan draws three rooms
//   with beds and one with sofas on three walls, a majlis. The Arabic text always said "4 غرف" (four rooms), which is right.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const listings = JSON.parse(read('src/data/listings.json'));
/** Every text of a listing the site serves: its record and its part of the files for AI search. */
const surfaces = (l) => {
  const full = read('public/llms-full.txt'), at = full.indexOf(`- ID: ${l.id} `);
  assert.ok(at > 0, `${l.id} is in llms-full.txt`);
  const line = read('public/llms.txt').split('\n').find((x) => x.includes(`/${l.slug}/`)) ?? '';
  return [JSON.stringify(l), full.slice(at, full.indexOf('\n### ', at) + 1 || undefined), line];
};

test('BONA-014 promises an elevator in the building, not a private one', (t) => {
  const l = listings.find((x) => x.id === 'BONA-014');
  if (!l || l.status === 'sold') return t.skip('off the site'); // the llms files leave a sold home out
  for (const s of surfaces(l)) assert.ok(!/private (?:elevator|lift)|own (?:elevator|lift)|مصعد(?:اً)? خاص|مصعدها/i.test(s), s.slice(0, 80));
  assert.ok(l.highlights.en.includes('Elevator in the building') && l.highlights.ar.includes('مصعد في المبنى'), 'the true line stays');
});

test('BONA-W010 has three bedrooms and a majlis, four rooms in all', (t) => {
  const l = listings.find((x) => x.id === 'BONA-W010');
  if (!l || l.status === 'sold') return t.skip('off the site'); // the llms files leave a sold home out
  for (const s of surfaces(l)) assert.ok(!/(?:four|4)[ -]bed|(?:أربع|4) غرف نوم/i.test(s), s.slice(0, 80));
  assert.equal(l.specs.beds, 3);
  assert.match(l.description.en, /three bedrooms, a majlis/);
  assert.match(l.description.ar, /أربع غرف وأربع دورات مياه/);
});
