// Approved voiced videos on Facebook (PR-3a) and Instagram (PR-3b), from the daily Instagram/Facebook run.
// Not a command of its own: scripts/social/daily-publish.mjs calls videoDaily() on a video day, before the
// property path.
//
//   Facebook   the oldest approved video not yet posted there, as a Page Reel (Graph /video_reels: start, upload,
//              finish) of the approved MP4 itself.
//   Instagram  the oldest approved video not yet posted there, as a Reel (Graph REELS container, resumable
//              upload, media_publish) of a 1080-wide copy of the approved MP4 (lib/ig-reel-copy.mjs).
//              A channel left out of the policy's `autoPublish` posts nothing: `video-manual`, heartbeat up.
//   Both       carry Meta's AI label (`is_ai_generated`): every approved video has an AI voice.
//
// Same discipline as the property path (property-publish.mjs): one post per channel per Riyadh day,
// 20:30–23:00 only, a per-channel lock, and a journal (~/bona-data/daily/video.jsonl) where `intent` is
// fsync'd before the one Graph request that can make the post visible (Facebook: before the Reel is started, its
// finish call; Instagram: media_publish, after the container is uploaded and FINISHED). A failure before that request
// is sent records `confirmed-not-published` (Instagram: nothing, as nothing was recorded yet; the next run
// retries); a failure after it records `uncertain`, which blocks the channel until a human settles it
// (docs/video-publishing.md).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, ksaNow } from './lib/daily-pack.mjs';
import { ACCOUNT, dayState, unsettled, riyadhDayName } from './lib/property-daily.mjs';
import { withLock, pageToken, postReel, appendLedger, captionFromEntry } from './lib/facebook.mjs';
import { createGraph, checkCaption, CAPTION_MAX_HASHTAGS } from './lib/graph.mjs';
import { igReelFile } from './lib/ig-reel-copy.mjs';
import { isOn } from '../lib/pc-switch.mjs';
import { dataDir, resolveLedgerPath } from './lib/ledger.mjs';
import { loadPolicy, sha256 } from './lib/video-script.mjs';
import { checkVideo, facebookVideoEntry, pickVideo, videoLane } from './lib/video-daily.mjs';
import { approvedDirFor, fileSha256, loadApprovals } from './lib/video-approval.mjs';
import { AD_KIND, hasAdApprovals, loadAdCatalogue } from './lib/ad-approval.mjs';
import { identity, legacyTimersOff, assertNoPendingInstagram, catalogue as liveCatalogue } from './property-publish.mjs';

