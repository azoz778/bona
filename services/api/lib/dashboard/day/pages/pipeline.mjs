/**
 * Pipeline: every client by stage. On a computer a board, one column per stage; on a phone one stage at a time, with a switch that
 * shows all eight and their counts. Behind it the list: search, and the pages past what a column holds (`?q=`, `?page=`, `?list=1`).
 *
 * A move is a post to the old route, `POST /v1/admin/leads/:id/stage`, from one panel: the script opens it on a card (or fills it
 * after a drag, assets/day-pipeline.js), and without the script `?move=<id>` draws it. "Won" asks for the deal value first, because
 * the ad platforms are told of a sale once, with the value it had then.
 *
 * The columns stand in `top` and not in `#live`, each with `data-again`: day.js changes what is inside them, so the board and every
 * column stay where they were scrolled to.
 */
import { box, personName, homePhoto, homeTitle, postForm, empty, esc, icon } from '../parts.mjs';
import { clock, dateShort, dayStart, moneyShort, waitText, DAY_MS, ERROR_TEXTS } from '../texts.mjs';
import { waitState, waHref, telHref, fullPhone, maskPhone } from '../../render.mjs';
import { openViewings } from '../../../lead-tasks.mjs';
import { STAGES } from '../../../db.mjs';

/** Cards a column holds. The count in its heading is the real one, and the last line leads to the rest. */
export const COLUMN_CARDS = 40;
const HERE = '/dashboard/day/pipeline';

export const PIPELINE_TEXTS = Object.freeze({
  clients_1: ['1 client', 'عميل واحد'], clients_n: ['{n} clients', 'العملاء: {n}'],
  wait_first: ['{n} waiting for a first reply', 'بانتظار أول رد: {n}'], wait_first_h: ['Waiting for a first reply', 'بانتظار أول رد'],
  wait_far: ['{n} waiting for a first reply on other pages', 'بانتظار أول رد في صفحات أخرى: {n}'], others: ['Everyone else', 'بقية العملاء'],
  stage: ['Stage', 'المرحلة'], any_stage: ['Any stage', 'كل المراحل'], no_stage: ['No stage', 'بلا مرحلة'],
  find: ['Name, phone, district or home', 'الاسم أو الجوال أو الحي أو العقار'], find_go: ['Search', 'بحث'], to_board: ['Back to the board', 'العودة إلى المراحل'],
  more: ['{n} more', 'المزيد: {n}'], hidden: ['{n} not in the inbox', 'خارج المحادثات: {n}'],
  deal: ['Deal', 'الصفقة'], deals: ['Deals', 'الصفقات'], price: ['Price', 'السعر'], on_request: ['Price on request', 'السعر عند الطلب'],
  visit_at: ['Visit at {t}', 'معاينة الساعة {t}'], viewing_today: ['Viewing today, {t}', 'معاينة اليوم، {t}'], viewing_on: ['Viewing on {d}, {t}', 'معاينة يوم {d}، {t}'],
  missed: ['Missed call', 'مكالمة فائتة'], media: ['Sent a photo or a file', 'صورة أو ملف من العميل'], no_reply: ['New, no reply yet', 'جديد، لم يصله رد'],
  since: ['In this stage for {t}', 'في هذه المرحلة منذ {t}'],
  replied_in: ['You replied in {t}', 'تم الرد خلال {t}'], replied: ['You replied', 'تم الرد'],
  chat: ['Open the chat', 'فتح المحادثة'], whatsapp: ['WhatsApp', 'واتساب'], call: ['Call', 'اتصال'], no_number: ['No number', 'لا يوجد رقم'],
  move: ['Move', 'نقل'], move_h: ['Move', 'نقل'], cancel: ['Cancel', 'إلغاء'], moved: ['Moved', 'تم النقل'], moved_to: ['{name} moved to {stage}', 'تم نقل {name} إلى: {stage}'],
  won_value: ['Deal value in SAR', 'قيمة الصفقة بالريال'], won_why: ['The ad platforms are told of a sale once, with this value', 'تُبلَّغ منصات الإعلان بالصفقة مرة واحدة وبهذه القيمة'], won_go: ['Move to Won', 'نقل إلى: تمت'],
  none: ['Nobody here', 'لا أحد هنا'], no_clients: ['No clients yet', 'لا يوجد عملاء بعد'], no_match: ['No client matches', 'لا يوجد عميل مطابق'], no_match_2: ['Try fewer words, or another stage', 'جرّب كلمات أقل أو مرحلة أخرى'],
  newer: ['Newer', 'الأحدث'], older: ['Older', 'الأقدم'], shown: ['{a}–{b} of {n}', '{a}–{b} من {n}'], full_table: ['Every column as a table, in the old look', 'كل الأعمدة في جدول، بالشكل القديم'],
});

