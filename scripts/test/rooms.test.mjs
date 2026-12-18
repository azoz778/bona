// The alt-text vocabulary (scripts/curate/rooms.mjs). A terrace is plain "Terrace" / "التراس"; "Roof terrace" /
// "التراس العلوي" (`roof_terrace`) is for a terrace the source itself puts on the roof. Until 14 Dec 2026 `terrace`
// said "Roof terrace" for every terrace, a first-floor one included.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ROOMS, saysRoof, terraceKey } from '../curate/rooms.mjs';

test('`terrace` is a plain terrace, `roof_terrace` the roof one', () => {
  assert.deepEqual(ROOMS.terrace, { en: 'Terrace', ar: 'التراس' });
  assert.deepEqual(ROOMS.roof_terrace, { en: 'Roof terrace', ar: 'التراس العلوي' });
  // Next to each other, so the brochure's copy of the labels (services/intake/brochure_pdf.py) keeps the same order.
  const keys = Object.keys(ROOMS);
  assert.equal(keys.indexOf('roof_terrace'), keys.indexOf('terrace') + 1);
});

test('saysRoof: roof, rooftop, سطح and روف as words, in English and Arabic', () => {
  for (const t of [
    'a roof terrace with a wide view', 'Rooftop terrace with sea views', 'ROOF-TOP lounge', 'a roof top garden', 'two roofs',
    'The roof level holds a fifth master suite', 'تراس على السطح', 'وفي السطح جناح رئيسي', 'سطح الفيلا', 'مسكن سطح بمساحة 400 متر',
    'بالسطح', 'والسطح', 'للسطح', 'الأسطح', 'الاسطح', 'سطحها', 'روف خاص', 'الروف مع جلسة خارجية', 'بالروف',
    'السَّطح', // with a vowel mark
  ]) assert.equal(saysRoof([t]), true, t);
});

test('saysRoof: not "roofing" or "waterproof", not مسطح / مسطحات (built-up area) or معروف, not an empty source', () => {
  for (const t of [
    'top floor terrace', 'roofing contractor', 'waterproofing on the terrace', 'a private second-floor terrace',
    'مسطحات البناء 400 م²', 'مسطح البناء', 'المسطح', 'حي معروف', 'تراس في الطابق الثاني', 'surface', '',
  ]) assert.equal(saysRoof([t]), false, t);
  assert.equal(saysRoof([]), false);
  assert.equal(saysRoof([null, undefined, 42, {}]), false);
  assert.equal(saysRoof(['nothing here', null, 'a rooftop pool']), true, 'any one of the texts is enough');
});

test('saysRoof: سطح البحر / سطح الأرض is "sea level" / "ground", not a roof', () => {
  for (const t of ['على ارتفاع 130 متراً فوق سطح البحر', 'فوق مستوى سطح البحر', 'تحت سطح الأرض', 'سطح الارض', 'سطح الماء', 'سطح المياه'])
    assert.equal(saysRoof([t]), false, t);
  assert.equal(saysRoof(['فوق سطح البحر، وتراس على السطح']), true, 'a real roof in the same text still counts');
});

test('terraceKey: `roof_terrace` falls back to `terrace` unless the source says roof; every other key is kept', () => {
  assert.equal(terraceKey('roof_terrace', false), 'terrace');
  assert.equal(terraceKey('roof_terrace', true), 'roof_terrace');
  assert.equal(terraceKey('terrace', true), 'terrace', 'a source that says roof does not make every terrace a roof one');
  assert.equal(terraceKey('pool', false), 'pool');
  assert.equal(terraceKey('rooftop_pool', false), 'rooftop_pool');
});

