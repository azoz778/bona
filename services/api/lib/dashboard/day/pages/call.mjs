/**
 * One call: the recording first, then what it was about, the homes, every word of it, and at the side the facts and what the
 * assistant saved. A website call has no summary of its own: the server's line only repeats the facts. The page is drawn once (`top`); after a change only its marked parts are drawn again, and never the player, so a
 * recording that plays goes on. Delete is the owner's, and it asks first.
 */
import { box, personName, homePhoto, homeTitle, empty, failedBox, postForm, esc, icon } from '../parts.mjs';
import { ERROR_TEXTS, clock, fullTime } from '../texts.mjs';
import { CALL_WORDS, durationWords, kindOf, reasonWords, webSaved } from '../call-words.mjs';
import { fullPhone } from '../../render.mjs';
import { isOutbound, notAnswered, staffName } from '../../render-calls.mjs';
import { dialTo, DIAL_TEXTS } from './chat.mjs';

export const CALL_TEXTS = Object.freeze({
  ...DIAL_TEXTS, ...CALL_WORDS,
  back: ['Calls', 'المكالمات'], recording: ['Recording', 'التسجيل'], summary: ['Summary', 'الملخص'], homes: ['Homes asked about', 'العقارات التي سأل عنها'], words: ['Every word', 'نص المكالمة'],
  facts: ['The call', 'المكالمة'], saved: ['Saved by the assistant', 'ما حفظه المساعد'],
  a_declined: ['The caller declined the recording', 'رفض المتصل التسجيل'], a_expired: ['Older than two years, deleted', 'أقدم من سنتين، حُذف'], a_missing: ['The line could not record this call', 'لم يتمكن الخط من تسجيل هذه المكالمة'],
  a_no_notice: ['The caller could not be told that calls are recorded, so nothing was recorded', 'تعذّر إبلاغ المتصل بأن المكالمات تُسجَّل، فلم يُسجَّل شيء'],
  a_failed: ['The recording could not be made', 'تعذّر إعداد التسجيل'], a_wait: ['The recording is on its way', 'التسجيل في الطريق'], a_none: ['No recording', 'لا يوجد تسجيل'],
  no_summary: ['No summary', 'لا يوجد ملخص'], no_homes: ['No home was named', 'لم يُذكر أي عقار'], no_words: ['No text of this call', 'لا يوجد نص لهذه المكالمة'], off_site: ['Not on the website now', 'غير معروض على الموقع الآن'], on_site: ['On the website', 'على الموقع'],
  f_caller: ['Caller', 'المتصل'], f_called: ['Number called', 'الرقم المتصَل به'], f_client: ['Client', 'العميل'], f_time: ['Time', 'الوقت'], f_length: ['Length', 'المدة'], f_end: ['How it ended', 'كيف انتهت'], f_lang: ['Language', 'اللغة'],
  f_page: ['Page', 'الصفحة'], f_line: ['Line', 'الخط'], f_by: ['Called by', 'المتصِل من الفريق'], f_person: ['Person on the call', 'من كان على الخط'], f_id: ['Call id', 'رقم المكالمة'],
  paused: ['The line was paused', 'كان الخط موقوفًا'], took_over: ['Took over from the assistant', 'أكمل المكالمة بدل المساعد'], answered: ['Answered the call', 'رد على المكالمة'], member: ['A team member', 'أحد أعضاء الفريق'],
  l_arabic: ['Arabic', 'العربية'], l_english: ['English', 'الإنجليزية'],
  d_name: ['Name', 'الاسم'], d_need: ['Wants', 'يريد'], d_property_type: ['Type', 'النوع'], d_area: ['Area', 'الحي'], d_budget: ['Budget', 'الميزانية'], d_timing: ['When', 'متى'],
  d_viewing_times: ['Viewing times, to confirm', 'أوقات المعاينة، بانتظار التأكيد'], d_callback_number: ['Call back on', 'رقم معاودة الاتصال'], d_notes: ['Notes', 'ملاحظات'],
  nothing: ['Nothing was saved', 'لم يُحفظ شيء'], find_client: ['The client is in the pipeline', 'العميل موجود في الصفقات'],
  r_bona: ['Bona', 'بونا'], r_caller: ['Caller', 'المتصل'], r_visitor_w: ['Visitor', 'الزائر'],
  del: ['Delete', 'حذف'], del_why: ['For a person who asks to have their calls removed', 'لمن يطلب حذف مكالماته'], del_one: ['Delete this call', 'حذف هذه المكالمة'], del_all: ['Delete every call from this person', 'حذف كل مكالمات هذا الشخص'],
  del_one_q: ['The call, its text and its recording go. This cannot be undone', 'تُحذف المكالمة ونصها وتسجيلها. لا يمكن التراجع عن ذلك'],
  del_all_q: ['All {n} calls from this number and this person’s website calls go, with their text and recordings. This cannot be undone', 'تُحذف كل المكالمات ({n}) من هذا الرقم ومكالمات هذا الشخص على الموقع، مع نصوصها وتسجيلاتها. لا يمكن التراجع عن ذلك'],
  del_go: ['Yes, delete it', 'نعم، احذفها'], del_all_go: ['Yes, delete all {n}', 'نعم، احذفها كلها ({n})'], del_t: ['Deleted', 'تم الحذف'],
  del_hidden: ['Calls from a hidden number are never part of “every call from this person”. Delete each one on its own page', 'مكالمات الرقم المخفي لا تدخل ضمن "كل مكالمات هذا الشخص". احذف كل واحدة من صفحتها'],
  del_client: ['Only calls are deleted here: the saved client stays, with their name, number and wishes', 'تُحذف المكالمات فقط: يبقى ملف العميل باسمه ورقمه وطلباته'],
  er_failed: ['Not deleted. Try again', 'لم تُحذف. حاول مجددًا'], er_count: ['Not deleted: the number of calls has changed. Look at it, then press again', 'لم تُحذف: تغيّر عدد المكالمات. راجعه ثم اضغط مجددًا'], gone_c: ['This call is not here', 'هذه المكالمة غير موجودة هنا'], gone_c_2: ['It was deleted, or the address is not right', 'حُذفت أو أن العنوان غير صحيح'],
});

