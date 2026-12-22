// scripts/ci/chrome-for-testing.mjs: the step of .forgejo/workflows/site.yml that gives the fact sheets a Chrome. The
// runner image has none (22 Dec 2026: `factsheet.no_chrome listings 32`), so the step fetches ONE pinned Chrome for
// Testing build (version, size and sha256 fixed in the script), unpacks it, installs its libraries in the job container
// and proves it with --version before it names it to the next step (BONA_FACTSHEET_CHROME in the GITHUB_ENV file).
// Every failure is one ::warning line, no env line and exit 0: the site build goes on without fact sheets.
// Fake fetch and spawn: no network, no apt, no Chrome; files only in a temporary folder of the test. The unpack code
// itself runs for real (python3) on small zips made here. One local test runs the real copy when BONA_CFT_ZIP names it
// (skipped otherwise, and skipped with the reason when this machine lacks Chrome's libraries).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import {
  CFT_VERSION, CFT_URL, CFT_HOST, CFT_BYTES, CFT_SHA256, MAX_DOWNLOAD_BYTES, UNPACK_MAX_BYTES, BUDGET_MS, STEP_MAX_MS,
  LIMITS, PIN, UNPACK_PY, MIN_FREE_BYTES, parseDebDeps, envLine, allowedRedirect, childEnv, warning, isInContainer, removeWork,
  makeRunState, cleanupRun, runCmd, GRACE_MS, main, cli,
} from '../ci/chrome-for-testing.mjs';

const TOKEN = 'job-token-value-7f3a';
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const WARN = '::warning title=Chrome for Testing::';

/** deb.deps of chrome-linux64.zip 159.0.8154.112, as Google ships it (read 22 Dec 2026). */
const DEB_DEPS = `ca-certificates
fonts-liberation
libasound2 (>= 1.0.17)
libatk-bridge2.0-0 (>= 2.5.3)
libatk1.0-0 (>= 2.11.90)
libatspi2.0-0 (>= 2.9.90)
libc6 (>= 2.25)
libcairo2 (>= 1.14.0)
libcups2 (>= 1.7.0)
libcurl3-gnutls | libcurl3-nss | libcurl4 | libcurl3
libdbus-1-3 (>= 1.9.14)
libexpat1 (>= 2.1~beta3)
libgbm1 (>= 17.1.0~rc2)
libglib2.0-0 (>= 2.49.3)
libgtk-3-0 (>= 3.9.10) | libgtk-4-1
libnspr4 (>= 2:4.9-2~)
libnss3 (>= 2:3.35)
libpango-1.0-0 (>= 1.14.0)
libudev1 (>= 183)
libvulkan1
libx11-6 (>= 2:1.4.99.1)
libxcb1 (>= 1.9.2)
libxcomposite1 (>= 1:0.4.4-1)
libxdamage1 (>= 1:1.1)
libxext6
libxfixes3
libxkbcommon0 (>= 0.5.0)
libxrandr2
wget
xdg-utils (>= 1.0.2)
`;
const DEPS_ARG = 'ca-certificates, fonts-liberation, libasound2 (>= 1.0.17), libatk-bridge2.0-0 (>= 2.5.3), '
  + 'libatk1.0-0 (>= 2.11.90), libatspi2.0-0 (>= 2.9.90), libc6 (>= 2.25), libcairo2 (>= 1.14.0), libcups2 (>= 1.7.0), '
  + 'libcurl3-gnutls | libcurl3-nss | libcurl4 | libcurl3, libdbus-1-3 (>= 1.9.14), libexpat1 (>= 2.1~beta3), '
  + 'libgbm1 (>= 17.1.0~rc2), libglib2.0-0 (>= 2.49.3), libgtk-3-0 (>= 3.9.10) | libgtk-4-1, libnspr4 (>= 2:4.9-2~), '
  + 'libnss3 (>= 2:3.35), libpango-1.0-0 (>= 1.14.0), libudev1 (>= 183), libvulkan1, libx11-6 (>= 2:1.4.99.1), '
  + 'libxcb1 (>= 1.9.2), libxcomposite1 (>= 1:0.4.4-1), libxdamage1 (>= 1:1.1), libxext6, libxfixes3, '
  + 'libxkbcommon0 (>= 0.5.0), libxrandr2, wget, xdg-utils (>= 1.0.2)';

/* ---- fakes ---- */

/** A response whose body is `content` in chunks and errors when the request's signal aborts (as undici's does). */
function bodyResponse(content, { status = 200, length = String(content.length), chunk = 64, never = false, signal } = {}) {
  let i = 0;
  const stream = new ReadableStream({
    start(c) { signal?.addEventListener('abort', () => { try { c.error(new DOMException('aborted', 'AbortError')); } catch { /* closed */ } }); },
    pull(c) {
      if (i >= content.length) {
        if (never) return new Promise(() => {});
        c.close();
        return undefined;
      }
      c.enqueue(new Uint8Array(content.subarray(i, i + chunk)));
      i += chunk;
      return undefined;
    },
  });
  const headers = length === null ? {} : { 'content-length': length };
  return new Response(stream, { status, headers });
}
const redirect = (location, status = 302) => new Response(null, { status, headers: { location } });

function fakeFetch(answer) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), redirect: opts.redirect, hasSignal: opts.signal instanceof AbortSignal });
    const a = await answer(calls.length - 1, opts.signal);
    if (a instanceof Error) throw a;
    return a;
  };
  return { fetchImpl, calls };
}

/** A child process: emits what `h` says on the next tick, or never ends (`hang`). */
function fakeSpawn(handler) {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = 5000 + calls.length;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    calls.push({ cmd, args, opts, child });
    const h = handler(cmd, args, opts) ?? { code: 0 };
    if (h.throws) throw Object.assign(new Error('spawn failed'), { code: h.throws });
    if (!h.hang) {
      setImmediate(() => {
        if (h.error) { child.emit('error', Object.assign(new Error('spawn failed'), { code: h.error })); return; }
        if (h.stdout) child.stdout.emit('data', Buffer.from(h.stdout));
        if (h.stderr) child.stderr.emit('data', Buffer.from(h.stderr));
        child.emit('exit', h.code ?? 0, null);
        child.emit('close', h.code ?? 0, null);
      });
    }
    return child;
  };
  return { spawnImpl, calls };
}