const STYLES = `
.page-h h1 + .sub { inline-size: 100%; margin-block-start: -12px; white-space: normal; }
.find-f { display: none; gap: 8px; flex: 1 1 100%; } .find-f.on { display: flex; flex-wrap: wrap; } .find-f .field[type=search] { flex: 1 1 220px; max-inline-size: 440px; }
.stages { display: none; }
.board { display: flex; gap: 12px; block-size: calc(100dvh - 210px); min-block-size: 440px; overflow-x: auto; padding-block-end: 12px; scrollbar-width: thin; }
.col { flex: 1 0 256px; min-inline-size: 0; overflow-y: auto; border-radius: var(--r-card); background: var(--raised); scrollbar-width: none; }
.col:not(:has(.card)) { flex: 0 0 120px; }
.col > header { position: sticky; inset-block-start: 0; z-index: 1; display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 8px; padding: 12px 14px 8px; background: var(--raised); }
.col h2 { font-size: var(--fs-base); } .col h2 + .n { color: var(--text-2); font-variant-numeric: tabular-nums; }
.col .sum { margin-inline-start: auto; color: var(--text-2); font-size: var(--fs-sm); }
.col ul { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; padding: 4px 8px 12px; }
.col .end { padding: 0 14px 16px; color: var(--text-2); font-size: var(--fs-sm); } .col .end a { display: inline-block; padding-block: 8px; color: var(--accent); font-weight: 500; } .col .end a:hover { text-decoration: underline; }
.col.over, .col.over > header { background: var(--sel); }
.card { padding: 12px; border: 1px solid var(--line); border-radius: var(--r-row); background: var(--surface); box-shadow: var(--shadow-1); }
.card .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; font-size: var(--fs-md); } .card .nm:hover { text-decoration: underline; }
.card time { color: var(--attn); font-weight: 500; font-size: var(--fs-sm); }
.card .hm { display: flex; align-items: center; gap: 10px; margin-block: 8px; } .card .hm > .ph { inline-size: 56px; block-size: 44px; flex: none; border-radius: 6px; }
.card .val { display: block; color: var(--text-2); font-size: var(--fs-sm); } .card .val b { color: var(--text); font-variant-numeric: tabular-nums; }
.card .ft { display: flex; align-items: center; gap: 4px; margin-block-start: 8px; margin-inline-start: -8px; } .card .mv { margin-inline-start: auto; } .card .mv .i { inline-size: 16px; block-size: 16px; }
.lst { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; margin-block: 12px 28px; } .cnt { color: var(--text-2); font-weight: 400; font-variant-numeric: tabular-nums; }
.lst .card { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 4fr) minmax(0, 3fr) 250px; align-items: center; gap: 4px 24px; } .lst .hm, .lst .ft { margin: 0; } .lst .ft { justify-content: flex-end; } .lst .card .mv { margin-inline-start: 0; }
.pager { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; color: var(--text-2); margin-block-end: 16px; }
.old-t { color: var(--accent); font-weight: 500; } .old-t:hover { text-decoration: underline; }
.crumb { display: inline-flex; align-items: center; gap: 4px; min-block-size: 36px; color: var(--accent); font-weight: 500; } .crumb .i { transform: scaleX(-1); } [dir=rtl] .crumb .i { transform: none; }
#mover { inline-size: min(400px, calc(100vw - 32px)); max-block-size: 88dvh; padding: 0; border: 0; border-radius: var(--r-card); background: var(--surface); color: var(--text); box-shadow: var(--shadow-2); overflow-y: auto; }
#mover::backdrop { background: var(--scrim); }
.mv-h { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 12px 8px 4px 20px; } [dir=rtl] .mv-h { padding: 12px 20px 4px 8px; } .mv-h h2 { min-inline-size: 0; overflow-wrap: anywhere; }
.to-l { display: grid; gap: 2px; padding: 4px 10px 12px; } .to-l .to { min-block-size: 44px; padding: 0 10px; border-radius: var(--r-ctl); font-weight: 500; transition: background-color .15s var(--ease); } .to-l .to:hover { background: var(--raised); }
.won-f { display: grid; gap: 12px; padding: 8px 20px 20px; } .won-f label { display: grid; gap: 4px; color: var(--text-2); font-size: var(--fs-sm); } .won-f .field { color: var(--text); } .won-f .sub { white-space: normal; }
#move h2 { padding-block: 10px; } #move .no { padding: 4px 20px 8px; color: var(--attn); } #move { max-inline-size: 440px; margin-block-end: 20px; } #move > a { margin: 0 20px 20px; }
@media (hover: hover) and (min-width: 761px) { .board .card { cursor: grab; } }
.ghost { position: fixed; z-index: 80; inset-block-start: 0; left: 0; margin: 0; list-style: none; pointer-events: none; box-shadow: var(--shadow-2); }
.lifted { opacity: .4; } .dragging, .dragging * { cursor: grabbing !important; user-select: none; }
@media (max-width: 1100px) { .lst .card { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } }
@media (max-width: 980px) { .find-f { display: flex; } .board { block-size: calc(100dvh - 262px); } }
@media (max-width: 760px) {
  .page-h { margin-block-end: 12px; } .find-f .btn { flex: none; } .find-f .field[type=search] { flex: 1 1 0; max-inline-size: none; }
  .find-f.on select { order: 1; flex: 1 1 100%; }
  .stages { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 2px; padding: 2px; margin-block-end: 12px; border-radius: var(--r-row); background: var(--raised); }
  .stages a { display: grid; justify-items: center; align-content: center; min-block-size: 52px; padding: 4px 2px; border-radius: var(--r-ctl); color: var(--text-2); font-size: var(--fs-xs); line-height: 1.35; text-align: center; }
  .stages a b { font-size: var(--fs-md); font-variant-numeric: tabular-nums; } .stages a.zero b { color: var(--muted); font-weight: 400; }
  .stages a[aria-current] { background: var(--surface); color: var(--sel-t); font-weight: 500; box-shadow: 0 0 0 1px var(--accent); }
  .board { display: block; block-size: auto; min-block-size: 0; padding: 0; overflow: visible; }
  .col { display: none; background: none; overflow: visible; border-radius: 0; } .col.cur { display: block; }
  .col > header { position: static; padding: 0 0 8px; background: none; } .col ul { padding: 0; gap: 10px; } .col .end { padding-inline: 0; } .col .end a { padding-block: 12px; }
  .card { padding: 14px; border-color: var(--line-2); box-shadow: none; } .card .nm { padding-block: 10px; margin-block: -10px; } .card .hm > .ph { inline-size: 72px; block-size: 56px; } .card .icon-btn { inline-size: 44px; block-size: 44px; } .card .ft { margin-inline-start: -12px; }
  .lst .card { grid-template-columns: minmax(0, 1fr); gap: 10px; } .old-t, .crumb { min-block-size: 44px; display: inline-flex; align-items: center; }
  #mover { inline-size: 100%; max-inline-size: 100%; margin: auto 0 0; border-radius: 20px 20px 0 0; padding-block-end: env(safe-area-inset-bottom); } #mover[open] { animation: up .26s var(--ease); }
  .to-l .to { min-block-size: 48px; } .mv-h .icon-btn { inline-size: 44px; block-size: 44px; }
}
`;

