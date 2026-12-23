// The one local validation command (scripts/ci/validate-baseline.mjs) and the offline smoke it runs
// (scripts/ci/smoke-paths.mjs). Nothing here spawns a real step: the runner takes a fake `run`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, CI_FILE, STEPS, parseArgs, plan, preflight, describe, childEnv, homeBase, uvCacheDir, main, MIN_NODE_MAJOR } from '../ci/validate-baseline.mjs';
import { parse as parseYaml } from 'yaml';
import { assertNotRam } from '../social/lib/video-approval.mjs';
import { guardFetch, createReport, smokeIntake, smokeWebsite, fakeRetell, toolResult } from '../ci/smoke-paths.mjs';

// The PR check, on our own Git server since 10 Dec 2026 (#130). `.github/workflows/ci.yml` is still in the tree
// but gets no pull requests, so it is not what a PR has to pass.
const CI_YML = fs.readFileSync(path.join(ROOT, CI_FILE), 'utf8');

// The CI commands that set the job up and check nothing, each with why the laptop run does without it.
const CI_SETUP = [
  [/^npm ci$/, 'the dependencies: installed once by hand, the preflight asks for them'],
  [/^git -c user\.name=ci -c user\.email=ci@localhost merge --no-edit "origin\/\$GITHUB_BASE_REF"$/, 'CI tests the PR merged into main; the laptop run tests the checkout as it is'],
  [/^useradd -m tester && chown -R tester \.$/, 'the CI job is root, so the bona-api suite runs as a normal user; on a laptop the caller is one'],
  [/^chown -R root \.$/, 'gives the checkout back to the job after that suite'],
];
// The PR-only checks the laptop run does not have, each with why. They check something, so they are not setup lines.
const CI_PR_ONLY = [
  [/^bash \.forgejo\/security-checks\.sh "origin\/\$GITHUB_BASE_REF"$/, 'secrets in the PR commits and vulnerabilities the PR adds: needs the PR base branch and api.osv.dev (network); by hand: SECURITY_CHECKS_USE_PATH=1 bash .forgejo/security-checks.sh origin/main'],
];
// The one wrapper a check may carry in CI: the bona-api suite as the user `tester` (the job is root). Nothing else
// may stand in front of a step's command, so `echo <cmd>` or `npm run lint && <cmd>` is not that step.
// Only on the bona-api suite, the one CI runs that way.
const CI_WRAPPER = 'runuser -u tester -- env PATH="$PATH" HOME=/home/tester ';
const WRAPPED = new Set(['api-tests']);
// The actions the PR check may use: the checkout and Node, from GitHub's own actions org, pinned to a commit.
// A new action is a new check until shown otherwise.
const CI_ACTIONS = [/^https:\/\/github\.com\/actions\/checkout@[0-9a-f]{40}$/, /^https:\/\/github\.com\/actions\/setup-node@[0-9a-f]{40}$/];
const stepFor = (line) => STEPS.filter((s) => s.ci && (line === s.ci || (WRAPPED.has(s.id) && line === CI_WRAPPER + s.ci)));

// The keys the PR check may use. Any other (env, defaults, shell, working-directory, if, continue-on-error, a
// container or a matrix) changes what or how CI runs with no STEPS line to compare, so the test refuses it.
const CI_TOP_KEYS = new Set(['name', 'on', 'permissions', 'jobs']);
const CI_JOB_KEYS = new Set(['runs-on', 'timeout-minutes', 'steps']);
const CI_STEP_KEYS = new Set(['name', 'run', 'uses', 'with']);

/**
 * The PR check as YAML reads it (the `yaml` package, installed with astro): every command its steps run, one per
 * line of each `run` value exactly as the shell gets it, and every key or action this test does not know. A
 * hand-written line reader missed a YAML spelling in three review rounds (Codex r1-r3: a prefix, a quoted key, a
 * flow mapping, a folded block, an explicit `? run` key, a blank line inside a plain value); a parser has none.
 */
