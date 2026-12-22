import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  classifyPdf, HARD_DENY_RE, normaliseArabic, propertySignals, PROPERTY_RE, SENSITIVE_RE, SOFT_DENY_RE,
} from '../lib/classify.mjs';

const pdf = (over = {}) => ({ ok: true, pages: 8, text: '', embeddedImageCount: 20, candidates: [], ...over });

describe('classifyPdf — default deny', () => {
  it('rejects an unreadable PDF', () => {
    const v = classifyPdf({ ok: false, error: 'unreadable PDF: bad xref' });
    assert.equal(v.ok, false);
    assert.match(v.reason, /unreadable/);
  });

  it('rejects a PDF with no property signals at all', () => {
    const v = classifyPdf(pdf({ text: 'Minutes of the annual general meeting. Attendance list follows. '.repeat(20) }));
    assert.equal(v.ok, false);
    assert.match(v.reason, /default-deny/);
  });

  it('accepts a one-page flyer with property signals (the AI gate decides) and still rejects an empty document', () => {
    const v = classifyPdf(pdf({ pages: 1, text: 'Villa for sale, 5 bedrooms' }));
    assert.equal(v.ok, true);
    const z = classifyPdf(pdf({ pages: 0, text: '' }));
    assert.equal(z.ok, false);
  });

  const privateDocs = [
    ['a tax invoice', 'Tax Invoice No 00018 — VAT 15% — total SAR 237,199'],
    ['a bank statement', 'Account statement — IBAN SA3410000001400036697006'],
    ['an Arabic receipt', 'سند قبض بمبلغ وقدره خمسون ألف ريال'],
    ['an ID', 'بطاقة الهوية الوطنية — تاريخ الميلاد'],
    ['a contract', 'This purchase agreement is entered into between the parties'],
    ['a commercial registration', 'Commercial Registration certificate — سجل تجاري رقم ٤٠٣٠...'],
    ['a payslip', 'Payslip — salary for the month of August'],
  ];
  for (const [label, text] of privateDocs) {
    it(`rejects ${label} even when it also mentions a property`, () => {
      const v = classifyPdf(pdf({ text: `${text}. Villa, 5 bedrooms, 600 sqm.` }));
      assert.equal(v.ok, false, `${label} must never be published`);
      assert.match(v.reason, /private document/);
    });
  }

  it('rejects on the file name alone', () => {
    const v = classifyPdf(pdf({ text: 'Villa for sale in Jeddah, 5 bedrooms' }), { fileName: 'bank-statement-august.pdf' });
    assert.equal(v.ok, false);
  });

  it('accepts an English brochure', () => {
    const v = classifyPdf(pdf({ text: 'A five bedroom villa in Al Khalidiyah. 600 sqm built-up area, for sale.' }));
    assert.equal(v.ok, true);
  });

  it('accepts an Arabic brochure', () => {
    const v = classifyPdf(pdf({ text: 'مشروع سكني في حي النزهة — شقة بمساحة ١٧٤ متراً مربعاً وثلاث غرف نوم' }));
    assert.equal(v.ok, true);
  });

  it('does not accept a text-free PDF that has no images either', () => {
    assert.equal(classifyPdf(pdf({ text: '', pages: 12, embeddedImageCount: 2 })).ok, false);
  });
});

