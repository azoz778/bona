// Montserrat 600 (chips, labels, buttons) comes about 1 s after the first picture of the page on a slow phone. Until 24 Dec 2026
// the phone's own font stood in for it: narrower, so the filter row of the English list broke differently and the whole list
// jumped 43 px when the real letters came. Now the 400 file stands in, which every English page has loaded by then.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const css = read('src/styles/global.css');
const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, b]) => ({ family: b.match(/font-family:\s*"([^"]+)"/)[1], weight: b.match(/font-weight:\s*(\d+)/)[1], file: b.match(/url\("([^"]+)"\)/)?.[1], adjust: parseFloat(b.match(/size-adjust:\s*([\d.]+)%/)?.[1]) }));
const names = (stack) => stack.split(',').map((f) => f.trim().replaceAll('"', ''));
const preloaded = [...read('src/components/seo/Head.astro').matchAll(/as="font"[^>]*href="([^"]+)"/g)].map((m) => m[1]);

test('property list: while Montserrat 600 is on its way, a preloaded Montserrat file stands in for it, just as wide', () => {
  const rule = css.match(/html\[dir="ltr"\] \[data-properties\]\s*\{([^}]*)\}/)?.[1] ?? '';
  const [first, second] = names(rule.match(/--font-sans:\s*([^;]+);/)?.[1] ?? '');
  assert.match(rule, /font-family:\s*var\(--font-sans\)/, 'also for the texts that take the font of the page (prices)');
  assert.match(read('src/components/pages/PropertiesPage.astro'), /<section[^>]*\sdata-properties\s/);
  assert.equal(first, 'Montserrat');
  const standIn = faces.filter((f) => f.family === second);
  assert.equal(standIn.length, 1, `the font after Montserrat is one of our own faces, not the phone's font (${second})`);
  assert.equal(standIn[0].weight, '600', 'named as 600, so the browser does not thicken the letters itself');
  assert.equal(standIn[0].file, faces.find((f) => f.family === 'Montserrat' && f.weight === '400').file);
  assert.ok(preloaded.includes(standIn[0].file), 'a file that is not preloaded comes too late to stand in');
  // The 600 letters are 1.8 % wider than the 400 letters in our capitals (chips, labels, buttons), 3.0 % in other texts.
  assert.ok(standIn[0].adjust >= 101.8 && standIn[0].adjust <= 103, `size-adjust ${standIn[0].adjust} %`);
});

// Everywhere else the font stack stays as it was. An Arabic page would fetch the 400 file for nothing (its letters are in no
// Montserrat file), and the home page never had this jump.
test('no other page names the stand-in', () => {
  const theme = names(css.match(/@theme\s*\{[\s\S]*?--font-sans:\s*([^;]+);/)[1]);
  assert.deepEqual(theme, ['Montserrat', 'ui-sans-serif', 'system-ui', 'sans-serif']);
  assert.equal(css.split('"Montserrat Stand-in"').length - 1, 2, 'once in the face, once in the rule of the property list');
});
