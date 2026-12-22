#!/usr/bin/env node
// Approve one cut of a listing ad (make-ad.mjs) for the video publishers:
//
//   node scripts/social/approve-ad.mjs --ad ~/bona-data/video/ads/ad-bona-w022 --cut tiktok \
//        --reviewer "<who checked it, and on what authority>" [--channels tiktok] [--mp4-sha256 <sha> | --watched <file>]
//
// The owner chose fully automatic approval (16 Dec 2026), so the reviewer may be the session that made the ad
// and checked every frame (docs/skills/bona-ad/SKILL.md step 8); name it and the owner's word it relies on.
// It re-checks the render (MP4 bytes, the layout gate, the voice), that the committed script
// marketing/video/ads/<listingId>.json is the one the cut was rendered from, the script lint against the
// listing as it is now, and that the caption still matches the listing. It copies the MP4 to
// ~/bona-data/video/approved/<mp4Sha256>.mp4 (mode 600), checks that the publishers would accept it, and
// writes the record into marketing/video/approvals.json, which is committed through a PR. It posts nothing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './lib/fonts.mjs';
import { AD_KIND, CUTS, CUT_CHANNELS, AD_VALID_DAYS, adApprovalId, adRecordProblems, adScriptPath, adVoicePin, loadAdCatalogue, priceKey } from './lib/ad-approval.mjs';
import { adScriptProblems, listingFor } from './lib/ad-script.mjs';
import { hashtagsFor } from './lib/listing.mjs';
import { captionFor } from './make-ad.mjs';
import { approvalsPath, approvedDirFor, assertNotRam, fileSha256, loadApprovals } from './lib/video-approval.mjs';
import { loadPolicy, sha256 } from './lib/video-script.mjs';
import { checkVideo } from './lib/video-daily.mjs';
import { clearPath } from './lib/tts.mjs';

