// .forgejo/workflows/site.yml: the website build on our own CI, and the publish of the built files to the branch
// gh-pages on OUR Git server, from where the copy job on the main PC takes it to GitHub (DESIGN D4, owner 16 Dec 2026:
// "our own CI builds the site"; DESIGN-v5, owner 17 Dec 2026: "Copy job"). This file pins what the review checked. The
// build is the build job of .github/workflows/deploy.yml, step for step (plus one step of its own since 22 Dec 2026: a
// pinned Chrome for Testing for the fact sheets, CHROME_STEP); the publish steps run only for main and never
// for a pull request; the job token, IndexNow and Kuma appear only in the steps that need them; no GitHub credential
// at all; nothing is forced and nothing carries on past a failure. Read with the `yaml` parser
// (a line reader missed YAML spellings, see validate-baseline.test.mjs) and, for the words that must not appear at all,
// as text without its comment lines (comments may name what they forbid, as in sync-listings.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { ROOT } from '../ci/validate-baseline.mjs';
import { PUBLISH_RUNS, SITE_PATHS } from '../ci/publish-guard.mjs';
import { APEX_MAX_MS, SHADOW_MAX_MS } from '../ci/verify-live.mjs';
import { STEP_MAX_MS as FACTSHEETS_MAX_MS } from '../factsheets/build.mjs';
import { STEP_MAX_MS as CHROME_MAX_MS } from '../ci/chrome-for-testing.mjs';

const FILE = '.forgejo/workflows/site.yml';
const TEXT = fs.readFileSync(path.join(ROOT, FILE), 'utf8');
const CODE = TEXT.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const DOC = parseYaml(TEXT);
const CI = parseYaml(fs.readFileSync(path.join(ROOT, '.forgejo/workflows/ci.yml'), 'utf8'));
const DEPLOY = parseYaml(fs.readFileSync(path.join(ROOT, '.github/workflows/deploy.yml'), 'utf8'));
const STEPS = DOC?.jobs?.site?.steps ?? [];

// Exactly four runs publish: a push or a run by hand on refs/heads/main, and the daily schedule on main or
// refs/heads/main. Forgejo 15 gives a scheduled run the default branch's short name (services/actions/notifier_helper.go
// handleSchedules stores `Ref: input.Repo.DefaultBranch`; services/actions/context.go passes run.Ref on as forgejo.ref);
// Forgejo 16 and later store the full ref (`Ref: input.Ref.String()`). Both count for the schedule, so the daily 06:00
// rebuild keeps publishing after a server upgrade; the short name counts for that event only. Any other event (a future
// trigger) does not publish. Forgejo compares strings here without regard to case, so publish-guard.mjs checks the same
// four pairs case-sensitively (PUBLISH_RUNS). The same text on all 6 lines.
const PUBLISH = "(((forgejo.event_name == 'push' || forgejo.event_name == 'workflow_dispatch' || forgejo.event_name == 'schedule') && forgejo.ref == 'refs/heads/main') || (forgejo.event_name == 'schedule' && forgejo.ref == 'main'))";
const APEX = `${PUBLISH} && vars.BONA_SITE_MODE == 'apex'`;
const at = (pred) => STEPS.findIndex(pred);

/**
 * The value of an if made only of forgejo.event_name, forgejo.ref, string literals, ==, !=, &&, || and parentheses,
 * for one event and ref. Both sides lower-cased: the runner compares strings without regard to case
 * (forgejo-runner act/exprparser/interpreter.go).
 */
function evalIf(expr, event, ref) {
  const rest = expr.replace(/forgejo\.event_name|forgejo\.ref|'[a-z_/]*'|==|!=|&&|\|\||[()\s]/g, '');
  assert.equal(rest, '', `the if holds only the event, the ref, literals and operators: ${expr}`);
  const js = expr.replace(/forgejo\.event_name/g, 'e').replace(/forgejo\.ref/g, 'r').replace(/!=/g, '!==').replace(/([^!])==/g, '$1===');
  return new Function('e', 'r', `return ${js};`)(String(event).toLowerCase(), String(ref).toLowerCase());
}
const runIs = (cmd) => (s) => s.run === cmd;
const text = (s) => JSON.stringify(s);

/**
 * The one step site.yml has that deploy.yml has not (22 Dec 2026): a pinned Chrome for Testing for the fact sheets,
 * because the runner image has none (scripts/ci/chrome-for-testing.mjs). Exactly this name and run, nothing else.
 */
