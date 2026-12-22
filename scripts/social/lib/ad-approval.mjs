// Listing ads (kind "listing-ad", made by make-ad.mjs) on the video publishing path: the approval
// record approve-ad.mjs writes into marketing/video/approvals.json, and the check the publishers run
// before they post one (video-approval.mjs videoEligibility() and video-daily.mjs checkVideo() call it).
//
// This module is on the publishing path, so it imports nothing of the renderer (no fonts.mjs, no
// listing.mjs, no ad-script.mjs): the bona-daily@ service has a read-only home, and fonts.mjs writes a
// fontconfig cache at import. It reads src/data/listings.json and src/data/site.json as plain JSON.
//
// An ad is bound to its listing. The approval keeps the listing's slug and price; at posting time the
// listing must still be on the website, available, for sale (not rent), with no photo note, and with
// the same slug and price, because the video and the caption show that price and link. The script file
// (marketing/video/ads/<listingId>.json) must still hash to the approved script, the caption must still
// hash to the approved caption, and the approved MP4 must still hash to the approved bytes. The full
// script lint (every on-screen line word for word from the listing) ran when the ad was rendered and
// again when it was approved; a later edit of the listing's texts does not stop an approved ad.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { REPO_ROOT } from './repo-root.mjs';

export const AD_KIND = 'listing-ad';
export const CUTS = Object.freeze(['tiktok', 'reels']);
/** The channels each cut is made for: the TikTok cut's safe zone is TikTok's; the Reels cut serves Instagram and Facebook. */
export const CUT_CHANNELS = Object.freeze({ tiktok: Object.freeze(['tiktok']), reels: Object.freeze(['facebook', 'instagram']) });
/** How long an ad approval lasts when the policy names no `adValidDays` (the listing itself is re-checked at every post). */
export const AD_VALID_DAYS = 30;
const DAY_MS = 86_400_000;
const HEX64 = /^[0-9a-f]{64}$/;

const sha256 = (x) => crypto.createHash('sha256').update(x).digest('hex');
function fileSha256(file) {
  const h = crypto.createHash('sha256');
  const buf = Buffer.alloc(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try { for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n)); } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

/** The approval id of one cut of one listing's ad: `v-ad-bona-w022-tiktok` (a `v-…` video id, so the journals and ledgers name it like any video). */
export const adApprovalId = (listingId, cut) => `v-ad-${String(listingId).toLowerCase()}-${cut}`;
/** The committed script of a listing's ad. */
export const adScriptPath = (root, listingId) => path.join(root, 'marketing', 'video', 'ads', `${listingId}.json`);
/**
 * The voice a listing ad must have: the policy's ad voice (`adTts`, owner 20 Dec 2026: the cinematic-tour ads keep the
 * voice Abdulrahman), else the voice of every other video (`tts`). approve-ad, approve-ad-v2 and adEligibility() all use it.
 */
export const adVoicePin = (policy) => policy?.adTts ?? policy?.tts;
/** The listing's price as the approval keeps it (and compares it). */
export const priceKey = (p) => ({ amount: p?.amount ?? null, currency: p?.currency ?? null, from: Boolean(p?.from) });
/** The caption's link to the listing page: the slug inside it must be the listing's slug. */
export const listingPagePart = (slug) => `/properties/${slug}/`;

