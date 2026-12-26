/**
 * What Ad spend and Numbers are drawn with: columns over time, a thin bar in a ranked list, a table that becomes cards on a phone.
 * HTML and CSS only: the page CSP takes no inline script, and none is needed. A column shows its numbers when it is pointed at,
 * tapped or focused; every number also stands in the table under the chart. Time runs with the reading direction.
 */
import { esc } from './parts.mjs';
import { DAY_MS } from './texts.mjs';

export const CHART_TEXTS = Object.freeze({ as_table: ['See it as a table', 'عرض كجدول'], date: ['Date', 'التاريخ'] });

/** A table as cards, a row each: the first cell on its own line, then the numbers with their heads, `across` in a line. */
const cardsOf = (tb, across) => `${tb}, ${tb} tbody { display: block; } ${tb} thead { display: none; } ${tb} tr { display: grid; grid-template-columns: repeat(${across}, minmax(0, 1fr)); gap: 8px 12px; padding: 12px 8px; } ${tb} tbody tr:hover { background: none; } ${tb} td { padding: 0; white-space: normal; } ${tb} td:first-child, ${tb} td.all { grid-column: 1 / -1; } ${tb} .n { text-align: start; overflow-wrap: anywhere; } ${tb} .n::before { content: attr(data-l); display: block; color: var(--text-2); font-size: var(--fs-xs); } ${tb} td a { display: inline-flex; align-items: center; min-block-size: 44px; margin-block: -10px; }`;

