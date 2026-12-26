/**
 * Numbers: how the business does, in three parts. Now (who waits, how fast the first answer is, where the clients stand), the last
 * days (against the same number of days before, with one chart), and all time (which source brings clients, and how sure that is).
 * The figures are the old Desk's own (stats.mjs); its task list and its waiting clients stand on Today and in the Pipeline.
 */
import { box, empty, failedBox, esc } from '../parts.mjs';
import { DAY_MS, count, moneyFull, waitText } from '../texts.mjs';
import { bar, bucketsOf, columns, table, CHART_STYLES, CHART_TEXTS } from '../charts.mjs';
import { minutesReadable, waitState } from '../../render.mjs';
import { STAGES } from '../../../db.mjs';
import { sourceWord } from './chat.mjs';

export const NUMBERS_TEXTS = Object.freeze({
  ...CHART_TEXTS,
  now: ['Now', 'الآن'], last: ['The last days', 'الأيام الأخيرة'], ever: ['All time', 'منذ البداية'], pick: ['How many days', 'عدد الأيام'], days: ['{n} days', '{n} يومًا'], days_few: ['{n} days', '{n} أيام'],
  n_wait: ['Waiting for a first reply', 'بانتظار أول رد'], n_longest: ['Longest {w}', 'الأطول {w}'], n_overday: ['{n} over a day', '{n} منذ أكثر من يوم'], n_none: ['Everyone had a reply', 'تم الرد على الجميع'],
  n_open: ['Open clients', 'عملاء مفتوحون'], n_book: ['{n} in the book', '{n} في السجل'],
  n_reply: ['First reply, half are faster', 'أول رد، نصفها أسرع من ذلك'], n_measured: ['Measured on {n} clients', 'محسوب على {n} عميل'], n_slow: ['1 in 10 waits longer than {w}', 'واحد من كل 10 ينتظر أكثر من {w}'], n_slowest: ['The slowest took {w}', 'أبطأ رد استغرق {w}'], n_unmeasured: ['No client has both a message and a reply yet', 'لا يوجد عميل لديه رسالة ورد بعد'],
  u_min: ['min', 'دقيقة'], u_hour: ['hour', 'ساعة'], u_hours: ['hours', 'ساعة'], u_day: ['day', 'يوم'], u_days: ['days', 'يوم'],
  w_leads: ['New clients', 'عملاء جدد'], w_viewings: ['Reached a viewing', 'وصلوا إلى معاينة'], w_wa_clicks: ['WhatsApp taps on the site', 'نقرات واتساب على الموقع'], w_sessions: ['Visits to the site', 'زيارات الموقع'],
  more: ['{n} more than the {d} before', 'أكثر بـ {n} من الـ {d} السابقة'], fewer: ['{n} fewer than the {d} before', 'أقل بـ {n} من الـ {d} السابقة'], same: ['The same as the {d} before', 'مثل الـ {d} السابقة'],
  chart_day: ['New clients and viewings per day', 'العملاء الجدد والمعاينات يوميًا'], chart_week: ['New clients and viewings per week', 'العملاء الجدد والمعاينات أسبوعيًا'], nothing: ['Nothing in these days yet', 'لا شيء في هذه الأيام بعد'],
  funnel: ['From a tap to a viewing', 'من النقرة إلى المعاينة'], loose: ['In these days', 'في هذه الأيام'], f_tap: ['Tapped WhatsApp on the site', 'نقروا واتساب على الموقع'], f_lead: ['Became a client', 'أصبحوا عملاء'], f_view: ['Reached a viewing', 'وصلوا إلى معاينة'],
  f_gap: ['{n} more taps than clients', 'النقرات أكثر من العملاء بـ {n}'], f_most: ['Not one path: {a} clients came against {b} taps, so most did not come by a tap on the site', 'ليس مسارًا واحدًا: {a} عميل مقابل {b} نقرة، فأغلبهم لم يأتِ بنقرة على الموقع'],
  f_some: ['Not one path: {a} clients came against {b} taps, so some did not come by a tap on the site', 'ليس مسارًا واحدًا: {a} عميل مقابل {b} نقرة، فبعضهم لم يأتِ بنقرة على الموقع'], f_older: ['Not one path: a client from before these days can reach a viewing now', 'ليس مسارًا واحدًا: قد يصل عميل من قبل هذه الأيام إلى معاينة الآن'],
  stages: ['Where clients stand', 'أين يقف العملاء'], st_age: ['half for over {w}', 'نصفهم منذ أكثر من {w}'], st_one: ['for {w}', 'منذ {w}'], st_empty: ['Empty now: {s}', 'فارغة الآن: {s}'], none: ['No clients yet', 'لا يوجد عملاء بعد'],
  sources: ['Where clients come from', 'من أين يأتي العملاء'], src_note: ['Clients are counted by the visit they wrote from, “First visit” by the one that brought them the first time. The two need not be the same', 'العملاء محسوبون حسب الزيارة التي كتبوا منها، و"أول زيارة" حسب المصدر الذي جاء بهم أول مرة، وقد لا يتطابقان'],
  h_source: ['Source', 'المصدر'], h_leads: ['Clients', 'العملاء'], h_first: ['First visit', 'أول زيارة'], h_taps: ['WhatsApp taps', 'نقرات واتساب'], h_spend: ['Spend', 'الإنفاق'], h_cost: ['Cost per client', 'تكلفة العميل'], direct: ['Direct', 'مباشر'],
  sure: ['How sure the source is', 'مدى دقة المصدر'], m_click_id: ['Certain, by the click id', 'مؤكد، برقم النقرة'], m_ref: ['Certain, by the code in the message', 'مؤكد، بالرمز في الرسالة'], m_keyword: ['By the words of the message', 'من نص الرسالة'], m_time_window: ['Guessed from the time', 'تخمين من الوقت'],
  m_ad_meta: ['Certain, from the ad itself', 'مؤكد، من الإعلان نفسه'], m_phone: ['By the phone number', 'برقم الهاتف'], m_form: ['From the form on the site', 'من نموذج الموقع'], m_concierge: ['From the assistant on the site', 'من مساعد الموقع'], m_own_number: ['Our own number', 'رقمنا نحن'],
  m_manual: ['Entered by hand', 'أُدخل يدويًا'], m_owner_outbound: ['We wrote first', 'نحن كتبنا أولًا'], m_owner_added: ['Added by us', 'أضفناه نحن'], m_owner_test: ['Our own test', 'تجربة منا'], m_reach: ['Bona wrote first', 'بونا كتبت أولًا'], m_unknown: ['Not known', 'غير معروف'],
  guess: ['{a} of {n} is a guess, not proof', '{a} من {n} تخمين وليس إثباتًا'], guesses: ['{a} of {n} are a guess, not proof', '{a} من {n} تخمين وليس إثباتًا'],
});

