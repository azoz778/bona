#!/usr/bin/env node
/**
 * A Chrome for the fact sheets on our own CI (.forgejo/workflows/site.yml, the step right before `Fact sheets`).
 *
 *   node scripts/ci/chrome-for-testing.mjs || true
 *
 * The runner image of the 'ci' lane has no Chrome (22 Dec 2026: `factsheet.no_chrome listings 32`), and the decision
 * of 22 Dec 2026 is to fix that in the repo, not on the runner hosts. This script fetches ONE pinned build of Chrome
 * for Testing (CFT_VERSION, CFT_URL, CFT_BYTES, CFT_SHA256 below; no `npx @puppeteer/browsers`: every step of the job
 * has the job token in its environment, and npx would pull npm packages that are not pinned), then:
 *   1. downloads it with fetch: only from storage.googleapis.com over https (a redirect elsewhere is not followed),
 *      at most MAX_DOWNLOAD_BYTES, into a new folder under $RUNNER_TEMP (os.tmpdir() without it), hashing while it
 *      streams; a size or sha256 other than the pin = not used;
 *   2. unpacks it with `python3 -I -c UNPACK_PY` (an argument array, no shell, no new dependency): every entry is
 *      checked before any file is written (inside the folder, a file or a folder, UNPACK_MAX_BYTES in all), and the
 *      unix mode bits are kept without group/other write;
 *   3. installs Chrome's libraries inside the job container (the container is thrown away after the job):
 *      `apt-get -o Dpkg::Use-Pty=0 update`, then `apt-get -o Dpkg::Use-Pty=0 satisfy -y --no-install-recommends
 *      "<deb.deps, one line = one dependency>"` with DEBIAN_FRONTEND=noninteractive (no pty: a kill reaches dpkg); a
 *      failed update does not stop it (satisfy runs and decides; the final line or the warning names the update);
 *   4. proves it: `<chrome> --version` must print exactly `Google Chrome for Testing <CFT_VERSION>`;
 *   5. only then appends `BONA_FACTSHEET_CHROME=<absolute binary>` to the file named by GITHUB_ENV (or FORGEJO_ENV),
 *      which scripts/factsheets/build.mjs findChrome reads first, and prints ONE line with the version and the seconds
 *      of each part.
 * Limits: every part has its own time limit (LIMITS) and gets at most what is left of BUDGET_MS (5 minutes); STEP_MAX_MS
 * (6 minutes) is the hard stop of the command line, which site.yml's job limit counts (site-workflow.test.mjs).
 * Runs only on Linux x64, as root, inside a container (/.dockerenv or /run/.containerenv: the CI job's container, never a
 * runner host), and only when RUNNER_TEMP has MIN_FREE_BYTES (1 GiB) free; the download is written to disk only as it
 * was hashed. Its work folder (`bona-cft-XXXXXX`, made by itself) is removed on every failure, time-out, the hard stop
 * and a crash, so a failed run leaves nothing; a good run keeps only the unpacked Chrome. Every failure is ONE `::warning title=Chrome for Testing::`
 * line and exit 0: the site build goes on, and the fact-sheet step says it found no Chrome. The child processes get the
 * job's environment without its tokens and secrets; their output is read, not printed (only the last line of an error).
 * Nothing prints the environment.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CFT_VERSION = '159.0.8154.112';
export const CFT_HOST = 'storage.googleapis.com';
export const CFT_URL = `https://${CFT_HOST}/chrome-for-testing-public/${CFT_VERSION}/linux64/chrome-linux64.zip`;
export const CFT_BYTES = 209_036_698;
export const CFT_SHA256 = '6b10f4a9d82f26bff4c2ad4884f3ff955245de7cd8c9ec0745eee485fdd2f4eb';
/** The download stops past the pinned size plus this (the exact size is checked after it anyway). */
export const DOWNLOAD_SLACK_BYTES = 1024 * 1024;
export const MAX_DOWNLOAD_BYTES = CFT_BYTES + DOWNLOAD_SLACK_BYTES;
/** The 309 entries are 432,772,500 bytes (412 MiB) unpacked; more than this is refused before a file is written. */
export const UNPACK_MAX_BYTES = 512 * 1024 * 1024;
export const PIN = Object.freeze({ version: CFT_VERSION, url: CFT_URL, bytes: CFT_BYTES, sha256: CFT_SHA256, unpackMaxBytes: UNPACK_MAX_BYTES });
/** Free space RUNNER_TEMP must have before the download: the zip (209 MB) + the unpacked tree (413 MB) + room for apt. */
export const MIN_FREE_BYTES = 1024 ** 3;

