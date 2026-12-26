/**
 * The Calls page's search and filters, who answered, and the phone line's newer states (26 Dec 2026). Every name and number is made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCalls } from '../lib/calls.mjs';
import { openDb } from '../lib/db.mjs';
import { callDetailPage, callRow, callsPage, reasonLabel } from '../lib/dashboard/render-calls.mjs';
import { NOW, OWNER, STAFF, withDay } from './helpers/day-harness.mjs';

const MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(400, 7)]);
const CALLER = '966500000177';
const iso = (minutesAgo) => new Date(NOW - minutesAgo * 60_000).toISOString();
const idOf = (n) => `bona-20261224-101500-${String(n).padStart(6, '0')}`;

/** A phone record as the line sends it, `n` minutes ago. */
function record(n, { details = {}, ...over } = {}) {
  return {
    schema: 'bona-call-record/1', call_id: idOf(n), direction: 'inbound', caller: `+${CALLER}`, started_at: iso(n), ended_at: iso(n - 1), duration_s: 57,
    end_reason: 'goodbye', language: 'Arabic', turns: [], details: { recording_declined: false, listing_ids: [], ...details },
    listings: { found: [], shown: [] }, summary: 'Inbound call.', audio: { status: 'ok' }, ...over,
  };
}
function withStore(fn) {
  const db = openDb(':memory:');
  try { return fn({ db, calls: createCalls({ db, now: () => NOW }) }); } finally { db.close(); }
}

/* ---------------- the line's newer states ---------------- */

test('a call without the notice is stored as such, takes no audio, and the page says why in words', () => withStore(({ calls }) => {
  assert.equal(calls.upsertPhone(record(5, { audio: { status: 'no_notice' } })).audio, 'none');
  const call = calls.get(idOf(5));
  assert.equal(call.audio_status, 'no_notice');
  assert.equal(calls.storeAudio(idOf(5), MP3).error, 'not_wanted');
  assert.match(callDetailPage({ call }), /No recording: the caller could not be told that calls are recorded, so nothing was recorded\./);
  assert.match(callRow(calls.list()[0], null), /<span class="pl">Not recorded<\/span>/);
}));

test('a caller who said no: declined wins over every other state, however the line says it', () => withStore(({ calls }) => {
  calls.upsertPhone(record(5, { audio: { status: 'declined' } }));
  calls.upsertPhone(record(6, { recording_declined: true }));
  calls.upsertPhone(record(7, { details: { recording_declined: true }, audio: { status: 'no_notice' } }));
  for (const n of [5, 6, 7]) assert.equal(calls.get(idOf(n)).audio_status, 'declined', `call ${n}`);
  assert.match(callDetailPage({ call: calls.get(idOf(6)) }), /The caller declined recording: no recording is kept\./);
  assert.match(callRow(calls.list()[0], null), /<span class="pl">Declined recording<\/span>/);
}));

test('an audio state nobody knows is still "missing", and a call without one of the new states has no new tag', () => withStore(({ calls }) => {
  calls.upsertPhone(record(5, { audio: { status: 'something else' } }));
  assert.equal(calls.get(idOf(5)).audio_status, 'missing');
  assert.doesNotMatch(callRow(calls.list()[0], null), /Not recorded|Declined recording/);
}));

test('a call the line was restarted in says so, on the list and on its page', () => withStore(({ calls }) => {
  calls.upsertPhone(record(5, { end_reason: 'line restarted' }));
  assert.equal(calls.get(idOf(5)).end_reason, 'line restarted');
  assert.equal(reasonLabel('line restarted'), 'Cut off: the line restarted');
  assert.match(callRow(calls.list()[0], null), /Cut off: the line restarted/);
  assert.match(callDetailPage({ call: calls.get(idOf(5)) }), /Cut off: the line restarted/);
}));

test('every way the phone line ends a call has its words', () => {
  assert.equal(reasonLabel('answer failed'), 'Cut off when we answered: nobody spoke');
  // bona-line call_record.py and realtime_agent.py, and human_engine.py for a call that a person has.
  for (const code of ['goodbye', 'silence', 'time limit', 'cap', 'caller hung up', 'owner took over', 'owner hung up', 'staff hung up', 'missed', 'failed', 'answer failed',
    'model session lost', 'model failed', 'service restart', 'line restarted', 'no answer', 'not connected', 'customer hung up', 'off']) assert.notEqual(reasonLabel(code), code);
});

