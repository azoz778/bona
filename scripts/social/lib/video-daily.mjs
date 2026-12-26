// Video days and the choice of the approved video to post (PR-3a). Shared by the Facebook path
// (video-publish.mjs, run from daily-publish.mjs) and the TikTok path (browser-publish.mjs). No
// network: it reads marketing/video/{policy.json, approvals.json, scripts/}, the approved MP4s and
// the channel's own journal or ledger rows.
//
// Owner 2026-12-08: videos on Mon, Wed and Sat (the video policy's `days`), property on Sun, Tue and
// Thu (the property policy's `days`), Friday rests. On a video day a channel the video policy lists
// in `autoPublish` (Facebook, TikTok, and Instagram since PR-3b) posts the OLDEST approved video (by
// reviewedAt) not yet published on that channel, and never a property; a channel listed only in
// `channels` posts nothing and reports `video-manual`. Rollback: remove a channel from `autoPublish`.
import fs from 'node:fs';
import path from 'node:path';
import { WEEKDAYS, riyadhWeekday } from './property-daily.mjs';
import { refuseText } from './facebook.mjs';
import { loadApprovals, videoEligibility } from './video-approval.mjs';
import { KINDS, composeCaption, loadPolicy } from './video-script.mjs';
import { AD_KIND, adCaption, adCaptionProblems, liveListing } from './ad-approval.mjs';
import { REPO_ROOT } from './repo-root.mjs';

/** The channels the publishers can post a video to: Facebook (Graph /video_reels), TikTok (browser), Instagram (Graph REELS upload, PR-3b). */
export const AUTO_CHANNELS = Object.freeze(['facebook', 'tiktok', 'instagram']);
/** TikTok: a voiced 15–30 s video can take longer to process than a silent reel; poll Studio up to 10 min (property: 6). */
export const VIDEO_CONFIRM_MS = 10 * 60_000;
/** TikTok: at the intent the approval must still be valid this long, to cover the adapter's wait for Post (≤ 60 s) and its checks. */
export const VIDEO_POST_MARGIN_MS = 15 * 60_000;

/** marketing/video/policy.json → { days: [weekday numbers], channels, autoPublish, kinds }. Anything unreadable throws. */
export function videoRules(policy) {
  const days = policy?.days;
  if (!Array.isArray(days) || !days.length || new Set(days).size !== days.length || days.some(d => !WEEKDAYS.includes(d))) throw new Error('Invalid days in the video policy');
  const channels = policy.channels;
  if (!Array.isArray(channels) || !channels.length || channels.some(c => typeof c !== 'string')) throw new Error('Invalid channels in the video policy');
  // Only an absent key means "nothing automatic"; anything else must be a list of the channels this code can post to.
  const auto = Object.hasOwn(policy, 'autoPublish') ? policy.autoPublish : [];
  if (!Array.isArray(auto) || new Set(auto).size !== auto.length || auto.some(c => !AUTO_CHANNELS.includes(c) || !channels.includes(c)))
    throw new Error(`Invalid autoPublish in the video policy (only ${AUTO_CHANNELS.join(', ')}, each one of its channels)`);
  const kinds = policy.kinds;
  if (!Array.isArray(kinds) || !kinds.length || kinds.some(k => !KINDS.includes(k) && k !== AD_KIND)) throw new Error('Invalid kinds in the video policy');
  return Object.freeze({ days: Object.freeze(days.map(d => WEEKDAYS.indexOf(d)).sort((a, b) => a - b)), channels: Object.freeze([...channels]),
    autoPublish: Object.freeze([...auto]), kinds: Object.freeze([...kinds]) });
}
/** The repository's video rules, or null when it has no video policy (no video days at all). */
export function loadVideoRules(root) {
  const file = path.join(root, 'marketing', 'video', 'policy.json');
  if (!fs.existsSync(file)) return null;
  return videoRules(JSON.parse(fs.readFileSync(file, 'utf8')));
}
/** True when `now`'s Riyadh weekday is a video day (the same weekday rule as the property days). */
export const isVideoDay = (rules, now = new Date()) => Boolean(rules?.days.includes(riyadhWeekday(now)));
/**
 * This channel's lane at `now`: 'auto' (a video day and the channel is in `autoPublish`: post a
 * video), 'manual' (a video day and the channel is only in `channels`: post nothing), or null (not a
 * video day, a channel the video policy does not name, or no video policy: the property path decides).
 */
