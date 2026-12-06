// The built site ships the files of the listings it publishes, and no others.
//
// public/ is copied into dist/ whole, and two of its folders hold files keyed to one listing that stay there when the
// listing is not on the site:
//   - public/land/<PLOT>.jpg and <PLOT>-z15.jpg: a pin-centred satellite still pair for every curated plot under the
//     land cap, published or not (d39dc1a, 5 Sep 2026: land plots curated but not published, by owner decision; the
//     stills of the plots over the cap left the repo in #110). GitHub Pages served them to anyone with the URL (Codex
//     review of PR #108);
//   - public/social/property/<BONA-ID>/: the cards the social publishers post, for a listing the deploy's TK sync can
//     take off at build time (the land cap; a plot without a published price).
// The astro:build:done hook in astro.config.mjs removes from dist/ every still that no listing in the listings.json
// the build read names, and every social/property/<id>/ folder of an id that is not in it. The files stay in public/,
// so a plot that is published later needs nothing re-rendered. test/published-assets.test.mjs checks the built site.
import fs from 'node:fs';
import path from 'node:path';

/** Every `/land/...` path any field of any listing names (an image src today; any field, so none is missed). */
function landRefs(listings) {
  return new Set(JSON.stringify(listings).match(/\/land\/[^"\\]+/g) ?? []);
}

const entries = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []);

/**
 * The dist/-relative paths (posix, sorted) of the stills and social-card folders of listings the build does not publish.
 * @param {string} dist  the built site
 * @param {object[]} listings  the listings.json the build read
 */
export function unpublishedAssets(dist, listings) {
  if (!Array.isArray(listings)) throw new TypeError('published-assets: listings must be an array');
  const refs = landRefs(listings);
  const ids = new Set(listings.map((l) => l?.id).filter((id) => typeof id === 'string'));
  const out = [];
  for (const e of entries(path.join(dist, 'land'))) {
    const ref = `/land/${e.name}`;
    const named = e.isDirectory() ? [...refs].some((r) => r.startsWith(`${ref}/`)) : refs.has(ref);
    if (!named) out.push(`land/${e.name}`);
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
