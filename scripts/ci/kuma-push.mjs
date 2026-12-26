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
 * `up` says one thing more when the TK sync of this run kept homes on the site that TK no longer lists (its HOLD or
 * WARNING, 25 Dec 2026; the mark .tk-sync-held of scripts/sync-listings.mjs): the site is published and the run stays
 * green, but those homes are still for sale on it, and only the log of a green run said so. Kuma sends a message only
 * when its state CHANGES, so the script pushes up, down with the reason, up. It ends up on purpose: a monitor that a held
 * home keeps down would hide the next failed run, the next HOLD and "no run for 26 hours". A HOLD (more than a quarter of
 * the homes at once) is said in every run, a WARNING only in the daily one (GITHUB_EVENT_NAME=schedule).
 * Exit 0 = Kuma took it; 1 = it did not; 2 = a usage error.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SHA_RE = /^[0-9a-f]{40}$/;
const ATTEMPTS = 3;
const PAUSE_MS = 5000;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HELD_FILE = path.join(ROOT, '.tk-sync-held');
const MSG_MAX = 240;

/** The lines of the sync's mark; [] when nothing was held (no mark). A mark that cannot be read counts as a HOLD. */
function heldLines(file) {
  try { return fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean); } catch (e) {
    return e?.code === 'ENOENT' ? [] : [`sync HOLD: the mark cannot be read (${e?.code ?? 'error'})`];
  }
}

export function pushUrl(secret, { status, sha, runId, held = [] }) {
  const u = new URL(secret);
  u.search = '';
  u.hash = '';
  u.searchParams.set('status', status);
  u.searchParams.set('msg', held.length
    ? `site published, but homes that TK no longer lists are still on it (log of run ${runId}${held.length > 1 ? `, ${held.length} lines` : ''}). ${held[0]}`.slice(0, MSG_MAX)
    : `forgejo-site ${sha.slice(0, 7)} run ${runId}`);
  u.searchParams.set('ping', '');
  return u.toString();
}

export async function main(argv, {
  env = process.env, fetch = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), out = console.log, err = console.error, heldFile = HELD_FILE,
} = {}) {
  if (argv.length !== 3) { err('usage: node scripts/ci/kuma-push.mjs <up|down> <sha> <run id>   (env BONA_SITE_KUMA_PUSH_URL)'); return 2; }
  const [status, sha, runId] = argv;
  if (status !== 'up' && status !== 'down') { err(`kuma-push: the status is up or down, not ${JSON.stringify(status)}`); return 2; }
  if (!SHA_RE.test(sha)) { err('kuma-push: the sha must be 40 lower-case hex'); return 2; }
  if (!/^[0-9]+$/.test(runId)) { err('kuma-push: the run id must be a number'); return 2; }
  const secret = String(env.BONA_SITE_KUMA_PUSH_URL ?? '');
  if (!secret) { err('kuma-push: BONA_SITE_KUMA_PUSH_URL is not set (the Forgejo secret with the monitor\'s push URL)'); return 1; }
  const lines = status === 'up' ? heldLines(heldFile) : [];
  const held = env.GITHUB_EVENT_NAME === 'schedule' || lines.some((l) => l.startsWith('sync HOLD')) ? lines : [];
  let url; let alarm;
  try {
    url = pushUrl(secret, { status, sha, runId });
    alarm = pushUrl(secret, { status: 'down', sha, runId, held });
    if (!url.startsWith('https://')) throw new Error('not https');
  } catch {
    err('kuma-push: BONA_SITE_KUMA_PUSH_URL must be an https:// push URL (its value is not shown)');
    return 1;
  }
  const send = async (to, name, attempts = ATTEMPTS) => {
    for (let attempt = 1; ; attempt += 1) {
      let why;
      try {
        const res = await fetch(to, { method: 'GET', signal: AbortSignal.timeout(30_000) });
        const text = await res.text();
        let j = null;
        try { j = JSON.parse(text); } catch { j = null; }
        if (res.status === 200 && j?.ok === true) {
          out(`kuma-push: ${name} sent (forgejo-site ${sha.slice(0, 7)} run ${runId})`);
          return true;
        }
        why = `HTTP ${res.status}${j && typeof j.msg === 'string' ? `: ${j.msg.slice(0, 200)}` : j?.ok === false ? ': ok false' : ''}`;
        if (res.status < 500) { err(`kuma-push: Kuma did not take ${name}: ${why}`); return false; }
      } catch (e) {
        why = e?.cause?.code ?? e?.name ?? 'error';
      }
      if (attempt >= attempts) { err(`kuma-push: ${name} not sent after ${attempts} tries (last: ${why})`); return false; }
      err(`kuma-push: try ${attempt} of ${attempts}: ${why}; again in ${PAUSE_MS / 1000} s`);
      await sleep(PAUSE_MS);
    }
  };
  let told = true;
  if (held.length) {
    for (const l of held) out(`kuma-push: still on the site: ${l}`);
    told = await send(url, 'up') && await send(alarm, 'the alarm about held homes');
  }
  return await send(url, status) && told ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
