/**
 * Bona Reach PR 1: the district alias map (lib/reach/districts.mjs). Pure: no I/O but the committed listings.json,
 * which the map is checked against (every district a Bona listing names must resolve to itself in both languages).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { canonicalDistrict, sameDistrict, districtParts, canonicalCity, sameCity, DISTRICT_ALIASES } from '../lib/reach/districts.mjs';
import { WORKTREE_LISTINGS } from '../lib/inventory.mjs';

const listings = JSON.parse(fs.readFileSync(WORKTREE_LISTINGS, 'utf8'));

test('one district however it is spelt: Al-/El-/Ash- prefixes, «حي» and "District", numbered parts, Arabic letter forms', () => {
  const shati = ['Al Shati', 'Al-Shati', 'al shati', 'Shati', 'El Shati', 'Ash-Shati', 'Al Shati 1', 'Al-Shati District', 'AL SHATI 6',
    'الشاطئ', 'الشاطي', 'حي الشاطئ', 'الشاطئ 2', 'Al Shatea', "Al-Shate'a", 'شاطئ'];
  for (const s of shati) assert.ok(sameDistrict(s, 'Al Shati'), s);
  assert.ok(sameDistrict('Al Khalidiyah', 'الخالدية'));
  assert.ok(sameDistrict('Khalidiya', 'الخالديه'));
  assert.ok(sameDistrict('Al Rawdah', 'الروضة'));
  assert.ok(sameDistrict('Rawda', 'Al-Rawdah'));
  assert.ok(sameDistrict('North Obhur', 'أبحر'));
  assert.ok(sameDistrict('Obhur', 'ابحر الشمالية'));
  assert.ok(sameDistrict('Al-Salama', 'السلامة'));
  assert.ok(sameDistrict('Al Salamah', 'Al-Salama'));
  assert.ok(sameDistrict('Al Nuzhah', 'النزهة'));
  assert.ok(sameDistrict('Durrat Al Basateen', 'درة البساتين'));
  assert.ok(sameDistrict('Al-Wareef', 'الوريف'));
});

test('different districts never match, and nothing matches nothing', () => {
  for (const [a, b] of [['Al Shati', 'Al Salamah'], ['Al Salam', 'Al Salamah'], ['Al Rawdah', 'Al Rayyan'], ['Durrat Al Basateen', 'Al Basateen'],
    ['Durrat Al Basateen', 'Durrat Al Arous'], ['Al Nahda', 'Al Nuzhah'], ['Al Shati', 'Al Khalidiyah']]) {
    assert.equal(sameDistrict(a, b), false, `${a} / ${b}`);
  }
  for (const empty of ['', '   ', null, undefined, 'District', 'حي', 'Al', 'ال', '11', 42, {}]) {
    assert.equal(canonicalDistrict(empty), null, JSON.stringify(empty));
    assert.equal(sameDistrict(empty, empty), false, JSON.stringify(empty));
  }
});

test('a listing district of several parts matches any of them ("Al Shati, Corniche", "Al-Lulu\', North Obhur")', () => {
  assert.deepEqual(districtParts('Al Shati, Corniche'), ['Al Shati', 'Corniche']);
  assert.deepEqual(districtParts('حي اللؤلؤ، أبحر الشمالية'), ['حي اللؤلؤ', 'أبحر الشمالية']);
  assert.ok(sameDistrict('Corniche', 'Al Shati, Corniche'));
  assert.ok(sameDistrict('Al Shati', 'Al Shati, Corniche'));
  assert.ok(sameDistrict('Obhur', "Al-Lulu', North Obhur"));
  assert.ok(sameDistrict('اللؤلؤ', "Al-Lulu', North Obhur"));
  assert.equal(sameDistrict('Al Rawdah', 'Al Shati, Corniche'), false);
});

test('every Bona listing district resolves in both languages to the same district', () => {
  for (const l of listings) {
    const d = l.location?.district;
    if (!d?.en || !d?.ar) continue;
    // A single-part district: its English and Arabic names are one district.
    if (districtParts(d.en).length === 1 && districtParts(d.ar).length === 1 && !/\d/.test(d.en)) {
      assert.ok(sameDistrict(d.en, d.ar), `${l.id}: ${d.en} / ${d.ar}`);
    }
    assert.ok(canonicalDistrict(districtParts(d.en)[0]) || /\d/.test(d.en), `${l.id}: ${d.en} has a canonical form`);
  }
});

test('the alias table is data only: every canonical name and alias is a non-empty string, and no alias names two districts', () => {
  const seen = new Map();
  for (const [canonical, aliases] of Object.entries(DISTRICT_ALIASES)) {
    assert.ok(typeof canonical === 'string' && canonical.trim());
    for (const a of [canonical, ...aliases]) {
      assert.ok(typeof a === 'string' && a.trim(), `${canonical}: ${JSON.stringify(a)}`);
      const key = canonicalDistrict(a);
      assert.ok(key, `${canonical}: ${a} folds to something`);
      if (seen.has(key)) assert.equal(seen.get(key), canonicalDistrict(canonical), `${a} is in ${canonical} and in another district`);
      else seen.set(key, canonicalDistrict(canonical));
    }
  }
});

test('cities: Jeddah, Riyadh, Medina and the cities abroad, in either language; a country names its city', () => {
  assert.equal(canonicalCity('جدة'), canonicalCity('Jeddah'));
  assert.equal(canonicalCity('jeddah'), 'jeddah');
  assert.equal(canonicalCity('جده'), 'jeddah');
  assert.equal(canonicalCity('الرياض'), 'riyadh');
  assert.equal(canonicalCity('Al Madinah Al Munawwarah'), 'medina');
  assert.equal(canonicalCity('المدينة المنورة'), 'medina');
  assert.equal(canonicalCity('مسقط'), 'muscat');
  assert.equal(canonicalCity('Dubai'), 'dubai');
  assert.equal(canonicalCity(''), null);
  assert.equal(canonicalCity(null), null);
  assert.ok(sameCity('Muscat', { city: { en: 'Muscat', ar: 'مسقط' }, country: { en: 'Oman', ar: 'عُمان' } }));
  assert.ok(sameCity('Oman', { city: { en: 'Muscat', ar: 'مسقط' }, country: { en: 'Oman', ar: 'عُمان' } }), 'the country names it');
  assert.ok(sameCity('London', { city: { en: 'London', ar: 'لندن' }, country: { en: 'United Kingdom', ar: 'المملكة المتحدة' } }));
  assert.equal(sameCity('Jeddah', { city: { en: 'Riyadh', ar: 'الرياض' }, country: { en: 'Saudi Arabia', ar: 'المملكة العربية السعودية' } }), false);
  assert.equal(sameCity('Saudi Arabia', { city: { en: 'Riyadh', ar: 'الرياض' }, country: { en: 'Saudi Arabia', ar: 'المملكة العربية السعودية' } }), false,
    'Saudi Arabia is no city: a Saudi need still names its city (Jeddah by default)');
});
