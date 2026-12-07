// A curated listing marked `status: 'sold'` in scripts/curate/listings.source.mjs is off the site,
// even while TK's public list still says it is available (owner, 2026-12-07: BONA-001, the
// Durrat Al Arous villa, sold). Its source entry stays: ids are positional, so deleting it would
// renumber every listing after it. The deploy's sync never adds a listing back (it only updates
// the ones already in listings.json), so taking it out of listings.json once is enough.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LISTINGS } from '../curate/listings.source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const json = (p, root = ROOT) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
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
  'scripts/curate/build.mjs', 'scripts/curate/listings.source.mjs', 'scripts/curate/rooms.mjs', 'scripts/curate/rules.mjs',
  'scripts/curate/licences.json', 'scripts/curate/inbox', 'scripts/tk-gallery-data.json', 'scripts/tk-public-properties.snapshot.json',
  'src/data/site.json', 'src/data/kind-map.json', 'src/data/district-pins.json', 'src/lib/units-summary.mjs',
  'marketing/daily/property-reviews.json',
];

test('build.mjs drops a listing marked sold in the source although TK still lists it as available, and keeps every other id', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bona-sold-tree-')));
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
    const victim = before.find((l) => /^BONA-\d{3}$/.test(l.id) && l.kind === 'house' && /available/i.test(snapshot.get(String(l.sourceRef))?.status ?? ''));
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
