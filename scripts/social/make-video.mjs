#!/usr/bin/env node
// Render one voiced Arabic video from a script (marketing/video/scripts/<id>.json) into a review
// package: video.mp4, voice.wav, sheet.jpg, transcript.md and render.json. It posts nothing.
//
//   run-capped node scripts/social/make-video.mjs --script marketing/video/scripts/v-buyer-broker-licence.json
//   ... [--out ~/bona-data/video/renders/<id>] [--key-file ~/.secrets/elevenlabs-saleh.env] [--dry-run]
//
// Steps: lint -> voice per line (ElevenLabs, cached per text) -> timeline -> Pango caption PNGs
// (no Arabic ever goes to ffmpeg) -> one ffmpeg pass -> ffprobe checks -> review package.
//
// Memory: run it inside `run-capped` (4 GB). Intermediates and outputs live under
// ~/bona-data/video/renders/, never /tmp (which is RAM here).
import './lib/fonts.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { C, REEL, SAFE, sharp } from './lib/brand.mjs';
import { assertRenderable } from './lib/browser-daily.mjs';
import { FFMPEG, FFPROBE } from './lib/util.mjs';
import { REPO_ROOT } from './lib/fonts.mjs';
import { makeEngine, clearPath, DEFAULT_KEY_FILE } from './lib/tts.mjs';
import { site } from './lib/listing.mjs';
import { assertNotRam, fileSha256, snapshotDirName } from './lib/video-approval.mjs';
import {
  GAP, LEAD, captionSha256, composeCaption, loadPolicy, loadScript, policyProblems, scriptProblems, scriptSha256, scriptStrings, sha256, spokenText, timeline,
} from './lib/video-script.mjs';
import {
  PALETTE, assertInSafeArea, backdropPng, captionLayer, chromeLayer, endCard,
} from './lib/video-cards.mjs';

export { assertNotRam };

export const RENDERS_DIR = path.join(os.homedir(), 'bona-data', 'video', 'renders');
const FPS = 30;
const sha = (buf) => sha256(buf);

function run(cmd, args, { allowFail = false } = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw new Error(`${path.basename(cmd)} did not start: ${r.error.message}`);
  if (r.status !== 0 && !allowFail) throw new Error(`${path.basename(cmd)} failed (${r.status}): ${(r.stderr || '').split('\n').slice(-6).join('\n')}`);
  return r;
}

export function probe(file, ffprobe = FFPROBE) {
  const r = run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  return JSON.parse(r.stdout);
}
const duration = (file, ffprobe) => Number(probe(file, ffprobe).format.duration);

