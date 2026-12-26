// PR-3a: approved voiced videos go out automatically on Facebook (a Page Reel with Meta's AI label, from daily-publish.mjs)
// and TikTok (browser upload, browser-publish.mjs) on the video days (Mon, Wed, Sat; owner 2026-12-08).
// PR-3b: Instagram too, as a Reel (Graph REELS container + resumable upload, from daily-publish.mjs). Fixed dates and fixtures only: no network (Graph and the browser
// are fakes), no listing data, nothing that depends on today's register. New file on purpose:
// video.test.mjs is changed by other open PRs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../social/lib/daily-pack.mjs';
import { ACCOUNT, WEEKDAYS, policyRules, isPostingDay, riyadhDayName } from '../social/lib/property-daily.mjs';
import { composeCaption, loadPolicy, sha256 } from '../social/lib/video-script.mjs';
import { APPROVED_DIR, approvedDirFor, fileSha256, loadApprovals } from '../social/lib/video-approval.mjs';
import { VIDEO_CONFIRM_MS, checkVideo, isVideoDay, loadVideoRules, publishedVideos, videoLane, videoRules } from '../social/lib/video-daily.mjs';
import { dataDir } from '../social/lib/ledger.mjs';
import { videoDaily, assertVideoSettled, videoJournal } from '../social/video-publish.mjs';
import { heartbeatFor, DAILY_LAST_RUN } from '../social/lib/heartbeat.mjs';
import { CHANNELS, TIKTOK_CORE_TAGS, ledgerPath, lockPath, readLedger, tiktokVideoCaption } from '../social/lib/browser-daily.mjs';
import { run, browserBeat } from '../social/browser-publish.mjs';
import { COMMITTED_POLICY, ONE, TWO, approveFixture, fixtureScript, repoFixture, scratchRoot } from './video-fixture.mjs';

const SCRATCH = scratchRoot('video-publish-test');
test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
const at = (date, hhmm) => new Date(`${date}T${hhmm}:00+03:00`); // Riyadh wall clock
const SUN = '2026-12-13', MON = '2026-12-14', WED = '2026-12-16', FRI = '2026-12-18', SAT = '2026-12-19';
const quiet = () => {};
const rows = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x)) : []);
const withFixture = async (opts, fn) => { const fx = repoFixture(SCRATCH, opts); try { return await fn(fx); } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); } };

// ------------------------------------------------------------------ the committed policies
test('the committed video days and property days do not overlap; Facebook, TikTok and Instagram post videos automatically', () => {
  const video = loadVideoRules(ROOT);
  assert.ok(video, 'marketing/video/policy.json exists');
  const property = policyRules(JSON.parse(fs.readFileSync(path.join(ROOT, 'marketing/daily/property-policy.json'), 'utf8')), at(SUN, '20:30'));
  assert.deepEqual(video.days.filter(d => property.days.includes(d)).map(d => WEEKDAYS[d]), [], 'no weekday is both a video day and a property day');
  for (const c of video.autoPublish) assert.ok(['facebook', 'tiktok', 'instagram'].includes(c), c);
  assert.ok(video.autoPublish.includes('instagram'), 'PR-3b: Instagram posts videos automatically');
  assert.match(String(COMMITTED_POLICY.daysNote), /^Owner \d{4}-\d{2}-\d{2}: /);
});

test('videoRules(): days, channels, autoPublish and kinds are checked; no autoPublish key means nothing automatic', () => {
  const base = { days: ['mon', 'wed', 'sat'], channels: ['instagram', 'facebook', 'tiktok'], kinds: ['buyer-answer'] };
  const r = videoRules({ ...base, autoPublish: ['tiktok', 'facebook'] });
  assert.deepEqual([...r.days], [1, 3, 6]);
  assert.deepEqual([...r.autoPublish], ['tiktok', 'facebook']);
  assert.deepEqual([...videoRules(base).autoPublish], [], 'absent: nothing automatic');
  for (const days of [[], ['monday'], ['mon', 'mon'], null, 'mon']) assert.throws(() => videoRules({ ...base, days }), /Invalid days in the video policy/, JSON.stringify(days));
  assert.deepEqual([...videoRules({ ...base, autoPublish: ['instagram'] }).autoPublish], ['instagram'], 'PR-3b: Instagram may post automatically');
  for (const autoPublish of [['linkedin'], ['facebook', 'facebook'], null, 'facebook']) assert.throws(() => videoRules({ ...base, autoPublish }), /Invalid autoPublish/, JSON.stringify(autoPublish));
  assert.throws(() => videoRules({ ...base, channels: ['instagram'], autoPublish: ['facebook'] }), /Invalid autoPublish/, 'an automatic channel must be one of its channels');
  assert.throws(() => videoRules({ ...base, kinds: ['walkthrough'] }), /Invalid kinds/);
  // The Riyadh weekday rule of the property days: Monday starts at 21:00Z on Sunday.
  assert.equal(isVideoDay(r, new Date('2026-12-13T20:59:59Z')), false);
  assert.equal(isVideoDay(r, new Date('2026-12-13T21:00:00Z')), true);
});

test('videoLane(): auto on a video day for an autoPublish channel, manual for a listed one, null otherwise or without a policy', async () => {
  await withFixture({ video: { autoPublish: ['facebook', 'tiktok'] } }, fx => {
    assert.equal(videoLane('facebook', at(MON, '20:30'), fx.root), 'auto');
    assert.equal(videoLane('tiktok', at(WED, '21:45'), fx.root), 'auto');
    assert.equal(videoLane('instagram', at(SAT, '20:30'), fx.root), 'manual');
    assert.equal(videoLane('linkedin', at(MON, '09:30'), fx.root), null);
    for (const d of [SUN, FRI]) assert.equal(videoLane('facebook', at(d, '20:30'), fx.root), null, d);
    fs.rmSync(path.join(fx.root, 'marketing/video/policy.json'));
    assert.equal(videoLane('facebook', at(MON, '20:30'), fx.root), null, 'no video policy: no video days');
  });
});

// ------------------------------------------------------------------ Facebook (videoDaily)
const ENV = fx => ({ ...fx.env, META_ACCESS_TOKEN: 'EAAfixtureTokenNotReal0000000000', FB_PAGE_ID: ACCOUNT.facebook });
const REEL_EDGE = `/v27.0/${ACCOUNT.facebook}/video_reels`;
/**
 * A fake Graph API: the identity and Page-token reads, and the three calls of a Page Reel. `start`, `upload`
 * (rupload.facebook.com) and `finish` decide the answers; only the finish call makes the Reel visible.
 */
function graphFake({ start = async () => Response.json({ video_id: 'fbv-1', upload_url: 'https://rupload.facebook.com/video-upload/fbv-1' }),
  upload = async () => Response.json({ success: true }), finish = async () => Response.json({ success: true }), onIdentity = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url), method = opts.method ?? 'GET';
    calls.push({ method, path: u.pathname, fields: u.searchParams.get('fields'), body: opts.body, auth: opts.headers?.Authorization, headers: opts.headers });
    if (u.host === 'rupload.facebook.com' && method === 'POST') return upload(opts, u);
    if (u.pathname === '/v23.0/me') { onIdentity?.(); return Response.json({ id: 'system-user', name: 'bona-poster' }); }
    if (u.pathname === `/v23.0/${ACCOUNT.facebook}` && u.searchParams.get('fields') === 'id,name,access_token') return Response.json({ id: ACCOUNT.facebook, name: 'Bona Real Estate', access_token: 'PAGE-TOKEN' });
    if (u.pathname === `/v23.0/${ACCOUNT.facebook}`) return Response.json({ id: ACCOUNT.facebook, name: 'Bona Real Estate', link: 'https://www.facebook.com/bona', fan_count: 0, is_published: true });
    if (u.pathname === REEL_EDGE && method === 'POST') return opts.body.get('upload_phase') === 'start' ? start(opts) : finish(opts);
    throw new Error(`unexpected request ${method} ${u.pathname}`);
  };
  const posts = () => calls.filter(c => c.method === 'POST');
  return { calls, fetchImpl, posts, finishes: () => posts().filter(c => c.path === REEL_EDGE && c.body.get('upload_phase') === 'finish') };
}
const fbOpts = (fx, when, g, extra = {}) => ({ now: when, clock: () => when, root: fx.root, env: ENV(fx), fetchImpl: g.fetchImpl, legacyTimersDisabled: () => true, log: quiet, ...extra });