// Finding 7 — an image-only brochure (Kian-Project-125.pdf is a real one) used to be
// rejected here with "no property-brochure signals". It must now reach the AI instead,
// which is the gate that actually decides.
describe('classifyPdf — brochures with no text layer', () => {
  const imageOnly = pdf({ text: 'A 4 2 138 990,000', pages: 14, embeddedImageCount: 84, candidates: new Array(13) });

  it('defers a sparse, image-heavy PDF to the AI instead of deciding locally', () => {
    const v = classifyPdf(imageOnly, { fileName: 'Kian-Project-125.pdf' });
    assert.equal(v.ok, true);
    assert.equal(v.imageOnly, true);
    assert.match(v.reason, /no readable text layer/);
    assert.match(v.reason, /AI/, 'the reason must say the AI decides, not that this was accepted');
  });

  it('does not mark a brochure with a real text layer as image-only', () => {
    const v = classifyPdf(pdf({ text: 'A five bedroom villa in Al Khalidiyah. '.repeat(40), pages: 8, embeddedImageCount: 30 }));
    assert.equal(v.ok, true);
    assert.equal(v.imageOnly, false);
  });

  it('defers a one-page text-free PDF to the AI gate instead of refusing it locally', () => {
    const v = classifyPdf(pdf({ text: '', pages: 1, embeddedImageCount: 40 }));
    assert.equal(v.ok, true);
    assert.equal(v.imageOnly, true);
  });

  it('still refuses a text-free document whose few words are a hard deny', () => {
    const v = classifyPdf(pdf({ text: 'Payslip August', pages: 6, embeddedImageCount: 40 }));
    assert.equal(v.ok, false);
    assert.match(v.reason, /private document/);
  });
});

// Finding 8 — two tiers. Absolute denials stay absolute; the words that legitimately show
// up inside a developer's brochure only deny a document with no property content of its own.
describe('classifyPdf — sensitive keyword tiers', () => {
  const withProperty = (t) => pdf({ text: `${t} A five bedroom villa in Al Khalidiyah, 600 sqm built-up area, for sale, with a majlis and a floor plan. `.repeat(3) });

  for (const word of ['passport', 'جواز سفر', 'national id', 'بطاقة الهوية', 'كشف حساب', 'bank statement', 'payslip', 'invoice']) {
    it(`hard-denies "${word}" at the head of the document however much property content follows`, () => {
      const v = classifyPdf(withProperty(word));
      assert.equal(v.ok, false, `${word} must be absolute`);
      assert.match(v.reason, /private document/);
    });
  }

  // bona.u21.ar.1: payment, VAT, ID-requirement, receipt/utility and CR-footer wording joined this tier.
  for (const word of ['صك', 'رخصة', 'عقد إيجار', 'terms and conditions',
    'تحويل بنكي', 'حوالة بنكية', 'شيك', 'ضريبة القيمة المضافة', 'الرقم الضريبي', 'الهوية الوطنية', 'هوية وطنية',
    'إيصال', 'فاتورة', 'سجل تجاري', 'the statement']) {
    it(`lets a real brochure through even though it prints "${word}"`, () => {
      const v = classifyPdf(withProperty(word));
      assert.equal(v.ok, true, `${word} must not deny a document that is plainly a brochure`);
    });
    it(`denies "${word}" when the document has no property content`, () => {
      const v = classifyPdf(pdf({ text: `${word} — page 1 of 8. `.repeat(20) }));
      assert.equal(v.ok, false);
    });
  }

  it('denies an IBAN that is the SUBJECT of the document', () => {
    assert.equal(classifyPdf(pdf({ text: 'IBAN SA3410000001400036697006 — account details' })).ok, false);
    assert.equal(classifyPdf(pdf({ text: 'anything' }), { fileName: 'my-iban.pdf' }).ok, false);
  });

  it('lets a brochure print the developer\'s IBAN halfway down', () => {
    const body = 'A five bedroom villa in Al Khalidiyah, 600 sqm built-up area, for sale. Majlis, living room, floor plan. '.repeat(4);
    const v = classifyPdf(pdf({ text: `${body} Reservation deposit: IBAN SA0380000000608010167519.` }));
    assert.equal(v.ok, true);
  });

  it('counts distinct property words', () => {
    assert.ok(propertySignals('villa bedroom sqm majlis') >= 4);
    assert.equal(propertySignals('minutes of the meeting'), 0);
  });

  it('keeps the two tiers disjoint and both inside SENSITIVE_RE', () => {
    for (const word of ['passport', 'invoice']) {
      assert.ok(HARD_DENY_RE.test(word) && SENSITIVE_RE.test(word));
      assert.ok(!SOFT_DENY_RE.test(word), `${word} must not be in the soft tier`);
    }
    for (const word of ['صك', 'terms and conditions', 'تحويل بنكي', 'ضريبة القيمة المضافة', 'الهوية الوطنية', 'إيصال', 'سجل تجاري', 'the statement']) {
      assert.ok(SOFT_DENY_RE.test(word) && SENSITIVE_RE.test(word));
      assert.ok(!HARD_DENY_RE.test(word), `${word} must not be in the hard tier`);
    }
    // "the statement" ends in "e statement"; an e-statement that names itself stays hard.
    assert.ok(HARD_DENY_RE.test('E-Statement November'));
  });
});

