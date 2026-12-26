/**
 * One chat: the list beside it (wide screens), the thread, the reply, and the client with the photo of their home. The data and the
 * reply's rules are the old thread's own (routes.mjs `threadData`, wa-send.mjs `reply`); opening a chat marks it read and sends
 * nothing. Parts: `#live` is the thread and is drawn again when the chat moves on; the reply form stands outside every part that is
 * drawn again, so half-typed words stay. day-chat.js sends the reply; without it the form is the old page's plain post.
 *
 * After a reply `#sent` says who it went to and offers the next one who waits. It is read from the chat (my message is the newest),
 * so it also stands there after a file or a home, and it opens nothing by itself.
 */
import { avatar, personName, homePhoto, homeTitle, postForm, empty, esc, icon } from '../parts.mjs';
import { clock, dateShort, dayStart, dayWord, handoffWords, stageWord, mediaWord, waitText } from '../texts.mjs';
import { nextNeed } from '../needs.mjs';
import { chatList, flashOf, listTabs, needHref, showOf, withShow, INBOX_TEXTS, LIST_STYLES } from './inbox.mjs';
import { TOOL_WORDS_AR } from '../tool-words.mjs';
import { fileBlock, toolsSlot } from '../../render-inbox.mjs';
import { fullPhone, INBOX_FILES_CSS, INBOX_PICKER_CSS } from '../../render.mjs';
import { formatPrice } from '../../../inventory.mjs';
import { tasksForLead } from '../../../lead-tasks.mjs';
import { MAX_TEXT_LEN } from '../../../wa-send.mjs';