test('Facebook: the oldest approved video goes out as a Page Reel with the AI label, the approved caption and the exact approved bytes', async () => {
  await withFixture({}, async fx => {
    const two = approveFixture(fx, TWO, { reviewedAt: '2026-12-09T08:00:00Z' });   // older: first
    const one = approveFixture(fx, ONE, { reviewedAt: '2026-12-10T08:00:00Z' });
    const g = graphFake();
    const r = await videoDaily('facebook', fbOpts(fx, at(MON, '20:30'), g));
    assert.equal(r.status, 'published');
    const journal = rows(videoJournal(fx.data));
    assert.deepEqual(journal.map(x => x.status), ['intent', 'published']);
    for (const x of journal) assert.deepEqual([x.channel, x.date, x.id, x.kind, x.itemId, x.mp4Sha256], ['facebook', MON, `bona-video-fb-${MON}`, 'video', TWO.id, two.sha]);
    assert.equal(journal[1].fbVideoId, 'fbv-1');
    const ledger = rows(path.join(fx.data, 'fb/published.jsonl'));
    assert.equal(ledger.length, 1);
    assert.deepEqual([ledger[0].kind, ledger[0].itemId, ledger[0].status, ledger[0].fbVideoId], ['video', TWO.id, 'published', 'fbv-1']);
    // Identity first (me, Page token, Page info), the Page token again, then the Reel: start, ONE upload, finish, all with the Page token.
    assert.deepEqual(g.calls.map(c => `${c.method} ${c.path}`), ['GET /v23.0/me', `GET /v23.0/${ACCOUNT.facebook}`, `GET /v23.0/${ACCOUNT.facebook}`, `GET /v23.0/${ACCOUNT.facebook}`, `POST ${REEL_EDGE}`, 'POST /video-upload/v27.0/fbv-1', `POST ${REEL_EDGE}`]);
    const [start, up, post] = g.posts();
    assert.deepEqual([start.auth, up.auth, post.auth], ['Bearer PAGE-TOKEN', 'OAuth PAGE-TOKEN', 'Bearer PAGE-TOKEN']);
    assert.equal(start.body.get('upload_phase'), 'start');
    assert.equal(sha256(Buffer.from(up.body)), two.sha, 'the uploaded bytes are the approved MP4');
    assert.deepEqual([up.headers['Content-Type'], up.headers.offset, up.headers.file_size], ['application/octet-stream', '0', String(fs.statSync(two.mp4).size)]);
    assert.deepEqual([post.body.get('upload_phase'), post.body.get('video_id'), post.body.get('video_state')], ['finish', 'fbv-1', 'PUBLISHED']);
    assert.equal(post.body.get('is_ai_generated'), 'true', "Meta's AI label: every approved video has an AI voice");
    const description = post.body.get('description');
    assert.equal(description, [two.caption.ar, two.caption.en, two.caption.hashtags.join(' ')].join('\n\n'), 'the approved caption, verbatim, then its tags');
    for (const line of [COMMITTED_POLICY.brokerPhrase.ar, COMMITTED_POLICY.brokerPhrase.en, COMMITTED_POLICY.disclosure.ar, COMMITTED_POLICY.disclosure.en]) assert.ok(description.includes(line), line);
    assert.equal(post.body.get('title'), TWO.title.ar);
    assert.equal(fs.existsSync(path.join(fx.data, 'daily', '.video-facebook.lock')), false, 'lock released');

    // Same day again: already published, no request at all.
    const again = graphFake();
    assert.equal((await videoDaily('facebook', fbOpts(fx, at(MON, '20:45'), again))).status, 'already-published');
    assert.deepEqual(again.calls, []);
    // Next video day: the other one. Never the same one twice.
    const wed = graphFake({ start: async () => Response.json({ video_id: 'fbv-2' }) });
    assert.equal((await videoDaily('facebook', fbOpts(fx, at(WED, '20:30'), wed))).status, 'published');
    assert.equal(sha256(Buffer.from(wed.posts()[1].body)), one.sha);
    assert.equal(rows(videoJournal(fx.data)).at(-1).fbVideoId, 'fbv-2');
    assert.deepEqual(rows(videoJournal(fx.data)).filter(x => x.status === 'published').map(x => x.itemId), [TWO.id, ONE.id]);
    // Saturday: both published here, nothing left. Recorded once, no request.
    for (const hhmm of ['20:30', '20:45']) {
      const sat = graphFake();
      const s = await videoDaily('facebook', fbOpts(fx, at(SAT, hhmm), sat));
      assert.equal(s.status, 'skipped-no-approved-video');
      assert.deepEqual(sat.calls, []);
    }
    assert.equal(rows(videoJournal(fx.data)).filter(x => x.status === 'skipped-no-approved-video').length, 1);
  });
});

