/**
 * Calls: every call to and from Bona, the phone line's and the website's, newest first, day by day. A line opens the call; a missed
 * one can be called back from here. The filter, the search, the pages and who may see which client are the old page's own (`callList` in routes.mjs).
 * Numbers in the list show their last four digits only, also one that stands in a summary.
 */
import { SHOWS } from '../../../calls.mjs';
import { box, personName, empty, esc, icon } from '../parts.mjs';
import { clock, dayStart, dayWord } from '../texts.mjs';
import { CALL_WORDS, durationWords, kindOf, reasonWords, webSaved } from '../call-words.mjs';
import { isOutbound, maskNumbers, notAnswered, staffName, CALLS_PAGE } from '../../render-calls.mjs';
import { dialTo, DIAL_TEXTS } from './chat.mjs';

export const CALLS_TEXTS = Object.freeze({
  ...DIAL_TEXTS, ...CALL_WORDS,
  f_all: ['All', 'الكل'], f_ai: ['Assistant', 'المساعد'], f_person: ['Person', 'شخص'], f_missed: ['Missed', 'الفائتة'], f_out: ['Outgoing', 'الصادرة'], f_phone: ['Phone', 'الهاتف'], f_web: ['Website', 'الموقع'], show: ['Which calls', 'أي المكالمات'],
  find: ['Name, number or words', 'اسم أو رقم أو كلمات'], find_go: ['Search', 'بحث'], clear: ['Clear', 'مسح'],
  by_ai: ['Answered by the assistant', 'رد عليها المساعد'], by_person: ['Answered by {name}', 'رد عليها {name}'], by_both: ['Answered by the assistant, then {name}', 'رد عليها المساعد ثم {name}'], by_us: ['Called by {name}', 'أجراها {name}'],
  member: ['A team member', 'أحد أعضاء الفريق'], n_declined: ['Declined recording', 'رفض التسجيل'], n_no_notice: ['Not recorded', 'لم تُسجَّل'],
  recording: ['Recording', 'تسجيل'], keep: ['Recordings stay for two years. A call on the website is kept as text only', 'تُحفظ التسجيلات سنتين. مكالمة الموقع تُحفظ نصًا فقط'],
  no_match: ['No calls match', 'لا توجد مكالمات مطابقة'], no_match_2: ['Try one word less, or a part of the number', 'احذف كلمة أو اكتب جزءًا من الرقم'],
  no_all: ['No calls yet', 'لا توجد مكالمات بعد'], no_ai: ['No calls the assistant answered', 'لا توجد مكالمات رد عليها المساعد'], no_person: ['No calls a person answered', 'لا توجد مكالمات رد عليها شخص'], no_out: ['No outgoing calls', 'لا توجد مكالمات صادرة'], no_missed: ['No missed calls', 'لا توجد مكالمات فائتة'], no_phone: ['No calls on the phone line', 'لا توجد مكالمات على خط الهاتف'], no_web: ['No calls from the website', 'لا توجد مكالمات من الموقع'],
  newer: ['Newer', 'الأحدث'], older: ['Older', 'الأقدم'], shown: ['{a}–{b} of {n}', '{a}–{b} من {n}'], pages: ['Pages', 'الصفحات'],
  gone: ['The calls and their recordings are deleted', 'حُذفت المكالمات وتسجيلاتها'],
  gone_left: ['The calls are deleted. Recordings not removed from the server yet: {n}. Nobody can open them, and the server tries again each day', 'حُذفت المكالمات. تسجيلات لم تُزل من الخادم بعد: {n}. لا يمكن لأحد فتحها، ويحاول الخادم مجددًا كل يوم'],
});


