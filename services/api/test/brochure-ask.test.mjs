import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectBrochureRequest, anyAsksForBrochure, normalize, askedInBatch } from '../lib/brochure-ask.mjs';

// Fake, generic lines only (the repo is public).
const YES = [
  // English
  'Send me the brochure', 'can you send the brochure please', 'Brochure?', 'do you have a pdf', 'Please share the PDF',
  'I want the catalogue', 'send the fact sheet', 'can I get the floor plan', 'send floor plans', 'pls send brochure of BONA-W003',
  'Could you email me the PDF?', 'can you send me the details', 'please share more info on it, send it here', 'send the plan please',
  'I need the flyer', 'forward me the specs', 'send specifications please', 'ebrochure please', 'any catalog?', 'Hi, I would like the brochure for this one',
  // Arabic, Gulf
  'ارسل لي البروشور', 'ابي البروشور', 'ابغى بروشور', 'ابعثلي البروشور لو سمحت', 'ابعثنا البروشور', 'ارسلنا البروشور',
  'عطني الكتيب', 'عندكم كتالوج؟', 'ابي ملف PDF', 'ممكن البروشور؟', 'ارسل لي التفاصيل', 'ابعث لي المواصفات',
  // Arabic, Levant / Egypt
  'ابعتلي البروشور', 'بدي البروشور', 'ابعتلنا الكتالوج', 'هاتلي البروشور', 'ممكن تبعتلي الملف', 'ترسل لي بروشور العقار؟',
  // diacritics and variants
  'أرسِل لي البروشُور', 'ارسل البروشورة', 'ارسلي بروشر', 'ابغى بي دي اف', 'ارسل ال pdf', 'ابي كروكي', 'ارسل المخطط', 'شاركني المعلومات',
  // Arabic digits and a code
  'ارسل بروشور BONA-W٠٠٣', 'ابي بروشور ٣ غرف',
  // word with a prefix
  'للبروشور', 'والبروشور لو سمحت',
];

const NO = [
  '', '   ', '👍', '😀😀', '🏠📄', 'ok', 'thanks', 'thank you very much', 'شكرا', 'جزاك الله خير', 'تمام',
  'send me the location', 'what is the price', 'details?', 'info', 'more info', 'what are the details', 'السعر كم؟', 'تفاصيل؟',
  'send me the link', 'can you send the link of the page for BONA-W005', 'ارسل لي الرابط', 'ابي الموقع', 'ارسل لي اللوكيشن',
  'Hello! Can I get more info on this?', 'هل يمكنني الحصول على مزيد من المعلومات حول هذا؟',
  'no need for the brochure', 'I already have the brochure', 'no pdf please', 'don\'t send anything', 'not now, thanks',
  'send me the payment plan', 'payment plan pdf please', 'ابي خطة الدفع', 'ارسل جدول الدفعات', 'ابي التقسيط',
  'لا ترسل بروشور', 'ما ابي بروشور', 'مو لازم البروشور', 'لا داعي للملف', 'وصلني البروشور شكرا', 'ارسلت لك رقمي',
  'my number is 0500000000', 'my details: name and email', 'I will send you my details', 'I want to buy a villa', 'عندكم فلل في جدة؟',
  'ابي ارض في مخطط سكني', 'بكم المخطط', 'متى يسلم المشروع', 'can I visit tomorrow', 'ابي موعد معاينة', 'where is it located',
  'photos?', 'can I see the photos', 'ابي صور',
];

test('detector: every YES line asks', () => {
  assert.ok(YES.length >= 40, `positive table has ${YES.length}`);
  for (const t of YES) assert.equal(detectBrochureRequest(t).asked, true, `should ask: ${t}`);
});

test('detector: every NO line does not ask', () => {
  assert.ok(NO.length >= 40, `negative table has ${NO.length}`);
  for (const t of NO) assert.equal(detectBrochureRequest(t).asked, false, `should not ask: ${t}`);
});

test('detector: odd input never throws and never asks', () => {
  for (const t of [null, undefined, 5, {}, [], true]) assert.deepEqual(detectBrochureRequest(t), { asked: false, kind: null, reason: 'empty' });
  assert.equal(detectBrochureRequest('x'.repeat(100_000)).asked, false);
  assert.equal(detectBrochureRequest(`${'a '.repeat(50_000)}brochure`).asked, false, 'text past the cap is not read');
});

test('detector: kinds and reasons', () => {
  assert.deepEqual(detectBrochureRequest('brochure'), { asked: true, kind: 'strong', reason: 'strong_word' });
  assert.equal(detectBrochureRequest('send details').kind, 'weak');
  assert.equal(detectBrochureRequest('details').reason, 'weak_without_send_verb');
  assert.equal(detectBrochureRequest('hello').reason, 'no_word');
  assert.equal(detectBrochureRequest('no need for the brochure').reason, 'never');
});

