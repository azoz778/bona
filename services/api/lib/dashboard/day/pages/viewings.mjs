/**
 * Viewings: a week from Sunday to Saturday on a computer, a list by day on a phone (one day, or the whole week), and beside it what still
 * needs us: to confirm, without a time, over but not closed. Everything is Riyadh time, worked out here: the script never asks the phone's clock.
 *
 * Google Calendar decides the time of a viewing the assistant booked (`details.booking_id`, lib/viewing.mjs): it has no time field and cannot
 * be dragged, and the page says so. Its Cancel only marks the booking; the worker deletes the event within minutes, so until Google said yes
 * the page says that it is still in the calendar. A change goes to `POST /v1/admin/leads/:id/task`, the old page's own route: owners only, and
 * nothing is sent to the client. `seen` stops a change over somebody else's (saveTask).
 *
 * `?day=` the chosen day, `?view=week` the phone's whole week, `?v=` one viewing opened, `?new=viewing` (+ `q`, `lead`, `at`) a new one. The
 * page works without assets/day-viewings.js.
 */
import { avatar, box, empty, esc, homePhoto, homeTitle, icon, personName, postForm } from '../parts.mjs';
import { clock, dateShort, dateLong, dayStart, fullTime, localInput, weekday, DAY_MS, RIYADH_MS } from '../texts.mjs';
import { telHref, waHref } from '../../render.mjs';
import { formatPrice } from '../../../inventory.mjs';
import { pinOf } from '../../../viewing.mjs';
import { bookingStates, leavingCalendar, openViewingRows, sameHour, taskRow, tasksBetween } from '../../../lead-tasks.mjs';
import { VIEWING_MS } from '../../../slots.mjs';
import { TODAY_TEXTS, wordsOf } from './today.mjs';

const HERE = '/dashboard/day/viewings';
const MIN_MS = 60_000;
/** The hours the week always shows; an earlier or a later viewing makes it longer. */
const FIRST_HOUR = 9;
const LAST_HOUR = 21;
/** How long the worker normally needs to take an event out of the calendar (it runs every 5 minutes). */
const LEAVING_MS = 15 * MIN_MS;
/** Lines a list beside the week shows before the rest is folded, and clients the choice for a new viewing shows. */
const LINES = 6;
const PICKS = 8;

export const VIEWING_TEXTS = Object.freeze({
  new_viewing: ['New viewing', 'معاينة جديدة'], new_followup: ['New follow-up', 'متابعة جديدة'], kind_viewing: ['Viewing', 'معاينة'], kind_followup: ['Follow-up', 'متابعة'], kind: ['Kind', 'النوع'],
  prev: ['The week before', 'الأسبوع السابق'], next: ['The week after', 'الأسبوع التالي'], pick_day: ['Day', 'اليوم'], v_day: ['Day', 'يوم'], v_week: ['Week', 'أسبوع'], show_as: ['Show', 'العرض'],
  nothing_day: ['Nothing is planned', 'لا شيء مجدول'], n_planned: ['{n} planned', 'المواعيد: {n}'],
  same_hour: ['At the same hour: {who}', 'في الساعة نفسها: {who}'],
  cancelled: ['Cancelled', 'أُلغيت'], cancel: ['Cancel', 'إلغاء'], cancel_go: ['Yes, cancel it', 'نعم، ألغِها'],
  ask_booked: ['This also cancels it in Google Calendar. The client is not told', 'يُلغى الموعد في تقويم Google أيضًا. لا يُبلَّغ العميل'], ask_plain: ['The client is not told', 'لا يُبلَّغ العميل'],
  t_cancelled: ['Cancelled. The client was not told', 'أُلغيت. لم يُبلَّغ العميل'], t_time: ['New time saved', 'حُفظ الموعد الجديد'], t_again: ['Open again', 'فُتحت مجددًا'], again: ['Open again', 'فتح مجددًا'],
  move_there: ['Move it there. Bona reads the calendar at 05:00 and shows the new time then', 'غيّره هناك. تقرأ بونا التقويم الساعة 05:00 ثم تعرض الموعد الجديد'], open_gcal: ['Open Google Calendar', 'فتح تقويم Google'],
  over_booked: ['This one is over: Bona follows it no longer in Google Calendar. Make a new viewing for the new time', 'انتهى هذا الموعد: لم تعد بونا تتابعه في تقويم Google. أنشئ معاينة جديدة للموعد الجديد'],
  gone_event: ['Its event in Google Calendar is cancelled. Make a new viewing', 'أُلغي موعدها في تقويم Google. أنشئ معاينة جديدة'],
  leaving: ['Cancelled here. Google Calendar follows within minutes', 'أُلغيت هنا. يتبعها تقويم Google خلال دقائق'],
  leaving_late: ['Cancelled here, but still in Google Calendar. Bona keeps trying; you can also delete it there', 'أُلغيت هنا وما زالت في تقويم Google. تواصل بونا المحاولة، ويمكنك حذفها هناك أيضًا'],
  todo: ['Needs you', 'تحتاج إليك'], g_confirm: ['To confirm', 'بانتظار التأكيد'], g_none: ['Without a time', 'بلا موعد'], g_over: ['Did it take place?', 'هل تمت؟'],
  todo_none: ['Nothing waits for you', 'لا شيء بانتظارك'], todo_none_2: ['New requests show here', 'تظهر هنا الطلبات الجديدة'], more: ['{n} more', 'المزيد: {n}'], no_time: ['No time yet', 'بلا موعد بعد'],
  chat: ['Open the chat', 'فتح المحادثة'], whatsapp: ['WhatsApp', 'واتساب'], call: ['Call', 'اتصال'], directions: ['Directions', 'الاتجاهات'],
  who: ['Which client?', 'أي عميل؟'], find: ['Name or phone', 'الاسم أو الجوال'], find_go: ['Search', 'بحث'], newest: ['Newest clients', 'أحدث العملاء'], more_found: ['{n} more. Add a letter or a digit', 'المزيد: {n}. أضف حرفًا أو رقمًا'],
  no_match: ['No client matches', 'لا يوجد عميل مطابق'], other_client: ['Another client', 'عميل آخر'], has_one: ['Has one already: {when}', 'لديه معاينة: {when}'],
  note_opt: ['Note, if you like', 'ملاحظة (اختياري)'], not_gcal: ['It stands in Bona only, not in Google Calendar: the assistant can still offer this hour to somebody else', 'تُحفظ في بونا فقط وليس في تقويم Google: قد تعرض المساعدة هذه الساعة على شخص آخر'],
  t_new: ['Saved. The client was not told', 'حُفظت. لم يُبلَّغ العميل'], by_hand: ['Press an empty hour for a new viewing. Drag one to move it', 'اضغط ساعة فارغة لمعاينة جديدة. اسحب المعاينة لتغيير موعدها'],
});

