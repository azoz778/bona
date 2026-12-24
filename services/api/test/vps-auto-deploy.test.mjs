// services/api/test/vps-auto-deploy.test.mjs — the automatic deploy of bona-api on the VPS (16 Dec 2026):
// auto-deploy.sh (bona-auto-deploy.timer), the deploy lock and the deployed-commit record of deploy.sh, telegram-send.sh,
// lib.sh RESTART_PATHS and the two units. Nothing here touches the network or a real server: HOME is a temp dir,
// sudo/systemctl/curl/docker are the shims in fixtures/vps-shims, "origin" is a bare repo in a temp dir (real git, no
// user or system git config), and the Telegram sender of auto-deploy.sh is a stand-in that writes to a file.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IDS_FILE, PKG_FILE, SITE_FILE } from '../lib/config.mjs';
import { PROMPT_DIR } from '../lib/brain/prompt.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VPS = path.resolve(HERE, '../../deploy/vps');
const SHIMS = path.join(HERE, 'fixtures', 'vps-shims');
const REPO_ROOT = path.resolve(HERE, '../../..');
const AUTO = path.join(VPS, 'auto-deploy.sh');
const DEPLOY = path.join(VPS, 'deploy.sh');
const SNAP = 'bona-deploy-20261216T000000Z.db'; // what the node shim's db-snapshot line names
const SHA = /^[0-9a-f]{40}$/;
const stripAnsi = (t) => t.replace(/\x1b\[[0-9;]*m/g, '');
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Every temp dir of this file goes at the end (deploy.sh runs this suite on the VPS at every deploy).
const TEMP = [];
const tempDir = (prefix) => { const d = mkdtempSync(path.join(tmpdir(), prefix)); TEMP.push(d); return d; };
after(() => { for (const d of TEMP) rmSync(d, { recursive: true, force: true }); });

// git without the user's or the system's config (no hooks, no signing, no default branch of this PC)
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: cwd, ...GIT_ENV } });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
const exe = (file, text) => { writeFileSync(file, text, { mode: 0o755 }); return file; };

// The shims these scripts call on the VPS, without the git shim: auto-deploy.sh needs a real git.
function shimBin(root) {
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  for (const s of ['sudo', 'systemctl', 'curl', 'docker']) symlinkSync(path.join(SHIMS, s), path.join(bin, s));
  return bin;
}

// world() → an origin with main, the VPS checkout cloned from it (BONA_VPS_REPO), a VPS HOME whose pinned node is the
// node shim, the live commit recorded as the first commit, a stand-in deploy.sh and a stand-in Telegram sender.
const FILES = {
  'services/api/index.mjs': "import './lib/a.mjs';\n",
  'services/api/lib/a.mjs': 'export const a = 1;\n',
  'services/api/retell/ids.json': '{}\n',
  'services/api/retell/prompt.md': 'Dana, the voice agent\n',
  'services/api/retell/prompt-whatsapp.md': 'Dana on WhatsApp\n',
  'services/api/retell/provision.mjs': '// uploads the two prompts to Retell\n',
  'services/api/prompts/assistant.md': 'prompt\n',
  'services/api/test/a.test.mjs': '// a test\n',
  'services/api/eval/run.mjs': '// the brain eval\n',
  'services/api/bin/tool.mjs': '// a tool\n',
  'services/package.json': '{ "version": "1.0.0" }\n',
  'services/README.md': '# services\n',
  'services/deploy/vps/notes.txt': 'deploy scripts\n',
  'src/data/listings.json': '[]\n',
  'src/data/units.json': '[]\n',
  'src/data/faq.json': '[]\n',
  'src/data/site.json': '{ "url": "https://example.invalid" }\n',
  'docs/plan.md': '# plan\n',
};
// The stand-in for deploy.sh, with deploy.sh's files: started-commit from the restart on, deployed-commit (and no
// started-commit) once /health passed. FAKE_DEPLOY: ok, a step name (that step failed, as deploy.sh says it), silent
// (no result line), killed / killed-after-restart (SIGKILL to auto-deploy.sh, as a reboot or the OOM killer would,
// before or after the restart), or killed-after-result (deploy.sh had printed its result line).
const FAKE_DEPLOY = `#!/usr/bin/env bash
set -u
lock="$HOME/bona-data/deploy/deploy.lock"
if [ /proc/self/fd/9 -ef "$lock" ]; then fd=held; else fd=none; fi
printf 'deploy.sh by=%s lock=%s\\n' "\${BONA_DEPLOY_BY:-}" "$fd" >> "$SHIM_LOG"
from=$(cat "$HOME/bona-data/deploy/deployed-commit" 2>/dev/null || echo unknown)
to=$(git -C "$BONA_VPS_REPO" rev-parse origin/main)
echo "==> Pull (stand-in)"
started() { printf '%s\\n' "$to" > "$HOME/bona-data/deploy/started-commit"; }
case "\${FAKE_DEPLOY:-ok}" in
  restart | health | record | silent | killed-after-restart) started ;;
esac
case "\${FAKE_DEPLOY:-ok}" in
  ok) git -C "$BONA_VPS_REPO" pull --ff-only -q; to=$(git -C "$BONA_VPS_REPO" rev-parse HEAD)
      printf '%s\\n' "$to" > "$HOME/bona-data/deploy/deployed-commit"; rm -f "$HOME/bona-data/deploy/started-commit"
      echo "deploy-result ok from=$from to=$to snapshot=${SNAP}\${FAKE_REPO_SYNC:+ repo_sync=$FAKE_REPO_SYNC}"; exit 0 ;;
  silent) exit 137 ;;
  killed | killed-after-restart) kill -KILL "$PPID"; exit 137 ;;
  killed-after-result) echo "deploy-result failed step=tests from=$from to=$to snapshot=unknown"; kill -KILL "$PPID"; exit 143 ;;
  *) echo "deploy-result failed step=$FAKE_DEPLOY from=$from to=$to snapshot=${SNAP}\${FAKE_REPO_SYNC:+ repo_sync=$FAKE_REPO_SYNC}"; exit 1 ;;
esac
`;
function world() {
  const root = tempDir('bona-auto-');
  const origin = path.join(root, 'origin.git');
  const work = path.join(root, 'work');
  const repo = path.join(root, 'repo');
  const home = path.join(root, 'home');
  mkdirSync(origin); git(origin, 'init', '-q', '--bare', '-b', 'main');
  mkdirSync(work); git(work, 'init', '-q', '-b', 'main');
  git(work, 'remote', 'add', 'origin', origin);
  const commit = (files, msg) => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
      writeFileSync(path.join(work, f), text);
    }
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', msg);
    git(work, 'push', '-q', 'origin', 'main');
    return git(work, 'rev-parse', 'HEAD');
  };
  const first = commit(FILES, 'Start');
  git(root, 'clone', '-q', origin, repo);
  const deployDir = path.join(home, 'bona-data', 'deploy');
  mkdirSync(deployDir, { recursive: true, mode: 0o700 });
  const nodeBin = path.join(home, '.local', 'opt', 'node-v24.19.0-linux-x64', 'bin');
  mkdirSync(nodeBin, { recursive: true });
  symlinkSync(path.join(SHIMS, 'node'), path.join(nodeBin, 'node'));
  const log = path.join(root, 'shim.log');
  writeFileSync(log, '');
  const fakeDeploy = exe(path.join(root, 'deploy.sh'), FAKE_DEPLOY);
  const sent = path.join(root, 'sent');
  const sendFails = path.join(root, 'send-fails');
  const send = exe(path.join(root, 'send.sh'), `#!/usr/bin/env bash\n[ -e '${sendFails}' ] && exit 1\n{ cat; echo ---; } >> '${sent}'\n`);
  const bin = shimBin(root);
  const live = path.join(deployDir, 'deployed-commit');
  writeFileSync(live, `${first}\n`);
  const env = {
    PATH: `${bin}:${process.env.PATH}`, HOME: home, SHIM_LOG: log, BONA_VPS_REPO: repo, BONA_WAIT_SCALE: '0',
    BONA_DEPLOY_SH: fakeDeploy, BONA_TELEGRAM_SEND: send, BONA_TELEGRAM_API: 'https://telegram.invalid', ...GIT_ENV,
  };
  const run = (extra = {}, script = AUTO) => {
    const r = spawnSync('bash', [script], { encoding: 'utf8', env: { ...env, ...extra }, cwd: root });
    return { status: r.status, out: stripAnsi(r.stdout + r.stderr), stdout: r.stdout };
  };
  const lines = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
  const deploys = () => lines().filter((l) => l.startsWith('deploy.sh '));
  const messages = () => (existsSync(sent) ? readFileSync(sent, 'utf8').split('---\n').filter(Boolean).map((m) => m.trim()) : []);
  const subject = (sha) => git(work, 'log', '-1', '--format=%s', sha);
  const attempts = () => (existsSync(path.join(deployDir, 'attempts')) ? readFileSync(path.join(deployDir, 'attempts'), 'utf8').trim().split(' ') : null);
  const logs = () => (existsSync(path.join(deployDir, 'logs')) ? readdirSync(path.join(deployDir, 'logs')).sort() : []);
  return { root, origin, work, repo, home, deployDir, live, log, env, run, lines, deploys, messages, commit, first, subject, attempts, logs, sendFails, bin };
}
const liveMessage = (w, to, from) => `Bona API live: ${to.slice(0, 7)} "${w.subject(to)}" (was ${from ? from.slice(0, 7) : 'unknown'}). Way back: revert on main. Snapshot: ${SNAP}.`;

// ---------------------------------------------------------------- nothing to do
test('auto-deploy.sh: the live commit is main — exit 0, no output, no deploy, no message, no log, no systemctl', () => {
  const w = world();
  const r = w.run();
  assert.equal(r.status, 0, r.out);
  assert.equal(r.out, '', 'silent when there is nothing to do');
  assert.deepEqual(w.deploys(), []);
  assert.deepEqual(w.lines(), [], 'not even a systemctl question');
  assert.deepEqual(w.messages(), []);
  assert.deepEqual(w.logs(), []);
});

test('auto-deploy.sh: commits that change nothing bona-api loads (listings, units, faq, tests, eval, bin, docs, deploy notes) — no deploy, no restart', () => {
  const w = world();
  for (const f of ['src/data/listings.json', 'src/data/units.json', 'src/data/faq.json', 'services/api/test/a.test.mjs', 'services/api/eval/run.mjs', 'services/api/bin/tool.mjs', 'services/README.md', 'docs/plan.md', 'services/deploy/vps/notes.txt']) {
    w.commit({ [f]: `changed ${f}\n` }, `Data: ${f}`);
    const r = w.run();
    assert.equal(r.status, 0, `${f}\n${r.out}`);
    assert.equal(r.out, '', `${f}: silent`);
    assert.deepEqual(w.deploys(), [], `${f}: no deploy`);
  }
  assert.deepEqual(w.messages(), []);
  assert.equal(readFileSync(w.live, 'utf8').trim(), w.first, 'the live commit is still the one that was deployed');
});

