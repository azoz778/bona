/**
 * One client: who it is and what they want, where they stand, what comes next, and everything that happened. It replaces the old
 * lead page (render.mjs `leadDetailPage`) and is read through the same hand-in (`c.openClient`, routes.mjs `leadRecord`), so who may
 * see a client is decided in one place. Every form goes to the old routes; none of them sends anything to the client.
 *
 * What may hold typed words stands in a panel (`details.when`) or carries `data-keep`: day.js then leaves that part alone. Each part is
 * `data-again`, so the others are drawn all the same. A fold has an id: day.js opens it again after its part was drawn.
 */
import { avatar, box, empty, esc, homePhoto, homeTitle, icon, personName, postForm } from '../parts.mjs';
import { clock, dayStart, dayWord, fullTime, handoffWords, localInput, stageWord, stamp, stampLine, waitText, ERROR_TEXTS } from '../texts.mjs';
import { flashOf } from './inbox.mjs';
import { dialButton, priceOf, sourceWord, DIAL_TEXTS } from './chat.mjs';
import { fullPhone, telHref, waHref } from '../../render.mjs';
import { duration } from '../../render-calls.mjs';
import { STAGES } from '../../../db.mjs';

/** Lines of the history that stand open; the older ones are folded. */
export const HISTORY_LINES = 30;
const OPEN = ['open', 'requested', 'confirmed'];
/** Keys with a line of their own here, or none: the marks of a missed message, and what the step's title, home and calendar line say. */
const HIDDEN = new Set(['missed_rid', 'missed_at', 'note', 'listing_id', 'booking_id', 'slot_start', 'no_match', 'viewing_requested']);

