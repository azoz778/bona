/**
 * Bona Reach (owner order 2026-12-11), PR 2: the words of the one first message, and the two fixed lines a reach chat
 * may need. Client text: every line here is checked by the tests, and every opener by `assertOpener` before it is
 * written to the outbox.
 *
 * The owner's rules for the opener: it says it is Bona Real Estate's AI assistant (no personal name; in Arabic
 * «بالذكاء الاصطناعي», because lib/persona.mjs's first-message rule says «الذكية» alone only means "smart"), it recalls
 * the earlier enquiry without saying where it was made, and it asks whether they are still interested. Never a link,
 * a price, a digit, or TK («تي كي», "TK Estates"): the client asked TK, a partner office, and Bona never names it
 * (prompts/assistant.md). A first name only when it looks like a real one; otherwise no name at all, never a
 * placeholder such as "Customer".
 *
 * Four forms per language and group (a buyer, an investor or a renter; a seller or a landlord), rotated by the day's
 * item number, so ten messages a day are not ten copies of one text (WhatsApp reads identical first messages as
 * bulk).
 */

export const VARIANTS = 4;
/** An opener is short: one greeting, the disclosure, the recall, the question. */
export const OPENER_MAX = 200;

/** Said in a reach chat when the person asks not to be written to (request_human kind 'stop'), in place of CLOSING. */
export const REACH_CLOSING = Object.freeze({
  en: "Sorry for the bother. We won't message you again. Have a good day.",
  ar: 'نعتذر عن الإزعاج، لن نراسلك مرة أخرى. يومك سعيد.',
});

/** The owner's exact words for "how did you get my number" (prompts/assistant.md quotes them verbatim). */
export const PARTNER_LINE = Object.freeze({
  en: 'You asked one of our partner offices about a property, and they passed your request to us.',
  ar: 'سبق أن سألت أحد مكاتبنا الشريكة عن عقار، وقد أحالوا طلبك إلينا.',
});

const AR = 'معك مساعدة بونا للعقارات بالذكاء الاصطناعي.';
const arName = (n) => (n ? ` ${n}` : '');
const enName = (n) => (n ? ` ${n}` : '');

/** `OPENERS[language][group][variant](firstName|null)`. */
export const OPENERS = Object.freeze({
  ar: Object.freeze({
    buyer: Object.freeze([
      (n) => `مرحباً${arName(n)}، ${AR} كنت مهتماً بعقار قبل فترة، هل ما زلت مهتماً؟`,
      (n) => `أهلاً${arName(n)}، ${AR} سبق أن سألت عن عقار، هل ما زلت تبحث عن عقار؟`,
      (n) => `حياك الله${arName(n)}، ${AR} تواصلت سابقاً بخصوص عقار، هل ما زلت مهتماً؟`,
      (n) => `أهلاً وسهلاً${arName(n)}، ${AR} كان عندك اهتمام بعقار قبل فترة، هل ما زال الاهتمام قائماً؟`,
    ]),
    seller: Object.freeze([
      (n) => `مرحباً${arName(n)}، ${AR} كنت تفكر في بيع عقارك أو تأجيره قبل فترة، هل ما زلت مهتماً؟`,
      (n) => `أهلاً${arName(n)}، ${AR} سبق أن ذكرت أن لديك عقاراً للبيع أو الإيجار، هل ما زلت مهتماً؟`,
      (n) => `حياك الله${arName(n)}، ${AR} تواصلت سابقاً بخصوص عرض عقارك، هل ما زلت مهتماً؟`,
      (n) => `أهلاً وسهلاً${arName(n)}، ${AR} كان عندك عقار تود بيعه أو تأجيره قبل فترة، هل ما زلت مهتماً؟`,
    ]),
  }),
  en: Object.freeze({
    buyer: Object.freeze([
      (n) => `Hello${enName(n)}, this is Bona Real Estate's AI assistant. You were interested in a property a while ago. Are you still interested?`,
      (n) => `Hi${enName(n)}, Bona Real Estate's AI assistant here. You asked about a property some time ago. Are you still looking?`,
      (n) => `Hello${enName(n)}, I'm the AI assistant of Bona Real Estate. You enquired about a property a while back. Is that still of interest?`,
      (n) => `Good day${enName(n)}, this is the AI assistant at Bona Real Estate. You showed interest in a property earlier. Are you still interested?`,
    ]),
    seller: Object.freeze([
      (n) => `Hello${enName(n)}, this is Bona Real Estate's AI assistant. You were thinking of selling or letting a property a while ago. Are you still interested?`,
      (n) => `Hi${enName(n)}, Bona Real Estate's AI assistant here. You mentioned a property to sell or rent out some time ago. Is that still the plan?`,
      (n) => `Hello${enName(n)}, I'm the AI assistant of Bona Real Estate. You enquired about selling or letting a property a while back. Are you still interested?`,
      (n) => `Good day${enName(n)}, this is the AI assistant at Bona Real Estate. You had a property to sell or let earlier. Is that still of interest?`,
    ]),
  }),
});

