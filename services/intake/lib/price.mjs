// TAQEEM cross-check: a price may only be published when the NUMBER is actually printed in
// the brochure (or typed by the owner). The model is not trusted to have read one — this
// module looks the figure up in the PDF's text layer and in the caption.
const ARABIC_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9', '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };

/** Arabic-Indic / Persian digits -> ASCII. */
export const westernise = (s) => String(s ?? '').replace(/[٠-٩۰-۹]/g, (d) => ARABIC_DIGITS[d] ?? d);

const SEP = '[\\s.,،\'’ ٫٬  ]*';

/**
 * Every way `amount` can be printed, as a regular expression over westernised text: the exact digit
 * run with any thousands separators between digits, then "4.5m" / "4.5 million" / "4.5 millions" / "٤٫٥ مليون" /
 * "990k" / "٩٩٠ ألف". `flags` adds `g` for the callers that want every occurrence. (The plurals, as the copy guard reads
 * them, so pipeline.mjs refusedFigureIn finds a refused figure written "from 4.5 millions": r8 #3, Claude r7 B2.)
 */
function figurePatterns(amount, flags = '') {
  const out = [];
  const body = String(Math.round(amount)).split('').join(SEP);
  // Not part of a longer figure on either side: 450,000 is not "printed" inside 1,450,000, nor
  // 319,015 inside 319,015,000.
  // ("SAR 1,250,000.00" and "ر.س.1,250,000" still count: a decimal tail or a dot before the figure is not more digits.)
  out.push(new RegExp(`(?<!\\d[.,٫٬'’]?)${body}(?![\\d]|[,٬'’]\\d|[.٫]\\d{3})`, flags));
  for (const [div, words] of [[1e6, ['m', 'mn', 'millions?', 'مليون', 'ملايين']], [1e3, ['k', 'thousands?', 'ألف', 'الف', 'آلاف', 'الاف']]]) {
    const v = amount / div;
    if (!(v >= 1 && v < 1000)) continue;
    const s = Number(v.toFixed(3)).toString().replace('.', '[.,٫]');
    for (const w of words) {
      // "4.5m" / "990k" only written solid: "20 m" is twenty metres, not twenty million. And not the "m" of m² / m2 / m³:
      // "Total area 4.5m²", "Plot 136m2" are areas (r10 #2, Codex r9 NB1 = Claude r9 NB2).
      const solid = w === 'm' || w === 'k';
      const gap = solid ? '' : '\\s*';
      out.push(new RegExp(`(?<![\\d.,٫])${s}${gap}${w}(?![a-z\\u0600-\\u06ff${solid ? '²³\\d' : ''}])`, `i${flags}`));
    }
  }
  return out;
}

/**
 * @param {string} text   PDF text layer and/or caption
 * @param {number} amount the price the model returned
 * @returns {boolean} true when the number is genuinely printed
 */
export function priceAppearsIn(text, amount) {
  if (!Number.isFinite(amount) || amount <= 0) return false;
  const t = westernise(text || '');
  if (!t) return false;
  return figurePatterns(amount).some((re) => re.test(t));
}

/**
 * Every place `amount` is printed in `text`, by priceAppearsIn's figure rules: `{ index, end }` offsets into
 * the text (westernise turns one digit into one digit, so they hold for the text as given), leftmost first.
 */
export function figureMatches(text, amount) {
  if (!Number.isFinite(amount) || amount <= 0) return [];
  const t = westernise(text || '');
  const out = [];
  for (const re of figurePatterns(amount, 'g')) for (const m of t.matchAll(re)) out.push({ index: m.index, end: m.index + m[0].length });
  return out.sort((x, y) => x.index - y.index);
}

/**
 * The currency marks a brochure prints beside a price, and the currencies each can stand for —
 * matched on NFKC-folded text (Arabic presentation forms -> letters; ﷼ folds to "ریال", Farsi yeh).
 * The specific ones come first: "ريال عماني" is Omani, "ريال سعودي" Saudi; a bare "ريال", ﷼ or
 * "riyal" is RIYAL — the riyal of the country the property is in (riyalOf).
 */
const RIYAL = 'RIYAL';
/** An Arabic abbreviation's letters stand alone: nothing of the Arabic block right before the first ("مدارس", "شارع"). */
const ABBR = '(?<![\\u0600-\\u06ff])';
/**
 * The word goes on: an Arabic letter, a vowel mark or a tatweel follows — not Arabic punctuation (، ؛ ؟ ٪ ۔),
 * which ends a word like a space does (final review I1: the whole Arabic block here lost "ر.س،" its mark).
 */