const STYLES = `
.crumb { display: inline-flex; align-items: center; gap: 4px; min-block-size: 36px; margin-block-start: -8px; color: var(--text-2); } .crumb:hover { color: var(--text); }
.co { display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 20px 24px; align-items: start; } .co > div { display: grid; gap: 20px; min-inline-size: 0; }
.co-h { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; } .co-h .av { inline-size: 52px; block-size: 52px; } .co-h .av .i { inline-size: 24px; block-size: 24px; } .co-h .grow { flex: 1 1 220px; } .co-h h1 { overflow-wrap: anywhere; } .co-h .sub { white-space: normal; } .co-h .acts { margin: 0; }
.co-h.missed .av { color: var(--attn); } .hint { color: var(--text-2); font-size: var(--fs-sm); } .dial-s { display: grid; gap: 4px; }
.pad-t { padding: 0 16px 16px; white-space: pre-wrap; overflow-wrap: anywhere; text-align: -webkit-match-parent; text-align: match-parent; } #rec audio { display: block; inline-size: calc(100% - 32px); margin: 0 16px 16px; } .none { padding: 0 16px 16px; color: var(--text-2); }
.facts { display: grid; gap: 10px; margin: 0; padding: 0 16px 16px; } .facts > div { display: grid; grid-template-columns: 112px minmax(0, 1fr); gap: 8px; } .facts dt { color: var(--text-2); font-size: var(--fs-sm); } .facts dd { margin: 0; overflow-wrap: anywhere; } .facts a:hover { text-decoration: underline; } .facts a { color: var(--accent); }
.hm { padding: 0 16px 8px; } .hm li { display: flex; align-items: center; gap: 12px; padding-block: 10px; border-block-start: 1px solid var(--line); } .hm li:first-child { border: 0; } .hm .ph { flex: none; inline-size: 72px; aspect-ratio: 4 / 3; border-radius: var(--r-ctl); } .hm .grow { display: grid; } .hm b { font-weight: 500; } .hm a:hover b { text-decoration: underline; }
.say { display: grid; gap: 16px; margin: 0; padding: 0 16px 16px; list-style: none; } .say li { display: grid; gap: 2px; max-inline-size: 68ch; } .say .by { display: flex; gap: 8px; color: var(--text-2); font-size: var(--fs-sm); } .say .by b { font-weight: 500; color: var(--text); } .say .bona b { color: var(--accent); } .say p { overflow-wrap: anywhere; white-space: pre-wrap; text-align: -webkit-match-parent; text-align: match-parent; }
#del .hint { padding: 0 16px 12px; } #del .acts { flex-direction: column; align-items: stretch; margin: 0; padding: 0 16px 16px; } #del .when > .btn { inline-size: 100%; justify-content: center; } #del .when .hint { padding: 8px 0 0; } #del .when[open] { padding-block-end: 4px; } .btn.danger { color: var(--attn); }
@media (max-width: 1100px) { .co { grid-template-columns: minmax(0, 1fr); } .co > div { display: contents; } .co > div > * { order: 3; min-inline-size: 0; } #head { order: 0; } #rec { order: 1; } #sum { order: 2; } #words { order: 4; } #del { order: 5; } }
@media (max-width: 760px) { .crumb { min-block-size: 44px; } .co-h .acts { inline-size: 100%; } .co-h .acts > * { flex: 1 1 auto; } .co-h .dial-s .btn { inline-size: 100%; } .hm li > a.btn { min-inline-size: 44px; } }
`;

