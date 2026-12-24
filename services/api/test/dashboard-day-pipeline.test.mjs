/** The new look's Pipeline (lib/dashboard/day/pages/pipeline.mjs): the board of the eight stages, and the list behind it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withDay, OWNER, STAFF, NOW, HOUR, DAY, HOME, HOME2, at } from './helpers/day-harness.mjs';
import { STAGES } from '../lib/db.mjs';
import { addTask } from '../lib/lead-tasks.mjs';
import { ASSETS } from '../lib/dashboard/assets.mjs';
import { hrefOf, newFor } from '../lib/dashboard/day/pages.mjs';
import { PIPELINE_TEXTS, COLUMN_CARDS } from '../lib/dashboard/day/pages/pipeline.mjs';

const URL_ = '/dashboard/day/pipeline';
const page = async (h, cookie, q = '') => (await h.get(`${URL_}${q}`, cookie)).text();
const flat = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, '’').replace(/\s+/g, ' ').trim();
const col = (html, stage) => html.split(`id="col-${stage}"`)[1]?.split('</section>')[0] ?? '';
const cards = (html) => [...html.matchAll(/<li class="card[^"]*"[^>]*data-lead="([^"]+)"/g)].map((m) => m[1]);
const card = (html, id) => html.split(`data-lead="${id}"`)[1]?.split('</li>')[0] ?? '';
const forms = (html) => [...html.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].map(([, attrs, inner]) => ({
  attrs, action: /action="([^"]*)"/.exec(attrs)[1], inner, fields: Object.fromEntries([...inner.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)].map((m) => [m[1], m[2]])) }));
/** Many leads at once, straight into the store. */
const crowd = (h, n, over = {}) => { for (let i = 0; i < n; i += 1) h.client(`${over.p ?? 'M'}${i}`, { first_reply_ts: NOW - DAY, created: NOW - DAY - i * 1000, phone_e164: `96651${String(i + (over.from ?? 0)).padStart(7, '0')}`, ...over.lead }); };