const WORD_GOES_ON = '[\\u0620-\\u065f\\u066e-\\u06d3\\u06d5-\\u06ff]';
/**
 * A spaced dotted form ("ر. س") is a mark only where the word ends, like the undotted ones: "د. إبراهيم" is a doctor.
 * ر.س / ر.ع / ر.ق / د.ك / د.إ — the letters `a` and `b` standing on their own. Dotted ("ر.س", "ر. س") they are
 * the mark whatever follows: "ر.س،", "ر.سـ", even "ر.سشاملة" with the space lost. Undotted ("رس", "ر س") only
 * when the word ends there: "رسوم" (fees), "رسمي", "رعاية", "رقم" are words, not marks.
 */
const abbr = (a, b) => `${ABBR}${a}(?:\\.${b}\\.?|\\.\\s${b}(?:\\.|(?!${WORD_GOES_ON}))|\\s?${b}(?:\\.|(?!${WORD_GOES_ON})))`;
const MARKS = [
  ['ر[يی]ال\\s*(?:عماني|عُماني)|omani\\s+(?:riyals?|rials?)', ['OMR']],
  ['ر[يی]ال\\s*قطري|qatari\\s+riyals?', ['QAR']],
  ['ر[يی]ال\\s*سعودي|saudi\\s+riyals?', ['SAR']],
  ['ر[يی]الا?ت?|riyals?|rials?', [RIYAL]],
  [abbr('ر', 'س'), ['SAR']],
  [abbr('ر', 'ع'), ['OMR']],
  ['\\bSAR\\b|\\bS\\.?R\\b\\.?|\u20c1', ['SAR']],
  [`\\bAED\\b|\\bDhs?\\b\\.?|dirhams?|درهم|${abbr('د', 'إ')}`, ['AED']],
  // Other dollars, named by their prefix: Australian, Canadian, Hong Kong, New Zealand, Singapore, Taiwan dollars,
  // the Brazilian real (R$), the Mexican peso (MX$). Before USD, which takes every other "$" — "US$", "$" alone,
  // and a "$" written straight after a word ("price$1,250,000", "from$…": final review M1).
  ['(?<![A-Za-z])(?:A|AU|C|CA|CAD|AUD|HK|HKD|NZ|NZD|S|SG|SGD|NT|TWD|R|MX|MXN)\\$', ['OTHER']],
  ['US\\$|\\bUSD\\b|\\$|dollars?|دولار', ['USD']],
  ['\\bEUR\\b|€|euros?|يورو', ['EUR']],
  ['\\bOMR\\b', ['OMR']],
  ['\\bGBP\\b|£|pounds?(?:\\s+sterling)?|sterling|إسترليني|استرليني', ['GBP']],
  ['جنيه', ['GBP', 'EGP']],
  [abbr('ر', 'ق'), ['QAR']],
  // Currencies the site does not print: never this price's, and never a bare figure either. ("XY$" here only
  // counts after a figure, "1,250,000 XY$": before one, USD above has already taken the "$".)
  // Bulgarian leva (лв) and Croatian kuna (kn, a word of its own): a euro-area property's old-currency price (final review M7).
  ['\\b(?:QAR|KWD|BHD|EGP|JOD|TRY|CHF|CAD|AUD|INR|PKR|CNY|JPY|RUB|BGN|HRK)\\b|(?<![A-Za-z])[A-Z]{1,3}\\$|\\bTL\\b|₺|دينار|لير[ةه]'
    + `|${abbr('د', 'ك')}|(?<![\\u0400-\\u04ff])лв(?![\\u0400-\\u04ff])|(?-i:\\bkn\\b)`, ['OTHER']],
];

/** The Arabic abbreviations' letter pairs: ر.س, ر.ع, ر.ق, د.إ, د.ك. */
const AR_ABBREVIATIONS = [['ر', 'س'], ['ر', 'ع'], ['ر', 'ق'], ['د', 'إ'], ['د', 'ك']];
/**
 * An abbreviation's first letter stands alone when no Arabic LETTER, vowel mark or tatweel comes right before it:
 * punctuation (، ؛ ؟ ٪ ۔) and digits end a word like a space ("ملاحظة،ر. س 2000", "٢٠٠٠ر. س": Codex r6 #3, r7 #2).
 */
