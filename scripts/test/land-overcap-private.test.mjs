// Owner decision 2026-12-06 ("Remove going forward"): a plot the land cap keeps off the site
// (rules.mjs isLandPublic: SAR 50,000,000 and above, or no published price) keeps its exact map pin
// and the pictures centred on it OUT of this public repo too, not only out of listings.json.
// Until then the 7 over-cap plots (LND-007, 008, 010, 011, 012, 013, 014) carried their exact pins
// in scripts/curate/listings.source.mjs and their pictures in public/land/, which Pages served to
// anyone who had the URL. No history rewrite: this guards the tree from now on. The pictures are map
// drawings since 25 Dec 2026: public/land/map/<PLOT>.jpg and <PLOT>-z15.jpg.
//
// The rule follows each plot's CURRENT price, so a plot whose price comes under the cap can be
// published again the documented way (LISTING-SCHEMA.md "Land over the cap": pin and stills back in
// the same change). No check here may pin a real plot as over the cap for good; the build test uses
// a made-up plot for the same reason.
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
import { isLandPublic, landFilesIn, overCapLandLeaks } from '../curate/rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LAND_DIR = path.join(ROOT, 'public/land');
const INBOX = path.join(ROOT, 'scripts/curate/inbox');
const TAKEN_OUT_2026_12_06 = ['LND-007', 'LND-008', 'LND-010', 'LND-011', 'LND-012', 'LND-013', 'LND-014'];

const sar = (amount, extra = {}) => ({ amount, currency: 'SAR', from: false, period: null, onRequest: false, ...extra });
const plot = (ref, amount, extra = {}) => ({
  slug: `plot-${ref.toLowerCase()}`, sourceRef: ref, type: 'land', price: sar(amount),
  map: { lat: 21.5, lng: 39.2 },
  images: [{ local: `/land/map/${ref}.jpg`, room: 'plot_map' }, { local: `/land/map/${ref}-z15.jpg`, room: 'plot_map_wide' }],
  ...extra,
});
const files = (...refs) => refs.flatMap((r) => [`map/${r}.jpg`, `map/${r}-z15.jpg`]);

/** Every committed intake listing, hidden and withdrawn ones included: they are in the public repo too. */
function inboxListings() {
  if (!fs.existsSync(INBOX)) return [];
  return fs.readdirSync(INBOX).filter((n) => n.endsWith('.json') && n !== '_index.json')
    .map((n) => JSON.parse(fs.readFileSync(path.join(INBOX, n), 'utf8')));
}
const committedLandFiles = () => landFilesIn(LAND_DIR);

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
  assert.equal(problems.filter((p) => /LND-902: .*\/land\/map\/LND-902(-z15)?\.jpg/.test(p)).length, 2, problems.join('\n'));
  assert.ok(problems.some((p) => p.startsWith('public/land/map/LND-902.jpg')), problems.join('\n'));
  assert.ok(problems.some((p) => p.startsWith('public/land/map/LND-902-z15.jpg')), problems.join('\n'));
});

test('overCapLandLeaks: a plot with no published price is off-market, so its pin may not be committed either', () => {
  const onRequest = plot('LND-903', 3_000_000, { price: sar(3_000_000, { onRequest: true }), images: [] });
  const noPrice = plot('LND-904', null, { images: [] });
  assert.equal(isLandPublic(onRequest), false);
  assert.equal(overCapLandLeaks({ listings: [onRequest, noPrice], landFiles: [] }).length, 2);
});

test('overCapLandLeaks: a still in public/land that no plot under the cap names is a leak (an orphan is still served)', () => {
  const problems = overCapLandLeaks({ listings: [plot('LND-905', 3_000_000)], landFiles: [...files('LND-905'), 'map/LND-906.jpg', 'LND-905.jpg'] });
  assert.deepEqual(problems.map((p) => p.split(':')[0]), ['public/land/map/LND-906.jpg', 'public/land/LND-905.jpg'], 'beside the folder counts as well');
});

