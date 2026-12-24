/**
 * Today, the first page: the day as one line (viewings and follow-ups in time order, with the time now between them), who waits for
 * us, and the open tasks that are late or have no time. Everything here is read; a change goes to `POST /v1/admin/leads/:id/task`,
 * the old page's own route, which only an owner may use, so staff see the same day without the buttons.
 */
import { box, avatar, personName, homePhoto, homeTitle, postForm, empty, esc, icon } from '../parts.mjs';
import { clock, dateLong, dateShort, dayStart, localInput, waitText, DAY_MS } from '../texts.mjs';
import { collectNeeds } from '../needs.mjs';
import { tasksBetween, looseTasks, openViewings } from '../../../lead-tasks.mjs';

export const TODAY_TEXTS = Object.freeze({
  your_day: ['Your day', 'يومك'], now: ['Now', 'الآن'], waiting: ['Waiting for you', 'بانتظارك'], open_tasks: ['Open tasks', 'مهام مفتوحة'],
  see_inbox: ['Inbox', 'المحادثات'], all_tasks: ['All tasks', 'كل المهام'],
  to_confirm: ['To confirm', 'بانتظار التأكيد'], confirmed: ['Confirmed', 'مؤكدة'], done: ['Done', 'تمت'],
  confirm: ['Confirm', 'تأكيد'], change_time: ['Change time', 'تغيير الموعد'], set_time: ['Set a time', 'تحديد موعد'], save: ['Save', 'حفظ'],
  day_time: ['Day and time in Riyadh', 'اليوم والوقت بتوقيت الرياض'],
  by_calendar: ['Google Calendar decides the time', 'الموعد من تقويم Google'],
  t_confirmed: ['Confirmed. The client was not told', 'تم التأكيد. لم يُبلَّغ العميل'], t_moved: ['New time saved. It is to confirm again', 'حُفظ الموعد الجديد. يحتاج إلى تأكيد من جديد'],
  t_done: ['Marked as done', 'حُددت كمنجزة'], t_open: ['Open again', 'أُعيد فتحها'], open_client: ['Open the client', 'فتح ملف العميل'],
  mark_done: ['Mark as done', 'تحديد كمنجزة'],
  k_handoff: ['Asked for a person', 'طلب التحدث مع الفريق'], k_followup: ['Follow-up', 'متابعة'], k_viewing: ['Viewing without a time', 'معاينة بلا موعد'], k_viewing_late: ['Viewing', 'معاينة'],
  late: ['Late, {day}', 'متأخرة، {day}'], outside: ['Needs a home from outside our listings', 'يحتاج إلى عقار من خارج قائمتنا'],
  visit_at: ['Visit at', 'معاينة الساعة'], missed_call: ['Missed call', 'مكالمة فائتة'], new_lead: ['New, no reply yet', 'جديد، لم يصله رد'],
  m_image: ['Photo', 'صورة'], m_video: ['Video', 'مقطع فيديو'], m_audio: ['Voice message', 'رسالة صوتية'], m_file: ['File', 'ملف'],
  nobody: ['Nobody is waiting', 'لا أحد بانتظارك'], nobody_2: ['Every message and call has an answer', 'تم الرد على كل الرسائل والمكالمات'],
  no_day: ['Nothing is planned for today', 'لا شيء مجدول اليوم'], no_day_2: ['Viewings and follow-ups with a time show here', 'تظهر هنا المعاينات والمتابعات التي لها موعد'],
  older: ['{n} waiting longer than a week', 'منذ أكثر من أسبوع: {n}'], more: ['{n} more', 'المزيد: {n}'],
  face_id: ['Use Face ID or fingerprint next time?', 'استخدام Face ID أو البصمة في المرة القادمة؟'],
  face_id_2: ['Sign in on this device with one touch instead of a WhatsApp code.', 'سجّل الدخول من هذا الجهاز بلمسة واحدة بدلًا من رمز واتساب.'],
  face_yes: ['Yes, set it up', 'نعم، فعّلها'], face_no: ['Not now', 'ليس الآن'],
});

/** Lines a box shows before it says how many more there are. */
const WAIT_LINES = 8;
const TASK_LINES = 6;

