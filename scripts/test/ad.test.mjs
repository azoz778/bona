// Listing ads (/bona-ad): number words, the script lint (facts only from the listing), the
// timeline, the HyperFrames project and the caption. No network, no render, no voice.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from '../social/lib/fonts.mjs';
import { arabicNumberWords, priceWords, priceDigits } from '../social/lib/ad-words.mjs';
import { adScriptProblems, listingProblems, norm, quotedFromListing, spoken, priceParts } from '../social/lib/ad-script.mjs';
import { timeline, xFor, projectFiles, MIN_SCENE, MIN_PRICE, MIN_END } from '../social/lib/ad-hyperframes.mjs';
import { captionFor, endLines, hyperframesEnv, layoutProblems, DISCLOSURE_AR, OFFPLAN_NOTE_AR } from '../social/make-ad.mjs';

const clone = (x) => JSON.parse(JSON.stringify(x));
const SCRIPT = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'marketing/video/ads/BONA-W022.json'), 'utf8'));
const STYLE = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'marketing/video/ad-style.json'), 'utf8'));

// A fixture listing in the shape of src/data/listings.json (the test never reads the live file).
const L = {
  id: 'BONA-W022', slug: 'seafront-villa-al-lulu-north-obhur', status: 'available', category: 'buy', type: 'villa',
  title: { en: 'Seafront Villa', ar: 'فيلا على البحر، حي اللؤلؤ، أبحر الشمالية' },
  location: { district: { ar: 'حي اللؤلؤ، أبحر الشمالية', en: "Al-Lulu', North Obhur" }, city: { ar: 'جدة', en: 'Jeddah' }, country: { ar: 'المملكة العربية السعودية', en: 'Saudi Arabia' }, countryCode: 'SA' },
  price: { amount: 11000000, currency: 'SAR', from: false, onRequest: false },
  highlights: { ar: ['على البحر مباشرة', 'مسبح خاص', 'حديقة منسقة بالنخيل', 'شرفات وتراسات', 'أرضيات تيراكوتا وجسور خشبية'] },
  description: { ar: 'فيلا من دورين تقع مباشرة على البحر في حي اللؤلؤ بأبحر الشمالية، وتطل على المرسى والضفة المقابلة. ويقع المسبح الخاص بين المنزل والبحر.\n\nيغلب على التصميم الداخلي الطابع المتوسطي.' },
  images: Array.from({ length: 10 }, (_, i) => ({ src: `/listings/seafront-villa-al-lulu-north-obhur/${String(i + 1).padStart(2, '0')}.jpg`, alt: { ar: i === 4 ? 'الحديقة والمرسى' : 'صورة' } })),
  licence: null,
};

test('number words: the forms the voice reads', () => {
  assert.equal(arabicNumberWords(11000000), 'أحد عشر مليون');
  assert.equal(arabicNumberWords(3200000), 'ثلاثة ملايين ومئتي ألف');
  assert.equal(arabicNumberWords(2000000), 'مليونين');
  assert.equal(arabicNumberWords(1450000), 'مليون وأربعمئة وخمسين ألف');
  assert.equal(arabicNumberWords(708164), 'سبعمئة وثمانية آلاف ومئة وأربعة وستين');
  assert.equal(arabicNumberWords(990000), 'تسعمئة وتسعين ألف');
  assert.equal(arabicNumberWords(21), 'واحد وعشرين');
  assert.equal(priceWords({ amount: 11000000, currency: 'SAR' }), 'أحد عشر مليون ريال');
  assert.equal(priceDigits({ amount: 11000000 }), '11,000,000');
  assert.throws(() => priceWords({ amount: null, currency: 'SAR', onRequest: true }), /no fixed price/);
  assert.throws(() => priceWords({ amount: 5, currency: 'XYZ' }), /unknown currency/);
  assert.throws(() => arabicNumberWords(1.5));
});