test('overCapLandLeaks: a still only an over-cap plot names is not made legal by a cheaper plot', () => {
  const cheap = plot('LND-907', 3_000_000);
  const dear = plot('LND-908', 60_000_000, { map: null });
  const problems = overCapLandLeaks({ listings: [cheap, dear], landFiles: files('LND-907', 'LND-908') });
  assert.ok(problems.some((p) => p.startsWith('public/land/map/LND-908.jpg')), problems.join('\n'));
  assert.ok(!problems.some((p) => p.includes('LND-907')), problems.join('\n'));
});

test('overCapLandLeaks: intake-shaped listings (images as { src }) and built ones (kind: land) count too', () => {
  const intake = { id: 'BONA-W900', slug: 'big-plot', type: 'land', price: sar(80_000_000), map: { lat: 21.6, lng: 39.1 },
    images: [{ src: '/land/map/W900.jpg', thumb: null }, { src: '/listings/big-plot/01.jpg', thumb: '/listings/big-plot/01-thumb.webp' }] };
  const built = { id: 'BONA-031', sourceRef: 'LND-909', kind: 'land', price: sar(70_000_000), map: { lat: 21.7, lng: 39.1 }, images: [] };
  const problems = overCapLandLeaks({ listings: [intake, built], landFiles: ['map/W900.jpg'] });
  assert.ok(problems.some((p) => /BONA-W900.*exact pin/.test(p)), problems.join('\n'));
  assert.ok(problems.some((p) => /BONA-W900.*\/land\/map\/W900\.jpg/.test(p)), problems.join('\n'));
  assert.ok(problems.some((p) => /BONA-031 \/ LND-909.*exact pin/.test(p)), problems.join('\n'));
  assert.ok(problems.some((p) => p.startsWith('public/land/map/W900.jpg')), problems.join('\n'));
  assert.ok(!problems.some((p) => p.includes('/listings/big-plot/')), 'intake photos are not land stills');
});

test('overCapLandLeaks: houses and apartments are not land, whatever their price or pin', () => {
  const villa = { slug: 'v', type: 'villa', price: sar(500_000_000), map: { lat: 21.5, lng: 39.2 }, images: [[0, 'facade']] };
  assert.deepEqual(overCapLandLeaks({ listings: [villa], landFiles: [] }), []);
});

test('the committed tree: no over-cap plot keeps an exact pin or a still in this public repo', () => {
  assert.deepEqual(overCapLandLeaks({ listings: [...LISTINGS, ...inboxListings()], landFiles: committedLandFiles() }), []);
});

/**
 * The 7 plots taken out on 2026-12-06: each keeps its curated entry (ids are positional), and while
 * its price keeps it off the site (isLandPublic false) it has no pin, no `images` and no file in
 * public/land/. Returns one line per problem (empty = fine).
 */
function takenOutProblems(listings, landFiles) {
  const problems = [];
  for (const ref of TAKEN_OUT_2026_12_06) {
    const l = listings.find((x) => x.sourceRef === ref);
    if (!l) { problems.push(`${ref}: no curated entry (positional ids: never remove an entry)`); continue; }
    if (isLandPublic(l)) continue; // under the cap again: its pin and stills may come back (LISTING-SCHEMA.md)
    if ((l.map ?? null) !== null) problems.push(`${ref}: carries a map pin`);
    if (!Array.isArray(l.images) || l.images.length) problems.push(`${ref}: names images ${JSON.stringify(l.images)}`);
    for (const f of landFiles.filter((n) => [`${ref}.`, `${ref}-`].some((x) => path.posix.basename(n).startsWith(x)))) problems.push(`${ref}: public/land/${f}`);
  }
  return problems;
}

test('the committed tree: the 7 plots taken out on 2026-12-06 keep their entries, and no pin and no still while over the cap', () => {
  assert.deepEqual(takenOutProblems(LISTINGS, committedLandFiles()), []);
});

/** LISTINGS with the 7 plots as the check wants them while over the cap: the next two tests do not depend on today's data. */
const cleanBase = () => LISTINGS.map((l) => (TAKEN_OUT_2026_12_06.includes(l.sourceRef) ? { ...l, price: sar(60_000_000), map: null, images: [] } : l));

