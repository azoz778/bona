// scripts/ci/publish-guard.mjs: a run publishes only the commit that is the head of main on our Git server now, or
// (22 Dec 2026, with site.yml's paths filter) an ancestor of it whose later commits change no file of the site, so an
// older run that waited in the queue cannot put an older site over a newer one, and a merge of API code no longer
// stops the site. The new path fails closed: a failed, cut or paged compare, a commit that is not an ancestor, a site
// file or an unknown path since: nothing is published. Before it asks the server, it checks the run's event and ref,
// case-sensitively: a push or a run by hand on refs/heads/main, or the schedule on main (Forgejo 15) or
// refs/heads/main (Forgejo 16 and later); site.yml's if compares without regard to case. Fake fetch: no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { main, MAX_COMMITS } from '../ci/publish-guard.mjs';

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
/** A Forgejo 15 compare answer: commits, each with its files, and `files` = their lists end to end. */
const compare = (...perCommit) => {
  const commits = perCommit.map((files, i) => ({ sha: String(i).padStart(40, 'c'), files: files.map((filename) => ({ filename, status: 'modified' })) }));
  return { body: { total_commits: commits.length, commits, files: commits.flatMap((c) => c.files) } };
};
/** sha is an ancestor of the head: compare head...sha has no commit. */
const ANCESTOR = compare();
const API_ONLY = [['services/api/index.mjs', 'services/README.md'], ['services/api/lib/db.mjs', 'docs/OWNER-RUNBOOK.md', 'test/x.test.mjs']];
const BASE = 'https://forgejo.test/api/v1/repos/azoz778/bona';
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

test('the run\'s sha is the head of main: exit 0, one GET of the branch with the job token', async () => {
  const r = await run([SHA]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].url, 'https://forgejo.test/api/v1/repos/azoz778/bona/branches/main');
  assert.equal(r.calls[0].method, 'GET');
  assert.equal(r.calls[0].headers.authorization, `token ${TOKEN}`);
  assert.match(r.out, /publish-guard: aaaaaaa is the head of main.*go/);
});

test('main has moved on with a change of the site: exit 1, REFUSED, both commits and the file named', async () => {
  for (const file of ['src/components/EnquiryForm.astro', 'public/robots.txt', 'scripts/test/x.test.mjs', 'package.json',
    '.forgejo/workflows/site.yml', 'services/api/lib/tools.mjs', 'marketing/daily/property-reviews.json', 'marketing/page-meta.json',
    'services/intake/assets/fonts/a.ttf']) {
    const r = await run([SHA], { answers: [branch(OTHER), ANCESTOR, compare(['services/api/index.mjs'], [file, 'docs/x.md'])] });
    assert.equal(r.code, 1, file);
    assert.match(r.err, /REFUSED/, file);
    assert.match(r.err, /aaaaaaa/);
    assert.match(r.err, /bbbbbbb/);
    assert.ok(r.err.includes(file), file);
    assert.equal(r.out, '', `${file}: no go line`);
  }
});

test('main has moved on, and the commits since change no file of the site: exit 0, two compares with the job token', async () => {
  const r = await run([SHA], { answers: [branch(OTHER), ANCESTOR, compare(...API_ONLY)] });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.calls.map((c) => c.url), [`${BASE}/branches/main`, `${BASE}/compare/${OTHER}...${SHA}`, `${BASE}/compare/${SHA}...${OTHER}`]);
  for (const c of r.calls) {
    assert.equal(c.method, 'GET');
    assert.equal(c.headers.authorization, `token ${TOKEN}`);
  }
  assert.match(r.out, /aaaaaaa is an ancestor of the head of main.*bbbbbbb.*2 commit\(s\) since change no file of the site.*go/);
});

test('fail closed: the sha is not an ancestor of the head (another branch, a rewritten main): REFUSED, no second compare', async () => {
  const r = await run([SHA], { answers: [branch(OTHER), compare(['src/x.astro'])] });
  assert.equal(r.code, 1);
  assert.match(r.err, /REFUSED.*not an ancestor/);
  assert.equal(r.calls.length, 2);
});

test('fail closed: a path neither list knows (a new top-level folder) is REFUSED', async () => {
  for (const file of ['infra/x.sh', 'servicesx/a.mjs', 'srcx/y', '.gitea/workflows/z.yml']) {
    const r = await run([SHA], { answers: [branch(OTHER), ANCESTOR, compare(['services/api/index.mjs'], [file])] });
    assert.equal(r.code, 1, file);
    assert.match(r.err, /REFUSED.*neither SITE_PATHS nor NON_SITE_PATHS/, file);
    assert.ok(r.err.includes(file), file);
  }
});

