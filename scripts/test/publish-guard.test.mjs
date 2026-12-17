// scripts/ci/publish-guard.mjs: a run publishes only the commit that is the head of main on our Git server now, so
// an older run that waited in the queue cannot put an older site over a newer one. Before it asks the server, it
// checks the run's event and ref, case-sensitively: a push or a run by hand on refs/heads/main, or the schedule on
// main (Forgejo 15) or refs/heads/main (Forgejo 16 and later); site.yml's if compares without regard to case. Fake
// fetch: no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../ci/publish-guard.mjs';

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
    return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body), { status: a.status ?? 200, headers: { 'content-type': 'application/json' } });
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

test('the run\'s sha is the head of main: exit 0, one GET of the branch with the job token', async () => {
  const r = await run([SHA]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].url, 'https://forgejo.test/api/v1/repos/azoz778/bona/branches/main');
  assert.equal(r.calls[0].method, 'GET');
  assert.equal(r.calls[0].headers.authorization, `token ${TOKEN}`);
  assert.match(r.out, /publish-guard: aaaaaaa is the head of main.*go/);
});

test('main has moved on: exit 1, REFUSED, both commits named', async () => {
  const r = await run([SHA], { answers: [branch(OTHER)] });
  assert.equal(r.code, 1);
  assert.match(r.err, /REFUSED/);
  assert.match(r.err, /aaaaaaa/);
  assert.match(r.err, /bbbbbbb/);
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
