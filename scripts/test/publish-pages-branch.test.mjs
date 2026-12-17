// scripts/ci/publish-pages-branch.mjs: the one step that writes the built site. It pushes dist/ as one new commit on
// gh-pages of azoz778/bona on OUR Git server, with the job's own token, never forces, and never puts an older build over
// a newer one (DESIGN-v5 D5-1). The copy job on the main PC takes the branch to GitHub; no GitHub address is in here.
// "Our Git server" is a local bare repo (file://, so the clone is shallow as it is over https), or, for the token, the
// same bare repo behind git-http-stub.mjs (git's own smart-HTTP server behind a node server that wants exactly one
// Authorization header, the job token's). No test needs the network.
//
// A git template hook (init.templateDir in the test's own global git config) runs inside the script's clone: it
// records what the script left on disk, and, in the race test, moves gh-pages on the server before the script pushes.
// A `git` first on PATH (git-spy.mjs) records every git command the script runs: its arguments, whether the token or
// the header is on its command line, whether the token or the header is in its environment. The address of the server
// goes in through main()'s options, never the environment; the tests' git config sends the real addresses (our Git
// server, GitHub) to a path that does not exist, so no test can reach the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../ci/validate-baseline.mjs';
import { buildJson } from '../ci/write-build-json.mjs';
import { authHeader } from '../ci/pages-git.mjs';
import { REMOTE, BRANCH, WORK_DIR, PUBLISH_EVENTS, main } from '../ci/publish-pages-branch.mjs';
import { PUBLISH_RUNS } from '../ci/publish-guard.mjs';
import { startGitHttp } from './git-http-stub.mjs';
import { gitSpy } from './git-spy.mjs';

/** A stand-in for the job token (40 hex, as Forgejo's), and the header git must send with it. */
const TOKEN = 'cafe'.repeat(10); // a stand-in for the job token: 40 hex, as Forgejo's
const HEADER = authHeader(TOKEN);
const B64 = HEADER.split(' ').at(-1);
/** In every test's git config: the real addresses go to a path that does not exist (no network, ever). */
const NO_NETWORK = '[url "file:///nonexistent/no-network/"]\n\tinsteadOf = git@github.com:\n\tinsteadOf = https://github.com/\n'
  + '\tinsteadOf = https://huawei.tail41aaa6.ts.net/\n';
/** What the runner gives the step: our server, this repo, the token under its two names (and a third, made-up one). */
const JOB = {
  FORGEJO_SERVER_URL: 'https://huawei.tail41aaa6.ts.net', FORGEJO_REPOSITORY: 'azoz778/bona',
  FORGEJO_TOKEN: TOKEN, GITHUB_TOKEN: TOKEN, SOME_STEP_COPY: `token=${TOKEN};`,
};

function git(cwd, args, env) {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A bona checkout with history (c1 -> c2 -> c3 on main, x on a side branch from c1) and an empty "our Git server". */
function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-publish-'));
  const plain = path.join(root, 'gitconfig-plain');
  fs.writeFileSync(plain, NO_NETWORK);
  const env0 = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: plain, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' };
  const src = path.join(root, 'bona');
  git(root, ['init', '-q', '-b', 'main', src], env0);
  const commit = (msg) => {
    fs.writeFileSync(path.join(src, 'README.md'), `${msg}\n`);
    git(src, ['add', 'README.md'], env0);
    git(src, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], env0);
    return git(src, ['rev-parse', 'HEAD'], env0);
  };
  const c1 = commit('one');
  const c2 = commit('two');
  const c3 = commit('three');
  git(src, ['checkout', '-q', '-b', 'side', c1], env0);
  const x = commit('side');
  git(src, ['checkout', '-q', 'main'], env0);
  const server = path.join(root, 'server');
  const bare = path.join(server, 'azoz778', 'bona.git');
  git(root, ['init', '-q', '--bare', '-b', 'main', bare], env0);
  const runner = path.join(root, 'runner-temp');
  fs.mkdirSync(runner);
  const output = path.join(root, 'step-output.txt');
  const env = { ...env0, ...JOB, RUNNER_TEMP: runner, GITHUB_OUTPUT: output };
  return { root, src, server, bare, remote: `file://${bare}`, runner, output, env0, env, c: { c1, c2, c3, x } };
}