const NO_LETTER_BEFORE = `(?<!${WORD_GOES_ON})`;
/** The codes of the currencies the site prints (r8 #2), and the others: `codes` is both, in this order. */
const SITE_CODES = String.raw`(?:SAR|SR|S\.\s?R\.?|AED|Dhs?|USD|EUR|GBP|OMR|QAR|KWD|BHD|EGP)`;
const OTHER_CODES = String.raw`(?:JOD|TRY|CHF|CAD|AUD|INR|PKR|CNY|JPY|RUB|BGN|HRK|TL|[A-Z]{1,3}\$|(?-i:kn))`;
const CODES = `(?:${SITE_CODES}|${OTHER_CODES})`;
const WORDS = String.raw`(?:riyals?|rials?|dirhams?|dollars?|euros?|pounds?(?:\s+sterling)?|sterling)`;
/**
 * The Arabic currency names as whole words (bona.u19.ar.1): "ريال" inside "إمبريال", "ميموريال" or "ريالتو" (a model or a
 * tower named Imperial, Memorial, Rialto) is no currency. Before a name: no Arabic letter, past the clitics و / ف,
 * ب / ل / ك / لل and ال (a tatweel may follow one: "بـريال"), or a scale word glued to it ("مليونريال", "ألفريال": a text
 * layer that lost the space), or a number word glued to it that is a word of its own ("عشرةريال", "خمسينريال",
 * "ألفينريال": AR_NUMBER_WORD; the "ست" in "إندستريال" is no number). After it: no Arabic letter (a vowel mark, a tatweel,
 * a digit or punctuation ends it), past its accusative, dual or plural ("ريالاً", "ريالات", "دولارين", "ليرات"), a pronoun
 * on the riyal ("ريالاتها", "ريالهم", "ريالك") and the riyal's country ("ريال سعودي"). (Claude review C1: both were money
 * before the bound.)
 */
const AR_NAME_LETTER = String.raw`[\u0621-\u063f\u0641-\u064a\u066e-\u06d3\u06d5\u06fa-\u06ff]`;
const AR_UNITS = String.raw`(?:ثلاث|[أا]ربع|خمس|ست|سبع|ثمان|تسع)`;
const AR_NUMBER_WORD = String.raw`(?<!${AR_NAME_LETTER})[وب]?(?:(?:واحد|${AR_UNITS}|ثماني|عشر)[ةه]?|[اإ]ثن(?:ان|ين)|(?:عشر|${AR_UNITS})(?:ون|ين)`
  + String.raw`|${AR_UNITS}?(?:مئ|مائ|مي)(?:ة|ه|تان|تين|تي)|[أاآ]لف(?:ان|ين|ي)|مليون(?:ان|ين|ي)|مليار(?:ات|ان|ين|ي)?)`;
const AR_NAME_BEFORE = String.raw`(?:(?<!${AR_NAME_LETTER})[وف]?\u0640?(?:لل|[بلك])?\u0640?(?:ال)?|(?<=مليون|ملايين|[أاآ]لف|[أاآ]لاف|${AR_NUMBER_WORD}))`;
const ARABIC = String.raw`(?:${AR_NAME_BEFORE}(?:ر[يی]ال(?:ات|ا|ان|ين)?(?:ه|ها|هما|هم|هن|ك|كما|كم|كن|نا)?(?:\s*(?:سعودي|عماني|عُماني|قطري))?|درهم(?:ا|ان|ين)?|دولار(?:ات|ا|ان|ين)?|يورو`
  + String.raw`|جنيه(?:ات|ا|ان|ين)?|دينار(?:ات|ا|ان|ين)?|لير(?:ة|ه|ات|تان|تين)|[إا]سترليني(?:ة|ه)?)(?!${AR_NAME_LETTER}))`;
/** A figure right after a mark: spaces, then one colon, dash or "=" at most ("ر.س 2000", "ر.س2000", "ر.س: 2000"). */
const FIGURE_NEXT = String.raw`(?=\s*[:\-–—=]?\s*[\d٠-٩۰-۹])`;
const ABBREVIATIONS = `(?:${AR_ABBREVIATIONS.map(([a, b]) => `${NO_LETTER_BEFORE}${a}(?:\\.${b}\\.?|\\.\\s${b}(?:\\.|(?!${WORD_GOES_ON}))|\\s?${b}(?:\\.|(?!${WORD_GOES_ON})))`
  + `|${a}\\.${b}\\.?${FIGURE_NEXT}`).join('|')})`;