const STYLES = `${CHART_STYLES}
.nm { display: grid; gap: 32px; } .nm > section > .sec { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; margin-block-end: 12px; } .nm .tiles { margin: 0 0 12px; } .late b { color: var(--attn); }
.two { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 12px; align-items: start; } .pad { padding: 0 16px 16px; }
.rk { display: grid; gap: 14px; margin: 0; padding: 0 16px 16px; list-style: none; } .rk li { display: grid; gap: 6px; } .rk .row1 { align-items: baseline; } .rk .row1 b { font-weight: 400; white-space: normal; overflow-wrap: anywhere; } .rk .row1 > span { white-space: nowrap; } .rk strong { font-weight: 500; }
.stg { display: grid; grid-template-columns: repeat(auto-fit, minmax(132px, 1fr)); gap: 0; margin: 0; padding: 0 8px 8px; list-style: none; } .stg a { display: grid; padding: 8px; border-radius: var(--r-row); } .stg a:hover { background: var(--raised); } .stg b { font-size: 20px; font-weight: 500; }
.tb .src { display: grid; gap: 4px; } .tb .src .bar { max-inline-size: 220px; margin-block-start: 2px; }
@media (max-width: 980px) { .two { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 760px) { .tb .src .bar { max-inline-size: none; } .stg { grid-template-columns: 1fr 1fr; } .stg a { min-block-size: 44px; } }
`;

const fill = (words, values) => words.replace(/\{([a-z])\}/g, (all, k) => (Object.hasOwn(values, k) ? String(values[k]) : all));
const share = (part, all) => (all ? `${Math.round((part / all) * 100)}%` : '—');
const tile = (t, key, value, more, mark = '') => `<div${mark}><dt>${esc(t(key))}</dt><dd><b><bdi>${esc(value)}</bdi></b><span class="hint">${esc(more)}</span></dd></div>`;
/** `5.5 min`, `2.1 hours`: the old Desk's own rounding, in this language. */
const minutes = (t, m) => { const r = minutesReadable(m); return r ? `${r[0]} ${t(`u_${r[1]}`)}` : '—'; };
const CLOSED = ['won', 'lost'];