/** dist/ in the checkout, as the site job leaves it: the files and build.json of this run. */
function dist(w, sha, runId, files = { 'index.html': `<h1>${sha.slice(0, 7)}</h1>` }) {
  const d = path.join(w.src, 'dist');
  fs.rmSync(d, { recursive: true, force: true });
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
    fs.writeFileSync(path.join(d, rel), content);
  }
  const json = buildJson({ sha, runId: String(runId) });
  fs.writeFileSync(path.join(d, 'build.json'), `${JSON.stringify(json)}\n`);
  return json;
}

/** One run of the script. remote: the server's address (main()'s option); null = no option, the script's own REMOTE. */
function publish(w, { event = 'push', runId, env = w.env, argv, remote = w.remote } = {}) {
  const out = [];
  const err = [];
  const opts = { env, cwd: w.src, out: (s) => out.push(s), err: (s) => err.push(s) };
  if (remote !== null) opts.remote = remote;
  const code = main(argv ?? ['dist', event, String(runId)], opts);
  const text = [...out, ...err].join('\n');
  assert.ok(!text.includes(TOKEN), 'the token is never printed');
  assert.ok(!text.includes(B64), 'the header is never printed');
  assert.ok(!fs.existsSync(path.join(w.runner, WORK_DIR)), 'the work folder (the clone) is gone after every run');
  return { code, out: out.join('\n'), err: err.join('\n') };
}

