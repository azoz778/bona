/** The new look's Numbers (lib/dashboard/day/pages/numbers.mjs): the old Desk's figures. Invented people and visits. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withDay, partOf, OWNER, STAFF, NOW, DAY } from './helpers/day-harness.mjs';
import { hrefOf } from '../lib/dashboard/day/pages.mjs';
import { MATCH_METHODS } from '../lib/leads.mjs';
import { NUMBERS_TEXTS } from '../lib/dashboard/day/pages/numbers.mjs';

const PAGE = '/dashboard/day/numbers';
const HOUR = 3_600_000;
const flat = (html) => html.replace(/<(style|script)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, '’').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const text = async (h, path, cookie) => (await h.get(path, cookie)).text();
const part = async (h, id, path, cookie) => flat(partOf(await text(h, path, cookie), id));

let n = 0;
const visit = (h, back, name = 'page_view', session = `s${n + 1}`) => { n += 1; h.db.db.prepare('INSERT INTO events (event_id, ts, name, session_id) VALUES (?,?,?,?)').run(`e${n}`, NOW - back * DAY, name, session); };
const viewing = (h, id, back) => h.db.db.prepare("INSERT INTO lead_stage_history (lead_id, stage, ts, actor) VALUES (?, 'viewing', ?, 'x')").run(id, NOW - back * DAY);
/** Four clients in the last 14 days and two before, taps and visits, a booked viewing, answered and unanswered ones. */
function book(h) {
  h.client('A', { created: NOW - 2 * DAY, first_inbound_ts: NOW - 2 * DAY, first_reply_ts: NOW - 2 * DAY + 10 * 60_000, source: 'google', medium: 'cpc', campaign: 'villas', campaign_id: '77', match_method: 'click_id', stage: 'viewing' });
  h.client('B', { created: NOW - 3 * DAY, first_inbound_ts: NOW - 3 * DAY, source: 'google', medium: 'cpc', campaign: 'villas', campaign_id: '77', match_method: 'time_window' });
  h.client('C', { created: NOW - 5 * HOUR, first_inbound_ts: NOW - 5 * HOUR, source: 'instagram', match_method: 'keyword', stage: 'contacted' });
  h.client('D', { created: NOW - 13 * DAY, first_inbound_ts: NOW - 13 * DAY, first_reply_ts: NOW - 13 * DAY + 3 * HOUR, stage: 'won', match_method: 'manual' });
  h.client('E', { created: NOW - 20 * DAY, first_inbound_ts: NOW - 20 * DAY, first_reply_ts: NOW - 20 * DAY + 60_000, stage: 'lost' }); h.client('F', { created: NOW - 60 * DAY, first_inbound_ts: NOW - 60 * DAY, first_reply_ts: NOW - 60 * DAY + 60_000, stage: 'qualified' });
  for (let i = 0; i < 6; i += 1) { visit(h, 1, 'whatsapp_click', 'tap'); visit(h, 4); } visit(h, 17); visit(h, 18, 'whatsapp_click', 'tap2');
  viewing(h, 'A', 1);
  h.db.upsertSpend({ day: '2026-12-20', platform: 'google', campaign_id: '77', campaign_name: 'villas', spend_sar: 301 });
}

test('now: who waits for a first reply, how long, how many over a day; the open clients; how fast the first answer is', () => withDay(async (h) => {
  book(h);
  const now = await part(h, 'now', PAGE, await h.login(OWNER));
  assert.match(now, /Waiting for a first reply 2 Longest 3 d · 1 over a day/); assert.match(now, /Open clients 4 6 in the book/); assert.match(now, /First reply, half are faster 5\.5 min Measured on 4 clients/);
}));

test('the dates: the same numbers as the old Desk, beside the same number of days before', () => withDay(async (h) => {
  book(h);
  const owner = await h.login(OWNER);
  const win = await part(h, 'win', PAGE, owner);
  assert.match(win, /New clients 4 3 more than the 14 days before/); assert.match(win, /Reached a viewing 1 1 more/); assert.match(win, /WhatsApp taps on the site 6 5 more/); assert.match(win, /Visits to the site 7 5 more/);
  const old = flat(await text(h, '/dashboard?days=14&look=old', owner));
  for (const w of [/Leads · 14 d 4/, /WhatsApp clicks · 14 d 6/, /Sessions · 14 d 7/, /Open leads 4 6 in the book/]) assert.match(old, w);
  assert.match(await part(h, 'win', `${PAGE}?days=7`, owner), /New clients 3 2 more than the 7 days before/); assert.match(await part(h, 'win', `${PAGE}?days=30`, owner), /New clients 5 5 more than the 30 days before/);
}));

