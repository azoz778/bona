/**
 * The built site (dist/) ships the stills and social cards of the listings it publishes, and no others.
 *
 *   npm run build && node --test test/published-assets.test.mjs      (or: npm run test:dist)
 *
 * public/land/map/ keeps the drawings of every curated plot, published or not, and public/ is copied into dist/ whole,
 * so until PR #108 GitHub Pages served the pictures of 7 plots the site does not list to anyone with the URL (Codex
 * review of PR #108). The deploy's TK sync can take a plot off at build time as well. The astro:build:done hook in
 * astro.config.mjs removes those files (scripts/curate/published-assets.mjs); this
 * runs before the deploy uploads the artifact, against the same listings.json the build read (the synced one there).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { unpublishedAssets } from '../scripts/curate/published-assets.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
assert.ok(existsSync(path.join(dist, 'index.html')), `dist/ is missing — run \`npm run build\` first (looked in ${dist})`);
const listings = JSON.parse(readFileSync(path.join(root, 'src', 'data', 'listings.json'), 'utf8'));
const landRefs = [...new Set(JSON.stringify(listings).match(/\/land\/[^"\\]+/g) ?? [])];

test('dist/ holds no still or social card of a listing the site does not publish', () => {
  assert.deepEqual(unpublishedAssets(dist, listings), []);
  const under = (rel) => (existsSync(path.join(dist, rel)) ? readdirSync(path.join(dist, rel), { withFileTypes: true }) : [])
    .flatMap((e) => (e.isDirectory() ? under(`${rel}/${e.name}`) : [`/${rel}/${e.name}`]));
  assert.deepEqual(under('land').filter((f) => !landRefs.includes(f)), [], 'every file under dist/land/ is named by a listing');
  const cards = existsSync(path.join(dist, 'social', 'property')) ? readdirSync(path.join(dist, 'social', 'property')) : [];
  const ids = new Set(listings.map((l) => l.id));
  assert.deepEqual(cards.filter((id) => !ids.has(id)), [], 'every dist/social/property/<id>/ is a listing on the site');
});

test('and every still a published listing names is there: the hook removes nothing the site uses', () => {
  assert.deepEqual(landRefs.filter((ref) => !existsSync(path.join(dist, ref))), []);
});

// listings/<slug>/ holds a listing's photos, brochure.pdf and videos (audit bona.u28.sec.1, bona.u90.flow.8).
const folders = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : []);

test('dist/listings/ holds no folder of a listing the site does not publish, and every file of the published ones', () => {
  const refs = new Set([...JSON.stringify(listings).matchAll(/\/listings\/([^/"\\]+)\//g)].map((m) => m[1]));
  const slugs = new Set(listings.map((l) => l.slug));
  const mine = (name) => slugs.has(name) || refs.has(name);
  assert.deepEqual(folders(path.join(dist, 'listings')).filter((name) => !mine(name)), []);
  const source = path.join(root, 'public', 'listings');
  const missing = folders(source).filter(mine).flatMap((name) => readdirSync(path.join(source, name), { recursive: true })
    .filter((f) => !existsSync(path.join(dist, 'listings', name, f))).map((f) => `${name}/${f}`));
  assert.deepEqual(missing, []);
});

test('every /listings/, /land/ and /social/ file the built site names is there', () => {
  const missing = new Set();
  for (const rel of readdirSync(dist, { recursive: true })) {
    if (!/\.(html|xml|txt|json|js|css)$/.test(rel)) continue;
    const text = readFileSync(path.join(dist, rel), 'utf8');
    for (const [, ref] of text.matchAll(/(?:(?<![\w.-])|https:\/\/bona-real-estate\.com)(\/(?:listings|land|social)\/[\w./%-]+\.\w+)/g)) {
      if (!existsSync(path.join(dist, decodeURIComponent(ref)))) missing.add(`${ref} (named by ${rel})`);
    }
  }
  assert.deepEqual([...missing], []);
});
