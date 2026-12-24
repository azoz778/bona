/**
 * Arabic for the files and homes tools of a chat (assets/inbox-tools.js, inbox-picker.js) and for what their routes answer. Those
 * scripts also serve the old page, which is English, so they stay as they are: day-chat.js puts these words in place of theirs.
 * `exact`: a whole sentence. `like`: `[which sentences, [[what, by what], …]]`, for one with a name, a number or a day in it.
 * A test reads the scripts and the routes and fails for a sentence that has no Arabic here.
 */
const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const TOOL_WORDS_AR = Object.freeze({
  exact: {
    // buttons and labels
    Attach: 'إرفاق', 'Voice note': 'رسالة صوتية', 'Choose files': 'اختيار ملفات', 'Choose an audio file': 'اختيار ملف صوتي', 'Files to send': 'ملفات للإرسال',
    'Caption for the first file (optional)': 'تعليق على الملف الأول (اختياري)', Caption: 'تعليق', Send: 'إرسال', Clear: 'مسح', Remove: 'إزالة', Stop: 'إيقاف', Cancel: 'إلغاء', Close: 'إغلاق',
    'Send voice note': 'إرسال الرسالة الصوتية', Discard: 'حذف', Recording: 'جارٍ التسجيل', 'Reload the chat': 'تحديث المحادثة', Preview: 'معاينة',
    Properties: 'العقارات', Link: 'الرابط', 'Send a property': 'إرسال عقار', 'Search: name, area, BONA-W014, developer': 'بحث: الاسم، الحي، BONA-W014، المطور', 'Search properties': 'البحث في العقارات',
    'Language the client receives': 'اللغة التي تصل إلى العميل', EN: 'إنجليزي', AR: 'عربي', 'Send PDF': 'إرسال PDF', 'Send link': 'إرسال الرابط', 'Send to this client': 'إرسال إلى هذا العميل',
    'PDF held back': 'ملف PDF موقوف', 'No PDF': 'لا يوجد PDF', 'Fact sheet': 'ورقة معلومات', Brochure: 'كتيب', 'No property matches.': 'لا يوجد عقار مطابق.',
    Available: 'متاح', Reserved: 'محجوز', Sold: 'مباع', Rented: 'مؤجر', Leased: 'مؤجر', 'Coming soon': 'قريبًا',
    'Caption under the file (emptied: the default is sent)': 'التعليق تحت الملف (إن تُرك فارغًا يُرسل التعليق المعتاد)', 'Words before the link (optional)': 'كلمات قبل الرابط (اختياري)',
    // states
    Ready: 'جاهز', Sending: 'جارٍ الإرسال', 'Sending…': 'جارٍ الإرسال…', Waiting: 'بالانتظار', Sent: 'أُرسل', 'Not sent': 'لم يُرسل', 'Loading…': 'جارٍ التحميل…',
    'Sent.': 'أُرسل.', 'Not sent.': 'لم يُرسل.', 'Reloading the chat.': 'جارٍ تحديث المحادثة.', 'No clear answer.': 'لم يصل رد واضح.', 'Asking again.': 'جارٍ السؤال مجددًا.',
    'Not sure it went.': 'لسنا متأكدين من وصوله.', 'Check WhatsApp.': 'راجع واتساب.', 'Check WhatsApp before sending it again.': 'راجع واتساب قبل إرساله مجددًا.', 'Still sending.': 'ما زال الإرسال جاريًا.', 'This is still sending.': 'ما زال الإرسال جاريًا.',
    'Could not check what was sent before.': 'تعذّر التحقق مما أُرسل سابقًا.', 'Nothing was recorded.': 'لم يُسجَّل شيء.', 'Some files were not sent.': 'بعض الملفات لم تُرسل.', 'Remove them or send them again.': 'أزلها أو أرسلها مجددًا.',
    // why something did not go, and what to do
    'File too large (max 25 MB).': 'الملف كبير جدًا (الحد 25 MB).', 'Recording too long (max 12 MB).': 'التسجيل طويل جدًا (الحد 12 MB).', 'This file type cannot be sent.': 'لا يمكن إرسال هذا النوع من الملفات.', 'The file is empty.': 'الملف فارغ.',
    'At most 6 files at a time.': '6 ملفات كحد أقصى في المرة.', 'Could not reach the server.': 'تعذّر الوصول إلى الخادم.', 'Check the connection, then try again.': 'تحقق من الاتصال ثم حاول مجددًا.',
    'A caption cannot go with a voice note.': 'لا يمكن إضافة تعليق إلى رسالة صوتية.', 'A voice note cannot have a caption.': 'لا يمكن إضافة تعليق إلى رسالة صوتية.', 'Microphone not available.': 'الميكروفون غير متاح.', 'Pick an audio file instead.': 'اختر ملفًا صوتيًا بدلًا منه.',
    'Sign in again.': 'سجّل الدخول مجددًا.', 'Reload the page and sign in again.': 'حدّث الصفحة وسجّل الدخول مجددًا.', 'Reload the page.': 'حدّث الصفحة.', 'Reload the page and try again.': 'حدّث الصفحة وحاول مجددًا.', 'Reload the page before sending.': 'حدّث الصفحة قبل الإرسال.',
    'A new message arrived.': 'وصلت رسالة جديدة.', 'Read it, then send again.': 'اقرأها ثم أرسل مجددًا.', 'Reload the chat, read it, then send again.': 'حدّث المحادثة واقرأها ثم أرسل مجددًا.', 'Reload the chat, then send again.': 'حدّث المحادثة ثم أرسل مجددًا.', 'Reload the chat, then send again tomorrow.': 'حدّث المحادثة ثم أرسل مجددًا غدًا.',
    'WhatsApp limit reached.': 'بلغنا حد واتساب.', 'WhatsApp limit for today reached.': 'بلغنا حد واتساب لليوم.', 'Nothing was sent.': 'لم يُرسل شيء.', 'Wait a minute.': 'انتظر دقيقة.', 'Wait a moment.': 'انتظر لحظة.', 'Wait and try again.': 'انتظر ثم حاول مجددًا.',
    'WhatsApp did not take it.': 'لم يقبله واتساب.', 'Send it again.': 'أرسله مجددًا.', 'Try again.': 'حاول مجددًا.', 'Too many requests.': 'طلبات كثيرة.', 'Too many files in a minute.': 'ملفات كثيرة خلال دقيقة.', 'Too many sends in a minute.': 'عمليات إرسال كثيرة خلال دقيقة.',
    'The list could not be loaded.': 'تعذّر تحميل القائمة.', 'This request was not accepted.': 'لم يُقبل هذا الطلب.', 'This chat is not open for replies.': 'هذه المحادثة غير متاحة للرد.', 'Replies from the dashboard are off.': 'الردود من لوحة التحكم متوقفة.', 'Sending is switched off.': 'الإرسال متوقف.',
    'This send could not be recognised.': 'تعذّر التعرف على عملية الإرسال هذه.', 'This send id was used for another send.': 'استُخدم رمز هذا الإرسال لإرسال آخر.', 'The caption is too long (max 500 characters).': 'التعليق طويل جدًا (الحد 500 حرف).', 'The file size was not sent.': 'لم يصل حجم الملف.',
    'The file name is too long (max 120 characters).': 'اسم الملف طويل جدًا (الحد 120 حرفًا).', 'The file name cannot be read.': 'تعذّرت قراءة اسم الملف.', 'Rename the file.': 'غيّر اسم الملف.', 'Voice notes are not available on this server.': 'الرسائل الصوتية غير متاحة على هذا الخادم.',
    'The recording could not be converted.': 'تعذّر تحويل التسجيل.', 'The upload was cut off.': 'انقطع رفع الملف.', 'Another file is being sent.': 'يجري إرسال ملف آخر.', 'This chat has changed.': 'تغيّرت هذه المحادثة.', 'This chat has no phone number.': 'لا يوجد رقم جوال لهذه المحادثة.', 'Reply from your phone.': 'رد من جوالك.',
    'The stored file could not be read.': 'تعذّرت قراءة الملف المحفوظ.', 'The request was too big.': 'الطلب كبير جدًا.', 'The request could not be read.': 'تعذّرت قراءة الطلب.', 'Choose a property from the list.': 'اختر عقارًا من القائمة.', 'This property is not on offer any more.': 'لم يعد هذا العقار معروضًا.', 'Reload the list.': 'حدّث القائمة.',
    'Choose Send PDF or Send link.': 'اختر إرسال PDF أو إرسال الرابط.', 'Choose English or Arabic.': 'اختر الإنجليزية أو العربية.', 'This property has no PDF.': 'لا يوجد ملف PDF لهذا العقار.', 'The PDF of this property is held back.': 'ملف PDF لهذا العقار موقوف.', 'Send the link instead.': 'أرسل الرابط بدلًا منه.',
    'No PDF in English for this property.': 'لا يوجد ملف PDF بالإنجليزية لهذا العقار.', 'No PDF in Arabic for this property.': 'لا يوجد ملف PDF بالعربية لهذا العقار.',
    'This property has changed since the list was loaded.': 'تغيّر هذا العقار منذ تحميل القائمة.', 'The list is loaded again: check it and send again.': 'حُمّلت القائمة مجددًا: راجعها ثم أرسل مجددًا.',
  },
  like: [
    ['^Send \\d+ files$', [['^Send (\\d+) files$', 'إرسال $1 ملفات']]],
    ['^Send to ', [['^Send to ', 'إرسال إلى ']]],
    ['^Remove ', [['^Remove ', 'إزالة ']]],
    ['^PDF file: ', [['^PDF file: ', 'ملف PDF: ']]],
    ['^Already sent: ', [
      ...EN_MONTHS.map((m, i) => [` on (\\d{1,2}) ${m}`, ` في $1 ${MONTHS[i]}`]),
      ['^Already sent: ', 'أُرسل سابقًا: '], ['Link( \\(maybe\\))? في', 'الرابط$1 في'], [' \\(maybe\\)', ' (ربما)'], [' by the AI assistant', ' من المساعدة الذكية'], [' by the Claude app', ' من تطبيق Claude'], [' by ', ' من '],
      ['; ', '، '], [' You may send it again\\.$', ' يمكنك إرساله مجددًا.'],
    ]],
  ],
});
