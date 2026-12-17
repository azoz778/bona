#!/usr/bin/env node
/**
 * Publish only the newest commit: the commit this run built must be the head of `main` on our Git server NOW.
 *
 *   FORGEJO_SERVER_URL=... FORGEJO_REPOSITORY=owner/repo FORGEJO_TOKEN=... FORGEJO_EVENT_NAME=... FORGEJO_REF=... \
 *     node scripts/ci/publish-guard.mjs <sha>
 *
 * First, without asking the server: the run's event and ref (site.yml passes forgejo.event_name and forgejo.ref) must
 * be exactly one of PUBLISH_RUNS, compared case-sensitively. site.yml's `if:` admits the same four, but Forgejo
 * compares strings there without regard to case, so a branch `Main` would pass it; here it is REFUSED.
 * .forgejo/workflows/site.yml runs it before the publish step, with the job's own token (forgejo.token). One GET of
 * `<server>/api/v1/repos/<owner>/<repo>/branches/main`; the answer's `commit.id` must equal <sha>. A run that waited in
 * the queue while main moved on is red here: the run of the newer commit publishes that one. The second half of
 * "never an older site over a newer one" is in publish-pages-branch.mjs (the build.json on gh-pages must be an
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
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ATTEMPTS = 3;
const PAUSE_MS = 5000;
const short = (s) => s.slice(0, 7);

async function readHead({ server, repo, token, fetch, sleep, err }) {
  const [owner, name] = repo.split('/');
  const url = `${server}/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/branches/main`;
  for (let attempt = 1; ; attempt += 1) {
    let res;
    let why;
    try {
      res = await fetch(url, { method: 'GET', headers: { authorization: `token ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
      if (res.status === 200) {
        const text = await res.text();
        let id;
        try { id = JSON.parse(text)?.commit?.id; } catch { id = undefined; }
        if (typeof id !== 'string' || !SHA_RE.test(id)) throw new Error(`the answer of ${url} has no commit id of 40 hex`);
        return id;
      }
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
  const server = String(env.FORGEJO_SERVER_URL ?? '').replace(/\/+$/, '');
  const repo = String(env.FORGEJO_REPOSITORY ?? '');
  const token = String(env.FORGEJO_TOKEN ?? '');
  if (!server) { err('publish-guard: FORGEJO_SERVER_URL is not set'); return 2; }
  if (!server.startsWith('https://')) { err('publish-guard: FORGEJO_SERVER_URL must be an https:// address (the job token goes with the request)'); return 2; }
  if (!REPO_RE.test(repo) || repo.split('/').some((p) => /^\.+$/.test(p))) { err(`publish-guard: FORGEJO_REPOSITORY must be owner/repo, not ${JSON.stringify(repo)}`); return 2; }
  if (!token) { err('publish-guard: FORGEJO_TOKEN is not set (the job token, forgejo.token)'); return 2; }
  let head;
  try {
    head = await readHead({ server, repo, token, fetch, sleep, err });
  } catch (e) {
    err(`publish-guard: RED: ${e.message}`);
    return 1;
  }
  if (head !== sha) {
    err(`publish-guard: REFUSED: this run built ${short(sha)}, but main on ${new URL(server).host} is now ${short(head)}. The run of the newer commit publishes it; nothing is published here.`);
    return 1;
  }
  out(`publish-guard: ${short(sha)} is the head of main on ${new URL(server).host}: go`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
