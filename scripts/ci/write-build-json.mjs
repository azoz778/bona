#!/usr/bin/env node
/**
 * dist/build.json: which commit a published site was built from, and which build it is.
 *
 *   node scripts/ci/write-build-json.mjs dist <sha> <run id>
 *
 * Writes {"sha":"<40 hex>","build":"<run id>-<8 random hex>"} and a newline. The `build` marker is new on every run,
 * also on the daily rebuild of the same commit, so scripts/ci/verify-live.mjs can tell this build from the one before.
 * No time stamp (the same commit gives the same files apart from this marker). scripts/ci/publish-pages-branch.mjs
 * reads the sha of the build.json on gh-pages to refuse an older build over a newer one. Run by
 * .forgejo/workflows/site.yml.
 * dist must be a real folder (a symlink is red). An existing dist/build.json is removed first, a symlink as the link
 * itself, and the new file is created exclusively (flag wx), so the write never lands on a file outside dist.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SHA_RE = /^[0-9a-f]{40}$/;
export const RUN_ID_RE = /^[0-9]+$/;

export function buildJson({ sha, runId, random = (n) => crypto.randomBytes(n) }) {
  if (typeof sha !== 'string' || !SHA_RE.test(sha)) throw new Error(`the sha must be 40 lower-case hex, not ${JSON.stringify(sha)}`);
  if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) throw new Error(`the run id must be a number, not ${JSON.stringify(runId)}`);
  return { sha, build: `${runId}-${random(4).toString('hex')}` };
}

/** beforeWrite: a step between the removal and the write, for the tests only (the job runs main(argv) alone). */
export function main(argv, { out = console.log, err = console.error, beforeWrite = () => {} } = {}) {
  if (argv.length !== 3) {
    err('usage: node scripts/ci/write-build-json.mjs <dist folder> <sha> <run id>');
    return 2;
  }
  const [dir, sha, runId] = argv;
  let json;
  try {
    json = buildJson({ sha, runId });
  } catch (e) {
    err(`write-build-json: ${e.message}`);
    return 2;
  }
  const st = fs.lstatSync(path.resolve(dir), { throwIfNoEntry: false });
  if (st?.isSymbolicLink()) {
    err(`write-build-json: ${dir} is a symlink, not a folder; dist must be the build's own folder`);
    return 1;
  }
  if (!st?.isDirectory()) {
    err(`write-build-json: ${dir} is not a folder (run npm run build first)`);
    return 1;
  }
  const file = path.join(dir, 'build.json');
  fs.rmSync(file, { force: true });
  beforeWrite(file);
  fs.writeFileSync(file, `${JSON.stringify(json)}\n`, { flag: 'wx' });
  out(`write-build-json: ${file} = sha ${json.sha.slice(0, 7)}, build ${json.build}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
