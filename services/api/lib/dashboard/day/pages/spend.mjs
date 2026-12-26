/**
 * Ad spend: what the ads of the chosen dates cost and what came of it. The amounts, the clients behind a campaign and every rule about
 * an unknown (a dash, never 0) are the old page's own reads (`spendView` in routes.mjs); this page only shows them.
 */
import { box, empty, failedBox, postForm, esc, icon } from '../parts.mjs';
import { ERROR_TEXTS, DAY_MS, count, dayStart, moneyFull, stamp } from '../texts.mjs';
import { bar, bucketsOf, columns, dayWords, table, CHART_STYLES, CHART_TEXTS } from '../charts.mjs';
import { dayKey } from '../../stats.mjs';
import { flashOf } from './inbox.mjs';

export const SPEND_TEXTS = Object.freeze({
  ...CHART_TEXTS,
  range: ['Which dates', 'أي تواريخ'], q_7: ['7 days', '7 أيام'], q_30: ['30 days', '30 يومًا'], q_90: ['90 days', '90 يومًا'], q_month: ['This month', 'هذا الشهر'], from: ['From', 'من'], to: ['To', 'إلى'], show: ['Show', 'عرض'],
  s_spend: ['Spent in these dates', 'الإنفاق في هذه التواريخ'], s_tied: ['Clients tied to a campaign', 'عملاء مرتبطون بحملة'], s_tied_2: ['{a} of {n} clients', '{a} من {n} عميل'], s_open: ['Clients without a campaign', 'عملاء بلا حملة'], s_open_2: ['Shown as they are, never guessed', 'تظهر كما هي دون تخمين'],
  s_fresh: ['Newest imported amount', 'أحدث مبلغ مستورد'], s_fresh_none: ['Nothing imported yet', 'لم يُستورد شيء بعد'], s_entries: ['{n} entries', '{n} إدخال'],
  c_day: ['Spend per day', 'الإنفاق اليومي'], c_week: ['Spend per week', 'الإنفاق الأسبوعي'], c_month: ['Spend per month', 'الإنفاق الشهري'], c_year: ['Spend per year', 'الإنفاق السنوي'], amount: ['Spend', 'الإنفاق'],
  roi: ['What each campaign brought', 'نتائج كل حملة'], ever: ['Cost per client, all time', 'تكلفة العميل، منذ البداية'], entries: ['Entries', 'الإدخالات'],
  h_campaign: ['Campaign', 'الحملة'], h_clicks: ['Clicks', 'النقرات'], h_seen: ['Times shown', 'مرات الظهور'], h_leads: ['Clients', 'العملاء'], h_good: ['Qualified', 'المؤهلون'], h_won: ['Won', 'الصفقات الناجحة'], h_sales: ['Sales value', 'قيمة المبيعات'], h_cost: ['Cost per client', 'تكلفة العميل'], h_back: ['Return per riyal', 'العائد لكل ريال'], h_day: ['Day', 'اليوم'], h_do: ['Correct', 'تصحيح'],
  no_campaign: ['Without a campaign', 'بلا حملة'], no_name: ['No name', 'بلا اسم'], mismatch: ['The platform names do not match', 'أسماء المنصات غير متطابقة'], unmatched: ['No client matched: check the UTM source', 'لم يُطابق أي عميل: راجع مصدر UTM'],
  roi_note: ['A dash means not known. The return stays empty until a won client has a value', 'الشرطة تعني غير معروف. يبقى العائد فارغًا حتى تُسجَّل قيمة لصفقة ناجحة'],
  no_spend: ['No spend in these dates', 'لا يوجد إنفاق في هذه التواريخ'], no_roi: ['No campaign and no client in these dates', 'لا حملات ولا عملاء في هذه التواريخ'], no_ever: ['No spend recorded yet', 'لا يوجد إنفاق مسجل بعد'],
  add: ['Add spend', 'إضافة إنفاق'], fix: ['Correct this amount', 'تصحيح هذا المبلغ'], correct: ['Correct', 'تصحيح'], save: ['Save', 'حفظ'],
  f_day: ['Day', 'اليوم'], f_platform: ['Platform', 'المنصة'], f_id: ['Campaign id (utm_id)', 'رقم الحملة (utm_id)'], f_name: ['Campaign name', 'اسم الحملة'], f_amount: ['Spend in SAR', 'الإنفاق بالريال'], f_clicks: ['Clicks', 'النقرات'], f_seen: ['Times shown', 'مرات الظهور'],
  f_note: ['The same day, platform and campaign id replace the amount that is there', 'نفس اليوم والمنصة ورقم الحملة يستبدل المبلغ المسجل'],
  f_fixed: ['These name the entry and stay as they are', 'هذه تحدد الإدخال وتبقى كما هي'],
  t_saved: ['Spend saved', 'حُفظ الإنفاق'], er_bad: ['Not saved. It needs a day, a platform and an amount of 0 or more', 'لم يُحفظ. يلزم يوم ومنصة ومبلغ لا يقل عن 0'],
  p_meta: ['Meta', 'ميتا'], p_google: ['Google', 'جوجل'], p_snapchat: ['Snapchat', 'سناب شات'], p_tiktok: ['TikTok', 'تيك توك'], p_other: ['Other', 'أخرى'],
});
/** The parts that say so when they could not be read. */
const TITLE = { sums: 's_spend', chart: 'c_day', roi: 'roi', ever: 'ever', entries: 'entries' };
const PLATFORMS = ['meta', 'google', 'snapchat', 'tiktok', 'other'];
const ERRORS = { ...ERROR_TEXTS, bad_request: 'er_bad' };

