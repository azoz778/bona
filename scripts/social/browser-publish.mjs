#!/usr/bin/env node
// Daily TikTok / LinkedIn publisher, through Bona's own logged-in Windows Chrome (CDP :9230,
// ops/systemd/bona-chrome.sh; the unit sets BONA_CDP_URL). Each live run reports to Uptime Kuma.
//
//   node scripts/social/browser-publish.mjs tiktok   [--dry-run] [--any-time] [--kind property|education|video] [--shots DIR] [--render-only]
//   node scripts/social/browser-publish.mjs linkedin [--dry-run] ...
//
// Why the browser: TikTok's Content Posting API posts private-only until an app audit, and
// LinkedIn's posting API needs partner approval, so the owner approved posting through the
// browser that is already logged in to both accounts (2026-10-20). docs/browser-publishing.md.
//
// At most one post per channel per Riyadh day, and only on the property policy's `days` (owner
// 2026-12-08: Sun, Tue, Thu; LinkedIn also keeps its own Sun–Thu rule). On a video day
// (marketing/video/policy.json `days`: Mon, Wed, Sat) a channel in the video policy's `autoPublish`
// (TikTok) posts the oldest approved voiced video instead (docs/video-publishing.md). The ledger
// <dataDir>/<channel>/published.jsonl is the record: `intent` is written immediately before Post
// is clicked; `published` (with the post URL) once the new post is seen on the account;
// `uncertain` when the click went through but the post could not be confirmed — that blocks the
// channel until a human appends `confirmed-not-published` or `published` (same rule as the
// Instagram/Facebook journal). A failure before the click is
// `confirmed-not-published` and the next timer tick retries.
//
// --dry-run goes all the way: renders the media, opens our own tab, uploads, fills the caption,
// screenshots the filled form, then DISCARDS the draft. It writes nothing to the ledger.
import dns from 'node:dns';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ROOT, ksaNow } from './lib/daily-pack.mjs';
import { dataDir } from './lib/ledger.mjs';
import { isOn } from '../lib/pc-switch.mjs';
import { heartbeatFor, pushHeartbeat } from './lib/heartbeat.mjs';
import { fingerprint, eligibility, policyRules, isPostingDay, riyadhDayName, PAD_FIT } from './lib/property-daily.mjs';
import { catalogue, photos as downloadReviewedPhotos, MEDIA_FALLBACK_CANDIDATES } from './property-publish.mjs';
import {
  CHANNELS, acquireLock, appendRecord, assertRenderable, captionFor, channelState, chooseToday, educationPool, entryId, inWindow,
  ledgerPath, lockPath, readLedgerStrict, reelLicenceLines, REPAIR_REASON, renderedStrings,
} from './lib/browser-daily.mjs';
import { VIDEO_CONFIRM_MS, VIDEO_POST_MARGIN_MS, checkVideo, loadVideoRules, pickVideo, videoLane } from './lib/video-daily.mjs';
import { approvedDirFor, fileSha256, loadApprovals } from './lib/video-approval.mjs';
import { AD_KIND, hasAdApprovals, loadAdCatalogue } from './lib/ad-approval.mjs';
import { loadPolicy } from './lib/video-script.mjs';

// IPv6 to Cloudflare from this WSL host resets ~1 in 4 connections (ops/systemd ipv4first drop-in);
// a hand run gets the same preference as the unit.
dns.setDefaultResultOrder('ipv4first');
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
/**
 * What must be undone if the process is told to stop (systemctl stop, the unit's timeout, Ctrl-C):
 * close our tab, remove the staged copies, release the lock. An intent already written stays, so
 * the next run treats the day as uncertain instead of posting twice.
 */
export const cleanups = new Set();
export async function runCleanups() { for (const f of [...cleanups].reverse()) { try { await f(); } catch { /* best effort */ } cleanups.delete(f); } }
const redact = s => String(s?.message ?? s).replace(/EAA[A-Za-z0-9]+/g, '[redacted]').slice(0, 800);

/** The real browser + media implementations; tests replace them. */
export async function defaultDeps() {
  const cdp = await import('./lib/cdp.mjs');
  const sites = await import('./lib/browser-sites.mjs');
  const media = await import('./lib/browser-media.mjs');
  const { FAL } = await import('./lib/listing.mjs');
  return { cdp, sites, media, fal: FAL, catalogue, downloadReviewedPhotos };
}
/** defaultDeps() with a clear reason: without node_modules (sharp) the import fails, and that text goes to the owner's phone (browserBeat). */
async function loadDeps() {
  try { return await defaultDeps(); }
  catch (e) { throw new Error(`its modules do not load and the self-repair (ensure-deps.sh) did not help; nothing was posted: ${e?.message ?? e}`, { cause: e }); }
}

