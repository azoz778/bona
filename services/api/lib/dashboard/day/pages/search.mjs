/**
 * Search: one box for clients, the words of their chats, and homes. What it finds is what this person may open today: clients by the
 * old Leads rule (`findClients`), chats only from their own Inbox list (`chats()`), homes from the public site. A number is found in any
 * form and an Arabic word in either spelling (lib/fold.mjs). What was typed stands in the address only; no log line holds it.
 * day-search.js searches while somebody types; without it the form is sent.
 */
import { personName, avatar, homePhoto, homeTitle, empty, esc, icon } from '../parts.mjs';
import { dateShort, clock, dayStart, waitText, stageWord } from '../texts.mjs';
import { fullPhone, telHref } from '../../render.mjs';
import { fold, foldMap, wordsOf } from '../../../fold.mjs';
import { HOME_TEXTS, HOME_STYLES, homeCard, homeMatches, asksOf, reach } from './listings.mjs';

const HERE = '/dashboard/day/search';
const CLIENTS = 8;
const CHATS = 20;
const HOMES = 8;

export const SEARCH_TEXTS = Object.freeze({
  ...HOME_TEXTS,
  h_search: ['Search', 'البحث'], go: ['Search', 'بحث'], say: ['A name, a mobile number, words from a chat, a district or a home', 'اسم أو رقم جوال أو كلمات من محادثة أو حي أو عقار'],
  say_2: ['Type two letters or more. A number works in any form, and Arabic names in both spellings', 'اكتب حرفين أو أكثر. يمكن كتابة الرقم بأي صيغة، والاسم العربي بأي إملاء'],
  found: ['{n} found', 'النتائج: {n}'], none: ['Nothing found', 'لا توجد نتائج'], none_2: ['Try one word less, or a part of the number', 'احذف كلمة أو اكتب جزءًا من الرقم'],
  g_clients: ['Clients', 'العملاء'], g_chats: ['In the chats', 'في المحادثات'], g_homes: ['Homes', 'العقارات'],
  all_clients: ['All {n} clients', 'كل العملاء: {n}'], all_homes: ['All {n} homes', 'كل العقارات: {n}'],
  more_chats: ['Only the {n} newest chats are shown. Add a word to find the others', 'تظهر أحدث {n} محادثة فقط. أضف كلمة للوصول إلى البقية'], cut: ['Only the newest messages were searched. Older ones may hold these words too', 'شمل البحث أحدث الرسائل فقط. قد ترد الكلمات في رسائل أقدم'],
  lost: ['No answer from the server', 'لم يصل رد من الخادم'], retry: ['Try again', 'أعد المحاولة'],
  bona: ['Bona', 'بونا'], dana: ['Dana', 'دانة'],
});

const STYLES = `
.p-search .top .search, .p-search .top .find { visibility: hidden; }
.look { display: flex; gap: 8px; max-inline-size: 640px; margin-block-end: 8px; } .look .field { flex: 1; min-block-size: 44px; font-size: var(--fs-md); } .look .btn { min-block-size: 44px; }
.sum { min-block-size: 20px; margin-block-end: 16px; color: var(--text-2); }
.grp { margin-block-end: 28px; } .grp > header { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-block-end: 8px; } .grp > header a { color: var(--accent); font-weight: 500; } .grp > header a:hover { text-decoration: underline; }
.hits { border: 1px solid var(--line-2); border-radius: var(--r-card); background: var(--surface); overflow: hidden; }
.hits li { position: relative; display: flex; align-items: center; gap: 12px; padding: 12px 8px 12px 16px; } [dir=rtl] .hits li { padding: 12px 16px 12px 8px; } .hits li + li { border-block-start: 1px solid var(--line); } .hits li:hover { background: var(--raised); }
.hits .nm { font-weight: 500; } .hits .nm::after { content: ''; position: absolute; inset: 0; } .hits .icon-btn { z-index: 1; } .hits .ph { inline-size: 56px; block-size: 44px; flex: none; border-radius: 6px; } .hits time { color: var(--text-2); font-size: var(--fs-sm); } .hits time.hot { color: var(--attn); font-weight: 500; }
.hits .said { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; color: var(--text-2); font-size: var(--fs-sm); overflow-wrap: anywhere; text-align: -webkit-match-parent; text-align: match-parent; }
mark { border-radius: 3px; background: var(--sel); color: var(--sel-t); font-weight: 500; } .note { padding-block-start: 8px; color: var(--text-2); font-size: var(--fs-sm); }
@media (max-width: 760px) { .look .btn { display: none; } .look .field { min-block-size: 48px; } .p-search .page-h { margin-block-end: 10px; } .hits .icon-btn { inline-size: 44px; block-size: 44px; } .grp > header a { display: inline-flex; align-items: center; min-block-size: 44px; } }
`;

