// The eight Kian Al-Masiah apartments in Al Nuzhah and Al Rayyan (BONA-035 to 042). Until 24 Dec 2026 they had two short,
// nearly equal paragraphs and Google left most of the pages out. Their words now say what each brochure proves and what
// sets the apartment apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const listings = JSON.parse(fs.readFileSync(new URL('../../src/data/listings.json', import.meta.url), 'utf8'));
const units = listings.filter((l) => /^KIA-(11[3457])[A-C]$/.test(l.sourceRef ?? ''));
const words = (l, lang) => [l.description[lang], ...l.highlights[lang]].join('\n');

// Sold and taken out of the data, the units leave nothing to check: each test then passes on an empty list.
test('no price in the words: the daily sync changes the price field and never the words', () => {
  for (const l of units) for (const lang of ['en', 'ar']) assert.doesNotMatch(words(l, lang), /SAR|ريال|\d{3},\d{3}/, `${l.id} ${lang}`);
});

test('what every brochure lists is on the page, in both languages', () => {
  for (const l of units) {
    for (const re of [/smart-home system/i, /central gas/i, /electricity and water meters/i, /private parking bay/i, /two entrances/i, /ready/i]) assert.match(l.description.en, re, l.id);
    for (const re of [/منزل ذكي/, /مركزي/, /كهرباء ومياه/, /موقف/, /مدخل/, /جاهزة/]) assert.match(l.description.ar, re, l.id);
  }
});

test('the first paragraph (the search description) names the district and Jeddah and differs on every page', () => {
  for (const lang of ['en', 'ar']) {
    const first = units.map((l) => l.description[lang].split('\n')[0]);
    assert.equal(new Set(first).size, units.length);
    units.forEach((l, i) => { assert.ok(first[i].includes(lang === 'en' ? 'Jeddah' : 'جدة'), l.id); assert.ok(first[i].includes(l.location.district[lang].replace(/^حي /, '')), l.id); });
  }
});

test('the photographs are still said to be of another building', () => {
  for (const l of units) { assert.match(l.description.en, /Kayan Residence.*not of this apartment/s, l.id); assert.match(l.description.ar, /كيان ريزيدنس.*ليست لهذه الشقة/s, l.id); }
});