/** All parts together; each part gets at most what is left of it. */
export const BUDGET_MS = 5 * 60_000;
/** The step's hard stop (cli): whatever still runs then is killed and the process ends with 0. site.yml counts it. */
export const STEP_MAX_MS = BUDGET_MS + 60_000;
export const LIMITS = Object.freeze({
  budgetMs: BUDGET_MS,
  downloadMs: 3 * 60_000,
  unpackMs: 2 * 60_000,
  aptUpdateMs: 2 * 60_000,
  aptSatisfyMs: 4 * 60_000,
  versionMs: 30_000,
});
export const MAX_REDIRECTS = 3;
/** Before each apt-get command: no pty for dpkg, so dpkg stays in apt-get's process group (see killTree). */
export const APT_OPTS = Object.freeze(['-o', 'Dpkg::Use-Pty=0']);
/** How long a child that has exited may keep its pipes open (a descendant holding them) before its group is killed. */
export const GRACE_MS = 2000;
const MAX_DEP_LINES = 200;
const MAX_DEPS_FILE_BYTES = 64 * 1024;
const TAIL_BYTES = 4096;

/**
 * The unpack, run as `python3 -I -c UNPACK_PY <zip> <folder> <max bytes>` (-I: no PYTHON* variables, no user site, no
 * script or current folder on the import path). First pass: every entry must land inside the folder (no absolute name,
 * no backslash, no `..` out of it, not the folder itself), be a file or a folder (no link, no device), and all of them
 * together at most <max bytes>; else it exits 1 and writes nothing. Second pass: writes them (a file that exists is an
 * error), with the entry's mode bits less group/other write (0644 when the entry has none).
 */
export const UNPACK_PY = String.raw`
import os, shutil, stat, sys, zipfile
src, dest, limit = sys.argv[1], sys.argv[2], int(sys.argv[3])
root = os.path.realpath(dest)
def inside(name):
    if not name or name.startswith('/') or '\\' in name or '\0' in name:
        return None
    p = os.path.realpath(os.path.join(root, name))
    return p if p.startswith(root + os.sep) else None
try:
    with zipfile.ZipFile(src) as z:
        entries = z.infolist()
        total = 0
        for e in entries:
            if inside(e.filename) is None:
                sys.exit('refused: an entry outside the folder')
            if stat.S_IFMT(e.external_attr >> 16) not in (0, stat.S_IFREG, stat.S_IFDIR):
                sys.exit('refused: an entry that is not a file or a folder')
            total += e.file_size
        if total > limit:
            sys.exit('refused: the files are bigger than the limit')
        for e in entries:
            p = inside(e.filename)
            if e.is_dir():
                os.makedirs(p, exist_ok=True)
                continue
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with z.open(e) as f, open(p, 'xb') as o:
                shutil.copyfileobj(f, o, 1 << 20)
            os.chmod(p, ((e.external_attr >> 16) & 0o777 & ~0o022) or 0o644)
except Exception as exc:
    sys.exit('unpack error: ' + type(exc).__name__)
print(len(entries))
`;

/* ---- pure helpers ---- */

const PKG = '[a-z0-9][a-z0-9+.-]+';
const VER = '\\((?:<<|<=|=|>=|>>)\\s*[A-Za-z0-9.+:~-]+\\)';
const ONE_DEP = `${PKG}(?:\\s*${VER})?`;
/** One line of deb.deps: a package with an optional version, or alternatives of such joined by `|`. */
export const DEP_LINE_RE = new RegExp(`^${ONE_DEP}(?:\\s*\\|\\s*${ONE_DEP})*$`);

