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
  menu: ['Menu', 'القائمة'], close: ['Close', 'إغلاق'], skip: ['Go to the page', 'الانتقال إلى الصفحة'], search: ['Search clients, chats, homes', 'ابحث عن عميل أو محادثة أو عقار'], alerts: ['Phone alerts', 'تنبيهات الجوال'],
  other_lang: ['العربية', 'English (الإنجليزية)'], old_look: ['Old look', 'الشكل القديم'], log_out: ['Log out', 'تسجيل الخروج'],
  role_owner: ['Owner', 'المالك'], role_staff: ['Team', 'عضو الفريق'],
  unread: ['unread', 'غير مقروءة'], no_name: ['No name', 'بلا اسم'], no_photo: ['No photo', 'لا توجد صورة'],
  undo: ['Undo', 'تراجع'], undone: ['Undone', 'تم التراجع'], saved: ['Saved', 'تم الحفظ'],
  yesterday: ['Yesterday', 'أمس'],
  s_new: ['New', 'جديد'], s_contacted: ['Contacted', 'تم التواصل'], s_qualified: ['Qualified', 'مؤهل'], s_viewing: ['Viewing', 'معاينة'],
  s_offer: ['Offer', 'عرض'], s_negotiation: ['Negotiation', 'تفاوض'], s_won: ['Won', 'تمت'], s_lost: ['Lost', 'لم تتم'],
  m_image: ['Photo', 'صورة'], m_video: ['Video', 'مقطع فيديو'], m_audio: ['Voice message', 'رسالة صوتية'], m_file: ['File', 'ملف'],
  new_message: ['New message', 'رسالة جديدة'], open_it: ['Open it', 'افتحها'],
  part_failed: ['This part did not load', 'لم يُحمَّل هذا الجزء'], part_failed_2: ['The rest of the page is right. Open the page again in a minute', 'بقية الصفحة صحيحة. افتح الصفحة مجددًا بعد دقيقة'],
  // What day.js says when a write is refused or gets no answer.
  signed_out: ['You are signed out. Copy your words, then sign in', 'تم تسجيل خروجك. انسخ كلماتك ثم سجّل الدخول'], sign_in: ['Sign in', 'تسجيل الدخول'],
  kept: ['This page does not open right now. Your words are still here', 'لا تُفتح هذه الصفحة الآن. ما كتبته ما زال هنا'],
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
  err_task_changed: ['Not saved: somebody changed this after you opened the page. It now shows how it stands', 'لم يُحفظ: غيّره شخص آخر بعد أن فتحت الصفحة. تظهر الآن حالته الحالية'],
  // What it adds to the word on a save that went well (`notice`).
  same_time: ['Another viewing stands at the same hour', 'توجد معاينة أخرى في الساعة نفسها'],
  err_not_in_inbox: ['This chat is not in the inbox', 'هذه المحادثة ليست ضمن المحادثات'],
  err_excluded: ['This number is on the team or on the never-a-client list', 'هذا الرقم للفريق أو ضمن قائمة غير العملاء'],
  err_number_unchecked: ['Not possible until Bona’s WhatsApp number is checked', 'غير ممكن قبل التحقق من رقم واتساب بونا'],
  err_not_a_chat: ['This client has no WhatsApp chat yet. It joins once they write', 'لا توجد محادثة واتساب لهذا العميل بعد. تظهر حين يكتب'],
});
/** Why the assistant handed a client over: its code (dana-wa.mjs REQUEST_KINDS and its own reasons) in our words. Who wrote "stop" must never
    read as somebody who asked for a person. */
