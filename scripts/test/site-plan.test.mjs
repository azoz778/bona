// scripts/ci/site-plan.mjs (23 Dec 2026, ATO-434): the step of site.yml that says which commit the run builds. The newest
// main as the checkout fetched it (origin/main), checked out when it is not the run's own commit; build=no for a push run
// whose newest main gh-pages shows already; the daily schedule and a run by hand always build; a run for a commit that
// is not on main is red; what gh-pages shows is read with the job token (404 = nothing live yet; any other trouble is
// red); the outputs go to GITHUB_OUTPUT. Real git in a temp repo (a bare origin and a clone, as actions/checkout leaves
// it: every branch under origin/, the run's commit checked out detached); fake fetch, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main, OUTPUTS, HEAD_REF, ALWAYS_BUILD, WORKFLOW_FILE } from '../ci/site-plan.mjs';

const TOKEN = 'job-token-1234567890';
const ENV = {
  FORGEJO_SERVER_URL: 'https://forgejo.test', FORGEJO_REPOSITORY: 'azoz778/bona', FORGEJO_TOKEN: TOKEN,
  FORGEJO_EVENT_NAME: 'push', FORGEJO_REF: 'refs/heads/main',
};
const LIVE_URL = 'https://forgejo.test/api/v1/repos/azoz778/bona/raw/build.json?ref=gh-pages';
const GIT_ENV = { ...process.env, HOME: os.tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * A bare origin with main = c1 (src/x), c2 (services/api), c3 (src/y) and a branch other = c1 + o1 (src/z); a clone with
 * every branch fetched and `at` checked out detached, as the job's checkout is. c2file: the file c2 changes.
 */
function repo(at = 'c1', { c2file = 'services/api/index.mjs' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-plan-'));
  const bare = path.join(dir, 'origin.git');
  const seed = path.join(dir, 'seed');
  git(dir, 'init', '--quiet', '--bare', '--initial-branch=main', bare);
  git(dir, 'clone', '--quiet', bare, seed);
  const shas = {};
  const commit = (name, file) => {
    fs.mkdirSync(path.dirname(path.join(seed, file)), { recursive: true });
    fs.writeFileSync(path.join(seed, file), `${name}\n`);
    git(seed, 'add', '-A');
    git(seed, '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', name);
    shas[name] = git(seed, 'rev-parse', 'HEAD');
  };
  commit('c1', 'src/x.astro');
  git(seed, 'branch', 'other');
  commit('c2', c2file);
  commit('c3', 'src/y.astro');
  git(seed, 'checkout', '--quiet', 'other');
  commit('o1', 'src/z.astro');
  git(seed, 'push', '--quiet', 'origin', 'main', 'other');
  const work = path.join(dir, 'work');
  git(dir, 'clone', '--quiet', bare, work);
  git(work, 'fetch', '--quiet', 'origin', '+refs/heads/*:refs/remotes/origin/*');
  git(work, 'checkout', '--quiet', '--detach', shas[at]);
  return { dir, work, shas, head: () => git(work, 'rev-parse', 'HEAD') };
}

function fakeFetch(answers) {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), headers: Object.fromEntries(new Headers(opts.headers ?? {})), method: opts.method ?? 'GET' });
    const a = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (a instanceof Error) throw a;
    return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body), { status: a.status ?? 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls };
}
const live = (sha) => ({ body: { sha, build: '1-abcdef01' } });
const NONE = { status: 404, body: { message: 'not found' } };

