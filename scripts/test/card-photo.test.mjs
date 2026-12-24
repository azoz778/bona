// The photo flies from a card into the listing page and back (shared-element transition). Until 24 Dec 2026 both places took
// the same JPEG, so it was always there at the page swap. Now each place takes the file that fits it: until the new one has
// arrived, the file that was already on the screen stands in its place (src/scripts/card-photo.js), never an empty box.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { carryPhoto } from '../../src/scripts/card-photo.js';

const HERE = 'https://bona-real-estate.com', url = (p) => new URL(p, HERE);
const img = (file, { done = true, position = '' } = {}) => ({ currentSrc: file ? `${HERE}/pictures/${file}` : '', complete: done, naturalWidth: done && file ? 800 : 0, style: { objectPosition: position, background: '' } });
/** A page with cards ([path, img]) and perhaps a gallery whose first photo is `gallery`. */
const page = (cards = [], gallery) => ({
  querySelectorAll: (q) => { assert.equal(q, '[data-listing] a[href] img'); return cards.map(([path, im]) => Object.assign(im, { closest: () => ({ getAttribute: () => path }) })); },
  querySelector: (q) => { assert.equal(q, '[data-strip] img'); return gallery ?? null; },
});

test('card to listing page: the file of the clicked card stands in the new gallery, at the same place of the photo', () => {
  const to = img('', { done: false, position: '20% 50%' });
  carryPhoto(page([['/properties/b/', img('b-800.webp')], ['/properties/a/', img('a-800.webp')]]), page([], to), url('/properties/'), url('/properties/a/'));
  assert.equal(to.style.background, `url("${HERE}/pictures/a-800.webp") 20% 50% / cover no-repeat`);
});

test('listing page back to the list: the file of the gallery stands in the card of that listing, and only there', () => {
  const a = img('', { done: false }), b = img('', { done: false });
  carryPhoto(page([], img('a-1440.webp')), page([['/ar/properties/a/', a], ['/ar/properties/b/', b]]), url('/ar/properties/a/?from=x'), url('/ar/properties/'));
  assert.equal(a.style.background, `url("${HERE}/pictures/a-1440.webp") center / cover no-repeat`);
  assert.equal(b.style.background, '');
});

test('nothing to carry: a card without a loaded photo, another page, a listing without photos', () => {
  const to = img('', { done: false });
  carryPhoto(page([['/properties/a/', img('a-800.webp', { done: false })]]), page([], to), url('/'), url('/properties/a/'));
  carryPhoto(page([['/properties/b/', img('b-800.webp')]]), page([], to), url('/'), url('/properties/a/'));
  carryPhoto(page(), page([], to), url('/about/'), url('/properties/a/'));
  assert.equal(to.style.background, '');
  assert.doesNotThrow(() => carryPhoto(page([['/properties/a/', img('a.webp')]]), page(), url('/'), url('/properties/a/')));
});

test('a file name with a quote or a bracket cannot leave the url()', () => {
  const to = img('', { done: false }), from = img('x'); from.currentSrc = `${HERE}/pictures/a")b.webp`;
  carryPhoto(page([['/properties/a/', from]]), page([], to), url('/'), url('/properties/a/'));
  assert.equal(to.style.background, `url("${HERE}/pictures/a%22)b.webp") center / cover no-repeat`);
});

test('every page listens for it before the swap, and the names it looks for are in the card and the gallery', () => {
  const read = (p) => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
  assert.match(read('layouts/Base.astro'), /document\.addEventListener\('astro:before-swap', e => carryPhoto\(document, e\.newDocument, e\.from, e\.to\)\)/);
  assert.match(read('components/ListingCard.astro'), /<article[^>]*data-listing[\s\S]*?<a href=\{href\}[\s\S]*?<img /);
  assert.match(read('components/Gallery.astro'), /<div[^>]* data-strip /);
});
