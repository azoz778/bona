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
// four pairs case-sensitively (PUBLISH_RUNS). The same text on all 7 lines (the step plan and the 6 publish steps).
const PUBLISH = "(((forgejo.event_name == 'push' || forgejo.event_name == 'workflow_dispatch' || forgejo.event_name == 'schedule') && forgejo.ref == 'refs/heads/main') || (forgejo.event_name == 'schedule' && forgejo.ref == 'main'))";
/**
 * 23 Dec 2026 (ATO-434): the step plan (scripts/ci/site-plan.mjs) runs first and says which commit this run builds (its
 * output sha: the newest main) and whether there is anything to build at all (build=yes, or build=no when gh-pages shows
 * the newest main already); every step after it runs only on build=yes. The same text on every build step; the publish
 * steps have it before PUBLISH. The build.json and the guard take the output sha.
 */
const BUILD = "steps.plan.outputs.build == 'yes'";
const PLAN_SHA = '${{ steps.plan.outputs.sha }}';
const BUILD_PUBLISH = `${BUILD} && ${PUBLISH}`;
const APEX = `${BUILD_PUBLISH} && vars.BONA_SITE_MODE == 'apex'`;
/** The Kuma down runs on any failure of a publishing run, also one before or in the step plan: no build condition. */
const KUMA_DOWN = `failure() && ${PUBLISH} && vars.BONA_SITE_MODE == 'apex'`;
const at = (pred) => STEPS.findIndex(pred);

/**
 * The value of an if made only of forgejo.event_name, forgejo.ref, steps.plan.outputs.build, string literals, ==, !=,
 * &&, || and parentheses, for one event, ref and plan output. Both sides lower-cased: the runner compares strings
 * without regard to case (forgejo-runner act/exprparser/interpreter.go).
 */
function evalIf(expr, event, ref, build = 'yes', mode = 'apex') {
  const rest = expr.replace(/forgejo\.event_name|forgejo\.ref|steps\.plan\.outputs\.build|vars\.BONA_SITE_MODE|'[a-z_/]*'|==|!=|&&|\|\||[()\s]/g, '');
  assert.equal(rest, '', `the if holds only the event, the ref, the plan output, the mode, literals and operators: ${expr}`);
  const js = expr.replace(/forgejo\.event_name/g, 'e').replace(/forgejo\.ref/g, 'r').replace(/steps\.plan\.outputs\.build/g, 'b')
    .replace(/vars\.BONA_SITE_MODE/g, 'm').replace(/!=/g, '!==').replace(/([^!])==/g, '$1===');
  return new Function('e', 'r', 'b', 'm', `return ${js};`)(String(event).toLowerCase(), String(ref).toLowerCase(), String(build).toLowerCase(), String(mode).toLowerCase());
}
const runIs = (cmd) => (s) => s.run === cmd;
const text = (s) => JSON.stringify(s);

/**
 * The one step site.yml has that deploy.yml has not (22 Dec 2026): a pinned Chrome for Testing for the fact sheets,
 * because the runner image has none (scripts/ci/chrome-for-testing.mjs). Exactly this name and run, nothing else.
 */
const CHROME_STEP = { name: 'Chrome for Testing for the fact sheets (pinned, non-fatal)', if: BUILD, run: 'node scripts/ci/chrome-for-testing.mjs || true' };
const FACTSHEETS_RUN = 'node scripts/factsheets/build.mjs || true';

/** Where the job runs and its own token: what publish-pages-branch.mjs and verify-live.mjs check and use (pages-git.mjs). */
const JOB_ENV = { FORGEJO_SERVER_URL: '${{ forgejo.server_url }}', FORGEJO_REPOSITORY: '${{ forgejo.repository }}', FORGEJO_TOKEN: '${{ forgejo.token }}' };
/** What the guard reads, before the build (the step plan) and after it: the job, its token, the run's event and ref. */
const GUARD_ENV = { ...JOB_ENV, FORGEJO_EVENT_NAME: '${{ forgejo.event_name }}', FORGEJO_REF: '${{ forgejo.ref }}' };
/**
 * The step plan (23 Dec 2026, ATO-434): which commit to build, exactly this, as the third step (after the checkout and
 * Node, before npm ci). Same `if` as the publish steps, the inputs of the guard (the job, its token, the run's event and
 * ref), the run's own commit as the argument, the id the build condition and the sha read.
 */