/* ---------------- who answered, and the filters ---------------- */

/** One call of every kind, newest first: 1 the assistant, 2 a person, 3 the assistant and then a person, 4 missed, 5 placed by us, 6 never came up, 7 the website. */
function oneOfEach(calls) {
  calls.upsertPhone(record(1));
  calls.upsertPhone(record(2, { staff: { user: 'u1', name: 'المالك' } }));
  calls.upsertPhone(record(3, { staff: { user: 'u1', name: 'Demo Owner', spans: [{ from: 5, to: 40 }] } }));
  calls.upsertPhone(record(4, { call_id: 'bona-20261224-101500-m00004', end_reason: 'missed', audio: { status: 'none' } }));
  calls.upsertPhone(record(5, { direction: 'outbound', end_reason: 'no answer', staff: { user: 'u1', name: 'Demo Owner' } }));
  calls.upsertPhone(record(6, { end_reason: 'failed', audio: { status: 'failed' } }));
  calls.addWeb({ callId: 'rtc_u0_seven', startedAt: NOW - 7 * 60_000, seconds: 40, locale: 'en', transcript: 'Visitor: hello' });
}
const numbers = (rows) => rows.map((r) => (r.kind === 'web' ? 7 : Number(r.call_id.slice(-1))));

test('filters: the assistant, a person, missed, outgoing; a call both had is in both', () => withStore(({ calls }) => {
  oneOfEach(calls);
  const want = { all: [1, 2, 3, 4, 5, 6, 7], ai: [1, 3, 7], person: [2, 3], missed: [4], out: [5], phone: [1, 2, 3, 4, 5, 6], web: [7] };
  for (const [show, rows] of Object.entries(want)) {
    assert.deepEqual(numbers(calls.list({ show })), rows, show);
    assert.equal(calls.count(show), rows.length, show);
  }
}));

test('a row whose saved details cannot be read is still listed, as the assistant’s', () => withStore(({ db, calls }) => {
  calls.upsertPhone(record(1, { staff: { user: 'u1', name: 'Demo Owner' } }));
  for (const details of ['{broken', null]) {
    db.db.prepare('UPDATE calls SET details = ?').run(details);
    assert.deepEqual(numbers(calls.list({ show: 'ai' })), [1]);
    assert.deepEqual(numbers(calls.list({ show: 'person' })), []);
  }
}));

test('the list says who answered; a call nobody took and one that never came up name nobody', () => withStore(({ calls }) => {
  oneOfEach(calls);
  const said = Object.fromEntries(calls.list().map((c) => [numbers([c])[0], callRow(c, null)]));
  assert.match(said[1], /<span>Answered by the AI<\/span>/);
  assert.match(said[2], /<span>Answered by <bdi>المالك<\/bdi><\/span>/);
  assert.match(said[3], /<span>Answered by the AI, then <bdi>Demo Owner<\/bdi><\/span>/);
  assert.match(said[5], /<span>Called by <bdi>Demo Owner<\/bdi><\/span>/);
  assert.match(said[7], /<span>Answered by the AI<\/span>/);
  for (const n of [4, 6]) assert.doesNotMatch(said[n], /Answered by|Called by/, `call ${n}`);
}));

test('a call the line picked up, could not confirm and cut was answered by nobody; one the owner took over on the phone, by both', () => withStore(({ calls }) => {
  calls.upsertPhone(record(1, { end_reason: 'answer failed', audio: { status: 'none' } }));
  calls.upsertPhone(record(2, { end_reason: 'owner took over' }));
  assert.deepEqual(calls.list().map((c) => c.answered), [null, 'both']);
  for (const show of ['ai', 'person']) assert.deepEqual(numbers(calls.list({ show })), [2], show);
  const [cut, taken] = calls.list().map((c) => callRow(c, null));
  assert.doesNotMatch(cut, /Answered by/);
  assert.match(taken, /<span>Answered by the AI, then <bdi>A team member<\/bdi><\/span>/);
}));

/* ---------------- the search ---------------- */