test('fail closed: a compare that fails or times out is red (401/404 at once; network errors and 5xx 3 times)', async () => {
  for (const status of [401, 403, 404, 422]) {
    for (const at of [1, 2]) {
      const answers = [branch(OTHER), ANCESTOR, compare(...API_ONLY)];
      answers[at] = { status, body: { message: 'no' } };
      const r = await run([SHA], { answers });
      assert.equal(r.code, 1, `${status} on compare ${at}`);
      assert.match(r.err, /RED/);
      assert.match(r.err, new RegExp(`HTTP ${status}`));
      assert.equal(r.calls.length, at + 1, `${status} on compare ${at}: no retry, nothing after it`);
    }
  }
  const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  const down = await run([SHA], { answers: [branch(OTHER), ANCESTOR, timeout, new TypeError('fetch failed'), { status: 502, body: 'bad gateway' }] });
  assert.equal(down.code, 1);
  assert.match(down.err, /RED.*no answer after 3 tries/);
  assert.equal(down.calls.length, 5);
  assert.deepEqual(down.sleeps, [5000, 5000]);
  const back = await run([SHA], { answers: [branch(OTHER), { status: 503, body: '' }, ANCESTOR, compare(...API_ONLY)] });
  assert.equal(back.code, 0, back.err);
});

test('fail closed: a compare answer that is cut, paged or of another shape is red', async () => {
  const whole = compare(...API_ONLY).body;
  const bad = [
    'not json',
    {},
    { ...whole, total_commits: 3 },                               // more commits than listed: cut
    { ...whole, total_commits: '2' },
    { ...whole, commits: whole.commits.slice(0, 1) },
    { ...whole, files: whole.files.slice(0, 2) },                 // the file list shorter than the commits' lists: cut
    { ...whole, files: [...whole.files, { filename: 'docs/y.md' }] },
    { total_commits: 2, commits: whole.commits },                 // no files at all
    { ...whole, files: null },
    { ...whole, commits: [{ ...whole.commits[0], files: 'x' }, whole.commits[1]] },
    // Round 1 (Claude C1): a commit without its list must not count as a commit with no files.
    { ...whole, commits: [{ ...whole.commits[0], files: null }, whole.commits[1]], files: whole.commits[1].files },
    { ...whole, commits: [{ sha: whole.commits[0].sha }, whole.commits[1]], files: whole.commits[1].files },
    { ...whole, commits: whole.commits.map((c) => ({ ...c, files: null })), files: [] },
    // Round 1 (Codex C2): the same count with other names (a site file in a commit's list, an API file in `files`).
    { ...whole, commits: [{ ...whole.commits[0], files: [{ filename: 'src/pages/index.astro' }, { filename: 'services/README.md' }] }, whole.commits[1]] },
    { ...whole, files: [...whole.files].reverse() },
    { ...whole, commits: [{ ...whole.commits[0], files: [{ status: 'added' }, ...whole.commits[0].files.slice(1)] }, whole.commits[1]] },
    { ...whole, files: whole.files.map((f, i) => (i === 0 ? { status: 'added' } : f)) },
    { ...whole, files: whole.files.map((f, i) => (i === 0 ? { filename: '' } : f)) },
  ];
  for (const body of bad) {
    const r = await run([SHA], { answers: [branch(OTHER), ANCESTOR, { body }] });
    assert.equal(r.code, 1, JSON.stringify(body).slice(0, 120));
    assert.match(r.err, /RED/);
    assert.equal(r.out, '');
  }
  for (const headers of [{ link: '<https://forgejo.test/x?page=2>; rel="next"' }, { 'x-total-count': '500' }, { 'x-hasmore': 'true' }]) {
    const r = await run([SHA], { answers: [branch(OTHER), ANCESTOR, { ...compare(...API_ONLY), headers }] });
    assert.equal(r.code, 1, JSON.stringify(headers));
    assert.match(r.err, /RED.*paged/);
  }
  // The ancestor check is read the same way: a cut answer there is red, not "an ancestor".
  const r = await run([SHA], { answers: [branch(OTHER), { body: { total_commits: 0, commits: [], files: [{ filename: 'src/x' }] } }] });
  assert.equal(r.code, 1);
  assert.match(r.err, /RED/);
});

test(`fail closed: no commit since (an answer that contradicts the head) or more than ${MAX_COMMITS} is red`, async () => {
  const none = await run([SHA], { answers: [branch(OTHER), ANCESTOR, compare()] });
  assert.equal(none.code, 1);
  assert.match(none.err, /RED.*0 commits/);
  const many = Array.from({ length: MAX_COMMITS + 1 }, () => ['services/api/index.mjs']);
  const over = await run([SHA], { answers: [branch(OTHER), ANCESTOR, compare(...many)] });
  assert.equal(over.code, 1);
  assert.match(over.err, new RegExp(`RED.*${MAX_COMMITS + 1} commits`));
  const at = await run([SHA], { answers: [branch(OTHER), ANCESTOR, compare(...many.slice(1))] });
  assert.equal(at.code, 0, at.err);
});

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