function ciRead(yml) {
  const commands = [];
  const problems = [];
  const doc = parseYaml(yml);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { commands, problems: ['the file is not a YAML mapping'] };
  const unknownKeys = (where, obj, allowed) => {
    for (const k of Object.keys(obj)) if (!allowed.has(k)) problems.push(`${where}: key ${k}`);
  };
  unknownKeys('top level', doc, CI_TOP_KEYS);
  for (const [id, job] of Object.entries(doc.jobs ?? {})) {
    if (!job || typeof job !== 'object' || !Array.isArray(job.steps)) { problems.push(`job ${id}: no steps list`); continue; }
    unknownKeys(`job ${id}`, job, CI_JOB_KEYS);
    for (const [n, step] of job.steps.entries()) {
      const where = `job ${id}, step ${n + 1}`;
      if (!step || typeof step !== 'object' || Array.isArray(step)) { problems.push(`${where}: not a mapping`); continue; }
      unknownKeys(where, step, CI_STEP_KEYS);
      if (('run' in step) === ('uses' in step)) problems.push(`${where}: needs exactly one of run and uses`);
      if ('uses' in step && !CI_ACTIONS.some((re) => re.test(String(step.uses)))) problems.push(`${where}: uses ${step.uses}`);
      if ('run' in step) {
        if (typeof step.run !== 'string') problems.push(`${where}: run is not text`);
        // Only the blanks bash drops too, space and tab: String.trim() would also take a no-break space (YAML's
        // `\_`, Codex r4) or a CR (Codex r5), which bash keeps in a word, so `npm run build\_` would read as
        // `npm run build`. The parser has already turned CRLF line ends into \n.
        else commands.push(...step.run.split('\n').map((l) => l.replace(/^[ \t]+|[ \t]+$/g, '')).filter(Boolean));
      }
    }
  }
  return { commands, problems };
}
/** A step's command as CI would write it: its test files folded back into the glob, quotes as CI has them. */
const asWritten = (s) => {
  const cmd = s.cmd();
  const files = cmd.filter((a) => a.endsWith('.test.mjs'));
  const rest = cmd.filter((a) => !a.endsWith('.test.mjs')).map((a) => (a === 'npm.cmd' ? 'npm' : a));
  return (files.length ? [...rest, `${path.dirname(files[0]).split(path.sep).join('/')}/*.test.mjs`] : rest).join(' ');
};

test('STEPS: unique ids, a boundary on each', () => {
  const ids = STEPS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const s of STEPS) {
    assert.ok(['website', 'concierge', 'intake', 'repo', 'concierge+intake'].includes(s.scope), `${s.id}: scope ${s.scope}`);
    const cmd = s.cmd();
    assert.ok(Array.isArray(cmd) && cmd.length >= 2, `${s.id}: a command`);
    assert.ok(typeof s.ci === 'string' || s.ci === null, `${s.id}: ci is the CI command it stands for, or null`);
  }
  assert.ok(STEPS.some((s) => s.id === 'build' && s.build));
  assert.ok(STEPS.some((s) => s.id === 'dist-tests' && s.build));
  assert.ok(STEPS.some((s) => s.needs === 'python3'));
  assert.deepEqual(STEPS.filter((s) => s.ci === null).map((s) => s.id), ['smoke', 'smoke-dist'], 'only the smoke is this runner\'s own');
});