const STYLES = `
.vw-h { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; margin-block-end: 12px; } .vw-h h2 { min-inline-size: 0; margin-inline-end: auto; font-variant-numeric: tabular-nums; } .vw-h .icon-btn { border: 1px solid var(--line-2); background: var(--surface); }
.seg, .strip { display: none; }
.cal-wrap { display: grid; grid-template-columns: minmax(0, 1fr) 336px; gap: 24px; align-items: start; } .cal-b { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
.week { --hh: 52px; border: 1px solid var(--line-2); border-radius: var(--r-card); background: var(--surface); overflow: hidden; }
.wh, .wb { display: grid; grid-template-columns: 56px repeat(7, minmax(0, 1fr)); } .wh { border-block-end: 1px solid var(--line-2); }
.wh div { display: flex; align-items: center; gap: 6px; min-block-size: 40px; padding-inline: 8px; color: var(--text-2); font-size: var(--fs-sm); overflow: hidden; white-space: nowrap; } .wh b { color: var(--text); font-size: var(--fs-md); font-variant-numeric: tabular-nums; } .wh .today, .wh .today b { color: var(--accent); }
.hours span { display: block; block-size: var(--hh); padding: 4px 8px; color: var(--muted); font-size: var(--fs-xs); line-height: 1; text-align: end; font-variant-numeric: tabular-nums; }
.wd { position: relative; border-inline-start: 1px solid var(--line); background: repeating-linear-gradient(to bottom, transparent 0 calc(var(--hh) - 1px), var(--line) calc(var(--hh) - 1px) var(--hh)); } .wd.past { background-color: var(--bg); }
.week[data-make] .wd:not(.past) { cursor: copy; }
.nowline { position: absolute; inset-inline: 0; inset-block-start: calc(var(--m) / 60 * var(--hh)); block-size: 2px; background: var(--accent); z-index: 2; pointer-events: none; }
.ev { position: absolute; z-index: 1; inset-block-start: calc(var(--m) / 60 * var(--hh) + 1px); block-size: calc(var(--len) / 60 * var(--hh) - 3px); inset-inline-start: calc(100% * var(--at) / var(--of) + 2px); inline-size: calc(100% / var(--of) - 4px); padding: 4px 7px; border: 1px solid transparent; border-radius: 6px; background: var(--sel); color: var(--sel-t); font-size: var(--fs-sm); line-height: 1.35; overflow: hidden; cursor: pointer; touch-action: manipulation; }
.ev b { display: flex; flex-wrap: wrap; align-items: center; gap: 0 4px; block-size: 1.35em; overflow: hidden; flex: none; font-variant-numeric: tabular-nums; } .ev .w bdi { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: match-parent; } .ev .w { min-inline-size: 0; } .ev:hover { border-color: var(--accent); }
.ev.requested { background: var(--surface); color: var(--text); border: 1px dashed var(--attn); } .ev.done { background: var(--raised); color: var(--text-2); } .ev .i { color: var(--attn); } .ev.done .i { color: inherit; }
.ev.follow { display: flex; gap: 5px; padding-block: 2px; background: var(--surface); color: var(--text-2); border: 1px solid var(--line-2); } .ev.follow.done .w { text-decoration: line-through; }
.ev[aria-current] { outline: 2px solid var(--accent); outline-offset: 1px; } .ev[data-move] { cursor: grab; }
.ev.lifted { opacity: .4; } .dragging, .dragging * { cursor: grabbing !important; user-select: none; }
.slot { position: absolute; z-index: 3; inset-inline: 2px; inset-block-start: calc(var(--m) / 60 * var(--hh) + 1px); block-size: calc(var(--hh) - 3px); padding: 4px 7px; border: 2px solid var(--accent); border-radius: 6px; background: var(--surface); color: var(--sel-t); font-size: var(--fs-sm); font-weight: 500; font-variant-numeric: tabular-nums; pointer-events: none; }
.hint { color: var(--text-2); font-size: var(--fs-sm); } .by-hand { display: none; } @media (hover: hover) and (min-width: 761px) { .by-hand { display: block; } }
.dl { display: none; } .dl > h3 { font-size: var(--fs-lg); font-weight: 500; line-height: 1.35; } .dl .none { color: var(--text-2); padding-block: 4px 12px; }
.vc { position: relative; display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 0 14px; padding: 12px; border: 1px solid var(--line-2); border-radius: var(--r-card); background: var(--surface); }
.vc > .ph { min-block-size: 104px; } .vc.no-ph { grid-template-columns: minmax(0, 1fr); } .in { min-inline-size: 0; } .in .sub { white-space: normal; overflow-wrap: anywhere; }
.vc .t { font-size: var(--fs-lg); font-weight: 500; font-variant-numeric: tabular-nums; } .nm { font-weight: 500; font-size: var(--fs-md); overflow-wrap: anywhere; } .nm:hover { text-decoration: underline; }
.sw { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-sm); font-weight: 500; white-space: nowrap; } .sw.requested, .clash { color: var(--attn); } .sw.confirmed { color: var(--ok); } .sw.done, .sw.cancelled, .sw.open { color: var(--text-2); font-weight: 400; }
.clash { display: flex; gap: 6px; font-size: var(--fs-sm); font-weight: 500; } .clash .i { margin-block-start: 3px; }
.vc .ft { grid-column: 1 / -1; } .ft, .two { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; } .ft { margin-block-start: 12px; } .two { flex: 1 0 100%; } .ft .end { margin-inline-start: auto; } .ft .end[open], .two .when[open] { flex: 1 0 100%; } .ft .icon-btn { border: 1px solid var(--line-2); } .ft .when p { margin-block: 8px 0; } .ft .when p + .btn { margin-block-start: 8px; } .ft .when form { align-items: start; } .ft .when form p { flex: 1 0 100%; margin: 0; } .ft .when label + .btn { align-self: end; }
.btn.danger { color: var(--attn); border-color: var(--attn); }
#one { overflow: hidden; } #one .cover { block-size: 188px; border-radius: 0; } #one .in-b { padding: 16px; } #one > header h2 { font-variant-numeric: tabular-nums; } #one > header .icon-btn { color: var(--text-2); margin-inline-end: -8px; } #one .nm { display: inline-block; margin-block-start: 6px; font-size: var(--fs-lg); } #one .note { margin-block-start: 8px; overflow-wrap: anywhere; } #one .hint { margin-block-start: 4px; }
.grp > h3 { display: flex; justify-content: space-between; gap: 8px; padding: 8px 16px 0; font-size: var(--fs-sm); font-weight: 400; color: var(--text-2); } .grp h3 span { font-variant-numeric: tabular-nums; }
.tr { display: grid; grid-template-columns: 56px minmax(0, 1fr); gap: 0 12px; padding: 12px 16px 16px; } .tr + .tr, .more .tr { border-block-start: 1px solid var(--line); } .tr > .ph { block-size: 56px; } .tr .ft { grid-column: 1 / -1; } .tr .two { flex: none; max-inline-size: 100%; } .tr .two:has([open]) { flex: 1 0 100%; } .tr .btn { padding-inline: 10px; } .tr .end { margin: 0; }
/* a list of them stays calm: the dark button is for the one that is open */
.tr .two > form > .btn.primary, .tr .two > .when > .btn.primary { background: var(--sel); color: var(--sel-t); border-color: transparent; } .grp + .grp { border-block-start: 1px solid var(--line-2); }
.more > summary { display: flex; align-items: center; min-block-size: 44px; padding: 0 16px; color: var(--accent); font-size: var(--fs-sm); font-weight: 500; cursor: pointer; }
#leaving { padding: 12px 16px; border: 1px solid var(--line-2); border-radius: var(--r-card); background: var(--surface); } #leaving li + li { margin-block-start: 12px; } #leaving b { overflow-wrap: anywhere; } #leaving .sub { white-space: normal; } #leaving p { margin-block-start: 4px; } #leaving .btn { margin-block-start: 8px; }
#maker { inline-size: min(440px, calc(100vw - 32px)); max-block-size: 88dvh; padding: 0; border: 0; border-radius: var(--r-card); background: var(--surface); color: var(--text); box-shadow: var(--shadow-2); overflow-y: auto; } #maker::backdrop { background: var(--scrim); } #new { max-inline-size: 440px; margin-block-end: 20px; }
.mk-h { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 12px 8px 4px 20px; } [dir=rtl] .mk-h { padding: 12px 20px 4px 8px; } .mk { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; padding: 8px 20px 20px; } #new-h:focus, #one-h:focus { outline: none; }
.mk form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; } .mk label.f { display: grid; gap: 4px; color: var(--text-2); font-size: var(--fs-sm); } .mk .field { color: var(--text); inline-size: 100%; } .mk .find { display: flex; gap: 8px; } .mk .find .field { flex: 1; }
.picks { margin-inline: -10px; } .picks a { display: flex; align-items: center; gap: 12px; min-block-size: 52px; padding: 6px 10px; border-radius: var(--r-row); } .picks a:hover { background: var(--raised); } .picks .ph { inline-size: 44px; block-size: 36px; flex: none; border-radius: 6px; } .who { display: flex; align-items: center; gap: 12px; } .who > .ph { inline-size: 64px; block-size: 52px; flex: none; }
.kinds { display: flex; gap: 8px; margin: 0; padding: 0; border: 0; } .kinds label { flex: 1; display: flex; align-items: center; justify-content: center; gap: 8px; min-block-size: 44px; border: 1px solid var(--line-2); border-radius: var(--r-ctl); cursor: pointer; font-weight: 500; } .kinds label:has(:checked) { background: var(--sel); color: var(--sel-t); border-color: var(--accent); } .kinds input { accent-color: var(--accent); margin: 0; } .mk .no { color: var(--attn); }
@media (max-width: 1240px) { .cal-wrap { grid-template-columns: minmax(0, 1fr); } .side-c { display: contents; } #one { order: -1; } #leaving { order: -1; }
  @media (min-width: 761px) { #one { display: grid; grid-template-columns: 280px minmax(0, 1fr); } #one > header { grid-column: 1 / -1; } #one .cover { block-size: 100%; min-block-size: 188px; } } }
@media (min-width: 1241px) { .side-c { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; } }
@media (min-width: 761px) { #to-today.inwk { display: none; } }
@media (max-width: 760px) {
  .toast { flex-wrap: wrap; } .toast > span { flex: 1 0 100%; }
  .page-h { margin-block-end: 12px; } .week, .by-hand, #one.dated { display: none; } .vw-h .icon-btn { inline-size: 44px; block-size: 44px; } .vw-h h2 { flex: 1 1 0; font-size: var(--fs-md); text-align: center; }
  .seg { display: grid; grid-template-columns: 1fr 1fr; gap: 2px; flex: 1 0 100%; padding: 2px; border-radius: var(--r-row); background: var(--raised); } .seg a { display: grid; place-items: center; min-block-size: 44px; border-radius: var(--r-ctl); color: var(--text-2); font-size: var(--fs-sm); } .seg a[aria-current] { background: var(--surface); color: var(--sel-t); font-weight: 500; box-shadow: 0 0 0 1px var(--accent); }
  .strip { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 2px; } .strip a { display: grid; justify-items: center; align-content: center; gap: 2px; min-block-size: 68px; border-radius: var(--r-row); color: var(--text-2); font-size: var(--fs-xs); overflow: hidden; }
  .strip b { color: var(--text); font-size: 17px; font-variant-numeric: tabular-nums; line-height: 1.3; } .strip .today b { color: var(--accent); } .strip [aria-current] { background: var(--sel); color: var(--sel-t); } .strip [aria-current] b { color: var(--sel-t); }
  .pips { display: flex; gap: 3px; block-size: 5px; } .pips i { inline-size: 5px; block-size: 5px; border-radius: 50%; background: var(--muted); } .pips .requested { background: var(--attn); } .pips .confirmed { background: var(--ok); }
  .dl.cur { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; } .dl ul { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; } .agenda { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; } .vc .nm, .tr .nm { display: inline-block; padding-block: 9px; margin-block: -7px; }
  .vc { scroll-margin-block-start: calc(var(--top) + 12px); } .vc.on { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); } .two > * { flex: 1 1 auto; } .two .btn { inline-size: 100%; } .ft > .icon-btn { inline-size: 44px; block-size: 44px; } .tr .two { flex: 1 1 auto; }
  .wk .strip { display: none; } .wk .dl { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; } .wk .dl:has(.none) { grid-template-columns: minmax(0, 1fr) auto; align-items: baseline; } .wk .dl .none { padding-block: 0; font-size: var(--fs-sm); } .wk .vc { grid-template-columns: 56px minmax(0, 1fr); } .wk .vc.no-ph { grid-template-columns: minmax(0, 1fr); } .wk .vc > .ph { min-block-size: 56px; } .wk .vc .ft, .wk .vc .extra { display: none; } .wk .vc .open-d::after { content: ''; position: absolute; inset: 0; }
  .here { display: none; } .wk .inweek { display: none; } .grp:not(:has(.tr:not(.here))) { display: none; } .wk .grp:not(:has(.tr:not(.inweek))) { display: none; } #todo:not(:has(.empty)):not(:has(.tr:not(.here))) { display: none; } .wk #todo:not(:has(.empty)):not(:has(.tr:not(.inweek))) { display: none; }
  #maker { inline-size: 100%; max-inline-size: 100%; margin: auto 0 0; border-radius: 20px 20px 0 0; padding-block-end: env(safe-area-inset-bottom); } #maker[open] { animation: up .26s var(--ease); } .mk-h .icon-btn { inline-size: 44px; block-size: 44px; }
}
`;