const rows = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x)) : [];
function record(file, row) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'a', 0o600);
  try { fs.writeSync(fd, JSON.stringify({ ...row, at: new Date().toISOString() }) + '\n'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}
const reasonOf = e => String(e?.message ?? e).replace(/EAA[A-Za-z0-9]+/g, '[redacted]');
const uncertainError = message => Object.assign(new Error(message), { uncertain: true });

/** The Facebook/Instagram video journal. TikTok's video posts live in its own ledger (tiktok/published.jsonl). */
export const videoJournal = data => path.join(data, 'daily', 'video.jsonl');
/** One attempt per channel per Riyadh day. */
export const videoEntryId = (channel, date) => `bona-video-${channel === 'instagram' ? 'ig' : 'fb'}-${date}`;

/**
 * Read-only: throws (with `uncertain`) while an earlier video attempt on this channel is unsettled.
 * daily-publish.mjs runs it before the property path, so an open video incident blocks the channel
 * on property days and rest days too, and their `up` cannot clear its alert.
 */
export function assertVideoSettled(channel, { env = process.env } = {}) {
  if (unsettled(rows(videoJournal(dataDir(env))), channel))
    throw uncertainError(`Earlier ${channel} video publication remains uncertain; reconcile it before retrying (docs/video-publishing.md); nothing was posted`);
}

/**
 * The day's video run on Instagram or Facebook. `now` (read when the run starts) picks the slot and the day;
 * `clock` is read again just before the intent record. Test hooks: `fetchImpl`, `legacyTimersDisabled`,
 * `approvedDir`, `log`, and for Instagram `reelFileImpl` (the 1080-wide copy) and
 * `graphOptions` (extra createGraph options, e.g. a fast `sleep`).
 */
export async function videoDaily(channel, { dry = false, now = new Date(), root = ROOT, env = process.env, fetchImpl = fetch, clock = () => new Date(),
  legacyTimersDisabled = legacyTimersOff, approvedDir = null, log = console.log,
  reelFileImpl = igReelFile, graphOptions = {} } = {}) {
  if (!['instagram', 'facebook'].includes(channel)) throw new Error('Choose instagram or facebook');
  const { date, time } = ksaNow(now), day = riyadhDayName(now);
  if (time < '20:30' || time >= '23:00') { log('Outside daily slot; no catch-up or off-schedule post'); return { status: 'not-due' }; }
  const lane = videoLane(channel, now, root);
  if (!lane) { log(`Not a video day (Riyadh ${day}); no video post`); return { status: 'off-day' }; }
  const data = dataDir(env), dir = path.join(data, 'daily'), journal = videoJournal(data);
  // A video day is never a property day on this channel (no property post, whatever the property policy says),
  // but an earlier property post that is still unsettled blocks the channel here too, as on a property off day.
  if (unsettled(rows(path.join(dir, 'property.jsonl')), channel)) throw new Error('Earlier property publication remains uncertain; reconcile it before retrying (a video day; nothing was posted)');
  if (channel === 'instagram') assertNoPendingInstagram(rows(resolveLedgerPath(path.join(data, 'ig/published.jsonl'))));
  log(`Not a property day (Riyadh ${day}); no post`);
  if (lane === 'manual') {
    if (unsettled(rows(journal), channel)) throw uncertainError(`Earlier ${channel} video publication remains uncertain; reconcile it before retrying (docs/video-publishing.md)`);
    log(`Video day (Riyadh ${day}): ${channel} videos are posted by hand from the approved MP4 (docs/video-publishing.md); no automatic post`);
    return { status: 'video-manual' };
  }

  const id = videoEntryId(channel, date), approved = approvedDir ?? approvedDirFor(data);

  const operation = async () => {
    const history = rows(journal), state = dayState(history, channel, date);
    if (state === 'published') { log('Video slot already published today'); return { status: 'already-published' }; }
    if (state === 'uncertain' || unsettled(history, channel)) throw uncertainError(`Earlier ${channel} video publication remains uncertain; reconcile it before retrying (docs/video-publishing.md)`);
    const policy = loadPolicy(root);
    // A listing ad is also checked against the live site (TK status and price reach it only in CI). The catalogue is read
    // once here and again right before the post; only when an ad is approved at all, so a run without ads never asks for it.
    const adCatalogue = async at => hasAdApprovals(loadApprovals(root)) ? loadAdCatalogue(() => liveCatalogue(fetchImpl, at), { log }) : undefined;
    const catalogue = await adCatalogue(now);
    const { pick, refused } = pickVideo(channel, { root, now, approvedDir: approved, events: history, policy, catalogue });
    for (const r of refused) log(`Video ${r.id} is not usable on ${channel} (${r.reasons.join(', ')}); passed over`);
    if (!pick) {
      const row = { channel, date, status: 'skipped-no-approved-video', refused };
      if (!dry && !history.some(e => e.channel === channel && e.date === date && e.status === row.status && JSON.stringify(e.refused) === JSON.stringify(refused))) record(journal, row);
      log(JSON.stringify(row));
      return row;
    }
    const entry = facebookVideoEntry(pick), message = captionFromEntry(entry);
    if (channel === 'instagram') {
      // The approved caption as it is (the same text Facebook posts): Instagram's limits are checked, never fixed.
      // The whole approved list counts: captionFromEntry() keeps the first 30 tags, so a longer list is refused, never cut.
      const cc = checkCaption(message), tags = entry.hashtags?.length ?? 0;
      const problems = [...cc.problems, ...(tags > CAPTION_MAX_HASHTAGS ? [`the approved caption has ${tags} hashtags (max ${CAPTION_MAX_HASHTAGS})`] : [])];
      if (problems.length || cc.text !== message) throw new Error(`Video ${pick.id}: the caption does not fit Instagram (${problems.join('; ') || 'surrounding whitespace'}); nothing posted`);
    }
    log(`Video day (Riyadh ${day}): ${channel} → ${pick.id} (approved ${pick.approval.reviewedAt}, ${pick.approval.mp4Bytes} bytes)`);
    await identity(channel, env, fetchImpl);
    if (dry) { log(`Ready after read-only preflight: ${id}, ${pick.id}; no post`); return { status: 'ready', id, itemId: pick.id, message }; }
    if (legacyTimersDisabled() !== true) throw new Error('Legacy publisher must remain disabled');
    if (channel === 'instagram') return instagramReel({ pick, message, id, date, journal, data, env, fetchImpl, clock, root, approved, refused, reelFileImpl, graphOptions, log, adCatalogue,
      lock: path.join(dir, '.video-instagram.lock') });
    // Before the intent record: failing to get the Page token sends nothing and leaves nothing to reconcile.
    const page = await pageToken({ fetch: fetchImpl, token: env.META_ACCESS_TOKEN, pageId: ACCOUNT.facebook });
    const sendAt = clock(), at = ksaNow(sendAt);
    if (at.date !== date || at.time < '20:30' || at.time >= '23:00') { log('Outside daily slot at send time; no post'); return { status: 'not-due' }; }
    // Re-verify immediately before intent, on the real clock, and read the exact bytes that will be sent.
    const again = checkVideo(pick.id, { channel, root, now: sendAt, approvedDir: approved, policy: loadPolicy(root), catalogue: pick.approval.kind === AD_KIND ? await adCatalogue(sendAt) : undefined }); // approvals.json and the live catalogue are read again too
    if (!again.ok) throw new Error(`Video ${pick.id} changed during preflight (${again.reasons.map(r => r.code).join(', ')}); nothing recorded or sent`);
    const bytes = fs.readFileSync(again.mp4);
    if (bytes.length !== again.approval.mp4Bytes || sha256(bytes) !== again.approval.mp4Sha256 || again.approval.mp4Sha256 !== pick.approval.mp4Sha256)
      throw new Error(`Video ${pick.id}: the approved MP4 changed during preflight; nothing recorded or sent`);
    // The count again: captionFromEntry() keeps only the first 30 tags, so a longer list merged meanwhile is refused, not cut.
    const tagsNow = facebookVideoEntry(again).hashtags?.length ?? 0;
    if (tagsNow > CAPTION_MAX_HASHTAGS) throw new Error(`video ${pick.id}: the approved caption has ${tagsNow} hashtags (max ${CAPTION_MAX_HASHTAGS}) after the upload`);
    if (captionFromEntry(facebookVideoEntry(again)) !== message) throw new Error(`Video ${pick.id}: the caption changed during preflight; nothing recorded or sent`);
    const base = { channel, date, id, kind: 'video', itemId: pick.id, mp4Sha256: pick.approval.mp4Sha256 };
    record(journal, { ...base, status: 'intent', ...(refused.length ? { passedOver: refused } : {}) });
    // The one request that can make anything visible is the Reel's finish call: `finishing` is its video id from right before it.
    let finishing = null;
    try {
      const receipt = await postReel({ fetch: fetchImpl, pageToken: page.token, pageId: ACCOUNT.facebook, bytes, description: message, title: pick.script.title.ar, beforeFinish: id => { finishing = id; } });
      appendLedger(path.join(data, 'fb/published.jsonl'), { id, date, kind: 'video', itemId: pick.id, status: 'published', fbVideoId: receipt.videoId, mp4Sha256: base.mp4Sha256, at: new Date().toISOString() });
      record(journal, { ...base, status: 'published', fbVideoId: receipt.videoId });
      log(JSON.stringify({ status: 'published', channel, id, itemId: pick.id, fbVideoId: receipt.videoId }));
      return { status: 'published', receipt };
    } catch (e) {
      const why = reasonOf(e).replace(/\s+/g, ' ').trim().slice(0, 300);
      console.error(`Facebook video send failed: ${why}`);
      if (!finishing) {
        record(journal, { ...base, status: 'confirmed-not-published', evidence: `failed before the Reel's finish call, the only one that makes it visible: ${why}` });
        throw new Error(`Facebook video not sent (${why}); recorded confirmed-not-published, the next run retries`);
      }
      record(journal, { ...base, status: 'uncertain', fbVideoId: finishing, error: why });
      throw uncertainError(`Facebook video publication unconfirmed (${why}); recorded uncertain, automatic retry stopped until a human settles it (docs/video-publishing.md)`);
    }
  };
  if (dry) return operation();
  fs.mkdirSync(dir, { recursive: true });
  return withLock(path.join(dir, `.video-${channel}.lock`), operation);
}

/** Instagram time limits: the copy (COPY_TIMEOUT_MS, 5 min), the upload (5 min) and processing (10 s x 60 = 10 min) stay under 20 min in all. */
export const IG_UPLOAD_TIMEOUT_MS = 5 * 60_000, IG_POLL_MS = 10_000, IG_POLLS = 60;

/**
 * Instagram (PR-3b): the picked video as a Reel. Everything up to a FINISHED container (the quota read, the
 * 1080-wide copy, the container, the upload, the processing) makes nothing visible, so a failure there
 * records nothing and the next run retries. Then, inside graph.publishReel()'s beforePublish: the slot on the
 * real clock, the post_instagram switch, checkVideo() again, the approved MP4's SHA-256, and the caption, and
 * the `intent` row (with the container id) right before media_publish. Any failure after that row, an answer
 * without a media id included, is `uncertain` (docs/video-publishing.md, "Settling an uncertain Instagram video").
 * The run refreshes its lock file at every step and poll, so withLock()'s 30 min stale rule never takes over the
 * lock of a run that is still working.
 */
async function instagramReel({ pick, message, id, date, journal, data, env, fetchImpl, clock, root, approved, refused, reelFileImpl, graphOptions, log, lock, adCatalogue = async () => undefined }) {
  const touch = () => { try { const t = new Date(); fs.utimesSync(lock, t, t); } catch { /* no lock in a test */ } };
  const graph = createGraph({ token: env.META_ACCESS_TOKEN, igId: ACCOUNT.instagram, fetch: fetchImpl, log, progress: touch,
    uploadTimeoutMs: IG_UPLOAD_TIMEOUT_MS, reelPollMs: IG_POLL_MS, reelPollMax: IG_POLLS, ...graphOptions });
  const quota = await graph.publishingLimit();
  if (quota.quotaUsage >= quota.quotaTotal) throw new Error(`Instagram publishing quota is used up (${quota.quotaUsage}/${quota.quotaTotal} in 24 h); nothing posted`);
  if (fileSha256(pick.mp4) !== pick.approval.mp4Sha256) throw new Error(`Video ${pick.id}: the approved MP4 changed during preflight; nothing recorded or sent`);
  const copy = reelFileImpl(pick.mp4, pick.approval.mp4Sha256, { dataDir: data });
  touch();
  const bytes = fs.readFileSync(copy.file);
  if (sha256(bytes) !== copy.sha256) throw new Error(`Video ${pick.id}: the Instagram copy changed while it was read; nothing recorded or sent`);
  log(`instagram: upload ${copy.made ? 'made now' : 'reused'}: ${copy.width}x${copy.height}, ${bytes.length} bytes${copy.file === pick.mp4 ? ' (the approved MP4 itself)' : ''}`);
  const base = { channel: 'instagram', date, id, kind: 'video', itemId: pick.id, mp4Sha256: pick.approval.mp4Sha256, igCopySha256: copy.sha256 };
  let containerId = null, intent = false, notDue = false, paused = false;
  const beforePublish = async cid => {
    containerId = cid;
    const sendAt = clock(), at = ksaNow(sendAt);
    if (at.date !== date || at.time < '20:30' || at.time >= '23:00') { notDue = true; throw new Error('outside the daily slot at send time'); }
    // The upload and processing can take minutes: a dashboard switch turned OFF meanwhile still stops the post.
    if (!isOn('post_instagram', { env })) { paused = true; throw new Error('post_instagram was switched off'); }
    const again = checkVideo(pick.id, { channel: 'instagram', root, now: sendAt, approvedDir: approved, policy: loadPolicy(root), catalogue: pick.approval.kind === AD_KIND ? await adCatalogue(sendAt) : undefined }); // approvals.json and the live catalogue are read again too
    if (!again.ok) throw new Error(`video ${pick.id} changed during preflight (${again.reasons.map(r => r.code).join(', ')})`);
    if (again.approval.mp4Sha256 !== pick.approval.mp4Sha256 || fileSha256(again.mp4) !== pick.approval.mp4Sha256) throw new Error(`video ${pick.id}: the approved MP4 changed during preflight`);
    if (captionFromEntry(facebookVideoEntry(again)) !== message) throw new Error(`video ${pick.id}: the caption changed during preflight`);
    record(journal, { ...base, status: 'intent', containerId: cid, ...(refused.length ? { passedOver: refused } : {}) });
    intent = true;
  };
  try {
    const r = await graph.publishReel({ bytes, caption: message, beforePublish, onStep: s => { touch(); log(`instagram: ${s}`); } });
    if (!r?.mediaId) throw new Error('Instagram answered media_publish without a media id');
    record(journal, { ...base, status: 'published', containerId: r.containerId, igMediaId: r.mediaId, permalink: r.permalink });
    log(JSON.stringify({ status: 'published', channel: 'instagram', id, itemId: pick.id, igMediaId: r.mediaId, permalink: r.permalink }));
    return { status: 'published', receipt: r };
  } catch (e) {
    const why = reasonOf(e).replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!intent) {
      if (notDue) { log(`Outside daily slot at send time; no post (container ${containerId} stays unpublished)`); return { status: 'not-due' }; }
      if (paused) { log(`instagram: paused by switch before the post; nothing posted (container ${containerId} stays unpublished)`); return { status: 'paused' }; }
      console.error(`Instagram reel not published: ${why}`);
      throw new Error(`Instagram reel not published (${why}); nothing was recorded or made visible${containerId ? ` (container ${containerId} stays unpublished)` : ''}; the next run retries`);
    }
    record(journal, { ...base, status: 'uncertain', containerId, error: why });
    throw uncertainError(`Instagram reel publication unconfirmed (${why}); recorded uncertain with container ${containerId}, automatic retry stopped until a human settles it (docs/video-publishing.md)`);
  }
}
