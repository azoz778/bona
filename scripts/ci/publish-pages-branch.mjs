#!/usr/bin/env node
/**
 * Publish the built site: dist/ as one new commit on the branch gh-pages of azoz778/bona on OUR Git server.
 *
 *   FORGEJO_SERVER_URL=... FORGEJO_REPOSITORY=... FORGEJO_TOKEN=... RUNNER_TEMP=... \
 *     node scripts/ci/publish-pages-branch.mjs dist <event> <run id>
 *
 * The one step of .forgejo/workflows/site.yml that writes the built site (DESIGN-v5 D5-1). The copy job on the main PC
 * (HomeLab-Plan git-server/github-copy, copy.conf line `bona gh-pages`) copies the branch to GitHub with the owner's
 * sign-in; GitHub Pages serves it from there. No credential for GitHub exists in this job (D5-2). In order:
 * 0. The event must be one that publishes: push, workflow_dispatch or schedule (the events of publish-guard.mjs
 *    PUBLISH_RUNS; site.yml's `if:` and the guard check the ref as well). Any other event, pull_request and
 *    pull_request_target among them, is red here before any git command or file, whatever the `if:` says.
 * 1. dist must be a real folder (not a symlink) with no .git entry; dist/build.json must be of this run (its build
 *    marker starts with "<run id>-").
 * 2. The job runs for azoz778/bona on our Git server: FORGEJO_SERVER_URL (https) and FORGEJO_REPOSITORY must name
 *    exactly OUR_REMOTE (pages-git.mjs jobProblem), and FORGEJO_TOKEN (forgejo.token) is set; RUNNER_TEMP is absolute.
 *    The sha of build.json must be a commit of this checkout (the job checks out with fetch-depth: 0).
 * 3. The token: only the 3 git commands that talk to our server (ls-remote, clone, push) get it, as an extra header in
 *    git config from the environment, scoped to OUR_REMOTE (pages-git.mjs tokenGitEnv). Never on a command line, never
 *    in a file (the clone's .git/config has the plain address), never printed. Every other git command of this script
 *    gets no token at all (cleanGitEnv).
 * 4. The remote is OUR_REMOTE. Only the tests pass another one, through main()'s options; the job has no way to change
 *    it. A git config that rewrites that address (insteadOf, pushInsteadOf) or adds a second address to origin
 *    (remote.origin.url, remote.origin.pushurl) is red: origin must have exactly one fetch address and one push
 *    address, both the remote.
 * 5. gh-pages exists (from DESIGN-v5 D5-4 on it does: a placeholder commit with only README.md): a plain shallow clone
 *    of it (--depth 1 --single-branch). It does not: an empty repo whose branch gh-pages has no commit yet (the first
 *    build has no parent).
 * 6. The sha in build.json at the head of gh-pages (the live build) must be absent (the placeholder has none), the same
 *    commit (the daily rebuild), or an ancestor of this run's commit (git merge-base --is-ancestor in this checkout).
 *    Else red: an older build never replaces a newer one.
 * 7. Every file of the clone goes, dist/ comes in, an empty .nojekyll (without it GitHub's Jekyll step drops _astro/),
 *    `git add -A`, one commit "site from bona <sha7> (<event>, run <id>)" by bona-site-bot.
 * 8. `git push origin HEAD:refs/heads/gh-pages`: a plain push, never forced, tried once. When gh-pages moved on
 *    meanwhile, the server refuses it and the run is red; nothing older lands on top of something newer. The copy
 *    job never forces either.
 * The pushed commit id goes to the step output `commit` (GITHUB_OUTPUT) for verify-live.mjs. The clone lives in
 * $RUNNER_TEMP/bona-site-publish and is removed when the script ends (it holds no secret).
 * Exit 0 = pushed; 1 = red, nothing pushed; 2 = a usage error.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OUR_REMOTE, BRANCH, jobProblem, cleanGitEnv, tokenGitEnv } from './pages-git.mjs';
import { PUBLISH_RUNS } from './publish-guard.mjs';

export { BRANCH };
export const REMOTE = OUR_REMOTE;
/** The only events that publish (push, workflow_dispatch, schedule): those of publish-guard.mjs PUBLISH_RUNS. */
export const PUBLISH_EVENTS = Object.freeze([...new Set(PUBLISH_RUNS.map(([e]) => e))]);
/** The folder under $RUNNER_TEMP that holds the clone. */
export const WORK_DIR = 'bona-site-publish';
export const BOT = { name: 'bona-site-bot', email: 'noreply@bona-real-estate.com' };
const SHA_RE = /^[0-9a-f]{40}$/;
const short = (s) => s.slice(0, 7);

class Red extends Error {}

