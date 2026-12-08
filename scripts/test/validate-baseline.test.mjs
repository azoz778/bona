// The one local validation command (scripts/ci/validate-baseline.mjs) and the offline smoke it runs
// (scripts/ci/smoke-paths.mjs). Nothing here spawns a real step: the runner takes a fake `run`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, STEPS, parseArgs, plan, preflight, describe, childEnv, main, MIN_NODE_MAJOR } from '../ci/validate-baseline.mjs';
import { guardFetch, createReport, smokeIntake, smokeWebsite, fakeRetell } from '../ci/smoke-paths.mjs';

const CI_YML = fs.readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');

test('STEPS: unique ids, a boundary on each, and every command CI runs is in the list', () => {
  const ids = STEPS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const s of STEPS) {
    assert.ok(['website', 'concierge', 'intake', 'repo', 'concierge+intake'].includes(s.scope), `${s.id}: scope ${s.scope}`);
    const cmd = s.cmd();
    assert.ok(Array.isArray(cmd) && cmd.length >= 2, `${s.id}: a command`);
  }
  // The runner mirrors ci.yml; a step added there and not here would pass locally and fail on the PR.
  for (const needle of ['scripts/curate/validate.mjs', 'scripts/og/gen-llms.mjs', 'services/intake/test', 'services/api/test', "python3 -m unittest discover -s scripts/ci -p 'test_*.py'", 'npm run build', 'npm run test:dist']) {
    assert.ok(CI_YML.includes(needle), `ci.yml still runs ${needle}`);
  }
  assert.ok(STEPS.some((s) => s.id === 'listings'));
  assert.ok(STEPS.some((s) => s.id === 'llms'));
  assert.ok(STEPS.some((s) => s.id === 'build' && s.build));
  assert.ok(STEPS.some((s) => s.id === 'dist-tests' && s.build));
  assert.ok(STEPS.some((s) => s.needs === 'python3'));
});

test('STEPS: the test globs expand to the suites that exist today', () => {
  const files = (id) => STEPS.find((s) => s.id === id).cmd().filter((a) => a.endsWith('.test.mjs'));
  assert.ok(files('site-scripts').length >= 20);
  assert.ok(files('intake-tests').length >= 20);
  assert.ok(files('api-tests').length >= 50);
  assert.ok(files('dist-tests').length >= 5);
  assert.ok(files('site-scripts').includes(path.join('scripts', 'test', 'validate-baseline.test.mjs')), 'this file runs in the baseline too');
  assert.ok(STEPS.find((s) => s.id === 'api-tests').cmd().includes('--test-concurrency=4'), 'bounded parallelism, as in ci.yml');
});

test('parseArgs: --quick, --list, --only; unknown options and unknown step ids are errors', () => {
  assert.deepEqual(parseArgs([]), { quick: false, list: false, only: null });
  assert.equal(parseArgs(['--quick']).quick, true);
  assert.equal(parseArgs(['--list']).list, true);
  assert.deepEqual(parseArgs(['--only', 'smoke,api-tests']).only, ['smoke', 'api-tests']);
  assert.throws(() => parseArgs(['--only', 'nope']), /unknown: nope/);
  assert.throws(() => parseArgs(['--only']), /--only takes/);
  assert.throws(() => parseArgs(['--fast']), /unknown option --fast/);
});

test('plan: the full run is every step in CI order; --quick drops the build and what reads dist/; --only keeps order', () => {
  assert.deepEqual(plan().map((s) => s.id), STEPS.map((s) => s.id));
  const quick = plan({ quick: true }).map((s) => s.id);
  assert.ok(!quick.includes('build') && !quick.includes('dist-tests') && !quick.includes('smoke-dist'));
  assert.ok(quick.includes('smoke') && quick.includes('api-tests') && quick.includes('intake-tests') && quick.includes('listings'));
  assert.deepEqual(plan({ only: ['smoke', 'site-scripts'] }).map((s) => s.id), ['site-scripts', 'smoke']);
  // --only wins over --quick: asking for the build by name runs it.
  assert.deepEqual(plan({ quick: true, only: ['build'] }).map((s) => s.id), ['build']);
});

test('preflight: Node below 24, a missing npm ci and a missing python3 each get one plain sentence', () => {
  assert.deepEqual(preflight({ nodeVersion: `v${MIN_NODE_MAJOR}.0.0`, hasNodeModules: true, hasPython: true }), []);
  const old = preflight({ nodeVersion: 'v22.12.0', hasNodeModules: true, hasPython: true });
  assert.equal(old.length, 1);
  assert.match(old[0], /Node v22\.12\.0 is too old/);
  const noDeps = preflight({ nodeVersion: 'v24.19.0', hasNodeModules: false, hasPython: true });
  assert.match(noDeps[0], /npm ci/);
  const noPy = preflight({ nodeVersion: 'v24.19.0', hasNodeModules: true, hasPython: false });
  assert.match(noPy[0], /python3/);
  // No python3 is fine when no selected step needs it.
  assert.deepEqual(preflight({ nodeVersion: 'v24.19.0', hasNodeModules: true, hasPython: false, steps: plan({ only: ['smoke'] }) }), []);
});

