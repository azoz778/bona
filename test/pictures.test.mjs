/**
 * The built site: listing photos are offered in the middle sizes, and every file a page names is there.
 * Runs before the deploy uploads dist/, so a photo without its files can never go live as a broken picture.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { phoneCut } from '../src/lib/pictures.mjs';
import { measureOwn } from '../scripts/media/build-pictures.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
assert.ok(existsSync(path.join(dist, 'index.html')), `dist/ is missing — run \`npm run build\` first (looked in ${dist})`);
const read = (p) => readFileSync(path.join(dist, p, 'index.html'), 'utf8').replaceAll('&#38;', '&').replaceAll('&amp;', '&');
const pages = readdirSync(dist, { recursive: true }).filter((f) => f.endsWith('index.html')).map((f) => path.dirname(f));
const sources = (html) => [...html.matchAll(/<source\b[^>]*>/g)].map((m) => m[0]);
const imgs = (html) => [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const files = (srcset) => (srcset ?? '').split(/,\s+/).filter(Boolean).map((c) => { const [u, w] = c.trim().split(/\s+/); return { u, w: parseInt(w, 10) }; });

const named = new Map();
for (const p of pages) for (const tag of [...imgs(read(p)), ...sources(read(p))]) for (const { u, w } of [...files(attr(tag, 'srcset')), ...files(attr(tag, 'data-srcset'))]) if (u.startsWith('/')) named.set(u, w);

test('every own file in a srcset is in dist/, really as wide as the page says', async () => {
  assert.ok([...named.keys()].some((u) => u.startsWith('/pictures/')), 'the pages name the middle sizes');
  const wrong = [];
  for (const [u, w] of named) {
    const file = path.join(dist, decodeURIComponent(u));
    if (!existsSync(file)) { wrong.push(`${u}: not in dist/`); continue; }
    const m = await sharp(file).metadata();
    if (u.startsWith('/pictures/') && w && m.width !== w) wrong.push(`${u}: ${m.width} px, the page says ${w}`);
  }
  assert.deepEqual(wrong, []);
});

test('no photo is offered as a full JPEG next to a thumbnail: own photos come in the middle sizes', () => {
  for (const p of ['properties', 'ar/properties', '.', 'ar']) {
    const cards = imgs(read(p)).filter((t) => /(?:data-)?srcset="[^"]*\/listings\//.test(t));
    assert.ok(cards.length, `${p}: own photos on the page`);
    for (const t of cards) assert.doesNotMatch(attr(t, 'srcset') ?? attr(t, 'data-srcset'), /\.jpe?g \d+w/i, `${p}: ${t.slice(0, 160)}`);
  }
});

test('the photos beside a text (home, About, Sell) and the video and tour covers are not the full JPEG either', () => {
  for (const p of ['about', 'sell', 'ar/about', 'ar/sell']) for (const t of imgs(read(p)).filter((t) => /src="(?:\/listings\/|https:\/\/tk-storage)/.test(t))) assert.ok(attr(t, 'srcset'), `${p}: ${t.slice(0, 160)}`);
  for (const p of pages) for (const [, poster] of read(p).matchAll(/<video\b[^>]*\sposter="(\/[^"]+)"/g)) assert.ok(existsSync(path.join(dist, decodeURIComponent(poster))), `${p}: ${poster}`);
});

test('home hero: a phone gets the 7:10 cut of a photo that has one; only the first slide loads with the page', async () => {
  const listings = JSON.parse(readFileSync(path.join(root, 'src', 'data', 'listings.json'), 'utf8'));
  const sizes = { own: await measureOwn(path.join(root, 'public'), listings), stored: JSON.parse(readFileSync(path.join(root, 'src', 'data', 'storage-pictures.json'), 'utf8')) };
  for (const p of ['.', 'ar']) {
    const slides = read(p).match(/<div class="hero-slide[^"]*"[\s\S]*?<\/div>/g) ?? [];
    assert.ok(slides.length >= 1 && slides.length <= 3);
    for (const [i, s] of slides.entries()) {
      const src = attr(imgs(s)[0], i ? 'data-src' : 'src'), photo = listings.flatMap((l) => l.images ?? []).find((x) => x.src === src), [cut] = sources(s);
      assert.equal(cut && attr(cut, i ? 'data-srcset' : 'srcset'), phoneCut(photo, sizes), `${p} slide ${i + 1}: ${src}`);
      if (cut) { assert.equal(attr(cut, 'media'), '(max-aspect-ratio: 16/25)'); assert.match(attr(cut, i ? 'data-srcset' : 'srcset'), /-phone\.webp$/); }
      if (i) for (const t of [cut, ...imgs(s)].filter(Boolean)) assert.equal(attr(t, 'src') ?? attr(t, 'srcset'), undefined, `${p} slide ${i + 1} waits`);
    }
  }
});

test('the size of the pictures folder stays far below the 1 GB limit of GitHub Pages', async () => {
  let bytes = 0;
  const { statSync } = await import('node:fs');
  for (const f of readdirSync(dist, { recursive: true, withFileTypes: true })) if (f.isFile()) bytes += statSync(path.join(f.parentPath, f.name)).size;
  assert.ok(bytes < 700e6, `dist/ is ${Math.round(bytes / 1e6)} MB`);
});
