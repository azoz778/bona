// Default-deny PDF gate (pattern from ~/kian-pipeline/kian_group_intake.py `classify_pdf`).
// A PDF only reaches the AI when it plausibly looks like a property brochure. Everything
// else — invoices, IDs, contracts, bank statements, tax certificates — is rejected and
// NEVER copied into the repo.
//
// Two tiers of sensitive keyword, because one flat list was both too strict and too loose:
//   HARD_DENY — the words that name a passport, an ID card, a bank statement, a payslip, an
//               invoice or a tax certificate. Absolute when the document names itself with
//               them: in the file name, on its first page or in its opening text. Further in
//               (a brochure's "documents needed to reserve" page) they count like SOFT_DENY.
//   SOFT_DENY — صك (title deed), رخصة (licence), عقد إيجار (lease), "terms and conditions",
//               a printed IBAN line, the payment page (تحويل بنكي, شيك), VAT lines, the
//               booking requirements (الهوية الوطنية), إيصال الخدمات, فاتورة الكهرباء and the
//               سجل تجاري footer: all of these legitimately appear INSIDE a developer's
//               brochure, so they only deny when the document carries no strong property
//               signal of its own.
//
// The AI pass is a second, independent gate; this one is cheap and runs first.

const HARD_DENY = [
  // Arabic — identity, banking, payroll, tax, registration
  'جواز سفر', 'بطاقة الهوية', 'بطاقة هوية',
  'كشف حساب', 'كشف الحساب',
  'قسيمة راتب', 'مسير رواتب', 'إشعار راتب',
  // Headings, tolerant of ال and of any whitespace or a line break inside them (extract_pdf.py
  // keeps newlines): a tax invoice, and a receipt of a transfer, booking or payment. A receipt
  // heading is a line that STARTS with إيصال and goes straight on to what it is for: no other word
  // between them, so «تم إيصال الخدمات قبل استلام الوحدة» and «إيصال الخدمات» + «طرق الدفع» stay
  // brochure lines (إيصال is also the connection of the utilities). «الإيصال البنكي» is a heading too; «عربون» only
  // with «حجز» after it, so a requirement line «إيصال عربون الوحدة» stays a brochure line (PR 230 round 3, C1 + C2).
  '(?:ال)?فاتور[ةه]\\s+(?:ال)?ضريبي[ةه]',
  '(?:^|[\\r\\n])[^\\S\\r\\n]*(?:ال)?[إا]يصال\\s+(?:ال)?(?:تحويل|بنكي|حوالة|حجز|عربون\\s+(?:ال)?حجز|سداد|دفع|استلام|[إا]يداع)',
  'سند قبض', 'سند صرف', 'مبلغ مستلم',
  'شهادة تسجيل',
  'عقد بيع', 'اتفاقية', 'وكالة شرعية',
  // English
  'passport', 'national id', 'identity card', 'id card',
  'bank statement', 'account statement', 'estatement', '\\be[- ]statement', 'swift code',
  'payslip', 'pay slip', 'salary slip', 'payroll',
  'invoice', 'receipt', 'vat certificate', 'vat registration', 'tax registration',
  'commercial registration', 'zakat',
  'purchase agreement', 'non[- ]disclosure', 'power of attorney', 'cheque', 'salary',
];

// Deliberately short. Each of these has a high false-positive rate on real brochures: a
// developer prints his licence number, a title deed number, the lease terms of a rental
// unit, the terms and conditions of a reservation, and his company IBAN for the deposit.
// The payment, VAT, booking-requirement, utility and CR-footer words came from HARD_DENY
// (bona.u21.ar.1): a real Arabic brochure prints every one of them.
const SOFT_DENY = [
  'صك', 'رخصة', 'عقد إيجار', 'الشروط والأحكام', 'آيبان', 'الآيبان',
  'حوالة بنكية', 'تحويل بنكي', 'شيك', 'ضريبة القيمة المضافة', 'الرقم الضريبي',
  'الهوية الوطنية', 'هوية وطنية', 'فاتورة', 'إيصال', 'سجل تجاري',
  'iban', 'licence', 'license', 'lease agreement', 'terms and conditions', 'e[- ]statement',
];

