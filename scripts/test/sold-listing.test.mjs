// A curated listing marked `status: 'sold'` in scripts/curate/listings.source.mjs is off the site,
// even while TK's public list still says it is available (owner, 2026-12-07: BONA-001, the
// Durrat Al Arous villa, sold). Its source entry stays: ids are positional, so deleting it would
// renumber every listing after it. The deploy's sync never adds a listing back (it only updates
// the ones already in listings.json), so taking it out of listings.json once is enough.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LISTINGS } from '../curate/listings.source.mjs';
import { soldInSource } from '../curate/sold.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const json = (p, root = ROOT) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
// Under ~/.cache, not os.tmpdir(): /tmp is RAM on this host (as validate-copy.test.mjs does).
const TMP_BASE = path.join(os.homedir(), '.cache', 'bona-tests');
const scratch = (prefix) => { fs.mkdirSync(TMP_BASE, { recursive: true }); return fs.realpathSync(fs.mkdtempSync(path.join(TMP_BASE, prefix))); };
const idAt = (idx) => `BONA-${String(idx + 1).padStart(3, '0')}`;

test('BONA-001 (Durrat Al Arous) is sold in the source and off listings.json and llms.txt', () => {
  const src = LISTINGS[0];
  assert.equal(src.slug, 'private-beach-villa-durrat-al-arous', 'BONA-001 is still the first source entry');
  assert.equal(src.status, 'sold');
  const published = json('src/data/listings.json');
  assert.ok(!published.some((l) => l.id === 'BONA-001' || l.slug === src.slug), 'not on the site');
  for (const f of ['public/llms.txt', 'public/llms-full.txt']) {
    assert.ok(!fs.readFileSync(path.join(ROOT, f), 'utf8').includes(src.slug), `${f} does not link it`);
  }
});

test('no curated listing that is not available in the source reaches listings.json', () => {
  const published = new Set(json('src/data/listings.json').map((l) => l.id));
  const notAvailable = LISTINGS.map((l, i) => [idAt(i), l.status]).filter(([, s]) => s !== 'available');
  assert.ok(notAvailable.length >= 1);
  for (const [id, status] of notAvailable) assert.ok(!published.has(id), `${id} is ${status} in the source but published`);
});

const BUILD_FILES = [
  'scripts/curate/build.mjs', 'scripts/curate/listings.source.mjs', 'scripts/curate/rooms.mjs', 'scripts/curate/rules.mjs', 'scripts/curate/sold.mjs',
  'scripts/curate/licences.json', 'scripts/curate/inbox', 'scripts/tk-gallery-data.json', 'scripts/tk-public-properties.snapshot.json',
  'src/data/site.json', 'src/data/kind-map.json', 'src/data/district-pins.json', 'src/lib/units-summary.mjs',
  'marketing/daily/property-reviews.json',
];

