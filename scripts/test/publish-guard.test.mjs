// scripts/ci/publish-guard.mjs: a run publishes only the commit that is the head of main on our Git server now, or
// (22 Dec 2026, with site.yml's paths filter) an ancestor of it whose later commits change no file of the site, so an
// older run that waited in the queue cannot put an older site over a newer one, and a merge of API code no longer
// stops the site. The new path fails closed: main that cannot be fetched, a commit that is not an ancestor, a list that
// cannot be read whole, a site file or an unknown path since: nothing is published. Before it asks the server, it checks
// the run's event and ref, case-sensitively: a push or a run by hand on refs/heads/main, or the schedule on main
// (Forgejo 15) or refs/heads/main (Forgejo 16 and later); site.yml's if compares without regard to case.
//
// The head of main comes from a fake fetch, which answers 404 to every other address, compare/A...B among them: that is
// what Forgejo 15 answers a job token on a private repo (24 Dec 2026, site run 318: red, nothing published, although the
// commit since was tests only). The commits since come from git: a real checkout, and "our Git server" as a local bare
// repo that moves on after the checkout (file://, or behind git-http-stub.mjs where the token matters). No network: the
// tests' git config sends the real addresses to a path that does not exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { authHeader } from '../ci/pages-git.mjs';
import { main, MAX_COMMITS } from '../ci/publish-guard.mjs';
import { startGitHttp } from './git-http-stub.mjs';
import { gitSpy } from './git-spy.mjs';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const TOKEN = 'job-token-1234567890';
const ENV = {
  FORGEJO_SERVER_URL: 'https://forgejo.test', FORGEJO_REPOSITORY: 'azoz778/bona', FORGEJO_TOKEN: TOKEN,
  FORGEJO_EVENT_NAME: 'push', FORGEJO_REF: 'refs/heads/main',
};

function fakeFetch(answers) {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), headers: Object.fromEntries(new Headers(opts.headers ?? {})) , method: opts.method ?? 'GET' });
    const a = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (a instanceof Error) throw a;
    return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body), { status: a.status ?? 200, headers: { 'content-type': 'application/json', ...(a.headers ?? {}) } });
  };
  return { fetch, calls };
}
const branch = (id) => ({ body: { name: 'main', commit: { id, message: 'x' } } });
async function run(argv, { env = ENV, answers = [branch(SHA)] } = {}) {
  const { fetch, calls } = fakeFetch(answers);
  const out = [];
  const err = [];
  const sleeps = [];
  const code = await main(argv, { env, fetch, sleep: async (ms) => { sleeps.push(ms); }, out: (s) => out.push(s), err: (s) => err.push(s) });
  const text = [...out, ...err].join('\n');
  assert.ok(!text.includes(TOKEN), 'the token is never printed');
  return { code, calls, out: out.join('\n'), err: err.join('\n'), sleeps };
}

/** What the runner gives the step on our Git server: a stand-in token (40 hex, as Forgejo's) under its two names. */
const JOB_TOKEN = 'cafe'.repeat(10);
const HEADER = authHeader(JOB_TOKEN);
const B64 = HEADER.split(' ').at(-1);
const JOB = {
  FORGEJO_SERVER_URL: 'https://huawei.tail41aaa6.ts.net', FORGEJO_REPOSITORY: 'azoz778/bona', FORGEJO_TOKEN: JOB_TOKEN, GITHUB_TOKEN: JOB_TOKEN,
  FORGEJO_EVENT_NAME: 'push', FORGEJO_REF: 'refs/heads/main',
};
const API = 'https://huawei.tail41aaa6.ts.net/api/v1/repos/azoz778/bona';
/** In every test's git config: the real addresses go to a path that does not exist (no network, ever). */
const NO_NETWORK = '[url "file:///nonexistent/no-network/"]\n\tinsteadOf = https://github.com/\n\tinsteadOf = https://huawei.tail41aaa6.ts.net/\n';

