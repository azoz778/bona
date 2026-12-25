/**
 * The code stop-word check (DESIGN §4.1 "It does not rest on the model alone", critic round 2 #7;
 * DESIGN §9.2 step 12; PLAN T12 test 7b). Pure: no model, no store.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchStopWords, normalise, STOP_PHRASES, STOP_WORDS, STOP_ALONE, DATA_PHRASES, PERSON_PHRASES, BARE_STOP_MAX_WORDS } from '../lib/stop-words.mjs';

test('stop words: normalising folds alef/hamza forms, taa marbuta, alef maqsura, tatweel, marks and case', () => {
  assert.equal(normalise('إيقاف'), 'ايقاف');
  assert.equal(normalise('أآإٱا'), 'ااااا');
  assert.equal(normalise('سياسة الخصوصية'), 'سياسه الخصوصيه');
  assert.equal(normalise('عليّ'), 'علي');
  assert.equal(normalise('الـــرد'), 'الرد');
  assert.equal(normalise('عَلى'), 'علي');
  assert.equal(normalise('  STOP  Replying '), 'stop replying');
  assert.equal(normalise(null), '');
});

test('stop words: the table (DESIGN §4.1), each list with its kind', () => {
  const cases = [
    // [text, expected kind or null]
    ['إيقاف', 'stop'],
    ['ايقاف!', 'stop'],
    ['ايقاف الرسائل', 'stop'],
    ['الصك عليه إيقاف؟', null],
    ['عندي إيقاف خدمات', null],
    ['stop', 'stop'],
    ['Stop!', 'stop'],
    // T12 r1: the bare «وقف» / «توقف» are real-estate words; only their phrase forms stop.
    ['وقف', null],
    ['الأرض وقف؟', null],
    ['توقف المشروع؟', null],
    ['متى توقف البناء', null],
    ['توقف لو سمحت', null],
    ['وقف الرد', 'stop'],
    ['وقف الرد لو سمحت', 'stop'],
    ['كفى', 'stop'],
    ['please stop replying to me', 'stop'],
    ['stop messaging me, I found a house', 'stop'],
    ["don't message me again", 'stop'],
    ['do not contact me', 'stop'],
    ['unsubscribe', 'stop'],
    ['لا ترد عليّ', 'stop'],
    ['لا تراسل هذا الرقم', 'stop'],
    ['توقف عن الرد', 'stop'],
    ['لا تتواصل معي', 'stop'],
    ['احذف بياناتي', 'deletion'],
    ['delete my data please', 'deletion'],
    ['remove my data', 'deletion'],
    ['erase my data', 'deletion'],
    ['delete my number', 'deletion'],
    ['امسح بياناتي', 'deletion'],
    ['حذف بياناتي', 'deletion'],
    ['احذفوا رقمي', 'deletion'],
    ['سياسة الخصوصية', 'privacy'],
    ['what is your privacy policy?', 'privacy'],
    ['what do you do with my personal data', 'privacy'],
    ['PDPL', 'privacy'],
    ['my data', 'privacy'],
    ['بياناتي الشخصية وين تروح؟', 'privacy'],
    ['معلوماتي الشخصية', 'privacy'],
    ['حماية البيانات', 'privacy'],
    ['خصوصيتي مهمة', 'privacy'],
    // Everyday enquiry text: never a match (DESIGN §4.1 "NOT the bare words …").
    ['does the bus stop near the villa?', null],
    ['هل يوجد موقف سيارات خاص بالفيلا؟', null],
    ['is it privately owned?', null],
    ['أبي فيلا فيها خصوصية', null],
    ['هذه بياناتي: محمد، ميزانيتي 3 مليون', null],
    ['this is my number, call me', null],
    ['privacy', null],
    ['خصوصية', null],
    ['بياناتي', null],
    ['رقمي', null],
    ['my number', null],
    ['nonstop flights to Jeddah?', null],
    ['stopover', null],
    ['', null],
  ];
  for (const [text, kind] of cases) {
    const m = matchStopWords(text);
    assert.equal(m?.kind ?? null, kind, `"${text}"`);
  }
});

/** Every message of `list` gives `kind` (null = no stop). */
const all = (list, kind) => { for (const t of list) assert.equal(matchStopWords(t)?.kind ?? null, kind, `"${t}"`); };

