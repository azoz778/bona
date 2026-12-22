// Cinematic-tour listing ads (format "cinematic-tour", the /bona-ad v2 skill): approve-ad-v2.mjs against the committed
// manifest, the ad voice pin (policy.adTts), and the publishers' checks of the record it writes. Fixtures copy the
// committed W012 manifest, listing, policy, style and site into a scratch repository root under the home directory
// (/tmp is RAM on the dev PC); the MP4 is a few fake bytes, so the manifest's cuts are rewritten to their hash.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { REPO_ROOT } from '../social/lib/fonts.mjs';
import { scratchRoot } from './video-fixture.mjs';
import { adRecordProblems, adVoicePin, adEligibility } from '../social/lib/ad-approval.mjs';
import { checkVideo } from '../social/lib/video-daily.mjs';
import { loadPolicy } from '../social/lib/video-script.mjs';
import { approveAdV2, manifestProblems, parseArgs } from '../social/approve-ad-v2.mjs';
import { captionFor } from '../social/make-ad.mjs';

const BASE = scratchRoot('ad-v2-approval');
after(() => fs.rmSync(BASE, { recursive: true, force: true }));
const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const LISTINGS = JSON.parse(read('src/data/listings.json'));
const W012 = LISTINGS.find((l) => l.id === 'BONA-W012');
const MANIFEST = JSON.parse(read('marketing/video/ads/BONA-W012.json'));
const POLICY = loadPolicy(REPO_ROOT);
const STYLE = JSON.parse(read('marketing/video/ad-style.json'));
const SITE = JSON.parse(read('src/data/site.json'));
const BYTES = { tiktok: Buffer.from('fake mp4 of the tiktok cut'), reels: Buffer.from('fake mp4 of the reels cut') };
const MON = new Date('2026-12-21T17:40:00Z'); // Mon 20:40 Riyadh, a video day
const probe = () => 29.04;

/** A scratch root with the committed files; `manifest` and `style` edit copies, `listing` replaces W012. */
function fixture({ manifest = (m) => m, style = (s) => s, listing = W012 } = {}) {
  fs.mkdirSync(BASE, { recursive: true });
  const dir = fs.mkdtempSync(path.join(BASE, 'fx-'));
  const root = path.join(dir, 'repo');
  const w = (rel, body) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  const m = structuredClone(MANIFEST);
  for (const cut of ['tiktok', 'reels']) Object.assign(m.cuts[cut], { mp4Sha256: sha(BYTES[cut]), mp4Bytes: BYTES[cut].length });
  w('marketing/video/ads/BONA-W012.json', `${JSON.stringify(manifest(m), null, 2)}\n`);
  w('marketing/video/policy.json', read('marketing/video/policy.json'));
  w('marketing/video/approvals.json', '{}\n');
  w('marketing/video/ad-style.json', JSON.stringify(style(structuredClone(STYLE))));
  w('src/data/site.json', read('src/data/site.json'));
  w('src/data/listings.json', JSON.stringify(listing ? [listing] : []));
  for (const cut of ['tiktok', 'reels']) w(`../out/${cut}.mp4`, BYTES[cut]);
  return { root, approvedDir: path.join(dir, 'data', 'video', 'approved'), mp4: (cut) => path.join(dir, 'out', `${cut}.mp4`) };
}
const approve = (fx, cut, o = {}) => approveAdV2({ listing: 'BONA-W012', cut, mp4: fx.mp4(cut), reviewer: 'Fixture reviewer', note: 'owner: "It\'s okay, just post the video."', root: fx.root, approvedDir: fx.approvedDir, ...o }, { now: new Date('2026-12-20T03:00:00Z'), probe, catalogue: CAT });
const register = (fx) => JSON.parse(fs.readFileSync(path.join(fx.root, 'marketing/video/approvals.json'), 'utf8'));
// The live site's catalogue (the publishers check it too): fresh against MON and the approval time, with W012 as it is.
const CAT = { version: 1, generatedAt: '2026-12-20T00:00:00Z', advertiser: {}, listings: [W012] };
const check = (fx, id, channel, cat = CAT) => checkVideo(id, { channel, approvals: register(fx), root: fx.root, now: MON, approvedDir: fx.approvedDir, policy: loadPolicy(fx.root), catalogue: cat });

test('the committed W012 manifest passes its checks against the live listing, policy, style and site', () => {
  assert.deepEqual(manifestProblems(MANIFEST, W012, { policy: POLICY, site: SITE, style: STYLE }), []);
  assert.equal(STYLE.looks['cinematic-tour'].status, 'accepted');
  assert.equal(adVoicePin(POLICY).voiceId, MANIFEST.voice.voiceId);
});

test('adVoicePin: the ad voice when the policy has one, else the voice of every video', () => {
  assert.equal(adVoicePin({ tts: { voiceId: 'A' }, adTts: { voiceId: 'B' } }).voiceId, 'B');
  assert.equal(adVoicePin({ tts: { voiceId: 'A' } }).voiceId, 'A');
});