// ---------------------------------------------------------------- a deploy
test('auto-deploy.sh: a code change — deploy.sh runs once, as auto, with the lock handed down; one "live" message; the next run has nothing to do', () => {
  const w = world();
  w.commit({ 'src/data/listings.json': '["a listing"]\n' }, 'Listing commit before');
  const to = w.commit({ 'services/api/lib/a.mjs': 'export const a = 2;\n' }, 'Fix: the answer is two');
  const r = w.run();
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(w.deploys(), ['deploy.sh by=auto lock=held']);
  assert.deepEqual(w.messages(), [liveMessage(w, to, w.first)]);
  assert.match(r.out, new RegExp(`deploying ${to.slice(0, 7)} \\(live: ${w.first.slice(0, 7)}, try 1\\); log: `));
  assert.match(r.out, /deploy-result ok /, 'the result line goes to the journal');
  assert.equal(w.attempts(), null, 'no attempts file after a deploy that passed');
  const logs = w.logs();
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`^\\d{8}T\\d{6}Z-${to.slice(0, 7)}\\.log$`));
  assert.match(readFileSync(path.join(w.deployDir, 'logs', logs[0]), 'utf8'), /^==> Pull \(stand-in\)$/m, 'the whole output of deploy.sh is in the log');
  assert.equal(statSync(path.join(w.deployDir, 'logs')).mode & 0o777, 0o700);
  const again = w.run();
  assert.equal(again.status, 0, again.out);
  assert.equal(again.out, '');
  assert.equal(w.deploys().length, 1, 'deployed once');
  assert.equal(w.messages().length, 1, 'told once');
});

test('auto-deploy.sh: what bona-api reads at start is code too — index.mjs, retell/ids.json, prompts, services/package.json, src/data/site.json each deploy', () => {
  const w = world();
  let from = w.first;
  for (const f of ['services/api/index.mjs', 'services/api/retell/ids.json', 'services/api/prompts/assistant.md', 'services/package.json', 'src/data/site.json']) {
    const to = w.commit({ [f]: `changed ${f}\n` }, `Change ${f}`);
    const r = w.run();
    assert.equal(r.status, 0, `${f}\n${r.out}`);
    assert.equal(w.messages().at(-1), liveMessage(w, to, from), f);
    from = to;
  }
  assert.equal(w.deploys().length, 5);
});

test('auto-deploy.sh: the live commit unknown (no file, or not a commit) — deploy once', () => {
  for (const content of [null, '', 'abc1234\n', 'not a commit at all\n', `${'g'.repeat(40)}\n`]) {
    const w = world();
    if (content === null) rmSync(w.live); else writeFileSync(w.live, content);
    const r = w.run();
    assert.equal(r.status, 0, `${JSON.stringify(content)}\n${r.out}`);
    assert.deepEqual(w.deploys(), ['deploy.sh by=auto lock=held'], JSON.stringify(content));
    assert.equal(w.messages()[0], liveMessage(w, w.first, null), 'was unknown');
    assert.equal(w.run().out, '', 'then nothing to do');
  }
});

test('auto-deploy.sh: a commit the checkout cannot compare with the live one (not in the repo) — deploy', () => {
  const w = world();
  writeFileSync(w.live, `${'0123456789abcdef'.repeat(2)}01234567\n`);
  const r = w.run();
  assert.equal(r.status, 0, r.out);
  assert.equal(w.deploys().length, 1);
});

// ---------------------------------------------------------------- failures: one message each, the right class
const OLD = (step) => new RegExp(`^Bona API deploy FAILED at ${step} for [0-9a-f]{7} ".*"\\. The API still runs the OLD code \\([0-9a-f]{7}\\)\\. It tries again \\(3 times, then once an hour\\) until main has new code\\. Log: /.*\\.log$`);
const NEW = (step) => new RegExp(`^Bona API deploy FAILED at ${step} for [0-9a-f]{7} ".*"\\. ${step === 'restart' ? 'systemd did not restart it: the API may be on the NEW code or down, and is NOT healthy' : 'The API is on the NEW code and is NOT healthy'}\\. No rollback and no retry of this code: revert on main, or fix it on main\\. Snapshot before it: ${reEsc(SNAP)}\\. Log: /.*\\.log$`);
const logOf = (msg) => msg.slice(msg.lastIndexOf('Log: ') + 5);

for (const step of ['pull', 'tests', 'snapshot']) {
  test(`auto-deploy.sh: deploy.sh failed at ${step} — exit 1, one message: that step, the OLD code still runs, the log`, () => {
    const w = world();
    const to = w.commit({ 'services/api/lib/a.mjs': `// ${step}\n` }, `Code that fails at ${step}`);
    const r = w.run({ FAKE_DEPLOY: step });
    assert.equal(r.status, 1, r.out);
    const [msg, ...more] = w.messages();
    assert.deepEqual(more, []);
    assert.match(msg, OLD(step));
    assert.ok(msg.includes(`for ${to.slice(0, 7)} "Code that fails at ${step}"`), msg);
    assert.ok(msg.includes(`OLD code (${w.first.slice(0, 7)})`), msg);
    assert.ok(existsSync(logOf(msg)), `the log it names exists: ${logOf(msg)}`);
    assert.equal(readFileSync(w.live, 'utf8').trim(), w.first, 'the live commit is not changed');
  });
}

test('auto-deploy.sh: at most 3 tries of one code, then one an hour; the same failure is told once; a data commit on top is the same code; new code starts over', () => {
  const w = world();
  w.commit({ 'services/api/lib/a.mjs': '// red tests\n' }, 'Red tests');
  for (let i = 1; i <= 3; i += 1) {
    const r = w.run({ FAKE_DEPLOY: 'tests' });
    assert.equal(r.status, 1, r.out);
    assert.equal(w.deploys().length, i, `try ${i} runs deploy.sh`);
    assert.equal(w.attempts()[1], String(i));
  }
  assert.equal(w.messages().length, 1, 'one message for the same failure of the same code');
  const held = w.run({ FAKE_DEPLOY: 'tests' });
  assert.equal(held.status, 1, held.out);
  assert.match(held.out, /3 tries of its code failed \(failed:tests\); the next try comes within the hour/);
  assert.equal(w.deploys().length, 3, 'no 4th try within the hour');
  // a listings commit on top: the same code, so the same count and no new message
  w.commit({ 'src/data/listings.json': '["x"]\n' }, 'Listing on top');
  assert.equal(w.run({ FAKE_DEPLOY: 'tests' }).status, 1);
  assert.equal(w.deploys().length, 3);
  // an hour later: one more try
  const a = w.attempts();
  a[3] = String(Math.floor(Date.now() / 1000) - 3601);
  writeFileSync(path.join(w.deployDir, 'attempts'), `${a.join(' ')}\n`);
  assert.equal(w.run({ FAKE_DEPLOY: 'tests' }).status, 1);
  assert.equal(w.deploys().length, 4, 'one try after an hour');
  assert.equal(w.attempts()[1], '4');
  assert.equal(w.run({ FAKE_DEPLOY: 'tests' }).status, 1);
  assert.equal(w.deploys().length, 4, 'and then the hour starts again');
  assert.equal(w.messages().length, 1, 'still one message');
  // new code: tries start over, and it deploys
  const fix = w.commit({ 'services/api/lib/a.mjs': '// green\n' }, 'Fix the tests');
  const r = w.run();
  assert.equal(r.status, 0, r.out);
  assert.equal(w.deploys().length, 5);
  assert.equal(w.messages().at(-1), liveMessage(w, fix, w.first));
  assert.equal(w.attempts(), null);
});

for (const step of ['restart', 'health']) {
  test(`auto-deploy.sh: deploy.sh failed at ${step} — the NEW code is not healthy: one message, then no retry of that code (data commits on top too) until new code`, () => {
    const w = world();
    const bad = w.commit({ 'services/api/lib/a.mjs': `// breaks at ${step}\n` }, `Breaks at ${step}`);
    const r = w.run({ FAKE_DEPLOY: step });
    assert.equal(r.status, 1, r.out);
    const [msg] = w.messages();
    assert.match(msg, NEW(step));
    assert.ok(msg.includes(`for ${bad.slice(0, 7)} "Breaks at ${step}"`), msg);
    assert.ok(existsSync(logOf(msg)));
    for (let i = 0; i < 2; i += 1) {
      const again = w.run({ FAKE_DEPLOY: step });
      assert.equal(again.status, 1, again.out);
      assert.match(again.out, new RegExp(`not deploying ${bad.slice(0, 7)}: bona-api was restarted on its code \\(${bad.slice(0, 7)}\\) and /health did not confirm it\\. Waiting for other code on main \\(a fix or a revert\\), or a hand deploy that passes`));
    }
    w.commit({ 'src/data/listings.json': '["y"]\n' }, 'Listing on top');
    assert.equal(w.run({ FAKE_DEPLOY: step }).status, 1);
    assert.equal(w.deploys().length, 1, 'no retry: every try would take a snapshot and push out the one before the migrations');
    assert.equal(w.messages().length, 1);
    // the way back: a revert on main. Its code is the code of the live commit, but bona-api runs the broken code
    // (started-commit), so it is deployed (and restarted), not skipped as "nothing changed since the live commit".
    const revert = w.commit({ 'services/api/lib/a.mjs': FILES['services/api/lib/a.mjs'] }, 'Revert the break');
    assert.equal(w.run().status, 0, 'the revert is deployed');
    assert.equal(w.deploys().length, 2);
    assert.equal(w.messages().at(-1), liveMessage(w, revert, w.first));
    assert.ok(!existsSync(path.join(w.deployDir, 'started-commit')));
    assert.equal(w.run().out, '', 'then nothing to do');
  });
}

test('auto-deploy.sh: after a code that was not healthy, a fix whose tests fail is capped like any code (3 tries, then once an hour), not tried every 5 minutes', () => {
  const w = world();
  const bad = w.commit({ 'services/api/lib/a.mjs': '// breaks\n' }, 'Breaks');
  assert.equal(w.run({ FAKE_DEPLOY: 'health' }).status, 1);
  w.commit({ 'services/api/lib/a.mjs': '// fix, red tests\n' }, 'Fix with red tests');
  for (let i = 1; i <= 3; i += 1) assert.equal(w.run({ FAKE_DEPLOY: 'tests' }).status, 1);
  assert.equal(w.deploys().length, 4, 'the broken code once, then the fix 3 times');
  const held = w.run({ FAKE_DEPLOY: 'tests' });
  assert.equal(held.status, 1);
  assert.match(held.out, /3 tries of its code failed \(failed:tests\); the next try comes within the hour/);
  assert.equal(w.deploys().length, 4, 'no 4th try of the fix within the hour');
  assert.equal(readFileSync(path.join(w.deployDir, 'started-commit'), 'utf8'), `${bad}\n`, 'the API still runs the broken code');
  const msgs = w.messages();
  assert.equal(msgs.length, 2);
  assert.ok(msgs[1].startsWith(`Bona API deploy FAILED at tests for `), msgs[1]);
  assert.ok(msgs[1].includes(`"Fix with red tests". The API still runs the OLD code (${bad.slice(0, 7)}, started by an earlier deploy and NOT confirmed healthy). It tries again`), msgs[1]);
});