const num = (n) => Number(n).toLocaleString('en-US');
const fill = (words, values) => words.replace(/\{([a-z]+)\}/g, (all, key) => (Object.hasOwn(values, key) ? String(values[key]) : all));

const BEFORE = 50;
const AFTER = 130;
/** The part of a message around the first found word, every found word marked. Escaped here. */
export function snippet(text, words) {
  const { folded, at } = foldMap(text);
  const hits = [];
  for (const w of words) for (let i = folded.indexOf(w); i >= 0; i = folded.indexOf(w, i + w.length)) hits.push([at[i], at[i + w.length]]);
  hits.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const first = hits[0]?.[0] ?? 0;
  const cutAt = first > BEFORE ? text.indexOf(' ', first - BEFORE) + 1 : 0;
  const from = cutAt > 0 && cutAt <= first ? cutAt : first > BEFORE ? first : 0;
  const stop = Math.min(text.length, first + AFTER);
  const to = /[\udc00-\udfff]/.test(text[stop] ?? '') ? stop - 1 : stop; // never between the two halves of an emoji
  let out = from > 0 ? '…' : '';
  let done = from;
  for (const [a, b] of hits) {
    if (a < done || a >= to) continue;
    const end = Math.min(b, to);
    out += `${esc(text.slice(done, a))}<mark>${esc(text.slice(a, end))}</mark>`;
    done = end;
  }
  return `${out}${esc(text.slice(done, to))}${to < text.length ? '…' : ''}`;
}

const group = (id, title, body, link = '') => `<section class="grp" id="${id}"><header><h2>${esc(title)}</h2>${link}</header>${body}</section>`;
const failed = (t) => empty('circle-alert', t('part_failed'), t('part_failed_2'));
const day = (t, now, ts) => (dayStart(ts) === dayStart(now) ? clock(ts) : dateShort(ts, t.lang));

function clientsPart(c, q) {
  const { t } = c;
  const got = c.section('search.clients', () => c.findClients(q, CLIENTS), null);
  if (!got) return { n: 0, html: group('clients', t('g_clients'), failed(t)) };
  if (!got.total) return { n: 0, html: '' };
  const { list, late } = c.section('search.waiting', () => c.needs(), { list: [], late: [] });
  const waits = new Map([...list, ...late].filter((x) => x.lead && x.ms).map((x) => [x.lead.lead_id, x.ms]));
  const row = (lead) => {
    const home = c.homeOf(lead.listing_id);
    const wait = waits.has(lead.lead_id) ? `<time class="hot">${esc(waitText(waits.get(lead.lead_id), t.lang))}</time>` : '';
    const about = [telHref(lead.phone_e164) ? `<bdi dir="ltr">${esc(fullPhone(lead.phone_e164))}</bdi>` : '', esc(stageWord(t, lead.stage))].filter(Boolean).join(' · ');
    return `<li>${avatar(lead.name)}<div class="grow"><div class="row1"><a class="nm" href="${esc(c.href('client', lead.lead_id))}">${personName(t, lead.name, lead.phone_e164)}</a>${wait}</div><span class="sub">${about}</span>${home ? `<span class="sub" dir="auto">${esc(homeTitle(home, t.lang))}</span>` : ''}</div>${home ? homePhoto(t, home) : ''}${reach(c, lead)}</li>`;
  };
  const all = got.total > got.rows.length ? `<a href="${esc(`${c.href('pipeline')}?${new URLSearchParams({ list: '1', q })}`)}">${esc(fill(t('all_clients'), { n: num(got.total) }))}</a>` : '';
  return { n: got.total, html: group('clients', t('g_clients'), `<ul class="hits">${got.rows.map(row).join('')}</ul>`, all) };
}