const CHROME_STEP = { name: 'Chrome for Testing for the fact sheets (pinned, non-fatal)', run: 'node scripts/ci/chrome-for-testing.mjs || true' };
const FACTSHEETS_RUN = 'node scripts/factsheets/build.mjs || true';

/** Where the job runs and its own token: what publish-pages-branch.mjs and verify-live.mjs check and use (pages-git.mjs). */
const JOB_ENV = { FORGEJO_SERVER_URL: '${{ forgejo.server_url }}', FORGEJO_REPOSITORY: '${{ forgejo.repository }}', FORGEJO_TOKEN: '${{ forgejo.token }}' };
/** The steps after the build, in order, with what each must be exactly. */
const AFTER_BUILD = [
  { run: 'node scripts/ci/write-build-json.mjs dist ${{ forgejo.sha }} ${{ forgejo.run_id }}' },
  { run: 'node scripts/ci/check-dist.mjs dist' },
  {
    if: PUBLISH, run: 'node scripts/ci/publish-guard.mjs ${{ forgejo.sha }}',
    env: {
      FORGEJO_SERVER_URL: '${{ forgejo.server_url }}', FORGEJO_REPOSITORY: '${{ forgejo.repository }}', FORGEJO_TOKEN: '${{ forgejo.token }}',
      FORGEJO_EVENT_NAME: '${{ forgejo.event_name }}', FORGEJO_REF: '${{ forgejo.ref }}',
    },
  },
  {
    id: 'publish', if: PUBLISH, run: 'node scripts/ci/publish-pages-branch.mjs dist ${{ forgejo.event_name }} ${{ forgejo.run_id }}',
    env: JOB_ENV,
  },
  {
    if: PUBLISH, run: 'node scripts/ci/verify-live.mjs dist',
    env: { ...JOB_ENV, BONA_SITE_MODE: '${{ vars.BONA_SITE_MODE }}', BONA_SITE_PUSHED_COMMIT: '${{ steps.publish.outputs.commit }}' },
  },
  { if: APEX, run: 'node scripts/indexnow.mjs --dir dist || true' },
  {
    if: APEX, run: 'node scripts/ci/kuma-push.mjs up ${{ forgejo.sha }} ${{ forgejo.run_id }}',
    env: { BONA_SITE_KUMA_PUSH_URL: '${{ secrets.BONA_SITE_KUMA_PUSH_URL }}' },
  },
  {
    if: `failure() && ${APEX}`, run: 'node scripts/ci/kuma-push.mjs down ${{ forgejo.sha }} ${{ forgejo.run_id }}',
    env: { BONA_SITE_KUMA_PUSH_URL: '${{ secrets.BONA_SITE_KUMA_PUSH_URL }}' },
  },
];

test(`${FILE}: only the keys this test knows (a new key may change what runs)`, () => {
  assert.deepEqual(Object.keys(DOC).sort(), ['jobs', 'name', 'on', 'permissions']);
  // Forgejo 15 ignores it; write, because the publish pushes gh-pages of this repo with the job token (a Forgejo that
  // honours the block must not turn the publish red).
  assert.deepEqual(DOC.permissions, { contents: 'write' });
  assert.deepEqual(Object.keys(DOC.jobs), ['site'], 'one job');
  assert.deepEqual(Object.keys(DOC.jobs.site).sort(), ['runs-on', 'steps', 'timeout-minutes']);
  for (const [i, s] of STEPS.entries()) {
    for (const k of Object.keys(s)) assert.ok(['name', 'id', 'if', 'env', 'run', 'uses', 'with'].includes(k), `step ${i + 1}: key ${k}`);
    assert.ok(('run' in s) !== ('uses' in s), `step ${i + 1}: exactly one of run and uses`);
  }
});

test(`${FILE}: a push to main that changes a file of the site (paths = SITE_PATHS of publish-guard.mjs), daily at 03:00 UTC (06:00 Riyadh), and by hand; never a pull request`, () => {
  assert.deepEqual(Object.keys(DOC.on).sort(), ['push', 'schedule', 'workflow_dispatch']);
  // 22 Dec 2026: the paths filter is the guard's list, entry for entry, so that a run starts for exactly the pushes
  // whose later run the guard would refuse for a site change (scripts/test/site-paths.test.mjs checks the list).
  assert.deepEqual(DOC.on.push, { branches: ['main'], paths: [...SITE_PATHS] }, 'branches: [main] and the paths of the guard: no paths-ignore, no tags');
  assert.deepEqual(DOC.on.schedule, [{ cron: '0 3 * * *' }], 'no timezone key: Forgejo reads the cron as UTC');
  assert.ok(DOC.on.workflow_dispatch === null || Object.keys(DOC.on.workflow_dispatch).length === 0, 'no inputs');
  assert.doesNotMatch(CODE, /pull_request_target|paths-ignore|branches-ignore/);
  assert.equal((CODE.match(/\bpaths:/g) ?? []).length, 1, 'one paths key, on the push trigger');
});