export const CLIENT_TEXTS = Object.freeze({
  gone_c: ['This client is not here', 'هذا العميل غير موجود هنا'], gone_c_2: ['It was removed, or it is not in the inbox', 'أُزيل أو أنه خارج المحادثات'], pipeline: ['Pipeline', 'الصفقات'],
  reply: ['Reply', 'رد'], whatsapp: ['WhatsApp', 'واتساب'], phone_call: ['Call', 'اتصال'], book: ['Book a viewing', 'حجز معاينة'],
  way: ['Where this client stands', 'مرحلة هذا العميل'], change_stage: ['Change stage', 'تغيير المرحلة'], stage: ['Stage', 'المرحلة'], since: ['{s}, for {n}', '{s} منذ {n}'],
  value: ['Deal value in SAR', 'قيمة الصفقة بالريال'], value_won: ['Deal value in SAR, on a win', 'قيمة الصفقة بالريال عند إتمامها'],
  note_opt: ['Note (optional)', 'ملاحظة (اختيارية)'], save: ['Save', 'حفظ'], t_stage: ['Stage saved', 'حُفظت المرحلة'],
  steps: ['Next steps', 'الخطوات التالية'], steps_2: ['Nothing is sent to the client from here', 'لا يُرسل شيء إلى العميل من هنا'], no_steps: ['Nothing is planned', 'لا يوجد شيء مخطط'],
  k_viewing: ['Viewing', 'معاينة'], k_followup: ['Follow up', 'متابعة'], no_time: ['No time yet', 'بلا موعد بعد'],
  s_requested: ['To confirm', 'بانتظار التأكيد'], s_confirmed: ['Confirmed', 'مؤكدة'], s_done: ['Done', 'تمت'], s_cancelled: ['Cancelled', 'أُلغيت'], late: ['Late', 'متأخرة'],
  confirm: ['Confirm', 'تأكيد'], done: ['Done', 'تم'], change_time: ['Change time', 'تغيير الموعد'], set_time: ['Set a time', 'تحديد موعد'], cancel: ['Cancel it', 'إلغاء'], cancel_go: ['Yes, cancel it', 'نعم، إلغاء'],
  cancel_booked: ['The booking in Google Calendar is cancelled too', 'يُلغى الحجز في تقويم Google أيضًا'], cancel_plain: ['The client is not told', 'لا يُبلَّغ العميل'],
  calendar: ['Booked on the calendar. Move it in Google Calendar; it follows here', 'محجوزة في التقويم. غيّر الموعد في تقويم Google وسيتغير هنا'],
  again_booked: ['Its booking in Google Calendar is cancelled. Book a new viewing', 'أُلغي حجزها في تقويم Google. احجز معاينة جديدة'],
  add_follow: ['Add a follow-up', 'إضافة متابعة'], day_time: ['Day and time', 'اليوم والوقت'], again: ['Open again', 'فتح مجددًا'], past: ['Earlier steps ({n})', 'خطوات سابقة ({n})'],
  t_confirmed: ['Confirmed. The client was not told', 'تم التأكيد. لم يُبلَّغ العميل'], t_moved: ['New time saved. It is to confirm again', 'حُفظ الموعد الجديد. يحتاج إلى تأكيد من جديد'],
  t_time: ['New time saved', 'حُفظ الموعد الجديد'], t_done: ['Marked as done', 'سُجّلت كمنجزة'], t_cancelled: ['Cancelled. The client was not told', 'أُلغيت. لم يُبلَّغ العميل'], t_open: ['Open again', 'فُتحت مجددًا'],
  t_booked: ['Viewing saved. It is to confirm, nothing was sent', 'حُفظت المعاينة. بانتظار التأكيد ولم يُرسل شيء'], t_follow: ['Follow-up saved', 'حُفظت المتابعة'], t_task: ['Saved, nothing was sent', 'تم الحفظ ولم يُرسل شيء'],
  d_budget: ['Budget', 'الميزانية'], d_area: ['Area they want', 'الحي المطلوب'], d_property_type: ['Kind of home', 'نوع العقار'], d_timeframe: ['Buying', 'موعد الشراء'], d_financing: ['Financing', 'التمويل'], yes: ['Yes', 'نعم'],
  no_match: ['Needs a home from outside', 'يحتاج إلى عقار من خارج القائمة'],
  tg_sent: ['Telegram took the alert; no proof that it was read', 'استلم Telegram التنبيه، ولا دليل على قراءته'], tg_uncertain: ['Not sure the Telegram alert went. Look there first', 'غير مؤكد أن تنبيه Telegram وصل. راجع Telegram أولًا'],
  history: ['History', 'السجل'], add_note: ['Add a note', 'إضافة ملاحظة'], save_note: ['Save note', 'حفظ الملاحظة'], t_note: ['Note saved', 'حُفظت الملاحظة'],
  h_note: ['Note', 'ملاحظة'], h_stage: ['Moved to {s}', 'نُقل إلى: {s}'], h_first: ['First contact', 'أول تواصل'], h_old: ['From the old list', 'من القائمة القديمة'], h_site: ['On the site, {n} steps', 'على الموقع، الخطوات: {n}'], h_site_1: ['On the site', 'على الموقع'],
  h_more: ['{n} older lines', 'سطور أقدم: {n}'], h_none: ['Nothing yet', 'لا شيء بعد'],
  e_page_view: ['Opened a page', 'فتح صفحة'], e_listing_view: ['Looked at a home', 'شاهد عقارًا'], e_gallery_open: ['Opened the photos', 'فتح الصور'], e_tour_open: ['Opened the tour', 'فتح الجولة'], e_video_play: ['Played the video', 'شغّل الفيديو'],
  e_brochure_download: ['Downloaded the brochure', 'نزّل البروشور'], e_whatsapp_click: ['Tapped WhatsApp', 'نقر على واتساب'], e_call_click: ['Tapped Call', 'نقر على الاتصال'], e_form_submit: ['Sent a form', 'أرسل نموذجًا'],
  v_inbound_message: ['Wrote on WhatsApp', 'راسلنا على واتساب'], v_form_submit: ['Sent a form', 'أرسل نموذجًا'], v_concierge: ['Talked to the assistant', 'تحدث مع المساعدة'], v_manual: ['Added by hand', 'أُضيف يدويًا'], v_owner_contact: ['Bona wrote to them', 'راسلته بونا'],
  e_consent_update: ['Chose about cookies', 'اختار إعدادات ملفات الارتباط'], e_concierge_open: ['Opened the assistant', 'فتح المساعدة'], e_map_click: ['Opened the map', 'فتح الخريطة'], e_enquiry_open: ['Opened the enquiry form', 'فتح نموذج الاستفسار'],
  e_concierge_chat_start: ['Started a chat with the assistant', 'بدأ محادثة مع المساعدة'], e_concierge_call_start: ['Asked the assistant to call', 'طلب اتصالًا من المساعدة'], e_concierge_webcall_start: ['Called the assistant on the site', 'اتصل بالمساعدة من الموقع'],
  no_home: ['No home chosen yet', 'لم يُحدد عقار بعد'], details: ['Details', 'التفاصيل'], wants: ['Wants', 'المطلوب'], budget: ['Budget', 'الميزانية'], district: ['District', 'الحي'], timeline: ['When', 'المدة'],
  phone: ['Phone', 'الجوال'], wa_id: ['WhatsApp ID', 'معرّف واتساب'], language: ['Language', 'اللغة'], channel: ['Channel', 'القناة'], agent: ['Agent', 'المسؤول'], first_reply: ['First reply after', 'أول رد بعد'], created: ['Client since', 'عميل منذ'], number: ['Record', 'رقم السجل'],
  l_en: ['English', 'الإنجليزية'], l_ar: ['Arabic', 'العربية'], c_whatsapp: ['WhatsApp', 'واتساب'], c_phone: ['Phone', 'الهاتف'], c_web: ['Site', 'الموقع'], c_form: ['Form on the site', 'نموذج الموقع'], c_manual: ['By hand', 'إدخال يدوي'], c_concierge_chat: ['Assistant on the site, chat', 'مساعدة الموقع، محادثة'], c_concierge_voice: ['Assistant on the site, call', 'مساعدة الموقع، مكالمة'],
  notes: ['Notes on the client', 'ملاحظات عن العميل'], calls: ['Calls', 'المكالمات'], missed_call: ['Missed call', 'مكالمة فائتة'], no_answer: ['No answer', 'لم يُرد'], call_out: ['Called them', 'اتصال بالعميل'], call_in: ['They called', 'اتصال من العميل'], call_web: ['Call on the site', 'مكالمة من الموقع'],
  source: ['Where they came from', 'مصدر العميل'], f_source: ['Source', 'المصدر'], f_medium: ['Medium', 'الوسيط'], f_campaign: ['Campaign', 'الحملة'], f_campaign_id: ['Campaign ID', 'رقم الحملة'], f_ref: ['Ref code', 'الرمز المرجعي'],
  f_match: ['Matched by', 'طريقة المطابقة'], f_session: ['Visit ID', 'رقم الزيارة'], f_consent: ['Agreed to', 'الموافقة'], consent: ['Ads {a}, analytics {b}', 'الإعلانات {a}، التحليلات {b}'], c_yes: ['yes', 'نعم'], c_no: ['no', 'لا'],
  owner_note: ['Your WhatsApp note about them', 'رسالة واتساب إليك عنه'], owner_note_s: ['WhatsApp note to the owner about them', 'رسالة واتساب إلى المالك عنه'], n_sent: ['WhatsApp took it; no proof of delivery', 'استلمها واتساب، ولا دليل على وصولها'], n_pending: ['Waiting for WhatsApp', 'بانتظار واتساب'], n_skipped: ['None: the client was known', 'لم تُرسل: العميل معروف'],
  n_dropped: ['None: owner notes were off, or it was too late', 'لم تُرسل: رسائل المالك متوقفة أو فات وقتها'], n_over: ['In the daily summary: over the limit of that day', 'في الملخص اليومي: تجاوزت حد ذلك اليوم'], n_unsure: ['Not sure it went. Look in WhatsApp first', 'غير مؤكد أنها وصلت. راجع واتساب أولًا'],
  inbox_h: ['Inbox', 'المحادثات'], i_in: ['In the inbox', 'ضمن المحادثات'], i_no_chat: ['In the inbox, no WhatsApp chat yet', 'ضمن المحادثات، ولا توجد محادثة واتساب بعد'], i_hidden: ['Hidden from the inbox until Bona’s number is checked', 'مخفي من المحادثات حتى يتم التحقق من رقم بونا'],
  i_unsure: ['Waits for your decision', 'بانتظار قرارك'], i_out: ['Not a client', 'ليس عميلًا'], i_not: ['Not in the inbox', 'خارج المحادثات'],
  move_in: ['Move to the inbox', 'نقل إلى المحادثات'], t_in: ['Moved to the inbox', 'تم النقل إلى المحادثات'], open_chat: ['Open the chat', 'فتح المحادثة'],
  not_client: ['Not a client', 'ليس عميلًا'], not_client_2: ['This deletes the chat that is stored here. It never comes back on its own', 'يحذف هذا المحادثة المخزّنة هنا، ولن تعود تلقائيًا'], not_client_3: ['The booked viewing is cancelled in Google Calendar too', 'تُلغى المعاينة المحجوزة في تقويم Google أيضًا'], not_client_go: ['Yes, delete the stored chat', 'نعم، احذف المحادثة المخزّنة'], t_out: ['Marked as not a client', 'سُجّل أنه ليس عميلًا'],
  er_bad_stage: ['Not saved. Choose a stage from the list', 'لم يُحفظ. اختر مرحلة من القائمة'], er_bad_value: ['Not saved. The deal value is a number, without words', 'لم يُحفظ. قيمة الصفقة رقم بلا كلمات'], er_empty_note: ['The note is empty', 'الملاحظة فارغة'],
});
export const CLIENT_ERRORS = Object.freeze({ ...ERROR_TEXTS, bad_stage: 'er_bad_stage', bad_value: 'er_bad_value', empty_note: 'er_empty_note' });
const OK = { stage: 't_stage', note: 't_note', task: 't_task', moved: 't_in' };

