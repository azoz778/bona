// scripts/ci/verify-live.mjs: proof that the publish arrived (DESIGN-v5 D5-5). Shadow mode (before the owner switches
// GitHub Pages to the branch): gh-pages on OUR Git server is the commit this run pushed (read with the job token), and
// then, within 15 minutes, gh-pages on GitHub is that commit too (the copy job on the main PC copied it; read with no
// sign-in). Apex mode (repo variable BONA_SITE_MODE=apex): the live https://bona-real-estate.com/build.json is this
// build, within 20 minutes. Local bare repos for both servers (the copy job is the test copying the commit while the
// script sleeps), git-http-stub.mjs where a sign-in matters, a fake fetch and clock: no network.
// The test addresses go in through main()'s options (ourRemote, remote, baseUrl), never the environment; the tests'
// git config sends the real addresses to a path that does not exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { authHeader } from '../ci/pages-git.mjs';
import { OUR_REMOTE, SHADOW_REMOTE, APEX_BASE, POLL_MS, SHADOW_MAX_MS, APEX_MAX_MS, isApex, main } from '../ci/verify-live.mjs';
import { startGitHttp } from './git-http-stub.mjs';
import { gitSpy } from './git-spy.mjs';

const SHA = 'c'.repeat(40);
const BUILD = { sha: SHA, build: '123-0a1b2c3d' };
const TOKEN = 'cafe'.repeat(10); // a stand-in for the job token: 40 hex, as Forgejo's
const HEADER = authHeader(TOKEN);
const B64 = HEADER.split(' ').at(-1);
/** In every test's git config: the real addresses go to a path that does not exist (no network, ever). */
const NO_NETWORK = '[url "file:///nonexistent/no-network/"]\n\tinsteadOf = git@github.com:\n\tinsteadOf = https://github.com/\n'
  + '\tinsteadOf = https://huawei.tail41aaa6.ts.net/\n';
const JOB = {
  FORGEJO_SERVER_URL: 'https://huawei.tail41aaa6.ts.net', FORGEJO_REPOSITORY: 'azoz778/bona',
  FORGEJO_TOKEN: TOKEN, GITHUB_TOKEN: TOKEN,
};

function git(cwd, args, env) {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * dist/build.json; "our Git server" (server/azoz778/bona.git) with the pushed commit on gh-pages (pushed: false = no
 * gh-pages); "GitHub" (github.git), with an older gh-pages (or none: github: 'none'), until copy() puts the pushed one there.
 */
function world({ pushed = true, github = 'old' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-verify-'));
  const cfg = path.join(root, 'gitconfig');
  fs.writeFileSync(cfg, NO_NETWORK);
  const env0 = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' };
  fs.mkdirSync(path.join(root, 'dist'));
  fs.writeFileSync(path.join(root, 'dist', 'build.json'), `${JSON.stringify(BUILD)}\n`);
  const server = path.join(root, 'server');
  const ours = path.join(server, 'azoz778', 'bona.git');
  const hub = path.join(root, 'github.git');
  for (const b of [ours, hub]) git(root, ['init', '-q', '--bare', '-b', 'main', b], env0);
  const site = path.join(root, 'site');
  git(root, ['init', '-q', '-b', 'gh-pages', site], env0);
  const commit = (msg) => {
    fs.writeFileSync(path.join(site, 'build.json'), JSON.stringify({ ...BUILD, msg }));
    git(site, ['add', '-A'], env0);
    git(site, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], env0);
    return git(site, ['rev-parse', 'HEAD'], env0);
  };
  const old = commit('yesterday');
  if (github === 'old') git(site, ['push', '-q', hub, 'HEAD:refs/heads/gh-pages'], env0);
  const now = commit('today');
  if (pushed) git(site, ['push', '-q', ours, 'HEAD:refs/heads/gh-pages'], env0);
  /** The copy job: gh-pages of our server to GitHub, a plain push. */
  const copy = () => git(site, ['push', '-q', hub, `${now}:refs/heads/gh-pages`], env0);
  return {
    root, server, ours, hub, ourRemote: `file://${ours}`, remote: `file://${hub}`, commit: now, old, copy,
    env0, env: { ...env0, ...JOB },
  };
}

/**
 * A fetch that answers from a list (the last answer repeats) and a clock that moves only when the script sleeps.
 * copyAfter: the copy job copies after that many sleeps (0 = before the first read; null = never).
 */
function fakes(answers, { copyAfter = null, copy = () => {} } = {}) {
  const calls = [];
  let t = 1_000_000;
  const sleeps = [];
  if (copyAfter === 0) copy();
  const fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), headers: Object.fromEntries(new Headers(opts.headers ?? {})) });
    const a = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (a instanceof Error) throw a;
    return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body), { status: a.status ?? 200 });
  };
  const sleep = async (ms) => {
    sleeps.push(ms);
    t += ms;
    if (copyAfter !== null && sleeps.length === copyAfter) copy();
  };
  return { calls, sleeps, fetch, now: () => t, sleep };
}