const join = (list) => new RegExp(list.join('|'), 'i');

export const HARD_DENY_RE = join(HARD_DENY);

// A FILLED-IN national ID / Iqama field: a label, then within 20 characters a 10-digit number that
// starts with 1 (citizen) or 2 (resident), Arabic-Indic digits too. A brochure never prints a
// person's ID number; a booking form, a lease, a deed and an ID always do. A requirement line with
// no number ("صورة الهوية الوطنية مطلوبة") does not match. The gap may not hold the label of another
// 10-digit number (a Riyadh/Dammam CR 1010…/2050…, a FAL licence 11…, a phone, an account).
// «رقم الهوية العقارية» is the property registry number, not a person's: it is not a label.
const DIGIT = '0-9\u0660-\u0669\u06F0-\u06F9';
const ID_LABEL = [
  'رقم\\s*(?:ال)?هوي[ةه](?!\\s*(?:ال)?(?:عقاري|مشروع|بصري))', '(?:ال)?هوي[ةه]\\s*(?:ال)?وطني[ةه]', 'رقم\\s*(?:ال)?[إا]قام[ةه]',
  '\\bnational\\s*id\\b', '\\bid\\s*(?:no|number|#)', '\\biqama\\b',
].join('|');
const NOT_AN_ID_LABEL = [
  'سجل', 'تجار', 'س\\.\\s*ت', 'فال', 'رخص', 'ترخيص', 'ضريب', 'جوال', 'هاتف', 'حساب', 'صك', '[آا]يبان',
  'iban', 'vat', 'tax', '\\bc\\.?\\s?r\\b', 'licen', 'phone', 'mobile', '\\btel\\b', 'fax',
].join('|');
export const NATIONAL_ID_FIELD_RE = new RegExp(
  `(?:${ID_LABEL})(?:(?!${NOT_AN_ID_LABEL})[^${DIGIT}]){0,20}[12\u0661\u0662\u06F1\u06F2][${DIGIT}]{9}(?![${DIGIT}])`,
  'i',
);
export const SOFT_DENY_RE = join(SOFT_DENY);
/** Kept for callers that only want "is this word sensitive at all". */
export const SENSITIVE_RE = join([...HARD_DENY, ...SOFT_DENY]);

// What a refusal says it found. The receipt and invoice headings are patterns, so they are named
// by a fixed word: a reason (the journal, the WhatsApp reply) never repeats the document's own text.
const said = (m) => (/يصال\s/.test(m) ? 'إيصال' : /فاتور[ةه]\s/.test(m) ? 'فاتورة ضريبية' : m);

// Positive brochure signals (Arabic + English). Deliberately property-specific.
const PROPERTY_TOKENS = [
  'مشروع', 'فيلا', 'شقة', 'شقق', 'بنتهاوس', 'دوبلكس', 'قصر', 'عمارة', 'أرض', 'مخطط',
  'غرف نوم', 'غرفة نوم', 'دورات مياه', 'دورة مياه', 'المساحة', 'صالة', 'مجلس', 'مطبخ',
  'الواجهة', 'للبيع', 'للإيجار', 'حي ', 'الدور', 'ريزيدنس', 'رزيدينس', 'سكني',
  'villa', 'apartment', 'penthouse', 'duplex', 'mansion', 'residence', 'townhouse',
  'bedroom', 'bathroom', 'sqm', 'sq\\.? ?m', 'square met', 'floor plan', 'for sale',
  'for rent', 'freehold', 'off[- ]plan', 'plot', 'majlis', 'living room', 'master suite',
  'developer', 'district', 'built[- ]up area',
];
export const PROPERTY_RE = join(PROPERTY_TOKENS);

const MIN_PAGES = 1; // one-page flyers and site plans go to the AI gate, which decides (owner sent one 2026-09-06)
/** Below this many characters per page there is effectively no text layer to read. */
export const SPARSE_CHARS_PER_PAGE = 40;
/** How many DISTINCT property words make a document's own property signal "strong". */
export const STRONG_PROPERTY_SIGNALS = 3;
/** A HARD_DENY word in this many opening characters (or on page 1) is the document naming itself. */
export const HARD_DENY_HEAD_CHARS = 200;