const STYLES = `${CHART_STYLES}
.range { display: flex; flex-wrap: wrap; align-items: end; gap: 12px 16px; margin-block-end: 16px; } .range form { display: flex; align-items: end; gap: 8px; } .range label { display: grid; gap: 4px; color: var(--text-2); font-size: var(--fs-sm); } .range .field { color: var(--text); }
.sp { display: grid; gap: 20px; } .sp .none { padding: 0 16px 16px; color: var(--text-2); } #add { scroll-margin-block-start: calc(var(--top) + 12px); } #add[open] { padding: 16px; border: 1px solid var(--line-2); border-radius: var(--r-card); background: var(--surface); } #add form { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px 8px; } #add :is(.hint, .key, .btn[type=submit]) { grid-column: 1 / -1; } #add .key b { display: block; overflow-wrap: anywhere; } #add .btn[type=submit] { justify-self: start; min-inline-size: 96px; }
@media (max-width: 760px) { .range > .pick { flex: 1 0 100%; } .range form { flex: 1 0 100%; } .range label { flex: 1 1 0; min-inline-size: 0; } .range .field { inline-size: 100%; } .page-h > #add:not([open]) { flex: none; } #add form { grid-template-columns: repeat(2, minmax(0, 1fr)); } #add label:has([name=campaign_name]) { grid-column: 1 / -1; } #add .btn[type=submit] { justify-self: stretch; } }
`;

const platformWord = (t, p) => (PLATFORMS.includes(p) ? t(`p_${p}`) : String(p ?? ''));
/** A row of the ledger as one address part: its day, platform and campaign id are its key. */
const keyOf = (r) => `${r.day}~${r.platform}~${r.campaign_id ?? ''}`;
const withDates = (c, d, more = {}) => `${c.href('spend')}?${new URLSearchParams({ from: d.fromDay, to: d.toDay, ...more })}`;

function campaignCell(t, r, note = '') {
  const id = String(r.campaign_id ?? '').trim();
  const name = r.bucket === 'unknown' || (!id && !r.campaign_name) ? t('no_campaign') : r.campaign_name ?? (id || t('no_name'));
  const sub = r.bucket === 'unknown' ? '' : `<span class="hint">${esc(platformWord(t, r.platform))}${id ? ` · <bdi>${esc(id)}</bdi>` : ''}</span>`;
  return `<b dir="auto">${esc(name)}</b>${sub}${note ? `<span class="warn">${esc(note)}</span>` : ''}`;
}

function dates(c, d) {
  const { t, now } = c;
  const today = dayKey(now);
  const ready = [['7', 6], ['30', 29], ['90', 90]].map(([k, back]) => [k, dayKey(now - back * DAY_MS)]);
  ready.push(['month', `${today.slice(0, 8)}01`]);
  const on = d.toDay === today ? ready.find(([, from]) => from === d.fromDay)?.[0] : null;
  const links = ready.map(([k, from]) => `<a href="${esc(`${c.href('spend')}?from=${from}&to=${today}`)}"${k === on ? ' aria-current="true"' : ''}>${esc(t(`q_${k}`))}</a>`).join('');
  const field = (name, value) => `<label>${esc(t(name))}<input class="field" type="date" name="${name}" value="${esc(value)}"></label>`;
  return `<div class="range" id="range"><nav class="pick" aria-label="${esc(t('range'))}">${links}</nav><form method="get" action="${esc(c.href('spend'))}">${field('from', d.fromDay)}${field('to', d.toDay)}<button class="btn" type="submit">${esc(t('show'))}</button></form></div>`;
}