/** One run. ourRemote / remote: main()'s options (null = no option); baseUrl: main()'s option when given. */
async function run(w, { mode, commit, answers = [{ body: BUILD }], env, ourRemote = w.ourRemote, remote = w.remote, baseUrl, copyAfter = 0 } = {}) {
  const f = fakes(answers, { copyAfter, copy: w.copy });
  const out = [];
  const err = [];
  const e = { ...(env ?? w.env), BONA_SITE_MODE: mode, BONA_SITE_PUSHED_COMMIT: commit ?? w.commit ?? '' };
  const opts = { env: e, cwd: w.root, fetch: f.fetch, sleep: f.sleep, now: f.now, out: (s) => out.push(s), err: (s) => err.push(s) };
  if (ourRemote !== null) opts.ourRemote = ourRemote;
  if (remote !== null) opts.remote = remote;
  if (baseUrl !== undefined) opts.baseUrl = baseUrl;
  const code = await main(['dist'], opts);
  const lines = [...out, ...err];
  assert.ok(!lines.join('\n').includes(TOKEN) && !lines.join('\n').includes(B64), 'the token and the header are never printed');
  // The plan counts a shadow run by its line "verify-live: shadow": only a run that proved both servers prints it.
  const shadowLines = lines.filter((l) => l.startsWith('verify-live: shadow'));
  assert.equal(shadowLines.length, code === 0 && !isApex(mode) ? 1 : 0, `the "verify-live: shadow" line: ${lines.join(' | ')}`);
  return { code, out: out.join('\n'), err: err.join('\n'), ...f };
}

const rm = (w) => fs.rmSync(w.root, { recursive: true, force: true });

test('the constants: our Git server with the token, GitHub without a sign-in every 15 s for at most 15 minutes, the real address for at most 20', () => {
  assert.equal(OUR_REMOTE, 'https://huawei.tail41aaa6.ts.net/azoz778/bona.git');
  assert.equal(SHADOW_REMOTE, 'https://github.com/azoz778/bona.git');
  assert.equal(APEX_BASE, 'https://bona-real-estate.com');
  assert.equal(POLL_MS, 15_000);
  assert.equal(SHADOW_MAX_MS, 15 * 60 * 1000);
  assert.equal(APEX_MAX_MS, 20 * 60 * 1000);
});

test('isApex: only the word apex (any case, as the workflow\'s == compares); anything else is shadow mode', () => {
  for (const m of ['apex', 'APEX', 'Apex']) assert.equal(isApex(m), true, m);
  for (const m of ['', undefined, null, 'shadow', ' apex', 'apex ', 'apex1', 'true']) assert.equal(isApex(m), false, String(m));
});

test('shadow: the commit is on our Git server and already on GitHub -> exit 0, "verify-live: shadow", no wait, no web request', async () => {
  const w = world();
  try {
    for (const mode of [undefined, '', 'shadow']) {
      const r = await run(w, { mode });
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /^verify-live: our Git server: gh-pages is [0-9a-f]{40}, the commit this run pushed/m);
      assert.match(r.out, new RegExp(`^verify-live: shadow .*gh-pages on our Git server and on GitHub is ${w.commit}.*poll 1\\)`, 'm'));
      assert.equal(r.calls.length, 0, 'no fetch in shadow mode');
      assert.deepEqual(r.sleeps, []);
    }
  } finally { rm(w); }
});

