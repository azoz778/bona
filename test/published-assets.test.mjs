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