/** `words` with `{key}` filled in. The values are put in as they are: a name may hold `$&`. */
const fill = (words, values) => words.replace(/\{([a-z]+)\}/g, (all, key) => (Object.hasOwn(values, key) ? String(values[key]) : all));
const isoDay = (ts) => localInput(ts).slice(0, 10);
const minuteOf = (ts) => Math.round((ts - dayStart(ts)) / MIN_MS);
/** The Sunday a day's week begins with. */
const weekOf = (ts) => dayStart(ts) - new Date(dayStart(ts) + RIYADH_MS).getUTCDay() * DAY_MS;
/** `2026-12-24` as that Riyadh day, or null: a day that does not exist is none. */
function dayOf(text) {
  if (!/^20\d\d-\d\d-\d\d$/.test(text ?? '')) return null;
  const ts = Date.parse(`${text}T00:00:00+03:00`);
  return Number.isFinite(ts) && isoDay(ts) === text ? ts : null;
}
const address = (params, hash = '') => { const sp = new URLSearchParams(Object.entries(params).filter(([, v]) => v)); return `${HERE}${sp.size ? `?${sp}` : ''}${hash}`; };
const isBooked = (task) => Boolean(task.details?.booking_id);
/** Its time has passed: the worker closes such a booking within minutes and never reads its event again. */
const isPast = (task, now) => task.calendar === 'done' || (task.due_ts !== null && task.due_ts + VIEWING_MS < now);
const isOpen = (task) => ['open', 'requested', 'confirmed'].includes(task.status);
const whenOf = (c, ts) => (ts ? fullTime(ts, c.now, c.t.lang) : c.t('no_time'));
/** `20–26 December`, `27 December – 2 January 2027`. */
function rangeOf(t, from, now) {
  const to = from + 6 * DAY_MS;
  const [a, b] = [dateShort(from, t.lang), dateShort(to, t.lang)];
  const year = isoDay(to).slice(0, 4);
  const same = isoDay(from).slice(0, 7) === isoDay(to).slice(0, 7);
  return `${same ? `${a.split(' ')[0]}–${b}` : `${a} – ${b}`}${year === isoDay(now).slice(0, 4) ? '' : ` ${year}`}`;
}

