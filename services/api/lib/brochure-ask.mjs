/**
 * Did the client ASK for a brochure / PDF? (switch `bot_brochure_ask`; design-bona.md §2.6)
 *
 * Pure text rules, no model. The bot may send a property PDF only after this says yes for the client's unanswered
 * messages. A doubt is a no: a missed ask costs one more line from the client, an unasked PDF costs trust.
 *
 *  - STRONG words ask by themselves: brochure, pdf, catalogue, fact sheet, floor plan, flyer; Arabic بروشور،
 *    كتيب، كتالوج، ملف، كروكي، "بي دي اف" (with or without diacritics, the usual spellings and suffixes).
 *  - WEAK words (details, more info, specs, plan; تفاصيل، معلومات، مواصفات، مخطط) ask only next to a SEND verb
 *    (send / share / forward / email / attach; ارسل، ابعث، شارك، عطني، هات ...). A bare "details?" or "what is the
 *    price" is not an ask. "مخطط" alone is a land subdivision in Saudi real estate, so it is weak.
 *  - A refusal or another document wins: "no need", "ما ابي", "I already have it", "I already have a copy of the brochure",
 *    "payment plan pdf", "لا ترسل".
 *  - An acknowledgement in either word order ("thanks for the brochure", "brochure received", "البروشور وصلني") cancels its own
 *    clause; a line that thanks or says something arrived then asks only with a request word left (send, please, want, can I,
 *    a question mark; ابي، ممكن، لو سمحت، ؟).
 *
 * Known misses (kept on purpose, see the tests): a mixed line like "no thanks, but send me the brochure", a request
 * that names a payment plan next to the brochure, a typo outside the spelling lists, a request in another language, a
 * bare document word after a thank-you with no request word ("thanks, and the brochure"), a compliment outside the word
 * lists followed by a request for another thing ("I liked the brochure, send me the location" asks).
 */

const MAX_CHARS = 2000;