test('auto-deploy.sh: a hand deploy that records main ends the wait (and the attempts file goes)', () => {
  const w = world();
  const bad = w.commit({ 'services/api/lib/a.mjs': '// needs a secret first\n' }, 'Needs a hand step');
  assert.equal(w.run({ FAKE_DEPLOY: 'health' }).status, 1);
  assert.equal(readFileSync(path.join(w.deployDir, 'started-commit'), 'utf8'), `${bad}\n`);
  assert.equal(w.run().status, 1, 'held');
  // what deploy.sh by hand does once /health passed
  writeFileSync(w.live, `${bad}\n`);
  rmSync(path.join(w.deployDir, 'started-commit'));
  const r = w.run();
  assert.equal(r.status, 0, r.out);
  assert.equal(r.out, '');
  assert.equal(w.attempts(), null);
});

test('auto-deploy.sh: deploy.sh could not record the deploy — told once, no retry of that code', () => {
  const w = world();
  w.commit({ 'services/api/lib/a.mjs': '// x\n' }, 'Disk full day');
  assert.equal(w.run({ FAKE_DEPLOY: 'record' }).status, 1);
  assert.match(w.messages()[0], /^Bona API [0-9a-f]{7} "Disk full day" is live and healthy, but deploy\.sh could not record it in .*deployed-commit\. No retry of this code\. Log: \//);
  assert.equal(w.run({ FAKE_DEPLOY: 'record' }).status, 1);
  assert.equal(w.deploys().length, 1);
});

test('auto-deploy.sh: deploy.sh printed no result after the restart — "ended without a result", NEW code, no retry of that code', () => {
  const w = world();
  w.commit({ 'services/api/lib/a.mjs': '// x\n' }, 'Silent');
  assert.equal(w.run({ FAKE_DEPLOY: 'silent' }).status, 1);
  assert.match(w.messages()[0], /^Bona API deploy of [0-9a-f]{7} "Silent" ended without a result \(killed, timed out, or the server restarted\) after the restart: the API may be on the NEW code and NOT healthy\. No retry of this code\. Log: \//);
  assert.equal(w.run().status, 1);
  assert.equal(w.deploys().length, 1);
});

test('auto-deploy.sh: a run killed while deploy.sh ran — the next run tells the owner from its log (once), then goes on', () => {
  const w = world();
  w.commit({ 'services/api/lib/a.mjs': '// x\n' }, 'Killed mid-deploy');
  const k = w.run({ FAKE_DEPLOY: 'killed-after-restart' });
  assert.notEqual(k.status, 0);
  assert.equal(w.attempts()[2], 'running', 'it died before it read its result');
  assert.deepEqual(w.messages(), []);
  const r = w.run();
  assert.equal(r.status, 1, r.out);
  assert.match(w.messages()[0], /ended without a result \(killed, timed out, or the server restarted\) after the restart: the API may be on the NEW code and NOT healthy/);
  assert.equal(w.deploys().length, 1, 'no new try: it died after the restart');
  // killed before the restart: the OLD code still runs, so it is told, then tried again
  const w1 = world();
  const to = w1.commit({ 'services/api/lib/a.mjs': '// z\n' }, 'Killed in the tests');
  w1.run({ FAKE_DEPLOY: 'killed' });
  const r1 = w1.run();
  assert.equal(r1.status, 0, r1.out);
  assert.match(w1.messages()[0], /^Bona API deploy of [0-9a-f]{7} "Killed in the tests" ended without a result \(killed, timed out, or the server restarted\) before the restart: the API still runs the OLD code\. It tries again \(3 times, then once an hour\)\. Log: \//);
  assert.equal(w1.messages()[1], liveMessage(w1, to, w1.first));
  assert.equal(w1.deploys().length, 2);
  // deploy.sh had printed its result (the unit's timeout: SIGTERM ends deploy.sh through its EXIT trap) → that step
  const w2 = world();
  w2.commit({ 'services/api/lib/a.mjs': '// y\n' }, 'Timed out in the tests');
  w2.run({ FAKE_DEPLOY: 'killed-after-result' });
  const r2 = w2.run({ FAKE_DEPLOY: 'tests' });
  assert.equal(r2.status, 1, r2.out);
  assert.match(w2.messages()[0], OLD('tests'));
  assert.equal(w2.messages().length, 1);
  assert.equal(w2.deploys().length, 2, 'the tests failed with the OLD code running: tried again');
  assert.equal(w2.attempts()[1], '2');
});

// ---------------------------------------------------------------- when it must not deploy
test('auto-deploy.sh: another deploy holds the lock (by hand, or an earlier tick) — exit 0 at once, nothing run, nothing sent', () => {
  const w = world();
  w.commit({ 'services/api/lib/a.mjs': '// x\n' }, 'Code');
  const r = spawnSync('flock', [path.join(w.deployDir, 'deploy.lock'), '-c', `bash '${AUTO}'`], { encoding: 'utf8', env: w.env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout + r.stderr, '');
  assert.deepEqual(w.deploys(), []);
  assert.deepEqual(w.messages(), []);
  assert.equal(w.attempts(), null);
});

test('auto-deploy.sh: bona-api disabled here (rolled back to the PC) or stopped (a snapshot restore) — no deploy, exit 0', () => {
  for (const [shim, word] of [[{ SHIM_LOCAL_DISABLED: 'bona-api.service' }, 'disabled and active'], [{ SHIM_LOCAL_INACTIVE: 'bona-api.service' }, 'enabled and inactive']]) {
    const w = world();
    w.commit({ 'services/api/lib/a.mjs': '// x\n' }, 'Code');
    const r = w.run(shim);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, new RegExp(`bona-api is ${word} here: no automatic deploy of [0-9a-f]{7}`));
    assert.deepEqual(w.deploys(), []);
    assert.deepEqual(w.messages(), []);
    assert.ok(w.lines().every((l) => !/ (restart|stop|start|enable|disable) /.test(l)), w.lines().join('\n'));
  }
});

test('auto-deploy.sh: systemd cannot be asked (sudo -n refused) — exit 1, no deploy', () => {
  const w = world();
  w.commit({ 'services/api/lib/a.mjs': '// x\n' }, 'Code');
  const r = w.run({ SHIM_SUDO_FAIL: '1' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /could not ask systemd about bona-api/);
  assert.deepEqual(w.deploys(), []);
});

test('auto-deploy.sh: main cannot be fetched — exit 1, nothing deployed, nothing sent', () => {
  const w = world();
  git(w.repo, 'remote', 'set-url', 'origin', path.join(w.root, 'gone.git'));
  const r = w.run();
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /could not fetch main/);
  assert.deepEqual(w.deploys(), []);
  assert.deepEqual(w.messages(), []);
});

// ---------------------------------------------------------------- messages that could not be sent
test('auto-deploy.sh: Telegram down — the deploy still passes (exit 0), the message waits in the spool and goes with the next run; one older than a day is dropped', () => {
  const w = world();
  const to = w.commit({ 'services/api/lib/a.mjs': '// x\n' }, 'Code while Telegram is down');
  writeFileSync(w.sendFails, '');
  const r = w.run();
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Telegram did not take .*live-[0-9a-f]{40}; kept for the next run/);
  assert.deepEqual(w.messages(), []);
  const spool = path.join(w.deployDir, 'spool');
  assert.equal(readdirSync(spool).length, 1);
  assert.equal(w.run().status, 0, 'still down: nothing to do is still exit 0');
  assert.equal(readdirSync(spool).length, 1);
  rmSync(w.sendFails);
  const next = w.run();
  assert.equal(next.status, 0, next.out);
  assert.deepEqual(w.messages(), [liveMessage(w, to, w.first)]);
  assert.deepEqual(readdirSync(spool), []);
  // a message that could not be sent for more than a day is dropped, with a line in the journal
  const old = path.join(spool, '20261201T000000Z-fail-x-tests');
  writeFileSync(old, 'old news\n');
  const t = new Date(Date.now() - 25 * 3600 * 1000);
  utimesSync(old, t, t);
  const drop = w.run();
  assert.match(drop.out, /dropped a message that could not be sent for a day: 20261201T000000Z-fail-x-tests/);
  assert.deepEqual(readdirSync(spool), []);
  assert.equal(w.messages().length, 1);
});

test('auto-deploy.sh: keeps the newest 30 deploy logs', () => {
  const w = world();
  const logDir = path.join(w.deployDir, 'logs');
  mkdirSync(logDir, { recursive: true });
  for (let i = 0; i < 35; i += 1) writeFileSync(path.join(logDir, `202601${String(i + 1).padStart(2, '0')}T000000Z-abcdef0.log`), 'old\n');
  writeFileSync(path.join(logDir, 'notes.txt'), 'not a log of this script');
  const to = w.commit({ 'services/api/lib/a.mjs': '// x\n' }, 'Code');
  assert.equal(w.run().status, 0);
  const left = w.logs();
  assert.equal(left.filter((f) => f.endsWith('.log')).length, 30, left.join('\n'));
  assert.ok(left.some((f) => f.endsWith(`-${to.slice(0, 7)}.log`)), 'this run\'s log stays');
  assert.ok(!left.includes('20260101T000000Z-abcdef0.log') && left.includes('20260135T000000Z-abcdef0.log'), 'the oldest go');
  assert.ok(left.includes('notes.txt'), 'other files stay');
});

// ---------------------------------------------------------------- end to end, with the real deploy.sh
test('auto-deploy.sh + the real deploy.sh: deployed-commit and an "auto" history line after the health check, the live message names the snapshot', () => {
  const w = world();
  const to = w.commit({ 'services/api/lib/a.mjs': '// end to end\n' }, 'End to end');
  const r = w.run({ BONA_DEPLOY_SH: '' });
  assert.equal(r.status, 0, r.out);
  assert.equal(readFileSync(w.live, 'utf8'), `${to}\n`);
  const history = readFileSync(path.join(w.deployDir, 'history'), 'utf8').trim().split('\n');
  assert.equal(history.length, 1);
  assert.match(history[0], new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ ${w.first} ${to} auto ${reEsc(SNAP)}$`));
  assert.deepEqual(w.messages(), [liveMessage(w, to, w.first)]);
  assert.equal(git(w.repo, 'rev-parse', 'HEAD'), to, 'deploy.sh pulled main');
  const calls = w.lines();
  const at = (re) => calls.findIndex((l) => re.test(l));
  assert.ok(at(/^node .*db-snapshot\.mjs/) < at(/^sudo -n systemctl restart bona-api\.service$/), calls.join('\n'));
  assert.ok(at(/^sudo -n systemctl restart bona-api\.service$/) < at(/^curl .*127\.0\.0\.1:4120\/health$/), calls.join('\n'));
  assert.ok(at(/^sudo -n systemctl start bona-repo-sync\.timer$/) > 0, 'the repo-sync timer is back');
});

test('auto-deploy.sh + the real deploy.sh: /health never passes — FAILED at health, NEW code, nothing recorded', () => {
  const w = world();
  w.commit({ 'services/api/lib/a.mjs': '// unhealthy\n' }, 'Unhealthy');
  const r = w.run({ BONA_DEPLOY_SH: '', SHIM_LOCAL_HEALTH_FAIL: '1' });
  assert.equal(r.status, 1, r.out);
  assert.match(w.messages()[0], NEW('health'));
  assert.equal(readFileSync(w.live, 'utf8').trim(), w.first, 'deployed-commit is written only after /health passed');
  assert.equal(readFileSync(path.join(w.deployDir, 'started-commit'), 'utf8').trim(), git(w.repo, 'rev-parse', 'HEAD'), 'started-commit names the code it was restarted on');
  assert.ok(!existsSync(path.join(w.deployDir, 'history')), 'and so is the history line');
});

// ---------------------------------------------------------------- deploy.sh: the lock, the record, the result line
// fakeVpsHome() as in vps-deploy.test.mjs: the git shim (pull does nothing, rev-parse prints $SHIM_GIT_HEAD), node shim
// as the pinned node, sudo/systemctl/curl shims.
function vpsHome() {
  const home = tempDir('bona-vps-home-');
  const nodeBin = path.join(home, '.local', 'opt', 'node-v24.19.0-linux-x64', 'bin');
  mkdirSync(nodeBin, { recursive: true });
  symlinkSync(path.join(SHIMS, 'node'), path.join(nodeBin, 'node'));
  const repo = tempDir('bona-repo-');
  mkdirSync(path.join(repo, 'services'));
  const log = path.join(home, 'shim.log');
  writeFileSync(log, '');
  const env = { PATH: `${SHIMS}:${process.env.PATH}`, HOME: home, SHIM_LOG: log, BONA_VPS_REPO: repo, BONA_WAIT_SCALE: '0' };
  const deployDir = path.join(home, 'bona-data', 'deploy');
  const run = (extra = {}) => {
    const r = spawnSync('bash', [DEPLOY], { encoding: 'utf8', env: { ...env, ...extra } });
    return { status: r.status, stdout: stripAnsi(r.stdout), stderr: stripAnsi(r.stderr) };
  };
  const lines = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
  const live = () => (existsSync(path.join(deployDir, 'deployed-commit')) ? readFileSync(path.join(deployDir, 'deployed-commit'), 'utf8') : null);
  const history = () => (existsSync(path.join(deployDir, 'history')) ? readFileSync(path.join(deployDir, 'history'), 'utf8').trim().split('\n') : []);
  return { home, repo, env, run, lines, live, history, deployDir, log };
}
const HEAD1 = 'abc1234000000000000000000000000000000000';
const HEAD2 = '1111111111111111111111111111111111111111';
const lastLine = (out) => out.trim().split('\n').at(-1);

test('deploy.sh by hand: records the deployed commit (whole file) and one history line only after /health; the last line is the result', () => {
  const v = vpsHome();
  const r = v.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(v.live(), `${HEAD1}\n`);
  assert.ok(!existsSync(path.join(v.deployDir, 'started-commit')), 'confirmed: started-commit is gone');
  assert.ok(v.lines().indexOf('sudo -n systemctl restart bona-api.service') > 0);
  assert.equal(statSync(v.deployDir).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(v.deployDir).filter((f) => f.includes('.tmp')), [], 'no temp file left');
  assert.equal(v.history().length, 1);
  assert.match(v.history()[0], new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ unknown ${HEAD1} hand ${reEsc(SNAP)}$`));
  assert.equal(lastLine(r.stdout), `deploy-result ok from=unknown to=${HEAD1} snapshot=${SNAP} repo_sync=resumed`);
  assert.match(r.stdout, /ok +deployed abc1234 \(recorded in /);
  // the next deploy: from = what the last one recorded; BONA_DEPLOY_BY=auto says auto, any other value hand
  const r2 = v.run({ SHIM_GIT_HEAD: HEAD2, BONA_DEPLOY_BY: 'auto' });
  assert.equal(r2.status, 0, r2.stdout + r2.stderr);
  assert.match(v.history()[1], new RegExp(` ${HEAD1} ${HEAD2} auto ${reEsc(SNAP)}$`));
  assert.equal(lastLine(r2.stdout), `deploy-result ok from=${HEAD1} to=${HEAD2} snapshot=${SNAP} repo_sync=resumed`);
  v.run({ BONA_DEPLOY_BY: 'robot' });
  assert.match(v.history()[2], / hand /);
});

for (const [step, shim, oldCode] of [
  ['pull', { SHIM_GIT_PULL_FAIL: '1' }, true],
  ['tests', { SHIM_NODE_TEST_FAIL: '1' }, true],
  ['snapshot', { SHIM_NODE_SNAPSHOT_FAIL: '1' }, true],
  ['restart', { SHIM_RESTART_FAIL: '1' }, false],
  ['health', { SHIM_LOCAL_HEALTH_FAIL: '1' }, false],
]) {
  test(`deploy.sh: fails at ${step} — exit ≠ 0, "deploy-result failed step=${step}", nothing recorded, the repo-sync timer back on`, () => {
    const v = vpsHome();
    mkdirSync(v.deployDir, { recursive: true });
    writeFileSync(path.join(v.deployDir, 'deployed-commit'), `${HEAD2}\n`);
    const r = v.run(shim);
    assert.notEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(lastLine(r.stdout), new RegExp(`^deploy-result failed step=${step} from=${HEAD2} to=(${HEAD1}|unknown) snapshot=`));
    assert.equal(v.live(), `${HEAD2}\n`, 'the live commit is not changed');
    assert.deepEqual(v.history(), []);
    const started = path.join(v.deployDir, 'started-commit');
    if (oldCode) assert.ok(!existsSync(started), 'not restarted: no started-commit');
    else assert.equal(readFileSync(started, 'utf8'), `${HEAD1}\n`, 'restarted on the new code, not confirmed: started-commit names it');
    assert.ok(v.lines().some((l) => l === 'sudo -n systemctl start bona-repo-sync.timer'), v.lines().join('\n'));
    assert.equal(v.lines().some((l) => /systemctl restart bona-api/.test(l)), !oldCode, 'restarted only from the restart step on');
    if (oldCode && step !== 'pull') assert.match(r.stderr, /NOT restarted \(still on 1111111\)/, 'it names the commit that still runs');
  });
}

test('deploy.sh: another deploy holds the lock — stops at once with a message; no timer pause, no pull, no restart', () => {
  const v = vpsHome();
  mkdirSync(v.deployDir, { recursive: true });
  const r = spawnSync('flock', [path.join(v.deployDir, 'deploy.lock'), '-c', `bash '${DEPLOY}'`], { encoding: 'utf8', env: v.env });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(stripAnsi(r.stderr), /another deploy is running \(by hand, or bona-auto-deploy: sudo -n systemctl status bona-auto-deploy\)\. Nothing was done\./);
  assert.equal(lastLine(r.stdout), 'deploy-result failed step=lock from=unknown to=unknown snapshot=unknown repo_sync=untouched');
  assert.deepEqual(v.lines(), [], 'not a single systemctl, git, node or curl call');
  assert.equal(v.live(), null);
});

test('deploy.sh: the lock handed down on fd 9 by its parent (auto-deploy.sh) is taken at once; a parent holding it on another open file is refused', () => {
  const v = vpsHome();
  mkdirSync(v.deployDir, { recursive: true });
  const lock = path.join(v.deployDir, 'deploy.lock');
  const inherited = spawnSync('bash', ['-c', `exec 9>>'${lock}'; flock -n 9 || exit 99; exec bash '${DEPLOY}'`], { encoding: 'utf8', env: v.env });
  assert.equal(inherited.status, 0, inherited.stdout + inherited.stderr);
  assert.equal(v.live(), `${HEAD1}\n`);
  const other = spawnSync('bash', ['-c', `exec 8>>'${lock}'; flock -n 8 || exit 99; bash '${DEPLOY}'`], { encoding: 'utf8', env: v.env });
  assert.notEqual(other.status, 0);
  assert.notEqual(other.status, 99);
  assert.match(stripAnsi(other.stderr), /another deploy is running/);
});

test('deploy.sh and auto-deploy.sh: git, the tests, the snapshot and the sender run without the lock\'s fd (nothing they leave behind can keep it)', () => {
  const src = readFileSync(DEPLOY, 'utf8');
  assert.match(src, /pull --ff-only --quiet 9>&-/);
  assert.match(src, /api\/test\/\*\.test\.mjs \) 9>&- \|\|/);
  assert.match(src, /--max-age-days 30 9>&-\)/);
  const auto = readFileSync(AUTO, 'utf8');
  assert.match(auto, /fetch --quiet origin main 9>&-;/);
  assert.match(auto, /"\$SEND" < "\$f" > \/dev\/null 9>&-/);
  const install = readFileSync(path.join(VPS, 'install-vps.sh'), 'utf8');
  const gits = install.split('\n').filter((l) => /^\s*git (clone|-C)/.test(l));
  assert.equal(gits.length, 6, gits.join('\n'));
  for (const l of gits) assert.match(l, / 9>&-$/, `install-vps.sh, under the deploy lock: ${l}`);
});