/** Fold Arabic presentation forms back to base letters (see extract_pdf.py::collapse). */
export function normaliseArabic(s) {
  return String(s ?? '').normalize('NFKC').replace(/ـ/g, '');
}

/** How many distinct property words the document uses. */
export function propertySignals(text) {
  const t = String(text ?? '');
  let n = 0;
  for (const token of PROPERTY_TOKENS) if (new RegExp(token, 'i').test(t)) n += 1;
  return n;
}

/**
 * @param {object} extraction  output of extract_pdf.py
 * @param {object} [opts]      { fileName, minPages }
 * @returns {{ok: boolean, reason: string, imageOnly?: boolean, signals?: number}}
 */
export function classifyPdf(extraction, opts = {}) {
  const minPages = opts.minPages ?? MIN_PAGES;
  if (!extraction || extraction.ok === false) {
    return { ok: false, reason: extraction?.error || 'unreadable PDF' };
  }
  const text = normaliseArabic(extraction.text || '');
  const pages = Number(extraction.pages || 0);
  // File names use hyphens/underscores where the phrases use spaces ("bank-statement.pdf").
  const name = normaliseArabic(opts.fileName || '').replace(/[-_.]+/g, ' ');

  // A document names itself on its first page (extract_pdf.py pageText[0]) or in its opening text.
  const firstPage = Array.isArray(extraction.pageText) ? normaliseArabic(extraction.pageText[0] || '') : '';
  const head = `${firstPage}\n${text.slice(0, HARD_DENY_HEAD_CHARS)}`;
  const hard = HARD_DENY_RE.exec(head) || HARD_DENY_RE.exec(name);
  if (hard) return { ok: false, reason: `looks like a private document ("${said(hard[0])}") — not published` };

  // A filled-in ID number is personal data wherever it is. The reason never repeats the number.
  if (NATIONAL_ID_FIELD_RE.test(text)) {
    return { ok: false, reason: 'looks like a private document (a national ID number) — not published' };
  }

  // An IBAN is the SUBJECT of a document when it is in the file name or opens the text;
  // a developer's payment line halfway down a brochure is not.
  const ibanRe = /iban|الآيبان|آيبان/i;
  if (ibanRe.test(name) || ibanRe.test(text.slice(0, 200))) {
    return { ok: false, reason: 'looks like a private document ("IBAN") — not published' };
  }

  if (pages < minPages) return { ok: false, reason: `only ${pages} page${pages === 1 ? '' : 's'} — too short for a brochure` };

  const signals = propertySignals(text);
  // A HARD_DENY word further in still denies a document with no property content of its own.
  const soft = SOFT_DENY_RE.exec(text) || SOFT_DENY_RE.exec(name) || HARD_DENY_RE.exec(text);
  if (soft && signals < STRONG_PROPERTY_SIGNALS) {
    return { ok: false, reason: `looks like a legal or financial document ("${said(soft[0])}") with no property content — not published`, signals };
  }

  // A brochure designed in Canva/Illustrator often carries no text layer at all. That is
  // NOT a local accept: the page renders go to the AI, which is the gate that decides.
  const images = Number(extraction.embeddedImageCount || 0);
  const candidates = Array.isArray(extraction.candidates) ? extraction.candidates.length : 0;
  const perPage = text.length / Math.max(1, pages);
  const imageHeavy = images >= pages || candidates >= Math.max(2, Math.ceil(pages / 2)) || Boolean(extraction.rendered);
  const imageOnly = perPage < SPARSE_CHARS_PER_PAGE && imageHeavy;

  const hit = PROPERTY_RE.exec(text);
  if (hit) return { ok: true, reason: `property brochure signals found ("${hit[0]}")`, imageOnly, signals };
  if (imageOnly) {
    return {
      ok: true,
      imageOnly: true,
      signals,
      reason: `no readable text layer (${perPage.toFixed(0)} chars/page over ${pages} pages, ${images} images) — the AI reads the pages and decides`,
    };
  }

  return { ok: false, reason: 'no property-brochure signals — rejected (default-deny)', signals };
}
