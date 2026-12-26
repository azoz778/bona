// scripts/ci/kuma-push.mjs: tells the Kuma push monitor that the site job published (up) or failed (down), in apex
// mode only (site.yml). The secret is the monitor's whole push URL; its token is in the path, so the URL is never
// printed. Fake fetch: no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
async function run(argv, { secret = SECRET, answers = [{ body: { ok: true } }], heldFile = '/nonexistent/.tk-sync-held' } = {}) {
  const { fetch, calls } = fakeFetch(answers);
  const out = [];
  const err = [];
  const sleeps = [];
  const code = await main(argv, { env: { BONA_SITE_KUMA_PUSH_URL: secret }, fetch, sleep: async (ms) => { sleeps.push(ms); }, out: (s) => out.push(s), err: (s) => err.push(s), heldFile });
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

/* A home that TK dropped stays on the site (the sync's HOLD or WARNING). Kuma sends a message only when its state CHANGES,
   so these tests keep the state as Kuma does. */
const HOLD = `sync HOLD: 10 of the 32 listings from TK are not in TK's list, more than a quarter at once: ${Array.from({ length: 10 }, (_, i) => `BONA-0${33 + i} (KIA-${i})`).join(', ')}`;
const WARNING = 'sync WARNING: BONA-005 (VIL-038) is not in TK\'s list any more and stays: only 6 featured listings are left';
function kuma(state = 'up') {
  const messages = [];
  return {
    messages,
    fetch: async (url) => {
      const q = new URL(url).searchParams;
      if (q.get('status') !== state) { state = q.get('status'); messages.push(`${state}: ${q.get('msg')}`); }
      return new Response('{"ok":true}', { status: 200 });
    },
  };
}
async function push(k, asked, event, mark = null, runId = '77') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-held-'));
  const heldFile = path.join(dir, '.tk-sync-held');
  if (mark) fs.writeFileSync(heldFile, mark);
  const out = [];
  try {
    const code = await main([asked, SHA, runId], { env: { BONA_SITE_KUMA_PUSH_URL: SECRET, GITHUB_EVENT_NAME: event }, fetch: k.fetch, sleep: async () => {}, out: (s) => out.push(s), err: (s) => out.push(s), heldFile });
    assert.equal(code, 0, out.join('\n'));
    return out.join('\n');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('a held home: a person hears down with the reason, the monitor ends up, the run stays green', async () => {
  const k = kuma();
  const log = await push(k, 'up', 'push', `${HOLD}\n${WARNING}\n`);
  assert.equal(k.messages.length, 2);
  assert.match(k.messages[0], /^down: site published, but homes that TK no longer lists are still on it \(log of run 77, 2 lines\)\. sync HOLD: 10 of the 32/);
  assert.ok(k.messages[0].length <= 246, `${k.messages[0].length} characters`);
  assert.equal(k.messages[1], 'up: forgejo-site ccccccc run 77');
  assert.ok(log.includes(HOLD) && log.includes(WARNING), 'the log has every line in full');
});

test('a held home hides no other alarm, whatever the monitor said before', async () => {
  const k = kuma();
  const heard = async (...a) => { const n = k.messages.length; await push(k, ...a); return k.messages.slice(n).filter((m) => m.startsWith('down')); };
  assert.equal((await heard('up', 'schedule', WARNING)).length, 1, 'day 1: one featured home');
  assert.deepEqual(await heard('up', 'push', WARNING), [], 'a merge on the same day does not say it again');
  assert.deepEqual(await heard('down', 'push', null, '78'), ['down: forgejo-site ccccccc run 78'], 'a failed run is heard');
  assert.match((await heard('up', 'push', HOLD))[0], /sync HOLD: 10 of the 32/, 'a HOLD right after a failed run is heard, in any run');
  assert.match((await heard('up', 'schedule', HOLD))[0], /sync HOLD/, 'and again the next day');
  assert.deepEqual(await heard('up', 'schedule'), [], 'over');
});

test('an alarm about held homes that Kuma refuses is red; a mark that cannot be read is an alarm', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-held-'));
  try {
    const heldFile = path.join(dir, '.tk-sync-held');
    fs.writeFileSync(heldFile, `${HOLD}\n`);
    const ok = { body: { ok: true } };
    const r = await run(['up', SHA, '9'], { heldFile, answers: [ok, { status: 404, body: { ok: false } }, ok] });
    assert.equal(r.code, 1);
    assert.deepEqual(r.calls.map((c) => new URL(c.url).searchParams.get('status')), ['up', 'down', 'up']);
    const odd = await run(['up', SHA, '9'], { heldFile: dir });
    assert.match(new URL(odd.calls[1].url).searchParams.get('msg'), /the mark cannot be read \(EISDIR\)/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the sync writes the file that this script reads', () => {
  const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  for (const p of ['sync-listings.mjs', 'ci/kuma-push.mjs']) assert.match(read(p), /path\.join\(ROOT, '\.tk-sync-held'\)/, p);
});