export function parseArgs(argv) {
  const o = { replace: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ad') o.ad = argv[++i];
    else if (a === '--cut') o.cut = argv[++i];
    else if (a === '--reviewer') o.reviewer = argv[++i];
    else if (a === '--channels') {
      o.channels = String(argv[++i] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      if (!o.channels.length) throw new Error('--channels needs at least one channel');
    }
    else if (a === '--mp4-sha256') o.mp4Sha256 = argv[++i];
    else if (a === '--watched') o.watched = argv[++i];
    else if (a === '--replace') o.replace = true;
    else if (a === '--root') o.root = argv[++i];
    else if (a === '--approved-dir') o.approvedDir = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.ad || !o.cut || !String(o.reviewer ?? '').trim()) throw new Error('usage: approve-ad.mjs --ad <ads/ad-id folder> --cut tiktok|reels --reviewer "<who>" [--channels tiktok] [--mp4-sha256 <sha> | --watched <file>] [--replace]');
  return o;
}

const readText = (f) => fs.readFileSync(f, 'utf8');

/** The record for one cut, after every check. Exported for the tests; `now` and `listings` are test hooks. */
export function approveAd(o, { now = new Date(), listings, catalogue } = {}) {
  const root = o.root ?? REPO_ROOT;
  const policy = loadPolicy(root);
  if (!CUTS.includes(o.cut)) throw new Error(`--cut must be one of ${CUTS.join(', ')}`);
  const cutDir = path.join(path.resolve(o.ad), o.cut);
  const files = ['render.json', 'video.mp4', 'caption.txt', 'hashtags.txt'].map((f) => path.join(cutDir, f));
  const missing = files.filter((f) => !fs.existsSync(f));
  if (missing.length) throw new Error(`the cut is incomplete: ${missing.join(', ')} missing (render it with make-ad.mjs)`);
  const [renderFile, mp4, captionFile, tagsFile] = files;
  const render = JSON.parse(readText(renderFile));

  // The render: what make-ad.mjs wrote, unchanged, and clean.
  if (render.kind !== AD_KIND || render.cut !== o.cut) throw new Error(`${renderFile} is not the ${o.cut} cut of a listing ad`);
  if (fs.statSync(mp4).size !== render.mp4Bytes || fileSha256(mp4) !== render.mp4Sha256) throw new Error('video.mp4 does not match render.json (edited, or another render)');
  const binding = o.mp4Sha256 ?? (o.watched ? fileSha256(o.watched) : null);
  if (binding !== null && binding !== render.mp4Sha256) throw new Error('the video you checked is not this render (its sha256 differs); check the current video.mp4');
  const failed = Object.entries(render.checks ?? {}).filter(([, ok]) => ok !== true).map(([k]) => k);
  if (!render.checks || failed.length) throw new Error(`the render failed its checks: ${failed.join(', ') || 'none recorded'}`);
  if (render.layoutCheck?.blocking !== 0) throw new Error('the layout check did not pass (blocking findings); render again');
  if (!(render.seconds >= policy.minSeconds && render.seconds <= policy.maxSeconds)) throw new Error(`the cut is ${render.seconds} s; the policy allows ${policy.minSeconds}-${policy.maxSeconds} s`);
  // Only a look the owner accepted goes out by itself (owner 16 Dec 2026: fully automatic approval, A/B test of looks;
  // a new look is built as "preview" and waits for his yes on that style).
  const style = JSON.parse(readText(path.join(root, 'marketing', 'video', 'ad-style.json')));
  if (style.looks?.[render.look]?.status !== 'accepted') throw new Error(`look ${render.look} is not accepted in ad-style.json (the owner has not said yes to that style); it cannot be approved for posting`);
  const v = render.voice ?? {};
  const pin = adVoicePin(policy);
  if (v.engine !== 'elevenlabs' || v.voiceId !== pin?.voiceId || v.model !== pin?.model) throw new Error('this cut was voiced with another voice or model than the policy pins for ads; render it again');

  // The committed script is the one the cut was rendered from, and it still passes the lint against the listing as it is now.
  const scriptFile = adScriptPath(root, render.listingId);
  if (!fs.existsSync(scriptFile)) throw new Error(`commit the script this cut was rendered from as ${path.relative(root, scriptFile)}`);
  const scriptText = fs.readFileSync(scriptFile);
  if (sha256(scriptText) !== render.scriptSha256) throw new Error(`${path.relative(root, scriptFile)} is not the script this cut was rendered from; commit that script, or render again`);
  const script = JSON.parse(scriptText.toString('utf8'));
  if (script.listingId !== render.listingId || !Array.isArray(script.cuts?.[o.cut])) throw new Error('the script does not belong to this cut');
  const l = listings ? listings.find((x) => x.id === script.listingId) ?? null : listingFor(script);
  const lint = adScriptProblems(script, l);
  if (lint.length) throw new Error(`the script fails its lint against the listing as it is now:\n- ${lint.join('\n- ')}`);

  // The caption: unchanged since the render, and still what the listing gives (price, link, licence lines).
  const caption = readText(captionFile).replace(/\n$/, '');
  if (sha256(caption) !== render.captionSha256) throw new Error('caption.txt does not match render.json');
  if (captionFor(l) !== caption) throw new Error('the listing changed since this cut was rendered (its caption differs now); render again');
  const hashtags = readText(tagsFile).trim().split(/\s+/).filter(Boolean);
  if (JSON.stringify(hashtags) !== JSON.stringify(hashtagsFor(l))) throw new Error('hashtags.txt differs from the listing\'s hashtags now; render again');

  const channels = o.channels ?? CUT_CHANNELS[o.cut].filter((c) => policy.channels.includes(c));
  const bad = channels.filter((c) => !CUT_CHANNELS[o.cut].includes(c) || !policy.channels.includes(c));
  if (!channels.length || bad.length) throw new Error(`the ${o.cut} cut may go to ${CUT_CHANNELS[o.cut].filter((c) => policy.channels.includes(c)).join(', ')} only${bad.length ? ` (not ${bad.join(', ')})` : ''}`);

  const id = adApprovalId(l.id, o.cut);
  const approvals = loadApprovals(root);
  if (approvals[id] && !o.replace) throw new Error(`${id} already has an approval; pass --replace to approve a new render`);
  const record = {
    status: 'approved',
    reviewer: String(o.reviewer).trim(),
    reviewedAt: new Date(now).toISOString(),
    validDays: Number.isInteger(policy.adValidDays) && policy.adValidDays > 0 ? policy.adValidDays : AD_VALID_DAYS,
    kind: AD_KIND,
    listingId: l.id,
    adId: render.id,
    cut: o.cut,
    look: render.look ?? null,
    channels,
    listing: { slug: l.slug, price: priceKey(l.price) },
    title: l.title.ar,
    caption: { ar: caption, hashtags },
    scriptSha256: render.scriptSha256,
    captionSha256: render.captionSha256,
    tts: { engine: v.engine, voice: v.voiceName, voiceId: v.voiceId, model: v.model },
    mp4Sha256: render.mp4Sha256,
    mp4Bytes: render.mp4Bytes,
    durationSec: render.seconds,
    property: null,
  };
  const shape = adRecordProblems(id, record);
  if (shape.length) throw new Error(`the record would be malformed:\n- ${shape.join('\n- ')}`);

  const dest = storeAdApproval({ id, record, mp4, approvals, root, approvedDir: o.approvedDir ?? approvedDirFor(), now, policy, catalogue });
  return { id, approval: record, approvedFile: dest };
}

/**
 * The last steps of an ad approval (approve-ad and approve-ad-v2): copy the MP4 to the approved folder (a fresh .part,
 * verified, renamed over the destination entry, as approve-video.mjs does), check that the publishers accept the record
 * on every channel it is approved for, and write it into approvals.json. Returns the approved file. `catalogue` is the live
 * site's catalogue (the publishers check it too: a listing that TK sold or re-priced cannot be approved); null/missing = refused.
 */
export function storeAdApproval({ id, record, mp4, approvals, root, approvedDir, now, policy, catalogue }) {
  // The approved copy: a fresh .part, verified, renamed over the destination entry (as approve-video.mjs does).
  assertNotRam(approvedDir);
  fs.mkdirSync(approvedDir, { recursive: true, mode: 0o700 });
  const dest = path.join(approvedDir, `${record.mp4Sha256}.mp4`);
  const part = `${dest}.part`;
  clearPath(part);
  try {
    fs.copyFileSync(mp4, part, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(part, 0o600);
    if (fileSha256(part) !== record.mp4Sha256) throw new Error('copy to the approved folder did not verify');
    fs.renameSync(part, dest);
  } finally { fs.rmSync(part, { force: true }); }
  if (fs.lstatSync(dest).isSymbolicLink() || fileSha256(dest) !== record.mp4Sha256) throw new Error('copy to the approved folder did not verify');

  // The publishers must accept it as it stands, on every channel it is approved for.
  const next = { ...approvals, [id]: record };
  for (const channel of record.channels) {
    const c = checkVideo(id, { channel, approvals: next, root, now, approvedDir, policy, catalogue });
    if (!c.ok) throw new Error(`${channel} would refuse it: ${c.reasons.map((r) => `${r.code}${r.detail ? ` (${r.detail})` : ''}`).join(', ')}`);
  }
  const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(approvalsPath(root), `${JSON.stringify(sorted, null, 2)}\n`);
  return dest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    // The live catalogue, read once: the publishers check the listing against the live site too (null = unreadable = refused).
    const { catalogue: fetchCatalogue } = await import('./property-publish.mjs');
    const catalogue = await loadAdCatalogue(() => fetchCatalogue(fetch, new Date()), { log: console.error });
    const r = approveAd(parseArgs(process.argv.slice(2)), { catalogue });
    console.log(JSON.stringify({ id: r.id, channels: r.approval.channels, approvedFile: r.approvedFile, mp4Sha256: r.approval.mp4Sha256, reviewedAt: r.approval.reviewedAt }, null, 2));
  } catch (e) {
    console.error(`approve-ad: ${e.message}`);
    process.exit(1);
  }
}
