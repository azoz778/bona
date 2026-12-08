// The approval record for a rendered video and the check that a later step (publication, in a
// later PR) runs before it may use one. Nothing here publishes anything.
//
// A video is approved on its own, after a human watched AND listened. The record binds the
// script, the caption, the voice audio, the backdrops and the MP4 bytes. x264 output is not
// byte-reproducible, so the approval binds the bytes, not the recipe: a re-render is a new
// approval.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from './fonts.mjs';
import {
  KINDS, captionSha256, composeCaption, loadPolicy, loadScript, quoteProblems, scriptProblems, scriptSha256, sha256,
} from './video-script.mjs';

export const approvalsPath = (root = REPO_ROOT) => path.join(root, 'marketing', 'video', 'approvals.json');
export const APPROVED_DIR = path.join(os.homedir(), 'bona-data', 'video', 'approved');
export const DAY_MS = 86_400_000;

export function loadApprovals(root = REPO_ROOT) {
  const f = approvalsPath(root);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
}
export const fileSha256 = (file) => sha256(fs.readFileSync(file));

/** The approval record for one render.json (the plan's shape, section 2.2). */
export function buildApproval({ render, reviewer, now, channels, policy }) {
  if (!String(reviewer ?? '').trim()) throw new Error('--reviewer is required: who watched AND listened');
  const chosen = channels ?? policy.channels;
  const bad = chosen.filter((c) => !policy.channels.includes(c));
  if (bad.length) throw new Error(`channel not in policy: ${bad.join(', ')}`);
  return {
    status: 'approved',
    reviewer: String(reviewer).trim(),
    reviewedAt: new Date(now).toISOString(),
    validDays: policy.validDays,
    kind: render.kind,
    listingId: null,
    channels: chosen,
    scriptSha256: render.script.sha256,
    captionSha256: render.caption.sha256,
    audioSha256: render.audio.sha256,
    tts: { engine: render.tts.engine, voice: render.tts.voiceName, voiceId: render.tts.voiceId, model: render.tts.model },
    backgroundSha256: render.background.sha256,
    mp4Sha256: render.video.sha256,
    mp4Bytes: render.video.bytes,
    durationSec: render.video.durationSec,
    property: null,
  };
}

/**
 * Is this video usable now? Returns { ok, reasons: [{code, detail}] }; it names every reason
 * rather than stopping at the first. Codes: not_approved, script_missing, kind_unsupported,
 * script_invalid, quote_missing, script_changed, caption_changed, approval_expired,
 * mp4_missing, mp4_changed.
 */
export function videoEligibility(id, { approvals, root = REPO_ROOT, now = new Date(), approvedDir = APPROVED_DIR, policy = loadPolicy(root) } = {}) {
  const reasons = [];
  const no = (code, detail = '') => reasons.push({ code, detail });
  const a = (approvals ?? loadApprovals(root))[id];
  if (!a || a.status !== 'approved') return { ok: false, reasons: [{ code: 'not_approved', detail: id }] };

  const file = path.join(root, 'marketing', 'video', 'scripts', `${id}.json`);
  let script = null;
  if (!fs.existsSync(file)) no('script_missing', file);
  else {
    script = loadScript(file);
    if (!KINDS.includes(script.kind)) no('kind_unsupported', String(script.kind));
    const lint = scriptProblems(script, { policy, root, quotes: false });
    if (lint.length) no('script_invalid', lint.join(' | '));
    const q = quoteProblems(script, root);
    if (q.length) no('quote_missing', q.join(' | '));
    if (scriptSha256(script) !== a.scriptSha256) no('script_changed');
    if (!lint.length && captionSha256(composeCaption(script, policy)) !== a.captionSha256) no('caption_changed');
  }
  const expires = Date.parse(a.reviewedAt) + a.validDays * DAY_MS;
  if (!(expires > new Date(now).getTime())) no('approval_expired', `${a.reviewedAt} + ${a.validDays} days`);

  const mp4 = path.join(approvedDir, `${a.mp4Sha256}.mp4`);
  if (!fs.existsSync(mp4)) no('mp4_missing', mp4);
  else if (fileSha256(mp4) !== a.mp4Sha256) no('mp4_changed', mp4);
  return { ok: reasons.length === 0, reasons, approval: a, script, mp4 };
}