test('the 7-plot check: a removed entry, a pin, an image or a file of a plot over the cap are each a problem', () => {
  const base = cleanBase();
  assert.deepEqual(takenOutProblems(base, []), []);
  assert.deepEqual(takenOutProblems(base.filter((l) => l.sourceRef !== 'LND-007'), []), ['LND-007: no curated entry (positional ids: never remove an entry)']);
  const leaky = base.map((l) => (l.sourceRef === 'LND-008' ? { ...l, map: { lat: 21.5, lng: 39.2 }, images: [{ local: '/land/map/LND-008.jpg', room: 'plot_map' }] } : l));
  const problems = takenOutProblems(leaky, ['map/LND-008-z15.jpg']);
  assert.equal(problems.length, 3, problems.join('\n'));
  assert.ok(problems.every((p) => p.startsWith('LND-008: ')), problems.join('\n'));
});

test('the restore steps (LISTING-SCHEMA.md "Land over the cap"): a plot whose price comes under the cap may have its pin and stills back', () => {
  // What Codex did by hand in review round 1: LND-013 at SAR 49,000,000 with a pin and both stills back.
  const back = (amount) => ({ ...LISTINGS.find((l) => l.sourceRef === 'LND-013'), price: sar(amount), map: { lat: 21.7, lng: 39.1 },
    images: [{ local: '/land/map/LND-013.jpg', room: 'plot_map' }, { local: '/land/map/LND-013-z15.jpg', room: 'plot_map_wide' }] });
  const withBack = (amount) => cleanBase().map((l) => (l.sourceRef === 'LND-013' ? back(amount) : l));
  assert.deepEqual(takenOutProblems(withBack(49_000_000), files('LND-013')), []);
  assert.deepEqual(overCapLandLeaks({ listings: [back(49_000_000)], landFiles: files('LND-013') }), []);
  // The same change at SAR 50,000,000 (the cap itself) is still a leak, by both checks.
  assert.equal(takenOutProblems(withBack(50_000_000), files('LND-013')).length, 4); // pin + images + 2 files
  assert.equal(overCapLandLeaks({ listings: [back(50_000_000)], landFiles: files('LND-013') }).length, 5); // pin + 2 named stills + 2 files
});

// ---- build.mjs refuses to build when one comes back --------------------------------------------
const BUILD_FILES = [
  'scripts/curate/build.mjs', 'scripts/curate/listings.source.mjs', 'scripts/curate/rooms.mjs', 'scripts/curate/rules.mjs', 'scripts/curate/sold.mjs',
  'scripts/curate/licences.json', 'scripts/curate/inbox', 'scripts/tk-gallery-data.json', 'scripts/tk-public-properties.snapshot.json',
  'src/data/site.json', 'src/data/kind-map.json', 'src/data/district-pins.json', 'src/lib/units-summary.mjs', 'marketing/daily/property-reviews.json',
];

/**
 * A copy of what build.mjs reads, under ~/.cache (not /tmp, which is RAM on this host). public/listings is
 * linked folder by folder; public/land is a real folder of per-file links, so the test can add a still
 * without ever writing into the repository. A copy that fails half-way is removed before the error.
 */
function tree() {
  const base = path.join(os.homedir(), '.cache', 'bona-tests');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, 'land-overcap-')));
  try {
    for (const f of BUILD_FILES) {
      if (!fs.existsSync(path.join(ROOT, f))) continue;
      fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
      fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
    }
    fs.mkdirSync(path.join(dir, 'scripts/curate/inbox'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'public/listings'), { recursive: true });
    for (const d of fs.readdirSync(path.join(ROOT, 'public/listings'))) fs.symlinkSync(path.join(ROOT, 'public/listings', d), path.join(dir, 'public/listings', d));
    fs.mkdirSync(path.join(dir, 'public/land/map'), { recursive: true });
    for (const f of committedLandFiles()) fs.symlinkSync(path.join(LAND_DIR, f), path.join(dir, 'public/land', f));
    return dir;
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}
const build = (dir) => spawnSync(process.execPath, [path.join(dir, 'scripts/curate/build.mjs')], { cwd: dir, encoding: 'utf8' });

/**
 * listings.source.mjs with one MADE-UP plot appended at the end of LISTINGS (ids are positional, so new
 * entries only ever go at the end). A made-up plot, not a real one: a real plot's price may come under
 * the cap and its pin come back (LISTING-SCHEMA.md), and this test must not stand in the way.
 */