test('detector: known misses stay misses (a doubt is a no)', () => {
  assert.equal(detectBrochureRequest('no thanks, but send me the brochure').asked, false);
  assert.equal(detectBrochureRequest('send the brochure and the payment plan').asked, false);
});

test('anyAsksForBrochure and normalize', () => {
  assert.equal(anyAsksForBrochure(['hello', 'send the brochure']), true);
  assert.equal(anyAsksForBrochure(['hello', 'thanks']), false);
  assert.equal(anyAsksForBrochure(null), false);
  assert.equal(normalize('أرسِل ٣'), 'ارسل 3');
});

/* ---------------- fix round 1: acknowledgements, first-person sends, order inside a batch ---------------- */

const NO_R1 = [
  'Thanks for the brochure', 'thanks for the pdf', 'thank you for sending the brochure', 'thx for the catalogue', 'I will send you the PDF', "I'll send you the brochure",
  'I sent you the pdf', 'I have sent the brochure', 'got the brochure', 'received the pdf', "I can't open the pdf", 'cannot open the brochure', 'I already got the brochure',
  'ارسلتلك الملف', 'ارسلتك الملف', 'بعثتلك البروشور', 'ارسلت لك البروشور', 'وصلني البروشور', 'وصل البروشور', 'استلمت الملف', 'شكرا على البروشور', 'شكراً على الملف', 'مشكور على الكتيب', 'جزاك الله خير على البروشور',
  'التصميم ملفت', 'ملفي في البنك جاهز', 'الملف الشخصي', 'رقم هاتفي للتفاصيل', 'هاتفي للمعلومات', 'ساوصل لك الملف', 'راح ارسل لك الملف', 'ابعثلك الملف',
];
const YES_R1 = ['ابي کتیب', 'ارسل لي کتالوج', 'thanks, send me the brochure', 'thank you, can you send the pdf', 'شكرا ارسل لي البروشور', 'send the brochure, my number is 0500000000', 'هاتلي البروشور', 'هات التفاصيل'];

test('R1 B1/C5: acknowledgements, thank-yous and "I send" lines are not asks; the Persian-keyboard letters fold; no positive flips', () => {
  assert.ok(NO_R1.length >= 20);
  for (const t of NO_R1) assert.equal(detectBrochureRequest(t).asked, false, `should not ask: ${t}`);
  for (const t of YES_R1) assert.equal(detectBrochureRequest(t).asked, true, `should ask: ${t}`);
});

test('R1 B2: inside one batch the LAST ask-or-refusal decides; a thank-you or a plain line in between changes nothing', () => {
  const m = (ts, text, direction = 'in') => ({ direction, ts, text });
  assert.equal(askedInBatch([m(1, 'send me the brochure'), m(2, 'no need')]), false, 'ask, then refusal = not asked');
  assert.equal(askedInBatch([m(1, 'no need'), m(2, 'send me the brochure')]), true, 'refusal, then ask = asked');
  assert.equal(askedInBatch([m(1, 'send me the brochure'), m(2, 'thanks'), m(3, 'ok')]), true, 'a thank-you is no withdrawal');
  assert.equal(askedInBatch([m(1, 'ابي البروشور'), m(2, 'لا داعي')]), false);
  assert.equal(askedInBatch([m(2, 'send me the brochure'), m(1, 'no need')]), true, 'time order, not list order');
});

test('R1 C5: long hostile inputs stay fast', () => {
  const inputs = ['a'.repeat(100_000), ' '.repeat(100_000), 'i have '.repeat(20_000), 'already '.repeat(20_000), 'ال'.repeat(50_000), 'ـ'.repeat(100_000), '​'.repeat(100_000), 'ك '.repeat(50_000)];
  const t0 = performance.now();
  for (const t of inputs) detectBrochureRequest(t);
  assert.ok(performance.now() - t0 < 500, `took ${performance.now() - t0} ms`);
});

/* ---------------- fix round 2: S4 + S5 + Claude C7 (an acknowledgement cancels only its own clause) ---------------- */