test(`${FILE}: lane ci, 81 minutes, the checkout and Node of ci.yml unchanged (full history, no stored credentials)`, () => {
  assert.equal(DOC.jobs.site['runs-on'], 'ci');
  // The build (16 to 20 minutes) + the Chrome for the fact sheets (scripts/ci/chrome-for-testing.mjs STEP_MAX_MS, 6
  // minutes at most: its hard stop) + the fact sheets (scripts/factsheets/build.mjs STEP_MAX_MS, 11 minutes at most: the
  // step's hard stop) + the longest verify (apex: 20 minutes, verify-live.mjs APEX_MAX_MS) + 20 to spare = 77, so 81: the
  // verify's own timeout (red, Kuma down) comes before the job limit (cancelled, no Kuma step).
  assert.equal(DOC.jobs.site['timeout-minutes'], 81);
  assert.equal(CHROME_MAX_MS, 6 * 60_000);
  assert.equal(FACTSHEETS_MAX_MS, 11 * 60_000);
  assert.ok(DOC.jobs.site['timeout-minutes'] >= 20 + CHROME_MAX_MS / 60_000 + FACTSHEETS_MAX_MS / 60_000
    + Math.max(APEX_MAX_MS, SHADOW_MAX_MS) / 60_000 + 20,
    'room for the build, the Chrome, the fact sheets and the longest verify, with 20 minutes to spare');
  const ciUses = CI.jobs.ci.steps.filter((s) => s.uses);
  const uses = STEPS.filter((s) => s.uses);
  assert.deepEqual(uses.map((s) => s.uses), ciUses.map((s) => s.uses), 'the same two actions, pinned to the same commits');
  for (const u of uses) assert.match(u.uses, /^https:\/\/github\.com\/actions\/(checkout|setup-node)@[0-9a-f]{40}$/);
  assert.deepEqual(STEPS[0].with, { 'fetch-depth': 0, 'persist-credentials': false });
  assert.deepEqual(STEPS[1].with, ciUses[1].with);
  assert.equal(STEPS[1].with['node-version'], 24);
});

test(`${FILE}: the build is the build job of deploy.yml, the same commands in the same order, the sync fatal`, () => {
  const want = DEPLOY.jobs.build.steps.filter((s) => s.run).map((s) => s.run);
  // 22 Dec 2026 (PR-5): the fact sheets after the build, non-fatal by `|| true` (the script exits 0 by itself as well).
  assert.deepEqual(want, ['npm ci', 'npm test', 'node --test services/intake/test/*.test.mjs', 'node scripts/sync-listings.mjs',
    'node scripts/curate/validate.mjs', 'node scripts/og/gen-llms.mjs', 'npm run build', FACTSHEETS_RUN,
    'npm run test:dist'], 'deploy.yml as read on 22 Dec 2026');
  // The one step deploy.yml has not (22 Dec 2026): the pinned Chrome, once, directly before the fact sheets, exactly its
  // name and run (no env, no if, no id), non-fatal by `|| true` (the script exits 0 by itself as well).
  assert.ok(!want.includes(CHROME_STEP.run), 'deploy.yml stays as it is');
  const chrome = STEPS.filter((s) => String(s.run ?? '').includes('chrome-for-testing'));
  assert.equal(chrome.length, 1, 'one Chrome step');
  assert.deepEqual(chrome[0], CHROME_STEP, 'exactly its name and run: no env, no if, no id, no with');
  const at0 = STEPS.indexOf(chrome[0]);
  assert.equal(STEPS[at0 + 1]?.run, FACTSHEETS_RUN, 'directly before the fact sheets');
  assert.ok(at0 > at(runIs('npm run build')), 'after the build');
  const runs = STEPS.filter((s) => s.run && s !== chrome[0]).map((s) => s.run);
  assert.deepEqual(runs.slice(0, want.length), want, 'without that one step, the commands of deploy.yml in its order');
  const sync = at(runIs('node scripts/sync-listings.mjs'));
  assert.ok(sync > 0, 'the TK sync runs, and its step is exactly that command: no || and no ; true');
  for (const s of STEPS.slice(0, at(runIs('npm run test:dist')) + 1)) assert.equal(s.if, undefined, `${text(s)}: no if on a build step`);
  assert.doesNotMatch(CODE, /continue-on-error/);
  assert.doesNotMatch(CODE, /configure-pages|upload-pages-artifact|deploy-pages/, 'nothing of the GitHub Pages actions');
});

