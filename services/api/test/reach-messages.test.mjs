/**
 * Bona Reach (PR 2): the one first message. Four Arabic and four English forms for a buyer (an investor, a renter) and
 * four of each for a seller or a landlord; each says it is Bona Real Estate's AI assistant (no personal name), recalls
 * the earlier enquiry and asks whether they are still interested. Never a link, a price, a digit or TK. A first name
 * only when it looks like a real one.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  openerFor, assertOpener, variantFor, realFirstName, openerGroup, OPENERS, REACH_CLOSING, PARTNER_LINE, VARIANTS,
} from '../lib/reach/messages.mjs';

const ALL = [];
for (const language of ['ar', 'en']) {
  for (const intent of ['buy', 'invest', 'rent', 'sell']) {
    for (let variant = 0; variant < VARIANTS; variant += 1) {
      for (const firstName of [null, language === 'ar' ? 'أحمد' : 'Ahmed']) ALL.push({ language, intent, variant, firstName });
    }
  }
}

test('four forms in each language for each group, all different, each one passing assertOpener', () => {
  assert.equal(VARIANTS, 4);
  for (const l of ['ar', 'en']) {
    for (const g of ['buyer', 'seller']) {
      assert.equal(OPENERS[l][g].length, 4, `${l} ${g}`);
      const texts = OPENERS[l][g].map((f) => f(null));
      assert.equal(new Set(texts).size, 4, `${l} ${g}: four different forms`);
    }
  }
  for (const o of ALL) assert.equal(assertOpener(openerFor(o), o.language), openerFor(o), JSON.stringify(o));
});

test('the owner\'s example: the first Arabic buyer form with a name', () => {
  const t = openerFor({ language: 'ar', intent: 'buy', variant: 0, firstName: 'أحمد' });
  assert.equal(t, 'مرحباً أحمد، معك مساعدة بونا للعقارات بالذكاء الاصطناعي. كنت مهتماً بعقار قبل فترة، هل ما زلت مهتماً؟');
  assert.equal(openerFor({ language: 'ar', intent: 'buy', variant: 0, firstName: null }),
    'مرحباً، معك مساعدة بونا للعقارات بالذكاء الاصطناعي. كنت مهتماً بعقار قبل فترة، هل ما زلت مهتماً؟');
  assert.equal(openerFor({ language: 'en', intent: 'buy', variant: 0, firstName: 'Ahmed' }),
    "Hello Ahmed, this is Bona Real Estate's AI assistant. You were interested in a property a while ago. Are you still interested?");
});

test('every form: AI assistant of Bona Real Estate, the earlier interest, a question; no personal name, no link, price, digit or TK', () => {
  for (const o of ALL) {
    const t = openerFor(o);
    if (o.language === 'ar') {
      assert.match(t, /بالذكاء الاصطناعي/, 'Arabic says AI explicitly (persona.mjs: الذكية alone only means smart)');
      assert.match(t, /بونا للعقارات/);
      assert.match(t, /؟$/);
      assert.match(t, /قبل فترة|سابقاً|سبق/);
    } else {
      assert.match(t, /AI assistant/);
      assert.match(t, /Bona Real Estate/);
      assert.match(t, /\?$/);
      assert.match(t, /a while ago|some time ago|a while back|earlier/);
    }
    assert.doesNotMatch(t, /\b(Dana|دانة)\b|دانة/u, 'no personal name for the assistant');
    assert.doesNotMatch(t, /[0-9٠-٩۰-۹]/u);
    assert.doesNotMatch(t, /https?:|www\.|\.com|bona\.azoz|wa\.me/i);
    assert.doesNotMatch(t, /(?<![a-z])tk(?![a-z])|تي ?كي/iu);
    assert.doesNotMatch(t, /SAR|riyal|ريال|price|سعر|مليون|million/iu);
    assert.ok(t.length <= 200, 'short');
  }
});

test('a seller (or a landlord) is asked about their property, a buyer about the property they wanted', () => {
  assert.equal(openerGroup('sell'), 'seller');
  for (const i of ['buy', 'invest', 'rent', 'unknown', undefined]) assert.equal(openerGroup(i), 'buyer');
  for (let v = 0; v < 4; v += 1) {
    assert.match(openerFor({ language: 'en', intent: 'sell', variant: v }), /sell|let|rent out/);
    assert.match(openerFor({ language: 'ar', intent: 'sell', variant: v }), /عقارك|لديك عقار|عندك عقار/);
    assert.doesNotMatch(openerFor({ language: 'en', intent: 'buy', variant: v }), /sell|rent out/);
  }
});

test('the form rotates by item number; any other variant input folds into 0-3', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 10].map(variantFor), [0, 1, 2, 3, 0, 1]);
  assert.deepEqual([null, undefined, 0, -3, 1.5, 'x'].map(variantFor), [0, 0, 0, 0, 0, 0]);
  assert.equal(openerFor({ language: 'en', intent: 'buy', variant: 7 }), openerFor({ language: 'en', intent: 'buy', variant: 3 }));
  assert.equal(openerFor({ language: 'en', intent: 'buy', variant: -1 }), openerFor({ language: 'en', intent: 'buy', variant: 0 }));
  assert.equal(openerFor({ language: 'fr', intent: 'buy', variant: 0 }), openerFor({ language: 'ar', intent: 'buy', variant: 0 }), 'Arabic unless English');
});

test('a first name only when it looks real: letters only, 2-20 of them, in the message\'s script, never a placeholder', () => {
  for (const [name, lang, want] of [
    ['Ahmed', 'en', 'Ahmed'], ['  sara ', 'en', 'Sara'], ['أحمد', 'ar', 'أحمد'], ['عبدالله', 'ar', 'عبدالله'],
    ['A', 'en', null], ['Ahmed123', 'en', null], ['Ahmed Ali', 'en', null], ['x'.repeat(21), 'en', null],
    ['Customer', 'en', null], ['client', 'en', null], ['TEST', 'en', null], ['عميل', 'ar', null], ['عميلة', 'ar', null],
    ['Unknown', 'en', null], ['TK', 'en', null], ['tk', 'en', null], ['Dana', 'en', null], ['دانة', 'ar', null],
    ['Ahmed', 'ar', null], ['أحمد', 'en', null], ['', 'en', null], [null, 'en', null], [42, 'en', null], ['Ah-med', 'en', null],
    ['https', 'en', 'Https'],
  ]) assert.equal(realFirstName(name, lang), want, `${String(name)} ${lang}`);
  // A name that is not real is left out: the nameless form, never a placeholder in a client's message.
  assert.equal(openerFor({ language: 'en', intent: 'buy', variant: 1, firstName: 'Customer' }), openerFor({ language: 'en', intent: 'buy', variant: 1 }));
  assert.equal(openerFor({ language: 'ar', intent: 'buy', variant: 1, firstName: 'Ahmed' }), openerFor({ language: 'ar', intent: 'buy', variant: 1 }));
});

test('assertOpener refuses a link, a digit, a price, TK, a personal name, a missing disclosure or question, and a long text', () => {
  const ok = openerFor({ language: 'en', intent: 'buy', variant: 0 });
  const bad = [
    ok.replace('a property', 'https://bona-real-estate.com'), ok.replace('a property', 'bona-real-estate.com'), ok.replace('a property', 'BONA-W003 5'),
    ok.replace('a property', 'a property for SAR'), ok.replace('a property', 'a property for one million'), ok.replace('Bona Real Estate', 'TK Estates'),
    ok.replace('a property', 'a T.K property'), ok.replace("Bona Real Estate's AI assistant", 'Dana from Bona Real Estate, the AI assistant'),
    ok.replace('AI assistant', 'assistant'), ok.replace('?', '.'), `${ok} ${'x'.repeat(200)}`, '', null,
  ];
  for (const t of bad) assert.throws(() => assertOpener(t, 'en'), RangeError, String(t));
  const ar = openerFor({ language: 'ar', intent: 'buy', variant: 0 });
  for (const t of [ar.replace('بعقار', 'بعقار تي كي'), ar.replace('بعقار', 'بعقار ٣'), ar.replace('بالذكاء الاصطناعي', 'الذكية'), ar.replace('بعقار', 'بعقار بسعر')]) {
    assert.throws(() => assertOpener(t, 'ar'), RangeError, t);
  }
  assert.throws(() => assertOpener(ok, 'ar'), RangeError, 'an English text is no Arabic opener');
});

test('the reach closing line and the partner line are fixed, with no TK, link or digit; the partner line is the owner\'s exact words', () => {
  assert.equal(PARTNER_LINE.en, 'You asked one of our partner offices about a property, and they passed your request to us.');
  assert.equal(PARTNER_LINE.ar, 'سبق أن سألت أحد مكاتبنا الشريكة عن عقار، وقد أحالوا طلبك إلينا.');
  for (const t of [...Object.values(REACH_CLOSING), ...Object.values(PARTNER_LINE)]) {
    assert.doesNotMatch(t, /[0-9٠-٩]|https?:|(?<![a-z])tk(?![a-z])|تي ?كي/iu);
  }
  assert.match(REACH_CLOSING.en, /won't message you again/);
  assert.match(REACH_CLOSING.ar, /لن نراسلك/);
  assert.ok(Object.isFrozen(REACH_CLOSING) && Object.isFrozen(PARTNER_LINE) && Object.isFrozen(OPENERS));
});

/* ---------------- the reach-only opt-out words (PR 134 r1, Codex P0) ---------------- */

