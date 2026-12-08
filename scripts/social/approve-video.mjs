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
  APPROVED_DIR, approvalsPath, assertNotRam, buildApproval, fileSha256, loadApprovals,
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
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.render || !o.reviewer || !(o.mp4Sha256 || o.watched)) throw new Error('usage: approve-video.mjs --render <render.json> (--watched <the file you watched> | --mp4-sha256 <its sha256>) --reviewer "<name>" [--channels instagram,facebook,tiktok] [--replace]');
  return o;
}

export function approve(o) {
  const root = o.root ?? REPO_ROOT;
  const policy = loadPolicy(root);
  const pp = policyProblems(policy, site);
  if (pp.length) throw new Error(`policy fails its checks:\n- ${pp.join('\n- ')}`);
  // The hash of the file the reviewer actually watched: hashed from --watched (a stable copy), or given.
  let watched = o.mp4Sha256 ?? null;
  if (o.watched) {
    const w = fileSha256(path.resolve(o.watched));
    if (watched && watched !== w) throw new Error('--watched and --mp4-sha256 disagree');
    watched = w;
  }
  if (!/^[0-9a-f]{64}$/.test(watched ?? '')) throw new Error('--watched <file> or --mp4-sha256 is required: the video you watched');
  const renderFile = path.resolve(o.render);
  const render = JSON.parse(fs.readFileSync(renderFile, 'utf8'));
  const dir = path.dirname(renderFile);
  const mp4 = path.join(dir, render.video.file);
  if (!fs.existsSync(mp4)) throw new Error(`video missing: ${mp4}`);
  if (fs.statSync(mp4).size !== render.video.bytes) throw new Error('video.mp4 size no longer matches render.json (re-rendered or edited); review the new render');
  const onDisk = fileSha256(mp4);
  if (onDisk !== watched) throw new Error('video.mp4 on disk is not the one you watched (the hash differs); it was re-rendered, review it again');
  if (onDisk !== render.video.sha256) throw new Error('video.mp4 no longer matches render.json (re-rendered or edited); review the new render');
  const now = new Date(o.now ?? Date.now());
  if (!(Date.parse(render.renderedAt) > 0)) throw new Error('render.json has no render time');
  if (now.getTime() < Date.parse(render.renderedAt)) throw new Error('approval time is earlier than the render time');

  const scriptFile = path.join(root, render.script.path);
  if (path.relative(path.join(root, 'marketing', 'video', 'scripts'), scriptFile) !== `${render.id}.json`) throw new Error('render.json script path must be marketing/video/scripts/<id>.json');
  if (!fs.existsSync(scriptFile)) throw new Error(`script missing: ${render.script.path}`);
  const script = loadScript(scriptFile);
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
