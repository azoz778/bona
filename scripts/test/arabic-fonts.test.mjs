// The Arabic letter files (24 Dec 2026): each face is two files, the letters our pages use (…-core.woff2, less than half
// the size) and the whole face for every other sign (Quran signs, other languages' letters, ligature signs). The browser
// takes the second one only for a page that has such a sign.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const css = read('src/styles/global.css');
const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, b]) => ({ family: b.match(/font-family:\s*"([^"]+)"/)[1], weight: b.match(/font-weight:\s*(\d+)/)[1], file: b.match(/url\("([^"]+)"\)/)[1], range: b.match(/unicode-range:\s*([^;]+);/)?.[1] }));
const signs = (range) => new Set(range.split(',').flatMap((r) => { const [a, b = a] = r.trim().slice(2).split('-').map((x) => parseInt(x, 16)); return Array.from({ length: b - a + 1 }, (_, i) => a + i); }));
const span = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const BLOCKS = [...span(0x600, 0x6ff), ...span(0x750, 0x77f), ...span(0x8a0, 0x8ff), ...span(0xfb50, 0xfdff), ...span(0xfe70, 0xfeff)];

for (const [family, weight, name] of [['IBM Plex Arabic', '400', 'plex-arabic-400'], ['IBM Plex Arabic', '500', 'plex-arabic-500'], ['Amiri', '700', 'amiri-700']]) {
  test(`${name}: a small file for our letters and the whole face for the rest, no sign in both, no Arabic sign in neither`, () => {
    const two = faces.filter((f) => f.family === family && f.weight === weight);
    assert.deepEqual(two.map((f) => f.file), [`/fonts/${name}-core.woff2`, `/fonts/${name}.woff2`]);
    const [core, rest] = two.map((f) => signs(f.range));
    assert.deepEqual([...core].filter((c) => rest.has(c)), [], 'a sign in both ranges');
    assert.deepEqual(BLOCKS.filter((c) => !core.has(c) && !rest.has(c)).map((c) => c.toString(16)), [], 'an Arabic sign in neither');
    for (const c of [...'ابتثجحخدذرزسشصضطظعغفقكلمنهويىةءآأؤإئپچژڤکگی ًٌٍَُِّْٰـ٠١٢٣٤٥٦٧٨٩،؛؟٪٫٬﷼', 0x20, 0xa0]) assert.ok(core.has(c.codePointAt?.(0) ?? c), `core has ${c}`);
    // U+0030 is in the range although the file has no zero: the browser then takes 0.5em for the unit `ch`, as with a face
    // without a range. Without it, lines with a max-width in ch came out 3 % wider.
    assert.deepEqual([...core].filter((c) => c > 0x20 && c < 0x7f), family === 'Amiri' ? [] : [0x30], 'brackets, digits and Latin stay with the other font (they would be drawn half and half)');
    const size = (f) => fs.statSync(new URL(`../../public${f}`, import.meta.url)).size;
    assert.ok(size(two[0].file) < size(two[1].file) / 2, 'less than half the size');
  });
}

test('Head: every preloaded font is a file the style sheet uses, and Arabic pages preload the small ones', () => {
  const loaded = [...read('src/components/seo/Head.astro').matchAll(/as="font"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(loaded.length >= 4);
  for (const f of loaded) assert.ok(faces.some((x) => x.file === f), f);
  assert.deepEqual(loaded.filter((f) => /plex|amiri/.test(f)), ['/fonts/plex-arabic-400-core.woff2', '/fonts/amiri-700-core.woff2']);
});
