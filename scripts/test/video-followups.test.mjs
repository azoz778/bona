// Follow-ups to PR #123 (video render + approval, P3 notes of 9 Dec 2026) and PR #119 (browser ledger
// runbook). New file on purpose: video.test.mjs is changed by other open PRs. Fixtures only; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { approve, watchedNameProblem } from '../social/approve-video.mjs';
import { captionSha256, composeCaption, loadPolicy, scriptProblems, scriptSha256, sha256 } from '../social/lib/video-script.mjs';
import { fileSha256, snapshotDirName } from '../social/lib/video-approval.mjs';
import { readLedgerStrict, REPAIR_REASON } from '../social/lib/browser-daily.mjs';
import { ONE, repoFixture, scratchRoot } from './video-fixture.mjs';

const SCRATCH = scratchRoot('video-followups-test');
test.after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
const clone = x => JSON.parse(JSON.stringify(x));
const TRANSCRIPT = 'fixture transcript\n';

/** A render folder with one immutable review snapshot of ONE, as make-video writes it. */
function snapshotFixture(bytes = Buffer.from('fixture mp4 bytes')) {
  const fx = repoFixture(SCRATCH);
  const policy = loadPolicy(fx.root), caption = composeCaption(ONE, policy), sha = sha256(bytes);
  const renders = path.join(fx.dir, 'renders', ONE.id);
  const render = {
    id: ONE.id, kind: ONE.kind, renderedAt: '2026-12-09T09:00:00.000Z',
    script: { path: `marketing/video/scripts/${ONE.id}.json`, sha256: scriptSha256(ONE) },
    caption: { sha256: captionSha256(caption), ...caption },
    tts: { engine: 'elevenlabs', voiceName: 'Ali', voiceId: policy.tts.voiceId, model: policy.tts.model },
    audio: { sha256: 'a'.repeat(64) }, background: { sha256: ['b'.repeat(64)] },
    video: { file: 'video.mp4', sha256: sha, bytes: bytes.length, durationSec: 23.2 }, transcriptSha256: sha256(TRANSCRIPT),
  };
  const text = `${JSON.stringify(render, null, 2)}\n`;
  const snap = path.join(renders, 'snapshots', snapshotDirName(sha, text));
  fs.mkdirSync(snap, { recursive: true });
  fs.writeFileSync(path.join(snap, 'video.mp4'), bytes);
  fs.writeFileSync(path.join(snap, 'render.json'), text);
  fs.writeFileSync(path.join(snap, 'transcript.md'), TRANSCRIPT);
  fs.writeFileSync(path.join(renders, 'video.mp4'), bytes);
  fs.writeFileSync(path.join(renders, 'render.json'), text);
  const copy = name => { const f = path.join(fx.dir, name); fs.writeFileSync(f, bytes); return f; };
  const args = { snapshot: snap, reviewer: 'Fixture owner (watched and listened)', root: fx.root, approvedDir: fx.approvedDir, now: '2026-12-09T10:00:00Z' };
  return { ...fx, renders, snap, snapName: path.basename(snap), sha, bytes, copy, args };
}