/** The dependencies of deb.deps, one per line (alternatives kept as one); throws on a line apt-get would read otherwise. */
export function parseDebDeps(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (lines.length === 0) throw new Error('deb.deps lists no package');
  if (lines.length > MAX_DEP_LINES) throw new Error(`deb.deps has more than ${MAX_DEP_LINES} lines`);
  for (const l of lines) {
    if (!DEP_LINE_RE.test(l)) throw new Error(`deb.deps has a line apt-get would not read as one dependency: ${l.slice(0, 80)}`);
  }
  return lines;
}

const SAFE_PATH_RE = /^\/[A-Za-z0-9._/-]+$/;
/** The line for the GITHUB_ENV file. Only a plain absolute path: nothing that could end the line or start a heredoc. */
export function envLine(bin) {
  if (typeof bin !== 'string' || !SAFE_PATH_RE.test(bin) || bin.split('/').includes('..')) {
    throw new Error('the Chrome path is not a plain absolute path');
  }
  return `BONA_FACTSHEET_CHROME=${bin}\n`;
}

/** A redirect is followed only to https://storage.googleapis.com (no port, no user). */
export function allowedRedirect(u) {
  return u instanceof URL && u.protocol === 'https:' && u.hostname === CFT_HOST && u.port === '' && u.username === '' && u.password === '';
}

const SECRET_NAME_RE = /TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL|AUTH|KUMA_PUSH/i;
/** A secret value this long is also looked for inside other values (a URL with the token in it); a shorter one only as a whole. */
const SECRET_IN_VALUE_MIN = 16;
/**
 * The children's environment: the job's, without its tokens and secrets (none of them needs one), plus `extra`. A
 * variable goes when its name looks secret, and also when its value is the value of such a variable, or holds one of
 * SECRET_IN_VALUE_MIN characters or more (the token copied under another name; as pages-git.mjs cleanGitEnv does).
 */
export function childEnv(env, extra = {}) {
  const entries = Object.entries(env ?? {}).filter(([, v]) => typeof v === 'string');
  const secrets = entries.filter(([k, v]) => SECRET_NAME_RE.test(k) && v !== '').map(([, v]) => v);
  const carries = (v) => secrets.some((s) => v === s || (s.length >= SECRET_IN_VALUE_MIN && v.includes(s)));
  const kept = entries.filter(([k, v]) => !SECRET_NAME_RE.test(k) && !carries(v));
  return { ...Object.fromEntries(kept), ...extra };
}

/** One warning line. A line break would start a new workflow command, so whitespace runs become one space; % is escaped. */
export function warning(msg) {
  const text = String(msg).replace(/%/g, '%25').replace(/\s+/g, ' ').trim().slice(0, 600);
  return `::warning title=Chrome for Testing::${text}`;
}

