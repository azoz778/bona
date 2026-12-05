// Owner decision 2026-12-06 ("Remove going forward"): a plot the land cap keeps off the site
// (rules.mjs isLandPublic: SAR 50,000,000 and above, or no published price) keeps its exact map pin
// and its pin-centred satellite stills OUT of this public repo too, not only out of listings.json.
// Until then the 7 over-cap plots (LND-007, 008, 010, 011, 012, 013, 014) carried their exact pins
// in scripts/curate/listings.source.mjs and their stills in public/land/, which Pages served to
// anyone at /land/<PLOT>.jpg. No history rewrite: this guards the tree from now on.
//
// One rule, rules.mjs overCapLandLeaks(), checked in two places:
//   - here, on the committed tree (CI and the deploy run `npm test`);
//   - in scripts/curate/build.mjs, which every curation and every intake publish runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LISTINGS } from '../curate/listings.source.mjs';
import { isLandPublic, overCapLandLeaks } from '../curate/rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LAND_DIR = path.join(ROOT, 'public/land');
const INBOX = path.join(ROOT, 'scripts/curate/inbox');
const OVER_CAP_2026_12_06 = ['LND-007', 'LND-008', 'LND-010', 'LND-011', 'LND-012', 'LND-013', 'LND-014'];

const sar = (amount, extra = {}) => ({ amount, currency: 'SAR', from: false, period: null, onRequest: false, ...extra });
const plot = (ref, amount, extra = {}) => ({
  slug: `plot-${ref.toLowerCase()}`, sourceRef: ref, type: 'land', price: sar(amount),
  map: { lat: 21.5, lng: 39.2 },
  images: [{ local: `/land/${ref}.jpg`, room: 'satellite' }, { local: `/land/${ref}-z15.jpg`, room: 'satellite_wide' }],
  ...extra,
});
const files = (...refs) => refs.flatMap((r) => [`${r}.jpg`, `${r}-z15.jpg`]);

/** Every committed intake listing, hidden and withdrawn ones included: they are in the public repo too. */
function inboxListings() {
  if (!fs.existsSync(INBOX)) return [];
  return fs.readdirSync(INBOX).filter((n) => n.endsWith('.json') && n !== '_index.json')
    .map((n) => JSON.parse(fs.readFileSync(path.join(INBOX, n), 'utf8')));
}

test('overCapLandLeaks: a plot under the cap keeps its pin and stills', () => {
  assert.deepEqual(overCapLandLeaks({ listings: [plot('LND-900', 3_000_000)], landFiles: files('LND-900') }), []);
});

test('overCapLandLeaks: an over-cap plot with its exact pin is a leak, named by plot', () => {
  const problems = overCapLandLeaks({ listings: [plot('LND-901', 50_000_000, { images: [] })], landFiles: [] });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /LND-901/);
  assert.match(problems[0], /exact pin/);
});

test('overCapLandLeaks: an over-cap plot that names a /land/ still is a leak, and so is the still file', () => {
  const problems = overCapLandLeaks({ listings: [plot('LND-902', 198_000_000, { map: null })], landFiles: files('LND-902') });
  assert.equal(problems.filter((p) => /LND-902: .*\/land\/LND-902(-z15)?\.jpg/.test(p)).length, 2, problems.join('\n'));
  assert.ok(problems.some((p) => p.startsWith('public/land/LND-902.jpg')), problems.join('\n'));
  assert.ok(problems.some((p) => p.startsWith('public/land/LND-902-z15.jpg')), problems.join('\n'));
});

test('overCapLandLeaks: a plot with no published price is off-market, so its pin may not be committed either', () => {
  const onRequest = plot('LND-903', 3_000_000, { price: sar(3_000_000, { onRequest: true }), images: [] });
  const noPrice = plot('LND-904', null, { images: [] });
  assert.equal(isLandPublic(onRequest), false);
  assert.equal(overCapLandLeaks({ listings: [onRequest, noPrice], landFiles: [] }).length, 2);
});

test('overCapLandLeaks: a still in public/land that no plot under the cap names is a leak (an orphan is still served)', () => {
  const problems = overCapLandLeaks({ listings: [plot('LND-905', 3_000_000)], landFiles: [...files('LND-905'), 'LND-906.jpg'] });
  assert.deepEqual(problems.map((p) => p.split(':')[0]), ['public/land/LND-906.jpg']);
});

test('overCapLandLeaks: a still only an over-cap plot names is not made legal by a cheaper plot', () => {
  const cheap = plot('LND-907', 3_000_000);
  const dear = plot('LND-908', 60_000_000, { map: null });
  const problems = overCapLandLeaks({ listings: [cheap, dear], landFiles: files('LND-907', 'LND-908') });
  assert.ok(problems.some((p) => p.startsWith('public/land/LND-908.jpg')), problems.join('\n'));
  assert.ok(!problems.some((p) => p.includes('LND-907')), problems.join('\n'));
});