function git(cwd, args, env, input) {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8', input });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * "Our Git server" with main at `sha`, and the job's checkout of it (built = sha). w.commit(change) is a merge on main
 * after the checkout: change = { file: text, or null to delete it }; w.head() is main on the server now.
 */
function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-guard-'));
  const cfg = path.join(root, 'gitconfig');
  fs.writeFileSync(cfg, `${NO_NETWORK}[user]\n\tname = t\n\temail = t@example.com\n`);
  const env0 = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' };
  const server = path.join(root, 'server');
  const bare = path.join(server, 'azoz778', 'bona.git');
  const writer = path.join(root, 'writer');
  const checkout = path.join(root, 'checkout');
  git(root, ['init', '-q', '--bare', '-b', 'main', bare], env0);
  git(root, ['init', '-q', '-b', 'main', writer], env0);
  const commit = (change, { push = true } = {}) => {
    for (const [file, text] of Object.entries(change)) {
      const f = path.join(writer, file);
      if (text === null) { fs.rmSync(f); continue; }
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, text);
    }
    git(writer, ['add', '-A'], env0);
    git(writer, ['commit', '-q', '-m', `change ${Object.keys(change).join(' ')}`], env0);
    if (push) git(writer, ['push', '-q', '--force', `file://${bare}`, 'HEAD:refs/heads/main'], env0);
    return git(writer, ['rev-parse', 'HEAD'], env0);
  };
  commit({ 'src/pages/index.astro': 'one\n', 'README.md': 'x\n' }, { push: false });
  const sha = commit({ 'src/pages/index.astro': 'two\n', 'services/api/index.mjs': 'a\n' });
  git(root, ['clone', '-q', `file://${bare}`, checkout], env0);
  return {
    root, env0, server, bare, writer, checkout, sha, commit,
    env: { ...env0, ...JOB },
    remote: `file://${bare}`,
    head: () => git(root, ['--git-dir', bare, 'rev-parse', 'refs/heads/main'], env0),
    /** The server and the writer back at the commit the run built. */
    reset: () => { git(writer, ['checkout', '-q', '-f', '-B', 'main', sha], env0); git(writer, ['push', '-q', '--force', `file://${bare}`, 'HEAD:refs/heads/main'], env0); },
  };
}

/**
 * The guard after the build, in the job's checkout. The API answers branches/main with the server's head (or `head`), and
 * 404 to anything else. remote: main()'s option; null = no option, the script's own address.
 */
async function guard(w, { env = w.env, sha = w.sha, head = w.head(), remote = w.remote, git: gitOption, onSleep = () => {} } = {}) {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), authorization: new Headers(opts.headers ?? {}).get('authorization') });
    if (String(url) === `${API}/branches/main`) return new Response(JSON.stringify({ name: 'main', commit: { id: head } }), { status: 200 });
    return new Response(JSON.stringify({ message: 'The target couldn\'t be found.' }), { status: 404 });
  };
  const out = [];
  const err = [];
  const sleeps = [];
  const opts = { env, cwd: w.checkout, fetch, sleep: async (ms) => { sleeps.push(ms); onSleep(sleeps.length); }, out: (s) => out.push(s), err: (s) => err.push(s) };
  if (remote !== null) opts.remote = remote;
  if (gitOption) opts.git = gitOption;
  const code = await main([sha], opts);
  const text = [...out, ...err].join('\n');
  assert.ok(!text.includes(JOB_TOKEN), 'the token is never printed');
  assert.ok(!text.includes(B64), 'the header is never printed');
  if (code !== 0) assert.equal(out.join('\n'), '', 'no go line on a run that does not publish');
  return { code, calls, out: out.join('\n'), err: err.join('\n'), sleeps };
}
/** One world per test, removed at its end. */
async function inWorld(fn) {
  const w = world();
  try { await fn(w); } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
}

test('site run 318 (24 Dec 2026): main moved by a commit of tests only while the run built, and compare answers 404 to the job token: go', () => inWorld(async (w) => {
  const now = w.commit({ 'services/api/test/x.test.mjs': 't\n' });
  const r = await guard(w);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`${w.sha.slice(0, 7)} is an ancestor of the head of main.*${now.slice(0, 7)}.*1 commit\\(s\\) since change no file of the site.*go`));
  assert.deepEqual(r.calls, [{ url: `${API}/branches/main`, authorization: `token ${JOB_TOKEN}` }], 'the API is asked for the head only');
}));