/** python3 that "unpacks": writes chrome-linux64/chrome (0755) and deb.deps into the target folder it was given. */
function fakeUnpack(args, { deps = DEB_DEPS, chrome = true, mode = 0o755 } = {}) {
  const dest = args[4];
  fs.mkdirSync(path.join(dest, 'chrome-linux64'), { recursive: true });
  if (chrome) {
    fs.writeFileSync(path.join(dest, 'chrome-linux64', 'chrome'), '#!/bin/false\n');
    fs.chmodSync(path.join(dest, 'chrome-linux64', 'chrome'), mode);
  }
  if (deps !== null) fs.writeFileSync(path.join(dest, 'chrome-linux64', 'deb.deps'), deps);
  return { code: 0, stdout: '309\n' };
}

/** Every outside call succeeds unless `over` answers for that command first. */
const happy = (over = () => undefined) => (cmd, args, opts) => {
  const o = over(cmd, args, opts);
  if (o) return o;
  if (cmd === 'python3') return fakeUnpack(args);
  if (cmd === 'apt-get') return { code: 0, stdout: 'Reading package lists...\n' };
  if (args[0] === '--version') return { code: 0, stdout: `Google Chrome for Testing ${CFT_VERSION} \n` };
  return { code: 99 };
};

const CONTENT = Buffer.from('a fake chrome-linux64.zip, only bytes to hash. '.repeat(40));