const STYLES = `
.crumb { display: inline-flex; align-items: center; gap: 4px; min-block-size: 36px; margin-block-start: -8px; color: var(--text-2); } .crumb:hover { color: var(--text); }
.cl { display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 20px 24px; align-items: start; } .cl > div { display: grid; gap: 20px; min-inline-size: 0; }
.cl-h { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; } .cl-h .av { inline-size: 52px; block-size: 52px; font-size: var(--fs-md); } .cl-h .grow { flex: 1 1 220px; } .cl-h h1 { overflow-wrap: anywhere; } .cl-h .sub { white-space: normal; }
.cl-h .acts { margin: 0; } .cl-h .when[open], .cl-m .when[open] { padding: 16px; border: 1px solid var(--line-2); border-radius: var(--r-card); background: var(--surface); } .cl-h .when .hint, .cl-m .when .hint { flex: 1 0 100%; }
.line { display: flex; gap: 4px; margin: 0; padding: 0; list-style: none; overflow-x: auto; scrollbar-width: none; } .line li { flex: 1 0 auto; padding: 8px 4px 0; border-block-start: 3px solid var(--line-2); color: var(--text-2); font-size: var(--fs-sm); white-space: nowrap; }
.line .past, .line [aria-current] { border-color: var(--accent); } .line [aria-current] { color: var(--text); font-weight: 500; } .lost { display: inline-flex; align-items: center; gap: 8px; color: var(--attn); font-weight: 500; }
.hint { color: var(--text-2); font-size: var(--fs-sm); } .cl-m { display: grid; gap: 12px; } .cl-m .when { justify-self: start; } .cl-m .when[open] { justify-self: stretch; } .when select.field, .when textarea.field { inline-size: 100%; }
.rows { padding: 0 16px 8px; } .rows > li, .old > li { display: flex; gap: 12px; padding-block: 12px; border-block-start: 1px solid var(--line); } .rows > li:first-child { border: 0; } .rows > li > .i { flex: none; margin-block-start: 1px; color: var(--text-2); } .rows .grow { overflow-wrap: anywhere; }
.rows b { font-weight: 500; } .p-client .rows .row1 b { white-space: normal; } .rows time, .rows .sub { color: var(--text-2); font-size: var(--fs-sm); white-space: normal; } .rows p { overflow-wrap: anywhere; white-space: pre-wrap; } .rows p, .rows .sub, .pad-t { text-align: -webkit-match-parent; text-align: match-parent; } .rows .row1 { align-items: baseline; }
.st-w { font-size: var(--fs-sm); font-weight: 500; white-space: nowrap; } .st-w.requested, .st-w.late { color: var(--attn); } .st-w.confirmed { color: var(--ok); } .st-w.done, .st-w.cancelled { color: var(--text-2); font-weight: 400; }
.box .foot-l { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 0 16px 16px; } .foot-l .hint { flex: 1 1 200px; } .foot-l .when[open] { flex: 1 0 100%; }
.note-f { display: flex; align-items: end; gap: 8px; padding: 0 16px 12px; } .note-f textarea { flex: 1; min-block-size: 40px; padding-block: 9px; resize: vertical; max-block-size: 200px; } @supports (field-sizing: content) { .note-f textarea { resize: none; field-sizing: content; } }
.fold > summary { display: flex; align-items: center; gap: 8px; min-block-size: 48px; padding: 0 16px; cursor: pointer; font-weight: 500; list-style: none; } .fold > summary::-webkit-details-marker { display: none; } .fold > summary::after { content: ''; margin-inline-start: auto; inline-size: 8px; block-size: 8px; border: solid var(--muted); border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); } .fold[open] > summary::after { transform: rotate(-135deg); }
.old { margin: 0; padding: 0 16px 8px; list-style: none; } .site > summary { cursor: pointer; } .site ul { display: grid; gap: 4px; margin-block-start: 8px; } .site li { display: flex; flex-wrap: wrap; gap: 0 8px; color: var(--text-2); font-size: var(--fs-sm); } .site li bdi { overflow-wrap: anywhere; } .site-1 { display: flex; flex-wrap: wrap; gap: 0 8px; } .tel:hover { text-decoration: underline; }
.home-c { margin: 0; } .home-c .ph { inline-size: 100%; aspect-ratio: 4 / 3; border-radius: var(--r-card); } .home-c figcaption { display: grid; margin-block-start: 8px; } .no-home { display: flex; align-items: center; justify-content: center; gap: 8px; min-block-size: 88px; border-radius: var(--r-card); background: var(--raised); color: var(--text-2); font-size: var(--fs-sm); }
.facts { display: grid; gap: 10px; margin: 0; padding: 0 16px 16px; } .facts > div { display: grid; grid-template-columns: 112px minmax(0, 1fr); gap: 8px; } .facts dt { color: var(--text-2); font-size: var(--fs-sm); } .facts dd { margin: 0; overflow-wrap: anywhere; } .pad-t { padding: 0 16px 16px; white-space: pre-wrap; overflow-wrap: anywhere; }
.rows a:hover b { text-decoration: underline; } .in-s .acts { padding: 0 16px 16px; margin: 0; } .in-s .hint, .in-s p { padding: 0 16px 12px; } .in-s .when .hint { padding: 8px 0 0; } .btn.danger { color: var(--attn); }
@media (max-width: 1100px) { .cl { grid-template-columns: minmax(0, 1fr); } .cl > div { display: contents; } .cl > div > * { order: 7; min-inline-size: 0; } .cl > div > #head { order: 1; } .cl > div > .cl-m { order: 2; } .cl > div > .home-c, .cl > div > .no-home { order: 3; } .cl > div > #steps { order: 4; } .cl > div > #details { order: 5; } .cl > div > #history { order: 6; } .home-c .ph { aspect-ratio: 16 / 9; } }
@media (max-width: 760px) { .crumb { min-block-size: 44px; } .cl-h .acts { inline-size: 100%; } .cl-h .acts > .btn, .cl-h .acts > .when:not([open]) { flex: 1 1 auto; } .cl-h .acts > .when > .btn { justify-content: center; } .cl-h .dial-s { flex: 1 1 auto; } .cl-h .dial-s .btn { inline-size: 100%; } .line li { flex: 0 0 auto; padding-inline: 8px; } .note-f textarea { min-block-size: 44px; padding-block: 10px; font-size: 16px; } .p-client .btn { min-inline-size: 44px; } .rows .row1 a { padding-block: 12px; margin-block: -12px; } .site > summary { display: flex; align-items: center; min-block-size: 44px; } .tel { display: inline-block; padding-block: 12px; margin-block: -12px; } }
`;

