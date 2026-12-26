/** The new look's Ad spend (lib/dashboard/day/pages/spend.mjs) and the columns it draws (day/charts.mjs). Invented campaigns. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withDay, partOf, OWNER, STAFF, NOW, DAY } from './helpers/day-harness.mjs';
import { open, until } from './helpers/day-page.mjs';
import { dayKey } from '../lib/dashboard/stats.mjs';
import { bucketsOf, niceTop } from '../lib/dashboard/day/charts.mjs';
import { SPEND_TEXTS } from '../lib/dashboard/day/pages/spend.mjs';

const PAGE = '/dashboard/day/spend';
const flat = (html) => html.replace(/<(style|script)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, '’').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const text = async (h, path, cookie) => (await h.get(path, cookie)).text();
const live = (html) => partOf(html, 'live');
const day = (back) => dayKey(NOW - back * DAY);
/** The number cells of every row of a table, as words: what the eye reads in one row. */
const numbers = (table) => [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*class="n"[^>]*>([\s\S]*?)<\/td>/g)].map((c) => flat(c[1]))).filter((r) => r.length);
const after = (html, title) => html.split(`<h2>${title}</h2>`)[1].split('</table>')[0];

/** Amounts that do not add up in binary, two names of one platform, money without a campaign, a won client, a wrong source. */
function money(h) {
  const put = (back, platform, campaign_id, spend_sar, over = {}) => h.db.upsertSpend({ day: day(back), platform, campaign_id, campaign_name: `Demo ${campaign_id || 'none'}`, spend_sar, clicks: 12, impressions: 1234, ...over });
  put(1, 'meta', '111', 0.1); put(2, 'facebook', '111', 0.2); put(3, 'meta', '111', 1234.56, { imported_at: NOW - 3_600_000 }); put(40, 'google', '222', 99.99, { clicks: null, impressions: null }); put(5, 'tiktok', '', 45.5); put(6, 'snapchat', '333', 10.005);
  put(120, 'meta', '111', 1000);
  h.client('A', { source: 'facebook', campaign_id: '111', stage: 'won', value_sar: 2_500_000.75, match_method: 'click_id' }); h.client('B', { source: 'meta', campaign_id: '111', stage: 'viewing', match_method: 'click_id' });
  h.client('C', { source: 'instagram-bio', campaign_id: '333', match_method: 'keyword' }); h.client('D', {});
}

test('the same sums as on the old page, to the last halala: every campaign row, all time, every entry', () => withDay(async (h) => {
  money(h);
  const owner = await h.login(OWNER);
  for (const q of ['', `?from=${day(3)}&to=${day(1)}`, `?from=${day(200)}&to=${day(0)}`]) {
    const old = await text(h, `/dashboard/spend${q}`, owner); const now = await text(h, `${PAGE}${q}`, owner);
    for (const [title, id] of [['Campaign ROI', 'roi'], ['Cost per lead — all time', 'ever'], ['Entries', 'entries']]) {
      const [a, b] = [numbers(after(old, title)), numbers(partOf(now, id))];
      const plain = (x) => x.replace(/(\.\d)0 (SAR|×)/, '$1 $2'); // the new pages write 45.50, the old ones 45.5
      assert.ok(a.length > 0, title); assert.deepEqual(b.map((r) => r.map(plain)).map((r) => r.map((x) => x.replace(/ (unmatched|platform mismatch|Check).*$/, ''))), a.map((r) => r.map((x) => x.replace(/ (unmatched|platform mismatch).*$/, ''))), `${title} ${q}`);
    }
  }
}));

test('the head: the money of the dates, how many clients are tied to a campaign, who is not, how fresh it is; the columns add up to it', () => withDay(async (h) => {
  money(h);
  const page = await text(h, PAGE, await h.login(OWNER));
  const tiles = flat(partOf(page, 'sums'));
  assert.match(tiles, /1,390\.36 SAR/); assert.match(tiles, /75% 3 of 4 clients/); assert.match(tiles, /amount 09:40 Today$/);
  const total = /([\d,.]+) SAR/.exec(tiles)[1];
  const drawn = [...partOf(page, 'chart').matchAll(/data-v="([\d.]+)"/g)].reduce((s, m) => s + Number(m[1]), 0);
  assert.equal(Math.round(drawn * 100) / 100, Number(total.replace(/,/g, '')), 'nothing is lost between the columns');
  assert.match(flat(partOf(page, 'chart')), /See it as a table/);
}));