async function run(r, argv, { env = ENV, answers = [NONE], git: fakeGit } = {}) {
  const file = path.join(r.dir, 'output');
  fs.writeFileSync(file, 'earlier=1\n');
  const { fetch, calls } = fakeFetch(answers);
  const out = [];
  const err = [];
  const sleeps = [];
  const code = await main(argv, {
    env: { ...env, GITHUB_OUTPUT: file }, cwd: r.work, fetch, sleep: async (ms) => { sleeps.push(ms); },
    out: (s) => out.push(s), err: (s) => err.push(s), ...(fakeGit ? { git: fakeGit } : {}),
  });
  const text = [...out, ...err].join('\n');
  assert.ok(!text.includes(TOKEN), 'the token is never printed');
  return { code, calls, out: out.join('\n'), err: err.join('\n'), sleeps, output: fs.readFileSync(file, 'utf8') };
}
const outputs = (sha, build) => `earlier=1\n${OUTPUTS.build}=${build}\n${OUTPUTS.sha}=${sha}\n`;

test('the run is for the newest main, gh-pages shows an older build: build=yes, sha = that commit, the checkout untouched', async () => {
  const r = repo('c3');
  const x = await run(r, [r.shas.c3], { answers: [live(r.shas.c1)] });
  assert.equal(x.code, 0, x.err);
  assert.equal(x.output, outputs(r.shas.c3, 'yes'));
  assert.equal(r.head(), r.shas.c3);
  assert.match(x.out, new RegExp(`this run is for ${r.shas.c3.slice(0, 7)}, the newest main`));
  assert.match(x.out, new RegExp(`gh-pages shows the build of ${r.shas.c1.slice(0, 7)}`));
  assert.match(x.out, new RegExp(`build ${r.shas.c3.slice(0, 7)} \\(build=yes, sha=${r.shas.c3}\\)$`));
  assert.doesNotMatch(x.out, /checked out/);
  assert.deepEqual(x.calls.map((c) => [c.method, c.url, c.headers.authorization]), [['GET', LIVE_URL, `token ${TOKEN}`]]);
  assert.equal(x.err, '');
});

test('main moved on while the run waited: the newest main is checked out and built, the run\'s own commit named as older', async () => {
  const r = repo('c1');
  assert.equal(r.head(), r.shas.c1);
  const x = await run(r, [r.shas.c1], { answers: [live(r.shas.c1)] });
  assert.equal(x.code, 0, x.err);
  assert.equal(x.output, outputs(r.shas.c3, 'yes'));
  assert.equal(r.head(), r.shas.c3, 'checked out the newest main');
  assert.match(x.out, new RegExp(`started for ${r.shas.c1.slice(0, 7)}; main is now ${r.shas.c3.slice(0, 7)}, 2 commit\\(s\\) later`));
  assert.match(x.out, new RegExp(`checked out ${r.shas.c3.slice(0, 7)}: this run builds the newest site, not its own, older commit ${r.shas.c1.slice(0, 7)}`));
  // The same from one commit behind (c2, API code only): still the newest main.
  const r2 = repo('c2');
  const y = await run(r2, [r2.shas.c2], { answers: [NONE] });
  assert.equal(y.code, 0, y.err);
  assert.equal(y.output, outputs(r2.shas.c3, 'yes'));
  assert.equal(r2.head(), r2.shas.c3);
  assert.match(y.out, /1 commit\(s\) later/);
  assert.match(y.out, /gh-pages has no build\.json yet: nothing is known to be live/);
});

test('a push run whose newest main gh-pages shows already: build=no, sha = that commit, nothing checked out, no later step', async () => {
  for (const at of ['c1', 'c3']) {
    const r = repo(at);
    const x = await run(r, [r.shas[at]], { answers: [live(r.shas.c3)] });
    assert.equal(x.code, 0, x.err);
    assert.equal(x.output, outputs(r.shas.c3, 'no'), at);
    assert.equal(r.head(), r.shas[at], `${at}: the checkout stays as it was`);
    assert.match(x.out, new RegExp(`nothing to build: gh-pages shows ${r.shas.c3.slice(0, 7)}, the newest main, already .*build=no`));
    assert.equal(x.err, '');
  }
});

