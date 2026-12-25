/**
 * The client list ("Inbox") and, for an owner, the chats to check. Who waits longest stands first, in the order of Today
 * (needs.mjs), then every other chat from the newest. The list is also the first column of a chat's page (chat.mjs). Everything here
 * is read; each decision goes to the old page's own route.
 */
import { avatar, personName, postForm, box, empty, esc, icon } from '../parts.mjs';
import { clock, stamp, stageWord, mediaWord, waitText, dateShort } from '../texts.mjs';
import { maskPhone } from '../../render.mjs';

export const INBOX_TEXTS = Object.freeze({
  lists: ['Chat lists', 'قوائم المحادثات'], l_all: ['All', 'الكل'], l_waiting: ['Waiting', 'بانتظار الرد'], l_mine: ['Mine', 'عملائي'], l_nobody: ['No agent', 'بلا مسؤول'],
  new_n: ['new', 'جديدة'], no_agent: ['No agent', 'بلا مسؤول'], dana_said: ['Dana', 'دانة'], bona_said: ['Bona', 'بونا'],
  visit_at: ['Visit at', 'معاينة الساعة'], missed_call: ['Missed call', 'مكالمة فائتة'], wants_person: ['Needs a person', 'يحتاج إلى الفريق'], new_lead: ['New client', 'عميل جديد'],
  choose: ['Choose a chat', 'اختر محادثة'], choose_2: ['Who waits longest is at the top', 'الأطول انتظارًا في الأعلى'], start_with: ['Start with {name}', 'ابدأ مع {name}'],
  none: ['No chats here', 'لا توجد محادثات هنا'],
  none_all: ['A chat joins when a client writes from an ad, with a Ref code or a listing number, or when Bona’s number sends them a link or a brochure', 'تظهر المحادثة حين يكتب العميل من إعلان أو برمز مرجعي أو برقم عقار، أو حين يرسل إليه رقم بونا رابطًا أو كتيبًا'],
  none_waiting: ['Every client has an answer', 'تم الرد على كل العملاء'],
  more_chats: ['{n} more chats. Search finds them', '{n} محادثات أخرى. تجدها بالبحث'],
  add: ['Add a chat by phone number', 'إضافة محادثة برقم الجوال'], add_2: ['For a client who is not in the list. The last 30 days of the chat come with it', 'لعميل غير موجود في القائمة. تُنسخ معه آخر 30 يومًا من المحادثة'],
  wa_number: ['WhatsApp number', 'رقم واتساب'], add_go: ['Add chat', 'إضافة المحادثة'],
  alerts: ['Phone alerts', 'تنبيهات الجوال'], alerts_on: ['Turn on alerts', 'تفعيل التنبيهات'], alerts_off: ['Turn off alerts on this device', 'إيقاف التنبيهات على هذا الجهاز'],
  w_on: ['Alerts are on for this device', 'التنبيهات مفعّلة على هذا الجهاز'], w_off: ['Get a notification on this device when a client writes', 'يصلك إشعار على هذا الجهاز حين يكتب عميل'],
  w_denied: ['Notifications are blocked for this site. Allow them in the browser settings, then open this page again', 'الإشعارات محظورة لهذا الموقع. اسمح بها من إعدادات المتصفح ثم افتح الصفحة مجددًا'],
  w_ios: ['On iPhone: tap Share, then “Add to Home Screen”. Open Bona from the Home Screen, sign in there and turn alerts on. It needs iOS 16.4 or later', 'على iPhone: اضغط مشاركة ثم «إضافة إلى الشاشة الرئيسية». افتح بونا من الشاشة الرئيسية وسجّل الدخول وفعّل التنبيهات. يلزم iOS 16.4 أو أحدث'],
  w_iosold: ['Alerts need iOS 16.4 or later', 'تحتاج التنبيهات إلى iOS 16.4 أو أحدث'], w_unsupported: ['This browser cannot show alerts', 'لا يدعم هذا المتصفح التنبيهات'],
  w_error: ['Alerts could not be turned on. Try again', 'تعذّر تفعيل التنبيهات. حاول مجددًا'], w_offfailed: ['Alerts could not be turned off. Try again', 'تعذّر إيقاف التنبيهات. حاول مجددًا'],
  funds: ['Dana cannot answer: Retell credit ran out on {when}. Top up Retell and she answers again by herself. Until then clients read that the team will reply', 'لا تستطيع دانة الرد: نفد رصيد Retell في {when}. اشحن رصيد Retell وستعود إلى الرد تلقائيًا. إلى حينها يقرأ العملاء أن الفريق سيرد'],
  to_check: ['To check', 'للمراجعة'], back_list: ['Back to the inbox', 'العودة إلى المحادثات'], owners_only: ['Only an owner can see the chats to check', 'لا يرى المحادثات التي تحتاج إلى مراجعة إلا المالك'],
  nothing: ['Nothing to check', 'لا شيء للمراجعة'], nothing_2: ['A chat stands here when it may be about Bona and nothing proves it', 'تظهر المحادثة هنا حين يُحتمل أنها عن بونا دون ما يؤكد ذلك'],
  u_maybe: ['Perhaps about Bona', 'ربما عن بونا'], u_maybe_2: ['No ad, no Ref code and no listing number. Moving one in brings its last 30 days, and the team can read and reply', 'بلا إعلان ولا رمز مرجعي ولا رقم عقار. عند نقلها تُنسخ آخر 30 يومًا ويستطيع الفريق القراءة والرد'],
  u_estate: ['They talk about property', 'تتحدث عن العقارات'], u_estate_2: ['On Bona’s number, with nothing that says Bona. Only the number, the name and the property words are kept, for 30 days', 'على رقم بونا دون ما يذكر بونا. لا يُحفظ إلا الرقم والاسم وكلمات العقار، ولمدة 30 يومًا'],
  u_again: ['Marked Not a client, wrote again', 'سبق تحديدهم كغير عملاء وكتبوا مجددًا'], u_again_2: ['Marked before Bona moved to its own number. Nobody answers them, and nothing they wrote is kept', 'حُددوا قبل انتقال بونا إلى رقمها الخاص. لا يرد عليهم أحد، ولا يُحفظ ما كتبوه'],
  why_keyword: ['Wrote the word “bona”', 'كتب كلمة «bona»'], why_time_window: ['Wrote within 15 minutes of a tap on the site', 'كتب خلال 15 دقيقة من نقرة على الموقع'], why_other: ['No sure sign that it is about Bona', 'لا علامة مؤكدة أنها عن بونا'],
  tapped: ['New', 'جديدة'], first_last: ['First {first}, last {last}', 'الأولى {first}، الأخيرة {last}'], messages_n: ['Messages: {n}', 'الرسائل: {n}'],
  you_last: ['You wrote last', 'أنت آخر من كتب'], they_last: ['They wrote last', 'هم آخر من كتب'], wrote: ['Wrote {when}', 'كتب {when}'],
  move: ['Move to the inbox', 'نقل إلى المحادثات'], not_client: ['Not a client', 'ليس عميلًا'],
  t_moved: ['Moved to the inbox', 'نُقلت إلى المحادثات'], t_out: ['Marked as not a client. The stored chat is deleted', 'حُدد كغير عميل. حُذفت المحادثة المحفوظة'], t_added: ['Added to the inbox', 'أُضيفت إلى المحادثات'],
  t_dismissed: ['Off the list. It is not listed again for a year', 'أُزيلت من القائمة. لن تظهر مجددًا لمدة سنة'], open_chat: ['Open the chat', 'فتح المحادثة'],
  err_bad_phone: ['This is not a phone number. Type it as you would dial it, for example 05XXXXXXXX', 'هذا ليس رقم جوال. اكتبه كما تتصل به، مثل 05XXXXXXXX'],
  err_candidate_gone: ['This chat is no longer on the list', 'لم تعد هذه المحادثة في القائمة'], err_candidate_number: ['This chat has no phone number, so it cannot be moved. If you know the number, add the chat by phone number', 'لا يوجد رقم جوال لهذه المحادثة فلا يمكن نقلها. إن كنت تعرف الرقم فأضفها برقم الجوال'],
});
export const INBOX_ERRORS = Object.freeze({ bad_phone: 'err_bad_phone', candidate_gone: 'err_candidate_gone', candidate_no_number: 'err_candidate_number' });
/** What a plain post (without the script) comes back with: `?ok=`. */
const OK = { moved: 't_moved', out: 't_out', added: 't_added', dismissed: 't_dismissed' };