async function go(t, {
  content = CONTENT, pin, env = {}, platform = 'linux', arch = 'x64', root = true, container = true, answer, spawn: handler = happy(),
  limits = LIMITS, now, free = 10 * 1024 ** 3, statfs,
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cft-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runnerTemp = path.join(dir, 'runner-temp');
  fs.mkdirSync(runnerTemp);
  // The os.tmpdir() fallback, inside this test's folder too: a failing assertion cannot leave a Chrome behind anywhere.
  const osTmp = path.join(dir, 'os-tmp');
  fs.mkdirSync(osTmp);
  const envFile = path.join(dir, 'github-env');
  fs.writeFileSync(envFile, '');
  const thePin = { ...PIN, bytes: content.length, sha256: sha(content), unpackMaxBytes: 4096, ...pin };
  const f = fakeFetch(answer ?? ((i, signal) => bodyResponse(content, { signal })));
  const s = fakeSpawn(handler);
  const killed = [];
  const kill = (child) => {
    killed.push(child.pid);
    setImmediate(() => { child.emit('exit', null, 'SIGKILL'); child.emit('close', null, 'SIGKILL'); });
  };
  const lines = [];
  const fullEnv = {
    PATH: '/usr/bin:/bin', HOME: '/root', RUNNER_TEMP: runnerTemp, GITHUB_ENV: envFile, GITHUB_ACTIONS: 'true',
    GITHUB_TOKEN: TOKEN, FORGEJO_TOKEN: TOKEN, ACTIONS_RUNTIME_TOKEN: TOKEN, BONA_SITE_KUMA_PUSH_URL: TOKEN,
    // The token copied under names the name filter does not catch (review C3).
    JOB_REMOTE: `https://bot:${TOKEN}@git.example/r.git`, COPIED: TOKEN, ...env,
  };
  for (const [k, v] of Object.entries(fullEnv)) if (v === undefined) delete fullEnv[k];
  const statfsCalls = [];
  const r = await main({
    env: fullEnv, platform, arch, isRoot: () => root, inContainer: () => container, fetchImpl: f.fetchImpl, spawnImpl: s.spawnImpl, kill,
    out: (l) => lines.push(l), pin: thePin, limits, tmpdir: () => osTmp, ...(now ? { now } : {}),
    statfs: (p) => { statfsCalls.push(p); return statfs ? statfs(p) : { bsize: 4096, bavail: Math.floor(free / 4096) }; },
  });
  const log = lines.join('\n');
  assert.ok(!log.includes(TOKEN), 'no token or secret value in the log');
  for (const c of s.calls) {
    assert.equal(c.opts.shell, false, `${c.cmd}: no shell`);
    assert.ok(Array.isArray(c.args), `${c.cmd}: an argument array`);
    assert.ok(!Object.values(c.opts.env).some((v) => String(v).includes(TOKEN)), `${c.cmd}: no token or secret value in its environment, under any name`);
    assert.ok(!Object.keys(c.opts.env).some((k) => /TOKEN|SECRET|KUMA_PUSH/.test(k)), `${c.cmd}: no such name either`);
  }
  return {
    r, lines, log, envText: fs.readFileSync(envFile, 'utf8'), fetchCalls: f.calls, spawnCalls: s.calls, killed, dir, runnerTemp, envFile,
    pin: thePin, statfsCalls, osTmp,
  };
}

/** One warning line with the reason, nothing else printed, no env line, and nothing left in RUNNER_TEMP. */
function refused(res, re) {
  assert.equal(res.lines.length, 1, `exactly one line: ${res.log}`);
  assert.ok(res.lines[0].startsWith(WARN), res.lines[0]);
  assert.match(res.lines[0], re);
  assert.match(res.lines[0], /No Chrome for the fact sheets in this run\.$/);
  assert.equal(res.envText, '', 'no env line');
  assert.equal(res.r.ok, false);
  assert.deepEqual(fs.readdirSync(res.runnerTemp), [], 'the work folder is gone: a failed run leaves nothing (no zip, no unpacked tree)');
}

/* ---- the pins ---- */

test('the pin: Chrome for Testing 159.0.8154.112 linux64 from storage.googleapis.com, its size and sha256', () => {
  assert.match(CFT_VERSION, /^\d+\.\d+\.\d+\.\d+$/);
  assert.equal(CFT_VERSION, '159.0.8154.112');
  assert.equal(CFT_HOST, 'storage.googleapis.com');
  assert.equal(CFT_URL, 'https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/linux64/chrome-linux64.zip');
  const u = new URL(CFT_URL);
  assert.equal(u.protocol, 'https:');
  assert.equal(u.host, CFT_HOST, 'no port, no user');
  assert.equal(u.pathname, `/chrome-for-testing-public/${CFT_VERSION}/linux64/chrome-linux64.zip`);
  assert.equal(u.search + u.hash, '');
  assert.equal(CFT_BYTES, 209_036_698);
  assert.match(CFT_SHA256, /^[0-9a-f]{64}$/);
  assert.equal(CFT_SHA256, '6b10f4a9d82f26bff4c2ad4884f3ff955245de7cd8c9ec0745eee485fdd2f4eb');
  assert.ok(MAX_DOWNLOAD_BYTES > CFT_BYTES && MAX_DOWNLOAD_BYTES <= CFT_BYTES + 2 * 1024 * 1024, 'a byte cap a bit over the size');
  assert.ok(UNPACK_MAX_BYTES >= 432_772_500 && UNPACK_MAX_BYTES < 1024 ** 3, 'room for the 412 MB unpacked, not a gigabyte');
  assert.deepEqual(PIN, { version: CFT_VERSION, url: CFT_URL, bytes: CFT_BYTES, sha256: CFT_SHA256, unpackMaxBytes: UNPACK_MAX_BYTES });
  assert.ok(Object.isFrozen(PIN) && Object.isFrozen(LIMITS));
});

test('the limits: a 5-minute budget for all parts, a 6-minute hard stop that site.yml counts, each part shorter than the budget', () => {
  assert.equal(BUDGET_MS, 5 * 60_000);
  assert.equal(STEP_MAX_MS, BUDGET_MS + 60_000);
  assert.equal(LIMITS.budgetMs, BUDGET_MS);
  assert.deepEqual(Object.keys(LIMITS).sort(), ['aptSatisfyMs', 'aptUpdateMs', 'budgetMs', 'downloadMs', 'unpackMs', 'versionMs']);
  for (const [k, v] of Object.entries(LIMITS)) assert.ok(Number.isInteger(v) && v > 0 && v <= BUDGET_MS, `${k} ${v}`);
  assert.equal(LIMITS.versionMs, 30_000);
});

/* ---- pure helpers ---- */

test('parseDebDeps: the real deb.deps, one dependency a line, versions and alternatives kept, joined for apt-get satisfy', () => {
  const deps = parseDebDeps(DEB_DEPS);
  assert.equal(deps.length, 30);
  assert.equal(deps.join(', '), DEPS_ARG);
  assert.ok(deps.includes('libcurl3-gnutls | libcurl3-nss | libcurl4 | libcurl3'), 'alternatives stay one dependency');
  assert.ok(deps.includes('libgtk-3-0 (>= 3.9.10) | libgtk-4-1'));
  assert.ok(deps.includes('libnss3 (>= 2:3.35)') && deps.includes('libexpat1 (>= 2.1~beta3)'), 'epochs and tildes kept');
  assert.deepEqual(parseDebDeps('\r\n  wget  \r\n# a comment\n\nlibxext6\r\n'), ['wget', 'libxext6'], 'CRLF, blanks, comments');
});

test('parseDebDeps refuses what apt-get would read as more than one dependency or as an option, and an empty list', () => {
  for (const bad of ['wget, curl', 'wget; true', '$(id)', '-o APT::Get::Assume-Yes=1', 'wget (>> )', 'Wget', 'w',
    'wget (>= 1) extra', 'wget:amd64', 'a | ', 'libc6 (>= 2.25) (>= 2.26)']) {
    assert.throws(() => parseDebDeps(`ca-certificates\n${bad}\n`), /deb\.deps/, bad);
  }
  assert.throws(() => parseDebDeps(''), /no package/);
  assert.throws(() => parseDebDeps('# only a comment\n'), /no package/);
  assert.throws(() => parseDebDeps(Array.from({ length: 201 }, (_, i) => `pkg${i}`).join('\n')), /lines/);
});

test('envLine: BONA_FACTSHEET_CHROME=<the absolute binary> and a line end; a path that could break the env file is refused', () => {
  assert.equal(envLine('/tmp/bona-cft-Ab12x9/chrome/chrome-linux64/chrome'), 'BONA_FACTSHEET_CHROME=/tmp/bona-cft-Ab12x9/chrome/chrome-linux64/chrome\n');
  for (const bad of ['chrome', './chrome', '/a b/chrome', '/a\nB=1/chrome', '/a/<<EOF/chrome', '/a/../chrome', '/a/$X/chrome', '', null]) {
    assert.throws(() => envLine(bad), /path/, String(bad));
  }
});

test('allowedRedirect: https on storage.googleapis.com only, no port, no user', () => {
  assert.equal(allowedRedirect(new URL('https://storage.googleapis.com/chrome-for-testing-public/x.zip')), true);
  for (const bad of ['https://evil.example/x.zip', 'http://storage.googleapis.com/x.zip', 'https://storage.googleapis.com:8443/x.zip',
    'https://u:p@storage.googleapis.com/x.zip', 'https://storage.googleapis.com.evil.example/x.zip', 'https://googleapis.com/x.zip']) {
    assert.equal(allowedRedirect(new URL(bad)), false, bad);
  }
});

test('childEnv: the job environment without tokens, secrets, keys or passwords, plus the extra names', () => {
  const env = { PATH: '/bin', HOME: '/root', GITHUB_TOKEN: 'x', FORGEJO_TOKEN: 'x', ACTIONS_RUNTIME_TOKEN: 'x', ACTIONS_ID_TOKEN_REQUEST_URL: 'x',
    MY_SECRET: 'x', SSH_KEY: 'x', DB_PASSWORD: 'x', AUTH_HEADER: 'x', SOME_CREDENTIALS: 'x', BONA_SITE_KUMA_PUSH_URL: 'x', LANG: 'C.UTF-8' };
  assert.deepEqual(childEnv(env, { DEBIAN_FRONTEND: 'noninteractive' }), { PATH: '/bin', HOME: '/root', LANG: 'C.UTF-8', DEBIAN_FRONTEND: 'noninteractive' });
});

test('childEnv also drops a variable whose value IS a secret value, or holds one of 16 characters or more (as cleanGitEnv does)', () => {
  const long = 'f'.repeat(8) + '0123456789abcdef'; // a token-like value
  const env = {
    PATH: '/usr/bin:/bin', HOME: '/root', CI: 'true', NOTE: 'a basic setup',
    FORGEJO_TOKEN: long, COPY_OF_IT: long, REMOTE_URL: `https://bot:${long}@git.example/r.git`,
    AUTH_MODE: 'basic', MODE: 'basic', // a short secret-named value: only an equal value goes, not every text that contains it
  };
  assert.deepEqual(childEnv(env), { PATH: '/usr/bin:/bin', HOME: '/root', CI: 'true', NOTE: 'a basic setup' });
  assert.deepEqual(childEnv({ PATH: '/bin', EMPTY_TOKEN: '', X: '' }), { PATH: '/bin', X: '' }, 'an empty secret drops nothing else');
  assert.deepEqual(childEnv({ PATH: '/bin', GITHUB_TOKEN: long }, { EXTRA: long }), { PATH: '/bin', EXTRA: long }, 'the extra names are the script\'s own');
});

test('warning: one ::warning line titled Chrome for Testing; a line break or a percent sign in a reason cannot start a new command', () => {
  assert.equal(warning('plain words.'), `${WARN}plain words.`);
  const w = warning('apt said:\n::error::boom\r\n100%');
  assert.equal(w.split('\n').length, 1);
  assert.equal(w, `${WARN}apt said: ::error::boom 100%25`);
  assert.ok(warning('x'.repeat(2000)).length < 700, 'a long reason is cut');
});

/* ---- the whole run, faked ---- */

test('main: download, unpack, apt-get update + satisfy, --version, then ONE env line and ONE log line with the times', async (t) => {
  const res = await go(t);
  assert.equal(res.r.ok, true, res.log);
  assert.equal(res.lines.length, 1, res.log);
  const bin = res.r.chrome;
  assert.ok(bin.startsWith(`${res.runnerTemp}/bona-cft-`), `under RUNNER_TEMP: ${bin}`);
  assert.ok(bin.endsWith('/chrome/chrome-linux64/chrome'));
  assert.equal(res.envText, `BONA_FACTSHEET_CHROME=${bin}\n`);
  assert.match(res.lines[0], new RegExp(`^chrome-for-testing: Google Chrome for Testing ${CFT_VERSION.replace(/\./g, '\\.')} ready in \\d+\\.\\d s `
    + '\\(download \\d+\\.\\d s for 0\\.0 MB, unpack \\d+\\.\\d s, apt \\d+\\.\\d s, check \\d+\\.\\d s\\): BONA_FACTSHEET_CHROME=/'));
  assert.ok(!res.lines[0].startsWith('::'), 'a plain line, not a warning');

  assert.deepEqual(res.fetchCalls, [{ url: CFT_URL, redirect: 'manual', hasSignal: true }]);
  const [unpack, update, satisfy, version, ...more] = res.spawnCalls;
  assert.equal(more.length, 0);
  const work = path.dirname(path.dirname(path.dirname(bin)));
  assert.equal(unpack.cmd, 'python3');
  assert.deepEqual(unpack.args, ['-I', '-c', UNPACK_PY, path.join(work, 'chrome-linux64.zip'), path.join(work, 'chrome'), '4096']);
  assert.equal(update.cmd, 'apt-get');
  assert.deepEqual(update.args, ['-o', 'Dpkg::Use-Pty=0', 'update'], 'no pty: dpkg stays in apt-get\'s process group, which a kill reaches');
  assert.equal(satisfy.cmd, 'apt-get');
  assert.deepEqual(satisfy.args, ['-o', 'Dpkg::Use-Pty=0', 'satisfy', '-y', '--no-install-recommends', DEPS_ARG]);
  for (const c of [update, satisfy]) assert.equal(c.opts.env.DEBIAN_FRONTEND, 'noninteractive');
  assert.equal(version.cmd, bin);
  assert.deepEqual(version.args, ['--version']);
  for (const c of res.spawnCalls) {
    assert.deepEqual(c.opts.stdio, ['ignore', 'pipe', 'pipe'], 'their output is read, not passed to the log');
    assert.equal(c.opts.env.PATH, '/usr/bin:/bin');
  }
  assert.equal(fs.existsSync(path.join(work, 'chrome-linux64.zip')), false, 'the zip is removed once unpacked');
  assert.deepEqual(fs.readdirSync(res.runnerTemp), [path.basename(work)], 'one work folder');
  assert.deepEqual(fs.readdirSync(work), ['chrome'], 'only the unpacked Chrome stays');
  assert.deepEqual(res.statfsCalls, [res.runnerTemp], 'the free space of RUNNER_TEMP, asked once, before the folder is made');
});

test('main refuses before any download when RUNNER_TEMP has less than 1 GiB free (or its free space cannot be read)', async (t) => {
  assert.equal(MIN_FREE_BYTES, 1024 ** 3, 'the zip (209 MB) + the unpacked tree (413 MB) + room for apt');
  const low = await go(t, { free: MIN_FREE_BYTES - 4096 });
  refused(low, /RUNNER_TEMP has 1023\.\d MiB free, less than 1024 MiB/);
  assert.equal(low.fetchCalls.length, 0);
  assert.equal(low.spawnCalls.length, 0);
  const enough = await go(t, { free: MIN_FREE_BYTES });
  assert.equal(enough.r.ok, true, enough.log);
  const unread = await go(t, { statfs: () => { throw Object.assign(new Error('nope'), { code: 'ENOSYS' }); } });
  refused(unread, /could not read the free space of RUNNER_TEMP \(ENOSYS\)/);
  assert.equal(unread.fetchCalls.length, 0);
});

test('main: an error after the work folder was made still removes it', async (t) => {
  let calls = 0;
  const res = await go(t, { now: () => { calls += 1; if (calls >= 2) throw new Error('clock'); return 0; } });
  refused(res, /stopped by an error \(Error\)/);
});

test('main: FORGEJO_ENV when GITHUB_ENV is not set; os.tmpdir() when RUNNER_TEMP is not absolute', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cft-test-fenv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fenv = path.join(dir, 'forgejo-env');
  const res = await go(t, { env: { GITHUB_ENV: undefined, FORGEJO_ENV: fenv, RUNNER_TEMP: 'relative/tmp' } });
  assert.equal(res.r.ok, true, res.log);
  assert.ok(res.r.chrome.startsWith(path.join(res.osTmp, 'bona-cft-')), `under os.tmpdir(): ${res.r.chrome}`);
  assert.deepEqual(res.statfsCalls, [res.osTmp], 'its free space is the one checked');
  assert.equal(fs.readFileSync(fenv, 'utf8'), `BONA_FACTSHEET_CHROME=${res.r.chrome}\n`);
});