test('the tags: a campaign whose clients came under another name, and money without a campaign, stay in sight', () => withDay(async (h) => {
  money(h);
  const page = await text(h, PAGE, await h.login(OWNER));
  const row = (id, words) => partOf(page, id).split('<tr').find((x) => x.includes(words)) ?? '';
  assert.match(flat(row('roi', 'Demo 333')), /The platform names do not match/); assert.match(flat(row('ever', 'Demo 333')), /check the UTM source/);
  assert.match(flat(row('roi', 'Without a campaign')), /45\.50 SAR/);
}));

test('money has two digits after the point or none; the day of an entry is written as a day; ten columns are cards before they are squeezed', () => withDay(async (h) => {
  money(h);
  const owner = await h.login(OWNER); const page = await text(h, PAGE, owner);
  assert.doesNotMatch(flat(live(page)), /\.\d SAR/); assert.doesNotMatch(flat(partOf(page, 'roi')), /\.00 SAR/);
  assert.match(partOf(page, 'roi'), /<table class="tb cards wide">/); assert.match(partOf(page, 'ever'), /<table class="tb cards">/);
  const entries = flat(partOf(page, 'entries')); assert.doesNotMatch(entries, /\d{4}-\d\d-\d\d/); assert.match(entries, /\d{1,2} [A-Z][a-z]+ 20\d\d/);
  assert.match(flat(partOf(await text(h, PAGE, `${owner}; bona_lang=ar`), 'entries')), /\d{1,2} [\u0600-\u06FF]+ 20\d\d/);
}));

test('the dates: 90 days unless asked, a bad date is the default, turned dates are turned back, and the ready ranges say which one is on', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const range = async (q) => { const p = await text(h, `${PAGE}${q}`, owner); return [/name="from"[^>]*value="([^"]*)"/.exec(p)[1], /name="to"[^>]*value="([^"]*)"/.exec(p)[1], /aria-current="true"[^>]*>([^<]*)/.exec(partOf(p, 'range'))?.[1] ?? null]; };
  assert.deepEqual(await range(''), [day(90), day(0), '90 days']); assert.deepEqual(await range('?from=nonsense&to=2026-02-31'), [day(90), day(0), '90 days']);
  assert.deepEqual(await range(`?from=${day(2)}&to=${day(9)}`), [day(9), day(2), null]); assert.deepEqual(await range(`?from=${day(6)}&to=${day(0)}`), [day(6), day(0), '7 days']);
  assert.deepEqual(await range(`?from=${day(0).slice(0, 8)}01&to=${day(0)}`), [`${day(0).slice(0, 8)}01`, day(0), 'This month']);
}));

test('a day or a platform nobody entered is a dash, in the table and at the column; only a recorded 0 is a 0', () => withDay(async (h) => {
  const put = (back, platform, spend_sar) => h.db.upsertSpend({ day: day(back), platform, campaign_id: '1', campaign_name: 'Demo', spend_sar, clicks: null, impressions: null });
  put(4, 'google', 10); put(4, 'meta', 5); put(3, 'meta', 0); put(2, 'meta', 20);
  const owner = await h.login(OWNER); const q = `${PAGE}?from=${day(4)}&to=${day(0)}`;
  const chart = partOf(await text(h, q, owner), 'chart');
  assert.deepEqual(numbers(chart), [['—', '—', '—'], ['—', '—', '—'], ['20 SAR', '—', '20 SAR'], ['0 SAR', '—', '0 SAR'], ['15 SAR', '10 SAR', '5 SAR']], 'newest first: all, Google, Meta');
  assert.deepEqual(chart.split('class="ch-tip"').slice(1).map((x) => flat(`<b ${x.split('</div>')[0]}`)), ['20 Dec 15 SAR 10 SAR Google 5 SAR Meta', '21 Dec 0 SAR 0 SAR Meta', '22 Dec 20 SAR 20 SAR Meta', '23 Dec —', '24 Dec —']);
  assert.deepEqual(numbers(partOf(await text(h, q, `${owner}; bona_lang=ar`), 'chart'))[0], ['—', '—', '—']);
  // Weeks: one with entries on some of its days is their sum, one without any is a dash.
  const weeks = numbers(partOf(await text(h, `${PAGE}?from=${day(41)}&to=${day(0)}`, owner), 'chart'));
  assert.deepEqual(weeks.slice(0, 2), [['35 SAR', '10 SAR', '25 SAR'], ['—', '—', '—']]);
}));