// bona.u21.ar.1 — the hard tier used to match anywhere in the whole text, so a real Arabic brochure
// whose payment page says "تحويل بنكي", whose footer prints its سجل تجاري or whose price page is
// "معفاة من ضريبة القيمة المضافة" was refused as a private document and its PDF deleted. A hard word
// now only decides when the document names itself with it (file name, first page, opening text);
// a private document with no property content of its own is still refused wherever the word is.
describe('classifyPdf — Arabic brochure wording is not a private document', () => {
  // A developer's brochure, page by page, the way extract_pdf.py returns it (pageText + joined text).
  const pagesOf = [
    'ريزيدنس الروضة — مشروع سكني في حي الروضة، جدة',
    'فلل وشقق للبيع. فيلا بمساحة ٤٥٠ متراً مربعاً: خمس غرف نوم، مجلس، صالة، مطبخ وست دورات مياه.',
    'المخطط: الدور الأرضي والدور الأول والسطح. الواجهة الشمالية على شارع بعرض ٢٠ متراً.',
    'المميزات: مسبح خاص، حديقة، مصعد، غرفة سائق وغرفة خادمة، موقف سيارتين، تشطيب فاخر، ضمان عشر سنوات على الهيكل الإنشائي.',
  ];
  const brochure = (line, { onCover = false } = {}) => {
    const pageText = onCover ? [`${pagesOf[0]} ${line}`, ...pagesOf.slice(1)] : [...pagesOf, line];
    return pdf({ pages: pageText.length, pageText, text: pageText.join('\n') });
  };
  const doc = (pageText, over = {}) => pdf({ pages: pageText.length, pageText, text: pageText.join('\n'), ...over });

  const brochureLines = [
    ['a payment page', 'طرق الدفع: تحويل بنكي أو شيك مصدق باسم الشركة، أو حوالة بنكية على حساب المشروع.', {}],
    ['the CR footer printed on every page, cover included', 'شركة الروضة للتطوير العقاري — سجل تجاري رقم ٤٠٣٠١٢٣٤٥٦ — الرقم الضريبي ٣٠٠١٢٣٤٥٦٧٨٩٠٠٣', { onCover: true }],
    ['a VAT-exempt price line', 'الأسعار معفاة من ضريبة القيمة المضافة، وتخضع لضريبة التصرفات العقارية ٥٪.', {}],
    ['booking requirements', 'متطلبات الحجز: صورة الهوية الوطنية أو هوية مقيم، وعربون حجز.', {}],
    ['a utility connection line', 'تم إيصال الخدمات: الكهرباء والمياه والصرف الصحي. عزل حراري يخفض فاتورة الكهرباء.', {}],
    ['a document-naming word deep inside it', 'المستندات المطلوبة للتعاقد: صورة بطاقة الهوية أو جواز سفر ساري المفعول.', {}],
  ];
  for (const [label, line, opts] of brochureLines) {
    it(`lets a real brochure through with ${label}`, () => {
      const v = classifyPdf(brochure(line, opts));
      assert.equal(v.ok, true, v.reason);
    });
  }

  it('still refuses a real ID card text', () => {
    const v = classifyPdf(doc(['المملكة العربية السعودية\nوزارة الداخلية\nبطاقة الهوية الوطنية\nالاسم: محمد عبدالله\nرقم الهوية: ١٠١٢٣٤٥٦٧٨\nتاريخ الميلاد: ١٤٠٥/٠٣/١٢ هـ\nتاريخ الانتهاء: ١٤٥٠/٠١/٠١ هـ\nمكان الإصدار: جدة']));
    assert.equal(v.ok, false);
    assert.match(v.reason, /private document/);
    const noCardWord = classifyPdf(doc(['المملكة العربية السعودية\nوزارة الداخلية\nالهوية الوطنية\nرقم الهوية: ١٠١٢٣٤٥٦٧٨\nتاريخ الميلاد: ١٤٠٥/٠٣/١٢ هـ']));
    assert.equal(noCardWord.ok, false, 'an ID that only says الهوية الوطنية has no property content: still refused');
  });

  it('still refuses an Arabic payslip, even one that pays a housing allowance by bank transfer', () => {
    const v = classifyPdf(doc(['شركة النخبة للمقاولات\nقسيمة راتب — شهر أغسطس ٢٠٢٦\nالموظف: محمد عبدالله\nالراتب الأساسي ١٢٬٠٠٠ ريال\nبدل سكن ٣٬٠٠٠ ريال\nصافي الراتب ١٥٬٠٠٠ ريال — تحويل بنكي']));
    assert.equal(v.ok, false);
    assert.match(v.reason, /private document/);
  });

  it('still refuses a bank statement whose transactions name villas, projects and districts', () => {
    const txns = 'دفعة حجز فيلا — مشروع ريزيدنس الروضة — حي الروضة — ٥٠٬٠٠٠ ريال\n'.repeat(6);
    const v = classifyPdf(doc([`مصرف الراجحي\nكشف حساب\nرقم الحساب: ٠١٢٣٤٥٦٧٨٩\nالفترة: ٠١/١١/٢٠٢٦ - ٣٠/١١/٢٠٢٦\n${txns}`, txns]));
    assert.equal(v.ok, false);
    assert.match(v.reason, /private document/);
  });

  it('reads the whole first page as the head, so a statement title printed after its table is still absolute', () => {
    const txns = 'دفعة حجز فيلا — مشروع ريزيدنس الروضة — حي الروضة — ٥٠٬٠٠٠ ريال\n'.repeat(6);
    const v = classifyPdf(doc([`${txns}مصرف الراجحي — كشف حساب`, txns]));
    assert.equal(v.ok, false);
    assert.match(v.reason, /private document/);
  });

  it('still refuses a sparse, image-heavy document whose hard word is far from the start', () => {
    const pageText = ['', '', '', '', '', '', '', '', 'Payslip August 2026 — net pay', '', '', '', '', ''].map((t, i) => t || `صفحة ${i + 1} ${'.'.repeat(30)}`);
    const v = classifyPdf(doc(pageText, { embeddedImageCount: 40 }));
    assert.equal(v.ok, false, v.reason);
  });

  it('still refuses on a hard word in the file name', () => {
    const v = classifyPdf(brochure('طرق الدفع: تحويل بنكي'), { fileName: 'كشف حساب نوفمبر.pdf' });
    assert.equal(v.ok, false);
    assert.match(v.reason, /private document/);
  });
});