/** A live run's work directory for one candidate: <dataDir>/<channel>/assets/<date>/<item id>/. */
export const candidateWorkRoot = (data, channel, date, itemId) => path.join(data, channel, 'assets', date, String(itemId).replace(/[^A-Za-z0-9_-]/g, '_'));

/** How a review's frames are shown: `pad` when any frame is padded to 4:5 or is a plot card, `cards` when all are plot cards. */
export function mediaStyle(review) {
  const photos = review?.photos ?? [];
  const cards = photos.length > 0 && photos.every(x => x.kind === 'card');
  return { pad: cards || photos.some(x => x.fit === PAD_FIT || x.kind === 'card'), cards };
}

/** Render this channel's own media for the choice. Returns local file paths. */
async function renderMedia(channel, choice, dir, deps, advertiser) {
  fs.mkdirSync(dir, { recursive: true });
  const { media } = deps;
  if (choice.kind === 'property') {
    // The approved frames in this post's order (a repeat gets another cover and order; TikTok re-renders the reel from it).
    // The media host resets ~1 in 4 connections from this box; a network failure is retried, a hash mismatch is not.
    let items;
    for (let attempt = 1; ; attempt++) {
      try { items = await deps.downloadReviewedPhotos(choice.frames ?? choice.review, dir, false, deps.fetchImpl ?? fetch, { sources: true }); break; }
      catch (e) { if (attempt >= 3 || /changed since visual review|\(http \d+\)/.test(e.message)) throw e; await new Promise(r => setTimeout(r, 2000 * attempt)); }
    }
    const style = mediaStyle(choice.frames ?? choice.review);
    items = items.map(x => (typeof x === 'string' ? { media: x, source: null } : x));
    const frames = items.map(x => x.media);
    // Padded frames and plot cards: the reel pads to 9:16 (from each padded frame's source photo, and the
    // cards whole) instead of cover-cropping; plot cards carry their own text, so the reel adds no hook or lower third.
    if (channel === 'tiktok') return [media.propertyReel(choice.listing, style.pad ? items.map(x => x.source ?? x.media) : frames, reelLicenceLines(choice.listing, advertiser),
      path.join(dir, `tiktok-${choice.listing.id}.mp4`), style.pad ? { fit: 'pad', plain: style.cards } : {})];
    // The padded frames and cards already carry the BONA mark in their band: LinkedIn re-encodes them without a second one.
    return media.linkedinPropertyImages(frames, path.join(dir, 'linkedin'), style.pad ? { mark: false } : {});
  }
  if (channel === 'tiktok') return [await media.educationReel(choice.item, path.join(dir, `tiktok-${choice.item.id}.mp4`))];
  return media.linkedinEducationImages(choice.item, path.join(dir, 'linkedin'));
}

