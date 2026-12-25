// A video with no listing id in its caption — the way the owner actually sends them.
//
// Real history, 2026-09-06 (group "PDF Bona"): the Knightsbridge brochure PDF at 14:14:07,
// then four captionless mp4 clips at 14:14:19, then four more brochures at 14:16:06. The
// clips belong to the brochure sent 12 seconds before them, not to the ones sent two
// minutes after. `pickListingForVideo` encodes exactly that: nearest PDF in time wins.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { spawnSync } from 'node:child_process';
import { prepareVideo, transcodeArgs, parseProbe, probeArgs, scaleTarget, pickListingForVideo, wakeParkedClip } from '../lib/video.mjs';
import { createState } from '../lib/state.mjs';
import { messageTs, oldestFirst } from '../lib/evolution.mjs';
import * as edits from '../lib/edits.mjs';
import * as msg from '../lib/messages.mjs';
import { holdClipForPoll } from '../lib/video.mjs';
import { loadDaemon } from './daemon-harness.mjs';

const JID = '120363135705763548@g.us';
const T0 = 1757160847; // 2026-09-06 14:14:07 +03 — the Knightsbridge brochure
const job = (id, ts, status, extra = {}) => ({ id, jid: JID, ts, status, fileName: `${id}.pdf`, ...extra });

// bySha256 answers "which listing did this PDF message publish?"
const publishedBy = (map) => (messageId) => map[messageId] || null;

describe('pickListingForVideo — a captionless clip belongs to the nearest brochure', () => {
  it('reproduces 2026-09-06: four clips 12 s after Knightsbridge attach to Knightsbridge, not to the batch two minutes later', () => {
    const jobs = [
      job('KNIGHTS_PDF', T0, 'done'),
      job('KNIGHTS_FLOORPLANS', T0, 'rejected'),
      job('KNIGHTS_SPECS', T0, 'rejected'),
      job('ELVIRA_PDF', T0 + 119, 'done'),
      job('ALHAYAT_PDF', T0 + 119, 'done'),
      job('SADANA_PDF', T0 + 119, 'rejected'),
    ];
    const by = publishedBy({
      KNIGHTS_PDF: { id: 'BONA-W008', slug: 'knightsbridge-villas-meydan-district-11' },
      ELVIRA_PDF: { id: 'BONA-W009', slug: 'elvira-murjan-townhouses-in-al-murjan' },
      ALHAYAT_PDF: { id: 'BONA-W010', slug: 'alhayat-residence-al-salama' },
    });
    const pick = pickListingForVideo({ ts: T0 + 12, jid: JID }, jobs, by);
    assert.equal(pick.kind, 'attach');
    assert.equal(pick.listingId, 'BONA-W008');
    assert.equal(pick.pdfMessageId, 'KNIGHTS_PDF');
    assert.equal(pick.deltaSec, 12);
  });

  it('waits while the nearest brochure is still being published', () => {
    const jobs = [job('PDF_A', T0, 'pending')];
    const pick = pickListingForVideo({ ts: T0 + 10, jid: JID }, jobs, publishedBy({}));
    assert.deepEqual(pick, { kind: 'wait', pdfMessageId: 'PDF_A' });
  });

  it('a clip sent BEFORE its brochure (owner picks the video first) still matches it', () => {
    const jobs = [job('PDF_A', T0 + 30, 'done')];
    const pick = pickListingForVideo({ ts: T0, jid: JID }, jobs, publishedBy({ PDF_A: { id: 'BONA-W011', slug: 'x' } }));
    assert.equal(pick.kind, 'attach');
    assert.equal(pick.listingId, 'BONA-W011');
  });

  it('asks rather than guesses when two different listings are equally close', () => {
    const jobs = [job('PDF_A', T0, 'done'), job('PDF_B', T0 + 20, 'done')];
    const by = publishedBy({ PDF_A: { id: 'BONA-W001', slug: 'a' }, PDF_B: { id: 'BONA-W002', slug: 'b' } });
    const pick = pickListingForVideo({ ts: T0 + 10, jid: JID }, jobs, by);
    assert.equal(pick.kind, 'ambiguous');
    assert.deepEqual([...pick.listingIds].sort(), ['BONA-W001', 'BONA-W002']);
  });

  it('two equally-close PDFs that published the SAME listing (a duplicate send) are not ambiguous', () => {
    const jobs = [job('PDF_A', T0, 'done'), job('PDF_A2', T0 + 20, 'done')];
    const by = publishedBy({ PDF_A: { id: 'BONA-W001', slug: 'a' }, PDF_A2: { id: 'BONA-W001', slug: 'a' } });
    assert.equal(pickListingForVideo({ ts: T0 + 10, jid: JID }, jobs, by).kind, 'attach');
  });

  it('finds nothing outside the window, in another group, or when the only brochure was rejected', () => {
    const by = publishedBy({ PDF_A: { id: 'BONA-W001', slug: 'a' } });
    assert.equal(pickListingForVideo({ ts: T0 + 3600, jid: JID }, [job('PDF_A', T0, 'done')], by).kind, 'none');
    assert.equal(pickListingForVideo({ ts: T0 + 10, jid: 'other@g.us' }, [job('PDF_A', T0, 'done')], by).kind, 'none');
    assert.equal(pickListingForVideo({ ts: T0 + 10, jid: JID }, [job('PDF_A', T0, 'rejected')], by).kind, 'none');
    assert.equal(pickListingForVideo({ ts: T0 + 10, jid: JID }, [], by).kind, 'none');
  });

  it('never matches a video to another video job, and falls back to the job\'s `at` when it has no `ts`', () => {
    const at = new Date((T0 + 5) * 1000).toISOString();
    const jobs = [
      { id: 'OLD_PDF', jid: JID, at, status: 'done', fileName: 'old.pdf' }, // pre-ts job record
      { id: 'OTHER_VIDEO', jid: JID, ts: T0 + 6, status: 'done', kind: 'video' },
    ];
    const pick = pickListingForVideo({ ts: T0 + 10, jid: JID }, jobs, publishedBy({ OLD_PDF: { id: 'BONA-W003', slug: 'c' } }));
    assert.equal(pick.kind, 'attach');
    assert.equal(pick.listingId, 'BONA-W003');
  });

  it('a done brochure the state can no longer resolve to a listing is skipped, not matched to nothing', () => {
    const jobs = [job('LOST', T0, 'done'), job('PDF_B', T0 + 40, 'done')];
    const pick = pickListingForVideo({ ts: T0 + 10, jid: JID }, jobs, publishedBy({ PDF_B: { id: 'BONA-W002', slug: 'b' } }));
    assert.equal(pick.kind, 'attach');
    assert.equal(pick.listingId, 'BONA-W002');
  });
});