/** Lines on the list's own page, and beside a chat. */
const LINES = 200;
const BESIDE = 60;
const SHOWS = ['all', 'waiting', 'mine', 'nobody'];

/** The list the address asks for; anything else is the whole one. */
export const showOf = (c) => (SHOWS.includes(c.url.searchParams.get('show')) ? c.url.searchParams.get('show') : 'all');
/** A page of the new look opened from a list keeps that list. */
export const withShow = (href, show) => (show === 'all' ? href : `${href}?show=${show}`);
/** Where one who waits is answered: the chat, else the client's page, else the call. */
export const needHref = (c, n, show) => (!n.lead ? c.href('call', n.call.call_id) : n.chat ? withShow(c.href('chat', n.lead.lead_id), show) : c.href('client', n.lead.lead_id));

/** The rows of one list, in its order: `{ lead, need, chat }`. */
function rowsOf(c, show) {
  const waits = c.needs().list;
  const chats = c.chats();
  const byId = new Map(chats.map((l) => [l.lead_id, l]));
  const waiting = waits.map((n) => ({ need: n, lead: byId.get(n.lead?.lead_id) ?? n.lead, chat: n.chat }));
  const first = waiting.filter((r) => r.chat);
  const ids = new Set(first.map((r) => r.lead.lead_id));
  const all = [...first, ...chats.filter((l) => !ids.has(l.lead_id)).map((l) => ({ need: null, lead: l, chat: true }))];
  const rows = show === 'waiting' ? waiting : show === 'mine' ? all.filter((r) => r.lead.handler_user_id === c.me.user_id) : show === 'nobody' ? all.filter((r) => !r.lead.handler_name) : all;
  return { rows, waiting: waiting.length };
}

