// src/data/listings.json is generated: scripts/curate/build.mjs writes it from listings.source.mjs, the TK gallery and
// the intake's scripts/curate/inbox/*.json. The WhatsApp intake re-runs build.mjs on every publish and edit and commits
// the result (services/intake/lib/publish.mjs rebuild()). So a change made to listings.json alone — by hand, or by a
// local run of scripts/sync-listings.mjs — is undone by the next intake commit, and bona-api (which serves the
// committed file) quotes the old figure again. PR #108 review, 5 Dec 2026: BONA-005 was refreshed to SAR 7,150,000 in
// listings.json while listings.source.mjs (VIL-038) still said 6,700,000; a rebuild put 6,700,000 back. The committed
// file must be exactly what build.mjs writes from the committed sources.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** What build.mjs reads (the same list as floor-plan-files.test.mjs); public/ is linked, never written. */
const FILES = [
  'scripts/curate/build.mjs', 'scripts/curate/listings.source.mjs', 'scripts/curate/rooms.mjs', 'scripts/curate/rules.mjs', 'scripts/curate/sold.mjs',
  'scripts/curate/licences.json', 'scripts/curate/inbox', 'scripts/tk-gallery-data.json', 'scripts/tk-public-properties.snapshot.json',
  'src/data/site.json', 'src/data/kind-map.json', 'src/data/district-pins.json', 'src/lib/units-summary.mjs', 'marketing/daily/property-reviews.json',
];

test('build.mjs reproduces the committed listings.json byte for byte, so an intake rebuild changes nothing it did not mean to', () => {
  // Under ~/.cache, not /tmp (RAM on this host).
  const base = path.join(os.homedir(), '.cache', 'bona-tests');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, 'listings-parity-')));
  try {
    for (const f of FILES) {
      if (!fs.existsSync(path.join(ROOT, f))) continue;
      fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
      fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
    }
    fs.symlinkSync(path.join(ROOT, 'public'), path.join(dir, 'public'));
    const run = spawnSync(process.execPath, [path.join(dir, 'scripts/curate/build.mjs')], { cwd: dir, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const built = fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8');
    const committed = fs.readFileSync(path.join(ROOT, 'src/data/listings.json'), 'utf8');
    if (built !== committed) {
      // Name the listings and fields that differ, so the failure says which source to edit.
      const was = new Map(JSON.parse(committed).map((l) => [l.id, l]));
      const diffs = [];
      for (const l of JSON.parse(built)) {
        const c = was.get(l.id);
        was.delete(l.id);
        if (!c) { diffs.push(`${l.id} only in the build`); continue; }
        for (const k of new Set([...Object.keys(l), ...Object.keys(c)])) {
          if (JSON.stringify(l[k]) !== JSON.stringify(c[k])) diffs.push(`${l.id}.${k}: build ${JSON.stringify(l[k])} vs committed ${JSON.stringify(c[k])}`);
        }
      }
      for (const id of was.keys()) diffs.push(`${id} only in the committed file`);
      assert.fail(`listings.json is not what build.mjs writes; edit the source (listings.source.mjs or the inbox record), then run build.mjs:\n${diffs.slice(0, 20).join('\n') || 'formatting only'}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