test('search: a number in any usual form, a name in either spelling, the words of the call, a home', () => withStore(({ calls }) => {
  calls.upsertPhone(record(1, { details: { name: 'أحمد التجربة', area: 'Obhur', listing_ids: ['BONA-W003'] } }));
  calls.upsertPhone(record(2, { caller: '+966500000288', turns: [{ role: 'caller', text: 'Do you have a villa with a pool?', t: 2 }] }));
  calls.upsertPhone(record(3, { caller: 'hidden', details: { name: 'Demo Person', callback_number: '0500000399' } }));
  calls.upsertPhone(record(4, { caller: '+966110000001' }));
  const find = (q, show) => numbers(calls.search(q, { show }));
  for (const q of ['0500000177', '+966 50 000 0177', '00966500000177', '٠٥٠٠٠٠٠١٧٧', '500000177', '0177']) assert.deepEqual(find(q), [1], q);
  assert.deepEqual(find('0110000001'), [4], 'a landline with its 0');
  assert.deepEqual(find('+966500000399'), [3], 'the number the caller gave');
  assert.deepEqual(find('احمد'), [1], 'the other spelling');
  assert.deepEqual(find('w003'), [1]);
  assert.deepEqual(find('POOL villa'), [2], 'every word, in any order');
  assert.deepEqual(find('villa garden'), []);
  assert.deepEqual(find('assistant'), [], 'the store’s own words are not the call’s');
  assert.deepEqual(find('demo', 'missed'), [], 'inside the filter only');
}));

test('search: the last digits of a number are never looked for in the date of a call’s id; a whole id finds its call', () => withStore(({ calls }) => {
  calls.upsertPhone(record(1));
  calls.upsertPhone(record(2, { caller: '+966500001224' }));
  for (const q of ['1224', '١٢٢٤']) assert.deepEqual(numbers(calls.search(q)), [2], q);
  assert.deepEqual(calls.search('bona'), [], 'every phone call’s id starts with it');
  assert.deepEqual(numbers(calls.search(idOf(1))), [1]);
}));

test('search: a client’s name and number find the call through the lead its reader may see, and only then', () => withStore(({ calls }) => {
  calls.upsertPhone(record(1));
  calls.addWeb({ callId: 'rtc_u0_seven', startedAt: NOW - 7 * 60_000, seconds: 40, locale: 'en', leadId: 'LEAD-W', transcript: 'Visitor: hello' });
  const leadOf = (call) => (call.lead_id ? { name: 'Web Client', phone_e164: '966500000555' } : { name: 'Phone Client', phone_e164: CALLER });
  assert.deepEqual(numbers(calls.search('phone client', { leadOf })), [1]);
  assert.deepEqual(numbers(calls.search('0500000555', { leadOf })), [7]);
  assert.deepEqual(calls.search('client'), []);
}));

/* ---------------- the page ---------------- */

const text = async (res) => { assert.equal(res.status, 200); return res.text(); };
const listed = (html) => [...html.matchAll(/<span class="nm"><a href="\/dashboard\/calls\/([^"]+)"/g)].map((m) => m[1]);
const links = (html) => [...html.matchAll(/href="(\/dashboard\/calls(?:\?[^"]*)?)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));

test('the page: the search, the filter and the page number keep each other', () => withDay(async ({ calls, get, login }) => {
  for (let n = 1; n <= 53; n += 1) calls.upsertPhone(record(n, { details: { name: 'Demo Buyer' } }));
  calls.upsertPhone(record(60, { details: { name: 'Demo Buyer' }, staff: { user: 'u1', name: 'Demo Owner' } }));
  calls.upsertPhone(record(61, { details: { name: 'Somebody' } }));
  const cookie = await login(OWNER);
  const first = await text(await get('/dashboard/calls?show=ai&q=demo+buyer', cookie));
  assert.equal(listed(first).length, 50);
  assert.match(first, /53 calls found/);
  assert.match(first, /<input id="c-q" type="search" name="q" value="demo buyer"/);
  assert.match(first, /<input type="hidden" name="show" value="ai">/, 'a new search stays in the filter');
  const to = links(first);
  for (const href of ['/dashboard/calls?q=demo+buyer', '/dashboard/calls?show=person&q=demo+buyer', '/dashboard/calls?show=out&q=demo+buyer', '/dashboard/calls?show=ai&q=demo+buyer&page=2', '/dashboard/calls?show=ai']) {
    assert.ok(to.includes(href), href);
  }
  const second = await text(await get('/dashboard/calls?show=ai&q=demo+buyer&page=2', cookie));
  assert.deepEqual(listed(second), [idOf(51), idOf(52), idOf(53)]);
  assert.ok(links(second).includes('/dashboard/calls?show=ai&q=demo+buyer'), 'back to the first page');
  assert.deepEqual(listed(await text(await get('/dashboard/calls?show=ai&q=demo+buyer&page=9', cookie))), listed(second), 'a page past the end is the last one');
  assert.deepEqual(listed(await text(await get('/dashboard/calls?show=person&q=demo+buyer', cookie))), [idOf(60)]);
  const all = await text(await get('/dashboard/calls?q=++', cookie));
  assert.match(all, /55 calls ·/, 'an empty search is no search');
  assert.ok(!all.includes('name="show"'));
}));

