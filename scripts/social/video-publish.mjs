// Approved voiced videos on Facebook, from the daily Instagram/Facebook run (PR-3a). Not a command of
// its own: scripts/social/daily-publish.mjs calls videoDaily() on a video day, before the property path.
//
//   Facebook   the oldest approved video not yet posted there, as a Page video (Graph /videos).
//   Instagram  nothing (manual from the approved MP4 until PR-3b): `video-manual`, heartbeat up.
//
// Same discipline as the property path (property-publish.mjs): one post per channel per Riyadh day,
// 20:30–23:00 only, a per-channel lock, and a journal (~/bona-data/daily/video.jsonl) where `intent` is
// fsync'd immediately before the one Graph request. A failure before that request is sent records
// `confirmed-not-published` (the next run retries); a failure after it records `uncertain`, which
// blocks the channel until a human settles it (docs/video-publishing.md).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, ksaNow } from './lib/daily-pack.mjs';
import { ACCOUNT, dayState, unsettled, riyadhDayName } from './lib/property-daily.mjs';
import { withLock, pageToken, postVideo, appendLedger, captionFromEntry } from './lib/facebook.mjs';
import { dataDir, resolveLedgerPath } from './lib/ledger.mjs';
import { loadPolicy, sha256 } from './lib/video-script.mjs';
import { checkVideo, facebookVideoEntry, pickVideo, videoLane } from './lib/video-daily.mjs';
import { identity, legacyTimersOff, assertNoPendingInstagram } from './property-publish.mjs';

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
/** Where the approved MP4s are read from: <dataDir>/video/approved/<mp4Sha256>.mp4 (approve-video.mjs writes ~/bona-data/video/approved). */
export const approvedDirFor = data => path.join(data, 'video', 'approved');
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
 * `clock` is read again just before the intent record. Test hooks: `fetchImpl`, `postVideoImpl`,
 * `legacyTimersDisabled`, `approvedDir`, `log`.
 */
export async function videoDaily(channel, { dry = false, now = new Date(), root = ROOT, env = process.env, fetchImpl = fetch, clock = () => new Date(),
  legacyTimersDisabled = legacyTimersOff, approvedDir = null, postVideoImpl = postVideo, log = console.log } = {}) {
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
  if (channel !== 'facebook') throw new Error(`Automatic video posting is not built for ${channel}`);
  const id = videoEntryId(channel, date), approved = approvedDir ?? approvedDirFor(data);

  const operation = async () => {
    const history = rows(journal), state = dayState(history, channel, date);
    if (state === 'published') { log('Video slot already published today'); return { status: 'already-published' }; }
    if (state === 'uncertain' || unsettled(history, channel)) throw uncertainError(`Earlier ${channel} video publication remains uncertain; reconcile it before retrying (docs/video-publishing.md)`);
    const policy = loadPolicy(root);
    const { pick, refused } = pickVideo(channel, { root, now, approvedDir: approved, events: history, policy });
    for (const r of refused) log(`Video ${r.id} is not usable on ${channel} (${r.reasons.join(', ')}); passed over`);
    if (!pick) {
      const row = { channel, date, status: 'skipped-no-approved-video', refused };
      if (!dry && !history.some(e => e.channel === channel && e.date === date && e.status === row.status && JSON.stringify(e.refused) === JSON.stringify(refused))) record(journal, row);
      log(JSON.stringify(row));
      return row;
    }
    const message = captionFromEntry(facebookVideoEntry(pick));
    log(`Video day (Riyadh ${day}): ${channel} → ${pick.id} (approved ${pick.approval.reviewedAt}, ${pick.approval.mp4Bytes} bytes)`);
    await identity(channel, env, fetchImpl);
    if (dry) { log(`Ready after read-only preflight: ${id}, ${pick.id}; no post`); return { status: 'ready', id, itemId: pick.id, message }; }
    if (legacyTimersDisabled() !== true) throw new Error('Legacy publisher must remain disabled');
    // Before the intent record: failing to get the Page token sends nothing and leaves nothing to reconcile.
    const page = await pageToken({ fetch: fetchImpl, token: env.META_ACCESS_TOKEN, pageId: ACCOUNT.facebook });
    const sendAt = clock(), at = ksaNow(sendAt);
    if (at.date !== date || at.time < '20:30' || at.time >= '23:00') { log('Outside daily slot at send time; no post'); return { status: 'not-due' }; }
    // Re-verify immediately before intent, on the real clock, and read the exact bytes that will be sent.
    const again = checkVideo(pick.id, { channel, root, now: sendAt, approvedDir: approved, policy: loadPolicy(root) }); // approvals.json is read again too
    if (!again.ok) throw new Error(`Video ${pick.id} changed during preflight (${again.reasons.map(r => r.code).join(', ')}); nothing recorded or sent`);
    const bytes = fs.readFileSync(again.mp4);
    if (bytes.length !== again.approval.mp4Bytes || sha256(bytes) !== again.approval.mp4Sha256 || again.approval.mp4Sha256 !== pick.approval.mp4Sha256)
      throw new Error(`Video ${pick.id}: the approved MP4 changed during preflight; nothing recorded or sent`);
    if (captionFromEntry(facebookVideoEntry(again)) !== message) throw new Error(`Video ${pick.id}: the caption changed during preflight; nothing recorded or sent`);
    const base = { channel, date, id, kind: 'video', itemId: pick.id, mp4Sha256: pick.approval.mp4Sha256 };
    record(journal, { ...base, status: 'intent', ...(refused.length ? { passedOver: refused } : {}) });
    // The one request that can make anything visible is the /videos upload: `sent` says whether it started.
    let sent = false;
    const tracked = (...args) => { sent = true; return fetchImpl(...args); };
    try {
      const receipt = await postVideoImpl({ fetch: tracked, pageToken: page.token, pageId: ACCOUNT.facebook, bytes, name: `${pick.id}.mp4`, description: message, title: pick.script.title.ar });
      if (!receipt?.videoId) throw new Error('Facebook returned no video id');
      appendLedger(path.join(data, 'fb/published.jsonl'), { id, date, kind: 'video', itemId: pick.id, status: 'published', fbVideoId: receipt.videoId, mp4Sha256: base.mp4Sha256, at: new Date().toISOString() });
      record(journal, { ...base, status: 'published', fbVideoId: receipt.videoId });
      log(JSON.stringify({ status: 'published', channel, id, itemId: pick.id, fbVideoId: receipt.videoId }));
      return { status: 'published', receipt };
    } catch (e) {
      const why = reasonOf(e).replace(/\s+/g, ' ').trim().slice(0, 300);
      console.error(`Facebook video send failed: ${why}`);
      if (!sent) {
        record(journal, { ...base, status: 'confirmed-not-published', evidence: `failed before the Graph /videos request was sent: ${why}` });
        throw new Error(`Facebook video not sent (${why}); recorded confirmed-not-published, the next run retries`);
      }
      record(journal, { ...base, status: 'uncertain', error: why });
      throw uncertainError(`Facebook video publication unconfirmed (${why}); recorded uncertain, automatic retry stopped until a human settles it (docs/video-publishing.md)`);
    }
  };
  if (dry) return operation();
  fs.mkdirSync(dir, { recursive: true });
  return withLock(path.join(dir, `.video-${channel}.lock`), operation);
}
