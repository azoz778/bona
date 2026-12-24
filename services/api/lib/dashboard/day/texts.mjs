/**
 * The new look's shared words, [English, Arabic], and how dates and times are written: Riyadh time, Latin digits in both languages.
 * A page keeps its own words in its own file and hands them to `translator`. A missing word throws, so a test finds it, not a person.
 */
export const LANGS = Object.freeze(['en', 'ar']);
export const TEXTS = Object.freeze({
  today: ['Today', 'اليوم'], inbox: ['Inbox', 'المحادثات'], pipeline: ['Pipeline', 'الصفقات'], viewings: ['Viewings', 'المعاينات'],
  listings: ['Listings', 'العقارات'], calls: ['Calls', 'المكالمات'], spend: ['Ad spend', 'الإنفاق الإعلاني'], numbers: ['Numbers', 'الأرقام'],
  team: ['Team', 'الفريق'], setup: ['Setup', 'الإعدادات'], devices: ['My devices', 'أجهزتي'],
  work: ['Work', 'العمل'], business: ['Business', 'الإدارة'], account: ['Account', 'الحساب'],
  menu: ['Menu', 'القائمة'], close: ['Close', 'إغلاق'], skip: ['Go to the page', 'الانتقال إلى الصفحة'], search: ['Search clients', 'ابحث عن عميل'],
  other_lang: ['العربية', 'English (الإنجليزية)'], old_look: ['Old look', 'الشكل القديم'], log_out: ['Log out', 'تسجيل الخروج'],
  role_owner: ['Owner', 'المالك'], role_staff: ['Team', 'عضو الفريق'],
  unread: ['unread', 'غير مقروءة'], no_name: ['No name', 'بلا اسم'], no_photo: ['No photo', 'لا توجد صورة'],
  undo: ['Undo', 'تراجع'], undone: ['Undone', 'تم التراجع'], saved: ['Saved', 'تم الحفظ'],
  part_failed: ['This part did not load', 'لم يُحمَّل هذا الجزء'], part_failed_2: ['The rest of the page is right. Open the page again in a minute', 'بقية الصفحة صحيحة. افتح الصفحة مجددًا بعد دقيقة'],
  s_new: ['New', 'جديد'], s_contacted: ['Contacted', 'تم التواصل'], s_qualified: ['Qualified', 'مؤهل'], s_viewing: ['Viewing', 'معاينة'],
  s_offer: ['Offer', 'عرض'], s_negotiation: ['Negotiation', 'تفاوض'], s_won: ['Won', 'تمت'], s_lost: ['Lost', 'لم تتم'],
  // What day.js says when a write is refused or gets no answer.
  err_generic: ['Not saved. Open the page again and try once more', 'لم يُحفظ. افتح الصفحة مجددًا وحاول مرة أخرى'],
  err_network: ['No answer from the server. Look at the page before you try again', 'لم يصل رد من الخادم. راجع الصفحة قبل أن تحاول مجددًا'],
  err_forbidden: ['Your account may not do this', 'لا يملك حسابك هذه الصلاحية'],
  err_not_found: ['This is no longer there', 'لم يعد هذا موجودًا'],
  err_rate: ['Too many requests. Wait a minute', 'طلبات كثيرة. انتظر دقيقة'],
  err_bad_task: ['Not saved. Check the date and the time', 'لم يُحفظ. تحقق من التاريخ والوقت'],
  err_bad_value: ['Not saved. The deal value is a number, without words', 'لم يُحفظ. قيمة الصفقة رقم بلا كلمات'],
  err_moved_since: ['Not moved: somebody else moved this client. Open the page again to see where', 'لم يُنقل: نقل شخص آخر هذا العميل. افتح الصفحة مجددًا لترى مرحلته'],
  err_undo_late: ['Too late for Undo. Move the client back yourself', 'فات وقت التراجع. انقل العميل إلى مرحلته السابقة بنفسك'],
  err_calendar_booked: ['Booked on the calendar. Move it in Google Calendar', 'الموعد محجوز في التقويم. غيّره في تقويم Google'],
});
/** Server error code → the text above; anything else is err_generic. */
export const ERROR_TEXTS = Object.freeze({
  network: 'err_network', forbidden: 'err_forbidden', owner_only: 'err_forbidden', forbidden_origin: 'err_forbidden', not_found: 'err_not_found', not_in_inbox: 'err_not_found',
  rate_limited: 'err_rate', bad_task: 'err_bad_task', bad_value: 'err_bad_value', moved_since: 'err_moved_since', undo_late: 'err_undo_late', calendar_booked: 'err_calendar_booked',
});

export function translator(lang, ...more) {
  const n = lang === 'ar' ? 1 : 0;
  const all = Object.assign(Object.create(null), TEXTS, ...more);
  const t = (key) => { if (!all[key]) throw new Error(`no such text: ${key}`); return all[key][n]; };
  t.lang = n ? 'ar' : 'en';
  return t;
}

export const RIYADH_MS = 3 * 3_600_000;
export const DAY_MS = 24 * 3_600_000;
const DATE = {
  en: new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Riyadh' }),
  ar: new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Riyadh' }),
};
const partsOf = (ts, lang) => Object.fromEntries(DATE[lang].formatToParts(ts).map((p) => [p.type, p.value]));
/** `Thursday, 24 December` / `الخميس، 24 ديسمبر`. */
export function dateLong(ts, lang) {
  const p = partsOf(ts, lang === 'ar' ? 'ar' : 'en');
  return `${p.weekday}${lang === 'ar' ? '،' : ','} ${p.day} ${p.month}`;
}
/** `24 December`. */
export function dateShort(ts, lang) { const p = partsOf(ts, lang === 'ar' ? 'ar' : 'en'); return `${p.day} ${p.month}`; }
/** The value of a `datetime-local` field, Riyadh time (what `/task` reads back). */
export const localInput = (ts) => new Date(ts + RIYADH_MS).toISOString().slice(0, 16);
/** `13:05`, Riyadh time. */
export const clock = (ts) => localInput(ts).slice(11);
/** The first moment of this Riyadh day. */
export const dayStart = (ts) => Math.floor((ts + RIYADH_MS) / DAY_MS) * DAY_MS - RIYADH_MS;
/** `SAR 3.15m` / `3.15 مليون ريال`: a price at a glance; the whole number stands on the client's page. */
export function moneyShort(sar, lang) {
  const n = Number(sar); const big = n >= 999_500;
  const s = big ? String(Math.round(n / 10_000) / 100) : n >= 1000 ? String(Math.round(n / 1000)) : String(Math.round(n));
  if (lang === 'ar') return `${s}${big ? ' مليون' : n >= 1000 ? ' ألف' : ''} ريال`;
  return `SAR ${s}${big ? 'm' : n >= 1000 ? 'k' : ''}`;
}
/** `47 min`, `2 h 8 min`, `3 d`. */
export function waitText(ms, lang) {
  const m = Math.max(0, Math.floor(ms / 60_000)); const h = Math.floor(m / 60); const r = m % 60;
  const u = lang === 'ar' ? ['د', 'س', 'ي'] : ['min', 'h', 'd'];
  if (h >= 24) return `${Math.floor(h / 24)} ${u[2]}`;
  return h ? `${h} ${u[1]}${r ? ` ${r} ${u[0]}` : ''}` : `${r} ${u[0]}`;
}