test('the page: nothing found says so, and what was typed is shown as text', () => withDay(async ({ calls, get, login, logs }) => {
  calls.upsertPhone(record(1));
  const cookie = await login(OWNER);
  const html = await text(await get(`/dashboard/calls?q=${encodeURIComponent('"><b>nobody')}`, cookie));
  assert.match(html, /No calls match this search\./);
  assert.ok(html.includes('value="&quot;&gt;&lt;b&gt;nobody"'));
  assert.ok(!JSON.stringify(logs).includes('nobody'), 'no log line holds the search');
  assert.match(await text(await get('/dashboard/calls?show=out', cookie)), /No calls yet\./);
  assert.equal(listed(await text(await get('/dashboard/calls?show=nonsense', cookie))).length, 1, 'an unknown filter is all');
}));

test('the page: a staff member never finds a call by a client who is not theirs to see', () => withDay(async ({ calls, client, get, login }) => {
  client('LEAD-IN', { phone_e164: '966500000611', name: 'Inbox Client' });
  client('LEAD-OUT', { phone_e164: '966500000622', name: 'Hidden Client', inbox_state: null });
  calls.upsertPhone(record(1, { caller: '+966500000611' }));
  calls.upsertPhone(record(2, { caller: '+966500000622' }));
  const [owner, staff] = [await login(OWNER), await login(STAFF)];
  assert.deepEqual(listed(await text(await get('/dashboard/calls?q=client', owner))), [idOf(1), idOf(2)]);
  assert.deepEqual(listed(await text(await get('/dashboard/calls?q=client', staff))), [idOf(1)]);
  assert.deepEqual(listed(await text(await get('/dashboard/calls?q=0500000622', staff))), [idOf(2)], 'the number stands on the call’s own page for everybody');
}));

test('the page: seven filters stand on as many lines as a phone needs', () => {
  const html = callsPage({ rows: [], show: 'out' });
  assert.match(html, /<div class="seg" style="flex-wrap:wrap">/);
  assert.match(html, /<a class="on" href="\/dashboard\/calls\?show=out">Outbound<\/a>/);
  for (const words of ['All', 'AI answered', 'Person answered', 'Missed', 'Outbound', 'Phone line', 'Website']) assert.ok(html.includes(`>${words}</a>`), words);
});

/* ---------------- the new look ---------------- */

const NEW = '/dashboard/day/calls';
const plain = (html) => html.replace(/<(style|script)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const dayRows = (html) => [...html.matchAll(/data-call="([^"]+)"/g)].map((m) => m[1]);
const dayRow = (html, id) => plain(html.split(`data-call="${id}"`)[1].split('</li>')[0].replace(/^[^>]*>/, ''));
const dayLinks = (html) => [...html.matchAll(/href="(\/dashboard\/day\/calls(?:\?[^"]*)?)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));

