// Voiced Arabic videos, PR-2: script lint, sources, timeline, ElevenLabs request, approval record
// and the eligibility check. Fixtures and fixed dates only: nothing here reads
// src/data/listings.json or touches the network. The ffmpeg smoke test is skipped without ffmpeg.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO_ROOT } from '../social/lib/fonts.mjs';
import { FFMPEG, FFPROBE } from '../social/lib/util.mjs';
import {
  captionSha256, composeCaption, sha256, loadPolicy, loadScript, policyProblems, quoteProblems, scriptProblems, scriptSha256, spokenText, stripComments, timeline,
} from '../social/lib/video-script.mjs';
import {
  MAX_AUDIO_BYTES, assertAllowed, elevenLabsEngine, loadApiKey, makeEngine, parseKeyFile, readCapped, redact,
} from '../social/lib/tts.mjs';
import { approvalRecordProblems, buildApproval, fileSha256, loadApprovals, snapshotDirName, videoEligibility } from '../social/lib/video-approval.mjs';
import { approve } from '../social/approve-video.mjs';
import { PALETTE, backdrop, isolateRuns } from '../social/lib/video-cards.mjs';
import { renderVideo, probe, assertNotRam } from '../social/make-video.mjs';
import { site } from '../social/lib/listing.mjs';

// Scratch space lives under the home directory: /tmp is RAM on the dev PC.
const SCRATCH = path.join(os.homedir(), '.cache', 'bona-video-test');
fs.mkdirSync(SCRATCH, { recursive: true });
const policy = loadPolicy();
const SCRIPT_A = path.join(REPO_ROOT, 'marketing/video/scripts/v-buyer-broker-licence.json');
const SCRIPT_B = path.join(REPO_ROOT, 'marketing/video/scripts/v-district-north-obhur.json');
const A = loadScript(SCRIPT_A);
const clone = (x) => JSON.parse(JSON.stringify(x));
const problems = (s) => scriptProblems(s, { policy, quotes: false });
const has = (list, re) => list.some((p) => re.test(p));
const NOW = new Date('2026-12-09T10:00:00Z');

// ---------- policy and committed files ----------
test('policy: ElevenLabs only, mon/wed/sat, 90 days, broker phrase matches site.json', () => {
  assert.deepEqual(policy.tts.allowed, ['elevenlabs']);
  assert.deepEqual(policy.days, ['mon', 'wed', 'sat']);
  assert.equal(policy.validDays, 90);
  assert.deepEqual(policy.kinds, ['district-guide', 'buyer-answer', 'listing-ad']);
  assert.deepEqual(policy.autoPublish, ['facebook', 'tiktok', 'instagram']); // ON again since 20 Dec 2026 (owner: "OK, post it" on the cinematic-tour ad BONA-W012); Instagram since PR-3b (21 Dec 2026); OFF = a reviewed PR
  assert.equal(policy.adTts.voiceId, 'KfYUTAF49N2CPU3iKuMi'); // listing ads: Abdulrahman (owner 20 Dec 2026); other videos keep tts
  assert.deepEqual(policyProblems(policy, site), []);
  assert.equal(policy.disclosure.ar, 'التعليق الصوتي مُولَّد آلياً.');
  assert.equal(policy.disclosure.en, 'AI-generated voice-over.');
  assert.equal(policy.brokerPhrase.ar, 'عبر وسيطها المرخّص عبدالعزيز زيدان (رخصة فال 1100313556)');
  assert.equal(policy.brokerPhrase.en, 'through its licensed broker Abdulaziz Zaidan (FAL 1100313556)');
});

test('policy check names a broker phrase that lost the FAL number or the name', () => {
  const bad = clone(policy);
  bad.brokerPhrase.en = 'through its licensed broker';
  assert.equal(policyProblems(bad, site).length, 2);
});

test('the committed approvals register is well formed ({} is fine; a real approval must be complete)', () => {
  const reg = loadApprovals();
  assert.ok(reg && typeof reg === 'object' && !Array.isArray(reg));
  for (const [id, rec] of Object.entries(reg)) assert.deepEqual(approvalRecordProblems(id, rec), [], id);
  // A video's script is marketing/video/scripts/<id>.json; a listing ad's is marketing/video/ads/<listingId>.json.
  const scriptOf = (id, rec) => rec.kind === 'listing-ad' ? path.join(REPO_ROOT, 'marketing/video/ads', `${rec.listingId}.json`) : path.join(REPO_ROOT, 'marketing/video/scripts', `${id}.json`);
  assert.deepEqual(Object.entries(reg).filter(([id, rec]) => !fs.existsSync(scriptOf(id, rec))).map(([id]) => id), []);
  // the checker itself: {} passes, a hollow record does not
  assert.deepEqual(approvalRecordProblems('v-x', { status: 'pending' }).length > 3, true);
});

test('the two committed scripts lint clean and every quote is in its source', () => {
  for (const f of [SCRIPT_A, SCRIPT_B]) {
    const s = loadScript(f);
    assert.deepEqual(scriptProblems(s, { policy }), [], f);
    assert.deepEqual(quoteProblems(s), [], f);
    assert.equal(path.basename(f), `${s.id}.json`);
  }
});

test('committed scripts: the voice never speaks a digit, a URL, a Latin word or an id', () => {
  for (const f of [SCRIPT_A, SCRIPT_B]) {
    for (const l of loadScript(f).lines) {
      const say = spokenText(l);
      assert.doesNotMatch(say, /[0-9٠-٩]/, say);
      assert.doesNotMatch(say, /[A-Za-z]/, say);
    }
  }
  const four = A.lines[3];
  assert.match(four.ar, /rega\.gov\.sa/);
  assert.doesNotMatch(four.say, /rega|gov/);
  const five = A.lines[4];
  assert.match(five.ar, /1100313556/);
  assert.doesNotMatch(five.say, /1100313556/);
  assert.match(five.say, /عبدالعزيز زيدان/);
});

