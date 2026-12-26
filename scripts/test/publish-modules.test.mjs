// What the daily publishers need from node_modules, and what they say when it is missing.
//   bona-daily@   (Instagram, Facebook) needs nothing: an emptied node_modules must never cost a post there.
//   bona-browser@ (TikTok, LinkedIn) renders with sharp. ensure-deps.sh repairs node_modules before each run; when that
//                 repair fails, the run itself must still start, post nothing, and tell Uptime Kuma.
// Everything here runs in temp folders; the heartbeat goes to a made-up address through a fake fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isBuiltin } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const social = path.join(repo, 'scripts/social'), ops = path.join(repo, 'ops/systemd');
function tmpdir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-modules-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Every file a script can load (static and literal dynamic imports, followed), and the npm packages they name. */
function reach(entry) {
  const files = new Set(), packages = new Set();
  const walk = (file) => {
    if (files.has(file)) return;
    files.add(file);
    const code = fs.readFileSync(file, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    for (const m of code.matchAll(/(?:^|[;}\s])(?:import|export)\s[^;'"]*?from\s*['"]([^'"]+)['"]|(?:^|[;\s])import\s*['"]([^'"]+)['"]|\b(?:import|require)\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (spec.startsWith('.')) walk(path.resolve(path.dirname(file), spec));
      else if (!isBuiltin(spec)) packages.add(spec);
    }
  };
  walk(entry);
  return { files: [...files].map((f) => path.relative(social, f)), packages: [...packages] };
}

test('the Instagram/Facebook job loads no npm package, so an emptied node_modules cannot stop a post', () => {
  const { files, packages } = reach(path.join(social, 'daily-publish.mjs'));
  for (const f of ['property-publish.mjs', 'video-publish.mjs', 'publish.mjs', 'lib/heartbeat.mjs']) assert.ok(files.includes(f), `the walk did not reach ${f}`);
  assert.deepEqual(packages, [], 'its unit has no ensure-deps.sh: keep packages out of this path, or add that step and an alarm for it');
  // The control: the same walk does see the browser job's sharp.
  assert.deepEqual(reach(path.join(social, 'browser-publish.mjs')).packages, ['sharp']);
});

test('the browser unit: sync and deps may fail, the guard may not; the run then reports a failed repair itself', () => {
  const pre = fs.readFileSync(path.join(ops, 'bona-browser@.service'), 'utf8').split('\n').filter((l) => l.startsWith('ExecStartPre='));
  assert.equal(pre.length, 3, pre.join('\n'));
  assert.match(pre[0], /^ExecStartPre=-\/usr\/bin\/timeout 60 .*sync-publish-tree\.sh %h\/bona-publish$/);
  assert.match(pre[1], /^ExecStartPre=\/usr\/bin\/env bash .*guard-main\.sh %h\/bona-publish$/);
  assert.match(pre[2], /^ExecStartPre=-\/usr\/bin\/timeout 600 .*ensure-deps\.sh %h\/bona-publish$/);
});

/**
 * The real run() of the browser job in its own process, where `sharp` cannot be found (as with an emptied
 * node_modules). Returns what the run did, what Uptime Kuma is told at the day's first and last run, and the ledger.
 */
