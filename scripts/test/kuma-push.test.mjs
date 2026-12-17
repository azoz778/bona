// scripts/ci/kuma-push.mjs: tells the Kuma push monitor that the site job published (up) or failed (down), in apex
// mode only (site.yml). The secret is the monitor's whole push URL; its token is in the path, so the URL is never
// printed. Fake fetch: no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pushUrl, main } from '../ci/kuma-push.mjs';

const SHA = 'c'.repeat(40);
const TOKEN = 'PuShToKeN42';
const SECRET = `https://kuma.test/api/push/${TOKEN}?status=up&msg=OK&ping=`;

function fakeFetch(answers) {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method ?? 'GET' });
    const a = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (a instanceof Error) throw a;
    return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body), { status: a.status ?? 200 });
  };
  return { fetch, calls };
}
async function run(argv, { secret = SECRET, answers = [{ body: { ok: true } }] } = {}) {
  const { fetch, calls } = fakeFetch(answers);
  const out = [];
  const err = [];
  const sleeps = [];
  const code = await main(argv, { env: { BONA_SITE_KUMA_PUSH_URL: secret }, fetch, sleep: async (ms) => { sleeps.push(ms); }, out: (s) => out.push(s), err: (s) => err.push(s) });
  const text = [...out, ...err].join('\n');
  assert.ok(!text.includes(TOKEN), 'the push token is never printed');
  assert.ok(!text.includes('kuma.test'), 'nor the address');
  return { code, calls, sleeps, out: out.join('\n'), err: err.join('\n') };
}

test('pushUrl: the query of the secret goes; status, msg "forgejo-site <sha7> run <id>" and an empty ping come in', () => {
  const u = new URL(pushUrl(SECRET, { status: 'down', sha: SHA, runId: '5' }));
  assert.equal(`${u.origin}${u.pathname}`, `https://kuma.test/api/push/${TOKEN}`);
  assert.deepEqual([...u.searchParams], [['status', 'down'], ['msg', 'forgejo-site ccccccc run 5'], ['ping', '']]);
  assert.equal(pushUrl(`https://kuma.test/api/push/${TOKEN}#frag`, { status: 'up', sha: SHA, runId: '6' }),
    `https://kuma.test/api/push/${TOKEN}?status=up&msg=forgejo-site+ccccccc+run+6&ping=`);
});

test('up: one GET, HTTP 200 and "ok":true -> exit 0', async () => {
  const r = await run(['up', SHA, '77']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].method, 'GET');
  assert.equal(r.calls[0].url, `https://kuma.test/api/push/${TOKEN}?status=up&msg=forgejo-site+ccccccc+run+77&ping=`);
  assert.match(r.out, /kuma-push: up sent/);
});

test('an answer that is not 200 with "ok":true is red; Kuma\'s own message is shown, the URL is not', async () => {
  const no = await run(['down', SHA, '1'], { answers: [{ body: { ok: false, msg: 'Monitor not found or not active.' } }] });
  assert.equal(no.code, 1);
  assert.match(no.err, /Monitor not found/);
  for (const a of [{ status: 404, body: { ok: true } }, { body: 'ok' }, { body: {} }]) {
    const r = await run(['up', SHA, '1'], { answers: [a] });
    assert.equal(r.code, 1, JSON.stringify(a));
    assert.equal(r.calls.length, 1, '4xx and a 200 without ok: no retry');
  }
});

test('a network error or a 5xx is tried 3 times in all; the error text (which may hold the URL) is not printed', async () => {
  const leak = new TypeError(`fetch failed: ${SECRET}`);
  const r = await run(['up', SHA, '1'], { answers: [leak, { status: 502, body: '' }, leak] });
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 3);
  assert.deepEqual(r.sleeps, [5000, 5000]);
  const back = await run(['up', SHA, '1'], { answers: [leak, { body: { ok: true } }] });
  assert.equal(back.code, 0);
});

test('no secret, a secret that is not an https URL, or bad arguments: red, no request', async () => {
  for (const [argv, secret, why] of [
    [['up', SHA, '1'], '', /BONA_SITE_KUMA_PUSH_URL is not set/],
    [['up', SHA, '1'], `http://kuma.test/api/push/${TOKEN}`, /https/],
    [['up', SHA, '1'], 'not a url', /https/],
    [['sideways', SHA, '1'], SECRET, /up or down/],
    [['up', 'abc', '1'], SECRET, /sha/],
    [['up', SHA, 'x'], SECRET, /run id/],
    [['up', SHA], SECRET, /usage/],
  ]) {
    const r = await run(argv, { secret });
    assert.notEqual(r.code, 0, `${argv} ${secret}`);
    assert.equal(r.calls.length, 0);
    assert.match(r.err, why);
  }
});