const num = (n) => Number(n).toLocaleString('en-US');
/** `words` with `{key}` filled in. The values are put in as they are: a name may hold `$&`. */
const fill = (words, values) => words.replace(/\{([a-z]+)\}/g, (all, key) => (Object.hasOwn(values, key) ? String(values[key]) : all));
const stageWord = (t, stage) => (STAGES.includes(stage) ? t(`s_${stage}`) : t('no_stage'));
const address = (params) => { const sp = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== null && v !== '')); return sp.size ? `${HERE}?${sp}` : HERE; };
const clients = (t, n) => (n === 1 ? t('clients_1') : fill(t('clients_n'), { n: num(n) }));

/** Who waits, by lead: the one order of the new look (needs.mjs), the ones longer than a week after it. */
function waitersOf(c) {
  const { list, late } = c.section('pipeline.waiting', () => c.needs(), { list: [], late: [] });
  return new Map([...list, ...late].filter((n) => n.lead).map((n) => [n.lead.lead_id, n]));
}

/** The next viewing of each lead. */
function viewingsOf(c) {
  const next = new Map();
  for (const v of c.section('pipeline.viewings', () => openViewings(c.db, c.now), [])) if (!next.has(v.lead_id)) next.set(v.lead_id, v.due_ts);
  return next;
}