const STYLES = `
.home { display: grid; grid-template-columns: minmax(0, 1fr) 400px; gap: 24px; align-items: start; }
.home .col-b { display: grid; grid-template-columns: minmax(0, 1fr); gap: 24px; }
.day { padding: 4px 20px 20px 0; } [dir=rtl] .day { padding: 4px 0 20px 20px; }
.day > li { position: relative; display: grid; grid-template-columns: 72px 25px minmax(0, 1fr); }
.day .t { padding-block-start: 14px; text-align: end; font-variant-numeric: tabular-nums; font-weight: 500; }
.day .ln { position: relative; }
.day .ln::before { content: ''; position: absolute; inset-block: 0; inset-inline-start: 12px; inline-size: 1px; background: var(--line-2); }
.day .ln::after { content: ''; position: absolute; inset-block-start: 20px; inset-inline-start: 8px; inline-size: 9px; block-size: 9px; border-radius: 50%; background: var(--surface); border: 2px solid var(--accent); }
.day .past .ln::before, .day .nowli .ln::before { background: var(--accent); }
.day .past .ln::after { background: var(--accent); }
.day .ask .ln::after { border-color: var(--attn); background: var(--surface); }
.day .nowli { align-items: center; min-block-size: 28px; color: var(--accent); font-weight: 500; font-size: var(--fs-sm); }
.day .nowli .t { padding: 0; } .day .nowli .ln { align-self: stretch; } .day .nowli .ln::after { content: none; }
.day .nowli .rule { block-size: 2px; background: var(--accent); margin-inline-start: -12px; }
.day .what { padding-block: 8px; padding-inline-start: 12px; min-inline-size: 0; }
.vis { display: grid; grid-template-columns: 116px minmax(0, 1fr); grid-template-rows: 1fr auto; column-gap: 16px; padding: 10px; border: 1px solid var(--line-2); border-radius: var(--r-card); background: var(--surface); }
.vis > .ph { min-block-size: 92px; grid-row: 1 / -1; } .vis > .acts { grid-column: 2; }
.vis .in { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; align-content: center; }
.vis .nm { font-weight: 500; font-size: var(--fs-md); } .vis .nm:hover, .tsk a:hover b { text-decoration: underline; }
.st { display: flex; flex-wrap: wrap; gap: 4px 14px; color: var(--text-2); font-size: var(--fs-sm); }
.st > span { display: inline-flex; align-items: center; gap: 4px; } .st .requested { color: var(--attn); } .st .confirmed { color: var(--ok); }
.acts { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; margin-block-start: 8px; }
.when { min-inline-size: 0; } .when > summary { list-style: none; } .when > summary::-webkit-details-marker { display: none; }
.when[open] { flex-basis: 100%; } .when form { display: flex; flex-wrap: wrap; align-items: end; gap: 8px; margin-block-start: 8px; }
.when label { display: grid; gap: 4px; flex: 1 1 200px; min-inline-size: 0; color: var(--text-2); font-size: var(--fs-sm); } .when .field { inline-size: 100%; color: var(--text); }
.tsk { display: flex; align-items: center; gap: 12px; min-block-size: 40px; } .tsk b { display: block; overflow-wrap: anywhere; }
.ck { position: relative; display: grid; place-items: center; inline-size: 20px; block-size: 20px; border: 1.5px solid var(--muted); border-radius: 6px; flex: none; color: #ffffff; }
.ck::after { content: ''; position: absolute; inset: -12px; } .ck .i { inline-size: 14px; block-size: 14px; opacity: 0; }
.ck[aria-checked=true] { background: var(--accent); border-color: var(--accent); } .ck[aria-checked=true] .i { opacity: 1; }
.tsk.done b { color: var(--muted); text-decoration: line-through; }
.wait-l { padding: 0 8px 8px; } .wait-l a { display: flex; align-items: center; gap: 12px; padding: 10px 8px; border-radius: var(--r-row); } .wait-l a:hover { background: var(--raised); }
.wait-l time { color: var(--attn); font-weight: 500; font-size: var(--fs-sm); }
.tag { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-sm); font-weight: 500; }
.rest { padding: 0 16px 14px; color: var(--text-2); font-size: var(--fs-sm); } .rest a { color: var(--accent); font-weight: 500; }
.open-l { padding: 0 16px 8px; } .open-l > li { padding-block: 10px; border-block-start: 1px solid var(--line); } .open-l > li:first-child { border: 0; padding-block-start: 0; }
.sub.late { color: var(--attn); }
.offer { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; padding: 14px 16px; margin-block-end: 20px; border: 1px solid var(--line-2); border-radius: var(--r-card); background: var(--surface); } .offer p { flex: 1 1 280px; } .offer .sub { white-space: normal; }
@media (max-width: 1240px) { .home { grid-template-columns: minmax(0, 1fr); } .home .col-b { display: contents; } #waiting { order: -1; } }
@media (max-width: 760px) {
  .day { padding-inline: 0; } [dir=rtl] .day { padding-inline: 0; }
  .day > li { grid-template-columns: 50px 25px minmax(0, 1fr); } .day .what { padding-inline-start: 8px; }
  #day { border: 0; background: none; } #day > header { padding: 0; }
  .vis { grid-template-columns: 76px minmax(0, 1fr); column-gap: 12px; } .vis > .ph { min-block-size: 76px; grid-row: 1; }
  .vis .nm { padding-block: 10px 4px; margin-block-start: -6px; }
  .vis > .acts { grid-column: 1 / -1; margin-block-start: 10px; } .vis .acts > * { flex: 1 1 0; } .vis .acts > .when[open] { flex-basis: 100%; } .vis .acts .btn { inline-size: 100%; }
  .rest a { display: inline-block; padding-block: 12px; } .rest { padding-block-end: 4px; }
}
`;