test('the window: 7, 14, 30 or 90 days, 14 unless asked; weeks when it is 90; the columns add up', () => withDay(async (h) => {
  book(h);
  const owner = await h.login(OWNER);
  for (const [q, days, cols] of [['', 14, 14], ['?days=7', 7, 7], ['?days=30', 30, 30], ['?days=90', 90, 13], ['?days=abc', 14, 14], ['?days=5000', 90, 13]]) {
    const page = await text(h, `${PAGE}${q}`, owner); const chart = partOf(page, 'chart');
    assert.match(partOf(page, 'days'), new RegExp(`aria-current="true"[^>]*>${days} days`)); assert.equal(chart.match(/class="ch-c/g).length, cols, q);
    const drawn = (k) => [...chart.matchAll(new RegExp(`class="s${k}" style[^>]*data-v="(\\d+)"`, 'g'))].reduce((s, m) => s + Number(m[1]), 0);
    assert.equal(drawn(1), { 7: 3, 14: 4, 30: 5, 90: 6 }[days], q); assert.equal(drawn(2), 1);
  }
}));

test('where clients come from: every source with its share, first visit, taps, spend and cost, as on the old Desk', () => withDay(async (h) => {
  book(h);
  const page = await text(h, PAGE, await h.login(OWNER));
  const rows = partOf(page, 'sources').split('<tr').map(flat);
  const google = rows.find((r) => /Google/.test(r));
  assert.match(google, /Google cpc · villas · 77/); assert.match(google, /2 33%/); assert.match(google, /301 SAR/); assert.match(google, /150\.50 SAR/);
  assert.match(rows.find((r) => /Instagram/.test(r)), /1 17%/); assert.match(rows.find((r) => /Direct/.test(r)), /—/);
}));

test('how sure the source is: in words, with its share, and what is only a guess is called one', () => withDay(async (h) => {
  book(h);
  const q = await part(h, 'sure', PAGE, await h.login(OWNER));
  assert.match(q, /Certain, by the click id 1 17%/); assert.match(q, /By the words of the message 1/); assert.match(q, /Guessed from the time 1/); assert.match(q, /Entered by hand 1/); assert.match(q, /Not known 2/); assert.match(q, /1 of 6 is a guess, not proof/);
}));

test('from a tap to a client: a funnel only where one step holds the next', () => withDay(async (h) => {
  book(h);
  const owner = await h.login(OWNER);
  const nested = await part(h, 'funnel', PAGE, owner);
  assert.match(nested, /From a tap to a viewing/); assert.match(nested, /Tapped WhatsApp on the site 6 100% Became a client 4 67% Reached a viewing 1 17%/); assert.match(nested, /2 more taps than clients/); assert.doesNotMatch(nested, /never wrote/, 'one person can tap twice');
  h.db.db.prepare("DELETE FROM events WHERE name = 'whatsapp_click'").run();
  const loose = await part(h, 'funnel', PAGE, owner);
  assert.match(loose, /In these days/); assert.doesNotMatch(loose, /%/); assert.match(loose, /4 clients came against 0 taps, so most did not come by a tap on the site/);
}));

test('what the numbers say is true for small numbers too: "some", not "most"; viewings of older clients; the slowest of a few', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const tap = (n) => { for (let i = 0; i < n; i += 1) visit(h, 1, 'whatsapp_click'); };
  for (const id of ['A', 'B', 'C']) h.client(id, { first_inbound_ts: NOW - 60 * 60_000, first_reply_ts: NOW - 50 * 60_000 });
  tap(2);
  assert.match(await part(h, 'funnel', PAGE, owner), /3 clients came against 2 taps, so some did not come by a tap on the site/);
  tap(20);
  for (const id of ['A', 'B', 'C']) for (const back of [1, 2]) viewing(h, id, back);
  const older = await part(h, 'funnel', PAGE, owner);
  assert.match(older, /a client from before these days can reach a viewing now/); assert.doesNotMatch(older, /did not come by a tap/);
  const now = await part(h, 'now', PAGE, owner);
  assert.match(now, /Measured on 3 clients · The slowest took 10 min/); assert.doesNotMatch(now, /1 in 10/);
}));