test('committed scripts show no property: no id, price, area or per-ad licence talk', () => {
  for (const f of [SCRIPT_A, SCRIPT_B]) {
    const all = JSON.stringify(loadScript(f));
    assert.doesNotMatch(all, /BONA-|SAR|ريال|متر مربع|m²|properties\//);
  }
});

// ---------- lint ----------
test('lint refuses a licence claim for Bona itself', () => {
  for (const claim of ['تحمل رخصة بونا من الهيئة', 'ترخيص بونا ساري', 'بونا مرخّصة رسمياً', "Bona's licence is valid", 'Bona holds a licence', 'Bona is a licensed agency']) {
    const s = clone(A);
    s.lines[0].ar = claim;
    s.lines[0].en = claim;
    assert.ok(has(problems(s), /claims Bona holds a licence/), `${claim} -> ${problems(s).join(' | ')}`);
  }
  const s = clone(A);
  s.lines[1].ar = 'رخصة بونا هي فال';
  assert.ok(has(problems(s), /claims Bona holds a licence/));
  const e = clone(A);
  e.lines[1].en = "Bona's licence number is FAL";
  assert.ok(has(problems(e), /claims Bona holds a licence/));
});

test('lint refuses the FAL number without the broker name', () => {
  const s = clone(A);
  s.caption.ar = 'رقم فال 1100313556';
  assert.ok(has(problems(s), /FAL number without the broker/));
  const ok = clone(A);
  ok.caption.ar = 'عبدالعزيز زيدان فال 1100313556';
  assert.ok(!has(problems(ok), /FAL number without the broker/));
});

test('lint refuses brackets in on-screen Arabic (Pango flips a bracket that opens a wrapped line)', () => {
  const s = clone(A);
  const i = s.lines.findIndex((l) => /1100313556/.test(l.ar));
  assert.ok(i >= 0, 'script A shows the FAL number on screen');
  assert.ok(!/[()\[\]]/.test(s.lines[i].ar), 'the committed line uses no brackets');
  s.lines[i].ar = 'وبونا تعمل عبر وسيطها المرخّص عبدالعزيز زيدان (رخصة فال 1100313556).';
  assert.ok(has(problems(s), new RegExp(`line ${i + 1}: brackets in on-screen Arabic`)));
  const t = clone(A);
  t.title.ar = 'كيف تتحقق (من الرخصة)؟';
  assert.ok(has(problems(t), /title ar: brackets/));
  const ok = clone(A);
  ok.lines[0].en = 'An English gloss (brackets are fine here).';
  assert.ok(!has(problems(ok), /brackets/));
});

test('lint refuses the licence placeholder and the free-valuation phrase', () => {
  const s = clone(A);
  s.lines[0].ar = 'رقم الترخيص {{AD_LICENCE}}';
  assert.ok(has(problems(s), /placeholder|AD_LICENCE/));
  const t = clone(A);
  t.caption.ar = 'احصل على تقييم مجاني';
  assert.ok(has(problems(t), /caption ar: .*forbidden|Valuers/));
});

test('district and buyer videos refuse ids, prices, areas and per-ad licence explanations', () => {
  const cases = [
    ['شاهد BONA-015 الآن', /names a listing/],
    ['شقة في الزهراء بسعر مناسب', /price or currency/],
    ['بمبلغ 2000000 ريال', /price or currency/],
    ['مساحتها 200 متر مربع', /floor-area/],
    ['كل إعلان يحتاج ترخيص الإعلان الخاص به', /per-advert licences/],
    ['every advert needs its own advertising licence', /per-advert licences/],
  ];
  for (const [txt, re] of cases) {
    const s = clone(A);
    s.lines[2].ar = txt; s.lines[2].say = 'نص بلا أرقام';
    s.lines[2].sources = [{ ref: 'src/data/faq.json#licence', quote: 'x' }];
    assert.ok(has(problems(s), re), `${txt} -> ${problems(s).join(' | ')}`);
  }
});

test('lint requires a source on a line with a digit, a URL or an authority name', () => {
  const s = clone(A);
  s.lines[3].sources = [];
  assert.ok(has(problems(s), /line 4: has a digit, a URL or an authority name and needs a source/));
  const t = clone(A);
  t.lines[0].ar = 'اسأل الهيئة العامة للعقار';
  t.lines[0].sources = [];
  assert.ok(has(problems(t), /line 1: .*needs a source/));
  const c = clone(A);
  c.caption.sources = [];
  assert.ok(has(problems(c), /caption: .*needs sources/));
});

test('lint refuses a digit, a URL or a Latin word in the voice text', () => {
  for (const [say, re] of [['الرقم 1100313556', /digit/], ['موقع rega.gov.sa', /URL|Latin/], ['اسم Bona', /Latin/]]) {
    const s = clone(A);
    s.lines[4].say = say;
    assert.ok(has(problems(s), re), say);
  }
  const noSay = clone(A);
  delete noSay.lines[3].say;
  assert.ok(has(problems(noSay), /line 4: the voice text has/), 'no "say" means the on-screen text is spoken');
});

test('lint refuses a walkthrough clearly, and a listingId on the supported kinds', () => {
  const w = clone(A);
  w.kind = 'walkthrough'; w.listingId = 'BONA-015';
  const p = problems(w);
  assert.equal(p.length, 1);
  assert.match(p[0], /"walkthrough" is not supported yet/);
  const l = clone(A);
  l.listingId = 'BONA-015';
  assert.ok(has(problems(l), /listingId must be null/));
  const k = clone(A);
  k.kind = 'market-update';
  assert.ok(has(problems(k), /kind must be one of/));
});

test('lint refuses an engine the policy does not allow, and a script with no hashtags', () => {
  for (const engine of ['azure', 'edge-tts', 'piper', 'fal']) {
    const s = clone(A);
    s.voice.engine = engine;
    assert.ok(has(problems(s), /is not allowed/), engine);
  }
  const h = clone(A);
  h.caption.hashtags = [];
  assert.ok(has(problems(h), /hashtags/));
});

// ---------- sources ----------
function sourceRoot() {
  const root = fs.mkdtempSync(path.join(SCRATCH, 'bona-video-src-'));
  for (const f of ['src/data/faq.json', 'src/data/journal.json', 'src/data/site.json', 'scripts/social/lib/editorial.mjs', 'scripts/social/make-approval-packages.mjs', 'marketing/video/policy.json']) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, f), path.join(root, f));
  }
  fs.mkdirSync(path.join(root, 'marketing/video/scripts'), { recursive: true });
  for (const f of [SCRIPT_A, SCRIPT_B]) fs.copyFileSync(f, path.join(root, 'marketing/video/scripts', path.basename(f)));
  return root;
}

