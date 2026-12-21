// The Instagram copy of an approved video (PR-3b). Instagram's Reels API takes at most 1920 columns and
// 25 Mbps; the approved masters are 2160x3840 (owner 2026-12-20: "More 4K"). So the Reel posted on
// Instagram is a 1080-wide H.264/AAC copy of the approved MP4: the same picture and sound, scaled, made
// here with ffmpeg on the main PC and kept under <data>/video/ig/ by the approved file's SHA-256. An
// approved MP4 that is already 1080 wide or less is posted as it is (no copy).
//
// The first copy was posted by hand on 21 Dec 2026 (BONA-W012, same settings).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileSha256 } from './video-approval.mjs';

export const IG_REEL_WIDTH = 1080;
/** The encode takes about 30 s; 5 min is the cap (the whole Instagram run stays under the 30 min stale-lock rule). */
export const COPY_TIMEOUT_MS = 5 * 60_000;
/**
 * The encode: Lanczos scale to 1080 wide (height kept even), H.264 High CRF 17 capped at 20 Mbps, 2 s closed GOPs,
 * AAC 128k 48 kHz stereo, faststart. Threads are capped (2 to decode, 4 to encode): on the 20-core PC an uncapped
 * encode of a 2160x3840 master peaked at 1.7 GB; capped it peaks at about 0.8 GB and takes about 30 s (W012, 21 Dec
 * 2026), inside the Instagram unit's 1.5 GB (ops/systemd/bona-daily@instagram.service.d/ig-reel.conf).
 */
export const ffmpegArgs = (src, out, height) => ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-threads', '2', '-i', src,
  '-vf', `scale=${IG_REEL_WIDTH}:${height}:flags=lanczos`, '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-preset', 'slow', '-crf', '17',
  '-maxrate', '20M', '-bufsize', '40M', '-g', '48', '-keyint_min', '48', '-sc_threshold', '0', '-threads', '4',
  '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', '-f', 'mp4', out];

/** { width, height, seconds } of an MP4's first video stream and its container duration, by ffprobe. Throws when unreadable. */
export function probe(file, { ffprobe = 'ffprobe', spawn = spawnSync } = {}) {
  const r = spawn(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], { encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) throw new Error(`ffprobe could not read ${path.basename(file)}: ${String(r.stderr || r.error?.message || r.status).trim().slice(0, 200)}`);
  const j = JSON.parse(r.stdout || '{}'), s = j.streams?.[0] ?? {};
  const out = { width: Number(s.width), height: Number(s.height), seconds: Number(j.format?.duration) };
  if (!(out.width > 0 && out.height > 0 && out.seconds > 0)) throw new Error(`ffprobe: no video size or duration in ${path.basename(file)}`);
  return out;
}

/**
 * The file to upload to Instagram for this approved MP4 (whose SHA-256 the caller already verified):
 * { file, sha256, bytes, made, width, height }. `made` is false when the approved MP4 itself is used or a
 * checked copy was already there. A copy is checked every time (1080 wide, the source's height ratio, the
 * same duration within 0.1 s, and the SHA-256 its sidecar recorded), and rebuilt when it fails.
 */
export function igReelFile(mp4, mp4Sha256, { dataDir, ffmpeg = 'ffmpeg', ffprobe = 'ffprobe', spawn = spawnSync } = {}) {
  const src = probe(mp4, { ffprobe, spawn });
  if (src.width <= IG_REEL_WIDTH) return { file: mp4, sha256: mp4Sha256, bytes: fs.statSync(mp4).size, made: false, width: src.width, height: src.height };
  const height = 2 * Math.round((src.height * IG_REEL_WIDTH) / src.width / 2);
  const dir = path.join(dataDir, 'video', 'ig');
  const file = path.join(dir, `${mp4Sha256}-${IG_REEL_WIDTH}.mp4`), side = `${file}.json`;
  const fits = () => {
    if (!fs.existsSync(file) || !fs.existsSync(side)) return null;
    let meta; try { meta = JSON.parse(fs.readFileSync(side, 'utf8')); } catch { return null; }
    if (meta.source !== mp4Sha256) return null;
    const sha = fileSha256(file);
    if (sha !== meta.sha256) return null;
    let p; try { p = probe(file, { ffprobe, spawn }); } catch { return null; }
    if (p.width !== IG_REEL_WIDTH || p.height !== height || Math.abs(p.seconds - src.seconds) > 0.1) return null;
    return { file, sha256: sha, bytes: fs.statSync(file).size, width: p.width, height: p.height };
  };
  const have = fits();
  if (have) return { ...have, made: false };
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.part-${process.pid}`;
  try {
    const r = spawn(ffmpeg, ffmpegArgs(mp4, tmp, height), { encoding: 'utf8', timeout: COPY_TIMEOUT_MS });
    if (r.status !== 0) throw new Error(`ffmpeg could not make the Instagram copy: ${String(r.stderr || r.error?.message || r.status).trim().slice(0, 300)}`);
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
  fs.writeFileSync(side, JSON.stringify({ source: mp4Sha256, sha256: fileSha256(file), width: IG_REEL_WIDTH, height, made: new Date().toISOString() }) + '\n', { mode: 0o600 });
  const made = fits();
  if (!made) throw new Error(`the Instagram copy of ${mp4Sha256.slice(0, 12)} failed its check (size ${IG_REEL_WIDTH}x${height}, duration ${src.seconds.toFixed(2)} s)`);
  return { ...made, made: true };
}