test('Facebook: a failed start or upload is not sent (nothing is visible before the finish call), and the next run retries', async () => {
  const refused = (message, status = 400) => async () => new Response(JSON.stringify({ error: { message, code: 100 } }), { status });
  const cases = [
    ['start refused', { start: refused('start refused') }, /start refused/, 1],
    ['start network', { start: async () => { throw new TypeError('fetch failed: ECONNRESET'); } }, /ECONNRESET/, 1],
    ['start without a video id', { start: async () => Response.json({ success: true }) }, /no video id/, 1],
    ['upload refused', { upload: async () => new Response(JSON.stringify({ debug_info: { type: 'ProcessingFailedError', message: 'Request processing failed' } }), { status: 500 }) }, /Request processing failed/, 2],
    ['upload refused, the answer echoes the token', { upload: async () => Response.json({ debug_info: { message: 'invalid OAuth PAGE-TOKEN' } }, { status: 400 }) }, /invalid OAuth <token>/, 2],
    ['upload not confirmed', { upload: async () => Response.json({ success: false }) }, /rupload/, 2],
    ['upload network, the error echoes the token', { upload: async () => { throw new TypeError('socket hang up (OAuth PAGE-TOKEN)'); } }, /socket hang up/, 2],
  ];
  for (const [label, fake, why, posts] of cases) {
    await withFixture({}, async fx => {
      approveFixture(fx, ONE);
      const g = graphFake(fake);
      const err = await videoDaily('facebook', fbOpts(fx, at(MON, '20:30'), g)).then(() => null, e => e);
      assert.match(String(err?.message), /not sent .*recorded confirmed-not-published, the next run retries/s, label);
      assert.match(err.message, why, label);
      assert.ok(!err.uncertain, label);
      assert.doesNotMatch(err.message, /PAGE-TOKEN|EAAfixture/, `${label}: no token in the error`);
      const j = rows(videoJournal(fx.data));
      assert.deepEqual(j.map(x => x.status), ['intent', 'confirmed-not-published'], label);
      assert.match(j[1].evidence, /^failed before the Reel's finish call, the only one that makes it visible: /, label);
      assert.doesNotMatch(JSON.stringify(j), /PAGE-TOKEN|EAAfixture/, label);
      assert.equal(g.posts().length, posts, label);
      assert.deepEqual(g.finishes(), [], `${label}: no finish call`);
      assert.doesNotThrow(() => assertVideoSettled('facebook', { env: fx.env }), label);
      // The 20:45 run posts it.
      assert.equal((await videoDaily('facebook', fbOpts(fx, at(MON, '20:45'), graphFake()))).status, 'published', label);
      assert.deepEqual(rows(videoJournal(fx.data)).map(x => x.status), ['intent', 'confirmed-not-published', 'intent', 'published'], label);
    });
  }
});

test('Facebook: an error on the AI label stops the post with a clear "down" at once; it is never sent again without the label', async () => {
  await withFixture({}, async fx => {
    approveFixture(fx, ONE);
    const g = graphFake({ finish: async () => new Response(JSON.stringify({ error: { message: '(#100) Param is_ai_generated must be a boolean', type: 'OAuthException', code: 100 } }), { status: 400 }) });
    const err = await videoDaily('facebook', fbOpts(fx, at(MON, '20:30'), g)).then(() => null, e => e);
    assert.ok(err?.uncertain);
    const beat = heartbeatFor({ error: err, uncertain: err.uncertain, now: at(MON, '20:30') });
    assert.equal(beat.status, 'down');
    assert.match(beat.msg, /is_ai_generated/, 'the alert names the field');
    assert.deepEqual(g.finishes().map(c => c.body.get('is_ai_generated')), ['true'], 'one finish call, with the label');
    assert.deepEqual(rows(videoJournal(fx.data)).map(x => x.status), ['intent', 'uncertain']);
  });
});

test('Facebook: a failed or unclear finish call is uncertain and blocks the channel (both lanes) until a human settles it', async () => {
  for (const [label, finish] of [['network reset', async () => { throw new TypeError('fetch failed: socket hang up'); }],
    ['HTTP 500', async () => new Response(JSON.stringify({ error: { message: 'An unknown error occurred', code: 1 } }), { status: 500 })],
    ['answered without success', async () => Response.json({ success: false })],
    ['an answer that is not JSON', async () => new Response('<html>', { status: 200 })]]) {
    await withFixture({}, async fx => {
      approveFixture(fx, ONE);
      const g = graphFake({ finish });
      const err = await videoDaily('facebook', fbOpts(fx, at(MON, '20:30'), g)).then(() => null, e => e);
      assert.ok(err?.uncertain, `${label}: uncertain`);
      assert.match(err.message, /unconfirmed .*recorded uncertain/);
      assert.doesNotMatch(err.message, /EAAfixture|PAGE-TOKEN/, 'no token in the error');
      assert.deepEqual(rows(videoJournal(fx.data)).map(x => [x.status, x.fbVideoId]), [['intent', undefined], ['uncertain', 'fbv-1']], `${label}: the video id to look at`);
      assert.equal(heartbeatFor({ error: err, uncertain: true, now: at(MON, '20:30') }).status, 'down', 'down at once');
      // Blocked: later runs (that day and the next video day) make no request and write nothing.
      const before = fs.readFileSync(videoJournal(fx.data), 'utf8');
      for (const when of [at(MON, '20:45'), at(WED, '20:30')]) {
        const next = graphFake();
        await assert.rejects(videoDaily('facebook', fbOpts(fx, when, next)), e => e.uncertain && /remains uncertain/.test(e.message));
        assert.deepEqual(next.calls, []);
      }
      assert.equal(fs.readFileSync(videoJournal(fx.data), 'utf8'), before);
      // The property lane on this channel is blocked too (daily-publish runs this before the property path); Instagram is not.
      assert.throws(() => assertVideoSettled('facebook', { env: fx.env }), e => e.uncertain === true);
      assert.doesNotThrow(() => assertVideoSettled('instagram', { env: fx.env }));
      // A human checked the Page: not there. The next run posts it.
      fs.appendFileSync(videoJournal(fx.data), JSON.stringify({ channel: 'facebook', date: MON, id: `bona-video-fb-${MON}`, itemId: ONE.id, status: 'confirmed-not-published', evidence: 'checked the Page videos by hand', at: '2026-12-15T08:00:00Z' }) + '\n');
      assert.equal((await videoDaily('facebook', fbOpts(fx, at(WED, '20:30'), graphFake()))).status, 'published', label);
    });
  }
});

test('Facebook: expired, wrong-channel, changed-script, changed-caption and changed-MP4 approvals are refused before any request or intent', async () => {
  const cases = [
    ['expired', fx => approveFixture(fx, ONE, { reviewedAt: '2026-09-01T08:00:00Z' }), ['approval_expired']],
    ['wrong channel', fx => approveFixture(fx, ONE, { channels: ['instagram', 'tiktok'] }), null],
    ['script changed', fx => { approveFixture(fx, ONE); const s = JSON.parse(JSON.stringify(ONE)); s.title.en = 'Edited after approval'; fs.writeFileSync(path.join(fx.root, `marketing/video/scripts/${ONE.id}.json`), JSON.stringify(s)); }, ['script_changed']],
    ['caption changed (policy disclosure)', fx => { approveFixture(fx, ONE); const pf = path.join(fx.root, 'marketing/video/policy.json'); const p = JSON.parse(fs.readFileSync(pf, 'utf8')); fs.writeFileSync(pf, JSON.stringify({ ...p, disclosure: { ar: 'صوت آلي.', en: p.disclosure.en } })); }, ['caption_changed']],
    ['MP4 grew', fx => fs.appendFileSync(approveFixture(fx, ONE).mp4, 'x'), ['mp4_changed']],
    ['MP4 same size, other bytes', fx => { const a = approveFixture(fx, ONE); fs.writeFileSync(a.mp4, Buffer.alloc(fs.statSync(a.mp4).size, 7)); }, ['mp4_changed']],
    ['MP4 missing', fx => fs.rmSync(approveFixture(fx, ONE).mp4), ['mp4_missing']],
  ];
  for (const [label, arrange, codes] of cases) {
    await withFixture({}, async fx => {
      arrange(fx);
      const g = graphFake();
      const r = await videoDaily('facebook', fbOpts(fx, at(MON, '20:30'), g));
      assert.equal(r.status, 'skipped-no-approved-video', label);
      assert.deepEqual(r.refused, codes ? [{ id: ONE.id, reasons: codes }] : [], label);
      assert.deepEqual(g.calls, [], `${label}: no request, not even identity`);
      assert.deepEqual(rows(videoJournal(fx.data)).map(x => x.status), ['skipped-no-approved-video'], `${label}: no intent`);
      assert.equal(heartbeatFor({ status: r.status, now: at(MON, '20:30') }), null, `${label}: quiet before the last run`);
    });
  }
});

test('Facebook: an older refused video is passed over (and named on the intent); one that changes during preflight stops the run before intent', async () => {
  await withFixture({}, async fx => {
    approveFixture(fx, TWO, { reviewedAt: '2026-09-01T08:00:00Z' });   // older but expired
    approveFixture(fx, ONE, { reviewedAt: '2026-12-10T08:00:00Z' });
    const r = await videoDaily('facebook', fbOpts(fx, at(MON, '20:30'), graphFake()));
    assert.equal(r.status, 'published');
    const intent = rows(videoJournal(fx.data))[0];
    assert.equal(intent.itemId, ONE.id);
    assert.deepEqual(intent.passedOver, [{ id: TWO.id, reasons: ['approval_expired'] }]);
  });
  await withFixture({}, async fx => {
    const a = approveFixture(fx, ONE);
    const g = graphFake({ onIdentity: () => fs.appendFileSync(a.mp4, 'tampered') });   // changes while identity is read
    await assert.rejects(videoDaily('facebook', fbOpts(fx, at(MON, '20:30'), g)), /changed during preflight \(mp4_changed\); nothing recorded or sent/);
    assert.deepEqual(rows(videoJournal(fx.data)), []);
    assert.deepEqual(g.posts(), []);
  });
});

test('Facebook: the slot, the day and the lane decide before anything is read or sent', async () => {
  await withFixture({ video: { autoPublish: ['tiktok'] } }, async fx => {
    approveFixture(fx, ONE);
    const g = graphFake();
    assert.deepEqual(await videoDaily('facebook', fbOpts(fx, at(MON, '10:00'), g)), { status: 'not-due' });
    assert.deepEqual(await videoDaily('facebook', fbOpts(fx, at(MON, '23:00'), g)), { status: 'not-due' });
    assert.deepEqual(await videoDaily('facebook', fbOpts(fx, at(SUN, '20:30'), g)), { status: 'off-day' }, 'not a video day');
    assert.deepEqual(await videoDaily('facebook', fbOpts(fx, at(MON, '20:30'), g)), { status: 'video-manual' }, 'facebook taken out of autoPublish: the rollback');
    assert.deepEqual(g.calls, []);
    assert.equal(fs.existsSync(path.join(fx.data, 'daily')), false, 'nothing written');
  });
});

test('Instagram on a video day posts nothing (video-manual) and stays up, unless the channel is blocked', async () => {
  await withFixture({}, async fx => {
    approveFixture(fx, ONE);
    const g = graphFake(), lines = [];
    const r = await videoDaily('instagram', { ...fbOpts(fx, at(MON, '20:30'), g), log: s => lines.push(s) });
    assert.deepEqual(r, { status: 'video-manual' });
    assert.deepEqual(g.calls, []);
    assert.equal(fs.existsSync(path.join(fx.data, 'daily')), false, 'nothing written');
    assert.deepEqual(lines, ['Not a property day (Riyadh Mon); no post', 'Video day (Riyadh Mon): instagram videos are posted by hand from the approved MP4 (docs/video-publishing.md); no automatic post']);
    for (const hhmm of ['20:30', '22:30', '22:45']) assert.deepEqual(heartbeatFor({ status: 'video-manual', now: at(MON, hhmm) }), { status: 'up', msg: 'video-manual' }, hhmm);
    // An unsettled property post or Instagram container still blocks the channel (as on a property off day).
    const journal = path.join(fx.data, 'daily', 'property.jsonl');
    fs.mkdirSync(path.dirname(journal), { recursive: true });
    fs.writeFileSync(journal, JSON.stringify({ channel: 'instagram', date: '2026-12-10', id: 'bona-daily-ig-2026-12-10', listingId: 'BONA-999', status: 'intent', at: '2026-12-10T17:31:00Z' }) + '\n');
    await assert.rejects(videoDaily('instagram', fbOpts(fx, at(MON, '20:30'), g)), /Earlier property publication remains uncertain/);
    // ... but only that channel: Facebook still reaches its (dry-run) preflight.
    assert.equal((await videoDaily('facebook', { ...fbOpts(fx, at(MON, '20:30'), graphFake()), dry: true })).status, 'ready');
    fs.rmSync(journal);
    const ig = path.join(fx.data, 'ig', 'published.jsonl');
    fs.mkdirSync(path.dirname(ig), { recursive: true });
    fs.writeFileSync(ig, JSON.stringify({ id: 'bona-daily-ig-2026-12-10', status: 'publishing', containerId: '1', at: '2026-12-10T17:31:00Z' }) + '\n');
    await assert.rejects(videoDaily('instagram', fbOpts(fx, at(MON, '20:30'), g)), /Earlier Instagram container is unsettled/);
    assert.deepEqual(g.calls, []);
  });
});

test('Facebook on a video day: an unsettled property post on Facebook blocks the video too', async () => {
  await withFixture({}, async fx => {
    approveFixture(fx, ONE);
    const journal = path.join(fx.data, 'daily', 'property.jsonl');
    fs.mkdirSync(path.dirname(journal), { recursive: true });
    fs.writeFileSync(journal, JSON.stringify({ channel: 'facebook', date: '2026-12-10', id: 'bona-daily-fb-2026-12-10', listingId: 'BONA-999', status: 'uncertain', at: '2026-12-10T17:31:00Z' }) + '\n');
    const g = graphFake();
    await assert.rejects(videoDaily('facebook', fbOpts(fx, at(MON, '20:30'), g)), /Earlier property publication remains uncertain.*\(a video day; nothing was posted\)/);
    assert.deepEqual(g.calls, []);
    assert.equal(fs.existsSync(videoJournal(fx.data)), false);
  });
});

// ------------------------------------------------------------------ Uptime Kuma
test('heartbeat: no approved video is down only on the day\'s last run; video-manual is up', () => {
  for (const hhmm of ['20:30', '22:15', '22:30']) assert.equal(heartbeatFor({ status: 'skipped-no-approved-video', now: at(MON, hhmm) }), null, hhmm);
  for (const hhmm of ['22:45', '22:59']) assert.deepEqual(heartbeatFor({ status: 'skipped-no-approved-video', now: at(MON, hhmm) }), { status: 'down', msg: 'skipped-no-approved-video' }, hhmm);
  assert.equal(heartbeatFor({ status: 'skipped-no-approved-video', now: at(MON, '23:00') }), null);
  assert.equal(heartbeatFor({ status: 'skipped-no-approved-video', now: at(MON, '22:45'), dry: true }), null);
  // The property rule is unchanged: down from 22:30.
  assert.equal(heartbeatFor({ status: 'skipped-no-eligible-property', now: at(SUN, '22:30') }).status, 'down');
  // DAILY_LAST_RUN is the last OnCalendar of bona-daily@.timer (20:30, 20:45, then 21,22:00/15 → 22:45).
  const timer = fs.readFileSync(path.join(ROOT, 'ops/systemd/bona-daily@.timer'), 'utf8');
  assert.match(timer, /^OnCalendar=\*-\*-\* 21,22:00\/15 Asia\/Riyadh$/m);
  assert.equal(DAILY_LAST_RUN, '22:45');
  // TikTok: the last run by its end time (CHANNELS.tiktok.lastRun), as for an empty property day.
  assert.equal(browserBeat('tiktok', { result: { status: 'skipped-no-approved-video' }, now: at(MON, '21:45'), end: at(MON, '21:46') }), null);
  assert.equal(browserBeat('tiktok', { result: { status: 'skipped-no-approved-video' }, now: at(MON, '22:45'), end: at(MON, '22:46') }).status, 'down');
  assert.deepEqual(browserBeat('tiktok', { result: { status: 'video-manual' }, now: at(MON, '21:45'), end: at(MON, '21:46') }), { status: 'up', msg: 'video-manual' });
});

// ------------------------------------------------------------------ TikTok (browser-publish run())
/** Fake browser deps: staging copies into a scratch "upload" folder (kept, so the test can hash it); render, catalogue and LinkedIn must not run. */
function tiktokDeps(fx, { stage = (f, out) => fs.copyFileSync(f, out), confirm = 'https://www.tiktok.com/@bonarealestatesa/video/7', listings = null } = {}) {
  const calls = [], upload = path.join(fx.dir, 'upload');
  const never = name => () => { calls.push(name); throw new Error(`${name} must not run`); };
  return { calls, upload, d: {
    fal: '1100313556',
    catalogue: async () => { calls.push('catalogue'); if (listings) return { listings, advertiser: { name: { ar: 'م', en: 'A' }, fal: '1100000000', phone: '+966500000000' } }; throw new Error('no catalogue on a video day'); },
    downloadReviewedPhotos: never('download'),
    media: { propertyReel: never('reel'), linkedinPropertyImages: never('li-encode'), educationReel: never('edu-reel'), linkedinEducationImages: never('li-edu') },
    cdp: {
      stageForUpload: (files, runId) => files.map(f => { const dir = path.join(upload, runId); fs.mkdirSync(dir, { recursive: true }); stage(f, path.join(dir, path.basename(f))); calls.push(['stage', path.basename(f)]); return `C:\\up\\${runId}\\${path.basename(f)}`; }),
      stagedFile: (runId, f) => path.join(upload, runId, path.basename(f)),
      unstage: () => calls.push('unstage'),
      withTab: async (_u, fn) => { calls.push('tab'); return fn({ screenshot: async f => f, ev: async () => null }); },
    },
    sites: {
      tiktokSession: async () => { calls.push('session'); return ['1']; },
      tiktokFill: async (_s, win, caption) => { calls.push(['fill', win, caption]); },
      tiktokPreClick: async () => {},
      tiktokPost: async () => { calls.push('POST'); return 'redirected-to-content'; },
      tiktokConfirm: async (_s, _h, _b, o) => { calls.push(['confirm', o.evidence, o.timeoutMs]); return confirm; },
      tiktokDiscard: async () => { calls.push('discard'); return true; },
    },
  } };
}
const ttOpts = (fx, when, extra = {}) => ({ env: fx.env, root: fx.root, now: when, clock: () => when, log: quiet, ...extra });
const named = (calls, name) => calls.filter(c => Array.isArray(c) && c[0] === name);

test('TikTok on a video day: the approved MP4 goes up byte for byte (no render, no catalogue) with the approved caption, the title as evidence and a longer confirm window', async () => {
  await withFixture({}, async fx => {
    const two = approveFixture(fx, TWO, { reviewedAt: '2026-12-09T08:00:00Z' });
    const one = approveFixture(fx, ONE, { reviewedAt: '2026-12-10T08:00:00Z' });
    const { d, calls, upload } = tiktokDeps(fx);
    const r = await run('tiktok', ttOpts(fx, at(MON, '21:45')), d);
    assert.equal(r.status, 'published');
    assert.deepEqual(r.choice, { kind: 'video', itemId: TWO.id, frameOrder: undefined });
    assert.ok(!calls.includes('catalogue') && !calls.includes('reel'), 'no catalogue, no render');
    // Caption: the approved caption verbatim (each block ends with its AI-voice line), led by the title line, then the tags.
    const caption = r.caption, approved = composeCaption(TWO, loadPolicy(fx.root));
    assert.ok(caption.length <= CHANNELS.tiktok.maxCaption);
    assert.ok(caption.startsWith(`${TWO.title.ar}\n${approved.ar}`) || caption.startsWith(approved.ar), 'title line, then the approved Arabic block');
    assert.ok(caption.includes(approved.ar) && caption.includes(approved.en));
    for (const tag of TIKTOK_CORE_TAGS) assert.ok(caption.includes(tag), tag);
    for (const line of [COMMITTED_POLICY.brokerPhrase.ar, COMMITTED_POLICY.disclosure.ar, COMMITTED_POLICY.disclosure.en]) assert.ok(caption.includes(line), line);
    assert.deepEqual(named(calls, 'fill')[0].slice(1), [`C:\\up\\tiktok-${MON}-${process.pid}\\tiktok-${TWO.id}.mp4`, caption]);
    assert.deepEqual(named(calls, 'confirm')[0].slice(1), [TWO.title.ar, VIDEO_CONFIRM_MS], 'evidence = the Arabic title; 10-minute confirm window');
    // The staged copy (what Chrome uploads) and the work copy are byte-identical to the approved MP4.
    assert.equal(fileSha256(path.join(upload, `tiktok-${MON}-${process.pid}`, `tiktok-${TWO.id}.mp4`)), two.sha);
    assert.equal(fileSha256(path.join(fx.data, 'tiktok', 'assets', MON, TWO.id, `tiktok-${TWO.id}.mp4`)), two.sha);
    const ledger = readLedger(ledgerPath(fx.data, 'tiktok'));
    assert.deepEqual(ledger.map(x => x.status), ['intent', 'published']);
    for (const x of ledger) assert.deepEqual([x.kind, x.itemId, x.mp4Sha256, x.id], ['video', TWO.id, two.sha, `bona-tiktok-${MON}`]);
    assert.equal(ledger[0].caption, caption);

    // Same day: already published. Next video day: the other one. Then nothing left (recorded once; down only on the last run).
    assert.equal((await run('tiktok', ttOpts(fx, at(MON, '22:15')), tiktokDeps(fx).d)).status, 'already-published');
    const wed = tiktokDeps(fx);
    assert.equal((await run('tiktok', ttOpts(fx, at(WED, '21:45')), wed.d)).choice.itemId, ONE.id);
    assert.equal(fileSha256(path.join(wed.upload, `tiktok-${WED}-${process.pid}`, `tiktok-${ONE.id}.mp4`)), one.sha);
    for (const hhmm of ['21:45', '22:45']) {
      const sat = tiktokDeps(fx);
      const s = await run('tiktok', ttOpts(fx, at(SAT, hhmm)), sat.d);
      assert.equal(s.status, 'skipped-no-approved-video');
      assert.deepEqual(sat.calls, []);
    }
    assert.equal(readLedger(ledgerPath(fx.data, 'tiktok')).filter(x => x.status === 'skipped-no-approved-video').length, 1);
    assert.equal(readLedger(ledgerPath(fx.data, 'tiktok')).filter(x => x.status === 'published').length, 2, 'a published video never repeats');
  });
});

test('TikTok: a staged copy that differs from the approved MP4 stops the run before the tab, the intent or the click', async () => {
  await withFixture({}, async fx => {
    approveFixture(fx, ONE);
    const { d, calls } = tiktokDeps(fx, { stage: (_f, out) => fs.writeFileSync(out, 'not the approved bytes') });
    await assert.rejects(run('tiktok', ttOpts(fx, at(MON, '21:45')), d), /staged upload copy does not match the approved MP4/);
    assert.ok(!calls.includes('tab') && !calls.includes('POST'));
    assert.ok(calls.includes('unstage'), 'the staged copy is removed');
    assert.equal(fs.existsSync(ledgerPath(fx.data, 'tiktok')), false, 'no intent');
  });
});

test('TikTok: refused approvals are passed over before any upload; an uncertain video blocks property days too (one ledger)', async () => {
  await withFixture({}, async fx => {
    approveFixture(fx, ONE, { reviewedAt: '2026-09-01T08:00:00Z' });
    approveFixture(fx, TWO, { channels: ['facebook'] });
    const { d, calls } = tiktokDeps(fx);
    const r = await run('tiktok', ttOpts(fx, at(MON, '21:45')), d);
    assert.equal(r.status, 'skipped-no-approved-video');
    assert.deepEqual(r.refused, [{ id: ONE.id, reasons: ['approval_expired'] }]);
    assert.deepEqual(calls, []);
  });
  await withFixture({}, async fx => {
    approveFixture(fx, ONE);
    await assert.rejects(run('tiktok', ttOpts(fx, at(MON, '21:45')), tiktokDeps(fx, { confirm: null }).d), e => e.uncertain === true);
    assert.deepEqual(readLedger(ledgerPath(fx.data, 'tiktok')).map(x => x.status), ['intent', 'uncertain']);
    for (const when of [at(WED, '21:45'), at(FRI, '21:45'), at('2026-12-15', '21:45')]) {   // next video day, a rest day, a property day
      const next = tiktokDeps(fx, { listings: [] });
      await assert.rejects(run('tiktok', ttOpts(fx, when), next.d), e => e.uncertain === true, String(when));
      assert.deepEqual(next.calls, [], 'no catalogue, no upload');
    }
  });
});

test('TikTok: property days and rest days behave as before with a video policy present; video-manual and --kind video', async () => {
  await withFixture({}, async fx => {
    approveFixture(fx, ONE);
    // Sunday: the property path (catalogue read; no listing in this fixture). Friday: off-day, nothing read.
    const sun = tiktokDeps(fx, { listings: [] });
    assert.equal((await run('tiktok', ttOpts(fx, at(SUN, '21:45'), { dry: true, kind: 'property' }), sun.d)).status, 'skipped-nothing-eligible');
    assert.deepEqual(sun.calls, ['catalogue']);
    const fri = tiktokDeps(fx), lines = [];
    assert.deepEqual(await run('tiktok', ttOpts(fx, at(FRI, '21:45'), { log: s => lines.push(s) }), fri.d), { status: 'off-day' });
    assert.deepEqual(lines, ['tiktok: not a property day (Riyadh Fri); no post']);
    assert.deepEqual(fri.calls, []);
    // LinkedIn is untouched: Monday is still its off day, and it posts no videos.
    assert.deepEqual(await run('linkedin', ttOpts(fx, at(MON, '09:30')), tiktokDeps(fx).d), { status: 'off-day' });
    await assert.rejects(run('linkedin', ttOpts(fx, at(MON, '09:30'), { kind: 'video', anyTime: true, dry: true }), tiktokDeps(fx).d), /TikTok only/);
    // --kind video on a property day needs --any-time (without it: kind-mismatch, no heartbeat); a dry run fills and discards, writes nothing.
    assert.deepEqual(await run('tiktok', ttOpts(fx, at(SUN, '21:45'), { kind: 'video' }), tiktokDeps(fx).d), { status: 'kind-mismatch' });
    const dry = tiktokDeps(fx);
    const r = await run('tiktok', ttOpts(fx, at(SUN, '21:45'), { kind: 'video', anyTime: true, dry: true }), dry.d);
    assert.equal(r.status, 'dry-run-filled');
    assert.ok(dry.calls.includes('discard') && !dry.calls.includes('POST'));
    assert.equal(fs.existsSync(ledgerPath(fx.data, 'tiktok')), false);
  });
  await withFixture({ video: { autoPublish: ['facebook'] } }, async fx => {
    approveFixture(fx, ONE);
    const { d, calls } = tiktokDeps(fx), lines = [];
    assert.deepEqual(await run('tiktok', ttOpts(fx, at(MON, '21:45'), { log: s => lines.push(s) }), d), { status: 'video-manual' });
    assert.match(lines.join('\n'), /^tiktok: video day \(Riyadh Mon\); videos go out by hand on this channel/);
    assert.deepEqual(calls, []);
    assert.equal(fs.existsSync(lockPath(fx.data, 'tiktok')), false, 'no lock, no ledger');
  });
});

test('TikTok video caption: ≤ 2,200 characters, tags trimmed first, then the English block; the title line and AI-voice lines stay', () => {
  const policy = COMMITTED_POLICY;
  const pick = (arWords, enWords) => {
    const s = JSON.parse(JSON.stringify(ONE));
    s.caption.ar = `${s.caption.ar} ${'كلمة '.repeat(arWords)}`.trim();
    s.caption.en = `${s.caption.en} ${'word '.repeat(enWords)}`.trim();
    return { id: s.id, script: s, caption: composeCaption(s, policy) };
  };
  const short = tiktokVideoCaption(pick(0, 0));
  assert.ok(short.startsWith(pick(0, 0).caption.ar), 'a caption that carries the title is used as it is');
  const untitled = pick(0, 0);
  untitled.script.caption.ar = 'حدّد الحي وعاين أكثر من مرة قبل أن تقرر.';
  untitled.caption = composeCaption(untitled.script, policy);
  assert.ok(tiktokVideoCaption(untitled).startsWith(`${ONE.title.ar}\n${untitled.caption.ar}`), 'the title line leads when the caption lacks it (it is the evidence)');
  for (const [ar, en] of [[150, 200], [300, 10], [380, 0]]) {
    const c = tiktokVideoCaption(pick(ar, en));
    assert.ok(c.length <= 2200, `${ar}/${en}: ${c.length}`);
    assert.ok(c.includes(ONE.title.ar) && c.includes(policy.disclosure.ar));
    for (const tag of TIKTOK_CORE_TAGS) assert.ok(c.includes(tag));
  }
  assert.ok(!tiktokVideoCaption(pick(300, 300)).includes(policy.disclosure.en), 'the English block goes when both do not fit');
  assert.throws(() => tiktokVideoCaption(pick(500, 0)), /over 2200/);
});

// ------------------------------------------------------------------ daily-publish.mjs, as the timer runs it
const noNetwork = 'data:text/javascript,globalThis.fetch=async(u)=>String(u).endsWith("/social-catalogue.json")&&new Response("down",{status:503})||(process.stderr.write("NETWORK CALL\\n"),process.exit(9))';
// Any fetch at all ends the child (the blocked-channel test below): its Instagram run reaches the property path's catalogue read.
const noNetworkAtAll = 'data:text/javascript,globalThis.fetch=async()=>{process.stderr.write("NETWORK CALL\\n");process.exit(9)}';
function daily(channel, when, home, net = noNetwork) {
  return spawnSync(process.execPath, ['--import', net, path.join(ROOT, 'scripts/social/daily-publish.mjs'), channel, '--dry-run'],
    { cwd: home, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, BONA_DATA: path.join(home, 'data'), BONA_DAILY_TEST_NOW: when.toISOString() } });
}
test('daily-publish.mjs on a committed video day: no property post; each automatic channel looks for a video; exit 0; no network; nothing written', () => {
  const rules = loadVideoRules(ROOT);
  const vday = ['13', '14', '15', '16', '17', '18', '19'].map(d => new Date(`2026-12-${d}T17:30:00Z`)).find(d => isVideoDay(rules, d));
  const home = path.join(SCRATCH, 'home-video-day');
  fs.mkdirSync(home, { recursive: true });
  try {
    for (const channel of ['instagram', 'facebook']) {
      const r = daily(channel, vday, home);
      assert.equal(r.status, 0, `${channel}: ${r.stderr}`);
      assert.match(r.stdout, new RegExp(`^Not a property day \\(Riyadh ${riyadhDayName(vday)}\\); no post$`, 'm'), channel);
      assert.doesNotMatch(r.stdout + r.stderr, /NETWORK CALL|reviewed daily pack|Ready after/, channel);
      assert.match(r.stdout, rules.autoPublish.includes(channel) ? /"status":"skipped-no-approved-video"/ : new RegExp(`${channel} videos are posted by hand`), channel);
    }
    assert.deepEqual(fs.readdirSync(path.join(home, 'data', 'daily')), [], 'nothing recorded');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('daily-publish.mjs: an unsettled Facebook video blocks the next non-video day on Facebook only (read-only, before the property path)', () => {
  const rules = loadVideoRules(ROOT);
  const other = ['13', '14', '15', '16', '17', '18', '19'].map(d => new Date(`2026-12-${d}T17:30:00Z`)).find(d => !isVideoDay(rules, d));
  const home = path.join(SCRATCH, 'home-blocked');
  fs.mkdirSync(path.join(home, 'data', 'daily'), { recursive: true });
  try {
    const journal = path.join(home, 'data', 'daily', 'video.jsonl');
    const line = JSON.stringify({ channel: 'facebook', date: '2026-12-12', id: 'bona-video-fb-2026-12-12', kind: 'video', itemId: ONE.id, status: 'intent', at: '2026-12-12T17:31:00Z' }) + '\n';
    fs.writeFileSync(journal, line);
    const fb = daily('facebook', other, home, noNetworkAtAll);
    assert.equal(fb.status, 1, fb.stdout);
    assert.match(fb.stderr, /Daily facebook failed/);
    assert.doesNotMatch(fb.stdout + fb.stderr, /NETWORK CALL|Not a property day|Ready after/);
    assert.equal(fs.readFileSync(journal, 'utf8'), line, 'nothing written');
    // Instagram does not read Facebook's video attempts.
    const ig = daily('instagram', other, home, noNetworkAtAll);
    assert.doesNotMatch(ig.stderr, /Daily instagram failed/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ docs/video-publishing.md
test('the settlement templates in docs/video-publishing.md settle an uncertain Facebook video, and a live one is never posted again', async () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs/video-publishing.md'), 'utf8');
  const start = doc.indexOf('### Settling an uncertain Facebook video');
  const section = doc.slice(start, doc.indexOf('\n### ', start + 1));
  const templates = [...section.matchAll(/`(\{"channel":[^`]*\})`/g)].map(m => JSON.parse(m[1]));
  assert.deepEqual(templates.map(t => t.status), ['published', 'confirmed-not-published']);
  for (const t of templates) {
    await withFixture({}, async fx => {
      approveFixture(fx, ONE);
      await assert.rejects(videoDaily('facebook', fbOpts(fx, at(MON, '20:30'), graphFake({ finish: async () => { throw new TypeError('fetch failed'); } }))), e => e.uncertain);
      const filled = JSON.parse(JSON.stringify(t).replaceAll('YYYY-MM-DD', MON).replaceAll('v-…', ONE.id).replaceAll('"…"', '"2026-12-15T08:00:00Z"'));
      fs.appendFileSync(videoJournal(fx.data), JSON.stringify(filled) + '\n');
      assert.doesNotThrow(() => assertVideoSettled('facebook', { env: fx.env }), t.status);
      const g = graphFake();
      const r = await videoDaily('facebook', fbOpts(fx, at(WED, '20:30'), g));
      if (t.status === 'published') { assert.equal(r.status, 'skipped-no-approved-video'); assert.deepEqual(g.posts(), [], 'never twice'); }
      else assert.equal(r.status, 'published');
    });
  }
  assert.match(doc, /"autoPublish"|`autoPublish`/);
  assert.match(doc, /video-manual/);
});

// ------------------------------------------------------------------ PR #127 review round 1
const committedDay = isVideo => ['13', '14', '15', '16', '17', '18', '19'].map(d => `2026-12-${d}`).find(d => isVideoDay(loadVideoRules(ROOT), new Date(`${d}T12:00:00Z`)) === isVideo
  && (isVideo || isPostingDay(policyRules(JSON.parse(fs.readFileSync(path.join(ROOT, 'marketing/daily/property-policy.json'), 'utf8')), new Date(`${d}T12:00:00Z`)), new Date(`${d}T12:00:00Z`))));

test('r1: a stale, read-only font cache never stops a publisher: fonts.mjs falls back (temp dir, then none), and the daily path never loads it',
  { skip: process.getuid?.() === 0 ? 'root ignores the read-only modes this test relies on' : false }, () => {
  const dir = path.join(SCRATCH, 'ro-font-cache');
  const xdg = path.join(dir, 'xdg'), social = path.join(xdg, 'bona-social'), fc = path.join(social, 'fontconfig'), conf = path.join(fc, 'fonts.conf');
  const tmp = path.join(dir, 'tmp'), home = path.join(dir, 'home'), stale = '<fontconfig><dir>/another/checkout/scripts/social/fonts</dir></fontconfig>\n';
  for (const d of [fc, tmp, home]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(conf, stale);
  fs.chmodSync(conf, 0o444);
  for (const d of [fc, social, xdg]) fs.chmodSync(d, 0o555);
  const env = { PATH: process.env.PATH, HOME: home, XDG_CACHE_HOME: xdg, TMPDIR: tmp, BONA_DATA: path.join(home, 'data') };
  const node = (args, extra = {}) => spawnSync(process.execPath, args, { cwd: home, encoding: 'utf8', env: { ...env, ...extra } });
  const importIt = (rel, after = '') => node(['--input-type=module', '-e', `const m = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href)}); ${after}`]);
  const report = 'console.log(JSON.stringify({ c: m.ensureFontConfig(), f: process.env.FONTCONFIG_FILE ?? null }))';
  try {
    assert.throws(() => fs.writeFileSync(conf, 'x'), /EACCES|EPERM/, 'precondition: this user cannot rewrite the cached conf');
    // 1. The cache conf cannot be written: the temp dir's conf is used.
    let r = importIt('scripts/social/lib/fonts.mjs', report);
    assert.equal(r.status, 0, r.stderr);
    let out = JSON.parse(r.stdout);
    assert.equal(out.c.confFile, path.join(tmp, 'bona-social', 'fontconfig', 'fonts.conf'));
    assert.equal(out.f, out.c.confFile);
    // 2. The temp dir read-only too: no conf, FONTCONFIG_* left alone, one stderr line, still no throw.
    fs.rmSync(path.join(tmp, 'bona-social'), { recursive: true, force: true });
    fs.chmodSync(tmp, 0o555);
    r = importIt('scripts/social/lib/fonts.mjs', report);
    assert.equal(r.status, 0, r.stderr);
    out = JSON.parse(r.stdout);
    assert.deepEqual([out.c.confFile, out.f], [null, null]);
    assert.match(r.stderr, /fonts: no writable fontconfig cache/);
    // 3. The publishing modules load, and daily-publish.mjs runs on a committed video day and a property day.
    for (const rel of ['scripts/social/lib/video-daily.mjs', 'scripts/social/video-publish.mjs']) assert.equal(importIt(rel).status, 0, rel);
    const daily = (channel, when) => node(['--import', noNetwork, path.join(ROOT, 'scripts/social/daily-publish.mjs'), channel, '--dry-run'], { BONA_DAILY_TEST_NOW: when });
    // video day inside the slot; property day outside it (inside, the dry run would read the live catalogue)
    for (const when of [`${committedDay(true)}T17:30:00Z`, `${committedDay(false)}T07:00:00Z`]) for (const channel of ['instagram', 'facebook']) {
      r = daily(channel, when);
      assert.equal(r.status, 0, `${channel} ${when}: ${r.stderr}`);
      assert.doesNotMatch(r.stdout + r.stderr, /EROFS|EACCES|fonts:|NETWORK CALL/, `${channel} ${when}`);
    }
    assert.equal(fs.readFileSync(conf, 'utf8'), stale, 'the cached conf is untouched');
    // 4. daily-publish.mjs never imports fonts.mjs: with a writable cache it creates no conf at all.
    const fresh = path.join(dir, 'fresh-cache');
    fs.mkdirSync(fresh);
    for (const channel of ['instagram', 'facebook']) assert.equal(daily(channel, `${committedDay(true)}T17:30:00Z`).status, 0);
    assert.equal(node(['--import', noNetwork, path.join(ROOT, 'scripts/social/daily-publish.mjs'), 'facebook', '--dry-run'], { XDG_CACHE_HOME: fresh, TMPDIR: fresh, BONA_DAILY_TEST_NOW: `${committedDay(true)}T17:30:00Z` }).status, 0);
    assert.deepEqual(fs.readdirSync(fresh), [], 'no bona-social font cache written by the daily path');
  } finally {
    for (const d of [xdg, social, fc, tmp]) { try { fs.chmodSync(d, 0o755); } catch { /* gone */ } }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('r1: TikTok re-checks the approval right before Post: expired or withdrawn during the upload → no intent, no click, no heartbeat', async () => {
  for (const how of ['expires', 'withdrawn']) {
    await withFixture({}, async fx => {
      // validDays 90: approved 19:10Z on 15 Sep, so the approval ends at 22:10 Riyadh on Mon 14 Dec. With the
      // 15-minute margin it passes the pick (21:45) and the recheck (21:46), and fails at the click check (21:56).
      approveFixture(fx, ONE, { reviewedAt: '2026-09-15T19:10:00Z' });
      let t = at(MON, '21:46');
      const { d, calls } = tiktokDeps(fx);
      const fill = d.sites.tiktokFill;
      d.sites.tiktokFill = async (...a) => {   // the upload takes six minutes
        await fill(...a);
        t = at(MON, '21:56');
        if (how === 'withdrawn') fs.writeFileSync(path.join(fx.root, 'marketing/video/approvals.json'), '{}\n');
      };
      const r = await run('tiktok', { env: fx.env, root: fx.root, now: at(MON, '21:45'), clock: () => t, log: quiet }, d);
      assert.equal(r.status, 'not-due', how);
      assert.match(r.reason, how === 'expires' ? /approval_expired/ : /not_approved/);
      assert.ok(!calls.includes('POST') && calls.includes('discard'), `${how}: discarded, never clicked`);
      assert.equal(fs.existsSync(ledgerPath(fx.data, 'tiktok')), false, `${how}: no intent`);
      // A refusal at the click is not a hand-run refusal: on the day's last run it reports down as any day without a post.
      assert.equal(browserBeat('tiktok', { result: r, now: at(MON, '22:45'), end: at(MON, '22:53') })?.status, 'down');
    });
  }
});

test('r1: a hand-settled published video without its itemId (or with the v-… placeholder) is still never posted again; one that names no video at all stops the channel', async () => {
  for (const itemId of [undefined, 'v-…']) {
    await withFixture({}, async fx => {
      approveFixture(fx, ONE);
      // Facebook: the intent names the video; the hand-written published line does not.
      const id = `bona-video-fb-${MON}`;
      fs.mkdirSync(path.join(fx.data, 'daily'), { recursive: true });
      fs.writeFileSync(videoJournal(fx.data), [
        { channel: 'facebook', date: MON, id, kind: 'video', itemId: ONE.id, status: 'intent', at: '2026-12-14T17:30:05Z' },
        { channel: 'facebook', date: MON, id, kind: 'video', itemId: ONE.id, status: 'uncertain', at: '2026-12-14T17:31:00Z' },
        { channel: 'facebook', date: MON, id, status: 'published', ...(itemId ? { itemId } : {}), manual: true, at: '2026-12-15T08:00:00Z' },
      ].map(x => JSON.stringify(x)).join('\n') + '\n');
      const g = graphFake();
      assert.equal((await videoDaily('facebook', fbOpts(fx, at(WED, '20:30'), g))).status, 'skipped-no-approved-video', String(itemId));
      assert.deepEqual(g.calls, []);
      // TikTok: the same in its ledger.
      fs.mkdirSync(path.join(fx.data, 'tiktok'), { recursive: true });
      const tid = `bona-tiktok-${MON}`;
      fs.writeFileSync(ledgerPath(fx.data, 'tiktok'), [
        { channel: 'tiktok', date: MON, id: tid, kind: 'video', itemId: ONE.id, mp4Sha256: 'x', status: 'intent', at: '2026-12-14T18:46:00Z' },
        { channel: 'tiktok', date: MON, id: tid, status: 'published', ...(itemId ? { itemId } : {}), url: 'https://www.tiktok.com/@bonarealestatesa/video/7', manual: true, at: '2026-12-15T08:00:00Z' },
      ].map(x => JSON.stringify(x)).join('\n') + '\n');
      const tt = tiktokDeps(fx);
      assert.equal((await run('tiktok', ttOpts(fx, at(WED, '21:45')), tt.d)).status, 'skipped-no-approved-video');
      assert.deepEqual(tt.calls, []);
    });
  }
  // A published video line with no itemId and no intent to take it from: fail closed on both channels.
  await withFixture({}, async fx => {
    approveFixture(fx, ONE);
    fs.mkdirSync(path.join(fx.data, 'daily'), { recursive: true });
    fs.writeFileSync(videoJournal(fx.data), JSON.stringify({ channel: 'facebook', date: '2026-12-12', id: 'bona-video-fb-2026-12-12', status: 'published', manual: true, at: '2026-12-13T08:00:00Z' }) + '\n');
    const g = graphFake();
    await assert.rejects(videoDaily('facebook', fbOpts(fx, at(MON, '20:30'), g)), e => e.uncertain && /names no video/.test(e.message));
    assert.deepEqual(g.calls, []);
    fs.mkdirSync(path.join(fx.data, 'tiktok'), { recursive: true });
    fs.writeFileSync(ledgerPath(fx.data, 'tiktok'), JSON.stringify({ channel: 'tiktok', date: '2026-12-12', id: 'bona-tiktok-2026-12-12', kind: 'video', status: 'published', url: 'u', manual: true, at: '2026-12-13T08:00:00Z' }) + '\n');
    const tt = tiktokDeps(fx);
    await assert.rejects(run('tiktok', ttOpts(fx, at(MON, '21:45')), tt.d), e => e.uncertain && /names no video/.test(e.message));
    assert.deepEqual(tt.calls, []);
  });
  // A property line without itemId is not a video line (an old hand settle must not block TikTok's videos).
  assert.deepEqual(publishedVideos([{ channel: 'tiktok', date: '2026-10-21', id: 'bona-tiktok-2026-10-21', kind: 'property', listingId: 'BONA-001', status: 'published' }], 'tiktok'), { ids: new Set(), unknown: [], conflicts: [] });
});

test('r1: dry and render-only TikTok video runs copy the MP4 under <dataDir>/tiktok/dry/ and remove it however they end', async () => {
  await withFixture({}, async fx => {
    approveFixture(fx, ONE, { reviewedAt: '2026-09-15T19:10:00Z' });   // ends 22:10 Riyadh, Mon 14 Dec
    const dry = path.join(fx.data, 'tiktok', 'dry');
    const left = () => (fs.existsSync(dry) ? fs.readdirSync(dry) : []);
    const r = await run('tiktok', ttOpts(fx, at(MON, '21:45'), { dry: true }), tiktokDeps(fx).d);
    assert.equal(r.status, 'dry-run-filled');
    assert.ok(r.files[0].startsWith(dry + path.sep), r.files[0]);
    assert.deepEqual(left(), [], 'dry run: removed');
    const ro = await run('tiktok', ttOpts(fx, at(MON, '21:45'), { renderOnly: true }), tiktokDeps(fx).d);
    assert.equal(ro.status, 'rendered');
    assert.deepEqual(ro.files, [], 'render-only returns no path to the copy it removed');
    assert.deepEqual(left(), [], 'render-only: removed');
    // with the 15-minute margin the approval holds at the pick (21:45) but not at the recheck (21:56): the run throws before the upload
    await assert.rejects(run('tiktok', { ...ttOpts(fx, at(MON, '21:45'), { dry: true }), clock: () => at(MON, '21:56') }, tiktokDeps(fx).d), /approval_expired.*during preflight/);
    assert.deepEqual(left(), [], 'a failed dry run: removed');
    assert.equal(fs.existsSync(ledgerPath(fx.data, 'tiktok')), false);
  });
});

test('r1: an explicit --kind that does not fit the day is kind-mismatch (no heartbeat); --kind video needs autoPublish even with --any-time', async () => {
  await withFixture({}, async fx => {
    approveFixture(fx, ONE);
    for (const [kind, date] of [['video', SUN], ['video', FRI], ['property', MON], ['education', SAT], ['property', FRI], ['education', FRI]]) {
      const x = tiktokDeps(fx, { listings: [] }), lines = [];
      const r = await run('tiktok', ttOpts(fx, at(date, '22:45'), { kind, log: s => lines.push(s) }), x.d);
      assert.deepEqual(r, { status: 'kind-mismatch' }, `${kind} ${date}`);
      assert.match(lines.join('\n'), /does not fit today/);
      assert.deepEqual(x.calls, []);
      assert.equal(browserBeat('tiktok', { result: r, now: at(date, '22:45'), end: at(date, '22:46') }), null, `${kind} ${date}: says nothing`);
    }
    // --any-time overrides the day: a property run on a video day takes the property path.
    const any = tiktokDeps(fx, { listings: [] });
    assert.equal((await run('tiktok', ttOpts(fx, at(MON, '21:45'), { kind: 'property', anyTime: true, dry: true }), any.d)).status, 'skipped-nothing-eligible');
    assert.equal(fs.existsSync(ledgerPath(fx.data, 'tiktok')), false);
  });
  for (const video of [{ autoPublish: ['facebook'] }, { autoPublish: [] }]) {
    await withFixture({ video }, async fx => {
      approveFixture(fx, ONE);
      const x = tiktokDeps(fx), lines = [];
      const r = await run('tiktok', ttOpts(fx, at(SUN, '21:45'), { kind: 'video', anyTime: true, log: s => lines.push(s) }), x.d);
      assert.deepEqual(r, { status: 'kind-mismatch' }, JSON.stringify(video));
      assert.equal(browserBeat('tiktok', { result: r, now: at(SUN, '22:45'), end: at(SUN, '22:46') }), null);
      assert.match(lines.join('\n'), /--kind video refused: tiktok is not in the video policy's autoPublish/);
      assert.deepEqual(x.calls, []);
      assert.equal(fs.existsSync(path.join(fx.data, 'tiktok')), false);
    });
  }
});

test('r1: one approved-folder rule for approve-video and the publishers: <dataDir>/video/approved', () => {
  assert.equal(APPROVED_DIR, path.join(process.env.HOME, 'bona-data', 'video', 'approved'));
  assert.equal(approvedDirFor(dataDir({})), APPROVED_DIR, 'the default is unchanged');
  assert.equal(approvedDirFor(dataDir({ BONA_DATA: '/srv/bona-data' })), '/srv/bona-data/video/approved');
  const lib = pathToFileURL(path.join(ROOT, 'scripts/social/lib/video-approval.mjs')).href;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(lib)}); console.log(m.approvedDirFor())`],
    { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, BONA_DATA: path.join(SCRATCH, 'other-data') } });
  assert.equal(r.stdout.trim(), path.join(SCRATCH, 'other-data', 'video', 'approved'), r.stderr);
  const src = fs.readFileSync(path.join(ROOT, 'scripts/social/approve-video.mjs'), 'utf8');
  assert.match(src, /o\.approvedDir \?\? approvedDirFor\(\)/, 'approve-video writes where the publishers read');
});

