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
import crypto from 'node:crypto';
import { REPO_ROOT } from './repo-root.mjs';
import { dataDir } from './ledger.mjs';
import { sha256 } from './video-script.mjs';
import { AD_KIND, adEligibility, adRecordProblems } from './ad-approval.mjs';
import {
  KINDS, captionSha256, composeCaption, loadPolicy, loadScript, policyProblems, quoteProblems, scriptProblems, scriptSha256,
} from './video-script.mjs';

// The same file lib/listing.mjs exports as `site`, read here so the publishing path never imports the
// renderer's modules (listing.mjs → fonts.mjs, which writes a fontconfig cache at import).
const site = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'src/data/site.json'), 'utf8'));

/** The real path of `p`, resolving symlinks in the nearest existing ancestor (the rest does not exist yet). */
export function realPathish(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    let exists = true;
    try { fs.lstatSync(cur); } catch { exists = false; }
    if (exists) break;
    rest.unshift(path.basename(cur));
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  let real;
  try { real = fs.realpathSync(cur); } catch { throw new Error(`cannot resolve ${cur} (a dangling symlink?)`); }
  return path.join(real, ...rest);
}

/** /tmp, /dev/shm and os.tmpdir() are RAM on the dev PC: no renders or approved copies there, even through a symlink. */
export function assertNotRam(dir) {
  const candidates = [path.resolve(dir), realPathish(dir)];
  const rams = new Set(['/tmp', '/dev/shm', '/run', path.resolve(os.tmpdir())]);
  for (const r of [...rams]) { try { rams.add(fs.realpathSync(r)); } catch { /* absent */ } }
  for (const d of candidates) {
    for (const ram of rams) {
      if (d === ram || d.startsWith(`${ram}${path.sep}`)) throw new Error(`refusing to use ${dir}: it is in ${ram}, which is RAM here; use a folder under your home directory`);
    }
  }
}

/** `<mp4sha12>-<manifestsha8>`: the folder name of an immutable review snapshot. */
export const snapshotDirName = (mp4Sha, manifestText) => `${mp4Sha.slice(0, 12)}-${sha256(manifestText).slice(0, 8)}`;

/**
 * Read one snapshot folder and prove it is whole: the name matches the video and manifest hashes,
 * and the video matches the manifest. Returns { dir, render, mp4 }.
 */
export function readSnapshot(dir) {
  const d = path.resolve(dir);
  assertNotRam(d);
  const mp4 = path.join(d, 'video.mp4'), manifestFile = path.join(d, 'render.json');
  const tfile = path.join(d, 'transcript.md');
  if (!fs.existsSync(mp4) || !fs.existsSync(manifestFile) || !fs.existsSync(tfile)) throw new Error(`snapshot ${d} is incomplete (video.mp4, render.json and transcript.md are required)`);
  const text = fs.readFileSync(manifestFile, 'utf8');
  const render = JSON.parse(text);
  const sha = fileSha256(mp4);
  if (path.basename(d) !== snapshotDirName(sha, text)) throw new Error(`snapshot ${d} does not match its own name (video or manifest was edited)`);
  if (!/^[0-9a-f]{64}$/.test(render?.transcriptSha256 ?? '') || fileSha256(tfile) !== render.transcriptSha256) throw new Error(`snapshot ${d}: transcript.md was edited or does not match its manifest`);
  if (render?.video?.sha256 !== sha || fs.statSync(mp4).size !== render.video.bytes) throw new Error(`snapshot ${d}: video does not match its manifest`);
  return { dir: d, render, mp4, sha };
}

export const approvalsPath = (root = REPO_ROOT) => path.join(root, 'marketing', 'video', 'approvals.json');
/** The approved MP4s: <dataDir>/video/approved/<mp4Sha256>.mp4 (dataDir = $BONA_DATA or ~/bona-data). approve-video writes here, the publishers read here. */
export const approvedDirFor = (data = dataDir()) => path.join(data, 'video', 'approved');
export const APPROVED_DIR = approvedDirFor(path.join(os.homedir(), 'bona-data'));
export const DAY_MS = 86_400_000;