const secs = (ms) => (ms / 1000).toFixed(1);
const minutes = (ms) => (Number.isInteger(ms / 60_000) ? String(ms / 60_000) : (ms / 60_000).toFixed(1));
const lastLine = (s) => String(s ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop()?.slice(0, 200) ?? '';
const errCode = (e) => String(e?.cause?.code ?? e?.code ?? e?.name ?? 'error').slice(0, 40);

const isExecutableFile = (p) => {
  try {
    if (!fs.statSync(p).isFile()) return false;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch { return false; }
};

/**
 * Kills the process group of a child started with detached: true; never another process. apt-get runs with
 * APT_OPTS (`-o Dpkg::Use-Pty=0`): without a pty apt starts dpkg without a new session, so dpkg and its maintainer
 * scripts stay in apt-get's group and this kill reaches them too (with the default pty, dpkg would escape it).
 */
function killTree(child) {
  try {
    if (Number.isInteger(child.pid) && child.pid > 1) process.kill(-child.pid, 'SIGKILL');
    else child.kill('SIGKILL');
  } catch {
    try { child.kill('SIGKILL'); } catch { /* gone */ }
  }
}

/**
 * One command, an argument array, no shell, its output read (the last TAIL_BYTES of each), killed after `timeoutMs`.
 * Resolves `{ ok, reason, code, stdout, stderr }`; never rejects.
 */
export function runCmd(cmd, args, { timeoutMs, env, spawnImpl = spawn, kill = killTree, track = () => () => {}, graceMs = GRACE_MS }) {
  return new Promise((resolve) => {
    let child = null;
    let untrack = () => {};
    let stdout = '';
    let stderr = '';
    let done = false;
    let exited = null;
    let grace = null;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      untrack();
      resolve({ ...r, stdout, stderr });
    };
    const settle = () => {
      const { code, signal } = exited ?? { code: child?.exitCode ?? null, signal: child?.signalCode ?? null };
      finish(code === 0 ? { ok: true, code } : { ok: false, code, reason: signal ? `signal ${signal}` : `exit ${code}` });
    };
    const timer = setTimeout(() => { if (child) kill(child); finish({ ok: false, reason: 'timeout' }); }, Math.max(1, timeoutMs));
    try {
      child = spawnImpl(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, shell: false, env });
    } catch (e) {
      finish({ ok: false, reason: 'spawn_error', code: errCode(e) });
      return;
    }
    untrack = track(child) ?? (() => {});
    child.stdout?.on?.('data', (d) => { stdout = (stdout + String(d)).slice(-TAIL_BYTES); });
    child.stderr?.on?.('data', (d) => { stderr = (stderr + String(d)).slice(-TAIL_BYTES); });
    child.on('error', (e) => finish({ ok: false, reason: 'spawn_error', code: errCode(e) }));
    // 'close' comes once the output is read. A descendant that keeps a pipe open cannot hold the step: GRACE_MS after
    // 'exit' the child's process group (the descendants still in it) is killed, then the exit status decides.
    child.on('exit', (code, signal) => {
      if (done) return;
      exited = { code, signal };
      grace = setTimeout(() => { kill(child); settle(); }, Math.max(1, graceMs));
    });
    child.on('close', settle);
  });
}

/** Why a command failed, in words. */
function failed(label, r, timeoutMs) {
  if (r.reason === 'timeout') return `${label} did not end within ${secs(timeoutMs)} s`;
  if (r.reason === 'spawn_error') return `${label} could not start (${r.code})`;
  const tail = lastLine(r.stderr) || lastLine(r.stdout);
  return `${label} failed (${r.reason})${tail ? `: ${tail}` : ''}`;
}

/**
 * The download into `file`: redirects only to CFT_HOST (MAX_REDIRECTS at most), HTTP 200, the announced size (if any)
 * and the real size equal to the pin, at most pin.bytes + DOWNLOAD_SLACK_BYTES read, the sha256 of the bytes equal to
 * the pin. `{ ok: true, bytes }` or `{ ok: false, why }`; never rejects.
 */