const SYMBOLS = String.raw`(?:[$€£﷼\u20c1₺]|(?<![\u0400-\u04ff])лв(?![\u0400-\u04ff]))`;
/**
 * ONE list of the currency marks — every mark MARKS above reads — for the guards that keep money OUT of the text: the
 * free-text money rule (pipeline.mjs CUR, DOTTED_MARK_G), the model-name guard (NAME_CURRENCY_RE) and the listing-copy
 * guard (claude.mjs PRICE_IN_COPY_RE) are all built from it (r7 #2). MARKS decides a figure's currency; these guards
 * decide that a text states money at all, and a mark they miss lets a price into the published text — so whatever
 * MARKS reads, they read (price-pages.test.mjs "r7 #2" holds a row per mark). Regular-expression sources, read
 * case-insensitively over the text as written (not NFKC-folded: ﷼ and the Farsi-yeh "ریال" are listed):
 *   - `codes`: Latin codes ("US$", "A$" and the other prefixed dollars with them), and `words`: Latin names — each a
 *     mark only where no LETTER continues it, so the guards put `(?<![A-Za-z])…(?![A-Za-z])` around them: "4500SAR"
 *     and "SAR4500" are marks (r6 #2), "SARAH" is not;
 *   - `siteCodes` and `otherCodes`: `codes` in two parts (r8 #2) — SAR SR S.R AED Dhs USD EUR GBP OMR QAR KWD BHD EGP,
 *     and the codes of the currencies the site does not print (JOD … HRK, TL, "XY$", kn), which the model-name guard
 *     reads as printed and only beside a money-sized figure ("Villa TL 120" is a unit code);
 *   - `arabic`: Arabic names as whole words, with their clitics and endings ("بالريال", "ريالات"), a country after the
 *     riyal ("ريال عماني") — never inside another word ("إمبريال", "ريالتو": bona.u19.ar.1);
 *   - `abbreviations`: ر.س / ر.ع / ر.ق / د.إ / د.ك as MARKS reads them (abbr) — dotted, the mark whatever follows;
 *     spaced ("ر. س") or undotted ("رس", "ر س") only where the word ends ("ر. سعيد", "رسوم" are words) — their first
 *     letter standing alone (NO_LETTER_BEFORE: "مُر. سعيد", "الدار. سعر" are words); and the tight dotted form glued to
 *     the word before it when a figure follows ("الاشتراكر.س 2000", "منر.س 850,000": r8 #2, Codex r7 #4) — MARKS does
 *     not read that one, so the guards read more than MARKS there, never less ("مُر.سعيد 2000" is still a word);
 *   - `dotted`: the dotted ones that a sentence-end dot could part from their figure, only where the word ends;
 *   - `symbols`: $ € £ ﷼ ⃁ ₺, and лв;
 *   - `countries`: what may stand between a figure and its currency ("4500 Saudi Riyals", "US dollars");
 *   - `any`: any one mark.
 */
export const MONEY_MARKS = Object.freeze({
  codes: CODES,
  siteCodes: SITE_CODES,
  otherCodes: OTHER_CODES,
  words: WORDS,
  arabic: ARABIC,
  abbreviations: ABBREVIATIONS,
  dotted: `${NO_LETTER_BEFORE}(?:${AR_ABBREVIATIONS.map(([a, b]) => `${a}\\.\\s?${b}`).join('|')})(?:\\.|(?!${WORD_GOES_ON}))`,
  symbols: SYMBOLS,
  countries: '(?:saudi|omani|qatari|emirati|uae|kuwaiti|bahraini|us)',
  any: `(?:(?<![A-Za-z])(?:${CODES}|${WORDS})(?![A-Za-z])|${ARABIC}|${ABBREVIATIONS}|${SYMBOLS})`,
});
/**
 * What may stand between a figure and its mark: spaces, a colon, a dash, "=" — on the same line. A mark a
 * line away is no mark of this figure ("AED 1,250,000" / "SAR prices on request": Codex r1 #1b); the page
 * check's "beside the figure" (claude.mjs currencyRule) is the same rule.
 */