const PLAN_STEP = {
  name: 'Which commit to build (the newest main; nothing when gh-pages shows it already)', id: 'plan', if: PUBLISH, env: GUARD_ENV,
  run: 'node scripts/ci/site-plan.mjs ${{ forgejo.sha }}',
};
/** The steps after the build, in order, with what each must be exactly. */
const AFTER_BUILD = [
  { if: BUILD, run: `node scripts/ci/write-build-json.mjs dist ${PLAN_SHA} \${{ forgejo.run_id }}` },
  { if: BUILD, run: 'node scripts/ci/check-dist.mjs dist' },
  { if: BUILD_PUBLISH, run: `node scripts/ci/publish-guard.mjs ${PLAN_SHA}`, env: GUARD_ENV },
  {
    id: 'publish', if: BUILD_PUBLISH, run: 'node scripts/ci/publish-pages-branch.mjs dist ${{ forgejo.event_name }} ${{ forgejo.run_id }}',
    env: JOB_ENV,
  },
  {
    if: BUILD_PUBLISH, run: 'node scripts/ci/verify-live.mjs dist',
    env: { ...JOB_ENV, BONA_SITE_MODE: '${{ vars.BONA_SITE_MODE }}', BONA_SITE_PUSHED_COMMIT: '${{ steps.publish.outputs.commit }}' },
  },
  { if: APEX, run: 'node scripts/indexnow.mjs --dir dist || true' },
  {
    if: APEX, run: 'node scripts/ci/kuma-push.mjs up ${{ forgejo.sha }} ${{ forgejo.run_id }}',
    env: { BONA_SITE_KUMA_PUSH_URL: '${{ secrets.BONA_SITE_KUMA_PUSH_URL }}' },
  },
  {
    if: KUMA_DOWN, run: 'node scripts/ci/kuma-push.mjs down ${{ forgejo.sha }} ${{ forgejo.run_id }}',
    env: { BONA_SITE_KUMA_PUSH_URL: '${{ secrets.BONA_SITE_KUMA_PUSH_URL }}' },
  },
];

test(`${FILE}: only the keys this test knows (a new key may change what runs)`, () => {
  assert.deepEqual(Object.keys(DOC).sort(), ['concurrency', 'jobs', 'name', 'on', 'permissions']);
  // 23 Dec 2026 (ATO-434): one run at a time and none cancelled. Without the block Forgejo 15 cancels the earlier run of
  // this file at each push to main (its default for on.push: cancel-in-progress), and in a morning of merges the site
  // run never got to build (runs 293 to 299). With the group and cancel-in-progress false a newer run waits, keeping its
  // place in the runner queue, until the older one ends (scripts/test/site-queue.test.mjs plays it). One fixed word:
  // every run of this file is for main. A boolean false, not the string 'false' and not an expression.
  assert.deepEqual(DOC.concurrency, { group: 'site', 'cancel-in-progress': false });
  assert.equal(DOC.concurrency['cancel-in-progress'], false);
  assert.match(CODE, /\nconcurrency:\n  group: site\n  cancel-in-progress: false\n/, 'written as read');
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
  // ref: main by name, so that origin/main is the newest main also in a run that waited (Codex on PR 249; site.yml says why).
  assert.deepEqual(STEPS[0].with, { ref: 'refs/heads/main', 'fetch-depth': 0, 'persist-credentials': false });
  assert.deepEqual(STEPS[1].with, ciUses[1].with);
  assert.equal(STEPS[1].with['node-version'], 24);
});

