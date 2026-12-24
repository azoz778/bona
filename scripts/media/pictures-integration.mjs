// @ts-check
/**
 * The listing photos in middle sizes (src/lib/pictures.mjs): measures our own photos before the pages are built, so
 * that the pages can name the files with their real widths, and makes the files after it. `astro dev` has no such files:
 * there the photos keep the thumbnail and the JPEG.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildPictures, measureOwn } from './build-pictures.mjs';

const ID = 'virtual:bona-own-pictures';

/** @returns {import('astro').AstroIntegration} */
export function listingPictures() {
  let root = /** @type {URL | null} */ (null), publicDir = '';
  const listings = () => {
    if (!root) throw new Error('bona:pictures: no project root');
    return JSON.parse(readFileSync(new URL('./src/data/listings.json', root), 'utf8'));
  };
  return {
    name: 'bona:pictures',
    hooks: {
      'astro:config:setup': ({ command, updateConfig }) => {
        updateConfig({ vite: { plugins: [{
          name: 'bona:own-pictures',
          resolveId: (/** @type {string} */ id) => (id === ID ? `\0${ID}` : undefined),
          load: async (/** @type {string} */ id) => (id === `\0${ID}` ? `export default ${JSON.stringify(command === 'build' ? await measureOwn(publicDir, listings()) : {})}` : undefined),
        }] } });
      },
      'astro:config:done': ({ config }) => { root = config.root; publicDir = fileURLToPath(config.publicDir); },
      // Deliberately uncaught: a page must not go live that names a picture which is not there.
      'astro:build:done': async ({ dir, logger }) => { logger.info(`${await buildPictures(fileURLToPath(dir), listings())} picture file(s) made from our own listing photos`); },
    },
  };
}