describe('wakeParkedClip — a parked clip comes back once per reason, never on every poll', () => {
  const WAIT = 30 * 60 * 1000;
  const at = (sec) => new Date(sec * 1000).toISOString();
  const parked = (extra = {}) => ({ id: 'VID', jid: JID, kind: 'video', status: 'pending', waitSince: at(T0 + 12), ...extra });

  it('keeps waiting while the named brochure is still publishing, wakes once it has answered', () => {
    const jobs = [job('PDF_A', T0, 'pending')];
    assert.equal(wakeParkedClip(parked({ waitingFor: 'PDF_A' }), jobs, { now: (T0 + 60) * 1000, waitMs: WAIT }).wake, false);
    jobs[0].status = 'done';
    assert.deepEqual(wakeParkedClip(parked({ waitingFor: 'PDF_A' }), jobs, { now: (T0 + 60) * 1000, waitMs: WAIT }), { wake: true, reason: 'brochure-done' });
    assert.equal(wakeParkedClip(parked({ waitingFor: 'PDF_GONE' }), jobs, { now: (T0 + 60) * 1000, waitMs: WAIT }).reason, 'brochure-gone');
  });

  // Codex review 2026-09-06: without tracking, one rejected PDF that arrived after the clip was
  // parked satisfied "a newer brochure exists" on every poll — a requeue loop until expiry. And
  // a timestamp cursor could skip a brochure whose `at` equalled it, so it is ids, not a time.
  it('with nothing to wait on, wakes ONCE per new brochure, tracked by id', () => {
    const jobs = [{ ...job('PDF_LATER', T0 + 40, 'rejected'), at: at(T0 + 45) }];
    const first = wakeParkedClip(parked(), jobs, { now: (T0 + 90) * 1000, waitMs: WAIT });
    assert.equal(first.wake, true);
    assert.equal(first.reason, 'new-brochure');
    assert.deepEqual(first.seen, ['PDF_LATER']);
    // index.mjs stores that list on the job; the same rejected PDF must not wake it again.
    const again = wakeParkedClip(parked({ wakeSeen: first.seen }), jobs, { now: (T0 + 110) * 1000, waitMs: WAIT });
    assert.deepEqual(again, { wake: false, reason: 'nothing-new' });
    // A brochure with the SAME `at` as the first (two PDFs polled in one tick) still wakes it.
    jobs.push({ ...job('PDF_TWIN', T0 + 40, 'pending'), at: at(T0 + 45) });
    const twin = wakeParkedClip(parked({ wakeSeen: first.seen }), jobs, { now: (T0 + 120) * 1000, waitMs: WAIT });
    assert.equal(twin.wake, true);
    assert.deepEqual(twin.seen, ['PDF_LATER', 'PDF_TWIN']);
    // A brochure whose `at` equals waitSince itself counts as new (inclusive), one before it does not.
    assert.equal(wakeParkedClip(parked(), [{ ...job('PDF_SAME_MS', T0 + 12, 'done'), at: at(T0 + 12) }], { now: (T0 + 60) * 1000, waitMs: WAIT }).wake, true);
    assert.equal(wakeParkedClip(parked(), [{ ...job('PDF_BEFORE', T0, 'done'), at: at(T0 + 11) }], { now: (T0 + 60) * 1000, waitMs: WAIT }).wake, false);
  });

  it('ignores other video jobs and other groups when looking for a new brochure', () => {
    const jobs = [
      { id: 'V2', jid: JID, kind: 'video', status: 'pending', at: at(T0 + 50) },
      { ...job('PDF_ELSEWHERE', T0 + 50, 'done'), jid: 'other@g.us', at: at(T0 + 50) },
    ];
    assert.equal(wakeParkedClip(parked(), jobs, { now: (T0 + 90) * 1000, waitMs: WAIT }).wake, false);
  });

  it('wakes on expiry whatever else is true, and never wakes a clip that is not parked', () => {
    assert.deepEqual(wakeParkedClip(parked({ waitingFor: 'PDF_A' }), [job('PDF_A', T0, 'pending')], { now: (T0 + 12) * 1000 + WAIT + 1, waitMs: WAIT }), { wake: true, reason: 'expired' });
    assert.equal(wakeParkedClip({ id: 'V', kind: 'video', status: 'pending' }, [], { waitMs: WAIT }).wake, false);
  });

  it('index.mjs persists the wake list it is handed', () => {
    const src = fs.readFileSync(new URL('../index.mjs', import.meta.url), 'utf8');
    const rq = src.slice(src.indexOf('function requeueWaitingVideos('), src.indexOf('// ---------------------------------------------------------------- queue'));
    assert.match(rq, /wakeParkedClip\(job, Object\.values\(state\.raw\.jobs/);
    assert.match(rq, /wakeSeen: w\.seen/);
  });
});

describe('state — video jobs and the message → listing lookup', () => {
  let dir;
  let file;
  before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-video-state-')); file = path.join(dir, 'intake-state.json'); });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('publishedByMessage answers from bySha256, and null for an unknown message', () => {
    const s = createState(file);
    s.completePublish({ sha: 'a'.repeat(64), messageId: 'PDF_A', id: 'BONA-W001', slug: 'a', url: 'https://bona.azoz.uk/properties/a/' });
    assert.equal(s.publishedByMessage('PDF_A').id, 'BONA-W001');
    assert.equal(s.publishedByMessage('nope'), null);
  });

  it('a video job is durable like a PDF job and keeps its kind, timestamp and wait target across a reload', () => {
    const s = createState(file);
    s.addJob({ id: 'VID_1', jid: JID, kind: 'video', ts: T0 + 12, caption: '' });
    s.markSeen('VID_1');
    s.updateJob('VID_1', { waitingFor: 'PDF_A', waitSince: '2026-09-06T11:14:30.000Z' });
    const back = createState(file).pendingJobs().find((j) => j.id === 'VID_1');
    assert.equal(back.kind, 'video');
    assert.equal(back.ts, T0 + 12);
    assert.equal(back.waitingFor, 'PDF_A');
    assert.equal(back.status, 'pending');
  });

  it('completeVideo closes the job in one write with what it produced, and clears any wait', () => {
    const s = createState(file);
    s.addJob({ id: 'VID_2', jid: JID, kind: 'video', ts: T0 + 12 });
    s.updateJob('VID_2', { waitingFor: 'PDF_A', waitSince: '2026-09-06T11:14:30.000Z' });
    const done = s.completeVideo({ messageId: 'VID_2', id: 'BONA-W008', src: '/listings/k/v-01.mp4' });
    assert.equal(done.status, 'done');
    assert.equal(done.listingId, 'BONA-W008');
    assert.equal(done.videoSrc, '/listings/k/v-01.mp4');
    assert.equal(done.waitingFor, null);
    assert.equal(createState(file).pendingJobs().some((j) => j.id === 'VID_2'), false, 'never replayed again');
    assert.equal(s.completeVideo({ messageId: 'unknown' }), null);
  });

  // Codex review 2026-09-06: publishEdit pushed, onPushed closed the job, then the WhatsApp
  // reply threw → drain() called failJob(), which reopened a finished publish as `pending`.
  it('failJob never reopens a job that is already closed — a reply failing after the push is not a failed publish', () => {
    const s = createState(file);
    s.addJob({ id: 'VID_3', jid: JID, kind: 'video', ts: T0 });
    s.completeVideo({ messageId: 'VID_3', id: 'BONA-W008', src: '/listings/k/v-01.mp4' });
    const after = s.failJob('VID_3', 'sendText: HTTP 500');
    assert.equal(after.status, 'done');
    assert.equal(after.attempts, 0);
    assert.equal(after.lastError, undefined);
    assert.equal(createState(file).pendingJobs().some((j) => j.id === 'VID_3'), false);
    // The same rule protects a rejected PDF whose reply failed.
    s.addJob({ id: 'PDF_R', jid: JID });
    s.finishJob('PDF_R', 'rejected');
    assert.equal(s.failJob('PDF_R', 'boom').status, 'rejected');
    // And a job still in flight still fails normally.
    s.addJob({ id: 'VID_4', jid: JID, kind: 'video', ts: T0 });
    assert.equal(s.failJob('VID_4', 'boom').status, 'pending');
    assert.equal(s.failJob('VID_4', 'boom').attempts, 2);
  });

  it('forgetSeen lets a dropped message be picked up again — the recovery path for clips the old daemon swallowed', () => {
    const s = createState(file);
    s.markSeen('VID_OLD');
    s.addJob({ id: 'VID_OLD', jid: JID, kind: 'video', ts: T0 });
    s.finishJob('VID_OLD', 'rejected');
    assert.equal(s.forgetSeen(['VID_OLD', 'never-seen']), 1);
    const back = createState(file);
    assert.equal(back.hasSeen('VID_OLD'), false);
    assert.equal(back.getJob('VID_OLD'), null, 'the stale job record goes too, so the replay starts clean');
  });
});

