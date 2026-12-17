#!/usr/bin/env node
/**
 * The last check on the built site before it is published (.forgejo/workflows/site.yml) or merged (ci.yml).
 *
 *   node scripts/ci/check-dist.mjs dist
 *
 * Red (exit 1) when:
 * - the SHA-256 of a file's bytes is one of the files of the withdrawn listing BONA-W009
 *   (scripts/ci/w009-denied-sha256.txt). Fail closed: the list must hold exactly 21 digests of 64 lower-case hex, one
 *   per line, no duplicate, else the check is red too. A file is caught by its bytes, whatever its name.
 *   The list holds digests of the bytes on purpose, not git object ids: an id would name the withdrawn files in a
 *   public repo that still has them in its old history.
 * - a file is 50 MiB or more (GitHub warns from 50 MiB and refuses a file of 100 MiB in a push);
 * - dist holds 900 MiB or more in all (a GitHub Pages site is at most 1 GB);
 * - dist is a symlink itself, has no file, or holds a symlink or a special file;
 * - dist holds a .gitattributes or a .gitignore at any depth: in the publish clone, `git add -A` would apply it and store
 *   other bytes than the ones checked here (text, eol, working-tree-encoding), or leave a file out. The checked bytes
 *   must be the published bytes.
 * Exit 2 for a usage error. It changes nothing.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DENIED_FILE = path.join(HERE, 'w009-denied-sha256.txt');
export const DENIED_COUNT = 21;
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 900 * 1024 * 1024;
const DIGEST_RE = /^[0-9a-f]{64}$/;
/** File names git reads from the work tree when it stores files: they change what `git add -A` stores. */
const GIT_FILES = new Set(['.gitattributes', '.gitignore']);
const LIST = 'w009-denied-sha256.txt';

/** The denied digests as a Set. Throws unless the text is exactly 21 lines of 64 lower-case hex with no duplicate. */
export function readDenied(text) {
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  const lines = body === '' ? [] : body.split('\n');
  if (lines.length !== DENIED_COUNT) {
    throw new Error(`${LIST} must hold exactly ${DENIED_COUNT} digests, one per line; it has ${lines.length} line(s)`);
  }
  const digests = new Set();
  for (const [i, line] of lines.entries()) {
    if (!DIGEST_RE.test(line)) throw new Error(`${LIST} line ${i + 1} is not 64 hex (lower case): ${JSON.stringify(line)}`);
    if (digests.has(line)) throw new Error(`${LIST} names ${line} twice`);
    digests.add(line);
  }
  return digests;
}

/** Every entry under dir that is not a folder, sorted by its path relative to dir (forward slashes). */
export function listFiles(dir) {
  const found = [];
  const walk = (abs, rel) => {
    for (const d of fs.readdirSync(abs, { withFileTypes: true })) {
      const a = path.join(abs, d.name);
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(a, r);
      else {
        const st = fs.lstatSync(a);
        found.push({ rel: r, abs: a, size: st.size, plain: st.isFile() });
      }
    }
  };
  walk(dir, '');
  return found.sort((x, y) => (x.rel < y.rel ? -1 : x.rel > y.rel ? 1 : 0));
}

const CHUNK = 1024 * 1024;

/** SHA-256 (hex) of one file's bytes, read in pieces of 1 MiB into one buffer, so memory stays flat. Throws on a read error. */
function sha256File(abs, buf) {
  const hash = createHash('sha256');
  const fd = fs.openSync(abs, 'r');
  try {
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function checkDist(dir, { denied, maxFile = MAX_FILE_BYTES, maxTotal = MAX_TOTAL_BYTES } = {}) {
  if (!(denied instanceof Set) || denied.size !== DENIED_COUNT) throw new Error(`checkDist needs the ${DENIED_COUNT} denied digests`);
  const problems = [];
  const entries = listFiles(dir);
  const files = entries.filter((f) => f.plain);
  let total = 0;
  let largest = { path: null, size: -1 };
  for (const f of entries) {
    const name = JSON.stringify(f.rel);
    const base = f.rel.slice(f.rel.lastIndexOf('/') + 1);
    if (GIT_FILES.has(base)) { problems.push(`${name}: a ${base} changes what git stores in the publish; dist must not hold one`); continue; }
    if (!f.plain) { problems.push(`${name}: not a plain file (a symlink or a special file); dist must hold plain files only`); continue; }
    if (f.size >= maxFile) problems.push(`${name}: ${f.size} bytes, the limit is under ${maxFile} bytes (GitHub warns at 50 MiB and refuses 100 MiB)`);
    total += f.size;
    if (f.size > largest.size) largest = { path: f.rel, size: f.size };
  }
  if (!files.length) problems.push(`${dir}: dist has no files`);
  if (total >= maxTotal) problems.push(`dist: ${total} bytes in all, the limit is under ${maxTotal} bytes (a GitHub Pages site is at most 1 GB)`);
  const buf = Buffer.allocUnsafe(CHUNK);
  for (const f of files) {
    const digest = sha256File(f.abs, buf);
    if (denied.has(digest)) {
      problems.push(`${JSON.stringify(f.rel)}: SHA-256 ${digest} is a file of the withdrawn listing BONA-W009 (scripts/ci/${LIST}); it must not be published`);
    }
  }
  return { problems, files: files.length, total, largest };
}

const mib = (n) => `${(n / 1024 / 1024).toFixed(1)} MiB`;

export function main(argv, { out = console.log, err = console.error, deniedFile = DENIED_FILE } = {}) {
  if (argv.length !== 1) {
    err('usage: node scripts/ci/check-dist.mjs <dist folder>');
    return 2;
  }
  const [dir] = argv;
  // lstat of the resolved path (no trailing slash), so a symlink at dist itself is seen and never followed.
  const st = fs.lstatSync(path.resolve(dir), { throwIfNoEntry: false });
  if (st?.isSymbolicLink()) {
    err(`check-dist: ${dir} is a symlink, not a folder; dist must be the build's own folder`);
    return 1;
  }
  if (!st?.isDirectory()) {
    err(`check-dist: ${dir} is not a folder`);
    return 1;
  }
  let result;
  try {
    const denied = readDenied(fs.readFileSync(deniedFile, 'utf8'));
    result = checkDist(dir, { denied });
  } catch (e) {
    err(`check-dist: RED: ${e.message}`);
    return 1;
  }
  const { problems, files, total, largest } = result;
  if (problems.length) {
    for (const p of problems) err(`check-dist: ${p}`);
    err(`check-dist: RED, ${problems.length} problem(s); this dist must not be published`);
    return 1;
  }
  out(`check-dist: ${files} file(s), ${mib(total)} in all, largest ${JSON.stringify(largest.path)} (${mib(largest.size)}); none of the ${DENIED_COUNT} W009 files`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