test('where clients stand: how long one client is there, and "half" only for more than one', () => withDay(async (h) => {
  h.client('A', { stage: 'viewing', stage_ts: NOW - 3 * DAY }); for (const [id, back] of [['B', 1], ['C', 5], ['D', 9]]) h.client(id, { stage: 'contacted', stage_ts: NOW - back * DAY });
  const owner = await h.login(OWNER);
  const cells = async (cookie) => partOf(await text(h, PAGE, cookie), 'stages').split('<li>').slice(1).map(flat);
  const en = await cells(owner); assert.equal(en.length, 2);
  assert.match(en[0], /3 half for over 5 d$/); assert.match(en[1], /1 for 3 d( |$)/); assert.doesNotMatch(en[1], /half/);
  const ar = await cells(`${owner}; bona_lang=ar`); assert.match(ar[0], /نصفهم منذ أكثر من 5 ي/); assert.match(ar[1], /1 منذ 3 ي/); assert.doesNotMatch(ar[1], /نصفهم/);
}));

test('the days before are counted in right Arabic', () => withDay(async (h) => {
  const owner = `${await h.login(OWNER)}; bona_lang=ar`;
  assert.match(await part(h, 'win', `${PAGE}?days=7`, owner), /الـ 7 أيام السابقة/); assert.match(await part(h, 'win', `${PAGE}?days=30`, owner), /الـ 30 يومًا السابقة/); assert.match(await part(h, 'win', `${PAGE}?days=9`, owner), /الـ 9 أيام السابقة/);
}));

test('the pipeline in short: every stage with clients, how long they stand there, its board; the empty ones by name', () => withDay(async (h) => {
  book(h);
  const page = await text(h, PAGE, await h.login(OWNER)); const p = partOf(page, 'stages');
  assert.match(flat(p), /Contacted 1/); assert.match(flat(p), /Won 1/); assert.match(p, new RegExp(`href="${hrefOf('pipeline')}\\?stage=contacted"`)); assert.match(flat(p), /Empty now: Offer, Negotiation/i);
}));

test('nothing yet: dashes, not zeroes that look like facts; both languages', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const page = flat(partOf(await text(h, PAGE, owner), 'live'));
  assert.match(page, /Everyone had a reply/); assert.match(page, /First reply, half are faster —/); assert.match(page, /No clients yet/); assert.match(page, /Nothing in these days yet/); assert.doesNotMatch(page, /NaN|undefined|null|Infinity/);
  const ar = await text(h, PAGE, `${owner}; bona_lang=ar`); assert.match(ar, /dir="rtl"/); assert.match(flat(partOf(ar, 'live')), /عملاء جدد/); assert.doesNotMatch(flat(partOf(ar, 'live')), /NaN|undefined/);
}));

test('staff: 404 while the look is old; then the numbers of all, but only their own inbox in who waits; signed out: the login', () => withDay(async (h) => {
  book(h); h.db.updateLead('B', { inbox_state: null });
  const out = await h.get(PAGE); assert.equal(out.status, 302); assert.match(out.headers.get('location'), /^\/dashboard\/login/);
  const staff = await h.login(STAFF); assert.equal((await h.get(PAGE, staff)).status, 404);
  h.team.setSetting('dashboard_look', 'new');
  assert.match(await part(h, 'now', PAGE, staff), /Waiting for a first reply 1 Longest 5 h/); assert.match(await part(h, 'now', PAGE, await h.login(OWNER)), /Waiting for a first reply 2/);
  assert.match(await part(h, 'now', PAGE, staff), /Open clients 4 6 in the book/); assert.match(flat(await text(h, '/dashboard?look=old&days=14', staff)), /Waiting on you 1/);
  // The old Desk stays where it is, with its own window.
  assert.equal((await h.get('/dashboard?days=30', staff)).status, 200);
}));

test('one part that fails leaves the others standing', () => withDay(async (h) => {
  book(h); const owner = await h.login(OWNER);
  h.db.db.exec('DROP TABLE ad_spend');
  const page = await text(h, PAGE, owner);
  assert.match(flat(partOf(page, 'now')), /Open clients 4/); assert.match(flat(partOf(page, 'sources')), /did not load/); assert.ok(h.logs.some((l) => l.evt === 'dash.section_failed' && /numbers/.test(l.section)));
}));

test('every way a client can be tied to a source has its words', () => { for (const m of [...MATCH_METHODS, 'click_id', 'manual', 'unknown']) assert.ok(NUMBERS_TEXTS[`m_${m}`], m); });

test('every word stands in both languages, without a full stop', () => {
  for (const [k, v] of Object.entries(NUMBERS_TEXTS)) { assert.equal(v.length, 2, k); assert.match(v[1], /[\u0600-\u06FF]/, k); assert.doesNotMatch(v[0], /\.$/, k); }
});