export function videoLane(channel, now = new Date(), root) {
  const rules = loadVideoRules(root);
  if (!rules || !rules.channels.includes(channel) || !isVideoDay(rules, now)) return null;
  return rules.autoPublish.includes(channel) ? 'auto' : 'manual';
}

const VIDEO_ID = /^v-[a-z0-9-]+$/; // a script id (scriptProblems: "id must look like v-some-name"); not the doc's `v-…` placeholder
/**
 * The videos already published on this channel (`ids`; a published video never goes out there again),
 * and the published video rows whose video cannot be told (`unknown`). A `published` row names its
 * video by its own `itemId` (a `v-…` script id, with or without `kind`); failing that, by the `itemId`
 * of the latest `intent` before it with the same attempt `id`, so a hand-written settle line without
 * `itemId` (or with the placeholder) still counts. A row without its own id is a video row when it or
 * that intent says `kind: "video"`, or its id is a video journal id (`bona-video-…`). A row whose own
 * id differs from that intent's is a `conflict`: both ids count, and pickVideo() stops until it is fixed.
 */
export function publishedVideos(events, channel) {
  const ids = new Set(), unknown = [], conflicts = [];
  const mine = events.filter(e => e.channel === channel);
  const valid = x => typeof x === 'string' && VIDEO_ID.test(x);
  mine.forEach((p, j) => {
    if (p.status !== 'published') return;
    // The attempt's LATEST intent before this row (an earlier failed attempt under the same id was another video).
    const intent = mine.slice(0, j).findLast(e => e.status === 'intent' && e.id === p.id);
    // A row's own video id always counts (a hand settle may carry neither `kind` nor a matching intent).
    if (valid(p.itemId)) {
      ids.add(p.itemId);
      if (valid(intent?.itemId) && intent.itemId !== p.itemId) { ids.add(intent.itemId); conflicts.push({ row: p, own: p.itemId, intent: intent.itemId }); }
      return;
    }
    const isVideo = p.kind === 'video' || intent?.kind === 'video' || String(p.id).startsWith('bona-video-');
    if (!isVideo) return;
    if (valid(intent?.itemId)) ids.add(intent.itemId); else unknown.push(p);
  });
  return { ids, unknown, conflicts };
}
export const publishedVideoIds = (events, channel) => publishedVideos(events, channel).ids;

/** Why a composed caption may not be posted (empty = fine). It is verified, never rewritten. */
export function captionProblems(caption, policy) {
  const p = [];
  for (const lang of ['ar', 'en']) {
    const text = String(caption?.[lang] ?? '');
    const blocks = text.split('\n\n').map(s => s.trim());
    if (!text.includes(String(policy?.brokerPhrase?.[lang] ?? '\u0000'))) p.push(`${lang}: the broker line is missing`);
    if (!policy?.disclosure?.[lang] || blocks.at(-1) !== policy.disclosure[lang]) p.push(`${lang}: the AI-voice line is not the last line`);
  }
  const why = refuseText(`${caption?.ar ?? ''}\n${caption?.en ?? ''}\n${(caption?.hashtags ?? []).join(' ')}`);
  if (why) p.push(why);
  if (/\{\{|\}\}/.test(`${caption?.ar ?? ''}${caption?.en ?? ''}`)) p.push('placeholder text');
  return p;
}

/**
 * Everything that must hold for this approved video to be posted on this channel now: the approval
 * (status, validDays), the script (lint, every cited quote), the script and caption hashes, the MP4
 * bytes and size (videoEligibility()), plus the channel being listed in the approval and the policy,
 * the kind allowed by the policy and equal to the script's, no listing bound, and the caption
 * carrying the broker line with the AI-voice line last. A listing ad (kind "listing-ad") is bound to
 * its listing instead, which adEligibility() re-checks, and its approved Arabic caption must carry the
 * advertiser line, the listing's link and price, and the AI-voice line last (adCaptionProblems()). `catalogue` is the live
 * site's catalogue (fetched once per run by the publisher): a listing ad needs it, fresh, with its listing still available
 * at the approved price and slug; without it no ad is usable (fail closed).
 * Returns { ok, reasons, approval, script, mp4, caption }.
 */