const fill = (words, values) => words.replace(/\{([a-z])\}/g, (all, k) => (Object.hasOwn(values, k) ? String(values[k]) : all));
const postLead = (c, what) => `/v1/admin/leads/${encodeURIComponent(c.id)}/${what}`;
const postInbox = (c, what) => `/v1/admin/inbox/${encodeURIComponent(c.id)}/${what}`;
const has = (key) => Object.hasOwn(CLIENT_TEXTS, key);
/** Our word for a code, else the code itself: never an empty line. */
const wordOf = (t, prefix, code) => (has(`${prefix}${code}`) ? t(`${prefix}${code}`) : String(code ?? ''));
const facts = (t, list) => list.filter(([, html]) => html).map(([key, html]) => `<div><dt>${esc(t(key))}</dt><dd>${html}</dd></div>`).join('');
const own = (v) => (v === null || v === undefined || v === '' ? '' : `<bdi>${esc(v)}</bdi>`);
const button = (words, cls = '') => `<button class="btn${cls}" type="submit">${words}</button>`;
/** A button that opens its form in place. */
const panel = (words, body, cls = '') => `<details class="when"><summary class="btn${cls}">${words}</summary>${body}</details>`;

/* ---------------- who it is ---------------- */

function head(c, d) {
  const { t, now } = c;
  const { lead } = d;
  const wish = [lead.interest, lead.district].filter(Boolean).join(t.lang === 'ar' ? '، ' : ', ');
  const tel = telHref(lead.phone_e164);
  const chat = d.canOpen ? `<a class="btn primary" href="${esc(c.href('chat', c.id))}">${icon('message-circle')}${esc(t('reply'))}</a>`
    : tel ? `<a class="btn primary" href="${esc(waHref(lead.phone_e164))}" rel="noreferrer">${icon('message-circle')}${esc(t('whatsapp'))}</a>` : '';
  // The call through Bona's own line where it is there, else the phone's own.
  const call = dialButton(c, lead) || (tel ? `<a class="btn" href="${esc(tel)}">${icon('phone')}${esc(t('phone_call'))}</a>` : '');
  const book = c.canWrite ? panel(`${icon('calendar-days')}${esc(t('book'))}`, newTask(c, 'viewing')) : '';
  return `<header class="cl-h" id="head" data-again>${avatar(lead.name)}<div class="grow"><h1>${personName(t, lead.name, lead.phone_e164)}</h1><span class="sub" dir="auto">${esc(wish || fill(t('since'), { s: stageWord(t, lead.stage), n: waitText(now - Number(lead.stage_ts ?? lead.created), t.lang) }))}</span></div><div class="acts">${chat}${call}${book}</div></header>`;
}