test('isInContainer: /.dockerenv (Docker) or /run/.containerenv (podman); a runner host has neither', () => {
  const only = (...names) => ({ exists: (p) => names.includes(p) });
  assert.equal(isInContainer(only('/.dockerenv')), true);
  assert.equal(isInContainer(only('/run/.containerenv')), true);
  assert.equal(isInContainer(only()), false);
  assert.equal(isInContainer(only('/.dockerenv.bak', '/run/containerenv')), false);
});

test('main refuses before any download: not root, not in a container, not Linux, not x64, no env file to write to', async (t) => {
  for (const [opts, re] of [
    [{ root: false }, /needs root/],
    [{ container: false }, /only inside the job container .*no system package on a runner host/],
    [{ platform: 'darwin' }, /Linux x64, not darwin x64/],
    [{ arch: 'arm64' }, /Linux x64, not linux arm64/],
    [{ env: { GITHUB_ENV: undefined } }, /GITHUB_ENV/],
    [{ env: { GITHUB_ENV: 'relative/env' } }, /GITHUB_ENV/],
  ]) {
    const res = await go(t, opts);
    refused(res, re);
    assert.equal(res.fetchCalls.length, 0, `${JSON.stringify(opts)}: no download`);
    assert.equal(res.spawnCalls.length, 0, `${JSON.stringify(opts)}: nothing started`);
  }
});

