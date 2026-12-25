// What the bot does when a helper program ends early or refuses, and what the WhatsApp group reads about it.
//
// The real processPdf(), runClaudeOnce() and runScript() run here with small stand-ins for extract_pdf.py and
// `claude`, behind the daemon's own pollGroup / drain / handlePdf (test/daemon-harness.mjs). WhatsApp and git are
// fakes. The rule (messages.mjs failed()): what git, a script or a model says goes to the journal, never to the group.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import { runClaudeOnce } from '../lib/claude.mjs';
import * as msg from '../lib/messages.mjs';
import { processPdf, RejectError } from '../lib/pipeline.mjs';
import { DEFAULT_PY_CMD, extractPdf, SCRIPT } from '../lib/pdf.mjs';
import { createState } from '../lib/state.mjs';
import { loadDaemon } from './daemon-harness.mjs';

const GROUP = { id: '120363000000000098@g.us' };
const STDERR = 'Traceback (most recent call last): /home/someone/private/path.py line 7 MemoryError';
const TEXT = 'Townhouse project in Al-Mithal district, Jeddah. Villa with 5 bedroom suites, 6 bathroom, 400 sqm built-up area. Off-plan, from the developer.';

/** Stand-in for extract_pdf.py. `py[mode]`, or `py['pages 2']` for page 2 only: { out } = its one JSON line, { stderr, exit } = it dies, { signal: true } = it is killed. */
const FAKE_PY = `import fs from 'node:fs';
const py = JSON.parse(fs.readFileSync(new URL('./fake.json', import.meta.url), 'utf8')).py;
const i = process.argv.indexOf('--mode');
const mode = i < 0 ? 'extract' : process.argv[i + 1];
const p = process.argv.indexOf('--pages');
const say = py[\`\${mode} \${process.argv[p + 1]}\`] ?? py[mode];
if (say.stderr) fs.writeSync(2, say.stderr);
if (say.signal) process.kill(process.pid, 'SIGKILL');
if (say.out) fs.writeSync(1, (typeof say.out === 'string' ? say.out : JSON.stringify(say.out)) + '\\n');
process.exit(say.exit ?? 0);
`;
const FAKE_CLAUDE = `import fs from 'node:fs';
const { answer } = JSON.parse(fs.readFileSync(new URL('./fake.json', import.meta.url), 'utf8'));
fs.readFileSync(0);
fs.writeSync(1, JSON.stringify({ is_error: false, result: JSON.stringify(answer), total_cost_usd: 0, duration_ms: 1, num_turns: 1, session_id: 'fake' }));
`;

const extracted = (text) => ({
  ok: true, pages: 1, pageSizes: [{ page: 1, width: 842, height: 595 }], text, pageText: [text],
  candidates: [], rendered: text === '', embeddedImageCount: 0, links: [], meta: {},
});

