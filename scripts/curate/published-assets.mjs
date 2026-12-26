// The built site ships the files of the listings it publishes, and no others.
//
// public/ is copied into dist/ whole, and three of its folders hold files keyed to one listing that stay there when the
// listing is not on the site:
//   - public/listings/<slug>/: the photos, brochure.pdf and videos of a listing that came through the intake. "Hide" there
//     only leaves the listing out of listings.json, so the old link to its brochure still opened;
//   - public/land/map/<PLOT>.jpg and <PLOT>-z15.jpg: the two map drawings of a plot, centred on its pin
//     (scripts/media/land-maps.mjs). A plot can come off the site while its drawings are still in public/, and GitHub
//     Pages serves every file to anyone with the URL (Codex review of PR #108);
//   - public/social/property/<BONA-ID>/: the cards the social publishers post, for a listing the deploy's TK sync can
//     take off at build time (the land cap; a plot without a published price).
// The astro:build:done hook in astro.config.mjs removes from dist/ every file under land/ that no listing in the
// listings.json the build read names, every social/property/<id>/ folder of an id that is not in it, and every
// listings/<slug>/ folder that is no listing's slug and that no listing names a file of. The files stay in public/, so a
// listing that is published later needs nothing re-rendered. test/published-assets.test.mjs checks the built site.
import fs from 'node:fs';
import path from 'node:path';

/** Every `/land/...` or `/listings/...` path any field of any listing names (any field, so none is missed). */
function fileRefs(listings) {
  return new Set(JSON.stringify(listings).match(/\/(?:land|listings)\/[^"\\]+/g) ?? []);
}

const entries = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []);
/** Every file under dist/<rel>, however deep, as dist/-relative posix paths. */
const filesUnder = (dist, rel) => entries(path.join(dist, ...rel.split('/')))
  .flatMap((e) => (e.isDirectory() ? filesUnder(dist, `${rel}/${e.name}`) : [`${rel}/${e.name}`]));

/**
 * The dist/-relative paths (posix, sorted) of the land pictures, the photo folders and the social-card folders of
 * listings the build does not publish.
 * @param {string} dist  the built site
 * @param {object[]} listings  the listings.json the build read
 */
export function unpublishedAssets(dist, listings) {
  if (!Array.isArray(listings)) throw new TypeError('published-assets: listings must be an array');
  const refs = fileRefs(listings);
  const all = (key) => new Set(listings.map((l) => l?.[key]).filter((v) => typeof v === 'string'));
  const ids = all('id'), slugs = all('slug');
  const named = (ref, e) => (e.isDirectory() ? [...refs].some((r) => r.startsWith(`${ref}/`)) : refs.has(ref));
  const out = [];
  // File by file, never a folder as one: land/map/ holds the drawings of all plots, so one plot on the site would keep the rest.
  for (const rel of filesUnder(dist, 'land')) if (!refs.has(`/${rel}`)) out.push(rel);
  for (const e of entries(path.join(dist, 'listings'))) {
    if (!slugs.has(e.name) && !named(`/listings/${e.name}`, e)) out.push(`listings/${e.name}`);
  }
  for (const e of entries(path.join(dist, 'social', 'property'))) {
    if (!ids.has(e.name)) out.push(`social/property/${e.name}`);
  }
  return out.sort();
}

/** Removes unpublishedAssets() from `dist` and returns them. A failure throws: the build must not ship them. */
export function pruneUnpublishedAssets(dist, listings) {
  const gone = unpublishedAssets(dist, listings);
  for (const rel of gone) fs.rmSync(path.join(dist, ...rel.split('/')), { recursive: true, force: true });
  return gone;
}