// Round 2 (Codex r1 C1-C3): private documents that the soft tier let through when they carry three
// property words. All names and numbers below are made up.
describe('classifyPdf — invoice and receipt headings, filled-in ID numbers', () => {
  const doc = (pageText) => pdf({ pages: pageText.length, pageText, text: pageText.join('\n'), embeddedImageCount: 1 });
  const unit = 'شقة رقم 7 في الدور الثاني، مشروع ريزيدنس المثال، حي المثال، المساحة 180 م2، 3 غرف نوم';

  it('C1: refuses a tax invoice headed الفاتورة الضريبية, or with its heading split over two lines', () => {
    for (const heading of ['الفاتورة الضريبية', 'فاتورة\nضريبية', 'فاتوره  ضريبيه', 'الفاتورة\n\nالضريبية', 'Tax\nInvoice']) {
      const v = classifyPdf(doc([`${heading}\nالعميل: عميل مثالي\nعمولة سعي: ${unit}`]));
      assert.equal(v.ok, false, `${JSON.stringify(heading)}: ${v.reason}`);
      assert.match(v.reason, /private document/);
    }
  });

  it('C2: refuses a receipt headed إيصال تحويل / حجز / سداد / دفع / استلام, with or without the hamza', () => {
    for (const heading of ['إيصال تحويل بنكي', 'ايصال حجز وحدة سكنية', 'إيصال عربون حجز', 'إيصال\nسداد دفعة', 'ايصال الدفع', 'إيصال استلام مبلغ']) {
      const v = classifyPdf(doc([`${heading}\nمن: عميل مثالي\nالغرض: ${unit}`]));
      assert.equal(v.ok, false, `${JSON.stringify(heading)}: ${v.reason}`);
      assert.match(v.reason, /private document/);
    }
  });

  it('C3: refuses a filled-in form with a national ID or Iqama number anywhere, and never repeats the number', () => {
    const fields = [
      'رقم الهوية الوطنية: 1098765432', 'رقم الهوية الوطنية: ١٠٩٨٧٦٥٤٣٢', 'رقم الهوية\n1098765432',
      'رقم الإقامة: 2123456789', 'الهوية الوطنية رقم 1098765432', 'رقم هوية العميل: 1098765432',
      'National ID No.: 1098765432', 'Iqama No. 2123456789',
    ];
    for (const field of fields) {
      const page1 = `نموذج حجز\n${unit}\n${'تفاصيل الوحدة والدفعات المجدولة. '.repeat(8)}`;
      const v = classifyPdf(doc([page1, `اسم العميل: عميل مثالي\n${field}\nالتوقيع`]));
      assert.equal(v.ok, false, `${JSON.stringify(field)}: ${v.reason}`);
      assert.match(v.reason, /private document/);
      assert.doesNotMatch(v.reason, /[0-9٠-٩]{4}/, 'the reason must not repeat the number');
    }
  });

  it('still lets a brochure through that asks for the ID and prints its CR, FAL and VAT numbers next to it', () => {
    const cover = [
      `ريزيدنس المثال — ${unit}`,
      'تم إيصال الخدمات: الكهرباء والمياه. عزل حراري يخفض فاتورة الكهرباء.',
      'متطلبات الحجز: صورة الهوية الوطنية مطلوبة. رقم الهوية: ..........',
      'صورة الهوية الوطنية. سجل تجاري رقم ١٠١٠١٢٣٤٥٦',
      'الهوية الوطنية\nس.ت 2050123456 — رخصة فال 1100012345 — الرقم الضريبي 300123456789003',
      'هوية وطنية أو إقامة. للتواصل: 0551234567',
    ].join('\n');
    const v = classifyPdf(doc([cover, 'طرق الدفع: تحويل بنكي أو شيك مصدق. the statement of the project.']));
    assert.equal(v.ok, true, v.reason);
  });
});