test('r1: checkVideo refuses a listing-bound video, a kind the policy or script does not allow, a channel not in the policy, and an unknown MP4 size', async () => {
  await withFixture({}, async fx => {
    approveFixture(fx, ONE);
    const approvals = loadApprovals(fx.root), policy = loadPolicy(fx.root), base = approvals[ONE.id];
    const codes = (record, opts = {}) => checkVideo(ONE.id, { channel: 'facebook', approvals: { [ONE.id]: record }, root: fx.root, now: at(MON, '20:30'), approvedDir: fx.approvedDir, policy, ...opts }).reasons.map(r => r.code);
    assert.deepEqual(codes(base), []);
    assert.ok(codes({ ...base, listingId: 'BONA-001' }).includes('listing_bound'));
    assert.ok(codes({ ...base, property: { id: 'BONA-001' } }).includes('listing_bound'));
    assert.ok(codes({ ...base, kind: 'district-guide' }).includes('kind_not_allowed'), 'not the script\'s kind');
    assert.ok(codes(base, { policy: { ...policy, kinds: ['district-guide'] } }).includes('kind_not_allowed'), 'not in the policy\'s kinds');
    assert.ok(codes(base, { policy: { ...policy, channels: ['instagram', 'tiktok'] } }).includes('channel_not_in_policy'));
    for (const mp4Bytes of [undefined, 0, -1, 1.5, '17']) assert.ok(codes({ ...base, mp4Bytes }).includes('mp4_size_unknown'), String(mp4Bytes));
  });
});