async function download({ pin, fetchImpl, file, timeoutMs }) {
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, Math.max(1, timeoutMs));
  const cap = pin.bytes + DOWNLOAD_SLACK_BYTES;
  const no = (why) => ({ ok: false, why });
  let fh = null;
  try {
    let url = pin.url;
    let res;
    for (let hop = 0; ; hop += 1) {
      res = await fetchImpl(url, { redirect: 'manual', signal: ac.signal });
      if (res.status < 300 || res.status > 399) break;
      await res.body?.cancel?.().catch?.(() => {});
      let next = null;
      try { next = new URL(res.headers.get('location') ?? '', url); } catch { next = null; }
      if (!res.headers.get('location') || !allowedRedirect(next)) return no(`the download redirected away from ${CFT_HOST} (another host, no https, or no address): not followed.`);
      if (hop >= MAX_REDIRECTS) return no(`the download made too many redirects (more than ${MAX_REDIRECTS}).`);
      url = next.href;
    }
    if (res.status !== 200) {
      await res.body?.cancel?.().catch?.(() => {});
      return no(`the download answered HTTP ${res.status}.`);
    }
    const announced = res.headers.get('content-length');
    if (announced !== null && announced !== String(pin.bytes)) {
      await res.body?.cancel?.().catch?.(() => {});
      return no(`the server announced ${announced.slice(0, 20)} bytes, the pin is ${pin.bytes}: not downloaded.`);
    }
    if (!res.body) return no('the download had no body.');
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    fh = await fs.promises.open(file, 'wx', 0o600);
    // Leaving the loop cancels the body (the connection closes); an abort first would make that cancel throw.
    for await (const chunk of res.body) {
      bytes += chunk.byteLength;
      if (bytes > cap) break;
      hash.update(chunk);
      const { bytesWritten } = await fh.write(chunk);
      if (bytesWritten !== chunk.byteLength) return no('the download could not be written to disk in full.');
    }
    if (bytes > cap) return no(`the download passed ${cap} bytes (the pin is ${pin.bytes}): stopped.`);
    if (bytes !== pin.bytes) return no(`the download has ${bytes} bytes, the pin is ${pin.bytes}: not used.`);
    const hex = hash.digest('hex');
    if (hex !== pin.sha256) return no(`the download's sha256 is ${hex.slice(0, 12)}..., not the pinned ${pin.sha256.slice(0, 12)}...: not used.`);
    return { ok: true, bytes };
  } catch (e) {
    if (timedOut) return no(`the download did not end within ${secs(timeoutMs)} s.`);
    return no(`the download failed (${errCode(e)}).`);
  } finally {
    clearTimeout(timer);
    if (fh) await fh.close().catch(() => {});
  }
}

/** Docker writes /.dockerenv into every container, podman /run/.containerenv; a runner host has neither. */
export function isInContainer({ exists = fs.existsSync } = {}) {
  return exists('/.dockerenv') || exists('/run/.containerenv');
}

const WORK_NAME_RE = /^bona-cft-[A-Za-z0-9]{6}$/;
/**
 * Removes the work folder this script made (fs.mkdtempSync, `bona-cft-XXXXXX`), by its exact absolute path: never a
 * parent, a pattern or another name. Retries a moment while a child that was just killed lets go of it. True if removed.
 */
export function removeWork(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || path.normalize(dir) !== dir || !WORK_NAME_RE.test(path.basename(dir))) return false;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return true;
  } catch {
    return false;
  }
}

/** What the hard stop and a crash must clean up: the running children and the work folder of this run. */
export function makeRunState() {
  return { live: new Set(), work: null };
}
/** Kills each running child first (nothing writes into the folder after), then removes the work folder. */
export function cleanupRun(state, { kill = killTree } = {}) {
  for (const c of state.live) kill(c);
  state.live.clear();
  if (state.work) removeWork(state.work);
  state.work = null;
}

function readSmall(file) {
  const st = fs.statSync(file);
  if (!st.isFile() || st.size > MAX_DEPS_FILE_BYTES) throw new Error('not a small file');
  return fs.readFileSync(file, 'utf8');
}

/**
 * The whole step. Every outside thing comes in, so a test runs it with fakes.
 * @returns {Promise<{ ok: true, chrome: string, ms: object } | { ok: false, why: string }>} (never rejects)
 */