function stageLine(c, d) {
  const { t, now } = c;
  const { lead } = d;
  const way = STAGES.filter((s) => s !== 'lost'); const here = way.indexOf(lead.stage);
  const steps = way.map((s, i) => `<li${i < here ? ' class="past"' : i === here ? ' aria-current="step"' : ''}>${esc(t(`s_${s}`))}</li>`).join('');
  const options = STAGES.map((s) => `<option value="${s}"${s === lead.stage ? ' selected' : ''}>${esc(t(`s_${s}`))}</option>`).join('');
  const form = postForm({ action: postLead(c, 'stage'), fields: { from: lead.stage ?? '' }, done: t('t_stage'), undo: { undo: '1' },
    body: `<label>${esc(t('stage'))}<select class="field" name="stage">${options}</select></label><label>${esc(t('value_won'))}<input class="field" type="number" name="value_sar" min="0" step="any" inputmode="decimal" autocomplete="off" value="${esc(lead.value_sar ?? '')}"></label>
<label>${esc(t('note_opt'))}<input class="field" name="note" maxlength="500" dir="auto" autocomplete="off"></label>${button(esc(t('save')), ' primary')}` });
  const lost = lead.stage === 'lost' ? `<p class="lost">${icon('circle-alert')}${esc(fill(t('since'), { s: t('s_lost'), n: waitText(now - Number(lead.stage_ts ?? lead.created), t.lang) }))}</p>` : '';
  return `<div class="cl-m" id="line" data-again>${lost}<ol class="line" aria-label="${esc(t('way'))}">${steps}</ol>${panel(esc(t('change_stage')), form)}</div>`;
}

/* ---------------- what comes next ---------------- */

const whenOf = (t, ts, now) => (ts ? `${dayWord(t, ts, now)} ${clock(ts)}` : t('no_time'));
const taskPost = (c, task, status, done, body, undo = null) => postForm({ action: postLead(c, 'task'), fields: { task_id: task.task_id, status }, done: c.t(done), undo: undo && { status: undo }, body });

function newTask(c, kind) {
  const { t, now } = c;
  return postForm({ action: postLead(c, 'task'), fields: { kind }, done: t(kind === 'viewing' ? 't_booked' : 't_follow'),
    body: `<label>${esc(t('day_time'))}<input class="field" type="datetime-local" name="due_at" min="${esc(localInput(dayStart(now)))}" required></label><label>${esc(t('note_opt'))}<input class="field" name="note" maxlength="500" dir="auto" autocomplete="off"></label>${button(esc(t('save')), ' primary')}<span class="hint">${esc(t('steps_2'))}</span>` });
}

function stepButtons(c, task) {
  const { t, now } = c;
  if (!c.canWrite) return '';
  const booked = Boolean(task.details?.booking_id);
  const viewing = task.kind === 'viewing';
  const first = viewing && task.status === 'requested'
    ? (task.due_ts ? taskPost(c, task, 'confirmed', 't_confirmed', button(`${icon('check')}${esc(t('confirm'))}`, ' primary'), 'requested') : '')
    : taskPost(c, task, 'done', 't_done', button(esc(t('done'))), task.status);
  const time = booked ? '' : panel(esc(t(task.due_ts ? 'change_time' : 'set_time')), taskPost(c, task, viewing ? 'requested' : 'open', viewing ? 't_moved' : 't_time',
    `<label>${esc(t('day_time'))}<input class="field" type="datetime-local" name="due_at" value="${esc(task.due_ts ? localInput(task.due_ts) : '')}" min="${esc(localInput(dayStart(now)))}" required></label>${button(esc(t('save')), ' primary')}`));
  const stop = panel(esc(t('cancel')), taskPost(c, task, 'cancelled', 't_cancelled', `<span class="hint">${esc(t(booked ? 'cancel_booked' : 'cancel_plain'))}</span>${button(esc(t('cancel_go')), ' danger')}`));
  return `<div class="acts">${first}${time}${stop}</div>`;
}