// ------------------------------------------------------------------ PR #127 review round 2
test('r2: a run refused at the click after its window (a late catch-up) still reports down on the last run; only kind-mismatch is silent', async () => {
  // TikTok, a real run: started 23:29 inside the window, the upload ends at 23:31, past it.
  await withFixture({}, async fx => {
    approveFixture(fx, ONE);
    let t = at(MON, '23:29');
    const { d, calls } = tiktokDeps(fx);
    const fill = d.sites.tiktokFill;
    d.sites.tiktokFill = async (...a) => { await fill(...a); t = at(MON, '23:31'); };
    const r = await run('tiktok', { env: fx.env, root: fx.root, now: at(MON, '23:29'), clock: () => t, log: quiet }, d);
    assert.equal(r.status, 'not-due');
    assert.ok(!calls.includes('POST'));
    assert.equal(fs.existsSync(ledgerPath(fx.data, 'tiktok')), false);
    assert.equal(browserBeat('tiktok', { result: r, now: at(MON, '23:29'), end: at(MON, '23:31') })?.status, 'down');
  });
  // The mapping, as on main: not-due inside the window on the last run → down (TikTok 23:29→23:31, LinkedIn 11:59→12:01).
  assert.equal(browserBeat('tiktok', { result: { status: 'not-due', reason: 'outside window' }, now: at(SUN, '23:29'), end: at(SUN, '23:31') })?.status, 'down');
  assert.equal(browserBeat('linkedin', { result: { status: 'not-due', reason: 'outside window' }, now: at(SUN, '11:59'), end: at(SUN, '12:01') })?.status, 'down');
  for (const channel of ['tiktok', 'linkedin']) assert.equal(browserBeat(channel, { result: { status: 'kind-mismatch' }, now: at(SUN, channel === 'tiktok' ? '23:29' : '11:59'), end: at(SUN, channel === 'tiktok' ? '23:31' : '12:01') }), null, channel);
});

