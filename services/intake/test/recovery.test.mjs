import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, test } from 'node:test';
import * as msg from '../lib/messages.mjs';
import { createState } from '../lib/state.mjs';
import { loadDaemon } from './daemon-harness.mjs';

test('a prolonged storage outage does not exhaust the systemd restart budget', () => {
  const unit = fs.readFileSync(new URL('../../deploy/bona-intake.service', import.meta.url), 'utf8');
  const seconds = key => Number(new RegExp('^' + key + '=(\\d+)$', 'm').exec(unit)?.[1]);
  const interval = seconds('StartLimitIntervalSec');
  const burst = seconds('StartLimitBurst');
  const delay = seconds('RestartSec');
  assert.match(unit, /^Restart=always$/m);
  assert.ok(delay >= 30, 'retry slowly while the host is unavailable');
  const starts = [];
  for (let time = 0; time < 3600; time += delay) {
    const recent = starts.filter(at => time - at <= interval);
    assert.ok(interval === 0 || recent.length < burst,
      'fast startup failures must not leave intake stopped after storage recovers');
    starts.push(time);
  }
});

test('ENOSPC leaves durable pending jobs and duplicate guards intact for restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-disk-recovery-'));
  const file = path.join(dir, 'state.json');
  const state = createState(file);
  state.addJob({ id: 'affected', jid: 'owner-group@g.us' });
  state.markSeen('affected');
  state.completePublish({ sha: 'published-pdf', messageId: 'previous', id: 'BONA-W001', slug: 'existing', url: 'https://example.test/existing/' });
  const before = fs.readFileSync(file, 'utf8');
  const write = fs.writeFileSync;
  fs.writeFileSync = (target, ...args) => {
    if (String(target).startsWith(file + '.tmp-')) {
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    }
    return write(target, ...args);
  };
  try {
    assert.throws(() => state.addJob({ id: 'not-persisted', jid: 'owner-group@g.us' }), { code: 'ENOSPC' });
  } finally {
    fs.writeFileSync = write;
  }
  try {
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    const recovered = createState(file);
    assert.deepEqual(recovered.pendingJobs().map(j => j.id), ['affected']);
    assert.equal(recovered.hasSeen('not-persisted'), false);
    assert.equal(recovered.duplicateGuard({ sha: 'published-pdf' }).published.id, 'BONA-W001');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('quota limits remain queued across restarts and become eligible only after the cooldown', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-quota-recovery-'));
  const file = path.join(dir, 'state.json');
  const now = Date.parse('2026-10-25T00:00:00Z');
  try {
    const state = createState(file);
    state.addJob({ id: 'quota', jid: 'owner-group@g.us', key: { id: 'quota', fromMe: true }, pdfPath: '/saved/original.pdf' });
    state.addJob({ id: 'other', jid: 'owner-group@g.us' });
    for (let i = 0; i < 5; i++) state.failJob('quota', "claude -p failed: You've hit your weekly limit · resets Oct 27, 6am (Asia/Riyadh)", { now });
    const restarted = createState(file);
    assert.equal(restarted.getJob('quota').status, 'pending');
    assert.equal(restarted.getJob('quota').attempts, 0);
    assert.equal(restarted.getJob('quota').pdfPath, '/saved/original.pdf');
    assert.deepEqual(restarted.pendingJobs({ now }).map(j => j.id), ['other']);
    const later = now + 3600_000;
    assert.deepEqual(restarted.pendingJobs({ now: later, retriesOnly: true }).map(j => j.id), ['quota']);
    assert.deepEqual(restarted.pendingJobs({ now: later, retriesOnly: true, activeIds: ['quota'] }), []);
    restarted.completePublish({ sha: 'new-pdf', messageId: 'quota', id: 'BONA-W002', slug: 'new', url: 'https://example.test/new/' });
    assert.deepEqual(restarted.pendingJobs({ now: later, retriesOnly: true }), []);
    restarted.failJob('quota', "claude -p failed: You've hit your session limit", { now });
    assert.equal(restarted.getJob('quota').status, 'done', 'a post-push error never reopens publication');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ordinary errors still exhaust three attempts and clear an old quota cooldown', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-real-failure-'));
  try {
    const state = createState(path.join(dir, 'state.json'));
    state.addJob({ id: 'broken' });
    state.failJob('broken', "claude -p failed: You've hit your session limit");
    for (let i = 0; i < 3; i++) state.failJob('broken', 'invalid PDF');
    assert.equal(state.getJob('broken').status, 'failed');
    assert.equal(state.getJob('broken').retryAt, null);
    assert.equal(state.getJob('broken').attempts, 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// bona.u21.cor.1: only two exact sentences deferred a job; every other wording of the same limit used up the attempts.
describe('every quota wording of a failed `claude -p` defers the job, nothing else does', () => {
  const failOnce = (message, opts) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-quota-wording-'));
    try {
      const state = createState(path.join(dir, 'state.json'));
      state.addJob({ id: 'J' });
      return state.failJob('J', message, opts);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  const QUOTA = [
    "claude -p failed: You've hit your session limit · resets 3pm (Asia/Riyadh)",
    "claude -p failed: You've hit your weekly limit · resets Oct 27, 6am (Asia/Riyadh)",
    'claude -p failed: You\u2019ve hit your weekly limit',
    "claude -p failed: You've hit your Opus limit · resets 3pm",
    "claude -p failed: You've hit your limit · resets 3pm",
    'claude -p failed: Claude usage limit reached',
    'claude -p failed: Claude AI usage limit reached|1790000000',
    'claude -p failed: 5-hour limit reached ∙ resets 3pm',
    'claude -p failed: 5 hour limit reached',
    'claude -p failed: Too Many Requests',
    'claude -p failed: Number of requests has exceeded your per-minute rate limit',
    'claude -p failed: API Error: 429 {"type":"error","error":{"type":"rate_limit_error"}}',
    'claude -p failed: API Error: Request rejected (429)',
    'claude -p exited 1: Error: Claude AI usage limit reached',
  ];
  for (const message of QUOTA) {
    it(`defers: ${message}`, () => {
      const now = Date.parse('2026-12-23T00:00:00Z');
      const job = failOnce(message, { now });
      assert.equal(job.attempts, 0);
      assert.equal(job.status, 'pending');
      assert.equal(job.retryAt, '2026-12-23T01:00:00.000Z');
    });
  }

  // claude.mjs quotes the model's answer (so the brochure's words) in some of its errors.
  const ORDINARY = [
    'no JSON object in the model output: The plot is 429 sqm and the rate limit of the loan is 5%',
    'model output failed the contract: description.en[0] states a price ("SAR 429") — prices go in listing.price only',
    'claude -p returned non-JSON: 429 sqm, usage limit: residential',
    'claude -p failed: {"listing":{"specs":{"areaSqm": 429 },"title":"no usage limit"}}',
    'claude -p failed: SAR 429,000',
    'claude -p failed: Context limit reached',
    'claude -p timed out after 600000ms',
    'POST /chat/getBase64FromMediaMessage/test -> HTTP 429',
    'the listing is over the size limit',
  ];
  for (const message of ORDINARY) {
    it(`uses up an attempt: ${message}`, () => {
      const job = failOnce(message);
      assert.equal(job.attempts, 1);
      assert.equal(job.retryAt, null);
    });
  }

  // The error as claude.mjs builds it, through drain().
  const brochureFails = async (message, fields, check) => world(async (w) => {
    w.say('PDF1', { documentMessage: { mimetype: 'application/pdf', fileName: 'a.pdf', fileLength: 2048 } });
    w.download = async () => ({ buffer: Buffer.from('%PDF-1.4 test'), fileName: 'a.pdf' });
    w.process = async () => { throw Object.assign(new Error(message), fields); };
    const d = await w.boot();
    await d.tick(GROUP);
    await d.idle();
    check(w.job('PDF1'), w.sent.at(-1).text);
  });

  it('status 429 defers whatever the words', async () => {
    await brochureFails('claude -p failed: come back later', { apiErrorStatus: 429, fatal: true }, (job, told) => {
      assert.equal(job.attempts, 0);
      assert.equal(job.status, 'pending');
      assert.ok(Date.parse(job.retryAt) > Date.now());
      assert.match(told, /will retry automatically/);
    });
  });

  it('the words in a model answer that a failed call printed (err.fatal, no 429) use up an attempt', async () => {
    await brochureFails('claude -p failed: {"rejectReason":"usage limit: residential only"}', { apiErrorStatus: null, fatal: true }, (job, told) => {
      assert.equal(job.attempts, 1);
      assert.equal(job.retryAt, null);
      assert.equal(told, msg.failed());
    });
  });
});

// bona.u14.cor.1: a command was marked seen and queued in memory only, so a restart while it waited behind a brochure
// dropped it with no reply. index.mjs's own pollGroup / replayPendingJobs / drain / handleCommand / publishEdit run on a
// temp clone (test/daemon-harness.mjs); WhatsApp, git and the pipeline are fakes. All names and numbers are made up.
const GROUP = { id: '120363000000000099@g.us' };
const ID = 'BONA-W990';
const SLUG = 'example-villa-al-mithal';
const forever = () => new Promise(() => {}); // "still running when the process dies"

async function world(run) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-command-recovery-'));
  try {
    const repo = path.join(tmp, 'repo');
    const data = path.join(tmp, 'data');
    const record = path.join(repo, 'scripts', 'curate', 'inbox', `${SLUG}.json`);
    fs.mkdirSync(path.dirname(record), { recursive: true });
    fs.mkdirSync(data, { recursive: true });
    const photo = (n) => ({ src: `/listings/${SLUG}/0${n}.jpg`, thumb: `/listings/${SLUG}/0${n}-thumb.jpg`, alt: `photo ${n}` });
    fs.writeFileSync(record, JSON.stringify({
      id: ID, slug: SLUG, status: 'available', category: 'buy', type: 'villa', title: { en: 'Example Villa', ar: 'فيلا مثال' },
      price: { amount: 1000000, currency: 'SAR', onRequest: false }, images: [photo(1), photo(2), photo(3)], hidden: false,
    }));
    const cfg = {
      repo, data, site: 'https://bona.invalid', intakeDir: path.join(data, 'intake'), statePath: path.join(data, 'intake-state.json'),
      lockPath: path.join(data, 'intake.lock'), ownerJid: '966500000000@s.whatsapp.net', sendReplies: true, pollMs: 20000, lockWaitMs: 5000,
      liveCheckMs: 1000, editLiveCheckMs: 0, gitRemote: 'origin', gitBranch: 'main', maxPdfMb: 150, maxVideoMb: 25, maxVideoInputMb: 200,
      videoWindowMin: 15, videoWaitMin: 30, videoMatchListings: 15, videoMatchConfidence: 0.75,
    };
    const read = () => (fs.existsSync(record) ? fs.readFileSync(record, 'utf8') : null);
    let head = read();    // the committed record: a dirty clone goes back to it
    let remote = head;    // what the site is built from
    const first = head;
    const checkout = () => { if (read() !== head) fs.writeFileSync(record, head); };
    const w = {
      cfg,
      chat: [],     // newest first, the way Evolution answers
      sent: [],     // every reply: { text, status } (status = the command's job in the STATE FILE at that moment)
      pushes: [],   // every push started: { message, job } (the same)
      on: true,     // the dashboard switch
      command: null,
      download: async () => { throw new Error('no download in this test'); },
      process: async () => { throw new Error('no brochure in this test'); },
      commit: async () => {}, // runs just before the commit
      push: async () => {},   // runs between the commit and its arrival on the remote
      reads: [],              // the pages of the chat that were read
      betweenPages: async () => {},
      rebuild: async () => {},
      leftover: async () => {}, // runs before a commit that a killed push left behind goes out
      away: false,  // WhatsApp does not take a message
      drop: 0,      // ... or not the next n
      unreadable: false, // WhatsApp does not give the chat
      land() { if (remote !== null && head === null) w.removedAt = Date.now(); remote = head; },
      /** The same listing is on the site again. */
      publishAgain() { head = first; remote = first; checkout(); },
      listing: () => JSON.parse(read()),
      site: () => JSON.parse(remote), // null = not on the site
      job: (id) => createState(cfg.statePath).getJob(id),
      say(id, message) { w.chat.unshift({ key: { id, fromMe: true, remoteJid: GROUP.id }, messageTimestamp: Math.floor(Date.now() / 1000) - 60 + w.chat.length, message }); },
      /** The owner types a command; `sent` and `pushes` follow its job from now on. */
      type(text, id = 'CMD1') { w.command = id; w.say(id, { conversation: text }); },
      /** A daemon on this clone and state file; call it again for "after a restart". */
      boot: () => loadDaemon({ cfg, evo, fakes }),
    };
    const evo = {
      findMessages: async (jid, { pageSize = 30, page = 1 } = {}) => {
        if (w.unreadable || page >= (w.unreadableFrom ?? Infinity)) throw new Error('fetch failed');
        w.reads.push(page);
        if (page > 1) await w.betweenPages();
        return { records: w.chat.slice((page - 1) * pageSize, page * pageSize), pages: Math.max(1, Math.ceil(w.chat.length / pageSize)) };
      },
      sendText: async (jid, text) => { assert.equal(jid, GROUP.id); if (w.away || w.drop-- > 0) throw new Error('fetch failed'); w.sent.push({ text, status: w.job(w.command)?.status }); },
      downloadMedia: (key) => w.download(key),
    };
    const fakes = {
      './lib/pause.mjs': { intakeSwitchOn: () => w.on },
      './lib/pipeline.mjs': { processPdf: (o) => w.process(o) },
      './lib/edits.mjs': { rebuildBrochure: async () => ({ listing: w.listing(), brochure: { bytes: 1048576, pages: 9 } }) },
      './lib/video-match.mjs': { candidateListings: () => [] },
      './lib/publish.mjs': {
        assertCleanTree: async () => { checkout(); return { recovered: false }; },
        gitPull: async () => {},
        pushLeftover: async () => {
          if (w.gitAway) throw new Error('git push failed');
          await w.leftover();
          const n = remote === head ? 0 : 1;
          if (w.foreign) return { pushed: 0, held: n + 1 }; // a commit that is not the intake's lies in the clone
          w.land();
          return { pushed: n, held: 0 };
        },
        rebuild: () => w.rebuild(),
        resetTree: async () => { checkout(); return true; },
        deletedSince: async (_repo, file, since) => { assert.equal(file, record); return (w.removedAt ?? 0) >= since; },
        gitCommitPush: async (r, message) => {
          w.pushes.push({ message, job: w.job(w.command) });
          await w.commit();
          head = read();
          try { await w.push(); } catch (err) { head = remote; throw err; } // a failed push takes its own commit off HEAD
          w.land();
          return { sha: 'f'.repeat(40), staged: [] };
        },
      },
    };
    await run(w);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

describe('index.mjs on fakes — an owner command survives a restart, and is never pushed twice (bona.u14.cor.1)', () => {
  const order = (w) => w.listing().images.map((x) => x.alt.slice(-1)).join('');
  const told = (w) => w.sent.map((s) => s.text);
  // Both daemons run in this process, so the dead one's pid still answers: give its lock file the pid of nobody.
  const deadLock = (w) => fs.writeFileSync(w.cfg.lockPath, JSON.stringify({ pid: 2 ** 22 + 1, label: 'the killed daemon', at: new Date().toISOString() }));
  const waitFor = async (check) => {
    for (let i = 0; i < 500 && !check(); i += 1) await new Promise((r) => setTimeout(r, 5));
    assert.ok(check(), 'the daemon got there');
  };

  it('a command that waits behind a brochure is run by the next start, once', async () => {
    await world(async (w) => {
      w.say('PDF1', { documentMessage: { mimetype: 'application/pdf', fileName: 'a.pdf', fileLength: 2048 } });
      w.type(`hide ${ID}`);
      let downloading = false;
      w.download = () => { downloading = true; return forever(); };
      const first = await w.boot();
      await first.tick(GROUP);
      await waitFor(() => downloading);
      assert.equal(first.queue.length, 1, 'the command waits behind the brochure');
      assert.equal(first.state.hasSeen('CMD1'), true);

      w.download = async () => { throw new Error('the media is gone'); };
      const next = await w.boot(); // the first daemon is gone, with its queue
      next.replayPendingJobs();    // main() does this before its first poll
      await next.idle();
      await next.tick(GROUP);      // the poll reads the same messages again
      await next.idle();
      assert.deepEqual(w.pushes.map((p) => p.message), [`intake: hide (${ID})`]);
      assert.equal(w.listing().hidden, true);
      assert.match(w.sent.at(-1).text, /Hidden from the site/);
      assert.equal(w.job('CMD1').status, 'done');

      const third = await w.boot();
      assert.deepEqual(third.state.pendingJobs().map((j) => j.id), ['PDF1'], 'the command is closed');
    });
  });

  it('killed between "job written" and "message seen": the replay and the next poll run it once, not twice', async () => {
    await world(async (w) => {
      w.type(`hero ${ID} 3`);
      createState(w.cfg.statePath).addJob({ id: 'CMD1', jid: GROUP.id, key: { id: 'CMD1', fromMe: true, remoteJid: GROUP.id }, kind: 'command', text: `hero ${ID} 3` });
      const d = await w.boot();
      d.replayPendingJobs();
      await d.tick(GROUP);
      await d.idle();
      assert.equal(w.pushes.length, 1);
      assert.equal(order(w), '312', 'photo 3 is the cover; a second run would have moved photo 2');
      assert.equal(w.sent.length, 1);
    });
  });

  for (const text of [`hero ${ID} 3`, `price ${ID} SAR 1,250,000`, `brochure ${ID}`, `sold ${ID}`, `hide ${ID}`, `show ${ID}`, `licence ${ID} 7200012345 2099-03-01`, `wafi ${ID} 1234567890`, `remove ${ID}`]) {
    it(`\`${text}\`: its job says "pushing" before the push and is closed before the reply`, async () => {
      await world(async (w) => {
        w.type(text);
        const d = await w.boot();
        await d.tick(GROUP);
        await d.idle();
        assert.equal(w.pushes.length, 1);
        assert.equal(w.pushes[0].job.status, 'pending');
        assert.ok(w.pushes[0].job.pushStartedAt, 'written before the push starts');
        assert.deepEqual(w.sent.map((s) => s.status), ['done'], w.sent.map((s) => s.text).join(' | '));
      });
    });

    // `remove` is safe to run again: its own tests are below.
    if (!text.startsWith('remove')) it(`\`${text}\`: killed during its push, it is not pushed again; the group is told to check`, async () => {
      await world(async (w) => {
        createState(w.cfg.statePath).recordPublished('sha-of-its-brochure', { id: ID, slug: SLUG, url: 'https://bona.invalid/' });
        w.type(text);
        w.push = forever;
        const first = await w.boot();
        await first.tick(GROUP);
        await waitFor(() => w.pushes.length);
        assert.deepEqual(w.sent, []);

        deadLock(w);
        const next = await w.boot();
        next.replayPendingJobs();
        await next.idle();
        assert.equal(w.pushes.length, 1, 'no second push');
        assert.equal(w.sent.length, 1);
        assert.match(w.sent[0].text, /I restarted while I was publishing/);
        assert.ok(w.sent[0].text.includes(text), 'it names the command');
        assert.equal(w.job('CMD1').status, 'done');
        assert.ok(createState(w.cfg.statePath).publishedFor('sha-of-its-brochure'));

        const third = await w.boot();
        assert.deepEqual(third.state.pendingJobs(), [], 'told once');
      });
    });
  }

  it('the warning about a command cut in its push is kept while WhatsApp is away, and sent once', async () => {
    await world(async (w) => {
      w.type(`hero ${ID} 3`);
      w.push = forever;
      const first = await w.boot();
      await first.tick(GROUP);
      await waitFor(() => w.pushes.length);

      deadLock(w);
      w.away = true;
      const next = await w.boot();
      next.replayPendingJobs();
      await next.idle();
      assert.deepEqual(w.sent, []);
      assert.equal(w.job('CMD1').status, 'pending');
      assert.ok(Date.parse(w.job('CMD1').retryAt) > Date.now());

      w.away = false;
      const due = () => next.replayPendingJobs(next.state.pendingJobs({ retriesOnly: true })); // main() does this on every poll
      due();
      await next.idle();
      assert.deepEqual(w.sent, [], 'not before its time');
      next.state.updateJob('CMD1', { retryAt: new Date(Date.now() - 1000).toISOString() });
      due();
      await next.idle();
      due();
      await next.idle();
      assert.equal(w.sent.length, 1);
      assert.match(w.sent[0].text, /I restarted while I was publishing/);
      assert.equal(w.job('CMD1').status, 'done');
      assert.equal(w.pushes.length, 1, 'no second push');
    });
  });

  it('`hero` killed between its commit and the push: the commit goes out before the group is told, so sending it again is one change', async () => {
    await world(async (w) => {
      w.type(`hero ${ID} 3`);
      w.push = forever;
      const first = await w.boot();
      await first.tick(GROUP);
      await waitFor(() => w.pushes.length);
      const cover = () => w.site().images[0].alt;
      assert.equal(cover(), 'photo 1', 'committed in the clone, not on the site');

      deadLock(w);
      w.gitAway = true; // the network is not up yet
      const next = await w.boot();
      next.replayPendingJobs();
      await next.idle();
      assert.deepEqual(told(w), [msg.commandWaits(`hero ${ID} 3`)], 'no "please check" before the clone and the site agree');
      assert.equal(w.job('CMD1').status, 'pending');
      w.sent.length = 0;

      w.gitAway = false;
      next.state.updateJob('CMD1', { retryAt: new Date(Date.now() - 1000).toISOString() });
      next.replayPendingJobs(next.state.pendingJobs({ retriesOnly: true }));
      await next.idle();
      assert.equal(cover(), 'photo 3');
      assert.equal(w.sent.length, 1);
      assert.match(w.sent[0].text, /it may already be done/);
      assert.equal(w.job('CMD1').status, 'done');
      assert.equal(w.pushes.length, 1);
    });
  });

  // drain() counts a run that the process did not survive at the next start (killed-in-run.test.mjs has the brochure).
  const killedAtEveryStart = async (w, text, dies) => {
    w.type(text);
    let kills = 0;
    Object.assign(w, dies(async () => { kills += 1; await forever(); }));
    for (let i = 0; i < 5; i += 1) {
      const before = kills;
      const d = await w.boot();
      d.replayPendingJobs();
      await d.tick(GROUP);
      await waitFor(() => kills > before || !d.busy());
      if (d.busy()) deadLock(w);
    }
    return kills;
  };

  it('a command that is killed at every start is run three times, then closed with a word, and the clone is clean', async () => {
    await world(async (w) => {
      assert.equal(await killedAtEveryStart(w, `remove ${ID}`, (dies) => ({ rebuild: dies })), 3);
      assert.equal(w.job('CMD1').status, 'failed');
      assert.deepEqual(told(w), [msg.failed()]);
      assert.equal(w.listing().id, ID, 'its half-done edit is out of the clone: `price` finds the listing');
    });
  });

  it('...one that was cut in its push is not told "nothing was published": it may be done', async () => {
    await world(async (w) => {
      assert.equal(await killedAtEveryStart(w, `hero ${ID} 3`, (dies) => ({ push: dies, leftover: async () => { if (w.pushes.length) await dies(); } })), 3, 'the push, then two looks at it');
      assert.equal(w.pushes.length, 1);
      assert.equal(w.job('CMD1').status, 'failed');
      assert.deepEqual(told(w), [msg.cutInPush(`hero ${ID} 3`)]);
    });
  });

  it('...and its push has three tries of its own: killed twice before it and once in it, a `remove` is still finished and told', async () => {
    await world(async (w) => {
      createState(w.cfg.statePath).recordPublished('sha-of-its-brochure', { id: ID, slug: SLUG, url: 'https://bona.invalid/' });
      let rebuilds = 0;
      assert.equal(await killedAtEveryStart(w, `remove ${ID}`, (dies) => ({ rebuild: async () => { rebuilds += 1; if (rebuilds < 3) await dies(); }, push: dies })), 3);
      assert.equal(w.pushes.length, 1);
      assert.equal(w.site(), null, 'the commit that the kill left in the clone went out');
      assert.equal(w.sent.length, 1);
      assert.match(told(w)[0], /I restarted while I was removing BONA-W990: it is removed/);
      assert.equal(w.job('CMD1').status, 'done');
      assert.equal(createState(w.cfg.statePath).publishedFor('sha-of-its-brochure'), null, 'its brochure can be sent again');
    });
  });

  it('...three in all, not three each time: a `remove` that is killed before its commit at every start ends too', async () => {
    await world(async (w) => {
      assert.equal(await killedAtEveryStart(w, `remove ${ID}`, (dies) => ({ commit: dies })), 3);
      assert.equal(w.job('CMD1').status, 'failed');
      assert.deepEqual(told(w), [msg.cutInPush(`remove ${ID}`)]);
      assert.equal(w.site().id, ID, 'still on the site, as the group is asked to check');
    });
  });

  it('...and a run that came back is none, however often the bot is killed after it: a warning that waits is not given up', async () => {
    await world(async (w) => {
      w.type(`hero ${ID} 3`);
      w.push = forever;
      const first = await w.boot();
      await first.tick(GROUP);
      await waitFor(() => w.pushes.length);
      deadLock(w);
      w.gitAway = true;
      for (let i = 0; i < 5; i += 1) {
        const d = await w.boot();
        d.state.updateJob('CMD1', { retryAt: null });
        d.replayPendingJobs();
        await d.idle();
      }
      assert.equal(w.job('CMD1').status, 'pending');
      assert.deepEqual(told(w), [msg.commandWaits(`hero ${ID} 3`)]);
    });
  });

  // A `remove` runs again after a restart: the cleaned, pulled clone says whether the listing is still there.
  const HASH = 'sha-of-its-brochure';
  const cutRemove = (stop, onSite, check) => world(async (w) => {
    createState(w.cfg.statePath).recordPublished(HASH, { id: ID, slug: SLUG, url: 'https://bona.invalid/' });
    w.type(`remove ${ID}`);
    let stopped = false;
    stop(w, async () => { stopped = true; await forever(); });
    const first = await w.boot();
    await first.tick(GROUP);
    await waitFor(() => stopped);
    assert.deepEqual(w.sent, []);
    assert.equal(w.listing(), null, 'the killed run left the record deleted in the clone');
    assert.equal(w.site() !== null, onSite);
    deadLock(w);

    Object.assign(w, { commit: async () => {}, push: async () => {}, rebuild: async () => {} });
    const next = await w.boot();
    next.replayPendingJobs();
    await next.idle();
    assert.equal(w.sent.length, 1);
    assert.equal(w.job('CMD1').status, 'done');
    assert.equal(w.site(), null, 'off the site');
    assert.equal(createState(w.cfg.statePath).publishedFor(HASH), null, 'its brochure can be sent again');
    check(w);
    assert.deepEqual((await w.boot()).state.pendingJobs(), []);
  });

  it('`remove` killed in the rebuild: the next start removes the listing', async () => {
    await cutRemove((w, dies) => { w.rebuild = dies; }, true, (w) => {
      assert.equal(w.pushes.length, 1);
      assert.match(w.sent[0].text, /Removed/);
    });
  });

  it('`remove` killed before its commit: the next start removes the listing', async () => {
    await cutRemove((w, dies) => { w.commit = dies; }, true, (w) => {
      assert.equal(w.pushes.length, 2);
      assert.match(w.sent[0].text, /Removed/);
    });
  });

  it('`remove` killed between its commit and the push: the next start finishes the push', async () => {
    await cutRemove((w, dies) => { w.push = dies; }, true, (w) => {
      assert.equal(w.pushes.length, 1, 'no second commit');
      assert.match(w.sent[0].text, /I restarted while I was removing BONA-W990: it is removed/);
    });
  });

  it('`remove` killed after its push landed: nothing to push, the group is told', async () => {
    await cutRemove((w, dies) => { w.push = async () => { w.land(); await dies(); }; }, false, (w) => {
      assert.equal(w.pushes.length, 1);
      assert.match(w.sent[0].text, /I restarted while I was removing BONA-W990: it is removed/);
    });
  });

  it('`remove` found done after a restart, WhatsApp away: the group is told later, once', async () => {
    await world(async (w) => {
      w.type(`remove ${ID}`);
      w.push = async () => { w.land(); await forever(); };
      const first = await w.boot();
      await first.tick(GROUP);
      await waitFor(() => w.site() === null);
      deadLock(w);
      w.away = true;
      const next = await w.boot();
      next.replayPendingJobs();
      await next.idle();
      assert.equal(w.job('CMD1').status, 'pending');
      w.away = false;
      next.state.updateJob('CMD1', { retryAt: new Date(Date.now() - 1000).toISOString() });
      const due = () => next.replayPendingJobs(next.state.pendingJobs({ retriesOnly: true }));
      due(); await next.idle();
      due(); await next.idle();
      assert.equal(w.sent.length, 1);
      assert.match(w.sent[0].text, /it is removed/);
      assert.equal(w.job('CMD1').status, 'done');
      assert.equal(w.pushes.length, 1);
    });
  });

  // Git away at the start after a PC restart is real (23 Dec 2026: the first fetch used its whole 60 s).
  const later = async (d, w) => {
    d.state.updateJob('CMD1', { retryAt: new Date(Date.now() - 1000).toISOString() });
    d.replayPendingJobs(d.state.pendingJobs({ retriesOnly: true })); // main() does this on every poll
    await d.idle();
    return w.job('CMD1').status;
  };
  const cutAndGitAway = (stop, check) => world(async (w) => {
    createState(w.cfg.statePath).recordPublished(HASH, { id: ID, slug: SLUG, url: 'https://bona.invalid/' });
    w.type(`remove ${ID}`);
    let stopped = false;
    stop(w, async () => { stopped = true; await forever(); });
    const first = await w.boot();
    await first.tick(GROUP);
    await waitFor(() => stopped);
    deadLock(w);
    Object.assign(w, { commit: async () => {}, push: async () => {}, gitAway: true });
    const next = await w.boot();
    next.replayPendingJobs();
    await next.idle();
    assert.equal(w.job('CMD1').status, 'pending', 'kept, not closed as failed');
    assert.deepEqual(told(w), [msg.commandWaits(`remove ${ID}`)], 'no "nothing was published" about a change that may be on its way');
    w.sent.length = 0;
    assert.ok(createState(w.cfg.statePath).publishedFor(HASH), 'not forgotten before the listing is gone');
    assert.equal(await later(next, w), 'pending', 'git still away: kept again');

    w.gitAway = false;
    assert.equal(await later(next, w), 'done');
    assert.equal(w.site(), null, 'off the site');
    assert.equal(createState(w.cfg.statePath).publishedFor(HASH), null, 'its brochure can be sent again');
    assert.equal(w.sent.length, 1);
    check(w);
    assert.deepEqual((await w.boot()).state.pendingJobs(), []);
  });

  it('`remove` cut between its commit and the push, git away at the start: kept, then finished and told', async () => {
    await cutAndGitAway((w, dies) => { w.push = dies; }, (w) => {
      assert.equal(w.pushes.length, 1, 'no second commit');
      assert.match(w.sent[0].text, /I restarted while I was removing BONA-W990: it is removed/);
    });
  });

  it('`remove` cut before its commit, git away at the start: kept, then run like a new one', async () => {
    await cutAndGitAway((w, dies) => { w.commit = dies; }, (w) => {
      assert.equal(w.pushes.length, 2);
      assert.match(w.sent[0].text, /Removed/);
    });
  });

  // A `remove` that a restart cut or held up runs late. It must not undo what the owner sent for that listing since
  // (Codex C9 of the bona group 2 review, 24 Dec 2026): then the listing stays, and the group is asked.
  const ASKED = /^⚠️ I restarted while I was publishing `remove BONA-W990`.*check the listing.*send the command again only if nothing changed/;
  /** A `remove` whose run stops for ever in `at` ('commit' = its job says "pushing", 'rebuild' = it does not yet); then the process is gone. */
  const cutRemoveAt = async (w, at) => {
    createState(w.cfg.statePath).recordPublished(HASH, { id: ID, slug: SLUG, url: 'https://bona.invalid/' });
    w.type(`remove ${ID}`);
    let stopped = false;
    w[at] = async () => { stopped = true; await forever(); };
    const first = await w.boot();
    await first.tick(GROUP);
    await waitFor(() => stopped);
    deadLock(w);
    w[at] = async () => {};
    assert.equal(Boolean(w.job('CMD1').pushStartedAt), at === 'commit');
  };
  const stays = (w) => {
    assert.ok(w.site(), 'still on the site');
    assert.equal(w.pushes.filter((p) => p.message.startsWith('intake: remove')).length, w.removesBefore ?? 0, 'no late removal');
    assert.equal(w.sent.filter((s) => ASKED.test(s.text)).length, 1, w.sent.map((s) => s.text).join(' | '));
    assert.equal(w.job('CMD1').status, 'done');
    assert.ok(createState(w.cfg.statePath).publishedFor(HASH), 'its brochure is still known as published');
  };

  for (const newer of [`price ${ID} SAR 1,250,000`, `show ${ID}`, `hide ${ID}`, `sold ${ID}`, `licence ${ID.toLowerCase()} 7200012345 2099-03-01`, `price ${ID} two million`]) {
    it(`a kept \`remove\`, then \`${newer}\` ran: the listing stays, the group is asked once`, async () => {
      await world(async (w) => {
        await cutRemoveAt(w, 'commit');
        w.removesBefore = w.pushes.length;
        w.gitAway = true;
        const next = await w.boot();
        next.replayPendingJobs();
        await next.idle();
        assert.equal(w.job('CMD1').status, 'pending', 'kept: git is away');

        w.gitAway = false;
        w.say('CMD2', { conversation: newer });
        await next.tick(GROUP);
        await next.idle();
        assert.equal(w.job('CMD2').status, 'done');
        const site = w.site();
        assert.equal(await later(next, w), 'done');
        stays(w);
        assert.deepEqual(w.site(), site, 'as the newer command left it');
        const third = await w.boot(); // one more restart, and the poll reads the old messages again
        third.replayPendingJobs();
        await third.tick(GROUP);
        await third.idle();
        stays(w);
        assert.deepEqual(w.site(), site, 'the old `remove` never comes back');
      });
    });
  }

  for (const at of ['rebuild', 'commit']) {
    for (const [what, message] of [['command', { conversation: `price ${ID} SAR 1,250,000` }], ['clip', { videoMessage: { mimetype: 'video/mp4', fileLength: 4096, caption: `video ${ID}` } }]]) {
      it(`\`remove\` cut in its ${at}, a newer ${what} for the listing sent while the daemon was down: seen before the removal runs`, async () => {
        await world(async (w) => {
          await cutRemoveAt(w, at);
          w.removesBefore = w.pushes.length;
          w.say('CMD2', message);
          const next = await w.boot();
          next.replayPendingJobs(); // main() does this before its first poll
          await next.idle();
          assert.equal(w.job('CMD2'), null, 'not polled yet');
          stays(w);
          await next.tick(GROUP);
          await next.idle();
          assert.deepEqual(w.sent.filter((x) => x.text === msg.notFound(ID)), [], 'the clone the killed `remove` left was cleaned first');
          if (what === 'command') assert.equal(w.site().price.amount, 1250000, 'the newer command is done');
        });
      });
    }

    it(`\`remove\` cut in its ${at}: an older command, another listing, chat and somebody else's command do not stop it`, async () => {
      await world(async (w) => {
        w.say('CMD0', { conversation: `price ${ID} SAR 1,100,000` });
        const before = await w.boot();
        await before.tick(GROUP);
        await before.idle();
        await cutRemoveAt(w, at);
        w.say('CMD2', { conversation: 'price BONA-W001 SAR 1,250,000' });
        w.say('CHAT1', { conversation: `is ${ID} gone yet?` });
        w.chat.unshift({ key: { id: 'CMD3', fromMe: false, remoteJid: GROUP.id, participant: '966500000001@s.whatsapp.net' }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: `show ${ID}` } });
        const next = await w.boot();
        next.replayPendingJobs();
        await next.idle();
        assert.equal(w.site(), null, 'removed');
        assert.match(w.sent.at(-1).text, /Removed/);
        assert.equal(w.job('CMD1').status, 'done');
      });
    });

    it(`\`remove\` cut in its ${at}, the chat cannot be read at the start: it waits, and runs when it can`, async () => {
      await world(async (w) => {
        await cutRemoveAt(w, at);
        w.unreadable = true;
        const next = await w.boot();
        next.replayPendingJobs();
        await next.idle();
        assert.ok(w.site(), 'not known is not "no newer command"');
        assert.equal(w.job('CMD1').status, 'pending');
        assert.deepEqual(told(w), [msg.commandWaits(`remove ${ID}`)]);
        w.unreadable = false;
        assert.equal(await later(next, w), 'done');
        assert.equal(w.site(), null);
        assert.match(w.sent.at(-1).text, /Removed/);
      });
    });
  }

  it('`remove` cut in its rebuild, the chat unreadable at the start, a newer command before the next try: that one is done, the listing stays', async () => {
    await world(async (w) => {
      await cutRemoveAt(w, 'rebuild');
      w.unreadable = true;
      const next = await w.boot();
      next.replayPendingJobs();
      await next.idle();
      w.unreadable = false;
      w.say('CMD2', { conversation: `hide ${ID}` });
      await next.tick(GROUP);
      await next.idle();
      assert.equal(w.site().hidden, true);
      w.chat.length = 0; // the chat does not show it any more: the saved job does
      assert.equal(await later(next, w), 'done');
      stays(w);
    });
  });

  it('a newer command counts under 40 later messages, and when it was sent in the same second', async () => {
    for (const later40 of [true, false]) {
      await world(async (w) => {
        await cutRemoveAt(w, 'commit');
        w.removesBefore = w.pushes.length;
        w.say('CMD2', { conversation: `hide ${ID}` });
        if (later40) for (let i = 0; i < 40; i += 1) w.say(`CHAT${i}`, { conversation: 'ok' });
        else w.chat[0].messageTimestamp = w.chat[1].messageTimestamp;
        const next = await w.boot();
        next.replayPendingJobs();
        await next.idle();
        stays(w);
      });
    }
  });

  it('a `remove` typed now runs at once, also with an older command before it and a newer one waiting behind it', async () => {
    await world(async (w) => {
      w.say('CMD0', { conversation: `price ${ID} SAR 1,100,000` });
      w.type(`remove ${ID}`);
      w.say('CMD2', { conversation: `hide ${ID}` });
      const d = await w.boot();
      await d.tick(GROUP); // one poll reads all three: they run in the order he typed them
      await d.idle();
      assert.equal(w.site(), null);
      assert.deepEqual(w.pushes.map((p) => p.message), [`intake: price (${ID})`, `intake: remove Example Villa (${ID})`]);
      assert.match(w.sent[1].text, /Removed/);
      assert.equal(w.sent[2].text, msg.notFound(ID));
      assert.equal(w.sent.length, 3);
    });
  });

  it('the question about an overtaken `remove` is owed until it is sent; the same `remove` sent after it is done', async () => {
    await world(async (w) => {
      await cutRemoveAt(w, 'commit');
      w.removesBefore = w.pushes.length;
      w.say('CMD2', { conversation: `hide ${ID}` });
      w.away = true;
      const next = await w.boot();
      next.replayPendingJobs();
      await next.idle();
      assert.equal(w.job('CMD1').status, 'pending');
      w.away = false;
      assert.equal(await later(next, w), 'done');
      stays(w);
      w.say('CMD3', { conversation: `remove ${ID}` });
      await next.tick(GROUP);
      await next.idle();
      assert.equal(w.site(), null, 'a new `remove` is the owner\'s last word');
      assert.match(w.sent.at(-1).text, /Removed/);
    });
  });

  it('`remove` found done, WhatsApp away: from then on only the message is owed (git away does not hold it up, a listing published again is not removed)', async () => {
    for (const between of [(w) => { w.gitAway = true; }, (w) => w.publishAgain()]) {
      await world(async (w) => {
        w.type(`remove ${ID}`);
        w.push = async () => { w.land(); await forever(); };
        const first = await w.boot();
        await first.tick(GROUP);
        await waitFor(() => w.site() === null);
        deadLock(w);
        w.away = true;
        const next = await w.boot();
        next.replayPendingJobs();
        await next.idle();
        assert.equal(w.job('CMD1').status, 'pending');
        w.away = false;
        between(w);
        const site = w.site();
        assert.equal(await later(next, w), 'done');
        assert.equal(w.sent.length, 1);
        assert.match(w.sent[0].text, /it is removed/);
        assert.equal(w.pushes.length, 1);
        assert.deepEqual(w.site(), site);
      });
    }
  });

  for (const [text, told] of [[`hero ${ID} 3`, /I restarted while I was publishing/], [`remove ${ID}`, /it is removed/]]) {
    it(`\`${text}\` cut in its push, a commit that is not the intake's in the clone: no result is said before the change is out`, async () => {
      await world(async (w) => {
        w.type(text);
        w.push = forever;
        const first = await w.boot();
        await first.tick(GROUP);
        await waitFor(() => w.pushes.length);
        deadLock(w);
        w.foreign = true;
        const next = await w.boot();
        next.replayPendingJobs();
        await next.idle();
        assert.deepEqual(w.sent.map((s) => s.text), [msg.commandWaits(text)], 'only that it waits');
        w.sent.length = 0;
        assert.equal(w.job('CMD1').status, 'pending');
        w.foreign = false;
        assert.equal(await later(next, w), 'done');
        assert.equal(w.sent.length, 1);
        assert.match(w.sent[0].text, told);
        assert.equal(w.pushes.length, 1);
      });
    });
  }

  it('a commit that is not the intake\'s in the clone does not stop a new command', async () => {
    await world(async (w) => {
      w.foreign = true;
      w.type(`hide ${ID}`);
      const d = await w.boot();
      await d.tick(GROUP);
      await d.idle();
      assert.equal(w.pushes.length, 1);
      assert.match(w.sent[0].text, /Hidden from the site/);
    });
  });

  it('`remove` of an id that is not there: told so, nothing pushed, no brochure forgotten', async () => {
    await world(async (w) => {
      createState(w.cfg.statePath).recordPublished(HASH, { id: ID, slug: SLUG, url: 'https://bona.invalid/' });
      w.type('remove BONA-W001');
      const d = await w.boot();
      await d.tick(GROUP);
      await d.idle();
      assert.deepEqual(w.sent, [{ text: msg.notFound('BONA-W001'), status: 'pending' }]);
      assert.equal(w.pushes.length, 0);
      assert.equal(w.job('CMD1').status, 'done');
      assert.ok(createState(w.cfg.statePath).publishedFor(HASH));
    });
  });

  it('`remove` forgets its brochure at the push, not after the reply', async () => {
    await world(async (w) => {
      createState(w.cfg.statePath).recordPublished('sha-of-its-brochure', { id: ID, slug: SLUG, url: 'https://bona.invalid/' });
      w.type(`remove ${ID}`);
      const d = await w.boot();
      const atReply = [];
      const push = w.sent.push.bind(w.sent);
      w.sent.push = (s) => { atReply.push(createState(w.cfg.statePath).publishedFor('sha-of-its-brochure')); return push(s); };
      await d.tick(GROUP);
      await d.idle();
      assert.deepEqual(atReply, [null]);
    });
  });

  it('`retry`: the retry job and the end of the command are one write, and a restart replays that job only', async () => {
    await world(async (w) => {
      const pdfPath = path.join(w.cfg.data, 'a.pdf');
      fs.writeFileSync(pdfPath, '%PDF-1.4 test');
      const s = createState(w.cfg.statePath);
      s.raw.lastPdf = { messageId: 'PDF1', jid: GROUP.id, pdfPath, caption: '', fileName: 'a.pdf' };
      s.save();
      w.type('retry');
      w.process = forever;
      const writes = [];
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => { rename(from, to); if (to === w.cfg.statePath) writes.push(JSON.parse(fs.readFileSync(to, 'utf8')).jobs); };
      try {
        const d = await w.boot();
        await d.tick(GROUP);
        await waitFor(() => w.sent.some((x) => /Retrying/.test(x.text)));
      } finally { fs.renameSync = rename; }
      const retries = (jobs) => Object.keys(jobs).filter((id) => id.includes('-retry-'));
      const withRetry = writes.filter((jobs) => retries(jobs).length);
      assert.ok(withRetry.length);
      assert.ok(withRetry.every((jobs) => jobs.CMD1.status === 'done'), 'no saved state holds both as open');

      const next = await w.boot();
      next.replayPendingJobs();
      assert.equal(next.queue.length, 0);
      assert.equal(retries(createState(w.cfg.statePath).raw.jobs).length, 1, 'no second pipeline run');
    });
  });

  it('a command that threw is told once and closed, whatever the error: a late replay could undo a newer command', async () => {
    await world(async (w) => {
      w.type(`price ${ID} SAR 1,250,000`);
      w.push = async () => { throw new Error('claude -p failed: usage limit reached'); };
      const d = await w.boot();
      await d.tick(GROUP);
      await d.idle();
      assert.equal(w.job('CMD1').status, 'failed');
      assert.equal(w.job('CMD1').retryAt, null);
      assert.deepEqual(w.sent, [{ text: msg.failed(), status: 'failed' }]);
      assert.equal(w.listing().price.amount, 1000000, 'the clone is clean');
      assert.deepEqual((await w.boot()).state.pendingJobs(), []);
    });
  });

  it('commands that only answer are closed too, and chat text makes no job', async () => {
    await world(async (w) => {
      w.say('CHAT1', { conversation: 'good morning' });
      w.type('help');
      const d = await w.boot();
      await d.tick(GROUP);
      await d.idle();
      assert.equal(w.job('CMD1').status, 'done');
      assert.equal(w.job('CHAT1'), null);
      assert.equal(d.state.hasSeen('CHAT1'), true);
    });
  });

  it('paused on the dashboard: a replayed command waits, and runs when intake is on again', async () => {
    await world(async (w) => {
      createState(w.cfg.statePath).addJob({ id: 'CMD1', jid: GROUP.id, kind: 'command', text: `sold ${ID}` });
      w.command = 'CMD1';
      w.on = false;
      const d = await w.boot();
      d.replayPendingJobs();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(d.queue.length, 1);
      assert.equal(w.job('CMD1').status, 'pending');
      assert.deepEqual([w.pushes.length, w.sent.length], [0, 0]);
      w.on = true;
      d.drain(); // main() does this on its next turn
      await d.idle();
      assert.equal(w.listing().status, 'sold');
      assert.equal(w.job('CMD1').status, 'done');
    });
  });

  it('a command is no brochure: a clip sent beside one does not wait on it, and a new one does not wake it', async () => {
    await world(async (w) => {
      w.say('CLIP1', { videoMessage: { mimetype: 'video/mp4', fileLength: 4096 } });
      w.type('status');
      const d = await w.boot();
      await d.tick(GROUP);
      await d.idle();
      assert.equal(w.job('CLIP1').status, 'pending');
      assert.equal(w.job('CLIP1').waitingFor, null, 'parked for a brochure that may still come');
      w.type('help', 'CMD2');
      await d.tick(GROUP);
      await d.idle();
      d.requeueWaitingVideos();
      assert.deepEqual(d.events.filter((e) => e.event === 'video.requeue'), []);
    });
  });

  // ---- CL6: the push of the `remove` had landed, and the listing was put back on main by hand before the bot could look
  it('a cut `remove` that was done, and undone by hand while git was away: the listing stays, the group is asked', async () => {
    await world(async (w) => {
      createState(w.cfg.statePath).recordPublished(HASH, { id: ID, slug: SLUG, url: 'https://bona.invalid/' });
      w.type(`remove ${ID}`);
      w.push = async () => { w.land(); await forever(); };
      const first = await w.boot();
      await first.tick(GROUP);
      await waitFor(() => w.site() === null);
      deadLock(w);
      Object.assign(w, { push: async () => {}, gitAway: true, removesBefore: 1 });
      const next = await w.boot();
      next.replayPendingJobs();
      await next.idle();
      assert.equal(w.job('CMD1').status, 'pending');

      w.publishAgain(); // a revert on main
      w.gitAway = false;
      assert.equal(await later(next, w), 'done');
      stays(w);
      w.say('CMD2', { conversation: `remove ${ID}` });
      await next.tick(GROUP);
      await next.idle();
      assert.equal(w.site(), null, 'a new `remove` is done');
    });
  });

  // ---- CL7: a kept command says that it waits, and the same `hero` sent again is not a second change
  const WAITS = [
    `⏳ \`hero ${ID} 3\` has to wait: I cannot check the listing yet. It is not lost: I will answer here. Please do not send it again.`,
    `⏳ الأمر \`hero ${ID} 3\` ينتظر: لا أستطيع التحقق من العقار بعد. لم يُفقد الأمر: سأرد هنا. من فضلك لا ترسله مرة أخرى.`,
  ].join('\n');
  const heroCut = async (w, how = {}) => {
    w.type(`hero ${ID} 3`);
    w.push = forever;
    const first = await w.boot();
    await first.tick(GROUP);
    await waitFor(() => w.pushes.length);
    deadLock(w);
    Object.assign(w, { push: async () => {}, gitAway: true }, how);
    const next = await w.boot();
    next.replayPendingJobs();
    await next.idle();
    return next;
  };

  it('a cut command that waits for git says so once, in both languages', async () => {
    await world(async (w) => {
      const next = await heroCut(w);
      assert.deepEqual(w.sent, [{ text: WAITS, status: 'pending' }]);
      assert.equal(await later(next, w), 'pending');
      assert.equal(w.sent.length, 1, 'once');
      w.gitAway = false;
      assert.equal(await later(next, w), 'done');
      assert.equal(w.sent.length, 2);
      assert.match(w.sent[1].text, /it may already be done/);
    });
  });

  it('...also when WhatsApp was away the first time; and not when only its answer is owed', async () => {
    await world(async (w) => {
      const next = await heroCut(w, { away: true });
      assert.deepEqual(w.sent, []);
      w.away = false;
      await later(next, w);
      assert.deepEqual(w.sent.map((s) => s.text), [WAITS]);
    });
    await world(async (w) => {
      const next = await heroCut(w, { away: true, gitAway: false });
      w.away = false;
      await later(next, w);
      assert.equal(w.sent.length, 1);
      assert.match(w.sent[0].text, /it may already be done/);
    });
  });

  it('WhatsApp drops only the answer: no "I cannot check it" about a command that was checked', async () => {
    await world(async (w) => {
      w.type(`hero ${ID} 3`);
      w.push = forever;
      const first = await w.boot();
      await first.tick(GROUP);
      await waitFor(() => w.pushes.length);
      deadLock(w);
      w.drop = 1;
      const next = await w.boot();
      next.replayPendingJobs();
      await next.idle();
      assert.deepEqual(w.sent, []);
      await later(next, w);
      assert.equal(w.sent.length, 1);
      assert.match(w.sent[0].text, /it may already be done/);
    });
  });

  it('the same `hero` sent again while the answer of the first is owed: it gets that answer', async () => {
    await world(async (w) => {
      const next = await heroCut(w, { away: true, gitAway: false });
      w.away = false;
      w.say('CMD2', { conversation: `hero ${ID} 3` });
      await next.tick(GROUP);
      await next.idle();
      assert.equal(w.pushes.length, 1);
      assert.match(w.sent[0].text, /it may already be done/);
    });
  });

  it('the same `hero` sent again while the first one waits: one change, and both are answered', async () => {
    await world(async (w) => {
      const next = await heroCut(w);
      w.gitAway = false; // git is back, but the first one is tried again only later
      w.say('CMD2', { conversation: `hero ${ID} ٣` });
      await next.tick(GROUP);
      await next.idle();
      assert.equal(w.pushes.length, 1, 'the second one pushes nothing');
      assert.deepEqual(w.sent.map((s) => s.text), [WAITS, WAITS]);
      assert.equal(w.job('CMD2').status, 'done');
      assert.equal(await later(next, w), 'done');
      assert.equal(w.site().images[0].alt, 'photo 3');
      assert.match(w.sent.at(-1).text, /it may already be done/);

      w.say('CMD3', { conversation: `hero ${ID} 3` }); // sent after the answer: a new wish
      w.chat[0].messageTimestamp = Math.floor(Date.now() / 1000) + 2;
      await next.tick(GROUP);
      await next.idle();
      assert.equal(w.pushes.length, 2);
      assert.equal(w.site().images[0].alt, 'photo 2');
    });
  });

  it('the same `hero` was waiting in the queue when the first was cut: it repeats the answer of the first', async () => {
    await world(async (w) => {
      w.type(`hero ${ID} 3`);
      w.say('CMD2', { conversation: `hero ${ID} 3` });
      w.push = forever;
      const first = await w.boot();
      await first.tick(GROUP);
      await waitFor(() => w.pushes.length);
      deadLock(w);
      w.push = async () => {};
      const next = await w.boot();
      next.replayPendingJobs();
      await next.idle();
      assert.equal(w.pushes.length, 1);
      assert.equal(w.site().images[0].alt, 'photo 3');
      assert.equal(w.sent.length, 2);
      assert.equal(w.sent[0].text, w.sent[1].text);
      assert.match(w.sent[0].text, /it may already be done/);
    });
  });

  // bona.u20.race.3: `hero` names a photo by its place, and the first run moves the photos.
  it('the same `hero` sent twice before the first was answered is done once; a different one, or one after a failed one, runs', async () => {
    const run = (texts, check, prepare = () => {}) => world(async (w) => {
      texts.forEach((text, i) => w.say(`CMD${i + 1}`, { conversation: text }));
      prepare(w);
      const d = await w.boot();
      await d.tick(GROUP);
      await d.idle();
      check(w, w.sent.map((s) => s.text));
    });
    await run([`hero ${ID} 3`, `hero ${ID} 3`], (w, sent) => {
      assert.equal(w.pushes.length, 1);
      assert.equal(order(w), '312');
      assert.equal(sent.length, 2, 'both are answered');
      assert.match(sent[0], /Cover is now photo 3/);
      assert.equal(sent[1], sent[0]);
    });
    await run([`hero ${ID} 3`, `hero ${ID} 2`], (w) => assert.equal(w.pushes.length, 2));
    await run([`hero ${ID} 3`, `hero ${ID} 2`, `hero ${ID} 3`], (w) => assert.equal(w.pushes.length, 3));
    await run([`hero ${ID} 3`, `hero ${ID} 3`], (w, sent) => {
      assert.equal(sent[0], msg.failed());
      assert.equal(w.pushes.length, 2);
      assert.equal(order(w), '312');
    }, (w) => { w.push = async () => { w.push = async () => {}; throw new Error('git push failed'); }; });
    await run([`hero ${ID} 3`, `hero ${ID} 2`, `hero ${ID} 3`], (w, sent) => {
      assert.equal(sent[1], msg.failed());
      assert.equal(w.pushes.length, 2, 'the failed one in between moved nothing: the third is still a repeat');
      assert.equal(order(w), '312');
    }, (w) => { w.push = async () => { w.push = async () => { throw new Error('git push failed'); }; }; });
    await run([`hero ${ID} 3`], (w) => assert.equal(w.pushes.length, 1, 'the one of another listing is no first one'), (w) => {
      const s = createState(w.cfg.statePath);
      s.addJob({ id: 'CMD0', jid: GROUP.id, kind: 'command', text: 'hero BONA-W001 3', ts: Math.floor(Date.now() / 1000) - 90 });
      s.updateJob('CMD0', { pushStartedAt: new Date().toISOString() });
    });
  });

  // ---- C4b: more than one page of messages came in while the bot was off
  /** The bot knew the chat up to here, and was then off. */
  const knownChat = async (w) => {
    w.say('OLD1', { conversation: 'good morning' });
    const d = await w.boot();
    await d.tick(GROUP);
    await d.idle();
    w.reads.length = 0;
  };
  const chatter = (w, n, tag = 'CHAT') => { for (let i = 0; i < n; i += 1) w.say(`${tag}${i}`, { conversation: 'ok' }); };

  it('a command under 70 later messages, all sent while the bot was off, is done, and the next poll reads one page again', async () => {
    await world(async (w) => {
      await knownChat(w);
      w.type(`price ${ID} SAR 1,250,000`);
      chatter(w, 70);
      const d = await w.boot();
      await d.tick(GROUP);
      await d.idle();
      assert.equal(w.site().price.amount, 1250000);
      assert.equal(w.job('CMD1').status, 'done');
      assert.deepEqual(w.reads, [1, 2, 3], 'back to the first message it knows');
      w.reads.length = 0;
      await d.tick(GROUP);
      assert.deepEqual(w.reads, [1]);
      assert.equal(w.pushes.length, 1);
    });
  });

  it('a chat that is new from its first message on is read to its end', async () => {
    await world(async (w) => {
      w.type(`price ${ID} SAR 1,250,000`);
      chatter(w, 40);
      const d = await w.boot();
      await d.tick(GROUP);
      await d.idle();
      assert.equal(w.site().price.amount, 1250000);
      assert.deepEqual(w.reads, [1, 2]);
    });
  });

  it('page 2 cannot be read: nothing is taken as seen, and the next poll does all of it', async () => {
    await world(async (w) => {
      await knownChat(w);
      w.type(`hide ${ID}`);
      chatter(w, 40);
      w.unreadableFrom = 2;
      const d = await w.boot();
      await assert.rejects(d.tick(GROUP), /fetch failed/);
      assert.equal(d.state.hasSeen('CHAT39'), false);
      w.unreadableFrom = null;
      await d.tick(GROUP);
      await d.idle();
      assert.equal(w.site().hidden, true);
    });
  });

  it('a message that comes in between two pages moves the others down: no command runs twice', async () => {
    await world(async (w) => {
      await knownChat(w);
      chatter(w, 10, 'A');
      w.type(`price ${ID} SAR 1,250,000`);
      chatter(w, 29, 'B'); // the command is the last one of page 1 ...
      w.betweenPages = async () => { w.betweenPages = async () => {}; w.say('NEW1', { conversation: 'one more' }); }; // ... then the first of page 2
      const d = await w.boot();
      await d.tick(GROUP);
      await d.idle();
      assert.deepEqual(d.events.filter((e) => e.event === 'queue.push').map((e) => e.id), ['CMD1']);
      assert.equal(w.pushes.length, 1);
      await d.tick(GROUP);
      assert.equal(d.state.hasSeen('NEW1'), true);
    });
  });

  // The rule of PR 270 for a `remove` that is read late: it does not undo what was sent for that listing after it.
  const LATE = [
    `⚠️ I was off when you sent \`remove ${ID}\`, and you sent something newer for this listing after it. So I did not remove it. Send the command again if you still want that.`,
    `⚠️ كنت متوقفًا عندما أرسلت \`remove ${ID}\`، ثم أرسلت شيئًا أحدث لهذا العقار، لذلك لم أحذفه. أرسل الأمر مرة أخرى إذا كنت لا تزال تريد حذفه.`,
  ].join('\n');
  /** Everything after OLD1 was sent `min` minutes ago. */
  const sentLongAgo = (w, min) => { for (const m of w.chat) if (m.key.id !== 'OLD1') m.messageTimestamp -= min * 60; };

  for (const between of [0, 45]) {
    it(`a \`remove\` read late with ${between} messages and a newer command after it: the listing stays, the group is told, the newer one is done`, async () => {
      await world(async (w) => {
        await knownChat(w);
        w.type(`remove ${ID}`);
        chatter(w, between);
        w.say('CMD2', { conversation: `price ${ID} SAR 1,250,000` });
        sentLongAgo(w, 60);
        const d = await w.boot();
        await d.tick(GROUP);
        await d.idle();
        assert.ok(w.site(), 'still on the site');
        assert.deepEqual(w.pushes.map((p) => p.message), [`intake: price (${ID})`]);
        assert.equal(w.sent[0].text, LATE);
        assert.equal(w.job('CMD1').status, 'done');
        assert.equal(w.site().price.amount, 1250000);
      });
    });

    it(`a \`remove\` read late with ${between} messages and nothing newer for the listing after it is done`, async () => {
      await world(async (w) => {
        await knownChat(w);
        w.type(`remove ${ID}`);
        chatter(w, between);
        w.say('CMD2', { conversation: 'price BONA-W001 SAR 1,250,000' });
        sentLongAgo(w, 60);
        const d = await w.boot();
        await d.tick(GROUP);
        await d.idle();
        assert.equal(w.site(), null);
        assert.match(w.sent[0].text, /Removed/);
      });
    });
  }

  it('the same `remove` sent again because no answer came: done once, and nothing says that it was not', async () => {
    for (const [between, newer] of [[0, []], [1, []], [1, [`sold ${ID}`]]]) {
      await world(async (w) => {
        await knownChat(w);
        w.type(`remove ${ID}`);
        for (const text of newer) w.say('CMD2', { conversation: text });
        w.say('CMD3', { conversation: `remove ${ID}` });
        sentLongAgo(w, 60);
        w.chat[0].messageTimestamp = w.chat.at(-1).messageTimestamp + between + 1;
        const d = await w.boot();
        await d.tick(GROUP);
        await d.idle();
        assert.equal(w.site(), null, 'the last word is `remove`');
        assert.equal(told(w).filter((t) => /Removed/.test(t)).length, 1);
        assert.equal(told(w).filter((t) => t === LATE).length, newer.length, 'said only when something else came in between');
      });
    }
  });

  it('off, then started in a pause of the dashboard: on resume everything is done, in the order it was sent', async () => {
    await world(async (w) => {
      await knownChat(w);
      w.type(`price ${ID} SAR 1,200,000`);
      w.say('CMD2', { conversation: `hide ${ID}` });
      sentLongAgo(w, 60);
      chatter(w, 35); // in the pause
      w.say('CMD3', { conversation: `price ${ID} SAR 1,300,000` });
      const d = await w.boot();
      await d.tick(GROUP);
      await d.idle();
      assert.equal(w.site().price.amount, 1300000);
      assert.equal(w.site().hidden, true);
      assert.deepEqual(w.pushes.map((p) => p.message), [`intake: price (${ID})`, `intake: hide (${ID})`, `intake: price (${ID})`]);
    });
  });
});