test('the board: one column per stage, in order, each with its real count, its name and its cards', () => withDay(async (h) => {
  h.client('L1', { stage: 'viewing' }); h.client('L2', { stage: 'viewing' }); h.client('L3', { stage: 'won' });
  const html = await page(h, await h.login(OWNER));
  assert.deepEqual([...html.matchAll(/<section class="col[^"]*" id="col-([a-z]+)"/g)].map((m) => m[1]), [...STAGES]);
  assert.match(flat(col(html, 'viewing')), /Viewing 2 /); assert.match(flat(col(html, 'won')), /Won 1 /); assert.match(flat(col(html, 'offer')), /Offer 0 /);
  assert.deepEqual(cards(col(html, 'viewing')).sort(), ['L1', 'L2']); assert.deepEqual(cards(col(html, 'won')), ['L3']); assert.deepEqual(cards(col(html, 'offer')), []);
  assert.match(flat(html), /Pipeline 3 clients/);
}));

test('a card: the photo of the home, the name, the wait, the value, and the ways to the client', () => withDay(async (h) => {
  h.client('L1', { stage: 'offer', value_sar: 3_150_000, messages: [['in', 47, 'Is the price final?']] });
  h.client('L2', { stage: 'offer', first_reply_ts: NOW - DAY, stage_ts: NOW - 3 * DAY, listing_id: HOME2.id, inbox_state: null });
  h.client('L3', { stage: 'offer', first_reply_ts: NOW - DAY, listing_id: null, phone_e164: '966500000777', name: null });
  addTask(h.db, { leadId: 'L3', kind: 'viewing', dueTs: at('16:30', '2026-12-25'), now: NOW });
  const html = await page(h, await h.login(OWNER));
  const one = card(html, 'L1');
  assert.match(one, new RegExp(`/dashboard/day/photo/${HOME.id}"`));
  assert.match(one, new RegExp(`href="${hrefOf('client', 'L1')}"`)); assert.match(one, new RegExp(`href="${hrefOf('chat', 'L1')}"`)); assert.match(one, /href="tel:\+9665000001\d\d"/);
  assert.match(flat(one), /Client L1 47 min/); assert.match(flat(one), /Deal SAR 3\.15m/); assert.match(flat(one), /Is the price final\?/);
  const two = card(html, 'L2');
  assert.match(two, /href="https:\/\/wa\.me\/9665000001\d\d"/, 'no chat here: WhatsApp itself, as on the old card');
  assert.match(flat(two), /Price SAR [\d.]+[mk]/, 'without a deal value: the price of the home, and it says so'); assert.match(flat(two), /In this stage for 3 d/);
  assert.doesNotMatch(flat(two), /Deal/);
  const three = card(html, 'L3');
  assert.match(flat(three), /No name …0777/); assert.match(flat(three), /Viewing on 25 December, 16:30/); assert.match(flat(three), /No photo/); assert.doesNotMatch(three, /<img/);
}));

test('in a column: who waits stands first in the order of Today, then who moved or wrote last', () => withDay(async (h) => {
  const answered = { stage: 'contacted', first_reply_ts: NOW - 3 * DAY };
  h.client('OLD', { ...answered, stage_ts: NOW - 9 * DAY, created: NOW - 9 * DAY });
  h.client('MOVED', { ...answered, stage_ts: NOW - HOUR, created: NOW - 30 * DAY });
  h.client('W20', { ...answered, messages: [['in', 20, 'Hi']] }); h.client('W90', { ...answered, messages: [['in', 90, 'Hi']] });
  h.client('MONTH', { ...answered, created: NOW - 40 * DAY, messages: [['in', 60 * 24 * 12, 'Hello?']] });
  const html = await page(h, await h.login(OWNER));
  assert.deepEqual(cards(col(html, 'contacted')), ['W90', 'W20', 'MONTH', 'MOVED', 'OLD']);
  assert.match(flat(card(html, 'MONTH')), /12 d/, 'Today sends here for who waits longer than a week');
}));

test('a full column shows its newest cards, never loses somebody who waits, and leads to the rest', () => withDay(async (h) => {
  h.client('WAITS', { stage: 'qualified', created: NOW - 60 * DAY, stage_ts: NOW - 60 * DAY, messages: [['in', 60 * 24 * 20, 'Hello?']] });
  crowd(h, COLUMN_CARDS + 5, { lead: { stage: 'qualified' } });
  const c = col(await page(h, await h.login(OWNER)), 'qualified');
  assert.equal(cards(c).length, COLUMN_CARDS); assert.equal(cards(c)[0], 'WAITS');
  assert.match(flat(c), new RegExp(`Qualified ${COLUMN_CARDS + 6} `));
  assert.match(c, new RegExp(`<a[^>]*href="${URL_}\\?list=1&amp;stage=qualified"[^>]*>[^<]*6 more`));
}));

test('the values of a column together, with their name; none where nobody has one', () => withDay(async (h) => {
  h.client('L1', { stage: 'offer', value_sar: 1_000_000 }); h.client('L2', { stage: 'offer', value_sar: 2_500_000 }); h.client('L3', { stage: 'viewing' }); h.client('OUT', { stage: 'offer', value_sar: 700_000, inbox_state: null });
  h.team.setSetting('dashboard_look', 'new');
  assert.match(flat(col(await page(h, await h.login(OWNER)), 'offer')), /Deals SAR 4\.2m/);
  const staff = await page(h, await h.login(STAFF));
  assert.match(flat(col(staff, 'offer')), /Deals SAR 3\.5m/, 'staff: only of the clients they see');
  assert.doesNotMatch(flat(col(staff, 'viewing')), /Deals/);
}));

test('staff: only clients of the inbox; the count is the whole pipeline’s and the column says why it shows fewer', () => withDay(async (h) => {
  h.client('IN', { stage: 'viewing' }); h.client('OUT', { stage: 'viewing', inbox_state: null }); h.client('NO', { stage: 'viewing', inbox_state: 'out' });
  h.team.setSetting('dashboard_look', 'new');
  const staff = await h.login(STAFF);
  for (const q of ['', '?stage=viewing', '?list=1', '?q=Client', '?q=OUT', '?move=OUT', '?list=1&move=NO']) assert.doesNotMatch(await page(h, staff, q), /Client OUT|Client NO|data-lead="(OUT|NO)"|leads\/OUT|leads\/NO/, q);
  const html = await page(h, staff);
  assert.match(flat(col(html, 'viewing')), /Viewing 3 /); assert.match(flat(col(html, 'viewing')), /2 not in the inbox/);
  assert.match(flat(html), /Pipeline 1 client\b/);
  const owner = await page(h, await h.login(OWNER));
  assert.deepEqual(cards(col(owner, 'viewing')).sort(), ['IN', 'NO', 'OUT']); assert.doesNotMatch(flat(owner), /not in the inbox/);
}));

test('one stage at a time on a phone: a switch with every stage and its count, and an old address opens its stage', () => withDay(async (h) => {
  h.client('L1', { stage: 'contacted' }); h.client('L2', { stage: 'won' });
  const owner = await h.login(OWNER);
  const at_ = (html) => [/<section class="col cur" id="col-([a-z]+)"/.exec(html)[1], /href="[^"]*\?stage=([a-z]+)"[^>]*aria-current="true"/.exec(html)[1]];
  const html = await page(h, owner);
  const nav = html.split('id="stages"')[1].split('</nav>')[0];
  assert.deepEqual([...nav.matchAll(/\?stage=([a-z]+)"/g)].map((m) => m[1]), [...STAGES]);
  assert.match(flat(nav), /New 0 Contacted 1 .* Won 1 Lost 0/);
  assert.deepEqual(at_(html), ['contacted', 'contacted'], 'the first stage that holds somebody');
  assert.deepEqual(at_(await page(h, owner, '?stage=won')), ['won', 'won']);
  assert.deepEqual(at_(await page(h, owner, '?stage=constructor')), ['contacted', 'contacted']);
}));

test('Move: a button on every card, a panel with the other stages, both posts are the old route with the marker and the stage we saw', () => withDay(async (h) => {
  h.client('L1', { stage: 'viewing', value_sar: 900_000 });
  const owner = await h.login(OWNER);
  assert.match(card(await page(h, owner), 'L1'), new RegExp(`<a[^>]*id="mv-L1"[^>]*href="${URL_}\\?stage=viewing&amp;move=L1"`));
  const html = await page(h, owner, '?stage=viewing&move=L1');
  const [to, won] = forms(html.split('id="move"')[1].split('</section>')[0]);
  for (const f of [to, won]) { assert.equal(f.action, '/v1/admin/leads/L1/stage'); assert.equal(f.fields._dash, '1'); assert.equal(f.fields.from, 'viewing'); assert.match(f.attrs, /data-undo="\{&quot;undo&quot;:&quot;1&quot;\}"/); }
  assert.deepEqual([...to.inner.matchAll(/name="stage" value="([a-z]+)"/g)].map((m) => m[1]), STAGES.filter((s) => s !== 'viewing' && s !== 'won'));
  assert.equal(won.fields.stage, 'won'); assert.equal(won.fields.value_sar, '900000', 'a sale is told to the ad platforms with its value, so it is asked');
  const res = await h.form(won.action, { ...won.fields, value_sar: '950000' }, owner);
  assert.equal(res.status, 303, 'works without the script'); assert.equal(h.db.getLead('L1').stage, 'won'); assert.equal(h.db.getLead('L1').value_sar, 950_000);
  assert.doesNotMatch(await page(h, owner, '?move=NOPE'), /id="move"/);
}));

test('without the script a move comes back to the board, at the new stage; a refused one to the panel, with the reason', () => withDay(async (h) => {
  h.client('L-1', { stage: 'viewing' });
  const owner = await h.login(OWNER);
  const go = (fields) => h.form('/v1/admin/leads/L-1/stage', { _dash: '1', back: 'day', from: 'viewing', ...fields }, owner).then((r) => [r.status, r.headers.get('location')]);
  const [to, won] = forms((await page(h, owner, '?move=L-1')).split('id="move"')[1].split('</section>')[0]);
  assert.equal(to.fields.back, 'day'); assert.equal(won.fields.back, 'day');
  assert.deepEqual(await go({ stage: 'won', value_sar: 'x' }), [303, `${URL_}?move=L-1&error=bad_value`]);
  assert.deepEqual(await go({ stage: 'offer' }), [303, `${URL_}?stage=offer`]);
  assert.deepEqual(await go({ stage: 'lost' }), [303, `${URL_}?move=L-1&error=moved_since`]); assert.equal(h.db.getLead('L-1').stage, 'offer');
  assert.match((await page(h, owner, '?move=L-1&error=moved_since')).split('id="move"')[1].split('</section>')[0], /role="alert">Not moved: somebody else moved this client/);
  for (const e of ['constructor', '%3Cb%3E']) assert.doesNotMatch(await page(h, owner, `?move=L-1&error=${e}`), /role="alert"/);
  assert.equal((await h.form('/v1/admin/leads/L-1/stage', { _dash: '1', stage: 'viewing' }, owner)).headers.get('location'), '/dashboard/leads/L-1?ok=stage', 'the old pages go on as they are');
}));

test('the script’s own panel stands ready outside the part that is drawn again, and what scrolls keeps its place', () => withDay(async (h) => {
  h.client('L1');
  const html = await page(h, await h.login(OWNER));
  const live = html.split('<div id="live">')[1];
  assert.match(html, /<script src="\/dashboard\/day-pipeline\.js" defer>/); assert.ok(ASSETS.has('/dashboard/day-pipeline.js'));
  assert.match(html, /<dialog id="mover"/); assert.match(html, /<template id="mover-t">/); assert.doesNotMatch(live, /<dialog|<template/);
  const t = html.split('<template id="mover-t">')[1].split('</template>')[0];
  assert.deepEqual(forms(t).map((f) => [f.action, f.fields.from]), [['/v1/admin/leads/:id/stage', ''], ['/v1/admin/leads/:id/stage', '']]);
  for (const s of STAGES) assert.match(html, new RegExp(`id="col-${s}" data-again`), 'each column scrolls, and is drawn again from the inside');
  assert.doesNotMatch(live, /id="board"/);
}));

test('the list: search over the same fields, who waits first, and the full table one tap away', () => withDay(async (h) => {
  h.client('L1', { name: 'Tariq Hamdan', stage: 'viewing', district: 'Al Rayyan', interest: 'Villa', timeline: 'This month', source: 'meta', campaign: 'villas_dec', first_reply_ts: NOW - HOUR });
  h.client('L2', { name: 'Maha', stage: 'new', district: 'Al Rayyan', first_inbound_ts: NOW - 3 * HOUR }); h.client('L3', { name: 'Other', district: 'Obhur' });
  const owner = await h.login(OWNER);
  const html = await page(h, owner, '?q=rayyan');
  assert.deepEqual(cards(html), ['L2', 'L1']); assert.match(html, /<input[^>]*name="q"[^>]*value="rayyan"/);
  assert.match(flat(html), /Waiting for a first reply 1 .* Everyone else 1 /);
  const one = flat(card(html, 'L1'));
  for (const s of [/\+966 50 000 0\d{3}/, /Al Rayyan · Villa · This month/, /meta · villas_dec/, new RegExp(HOME.id), /Viewing/]) assert.match(one, s);
  assert.match(card(html, 'L1'), /href="https:\/\/wa\.me\//); assert.match(card(html, 'L1'), /href="tel:/); assert.match(card(html, 'L1'), /id="mv-L1"/);
  assert.match(html, /href="\/dashboard\/leads\?q=rayyan&amp;look=old"/);
  assert.deepEqual(cards(await page(h, owner, '?q=rayyan&stage=viewing')), ['L1']);
  assert.match(flat(await page(h, owner, '?q=zzz')), /No client matches/);
}));

test('the list says how fast the first reply was', () => withDay(async (h) => {
  h.client('L1', { stage: 'viewing', first_inbound_ts: NOW - 5 * HOUR, first_reply_ts: NOW - 3 * HOUR }); h.client('L2', { stage: 'viewing', first_inbound_ts: NOW - HOUR, first_reply_ts: NOW - HOUR });
  h.client('L3', { stage: 'won', first_inbound_ts: null, first_reply_ts: null });
  const html = await page(h, await h.login(OWNER), '?list=1');
  assert.match(card(html, 'L1'), /You replied in 2 h</); assert.match(card(html, 'L2'), /You replied</); assert.doesNotMatch(card(html, 'L3'), /You replied/);
}));

test('paging past 500 clients: 200 a page, the filter kept, and a page past the end is the last one', () => withDay(async (h) => {
  crowd(h, 512, { lead: { stage: 'contacted' } });
  const owner = await h.login(OWNER);
  assert.match(flat(col(await page(h, owner), 'contacted')), /Contacted 512 /);
  const seen = new Set();
  let html = await page(h, owner, '?list=1&stage=contacted');
  assert.match(flat(html), /1–200 of 512/); cards(html).forEach((id) => seen.add(id));
  for (let n = 0; n < 2; n += 1) { const next = /href="([^"]*)"[^>]*rel="next"/.exec(html)[1].replaceAll('&amp;', '&'); assert.match(next, /stage=contacted/); html = await (await h.get(next, owner)).text(); cards(html).forEach((id) => seen.add(id)); }
  assert.equal(seen.size, 512); assert.doesNotMatch(html, /rel="next"/); assert.match(html, /rel="prev"/); assert.match(flat(html), /401–512 of 512/);
  assert.match(flat(await page(h, owner, '?page=99&list=1')), /401–512 of 512/);
}));

test('who waits on another page is still counted', () => withDay(async (h) => {
  crowd(h, 205); h.client('FAR', { created: NOW - 90 * DAY, first_reply_ts: null });
  assert.match(flat(await page(h, await h.login(OWNER), '?list=1')), /1 waiting for a first reply on other pages/);
}));

test('what a client wrote is only text', () => withDay(async (h) => {
  const bad = '"><img src=x onerror=alert(1)>';
  h.client('L1', { name: bad, district: bad, interest: bad, source: bad, campaign: bad, messages: [['in', 5, bad]] });
  const owner = await h.login(OWNER);
  for (const q of ['', '?q=onerror', `?q=${encodeURIComponent(bad)}`, '?move=L1']) { const html = await page(h, owner, q); assert.doesNotMatch(html, /<img src=x/, q); assert.match(html, /&lt;img src=x/, q); }
}));

test('Arabic: right to left, every text in both languages', () => withDay(async (h) => {
  h.client('L1', { stage: 'offer', value_sar: 3_150_000 });
  const owner = `${await h.login(OWNER)}; bona_lang=ar`;
  const html = await page(h, owner);
  assert.match(html, /<html lang="ar" dir="rtl"/); assert.match(flat(html), /الصفقات/); assert.match(flat(col(html, 'offer')), /3\.15 مليون ريال/);
  assert.equal((await h.get(`${URL_}?list=1&move=L1`, owner)).status, 200);
  for (const [k, v] of Object.entries(PIPELINE_TEXTS)) { assert.equal(v.length, 2, k); assert.ok(v[0].trim(), k); assert.match(v[1], /[؀-ۿ]/, k); }
}));

test('the old Leads address and the search field lead here; the old page stays one tap away', () => withDay(async (h) => {
  assert.equal(newFor('/dashboard/leads', new URLSearchParams()), URL_); assert.equal(hrefOf('pipeline'), URL_);
  assert.equal(hrefOf('search'), URL_, 'until the search page is built');
  h.client('L1');
  const staff = await h.login(STAFF);
  assert.equal((await h.get(URL_, staff)).status, 404, 'closed while the look is old');
  h.team.setSetting('dashboard_look', 'new');
  const moved = await h.get('/dashboard/leads?stage=won&q=a&page=2', staff);
  assert.equal(moved.status, 302); assert.equal(moved.headers.get('location'), `${URL_}?stage=won&q=a&page=2`);
  assert.equal((await h.get('/dashboard/leads?look=old&stage=won', staff)).status, 200);
}));

test('who waits cannot be read: the board still opens', () => withDay(async (h) => {
  h.client('L1', { stage: 'offer' });
  const owner = await h.login(OWNER);
  h.calls.list = () => { throw new Error('calls are away'); };
  const res = await h.get(URL_, owner);
  assert.equal(res.status, 200); assert.deepEqual(cards(col(await res.text(), 'offer')), ['L1']);
  assert.ok(h.logs.some((l) => l.evt === 'dash.section_failed'));
}));
