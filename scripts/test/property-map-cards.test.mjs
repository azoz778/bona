// Plot cards made from our own map drawings (/land/map/): they are maps, not satellite views, and have a policy rule of
// their own, `maps`. The rule stays false until the owner has approved the cards: then no plot goes out on any channel.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { policyRules, eligibility, chooseProperty, sha256, captionFor, mediaBase, isMapDrawing, cardsKind, CARD_NOTE, CARD_NOTE_MAP, CARD_NOTE_TEXT, STRICT_RULES } from '../social/lib/property-daily.mjs';
import { buildCardReview, buildReview, parseSelection } from '../social/lib/property-review.mjs';
import { cardSet, mapCard, satelliteCard, MAP_CREDIT } from '../social/lib/property-cards.mjs';
import { C, text } from '../social/lib/brand.mjs';
import { photos } from '../social/property-publish.mjs';
import { main as draft } from '../social/draft-property-reviews.mjs';
import { main as approve } from '../social/approve-property-review.mjs';

const SITE = 'https://bona-real-estate.com';
const now = new Date('2026-12-26T10:00:00Z');
const POLICY = { version: 1, mode: 'property-photography', time: '20:30', timezone: 'Asia/Riyadh', repeatDays: 14, catalogueUrl: `${SITE}/social-catalogue.json`, channels: ['instagram', 'facebook'], adLicence: { requirement: 'waived', by: 'owner', on: '2026-10-05' }, countries: ['SA'], categories: ['buy', 'rent', 'off-plan'], renders: 'off-plan-only', cards: 'land-only', satellite: false, maps: true, reviewValidDays: 90 };
const MAPS = policyRules(POLICY, now), MAPS_OFF = policyRules({ ...POLICY, maps: false }, now);
const advertiser = { name: { ar: 'المعلن التجريبي', en: 'Fixture advertiser' }, fal: '1100000000', phone: '+966500000000' };
const quiet = () => {};
const jpeg = background => sharp({ create: { width: 1024, height: 768, channels: 3, background } }).jpeg({ quality: 95 }).toBuffer();
const read = f => JSON.parse(fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8'));
const MAP = ['/land/map/LND-901.jpg', '/land/map/LND-901-z15.jpg'], STILL = ['/land/L1.jpg', '/land/L1-z15.jpg'];

function plot(srcs = MAP, extra = {}) {
  return { id: 'BONA-L1', slug: 'plot-l1', status: 'available', category: 'buy', type: 'land',
    title: { en: 'Residential Plot 285, Al Shati', ar: 'قطعة أرض رقم 285، الشاطئ' },
    location: { district: { en: 'Al Shati', ar: 'الشاطئ' }, city: { en: 'Jeddah', ar: 'جدة' }, country: { en: 'Saudi Arabia', ar: 'المملكة العربية السعودية' }, countryCode: 'SA' },
    price: { amount: 3816000, currency: 'SAR', from: false, period: null, onRequest: false },
    specs: { beds: null, baths: null, areaSqm: null, plotSqm: 636, yearBuilt: null, floors: null },
    highlights: { en: ['636 sqm', 'North-facing, 21.25 m frontage'], ar: ['636 متراً مربعاً', 'واجهة شمالية بطول 21.25 متراً'] },
    images: srcs.map((src, i) => ({ src, thumb: null, alt: { en: `Picture ${i + 1}`, ar: `صورة ${i + 1}` } })), licence: null, ...extra };
}
const pics = [await jpeg('#556644'), await jpeg('#445566')];
const still = (p, i) => ({ bytes: pics[i], url: SITE + p.images[i].src, sha256: sha256(pics[i]), width: 1024, height: 768 });
const hosted = (p, set) => set.map(c => ({ ...c, url: `${mediaBase(p.id)}card-${c.card}-${sha256(c.bytes).slice(0, 12)}.jpg`, sha256: sha256(c.bytes), width: 1080, height: 1350 }));
const review = (p, cards) => buildCardReview(p, advertiser, cards, { reviewedAt: '2026-12-26T09:00:00Z', reviewer: 'fixture' });
const made = async p => review(p, hosted(p, await cardSet(p, { plot: still(p, 0), area: still(p, 1) })));

test('a map drawing is known by its address on our site, and by nothing else', () => {
  assert.equal(isMapDrawing(`${SITE}/land/map/LND-006.jpg`), true);
  assert.equal(isMapDrawing('/land/map/LND-006-z15.jpg'), true);
  for (const u of [`${SITE}/land/LND-006.jpg`, 'https://tk-storage.azoz.uk/land/map/LND-006.jpg', 'https://example.com/land/map/LND-006.jpg', `${SITE}/listings/x/01.jpg`, '', null, undefined]) assert.equal(isMapDrawing(u), false, String(u));
});

test('policy: `maps` is a rule of its own, off unless it is set, and `satellite` says nothing about it', () => {
  assert.equal(STRICT_RULES.maps, false);
  assert.equal(policyRules({}, now).maps, false);
  assert.equal(policyRules({ ...POLICY, satellite: true, maps: undefined }, now).maps, false);
  assert.deepEqual([MAPS.maps, MAPS.satellite], [true, false]);
  assert.throws(() => policyRules({ ...POLICY, maps: 'yes' }, now), /maps rule/);
});

test('a set made from two drawings is map, facts, location: labelled and credited as maps, never as satellite views', async () => {
  const p = plot(), r = await made(p);
  assert.deepEqual(r.photos.map(x => x.card), ['map', 'facts', 'location']);
  assert.deepEqual(r.photos.map(x => x.alt.en), ['Map drawing, approximate location — Residential Plot 285, Al Shati', 'Plot facts — Residential Plot 285, Al Shati', 'Map drawing of the area, approximate location — Residential Plot 285, Al Shati']);
  assert.match(r.photos[0].alt.ar, /^خريطة مرسومة، الموقع تقريبي — /);
  assert.match(r.photos[2].alt.ar, /^خريطة مرسومة للمنطقة، الموقع تقريبي — /);
  assert.equal(MAP_CREDIT, '© OpenStreetMap contributors');
  assert.equal(cardsKind(r), 'map');
  assert.doesNotMatch(JSON.stringify(r), /satellite|esri|imagery|جوية/i);
  assert.deepEqual(eligibility(p, r, advertiser, now, MAPS), []);
});

/** How far the card is from having this line drawn in the band under the picture: the mean difference per value at the best height (about 4 when it is there, for the JPEG; 13 and more when it is not). */
async function lineGap(card, line) {
  const t = await text({ width: 900, align: 'centre', ...line }), left = Math.round((1080 - t.width) / 2);
  const want = await sharp({ create: { width: t.width, height: t.height, channels: 3, background: C.ink } }).composite([{ input: t.data }]).removeAlpha().raw().toBuffer();
  const { data } = await sharp(card).raw().toBuffer({ resolveWithObject: true });
  let best = Infinity;
  for (let top = 880; top < 1010; top++) {
    let sum = 0;
    for (let y = 0; y < t.height && sum < best * want.length; y++) for (let x = 0; x < t.width * 3; x++) sum += Math.abs(want[y * t.width * 3 + x] - data[((top + y) * 1080 + left) * 3 + x]);
    best = Math.min(best, sum / want.length);
  }
  return best;
}
test('the label and the credit are drawn on the card itself: the words of a map, not those of a satellite view', async () => {
  const p = plot(), set = await cardSet(p, { plot: still(p, 0), area: still(p, 1) });
  const ar = t => ({ text: t, face: 'ar-body', size: 30, color: C.champagne2 }), en = t => ({ text: t, face: 'en-body', size: 22, color: C.sand, dir: 'ltr', letterSpacing: 1.5 });
  const credit = { text: MAP_CREDIT, face: 'en-body', size: 24, color: C.sand, dir: 'ltr', letterSpacing: 1 }, esri = { ...credit, text: 'Imagery: Esri World Imagery', size: 16, color: C.stone };
  const words = { 0: ['خريطة مرسومة، الموقع تقريبي', 'Map drawing, approximate location'], 2: ['خريطة مرسومة للمنطقة، الموقع تقريبي', 'Map drawing of the area, approximate location'] };
  for (const [i, [a, e]] of Object.entries(words)) for (const line of [ar(a), en(e), credit]) assert.ok(await lineGap(set[i].bytes, line) < 8, `card ${i}: ${line.text}`);
  // The measure tells the two apart: the satellite card carries its own words, the map card none of them.
  const sat = await satelliteCard(pics[0], p);
  for (const line of [ar('صورة جوية، الموقع تقريبي'), en('Satellite view, approximate'), esri]) {
    assert.ok(await lineGap(sat, line) < 8, `satellite card: ${line.text}`);
    assert.ok(await lineGap(set[0].bytes, line) > 8, `map card: ${line.text}`);
  }
});

test('the map card is 1080x1350 and shows the drawing whole', async () => {
  const p = plot();
  for (const variant of ['plot', 'area']) {
    const b = await mapCard(await jpeg('#0000ff'), p, { variant }), { data, info } = await sharp(b).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [1080, 1350]);
    const blue = (x, y) => { const o = (y * 1080 + x) * 3; return data[o + 2] > 200 && data[o] < 60; };
    assert.ok([...Array(1080).keys()].filter(x => blue(x, 510)).length >= 956, 'the full width of the drawing');
    assert.ok([...Array(1350).keys()].filter(y => blue(540, y)).length >= 716, 'the full height of the drawing');
  }
});

