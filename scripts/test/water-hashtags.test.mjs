// The sea hashtags (#واجهة_بحرية, #waterfrontliving, ...) are a claim about the place: only a listing whose district,
// title or highlights name the sea gets them. "Private pool with water features" (BONA-005), "waterproofing" and
// "outdoor seating" are not the sea.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { hashtagsFor, loadListings } from '../social/lib/listing.mjs';

const SEA = ['#عقارات_الشاطئ', '#واجهة_بحرية', '#waterfrontliving'];
const villa = (highlight, { title = 'Villa', district = 'Al Khalidiyah' } = {}) => ({
  id: 'BONA-T01', type: 'villa', category: 'buy', title: { en: title, ar: 'فيلا' },
  location: { district: { en: district, ar: 'حي' }, city: { en: 'Jeddah', ar: 'جدة' }, country: { en: 'Saudi Arabia', ar: 'السعودية' } },
  highlights: { en: [highlight], ar: [] },
});
const sea = l => hashtagsFor(l).filter(t => SEA.includes(t));

test('no sea hashtags for a pool, waterproofing, seating or a water channel', () => {
  for (const h of ['Private pool with water features', 'Structural and waterproofing warranty', 'Diwaniyas and outdoor seating', 'Landscaped water channel'])
    assert.deepEqual(sea(villa(h)), [], h);
});

test('sea hashtags stay for a listing that names the sea, the corniche or a sea district', () => {
  for (const h of ['Direct sea view', 'Sea-facing living room', 'Private beach', 'Beachfront villa', 'On the waterfront', '3 minutes to the Corniche', 'Marina berth'])
    assert.deepEqual(sea(villa(h)), SEA, h);
  for (const district of ['Al Shati', 'Obhur Al Shamaliyah', 'Durrat Al Arous'])
    assert.deepEqual(sea(villa('Roof terrace', { district })), SEA, district);
});

test('BONA-005 (Al Khalidiyah, a pool with water features) has no sea hashtags', () => {
  const l = loadListings().find(x => x.id === 'BONA-005');
  if (l) assert.deepEqual(sea(l), []);
});

test('gen-social.mjs uses the same sea rule', () => {
  const rule = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8').match(/const water = (\/.+?\/i)/)?.[1];
  assert.ok(rule('../social/lib/listing.mjs'));
  assert.equal(rule('../og/gen-social.mjs'), rule('../social/lib/listing.mjs'));
});