const STYLES = `
.find-c { display: flex; flex-wrap: wrap; gap: 8px; margin-block-end: 16px; } .find-c .field { flex: 1 1 220px; max-inline-size: 440px; }
.seg { display: inline-flex; flex-wrap: wrap; margin-block-end: 16px; gap: 2px; padding: 2px; border-radius: var(--r-row); background: var(--raised); }
.seg a { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-block-size: 32px; padding: 0 12px; border-radius: var(--r-ctl); color: var(--text-2); font-size: var(--fs-sm); font-weight: 500; white-space: nowrap; } .seg a:hover { color: var(--text); }
.seg a[aria-current] { background: var(--surface); color: var(--sel-t); box-shadow: 0 0 0 1px var(--accent); } .seg a bdi { font-weight: 400; }
.days { display: grid; gap: 20px; }
.crs { padding: 0 8px 8px; } .cr { display: flex; align-items: center; gap: 8px; } .cr + .cr { border-block-start: 1px solid var(--line); }
.cr-l { display: flex; flex: 1 1 0; min-inline-size: 0; align-items: flex-start; gap: 12px; padding: 12px 8px; border-radius: var(--r-row); } .cr-l:hover { background: var(--raised); }
.cr time { color: var(--text-2); font-size: var(--fs-sm); } .cr .st { display: flex; flex-wrap: wrap; gap: 0 12px; color: var(--text-2); font-size: var(--fs-sm); } .cr .st > span { display: inline-flex; align-items: center; gap: 4px; }
.cr .st > .took { display: block; min-inline-size: 0; }
.cr.missed .av, .cr.missed .st > :first-child { color: var(--attn); } .cr.missed .st > :first-child { font-weight: 500; } .cr .rec { color: var(--accent); font-weight: 500; }
.cr-a { display: grid; grid-template-columns: minmax(0, 1fr) 36px; align-items: center; gap: 4px; flex: none; inline-size: 176px; padding-inline-end: 8px; } .cr-a .dial-s { grid-column: 1; justify-items: end; } .cr-a .icon-btn { grid-column: 2; } .dial-s { display: grid; gap: 4px; } .hint { color: var(--text-2); font-size: var(--fs-sm); }
.pager { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-block-start: 16px; color: var(--text-2); } .foot { margin-block-start: 16px; color: var(--text-2); font-size: var(--fs-sm); }
@media (max-width: 760px) {
  .find-c .field { flex: 1 1 0; } .find-c .btn { min-block-size: 44px; }
  .seg { display: flex; } .seg a { flex: 1 1 auto; min-block-size: 44px; padding: 0 8px; }
  .cr { position: relative; flex-wrap: wrap; gap: 0; } .cr-l { flex: 1 0 100%; padding-inline-end: 52px; } .cr-a { display: flex; inline-size: auto; padding: 0; } .cr-a:empty { display: none; } .cr-a .icon-btn { position: absolute; inset-inline-end: 0; inset-block-start: 8px; inline-size: 44px; block-size: 44px; }
  .cr:has(.dial:not([hidden])) .cr-l { padding-block-end: 4px; } .cr:has(.dial:not([hidden])) .cr-a { padding: 0 8px 12px; padding-inline-start: 56px; }
}
`;

/** The list with this filter and this search, and with this page when one is named. */
const address = (c, { show, q }, page = null) => {
  const sp = new URLSearchParams({ ...(show === 'all' ? {} : { show }), ...(q ? { q } : {}), ...(page ? { page } : {}) });
  return `${c.href('calls')}${sp.size ? `?${sp}` : ''}`;
};

/** What a caller said, on one line, with the numbers in it cut to their last four digits. */
const shortSummary = (call) => (call.summary && !call.missed && call.kind !== 'web' ? [...maskNumbers(call.summary).replace(/\s+/g, ' ').trim()].slice(0, 160).join('') : '');

/** Who was on the other end: the client this person may see, else the last digits of the number. */
function who(t, call, lead) {
  if (lead) return personName(t, lead.name, call.caller_e164 ?? lead.phone_e164);
  if (call.kind === 'web') return esc(t('visitor'));
  return call.caller_e164 ? `<bdi dir="ltr">${esc(maskNumbers(call.caller_e164))}</bdi>` : esc(t('hidden_number'));
}

/** Who took the call, or who placed ours. A website call is always the assistant's, and one that nobody took names nobody. */
function whoTook(t, call) {
  const key = isOutbound(call) ? (call.staff_name ? 'by_us' : null) : call.kind === 'web' ? null : { ai: 'by_ai', person: 'by_person', both: 'by_both' }[call.answered];
  return key ? `<span class="took">${esc(t(key)).replace('{name}', () => `<bdi>${esc(staffName({ name: call.staff_name }) || t('member'))}</bdi>`)}</span>` : '';
}

const searchForm = (c, { show, q }) => `<form class="find-c" role="search" method="get" action="${esc(c.href('calls'))}">${show === 'all' ? '' : `<input type="hidden" name="show" value="${esc(show)}">`}<input class="field" type="search" name="q" value="${esc(q)}" maxlength="100" dir="auto" autocomplete="off" aria-label="${esc(c.t('find'))}" placeholder="${esc(c.t('find'))}"><button class="btn" type="submit">${icon('search')}${esc(c.t('find_go'))}</button>${
  q ? `<a class="btn" href="${esc(address(c, { show }))}">${esc(c.t('clear'))}</a>` : ''}</form>`;