test('nothing yet, in both languages', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const page = await text(h, PAGE, owner); const words = flat(live(page));
  assert.match(words, /No spend in these dates/); assert.match(words, /No spend recorded yet/); assert.doesNotMatch(flat(partOf(page, 'sums')), /\b0 SAR/, 'unknown is a dash, never 0');
  assert.match(flat(live(await text(h, PAGE, `${owner}; bona_lang=ar`))), /لا يوجد إنفاق/);
}));

test('add an amount in place: posted, stored, on the page; an empty amount is refused and never read as 0', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const p = await open(h, owner, PAGE, ['day.js']);
  const form = p.one('add').querySelector('form'); const field = (n) => form.querySelector(`[name="${n}"]`);
  assert.equal(field('day').value, day(0));
  field('platform').value = 'meta'; field('campaign_id').value = '444'; // the stand-in browser knows no chosen option
  field('campaign_name').value = 'Demo four'; field('spend_sar').value = '12.34';
  p.click(form.querySelector('button')); await until(() => /Spend saved/.test(p.toast()), 'the word');
  assert.deepEqual(h.db.listSpend().map((r) => [r.day, r.platform, r.campaign_id, r.spend_sar, r.clicks]), [[day(0), 'meta', '444', 12.34, null]]);
  await until(() => /12\.34 SAR/.test(p.one('entries').textContent), 'the new line');
  const again = p.one('add').querySelector('form'); again.querySelector('[name="platform"]').value = 'meta'; again.querySelector('[name="spend_sar"]').value = ' ';
  p.click(again.querySelector('button')); await until(() => /Not saved/.test(p.toast()), 'the refusal');
  assert.equal(h.db.listSpend().length, 1);
}));

test('correct one: its values stand in the form, a platform that is not in the list too, and it replaces the row', () => withDay(async (h) => {
  h.db.upsertSpend({ day: day(3), platform: 'linkedin', campaign_id: 'a~b&c', campaign_name: 'Demo <b>', spend_sar: 50.25, clicks: 3, impressions: null });
  const owner = await h.login(OWNER);
  const list = partOf(await text(h, PAGE, owner), 'entries');
  const href = /href="([^"]*fix=[^"]*)"/.exec(list)[1].replace(/&amp;/g, '&');
  const page = await text(h, href, owner); const add = partOf(page, 'add');
  assert.match(page, /<details[^>]*id="add"[^>]* open[ >]/); assert.match(add, new RegExp(`type="hidden" name="day" value="${day(3)}"`)); assert.match(add, /type="hidden" name="platform" value="linkedin"/); assert.match(add, /type="hidden" name="campaign_id" value="a~b&amp;c"/);
  assert.match(flat(add), /21 Dec 2026 · linkedin · a~b&c/, 'what names the entry is read, not changed: another day would be a second entry'); assert.doesNotMatch(add, /<select|type="date"/);
  assert.match(add, /name="campaign_name"[^>]*value="Demo &lt;b&gt;"/); assert.match(add, /name="spend_sar"[^>]*value="50.25"/); assert.match(add, /name="clicks"[^>]*value="3"/); assert.match(add, /name="impressions"[^>]*value=""/);
  const p = await open(h, owner, href, ['day.js']);
  const form = p.one('add').querySelector('form'); form.querySelector('[name="spend_sar"]').value = '60';
  await p.api.redraw(); await p.api.redraw();
  assert.equal(p.one('add').querySelector('form').querySelector('[name="spend_sar"]').value, '60', 'the page is read again each minute: what was typed stays');
  p.click(form.querySelector('button')); await until(() => p.went.length > 0, 'the page without the correction');
  assert.doesNotMatch(p.went[0], /fix=/); assert.deepEqual(h.db.listSpend().map((r) => [r.platform, r.campaign_id, r.spend_sar]), [['linkedin', 'a~b&c', 60]]);
  assert.doesNotMatch(await text(h, `${PAGE}?fix=2026-01-01~meta~gone`, owner), /<details[^>]*id="add"[^>]* open/, 'a row that is gone: the empty form');
}));

