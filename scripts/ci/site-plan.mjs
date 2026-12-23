#!/usr/bin/env node
/**
 * Which commit the site run builds, decided when the run starts (23 Dec 2026, ATO-434): the newest main, not the commit
 * the run was started for; and nothing at all when gh-pages shows that newest main already.
 *
 *   FORGEJO_SERVER_URL=... FORGEJO_REPOSITORY=owner/repo FORGEJO_TOKEN=... FORGEJO_EVENT_NAME=... FORGEJO_REF=... \
 *     GITHUB_OUTPUT=<the step output file> node scripts/ci/site-plan.mjs <sha of the run>
 *
 * Why: the runners of lane ci take the oldest waiting job first, shared with the pull-request checks, so a site run can
 * wait 20 to 60 minutes for a runner, and in a morning of merges newer commits of the site land on main meanwhile. Until
 * 23 Dec 2026 Forgejo cancelled the waiting run at each such merge (the site never built: ATO-434); now site.yml's
 * concurrency group holds every run until the one before it is done, and this step makes the run that finally gets a
 * runner useful: it builds what main is NOW, so the newest site goes live after one wait, not after one wait per merge.
 * Its own, older commit would only be refused by the guard after the build (publish-guard.mjs: a newer site since).
 * .forgejo/workflows/site.yml runs it as the step `plan`, right after the checkout and Node, before npm ci; every step
 * after it runs only on its output build=yes, and the build, the build.json and the guard use its output sha.
 *
 * In order (exit 0 = decided; 1 = red, nothing is built; 2 = a usage error):
 *   0. The run's event and ref must be one of PUBLISH_RUNS of publish-guard.mjs (push, workflow_dispatch or schedule on
 *      main; compared case-sensitively, as the guard does), the job env complete (jobEnv), and GITHUB_OUTPUT set: without
 *      the output file every later step's `if` would be false and the run would end green with nothing built.
 *   1. The newest main: origin/main as the checkout fetched it seconds ago (actions/checkout with `ref: refs/heads/main`
 *      and fetch-depth: 0 fetches every branch, `+refs/heads/*:refs/remotes/origin/*`, and checks out `-B main
 *      refs/remotes/origin/main`. The `ref` is needed: without it the action sets origin/main back to the commit the run
 *      was started for when main has moved on since, see site.yml). No network here, and the job token goes to no git
 *      command (cleanGitEnv). The run's own commit must be that commit or an ancestor of it (git merge-base
 *      --is-ancestor): a run for a commit that is not on main (a rewritten main, another branch) is red, as the guard
 *      would make it.
 *   2. What gh-pages shows: build.json at the head of gh-pages on our Git server, one GET of the raw file with the job
 *      token (publish-guard.mjs getText: a network error or a 5xx is tried 3 times). 404 = no build yet (the placeholder
 *      branch): nothing is known to be live. Another status, or a build.json without a sha of 40 hex: red (the publish
 *      would refuse the same build.json; better now than after the build).
 *   3. A push run whose newest main is exactly what gh-pages shows has nothing to build: build=no, and the run ends
 *      green with every later step skipped (an earlier run of the group built it, see "why"). The daily schedule and a
 *      run by hand always build: the schedule refreshes the listings from TK on the same commit, a run by hand is asked
 *      for.
 *   4. A run whose own site.yml is not the newest one builds nothing either (build=no, any event): Forgejo read the steps
 *      at the push, so this run would build the newest commit with the old steps, gh-pages would then show that commit,
 *      and its own run would find nothing to do (point 3): the new steps would not run until the next merge or morning.
 *      site.yml is in SITE_PATHS, so the commit that changed it has a run of its own; it is not cancelled, follows in
 *      the group and builds with the new steps.
 *   5. build=yes: when the newest main is not the run's own commit, `git checkout --detach <newest>` (local), so the
 *      steps that follow build it. The outputs go to GITHUB_OUTPUT: build=yes|no and sha=<the 40 hex of the commit to
 *      build>.
 * The guard after the build (publish-guard.mjs <sha>) then asks the server whether that commit is still the head of
 * main, or an ancestor with no file of the site changed since: this step changes nothing there. The token is sent only
 * over https and never printed; no git command gets it.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanGitEnv, BRANCH } from './pages-git.mjs';
import { PUBLISH_RUNS, getText, apiBase, jobEnv } from './publish-guard.mjs';

export const OUTPUTS = Object.freeze({ build: 'build', sha: 'sha' });
/** The branch the checkout fetched main to (actions/checkout, remote origin). */
export const HEAD_REF = 'origin/main';
/** The file of the run's own steps: the server takes it from the run's own commit, not from the commit that is built. */
export const WORKFLOW_FILE = '.forgejo/workflows/site.yml';
/** The events that build even when gh-pages shows the newest main already. */
export const ALWAYS_BUILD = Object.freeze(['workflow_dispatch', 'schedule']);
const SHA_RE = /^[0-9a-f]{40}$/;
const LIVE_TIMEOUT_MS = 30_000;
const short = (s) => s.slice(0, 7);