export const CHAT_TEXTS = Object.freeze({
  back: ['Back to the inbox', 'العودة إلى المحادثات'], details: ['Client', 'العميل'], call: ['Call', 'اتصال'], waits: ['Waiting {n}', 'ينتظر منذ {n}'],
  d_off: ['Calling from the dashboard is off', 'الاتصال من لوحة التحكم متوقف'], d_too_many: ['Too many calls. Wait a few minutes', 'مكالمات كثيرة. انتظر بضع دقائق'],
  d_no_number: ['No number that Bona’s line can call', 'لا يوجد رقم يمكن لخط بونا الاتصال به'], d_failed: ['The call could not start', 'تعذّر بدء المكالمة'],
  thread: ['Messages', 'الرسائل'], no_messages: ['No messages stored for this chat yet', 'لا توجد رسائل محفوظة لهذه المحادثة بعد'],
  earlier: ['{n} earlier messages are not shown here', '{n} رسائل أقدم لا تظهر هنا'], gap: ['A message could not be loaded. Look in WhatsApp', 'تعذّر تحميل رسالة. راجع واتساب'], in_wa: ['Look in WhatsApp', 'راجع واتساب'],
  by_client: ['Client', 'العميل'], by_dana: ['Dana, assistant', 'دانة، المساعدة'], by_phone: ['Bona’s phone', 'جوال بونا'], by_team: ['Team', 'الفريق'], by_bona: ['Bona', 'بونا'], by_you: ['You', 'أنت'],
  o_pending: ['Sending', 'جارٍ الإرسال'], o_uncertain: ['Not sure it went. Look in WhatsApp', 'لسنا متأكدين من وصولها. راجع واتساب'], o_failed: ['Not sent: {why}', 'لم تُرسل: {why}'],
  f_rate: ['too many messages this minute', 'رسائل كثيرة خلال هذه الدقيقة'], f_off: ['sending is off', 'الإرسال متوقف'], f_server: ['sending is off on the server', 'الإرسال متوقف على الخادم'], f_setup: ['WhatsApp is not set up on the server', 'واتساب غير مُعدّ على الخادم'],
  f_network: ['WhatsApp could not be reached', 'تعذّر الوصول إلى واتساب'], f_number: ['there is no phone number', 'لا يوجد رقم جوال'], f_http: ['WhatsApp refused it (HTTP {n})', 'رفضها واتساب (HTTP {n})'], f_other: ['something went wrong', 'حدث خطأ'],
  sent_to: ['Sent to {name}', 'أُرسلت إلى {name}'], next: ['Next: {name}', 'التالي: {name}'], nobody_waits: ['Nobody else is waiting', 'لا أحد غيره ينتظر'], to_list: ['Inbox', 'المحادثات'],
  write: ['Write a message', 'اكتب رسالة'], from_number: ['Reply. It goes from Bona’s WhatsApp number', 'رد. يُرسل من رقم واتساب بونا'], send: ['Send', 'إرسال'], sending: ['Sending', 'جارٍ الإرسال'],
  no_number: ['This chat has no phone number. Reply from your phone', 'لا يوجد رقم جوال لهذه المحادثة. رد من جوالك'], send_off: ['Sending is off', 'الإرسال متوقف'],
  replies_off: ['Replies from the dashboard are not switched on', 'الردود من لوحة التحكم غير مفعّلة'], replies_off_2: ['The owner turns them on', 'يفعّلها المالك'], to_team: ['Team page', 'صفحة الفريق'],
  lost: ['No answer from the server. Look at the chat first. Sending the same words again does not send them twice', 'لم يصل رد من الخادم. راجع المحادثة أولًا. إعادة إرسال الكلمات نفسها لا ترسلها مرتين'],
  new_below: ['New message', 'رسالة جديدة'],
  no_home: ['No home yet', 'لا يوجد عقار بعد'], open_client: ['Client page', 'صفحة العميل'], close_side: ['Back to the chat', 'العودة إلى المحادثة'],
  stage: ['Stage', 'المرحلة'], wants: ['Wants', 'المطلوب'], budget: ['Budget', 'الميزانية'], district: ['District', 'الحي'], timeline: ['When', 'المدة'], source: ['Came from', 'المصدر'], phone: ['Phone', 'الجوال'],
  agent: ['Agent', 'المسؤول'], nobody: ['Nobody', 'لا أحد'], save: ['Save', 'حفظ'], t_agent: ['Agent saved', 'حُفظ المسؤول'],
  next_steps: ['Next steps', 'الخطوات التالية'], visit: ['Viewing', 'معاينة'], visit_ask: ['Viewing to confirm', 'معاينة بانتظار التأكيد'], follow: ['Follow-up', 'متابعة'], no_time: ['No time yet', 'بلا موعد'],
  assistant: ['Assistant', 'المساعدة'],
  a_off: ['Dana is off for this chat', 'دانة متوقفة في هذه المحادثة'],
  a_test_stopped: ['Dana is testing on this chat, but Stop everything turned her off everywhere. She does not answer here until she is turned on again', 'دانة في وضع التجربة هنا، لكن «إيقاف كل شيء» أوقفها في كل مكان. لن ترد هنا حتى يعاد تشغيلها'],
  a_test: ['Dana is testing on this chat. She answers here even while she is off everywhere', 'دانة في وضع التجربة هنا، وترد في هذه المحادثة حتى وهي متوقفة في كل مكان'],
  a_on: ['Dana answers here when nobody on the team has replied for 24 hours', 'ترد دانة هنا إذا لم يرد أحد من الفريق خلال 24 ساعة'],
  a_on_unready: ['Dana would answer here after 24 hours without a reply, but she is not set up yet. Nothing is sent', 'سترد دانة هنا بعد 24 ساعة بلا رد، لكنها غير مُعدّة بعد. لا يُرسل شيء'],
  a_off_all: ['Dana is off everywhere. She does not answer here', 'دانة متوقفة في كل مكان ولا ترد هنا'],
  a_unready: ['She is not set up for WhatsApp yet, so nothing is sent either way', 'لم تُعدّ لواتساب بعد، فلا يُرسل شيء في الحالتين'],
  a_turn_off: ['Turn Dana off here', 'إيقاف دانة هنا'], a_test_on: ['Let Dana test here', 'تجربة دانة هنا'], a_test_off: ['Stop the test', 'إيقاف التجربة'], t_dana: ['Saved', 'تم الحفظ'],
  again: ['Let the AI answer again', 'السماح للمساعدة بالرد مجددًا'], again_2: ['Only if the client asked for it', 'فقط إذا طلب العميل ذلك'], t_again: ['The AI may answer the client’s next message', 'يمكن للمساعدة الرد على رسالة العميل التالية'],
  hold: ['The AI is paused here{why} until {end}', 'المساعدة متوقفة مؤقتًا هنا{why} حتى {end}'], hold_person: ['someone on the team writes', 'يكتب أحد من الفريق'],
  h_cap_chat: ['it reached its message limit for this chat', 'بلغت حد الرسائل في هذه المحادثة'], h_loop: ['the conversation was going in circles', 'كانت المحادثة تدور في حلقة'], h_send_failed: ['a message to the client did not go', 'لم تصل رسالة إلى العميل'],
  h_booking_unconfirmed: ['a booked viewing was not confirmed to the client', 'لم تُؤكَّد للعميل معاينة محجوزة'], h_brain_out: ['the AI service was down', 'تعطلت خدمة الذكاء الاصطناعي'], h_cap_day: ['it reached the day’s message limit', 'بلغت حد رسائل اليوم'],
  h_owed_handover: ['its hand-over message is waiting to go', 'رسالة التحويل إلى الفريق بانتظار الإرسال'], h_owed_closing: ['its closing message is waiting to go', 'رسالة الختام بانتظار الإرسال'],
  not_client: ['Not a client', 'ليس عميلًا'], not_client_2: ['This deletes the chat that is stored here. It never comes back on its own', 'يحذف هذا المحادثة المحفوظة هنا، ولا تعود من تلقاء نفسها'], not_client_go: ['Yes, delete the stored chat', 'نعم، احذف المحادثة المحفوظة'], t_out: ['Marked as not a client', 'حُدد كغير عميل'],
  gone: ['This chat is not in the inbox', 'هذه المحادثة ليست ضمن المحادثات'], gone_2: ['It was moved out, or it was never a client’s chat', 'نُقلت منها، أو لم تكن محادثة عميل'],
  t_moved: ['Moved to the inbox', 'نُقلت إلى المحادثات'], t_added: ['Added to the inbox', 'أُضيفت إلى المحادثات'], t_sent: ['Sent', 'أُرسلت'],
  err_stale: ['A new message came in. Read it, then send again. Your words are still here', 'وصلت رسالة جديدة. اقرأها ثم أرسل مجددًا. كلماتك ما زالت هنا'],
  err_uncertain: ['Not sure it went. Look in WhatsApp before you write it again', 'لسنا متأكدين من وصولها. راجع واتساب قبل أن تكتبها مجددًا'],
  err_send_failed: ['Not sent. WhatsApp did not take it. Your words are still here', 'لم تُرسل. لم يقبلها واتساب. كلماتك ما زالت هنا'],
  err_text: ['A message needs words, 4,096 characters at most', 'تحتاج الرسالة إلى نص لا يزيد على 4,096 حرفًا'], err_form: ['Not sent. Send it again', 'لم تُرسل. أرسلها مجددًا'],
  err_reply_rate: ['Too many messages from Bona’s number this minute. Wait a minute, then send again', 'رسائل كثيرة من رقم بونا خلال هذه الدقيقة. انتظر دقيقة ثم أرسل مجددًا'],
  err_agent: ['An agent has to be an active member of the team', 'يجب أن يكون المسؤول عضوًا فعالًا في الفريق'], err_dana: ['Not saved. Open the chat again', 'لم يُحفظ. افتح المحادثة مجددًا'],
});
export const CHAT_ERRORS = Object.freeze({
  stale: 'err_stale', send_uncertain: 'err_uncertain', send_failed: 'err_send_failed', bad_text: 'err_text', bad_send_id: 'err_form', lid_only: 'no_number',
  sending_disabled: 'send_off', replies_off: 'replies_off', reply_rate_limited: 'err_reply_rate', bad_handler: 'err_agent', bad_dana: 'err_dana',
});
const OK = { sent: 't_sent', handler: 't_agent', moved: 't_moved', added: 't_added', dana: 't_dana', again: 't_again' };
/** wa-send's reasons for a send that failed → the words. */
export const FAIL_TEXTS = Object.freeze({ rate_limited: 'f_rate', sending_disabled: 'f_off', disabled: 'f_server', 'evolution-not-configured': 'f_setup', network: 'f_network', bad_recipient: 'f_number' });
const SOURCES = { whatsapp: 'WhatsApp', whatsapp_organic: 'WhatsApp', tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook', meta: 'Meta', google: 'Google', snapchat: 'Snapchat', youtube: 'YouTube', x: 'X' };
/** The name of the place a client came from, else its own code. */
export const sourceWord = (code) => { const k = String(code ?? '').toLowerCase(); return Object.hasOwn(SOURCES, k) ? SOURCES[k] : String(code ?? ''); };
/** How long the line after a reply stands. */
const SENT_MS = 10 * 60_000;

const post = (c, what) => `/v1/admin/inbox/${encodeURIComponent(c.id)}/${what}`;
/** `{name}` in a text becomes the person's name, isolated; the rest is escaped. */
const named = (t, key, lead, phone = null) => t(key).split('{name}').map(esc).join(personName(t, lead?.name, lead?.phone_e164 ?? phone));

/* ---- the thread ---- */

function failWords(t, code) {
  if (Object.hasOwn(FAIL_TEXTS, code ?? '')) return t(FAIL_TEXTS[code]);
  const http = /^http_(\d{3})$/.exec(code ?? '');
  return http ? t('f_http').replace('{n}', http[1]) : t('f_other');
}

function threadItems(c, d) {
  const { t, me } = c;
  const names = new Map(d.users.map((u) => [u.user_id, u.name]));
  const writer = (kind, id) => {
    if (kind === 'dana') return ['dana', `${icon('bot', 'sm')}${esc(t('by_dana'))}`];
    if (kind === 'owner_number') return ['phone', esc(t('by_phone'))];
    if (kind === 'staff') return id === me.user_id ? ['you', ''] : [`u:${id}`, `<bdi>${esc(names.get(id) ?? t('by_team'))}</bdi>`];
    return ['bona', esc(t('by_bona'))];
  };
  const file = (map, key) => (d.files?.[map] instanceof Map ? fileBlock(c.id, d.files[map].get(key)) : '');
  // With older messages left out, a gap or an open send older than the first one drawn belongs to them.
  const from = d.hidden && d.messages.length ? Math.min(...d.messages.map((m) => Number(m.ts) || 0)) : -Infinity;
  const stored = new Set(d.messages.map((m) => m.key_id));
  return [
    ...d.messages.map((m) => {
      const mine = m.direction === 'out';
      const media = file('byKey', m.key_id) || (m.media_type ? `<span class="md">${icon(/image|sticker/.test(m.media_type) ? 'image' : /audio|ptt|voice/.test(m.media_type) ? 'mic' : /video/.test(m.media_type) ? 'play' : 'file-text')}${esc(mediaWord(t, m.media_type))}<small>${esc(t('in_wa'))}</small></span>` : '');
      return { ts: Number(m.ts) || 0, out: mine, by: mine ? writer(m.sender_kind, m.sender_user_id) : ['client', ''], media, text: m.text };
    }),
    ...d.gaps.map((g) => ({ ts: Number(g.ts) || 0, gap: true })),
    // A send whose WhatsApp id is a stored message is that message.
    ...d.outbox.filter((o) => !(o.key_id && stored.has(o.key_id))).map((o) => ({
      ts: Number(o.created) || 0, out: true, by: writer(o.sender_kind, o.user_id), media: file('byId', o.attach_id), text: o.text,
      state: o.status === 'failed' ? ['bad', t('o_failed').replace('{why}', failWords(t, o.error))] : o.status === 'uncertain' ? ['bad', t('o_uncertain')] : ['', t('o_pending')],
    })),
  ].filter((x) => x.ts >= from || x.by?.[0] === 'client').map((x, i) => ({ ...x, i })).sort((a, b) => a.ts - b.ts || a.i - b.i);
}

function threadBody(c, d) {
  const { t, now } = c;
  let day = null; let by = null;
  const lines = threadItems(c, d).map((x) => {
    const start = dayStart(x.ts);
    const head = start === day ? '' : `<li class="day-l"><span>${esc(dayWord(t, x.ts, now))}</span></li>`;
    if (head) { day = start; by = null; }
    if (x.gap) return `${head}<li class="gap-l">${icon('circle-alert', 'sm')}${esc(t('gap'))}</li>`;
    const label = x.by[0] === by ? '' : x.by[1];
    by = x.by[0];
    return `${head}<li class="msg ${x.out ? 'out' : 'in'}${x.state ? ' open' : ''}">${label ? `<span class="by">${label}</span>` : `<span class="vh">${esc(t(x.out ? 'by_you' : 'by_client'))}</span>`}<div class="bub">${x.media}${
      x.text ? `<p dir="auto">${esc(x.text)}</p>` : ''}</div><span class="at"><time>${clock(x.ts)}</time>${x.state ? `<span class="${x.state[0]}">${esc(x.state[1])}</span>` : ''}</span></li>`;
  }).join('');
  const more = d.hidden ? `<li class="gap-l">${esc(t('earlier').replace('{n}', d.hidden.toLocaleString('en-US')))}</li>` : '';
  return `<ol class="thread" aria-label="${esc(t('thread'))}" data-live="/v1/admin/inbox/pulse?lead=${esc(encodeURIComponent(c.id))}" data-live-token="${esc(d.pulseToken)}">${more}${lines || `<li class="gap-l">${esc(t('no_messages'))}</li>`}</ol>`;
}

/* ---- after a reply, and the assistant's state ---- */

/** My own message is the newest thing in the chat, it went, and it is fresh. */
function justSent(c, d) {
  const last = d.messages.at(-1);
  return Boolean(last && last.direction === 'out' && last.sender_kind === 'staff' && last.sender_user_id === c.me.user_id
    && c.now - last.ts < SENT_MS && !d.outbox.some((o) => Number(o.created) >= last.ts));
}

function sentBar(c, d, show) {
  if (!justSent(c, d)) return '';
  const { t } = c;
  const next = nextNeed(c.needs().list, c.id);
  const to = next ? `<a class="btn primary" href="${esc(needHref(c, next, show))}"><span class="n">${named(t, 'next', next.lead, next.call?.caller_e164)}</span><time>${esc(waitText(next.ms, t.lang))}</time>${icon('chevron-right', 'dir')}</a>`
    : `<span class="hint">${esc(t('nobody_waits'))}</span><a class="btn" href="${esc(c.href('inbox'))}">${esc(t('to_list'))}</a>`;
  return `<p class="grow">${icon('check')}<span>${named(t, 'sent_to', d.lead)}</span></p>${to}`;
}

/** The pause's sentence, or '' when there is none: without an end it waits for a person; one that is over holds nothing. */
function holdWords(c, lead) {
  const { t, now } = c;
  const reason = lead.dana_hold_reason;
  const until = lead.dana_hold_until ?? null;
  if (typeof reason !== 'string' || !reason || (until !== null && !(Number(until) > now))) return '';
  const end = until === null ? t('hold_person') : dayStart(Number(until)) === dayStart(now) ? clock(Number(until)) : `${dateShort(Number(until), t.lang)} ${clock(Number(until))}`;
  return t('hold').replace('{why}', Object.hasOwn(CHAT_TEXTS, `h_${reason}`) ? ` (${t(`h_${reason}`)})` : '').replace('{end}', end);
}

function aiStrip(c, lead) {
  const { t } = c;
  const words = Number(lead.dana_off) === 1 ? t('a_off') : holdWords(c, lead);
  if (!words) return '';
  return `${icon('bot')}<p class="grow">${esc(words)}</p>${postForm({ action: post(c, 'answer_again'), done: t('t_again'), body: `<button class="btn" type="submit">${esc(t('again'))}</button>` })}<small>${esc(t('again_2'))}</small>`;
}

function assistant(c, d) {
  const { t, me } = c;
  const off = Number(d.lead.dana_off) === 1; const testing = Number(d.lead.dana_test) === 1;
  const words = off ? 'a_off' : testing ? (d.danaEnabled !== true && d.danaStopped === true ? 'a_test_stopped' : 'a_test') : d.danaEnabled === true ? (d.danaConfigured ? 'a_on' : 'a_on_unready') : 'a_off_all';
  const flip = (fields, text) => postForm({ action: post(c, 'dana'), fields, done: t('t_dana'), body: `<button class="btn" type="submit">${esc(t(text))}</button>` });
  const buttons = off ? '' : flip({ dana_off: '1' }, 'a_turn_off') + (me.role === 'owner' ? flip({ dana_test: testing ? '0' : '1' }, testing ? 'a_test_off' : 'a_test_on') : '');
  return `<section><h2>${esc(t('assistant'))}</h2><p>${esc(t(words))}${d.danaConfigured || words === 'a_on_unready' ? '' : `. ${esc(t('a_unready'))}`}</p>${buttons ? `<div class="acts">${buttons}</div>` : ''}</section>`;
}

/* ---- the client's side ---- */

export const priceOf = (home, lang) => (home?.price ? formatPrice(home.price, lang) ?? '' : '');

function steps(c) {
  const { t, now } = c;
  const open = tasksForLead(c.db, c.id).filter((x) => ['open', 'requested', 'confirmed'].includes(x.status)).sort((a, b) => (a.due_ts ?? Infinity) - (b.due_ts ?? Infinity)).slice(0, 4);
  if (!open.length) return '';
  const lines = open.map((x) => {
    const why = x.kind === 'handoff' ? handoffWords(t, x.reason) : null;
    const words = x.kind === 'viewing' ? t(x.status === 'requested' ? 'visit_ask' : 'visit') : why?.first ? why.title : x.details?.note || (why ? why.title : t('follow'));
    return `<li>${icon(x.kind === 'viewing' ? 'calendar-days' : x.kind === 'handoff' ? 'user' : 'clock')}<span class="grow"><b dir="auto">${esc(words)}</b><span class="sub">${esc(x.due_ts ? `${dayWord(t, x.due_ts, now)} ${clock(x.due_ts)}` : t('no_time'))}</span></span></li>`;
  }).join('');
  return `<section><h2>${esc(t('next_steps'))}</h2><ul class="steps">${lines}</ul></section>`;
}

function side(c, d) {
  const { t, me } = c;
  const { lead } = d;
  const home = c.homeOf(lead.listing_id);
  const people = d.users.filter((u) => u.active);
  const has = people.some((u) => u.user_id === lead.handler_user_id);
  const source = lead.source ?? lead.channel;
  const facts = [
    ['stage', esc(stageWord(t, lead.stage))], ['wants', lead.interest && `<bdi>${esc(lead.interest)}</bdi>`], ['budget', lead.budget && `<bdi>${esc(lead.budget)}</bdi>`],
    ['district', lead.district && `<bdi>${esc(lead.district)}</bdi>`], ['timeline', lead.timeline && `<bdi>${esc(lead.timeline)}</bdi>`],
    ['source', source && esc(sourceWord(source))],
  ].filter(([, v]) => v).map(([k, v]) => `<div><dt>${esc(t(k))}</dt><dd>${v}</dd></div>`).join('');
  const options = [`<option value=""${has ? '' : ' selected'}>${esc(t('nobody'))}</option>`, ...people.map((u) => `<option value="${esc(u.user_id)}"${u.user_id === lead.handler_user_id ? ' selected' : ''}>${esc(u.name)}</option>`)].join('');
  const photo = home ? `<figure>${homePhoto(t, home, { large: true })}<figcaption><b dir="auto">${esc(homeTitle(home, t.lang))}</b><span class="hint">${esc(priceOf(home, t.lang))}</span></figcaption></figure>` : `<div class="no-home">${icon('building-2')}${esc(t('no_home'))}</div>`;
  return `<a class="btn side-x" href="#main">${icon('chevron-left', 'dir')}${esc(t('close_side'))}</a>${photo}
<div class="who-l"><h2>${personName(t, lead.name, lead.phone_e164)}</h2>${lead.phone_e164 ? `<bdi dir="ltr">${esc(fullPhone(lead.phone_e164))}</bdi>` : ''}</div>
<dl>${facts}</dl>
${steps(c)}
<section>${postForm({ action: post(c, 'handler'), done: t('t_agent'), className: 'agent', body: `<label for="agent">${esc(t('agent'))}</label><select class="field" id="agent" name="user_id">${options}</select><button class="btn" type="submit">${esc(t('save'))}</button>` })}</section>
${assistant(c, d)}
<div class="ends"><a class="btn" href="${esc(c.href('client', c.id))}">${esc(t('open_client'))}</a>${me.role === 'owner' ? `<details class="when"><summary class="btn">${esc(t('not_client'))}</summary><p class="hint">${esc(t('not_client_2'))}</p>${
    postForm({ action: post(c, 'out'), done: t('t_out'), go: `${c.href('inbox')}?ok=out`, body: `<button class="btn danger" type="submit">${esc(t('not_client_go'))}</button>` })}</details>` : ''}</div>`;
}

/* ---- the reply ---- */

function composer(c, d) {
  const { t, me } = c;
  const why = (key, more = '') => `<p class="no-reply">${esc(t(key))}${more}</p>`;
  // Only an owner can open the Team page, so only an owner gets its link.
  const team = me.role === 'owner' ? ` · <a href="${esc(c.href('team'))}">${esc(t('to_team'))}</a>` : '';
  if (!d.canReply) return why('no_number');
  if (!d.sendingEnabled) return why('send_off', team);
  if (d.repliesEnabled !== true) return why('replies_off', team || ` · ${esc(t('replies_off_2'))}`);
  const hidden = { _dash: '1', send_id: d.sendId, seen_rev: d.seenRev, seen_ts: d.seenTs };
  const words = { sending: t('sending'), lost: t('lost'), signedOut: t('signed_out'), signIn: t('sign_in') };
  return `<p class="say" role="status" aria-live="polite" data-chat-say hidden></p>
<form class="reply" method="post" action="${esc(post(c, 'reply'))}" data-chat-reply data-words="${esc(JSON.stringify(words))}"${t.lang === 'ar' && (d.tools.attach || d.tools.picker) ? ` data-tool-words="${esc(JSON.stringify(TOOL_WORDS_AR))}"` : ''}>${Object.entries(hidden).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}" autocomplete="off">`).join('')}
${toolsSlot(d.tools)}<div class="write"><label class="vh" for="r-text">${esc(t('from_number'))}</label><textarea id="r-text" name="text" rows="1" maxlength="${esc(MAX_TEXT_LEN)}" dir="auto" placeholder="${esc(t('write'))}" required></textarea><button class="btn primary send" type="submit">${icon('send', 'dir')}<span data-send-words>${esc(t('send'))}</span></button></div></form>`;
}

/** The words of that button, for a page that shows it. */
export const DIAL_TEXTS = Object.freeze(Object.fromEntries(['call', 'd_off', 'd_too_many', 'd_no_number', 'd_failed'].map((k) => [k, CHAT_TEXTS[k]])));
/** The call through Bona's own phone page; '' where this person or this number may not. `kind`: what `id` names, a client or a call. */
export function dialTo(c, { kind, id, phone, words }) {
  const { t } = c;
  return c.mayDial(phone) ? `<span class="dial-s"><button type="button" class="btn dial" data-dial="${kind}" data-dial-id="${esc(id)}"${['off', 'too_many', 'no_number', 'failed'].map((k) => ` data-w-${k}="${esc(t(`d_${k}`))}"`).join('')} hidden>${icon('phone')}<span>${esc(words)}</span></button><span class="hint" data-dial-msg role="status" hidden></span></span>` : '';
}
export const dialButton = (c, lead) => dialTo(c, { kind: 'lead', id: lead.lead_id, phone: lead.phone_e164, words: c.t('call') });

function head(c, d, show) {
  const { t } = c;
  const need = c.needs().list.find((n) => n.lead?.lead_id === c.id);
  const home = c.homeOf(d.lead.listing_id);
  const sub = need ? `<span class="late">${esc(t('waits').replace('{n}', waitText(need.ms, t.lang)))}</span>${need.soon !== null ? ` · ${icon('calendar-days', 'sm')}<bdi>${clock(need.soon)}</bdi>` : ''}` : esc(stageWord(t, d.lead.stage));
  const dial = dialButton(c, d.lead);
  return `<div class="chat-t"><header class="chat-h"><a class="icon-btn back" href="${esc(withShow(c.href('inbox'), show))}" aria-label="${esc(t('back'))}">${icon('chevron-left', 'dir')}</a>${avatar(d.lead.name)}<div class="grow" id="who" data-again><h1>${personName(t, d.lead.name, d.lead.phone_e164)}</h1><span class="sub">${sub}</span></div>${dial}<a class="btn to-side" href="#side">${esc(t('details'))}</a></header>${
    home ? `<a class="home-l" href="#side">${homePhoto(t, home)}<span class="grow"><b dir="auto">${esc(homeTitle(home, t.lang))}</b><span class="hint">${esc(priceOf(home, t.lang))}</span></span></a>` : ''}</div>`;
}

const STYLES = `${LIST_STYLES}
.p-chat { --out: #dcecec; --out-t: #0d2e30; }
.p-chat main { display: grid; grid-template-columns: 340px minmax(0, 1fr) 312px; grid-template-rows: auto minmax(0, 1fr) auto; block-size: calc(100dvh - var(--top)); padding: 0; max-inline-size: none; }
.p-chat .lists { grid-area: 1 / 1 / -1 / 2; display: flex; flex-direction: column; min-block-size: 0; border-inline-end: 1px solid var(--line); }
.p-chat .lists > :first-child { padding: 20px 20px 8px; } .p-chat .lists h2 { font-size: var(--fs-h1); margin-block-end: 12px; } #chats { overflow-y: auto; }
/* what scrolls holds its own hidden labels, so they never make the page itself longer */
#chats, .p-chat #live, .side { position: relative; scrollbar-width: thin; scrollbar-color: var(--line-2) transparent; }
.chat-t { grid-area: 1 / 2; background: var(--surface); border-block-end: 1px solid var(--line); min-inline-size: 0; }
.chat-h { display: flex; align-items: center; gap: 12px; min-block-size: 64px; padding: 8px 16px; } .chat-h h1 { font-size: var(--fs-md); line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat-h .late { color: var(--attn); font-weight: 500; } .chat-h .sub .i { vertical-align: -2px; margin-inline-end: 4px; }
.chat-h .back, .to-side, .home-l, .side-x { display: none; } .dial-s { position: relative; } .dial-s .hint { position: absolute; z-index: 3; inset-block-start: 44px; inset-inline-end: 0; inline-size: 240px; padding: 8px 12px; border: 1px solid var(--line-2); border-radius: var(--r-ctl); background: var(--surface); box-shadow: var(--shadow-2); }
.hint { color: var(--text-2); font-size: var(--fs-sm); }
.p-chat #live { grid-area: 2 / 2; overflow-y: auto; overscroll-behavior: contain; }
.thread { display: flex; flex-direction: column; gap: 12px; min-block-size: 100%; padding: 20px max(20px, calc(50% - 380px)); } .thread::before { content: ''; margin-block-start: auto; }
.msg { display: grid; justify-items: start; gap: 4px; max-inline-size: min(80%, 560px); } .msg.out { align-self: flex-end; justify-items: end; }
.msg .by { display: inline-flex; align-items: center; gap: 4px; color: var(--muted); font-size: var(--fs-xs); }
.bub { padding: 10px 14px; border: 1px solid var(--line-2); border-radius: 14px; background: var(--surface); min-inline-size: 0; max-inline-size: 100%; } .bub p { white-space: pre-wrap; overflow-wrap: anywhere; }
.msg.out .bub { background: var(--out); color: var(--out-t); border-color: transparent; } .msg.open .bub { background: none; border: 1px dashed var(--muted); color: var(--text); }
.msg .at { display: flex; flex-wrap: wrap; gap: 0 8px; color: var(--muted); font-size: var(--fs-xs); } .msg .at .bad { color: var(--attn); font-weight: 500; }
.bub .md { display: flex; align-items: center; gap: 8px; } .bub .md small { color: var(--text-2); font-size: var(--fs-xs); }
.day-l { align-self: center; color: var(--muted); font-size: var(--fs-xs); padding-block: 4px; } .gap-l { align-self: center; display: flex; align-items: center; gap: 6px; padding: 4px 12px; border-radius: 12px; background: var(--raised); color: var(--text-2); font-size: var(--fs-xs); text-align: center; }
.foot { grid-area: 3 / 2; position: relative; min-inline-size: 0; background: var(--surface); border-block-start: 1px solid var(--line); }
#sent:empty, #ai:empty { display: none; } #sent, #ai { display: flex; align-items: center; gap: 12px; padding: 8px 16px; border-block-end: 1px solid var(--line); }
#sent { background: var(--sel); color: var(--sel-t); } #sent .hint { color: inherit; } #sent > p { display: flex; align-items: center; gap: 8px; font-weight: 500; } #sent > p span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#sent .btn { max-inline-size: 60%; } #sent .btn .n { overflow: hidden; text-overflow: ellipsis; } #sent .btn time { font-weight: 400; opacity: .9; }
#ai { font-size: var(--fs-sm); } #ai > .i { color: var(--text-2); } #ai small { color: var(--text-2); font-size: var(--fs-xs); max-inline-size: 96px; }
.reply { padding: 12px 16px 16px; } .write { display: flex; align-items: flex-end; gap: 8px; } .write textarea { flex: 1; min-inline-size: 0; resize: none; field-sizing: content; min-block-size: 40px; max-block-size: 168px; padding: 9px 12px; border: 1px solid var(--line-2); border-radius: var(--r-ctl); background: var(--surface); line-height: 1.4; }
.write textarea:hover { border-color: var(--muted); } .write textarea::placeholder { color: var(--muted); opacity: 1; } .write textarea:read-only { color: var(--text-2); background: var(--raised); } .write .send { min-block-size: 40px; }
.say { margin: 12px 16px 0; padding: 8px 12px; border-radius: var(--r-ctl); background: #fbeae6; color: #8a2614; font-size: var(--fs-sm); } .say a { font-weight: 500; text-decoration: underline; } .no-reply { padding: 16px; color: var(--text-2); } .no-reply a { color: var(--accent); font-weight: 500; }
.down { position: absolute; z-index: 2; inset-block-start: -48px; inset-inline: 0; margin-inline: auto; inline-size: fit-content; box-shadow: var(--shadow-2); }
.side { grid-area: 1 / 3 / -1 / 4; overflow-y: auto; display: flex; flex-direction: column; gap: 20px; padding: 20px; border-inline-start: 1px solid var(--line); background: var(--surface); }
.side > * { flex: none; } .side h2 { font-size: var(--fs-base); } .side figure { margin: 0; } .side figure .ph { inline-size: 100%; aspect-ratio: 4 / 3; border-radius: var(--r-row); } .side figcaption { display: grid; margin-block-start: 8px; }
.no-home { display: flex; align-items: center; justify-content: center; gap: 8px; min-block-size: 88px; border-radius: var(--r-row); background: var(--raised); color: var(--text-2); font-size: var(--fs-sm); }
.who-l h2 { font-size: var(--fs-lg); } .who-l bdi { color: var(--text-2); } .who-l h2 bdi { color: inherit; } .side dl { margin: 0; display: grid; gap: 8px; } .side dl > div { display: grid; grid-template-columns: 88px minmax(0, 1fr); gap: 8px; } .side dt { color: var(--text-2); font-size: var(--fs-sm); } .side dd { margin: 0; overflow-wrap: anywhere; }
.side section p { color: var(--text-2); font-size: var(--fs-sm); margin-block-start: 4px; } .steps { display: grid; gap: 8px; margin-block-start: 8px; } .steps li { display: flex; gap: 10px; } .steps b { overflow-wrap: anywhere; } .steps .i { margin-block-start: 1px; color: var(--text-2); }
.agent { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; } .agent label { flex: 1 0 100%; font-weight: 500; } .agent select { flex: 1; } .ends { display: grid; gap: 8px; padding-block-start: 20px; border-block-start: 1px solid var(--line); } .ends .when > .btn { display: flex; } .ends .hint { margin-block-start: 8px; } .btn.danger { color: var(--attn); }
/* the old tools' own names for colours */
.reply, .pkr-back { --panel: var(--surface); --t1: var(--text); --t2: var(--text-2); --t3: var(--text-2); --t4: var(--muted); --bd: var(--line); --bd2: var(--line-2); --l2: var(--raised); --goldt: var(--sel); --gold: var(--sel-t); --red: var(--attn); --amber: #8a5300; --ambert: #fbf0dc; --green: var(--ok); --greent: #e4f3ea; --tap: 40px; }
.tools { margin-block-end: 8px; } .tools > .btn { order: -1; } .tools .tq:empty { display: none; } .tools input, .pkr input, .pkr textarea { min-block-size: 40px; padding: 8px 12px; border: 1px solid var(--line-2); border-radius: var(--r-ctl); background: var(--surface); } .tools .btn svg, .pkr .btn svg { inline-size: 18px; block-size: 18px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.btn.pri { background: var(--accent); border-color: var(--accent); color: #ffffff; } .btn.pri:hover { background: var(--accent-2); } .tools .tmsg:not(:empty) { padding-block: 4px; }
@media (max-width: 1240px) {
  .p-chat main { grid-template-columns: 320px minmax(0, 1fr); } .to-side { display: inline-flex; } .home-l { display: flex; align-items: center; gap: 12px; padding: 0 16px 10px; } .home-l .ph { inline-size: 64px; block-size: 48px; flex: none; } .home-l b { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-sm); }
  .side { display: none; } .side:target { display: flex; position: fixed; z-index: 50; inset: 0 0 0 auto; inline-size: min(100%, 400px); box-shadow: var(--shadow-2); padding-block-end: calc(20px + env(safe-area-inset-bottom)); } [dir=rtl] .side:target { inset: 0 auto 0 0; } .side-x { display: inline-flex; align-self: flex-start; }
}
@media (max-width: 760px) {
  .p-chat { padding-block-end: 0; } .p-chat .top, .p-chat .tabbar, .p-chat .lists { display: none; }
  .p-chat main { grid-template-columns: minmax(0, 1fr); block-size: var(--vvh, 100dvh); } .chat-t { grid-area: 1 / 1; } .p-chat #live { grid-area: 2 / 1; } .foot { grid-area: 3 / 1; padding-block-end: env(safe-area-inset-bottom); }
  .chat-h { gap: 8px; padding: 4px 8px 4px 4px; min-block-size: 56px; } [dir=rtl] .chat-h { padding: 4px 4px 4px 8px; } .chat-h .back { display: inline-grid; inline-size: 44px; block-size: 44px; } .chat-h .av { display: none; } .dial-s .btn { inline-size: 44px; padding: 0; justify-content: center; } .dial-s .btn > span { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; } .home-l { padding: 0 16px 8px; }
  .thread { padding: 16px; } .msg { max-inline-size: 86%; } .reply { padding: 8px 12px 12px; } #sent { flex-wrap: wrap; gap: 8px; } #sent > p span { white-space: normal; overflow-wrap: anywhere; } #sent .btn { max-inline-size: 100%; } #sent .btn time { display: none; } #ai { flex-wrap: wrap; gap: 4px 12px; } #ai > .i { display: none; } #ai > p { flex: 1 1 100%; } #ai small { max-inline-size: none; } .write textarea { min-block-size: 44px; font-size: 16px; } .write .send { min-block-size: 44px; } .p-chat .toast { inset-block-end: calc(140px + env(safe-area-inset-bottom)); } .side:target { inline-size: 100%; }
}
`;

export const chatPage = {
  // The list beside the chat speaks its own page's words.
  texts: { ...INBOX_TEXTS, ...CHAT_TEXTS },
  errors: CHAT_ERRORS,
  styles: STYLES,
  script: '/dashboard/day-chat.js',
  async render(c) {
    const { t } = c;
    const show = showOf(c);
    const d = await c.openThread(c.id);
    if (!d) return { status: 404, title: t('inbox'), body: `<section class="box">${empty('message-circle', t('gone'), t('gone_2'))}<p class="rest"><a href="${esc(c.href('inbox'))}">${esc(t('back'))}</a></p></section>` };
    const part = (name, fn) => c.section(`chat.${name}`, fn, '');
    return {
      title: String(d.lead.name ?? '').trim() || t('no_name'),
      pageClass: 'p-chat',
      styles: `${d.tools.attach ? INBOX_FILES_CSS : ''}${d.tools.picker ? INBOX_PICKER_CSS : ''}`,
      top: `<div class="lists"><div><h2>${esc(t('inbox'))}</h2><div id="tabs" data-again>${part('tabs', () => listTabs(c, show))}</div></div><div id="chats" data-again>${part('list', () => chatList(c, { show, current: c.id }))}</div></div>${head(c, d, show)}`,
      body: threadBody(c, d),
      after: `<div class="foot"><button class="btn down" type="button" data-chat-down hidden>${icon('chevron-down')}${esc(t('new_below'))}</button><div id="sent" data-again role="status">${part('sent', () => sentBar(c, d, show))}</div><div id="ai" data-again>${part('assistant', () => aiStrip(c, d.lead))}</div>${flashOf(c, OK, CHAT_ERRORS)}${composer(c, d)}</div>
<aside class="side" id="side" data-again aria-label="${esc(t('details'))}">${side(c, d)}</aside>`,
    };
  },
};