/** What this address shows: the chosen day and its week's tasks, the opened viewing, every open viewing. Only what this person may see. */
function read(c) {
  const sp = c.url.searchParams;
  const asked = sp.get('v') ? taskRow(c.db, sp.get('v')) : null;
  const one = asked && asked.kind !== 'handoff' && c.mayRead(asked) ? asked : null;
  const today = dayStart(c.now);
  const day = dayOf(sp.get('day')) ?? (one?.due_ts ? dayStart(one.due_ts) : today);
  const from = weekOf(day);
  // A hand-off is Today's and the client's page's, also when it has a time.
  const tasks = tasksBetween(c.db, from, from + 7 * DAY_MS).filter((x) => x.kind !== 'handoff' && c.mayRead(x));
  const open = openViewingRows(c.db).filter(c.mayRead);
  const booked = [...tasks, ...open, ...(one ? [one] : [])].filter(isBooked);
  const states = c.section('viewings.bookings', () => bookingStates(c.db, booked.map((x) => x.details.booking_id)), new Map());
  // `calendar`: what the booking is. Without a row it counts as booked: the page then asks more, not less.
  for (const x of booked) x.calendar = states.get(x.details.booking_id) ?? 'booked';
  return { day, today, from, one, tasks, open, wide: sp.get('view') === 'week', days: Array.from({ length: 7 }, (_, i) => from + i * DAY_MS) };
}
/** This page with another day or viewing; the phone's Day or Week stays as it was. */
const at = (d, over, hash) => address({ view: d.wide ? 'week' : '', ...over }, hash);

/* ---------------- one task ---------------- */

const STATE = { requested: ['clock', 'to_confirm'], confirmed: ['check', 'confirmed'], done: ['check-check', 'done'], cancelled: ['x', 'cancelled'] };
/** The state in words. An open follow-up has none: that is what a follow-up is. */
const stateOf = (t, task) => (Object.hasOwn(STATE, task.status) ? `<span class="sw ${task.status}">${icon(STATE[task.status][0], 'sm')}${esc(t(STATE[task.status][1]))}</span>` : `<span class="sw open">${esc(t('kind_followup'))}</span>`);
const homeOf = (c, task) => c.homeOf(task.details?.listing_id ?? task.listing_id);
const nameOf = (t, task) => personName(t, task.lead_name, task.lead_phone);
const plainName = (t, task) => String(task.lead_name ?? '').trim() || t('no_name');