/** TikTok, video day: no render. The approved MP4 is copied into the run's work directory as <channel>-<id>.mp4 and must be byte-identical. */
export function videoMedia(channel, pick, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${channel}-${pick.id}.mp4`);
  fs.rmSync(out, { force: true });
  fs.copyFileSync(pick.mp4, out, fs.constants.COPYFILE_EXCL);
  if (fs.statSync(out).size !== pick.approval.mp4Bytes || fileSha256(out) !== pick.approval.mp4Sha256) throw new Error(`${pick.id}: the copy of the approved MP4 does not match its approval`);
  return out;
}

/** Drive the page. `commit(stage)` is called right before the irreversible click and must record intent. */
async function drive(channel, s, winFiles, caption, { dry, shots, date, commit, sites, evidence, confirmMs = null }) {
  const c = CHANNELS[channel];
  // Nothing created before this run can be its post (ids carry their creation time; 10 min of clock slack).
  const notBefore = Date.now() - 10 * 60_000;
  const shot = async name => { try { return await s.screenshot(path.join(shots, `${date}-${channel}-${name}.png`)); } catch { return null; } };
  let before;
  try {
    before = channel === 'tiktok' ? await sites.tiktokSession(s, c.handle) : await sites.linkedinSession(s, c.companyId);
    if (channel === 'tiktok') await sites.tiktokFill(s, winFiles[0], caption);
    else await sites.linkedinFill(s, winFiles, caption, { pageName: c.pageName, companyId: c.companyId });
  } catch (e) {
    await shot('failed-before-post');
    // Leave no half-filled draft behind for the next run (or a human) to trip over.
    try { if (channel === 'tiktok') await sites.tiktokDiscard(s); else await sites.linkedinDiscard(s); } catch { /* nothing open */ }
    throw Object.assign(e, { beforeClick: true });
  }
  const filled = await shot('filled');
  // A second look further down: the attached media and the Post button.
  await s.ev(channel === 'tiktok'
    ? `(() => { document.querySelectorAll('*').forEach(e => { if (e.scrollHeight > e.clientHeight + 40 && getComputedStyle(e).overflowY !== 'visible') e.scrollTop = e.scrollHeight; }); window.scrollTo(0, document.body.scrollHeight); })()`
    : `document.querySelectorAll('.share-box-v2__modal *').forEach(e => { if (e.scrollHeight > e.clientHeight + 40) e.scrollTop = e.scrollHeight; })`).catch(() => null);
  const filledBelow = await shot('filled-below');
  if (dry) {
    // The exact pre-click checks a live run makes (account / Page actor, caption box), then discard.
    let preClick = 'passed';
    try { if (channel === 'tiktok') await sites.tiktokPreClick?.(s, { handle: c.handle, caption }); else await sites.linkedinPreClick?.(s, { companyId: c.companyId, pageName: c.pageName, caption }); }
    catch (e) { preClick = `FAILED: ${e.message}`; }
    const discarded = channel === 'tiktok' ? await sites.tiktokDiscard(s) : await sites.linkedinDiscard(s);
    const after = await shot('discarded');
    return { status: 'dry-run-filled', screenshots: [filled, filledBelow, after].filter(Boolean), discarded, preClick, existing: before.length };
  }
  const go = await commit();
  if (go !== true) {
    if (channel === 'tiktok') await sites.tiktokDiscard(s); else await sites.linkedinDiscard(s);
    return { status: 'not-due', reason: go };
  }
  let signal;
  // The adapters re-check the account / Page actor and the caption box immediately before the click.
  try { signal = channel === 'tiktok' ? await sites.tiktokPost(s, { handle: c.handle, caption }) : await sites.linkedinPost(s, { companyId: c.companyId, pageName: c.pageName, caption }); }
  catch (e) { await shot('post-click-failed'); throw e; } // e.beforeClick is set by the adapter only when no click was dispatched
  await shot('after-post');
  const report = { blocked: null };
  const url = channel === 'tiktok'
    ? await sites.tiktokConfirm(s, c.handle, before, { caption, evidence, report, notBefore, ...(confirmMs ? { timeoutMs: confirmMs } : {}) })
    : await sites.linkedinConfirm(s, c.companyId, before, { toast: signal, caption, evidence, report, notBefore });
  await shot('confirm');
  return { status: url ? 'published' : 'unconfirmed', url, signal, blocked: url ? null : report.blocked, studio: url ? report.studio ?? null : null };
}

export async function run(channel, opts = {}, deps = null) {
  const { dry = false, anyTime = false, kind = null, shots: shotsOpt = null, renderOnly = false,
    env = process.env, now = new Date(), clock = () => new Date(), root = ROOT, log = console.log } = opts;
  if (!CHANNELS[channel]) throw new Error('Choose tiktok or linkedin');
  const data = dataDir(env), ledger = ledgerPath(data, channel);
  const { date } = ksaNow(now);
  const shots = shotsOpt ?? path.join(data, channel, 'shots');
  const win = inWindow(channel, now);
  if (!win.ok && !anyTime) { log(`${channel}: ${win.why}; nothing to do`); return { status: 'not-due' }; }
  // Dashboard switch: off means no post, before the ledger or any browser step. A dry run posts nothing, so it goes on.
  if (!dry && !renderOnly && !isOn(`post_${channel}`, { env })) { log(`${channel}: paused by switch; nothing posted`); return { status: 'paused' }; }
  const rules = policyRules(read(path.join(root, 'marketing/daily/property-policy.json')), now);
  // Property days (policy `days`; owner 2026-12-08: Sun, Tue, Thu) hold for this channel too: an off day posts
  // nothing, education included, and a healthy one stops here, before the lock and the catalogue, after one
  // unlocked READ of the ledger. --any-time overrides. A channel that read shows blocked (an unsettled post, or a
  // ledger cut off mid-write) is not reported as a healthy `off-day`, which would clear its alert: blockedOffDay()
  // below re-reads it under the lock and fails exactly as a property-day run does (a torn tail gets its repair
  // marker; both throw `uncertain` with the property-day alert text and runbook). It never reaches the catalogue.
  // Video days (marketing/video/policy.json `days`; owner 2026-12-08: Mon, Wed, Sat) come first: a channel in the video
  // policy's `autoPublish` posts the oldest approved video (`video`), never a property; one listed only in its
  // `channels` posts nothing that day (`video-manual`, same quiet path as an off day). `--kind video` asks for the
  // video choice: on a video day, or on any day with --any-time; `--kind property|education` keeps the property path.
  // A hand run whose explicit --kind does not fit the day (--kind video on a day that is not a video day, --kind
  // property|education on a video day or on a day that is not a property day) posts nothing and returns
  // `kind-mismatch`, which reports nothing: an `off-day` (up) would clear the alert about the day's real post. So
  // does --kind video while TikTok is not in the video policy's `autoPublish`. --any-time overrides the day, never
  // `autoPublish`. Only these early refusals are silent; a run refused later (`not-due`) reports as before.
  if (kind === 'video' && channel !== 'tiktok') throw new Error(`--kind video: ${channel} posts no videos (TikTok only; Facebook posts them from daily-publish.mjs)`);
  const day = riyadhDayName(now);
  const vlane = videoLane(channel, now, root);
  if (kind === 'video' && !loadVideoRules(root)?.autoPublish.includes(channel)) {
    log(`${channel}: --kind video refused: ${channel} is not in the video policy's autoPublish (marketing/video/policy.json); no post`);
    return { status: 'kind-mismatch' };
  }
  if (!anyTime && ((kind === 'video' && vlane !== 'auto') || (kind !== null && kind !== 'video' && (vlane || !isPostingDay(rules, now))))) {
    log(`${channel}: --kind ${kind} does not fit today (Riyadh ${day}, ${vlane ? 'a video day' : isPostingDay(rules, now) ? 'a property day' : 'not a property day'}); no post (--any-time overrides the day)`);
    return { status: 'kind-mismatch' };
  }
  const video = kind === 'video' || (kind === null && vlane === 'auto');
  let quiet = null;
  if (!video && kind === null && vlane === 'manual') quiet = { status: 'video-manual', msg: `${channel}: video day (Riyadh ${day}); videos go out by hand on this channel (docs/video-publishing.md); no post` };
  else if (!video && !anyTime && !isPostingDay(rules, now)) quiet = { status: 'off-day', msg: `${channel}: not a property day (Riyadh ${day}); no post` };
  let offDay = false;
  if (quiet) {
    const { rows: events, truncated } = readLedgerStrict(ledger);
    if (!truncated && channelState(events, channel, date) !== 'uncertain') {
      log(quiet.msg);
      return { status: quiet.status };
    }
    offDay = true;
  }

  // A crash mid-write: the last record is cut off. Newline-terminate it (appendRecord does) and
  // mark today uncertain; a human decides what that record was. Same on property and off days.
  const tornTail = () => {
    if (!dry) appendRecord(ledger, { channel, date, id: entryId(channel, date), status: 'uncertain', reason: REPAIR_REASON });
    return Object.assign(new Error(`${channel}: ${ledger} ended in a truncated record; ${dry ? 'left as it is (dry run)' : 'recorded uncertain'} — check the account and settle it (docs/browser-publishing.md)`), { uncertain: true });
  };
  const uncertainPost = () => Object.assign(new Error(`${channel}: an earlier post is uncertain; check the account, then append a published or confirmed-not-published line to ${ledger} (docs/browser-publishing.md)`), { uncertain: true });
  // A blocked off day: the locked re-read only. It returns or throws; it never renders, fetches or posts.
  const blockedOffDay = () => {
    const release = renderOnly ? () => {} : acquireLock(lockPath(data, channel), { env });
    try {
      const { rows: events, truncated } = readLedgerStrict(ledger);
      if (truncated) throw tornTail();
      if (channelState(events, channel, date) === 'uncertain') throw uncertainPost();
      // Settled by hand between the unlocked read and the lock (a race no test can stage): nothing is due today.
      log(quiet.msg);
      return { status: quiet.status };
    } finally { release(); }
  };
  if (offDay) return blockedOffDay();

  // A dry or render-only video run's copy of the MP4 (<dataDir>/<channel>/dry/<date>-*/): removed however the run ends.
  let dryVideoRoot = null;
  const removeDryVideo = () => { if (dryVideoRoot) fs.rmSync(dryVideoRoot, { recursive: true, force: true }); };
  const operation = async () => {
    const { rows: events, truncated } = readLedgerStrict(ledger);
    if (truncated) throw tornTail();
    const state = channelState(events, channel, date);
    if (state === 'published') { log(`${channel}: already published today (${date})`); return { status: 'already-published' }; }
    if (state === 'uncertain') throw uncertainPost();
    // Only now, when a post is due: missing modules must not turn a paused, rest or already-posted day red, or hide an open incident.
    deps ??= await loadDeps();

    let choice, itemId, caption, evidence, files, workRoot;
    // A video day: the oldest approved video not yet published on this channel that passes checkVideo() (approval,
    // validDays, channel, kind, script and caption hashes, MP4 bytes and size), with no render and no catalogue.
    const approvedDir = approvedDirFor(data);
    // A listing ad is also checked against the live site (TK status and price reach it only in CI): the catalogue is read
    // once here and again in the pre-click recheck; only when an ad is approved at all.
    let liveCat;
    const adCatalogue = async at => hasAdApprovals(loadApprovals(root)) ? loadAdCatalogue(() => deps.catalogue(deps.fetchImpl ?? fetch, at), { log }) : undefined;
    if (video) {
      liveCat = await adCatalogue(now);
      // The approval must outlast the click (VIDEO_POST_MARGIN_MS, as at the intent): one that ends sooner is passed over now.
      const { pick, refused } = pickVideo(channel, { root, now: new Date(+now + VIDEO_POST_MARGIN_MS), approvedDir, events, policy: loadPolicy(root), catalogue: liveCat });
      for (const r of refused) log(`${channel}: video ${r.id} is not usable (${r.reasons.join(', ')}); passed over`);
      if (!pick) {
        const row = { channel, date, id: entryId(channel, date), status: 'skipped-no-approved-video', refused };
        if (!dry && !events.some(e => e.channel === channel && e.date === date && e.status === row.status)) appendRecord(ledger, row);
        log(`${channel}: no approved video to post today`); return row;
      }
      choice = { kind: 'video', video: pick, passedOver: refused };
      itemId = pick.id;
      caption = captionFor(channel, choice, {});
      // The binding evidence: the video's Arabic title line (tiktokVideoCaption() leads with it when the caption lacks it).
      evidence = pick.script.title.ar.trim();
      if (!caption.includes(evidence)) throw new Error(`${channel}: caption does not carry its binding evidence "${evidence}"`);
      log(`${channel}: ${date} → video ${itemId} (approved ${pick.approval.reviewedAt}; ${caption.length} chars)`);
      // A dry or render-only run copies the MP4 under <dataDir>/<channel>/dry/ (never the RAM-backed /tmp) and
      // removes that copy on every way out of this run (removeDryVideo() in run()'s finally, and on SIGTERM).
      if (dry || renderOnly) { fs.mkdirSync(path.join(data, channel, 'dry'), { recursive: true }); workRoot = dryVideoRoot = fs.mkdtempSync(path.join(data, channel, 'dry', `${date}-`)); }
      else workRoot = candidateWorkRoot(data, channel, date, itemId);
      files = [videoMedia(channel, pick, workRoot)];
    }
    // Otherwise a property (education only as the fallback), as before.
    if (!video) {
      let live = null, catalogueFailed = false, why = '';
      try { live = await deps.catalogue(deps.fetchImpl ?? fetch, now); }
      catch (e) { catalogueFailed = true; why = redact(e); }
      if (catalogueFailed) {
        // A failed fetch is not "no property today": before the day's last timer run (lastRun, judged on the clock as
        // browserBeat() judges a run's end) nothing is posted or recorded and the next tick retries. The last run keeps
        // the education fallback, as does a healthy catalogue with no eligible property. --kind education needs no catalogue.
        const t = ksaNow(clock());
        if (kind !== 'education' && t.date === date && t.time < CHANNELS[channel].lastRun) {
          log(`${channel}: live catalogue unavailable (${why}); not the day's last run (${CHANNELS[channel].lastRun} Riyadh), so nothing is posted or recorded and the next run retries`);
          return { status: 'not-due', reason: 'live catalogue unavailable' };
        }
        log(`${channel}: live catalogue unavailable (${why}); property posts are off for this run`);
      }
      const reviews = read(path.join(root, 'marketing/daily/property-reviews.json'));
      const pool = educationPool(read(path.join(root, 'marketing/daily/content.json')));
      // Media fallback (before any intent record only): a property whose reviewed media is unavailable or changed
      // is logged and alerted and the next candidate is tried, up to MEDIA_FALLBACK_CANDIDATES properties.
      const skip = new Set();
      for (let attempt = 0; ; attempt++) {
        choice = chooseToday({ channel, date, now, listings: (live?.listings ?? []).filter(l => !skip.has(l.id)), reviews, advertiser: live?.advertiser, events, pool, repeatDays: rules.repeatDays, rules, only: kind });
        if (!choice) {
          if (skip.size) throw new Error(`${channel}: no candidate's reviewed media is usable (${[...skip].join(', ')}); nothing recorded or sent`);
          const row = { channel, date, id: entryId(channel, date), status: 'skipped-nothing-eligible' };
          if (!dry && !events.some(e => e.channel === channel && e.date === date && e.status === row.status)) appendRecord(ledger, row);
          log(`${channel}: nothing eligible today`); return row;
        }
        itemId = choice.kind === 'property' ? choice.listing.id : choice.item.id;
        // Everything burned into the pixels gets the caption's refusal too.
        assertRenderable(renderedStrings(choice, live?.advertiser));
        caption = captionFor(channel, choice, { advertiser: live?.advertiser, fal: live?.advertiser?.fal ?? deps.fal });
        // What a confirmed post must also show besides the full caption: the listing id, or the topic line.
        evidence = choice.kind === 'property' ? choice.listing.id : (channel === 'tiktok' ? choice.item.topic.ar : choice.item.topic.en);
        if (!caption.includes(evidence)) throw new Error(`${channel}: caption does not carry its binding evidence "${evidence}"`);
        log(`${channel}: ${date} → ${choice.kind} ${itemId}${choice.frameOrder ? ` frames ${choice.frameOrder.join(',')}` : ''} (${caption.length} chars)`);
        // Each candidate renders into its own directory; a failed candidate's files are removed before the next.
        workRoot = dry ? fs.mkdtempSync(path.join(os.tmpdir(), `bona-${channel}-dry-`)) : candidateWorkRoot(data, channel, date, itemId);
        try { files = await renderMedia(channel, choice, workRoot, deps, live?.advertiser); break; }
        catch (e) {
          if (choice.kind !== 'property' || e?.media !== true || attempt + 1 >= MEDIA_FALLBACK_CANDIDATES) throw e;
          log(`${channel}: media for ${itemId} unusable (${redact(e)}); trying the next candidate`);
          if (!dry) appendRecord(path.join(data, channel, 'alerts.jsonl'), { channel, date, status: 'media-fallback', listingId: itemId, reason: redact(e) });
          fs.rmSync(workRoot, { recursive: true, force: true });
          skip.add(itemId);
        }
      }
    }
    log(`${channel}: media ${files.map(f => path.basename(f)).join(', ')}`);
    // A video's render-only copy is removed when the run ends (removeDryVideo), so no path to it is returned.
    if (renderOnly && choice.kind === 'video') log(`${channel}: render-only: the approved MP4 copy checked out and is removed again; nothing to keep`);
    if (renderOnly) return { status: 'rendered', choice: { kind: choice.kind, itemId, frameOrder: choice.frameOrder }, caption, files: choice.kind === 'video' ? [] : files };

    // A video's approval at instant `t`, from the files as they are now (approvals.json, the script, the policy, the
    // approved MP4): null while it still holds with the same MP4 and caption, else why not.
    const videoChanged = t => {
      const again = checkVideo(itemId, { channel, root, now: t, approvedDir, policy: loadPolicy(root), catalogue: liveCat });
      if (!again.ok || again.approval.mp4Sha256 !== choice.video.approval.mp4Sha256 || captionFor(channel, { kind: 'video', video: again }, {}) !== caption)
        return `${itemId} changed (${again.reasons.map(r => r.code).join(', ') || 'MP4 or caption'})`;
      return null;
    };
    const recheck = async () => {
      if (choice.kind === 'video') {
        if (choice.video.approval.kind === AD_KIND) liveCat = await adCatalogue(clock());
        const why = videoChanged(new Date(+clock() + VIDEO_POST_MARGIN_MS));
        if (why) throw new Error(`${why} during preflight; nothing recorded or sent`);
        if (fileSha256(files[0]) !== choice.video.approval.mp4Sha256) throw new Error(`${itemId}: the work copy of the MP4 changed during preflight`);
        return;
      }
      if (choice.kind !== 'property') return;
      // Changed facts, withdrawn stock or a changed advertiser stop the run before anything is uploaded.
      const current = await deps.catalogue(deps.fetchImpl ?? fetch, now);
      const updated = current.listings.find(x => x.id === choice.listing.id);
      if (!updated || fingerprint(updated) !== fingerprint(choice.listing) || eligibility(updated, choice.review, current.advertiser, now, rules).length)
        throw Object.assign(new Error(`${choice.listing.id} changed during preflight`), { beforeClick: true });
    };
    await recheck();
    const base = { channel, date, id: entryId(channel, date), kind: choice.kind, itemId, ...(choice.kind === 'property' ? { listingId: itemId, frameOrder: choice.frameOrder, images: choice.images } : {}),
      ...(choice.kind === 'video' ? { mp4Sha256: choice.video.approval.mp4Sha256 } : {}) };
    const runId = `${channel}-${date}-${process.pid}`;
    const winFiles = deps.cdp.stageForUpload(files, runId);
    const unstageNow = () => deps.cdp.unstage(runId);
    cleanups.add(unstageNow);
    let tab = null;
    const closeOpenTab = async () => { if (tab) await deps.cdp.closeTab?.(tab.id); };
    cleanups.add(closeOpenTab);
    let intent = false;
    const commit = async () => {
      const t = clock(), at = inWindow(channel, t);
      if (!anyTime && (!at.ok || at.date !== date)) return at.why ?? 'day changed';
      // A video upload can take minutes: its approval must still hold when Post is clicked. The adapter's readiness
      // wait and checks come after this, so the approval must last VIDEO_POST_MARGIN_MS beyond now.
      if (choice.kind === 'video') {
        let why;
        try { if (choice.video.approval.kind === AD_KIND) liveCat = await adCatalogue(t); why = videoChanged(new Date(+t + VIDEO_POST_MARGIN_MS)); } catch (e) { why = `${itemId}: ${e.message}`; }
        if (why) { log(`${channel}: ${why} during the upload; not posted, nothing recorded`); return `${why} during the upload`; }
      }
      appendRecord(ledger, { ...base, status: 'intent', caption, ...(choice.passedOver?.length ? { passedOver: choice.passedOver } : {}) });
      intent = true;
      return true;
    };
    try {
      // A video goes up byte for byte: the staged copy the Windows Chrome reads must hash to the approval.
      if (choice.kind === 'video') {
        const staged = deps.cdp.stagedFile?.(runId, files[0]);
        if (!staged || !fs.existsSync(staged) || fileSha256(staged) !== choice.video.approval.mp4Sha256) throw new Error(`${itemId}: the staged upload copy does not match the approved MP4; nothing recorded or sent`);
      }
      const result = await deps.cdp.withTab('about:blank', s => drive(channel, s, winFiles, caption, { dry, shots, date, commit, sites: deps.sites, evidence,
        confirmMs: choice.kind === 'video' ? VIDEO_CONFIRM_MS : null }),
        { onOpen: t => { tab = t; }, onClose: () => { tab = null; } });
      if (result.status === 'published') {
        // TikTok: the Studio row's status words (privacy, processing / under review …) as seen when it was bound.
        appendRecord(ledger, { ...base, status: 'published', url: result.url, ...(result.studio ? { studio: result.studio } : {}) });
        log(`${channel}: published ${result.url}${result.studio ? ` (Studio: ${result.studio})` : ''}`);
      } else if (result.status === 'unconfirmed') {
        appendRecord(ledger, { ...base, status: 'uncertain', signal: result.signal, ...(result.blocked ? { blocked: result.blocked } : {}) });
        throw Object.assign(new Error(`${channel}: Post was clicked (${result.signal}) but the new post was not seen on the account${result.blocked ? ` (${result.blocked})` : ''}; recorded uncertain, the channel is blocked until reconciled`), { uncertain: true });
      } else log(`${channel}: ${result.status}${result.preClick ? ` (pre-click checks ${result.preClick}; baseline ${result.existing} existing)` : ''}${result.screenshots ? ` — ${result.screenshots.join(', ')}` : ''}`);
      if (dry && result.preClick && result.preClick !== 'passed') throw new Error(`${channel}: dry run filled the form but the pre-click checks ${result.preClick}`);
      return { ...result, choice: { kind: choice.kind, itemId, frameOrder: choice.frameOrder }, caption, files };
    } catch (e) {
      if (intent && !e.uncertain) {
        if (e.beforeClick) appendRecord(ledger, { ...base, status: 'confirmed-not-published', evidence: `failed before Post was clicked: ${redact(e)}` });
        else { appendRecord(ledger, { ...base, status: 'uncertain', error: redact(e) }); e.uncertain = true; }
      }
      throw e;
    } finally {
      try { unstageNow(); } catch { /* staging is best effort */ }
      cleanups.delete(unstageNow); cleanups.delete(closeOpenTab);
      if (dry) fs.rmSync(workRoot, { recursive: true, force: true });
    }
  };
  if (renderOnly) { cleanups.add(removeDryVideo); try { return await operation(); } finally { removeDryVideo(); cleanups.delete(removeDryVideo); } }
  // Dry runs take the same lock: they discard drafts, so they must never overlap a live run.
  const release = acquireLock(lockPath(data, channel), { env });
  cleanups.add(release); cleanups.add(removeDryVideo);
  try { return await operation(); } finally { removeDryVideo(); cleanups.delete(removeDryVideo); release(); cleanups.delete(release); }
}