test('a newer commit changed site.yml: a run with the old steps builds nothing (any event), and the run of that commit builds with the new ones', async () => {
  for (const event of ['push', ...ALWAYS_BUILD]) {
    const r = repo('c1', { c2file: WORKFLOW_FILE });
    const x = await run(r, [r.shas.c1], { env: { ...ENV, FORGEJO_EVENT_NAME: event }, answers: [live(r.shas.o1)] });
    assert.equal(x.code, 0, `${event}: ${x.err}`);
    assert.equal(x.output, outputs(r.shas.c3, 'no'), event);
    assert.equal(r.head(), r.shas.c1, 'nothing checked out');
    assert.match(x.out, new RegExp(`site\\.yml changed between ${r.shas.c1.slice(0, 7)} and ${r.shas.c3.slice(0, 7)}, so the steps of this run are old`));
  }
  // The run of the commit that changed the file has the newest steps: it builds the newest main.
  const r = repo('c2', { c2file: WORKFLOW_FILE });
  const y = await run(r, [r.shas.c2], { answers: [live(r.shas.c1)] });
  assert.equal(y.code, 0, y.err);
  assert.equal(y.output, outputs(r.shas.c3, 'yes'));
  assert.equal(r.head(), r.shas.c3);
});

test(`${ALWAYS_BUILD.join(' and ')} build even when gh-pages shows the newest main (the TK refresh, a run asked for)`, async () => {
  assert.deepEqual([...ALWAYS_BUILD], ['workflow_dispatch', 'schedule']);
  for (const [event, ref] of [['workflow_dispatch', 'refs/heads/main'], ['schedule', 'main'], ['schedule', 'refs/heads/main']]) {
    const r = repo('c1');
    const x = await run(r, [r.shas.c1], { env: { ...ENV, FORGEJO_EVENT_NAME: event, FORGEJO_REF: ref }, answers: [live(r.shas.c3)] });
    assert.equal(x.code, 0, `${event} ${ref}: ${x.err}`);
    assert.equal(x.output, outputs(r.shas.c3, 'yes'), `${event} ${ref}`);
    assert.equal(r.head(), r.shas.c3);
    assert.match(x.out, new RegExp(`gh-pages shows it already, and a ${event} run builds all the same`));
  }
});

test('a run for a commit that is not on main (another branch, a rewritten main): REFUSED, red, nothing checked out, gh-pages not asked', async () => {
  const r = repo('c1');
  git(r.work, 'checkout', '--quiet', '--detach', r.shas.o1);
  const x = await run(r, [r.shas.o1], { answers: [live(r.shas.c1)] });
  assert.equal(x.code, 1);
  assert.match(x.err, new RegExp(`RED: REFUSED: this run is for ${r.shas.o1.slice(0, 7)}, which is not on main \\(${HEAD_REF} is ${r.shas.c3.slice(0, 7)}\\)`));
  assert.equal(x.output, 'earlier=1\n');
  assert.equal(r.head(), r.shas.o1);
  assert.equal(x.calls.length, 0, 'no request: the checkout is read first');
  const unknown = await run(r, ['f'.repeat(40)]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /RED: REFUSED: .*unknown to this checkout/);
  assert.equal(unknown.output, 'earlier=1\n');
});

test(`no ${HEAD_REF} in the checkout (a shallow or single-commit checkout): red before anything else`, async () => {
  const r = repo('c1');
  git(r.work, 'update-ref', '-d', 'refs/remotes/origin/main');
  const x = await run(r, [r.shas.c1]);
  assert.equal(x.code, 1);
  assert.match(x.err, new RegExp(`RED: ${HEAD_REF} is not in this checkout .*fetch-depth: 0`));
  assert.equal(x.output, 'earlier=1\n');
  assert.equal(x.calls.length, 0);
});