const GAP = '(?:[^\\S\\n\\r\\v\\f\\u0085\\u2028\\u2029]|[:：\\-–—=])*';
/** …and across a line break: a mark the text layer split from its figure. It never makes the figure THIS currency's (r2 #1). */
const GAP_ANY_LINE = '[\\s:：\\-–—=]*';
const markTables = (gap) => ({
  before: MARKS.map(([src, cs]) => [new RegExp(`(?:${src})${gap}$`, 'i'), cs]),
  after: MARKS.map(([src, cs]) => [new RegExp(`^(?:[.,٫]\\d{1,2})?${gap}(?:\\/-)?${gap}(?:${src})`, 'i'), cs]),
});
const ON_LINE = markTables(GAP);
const ACROSS_LINES = markTables(GAP_ANY_LINE);
/** Directly beside the figure: only spaces between (r3 #5). Such a mark decides the figure's currency. */
const ADJACENT = markTables('[ \t\u00a0\u202f\u2009]*');
const marksIn = (slice, table) => {
  const folded = slice.normalize('NFKC');
  const hit = table.find(([re]) => re.test(folded));
  return hit ? hit[1] : [];
};

/**
 * Doubt, not a verdict (r14). Rounds 9–13 tried to tell from the text layer which words beside a figure make it no price —
 * an area, a price per m², a model code — and every guess moved the edge: an area or a rate settled as the sale price
 * with no check, or a real total lost its evidence. Now ANY measure or unit word on the line that prints the figure, or on
 * the non-empty line just above or below it, is doubt (measureNear), and doubt only sends the headline to its page, which
 * decides both ways (pipeline.mjs measureDoubt): a false hit costs one page check. ONE blunt list, case-insensitive, with no
 * exception for a model code or a column label:
 *   - Latin: m², m³, m2, m3 anywhere ("136m2", "M2A", "m²Built-up"); sqm, sq m, sq. m, sq ft, sq yd, sqft; square metre /
 *     meter / feet / foot / yard; metre(s), meter(s), ft, feet, hectare(s), acre(s), km, BUA, GFA, area(s) — as words, a
 *     digit may stand right before them ("250sqm");
 *   - Arabic, whole words with the clitics و / ف, ب / ل / ك / لل and ال in front: م² / م2 / م³ ("بالم2"), متر ("متر مربع",
 *     "مترا"), أمتار, امتار, هكتار, مساحة (مساحه, مساحات, مساحته, مساحتها); كم on its own (with a clitic it is "لكم", "بكم");
 *     and the visual-order "² م" — a lone 2 or 3 before م too ("2 م30000"), never a year ("تسليم 2022م": م alone is no unit).
 */
const AR_LETTER = String.raw`[\u0621-\u064a\u066e-\u06d3\u06d5\u06fa-\u06ff]`;
const AR_CLITICS = String.raw`[وف]?(?:لل|[بلك])?(?:ال)?`;
const MEASURE_WORD_RE = new RegExp([
  String.raw`m[²³23]`,
  String.raw`(?<![a-z])(?:sq\.?\s?(?:m|ft|yds?)|square\s+(?:met(?:re|er)s?|feet|foot|yards?))`,
  String.raw`(?<![a-z])(?:met(?:re|er)s?|ft|feet|hectares?|acres?|km|bua|gfa|areas?)(?![a-z])`,
  String.raw`(?<!${AR_LETTER})${AR_CLITICS}م[^\S\n]*(?:[²³]|[23٢٣۲۳](?![\d٠-٩۰-۹]))`,
  String.raw`(?:[²³]|(?<![\d٠-٩۰-۹][.,٫٬]?)[23٢٣۲۳])[^\S\n]*م(?!${AR_LETTER})`,
  String.raw`(?<!${AR_LETTER})${AR_CLITICS}(?:متر(?:ا|ان|ين|ات|ها|ه|\s*(?:ال)?مربع(?:ا)?|\s*(?:ال)?مكعب(?:ا)?)?|[أا]متار(?:ا|ها|ه)?|هكتار(?:ات|ا|ان|ين|ها|ه)?|مساح(?:ة|ه|ات|ته|تها))(?!${AR_LETTER})`,
  String.raw`(?<!${AR_LETTER})كم(?!${AR_LETTER})`,
].join('|'), 'i');
/** A line as printed and NFKC-folded with no tatweel or harakat: "²" is a unit as printed, presentation forms are letters folded. */
const measureWordIn = (line) => MEASURE_WORD_RE.test(line) || MEASURE_WORD_RE.test(line.normalize('NFKC').replace(/[\u0640\u064b-\u0652\u0670]/g, ''));

/**
 * Is `amount` printed in `text` (priceAppearsIn's figure rules: figureMatches) on a line with a measure or unit word on
 * it, or on the non-empty line just above or below it (MEASURE_WORD_RE)? Then the figure may be an area or a price per
 * m², or a real total beside a unit or a model code: the text layer cannot tell, only its page can (r14). `text` is ONE
 * page's text layer (pipeline.mjs reads each page on its own): a line of another page is no neighbour.
 * @returns {boolean}
 */
