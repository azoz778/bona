// Listing ads on the video publishing path: approve-ad.mjs, the record shape, and the checks the
// publishers run (checkVideo / pickVideo) for kind "listing-ad". Fixtures copy the committed BONA-W022
// script and listing into a scratch repository root under the home directory (/tmp is RAM on the dev PC).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { REPO_ROOT } from '../social/lib/fonts.mjs';
import { scratchRoot } from './video-fixture.mjs';
import { AD_KIND, CUT_CHANNELS, adApprovalId, adRecordProblems, adCaption, adEligibility, loadAdCatalogue, hasAdApprovals } from '../social/lib/ad-approval.mjs';
import { catalogue as liveCatalogue } from '../social/property-publish.mjs';
import { approvalRecordProblems } from '../social/lib/video-approval.mjs';
import { checkVideo, pickVideo, videoRules } from '../social/lib/video-daily.mjs';
import { loadPolicy } from '../social/lib/video-script.mjs';
import { approveAd, parseArgs } from '../social/approve-ad.mjs';
import { captionFor } from '../social/make-ad.mjs';
import { hashtagsFor } from '../social/lib/listing.mjs';

const BASE = scratchRoot('ad-approval');
after(() => fs.rmSync(BASE, { recursive: true, force: true }));
const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
const LISTINGS = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'src/data/listings.json'), 'utf8'));
const W022 = LISTINGS.find((l) => l.id === 'BONA-W022');
const SCRIPT_TEXT = fs.readFileSync(path.join(REPO_ROOT, 'marketing/video/ads/BONA-W022.json'));
const POLICY = loadPolicy(REPO_ROOT);
// The committed look gallery-gold is retired (owner 19 Dec 2026 23:44) and listing ads now have their own voice
// (policy.adTts, owner 20 Dec 2026); the fixtures run the make-ad path as it is with that look accepted, posting ON and
// no ad voice (so the policy voice Ali applies), so these tests do not follow the live switches.
const REAL_STYLE = fs.readFileSync(path.join(REPO_ROOT, 'marketing/video/ad-style.json'), 'utf8');
const FX_POLICY = (() => { const { adTts, ...p } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'marketing/video/policy.json'), 'utf8')); return JSON.stringify({ ...p, autoPublish: ['facebook', 'tiktok'] }, null, 2); })();
const FX_STYLE = (() => { const st = JSON.parse(REAL_STYLE); st.looks['gallery-gold'].status = 'accepted'; return JSON.stringify(st, null, 2); })();
const NOW = new Date('2026-12-19T17:40:00Z'); // Sat 20:40 Riyadh, a video day
/** The live site's catalogue as the publishers read it (the committed listings are not enough: TK status and price reach the site in CI only). */
const catalogue = (listings = [W022], generatedAt = '2026-12-19T06:00:00Z') => ({ version: 1, generatedAt, advertiser: {}, listings });

/** A scratch repository root (policy, site, listings, the W022 ad script, empty approvals) and a data folder. */
function fixture({ listing = W022 } = {}) {
  fs.mkdirSync(BASE, { recursive: true });
  const dir = fs.mkdtempSync(path.join(BASE, 'fx-'));
  const root = path.join(dir, 'repo'), data = path.join(dir, 'data');
  const w = (rel, body) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  w('marketing/video/policy.json', FX_POLICY);
  w('marketing/video/approvals.json', '{}\n');
  w('marketing/video/ad-style.json', FX_STYLE);
  w('marketing/video/ads/BONA-W022.json', SCRIPT_TEXT);
  w('src/data/site.json', fs.readFileSync(path.join(REPO_ROOT, 'src/data/site.json')));
  w('src/data/listings.json', JSON.stringify(listing ? [listing] : []));
  return { dir, root, data, approvedDir: path.join(data, 'video', 'approved') };
}
const setListing = (fx, l) => fs.writeFileSync(path.join(fx.root, 'src/data/listings.json'), JSON.stringify(l ? [l] : []));