test('main refuses a download that is not exactly the pinned file: HTTP status, announced size, real size, the byte cap, sha256', async (t) => {
  const wrong = Buffer.from(CONTENT);
  wrong[7] ^= 1;
  for (const [opts, re] of [
    [{ answer: () => bodyResponse(CONTENT, { status: 404 }) }, /HTTP 404/],
    [{ answer: () => bodyResponse(CONTENT, { length: String(CFT_BYTES) }) }, new RegExp(`announced ${CFT_BYTES} bytes`)],
    [{ answer: (i, signal) => bodyResponse(CONTENT.subarray(0, 100), { length: null, signal }) }, /has 100 bytes/],
    [{ answer: (i, signal) => bodyResponse(Buffer.concat([CONTENT, Buffer.alloc(2 * 1024 * 1024)]), { length: null, signal, chunk: 65536 }) },
      /passed \d+ bytes/],
    [{ answer: (i, signal) => bodyResponse(wrong, { signal }) }, /sha256 is [0-9a-f]{12}\.\.\., not the pinned/],
  ]) {
    const res = await go(t, opts);
    refused(res, re);
    assert.equal(res.spawnCalls.length, 0, 'nothing unpacked or installed');
  }
});

test('main follows a redirect only to https://storage.googleapis.com, at most 3 times', async (t) => {
  const away = await go(t, { answer: () => redirect('https://evil.example/chrome-linux64.zip') });
  refused(away, /redirected away from storage\.googleapis\.com/);
  assert.equal(away.fetchCalls.length, 1, 'the other host is never asked');
  const plain = await go(t, { answer: () => redirect('http://storage.googleapis.com/x.zip', 301) });
  refused(plain, /redirected away/);
  const noLocation = await go(t, { answer: () => new Response(null, { status: 302 }) });
  refused(noLocation, /redirected away/);

  const same = await go(t, {
    answer: (i, signal) => (i === 0 ? redirect('/chrome-for-testing-public/other/chrome-linux64.zip', 307) : bodyResponse(CONTENT, { signal })),
  });
  assert.equal(same.r.ok, true, same.log);
  assert.deepEqual(same.fetchCalls.map((c) => c.url), [CFT_URL, 'https://storage.googleapis.com/chrome-for-testing-public/other/chrome-linux64.zip']);
  assert.ok(same.fetchCalls.every((c) => c.redirect === 'manual'));

  const loop = await go(t, { answer: () => redirect(CFT_URL) });
  refused(loop, /too many redirects/);
  assert.equal(loop.fetchCalls.length, 4, 'the first ask and 3 redirects');
});

test('main: a network error or a download slower than its limit is one warning (the code, not the error text)', async (t) => {
  const err = Object.assign(new TypeError(`fetch failed ${TOKEN}`), { cause: { code: 'ECONNRESET' } });
  refused(await go(t, { answer: () => err }), /download failed \(ECONNRESET\)/);
  const slow = await go(t, { limits: { ...LIMITS, downloadMs: 50 }, answer: (i, signal) => bodyResponse(CONTENT, { signal, never: true }) });
  refused(slow, /download did not end within 0\.1 s/);
  assert.equal(slow.spawnCalls.length, 0);
});

test('main refuses a failed unpack (an entry outside the folder, no python3, a time-out) and an unpacked folder without chrome or deb.deps', async (t) => {
  for (const [over, re] of [
    [(cmd) => cmd === 'python3' && { code: 1, stderr: 'refused: an entry outside the folder\n' }, /unpacking failed \(exit 1\): refused: an entry outside the folder/],
    [(cmd) => cmd === 'python3' && { error: 'ENOENT' }, /unpacking could not start \(ENOENT\)/],
    [(cmd) => cmd === 'python3' && { throws: 'EACCES' }, /unpacking could not start \(EACCES\)/],
    [(cmd, args) => cmd === 'python3' && fakeUnpack(args, { chrome: false }), /no executable chrome-linux64\/chrome/],
    [(cmd, args) => cmd === 'python3' && fakeUnpack(args, { mode: 0o644 }), /no executable chrome-linux64\/chrome/],
    [(cmd, args) => cmd === 'python3' && fakeUnpack(args, { deps: null }), /deb\.deps/],
    [(cmd, args) => cmd === 'python3' && fakeUnpack(args, { deps: 'wget, $(id)\n' }), /deb\.deps has a line/],
  ]) {
    const res = await go(t, { spawn: happy(over) });
    refused(res, re);
    assert.equal(res.spawnCalls.length, 1, 'no apt, no Chrome');
  }
  const hung = await go(t, { limits: { ...LIMITS, unpackMs: 30 }, spawn: happy((cmd) => cmd === 'python3' && { hang: true }) });
  refused(hung, /unpacking did not end within 0\.0 s/);
  assert.deepEqual(hung.killed, [hung.spawnCalls[0].child.pid], 'the unpack is killed');
});