test('P3 (a): a --watched name is never read loosely — every snapshot id in it must be this one, and a "--" name must be the exact review-copy name', () => {
  const snap = 'abcdefabcdef-12345678', other = '000000000000-11111111', id = 'v-fixture-one';
  const ok = name => assert.equal(watchedNameProblem(name, { snapshot: snap, id }), null, name);
  const no = (name, re) => assert.match(String(watchedNameProblem(name, { snapshot: snap, id })), re, name);
  ok(`${id}--${snap}.mp4`);
  ok(`${id}--${snap}.mp4.mp4`); // Windows with hidden extensions
  ok(`${id}--${snap}.MP4`);
  ok('watched.mp4');
  ok(`${snap}.mp4`);
  // Renamed copies of ANOTHER snapshot: before this fix the exact-pattern regex skipped these.
  no(`${id}--${other}.mp4.mp4`, /review copy of snapshot 000000000000-11111111/);
  no(`${id}--${other} (1).mp4`, /review copy of snapshot 000000000000-11111111/);
  no(`copy of ${other}.mp4`, /review copy of snapshot 000000000000-11111111/);
  no(`${id}--${other.toUpperCase()}.mp4`, /review copy of snapshot 000000000000-11111111/);
  // A "--" name that is not exactly <id>--<snapshot>.mp4 is refused rather than half-parsed.
  no(`${id}--${snap} (1).mp4`, /not named v-fixture-one--abcdefabcdef-12345678\.mp4/);
  no('notes--draft.mp4', /not named/);
  no(`v-other--${snap}.mp4`, /named for v-other/);
  no(`v-other--${snap}.mp4.mp4`, /named for v-other/);
});