test('the run\'s sha is the head of main: exit 0, one GET of the branch with the job token', async () => {
  const r = await run([SHA]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].url, 'https://forgejo.test/api/v1/repos/azoz778/bona/branches/main');
  assert.equal(r.calls[0].method, 'GET');
  assert.equal(r.calls[0].headers.authorization, `token ${TOKEN}`);
  assert.match(r.out, /publish-guard: aaaaaaa is the head of main.*go/);
});

test('main has moved on with a change of the site: exit 1, REFUSED, both commits and the file named', () => inWorld(async (w) => {
  for (const file of ['src/components/EnquiryForm.astro', 'public/robots.txt', 'scripts/test/x.test.mjs', 'package.json',
    '.forgejo/workflows/site.yml', 'services/api/lib/tools.mjs', 'marketing/daily/property-reviews.json', 'marketing/page-meta.json',
    'services/intake/assets/fonts/a.ttf', 'src/pages/عقار "1".astro']) {
    w.reset();
    w.commit({ 'services/api/index.mjs': 'b\n' });
    const now = w.commit({ [file]: 'x\n', 'docs/x.md': 'x\n' });
    const r = await guard(w);
    assert.equal(r.code, 1, file);
    assert.match(r.err, /REFUSED.*a commit since changed .*a file of the site/, file);
    assert.ok(r.err.includes(w.sha.slice(0, 7)) && r.err.includes(now.slice(0, 7)), r.err);
    assert.ok(r.err.includes(file), file);
  }
}));

test('main has moved on by several commits, none of them of the site (an Arabic file name among them): go, commits and files counted', () => inWorld(async (w) => {
  w.commit({ 'services/api/index.mjs': 'b\n', 'services/README.md': 'x\n' });
  w.commit({ 'services/api/index.mjs': 'c\n', 'docs/عقار "1".md': 'x\n', 'test/x.test.mjs': 't\n' });
  const r = await guard(w);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /2 commit\(s\) since change no file of the site \(4 files, each in NON_SITE_PATHS\): go/);
}));

test('fail closed: every commit since counts, not the difference of the two ends: a site file added, changed or removed and put back later is REFUSED', () => inWorld(async (w) => {
  w.commit({ 'src/pages/new.astro': 'x\n' });
  w.commit({ 'src/pages/new.astro': null, 'docs/x.md': 'x\n' });
  let r = await guard(w);
  assert.equal(r.code, 1, 'added, then removed');
  assert.match(r.err, /REFUSED.*src\/pages\/new\.astro/);
  w.reset();
  w.commit({ 'src/pages/index.astro': 'three\n' });
  w.commit({ 'src/pages/index.astro': 'two\n' });
  r = await guard(w);
  assert.equal(r.code, 1, 'changed, then put back');
  assert.match(r.err, /REFUSED.*src\/pages\/index\.astro/);
}));

test('fail closed: a site file that moves out of the site is a change of the site (both names of a rename count)', () => inWorld(async (w) => {
  const text = 'the same text, long enough for git to call it a rename\n'.repeat(20);
  w.commit({ 'src/data/note.md': text });
  const built = w.head();
  w.commit({ 'src/data/note.md': null, 'docs/note.md': text });
  git(w.checkout, ['pull', '-q', `file://${w.bare}`, built], w.env0);
  const r = await guard(w, { sha: built });
  assert.equal(r.code, 1);
  assert.match(r.err, /REFUSED.*src\/data\/note\.md/);
}));

test('a merge commit since: its branch\'s commits and what the merge itself changed on main count', () => inWorld(async (w) => {
  const merge = (branchFile, inMerge = {}) => {
    w.reset();
    git(w.writer, ['checkout', '-q', '-B', 'side'], w.env0);
    w.commit({ [branchFile]: 'x\n' }, { push: false });
    git(w.writer, ['checkout', '-q', 'main'], w.env0);
    w.commit({ 'docs/main.md': 'x\n' }, { push: false });
    git(w.writer, ['merge', '-q', '--no-ff', '--no-commit', 'side'], w.env0);
    return w.commit({ 'docs/merge.md': 'x\n', ...inMerge });
  };
  const top = merge('services/api/side.mjs');
  assert.equal(git(w.writer, ['rev-list', '--parents', '-1', top], w.env0).split(' ').length, 3, 'a real merge commit');
  const ok = await guard(w);
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /3 commit\(s\) since/);
  merge('src/side.astro');
  const side = await guard(w);
  assert.equal(side.code, 1);
  assert.match(side.err, /REFUSED.*src\/side\.astro/);
  merge('services/api/side.mjs', { 'src/only-in-the-merge.astro': 'x\n' });
  const evil = await guard(w);
  assert.equal(evil.code, 1);
  assert.match(evil.err, /REFUSED.*src\/only-in-the-merge\.astro/);
}));