function row(c, { lead, need, chat }, show, current) {
  const { t, now } = c;
  const phone = lead?.phone_e164 ?? need?.call?.caller_e164 ?? null;
  const said = String(chat ? lead.last_text ?? '' : need?.text ?? '').replace(/\s+/g, ' ').trim() || (chat && lead.last_media ? mediaWord(t, lead.last_media) : '');
  const from = chat && said && lead.last_direction === 'out' ? (lead.last_sender_kind === 'dana' ? `${t('dana_said')}: ` : `${t('bona_said')}: `) : '';
  const words = said ? `${from}${[...said].slice(0, 120).join('')}` : need && !need.missed ? t('new_lead') : '';
  const unread = Number(lead?.unread) || 0;
  const tags = [
    need && need.soon !== null ? `<span class="tag">${icon('calendar-days', 'sm')}${esc(t('visit_at'))} <bdi>${clock(need.soon)}</bdi></span>` : '',
    need?.missed ? `<span class="tag">${icon('phone-missed', 'sm')}${esc(t('missed_call'))}</span>` : '',
    chat && Number(lead.needs_human) === 1 ? `<span class="tag">${icon('user', 'sm')}${esc(t('wants_person'))}</span>` : '',
  ].join('');
  const count = unread ? `<span class="count">${unread}<span class="vh"> ${esc(t('new_n'))}</span></span>` : '';
  const facts = lead ? [esc(stageWord(t, lead.stage)), chat ? (lead.handler_name ? `<bdi>${esc(lead.handler_name)}</bdi>` : esc(t('no_agent'))) : '', String(lead.name ?? '').trim() && phone ? `<bdi dir="ltr">${esc(maskPhone(phone))}</bdi>` : ''].filter(Boolean).join(' · ') : '';
  const when = need ? waitText(need.ms, t.lang) : stamp(t, Number(lead.last_msg_ts ?? lead.inbox_since ?? lead.created), now);
  const href = need ? needHref(c, need, show) : withShow(c.href('chat', lead.lead_id), show);
  return `<li><a class="chat-row${need ? ' waits' : ''}" href="${esc(href)}"${lead && lead.lead_id === current ? ' aria-current="true"' : ''}>${avatar(lead?.name)}<span class="grow"><span class="row1"><b>${personName(t, lead?.name, phone)}</b><time>${esc(when)}</time></span>${
    tags ? `<span class="tags">${tags}${words ? '' : count}</span>` : ''}${words || (count && !tags) ? `<span class="row1"><span class="sub" dir="auto">${esc(words)}</span>${count}</span>` : ''}${facts ? `<span class="facts-l">${facts}</span>` : ''}</span></a></li>`;
}