// The reviewer's 11 listed clear asks, plus 8 more of the same kind (the report lists 11 of its 19).
const ASKS_R2 = [
  'وصلني الرابط بس ابي البروشور', 'شكرا، ابي البروشور', 'مشكور، ممكن البروشور؟', 'تسلم، ابي الكتيب', 'يعطيك العافيه ابي ملف المشروع', 'وصلني السعر، ابي البروشور',
  'Thanks! Can I get the brochure?', 'thanks, I want the brochure', 'thank you. brochure please', 'I saw the photos, do you have a brochure?', 'got the price, now the brochure please',
  'شكرا لك، لو سمحت ارسل لي البروشور', 'جزاك الله خير ابغى الكتالوج', 'وصلتني الصور لكن ابي الملف', 'استلمت الرابط، ودي بالبروشور', 'thanks a lot, could I have the pdf?',
  'received the link, however I need the brochure', 'thank you so much, please share the catalogue', 'I got the location but I want the brochure',
  'وصلني الرابط لكن ارسل لي البروشور', 'Thanks for the link, can I have the brochure please',
];
const NOT_ASKS_R2 = [
  'وصلني البروشور ارسل لي الموقع', 'وصلني البروشور شكرا', 'I can send the details', 'I could send you my details', 'اقدر ارسل لك التفاصيل', 'ممكن ارسل لك الموقع', 'برسل لك رقمي',
  'Thanks for the brochure', 'thanks for the pdf', 'thank you for the brochure, send me the location', 'استلمت الملف شكرا', 'شكرا على الكتالوج',
  'I got the brochure, thanks', 'received the pdf', 'I can\'t open the pdf', 'وصل الملف', 'شكرا ارسل لي الموقع',
];

test('R2 C7/S5: polite and "got it" openers never cancel an ask of its own (all clear asks are asks)', () => {
  assert.ok(ASKS_R2.length >= 19);
  for (const t of ASKS_R2) assert.equal(detectBrochureRequest(t).asked, true, `should ask: ${t}`);
});

test('R2 S4: an acknowledged document, or "I can send", is not an ask; the line after it must have its own document word', () => {
  assert.ok(NOT_ASKS_R2.length >= 12);
  for (const t of NOT_ASKS_R2) assert.equal(detectBrochureRequest(t).asked, false, `should not ask: ${t}`);
});

/* ---------------- follow-up F1 (Claude C13, Codex C1/C2): an acknowledgement in EITHER word order, possession with words in between ---------------- */

// The reviewer's 22 probe lines that turned into asks at 5c211f79 (Codex C1/C2 lines among them). All were "no" before.
const ACKS_F1 = [
  'Thanks for sending me the brochure', 'البروشور وصلني شكرا', 'I already have a copy of the brochure', 'thanks for sending over the brochure',
  'thanks for sharing the brochure', 'the brochure is great, thanks', 'brochure received', 'brochure received, thanks', 'got it, the pdf is clear',
  'nice brochure thank you', 'the pdf opened fine thanks', 'thanks, the brochure helps a lot', 'البروشور وصلني', 'البروشور وصل', 'الملف وصل شكرا',
  'الملف وصلني', 'البروشور حلو شكرا', 'البروشور تمام شكرا', 'شكرا البروشور واضح', 'الله يعطيك العافيه البروشور وصل', 'already have a copy of the pdf',
  'I have already seen the brochure',
];
// The reviewer's other probe lines that must not ask (the last four asked before AND after 5c211f79).
const NOT_ASKS_F1_PROBE = [
  'thank you for sending the brochure', 'thanks for the brochures', 'I received your brochure', 'received your brochure thanks', 'thank you for the pdf file',
  'thanks for the catalogue', 'thanks for the floor plan', 'thanks for the floor plans', 'Thank you for the brochure!', 'many thanks for the brochure',
  'thank you very much for the brochure', 'شكرا على البروشور', 'مشكور على الملف', 'وصلني البروشور', 'وصل البروشور', 'استلمت البروشور', 'تم الاستلام شكرا',
  'شكرا عالبروشور', 'يعطيك العافيه على البروشور', 'I already have the brochure', 'I already have a copy', 'I have the brochure already',
  'I already got a brochure from your colleague', 'I already received the brochure yesterday', 'I have got the brochure', "I've got the brochure",
  'already saw the pdf', 'I already have the brochure from another agent', 'عندي البروشور',
  'تم استلام البروشور', 'i already downloaded the brochure', 'عندي نسخه من البروشور', 'البروشور عندي',
];
// More of the same kind: the acknowledged document first, then a request for ANOTHER thing (S4 in the other word order).
const NOT_ASKS_F1_MORE = [
  'the brochure is great, send me the location', 'brochure received, please send the location', 'the pdf looks very clear, can you send the price',
  'البروشور وصلني ارسل لي الموقع', 'الملف تمام، ابي الموقع', 'البروشور واضح ابي اشوف الفيلا', 'I have a copy of the brochure', 'thanks for forwarding me the pdf',
  'got it thanks', 'the brochure is received', 'البروشور معي',
];
// Asks that must stay asks next to an acknowledgement: a request word and a document word of their own.
const ASKS_F1 = [
  'can I have the brochure', 'may I have the pdf', 'وصلني الرابط بس ابي البروشور', 'brochure please', 'send me the brochure', 'ابي البروشور', 'ارسل لي البروشور',
  'عندك بروشور؟', 'do you have a brochure?', 'thanks, send me the brochure please', 'the brochure is great, now send me the floor plan please',
  'البروشور وصلني، ابي الكتالوج', 'can I have a copy of the brochure', 'thanks. brochure?', 'thanks for the link, I need the brochure',
];