describe('edits.addVideo — a replay or a re-send of the same clip is a no-op, never a second copy', () => {
  // The dedupe is on the STORED bytes — the transcoded file, not the download — because that
  // is what a replay would write a second time. ffmpeg is deterministic for a given input and
  // settings, so the same clip re-prepared hashes the same.
  it('returns `duplicate` for identical stored bytes and writes nothing', () => {
    const slug = 'dup-villa';
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-video-dup-'));
    const media = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-video-media-'));
    const prepared = (name, bytes) => {
      const file = path.join(media, `${name}.mp4`);
      const poster = path.join(media, `${name}.jpg`);
      fs.writeFileSync(file, bytes);
      fs.writeFileSync(poster, `poster of ${name}`);
      return { file, poster };
    };
    try {
      const inbox = path.join(tmp, 'scripts', 'curate', 'inbox');
      fs.mkdirSync(inbox, { recursive: true });
      fs.writeFileSync(path.join(inbox, `${slug}.json`), JSON.stringify({ id: 'BONA-W030', slug, title: { en: 'Dup Villa', ar: 'x' }, images: [], videos: [] }));
      const clip = 'the same walkthrough, byte for byte';
      const first = edits.addVideo(tmp, 'BONA-W030', prepared('one', clip));
      assert.equal(first.duplicate, undefined);
      assert.deepEqual(first.listing.videos, [{ src: `/listings/${slug}/v-01.mp4`, poster: `/listings/${slug}/v-01-poster.jpg` }]);

      const again = edits.addVideo(tmp, 'BONA-W030', prepared('one-again', clip));
      assert.equal(again.duplicate, true);
      assert.equal(again.video.src, `/listings/${slug}/v-01.mp4`, 'points at the copy that is already there');
      assert.deepEqual(again.listing.videos, [{ src: `/listings/${slug}/v-01.mp4`, poster: `/listings/${slug}/v-01-poster.jpg` }], 'no second entry');
      assert.deepEqual(fs.readdirSync(path.join(tmp, 'public', 'listings', slug)).sort(), ['v-01-poster.jpg', 'v-01.mp4'], 'no second file');

      const different = edits.addVideo(tmp, 'BONA-W030', prepared('two', 'a different clip of the same length!!'));
      assert.equal(different.duplicate, undefined);
      assert.equal(different.video.src, `/listings/${slug}/v-02.mp4`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(media, { recursive: true, force: true });
    }
  });

  it('sha256File hashes a file a megabyte at a time — the clip is never a Buffer', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-video-hash-'));
    try {
      // Bigger than the 1 MB read buffer, so the chunked loop really runs more than once.
      const bytes = Buffer.alloc(3 * 1024 * 1024 + 7, 0xab);
      const file = path.join(dir, 'clip.mp4');
      fs.writeFileSync(file, bytes);
      assert.equal(edits.sha256File(file), crypto.createHash('sha256').update(bytes).digest('hex'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('index.mjs — the video job closes inside the lock, after the push, like a PDF', () => {
  it('uses publishEdit\'s onPushed hook with completeVideo, never a separate finishJob after the reply', () => {
    const src = fs.readFileSync(new URL('../index.mjs', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('async function handleVideo('), src.indexOf('async function publishEdit('));
    assert.match(fn, /onPushed: \(r\) => state\.completeVideo\(/, 'the close rides on the push');
    assert.ok(!/finishJob\(messageId, 'done'\)/.test(fn), 'no second write after the fact');
    const pe = src.slice(src.indexOf('async function publishEdit('), src.indexOf('async function handleCommand('));
    const push = pe.indexOf('gitCommitPush(');
    const hook = pe.indexOf('onPushed(res)');
    const say = pe.indexOf('reply(jid, replyText(res))');
    assert.ok(push > 0 && push < hook && hook < say, 'push, then the durable close, then — and only then — the reply');
  });
});

describe('poll ordering and timestamps — the brochure is handled before the clip sent after it', () => {
  // Codex review 2026-09-06: with messageTimestamp absent, the old `Number(x || 0)` comparator
  // kept Evolution's newest-first order, so the clip was handled before its PDF job existed
  // and was rejected instead of parked.
  it('messageTs reads a number, a numeric string, milliseconds, or the Baileys Long — and null when absent', () => {
    assert.equal(messageTs({ messageTimestamp: 1757160847 }), 1757160847);
    assert.equal(messageTs({ messageTimestamp: '1757160847' }), 1757160847);
    assert.equal(messageTs({ messageTimestamp: 1757160847000 }), 1757160847, 'milliseconds are tolerated');
    assert.equal(messageTs({ messageTimestamp: { low: 1757160847, high: 0, unsigned: true } }), 1757160847);
    assert.equal(messageTs({ messageTimestamp: null }), null);
    assert.equal(messageTs({}), null);
    assert.equal(messageTs({ messageTimestamp: 'soon' }), null);
  });

  it('oldestFirst sorts by timestamp, and reverses the API order (newest-first) when timestamps are missing', () => {
    const pdf = { key: { id: 'PDF' }, messageTimestamp: 100 };
    const clip = { key: { id: 'CLIP' }, messageTimestamp: 112 };
    assert.deepEqual(oldestFirst([clip, pdf]).map((r) => r.key.id), ['PDF', 'CLIP']);
    // No timestamps at all: Evolution handed us [newest … oldest]; we must handle oldest first.
    assert.deepEqual(oldestFirst([{ key: { id: 'CLIP' } }, { key: { id: 'PDF' } }]).map((r) => r.key.id), ['PDF', 'CLIP']);
    // Long-shaped timestamps sort like numbers.
    const a = { key: { id: 'A' }, messageTimestamp: { low: 200, high: 0 } };
    const b = { key: { id: 'B' }, messageTimestamp: { low: 150, high: 0 } };
    assert.deepEqual(oldestFirst([a, b]).map((r) => r.key.id), ['B', 'A']);
    assert.deepEqual(oldestFirst([]), []);
  });

  it('index.mjs parks a fresh unmatched clip instead of rejecting it, and falls back through ts → job.ts → job.at', () => {
    const src = fs.readFileSync(new URL('../index.mjs', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('async function handleVideo('), src.indexOf('async function publishEdit('));
    assert.match(fn, /messageTs\(record\) \?\? job\?\.ts \?\? \(job\?\.at/, 'three-step timestamp fallback');
    assert.match(fn, /pick\.kind === 'wait' \|\| \(pick\.kind === 'none' && freshClip\)/, 'a fresh clip with no brochure yet waits');
    assert.match(src, /oldestFirst\(records\.filter/, 'the poll handles oldest first');
    const rq = src.slice(src.indexOf('function requeueWaitingVideos('), src.indexOf('// ---------------------------------------------------------------- queue'));
    assert.match(rq, /if \(job\.kind !== 'video' \|\| !job\.waitSince\) continue;/, 'a parked clip is found by waitSince, with or without a named brochure');
  });

  // The owner's rule: "it should know which video is for which property; I shouldn't be
  // picking anything." The chain is caption id → burst rule → the clip's own frames → park →
  // ask. The content matcher sits exactly where pickListingForVideo gives up, BEFORE the park.
  it('index.mjs tries the content matcher where the burst rule returns `none`, before the freshClip park, once per clip', () => {
    const src = fs.readFileSync(new URL('../index.mjs', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('async function handleVideo('), src.indexOf('async function publishEdit('));
    const caption = fn.indexOf('findListingId(caption)');
    const burst = fn.indexOf('pickListingForVideo(');
    const content = fn.indexOf("pick.kind === 'none' && !job?.contentTried");
    const park = fn.indexOf('const freshClip =');
    const ask = fn.indexOf('msg.videoUnsure(');
    assert.ok(caption >= 0 && caption < burst, 'an id in the caption is answered before anything is worked out');
    assert.ok(burst < content, 'the burst rule (free) runs before the model call');
    assert.ok(content > 0 && content < park, 'the content matcher runs BEFORE the clip is parked');
    assert.ok(park < ask, 'and the park comes before the one line that gives up');
    assert.match(fn, /matchVideoToListing\(/, 'lib/video-match.mjs does the looking');
    assert.match(fn, /state\.updateJob\(messageId, \{ contentTried: true \}\);[\s\S]{0,200}matchVideoToListing/, 'the "already paid for" flag is written BEFORE the call, so a crash inside it cannot buy a second one');
    assert.match(fn, /verdict\.kind === 'match'/, 'only a match attaches');
    assert.ok(!/verdict\.listingId\s*\|\|/.test(fn), 'an ambiguous verdict never falls back to its own best guess');
  });

  // Nothing raw goes into the repo, and nothing big goes through memory.
  it('index.mjs transcodes and posters the clip before addVideo, and hands over paths, not a Buffer', () => {
    const src = fs.readFileSync(new URL('../index.mjs', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('async function handleVideo('), src.indexOf('async function publishEdit('));
    const prepare = fn.indexOf('prepareVideo(');
    const add = fn.indexOf('edits.addVideo(');
    assert.ok(prepare > 0 && prepare < add, 'the transcode happens before the listing is edited');
    assert.match(fn, /edits\.addVideo\(cfg\.repo, id, \{ file: prepared\.file, poster: prepared\.poster \}\)/, 'paths, never bytes');
    assert.match(fn, /prepared\.reason === 'too-large'[\s\S]{0,120}videoStillTooLarge/, 'a clip that will not fit is refused, not committed');
    assert.ok(!/fs\.readFileSync\(videoPath\)/.test(fn), 'the clip is never read into a Buffer');
  });
});

// bona.u20.race.1 — the owner sometimes sends the clip seconds BEFORE its brochure. A poll that
// falls between the two brings the clip alone, and the nearest brochure the state knows is an
// older one, of another listing. No command takes a video off a listing again.
describe('holdClipForPoll — a just-sent clip waits one poll before it takes an OLDER brochure', () => {
  const POLL = 20000;
  const WAIT = 30 * 60 * 1000;
  const at = (sec) => new Date(sec * 1000).toISOString();
  const now = (T0 + 5) * 1000; // the clip is handled 5 s after it was sent
  const older = { kind: 'attach', listingId: 'BONA-W010', pdfMessageId: 'PDF_OLD', deltaSec: 300, pdfTs: T0 - 300 };
  const clipJob = (extra = {}) => ({ id: 'VID', jid: JID, kind: 'video', status: 'pending', ts: T0, ...extra });

  it('pickListingForVideo says when the brochure it attaches to was sent', () => {
    const pick = pickListingForVideo({ ts: T0, jid: JID }, [job('PDF_OLD', T0 - 300, 'done')], publishedBy({ PDF_OLD: { id: 'BONA-W010', slug: 'o' } }));
    assert.equal(pick.kind, 'attach');
    assert.equal(pick.pdfTs, T0 - 300);
  });

  it('holds a clip handled within one poll of being sent, when its nearest brochure was sent before it', () => {
    assert.equal(holdClipForPoll({ ts: T0 }, older, clipJob(), { now, pollMs: POLL }), true);
    assert.equal(holdClipForPoll({ ts: T0 }, older, clipJob(), { now: (T0 + 20) * 1000, pollMs: POLL }), true, 'exactly one poll old still counts');
  });

  it('does not hold an older clip, a clip whose brochure came after it, a pick that attaches nothing, or a clip that had its poll', () => {
    assert.equal(holdClipForPoll({ ts: T0 }, older, clipJob(), { now: (T0 + 21) * 1000, pollMs: POLL }), false, 'older than one poll: a brochure sent just behind it is polled already');
    assert.equal(holdClipForPoll({ ts: T0 }, { ...older, pdfTs: T0 + 3 }, clipJob(), { now, pollMs: POLL }), false, 'the brochure came after the clip: that is its brochure');
    assert.equal(holdClipForPoll({ ts: T0 }, { ...older, pdfTs: T0 }, clipJob(), { now, pollMs: POLL }), false, 'the same second is not "before"');
    for (const kind of ['wait', 'none', 'ambiguous']) assert.equal(holdClipForPoll({ ts: T0 }, { kind }, clipJob(), { now, pollMs: POLL }), false, kind);
    assert.equal(holdClipForPoll({ ts: T0 }, older, clipJob({ pollHeld: true }), { now, pollMs: POLL }), false, 'once per clip');
    assert.equal(holdClipForPoll({ ts: T0 }, older, null, { now, pollMs: POLL }), false, 'no durable job to park');
    assert.equal(holdClipForPoll({ ts: T0 }, { ...older, pdfTs: undefined }, clipJob(), { now, pollMs: POLL }), false, 'no send time for the brochure');
  });

  it('a clip still on hold stays held when it is handled again before its poll (a replay after a restart)', () => {
    assert.equal(holdClipForPoll({ ts: T0 }, older, clipJob({ pollHold: at(T0 + 5) }), { now: (T0 + 400) * 1000, pollMs: POLL }), true);
  });

  it('wakeParkedClip brings a held clip back after a NEWER poll of its group, not after the poll that brought it', () => {
    const held = clipJob({ waitSince: at(T0 + 5), pollHold: at(T0 + 5) });
    const opts = { now: (T0 + 6) * 1000, waitMs: WAIT };
    assert.deepEqual(wakeParkedClip(held, [], { ...opts, polledAt: (T0 + 4) * 1000 }), { wake: false, reason: 'poll-hold' });
    assert.deepEqual(wakeParkedClip(held, [], { ...opts, polledAt: (T0 + 5) * 1000 }), { wake: false, reason: 'poll-hold' }, 'the same millisecond is still its own poll');
    assert.deepEqual(wakeParkedClip(held, [], opts), { wake: false, reason: 'poll-hold' }, 'no poll yet in this run (just restarted)');
    assert.deepEqual(wakeParkedClip(held, [], { ...opts, polledAt: (T0 + 25) * 1000 }), { wake: true, reason: 'poll-hold-over' });
    // A brochure job written down after the hold does not wake it early: only the poll does.
    const later = [{ ...job('PDF_LATER', T0 + 8, 'pending'), at: at(T0 + 9) }];
    assert.deepEqual(wakeParkedClip(held, later, { ...opts, now: (T0 + 10) * 1000, polledAt: (T0 + 4) * 1000 }), { wake: false, reason: 'poll-hold' });
    assert.equal(wakeParkedClip(held, [], { now: (T0 + 5) * 1000 + WAIT + 1, waitMs: WAIT }).reason, 'expired', 'the wait limit still ends it');
  });
});

// The same, end to end: index.mjs's own pollGroup / enqueue / drain / handlePdf / handleVideo on a
// temp clone and a temp state file (test/daemon-harness.mjs). Fakes: WhatsApp, git, the brochure
// pipeline, the content matcher and ffmpeg. P1 is a brochure published 5 minutes earlier.
describe('index.mjs on fakes — a clip sent seconds before its brochure goes to THAT brochure', () => {
  const GROUP = { id: JID };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nowSec = () => Math.floor(Date.now() / 1000);
  const NEW = { id: 'BONA-W011', slug: 'new-villa' };

  async function world(run) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-video-daemon-'));
    try {
      const repo = path.join(tmp, 'repo');
      const data = path.join(tmp, 'data');
      const inbox = path.join(repo, 'scripts', 'curate', 'inbox');
      fs.mkdirSync(inbox, { recursive: true });
      fs.mkdirSync(data, { recursive: true });
      const cfg = {
        repo, data, intakeDir: path.join(data, 'intake'), statePath: path.join(data, 'intake-state.json'), lockPath: path.join(data, 'intake.lock'),
        ownerJid: '966500000000@s.whatsapp.net', sendReplies: true, pollMs: 20000, lockWaitMs: 5000, liveCheckMs: 1000,
        gitRemote: 'origin', gitBranch: 'main', maxPdfMb: 150, maxVideoMb: 25, maxVideoInputMb: 200,
        videoWindowMin: 15, videoWaitMin: 30, videoMatchListings: 15, videoMatchConfidence: 0.75,
      };
      const writeListing = (id, slug) => fs.writeFileSync(path.join(inbox, `${slug}.json`), JSON.stringify({ id, slug, title: { en: slug, ar: slug }, images: [], videos: [], price: { onRequest: true } }));
      const w = {
        cfg,
        sent: [],        // every reply to the group
        commits: [],     // every commit message "pushed"
        modelCalls: [],  // every content-matcher call
        publishAs: {},   // PDF message id -> the listing the fake pipeline publishes for it
        chat: [],        // newest first, the way Evolution answers
        videosOf: (slug) => JSON.parse(fs.readFileSync(path.join(inbox, `${slug}.json`), 'utf8')).videos,
        say: (id, ts, message) => w.chat.unshift({ key: { id, fromMe: true, remoteJid: JID }, messageTimestamp: ts, message }),
        sendPdf: (id, ts) => w.say(id, ts, { documentMessage: { mimetype: 'application/pdf', fileName: `${id}.pdf`, fileLength: 2048 } }),
        sendClip: (id, ts) => w.say(id, ts, { videoMessage: { mimetype: 'video/mp4', fileLength: 4096 } }),
        /** A brochure sent at `ts` and published long before the daemon under test starts. */
        publishedEarlier(ts, { messageId = 'P1', id = 'BONA-W010', slug = 'older-villa' } = {}) {
          writeListing(id, slug);
          const s = createState(cfg.statePath);
          s.addJob({ id: messageId, jid: JID, fileName: `${messageId}.pdf`, ts });
          s.markSeen(messageId);
          s.completePublish({ sha: crypto.createHash('sha256').update(messageId).digest('hex'), messageId, id, slug, url: `https://bona.invalid/properties/${slug}/` });
        },
        /** A daemon on this clone and state file; call it again for "after a restart". */
        boot: () => loadDaemon({ cfg, evo, fakes }),
      };
      const evo = {
        findMessages: async () => ({ records: [...w.chat], pages: 1 }),
        sendText: async (jid, text) => { w.sent.push(text); },
        downloadMedia: async (key) => ({ buffer: Buffer.from(`bytes of ${key.id}`), fileName: `${key.id}.pdf` }),
      };
      const fakes = {
        './lib/pipeline.mjs': {
          processPdf: async ({ meta }) => {
            const p = w.publishAs[meta.messageId];
            writeListing(p.id, p.slug);
            return { id: p.id, slug: p.slug, url: `https://bona.invalid/properties/${p.slug}/`, listing: { id: p.id, slug: p.slug, title: { en: p.slug }, images: [], price: { onRequest: true } }, warnings: [] };
          },
        },
        './lib/publish.mjs': {
          assertCleanTree: async () => ({ recovered: false }),
          gitPull: async () => {},
          rebuild: async () => {},
          gitCommitPush: async (r, message) => { w.commits.push(message); return { sha: 'f'.repeat(40), staged: [] }; },
          resetTree: async () => true,
          waitForLive: async () => true,
        },
        './lib/video.mjs': {
          // ffmpeg's stand-in: the "transcoded" clip is the download, copied.
          prepareVideo: async ({ input, outDir }) => {
            fs.mkdirSync(outDir, { recursive: true });
            const file = path.join(outDir, 'clip.mp4');
            fs.copyFileSync(input, file);
            return { ok: true, file, poster: null, bytes: fs.statSync(file).size, width: 1280, height: 720, durationSec: 5, passes: [] };
          },
        },
        './lib/video-match.mjs': {
          candidateListings: () => [{ id: 'BONA-W010', slug: 'older-villa', title: 'older-villa', place: '', project: '', thumbs: [] }],
          matchVideoToListing: async ({ videoPath }) => {
            w.modelCalls.push(videoPath);
            return { kind: 'ambiguous', listingId: null, confidence: 0.2, candidates: ['BONA-W010'], frames: 4, why: 'not sure' };
          },
        },
      };
      await run(w);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  it('clip, then its brochure 3 s later, both in ONE poll: the clip waits for that brochure and lands on its listing', async () => {
    await world(async (w) => {
      const t = nowSec();
      w.publishedEarlier(t - 300);
      w.sendClip('V2', t - 5);
      w.sendPdf('P2', t - 2);
      w.publishAs.P2 = NEW;
      const d = await w.boot();
      await d.tick(GROUP);
      await d.idle();
      assert.deepEqual(w.videosOf('older-villa'), [], 'nothing goes onto the listing of the brochure sent 5 minutes earlier');
      assert.equal(d.state.getJob('P2').status, 'done');
      assert.equal(d.state.getJob('V2').status, 'pending');
      assert.equal(d.state.getJob('V2').waitingFor, 'P2', 'the clip saw its own brochure, although the brochure came second in the batch');
      await d.tick(GROUP); // the next poll: that brochure has answered
      await d.idle();
      assert.equal(d.state.getJob('V2').listingId, 'BONA-W011');
      assert.equal(w.videosOf('new-villa').length, 1);
      assert.deepEqual(w.videosOf('older-villa'), []);
      assert.deepEqual(w.commits.filter((c) => c.startsWith('intake: video')), ['intake: video (BONA-W011)']);
      assert.ok(w.sent.some((x) => /Matched to the brochure sent within 3 s/.test(x)), w.sent.join(' | '));
      assert.equal(w.modelCalls.length, 0);
    });
  });

  it('catch-up after a pause: an old clip and the brochure sent 3 s after it are one batch, and the clip is not turned away', async () => {
    await world(async (w) => {
      const t = nowSec() - 40 * 60; // both were sent 40 minutes ago, while intake was paused
      w.sendClip('V2', t);
      w.sendPdf('P2', t + 3);
      w.publishAs.P2 = NEW;
      const d = await w.boot();
      await d.tick(GROUP, { since: t - 300 });
      await d.idle();
      assert.equal(d.state.getJob('V2').status, 'pending', 'not closed with "Which listing is this video for?"');
      assert.equal(d.state.getJob('V2').waitingFor, 'P2');
      assert.equal(w.modelCalls.length, 0, 'and no model call is spent on a clip whose brochure is in the same batch');
      await d.tick(GROUP);
      await d.idle();
      assert.equal(d.state.getJob('V2').listingId, 'BONA-W011');
      assert.equal(w.videosOf('new-villa').length, 1);
      assert.ok(!w.sent.some((x) => x.startsWith('✋')), w.sent.join(' | '));
      assert.equal(w.modelCalls.length, 0);
    });
  });

  it('clip alone in one poll, its brochure in the NEXT one: held one poll without a word, then matched to its own brochure', async () => {
    await world(async (w) => {
      const t = nowSec();
      w.publishedEarlier(t - 300);
      w.sendClip('V2', t - 1);
      const d = await w.boot();
      await d.tick(GROUP); // tick() also runs requeueWaitingVideos(): the poll that brought the clip must not release it
      await d.idle();
      assert.deepEqual(w.videosOf('older-villa'), [], 'not attached to the brochure sent 5 minutes before it');
      assert.ok(d.state.getJob('V2').pollHold, 'parked for one poll');
      assert.equal(d.state.getJob('V2').status, 'pending');
      assert.deepEqual(w.sent, [], 'a wait of one poll says nothing to the group');
      await sleep(5);
      w.sendPdf('P2', t + 2);
      w.publishAs.P2 = NEW;
      await d.tick(GROUP);
      await d.idle();
      const clip = d.state.getJob('V2');
      assert.equal(clip.listingId, 'BONA-W011');
      assert.equal(clip.pollHold, null);
      assert.equal(clip.pollHeld, true);
      assert.equal(w.videosOf('new-villa').length, 1);
      assert.deepEqual(w.videosOf('older-villa'), []);
      assert.equal(w.modelCalls.length, 0);
    });
  });

  it('held clip and no brochure follows: one more poll, then it goes to the older brochure as before, held only once', async () => {
    await world(async (w) => {
      const t = nowSec();
      w.publishedEarlier(t - 300);
      w.sendClip('V2', t - 1);
      const d = await w.boot();
      await d.tick(GROUP);
      await d.idle();
      assert.deepEqual(w.videosOf('older-villa'), []);
      assert.ok(d.state.getJob('V2').pollHold);
      await sleep(5);
      await d.pollGroup(GROUP);  // nothing new
      d.requeueWaitingVideos();  // its enqueue() starts the worker by itself: only a poll batch holds it back
      await d.idle();
      const clip = d.state.getJob('V2');
      assert.equal(clip.listingId, 'BONA-W010');
      assert.equal(clip.pollHeld, true);
      assert.equal(w.videosOf('older-villa').length, 1);
      assert.ok(w.sent.some((x) => /Matched to the brochure sent within 299 s/.test(x)), w.sent.join(' | '));
      assert.equal(d.events.filter((e) => e.event === 'video.held_one_poll').length, 1);
    });
  });

  it('a restart while the clip is held: the start-up replay keeps it parked until its group has been polled', async () => {
    await world(async (w) => {
      const t = nowSec();
      w.publishedEarlier(t - 300);
      w.sendClip('V2', t - 1);
      const first = await w.boot();
      await first.tick(GROUP);
      await first.idle();
      assert.ok(first.state.getJob('V2').pollHold);
      await sleep(5);
      const d = await w.boot(); // a new daemon on the same state file
      d.replayPendingJobs();    // main() does this before its first poll
      await d.idle();
      assert.deepEqual(w.videosOf('older-villa'), [], 'the replay does not attach it before a poll');
      assert.ok(d.state.getJob('V2').pollHold);
      w.sendPdf('P2', t + 2);
      w.publishAs.P2 = NEW;
      await d.tick(GROUP);
      await d.idle();
      assert.equal(d.state.getJob('V2').listingId, 'BONA-W011');
      assert.deepEqual(w.videosOf('older-villa'), []);
    });
  });

  it('brochure first, clip 12 s later, one batch: as before, attached as soon as the brochure is published, no hold', async () => {
    await world(async (w) => {
      const t = nowSec() - 120; // the usual order; the batch is handled two minutes after it was sent
      w.publishedEarlier(t - 600);
      w.sendPdf('P2', t - 12);
      w.sendClip('V2', t);
      w.publishAs.P2 = NEW;
      const d = await w.boot();
      await d.tick(GROUP);
      await d.idle();
      assert.equal(d.state.getJob('V2').listingId, 'BONA-W011');
      assert.equal(d.state.getJob('V2').pollHold, undefined);
      assert.deepEqual(w.videosOf('older-villa'), []);
      assert.ok(w.sent.some((x) => /Matched to the brochure sent within 12 s/.test(x)), w.sent.join(' | '));
    });
  });

  it('a record that cannot be written down does not strand the jobs queued before it', async () => {
    await world(async (w) => {
      const t = nowSec();
      w.sendPdf('P2', t - 4);
      w.sendPdf('BAD', t - 2);
      w.publishAs.P2 = NEW;
      const d = await w.boot();
      const addJob = d.state.addJob;
      d.state.addJob = (j) => { if (j.id === 'BAD') throw new Error('disk full'); return addJob(j); };
      await assert.rejects(() => d.pollGroup(GROUP), /disk full/);
      await d.idle();
      assert.equal(d.state.getJob('P2').status, 'done', 'the worker was started for what the batch had queued');
    });
  });
});

describe('reply messages — video', () => {
  it('the waiting reply works with no brochure name yet', () => {
    assert.match(msg.videoWaiting(null), /the brochure/);
  });
  it('says so when the clip is already on the listing', () => {
    const t = msg.videoAlreadyOn('BONA-W008', { title: { en: 'Knightsbridge Villas' } }, { n: 1 });
    assert.match(t, /already on/);
    assert.match(t, /video 1/);
  });
  it('tells the owner both ways to attach a clip when nothing matched', () => {
    const t = msg.videoNoId();
    assert.match(t, /brochure/i);
    assert.match(t, /video BONA-W\d{3}/);
  });
  it('lists the candidate ids when two brochures are equally close', () => {
    const t = msg.videoAmbiguous(['BONA-W001', 'BONA-W002']);
    assert.match(t, /BONA-W001/);
    assert.match(t, /BONA-W002/);
    assert.match(t, /video BONA-W001/);
  });
  it('the auto-match reply says which brochure it matched and how far apart they were', () => {
    const listing = { title: { en: 'Knightsbridge Villas' }, videos: [{ src: '/listings/k/v-01.mp4', poster: '/listings/k/v-01-poster.jpg' }] };
    const t = msg.videoAdded('BONA-W008', listing, { bytes: 3 * 1048576 }, { matched: { by: 'burst', deltaSec: 12 } });
    assert.match(t, /Knightsbridge Villas/);
    assert.match(t, /12 s/);
    assert.match(t, /brochure/i);
  });
  it('a clip placed by looking at it says so, with how sure it was', () => {
    const listing = { title: { en: 'Knightsbridge Villas' }, videos: [{ src: '/listings/k/v-01.mp4', poster: null }] };
    const t = msg.videoAdded('BONA-W008', listing, { bytes: 9 * 1048576 }, { matched: { by: 'content', confidence: 0.86 } });
    assert.match(t, /Recognised from the video itself/);
    assert.match(t, /86%/);
    assert.ok(!/brochure/i.test(t), 'no brochure was involved — do not claim one was');
  });
  it('the "cannot tell" line names what it compared against and asks, exactly once, never guessing', () => {
    const t = msg.videoUnsure(['BONA-W008', 'BONA-W009', 'BONA-W010', 'BONA-W011']);
    assert.equal(t.split('\n').length, 1);
    assert.match(t, /cannot tell/);
    assert.match(t, /BONA-W008, BONA-W009, BONA-W010/);
    assert.ok(!t.includes('BONA-W011'), 'at most three, so it stays one line on a phone');
    assert.match(t, /video BONA-W008/, 'and tells him how to answer it');
    assert.match(msg.videoUnsure([]), /cannot tell/);
  });
  it('says nothing was committed when even a re-encode misses the size cap', () => {
    assert.match(msg.videoStillTooLarge(38.4, 25), /38\.4 MB/);
    assert.match(msg.videoStillTooLarge(38.4, 25), /25 MB/);
    assert.match(msg.videoUnreadable(), /journal/);
  });
  it('the waiting reply is one line and mentions the brochure it is waiting on', () => {
    const t = msg.videoWaiting('Knightsbridge_Phase 2_Brochure_EN.pdf');
    assert.equal(t.split('\n').length, 1);
    assert.match(t, /Knightsbridge/);
  });
});

describe('parseProbe — portrait phone clips with rotation metadata', () => {
  const probe = (st) => JSON.stringify({ streams: [{ width: 1920, height: 1080, ...st }], format: { duration: '4.5' } });
  it('asks ffprobe for the rotation', () => {
    assert.match(probeArgs('a.mp4').join(' '), /stream_side_data=rotation/);
    assert.match(probeArgs('a.mp4').join(' '), /stream_tags=rotate/);
  });
  it('swaps width and height for a rotate-90 side-data clip, so the target is portrait', () => {
    const p = parseProbe(probe({ side_data_list: [{ side_data_type: 'Display Matrix', rotation: -90 }] }));
    assert.deepEqual([p.width, p.height], [1080, 1920]);
    assert.deepEqual(scaleTarget(p), { width: 1080, height: 1920 });
  });
  it('swaps for the old rotate tag (270 too) and not for 180 or none', () => {
    assert.equal(parseProbe(probe({ tags: { rotate: '90' } })).width, 1080);
    assert.equal(parseProbe(probe({ tags: { rotate: '270' } })).width, 1080);
    assert.equal(parseProbe(probe({ tags: { rotate: '180' } })).width, 1920);
    assert.equal(parseProbe(probe({})).width, 1920);
  });
});

// bona.u26.sec.1: ffmpeg copies the tags of its input. A clip sent as a file keeps where and on which phone it was
// made, and the copy on the public site carried them; photos lose theirs (images.mjs).
describe('the published clip carries none of the tags of the original', () => {
  const HAS_FFMPEG = ['ffmpeg', 'ffprobe'].every((bin) => spawnSync(bin, ['-version']).status === 0);

  it('ffmpeg is told to copy neither tags nor chapters', () => {
    const args = transcodeArgs({ input: 'in.mov', output: 'out.mp4', width: 1920, height: 1080 });
    for (const flag of ['-map_metadata', '-map_chapters']) assert.equal(args[args.indexOf(flag) + 1], '-1', flag);
    assert.ok(args.indexOf('-map_metadata') > args.indexOf('-i'), 'an option of the output, not of the input');
  });

  it('a real clip with a place, a phone, a time and a chapter', { skip: !HAS_FFMPEG && 'ffmpeg not installed' }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-clip-tags-'));
    try {
      const input = path.join(dir, 'phone.mov');
      fs.writeFileSync(path.join(dir, 'chapter.txt'), ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=500\ntitle=SECRET-ROOM\n');
      const made = spawnSync('ffmpeg', [
        '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10:duration=1',
        '-f', 'lavfi', '-i', 'sine=duration=1', '-i', path.join(dir, 'chapter.txt'), '-map', '0:v', '-map', '1:a', '-map_chapters', '2',
        '-metadata', 'location=+21.5000+039.1700/', '-metadata', 'com.apple.quicktime.location.ISO6709=+21.5000+039.1700/',
        '-metadata', 'make=SECRET-PHONE', '-metadata', 'title=SECRET-TITLE', '-metadata', 'creation_time=2026-01-02T03:04:05Z',
        '-metadata:s:v', 'creation_time=2026-01-02T03:04:05Z', '-metadata:s:v', 'handler_name=SECRET-HANDLER',
        '-c:v', 'libx264', '-c:a', 'aac', '-movflags', 'use_metadata_tags', input,
      ], { encoding: 'utf8' });
      assert.equal(made.status, 0, made.stderr);
      const tags = (file) => spawnSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-show_chapters', '-of', 'json', file], { encoding: 'utf8' }).stdout;
      const PRIVATE = /SECRET|21\.5000|2026-01-02/;
      assert.match(tags(input), PRIVATE, 'the clip as sent carries them');
      const res = await prepareVideo({ input, outDir: path.join(dir, 'out'), cfg: { ffmpegBin: 'ffmpeg', ffprobeBin: 'ffprobe', maxVideoMb: 25, ffmpegTimeoutMs: 60000 } });
      assert.equal(res.ok, true, res.error);
      assert.doesNotMatch(tags(res.file), PRIVATE);
      assert.deepEqual(JSON.parse(tags(res.file)).chapters, []);
      assert.ok(!/SECRET|21\.5000/.test(fs.readFileSync(res.file, 'latin1')), 'nor anywhere else in the file');
      assert.ok(res.poster && !/SECRET|21\.5000/.test(fs.readFileSync(res.poster, 'latin1')));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
