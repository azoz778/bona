// scripts/ci/check-dist.mjs: the last check on dist/ before it is published (site.yml) or merged (ci.yml).
// A file of the withdrawn listing BONA-W009 (by the SHA-256 of its bytes, scripts/ci/w009-denied-sha256.txt), a file
// GitHub warns about or refuses (50 MiB, 100 MiB), or a site over the GitHub Pages size limit (1 GB) stops the run.
// So does an entry named .git, .gitattributes or .gitignore at any depth (file or folder), and a dist/CNAME that is not
// a regular file of exactly the site's domain (GitHub Pages takes the custom domain from it with every publish).
// The tests use made-up bytes and their own digests; no W009 file and no W009 digest appears here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../ci/validate-baseline.mjs';
import { DENIED_FILE, DENIED_COUNT, MAX_FILE_BYTES, MAX_TOTAL_BYTES, SITE_DOMAIN, readDenied, listFiles, cnameProblem, checkDist, main } from '../ci/check-dist.mjs';

const MiB = 1024 * 1024;
const hex = (n) => n.toString(16).padStart(64, '0');
const sha256 = (content) => createHash('sha256').update(content).digest('hex');
const list = (ids) => `${ids.join('\n')}\n`;
const twenty = Array.from({ length: 20 }, (_, i) => hex(i + 1));

/** The dist/CNAME of a good build. site() writes it unless the test gives its own (cname: null = no CNAME at all). */
const CNAME = `${SITE_DOMAIN}\n`;

