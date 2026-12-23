#!/usr/bin/env node
/**
 * The one local validation command (docs/validation-baseline.md): every deterministic check the deploy
 * and the PR check run, in one go, on a clean checkout, with no live account, no production data and no
 * secret file. It is the same list as the PR check, `.forgejo/workflows/ci.yml` (on our own Git server since
 * 10 Dec 2026, #130; `.github/workflows/ci.yml` gets no pull requests any more), plus the offline smoke of one
 * path per boundary (scripts/ci/smoke-paths.mjs), minus the PR-only security checks (.forgejo/security-checks.sh:
 * they need the network and the PR's base branch; see CI_PR_ONLY in scripts/test/validate-baseline.test.mjs).
 *
 *   npm run validate              # everything, about 4-6 minutes: tests, rules, build, dist tests, smoke
 *   npm run validate -- --quick   # no build: the test suites, the rules and the in-process smoke (about 2 min)
 *   npm run validate -- --list    # print the steps and exit 0 without running anything
 *   npm run validate -- --only api-tests,smoke
 *
 * Exit 0 when every step passed; 1 at the first failing step (its output is left on the terminal); 2 for a
 * usage error or a failed preflight (Node too old, `npm ci` not run, python3 missing).
 *
 * What it never does: `npm ci` (the one network step, done once by hand), the TK listings sync
 * (`npm run sync`: network, edits listings.json), the brain eval against a provider, anything on the VPS.
 *
 * Every step runs with HOME pointed at an empty directory of the runner's own (deleted at the end), so the
 * services' env loaders (services/intake/lib/env.mjs, services/api/lib/env.mjs) find no ~/.secrets/*.env even on
 * the developer's own PC, and the BONA_* knobs of the caller's shell are dropped (see childEnv for what is kept).
 * That directory is under ~/.cache, not os.tmpdir(): /tmp is RAM on the dev PC, and the video tests refuse to
 * write there (scripts/social/lib/video-approval.mjs assertNotRam; they work under $HOME/.cache).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MIN_NODE_MAJOR = 24;
/** The PR check this runner mirrors (scripts/test/validate-baseline.test.mjs holds the two in step). */
export const CI_FILE = '.forgejo/workflows/ci.yml';

const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const testFiles = (dir) => fs.globSync(path.join(ROOT, dir, '*.test.mjs')).sort().map((f) => path.relative(ROOT, f));

/**
 * The steps, in CI order. `scope` names the boundary a step exercises; `build: true` marks the steps
 * `--quick` leaves out (the Astro build and everything that reads dist/).
 * `cmd` is a function so the test globs are expanded at run time, never at import.
 * `ci` is the command of CI_FILE the step stands for (its `run:` line, or that line's end); `null` marks the
 * two smoke steps, which only this runner has. `npm test` and `npm run test:dist` are the package.json
 * scripts `node --test scripts/test/*.test.mjs` and `node --test test/*.test.mjs`: the same globs as `cmd`.
 */
