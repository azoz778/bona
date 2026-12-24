// The build makes the middle sizes of our own listing photos into dist/pictures/ (scripts/media/build-pictures.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { buildPictures, measureOwn } from '../media/build-pictures.mjs';
import { ownFiles } from '../../src/lib/pictures.mjs';

const photo = (w, h, color = '#557') => sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg().toBuffer();
async function site(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-pictures-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, buf] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), buf); }
  return dir;
}
const all = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort() : []);

test('makes every file the pages name, at the width they name, as WebP; a storage photo is not its business', async (t) => {
  const dist = await site(t, { 'listings/a/01.jpg': await photo(1920, 1280), 'listings/a/02.jpg': await photo(1000, 750), 'listings/not-listed/01.jpg': await photo(1920, 1280) });
  const listings = [{ id: 'A', images: [{ src: '/listings/a/01.jpg' }, { src: '/listings/a/02.jpg' }, { src: 'https://tk-storage.azoz.uk/x.jpg' }] }, { id: 'B', images: [{ src: '/listings/a/01.jpg' }] }, { id: 'C' }];
  const made = await buildPictures(dist, listings);
  const cuts = ['/pictures/listings/a/01-phone.webp'], want = [...ownFiles('/listings/a/01.jpg', 1920), ...ownFiles('/listings/a/02.jpg', 1000)];
  assert.deepEqual(all(path.join(dist, 'pictures')).map((f) => `/pictures/${f}`), [...want.map(([u]) => u), ...cuts].sort(), 'these files and no others (nothing of a listing that is not on the site)');
  assert.equal(made, want.length + 1);
  const cut = await sharp(path.join(dist, cuts[0])).metadata(); assert.deepEqual([cut.width, cut.height], [896, 1280], 'the first photo of a listing also as a 7:10 cut for the home hero on a phone');
  for (const [u, w] of want) { const m = await sharp(path.join(dist, u)).metadata(); assert.equal(m.format, 'webp', u); assert.equal(m.width, w, u); }
});

test('a changed photo gives changed files: nothing is kept from the build before', async (t) => {
  const dist = await site(t, { 'listings/a/01.jpg': await photo(1000, 750, '#fff') });
  const listings = [{ images: [{ src: '/listings/a/01.jpg' }] }];
  await buildPictures(dist, listings);
  fs.writeFileSync(path.join(dist, 'listings/a/01.jpg'), await photo(1000, 750, '#000'));
  await buildPictures(dist, listings);
  const { channels } = await sharp(path.join(dist, 'pictures/listings/a/01-800.webp')).stats();
  assert.ok(channels[0].mean < 10, 'the new, black photo');
});

test('a photo that is missing or broken stops the build, with its name', async (t) => {
  const dist = await site(t, { 'listings/a/02.jpg': Buffer.from('no picture') });
  await assert.rejects(buildPictures(dist, [{ images: [{ src: '/listings/a/01.jpg' }] }]), /listings\/a\/01\.jpg/);
  await assert.rejects(buildPictures(dist, [{ images: [{ src: '/listings/a/02.jpg' }] }]), /listings\/a\/02\.jpg/);
});

test('measureOwn: the real size of every own photo; a missing file is left out, so the page keeps the old pair', async (t) => {
  const pub = await site(t, { 'listings/a/01.jpg': await photo(1332, 999) });
  assert.deepEqual(await measureOwn(pub, [{ images: [{ src: '/listings/a/01.jpg' }, { src: '/listings/a/09.jpg' }, { src: 'https://tk-storage.azoz.uk/x.jpg' }] }]), { '/listings/a/01.jpg': { w: 1332, h: 999 } });
});
