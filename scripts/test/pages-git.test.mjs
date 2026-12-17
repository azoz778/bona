// scripts/ci/pages-git.mjs: where the site branch lives (our Git server; GitHub only read), the check that the job runs
// for that repo, and the git environments: the job token only as a header in git config from the environment, scoped
// to one address, and no token for any other git command (DESIGN-v5 D5-1, D5-2); no redirect followed, the certificate
// check on, no askpass program, no NODE_DEBUG that prints a child's environment (round 1 of v5). git-http-stub.mjs
// stands in for a server; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OUR_SERVER, OUR_REPOSITORY, OUR_REMOTE, GITHUB_REMOTE, BRANCH, TOKEN_USER,
  jobProblem, nodeDebugProblem, cleanGitEnv, authHeader, tokenGitEnv, anonGitEnv,
} from '../ci/pages-git.mjs';
import { startGitHttp } from './git-http-stub.mjs';
import { gitSpy } from './git-spy.mjs';

const TOKEN = 'cafe'.repeat(10); // a stand-in for the job token: 40 hex, as Forgejo's
const JOB = { FORGEJO_SERVER_URL: 'https://huawei.tail41aaa6.ts.net', FORGEJO_REPOSITORY: 'azoz778/bona', FORGEJO_TOKEN: TOKEN };
const B64 = authHeader(TOKEN).split(' ').at(-1);
/** The real addresses go to a path that does not exist (no network, ever). */
const NO_NETWORK = '[url "file:///nonexistent/no-network/"]\n\tinsteadOf = git@github.com:\n\tinsteadOf = https://github.com/\n'
  + '\tinsteadOf = https://huawei.tail41aaa6.ts.net/\n';
/** The GIT_CONFIG_VALUE_<n> name of the key that ends in `suffix` (the order of the keys is tokenGitEnv's business). */
const valueName = (env, suffix) => Object.entries(env).find(([k, v]) => k.startsWith('GIT_CONFIG_KEY_') && v.endsWith(suffix))[0].replace('KEY', 'VALUE');

test('the addresses: gh-pages of azoz778/bona on our Git server over https; GitHub\'s copy over https (read only)', () => {
  assert.equal(OUR_SERVER, 'https://huawei.tail41aaa6.ts.net');
  assert.equal(OUR_REPOSITORY, 'azoz778/bona');
  assert.equal(OUR_REMOTE, 'https://huawei.tail41aaa6.ts.net/azoz778/bona.git');
  assert.equal(GITHUB_REMOTE, 'https://github.com/azoz778/bona.git');
  assert.equal(BRANCH, 'gh-pages');
  assert.equal(TOKEN_USER, 'x-access-token');
});

test('jobProblem: null only for azoz778/bona on our Git server over https with a token; a trailing slash is fine', () => {
  assert.equal(jobProblem(JOB), null);
  assert.equal(jobProblem({ ...JOB, FORGEJO_SERVER_URL: 'https://huawei.tail41aaa6.ts.net/' }), null, 'Forgejo\'s ROOT_URL ends in a slash');
  for (const [change, why] of [
    [{ FORGEJO_SERVER_URL: undefined }, /FORGEJO_SERVER_URL must be .* over https/],
    [{ FORGEJO_SERVER_URL: 'http://huawei.tail41aaa6.ts.net' }, /over https/],
    [{ FORGEJO_SERVER_URL: 'https://huawei.tail41aaa6.ts.net.evil.example' }, /site branch is/],
    [{ FORGEJO_SERVER_URL: 'https://huawei.tail41aaa6.ts.net:8443' }, /site branch is/],
    [{ FORGEJO_SERVER_URL: 'https://user@huawei.tail41aaa6.ts.net' }, /site branch is/],
    [{ FORGEJO_SERVER_URL: 'https://huawei.tail41aaa6.ts.net/sub' }, /site branch is/],
    [{ FORGEJO_REPOSITORY: 'azoz778/bona.git' }, /site branch is/],
    [{ FORGEJO_REPOSITORY: 'azoz778/BONA' }, /site branch is/],
    [{ FORGEJO_REPOSITORY: undefined }, /site branch is/],
    [{ FORGEJO_TOKEN: '' }, /FORGEJO_TOKEN is not set/],
    [{ FORGEJO_TOKEN: undefined }, /FORGEJO_TOKEN is not set/],
    [{ NODE_DEBUG: 'child_process' }, /NODE_DEBUG="child_process" makes Node print the environment/],
  ]) {
    const env = { ...JOB };
    for (const [k, v] of Object.entries(change)) { if (v === undefined) delete env[k]; else env[k] = v; }
    assert.match(jobProblem(env) ?? 'null', why, JSON.stringify(change));
  }
});