test('stop words: the usual Arabic "do not message me" (bona.u04.msg.1), said to a man, a woman or a team, with "any more" and courtesies', () => {
  all([
    'لا تراسلني', 'لا تراسليني', 'لا تراسلوني', 'لا تراسلون', 'لا تراسلونا', 'لا تُراسلني!', 'لو سمحت لا تراسلني', 'لا تراسلوني مرة ثانية',
    'لا عاد تراسلني', 'لا عاد تراسلوني لو سمحتوا', 'خلاص لا تراسلني، اشتريت بيت',
    'لا تتواصلون معي', 'لا تتواصلوا معي', 'لا تتواصلي معي', 'أوقفوا الرسائل', 'وقفوا الرسايل', 'اوقف الرسائل لو سمحت', 'وقف الرسائل',
    // "do not send to me": only as the whole message, with courtesies.
    'لا ترسل لي', 'لا ترسلي لي', 'لا ترسلون لي', 'لا ترسلوا لي', 'لا ترسل لي رسائل', 'لا ترسلون لي أي رسائل', 'لا ترسل لي شي', 'لا عاد ترسلون لي',
    'السلام عليكم، لو سمحت لا ترسل لي مرة ثانية',
    // The formal forms, alone.
    'يرجى عدم التواصل', 'أرجو عدم التواصل معي مرة أخرى', 'الرجاء عدم المراسلة', 'إلغاء الاشتراك', 'ابغى الغاء الاشتراك', 'ما ابي رسائل', 'ما أبغى رسائلكم', 'أوقفوا', 'أوقف لو سمحت',
    'stop texting me', 'please stop sending me messages',
    // Writing is refused, a call is wanted: the assistant stops and a person takes it, which is what he asks for.
    'لا تراسلني، اتصل علي', "Don't message, just call me",
  ], 'stop');
  all(['يرجى عدم التواصل لغير الجادين', 'اعتذر عن عدم التواصل', 'ما ابغى الغاء الاشتراك', 'ما ابي رسائل صوتية', 'أوقفوا البناء؟'], null);
});

test('stop words: "do not send photos" is about photos, and a bare "do not send" may answer "shall I send it?": no stop by code', () => {
  all([
    'لا ترسل صور', 'لا ترسل لي صور', 'لا ترسلون لي صور، أبي الموقع بس', 'لا ترسل أراضي', 'لا ترسل لي رسائل صوتية', 'لا ترسل لي إلا الموقع',
    'لا ترسل لي رسائل هنا، ارسل على الايميل', 'لا ترسل', 'لا ترسلون', 'لا ترسل البروشور', 'no photos', 'stop sending photos', 'stop sending me photos', 'stop sending land plots',
  ], null);
});

test('stop words: a question why the answers stopped is a client who wants an answer (bona.u04.ai.3)', () => {
  all([
    'ليش وقف الرد؟', 'ليش وقف الرد', 'ليه وقف الرد', 'لماذا لا ترد', 'لماذا لا ترد على رسائلي', 'ليش لا ترد علي؟', 'ليش انت لا ترد', 'هل وقف الرد؟', 'وش سبب إيقاف الرد؟',
    'ليش لا تراسلني؟', 'ليش لا تتواصل معي', 'لا ترد علي ليش؟', 'وقف الرد ليش', 'السلام عليكم، ليش وقف الرد؟', 'ليش ما ترد',
    "why you don't message me back?", 'Why did you stop replying?', 'why did the assistant stop replying to me', 'How come you stop replying', 'did you stop replying?',
  ], null);
  // The question is about something else, or it is asked and answered: still a stop.
  all([
    'ليش ترسلون لي؟ لا تراسلوني', 'ليش؟ لا تراسلني', 'ليش ترسلون لي لا تراسلوني', 'لا تراسلوني، ليش ترسلون؟', 'لا تراسلني ليش ترسل لي', 'ليش وقف الرد؟ خلاص لا تراسلني',
    'Why do you keep messaging me? Stop messaging me', 'why are you messaging me stop messaging me', 'Why? Do not message me', "why?\ndon't message me",
    // A request put as a question is a request.
    'Can you stop messaging me?', 'ممكن إيقاف الرسائل؟', 'هل يمكن إيقاف الرسائل؟', 'could you please unsubscribe me?',
  ], 'stop');
});

test('stop words: a bare "stop" inside another short sentence is no opt-out (bona.u04.cor.2)', () => {
  all([
    'Can we stop by?', 'Can I stop by?', 'I will stop by', 'Stop by the villa', 'stop by tomorrow', 'bus stop near villa?', 'is there a stop?', 'next stop Jeddah', 'one stop shop',
    'non stop', 'where is the stop', "don't stop", 'do not stop', 'why stop', 'Stop at 3 million', 'did the project stop', 'كفى بالله وكيلا', 'السعر هذا كفى؟',
  ], null);
  all([
    'stop', 'STOP!!', 'Stop please', 'pls stop', 'ok stop', 'stop it', 'stop now', 'Stop this', 'I said stop', 'stop all messages', 'stop sending me messages', 'stop texting', 'stop contacting me', 'Stop calling me',
    'can you stop?', 'Stop, thank you', 'Stop. I bought already', 'stop i dont want', 'cancel and stop', 'stop whatsapp', 'stop msging me', 'not interested, stop', 'Stop, wrong number', 'stop 🛑', 'stop spam', 'stop لو سمحت', 'خلاص stop', 'كفى', 'خلاص كفى', 'كفى رسائل', 'كفى إزعاج',
  ], 'stop');
});