/* ---------------- one client ---------------- */

/** The one line that says where this client stands: what they said or need, else the next viewing, else how long the stage lasts. */
function stateLine(t, now, lead, need, viewing) {
  if (need?.soon) return esc(fill(t('visit_at'), { t: clock(need.soon) }));
  if (need?.missed) return esc(t('missed'));
  if (need?.text) return esc(need.text);
  if (need?.media) return esc(t('media'));
  if (viewing) return esc(dayStart(viewing) === dayStart(now) ? fill(t('viewing_today'), { t: clock(viewing) }) : fill(t('viewing_on'), { d: dateShort(viewing, t.lang), t: clock(viewing) }));
  if (need) return esc(t('no_reply'));
  return esc(fill(t('since'), { t: waitText(now - Number(lead.stage_ts ?? lead.created), t.lang) }));
}

/** How fast the first reply was; '' while there is none. A reply noted before the message has no time worth showing. */
function replyLine(t, lead) {
  if (!lead.first_inbound_ts || lead.first_reply_ts === null || lead.first_reply_ts === undefined) return '';
  const took = Number(lead.first_reply_ts) - Number(lead.first_inbound_ts);
  return `<span class="sub">${esc(took > 0 ? fill(t('replied_in'), { t: waitText(took, t.lang) }) : t('replied'))}</span>`;
}

/** What the deal is worth when somebody wrote it down; else the price of the home, and it says which of the two it is. */
function valueLine(t, lead, home) {
  const line = (word, sar) => `<span class="val">${esc(t(word))} <b><bdi>${esc(moneyShort(sar, t.lang))}</bdi></b></span>`;
  if (Number(lead.value_sar) > 0) return line('deal', lead.value_sar);
  if (home?.price?.amount > 0 && !home.price.onRequest) return line('price', home.price.amount);
  return home ? `<span class="val">${esc(t('on_request'))}</span>` : '';
}

const homeLine = (c, lead) => {
  const home = c.homeOf(lead.listing_id);
  return `<div class="hm">${homePhoto(c.t, home)}<span class="grow">${home ? `<span class="sub" dir="auto">${esc(homeTitle(home, c.t.lang))}</span>` : ''}${valueLine(c.t, lead, home)}</span></div>`;
};
const nameLink = (c, lead) => `<a class="nm" href="${esc(c.href('client', lead.lead_id))}">${personName(c.t, lead.name, lead.phone_e164)}</a>`;
const waitTime = (t, ms) => (ms === null || ms === undefined ? '' : `<time>${esc(waitText(ms, t.lang))}</time>`);