const UPDATE_FAILS = (cmd, args) => cmd === 'apt-get' && args.includes('update')
  && { code: 100, stderr: 'W: Failed to fetch https://extra.example/dists/noble/InRelease\nE: Some index files failed to download.\n' };

test('a failed apt-get update (one index unreachable) does not stop the step: apt-get satisfy runs and decides, the line says so', async (t) => {
  const res = await go(t, { spawn: happy(UPDATE_FAILS) });
  assert.equal(res.r.ok, true, res.log);
  assert.equal(res.lines.length, 1, 'one line, not a warning');
  assert.match(res.lines[0], /^chrome-for-testing: Google Chrome for Testing /);
  assert.match(res.lines[0], /, apt \d+\.\d s \[apt-get update failed \(exit 100\): E: Some index files failed to download\.; satisfy decided\], check /);
  assert.equal(res.envText, `BONA_FACTSHEET_CHROME=${res.r.chrome}\n`);
  assert.deepEqual(res.spawnCalls.map((c) => c.args.at(-1) === DEPS_ARG ? 'satisfy' : c.args.at(-1)), [res.spawnCalls[0].args.at(-1), 'update', 'satisfy', '--version']);

  const slow = await go(t, { limits: { ...LIMITS, aptUpdateMs: 30 }, spawn: happy((cmd, args) => cmd === 'apt-get' && args.includes('update') && { hang: true }) });
  assert.equal(slow.r.ok, true, slow.log);
  assert.match(slow.lines[0], /\[apt-get update did not end within 0\.0 s; satisfy decided\]/);
  assert.equal(slow.killed.length, 1, 'the hung update is killed first');
});

test('main refuses when apt-get satisfy fails or hangs (the libraries are not there), naming a failed update too; Chrome is not tried', async (t) => {
  const both = await go(t, { spawn: happy((cmd, args) => UPDATE_FAILS(cmd, args)
    || (cmd === 'apt-get' && args.includes('satisfy') && { code: 100, stderr: 'E: Unable to satisfy dependencies\n' })) });
  refused(both, /apt-get satisfy failed \(exit 100\): E: Unable to satisfy dependencies \(after apt-get update failed \(exit 100\): E: Some index files failed to download\.\)\./);
  assert.equal(both.spawnCalls.length, 3);
  const satisfy = await go(t, { spawn: happy((cmd, args) => cmd === 'apt-get' && args.includes('satisfy') && { code: 100, stderr: 'E: Unable to satisfy dependencies\n' }) });
  refused(satisfy, /apt-get satisfy failed \(exit 100\): E: Unable to satisfy dependencies\. No Chrome/);
  assert.equal(satisfy.spawnCalls.length, 3);
  const hung = await go(t, { limits: { ...LIMITS, aptSatisfyMs: 30 }, spawn: happy((cmd, args) => cmd === 'apt-get' && args.includes('satisfy') && { hang: true }) });
  refused(hung, /apt-get satisfy did not end within/);
  assert.equal(hung.killed.length, 1);
});

test('main refuses a Chrome whose --version is not the pinned one, fails, or hangs', async (t) => {
  for (const [over, re] of [
    [(cmd, args) => args[0] === '--version' && { code: 0, stdout: 'Google Chrome for Testing 158.0.7000.1\n' }, /printed "Google Chrome for Testing 158\.0\.7000\.1", not "Google Chrome for Testing 159\.0\.8154\.112"/],
    [(cmd, args) => args[0] === '--version' && { code: 0, stdout: `Chromium ${CFT_VERSION}\n` }, /printed "Chromium/],
    [(cmd, args) => args[0] === '--version' && { code: 127, stderr: 'error while loading shared libraries: libnss3.so: cannot open shared object file\n' },
      /--version failed \(exit 127\): error while loading shared libraries: libnss3\.so/],
  ]) refused(await go(t, { spawn: happy(over) }), re);
  const hung = await go(t, { limits: { ...LIMITS, versionMs: 30 }, spawn: happy((cmd, args) => args[0] === '--version' && { hang: true }) });
  refused(hung, /--version did not end within/);
});

test('main stops when the 5-minute budget is spent: no part starts after it, each part gets at most the time left', async (t) => {
  let clock = 0;
  // The download takes the whole budget (the clock jumps while it runs): the unpack never starts.
  const res = await go(t, { now: () => clock, answer: (i, signal) => { clock += BUDGET_MS; return bodyResponse(CONTENT, { signal }); } });
  refused(res, /out of time: the 5-minute budget ended before unpacking/);
  assert.equal(res.spawnCalls.length, 0);
});

test('main: an env file that cannot be written is one warning (no Chrome named)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cft-test-ro-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const res = await go(t, { env: { GITHUB_ENV: path.join(dir, 'no-such-dir', 'env') } });
  assert.equal(res.lines.length, 1);
  assert.match(res.lines[0], /could not write the env file \(ENOENT\)/);
  assert.equal(res.r.ok, false);
  assert.deepEqual(fs.readdirSync(res.runnerTemp), [], 'the work folder (with the proven Chrome) is gone as well');
});

/* ---- one command ---- */