test('nodeDebugProblem: red when NODE_DEBUG turns on Node\'s child_process output (names split by commas, * = any text, case ignored); other names are fine', () => {
  for (const v of ['child_process', 'CHILD_PROCESS', 'net,child_process', 'http,Child_Process,fs', '*', 'child*', '*process', 'c*s', ' child_process', 'net|child_process']) {
    assert.match(nodeDebugProblem({ NODE_DEBUG: v }) ?? 'null', /makes Node print the environment of every child process/, JSON.stringify(v));
  }
  for (const v of [undefined, '', 'net', 'http,fs', 'child', 'process', 'a.b', '(x']) {
    assert.equal(nodeDebugProblem({ NODE_DEBUG: v }), null, JSON.stringify(v));
  }
});

test('cleanGitEnv: every variable that holds the token goes, whatever its name; so do git\'s trace, askpass, GIT_SSL_NO_VERIFY and steering variables; no prompt, GIT_ASKPASS empty', () => {
  const env = {
    PATH: '/usr/bin', HOME: '/h', GIT_CONFIG_GLOBAL: '/h/.gitconfig', GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C',
    FORGEJO_TOKEN: TOKEN, GITHUB_TOKEN: TOKEN, GITEA_TOKEN: 'x', ACTIONS_RUNTIME_TOKEN: TOKEN, MADE_UP: `a${TOKEN}b`,
    GIT_TRACE: '1', GIT_TRACE_CURL: '1', GIT_TRACE_PACKET: '1', GIT_CURL_VERBOSE: '1', GIT_REDACT_COOKIES: 'x',
    GIT_ASKPASS: '/bin/echo', SSH_ASKPASS: '/bin/echo', GIT_SSH: 'ssh', GIT_SSH_COMMAND: 'ssh -v', GIT_SSL_NO_VERIFY: '1',
    GIT_DIR: '/x', GIT_WORK_TREE: '/x', GIT_INDEX_FILE: '/x', GIT_OBJECT_DIRECTORY: '/x', GIT_ALTERNATE_OBJECT_DIRECTORIES: '/x',
    GIT_CONFIG_PARAMETERS: "'http.extraheader'='X: 1'", GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraHeader', GIT_CONFIG_VALUE_0: 'X: 1',
    UNSET: undefined,
  };
  const g = cleanGitEnv(env, TOKEN);
  assert.deepEqual(g, {
    PATH: '/usr/bin', HOME: '/h', GIT_CONFIG_GLOBAL: '/h/.gitconfig', GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '',
  });
  assert.equal(cleanGitEnv({ PATH: '/usr/bin' }).PATH, '/usr/bin', 'no token: nothing dropped by value');
});

