// PR-3b: approved videos go out on Instagram as Reels (daily-publish.mjs → videoDaily('instagram')):
// a REELS container, ONE resumable upload of a 1080-wide copy of the approved MP4, a wait until
// FINISHED, then the `intent` row and media_publish. Fixed dates and fixtures only: no network (the
// Graph API and rupload are fakes), no ffmpeg (the copy and ffprobe are fakes), nothing from today.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ACCOUNT } from '../social/lib/property-daily.mjs';
import { sha256 } from '../social/lib/video-script.mjs';
import { DEFAULT_GRAPH_VERSION, createGraph } from '../social/lib/graph.mjs';
import { videoDaily, assertVideoSettled, videoJournal } from '../social/video-publish.mjs';
import { heartbeatFor } from '../social/lib/heartbeat.mjs';
import { IG_REEL_WIDTH, ffmpegArgs, igReelFile } from '../social/lib/ig-reel-copy.mjs';
import { ONE, TWO, approveFixture, repoFixture, scratchRoot } from './video-fixture.mjs';
import { REPO_ROOT } from '../social/lib/repo-root.mjs';

const SCRATCH = scratchRoot('ig-reel-test');
test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
const at = (date, hhmm) => new Date(`${date}T${hhmm}:00+03:00`); // Riyadh wall clock
const MON = '2026-12-14', WED = '2026-12-16';
const quiet = () => {};
const rows = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x)) : []);
const AUTO = { video: { autoPublish: ['facebook', 'tiktok', 'instagram'] } };
const withFixture = async (opts, fn) => { const fx = repoFixture(SCRATCH, opts); try { return await fn(fx); } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); } };
const TOKEN = 'EAAfixtureTokenNotReal0000000000';
const ENV = fx => ({ ...fx.env, META_ACCESS_TOKEN: TOKEN, IG_BUSINESS_ID: ACCOUNT.instagram, FB_PAGE_ID: ACCOUNT.facebook });
const V = process.env.GRAPH_VERSION || DEFAULT_GRAPH_VERSION;

/**
 * A fake Instagram Graph API + rupload. Each step can be replaced: `create`, `upload`, `status` (called per
 * poll with the poll number), `publish`, `quota`. `onPublish` sees the journal at the moment media_publish is sent.
 */