/** A make-ad cut folder for W022 with fake MP4 bytes, as make-ad.mjs writes it. */
function cutFolder(fx, cut, { bytes = Buffer.from(`fake mp4 of the ${cut} cut`), render = {} } = {}) {
  const ad = path.join(fx.dir, 'ads', 'ad-bona-w022'), d = path.join(ad, cut);
  fs.mkdirSync(d, { recursive: true });
  const caption = captionFor(W022);
  fs.writeFileSync(path.join(d, 'video.mp4'), bytes);
  fs.writeFileSync(path.join(d, 'caption.txt'), `${caption}\n`);
  fs.writeFileSync(path.join(d, 'hashtags.txt'), `${hashtagsFor(W022).join(' ')}\n`);
  fs.writeFileSync(path.join(d, 'render.json'), JSON.stringify({
    version: 1, kind: AD_KIND, id: 'ad-bona-w022', cut, listingId: 'BONA-W022', look: 'gallery-gold',
    scriptSha256: sha(SCRIPT_TEXT), captionSha256: sha(caption), mp4Sha256: sha(bytes), mp4Bytes: bytes.length, seconds: 26.8,
    voice: { engine: 'elevenlabs', voiceName: 'Ali', voiceId: POLICY.tts.voiceId, model: POLICY.tts.model },
    checks: { size1080x1920: true, h264: true, audio: true, length: true }, layoutCheck: { blocking: 0, notes: 2 }, ...render,
  }));
  return ad;
}
const approve = (fx, cut, extra = {}) => approveAd({ ad: cutFolder(fx, cut, extra.folder), cut, reviewer: 'Fixture reviewer', root: fx.root, approvedDir: fx.approvedDir, ...extra.o }, { now: new Date('2026-12-19T09:00:00Z'), catalogue: extra.cat === undefined ? catalogue() : extra.cat });
const register = (fx) => JSON.parse(fs.readFileSync(path.join(fx.root, 'marketing/video/approvals.json'), 'utf8'));
const check = (fx, id, channel, now = NOW, cat = catalogue()) => checkVideo(id, { channel, approvals: register(fx), root: fx.root, now, approvedDir: fx.approvedDir, policy: loadPolicy(fx.root), catalogue: cat });
const codes = (c) => c.reasons.map((r) => r.code);

test('the policy knows listing ads; automatic posting is ON again since 20 Dec 2026 (owner: "OK, post it" on BONA-W012), Instagram too since PR-3b', () => {
  assert.deepEqual([...videoRules(POLICY).autoPublish], ['facebook', 'tiktok', 'instagram']);
  const r = videoRules(JSON.parse(FX_POLICY));
  assert.ok(r.kinds.includes('listing-ad'));
  assert.deepEqual([...r.autoPublish], ['facebook', 'tiktok']);
  assert.throws(() => videoRules({ ...POLICY, kinds: ['walkthrough'] }), /Invalid kinds/);
  assert.equal(adApprovalId('BONA-W022', 'tiktok'), 'v-ad-bona-w022-tiktok');
  assert.deepEqual(CUT_CHANNELS, { tiktok: ['tiktok'], reels: ['facebook', 'instagram'] });
});

test('approve-ad: each cut gets a well-formed record for its own channels, and the publishers accept it', () => {
  const fx = fixture();
  const t = approve(fx, 'tiktok', { o: { channels: ['tiktok'] } });
  const r = approve(fx, 'reels');
  assert.equal(t.id, 'v-ad-bona-w022-tiktok');
  assert.deepEqual(t.approval.channels, ['tiktok']);
  assert.deepEqual(r.approval.channels, ['facebook', 'instagram']);
  assert.equal(t.approval.validDays, 30);
  assert.deepEqual(t.approval.listing, { slug: W022.slug, price: { amount: W022.price.amount, currency: W022.price.currency, from: false } });
  for (const [id, rec] of Object.entries(register(fx))) assert.deepEqual(approvalRecordProblems(id, rec), [], id);
  assert.equal(fs.statSync(t.approvedFile).mode & 0o777, 0o600);
  const c = check(fx, t.id, 'tiktok');
  assert.equal(c.ok, true, JSON.stringify(c.reasons));
  assert.equal(c.script.title.ar, W022.title.ar);
  assert.deepEqual(c.caption, adCaption(t.approval));
  assert.equal(c.caption.en, '');
  assert.ok(check(fx, r.id, 'facebook').ok);
  assert.deepEqual(codes(check(fx, t.id, 'facebook')), ['channel_not_approved']);
});