function chatsPart(c, words) {
  const { t, now } = c;
  if (!c.inbox) return { n: 0, html: '' };
  const got = c.section('search.chats', () => {
    // Newest first, whoever has unread: only the chats of this person's own Inbox list.
    const chats = [...c.chats()].sort((a, b) => (Number(b.last_msg_ts) || 0) - (Number(a.last_msg_ts) || 0));
    const by = new Map(chats.map((x) => [x.lead_id, x]));
    const out = c.inbox.searchMessages({ leadIds: [...by.keys()], words, limit: CHATS });
    return { ...out, rows: out.rows.map((m) => ({ ...m, lead: by.get(m.lead_id) })) };
  }, null);
  if (!got) return { n: 0, html: group('chats', t('g_chats'), failed(t)) };
  const note = got.more ? fill(t('more_chats'), { n: CHATS }) : got.cut ? t('cut') : '';
  if (!got.rows.length) return { n: 0, html: note ? group('chats', t('g_chats'), `<p class="note">${esc(note)}</p>`) : '' };
  const from = (m) => (m.direction === 'in' ? '' : `${esc(t(m.sender_kind === 'dana' ? 'dana' : 'bona'))}: `);
  const row = (m) => `<li>${avatar(m.lead.name)}<div class="grow"><div class="row1"><a class="nm" href="${esc(c.href('chat', m.lead_id))}">${personName(t, m.lead.name, m.lead.phone_e164)}</a><time>${esc(day(t, now, m.ts))}</time></div><span class="said" dir="auto">${from(m)}${snippet(m.text, words)}</span></div></li>`;
  return { n: got.rows.length, more: got.more || got.cut, html: group('chats', t('g_chats'), `<ul class="hits">${got.rows.map(row).join('')}</ul>${note ? `<p class="note">${esc(note)}</p>` : ''}`) };
}

function homesPart(c, q, words) {
  const { t } = c;
  const hits = c.section('search.homes', () => (c.inventory?.all?.() ?? []).filter((l) => homeMatches(l, words)), null);
  if (!hits) return { n: 0, html: group('homes', t('g_homes'), failed(t)) };
  if (!hits.length) return { n: 0, html: '' };
  const asks = asksOf(c);
  const all = hits.length > HOMES ? `<a href="${esc(`${c.href('listings')}?${new URLSearchParams({ q })}`)}">${esc(fill(t('all_homes'), { n: num(hits.length) }))}</a>` : '';
  return { n: hits.length, html: group('homes', t('g_homes'), `<ul class="homes">${hits.slice(0, HOMES).map((l) => homeCard(t, l, asks.get(l.id))).join('')}</ul>`, all) };
}

export const searchPage = {
  texts: SEARCH_TEXTS,
  styles: STYLES + HOME_STYLES,
  script: '/dashboard/day-search.js',
  render(c) {
    const { t } = c;
    const q = String(c.url.searchParams.get('q') ?? '').slice(0, 100).trim();
    const words = wordsOf(q);
    const ready = fold(q).replace(/\s/g, '').length >= 2;
    const parts = ready ? [clientsPart(c, q), chatsPart(c, words), homesPart(c, q, words)] : [];
    const n = parts.reduce((sum, p) => sum + p.n, 0);
    const results = parts.map((p) => p.html).join('');
    const found = n ? fill(t('found'), { n: `${num(n)}${parts.some((p) => p.more) ? '+' : ''}` }) : '';
    return {
      title: t('h_search'),
      pageClass: 'p-search',
      top: `<div class="page-h"><h1>${esc(t('h_search'))}</h1></div><form class="look" role="search" method="get" action="${HERE}" data-search data-lost="${esc(t('lost'))}" data-retry="${esc(t('retry'))}"><input class="field" type="search" name="q" value="${esc(q)}" maxlength="100" dir="auto" autocomplete="off" enterkeyhint="search" aria-label="${esc(t('search'))}" placeholder="${esc(t('search'))}"${q ? '' : ' autofocus'}><button class="btn" type="submit">${icon('search')}${esc(t('go'))}</button></form><p class="sum" id="found" role="status" data-again>${esc(found)}</p>`,
      body: !ready ? empty('search', t('say'), t('say_2')) : results || empty('search', t('none'), t('none_2')),
    };
  },
};