test('stop words: only the client\'s own words, inside one clause: never the text of a link, never two words with a comma between them', () => {
  all([
    'https://news.example.com/unsubscribe', 'www.example.com/stop', 'example.com/do-not-message', 'https://example.com/stop', 'https://example.com/privacy-policy?my-data=1',
    'شوف هذا https://example.com/stop-messaging', 'لا، تراسلني بكرة', 'لا. تراسلني على الايميل',
  ], null);
  all(['stop https://example.com/villa', 'https://example.com/villa\nلا تراسلني', 'لا تراسلني https://example.com/villa'], 'stop');
});

test('stop words: the order is about somebody else, or about one kind of message: no stop', () => {
  all([
    'please do not contact the owner directly', 'do not message the tenant', 'stop messaging my agent', 'لا تتواصل مع المالك', 'لا تتواصلون مع المستأجر لو سمحتوا', 'لا تتواصل معه', 'لا تراسل المالك', 'لا ترد على الوسيط',
    'أنتم لا تتواصلون معي', 'لكن انتم لا تتواصلون معي', 'إيقاف الرسائل الصوتية', "don't stop messaging me", 'please do not stop sending me messages',
  ], null);
  all(["if you don't stop messaging me I will report you", "why don't you stop messaging me", 'do not contact my wife', 'مين أنتم لا تتواصلون معي', 'لا تتواصل مع هذا الرقم', 'لا تراسل هذا الرقم'], 'stop');
});

test('stop words, review round 1: the usual words around a bare "stop" (C1)', () => {
  all([
    'No thanks stop', 'no thank you stop', 'yes stop', 'yes please stop', 'enough stop', 'khalas stop', 'stop talking to me', 'stop annoying me', 'stop harassing me', 'stop asking me', 'stop chatting', 'stop this chat',
    'stop man', 'stop brother', 'stop my friend', 'stop thx', 'Stop ur messages', 'stop right now', 'stop everything', 'stop sending me offers', 'stop sending stuff', 'stop marketing', 'stop my subscription', 'كفى يا اخي', 'كفى والله',
  ], 'stop');
});

test('stop words, review round 1: a client who complains that nobody contacts him wants an answer (C2)', () => {
  all([
    'لماذا الى الآن لا تتواصلون معي؟', 'لماذا حتى الان لا تتواصلون معي', 'ليش للحين لا تتواصلون معي', 'اتصلت امس ولماذا لا تتواصلون معي', 'وليش لا تراسلوني', 'وليش وقف الرد',
    'ارسلت لكم من يومين وانتم لا تتواصلون معي', 'كلمتكم امس وانتم لا تتواصلون معي', 'طلبت صور ولا عاد تراسلوني', 'كلمتكم ولا تراسلوني',
    'لا عاد ترد على رسايلي وش صار؟', 'لا عاد تتواصلون معي وش السالفة؟',
  ], null);
  all(['ما ادري مين انتم لا تتواصلون معي', 'من انتم لا تتواصلون معي', 'قلت لكم لا تتواصلون معي', 'كلمتكم امس لا تراسلوني', 'اشتريت ولا تراسلوني', "I already bought that's why don't message me", "don't ask why just don't message me"], 'stop');
});

test('stop words, review round 1: a phrase stands inside ONE clause also when it must stand alone (C3)', () => {
  all(['لا، ترسل لي', 'لا، ترسل لي لو سمحت', 'لا\nترسل لي', 'لا، ترسلون لي رسائل؟', 'ما أبي، رسائل', 'لا ترسل لي، كم السعر؟'], null);
  all(['لو سمحت، لا ترسل لي، شكراً', 'خلاص. لا ترسل لي'], 'stop');
});

test('stop words, review round 1: a language is one kind of message (C4)', () => {
  all(['لا تراسلني بالانجليزي', 'لا تراسلوني انجليزي', 'لا ترد علي بالانجليزي', 'stop sending me messages in English, Arabic please', "don't message me in English", 'لا تراسلوني صور ابي الموقع'], null);
  all(["don't message me my agent will call", 'do not contact me any agent', "don't message me"], 'stop');
});

test('stop words, review round 1: "I never gave you my data" and "who gave it to you?" are no offer (C5)', () => {
  all([
    'ما عطيتكم بياناتي الشخصية', 'أنا ما أعطيتكم بياناتي الشخصية', 'متى أعطيتكم بياناتي الشخصية؟', 'هذي بياناتي الشخصية مين عطاكم اياها؟', 'هذي خصوصيتي', 'when did I give you my personal data',
    'This is my personal data, who gave it to you?', 'I sent you my personal data, do you keep it?', 'I shared my personal data with you, is it safe?', 'أرسلت لك بياناتي الشخصية، مين يشوفها؟',
  ], 'privacy');
});