test('r2: at the click the approval must last 15 more minutes: one ending 30 s after the intent check is refused, nothing recorded or clicked', async () => {
  await withFixture({}, async fx => {
    // validDays 90 from 19:10:00Z on 15 Sep: the approval ends at 22:10:00 Riyadh on Mon 14 Dec.
    approveFixture(fx, ONE, { reviewedAt: '2026-09-15T19:10:00Z' });
    let t = at(MON, '21:46');
    const { d, calls } = tiktokDeps(fx);
    const fill = d.sites.tiktokFill;
    d.sites.tiktokFill = async (...a) => { await fill(...a); t = new Date(+at(MON, '22:10') - 30_000); };   // 22:09:30
    const r = await run('tiktok', { env: fx.env, root: fx.root, now: at(MON, '21:45'), clock: () => t, log: quiet }, d);
    assert.equal(r.status, 'not-due');
    assert.match(r.reason, /approval_expired/);
    assert.ok(!calls.includes('POST') && calls.includes('discard'));
    assert.equal(fs.existsSync(ledgerPath(fx.data, 'tiktok')), false, 'no intent');
  });
});

test('r2: publishedVideos: a row\'s own v-… id counts with no kind or intent; otherwise only the latest intent before it names the video', () => {
  const ev = (o) => ({ channel: 'tiktok', date: '2026-12-14', id: 'bona-tiktok-2026-12-14', ...o });
  // A standalone hand settle with a valid id, no kind, no intent: counted (as in round 1).
  assert.deepEqual([...publishedVideos([ev({ status: 'published', itemId: 'v-fixture-one', url: 'u' })], 'tiktok').ids], ['v-fixture-one']);
  // v-a failed (confirmed-not-published), then v-b went out under the same attempt id: only v-b is published.
  const r = publishedVideos([
    ev({ kind: 'video', itemId: 'v-a', status: 'intent' }), ev({ kind: 'video', itemId: 'v-a', status: 'confirmed-not-published' }),
    ev({ kind: 'video', itemId: 'v-b', status: 'intent' }), ev({ status: 'published', url: 'u', manual: true }),
  ], 'tiktok');
  assert.deepEqual([...r.ids], ['v-b']);
  assert.deepEqual(r.unknown, []);
  // An intent AFTER the published row does not name it: the row names no video → fail closed.
  const late = publishedVideos([ev({ kind: 'video', status: 'published', url: 'u' }), ev({ kind: 'video', itemId: 'v-c', status: 'intent' })], 'tiktok');
  assert.deepEqual([[...late.ids], late.unknown.length], [[], 1]);
  // Placeholder and missing ids still fall back to the latest intent.
  for (const itemId of [undefined, 'v-…']) assert.deepEqual([...publishedVideos([ev({ kind: 'video', itemId: 'v-d', status: 'intent' }), ev({ status: 'published', ...(itemId ? { itemId } : {}) })], 'tiktok').ids], ['v-d']);
});