test('runCmd: a child that exited but whose pipes stay open (a descendant holds them) has its group killed after the grace, then settles', async () => {
  assert.equal(GRACE_MS, 2000);
  const order = [];
  const child = new EventEmitter();
  child.pid = 4321;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const spawnImpl = () => {
    setImmediate(() => { child.stdout.emit('data', 'out\n'); child.emit('exit', 0, null); });
    return child;
  };
  const r = await runCmd('apt-get', ['update'], {
    timeoutMs: 5_000, env: {}, spawnImpl, graceMs: 20, kill: (c) => order.push(`kill ${c.pid}`),
  });
  order.push('settled');
  assert.deepEqual(order, ['kill 4321', 'settled'], 'the descendants go before the result is used');
  assert.equal(r.ok, true, 'its own exit status decides');
  assert.equal(r.stdout, 'out\n');

  const failing = new EventEmitter();
  failing.pid = 99;
  failing.stdout = new EventEmitter();
  failing.stderr = new EventEmitter();
  const killed = [];
  const r2 = await runCmd('apt-get', ['update'], {
    timeoutMs: 5_000, env: {}, graceMs: 20, kill: (c) => killed.push(c.pid),
    spawnImpl: () => { setImmediate(() => failing.emit('exit', 100, null)); return failing; },
  });
  assert.deepEqual(killed, [99]);
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'exit 100');
});

test('runCmd: a child that exits and closes its pipes is not killed', async () => {
  const killed = [];
  const { spawnImpl } = fakeSpawn(() => ({ code: 0, stdout: 'ok' }));
  const r = await runCmd('python3', ['-c', 'pass'], { timeoutMs: 5_000, env: {}, spawnImpl, graceMs: 20, kill: (c) => killed.push(c.pid) });
  assert.equal(r.ok, true);
  assert.deepEqual(killed, []);
  await new Promise((res) => { setTimeout(res, 40); });
  assert.deepEqual(killed, [], 'not after the grace either');
});

/* ---- the command line ---- */

/** A folder like the one main makes (bona-cft-XXXXXX), with a file in it, under a test folder. */
function workFolder(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'cft-test-cli-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const work = fs.mkdtempSync(path.join(parent, 'bona-cft-'));
  fs.mkdirSync(path.join(work, 'chrome'));
  fs.writeFileSync(path.join(work, 'chrome-linux64.zip'), 'zip');
  return { parent, work };
}

test('cli: exit 0 after main, after an error in main (its work folder removed), and at the hard stop', async (t) => {
  const codes = [];
  const lines = [];
  await cli({ mainImpl: async () => ({ ok: true }), exit: (c) => codes.push(c), out: (l) => lines.push(l) });
  assert.deepEqual(codes, [0]);
  assert.deepEqual(lines, []);
  const thrown = workFolder(t);
  await cli({
    mainImpl: async ({ onWork }) => { onWork(thrown.work); throw new Error(`boom ${TOKEN}`); },
    exit: (c) => codes.push(c), out: (l) => lines.push(l),
  });
  assert.deepEqual(codes, [0, 0]);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^::warning title=Chrome for Testing::stopped by an error \(Error\)\./);
  assert.ok(!lines[0].includes(TOKEN), 'the error text is not printed');
  assert.deepEqual(fs.readdirSync(thrown.parent), [], 'the work folder of the failed run is gone');
});

test('cli: the hard stop kills the running child FIRST, then removes the work folder, then exits 0', async (t) => {
  const { parent, work } = workFolder(t);
  const killed = [];
  let ended;
  const done = new Promise((r) => { ended = r; });
  const stop = [];
  cli({
    mainImpl: ({ track, onWork }) => { onWork(work); track({ pid: 77 }); return new Promise(() => {}); },
    exit: (c) => { stop.push(c); ended(); }, out: (l) => stop.push(l), hardStopMs: 20,
    kill: (c) => killed.push([c.pid, fs.existsSync(work)]),
  });
  await done;
  assert.deepEqual(killed, [[77, true]], 'killed while the folder was still there');
  assert.deepEqual(fs.readdirSync(parent), [], 'then the folder is gone');
  assert.equal(stop.length, 2);
  assert.match(stop[0], /^::warning title=Chrome for Testing::the step ran for 0\.0 minutes, its limit: stopped\. No Chrome for the fact sheets in this run\.$/);
  assert.equal(stop[1], 0);
});

test('cleanupRun (hard stop, crash): kills each tracked child, then removes the tracked work folder; nothing after a success', (t) => {
  const { parent, work } = workFolder(t);
  const state = makeRunState();
  const order = [];
  state.live.add({ pid: 5 });
  state.work = work;
  cleanupRun(state, { kill: (c) => order.push(`kill ${c.pid} ${fs.existsSync(work)}`) });
  assert.deepEqual(order, ['kill 5 true']);
  assert.deepEqual(fs.readdirSync(parent), []);
  assert.equal(state.work, null);
  assert.equal(state.live.size, 0);
  cleanupRun(state, { kill: () => order.push('again') });
  assert.deepEqual(order, ['kill 5 true'], 'a second call has nothing to do');
});

test('removeWork removes only a folder named bona-cft-XXXXXX given by its absolute path, never a parent or another name', (t) => {
  const { parent, work } = workFolder(t);
  const other = path.join(parent, 'keep-me');
  fs.mkdirSync(other);
  for (const p of [parent, other, path.relative(process.cwd(), work), `${work}/..`, path.join(parent, 'bona-cft-'), '', null]) {
    assert.equal(removeWork(p), false, String(p));
  }
  assert.ok(fs.existsSync(work) && fs.existsSync(other));
  assert.equal(removeWork(work), true);
  assert.deepEqual(fs.readdirSync(parent), ['keep-me']);
});

/* ---- the real unpack code (python3), on small zips made here ---- */