/** The list itself, with the address and token that say what it was drawn from (the old page's own pulse). */
export function chatList(c, { show, current = null }) {
  const { t } = c;
  const { rows } = rowsOf(c, show);
  const most = current ? BESIDE : LINES;
  const none = show === 'waiting' ? empty('check-check', t('none'), t('none_waiting')) : empty('message-circle', t('none'), show === 'all' ? t('none_all') : '');
  const rest = rows.length > most ? `<p class="rest">${current ? `<a href="${esc(withShow(c.href('inbox'), show))}">` : ''}${esc(t('more_chats').replace('{n}', rows.length - most))}${current ? '</a>' : ''}</p>` : '';
  return `<div data-live="/v1/admin/inbox/pulse" data-live-token="${esc(c.listToken())}">${rows.length ? `<ul class="chats">${rows.slice(0, most).map((r) => row(c, r, show, current)).join('')}</ul>${rest}` : none}</div>`;
}

/** The four lists, and the owner's chats to check while there are any. */
export function listTabs(c, show) {
  const { t } = c;
  const { waiting } = rowsOf(c, show);
  const check = c.section('inbox.unsure_count', () => c.unsureCount(), 0);
  return `<nav class="seg" aria-label="${esc(t('lists'))}">${SHOWS.map((s) => `<a href="${esc(withShow(c.href('inbox'), s))}"${s === show ? ' aria-current="page"' : ''}>${esc(t(`l_${s}`))}${s === 'waiting' && waiting ? ` <span class="n">${waiting}</span>` : ''}</a>`).join('')}</nav>${
    check ? `<a class="check-l" href="${esc(c.href('inbox'))}?tab=unsure">${icon('circle-alert')}<span class="grow">${esc(t('to_check'))} <b>${esc(check)}</b></span>${icon('chevron-right', 'dir')}</a>` : ''}`;
}

/** The words an address brings back from a plain post; a code nobody knows says nothing. */
export function flashOf(c, oks, errors) {
  const pick = (map, name) => { const v = c.url.searchParams.get(name); return v !== null && Object.hasOwn(map, v) ? map[v] : null; };
  const bad = pick(errors, 'error'); const ok = pick(oks, 'ok');
  return bad ? `<p class="flash bad" role="alert">${esc(c.t(bad))}</p>` : ok ? `<p class="flash ok" role="status">${esc(c.t(ok))}</p>` : '';
}

const ALERT_STATES = ['on', 'off', 'denied', 'ios', 'iosold', 'unsupported', 'error', 'offfailed'];
/** The panel app.js fills once it knows what this device can do; its words ride on it, in this page's language. */
export const alertsPanel = (t) => `<section class="alerts" data-alerts${ALERT_STATES.map((s) => ` data-w-${s}="${esc(t(`w_${s}`))}"`).join('')} hidden><h2>${icon('bell')}${esc(t('alerts'))}</h2><p data-alerts-text></p><div class="acts"><button class="btn" type="button" data-alerts-on hidden>${esc(t('alerts_on'))}</button><button class="btn" type="button" data-alerts-off hidden>${esc(t('alerts_off'))}</button></div></section>`;

