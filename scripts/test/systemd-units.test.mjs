// The user units in ops/systemd are what install-*.sh copies onto the PC. Two drifts happened before (Dec 2026):
// some units pinned node v24.19.0 while the PC had moved to v24.23.0, and a drop-in lived only on the PC.
// Running an installer then silently undid the PC's choice. These checks keep the repo copies in one piece.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ops = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ops/systemd');
const units = fs.readdirSync(ops).filter((f) => f.endsWith('.service'));

test('every unit that pins an nvm node pins the same version', () => {
  const pins = new Map();
  for (const f of units) {
    for (const m of fs.readFileSync(path.join(ops, f), 'utf8').matchAll(/\.nvm\/versions\/node\/(v[0-9.]+)\//g)) {
      if (!pins.has(m[1])) pins.set(m[1], new Set());
      pins.get(m[1]).add(f);
    }
  }
  assert.ok(pins.size >= 1, 'no unit pins a node version: this test is looking in the wrong place');
  assert.equal(pins.size, 1, `units pin different node versions: ${[...pins].map(([v, s]) => `${v} in ${[...s].join(', ')}`).join('; ')}`);
});

test('every drop-in in the repo is installed by an install script', () => {
  const scripts = fs.readdirSync(ops).filter((f) => /^install.*\.sh$/.test(f))
    .map((f) => fs.readFileSync(path.join(ops, f), 'utf8')).join('\n');
  const dirs = fs.readdirSync(ops).filter((d) => d.endsWith('.d') && fs.statSync(path.join(ops, d)).isDirectory());
  assert.ok(dirs.length >= 1);
  for (const d of dirs) {
    for (const conf of fs.readdirSync(path.join(ops, d)).filter((f) => f.endsWith('.conf'))) {
      assert.ok(scripts.includes(`"$here/${d}/${conf}"`), `${d}/${conf} is in the repo but no install-*.sh installs it`);
    }
  }
});
