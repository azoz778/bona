// The sizes of a listing photo (src/lib/pictures.mjs). Until 24 Dec 2026 a photo came as a 400 px thumbnail or as the
// full JPEG, so every phone, tablet and desktop took the full one: /properties/ was 15 MB. The rule now: a photo is
// offered at 800, 1200 and 1600 px and at its full width, and `sizes` says how wide it is really DRAWN (object-fit:
// cover draws a wide photo wider than its box), so that the file the browser picks is never smaller than the pixels it
// fills on a 3x phone or on a 2560 px screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownFiles, candidates, pictureAttrs, phoneCut, posterFor, PLACES } from '../../src/lib/pictures.mjs';

const own = { src: '/listings/villa-a/01.jpg', thumb: '/listings/villa-a/01-thumb.webp' };
const stored = { src: 'https://tk-storage.azoz.uk/tk-estate-media/media/x/pool%20side-1a2b.jpg', thumb: 'https://tk-storage.azoz.uk/tk-estate-media/website-thumbs/pool%20side-1a2b.webp' };
const sizes = {
  own: { '/listings/villa-a/01.jpg': { w: 1920, h: 1080 }, '/listings/villa-a/02.jpg': { w: 1332, h: 999 }, '/land/map/LND-015.jpg': { w: 1024, h: 768 } },
  stored: { 'pool side-1a2b': { original: { w: 2560, h: 1920 }, variants: { 800: 800, 1200: 1200, 1600: 1600, 2560: 2560 } }, small: { original: { w: 700, h: 500 }, variants: { 800: 700, 1200: 700, 1600: 700, 2560: 700 } } },
};

test('own photo: 800, 1200, 1440, 1600 and the full width, in the folder that only the build writes', () => {
  assert.deepEqual(ownFiles('/listings/villa-a/01.jpg', 1920), [
    ['/pictures/listings/villa-a/01-800.webp', 800], ['/pictures/listings/villa-a/01-1200.webp', 1200], ['/pictures/listings/villa-a/01-1440.webp', 1440],
    ['/pictures/listings/villa-a/01-1600.webp', 1600], ['/pictures/listings/villa-a/01-1920.webp', 1920]]);
  assert.deepEqual(ownFiles('/land/map/LND-015.jpg', 1024).map(([, w]) => w), [800, 1024], 'never wider than the photo');
  assert.deepEqual(ownFiles('/listings/a/01.jpg', 1210).map(([, w]) => w), [800, 1210], 'two files of nearly the same width are one');
  assert.deepEqual(ownFiles('/listings/a/01.jpg', 4000).map(([, w]) => w), [800, 1200, 1440, 1600, 2560], 'nothing above 2560');
});

test('candidates: ascending real widths, no JPEG and no thumbnail among them (a portrait thumbnail is only 200 to 360 px wide)', () => {
  assert.deepEqual(candidates(own, sizes).map(([, w]) => w), [800, 1200, 1440, 1600, 1920]);
  assert.deepEqual(candidates(stored, sizes).map(([u, w]) => [u.split('/').pop(), w]), [
    ['pool%20side-1a2b-800.webp', 800], ['pool%20side-1a2b-1200.webp', 1200], ['pool%20side-1a2b-1600.webp', 1600], ['pool%20side-1a2b-2560.webp', 2560]]);
  const small = { src: 'https://tk-storage.azoz.uk/tk-estate-media/media/x/small.jpg', thumb: 'https://tk-storage.azoz.uk/tk-estate-media/website-thumbs/small.webp' };
  assert.deepEqual(candidates(small, sizes).map(([, w]) => w), [700], 'files of the same width are offered once');
  assert.deepEqual(candidates({ src: '/land/map/LND-015.jpg', thumb: null }, sizes).map(([, w]) => w), [800, 1024], 'a map drawing has no thumbnail');
});