function git(cwd, args, env) {
  return spawnSync('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}
function gitOk(cwd, args, env, what) {
  const r = git(cwd, args, env);
  if (r.error || r.status !== 0) throw new Red(`${what}: git ${args[0]} failed: ${(r.stderr || r.error?.message || '').trim()}`);
  return r.stdout.trim();
}

function readBuildJson(distDir, runId) {
  const st = fs.lstatSync(distDir, { throwIfNoEntry: false });
  if (st?.isSymbolicLink()) throw new Red(`${distDir}: dist is a symlink, not a folder; refusing to publish what it points to`);
  if (!st?.isDirectory()) throw new Red(`${distDir} is not a folder`);
  let j;
  try {
    j = JSON.parse(fs.readFileSync(path.join(distDir, 'build.json'), 'utf8'));
  } catch (e) {
    throw new Red(`dist/build.json cannot be read (${e.code ?? 'not JSON'}); write-build-json.mjs runs before this step`);
  }
  if (typeof j?.sha !== 'string' || !SHA_RE.test(j.sha)) throw new Red('dist/build.json has no sha of 40 hex');
  if (typeof j.build !== 'string' || !new RegExp(`^${runId}-[0-9a-f]{8}$`).test(j.build)) {
    throw new Red(`dist/build.json is not of run ${runId} (build ${JSON.stringify(j.build)}); refusing to publish another run's files`);
  }
  // Any entry named .git (a folder, a file, a symlink, even a dangling one): the copy below would put it over the clone's own.
  if (fs.lstatSync(path.join(distDir, '.git'), { throwIfNoEntry: false })) throw new Red('dist holds a .git entry');
  return j;
}

/** The sha of the build.json at the head of the clone; null when there is none. */
function liveSha(clone, env) {
  if (git(clone, ['cat-file', '-e', 'HEAD:build.json'], env).status !== 0) return null;
  const text = gitOk(clone, ['show', 'HEAD:build.json'], env, `reading build.json of ${BRANCH}`);
  let j;
  try { j = JSON.parse(text); } catch { throw new Red(`the build.json at the head of ${BRANCH} is not JSON; refusing (look at ${BRANCH} by hand)`); }
  if (typeof j?.sha !== 'string' || !SHA_RE.test(j.sha)) throw new Red(`the build.json at the head of ${BRANCH} has no sha of 40 hex; refusing (look at ${BRANCH} by hand)`);
  return j.sha;
}

/** remote: our Git server's address; only the tests pass another one (a local bare repo, a local http server). The job runs main(argv) alone. */
export function main(argv, { env = process.env, cwd = process.cwd(), out = console.log, err = console.error, remote = REMOTE } = {}) {
  if (argv.length !== 3) {
    err('usage: node scripts/ci/publish-pages-branch.mjs <dist folder> <event> <run id>   (env FORGEJO_SERVER_URL, FORGEJO_REPOSITORY, FORGEJO_TOKEN, RUNNER_TEMP)');
    return 2;
  }
  const [distArg, event, runId] = argv;
  if (!/^[a-z_]+$/.test(event)) { err(`publish-pages-branch: the event must be a plain name such as push, not ${JSON.stringify(event)}`); return 2; }
  if (!/^[0-9]+$/.test(runId)) { err(`publish-pages-branch: the run id must be a number, not ${JSON.stringify(runId)}`); return 2; }
  if (!PUBLISH_EVENTS.includes(event)) {
    err(`publish-pages-branch: RED: the event ${event} does not publish (a pull request never does); only ${PUBLISH_EVENTS.join(', ')}`);
    return 1;
  }
  let work = null;
  try {
    const distDir = path.resolve(cwd, distArg);
    const { sha, build } = readBuildJson(distDir, runId);
    const problem = jobProblem(env);
    if (problem) throw new Red(problem);
    const token = String(env.FORGEJO_TOKEN);
    const temp = String(env.RUNNER_TEMP ?? '');
    if (!temp || !path.isAbsolute(temp)) throw new Red('RUNNER_TEMP must be the job\'s temp folder (an absolute path)');
    const bot = { GIT_AUTHOR_NAME: BOT.name, GIT_AUTHOR_EMAIL: BOT.email, GIT_COMMITTER_NAME: BOT.name, GIT_COMMITTER_EMAIL: BOT.email };
    // lenv: every git command that stays on this machine. nenv: the 3 that talk to our server (ls-remote, clone, push).
    const lenv = { ...cleanGitEnv(env, token), ...bot };
    const nenv = { ...tokenGitEnv(env, token, remote), ...bot };
    if (git(cwd, ['cat-file', '-e', `${sha}^{commit}`], lenv).status !== 0) {
      throw new Red(`commit ${short(sha)} is not in this checkout (${cwd}); the site job checks out with fetch-depth: 0`);
    }

    work = path.join(temp, WORK_DIR);
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true, mode: 0o700 });

    const resolved = gitOk(work, ['ls-remote', '--get-url', remote], lenv, 'reading the remote address');
    if (resolved !== remote) throw new Red(`the git config rewrites ${remote} to ${resolved} (insteadOf); refusing to push anywhere`);
    const heads = gitOk(work, ['ls-remote', remote, `refs/heads/${BRANCH}`], nenv, `reading ${BRANCH} on ${remote}`);
    const exists = heads.split('\n').some((l) => l.endsWith(`\trefs/heads/${BRANCH}`));

    const clone = path.join(work, 'site');
    let live = null;
    if (exists) {
      gitOk(work, ['clone', '--quiet', '--depth', '1', '--single-branch', '--branch', BRANCH, '--no-tags', remote, clone], nenv, `cloning ${BRANCH}`);
      live = liveSha(clone, lenv);
    } else {
      gitOk(work, ['init', '--quiet', `--initial-branch=${BRANCH}`, clone], lenv, 'making an empty repo');
      gitOk(clone, ['remote', 'add', 'origin', remote], lenv, 'adding the remote');
      out(`publish-pages-branch: ${BRANCH} does not exist on ${remote} yet: this build is its first commit (no parent)`);
    }
    // Every fetch and every push address of origin, after all config (insteadOf, pushInsteadOf, remote.origin.url and
    // .pushurl from any config file): exactly one each, the remote. git pushes to every push address there is.
    for (const kind of [['--all'], ['--push', '--all']]) {
      const urls = gitOk(clone, ['remote', 'get-url', ...kind, 'origin'], lenv, 'reading the remote address').split('\n');
      if (urls.length !== 1) {
        throw new Red(`origin has ${urls.length} ${kind.includes('--push') ? 'push' : 'fetch'} address(es) (${urls.join(', ')}); the git config adds a push address or rewrites ${remote}; refusing to push anywhere`);
      }
      if (urls[0] !== remote) throw new Red(`the git config rewrites ${remote} to ${urls[0]} (insteadOf/pushInsteadOf); refusing to push anywhere`);
    }

    if (live === null) out(`publish-pages-branch: no build.json at the head of ${BRANCH}: nothing older to protect`);
    else if (live === sha) out(`publish-pages-branch: ${BRANCH} has a build of the same commit ${short(sha)}: a rebuild`);
    else {
      // No second look at main right before the push (Codex C1 and C6, round 1): main can move after any look. An older
      // site can never replace a newer one (this rule and the plain push), and when the guard looked this build was the
      // head of main, or an ancestor of it with no file of the site changed since (publish-guard.mjs, 22 Dec 2026): a
      // late right answer is right. If main moved on since with a change of the site, its own run pushes it on top.
      const a = git(cwd, ['merge-base', '--is-ancestor', live, sha], lenv);
      if (a.status === 1) {
        throw new Red(`REFUSED: ${BRANCH} has the build of ${short(live)}, which is not an ancestor of ${short(sha)} (this run). An older build must not replace a newer one.`);
      }
      if (a.status !== 0) {
        throw new Red(`REFUSED: ${BRANCH} has the build of ${live}, a commit unknown to this checkout: ${(a.stderr || '').trim()}`);
      }
      out(`publish-pages-branch: ${BRANCH} has the build of ${short(live)}, an ancestor of ${short(sha)}: go`);
    }

    for (const name of fs.readdirSync(clone)) {
      if (name !== '.git') fs.rmSync(path.join(clone, name), { recursive: true, force: true });
    }
    // The clone holds only .git now and dist has no .git (checked above), so the copy overwrites nothing.
    fs.cpSync(distDir, clone, { recursive: true, verbatimSymlinks: true });
    fs.writeFileSync(path.join(clone, '.nojekyll'), '');
    gitOk(clone, ['add', '-A'], lenv, 'staging the site');
    const message = `site from bona ${short(sha)} (${event}, run ${runId})`;
    gitOk(clone, ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', message], lenv, 'committing the site');
    const commit = gitOk(clone, ['rev-parse', 'HEAD'], lenv, 'reading the new commit');

    const p = git(clone, ['push', 'origin', 'HEAD:refs/heads/gh-pages'], nenv);
    if (p.error || p.status !== 0) {
      throw new Red(`the push to ${BRANCH} was refused (it is never forced; a newer push wins): ${(p.stderr || p.error?.message || '').trim()}`);
    }
    const output = env.GITHUB_OUTPUT || env.FORGEJO_OUTPUT;
    if (output) fs.appendFileSync(output, `commit=${commit}\n`);
    out(`publish-pages-branch: pushed ${commit} to ${BRANCH} on ${remote}: ${message}, build ${build}. The copy job on the main PC takes it to GitHub.`);
    return 0;
  } catch (e) {
    err(`publish-pages-branch: RED: ${e instanceof Red ? e.message : (e?.message ?? e)}`);
    return 1;
  } finally {
    if (work) fs.rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
