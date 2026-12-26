/** One client in the new look (lib/dashboard/day/pages/client.mjs): PRESENT-FUNCTIONS rows 2.39-2.47, 3.4, 3.5, 4.1 and 6.13. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { hrefOf } from '../lib/dashboard/day/pages.mjs';
import { withDay, withCalls, partOf as part, OWNER, STAFF, NOW, HOUR, DAY, HOME, HOME2, at } from './helpers/day-harness.mjs';
import { addTask, updateTask, bookViewing } from '../lib/lead-tasks.mjs';
import { CLIENT_TEXTS } from '../lib/dashboard/day/pages/client.mjs';

const URL_OF = (id) => `/dashboard/day/clients/${id}`;
const flat = (html) => html.replace(/<(style|head|script)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
async function page(h, cookie, id = 'L1', q = '') {
  const res = await h.get(`${URL_OF(id)}${q}`, cookie);
  const html = await res.text();
  assert.equal(res.status, 200, html.slice(0, 200));
  assert.deepEqual(h.logs.filter((l) => l.evt === 'dash.section_failed'), [], 'no part of the page failed in silence');
  return html;
}
const formsTo = (html, what) => [...html.matchAll(/<form[^>]*action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)].filter((m) => m[1].endsWith(what)).map((m) => ({ tag: m[0].slice(0, m[0].indexOf('>') + 1), html: m[2] }));
const one = (h, over = {}) => { h.team.setSetting('dashboard_look', 'new'); return h.client('L1', { name: 'Layan Bashir', interest: 'Apartment', district: 'Al Rawdah', budget: 'SAR 1,850,000', timeline: 'this month', stage: 'viewing', stage_ts: NOW - 3 * DAY, ...over }); };

test('who it is: name, wish, the ways to them, the stage line, and the photo of their home first on the side', () => withDay(async (h) => {
  one(h);
  const html = await page(h, await h.login(OWNER));
  assert.match(html, /<h1[^>]*><bdi>Layan Bashir<\/bdi><\/h1>/);
  const head = part(html, 'head');
  assert.match(flat(head), /Apartment, Al Rawdah/);
  assert.match(head, /href="\/dashboard\/day\/inbox\/L1"/); assert.match(head, /href="tel:\+9665000001\d\d"/);
  const line = part(html, 'line');
  assert.equal((line.match(/<li/g) ?? []).length, 7, 'Lost is no step on the way');
  assert.equal((line.match(/class="past"/g) ?? []).length, 3); assert.match(line, /<li aria-current="step">[^<]*Viewing/);
  const side = part(html, 'side');
  assert.ok(side.indexOf(`/dashboard/day/photo/${HOME.id}/large`) < side.indexOf('SAR 1,850,000'), 'the home stands on top');
  for (const w of ['Al Rawdah', 'this month', '+966 50 000 01']) assert.ok(flat(side).includes(w), w);
}));

test('with Bona’s own line there is one Call button, through the phone page; the number stays a link', () => withDay(async (h) => {
  one(h);
  const html = await page(h, await h.login(OWNER));
  const head = part(html, 'head');
  assert.match(head, /data-dial="lead" data-dial-id="L1"/); assert.match(head, /data-w-off="[^"]+"/); assert.doesNotMatch(head, /href="tel:/);
  assert.match(part(html, 'details'), /href="tel:\+9665000001\d\d"/);
}, { extra: withCalls }));

test('a lost client: the line says so and no step is shown as reached', () => withDay(async (h) => {
  one(h, { stage: 'lost' });
  const line = part(await page(h, await h.login(OWNER)), 'line');
  assert.match(flat(line), /Lost/); assert.doesNotMatch(line, /class="past"/);
}));

test('a stage move goes to the old route, says which stage the person saw, and offers Undo', () => withDay(async (h) => {
  one(h, { value_sar: 1850000 });
  const cookie = await h.login(OWNER);
  const [f] = formsTo(await page(h, cookie), '/v1/admin/leads/L1/stage');
  assert.match(f.html, /name="from" value="viewing"/); assert.match(f.html, /<option value="viewing" selected>/); assert.equal((f.html.match(/<option/g) ?? []).length, 8);
  assert.match(f.html, /name="value_sar"[^>]*value="1850000"/); assert.match(f.html, /name="note"/); assert.match(f.tag, /data-undo=/);
  assert.equal((await h.json('/v1/admin/leads/L1/stage', { stage: 'offer', from: 'viewing', value_sar: '1800000', note: 'Agreed on the phone' }, cookie)).status, 200);
  const history = flat(part(await page(h, cookie), 'history'));
  assert.match(history, /Moved to Offer/); assert.match(history, /Demo Owner/); assert.match(history, /Agreed on the phone/);
}));

test('next steps: an open viewing can be confirmed, moved, done or cancelled; one booked on the calendar is moved there', () => withDay(async (h) => {
  one(h);
  const booked = bookViewing(h.db, { leadId: 'L1', bookingId: 'bk1', listingId: HOME.id, slotStart: '2026-12-26T08:30:00Z', dueTs: at('11:30', '2026-12-26'), now: NOW });
  const ask = addTask(h.db, { leadId: 'L1', kind: 'viewing', details: { listing_id: HOME2.id, note: 'Two cars' }, dueTs: at('16:30'), now: NOW });
  addTask(h.db, { leadId: 'L1', kind: 'handoff', reason: 'buyer', details: { budget: 'SAR 2m', financing: 'bank', no_match: true, missed_rid: 'secret-rid' }, now: NOW });
  const steps = part(await page(h, await h.login(OWNER)), 'steps');
  const words = flat(steps);
  for (const w of ['Today 16:30', 'Two cars', 'To confirm', 'Saturday, 26 December 11:30', 'Confirmed', 'Move it in Google Calendar', 'SAR 2m', 'bank', 'Needs a home from outside']) assert.ok(words.includes(w), `${w} in ${words}`);
  assert.doesNotMatch(steps, /secret-rid/);
  const forms = formsTo(steps, '/v1/admin/leads/L1/task');
  const of = (id) => forms.filter((f) => f.html.includes(`value="${id}"`)).map((f) => /name="status" value="(\w+)"/.exec(f.html)?.[1]);
  assert.deepEqual(of(ask.task_id), ['confirmed', 'requested', 'cancelled']);
  assert.deepEqual(of(booked.task_id), ['done', 'cancelled'], 'its time is the calendar’s');
  assert.match(words, /Nothing is sent to the client/);
}));

test('a viewing is booked and a follow-up is set from the page; what is over stands folded away and can be opened again', () => withDay(async (h) => {
  one(h);
  const cookie = await h.login(OWNER);
  const over = addTask(h.db, { leadId: 'L1', kind: 'followup', details: { note: 'Send the plan' }, dueTs: NOW - DAY, now: NOW - 2 * DAY });
  updateTask(h.db, { leadId: 'L1', taskId: over.task_id, status: 'done', actor: 'Demo Owner', now: NOW });
  const html = await page(h, cookie);
  const news = formsTo(html, '/v1/admin/leads/L1/task').filter((f) => /name="kind"/.test(f.html));
  assert.deepEqual(news.map((f) => /name="kind" value="(\w+)"/.exec(f.html)[1]).sort(), ['followup', 'viewing']);
  for (const f of news) { assert.match(f.html, /type="datetime-local" name="due_at"[^>]*required/); assert.match(f.html, /name="note"/); }
  const past = part(html, 'past');
  assert.match(flat(past), /Send the plan/); assert.match(past, /name="status" value="open"/);
  assert.equal((await h.json('/v1/admin/leads/L1/task', { kind: 'viewing', due_at: '2026-12-26T11:30', note: '' }, cookie)).status, 200);
  assert.match(flat(part(await page(h, cookie), 'steps')), /Saturday, 26 December 11:30/);
}));

test('history: the newest first, a note with its writer, the site’s steps together, the first contact with its source', () => withDay(async (h) => {
  one(h, { session_id: 's1' });
  h.db.addTouchpoint({ lead_id: 'L1', ts: NOW - DAY, channel: 'whatsapp', event_type: 'lead_created', source: 'tiktok', campaign: 'Villas <b>', meta: {} });
  const put = h.db.db.prepare('INSERT INTO events (event_id, ts, name, session_id, listing_id, path, props) VALUES (?,?,?,?,?,?,?)');
  [['page_view', null, '/'], ['listing_view', HOME.id, '/properties/x/'], ['whatsapp_click', HOME.id, '/properties/x/']].forEach(([name, home, path], i) => put.run(`e${i}`, NOW - DAY - (10 - i) * 60_000, name, 's1', home, path, '{}'));
  const cookie = await h.login(OWNER);
  assert.equal((await h.json('/v1/admin/leads/L1/note', { note: 'Wants <i>parking</i>' }, cookie)).status, 200);
  const history = part(await page(h, cookie), 'history');
  const words = flat(history); let from = 0;
  for (const w of ['Note', 'Demo Owner', 'Wants &lt;i&gt;parking&lt;/i&gt;', 'First contact', 'TikTok', 'Villas &lt;b&gt;', 'On the site, 3 steps', 'Tapped WhatsApp', 'Looked at a home', 'Opened a page']) { const i = words.indexOf(w, from); assert.ok(i >= 0, `${w} after ${words.slice(from, from + 160)}`); from = i; }
  assert.equal((await h.json('/v1/admin/leads/L1/stage', { stage: 'offer' }, cookie)).status, 200);
  const moved = flat(part(await page(h, cookie), 'history'));
  assert.equal(moved.match(/Moved to Offer/g).length, 1); assert.doesNotMatch(moved, /lead_stage|ad platforms|On the site(?!, 3 steps)/, 'our own record of the stage is no step of the client');
  const [note] = formsTo(history, '/v1/admin/leads/L1/note');
  assert.match(note.html, /<textarea[^>]*name="note"[^>]*required/); assert.match(note.tag, /data-keep/, 'half-typed words are not drawn over');
}));

test('notes on the client: only what is not in the history already; one step on the site is told once', () => withDay(async (h) => {
  one(h, { notes: 'From the old list: wants a garden', session_id: 's1' });
  h.db.db.prepare('INSERT INTO events (event_id, ts, name, session_id, listing_id, path, props) VALUES (?,?,?,?,?,?,?)').run('e1', NOW - HOUR, 'brochure_download', 's1', HOME.id, '/x/', '{}');
  const cookie = await h.login(OWNER);
  await h.json('/v1/admin/leads/L1/note', { note: 'Two cars\nand a dog' }, cookie);
  let html = await page(h, cookie);
  assert.match(flat(part(html, 'notes')), /garden/); assert.doesNotMatch(flat(part(html, 'notes')), /Two cars|dog/);
  assert.equal(flat(part(html, 'history')).match(/Downloaded the brochure/g).length, 1);
  h.db.updateLead('L1', { notes: 'Two cars\nand a dog' });
  html = await page(h, cookie);
  assert.doesNotMatch(html, /id="notes"/); assert.match(flat(part(html, 'history')), /Two cars and a dog/);
}));

test('where they came from, in full, with what was agreed to; the old ids stay readable', () => withDay(async (h) => {
  one(h, { source: 'tiktok', medium: 'cpc', campaign: 'Winter villas', campaign_id: '123456', ref: 'BN-7K2', match_method: 'ref', session_id: 's-9', consent_ads: 1, consent_analytics: 0, language: 'ar', first_inbound_ts: NOW - 2 * HOUR, first_reply_ts: NOW - 2 * HOUR + 7 * 60_000 });
  const html = await page(h, await h.login(OWNER));
  const from = flat(part(html, 'source'));
  for (const w of ['TikTok', 'cpc', 'Winter villas', '123456', 'BN-7K2', 's-9', 'Ads yes, analytics no']) assert.ok(from.includes(w), `${w} in ${from}`);
  const side = flat(part(html, 'side'));
  for (const w of ['Arabic', '7 min', '@s.whatsapp.net', 'L1']) assert.ok(side.includes(w), `${w} in ${side}`);
}));

test('calls of this client, each a link; the state of the owner’s own WhatsApp note', () => withDay(async (h) => {
  const lead = one(h);
  h.call('c1', { minutes: 40, caller: lead.phone_e164 }); h.call('c2', { minutes: 90, caller: lead.phone_e164, missed: 0, seconds: 125 }); h.call('c3', { minutes: 95, caller: '966500000777' });
  const calls = part(await page(h, await h.login(OWNER)), 'calls');
  assert.deepEqual([...calls.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), [hrefOf('call', 'c1'), hrefOf('call', 'c2')]);
  assert.match(flat(calls), /Missed call/); assert.match(flat(calls), /2 min 05 s/);
}));

test('in the inbox or not: only an owner reads "to check" and "not a client", and only an owner moves', () => withDay(async (h) => {
  one(h);
  h.client('U1', { name: 'Maybe One', inbox_state: 'unsure' }); h.client('O1', { name: 'Not One', inbox_state: 'out' }); h.client('P1', { name: 'Phone Only', wa_jid: null });
  const owner = await h.login(OWNER);
  const state = async (id, cookie = owner) => part(await page(h, cookie, id), 'inbox-state');
  assert.match(flat(await state('U1')), /Waits for your decision/); assert.equal(formsTo(await state('U1'), '/move').length, 1); assert.equal(formsTo(await state('U1'), '/out').length, 1);
  assert.match(flat(await state('O1')), /Not a client/); assert.equal(formsTo(await state('O1'), '/move').length, 1); assert.equal(formsTo(await state('O1'), '/out').length, 0);
  assert.match(flat(await state('P1')), /no WhatsApp chat yet/); assert.doesNotMatch(part(await page(h, owner, 'P1'), 'head'), /day\/inbox\/P1/);
  assert.equal(formsTo(await state('L1'), '/move').length, 0); assert.equal(formsTo(await state('L1'), '/out').length, 1);
}));

test('a staff member: the client of the inbox with a note form, no tasks to change and no way in or out; any other client does not exist', () => withDay(async (h) => {
  one(h); h.client('U1', { inbox_state: 'unsure' });
  addTask(h.db, { leadId: 'L1', kind: 'viewing', dueTs: at('16:30'), now: NOW });
  const staff = await h.login(STAFF);
  const html = await page(h, staff);
  assert.equal(formsTo(html, '/note').length, 1); assert.equal(formsTo(html, '/stage').length, 1);
  assert.equal(formsTo(html, '/task').length, 0); assert.equal(formsTo(html, '/move').length + formsTo(html, '/out').length, 0); assert.doesNotMatch(html, /data-dial=/);
  assert.match(flat(part(html, 'steps')), /Today 16:30/);
  const none = await h.get(URL_OF('U1'), staff); const missing = await h.get(URL_OF('NOPE'), staff);
  assert.equal(none.status, 404); assert.equal(missing.status, 404);
  assert.equal(flat(await none.text()).replace(/U1/g, ''), flat(await missing.text()).replace(/NOPE/g, ''), 'the two pages say the same');
}));

test('the old address comes here with its words: saved, or why not', () => withDay(async (h) => {
  one(h);
  const cookie = await h.login(OWNER);
  assert.equal((await h.get('/dashboard/leads/L1?ok=note', cookie)).headers.get('location'), `${URL_OF('L1')}?ok=note`);
  for (const [q, words] of [['?ok=note', 'Note saved'], ['?ok=stage', 'Stage saved'], ['?ok=task', 'nothing was sent'], ['?error=empty_note', 'The note is empty'], ['?error=bad_value', 'number'], ['?error=bad_stage', 'stage'], ['?error=calendar_booked', 'Calendar'], ['?error=number_unchecked', 'number']]) {
    assert.match(flat(await page(h, cookie, 'L1', q)), new RegExp(words, 'i'), q);
  }
  assert.doesNotMatch(await page(h, cookie, 'L1', '?error=%3Cscript%3E'), /flash bad/, 'a code nobody knows says nothing');
}));

test('Arabic: the page turns around and no English word of ours is left', () => withDay(async (h) => {
  one(h, { name: 'ليان بشير', interest: 'شقة', district: 'الروضة', budget: '1,850,000', timeline: 'هذا الشهر', language: 'ar', source: 'whatsapp', session_id: 's1' });
  addTask(h.db, { leadId: 'L1', kind: 'viewing', details: { note: 'سيارتان' }, dueTs: at('16:30'), now: NOW });
  const cookie = await h.login(OWNER);
  await h.json('/v1/admin/leads/L1/note', { note: 'ملاحظة' }, cookie);
  const html = await (await h.get(URL_OF('L1'), `${cookie}; bona_lang=ar`)).text();
  assert.match(html, /<html lang="ar" dir="rtl"/);
  const words = flat(part(html, 'main')).replace(/Demo Owner|WhatsApp|Google|BONA|L1|\S*@s\.whatsapp\.net/g, '');
  assert.deepEqual(words.match(/[A-Za-z]{3,}/g) ?? [], []);
  for (const [key, pair] of Object.entries(CLIENT_TEXTS)) assert.ok(pair.length === 2 && pair[0] && pair[1], key);
}));

test('a hand-off says why in our words: who wrote “stop” never reads as asking for a person; an unknown code stays readable', () => withDay(async (h) => {
  one(h); const cookie = await h.login(OWNER);
  const say = async (reason, details = {}, lang = '') => { const task = addTask(h.db, { leadId: 'L1', kind: 'handoff', reason, details, now: NOW }); const words = flat(part(await page(h, `${cookie}${lang}`), 'steps')); updateTask(h.db, { leadId: 'L1', taskId: task.task_id, status: 'done', actor: 'x', now: NOW }); h.db.db.prepare('DELETE FROM lead_tasks').run(); return words; };
  for (const [reason, words] of [['stop', 'Asked us not to write'], ['deletion', 'Asked us to delete their data'], ['privacy', 'Asked about their data'], ['declined', 'Is not interested'], ['send_failed', 'A message to them did not go out'], ['booking_failed', 'A viewing could not be booked'], ['cap_day', 'The assistant is at its limit'], ['brain_refusal', 'The assistant could not answer']]) {
    const got = await say(reason); assert.ok(got.includes(words), `${reason}: ${got}`); assert.doesNotMatch(got, /Asked for a person/, reason);
  }
  assert.match(await say('person'), /Asked for a person/);
  for (const lang of ['', '; bona_lang=ar']) assert.doesNotMatch(await say('request_human', {}, lang), /request_human/, 'the assistant’s everyday hand-off');
  for (const reason of ['timeout', 'retell_error', 'commit_failed', 'bad_response', 'down', 'empty', 'price', 'budget', 'rate', 'auth', 'bad_request']) assert.match(await say(reason), /The assistant could not answer/, reason);
  assert.match(await say('Enquiry received'), /Needs a person .*Enquiry received/);
  assert.match(await say('some_new_code'), /Needs a person .*some_new_code/);
  assert.match(await say('stop', { note: 'He said enough' }), /Asked us not to write.*He said enough/);
  assert.match(await say('stop', {}, '; bona_lang=ar'), /طلب عدم مراسلته/);
}));

test('a cancelled viewing that was on the calendar cannot come back by a tap: its booking is gone; the others can', () => withDay(async (h) => {
  one(h); const cookie = await h.login(OWNER);
  const booked = bookViewing(h.db, { leadId: 'L1', bookingId: 'bk1', listingId: HOME.id, slotStart: '2026-12-26T08:30:00Z', dueTs: at('11:30', '2026-12-26'), now: NOW });
  const plain = addTask(h.db, { leadId: 'L1', kind: 'viewing', dueTs: at('16:30'), now: NOW });
  for (const x of [booked, plain]) updateTask(h.db, { leadId: 'L1', taskId: x.task_id, status: 'cancelled', actor: 'Demo Owner', now: NOW });
  const past = part(await page(h, cookie), 'past');
  const again = formsTo(past, '/v1/admin/leads/L1/task').map((f) => /name="task_id" value="([^"]+)"/.exec(f.html)[1]);
  assert.deepEqual(again, [plain.task_id]); assert.match(flat(past), /Its booking in Google Calendar is cancelled\. Book a new viewing/);
}));

test('an old hand-off is not opened again beside one that is open: the store keeps one', () => withDay(async (h) => {
  one(h); const cookie = await h.login(OWNER);
  const old = addTask(h.db, { leadId: 'L1', kind: 'handoff', reason: 'person', now: NOW - DAY }); updateTask(h.db, { leadId: 'L1', taskId: old.task_id, status: 'done', actor: 'x', now: NOW - HOUR });
  assert.equal(formsTo(part(await page(h, cookie), 'past'), '/task').length, 1);
  addTask(h.db, { leadId: 'L1', kind: 'handoff', reason: 'offer', now: NOW });
  assert.equal(formsTo(part(await page(h, cookie), 'past'), '/task').length, 0);
}));

test('the history and the channel are words, no codes, in both languages; an old line has its hour, another year its year', () => withDay(async (h) => {
  one(h, { channel: 'concierge_voice', created: Date.UTC(2025, 10, 12, 9, 5) }); const cookie = await h.login(OWNER);
  ['inbound_message', 'form_submit', 'concierge', 'manual', 'owner_contact'].forEach((event_type, i) => h.db.addTouchpoint({ lead_id: 'L1', ts: NOW - (20 + i) * DAY, channel: 'concierge_chat', event_type }));
  for (const lang of ['', '; bona_lang=ar']) {
    const html = await page(h, `${cookie}${lang}`); const words = `${flat(part(html, 'history'))} ${flat(part(html, 'details'))}`;
    assert.doesNotMatch(words, /inbound_message|form_submit|concierge|owner_contact|\bmanual\b/, words);
  }
  const html = await page(h, cookie); const words = flat(part(html, 'history'));
  for (const w of ['Wrote on WhatsApp', 'Sent a form', 'Talked to the assistant', 'Added by hand', 'Bona wrote to them']) assert.ok(words.includes(w), `${w} in ${words}`);
  assert.match(words, /4 December \d\d:\d\d/); assert.match(flat(part(html, 'details')), /Wednesday, 12 November 2025 12:05/);
}));

test('“Not a client” names the booked viewing that goes with it; “Open the chat” is offered only where a chat is', () => withDay(async (h) => {
  one(h); h.client('L2', { inbox_state: 'unsure', wa_jid: null, wa_lid: null }); h.client('L3', { inbox_state: 'unsure' }); const cookie = await h.login(OWNER);
  assert.doesNotMatch(flat(part(await page(h, cookie), 'inbox-state')), /Google Calendar/);
  bookViewing(h.db, { leadId: 'L1', bookingId: 'bk1', listingId: HOME.id, slotStart: '2026-12-26T08:30:00Z', dueTs: at('11:30', '2026-12-26'), now: NOW });
  assert.match(flat(part(await page(h, cookie), 'inbox-state')), /The booked viewing is cancelled in Google Calendar too/);
  const tag = async (id) => formsTo(part(await page(h, cookie, id), 'inbox-state'), '/move')[0].tag;
  assert.doesNotMatch(await tag('L2'), /data-next/); assert.match(await tag('L3'), /data-next=/);
}));

test('the note to the owner is called that for staff', () => withDay(async (h) => {
  one(h); h.db.db.prepare("INSERT INTO enquiry_receipts(event_id, payload_hash, lead_id, created, notify_status) VALUES('e1', 'x', 'L1', ?, 'sent')").run(NOW - HOUR);
  const side = async (who) => flat(part(await page(h, await h.login(who)), 'source'));
  assert.match(await side(OWNER), /Your WhatsApp note about them/);
  const staff = await side(STAFF); assert.match(staff, /WhatsApp note to the owner about them/); assert.doesNotMatch(staff, /Your WhatsApp/);
}));

test('a stage saved from the client’s page can be undone there, and a page that is too old does not overwrite a newer move', () => withDay(async (h) => {
  one(h, { stage: 'viewing' });
  const cookie = await h.login(OWNER);
  const [form] = formsTo(part(await page(h, cookie), 'line'), '/v1/admin/leads/L1/stage');
  const from = /name="from" value="(\w+)"/.exec(form.html)[1]; const undo = JSON.parse(/data-undo="([^"]+)"/.exec(form.tag)[1].replaceAll('&quot;', '"'));
  const save = (o) => h.json('/v1/admin/leads/L1/stage', { from, stage: 'offer', value_sar: '', note: '', ...o }, cookie);
  assert.equal((await save()).status, 200); assert.equal(h.db.getLead('L1').stage, 'offer');
  assert.equal((await save(undo)).status, 200); assert.equal(h.db.getLead('L1').stage, 'viewing');
  h.db.setStage('L1', 'won', { actor: 'Somebody else', now: NOW });
  const late = await save(); assert.equal(late.status, 409); assert.equal(h.db.getLead('L1').stage, 'won');
  assert.match(await page(h, cookie, 'L1', '?error=moved_since'), /class="flash bad"/);
}));