export const STEPS = [
  { id: 'site-scripts', scope: 'website', title: 'Site scripts and social publishers (scripts/test)', cmd: () => ['node', '--test', ...testFiles('scripts/test')], ci: 'npm test' },
  { id: 'intake-tests', scope: 'intake', title: 'WhatsApp intake unit tests (services/intake/test)', cmd: () => ['node', '--test', ...testFiles('services/intake/test')], ci: 'node --test services/intake/test/*.test.mjs' },
  { id: 'api-tests', scope: 'concierge', title: 'Concierge API unit tests (services/api/test)', cmd: () => ['node', '--test', '--test-concurrency=4', ...testFiles('services/api/test')], ci: 'node --test --test-concurrency=4 services/api/test/*.test.mjs' },
  { id: 'review-gate', scope: 'repo', title: 'Two-model review gate tests (scripts/ci)', cmd: () => ['python3', '-m', 'unittest', 'discover', '-s', 'scripts/ci', '-p', 'test_*.py', '-v'], needs: 'python3', ci: "python3 -m unittest discover -s scripts/ci -p 'test_*.py' -v" },
  { id: 'listings', scope: 'website', title: 'listings.json against LISTING-SCHEMA.md (scripts/curate/validate.mjs)', cmd: () => ['node', 'scripts/curate/validate.mjs'], ci: 'node scripts/curate/validate.mjs' },
  { id: 'llms', scope: 'website', title: 'llms.txt generation (scripts/og/gen-llms.mjs)', cmd: () => ['node', 'scripts/og/gen-llms.mjs'], ci: 'node scripts/og/gen-llms.mjs' },
  { id: 'factsheets', scope: 'website', title: 'Fact sheets, dry run: the HTML of every sheet, no Chrome (scripts/factsheets/build.mjs --dry-run)', cmd: () => ['node', 'scripts/factsheets/build.mjs', '--dry-run'], ci: 'node scripts/factsheets/build.mjs --dry-run' },
  { id: 'smoke', scope: 'concierge+intake', title: 'Offline smoke: concierge HTTP routes and intake parsers (scripts/ci/smoke-paths.mjs)', cmd: () => ['node', 'scripts/ci/smoke-paths.mjs'], ci: null },
  { id: 'build', scope: 'website', title: 'Astro build (npm run build)', cmd: () => [NPM, 'run', 'build'], build: true, ci: 'npm run build' },
  { id: 'dist-tests', scope: 'website', title: 'Built-site tests (test/*.test.mjs on dist/)', cmd: () => ['node', '--test', ...testFiles('test')], build: true, ci: 'npm run test:dist' },
  { id: 'check-dist', scope: 'website', title: 'The check before a publish: W009 files, file and site sizes, git names, CNAME (scripts/ci/check-dist.mjs)', cmd: () => ['node', 'scripts/ci/check-dist.mjs', 'dist'], build: true, ci: 'node scripts/ci/check-dist.mjs dist' },
  { id: 'smoke-dist', scope: 'website', title: 'Offline smoke: the built pages (scripts/ci/smoke-paths.mjs --dist)', cmd: () => ['node', 'scripts/ci/smoke-paths.mjs', '--dist'], build: true, ci: null },
];

export function parseArgs(argv) {
  const opts = { quick: false, list: false, only: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--quick') opts.quick = true;
    else if (a === '--list') opts.list = true;
    else if (a === '--only') {
      const ids = (argv[i + 1] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const known = new Set(STEPS.map((s) => s.id));
      const bad = ids.filter((id) => !known.has(id));
      if (!ids.length || bad.length) throw new Error(`--only takes step ids from: ${[...known].join(', ')}${bad.length ? ` (unknown: ${bad.join(', ')})` : ''}`);
      opts.only = ids;
      i += 1;
    } else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`unknown option ${a} (--quick, --list, --only <ids>)`);
  }
  return opts;
}

/** The steps a run will execute, in order. */
export function plan({ quick = false, only = null } = {}) {
  return STEPS.filter((s) => (only ? only.includes(s.id) : !(quick && s.build)));
}

/**
 * What must be true before the first step runs. Pure: every fact comes in as an argument so a test can
 * exercise each message. Returns the list of problems (empty = go).
 */
export function preflight({ nodeVersion = process.version, hasNodeModules = fs.existsSync(path.join(ROOT, 'node_modules', 'astro')), hasPython = true, steps = STEPS } = {}) {
  const problems = [];
  const major = Number(/^v(\d+)/.exec(nodeVersion)?.[1] ?? 0);
  if (major < MIN_NODE_MAJOR) problems.push(`Node ${nodeVersion} is too old: the intake needs Node ${MIN_NODE_MAJOR}+ (services/package.json engines); CI runs ${MIN_NODE_MAJOR}.`);
  if (!hasNodeModules) problems.push('node_modules/ is missing: run `npm ci` once (the only step that needs the network), then run this again.');
  if (!hasPython && steps.some((s) => s.needs === 'python3')) problems.push('python3 is not on PATH: the review-gate step needs it (`--only` the other steps to skip it).');
  return problems;
}

function hasPython3() {
  return spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0;
}

export function describe(steps) {
  return steps.map((s, i) => `${String(i + 1).padStart(2)}. ${s.id.padEnd(13)} [${s.scope}] ${s.title}`).join('\n');
}