/** What a task is about: the note somebody wrote, else its reason, else its kind. */
const wordsOf = (t, task) => {
  const kind = { handoff: 'k_handoff', followup: 'k_followup', viewing: task.due_ts ? 'k_viewing_late' : 'k_viewing' }[task.kind] ?? 'k_followup';
  // The assistant gives a code as its reason (`send_failed`, `needs_human`): that is for us, not for the page.
  const reason = task.kind === 'viewing' || /^[a-z_]+$/.test(task.reason ?? '') ? '' : task.reason;
  return task.details?.note || reason || t(kind);
};
const taskAction = (task) => `/v1/admin/leads/${encodeURIComponent(task.lead_id)}/task`;

/** The follow-up's box: a real button that posts; a plain mark for who may not change it. */
function check(t, task, canWrite, words) {
  const done = task.status === 'done';
  if (!canWrite) return `<span class="ck" role="checkbox" aria-disabled="true" aria-checked="${done}" aria-label="${esc(words)}">${icon('check')}</span>`;
  return postForm({ action: taskAction(task), fields: { task_id: task.task_id, status: done ? 'open' : 'done' }, done: t(done ? 't_open' : 't_done'), undo: { status: done ? 'done' : 'open' },
    body: `<button class="ck" type="submit" role="checkbox" aria-checked="${done}" aria-label="${esc(`${t('mark_done')}: ${words}`)}">${icon('check')}</button>` });
}

/** The form that gives a viewing request another time. A moved viewing is to confirm again. */
function timeForm(t, task, now, words) {
  return `<details class="when"><summary class="btn">${icon('clock')}${esc(t(words))}</summary>${postForm({
    action: taskAction(task), fields: { task_id: task.task_id, status: 'requested' }, done: t('t_moved'),
    body: `<label>${esc(t('day_time'))}<input class="field" type="datetime-local" name="due_at" value="${esc(task.due_ts ? localInput(task.due_ts) : '')}" min="${esc(localInput(dayStart(now)))}" required></label><button class="btn primary" type="submit">${esc(t('save'))}</button>`,
  })}</details>`;
}

/** Closes a viewing that is over. Nothing does that by itself, a booked one included; its calendar event stays as it is. */
const doneForm = (t, task, primary = false) => postForm({ action: taskAction(task), fields: { task_id: task.task_id, status: 'done' }, done: t('t_done'), undo: { status: task.status },
  body: `<button class="btn${primary ? ' primary' : ''}" type="submit">${icon('check')}${esc(t('done'))}</button>` });