/** The two series colours: checked together on white (lightness, chroma, colour-blind distance, contrast). */
export const CHART_STYLES = `
:root { --c1: #00897b; --c2: #c4731a; }
.ch { margin: 0; padding: 0 16px 8px; } .ch-k { display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 0; padding: 0 0 12px; list-style: none; color: var(--text-2); font-size: var(--fs-sm); } .ch-k li { display: flex; align-items: center; gap: 8px; } .ch-k b { color: var(--text); font-weight: 500; }
.ch-k i, .ch-tip i { flex: none; inline-size: 12px; block-size: 3px; border-radius: 2px; background: var(--c1); } .ch .s2 { background: var(--c2); }
.ch-p { position: relative; block-size: 220px; margin-block-start: 8px; margin-inline-start: 44px; border-block-end: 1px solid var(--line-2); }
.ch-y { position: absolute; inset-inline: 0; border-block-start: 1px solid var(--line); } .ch-y span { position: absolute; inset-inline-end: calc(100% + 8px); inset-block-start: -8px; color: var(--text-2); font-size: var(--fs-xs); line-height: 16px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.ch-b { position: absolute; inset: 0; display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); }
.ch-c { position: relative; display: flex; align-items: flex-end; justify-content: center; gap: 2px; padding-inline: 1px; outline: 0; border-radius: var(--r-ctl) var(--r-ctl) 0 0; } .ch-c:hover, .ch-c:focus { background: var(--raised); } .ch-c:focus-visible { box-shadow: inset 0 0 0 2px var(--accent); }
.ch-c > i { flex: 1 1 0; max-inline-size: 24px; min-block-size: 2px; border-radius: 4px 4px 0 0; background: var(--c1); } .ch-c > i.no { visibility: hidden; }
.ch-tip { position: absolute; z-index: 5; inset-block-start: 0; inset-inline-start: calc(100% + 4px); display: none; min-inline-size: 132px; padding: 8px 12px; border: 1px solid var(--line-2); border-radius: var(--r-ctl); background: var(--surface); box-shadow: var(--shadow-1); font-size: var(--fs-sm); white-space: nowrap; pointer-events: none; } .ch-c.end .ch-tip { inset-inline: auto calc(100% + 4px); }
.ch-c:hover .ch-tip, .ch-c:focus .ch-tip { display: grid; gap: 2px; } .ch-b:hover .ch-c:focus:not(:hover) .ch-tip { display: none; } .ch-tip > b { color: var(--text-2); font-weight: 400; } .ch-tip > span { display: flex; align-items: center; gap: 8px; color: var(--text-2); } .ch-tip strong { color: var(--text); font-weight: 500; }
.ch-x { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); margin: 6px 0 0; margin-inline-start: 44px; block-size: 20px; color: var(--text-2); font-size: var(--fs-xs); } .ch-x span { display: flex; justify-content: center; white-space: nowrap; min-inline-size: 0; } .ch-x bdi { flex: none; }
.fold > summary { display: flex; align-items: center; gap: 8px; min-block-size: 48px; padding: 0 16px; cursor: pointer; font-weight: 500; list-style: none; } .fold > summary::-webkit-details-marker { display: none; } .fold > summary::after { content: ''; margin-inline-start: auto; inline-size: 8px; block-size: 8px; border: solid var(--muted); border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); } .fold[open] > summary::after { transform: rotate(-135deg); }
.fold.ch-t { border-block-start: 1px solid var(--line); } .ch-t > summary { color: var(--text-2); font-size: var(--fs-sm); }
.tb-w { container-type: inline-size; overflow-x: auto; padding: 0 8px 8px; } .tb.wide td:first-child { min-inline-size: 132px; } .tb { inline-size: 100%; border-collapse: collapse; font-size: var(--fs-sm); } .tb th, .tb td { padding: 10px 8px; text-align: start; vertical-align: top; } .tb th { color: var(--text-2); font-weight: 400; white-space: nowrap; } .tb .n { text-align: end; font-variant-numeric: tabular-nums; white-space: nowrap; } .tb tbody tr { border-block-start: 1px solid var(--line); } .tb tbody tr:hover { background: var(--raised); }
.tb td b { display: block; font-size: var(--fs-base); font-weight: 500; overflow-wrap: anywhere; } .tb td .hint { display: block; overflow-wrap: anywhere; } .tb .warn { display: block; color: var(--attn); font-weight: 500; white-space: normal; } .tb td a { color: var(--accent); font-weight: 500; } .tb td a:hover { text-decoration: underline; } .hint { color: var(--text-2); font-size: var(--fs-sm); }
.tb td > .bar { margin-block-start: 8px; } .bar { display: block; block-size: 6px; border-radius: 3px; background: var(--raised); } .bar i { display: block; block-size: 100%; min-inline-size: 3px; border-radius: 3px; background: var(--c1); }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin: 0 0 20px; } .tiles > div { padding: 14px 16px; border: 1px solid var(--line-2); border-radius: var(--r-card); background: var(--surface); min-inline-size: 0; } .tiles dt { color: var(--text-2); font-size: var(--fs-sm); } .tiles dd { margin: 4px 0 0; } .tiles b { display: block; font-size: 24px; font-weight: 500; line-height: 1.3; overflow-wrap: anywhere; } .tiles .late b { color: var(--attn); }
.pick { display: inline-flex; gap: 2px; padding: 2px; border-radius: var(--r-row); background: var(--raised); } .pick a { display: inline-flex; align-items: center; justify-content: center; min-block-size: 32px; padding: 0 12px; border-radius: var(--r-ctl); color: var(--text-2); font-size: var(--fs-sm); font-weight: 500; white-space: nowrap; } .pick a:hover { color: var(--text); } .pick a[aria-current] { background: var(--surface); color: var(--sel-t); box-shadow: 0 0 0 1px var(--accent); }
@media (max-width: 760px) {
  .ch-p { block-size: 180px; } .ch-p, .ch-x { margin-inline-start: 36px; } .ch-x .odd bdi { display: none; } .ch-c { gap: 1px; } .ch-t > summary { min-block-size: 44px; }
  .tiles { grid-template-columns: 1fr 1fr; gap: 8px; } .tiles > div { padding: 12px; } .tiles b { font-size: 20px; } .tiles > div:last-child:nth-child(odd) { grid-column: 1 / -1; }
  .pick { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); inline-size: 100%; } .pick a { min-block-size: 44px; padding: 0 4px; white-space: normal; text-align: center; line-height: 1.2; }
  .ch-x span:last-child { justify-content: flex-end; }
}
@container (max-width: 920px) { ${cardsOf('.tb.wide', 5)} }
@container (max-width: 560px) { ${cardsOf('.tb.cards', 3)} }
@media (forced-colors: active) { .ch-c > i, .bar i, .ch-k i, .ch-tip i { forced-color-adjust: none; } }
`;