test(`${FILE}: the step plan is the third step, exactly as reviewed; every later step runs only on its build=yes`, () => {
  assert.deepEqual(STEPS[2], PLAN_STEP);
  assert.equal(STEPS.filter((s) => String(s.run ?? '').includes('site-plan.mjs')).length, 1, 'one step plan');
  assert.equal(STEPS.filter((s) => s.id === 'plan').length, 1);
  // The commit built is the step plan's choice: build.json and the guard take its output sha; the run's own commit
  // (forgejo.sha) goes to the step plan (its argument) and to the two Kuma messages (the run's name), nowhere else.
  assert.deepEqual(STEPS.filter((s) => String(s.run ?? '').includes(PLAN_SHA)).map((s) => s.run.split(' ')[1]),
    ['scripts/ci/write-build-json.mjs', 'scripts/ci/publish-guard.mjs']);
  assert.deepEqual(STEPS.filter((s) => text(s).includes('forgejo.sha')).map((s) => s.run.split(' ')[1]),
    ['scripts/ci/site-plan.mjs', 'scripts/ci/kuma-push.mjs', 'scripts/ci/kuma-push.mjs']);
  assert.equal((CODE.match(/steps\.plan\.outputs\.sha/g) ?? []).length, 2);
  // Every step after it: a build step has exactly the build condition; a publish step has it first (AFTER_BUILD); the
  // Kuma down (failure()) alone has none, so a failed step plan is reported too. Nothing before the step plan has an if.
  for (const s of STEPS.slice(0, 2)) assert.equal(s.if, undefined, `${text(s)}: no if before the step plan`);
  for (const s of STEPS.slice(3)) {
    if (s.if === KUMA_DOWN) continue;
    assert.ok(String(s.if).startsWith(`${BUILD} && `) || s.if === BUILD, `${s.run}: if is ${s.if}`);
  }
  assert.equal(STEPS.filter((s) => s.if === KUMA_DOWN).length, 1);
  assert.equal((CODE.match(/steps\.plan\.outputs\.build == 'yes'/g) ?? []).length, STEPS.length - 4, 'on every step but the checkout, Node, plan and Kuma down');
  assert.doesNotMatch(CODE, /steps\.plan\.outputs\.build (?!== 'yes')/, 'no other reading of the output');
  // build=no, or no output at all (the step plan skipped or failed): nothing after it runs, in any publishing run.
  for (const s of STEPS.slice(3)) {
    if (s.if === KUMA_DOWN) continue;
    for (const [event, ref] of PUBLISH_RUNS) {
      assert.equal(evalIf(s.if, event, ref, 'yes'), true, `${s.run}: ${event} ${ref} build=yes`);
      assert.equal(evalIf(s.if, event, ref, 'no'), false, `${s.run}: ${event} ${ref} build=no`);
      assert.equal(evalIf(s.if, event, ref, ''), false, `${s.run}: ${event} ${ref} no output`);
    }
  }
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
  assert.deepEqual(chrome[0], CHROME_STEP, 'exactly its name, the build condition and run: no env, no id, no with');
  const at0 = STEPS.indexOf(chrome[0]);
  assert.equal(STEPS[at0 + 1]?.run, FACTSHEETS_RUN, 'directly before the fact sheets');
  assert.ok(at0 > at(runIs('npm run build')), 'after the build');
  const runs = STEPS.filter((s) => s.run && s !== chrome[0] && s.id !== 'plan').map((s) => s.run);
  assert.deepEqual(runs.slice(0, want.length), want, 'without that one step and the step plan, the commands of deploy.yml in its order');
  const sync = at(runIs('node scripts/sync-listings.mjs'));
  assert.ok(sync > 0, 'the TK sync runs, and its step is exactly that command: no || and no ; true');
  // 23 Dec 2026: the build steps run only on build=yes of the step plan (exactly that condition, nothing else).
  for (const s of STEPS.slice(3, at(runIs('npm run test:dist')) + 1)) assert.equal(s.if, BUILD, `${text(s)}: the build condition on a build step`);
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
  const guard = STEPS.find((s) => s.run === `node scripts/ci/publish-guard.mjs ${PLAN_SHA}`);
  assert.equal(guard.if, BUILD_PUBLISH);
  // The step plan has PUBLISH alone (it writes the build output the others read): the same four runs.
  assert.equal(STEPS[2].if, PUBLISH);
  for (const [event, ref] of PUBLISH_RUNS) assert.equal(evalIf(STEPS[2].if, event, ref), true, `plan: ${event} ${ref}`);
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
  const sensitive = /secrets\.|forgejo\.token|FORGEJO_TOKEN|BONA_SITE_KUMA|site-plan|publish-guard|publish-pages-branch|verify-live|indexnow|kuma-push|bona-site-publish/i;
  const allowed = [PUBLISH, BUILD_PUBLISH, APEX, KUMA_DOWN];
  const hits = STEPS.filter((s) => sensitive.test(text(s)));
  assert.equal(hits.length, 7);
  for (const s of hits) assert.ok(allowed.includes(s.if), `${s.run}: if is ${s.if}`);
  // The job token goes into the env of the step plan, the guard, the publish and the verify only (the runner adds it to
  // every step anyway: Forgejo 15); the Kuma URL into the two Kuma steps only; no token or secret in a run line.
  assert.deepEqual(STEPS.filter((s) => text(s).includes('forgejo.token')).map((s) => s.run.split(' ')[1]),
    ['scripts/ci/site-plan.mjs', 'scripts/ci/publish-guard.mjs', 'scripts/ci/publish-pages-branch.mjs', 'scripts/ci/verify-live.mjs']);
  for (const s of STEPS.filter((x) => text(x).includes('forgejo.token'))) assert.equal(s.env.FORGEJO_TOKEN, '${{ forgejo.token }}');
  assert.equal((CODE.match(/forgejo\.token/g) ?? []).length, 4);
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

test('check order: plan < npm ci < build < check-dist < guard < publish < verify < IndexNow < Kuma', () => {
  const idx = ['site-plan.mjs', 'npm ci', 'npm run build', 'check-dist.mjs', 'publish-guard.mjs', 'publish-pages-branch.mjs', 'verify-live.mjs', 'indexnow.mjs', 'kuma-push.mjs up']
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