test(`STEPS follow ${CI_FILE}: every command it runs is a step or a known setup line, in the same order`, () => {
  const { commands: runs, problems } = ciRead(CI_YML);
  assert.ok(runs.length >= 10, `read the commands of ${CI_FILE}: ${JSON.stringify(runs)}`);
  // A key or an action this test does not know may change what CI runs: add it here once it is understood.
  assert.deepEqual(problems, [], `${CI_FILE}: ${problems.join('; ')}`);
  const matched = [];
  for (const line of runs) {
    if (CI_SETUP.some(([re]) => re.test(line)) || CI_PR_ONLY.some(([re]) => re.test(line))) continue;
    const steps = stepFor(line);
    // A check added to the PR check and not here would pass on the laptop and fail on the PR.
    assert.equal(steps.length, 1, `${CI_FILE} runs \`${line}\`: add it to STEPS (scripts/ci/validate-baseline.mjs) or, if it checks nothing, to CI_SETUP here`);
    matched.push(steps[0].id);
  }
  // A step whose command left the PR check would keep the laptop run stricter than CI, or point at nothing.
  assert.deepEqual(matched, STEPS.filter((s) => s.ci).map((s) => s.id), 'every ci step is in the PR check, once, in CI order');
  // Each setup pattern still matches a line, so a renamed one cannot hide a new check.
  for (const [re, why] of [...CI_SETUP, ...CI_PR_ONLY]) assert.ok(runs.some((l) => re.test(l)), `setup line gone from ${CI_FILE}: ${re} (${why})`);
  // `ci` is what the step runs, not a label: the runner's command, written as CI writes it, is the CI command
  // (through the npm script for `npm test` and `npm run test:dist`; the runner expands the globs itself, so
  // they work without a shell glob).
  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts;
  const npmRun = { 'npm test': scripts.test, 'npm run test:dist': scripts['test:dist'] };
  // CI goes through npm for these two, so npm would also run their pre/post scripts; the runner calls node
  // directly and would skip them (Claude r4). There are none; a new one belongs in STEPS too.
  for (const hook of ['pretest', 'posttest', 'pretest:dist', 'posttest:dist']) {
    assert.equal(scripts[hook], undefined, `package.json has a ${hook} script: CI runs it through npm, npm run validate does not`);
  }
  for (const s of STEPS.filter((x) => x.ci)) {
    assert.equal(asWritten(s), (npmRun[s.ci] ?? s.ci).replace(/'/g, ''), `${s.id}: its command is not the CI command ${s.ci}`);
  }
  assert.equal(scripts.build, 'astro build');
});

test('ciRead reads the file as YAML does; a check hidden in a known command, a new key or a new action is caught', () => {
  const sha = 'a'.repeat(40);
  const yml = [
    'name: ci',
    'on: { pull_request: { branches: [main] } }',
    'jobs:',
    '  ci:',
    '    runs-on: ci',
    '    steps:',
    `      - uses: https://github.com/actions/checkout@${sha}`,
    '        with: { fetch-depth: 0 }',
    '      - run: npm ci # deps',
    "      - 'run': npm test",
    '      - { run: npm run build }',
    '      - ? run',
    '        : npm run test:dist',
    '      - "r\\u0075n": node scripts/curate/validate.mjs',
    '      - run: >-',
    '          npm run',
    '',
    '          lint',
    '      - run: npm run',
    '',
    '          build',
    '      - run: |',
    '          a one',
    '          b two',
    '      - run: "npm run build\\_"',
    '      - run: "node scripts/og/gen-llms.mjs\\n\\rnpm run build"',
    '      - run: x',
    '        env: { NODE_OPTIONS: --import ./x.mjs }',
    `      - uses: https://example.com/actions/checkout@${sha}`,
  ].join('\r\n');
  const { commands, problems } = ciRead(yml);
  // Every spelling of the key is read (Codex r2, r3), and a blank line keeps its newline: `npm run` / `build`.
  assert.deepEqual(commands, ['npm ci', 'npm test', 'npm run build', 'npm run test:dist', 'node scripts/curate/validate.mjs',
    'npm run', 'lint', 'npm run', 'build', 'a one', 'b two', 'npm run build\u00a0', 'node scripts/og/gen-llms.mjs', '\rnpm run build', 'x']);
  // A no-break space or a CR that bash keeps is kept too, so it is not the build step (Codex r4, r5).
  assert.deepEqual(stepFor('npm run build\u00a0'), []);
  assert.deepEqual(stepFor('\rnpm run build'), []);
  assert.deepEqual(stepFor('npm run'), []);
  assert.deepEqual(stepFor('build'), []);
  assert.ok(problems.some((p) => /step 12: key env$/.test(p)), problems.join('; '));
  assert.ok(problems.some((p) => /step 13: uses https:\/\/example\.com\//.test(p)), 'only github.com/actions');
  assert.equal(problems.length, 2, problems.join('; '));
  assert.deepEqual(ciRead('jobs:\n  ci:\n    env: { A: 1 }\n    steps: []\n').problems, ['job ci: key env']);
  assert.deepEqual(ciRead('defaults: { run: { shell: python } }\njobs: {}\n').problems, ['top level: key defaults']);
  assert.deepEqual(ciRead('jobs:\n  ci:\n    steps:\n      - name: nothing\n').problems, ['job ci, step 1: needs exactly one of run and uses']);

  const api = 'node --test --test-concurrency=4 services/api/test/*.test.mjs';
  assert.deepEqual(stepFor(`runuser -u tester -- env PATH="$PATH" HOME=/home/tester ${api}`).map((s) => s.id), ['api-tests']);
  assert.deepEqual(stepFor(api).map((s) => s.id), ['api-tests']);
  // Found by Codex r1: a prefix used to pass, so a new check could ride on a known command.
  assert.deepEqual(stepFor(`echo ${api}`), []);
  assert.deepEqual(stepFor('npm run lint && npm run build'), []);
  assert.deepEqual(stepFor('npx astro check; npm run build'), []);
  assert.deepEqual(stepFor('npm test --watch'), [], 'a changed command is not the step any more');
  assert.deepEqual(stepFor('runuser -u root -- npm test'), [], 'only the tester wrapper');
  assert.deepEqual(stepFor(`${CI_WRAPPER}npm test`), [], 'and only on the bona-api suite');
});

test('STEPS: the test globs expand to the suites that exist today', () => {
  const files = (id) => STEPS.find((s) => s.id === id).cmd().filter((a) => a.endsWith('.test.mjs'));
  assert.ok(files('site-scripts').length >= 20);
  assert.ok(files('intake-tests').length >= 20);
  assert.ok(files('api-tests').length >= 50);
  assert.ok(files('dist-tests').length >= 5);
  assert.ok(files('site-scripts').includes(path.join('scripts', 'test', 'validate-baseline.test.mjs')), 'this file runs in the baseline too');
  assert.ok(STEPS.find((s) => s.id === 'api-tests').cmd().includes('--test-concurrency=4'), `bounded parallelism, as in ${CI_FILE}`);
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
  // ...and it is not in RAM: the video tests write under $HOME/.cache and refuse /tmp (assertNotRam).
  assert.equal(path.dirname(env.HOME), homeBase());
  assert.doesNotThrow(() => assertNotRam(env.HOME));

  ran.length = 0;
  assert.equal(await main(['--only', 'smoke'], { run: ok, ...io }), 0);
  assert.match(out.at(-1), /PASS: 1 step\(s\)/);
});

test('childEnv: drops the live knobs and points HOME and USERPROFILE at the given directory', () => {
  const env = childEnv({ PATH: '/bin', HOME: '/home/dev', USERPROFILE: 'C:\\\\dev', BONA_BRAIN_EVAL: '1', BONA_CLAUDE_MODEL: 'x', TERM: 'xterm' }, '/tmp/h');
  assert.deepEqual(env, { PATH: '/bin', TERM: 'xterm', HOME: '/tmp/h', USERPROFILE: '/tmp/h' });
});

test('childEnv keeps uv on the caller\'s package cache, so a run neither downloads the wheels again nor fails offline (Claude r1)', () => {
  const base = { PATH: '/bin', HOME: '/home/dev' };
  assert.equal(childEnv(base, '/h', '/home/dev/.cache/uv').UV_CACHE_DIR, '/home/dev/.cache/uv');
  assert.equal(childEnv({ ...base, UV_CACHE_DIR: '/mine' }, '/h', '/other').UV_CACHE_DIR, '/mine', 'the caller\'s own setting wins');
  assert.equal(childEnv(base, '/h', null).UV_CACHE_DIR, undefined, 'no uv, no variable');
  assert.equal(uvCacheDir({ UV_CACHE_DIR: '/set' }), '/set');
  assert.equal(uvCacheDir({ PATH: '/nonexistent' }), null, 'uv not on PATH');
});

test('main: a step killed by a signal says so, and the home is still deleted', async () => {
  const err = [];
  let home = null;
  const killed = (cmd, args, opts) => { home = opts.env.HOME; return { status: null, signal: 'SIGKILL' }; };
  assert.equal(await main(['--only', 'smoke'], { run: killed, out: () => {}, err: (x) => err.push(x), uvCache: null }), 1);
  assert.match(err.join('\n'), /FAIL smoke after \d+s \(killed by SIGKILL\)/);
  assert.ok(home && !fs.existsSync(home));
});

test('smoke: toolResult reads the double-encoded tool body; a failed or empty search is no result (Codex r1)', () => {
  const body = (o) => JSON.stringify(JSON.stringify(o));
  assert.deepEqual(toolResult(body({ count: 2, results: [{ id: 'A' }, { id: 'B' }], note: 'n' })), { error: null, count: 2, results: [{ id: 'A' }, { id: 'B' }] });
  const failed = toolResult(body({ error: 'tool_failed', note: 'a person can help' }));
  assert.equal(failed.error, 'tool_failed');
  assert.equal(failed.count, 0);
  assert.equal(toolResult(body({ count: 0, results: [] })).count, 0);
  assert.equal(toolResult('not json').error, 'unreadable');
  assert.equal(toolResult('"\\"x\\""').error, 'unreadable', 'a string that is not an object');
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