test('quotes: a line must be word for word in the listing text', () => {
  assert.equal(norm('حي اللؤلؤ، أبحر الشمالية.'), 'حي اللؤلؤ أبحر الشمالية');
  assert.ok(quotedFromListing('فيلا على البحر', L));
  assert.ok(quotedFromListing('بين المنزل والبحر', L));
  assert.ok(quotedFromListing('مسبح|خاص', L), 'a | break is not part of the quote');
  assert.ok(!quotedFromListing('فيلا فاخرة على البحر', L), 'an added word is refused');
  assert.ok(!quotedFromListing('مسبح خاص ومدفأ', L));
  assert.ok(!quotedFromListing('حر', L), 'part of a word is not a quote');
});

test('the W022 script passes the lint against its listing', () => {
  assert.deepEqual(adScriptProblems(SCRIPT, L), []);
  assert.equal(spoken(SCRIPT.scenes['price-tiktok'].say, L), 'بسعر أحد عشر مليون ريال.');
  const lux = clone(L); lux.highlights.ar.push('تشطيبات فاخرة');
  const s = clone(SCRIPT); s.scenes.garden.say = 'تشطيبات فاخرة وحديقة منسقة.';
  assert.deepEqual(adScriptProblems(s, lux), [], 'luxury is fine when the listing says it');
  const room = clone(SCRIPT); room.scenes.garden.say = 'الطابق الأول بحديقة منسقة.';
  assert.deepEqual(adScriptProblems(room, L), [], '"first floor" is not a claim');
  const kids = clone(SCRIPT); kids.scenes.garden.say = 'حديقة منسقة للأطفال.';
  assert.deepEqual(adScriptProblems(kids, L), [], '"فال" inside a word is not licence talk');
});

test('lint refuses what an ad must never carry', () => {
  const cases = [
    [(s) => { s.scenes.pool.lines[0] = 'مسبح خاص مدفأ'; }, /not word for word/],
    [(s) => { s.scenes.pool.say = 'مسبح خاص بطول 12 متراً.'; }, /digit/],
    [(s) => { s.scenes['price-tiktok'].say = 'بسعر مناسب.'; }, /\{price\} exactly once/],
    [(s) => { s.scenes.pool.say = 'بسعر {price}.'; }, /only the price scene/],
    [(s) => { s.scenes.garden.say = 'بونا مرخصة من الهيئة.'; }, /licence claim/],
    [(s) => { s.cta.say = 'تقييم مجاني لعقارك.'; }, /free offer/],
    [(s) => { s.cta.say = 'رخصة فال معنا.'; }, /licence talk/],
    [(s) => { s.scenes['hook-reels'].shots[0].image = 3; }, /different photos/],
    [(s) => { s.scenes.pool.shots[0].image = 11; }, /image must be 1\.\.10/],
    [(s) => { s.scenes.pool.shots[0].focus = [0.5, 1.4]; }, /focus/],
    [(s) => { s.cuts.tiktok = ['pool', 'garden', 'price-tiktok']; }, /first scene must be a hook/],
    [(s) => { s.cuts.reels = ['hook-reels', 'pool-reels', 'inside']; }, /exactly one price scene/],
    [(s) => { s.cuts.tiktok.push('pool'); }, /used twice/],
    [(s) => { s.kind = 'walkthrough'; }, /kind must be/],
    [(s) => { s.scenes.pool.lines = ['مسبح خاص']; }, /takes 2 lines/],
    [(s) => { s.scenes.garden.say = 'أفضل صفقة في جدة.'; }, /unverifiable claim/],
    [(s) => { s.scenes.garden.say = 'فرصة لا تتكرر.'; }, /unverifiable claim/],
    [(s) => { s.scenes.garden.say = 'فيلا فاخرة على البحر.'; }, /calls it luxury/],
    [(s) => { s.scenes.garden.say = 'بأفضل موقع على البحر.'; }, /unverifiable claim/],
    [(s) => { s.scenes.garden.say = 'وفخامة على البحر.'; }, /calls it luxury/],
    [(s) => { s.cta.say = 'فخامة تنتظرك، احجز على واتساب.'; }, /cta: say calls it luxury/],
    [(s) => { s.scenes.garden.say = 'بأقل من مليون للمتر.'; }, /money outside the price scene/],
    [(s) => { s.scenes['price-tiktok'].say = 'بسعر {price} فقط بدل مليون.'; }, /money words besides/],
    [(s) => { s.scenes['<b>'] = clone(s.scenes.garden); }, /scene name is lowercase/],
    [(s) => { s.scenes.cta = clone(s.scenes.garden); }, /not "cta"/],
    [(s) => { s.scenes.garden.say = 'تدفع بالريال.'; }, /money outside the price scene/],
  ];
  for (const [mutate, re] of cases) {
    const s = clone(SCRIPT);
    mutate(s);
    const p = adScriptProblems(s, L);
    assert.ok(p.some((x) => re.test(x)), `expected ${re} in ${JSON.stringify(p)}`);
  }
});