function sums(c, { roi, rows }) {
  const { t, now } = c;
  const { coverage, totals } = roi;
  const tile = (key, value, more, mark = '') => `<div${mark}><dt>${esc(t(key))}</dt><dd><b><bdi>${esc(value)}</bdi></b><span class="hint">${more}</span></dd></div>`;
  return `<dl class="tiles" id="sums">${tile('s_spend', moneyFull(totals.spend_sar, t.lang), esc(t('s_entries').replace('{n}', count(rows.length))))}${
    tile('s_tied', `${count(coverage.percent)}%`, esc(t('s_tied_2').replace('{a}', count(coverage.attributed)).replace('{n}', count(coverage.total))))}${
    tile('s_open', count(totals.unknown_leads), esc(t('s_open_2')))}${tile('s_fresh', roi.spend_freshness ? stamp(t, roi.spend_freshness, now) : '—', !roi.spend_freshness ? esc(t('s_fresh_none')) : roi.spend_freshness >= dayStart(now) ? esc(t('today')) : '')}</dl>`;
}

const cents = (n) => Math.round(n * 100) / 100;

function chart(c, { rows, roi, fromDay, toDay }) {
  const { t } = c;
  if (!rows.length) return box({ id: 'chart', title: t('c_day'), body: empty('megaphone', t('no_spend')) });
  const days = Math.round((Date.parse(toDay) - Date.parse(fromDay)) / DAY_MS) + 1;
  const title = t(days <= 31 ? 'c_day' : days <= 183 ? 'c_week' : days <= 1100 ? 'c_month' : 'c_year');
  const names = [...new Set(rows.map((r) => platformWord(t, r.platform)))].sort();
  const drawn = bucketsOf(fromDay, toDay).map((bucket) => {
    const mine = rows.filter((r) => r.day >= bucket.from && r.day <= bucket.to);
    // No entry is not 0 riyal: nobody may have entered or imported that day yet.
    const of = (list) => (list.length ? cents(list.reduce((s, r) => s + (Number(r.spend_sar) || 0), 0)) : null);
    return { bucket, values: [of(mine)], more: names.length > 1 ? names.map((n) => [n, of(mine.filter((r) => platformWord(t, r.platform) === n))]).filter(([, v]) => v !== null) : [] };
  });
  return box({ id: 'chart', title, body: columns(t, { id: 'cols', title, series: [{ words: t('amount'), total: roi.totals.spend_sar }], rows: drawn, write: (n) => moneyFull(n, t.lang), extra: names.length > 1 ? names : [] }) });
}

const num = (t, key) => ({ w: t(key), n: true });

function campaigns(c, { roi }) {
  const { t } = c;
  const rows = roi.campaigns.filter((r) => r.bucket !== 'unknown' || r.leads || r.spend_sar !== null || roi.campaigns.length > 1);
  if (!rows.length) return box({ id: 'roi', title: t('roi'), body: `<p class="none">${esc(t('no_roi'))}</p>` });
  const sar = (v) => esc(moneyFull(v, t.lang));
  return box({ id: 'roi', title: t('roi'), body: `${table({
    heads: [{ w: t('h_campaign') }, ...['amount', 'h_clicks', 'h_seen', 'h_leads', 'h_good', 'h_won', 'h_sales', 'h_cost', 'h_back'].map((k) => num(t, k))],
    rows: rows.map((r) => [campaignCell(t, r, !r.leads && r.unmatched_leads ? t('mismatch') : ''), sar(r.spend_sar), esc(count(r.clicks)), esc(count(r.impressions)), esc(count(r.leads)), esc(count(r.qualified_leads)), esc(count(r.won_leads)), sar(r.revenue_sar), sar(r.cpl), r.roas === null ? '—' : `<bdi dir="ltr">${esc(count(r.roas))}×</bdi>`]),
  })}<p class="none hint">${esc(t('roi_note'))}</p>` });
}

const fold = (id, title, body, open = false) => `<details class="box fold" id="${id}"${open ? ' open' : ''}><summary><h2>${esc(title)}</h2></summary>${body}</details>`;

function allTime(c, d) {
  const { t } = c;
  if (!d.campaigns.length) return fold('ever', t('ever'), `<p class="none">${esc(t('no_ever'))}</p>`);
  const most = Math.max(...d.campaigns.map((r) => r.spend_sar), 0) || 1;
  return fold('ever', t('ever'), table({
    heads: [{ w: t('h_campaign') }, ...['amount', 'h_clicks', 'h_seen', 'h_leads', 'h_cost'].map((k) => num(t, k))],
    rows: d.campaigns.map((r) => [`${campaignCell(t, r, !r.leads && r.unmatched_leads ? t('unmatched') : '')}${bar(r.spend_sar / most)}`, esc(moneyFull(r.spend_sar, t.lang)), esc(count(r.clicks)), esc(count(r.impressions)), esc(count(r.leads)), esc(moneyFull(r.cpl, t.lang))]),
  }));
}