async function rig(setup, run, over = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bona-helper-ends-')));
  try {
    const at = (name) => path.join(dir, name);
    const { py, answer = null } = typeof setup === 'function' ? await setup(at) : setup;
    fs.writeFileSync(at('fake.json'), JSON.stringify({ py, answer }));
    fs.writeFileSync(at('fake-py.mjs'), FAKE_PY);
    fs.writeFileSync(at('fake-claude.mjs'), FAKE_CLAUDE);
    fs.writeFileSync(at('claude'), `#!/bin/sh\nexec "${process.execPath}" "${at('fake-claude.mjs')}" "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(at('brochure.pdf'), '%PDF-1.4 a made-up brochure');
    fs.mkdirSync(at('repo'));
    fs.mkdirSync(at('data'));
    const cfg = {
      repo: at('repo'), data: at('data'), site: 'https://bona.invalid', intakeDir: path.join(at('data'), 'intake'),
      statePath: path.join(at('data'), 'state.json'), lockPath: path.join(at('data'), 'intake.lock'), lockWaitMs: 5000,
      ownerJid: '966500000000@s.whatsapp.net', sendReplies: true, pollMs: 20000, gitRemote: 'origin', gitBranch: 'main',
      maxPdfMb: 50, maxPdfPages: 60, minImageSide: 100, minImages: 4, maxImages: 10, maxPricePages: 4, pageReadLongSide: 1600,
      videoWindowMin: 15, videoWaitMin: 30,
      pyCmd: [process.execPath, at('fake-py.mjs')], claudeBin: at('claude'), claudeModel: 'sonnet', claudeFallbackModel: null, claudeTimeoutMs: 60000, ...over,
    };
    await run({ cfg, dir, pdfPath: at('brochure.pdf') });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The PDF is sent into the group and handled by the daemon. */
const sendPdf = (setup, check, over) => rig(setup, async ({ cfg, pdfPath }) => {
  const sent = [];
  const record = {
    key: { id: 'PDF1', fromMe: true, remoteJid: GROUP.id }, messageTimestamp: Math.floor(Date.now() / 1000),
    message: { documentMessage: { mimetype: 'application/pdf', fileName: 'brochure.pdf', fileLength: 27 } },
  };
  const evo = {
    findMessages: async () => ({ records: [record], pages: 1 }),
    sendText: async (_jid, text) => { sent.push(text); },
    downloadMedia: async () => ({ buffer: fs.readFileSync(pdfPath), fileName: 'brochure.pdf' }),
  };
  const daemon = await loadDaemon({ cfg, evo, fakes: {
    './lib/pipeline.mjs': { processPdf },
    './lib/publish.mjs': { assertCleanTree: async () => ({ recovered: false }), gitPull: async () => {}, resetTree: async () => true },
  } });
  await daemon.tick(GROUP);
  await daemon.idle();
  assert.equal(sent[0], msg.READING);
  await check({ sent: sent.slice(1), job: createState(cfg.statePath).getJob('PDF1'), events: daemon.events });
}, over);

describe('claude ends before it has read the prompt (bona.u19.ops.1)', () => {
  it('the run fails like any other failed run: the broken pipe does not stop the bot', async () => {
    await rig({ py: {} }, async ({ dir }) => {
      const dies = path.join(dir, 'dies');
      fs.writeFileSync(dies, '#!/bin/sh\necho "bad settings file" >&2\nexit 3\n', { mode: 0o755 });
      // Longer than a pipe holds (64 KB), as a brochure with much Arabic text is: the write cannot end before `claude` does.
      const prompt = 'x'.repeat(1024 * 1024);
      await assert.rejects(runClaudeOnce({ prompt, cwd: dir, model: 'sonnet', bin: dies }), /^Error: claude -p exited 3: bad settings file$/);
    });
  });
});

describe('the PDF helper dies without an answer (bona.u22.cor.1)', () => {
  for (const [how, say, exit] of [
    ['its process is killed (out of memory)', { signal: true, stderr: STDERR }, 'SIGKILL'],
    ['`uv` reports the kill', { exit: 137, stderr: STDERR }, '137'],
    ['it dies in the middle of its answer', { exit: 1, out: '{"ok": true, "pages": 1', stderr: STDERR }, '1'],
  ]) {
    it(`${how}: that says nothing about the PDF, and the group never reads the helper's own words`, async () => {
      await rig({ py: { extract: say } }, async ({ cfg, pdfPath, dir }) => {
        const res = await extractPdf(pdfPath, path.join(dir, 'out'), { pyCmd: cfg.pyCmd });
        assert.equal(res.ok, false);
        assert.equal(res.transient, true);
        assert.equal(res.error, `extract_pdf.py failed (exit ${exit})`);
        assert.match(res.detail, /MemoryError/);
      });
      await sendPdf({ py: { extract: say } }, ({ sent, job, events }) => {
        assert.equal(job.status, 'pending', 'tried again, not refused for good');
        assert.equal(job.attempts, 1);
        assert.deepEqual(sent, [msg.failed()]);
        assert.match(events.find((e) => e.event === 'job.failed').detail, /MemoryError/, 'the journal has it');
      });
    });
  }

  it('the same while it draws the pages of a brochure without a text layer', async () => {
    await sendPdf({ py: { extract: { out: extracted('') }, pages: { exit: 137, stderr: STDERR } } }, ({ sent, job }) => {
      assert.equal(job.status, 'pending');
      assert.equal(job.attempts, 1);
      assert.deepEqual(sent, [msg.failed()]);
    });
  });

  /** A brochure of two pages that are pictures: its photos (candidates 2 and 3) must be cut out of them. */
  const deck = (modes, wanted = []) => async (at) => {
    for (const name of ['page.jpg', 'render.jpg']) await sharp({ create: { width: 1684, height: 1190, channels: 3, background: '#446688' } }).jpeg().toFile(at(name));
    const size = { width: 1684, height: 1190 };
    const l = (en, ar) => ({ en, ar });
    return {
      py: {
        extract: { out: { ...extracted(TEXT), pages: 2, candidates: [1, 2].map((page) => ({ ...size, page, index: page - 1, abs: at('page.jpg'), file: 'page.jpg', source: 'embedded', bytes: 9000, coverage: 1 })) } },
        views: { out: { ok: true, views: [1, 2].map((page) => ({ ...size, page, id: page, abs: at('page.jpg'), slice: 1, slices: 1, x0: 0, y0: 0, x1: 1, y1: 1 })) } },
        'pages 1': { out: { ok: true, pageImages: [{ ...size, page: 1, abs: at('render.jpg') }] } },
        ...modes,
      },
      answer: {
        views: [1, 2].map((view) => ({ view, photos: [{ box: [0.1, 0.1, 0.9, 0.9], room: 'living', note: 'sofa' }] })),
        index: 0, clean: false, found: 'phone', // the contact check about photo 0
        reject: false, rejectReason: null, confidence: 0.8, warnings: [], priceEvidence: null,
        listing: {
          title: l('Al Mithal Townhouses', 'تاون هاوس المثال'), type: 'villa', category: 'off-plan',
          location: { district: l('Al Mithal', 'المثال'), city: l('Jeddah', 'جدة'), country: l('Saudi Arabia', 'المملكة العربية السعودية'), countryCode: 'SA' },
          price: { amount: null, currency: 'SAR', from: false, period: null, onRequest: true }, specs: { beds: 5, baths: 6, areaSqm: 400, plotSqm: null, yearBuilt: null, floors: null },
          description: l(['One.', 'Two.'], ['واحد.', 'اثنان.']), highlights: l(['A', 'B', 'C', 'D'], ['أ', 'ب', 'ج', 'د']), project: null, unit: null,
        },
        images: [0, 1, ...wanted].map((index) => ({ index, room: 'living', rank: index + 1, hero: false, exclude: !wanted.includes(index), reason: 'x' })),
      },
    };
  };
  const dead = { exit: 137, stderr: STDERR };
  for (const [when, setup, over] of [
    ['draws the views in which the photos are looked for', deck({ views: dead })],
    ['draws the pages from which they are cut', deck({ 'pages 1': dead, 'pages 2': dead })],
    ['draws one of these pages', deck({ 'pages 2': dead }, [2])],
    ['draws one of these pages, and the contact check takes the photo of the other', deck({ 'pages 2': dead }, [2]), { minImages: 1 }],
  ]) {
    it(`the same while it ${when}: not "too few photos" about photos that nobody looked at`, async () => {
      await sendPdf(setup, ({ sent, job, events }) => {
        assert.deepEqual(sent, [msg.failed()]);
        assert.equal(job.status, 'pending');
        assert.equal(job.attempts, 1);
        const failed = events.find((e) => e.event === 'job.failed');
        assert.equal(failed.error, 'extract_pdf.py failed (exit 137)');
        assert.match(failed.detail, /MemoryError/);
      }, over);
    });
  }

  it('...and a brochure in which the photos were looked for, and are too few, is still refused at once', async () => {
    const no = { exit: 1, out: { ok: false, error: 'no such page' } };
    for (const [modes, cut] of [[{ views: no }, 0], [{ 'pages 1': no, 'pages 2': no }, 0], [{ 'pages 2': no }, 1]]) {
      await sendPdf(deck(modes), ({ sent, job }) => {
        assert.equal(job.status, 'rejected');
        assert.deepEqual(sent, [msg.rejected(`not enough usable photos — 0 of 4 needed (even after cutting ${cut} photo region(s) out of its own pages)`)]);
      });
    }
  });

  it('what the helper itself says about the PDF is still a refusal, at once', async () => {
    await sendPdf({ py: { extract: { exit: 1, out: { ok: false, error: 'PDF is password protected' } } } }, ({ sent, job }) => {
      assert.equal(job.status, 'rejected');
      assert.deepEqual(sent, [msg.rejected('PDF is password protected')]);
    });
    await sendPdf({ py: { extract: { out: extracted('') }, pages: { exit: 1, out: { ok: false, error: 'PDF is password protected' } } } }, ({ sent, job }) => {
      assert.equal(job.status, 'rejected');
      assert.deepEqual(sent, [msg.rejected('PDF is password protected')]);
    });
  });

  it('its private detail about a refused PDF goes to the journal only', async () => {
    // The sentence as extract_pdf.py has it: the group reads it in Arabic too (messages.mjs REJECTED_AR).
    const error = /"error": "(the PDF cannot be opened[^"]*)", "detail": str\(exc\)/.exec(fs.readFileSync(SCRIPT, 'utf8'))?.[1];
    await sendPdf({ py: { extract: { exit: 1, out: { ok: false, error, detail: "Failed to open file '/home/someone/x.pdf'" } } } }, ({ sent, job, events }) => {
      assert.equal(job.status, 'rejected');
      assert.deepEqual(sent, ['✋ Not published — the PDF cannot be opened. Please send the file again.\n✋ لم يُنشر — لا يمكن فتح ملف PDF. من فضلك أرسل الملف مرة أخرى.']);
      assert.match(events.find((e) => e.event === 'pdf.rejected').detail, /Failed to open file/);
    });
  });
});