/** The ways to a client: the chat here (or WhatsApp itself), a call, another stage. `wa`: WhatsApp even when there is a chat here. */
function ways(c, lead, params, { wa = false } = {}) {
  const { t } = c;
  const tel = telHref(lead.phone_e164);
  const chat = c.inbox && lead.inbox_state === 'in' ? `<a class="icon-btn" href="${esc(c.href('chat', lead.lead_id))}" aria-label="${esc(t('chat'))}">${icon('message-circle')}</a>` : '';
  const out = tel && (wa || !chat) ? `<a class="${wa ? 'btn' : 'icon-btn'}" href="${esc(waHref(lead.phone_e164))}" rel="noreferrer"${wa ? '' : ` aria-label="${esc(t('whatsapp'))}"`}>${wa ? esc(t('whatsapp')) : icon('message-circle')}</a>` : '';
  return `<div class="ft">${chat}${out}${tel ? `<a class="icon-btn" href="${esc(tel)}" aria-label="${esc(t('call'))}">${icon('phone')}</a>` : `<span class="sub">${esc(t('no_number'))}</span>`}`
    + `<a class="btn mv" id="mv-${esc(lead.lead_id)}" href="${esc(address({ ...params, move: lead.lead_id }))}" data-move>${esc(t('move'))}${icon('arrow-right', 'dir')}</a></div>`;
}

/** What the script needs of a card to fill the panel: names and words are read as text, never as HTML. */
const marks = (t, lead) => `data-lead="${esc(lead.lead_id)}" data-stage="${esc(lead.stage ?? '')}" data-value="${esc(lead.value_sar ?? '')}" data-name="${esc(plainName(t, lead))}"`;
const plainName = (t, lead) => String(lead.name ?? '').trim() || `${t('no_name')}${lead.phone_e164 ? ` ${maskPhone(lead.phone_e164)}` : ''}`;

const cardOf = (c, lead, need, viewing) => `<li class="card" ${marks(c.t, lead)}><div class="row1">${nameLink(c, lead)}${waitTime(c.t, need?.ms)}</div>${homeLine(c, lead)}`
  + `<span class="sub" dir="auto">${stateLine(c.t, c.now, lead, need, viewing)}</span>${ways(c, lead, { stage: lead.stage })}</li>`;

/* ---------------- moving ---------------- */

/** The panel: every other stage as one tap, and Won with its value. Without a lead it is the script's pattern, to be filled in. */
function panel(t, lead = null) {
  const action = `/v1/admin/leads/${lead ? encodeURIComponent(lead.lead_id) : ':id'}/stage`;
  const from = lead?.stage ?? '';
  const say = (stage) => esc(fill(t('moved_to'), { name: lead ? plainName(t, lead) : '{name}', stage: t(`s_${stage}`) }));
  const button = (s) => (s === 'won' ? (lead ? '' : `<button class="to" type="button" data-won>${esc(t('s_won'))}</button>`)
    : `<button class="to" type="submit" name="stage" value="${s}" data-says="${say(s)}">${esc(t(`s_${s}`))}</button>`);
  const to = postForm({ action, fields: { back: 'day', from }, done: t('moved'), undo: { undo: '1' }, className: 'to-l', body: STAGES.filter((s) => s !== from).map(button).join('') });
  if (from === 'won') return to;
  return to + postForm({ action, fields: { back: 'day', from, stage: 'won' }, done: t('moved'), undo: { undo: '1' }, className: 'won-f',
    body: `<label>${esc(t('won_value'))}<input class="field" type="number" name="value_sar" min="0" step="any" inputmode="decimal" autocomplete="off" value="${esc(lead?.value_sar ?? '')}"></label><span class="sub">${esc(t('won_why'))}</span><button class="btn primary" type="submit" data-says="${say('won')}">${esc(t('won_go'))}</button>` });
}

/** The script's panel, and the one drawn here for `?move=` when there is no script. */
function movers(c, params) {
  const { t } = c;
  const lead = c.lead(c.url.searchParams.get('move'));
  // A move that was refused comes back here when there is no script to say it (setStage).
  const code = c.url.searchParams.get('error');
  const refused = Object.hasOwn(ERROR_TEXTS, code ?? '') ? `<p class="no" role="alert">${esc(t(ERROR_TEXTS[code]))}</p>` : '';
  const drawn = lead ? box({ id: 'move', title: `${t('move_h')} ${plainName(t, lead)}`, body: `${refused}${panel(t, lead)}<a class="btn" href="${esc(address(params))}">${esc(t('cancel'))}</a>` }) : '';
  return `${drawn}<dialog id="mover" aria-labelledby="mover-h"></dialog><template id="mover-t"><div class="mv-h"><h2 id="mover-h">${esc(t('move_h'))} <bdi data-name></bdi></h2><button class="icon-btn" type="button" data-close aria-label="${esc(t('close'))}">${icon('x')}</button></div>${panel(t)}</template>`;
}