test('F1: an acknowledgement in either word order, or "already have / seen ... brochure", is not an ask (the probe lines)', () => {
  assert.equal(ACKS_F1.length, 22);
  for (const t of ACKS_F1) assert.equal(detectBrochureRequest(t).asked, false, `should not ask: ${t}`);
  for (const t of NOT_ASKS_F1_PROBE) assert.equal(detectBrochureRequest(t).asked, false, `should not ask: ${t}`);
  for (const t of NOT_ASKS_F1_MORE) assert.equal(detectBrochureRequest(t).asked, false, `should not ask: ${t}`);
});

test('F1: a request word with its own document word still asks after an acknowledgement', () => {
  for (const t of ASKS_F1) assert.equal(detectBrochureRequest(t).asked, true, `should ask: ${t}`);
  assert.equal(detectBrochureRequest('I have already seen the brochure').reason, 'never', 'possession is a refusal (it withdraws an earlier ask)');
  assert.equal(detectBrochureRequest('brochure received').reason, 'ack', 'an acknowledgement is not a withdrawal');
});

/* ---------------- follow-up F2 (Claude C14, Codex C3): "I can send / share" is judged per clause ---------------- */

// The reviewer's 6 clear asks missed at 5c211f79 (Codex C3 first), its 2 more probe asks (missed before and after), and more of the kind.
const ASKS_F2 = [
  'Please send me the brochure so I can share it with my family', 'send me the brochure so I can share it with my wife',
  'could you send me the pdf so I could forward it', 'ارسل لي البروشور عشان اقدر ارسله لزوجي', 'ارسل البروشور برسله لاخوي',
  "I can't open the brochure, can you send it again?",
  'send the brochure, I will share it with my husband', 'cannot open the pdf please resend',
  'can you send me the brochure so I can send it to my wife', 'I will send you my details, send me the brochure', 'ارسل لي البروشور وانا ارسل لك رقمي',
  "I can't open the pdf, please send it again",
];
// The client's own send with the document in THAT clause, or a "can't open" with no document word or no resend: still no ask.
const NOT_ASKS_F2 = [
  'الملف راح ارسله لك', 'I will send you the brochure and the floor plan', "I can't open the pdf, send me the location", "I can't open it, send it again",
  'I can share the brochure with my wife', 'I will forward the pdf to my husband', 'اقدر ارسل البروشور لزوجتي', 'برسل البروشور لاخوي',
];

test('F2: a client-send clause cancels only itself; a request to us in another clause asks', () => {
  for (const t of ASKS_F2) assert.equal(detectBrochureRequest(t).asked, true, `should ask: ${t}`);
  for (const t of NOT_ASKS_F2) assert.equal(detectBrochureRequest(t).asked, false, `should not ask: ${t}`);
  assert.deepEqual(detectBrochureRequest("I can't open the brochure, can you send it again?"), { asked: true, kind: 'strong', reason: 'resend' });
});

test('F2: the client-send clause cut stays fast on long hostile inputs', () => {
  const inputs = ['i can share '.repeat(10_000), 'i will send you '.repeat(10_000), 'برسل '.repeat(20_000), `${'x'.repeat(1_990)} i can send`, "can't open the pdf send it ".repeat(5_000)];
  const t0 = performance.now();
  for (const t of inputs) detectBrochureRequest(t);
  assert.ok(performance.now() - t0 < 500, `took ${performance.now() - t0} ms`);
});

test('F1: possession and acknowledgement spans stay fast on long hostile inputs', () => {
  const inputs = ['already have '.repeat(10_000), 'i have a copy of '.repeat(5_000), 'brochure is '.repeat(10_000), 'البروشور وصل '.repeat(10_000), 'thanks for sending me '.repeat(5_000)];
  const t0 = performance.now();
  for (const t of inputs) detectBrochureRequest(t);
  assert.ok(performance.now() - t0 < 500, `took ${performance.now() - t0} ms`);
});