test('a photo whose size is not known keeps the old pair, so a new listing never breaks', () => {
  const unknown = { src: 'https://tk-storage.azoz.uk/tk-estate-media/media/x/new.jpg', thumb: 'https://tk-storage.azoz.uk/tk-estate-media/website-thumbs/new.webp' };
  assert.equal(candidates(unknown, sizes), null);
  assert.deepEqual(pictureAttrs(unknown, 'card', sizes), { srcset: `${unknown.thumb} 400w, ${unknown.src} 1920w`, sizes: '(min-width: 1360px) 534px, (min-width: 1024px) 40vw, (min-width: 640px) 61.4vw, calc(133.4vw - 53px)' }, 'taken as a 16:9 photo');
  assert.deepEqual(pictureAttrs({ src: '/listings/new/01.jpg', thumb: null }, 'card', sizes), { srcset: undefined, sizes: undefined });
  assert.equal(posterFor(unknown, sizes), unknown.src);
});

/** The width, in CSS px, that a sizes list declares at a viewport, evaluated as a browser does (first entry that fits). */
function declared(list, vw, vh) {
  const len = (s) => { const js = s.replace(/calc\(/g, '(').replace(/clamp\(/g, 'C(').replace(/min\(/g, 'Math.min(').replace(/max\(/g, 'Math.max(').replace(/([\d.]+)vw/g, (_, n) => `${(+n * vw) / 100}`).replace(/([\d.]+)vh/g, (_, n) => `${(+n * vh) / 100}`).replace(/([\d.]+)px/g, '$1'); return Function('C', `return ${js}`)((a, b, c) => Math.max(a, Math.min(b, c))); };
  for (const e of list.split(/,\s*(?![^()]*\))(?![^(]*\([^()]*\)[^()]*\))/)) {
    const m = e.match(/^\(min-width: (\d+)px\) (.+)$/);
    if (!m) return len(e);
    if (vw >= +m[1]) return len(m[2]);
  }
  throw new Error(`no entry fits ${vw}: ${list}`);
}
const content = (vw) => Math.min(1360, vw) - 2 * Math.max(20, Math.min(0.04 * vw, 48)); // .wrap in global.css
const cols = (vw, n, gap = 32) => (content(vw) - gap * (n - 1)) / n;
const half = (vw) => { const c = cols(vw, 12); return c * 5 + 32 * 4; };
/** The real box of each place, [width, height] in CSS px, from the layout; `zoom` = the largest scale it is shown at. */
const BOX = {
  card: (vw) => { const w = cols(vw, vw >= 1024 ? 3 : vw >= 640 ? 2 : 1); return [w, (w * 3) / 4]; },
  cardWide: (vw) => { const w = cols(vw, vw >= 768 ? 2 : 1); return [w, (w * 2) / 3]; },
  strip: (vw, vh) => { if (vw < 640) return [0.88 * vw, 0.66 * vw]; const h = Math.max(240, Math.min(0.68 * vh, 0.58 * vw, 720)); return [1.5 * h, h]; },
  hero: (vw, vh) => [vw * 1.12, 0.92 * vh * 1.12],
  portrait: (vw) => { const w = vw >= 1024 ? half(vw) : content(vw); return [w, w / 0.8]; },
  portraitTall: (vw) => { const w = vw >= 1024 ? half(vw) : content(vw); return [w, (w / 0.8) * 1.18]; },
  band: (vw) => [vw, (vw >= 768 ? (vw * 9) / 21 : (vw * 9) / 16) * 1.18],
  tour: (vw) => (vw < 768 ? [vw, (vw * 10) / 16] : [content(vw), (content(vw) * 9) / 16]),
};
const SCREENS = [[360, 780, 3], [390, 844, 3], [430, 932, 3], [500, 900, 2], [639, 900, 2], [640, 900, 2], [768, 1024, 2], [820, 1180, 2], [1023, 768, 2], [1024, 768, 2], [1280, 800, 1], [1359, 900, 1], [1440, 900, 1], [1440, 900, 2], [1920, 1080, 1], [2560, 1440, 1]];

test('every place: the declared width is never below the width the photo is drawn at, nor far above it', () => {
  assert.deepEqual(Object.keys(PLACES).sort(), Object.keys(BOX).sort());
  for (const place of Object.keys(PLACES)) for (const [w, h] of [[1920, 1080], [1600, 1200], [1500, 1000], [1000, 1250], [2000, 850]]) {
    const src = `/listings/t/${w}x${h}.jpg`;
    const list = pictureAttrs({ src, thumb: null }, place, { own: { [src]: { w, h } }, stored: {} }).sizes;
    for (const [vw, vh] of SCREENS) {
      const [bw, bh] = BOX[place](vw, vh), drawn = Math.max(bw, (bh * w) / h), got = declared(list, vw, vh);
      assert.ok(got >= drawn - 1, `${place} ${w}x${h} at ${vw}x${vh}: declares ${got.toFixed(0)} px, drawn ${drawn.toFixed(0)} px`);
      // A file a little wider than its place is drawn soft on a screen with large pixels: 25 % more keeps it as sharp as the
      // full photo was (measured 24 Dec 2026). Asked of every computer; not of a card, whose file is far wider anyway, nor of a phone.
      const extra = place === 'card' || place === 'hero' ? 1 : 1.25, more = vw >= 1024 ? extra : 1;
      assert.ok(got >= drawn * more - 1, `${place} ${w}x${h} at ${vw}x${vh}: declares ${got.toFixed(0)} px, wanted ${(drawn * more).toFixed(0)} px`);
      assert.ok(got <= drawn * 1.3 * (vw >= 640 ? extra : 1) + 1, `${place} ${w}x${h} at ${vw}x${vh}: declares ${got.toFixed(0)} px, far above ${drawn.toFixed(0)} px`);
    }
  }
});

test('the file a browser picks fills the drawn pixels on a 3x phone and on a 2560 screen, and is not the full photo on a card', () => {
  for (const [vw, vh, dpr] of SCREENS) for (const [w, h] of [[1920, 1080], [1920, 1280], [1920, 1440]]) {
    const src = '/listings/t/p.jpg', s = { own: { [src]: { w, h } }, stored: {} };
    const need = declared(pictureAttrs({ src, thumb: null }, 'card', s).sizes, vw, vh) * dpr;
    const picked = candidates({ src, thumb: '/listings/t/p-thumb.webp' }, s).map(([, x]) => x).find((x) => x >= need);
    if (vw === 390 || vw === 360) assert.ok(picked <= 1440, `card ${w}x${h} on a ${vw} px phone takes ${picked}, not the 1600 file`);
    assert.ok(picked >= 800 && picked <= 1600, `card ${w}x${h} at ${vw}@${dpr}: needs ${need.toFixed(0)}, picks ${picked}`);
  }
});

test('a small photo with one file only is offered as that file, never as the old pair', () => {
  const s = { own: { '/listings/t/s.jpg': { w: 450, h: 600 } }, stored: {} };
  assert.equal(pictureAttrs({ src: '/listings/t/s.jpg', thumb: '/listings/t/s-thumb.webp' }, 'card', s).srcset, '/pictures/listings/t/s-450.webp 450w');
});

test('home hero on a phone: a 7:10 cut of the middle, only for a photo without a focus point of its own', () => {
  const s = { own: { '/listings/villa-a/01.jpg': { w: 1920, h: 1080 }, '/listings/t/tall.jpg': { w: 1000, h: 2000 } }, stored: { 'pool side-1a2b': { original: { w: 2560, h: 1920 }, variants: { 800: 800 }, phone: 1120 }, old: { original: { w: 9, h: 9 }, variants: {} } } };
  assert.equal(phoneCut(own, s), '/pictures/listings/villa-a/01-phone.webp');
  assert.equal(phoneCut({ ...own, focus: { x: 0.2, y: 0.5 } }, s), undefined, 'the cut is from the middle');
  assert.equal(phoneCut(stored, s), 'https://tk-storage.azoz.uk/tk-estate-media/website-thumbs/pool%20side-1a2b-phone.webp');
  assert.equal(phoneCut({ ...stored, thumb: stored.thumb.replace('pool%20side-1a2b', 'old') }, s), undefined, 'not made yet');
  assert.equal(phoneCut({ src: '/listings/t/tall.jpg' }, s), undefined, 'a photo taller than the cut has nothing to cut');
});

test('poster of a video: a middle-size file, not the full JPEG', () => {
  assert.equal(posterFor(own, sizes), '/pictures/listings/villa-a/01-1600.webp');
  assert.equal(posterFor({ src: '/listings/villa-a/02.jpg', thumb: null }, sizes), '/pictures/listings/villa-a/02-1332.webp');
});