function igFake({ create = async () => Response.json({ id: 'cont-1' }), upload = async () => Response.json({ success: true, message: 'Upload successful.' }),
  status = async () => Response.json({ status_code: 'FINISHED', status: 'Finished' }), publish = async () => Response.json({ id: 'igm-1' }),
  quota = 3, onPublish = null } = {}) {
  const calls = [];
  let polls = 0;
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url), method = opts.method ?? 'GET';
    const params = method === 'GET' ? u.searchParams : (opts.body instanceof URLSearchParams ? opts.body : null);
    calls.push({ method, host: u.host, path: u.pathname, url: String(url), params, headers: opts.headers ?? {}, body: opts.body });
    if (u.host === 'rupload.facebook.com') return upload(opts, u);
    if (u.pathname === `/${V}/${ACCOUNT.instagram}` && method === 'GET') return Response.json({ id: ACCOUNT.instagram, username: 'bonarealestatesa' });
    if (u.pathname === `/${V}/${ACCOUNT.instagram}/content_publishing_limit`) return Response.json({ data: [{ quota_usage: quota, config: { quota_total: 100, quota_duration: 86400 } }] });
    if (u.pathname === `/${V}/${ACCOUNT.instagram}/media` && method === 'POST') return create(params);
    if (u.pathname === `/${V}/${ACCOUNT.instagram}/media_publish` && method === 'POST') { onPublish?.(); return publish(params); }
    if (u.pathname === `/${V}/cont-1` && method === 'GET') return status(++polls);
    if (u.pathname === `/${V}/igm-1` && method === 'GET') return Response.json({ permalink: 'https://www.instagram.com/reel/FIXTURE/' });
    throw new Error(`unexpected request ${method} ${u.host}${u.pathname}`);
  };
  const steps = () => calls.map(c => `${c.method} ${c.host === 'rupload.facebook.com' ? 'rupload' : c.path.replace(`/${V}/`, '').replace(ACCOUNT.instagram, 'IG')}${c.params?.get?.('fields') ? `?${c.params.get('fields')}` : ''}`);
  return { calls, fetchImpl, steps, posts: () => calls.filter(c => c.method === 'POST') };
}
/** A fake 1080-wide copy: its own bytes under <data>/video/ig/, so the test can tell them from the approved MP4. */
function copyFake(log = []) {
  return (mp4, sha, { dataDir }) => {
    log.push({ mp4, sha });
    const dir = path.join(dataDir, 'video', 'ig');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${sha}-1080.mp4`), bytes = Buffer.from(`1080 copy of ${sha}`);
    fs.writeFileSync(file, bytes);
    return { file, sha256: sha256(bytes), bytes: bytes.length, made: true, width: 1080, height: 1920 };
  };
}
const igOpts = (fx, when, g, extra = {}) => ({ now: when, clock: () => when, root: fx.root, env: ENV(fx), fetchImpl: g.fetchImpl, legacyTimersDisabled: () => true,
  log: quiet, reelFileImpl: copyFake(), graphOptions: { sleep: async () => {} }, ...extra });
const FLOW = ['GET IG?id,username,name,followers_count,follows_count,media_count,profile_picture_url,website', 'GET IG/content_publishing_limit?quota_usage,config',
  'GET IG/content_publishing_limit?quota_usage,config', 'POST IG/media', 'POST rupload', 'GET cont-1?status_code,status', 'POST IG/media_publish', 'GET igm-1?permalink'];

test('Instagram: the oldest approved video goes out as a Reel: container, one upload of the 1080 copy, FINISHED, intent, media_publish', async () => {
  await withFixture(AUTO, async fx => {
    const two = approveFixture(fx, TWO, { reviewedAt: '2026-12-09T08:00:00Z' });   // older: first
    const one = approveFixture(fx, ONE, { reviewedAt: '2026-12-10T08:00:00Z' });
    let journalAtPublish = null;
    const g = igFake({ onPublish: () => { journalAtPublish = rows(videoJournal(fx.data)).map(x => x.status); } });
    const copies = [];
    const r = await videoDaily('instagram', igOpts(fx, at(MON, '20:30'), g, { reelFileImpl: copyFake(copies) }));
    assert.equal(r.status, 'published');
    assert.deepEqual(g.steps(), FLOW);
    assert.deepEqual(journalAtPublish, ['intent'], 'the intent row is written after FINISHED, right before media_publish');
    assert.deepEqual(copies, [{ mp4: two.mp4, sha: two.sha }], 'the copy is made from the approved MP4');
    // The container: a Reel with the approved caption (the same text Facebook posts), shared to the feed.
    const create = g.posts()[0].params;
    assert.equal(create.get('media_type'), 'REELS');
    assert.equal(create.get('upload_type'), 'resumable');
    assert.equal(create.get('share_to_feed'), 'true');
    assert.equal(create.get('is_ai_generated'), 'true', "Meta's AI label: every approved video has an AI voice");
    assert.equal(create.get('caption'), [two.caption.ar, two.caption.en, two.caption.hashtags.join(' ')].join('\n\n'));
    assert.equal(create.get('video_url'), null, 'no public URL: the bytes are uploaded');
    // The upload: the copy's bytes, the token only in the Authorization header.
    const up = g.posts()[1];
    assert.equal(up.url, `https://rupload.facebook.com/ig-api-upload/${V}/cont-1`);
    assert.equal(up.headers.Authorization, `OAuth ${TOKEN}`);
    assert.equal(up.headers.offset, '0');
    const copyBytes = fs.readFileSync(path.join(fx.data, 'video', 'ig', `${two.sha}-1080.mp4`));
    assert.equal(up.headers.file_size, String(copyBytes.length));
    assert.equal(sha256(Buffer.from(up.body)), sha256(copyBytes), 'the uploaded bytes are the Instagram copy');
    assert.equal(g.posts()[2].params.get('creation_id'), 'cont-1');
    // The journal: intent then published, both naming the approved MP4, the copy and the container.
    const j = rows(videoJournal(fx.data));
    assert.deepEqual(j.map(x => x.status), ['intent', 'published']);
    for (const x of j) assert.deepEqual([x.channel, x.date, x.id, x.kind, x.itemId, x.mp4Sha256, x.igCopySha256, x.containerId],
      ['instagram', MON, `bona-video-ig-${MON}`, 'video', TWO.id, two.sha, sha256(copyBytes), 'cont-1']);
    assert.deepEqual([j[1].igMediaId, j[1].permalink], ['igm-1', 'https://www.instagram.com/reel/FIXTURE/']);
    assert.equal(fs.existsSync(path.join(fx.data, 'fb', 'published.jsonl')), false, 'Facebook untouched');
    assert.equal(fs.existsSync(path.join(fx.data, 'daily', '.video-instagram.lock')), false, 'lock released');
    // Same day again: already published, no request. Next video day: the other one.
    const again = igFake();
    assert.equal((await videoDaily('instagram', igOpts(fx, at(MON, '20:45'), again))).status, 'already-published');
    assert.deepEqual(again.calls, []);
    const wed = igFake(), wedCopies = [];
    assert.equal((await videoDaily('instagram', igOpts(fx, at(WED, '20:30'), wed, { reelFileImpl: copyFake(wedCopies) }))).status, 'published');
    assert.deepEqual(wedCopies.map(c => c.sha), [one.sha]);
    assert.deepEqual(rows(videoJournal(fx.data)).filter(x => x.status === 'published').map(x => x.itemId), [TWO.id, ONE.id]);
  });
});