// Round 3 (Codex r2 C1, C2): a receipt heading is a line that starts with إيصال and goes straight on
// to what it is for, and a refusal never repeats the document's own text. All names and numbers are
// made up.
describe('classifyPdf — a receipt heading is a heading, and a reason repeats no text', () => {
  const doc = (pageText) => pdf({ pages: pageText.length, pageText, text: pageText.join('\n'), embeddedImageCount: 1 });
  const unit = 'فيلا في مشروع المثال، حي المثال، المساحة 400 م2، 5 غرف نوم';

  it('C1: lets a one-page flyer through whose utility line (إيصال الخدمات) sits next to a booking or payment word', () => {
    const lines = [
      'تم إيصال الخدمات قبل استلام الوحدة',
      'إيصال الخدمات\nطرق الدفع: كاش أو تمويل بنكي',
      '- إيصال الخدمات\n- دفعة أولى 10%',
      'الكهرباء: تم الإيصال\nالدفعة الأولى 10%',
      'إيصال الكهرباء والمياه\nالحجز بعربون',
      'تم إيصال التيار الكهربائي\nحجز الوحدة بعربون',
      'للحجز أرسل إيصال التحويل على الواتساب',
    ];
    for (const line of lines) {
      const v = classifyPdf(doc([`${unit}\n${line}`]));
      assert.equal(v.ok, true, `${JSON.stringify(line)}: ${v.reason}`);
    }
  });

  it('C1: still refuses a receipt heading under a company line, and in the file name', () => {
    const v = classifyPdf(doc([`شركة المثال العقارية\nإيصال تحويل بنكي\nمن: عميل مثالي\nالغرض: ${unit}`]));
    assert.equal(v.ok, false, v.reason);
    for (const fileName of ['ايصال-حجز.pdf', 'إيصال_سداد_عميل.pdf']) {
      const w = classifyPdf(doc([`${unit}\nتفاصيل`]), { fileName });
      assert.equal(w.ok, false, `${fileName}: ${w.reason}`);
    }
  });

  it('C2: never puts an ID number or a name that sits near إيصال into the reason', () => {
    const v = classifyPdf(doc([`إيصال\nرقم الهوية:1098765432\nسداد\nالغرض: ${unit}`]));
    assert.equal(v.ok, false, v.reason);
    assert.match(v.reason, /private document/);
    assert.doesNotMatch(v.reason, /[0-9٠-٩]{4}/, 'the reason must not repeat the number');
    const w = classifyPdf(doc(['ايصال\nالعميل: عميل-مثالي\nسداد\nالمبلغ: 5000 ريال']));
    assert.equal(w.ok, false, w.reason);
    assert.doesNotMatch(w.reason, /مثالي/, 'the reason must not repeat the name');
  });

  it('C2: names a receipt or a tax invoice with a fixed word, on page 1 and further in', () => {
    const fixed = (word) => `looks like a private document ("${word}") — not published`;
    assert.equal(classifyPdf(doc([`إيصال سداد\nالعميل: عميل مثالي\n${unit}`])).reason, fixed('إيصال'));
    assert.equal(classifyPdf(doc([`إيصال\nسداد دفعة\n${unit}`])).reason, fixed('إيصال'));
    assert.equal(classifyPdf(doc([`الفاتورة الضريبية\nالعميل: عميل مثالي\n${unit}`])).reason, fixed('فاتورة ضريبية'));
    const filler = 'تفاصيل عامة عن الشركة ورؤيتها وخدماتها للعملاء في المملكة. '.repeat(5);
    const deep = classifyPdf(doc([filler, 'ايصال سداد\nالعميل: عميل مثالي']));
    assert.equal(deep.ok, false);
    assert.equal(deep.reason, 'looks like a legal or financial document ("إيصال") with no property content — not published');
  });

  it('Claude r2 C5: the property registry number (رقم الهوية العقارية) is not a person\'s ID field', () => {
    for (const line of ['رقم الهوية العقارية: 1234567890', 'رقم الهوية العقارية للوحدة ١٢٣٤٥٦٧٨٩٠', 'رقم هوية المشروع: 2123456789', 'الهوية البصرية 1098765432']) {
      const v = classifyPdf(doc([unit, `بيانات الوحدة\n${line}`]));
      assert.equal(v.ok, true, `${JSON.stringify(line)}: ${v.reason}`);
    }
    const id = classifyPdf(doc([unit, 'بيانات العميل\nرقم الهوية: 1098765432']));
    assert.equal(id.ok, false, 'a person\'s ID number is still refused');
  });
});