test('what gh-pages shows: 404 = nothing live (build); a 5xx or a network error 3 times then red; 401/403 red at once; no sha of 40 hex red', async () => {
  const r = repo('c3');
  const down = await run(r, [r.shas.c3], { answers: [new TypeError('fetch failed'), { status: 502, body: 'bad' }, { status: 500, body: '' }] });
  assert.equal(down.code, 1);
  assert.match(down.err, /RED: what gh-pages shows cannot be read: .*no answer after 3 tries/);
  assert.equal(down.calls.length, 3);
  assert.deepEqual(down.sleeps, [5000, 5000]);
  assert.equal(down.output, 'earlier=1\n');
  const back = await run(r, [r.shas.c3], { answers: [{ status: 503, body: '' }, live(r.shas.c1)] });
  assert.equal(back.code, 0, back.err);
  assert.equal(back.output, outputs(r.shas.c3, 'yes'));
  for (const status of [401, 403, 422]) {
    const x = await run(r, [r.shas.c3], { answers: [{ status, body: { message: 'no' } }] });
    assert.equal(x.code, 1, String(status));
    assert.equal(x.calls.length, 1);
    assert.match(x.err, new RegExp(`RED: what gh-pages shows cannot be read: .*HTTP ${status}`));
    assert.equal(x.output, 'earlier=1\n');
  }
  for (const body of ['not json', {}, { sha: 'abc' }, { sha: 42 }]) {
    const x = await run(r, [r.shas.c3], { answers: [{ body }] });
    assert.equal(x.code, 1, JSON.stringify(body));
    assert.match(x.err, /RED: the build\.json at the head of gh-pages has no sha of 40 hex/);
    assert.equal(x.output, 'earlier=1\n');
  }
});

test('the four runs that may build, and no other event or ref (case-sensitively), checked before git or the server', async () => {
  const r = repo('c3');
  for (const [event, ref] of [['push', 'refs/heads/main'], ['workflow_dispatch', 'refs/heads/main'], ['schedule', 'main'], ['schedule', 'refs/heads/main']]) {
    const x = await run(r, [r.shas.c3], { env: { ...ENV, FORGEJO_EVENT_NAME: event, FORGEJO_REF: ref } });
    assert.equal(x.code, 0, `${event} ${ref}: ${x.err}`);
  }
  const calls = [];
  const spy = (args) => { calls.push(args); return { status: 1, stdout: '', stderr: 'spy' }; };
  for (const [event, ref] of [['pull_request', 'refs/heads/main'], ['push', 'main'], ['push', 'refs/heads/Main'], ['Push', 'refs/heads/main'], ['schedule', 'Main'], ['', ''], [undefined, undefined]]) {
    const x = await run(r, [r.shas.c3], { env: { ...ENV, FORGEJO_EVENT_NAME: event, FORGEJO_REF: ref }, git: spy });
    assert.equal(x.code, 1, `${event} ${ref}`);
    assert.match(x.err, /REFUSED: event .* does not build the site/);
    assert.equal(x.calls.length, 0);
    assert.equal(calls.length, 0, 'no git command');
    assert.equal(x.output, 'earlier=1\n');
  }
});

