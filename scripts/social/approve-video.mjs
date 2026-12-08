#!/usr/bin/env node
// Record the owner's approval of one rendered video. Run it AFTER watching and listening:
//
//   node scripts/social/approve-video.mjs --render ~/bona-data/video/renders/<id>/render.json \
//        --watched <the video file you actually watched> --reviewer "<who watched AND listened>"
//
// It re-checks the script (lint and every cited quote), the caption hash and the MP4 bytes,
// copies the approved MP4 to ~/bona-data/video/approved/<mp4Sha256>.mp4 (mode 600) and writes the
// record into marketing/video/approvals.json, which is committed through a PR. It publishes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './lib/fonts.mjs';
import {
  APPROVED_DIR, approvalsPath, assertNotRam, buildApproval, fileSha256, findSnapshot, loadApprovals, readSnapshot,
} from './lib/video-approval.mjs';
import {
  captionSha256, composeCaption, loadPolicy, loadScript, policyProblems, scriptProblems, scriptSha256,
} from './lib/video-script.mjs';
import { site } from './lib/listing.mjs';

function parseArgs(argv) {
  const o = { replace: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--render') o.render = argv[++i];
    else if (a === '--reviewer') o.reviewer = argv[++i];
    else if (a === '--channels') {
      o.channels = argv[++i].split(',').map((x) => x.trim()).filter(Boolean);
      if (!o.channels.length) throw new Error('--channels needs at least one channel');
    }
    else if (a === '--replace') o.replace = true;
    else if (a === '--root') o.root = argv[++i];
    else if (a === '--approved-dir') o.approvedDir = argv[++i];
    else if (a === '--mp4-sha256') o.mp4Sha256 = argv[++i];
    else if (a === '--watched') o.watched = argv[++i];
    else if (a === '--snapshot') o.snapshot = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  if (!(o.render || o.snapshot) || !o.reviewer || !(o.mp4Sha256 || o.watched || o.snapshot)) throw new Error('usage: approve-video.mjs --render <render.json> (--watched <the copy you watched> | --mp4-sha256 <its sha256> | --snapshot <snapshots/id>) --reviewer "<name>" [--channels instagram,facebook,tiktok] [--replace]');
  return o;
}

function safeVideoFile(renderFile) {
  try { return JSON.parse(fs.readFileSync(renderFile, 'utf8'))?.video?.file ?? 'video.mp4'; } catch { return 'video.mp4'; }
}

export function approve(o) {
  const root = o.root ?? REPO_ROOT;
  const policy = loadPolicy(root);
  const pp = policyProblems(policy, site);
  if (pp.length) throw new Error(`policy fails its checks:\n- ${pp.join('\n- ')}`);
  // The reviewed PACKAGE is a snapshot folder (video.mp4 + render.json + transcript.md). The manifest
  // comes from THERE, never from the live render.json, so a later render cannot supply new hashes.
  const renderFile = o.render ? path.resolve(o.render) : null;
  const renderDir = renderFile ? path.dirname(renderFile) : path.dirname(path.dirname(path.resolve(o.snapshot)));
  let watched = o.mp4Sha256 ?? null;
  if (o.watched) {
    const wp = path.resolve(o.watched);
    const live = [path.join(renderDir, 'video.mp4'), ...(renderFile && fs.existsSync(renderFile) ? [path.join(renderDir, String(safeVideoFile(renderFile)))] : [])];
    const real = (f) => { try { return fs.realpathSync(f); } catch { return path.resolve(f); } };
    if (live.some((l) => real(l) === real(wp))) throw new Error('--watched is the live video.mp4, which a re-render can replace; watch a copy of snapshots/<id>/video.mp4 and pass that copy');
    const w = fileSha256(wp);
    if (watched && watched !== w) throw new Error('--watched and --mp4-sha256 disagree');
    watched = w;
  }
  if (!watched && !o.snapshot) throw new Error('--watched <file> or --mp4-sha256 is required: the video you watched');
  if (watched && !/^[0-9a-f]{64}$/.test(watched)) throw new Error('--watched <file> or --mp4-sha256 is required: the video you watched');
  const snap = readSnapshot(o.snapshot ? path.resolve(o.snapshot) : findSnapshot(renderDir, watched));
  watched ??= snap.sha;
  if (snap.sha !== watched) throw new Error('that snapshot is not the one you watched (the hash differs); review it again');
  const render = snap.render;
  const mp4 = snap.mp4;
  const now = new Date(o.now ?? Date.now());
  if (!(Date.parse(render.renderedAt) > 0)) throw new Error('render.json has no render time');
  if (now.getTime() < Date.parse(render.renderedAt)) throw new Error('approval time is earlier than the render time');

  const scriptFile = path.join(root, render.script.path);
  if (path.relative(path.join(root, 'marketing', 'video', 'scripts'), scriptFile) !== `${render.id}.json`) throw new Error('render.json script path must be marketing/video/scripts/<id>.json');
  if (!fs.existsSync(scriptFile)) throw new Error(`script missing: ${render.script.path}`);
  const script = loadScript(scriptFile);
  if (!script || typeof script !== 'object' || Array.isArray(script)) throw new Error('script is not a JSON object');
  if (scriptSha256(script) !== render.script.sha256) throw new Error('the script changed after this render; render again and review the new video');
  const problems = scriptProblems(script, { policy, root });
  if (problems.length) throw new Error(`script fails lint:\n- ${problems.join('\n- ')}`);
  const shown = { ar: render.caption.ar, en: render.caption.en, hashtags: render.caption.hashtags };
  if (captionSha256(shown) !== render.caption.sha256) throw new Error('render.json caption text does not match its own digest');
  if (captionSha256(composeCaption(script, policy)) !== render.caption.sha256) throw new Error('the caption or policy changed after this render; render again');

  const approvals = loadApprovals(root);
  if (approvals[render.id] && !o.replace) throw new Error(`${render.id} already has an approval; pass --replace to approve a new render`);
  const approval = buildApproval({ render, reviewer: o.reviewer, now, channels: o.channels, policy });

  const approvedDir = o.approvedDir ?? APPROVED_DIR;
  assertNotRam(approvedDir);
  fs.mkdirSync(approvedDir, { recursive: true, mode: 0o700 });
  const dest = path.join(approvedDir, `${approval.mp4Sha256}.mp4`);
  fs.copyFileSync(mp4, dest);
  fs.chmodSync(dest, 0o600);
  if (fileSha256(dest) !== approval.mp4Sha256) throw new Error('copy to the approved folder did not verify');

  approvals[render.id] = approval;
  const sorted = Object.fromEntries(Object.entries(approvals).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(approvalsPath(root), `${JSON.stringify(sorted, null, 2)}\n`);
  return { id: render.id, approval, approvedFile: dest };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const r = approve(parseArgs(process.argv.slice(2)));
    console.log(JSON.stringify({ id: r.id, approvedFile: r.approvedFile, mp4Sha256: r.approval.mp4Sha256, reviewedAt: r.approval.reviewedAt }, null, 2));
  } catch (e) {
    console.error(`approve-video: ${e.message}`);
    process.exit(1);
  }
}