// PR 230 follow-up (Codex r3 C1, C2; triage-r3): a receipt heading with the article is a heading, and «عربون» is a
// receipt heading only as «عربون حجز». All names and numbers are made up.
describe('classifyPdf — «الإيصال …» headings, and «إيصال عربون الوحدة» in a requirements list', () => {
  const doc = (pageText) => pdf({ pages: pageText.length, pageText, text: pageText.join('\n'), embeddedImageCount: 1 });
  const unit = 'شقة رقم 7 في الدور الثاني، مشروع ريزيدنس المثال، حي المثال، المساحة 180 م2';
  const fixed = 'looks like a private document ("إيصال") — not published';

  it('C1: refuses a receipt headed الإيصال البنكي, under a company line, alone over تحويل بنكي, and in the file name', () => {
    const receipts = [
      `الإيصال البنكي\nالعميل: عميل مثالي\nالجوال: 0551234567\nالمبلغ: 50000 ريال\nالغرض: عربون حجز ${unit}`,
      `شركة المثال العقارية\nالإيصال البنكي\nالعميل: عميل مثالي\nالمبلغ: 50000 ريال\nالغرض: ${unit}`,
      `الإيصال\nتحويل بنكي\nالعميل: عميل مثالي\nالغرض: ${unit}`,
      `الايصال البنكي\nالعميل: عميل مثالي\nالغرض: ${unit}`,
    ];
    for (const text of receipts) {
      const v = classifyPdf(doc([text]));
      assert.equal(v.ok, false, `${JSON.stringify(text.split('\n')[0])}: ${v.reason}`);
      assert.equal(v.reason, fixed);
    }
    const w = classifyPdf(doc([`${unit}\nالعميل: عميل مثالي`]), { fileName: 'الإيصال البنكي.pdf' });
    assert.equal(w.ok, false, w.reason);
    assert.equal(w.reason, fixed);
  });

  it('C1: still lets brochure lines through that start with الإيصال and name the utilities', () => {
    for (const line of ['الإيصال للخدمات مجاني\nالدفعة الأولى 10%', 'الإيصال الكهربائي والمائي\nالحجز بعربون']) {
      const v = classifyPdf(doc([`${unit}\n${line}`]));
      assert.equal(v.ok, true, `${JSON.stringify(line)}: ${v.reason}`);
    }
  });

  it('C2: lets a flyer through whose requirements list has the line «إيصال عربون الوحدة», and still refuses «إيصال عربون حجز»', () => {
    const flyers = [
      [`${unit}\nمتطلبات الحجز:\nصورة الهوية الوطنية\nإيصال عربون الوحدة`],
      ['ريزيدنس المثال', `${unit}\nمتطلبات الحجز:\nإيصال عربون الوحدة`],
    ];
    for (const pages of flyers) {
      const v = classifyPdf(doc(pages));
      assert.equal(v.ok, true, `${JSON.stringify(pages)}: ${v.reason}`);
    }
    for (const heading of ['إيصال عربون حجز', 'إيصال عربون الحجز', 'الإيصال عربون حجز']) {
      const v = classifyPdf(doc([`${heading}\nمن: عميل مثالي\nالغرض: ${unit}`]));
      assert.equal(v.ok, false, `${JSON.stringify(heading)}: ${v.reason}`);
      assert.equal(v.reason, fixed);
    }
  });
});