test('overCapLandLeaks: intake-shaped listings (images as { src }) and built ones (kind: land) count too', () => {
  const intake = { id: 'BONA-W900', slug: 'big-plot', type: 'land', price: sar(80_000_000), map: { lat: 21.6, lng: 39.1 },
    images: [{ src: '/land/W900.jpg', thumb: null }, { src: '/listings/big-plot/01.jpg', thumb: '/listings/big-plot/01-thumb.webp' }] };
  const built = { id: 'BONA-031', sourceRef: 'LND-909', kind: 'land', price: sar(70_000_000), map: { lat: 21.7, lng: 39.1 }, images: [] };
  const problems = overCapLandLeaks({ listings: [intake, built], landFiles: ['W900.jpg'] });
  assert.ok(problems.some((p) => /BONA-W900.*exact pin/.test(p)), problems.join('\n'));
  assert.ok(problems.some((p) => /BONA-W900.*\/land\/W900\.jpg/.test(p)), problems.join('\n'));
  assert.ok(problems.some((p) => /BONA-031 \/ LND-909.*exact pin/.test(p)), problems.join('\n'));
  assert.ok(problems.some((p) => p.startsWith('public/land/W900.jpg')), problems.join('\n'));
  assert.ok(!problems.some((p) => p.includes('/listings/big-plot/')), 'intake photos are not land stills');
});

test('overCapLandLeaks: houses and apartments are not land, whatever their price or pin', () => {
  const villa = { slug: 'v', type: 'villa', price: sar(500_000_000), map: { lat: 21.5, lng: 39.2 }, images: [[0, 'facade']] };
  assert.deepEqual(overCapLandLeaks({ listings: [villa], landFiles: [] }), []);
});

test('the committed tree: no over-cap plot keeps an exact pin or a still in this public repo', () => {
  const landFiles = fs.existsSync(LAND_DIR) ? fs.readdirSync(LAND_DIR) : [];
  assert.deepEqual(overCapLandLeaks({ listings: [...LISTINGS, ...inboxListings()], landFiles }), []);
});

test('the committed tree: the 7 plots over the cap on 2026-12-06 carry no pin and no still', () => {
  for (const ref of OVER_CAP_2026_12_06) {
    const l = LISTINGS.find((x) => x.sourceRef === ref);
    assert.ok(l, `${ref} is still a curated plot (positional ids: never remove an entry)`);
    assert.equal(isLandPublic(l), false, `${ref} is over the land cap`);
    assert.equal(l.map ?? null, null, `${ref}: map`);
    assert.deepEqual(l.images, [], `${ref}: images`);
  }
  const left = (fs.existsSync(LAND_DIR) ? fs.readdirSync(LAND_DIR) : []).filter((f) => OVER_CAP_2026_12_06.some((ref) => f.startsWith(`${ref}.`) || f.startsWith(`${ref}-`)));
  assert.deepEqual(left, []);
});

// ---- build.mjs refuses to build when one comes back --------------------------------------------
const BUILD_FILES = [
  'scripts/curate/build.mjs', 'scripts/curate/listings.source.mjs', 'scripts/curate/rooms.mjs', 'scripts/curate/rules.mjs',
  'scripts/curate/licences.json', 'scripts/curate/inbox', 'scripts/tk-gallery-data.json', 'scripts/tk-public-properties.snapshot.json',
  'src/data/site.json', 'src/data/kind-map.json', 'src/data/district-pins.json', 'src/lib/units-summary.mjs', 'marketing/daily/property-reviews.json',
];

/**
 * A copy of what build.mjs reads, under ~/.cache (not /tmp, which is RAM on this host). public/listings is
 * linked folder by folder; public/land is a real folder of per-file links, so the test can add a still
 * without ever writing into the repository.
 */
function tree() {
  const base = path.join(os.homedir(), '.cache', 'bona-tests');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, 'land-overcap-')));
  for (const f of BUILD_FILES) {
    if (!fs.existsSync(path.join(ROOT, f))) continue;
    fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
    fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
  }
  fs.mkdirSync(path.join(dir, 'public/listings'), { recursive: true });
  for (const d of fs.readdirSync(path.join(ROOT, 'public/listings'))) fs.symlinkSync(path.join(ROOT, 'public/listings', d), path.join(dir, 'public/listings', d));
  fs.mkdirSync(path.join(dir, 'public/land'));
  for (const f of fs.readdirSync(LAND_DIR)) fs.symlinkSync(path.join(LAND_DIR, f), path.join(dir, 'public/land', f));
  return dir;
}
const build = (dir) => spawnSync(process.execPath, [path.join(dir, 'scripts/curate/build.mjs')], { cwd: dir, encoding: 'utf8' });

test('build.mjs refuses to build when an over-cap plot gets its exact pin or a still back, and builds without them', () => {
  const dir = tree();
  try {
    const ok = build(dir);
    assert.equal(ok.status, 0, ok.stderr);

    // The pin back on LND-011 (the Corniche waterfront plot, SAR 578,784,000).
    const src = path.join(dir, 'scripts/curate/listings.source.mjs');
    const clean = fs.readFileSync(src, 'utf8');
    const entry = /sourceRef: 'LND-011'[\s\S]*?\n    map: null,/;
    assert.match(clean, entry, 'LND-011 carries `map: null` in listings.source.mjs');
    fs.writeFileSync(src, clean.replace(entry, (m) => m.replace(/map: null,$/, 'map: { lat: 21.6, lng: 39.1 },')));
    const pin = build(dir);
    assert.notEqual(pin.status, 0, 'an over-cap pin: no build');
    assert.match(pin.stderr, /LND-011.*exact pin/);
    fs.writeFileSync(src, clean);

    // A still back in public/land (any bytes: the rule is about what the folder serves).
    fs.writeFileSync(path.join(dir, 'public/land/LND-011.jpg'), 'not really a jpeg');
    const still = build(dir);
    assert.notEqual(still.status, 0, 'an over-cap still: no build');
    assert.match(still.stderr, /public\/land\/LND-011\.jpg/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