test('the caption says that the maps are drawings with an approximate location, and names no satellite', async () => {
  assert.match(CARD_NOTE_MAP.en, /maps are drawings.*approximate/);
  assert.match(CARD_NOTE_MAP.ar, /الخرائط مرسومة.*تقريبي/);
  const p = plot(), c = captionFor(p, advertiser, await made(p));
  assert.ok(c.ar.includes(CARD_NOTE_MAP.ar) && c.en.includes(CARD_NOTE_MAP.en));
  for (const n of [CARD_NOTE, CARD_NOTE_TEXT]) assert.ok(!c.en.split('\n').includes(n.en) && !c.ar.split('\n').includes(n.ar));
  assert.doesNotMatch(`${c.ar}\n${c.en}`, /satellite|esri|جوية|photograph/i);
});

test('each rule stops only its own cards: maps false stops the drawings, satellite false stops the satellite stills', async () => {
  const p = plot(), old = plot(STILL), r = await made(p), sat = await made(old);
  assert.deepEqual(sat.photos.map(x => x.card), ['satellite', 'facts', 'location']);
  assert.deepEqual(eligibility(p, r, advertiser, now, MAPS_OFF), ['map_cards_off']);
  assert.deepEqual(eligibility(old, sat, advertiser, now, MAPS), ['satellite_imagery_off'], 'maps: true lets no satellite still in');
  const both = policyRules({ ...POLICY, satellite: true }, now), satOnly = policyRules({ ...POLICY, satellite: true, maps: false }, now);
  assert.deepEqual(eligibility(old, sat, advertiser, now, both), []);
  assert.deepEqual(eligibility(p, r, advertiser, now, satOnly), ['map_cards_off'], 'satellite: true lets no drawing in');
});