export function loadApprovals(root = REPO_ROOT) {
  const f = approvalsPath(root);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
}
/** SHA-256 of a file, read in 1 MB chunks (a wrong or huge file never has to fit in memory). */
export function fileSha256(file) {
  const h = crypto.createHash('sha256');
  const buf = Buffer.alloc(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

/** The approval record for one render.json (the plan's shape, section 2.2). */
export function buildApproval({ render, reviewer, now, channels, policy }) {
  if (!String(reviewer ?? '').trim()) throw new Error('--reviewer is required: who watched AND listened');
  if (render.tts?.engine !== 'elevenlabs' || render.tts?.voiceId !== policy.tts?.voiceId || render.tts?.model !== policy.tts?.model) {
    throw new Error('this render was made with a different voice or model than the policy pins; render it again');
  }
  const chosen = channels ?? policy.channels;
  if (!Array.isArray(chosen) || chosen.length === 0) throw new Error('at least one channel is required');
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

const HEX64 = /^[0-9a-f]{64}$/;
/** Problems with one approval record's shape (empty = well formed). Used by the register test. */
export function approvalRecordProblems(id, a) {
  const p = [];
  if (!a || typeof a !== 'object' || Array.isArray(a)) return [`${id}: record is not an object`];
  // A listing ad (approve-ad.mjs) has its own record shape, bound to its listing.
  if (a.kind === AD_KIND) return /^v-[a-z0-9-]+$/.test(id) ? adRecordProblems(id, a) : [`${id}: id must look like v-some-name`, ...adRecordProblems(id, a)];
  if (!/^v-[a-z0-9-]+$/.test(id)) p.push(`${id}: id must look like v-some-name`);
  if (a.status !== 'approved') p.push(`${id}: status must be "approved"`);
  if (!String(a.reviewer ?? '').trim()) p.push(`${id}: reviewer missing`);
  if (!(Date.parse(a.reviewedAt) > 0)) p.push(`${id}: reviewedAt is not a date`);
  if (!(Number.isInteger(a.validDays) && a.validDays > 0)) p.push(`${id}: validDays must be a positive integer`);
  if (!KINDS.includes(a.kind)) p.push(`${id}: kind must be one of ${KINDS.join(', ')}`);
  if (a.listingId !== null) p.push(`${id}: listingId must be null`);
  if (!Array.isArray(a.channels) || !a.channels.length) p.push(`${id}: channels missing`);
  for (const k of ['scriptSha256', 'captionSha256', 'audioSha256', 'mp4Sha256']) if (!HEX64.test(a[k] ?? '')) p.push(`${id}: ${k} is not a sha256`);
  if (!Array.isArray(a.backgroundSha256) || !a.backgroundSha256.length || !a.backgroundSha256.every((h) => HEX64.test(h))) p.push(`${id}: backgroundSha256 must be a list of sha256`);
  if (!a.tts?.voiceId || !a.tts?.model || !a.tts?.engine) p.push(`${id}: tts needs engine, voiceId and model`);
  if (!(Number.isInteger(a.mp4Bytes) && a.mp4Bytes > 0)) p.push(`${id}: mp4Bytes must be a positive integer`);
  if (!(a.durationSec > 0)) p.push(`${id}: durationSec missing`);
  return p;
}

/**
 * Is this video usable now? Returns { ok, reasons: [{code, detail}] }; it names every reason
 * rather than stopping at the first (a listing ad: adEligibility() in lib/ad-approval.mjs). Codes: not_approved, script_missing, kind_unsupported,
 * script_invalid, quote_missing, script_changed, caption_changed, approval_expired,
 * mp4_missing, mp4_changed.
 */
export function videoEligibility(id, { approvals, root = REPO_ROOT, now = new Date(), approvedDir = approvedDirFor(), policy = loadPolicy(root), catalogue } = {}) {
  const reasons = [];
  const no = (code, detail = '') => reasons.push({ code, detail });
  const a = (approvals ?? loadApprovals(root))[id];
  if (!a || a.status !== 'approved') return { ok: false, reasons: [{ code: 'not_approved', detail: id }] };
  // A listing ad is checked against its listing, its committed ad script and its own caption (lib/ad-approval.mjs).
  if (a.kind === AD_KIND) return adEligibility(id, a, { root, now, approvedDir, policy, catalogue });

  const file = path.join(root, 'marketing', 'video', 'scripts', `${id}.json`);
  let script = null;
  if (!fs.existsSync(file)) no('script_missing', file);
  else {
    try { script = loadScript(file); } catch (e) { no('script_invalid', `unreadable: ${e.message}`); }
    if (script !== null && (typeof script !== 'object' || Array.isArray(script))) { no('script_invalid', 'script is not an object'); script = null; }
    else if (script === null && !reasons.some((r) => r.code === 'script_invalid')) no('script_invalid', 'script is null');
  }
  const pp = policyProblems(policy, site);
  if (pp.length) no('policy_invalid', pp.join(' | '));
  if (script) {
    if (!KINDS.includes(script.kind)) no('kind_unsupported', String(script.kind));
    let lint = [];
    try { lint = scriptProblems(script, { policy, root, quotes: false }); } catch (e) { lint = [`script has a bad shape: ${e.message}`]; }
    if (lint.length) no('script_invalid', lint.join(' | '));
    let q = [];
    try { q = quoteProblems(script, root); } catch (e) { q = [`quotes could not be checked: ${e.message}`]; }
    if (q.length) no('quote_missing', q.join(' | '));
    if (scriptSha256(script) !== a.scriptSha256) no('script_changed');
    if (a.tts?.voiceId !== policy.tts?.voiceId || a.tts?.model !== policy.tts?.model || a.tts?.engine !== 'elevenlabs') no('voice_changed', `${a.tts?.voiceId}/${a.tts?.model}`);
    if (!lint.length) {
      let cs = null;
      try { cs = captionSha256(composeCaption(script, policy)); } catch { /* shape */ }
      if (cs !== a.captionSha256) no('caption_changed');
    }
  }
  const expires = Date.parse(a.reviewedAt) + a.validDays * DAY_MS;
  if (!(expires > new Date(now).getTime())) no('approval_expired', `${a.reviewedAt} + ${a.validDays} days`);

  const mp4 = path.join(approvedDir, `${HEX64.test(a.mp4Sha256 ?? '') ? a.mp4Sha256 : 'invalid'}.mp4`);
  if (!HEX64.test(a.mp4Sha256 ?? '') || !fs.existsSync(mp4)) no('mp4_missing', mp4);
  else if (fs.statSync(mp4).size !== a.mp4Bytes || fileSha256(mp4) !== a.mp4Sha256) no('mp4_changed', mp4);
  return { ok: reasons.length === 0, reasons, approval: a, script, mp4 };
}