const FAKE = 'LND-TEST'; // not a TK reference (those are LND-<digits>), so it can never meet a real plot
function withFakePlot(source, { amount, pin, stills }) {
  const end = source.lastIndexOf('\n];');
  assert.ok(end > 0, 'listings.source.mjs closes LISTINGS with "];" on its own line');
  const images = stills ? `[{ local: '/land/map/${FAKE}.jpg', room: 'plot_map' }, { local: '/land/map/${FAKE}-z15.jpg', room: 'plot_map_wide' }]` : '[]';
  const entry = `
  {
    slug: 'plot-test-only', sourceRef: '${FAKE}', status: 'available', category: 'buy', type: 'land', featured: false,
    title: { en: 'Test plot', ar: 'قطعة اختبار' },
    location: loc({ en: 'Al Shati', ar: 'الشاطئ' }),
    price: { amount: ${amount}, currency: 'SAR', from: false, period: null, onRequest: false },
    specs: { beds: null, baths: null, areaSqm: null, plotSqm: 1000, yearBuilt: null, floors: null },
    map: ${pin ? '{ lat: 21.6, lng: 39.1 }' : 'null'},
    images: ${images},
    description: { en: ['A test plot.'], ar: ['قطعة اختبار.'] },
    highlights: { en: ['1,000 sqm'], ar: ['1,000 متر مربع'] },
    listedAt: '2026-12-06',
  },`;
  return source.slice(0, end) + entry + source.slice(end);
}

test('build.mjs refuses to build when an over-cap plot has its exact pin or a still, curated or intake, and builds once its price is under the cap', () => {
  const dir = tree();
  try {
    const ok = build(dir);
    assert.equal(ok.status, 0, ok.stderr);

    const src = path.join(dir, 'scripts/curate/listings.source.mjs');
    const clean = fs.readFileSync(src, 'utf8');
    const stills = files(FAKE).map((f) => path.join(dir, 'public/land', f));

    // A curated plot over the cap (SAR 80,000,000) with its exact pin.
    fs.writeFileSync(src, withFakePlot(clean, { amount: 80_000_000, pin: true, stills: false }));
    const pin = build(dir);
    assert.notEqual(pin.status, 0, 'an over-cap pin: no build');
    assert.match(pin.stderr, new RegExp(`${FAKE}.*exact pin`));

    // The same plot with no pin but its stills (any bytes: the rule is about what the folder serves).
    for (const f of stills) fs.writeFileSync(f, 'not really a jpeg');
    fs.writeFileSync(src, withFakePlot(clean, { amount: 80_000_000, pin: false, stills: true }));
    const still = build(dir);
    assert.notEqual(still.status, 0, 'an over-cap still: no build');
    assert.match(still.stderr, new RegExp(`${FAKE}: .*picture /land/map/${FAKE}\\.jpg`));
    assert.match(still.stderr, new RegExp(`public/land/map/${FAKE}\\.jpg: no land listing under the cap`));

    // The restore steps: price under the cap, pin and stills back in the same change -> it builds.
    fs.writeFileSync(src, withFakePlot(clean, { amount: 49_000_000, pin: true, stills: true }));
    const restored = build(dir);
    assert.equal(restored.status, 0, restored.stderr);

    // The plot gone but its stills left behind: Pages would still serve them.
    fs.writeFileSync(src, clean);
    const orphan = build(dir);
    assert.notEqual(orphan.status, 0, 'an orphan still: no build');
    assert.match(orphan.stderr, new RegExp(`public/land/map/${FAKE}-z15\\.jpg: no land listing under the cap`));
    for (const f of stills) fs.rmSync(f);

    // A hidden intake plot over the cap with a pin: hidden files are committed all the same.
    const intakeFile = path.join(dir, 'scripts/curate/inbox/zz-test-only-plot.json');
    fs.writeFileSync(intakeFile, JSON.stringify({ id: 'BONA-W990', slug: 'test-only-plot', hidden: true, type: 'land', price: sar(80_000_000), map: { lat: 21.6, lng: 39.1 }, images: [] }));
    const intake = build(dir);
    assert.notEqual(intake.status, 0, 'an over-cap intake pin: no build');
    assert.match(intake.stderr, /BONA-W990.*exact pin/);
    fs.rmSync(intakeFile);

    const again = build(dir);
    assert.equal(again.status, 0, again.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