// ------------------------------------------------------------------ PR #127 review round 3
test('r3: a settle line naming another video than its intent counts both and stops video days until corrected (Facebook and TikTok)', async () => {
  const conflict = channel => {
    const id = channel === 'facebook' ? `bona-video-fb-${MON}` : `bona-tiktok-${MON}`;
    return [
      { channel, date: MON, id, kind: 'video', itemId: ONE.id, status: 'intent', at: '2026-12-14T17:30:05Z' },
      { channel, date: MON, id, kind: 'video', itemId: ONE.id, status: 'uncertain', at: '2026-12-14T17:31:00Z' },
      { channel, date: MON, id, kind: 'video', itemId: TWO.id, status: 'published', manual: true, at: '2026-12-15T08:00:00Z' },
    ];
  };
  const pv = publishedVideos(conflict('tiktok'), 'tiktok');
  assert.deepEqual([...pv.ids].sort(), [ONE.id, TWO.id].sort(), 'both ids count as published');
  assert.deepEqual(pv.conflicts.map(c => [c.own, c.intent]), [[TWO.id, ONE.id]]);
  // Same id on both, or no intent: as before, no conflict.
  assert.deepEqual(publishedVideos(conflict('tiktok').map(e => ({ ...e, itemId: ONE.id })), 'tiktok').conflicts, []);
  assert.deepEqual(publishedVideos(conflict('tiktok').slice(2), 'tiktok').conflicts, []);
  await withFixture({}, async fx => {
    approveFixture(fx, ONE, { reviewedAt: '2026-12-09T08:00:00Z' });
    approveFixture(fx, TWO, { reviewedAt: '2026-12-10T08:00:00Z' });
    const THREE = fixtureScript('v-fixture-three', 'سؤال المشتري الثالث');   // a third, never posted: still not picked
    fs.writeFileSync(path.join(fx.root, `marketing/video/scripts/${THREE.id}.json`), JSON.stringify(THREE, null, 2));
    approveFixture(fx, THREE, { reviewedAt: '2026-12-11T08:00:00Z' });
    const msg = new RegExp(`settle line bona-[a-z-]+${MON} names ${TWO.id} but its intent names ${ONE.id}; correct the line`);
    fs.mkdirSync(path.join(fx.data, 'daily'), { recursive: true });
    fs.writeFileSync(videoJournal(fx.data), conflict('facebook').map(x => JSON.stringify(x)).join('\n') + '\n');
    const g = graphFake();
    await assert.rejects(videoDaily('facebook', fbOpts(fx, at(WED, '20:30'), g)), e => e.uncertain && msg.test(e.message));
    assert.deepEqual(g.calls, []);
    fs.mkdirSync(path.join(fx.data, 'tiktok'), { recursive: true });
    fs.writeFileSync(ledgerPath(fx.data, 'tiktok'), conflict('tiktok').map(x => JSON.stringify(x)).join('\n') + '\n');
    const tt = tiktokDeps(fx);
    await assert.rejects(run('tiktok', ttOpts(fx, at(WED, '21:45')), tt.d), e => e.uncertain && msg.test(e.message));
    assert.deepEqual(tt.calls, []);
  });
});