test(`${FILE}: after the build: build.json, check-dist, then the publish steps, each exactly as reviewed, in this order`, () => {
  const first = at(runIs('npm run test:dist')) + 1;
  const after = STEPS.slice(first);
  assert.equal(after.length, AFTER_BUILD.length, `the steps after the build: ${after.map((s) => s.run).join(' | ')}`);
  for (const [i, want] of AFTER_BUILD.entries()) {
    const got = after[i];
    assert.equal(got.run, want.run, `step ${first + i + 1}`);
    assert.equal(got.if, want.if, `${want.run}: if`);
    assert.deepEqual(got.env, want.env, `${want.run}: env`);
    assert.equal(got.id, want.id, `${want.run}: id`);
  }
  assert.equal(STEPS.at(-1).run, AFTER_BUILD.at(-1).run, 'Kuma down is the last step');
});

test(`${FILE}: the publish if is true for exactly the four runs of publish-guard.mjs, and false for every other event`, () => {
  const guard = STEPS.find((s) => String(s.run ?? '').includes('publish-guard.mjs'));
  assert.equal(guard.if, PUBLISH);
  assert.deepEqual(PUBLISH_RUNS.map((p) => [...p]), [
    ['push', 'refs/heads/main'], ['workflow_dispatch', 'refs/heads/main'],
    ['schedule', 'main'], ['schedule', 'refs/heads/main'], // Forgejo 15, Forgejo 16 and later
  ]);
  for (const [event, ref] of PUBLISH_RUNS) assert.equal(evalIf(guard.if, event, ref), true, `${event} ${ref}`);
  for (const [event, ref] of [
    ['push', 'main'], ['workflow_dispatch', 'main'], ['push', 'refs/heads/dev'], ['schedule', 'refs/heads/dev'],
    ['workflow_dispatch', 'refs/tags/main'], ['schedule', 'refs/tags/main'], ['schedule', 'dev'], ['pull_request', 'refs/heads/main'],
    ['pull_request_target', 'refs/heads/main'], ['release', 'refs/heads/main'], ['create', 'refs/heads/main'],
    ['workflow_run', 'refs/heads/main'], ['issue_comment', 'refs/heads/main'], ['', 'refs/heads/main'],
  ]) assert.equal(evalIf(guard.if, event, ref), false, `${event} ${ref}`);
  // What the if cannot tell apart (case), the guard refuses: a branch Main passes here.
  assert.equal(evalIf(guard.if, 'workflow_dispatch', 'refs/heads/Main'), true);
});

test(`${FILE}: the word secrets only in the two Kuma steps, each with exactly its one secret in env`, () => {
  const ALLOWED = [
    ['node scripts/ci/kuma-push.mjs up ', { BONA_SITE_KUMA_PUSH_URL: '${{ secrets.BONA_SITE_KUMA_PUSH_URL }}' }],
    ['node scripts/ci/kuma-push.mjs down ', { BONA_SITE_KUMA_PUSH_URL: '${{ secrets.BONA_SITE_KUMA_PUSH_URL }}' }],
  ];
  let seen = 0;
  for (const [i, s] of STEPS.entries()) {
    const allowed = ALLOWED.find(([run]) => String(s.run ?? '').startsWith(run));
    const { env, ...rest } = s;
    if (allowed) {
      seen += 1;
      assert.deepEqual(env, allowed[1], `${s.run}: env`);
      assert.doesNotMatch(text(rest), /\bsecrets\b/i, `${s.run}: secrets only in its env`);
    } else {
      assert.doesNotMatch(text(s), /\bsecrets\b/i, `step ${i + 1} (${s.name ?? s.run ?? s.uses}): no secrets at all, not toJSON(secrets) either`);
    }
  }
  assert.equal(seen, 2);
  assert.equal((CODE.match(/\bsecrets\b/gi) ?? []).length, 2, 'nowhere else in the file (job, workflow)');
});