test('tokenGitEnv: the header in git config from the environment, scoped to the one address, after a reset; no redirect, the certificate check on, no credential helper; the token itself nowhere', () => {
  const g = tokenGitEnv({ ...JOB, PATH: '/usr/bin', GITHUB_TOKEN: TOKEN }, TOKEN, OUR_REMOTE);
  const header = `Authorization: Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`;
  assert.equal(authHeader(TOKEN), header);
  assert.deepEqual(g, {
    PATH: '/usr/bin', FORGEJO_SERVER_URL: JOB.FORGEJO_SERVER_URL, FORGEJO_REPOSITORY: JOB.FORGEJO_REPOSITORY, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '',
    GIT_CONFIG_COUNT: '5',
    GIT_CONFIG_KEY_0: `http.${OUR_REMOTE}.extraHeader`, GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: `http.${OUR_REMOTE}.extraHeader`, GIT_CONFIG_VALUE_1: header,
    GIT_CONFIG_KEY_2: `http.${OUR_REMOTE}.followRedirects`, GIT_CONFIG_VALUE_2: 'false',
    GIT_CONFIG_KEY_3: `http.${OUR_REMOTE}.sslVerify`, GIT_CONFIG_VALUE_3: 'true',
    GIT_CONFIG_KEY_4: 'credential.helper', GIT_CONFIG_VALUE_4: '',
  });
  assert.ok(!Object.values(g).some((v) => v.includes(TOKEN)), 'the token appears only base64-encoded, in the header');
  assert.throws(() => tokenGitEnv(JOB, '', OUR_REMOTE), /no token/);
});

test('anonGitEnv: no header (a configured one is reset at the address), no credential helper, no token', () => {
  const g = anonGitEnv({ ...JOB, PATH: '/usr/bin' }, TOKEN, GITHUB_REMOTE);
  assert.deepEqual(g, {
    PATH: '/usr/bin', FORGEJO_SERVER_URL: JOB.FORGEJO_SERVER_URL, FORGEJO_REPOSITORY: JOB.FORGEJO_REPOSITORY, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '',
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: `http.${GITHUB_REMOTE}.extraHeader`, GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'credential.helper', GIT_CONFIG_VALUE_1: '',
  });
});