/** Lower case, no diacritics/tatweel, Arabic letter variants folded, Arabic and Persian digits to ASCII. */
export function normalize(text) {
  return String(text ?? '').slice(0, MAX_CHARS)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/[ىیی]/g, 'ي').replace(/ک/g, 'ك').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/[’‘`]/g, "'")
    .replace(/[​-‏‪-‮⁦-⁩]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const AR_START = '(?:^|[\\s،,.!؟?:;()"\'-])';
const AR_END = '(?=$|[\\s،,.!؟?:;()"\'-])';
const arWord = (alts) => new RegExp(`${AR_START}(?:${alts})${AR_END}`);

/** REFUSALS: the client does not want it (or wants another document). A later refusal withdraws an earlier ask. */
const REFUSAL = [
  /\b(?:no need|not needed|no longer need|don'?t need|do not need|dont need|don'?t want|do not want|dont want|don'?t send|do not send|dont send|never send|stop sending|no thanks?|no thank you|never ?mind|not now|not interested)\b/,
  /\bno (?:pdf|brochure|file|attachment)s?\b/,
  /\b(?:already|(?<!(?:can|could|may|would|will|should|shall|do|did) )i)(?: have| got| received| saw| opened)(?: (?:the|your|a|this|that|my))? (?:brochure|pdf|file|it)\b/,
  // F1: "already have / seen" with words in between ("I already have a copy of the brochure", "I have already seen the brochure"). The span
  // stops at a clause break or a request word, so "I already have the link, send me the brochure" is judged on.
  /\balready (?:have|got|received|saw|seen|opened|downloaded|read|checked)\b(?:(?![,.;:!?؟،]| (?:but|however|and|so|now|then|can|could|please|send|want|need)\b).){0,24}?\b(?:bro(?:ch|sh|uch)\w{1,6}|pdfs?|files?|catalog(?:ue)?s?)\b/,
  /\b(?<!(?:can|could|may|would|will|should|shall|do|did) )i(?: have|'ve| got| have got|'ve got) (?:a |one |another )?cop(?:y|ies) of (?:it\b|(?:the |your |this |that )?(?:bro(?:ch|sh|uch)\w{1,6}|pdfs?|files?|catalog(?:ue)?s?)\b)/,
  /\balready (?:sent|received)\b/,
  /\bpayment plans?\b|\binstal+ments?\b|\bpayment schedule\b|\bpayment terms\b/,
  /لا ترسل|لاترسل|لا تبعث|لاتبعث|لا تبعت|لا ترسلو|لا تعطني|ما ابي|ما ابغي|ما ابغا|ما اريد|ما احتاج|ماحتاج|ما ابا|ما ودي|مو لازم|مب لازم|مش لازم|مب مطلوب|لا داعي|ما في داعي|ما فيه داعي|بدون ملف|بدون بروشور|بدون pdf|ما بدي|مش عايز|مش بدي/,
  /خطه الدفع|الدفعات|دفعات|الاقساط|اقساط|التقسيط|تقسيط|جدول الدفع|شروط الدفع/,
];
/**
 * ACKNOWLEDGED THINGS (R2 S4/S5/C7, F1): a thank-you or "got it" cancels only the clause it is about, never the line. "thanks for the brochure",
 * "got the brochure", "وصلني البروشور", "وصلني الرابط" are cut out first, and so is the other word order ("brochure received", "the pdf is
 * clear", "البروشور وصلني", "البروشور تمام"); what is left is judged as always, so "وصلني الرابط بس ابي البروشور" and "Thanks! Can I get the
 * brochure?" still ask, and "وصلني البروشور ارسل لي الموقع" / "the brochure is great, send me the location" do not (no document word is left).
 */
const EN_DOC = '(?:bro(?:ch|sh|uch)\\w{1,6}|e-?brochures?|pdfs?|catalog(?:ue)?s?|fact ?sheets?|floor ?plans?|flyers?|leaflets?|files?|attachments?)';
const ACK_CLAUSES = [
  // Arabic, the document FIRST (F1), cut before the forms below so that the word after "وصلني" is not taken instead.
  /(?:^|[\s،,.!؟?:;])(?:وال|بال|فال|لل|ال|و|ب|ف)?(?:برو[شس]\p{L}{0,7}|كتيب\p{L}{0,3}|كتالوج\p{L}{0,3}|كتلوج\p{L}{0,3}|كاتلوج\p{L}{0,3}|كتالوك|ملف(?:ات|ه|ها|ك|كم|نا)?|كروكي\p{L}{0,3}|فلاير|pdf)\s+(?:(?:مره|جدا|وايد|كثير)\s+)?(?:وصل|وصلني|وصلت|وصلتني|وصلنا|وصلناه|تمام|حلو|حلوه|واضح|واضحه|ممتاز|ممتازه|رهيب|رهيبه|جميل|جميله|زين|عندي|معي|استلمته|استلمناه|اخذته|فتح|انفتح|اشتغل)(?=$|[^\p{L}\p{N}])/gu,
  // English, the document FIRST (F1): "brochure received", "the pdf opened fine", "the brochure helps"; an opinion needs its verb ("the pdf is
  // clear", "the brochure looks great"), so "send the pdf ok" keeps its document word.
  new RegExp(`\\b${EN_DOC} (?:(?:is|was|has been|looks|looked|seems) )?(?:well )?(?:received|arrived|opened|opens|came through|helps|helped)\\b`, 'g'),
  new RegExp(`\\b${EN_DOC} (?:is|was|looks|looked|seems|seemed)(?: (?:very|really|so|super|quite|pretty))? (?:great|clear|good|nice|fine|helpful|useful|perfect|amazing|excellent|lovely|beautiful|ok|okay|noted)\\b`, 'g'),
  new RegExp(`\\b(?:thanks?|thank you|thx|thnx)(?: you)?(?: a lot| so much| very much)? for (?:(?:sending|sharing|forwarding|emailing)(?: (?:me|us|over|across|along|through))* )?(?:sending |the |your |this |that |a )*${EN_DOC}\\b`, 'g'),
  new RegExp(`\\b(?:got|received|have received|saw|opened)(?: the| your| this| that| my| a| it)? ${EN_DOC}\\b`, 'g'),
  /\b(?:got|received|have received|saw|opened) (?:the|your|this|that|my|a) \w+\b/g,
  new RegExp(`\\b(?:can'?t|cannot|cant|couldn'?t|unable to|not able to) (?:open|see|view|download|read)(?: the| your| this| that| it)?(?: ${EN_DOC})?\\b`, 'g'),
  // Arabic: the acknowledging word and the ONE word it is about (the document, the link, the price ...).
  /(?:^|[\s،,.!؟?:;])(?:وصلني|وصلتني|وصلنا|وصل|وصلت|استلمت|استلمنا|تم استلام|اخذت|اخذته|عندي نسخه من|معي نسخه من|عندي|شكرا علي|مشكور علي|مشكوره علي|جزاك الله خير علي|يعطيك العافيه علي|الله يعطيك العافيه علي)\s+[\p{L}\p{N}]+/gu,
];
/**
 * F1: a line that thanks or says something arrived asks only when a REQUEST word is left after the cuts above (a send verb to us, a want or
 * request form, a question). "the brochure is great, thanks" and "nice brochure thank you" are no asks; "thanks. brochure?" and "شكرا، ابي
 * البروشور" are. A request word without a document word of its own still asks for nothing.
 */
const ACK_MARK_EN = /\b(?:thanks?|thank you|thank u|thx|thnx|tnx|ty|tysm|appreciated?|cheers|got it|noted|received|recieved|arrived)\b/;
const ACK_MARK_AR = /^(?:شكرا|شكرن|مشكور|مشكوره|مشكورين|جزاك|يعطيك|تسلم|تسلمي|تسلمون|يسلمو|يسلموا|ممنون|وصل|وصله|وصلني|وصلت|وصلتني|وصلنا|استلمت|استلمنا|استلام)$/u;
const REQUEST_EN = /\?|\b(?:please|pls|plz|plez|kindly|want|wanna|need|would like|like to (?:have|get|see|receive)|would love|can i|could i|may i|can we|could we|may we|can you|could you|would you|will you|can u|could u|do you have|do u have|have you got|is there|are there|any chance|send|share|forward|email|e-?mail|attach|whatsapp|resend|give (?:me|us)|get me|looking for|request)\b|\b(?:i'd|we'd) (?:like|love)\b/;
const REQUEST_AR = /^(?:ابي|ابيه|ابيها|ابغي|ابغيه|ابغا|ابغاه|ابا|نبي|نبغي|نبا|بغيت|اريد|اريده|نريد|ودي|ودنا|بدي|بدنا|ممكن|ياليت|تكفي|تكفون|ارجو|رجاء|اتمني|عندكم|عندك|هل)$/u;
const REQUEST_AR_PHRASE = /؟|لو سمحت|لوسمحت|لو تكرمت|من فضلك/;
/** The client's own act ("I can / will send ...", "برسله لاخوي"): never an ask by itself, even beside a document word. */
const CLIENT_SENDS = /\bi(?:'ll| will|'m going to| am going to| can| could| may| might| would| shall)(?: also| gladly)? (?:send|share|forward|email)\b|\bi (?:sent|have sent)\b|\b(?:let me|allow me to) (?:send|share)\b|ساوصل|راح ارسل|رح ارسل|بارسل|سارسل|برسل|ببعث|ابعثلك|ابعتلك|ارسلك|ارسل لك|ارسل لكم|ابعث لك|اقدر ارسل|اقدر ابعث|اقدر اشارك|ارسلت لك|بعثت لك|بعتت لك/;
/**
 * F2: that act is cut from its verb to the end of ITS clause (a comma or full stop, "but / and / so / then", "بس / لكن"), not the whole line:
 * "Please send me the brochure so I can share it with my family" asks, "I can share the brochure with my wife" does not, and
 * "الملف راح ارسله لك" does not either (the rest has no request word, see ACK_MARK).
 */
const CLIENT_SEND_CLAUSE = new RegExp(`(?:${CLIENT_SENDS.source})(?:(?![,.;!?؟،]| (?:but|however|and|so|then)\\b| (?:بس|لكن|ولكن|بعدين)(?= |$)).)*`, 'g');
/** F2: "I can't open the brochure, can you send it again?" asks (the cut took its document word): a resend after a "can't open <doc>". */
const CANT_OPEN_DOC = new RegExp(`\\b(?:can'?t|cannot|cant|couldn'?t|unable to|not able to) (?:open|see|view|download|read)(?: the| your| this| that)? ${EN_DOC}\\b`);
const RESEND = /\bre-?send\b|\b(?:send|share|forward|email)(?: (?:me|us))? (?:it|that|this|them|again)\b/;
/** Past or joined "I sent you" forms, "my file": no ask unless a send verb is in the line too. */
const ACK_AR_WORDS = /^(?:(?:ارسلت|بعثت|بعتت|ارسلتو)(?:ل?[كه]|لكم|كم|ها|هم)|ملفي|ملفتك)$/u;
const ACK_PHRASE_AR = /الملف الشخصي|ملفي |ملفي$|سبق و/;

const STRONG_EN = /\b(?:bro(?:ch|sh|uch)\w{1,6}|e-?brochures?|pdfs?|catalog(?:ue)?s?|fact ?sheets?|floor ?plans?|flyers?|leaflets?)\b/;
const STRONG_AR = /^(?:برو[شس]\p{L}{0,7}|كتيب\p{L}{0,3}|كتالوج\p{L}{0,3}|كتلوج\p{L}{0,3}|كاتلوج\p{L}{0,3}|كتالوك|ملف|ملفات|ملفه|ملفها|ملفك|ملفكم|ملفنا|كروكي\p{L}{0,3}|فلاير|بدف)$/u;
const STRONG_AR_PHRASE = /بي دي اف|بيدياف|بي دي إف|بي دي اف/;
const WEAK_EN = /\b(?:details?|more info|information|specs?|specifications?|brief|plans?|layouts?)\b/;
const WEAK_AR = /^(?:تفاصيل\p{L}{0,3}|معلومات\p{L}{0,3}|معلومه\p{L}{0,3}|مواصفات\p{L}{0,3}|مخطط\p{L}{0,4}|نبذه\p{L}{0,3})$/u;
const SEND_EN = /\b(?:send|share|forward|email|e-?mail|attach|whatsapp)\b|\bgive (?:me|us)\b/;
/** Arabic send verbs (imperative, "you send", with an attached pronoun: ابعثنا، ارسلنا، ابعثلي). Past forms ("ارسلت") are not here. */
const SEND_AR = /^(?:ارسل(?!ت)|ابعث|ابعت|ترسل|تبعث|تبعت|ترسلون|تبعثون|ارسلو|شارك|تشارك|عطني|عطيني|عطنا|عطونا|ارفق|زودني|زودنا|وافني|وافنا)\p{L}{0,4}$|^(?:هات|هاتلي|هاتلنا|هاتو|هاتوا|هاتني|هاتنا)$/u;
const AR_PREFIX = /^(?:وال|بال|فال|كال|لل|ال|و|ب|ل|ف)/;

function arTokens(norm) {
  return norm.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}
function arHas(norm, re) {
  for (const tok of arTokens(norm)) {
    if (re.test(tok)) return true;
    const stripped = tok.replace(AR_PREFIX, '');
    if (stripped && stripped !== tok && re.test(stripped)) return true;
  }
  return false;
}

/**
 * @param {unknown} text the client's own words
 * @returns {{ asked: boolean, kind: 'strong'|'weak'|null, reason: string }}
 */
export function detectBrochureRequest(text) {
  if (typeof text !== 'string') return { asked: false, kind: null, reason: 'empty' };
  const norm = normalize(text);
  if (!norm) return { asked: false, kind: null, reason: 'empty' };
  for (const re of REFUSAL) if (re.test(norm)) return { asked: false, kind: null, reason: 'never' };
  // Cut out what the client acknowledges, then judge what is left (R2).
  let rest = norm;
  for (const re of ACK_CLAUSES) rest = rest.replace(re, ' ');
  // The client's own send, clause by clause (F2).
  rest = rest.replace(CLIENT_SEND_CLAUSE, ' ');
  const cut = rest !== norm;
  const sendVerb = SEND_EN.test(rest) || arHas(rest, SEND_AR);
  if (!sendVerb && (ACK_PHRASE_AR.test(norm) || arHas(norm, ACK_AR_WORDS))) return { asked: false, kind: null, reason: 'ack' };
  // F1: an acknowledgement (cut above, or a thank-you / "received" word anywhere) asks only with a request word left in the rest.
  const acked = cut || ACK_MARK_EN.test(norm) || arHas(norm, ACK_MARK_AR);
  if (acked && !sendVerb && !REQUEST_EN.test(rest) && !REQUEST_AR_PHRASE.test(rest) && !arHas(rest, REQUEST_AR)) {
    return { asked: false, kind: null, reason: 'ack' };
  }
  if (CANT_OPEN_DOC.test(norm) && RESEND.test(rest)) return { asked: true, kind: 'strong', reason: 'resend' };
  const strong = STRONG_EN.test(rest) || STRONG_AR_PHRASE.test(rest) || arHas(rest, STRONG_AR);
  // "my details / my number" beside no strong word is the client giving something, not asking for it.
  if (!strong && /\b(?:my|our) (?:details|info|number|contact)\b/.test(norm)) return { asked: false, kind: null, reason: 'ack' };
  if (strong) return { asked: true, kind: 'strong', reason: 'strong_word' };
  if (WEAK_EN.test(rest) || arHas(rest, WEAK_AR)) {
    if (sendVerb) return { asked: true, kind: 'weak', reason: 'weak_word_with_send_verb' };
    return { asked: false, kind: null, reason: 'weak_without_send_verb' };
  }
  return { asked: false, kind: null, reason: cut ? 'ack' : 'no_word' };
}

/** True when any of the texts asks (the client's unanswered messages of one batch). */
export const anyAsksForBrochure = (texts) => (Array.isArray(texts) ? texts : []).some((t) => detectBrochureRequest(t).asked);

/**
 * Did the client messages THIS answer covers ask for a brochure? `batch` = Dana's own batch for the run (lib/dana-wa.mjs `batchOf`:
 * the unanswered client messages one answer covers, at most CONTEXT_MESSAGES), nothing older and nothing newer, so an ask from an earlier,
 * already answered batch never counts. Time order: the LAST line that is an ask or a refusal decides (an ask, then "no need" = not asked;
 * a refusal, then an ask = asked); a thank-you or a plain line changes nothing. Never throws: a doubt (no batch) is "no".
 */
export function askedInBatch(batch) {
  try {
    if (!Array.isArray(batch)) return false;
    const list = batch.filter((m) => m && (m.direction === undefined || m.direction === 'in'))
      .sort((a, b) => Number(a.ts) - Number(b.ts) || Number(a.rid ?? 0) - Number(b.rid ?? 0));
    let asked = false;
    for (const m of list) {
      const r = detectBrochureRequest(m.text);
      if (r.asked) asked = true; else if (r.reason === 'never') asked = false;
    }
    return asked;
  } catch {
    return false;
  }
}

/**
 * The switch and the ask check as the app wires them (index.mjs).
 * `on()`: the switch `bot_brochure_ask`, read at call time (an unreadable switch is OFF). The batch of the run in progress is registered by
 * lib/dana-wa.mjs around the brain turn (`setBatch` / `clearBatch`), so the tool (`toolAsked`, tool time) and the commit hook (`askedUnlessOff`,
 * which gets the same batch directly) judge the SAME messages. `askedUnlessOff(lead, coversTs, batch)` is TRUE while the switch is OFF, so the
 * hook changes nothing then. No registered batch = "not asked".
 */
export function createBrochureRule({ isOn }) {
  const on = () => { try { return isOn('bot_brochure_ask') === true; } catch { return false; } };
  const batches = new Map();
  const setBatch = (leadId, batch) => { batches.set(String(leadId), Array.isArray(batch) ? batch : []); };
  const clearBatch = (leadId) => { batches.delete(String(leadId)); };
  const toolAsked = (lead) => askedInBatch(batches.get(String(lead?.lead_id)));
  const askedUnlessOff = (lead, coversTs = null, batch = null) => (on() ? askedInBatch(batch) : true); // eslint-disable-line no-unused-vars
  return { on, setBatch, clearBatch, toolAsked, askedUnlessOff };
}