/** One step with everything the old panel said of it. `otherOpen`: a hand-off is open, and the store keeps one for each client. */
function step(c, task, otherOpen = false) {
  const { t, now } = c;
  const about = task.details ?? {};
  const why = task.kind === 'handoff' ? handoffWords(t, task.reason) : null;
  const open = OPEN.includes(task.status);
  const late = open && task.due_ts && task.due_ts < now;
  const state = task.kind === 'viewing' || !open ? (task.status === 'open' ? '' : `<span class="st-w ${esc(task.status)}">${esc(wordOf(t, 's_', task.status))}</span>`) : late ? `<span class="st-w late">${esc(t('late'))}</span>` : '';
  const home = c.homeOf(about.listing_id);
  const reason = why ? why.more : task.reason && !/^[a-z_]+$/.test(task.reason) ? task.reason : '';
  const more = Object.entries(about).filter(([k, v]) => !HIDDEN.has(k) && v !== null && v !== '' && v !== false).map(([k, v]) => `${wordOf(t, 'd_', k)}: ${v === true ? t('yes') : v}`);
  const lines = [
    home ? `<span class="sub" dir="auto">${esc(homeTitle(home, t.lang))}</span>` : about.listing_id ? `<span class="sub">${esc(about.listing_id)}</span>` : '',
    [about.note, reason].filter(Boolean).map((x) => `<p dir="auto">${esc(x)}</p>`).join(''),
    more.length ? `<span class="sub" dir="auto">${more.map(esc).join(' · ')}</span>` : '',
    about.no_match ? `<span class="tag">${icon('circle-alert', 'sm')}${esc(t('no_match'))}</span>` : '',
    open && about.booking_id ? `<span class="hint">${esc(t('calendar'))}</span>` : '',
    task.status === 'cancelled' && about.booking_id ? `<span class="hint">${esc(t('again_booked'))}</span>` : '',
    ['sent', 'uncertain'].includes(task.telegram_status) ? `<span class="hint">${esc(t(`tg_${task.telegram_status}`))}</span>` : '',
  ].filter(Boolean).join('<br>').replace(/<\/p><br>/g, '</p>').replace(/<br><p/g, '<p');
  // Its event was deleted when it was cancelled: opened again it would say "Booked on the calendar" and be on none.
  const gone = task.status === 'cancelled' && Boolean(about.booking_id);
  const buttons = open ? stepButtons(c, task) : c.canWrite && !gone && !(why && otherOpen) ? `<div class="acts">${taskPost(c, task, task.kind === 'viewing' ? 'requested' : 'open', 't_open', button(esc(t('again'))))}</div>` : '';
  return `<li>${icon(task.kind === 'viewing' ? 'calendar-days' : task.kind === 'handoff' ? 'user' : 'clock')}<div class="grow"><div class="row1"><b>${esc(why ? why.title : wordOf(t, 'k_', task.kind))} · ${esc(whenOf(t, task.due_ts, now))}</b>${state}</div>${lines}${buttons}</div></li>`;
}

function steps(c, d) {
  const { t } = c;
  const open = d.tasks.filter((x) => OPEN.includes(x.status)).sort((a, b) => (a.due_ts ?? Infinity) - (b.due_ts ?? Infinity));
  const past = d.tasks.filter((x) => !OPEN.includes(x.status));
  const body = `${open.length ? `<ul class="rows">${open.map((x) => step(c, x)).join('')}</ul>` : `<p class="hint pad-t">${esc(t('no_steps'))}</p>`}${
    c.canWrite ? `<div class="foot-l">${panel(`${icon('plus')}${esc(t('add_follow'))}`, newTask(c, 'followup'))}<span class="hint">${esc(t('steps_2'))}</span></div>` : ''}${
    past.length ? `<details class="fold" id="past"><summary>${esc(fill(t('past'), { n: past.length }))}</summary><ul class="rows">${past.map((x) => step(c, x, open.some((o) => o.kind === 'handoff'))).join('')}</ul></details>` : ''}`;
  return box({ id: 'steps', title: t('steps'), body, again: true });
}

/* ---------------- what happened ---------------- */

const campaignOf = (t, e) => [sourceWord(e.source) || wordOf(t, 'c_', e.channel), e.medium, e.campaign].filter(Boolean);

/** Events the server writes itself, not steps of the client: each stands in the journey a second time, as a stage or as the first contact. */
const OURS = new Set(['lead_created', 'lead_stage']);