function site(files, { cname = CNAME } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-check-dist-'));
  for (const [rel, content] of Object.entries(cname === null ? files : { CNAME: cname, ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}
const io = () => {
  const out = [];
  const err = [];
  return { out, err, io: { out: (s) => out.push(s), err: (s) => err.push(s) } };
};

test('the committed list: exactly 21 SHA-256 digests of W009 files, 64 hex each, no duplicate', () => {
  assert.equal(DENIED_FILE, path.join(ROOT, 'scripts/ci/w009-denied-sha256.txt'));
  assert.equal(DENIED_COUNT, 21);
  const text = fs.readFileSync(DENIED_FILE, 'utf8');
  assert.match(text, /^(?:[0-9a-f]{64}\n){21}$/, 'digests only, one per line, a newline at the end');
  assert.equal(readDenied(text).size, 21);
});

test('the committed list is pinned as a whole: an edit of any digest needs this test changed too', () => {
  // SHA-256 of scripts/ci/w009-denied-sha256.txt as reviewed (16 Dec 2026). A one-character edit of one digest would let
  // that withdrawn file through with every other check green.
  assert.equal(sha256(fs.readFileSync(DENIED_FILE)), '146c20607e24180a2fd868328c8c30fbc3edea134e6fc5dea3525ce450c50314');
});

test('readDenied fails closed: any other count, a line that is not 64 hex, a duplicate, a blank line or a CR', () => {
  const ok = [...twenty, hex(99)];
  assert.equal(readDenied(list(ok)).size, 21);
  assert.equal(readDenied(ok.join('\n')).size, 21, 'the last newline is optional');
  assert.throws(() => readDenied(list(twenty)), /21/, '20 ids');
  assert.throws(() => readDenied(list([...ok, hex(100)])), /21/, '22 ids');
  assert.throws(() => readDenied(''), /21/, 'empty');
  assert.throws(() => readDenied(list([...twenty, hex(1)])), /twice/, 'a duplicate');
  assert.throws(() => readDenied(list([...twenty, 'A'.repeat(64)])), /64 hex/, 'upper case');
  assert.throws(() => readDenied(list([...twenty, hex(99).slice(1)])), /64 hex/, '63 characters');
  assert.throws(() => readDenied(list([...twenty, hex(99).slice(24)])), /64 hex/, '40 hex (a git blob id) is not a digest');
  assert.throws(() => readDenied(list([...twenty, `${hex(99)} # w009`])), /64 hex/, 'a comment');
  assert.throws(() => readDenied(ok.join('\r\n')), /64 hex/, 'CRLF');
  assert.throws(() => readDenied(`${twenty.join('\n')}\n\n${hex(99)}\n`), /64 hex|21/, 'a blank line');
});

test('checkDist: a clean site passes; the summary names the file count and the largest file', () => {
  const dir = site({ 'index.html': '<h1>Bona</h1>', 'ar/index.html': `<h1>${'مرحبا'.repeat(4)}</h1>`, '_astro/a.js': 'x', '.nojekyll': '', 'build.json': '{}' });
  try {
    const r = checkDist(dir, { denied: readDenied(list([...twenty, hex(99)])) });
    assert.deepEqual(r.problems, []);
    assert.equal(r.files, 6, 'dot files and CNAME count too');
    assert.equal(r.largest.path, 'ar/index.html');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('checkDist: a file whose SHA-256 is on the list is red, wherever it is and whatever its name', () => {
  const bad = 'made-up bytes that stand in for a withdrawn file';
  const dir = site({ 'index.html': 'ok', 'listings/x/renamed.pdf': bad, 'deep/er/copy.bin': bad, 'a\nb.bin': bad });
  try {
    const r = checkDist(dir, { denied: readDenied(list([...twenty, sha256(bad)])) });
    assert.equal(r.problems.length, 3, r.problems.join('\n'));
    assert.match(r.problems.join('\n'), /deep\/er\/copy\.bin.*W009/);
    assert.match(r.problems.join('\n'), /listings\/x\/renamed\.pdf.*W009/);
    assert.match(r.problems.join('\n'), /"a\\nb\.bin".*W009/, 'a line break in the name is no way round it');
    assert.match(r.problems[0], new RegExp(sha256(bad)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('checkDist: the digest is of the bytes as they are, so one changed byte is another file and a CRLF copy is caught', () => {
  const crlf = 'line one\r\nline two\r\n';
  const dir = site({ 'a.txt': crlf, 'b.txt': 'line one\nline two\n' });
  try {
    const r = checkDist(dir, { denied: readDenied(list([...twenty, sha256(crlf)])) });
    assert.equal(r.problems.length, 1, r.problems.join('\n'));
    assert.match(r.problems[0], /^"a\.txt"/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('checkDist: a file bigger than the read buffer is hashed whole (a match in the last byte counts)', () => {
  const big = Buffer.alloc(3 * MiB + 7, 0x61);
  const other = Buffer.from(big);
  other[other.length - 1] = 0x62;
  const dir = site({ 'big.bin': big, 'other.bin': other });
  try {
    const r = checkDist(dir, { denied: readDenied(list([...twenty, sha256(big)])) });
    assert.equal(r.problems.length, 1, r.problems.join('\n'));
    assert.match(r.problems[0], /^"big\.bin"/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('checkDist: a file of 50 MiB or more is red (GitHub warns at 50 MiB and refuses 100 MiB); 1 byte less passes', () => {
  assert.equal(MAX_FILE_BYTES, 50 * MiB);
  assert.equal(MAX_TOTAL_BYTES, 900 * MiB);
  const dir = site({ 'index.html': 'ok' });
  try {
    // Sparse files: no disk is used, git reads zeros.
    fs.writeFileSync(path.join(dir, 'under.mp4'), '');
    fs.truncateSync(path.join(dir, 'under.mp4'), 50 * MiB - 1);
    assert.deepEqual(checkDist(dir, { denied: readDenied(list([...twenty, hex(99)])) }).problems, []);
    fs.writeFileSync(path.join(dir, 'at.mp4'), '');
    fs.truncateSync(path.join(dir, 'at.mp4'), 50 * MiB);
    const r = checkDist(dir, { denied: readDenied(list([...twenty, hex(99)])) });
    assert.equal(r.problems.length, 1, r.problems.join('\n'));
    assert.match(r.problems[0], /at\.mp4.*52428800 bytes/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('checkDist: a site of the total limit or more is red', () => {
  const dir = site({ 'a.bin': 'x'.repeat(60), 'b.bin': 'y'.repeat(40) });
  const all = 100 + Buffer.byteLength(CNAME);
  try {
    const denied = readDenied(list([...twenty, hex(99)]));
    assert.deepEqual(checkDist(dir, { denied, maxTotal: all + 1 }).problems, []);
    const r = checkDist(dir, { denied, maxTotal: all });
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], new RegExp(`^dist: ${all} bytes in all`));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('checkDist: an empty dist or a symlink in it is red', () => {
  const denied = readDenied(list([...twenty, hex(99)]));
  const empty = site({}, { cname: null });
  const link = site({ 'index.html': 'ok' });
  try {
    assert.match(checkDist(empty, { denied }).problems.join('\n'), /no files/);
    fs.symlinkSync('index.html', path.join(link, 'alias.html'));
    assert.match(checkDist(link, { denied }).problems.join('\n'), /alias\.html.*not a plain file/);
  } finally { for (const d of [empty, link]) fs.rmSync(d, { recursive: true, force: true }); }
});

test('main: dist that is a symlink to a folder is red (the check never follows it)', () => {
  const dir = site({ 'index.html': 'ok' });
  const link = `${dir}-link`;
  try {
    fs.symlinkSync(dir, link);
    const r = io();
    assert.equal(main([link], r.io), 1);
    assert.match(r.err.join('\n'), /is a symlink, not a folder/);
    assert.equal(main([`${link}/`], io().io), 1, 'a trailing slash does not follow it either');
  } finally {
    fs.rmSync(link, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checkDist: a .gitattributes or a .gitignore anywhere in dist is red (git add -A would store other bytes, or none)', () => {
  const denied = readDenied(list([...twenty, hex(99)]));
  for (const name of ['.gitattributes', '.gitignore']) {
    for (const where of ['', 'listings/x/']) {
      const dir = site({ 'index.html': 'ok', [`${where}${name}`]: '* text=auto\n*.pdf\n' });
      try {
        const r = checkDist(dir, { denied });
        assert.equal(r.problems.length, 1, `${where}${name}: ${r.problems.join('\n')}`);
        assert.match(r.problems[0], new RegExp(`^"${where.replace(/\//g, '\\/')}\\${name}": .*git stores`));
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
  }
});

test('checkDist: a FOLDER named .gitattributes or .gitignore is red too, at the top and nested, and is not walked into', () => {
  const denied = readDenied(list([...twenty, hex(99)]));
  for (const name of ['.gitattributes', '.gitignore']) {
    for (const where of ['', 'nested/']) {
      const dir = site({ 'index.html': 'ok', [`${where}${name}/asset.txt`]: 'x' });
      try {
        const r = checkDist(dir, { denied });
        assert.equal(r.problems.length, 1, `${where}${name}/: ${r.problems.join('\n')}`);
        assert.match(r.problems[0], new RegExp(`^"${where.replace(/\//g, '\\/')}\\${name}": .*git stores`));
        assert.equal(r.files, 2, `${where}${name}/: the files in it are not counted (index.html, CNAME)`);
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
  }
});

test('checkDist: an entry named .git is red at any depth, a folder, a file or a dangling symlink (git add -A would leave it out or store a gitlink)', () => {
  const denied = readDenied(list([...twenty, hex(99)]));
  for (const where of ['', 'listings/x/']) {
    for (const kind of ['folder', 'file', 'symlink']) {
      const dir = site({ 'index.html': 'ok', [`${where}page.html`]: 'ok' });
      const dotgit = path.join(dir, where, '.git');
      try {
        if (kind === 'folder') {
          fs.mkdirSync(dotgit);
          fs.writeFileSync(path.join(dotgit, 'HEAD'), 'ref: refs/heads/main\n');
        } else if (kind === 'file') fs.writeFileSync(dotgit, 'gitdir: ../elsewhere.git\n');
        else fs.symlinkSync('nothing-here', dotgit);
        const r = checkDist(dir, { denied });
        assert.equal(r.problems.length, 1, `${where}.git ${kind}: ${r.problems.join('\n')}`);
        assert.match(r.problems[0], new RegExp(`^"${where.replace(/\//g, '\\/')}\\.git": dist holds a \\.git entry`), `${where}.git ${kind}`);
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
  }
});

test('the site domain is bona-real-estate.com, and the repo\'s own public/CNAME passes the check (the build copies it to dist)', () => {
  assert.equal(SITE_DOMAIN, 'bona-real-estate.com');
  assert.equal(cnameProblem(path.join(ROOT, 'public')), null);
});

test('checkDist: dist/CNAME of the domain with one line end, \\n or \\r\\n, or with none (as GitHub writes it) passes', () => {
  const denied = readDenied(list([...twenty, hex(99)]));
  for (const cname of [`${SITE_DOMAIN}\n`, `${SITE_DOMAIN}\r\n`, SITE_DOMAIN]) {
    const dir = site({ 'index.html': 'ok' }, { cname });
    try {
      assert.deepEqual(checkDist(dir, { denied }).problems, [], JSON.stringify(cname));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('checkDist: no dist/CNAME is red (GitHub Pages would take the site off its domain)', () => {
  const dir = site({ 'index.html': 'ok' }, { cname: null });
  try {
    const r = checkDist(dir, { denied: readDenied(list([...twenty, hex(99)])) });
    assert.equal(r.problems.length, 1, r.problems.join('\n'));
    assert.match(r.problems[0], /^"CNAME": missing; dist\/CNAME must be a regular file of the one line "bona-real-estate\.com"/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('checkDist: a dist/CNAME that is a folder or a symlink (even to a right file) is red', () => {
  const denied = readDenied(list([...twenty, hex(99)]));
  const folder = site({ 'index.html': 'ok', 'CNAME/index.html': CNAME }, { cname: null });
  const link = site({ 'index.html': 'ok', 'real-cname': CNAME }, { cname: null });
  try {
    fs.symlinkSync('real-cname', path.join(link, 'CNAME'));
    for (const dir of [folder, link]) {
      const r = checkDist(dir, { denied });
      const p = r.problems.filter((x) => x.startsWith('"CNAME": '));
      assert.equal(p.length, dir === link ? 2 : 1, r.problems.join('\n'));
      assert.ok(p.some((x) => x.startsWith('"CNAME": not a regular file')), r.problems.join('\n'));
    }
  } finally { for (const d of [folder, link]) fs.rmSync(d, { recursive: true, force: true }); }
});

test('checkDist: a dist/CNAME of any other content is red: another domain, a second line, www., upper case, a space, a BOM', () => {
  const denied = readDenied(list([...twenty, hex(99)]));
  const wrong = [
    'bona.sa\n', `${SITE_DOMAIN}\nwww.${SITE_DOMAIN}\n`, `${SITE_DOMAIN}\n\n`, `${SITE_DOMAIN}\r\n\r\n`, `www.${SITE_DOMAIN}\n`,
    `${SITE_DOMAIN.toUpperCase()}\n`, ` ${SITE_DOMAIN}\n`, `${SITE_DOMAIN} \n`, `${SITE_DOMAIN}\r`, `﻿${SITE_DOMAIN}\n`, '',
  ];
  for (const cname of wrong) {
    const dir = site({ 'index.html': 'ok' }, { cname });
    try {
      const r = checkDist(dir, { denied });
      assert.equal(r.problems.length, 1, `${JSON.stringify(cname)}: ${r.problems.join('\n')}`);
      assert.ok(r.problems[0].startsWith(`"CNAME": wrong content (${Buffer.byteLength(cname)} bytes), ${JSON.stringify(cname)}; `), r.problems[0]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('cnameProblem: a wrong dist/CNAME shows at most its first 100 characters, JSON-escaped, on one line', () => {
  const long = `${'é'.repeat(99)}"\n${'x'.repeat(5000)}`;
  const dir = site({}, { cname: long });
  try {
    const p = cnameProblem(dir);
    assert.ok(!p.includes('\n'), p);
    assert.ok(p.startsWith(`"CNAME": wrong content (${Buffer.byteLength(long)} bytes), the first 100 characters ${JSON.stringify(`${'é'.repeat(99)}"`)}; `), p);
    assert.ok(!p.includes('x'.repeat(2)), 'nothing after the 100th character');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main: a wrong dist/CNAME is exit 1 and names the problem', () => {
  const dir = site({ 'index.html': 'ok' }, { cname: 'example.com\n' });
  try {
    const r = io();
    assert.equal(main([dir], r.io), 1);
    assert.match(r.err.join('\n'), /check-dist: "CNAME": wrong content \(12 bytes\), "example\.com\\n"; /);
    assert.match(r.err.join('\n'), /RED, 1 problem/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main: the summary names the largest file JSON-escaped, so a line break in its name cannot add a line to the log', () => {
  const dir = site({ 'index.html': 'ok', 'a\nb.bin': 'x'.repeat(100) });
  try {
    const r = io();
    assert.equal(main([dir], r.io), 0, r.err.join('\n'));
    assert.equal(r.out.length, 1);
    assert.ok(!r.out[0].includes('\n'), `one line: ${r.out[0]}`);
    assert.ok(r.out[0].includes('largest "a\\nb.bin"'), r.out[0]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('listFiles: every file under the folder, sorted, with forward slashes, dot files and folders included', () => {
  const dir = site({ 'b.txt': '', '.well-known/x.txt': '', 'a/c.txt': '' });
  try {
    assert.deepEqual(listFiles(dir).map((f) => f.rel), ['.well-known/x.txt', 'CNAME', 'a/c.txt', 'b.txt']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('listFiles: a folder named .git, .gitattributes or .gitignore is one entry, not a plain file, and is not walked into', () => {
  const dir = site({ 'a/.git/config': '', '.gitignore/x.txt': '', 'b/.gitattributes/c/d.txt': '', 'e.txt': '' });
  try {
    assert.deepEqual(listFiles(dir).map((f) => [f.rel, f.plain]), [['.gitignore', false], ['CNAME', true], ['a/.git', false], ['b/.gitattributes', false], ['e.txt', true]]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('main: exit 0 and one summary line on a clean site; exit 1 with every problem on a red one', () => {
  const dir = site({ 'index.html': 'ok' });
  try {
    const good = io();
    assert.equal(main([dir], good.io), 0, good.err.join('\n'));
    assert.match(good.out.join('\n'), /check-dist: 2 file\(s\), .*none of the 21 W009 files/);
    const badList = path.join(dir, '..', `${path.basename(dir)}-list.txt`);
    fs.writeFileSync(badList, list(twenty));
    const red = io();
    assert.equal(main([dir], { ...red.io, deniedFile: badList }), 1);
    assert.match(red.err.join('\n'), /21/);
    fs.rmSync(badList);
    assert.equal(main([], io().io), 2);
    assert.equal(main([path.join(dir, 'nope')], io().io), 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
