#!/usr/bin/env node
// Approve one cut of a cinematic-tour listing ad (format "cinematic-tour": the /bona-ad v2 method, built outside this
// repository, not by make-ad.mjs) for the video publishers:
//
//   node scripts/social/approve-ad-v2.mjs --listing BONA-W012 --cut tiktok --mp4 <the cut's 4K master> \
//        --reviewer "<who checked every frame, and the owner's word it relies on>" [--note "<owner's words>"] [--replace]
//
// The committed manifest marketing/video/ads/<listingId>.json names the look, the voice, what is spoken and shown,
// the end-card lines and the exact MP4 of each cut (sha256, bytes, seconds). This script checks the MP4 against it;
// that the look is accepted in ad-style.json; that the voice is the policy's ad voice; that the end card names the
// advertiser with the FAL number and discloses the AI, and never says Bona is licensed; that the price on screen is
// the listing's; that only an off-plan listing is called off-plan; that the listing still fits an ad (available, for
// sale, no photo note); and that the cut is within the policy's length. The caption is the listing's own
// (captionFor(), as for make-ad ads). Then, as approve-ad.mjs does, it copies the MP4 to the approved folder, checks
// that the publishers accept the record and writes it (kind "listing-ad") into approvals.json, which ships by PR.
// The publishing path is unchanged: it re-checks the record, the manifest's hash and the MP4 at every post.
// It posts nothing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './lib/fonts.mjs';
import { AD_KIND, CUTS, CUT_CHANNELS, AD_VALID_DAYS, adApprovalId, adRecordProblems, adScriptPath, adVoicePin, liveListing, listingDriftProblems, loadAdCatalogue, priceKey } from './lib/ad-approval.mjs';
import { hashtagsFor } from './lib/listing.mjs';
import { captionFor, probeDuration } from './make-ad.mjs';
import { approvedDirFor, fileSha256, loadApprovals } from './lib/video-approval.mjs';
import { loadPolicy, sha256 } from './lib/video-script.mjs';
import { storeAdApproval } from './approve-ad.mjs';

export const V2_FORMAT = 'cinematic-tour';

export function parseArgs(argv) {
  const o = { replace: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--listing') o.listing = argv[++i];
    else if (a === '--cut') o.cut = argv[++i];
    else if (a === '--mp4') o.mp4 = argv[++i];
    else if (a === '--reviewer') o.reviewer = argv[++i];
    else if (a === '--note') o.note = argv[++i];
    else if (a === '--replace') o.replace = true;
    else if (a === '--root') o.root = argv[++i];
    else if (a === '--approved-dir') o.approvedDir = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.listing || !o.cut || !o.mp4 || !String(o.reviewer ?? '').trim()) throw new Error('usage: approve-ad-v2.mjs --listing <id> --cut tiktok|reels --mp4 <file> --reviewer "<who>" [--note "<owner words>"] [--replace]');
  return o;
}

const texts = (m) => [...(m.spoken ?? []), ...(m.onScreen ?? []).flat(), ...(m.endCard?.fine ?? [])].map(String);

/** Why a manifest may not be approved for this listing (empty = fine). Exported for the tests. */
export function manifestProblems(m, l, { policy, site, style }) {
  const p = [];
  if (m?.format !== V2_FORMAT) return [`not a ${V2_FORMAT} manifest (format ${m?.format}); a make-ad ad is approved with approve-ad.mjs`];
  if (m.listingId !== l.id) p.push(`the manifest is for ${m.listingId}, not ${l.id}`);
  if (style?.looks?.[m.look]?.status !== 'accepted') p.push(`look ${m.look} is not accepted in ad-style.json (the owner has not said yes to that style)`);
  const pin = adVoicePin(policy), v = m.voice ?? {};
  if (!policy?.tts?.allowed?.includes(v.engine) || v.voiceId !== pin?.voiceId || v.model !== pin?.model) p.push('the ad was voiced with another voice or model than the policy pins for ads');
  if (m.listing?.slug !== l.slug || JSON.stringify(priceKey(m.listing?.price)) !== JSON.stringify(priceKey(l.price))) p.push('the listing changed since the ad was made (slug or price differs from the manifest)');
  const fine = (m.endCard?.fine ?? []).map(String);
  const adv = site?.advertiser ?? {};
  if (!adv.fal || !fine.some((t) => t.includes(String(adv.name?.ar ?? '\u0000'))) || !fine.some((t) => t.includes(`فال ${adv.fal}`))) p.push('the end card must name the advertiser and the FAL licence number');
  if (!/الذكاء الاصطناعي|مُولَّد|مولَّدة|مولدة/.test(fine.at(-1) ?? '')) p.push('the last end-card line must disclose the AI');
  const all = texts(m).join('\n');
  if (/بونا[^\n]{0,24}مرخ/.test(all)) p.push('a line says Bona is licensed (the licence is the broker\'s)');
  if (Number.isSafeInteger(l.price?.amount) && !(m.onScreen ?? []).flat().some((t) => String(t).includes(l.price.amount.toLocaleString('en-US')))) p.push('the price on screen is not the listing\'s price');
  if (l.category === 'off-plan' && !fine.some((t) => t.includes('الخارطة'))) p.push('an off-plan listing needs the off-plan line on the end card');
  if (l.category !== 'off-plan' && /الخارطة/.test(all)) p.push('only an off-plan listing may be called off-plan');
  for (const cut of CUTS) {
    const c = m.cuts?.[cut];
    if (!c || !/^[0-9a-f]{64}$/.test(c.mp4Sha256 ?? '') || !(Number.isInteger(c.mp4Bytes) && c.mp4Bytes > 0) || !(c.seconds > 0)) p.push(`cuts.${cut} needs mp4Sha256, mp4Bytes and seconds`);
  }
  return p;
}