/** The journey, newest first; website events that follow each other are one line that opens. */
function lines(c, journey) {
  const { t, now } = c;
  const out = []; let site = null;
  for (const e of [...journey].reverse()) {
    if (e.kind === 'event' && OURS.has(e.name)) continue;
    if (e.kind === 'event') {
      if (!site) out.push(site = { site: [] });
      site.site.push(e);
      continue;
    }
    site = null; out.push(e);
  }
  const row = (name, title, ts, body = '') => `<li>${icon(name)}<div class="grow"><div class="row1"><b>${title}</b><time>${esc(stampLine(t, ts, now))}</time></div>${body}</div></li>`;
  return out.map((e) => {
    if (e.site) {
      const n = e.site.length;
      const what = (x) => { const home = c.homeOf(x.listing_id); return `<span>${esc(wordOf(t, 'e_', x.name))}</span>${home ? `<bdi>${esc(homeTitle(home, t.lang))}</bdi>` : x.path ? `<bdi dir="ltr">${esc(x.path)}</bdi>` : ''}`; };
      if (n === 1) return row('globe', esc(t('h_site_1')), e.site[0].ts, `<span class="sub site-1">${what(e.site[0])}</span>`);
      return row('globe', esc(fill(t('h_site'), { n })), e.site[0].ts, `<details class="site" id="site-${esc(e.site.at(-1).ts)}"><summary class="sub">${esc(wordOf(t, 'e_', e.site[0].name))}</summary><ul>${e.site.map((x) => `<li>${what(x)}<time>${esc(stampLine(t, x.ts, now))}</time></li>`).join('')}</ul></details>`);
    }
    if (e.kind === 'note') return row('pencil', esc(t('h_note')), e.ts, `<span class="sub"><bdi>${esc(e.actor === 'owner' ? '' : e.actor ?? '')}</bdi></span><p dir="auto">${esc(e.text)}</p>`);
    if (e.kind === 'stage') return row('columns-3', esc(fill(t('h_stage'), { s: stageWord(t, e.stage) })), e.ts, `<span class="sub"><bdi>${esc(e.actor ?? '')}</bdi></span>${e.note ? `<p dir="auto">${esc(e.note)}</p>` : ''}`);
    const title = e.event_type === 'lead_created' ? t('h_first') : e.event_type === 'legacy_import' ? t('h_old') : wordOf(t, 'v_', e.event_type ?? e.kind);
    return row('user-plus', esc(title), e.ts, `<span class="sub" dir="auto">${campaignOf(t, e).map(own).join(' · ')}</span>`);
  });
}

/** What stands in the client's notes and is no note of the history: an import, or the assistant's own words. */
function otherNotes(d) {
  let left = `\n${d.lead.notes ?? ''}\n`;
  for (const e of d.journey) if (e.kind === 'note' && e.text) left = left.replace(`\n${e.text}\n`, () => '\n');
  return left.trim();
}

function notesBox(c, d) {
  const words = otherNotes(d);
  return words ? box({ id: 'notes', title: c.t('notes'), body: `<p class="pad-t" dir="auto">${esc(words)}</p>` }) : '';
}

function history(c, d) {
  const { t } = c;
  const all = lines(c, d.journey);
  const rest = all.length - HISTORY_LINES;
  const note = postForm({ action: postLead(c, 'note'), done: t('t_note'), className: 'note-f', keep: true, body: `<textarea class="field" name="note" rows="1" maxlength="2000" dir="auto" required aria-label="${esc(t('add_note'))}" placeholder="${esc(t('add_note'))}"></textarea>${button(esc(t('save_note')))}` });
  return box({ id: 'history', title: t('history'), again: true, body: `${note}${all.length ? `<ul class="rows">${all.slice(0, HISTORY_LINES).join('')}</ul>` : empty('clock', t('h_none'))}${
    rest > 0 ? `<details class="fold" id="older"><summary>${esc(fill(t('h_more'), { n: rest }))}</summary><ul class="rows">${all.slice(HISTORY_LINES).join('')}</ul></details>` : ''}` });
}

/* ---------------- the side ---------------- */

function homeOnTop(c, lead) {
  const { t } = c;
  const home = c.homeOf(lead.listing_id);
  if (!home) return `<div class="no-home">${icon('building-2')}${lead.listing_id ? own(lead.listing_id) : esc(t('no_home'))}</div>`;
  return `<figure class="home-c">${homePhoto(t, home, { large: true })}<figcaption><b dir="auto">${esc(homeTitle(home, t.lang))}</b><span class="hint">${esc([priceOf(home, t.lang), home.id].filter(Boolean).join(' · '))}</span></figcaption></figure>`;
}

function details(c, d) {
  const { t, now } = c;
  const { lead } = d;
  const took = lead.first_inbound_ts && lead.first_reply_ts ? Number(lead.first_reply_ts) - Number(lead.first_inbound_ts) : null;
  return box({ id: 'details', title: t('details'), again: true, body: `<dl class="facts">${facts(t, [
    ['stage', esc(fill(t('since'), { s: stageWord(t, lead.stage), n: waitText(now - Number(lead.stage_ts ?? lead.created), t.lang) }))],
    ['value', Number(lead.value_sar) > 0 ? `<bdi>${esc(Number(lead.value_sar).toLocaleString('en-US'))}</bdi>` : ''],
    ['wants', own(lead.interest)], ['budget', own(lead.budget)], ['district', own(lead.district)], ['timeline', own(lead.timeline)],
    ['phone', lead.phone_e164 ? `<a class="tel" href="${esc(telHref(lead.phone_e164))}" dir="ltr">${esc(fullPhone(lead.phone_e164))}</a>` : ''], ['agent', own(d.agent)],
    ['language', lead.language ? esc(wordOf(t, 'l_', lead.language)) : ''], ['channel', lead.channel ? esc(wordOf(t, 'c_', lead.channel)) : ''],
    ['first_reply', took === null ? '' : esc(waitText(took, t.lang))], ['created', esc(fullTime(Number(lead.created), now, t.lang))],
  ])}</dl>` });
}