test('r3: TikTok passes over a video whose approval ends within the 15-minute margin and posts the next one; Facebook is unchanged', async () => {
  await withFixture({}, async fx => {
    // ONE (older) ends 22:55 Riyadh on Mon 14 Dec: 10 min after a 22:45 pick, inside the margin.
    approveFixture(fx, ONE, { reviewedAt: '2026-09-15T19:55:00Z' });
    approveFixture(fx, TWO, { reviewedAt: '2026-12-10T08:00:00Z' });
    const r = await run('tiktok', ttOpts(fx, at(MON, '22:45')), tiktokDeps(fx).d);
    assert.equal(r.status, 'published');
    assert.equal(r.choice.itemId, TWO.id);
    const intent = readLedger(ledgerPath(fx.data, 'tiktok')).find(x => x.status === 'intent');
    assert.deepEqual(intent.passedOver, [{ id: ONE.id, reasons: ['approval_expired'] }]);
    // Facebook keeps its own rule (it sends right after the check): ONE, still valid at 20:30, goes out there.
    const fb = await videoDaily('facebook', fbOpts(fx, at(MON, '20:30'), graphFake()));
    assert.equal(fb.status, 'published');
    assert.equal(rows(videoJournal(fx.data)).find(x => x.status === 'published').itemId, ONE.id);
  });
});