test('usage errors (exit 2) before git or the server: the arguments, the job env, the output file; FORGEJO_OUTPUT alone counts', async () => {
  const r = repo('c3');
  const calls = [];
  const spy = (args) => { calls.push(args); return { status: 1, stdout: '', stderr: 'spy' }; };
  for (const [argv, env, why] of [
    [[], ENV, /usage/],
    [[r.shas.c3, r.shas.c3], ENV, /usage/],
    [['abc'], ENV, /sha/],
    [[r.shas.c3.toUpperCase()], ENV, /sha/],
    [[r.shas.c3], { ...ENV, FORGEJO_TOKEN: '' }, /FORGEJO_TOKEN/],
    [[r.shas.c3], { ...ENV, FORGEJO_SERVER_URL: undefined }, /FORGEJO_SERVER_URL/],
    [[r.shas.c3], { ...ENV, FORGEJO_SERVER_URL: 'http://forgejo.test' }, /https/],
    [[r.shas.c3], { ...ENV, FORGEJO_REPOSITORY: 'azoz778/bona/x' }, /FORGEJO_REPOSITORY/],
  ]) {
    const x = await run(r, argv, { env, git: spy });
    assert.equal(x.code, 2, `${argv} ${JSON.stringify(env)}`);
    assert.match(x.err, why);
    assert.equal(x.calls.length, 0);
    assert.equal(calls.length, 0);
    assert.equal(x.output, 'earlier=1\n');
  }
  const { fetch } = fakeFetch([NONE]);
  const none = await main([r.shas.c3], { env: { ...ENV, GITHUB_OUTPUT: '', FORGEJO_OUTPUT: undefined }, cwd: r.work, fetch, git: spy, out: () => {}, err: (s) => { assert.match(s, /GITHUB_OUTPUT/); } });
  assert.equal(none, 2);
  assert.equal(calls.length, 0);
  const file = path.join(r.dir, 'alt');
  const alt = await main([r.shas.c3], { env: { ...ENV, GITHUB_OUTPUT: undefined, FORGEJO_OUTPUT: file }, cwd: r.work, fetch, out: () => {}, err: () => {} });
  assert.equal(alt, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), `${OUTPUTS.build}=yes\n${OUTPUTS.sha}=${r.shas.c3}\n`);
});

test('no git command gets the token or a GIT_* variable that sends git elsewhere; the commands are the five local ones, in order', async () => {
  const r = repo('c1');
  const seen = [];
  const fake = (args, { env, cwd }) => {
    seen.push({ args, env, cwd });
    if (args[0] === 'rev-parse') return { status: 0, stdout: `${r.shas.c3}\n`, stderr: '' };
    if (args[0] === 'merge-base') return { status: 0, stdout: '', stderr: '' };
    if (args[0] === 'rev-list') return { status: 0, stdout: '2\n', stderr: '' };
    if (args[0] === 'diff') return { status: 0, stdout: '', stderr: '' };
    if (args[0] === 'checkout') return { status: 0, stdout: '', stderr: '' };
    return { status: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` };
  };
  const x = await run(r, [r.shas.c1], { env: { ...ENV, GIT_DIR: '/elsewhere', GIT_TRACE: '1', GITHUB_TOKEN: TOKEN, OTHER: TOKEN }, answers: [live(r.shas.c1)], git: fake });
  assert.equal(x.code, 0, x.err);
  assert.deepEqual(seen.map((s) => s.args), [
    ['rev-parse', '--verify', '--quiet', `${HEAD_REF}^{commit}`],
    ['merge-base', '--is-ancestor', r.shas.c1, r.shas.c3],
    ['rev-list', '--count', `${r.shas.c1}..${r.shas.c3}`],
    ['diff', '--quiet', r.shas.c1, r.shas.c3, '--', WORKFLOW_FILE],
    ['checkout', '--quiet', '--detach', r.shas.c3],
  ]);
  for (const s of seen) {
    assert.equal(s.cwd, r.work);
    for (const [k, v] of Object.entries(s.env)) {
      assert.ok(!String(v).includes(TOKEN), `${k} holds the token`);
      assert.ok(!/^(GIT_DIR|GIT_TRACE|FORGEJO_TOKEN|GITHUB_TOKEN)$/.test(k), `${k} reaches git`);
    }
  }
  // A failed checkout is red, after the output file was still untouched.
  const bad = (args, o) => (args[0] === 'checkout' ? { status: 128, stdout: '', stderr: 'no' } : fake(args, o));
  const y = await run(r, [r.shas.c1], { answers: [live(r.shas.c1)], git: bad });
  assert.equal(y.code, 1);
  assert.match(y.err, /RED: checking out .* failed: no/);
  assert.equal(y.output, 'earlier=1\n');
});