/** Where the runner makes that empty home: the caller's ~/.cache (never /tmp, see the header). */
export function homeBase(realHome = os.homedir()) {
  return path.join(realHome, '.cache');
}

/**
 * The environment every child gets: the caller's, minus anything that would turn a live path on (the brain
 * eval flag, the BONA_* knobs a developer's shell may carry), and with HOME (USERPROFILE on Windows: both are
 * what `os.homedir()` reads) pointed at `home`, an empty directory of the runner's own. The services read
 * their secret files from `~/.secrets`, so an empty home is what makes the run independent of the caller's
 * real one: a `~/.secrets/bona-services.env` on this PC changes the intake's configured models, and a test
 * that passed or failed because of it would say nothing about the checkout. Other variables of the caller's
 * shell are kept as they are (PATH, the locale, uv's own settings, and anything else it exports).
 */
export function childEnv(parentEnv, home, uvCache = null) {
  const env = Object.fromEntries(Object.entries(parentEnv).filter(([k]) => k !== 'BONA_BRAIN_EVAL' && !k.startsWith('BONA_')));
  env.HOME = home;
  env.USERPROFILE = home;
  // uv keeps its cache under HOME: without this every run would fetch the intake's pinned wheels again, and an
  // offline run would fail instead of skipping. The cache holds packages only, never a secret.
  if (uvCache && !env.UV_CACHE_DIR) env.UV_CACHE_DIR = uvCache;
  return env;
}

/** The caller's uv cache, asked of uv itself with the caller's environment; null when uv is not there. */
export function uvCacheDir(parentEnv = process.env) {
  if (parentEnv.UV_CACHE_DIR) return parentEnv.UV_CACHE_DIR;
  const r = spawnSync('uv', ['cache', 'dir'], { env: parentEnv, encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

export async function main(argv = process.argv.slice(2), { run = spawnSync, out = console.log, err = console.error, parentEnv = process.env, uvCache } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    err(e.message);
    return 2;
  }
  if (opts.help) {
    out('node scripts/ci/validate-baseline.mjs [--quick] [--list] [--only <id,...>]\n\n' + describe(STEPS));
    return 0;
  }
  const steps = plan(opts);
  if (opts.list) {
    out(describe(steps));
    return 0;
  }
  const problems = preflight({ hasPython: hasPython3(), steps });
  if (problems.length) {
    for (const p of problems) err(`preflight: ${p}`);
    return 2;
  }
  const started = Date.now();
  // An empty home of the runner's own, for every child (see childEnv); removed however the run ends.
  fs.mkdirSync(homeBase(), { recursive: true });
  const home = fs.mkdtempSync(path.join(homeBase(), 'bona-validate-home-'));
  const env = childEnv(parentEnv, home, uvCache === undefined ? uvCacheDir(parentEnv) : uvCache);
  out(`HOME for every step: ${home} (empty; no ~/.secrets is readable; deleted at the end)`);
  try {
    for (const [i, step] of steps.entries()) {
      const cmd = step.cmd();
      out(`\n[${i + 1}/${steps.length}] ${step.id}: ${step.title}\n$ ${cmd.join(' ').replace(/(\S+\.test\.mjs\s*){3,}/, (m) => `${m.trim().split(/\s+/).length} test files`)}`);
      const t = Date.now();
      const res = run(cmd[0], cmd.slice(1), { cwd: ROOT, stdio: 'inherit', env });
      const secs = ((Date.now() - t) / 1000).toFixed(0);
      if (res.error || res.status !== 0) {
        err(`\nFAIL ${step.id} after ${secs}s${res.error ? `: ${res.error.message}` : res.signal ? ` (killed by ${res.signal})` : ` (exit ${res.status})`}`);
        err(`Re-run just this step: npm run validate -- --only ${step.id}`);
        return 1;
      }
      out(`ok ${step.id} (${secs}s)`);
    }
    out(`\nPASS: ${steps.length} step(s) in ${((Date.now() - started) / 1000).toFixed(0)}s — ${opts.quick ? 'quick baseline (no build)' : 'full baseline'}`);
    return 0;
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