test('stop words: as people type it: no space after «لا», «ولا», letters held down', () => {
  all(['لاتراسلني', 'لا تراسلوووني', 'لاعاد تراسلوني', 'خلاص اشتريت ولا تراسلوني', 'اشتريت ولا عاد تراسلوني', 'STOPPPP', 'لاترسل لي'], 'stop');
});

test('stop words: a client who offers his details is no privacy request; every other question about his data still is (bona.u04.ai.3)', () => {
  all([
    'Can I send you my data?', 'here is my data', "Here's my personal data", 'This is my data', 'I sent you my data', "I'll send you my personal data now", 'let me share my data', 'should I send you all my data?',
    'هذي بياناتي الشخصية', 'هذه معلوماتي الشخصية: محمد', 'تفضل بياناتي الشخصية', 'أرسلت لك بياناتي الشخصية', 'برسل لكم بياناتي الشخصية',
  ], null);
  all([
    'did you share my data with anyone?', 'can you send me my data?', 'who has my data?', 'what do you do with my personal data', 'I do not want to share my data', 'why did you send my data to others',
    'here is my data, what happens to my data after?', 'بياناتي الشخصية وين تروح؟', 'ارسل لي بياناتي الشخصية', 'هل ارسلتم بياناتي الشخصية لأحد؟', 'I sent you my data, is there a privacy policy?',
    // Given, and now to be taken back.
    'I sent you my personal data, please remove it', 'أرسلت لك بياناتي الشخصية، امسحوها',
  ], 'privacy');
  all(['I sent you my data, now delete my data'], 'deletion');
});

test('stop words: a long message is read at once (no pattern that grows with its length twice)', () => {
  const t0 = process.cpuUsage().user;
  for (const t of ['why you '.repeat(20_000), 'ليش انت '.repeat(20_000), 'my data '.repeat(20_000), 'here is my personal data '.repeat(10_000), 'stop '.repeat(20_000), 'لا ترسل لي '.repeat(10_000), `${'ok '.repeat(10_000)}${'لا ترسل لي '.repeat(5_000)}`, 'ولا تراسلوني '.repeat(8_000)]) matchStopWords(t);
  assert.ok(process.cpuUsage().user - t0 < 3_000_000);
});

test('stop words: a bare stop word counts only in a message of at most 4 words; a phrase anywhere', () => {
  assert.equal(BARE_STOP_MAX_WORDS, 4);
  assert.equal(matchStopWords('ok stop it now')?.kind, 'stop', '4 words');
  assert.equal(matchStopWords('ok stop it now please'), null, '5 words');
  assert.equal(matchStopWords('ok so the price looks fine but please stop replying here')?.kind, 'stop', 'a phrase in a long message');
  assert.equal(matchStopWords('long text about villas and gardens and pools and then delete my data at the end')?.kind, 'deletion');
});

test('stop words: the person list is for email only (DESIGN §9.2): off unless asked', () => {
  assert.equal(matchStopWords('can I speak to a person'), null);
  assert.equal(matchStopWords('this is my number, call me'), null);
  assert.equal(matchStopWords('can I speak to a person', { person: true })?.kind, 'person');
  assert.equal(matchStopWords('اتصل بي', { person: true })?.kind, 'person');
  assert.equal(matchStopWords('أكلم شخص', { person: true })?.kind, 'person');
  assert.equal(matchStopWords('شخص', { person: true }), null, 'never the bare word');
  assert.equal(matchStopWords('agent', { person: true }), null, 'never the bare word');
  assert.equal(matchStopWords('stop', { person: true })?.kind, 'stop', 'stop and data still win');
});

test('stop words: the lists are frozen and each entry matches itself', () => {
  for (const list of [STOP_PHRASES, STOP_WORDS, STOP_ALONE, DATA_PHRASES, PERSON_PHRASES]) {
    assert.equal(Object.isFrozen(list), true);
    assert.ok(list.length > 0);
  }
  for (const p of STOP_PHRASES) assert.equal(matchStopWords(p)?.kind, 'stop', p);
  for (const w of [...STOP_WORDS, ...STOP_ALONE]) assert.equal(matchStopWords(w)?.kind, 'stop', w);
  for (const p of DATA_PHRASES) assert.ok(['privacy', 'deletion'].includes(matchStopWords(p)?.kind), p);
  for (const p of PERSON_PHRASES) assert.equal(matchStopWords(p, { person: true })?.kind, 'person', p);
});