const addForm = (c) => `<details class="when add"><summary class="icon-btn" aria-label="${esc(c.t('add'))}">${icon('user-plus')}</summary>${postForm({
  action: '/v1/admin/inbox/add', done: c.t('t_added'), go: `${c.href('inbox')}/{lead_id}?ok=added`,
  body: `<b>${esc(c.t('add'))}</b><span class="hint">${esc(c.t('add_2'))}</span><label>${esc(c.t('wa_number'))}<input class="field" name="phone" type="tel" inputmode="tel" dir="ltr" placeholder="05XXXXXXXX" maxlength="20" autocomplete="off" required></label><button class="btn primary" type="submit">${esc(c.t('add_go'))}</button>`,
})}</details>`;

/* ---- the chats to check ---- */

const act = (c, action, words, done, { next = null } = {}) => postForm({ action, done, next, body: `<button class="btn" type="submit">${esc(words)}</button>` });
const moveIn = (c, action) => act(c, action, c.t('move'), c.t('t_moved'), { next: [`${c.href('inbox')}/{lead_id}`, c.t('open_chat')] });
const leadPost = (id, what) => `/v1/admin/inbox/${encodeURIComponent(id)}/${what}`;
const line = (name, body, buttons, mark = false) => `<li${mark ? ' class="focus"' : ''}>${avatar(name)}<div class="grow">${body}<div class="acts">${buttons}</div></div></li>`;

function unsureBody(c) {
  const { t, now } = c;
  const { rows, candidates, oldOut, focus } = c.unsure();
  const ordered = focus ? [...rows].sort((a, b) => (b.lead_id === focus) - (a.lead_id === focus)) : rows;
  const why = (m) => t(m === 'keyword' ? 'why_keyword' : m === 'time_window' ? 'why_time_window' : 'why_other');
  const maybe = ordered.map((r) => line(r.name, `<span class="row1"><a class="nm" href="${esc(c.href('client', r.lead_id))}"><b>${personName(t, r.name, r.phone_e164)}</b></a><time>${esc(stamp(t, r.created, now))}</time></span>${
    r.lead_id === focus ? `<span class="tag late">${icon('bell', 'sm')}${esc(t('tapped'))}</span>` : ''}<span class="hint">${esc(why(r.match_method))}${r.phone_e164 && r.name ? ` · <bdi dir="ltr">${esc(maskPhone(r.phone_e164))}</bdi>` : ''}</span>${r.snippet ? `<p class="quote" dir="auto">${esc([...String(r.snippet)].slice(0, 160).join(''))}</p>` : ''}`,
  moveIn(c, leadPost(r.lead_id, 'move')) + act(c, leadPost(r.lead_id, 'out'), t('not_client'), t('t_out')), r.lead_id === focus)).join('');
  const estate = candidates.map((k) => {
    const words = (Array.isArray(k.words) ? k.words : String(k.words ?? '').split(',')).filter((w) => typeof w === 'string' && w);
    const facts = [t('first_last').replace('{first}', stamp(t, k.first_ts, now)).replace('{last}', stamp(t, k.last_ts, now)), Number(k.hits) ? t('messages_n').replace('{n}', Number(k.hits)) : '', k.last_dir === 'out' ? t('you_last') : k.last_dir === 'in' ? t('they_last') : ''].filter(Boolean);
    const base = `/v1/admin/inbox/candidates/${encodeURIComponent(k.cand_id)}`;
    return line(k.name, `<b>${personName(t, k.name, k.phone_e164)}</b>${k.name ? ` <bdi class="hint" dir="ltr">${esc(maskPhone(k.phone_e164))}</bdi>` : ''}${words.length ? `<p class="quote" dir="auto">${esc(words.join(' · '))}</p>` : ''}<span class="hint">${esc(facts.join(' · '))}</span>`,
      moveIn(c, `${base}/move`) + act(c, `${base}/dismiss`, t('not_client'), t('t_dismissed')));
  }).join('');
  const again = oldOut.map((o) => line(o.name, `<a class="nm" href="${esc(c.href('client', o.lead_id))}"><b>${personName(t, o.name)}</b></a> <span class="hint">${esc(t('wrote').replace('{when}', stamp(t, o.ts, now)))}</span>`, moveIn(c, leadPost(o.lead_id, 'move')))).join('');
  const lists = [['maybe', maybe], ['estate', estate], ['again', again]].filter(([, html]) => html)
    .map(([k, html]) => box({ id: `u-${k}`, title: t(`u_${k}`), body: `<p class="hint pad">${esc(t(`u_${k}_2`))}</p><ul class="check">${html}</ul>` })).join('');
  return lists || `<section class="box">${empty('check-check', t('nothing'), t('nothing_2'))}</section>`;
}