test('describe: one numbered line per step with its id and boundary', () => {
  const lines = describe(plan({ quick: true })).split('\n');
  assert.equal(lines.length, plan({ quick: true }).length);
  assert.match(lines[0], /^ 1\. site-scripts\s+\[website\]/);
});

test('main: --list prints the plan and runs nothing; a failing step stops the run with its id and exit 1', async () => {
  const out = [];
  const err = [];
  const ran = [];
  const io = { out: (s) => out.push(s), err: (s) => err.push(s) };
  const ok = (cmd, args, opts) => { ran.push([cmd, args, opts]); return { status: 0 }; };

  assert.equal(await main(['--list'], { run: ok, ...io }), 0);
  assert.equal(ran.length, 0);
  assert.match(out.join('\n'), /smoke-dist/);

  assert.equal(await main(['--bogus'], { run: ok, ...io }), 2);
  assert.match(err.at(-1), /unknown option/);

  // A fake run: the second step fails.
  ran.length = 0;
  let n = 0;
  const flaky = (cmd, args, opts) => { ran.push([cmd, args, opts]); n += 1; return n === 2 ? { status: 1 } : { status: 0 }; };
  const code = await main(['--only', 'smoke,listings,llms'], { run: flaky, ...io });
  assert.equal(code, 1);
  assert.equal(ran.length, 2, 'stops at the first failure');
  assert.equal(ran[0][1].at(-1), 'scripts/curate/validate.mjs');
  assert.match(err.at(-2), /FAIL llms/);
  assert.match(err.at(-1), /--only llms/);
  // Children never see the eval flag or a BONA_* knob from the developer's shell.
  const env = ran[0][2].env;
  assert.equal(env.BONA_BRAIN_EVAL, undefined);
  assert.ok(Object.keys(env).every((k) => !k.startsWith('BONA_')));
  assert.equal(ran[0][2].stdio, 'inherit');
  // ...and run in a home of the runner's own, not the caller's; it is gone once main returns.
  assert.notEqual(env.HOME, process.env.HOME);
  assert.equal(env.USERPROFILE, env.HOME);
  assert.ok(!fs.existsSync(env.HOME), 'the temporary home is deleted at the end');

  ran.length = 0;
  assert.equal(await main(['--only', 'smoke'], { run: ok, ...io }), 0);
  assert.match(out.at(-1), /PASS: 1 step\(s\)/);
});

test('childEnv: drops the live knobs and points HOME and USERPROFILE at the given directory', () => {
  const env = childEnv({ PATH: '/bin', HOME: '/home/dev', USERPROFILE: 'C:\\\\dev', BONA_BRAIN_EVAL: '1', BONA_CLAUDE_MODEL: 'x', TERM: 'xterm' }, '/tmp/h');
  assert.deepEqual(env, { PATH: '/bin', TERM: 'xterm', HOME: '/tmp/h', USERPROFILE: '/tmp/h' });
});

test('main: a secret file in the caller\'s home cannot reach a step (Codex review of PR #114)', async (t) => {
  // The caller's PC has ~/.secrets/bona-services.env with a knob the intake tests assert on. Through the
  // runner, the intake's own loader must not see it; straight from that home, it does (so the probe is real).
  const callerHome = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-validate-caller-'));
  t.after(() => fs.rmSync(callerHome, { recursive: true, force: true }));
  fs.mkdirSync(path.join(callerHome, '.secrets'));
  fs.writeFileSync(path.join(callerHome, '.secrets', 'bona-services.env'), 'BONA_CLAUDE_FALLBACK_MODEL=opus\n');
  const parentEnv = { ...process.env, HOME: callerHome, USERPROFILE: callerHome, BONA_CLAUDE_FALLBACK_MODEL: 'opus' };

  let childHome = null;
  let hadSecrets = null;
  const capture = (cmd, args, opts) => {
    childHome = opts.env.HOME;
    hadSecrets = fs.existsSync(path.join(childHome, '.secrets'));
    return { status: 0 };
  };
  assert.equal(await main(['--only', 'intake-tests'], { run: capture, out: () => {}, err: () => {}, parentEnv }), 0);
  assert.ok(childHome && childHome !== callerHome, 'the step ran in a home of its own');
  assert.equal(hadSecrets, false, 'that home had no .secrets while the step ran');
  assert.ok(!fs.existsSync(childHome), 'and it is deleted afterwards');

  // The same probe the failing intake test makes, run as a child with each environment.
  const probe = (env) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e',
      "import { loadConfig } from './services/intake/lib/env.mjs'; process.stdout.write(loadConfig().claudeFallbackModel);"],
    { cwd: ROOT, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-validate-home-'));
  t.after(() => fs.rmSync(emptyHome, { recursive: true, force: true }));
  assert.equal(probe(parentEnv), 'opus', 'the planted file is effective when a child inherits the caller\'s home');
  assert.equal(probe(childEnv(parentEnv, emptyHome)), 'sonnet', 'and not through the runner\'s env');
});