test('P3 (a): approve() refuses a renamed review copy of another snapshot, accepts the doubled .mp4 of this one', () => {
  const fx = snapshotFixture();
  try {
    const wrong = fx.copy(`${ONE.id}--${'0'.repeat(12)}-${'1'.repeat(8)}.mp4.mp4`);
    assert.throws(() => approve({ ...fx.args, watched: wrong }), /review copy of snapshot 0{12}-1{8}/);
    const loose = fx.copy(`${ONE.id}--${fx.snapName}-final.mp4`);
    assert.throws(() => approve({ ...fx.args, watched: loose }), /not named/);
    const doubled = fx.copy(`${ONE.id}--${fx.snapName}.mp4.mp4`);
    assert.equal(approve({ ...fx.args, watched: doubled }).approval.mp4Sha256, fx.sha);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('P3 (b): a symlink already sitting at the approved path is replaced, never written through', () => {
  const fx = snapshotFixture();
  try {
    const victim = path.join(fx.dir, 'victim.txt');
    fs.writeFileSync(victim, 'not yours');
    fs.mkdirSync(fx.approvedDir, { recursive: true });
    const dest = path.join(fx.approvedDir, `${fx.sha}.mp4`);
    fs.symlinkSync(victim, dest);
    fs.writeFileSync(`${dest}.part`, 'a stale part file');
    const r = approve({ ...fx.args, watched: fx.copy('watched.mp4') });
    assert.equal(r.approvedFile, dest);
    assert.equal(fs.readFileSync(victim, 'utf8'), 'not yours', 'the symlink target is untouched');
    assert.equal(fs.lstatSync(dest).isSymbolicLink(), false);
    assert.equal(fs.statSync(dest).mode & 0o777, 0o600);
    assert.equal(fileSha256(dest), fx.sha);
    assert.equal(fs.existsSync(`${dest}.part`), false);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('P3 (e): approve refuses while make-video holds render.lock in that folder (a dangling lock link too)', () => {
  const fx = snapshotFixture();
  try {
    const lock = path.join(fx.renders, 'render.lock');
    fs.writeFileSync(lock, JSON.stringify({ pid: 1, startedAt: '2026-12-09T09:59:00Z' }));
    assert.throws(() => approve({ ...fx.args, watched: fx.copy('watched.mp4') }), /a render is running .*render\.lock/);
    fs.rmSync(lock);
    fs.symlinkSync(path.join(fx.dir, 'gone'), lock);
    assert.throws(() => approve({ ...fx.args, watched: fx.copy('watched.mp4') }), /a render is running/);
    fs.rmSync(lock);
    assert.equal(fs.existsSync(path.join(fx.root, 'marketing/video/approvals.json')) && Object.keys(JSON.parse(fs.readFileSync(path.join(fx.root, 'marketing/video/approvals.json'), 'utf8'))).length, 0, 'nothing approved while locked');
    assert.doesNotThrow(() => approve({ ...fx.args, watched: fx.copy('watched.mp4') }));
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('P3 (c): the voice text refuses any non-Arabic letter or any number, not only ASCII', () => {
  const policy = loadPolicy(repoFixture(SCRATCH).root);
  const speech = say => { const s = clone(ONE); s.lines[0].say = say; return scriptProblems(s, { policy, quotes: false }); };
  for (const [say, re] of [['قهوة café', /non-Arabic script/], ['اسم Bona', /Latin letters/], ['كلمة привет', /non-Arabic script/], ['नमस्ते', /non-Arabic script/],
    ['الرقم ३', /has a digit/], ['الرقم ١٢', /has a digit/], ['نصف ½', /has a digit/], ['الرقم 7', /has a digit/]])
    assert.ok(speech(say).some(p => re.test(p)), `${say}: ${speech(say).join(' | ')}`);
  // Arabic with diacritics, tatweel and Arabic punctuation is fine.
  assert.deepEqual(speech('عقـــارٌ جميلٌ، أليس كذلك؟'), []);
  assert.deepEqual(scriptProblems(ONE, { policy, quotes: false }), []);
});

test('P3 (d): a hashtag may carry a year (#جدة2026); prices, ids and the FAL number are still refused', () => {
  const policy = loadPolicy(repoFixture(SCRATCH).root);
  const tags = hashtags => { const s = clone(ONE); s.caption.hashtags = hashtags; return scriptProblems(s, { policy, quotes: false }).filter(p => /^hashtag /.test(p)); };
  assert.deepEqual(tags(['#جدة2026', '#رؤية2030', '#بونا']), []);
  for (const bad of ['#جدة2500', '#2500', '#جدة20261', '#2026k', '#500k', '#1100313556', '#BONA-015', '#سعر_ممتاز'])
    assert.equal(tags([bad]).length, 1, bad);
});

test('PR #119 runbook: step 1 treats the last line as complete only when it is an object with a string status', () => {
  const doc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../docs/browser-publishing.md'), 'utf8');
  const m = /```bash\n(   if \[ -n "\$\(tail -c1 "\$L"\)" \]; then\n[\s\S]*?)   ```/.exec(doc);
  assert.ok(m, 'the step-1 snippet is in docs/browser-publishing.md');
  const snippet = m[1].replace(/^ {3}/gm, '');
  assert.match(snippet, /typeof r\.status==="string"/);
  const dir = path.join(SCRATCH, 'runbook', 'tiktok');
  fs.mkdirSync(dir, { recursive: true });
  const L = path.join(dir, 'published.jsonl');
  const good = JSON.stringify({ channel: 'tiktok', date: '2026-12-10', id: 'bona-tiktok-2026-12-10', status: 'intent', at: '2026-12-10T18:46:00Z' });
  const run = tail => {
    fs.writeFileSync(L, `${good}\n${tail}`);
    const r = spawnSync('bash', ['-c', snippet], { encoding: 'utf8', env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, L } });
    assert.equal(r.status, 0, r.stderr);
    return readLedgerStrict(L); // throws on a malformed middle line
  };
  // A complete record whose newline is missing: only the newline is added.
  const done = JSON.stringify({ channel: 'tiktok', date: '2026-12-10', id: 'bona-tiktok-2026-12-10', status: 'uncertain', at: '2026-12-10T18:52:00Z' });
  let r = run(done);
  assert.deepEqual(r.rows.map(x => x.status), ['intent', 'uncertain']);
  assert.equal(r.truncated, false);
  // Valid JSON that is not a record (no string status) and a torn tail both get the repair marker.
  for (const tail of ['{"channel":"tiktok"}', '{"status":1}', 'null', '[]', '"x"', '{"channel":"tiktok","sta']) {
    r = run(tail);
    assert.equal(r.truncated, false, tail);
    assert.equal(r.rows.at(-1).reason, REPAIR_REASON, tail);
    assert.equal(r.rows.at(-1).status, 'uncertain', tail);
  }
});