function line(c, { call, lead }) {
  const { t } = c;
  const [sign, kind] = kindOf(call);
  const facts = [
    `<span>${esc(t(kind))}</span>`,
    call.missed || notAnswered(call) ? '' : `<span><bdi>${esc(durationWords(call.seconds, t.lang))}</bdi></span>`,
    whoTook(t, call),
    call.missed ? '' : `<span>${esc(reasonWords(t, call.end_reason) || (notAnswered(call) ? t('not_answered') : ''))}</span>`,
    call.kind === 'web' && webSaved(call) ? `<span>${esc(t('as_client'))}</span>` : '',
    call.has_audio ? `<span class="rec">${icon('play', 'sm')}${esc(t('recording'))}</span>` : ['declined', 'no_notice'].includes(call.audio_status) ? `<span>${esc(t(`n_${call.audio_status}`))}</span>` : '',
  ].join('');
  const said = shortSummary(call);
  const dial = call.missed && call.kind === 'phone' ? dialTo(c, { kind: 'call', id: call.call_id, phone: call.caller_e164, words: t('call_back') }) : '';
  const client = lead ? `<a class="icon-btn" href="${esc(c.href('client', lead.lead_id))}" aria-label="${esc(`${t('open_client')}: ${lead.name ?? t('no_name')}`)}" title="${esc(t('open_client'))}">${icon('user')}</a>` : '';
  return `<li class="cr${call.missed ? ' missed' : ''}" data-call="${esc(call.call_id)}"><a class="cr-l" href="${esc(c.href('call', call.call_id))}"><span class="av">${icon(sign)}</span><span class="grow"><span class="row1"><b>${who(t, call, lead)}</b><time>${clock(call.started)}</time></span><span class="st">${facts}</span>${
    said ? `<span class="sub" dir="auto">${esc(said)}</span>` : ''}</span></a><span class="cr-a">${dial}${client}</span></li>`;
}

export const callsPage = {
  texts: CALLS_TEXTS,
  styles: STYLES,
  render(c) {
    const { t, now } = c;
    const d = c.callList();
    const head = () => `<div class="page-h"><h1>${esc(t('calls'))}</h1></div>`;
    if (!d) return { title: t('calls'), status: 404, body: `${head()}${box({ id: 'none', title: t('calls'), body: empty('phone', t('no_all')) })}` };
    // While searching only the open filter has a count: what was found in it.
    const count = (s) => (!d.q ? c.calls.count(s) : s === d.show ? d.total : null);
    const tabs = SHOWS.map((s) => `<a href="${esc(address(c, { show: s, q: d.q }))}"${s === d.show ? ' aria-current="true"' : ''}>${esc(t(`f_${s}`))}${count(s) === null ? '' : ` <bdi>${esc(count(s).toLocaleString('en-US'))}</bdi>`}</a>`).join('');
    const days = Map.groupBy(d.rows, (r) => dayStart(r.call.started));
    const list = [...days].map(([day, rows]) => box({ id: `d${day}`, title: dayWord(t, day, now), body: `<ul class="crs">${rows.map((r) => line(c, r)).join('')}</ul>` })).join('');
    const pages = Math.max(1, Math.ceil(d.total / CALLS_PAGE));
    const from = (d.page - 1) * CALLS_PAGE + 1;
    const pager = pages > 1 ? `<nav class="pager" aria-label="${esc(t('pages'))}">${d.page > 1 ? `<a class="btn" href="${esc(address(c, d, d.page - 1))}">${icon('chevron-left', 'dir')}${esc(t('newer'))}</a>` : ''}<bdi>${esc(t('shown').replace('{a}', from).replace('{b}', from + d.rows.length - 1).replace('{n}', d.total))}</bdi>${
      d.page < pages ? `<a class="btn" href="${esc(address(c, d, d.page + 1))}">${esc(t('older'))}${icon('chevron-right', 'dir')}</a>` : ''}</nav>` : '';
    const said = d.ok !== 'deleted' ? '' : `<p class="flash" role="status">${esc(d.left ? t('gone_left').replace('{n}', d.left) : t('gone'))}</p>`;
    return {
      title: t('calls'),
      // The search stands above the part that is drawn again, so nothing is drawn over words somebody is typing.
      top: `${head()}${searchForm(c, d)}`,
      body: `<nav class="seg" aria-label="${esc(t('show'))}">${tabs}</nav>${said}${list ? `<div class="days">${list}</div>` : `<section class="box">${d.q ? empty('phone', t('no_match'), t('no_match_2')) : empty(d.show === 'missed' ? 'check-check' : 'phone', t(`no_${d.show}`))}</section>`}${pager}<p class="foot">${esc(t('keep'))}</p>`,
    };
  },
};