/* ---------------- the board ---------------- */

const searchForm = (t, { q = '', stage = '', on = false } = {}) => `<form class="find-f${on ? ' on' : ''}" role="search" method="get" action="${HERE}"><input class="field" type="search" name="q" value="${esc(q)}" maxlength="100" dir="auto" autocomplete="off" aria-label="${esc(t('find'))}" placeholder="${esc(t('find'))}">${
  on ? `<select class="field" name="stage" aria-label="${esc(t('stage'))}"><option value="">${esc(t('any_stage'))}</option>${STAGES.map((s) => `<option value="${s}"${s === stage ? ' selected' : ''}>${esc(t(`s_${s}`))}</option>`).join('')}</select><input type="hidden" name="list" value="1">` : ''}<button class="btn" type="submit">${icon('search')}${esc(t('find_go'))}</button></form>`;

/** One column: who waits first, then who moved or wrote last. */
function column(c, part, waiters, viewings, current) {
  const { t } = c;
  const { stage, count, mine, value } = part;
  const waiting = [...waiters.values()].filter((n) => n.lead.stage === stage).map((n) => n.lead);
  const rows = [...waiting, ...part.rows.filter((l) => !waiters.has(l.lead_id))].slice(0, COLUMN_CARDS);
  const end = [mine > rows.length ? `<a href="${esc(address({ list: '1', stage }))}">${esc(fill(t('more'), { n: num(mine - rows.length) }))}</a>` : '',
    count > mine ? `<span>${esc(fill(t('hidden'), { n: num(count - mine) }))}</span>` : ''].filter(Boolean).join(' · ');
  return `<section class="col${current ? ' cur' : ''}" id="col-${stage}" data-again data-stage="${stage}" aria-label="${esc(t(`s_${stage}`))}"><header><h2>${esc(t(`s_${stage}`))}</h2><span class="n">${num(count)}</span>${
    value > 0 ? `<span class="sum">${esc(t('deals'))} <bdi>${esc(moneyShort(value, t.lang))}</bdi></span>` : ''}</header><ul>${rows.map((l) => cardOf(c, l, waiters.get(l.lead_id), viewings.get(l.lead_id))).join('')}</ul>${
    rows.length || end ? '' : `<p class="end">${esc(t('none'))}</p>`}${end ? `<p class="end">${end}</p>` : ''}</section>`;
}

function boardView(c) {
  const { t } = c;
  const { total, stages: parts } = c.board(COLUMN_CARDS);
  const waiters = waitersOf(c);
  const viewings = viewingsOf(c);
  const asked = c.url.searchParams.get('stage');
  const current = STAGES.includes(asked) ? asked : (parts.find((p) => p.mine > 0) ?? parts[0]).stage;
  const first = c.section('pipeline.first', () => c.waitingLeads().length, 0);
  const tabs = parts.map((p) => `<a href="${esc(address({ stage: p.stage }))}"${p.stage === current ? ' aria-current="true"' : ''} data-stage="${p.stage}"${p.count ? '' : ' class="zero"'}><span>${esc(t(`s_${p.stage}`))}</span><b>${num(p.count)}</b></a>`).join('');
  const head = `<div class="page-h"><h1>${esc(t('pipeline'))}</h1><span class="sub" id="pl-sum" data-again>${esc(clients(t, total))}${first ? ` · ${esc(fill(t('wait_first'), { n: num(first) }))}` : ''}</span>${searchForm(t)}</div>`;
  return { title: t('pipeline'), body: '', top: `${head}${movers(c, { stage: current })}<nav class="stages" id="stages" data-again aria-label="${esc(t('stage'))}">${tabs}</nav><div class="board" id="board" tabindex="-1">${parts.map((p) => column(c, p, waiters, viewings, p.stage === current)).join('')}</div>` };
}

/* ---------------- the list ---------------- */