describe('normaliseArabic', () => {
  // Designer PDFs store Arabic as Presentation Forms-B with tatweel padding.
  // "\u0645\u0634\u0631\u0648\u0639" as Presentation Forms-B with tatweel padding,
  // exactly the way Illustrator writes it into a PDF.
  const presentation = '\uFEE3\u0640\uFEB7\u0640\uFEAE\uFEEE\uFECA';
  it('folds presentation forms and strips tatweel', () => {
    assert.equal(normaliseArabic(presentation), 'مشروع');
  });
  it('lets the property regex match presentation-form text', () => {
    assert.ok(!PROPERTY_RE.test(presentation), 'raw presentation forms do not match (this is why we normalise)');
    assert.ok(PROPERTY_RE.test(normaliseArabic(presentation)));
  });
  it('is applied by classifyPdf', () => {
    assert.equal(classifyPdf(pdf({ text: presentation })).ok, true);
  });
});

describe('regex hygiene', () => {
  it('the sensitive list covers every document type the owner named', () => {
    for (const word of ['invoice', 'receipt', 'IBAN', 'passport', 'payslip', 'فاتورة', 'عقد إيجار', 'كشف حساب']) {
      assert.ok(SENSITIVE_RE.test(word), `SENSITIVE_RE should match ${word}`);
    }
  });
  it('the property list does not accidentally match a private document word', () => {
    for (const word of ['invoice', 'IBAN', 'passport']) {
      assert.ok(!PROPERTY_RE.test(word), `PROPERTY_RE should not match ${word}`);
    }
  });
});