function nowTiles(c) {
  const { t, now } = c;
  const waits = c.waitingLeads().map((l) => waitState(l, now)).filter((w) => w.waiting).map((w) => w.ms ?? 0);
  const over = waits.filter((ms) => ms >= DAY_MS).length;
  const pipe = c.stats.pipeline();
  const all = pipe.reduce((s, p) => s + p.count, 0); const open = pipe.filter((p) => !CLOSED.includes(p.stage)).reduce((s, p) => s + p.count, 0);
  const speed = c.stats.responseTimes();
  return `<dl class="tiles" id="now">${tile(t, 'n_wait', count(waits.length), waits.length ? [fill(t('n_longest'), { w: waitText(waits.reduce((a, b) => Math.max(a, b), 0), t.lang) }), over ? fill(t('n_overday'), { n: count(over) }) : ''].filter(Boolean).join(' · ') : t('n_none'), over ? ' class="late"' : '')}${
    tile(t, 'n_open', count(open), fill(t('n_book'), { n: count(all) }))}${
    tile(t, 'n_reply', speed.count ? minutes(t, speed.median_min) : '—', speed.count ? `${fill(t('n_measured'), { n: count(speed.count) })} · ${fill(t(speed.count < 10 ? 'n_slowest' : 'n_slow'), { w: minutes(t, speed.p90_min) })}` : t('n_unmeasured'))}</dl>`;
}

function stages(c) {
  const { t } = c;
  const pipe = new Map(c.stats.pipeline().map((p) => [p.stage, p]));
  const [held, bare] = [STAGES.filter((s) => pipe.get(s)?.count), STAGES.filter((s) => !pipe.get(s)?.count)];
  if (!held.length) return box({ id: 'stages', title: t('stages'), body: empty('columns-3', t('none')) });
  const cells = held.map((s) => `<li><a href="${esc(`${c.href('pipeline')}?stage=${s}`)}"><span>${esc(t(`s_${s}`))}</span><b><bdi>${count(pipe.get(s).count)}</bdi></b><span class="hint">${esc(fill(t(pipe.get(s).count > 1 ? 'st_age' : 'st_one'), { w: waitText((pipe.get(s).median_age_h ?? 0) * 3_600_000, t.lang) }))}</span></a></li>`).join('');
  return box({ id: 'stages', title: t('stages'), link: [c.href('pipeline'), t('pipeline')], body: `<ul class="stg">${cells}</ul>${bare.length ? `<p class="hint pad">${esc(fill(t('st_empty'), { s: bare.map((s) => t(`s_${s}`)).join(t.lang === 'ar' ? '، ' : ', ') }))}</p>` : ''}` });
}

const DAYS = [7, 14, 30, 90];
const daysWord = (t, n) => fill(t(n >= 3 && n <= 10 ? 'days_few' : 'days'), { n });
const KEYS = ['leads', 'viewings', 'wa_clicks', 'sessions'];

function lastDays(c, days) {
  const { t } = c;
  const all = c.stats.overviewDaily(days * 2);
  const [before, rows] = [all.slice(0, -days), all.slice(-days)];
  const sum = (list, key) => list.reduce((s, d) => s + (Number(d[key]) || 0), 0);
  const n = Object.fromEntries(KEYS.map((k) => [k, sum(rows, k)]));
  const tiles = KEYS.map((k) => { const diff = n[k] - sum(before, k); return tile(t, `w_${k}`, count(n[k]), fill(t(diff > 0 ? 'more' : diff < 0 ? 'fewer' : 'same'), { n: count(Math.abs(diff)), d: daysWord(t, days) })); }).join('');
  const buckets = bucketsOf(rows[0].day, rows.at(-1).day);
  const title = t(days > 31 ? 'chart_week' : 'chart_day');
  const drawn = buckets.map((bucket) => { const mine = rows.filter((r) => r.day >= bucket.from && r.day <= bucket.to); return { bucket, values: [sum(mine, 'leads'), sum(mine, 'viewings')] }; });
  const chart = box({ id: 'chart', title, body: n.leads || n.viewings ? columns(t, { id: 'cols', title, series: [{ words: t('w_leads'), total: n.leads }, { words: t('w_viewings'), total: n.viewings }], rows: drawn, write: count }) : empty('chart-no-axes-column', t('nothing')) });
  return `<dl class="tiles" id="win">${tiles}</dl><div class="two">${chart}${funnel(c, n)}</div>`;
}

/** One path only while each step holds the next: who comes straight from an ad into WhatsApp never tapped on the site. */
function funnel(c, { wa_clicks: taps, leads, viewings }) {
  const { t } = c;
  const nests = taps >= leads && leads >= viewings;
  const top = Math.max(1, taps, leads, viewings);
  const rows = [['f_tap', taps], ['f_lead', leads], ['f_view', viewings]].map(([k, v]) => `<li><span class="row1"><b>${esc(t(k))}</b><span><strong>${count(v)}</strong>${nests && taps ? ` <span class="hint">${share(v, taps)}</span>` : ''}</span></span>${v ? bar(v / top) : '<span class="bar"></span>'}</li>`).join('');
  const hint = nests && leads < taps ? fill(t('f_gap'), { n: count(taps - leads) }) : leads > taps ? fill(t(leads > 2 * taps ? 'f_most' : 'f_some'), { a: count(leads), b: count(taps) }) : viewings > leads ? t('f_older') : '';
  return box({ id: 'funnel', title: t(nests ? 'funnel' : 'loose'), body: `<ol class="rk">${rows}</ol>${hint ? `<p class="hint pad">${esc(hint)}</p>` : ''}` });
}

