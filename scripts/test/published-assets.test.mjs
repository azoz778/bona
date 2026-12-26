// scripts/curate/published-assets.mjs: the build ships the files of the listings it publishes, and no others.
//
// Codex review of PR #108 (round 1 finding 4, round 2 finding 1): public/land/ holds a satellite still pair for every
// curated plot, published or not (d39dc1a, 5 Sep: "land plots curated but not published (owner decision)"), and Astro
// copies public/ into dist/ whole. So the Pages site served 14 pin-centred stills of 7 plots it does not list (LND-007,
// 008, 010, and LND-011..014 over the land cap) to anyone with the URL. The deploy's TK sync can also take a plot off
// at build time (the land cap; no published price): its stills and its social cards stayed in dist/ the same way.
// The astro:build:done hook (astro.config.mjs) now removes them; test/published-assets.test.mjs checks the built site.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pruneUnpublishedAssets, unpublishedAssets } from '../curate/published-assets.mjs';

const plot = (id, still, extra = {}) => ({
  id, slug: id.toLowerCase(), kind: 'land', type: 'land',
  images: [{ src: `/land/${still}.jpg`, thumb: null }, { src: `/land/${still}-z15.jpg`, thumb: null }], ...extra,
});

function distTree(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-dist-assets-'));
  for (const f of files) {
    fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), 'x');
  }
  return dir;
}
function list(dir, sub = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, sub), { withFileTypes: true })) {
    const rel = path.posix.join(sub, e.name);
    if (e.isDirectory()) out.push(...list(dir, rel)); else out.push(rel);
  }
  return out.sort();
}

test('the stills and social cards of a listing the build does not publish are found; those of a published one are not', () => {
  const dir = distTree([
    'index.html', 'land/LND-004.jpg', 'land/LND-004-z15.jpg', 'land/LND-011.jpg', 'land/LND-011-z15.jpg',
    'social/property/BONA-047/card-facts-1.jpg', 'social/property/BONA-099/card-facts-2.jpg', 'social/property/BONA-099/card-satellite-3.jpg',
    'listings/some-villa/1.jpg', 'social/daily-20260928/2026-09-28-ig-1.jpg',
  ]);
  try {
    const listings = [plot('BONA-047', 'LND-004'), { id: 'BONA-010', slug: 'some-villa', kind: 'house', images: [{ src: '/listings/some-villa/1.jpg' }] }];
    assert.deepEqual(unpublishedAssets(dir, listings), ['land/LND-011-z15.jpg', 'land/LND-011.jpg', 'social/property/BONA-099']);
    assert.deepEqual(pruneUnpublishedAssets(dir, listings), ['land/LND-011-z15.jpg', 'land/LND-011.jpg', 'social/property/BONA-099']);
    assert.deepEqual(list(dir), [
      'index.html', 'land/LND-004-z15.jpg', 'land/LND-004.jpg', 'listings/some-villa/1.jpg',
      'social/daily-20260928/2026-09-28-ig-1.jpg', 'social/property/BONA-047/card-facts-1.jpg',
    ], 'everything else is left alone');
    assert.deepEqual(unpublishedAssets(dir, listings), [], 'a second run finds nothing');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a still is kept when any field of a published listing names it, not only an image src', () => {
  const dir = distTree(['land/LND-020.jpg', 'land/LND-020-z15.jpg', 'land/LND-021.jpg']);
  try {
    const listings = [{ id: 'BONA-057', kind: 'land', images: [], og: { image: '/land/LND-020.jpg' }, extra: [['/land/LND-020-z15.jpg']] }];
    assert.deepEqual(unpublishedAssets(dir, listings), ['land/LND-021.jpg']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the deploy sync took a plot off: its stills and its social cards go, the other plots keep theirs', () => {
  const dir = distTree(['land/LND-025.jpg', 'land/LND-025-z15.jpg', 'land/LND-024.jpg', 'social/property/BONA-061/card-satellite-1.jpg',
    'social/property/BONA-060/card-satellite-2.jpg']);
  try {
    // BONA-061 (LND-025) is still in public/ but not in the listings.json the build read.
    assert.deepEqual(pruneUnpublishedAssets(dir, [plot('BONA-060', 'LND-024')]),
      ['land/LND-025-z15.jpg', 'land/LND-025.jpg', 'social/property/BONA-061']);
    assert.deepEqual(list(dir), ['land/LND-024.jpg', 'social/property/BONA-060/card-satellite-2.jpg']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the map drawings in land/map/ go file by file: a plot that came off does not stay because another plot is drawn there', () => {
  const dir = distTree(['land/map/LND-024.jpg', 'land/map/LND-024-z15.jpg', 'land/map/LND-025.jpg', 'land/map/LND-025-z15.jpg']);
  try {
    const listings = [{ id: 'BONA-060', kind: 'land', images: [{ src: '/land/map/LND-024.jpg' }, { src: '/land/map/LND-024-z15.jpg' }] }];
    assert.deepEqual(unpublishedAssets(dir, listings), ['land/map/LND-025-z15.jpg', 'land/map/LND-025.jpg']);
    pruneUnpublishedAssets(dir, listings);
    assert.deepEqual(list(dir), ['land/map/LND-024-z15.jpg', 'land/map/LND-024.jpg']);
    assert.deepEqual(unpublishedAssets(dir, []), ['land/map/LND-024-z15.jpg', 'land/map/LND-024.jpg'], 'no plot on the site: no drawing on the site');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Audit bona.u28.sec.1 and bona.u90.flow.8: public/listings/<slug>/ holds a listing's photos, brochure.pdf and videos, and
// "hide" in the intake only leaves the listing out of listings.json: the files stayed open to anyone with the old link.
test('the photos and the brochure of a hidden listing go; the folders of the published ones stay whole', () => {
  const kept = ['listings/some-villa/01.jpg', 'listings/some-villa/01-thumb.jpg', 'listings/some-villa/brochure.pdf', 'listings/some-villa/unnamed.pdf',
    'listings/shared-tower/03.jpg', 'listings/shared-tower/plan.pdf'];
  const dir = distTree(['index.html', ...kept, 'listings/hidden-villa/01.jpg', 'listings/hidden-villa/brochure.pdf', 'listings/some/01.jpg']);
  try {
    // some-villa is a published listing: its folder stays whole, also a file no field names. shared-tower is no listing's
    // slug, but a published listing uses a photo in it. "some" is only the start of a published slug.
    const listings = [
      { id: 'BONA-W001', slug: 'some-villa', kind: 'house', images: [{ src: '/listings/some-villa/01.jpg' }], brochure: 'https://bona-real-estate.com/listings/some-villa/brochure.pdf' },
      { id: 'BONA-W002', slug: 'other-flat', kind: 'house', images: [{ src: '/listings/shared-tower/03.jpg' }] },
    ];
    assert.deepEqual(pruneUnpublishedAssets(dir, listings), ['listings/hidden-villa', 'listings/some']);
    assert.deepEqual(list(dir), ['index.html', ...kept].sort());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a dist/ without land/, listings/ or social/property/ is fine; listings that are not an array are refused', () => {
  const dir = distTree(['index.html']);
  try {
    assert.deepEqual(pruneUnpublishedAssets(dir, []), []);
    assert.throws(() => unpublishedAssets(dir, { listings: [] }), /listings must be an array/);
    assert.throws(() => unpublishedAssets(dir, null), /listings must be an array/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