test('build.mjs drops a listing marked sold in the source although TK still lists it as available, and keeps every other id', () => {
  const dir = scratch('bona-sold-tree-');
  try {
    for (const f of BUILD_FILES) {
      fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
      fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
    }
    fs.mkdirSync(path.join(dir, 'public/listings'), { recursive: true });
    for (const d of fs.readdirSync(path.join(ROOT, 'public/listings'))) {
      fs.symlinkSync(path.join(ROOT, 'public/listings', d), path.join(dir, 'public/listings', d));
    }
    fs.symlinkSync(path.join(ROOT, 'public/land'), path.join(dir, 'public/land'));
    const build = () => {
      const r = spawnSync(process.execPath, [path.join(dir, 'scripts/curate/build.mjs')], { cwd: dir, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return json('src/data/listings.json', dir);
    };

    const before = build();
    // A curated house that is published now, and that TK's snapshot lists as available.
    const snapshot = new Map(json('scripts/tk-public-properties.snapshot.json').data.map((r) => [String(r.id), r]));
    const victim = before.find((l) => /^BONA-\d{3}$/.test(l.id) && l.kind === 'house' && /^available$/i.test(snapshot.get(String(l.sourceRef))?.status ?? ''));
    assert.ok(victim, 'a published curated house to mark sold');

    const srcFile = path.join(dir, 'scripts/curate/listings.source.mjs');
    const text = fs.readFileSync(srcFile, 'utf8');
    const line = `slug: '${victim.slug}', sourceRef: '${victim.sourceRef}', status: 'available'`;
    assert.equal(text.split(line).length, 2, 'the victim has exactly one source line');
    fs.writeFileSync(srcFile, text.replace(line, line.replace("status: 'available'", "status: 'sold'")));

    const after = build();
    assert.ok(!after.some((l) => l.id === victim.id), `${victim.id} is off listings.json`);
    assert.deepEqual(after.map((l) => l.id), before.map((l) => l.id).filter((id) => id !== victim.id), 'no other id moves');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- a stale row back in listings.json (a merge that keeps an old copy, a hand edit) ---------------
// The deploy does not re-run build.mjs: it runs sync-listings.mjs (which copies TK's status, and TK still
// says VIL-013 is available), then validate.mjs, then the site build. Both must keep the row off.

const restoredRow = () => {
  const published = json('src/data/listings.json');
  const house = published.find((l) => /^BONA-\d{3}$/.test(l.id) && l.kind === 'house');
  const src = LISTINGS[0];
  return { ...house, id: 'BONA-001', slug: src.slug, sourceRef: src.sourceRef, status: 'available', title: src.title, location: src.location, price: src.price };
};

test('soldInSource() matches a sold curated listing by its positional id or its slug, and nothing published', () => {
  assert.equal(soldInSource({ id: 'BONA-001' }), 'sold');
  assert.equal(soldInSource({ id: 'BONA-W999', slug: LISTINGS[0].slug }), 'sold', 'the same villa under another id');
  assert.equal(soldInSource({ id: 'BONA-999' }), null, 'an id past the source is nobody');
  assert.equal(soldInSource(null), null);
  assert.equal(soldInSource({ id: 'BONA-001' }, [{ slug: 'x', status: '' }]), 'not available', 'a blank status is not available');
  assert.equal(soldInSource({ id: 'BONA-001' }, [{ slug: 'x' }]), 'not available', 'nor is a missing one');
  assert.equal(soldInSource({ id: 'BONA-001' }, [{ slug: 'x', status: 'available' }]), null);
  for (const l of json('src/data/listings.json')) assert.equal(soldInSource(l), null, `${l.id} is published and not sold`);
});

test('build.mjs, sync-listings.mjs and validate.mjs apply the one rule (sold.mjs)', () => {
  const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  assert.match(src('scripts/curate/build.mjs'), /const live = out\.filter\(\(l\) => !soldInSource\(l\) &&/, 'build.mjs filters on it');
  assert.match(src('scripts/sync-listings.mjs'), /const overCap = listings\.filter\([^\n]*\|\| soldInSource\(l\)\);/, 'sync-listings.mjs drops on it');
  assert.match(src('scripts/curate/validate.mjs'), /const sold = soldInSource\(l\);\s*if \(sold\) err\(/, 'validate.mjs refuses on it');
});

const ROUTE_FILES = [
  'scripts/sync-listings.mjs', 'scripts/curate/validate.mjs', 'scripts/curate/rules.mjs', 'scripts/curate/sold.mjs',
  'scripts/curate/listings.source.mjs', 'src/lib/units-summary.mjs', 'src/data/kind-map.json', 'src/data/listings.json',
  'marketing/daily/property-reviews.json',
];
function routeTree() {
  const dir = scratch('bona-sold-routes-');
  try {
    for (const f of ROUTE_FILES) {
      fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
      fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
    }
  } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; } // no partial tree left behind
  return dir;
}
const runNode = (dir, script, env = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(dir, script)], { cwd: dir, env: { ...process.env, ...env } });
  let stdout = '', stderr = '';
  child.stdout.on('data', (c) => { stdout += c; });
  child.stderr.on('data', (c) => { stderr += c; });
  child.on('close', (status) => resolve({ status, stdout, stderr }));
});

test('validate.mjs (the deploy\'s last gate) refuses a restored BONA-001 row', async () => {
  const dir = routeTree();
  try {
    const clean = await runNode(dir, 'scripts/curate/validate.mjs');
    assert.equal(clean.status, 0, `control passes: ${clean.stderr}`);
    const file = path.join(dir, 'src/data/listings.json');
    fs.writeFileSync(file, JSON.stringify([restoredRow(), ...json('src/data/listings.json')], null, 2));
    const back = await runNode(dir, 'scripts/curate/validate.mjs');
    assert.equal(back.status, 1, 'a listings.json that carries the sold villa fails the deploy');
    assert.match(back.stderr, /BONA-001: marked sold in scripts\/curate\/listings\.source\.mjs/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('sync-listings.mjs drops a restored BONA-001 row although TK still lists VIL-013 as available', async () => {
  const snapshot = json('scripts/tk-public-properties.snapshot.json');
  assert.match(String(snapshot.data.find((r) => r.id === 'VIL-013')?.status), /^available$/i, 'the case this guards: TK says available');
  // TK's list is paged ({ data, limit, offset, count }) and the sync reads it page after page to an empty page.
  const server = http.createServer((req, res) => {
    const q = new URL(req.url, 'http://127.0.0.1').searchParams;
    const limit = Number(q.get('limit')), offset = Number(q.get('offset'));
    const data = snapshot.data.slice(offset, offset + limit);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data, limit, offset, count: data.length }));
  });
  let dir = null;
  try { // the server is closed and the tree removed whatever fails, so a broken fixture cannot hang the run
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    dir = routeTree();
    const file = path.join(dir, 'src/data/listings.json');
    const current = json('src/data/listings.json');
    fs.writeFileSync(file, JSON.stringify([restoredRow(), ...current], null, 2));
    const r = await runNode(dir, 'scripts/sync-listings.mjs', { TK_PUBLIC_API: `http://127.0.0.1:${server.address().port}/api/public/properties` });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /BONA-001 REMOVED — sold in scripts\/curate\/listings\.source\.mjs/);
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(!after.some((l) => l.id === 'BONA-001'), 'the row is gone');
    assert.deepEqual(after.map((l) => l.id), current.map((l) => l.id), 'nothing else is dropped');
  } finally {
    server.close(() => {});
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});