export async function main({
  env = process.env, platform = process.platform, arch = process.arch,
  isRoot = () => typeof process.getuid === 'function' && process.getuid() === 0, inContainer = isInContainer,
  fetchImpl = globalThis.fetch, spawnImpl = spawn, kill = killTree, track = () => () => {}, onWork = () => {}, now = Date.now,
  out = defaultOut, pin = PIN, limits = LIMITS, tmpdir = os.tmpdir, statfs = fs.statfsSync,
} = {}) {
  const t0 = now();
  const deadline = t0 + limits.budgetMs;
  const left = () => deadline - now();
  /** The folder this run made; removed on every failure, so a failed run leaves nothing (no zip, no unpacked tree). */
  let work = null;
  const refuse = (why) => {
    if (work) {
      removeWork(work);
      work = null;
      onWork(null);
    }
    out(warning(`${why} No Chrome for the fact sheets in this run.`));
    return { ok: false, why };
  };
  const run = (cmd, args, timeoutMs, extraEnv) => runCmd(cmd, args, { timeoutMs, env: childEnv(env, extraEnv), spawnImpl, kill, track });
  /** The time limit of the next part, or null when the budget is spent. */
  const part = (max) => (left() > 0 ? Math.min(max, left()) : null);
  const outOfTime = (what) => refuse(`out of time: the ${minutes(limits.budgetMs)}-minute budget ended before ${what}.`);
  try {
    if (platform !== 'linux' || arch !== 'x64') return refuse(`runs only on Linux x64, not ${platform} ${arch}: nothing fetched.`);
    if (isRoot() !== true) return refuse('needs root to install Chrome\'s libraries (the CI job runs as root): nothing fetched.');
    // The libraries go into the job's throw-away container, never onto a runner host (decision of 22 Dec 2026).
    if (inContainer() !== true) return refuse('runs only inside the job container (no /.dockerenv or /run/.containerenv): no system package on a runner host, nothing fetched.');
    const envFile = [env.GITHUB_ENV, env.FORGEJO_ENV].find((f) => typeof f === 'string' && f !== '');
    if (!envFile || !path.isAbsolute(envFile)) return refuse('neither GITHUB_ENV nor FORGEJO_ENV names an absolute file, so the next step could not see Chrome: nothing fetched.');
    const runnerTemp = typeof env.RUNNER_TEMP === 'string' && path.isAbsolute(env.RUNNER_TEMP);
    const base = runnerTemp ? env.RUNNER_TEMP : tmpdir();
    const where = runnerTemp ? 'RUNNER_TEMP' : 'the temporary folder';
    let free;
    try {
      const st = statfs(base);
      free = Number(st.bavail) * Number(st.bsize);
    } catch (e) {
      return refuse(`could not read the free space of ${where} (${errCode(e)}): nothing fetched.`);
    }
    if (!(free >= MIN_FREE_BYTES)) {
      const mib = (n) => (Math.floor((n / 2 ** 20) * 10) / 10).toFixed(1);
      return refuse(`${where} has ${mib(free)} MiB free, less than ${MIN_FREE_BYTES / 2 ** 20} MiB (zip + unpacked Chrome + room for apt): nothing fetched.`);
    }
    work = fs.mkdtempSync(path.join(base, 'bona-cft-'));
    onWork(work);
    const zip = path.join(work, 'chrome-linux64.zip');
    const dest = path.join(work, 'chrome');
    const bin = path.join(dest, 'chrome-linux64', 'chrome');
    let line;
    try { line = envLine(bin); } catch { return refuse('the work folder is not a plain path (letters, digits, . _ - /): nothing fetched.'); }
    const ms = {};

    // 1. download
    let t = now();
    const dlMs = part(limits.downloadMs);
    if (dlMs === null) return outOfTime('the download');
    const dl = await download({ pin, fetchImpl, file: zip, timeoutMs: dlMs });
    if (!dl.ok) return refuse(dl.why);
    ms.download = now() - t;

    // 2. unpack
    t = now();
    const unMs = part(limits.unpackMs);
    if (unMs === null) return outOfTime('unpacking');
    fs.mkdirSync(dest);
    const un = await run('python3', ['-I', '-c', UNPACK_PY, zip, dest, String(pin.unpackMaxBytes)], unMs);
    if (!un.ok) return refuse(`${failed('unpacking', un, unMs)}.`);
    fs.rmSync(zip, { force: true });
    if (!isExecutableFile(bin)) return refuse('the unpacked folder has no executable chrome-linux64/chrome.');
    let deps;
    try {
      deps = parseDebDeps(readSmall(path.join(dest, 'chrome-linux64', 'deb.deps')));
    } catch (e) {
      return refuse(/^deb\.deps/.test(e?.message) ? `${e.message}.` : 'the unpacked folder has no readable chrome-linux64/deb.deps.');
    }
    ms.unpack = now() - t;

    // 3. the libraries, inside the job container
    t = now();
    const apt = { DEBIAN_FRONTEND: 'noninteractive' };
    const upMs = part(limits.aptUpdateMs);
    if (upMs === null) return outOfTime('apt-get update');
    // A failed update (exit 100 when any one index, say an extra source of the runner image, cannot be fetched) does
    // not stop the step: the lists it did fetch may hold everything, so satisfy runs and its result decides.
    const up = await run('apt-get', [...APT_OPTS, 'update'], upMs, apt);
    const updateNote = up.ok ? '' : failed('apt-get update', up, upMs);
    const satMs = part(limits.aptSatisfyMs);
    if (satMs === null) return outOfTime(`apt-get satisfy${updateNote ? ` (${updateNote})` : ''}`);
    const sat = await run('apt-get', [...APT_OPTS, 'satisfy', '-y', '--no-install-recommends', deps.join(', ')], satMs, apt);
    if (!sat.ok) return refuse(`${failed('apt-get satisfy', sat, satMs)}${updateNote ? ` (after ${updateNote})` : ''}.`);
    ms.apt = now() - t;

    // 4. the proof
    t = now();
    const vMs = part(limits.versionMs);
    if (vMs === null) return outOfTime('chrome --version');
    const v = await run(bin, ['--version'], vMs);
    const want = `Google Chrome for Testing ${pin.version}`;
    if (!v.ok) return refuse(`${failed('chrome --version', v, vMs)}.`);
    const got = v.stdout.trim();
    if (got !== want) return refuse(`chrome --version printed "${got.replace(/\s+/g, ' ').slice(0, 80)}", not "${want}".`);
    ms.check = now() - t;

    // 5. name it to the next step
    try {
      fs.appendFileSync(envFile, line);
    } catch (e) {
      return refuse(`could not write the env file (${errCode(e)}).`);
    }
    // Success: the folder (only the unpacked Chrome now) stays for the next step; nothing may remove it from here on.
    work = null;
    onWork(null);
    out(`chrome-for-testing: ${want} ready in ${secs(now() - t0)} s (download ${secs(ms.download)} s for ${(dl.bytes / 1e6).toFixed(1)} MB, `
      + `unpack ${secs(ms.unpack)} s, apt ${secs(ms.apt)} s${updateNote ? ` [${updateNote}; satisfy decided]` : ''}, `
      + `check ${secs(ms.check)} s): BONA_FACTSHEET_CHROME=${bin}`);
    return { ok: true, chrome: bin, ms };
  } catch (e) {
    return refuse(`stopped by an error (${errCode(e)}).`);
  }
}