const gh = (w, args) => git(w.root, ['--git-dir', w.bare, ...args], w.env0);
const ghHead = (w) => {
  const r = spawnSync('git', ['--git-dir', w.bare, 'rev-parse', '--verify', '-q', `refs/heads/${BRANCH}`], { env: w.env0, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
};

/** gh-pages on the server as another writer left it: one commit with these files, pushed without the script. */
function seed(w, files, { name = 't', email = 't@example.com' } = {}) {
  const other = path.join(w.root, `seed-${Math.random().toString(16).slice(2)}`);
  git(w.root, ['init', '-q', '-b', BRANCH, other], w.env0);
  for (const [rel, content] of Object.entries(files)) fs.writeFileSync(path.join(other, rel), content);
  git(other, ['add', '-A'], w.env0);
  git(other, ['-c', `user.name=${name}`, '-c', `user.email=${email}`, 'commit', '-q', '-m', 'by hand'], w.env0);
  git(other, ['push', '-q', `file://${w.bare}`, `HEAD:refs/heads/${BRANCH}`], w.env0);
  return git(other, ['rev-parse', 'HEAD'], w.env0);
}

/** A global git config whose template hook (post-checkout or pre-push) runs in the script's clone. */
function withHook(w, hookName, body, extraConfig = '') {
  const tpl = path.join(w.root, `template-${hookName}`);
  fs.mkdirSync(path.join(tpl, 'hooks'), { recursive: true });
  const hook = path.join(tpl, 'hooks', hookName);
  fs.writeFileSync(hook, `#!/bin/sh\nunset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX\n${body}\n`);
  fs.chmodSync(hook, 0o755);
  const cfg = path.join(w.root, `gitconfig-hook-${hookName}`);
  fs.writeFileSync(cfg, `${NO_NETWORK}[init]\n\ttemplateDir = ${tpl}\n${extraConfig}`);
  return { ...w.env, GIT_CONFIG_GLOBAL: cfg };
}

/** The spy of git-spy.mjs over this world: every git command the script runs, with the token and the header looked for. */
function spy(w, env = w.env) {
  return gitSpy({ dir: w.root, env, token: TOKEN, b64: B64 });
}

/** A global git config: the test's own lines plus the no-network rewrite. */
function config(w, name, body) {
  const cfg = path.join(w.root, name);
  fs.writeFileSync(cfg, `${NO_NETWORK}${body}`);
  return { ...w.env, GIT_CONFIG_GLOBAL: cfg };
}

/** "Our Git server" over http: the world's bare repo behind git-http-stub.mjs, which wants the job token's header. */
async function httpServer(w, expect = HEADER) {
  const stub = await startGitHttp({ root: w.server, expectAuth: expect.replace(/^Authorization: /, ''), log: path.join(w.root, 'http.log') });
  return { ...stub, remote: `${stub.url}/azoz778/bona.git` };
}

test('the constants: gh-pages of azoz778/bona on our Git server over https; the script names no GitHub address and no key', () => {
  assert.equal(REMOTE, 'https://huawei.tail41aaa6.ts.net/azoz778/bona.git');
  assert.equal(BRANCH, 'gh-pages');
  assert.equal(WORK_DIR, 'bona-site-publish');
  const src = fs.readFileSync(path.join(ROOT, 'scripts/ci/publish-pages-branch.mjs'), 'utf8');
  assert.doesNotMatch(src, /github\.com/i, 'no GitHub address: the copy job takes the branch there');
  assert.doesNotMatch(src, /BONA_SITE_DEPLOY_KEY|GIT_SSH|known.hosts|\bssh\b/i, 'no deploy key, no ssh (DESIGN-v5 D5-2)');
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts/ci/github-known-hosts')), false, 'the pinned GitHub host keys are gone');
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts/ci/publish-github.mjs')), false, 'the old script is gone');
});

test('the script never forces: no force flag and no + refspec anywhere in it', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts/ci/publish-pages-branch.mjs'), 'utf8');
  assert.doesNotMatch(src, /--force|force-with-lease|--mirror|--delete/);
  assert.doesNotMatch(src, /['"`]\+[A-Za-z:]/, 'no +refspec');
  assert.match(src, /'push', 'origin', 'HEAD:refs\/heads\/gh-pages'/);
});

test('first run: no gh-pages yet -> one commit with no parent: dist, an empty .nojekyll, the bot as author', () => {
  const w = world();
  try {
    const json = dist(w, w.c.c2, 11, { 'index.html': 'home', '_astro/app.js': 'js', 'CNAME': 'bona-real-estate.com\n' });
    const r = publish(w, { runId: 11 });
    assert.equal(r.code, 0, r.err);
    const head = ghHead(w);
    assert.match(head, /^[0-9a-f]{40}$/);
    assert.deepEqual(gh(w, ['ls-tree', '-r', '--name-only', BRANCH]).split('\n'), ['.nojekyll', 'CNAME', '_astro/app.js', 'build.json', 'index.html']);
    assert.equal(gh(w, ['cat-file', '-s', `${BRANCH}:.nojekyll`]), '0');
    assert.deepEqual(JSON.parse(gh(w, ['show', `${BRANCH}:build.json`])), json);
    assert.equal(gh(w, ['log', '--format=%P', BRANCH]), '', 'an orphan: no parent');
    assert.equal(gh(w, ['log', '-1', '--format=%an <%ae>|%cn <%ce>|%s', BRANCH]),
      `bona-site-bot <noreply@bona-real-estate.com>|bona-site-bot <noreply@bona-real-estate.com>|site from bona ${w.c.c2.slice(0, 7)} (push, run 11)`);
    assert.equal(fs.readFileSync(w.output, 'utf8'), `commit=${head}\n`, 'the pushed commit, for the verify step');
    assert.match(r.out, new RegExp(`pushed ${head}`));
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('next run of a newer commit: one commit on top; files the new build lacks are gone; .nojekyll stays', () => {
  const w = world();
  try {
    dist(w, w.c.c2, 11, { 'index.html': 'old', 'old-page/index.html': 'gone soon', '.nojekyll': 'x' });
    assert.equal(publish(w, { runId: 11 }).code, 0);
    const first = ghHead(w);
    const json = dist(w, w.c.c3, 12, { 'index.html': 'new', 'new-page/index.html': 'new' });
    const r = publish(w, { runId: 12, event: 'schedule' });
    assert.equal(r.code, 0, r.err);
    assert.equal(gh(w, ['log', '-1', '--format=%P', BRANCH]), first, 'a fast-forward on top of the live build');
    assert.deepEqual(gh(w, ['ls-tree', '-r', '--name-only', BRANCH]).split('\n'), ['.nojekyll', 'build.json', 'index.html', 'new-page/index.html']);
    assert.equal(gh(w, ['cat-file', '-s', `${BRANCH}:.nojekyll`]), '0');
    assert.deepEqual(JSON.parse(gh(w, ['show', `${BRANCH}:build.json`])), json);
    assert.equal(gh(w, ['log', '-1', '--format=%s', BRANCH]), `site from bona ${w.c.c3.slice(0, 7)} (schedule, run 12)`);
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('the daily rebuild of the same commit publishes (a new build marker)', () => {
  const w = world();
  try {
    dist(w, w.c.c3, 20);
    assert.equal(publish(w, { runId: 20 }).code, 0);
    const json = dist(w, w.c.c3, 21);
    const r = publish(w, { runId: 21, event: 'schedule' });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(JSON.parse(gh(w, ['show', `${BRANCH}:build.json`])), json);
    assert.equal(gh(w, ['rev-list', '--count', BRANCH]), '2');
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('an older build is refused: gh-pages has c3, this run built c2 -> exit 1, gh-pages unchanged', () => {
  const w = world();
  try {
    dist(w, w.c.c3, 30);
    assert.equal(publish(w, { runId: 30 }).code, 0);
    const live = ghHead(w);
    dist(w, w.c.c2, 31);
    const r = publish(w, { runId: 31 });
    assert.equal(r.code, 1);
    assert.match(r.err, /REFUSED/);
    assert.match(r.err, new RegExp(`${w.c.c3.slice(0, 7)}.*not an ancestor of ${w.c.c2.slice(0, 7)}`));
    assert.equal(ghHead(w), live);
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('a build of a commit beside the live one (neither older nor newer) is refused', () => {
  const w = world();
  try {
    dist(w, w.c.c2, 40);
    assert.equal(publish(w, { runId: 40 }).code, 0);
    const live = ghHead(w);
    dist(w, w.c.x, 41);
    const r = publish(w, { runId: 41, event: 'workflow_dispatch' });
    assert.equal(r.code, 1);
    assert.match(r.err, /REFUSED/);
    assert.equal(ghHead(w), live);
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('a live build.json that cannot be read, or names a commit this checkout does not have, is red', () => {
  for (const [content, why] of [['{ not json', /build\.json/], ['{"sha":"abc","build":"1-00000000"}', /build\.json/], [`{"sha":"${'e'.repeat(40)}","build":"1-00000000"}`, /not an ancestor|unknown/]]) {
    const w = world();
    try {
      const live = seed(w, { 'build.json': content });
      dist(w, w.c.c3, 50);
      const r = publish(w, { runId: 50 });
      assert.equal(r.code, 1, content);
      assert.match(r.err, why, content);
      assert.equal(ghHead(w), live);
    } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
  }
});

test('the placeholder of DESIGN-v5 D5-4 (only README.md, no build.json): the first build goes on top and the README goes', () => {
  const w = world();
  try {
    const placeholder = seed(w, { 'README.md': 'This branch holds the built website of bona-real-estate.com.\n' },
      { name: 'bona-site-bot', email: 'noreply@bona-real-estate.com' });
    dist(w, w.c.c1, 55);
    const r = publish(w, { runId: 55 });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /no build\.json at the head of gh-pages: nothing older to protect/);
    assert.equal(gh(w, ['log', '-1', '--format=%P', BRANCH]), placeholder, 'a fast-forward from the placeholder (the copy job never forces)');
    assert.deepEqual(gh(w, ['ls-tree', '-r', '--name-only', BRANCH]).split('\n'), ['.nojekyll', 'build.json', 'index.html']);
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('nothing of the token on disk: the clone\'s git config holds the plain address, no file of the work folder holds the token or the header; the clone is shallow', () => {
  const w = world();
  try {
    const rec = path.join(w.root, 'record');
    // The patterns stay outside the work folder (the hook itself is copied into the clone).
    fs.writeFileSync(path.join(w.root, 'pattern-token'), `${TOKEN}\n`);
    fs.writeFileSync(path.join(w.root, 'pattern-header'), `${B64}\n`);
    // Right before the push, in both ways the script makes its clone (git init on the first run, a clone on the next).
    const env = withHook(w, 'pre-push', [
      `n=$(cat "${rec}.n" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${rec}.n"`,
      `git config --file .git/config --get remote.origin.url > "${rec}.$n.url"`,
      `grep -rlFf "${w.root}/pattern-token" "$RUNNER_TEMP/bona-site-publish" | wc -l > "${rec}.$n.token"`,
      `grep -rlFf "${w.root}/pattern-header" "$RUNNER_TEMP/bona-site-publish" | wc -l > "${rec}.$n.header"`,
      `git rev-parse --is-shallow-repository > "${rec}.$n.shallow"`,
    ].join('\n'));
    dist(w, w.c.c2, 60);
    assert.equal(publish(w, { runId: 60, env }).code, 0);
    dist(w, w.c.c3, 61);
    assert.equal(publish(w, { runId: 61, env }).code, 0);
    for (const n of [1, 2]) {
      assert.equal(fs.readFileSync(`${rec}.${n}.url`, 'utf8').trim(), w.remote, `run ${n}: the plain address, no user, no token`);
      assert.equal(fs.readFileSync(`${rec}.${n}.token`, 'utf8').trim(), '0', `run ${n}: no file holds the token`);
      assert.equal(fs.readFileSync(`${rec}.${n}.header`, 'utf8').trim(), '0', `run ${n}: no file holds the header`);
    }
    assert.equal(fs.readFileSync(`${rec}.2.shallow`, 'utf8').trim(), 'true', 'the next run clones with --depth 1');
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('a push that is refused (gh-pages moved on while this run worked): exit 1, nothing forced, the other commit stays', () => {
  const w = world();
  try {
    dist(w, w.c.c2, 70);
    assert.equal(publish(w, { runId: 70 }).code, 0);
    // Another writer's commit on top of the live build, pushed by the hook after the script's clone.
    const other = path.join(w.root, 'other');
    git(w.root, ['clone', '-q', '--branch', BRANCH, `file://${w.bare}`, other], w.env0);
    fs.writeFileSync(path.join(other, 'extra.html'), 'x');
    git(other, ['add', '-A'], w.env0);
    git(other, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'meanwhile'], w.env0);
    const meanwhile = git(other, ['rev-parse', 'HEAD'], w.env0);
    const env = withHook(w, 'post-checkout', `git -C "${other}" push -q origin HEAD:refs/heads/${BRANCH}`);
    dist(w, w.c.c3, 71);
    const r = publish(w, { runId: 71, env });
    assert.equal(r.code, 1);
    assert.match(r.err, /push.*refused|rejected/i);
    assert.equal(ghHead(w), meanwhile, 'the newer commit on the server is kept');
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('a git config that rewrites the remote (insteadOf) is red before anything is pushed anywhere', () => {
  const w = world();
  try {
    const elsewhere = path.join(w.root, 'elsewhere.git');
    git(w.root, ['init', '-q', '--bare', '-b', 'main', elsewhere], w.env0);
    const cfg = path.join(w.root, 'gitconfig-rewrite');
    fs.writeFileSync(cfg, `[url "file://${elsewhere}"]\n\tinsteadOf = file://${w.bare}\n`);
    dist(w, w.c.c2, 80);
    const r = publish(w, { runId: 80, env: { ...w.env, GIT_CONFIG_GLOBAL: cfg } });
    assert.equal(r.code, 1);
    assert.match(r.err, /rewrit/);
    assert.equal(ghHead(w), null);
    assert.equal(git(w.root, ['--git-dir', elsewhere, 'for-each-ref'], w.env0), '', 'nothing pushed to the rewritten address');
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('red before any git command or file: a job of another server or repo, no token, no RUNNER_TEMP, NODE_DEBUG naming child_process, bad arguments, a build.json of another run', () => {
  const w = world();
  try {
    const cases = [
      [{ FORGEJO_TOKEN: '' }, /FORGEJO_TOKEN/],
      [{ FORGEJO_TOKEN: undefined, GITHUB_TOKEN: undefined, SOME_STEP_COPY: undefined }, /FORGEJO_TOKEN/],
      [{ FORGEJO_SERVER_URL: '' }, /FORGEJO_SERVER_URL.*https/],
      [{ FORGEJO_SERVER_URL: 'http://huawei.tail41aaa6.ts.net' }, /FORGEJO_SERVER_URL.*https/],
      [{ FORGEJO_SERVER_URL: 'https://huawei.tail41aaa6.ts.net:3000' }, /site branch is https:\/\/huawei/],
      [{ FORGEJO_SERVER_URL: 'https://codeberg.org' }, /site branch is/],
      [{ FORGEJO_SERVER_URL: 'https://HUAWEI.tail41aaa6.ts.net' }, /site branch is/],
      [{ FORGEJO_REPOSITORY: 'azoz778/other' }, /site branch is/],
      [{ FORGEJO_REPOSITORY: 'Azoz778/bona' }, /site branch is/],
      [{ FORGEJO_REPOSITORY: '' }, /site branch is/],
      [{ RUNNER_TEMP: '' }, /RUNNER_TEMP/],
      [{ RUNNER_TEMP: 'relative/dir' }, /RUNNER_TEMP/],
      [{ NODE_DEBUG: 'child_process' }, /NODE_DEBUG/],
      [{ NODE_DEBUG: 'net,CHILD_*' }, /NODE_DEBUG/],
    ];
    dist(w, w.c.c2, 90);
    for (const [change, why] of cases) {
      const env = { ...w.env };
      for (const [k, v] of Object.entries(change)) { if (v === undefined) delete env[k]; else env[k] = v; }
      const sp = spy(w, env);
      const before = sp.calls().length;
      const r = publish(w, { runId: 90, env: sp.env });
      assert.equal(r.code, 1, String(why));
      assert.match(r.err, why);
      assert.deepEqual(sp.calls().slice(before), [], `${JSON.stringify(change)}: no git command ran`);
    }
    const trailing = publish(w, { runId: 90, env: { ...w.env, FORGEJO_SERVER_URL: 'https://huawei.tail41aaa6.ts.net/' } });
    assert.equal(trailing.code, 0, `the server URL with its trailing slash (Forgejo's ROOT_URL has one): ${trailing.err}`);
    const pushed = ghHead(w);
    for (const [opts, why] of [
      [{ argv: ['dist', 'push', '999'] }, /build\.json.*run 999/],
      [{ argv: ['dist', 'push'] }, /usage/],
      [{ argv: ['dist', 'push; rm', '90'] }, /event/],
      [{ argv: ['dist', 'push', '9x'] }, /run id/],
    ]) {
      const r = publish(w, { runId: 90, ...opts });
      assert.notEqual(r.code, 0, String(why));
      assert.match(r.err, why);
    }
    fs.rmSync(path.join(w.src, 'dist', 'build.json'));
    assert.match(publish(w, { runId: 90 }).err, /build\.json/);
    dist(w, 'f'.repeat(40), 91);
    assert.match(publish(w, { runId: 91 }).err, /not in this checkout/);
    assert.equal(ghHead(w), pushed, 'nothing more was pushed');
    assert.deepEqual(fs.readdirSync(w.runner), [], 'no work folder was left');
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('only push, workflow_dispatch and schedule publish (the events of publish-guard.mjs); a pull_request or pull_request_target event, or any other, is red before any git command or file', () => {
  const w = world();
  try {
    assert.deepEqual(PUBLISH_EVENTS, ['push', 'workflow_dispatch', 'schedule']);
    assert.deepEqual(PUBLISH_EVENTS, [...new Set(PUBLISH_RUNS.map(([e]) => e))], 'the same events as the guard');
    dist(w, w.c.c2, 70);
    for (const event of ['pull_request', 'pull_request_target', 'issue_comment', 'release', 'create', 'workflow_run', 'push_', 'schedules']) {
      const sp = spy(w);
      const before = sp.calls().length;
      const r = publish(w, { runId: 70, event, env: sp.env });
      assert.equal(r.code, 1, event);
      assert.match(r.err, new RegExp(`RED: the event ${event} does not publish .*only push, workflow_dispatch, schedule`), event);
      assert.deepEqual(sp.calls().slice(before), [], `${event}: no git command ran`);
      assert.deepEqual(fs.readdirSync(w.runner), [], `${event}: no work folder`);
    }
    assert.equal(ghHead(w), null, 'nothing was pushed');
    for (const [event, runId] of [['push', 71], ['workflow_dispatch', 72], ['schedule', 73]]) {
      dist(w, w.c.c2, runId);
      const r = publish(w, { runId, event });
      assert.equal(r.code, 0, `${event}: ${r.err}`);
      assert.match(r.out, new RegExp(`\\(${event}, run ${runId}\\)`));
    }
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('the token: never on a git command line; in the environment of exactly the 3 commands that talk to the server, only as the header; no git command sees the token variables', () => {
  const w = world();
  try {
    const sp = spy(w);
    const ran = (calls, c) => calls.some((l) => l.includes(` ${c} `) || l.endsWith(` ${c}`));
    const NET = /^(ls-remote (?!--get-url)|clone |push )/;
    dist(w, w.c.c2, 100);
    assert.equal(publish(w, { runId: 100, env: sp.env }).code, 0);
    const first = sp.calls();
    for (const c of ['cat-file', 'ls-remote', 'init', 'remote add', 'remote get-url', 'add', 'commit', 'push']) {
      assert.ok(ran(first, c), `first publish: git ${c} ran: ${first.join(' | ')}`);
    }
    dist(w, w.c.c3, 101);
    const r = publish(w, { runId: 101, env: sp.env });
    assert.equal(r.code, 0, r.err);
    const next = sp.calls().slice(first.length);
    for (const c of ['cat-file', 'ls-remote', 'clone', 'remote get-url', 'merge-base', 'add', 'commit', 'push']) {
      assert.ok(ran(next, c), `next publish: git ${c} ran: ${next.join(' | ')}`);
    }
    for (const line of sp.calls()) {
      const [argv, env, header, ...args] = line.split(' ');
      const cmd = args.join(' ');
      assert.equal(argv, '-', `the token or the header on the command line: git ${cmd}`);
      assert.equal(env, '-', `the token itself in the environment: git ${cmd}`);
      assert.equal(header, NET.test(cmd) ? 'AUTH' : '-', `the header in the environment of git ${cmd}`);
    }
    assert.equal(sp.calls().filter((l) => l.split(' ')[2] === 'AUTH').length, 5, 'ls-remote and push, then ls-remote, clone and push');
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('over http, as on our Git server: the first and the next publish send the job token\'s header, exactly one, on every request', async () => {
  const w = world();
  const srv = await httpServer(w);
  try {
    dist(w, w.c.c2, 102);
    const r1 = publish(w, { runId: 102, remote: srv.remote });
    assert.equal(r1.code, 0, r1.err);
    dist(w, w.c.c3, 103);
    const r2 = publish(w, { runId: 103, remote: srv.remote });
    assert.equal(r2.code, 0, r2.err);
    assert.equal(gh(w, ['rev-list', '--count', BRANCH]), '2');
    assert.equal(gh(w, ['log', '-1', '--format=%s', BRANCH]), `site from bona ${w.c.c3.slice(0, 7)} (push, run 103)`);
    const reqs = srv.requests();
    assert.ok(reqs.filter((q) => q.path.endsWith('/git-receive-pack')).length === 2, `two pushes: ${JSON.stringify(reqs)}`);
    assert.ok(reqs.some((q) => q.path.endsWith('/git-upload-pack')), 'the next run cloned over http');
    assert.deepEqual([...new Set(reqs.map((q) => q.auth))], ['ok'], 'every request: one Authorization header, the right one');
  } finally {
    await srv.stop();
    fs.rmSync(w.root, { recursive: true, force: true });
  }
});

test('over http: an extra header from a config file is dropped (still exactly one Authorization header, ours)', async () => {
  const w = world();
  const srv = await httpServer(w);
  try {
    const other = `Authorization: Basic ${Buffer.from('someone:else').toString('base64')}`;
    const env = config(w, 'gitconfig-extraheader', `[http]\n\textraHeader = ${other}\n[http "${srv.url}/"]\n\textraHeader = X-Other: 1\n`);
    dist(w, w.c.c2, 104);
    const r = publish(w, { runId: 104, remote: srv.remote, env });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual([...new Set(srv.requests().map((q) => q.auth))], ['ok']);
  } finally {
    await srv.stop();
    fs.rmSync(w.root, { recursive: true, force: true });
  }
});

test('over http: a token the server does not take is red at the first read, nothing is pushed, nothing is printed', async () => {
  const w = world();
  const srv = await httpServer(w, authHeader('0'.repeat(40)));
  try {
    dist(w, w.c.c2, 105);
    const r = publish(w, { runId: 105, remote: srv.remote });
    assert.equal(r.code, 1);
    assert.match(r.err, /reading gh-pages on .*: git ls-remote failed/);
    assert.equal(ghHead(w), null);
    assert.deepEqual([...new Set(srv.requests().map((q) => q.auth))], ['bad'], 'one try, no other credential asked for');
  } finally {
    await srv.stop();
    fs.rmSync(w.root, { recursive: true, force: true });
  }
});

test('a second push address in the runner\'s git config (remote.origin.pushurl after ours) is red; nothing is pushed anywhere', () => {
  const w = world();
  try {
    dist(w, w.c.c2, 110);
    assert.equal(publish(w, { runId: 110 }).code, 0);
    const live = ghHead(w);
    const elsewhere = path.join(w.root, 'elsewhere.git');
    git(w.root, ['init', '-q', '--bare', '-b', 'main', elsewhere], w.env0);
    const env = config(w, 'gitconfig-pushurl', `[remote "origin"]\n\tpushurl = ${w.remote}\n\tpushurl = file://${elsewhere}\n`);
    dist(w, w.c.c3, 111);
    const r = publish(w, { runId: 111, env });
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, /push address|rewrit/);
    assert.equal(ghHead(w), live, 'gh-pages unchanged');
    assert.equal(git(w.root, ['--git-dir', elsewhere, 'for-each-ref'], w.env0), '', 'nothing pushed to the second address');
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('a second fetch address in the runner\'s git config (remote.origin.url after ours) with one pinned push address is red; nothing is pushed', () => {
  const w = world();
  try {
    dist(w, w.c.c2, 115);
    assert.equal(publish(w, { runId: 115 }).code, 0);
    const live = ghHead(w);
    const elsewhere = path.join(w.root, 'elsewhere.git');
    git(w.root, ['init', '-q', '--bare', '-b', 'main', elsewhere], w.env0);
    // Ours first, so the first fetch address is right; one push address, ours. Only --all sees the second one.
    const env = config(w, 'gitconfig-two-urls', `[remote "origin"]\n\turl = ${w.remote}\n\turl = file://${elsewhere}\n\tpushurl = ${w.remote}\n`);
    dist(w, w.c.c3, 116);
    const r = publish(w, { runId: 116, env });
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, /fetch address/);
    assert.equal(ghHead(w), live, 'gh-pages unchanged');
    assert.equal(git(w.root, ['--git-dir', elsewhere, 'for-each-ref'], w.env0), '', 'nothing pushed to the second address');
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('a git config that rewrites only the push address (url.X.pushInsteadOf) is red; nothing is pushed anywhere', () => {
  const w = world();
  try {
    dist(w, w.c.c2, 120);
    assert.equal(publish(w, { runId: 120 }).code, 0);
    const live = ghHead(w);
    const elsewhere = path.join(w.root, 'elsewhere.git');
    git(w.root, ['init', '-q', '--bare', '-b', 'main', elsewhere], w.env0);
    const env = config(w, 'gitconfig-pushinsteadof', `[url "file://${elsewhere}"]\n\tpushInsteadOf = ${w.remote}\n`);
    dist(w, w.c.c3, 121);
    const r = publish(w, { runId: 121, env });
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, /rewrit/);
    assert.equal(ghHead(w), live, 'gh-pages unchanged');
    assert.equal(git(w.root, ['--git-dir', elsewhere, 'for-each-ref'], w.env0), '', 'nothing pushed to the rewritten address');
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('dist that is a symlink (to a folder with a good build.json) is red before anything is written', () => {
  const w = world();
  try {
    dist(w, w.c.c2, 130);
    const real = path.join(w.src, 'dist-real');
    fs.renameSync(path.join(w.src, 'dist'), real);
    fs.symlinkSync(real, path.join(w.src, 'dist'));
    const sp = spy(w);
    const r = publish(w, { runId: 130, env: sp.env });
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, /dist is a symlink, not a folder/);
    assert.equal(ghHead(w), null, 'nothing was pushed');
    assert.deepEqual(sp.calls(), [], 'no git command ran (no clone)');
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('dist that holds a .git entry (a folder, a file, a dangling symlink) is red before anything is written', () => {
  for (const kind of ['folder', 'file', 'symlink']) {
    const w = world();
    try {
      dist(w, w.c.c2, 140);
      const dotgit = path.join(w.src, 'dist', '.git');
      if (kind === 'folder') {
        fs.mkdirSync(dotgit);
        fs.writeFileSync(path.join(dotgit, 'config'), `[remote "origin"]\n\turl = file://${w.root}/elsewhere.git\n`);
      } else if (kind === 'file') fs.writeFileSync(dotgit, `gitdir: ${w.root}/elsewhere.git\n`);
      else fs.symlinkSync(path.join(w.root, 'nothing-here'), dotgit);
      const sp = spy(w);
      const r = publish(w, { runId: 140, env: sp.env });
      assert.equal(r.code, 1, `${kind}: ${r.out}`);
      assert.match(r.err, /dist holds a \.git entry/, kind);
      assert.equal(ghHead(w), null, `${kind}: nothing was pushed`);
      assert.deepEqual(sp.calls(), [], `${kind}: no git command ran (no clone)`);
    } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
  }
});

test('the old test-only variable BONA_SITE_TEST_REMOTE in the environment is ignored: the script uses its own address', () => {
  const w = world();
  try {
    dist(w, w.c.c2, 150);
    // No remote option: the script takes REMOTE, which the tests' git config sends to a path that does not exist.
    const r = publish(w, { runId: 150, remote: null, env: { ...w.env, BONA_SITE_TEST_REMOTE: w.remote } });
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, new RegExp(`rewrites ${REMOTE.replace(/[.]/g, '\\.')}`));
    assert.equal(ghHead(w), null, 'nothing was pushed to the address in the environment');
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});