function callsBox(c, d) {
  const { t, now } = c;
  if (!d.calls.length) return '';
  const rows = d.calls.map((x) => {
    const out = x.direction === 'outbound';
    const unanswered = out && ['no answer', 'not connected'].includes(x.end_reason);
    const title = x.missed ? t('missed_call') : x.kind === 'web' ? t('call_web') : out ? t('call_out') : t('call_in');
    return `<li>${icon(x.missed ? 'phone-missed' : 'phone')}<div class="grow"><div class="row1"><a href="${esc(c.href('call', x.call_id))}"><b>${esc(title)}</b></a><time>${esc(stamp(t, x.started, now))}</time></div>${
      x.missed ? '' : `<span class="sub"><bdi>${esc(unanswered ? t('no_answer') : duration(x.seconds))}</bdi></span>`}${x.summary && !x.missed ? `<p dir="auto">${esc([...String(x.summary)].slice(0, 160).join(''))}</p>` : ''}</div></li>`;
  }).join('');
  return box({ id: 'calls', title: t('calls'), body: `<ul class="rows">${rows}</ul>` });
}

function source(c, d) {
  const { t, now } = c;
  const { lead } = d;
  const say = (v) => t(v ? 'c_yes' : 'c_no');
  const state = (n) => esc(t(['sent', 'pending', 'skipped', 'dropped', 'over'].includes(n.notify_status) ? `n_${n.notify_status}` : 'n_unsure'));
  return `<details class="box fold" id="source"><summary>${esc(t('source'))}</summary><dl class="facts">${facts(t, [
    ['f_source', lead.source ? own(sourceWord(lead.source)) : ''], ['f_medium', own(lead.medium)], ['f_campaign', own(lead.campaign)], ['f_campaign_id', own(lead.campaign_id)], ['f_ref', own(lead.ref)],
    ['f_match', own(lead.match_method)], ['f_session', own(lead.session_id)], ['f_consent', esc(fill(t('consent'), { a: say(lead.consent_ads), b: say(lead.consent_analytics) }))],
    ['wa_id', lead.wa_jid || lead.wa_lid ? `<bdi dir="ltr">${esc(lead.wa_jid ?? lead.wa_lid)}</bdi>` : ''], ['number', `<bdi dir="ltr">${esc(lead.lead_id)}</bdi>`],
    [c.me.role === 'owner' ? 'owner_note' : 'owner_note_s', d.notifications.map((n) => `${esc(stamp(t, n.created, now))} · ${state(n)}`).join('<br>')],
  ])}</dl></details>`;
}

/** Where the chat stands. "Waits for your decision" and "Not a client" are an owner's words; staff read "Not in the inbox". */
function inboxBox(c, d) {
  const { t, me } = c;
  const state = d.lead.inbox_state ?? null; const owner = me.role === 'owner';
  const words = state === 'in' ? (d.chatHidden ? 'i_hidden' : d.lead.wa_jid || d.lead.wa_lid ? 'i_in' : 'i_no_chat') : owner && state === 'unsure' ? 'i_unsure' : owner && state === 'out' ? 'i_out' : 'i_not';
  const move = owner && state !== 'in' ? postForm({ action: postInbox(c, 'move'), done: t('t_in'), next: d.lead.wa_jid || d.lead.wa_lid ? [`${c.href('inbox')}/{lead_id}`, t('open_chat')] : null, body: button(esc(t('move_in'))) }) : '';
  const out = owner && (state === 'in' || state === 'unsure') ? panel(esc(t('not_client')), `<p class="hint">${esc(t('not_client_2'))}</p>${d.tasks.some((x) => OPEN.includes(x.status) && x.details?.booking_id) ? `<p class="hint">${esc(t('not_client_3'))}</p>` : ''}${postForm({ action: postInbox(c, 'out'), done: t('t_out'), body: button(esc(t('not_client_go')), ' danger') })}`) : '';
  return box({ id: 'inbox-state', title: t('inbox_h'), className: 'in-s', again: true, body: `<p>${esc(t(words))}</p>${move || out ? `<div class="acts">${move}${out}</div>` : ''}` });
}

export const clientPage = {
  texts: { ...DIAL_TEXTS, ...CLIENT_TEXTS },
  errors: CLIENT_ERRORS,
  styles: STYLES,
  render(c) {
    const { t } = c;
    const d = c.openClient(c.id);
    if (!d) return { status: 404, title: t('gone_c'), body: `<section class="box">${empty('user', t('gone_c'), t('gone_c_2'))}<p class="rest"><a href="${esc(c.href('pipeline'))}">${esc(t('pipeline'))}</a></p></section>` };
    const part = (name, fn) => c.section(`client.${name}`, fn, '');
    const { lead } = d;
    return {
      title: String(lead.name ?? '').trim() || t('no_name'),
      pageClass: 'p-client',
      body: `<a class="crumb" href="${esc(c.href('pipeline'))}">${icon('chevron-left', 'dir')}${esc(t('pipeline'))}</a>${flashOf(c, OK, CLIENT_ERRORS)}
<div class="cl"><div>${part('head', () => head(c, d))}${part('line', () => stageLine(c, d))}${part('steps', () => steps(c, d))}${part('history', () => history(c, d))}</div>
<div id="side">${part('home', () => homeOnTop(c, lead))}${part('details', () => details(c, d))}${part('notes', () => notesBox(c, d))}${part('calls', () => callsBox(c, d))}${part('source', () => source(c, d))}${part('inbox', () => inboxBox(c, d))}</div></div>`,
    };
  },
};