class Red extends Error {}

/** The default git: spawnSync, with the clean environment (no token, no trace, no GIT_DIR) of pages-git.mjs. */
function spawnGit(args, { cwd, env }) {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return { status: r.error ? -1 : r.status, stdout: r.stdout ?? '', stderr: r.error ? r.error.message : (r.stderr ?? '') };
}

/** The sha in the build.json at the head of gh-pages on the server, or null when there is none (404). Red on anything else. */
async function liveSha(ctx) {
  const url = `${apiBase(ctx.server, ctx.repo)}/raw/build.json?ref=${encodeURIComponent(BRANCH)}`;
  let text;
  try {
    ({ text } = await getText(url, { ...ctx, timeoutMs: LIVE_TIMEOUT_MS }));
  } catch (e) {
    if (/ answered HTTP 404$/.test(e.message)) return null;
    throw new Red(`what ${BRANCH} shows cannot be read: ${e.message}`);
  }
  let j;
  try { j = JSON.parse(text); } catch { j = undefined; }
  if (typeof j?.sha !== 'string' || !SHA_RE.test(j.sha)) throw new Red(`the build.json at the head of ${BRANCH} has no sha of 40 hex (look at ${BRANCH} by hand)`);
  return j.sha;
}

/**
 * git: only the tests pass another one (the queue model of site-queue.test.mjs); the job runs main(argv) alone.
 * cwd: the checkout (the job's workspace).
 */
