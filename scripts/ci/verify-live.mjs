#!/usr/bin/env node
/**
 * Proof that the publish arrived (DESIGN-v5 D5-5). Run by .forgejo/workflows/site.yml right after
 * publish-pages-branch.mjs.
 *
 *   FORGEJO_SERVER_URL=... FORGEJO_REPOSITORY=... FORGEJO_TOKEN=... \
 *     BONA_SITE_MODE=<vars.BONA_SITE_MODE> BONA_SITE_PUSHED_COMMIT=<id> node scripts/ci/verify-live.mjs dist
 *
 * Shadow mode (BONA_SITE_MODE is anything but "apex": GitHub Pages still serves the site from deploy.yml):
 *   1. gh-pages on OUR Git server is the commit publish-pages-branch.mjs pushed (its step output): one
 *      `git ls-remote <our address> refs/heads/gh-pages` with the job token (pages-git.mjs tokenGitEnv: the token only
 *      as a header in git config from the environment, never on a command line). The job must run for azoz778/bona
 *      on our Git server (pages-git.mjs jobProblem), as for the publish.
 *   2. The copy job on the main PC takes it to GitHub: `git ls-remote https://github.com/azoz778/bona.git
 *      refs/heads/gh-pages` with no sign-in (pages-git.mjs anonGitEnv), every 15 s for at most 15 minutes, until it is
 *      the same commit. The copy job runs every minute; the main PC off, asleep, or the copy refused (Kuma "homelab
 *      github-copy" DOWN) ends the run red after 15 minutes. GitHub asking for a sign-in (the repo is private: shadow
 *      mode cannot read it then; plan point A2 4 (b)) is red at once.
 *   Only a run that passes both prints the line that starts with "verify-live: shadow" (the plan counts a shadow run
 *   by that line); the lines before it start otherwise. site.yml then runs no IndexNow and no Kuma push.
 * Apex mode (BONA_SITE_MODE=apex, set after the owner switched Pages to the branch gh-pages):
 *   GET https://bona-real-estate.com/build.json?run=<run id>&poll=<n> with cache-control: no-cache, every 15 s for at
 *   most 20 minutes (the copy adds up to ~2 minutes, GitHub's own publish step follows), until the body has the sha AND
 *   the build marker of dist/build.json. A new query on each poll, so a cache in front of Pages cannot keep answering
 *   the first, older copy. Timeout = red (and site.yml sends Kuma down).
 * "apex" is matched without regard to case, as the workflow's `vars.BONA_SITE_MODE == 'apex'` compares, so the script
 * and the steps that run only in apex mode never disagree.
 * The addresses are fixed. Only the tests pass others, through main()'s options (ourRemote, remote, baseUrl); the job
 * runs main(argv) alone, so nothing in its environment can change where the proof is read.
 * Exit 0 = proven; 1 = red; 2 = a usage error.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OUR_REMOTE, GITHUB_REMOTE, BRANCH, jobProblem, cleanGitEnv, tokenGitEnv, anonGitEnv } from './pages-git.mjs';

export { OUR_REMOTE };
export const SHADOW_REMOTE = GITHUB_REMOTE;
export const APEX_BASE = 'https://bona-real-estate.com';
export const POLL_MS = 15_000;
export const SHADOW_MAX_MS = 15 * 60 * 1000;
export const APEX_MAX_MS = 20 * 60 * 1000;
const GIT_TIMEOUT_MS = 60_000;
const SHA_RE = /^[0-9a-f]{40}$/;
/** What git says when the server wants a sign-in and no prompt is allowed: GitHub for a private repo. */
const SIGN_IN_RE = /could not read Username|Authentication failed|terminal prompts disabled/i;
const short = (s) => s.slice(0, 7);

class Red extends Error {}

export function isApex(mode) {
  return typeof mode === 'string' && mode.toLowerCase() === 'apex';
}

function readBuildJson(file) {
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Red(`${file} cannot be read (${e.code ?? 'not JSON'})`); }
  if (typeof j?.sha !== 'string' || !SHA_RE.test(j.sha) || typeof j.build !== 'string' || !/^[0-9]+-[0-9a-f]{8}$/.test(j.build)) {
    throw new Red(`${file} is not {"sha":"<40 hex>","build":"<run id>-<8 hex>"}`);
  }
  return j;
}

/**
 * Ask every POLL_MS until attempt(n) says done, for at most maxMs. A match on the last poll counts even when its answer
 * comes a few seconds after the limit (Codex C6, round 1): a late right answer is right; a cut-off there would only
 * turn a correct run red. attempt returns { done: true } or { seen: '<what it saw>' }, or throws Red to stop at once.
 */
async function poll(maxMs, what, attempt, { sleep, now, err }) {
  const start = now();
  for (let n = 1; ; n += 1) {
    const r = await attempt(n);
    const waited = now() - start;
    if (r.done) return { n, secs: Math.round(waited / 1000) };
    if (waited + POLL_MS > maxMs) {
      throw new Red(`TIMEOUT: after ${Math.round(waited / 1000)} s and ${n} polls, ${what} (last: ${r.seen})`);
    }
    err(`verify-live: poll ${n}: ${r.seen}; again in ${POLL_MS / 1000} s`);
    await sleep(POLL_MS);
  }
}