/** Integrated loudness and true peak of a file's audio, from ffmpeg's ebur128. */
export function measureLoudness(file, ffmpeg = FFMPEG) {
  const r = run(ffmpeg, ['-nostats', '-hide_banner', '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { allowFail: true });
  const tail = (r.stderr || '').split('Summary:').pop();
  const num = (re) => { const m = re.exec(tail); return m ? Number(m[1]) : null; };
  return { integratedLufs: num(/I:\s+(-?[\d.]+) LUFS/), truePeakDbfs: num(/Peak:\s+(-?[\d.]+) dBFS/), lra: num(/LRA:\s+(-?[\d.]+) LU/) };
}

/** The voice track: lead silence, the lines with gaps, two-pass loudnorm (I=-16, TP=-1.5), 48 kHz mono WAV. */
function buildVoice({ wavs, out, ffmpeg }) {
  const inputs = wavs.flatMap((w) => ['-i', w]);
  const parts = [];
  const labels = [];
  parts.push(`anullsrc=r=48000:cl=mono:d=${LEAD}[lead]`); labels.push('[lead]');
  wavs.forEach((_, i) => {
    parts.push(`[${i}:a]aresample=48000,aformat=sample_fmts=s16:channel_layouts=mono[a${i}]`);
    labels.push(`[a${i}]`);
    if (i < wavs.length - 1) { parts.push(`anullsrc=r=48000:cl=mono:d=${GAP}[g${i}]`); labels.push(`[g${i}]`); }
  });
  const joined = `${parts.join(';')};${labels.join('')}concat=n=${labels.length}:v=0:a=1[joined]`;
  const LN = 'I=-16:TP=-1.5:LRA=11';
  const pass1 = run(ffmpeg, ['-y', '-hide_banner', '-nostats', ...inputs, '-filter_complex', `${joined};[joined]loudnorm=${LN}:print_format=json[o]`, '-map', '[o]', '-f', 'null', '-']);
  const j = /\{[^{}]*"input_i"[^{}]*\}/s.exec(pass1.stderr);
  if (!j) throw new Error('loudnorm measurement missing');
  const m = JSON.parse(j[0]);
  const second = `loudnorm=${LN}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,aresample=48000`;
  run(ffmpeg, ['-y', '-v', 'error', ...inputs, '-filter_complex', `${joined};[joined]${second}[o]`, '-map', '[o]', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', '-f', 'wav', out]);
}

async function contactSheet({ frames, out }) {
  const tw = 360, th = 640, cols = Math.min(4, frames.length), rows = Math.ceil(frames.length / cols), pad = 16;
  const W = cols * (tw + pad) + pad, H = rows * (th + pad) + pad;
  const layers = [];
  for (const [i, f] of frames.entries()) {
    const t = await sharp(f).resize(tw, th).jpeg({ quality: 90 }).toBuffer();
    layers.push({ input: t, left: pad + (i % cols) * (tw + pad), top: pad + Math.floor(i / cols) * (th + pad) });
  }
  await sharp({ create: { width: W, height: H, channels: 3, background: C.ink } }).composite(layers).jpeg({ quality: 90 }).toFile(out);
}

function transcript({ script, tl, policy, caption, tts }) {
  const out = [`# ${script.title.ar}`, '', `${script.title.en} (${script.id}, ${script.kind})`, '',
    `Voice: ${tts.voiceName} (${tts.engine}, ${tts.model}). Length ${tl.total.toFixed(1)} s.`, '', '## Lines', ''];
  script.lines.forEach((l, i) => {
    const w = tl.lines[i];
    out.push(`${i + 1}. [${w.start.toFixed(2)}-${w.end.toFixed(2)} s] ${l.ar}`);
    if (l.say) out.push(`   - spoken: ${l.say}`);
    out.push(`   - gloss: ${l.en}`);
    for (const s of l.sources ?? []) out.push(`   - source: ${s.ref} «${s.quote}»`);
  });
  if (script.caption.sources?.length) {
    out.push('', '## Caption sources');
    for (const x of script.caption.sources) out.push(`- ${x.ref} «${x.quote}»`);
  }
  out.push('', '## Caption (Arabic)', '', caption.ar, '', '## Caption (English)', '', caption.en, '', `Hashtags: ${caption.hashtags.join(' ')}`, '',
    `The caption ends with the AI-voice line: ${policy.disclosure.ar} / ${policy.disclosure.en}`, '');
  return out.join('\n');
}

/**
 * Render a script. Returns the render.json object (also written to outDir).
 * Test hooks: `engine` (fake TTS), `fetchImpl`, `ffmpeg`/`ffprobe`, `now`.
 */
/** One render at a time per output folder. Creates render.lock (O_EXCL); a second render refuses and says who holds it. */
function takeLock(out) {
  const file = path.join(out, 'render.lock');
  try {
    const fd = fs.openSync(file, 'wx', 0o600);
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    fs.closeSync(fd);
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    let who = 'unknown';
    try { const l = JSON.parse(fs.readFileSync(file, 'utf8')); who = `pid ${l.pid}, started ${l.startedAt} (${Math.round((Date.now() - Date.parse(l.startedAt)) / 1000)} s ago)`; } catch { /* unreadable */ }
    throw new Error(`another render holds ${file}: ${who}. If that process is gone, delete the lock file by hand.`);
  }
  return () => fs.rmSync(file, { force: true });
}

export async function renderVideo(opts) {
  const { scriptFile, outDir = null, root = REPO_ROOT, dryRun = false } = opts;
  if (dryRun) return renderLocked(opts);
  const script = loadScript(scriptFile);
  const out = outDir ?? path.join(RENDERS_DIR, String(script.id));
  assertNotRam(out);
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  const release = takeLock(out);
  try { return await renderLocked(opts); } finally { release(); }
}

async function renderLocked({
  scriptFile, outDir = null, root = REPO_ROOT, policy = loadPolicy(root), engine = null, env = process.env, keyFile = DEFAULT_KEY_FILE,
  fetchImpl, ffmpeg = FFMPEG, ffprobe = FFPROBE, now = new Date(), log = () => {}, dryRun = false,
}) {
  const script = loadScript(scriptFile);
  const problems = scriptProblems(script, { policy, root });
  if (problems.length) throw new Error(`script ${script.id ?? scriptFile} fails lint:\n- ${problems.join('\n- ')}`);
  const pp = policyProblems(policy, site);
  if (pp.length) throw new Error(`policy fails its checks:\n- ${pp.join('\n- ')}`);
  const caption = composeCaption(script, policy);
  const out = outDir ?? path.join(RENDERS_DIR, script.id);
  assertNotRam(out);
  const chars = script.lines.reduce((n, l) => n + [...spokenText(l)].length, 0);
  if (dryRun) return { dryRun: true, id: script.id, lines: script.lines.length, characters: chars, outDir: out };

  for (const sub of ['lines', 'work', 'snapshots']) assertNotRam(path.join(out, sub)); // an existing child may be a symlink
  fs.mkdirSync(path.join(out, 'lines'), { recursive: true, mode: 0o700 });
  fs.rmSync(path.join(out, 'render.json'), { force: true }); // an old manifest must not sit beside the new video
  const work = path.join(out, 'work');
  clearPath(work); // a leftover work/ (or a file or link in its place) is never reused
  fs.mkdirSync(work, { recursive: true });

  // ---- pictures (Pango PNGs; checked against the safe area). Done BEFORE any paid voice call, so a
  // script that cannot be laid out never costs a character.
  assertRenderable([...scriptStrings(script), site.tagline.ar, site.tagline.en, site.whatsapp.display, policy.brokerPhrase.ar, policy.brokerPhrase.en]);
  const palette = PALETTE[script.background[0].palette];
  const bg = await backdropPng(script.background[0].palette, 2);
  const chrome = await chromeLayer(script.title, palette);
  assertInSafeArea('title strip', chrome.bounds);
  const files = { backdrop: path.join(work, 'backdrop.png'), chrome: path.join(work, 'chrome.png'), end: path.join(work, 'end.png') };
  fs.writeFileSync(files.backdrop, bg);
  fs.writeFileSync(files.chrome, chrome.buffer);
  const capFiles = [];
  const capInfo = [];
  for (const [i, l] of script.lines.entries()) {
    const c = await captionLayer(l.ar, { n: i + 1, palette, centreY: Math.max(1000, chrome.bottom + 260) });
    assertInSafeArea(`caption ${i + 1}`, c.bounds);
    const f = path.join(work, `caption-${String(i + 1).padStart(2, '0')}.png`);
    fs.writeFileSync(f, c.buffer);
    capFiles.push(f); capInfo.push({ size: c.size, lines: c.lines, bounds: c.bounds });
  }
  const end = await endCard(policy);
  assertRenderable([end.licenceLines.ar, end.licenceLines.en]);
  fs.writeFileSync(files.end, end.buffer);

  // ---- voice, one WAV per line, cached by (voice, model, text) so a re-render costs nothing
  let tts = null;
  const getTts = () => (tts ??= makeEngine({ policy, voice: script.voice, engine, env, keyFile, fetchImpl }));
  const wavs = [];
  let synthesized = 0, cached = 0, spent = 0;
  for (const [i, l] of script.lines.entries()) {
    const spoken = spokenText(l);
    const key = sha256(`${script.voice.engine}|${script.voice.voiceId}|${script.voice.model}|${spoken}`).slice(0, 20);
    const wav = path.join(out, 'lines', `${key}.wav`);
    if (fs.existsSync(wav) && fs.statSync(wav).size > 44) { cached++; }
    else {
      const r = await getTts().synth(spoken, wav);
      synthesized++; spent += r?.characters ?? [...spoken].length;
      log(`voice line ${i + 1}/${script.lines.length}: ${[...spoken].length} chars`);
    }
    wavs.push(wav);
  }
  const durations = wavs.map((w) => duration(w, ffprobe));
  const tl = timeline(durations, { min: policy.minSeconds, max: policy.maxSeconds });
  const voiceFile = path.join(out, 'voice.wav');
  clearPath(`${voiceFile}.part`);
  try { buildVoice({ wavs, out: `${voiceFile}.part`, ffmpeg }); fs.renameSync(`${voiceFile}.part`, voiceFile); } finally { fs.rmSync(`${voiceFile}.part`, { force: true }); }

  // ---- one ffmpeg pass: zoom backdrop + title + timed captions, then the end card, then the voice
  // Every picture is a SINGLE decoded frame (no -loop): a looped 2x backdrop queues 30 fps x 33 MB
  // frames inside ffmpeg and blows the 4 GB box. zoompan makes the frames from the one still, and
  // overlay repeats a one-frame input (eof_action=repeat) for as long as the main video runs.
  const Tc = tl.voiceEnd;
  const contentFrames = Math.ceil(Tc * FPS) + 2;
  const endFrames = Math.ceil((tl.total - tl.voiceEnd) * FPS) + 2;
  const inputs = ['-i', files.backdrop, '-i', files.chrome, ...capFiles.flatMap((c) => ['-i', c]), '-i', files.end, '-i', voiceFile];
  const endIdx = 2 + capFiles.length, audioIdx = endIdx + 1;
  const f = [`[0:v]zoompan=z='min(1+0.00008*on,1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${contentFrames}:s=${REEL.w}x${REEL.h}:fps=${FPS},format=yuv420p[bg]`,
    '[bg][1:v]overlay=0:0:format=auto:eof_action=repeat[v1]'];
  tl.lines.forEach((w, i) => f.push(`[v${i + 1}][${i + 2}:v]overlay=0:0:format=auto:eof_action=repeat:enable='gte(t,${w.start})*lt(t,${w.end})'[v${i + 2}]`));
  f.push(`[v${tl.lines.length + 1}]trim=duration=${Tc.toFixed(3)},setpts=PTS-STARTPTS[content]`);
  f.push(`[${endIdx}:v]zoompan=z=1:d=${endFrames}:s=${REEL.w}x${REEL.h}:fps=${FPS},format=yuv420p,trim=duration=${(tl.total - tl.voiceEnd).toFixed(3)},setpts=PTS-STARTPTS[endc]`);
  f.push('[content][endc]concat=n=2:v=1:a=0[v]');
  f.push(`[${audioIdx}:a]aresample=48000,apad=whole_dur=${tl.total.toFixed(3)},atrim=0:${tl.total.toFixed(3)},aformat=channel_layouts=stereo[a]`);
  const videoFile = path.join(out, 'video.mp4');
  clearPath(`${videoFile}.part`);
  try {
  run(ffmpeg, ['-y', '-v', 'error', '-nostats', ...inputs, '-filter_complex', f.join(';'), '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-movflags', '+faststart', '-t', tl.total.toFixed(3), '-f', 'mp4', `${videoFile}.part`]);
  fs.renameSync(`${videoFile}.part`, videoFile);
  } finally { fs.rmSync(`${videoFile}.part`, { force: true }); }

  // ---- checks
  const info = probe(videoFile, ffprobe);
  const v = info.streams.find((s) => s.codec_type === 'video'), a = info.streams.find((s) => s.codec_type === 'audio');
  const dur = Number(info.format.duration);
  const fail = [];
  if (v?.codec_name !== 'h264' || v.width !== REEL.w || v.height !== REEL.h) fail.push(`video is ${v?.codec_name} ${v?.width}x${v?.height}`);
  if (!/^30\/1$/.test(v?.r_frame_rate ?? '')) fail.push(`frame rate ${v?.r_frame_rate}`);
  if (a?.codec_name !== 'aac' || Number(a.sample_rate) !== 48000) fail.push(`audio is ${a?.codec_name} ${a?.sample_rate}`);
  const eps = 1 / FPS; // the container can be one frame longer than planned
  if (!(dur >= policy.minSeconds - eps && dur <= policy.maxSeconds + eps)) fail.push(`duration ${dur.toFixed(2)} s outside ${policy.minSeconds}-${policy.maxSeconds}`);
  if (fail.length) throw new Error(`rendered video failed its checks: ${fail.join('; ')}`);
  const loudness = measureLoudness(videoFile, ffmpeg);

  // ---- review package
  const frameFiles = [];
  for (const [i, w] of tl.lines.entries()) {
    const fr = path.join(work, `frame-${String(i + 1).padStart(2, '0')}.png`);
    run(ffmpeg, ['-y', '-v', 'error', '-ss', ((w.start + w.end) / 2).toFixed(3), '-i', videoFile, '-frames:v', '1', fr]);
    frameFiles.push(fr);
  }
  const endFr = path.join(work, 'frame-end.png');
  run(ffmpeg, ['-y', '-v', 'error', '-ss', (tl.endCardStart + 1).toFixed(3), '-i', videoFile, '-frames:v', '1', endFr]);
  frameFiles.push(endFr);
  clearPath(path.join(out, 'sheet.jpg'));
  await contactSheet({ frames: frameFiles, out: path.join(out, 'sheet.jpg') });

  const ttsInfo = { engine: script.voice.engine, voiceName: script.voice.voiceName ?? null, voiceId: script.voice.voiceId, model: script.voice.model, characters: chars, charactersSent: spent, linesSynthesized: synthesized, linesCached: cached };
  clearPath(path.join(out, 'transcript.md'));
  fs.writeFileSync(path.join(out, 'transcript.md'), transcript({ script, tl, policy, caption, tts: ttsInfo }));
  const mp4Sha = fileSha256(videoFile);
  const mp4Bytes = fs.statSync(videoFile).size;
  const render = {
    version: 1,
    id: script.id,
    kind: script.kind,
    renderedAt: new Date(now).toISOString(),
    script: { path: path.relative(root, path.resolve(scriptFile)).split(path.sep).join('/'), sha256: scriptSha256(script) },
    caption: { sha256: captionSha256(caption), ...caption },
    tts: ttsInfo,
    transcriptSha256: fileSha256(path.join(out, 'transcript.md')),
    audio: { file: 'voice.wav', sha256: fileSha256(voiceFile), loudness: measureLoudness(voiceFile, ffmpeg) },
    background: { sha256: [sha(bg)] },
    timeline: tl,
    captions: capInfo.map((c, i) => ({ line: i + 1, fontSize: c.size, lines: c.lines, bounds: c.bounds })),
    safeArea: SAFE,
    video: {
      file: 'video.mp4', sha256: mp4Sha, bytes: mp4Bytes, durationSec: Math.round(dur * 100) / 100,
      loudness, codec: v.codec_name, width: v.width, height: v.height, fps: v.r_frame_rate, audioCodec: a.codec_name, audioRate: Number(a.sample_rate),
    },
    ffprobe: { format: { duration: info.format.duration, size: info.format.size, bit_rate: info.format.bit_rate }, streams: info.streams.map((s) => ({ codec_type: s.codec_type, codec_name: s.codec_name, profile: s.profile, width: s.width, height: s.height, r_frame_rate: s.r_frame_rate, pix_fmt: s.pix_fmt, sample_rate: s.sample_rate, channels: s.channels, bit_rate: s.bit_rate })) },
  };
  fs.rmSync(work, { recursive: true, force: true });
  // The reviewed PACKAGE is an immutable snapshot folder named by the video hash AND the manifest
  // hash: video.mp4, render.json and transcript.md, written as .part files and never overwritten.
  // Approval reads the manifest from here, so a later caption or citation edit (even with an
  // identical MP4) cannot ride on an old watch.
  const manifestText = `${JSON.stringify(render, null, 2)}\n`;
  const snapshotDir = path.join(out, 'snapshots', snapshotDirName(mp4Sha, manifestText));
  if (!fs.existsSync(snapshotDir)) {
    const staging = `${snapshotDir}.part`;
    clearPath(staging);
    try {
      fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
      fs.copyFileSync(videoFile, path.join(staging, 'video.mp4'));
      fs.writeFileSync(path.join(staging, 'render.json'), manifestText);
      fs.copyFileSync(path.join(out, 'transcript.md'), path.join(staging, 'transcript.md'));
      fs.renameSync(staging, snapshotDir);
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }
  // render.json is written LAST (.part, then rename): its presence means the package is complete.
  const livePart = path.join(out, 'render.json.part');
  clearPath(livePart);
  try { fs.writeFileSync(livePart, manifestText); fs.renameSync(livePart, path.join(out, 'render.json')); } finally { fs.rmSync(livePart, { force: true }); }
  return { ...render, snapshotDir, reviewCopyName: `${script.id}--${path.basename(snapshotDir)}.mp4` };
}

// ---------- CLI ----------
function parseArgs(argv) {
  const o = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--script') o.script = argv[++i];
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--key-file') o.keyFile = argv[++i];
    else if (a === '--dry-run') o.dryRun = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.script) throw new Error('usage: make-video.mjs --script <file> [--out <dir>] [--key-file <file>] [--dry-run]');
  return o;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const o = parseArgs(process.argv.slice(2));
    const r = await renderVideo({
      scriptFile: path.resolve(o.script), outDir: o.out ? path.resolve(o.out) : null, keyFile: o.keyFile ?? DEFAULT_KEY_FILE,
      dryRun: o.dryRun, log: (m) => process.stderr.write(`[video] ${m}\n`),
    });
    if (r.dryRun) console.log(JSON.stringify(r, null, 2));
    else console.log(JSON.stringify({ id: r.id, snapshotDir: r.snapshotDir, reviewCopyName: r.reviewCopyName, out: path.join(o.out ? path.resolve(o.out) : path.join(RENDERS_DIR, r.id)), durationSec: r.video.durationSec, loudness: r.video.loudness, mp4Sha256: r.video.sha256, bytes: r.video.bytes, charactersSent: r.tts.charactersSent }, null, 2));
  } catch (e) {
    console.error(`make-video: ${e.message}`);
    process.exit(1);
  }
}
