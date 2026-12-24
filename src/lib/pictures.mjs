/**
 * Which file of a listing photo a browser may take, and how wide the photo is drawn (24 Dec 2026).
 *
 * Until then a photo had two files: the 400 px thumbnail and the full JPEG. Every phone, tablet and desktop needs a
 * little more than 400 px, so each took the full one: /properties/ was 15 MB on every device. Now a photo is offered as
 * WebP at 800, 1200, 1440 and 1600 px and at its full width (at most 2560):
 *   - own photos (/listings/..., /land/...): the build makes them from the JPEG it publishes (scripts/media/
 *     build-pictures.mjs), into /pictures/..., so a changed photo can never leave an old copy behind and a new listing
 *     needs nothing;
 *   - photos on TK's storage: scripts/media/storage-pictures.mjs uploads them beside the thumbnail and writes the real
 *     widths to src/data/storage-pictures.json. A photo that is not in that file keeps the old pair.
 *
 * `sizes` is the width the photo is DRAWN at, not the width of its box: under object-fit: cover a 16:9 photo in a 4:3
 * box is drawn a third wider than the box. So a 3x phone and a 2560 px screen never get a file below their pixels.
 * Pure functions, no imports: used by the pages, by the build hook and by the tests.
 */
/** @typedef {{ src: string, thumb?: string | null }} Img */
/** @typedef {{ w: number, h: number }} Size */
/** @typedef {{ own: Record<string, Size>, stored: Record<string, { original: Size, variants: Record<string, number>, phone?: number }> }} Sizes */

/** 1440: a 16:9 photo in a 4:3 card on a 390 px wide 3x phone is drawn 1400 px wide. */
export const WIDTHS = [800, 1200, 1440, 1600, 2560];
/** WebP quality: 78 keeps 96 to 100 % of the fine detail (measured), 82 for the files that fill a whole screen. */
export const quality = (/** @type {number} */ width) => (width > 1440 ? 82 : 78);

/** The files the build makes of an own photo `width` px wide, as [url, width], smallest first; the last is the full width. */
export function ownFiles(/** @type {string} */ src, /** @type {number} */ width) {
  const full = Math.min(width, WIDTHS[WIDTHS.length - 1]);
  // A step less than 5 % below the full width would be the same file twice.
  const steps = [...WIDTHS.filter((w) => w < full * 0.95), full];
  return steps.map((w) => /** @type {[string, number]} */ ([`/pictures${src.replace(/\.[a-z0-9]+$/i, '')}-${w}.webp`, w]));
}

const isOwn = (/** @type {Img} */ img) => img.src.startsWith('/');
/** The name a storage photo and its thumbnail share: the key of storage-pictures.json. */
export function storedName(/** @type {Img} */ img) {
  const file = (img.thumb || img.src).split('/').pop() ?? '';
  try { return decodeURIComponent(file).replace(/\.[a-z0-9]+$/i, ''); } catch { return ''; }
}
/** @returns {Size | null} */
function sizeOf(/** @type {Img} */ img, /** @type {Sizes} */ sizes) {
  const s = isOwn(img) ? sizes.own[img.src] : sizes.stored[storedName(img)]?.original;
  return s && s.w > 0 && s.h > 0 ? s : null;
}

/**
 * The home hero is 92svh tall and as wide as the screen: a phone shows only the middle quarter of a wide photo. The first
 * photo of a listing is therefore also made as a 7:10 cut from its middle, at full height. Null when there is less than a
 * tenth to cut away. HeroPhone: up to this shape of the screen the hero (screen / 0.92) is never wider than the cut.
 */
export const HERO_PHONE = '(max-aspect-ratio: 16/25)';
export function cutSize(/** @type {Size} */ { w, h }) {
  const width = Math.round(h * 0.7);
  return width < w * 0.9 ? { w: width, h } : null;
}
/** The address of that cut, or undefined: only for a photo without a focus point, because those are centred. */
export function phoneCut(/** @type {Img & { focus?: unknown }} */ img, /** @type {Sizes} */ sizes) {
  const size = sizeOf(img, sizes);
  if (img.focus || !size || !cutSize(size)) return undefined;
  if (isOwn(img)) return `/pictures${img.src.replace(/\.[a-z0-9]+$/i, '')}-phone.webp`;
  return img.thumb && sizes.stored[storedName(img)].phone ? img.thumb.replace(/\.[a-z0-9]+$/i, '-phone.webp') : undefined;
}

/** Every file of a photo as [url, real width], ascending, one per width; null when its size is not known. The thumbnail is
    not among them: it is at most 400 px on its LONG side, so a portrait photo's is only 200 to 360 px wide. */
export function candidates(/** @type {Img} */ img, /** @type {Sizes} */ sizes) {
  const size = sizeOf(img, sizes);
  if (!size) return null;
  /** @type {[string, number][]} */
  const all = [];
  if (isOwn(img)) all.push(...ownFiles(img.src, size.w));
  else if (img.thumb) for (const w of WIDTHS) { const real = sizes.stored[storedName(img)].variants[String(w)]; if (real) all.push([img.thumb.replace(/\.[a-z0-9]+$/i, `-${w}.webp`), real]); }
  const seen = new Set();
  return all.sort((a, b) => a[1] - b[1]).filter(([, w]) => !seen.has(w) && seen.add(w));
}