test('fail closed: a merge since that drops a site change of the commit built (merge -s ours on a side branch, main moved to it) is REFUSED', () => inWorld(async (w) => {
  git(w.writer, ['checkout', '-q', '-B', 'side', `${w.sha}^`], w.env0);
  w.commit({ 'docs/side.md': 'x\n' }, { push: false });
  git(w.writer, ['merge', '-q', '-s', 'ours', '-m', 'ours', 'main'], w.env0);
  git(w.writer, ['push', '-q', `file://${w.bare}`, 'HEAD:refs/heads/main'], w.env0);
  const r = await guard(w);
  assert.equal(r.code, 1);
  assert.match(r.err, /REFUSED.*src\/pages\/index\.astro/);
}));

test('fail closed: the sha is not an ancestor of the head (a rewritten main, main set back): REFUSED', () => inWorld(async (w) => {
  git(w.writer, ['checkout', '-q', '-B', 'main', `${w.sha}^`], w.env0);
  w.commit({ 'docs/x.md': 'x\n' });
  const rewritten = await guard(w);
  assert.equal(rewritten.code, 1);
  assert.match(rewritten.err, /REFUSED.*not an ancestor/);
  git(w.writer, ['push', '-q', '--force', `file://${w.bare}`, `${w.sha}^:refs/heads/main`], w.env0);
  const back = await guard(w);
  assert.equal(back.code, 1);
  assert.match(back.err, /REFUSED.*not an ancestor/);
}));

test('fail closed: a commit this checkout does not know (the one built, or the head the API named) is red', () => inWorld(async (w) => {
  w.commit({ 'docs/x.md': 'x\n' });
  for (const opts of [{ sha: SHA }, { head: OTHER }]) {
    const r = await guard(w, opts);
    assert.equal(r.code, 1, JSON.stringify(opts));
    assert.match(r.err, /RED.*cannot be read/, JSON.stringify(opts));
  }
}));

test('fail closed: a path neither list knows (a new top-level folder) is REFUSED', () => inWorld(async (w) => {
  for (const file of ['infra/x.sh', 'servicesx/a.mjs', 'srcx/y', '.gitea/workflows/z.yml']) {
    w.reset();
    w.commit({ 'services/api/index.mjs': 'b\n' });
    w.commit({ [file]: 'x\n' });
    const r = await guard(w);
    assert.equal(r.code, 1, file);
    assert.match(r.err, /REFUSED.*neither SITE_PATHS nor NON_SITE_PATHS/, file);
    assert.ok(r.err.includes(file), file);
  }
}));

test('main that cannot be fetched is tried 3 times in all, 5 s apart, then red; a fetch that works on the way is used', () => inWorld(async (w) => {
  w.commit({ 'docs/x.md': 'x\n' });
  const head = w.head();
  const away = `${w.bare}.away`;
  fs.renameSync(w.bare, away);
  const down = await guard(w, { head });
  assert.equal(down.code, 1);
  assert.match(down.err, /RED.*git fetch.*3 tries/);
  assert.deepEqual(down.sleeps, [5000, 5000]);
  const back = await guard(w, { head, onSleep: () => fs.renameSync(away, w.bare) });
  assert.equal(back.code, 0, back.err);
  assert.deepEqual(back.sleeps, [5000]);
}));

test(`fail closed: more than ${MAX_COMMITS} commits since is red; ${MAX_COMMITS} are read`, () => inWorld(async (w) => {
  const stream = (n) => `reset refs/heads/main\nfrom ${w.sha}\n\n${Array.from({ length: n }, (_, i) => `commit refs/heads/main\ncommitter t <t@example.com> ${1766500000 + i} +0000\ndata 1\nx\nM 100644 inline docs/n.md\ndata <<E\n${i}\nE\n`).join('\n')}`;
  const move = (n) => git(w.root, ['--git-dir', w.bare, 'fast-import', '--quiet', '--force'], w.env0, stream(n));
  move(MAX_COMMITS + 1);
  const over = await guard(w);
  assert.equal(over.code, 1);
  assert.match(over.err, new RegExp(`RED.*${MAX_COMMITS + 1} commits`));
  move(MAX_COMMITS);
  const at = await guard(w);
  assert.equal(at.code, 0, at.err);
  assert.match(at.out, new RegExp(`${MAX_COMMITS} commit\\(s\\) since`));
}));