const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const MOST = 40;

/**
 * The columns for the days `from` to `to` (YYYY-MM-DD, both in): `[{ from, to }]`, oldest first, each day in exactly one. A day each
 * up to a month; 7 days each up to half a year, counted back from the last day so the newest is a whole week; then calendar months,
 * then years. Never more than 40: the first one then takes everything before.
 */
export function bucketsOf(from, to) {
  const [a, b] = [dayMs(from), dayMs(to)];
  const days = Math.round((b - a) / DAY_MS) + 1;
  const out = [];
  if (days <= 31) for (let d = a; d <= b; d += DAY_MS) out.push({ from: dayOf(d), to: dayOf(d) });
  else if (days <= 183) for (let end = b; end >= a; end -= 7 * DAY_MS) out.unshift({ from: dayOf(Math.max(a, end - 6 * DAY_MS)), to: dayOf(end) });
  else {
    const keep = days <= 1100 ? 7 : 4;
    for (let end = b; end >= a && out.length < MOST;) {
      const first = dayMs(`${dayOf(end).slice(0, keep)}${keep === 7 ? '-01' : '-01-01'}`);
      out.unshift({ from: dayOf(out.length === MOST - 1 ? a : Math.max(a, first)), to: dayOf(end) });
      end = first - DAY_MS;
    }
  }
  return out;
}

/** The top of the scale: the next round number, one whose half is whole too. */
export function niceTop(value) {
  if (!(value > 1)) return 1;
  const unit = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 4, 6, 8, 10].map((n) => n * unit).find((n) => n >= value);
}

const FORMAT = {
  en: { day: new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }), month: new Intl.DateTimeFormat('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }) },
  ar: { day: new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { day: 'numeric', month: 'short', timeZone: 'UTC' }), month: new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { month: 'short', year: '2-digit', timeZone: 'UTC' }) },
};
/** `24 Dec`; a month `Dec 26`; a year `2026`; a week `18 Dec – 24 Dec`. `short`: for the axis, where a week is its first day. */
export function bucketWords({ from, to }, lang, short = false) {
  const f = FORMAT[lang === 'ar' ? 'ar' : 'en'];
  const days = Math.round((dayMs(to) - dayMs(from)) / DAY_MS) + 1;
  if (days === 1) return f.day.format(dayMs(from));
  if (days <= 7) return short ? f.day.format(dayMs(from)) : `${f.day.format(dayMs(from))} – ${f.day.format(dayMs(to))}`;
  if (from.slice(0, 7) === to.slice(0, 7)) return f.month.format(dayMs(from));
  return from.slice(0, 4) === to.slice(0, 4) ? from.slice(0, 4) : short ? to.slice(0, 4) : `${from.slice(0, 4)} – ${to.slice(0, 4)}`;
}

/** `24 Dec 2026`, a day of the ledger. */
export const dayWords = (day, lang) => `${FORMAT[lang === 'ar' ? 'ar' : 'en'].day.format(dayMs(day))} ${day.slice(0, 4)}`;

const axis = (n) => (n >= 1_000_000 ? `${n / 1_000_000}M` : n >= 10_000 ? `${n / 1000}K` : n.toLocaleString('en-US'));

/** A table. `heads`: `{ w, n }` (words, a number column); `rows`: cells of ready HTML, or `{ html, all }` for one that takes a phone card's whole line. */
export function table({ heads, rows, cards = true, caption = '' }) {
  const td = (cell, i) => { const { html, all } = typeof cell === 'object' ? cell : { html: cell }; return `<td${heads[i].n ? ` class="n" data-l="${esc(heads[i].w)}"` : all ? ' class="all"' : ''}>${html}</td>`; };
  return `<div class="tb-w"><table class="tb${cards ? ' cards' : ''}${cards && heads.length > 7 ? ' wide' : ''}">${caption ? `<caption class="vh">${esc(caption)}</caption>` : ''}<thead><tr>${heads.map((h) => `<th scope="col"${h.n ? ' class="n"' : ''}>${esc(h.w)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map(td).join('')}</tr>`).join('')}</tbody></table></div>`;
}