function entries(c, d) {
  const { t } = c;
  if (!d.rows.length) return fold('entries', t('entries'), `<p class="none">${esc(t('no_spend'))}</p>`);
  const link = (r) => ({ all: true, html: `<a href="${esc(withDates(c, d, { fix: keyOf(r) }))}#add" aria-label="${esc(`${t('correct')}: ${dayWords(r.day, t.lang)} ${platformWord(t, r.platform)} ${r.campaign_name ?? r.campaign_id ?? ''}`.trim())}">${esc(t('correct'))}</a>` });
  return fold('entries', `${t('entries')} (${count(d.rows.length)})`, table({
    heads: [{ w: t('h_day') }, { w: t('h_campaign') }, ...['amount', 'h_clicks', 'h_seen'].map((k) => num(t, k)), { w: t('h_do') }],
    rows: d.rows.map((r) => [`<bdi>${esc(dayWords(r.day, t.lang))}</bdi>`, { all: true, html: campaignCell(t, r) }, esc(moneyFull(r.spend_sar, t.lang)), esc(count(r.clicks)), esc(count(r.impressions)), link(r)]),
  }));
}

/**
 * Add an amount, or correct one. An entry is known by its day, platform and campaign id, so a correction shows these and does not offer
 * them: another day would be a second entry beside the wrong one. Sent open, its panel is marked busy here: day.js marks only what is opened later.
 */
function addForm(c, d) {
  const { t } = c;
  const asked = c.url.searchParams.get('fix');
  const row = asked ? d.rows.find((r) => keyOf(r) === asked) ?? null : null;
  const v = row ?? { day: d.today, platform: 'meta' };
  const field = (key, name, more = '') => `<label>${esc(t(key))}<input class="field" name="${name}" value="${esc(v[name] ?? '')}" autocomplete="off"${more}></label>`;
  const options = PLATFORMS.map((p) => `<option value="${esc(p)}"${p === v.platform ? ' selected' : ''}>${esc(platformWord(t, p))}</option>`).join('');
  const named = row ? `<p class="key"><b><bdi>${esc(dayWords(row.day, t.lang))}</bdi> · ${esc(platformWord(t, row.platform))}${row.campaign_id ? ` · <bdi>${esc(row.campaign_id)}</bdi>` : ''}</b><span class="hint">${esc(t('f_fixed'))}</span></p>` : '';
  const form = postForm({
    action: '/v1/admin/spend', done: t('t_saved'), go: row ? withDates(c, d, { ok: '1' }) : null, fields: { back: 'day', from: d.fromDay, to: d.toDay, ...(row ? { day: row.day, platform: row.platform, campaign_id: row.campaign_id ?? '' } : {}) },
    body: `${row ? named : `${field('f_day', 'day', ' type="date" required')}<label>${esc(t('f_platform'))}<select class="field" name="platform">${options}</select></label>`}${field('f_amount', 'spend_sar', ' inputmode="decimal" required')}${row ? '' : field('f_id', 'campaign_id', ' maxlength="64" dir="ltr"')}${
      field('f_name', 'campaign_name', ' maxlength="200" dir="auto"')}${field('f_clicks', 'clicks', ' inputmode="numeric"')}${field('f_seen', 'impressions', ' inputmode="numeric"')}${row ? '' : `<p class="hint">${esc(t('f_note'))}</p>`}<button class="btn primary" type="submit">${esc(t('save'))}</button>`,
  });
  return `<details class="when" id="add"${row ? ' open data-bona-busy' : ''}><summary class="btn">${icon('plus')}${esc(t(row ? 'fix' : 'add'))}</summary>${form}</details>`;
}

export const spendPage = {
  texts: SPEND_TEXTS,
  styles: STYLES,
  errors: ERRORS,
  render(c) {
    const { t } = c;
    const d = c.spendView();
    const part = (name, fn) => c.section(`spend.${name}`, fn, Object.hasOwn(TITLE, name) ? failedBox(t, name, t(TITLE[name])) : '');
    return {
      title: t('spend'),
      body: `<div class="page-h"><h1>${esc(t('spend'))}</h1>${part('add', () => addForm(c, d))}</div>${flashOf(c, { 1: 't_saved' }, ERRORS)}${dates(c, d)}${part('sums', () => sums(c, d))}
<div class="sp">${part('chart', () => chart(c, d))}${part('roi', () => campaigns(c, d))}${part('ever', () => allTime(c, d))}${part('entries', () => entries(c, d))}</div>`,
    };
  },
};
