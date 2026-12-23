// bona-daily@facebook and @instagram start in the same second and both bring ~/bona-publish to origin/main
// (ops/systemd/sync-publish-tree.sh), then each runs guard-main.sh. Everything here runs in a temp dir; nothing touches
// the real units, ~/bona-publish or the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ops = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ops/systemd');
const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

/** A publish tree one commit behind origin/main, and a `git` whose checkout takes `slow` seconds longer. */
function rig(t, { slow = 0 } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-sync-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const [origin, clone, tree, bin] = ['origin', 'clone', 'bona-publish', 'bin'].map((d) => path.join(tmp, d));
  fs.mkdirSync(origin); fs.mkdirSync(bin);
  git(origin, 'init', '-q', '-b', 'main');
  for (let i = 0; i < 40; i += 1) fs.writeFileSync(path.join(origin, `f${i}.txt`), '1');
  git(origin, 'add', '-A'); git(origin, 'commit', '-q', '-m', 'one');
  assert.equal(spawnSync('git', ['clone', '-q', origin, clone]).status, 0);
  git(clone, 'worktree', 'add', '-q', '--detach', tree, 'refs/remotes/origin/main');
  for (let i = 0; i < 40; i += 1) fs.writeFileSync(path.join(origin, `f${i}.txt`), '2');
  git(origin, 'commit', '-q', '-am', 'two');
  // As a checkout of a big change is: the index is locked and the first file is written, the rest comes later.
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/bash
case " $* " in *" checkout "*)
  l="$("${real}" -C "$2" rev-parse --absolute-git-dir)/index.lock"
  if ( set -C; : > "$l" ) 2>/dev/null; then echo 2 > "$2/f0.txt"; sleep ${slow}; rm "$l"; "${real}" -C "$2" checkout -q -f -- . ; fi;;
esac
exec "${real}" "$@"
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  /** What one unit does before it posts: sync ("-": a failure goes on), then the guard. */
  const start = () => new Promise((resolve) => {
    const c = spawn('bash', ['-c', `bash "${ops}/sync-publish-tree.sh" "$1"; echo "sync=$?"; bash "${ops}/guard-main.sh" "$1"; echo "guard=$?"`, 'x', tree], { env });
    let out = '';
    for (const s of [c.stdout, c.stderr]) s.on('data', (d) => { out += d; });
    c.on('close', () => resolve(out));
  });
  const lock = path.join(git(tree, 'rev-parse', '--absolute-git-dir'), 'bona-sync.lock');
  return { origin, tree, env, start, lock };
}

test('two channels that start together: one moves the tree, the other waits; both guards pass', async (t) => {
  const r = rig(t, { slow: 0.7 });
  const outs = await Promise.all([r.start(), r.start()]);
  for (const out of outs) {
    assert.match(out, /sync=0\n/, out);
    assert.match(out, /guard=0\n/, out);
    assert.doesNotMatch(out, /failed|refusing/, out);
  }
  assert.equal(outs.filter((o) => /now at origin\/main/.test(o)).length, 1);
  assert.equal(outs.filter((o) => /already at origin\/main/.test(o)).length, 1);
  assert.equal(git(r.tree, 'rev-parse', 'HEAD'), git(r.origin, 'rev-parse', 'HEAD'));
  assert.equal(git(r.tree, 'status', '--porcelain'), '', 'the lock file is no change in the tree');
});

test('the lock goes when the sync ends, and an old lock file stops nobody', async (t) => {
  const r = rig(t);
  fs.writeFileSync(r.lock, '');
  assert.match(await r.start(), /now at origin\/main[^]*sync=0\n[^]*guard=0\n/);
  assert.equal(spawnSync('flock', ['-n', r.lock, 'true']).status, 0);
});

test('a sync that hangs: the other one gives up without touching the tree, and says so', async (t) => {
  const r = rig(t);
  const before = git(r.tree, 'rev-parse', 'HEAD');
  // the same script with a short wait, so that the test does not take 30 s
  const quick = path.join(path.dirname(r.tree), 'sync.sh');
  const src = fs.readFileSync(path.join(ops, 'sync-publish-tree.sh'), 'utf8');
  assert.equal(src.split('-w 30 ').length, 2);
  fs.writeFileSync(quick, src.replace('-w 30 ', '-w 0.3 '));
  const holder = spawn('flock', ['-o', r.lock, 'sleep', '20'], { detached: true });
  t.after(() => { try { process.kill(-holder.pid); } catch { /* gone */ } });
  for (let i = 0; i < 100 && (!fs.existsSync(r.lock) || spawnSync('flock', ['-n', r.lock, 'true']).status === 0); i += 1) await new Promise((ok) => setTimeout(ok, 20));
  const out = spawnSync('bash', [quick, r.tree], { encoding: 'utf8', env: r.env });
  assert.equal(out.status, 75, out.stdout + out.stderr);
  assert.match(out.stdout, /another sync of .* still runs/);
  assert.equal(git(r.tree, 'rev-parse', 'HEAD'), before);
});

test('a background job of git (its own housekeeping) does not keep the lock', async (t) => {
  const r = rig(t);
  const pidFile = path.join(path.dirname(r.tree), 'job.pid'), fake = path.join(path.dirname(r.tree), 'bin/git');
  fs.writeFileSync(fake, fs.readFileSync(fake, 'utf8').replace('case " $* "', `case " $* " in *" fetch "*) sleep 20 >/dev/null 2>&1 & echo $! > "${pidFile}";; esac\ncase " $* "`));
  t.after(() => { try { process.kill(Number(fs.readFileSync(pidFile, 'utf8'))); } catch { /* gone */ } });
  assert.match(await r.start(), /sync=0\n[^]*guard=0\n/);
  assert.doesNotThrow(() => process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 0), 'the job still runs');
  assert.equal(spawnSync('flock', ['-n', r.lock, 'true']).status, 0);
});

test('failures keep their exit status and their line: no worktree, local edits', async (t) => {
  const r = rig(t);
  const sync = (tree) => spawnSync('bash', [path.join(ops, 'sync-publish-tree.sh'), tree], { encoding: 'utf8', env: r.env });
  const none = sync(path.join(path.dirname(r.tree), 'nothing'));
  assert.equal(none.status, 1); assert.match(none.stdout, /is not a git worktree/);
  const broken = path.join(path.dirname(r.tree), 'broken');
  fs.mkdirSync(broken); fs.writeFileSync(path.join(broken, '.git'), 'gitdir: /nowhere/at/all\n');
  const unreadable = sync(broken);
  assert.equal(unreadable.status, 1); assert.match(unreadable.stdout, /no readable git folder/);
  fs.writeFileSync(path.join(r.tree, 'f1.txt'), 'edited');
  const edited = sync(r.tree);
  assert.equal(edited.status, 1); assert.match(edited.stdout, /local modifications/);
});