function viewingLine(c, task) {
  const { t, now, canWrite } = c;
  const booked = Boolean(task.details?.booking_id);
  const home = c.homeOf(task.details?.listing_id ?? task.listing_id);
  const state = task.status === 'requested' ? ['requested', 'clock', 'to_confirm'] : task.status === 'done' ? ['done', 'check-check', 'done'] : ['confirmed', 'check', 'confirmed'];
  const open = c.href('client', task.lead_id);
  const over = task.due_ts < now;
  const buttons = !canWrite || task.status === 'done' ? '' : (over ? doneForm(t, task, true) : '') + (task.status === 'requested' && !over ? postForm({ action: taskAction(task), fields: { task_id: task.task_id, status: 'confirmed' }, done: t('t_confirmed'), undo: { status: 'requested' }, next: [open, t('open_client')],
      body: `<button class="btn primary" type="submit">${icon('check')}${esc(t('confirm'))}</button>` }) : '') + (booked ? '' : timeForm(t, task, now, 'change_time'));
  return `<div class="vis">${homePhoto(t, home)}<div class="in"><a class="nm" href="${esc(open)}">${personName(t, task.lead_name, task.lead_phone)}</a>${
    home ? `<span class="sub" dir="auto">${esc(homeTitle(home, t.lang))}</span>` : ''}<span class="st"><span class="${state[0]}">${icon(state[1], 'sm')}${esc(t(state[2]))}</span>${booked ? `<span>${esc(t('by_calendar'))}</span>` : ''}</span></div>${buttons ? `<div class="acts">${buttons}</div>` : ''}</div>`;
}

function followLine(c, task) {
  const { t } = c;
  const words = wordsOf(t, task);
  return `<div class="tsk${task.status === 'done' ? ' done' : ''}">${check(t, task, c.canWrite, words)}<a class="grow" href="${esc(c.href('client', task.lead_id))}"><b dir="auto">${esc(words)}</b><span class="sub">${personName(t, task.lead_name, task.lead_phone)}</span></a></div>`;
}

function dayBox(c) {
  const { t, now } = c;
  const tasks = tasksBetween(c.db, dayStart(now), dayStart(now) + DAY_MS).filter(c.mayRead);
  const items = tasks.map((task) => {
    const mark = [task.due_ts < now ? 'past' : '', task.kind === 'viewing' && task.status === 'requested' ? 'ask' : ''].filter(Boolean).join(' ');
    return [task.due_ts, `<li${mark ? ` class="${mark}"` : ''}><time class="t">${clock(task.due_ts)}</time><span class="ln"></span><div class="what">${task.kind === 'viewing' ? viewingLine(c, task) : followLine(c, task)}</div></li>`];
  });
  if (!items.length) return box({ id: 'day', title: t('your_day'), body: empty('calendar-check', t('no_day'), t('no_day_2')) });
  items.push([now, `<li class="nowli"><time class="t">${clock(now)}</time><span class="ln"></span><span class="rule"><span class="vh">${esc(t('now'))}</span></span></li>`]);
  items.sort((a, b) => a[0] - b[0]);
  return box({ id: 'day', title: t('your_day'), body: `<ol class="day">${items.map((i) => i[1]).join('')}</ol>` });
}

const MEDIA = { image: 'm_image', sticker: 'm_image', video: 'm_video', audio: 'm_audio', ptt: 'm_audio', voice: 'm_audio' };

function waitingBox(c) {
  const { t } = c;
  const { list, older } = c.needs();
  const lines = list.slice(0, WAIT_LINES).map((n) => {
    const name = n.lead?.name ?? null;
    const phone = n.lead?.phone_e164 ?? n.call?.caller_e164 ?? null;
    const to = !n.lead ? c.href('call', n.call.call_id) : c.href(n.chat ? 'chat' : 'client', n.lead.lead_id);
    const words = n.text || (n.media ? t(Object.hasOwn(MEDIA, n.media) ? MEDIA[n.media] : 'm_file') : '') || (n.missed ? '' : t('new_lead'));
    return `<li><a href="${esc(to)}">${avatar(name)}<span class="grow"><span class="row1"><b>${personName(t, name, phone)}</b><time>${esc(waitText(n.ms, t.lang))}</time></span>${
      n.soon !== null ? `<span class="tag">${icon('calendar-days', 'sm')}${esc(t('visit_at'))} <bdi>${clock(n.soon)}</bdi></span>` : ''}${
      n.missed ? `<span class="tag">${icon('phone-missed', 'sm')}${esc(t('missed_call'))}</span>` : ''}${words ? `<span class="sub" dir="auto">${esc(words)}</span>` : ''}</span></a></li>`;
  }).join('');
  const rest = [list.length > WAIT_LINES ? `<a href="${esc(c.href('inbox'))}">${esc(t('more').replace('{n}', list.length - WAIT_LINES))}</a>` : '',
    older ? `<a href="${esc(c.href('pipeline'))}">${esc(t('older').replace('{n}', older))}</a>` : ''].filter(Boolean);
  const body = (lines ? `<ul class="wait-l">${lines}</ul>` : empty('check-check', t('nobody'), older ? '' : t('nobody_2')))
    + (rest.length ? `<p class="rest">${rest.join(' · ')}</p>` : '');
  return box({ id: 'waiting', title: t('waiting'), link: [c.href('inbox'), t('see_inbox')], body });
}

