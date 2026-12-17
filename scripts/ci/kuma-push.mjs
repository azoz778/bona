#!/usr/bin/env node
/**
 * Tell the Kuma push monitor of the site job how the publish went (DESIGN D4 3c/3d; apex mode only, see site.yml).
 *
 *   BONA_SITE_KUMA_PUSH_URL=<secret> node scripts/ci/kuma-push.mjs <up|down> <sha> <run id>
 *
 * The secret is the monitor's whole push URL (https://<kuma>/api/push/<token>?...). Its query goes; the script adds
 * status=<up|down>, msg="forgejo-site <sha7> run <id>" and an empty ping, sends one GET, and needs HTTP 200 with
 * "ok":true. A network error or a 5xx is tried 3 times in all, 5 s apart. The token is in the URL's path, so the URL
 * is never printed, and neither is the text of a network error (it can hold the URL); only its code.
 * Exit 0 = Kuma took it; 1 = it did not; 2 = a usage error.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SHA_RE = /^[0-9a-f]{40}$/;
const ATTEMPTS = 3;
const PAUSE_MS = 5000;

export function pushUrl(secret, { status, sha, runId }) {
  const u = new URL(secret);
  u.search = '';
  u.hash = '';
  u.searchParams.set('status', status);
  u.searchParams.set('msg', `forgejo-site ${sha.slice(0, 7)} run ${runId}`);
  u.searchParams.set('ping', '');
  return u.toString();
}

export async function main(argv, {
  env = process.env, fetch = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), out = console.log, err = console.error,
} = {}) {
  if (argv.length !== 3) { err('usage: node scripts/ci/kuma-push.mjs <up|down> <sha> <run id>   (env BONA_SITE_KUMA_PUSH_URL)'); return 2; }
  const [status, sha, runId] = argv;
  if (status !== 'up' && status !== 'down') { err(`kuma-push: the status is up or down, not ${JSON.stringify(status)}`); return 2; }
  if (!SHA_RE.test(sha)) { err('kuma-push: the sha must be 40 lower-case hex'); return 2; }
  if (!/^[0-9]+$/.test(runId)) { err('kuma-push: the run id must be a number'); return 2; }
  const secret = String(env.BONA_SITE_KUMA_PUSH_URL ?? '');
  if (!secret) { err('kuma-push: BONA_SITE_KUMA_PUSH_URL is not set (the Forgejo secret with the monitor\'s push URL)'); return 1; }
  let url;
  try {
    url = pushUrl(secret, { status, sha, runId });
    if (!url.startsWith('https://')) throw new Error('not https');
  } catch {
    err('kuma-push: BONA_SITE_KUMA_PUSH_URL must be an https:// push URL (its value is not shown)');
    return 1;
  }
  for (let attempt = 1; ; attempt += 1) {
    let why;
    try {
      const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(30_000) });
      const text = await res.text();
      let j = null;
      try { j = JSON.parse(text); } catch { j = null; }
      if (res.status === 200 && j?.ok === true) {
        out(`kuma-push: ${status} sent (forgejo-site ${sha.slice(0, 7)} run ${runId})`);
        return 0;
      }
      why = `HTTP ${res.status}${j && typeof j.msg === 'string' ? `: ${j.msg.slice(0, 200)}` : j?.ok === false ? ': ok false' : ''}`;
      if (res.status < 500) { err(`kuma-push: Kuma did not take ${status}: ${why}`); return 1; }
    } catch (e) {
      why = e?.cause?.code ?? e?.name ?? 'error';
    }
    if (attempt >= ATTEMPTS) { err(`kuma-push: ${status} not sent after ${ATTEMPTS} tries (last: ${why})`); return 1; }
    err(`kuma-push: try ${attempt} of ${ATTEMPTS}: ${why}; again in ${PAUSE_MS / 1000} s`);
    await sleep(PAUSE_MS);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