/**
 * The places a photo is shown in, widest screen first: `min` = from this viewport width, `box` = width / height of the
 * box, and the box width as `px`, `vw`, `vw` less `less` px, or `strip` (the gallery: its height is clamp(240px, min(68vh, 58vw), 720px)).
 * From src/styles/global.css and the grids of the pages: .wrap is min(1360px, 100vw) less twice clamp(1.25rem, 4vw,
 * 3rem), so 1264 px from 1360 on, at most 92vw below and at most 100vw - 40px on a phone. scripts/test/pictures.test.mjs recomputes every box.
 */
/** @type {Record<string, { min?: number, box: number, px?: number, vw?: number, less?: number, strip?: boolean, vh?: number }[]>} */
export const PLACES = {
  card: [{ min: 1360, px: 400, box: 4 / 3 }, { min: 1024, vw: 30, box: 4 / 3 }, { min: 640, vw: 46, box: 4 / 3 }, { vw: 100, less: 40, box: 4 / 3 }],
  cardWide: [{ min: 1360, px: 616, box: 3 / 2 }, { min: 768, vw: 46, box: 3 / 2 }, { vw: 100, less: 40, box: 3 / 2 }],
  strip: [{ min: 640, strip: true, box: 3 / 2 }, { vw: 88, box: 4 / 3 }],
  // The home hero: the whole screen wide, 92svh tall, and it zooms to 1.12.
  hero: [{ vw: 112, vh: 104, box: 0 }],
  // Editorial 4:5 photos in 5 of 12 columns; `portraitTall` and `band` sit in .parallax, which draws them 118 % tall.
  portrait: [{ min: 1360, px: 508, box: 4 / 5 }, { min: 1024, vw: 38, box: 4 / 5 }, { vw: 100, less: 40, box: 4 / 5 }],
  portraitTall: [{ min: 1360, px: 508, box: 4 / 5 / 1.18 }, { min: 1024, vw: 38, box: 4 / 5 / 1.18 }, { vw: 100, less: 40, box: 4 / 5 / 1.18 }],
  band: [{ min: 768, vw: 100, box: 21 / 9 / 1.18 }, { vw: 100, box: 16 / 9 / 1.18 }],
  tour: [{ min: 1360, px: 1264, box: 16 / 9 }, { min: 768, vw: 93, box: 16 / 9 }, { vw: 100, box: 16 / 10 }],
};
/** On a screen with large pixels a file only a little wider than its place is drawn softer than the full photo was: 1200 px
    drawn at 1080 is 2 dB further from the ideal picture, 1440 is as good (measured 24 Dec 2026). So from a tablet on the
    larger places ask for a quarter more. A card needs no more (its smallest file is far wider), nor does a phone. */
const more = (/** @type {string} */ place, /** @type {number | undefined} */ min) => (min && place !== 'card' ? 1.25 : 1);
const up = (/** @type {number} */ n) => Math.ceil(n * 10 - 1e-6) / 10;

/** `sizes` for a photo of this shape (width / height) in a place. */
function sizesFor(/** @type {string} */ place, /** @type {number} */ aspect) {
  return PLACES[place].map(({ min, box, px, vw = 0, less, vh, strip }) => {
    const f = Math.max(1, aspect / box) * more(place, min), at = min ? `(min-width: ${min}px) ` : '';
    // The strip's box is 1.5 times its height wide; the plain vw entry after it is for a browser without clamp() here.
    if (strip) return `${at}clamp(${Math.ceil(360 * f)}px, min(${up(102 * f)}vh, ${up(87 * f)}vw), ${Math.ceil(1080 * f)}px), ${at}${up(87 * f)}vw`;
    if (vh) return `max(${vw}vw, ${up(vh * aspect)}vh)`;
    if (less) return `${at}calc(${up(vw * f)}vw - ${Math.floor(less * f)}px)`;
    return at + (px ? `${Math.ceil(px * f - 1e-6)}px` : `${up(vw * f)}vw`);
  }).join(', ');
}

/** `srcset` and `sizes` of a listing photo in a place; both undefined for a photo of unknown size without a thumbnail. */
export function pictureAttrs(/** @type {Img} */ img, /** @type {string} */ place, /** @type {Sizes} */ sizes) {
  const size = sizeOf(img, sizes), files = candidates(img, sizes);
  if (size && files?.length) return { srcset: files.map(([u, w]) => `${u} ${w}w`).join(', '), sizes: sizesFor(place, size.w / size.h) };
  if (!img.thumb) return { srcset: undefined, sizes: undefined };
  return { srcset: `${img.thumb} 400w, ${img.src} 1920w`, sizes: sizesFor(place, 16 / 9) };
}

/** One file for a video poster, which has no srcset: at most 1600 px, else the JPEG when the size is not known. */
export function posterFor(/** @type {Img} */ img, /** @type {Sizes} */ sizes) {
  const files = candidates(img, sizes)?.filter(([, w]) => w <= 1600);
  return files?.length ? files[files.length - 1][0] : img.src;
}