/** A thin bar, `share` of the whole width (0 to 1). */
export const bar = (share) => `<span class="bar" aria-hidden="true"><i style="inline-size:${(Math.max(0, Math.min(1, share)) * 100).toFixed(1)}%"></i></span>`;

/**
 * Columns over time. `series`: `{ words, total }`, one or two, on one scale; `rows`: `{ bucket, values, more }`, a value for each series, and
 * `more` = `[words, number]` lines for the pointer and the table. `write` turns a number into words, and null (not known) into a dash.
 */
export function columns(t, { id, title, series, rows, write, extra = [] }) {
  const top = niceTop(Math.max(0, ...rows.flatMap((r) => r.values)));
  const ticks = [top, ...(Number.isInteger(top / 2) ? [top / 2] : [])];
  // At most seven dates under the columns, and every second of those on a phone.
  const step = Math.ceil(rows.length / 7);
  const named = rows.map((_, i) => ((rows.length - 1 - i) % step === 0 ? (rows.length - 1 - i) / step : null));
  const column = (r, i) => {
    const lines = [...series.map((s, k) => `<span>${series.length > 1 ? `<i class="s${k + 1}"></i>` : ''}<strong><bdi>${esc(write(r.values[k]))}</bdi></strong>${series.length > 1 ? esc(s.words) : ''}</span>`), ...(r.more ?? []).map(([w, n]) => `<span><bdi>${esc(write(n))}</bdi>${esc(w)}</span>`)].join('');
    const bars = r.values.map((v, k) => (v > 0 ? `<i class="s${k + 1}" style="block-size:${((v / top) * 100).toFixed(2)}%" data-v="${esc(v)}"></i>` : '<i class="no"></i>')).join('');
    return `<div class="ch-c${i >= rows.length / 2 ? ' end' : ''}" tabindex="-1">${bars}<span class="ch-tip"><b>${esc(bucketWords(r.bucket, t.lang))}</b>${lines}</span></div>`;
  };
  const words = `${title}. ${series.map((s) => `${s.words}: ${write(s.total)}`).join('. ')}`;
  const heads = [{ w: t('date') }, ...series.map((s) => ({ w: s.words, n: true })), ...extra.map((w) => ({ w, n: true }))];
  const lines = rows.toReversed().map((r) => [`<bdi>${esc(bucketWords(r.bucket, t.lang))}</bdi>`, ...r.values.map((v) => esc(write(v))), ...extra.map((w) => esc(write((r.more ?? []).find(([k]) => k === w)?.[1] ?? null)))]);
  return `<figure class="ch" id="${esc(id)}">${series.length > 1 ? `<ul class="ch-k">${series.map((s, k) => `<li><i class="s${k + 1}"></i>${esc(s.words)} <b><bdi>${esc(write(s.total))}</bdi></b></li>`).join('')}</ul>` : ''}<div class="ch-p" role="img" aria-label="${esc(words)}">${
    ticks.map((n) => `<span class="ch-y" style="inset-block-end:${(n / top) * 100}%"><span><bdi>${axis(n)}</bdi></span></span>`).join('')}<div class="ch-b">${rows.map(column).join('')}</div></div><div class="ch-x" aria-hidden="true">${
    rows.map((r, i) => `<span${named[i] !== null && named[i] % 2 ? ' class="odd"' : ''}>${named[i] === null ? '' : `<bdi>${esc(bucketWords(r.bucket, t.lang, true))}</bdi>`}</span>`).join('')}</div></figure><details class="fold ch-t" id="${esc(id)}-t"><summary>${esc(t('as_table'))}</summary>${table({ heads, rows: lines, cards: false, caption: title })}</details>`;
}