test('listing gate: no fixed price, too few photos, AI-made images', () => {
  assert.deepEqual(listingProblems(L), []);
  assert.match(listingProblems({ ...L, price: { onRequest: true, amount: null, currency: 'SAR' } }).join(), /no fixed price/);
  assert.match(listingProblems({ ...L, images: L.images.slice(0, 3) }).join(), /at least 4/);
  assert.match(listingProblems({ ...L, status: 'sold' }).join(), /not available/);
  assert.match(listingProblems(null).join(), /not found/);
  assert.match(listingProblems({ ...L, category: 'rent' }).join(), /rent listings/);
  assert.match(listingProblems({ ...L, photoNote: { ar: 'تصورات معمارية مقدمة لهذه الفيلا.', en: 'Architectural visualisations.' } }).join(), /photo note/);
  const ai = clone(L); ai.images[2].src = 'https://tk-storage.azoz.uk/x/aiease_123.jpg';
  assert.match(adScriptProblems(SCRIPT, ai).join('\n'), /made with an AI tool/);
});

test('a "from" price is said as one', () => {
  const from = { ...L, price: { ...L.price, from: true } };
  assert.equal(spoken('بسعر {price}.', from), 'بسعر ابتداءً من أحد عشر مليون ريال.');
  assert.equal(spoken('تبدأ الأسعار من {price}.', from), 'تبدأ الأسعار من أحد عشر مليون ريال.');
  assert.equal(spoken('بثمن {price}.', from), 'بثمن ابتداءً من أحد عشر مليون ريال.', 'a word ending in من is not "from"');
  assert.equal(spoken('تبدأ من: {price}.', from), 'تبدأ من: أحد عشر مليون ريال.');
  assert.equal(spoken('بسعر {price}.', L), 'بسعر أحد عشر مليون ريال.');
  assert.equal(priceParts(from).label, 'ابتداءً من');
});

test('layout gate: errors, safe zones and a cut-short report block; notes do not', () => {
  const r = { lint: { findings: [{ code: 'x', severity: 'warning' }] },
    layout: { findings: [{ code: 'outside_safe_zone', severity: 'warning', selector: '.fine' }] },
    motion: { findings: [{ code: 'y', severity: 'error' }] } };
  const g = layoutProblems(r);
  assert.equal(g.blocking.length, 2);
  assert.equal(g.notes.length, 1);
  assert.match(layoutProblems({ layout: { findings: [], truncated: true } }).blocking.join(), /stopped early/);
  assert.deepEqual(layoutProblems({ layout: { findings: [] } }), { blocking: [], notes: [] });
  assert.match(layoutProblems(null).blocking.join(), /no check report/);
  assert.match(layoutProblems({ ok: false, error: { message: 'browser crashed' } }).blocking.join(), /check failed: browser crashed/);
  assert.match(layoutProblems({ ok: false, layout: { findings: [] } }).blocking.join(), /not ok/);
});

test('HyperFrames runs without our keys and without telemetry', () => {
  const e = hyperframesEnv({ ELEVENLABS_API_KEY: 'k', GH_TOKEN: 't', BONA_SECRET: 's', PATH: '/bin', HOME: '/h' });
  assert.deepEqual(Object.keys(e).sort(), ['DO_NOT_TRACK', 'HOME', 'HYPERFRAMES_NO_TELEMETRY', 'HYPERFRAMES_NO_UPDATE_CHECK', 'PATH']);
});

