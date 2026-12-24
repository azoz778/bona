// The middle sizes of the photos on TK's storage (scripts/media/storage-pictures.mjs), with a storage in memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { completePhotos, photosOf } from '../media/storage-pictures.mjs';

const B = 'https://tk-storage.azoz.uk/tk-estate-media';
const jpeg = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: '#864' } }).jpeg().toBuffer();
const webp = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: '#864' } }).webp().toBuffer();
function memory(files) {
  const store = new Map(Object.entries(files)), puts = [];
  return { store, puts, io: {
    get: async (url) => { const b = store.get(url); if (!b) throw new Error(`GET ${url} -> 404`); return b; },
    exists: async (url) => store.has(url),
    put: async (url, body) => { assert.ok(!store.has(url), `never writes over ${url}`); store.set(url, body); puts.push(url.slice(B.length + 16)); },
  } };
}
const listings = [{ id: 'A', images: [
  { src: `${B}/media/x/pool%20side.jpg`, thumb: `${B}/website-thumbs/pool%20side.webp` }, { src: '/listings/a/01.jpg', thumb: '/listings/a/01-thumb.webp' },
  { src: `${B}/media/x/nothumb.jpg`, thumb: null }, { src: 'https://le-de.cdn-website.com/a.jpg', thumb: 'https://le-de.cdn-website.com/a-t.jpg' }] },
{ id: 'B', images: [{ src: `${B}/media/x/pool%20side.jpg`, thumb: `${B}/website-thumbs/pool%20side.webp` }] }];

test('photosOf: each photo on the storage once; no own photo, no other host, none without a thumbnail', () => {
  assert.deepEqual(photosOf(listings), [{ name: 'pool side', src: `${B}/media/x/pool%20side.jpg`, thumb: `${B}/website-thumbs/pool%20side.webp`, first: true }]);
  assert.equal(photosOf([{ images: [listings[0].images[1], listings[0].images[0]] }])[0].first, false, 'not the first photo of a listing');
  assert.equal(photosOf([{ images: [{ ...listings[0].images[0], focus: { x: 0, y: 0 } }] }])[0].first, false, 'its focus point is not the middle');
});

test('makes what is missing, never writes over a file, and records the real widths', async () => {
  const { io, puts, store } = memory({ [`${B}/media/x/pool%20side.jpg`]: await jpeg(1920, 1440), [`${B}/website-thumbs/pool%20side-800.webp`]: await webp(799, 599) });
  const { known, failed } = await completePhotos(photosOf(listings), {}, io);
  assert.deepEqual(failed, []);
  assert.deepEqual(puts.sort(), ['pool%20side-1200.webp', 'pool%20side-1440.webp', 'pool%20side-1600.webp', 'pool%20side-2560.webp', 'pool%20side-phone.webp']);
  assert.deepEqual(known, { 'pool side': { original: { w: 1920, h: 1440 }, variants: { 800: 799, 1200: 1200, 1440: 1440, 1600: 1600, 2560: 1920 }, phone: 1008 } });
  assert.equal((await sharp(store.get(`${B}/website-thumbs/pool%20side-1600.webp`)).metadata()).format, 'webp');
});

test('a second run asks for nothing and writes nothing; a photo that left the site leaves the list', async () => {
  const io = { get: async () => assert.fail('no download'), exists: async () => assert.fail('no question'), put: async () => assert.fail('no write') };
  const entry = { original: { w: 10, h: 10 }, variants: { 800: 10, 1200: 10, 1440: 10, 1600: 10, 2560: 10 }, phone: 7 };
  assert.deepEqual(await completePhotos(photosOf(listings), { 'pool side': entry, gone: entry }, io), { known: { 'pool side': entry }, failed: [] });
});

test('a photo that fails is named and stays out of the list, so the page keeps the old pair', async () => {
  const { io } = memory({});
  const { known, failed } = await completePhotos(photosOf(listings), {}, io);
  assert.deepEqual(known, {});
  assert.equal(failed.length, 1); assert.match(failed[0], /^pool side: .*404/);
});
