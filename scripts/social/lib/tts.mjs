// Text-to-speech. One engine only (owner 2026-12-09): ElevenLabs, voice "Ali",
// model eleven_multilingual_v2. The engine must be listed in marketing/video/policy.json
// (tts.allowed); anything else throws.
//
// The API key is read from the environment (ELEVENLABS_API_KEY) or from a key file, and it is
// NEVER printed, logged or written anywhere: errors pass through redact() first, and nothing here
// puts the key in a return value.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { FFMPEG } from './util.mjs';

export const ELEVENLABS_ENDPOINT = 'https://api.elevenlabs.io/v1/text-to-speech';
export const DEFAULT_KEY_FILE = path.join(os.homedir(), '.secrets', 'elevenlabs-saleh.env');

/** Throws unless `engine` is allowed by the policy. */
export function assertAllowed(policy, engine) {
  const allowed = policy?.tts?.allowed;
  if (!Array.isArray(allowed) || !allowed.includes(engine)) {
    throw new Error(`TTS engine "${engine}" is not allowed (policy.tts.allowed: ${(allowed ?? []).join(', ') || 'none'})`);
  }
}

/** Remove the key (and anything shaped like a key) from a message. */
export function redact(message, key) {
  let m = String(message ?? '');
  if (key) m = m.split(key).join('[redacted]');
  return m.replace(/\b(?:sk_|xi-)[A-Za-z0-9_-]{8,}/g, '[redacted]');
}

/** Parse `ELEVENLABS_API_KEY=...` out of a dotenv-style text. Comments and `export` are ignored. */
export function parseKeyFile(text) {
  for (const raw of String(text).split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?ELEVENLABS_API_KEY\s*=\s*(.*?)\s*$/.exec(raw);
    if (m) return m[1].replace(/^(['"])(.*)\1$/, '$2');
  }
  return null;
}

/** The key: env first, then the key file. Throws a message that never contains the key. */
export function loadApiKey({ env = process.env, keyFile = DEFAULT_KEY_FILE, readFile = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  if (env.ELEVENLABS_API_KEY) return env.ELEVENLABS_API_KEY.trim();
  let text;
  try { text = readFile(keyFile); } catch { throw new Error(`no ElevenLabs key: set ELEVENLABS_API_KEY or provide ${keyFile}`); }
  const key = parseKeyFile(text);
  if (!key) throw new Error(`no ELEVENLABS_API_KEY line in ${keyFile}`);
  return key;
}

/** mp3 -> 48 kHz mono 16-bit WAV with ffmpeg. */
export function ffmpegToWav(mp3, wav, ffmpeg = FFMPEG) {
  const r = spawnSync(ffmpeg, ['-y', '-v', 'error', '-i', mp3, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', wav], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg could not convert the voice to WAV: ${(r.stderr || '').slice(0, 200)}`);
}

/**
 * The ElevenLabs engine. `synth(text, wavPath)` writes the WAV and returns { characters }.
 * `fetchImpl` and `convert` are injectable so tests never touch the network or ffmpeg.
 */
export function elevenLabsEngine({ voiceId, model, apiKey, fetchImpl = globalThis.fetch, convert = ffmpegToWav, tmpDir = null }) {
  if (!voiceId || !model) throw new Error('ElevenLabs needs voiceId and model');
  if (!apiKey) throw new Error('ElevenLabs needs an API key');
  return {
    name: 'elevenlabs',
    async synth(text, wavPath) {
      const url = `${ELEVENLABS_ENDPOINT}/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`;
      let res;
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'xi-api-key': apiKey, 'content-type': 'application/json', accept: 'audio/mpeg' },
          body: JSON.stringify({ text, model_id: model }),
        });
      } catch (e) {
        throw new Error(`ElevenLabs request failed: ${redact(e.message, apiKey)}`);
      }
      if (!res.ok) {
        let detail = '';
        try { detail = redact(await res.text(), apiKey).slice(0, 200); } catch { /* no body */ }
        throw new Error(`ElevenLabs request failed: HTTP ${res.status}${detail ? ` ${detail}` : ''}`);
      }
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length < 200) throw new Error('ElevenLabs returned no audio');
      const mp3 = path.join(tmpDir ?? path.dirname(wavPath), `${path.basename(wavPath, '.wav')}.mp3`);
      fs.mkdirSync(path.dirname(mp3), { recursive: true });
      fs.writeFileSync(mp3, bytes, { mode: 0o600 });
      try { convert(mp3, wavPath); } finally { fs.rmSync(mp3, { force: true }); }
      return { characters: [...text].length };
    },
  };
}

/**
 * Build the engine a script asks for. `engine` (an object with synth()) can be injected by
 * tests; it still has to be allowed.
 */
export function makeEngine({ policy, voice, engine = null, env = process.env, keyFile = DEFAULT_KEY_FILE, fetchImpl, convert }) {
  assertAllowed(policy, voice.engine);
  if (engine) return engine;
  const apiKey = loadApiKey({ env, keyFile });
  return elevenLabsEngine({ voiceId: voice.voiceId, model: voice.model, apiKey, fetchImpl, convert });
}
