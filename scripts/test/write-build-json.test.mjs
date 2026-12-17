// scripts/ci/write-build-json.mjs: the marker the site job puts into dist/build.json (.forgejo/workflows/site.yml).
// verify-live.mjs compares the live /build.json with it, and publish-pages-branch.mjs reads the sha of the one on gh-pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildJson, main } from '../ci/write-build-json.mjs';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bona-build-json-'));
const io = () => {
  const out = [];
  const err = [];
  return { out, err, io: { out: (s) => out.push(s), err: (s) => err.push(s) } };
};

test('buildJson: the sha and "<run id>-<8 hex>", nothing else (no time stamp)', () => {
  const j = buildJson({ sha: SHA, runId: '4711', random: () => Buffer.from('a1b2c3d4', 'hex') });
  assert.deepEqual(j, { sha: SHA, build: '4711-a1b2c3d4' });
  assert.deepEqual(Object.keys(j), ['sha', 'build']);
});

test('buildJson: a new marker on every call, also for the same sha and run (a daily rebuild, a re-run)', () => {
  const a = buildJson({ sha: SHA, runId: '9' });
  const b = buildJson({ sha: SHA, runId: '9' });
  assert.match(a.build, /^9-[0-9a-f]{8}$/);
  assert.match(b.build, /^9-[0-9a-f]{8}$/);
  assert.notEqual(a.build, b.build);
});

test('buildJson: refuses a sha that is not 40 lower-case hex and a run id that is not a number', () => {
  for (const sha of ['', 'abc', SHA.toUpperCase(), `${SHA}0`, `${SHA.slice(0, 39)}g`, ` ${SHA}`]) {
    assert.throws(() => buildJson({ sha, runId: '1' }), /sha/, JSON.stringify(sha));
  }
  for (const runId of ['', '0x1', '1 2', '-1', '1.5', 'abc', undefined]) {
    assert.throws(() => buildJson({ sha: SHA, runId }), /run id/, JSON.stringify(runId));
  }
});

test('main: writes dist/build.json as one line of JSON and prints it', () => {
  const dir = tmp();
  const { out, err, io: o } = io();
  try {
    assert.equal(main([dir, SHA, '123'], o), 0, err.join('\n'));
    const text = fs.readFileSync(path.join(dir, 'build.json'), 'utf8');
    assert.match(text, /^\{"sha":"[0-9a-f]{40}","build":"123-[0-9a-f]{8}"\}\n$/);
    const j = JSON.parse(text);
    assert.equal(j.sha, SHA);
    assert.match(out.join('\n'), new RegExp(`build.json.*${SHA.slice(0, 7)}.*123-`));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main: a missing dist folder or bad arguments exit non-zero and write nothing', () => {
  const dir = tmp();
  try {
    const { err, io: o } = io();
    assert.notEqual(main([path.join(dir, 'nope'), SHA, '1'], o), 0);
    assert.match(err.join('\n'), /not a folder/);
    assert.notEqual(main([dir, 'abc', '1'], io().io), 0);
    assert.notEqual(main([dir, SHA, 'x'], io().io), 0);
    assert.notEqual(main([dir, SHA], io().io), 0);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main: an existing dist/build.json is replaced, never followed: a symlink to a file outside dist leaves that file as it was', () => {
  const dir = tmp();
  const outside = `${dir}-outside.txt`;
  try {
    fs.writeFileSync(outside, 'not ours\n');
    fs.symlinkSync(outside, path.join(dir, 'build.json'));
    const { err, io: o } = io();
    assert.equal(main([dir, SHA, '7'], o), 0, err.join('\n'));
    assert.equal(fs.readFileSync(outside, 'utf8'), 'not ours\n', 'the file the symlink pointed to is untouched');
    assert.ok(fs.lstatSync(path.join(dir, 'build.json')).isFile(), 'build.json is a plain file now');
    assert.match(fs.readFileSync(path.join(dir, 'build.json'), 'utf8'), /"build":"7-[0-9a-f]{8}"/);
    // An old plain build.json is replaced too.
    assert.equal(main([dir, SHA, '8'], io().io), 0);
    assert.match(fs.readFileSync(path.join(dir, 'build.json'), 'utf8'), /"build":"8-[0-9a-f]{8}"/);
  } finally {
    fs.rmSync(outside, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('main: dist that is a symlink to a folder is red and nothing is written into the folder it points to', () => {
  const dir = tmp();
  const link = `${dir}-link`;
  try {
    fs.symlinkSync(dir, link);
    const { err, io: o } = io();
    assert.equal(main([link, SHA, '9'], o), 1);
    assert.match(err.join('\n'), /is a symlink, not a folder/);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(link, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('main: the write is exclusive: a build.json that appears between the removal and the write is never followed', () => {
  const dir = tmp();
  const outside = `${dir}-outside.txt`;
  try {
    fs.writeFileSync(outside, 'not ours\n');
    // Test-only step between the removal and the write: a symlink to a file outside dist appears just then.
    const beforeWrite = (file) => fs.symlinkSync(outside, file);
    assert.throws(() => main([dir, SHA, '7'], { ...io().io, beforeWrite }), /EEXIST/);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'not ours\n', 'the file the symlink points to is untouched');
  } finally {
    fs.rmSync(outside, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
