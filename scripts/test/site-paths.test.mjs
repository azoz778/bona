// SITE_PATHS of scripts/ci/publish-guard.mjs = the paths filter of .forgejo/workflows/site.yml (22 Dec 2026): a push to
// main starts a site run only when it changes one of these files, and a run that waited while main moved on publishes
// only when the commits since change none of them (and every changed file is in NON_SITE_PATHS). A file the build
// reads that is missing here would leave the site stale until the daily 06:00 run, so this file checks the list against
// what the build really reads: the files it imports (followed from its entry points: astro.config.mjs, src/, and every
// `node scripts/...` step of site.yml) and the repo paths those files name. It also checks that the guard reads the
// patterns as Forgejo does, and that every file of the repo is in one of the two lists (no path is unknown today).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse as parseYaml } from 'yaml';
import { ROOT } from '../ci/validate-baseline.mjs';
import { SITE_PATHS, NON_SITE_PATHS, matchPath, classify } from '../ci/publish-guard.mjs';

const SITE = parseYaml(fs.readFileSync(path.join(ROOT, '.forgejo/workflows/site.yml'), 'utf8'));
const STEPS = SITE?.jobs?.site?.steps ?? [];
const TRACKED = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
const FORM_RE = /^(\*|[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*(\/\*\*)?)$/;
const CODE_RE = /\.(mjs|js|cjs|ts|astro)$/;
/** The one name the build takes from services/: BLOCKED_BROCHURES, a fixed list (the import is pinned below). */
const TOOLS = 'services/api/lib/tools.mjs';
const TOOLS_IMPORT = "import { BLOCKED_BROCHURES } from '../../services/api/lib/tools.mjs';";

/**
 * Forgejo's reading of a paths pattern (the GitHub syntax; forgejo runner act/pkg/workflowpattern, PatternToRegex), for
 * the three forms SITE_PATHS allows: `**` not followed by `/` is `.*`, `*` is `[^/]*`, every other character itself.
 */
function forgejoMatches(pattern, file) {
  const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  const re = `^${pattern.split('**').map((part) => part.split('*').map(esc).join('[^/]*')).join('.*')}$`;
  return new RegExp(re).test(file);
}

test('SITE_PATHS and NON_SITE_PATHS: only the three forms (`*`, <dir>/**, an exact path), each once, no entry in both', () => {
  for (const list of [SITE_PATHS, NON_SITE_PATHS]) {
    assert.ok(Object.isFrozen(list));
    assert.equal(new Set(list).size, list.length, 'each entry once');
    for (const p of list) {
      assert.match(p, FORM_RE, p);
      assert.ok(!p.includes('*') || p === '*' || (p.endsWith('/**') && p.indexOf('*') === p.length - 2), `${p}: a * only as * or a final /**`);
    }
  }
  for (const p of SITE_PATHS) assert.ok(!NON_SITE_PATHS.includes(p), p);
});

test('the guard reads each pattern as Forgejo does: every tracked file and a set of edge names', () => {
  const edge = ['package.json', '.gitignore', 'src', 'src/', 'srcx/a', 'src/a/b/c.astro', 'scripts/test/x.test.mjs', 'public/a b.txt',
    'services/api/lib/tools.mjs', 'services/api/lib/tools.mjsx', 'services/api/lib/toolsxmjs', 'services/api/lib/db.mjs',
    'marketing/page-meta.json', 'marketing/page-meta.jsonx', 'marketing/daily/a/b.json', 'marketing/dailyx/a',
    'services/intake/assets/fonts/a.ttf', 'services/intake/assets/fontsx', '.forgejo/workflows/site.yml', '.forgejo/workflows/ci.yml',
    '.github/workflows/deploy.yml', 'test/a.test.mjs', 'ops/systemd/x.service', 'docs/a.md', 'infra/x'];
  for (const file of [...TRACKED, ...edge]) {
    for (const list of [SITE_PATHS, NON_SITE_PATHS]) {
      const forgejo = list.find((p) => forgejoMatches(p, file)) ?? null;
      assert.equal(matchPath(list, file) !== null, forgejo !== null, `${file}: the guard and Forgejo agree (${forgejo})`);
    }
  }
});

test('every tracked file of the repo is in SITE_PATHS or NON_SITE_PATHS (the guard refuses an unknown path)', () => {
  assert.ok(TRACKED.length > 500, `git ls-files lists the repo (${TRACKED.length})`);
  const unknown = TRACKED.filter((f) => classify(f) === 'unknown');
  assert.deepEqual(unknown, [], 'a new top-level folder: put it in SITE_PATHS (and site.yml) if the build reads it, else in NON_SITE_PATHS');
  // What a merge of API code touches is not of the site: it starts no site run, and a waiting run publishes over it.
  for (const f of ['services/api/index.mjs', 'services/api/lib/db.mjs', 'services/api/lib/store.mjs', 'services/README.md',
    'services/intake/lib/commands.mjs', 'services/deploy/x.sh', 'docs/OWNER-RUNBOOK.md', 'ops/systemd/x.service', 'test/x.test.mjs',
    '.forgejo/workflows/ci.yml', '.github/workflows/deploy.yml', 'marketing/video/x.json']) assert.equal(classify(f), 'other', f);
  // What pc-deploy-watch expects live in build.json (paperclip-pilot ff-lite/deploy-watch.config.json, bona paths.deploy:
  // "*", "public/", "scripts/", "src/") is all of the site, so each such merge starts a run.
  for (const f of ['README.md', 'package.json', 'public/robots.txt', 'scripts/test/a.test.mjs', 'scripts/social/x.mjs', 'src/pages/index.astro']) {
    assert.equal(classify(f), 'site', f);
  }
});

/** The repo file an import specifier of `from` names, or null (a package, node:, a file that is not there). */
function resolveImport(from, spec) {
  const bare = spec.split('?')[0];
  let base;
  if (bare.startsWith('.')) base = path.resolve(path.dirname(path.join(ROOT, from)), bare);
  else if (bare.startsWith('/')) base = path.join(ROOT, bare);
  else return null;
  for (const c of ['', '.mjs', '.js', '.ts', '.json', '.astro', '/index.mjs', '/index.js', '/index.ts']) {
    if (fs.existsSync(base + c) && fs.statSync(base + c).isFile()) return path.relative(ROOT, base + c).split(path.sep).join('/');
  }
  return undefined;
}
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"\n]+)\1/g;
/** Code without its comment lines (comments name files they do not read). */
const codeOf = (text) => text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

/** Every repo file the build reaches by import from its entry points, without going into services/api/lib/tools.mjs. */
function closure() {
  const runs = STEPS.map((s) => s.run).filter(Boolean);
  const entries = ['astro.config.mjs', ...TRACKED.filter((f) => f.startsWith('src/'))];
  for (const run of runs) {
    const m = /^node (scripts\/[^\s]+\.mjs)(\s|$)/.exec(run);
    if (m) entries.push(m[1]);
  }
  const seen = new Set();
  const unresolved = [];
  const queue = [...entries];
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    if (!CODE_RE.test(f) || f === TOOLS) continue;
    const text = codeOf(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    for (const [, , spec] of text.matchAll(IMPORT_RE)) {
      const hit = resolveImport(f, spec);
      if (hit === undefined) unresolved.push(`${f} -> ${spec}`);
      else if (hit) queue.push(hit);
    }
  }
  return { files: [...seen].sort(), unresolved };
}

/** One node script of scripts/ with its arguments (and `|| true`), nothing chained after it (review round 1, Claude C3). */
const oneScript = (run) => /^node scripts\/[^\s]+\.mjs( [^&;|`$()<>]*?)?( \|\| true)?$/.test(run.replace(/\$\{\{ [a-z_.]+ \}\}/g, 'X'));

test('a step counts as one build script only when nothing is chained after it', () => {
  for (const ok of ['node scripts/og/gen-llms.mjs', 'node scripts/factsheets/build.mjs || true', 'node scripts/indexnow.mjs --dir dist || true',
    'node scripts/ci/write-build-json.mjs dist ${{ forgejo.sha }} ${{ forgejo.run_id }}']) assert.ok(oneScript(ok), ok);
  for (const bad of ['node scripts/x.mjs && node services/api/y.mjs', 'node scripts/x.mjs; cat docs/a.md', 'node scripts/x.mjs | tee ops/log',
    'node scripts/x.mjs $(cat ops/a)', 'node scripts/x.mjs || node services/y.mjs', 'node scripts/x.mjs > test/out', 'node services/x.mjs',
    'node scripts/x.mjs `cat ops/a`']) assert.equal(oneScript(bad), false, bad);
});

test('site.yml: every step is a build input followed below, or one of the known checks (ci.yml runs them on each pull request)', () => {
  // The checks read files that cannot change dist/: the unit tests (scripts/test/ is in SITE_PATHS anyway), the intake
  // tests, the tests of the built site (test/). npm ci reads package.json and package-lock.json (top level: `*`).
  const known = new Set(['npm ci', 'npm test', 'node --test services/intake/test/*.test.mjs', 'npm run build', 'npm run test:dist']);
  for (const s of STEPS) {
    if (s.uses) continue;
    assert.ok(known.has(s.run) || oneScript(s.run), `a step to sort: ${s.run}`);
  }
  for (const f of ['package.json', 'package-lock.json', 'astro.config.mjs', 'tsconfig.json']) assert.equal(classify(f), 'site', f);
});

test('every file the build imports is in SITE_PATHS (followed from astro.config.mjs, src/ and the node scripts of site.yml)', () => {
  const { files, unresolved } = closure();
  assert.ok(files.includes('scripts/factsheets/build.mjs') && files.includes('scripts/curate/rules.mjs'), 'the walk reaches the scripts');
  assert.deepEqual(unresolved, [], 'an import that names no file');
  const outside = files.filter((f) => classify(f) !== 'site');
  assert.deepEqual(outside, [], 'a file the build imports and SITE_PATHS (with site.yml) misses');
});

test(`the build takes only BLOCKED_BROCHURES from services/, by one import of ${TOOLS}, and it is a fixed list of names`, () => {
  const { files } = closure();
  const intoServices = [];
  for (const f of files.filter((x) => CODE_RE.test(x) && x !== TOOLS)) {
    const text = codeOf(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    for (const m of text.matchAll(IMPORT_RE)) {
      if (!resolveImport(f, m[2])?.startsWith('services/')) continue;
      const end = text.indexOf('\n', m.index);
      intoServices.push(`${f}: ${text.slice(text.lastIndexOf('\n', m.index) + 1, end < 0 ? text.length : end).trim()}`);
    }
  }
  assert.deepEqual(intoServices, [`scripts/factsheets/build.mjs: ${TOOLS_IMPORT}`]);
  // A change of the other modules of services/api/lib cannot change this value, so only tools.mjs is in SITE_PATHS.
  const tools = fs.readFileSync(path.join(ROOT, TOOLS), 'utf8');
  assert.match(tools, /^export const BLOCKED_BROCHURES = Object\.freeze\(\[(\s*'[A-Z0-9-]+',?)*\s*\]\);$/m);
  assert.equal((tools.match(/BLOCKED_BROCHURES\s*=/g) ?? []).length, 1, 'set once');
});

/** The top folders whose files are not of the site (NON_SITE_PATHS), as the walk looks for them in code. */
const OTHER_DIRS = '(?:services|marketing|ops|docs|test|\\.github|\\.forgejo)';
/**
 * The repo paths outside src/, public/ and scripts/ that a code file names, as the walk sees them: one string literal
 * ('marketing/x.json', '../../services/x'), a template literal after a root (`${ROOT}/marketing/x`), or the pieces of a
 * path.join / path.resolve call (path.join(ROOT, 'marketing', 'video', 'x.json'); review round 1, Codex C3 + Claude C3).
 * `${...}` inside a path reads as one name, x. Not seen: a path built in a variable first, a dynamic import(variable),
 * CSS (@import, url(): global.css imports only tailwindcss). Returns [{ lit, file }].
 */
function namedPaths(text, from) {
  const out = [];
  const add = (lit, p) => out.push({ lit, file: p.replace(/\$\{[^}]*\}/g, 'x') });
  const rel = (lit) => path.relative(ROOT, path.resolve(path.dirname(path.join(ROOT, from)), lit)).split(path.sep).join('/');
  for (const [, , lit] of text.matchAll(new RegExp(`(['"\`])((?:\\.\\./)*${OTHER_DIRS}/[^'"\`\\s]*)\\1`, 'g'))) {
    add(lit, lit.startsWith('../') ? rel(lit) : lit);
  }
  for (const [, lit] of text.matchAll(new RegExp(`\\$\\{[^}]+\\}/(${OTHER_DIRS}/[^\`'"\\s]*)`, 'g'))) add(lit, lit);
  for (const [call, args] of text.matchAll(/\b(?:path\.)?(?:join|resolve)\(([^()]*)\)/g)) {
    const parts = [...args.matchAll(/(['"`])([^'"`]*)\1/g)].map((m) => m[2]);
    const at = parts.findIndex((x) => new RegExp(`^(?:\\.\\./)*${OTHER_DIRS}(/|$)`).test(x));
    if (at >= 0) {
      const joined = parts.slice(at).join('/').replace(/\/+/g, '/');
      add(call, joined.startsWith('../') ? rel(joined) : joined);
    }
  }
  return out;
}
const inSite = (file) => classify(file) === 'site' || classify(`${file.replace(/\/$/, '')}/x`) === 'site';

test('the path walk sees the three ways code names a path (one literal, a template after a root, path.join pieces)', () => {
  const seen = (code) => namedPaths(code, 'scripts/social/lib/x.mjs').map((n) => n.file);
  assert.deepEqual(seen("fs.readFileSync(path.join(root, 'marketing', 'video', 'policy.json'))"), ['marketing/video/policy.json']);
  assert.deepEqual(seen("read(join(ROOT, 'services', `api/${name}.json`))"), ['services/api/x.json']);
  assert.deepEqual(seen('fs.readFileSync(`${ROOT}/marketing/video/policy.json`)'), ['marketing/video/policy.json']);
  assert.deepEqual(seen("const P = '../../../marketing/video/a.json';"), ['marketing/video/a.json']);
  assert.deepEqual(seen("path.join(here, 'src', 'data')"), [], 'a site folder is not reported');
  for (const f of ['marketing/video/policy.json', 'services/api/x.json']) assert.equal(inSite(f), false, `${f} would fail the test below`);
});

test('every repo path outside src/, public/ and scripts/ that the imported files name is in SITE_PATHS', () => {
  // The reads by path, not by import: the fonts of the fact sheets, the review register and the daily pack in
  // marketing/daily/, the page texts of the llms files (marketing/page-meta.json).
  const named = [];
  // publish-guard.mjs only lists the patterns (NON_SITE_PATHS names .forgejo/**, docs/**, ...): it reads no repo file.
  for (const f of closure().files.filter((x) => CODE_RE.test(x) && x !== TOOLS && x !== 'scripts/ci/publish-guard.mjs')) {
    for (const { lit, file } of namedPaths(codeOf(fs.readFileSync(path.join(ROOT, f), 'utf8')), f)) {
      named.push(file);
      assert.ok(inSite(file), `${f} names ${lit} (${file}): not in SITE_PATHS`);
    }
  }
  for (const want of ['services/intake/assets/fonts', 'marketing/daily/property-reviews.json', 'marketing/page-meta.json', 'marketing/daily/manifest.json']) {
    assert.ok(named.includes(want), `the walk finds ${want}`);
  }
});