test('approve-ad refuses a cut that is not clean, not this script, or for the wrong channel', () => {
  const fx = fixture();
  assert.throws(() => approve(fx, 'tiktok', { folder: { render: { layoutCheck: { blocking: 1 } } } }), /layout check/);
  assert.throws(() => approve(fx, 'tiktok', { folder: { render: { checks: { h264: false } } } }), /failed its checks: h264/);
  assert.throws(() => approve(fx, 'tiktok', { folder: { render: { scriptSha256: 'f'.repeat(64) } } }), /not the script this cut was rendered from/);
  assert.throws(() => approve(fx, 'tiktok', { folder: { render: { mp4Bytes: 3 } } }), /does not match render.json/);
  assert.throws(() => approve(fx, 'tiktok', { folder: { render: { voice: { engine: 'elevenlabs', voiceId: 'other', model: POLICY.tts.model } } } }), /another voice/);
  assert.throws(() => approve(fx, 'tiktok', { o: { channels: ['facebook'] } }), /may go to tiktok only/);
  assert.throws(() => approve(fx, 'reels', { o: { mp4Sha256: 'a'.repeat(64) } }), /not this render/);
  // A look the owner has not accepted (a "preview" look for the A/B test) is not approved for posting.
  assert.throws(() => approve(fx, 'tiktok', { folder: { render: { look: 'khalidiyah-bold' } } }), /look khalidiyah-bold is not accepted/);
  const styleFile = path.join(fx.root, 'marketing/video/ad-style.json');
  const style = JSON.parse(fs.readFileSync(styleFile, 'utf8')); style.looks['gallery-gold'].status = 'preview'; fs.writeFileSync(styleFile, JSON.stringify(style));
  assert.throws(() => approve(fx, 'tiktok'), /look gallery-gold is not accepted/);
  // The committed style: gallery-gold is retired (owner 19 Dec 2026), so no ad in it is approved any more.
  fs.writeFileSync(styleFile, REAL_STYLE);
  assert.throws(() => approve(fx, 'tiktok'), /look gallery-gold is not accepted/);
  fs.writeFileSync(styleFile, FX_STYLE);
  // The listing changed since the render: its caption no longer matches.
  const ad = cutFolder(fx, 'tiktok');
  assert.throws(() => approveAd({ ad, cut: 'tiktok', reviewer: 'x', root: fx.root, approvedDir: fx.approvedDir }, { listings: [{ ...W022, price: { ...W022.price, amount: 9_500_000 } }] }), /listing changed since this cut was rendered/);
  approve(fx, 'tiktok');
  assert.throws(() => approve(fx, 'tiktok'), /already has an approval/);
  assert.equal(Object.keys(register(fx)).length, 1);
  assert.throws(() => parseArgs(['--ad', 'x', '--cut', 'tiktok']), /usage/);
});