/** The other open viewings of the same hour, for who may act on it. */
function clashLine(c, d, task) {
  if (!c.canWrite || task.kind !== 'viewing' || !isOpen(task)) return '';
  const others = d.open.filter((x) => x.task_id !== task.task_id && sameHour(x, task));
  if (!others.length) return '';
  const who = others.map((x) => `${nameOf(c.t, x)} ${clock(x.due_ts)}`).join('، ').replaceAll('، ', c.t.lang === 'ar' ? '، ' : ', ');
  return `<span class="clash">${icon('circle-alert', 'sm')}<span>${fill(esc(c.t('same_hour')), { who })}</span></span>`;
}

const gcalDay = (ts) => { const [y, m, d] = isoDay(ts).split('-').map(Number); return `https://calendar.google.com/calendar/r/day/${y}/${m}/${d}`; };
const taskAction = (leadId) => `/v1/admin/leads/${encodeURIComponent(leadId)}/task`;
const panel = (words, body, cls = '', own = '') => `<details class="when${own}"><summary class="btn${cls}">${words}</summary>${body}</details>`;

/** The ways to a client: their chat (or WhatsApp itself), a call, and the way to the home when its place is exact. */
function ways(c, task) {
  const { t } = c;
  const lead = c.lead(task.lead_id);
  if (!lead) return '';
  const link = (href, name, words, out = false) => `<a class="icon-btn" href="${esc(href)}"${out ? ' rel="noreferrer"' : ''} aria-label="${esc(t(words))}">${icon(name)}</a>`;
  const tel = telHref(lead.phone_e164);
  const home = homeOf(c, task);
  const chat = c.inbox && lead.inbox_state === 'in' ? link(c.href('chat', lead.lead_id), 'message-circle', 'chat') : tel ? link(waHref(lead.phone_e164), 'message-circle', 'whatsapp', true) : '';
  return chat + (tel ? link(tel, 'phone', 'call') : '') + (task.kind === 'viewing' && isOpen(task) && home && pinOf(home) === 'exact' ? link(`https://maps.google.com/?q=${Number(home.map.lat)},${Number(home.map.lng)}`, 'map-pin', 'directions', true) : '');
}

/** Where a person goes to tell the client: their chat when there is one here. */
const tellAt = (c, task) => (c.inbox && c.lead(task.lead_id)?.inbox_state === 'in' ? [c.href('chat', task.lead_id), c.t('chat')] : [c.href('client', task.lead_id), c.t('open_client')]);

/** Every change this task can have now, as the old route takes it, with `mid` before Cancel, which stands apart. Staff get only `mid`. */
function buttons(c, task, mid = '') {
  if (!c.canWrite) return mid;
  const { t, now } = c;
  const viewing = task.kind === 'viewing';
  const booked = isBooked(task);
  const seen = String(task.updated);
  const post = (status, done, body, over = {}) => postForm({ action: taskAction(task.lead_id), fields: { task_id: task.task_id, status, seen }, done: t(done), undo: { status: task.status, seen: '' }, ...over, body });
  const press = (words, cls = '', name = '') => `<button class="btn${cls}" type="submit">${name ? icon(name) : ''}${esc(t(words))}</button>`;
  // Cancelled while Google still had it: its event is gone or on its way out, so it cannot come back.
  if (!isOpen(task)) return (task.status === 'cancelled' && booked && task.calendar !== 'done' ? '' : post(!viewing ? 'open' : booked ? 'confirmed' : 'requested', 't_again', press('again'))) + mid;

  const inCalendar = booked && task.calendar !== 'done';
  const over = task.due_ts !== null && task.due_ts < now;
  const first = !viewing || over ? post('done', 't_done', press('done', ' primary', 'check'))
    : task.status === 'requested' && task.due_ts ? post('confirmed', 't_confirmed', press('confirm', ' primary', 'check'), { next: tellAt(c, task) }) : '';
  const time = booked && isPast(task, now)
    ? panel(`${icon('clock')}${esc(t('change_time'))}`, `<p class="hint">${esc(t('over_booked'))}</p><a class="btn" href="${esc(address({ new: 'viewing', lead: task.lead_id }))}" data-new>${icon('plus')}${esc(t('new_viewing'))}</a>`)
    : booked ? panel(`${icon('clock')}${esc(t('change_time'))}`, `<p class="hint">${esc(t('by_calendar'))}. ${esc(t('move_there'))}</p><a class="btn" href="${esc(gcalDay(task.due_ts ?? now))}" rel="noreferrer">${esc(t('open_gcal'))}</a>`)
    : panel(`${icon('clock')}${esc(t(task.due_ts ? 'change_time' : 'set_time'))}`, post(viewing ? 'requested' : 'open', viewing ? 't_moved' : 't_time',
      `<label>${esc(t('day_time'))}<input class="field" type="datetime-local" name="due_at" value="${esc(task.due_ts ? localInput(task.due_ts) : '')}" min="${esc(localInput(dayStart(now)))}" required></label>${press('save', ' primary')}${viewing ? '<p class="clash" data-clash hidden></p>' : ''}`,
      { undo: task.due_ts ? { status: task.status, due_at: localInput(task.due_ts), seen: '' } : null }), task.due_ts ? '' : ' primary');
  const stop = panel(esc(t('cancel')), post('cancelled', 't_cancelled', `<p class="hint">${esc(t(inCalendar ? 'ask_booked' : 'ask_plain'))}</p>${press('cancel_go', ' danger')}`,
    { undo: inCalendar ? null : { status: task.status, seen: '' }, next: viewing ? tellAt(c, task) : null }), '', ' end');
  return `<div class="two">${first}${time}</div>${mid}${stop}`;
}

/** What stands under the name: the home, or what the follow-up is about. */
const aboutOf = (c, task) => {
  if (task.kind !== 'viewing') return `<span class="sub" dir="auto">${esc(wordsOf(c.t, task))}</span>`;
  const home = homeOf(c, task);
  return home ? `<span class="sub" dir="auto">${esc(homeTitle(home, c.t.lang))}</span>` : '';
};
const calendarLine = (t, task, now) => (task.kind === 'viewing' && isBooked(task) && isOpen(task) && !isPast(task, now) ? `<span class="hint">${esc(t('by_calendar'))}</span>` : '');
const noteOf = (task) => (task.kind === 'viewing' && task.details?.note ? `<span class="sub" dir="auto">${esc(task.details.note)}</span>` : '');

