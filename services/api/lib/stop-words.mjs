/**
 * The code stop-word check (DESIGN §4.1 "It does not rest on the model alone", critic round 2 #7;
 * DESIGN §9.2 step 12; PLAN T12, PR-B3). It runs on a client's text BEFORE any model call: a
 * WhatsApp batch (lib/dana-wa.mjs) and, from PR-C2 (T21), an email's subject and first 600
 * characters. T21 imports this file and never edits it (PLAN §1.13).
 *
 * Three lists:
 *   - the stop list: phrases anywhere in a message (STOP_PHRASES), and words and phrases that are an order only when
 *     nothing else stands in the message (STOP_WORDS in at most BARE_STOP_MAX_WORDS words, STOP_ALONE), because "can we
 *     stop by?" and «لا ترسل لي صور» are enquiries; never the bare «وقف» / «توقف» (an endowment, a stalled project);
 *   - the data list (DATA_PHRASES): a request about the client's data, anywhere in a message.
 *     Deliberately NOT the bare words privacy / خصوصية / بياناتي / رقمي / my number: "فيلا فيها
 *     خصوصية" (a villa with privacy) and "هذه بياناتي" (here are my details) are everyday enquiry
 *     text, and a match silences the assistant in a real client's chat;
 *   - the person list (PERSON_PHRASES, email only, `{ person: true }`): phrases only, never the bare
 *     "agent" or «شخص», which enquiries use.
 * A phrase is no order when the client asks why it happens («ليش وقف الرد؟», `asked`), speaks of somebody else ("do not
 * contact the owner", `aboutOther`) or offers his details ("can I send you my data?", `offered`): those go to the model,
 * as every doubtful message does. A message this list takes silences the assistant until a person presses "answer again".
 * Only the client's own words are read, one clause at a time: never the text of a link, never «لا، تراسلني بكرة».
 * Whole words only: a phrase matches a run of whole words, never part of one ("nonstop", «موقف»).
 * Arabic is read after folding the alef and hamza forms, taa marbuta, alef maqsura, tatweel and the
 * short-vowel marks, and every text after NFKC and lower case.
 *
 * Anything subtler ("what do you do with what I sent?") rests on the model's request_human (kind
 * privacy), the second net. Nothing here logs, and nothing here reads a setting or the network.
 */

/** A bare stop word counts only in a message of at most this many words, the others of them ASIDE. */
export const BARE_STOP_MAX_WORDS = 4;

/** Arabic letters folded to one form; marks and tatweel dropped. */
const FOLD = [[/[آأإٱ]/g, 'ا'], [/ة/g, 'ه'], [/ى/g, 'ي'], [/ؤ/g, 'و'], [/ئ/g, 'ي']];
const MARKS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g;