test('fail closed: a git command that fails, or answers no commit or no commit id, is red', () => inWorld(async (w) => {
  w.commit({ 'docs/x.md': 'x\n' });
  const real = (args, { cwd, env }) => { const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' }); return { status: r.status, stdout: r.stdout, stderr: r.stderr }; };
  const good = await guard(w, { git: real });
  assert.equal(good.code, 0, good.err);
  for (const [command, answer, why] of [
    ['merge-base', { status: 128, stdout: '', stderr: 'fatal: x' }, /RED.*fatal: x/],
    ['merge-base', { status: -1, stdout: '', stderr: 'spawnSync git ETIMEDOUT' }, /RED.*ETIMEDOUT/],
    ['rev-list', { status: 128, stdout: '', stderr: 'fatal: y' }, /RED.*fatal: y/],
    ['rev-list', { status: 0, stdout: '', stderr: '' }, /RED.*0 commits/],
    ['rev-list', { status: 0, stdout: 'not a commit id\n', stderr: '' }, /RED.*rev-list answered something else than commit ids/],
    ['diff-tree', { status: 128, stdout: '', stderr: 'fatal: z' }, /RED.*fatal: z/],
    ['diff-tree', { status: null, stdout: 'docs/x.md\0', stderr: '' }, /RED/],
  ]) {
    let asked = 0;
    const r = await guard(w, { git: (args, o) => { if (args[0] !== command) return real(args, o); asked += 1; return answer; } });
    assert.equal(asked, 1, `${command} is asked once`);
    assert.equal(r.code, 1, `${command} ${JSON.stringify(answer)}`);
    assert.match(r.err, why, command);
  }
  const noGit = await guard(w, { env: { ...w.env, PATH: path.join(w.root, 'nothing-here') } });
  assert.equal(noGit.code, 1);
  assert.match(noGit.err, /RED.*ENOENT/);
}));

test('over http: only the fetch gets the job token, as a header from the environment, never on a command line; without the right one: red', () => inWorld(async (w) => {
  w.commit({ 'docs/x.md': 'x\n' });
  const stub = await startGitHttp({ root: w.server, expectAuth: HEADER.replace(/^Authorization: /, ''), log: path.join(w.root, 'http.log') });
  try {
    const remote = `${stub.url}/azoz778/bona.git`;
    const spy = gitSpy({ dir: w.root, env: w.env, token: JOB_TOKEN, b64: B64 });
    const r = await guard(w, { env: spy.env, remote });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual([...new Set(stub.requests().map((q) => q.auth))], ['ok']);
    const calls = spy.calls();
    assert.deepEqual(calls.filter((l) => l.split(' ')[2] === 'AUTH').map((l) => l.split(' ')[3]), ['fetch'], calls.join('\n'));
    assert.ok(calls.length >= 4 && calls.every((l) => l.startsWith('- - ')), `no token on a command line or in an environment:\n${calls.join('\n')}`);
    const bad = await guard(w, { env: { ...w.env, FORGEJO_TOKEN: 'beef'.repeat(10) }, remote });
    assert.equal(bad.code, 1);
    assert.match(bad.err, /RED.*git fetch/);
  } finally { await stub.stop(); }
}));

test('main has moved on, and the job is not for azoz778/bona on our Git server, or git would go elsewhere: red, nothing fetched', () => inWorld(async (w) => {
  w.commit({ 'docs/x.md': 'x\n' });
  const head = w.head();
  const none = () => { throw new Error('no git command'); };
  const debug = await guard(w, { env: { ...w.env, NODE_DEBUG: 'child_process' }, git: none });
  assert.equal(debug.code, 1);
  assert.match(debug.err, /RED.*NODE_DEBUG/);
  const { fetch } = fakeFetch([branch(head)]);
  for (const change of [{ FORGEJO_SERVER_URL: 'https://forgejo.test' }, { FORGEJO_REPOSITORY: 'azoz778/other' }]) {
    const err = [];
    const code = await main([w.sha], { env: { ...w.env, ...change }, cwd: w.checkout, fetch, sleep: async () => {}, out: assert.fail, err: (s) => err.push(s), git: none });
    assert.equal(code, 1, JSON.stringify(change));
    assert.match(err.join('\n'), /RED.*this job runs for/);
  }
  // No remote option: the script's own address, which the tests' git config rewrites (insteadOf).
  const spy = gitSpy({ dir: w.root, env: w.env, token: JOB_TOKEN, b64: B64 });
  const own = await guard(w, { env: spy.env, remote: null });
  assert.equal(own.code, 1);
  assert.match(own.err, /RED.*rewrites https:\/\/huawei\.tail41aaa6\.ts\.net\/azoz778\/bona\.git to file:/);
  assert.equal(spy.calls().filter((l) => l.split(' ')[3] === 'fetch').length, 0);
}));

test('a fetch error that repeats the token or the header is printed without them', () => inWorld(async (w) => {
  w.commit({ 'docs/x.md': 'x\n' });
  const git3 = (args) => (args[0] === 'ls-remote' ? { status: 0, stdout: `${args[2]}\n`, stderr: '' } : { status: 128, stdout: '', stderr: `remote: bad ${HEADER} for ${JOB_TOKEN}\nfatal: no` });
  const r = await guard(w, { git: git3 }); // guard() fails the test when the token or the header is printed
  assert.equal(r.code, 1);
  assert.match(r.err, /try 1 of 3.*remote: bad Authorization: Basic \*\*\* for \*\*\* fatal: no/);
  assert.match(r.err, /RED.*last: remote: bad Authorization: Basic \*\*\* for \*\*\* fatal: no/);
}));

test('the fetch starts no clean-up of git (it would get the header in its environment) and moves no tag, also with fetch.prune and fetch.pruneTags set', () => inWorld(async (w) => {
  const ran = path.join(w.root, 'auto-gc-ran');
  const hook = path.join(w.checkout, '.git', 'hooks', 'pre-auto-gc');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, `#!/bin/sh\ntouch '${ran}'\nexit 1\n`, { mode: 0o755 });
  fs.appendFileSync(w.env0.GIT_CONFIG_GLOBAL, '[gc]\n\tautoPackLimit = 1\n\tautoDetach = false\n[maintenance]\n\tautoDetach = false\n[fetch]\n\tunpackLimit = 1\n\tprune = true\n\tpruneTags = true\n');
  git(w.checkout, ['tag', 'only-here'], w.env0);
  w.commit({ 'docs/x.md': 'x\n' });
  git(w.writer, ['push', '-q', `file://${w.bare}`, 'HEAD:refs/tags/only-there'], w.env0);
  const r = await guard(w);
  assert.equal(r.code, 0, r.err);
  assert.equal(git(w.checkout, ['tag', '--list'], w.env0), 'only-here');
  assert.equal(fs.existsSync(ran), false, 'git maintenance ran');
}));