test('reachOptOut / reachStopKind (PR 134 r3): a reach chat\'s explicit opt-out or deletion request only as the whole message, or followed only by me / again / please; a leading please; never a plain no, a privacy question or an enquiry; the global stop list is untouched', async () => {
  const { reachOptOut, reachStopKind, OPT_OUT_PHRASES } = await import('../lib/reach/opt-out.mjs');
  const { matchStopWords } = await import('../lib/stop-words.mjs');
  const hits = [
    // The coordinator's round-2 list, kept.
    'توقف', 'لا ترسل لي', 'لا تراسلني مرة ثانية', 'الغاء الاشتراك', 'stop', 'unsubscribe', "don't message me again", 'wrong number',
    // Marks, punctuation, case; the trailers; a leading please.
    'توقّف!', 'توقفوا', 'Stop.', 'لا تُرسل', 'لا تراسلني', 'لا تراسل', 'لا تراسلني مرة أخرى', 'رقم غلط', 'رقم خطأ', 'إلغاء الاشتراك',
    'الغاء الاشتراك من فضلك', 'Please take me off your list', 'UNSUBSCRIBE!', 'remove me', 'remove me please', 'dont message me',
    'Do not message me again', 'Wrong number', 'unsubscribe please',
    // Round 4 (Claude P1): the commonest explicit stops, under the same whole-message rule.
    'please stop', 'stop messaging me', 'stop replying', 'do not contact me', 'لا ترد علي', 'لا تتواصل معي', 'وقف الرد', 'كفى', 'إيقاف',
    'Stop texting me!', "don't contact me", 'dont contact me please', 'لا ترد عليّ', 'توقف عن الرد', 'لا تتواصل معاي', 'please كفى',
    // Round 5 (Codex): the courtesy prefix is a whole phrase.
    'لو سمحت توقف', 'لو سمحتي لا تراسلني', 'من فضلك لا ترسل لي', 'الله يخليك لا ترد عليا', 'لا تراسلني الله يخليك',
    // Round 6 (Codex): "pls"/"plz"/«لو سمحتوا» are whole courtesy words; a bare word may be followed by please.
    'pls stop', 'plz stop', 'stop texting me pls', 'لو سمحتوا لا ترسلون لي', 'stop please', 'Stop, please!', 'توقف لو سمحت', 'كفى الله يخليك',
  ];
  for (const t of hits) {
    assert.equal(reachOptOut(t), true, t);
    assert.equal(reachStopKind(t), 'stop', t);
  }
  // A deletion request is an opt-out too, of its own kind (the global list's deletion phrases, under the same rule).
  for (const t of ['delete my data', 'Please delete my number', 'احذف بياناتي', 'احذفوا رقمي لو سمحت']) {
    assert.equal(reachStopKind(t), 'deletion', t);
    assert.equal(reachOptOut(t), true, t);
  }
  const misses = [
    // The coordinator's round-3 list.
    'لا ترسل صور', 'لا ترسل أراضي', 'لا ترسل أراضي، أبغى فيلا', 'wrong number of rooms?', 'Stop by the villa',
    // Round 2's.
    'لا ترسل لي أراضي، أبغى فيلا', 'لا تتصل الحين، أنا في الدوام', 'رقم غلط حق المكتب؟ عطني رقم المالك', 'توقف المشروع؟',
    // No five-word shortcut any more: a phrase with anything else around it is the model's to read.
    'لا ترسل لي شي', 'wrong number, sorry', 'Remove me from this.', 'لا تتصل', 'لا تتصلون علي',
    'stop messaging me about land, I want a villa', 'كفى كلام، كم السعر؟', 'لا ترد علي الحين، أنا في اجتماع', 'do not contact the owner directly?',
    // Round 5 (Codex): «على» folds to «علي», and «لو» alone is no courtesy word.
    'لا ترد على علي', 'لا تتواصل مع علي', 'لو توقف؟', 'لو توقف المشروع', 'لا تراسلني علي', 'لا ترسل معي', 'لو لا ترسل لي',
    'I told you, do not message me again', 'Can you delete my data?', "What's your privacy policy?", 'سياسة الخصوصية',
    'No thanks', 'not interested', 'لا شكراً', 'مو مهتم', 'Who the hell are you?', 'مين أنت؟ من وين جبت رقمي؟',
    'stop by the villa on Sunday?', 'Is the number of rooms right?', 'remember me?', '', null, 42,
    // Round 6: a bare word followed by anything but please stays an enquiry.
    'stop please, what about the villa?', 'pls send the price', 'توقف المشروع لو سمحت؟', 'كفى كلام', 'لو سمحتوا كم السعر',
  ];
  for (const t of misses) {
    assert.equal(reachOptOut(t), false, String(t));
    assert.equal(reachStopKind(t), null, String(t));
  }
  assert.ok(Array.isArray(OPT_OUT_PHRASES) && OPT_OUT_PHRASES.length >= 10);
  assert.ok(!OPT_OUT_PHRASES.some((p) => p.includes('تتصل')), 'calls are not messages: no «لا تتصل»');
  // The live assistant's own list is another one: "wrong number" and «رقم غلط» are not on it, and it stops where a phrase stands anywhere in a message.
  for (const t of ['wrong number', 'رقم غلط', 'take me off your list']) assert.equal(matchStopWords(t), null, t);
  assert.deepEqual(matchStopWords('stop messaging me about land, I want a villa'), { list: 'stop', kind: 'stop' });
  assert.equal(matchStopWords("What's your privacy policy?")?.kind, 'privacy');
});