const LISTEN = { declined: 'a_declined', no_notice: 'a_no_notice', expired: 'a_expired', missing: 'a_missing', failed: 'a_failed', ok: 'a_wait', pending: 'a_wait' };
const SAVED = ['name', 'need', 'property_type', 'area', 'budget', 'timing', 'viewing_times', 'callback_number', 'notes'];
const own = (v) => (v === null || v === undefined || v === '' ? '' : `<bdi>${esc(v)}</bdi>`);
const list = (t, rows) => rows.filter(([, html]) => html).map(([key, html]) => `<div><dt>${esc(t(key))}</dt><dd>${html}</dd></div>`).join('');
const none = (words) => `<p class="none">${esc(words)}</p>`;

/** The other person: the client this person may see, else the whole number (the old page shows it to every member too). */
const number = (t, call) => (call.kind === 'web' ? esc(t('visitor')) : call.caller_e164 ? `<bdi dir="ltr">${esc(fullPhone(call.caller_e164))}</bdi>` : esc(t('hidden_number')));

function head(c, { call, lead }) {
  const { t } = c;
  const [sign, kind] = kindOf(call);
  const dial = call.kind === 'phone' ? dialTo(c, { kind: 'call', id: call.call_id, phone: call.caller_e164, words: t(isOutbound(call) ? 'call_again' : 'call_back') }) : '';
  const client = lead ? `<a class="btn" href="${esc(c.href('client', lead.lead_id))}">${icon('user')}${esc(t('open_client'))}</a>` : '';
  return `<header class="co-h${call.missed ? ' missed' : ''}" id="head" data-again><span class="av">${icon(sign)}</span><div class="grow"><h1>${lead && String(lead.name ?? '').trim() ? personName(t, lead.name) : number(t, call)}</h1><span class="sub">${esc(t(kind))} · <bdi>${esc(fullTime(call.started, c.now, t.lang))}</bdi></span></div><div class="acts">${dial}${client}</div></header>`;
}

function recording(c, { call }) {
  const { t } = c;
  if (call.kind !== 'phone' || call.missed) return '';
  if (call.has_audio) return box({ id: 'rec', title: t('recording'), body: `<audio controls preload="none" src="/dashboard/calls/${encodeURIComponent(call.call_id)}/audio" aria-label="${esc(t('recording'))}"></audio>` });
  return box({ id: 'rec', title: t('recording'), body: none(t(LISTEN[call.audio_status] ?? 'a_none')), again: true });
}

function homesBox(c, { homes }) {
  const { t } = c;
  const rows = homes.map((h) => {
    const listing = c.homeOf(h.id);
    const words = `<b dir="auto">${esc(listing ? homeTitle(listing, t.lang) : h.id)}</b><span class="hint">${listing ? `<bdi>${esc(h.id)}</bdi>` : esc(t('off_site'))}</span>`;
    return `<li>${homePhoto(t, listing, { alt: '' })}${listing ? `<a class="grow" href="${esc(c.href('listing', h.id))}">${words}</a>` : `<span class="grow">${words}</span>`}${
      h.url ? `<a class="btn" href="${esc(h.url)}" target="_blank" rel="noreferrer" aria-label="${esc(`${t('on_site')}: ${h.id}`)}" title="${esc(t('on_site'))}">${icon('external-link')}</a>` : ''}</li>`;
  }).join('');
  return box({ id: 'homes', title: t('homes'), body: rows ? `<ul class="hm">${rows}</ul>` : none(t('no_homes')), again: true });
}

function everyWord(c, { call }) {
  const { t } = c;
  const them = t(call.kind === 'web' ? 'r_visitor_w' : 'r_caller');
  const rows = (call.turns ?? []).map((x) => `<li${x.role === 'assistant' ? ' class="bona"' : ''}><span class="by"><b>${esc(x.role === 'assistant' ? t('r_bona') : them)}</b>${Number.isFinite(x.t) ? `<bdi>${esc(durationWords(x.t, t.lang))}</bdi>` : ''}</span><p dir="auto">${esc(x.text)}</p></li>`).join('');
  return box({ id: 'words', title: t('words'), body: rows ? `<ol class="say">${rows}</ol>` : none(t('no_words')), again: true });
}

const langWord = (t, language) => own(language === 'Arabic' ? t('l_arabic') : language === 'English' ? t('l_english') : language);