test('the new look: the search, the filter and the page number keep each other; typed words are not drawn over', () => withDay(async ({ calls, get, login }) => {
  for (let n = 1; n <= 53; n += 1) calls.upsertPhone(record(n, { details: { name: 'Demo Buyer' } }));
  calls.upsertPhone(record(60, { details: { name: 'Demo Buyer' }, staff: { user: 'u1', name: 'Demo Owner' } }));
  const cookie = await login(OWNER);
  const html = await text(await get(`${NEW}?show=ai&q=demo+buyer`, cookie));
  assert.equal(dayRows(html).length, 50);
  const form = html.slice(html.indexOf('<form class="find-c"'), html.indexOf('id="live"'));
  assert.match(form, /<input class="field" type="search" name="q" value="demo buyer"/, 'the field stands above the part that is drawn again');
  assert.match(form, /<input type="hidden" name="show" value="ai">/);
  for (const href of [`${NEW}?show=ai`, `${NEW}?q=demo+buyer`, `${NEW}?show=person&q=demo+buyer`, `${NEW}?show=ai&q=demo+buyer&page=2`]) assert.ok(dayLinks(html).includes(href), href);
  assert.match(plain(html), /All Assistant 53 Person Missed Outgoing Phone Website/, 'while searching only the open filter has a count: its own');
  assert.deepEqual(dayRows(await text(await get(`${NEW}?show=ai&q=demo+buyer&page=2`, cookie))), [idOf(51), idOf(52), idOf(53)]);
  assert.match(plain(await text(await get(NEW, cookie))), /All 54 Assistant 53 Person 1 Missed 0 Outgoing 0 Phone 54 Website 0/);
  assert.match(plain(await text(await get(`${NEW}?q=nobody`, cookie))), /No calls match/);
}));

test('the new look says who answered and why a call has no recording, in both languages', () => withDay(async ({ calls, get, login }) => {
  oneOfEach(calls);
  calls.upsertPhone(record(8, { audio: { status: 'no_notice' } }));
  calls.upsertPhone(record(9, { audio: { status: 'declined' } }));
  const cookie = await login(OWNER);
  const en = await text(await get(NEW, cookie)); const ar = await text(await get(NEW, `${cookie}; bona_lang=ar`));
  const said = {
    1: [/Answered by the assistant/, /رد عليها المساعد/], 2: [/Answered by المالك/, /رد عليها المالك/], 3: [/Answered by the assistant, then Demo Owner/, /رد عليها المساعد ثم Demo Owner/],
    5: [/Called by Demo Owner/, /أجراها Demo Owner/], 8: [/Not recorded/, /لم تُسجَّل/], 9: [/Declined recording/, /رفض التسجيل/],
  };
  for (const [n, [english, arabic]] of Object.entries(said)) { assert.match(dayRow(en, idOf(n)), english); assert.match(dayRow(ar, idOf(n)), arabic); }
  assert.match(en, /Answered by <bdi>المالك<\/bdi>/, 'a name keeps its own direction');
  for (const id of ['bona-20261224-101500-m00004', idOf(6)]) assert.doesNotMatch(dayRow(en, id), /Answered|Called by/);
  for (const [filter, word] of [['Assistant', 'المساعد'], ['Person', 'شخص'], ['Outgoing', 'الصادرة']]) { assert.match(plain(en), new RegExp(`${filter} \\d`)); assert.match(plain(ar), new RegExp(`${word} \\d`)); }
  assert.match(plain(await text(await get(`${NEW}/${idOf(8)}`, cookie))), /The caller could not be told that calls are recorded, so nothing was recorded/);
  assert.match(plain(await text(await get(`${NEW}/${idOf(8)}`, `${cookie}; bona_lang=ar`))), /تعذّر إبلاغ المتصل بأن المكالمات تُسجَّل، فلم يُسجَّل شيء/);
}));

test('the new look: a call that was cut when the line answered names nobody and says so; one the owner took over had both', () => withDay(async ({ calls, get, login }) => {
  calls.upsertPhone(record(1, { end_reason: 'answer failed', audio: { status: 'none' } }));
  calls.upsertPhone(record(2, { end_reason: 'owner took over' }));
  const cookie = await login(OWNER);
  const en = await text(await get(NEW, cookie)); const ar = await text(await get(NEW, `${cookie}; bona_lang=ar`));
  assert.match(dayRow(en, idOf(1)), /Cut off when we answered: nobody spoke/); assert.match(dayRow(ar, idOf(1)), /انقطعت عند الرد: لم يتحدث أحد/);
  assert.doesNotMatch(dayRow(en, idOf(1)), /Answered by/); assert.doesNotMatch(dayRow(ar, idOf(1)), /رد عليها/);
  assert.match(dayRow(en, idOf(2)), /Answered by the assistant, then A team member/);
  for (const show of ['ai', 'person']) assert.deepEqual(dayRows(await text(await get(`${NEW}?show=${show}`, cookie))), [idOf(2)], show);
}));