test('changing a cited quote in a temporary source invalidates the video', () => {
  const root = sourceRoot();
  try {
    assert.deepEqual(quoteProblems(A, root), []);
    const faq = path.join(root, 'src/data/faq.json');
    fs.writeFileSync(faq, fs.readFileSync(faq, 'utf8').replaceAll('سجل الهيئة العامة للعقار', 'سجل الهيئة'));
    const q = quoteProblems(A, root);
    assert.ok(q.some((x) => /faq\.json#licence/.test(x)), q.join('|'));
    // a .mjs block: edit the cited editorial item
    const ed = path.join(root, 'scripts/social/lib/editorial.mjs');
    fs.writeFileSync(ed, fs.readFileSync(ed, 'utf8').replace('اسأل عن رقم فال', 'اسأل عن الرقم'));
    assert.ok(quoteProblems(A, root).some((x) => /edu-broker-licence/.test(x)));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a quote must sit inside the cited item, not just anywhere in the file', () => {
  const root = sourceRoot();
  try {
    const s = clone(A);
    // a phrase that exists in the FAQ, but in the "contact" item, cited as "licence"
    s.lines[5].sources = [{ ref: 'src/data/faq.json#licence', quote: 'واتساب أسرع وسيلة' }];
    assert.ok(quoteProblems(s, root).length === 1);
    s.lines[5].sources = [{ ref: 'src/data/faq.json#nope', quote: 'x' }];
    assert.match(quoteProblems(s, root)[0], /source item missing/);
    s.lines[5].sources = [{ ref: '../outside.json#a', quote: 'x' }];
    assert.match(quoteProblems(s, root)[0], /outside the repository/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ---------- caption ----------
test('caption: script words, then the broker line, then the AI-voice line last', () => {
  for (const f of [SCRIPT_A, SCRIPT_B]) {
    const c = composeCaption(loadScript(f), policy);
    assert.ok(c.ar.endsWith('التعليق الصوتي مُولَّد آلياً.'));
    assert.ok(c.en.endsWith('AI-generated voice-over.'));
    assert.match(c.ar, /تعمل بونا عبر وسيطها المرخّص عبدالعزيز زيدان \(رخصة فال 1100313556\)\./);
    assert.match(c.en, /Bona works through its licensed broker Abdulaziz Zaidan \(FAL 1100313556\)\./);
    assert.ok(c.hashtags.length >= 3);
  }
  assert.ok(composeCaption(SCRIPT_B_OBJ(), policy).hashtags.includes('#أبحر_الشمالية'));
});
function SCRIPT_B_OBJ() { return loadScript(SCRIPT_B); }

// ---------- timeline ----------
test('timeline: caption windows equal the line windows; lead, gaps and end card are exact', () => {
  const tl = timeline([3, 4, 3.5, 4, 3, 2.5]);
  assert.deepEqual(tl.lines[0], { index: 1, start: 0.3, end: 3.3 });
  assert.deepEqual(tl.lines[1], { index: 2, start: 3.55, end: 7.55 });
  assert.equal(tl.voiceEnd, 0.3 + 20 + 5 * 0.25);
  assert.equal(tl.endCardStart, tl.voiceEnd);
  assert.equal(tl.total, tl.voiceEnd + 2.5);
  for (let i = 1; i < tl.lines.length; i++) assert.equal(Math.round((tl.lines[i].start - tl.lines[i - 1].end) * 100) / 100, 0.25);
});

test('timeline refuses 14.9 s and 30.1 s, accepts 15.0 s and 30.0 s, and names the line to shorten', () => {
  const sixSecs = (total) => { const sum = total - 0.3 - 5 * 0.25 - 2.5; return [sum - 5 * 1, 1, 1, 1, 1, 1].map((x) => x); };
  assert.throws(() => timeline(sixSecs(14.9)), /under 15 s/);
  assert.throws(() => timeline(sixSecs(30.1)), /over 30 s: shorten line 1/);
  assert.equal(timeline(sixSecs(15)).total, 15);
  assert.equal(timeline(sixSecs(30)).total, 30);
  assert.throws(() => timeline([4, 4, 20, 4]), /shorten line 3/);
  assert.throws(() => timeline([]), /positive duration/);
});

// ---------- ElevenLabs ----------
// A made-up key for the fake-fetch tests, built at run time so no credential-shaped literal sits in
// this public repo (a `sk_test_...` literal here was flagged as a Stripe token: ATO-127 / ATO-130).
// It keeps the `sk_` prefix the redactor looks for and uses no `_test_`/`_live_` segment.
const KEY = `sk_${'fake'.repeat(8)}`;
const fakeMp3 = Buffer.alloc(400, 1);

test('ElevenLabs request: URL, voice id, model id, key header and a JSON body (fake fetch, no network)', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, arrayBuffer: async () => fakeMp3 }; };
  const dir = fs.mkdtempSync(path.join(SCRATCH, 'bona-tts-'));
  try {
    const converted = [];
    const eng = elevenLabsEngine({ voiceId: A.voice.voiceId, model: A.voice.model, apiKey: KEY, fetchImpl, convert: (mp3, wav) => { converted.push([mp3, wav]); fs.writeFileSync(wav, 'wav'); } });
    const r = await eng.synth('مرحباً بكم', path.join(dir, 'a.wav'));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.elevenlabs.io/v1/text-to-speech/MI88rOZjXbH22N8KHXUo?output_format=mp3_44100_128');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers['xi-api-key'], KEY);
    assert.match(calls[0].init.headers['content-type'], /json/);
    assert.deepEqual(JSON.parse(calls[0].init.body), { text: 'مرحباً بكم', model_id: 'eleven_multilingual_v2' });
    assert.deepEqual(r, { characters: 10 });
    assert.equal(fs.existsSync(path.join(dir, 'a.wav')), true);
    assert.equal(converted[0][0].endsWith('.mp3'), true);
    assert.equal(fs.existsSync(converted[0][0]), false, 'the mp3 intermediate is removed');
    assert.equal(JSON.stringify(r).includes(KEY), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ElevenLabs errors never carry the key, even when the API echoes it', async () => {
  const echo = async () => ({ ok: false, status: 401, text: async () => `bad key ${KEY}` });
  const eng = elevenLabsEngine({ voiceId: 'v', model: 'm', apiKey: KEY, fetchImpl: echo, convert() {} });
  await assert.rejects(eng.synth('x', path.join(SCRATCH, 'never.wav')), (e) => { assert.match(e.message, /HTTP 401/); assert.equal(e.message.includes(KEY), false); return true; });
  const boom = async () => { throw new Error(`socket closed for ${KEY}`); };
  const eng2 = elevenLabsEngine({ voiceId: 'v', model: 'm', apiKey: KEY, fetchImpl: boom, convert() {} });
  await assert.rejects(eng2.synth('x', path.join(SCRATCH, 'never.wav')), (e) => { assert.equal(e.message.includes(KEY), false); return true; });
  assert.equal(redact(`a ${KEY} b`, KEY).includes(KEY), false);
});

test('a disallowed TTS engine throws; the allowed one needs a key', () => {
  for (const name of ['azure', 'edge-tts', 'piper', 'fal']) {
    assert.throws(() => assertAllowed(policy, name), /not allowed/);
    assert.throws(() => makeEngine({ policy, voice: { ...A.voice, engine: name }, env: { ELEVENLABS_API_KEY: KEY } }), /not allowed/);
  }
  assert.doesNotThrow(() => assertAllowed(policy, 'elevenlabs'));
  assert.throws(() => makeEngine({ policy, voice: A.voice, env: {}, keyFile: '/nonexistent/key.env' }), (e) => /no ElevenLabs key/.test(e.message) && !e.message.includes(KEY));
  const fake = { name: 'fake', synth: async () => ({}) };
  assert.equal(makeEngine({ policy, voice: A.voice, engine: fake }), fake);
  assert.throws(() => makeEngine({ policy, voice: { ...A.voice, engine: 'azure' }, engine: fake }), /not allowed/, 'an injected engine still has to be allowed');
});

test('key loading: env first, then a key file; comments and quotes are handled', () => {
  assert.match(KEY, /^sk_[A-Za-z0-9]{8,}$/, 'the fixture is shaped like a key, so the redactor tests mean something');
  assert.doesNotMatch(KEY, /^(?:sk|rk)_(?:test|live|prod)_/i, 'but not like a real Stripe token, which secret scanners flag');
  assert.equal(parseKeyFile(`# note\nELEVENLABS_API_KEY="${KEY}"\n`), KEY);
  assert.equal(parseKeyFile(`export ELEVENLABS_API_KEY=${KEY}\r\n`), KEY);
  assert.equal(parseKeyFile('OTHER=1\n'), null);
  assert.equal(loadApiKey({ env: { ELEVENLABS_API_KEY: ` ${KEY} ` }, readFile: () => { throw new Error('unused'); } }), KEY);
  assert.equal(loadApiKey({ env: {}, keyFile: '/k', readFile: (f) => { assert.equal(f, '/k'); return `ELEVENLABS_API_KEY=${KEY}`; } }), KEY);
  assert.throws(() => loadApiKey({ env: {}, keyFile: '/k', readFile: () => 'nothing here' }), /no ELEVENLABS_API_KEY line/);
});

// ---------- pictures ----------
test('backdrop moved to lib/video-cards.mjs keeps its palette and size', () => {
  assert.equal(PALETTE.north.bg, '#0f1214');
  assert.equal(PALETTE.north.accent, '#c8a96a');
  const svg = backdrop(1080, 1920, PALETTE.north).toString();
  assert.match(svg, /width="1080" height="1920"/);
});

test('isolateRuns keeps Latin and numbers in order and the parenthetical whole', () => {
  const s = isolateRuns('موقع rega.gov.sa (رخصة فال 1100313556)');
  assert.match(s, /⁦rega\.gov\.sa⁩/);
  assert.match(s, /⁧\(رخصة فال ⁦1100313556⁩\)⁩/);
  // Sentence punctuation stays outside the isolate (it belongs to the Arabic line).
  assert.equal(isolateRuns('رخصة فال 1100313556.'), 'رخصة فال \u20661100313556\u2069.');
  assert.equal(isolateRuns('للعقار: rega.gov.sa.'), 'للعقار: \u2066rega.gov.sa\u2069.');
  assert.equal(isolateRuns('رقم 7'), 'رقم \u20667\u2069');
});

// ---------- approval record and eligibility ----------
function approvalFixture({ now = NOW, mutate = null, script = A } = {}) {
  const root = sourceRoot();
  const approvedDir = path.join(root, 'approved');
  const renders = path.join(root, 'renders', script.id);
  fs.mkdirSync(renders, { recursive: true });
  fs.writeFileSync(path.join(renders, 'video.mp4'), Buffer.from('fixture mp4 bytes'));
  const caption = composeCaption(script, policy);
  const render = {
    id: script.id, kind: script.kind, renderedAt: '2026-12-09T09:00:00.000Z',
    script: { path: `marketing/video/scripts/${script.id}.json`, sha256: scriptSha256(script) },
    caption: { sha256: captionSha256(caption), ...caption },
    tts: { engine: 'elevenlabs', voiceName: 'Ali', voiceId: script.voice.voiceId, model: script.voice.model },
    audio: { sha256: 'a'.repeat(64) }, background: { sha256: ['b'.repeat(64)] },
    video: { file: 'video.mp4', sha256: fileSha256(path.join(renders, 'video.mp4')), bytes: 17, durationSec: 23.2 },
  };
  render.transcriptSha256 = sha256(TRANSCRIPT);
  if (mutate) mutate(render);
  const snapshotDir = makeSnapshot(renders, render, Buffer.from('fixture mp4 bytes'));
  fs.writeFileSync(path.join(renders, 'render.json'), JSON.stringify(render));
  return { root, approvedDir, renders, renderFile: path.join(renders, 'render.json'), render, now, snapshotDir };
}
const TRANSCRIPT = 'fixture transcript\n';
/** A review snapshot like make-video writes: video.mp4 + render.json in <sha12>-<manifest8>/. */
function makeSnapshot(renders, render, mp4Bytes) {
  const text = `${JSON.stringify(render, null, 2)}\n`;
  const dir = path.join(renders, 'snapshots', snapshotDirName(render.video.sha256, text));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'video.mp4'), mp4Bytes);
  fs.writeFileSync(path.join(dir, 'render.json'), text);
  fs.writeFileSync(path.join(dir, 'transcript.md'), TRANSCRIPT);
  return dir;
}
const approveFx = (fx, extra = {}) => approve({ render: fx.renderFile, snapshot: fx.snapshotDir, mp4Sha256: fx.render.video.sha256, reviewer: 'Owner (watched and listened)', root: fx.root, approvedDir: fx.approvedDir, now: fx.now.toISOString(), ...extra });

test('approve-video: writes the record, copies the MP4 by hash (mode 600), keeps approvals sorted', () => {
  const fx = approvalFixture();
  try {
    const r = approveFx(fx);
    const file = JSON.parse(fs.readFileSync(path.join(fx.root, 'marketing/video/approvals.json'), 'utf8'));
    const a = file[A.id];
    assert.equal(a.status, 'approved');
    assert.equal(a.reviewer, 'Owner (watched and listened)');
    assert.equal(a.reviewedAt, NOW.toISOString());
    assert.equal(a.validDays, 90);
    assert.deepEqual(a.channels, ['instagram', 'facebook', 'tiktok']);
    assert.equal(a.scriptSha256, fx.render.script.sha256);
    assert.equal(a.captionSha256, fx.render.caption.sha256);
    assert.equal(a.audioSha256, 'a'.repeat(64));
    assert.deepEqual(a.tts, { engine: 'elevenlabs', voice: 'Ali', voiceId: 'MI88rOZjXbH22N8KHXUo', model: 'eleven_multilingual_v2' });
    assert.equal(a.property, null);
    assert.equal(a.listingId, null);
    assert.equal(r.approvedFile, path.join(fx.approvedDir, `${a.mp4Sha256}.mp4`));
    assert.equal(fs.statSync(r.approvedFile).mode & 0o777, 0o600);
    assert.equal(fileSha256(r.approvedFile), a.mp4Sha256);
    assert.equal(videoEligibility(A.id, { root: fx.root, now: NOW, approvedDir: fx.approvedDir }).ok, true);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('approve-video refuses: no reviewer, a tampered snapshot, changed script, a second approval, unknown channel', () => {
  const fx = approvalFixture();
  try {
    assert.throws(() => approveFx(fx, { reviewer: '  ' }), /reviewer is required/);
    assert.throws(() => approveFx(fx, { channels: ['youtube'] }), /channel not in policy/);
    fs.appendFileSync(path.join(fx.snapshotDir, 'video.mp4'), 'x');
    assert.throws(() => approveFx(fx), /does not match its own name|no snapshot of that video/);
    fs.writeFileSync(path.join(fx.snapshotDir, 'video.mp4'), Buffer.from('fixture mp4 bytes'));
    const sf = path.join(fx.root, 'marketing/video/scripts', `${A.id}.json`);
    const edited = clone(A); edited.title.en = 'Changed';
    fs.writeFileSync(sf, JSON.stringify(edited));
    assert.throws(() => approveFx(fx), /script changed after this render/);
    fs.writeFileSync(sf, JSON.stringify(A));
    approveFx(fx);
    assert.throws(() => approveFx(fx), /already has an approval/);
    assert.doesNotThrow(() => approveFx(fx, { replace: true }));
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('videoEligibility names the reason: not approved, script, caption, quote, MP4, expiry', () => {
  const fx = approvalFixture();
  try {
    const opts = { root: fx.root, now: NOW, approvedDir: fx.approvedDir };
    const codes = (o = opts) => videoEligibility(A.id, o).reasons.map((r) => r.code);
    assert.deepEqual(codes(), ['not_approved']);
    const r = approveFx(fx);
    assert.deepEqual(videoEligibility(A.id, opts).reasons, []);

    // expiry: 90 days
    assert.deepEqual(codes({ ...opts, now: new Date('2027-03-08T09:59:59Z') }), []);
    assert.deepEqual(codes({ ...opts, now: new Date('2027-03-09T10:00:01Z') }), ['approval_expired']);

    // MP4 bytes
    fs.appendFileSync(r.approvedFile, 'x');
    assert.deepEqual(codes(), ['mp4_changed']);
    fs.rmSync(r.approvedFile);
    assert.deepEqual(codes(), ['mp4_missing']);
    fs.writeFileSync(r.approvedFile, Buffer.from('fixture mp4 bytes'));
    assert.deepEqual(codes(), []);

    // caption changed through the policy's disclosure line
    const pf = path.join(fx.root, 'marketing/video/policy.json');
    const pol = JSON.parse(fs.readFileSync(pf, 'utf8'));
    fs.writeFileSync(pf, JSON.stringify({ ...pol, disclosure: { ar: 'صوت آلي.', en: pol.disclosure.en } }));
    assert.deepEqual(codes(), ['caption_changed']);
    fs.writeFileSync(pf, JSON.stringify(pol));

    // a cited quote disappears from its source
    const faq = path.join(fx.root, 'src/data/faq.json');
    const original = fs.readFileSync(faq, 'utf8');
    fs.writeFileSync(faq, original.replaceAll('سجل الهيئة العامة للعقار', 'سجل الهيئة'));
    assert.deepEqual(codes(), ['quote_missing']);
    fs.writeFileSync(faq, original);

    // the script itself changes (still lint-clean): its hash no longer matches
    const sf = path.join(fx.root, 'marketing/video/scripts', `${A.id}.json`);
    const edited = clone(A); edited.title.en = 'How to check a broker licence';
    fs.writeFileSync(sf, JSON.stringify(edited));
    assert.deepEqual(codes(), ['script_changed']);

    // a script that no longer lints
    edited.lines[0].ar = 'رخصة بونا';
    fs.writeFileSync(sf, JSON.stringify(edited));
    assert.ok(codes().includes('script_invalid'));
    fs.rmSync(sf);
    assert.deepEqual(codes(), ['script_missing']);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('buildApproval needs a reviewer and policy channels only', () => {
  const fx = approvalFixture();
  try {
    assert.throws(() => buildApproval({ render: fx.render, reviewer: '', now: NOW, policy }), /reviewer/);
    const a = buildApproval({ render: fx.render, reviewer: 'x', now: NOW, channels: ['facebook'], policy });
    assert.deepEqual(a.channels, ['facebook']);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

// ---------- smoke: a real render with a fake voice (skipped without ffmpeg) ----------
const haveFfmpeg = spawnSync(FFMPEG, ['-version']).status === 0 && spawnSync(FFPROBE, ['-version']).status === 0;

function silentWav(seconds, sr = 24000) {
  const n = Math.round(sr * seconds);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 25) * 2500), 44 + i * 2); // a quiet tone, not silence: loudnorm needs signal
  return b;
}

test('smoke: render script A with a fake voice; h264 1080x1920 30 fps, aac 48 kHz, 15-30 s, no key anywhere', { skip: haveFfmpeg ? false : 'ffmpeg not installed' }, async () => {
  // Outside /tmp (RAM on the dev PC); the package is ~2 MB.
  const out = fs.mkdtempSync(path.join(SCRATCH, 'smoke-'));
  const calls = [];
  const engine = { name: 'fake', async synth(text, wav) { calls.push(text); fs.writeFileSync(wav, silentWav([...text].length * 0.07)); return { characters: [...text].length }; } };
  try {
    const r = await renderVideo({ scriptFile: SCRIPT_A, outDir: out, engine, env: { ELEVENLABS_API_KEY: KEY }, now: NOW });
    assert.equal(calls.length, 6);
    assert.equal(calls[3], A.lines[3].say, 'the voice speaks "say", not the on-screen URL');
    assert.equal(calls.some((c) => /rega|1100313556/.test(c)), false);
    const info = probe(path.join(out, 'video.mp4'));
    const v = info.streams.find((s) => s.codec_type === 'video'), a = info.streams.find((s) => s.codec_type === 'audio');
    assert.equal(v.codec_name, 'h264');
    assert.equal(`${v.width}x${v.height}`, '1080x1920');
    assert.equal(v.r_frame_rate, '30/1');
    assert.equal(v.pix_fmt, 'yuv420p');
    assert.equal(a.codec_name, 'aac');
    assert.equal(Number(a.sample_rate), 48000);
    const d = Number(info.format.duration);
    assert.ok(d >= 15 && d <= 30, `duration ${d}`);
    assert.ok(Math.abs(d - r.timeline.total) < 0.15);
    for (const f of ['video.mp4', 'voice.wav', 'sheet.jpg', 'transcript.md', 'render.json']) assert.ok(fs.statSync(path.join(out, f)).size > 0, f);
    assert.equal(fs.existsSync(path.join(out, 'work')), false, 'intermediates are removed');
    const json = fs.readFileSync(path.join(out, 'render.json'), 'utf8');
    assert.equal(json.includes(KEY), false);
    assert.equal(r.video.sha256, fileSha256(path.join(out, 'video.mp4')));
    assert.ok(r.video.loudness.integratedLufs > -20 && r.video.loudness.integratedLufs < -12, `LUFS ${r.video.loudness.integratedLufs}`);
    assert.match(fs.readFileSync(path.join(out, 'transcript.md'), 'utf8'), /التعليق الصوتي مُولَّد آلياً\./);
    // a second render reuses every cached line: no new voice calls (no cost)
    calls.length = 0;
    await renderVideo({ scriptFile: SCRIPT_A, outDir: out, engine, now: NOW });
    assert.equal(calls.length, 0);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('a render that would be too long is refused before any picture work, naming the line', async () => {
  const dir = fs.mkdtempSync(path.join(SCRATCH, 'bona-video-long-'));
  const engine = { name: 'fake', async synth(text, wav) { fs.writeFileSync(wav, silentWav(6)); return {}; } };
  try {
    if (!haveFfmpeg) return; // needs ffprobe to measure the fake WAVs
    await assert.rejects(renderVideo({ scriptFile: SCRIPT_A, outDir: dir, engine, now: NOW }), /over 30 s: shorten line/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- round-1 review fixes (PR #123) ----------
test('approve-video binds to the PACKAGE the owner watched: the manifest comes from the snapshot, not the live render.json', () => {
  const fx = approvalFixture();
  try {
    assert.throws(() => approveFx(fx, { mp4Sha256: undefined }), /--watched <file> or --mp4-sha256 is required/);
    assert.throws(() => approveFx(fx, { mp4Sha256: 'abc' }), /--watched <file> or --mp4-sha256 is required/);
    assert.throws(() => approveFx(fx, { mp4Sha256: 'f'.repeat(64) }), /not the one you watched/);
    // a re-render replaced the live video AND the live manifest after the owner watched
    fs.writeFileSync(path.join(fx.renders, 'video.mp4'), Buffer.from('a rerendered video!'));
    const swapped = { ...fx.render, caption: { ...fx.render.caption, ar: 'new', sha256: 'd'.repeat(64) }, video: { ...fx.render.video, sha256: fileSha256(path.join(fx.renders, 'video.mp4')), bytes: 19 } };
    fs.writeFileSync(fx.renderFile, JSON.stringify(swapped));
    const r = approveFx(fx);   // the watched hash resolves to the ORIGINAL snapshot and its manifest
    assert.equal(r.approval.mp4Sha256, fx.render.video.sha256);
    assert.equal(r.approval.captionSha256, fx.render.caption.sha256);
    assert.equal(fileSha256(r.approvedFile), fx.render.video.sha256);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('approve-video refuses a snapshot whose manifest or video was edited after it was written', () => {
  const fx = approvalFixture();
  try {
    const mf = path.join(fx.snapshotDir, 'render.json');
    const bad = JSON.parse(fs.readFileSync(mf, 'utf8'));
    bad.caption.ar = `${bad.caption.ar} (edited)`;
    fs.writeFileSync(mf, JSON.stringify(bad, null, 2));
    assert.throws(() => approveFx(fx), /no snapshot of that video|does not match its own name/);
    assert.throws(() => approveFx(fx, { snapshot: fx.snapshotDir }), /does not match its own name/);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('approve-video refuses an approval time before the render time, and --now is not a CLI flag', () => {
  const fx = approvalFixture();
  try {
    assert.throws(() => approveFx(fx, { now: '2026-12-09T08:59:59Z' }), /earlier than the render time/);
    assert.doesNotThrow(() => approveFx(fx, { now: '2026-12-09T09:00:00Z', replace: true }));
    const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts/social/approve-video.mjs'), '--render', fx.renderFile, '--reviewer', 'x', '--mp4-sha256', 'a'.repeat(64), '--now', '2020-01-01T00:00:00Z'], { encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /unknown argument --now/);
    const r2 = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts/social/approve-video.mjs'), '--render', fx.renderFile, '--reviewer', 'x'], { encoding: 'utf8' });
    assert.match(r2.stderr, /mp4-sha256/);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('a real approval record passes the register check, a hollow one does not', () => {
  const fx = approvalFixture();
  try {
    const r = approveFx(fx);
    assert.deepEqual(approvalRecordProblems(A.id, r.approval), []);
    assert.ok(approvalRecordProblems(A.id, { ...r.approval, mp4Sha256: 'zz' }).some((x) => /mp4Sha256/.test(x)));
    assert.ok(approvalRecordProblems(A.id, { ...r.approval, status: 'pending' }).some((x) => /status/.test(x)));
    assert.ok(approvalRecordProblems(A.id, { ...r.approval, reviewer: '' }).some((x) => /reviewer/.test(x)));
    assert.ok(approvalRecordProblems('bad id', r.approval).some((x) => /id must look/.test(x)));
    assert.ok(approvalRecordProblems(A.id, null).length === 1);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('FAL claim lint: curly apostrophe, "بونا شركة مرخصة", with or without the shadda', () => {
  const claims = ['Bona’s licence is valid', 'Bona’s license', 'بونا شركة مرخّصة', 'بونا شركة مرخصة', 'بونا مرخّصة', 'بونا مرخصة', 'بونا مؤسسة عقارية مرخصة', 'رخصة بونا', 'Bona holds a licence'];
  for (const c of claims) {
    const s = clone(A); s.lines[1].ar = c; s.lines[1].en = c;
    assert.ok(has(problems(s), /claims Bona holds a licence/), c);
  }
  // the honest wording is not caught
  const ok = clone(A);
  assert.ok(!has(problems(ok), /claims Bona holds a licence/));
});

test('FAL number lint sees Arabic-Indic and Eastern Arabic-Indic digits too', () => {
  for (const n of ['١١٠٠٣١٣٥٥٦', '۱۱۰۰۳۱۳۵۵۶']) {
    const s = clone(A); s.caption.ar = `رقم فال ${n}`;
    assert.ok(has(problems(s), /FAL number without the broker/), n);
  }
});

test('the voice is pinned: policy carries it, lint refuses another voice or model, approval refuses a render made with one', () => {
  assert.equal(policy.tts.voiceId, 'MI88rOZjXbH22N8KHXUo');
  assert.equal(policy.tts.model, 'eleven_multilingual_v2');
  const v = clone(A); v.voice.voiceId = 'OTHERVOICE';
  assert.ok(has(problems(v), /voice\.voiceId must be the policy voice/));
  const m = clone(A); m.voice.model = 'eleven_turbo_v2_5';
  assert.ok(has(problems(m), /voice\.model must be the policy model/));
  const badPolicy = clone(policy); delete badPolicy.tts.voiceId;
  assert.ok(policyProblems(badPolicy, site).some((x) => /pinned voice/.test(x)));
  const other = approvalFixture({ mutate: (r) => { r.tts.model = 'eleven_turbo_v2_5'; } });
  try { assert.throws(() => approveFx(other), /different voice or model/); } finally { fs.rmSync(other.root, { recursive: true, force: true }); }
  const fx = approvalFixture();
  try {
    approveFx(fx);
    const reg = loadApprovals(fx.root);
    reg[A.id].tts.voiceId = 'OTHERVOICE';
    const e = videoEligibility(A.id, { approvals: reg, root: fx.root, now: NOW, approvedDir: fx.approvedDir });
    assert.ok(e.reasons.some((x) => x.code === 'voice_changed'));
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('eligibility checks the policy at run time and does not throw on a broken script file', () => {
  const fx = approvalFixture();
  try {
    approveFx(fx);
    const opts = { root: fx.root, now: NOW, approvedDir: fx.approvedDir };
    const pf = path.join(fx.root, 'marketing/video/policy.json');
    const pol = JSON.parse(fs.readFileSync(pf, 'utf8'));
    fs.writeFileSync(pf, JSON.stringify({ ...pol, brokerPhrase: { ar: pol.brokerPhrase.ar, en: 'through its licensed broker' } }));
    assert.ok(videoEligibility(A.id, opts).reasons.some((r) => r.code === 'policy_invalid'));
    fs.writeFileSync(pf, JSON.stringify(pol));
    fs.writeFileSync(path.join(fx.root, 'marketing/video/scripts', `${A.id}.json`), '{ not json');
    assert.ok(videoEligibility(A.id, opts).reasons.some((r) => r.code === 'script_invalid'));
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('.mjs dotted ref: parent first, then the child inside it', () => {
  const root = sourceRoot();
  try {
    const q = (s) => quoteProblems({ lines: [{ sources: [{ ref: 'scripts/social/lib/editorial.mjs#DISTRICT_NOTES.obhur', quote: 'الساحل شمال جدة' }] }] }, root).concat(s ?? []);
    assert.deepEqual(q(), []);
    const ed = path.join(root, 'scripts/social/lib/editorial.mjs');
    const original = fs.readFileSync(ed, 'utf8');
    // parent renamed: the child still exists in the file, but not under DISTRICT_NOTES
    fs.writeFileSync(ed, original.replace('export const DISTRICT_NOTES = {', 'export const AREA_NOTES = {'));
    assert.ok(q().some((x) => /source item missing/.test(x)));
    // child moved to another object that follows the parent
    const moved = original.replace(/\n  obhur: \{[^}]*\},/, '').replace(/\n};\n\nexport const (\w+)/, (m) => `\n};\n\nexport const OTHER_NOTES = {\n  obhur: { ar: 'الساحل شمال جدة', en: 'x' },\n};\n\nexport const ${m.split('export const ')[1]}`);
    assert.notEqual(moved, original);
    fs.writeFileSync(ed, moved);
    assert.ok(q().length > 0, 'a child that moved to another object is not found under the parent');
    fs.writeFileSync(ed, original);
    assert.deepEqual(q(), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('ElevenLabs reads are bounded: a 20 MB cap on audio, a 64 KB cap on error text', async () => {
  const stream = (chunks, size) => ({ ok: true, status: 200, headers: { get: () => null }, body: new ReadableStream({ pull(c) { if (!chunks.n--) c.close(); else c.enqueue(new Uint8Array(size)); } }) });
  await assert.rejects(readCapped(stream({ n: 25 }, 1024 * 1024), MAX_AUDIO_BYTES), /over the 20971520 byte limit/);
  assert.equal((await readCapped(stream({ n: 3 }, 1024), MAX_AUDIO_BYTES)).length, 3072);
  await assert.rejects(readCapped({ headers: { get: () => String(MAX_AUDIO_BYTES + 1) } }, MAX_AUDIO_BYTES), /byte limit/);
  const big = stream({ n: 10 }, 20 * 1024);
  assert.equal((await readCapped(big, 64 * 1024, { truncate: true })).length, 64 * 1024);
  // through the engine: an oversize success body fails, an oversize error body is truncated
  const eng = elevenLabsEngine({ voiceId: 'v', model: 'm', apiKey: KEY, fetchImpl: async () => stream({ n: 25 }, 1024 * 1024), convert() {} });
  await assert.rejects(eng.synth('x', path.join(SCRATCH, 'never.wav')), /byte limit/);
  const eng2 = elevenLabsEngine({ voiceId: 'v', model: 'm', apiKey: KEY, fetchImpl: async () => ({ ...stream({ n: 10 }, 20 * 1024), ok: false, status: 500 }), convert() {} });
  await assert.rejects(eng2.synth('x', path.join(SCRATCH, 'never.wav')), /HTTP 500/);
});

test('the authenticated request refuses redirects', async () => {
  let init;
  const eng = elevenLabsEngine({ voiceId: 'v', model: 'm', apiKey: KEY, fetchImpl: async (u, i) => { init = i; return { ok: true, status: 200, arrayBuffer: async () => fakeMp3 }; }, convert: (a, b) => fs.writeFileSync(b, 'wav') });
  const dir = fs.mkdtempSync(path.join(SCRATCH, 'redir-'));
  try { await eng.synth('x', path.join(dir, 'a.wav')); assert.equal(init.redirect, 'error'); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the voice WAV appears only after a finished conversion (.part then rename)', async () => {
  const dir = fs.mkdtempSync(path.join(SCRATCH, 'part-'));
  const wav = path.join(dir, 'a.wav');
  try {
    const dying = elevenLabsEngine({ voiceId: 'v', model: 'm', apiKey: KEY, fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => fakeMp3 }), convert: (a, part) => { fs.writeFileSync(part, 'half'); throw new Error('ffmpeg died'); } });
    await assert.rejects(dying.synth('x', wav), /ffmpeg died/);
    assert.deepEqual(fs.readdirSync(dir), [], 'no partial WAV, no .part, no mp3 left behind');
    const ok = elevenLabsEngine({ voiceId: 'v', model: 'm', apiKey: KEY, fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => fakeMp3 }), convert: (a, part) => { assert.ok(part.endsWith('.part')); fs.writeFileSync(part, 'wav'); } });
    await ok.synth('x', wav);
    assert.deepEqual(fs.readdirSync(dir), ['a.wav']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('renders refuse /tmp and os.tmpdir() as the output folder', async () => {
  assert.throws(() => assertNotRam('/tmp/anything'), /is RAM here/);
  assert.throws(() => assertNotRam('/dev/shm/x'), /is RAM here/);
  assert.throws(() => assertNotRam(path.join(os.tmpdir(), 'x')), /is RAM here/);
  assert.doesNotThrow(() => assertNotRam(path.join(SCRATCH, 'x')));
  await assert.rejects(renderVideo({ scriptFile: SCRIPT_A, outDir: '/tmp/bona-video-nope', engine: { synth: async () => ({}) } }), /is RAM here/);
});

test('layout is checked before any paid voice call', async () => {
  const dir = fs.mkdtempSync(path.join(SCRATCH, 'layout-'));
  const calls = [];
  const engine = { name: 'fake', async synth(t) { calls.push(t); return {}; } };
  try {
    const bad = clone(A);
    bad.lines[0].ar = 'كلمة '.repeat(60); // far too long to fit in 3 lines
    bad.lines[0].say = 'كلمة';
    const file = path.join(dir, `${A.id}.json`);
    fs.writeFileSync(file, JSON.stringify(bad));
    await assert.rejects(renderVideo({ scriptFile: file, outDir: path.join(dir, 'out'), engine, now: NOW }), /shorten line 1|lines at/);
    assert.deepEqual(calls, [], 'no voice call was made');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- round-2 review fixes (PR #123) ----------
test('approve-video: --snapshot is mandatory; --watched must match it; the live video.mp4 and its aliases are refused', () => {
  const fx = approvalFixture();
  try {
    const args = { snapshot: fx.snapshotDir, render: fx.renderFile, reviewer: 'x', root: fx.root, approvedDir: fx.approvedDir, now: NOW.toISOString() };
    const live = path.join(fx.renders, 'video.mp4');
    assert.throws(() => approve({ ...args, watched: live }), /live video\.mp4/);
    const alias = path.join(SCRATCH, `alias-${process.pid}.mp4`);
    fs.rmSync(alias, { force: true });
    fs.symlinkSync(live, alias);
    try { assert.throws(() => approve({ ...args, watched: alias }), /live video\.mp4/); } finally { fs.rmSync(alias, { force: true }); }
    const copy = path.join(fx.root, 'watched-copy.mp4');
    fs.copyFileSync(path.join(fx.snapshotDir, 'video.mp4'), copy);
    assert.throws(() => approve({ ...args, snapshot: undefined, watched: copy }), /--snapshot <dir> is required/);
    assert.throws(() => approve({ ...args, watched: copy, mp4Sha256: 'e'.repeat(64) }), /disagree/);
    assert.throws(() => approve({ ...args, watched: undefined, mp4Sha256: undefined }), /--watched <file> or --mp4-sha256 is required/);
    const r = approve({ ...args, watched: copy });
    assert.equal(r.approval.captionSha256, fx.render.caption.sha256);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('--channels with nothing in it is refused, and buildApproval refuses an empty list', () => {
  const fx = approvalFixture();
  try {
    const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts/social/approve-video.mjs'), '--render', fx.renderFile, '--reviewer', 'x', '--mp4-sha256', 'a'.repeat(64), '--channels', ','], { encoding: 'utf8' });
    assert.match(r.stderr, /--channels needs at least one channel/);
    assert.throws(() => buildApproval({ render: fx.render, reviewer: 'x', now: NOW, channels: [], policy }), /at least one channel/);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('FAL claim lint, round 2: possessives with FAL/REGA, holds/has/is licensed, الشركة المرخصة, and the honest wording stays clean', () => {
  const claims = ['Bona’s FAL licence', "Bona's REGA licence", 'Bona holds the FAL licence', 'Bona has a licence', 'Bona is licensed', 'Bona is a licensed brokerage', 'بونا الشركة المرخصة', 'رخصة بونا العقارية'];
  for (const c of claims) {
    const s = clone(A); s.lines[1].ar = c; s.lines[1].en = c;
    assert.ok(has(problems(s), /claims Bona holds a licence/), c);
  }
  for (const ok of ['Bona works through its licensed broker Abdulaziz Zaidan (FAL 1100313556)', 'تعمل بونا عبر وسيطها المرخّص عبدالعزيز زيدان']) {
    const s = clone(A); s.lines[1].en = ok; s.lines[1].ar = 'رخصة الوساطة العقارية في السعودية اسمها «فال».';
    assert.ok(!has(problems(s), /claims Bona holds a licence/), ok);
  }
  // the policy's own broker line and the composed caption are checked too
  const badLead = clone(policy); badLead.brokerLead.en = 'Bona holds the FAL licence. Bona works';
  assert.ok(policyProblems(badLead, site).some((x) => /claims Bona holds a licence/.test(x)));
  assert.ok(scriptProblems(A, { policy: badLead, quotes: false }).some((x) => /composed caption en: claims/.test(x)));
  const badAr = clone(policy); badAr.brokerLead.ar = 'بونا الشركة المرخصة وتعمل';
  assert.ok(policyProblems(badAr, site).some((x) => /policy broker line \(ar\)/.test(x)));
  assert.deepEqual(policyProblems(policy, site), []);
});

test('a cited .mjs entry that was commented out no longer validates', () => {
  const root = sourceRoot();
  try {
    const ref = { ref: 'scripts/social/lib/editorial.mjs#DISTRICT_NOTES.obhur', quote: 'الساحل شمال جدة' };
    const q = () => quoteProblems({ lines: [{ sources: [ref] }] }, root);
    assert.deepEqual(q(), []);
    const ed = path.join(root, 'scripts/social/lib/editorial.mjs');
    const original = fs.readFileSync(ed, 'utf8');
    const m = /\n  obhur: \{[^}]*\},/.exec(original);
    assert.ok(m);
    fs.writeFileSync(ed, original.replace(m[0], m[0].split('\n').map((l) => (l ? `  // ${l.trim()}` : l)).join('\n')));
    assert.ok(q().length > 0, 'line-commented entry');
    fs.writeFileSync(ed, original.replace(m[0], `\n  /* ${m[0].trim()} */`));
    assert.ok(q().length > 0, 'block-commented entry');
    // comment markers inside string literals are left alone
    assert.equal(stripComments("const a = 'http://x'; // gone\nconst b = \"/* keep */\";").trim(), "const a = 'http://x'; \nconst b = \"/* keep */\";");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a symlink that points into RAM is refused for the render folder and the approved folder', () => {
  const link = path.join(SCRATCH, `ramlink-${process.pid}`);
  fs.rmSync(link, { force: true });
  fs.symlinkSync(os.tmpdir(), link);
  try {
    assert.throws(() => assertNotRam(path.join(link, 'sub', 'deeper')), /is RAM here|RAM here/);
    assert.throws(() => assertNotRam(link), /RAM/);
    const fx = approvalFixture();
    try {
      assert.throws(() => approve({ render: fx.renderFile, snapshot: fx.snapshotDir, mp4Sha256: fx.render.video.sha256, reviewer: 'x', root: fx.root, approvedDir: path.join(link, 'approved'), now: NOW.toISOString() }), /RAM/);
    } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
    assert.doesNotThrow(() => assertNotRam(path.join(SCRATCH, 'fine', 'x')));
  } finally { fs.rmSync(link, { force: true }); }
});

test('eligibility returns a reason (never throws) for valid JSON with a bad shape', () => {
  const fx = approvalFixture();
  try {
    approveFx(fx);
    const sf = path.join(fx.root, 'marketing/video/scripts', `${A.id}.json`);
    for (const bad of [{ ...A, lines: {} }, { ...A, lines: [null] }, { ...A, caption: 5 }, []]) {
      fs.writeFileSync(sf, JSON.stringify(bad));
      const e = videoEligibility(A.id, { root: fx.root, now: NOW, approvedDir: fx.approvedDir });
      assert.equal(e.ok, false);
      assert.ok(e.reasons.some((r) => r.code === 'script_invalid' || r.code === 'quote_missing'), JSON.stringify(e.reasons));
    }
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('speech lint folds full-width letters and digits; hashtag lint refuses ids, price-like numbers and the FAL number', () => {
  const s = clone(A); s.lines[0].say = 'ＢＯＮＡ يعمل';
  assert.ok(has(problems(s), /Latin letters/));
  const d = clone(A); d.lines[0].say = 'الرقم １１００';
  assert.ok(has(problems(d), /digit/));
  for (const tag of ['#BONA-W022', '#1100313556', '#٢٠٠٠٠٠٠ريال', '#2000000', '#2m']) {
    const h = clone(A); h.caption.hashtags = ['#بونا', tag];
    assert.ok(has(problems(h), /hashtag/), tag);
  }
  const ok = clone(A);
  assert.ok(!has(problems(ok), /hashtag/));
});

test('smoke: a render takes render.lock, leaves an immutable snapshot, writes render.json last and cleans .part files', { skip: haveFfmpeg ? false : 'ffmpeg not installed' }, async () => {
  const out = fs.mkdtempSync(path.join(SCRATCH, 'lock-'));
  const engine = { name: 'fake', async synth(text, wav) { fs.writeFileSync(wav, silentWav([...text].length * 0.07)); return {}; } };
  try {
    // a held lock refuses a second render and names the holder
    fs.writeFileSync(path.join(out, 'render.lock'), JSON.stringify({ pid: 4242, startedAt: new Date(Date.now() - 5000).toISOString() }));
    await assert.rejects(renderVideo({ scriptFile: SCRIPT_A, outDir: out, engine, now: NOW }), /another render holds .*render\.lock: pid 4242, started .* s ago\)\. .*by hand/);
    fs.rmSync(path.join(out, 'render.lock'));
    const r = await renderVideo({ scriptFile: SCRIPT_A, outDir: out, engine, now: NOW });
    assert.equal(fs.existsSync(path.join(out, 'render.lock')), false, 'lock released');
    assert.match(path.basename(r.snapshotDir), /^[0-9a-f]{12}-[0-9a-f]{8}$/);
    assert.equal(path.basename(r.snapshotDir).slice(0, 12), r.video.sha256.slice(0, 12));
    assert.deepEqual(fs.readdirSync(r.snapshotDir).sort(), ['render.json', 'transcript.md', 'video.mp4']);
    assert.equal(fileSha256(path.join(r.snapshotDir, 'video.mp4')), r.video.sha256);
    assert.equal(fs.readFileSync(path.join(r.snapshotDir, 'render.json'), 'utf8'), fs.readFileSync(path.join(out, 'render.json'), 'utf8'));
    assert.equal(snapshotDirName(r.video.sha256, fs.readFileSync(path.join(out, 'render.json'), 'utf8')), path.basename(r.snapshotDir));
    assert.deepEqual(fs.readdirSync(out).filter((f) => f.endsWith('.part')), []);
    assert.deepEqual(fs.readdirSync(path.join(out, 'snapshots')).filter((f) => f.endsWith('.part')), []);
    // the symlinked-child check: a snapshots/ link into RAM is refused before anything is written
    const bad0 = fs.mkdtempSync(path.join(SCRATCH, 'childlink-'));
    fs.symlinkSync(os.tmpdir(), path.join(bad0, 'snapshots'));
    await assert.rejects(renderVideo({ scriptFile: SCRIPT_A, outDir: bad0, engine, now: NOW }), /RAM/);
    fs.rmSync(bad0, { recursive: true, force: true });
    // an old manifest is removed while a new render runs, and the lock is released after a failure
    const bad = clone(A); bad.lines[0].ar = 'كلمة '.repeat(60); bad.lines[0].say = 'كلمة';
    const badFile = path.join(out, `${A.id}.json`);
    fs.writeFileSync(badFile, JSON.stringify(bad));
    await assert.rejects(renderVideo({ scriptFile: badFile, outDir: out, engine, now: NOW }), /lines at|shorten/);
    assert.equal(fs.existsSync(path.join(out, 'render.lock')), false, 'lock released after a failed render');
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});


// ---------- round-3 review fixes (PR #123) ----------
test('a script file holding null, false, 0 or "" is never eligible (and approve refuses it)', () => {
  const fx = approvalFixture();
  try {
    approveFx(fx);
    const sf = path.join(fx.root, 'marketing/video/scripts', `${A.id}.json`);
    for (const raw of ['null', 'false', '0', '""', '[]', '"text"']) {
      fs.writeFileSync(sf, raw);
      const e = videoEligibility(A.id, { root: fx.root, now: NOW, approvedDir: fx.approvedDir });
      assert.equal(e.ok, false, raw);
      assert.ok(e.reasons.some((r) => r.code === 'script_invalid'), `${raw}: ${JSON.stringify(e.reasons)}`);
      assert.throws(() => approveFx(fx, { replace: true }), /not a JSON object|script changed|fails lint/, raw);
    }
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('Arabic ownership claims are refused, the honest wording is not', () => {
  for (const c of ['بونا حاصلة على رخصة فال', 'بونا تملك رخصة', 'لدى بونا رخصة', 'بونا لديها رخصة', 'رخصة فال الخاصة ببونا', 'تحمل بونا رخصة وساطة']) {
    const s = clone(A); s.lines[1].ar = c; s.lines[1].en = c;
    assert.ok(has(problems(s), /claims Bona holds a licence/), c);
  }
  for (const ok of ['تعمل بونا عبر وسيطها المرخّص عبدالعزيز زيدان', 'وبونا تعمل عبر وسيطها المرخّص عبدالعزيز زيدان.', 'بونا عبر وسيطها المرخص']) {
    const s = clone(A); s.lines[1].ar = ok;
    assert.ok(!has(problems(s), /claims Bona holds a licence/), ok);
  }
  const badAr = clone(policy); badAr.brokerLead.ar = 'بونا حاصلة على رخصة فال وتعمل';
  assert.ok(policyProblems(badAr, site).some((x) => /policy broker line \(ar\)/.test(x)));
});

test('a blank caption quote is refused, like a blank line quote', () => {
  for (const quote of ['', '   ']) {
    const s = clone(A); s.caption.sources = [{ ref: 'src/data/faq.json#licence', quote }];
    assert.ok(has(problems(s), /caption: each source needs ref and quote/), JSON.stringify(quote));
    assert.ok(quoteProblems(s).length > 0, 'the quote check itself also fails');
  }
});

test('a symlinked work/, lines/ or snapshots/ child pointing into RAM is refused before any write', async () => {
  const engine = { name: 'fake', async synth() { throw new Error('no voice call expected'); } };
  for (const child of ['work', 'lines', 'snapshots']) {
    const out = fs.mkdtempSync(path.join(SCRATCH, `child-${child}-`));
    try {
      fs.symlinkSync(os.tmpdir(), path.join(out, child));
      await assert.rejects(renderVideo({ scriptFile: SCRIPT_A, outDir: out, engine, now: NOW }), /RAM/, child);
    } finally { fs.rmSync(out, { recursive: true, force: true }); }
  }
});


// ---------- round-4 review fixes (PR #123) ----------
test('a review copy named for another snapshot or another video is refused; an unnamed copy is allowed', () => {
  const fx = approvalFixture();
  try {
    const dirName = path.basename(fx.snapshotDir);
    const args = { snapshot: fx.snapshotDir, reviewer: 'x', root: fx.root, approvedDir: fx.approvedDir, now: NOW.toISOString() };
    const wrong = path.join(fx.root, `${A.id}--${'0'.repeat(12)}-${'1'.repeat(8)}.mp4`);
    fs.copyFileSync(path.join(fx.snapshotDir, 'video.mp4'), wrong);
    assert.throws(() => approve({ ...args, watched: wrong }), /review copy of snapshot 0{12}-1{8}/);
    const otherId = path.join(fx.root, `v-other--${dirName}.mp4`);
    fs.copyFileSync(path.join(fx.snapshotDir, 'video.mp4'), otherId);
    assert.throws(() => approve({ ...args, watched: otherId }), /named for v-other/);
    const right = path.join(fx.root, `${A.id}--${dirName}.mp4`);
    fs.copyFileSync(path.join(fx.snapshotDir, 'video.mp4'), right);
    assert.doesNotThrow(() => approve({ ...args, watched: right }));
    const plain = path.join(fx.root, 'plain-name.mp4');
    fs.copyFileSync(path.join(fx.snapshotDir, 'video.mp4'), plain);
    assert.doesNotThrow(() => approve({ ...args, watched: plain, replace: true }));
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('watched snapshot A deleted, snapshot B has the same bytes and a newer caption: only an explicit --snapshot approves, and only that package', () => {
  const fx = approvalFixture();
  try {
    const copyA = path.join(fx.root, `${A.id}--${path.basename(fx.snapshotDir)}.mp4`);
    fs.copyFileSync(path.join(fx.snapshotDir, 'video.mp4'), copyA);          // what the owner watched
    const b = clone(fx.render);
    b.caption.ar = `${b.caption.ar}\nextra`; b.caption.sha256 = captionSha256({ ar: b.caption.ar, en: b.caption.en, hashtags: b.caption.hashtags });
    const snapB = makeSnapshot(fx.renders, b, Buffer.from('fixture mp4 bytes'));
    fs.rmSync(fx.snapshotDir, { recursive: true, force: true });             // A is cleaned up
    const base = { reviewer: 'x', root: fx.root, approvedDir: fx.approvedDir, now: NOW.toISOString(), watched: copyA };
    // without --snapshot nothing is approved, even though B has the very same bytes
    assert.throws(() => approve({ ...base, render: fx.renderFile }), /--snapshot <dir> is required/);
    // the copy's name carries A's id, so B is refused as the package it belongs to
    assert.throws(() => approve({ ...base, snapshot: snapB }), /review copy of snapshot/);
    assert.deepEqual(loadApprovals(fx.root), {});
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('the transcript is part of the package: edited or missing fails the snapshot, and caption sources are listed in it', () => {
  const fx = approvalFixture();
  try {
    fs.appendFileSync(path.join(fx.snapshotDir, 'transcript.md'), 'tampered');
    assert.throws(() => approveFx(fx), /transcript\.md was edited/);
    fs.rmSync(path.join(fx.snapshotDir, 'transcript.md'));
    assert.throws(() => approveFx(fx), /incomplete/);
    fs.writeFileSync(path.join(fx.snapshotDir, 'transcript.md'), TRANSCRIPT);
    assert.doesNotThrow(() => approveFx(fx));
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('an authority named only in a "say" override needs a source', () => {
  const s = clone(A);
  s.lines[0].say = 'تؤكد الهيئة العامة للعقار ذلك';
  s.lines[0].sources = [];
  assert.ok(has(problems(s), /line 1: has a digit, a URL or an authority name and needs a source/));
});

test('a pre-existing .part symlink is never followed (voice, video, manifest)', { skip: haveFfmpeg ? false : 'ffmpeg not installed' }, async () => {
  const out = fs.mkdtempSync(path.join(SCRATCH, 'partlink-'));
  const target = path.join(SCRATCH, `part-target-${process.pid}`);
  fs.writeFileSync(target, 'precious');
  const engine = { name: 'fake', async synth(text, wav) { fs.writeFileSync(wav, silentWav([...text].length * 0.07)); return {}; } };
  try {
    for (const f of ['voice.wav.part', 'video.mp4.part', 'render.json.part', 'transcript.md', 'sheet.jpg']) fs.symlinkSync(target, path.join(out, f));
    const r = await renderVideo({ scriptFile: SCRIPT_A, outDir: out, engine, now: NOW });
    assert.equal(fs.readFileSync(target, 'utf8'), 'precious', 'the link target was not written');
    assert.equal(fs.lstatSync(path.join(out, 'video.mp4')).isSymbolicLink(), false);
    assert.equal(r.reviewCopyName, `${A.id}--${path.basename(r.snapshotDir)}.mp4`);
    const man = JSON.parse(fs.readFileSync(path.join(out, 'render.json'), 'utf8'));
    assert.equal(man.transcriptSha256, fileSha256(path.join(r.snapshotDir, 'transcript.md')));
    const tr = fs.readFileSync(path.join(r.snapshotDir, 'transcript.md'), 'utf8');
    assert.match(tr, /## Caption sources/);
    assert.match(tr, /src\/data\/faq\.json#licence/);
  } finally { fs.rmSync(out, { recursive: true, force: true }); fs.rmSync(target, { force: true }); }
});