test('without the script the form comes back to the new page, in the same dates, with a word; the old form as before', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const post = async (over) => (await h.form('/v1/admin/spend', { _dash: '1', day: day(0), platform: 'meta', spend_sar: '5', ...over }, owner)).headers.get('location');
  assert.equal(await post({ back: 'day', from: day(6), to: day(0) }), `${PAGE}?from=${day(6)}&to=${day(0)}&ok=1`); assert.equal(await post({ back: 'day', from: 'x"y' }), `${PAGE}?ok=1`);
  assert.equal(await post({ back: 'day', spend_sar: '' }), `${PAGE}?error=bad_request`); assert.equal(await post({}), '/dashboard/spend?ok=1'); assert.equal(await post({ spend_sar: '-1' }), '/dashboard/spend?error=bad_request');
  assert.match(flat(live(await text(h, `${PAGE}?ok=1`, owner))), /Spend saved/); assert.match(flat(live(await text(h, `${PAGE}?error=bad_request`, owner))), /Not saved/);
  assert.doesNotMatch(flat(live(await text(h, `${PAGE}?error=constructor`, owner))), /constructor|undefined/);
}));

test('signed out: the login; staff: a 404 while the look is old, then the page the old one gave them, with its form', () => withDay(async (h) => {
  money(h);
  const out = await h.get(PAGE); assert.equal(out.status, 302); assert.match(out.headers.get('location'), /^\/dashboard\/login/);
  const staff = await h.login(STAFF); assert.equal((await h.get(PAGE, staff)).status, 404);
  h.team.setSetting('dashboard_look', 'new');
  const mine = await text(h, PAGE, staff); const theirs = await text(h, PAGE, await h.login(OWNER));
  assert.equal(flat(live(mine)) === flat(live(theirs)), true); assert.match(partOf(mine, 'add'), /<form/);
  const moved = await h.get(`/dashboard/spend?from=${day(3)}`, staff); assert.equal(moved.headers.get('location'), `${PAGE}?from=${day(3)}`);
}));

test('the columns: a day each up to a month, then weeks, then months; every day stands in exactly one', () => {
  const span = (n) => bucketsOf(dayKey(NOW - (n - 1) * DAY), dayKey(NOW));
  assert.equal(span(7).length, 7); assert.equal(span(31).length, 31); assert.equal(span(91).length, 13); assert.ok(span(365).length <= 13); assert.equal(span(1).length, 1);
  for (const n of [1, 31, 32, 90, 91, 200, 1000]) {
    const all = span(n); assert.equal(all[0].from, dayKey(NOW - (n - 1) * DAY)); assert.equal(all.at(-1).to, dayKey(NOW));
    all.slice(1).forEach((b, i) => assert.equal(Date.parse(b.from) - Date.parse(all[i].to), DAY));
  }
  assert.deepEqual([0, 1, 3, 7, 12, 88, 1500, 9999.5].map(niceTop), [1, 1, 4, 8, 20, 100, 2000, 10000]);
});

test('every word stands in both languages, without a full stop', () => {
  for (const [k, v] of Object.entries(SPEND_TEXTS)) { assert.equal(v.length, 2, k); assert.match(v[1], /[\u0600-\u06FF]/, k); assert.doesNotMatch(v[0], /\.$/, k); }
});