test('the look leaves the checkout as it was for the publish step: HEAD, branches, files and git config', () => inWorld(async (w) => {
  const state = () => [
    git(w.checkout, ['rev-parse', 'HEAD'], w.env0), git(w.checkout, ['for-each-ref'], w.env0),
    git(w.checkout, ['status', '--porcelain'], w.env0), fs.readFileSync(path.join(w.checkout, '.git', 'config'), 'utf8'),
  ];
  fs.writeFileSync(path.join(w.checkout, 'dist.txt'), 'built\n');
  const before = state();
  w.commit({ 'docs/x.md': 'x\n' });
  const r = await guard(w);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(state(), before);
}));

test('a trailing slash on the server URL is dropped', async () => {
  const r = await run([SHA], { env: { ...ENV, FORGEJO_SERVER_URL: 'https://forgejo.test/' } });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls[0].url, 'https://forgejo.test/api/v1/repos/azoz778/bona/branches/main');
});

test('401, 403, 404: red at once, no retry', async () => {
  for (const status of [401, 403, 404]) {
    const r = await run([SHA], { answers: [{ status, body: { message: 'no' } }] });
    assert.equal(r.code, 1, String(status));
    assert.equal(r.calls.length, 1, `${status}: one call`);
    assert.match(r.err, new RegExp(`HTTP ${status}`));
  }
});