test('an approved ad stops when its listing, script, MP4 or approval no longer holds', () => {
  const fx = fixture();
  const { id, approvedFile } = approve(fx, 'tiktok');
  assert.ok(check(fx, id, 'tiktok').ok);
  setListing(fx, { ...W022, price: { ...W022.price, amount: 10_500_000 } });
  assert.ok(codes(check(fx, id, 'tiktok')).includes('price_changed'));
  setListing(fx, { ...W022, status: 'sold' });
  assert.ok(codes(check(fx, id, 'tiktok')).includes('listing_unavailable'));
  setListing(fx, { ...W022, slug: 'another-slug' });
  assert.ok(codes(check(fx, id, 'tiktok')).includes('listing_changed'));
  setListing(fx, null);
  assert.ok(codes(check(fx, id, 'tiktok')).includes('listing_gone'));
  setListing(fx, W022);
  assert.ok(check(fx, id, 'tiktok').ok);
  assert.ok(codes(check(fx, id, 'tiktok', new Date('2027-01-20T17:40:00Z'))).includes('approval_expired'));
  const script = path.join(fx.root, 'marketing/video/ads/BONA-W022.json');
  fs.appendFileSync(script, ' ');
  assert.ok(codes(check(fx, id, 'tiktok')).includes('script_changed'));
  fs.writeFileSync(script, SCRIPT_TEXT);
  fs.chmodSync(approvedFile, 0o600);
  fs.writeFileSync(approvedFile, 'other bytes!'.padEnd(fs.statSync(approvedFile).size, '!'));
  assert.ok(codes(check(fx, id, 'tiktok')).includes('mp4_changed'));
});

test('the approved caption is checked, never rewritten: advertiser line, AI-voice line last, link and price', () => {
  const fx = fixture();
  const { id } = approve(fx, 'tiktok');
  const edit = (fn) => {
    const reg = register(fx); const a = reg[id];
    a.caption.ar = fn(a.caption.ar); a.captionSha256 = sha(a.caption.ar);
    fs.writeFileSync(path.join(fx.root, 'marketing/video/approvals.json'), JSON.stringify(reg));
  };
  edit((s) => s.replace(/المُعلن: .*\n/, ''));
  assert.match(check(fx, id, 'tiktok').reasons.find((r) => r.code === 'caption_unfit').detail, /advertiser line/);
  fs.writeFileSync(path.join(fx.root, 'marketing/video/approvals.json'), '{}\n');
  approve(fx, 'tiktok', { o: { replace: true } });
  edit((s) => `${s}\nسطر أخير`);
  assert.match(check(fx, id, 'tiktok').reasons.find((r) => r.code === 'caption_unfit').detail, /AI-voice line is not the last line/);
  // A caption edited without its hash: the record itself is refused.
  const reg = register(fx); reg[id].caption.ar += ' '; fs.writeFileSync(path.join(fx.root, 'marketing/video/approvals.json'), JSON.stringify(reg));
  assert.deepEqual(codes(check(fx, id, 'tiktok')), ['approval_invalid']);
});

test('pickVideo: the ad goes out on its channel once, and a stale ad is passed over', () => {
  const fx = fixture();
  approve(fx, 'tiktok');
  approve(fx, 'reels');
  const opts = { root: fx.root, now: NOW, approvedDir: fx.approvedDir, policy: loadPolicy(fx.root), approvals: register(fx), catalogue: catalogue() };
  assert.equal(pickVideo('tiktok', opts).pick.id, 'v-ad-bona-w022-tiktok');
  assert.equal(pickVideo('facebook', opts).pick.id, 'v-ad-bona-w022-reels');
  const done = [{ channel: 'facebook', id: 'bona-video-fb-2026-12-19', status: 'published', kind: 'video', itemId: 'v-ad-bona-w022-reels' }];
  assert.equal(pickVideo('facebook', { ...opts, events: done }).pick, null);
  setListing(fx, { ...W022, status: 'sold' });
  const r = pickVideo('tiktok', opts);
  assert.equal(r.pick, null);
  assert.ok(r.refused[0].reasons.includes('listing_unavailable'));
});

test('ad record shape: id, cut and channels must agree; a non-ad record still may not bind a listing', () => {
  const fx = fixture();
  const { approval } = approve(fx, 'tiktok');
  assert.deepEqual(adRecordProblems('v-ad-bona-w022-tiktok', approval), []);
  assert.ok(adRecordProblems('v-ad-bona-w022-reels', approval).some((p) => /id must be v-ad-bona-w022-tiktok/.test(p)));
  assert.ok(adRecordProblems('v-ad-bona-w022-tiktok', { ...approval, channels: ['facebook'] }).some((p) => /made for tiktok only/.test(p)));
  assert.ok(adRecordProblems('v-ad-bona-w022-tiktok', { ...approval, listing: { slug: '' } }).some((p) => /listing.slug/.test(p)));
  assert.ok(approvalRecordProblems('v-x', { ...approval, kind: 'buyer-answer' }).some((p) => /listingId must be null/.test(p)));
});