test('smoke: guardFetch lets the loopback through and refuses every other host', async () => {
  const seen = [];
  const f = guardFetch(async (input) => { seen.push(String(input)); return { ok: true }; });
  await f('http://127.0.0.1:4120/health');
  await f('http://localhost:4321/');
  assert.equal(seen.length, 2);
  assert.throws(() => f('https://api.retellai.com/v2/create-chat'), /refused network call to api\.retellai\.com/);
  assert.throws(() => f('https://api.openai.com/v1/responses'), /refused/);
  assert.throws(() => f(new Request('https://wa-api.azoz.uk/x')), /refused/);
  assert.throws(() => f(new URL('https://graph.facebook.com/v20.0/events')), /refused network call to graph\.facebook\.com/);
  await f(new URL('http://[::1]:4120/health'));
  assert.equal(seen.length, 3);
});

test('smoke: createReport counts failures and prints one line per check', () => {
  const lines = [];
  const r = createReport((s) => lines.push(s));
  assert.equal(r.check('a', true, 'why'), true);
  assert.equal(r.check('b', false), false);
  assert.equal(r.failed, 1);
  assert.deepEqual(lines, ['ok   a — why', 'FAIL b']);
});

test('smoke: the intake checks pass against the real parsers and rules, without a secret file', async () => {
  const r = createReport(() => {});
  await smokeIntake(r);
  assert.ok(r.results.length >= 6);
  assert.equal(r.failed, 0, JSON.stringify(r.results.filter((x) => !x.ok)));
});

test('smoke: fakeRetell is shaped like the real client and never opens a call', async () => {
  const retell = fakeRetell('BONA-001');
  const chat = await retell.createChat({ agent_id: 'agent_chat' });
  assert.match(chat.chat_id, /^chat_/);
  const turn = await retell.createChatCompletion({ content: 'hi' });
  assert.ok(turn.messages.some((m) => m.role === 'agent'));
  await assert.rejects(retell.createWebCall({}), /no web calls/);
});

test('smoke: the website checks read dist/ and say which page is missing', () => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-smoke-dist-'));
  const listings = path.join(dist, 'listings.json');
  fs.writeFileSync(listings, JSON.stringify([
    { id: 'BONA-900', slug: 'sold-one', status: 'sold' },
    { id: 'BONA-901', slug: 'live-one', status: 'available' },
  ]));
  const chatOff = path.join(dist, 'site-off.json');
  const chatOn = path.join(dist, 'site-on.json');
  fs.writeFileSync(chatOff, JSON.stringify({ concierge: { enabled: false } }));
  fs.writeFileSync(chatOn, JSON.stringify({ concierge: { apiBase: 'https://api.example' } }));
  const write = (rel, html) => { fs.mkdirSync(path.join(dist, rel), { recursive: true }); fs.writeFileSync(path.join(dist, rel, 'index.html'), html); };
  const page = '<html><a href="https://wa.me/966576267694" data-cta="float_whatsapp">WhatsApp</a><link rel="alternate" hreflang="en"><link rel="alternate" hreflang="ar">BONA-901</html>';
  write('', page);
  write('ar', page);
  write('properties', page);
  write('ar/properties', page);
  write('properties/live-one', page);
  write('ar/properties/live-one', page);
  try {
    const good = createReport(() => {});
    smokeWebsite(good, dist, listings, chatOff);
    assert.equal(good.failed, 0, JSON.stringify(good.results.filter((x) => !x.ok)));
    assert.ok(good.results.some((x) => /BONA-901 is built in EN and AR/.test(x.name)), 'the first live listing, not the sold one');
    assert.ok(good.results.some((x) => /no Dana mount/.test(x.name)), 'the chat switch off expects no mount');

    // The same pages with the chat switched on must carry Dana's mount; a page without one fails.
    const onNoMount = createReport(() => {});
    smokeWebsite(onNoMount, dist, listings, chatOn);
    assert.ok(onNoMount.results.some((x) => !x.ok && /Dana's mount/.test(x.name)));
    write('', page.replace('</html>', '<aside class="concierge" data-concierge data-config="{}"></aside></html>'));
    const onMount = createReport(() => {});
    smokeWebsite(onMount, dist, listings, chatOn);
    assert.equal(onMount.failed, 0, JSON.stringify(onMount.results.filter((x) => !x.ok)));
    write('', page);

    fs.rmSync(path.join(dist, 'ar', 'properties', 'live-one'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'index.html'), '<html>no cta</html>');
    const bad = createReport(() => {});
    smokeWebsite(bad, dist, listings, chatOff);
    const failed = bad.results.filter((x) => !x.ok).map((x) => x.name);
    assert.ok(failed.some((n) => /built in EN and AR/.test(n)));
    assert.ok(failed.some((n) => /home page carries the WhatsApp CTA/.test(n)));

    const none = createReport(() => {});
    smokeWebsite(none, path.join(dist, 'missing'), listings, chatOff);
    assert.equal(none.results.length, 1);
    assert.match(none.results[0].name, /npm run build/);
  } finally {
    fs.rmSync(dist, { recursive: true, force: true });
  }
});
