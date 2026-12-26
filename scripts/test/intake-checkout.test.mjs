// bona-intake runs from its own checkout (~/bona-intake). A daily job fetches and, when origin/main has
// a commit the tree does not run yet and no job holds the intake lock, try-restarts the daemon; the
// unit's own start-up then moves the tree while the daemon is stopped. Everything here runs in a temp
// dir with a fake `systemctl`; nothing touches the real units, ~/bona-intake or the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { acquireLock } from '../../services/intake/lib/lock.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ops = path.join(here, '../../ops/systemd');
const git = (cwd, ...a) => { const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
const deadPid = () => Number(spawnSync('sh', ['-c', 'echo $$']).stdout.toString().trim());

function rig(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-intake-ck-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const origin = path.join(tmp, 'origin'), clone = path.join(tmp, 'clone'), tree = path.join(tmp, 'bona-intake'), data = path.join(tmp, 'data'), bin = path.join(tmp, 'bin');
  fs.mkdirSync(path.join(origin, 'ops/systemd'), { recursive: true }); fs.mkdirSync(data); fs.mkdirSync(bin);
  git(origin, 'init', '-q', '-b', 'main');
  fs.copyFileSync(path.join(ops, 'sync-intake-tree.sh'), path.join(origin, 'ops/systemd/sync-intake-tree.sh'));
  fs.writeFileSync(path.join(origin, 'v.txt'), '1');
  git(origin, 'add', '-A'); git(origin, 'commit', '-q', '-m', 'one');
  spawnSync('git', ['clone', '-q', origin, clone]);
  git(clone, 'worktree', 'add', '--detach', tree, 'refs/remotes/origin/main');
  // Fake systemctl: `is-active` answers from $BONA_DATA/state (default active, exit 0 only when active, as systemd does);
  // every other call is logged.
  fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\ncase "$*" in *is-active*) s=$(cat "$BONA_DATA/state" 2>/dev/null || echo active); echo "$s"; [ "$s" = active ]; exit $?;; esac\necho "$@" >> "$BONA_DATA/systemctl.log"\n', { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, BONA_DATA: data };
  const run = () => spawnSync('bash', [path.join(tree, 'ops/systemd/sync-intake-tree.sh'), tree], { encoding: 'utf8', env });
  const restarts = () => { const f = path.join(data, 'systemctl.log'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n') : []; };
  const push = (n) => { fs.writeFileSync(path.join(origin, 'v.txt'), String(n)); git(origin, 'commit', '-q', '-am', `c${n}`); };
  return { origin, tree, data, run, restarts, push };
}
const RESTART = ['--user --no-block try-restart bona-intake.service'];

test('no new commit: no restart', (t) => {
  const r = rig(t); const out = r.run();
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(out.stdout, /already at origin\/main/);
  assert.deepEqual(r.restarts(), []);
});

test('a new commit on origin/main: try-restart once; the job itself never moves the tree', (t) => {
  const r = rig(t); r.push(2);
  const before = git(r.tree, 'rev-parse', 'HEAD');
  const out = r.run();
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.deepEqual(r.restarts(), RESTART);
  assert.equal(git(r.tree, 'rev-parse', 'HEAD'), before, 'the unit start-up moves the tree, not this job');
  assert.equal(git(r.tree, 'rev-parse', 'refs/remotes/origin/main'), git(r.origin, 'rev-parse', 'HEAD'));
});

test('a live lock in the real format (acquireLock): busy, no restart; after release the next run restarts', async (t) => {
  const r = rig(t); r.push(2);
  const release = await acquireLock(path.join(r.data, 'intake.lock'), { label: 'pdf 20261215-0930-1', timeoutMs: 1000 });
  try {
    const out = r.run();
    assert.equal(out.status, 0, out.stdout + out.stderr); assert.match(out.stdout, /holds its lock/);
    assert.deepEqual(r.restarts(), []);
  } finally { release(); }
  const again = r.run();
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.deepEqual(r.restarts(), RESTART, 'the tree stayed behind, so the next run retries');
});

test('a stale lock (dead pid, real JSON format with digits in label and time) does not block', (t) => {
  const r = rig(t); r.push(2);
  fs.writeFileSync(path.join(r.data, 'intake.lock'), `${JSON.stringify({ pid: deadPid(), label: 'pdf 20261215-0930-1', at: new Date().toISOString() })}\n`);
  const out = r.run();
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.deepEqual(r.restarts(), RESTART);
});

test('a live-looking lock older than 6 h is stale (a recycled pid after a reboot), as in lock.mjs', async (t) => {
  const r = rig(t); r.push(2);
  const lock = path.join(r.data, 'intake.lock');
  const release = await acquireLock(lock, { label: 'pdf 20261215-0930-1', timeoutMs: 1000 });
  try {
    const old = new Date(Date.now() - 7 * 3600 * 1000); fs.utimesSync(lock, old, old);
    const out = r.run();
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.deepEqual(r.restarts(), RESTART);
  } finally { release(); }
});

for (const state of ['activating', 'inactive', 'failed']) {
  test(`intake ${state}: no restart (a start in progress is never cut; its start-up moves the tree)`, (t) => {
    const r = rig(t); r.push(2); fs.writeFileSync(path.join(r.data, 'state'), state);
    const out = r.run();
    assert.equal(out.status, 0, out.stdout + out.stderr); assert.match(out.stdout, /not running/);
    assert.deepEqual(r.restarts(), []);
  });
}

test('a lock without a readable pid counts as busy (fail safe)', (t) => {
  const r = rig(t); r.push(2);
  fs.writeFileSync(path.join(r.data, 'intake.lock'), 'garbage\n');
  const out = r.run();
  assert.equal(out.status, 0); assert.deepEqual(r.restarts(), []);
});

test('fetch fails (no network): the run fails (the unit retries it), no restart', (t) => {
  const r = rig(t); fs.renameSync(r.origin, r.origin + '-gone');
  const out = r.run();
  assert.notEqual(out.status, 0, out.stdout + out.stderr);
  assert.deepEqual(r.restarts(), []);
});

test('a dirty tree: the run fails (visible), nothing is touched, no restart', (t) => {
  const r = rig(t); r.push(2); fs.writeFileSync(path.join(r.tree, 'v.txt'), 'edited');
  const out = r.run();
  assert.notEqual(out.status, 0);
  assert.equal(fs.readFileSync(path.join(r.tree, 'v.txt'), 'utf8'), 'edited');
  assert.deepEqual(r.restarts(), []);
});

test('the intake unit: sync, guard, deps in that order; the daemon keeps its code read-only', () => {
  const unit = fs.readFileSync(path.join(ops, 'bona-intake.service'), 'utf8').split('\n').filter((l) => !l.startsWith(';')).join('\n');
  assert.match(unit, /^WorkingDirectory=%h\/bona-intake$/m);
  assert.match(unit, /^ExecStart=\S*\/node %h\/bona-intake\/services\/intake\/index\.mjs$/m);
  assert.doesNotMatch(unit, /%h\/bona\/(services|ops|scripts)/);
  // The guard alone would refuse after any fetch in ~/bona (shared origin/main), so the sync comes first.
  // The two writing steps carry "+" (outside the sandbox); the guard and the daemon stay sandboxed.
  const pre = unit.split('\n').filter((l) => l.startsWith('ExecStartPre='));
  assert.equal(pre.length, 3, pre.join('\n'));
  assert.match(pre[0], /^ExecStartPre=-\+\S*timeout 60 .*sync-publish-tree\.sh %h\/bona-intake$/);
  assert.match(pre[1], /^ExecStartPre=\/usr\/bin\/env bash %h\/bona-intake\/ops\/systemd\/guard-main\.sh %h\/bona-intake$/);
  assert.match(pre[2], /^ExecStartPre=-\+\S*timeout 600 .*ensure-deps\.sh %h\/bona-intake$/);
  assert.match(unit, /^ReadWritePaths=%h\/bona-data %h\/bona-bot$/m);
  assert.doesNotMatch(unit, /^ReadWritePaths=.*(%h\/bona-intake|%h\/bona\/\.git)/m);
});

test('the intake unit: a helper killed for memory is a failed run, not a stop of the bot; the ceiling and the restart stay', () => {
  const service = fs.readFileSync(path.join(ops, 'bona-intake.service'), 'utf8').split('[Service]')[1].split('\n[Install]')[0];
  for (const line of ['OOMPolicy=continue', 'MemoryHigh=1536M', 'MemoryMax=2G', 'Restart=always']) assert.ok(service.split('\n').includes(line), line);
});

test('the sync job: retries a failed run, then stays failed; writes only ~/bona/.git; timer at 04:30 and 05:30', () => {
  const svc = fs.readFileSync(path.join(ops, 'bona-intake-sync.service'), 'utf8');
  assert.match(svc, /^ExecStart=.*sync-intake-tree\.sh %h\/bona-intake$/m);
  assert.match(svc, /^Restart=on-failure$/m);
  assert.match(svc, /^RestartSec=15min$/m);
  assert.match(svc, /^StartLimitBurst=\d+$/m);
  assert.match(svc, /^ReadWritePaths=%h\/bona\/\.git$/m);
  const timer = fs.readFileSync(path.join(ops, 'bona-intake-sync.timer'), 'utf8');
  const cal = [...timer.matchAll(/^OnCalendar=(.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(cal, ['*-*-* 04:30:00 Asia/Riyadh', '*-*-* 05:30:00 Asia/Riyadh']);
  for (const [c, want] of [[cal[0], '04:30:00'], [cal[1], '05:30:00']]) {
    const v = spawnSync('systemd-analyze', ['calendar', c], { encoding: 'utf8' });
    if (v.error) continue; // no systemd-analyze on this box
    assert.match(v.stdout, new RegExp(`Normalized form: \\*-\\*-\\* ${want} Asia/Riyadh`), v.stdout);
  }
});

test('scripts parse, and systemd accepts the three unit files', () => {
  for (const f of ['sync-intake-tree.sh', 'install-intake.sh']) assert.equal(spawnSync('bash', ['-n', path.join(ops, f)]).status, 0, f);
  const v = spawnSync('systemd-analyze', ['--user', 'verify', ...['bona-intake.service', 'bona-intake-sync.service', 'bona-intake-sync.timer'].map((f) => path.join(ops, f))], { encoding: 'utf8' });
  if (v.error) return; // no systemd-analyze on this box
  assert.doesNotMatch(v.stdout + v.stderr, /(error|invalid|unknown (key|section))/i);
});