// ------------------------------------------------------------------ the live site (R3 u90.flow.3)
test('a listing the live catalogue shows as sold, re-priced or moved is not eligible, though the committed listing still is', () => {
  const fx = fixture();
  const { id } = approve(fx, 'tiktok');
  assert.ok(check(fx, id, 'tiktok').ok, 'both agree: eligible');
  // TK status and price are applied in CI only: the committed file still says available at the approved price.
  const sold = check(fx, id, 'tiktok', NOW, catalogue([{ ...W022, status: 'sold' }]));
  assert.equal(sold.ok, false);
  assert.ok(codes(sold).includes('listing_unavailable'));
  const priced = check(fx, id, 'tiktok', NOW, catalogue([{ ...W022, price: { ...W022.price, amount: W022.price.amount + 1 } }]));
  assert.ok(codes(priced).includes('price_changed'));
  assert.ok(codes(check(fx, id, 'tiktok', NOW, catalogue([{ ...W022, slug: 'moved' }]))).includes('listing_changed'));
  assert.ok(codes(check(fx, id, 'tiktok', NOW, catalogue([]))).includes('listing_gone'));
  // The committed check stays: a listing the file no longer shows as available is refused whatever the site says.
  setListing(fx, { ...W022, status: 'sold' });
  assert.ok(codes(check(fx, id, 'tiktok')).includes('listing_unavailable'));
});

test('no catalogue, or one older than 48 hours, means no ad (fail closed); 47 hours is fine', () => {
  const fx = fixture();
  const { id } = approve(fx, 'tiktok');
  for (const cat of [undefined, null, {}, catalogue([W022], '2026-12-17T17:39:00Z'), catalogue([W022], 'not a date')]) {
    const c = checkVideo(id, { channel: 'tiktok', approvals: register(fx), root: fx.root, now: NOW, approvedDir: fx.approvedDir, policy: loadPolicy(fx.root), catalogue: cat });
    assert.deepEqual(codes(c), ['catalogue_unavailable'], JSON.stringify(cat));
  }
  assert.ok(check(fx, id, 'tiktok', NOW, catalogue([W022], '2026-12-17T18:40:00Z')).ok);
  const a = register(fx)[id];
  assert.equal(adEligibility(id, a, { root: fx.root, now: NOW, approvedDir: fx.approvedDir, policy: loadPolicy(fx.root) }).ok, false, 'adEligibility without a catalogue');
});

test('approve-ad refuses a listing the live site shows as sold, and an unreadable catalogue', () => {
  const fx = fixture();
  assert.throws(() => approve(fx, 'tiktok', { cat: catalogue([{ ...W022, status: 'sold' }]) }), /tiktok would refuse it: .*listing_unavailable/);
  assert.throws(() => approve(fx, 'tiktok', { cat: null }), /catalogue_unavailable/);
  assert.deepEqual(register(fx), {});
});

test('pickVideo passes over an ad whose listing the live catalogue shows as sold', () => {
  const fx = fixture();
  approve(fx, 'tiktok');
  const opts = { root: fx.root, now: NOW, approvedDir: fx.approvedDir, policy: loadPolicy(fx.root), approvals: register(fx) };
  assert.equal(pickVideo('tiktok', { ...opts, catalogue: catalogue() }).pick.id, 'v-ad-bona-w022-tiktok');
  const r = pickVideo('tiktok', { ...opts, catalogue: catalogue([{ ...W022, status: 'sold' }]) });
  assert.equal(r.pick, null);
  assert.ok(r.refused[0].reasons.includes('listing_unavailable'));
  assert.equal(pickVideo('tiktok', opts).pick, null, 'no catalogue given: no ad');
});

