// A run that ends together with the bot. drain() counts a failed try when the run throws; a run that ends the whole
// process (the kernel kills the daemon for memory, or systemd stops the unit because a helper was killed) throws nothing,
// so it was never counted: every start did the same run again, without end, with everything behind it in the queue.
//
// index.mjs's own replayPendingJobs / drain / handlePdf / shutdown run here (test/daemon-harness.mjs), started again and
// again on one state file. "Killed" is a run that never comes back. No process is killed and no memory is used up.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { HELP_TEXT } from '../lib/commands.mjs';
import * as msg from '../lib/messages.mjs';
import * as shutdown from '../lib/shutdown.mjs';
import { createState } from '../lib/state.mjs';
import { loadDaemon } from './daemon-harness.mjs';

const JID = '120363000000000097@g.us';
const forever = () => new Promise(() => {});

/**
 * One brochure, with a `help` behind it, over `n` starts. `run(bot)` is the brochure's run: `bot.stop()` = systemd's
 * SIGTERM, `bot.memoryKill()` = the kernel killed a helper. A start is over when the bot is idle, has exited, or hangs
 * in the run (= it was killed there). `hears(text)` runs while the group is sent a reply.
 */
async function starts(t, n, run, { hears = async () => {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-killed-in-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cfg = {
    repo: path.join(dir, 'repo'), data: dir, site: 'https://bona.invalid', intakeDir: path.join(dir, 'intake'), statePath: path.join(dir, 'state.json'),
    lockPath: path.join(dir, 'intake.lock'), lockWaitMs: 5000, ownerJid: '966500000000@s.whatsapp.net', sendReplies: true, pollMs: 20000, maxPdfMb: 50, gitRemote: 'origin', gitBranch: 'main',
  };
  const pdfPath = path.join(dir, 'brochure.pdf');
  fs.writeFileSync(pdfPath, '%PDF-1.4 a made-up brochure');
  const first = createState(cfg.statePath);
  first.addJob({ id: 'PDF1', jid: JID, caption: '', fileName: 'brochure.pdf', pdfPath });
  first.addJob({ id: 'CMD1', jid: JID, kind: 'command', text: 'help' });

  const seen = { jobs: [], runs: 0, sent: [] };
  for (let i = 0; i < n; i += 1) {
    let kills = 1; // a helper of an earlier run: the bot lived on, and that kill says nothing about this one
    let over = false;
    const exit = t.mock.method(process, 'exit', () => { over = true; });
    const bot = { memoryKill: () => { kills += 1; } };
    const daemon = await loadDaemon({
      cfg,
      evo: { sendText: async (_jid, text) => { seen.sent.push(text); await hears(text); } },
      fakes: {
        './lib/shutdown.mjs': { STOP_GRACE_MS: 20, memoryKills: () => kills },
        './lib/publish.mjs': { assertCleanTree: async () => ({}), gitPull: async () => {}, resetTree: async () => true },
        './lib/pipeline.mjs': {
          processPdf: async () => {
            seen.runs += 1;
            let stopped = false;
            bot.daemon = daemon;
            bot.stop = () => { stopped = true; daemon.shutdown('SIGTERM'); };
            const res = run(bot);
            if (!stopped) setTimeout(() => { over = true; }, 20);
            return res;
          },
        },
      },
    });
    daemon.replayPendingJobs();
    for (let ms = 0; ms < 5000 && !over && daemon.busy(); ms += 5) await new Promise((r) => setTimeout(r, 5));
    assert.ok(over || !daemon.busy(), 'the start came to its end');
    exit.mock.restore();
    // The dead bot's lock names this test process, which lives on: give it the pid of nobody.
    if (fs.existsSync(cfg.lockPath)) fs.writeFileSync(cfg.lockPath, JSON.stringify({ pid: 2 ** 22 + 1, label: 'the killed bot', at: new Date().toISOString() }));
    const job = createState(cfg.statePath).getJob('PDF1');
    seen.jobs.push(`${job.status} ${job.attempts}`);
  }
  return seen;
}

describe('a run that ends the whole bot is a try: three, then the brochure is given up', () => {
  for (const [what, run] of [
    ['the bot itself is killed in the run', forever],
    ['a helper is killed for memory, systemd stops the unit for it, and the run is not over in time', (bot) => { bot.memoryKill(); bot.stop(); return forever(); }],
  ]) {
    it(what, async (t) => {
      const { jobs, runs, sent } = await starts(t, 5, run);
      assert.deepEqual(jobs, ['pending 0', 'pending 1', 'pending 2', 'failed 3', 'failed 3']);
      assert.equal(runs, 3);
      // Then the group is told, once, and what waited behind the brochure is done.
      assert.deepEqual(sent, [msg.READING, msg.READING, msg.READING, msg.failed(), HELP_TEXT]);
    });
  }

  it('...and three when the run still fails before such a stop is over', async (t) => {
    const { jobs, runs } = await starts(t, 4, (bot) => { bot.memoryKill(); bot.stop(); throw new Error('extract_pdf.py failed (exit SIGKILL)'); });
    assert.deepEqual(jobs, ['pending 1', 'pending 2', 'failed 3', 'failed 3']);
    assert.equal(runs, 3);
  });

  it('...and a run that failed is one try, not two, when the bot is killed before the group has heard of it', async (t) => {
    const { jobs, runs } = await starts(t, 4, async () => { throw new Error('extract_pdf.py failed (exit 137)'); }, { hears: (text) => (text === msg.failed() ? forever() : undefined) });
    assert.deepEqual(jobs, ['pending 1', 'pending 2', 'failed 3', 'failed 3']);
    assert.equal(runs, 3);
  });
});

describe('a stop by hand or by the 04:30 sync is no try, however often it comes', () => {
  for (const [what, run] of [
    ['the run is not over in time', (bot) => { bot.stop(); return forever(); }],
    ['the run fails, because systemd sends its SIGTERM to the helper too', (bot) => { bot.stop(); throw new Error('extract_pdf.py failed (exit SIGTERM)'); }],
  ]) {
    it(what, async (t) => {
      const { jobs, runs } = await starts(t, 5, run);
      assert.deepEqual(jobs, Array(5).fill('pending 0'));
      assert.equal(runs, 5);
    });
  }
});

describe('the mark of a run', () => {
  it('a quota wait takes it off in the same write: no try, also when the bot is killed while the group is told', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-killed-in-run-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const state = createState(path.join(dir, 'state.json'));
    state.addJob({ id: 'PDF1', runStartedAt: '2026-12-25T00:00:00.000Z' });
    const job = state.failJob('PDF1', 'come back later', { quota: true });
    assert.equal(job.attempts, 0);
    assert.equal(job.runStartedAt, null);
  });

  it('a stop with a full disk cannot take it off, and still waits for the run in flight', async (t) => {
    let waited = false;
    const { jobs } = await starts(t, 1, (bot) => {
      bot.daemon.state.updateJob = () => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); };
      setTimeout(() => { waited = true; }, 5);
      bot.stop();
      return forever();
    });
    assert.deepEqual(jobs, ['pending 0']);
    assert.ok(waited);
  });
});

describe('memoryKills(): what the kernel says about this service (cgroup v2)', () => {
  const files = {
    '/proc/self/cgroup': '0::/user.slice/user@1000.service/app.slice/bona-intake.service\n',
    '/sys/fs/cgroup/user.slice/user@1000.service/app.slice/bona-intake.service/memory.events': 'low 0\nhigh 12\nmax 7\noom 3\noom_kill 2\noom_group_kill 0\n',
  };
  const from = (all) => (file) => { if (!(file in all)) throw new Error(`ENOENT ${file}`); return all[file]; };

  it('the number of processes it killed', () => {
    assert.equal(shutdown.memoryKills({ read: from(files) }), 2);
  });

  it('0 where that cannot be read', () => {
    assert.equal(shutdown.memoryKills({ read: from({}) }), 0);
    assert.equal(shutdown.memoryKills({ read: from({ '/proc/self/cgroup': '4:memory:/x\n' }) }), 0);
    assert.equal(typeof shutdown.memoryKills(), 'number');
  });
});
