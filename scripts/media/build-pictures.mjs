/**
 * The middle sizes of our own listing photos, made by the build (astro.config.mjs, bona:pictures).
 *
 * They are not committed: a photo that intake replaces under the same name, or a listing that is taken off the site,
 * would leave its old copies behind in this public repo. The build makes them from the JPEG it is about to publish, for
 * the listings it publishes, so there is nothing to keep in step. src/lib/pictures.mjs names the files.
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { cutSize, ownFiles, quality } from '../../src/lib/pictures.mjs';

/** Our own photos of the listings, each once. */
const ownPhotos = (listings) => [...new Set(listings.flatMap((l) => l.images ?? []).map((i) => i.src).filter((s) => typeof s === 'string' && s.startsWith('/')))];
const inDir = (dir, src) => path.join(dir, ...src.split('/').filter(Boolean));

/** The middle `cut` of a photo `width` px wide, at its full height. */
export const middle = (picture, width, cut) => picture.extract({ left: Math.floor((width - cut.w) / 2), top: 0, width: cut.w, height: cut.h });

/** Runs `work` on every item, at most `n` at a time; the first failure stops it. */
async function each(items, n, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: n }, async () => { while (queue.length) await work(queue.shift()); }));
}

/** The size of every own photo as { [src]: { w, h } }. A photo that is not there or cannot be read is left out. */
export async function measureOwn(publicDir, listings) {
  const out = {};
  await each(ownPhotos(listings), 8, async (src) => {
    const m = await sharp(inDir(publicDir, src)).metadata().catch(() => null);
    if (m?.autoOrient?.width) out[src] = { w: m.autoOrient.width, h: m.autoOrient.height };
  });
  return out;
}

/** Writes the WebP files of every own photo into `dist` and returns how many. Fails the build for a photo it cannot read. */
export async function buildPictures(dist, listings) {
  let made = 0;
  const first = new Set(listings.map((l) => l.images?.[0]?.src));
  await each(ownPhotos(listings), 4, async (src) => {
    try {
      const jpeg = fs.readFileSync(inDir(dist, src));
      const { autoOrient } = await sharp(jpeg).metadata();
      const save = async (url, picture, q) => {
        const file = inDir(dist, url);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await picture.webp({ quality: q, effort: 4 }).toFile(file);
        made++;
      };
      for (const [url, width] of ownFiles(src, autoOrient.width)) await save(url, sharp(jpeg).rotate().resize({ width }), quality(width));
      const cut = first.has(src) && cutSize({ w: autoOrient.width, h: autoOrient.height });
      if (cut) await save(`/pictures${src.replace(/\.[a-z0-9]+$/i, '')}-phone.webp`, middle(sharp(jpeg).rotate(), autoOrient.width, cut), 82);
    } catch (e) { throw new Error(`bona:pictures: ${src}: ${e.message}`); }
  });
  return made;
}