function unsurePage(c) {
  const { t } = c;
  const head = (words) => `<div class="page-h"><h1>${esc(words)}</h1><a class="btn" href="${esc(c.href('inbox'))}">${icon('chevron-left', 'dir')}${esc(t('back_list'))}</a></div>`;
  if (c.me.role !== 'owner') return { status: 403, title: t('to_check'), top: head(t('to_check')), body: `<section class="box">${empty('circle-alert', t('owners_only'))}</section>` };
  return { title: t('to_check'), pageClass: 'p-check', top: `${head(t('to_check'))}${flashOf(c, OK, { ...INBOX_ERRORS, ...SHARED })}`, body: unsureBody(c) };
}
const SHARED = { excluded: 'err_excluded', number_unchecked: 'err_number_unchecked', not_a_chat: 'err_not_a_chat', owner_only: 'err_forbidden' };

/** The panel's own rules: it also stands on the page Phone alerts. */
export const ALERT_STYLES = `.alerts { padding: 12px; margin-block-end: 12px; border: 1px solid var(--line-2); border-radius: var(--r-row); background: var(--surface); font-size: var(--fs-sm); } .alerts h2 { display: flex; align-items: center; gap: 8px; font-size: var(--fs-base); margin-block-end: 4px; }`;
export const LIST_STYLES = `
.chats { padding: 4px 8px 16px; }
.chat-row { display: flex; gap: 12px; padding: 12px; border-radius: var(--r-row); } .chat-row:hover { background: var(--raised); }
.chat-row[aria-current] { background: var(--sel); } .chat-row[aria-current] .facts-l, .chat-row[aria-current] .sub { color: var(--sel-t); }
.chat-row .row1 { align-items: center; } .chat-row time { color: var(--muted); font-size: var(--fs-sm); }
.chat-row.waits time { color: var(--attn); font-weight: 500; } .chat-row.waits .sub { color: var(--text); }
.chat-row .count { min-inline-size: 18px; block-size: 18px; padding: 0 5px; background: var(--accent); }
.tags { display: flex; flex-wrap: wrap; gap: 0 12px; } .tags .count { margin-inline-start: auto; }
.facts-l { display: block; margin-block-start: 2px; color: var(--muted); font-size: var(--fs-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.seg { display: flex; gap: 2px; padding: 3px; border-radius: var(--r-ctl); background: var(--raised); }
.seg a { flex: 1 1 auto; display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-block-size: 32px; padding: 0 8px; border-radius: 6px; color: var(--text-2); font-size: var(--fs-sm); white-space: nowrap; }
.seg a:hover { color: var(--text); } .seg a[aria-current] { background: var(--surface); color: var(--text); font-weight: 500; box-shadow: var(--shadow-1); } .seg .n { color: var(--attn); font-weight: 500; font-variant-numeric: tabular-nums; }
.check-l { display: flex; align-items: center; gap: 10px; min-block-size: 40px; margin-block-start: 8px; padding: 0 12px; border: 1px solid var(--line-2); border-radius: var(--r-ctl); background: var(--surface); font-size: var(--fs-sm); } .check-l:hover { background: var(--raised); } .check-l .i { color: var(--attn); } .check-l .i:last-child { color: var(--muted); }
.lists-h { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-block-end: 12px; }
@media (max-width: 760px) { .seg a { min-block-size: 40px; } .check-l { min-block-size: 48px; } .chat-row { padding: 12px 8px; } }
`;