test('a card says what its picture is: a satellite card of a drawing, a map card of a still, or one set with both is refused', async () => {
  const rules = policyRules({ ...POLICY, satellite: true }, now), p = plot(), old = plot(STILL), mixed = plot([MAP[0], STILL[1]]);
  const as = (r, card) => ({ ...r, photos: r.photos.map((x, i) => (i ? x : { ...x, card })) });
  assert.ok(eligibility(p, as(await made(p), 'satellite'), advertiser, now, rules).includes('card_media_unverified'));
  assert.ok(eligibility(old, as(await made(old), 'map'), advertiser, now, rules).includes('card_media_unverified'));
  assert.ok(eligibility(p, { ...await made(p), photos: (await made(p)).photos.map((x, i) => (i ? x : { ...x, source: null })) }, advertiser, now, rules).includes('card_media_unverified'), 'a map card names its drawing');
  await assert.rejects(cardSet(mixed, { plot: still(mixed, 0), area: still(mixed, 1) }), /both.*map drawings or both/);
  const r = await made(p), half = { ...r, photos: r.photos.map((x, i) => (i === 2 ? { ...x, source: { ...x.source, url: SITE + STILL[1] } } : x)) };
  assert.ok(eligibility(mixed, half, advertiser, now, rules).includes('card_media_unverified'));
  assert.ok(eligibility(plot([...MAP, STILL[1]]), half, advertiser, now, rules).includes('card_media_unverified'));
});