test('shadow: GitHub has yesterday\'s commit until the copy job copies after 3 polls -> 3 waits of 15 s, then exit 0', async () => {
  const w = world();
  try {
    const r = await run(w, { mode: '', copyAfter: 3 });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.sleeps, [POLL_MS, POLL_MS, POLL_MS]);
    assert.match(r.err, new RegExp(`poll 1: gh-pages on GitHub is ${w.old.slice(0, 7)}; again in 15 s`));
    assert.match(r.out, /on GitHub after 45 s, poll 4\)/);
  } finally { rm(w); }
});

test('shadow: no gh-pages on GitHub yet, then the copy -> exit 0', async () => {
  const w = world({ github: 'none' });
  try {
    const r = await run(w, { mode: '', copyAfter: 1 });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /poll 1: no gh-pages on GitHub/);
  } finally { rm(w); }
});

test('shadow: the copy job never copies (the main PC is off) -> red after 15 minutes (61 polls), the message names the copy job', async () => {
  const w = world();
  try {
    const r = await run(w, { mode: '', copyAfter: null });
    assert.equal(r.code, 1);
    assert.match(r.err, /TIMEOUT: after 900 s and 61 polls, gh-pages on .* is still not [0-9a-f]{40}: the copy job on the main PC did not copy it/);
    assert.match(r.err, /homelab github-copy/);
    assert.equal(r.sleeps.length, 60);
    assert.ok(r.sleeps.every((ms) => ms === POLL_MS));
  } finally { rm(w); }
});

test('shadow: our Git server has another commit, or no gh-pages, or no pushed commit id -> red at once, GitHub never asked', async () => {
  const w = world();
  const empty = world({ pushed: false });
  try {
    const other = await run(w, { mode: '', commit: 'd'.repeat(40), copyAfter: null });
    assert.equal(other.code, 1);
    assert.match(other.err, new RegExp(`gh-pages on file://.*server.* is ${w.commit}, not d{40}`));
    assert.deepEqual(other.sleeps, []);
    const none = await run(empty, { mode: '', copyAfter: null });
    assert.equal(none.code, 1);
    assert.match(none.err, /gh-pages on .* is missing/);
    for (const commit of ['', 'abc', 'D'.repeat(40)]) {
      const bad = await run(w, { mode: '', commit: commit || ' ' });
      assert.equal(bad.code, 1, JSON.stringify(commit));
      assert.match(bad.err, /BONA_SITE_PUSHED_COMMIT/);
    }
  } finally { for (const x of [w, empty]) rm(x); }
});

test('shadow: a job of another server or repo, no token, or NODE_DEBUG naming child_process -> red before any git command', async () => {
  const w = world();
  try {
    for (const [change, why] of [
      [{ FORGEJO_TOKEN: '' }, /FORGEJO_TOKEN/],
      [{ FORGEJO_SERVER_URL: 'http://huawei.tail41aaa6.ts.net' }, /https/],
      [{ FORGEJO_SERVER_URL: 'https://codeberg.org' }, /site branch is/],
      [{ FORGEJO_REPOSITORY: 'azoz778/other' }, /site branch is/],
      [{ NODE_DEBUG: 'child_process' }, /NODE_DEBUG/],
      [{ NODE_DEBUG: '*' }, /NODE_DEBUG/],
    ]) {
      const sp = gitSpy({ dir: w.root, env: { ...w.env, ...change }, token: TOKEN, b64: B64 });
      const before = sp.calls().length;
      const r = await run(w, { mode: '', env: sp.env });
      assert.equal(r.code, 1, JSON.stringify(change));
      assert.match(r.err, why);
      assert.deepEqual(sp.calls().slice(before), [], `${JSON.stringify(change)}: no git command ran`);
    }
  } finally { rm(w); }
});

