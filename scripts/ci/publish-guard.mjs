#!/usr/bin/env node
/**
 * Publish only the newest site: the commit this run built must be the head of `main` on our Git server NOW, or an
 * ancestor of it whose later commits change no file the site is built from.
 *
 *   FORGEJO_SERVER_URL=... FORGEJO_REPOSITORY=owner/repo FORGEJO_TOKEN=... FORGEJO_EVENT_NAME=... FORGEJO_REF=... \
 *     node scripts/ci/publish-guard.mjs <sha>
 *
 * First, without asking the server: the run's event and ref (site.yml passes forgejo.event_name and forgejo.ref) must
 * be exactly one of PUBLISH_RUNS, compared case-sensitively. site.yml's `if:` admits the same four, but Forgejo
 * compares strings there without regard to case, so a branch `Main` would pass it; here it is REFUSED.
 * .forgejo/workflows/site.yml runs it before the publish step, with the job's own token (forgejo.token). One GET of
 * `<server>/api/v1/repos/<owner>/<repo>/branches/main`; the answer's `commit.id` equal to <sha> = go.
 *
 * Main has moved on (22 Dec 2026). site.yml starts a run only for a push that changes a file of SITE_PATHS (its paths
 * filter is this list), so a merge of API code after the site's merge starts no run of its own, and the run that waits
 * in the queue must publish. It does so only with proof, and refuses in every other case (fail closed):
 *   1. <sha> is an ancestor of the head (git merge-base --is-ancestor): not another branch, not a rewritten main;
 *   2. git names every commit since (git rev-list <sha>..<head>, at least 1 and at most MAX_COMMITS) and, for each one,
 *      the files it changed (git diff-tree of the commit and its first parent, both names of a renamed file). So a file
 *      that one commit added and a later one removed counts too: more to check, never less. The files that differ between
 *      <sha> and <head> count as well (a merge can drop a change of <sha> that its first parent never had);
 *   3. every file is known and not of the site: it matches NON_SITE_PATHS and no SITE_PATHS entry. A site file means a
 *      newer commit changed the site, and the run of that commit publishes it: REFUSED here. A path that neither list
 *      knows (a new top-level folder) is REFUSED as well: scripts/test/site-paths.test.mjs makes every file of the repo
 *      fall in one of the two lists, so a new folder is sorted on its pull request.
 * The commits come from git, not from the API (24 Dec 2026): Forgejo 15 answers 404 to compare/<a>...<b> when a job token
 * asks for a private repo (it checks the job's user as a normal user, not as a job of the repo), so every run during
 * which main moved was red and published nothing (site run 318). The job's checkout has the full history up to the
 * commit it built (site.yml, fetch-depth: 0) and no stored sign-in; one `git fetch` of refs/heads/main from OUR_REMOTE
 * adds the commits since, with the job token the way publish-pages-branch.mjs sends it (pages-git.mjs tokenGitEnv: a
 * header in git config from the environment, for that one command; no other git command gets the token). It stores the
 * commits only (and FETCH_HEAD): no branch, file or config of the checkout changes. Before it, jobProblem: the job runs
 * for azoz778/bona on our Git server, and no git config rewrites that address (insteadOf).
 *
 * A failed or timed-out request or git command, an answer of another shape, or any doubt is red; nothing is published
 * then. The second half of "never an older site over a newer one" is in publish-pages-branch.mjs (the build.json on
 * gh-pages must be an ancestor).
 *
 * A network error or a 5xx is tried 3 times in all, 5 s apart; any other answer that is not 200 is red at once. A fetch
 * that fails is tried 3 times as well, whatever the reason (git does not say which).
 * Exit 0 = go; 1 = refused or no proof; 2 = a usage error. The token is sent only over https and never printed.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OUR_REMOTE, jobProblem, cleanGitEnv, tokenGitEnv, authHeader } from './pages-git.mjs';

const SHA_RE = /^[0-9a-f]{40}$/;
/**
 * The only runs that may publish, as [event, ref]. A scheduled run gets the short ref `main` from Forgejo 15 and the
 * full ref `refs/heads/main` from Forgejo 16 and later; both count for the schedule, so an upgrade keeps it publishing.
 */