/** Problems with one listing-ad approval record's shape (empty = well formed). The register test runs it on every record. */
export function adRecordProblems(id, a) {
  const p = [];
  if (!a || typeof a !== 'object' || Array.isArray(a)) return [`${id}: record is not an object`];
  if (a.kind !== AD_KIND) p.push(`${id}: kind must be "${AD_KIND}"`);
  if (a.status !== 'approved') p.push(`${id}: status must be "approved"`);
  if (!String(a.reviewer ?? '').trim()) p.push(`${id}: reviewer missing`);
  if (!(Date.parse(a.reviewedAt) > 0)) p.push(`${id}: reviewedAt is not a date`);
  if (!(Number.isInteger(a.validDays) && a.validDays > 0)) p.push(`${id}: validDays must be a positive integer`);
  if (typeof a.listingId !== 'string' || !/^[A-Z0-9-]+$/.test(a.listingId)) p.push(`${id}: listingId must be a listing id`);
  if (!CUTS.includes(a.cut)) p.push(`${id}: cut must be one of ${CUTS.join(', ')}`);
  if (typeof a.listingId === 'string' && CUTS.includes(a.cut) && id !== adApprovalId(a.listingId, a.cut)) p.push(`${id}: id must be ${adApprovalId(a.listingId, a.cut)}`);
  if (!Array.isArray(a.channels) || !a.channels.length) p.push(`${id}: channels missing`);
  else if (CUTS.includes(a.cut) && a.channels.some((c) => !CUT_CHANNELS[a.cut].includes(c))) p.push(`${id}: the ${a.cut} cut is made for ${CUT_CHANNELS[a.cut].join(', ')} only`);
  if (typeof a.listing?.slug !== 'string' || !a.listing.slug) p.push(`${id}: listing.slug missing`);
  if (!(Number.isSafeInteger(a.listing?.price?.amount) && a.listing.price.amount > 0) || typeof a.listing?.price?.currency !== 'string') p.push(`${id}: listing.price needs amount and currency`);
  if (!String(a.title ?? '').trim()) p.push(`${id}: title missing`);
  if (typeof a.caption?.ar !== 'string' || !a.caption.ar.trim()) p.push(`${id}: caption.ar missing`);
  if (!Array.isArray(a.caption?.hashtags) || a.caption.hashtags.some((t) => typeof t !== 'string')) p.push(`${id}: caption.hashtags must be a list of strings`);
  for (const k of ['scriptSha256', 'captionSha256', 'mp4Sha256']) if (!HEX64.test(a[k] ?? '')) p.push(`${id}: ${k} is not a sha256`);
  if (typeof a.caption?.ar === 'string' && HEX64.test(a.captionSha256 ?? '') && sha256(a.caption.ar) !== a.captionSha256) p.push(`${id}: caption.ar does not hash to captionSha256`);
  if (!a.tts?.voiceId || !a.tts?.model || !a.tts?.engine) p.push(`${id}: tts needs engine, voiceId and model`);
  if (!(Number.isInteger(a.mp4Bytes) && a.mp4Bytes > 0)) p.push(`${id}: mp4Bytes must be a positive integer`);
  if (!(a.durationSec > 0)) p.push(`${id}: durationSec missing`);
  return p;
}

/** The caption a publisher posts for an approved ad: the approved Arabic text as it is (no English block), and its hashtags. */
export const adCaption = (a) => ({ ar: String(a?.caption?.ar ?? ''), en: '', hashtags: [...(a?.caption?.hashtags ?? [])] });
/** What the publishers read as the video's "script": its kind and the Arabic title line (the Facebook video title; TikTok's binding evidence). */
export const adScriptView = (id, a) => Object.freeze({ id, kind: AD_KIND, listingId: a.listingId, cut: a.cut, title: Object.freeze({ ar: String(a.title ?? '').trim() }) });

/**
 * Why an approved ad's caption may not be posted (empty = fine): it must carry the advertiser line with
 * the broker's FAL number, end with the policy's AI-voice line, link to the listing's page and show its
 * price digits. `refuseText` (lib/facebook.mjs, passed in) applies the forbidden-phrase rules.
 */
export function adCaptionProblems(a, { policy, site, listing, refuseText }) {
  const p = [];
  const ar = String(a?.caption?.ar ?? '');
  const adv = site?.advertiser ?? {};
  if (!adv.fal || !ar.includes(`رخصة فال ${adv.fal}`) || !ar.includes(String(adv.name?.ar ?? '\u0000'))) p.push('the advertiser line (name and FAL licence) is missing');
  const lines = ar.split('\n').map((s) => s.trim()).filter(Boolean);
  if (!policy?.disclosure?.ar || lines.at(-1) !== policy.disclosure.ar) p.push('the AI-voice line is not the last line');
  if (listing?.slug && !ar.includes(listingPagePart(listing.slug))) p.push('the caption does not link to the listing page');
  if (Number.isSafeInteger(listing?.price?.amount) && !ar.includes(listing.price.amount.toLocaleString('en-US'))) p.push('the caption does not show the listing price');
  if (/\{\{|\}\}/.test(ar)) p.push('placeholder text');
  const why = refuseText ? refuseText(`${ar}\n${(a?.caption?.hashtags ?? []).join(' ')}`) : null;
  if (why) p.push(why);
  return p;
}

function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
/** The listing as the website shows it now (src/data/listings.json), or null. */
export function liveListing(root, listingId) {
  const file = path.join(root, 'src', 'data', 'listings.json');
  if (!fs.existsSync(file)) return null;
  const all = readJson(file);
  return Array.isArray(all) ? all.find((x) => x?.id === listingId) ?? null : null;
}

/** How old the live catalogue (its `generatedAt`) may be before no ad is posted from it (property-publish.mjs catalogue() uses the same 48 h). */
export const CATALOGUE_MAX_AGE_MS = 48 * 3_600_000;
/** Is there a listing-ad approval that is still approved? (The publishers fetch the live catalogue only when one exists.) */
export const hasAdApprovals = (approvals) => Object.values(approvals ?? {}).some((a) => a?.kind === AD_KIND && a?.status === 'approved');
/**
 * The live catalogue for the ad checks, or null when it cannot be read (the ad checks then fail closed). `fetchCatalogue` is
 * async and throws on a bad or stale catalogue (property-publish.mjs catalogue()); the caller passes it in so this module stays light.
 */
