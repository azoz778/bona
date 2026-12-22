/**
 * A recording (or an audio file) into a WhatsApp voice note: ogg/opus, mono, 48 kHz, 32 kbit/s, through ffmpeg
 * (2026-12-21 design-bona.md §2). Bounded in time (`timeoutMs`), input size and output size; no shell: ffmpeg is started with an
 * argument array, so no byte of the upload can become a command. The input goes to a file this module names itself
 * (random, in a private 0700 folder), never to a name the uploader chose, and the answer comes back on stdout.
 *
 * Errors carry `code`: FFMPEG_MISSING (not installed / not executable), FFMPEG_FAILED (non-zero exit, no ogg out),
 * FFMPEG_TIMEOUT (killed after `timeoutMs`), TOO_BIG (input or output over its cap), BAD_INPUT.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

export const TRANSCODE_TIMEOUT_MS = 30_000;
/** A recording of five minutes is far below this; a longer file is cut at 300 s by `-t`. */
export const MAX_INPUT_BYTES = 12 * 1024 * 1024;
export const MAX_OUTPUT_BYTES = 6 * 1024 * 1024;
export const MAX_SECONDS = 300;

const fail = (code, message) => Object.assign(new Error(message), { code });

/** The ffmpeg argument list: a fixed array (the only variable is the input file's path, which this module made). */
export function ffmpegArgs(inputPath) {
  return [
    '-nostdin', '-hide_banner', '-loglevel', 'error',
    // Nothing but the one input file may be opened (no http:, concat:, subfile: reference inside a crafted container).
    '-protocol_whitelist', 'file',
    '-t', String(MAX_SECONDS), '-i', inputPath,
    '-vn', '-map_metadata', '-1', '-ac', '1', '-ar', '48000',
    '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip',
    '-f', 'ogg', 'pipe:1',
  ];
}

/** True when these bytes are an ogg file whose first stream is Opus (what a voice note already is). */
export function isOggOpus(buf) {
  return Buffer.isBuffer(buf) && buf.length > 36 && buf.subarray(0, 4).toString('latin1') === 'OggS'
    && buf.subarray(0, 200).includes(Buffer.from('OpusHead'));
}

/**
 * @param {Buffer} buf  the recording
 * @param {{ ffmpegPath?: string, spawn?: typeof nodeSpawn, timeoutMs?: number, tmpRoot?: string }} [o]
 * @returns {Promise<Buffer>} ogg/opus bytes
 */
export async function toOggOpus(buf, { ffmpegPath = 'ffmpeg', spawn = nodeSpawn, timeoutMs = TRANSCODE_TIMEOUT_MS, tmpRoot = os.tmpdir() } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw fail('BAD_INPUT', 'no audio');
  if (buf.length > MAX_INPUT_BYTES) throw fail('TOO_BIG', 'recording too big');
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'bona-voice-'));
  fs.chmodSync(dir, 0o700);
  const input = path.join(dir, `in-${randomBytes(6).toString('hex')}`);
  try {
    fs.writeFileSync(input, buf, { mode: 0o600, flag: 'wx' });
    return await run(ffmpegPath, ffmpegArgs(input), { spawn, timeoutMs });
  } finally {
    // Exactly the two paths this call made, nothing derived from the upload.
    try { fs.unlinkSync(input); } catch { /* already gone */ }
    try { fs.rmdirSync(dir); } catch { /* not empty or gone */ }
  }
}

function run(cmd, args, { spawn, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true });
    } catch (err) {
      reject(fail(err?.code === 'ENOENT' || err?.code === 'EACCES' ? 'FFMPEG_MISSING' : 'FFMPEG_FAILED', 'ffmpeg did not start'));
      return;
    }
    const out = [];
    let size = 0;
    let settled = false;
    let timedOut = false;
    let tooBig = false;
    const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); fn(v); };
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    child.stdout?.on('data', (c) => {
      size += c.length;
      if (size > MAX_OUTPUT_BYTES) { tooBig = true; try { child.kill('SIGKILL'); } catch { /* gone */ } return; }
      out.push(c);
    });
    child.stderr?.on('data', () => { /* never kept: it can echo input names; the code is enough */ });
    child.on('error', (err) => done(reject, fail(err?.code === 'ENOENT' || err?.code === 'EACCES' ? 'FFMPEG_MISSING' : 'FFMPEG_FAILED', 'ffmpeg error')));
    child.on('close', (code) => {
      if (timedOut) return done(reject, fail('FFMPEG_TIMEOUT', 'ffmpeg took too long'));
      if (tooBig) return done(reject, fail('TOO_BIG', 'voice note too big'));
      const bytes = Buffer.concat(out);
      if (code !== 0 || bytes.length < 40 || bytes.subarray(0, 4).toString('latin1') !== 'OggS') return done(reject, fail('FFMPEG_FAILED', 'ffmpeg failed'));
      return done(resolve, bytes);
    });
  });
}