test(`${FILE}: no GitHub credential at all (DESIGN-v5 D5-2): no deploy key, no ssh, no GitHub push address`, () => {
  assert.doesNotMatch(CODE, /BONA_SITE_DEPLOY_KEY|DEPLOY_KEY|known.hosts|GIT_SSH|\bssh\b|git@github\.com|publish-github/i);
  // The only github.com addresses in the file are the two pinned actions (read, not written).
  const hub = CODE.match(/[^\s'"]*github\.com[^\s'"]*/g) ?? [];
  assert.deepEqual(hub.map((u) => u.replace(/@[0-9a-f]{40}$/, '')), ['https://github.com/actions/checkout', 'https://github.com/actions/setup-node']);
});

test(`${FILE}: every step that names the job token, a secret, the publish, IndexNow or Kuma runs only for main, never for a pull request`, () => {
  const sensitive = /secrets\.|forgejo\.token|FORGEJO_TOKEN|BONA_SITE_KUMA|publish-guard|publish-pages-branch|verify-live|indexnow|kuma-push|bona-site-publish/i;
  const allowed = [PUBLISH, APEX, `failure() && ${APEX}`];
  const hits = STEPS.filter((s) => sensitive.test(text(s)));
  assert.equal(hits.length, 6);
  for (const s of hits) assert.ok(allowed.includes(s.if), `${s.run}: if is ${s.if}`);
  // The job token goes into the env of the guard, the publish and the verify only (the runner adds it to every step
  // anyway: Forgejo 15); the Kuma URL into the two Kuma steps only; no token or secret in a run line.
  assert.deepEqual(STEPS.filter((s) => text(s).includes('forgejo.token')).map((s) => s.run.split(' ')[1]),
    ['scripts/ci/publish-guard.mjs', 'scripts/ci/publish-pages-branch.mjs', 'scripts/ci/verify-live.mjs']);
  for (const s of STEPS.filter((x) => text(x).includes('forgejo.token'))) assert.equal(s.env.FORGEJO_TOKEN, '${{ forgejo.token }}');
  assert.equal((CODE.match(/forgejo\.token/g) ?? []).length, 3);
  assert.equal(STEPS.filter((s) => text(s.env ?? {}).includes('secrets.BONA_SITE_KUMA_PUSH_URL')).length, 2);
  assert.equal((CODE.match(/secrets\./g) ?? []).length, 2);
  for (const s of STEPS) assert.doesNotMatch(String(s.run ?? ''), /secrets\.|forgejo\.token|FORGEJO_TOKEN/, 'no token or secret in a command line');
  assert.doesNotMatch(CODE, /bona-site-publish|RUNNER_TEMP/, 'no clean-up step: the script removes its clone, and it holds no secret');
  assert.match(CODE, /\n {6}- name: [^\n]+\n {8}id: publish\n/, 'the publish step has the id that verify-live reads');
});

test(`${FILE}: nothing forced, nothing echoed, no test-only setting`, () => {
  assert.doesNotMatch(CODE, /--force|force-with-lease|\s-f\s|\+refs\/|\+HEAD|--mirror/);
  assert.doesNotMatch(CODE, /set -x|set -o xtrace|printenv|\benv\s*$/m, 'nothing prints the environment');
  assert.doesNotMatch(CODE, /BONA_SITE_TEST_/, 'the tests\' address overrides never reach the workflow');
  assert.doesNotMatch(CODE, /\bjob\.env|^env:|^ {4}env:/m, 'no env for the whole workflow or job');
});

test('check order: check-dist < guard < publish < verify < IndexNow < Kuma', () => {
  const idx = ['check-dist.mjs', 'publish-guard.mjs', 'publish-pages-branch.mjs', 'verify-live.mjs', 'indexnow.mjs', 'kuma-push.mjs up']
    .map((n) => at((s) => String(s.run ?? '').includes(n)));
  for (const [i, n] of idx.entries()) assert.ok(n > 0, `step ${i} present`);
  assert.deepEqual([...idx].sort((a, b) => a - b), idx);
});

test('.forgejo/workflows/ci.yml runs check-dist right after test:dist, so a pull request fails before the merge', () => {
  const runs = CI.jobs.ci.steps.filter((s) => s.run).map((s) => s.run);
  const dist = runs.indexOf('npm run test:dist');
  assert.ok(dist > 0, 'ci.yml builds and tests dist');
  assert.equal(runs[dist + 1], 'node scripts/ci/check-dist.mjs dist');
});