export async function loadAdCatalogue(fetchCatalogue, { log = () => {} } = {}) {
  try { return await fetchCatalogue(); } catch (e) { log(`live catalogue unavailable for the ad check (${String(e?.message ?? e).slice(0, 200)}); listing ads are passed over`); return null; }
}

/** Why the listing no longer fits its approved ad (empty = still fits). */
export function listingDriftProblems(a, l) {
  if (!l) return [{ code: 'listing_gone', detail: `${a.listingId} is not in src/data/listings.json` }];
  const r = [];
  if (l.status !== 'available') r.push({ code: 'listing_unavailable', detail: String(l.status) });
  if (l.category === 'rent') r.push({ code: 'listing_unavailable', detail: 'rent listing' });
  if (l.photoNote != null) r.push({ code: 'listing_unavailable', detail: 'the listing has a photo note' });
  if (l.price?.onRequest) r.push({ code: 'price_changed', detail: 'price on request' });
  else if (JSON.stringify(priceKey(l.price)) !== JSON.stringify(priceKey(a.listing?.price))) r.push({ code: 'price_changed', detail: `${JSON.stringify(priceKey(a.listing?.price))} -> ${JSON.stringify(priceKey(l.price))}` });
  if (l.slug !== a.listing?.slug) r.push({ code: 'listing_changed', detail: `slug ${a.listing?.slug} -> ${l.slug}` });
  return r;
}

/**
 * The live-site check (the committed check stays: a W listing is committed before the site rebuilds, but TK status and
 * price reach the site only in CI). The live catalogue (the site's social-catalogue.json) must be present and not older
 * than 48 h, and must list the ad's listing as available, with the approved price and slug. Empty = fine.
 */
export function catalogueProblems(a, catalogue, now = new Date()) {
  if (!catalogue || !Array.isArray(catalogue.listings)) return [{ code: 'catalogue_unavailable', detail: 'the live catalogue was not read' }];
  const age = new Date(now).getTime() - Date.parse(catalogue.generatedAt);
  if (!Number.isFinite(age) || age > CATALOGUE_MAX_AGE_MS) return [{ code: 'catalogue_unavailable', detail: `the live catalogue is stale or undated (${catalogue.generatedAt})` }];
  const l = catalogue.listings.find((x) => x?.id === a.listingId);
  if (!l) return [{ code: 'listing_gone', detail: `${a.listingId} is not in the live catalogue` }];
  return listingDriftProblems(a, l).map((r) => ({ code: r.code, detail: `live site: ${r.detail}` }));
}

/**
 * Is this approved ad usable now? The listing-ad branch of videoEligibility(): { ok, reasons, approval,
 * script, mp4 }. Codes: not_approved, approval_invalid, script_missing, script_changed, voice_changed,
 * approval_expired, listing_gone, listing_unavailable, price_changed, listing_changed, catalogue_unavailable, mp4_missing, mp4_changed.
 */
export function adEligibility(id, a, { root = REPO_ROOT, now = new Date(), approvedDir, policy, catalogue }) {
  const reasons = [];
  const no = (code, detail = '') => reasons.push({ code, detail });
  if (!a || a.status !== 'approved') return { ok: false, reasons: [{ code: 'not_approved', detail: id }] };
  const shape = adRecordProblems(id, a);
  if (shape.length) return { ok: false, reasons: [{ code: 'approval_invalid', detail: shape.join(' | ') }], approval: a, script: null, mp4: null };

  const file = adScriptPath(root, a.listingId);
  if (!fs.existsSync(file)) no('script_missing', file);
  else if (sha256(fs.readFileSync(file)) !== a.scriptSha256) no('script_changed', file);
  const pin = adVoicePin(policy);
  if (a.tts.engine !== 'elevenlabs' || a.tts.voiceId !== pin?.voiceId || a.tts.model !== pin?.model) no('voice_changed', `${a.tts.voiceId}/${a.tts.model}`);
  const expires = Date.parse(a.reviewedAt) + a.validDays * DAY_MS;
  if (!(expires > new Date(now).getTime())) no('approval_expired', `${a.reviewedAt} + ${a.validDays} days`);
  for (const r of listingDriftProblems(a, liveListing(root, a.listingId))) no(r.code, r.detail);
  // Also the live site (`catalogue`; missing or stale = no ad): the committed file lacks TK status and price.
  for (const r of catalogueProblems(a, catalogue, now)) no(r.code, r.detail);

  const mp4 = path.join(approvedDir, `${a.mp4Sha256}.mp4`);
  if (!fs.existsSync(mp4)) no('mp4_missing', mp4);
  else if (fs.statSync(mp4).size !== a.mp4Bytes || fileSha256(mp4) !== a.mp4Sha256) no('mp4_changed', mp4);
  return { ok: reasons.length === 0, reasons, approval: a, script: adScriptView(id, a), mp4 };
}