test('Instagram: a hand-posted video (a published settle line) is never posted again', async () => {
  await withFixture(AUTO, async fx => {
    approveFixture(fx, ONE);
    fs.mkdirSync(path.join(fx.data, 'daily'), { recursive: true });
    fs.writeFileSync(videoJournal(fx.data), JSON.stringify({ channel: 'instagram', date: '2026-12-12', id: 'bona-video-ig-2026-12-12', kind: 'video', itemId: ONE.id,
      status: 'published', igMediaId: '1', manual: true, at: '2026-12-12T17:33:16Z' }) + '\n');
    const g = igFake();
    const r = await videoDaily('instagram', igOpts(fx, at(MON, '20:30'), g));
    assert.equal(r.status, 'skipped-no-approved-video');
    assert.deepEqual(g.posts(), []);
  });
});

test('Instagram: a failure before media_publish makes nothing visible, records nothing, and the next run retries', async () => {
  const cases = [
    ['quota used up', { quota: 100 }, /publishing quota is used up/],
    ['container refused', { create: async () => new Response(JSON.stringify({ error: { message: 'Invalid parameter', code: 100 } }), { status: 400 }) }, /reel not published .*POST \/IG/],
    ['upload refused', { upload: async () => new Response(JSON.stringify({ debug_info: { type: 'ProcessingFailedError', message: 'Request processing failed' } }), { status: 500 }) }, /rupload/],
    ['upload network', { upload: async () => { throw new TypeError('fetch failed: socket hang up'); } }, /rupload .*network error/],
    ['container ERROR', { status: async () => Response.json({ status_code: 'ERROR', status: 'Error: unsupported video' }) }, /reel cont-1 ERROR/],
    ['still processing', { status: async () => Response.json({ status_code: 'IN_PROGRESS', status: 'In progress' }) }, /did not finish processing/],
  ];
  for (const [label, fake, why] of cases) {
    await withFixture(AUTO, async fx => {
      approveFixture(fx, ONE);
      const g = igFake(fake);
      const err = await videoDaily('instagram', igOpts(fx, at(MON, '20:30'), g)).then(() => null, e => e);
      assert.ok(err && !err.uncertain, `${label}: an ordinary failure`);
      assert.match(err.message.replace(ACCOUNT.instagram, 'IG'), why, label);
      assert.doesNotMatch(err.message, /EAAfixture/, `${label}: no token in the error`);
      assert.ok(!g.steps().includes('POST IG/media_publish'), `${label}: media_publish never sent`);
      assert.deepEqual(rows(videoJournal(fx.data)), [], `${label}: nothing recorded`);
      assert.doesNotThrow(() => assertVideoSettled('instagram', { env: fx.env }));
      const next = igFake();
      assert.equal((await videoDaily('instagram', igOpts(fx, at(MON, '20:45'), next))).status, 'published', `${label}: the next run posts it`);
    });
  }
});