test('an approval covers its own pictures and words only: a new picture, a new card or a new fact stops the plot by itself', async () => {
  const before = plot(STILL), after = plot(), old = await made(before);
  const wide = policyRules({ ...POLICY, satellite: true }, now); // even with every switch on
  assert.deepEqual(eligibility(before, old, advertiser, now, wide), []);
  assert.ok(eligibility(after, old, advertiser, now, wide).includes('listing_changed_since_review'), 'the approval of the old pictures is none for the drawings');
  const r = await made(after);
  assert.ok(eligibility(plot(MAP, { price: { ...after.price, amount: 3900000 } }), r, advertiser, now, wide).includes('listing_changed_since_review'));
  assert.ok(eligibility(after, { ...r, legalDisclosures: { ...r.legalDisclosures, en: 'Other words.' } }, advertiser, now, wide).includes('caption_changed_since_review'));
  // The approved bytes are the posted bytes: another card at the approved address stops the run.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-mapcard-'));
  try {
    await assert.rejects(photos(r, dir, true, async () => new Response(await jpeg('#ff0000'), { headers: { 'content-type': 'image/jpeg' } })), /changed since visual review/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the picker: with `maps` false the home with photos goes out and the plot never does, on every channel', async () => {
  const p = plot(), r = await made(p);
  const home = { ...plot(), id: 'BONA-Z9', slug: 'home', type: 'villa', images: [1, 2, 3].map(i => ({ src: `/listings/home/0${i}.jpg`, thumb: null, alt: { en: 'Photo', ar: 'صورة' } })) };
  const frames = home.images.map((x, i) => ({ index: i + 1, url: SITE + x.src, sha256: sha256(`f${i}`), width: 1920, height: 1280, alt: x.alt }));
  const photoReview = buildReview(home, advertiser, frames, parseSelection('BONA-Z9:1,2,3'), { reviewedAt: '2026-12-26T09:00:00Z', reviewer: 'fixture' });
  const reviews = { [p.id]: r, [home.id]: photoReview };
  const pick = (channel, rules) => chooseProperty([p, home], reviews, advertiser, [], channel, now, undefined, rules);
  for (const channel of ['instagram', 'facebook', 'tiktok', 'linkedin']) {
    assert.deepEqual(pick(channel, MAPS_OFF).candidates.map(x => x.id), ['BONA-Z9'], channel);
    assert.deepEqual(pick(channel, MAPS).candidates.map(x => x.id), ['BONA-L1', 'BONA-Z9'], `${channel}: once the rule is on`);
  }
  assert.deepEqual(chooseProperty([p], reviews, advertiser, [], 'instagram', now, undefined, MAPS_OFF).listing, null, 'not even when it is the only one');
});

test('the repository: no plot can go out before the owner has approved its new cards, and the homes with photos do not feel the rule', () => {
  const policy = read('marketing/daily/property-policy.json'), register = read('marketing/daily/property-reviews.json'), site = read('src/data/site.json');
  const committed = policyRules(policy, now), everything = policyRules({ ...policy, maps: true }, now);
  assert.deepEqual([committed.maps, committed.satellite], [false, false], '`maps` turns true only in the change that carries the approved cards');
  const own = { ...site.advertiser, phone: site.advertiser.phone ?? site.phone.e164 }; // as src/pages/social-catalogue.json.ts
  // The listing data of the day: the deploy runs this on a file that the sync and the intake write, so nothing here wants a plot to be there.
  for (const l of read('src/data/listings.json')) {
    const r = register[l.id];
    if (r?.status !== 'approved') continue;
    const why = eligibility(l, r, own, now, committed);
    if (r.photos.some(x => x.kind === 'card' && x.source != null)) assert.ok(why.includes('map_cards_off') || why.includes('satellite_imagery_off'), `${l.id}: a card with a picture stays off`);
    else assert.deepEqual(why, eligibility(l, r, own, now, everything), `${l.id}: the same answer with and without the rule`);
  }
});

test('draft and approve: refused while `maps` is false; with it the set is made from the two drawings, with satellite off', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-maps-'));
  try {
    fs.mkdirSync(path.join(root, 'marketing/daily'), { recursive: true });
    const registerFile = path.join(root, 'marketing/daily/property-reviews.json');
    fs.writeFileSync(registerFile, '{}\n');
    let p = plot(), n = 0;
    const images = Object.fromEntries([...MAP, ...STILL].map((k, i) => [k, pics[i % 2]]));
    const fetchImpl = async url => { const u = new URL(url);
      if (u.pathname === '/social-catalogue.json') return Response.json({ version: 1, generatedAt: '2026-12-26T06:00:00Z', advertiser, listings: [p] });
      return images[u.pathname] ? new Response(images[u.pathname], { headers: { 'content-type': 'image/jpeg' } }) : new Response('x', { status: 404 }); };
    const run = async (policy, cards) => {
      fs.writeFileSync(path.join(root, 'marketing/daily/property-policy.json'), JSON.stringify(policy));
      const out = path.join(root, `d${n++}`);
      await draft(['--out', out, '--ids', p.id], { fetchImpl, now, root, log: quiet });
      return approve(['--drafts', path.join(out, 'drafts.json'), '--reviewer', 'x', '--cards', cards], { fetchImpl, now, root, log: quiet });
    };
    const off = await run({ ...POLICY, maps: false }, 'BONA-L1:1,2');
    assert.match(off.refused[0], /policy maps is false/);
    assert.equal(fs.readFileSync(registerFile, 'utf8'), '{}\n', 'nothing written');
    assert.equal(fs.existsSync(path.join(root, 'public')), false, 'no card written');
    const ok = await run(POLICY, 'BONA-L1:1,2');
    assert.deepEqual([ok.written, ok.refused, ok.files.length], [1, [], 3]);
    const r = JSON.parse(fs.readFileSync(registerFile, 'utf8'))['BONA-L1'];
    assert.deepEqual(r.photos.map(x => [x.card, x.source?.url ?? null]), [['map', SITE + MAP[0]], ['facts', null], ['location', SITE + MAP[1]]]);
    assert.deepEqual(eligibility(p, r, advertiser, now, MAPS), []);
    assert.equal((await run(POLICY, 'BONA-L1:1,2')).unchanged, 1, 'the same cards, byte for byte');
    p = plot([...MAP, ...STILL]);
    assert.match((await run(POLICY, 'BONA-L1:3,4')).refused[0], /policy satellite is false/, 'maps: true is no way in for a satellite still');
    assert.match((await run({ ...POLICY, satellite: true }, 'BONA-L1:1,4')).refused[0], /both.*map drawings or both/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('cards made after a draft in the same process keep the brand faces: the contact sheet does not start fontconfig without them', () => {
  // Fontconfig reads its configuration once, at the first text a process draws, so each case needs a process of its own.
  const url = f => JSON.stringify(new URL(f, import.meta.url).href);
  const { FONTCONFIG_FILE, FONTCONFIG_PATH, ...env } = process.env; // set by this test's own imports: the commands start without them
  const hash = first => execFileSync(process.execPath, ['--input-type=module', '-e', `${first}
    const { text } = await import(${url('../social/lib/brand.mjs')});
    const { sha256 } = await import(${url('../social/lib/property-daily.mjs')});
    process.stdout.write(sha256((await text({ text: 'أرض زاوية، الشاطئ', face: 'ar-display', size: 60 })).data));`], { encoding: 'utf8', env });
  const afterDraft = hash(`await import(${url('../social/draft-property-reviews.mjs')});
    const { contactSheet } = await import(${url('../social/lib/property-review.mjs')});
    await contactSheet([{ index: 1, width: 40, height: 30, alt: { en: 'x' }, buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>') }]);`);
  assert.match(afterDraft, /^[a-f0-9]{64}$/);
  assert.equal(afterDraft, hash(''));
});