function facts(c, { call, lead }) {
  const { t } = c;
  const { staff, paused } = call.details ?? {};
  const out = isOutbound(call);
  const name = `<bdi>${esc(staffName(staff) || t('member'))}</bdi>`;
  return box({ id: 'facts', title: t('facts'), again: true, body: `<dl class="facts">${list(t, [
    [out ? 'f_called' : 'f_caller', number(t, call)],
    ['f_client', lead ? `<a href="${esc(c.href('client', lead.lead_id))}">${personName(t, lead.name, lead.phone_e164)}</a>` : ''],
    ['f_length', esc(notAnswered(call) || call.missed ? t('not_answered') : durationWords(call.seconds, t.lang))],
    ['f_end', esc(reasonWords(t, call.end_reason))],
    ['f_lang', langWord(t, call.language)], ['f_page', call.page ? `<bdi dir="ltr">${esc(call.page)}</bdi>` : ''], ['f_line', paused ? esc(t('paused')) : ''],
    [out ? 'f_by' : 'f_person', out ? name : staff ? `${name}<br><span class="hint">${esc(t(staff.took_over ? 'took_over' : 'answered'))}</span>` : ''],
    ['f_id', `<bdi dir="ltr" class="hint">${esc(call.call_id)}</bdi>`],
  ])}</dl>` });
}

function savedBox(c, { call, lead }) {
  const { t } = c;
  const d = call.details ?? {};
  const rows = call.kind === 'web' ? '' : list(t, SAVED.map((k) => [`d_${k}`, own(d[k])]));
  const web = call.kind === 'web' && webSaved(call) ? `<p class="none">${esc(t('as_client'))}${lead ? '' : `. ${esc(t('find_client'))}`}</p>` : '';
  return box({ id: 'saved', title: t('saved'), again: true, body: rows ? `<dl class="facts">${rows}</dl>` : web || none(t('nothing')) });
}

/** The owner's delete: the button opens the question, and the button inside it deletes. */
function deleteBox(c, { call, lead }) {
  const { t } = c;
  if (c.me.role !== 'owner') return '';
  const all = call.caller_e164 || call.lead_id ? c.calls.callerCount(call.call_id) : 1;
  const ask = (words, question, go, scope) => `<details class="when"><summary class="btn danger">${esc(words)}</summary><p class="hint">${esc(question)}</p>${postForm({
    action: `/v1/admin/calls/${encodeURIComponent(call.call_id)}/delete`, fields: { scope, back: 'day', ...(scope === 'caller' ? { count: all } : {}) }, done: t('del_t'), go: `${c.href('calls')}?ok=deleted&left={left}`,
    body: `<button class="btn danger" type="submit">${icon('trash-2')}${esc(go)}</button>` })}</details>`;
  return box({ id: 'del', title: t('del'), again: true, body: `<p class="hint">${esc(t('del_why'))}</p><div class="acts">${ask(t('del_one'), t('del_one_q'), t('del_go'), 'call')}${
    all > 1 ? ask(t('del_all'), t('del_all_q').replace('{n}', all), t('del_all_go').replace('{n}', all), 'caller') : ''}</div>${call.kind === 'phone' && !call.caller_e164 ? `<p class="hint">${esc(t('del_hidden'))}</p>` : ''}${lead ? `<p class="hint">${esc(t('del_client'))}</p>` : ''}` });
}

export const callPage = {
  texts: CALL_TEXTS,
  styles: STYLES,
  errors: { ...ERROR_TEXTS, calls_changed: 'er_count' },
  render(c) {
    const { t } = c;
    const back = `<a class="crumb" href="${esc(c.href('calls'))}">${icon('chevron-left', 'dir')}${esc(t('back'))}</a>`;
    const d = c.openCall(c.id);
    if (!d) return { status: 404, title: t('gone_c'), body: `${back}<section class="box">${empty('phone', t('gone_c'), t('gone_c_2'))}</section>` };
    const part = (id, title, fn) => c.section(`call.${id}`, fn, failedBox(t, id, t(title)));
    const { call } = d;
    return {
      title: `${t(kindOf(call)[1])} ${clock(call.started)}`,
      body: '',
      top: `${back}${c.url.searchParams.get('error') ? `<p class="flash bad" role="alert">${esc(t(c.url.searchParams.get('error') === 'calls_changed' ? 'er_count' : 'er_failed'))}</p>` : ''}
<div class="co"><div>${c.section('call.head', () => head(c, d), `<h1>${esc(t(kindOf(call)[1]))}</h1>`)}${part('rec', 'recording', () => recording(c, d))}${call.kind === 'web' ? '' : box({ id: 'sum', title: t('summary'), body: call.summary ? `<p class="pad-t" dir="auto">${esc(call.summary)}</p>` : none(t('no_summary')), again: true })}${part('homes', 'homes', () => homesBox(c, d))}${part('words', 'words', () => everyWord(c, d))}</div>
<div>${part('facts', 'facts', () => facts(c, d))}${part('saved', 'saved', () => savedBox(c, d))}${part('del', 'del', () => deleteBox(c, d))}</div></div>`,
    };
  },
};