/** The commit of gh-pages on `remote` ('' when there is no such branch), or { error } when git failed. */
function readBranch(remote, cwd, env) {
  const r = spawnSync('git', ['ls-remote', remote, `refs/heads/${BRANCH}`], { cwd, env, encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
  if (r.error || r.status !== 0) return { error: (r.stderr || r.error?.message || `git exit ${r.status}`).trim() };
  const line = r.stdout.split('\n').find((l) => l.endsWith(`\trefs/heads/${BRANCH}`));
  return { commit: line ? line.split('\t')[0] : '' };
}

function noRewrite(remote, cwd, env, what) {
  const url = spawnSync('git', ['ls-remote', '--get-url', remote], { cwd, env, encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
  if (url.status !== 0) throw new Red(`git ls-remote --get-url failed: ${(url.stderr || '').trim()}`);
  if (url.stdout.trim() !== remote) throw new Red(`the git config rewrites ${remote} to ${url.stdout.trim()} (insteadOf); this would not read ${what}`);
}

async function shadow(env, cwd, { ourRemote, remote, sleep, now, out, err }) {
  const commit = String(env.BONA_SITE_PUSHED_COMMIT ?? '');
  if (!SHA_RE.test(commit)) throw new Red(`BONA_SITE_PUSHED_COMMIT must be the 40-hex commit the publish step pushed, not ${JSON.stringify(commit)}`);
  const problem = jobProblem(env);
  if (problem) throw new Red(problem);
  const token = String(env.FORGEJO_TOKEN);

  // 1. Our Git server, with the job token.
  noRewrite(ourRemote, cwd, cleanGitEnv(env, token), 'our Git server');
  const ours = readBranch(ourRemote, cwd, tokenGitEnv(env, token, ourRemote));
  if (ours.error) throw new Red(`reading ${BRANCH} on ${ourRemote} failed: ${ours.error}`);
  if (ours.commit !== commit) {
    throw new Red(`${BRANCH} on ${ourRemote} is ${ours.commit || 'missing'}, not ${commit} (the commit this run pushed)`);
  }
  out(`verify-live: our Git server: ${BRANCH} is ${commit}, the commit this run pushed. Waiting for the copy job on the main PC to take it to GitHub (at most ${SHADOW_MAX_MS / 60_000} minutes).`);

  // 2. GitHub, with no sign-in, until the copy job has copied it.
  const genv = anonGitEnv(env, token, remote);
  noRewrite(remote, cwd, genv, 'GitHub');
  const { n, secs } = await poll(SHADOW_MAX_MS, `${BRANCH} on ${remote} is still not ${commit}: the copy job on the main PC did not copy it (the PC off or asleep, or the copy refused: see Kuma "homelab github-copy")`, async () => {
    const r = readBranch(remote, cwd, genv);
    if (r.error && SIGN_IN_RE.test(r.error)) {
      throw new Red(`GitHub asks for a sign-in to read ${remote} (the repo is private?); shadow mode reads it without one and cannot prove the copy: ${r.error}`);
    }
    if (r.error) return { seen: `git ls-remote failed: ${r.error}` };
    if (r.commit === commit) return { done: true };
    return { seen: r.commit ? `${BRANCH} on GitHub is ${short(r.commit)}` : `no ${BRANCH} on GitHub` };
  }, { sleep, now, err });
  out(`verify-live: shadow (BONA_SITE_MODE is not apex): ${BRANCH} on our Git server and on GitHub is ${commit}, the commit this run pushed (on GitHub after ${secs} s, poll ${n}). GitHub Pages does not serve this branch yet; no IndexNow, no Kuma push.`);
}

async function apex(expected, baseUrl, { fetch, sleep, now, out, err }) {
  const base = String(baseUrl).replace(/\/+$/, '');
  const runId = expected.build.split('-')[0];
  const { n, secs } = await poll(APEX_MAX_MS, `${base}/build.json still does not serve build ${expected.build}`, async (k) => {
    const url = `${base}/build.json?run=${runId}&poll=${k}`;
    try {
      const res = await fetch(url, { headers: { 'cache-control': 'no-cache', pragma: 'no-cache' }, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
      const text = await res.text();
      let j = null;
      try { j = JSON.parse(text); } catch { j = null; }
      if (res.status === 200 && j?.sha === expected.sha && j?.build === expected.build) return { done: true };
      return { seen: res.status === 200 && j ? `sha ${String(j.sha).slice(0, 7)} build ${j.build}` : `HTTP ${res.status}${res.status === 200 ? ', not JSON' : ''}` };
    } catch (e) {
      return { seen: e.cause?.code ?? e.name ?? 'error' };
    }
  }, { sleep, now, err });
  out(`verify-live: apex: ${base}/build.json serves sha ${short(expected.sha)} build ${expected.build} (poll ${n}, after ${secs} s)`);
}

export async function main(argv, {
  env = process.env, cwd = process.cwd(), fetch = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now, out = console.log, err = console.error, ourRemote = OUR_REMOTE, remote = SHADOW_REMOTE, baseUrl = APEX_BASE,
} = {}) {
  if (argv.length !== 1) {
    err('usage: node scripts/ci/verify-live.mjs <dist folder>   (env BONA_SITE_MODE, BONA_SITE_PUSHED_COMMIT; shadow mode: FORGEJO_SERVER_URL, FORGEJO_REPOSITORY, FORGEJO_TOKEN)');
    return 2;
  }
  try {
    const expected = readBuildJson(path.resolve(cwd, argv[0], 'build.json'));
    if (isApex(env.BONA_SITE_MODE)) await apex(expected, baseUrl, { fetch, sleep, now, out, err });
    else await shadow(env, cwd, { ourRemote, remote, sleep, now, out, err });
    return 0;
  } catch (e) {
    err(`verify-live: RED: ${e instanceof Red ? e.message : (e?.message ?? e)}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