const STYLES = `${LIST_STYLES}
.p-inbox main { display: grid; grid-template-columns: minmax(340px, 400px) minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); block-size: calc(100dvh - var(--top)); padding: 0; max-inline-size: none; }
.p-inbox .lists { position: relative; padding: 20px 20px 8px; border-inline-end: 1px solid var(--line); }
.p-inbox #live { position: relative; overflow-y: auto; scrollbar-width: thin; scrollbar-color: var(--line-2) transparent; border-inline-end: 1px solid var(--line); }
.p-inbox .pane { grid-area: 1 / 2 / -1 / 3; display: grid; place-content: center; justify-items: center; } .p-inbox .pane .empty { padding: 16px; }
.add > summary { cursor: pointer; } .when.add[open] { flex-basis: auto; }
.add form { position: absolute; z-index: 5; inset-block-start: 60px; inset-inline: 16px; padding: 16px; border: 1px solid var(--line-2); border-radius: var(--r-card); background: var(--surface); box-shadow: var(--shadow-2); }
.hint { color: var(--text-2); font-size: var(--fs-sm); } .hint.pad { padding: 0 16px 8px; }
${ALERT_STYLES}
.p-check .page { max-inline-size: 880px; margin-inline: 0; } .p-check #live { display: grid; gap: 24px; }
.check { padding: 0 16px 8px; } .check > li { display: flex; gap: 12px; padding-block: 14px; border-block-start: 1px solid var(--line); } .check > li:first-child { border: 0; }
.check .focus { margin-inline: -8px; padding-inline: 8px; border-radius: var(--r-row); background: var(--sel); } .check .tag.late { color: var(--attn); margin-inline-end: 8px; } .check .nm:hover { text-decoration: underline; } .check time { color: var(--muted); font-size: var(--fs-sm); }
.quote { margin-block: 4px; padding-inline-start: 10px; border-inline-start: 2px solid var(--line-2); overflow-wrap: anywhere; }
@media (max-width: 760px) { .p-inbox main { display: block; block-size: auto; } .p-inbox .lists { padding: 16px 16px 4px; border: 0; } .p-inbox #live { overflow: visible; border: 0; } .p-inbox .pane { display: none; } .check .acts form { flex: 1 1 0; } .check .acts .btn { inline-size: 100%; } .check a.nm { display: inline-block; padding-block: 12px; margin-block: -12px; } .p-inbox .lists .icon-btn { inline-size: 44px; block-size: 44px; } }
`;

export const inboxPage = {
  texts: INBOX_TEXTS,
  errors: INBOX_ERRORS,
  styles: STYLES,
  render(c) {
    if (c.url.searchParams.get('tab') === 'unsure') return unsurePage(c);
    const { t, me } = c;
    const show = showOf(c);
    const out = c.fundsOut();
    const first = c.needs().list[0] ?? null;
    return {
      title: t('inbox'),
      pageClass: 'p-inbox',
      top: `<div class="lists"><div class="lists-h"><h1>${esc(t('inbox'))}</h1>${me.role === 'owner' ? addForm(c) : ''}</div>${
        Number(out) > 0 ? `<p class="flash bad" role="alert">${esc(t('funds').replace('{when}', `${dateShort(Number(out), t.lang)} ${clock(Number(out))}`))}</p>` : ''}${flashOf(c, OK, { ...INBOX_ERRORS, ...SHARED })}${c.pushKey ? alertsPanel(t) : ''}<div id="tabs" data-again>${listTabs(c, show)}</div></div>`,
      body: chatList(c, { show }),
      after: `<section class="pane" id="first" data-again>${empty('message-circle', t('choose'), t('choose_2'))}${
        first ? `<a class="btn primary" href="${esc(needHref(c, first, show))}"><span>${t('start_with').split('{name}').map(esc).join(personName(t, first.lead?.name, first.lead?.phone_e164 ?? first.call?.caller_e164))}</span></a>` : ''}</section>`,
    };
  },
};