/** The record for one cut, after every check; stored as approve-ad.mjs stores it. `now`, `listings` and `probe` are test hooks. */
export function approveAdV2(o, { now = new Date(), listings, probe = probeDuration, catalogue } = {}) {
  const root = o.root ?? REPO_ROOT;
  const policy = loadPolicy(root);
  if (!CUTS.includes(o.cut)) throw new Error(`--cut must be one of ${CUTS.join(', ')}`);
  const file = adScriptPath(root, o.listing);
  if (!fs.existsSync(file)) throw new Error(`commit the ad's manifest as ${path.relative(root, file)}`);
  const text = fs.readFileSync(file);
  const m = JSON.parse(text.toString('utf8'));
  const l = listings ? listings.find((x) => x.id === o.listing) ?? null : liveListing(root, o.listing);
  if (!l) throw new Error(`${o.listing} is not in src/data/listings.json`);
  const site = JSON.parse(fs.readFileSync(path.join(root, 'src', 'data', 'site.json'), 'utf8'));
  const style = JSON.parse(fs.readFileSync(path.join(root, 'marketing', 'video', 'ad-style.json'), 'utf8'));
  const bad = manifestProblems(m, l, { policy, site, style });
  if (bad.length) throw new Error(`the manifest cannot be approved:\n- ${bad.join('\n- ')}`);
  const drift = listingDriftProblems({ listingId: l.id, listing: { slug: l.slug, price: priceKey(l.price) } }, l);
  if (drift.length) throw new Error(`the listing does not fit an ad now: ${drift.map((r) => `${r.code} (${r.detail})`).join(', ')}`);

  // The MP4 is the one the manifest names, and its length is the manifest's and within the policy.
  const cut = m.cuts[o.cut];
  const mp4 = path.resolve(o.mp4);
  if (!fs.existsSync(mp4)) throw new Error(`${o.mp4} does not exist`);
  const mp4Bytes = fs.statSync(mp4).size, mp4Sha256 = fileSha256(mp4);
  if (mp4Bytes !== cut.mp4Bytes || mp4Sha256 !== cut.mp4Sha256) throw new Error(`${o.mp4} is not the ${o.cut} cut the manifest names (its sha256 or size differs)`);
  const seconds = Math.round(probe(mp4) * 100) / 100;
  if (Math.abs(seconds - cut.seconds) > 0.05) throw new Error(`the cut is ${seconds} s; the manifest says ${cut.seconds} s`);
  if (!(seconds >= policy.minSeconds && seconds <= policy.maxSeconds)) throw new Error(`the cut is ${seconds} s; the policy allows ${policy.minSeconds}-${policy.maxSeconds} s`);

  const caption = captionFor(l);
  const hashtags = hashtagsFor(l);
  const channels = CUT_CHANNELS[o.cut].filter((c) => policy.channels.includes(c));
  if (!channels.length) throw new Error(`the policy has no channel for the ${o.cut} cut`);
  const id = adApprovalId(l.id, o.cut);
  const approvals = loadApprovals(root);
  if (approvals[id] && !o.replace) throw new Error(`${id} already has an approval; pass --replace to approve a new render`);
  const v = m.voice;
  const record = {
    status: 'approved',
    reviewer: String(o.reviewer).trim(),
    reviewedAt: new Date(now).toISOString(),
    validDays: Number.isInteger(policy.adValidDays) && policy.adValidDays > 0 ? policy.adValidDays : AD_VALID_DAYS,
    kind: AD_KIND,
    format: V2_FORMAT,
    listingId: l.id,
    adId: `ad-${l.id.toLowerCase()}-v2`,
    cut: o.cut,
    look: m.look,
    channels,
    listing: { slug: l.slug, price: priceKey(l.price) },
    title: l.title.ar,
    caption: { ar: caption, hashtags },
    scriptSha256: sha256(text),
    captionSha256: sha256(caption),
    tts: { engine: v.engine, voice: v.voiceName, voiceId: v.voiceId, model: v.model },
    mp4Sha256,
    mp4Bytes,
    durationSec: seconds,
    property: null,
    ...(String(o.note ?? '').trim() ? { ownerNote: String(o.note).trim() } : {}),
  };
  const shape = adRecordProblems(id, record);
  if (shape.length) throw new Error(`the record would be malformed:\n- ${shape.join('\n- ')}`);
  const approvedFile = storeAdApproval({ id, record, mp4, approvals, root, approvedDir: o.approvedDir ?? approvedDirFor(), now, policy, catalogue });
  return { id, approval: record, approvedFile };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    // The live catalogue, read once: the publishers check the listing against the live site too (null = unreadable = refused).
    const { catalogue: fetchCatalogue } = await import('./property-publish.mjs');
    const catalogue = await loadAdCatalogue(() => fetchCatalogue(fetch, new Date()), { log: console.error });
    const r = approveAdV2(parseArgs(process.argv.slice(2)), { catalogue });
    console.log(JSON.stringify({ id: r.id, channels: r.approval.channels, approvedFile: r.approvedFile, mp4Sha256: r.approval.mp4Sha256, reviewedAt: r.approval.reviewedAt }, null, 2));
  } catch (e) {
    console.error(`approve-ad-v2: ${e.message}`);
    process.exit(1);
  }
}