test('approve-ad-v2: each cut gets a listing-ad record the publishers accept on its channels', () => {
  const fx = fixture();
  const t = approve(fx, 'tiktok');
  const r = approve(fx, 'reels');
  assert.equal(t.id, 'v-ad-bona-w012-tiktok');
  assert.deepEqual(t.approval.channels, ['tiktok']);
  assert.deepEqual(r.approval.channels, ['facebook', 'instagram']);
  assert.equal(t.approval.format, 'cinematic-tour');
  assert.equal(t.approval.look, 'cinematic-tour');
  assert.match(t.approval.ownerNote, /just post the video/);
  assert.equal(t.approval.caption.ar, captionFor(W012));
  assert.equal(t.approval.tts.voiceId, POLICY.adTts.voiceId);
  assert.deepEqual(adRecordProblems(t.id, t.approval), []);
  assert.equal(fs.readFileSync(t.approvedFile).toString(), BYTES.tiktok.toString());
  assert.ok(check(fx, 'v-ad-bona-w012-tiktok', 'tiktok').ok);
  assert.ok(check(fx, 'v-ad-bona-w012-reels', 'facebook').ok);
  assert.ok(check(fx, 'v-ad-bona-w012-reels', 'instagram').ok);
  assert.ok(!check(fx, 'v-ad-bona-w012-tiktok', 'facebook').ok, 'the TikTok cut is not for Facebook');
  assert.throws(() => approve(fx, 'tiktok'), /already has an approval/);
});

test('approve-ad-v2 refuses an MP4, a manifest or a listing that does not fit', () => {
  const fx = fixture();
  assert.throws(() => approve(fx, 'tiktok', { mp4: fx.mp4('reels') }), /is not the tiktok cut the manifest names/);
  assert.throws(() => approveAdV2({ listing: 'BONA-W012', cut: 'tiktok', mp4: fx.mp4('tiktok'), reviewer: 'x', root: fx.root, approvedDir: fx.approvedDir }, { probe: () => 31 }), /the cut is 31 s/);
  const cases = [
    [{ style: (s) => { s.looks['cinematic-tour'].status = 'preview'; return s; } }, /look cinematic-tour is not accepted/],
    [{ manifest: (m) => ({ ...m, voice: { ...m.voice, voiceId: POLICY.tts.voiceId } }) }, /another voice or model than the policy pins for ads/],
    [{ manifest: (m) => ({ ...m, format: undefined }) }, /not a cinematic-tour manifest/],
    [{ manifest: (m) => ({ ...m, endCard: { ...m.endCard, fine: m.endCard.fine.filter((t) => !t.includes('الخارطة')) } }) }, /off-plan line/],
    [{ manifest: (m) => ({ ...m, endCard: { ...m.endCard, fine: m.endCard.fine.slice(0, -1) } }) }, /disclose the AI/],
    [{ manifest: (m) => ({ ...m, endCard: { ...m.endCard, fine: m.endCard.fine.filter((t) => !t.includes('فال')) } }) }, /FAL licence number/],
    [{ manifest: (m) => ({ ...m, spoken: [...m.spoken, 'بونا مرخصة'] }) }, /Bona is licensed/],
    [{ manifest: (m) => ({ ...m, onScreen: m.onScreen.filter((b) => !b.includes('5,000,000')) }) }, /price on screen/],
    [{ listing: { ...W012, price: { ...W012.price, amount: 5100000 } } }, /listing changed since the ad was made/],
    [{ listing: { ...W012, status: 'sold' } }, /does not fit an ad now: listing_unavailable/],
    [{ listing: { ...W012, category: 'buy' } }, /only an off-plan listing may be called off-plan/],
  ];
  for (const [opts, re] of cases) assert.throws(() => approve(fixture(opts), 'tiktok'), re, String(re));
  assert.throws(() => parseArgs(['--listing', 'BONA-W012', '--cut', 'tiktok']), /usage/);
});

test('at posting time a cinematic-tour record is held to the ad voice: a new ad voice stops it (voice_changed)', () => {
  const fx = fixture();
  approve(fx, 'tiktok');
  const a = register(fx)['v-ad-bona-w012-tiktok'];
  const policy = loadPolicy(fx.root);
  assert.ok(adEligibility('v-ad-bona-w012-tiktok', a, { root: fx.root, now: MON, approvedDir: fx.approvedDir, policy, catalogue: CAT }).ok);
  const moved = adEligibility('v-ad-bona-w012-tiktok', a, { root: fx.root, now: MON, approvedDir: fx.approvedDir, policy: { ...policy, adTts: { ...policy.adTts, voiceId: 'other' } }, catalogue: CAT });
  assert.deepEqual(moved.reasons.map((r) => r.code), ['voice_changed']);
});

test('approve-ad-v2 and the publishers refuse a cinematic-tour ad whose listing the live site shows as sold', () => {
  const fx = fixture();
  const sold = { ...CAT, listings: [{ ...W012, status: 'sold' }] };
  assert.throws(() => approveAdV2({ listing: 'BONA-W012', cut: 'tiktok', mp4: fx.mp4('tiktok'), reviewer: 'x', root: fx.root, approvedDir: fx.approvedDir }, { now: new Date('2026-12-20T03:00:00Z'), probe, catalogue: sold }), /would refuse it: .*listing_unavailable/);
  approve(fx, 'tiktok');
  assert.ok(check(fx, 'v-ad-bona-w012-tiktok', 'tiktok').ok);
  assert.deepEqual(check(fx, 'v-ad-bona-w012-tiktok', 'tiktok', sold).reasons.map((r) => r.code), ['listing_unavailable']);
  assert.deepEqual(check(fx, 'v-ad-bona-w012-tiktok', 'tiktok', null).reasons.map((r) => r.code), ['catalogue_unavailable']);
});
