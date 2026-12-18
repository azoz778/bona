#!/usr/bin/env node
// Record the owner's approval of one rendered video. Run it AFTER watching and listening:
//
//   node scripts/social/approve-video.mjs --snapshot ~/bona-data/video/renders/<id>/snapshots/<dir> \
//        --watched <the review copy you actually watched> --reviewer "<who watched AND listened>"
//
// It re-checks the script (lint and every cited quote), the caption hash and the MP4 bytes,
// copies the approved MP4 to ~/bona-data/video/approved/<mp4Sha256>.mp4 (mode 600) and writes the
// record into marketing/video/approvals.json, which is committed through a PR. It publishes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './lib/fonts.mjs';
import {
  approvedDirFor, approvalsPath, assertNotRam, buildApproval, fileSha256, loadApprovals, readSnapshot,
} from './lib/video-approval.mjs';
import {
  captionSha256, composeCaption, loadPolicy, loadScript, policyProblems, scriptProblems, scriptSha256,
} from './lib/video-script.mjs';
import { clearPath } from './lib/tts.mjs';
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
  if (!o.snapshot || !o.reviewer || !(o.mp4Sha256 || o.watched)) throw new Error('usage: approve-video.mjs --snapshot <snapshots/id> (--watched <the copy you watched> | --mp4-sha256 <its sha256>) --reviewer "<name>" [--channels instagram,facebook,tiktok] [--replace]');
  return o;
}

/** A snapshot id (`<mp4sha12>-<manifestsha8>`) anywhere in a file name. */
const SNAPSHOT_ID = /(?<![0-9a-f])[0-9a-f]{12}-[0-9a-f]{8}(?![0-9a-f])/gi;
/**
 * The --watched copy's NAME must not point at another package. Every snapshot id in it must be this
 * snapshot's, whatever else the name says (a renamed copy such as `<id>--<snap>.mp4.mp4` or
 * `<id>--<snap> (1).mp4` is checked too), and a name with "--" (the review-copy form) must be exactly
 * `<video id>--<snapshot id>.mp4` (a doubled `.mp4`, which Windows makes when extensions are hidden,
 * is accepted). Any other name with "--" is refused, never read loosely. A name with neither (for
 * example `watched.mp4`) is bound by its bytes alone.
 */
export function watchedNameProblem(name, { snapshot, id = null }) {
  for (const found of name.match(SNAPSHOT_ID) ?? []) {
    if (found.toLowerCase() !== snapshot) return `the file you watched is the review copy of snapshot ${found.toLowerCase()}, not ${snapshot}; watch the copy of the snapshot you approve`;
  }
  if (id === null || !name.includes('--')) return null;
  const m = new RegExp(`^(.+)--${snapshot}(?:\\.mp4)+$`, 'i').exec(name);
  if (m && m[1] !== id) return `the review copy is named for ${m[1]}, but the snapshot is ${id}`;
  if (!m) return `--watched "${name}" has "--" like a review copy but is not named ${id}--${snapshot}.mp4 (the name make-video printed); rename the copy to that name, or pass --mp4-sha256 instead`;
  return null;
}

function safeVideoFile(renderFile) {
  try { return JSON.parse(fs.readFileSync(renderFile, 'utf8'))?.video?.file ?? 'video.mp4'; } catch { return 'video.mp4'; }
}

export function approve(o) {
  const root = o.root ?? REPO_ROOT;
  const policy = loadPolicy(root);
  const pp = policyProblems(policy, site);
  if (pp.length) throw new Error(`policy fails its checks:\n- ${pp.join('\n- ')}`);
  // The reviewed PACKAGE is a snapshot folder (video.mp4 + render.json + transcript.md), and --snapshot
  // is MANDATORY: a hash alone can match a newer package with the same MP4 bytes but a newer caption.
  // The manifest comes from the snapshot, never from the live render.json.
  if (!o.snapshot) throw new Error('--snapshot <dir> is required: the snapshots/<id> folder whose video you watched (make-video prints it)');
  const snapDir = path.resolve(o.snapshot);
  const renderDir = path.dirname(path.dirname(snapDir));
  // A render in progress in this folder (make-video's render.lock) can still replace the live files: approve after it.
  let renderRunning = true;
  try { fs.lstatSync(path.join(renderDir, 'render.lock')); } catch (e) { if (e.code === 'ENOENT') renderRunning = false; else throw e; }
  if (renderRunning) throw new Error(`a render is running in ${renderDir} (render.lock); approve once it has finished, or delete the lock by hand if that render is gone`);
  const renderFile = o.render ? path.resolve(o.render) : path.join(renderDir, 'render.json');
  let watched = o.mp4Sha256 ?? null;
  if (o.watched) {
    const wp = path.resolve(o.watched);
    const live = [path.join(renderDir, 'video.mp4'), path.join(renderDir, String(safeVideoFile(renderFile)))];
    const real = (f) => { try { return fs.realpathSync(f); } catch { return path.resolve(f); } };
    if (live.some((l) => real(l) === real(wp))) throw new Error('--watched is the live video.mp4, which a re-render can replace; watch a copy of snapshots/<id>/video.mp4 and pass that copy');
    // A snapshot id anywhere in the copy's name must be THIS snapshot's (the full name rule runs below, once the id is known).
    const early = watchedNameProblem(path.basename(wp), { snapshot: path.basename(snapDir) });
    if (early) throw new Error(early);
    const w = fileSha256(wp);
    if (watched && watched !== w) throw new Error('--watched and --mp4-sha256 disagree');
    watched = w;
  }
  if (!/^[0-9a-f]{64}$/.test(watched ?? '')) throw new Error('--watched <file> or --mp4-sha256 is required: the video you watched');
  const snap = readSnapshot(snapDir);
  if (snap.sha !== watched) throw new Error('that snapshot is not the one you watched (the hash differs); review it again');
  const nameProblem = o.watched ? watchedNameProblem(path.basename(o.watched), { snapshot: path.basename(snap.dir), id: snap.render.id }) : null;
  if (nameProblem) throw new Error(nameProblem);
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

  const approvedDir = o.approvedDir ?? approvedDirFor();
  assertNotRam(approvedDir);
  fs.mkdirSync(approvedDir, { recursive: true, mode: 0o700 });
  const dest = path.join(approvedDir, `${approval.mp4Sha256}.mp4`);
  // Never write through whatever already sits at the destination (a symlink, a stale file): copy to a fresh
  // .part (cleared first, created exclusively), verify it, then rename it over the destination entry.
  // rename(2) replaces the entry itself (a symlink is replaced, not followed) in one step, so a running
  // publisher never sees the MP4 missing.
  const part = `${dest}.part`;
  clearPath(part);
  try {
    fs.copyFileSync(mp4, part, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(part, 0o600);
    if (fileSha256(part) !== approval.mp4Sha256) throw new Error('copy to the approved folder did not verify');
    fs.renameSync(part, dest);
  } finally { fs.rmSync(part, { force: true }); }
  if (fs.lstatSync(dest).isSymbolicLink() || fileSha256(dest) !== approval.mp4Sha256) throw new Error('copy to the approved folder did not verify');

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
