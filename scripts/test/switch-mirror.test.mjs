import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMirror } from '../switch-mirror.mjs';
import { SWITCH_KEYS } from '../lib/pc-switch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = path.join(here, '..', '..', '.scratch');
const TOKEN = 'T'.repeat(40); // made-up test token, never a real one
const ALL = { phone_ai_enabled: '1', phone_voice_eleven: '0', phone_ai_minutes_day: '', post_instagram: '1', post_facebook: '0', post_tiktok: '1', post_linkedin: '1', cold_email_enabled: '1', intake_enabled: '1', call_alert: '1', phone_dial: '1' };

/** A fake bona-api on 127.0.0.1: records every request, answers from `plan`. */
async function fake(plan = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.method === 'GET' && req.url === '/v1/switches') return plan.get ? plan.get(send) : send(200, { ok: true, revision: '1734250000', switches: ALL });
      if (req.method === 'POST' && req.url === '/v1/switches/applied') return plan.post ? plan.post(send) : send(200, { ok: true });
      return send(404, { ok: false });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { seen, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}
function setup() {
  fs.mkdirSync(scratch, { recursive: true });
  const root = fs.mkdtempSync(path.join(scratch, 'mirror-'));
  const dir = path.join(root, 'switches');
  const env = (base, extra = {}) => ({ BONA_API_BASE: base, BONA_SWITCHES_TOKEN: TOKEN, BONA_SWITCHES_DIR: dir, BONA_LOCAL_OFF_PHONE_AI: path.join(root, 'OFF'), ...extra });
  return { root, dir, env, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const quiet = { log: () => {} };

test('a good run writes every key as value + newline and reports what it wrote', async () => {
  const s = setup(); const f = await fake();
  try {
    const r = await runMirror({ env: s.env(f.base), ...quiet });
    assert.equal(r.ok, true);
    for (const k of SWITCH_KEYS) assert.equal(fs.readFileSync(path.join(s.dir, k), 'utf8'), `${ALL[k]}\n`, k);
    assert.deepEqual(fs.readdirSync(s.dir).sort(), [...SWITCH_KEYS].sort()); // no temp files left
    assert.equal(f.seen[0].auth, `Bearer ${TOKEN}`);
    const post = f.seen.find((x) => x.method === 'POST');
    assert.equal(post.auth, `Bearer ${TOKEN}`);
    const body = JSON.parse(post.body);
    assert.equal(body.revision, '1734250000');
    assert.deepEqual(body.applied, ALL);
    assert.deepEqual(body.local_off, []);
    assert.ok(post.body.length <= 2048);
  } finally { await f.close(); s.done(); }
});
test('local_off lists a key whose local off-file exists; the mirror never writes that file', async () => {
  const s = setup(); const f = await fake();
  try {
    fs.writeFileSync(path.join(s.root, 'OFF'), '');
    await runMirror({ env: s.env(f.base), ...quiet });
    assert.deepEqual(JSON.parse(f.seen.find((x) => x.method === 'POST').body).local_off, ['phone_ai_enabled']);
    assert.equal(fs.readFileSync(path.join(s.root, 'OFF'), 'utf8'), '');
    assert.equal(fs.readFileSync(path.join(s.dir, 'phone_ai_enabled'), 'utf8'), '1\n'); // the switch file still follows the dashboard
  } finally { await f.close(); s.done(); }
});
test('an unauthorised, failing or garbled GET keeps the old files and posts nothing', async () => {
  for (const get of [(send) => send(401, { ok: false }), (send) => send(500, { ok: false }), (send) => send(404, {}),
    (send) => send(200, { ok: true, revision: '1', switches: { ...ALL, post_instagram: 'maybe' } }),
    (send) => send(200, { ok: true, revision: '1', switches: { ...ALL, phone_ai_minutes_day: '09' } }),
    (send) => send(200, { ok: true, revision: '1', switches: { ...ALL, phone_ai_minutes_day: '1441' } }),
    (send) => { const { call_alert, ...rest } = ALL; send(200, { ok: true, revision: '1', switches: rest }); },
    (send) => send(200, { ok: true, revision: '1', switches: { ...ALL, phone_dial: 'maybe' } }),
    (send) => send(200, { ok: true, revision: '1', switches: { ...ALL, phone_dial: '' } }),
    (send) => send(200, { ok: true, revision: '1', switches: { ...ALL, phone_dial: null } }),
    (send) => send(200, { ok: false, revision: '1', switches: ALL }),
    (send) => send(200, { ok: true, switches: ALL })]) {
    const s = setup(); const f = await fake({ get });
    try {
      fs.mkdirSync(s.dir, { recursive: true });
      fs.writeFileSync(path.join(s.dir, 'post_instagram'), '0\n');
      const r = await runMirror({ env: s.env(f.base), ...quiet });
      assert.equal(r.ok, false);
      assert.equal(fs.readFileSync(path.join(s.dir, 'post_instagram'), 'utf8'), '0\n');
      assert.deepEqual(fs.readdirSync(s.dir), ['post_instagram']);
      assert.equal(f.seen.filter((x) => x.method === 'POST').length, 0);
    } finally { await f.close(); s.done(); }
  }
});
test('an API that has not deployed the Call button yet (no phone_dial in its answer): phone_dial is written as 0, the rest as usual, and the report leaves it out', async () => {
  const { phone_dial: _, ...old } = ALL;
  const s = setup(); const f = await fake({ get: (send) => send(200, { ok: true, revision: '1734250000', switches: old }) });
  try {
    fs.mkdirSync(s.dir, { recursive: true });
    fs.writeFileSync(path.join(s.dir, 'phone_dial'), '1\n');
    const r = await runMirror({ env: s.env(f.base), ...quiet });
    assert.equal(r.ok, true);
    assert.equal(fs.readFileSync(path.join(s.dir, 'phone_dial'), 'utf8'), '0\n', 'missing from the answer = off');
    for (const k of Object.keys(old)) assert.equal(fs.readFileSync(path.join(s.dir, k), 'utf8'), `${old[k]}\n`, k);
    const body = JSON.parse(f.seen.find((x) => x.method === 'POST').body);
    // An API without the key refuses a report that names it (team.savePcReport): the report carries only what it served.
    assert.deepEqual(body.applied, old);
    assert.equal(Object.hasOwn(body.applied, 'phone_dial'), false);
  } finally { await f.close(); s.done(); }
});
test('only phone_dial may be missing: an answer without any other key is still refused whole', async () => {
  for (const key of Object.keys(ALL).filter((k) => k !== 'phone_dial')) {
    const { [key]: _, ...rest } = ALL;
    const s = setup(); const f = await fake({ get: (send) => send(200, { ok: true, revision: '1', switches: rest }) });
    try {
      const r = await runMirror({ env: s.env(f.base), ...quiet });
      assert.equal(r.ok, false, key);
      assert.equal(fs.existsSync(path.join(s.dir, 'phone_dial')), false, `${key}: nothing written`);
      assert.equal(f.seen.filter((x) => x.method === 'POST').length, 0, key);
    } finally { await f.close(); s.done(); }
  }
});
test('the API being down keeps the files', async () => {
  const s = setup(); const f = await fake(); const base = f.base; await f.close();
  try {
    fs.mkdirSync(s.dir, { recursive: true });
    fs.writeFileSync(path.join(s.dir, 'post_tiktok'), '0\n');
    const waits = [];
    const r = await runMirror({ env: s.env(base), ...quiet, sleep: async (ms) => { waits.push(ms); } });
    assert.equal(r.ok, false);
    assert.deepEqual(waits, [5000], 'one more try after 5 s, then it gives up');
    assert.equal(fs.readFileSync(path.join(s.dir, 'post_tiktok'), 'utf8'), '0\n');
  } finally { s.done(); }
});
// ATO-231 follow-up (22 Dec 2026): 12 failed runs in 14 h, each "GET failed (network)" within 1 s of the start and a good
// run 60 s later. A GET whose fetch THROWS (network, time-out) gets one more try after 5 s; an answer (any http status,
// a bad body) never does.
/** A fetch that throws for the first `fails` GETs of /v1/switches and passes everything else to the real fetch. */
function flakyFetch(fails) {
  const calls = { get: 0 };
  const impl = async (url, opts) => {
    if (String(url).endsWith('/v1/switches') && (opts?.method ?? 'GET') === 'GET') {
      calls.get += 1;
      if (calls.get <= fails) throw new TypeError('fetch failed');
    }
    return fetch(url, opts);
  };
  return { impl, calls };
}
test('a GET that fails once on the network is tried again after 5 s, and the run is good', async () => {
  const s = setup(); const f = await fake(); const flaky = flakyFetch(1); const waits = [];
  try {
    const r = await runMirror({ env: s.env(f.base), ...quiet, fetchImpl: flaky.impl, sleep: async (ms) => { waits.push(ms); } });
    assert.equal(r.ok, true);
    assert.equal(flaky.calls.get, 2);
    assert.deepEqual(waits, [5000]);
    for (const k of SWITCH_KEYS) assert.equal(fs.readFileSync(path.join(s.dir, k), 'utf8'), `${ALL[k]}\n`, k);
    assert.equal(f.seen.filter((x) => x.method === 'POST').length, 1);
  } finally { await f.close(); s.done(); }
});
test('a GET that fails twice on the network keeps the files, posts nothing and is not a good run', async () => {
  const s = setup(); const f = await fake(); const flaky = flakyFetch(2); const waits = []; const lines = [];
  try {
    fs.mkdirSync(s.dir, { recursive: true });
    fs.writeFileSync(path.join(s.dir, 'post_tiktok'), '0\n');
    const r = await runMirror({ env: s.env(f.base), log: (l) => lines.push(l), fetchImpl: flaky.impl, sleep: async (ms) => { waits.push(ms); } });
    assert.equal(r.ok, false);
    assert.equal(flaky.calls.get, 2, 'two tries, not three');
    assert.deepEqual(waits, [5000]);
    assert.deepEqual(fs.readdirSync(s.dir), ['post_tiktok']);
    assert.equal(f.seen.length, 0, 'nothing reached the API');
    assert.equal(lines.at(-1), 'switch-mirror: GET failed (network); files kept');
  } finally { await f.close(); s.done(); }
});
test('an http error or a bad answer is not tried again', async () => {
  for (const get of [(send) => send(500, { ok: false }), (send) => send(401, { ok: false }), (send) => send(200, { ok: true, switches: ALL })]) {
    const s = setup(); const f = await fake({ get }); const waits = [];
    try {
      const r = await runMirror({ env: s.env(f.base), ...quiet, sleep: async (ms) => { waits.push(ms); } });
      assert.equal(r.ok, false);
      assert.equal(f.seen.filter((x) => x.method === 'GET').length, 1);
      assert.deepEqual(waits, []);
    } finally { await f.close(); s.done(); }
  }
});
test('the script exits 1 when both tries fail (real 5 s wait)', async () => {
  const s = setup(); const f = await fake(); const base = f.base; await f.close();
  try {
    const { spawnSync } = await import('node:child_process');
    const script = path.join(here, '..', 'switch-mirror.mjs');
    const t0 = Date.now();
    const out = spawnSync(process.execPath, [script], { env: { PATH: process.env.PATH, ...s.env(base) }, encoding: 'utf8', timeout: 40_000 });
    assert.equal(out.status, 1);
    assert.ok(Date.now() - t0 >= 4500, 'it waited before the second try');
    assert.match(out.stdout, /GET failed \(network\); one more try in 5 s/);
    assert.match(out.stdout, /GET failed \(network\); files kept/);
  } finally { s.done(); }
});
test('a missing or short token, or a missing API address, does nothing', async () => {
  const s = setup(); const f = await fake();
  try {
    for (const extra of [{ BONA_SWITCHES_TOKEN: '' }, { BONA_SWITCHES_TOKEN: 'short' }, { BONA_API_BASE: '' }, { BONA_API_BASE: 'http://api.example.test' }]) {
      const r = await runMirror({ env: s.env(f.base, extra), ...quiet });
      assert.equal(r.ok, false);
    }
    assert.equal(f.seen.length, 0);
    assert.equal(fs.existsSync(s.dir), false);
  } finally { await f.close(); s.done(); }
});
test('a failed write leaves every file as it was and removes its temp files', async () => {
  const s = setup(); const f = await fake();
  try {
    fs.mkdirSync(s.dir, { recursive: true });
    fs.writeFileSync(path.join(s.dir, 'post_instagram'), '0\n');
    fs.mkdirSync(path.join(s.dir, `.call_alert.tmp-${process.pid}`)); // a directory where the temp file goes: the write fails
    const r = await runMirror({ env: s.env(f.base), ...quiet });
    assert.equal(r.ok, false);
    assert.equal(fs.readFileSync(path.join(s.dir, 'post_instagram'), 'utf8'), '0\n');
    assert.equal(fs.existsSync(path.join(s.dir, 'call_alert')), false);
    assert.equal(f.seen.filter((x) => x.method === 'POST').length, 0);
  } finally { await f.close(); s.done(); }
});
test('a refused report keeps the files but is not a good run', async () => {
  const s = setup(); const f = await fake({ post: (send) => send(400, { ok: false }) });
  try {
    const pushed = [];
    const r = await runMirror({ env: s.env(f.base, { BONA_SWITCHES_KUMA_PUSH_URL: 'https://kuma.example.test/api/push/abc' }), fetchImpl: undefined, kuma: async (u) => { pushed.push(u); }, ...quiet });
    assert.equal(r.ok, false);
    assert.equal(fs.readFileSync(path.join(s.dir, 'post_facebook'), 'utf8'), '0\n');
    assert.equal(pushed.length, 0);
  } finally { await f.close(); s.done(); }
});
test('Kuma is pushed after a good run only, when a URL is set; a push failure never fails the run', async () => {
  const s = setup(); const f = await fake();
  try {
    const pushed = [];
    let r = await runMirror({ env: s.env(f.base), kuma: async (u) => { pushed.push(u); }, ...quiet });
    assert.equal(r.ok, true); assert.equal(pushed.length, 0); // no URL set
    r = await runMirror({ env: s.env(f.base, { BONA_SWITCHES_KUMA_PUSH_URL: 'https://kuma.example.test/api/push/abc' }), kuma: async (u) => { pushed.push(u); }, ...quiet });
    assert.equal(r.ok, true); assert.equal(pushed.length, 1);
    const u = new URL(pushed[0]);
    assert.equal(u.searchParams.get('status'), 'up');
    r = await runMirror({ env: s.env(f.base, { BONA_SWITCHES_KUMA_PUSH_URL: 'https://kuma.example.test/api/push/abc' }), kuma: async () => { throw new Error('net'); }, ...quiet });
    assert.equal(r.ok, true);
  } finally { await f.close(); s.done(); }
});
test('log lines carry no token, no URL and no switch values', async () => {
  const s = setup(); const f = await fake({ get: (send) => send(500, { ok: false }) });
  try {
    const lines = [];
    await runMirror({ env: s.env(f.base, { BONA_SWITCHES_KUMA_PUSH_URL: 'https://kuma.example.test/api/push/secretpath' }), log: (l) => lines.push(l) });
    const all = lines.join('\n');
    assert.ok(lines.length > 0);
    assert.doesNotMatch(all, new RegExp(TOKEN)); assert.doesNotMatch(all, /secretpath|127\.0\.0\.1/);
  } finally { await f.close(); s.done(); }
});
