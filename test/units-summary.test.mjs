/** Pure unit-sheet summarising (src/lib/units-summary.mjs). Runs without dist/. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { unitSummary, sheetAgeDays, MAX_SHEET_AGE_DAYS, isSheetCurrent, liveSummary, localFaq, sheetVars, sheetDateText, unitsSummaryData } from '../src/lib/units-summary.mjs';

const u = (beds, cls, areaSqm, cash) => ({ beds, class: cls, areaSqm, price: { cash } });
const fixture = { listingId: 'BONA-W999', delivery: '2028-06', updated: '2026-09-02', units: [
  u(1, 'Standard', 60, 800000), u(1, 'Premium', 70, 750000), u(1, 'The Jewel', 85, 1000000),
  u(2, 'Standard', 95, 1100000), u(3, 'Premium', 130, 1400000),
  u(1, 'Penthouse', 58, 900000), u(2, 'Penthouse', 92, 1200000),
] };

test('one row per bedroom count, penthouses in their own row, sorted', () => {
  const s = unitSummary(fixture);
  assert.deepEqual(s.rows.map((r) => [r.key, r.count]), [['1', 3], ['2', 1], ['3', 1], ['penthouse', 2]]);
});

test('row maths: min/max area and the lowest cash price', () => {
  const [one, , , ph] = unitSummary(fixture).rows;
  assert.equal(one.areaMin, 60); assert.equal(one.areaMax, 85); assert.equal(one.cashFrom, 750000);
  assert.equal(ph.areaMin, 58); assert.equal(ph.areaMax, 92); assert.equal(ph.cashFrom, 900000);
});

test('labels are bilingual and the penthouse label carries its bed range', () => {
  const rows = unitSummary(fixture).rows;
  assert.equal(rows[0].label.en, '1 bedroom'); assert.equal(rows[0].label.ar, 'غرفة نوم واحدة');
  assert.equal(rows[1].label.en, '2 bedrooms'); assert.equal(rows[1].label.ar, 'غرفتا نوم');
  assert.equal(rows[2].label.en, '3 bedrooms'); assert.equal(rows[2].label.ar, '3 غرف نوم');
  assert.equal(rows[3].label.en, 'Penthouse, 1–2 bedrooms'); assert.equal(rows[3].label.ar, 'بنتهاوس، من غرفة إلى غرفتي نوم');
});

test('totals cover every unit', () => {
  const s = unitSummary(fixture);
  assert.deepEqual([s.count, s.areaMin, s.areaMax, s.cashFrom], [7, 58, 130, 750000]);
  assert.equal(s.delivery, '2028-06'); assert.equal(s.updated, '2026-09-02');
});

test('no record or no units gives null', () => {
  assert.equal(unitSummary(null), null);
  assert.equal(unitSummary({ ...fixture, units: [] }), null);
});

test('a unit with no cash price is ignored rather than shown as 0', () => {
  const s = unitSummary({ ...fixture, units: [...fixture.units, u(1, 'Standard', 50, null)] });
  assert.equal(s.count, 7); assert.equal(s.areaMin, 58);
});

test('sheet age in whole days, and the limit is 90', () => {
  assert.equal(sheetAgeDays('2026-09-02', new Date('2026-10-02T12:00:00Z')), 30);
  assert.equal(MAX_SHEET_AGE_DAYS, 90);
});

test('the real Darco sheet summarises to the published figures', () => {
  const rec = JSON.parse(readFileSync(new URL('../src/data/units.json', import.meta.url), 'utf8'));
  const s = unitSummary(rec);
  assert.deepEqual(s.rows.map((r) => [r.key, r.count, r.areaMin, r.areaMax, r.cashFrom]), [
    ['1', 64, 55.45, 85.01, 708164], ['2', 35, 88.94, 106.29, 1036286],
    ['3', 9, 123.49, 139.39, 1346754], ['penthouse', 3, 57.82, 91.56, 881368],
  ]);
  assert.deepEqual([s.count, s.cashFrom], [111, 708164]);
});

test('an old sheet stays shown (owner: warn, never disappear); a future or impossible date does not', () => {
  const rec = { ...fixture, updated: '2026-09-02' };
  assert.equal(isSheetCurrent(rec, new Date('2026-12-01T23:00:00Z')), true);   // day 90
  assert.equal(isSheetCurrent(rec, new Date('2026-12-02T00:00:00Z')), true);   // day 91: still shown
  assert.equal(isSheetCurrent(rec, new Date('2027-09-02T00:00:00Z')), true);   // a year on: still shown, warned
  assert.equal(isSheetCurrent(rec, new Date('2026-09-01T00:00:00Z')), false);  // dated tomorrow
  assert.equal(isSheetCurrent({ ...rec, updated: '2026-02-30' }, new Date('2026-03-05T00:00:00Z')), false);
});

test('liveSummary: only for an available listing with a current sheet', () => {
  const now = new Date('2026-10-02T00:00:00Z');
  assert.ok(liveSummary(fixture, { status: 'available' }, now));
  assert.equal(liveSummary(fixture, { status: 'sold' }, now), null);
  assert.equal(liveSummary(fixture, { status: 'reserved' }, now), null);
  assert.ok(liveSummary(fixture, { status: 'available' }, new Date('2027-01-01T00:00:00Z')), 'age alone never hides the sheet');
  assert.equal(liveSummary(null, { status: 'available' }, now), null);
});

test('dates read in the page language, Gregorian with Western digits', () => {
  assert.equal(sheetDateText('2026-09-02', 'en'), '2 September 2026');
  assert.equal(sheetDateText('2026-09-02', 'ar'), '2 سبتمبر 2026');
  assert.equal(sheetDateText('2028-06', 'en'), 'June 2028');
  assert.equal(sheetDateText('2028-06', 'ar'), 'يونيو 2028');
});

test('localFaq fills placeholders from the sheet and drops what it cannot fill', () => {
  const faq = [
    { id: 'dev', q: { en: 'Who?', ar: 'من؟' }, a: { en: ['Darco.'], ar: ['داركو.'] } },
    { id: 'price', q: { en: 'Price?', ar: 'السعر؟' }, a: { en: ['From SAR {cashFrom} ({sheetDate}).'], ar: ['من {cashFrom} ريال ({sheetDate}).'] } },
  ];
  const vars = sheetVars(unitSummary(fixture), 'en');
  assert.deepEqual(localFaq(faq, 'en', vars).map((x) => x.a[0]), ['Darco.', 'From SAR 750,000 (2 September 2026).']);
  assert.deepEqual(localFaq(faq, 'ar', sheetVars(unitSummary(fixture), 'ar'))[1].a, ['من 750,000 ريال (2 سبتمبر 2026).']);
  assert.deepEqual(localFaq(faq, 'en', null).map((x) => x.id), ['dev'], 'no live sheet: the price answer goes, the rest stays');
});

test('an impossible delivery is dropped from the summary, so no invented date is printed (Codex review)', () => {
  assert.equal(unitSummary({ ...fixture, delivery: '2028-02-30' }).delivery, null);
  assert.equal(unitSummary({ ...fixture, delivery: '2028-13' }).delivery, null);
  assert.equal(unitSummary({ ...fixture, delivery: '2028-06' }).delivery, '2028-06');
  const vars = sheetVars(unitSummary({ ...fixture, delivery: '2028-13' }), 'en');
  const faq = [{ id: 'h', q: { en: 'When?', ar: 'متى؟' }, a: { en: ['Handover {delivery}.'], ar: ['التسليم {delivery}.'] } }];
  assert.deepEqual(localFaq(faq, 'en', vars), [], 'the handover answer is dropped, not filled with a made-up month');
});

test('unitsSummaryData: the data-units-summary attribute is the summary the table prints, key by key, and nothing else', () => {
  const s = unitSummary(fixture);
  const d = unitsSummaryData(s, 'BONA-W999');
  assert.deepEqual(Object.keys(d).sort(), ['areaMax', 'areaMin', 'cashFrom', 'count', 'delivery', 'listingId', 'rows', 'updated']);
  assert.deepEqual(d, {
    listingId: 'BONA-W999', count: 7, areaMin: 58, areaMax: 130, cashFrom: 750000, delivery: '2028-06', updated: '2026-09-02',
    rows: s.rows.map((r) => ({ label: r.label, count: r.count, areaMin: r.areaMin, areaMax: r.areaMax, cashFrom: r.cashFrom })),
  });
  for (const r of d.rows) {
    assert.deepEqual(Object.keys(r).sort(), ['areaMax', 'areaMin', 'cashFrom', 'count', 'label']);
    assert.deepEqual(Object.keys(r.label).sort(), ['ar', 'en']);
  }
  // Built afresh: the sheet's units, refs and plan prices never ride along, even when the summary object carries more.
  const padded = { ...s, units: fixture.units, plans: ['half'], rows: s.rows.map((r) => ({ ...r, ref: 'B00-00', twoYear: 1 })) };
  const json = JSON.stringify(unitsSummaryData(padded, 'BONA-W999'));
  assert.equal(json, JSON.stringify(d));
  assert.doesNotMatch(json, /"(key|ref|units|plan|plans|cash|half|year|twoYear|price[^"]*)"\s*:/);
  assert.doesNotMatch(json, /\bB\d{2}-\d+\b/);
  assert.equal(unitsSummaryData(null, 'BONA-W999'), null, 'no live sheet: no attribute');
});

// The .d.mts beside the module is what `astro check` types the site with (ProjectDetails.astro imports
// unitsSummaryData). CI does not run astro check, so this keeps the two in step: every export of the module is
// declared, and the declaration names nothing the module does not export.
test('units-summary.d.mts declares every export of units-summary.mjs, and nothing else', async () => {
  const mod = await import('../src/lib/units-summary.mjs');
  const dts = readFileSync(new URL('../src/lib/units-summary.d.mts', import.meta.url), 'utf8');
  const declared = new Set([...dts.matchAll(/^export (?:function|const) (\w+)/gm)].map((m) => m[1]));
  assert.deepEqual([...declared].sort(), Object.keys(mod).sort());
});