function runWithoutSharp(t, channel, now, { ledger = [], off = false } = {}) {
  const dir = tmpdir(t), root = path.join(dir, 'repo'), data = path.join(dir, 'data');
  fs.mkdirSync(path.join(root, 'marketing/daily'), { recursive: true });
  fs.writeFileSync(path.join(root, 'marketing/daily/property-policy.json'), JSON.stringify({ days: ['sun'], repeatDays: 30, countries: ['SA'], categories: ['buy'], renders: 'off-plan-only', reviewValidDays: 90, adLicence: { requirement: 'waived', by: 'owner', on: '2026-10-05' } }));
  for (const d of ['daily', 'switches', channel]) fs.mkdirSync(path.join(data, d), { recursive: true });
  fs.writeFileSync(path.join(data, 'daily', `heartbeat-${channel}.url`), 'https://kuma.invalid/api/push/made-up');
  if (off) fs.writeFileSync(path.join(data, 'switches', `post_${channel}`), '0');
  const file = path.join(data, channel, 'published.jsonl');
  fs.writeFileSync(file, ledger.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const code = `
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(spec, ctx, next) {
      if (spec === 'sharp') throw Object.assign(new Error("Cannot find package 'sharp' imported from " + ctx.parentURL), { code: 'ERR_MODULE_NOT_FOUND' });
      return next(spec, ctx);
    } });
    const { run, browserBeat } = await import(${JSON.stringify(pathToFileURL(path.join(social, 'browser-publish.mjs')).href)});
    const { pushHeartbeat } = await import(${JSON.stringify(pathToFileURL(path.join(social, 'lib/heartbeat.mjs')).href)});
    const channel = ${JSON.stringify(channel)}, day = ${JSON.stringify(now)}, [first, last] = channel === 'tiktok' ? ['21:45', '22:45'] : ['09:30', '10:30'];
    const at = (time) => new Date(day + 'T' + time + ':00+03:00');
    globalThis.fetch = async () => { throw new Error('no network in this test'); };
    let result = null, error = null;
    try { result = await run(channel, { env: { BONA_DATA: ${JSON.stringify(data)} }, root: ${JSON.stringify(root)}, now: at(last), clock: () => at(last), log() {} }); } catch (e) { error = e; }
    const sent = [];
    await pushHeartbeat(channel, browserBeat(channel, { result, error, now: at(last), end: at(last) }), { dataDir: ${JSON.stringify(data)}, log() {}, fetchImpl: async (u) => { sent.push(u); return { ok: true }; } });
    console.log(JSON.stringify({ status: result?.status ?? null, error: error?.message ?? null, uncertain: Boolean(error?.uncertain),
      early: browserBeat(channel, { result, error, now: at(first), end: at(first) }), sent }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', cwd: dir, env: { PATH: process.env.PATH, HOME: dir } });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').at(-1));
  const url = out.sent.length ? new URL(out.sent[0]) : null;
  return { ...out, kuma: url && { host: url.host, status: url.searchParams.get('status'), msg: url.searchParams.get('msg') }, rows: fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) };
}

const SUN = '2026-12-27', FRI = '2026-12-25';
for (const channel of ['tiktok', 'linkedin']) {
  test(`${channel}: modules missing on a day with a post due → nothing posted or recorded, quiet while a retry is left, then down with the reason`, (t) => {
    const r = runWithoutSharp(t, channel, SUN);
    assert.match(r.error, /^its modules do not load and the self-repair \(ensure-deps\.sh\) did not help; nothing was posted: Cannot find package 'sharp'/);
    assert.equal(r.uncertain, false, 'the next run may try again');
    assert.deepEqual(r.rows, []);
    assert.equal(r.early, null);
    assert.equal(r.kuma.host, 'kuma.invalid');
    assert.equal(r.kuma.status, 'down');
    assert.match(r.kuma.msg, new RegExp(`^${channel}: its modules do not load .*nothing was posted: Cannot find package 'sharp'`));
  });
}

test('modules missing when nothing is due says nothing new: posted already, a rest day and a paused channel stay up', (t) => {
  const done = [{ channel: 'tiktok', date: SUN, id: `bona-tiktok-${SUN}`, status: 'published', url: 'https://www.tiktok.com/@x/video/1', at: `${SUN}T18:50:00Z` }];
  for (const [status, day, opts] of [['already-published', SUN, { ledger: done }], ['off-day', FRI, {}], ['paused', SUN, { off: true }]]) {
    const r = runWithoutSharp(t, 'tiktok', day, opts);
    assert.equal(r.error, null, status);
    assert.equal(r.status, status);
    assert.equal(r.kuma.status, 'up', status);
  }
});

test('modules missing never hides an earlier post that is uncertain: down at the first run', (t) => {
  const r = runWithoutSharp(t, 'tiktok', SUN, { ledger: [{ channel: 'tiktok', date: '2026-12-24', id: 'bona-tiktok-2026-12-24', status: 'uncertain', at: '2026-12-24T18:50:00Z' }] });
  assert.equal(r.uncertain, true);
  assert.match(r.error, /an earlier post is uncertain/);
  assert.equal(r.early.status, 'down');
});

test('ensure-deps.sh repairs an empty folder and a folder without sharp, and leaves a good one alone', (t) => {
  const dir = tmpdir(t), tree = path.join(dir, 'tree'), bin = path.join(dir, 'bin'), calls = path.join(dir, 'npm-calls');
  fs.mkdirSync(tree); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(tree, 'package.json'), '{"type":"module"}'); fs.writeFileSync(path.join(tree, 'package-lock.json'), '{}');
  fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\necho "$*" >> "${calls}"\nmkdir -p node_modules/sharp && echo '{"name":"sharp","main":"index.js"}' > node_modules/sharp/package.json && echo 'module.exports = 1' > node_modules/sharp/index.js\n`, { mode: 0o755 });
  const npm = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).length : 0);
  const ensure = () => spawnSync('bash', [path.join(ops, 'ensure-deps.sh'), tree], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, BONA_DATA: path.join(dir, 'data') } });
  const sharp = path.join(tree, 'node_modules/sharp');
  for (const [name, breakIt, installs] of [['no node_modules', () => {}, 1], ['good', () => {}, 1], ['sharp gone', () => fs.rmSync(sharp, { recursive: true }), 2], ['emptied by an npm ci elsewhere', () => { fs.rmSync(path.join(tree, 'node_modules'), { recursive: true }); fs.mkdirSync(path.join(tree, 'node_modules')); }, 3]]) {
    breakIt();
    const r = ensure();
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.ok(fs.existsSync(sharp), name);
    assert.equal(npm(), installs, name);
  }
});