export function checkVideo(id, { channel, approvals, root = REPO_ROOT, now = new Date(), approvedDir, policy = loadPolicy(root), catalogue }) {
  const e = videoEligibility(id, { approvals, root, now, approvedDir, policy, catalogue });
  const reasons = [...e.reasons];
  const a = e.approval;
  const ad = a?.kind === AD_KIND;
  if (a) {
    if (!Array.isArray(a.channels) || !a.channels.includes(channel)) reasons.push({ code: 'channel_not_approved', detail: channel });
    if (!Array.isArray(policy.channels) || !policy.channels.includes(channel)) reasons.push({ code: 'channel_not_in_policy', detail: channel });
    if (!Array.isArray(policy.kinds) || !policy.kinds.includes(a.kind) || (e.script && e.script.kind !== a.kind)) reasons.push({ code: 'kind_not_allowed', detail: String(a.kind) });
    // A listing ad is bound to its listing on purpose (adEligibility() re-checks that listing); other kinds may not be.
    if (!ad && (a.listingId != null || a.property != null)) reasons.push({ code: 'listing_bound', detail: 'walkthroughs are deferred' });
    if (!(Number.isInteger(a.mp4Bytes) && a.mp4Bytes > 0)) reasons.push({ code: 'mp4_size_unknown', detail: String(a.mp4Bytes) });
  }
  let caption = null;
  if (ad && e.script && !reasons.length) {
    // The approved Arabic caption as it is: checked (advertiser line, AI-voice line last, the listing's link and price), never rewritten.
    caption = adCaption(a);
    const site = JSON.parse(fs.readFileSync(path.join(root, 'src', 'data', 'site.json'), 'utf8'));
    const cp = adCaptionProblems(a, { policy, site, listing: liveListing(root, a.listingId), refuseText });
    if (cp.length) reasons.push({ code: 'caption_unfit', detail: cp.join('; ') });
  } else if (e.script && !reasons.length) {
    try { caption = composeCaption(e.script, policy); } catch (err) { reasons.push({ code: 'caption_unfit', detail: err.message }); }
    const cp = caption ? captionProblems(caption, policy) : [];
    if (cp.length) reasons.push({ code: 'caption_unfit', detail: cp.join('; ') });
  }
  return { ok: reasons.length === 0, reasons, approval: a, script: e.script, mp4: e.mp4, caption };
}

/**
 * Today's video for this channel: the OLDEST approval (by reviewedAt, then id) that lists the channel,
 * was not yet published on it (`events`: the channel's journal or ledger rows) and passes checkVideo().
 * Throws (`uncertain`) while a published video row names no video, or another video than its intent
 * (publishedVideos().unknown / .conflicts).
 * Older ones that fail are passed over and returned in `refused` (id and reason codes). { pick, refused }.
 */
export function pickVideo(channel, { root, now = new Date(), approvedDir, events = [], policy = loadPolicy(root), approvals = loadApprovals(root), catalogue }) {
  const { ids: done, unknown, conflicts } = publishedVideos(events, channel);
  // Fail closed: a published video whose id cannot be told could be any of them, so none may go out.
  if (unknown.length) throw Object.assign(new Error(`${channel}: a published video line names no video (${unknown.map(e => `${e.id} ${e.date}`).join(', ')}); add its "itemId" (the v-… id of the video that went out) before any video posts again (docs/video-publishing.md)`), { uncertain: true });
  if (conflicts.length) throw Object.assign(new Error(`${channel}: ${conflicts.map(c => `settle line ${c.row.id} names ${c.own} but its intent names ${c.intent}`).join('; ')}; correct the line before any video posts again (docs/video-publishing.md)`), { uncertain: true });
  const at = id => { const t = Date.parse(approvals[id]?.reviewedAt); return Number.isFinite(t) ? t : Infinity; };
  const ids = Object.keys(approvals)
    .filter(id => approvals[id]?.status === 'approved' && Array.isArray(approvals[id].channels) && approvals[id].channels.includes(channel) && !done.has(id))
    .sort((x, y) => at(x) - at(y) || x.localeCompare(y));
  const refused = [];
  for (const id of ids) {
    const c = checkVideo(id, { channel, approvals, root, now, approvedDir, policy, catalogue });
    if (c.ok) return { pick: { id, ...c }, refused };
    refused.push({ id, reasons: c.reasons.map(r => r.code) });
  }
  return { pick: null, refused };
}

/** The Facebook entry for a picked video: lib/facebook.mjs refusal()/captionFromEntry() read it like a queue entry. */
export const facebookVideoEntry = pick => ({ platform: 'facebook', reviewStatus: 'approved', format: 'video', id: pick.id,
  caption: { ar: pick.caption.ar, en: pick.caption.en }, hashtags: [...pick.caption.hashtags], assets: [pick.mp4] });