/** The text as the lists read it: NFKC, lower case, Arabic folded, whitespace runs to one space. */
export function normalise(text) {
  if (typeof text !== 'string') return '';
  let s = text.normalize('NFKC').toLowerCase().replace(/[‘’ʼ`]/g, "'").replace(MARKS, '');
  for (const [re, to] of FOLD) s = s.replace(re, to);
  return s.replace(/\s+/g, ' ').trim();
}

/** Whole words: letters and digits (an apostrophe inside a word stays: "don't"). */
const words = (text) => normalise(text).split(/[^\p{L}\p{N}']+/u).map((w) => w.replace(/^'+|'+$/g, '')).filter(Boolean);

export const STOP_PHRASES = Object.freeze([
  'stop replying', 'stop messaging', 'stop texting', 'stop contacting', 'stop sending messages', 'stop sending me messages',
  "don't message", 'dont message', 'do not message', 'do not contact', 'unsubscribe',
  'لا ترد', 'توقف عن الرد', 'وقف الرد', 'إيقاف الرد',
  // To a man, a woman, a team (bona.u04.msg.1).
  'لا تراسل', 'لا تراسلني', 'لا تراسليني', 'لا تراسلوني', 'لا تراسلون', 'لا تراسلوا', 'لا تراسلنا', 'لا تراسلونا',
  'لا تتواصل', 'لا تتواصلي', 'لا تتواصلون', 'لا تتواصلوا',
  'إيقاف الرسائل', 'وقف الرسائل', 'وقفوا الرسائل', 'أوقف الرسائل', 'أوقفوا الرسائل',
]);
/**
 * Not the bare «وقف» or «توقف» (T12 r1, main session): they are real-estate words — «الأرض وقف؟» (is the land
 * an endowment?), «توقف المشروع؟» (has the project stopped?) — so only their phrase forms are on the stop list.
 */
export const STOP_WORDS = Object.freeze(['stop', 'كفى']);
/**
 * An order only when nothing but ASIDE words stand next to it. «إيقاف» (R3-BONA-API-2, bona.u04.ar.3): «الصك عليه
 * إيقاف؟» (a frozen title deed) and «عندي إيقاف خدمات» are real-estate talk, and the PDPL opt-out line tells clients to
 * reply «إيقاف». "Do not send to me": «لا ترسل لي صور» is about photos. Never the bare «لا ترسل»: it answers "shall I
 * send the brochure?".
 */
export const STOP_ALONE = Object.freeze([
  'إيقاف', 'لا ترسل لي', 'لا ترسلي لي', 'لا ترسلون لي', 'لا ترسلوا لي', 'لا ترسلولي',
  'لا ترسل رسائل', 'لا ترسلي رسائل', 'لا ترسلون رسائل', 'لا ترسلوا رسائل', 'ما أبي رسائل', 'ما أبغى رسائل', 'ما أريد رسائل', 'ما أبي رسائلكم', 'ما أبغى رسائلكم',
  'أوقف', 'أوقفوا', 'وقفوا', 'عدم التواصل', 'عدم المراسلة', 'عدم مراسلتي', 'إلغاء الاشتراك', 'الغي الاشتراك', 'الغوا الاشتراك',
]);
/** What may stand next to a STOP_WORDS or STOP_ALONE entry: courtesies, "to me", "again", and words for messages. */
const ASIDE = new Set(normalise(`please pls plz ok okay no yes yeah hi hello hey sorry thanks thank thx ty you u sir bro brother man friend my just right now immediately
  again anymore enough khalas everything bona dana
  i i'm im said me it this that can could would want to not don't dont interested bought already cancel and wrong number
  whatsapp notifications message messages msg msgs msging messaging text texts texting contacting calling replying answering sending writing
  bothering disturbing annoying harassing talking asking chatting chat pinging following up reply
  spam spamming ads offers stuff marketing promotions subscription auto bot ai all the these those your ur
  لو سمحت سمحتي سمحتوا سمحتم من فضلك فضلكم رجاء الله يخليك يخليكم شكرا خلاص السلام عليكم مرحبا مرة ثانية ثاني أخرى أبدا نهائيا
  يرجى أرجو الرجاء أبي أبغى أريد معي لي علي أي شي شيء رسائل رسائلكم الرسائل إزعاج يا أخي والله يكفي`).split(' '));

/** What makes a stop phrase a question about our silence: these words govern it (`asked`). */
const WHY_AR = new Set(['ليش', 'ليه', 'لماذا', 'علاش']);
const ASKS = new Set(['why', 'did', ...WHY_AR, 'هل', 'سبب']);
/** Whom the question may name between its first word and the phrase ("why did the assistant stop replying"). */
const ASKED_OF = new Set(('do does you u guys your the ai bot assistant bona team agent they he she it all always just suddenly '
  + 'انت انتي انتم انتو بونا المساعد المساعده البوت الفريق فجاه الي حتي الان للحين الحين لحد اليوم دايم دايما').split(' '));
/** "That's why", "don't ask why", «لأي سبب»: no question. */
const NO_QUESTION = new Set(["that's", 'thats', 'is', 'ask', 'لاي']);
const TO_ME = new Set(['علي', 'عليا', 'معي', 'معاي', 'لي']);
/** «أنتم» before a plural verb: «وأنتم لا تتواصلون معي» says it of us. Not «مين أنتم لا تتواصلون معي» (who are you? …). */
const YOU_AR_RE = /^و?انت[مو]?$/u;
const WHO_AR = new Set(['مين', 'من', 'منو']);
/** He wrote, asked or was promised something, «ولا تراسلوني»: he waits for us. */
const WAITS_RE = /^و?(?:كلمت|راسلت|اتصلت|تواصلت|ارسلت|طلبت|وعدتو|انتظر|منتظر)/u;
/** "(please) don't" before "stop messaging me". "If / why / you don't stop …" is an order. */
const DO_NOT_RE = /^(?:(?:please|pls) )?(?:don't|dont|do not|never)$/;
const NOT = new Set(['not', "don't", 'dont', 'never']);
/** Somebody else, or one kind of message, after a stop phrase (`aboutOther`). Not the family: "do not contact my wife" is an order. */
const TO_THE = new Set('to with the my our his her their your that any مع علي'.split(' '));
const OTHERS = new Set(normalise(`owner owners landlord tenant tenants agent agents broker seller buyer guard developer
  المالك الملاك المستأجر المستأجرين الوكيل الوسيط البائع المشتري الحارس العميل العملاء معه معها معهم معاه معاها معاهم صوتية الصوتية صور الصور`).split(' '));
/** "Don't message me in English", «لا تراسلني بالانجليزي»: about the language, he still wants an answer. */
const IN_LANGUAGE_RE = /^(?:(?:me|us|in|علي|معي) )*(?:english|arabic|(?:بال)?(?:انجليزي|انقليزي|عربي)ه?)(?: |$)/u;
/** «… وش صار؟» after a stop phrase: he asks why nobody answers. */
const WHAT_HAPPENED_RE = /(?:^| )(?:وش|ايش|شو) (?:صار|السالفه|السبب|القصه)(?: |$)/u;

/** Before a data phrase: here is, this is, I send you, I sent («هذي», «تفضل», «أرسلت لك») … (`offered`; at most OFFER_WORDS words). */
const OFFER_RE = new RegExp('(?:^| )(?:here is|here are|here\'s|heres|this is|these are'
  + "|(?:i|i'll|ill|i'm|im|i've|ive|me|we|we'll)(?: (?:can|could|will|would|may|shall|should|just|also|already|now|have|want to|like to|need to))*"
  + ' (?:send|sent|sending|give|gave|giving|share|shared|sharing|provide|provided|forward|forwarded|email|emailed)(?: (?:you|u))?(?: with)?'
  + '|(?<!هل )(?:هذه|هذي|هاذي|هذا)|تفضل|تفضلي|تفضلوا|اليك|اليكم'
  + '|(?:ارسل|ارسلت|برسل|بارسل|سارسل|اعطيت|عطيت) (?:لك|لكم)|(?:ا|ب|با)?(?:رسلك|رسلكم|عطيك|عطيكم)|ا?عطيتك|ا?عطيتكم)$', 'u');
const OFFER_WORDS = 10;
const OF_MINE = new Set(['my', 'all', 'of', 'the', 'some', 'full', 'كل', 'جميع']);
/** He gave his details and asks for them back, or who sees them: a request again, wherever it stands in the message. */
const ABOUT_THEM_RE = /^(?:delet|remov|eras|forget|who|keep|kept|safe|secur|stor|احذف|حذف|امسح|مسح|ازيل|ازل|شيل|مين|وين|يشوف|محفوظ|احترم)/u;
/** Next to "I gave you" these make a question or a no of it: «ما عطيتكم بياناتي». */
const NO_OFFER = new Set(['why', 'when', 'did', ...WHY_AR, 'ما', 'لم', 'متى'].map((w) => normalise(w)));
/** The privacy phrases a client can hand over. */
const HANDED_RE = /data|بياناتي|معلوماتي/;
/** [phrase, kind]: a deletion request first (it holds "my data"), then the privacy phrases. */
const DATA = Object.freeze([
  ...['delete my data', 'remove my data', 'erase my data', 'delete my number', 'احذف بياناتي', 'امسح بياناتي', 'حذف بياناتي', 'احذفوا رقمي']
    .map((p) => [p, 'deletion']),
  ...['my personal data', 'personal data', 'my data', 'privacy policy', 'pdpl', 'بياناتي الشخصية', 'معلوماتي الشخصية', 'سياسة الخصوصية',
    'حماية البيانات', 'خصوصيتي'].map((p) => [p, 'privacy']),
]);
export const DATA_PHRASES = Object.freeze(DATA.map(([p]) => p));
export const PERSON_PHRASES = Object.freeze([
  'speak to a person', 'talk to a person', 'a real person', 'someone from your team', 'call me',
  'أكلم شخص', 'أتكلم مع شخص', 'التحدث إلى شخص', 'أحد من الفريق', 'موظف', 'اتصل بي', 'اتصلوا بي',
]);

const tokens = (list) => list.map((p) => words(p));
const STOP_T = tokens(STOP_PHRASES);
const STOP_W = new Set(STOP_WORDS.map((w) => normalise(w)));
const STOP_ALONE_T = tokens(STOP_ALONE);
const DATA_T = DATA.map(([p, kind]) => [words(p), kind]);
const PERSON_T = tokens(PERSON_PHRASES);

/** A text without its links ("…/unsubscribe" is no word of the client's): word by word, so a long text is read once. */
const withoutLinks = (text) => text.replace(/\S+/gu, (w) => (/^(?:www\.|[\w-]+(?:\.[\w-]+)+\/)/iu.test(w) ? ' ' : w.replace(/https?:\/\/.*$/iu, ' ')));
/** As people type it: «لاتراسلني», «ولا تراسلني», «لا عاد تراسلني» (no more) read as «لا تراسلني». */
const LA_RE = /^(و?لا)(عاد|(?:تراسل|تتواصل|ترسل).*|ترد)$/u;
function plainNo(ws) {
  const out = [];
  let waits = false;
  for (const w of ws.flatMap((x) => LA_RE.exec(x)?.slice(1) ?? [x])) {
    const before = out.at(-1);
    if (w === 'عاد' && (before === 'لا' || before === 'ولا')) continue;
    if (before === 'ولا' && !waits && w.startsWith('تراسل')) out[out.length - 1] = 'لا';
    waits ||= WAITS_RE.test(w);
    out.push(w);
  }
  return out;
}
/** The client's own words, clause by clause; a letter held down ("stoppp") is typed once. */
const clausesOf = (text) => (typeof text === 'string' ? withoutLinks(text).split(/[.!?؟،,;؛:…\n\r]+/u) : [])
  .map((c) => plainNo(words(c.replace(/(\p{L})\1{2,}/gu, '$1')))).filter((c) => c.length > 0);

/** Where `phrase` (words) occurs as a run of whole words in `ws`. */
function runsIn(ws, phrase) {
  const at = [];
  for (let i = 0; phrase.length > 0 && i + phrase.length <= ws.length; i += 1) if (phrase.every((w, k) => ws[i + k] === w)) at.push(i);
  return at;
}

/** «ليش وقف الرد؟», "why did you stop replying?", «لا ترد علي ليش», «أنتم لا تتواصلون معي»: he wants the answers. `c`: the clause, the phrase at `i`. */
function asked(c, i, length) {
  let j = i - 1;
  while (j >= 0 && ASKED_OF.has(c[j])) j -= 1;
  const first = c[j]?.replace(/^و(?=ليش|ليه|لماذا|علاش|هل)/u, '');
  if ((ASKS.has(first) && !NO_QUESTION.has(c[j - 1])) || (first === 'come' && c[j - 1] === 'how')) return true;
  if (c[i] === 'stop' && i <= 3 && DO_NOT_RE.test(c.slice(0, i).join(' '))) return true;
  if (c[i + 1]?.endsWith('ون') && YOU_AR_RE.test(c[i - 1]) && !WHO_AR.has(c[i - 2])) return true;
  let k = i + length;
  while (TO_ME.has(c[k])) k += 1;
  return (k === c.length - 1 && WHY_AR.has(c[k])) || WHAT_HAPPENED_RE.test(c.slice(k, k + 6).join(' '));
}

/** "do not contact the owner", «لا تتواصل مع المالك», «إيقاف الرسائل الصوتية»: `k` is the word after the phrase. */
function aboutOther(c, k) {
  let j = k;
  while (TO_THE.has(c[j])) j += 1;
  return OTHERS.has(c[j]) || IN_LANGUAGE_RE.test(c.slice(k, k + 6).join(' '));
}

/** "Can I send you my data?", «هذي بياناتي الشخصية»: he gives his details, he asks nothing about them. */
function offered(c, i) {
  let j = i;
  while (j > 0 && OF_MINE.has(c[j - 1])) j -= 1;
  const before = c.slice(Math.max(0, j - OFFER_WORDS), j);
  return OFFER_RE.test(before.join(' ')) && !before.some((w) => NO_OFFER.has(w));
}

/** How many words of `ws` are no ASIDE words. */
const others = (ws) => ws.filter((w) => !ASIDE.has(w) && !STOP_W.has(w)).length;
/**
 * Whether `phrase` stands in the clause `c`, with no "not" before it ("don't stop"), and holds all the `rest` words of the
 * message (or of its clause) that are no ASIDE words.
 */
const alone = (c, phrase, rest) => runsIn(c, phrase).some((i) => !NOT.has(c[i - 1]) && others(c.slice(i, i + phrase.length)) === rest);

/**
 * The first list one message's text matches, or null.
 * @param {unknown} text
 * @param {{ person?: boolean }} [o]  `person: true` also reads the person list (email, DESIGN §9.2)
 * @returns {{ list: 'stop'|'data'|'person', kind: 'stop'|'privacy'|'deletion'|'person' } | null}
 */
export function matchStopWords(text, { person = false } = {}) {
  const clauses = clausesOf(text);
  const ws = clauses.flat();
  if (!ws.length) return null;
  const has = (phrase, but = () => false) => clauses.some((c) => runsIn(c, phrase).some((i) => !but(c, i)));
  const asksAboutThem = ws.some((w) => ABOUT_THEM_RE.test(w));
  for (const [phrase, kind] of DATA_T) {
    const handed = kind === 'privacy' && !asksAboutThem && HANDED_RE.test(phrase.join(' '));
    if (has(phrase, handed ? offered : undefined)) return { list: 'data', kind };
  }
  if (STOP_T.some((p) => has(p, (c, i) => asked(c, i, p.length) || aboutOther(c, i + p.length)))) return { list: 'stop', kind: 'stop' };
  const rest = others(ws);
  if (STOP_ALONE_T.some((p) => clauses.some((c) => alone(c, p, rest)))) return { list: 'stop', kind: 'stop' };
  if (ws.length <= BARE_STOP_MAX_WORDS && clauses.some((c) => c.some((w) => STOP_W.has(w) && alone(c, [w], others(c))))) return { list: 'stop', kind: 'stop' };
  if (person && PERSON_T.some((p) => has(p))) return { list: 'person', kind: 'person' };
  return null;
}