test('timeline: voice sets the length, with floors per scene', () => {
  const scenes = [{ name: 'a', type: 'hook' }, { name: 'b', type: 'two' }, { name: 'p', type: 'price' }];
  const tl = timeline(scenes, { a: 4, b: 1, p: 2 }, 2);
  assert.equal(tl.scenes[0].dur, 4.6);
  assert.equal(tl.scenes[1].dur, MIN_SCENE);
  assert.equal(tl.scenes[2].dur, MIN_PRICE);
  assert.equal(tl.scenes[1].start, 4.6);
  assert.equal(tl.end.start, 4.6 + MIN_SCENE + MIN_PRICE);
  assert.equal(tl.end.dur, MIN_END);
  assert.equal(tl.total, Math.round((tl.end.start + MIN_END) * 1000) / 1000);
});

test('xFor keeps the 9:16 window inside the photo', () => {
  const p = { w: 1600, h: 1200 }; // cover width 2560
  assert.equal(xFor(p, 0.5), 540 - 1280);
  assert.equal(xFor(p, 0), 0, 'no gap at the left edge');
  assert.equal(xFor(p, 1), 1080 - 2560, 'no gap at the right edge');
});

test('project: offline, one composition per scene, end card carries the advertiser', () => {
  const look = STYLE.looks[STYLE.defaultLook];
  const scenes = SCRIPT.cuts.tiktok.map((n) => ({ name: n, type: SCRIPT.scenes[n].type, lines: SCRIPT.scenes[n].lines,
    shots: SCRIPT.scenes[n].shots.map((s) => ({ ...s, file: `assets/photos/p${s.image}.jpg`, w: 1600, h: 1200 })) }));
  const dur = Object.fromEntries(scenes.map((s) => [s.name, 3]));
  const tl = timeline(scenes, dur, 2);
  const files = projectFiles({ title: 't', tl, end: endLines(L), look, price: priceParts(L), voice: [{ id: 'v1', file: 'assets/voice/a.wav', at: 0.25, dur: 3 }], music: null });
  assert.deepEqual(Object.keys(files).sort(), ['compositions/s1.html', 'compositions/s2.html', 'compositions/s3.html', 'compositions/s4.html', 'compositions/s5.html', 'compositions/s6.html', 'index.html']);
  const all = Object.values(files).join('\n');
  assert.ok(!/https?:\/\//.test(all), 'no network URL in the project');
  assert.match(files['compositions/s6.html'], /المُعلن: عبدالعزيز زيدان · رخصة فال 1100313556/);
  assert.match(files['compositions/s6.html'], new RegExp(DISCLOSURE_AR.replace('.', '\\.')));
  assert.ok(!/بونا مرخص/.test(all));
  assert.match(files['compositions/s5.html'], /id="s5-d0"/, 'price digits roll');
  assert.match(files['compositions/s1.html'], /فيلا/, 'hook title is in frame 0');
});

test('caption: listing facts, WhatsApp, advertiser, AI-voice line last; licence line only with a number', () => {
  const c = captionFor(L);
  assert.ok(c.endsWith(DISCLOSURE_AR));
  assert.match(c, /11,000,000/);
  assert.match(c, /المُعلن: عبدالعزيز زيدان/);
  assert.ok(!/ترخيص الإعلان/.test(c), 'no licence line without a number (owner waiver 2026-10-05)');
  const lic = { ...L, licence: { adNumber: '7200123456', adExpiry: '2099-01-01' } };
  assert.match(captionFor(lic), /رقم ترخيص الإعلان العقاري: 7200123456/);
  assert.match(endLines(lic).fine.join('\n'), /7200123456/);
  const op = { ...L, category: 'off-plan' };
  assert.ok(captionFor(op).includes(OFFPLAN_NOTE_AR) && endLines(op).fine.join('\n').includes(OFFPLAN_NOTE_AR), 'off-plan: delivery + images note');
  assert.ok(!captionFor(L).includes(OFFPLAN_NOTE_AR));
});