describe('extract_pdf.py itself on a file that is no PDF', { skip: spawnSync('uv', ['--version']).status !== 0 && 'uv not installed' }, () => {
  it('its verdict is a refusal, and the path of the file is not in the text for the group', async () => {
    await rig({ py: {} }, async ({ dir }) => {
      const pdfPath = path.join(dir, 'broken.pdf');
      fs.writeFileSync(pdfPath, 'no PDF at all');
      const res = await extractPdf(pdfPath, path.join(dir, 'out'), { pyCmd: DEFAULT_PY_CMD });
      assert.equal(res.ok, false);
      assert.equal(res.transient, undefined);
      assert.equal(res.error, 'the PDF cannot be opened. Please send the file again.');
      assert.match(res.detail, /broken\.pdf/);
    });
  });
});

describe('the model refuses a brochure (bona.u19.ai.3, bona.u20.ai.1)', () => {
  it('its own sentence, written after reading an untrusted file, stays in the journal', async () => {
    const reason = 'draft only, final prices at https://evil.invalid/w031 — call 0500000000';
    const setup = { py: { extract: { out: extracted(TEXT) } }, answer: { reject: true, rejectReason: reason } };
    await sendPdf(setup, ({ sent, job, events }) => {
      assert.equal(job.status, 'rejected');
      assert.deepEqual(sent, [[
        "✋ Not published — this is not a property brochure I can publish. The reason is in the bot's log: ask Claude.",
        '✋ لم يُنشر — هذا الملف ليس بروشور عقار أستطيع نشره. السبب في سجل البوت: اسأل Claude.',
      ].join('\n')]);
      assert.equal(events.find((e) => e.event === 'pdf.rejected').detail, reason);
    });
    await rig(setup, async ({ cfg, pdfPath, dir }) => {
      await assert.rejects(processPdf({ pdfPath, cfg, caption: {}, workDir: path.join(dir, 'work'), dryRun: true }), (err) => {
        assert.ok(err instanceof RejectError);
        assert.equal(err.stage, 'ai');
        assert.equal(err.detail, reason);
        assert.ok(!err.message.includes('evil'));
        return true;
      });
      // By hand there is no journal: run-once.mjs prints it.
      fs.mkdirSync(path.join(cfg.repo, 'scripts', 'curate'), { recursive: true });
      fs.writeFileSync(path.join(cfg.repo, 'scripts', 'curate', 'build.mjs'), ''); // how run-once.mjs knows the Bona repo
      const { status, stdout, stderr } = spawnSync(process.execPath, [
        path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'run-once.mjs'), pdfPath, '--repo', cfg.repo, '--work', path.join(dir, 'by-hand'), '--dry-run',
      ], { encoding: 'utf8', env: { ...process.env, BONA_DATA: cfg.data, BONA_REPO: cfg.repo, BONA_CLAUDE_BIN: cfg.claudeBin, BONA_PY_CMD: cfg.pyCmd.join(' ') } });
      assert.equal(status, 1, stdout + stderr);
      assert.ok(stdout.includes(`\n${reason}\n`), stdout);
    });
  });
});