export const PUBLISH_RUNS = Object.freeze([
  ['push', 'refs/heads/main'], ['workflow_dispatch', 'refs/heads/main'], ['schedule', 'main'], ['schedule', 'refs/heads/main'],
]);
/**
 * The files whose change can change the built site, exactly the `paths` of site.yml's push trigger (pinned by
 * scripts/test/site-workflow.test.mjs). What the build reads (scripts/test/site-paths.test.mjs follows its imports):
 * the top-level files (`*`: package.json, package-lock.json, astro.config.mjs, tsconfig.json), src/, public/, scripts/,
 * site.yml itself (so a change of the workflow builds), the marketing files the build reads (the review register and
 * the daily pack under marketing/daily/, the page texts of the llms files), the fonts of the fact sheets, and
 * BLOCKED_BROCHURES (a fixed list in services/api/lib/tools.mjs, the only name the fact sheets take from services/).
 * `*`, public/, scripts/ and src/ are also what pc-deploy-watch (paperclip-pilot ff-lite/deploy-watch.config.json,
 * paths.deploy) expects to see live in build.json: a merge there must start a run.
 * Three forms only, so that this file and Forgejo (the GitHub pattern syntax) read them the same way: `*` (a file at
 * the top of the repo, no `/`), `<dir>/**` (every file under <dir>/), and an exact file path.
 */
export const SITE_PATHS = Object.freeze([
  '*',
  '.forgejo/workflows/site.yml',
  'marketing/daily/**',
  'marketing/page-meta.json',
  'public/**',
  'scripts/**',
  'services/api/lib/tools.mjs',
  'services/intake/assets/fonts/**',
  'src/**',
]);
/**
 * The files known not to change the site, when no SITE_PATHS entry takes them: the API and intake code (bona-api on the
 * VPS and bona-intake deploy themselves), the docs, the scratch and the units of ops/, the tests of the built site
 * (test/, a check that ci.yml runs on every pull request), the GitHub workflows (deploy.yml is OFF) and ci.yml, the
 * marketing material (video, queue) that the publishers read. Same three forms.
 */
export const NON_SITE_PATHS = Object.freeze([
  '.forgejo/**',
  '.github/**',
  'docs/**',
  'marketing/**',
  'ops/**',
  'services/**',
  'test/**',
]);
/** The longest range of commits since <sha> the guard reads: far more than main ever gets during one run. */
export const MAX_COMMITS = 200;

/** The entry of `list` that takes `file` (the three forms of SITE_PATHS), or null. */
export function matchPath(list, file) {
  return list.find((p) => (p === '*' ? !file.includes('/') : p.endsWith('/**') ? file.startsWith(p.slice(0, -2)) : file === p)) ?? null;
}
/** 'site' (a SITE_PATHS entry takes it), 'other' (only a NON_SITE_PATHS entry takes it) or 'unknown'. */
export function classify(file) {
  if (matchPath(SITE_PATHS, file)) return 'site';
  return matchPath(NON_SITE_PATHS, file) ? 'other' : 'unknown';
}

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ATTEMPTS = 3;
const PAUSE_MS = 5000;
const HEAD_TIMEOUT_MS = 30_000;
const GIT_TIMEOUT_MS = 60_000;
const short = (s) => s.slice(0, 7);

/**
 * One GET with the job token: the 200 answer's text. A network error or a 5xx is tried again (ATTEMPTS in
 * all, PAUSE_MS apart); any other status throws at once. Also used by site-plan.mjs (the step before the build).
 */