/** A card of the phone's list. */
function card(c, d, task) {
  const { t } = c;
  const viewing = task.kind === 'viewing';
  return `<li class="vc${viewing ? '' : ' no-ph'}${d.one?.task_id === task.task_id ? ' on' : ''}" id="a-${esc(task.task_id)}">${viewing ? homePhoto(t, homeOf(c, task)) : ''}<div class="in"><div class="row1"><a class="open-d" href="${esc(address({ day: isoDay(task.due_ts), v: task.task_id }, `#a-${task.task_id}`))}" data-here><time class="t">${clock(task.due_ts)}</time></a>${stateOf(t, task)}</div>
<a class="nm" href="${esc(c.href('client', task.lead_id))}">${nameOf(t, task)}</a>${aboutOf(c, task)}<div class="extra">${noteOf(task)}${calendarLine(t, task, c.now)}</div>${clashLine(c, d, task)}</div><div class="ft">${buttons(c, task, ways(c, task))}</div></li>`;
}

/* ---------------- the week ---------------- */

/** Which tasks of a day stand side by side: `{ task, m, len, at, of }`, minutes from midnight. */
function placed(tasks) {
  const all = tasks.map((task) => { const m = minuteOf(task.due_ts); return { task, m, len: Math.min(task.kind === 'viewing' ? 60 : 28, 1440 - m) }; });
  let group = [];
  let end = 0;
  const close = () => { const of = Math.max(...group.map((x) => x.at)) + 1; for (const x of group) x.of = of; group = []; };
  for (const x of all) {
    if (group.length && x.m >= end) close();
    const taken = new Set(group.filter((y) => y.m + y.len > x.m).map((y) => y.at));
    x.at = 0;
    while (taken.has(x.at)) x.at += 1;
    end = group.length ? Math.max(end, x.m + x.len) : x.m + x.len;
    group.push(x);
  }
  if (group.length) close();
  return all;
}

const wordOfState = (t, task) => (Object.hasOwn(STATE, task.status) ? t(STATE[task.status][1]) : t('kind_followup'));

function weekGrid(c, d) {
  const { t, now } = c;
  const byDay = d.days.map((ts) => placed(d.tasks.filter((x) => dayStart(x.due_ts) === ts)));
  const all = byDay.flat();
  const h0 = Math.min(FIRST_HOUR, ...all.map((x) => Math.floor(x.m / 60)));
  const h1 = Math.max(LAST_HOUR, ...all.map((x) => Math.ceil((x.m + x.len) / 60)));
  const event = ({ task, m, len, at: col, of }) => {
    const viewing = task.kind === 'viewing';
    const words = viewing ? nameOf(t, task) : `<bdi>${esc(wordsOf(t, task))}</bdi>`;
    const said = `${clock(task.due_ts)} ${viewing ? plainName(t, task) : wordsOf(t, task)}, ${wordOfState(t, task)}`;
    const mark = viewing && clashLine(c, d, task) ? icon('circle-alert', 'sm') : task.status === 'done' ? icon('check', 'sm') : '';
    const move = c.canWrite && viewing && isOpen(task) && !isBooked(task) ? ' data-move' : '';
    return `<a class="ev ${viewing ? esc(task.status) : `follow${task.status === 'done' ? ' done' : ''}`}" id="ev-${esc(task.task_id)}" href="${esc(address({ day: isoDay(task.due_ts), v: task.task_id }))}" data-here title="${esc(said)}" data-task="${esc(task.task_id)}"${move}${d.one?.task_id === task.task_id ? ' aria-current="true"' : ''} style="--m:${m - h0 * 60};--len:${len};--at:${col};--of:${of}"><b>${clock(task.due_ts)}${mark}</b><span class="w">${words}</span><span class="vh"> ${esc(wordOfState(t, task))}</span></a>`;
  };
  const head = d.days.map((ts) => `<div${ts === d.today ? ' class="today" aria-current="date"' : ''}><span>${esc(weekday(ts, t.lang))}</span> <b>${Number(isoDay(ts).slice(8))}</b></div>`).join('');
  const hours = Array.from({ length: h1 - h0 }, (_, i) => `<span>${String(h0 + i).padStart(2, '0')}:00</span>`).join('');
  const cols = byDay.map((list, i) => `<div class="wd${d.days[i] < d.today ? ' past' : ''}" data-col="${isoDay(d.days[i])}">${d.days[i] === d.today && minuteOf(now) >= h0 * 60 && minuteOf(now) < h1 * 60 ? `<div class="nowline" style="--m:${minuteOf(now) - h0 * 60}"></div>` : ''}${list.map(event).join('')}</div>`).join('');
  return `<section class="week" id="week" aria-label="${esc(t('v_week'))}" data-from="${h0}" data-to="${h1}" data-now="${localInput(now)}"${c.canWrite ? ' data-make' : ''}><div class="wh"><span></span>${head}</div><div class="wb"><div class="hours" aria-hidden="true">${hours}</div>${cols}</div></section>${c.canWrite ? `<p class="hint by-hand">${esc(t('by_hand'))}</p>` : ''}`;
}

/** The phone's seven days: one tap changes the day, in place when the script runs. */
function strip(c, d) {
  const { t } = c;
  const one = (ts) => {
    const list = d.tasks.filter((x) => dayStart(x.due_ts) === ts);
    return `<a href="${esc(address({ day: isoDay(ts) }))}" data-pick="${isoDay(ts)}"${ts === d.today ? ' class="today"' : ''}${ts === d.day ? ' aria-current="true"' : ''}><span>${esc(weekday(ts, t.lang))}</span><b>${Number(isoDay(ts).slice(8))}</b><span class="pips" aria-hidden="true">${list.slice(0, 4).map((x) => `<i class="${x.kind === 'viewing' ? esc(x.status) : 'follow'}"></i>`).join('')}</span>${list.length ? `<span class="vh"> ${esc(fill(t('n_planned'), { n: list.length }))}</span>` : ''}</a>`;
  };
  return `<nav class="strip" id="strip" aria-label="${esc(t('pick_day'))}">${d.days.map(one).join('')}</nav>`;
}

function agenda(c, d) {
  const { t } = c;
  return `<div class="agenda">${d.days.map((ts) => {
    const list = d.tasks.filter((x) => dayStart(x.due_ts) === ts);
    return `<section class="dl${ts === d.day ? ' cur' : ''}" id="d-${isoDay(ts)}" data-day="${isoDay(ts)}"><h3>${esc(dateLong(ts, t.lang))}</h3>${list.length ? `<ul>${list.map((x) => card(c, d, x)).join('')}</ul>` : `<p class="none">${esc(t('nothing_day'))}</p>`}</section>`;
  }).join('')}</div>`;
}

function head(c, d) {
  const { t, now } = c;
  const step = (days, rel, name, words) => `<a class="icon-btn" rel="${rel}" href="${esc(at(d, { day: isoDay(d.day + days * DAY_MS) }))}" data-here data-step="${days}" aria-label="${esc(t(words))}">${icon(name, 'dir')}</a>`;
  const seg = (words, view, on) => `<a data-step="0" href="${esc(address({ day: isoDay(d.day), view }))}" data-here${on ? ' aria-current="true"' : ''}>${esc(t(words))}</a>`;
  return `<div class="vw-h" id="when">${step(-7, 'prev', 'chevron-left', 'prev')}<h2>${esc(rangeOf(t, d.from, now))}</h2>${step(7, 'next', 'chevron-right', 'next')}${
    `<a class="btn${weekOf(d.today) === d.from ? ' inwk' : ''}" id="to-today" href="${esc(at(d, {}))}" data-here data-today="${isoDay(d.today)}"${d.day === d.today ? ' hidden' : ''}>${esc(t('today'))}</a>`}<div class="seg" role="group" aria-label="${esc(t('show_as'))}">${seg('v_day', '', !d.wide)}${seg('v_week', 'week', d.wide)}</div></div>`;
}

/* ---------------- beside the week ---------------- */

function opened(c, d) {
  const task = d.one;
  if (!task) return '';
  const { t } = c;
  const home = homeOf(c, task);
  const viewing = task.kind === 'viewing';
  const price = viewing && home?.price ? formatPrice(home.price, t.lang) : '';
  return `<section class="box${task.due_ts && isOpen(task) ? ' dated' : ''}" id="one" data-task="${esc(task.task_id)}"><header><h2 id="one-h" tabindex="-1">${esc(whenOf(c, task.due_ts))}</h2><a class="icon-btn" href="${esc(at(d, { day: isoDay(d.day) }))}" data-here aria-label="${esc(t('close'))}">${icon('x')}</a></header>${viewing ? homePhoto(t, home, { large: true, className: 'cover' }) : ''}<div class="in-b">${stateOf(t, task)}
<div class="in"><a class="nm" href="${esc(c.href('client', task.lead_id))}">${nameOf(t, task)}</a>${aboutOf(c, task)}${price ? `<span class="sub"><bdi>${esc(price)}</bdi></span>` : ''}</div>${viewing && task.details?.note ? `<p class="note" dir="auto">${esc(task.details.note)}</p>` : ''}${clashLine(c, d, task)}${
    calendarLine(t, task, c.now)}${task.status === 'cancelled' && task.calendar === 'cancelled' ? `<p class="hint">${esc(t('gone_event'))}</p>` : ''}<div class="ft">${buttons(c, task, ways(c, task))}</div></div></section>`;
}

/** One line of the lists beside the week. `here`, `inweek`: the phone's list above shows it already. */
function todoLine(c, d, task) {
  const { t } = c;
  const marks = task.due_ts ? `${dayStart(task.due_ts) === d.day ? ' here' : ''}${weekOf(task.due_ts) === d.from ? ' inweek' : ''}` : '';
  const when = whenOf(c, task.due_ts);
  const time = task.due_ts ? `<a href="${esc(address({ day: isoDay(task.due_ts), v: task.task_id }, `#a-${task.task_id}`))}" data-here>${esc(when)}</a>` : '';
  return `<li class="tr${marks}"${task.due_ts ? ` data-on="${isoDay(task.due_ts)}"` : ''}>${homePhoto(t, homeOf(c, task))}<div class="in"><a class="nm" href="${esc(c.href('client', task.lead_id))}">${nameOf(t, task)}</a>${time ? `<span class="sub">${time}</span>` : ''}${aboutOf(c, task)}${noteOf(task)}${clashLine(c, d, task)}</div>${c.canWrite ? `<div class="ft">${buttons(c, task)}</div>` : ''}</li>`;
}

function todo(c, d) {
  const { t, now } = c;
  const group = (id, words, list) => {
    if (!list.length) return '';
    const lines = (rows) => rows.map((x) => todoLine(c, d, x)).join('');
    const rest = list.slice(LINES);
    return `<section class="grp" id="t-${id}"><h3>${esc(t(words))} <span>${list.length}</span></h3><ul>${lines(list.slice(0, LINES))}</ul>${rest.length ? `<details class="more" id="more-${id}"><summary>${esc(fill(t('more'), { n: rest.length }))}</summary><ul>${lines(rest)}</ul></details>` : ''}</section>`;
  };
  const body = group('confirm', 'g_confirm', d.open.filter((x) => x.due_ts >= now && x.due_ts !== null && x.status === 'requested')) + group('none', 'g_none', d.open.filter((x) => x.due_ts === null))
    // The latest first: what was yesterday is still known today.
    + group('over', 'g_over', d.open.filter((x) => x.due_ts !== null && x.due_ts < now).reverse());
  return box({ id: 'todo', title: t('todo'), body: body || empty('calendar-check', t('todo_none'), t('todo_none_2')) });
}

function leaving(c) {
  const { t, now } = c;
  const list = leavingCalendar(c.db).filter(c.mayRead);
  if (!list.length) return '';
  return `<section id="leaving" role="status"><ul>${list.map((x) => { const late = now - x.updated > LEAVING_MS;
    return `<li><b>${nameOf(t, x)}</b><span class="sub">${esc(whenOf(c, x.due_ts))}</span><p class="${late ? 'clash' : 'hint'}">${esc(t(late ? 'leaving_late' : 'leaving'))}</p>${late && x.due_ts ? `<a class="btn" href="${esc(gcalDay(x.due_ts))}" rel="noreferrer">${esc(t('open_gcal'))}</a>` : ''}</li>`; }).join('')}</ul></section>`;
}

/* ---------------- a new one ---------------- */

/** The panel for a new viewing or follow-up: first the client, then the day. The script shows the same HTML in a dialog. */
function maker(c, d) {
  const { t } = c;
  const sp = c.url.searchParams;
  const kind = sp.get('new');
  if (!c.canWrite || !['viewing', 'followup'].includes(kind)) return '';
  const when = /^20\d\d-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d$/.test(sp.get('at') ?? '') && dayOf(sp.get('at').slice(0, 10)) !== null ? sp.get('at') : '';
  const keep = { day: sp.get('day') ? isoDay(d.day) : '', view: d.wide ? 'week' : '' };
  const to = (over) => address({ ...keep, new: kind, at: when, ...over });
  const lead = c.lead(sp.get('lead'));
  const top = `<div class="mk-h"><h2 id="new-h" tabindex="-1">${esc(t(kind === 'viewing' ? 'new_viewing' : 'new_followup'))}</h2><a class="icon-btn" href="${esc(address(keep))}" data-close aria-label="${esc(t('close'))}">${icon('x')}</a></div>`;
  if (!lead) {
    const q = String(sp.get('q') ?? '').trim().slice(0, 100);
    const newest = q ? null : c.leadList();
    const { total, rows } = q ? c.findClients(q, PICKS) : { total: newest.listTotal, rows: newest.leads.slice(0, PICKS) };
    const line = (l) => { const home = c.homeOf(l.listing_id); return `<li><a href="${esc(to({ lead: l.lead_id }))}" data-new>${avatar(l.name)}<span class="grow"><b>${personName(t, l.name, l.phone_e164)}</b>${home ? `<span class="sub" dir="auto">${esc(homeTitle(home, t.lang))}</span>` : ''}</span>${icon('chevron-right', 'dir')}</a></li>`; };
    const hidden = Object.entries({ ...keep, new: kind, at: when }).filter(([, v]) => v).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('');
    const rest = total - rows.length;
    return `<section class="box" id="new">${top}<div class="mk"><form class="find" role="search" method="get" action="${HERE}">${hidden}<input class="field" id="new-q" type="search" name="q" value="${esc(q)}" maxlength="100" dir="auto" autocomplete="off" aria-label="${esc(t('find'))}" placeholder="${esc(t('find'))}"><button class="btn" type="submit">${icon('search')}${esc(t('find_go'))}</button></form>
<div id="new-found" aria-live="polite">${rows.length ? `<p class="hint">${esc(t(q ? 'who' : 'newest'))}</p><ul class="picks">${rows.map(line).join('')}</ul>${rest > 0 ? `<p class="hint">${esc(fill(t('more_found'), { n: rest }))}</p>` : ''}` : empty('users', t('no_match'))}</div></div></section>`;
  }
  const home = c.homeOf(lead.listing_id);
  const has = d.open.find((x) => x.lead_id === lead.lead_id);
  const radio = (k) => `<label><input type="radio" name="kind" value="${k}"${k === kind ? ' checked' : ''}>${esc(t(`kind_${k}`))}</label>`;
  return `<section class="box" id="new">${top}<div class="mk"><div class="who">${homePhoto(t, home)}<div class="grow"><b>${personName(t, lead.name, lead.phone_e164)}</b>${home ? `<span class="sub" dir="auto">${esc(homeTitle(home, t.lang))}</span>` : ''}</div><a class="btn" href="${esc(to({}))}" data-new>${esc(t('other_client'))}</a></div>${
    has ? `<p class="clash">${icon('circle-alert', 'sm')}<span>${esc(fill(t('has_one'), { when: whenOf(c, has.due_ts) }))}</span></p>` : ''}
<form method="post" action="${esc(taskAction(lead.lead_id))}" data-make data-done="${esc(t('t_new'))}" data-undo-words="${esc(t('undo'))}" data-undone="${esc(t('undone'))}" data-sign-in="${esc(t('signed_out'))}" data-chat="${esc(tellAt(c, lead)[0])}" data-chat-words="${esc(tellAt(c, lead)[1])}"><input type="hidden" name="_dash" value="1"><fieldset class="kinds"><legend class="vh">${esc(t('kind'))}</legend>${radio('viewing')}${radio('followup')}</fieldset>
<label class="f">${esc(t('day_time'))}<input class="field" id="new-at" type="datetime-local" name="due_at" value="${esc(when)}" min="${esc(localInput(d.today))}" required></label><p class="clash" data-clash hidden></p><label class="f">${esc(t('note_opt'))}<textarea class="field" name="note" maxlength="500" rows="2" dir="auto"></textarea></label>
<p class="hint">${esc(t('not_gcal'))}</p><p class="no" data-no role="alert" hidden></p><button class="btn primary" type="submit">${esc(t('save'))}</button></form></div></section>`;
}

export const viewingsPage = {
  texts: { ...TODAY_TEXTS, ...VIEWING_TEXTS },
  styles: STYLES,
  script: '/dashboard/day-viewings.js',
  render(c) {
    const { t } = c;
    const d = read(c);
    const failed = (id, title) => box({ id, title, body: empty('circle-alert', t('part_failed'), t('part_failed_2')) });
    const part = (name, fn, fallback = '') => c.section(`viewings.${name}`, () => fn(c, d), fallback);
    // What the script tells who picks an hour that is taken: every open viewing that is still to come.
    const taken = c.canWrite ? ` data-taken="${esc(JSON.stringify(d.open.filter((x) => x.due_ts >= c.now).map((x) => [localInput(x.due_ts), plainName(t, x), x.task_id])))}" data-taken-words="${esc(t('same_hour'))}"` : '';
    const add = c.canWrite ? `<a class="btn primary" id="add" href="${esc(address({ new: 'viewing' }))}" data-new>${icon('plus')}${esc(t('new_viewing'))}</a>` : '';
    return {
      title: t('viewings'),
      top: `<div class="page-h"><h1>${esc(t('viewings'))}</h1>${add}</div>${part('new', maker)}${c.canWrite ? '<dialog id="maker" aria-labelledby="new-h"></dialog>' : ''}`,
      body: `<div class="cal-wrap${d.wide ? ' wk' : ''}" id="cal" data-here="${esc(c.url.search)}"${taken}><div class="cal-b">${head(c, d)}${part('week', weekGrid, failed('week', t('v_week')))}${strip(c, d)}${part('days', agenda, failed('days', t('viewings')))}</div>
<div class="side-c">${part('leaving', leaving)}${part('one', opened)}${part('todo', todo, failed('todo', t('todo')))}</div></div>`,
    };
  },
};