const MAKE_ZIP = String.raw`
import json, sys, zipfile
spec = json.loads(sys.argv[2])
with zipfile.ZipFile(sys.argv[1], 'w') as z:
    for name, mode, data in spec:
        i = zipfile.ZipInfo(name)
        # mode 0 = an entry with no unix mode (made on DOS: only the archive bit), which writestr would turn into 0600
        i.create_system = 3 if mode else 0
        i.external_attr = (mode << 16) if mode else 0x20
        z.writestr(i, data)
`;
const hasPython = () => spawnSync('python3', ['--version']).status === 0;
function unzipWith(t, spec, { limit = 1_000_000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cft-test-zip-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const zip = path.join(dir, 'in.zip');
  const dest = path.join(dir, 'out', 'inner');
  fs.mkdirSync(dest, { recursive: true });
  const made = spawnSync('python3', ['-I', '-c', MAKE_ZIP, zip, JSON.stringify(spec)], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const r = spawnSync('python3', ['-I', '-c', UNPACK_PY, zip, dest, String(limit)], { encoding: 'utf8', timeout: 30_000 });
  return { r, dir, dest };
}
const listAll = (d) => fs.readdirSync(d, { recursive: true }).sort();

test('UNPACK_PY: unpacks files and folders, keeps the exec bit, drops group/other write, gives a file with no mode 0644', (t) => {
  if (!hasPython()) { t.skip('no python3 on this machine'); return; }
  const S_IFREG = 0o100000;
  const S_IFDIR = 0o040000;
  const { r, dest } = unzipWith(t, [
    ['chrome-linux64/', S_IFDIR | 0o755, ''],
    ['chrome-linux64/chrome', S_IFREG | 0o777, 'bin'],
    ['chrome-linux64/deb.deps', S_IFREG | 0o600, 'wget\n'],
    ['chrome-linux64/locales/en-US.pak', S_IFREG | 0o644, 'pak'],
    ['chrome-linux64/plain.txt', 0, 'no unix mode'],
    ['chrome-linux64/a/../b.txt', S_IFREG | 0o644, 'dots that stay inside'],
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '6');
  const mode = (p) => fs.statSync(path.join(dest, p)).mode & 0o777;
  assert.equal(mode('chrome-linux64/chrome'), 0o755);
  assert.equal(mode('chrome-linux64/deb.deps'), 0o600);
  assert.equal(mode('chrome-linux64/locales/en-US.pak'), 0o644);
  assert.equal(mode('chrome-linux64/plain.txt'), 0o644);
  assert.equal(fs.readFileSync(path.join(dest, 'chrome-linux64/b.txt'), 'utf8'), 'dots that stay inside');
  assert.equal(fs.readFileSync(path.join(dest, 'chrome-linux64/chrome'), 'utf8'), 'bin');
});

test('UNPACK_PY refuses an entry outside the folder, a link, a device, or too many bytes, and then writes NOTHING', (t) => {
  if (!hasPython()) { t.skip('no python3 on this machine'); return; }
  const S_IFREG = 0o100000;
  for (const [bad, re, opts] of [
    [['../escape.txt', S_IFREG | 0o644, 'x'], /outside the folder/],
    [['chrome-linux64/../../escape.txt', S_IFREG | 0o644, 'x'], /outside the folder/],
    [['/abs.txt', S_IFREG | 0o644, 'x'], /outside the folder/],
    [['chrome-linux64\\..\\..\\escape.txt', S_IFREG | 0o644, 'x'], /outside the folder/],
    [['.', 0o040755, ''], /outside the folder/],
    [['chrome-linux64/link', 0o120777, '/etc/passwd'], /not a file or a folder/],
    [['chrome-linux64/fifo', 0o010644, ''], /not a file or a folder/],
    [['chrome-linux64/big.bin', S_IFREG | 0o644, 'y'.repeat(600)], /bigger than the limit/, { limit: 500 }],
  ]) {
    const { r, dir, dest } = unzipWith(t, [['chrome-linux64/ok.txt', S_IFREG | 0o644, 'ok'], bad], opts);
    assert.notEqual(r.status, 0, bad[0]);
    assert.match(r.stderr, re, bad[0]);
    assert.deepEqual(listAll(dest), [], `${bad[0]}: not even the good entry was written`);
    assert.deepEqual(listAll(path.join(dir, 'out')), ['inner'], `${bad[0]}: nothing beside the folder`);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['in.zip', 'out'], `${bad[0]}: nothing above it`);
  }
});

/* ---- optional: the real copy, on this machine only ---- */

test('the real chrome-linux64.zip (BONA_CFT_ZIP): pinned size and sha256, the real unpack, apt faked, the real --version', { timeout: 300_000 }, async (t) => {
  const zip = process.env.BONA_CFT_ZIP;
  if (!zip || !fs.existsSync(zip)) { t.skip('BONA_CFT_ZIP does not name a copy of the pinned zip (a local check only)'); return; }
  if (process.platform !== 'linux' || process.arch !== 'x64' || !hasPython()) { t.skip('needs Linux x64 and python3'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cft-test-real-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const envFile = path.join(dir, 'github-env');
  const lines = [];
  const fetchImpl = async (url, opts) => {
    assert.equal(url, CFT_URL);
    return new Response(Readable.toWeb(fs.createReadStream(zip, { signal: opts.signal })), { status: 200, headers: { 'content-length': String(fs.statSync(zip).size) } });
  };
  const apt = [];
  const spawnImpl = (cmd, args, opts) => {
    if (cmd !== 'apt-get') return spawn(cmd, args, opts);
    apt.push(args);
    return fakeSpawn(() => ({ code: 0 })).spawnImpl(cmd, args, opts);
  };
  const r = await main({
    env: { PATH: process.env.PATH, HOME: dir, RUNNER_TEMP: dir, GITHUB_ENV: envFile }, isRoot: () => true, inContainer: () => true, fetchImpl, spawnImpl,
    out: (l) => lines.push(l),
  });
  assert.equal(apt.length, 2, lines.join('\n'));
  assert.deepEqual(apt[1], ['-o', 'Dpkg::Use-Pty=0', 'satisfy', '-y', '--no-install-recommends', DEPS_ARG], 'the real deb.deps');
  const bin = fs.readdirSync(dir).filter((n) => n.startsWith('bona-cft-')).map((n) => path.join(dir, n, 'chrome', 'chrome-linux64', 'chrome'))[0];
  assert.equal(fs.statSync(bin).mode & 0o777, 0o755, 'the real binary kept its exec bit');
  assert.equal(fs.readdirSync(path.dirname(bin), { recursive: true }).length >= 300, true, 'all 309 entries');
  if (!r.ok) {
    assert.match(lines[0], /--version failed/, lines.join('\n'));
    t.skip(`this machine cannot run the binary (${lines[0].slice(0, 200)})`);
    return;
  }
  assert.equal(fs.readFileSync(envFile, 'utf8'), `BONA_FACTSHEET_CHROME=${bin}\n`);
  assert.match(lines[0], /^chrome-for-testing: Google Chrome for Testing 159\.0\.8154\.112 ready in /);
  t.diagnostic(lines[0]);
});