function sources(c) {
  const { t } = c;
  const list = c.stats.sources();
  if (!list.length) return box({ id: 'sources', title: t('sources'), body: empty('users', t('none')) });
  const total = list.reduce((s, r) => s + r.last_touch_leads, 0); const most = Math.max(1, ...list.map((r) => r.last_touch_leads));
  const rows = list.map((r) => {
    const more = [r.medium !== '(none)' ? r.medium : null, r.campaign, r.campaign_id].filter((x) => x !== null && x !== undefined && x !== '');
    return [`<span class="src"><b dir="auto">${esc(r.source === '(direct)' ? t('direct') : sourceWord(r.source))}</b>${more.length ? `<span class="hint"><bdi>${esc(more.join(' · '))}</bdi></span>` : ''}${r.last_touch_leads ? bar(r.last_touch_leads / most) : ''}</span>`,
      `${count(r.last_touch_leads)} <span class="hint">${share(r.last_touch_leads, total)}</span>`, count(r.first_touch_leads), count(r.wa_clicks), esc(r.spend_sar ? moneyFull(r.spend_sar, t.lang) : '—'), esc(moneyFull(r.cpl, t.lang))];
  });
  return box({ id: 'sources', title: t('sources'), body: `<p class="hint pad">${esc(t('src_note'))}</p>${table({ heads: [{ w: t('h_source') }, ...['h_leads', 'h_first', 'h_taps', 'h_spend', 'h_cost'].map((k) => ({ w: t(k), n: true }))], rows })}` });
}

function sure(c) {
  const { t } = c;
  const list = c.stats.matchQuality();
  if (!list.length) return box({ id: 'sure', title: t('sure'), body: empty('users', t('none')) });
  const total = list.reduce((s, r) => s + r.count, 0);
  const word = (m) => (m === '(unknown)' ? t('m_unknown') : Object.hasOwn(NUMBERS_TEXTS, `m_${m}`) ? t(`m_${m}`) : m);
  const rows = list.map((r) => `<li><span class="row1"><b dir="auto">${esc(word(r.match_method))}</b><span><strong>${count(r.count)}</strong> <span class="hint">${share(r.count, total)}</span></span></span>${bar(r.count / total)}</li>`).join('');
  const guessed = list.find((r) => r.match_method === 'time_window')?.count ?? 0;
  return box({ id: 'sure', title: t('sure'), body: `<ul class="rk">${rows}</ul>${guessed ? `<p class="hint pad">${esc(fill(t(guessed === 1 ? 'guess' : 'guesses'), { a: count(guessed), n: count(total) }))}</p>` : ''}` });
}

export const numbersPage = {
  texts: NUMBERS_TEXTS,
  styles: STYLES,
  render(c) {
    const { t } = c;
    // As on the old Desk: any window of 1 to 90 days, 14 unless asked.
    const days = Math.max(1, Math.min(90, Math.floor(Number(c.url.searchParams.get('days'))) || 14));
    const part = (id, title, fn) => c.section(`numbers.${id}`, fn, failedBox(t, id, t(title)));
    const pick = (DAYS.includes(days) ? DAYS : [...DAYS, days].sort((a, b) => a - b)).map((n) => `<a href="${esc(`${c.href('numbers')}?days=${n}`)}"${n === days ? ' aria-current="true"' : ''}>${esc(daysWord(t, n))}</a>`).join('');
    const sec = (title, body, more = '') => `<section><div class="sec"><h2>${esc(t(title))}</h2>${more}</div>${body}</section>`;
    return {
      title: t('numbers'),
      body: `<div class="page-h"><h1>${esc(t('numbers'))}</h1></div><div class="nm">${sec('now', `${part('now', 'now', () => nowTiles(c))}${part('stages', 'stages', () => stages(c))}`)}
${sec('last', part('win', 'last', () => lastDays(c, days)), `<nav class="pick" id="days" aria-label="${esc(t('pick'))}">${pick}</nav>`)}
${sec('ever', `<div class="two">${part('sources', 'sources', () => sources(c))}${part('sure', 'sure', () => sure(c))}</div>`)}</div>`,
    };
  },
};