function rowOf(c, lead, need, viewing, params) {
  const { t, now } = c;
  const st = waitState(lead, now);
  const dots = (...parts) => parts.filter((p) => String(p ?? '').trim()).map((p) => `<bdi>${esc(p)}</bdi>`).join(' · ');
  const about = dots(lead.district, lead.interest, lead.timeline);
  const from = dots(lead.source, lead.campaign, lead.listing_id);
  const tel = telHref(lead.phone_e164);
  return `<li class="card" ${marks(t, lead)}><div><div class="row1">${nameLink(c, lead)}${waitTime(t, need?.ms ?? (st.waiting ? st.ms : null))}</div>${tel ? `<span class="sub"><bdi dir="ltr">${esc(fullPhone(lead.phone_e164))}</bdi></span>` : ''}${about ? `<span class="sub">${about}</span>` : ''}</div>`
    + `${homeLine(c, lead)}<div><b>${esc(stageWord(t, lead.stage))}</b><span class="sub" dir="auto">${stateLine(t, now, lead, need, viewing)}</span>${replyLine(t, lead)}${from ? `<span class="sub">${from}</span>` : ''}</div>${ways(c, lead, params, { wa: true })}</li>`;
}

function listView(c) {
  const { t, now } = c;
  const data = c.leadList();
  const { stage, q, page, pageSize, listTotal, waitingTotal, leads } = data;
  const waiters = waitersOf(c);
  const viewings = viewingsOf(c);
  const params = { list: '1', q, stage };
  const at = (n) => ({ ...params, page: n > 0 ? String(n) : '' });
  const since = (l) => waitState(l, now).ms ?? 0;
  const hot = leads.filter((l) => waitState(l, now).waiting).sort((a, b) => since(b) - since(a));
  const rest = leads.filter((l) => !waitState(l, now).waiting);
  const group = (words, n, rows) => (rows.length ? `<h2>${esc(t(words))} <span class="cnt">${num(n)}</span></h2><ul class="lst">${rows.map((l) => rowOf(c, l, waiters.get(l.lead_id), viewings.get(l.lead_id), at(page))).join('')}</ul>` : '');
  const far = waitingTotal - hot.length;
  const old = new URLSearchParams(Object.entries({ stage, q, page: page > 0 ? String(page) : '', look: 'old' }).filter(([, v]) => v));
  const pager = listTotal > leads.length ? `<p class="pager">${page > 0 ? `<a class="btn" href="${esc(address(at(page - 1)))}" rel="prev">${esc(t('newer'))}</a>` : ''}<span>${esc(fill(t('shown'), { a: num(page * pageSize + 1), b: num(page * pageSize + leads.length), n: num(listTotal) }))}</span>${
    (page + 1) * pageSize < listTotal ? `<a class="btn" href="${esc(address(at(page + 1)))}" rel="next">${esc(t('older'))}</a>` : ''}</p>` : '';
  const body = leads.length
    ? `${pager}${far > 0 ? `<p class="pager">${esc(fill(t('wait_far'), { n: num(far) }))}</p>` : ''}${group('wait_first_h', hot.length, hot)}${group('others', rest.length, rest)}${pager}<a class="old-t" href="/dashboard/leads?${esc(old)}">${esc(t('full_table'))}</a>`
    : empty('users', t(q || stage ? 'no_match' : 'no_clients'), q || stage ? t('no_match_2') : '');
  return { title: t('pipeline'), body,
    top: `<a class="crumb" href="${esc(address({ stage }))}">${icon('chevron-right')}${esc(t('to_board'))}</a><div class="page-h"><h1>${esc(t('pipeline'))}</h1><span class="sub" id="pl-sum" data-again>${esc(clients(t, listTotal))}</span>${searchForm(t, { q, stage, on: true })}</div>${movers(c, at(page))}` };
}

export const pipelinePage = {
  texts: PIPELINE_TEXTS,
  styles: STYLES,
  script: '/dashboard/day-pipeline.js',
  render(c) {
    const has = (k) => Boolean(c.url.searchParams.get(k));
    return has('q') || has('list') || has('page') ? listView(c) : boardView(c);
  },
};