export async function main(argv, {
  env = process.env, cwd = process.cwd(), fetch = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  out = console.log, err = console.error, git = spawnGit,
} = {}) {
  if (argv.length !== 1) {
    err('usage: node scripts/ci/site-plan.mjs <sha>   (env FORGEJO_SERVER_URL, FORGEJO_REPOSITORY, FORGEJO_TOKEN, FORGEJO_EVENT_NAME, FORGEJO_REF, GITHUB_OUTPUT)');
    return 2;
  }
  const [sha] = argv;
  if (!SHA_RE.test(sha)) { err(`site-plan: the sha must be 40 lower-case hex, not ${JSON.stringify(sha)}`); return 2; }
  const event = env.FORGEJO_EVENT_NAME;
  const ref = env.FORGEJO_REF;
  if (!PUBLISH_RUNS.some(([e, r]) => e === event && r === ref)) {
    err(`site-plan: REFUSED: event ${JSON.stringify(event ?? null)} on ref ${JSON.stringify(ref ?? null)} does not build the site; only ${PUBLISH_RUNS.map(([e, r]) => `${e} on ${r}`).join(', ')}`);
    return 1;
  }
  let job;
  try {
    job = jobEnv(env);
  } catch (e) {
    err(`site-plan: ${e.message}`);
    return 2;
  }
  const outputFile = String(env.GITHUB_OUTPUT || env.FORGEJO_OUTPUT || '');
  if (!outputFile) { err('site-plan: GITHUB_OUTPUT is not set (the step output file the runner sets); without it no later step would run'); return 2; }
  const genv = cleanGitEnv(env, job.token);
  const run = (args) => git(args, { cwd, env: genv });
  try {
    // 1. The newest main, as fetched by the checkout; the run's own commit must be on it.
    const head = run(['rev-parse', '--verify', '--quiet', `${HEAD_REF}^{commit}`]);
    const newest = head.stdout.trim();
    if (head.status !== 0 || !SHA_RE.test(newest)) {
      throw new Red(`${HEAD_REF} is not in this checkout (${cwd}); the site job checks out with fetch-depth: 0: ${head.stderr.trim()}`);
    }
    const anc = run(['merge-base', '--is-ancestor', sha, newest]);
    if (anc.status === 1) throw new Red(`REFUSED: this run is for ${short(sha)}, which is not on main (${HEAD_REF} is ${short(newest)}): a rewritten main or another branch; nothing is built.`);
    if (anc.status !== 0) throw new Red(`REFUSED: ${short(sha)} or ${short(newest)} is unknown to this checkout: ${anc.stderr.trim()}`);
    let behind = 0;
    if (newest !== sha) {
      const count = run(['rev-list', '--count', `${sha}..${newest}`]);
      behind = count.status === 0 && /^\d+$/.test(count.stdout.trim()) ? Number(count.stdout.trim()) : NaN;
      out(`site-plan: this run was started for ${short(sha)}; main is now ${short(newest)}, ${Number.isNaN(behind) ? 'some' : behind} commit(s) later (as the checkout fetched it)`);
    } else {
      out(`site-plan: this run is for ${short(sha)}, the newest main as the checkout fetched it`);
    }
    // 2. What gh-pages shows.
    const live = await liveSha({ ...job, fetch, sleep, err });
    out(live === null ? `site-plan: ${BRANCH} has no build.json yet: nothing is known to be live` : `site-plan: ${BRANCH} shows the build of ${short(live)}`);
    // 3. Nothing to build: a push run whose newest main is live already.
    if (!ALWAYS_BUILD.includes(event) && live === newest) {
      fs.appendFileSync(outputFile, `${OUTPUTS.build}=no\n${OUTPUTS.sha}=${newest}\n`);
      out(`site-plan: nothing to build: ${BRANCH} shows ${short(newest)}, the newest main, already (an earlier run of the group built it); every later step is skipped (${OUTPUTS.build}=no)`);
      return 0;
    }
    // 4. The steps of this run are old: leave the build to the run of the commit that changed them.
    if (newest !== sha) {
      const same = run(['diff', '--quiet', sha, newest, '--', WORKFLOW_FILE]);
      if (same.status === 1) {
        fs.appendFileSync(outputFile, `${OUTPUTS.build}=no\n${OUTPUTS.sha}=${newest}\n`);
        out(`site-plan: nothing to build here: ${WORKFLOW_FILE} changed between ${short(sha)} and ${short(newest)}, so the steps of this run are old; the run of the newer commit follows in the group and builds with the new ones; every later step is skipped (${OUTPUTS.build}=no)`);
        return 0;
      }
      if (same.status !== 0) throw new Red(`whether ${WORKFLOW_FILE} changed between ${short(sha)} and ${short(newest)} cannot be read: ${same.stderr.trim()}`);
    }
    // 5. Build the newest main.
    if (newest !== sha) {
      const co = run(['checkout', '--quiet', '--detach', newest]);
      if (co.status !== 0) throw new Red(`checking out ${short(newest)} failed: ${co.stderr.trim()}`);
      out(`site-plan: checked out ${short(newest)}: this run builds the newest site, not its own, older commit ${short(sha)}`);
    }
    fs.appendFileSync(outputFile, `${OUTPUTS.build}=yes\n${OUTPUTS.sha}=${newest}\n`);
    out(`site-plan: build ${short(newest)} (${OUTPUTS.build}=yes, ${OUTPUTS.sha}=${newest})${ALWAYS_BUILD.includes(event) && live === newest ? `; ${BRANCH} shows it already, and a ${event} run builds all the same` : ''}`);
    return 0;
  } catch (e) {
    err(`site-plan: RED: ${e instanceof Red ? e.message : (e?.message ?? e)}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
