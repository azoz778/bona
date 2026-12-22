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
 *  - A refusal or another document wins: "no need", "ما ابي", "I already have it", "payment plan pdf", "لا ترسل".
 *
 * Known misses (kept on purpose, see the tests): a mixed line like "no thanks, but send me the brochure", a request
 * that names a payment plan next to the brochure, a typo outside the spelling lists, a request in another language.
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
  /\balready (?:sent|received)\b/,
  /\bpayment plans?\b|\binstal+ments?\b|\bpayment schedule\b|\bpayment terms\b/,
  /لا ترسل|لاترسل|لا تبعث|لاتبعث|لا تبعت|لا ترسلو|لا تعطني|ما ابي|ما ابغي|ما ابغا|ما اريد|ما احتاج|ماحتاج|ما ابا|ما ودي|مو لازم|مب لازم|مش لازم|مب مطلوب|لا داعي|ما في داعي|ما فيه داعي|بدون ملف|بدون بروشور|بدون pdf|ما بدي|مش عايز|مش بدي/,
  /خطه الدفع|الدفعات|دفعات|الاقساط|اقساط|التقسيط|تقسيط|جدول الدفع|شروط الدفع/,
];
/**
 * ACKNOWLEDGED THINGS (R2 S4/S5/C7): a thank-you or "got it" cancels only the clause it is about, never the line. "thanks for the brochure",
 * "got the brochure", "وصلني البروشور", "وصلني الرابط" are cut out first; what is left is judged as always, so "وصلني الرابط بس ابي البروشور"
 * and "Thanks! Can I get the brochure?" still ask, and "وصلني البروشور ارسل لي الموقع" does not (no document word is left).
 */
const EN_DOC = '(?:bro(?:ch|sh|uch)\\w{1,6}|e-?brochures?|pdfs?|catalog(?:ue)?s?|fact ?sheets?|floor ?plans?|flyers?|leaflets?|files?|attachments?)';
const ACK_CLAUSES = [
  new RegExp(`\\b(?:thanks?|thank you|thx|thnx)(?: you)?(?: a lot| so much| very much)? for (?:sending |the |your |this |that |a )*${EN_DOC}\\b`, 'g'),
  new RegExp(`\\b(?:got|received|have received|saw|opened)(?: the| your| this| that| my| a| it)? ${EN_DOC}\\b`, 'g'),
  /\b(?:got|received|have received|saw|opened) (?:the|your|this|that|my|a) \w+\b/g,
  new RegExp(`\\b(?:can'?t|cannot|cant|couldn'?t|unable to|not able to) (?:open|see|view|download|read)(?: the| your| this| that| it)?(?: ${EN_DOC})?\\b`, 'g'),
  // Arabic: the acknowledging word and the ONE word it is about (the document, the link, the price ...).
  /(?:^|[\s،,.!؟?:;])(?:وصلني|وصلتني|وصلنا|وصل|وصلت|استلمت|استلمنا|اخذت|اخذته|عندي|شكرا علي|مشكور علي|مشكوره علي|جزاك الله خير علي|يعطيك العافيه علي|الله يعطيك العافيه علي)\s+[\p{L}\p{N}]+/gu,
];
/** A line that is the client's own act ("I can / will send ..."): never an ask, even beside a document word. */
const CLIENT_SENDS = /\bi(?:'ll| will|'m going to| am going to| can| could| may| might| would| shall)(?: also| gladly)? (?:send|share|forward|email)\b|\bi (?:sent|have sent)\b|\b(?:let me|allow me to) (?:send|share)\b|ساوصل|راح ارسل|رح ارسل|بارسل|سارسل|برسل|ببعث|ابعثلك|ابعتلك|ارسلك|ارسل لك|ارسل لكم|ابعث لك|اقدر ارسل|اقدر ابعث|اقدر اشارك|ارسلت لك|بعثت لك|بعتت لك/;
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
  const cut = rest !== norm;
  const sendVerb = SEND_EN.test(rest) || arHas(rest, SEND_AR);
  if (CLIENT_SENDS.test(norm)) return { asked: false, kind: null, reason: 'ack' };
  if (!sendVerb && (ACK_PHRASE_AR.test(norm) || arHas(norm, ACK_AR_WORDS))) return { asked: false, kind: null, reason: 'ack' };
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
