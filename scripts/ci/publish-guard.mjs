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
 *   1. GET compare/<head>...<sha> answers 0 commits: <sha> is an ancestor of the head (not another branch, not a
 *      rewritten main);
 *   2. GET compare/<sha>...<head> lists the commits since and the files each one changed (Forgejo 15: `files` is every
 *      commit's file list, one after another; a merge commit's list is its diff to its first parent). The answer must be
 *      whole: `total_commits` = the number of `commits`, at least 1 and at most MAX_COMMITS, `files` = the per-commit
 *      lists end to end, no paging header. Read live on 22 Dec 2026: 251 commits in one answer, and every file of
 *      `git diff --name-only` of that range was in it (a file that a commit added and a later one removed is in it too:
 *      more to check, never less);
 *   3. every file is known and not of the site: it matches NON_SITE_PATHS and no SITE_PATHS entry. A site file means a
 *      newer commit changed the site, and the run of that commit publishes it: REFUSED here. A path that neither list
 *      knows (a new top-level folder) is REFUSED as well: scripts/test/site-paths.test.mjs makes every file of the repo
 *      fall in one of the two lists, so a new folder is sorted on its pull request.
 * A failed or timed-out request, an answer of another shape, or any doubt is red; nothing is published then. The second
 * half of "never an older site over a newer one" is in publish-pages-branch.mjs (the build.json on gh-pages must be an
 * ancestor).
 *
 * A network error or a 5xx is tried 3 times in all, 5 s apart; any other answer that is not 200 is red at once.
 * Exit 0 = go; 1 = refused or no proof; 2 = a usage error. The token is sent only over https and never printed.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
/** The longest range of commits since <sha> the guard reads in one answer (251 read whole, live, on 22 Dec 2026). */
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
const COMPARE_TIMEOUT_MS = 60_000;
const short = (s) => s.slice(0, 7);

/**
 * One GET with the job token: the 200 answer's text and headers. A network error or a 5xx is tried again (ATTEMPTS in
 * all, PAUSE_MS apart); any other status throws at once. Also used by site-plan.mjs (the step before the build).
 */
export async function getText(url, { token, fetch, sleep, err, timeoutMs }) {
  for (let attempt = 1; ; attempt += 1) {
    let res;
    let why;
    try {
      res = await fetch(url, { method: 'GET', headers: { authorization: `token ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 200) return { text: await res.text(), headers: res.headers };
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

/** compare/<from>...<to>: the commits and files, checked whole (point 2 of the header), or an error. */
async function readCompare(ctx, from, to) {
  const url = `${apiBase(ctx.server, ctx.repo)}/compare/${from}...${to}`;
  const { text, headers } = await getText(url, { ...ctx, timeoutMs: COMPARE_TIMEOUT_MS });
  const paged = ['link', 'x-total-count', 'x-hasmore'].filter((h) => headers?.get?.(h) != null);
  if (paged.length) throw new Error(`the answer of ${url} is paged (${paged.join(', ')}): no whole list`);
  let c;
  try { c = JSON.parse(text); } catch { c = undefined; }
  const n = c?.total_commits;
  if (!Number.isInteger(n) || n < 0 || !Array.isArray(c?.commits) || c.commits.length !== n || !Array.isArray(c?.files)) {
    throw new Error(`the answer of ${url} is not a whole compare (total_commits, commits, files)`);
  }
  // Every commit carries its own list (none missing, none null), and `files` is exactly those lists end to end, name
  // for name (review round 1: a count alone, or a missing list counted as empty, could pass a cut answer).
  const perCommit = [];
  for (const cm of c.commits) {
    if (!Array.isArray(cm?.files)) throw new Error(`the answer of ${url} has a commit without a list of files`);
    for (const f of cm.files) perCommit.push(f?.filename);
  }
  const files = c.files.map((f) => f?.filename);
  if (![...files, ...perCommit].every((f) => typeof f === 'string' && f !== '')) throw new Error(`the answer of ${url} has a file without a name`);
  if (perCommit.length !== files.length || perCommit.some((f, i) => f !== files[i])) {
    throw new Error(`the answer of ${url} lists ${files.length} files, its commits ${perCommit.length}, not the same names: cut`);
  }
  return { commits: n, files };
}

export async function main(argv, {
  env = process.env, fetch = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), out = console.log, err = console.error,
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
  try {
    const back = await readCompare(ctx, head, sha);
    if (back.commits !== 0) {
      err(`publish-guard: REFUSED: this run built ${short(sha)}, which is not an ancestor of main on ${host} (now ${short(head)}): nothing is published here.`);
      return 1;
    }
    since = await readCompare(ctx, sha, head);
  } catch (e) {
    err(`publish-guard: RED: main on ${host} is now ${short(head)}, and the commits since ${short(sha)} cannot be read whole: ${e.message}. Nothing is published here.`);
    return 1;
  }
  if (since.commits < 1 || since.commits > MAX_COMMITS) {
    err(`publish-guard: RED: main on ${host} is now ${short(head)}, ${since.commits} commits after ${short(sha)} (1 to ${MAX_COMMITS} are read): no proof, nothing is published here.`);
    return 1;
  }
  const site = since.files.find((f) => classify(f) === 'site');
  if (site) {
    err(`publish-guard: REFUSED: this run built ${short(sha)}, but main on ${host} is now ${short(head)}, and a commit since changed ${site}, a file of the site (${matchPath(SITE_PATHS, site)}). The run of that commit publishes it; nothing is published here.`);
    return 1;
  }
  const unknown = since.files.find((f) => classify(f) !== 'other');
  if (unknown) {
    err(`publish-guard: REFUSED: main on ${host} is now ${short(head)}, and a commit since ${short(sha)} changed ${unknown}, which neither SITE_PATHS nor NON_SITE_PATHS knows: no proof, nothing is published here.`);
    return 1;
  }
  out(`publish-guard: ${short(sha)} is an ancestor of the head of main on ${host} (${short(head)}), and the ${since.commits} commit(s) since change no file of the site (${new Set(since.files).size} files, each in NON_SITE_PATHS): go`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