/**
 * What Uptime Kuma should hear about a live run: up on a publication, and on an off day (policy
 * `days`: nothing was due) or a `video-manual` day; down at once while the channel is blocked by an uncertain post (both
 * also for an --any-time run outside the window); otherwise,
 * for a run started inside the channel's window and days, down when it was the day's last run — it
 * ENDED at or after the last timer time (`lastRun`; a run still going then absorbs that timer's
 * start) — and the day still has no post. `now` = run start, `end` = when it finished. The monitors'
 * own interval catches a run that never happens.
 */
export function browserBeat(channel, { result = null, error = null, now = new Date(), end = now, dry = false } = {}) {
  const c = CHANNELS[channel];
  if (!c || dry) return null;
  const status = result?.status ?? null, uncertain = Boolean(error?.uncertain);
  if (status === 'kind-mismatch') return null; // a hand run refused before it started: it says nothing about the day
  if (uncertain || ['published', 'already-published', 'off-day', 'video-manual'].includes(status)) return heartbeatFor({ status, error, now, uncertain });
  if (!inWindow(channel, now).ok) return null;
  if (status === 'paused') return heartbeatFor({ status, now });
  const start = ksaNow(now), fin = ksaNow(end);
  return heartbeatFor({ status, error, now, last: fin.date !== start.date || fin.time >= c.lastRun });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { values: a, positionals } = parseArgs({ allowPositionals: true, options: {
    'dry-run': { type: 'boolean', default: false }, 'any-time': { type: 'boolean', default: false },
    kind: { type: 'string' }, shots: { type: 'string' }, 'render-only': { type: 'boolean', default: false },
  } });
  const channel = positionals[0];
  const dry = a['dry-run'] || a['render-only'];
  const now = dry && process.env.BONA_BROWSER_TEST_NOW ? new Date(process.env.BONA_BROWSER_TEST_NOW) : new Date();
  if (a.kind && !['property', 'education', 'video'].includes(a.kind)) { console.error('--kind property|education|video'); process.exit(1); }
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, async () => {
    console.error(`browser-publish ${channel}: ${sig}; closing the tab, removing staged files, releasing the lock`);
    await runCleanups();
    process.exit(143);
  });
  let result = null, error = null;
  try {
    result = await run(channel, { dry, anyTime: a['any-time'], kind: a.kind ?? null, shots: a.shots ?? null, renderOnly: a['render-only'], now });
    if (dry) console.log(JSON.stringify({ status: result.status, choice: result.choice, files: result.files, screenshots: result.screenshots, caption: result.caption }, null, 1));
  } catch (e) {
    error = e;
    const data = dataDir(process.env);
    if (!dry && CHANNELS[channel]) appendRecord(path.join(data, channel, 'alerts.jsonl'), { channel, status: e.uncertain ? 'uncertain' : 'needs-attention', kind: e.kind ?? null, reason: redact(e) });
    console.error(`browser-publish ${channel ?? ''}: ${redact(e)}`);
    process.exitCode = e.uncertain ? 2 : 1;
  }
  // Uptime Kuma (owner's Telegram): logged, never changes the exit code. 2026-10-21 → 11-08 the channels
  // sat blocked for 18 days with the alerts only in <channel>/alerts.jsonl.
  if (!dry && CHANNELS[channel]) {
    try { await pushHeartbeat(channel, browserBeat(channel, { result, error, now, end: new Date() }), { dataDir: dataDir(process.env) }); }
    catch { console.error(`browser-publish ${channel}: heartbeat push failed`); }
  }
}