// ---------------------------------------------------------------- RESTART_PATHS = what bona-api loads at start
const restartPaths = () => {
  const r = spawnSync('bash', ['-c', `. '${path.join(VPS, 'lib.sh')}'; printf '%s\\n' "\${RESTART_PATHS[@]}"`], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: tmpdir() } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim().split('\n');
};
// covered(rel) → git's reading of the list: under an included path and under no excluded one
function covered(rel, paths = restartPaths()) {
  const under = (p) => rel === p || rel.startsWith(`${p}/`);
  return paths.some((p) => !p.startsWith(':') && under(p)) && !paths.some((p) => p.startsWith(':(exclude)') && under(p.slice(':(exclude)'.length)));
}
// imports(file) → the specifiers of every import / export … from / import('…') in a module (comments stripped first)
function imports(file) {
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const found = [];
  for (const re of [/^\s*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/gm, /^\s*import\s*['"]([^'"]+)['"]/gm, /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g]) {
    for (const m of text.matchAll(re)) found.push(m[1]);
  }
  const dynamic = [...text.matchAll(/\bimport\s*\(\s*([^'"\s)][^)]*)\)/g)].map((m) => m[1]);
  return { found, dynamic };
}

test('lib.sh RESTART_PATHS: plain paths or :(exclude) paths only, as one list; auto-deploy.sh compares with exactly that list', () => {
  const paths = restartPaths();
  for (const p of paths) assert.match(p, /^(:\(exclude\))?[A-Za-z0-9._/-]+$/, `${p}: only a path or :(exclude)path, no glob character`);
  assert.deepEqual(paths, ['services/api', ':(exclude)services/api/test', ':(exclude)services/api/eval', ':(exclude)services/api/bin', ':(exclude)services/api/retell/provision.mjs', ':(exclude)services/api/retell/prompt.md', ':(exclude)services/api/retell/prompt-whatsapp.md', 'services/package.json', 'src/data/site.json']);
  const auto = readFileSync(AUTO, 'utf8');
  assert.equal((auto.match(/"\$\{RESTART_PATHS\[@\]\}"/g) || []).length, 1, 'one place uses it: changed()');
  assert.match(auto, /diff-tree --quiet -r "\$1" "\$2" -- "\$\{RESTART_PATHS\[@\]\}"/);
});

test('lib.sh RESTART_PATHS covers every module bona-api imports from index.mjs and every file it reads at start; not the tests or the data it re-reads', () => {
  const paths = restartPaths();
  const start = path.join(REPO_ROOT, 'services/api/index.mjs');
  const seen = new Set();
  const bare = new Set();
  const todo = [start];
  while (todo.length) {
    const file = todo.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const { found, dynamic } = imports(file);
    assert.deepEqual(dynamic, [], `${path.relative(REPO_ROOT, file)}: an import() of a computed name cannot be followed; RESTART_PATHS needs a look`);
    for (const s of found) {
      if (s.startsWith('.')) {
        const next = path.resolve(path.dirname(file), s);
        assert.ok(existsSync(next), `${path.relative(REPO_ROOT, file)} imports ${s}, which does not exist`);
        todo.push(next);
      } else bare.add(s);
    }
  }
  assert.ok(seen.size > 50, `the walk found the API's modules (${seen.size})`);
  for (const s of bare) assert.match(s, /^node:/, `${s}: an npm package; RESTART_PATHS would need its lock file`);
  for (const f of seen) assert.ok(covered(path.relative(REPO_ROOT, f), paths), `bona-api loads ${path.relative(REPO_ROOT, f)}, which is not in RESTART_PATHS (lib.sh)`);
  // the files it reads at start (lib/config.mjs, lib/brain/prompt.mjs, lib/dashboard/assets.mjs)
  const reads = [IDS_FILE, SITE_FILE, PKG_FILE, ...readdirSync(PROMPT_DIR).map((f) => path.join(PROMPT_DIR, f)), path.join(REPO_ROOT, 'services/api/lib/dashboard/assets/app.js')];
  for (const f of reads) assert.ok(covered(path.relative(REPO_ROOT, f), paths), `bona-api reads ${path.relative(REPO_ROOT, f)} at start, which is not in RESTART_PATHS`);
  for (const f of ['src/data/listings.json', 'src/data/units.json', 'src/data/about.json', 'src/data/faq.json', 'src/data/privacy.json', 'services/api/test/http.test.mjs', 'services/api/eval/run.mjs', 'services/README.md', 'services/deploy/vps/deploy.sh', 'docs/x.md', 'services/api/retell/provision.mjs', 'services/api/retell/prompt.md', 'services/api/retell/prompt-whatsapp.md']) {
    if (f.startsWith('services/api/retell/')) assert.ok(existsSync(path.join(REPO_ROOT, f)), `${f} is still there (else drop it from RESTART_PATHS)`);
    assert.ok(!covered(f, paths), `${f} is not something bona-api loads at start`);
  }
});

// ---------------------------------------------------------------- telegram-send.sh
function sendRun(text, extra = {}) {
  const home = tempDir('bona-tg-');
  const log = path.join(home, 'shim.log');
  writeFileSync(log, '');
  const r = spawnSync('bash', [path.join(VPS, 'telegram-send.sh')], { input: text, encoding: 'utf8', env: { PATH: `${SHIMS}:${process.env.PATH}`, HOME: home, SHIM_LOG: log, BONA_TELEGRAM_API: 'https://telegram.invalid', ...extra } });
  return { status: r.status, out: r.stdout + r.stderr, lines: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}

test('auto-deploy.sh runs telegram-send.sh directly: both are executable in the repo (as the other deploy scripts)', () => {
  for (const f of [AUTO, path.join(VPS, 'telegram-send.sh'), DEPLOY]) assert.ok(statSync(f).mode & 0o100, `${path.basename(f)} is not executable`);
  assert.match(readFileSync(AUTO, 'utf8'), /^SEND=\$\{BONA_TELEGRAM_SEND:-\$HERE\/telegram-send\.sh\}$/m);
});

test('telegram-send.sh: the text on stdin to the chat of Kuma\'s Telegram notification; the bot token and the chat id only in curl\'s config on stdin, never on a command line or in the output', () => {
  const r = sendRun('Bona API live: abc1234 "Fix" (was 1234567). Way back: revert on main. Snapshot: x.db.\n');
  assert.equal(r.status, 0, r.out);
  assert.equal(r.out, '');
  const docker = r.lines.filter((l) => l.startsWith('docker '));
  assert.equal(docker.length, 1);
  assert.match(docker[0], /^docker exec uptime-kuma sqlite3 -readonly \/app\/data\/kuma\.db select json_extract\(config,'\$\.telegramBotToken'\)\|\|char\(10\)\|\|json_extract\(config,'\$\.telegramChatID'\) from notification where json_extract\(config,'\$\.type'\)='telegram' and active=1 and name like 'Telegram%Hermes bot%owner%' order by is_default desc, id limit 1$/);
  assert.ok(r.lines.includes('curl-config url = "https://telegram.invalid/botshim-bot-123/sendMessage"'), r.lines.join('\n'));
  assert.ok(r.lines.includes('curl-config data-urlencode = "chat_id=shim-chat-456"'), r.lines.join('\n'));
  const curl = r.lines.filter((l) => l.startsWith('curl '));
  assert.equal(curl.length, 1);
  assert.ok(!curl[0].includes('shim-bot-123'), 'the token is not on curl\'s command line');
  assert.ok(!curl[0].includes('shim-chat-456') && !curl[0].includes('chat_id'), 'nor the chat id');
  assert.ok(curl[0].includes('text=Bona API live: abc1234'), curl[0]);
  assert.match(curl[0], / -K - /);
});

test('telegram-send.sh: not sent = exit ≠ 0 with a reason and no token: Telegram down or refusing, Kuma down, no notification, no text', () => {
  for (const [extra, why] of [[{ SHIM_TELEGRAM: 'down' }, /Telegram did not answer/], [{ SHIM_TELEGRAM: 'refuse' }, /Telegram did not take the message/], [{ SHIM_DOCKER_FAIL: '1' }, /could not read the Telegram notification/], [{ SHIM_KUMA_EMPTY: '1' }, /no active Telegram notification/]]) {
    const r = sendRun('hello\n', extra);
    assert.equal(r.status, 1, `${JSON.stringify(extra)}: ${r.out}`);
    assert.match(r.out, why);
    assert.ok(!r.out.includes('shim-bot-123'), 'no token in the output');
  }
  const empty = sendRun('');
  assert.equal(empty.status, 2);
  assert.match(empty.out, /no text on stdin/);
  assert.ok(!empty.lines.some((l) => /^(docker|curl) /.test(l)), 'nothing asked, nothing sent');
});

// ---------------------------------------------------------------- the units, install-vps.sh, rollback.sh
test('install-vps.sh --render-only: bona-auto-deploy.service (oneshot, the service user, no sandbox that would stop sudo, 30 min) and its timer (*:2/5)', () => {
  const home = tempDir('bona-home-');
  const out = tempDir('bona-render-');
  const r = spawnSync('bash', [path.join(VPS, 'install-vps.sh'), '--render-only', out], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, VPS_USER: 'svc' } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const svc = readFileSync(path.join(out, 'bona-auto-deploy.service'), 'utf8');
  assert.match(svc, /^Type=oneshot$/m);
  assert.match(svc, /^User=svc$/m);
  assert.match(svc, /^Group=svc$/m);
  assert.match(svc, new RegExp(`^Environment=HOME=${reEsc(home)}$`, 'm'));
  assert.match(svc, /^ExecStart=\/bin\/bash \/opt\/bona\/services\/deploy\/vps\/auto-deploy\.sh$/m);
  assert.match(svc, /^TimeoutStartSec=30min$/m);
  assert.doesNotMatch(svc, /@[A-Z_]+@/);
  const keys = svc.split('\n').filter((l) => /^[A-Za-z]+=/.test(l)).map((l) => l.split('=')[0]);
  for (const k of keys) assert.doesNotMatch(k, /^(NoNewPrivileges|SystemCallFilter|SystemCallArchitectures|Protect\w+|Restrict\w+|Private\w+|LockPersonality|MemoryDenyWriteExecute|CapabilityBoundingSet|AmbientCapabilities|DynamicUser)$/, `${k}= would stop sudo -n systemctl in deploy.sh`);
  const timer = readFileSync(path.join(out, 'bona-auto-deploy.timer'), 'utf8');
  assert.match(timer, /^OnCalendar=\*:2\/5$/m);
  assert.match(timer, /^WantedBy=timers\.target$/m);
  assert.match(readFileSync(path.join(out, 'bona-repo-sync.timer'), 'utf8'), /^OnCalendar=\*:0\/5$/m, 'two minutes after the repo-sync timer');
  for (const f of ['bona-auto-deploy.service', 'bona-auto-deploy.timer']) assert.equal(statSync(path.join(out, f)).mode & 0o777, 0o600);
});

test('lib.sh: the two new units are in UNITS (installed and checked), not in VPS_UNITS (rollback.sh stops exactly what it stopped before)', () => {
  const r = spawnSync('bash', ['-c', `. '${path.join(VPS, 'lib.sh')}'; echo "$UNITS"; echo "$VPS_UNITS"`], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: tmpdir() } });
  const [units, vpsUnits] = r.stdout.trim().split('\n');
  assert.deepEqual(units.split(' '), ['bona-api.service', 'cloudflared-bona.service', 'bona-repo-sync.service', 'bona-repo-sync.timer', 'bona-auto-deploy.service', 'bona-auto-deploy.timer']);
  assert.equal(vpsUnits, 'cloudflared-bona bona-api bona-repo-sync.timer');
});

test('install-vps.sh --check names the two new unit files when they are missing', () => {
  const home = tempDir('bona-home-');
  const r = spawnSync('bash', [path.join(VPS, 'install-vps.sh'), '--check'], { encoding: 'utf8', env: { PATH: `${SHIMS}:${process.env.PATH}`, HOME: home, BONA_VPS_REPO: path.join(home, 'repo'), BONA_UNIT_DIR: path.join(home, 'units'), SHIM_SUDO_FAIL: '1' } });
  assert.equal(r.status, 2);
  for (const u of ['bona-auto-deploy.service', 'bona-auto-deploy.timer']) assert.match(stripAnsi(r.stdout), new RegExp(`^MISSING: unit ${reEsc(home)}/units/${reEsc(u)}$`, 'm'), r.stdout);
});

test('install-vps.sh install mode installs the two units and switches nothing on or off: a re-run keeps the owner\'s OFF', () => {
  const home = tempDir('bona-vps-home-');
  const nodeBin = path.join(home, '.local', 'opt', 'node-v24.19.0-linux-x64', 'bin');
  mkdirSync(nodeBin, { recursive: true });
  symlinkSync(path.join(SHIMS, 'node'), path.join(nodeBin, 'node'));
  mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
  symlinkSync(path.join(SHIMS, 'cloudflared'), path.join(home, '.local', 'bin', 'cloudflared'));
  const repo = tempDir('bona-repo-');
  mkdirSync(path.join(repo, '.git'));
  for (const f of ['services/api/index.mjs', 'src/data/listings.json', 'src/data/site.json', 'services/api/retell/ids.json']) {
    mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    writeFileSync(path.join(repo, f), '{}');
  }
  const units = path.join(home, 'units');
  mkdirSync(units);
  const log = path.join(home, 'shim.log');
  writeFileSync(log, '');
  const env = { PATH: `${SHIMS}:${process.env.PATH}`, HOME: home, SHIM_LOG: log, BONA_VPS_REPO: repo, BONA_WAIT_SCALE: '0', GIT_BIN: path.join(SHIMS, 'git'), BONA_UNIT_DIR: units };
  for (let i = 0; i < 2; i += 1) {
    const r = spawnSync('bash', [path.join(VPS, 'install-vps.sh')], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  }
  for (const u of ['bona-auto-deploy.service', 'bona-auto-deploy.timer']) assert.ok(existsSync(path.join(units, u)), u);
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
  assert.ok(!calls.some((l) => /systemctl .*\b(enable|disable|start|stop|restart|mask)\b/.test(l) && !/--user disable --now/.test(l)), calls.join('\n'));
  assert.ok(calls.includes('systemctl daemon-reload'), calls.join('\n'));
});

// ---------------------------------------------------------------- fix round 1 (review of e5a64d7b)
// C1: a person stops or disables bona-api while an automatic deploy runs (a snapshot restore, a move back to the PC)
for (const [label, extra, snapshotTaken] of [
  ['disabled (a move back to the PC)', { SHIM_LOCAL_DISABLED: 'bona-api.service' }, false],
  ['stopped (a snapshot restore)', { SHIM_LOCAL_INACTIVE: 'bona-api.service' }, false],
  ['stopped while the snapshot ran', { SHIM_SNAPSHOT_HOOK: 'systemctl stop bona-api.service' }, true],
]) {
  test(`deploy.sh, automatic: bona-api ${label} — step check, NOT restarted, nothing recorded; a hand deploy restarts it as before`, () => {
    const v = vpsHome();
    mkdirSync(v.deployDir, { recursive: true });
    writeFileSync(path.join(v.deployDir, 'deployed-commit'), `${HEAD2}\n`);
    const r = v.run({ ...extra, BONA_DEPLOY_BY: 'auto' });
    assert.notEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(lastLine(r.stdout), new RegExp(`^deploy-result failed step=check from=${HEAD2} to=${HEAD1} snapshot=`));
    assert.match(r.stderr, /bona-api was stopped or disabled while this deploy ran \(a snapshot restore, or a move back to the PC\): this deploy stops here and does NOT start it/);
    const calls = v.lines();
    assert.ok(!calls.some((l) => /systemctl (re)?start bona-api/.test(l)), calls.join('\n'));
    assert.equal(calls.some((l) => /db-snapshot\.mjs/.test(l)), snapshotTaken, 'the first look is before the snapshot');
    assert.ok(!existsSync(path.join(v.deployDir, 'started-commit')));
    assert.equal(v.live(), `${HEAD2}\n`);
    assert.ok(calls.includes('sudo -n systemctl start bona-repo-sync.timer'), 'the repo-sync timer is back');
    const hand = vpsHome();
    const h = hand.run(extra);
    assert.equal(h.status, 0, h.stdout + h.stderr);
    assert.ok(hand.lines().includes('sudo -n systemctl restart bona-api.service'), 'a hand deploy restarts');
  });
}

test('auto-deploy.sh + the real deploy.sh: bona-api stopped during the deploy (a restore) — one message: NOT restarted, OLD code; then no deploy while it stays stopped', () => {
  const w = world();
  w.commit({ 'services/api/lib/a.mjs': '// during a restore\n' }, 'Code during a restore');
  const r = w.run({ BONA_DEPLOY_SH: '', SHIM_SNAPSHOT_HOOK: 'systemctl stop bona-api.service' });
  assert.equal(r.status, 1, r.out);
  assert.match(w.messages()[0], new RegExp(`^Bona API deploy of [0-9a-f]{7} "Code during a restore" stopped before the restart: bona-api was stopped or disabled while it ran \\(a snapshot restore, or a move back to the PC\\), so it was NOT restarted and keeps the OLD code \\(${w.first.slice(0, 7)}\\)\\. It deploys when bona-api is enabled and running again\\. Log: /`));
  assert.ok(!w.lines().some((l) => /restart bona-api/.test(l)), w.lines().join('\n'));
  assert.equal(readFileSync(w.live, 'utf8').trim(), w.first);
  const next = w.run();
  assert.equal(next.status, 0, next.out);
  assert.match(next.out, /bona-api is enabled and inactive here: no automatic deploy/);
  assert.equal(w.messages().length, 1);
});

// C2: install-vps.sh must not move the checkout while a deploy runs
function installHome() {
  const home = tempDir('bona-vps-home-');
  const nodeBin = path.join(home, '.local', 'opt', 'node-v24.19.0-linux-x64', 'bin');
  mkdirSync(nodeBin, { recursive: true });
  symlinkSync(path.join(SHIMS, 'node'), path.join(nodeBin, 'node'));
  mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
  symlinkSync(path.join(SHIMS, 'cloudflared'), path.join(home, '.local', 'bin', 'cloudflared'));
  const repo = tempDir('bona-repo-');
  mkdirSync(path.join(repo, '.git'));
  for (const f of ['services/api/index.mjs', 'src/data/listings.json', 'src/data/site.json', 'services/api/retell/ids.json']) {
    mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    writeFileSync(path.join(repo, f), '{}');
  }
  const units = path.join(home, 'units');
  mkdirSync(units);
  const log = path.join(home, 'shim.log');
  writeFileSync(log, '');
  const env = { PATH: `${SHIMS}:${process.env.PATH}`, HOME: home, SHIM_LOG: log, BONA_VPS_REPO: repo, BONA_WAIT_SCALE: '0', GIT_BIN: path.join(SHIMS, 'git'), BONA_UNIT_DIR: units };
  const lines = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
  return { home, repo, units, env, lines, deployDir: path.join(home, 'bona-data', 'deploy') };
}

test('install-vps.sh install mode: a deploy holds the lock — stops before it changes anything (no git, no unit) and says why; free, it runs', () => {
  const t = installHome();
  mkdirSync(t.deployDir, { recursive: true });
  const r = spawnSync('flock', [path.join(t.deployDir, 'deploy.lock'), '-c', `bash '${path.join(VPS, 'install-vps.sh')}'`], { encoding: 'utf8', env: t.env });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(stripAnsi(r.stderr), /a deploy is running \(by hand, or bona-auto-deploy\): nothing was changed; re-run install-vps\.sh when it has finished/);
  assert.ok(!t.lines().some((l) => /^(git|sudo|systemctl) /.test(l)), t.lines().join('\n'));
  assert.deepEqual(readdirSync(t.units), []);
  const free = spawnSync('bash', [path.join(VPS, 'install-vps.sh')], { encoding: 'utf8', env: t.env });
  assert.equal(free.status, 0, free.stdout + free.stderr);
  assert.ok(t.lines().some((l) => /^git -C .* pull --ff-only --quiet$/.test(l)), t.lines().join('\n'));
});

// C8: the Retell provisioning files are not loaded by bona-api
test('auto-deploy.sh: a change to the Retell provisioning files only (provision.mjs, prompt.md, prompt-whatsapp.md) — no deploy, and a held code stays held', () => {
  const w = world();
  w.commit({ 'services/api/retell/prompt.md': 'Dana, new words\n', 'services/api/retell/prompt-whatsapp.md': 'new words\n', 'services/api/retell/provision.mjs': '// new tools\n' }, 'Retell prompts');
  const r = w.run();
  assert.equal(r.status, 0, r.out);
  assert.equal(r.out, '');
  assert.deepEqual(w.deploys(), []);
  const bad = w.commit({ 'services/api/lib/a.mjs': '// breaks\n' }, 'Breaks');
  assert.equal(w.run({ FAKE_DEPLOY: 'health' }).status, 1);
  w.commit({ 'services/api/retell/prompt.md': 'Dana, newer words\n' }, 'Retell prompt again');
  const held = w.run();
  assert.equal(held.status, 1, held.out);
  assert.match(held.out, new RegExp(`bona-api was restarted on its code \\(${bad.slice(0, 7)}\\) and /health did not confirm it`));
  assert.equal(w.deploys().length, 1, 'no new try of the held code, so no new snapshot');
});

// C9: the cap of tries counts what the deploy runs before the restart too
test('auto-deploy.sh: after 3 failed tries, a fix to the tests or to the deploy scripts alone is tried at once; a listings commit is not', () => {
  for (const [file, text] of [['services/api/test/a.test.mjs', '// fixed for the VPS\n'], ['services/deploy/vps/notes.txt', 'the snapshot, fixed\n']]) {
    const w = world();
    w.commit({ 'services/api/lib/a.mjs': '// red on the VPS\n' }, 'Red on the VPS');
    for (let i = 1; i <= 3; i += 1) assert.equal(w.run({ FAKE_DEPLOY: 'tests' }).status, 1);
    w.commit({ 'src/data/listings.json': '["z"]\n' }, 'Listing');
    assert.equal(w.run({ FAKE_DEPLOY: 'tests' }).status, 1);
    assert.equal(w.deploys().length, 3, 'a listings commit: the same code, still waiting for the hour');
    w.commit({ [file]: text }, `Fix ${file}`);
    const r = w.run();
    assert.equal(r.status, 0, r.out);
    assert.equal(w.deploys().length, 4, `${file}: tried at once`);
  }
});

// K5: a fetch that keeps failing
test('auto-deploy.sh: main cannot be fetched for more than an hour — told once (not on every run, not when it works again)', () => {
  const w = world();
  git(w.repo, 'remote', 'set-url', 'origin', path.join(w.root, 'gone.git'));
  assert.equal(w.run().status, 1);
  assert.deepEqual(w.messages(), [], 'a short failure is not told');
  const stamp = path.join(w.deployDir, 'fetch-failing-since');
  assert.ok(existsSync(stamp));
  writeFileSync(stamp, `${Math.floor(Date.now() / 1000) - 3601}\n`);
  assert.equal(w.run().status, 1);
  assert.equal(w.run().status, 1);
  const m = w.messages();
  assert.equal(m.length, 1, m.join('\n'));
  assert.match(m[0], /^Bona API automatic deploy: main could not be fetched from GitHub since \d{4}-\d\d-\d\dT\d\d:\d\dZ, more than an hour \(an expired access key, or GitHub or the network down\)\. Nothing new is deployed until it works\./);
  git(w.repo, 'remote', 'set-url', 'origin', w.origin);
  assert.equal(w.run().status, 0);
  assert.ok(!existsSync(stamp));
  assert.equal(w.messages().length, 1);
});

// K6: a lock held for more than an hour; a repo-sync timer that did not start again
test('auto-deploy.sh: the deploy lock held for more than an hour (a hand deploy that hangs) — told once; a free lock clears it', () => {
  const w = world();
  const held = () => spawnSync('flock', [path.join(w.deployDir, 'deploy.lock'), '-c', `bash '${AUTO}'`], { encoding: 'utf8', env: w.env });
  assert.equal(held().status, 0);
  assert.deepEqual(w.messages(), []);
  const stamp = path.join(w.deployDir, 'lock-busy-since');
  assert.ok(existsSync(stamp));
  writeFileSync(stamp, `${Math.floor(Date.now() / 1000) - 3601}\n`);
  assert.equal(held().status, 0);
  assert.equal(held().status, 0);
  const m = w.messages();
  assert.equal(m.length, 1, m.join('\n'));
  assert.match(m[0], /^Bona API automatic deploy: the deploy lock \(.*\/deploy\.lock\) has been held since \d{4}-\d\d-\d\dT\d\d:\d\dZ, more than an hour: a deploy by hand or install-vps\.sh still runs, or hangs\./);
  assert.equal(w.run().status, 0);
  assert.ok(!existsSync(stamp));
});

const SYNC_NOTE = 'Bona API: bona-repo-sync.timer did NOT start again after a deploy, so new listings do not reach the API until it runs: sudo -n systemctl start bona-repo-sync.timer';
test('auto-deploy.sh + the real deploy.sh: bona-repo-sync.timer does not start again after the deploy — its own message in plain words; the next run starts it', () => {
  const w = world();
  const to = w.commit({ 'services/api/lib/a.mjs': '// timer trouble\n' }, 'Timer trouble');
  const r = w.run({ BONA_DEPLOY_SH: '', SHIM_START_FAIL: 'bona-repo-sync.timer' });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(w.messages(), [liveMessage(w, to, w.first), SYNC_NOTE]);
  const marker = path.join(w.deployDir, 'repo-sync-paused');
  assert.ok(existsSync(marker), 'the marker stays');
  const next = w.run();
  assert.equal(next.status, 0, next.out);
  assert.match(next.out, /started bona-repo-sync\.timer again: a deploy that was killed had left it stopped/);
  assert.ok(!existsSync(marker));
});

test('deploy.sh: result line says repo_sync=NOT-resumed when the timer does not start again; untouched when the owner had stopped it (no marker, not started)', () => {
  const v = vpsHome();
  const r = v.run({ SHIM_START_FAIL: 'bona-repo-sync.timer' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(lastLine(r.stdout), / repo_sync=NOT-resumed$/);
  assert.ok(existsSync(path.join(v.deployDir, 'repo-sync-paused')));
  const p = vpsHome();
  const r2 = p.run({ SHIM_LOCAL_INACTIVE: 'bona-repo-sync.timer' });
  assert.equal(r2.status, 0, r2.stdout + r2.stderr);
  assert.match(lastLine(r2.stdout), / repo_sync=untouched$/);
  assert.ok(!existsSync(path.join(p.deployDir, 'repo-sync-paused')));
  assert.ok(!p.lines().some((l) => /start bona-repo-sync/.test(l)), 'a timer the owner stopped stays stopped');
});

// C4: a deploy killed (SIGKILL) after it paused the repo-sync timer
test('deploy.sh: the repo-sync-paused marker is there from the pause until the timer runs again; a deploy killed meanwhile leaves it, and the next deploy starts the timer again', () => {
  const v = vpsHome();
  const marker = path.join(v.deployDir, 'repo-sync-paused');
  const seen = path.join(v.home, 'seen');
  const ok1 = v.run({ SHIM_TEST_HOOK: `cp "$HOME/bona-data/deploy/repo-sync-paused" '${seen}'` });
  assert.equal(ok1.status, 0, ok1.stdout + ok1.stderr);
  assert.ok(existsSync(seen), 'there while the timer is paused');
  assert.ok(!existsSync(marker), 'gone once it runs again');
  const k = vpsHome();
  const pid = path.join(k.home, 'deploy.pid');
  const killed = spawnSync('bash', ['-c', `echo $$ > '${pid}'; exec bash '${DEPLOY}'`], { encoding: 'utf8', env: { ...k.env, SHIM_TEST_HOOK: `kill -KILL "$(cat '${pid}')"` } });
  assert.equal(killed.signal, 'SIGKILL', killed.stdout + killed.stderr);
  assert.ok(!killed.stdout.includes('deploy-result'), 'no EXIT trap after a SIGKILL');
  const kMarker = path.join(k.deployDir, 'repo-sync-paused');
  assert.ok(existsSync(kMarker));
  assert.ok(!k.lines().includes('sudo -n systemctl start bona-repo-sync.timer'), 'left stopped');
  const lock = path.join(k.deployDir, 'deploy.lock');
  const busy = spawnSync('flock', [lock, '-c', `bash '${DEPLOY}'`], { encoding: 'utf8', env: k.env });
  assert.notEqual(busy.status, 0);
  assert.ok(existsSync(kMarker), 'not while another deploy holds the lock');
  const before = k.lines().length;
  const next = k.run();
  assert.equal(next.status, 0, next.stdout + next.stderr);
  assert.match(next.stdout, /bona-repo-sync\.timer was left stopped by a deploy that was killed: it starts again when this deploy ends/);
  assert.ok(!existsSync(kMarker));
  assert.match(lastLine(next.stdout), / repo_sync=resumed$/);
  // R2K1: started at the end, after the restart; never before its own pause (a pull it starts could be cut by the stop)
  const calls = k.lines().slice(before);
  const startAt = calls.indexOf('sudo -n systemctl start bona-repo-sync.timer');
  assert.equal(calls.filter((l) => l === 'sudo -n systemctl start bona-repo-sync.timer').length, 1, calls.join('\n'));
  assert.ok(startAt > calls.indexOf('sudo -n systemctl restart bona-api.service'), calls.join('\n'));
  assert.ok(startAt > calls.indexOf('sudo -n systemctl stop bona-repo-sync.timer bona-repo-sync.service'), calls.join('\n'));
});

test('auto-deploy.sh: a repo-sync-paused marker left by a killed deploy — the next run starts the timer again, also with nothing to deploy; not while a deploy holds the lock, not after a move back to the PC', () => {
  const w = world();
  const marker = path.join(w.deployDir, 'repo-sync-paused');
  writeFileSync(marker, '');
  const starts = () => w.lines().filter((l) => l === 'sudo -n systemctl start bona-repo-sync.timer').length;
  spawnSync('flock', [path.join(w.deployDir, 'deploy.lock'), '-c', `bash '${AUTO}'`], { encoding: 'utf8', env: w.env });
  assert.equal(starts(), 0, 'a deploy holds the lock');
  const off = w.run({ SHIM_LOCAL_DISABLED: 'bona-api.service' });
  assert.equal(off.status, 0, off.out);
  assert.equal(starts(), 0, 'bona-api disabled here: the timer stays as rollback.sh left it');
  assert.ok(existsSync(marker));
  const r = w.run();
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /started bona-repo-sync\.timer again: a deploy that was killed had left it stopped/);
  assert.equal(starts(), 1);
  assert.ok(!existsSync(marker));
  assert.deepEqual(w.deploys(), []);
  assert.equal(w.run().out, '', 'once');
});

// C10 / K4: the step names around the restart and the record
test('deploy.sh: started-commit cannot be written — step prepare, NOT restarted; the history line cannot be added — step history, after deployed-commit and /health', () => {
  const v = vpsHome();
  mkdirSync(v.deployDir, { recursive: true });
  writeFileSync(path.join(v.deployDir, 'deployed-commit'), `${HEAD2}\n`);
  const pid = path.join(v.home, 'deploy.pid');
  // the temp file write_commit writes is started-commit.<pid of deploy.sh>.tmp: a directory there makes it fail
  const r = spawnSync('bash', ['-c', `echo $$ > '${pid}'; exec bash '${DEPLOY}'`], { encoding: 'utf8', env: { ...v.env, SHIM_SNAPSHOT_HOOK: `mkdir "$HOME/bona-data/deploy/started-commit.$(cat '${pid}').tmp"` } });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(lastLine(stripAnsi(r.stdout)), new RegExp(`^deploy-result failed step=prepare from=${HEAD2} to=${HEAD1} snapshot=${reEsc(SNAP)}`));
  assert.ok(!v.lines().some((l) => /restart bona-api/.test(l)), 'not restarted');
  assert.ok(!existsSync(path.join(v.deployDir, 'started-commit')));
  const h = vpsHome();
  mkdirSync(path.join(h.deployDir, 'history'), { recursive: true });
  const r2 = h.run();
  assert.notEqual(r2.status, 0, r2.stdout + r2.stderr);
  assert.equal(lastLine(r2.stdout), `deploy-result failed step=history from=unknown to=${HEAD1} snapshot=${SNAP} repo_sync=resumed`);
  assert.equal(h.live(), `${HEAD1}\n`, 'live and recorded');
  assert.ok(!existsSync(path.join(h.deployDir, 'started-commit')));
});

test('auto-deploy.sh: failed at prepare — the OLD code still runs, tried again; + the real deploy.sh, the history line failed — "live", healthy and recorded, no NEW-code text, and the next run has nothing to do', () => {
  const w = world();
  w.commit({ 'services/api/lib/a.mjs': '// x\n' }, 'Cannot write started');
  assert.equal(w.run({ FAKE_DEPLOY: 'prepare' }).status, 1);
  assert.match(w.messages()[0], OLD('prepare'));
  assert.equal(w.run({ FAKE_DEPLOY: 'prepare' }).status, 1);
  assert.equal(w.deploys().length, 2, 'not restarted, so tried again');
  const w2 = world();
  const to = w2.commit({ 'services/api/lib/a.mjs': '// y\n' }, 'No history');
  mkdirSync(path.join(w2.deployDir, 'history'));
  const r = w2.run({ BONA_DEPLOY_SH: '' });
  assert.equal(r.status, 1, r.out);
  const [m] = w2.messages();
  assert.ok(m.startsWith(`Bona API live: ${to.slice(0, 7)} "No history" (was ${w2.first.slice(0, 7)}), healthy and recorded in `), m);
  assert.match(m, new RegExp(`, but its line could not be added to .*/history \\(the disk is full\\?\\)\\. Way back: revert on main\\. Snapshot: ${reEsc(SNAP)}\\. Log: /`));
  assert.doesNotMatch(m, /NEW code|NOT healthy/);
  const next = w2.run();
  assert.equal(next.status, 0, next.out);
  assert.equal(next.out, '');
});

// ---------------------------------------------------------------- follow-ups (review round 2 of bfcf9014)
// 1. C13: a fetch that stalls
test('auto-deploy.sh: a fetch that stalls is stopped at the limit (120 s; here 1 s) and is a failed fetch: exit 1, the stamp, past an hour told', () => {
  const w = world();
  const realGit = spawnSync('bash', ['-c', 'command -v git'], { encoding: 'utf8', env: { PATH: process.env.PATH } }).stdout.trim();
  const slow = path.join(w.root, 'slowbin');
  mkdirSync(slow);
  // A stalled fetch that is not stopped ends by itself after 60 s and leaves a file: the test reads no clock.
  const ended = path.join(w.root, 'fetch-ended');
  exe(path.join(slow, 'git'), `#!/usr/bin/env bash\ncase " $* " in *" fetch "*) sleep 60; : > '${ended}'; exit 0 ;; esac\nexec '${realGit}' "$@"\n`);
  const extra = { PATH: `${slow}:${w.env.PATH}`, BONA_FETCH_TIMEOUT: '1' };
  const r = w.run(extra);
  assert.ok(!existsSync(ended), 'stopped at the limit');
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /could not fetch main/);
  const stamp = path.join(w.deployDir, 'fetch-failing-since');
  assert.ok(existsSync(stamp), 'counted as a failed fetch');
  writeFileSync(stamp, `${Math.floor(Date.now() / 1000) - 3601}\n`);
  assert.equal(w.run(extra).status, 1);
  assert.equal(w.messages().length, 1);
  assert.match(w.messages()[0], /^Bona API automatic deploy: main could not be fetched from GitHub since /);
  assert.match(readFileSync(AUTO, 'utf8'), /^FETCH_TIMEOUT=\$\{BONA_FETCH_TIMEOUT:-120\}$/m);
  assert.match(readFileSync(AUTO, 'utf8'), /^if ! timeout "\$FETCH_TIMEOUT" git .* fetch /m, 'that limit, not another one under 60 s');
});

// 2. C1: the states an automatic deploy may restart
for (const [word, wanted] of [['active', true], ['activating', true], ['reloading', true], ['failed', true], ['deactivating', false], ['inactive', false], ['', false]]) {
  test(`deploy.sh, automatic: bona-api ${word || '(no answer)'} at the check — ${wanted ? 'deployed' : 'step check, NOT restarted'}`, () => {
    const v = vpsHome();
    const r = v.run({ BONA_DEPLOY_BY: 'auto', SHIM_STATE: `bona-api.service=${word}` });
    const restarted = v.lines().includes('sudo -n systemctl restart bona-api.service');
    if (wanted) {
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.ok(restarted);
    } else {
      assert.notEqual(r.status, 0, r.stdout + r.stderr);
      assert.match(lastLine(r.stdout), /^deploy-result failed step=check /);
      assert.ok(!restarted, v.lines().join('\n'));
    }
  });
}

// 3. C12: the spool goes while the lock stays busy
test('auto-deploy.sh: the lock stays busy — a message Telegram did not take goes on a later busy run', () => {
  const w = world();
  const held = () => spawnSync('flock', [path.join(w.deployDir, 'deploy.lock'), '-c', `bash '${AUTO}'`], { encoding: 'utf8', env: w.env });
  held();
  const stamp = path.join(w.deployDir, 'lock-busy-since');
  writeFileSync(stamp, `${Math.floor(Date.now() / 1000) - 3601}\n`);
  writeFileSync(w.sendFails, '');
  assert.equal(held().status, 0);
  assert.deepEqual(w.messages(), []);
  assert.equal(readdirSync(path.join(w.deployDir, 'spool')).length, 1);
  rmSync(w.sendFails);
  assert.equal(held().status, 0);
  assert.equal(w.messages().length, 1);
  assert.match(w.messages()[0], /the deploy lock .* has been held since /);
  assert.deepEqual(readdirSync(path.join(w.deployDir, 'spool')), []);
});

// 4. R2K1 + 5. C4/R2K2: who starts a repo-sync timer a killed deploy left stopped, and when
test('auto-deploy.sh: with a leftover repo-sync-paused marker, a run that starts deploy.sh leaves the timer to deploy.sh; a run that deploys nothing starts it', () => {
  const w = world();
  const marker = path.join(w.deployDir, 'repo-sync-paused');
  writeFileSync(marker, '');
  const starts = () => w.lines().filter((l) => l === 'sudo -n systemctl start bona-repo-sync.timer').length;
  w.commit({ 'services/api/lib/a.mjs': '// x\n' }, 'Code');
  const r = w.run();
  assert.equal(r.status, 0, r.out);
  assert.equal(w.deploys().length, 1);
  assert.equal(starts(), 0, 'not started by auto-deploy.sh around a deploy');
  assert.ok(existsSync(marker), 'the stand-in deploy.sh does not touch it');
  const idle = w.run();
  assert.equal(idle.status, 0, idle.out);
  assert.equal(starts(), 1);
  assert.ok(!existsSync(marker));
});

test('a leftover repo-sync-paused marker and a bona-repo-sync.timer that a person disabled: neither auto-deploy.sh nor deploy.sh starts it', () => {
  const w = world();
  const marker = path.join(w.deployDir, 'repo-sync-paused');
  writeFileSync(marker, '');
  assert.equal(w.run({ SHIM_LOCAL_DISABLED: 'bona-repo-sync.timer' }).status, 0);
  assert.ok(!w.lines().some((l) => /start bona-repo-sync/.test(l)), w.lines().join('\n'));
  assert.ok(existsSync(marker));
  const v = vpsHome();
  mkdirSync(v.deployDir, { recursive: true });
  writeFileSync(path.join(v.deployDir, 'repo-sync-paused'), '');
  const r = v.run({ SHIM_LOCAL_DISABLED: 'bona-repo-sync.timer', SHIM_LOCAL_INACTIVE: 'bona-repo-sync.timer' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!v.lines().some((l) => /start bona-repo-sync/.test(l)), v.lines().join('\n'));
  assert.match(lastLine(r.stdout), / repo_sync=untouched$/);
});

// 6. C14: "the repo-sync timer did not start again" has its own key, at most once a day
test('auto-deploy.sh: "bona-repo-sync.timer did NOT start again" is its own message, at most once a day: after a failed deploy (also the same failure again), after a repair that failed', () => {
  const w = world();
  w.commit({ 'services/api/lib/a.mjs': '// red\n' }, 'Red');
  assert.equal(w.run({ FAKE_DEPLOY: 'tests', FAKE_REPO_SYNC: 'NOT-resumed' }).status, 1);
  assert.equal(w.messages().length, 2);
  assert.match(w.messages()[0], OLD('tests'));
  assert.equal(w.messages()[1], SYNC_NOTE);
  assert.equal(w.run({ FAKE_DEPLOY: 'tests', FAKE_REPO_SYNC: 'NOT-resumed' }).status, 1);
  assert.equal(w.messages().length, 2, 'the same day: not again');
  // the next day (the key of an earlier day in told): told again, even for the same failure of the same code
  const told = path.join(w.deployDir, 'told');
  writeFileSync(told, readFileSync(told, 'utf8').replace(/^repo-sync-\d{8}$/m, 'repo-sync-20000101'));
  assert.equal(w.run({ FAKE_DEPLOY: 'tests', FAKE_REPO_SYNC: 'NOT-resumed' }).status, 1);
  assert.deepEqual(w.messages().slice(2), [SYNC_NOTE]);
  // a repair that fails: the same daily key
  const h = world();
  writeFileSync(path.join(h.deployDir, 'repo-sync-paused'), '');
  assert.equal(h.run({ SHIM_START_FAIL: 'bona-repo-sync.timer' }).status, 0);
  assert.equal(h.run({ SHIM_START_FAIL: 'bona-repo-sync.timer' }).status, 0);
  assert.deepEqual(h.messages(), [SYNC_NOTE]);
});

// 7. R2K3: the stamps of the busy lock and of the failing fetch
test('auto-deploy.sh: the busy-lock and fetch-failing stamps are touched on each sighting; one not touched for 15 minutes is an earlier episode (no "more than an hour" at once)', () => {
  for (const kind of ['fetch', 'lock']) {
    const w = world();
    let stamp;
    let run;
    if (kind === 'fetch') {
      git(w.repo, 'remote', 'set-url', 'origin', path.join(w.root, 'gone.git'));
      stamp = path.join(w.deployDir, 'fetch-failing-since');
      run = () => w.run();
    } else {
      stamp = path.join(w.deployDir, 'lock-busy-since');
      run = () => spawnSync('flock', [path.join(w.deployDir, 'deploy.lock'), '-c', `bash '${AUTO}'`], { encoding: 'utf8', env: w.env });
    }
    const old = Math.floor(Date.now() / 1000) - 7200;
    const ago = (min) => { const t = new Date(Date.now() - min * 60000); utimesSync(stamp, t, t); };
    // the timer was off for a while: a stamp from 2 hours ago, last touched 20 minutes ago
    writeFileSync(stamp, `${old}\n`);
    ago(20);
    run();
    assert.deepEqual(w.messages(), [], `${kind}: a new episode, not told`);
    assert.ok(Number(readFileSync(stamp, 'utf8').trim()) > old + 3600, `${kind}: it starts now`);
    // a fault that goes on: started 2 hours ago, last seen 10 minutes ago
    writeFileSync(stamp, `${old}\n`);
    ago(10);
    run();
    assert.equal(w.messages().length, 1, `${kind}: told`);
    assert.equal(readFileSync(stamp, 'utf8').trim(), String(old), `${kind}: the start stays`);
    assert.ok(statSync(stamp).mtimeMs > Date.now() - 60000, `${kind}: touched now`);
  }
});

// ---------------------------------------------------------------- the docs
test('services/README.md: the automatic deploy — how, OFF and ON, the files, the way back, the 10-minute rule, the stale record after a restart by hand', () => {
  const readme = readFileSync(path.resolve(VPS, '../../README.md'), 'utf8');
  const at = readme.indexOf('### The automatic deploy');
  assert.ok(at >= 0, 'a section of its own');
  const sec = readme.slice(at, readme.indexOf('\n### ', at + 10));
  for (const s of [
    'sudo -n systemctl disable --now bona-auto-deploy.timer',
    'sudo -n systemctl enable --now bona-auto-deploy.timer',
    '~/bona-data/deploy/deployed-commit', '~/bona-data/deploy/history', '~/bona-data/deploy/logs/',
    'A merge to main is live in about 10 minutes. A PR that needs a hand step on the server before its code starts (a new secret, a unit) gets that step first, or stays on hold with that reason.',
    'Restart=always', 'revert',
  ]) assert.ok(sec.includes(s), `the section says: ${s}`);
  assert.match(sec, /stale/);
  const restore = readme.slice(readme.indexOf('To restore a snapshot'));
  const para = restore.slice(0, restore.indexOf('\n\n'));
  assert.match(para, /bona-auto-deploy\.timer/, 'a restore switches the automatic deploy off first');
  const WAIT = 'while [ "$(sudo -n systemctl is-active bona-auto-deploy.service)" = activating ]; do sleep 5; done';
  const order = (text, parts) => parts.map((x) => text.indexOf(x)).every((at, i, all) => at >= 0 && (i === 0 || at > all[i - 1]));
  assert.ok(order(para.replace(/\n/g, ' '), ['disable --now bona-auto-deploy.timer', WAIT, 'flock ~/bona-data/deploy/deploy.lock true', 'sudo -n systemctl stop bona-api']), para);
  const back = readme.split('\n').find((l) => l.startsWith('| bring it back to the PC |'));
  assert.ok(order(back, ['disable --now bona-auto-deploy.timer', WAIT, 'flock ~/bona-data/deploy/deploy.lock true', 'rollback.sh']), back);
  assert.ok(!/stop bona-auto-deploy\.service|is-active --quiet bona-auto-deploy/.test(readme), 'never stop a run, and no --quiet (a run that goes on is "activating")');
  assert.match(readme, /`rm\s+~\/bona-data\/deploy\/repo-sync-paused`/, 'how to keep the repo-sync timer stopped after a killed deploy');
  assert.match(sec, /takes the deploy lock before it touches the checkout/);
});