const langOf = (l) => (l === 'en' ? 'en' : 'ar');
/** A seller or a landlord (need intent 'sell') is asked about their property; everyone else about the one they wanted. */
export const openerGroup = (intent) => (intent === 'sell' ? 'seller' : 'buyer');
/** The form for a day's item number (1-10): 1 → 0, 2 → 1, … 5 → 0. No item number is form 0. */
export const variantFor = (itemNo) => (Number.isInteger(itemNo) && itemNo >= 1 ? (itemNo - 1) % VARIANTS : 0);
const foldVariant = (v) => (Number.isInteger(v) && v >= 0 ? v % VARIANTS : 0);

/**
 * Words a CRM writes where no name was given, and names that would read as ours. Folded (lowercase, Arabic
 * diacritics and tatweel dropped) before the check.
 */
const PLACEHOLDERS = new Set([
  'customer', 'client', 'test', 'testing', 'tester', 'unknown', 'user', 'guest', 'name', 'noname', 'null', 'none', 'na', 'nil',
  'mr', 'mrs', 'ms', 'miss', 'sir', 'madam', 'lead', 'buyer', 'seller', 'owner', 'tk', 'dana', 'bona', 'whatsapp', 'admin',
  'عميل', 'عميلة', 'العميل', 'العميلة', 'زبون', 'زبونة', 'اختبار', 'تجربة', 'تجربه', 'مجهول', 'غير', 'السيد', 'السيدة', 'سيد',
  'سيدة', 'استاذ', 'أستاذ', 'عزيزي', 'عزيزتي', 'اسم', 'دانة', 'دانه', 'بونا', 'مالك', 'مشتري',
]);
const fold = (s) => s.normalize('NFC').toLowerCase().replace(/[ً-ٰٟـ]/gu, '');
const LATIN_NAME = /^\p{Script=Latin}{2,20}$/u;
const ARABIC_NAME = /^(?:(?=\p{Script=Arabic})\p{L}){2,20}$/u;

/**
 * The name to greet with, or null. Letters only (no space, digit, mark or sign), 2-20 of them, in the message's
 * script (an Arabic name in an English text, or the other way round, reads as a mistake), and never a placeholder.
 * A Latin name in all lower or all upper case is written with a capital first letter only.
 */
export function realFirstName(name, language) {
  if (typeof name !== 'string') return null;
  const n = name.normalize('NFC').trim();
  const l = langOf(language);
  if (l === 'en' ? !LATIN_NAME.test(n) : !ARABIC_NAME.test(n)) return null;
  if (PLACEHOLDERS.has(fold(n))) return null;
  if (l === 'en' && (n === n.toLowerCase() || n === n.toUpperCase())) return n[0].toUpperCase() + n.slice(1).toLowerCase();
  return n;
}

const LINK_RE = /https?:|www\.|:\/\/|wa\.me|\b[a-z0-9-]+\.(?:com|sa|net|org|io|uk|me|co)\b/iu;
const DIGIT_RE = /[0-9٠-٩۰-۹]/u;
const PRICE_RE = /\bSAR\b|riyal|ريال|ر\.س|﷼|\$|price|سعر|مليون|million|thousand|ألف/iu;
const TK_RE = /(?<![a-z])t\.?\s?k(?![a-z])|تي\s*كي/iu;
const PERSONAL_NAME_RE = /\bdana\b|دانة|دانه/iu;

/**
 * The opener's own rules, checked in code before a row is written: returns the text, or throws a RangeError naming
 * the rule (never the text). A code bug that broke a form stops the send instead of reaching a client.
 */
export function assertOpener(text, language) {
  const l = langOf(language);
  const bad = (rule) => { throw new RangeError(`reach opener: ${rule}`); };
  if (typeof text !== 'string' || !text.trim()) bad('empty');
  if (text.length > OPENER_MAX) bad('too long');
  if (LINK_RE.test(text)) bad('a link');
  if (DIGIT_RE.test(text)) bad('a digit');
  if (PRICE_RE.test(text)) bad('a price');
  if (TK_RE.test(text)) bad('TK');
  if (PERSONAL_NAME_RE.test(text)) bad('a personal name');
  if (l === 'ar') {
    if (!/بالذكاء الاصطناعي/u.test(text) || !/بونا للعقارات/u.test(text)) bad('no disclosure');
    if (!text.endsWith('؟')) bad('no question');
  } else {
    if (/[؀-ۿ]/u.test(text)) bad('not English');
    if (!/\bAI assistant\b/.test(text) || !/\bBona Real Estate\b/.test(text)) bad('no disclosure');
    if (!text.endsWith('?')) bad('no question');
  }
  return text;
}

/**
 * The opener for one person: their language (Arabic unless English), their group, the form, and their first name
 * when it is a real one. A name that would break a rule falls back to the nameless form.
 */
export function openerFor({ language, intent, variant, firstName = null } = {}) {
  const l = langOf(language);
  const form = OPENERS[l][openerGroup(intent)][foldVariant(variant)];
  const name = realFirstName(firstName, l);
  if (name) {
    try { return assertOpener(form(name), l); } catch { /* the nameless form below */ }
  }
  return assertOpener(form(null), l);
}