test('Instagram: an error on the AI label stops the post with a clear "down"; it is never posted without the label', async () => {
  await withFixture(AUTO, async fx => {
    approveFixture(fx, ONE);
    const g = igFake({ create: async () => new Response(JSON.stringify({ error: { message: '(#100) Param is_ai_generated must be a boolean', type: 'OAuthException', code: 100 } }), { status: 400 }) });
    const err = await videoDaily('instagram', igOpts(fx, at(MON, '22:45'), g)).then(() => null, e => e);
    const beat = heartbeatFor({ error: err, uncertain: Boolean(err?.uncertain), now: at(MON, '22:45') });
    assert.equal(beat?.status, 'down');
    assert.match(beat.msg, /is_ai_generated/, 'the alert names the field');
    assert.deepEqual(g.posts().map(c => c.params.get('is_ai_generated')), ['true'], 'one container request, with the label, and nothing after it');
    assert.deepEqual(rows(videoJournal(fx.data)), [], 'nothing recorded: the next run retries');
  });
});

test('Instagram: a media_publish failure is uncertain, names the container, and blocks the channel until a human settles it', async () => {
  for (const [label, publish] of [['network reset', async () => { throw new TypeError('fetch failed: socket hang up'); }],
    ['HTTP 500', async () => new Response(JSON.stringify({ error: { message: 'An unknown error occurred', code: 1 } }), { status: 500 })]]) {
    await withFixture(AUTO, async fx => {
      approveFixture(fx, ONE);
      const err = await videoDaily('instagram', igOpts(fx, at(MON, '20:30'), igFake({ publish }))).then(() => null, e => e);
      assert.ok(err?.uncertain, `${label}: uncertain`);
      assert.match(err.message, /unconfirmed .*recorded uncertain with container cont-1/);
      assert.doesNotMatch(err.message, /EAAfixture/, 'no token in the error');
      const j = rows(videoJournal(fx.data));
      assert.deepEqual(j.map(x => [x.status, x.containerId]), [['intent', 'cont-1'], ['uncertain', 'cont-1']], label);
      for (const when of [at(MON, '20:45'), at(WED, '20:30')]) {
        const next = igFake();
        await assert.rejects(videoDaily('instagram', igOpts(fx, when, next)), e => e.uncertain && /remains uncertain/.test(e.message));
        assert.deepEqual(next.calls, []);
      }
      assert.throws(() => assertVideoSettled('instagram', { env: fx.env }), e => e.uncertain === true);
      assert.doesNotThrow(() => assertVideoSettled('facebook', { env: fx.env }), 'Facebook is not blocked');
    });
  }
});

test('Instagram: the slot, the approved MP4 and the caption are checked again right before the intent', async () => {
  // Past 23:00 by the time the container is ready: no post, nothing recorded, the container stays unpublished.
  await withFixture(AUTO, async fx => {
    approveFixture(fx, ONE);
    const g = igFake();
    const r = await videoDaily('instagram', igOpts(fx, at(MON, '22:58'), g, { clock: () => at(MON, '23:00') }));
    assert.equal(r.status, 'not-due');
    assert.ok(!g.steps().includes('POST IG/media_publish'));
    assert.deepEqual(rows(videoJournal(fx.data)), []);
  });
  // The approved MP4 changes while the container processes: refused before the intent.
  await withFixture(AUTO, async fx => {
    const one = approveFixture(fx, ONE);
    const g = igFake({ status: async () => { fs.writeFileSync(one.mp4, 'tampered'); return Response.json({ status_code: 'FINISHED' }); } });
    const err = await videoDaily('instagram', igOpts(fx, at(MON, '20:30'), g)).then(() => null, e => e);
    assert.ok(err && !err.uncertain);
    assert.match(err.message, /reel not published .*(changed during preflight|mp4)/i);
    assert.ok(!g.steps().includes('POST IG/media_publish'));
    assert.deepEqual(rows(videoJournal(fx.data)), []);
  });
});

