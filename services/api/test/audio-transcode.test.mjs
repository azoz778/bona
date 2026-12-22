/** Voice-note transcode (2026-12-21 design-bona.md): argument list, bounds, error codes; a real ffmpeg run only when ffmpeg is installed. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { toOggOpus, ffmpegArgs, isOggOpus, MAX_OUTPUT_BYTES, MAX_INPUT_BYTES } from '../lib/audio-transcode.mjs';
import { sniffFile } from '../lib/chat-files.mjs';

/** A fake child process: `script(child, args)` decides what it does. */
function fakeSpawn(script) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = (sig) => { child.killed = sig; setImmediate(() => child.emit('close', null)); };
    calls.push({ cmd, args, opts });
    setImmediate(() => script(child, args));
    return child;
  };
  return { spawn, calls };
}
const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(60, 1)]);
const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bona-tc-test-'));

test('the argument list is a fixed array: opus, mono, 48 kHz, 5 minutes at most, ogg on stdout', () => {
  const a = ffmpegArgs('/x/in');
  assert.ok(Array.isArray(a));
  const s = a.join(' ');
  assert.match(s, /-t 300 -i \/x\/in/);
  assert.match(s, /-ac 1 -ar 48000 -c:a libopus -b:a 32k -application voip -f ogg pipe:1$/);
  assert.ok(a.indexOf('-protocol_whitelist') >= 0 && a[a.indexOf('-protocol_whitelist') + 1] === 'file' && a.indexOf('-protocol_whitelist') < a.indexOf('-i'), 'only the input file may be opened');
  assert.ok(a.includes('-nostdin') && a.includes('-vn') && a.includes('-map_metadata'));
});

test('success: the bytes of stdout come back; ffmpeg ran without a shell, the input is a file this module named, and it is cleaned up', async () => {
  const root = tmpRoot();
  const { spawn, calls } = fakeSpawn((c) => { c.stdout.emit('data', OGG); c.emit('close', 0); });
  const out = await toOggOpus(Buffer.from('not really webm'), { spawn, tmpRoot: root, ffmpegPath: '/opt/ffmpeg' });
  assert.deepEqual(out, OGG);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, '/opt/ffmpeg');
  assert.equal(calls[0].opts.shell, false);
  const input = calls[0].args[calls[0].args.indexOf('-i') + 1];
  assert.ok(input.startsWith(root), 'the input sits in the private folder');
  assert.doesNotMatch(path.basename(input), /\s|\.\./);
  assert.deepEqual(fs.readdirSync(root), [], 'the temp folder is gone after the run');
  fs.rmdirSync(root);
});

test('FFMPEG_MISSING when ffmpeg does not start (spawn throws, or an error event ENOENT)', async () => {
  const root = tmpRoot();
  const thrower = () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); };
  await assert.rejects(toOggOpus(Buffer.from('a'), { spawn: thrower, tmpRoot: root }), { code: 'FFMPEG_MISSING' });
  const { spawn } = fakeSpawn((c) => c.emit('error', Object.assign(new Error('x'), { code: 'ENOENT' })));
  await assert.rejects(toOggOpus(Buffer.from('a'), { spawn, tmpRoot: root }), { code: 'FFMPEG_MISSING' });
  assert.deepEqual(fs.readdirSync(root), []);
  fs.rmdirSync(root);
});

test('FFMPEG_FAILED on a non-zero exit, empty output or output that is not ogg', async () => {
  const root = tmpRoot();
  for (const script of [
    (c) => c.emit('close', 1),
    (c) => c.emit('close', 0),
    (c) => { c.stdout.emit('data', Buffer.alloc(100, 7)); c.emit('close', 0); },
    (c) => { c.stdout.emit('data', OGG); c.emit('close', 3); },
  ]) {
    await assert.rejects(toOggOpus(Buffer.from('a'), { spawn: fakeSpawn(script).spawn, tmpRoot: root }), { code: 'FFMPEG_FAILED' });
  }
  fs.rmdirSync(root);
});

test('FFMPEG_TIMEOUT: a run that never ends is killed after the time given', async () => {
  const root = tmpRoot();
  let child;
  const { spawn } = fakeSpawn((c) => { child = c; /* never closes */ });
  await assert.rejects(toOggOpus(Buffer.from('a'), { spawn, tmpRoot: root, timeoutMs: 30 }), { code: 'FFMPEG_TIMEOUT' });
  assert.equal(child.killed, 'SIGKILL');
  assert.deepEqual(fs.readdirSync(root), []);
  fs.rmdirSync(root);
});

test('TOO_BIG: an input over the cap never starts ffmpeg; an output over the cap kills it', async () => {
  const root = tmpRoot();
  const never = fakeSpawn(() => assert.fail('must not run'));
  await assert.rejects(toOggOpus(Buffer.alloc(MAX_INPUT_BYTES + 1), { spawn: never.spawn, tmpRoot: root }), { code: 'TOO_BIG' });
  assert.equal(never.calls.length, 0);
  let child;
  const { spawn } = fakeSpawn((c) => { child = c; c.stdout.emit('data', Buffer.alloc(MAX_OUTPUT_BYTES + 1)); });
  await assert.rejects(toOggOpus(Buffer.from('a'), { spawn, tmpRoot: root }), { code: 'TOO_BIG' });
  assert.equal(child.killed, 'SIGKILL');
  await assert.rejects(toOggOpus(Buffer.alloc(0), { spawn, tmpRoot: root }), { code: 'BAD_INPUT' });
  fs.rmdirSync(root);
});

test('isOggOpus: only an ogg file whose first stream is Opus passes as it is', () => {
  const opus = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24), Buffer.from('OpusHead'), Buffer.alloc(40)]);
  assert.equal(isOggOpus(opus), true);
  assert.equal(isOggOpus(Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24), Buffer.from('\x01vorbis'), Buffer.alloc(60)])), false);
  assert.equal(isOggOpus(Buffer.from('RIFFxxxxWAVE')), false);
  assert.equal(isOggOpus(null), false);
});

/** A one-second 8 kHz mono WAV of a quiet tone, made here (no ffmpeg needed for the input). */
function wav() {
  const n = 8000;
  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i += 1) pcm.writeInt16LE(Math.round(3000 * Math.sin((2 * Math.PI * 440 * i) / 8000)), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(8000, 24); h.writeUInt32LE(16000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
let realFfmpeg = false;
try { realFfmpeg = /libopus/.test(execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 10_000 })); } catch { realFfmpeg = false; }

test('a real ffmpeg turns a wav into an ogg/opus voice note (skipped when ffmpeg with libopus is absent)', { skip: !realFfmpeg && 'ffmpeg with libopus not installed' }, async () => {
  const root = tmpRoot();
  const out = await toOggOpus(wav(), { tmpRoot: root, timeoutMs: 20_000 });
  assert.equal(isOggOpus(out), true);
  assert.equal(sniffFile(out, 'x').kind, 'voice');
  assert.deepEqual(fs.readdirSync(root), []);
  fs.rmdirSync(root);
});