export async function getText(url, { token, fetch, sleep, err, timeoutMs }) {
  for (let attempt = 1; ; attempt += 1) {
    let res;
    let why;
    try {
      res = await fetch(url, { method: 'GET', headers: { authorization: `token ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 200) return { text: await res.text() };
      why = `HTTP ${res.status}`;
      if (res.status < 500) throw new Error(`${url} answered ${why}`);
    } catch (e) {
      if (res) throw e;
      why = e.cause?.code ?? e.name ?? 'error';
    }
    if (attempt >= ATTEMPTS) throw new Error(`${url}: no answer after ${ATTEMPTS} tries (last: ${why})`);
    err(`publish-guard: try ${attempt} of ${ATTEMPTS}: ${why}; again in ${PAUSE_MS / 1000} s`);
    await sleep(PAUSE_MS);
  }
}

export function apiBase(server, repo) {
  const [owner, name] = repo.split('/');
  return `${server}/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

/**
 * The job's server, repo and token from the environment (FORGEJO_SERVER_URL without trailing slashes, https only;
 * FORGEJO_REPOSITORY owner/repo; FORGEJO_TOKEN set), or an Error that says what is wrong (a usage error, exit 2 in the
 * scripts). Also used by site-plan.mjs.
 */
export function jobEnv(env) {
  const server = String(env.FORGEJO_SERVER_URL ?? '').replace(/\/+$/, '');
  const repo = String(env.FORGEJO_REPOSITORY ?? '');
  const token = String(env.FORGEJO_TOKEN ?? '');
  if (!server) throw new Error('FORGEJO_SERVER_URL is not set');
  if (!server.startsWith('https://')) throw new Error('FORGEJO_SERVER_URL must be an https:// address (the job token goes with the request)');
  if (!REPO_RE.test(repo) || repo.split('/').some((p) => /^\.+$/.test(p))) throw new Error(`FORGEJO_REPOSITORY must be owner/repo, not ${JSON.stringify(repo)}`);
  if (!token) throw new Error('FORGEJO_TOKEN is not set (the job token, forgejo.token)');
  return { server, repo, token };
}

async function readHead(ctx) {
  const url = `${apiBase(ctx.server, ctx.repo)}/branches/main`;
  const { text } = await getText(url, { ...ctx, timeoutMs: HEAD_TIMEOUT_MS });
  let id;
  try { id = JSON.parse(text)?.commit?.id; } catch { id = undefined; }
  if (typeof id !== 'string' || !SHA_RE.test(id)) throw new Error(`the answer of ${url} has no commit id of 40 hex`);
  return id;
}

/** The default git: spawnSync, at most GIT_TIMEOUT_MS; status is 0 only when the command ended well. */
function spawnGit(args, { cwd, env }) {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: GIT_TIMEOUT_MS });
  return { status: r.error ? -1 : r.status, stdout: r.stdout ?? '', stderr: r.error ? r.error.message : (r.stderr ?? '') };
}
const whyFailed = (r) => r.stderr.trim().replace(/\s+/g, ' ') || `exit ${r.status}`;

/**
 * Fetch main from our Git server into the checkout, with the job token: the objects only, no branch or tag moves.
 * --no-auto-maintenance: git's own clean-up after a fetch would run with the header in its environment.
 */
const FETCH = Object.freeze(['fetch', '--quiet', '--no-tags', '--no-auto-maintenance']);
async function fetchMain({ git, cwd, env, token, remote, sleep, err }) {
  const url = git(['ls-remote', '--get-url', remote], { cwd, env: cleanGitEnv(env, token) });
  if (url.status !== 0) throw new Error(`git ls-remote --get-url failed: ${whyFailed(url)}`);
  if (url.stdout.trim() !== remote) throw new Error(`the git config rewrites ${remote} to ${url.stdout.trim()} (insteadOf)`);
  const header = authHeader(token).split(' ').at(-1);
  for (let attempt = 1; ; attempt += 1) {
    const r = git([...FETCH, remote, 'refs/heads/main'], { cwd, env: tokenGitEnv(env, token, remote) });
    if (r.status === 0) return;
    const why = whyFailed(r).replaceAll(header, '***').replaceAll(token, '***'); // git prints what the server says
    if (attempt >= ATTEMPTS) throw new Error(`git fetch of main from ${remote} failed, ${ATTEMPTS} tries (last: ${why})`);
    err(`publish-guard: try ${attempt} of ${ATTEMPTS}: git fetch of main failed: ${why}; again in ${PAUSE_MS / 1000} s`);
    await sleep(PAUSE_MS);
  }
}

/** The ids of the commits of <head> that <sha> does not have, or null when <sha> is not an ancestor of <head>. */
function commitsSince(run, sha, head) {
  const anc = run(['merge-base', '--is-ancestor', sha, head]);
  if (anc.status === 1) return null;
  if (anc.status !== 0) throw new Error(`git merge-base failed: ${whyFailed(anc)}`);
  const list = run(['rev-list', `${sha}..${head}`]);
  if (list.status !== 0) throw new Error(`git rev-list failed: ${whyFailed(list)}`);
  const ids = list.stdout.split('\n').filter(Boolean);
  if (!ids.every((id) => SHA_RE.test(id))) throw new Error('git rev-list answered something else than commit ids');
  return ids;
}

/**
 * Every file that differs between two commits. For the files one commit changed, from = its first parent, `<id>^1` (a merge
 * commit: what the merge brought to main; no parent: an error). --no-renames: a file that moved is listed under both
 * names; -z: names as they are, not quoted.
 */
function changedFiles(run, from, to) {
  const r = run(['diff-tree', '-r', '-z', '--no-renames', '--name-only', from, to]);
  if (r.status !== 0) throw new Error(`git diff-tree of ${short(to)} failed: ${whyFailed(r)}`);
  return r.stdout.split('\0').filter(Boolean);
}

/**
 * remote, git: only the tests pass others (a local bare repo, a local http server, a fake git); the job runs main(argv)
 * alone. cwd: the checkout (the job's workspace).
 */
export async function main(argv, {
  env = process.env, cwd = process.cwd(), fetch = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  out = console.log, err = console.error, git = spawnGit, remote = OUR_REMOTE,
} = {}) {
  if (argv.length !== 1) {
    err('usage: node scripts/ci/publish-guard.mjs <sha>   (env FORGEJO_SERVER_URL, FORGEJO_REPOSITORY, FORGEJO_TOKEN, FORGEJO_EVENT_NAME, FORGEJO_REF)');
    return 2;
  }
  const [sha] = argv;
  if (!SHA_RE.test(sha)) { err(`publish-guard: the sha must be 40 lower-case hex, not ${JSON.stringify(sha)}`); return 2; }
  const event = env.FORGEJO_EVENT_NAME;
  const ref = env.FORGEJO_REF;
  if (!PUBLISH_RUNS.some(([e, r]) => e === event && r === ref)) {
    err(`publish-guard: REFUSED: event ${JSON.stringify(event ?? null)} on ref ${JSON.stringify(ref ?? null)} does not publish; only ${PUBLISH_RUNS.map(([e, r]) => `${e} on ${r}`).join(', ')}`);
    return 1;
  }
  let job;
  try {
    job = jobEnv(env);
  } catch (e) {
    err(`publish-guard: ${e.message}`);
    return 2;
  }
  const { server, repo, token } = job;
  const ctx = { server, repo, token, fetch, sleep, err };
  const host = new URL(server).host;
  let head;
  try {
    head = await readHead(ctx);
  } catch (e) {
    err(`publish-guard: RED: ${e.message}`);
    return 1;
  }
  if (head === sha) {
    out(`publish-guard: ${short(sha)} is the head of main on ${host}: go`);
    return 0;
  }
  // Main has moved on: publish only with the proof of points 1 to 3 of the header.
  let since;
  let files;
  try {
    const problem = jobProblem(env);
    if (problem) throw new Error(problem);
    await fetchMain({ git, cwd, env, token, remote, sleep, err });
    const run = (args) => git(args, { cwd, env: cleanGitEnv(env, token) });
    since = commitsSince(run, sha, head);
    if (since === null) {
      err(`publish-guard: REFUSED: this run built ${short(sha)}, which is not an ancestor of main on ${host} (now ${short(head)}): nothing is published here.`);
      return 1;
    }
    if (since.length < 1 || since.length > MAX_COMMITS) {
      err(`publish-guard: RED: main on ${host} is now ${short(head)}, ${since.length} commits after ${short(sha)} (1 to ${MAX_COMMITS} are read): no proof, nothing is published here.`);
      return 1;
    }
    files = [...since.flatMap((id) => changedFiles(run, `${id}^1`, id)), ...changedFiles(run, sha, head)];
  } catch (e) {
    err(`publish-guard: RED: main on ${host} is now ${short(head)}, and the commits since ${short(sha)} cannot be read whole: ${e.message}. Nothing is published here.`);
    return 1;
  }
  const site = files.find((f) => classify(f) === 'site');
  if (site) {
    err(`publish-guard: REFUSED: this run built ${short(sha)}, but main on ${host} is now ${short(head)}, and a commit since changed ${site}, a file of the site (${matchPath(SITE_PATHS, site)}). The run of that commit publishes it; nothing is published here.`);
    return 1;
  }
  const unknown = files.find((f) => classify(f) !== 'other');
  if (unknown) {
    err(`publish-guard: REFUSED: main on ${host} is now ${short(head)}, and a commit since ${short(sha)} changed ${unknown}, which neither SITE_PATHS nor NON_SITE_PATHS knows: no proof, nothing is published here.`);
    return 1;
  }
  out(`publish-guard: ${short(sha)} is an ancestor of the head of main on ${host} (${short(head)}), and the ${since.length} commit(s) since change no file of the site (${new Set(files).size} files, each in NON_SITE_PATHS): go`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