function defaultOut(line) {
  process.stdout.write(`${line}\n`);
}

/**
 * The command line: main, then exit 0 at once (a connection or a timer left open cannot keep the step alive). At
 * STEP_MAX_MS, or when main throws, whatever still runs is killed, the work folder is removed (cleanupRun), and the
 * process ends with 0 as well.
 */
export async function cli({
  mainImpl = main, exit = (code) => process.exit(code), hardStopMs = STEP_MAX_MS, out = defaultOut, kill = killTree, state = makeRunState(),
} = {}) {
  const track = (child) => { state.live.add(child); return () => state.live.delete(child); };
  const onWork = (dir) => { state.work = dir; };
  const hardStop = setTimeout(() => {
    cleanupRun(state, { kill });
    out(warning(`the step ran for ${minutes(hardStopMs)} minutes, its limit: stopped. No Chrome for the fact sheets in this run.`));
    exit(0);
  }, hardStopMs);
  try {
    await mainImpl({ out, track, onWork });
  } catch (e) {
    cleanupRun(state, { kill });
    out(warning(`stopped by an error (${errCode(e)}). No Chrome for the fact sheets in this run.`));
  } finally {
    clearTimeout(hardStop);
  }
  exit(0);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Nothing ends this step with an error status (the workflow adds `|| true` as well); a crash cleans up like a failure.
  const RUN = makeRunState();
  const crash = (e) => {
    cleanupRun(RUN);
    defaultOut(warning(`stopped by an error (${errCode(e)}). No Chrome for the fact sheets in this run.`));
    process.exit(0);
  };
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
  await cli({ state: RUN });
}