test('over http: the header goes to the address it is scoped to, and to no other address (another repo on the same server, another server)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-pages-git-'));
  const cfg = path.join(root, 'gitconfig');
  fs.writeFileSync(cfg, '');
  const base = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C', ...JOB };
  for (const repo of ['azoz778/bona.git', 'azoz778/other.git']) {
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(root, 'a', repo)], { env: base });
  }
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(root, 'b', 'azoz778', 'bona.git')], { env: base });
  const expect = authHeader(TOKEN).replace(/^Authorization: /, '');
  const a = await startGitHttp({ root: path.join(root, 'a'), expectAuth: expect, log: path.join(root, 'a.log') });
  const b = await startGitHttp({ root: path.join(root, 'b'), expectAuth: expect, log: path.join(root, 'b.log') });
  try {
    const remote = `${a.url}/azoz778/bona.git`;
    const env = tokenGitEnv(base, TOKEN, remote);
    const ls = (url) => spawnSync('git', ['ls-remote', url], { cwd: root, env, encoding: 'utf8' });
    assert.equal(ls(remote).status, 0, 'the scoped address: signed in');
    assert.notEqual(ls(`${a.url}/azoz778/other.git`).status, 0, 'another repo on the same server: no header, 401');
    assert.notEqual(ls(`${b.url}/azoz778/bona.git`).status, 0, 'another server: no header, 401');
    const auths = (stub, repo) => [...new Set(stub.requests().filter((q) => q.path.startsWith(`/azoz778/${repo}.git/`)).map((q) => q.auth))];
    assert.deepEqual(auths(a, 'bona'), ['ok']);
    assert.deepEqual(auths(a, 'other'), ['none']);
    assert.deepEqual(auths(b, 'bona'), ['none']);
  } finally {
    await a.stop();
    await b.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a config file cannot turn the redirect back on or the certificate check off for our address, at any scope (git config --get-urlmatch, as git reads it)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-pages-git-'));
  try {
    const cfg = path.join(root, 'gitconfig');
    fs.writeFileSync(cfg, ['', 'https://huawei.tail41aaa6.ts.net', 'https://huawei.tail41aaa6.ts.net/azoz778', OUR_REMOTE, `${OUR_REMOTE}/`]
      .map((u) => `[http${u ? ` "${u}"` : ''}]\n\tsslVerify = false\n\tfollowRedirects = true\n`).join(''));
    const base = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' };
    const get = (env, key) => spawnSync('git', ['config', '--type=bool', '--get-urlmatch', key, OUR_REMOTE], { cwd: root, env, encoding: 'utf8' }).stdout.trim();
    assert.equal(get(base, 'http.sslVerify'), 'false', 'the file alone: the check off (the test is real)');
    assert.equal(get(base, 'http.followRedirects'), 'true', 'the file alone: redirects followed');
    const env = tokenGitEnv(base, TOKEN, OUR_REMOTE);
    assert.equal(get(env, 'http.sslVerify'), 'true');
    assert.equal(get(env, 'http.followRedirects'), 'false');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('over http: a redirect from our address to another host (301, 307) is not followed: the other host gets no request, so never the header', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-pages-git-'));
  const cfg = path.join(root, 'gitconfig');
  fs.writeFileSync(cfg, '');
  const base = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C', ...JOB };
  fs.mkdirSync(path.join(root, 'a'));
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(root, 'b', 'azoz778', 'bona.git')], { env: base });
  const expect = authHeader(TOKEN).replace(/^Authorization: /, '');
  // The other host serves anybody, and records whether the header came.
  const b = await startGitHttp({ root: path.join(root, 'b'), expectAuth: expect, log: path.join(root, 'b.log'), open: true });
  const stubs = [b];
  try {
    for (const status of [301, 307]) {
      const a = await startGitHttp({ root: path.join(root, 'a'), expectAuth: expect, log: path.join(root, `a-${status}.log`), redirect: { status, to: b.url } });
      stubs.push(a);
      const remote = `${a.url}/azoz778/bona.git`;
      const env = tokenGitEnv(base, TOKEN, remote);
      const before = b.requests().length;
      const r = spawnSync('git', ['ls-remote', remote], { cwd: root, env, encoding: 'utf8' });
      assert.notEqual(r.status, 0, `${status}: the redirect is an error`);
      assert.ok(!`${r.stdout}${r.stderr}`.includes(B64) && !`${r.stdout}${r.stderr}`.includes(TOKEN), 'nothing of the token printed');
      assert.deepEqual(a.requests().map((q) => [q.method, q.auth]), [['GET', 'ok']], `${status}: our address got the one first request, nothing more`);
      assert.equal(b.requests().length, before, `${status}: the other host got no request at all`);
      // The same command with git's default (initial) follows the redirect to the other host: the setting is what stops it.
      const dflt = { ...env, [valueName(env, '.followRedirects')]: 'initial' };
      spawnSync('git', ['ls-remote', remote], { cwd: root, env: dflt, encoding: 'utf8' });
      assert.ok(b.requests().length > before, `${status}: without the setting git follows it (the test is real)`);
    }
  } finally {
    for (const s of stubs) await s.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('over http: after a 401, no askpass program runs (core.askPass in a config file, SSH_ASKPASS in the environment), with or without the token', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-pages-git-'));
  const marker = path.join(root, 'askpass-ran');
  const askpass = path.join(root, 'askpass.sh');
  fs.writeFileSync(askpass, `#!/bin/sh\necho ran >> '${marker}'\necho x\n`, { mode: 0o755 });
  const cfg = path.join(root, 'gitconfig');
  fs.writeFileSync(cfg, `[core]\n\taskPass = ${askpass}\n`);
  const plain = path.join(root, 'gitconfig-plain');
  fs.writeFileSync(plain, '');
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(root, 'srv', 'azoz778', 'bona.git')], { env: { PATH: process.env.PATH, HOME: root } });
  // The server takes another token only: every request of ours gets a 401, as a sign-in request does.
  const stub = await startGitHttp({ root: path.join(root, 'srv'), expectAuth: authHeader('beef'.repeat(10)).replace(/^Authorization: /, ''), log: path.join(root, 'http.log') });
  try {
    const remote = `${stub.url}/azoz778/bona.git`;
    const ran = () => fs.existsSync(marker);
    for (const [what, gcfg, extra] of [['core.askPass in a config file', cfg, {}], ['SSH_ASKPASS in the environment', plain, { SSH_ASKPASS: askpass }]]) {
      const base = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: gcfg, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C', ...JOB, ...extra };
      for (const [kind, env] of [['tokenGitEnv', tokenGitEnv(base, TOKEN, remote)], ['anonGitEnv', anonGitEnv(base, TOKEN, remote)]]) {
        fs.rmSync(marker, { force: true });
        const r = spawnSync('git', ['ls-remote', remote], { cwd: root, env, encoding: 'utf8' });
        assert.notEqual(r.status, 0, `${what}, ${kind}: the 401 ends the command`);
        assert.match(r.stderr, /terminal prompts disabled|Authentication failed|could not read Username/, `${what}, ${kind}`);
        assert.equal(ran(), false, `${what}, ${kind}: no askpass program ran`);
        // Without the empty GIT_ASKPASS (and with the SSH_ASKPASS that cleanGitEnv drops), git runs the program.
        const without = { ...env, ...extra };
        delete without.GIT_ASKPASS;
        spawnSync('git', ['ls-remote', remote], { cwd: root, env: without, encoding: 'utf8' });
        assert.equal(ran(), true, `${what}, ${kind}: without the setting git runs it (the test is real)`);
      }
    }
  } finally {
    await stub.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('NODE_DEBUG naming child_process: both scripts, started as in the job (Node reads it at start-up), refuse before any git command; nothing of the token printed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-pages-git-'));
  try {
    const cfg = path.join(root, 'gitconfig');
    fs.writeFileSync(cfg, NO_NETWORK);
    fs.mkdirSync(path.join(root, 'dist'));
    fs.writeFileSync(path.join(root, 'dist', 'build.json'), `${JSON.stringify({ sha: 'c'.repeat(40), build: '7-0a1b2c3d' })}\n`);
    fs.mkdirSync(path.join(root, 'runner-temp'));
    const base = {
      PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C', ...JOB, GITHUB_TOKEN: TOKEN,
      RUNNER_TEMP: path.join(root, 'runner-temp'), BONA_SITE_MODE: '', BONA_SITE_PUSHED_COMMIT: 'd'.repeat(40),
    };
    const sp = gitSpy({ dir: root, env: base, token: TOKEN, b64: B64 });
    const script = (name) => fileURLToPath(new URL(`../ci/${name}`, import.meta.url));
    for (const [name, args] of [['publish-pages-branch.mjs', ['dist', 'push', '7']], ['verify-live.mjs', ['dist']]]) {
      for (const debug of ['child_process', 'net,CHILD_*']) {
        const r = spawnSync(process.execPath, [script(name), ...args], { cwd: root, env: { ...sp.env, NODE_DEBUG: debug }, encoding: 'utf8' });
        assert.equal(r.status, 1, `${name} ${debug}: ${r.stderr}`);
        assert.match(r.stderr, /RED: NODE_DEBUG=.* makes Node print the environment/, `${name} ${debug}`);
        assert.doesNotMatch(r.stderr, /^CHILD_PROCESS /m, `${name} ${debug}: Node printed no child process`);
        assert.ok(![r.stdout, r.stderr].join('\n').includes(B64) && ![r.stdout, r.stderr].join('\n').includes(TOKEN), `${name} ${debug}: nothing of the token`);
      }
    }
    assert.deepEqual(sp.calls(), [], 'no git command ran');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