test('shadow: a git config that rewrites our address or the GitHub address is red (on the main PC github.com points at our Git server)', async () => {
  const w = world();
  try {
    for (const target of [w.ours, w.hub]) {
      const cfg = path.join(w.root, 'rewrite');
      fs.writeFileSync(cfg, `${NO_NETWORK}[url "file://${w.root}/elsewhere.git"]\n\tinsteadOf = file://${target}\n`);
      const r = await run(w, { mode: '', env: { ...w.env, GIT_CONFIG_GLOBAL: cfg } });
      assert.equal(r.code, 1, target);
      assert.match(r.err, /rewrit/);
    }
  } finally { rm(w); }
});

test('shadow: the token never on a git command line; only the read of our Git server gets the header; GitHub is read without it', async () => {
  const w = world();
  try {
    const sp = gitSpy({ dir: w.root, env: w.env, token: TOKEN, b64: B64 });
    const r = await run(w, { mode: '', env: sp.env, copyAfter: 2 });
    assert.equal(r.code, 0, r.err);
    const calls = sp.calls();
    assert.equal(calls.length, 2 + 1 + 3, `get-url and the read of our server, get-url of GitHub, 3 reads of GitHub: ${calls.join(' | ')}`);
    for (const line of calls) {
      const [argv, env, header, ...args] = line.split(' ');
      const cmd = args.join(' ');
      assert.equal(argv, '-', `on the command line: git ${cmd}`);
      assert.equal(env, '-', `the token itself in the environment: git ${cmd}`);
      const ours = cmd === `ls-remote ${w.ourRemote} refs/heads/gh-pages`;
      assert.equal(header, ours ? 'AUTH' : '-', `the header: git ${cmd}`);
    }
  } finally { rm(w); }
});

test('shadow over http: our Git server gets exactly the job token\'s header; GitHub gets none, also when a config file adds one; a GitHub that wants a sign-in is red at once', async () => {
  const w = world();
  const ours = await startGitHttp({ root: w.server, expectAuth: HEADER.replace(/^Authorization: /, ''), log: path.join(w.root, 'ours.log') });
  // "GitHub" behind a stub that wants some sign-in: a repo that went private. Shadow mode must not send our token there.
  const hubRoot = path.join(w.root, 'hub-root');
  fs.mkdirSync(path.join(hubRoot, 'azoz778'), { recursive: true });
  fs.renameSync(w.hub, path.join(hubRoot, 'azoz778', 'bona.git'));
  const hub = await startGitHttp({ root: hubRoot, expectAuth: 'Basic c29tZW9uZTpwcml2YXRl', log: path.join(w.root, 'hub.log') });
  try {
    const cfg = path.join(w.root, 'gitconfig-extra');
    fs.writeFileSync(cfg, `${NO_NETWORK}[http]\n\textraHeader = Authorization: Basic c29tZW9uZTplbHNl\n`);
    const r = await run(w, {
      mode: '', env: { ...w.env, GIT_CONFIG_GLOBAL: cfg }, copyAfter: null,
      ourRemote: `${ours.url}/azoz778/bona.git`, remote: `${hub.url}/azoz778/bona.git`,
    });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /verify-live: our Git server: gh-pages is/);
    assert.match(r.err, /GitHub asks for a sign-in .*private/);
    assert.deepEqual(r.sleeps, [], 'red at once, no 15 minutes of polls');
    assert.deepEqual([...new Set(ours.requests().map((q) => q.auth))], ['ok'], 'our server: one Authorization header, the right one');
    assert.deepEqual(hub.requests().map((q) => q.auth), ['none'], 'GitHub: no Authorization header at all, one try');
  } finally {
    await ours.stop();
    await hub.stop();
    rm(w);
  }
});

test('shadow over http: a token our Git server does not take is red, GitHub never asked', async () => {
  const w = world();
  const ours = await startGitHttp({ root: w.server, expectAuth: authHeader('0'.repeat(40)).replace(/^Authorization: /, ''), log: path.join(w.root, 'ours.log') });
  try {
    const r = await run(w, { mode: '', ourRemote: `${ours.url}/azoz778/bona.git` });
    assert.equal(r.code, 1);
    assert.match(r.err, /reading gh-pages on http:.* failed/);
    assert.doesNotMatch(r.out, /our Git server: gh-pages is/);
  } finally {
    await ours.stop();
    rm(w);
  }
});