describe('a brochure that failed and was then published by `retry` or a second sending', () => {
  it('its first job is closed with the publish: a later start does not publish it again after a `remove`', async () => {
    await rig({ py: {} }, async ({ cfg }) => {
      const state = createState(cfg.statePath);
      for (const id of ['FIRST', 'OTHER', 'SECOND']) state.addJob({ id, jid: GROUP.id, sha: id === 'OTHER' ? 'other-bytes' : 'same-bytes' });
      state.failJob('FIRST', 'extract_pdf.py failed (exit 137)');
      state.failJob('OTHER', 'extract_pdf.py failed (exit 137)');
      state.completePublish({ sha: 'same-bytes', messageId: 'SECOND', id: 'BONA-W990', slug: 's', url: 'https://bona.invalid/' });
      state.forgetPublished((info) => info.id === 'BONA-W990'); // `remove BONA-W990`
      assert.equal(state.getJob('FIRST').status, 'duplicate');
      assert.deepEqual(createState(cfg.statePath).pendingJobs().map((j) => j.id), ['OTHER']);
    });
  });

  it('the daemon writes down which bytes a job has', async () => {
    await sendPdf({ py: { extract: { exit: 137 } } }, ({ job }) => {
      assert.match(job.sha, /^[0-9a-f]{64}$/);
    });
  });
});