test('a network error or a 5xx is tried 3 times in all, then red; a good answer on the way is used', async () => {
  const down = await run([SHA], { answers: [new TypeError('fetch failed'), { status: 502, body: 'bad gateway' }, { status: 503, body: '' }] });
  assert.equal(down.code, 1);
  assert.equal(down.calls.length, 3);
  assert.deepEqual(down.sleeps, [5000, 5000]);
  const back = await run([SHA], { answers: [{ status: 500, body: '' }, branch(SHA)] });
  assert.equal(back.code, 0, back.err);
  assert.equal(back.calls.length, 2);
});

test('an answer without a commit id of 40 hex is red', async () => {
  for (const body of [{}, { commit: {} }, { commit: { id: 'abc' } }, 'not json']) {
    const r = await run([SHA], { answers: [{ body }] });
    assert.equal(r.code, 1, JSON.stringify(body));
    assert.match(r.err, /commit id/);
  }
});

test('missing or bad input: red before any request', async () => {
  for (const [argv, env, why] of [
    [[], ENV, /usage/],
    [['abc'], ENV, /sha/],
    [[SHA.toUpperCase()], ENV, /sha/],
    [[SHA], { ...ENV, FORGEJO_TOKEN: '' }, /FORGEJO_TOKEN/],
    [[SHA], { ...ENV, FORGEJO_SERVER_URL: undefined }, /FORGEJO_SERVER_URL/],
    [[SHA], { ...ENV, FORGEJO_SERVER_URL: 'http://forgejo.test' }, /https/],
    [[SHA], { ...ENV, FORGEJO_REPOSITORY: '' }, /FORGEJO_REPOSITORY/],
    [[SHA], { ...ENV, FORGEJO_REPOSITORY: 'azoz778/bona/x' }, /FORGEJO_REPOSITORY/],
    [[SHA], { ...ENV, FORGEJO_REPOSITORY: '../x' }, /FORGEJO_REPOSITORY/],
  ]) {
    const r = await run(argv, { env });
    assert.notEqual(r.code, 0, `${argv} ${JSON.stringify(env)}`);
    assert.equal(r.calls.length, 0, 'no request');
    assert.match(r.err, why);
  }
});

test('the four runs that may publish: a push and a run by hand on refs/heads/main, the schedule on main or refs/heads/main', async () => {
  for (const [event, ref] of [['push', 'refs/heads/main'], ['workflow_dispatch', 'refs/heads/main'], ['schedule', 'main'], ['schedule', 'refs/heads/main']]) {
    const r = await run([SHA], { env: { ...ENV, FORGEJO_EVENT_NAME: event, FORGEJO_REF: ref } });
    assert.equal(r.code, 0, `${event} ${ref}: ${r.err}`);
    assert.equal(r.calls.length, 1);
  }
});

test('any other event or ref is REFUSED before any request, compared case-sensitively (site.yml\'s if is not)', async () => {
  for (const [event, ref] of [
    ['workflow_dispatch', 'refs/heads/Main'],   // a branch Main at the same commit passes the if
    ['push', 'refs/heads/MAIN'],
    ['workflow_dispatch', 'refs/tags/main'],    // a tag named main wins over the branch in a run by hand
    ['push', 'main'],                           // the short name counts for the schedule only
    ['schedule', 'refs/heads/Main'],
    ['schedule', 'refs/tags/main'],
    ['schedule', 'Main'],
    ['release', 'refs/heads/main'],             // an event site.yml has no trigger for
    ['pull_request', 'refs/heads/main'],
    ['Push', 'refs/heads/main'],
    ['push', 'refs/heads/main '],
    ['', 'refs/heads/main'],
    ['push', ''],
    [undefined, undefined],
  ]) {
    const r = await run([SHA], { env: { ...ENV, FORGEJO_EVENT_NAME: event, FORGEJO_REF: ref } });
    assert.equal(r.code, 1, `${event} ${ref}`);
    assert.equal(r.calls.length, 0, `${event} ${ref}: no request`);
    assert.match(r.err, /REFUSED/, `${event} ${ref}`);
  }
});