function openBox(c) {
  const { t, now } = c;
  const all = looseTasks(c.db, dayStart(now)).filter(c.mayRead);
  if (!all.length) return '';
  const lines = all.slice(0, TASK_LINES).map((task) => {
    const words = wordsOf(t, task);
    const viewing = task.kind === 'viewing';
    const late = task.due_ts ? `<span class="sub late">${esc(t('late').replace('{day}', dateShort(task.due_ts, t.lang)))}</span>` : '';
    const mark = viewing ? `<span class="av">${icon('calendar-days')}</span>` : check(t, task, c.canWrite, words);
    return `<li><div class="tsk">${mark}<a class="grow" href="${esc(c.href('client', task.lead_id))}"><b dir="auto">${esc(words)}</b><span class="sub">${personName(t, task.lead_name, task.lead_phone)}</span>${late}${
      task.details?.no_match === true ? `<span class="sub">${esc(t('outside'))}</span>` : ''}</a></div>${viewing && c.canWrite ? `<div class="acts">${task.due_ts ? doneForm(t, task) : ''}${task.details?.booking_id ? '' : timeForm(t, task, now, task.due_ts ? 'change_time' : 'set_time')}</div>` : ''}</li>`;
  }).join('');
  const rest = all.length > TASK_LINES ? `<p class="rest">${esc(t('more').replace('{n}', all.length - TASK_LINES))}</p>` : '';
  // The old Desk's own list, with its paging and the Telegram state: owners only, like there.
  return box({ id: 'open', title: t('open_tasks'), link: c.canWrite ? ['/dashboard?look=old#task-queue', t('all_tasks')] : null, body: `<ul class="open-l">${lines}</ul>${rest}` });
}

/** The same card as on the old Desk: hidden until app.js finds a browser that can make a passkey; "Not now" works without it. */
const faceIdOffer = (t) => `<div class="offer" id="pk-offer" data-pk-offer hidden><p><b>${esc(t('face_id'))}</b><span class="sub">${esc(t('face_id_2'))}</span></p>
<button class="btn primary" type="button" data-pk-add>${esc(t('face_yes'))}</button><form method="post" action="/dashboard/pk-later"><input type="hidden" name="_dash" value="1"><input type="hidden" name="back" value="day"><button class="btn" type="submit">${esc(t('face_no'))}</button></form>
<p class="sub" data-pk-msg role="status" hidden></p></div>`;

export const todayPage = {
  texts: TODAY_TEXTS,
  styles: STYLES,
  render(c) {
    const { t, now } = c;
    const failed = (id, title) => box({ id, title, body: empty('circle-alert', t('part_failed'), t('part_failed_2')) });
    const day = c.section('day.line', () => dayBox(c), failed('day', t('your_day')));
    const waiting = c.section('day.waiting', () => waitingBox(c), failed('waiting', t('waiting')));
    const open = c.section('day.open', () => openBox(c), failed('open', t('open_tasks')));
    return {
      title: t('today'),
      top: c.offerFaceId() ? faceIdOffer(t) : '',
      body: `<div class="page-h"><h1>${esc(dateLong(now, t.lang))}</h1></div><div class="home">${day}<div class="col-b">${waiting}${open}</div></div>`,
    };
  },
};

/** `needs()` of a page: the one order of who waits (needs.mjs), read once for this request. */
export function needsReader(c) {
  let made = null;
  return () => {
    if (made) return made;
    const since = c.now - 7 * DAY_MS;
    made = collectNeeds({
      now: c.now,
      chats: c.inbox ? c.chats() : [],
      firstUnanswered: (id) => c.inbox.unansweredClientMessages(id, { limit: 50 })[0]?.ts ?? null,
      waiting: c.waitingLeads(),
      missed: c.calls ? c.calls.list({ show: 'missed', limit: 200 }).filter((x) => x.started >= since) : [],
      later: c.calls ? c.calls.list({ show: 'phone', limit: 200 }).filter((x) => x.started >= since) : [],
      leadOfCall: c.leadOfCall,
      viewings: openViewings(c.db, c.now),
    });
    return made;
  };
}