test('the live catalogue is read with an injected fetch; a failed or stale read gives null (no ad)', async () => {
  const body = (generatedAt) => JSON.stringify({ version: 1, generatedAt, advertiser: { fal: '1' }, listings: [W022] });
  const ok = async () => new Response(body('2026-12-19T06:00:00Z'), { status: 200, headers: { 'content-type': 'application/json' } });
  const got = await loadAdCatalogue(() => liveCatalogue(ok, NOW));
  assert.equal(got.listings[0].id, 'BONA-W022');
  const logs = [];
  const down = async () => { throw new Error('network down'); };
  assert.equal(await loadAdCatalogue(() => liveCatalogue(down, NOW), { log: (m) => logs.push(m) }), null);
  assert.match(logs[0], /network down/);
  const old = async () => new Response(body('2026-12-10T06:00:00Z'), { status: 200, headers: { 'content-type': 'application/json' } });
  assert.equal(await loadAdCatalogue(() => liveCatalogue(old, NOW)), null);
  assert.equal(hasAdApprovals({ a: { kind: 'district-guide', status: 'approved' } }), false);
  assert.equal(hasAdApprovals({ a: { kind: AD_KIND, status: 'approved' } }), true);
});

test('videoDaily (dry run): an ad whose listing TK sold is passed over; with the live catalogue unchanged it is ready; an unreadable catalogue posts no ad', async () => {
  const { videoDaily } = await import('../social/video-publish.mjs');
  const { ACCOUNT } = await import('../social/lib/property-daily.mjs');
  const fx = fixture();
  approve(fx, 'reels');
  const wall = new Date('2026-12-19T20:40:00+03:00');
  const run = async (live) => {
    const seen = [];
    const fetchImpl = async (url) => {
      const u = new URL(url); seen.push(u.pathname);
      if (u.pathname === '/social-catalogue.json') return live === 'down' ? new Response('no', { status: 503 }) : new Response(JSON.stringify(live), { status: 200, headers: { 'content-type': 'application/json' } });
      if (u.pathname === '/v23.0/me') return Response.json({ id: 'system-user', name: 'bona-poster' });
      if (u.pathname === `/v23.0/${ACCOUNT.facebook}` && u.searchParams.get('fields') === 'id,name,access_token') return Response.json({ id: ACCOUNT.facebook, name: 'Bona Real Estate', access_token: 'PAGE-TOKEN' });
      if (u.pathname === `/v23.0/${ACCOUNT.facebook}`) return Response.json({ id: ACCOUNT.facebook, name: 'Bona Real Estate', link: 'https://www.facebook.com/bona', fan_count: 0, is_published: true });
      throw new Error(`unexpected request ${u.pathname}`);
    };
    const r = await videoDaily('facebook', { dry: true, now: wall, clock: () => wall, root: fx.root, approvedDir: fx.approvedDir, fetchImpl, legacyTimersDisabled: () => true, log: () => {},
      env: { BONA_DATA: fx.data, META_ACCESS_TOKEN: 'EAAfixtureTokenNotReal0000000000', FB_PAGE_ID: ACCOUNT.facebook } });
    return { r, seen };
  };
  const fresh = catalogue([W022], '2026-12-19T12:00:00Z');
  const ready = await run(fresh);
  assert.equal(ready.r.status, 'ready');
  assert.equal(ready.seen.filter((p) => p === '/social-catalogue.json').length, 1, 'read once in the preflight');
  const sold = await run(catalogue([{ ...W022, status: 'sold' }], '2026-12-19T12:00:00Z'));
  assert.equal(sold.r.status, 'skipped-no-approved-video');
  assert.deepEqual(sold.r.refused[0].reasons, ['listing_unavailable']);
  const down = await run('down');
  assert.equal(down.r.status, 'skipped-no-approved-video');
  assert.deepEqual(down.r.refused[0].reasons, ['catalogue_unavailable']);
});