export function measureNear(text, amount) {
  const t = String(text ?? '');
  const hits = figureMatches(t, amount);
  if (!hits.length) return false;
  const lines = t.split('\n');
  const starts = [];
  let at = 0;
  for (const line of lines) {
    starts.push(at);
    at += line.length + 1;
  }
  const lineOf = (offset) => {
    let i = 0;
    while (i + 1 < starts.length && starts[i + 1] <= offset) i += 1;
    return i;
  };
  const nonEmpty = (i, step) => {
    for (let j = i + step; j >= 0 && j < lines.length; j += step) if (lines[j].trim()) return j;
    return -1;
  };
  return hits.some(({ index, end }) => {
    const first = lineOf(index);
    const last = lineOf(Math.max(index, end - 1));
    const around = [nonEmpty(first, -1), nonEmpty(last, 1)];
    for (let i = first; i <= last; i += 1) around.push(i);
    return around.some((i) => i >= 0 && measureWordIn(lines[i]));
  });
}

/** The countries where a bare riyal is not the Saudi one: their own currency is a riyal or rial too. */
const OWN_RIYALS = Object.freeze(['OMR', 'QAR', 'YER', 'IRR']);

/**
 * The currency a bare "ريال" / ﷼ / "riyal" stands for on the pages of a property whose own country prices
 * in `home` (model-prices.mjs countryCurrency): that country's riyal in Oman (OMR — worth about ten Saudi
 * riyals), Qatar (QAR, which the site does not print), Yemen and Iran; the Saudi riyal anywhere else,
 * and when the country is not known.
 */
export function riyalOf(home) {
  return OWN_RIYALS.includes(home) ? home : 'SAR';
}

/**
 * Is `amount` printed in `text` AS a price in `currency`? Some occurrence of it (priceAppearsIn's
 * figure rules) must carry a mark of that currency right beside it — its code, symbol or name — or,
 * when `bareCounts`, no currency mark at all. An occurrence marked with any other currency ("£1,250,000",
 * "$1,250,000", "1,250,000 AED") is that other currency's price, never this one's. The pipeline passes
 * `bareCounts: false` when a bare figure cannot be taken for `currency` — the property is not in the
 * country whose currency it is (pipeline.mjs printed()). `home` is the currency of the country the
 * property is in, printed by the site or not (model-prices.mjs countryCurrency): a bare "ريال" / ﷼ is
 * that country's riyal (riyalOf) — an Omani "190,000 ريال" is 190,000 OMR, never 190,000 SAR — and a
 * marked figure, so never a bare one. It reads only the figure and the marks beside it: whether the figure is an
 * area, a price per m² or a total beside a unit is doubt that only its page settles (measureNear, r14).
 * @returns {boolean}
 */
export function printedInCurrency(text, amount, currency, { bareCounts = true, home = null } = {}) {
  if (!Number.isFinite(amount) || amount <= 0 || typeof currency !== 'string' || !currency) return false;
  const t = westernise(text || '');
  if (!t) return false;
  const riyal = riyalOf(home);
  for (const re of figurePatterns(amount, 'g')) {
    for (const m of t.matchAll(re)) {
      const head = t.slice(Math.max(0, m.index - 24), m.index);
      const tail = t.slice(m.index + m[0].length, m.index + m[0].length + 32);
      const marksBy = ({ before, after }) => [...marksIn(head, before), ...marksIn(tail, after)].map((c) => (c === RIYAL ? riyal : c));
      // A mark directly beside the figure decides it — the one before first ("$ 1,250,000 SAR 4,687,500": the SAR
      // is 4,687,500's), else the one after; other marks on the line do not count for it (r3 #5).
      const own = [marksIn(head, ADJACENT.before), marksIn(tail, ADJACENT.after)].find((cs) => cs.length);
      if (own) {
        if (own.map((c) => (c === RIYAL ? riyal : c)).includes(currency)) return true;
        continue;
      }
      // THIS currency's mark counts only on the figure's own line; ANY other currency's mark, even one a line
      // away ("AED" / "1,250,000" split by the text layer), means the figure is not a bare one (r2 #1).
      if (marksBy(ON_LINE).includes(currency)) return true;
      if (bareCounts && marksBy(ACROSS_LINES).every((c) => c === currency)) return true;
    }
  }
  return false;
}