export const HANDOFF_TEXTS = Object.freeze({
  ho_any: ['Needs a person', 'يحتاج إلى الفريق'], ho_person: ['Asked for a person', 'طلب التحدث مع الفريق'],
  ho_stop: ['Asked us not to write', 'طلب عدم مراسلته'], ho_deletion: ['Asked us to delete their data', 'طلب حذف بياناته'], ho_privacy: ['Asked about their data', 'سأل عن بياناته'], ho_declined: ['Is not interested', 'غير مهتم'],
  ho_offer: ['Wants to talk about the price', 'يريد مناقشة السعر'], ho_complaint: ['Has a complaint', 'لديه شكوى'], ho_contract: ['Asks about a contract or a payment', 'يسأل عن عقد أو دفعة'], ho_selling: ['Wants to sell or let a home', 'يريد بيع عقار أو تأجيره'], ho_viewing: ['A viewing could not be booked', 'تعذّر حجز المعاينة'],
  ho_missed: ['A message stayed without an answer', 'رسالة بقيت بلا رد'], ho_send_failed: ['A message to them did not go out', 'رسالة إليه لم تُرسل'], ho_booking_failed: ['A viewing could not be booked', 'تعذّر حجز المعاينة'], ho_booking_unconfirmed: ['Not sure they heard about the booking', 'غير مؤكد أنه أُبلغ بالحجز'],
  ho_price: ['The assistant held back an answer about a price', 'أوقفت المساعدة ردًا عن السعر'], ho_cap: ['The assistant is at its limit', 'بلغت المساعدة حدها'], ho_brain: ['The assistant could not answer', 'لم تتمكن المساعدة من الرد'],
});
const HANDOFF_CODES = { price_guard: 'price', ...Object.fromEntries(['loop', 'empty', 'commit_failed', 'retell_error', 'bad_response', 'down', 'off', 'timeout', 'price', 'budget', 'rate', 'auth', 'bad_request'].map((code) => [code, 'brain'])) };
/** Codes that say no more than the title does; `request_human` is the assistant's everyday hand-off. */
const PLAIN = ['request_human', 'buyer', 'other', 'needs_human'];
/** Who asked to be left alone, or said no: that comes before any note on the task. */
const LEAVE_ALONE = ['stop', 'deletion', 'privacy', 'declined'];
/** A hand-off as `{ title, more, first }`: `more` is what the title does not say (a person's own words, a code we have no words for). */
export function handoffWords(t, reason) {
  const words = String(reason ?? '').trim();
  const code = /^[a-z_]+$/.test(words) ? words : '';
  const key = `ho_${HANDOFF_CODES[code] ?? (/^(cap|brain)_/.exec(code)?.[1] || code)}`;
  const known = code !== '' && key !== 'ho_any' && Object.hasOwn(HANDOFF_TEXTS, key);
  return { title: t(known ? key : 'ho_any'), more: known || PLAIN.includes(code) ? '' : words, first: LEAVE_ALONE.includes(code) };
}
/** Server error code → the text above; anything else is err_generic. */
export const ERROR_TEXTS = Object.freeze({
  network: 'err_network', forbidden: 'err_forbidden', owner_only: 'err_forbidden', forbidden_origin: 'err_forbidden', not_found: 'err_not_found', not_in_inbox: 'err_not_in_inbox',
  rate_limited: 'err_rate', bad_task: 'err_bad_task', bad_value: 'err_bad_value', moved_since: 'err_moved_since', undo_late: 'err_undo_late', calendar_booked: 'err_calendar_booked', task_changed: 'err_task_changed', same_time: 'same_time',
  excluded: 'err_excluded', number_unchecked: 'err_number_unchecked', not_a_chat: 'err_not_a_chat',
});
/** The word for a stage, or the code itself when it is a new one. */
export const stageWord = (t, stage) => (Object.hasOwn(TEXTS, `s_${stage}`) ? t(`s_${stage}`) : String(stage ?? ''));
const MEDIA = { image: 'm_image', sticker: 'm_image', video: 'm_video', audio: 'm_audio', ptt: 'm_audio', voice: 'm_audio' };
/** The word for what a message holds beside its text. */
export const mediaWord = (t, kind) => t(Object.hasOwn(MEDIA, kind) ? MEDIA[kind] : 'm_file');

export function translator(lang, ...more) {
  const n = lang === 'ar' ? 1 : 0;
  const all = Object.assign(Object.create(null), TEXTS, HANDOFF_TEXTS, ...more);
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
const WEEKDAY = {
  en: new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'Asia/Riyadh' }),
  ar: new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { weekday: 'long', timeZone: 'Asia/Riyadh' }),
};
/** A day as a person says it: `Today`, `Yesterday`, else the long date. */
export function dayWord(t, ts, now) {
  const days = Math.round((dayStart(now) - dayStart(ts)) / DAY_MS);
  return days === 0 ? t('today') : days === 1 ? t('yesterday') : dateLong(ts, t.lang);
}
/** `Thu` / `الخميس`. */
export const weekday = (ts, lang) => WEEKDAY[lang].format(ts);
/** When something was, short: `09:53` today, `Yesterday 19:15`, `Tue 17:20` this week, else `24 December`. */
export function stamp(t, ts, now) {
  const days = Math.round((dayStart(now) - dayStart(ts)) / DAY_MS);
  if (days <= 0) return clock(ts);
  if (days === 1) return `${t('yesterday')} ${clock(ts)}`;
  return days < 7 ? `${WEEKDAY[t.lang].format(ts)} ${clock(ts)}` : dateShort(ts, t.lang);
}
const yearOf = (ts) => localInput(ts).slice(0, 4);
/** `Wednesday, 12 November 2025 12:05`: a day to keep, with its hour, and its year when that is not this one. */
export const fullTime = (ts, now, lang) => `${dateLong(ts, lang)}${yearOf(ts) === yearOf(now) ? '' : ` ${yearOf(ts)}`} ${clock(ts)}`;
/** As `stamp`, but a line older than a week keeps its hour, and another year its year. */
export function stampLine(t, ts, now) {
  if (Math.round((dayStart(now) - dayStart(ts)) / DAY_MS) < 7) return stamp(t, ts, now);
  return `${dateShort(ts, t.lang)}${yearOf(ts) === yearOf(now) ? '' : ` ${yearOf(ts)}`} ${clock(ts)}`;
}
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
/** `1,234.56 SAR`, the whole amount as the old pages write it; a missing one is a dash, never 0. */
export function moneyFull(sar, lang) {
  if (sar === null || sar === undefined || !Number.isFinite(Number(sar))) return '—';
  const halalas = Math.round(Number(sar) * 100) % 100 !== 0;
  return `${Number(sar).toLocaleString('en-US', { minimumFractionDigits: halalas ? 2 : 0, maximumFractionDigits: 2 })} ${lang === 'ar' ? 'ريال' : 'SAR'}`;
}
/** `1,234`; a missing number is a dash. */
export const count = (n) => (n === null || n === undefined || !Number.isFinite(Number(n)) ? '—' : Number(n).toLocaleString('en-US'));
/** `47 min`, `2 h 8 min`, `3 d`; the first minute counts as one. */
export function waitText(ms, lang) {
  const m = Math.max(1, Math.floor(ms / 60_000)); const h = Math.floor(m / 60); const r = m % 60;
  const u = lang === 'ar' ? ['د', 'س', 'ي'] : ['min', 'h', 'd'];
  if (h >= 24) return `${Math.floor(h / 24)} ${u[2]}`;
  return h ? `${h} ${u[1]}${r ? ` ${r} ${u[0]}` : ''}` : `${r} ${u[0]}`;
}