test('apex: polls the live build.json with no-cache until it is this build (sha and marker), every 15 s; needs no token', async () => {
  const w = world();
  try {
    const old = { sha: 'b'.repeat(40), build: '122-ffffffff' };
    const r = await run(w, { mode: 'apex', env: w.env0, answers: [{ body: old }, { body: old }, { body: BUILD }] });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.calls.length, 3);
    assert.deepEqual(r.calls.map((c) => c.url), [1, 2, 3].map((n) => `https://bona-real-estate.com/build.json?run=123&poll=${n}`));
    for (const c of r.calls) assert.equal(c.headers['cache-control'], 'no-cache');
    assert.deepEqual(r.sleeps, [POLL_MS, POLL_MS]);
    assert.match(r.out, /^verify-live: apex: .*123-0a1b2c3d \(poll 3, after 30 s\)/m);
  } finally { rm(w); }
});

test('apex: the same commit with yesterday\'s marker is not this build: red after 20 minutes (81 polls)', async () => {
  const w = world();
  try {
    const r = await run(w, { mode: 'apex', answers: [{ body: { sha: SHA, build: '99-00000000' } }] });
    assert.equal(r.code, 1);
    assert.match(r.err, /TIMEOUT: after 1200 s and 81 polls/);
    assert.equal(r.calls.length, 81, 'at 0, 15, ..., 1200 s');
    assert.ok(r.sleeps.every((ms) => ms === POLL_MS));
  } finally { rm(w); }
});

test('apex: a network error, a 404, a 5xx or a body that is not JSON is one more poll, not the end', async () => {
  const w = world();
  try {
    const r = await run(w, { mode: 'apex', answers: [new TypeError('fetch failed'), { status: 404, body: 'nope' }, { status: 503, body: '' }, { body: '<html>' }, { body: BUILD }] });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.calls.length, 5);
  } finally { rm(w); }
});

test('apex: the address can be replaced through main()\'s options only (the tests); the job has no way to change it', async () => {
  const w = world();
  try {
    const r = await run(w, { mode: 'apex', baseUrl: 'http://127.0.0.1:9' });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.calls[0].url, 'http://127.0.0.1:9/build.json?run=123&poll=1');
  } finally { rm(w); }
});

test('the old test-only variables in the environment are ignored: BONA_SITE_TEST_BASE_URL (apex), BONA_SITE_TEST_REMOTE (shadow)', async () => {
  const w = world();
  try {
    const a = await run(w, { mode: 'apex', env: { ...w.env, BONA_SITE_TEST_BASE_URL: 'http://127.0.0.1:9' } });
    assert.equal(a.code, 0, a.err);
    assert.equal(a.calls[0].url, 'https://bona-real-estate.com/build.json?run=123&poll=1', 'the real address (a fake fetch)');
    // No address options: the script reads OUR_REMOTE, which the tests' git config sends to a path that does not exist.
    const s = await run(w, { mode: '', ourRemote: null, remote: null, env: { ...w.env, BONA_SITE_TEST_REMOTE: w.remote } });
    assert.equal(s.code, 1, s.out);
    assert.match(s.err, /rewrites https:\/\/huawei\.tail41aaa6\.ts\.net\/azoz778\/bona\.git/);
    // Our server given, GitHub not: the script reads SHADOW_REMOTE, sent nowhere by the same config.
    const g = await run(w, { mode: '', remote: null, env: { ...w.env, BONA_SITE_TEST_REMOTE: w.remote } });
    assert.equal(g.code, 1, g.out);
    assert.match(g.err, /rewrites https:\/\/github\.com\/azoz778\/bona\.git/);
  } finally { rm(w); }
});

test('no readable dist/build.json, or no dist argument: red in both modes', async () => {
  const w = world();
  try {
    fs.writeFileSync(path.join(w.root, 'dist', 'build.json'), '{"sha":"x"}');
    for (const mode of ['', 'apex']) {
      const r = await run(w, { mode });
      assert.equal(r.code, 1, mode);
      assert.match(r.err, /build\.json/);
    }
    const f = fakes([]);
    assert.equal(await main([], { env: w.env, cwd: w.root, fetch: f.fetch, sleep: f.sleep, now: f.now, out: () => {}, err: () => {} }), 2);
  } finally { rm(w); }
});