test('the settlement templates in docs/video-publishing.md settle an uncertain Instagram video, and a live one is never posted again', async () => {
  const doc = fs.readFileSync(path.join(REPO_ROOT, 'docs/video-publishing.md'), 'utf8');
  const start = doc.indexOf('### Settling an uncertain Instagram video');
  assert.ok(start > 0);
  const section = doc.slice(start, doc.indexOf('\n### ', start + 1));
  const templates = [...section.matchAll(/`(\{"channel":[^`]*\})`/g)].map(m => JSON.parse(m[1]));
  assert.deepEqual(templates.map(t => [t.channel, t.status]), [['instagram', 'published'], ['instagram', 'confirmed-not-published']]);
  for (const t of templates) {
    await withFixture(AUTO, async fx => {
      approveFixture(fx, ONE);
      await assert.rejects(videoDaily('instagram', igOpts(fx, at(MON, '20:30'), igFake({ publish: async () => { throw new TypeError('fetch failed'); } }))), e => e.uncertain);
      const filled = JSON.parse(JSON.stringify(t).replaceAll('YYYY-MM-DD', MON).replaceAll('v-…', ONE.id).replaceAll('"…"', '"2026-12-15T08:00:00Z"'));
      fs.appendFileSync(videoJournal(fx.data), JSON.stringify(filled) + '\n');
      assert.doesNotThrow(() => assertVideoSettled('instagram', { env: fx.env }), t.status);
      const g = igFake();
      const r = await videoDaily('instagram', igOpts(fx, at(WED, '20:30'), g));
      if (t.status === 'published') { assert.equal(r.status, 'skipped-no-approved-video'); assert.deepEqual(g.posts(), [], 'never twice'); }
      else assert.equal(r.status, 'published');
    });
  }
});

test('Instagram: a dry run is read-only (identity and quota reads only, no copy, nothing written)', async () => {
  await withFixture(AUTO, async fx => {
    approveFixture(fx, ONE);
    const g = igFake(), copies = [];
    const r = await videoDaily('instagram', igOpts(fx, at(MON, '20:30'), g, { dry: true, reelFileImpl: copyFake(copies) }));
    assert.equal(r.status, 'ready');
    assert.deepEqual(g.posts(), []);
    assert.deepEqual(copies, []);
    assert.equal(fs.existsSync(path.join(fx.data, 'daily')), false, 'nothing written');
  });
});

test('Instagram: a channel left out of autoPublish still posts nothing (video-manual)', async () => {
  await withFixture({}, async fx => {
    approveFixture(fx, ONE);
    const g = igFake();
    assert.deepEqual(await videoDaily('instagram', igOpts(fx, at(MON, '20:30'), g)), { status: 'video-manual' });
    assert.deepEqual(g.calls, []);
  });
});

test('graph.publishReel(): a dry run shows the upload with the token masked', async () => {
  const lines = [];
  const g = createGraph({ token: TOKEN, igId: ACCOUNT.instagram, dryRun: true, log: s => lines.push(s), progress: () => {}, sleep: async () => {} });
  const r = await g.publishReel({ bytes: Buffer.from('x'.repeat(10)), caption: 'c' });
  assert.ok(r.mediaId);
  const text = lines.join('\n');
  assert.match(text, /rupload\.facebook\.com\/ig-api-upload\/.*Authorization: OAuth <token>; 10 bytes/);
  assert.doesNotMatch(text, /EAAfixture/);
  await assert.rejects(g.publishReel({ bytes: Buffer.alloc(0), caption: 'c' }), /no video bytes/);
});

// ------------------------------------------------------------------ lib/ig-reel-copy.mjs
/** A fake ffprobe/ffmpeg: `sizes` maps a file name pattern to its probe answer; ffmpeg writes `out` bytes. */
function toolsFake({ source = { width: 2160, height: 3840, seconds: 29.04 }, copy = { width: 1080, height: 1920, seconds: 29.04 }, ffmpegFails = false } = {}) {
  const runs = [];
  const spawn = (cmd, args) => {
    runs.push({ cmd, args });
    if (cmd === 'ffprobe') {
      const file = args.at(-1), p = /-1080\.mp4$/.test(file) ? copy : source;
      return { status: 0, stdout: JSON.stringify({ streams: [{ width: p.width, height: p.height }], format: { duration: String(p.seconds) } }), stderr: '' };
    }
    if (cmd === 'ffmpeg') {
      if (ffmpegFails) { fs.writeFileSync(args.at(-1), 'partial'); return { status: 1, stdout: '', stderr: 'Conversion failed!' }; }
      fs.writeFileSync(args.at(-1), `encoded ${args[args.indexOf('-i') + 1]}`);
      return { status: 0, stdout: '', stderr: '' };
    }
    throw new Error(`unexpected ${cmd}`);
  };
  return { spawn, runs, ffmpegRuns: () => runs.filter(r => r.cmd === 'ffmpeg') };
}

test('igReelFile(): a 4K master gets one checked 1080x1920 copy, kept and reused by its SHA-256; a small MP4 is used as it is', () => {
  const dir = path.join(SCRATCH, 'copy');
  fs.mkdirSync(dir, { recursive: true });
  try {
    const mp4 = path.join(dir, 'master.mp4');
    fs.writeFileSync(mp4, 'master bytes');
    const sha = sha256(fs.readFileSync(mp4));
    const t = toolsFake();
    const a = igReelFile(mp4, sha, { dataDir: dir, spawn: t.spawn });
    assert.equal(a.made, true);
    assert.equal(a.file, path.join(dir, 'video', 'ig', `${sha}-${IG_REEL_WIDTH}.mp4`));
    assert.deepEqual([a.width, a.height], [1080, 1920]);
    assert.equal(a.sha256, sha256(fs.readFileSync(a.file)));
    const args = t.ffmpegRuns()[0].args;
    assert.ok(args.includes('scale=1080:1920:flags=lanczos'));
    assert.deepEqual(args, ffmpegArgs(mp4, args.at(-1), 1920));
    assert.deepEqual(fs.readdirSync(path.dirname(a.file)).filter(f => f.includes('.part-')), [], 'no partial file left');
    // Second run: reused, no ffmpeg.
    const b = igReelFile(mp4, sha, { dataDir: dir, spawn: t.spawn });
    assert.equal(b.made, false);
    assert.equal(t.ffmpegRuns().length, 1);
    // A copy that changed on disk is rebuilt.
    fs.writeFileSync(a.file, 'damaged');
    assert.equal(igReelFile(mp4, sha, { dataDir: dir, spawn: t.spawn }).made, true);
    assert.equal(t.ffmpegRuns().length, 2);
    // A master already 1080 wide is posted as it is.
    const small = toolsFake({ source: { width: 1080, height: 1920, seconds: 20 } });
    const c = igReelFile(mp4, sha, { dataDir: path.join(dir, 'other'), spawn: small.spawn });
    assert.deepEqual([c.file, c.sha256, c.made], [mp4, sha, false]);
    assert.equal(small.ffmpegRuns().length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('igReelFile(): a failed encode or a copy of the wrong size or length throws and leaves no usable copy', () => {
  const dir = path.join(SCRATCH, 'copy-bad');
  fs.mkdirSync(dir, { recursive: true });
  try {
    const mp4 = path.join(dir, 'master.mp4');
    fs.writeFileSync(mp4, 'master bytes');
    const sha = sha256(fs.readFileSync(mp4));
    assert.throws(() => igReelFile(mp4, sha, { dataDir: dir, spawn: toolsFake({ ffmpegFails: true }).spawn }), /ffmpeg could not make the Instagram copy/);
    assert.deepEqual(fs.existsSync(path.join(dir, 'video', 'ig')) ? fs.readdirSync(path.join(dir, 'video', 'ig')) : [], [], 'nothing left behind');
    assert.throws(() => igReelFile(mp4, sha, { dataDir: dir, spawn: toolsFake({ copy: { width: 1080, height: 1920, seconds: 12 } }).spawn }), /failed its check/);
    assert.throws(() => igReelFile(mp4, sha, { dataDir: dir, spawn: toolsFake({ copy: { width: 2160, height: 3840, seconds: 29.04 } }).spawn }), /failed its check/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ PR 192 review round 1
test('r1: media_publish answered without a media id is uncertain, never published', async () => {
  await withFixture(AUTO, async fx => {
    approveFixture(fx, ONE);
    const g = igFake({ publish: async () => Response.json({}) });
    await assert.rejects(videoDaily('instagram', igOpts(fx, at(MON, '20:30'), g)), e => e.uncertain && !String(e.message).includes(TOKEN));
    const j = rows(videoJournal(fx.data));
    assert.deepEqual(j.map(x => x.status), ['intent', 'uncertain']);
    assert.equal(j[1].containerId, 'cont-1');
    assert.throws(() => assertVideoSettled('instagram', { env: ENV(fx) }));
  });
});

test('r1: post_instagram switched OFF during the upload stops the post before the intent row', async () => {
  await withFixture(AUTO, async fx => {
    approveFixture(fx, ONE);
    const sw = path.join(fx.data, 'switches');
    const g = igFake({ upload: async () => { fs.mkdirSync(sw, { recursive: true }); fs.writeFileSync(path.join(sw, 'post_instagram'), '0'); return Response.json({ success: true }); } });
    const r = await videoDaily('instagram', igOpts(fx, at(MON, '20:30'), g));
    assert.equal(r.status, 'paused');
    assert.deepEqual(rows(videoJournal(fx.data)).filter(x => x.channel === 'instagram').map(x => x.status), [], 'nothing recorded');
    assert.ok(!g.steps().includes('POST IG/media_publish'));
    // Back ON: the next run posts it.
    fs.writeFileSync(path.join(sw, 'post_instagram'), '1');
    const r2 = await videoDaily('instagram', igOpts(fx, at(MON, '20:45'), igFake()));
    assert.equal(r2.status, 'published');
  });
});

test('r1: an upload error that echoes the token never carries it', async () => {
  await withFixture(AUTO, async fx => {
    approveFixture(fx, ONE);
    const g = igFake({ upload: async () => Response.json({ debug_info: { message: `invalid OAuth ${TOKEN}` } }, { status: 400 }) });
    await assert.rejects(videoDaily('instagram', igOpts(fx, at(MON, '20:30'), g)), e => !String(e.message).includes(TOKEN) && !String(e.stack).includes(TOKEN) && !e.uncertain);
    assert.deepEqual(rows(videoJournal(fx.data)).filter(x => x.channel === 'instagram'), []);
    const net = igFake({ upload: async () => { throw new TypeError(`socket closed (${TOKEN})`); } });
    await assert.rejects(createGraph({ token: TOKEN, igId: ACCOUNT.instagram, fetch: net.fetchImpl, log: quiet, progress: quiet }).uploadReel('cont-1', Buffer.from('x')),
      e => e.network && !String(e.message).includes(TOKEN));
  });
});

test('r1: the run refreshes its lock while it waits, so the 30 min stale rule never takes over a working run', async () => {
  await withFixture(AUTO, async fx => {
    approveFixture(fx, ONE);
    const lock = path.join(fx.data, 'daily', '.video-instagram.lock'), old = new Date('2026-01-01T00:00:00Z');
    let refreshed = null;
    const g = igFake({ status: async n => {
      if (n === 1) { fs.utimesSync(lock, old, old); return Response.json({ status_code: 'IN_PROGRESS' }); }
      refreshed = fs.statSync(lock).mtimeMs > old.getTime();
      return Response.json({ status_code: 'FINISHED' });
    } });
    const r = await videoDaily('instagram', igOpts(fx, at(MON, '20:30'), g));
    assert.equal(r.status, 'published');
    assert.equal(refreshed, true);
  });
});

test('r1: the encode caps its threads (memory) and the copy has a 5 min limit', () => {
  const a = ffmpegArgs('in.mp4', 'out.mp4', 1920);
  assert.deepEqual(a.slice(a.indexOf('-threads'), a.indexOf('-threads') + 4), ['-threads', '2', '-i', 'in.mp4'], 'decode threads before the input');
  assert.equal(a[a.lastIndexOf('-threads') + 1], '4', 'encode threads');
  assert.ok(a.lastIndexOf('-threads') > a.indexOf('-c:v'));
});

test('d1: the token is scrubbed before the 300-character cut, so no piece of it reaches the error', async () => {
  const long = `${'x'.repeat(285)}${TOKEN}`; // 285 + 32 token characters: a cut at 300 first would leave the token's first 15
  const net = igFake({ upload: async () => Response.json({ debug_info: { message: long } }, { status: 400 }) });
  await assert.rejects(createGraph({ token: TOKEN, igId: ACCOUNT.instagram, fetch: net.fetchImpl, log: quiet, progress: quiet }).uploadReel('cont-1', Buffer.from('x')),
    e => !String(e.message).includes('EAAfi') && String(e.message).endsWith('<token>'));
});

test('d2: the processing deadline is absolute: slow status requests count against it, not only the sleeps', async () => {
  let clock = 0, reads = 0;
  const g = createGraph({ token: TOKEN, igId: ACCOUNT.instagram, now: () => clock, sleep: async () => {}, log: quiet, progress: quiet,
    fetch: async () => { reads++; clock += 5 * 60_000; return Response.json({ status_code: 'IN_PROGRESS' }); } });
  // 60 polls of 10 s = 10 min allowed: two 5-minute reads use it all, so 60 polls never happen.
  await assert.rejects(g.waitForContainer('cont-1', 'reel', { pollMs: 10_000, polls: 60 }), e => e.timeout && /within 10 minutes/.test(e.message));
  assert.equal(reads, 2);
});
