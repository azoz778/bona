/** The new look's Viewings (lib/dashboard/day/pages/viewings.mjs): the week, a list by day, what still needs us, and what a change does. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withDay, fakeWhatsApp, partOf, OWNER, OTHER_OWNER, STAFF, NOW, HOUR, HOME, HOME2, at } from './helpers/day-harness.mjs';
import { addTask, bookViewing, tasksForLead, updateTask } from '../lib/lead-tasks.mjs';
import { createViewing } from '../lib/viewing.mjs';
import { hrefOf } from '../lib/dashboard/day/pages.mjs';
import { VIEWING_TEXTS } from '../lib/dashboard/day/pages/viewings.mjs';

const URL_ = '/dashboard/day/viewings';
const page = async (h, cookie, q = '') => (await h.get(`${URL_}${q}`, cookie)).text();
const flat = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, '’').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const text = (s) => s.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&');
const forms = (html) => [...html.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].map(([, attrs, inner]) => ({
  attrs, inner, action: /action="([^"]*)"/.exec(attrs)?.[1] ?? '', undo: /data-undo="([^"]*)"/.exec(attrs) ? JSON.parse(text(/data-undo="([^"]*)"/.exec(attrs)[1])) : null, words: flat(inner),
  fields: Object.fromEntries([...inner.matchAll(/<input[^>]*type="hidden"[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)].map((m) => [m[1], text(m[2])])) }));
/** The form in `html` whose button says this. */
const formOf = (html, words) => forms(html).find((f) => f.words.endsWith(words)) ?? assert.fail(`no form "${words}" in: ${forms(html).map((f) => f.words).join(' | ')}`);
/** Posts a form of the page as day.js does; `over`: what the person typed. */
const press = (h, cookie, f, over = {}) => { const { _dash, ...fields } = f.fields; assert.equal(_dash, '1', 'the marker of a plain post'); return h.json(f.action, { ...fields, ...over }, cookie); };
const viewing = (h, id, when, over = {}) => addTask(h.db, { leadId: id, kind: 'viewing', dueTs: when, now: NOW - HOUR, ...over });
const follow = (h, id, when, note) => addTask(h.db, { leadId: id, kind: 'followup', dueTs: when, details: { note }, now: NOW - HOUR });
/** A viewing the assistant booked: its task, and its row in the bookings as lib/viewing.mjs writes it. */
function booked(h, id, when, bookingId = `b-${id}`) {
  const task = bookViewing(h.db, { leadId: id, bookingId, listingId: HOME2.id, slotStart: 'x', dueTs: when, now: NOW - HOUR });
  h.db.db.prepare("INSERT INTO viewing_bookings (booking_id, lead_id, task_id, listing_id, start_ts, end_ts, event_id, status, client_told, created, updated) VALUES (?,?,?,?,?,?,?,'booked',1,?,?)")
    .run(bookingId, id, task.task_id, HOME2.id, when, when + HOUR, `ev${bookingId}`, NOW - HOUR, NOW - HOUR);
  return task;
}
/** The dashboard with the real viewing hooks, as index.mjs wires them, over a WhatsApp that counts what reaches it. */
const live = (fn) => { const wa = fakeWhatsApp(); return withDay((h) => fn(h, wa), { extra: (o) => { const v = createViewing({ db: o.db, now: o.now });
  return { ...wa.extra(o), hooks: { onTaskChange: (task, patch) => v.onTaskChange(task, patch), onLeadLeaving: (id) => v.onLeadLeaving(id) } }; } }); };
const taskOf = (h, id) => tasksForLead(h.db, id)[0];
const day = (html, iso) => partOf(html, `d-${iso}`);
const column = (html, iso) => html.split(`data-col="${iso}"`)[1]?.split('data-col=')[0].split('</section>')[0] ?? '';

/* ---------------- who opens it ---------------- */

test('the owner’s own account opens it while the look is old; staff and another owner get the 404 of an unknown page', () => withDay(async (h) => {
  assert.equal((await h.get(URL_, await h.login(OWNER))).status, 200);
  assert.equal((await h.get(URL_, await h.login(STAFF))).status, 404); assert.equal((await h.get(URL_, await h.login(OTHER_OWNER))).status, 404);
  const out = await h.get(URL_); assert.equal(out.status, 302); assert.match(out.headers.get('location'), /\/dashboard\/login/);
}));

test('it stands in the menu and in the phone’s bar, and Today’s line leads to it', () => withDay(async (h) => {
  const cookie = await h.login(OWNER); const html = await page(h, cookie);
  assert.match(partOf(html, 'rail-menu'), /href="\/dashboard\/day\/viewings" aria-current="page"/); assert.match(partOf(html, 'tabbar'), /href="\/dashboard\/day\/viewings"/);
  assert.match(partOf(await (await h.get('/dashboard/day', cookie)).text(), 'day'), /href="\/dashboard\/day\/viewings"/);
}));

/* ---------------- the week ---------------- */

test('the week runs from Sunday to Saturday, and each day holds its own viewings and follow-ups in Riyadh time', () => withDay(async (h) => {
  h.client('L1', { name: 'Ziad Omar' }); h.client('L2', { name: 'Rana' }); h.client('L3'); h.client('L4'); h.client('L5');
  viewing(h, 'L1', at('13:00')); viewing(h, 'L2', at('00:30', '2026-12-25')); follow(h, 'L3', at('16:00', '2026-12-20'), 'Send the plan');
  viewing(h, 'L4', at('23:30', '2026-12-19')); viewing(h, 'L5', at('00:00', '2026-12-27'));
  const html = await page(h, await h.login(OWNER)); const week = partOf(html, 'week');
  assert.deepEqual([...week.matchAll(/data-col="([^"]+)"/g)].map((m) => m[1]), ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26']);
  assert.match(flat(week), /Sun 20 Mon 21 Tue 22 Wed 23 Thu 24 Fri 25 Sat 26/);
  assert.match(flat(column(week, '2026-12-24')), /13:00 Ziad Omar/); assert.match(flat(column(week, '2026-12-25')), /00:30 Rana/, 'half past midnight in Riyadh is that day, not the one before');
  assert.match(flat(column(week, '2026-12-20')), /16:00 Send the plan/);
  assert.doesNotMatch(week, /23:30/); assert.equal([...week.matchAll(/class="ev /g)].length, 3, 'the evening before and the next Sunday are other weeks');
  for (const iso of ['2026-12-20', '2026-12-24', '2026-12-25']) assert.notEqual(day(html, iso), '', 'the same days are the list of a phone');
  assert.match(flat(day(html, '2026-12-24')), /13:00 .*Ziad Omar/); assert.match(html, /<section class="dl cur" id="d-2026-12-24"/, 'the phone opens on today');
  assert.match(flat(partOf(html, 'when')), /20–26 December/);
}));

test('another week by its day; the arrows; a day that is none is today; the year when it is another one', () => withDay(async (h) => {
  h.client('L1', { name: 'Ziad Omar' }); viewing(h, 'L1', at('17:00', '2026-12-29'));
  const cookie = await h.login(OWNER); const html = await page(h, cookie, '?day=2026-12-29');
  assert.match(flat(column(html, '2026-12-29')), /17:00 Ziad Omar/); assert.match(html, /<section class="dl cur" id="d-2026-12-29"/); assert.match(flat(partOf(html, 'when')), /27 December – 2 January 2027/);
  assert.match(html, /rel="prev" href="\/dashboard\/day\/viewings\?day=2026-12-22"/); assert.match(html, /rel="next" href="\/dashboard\/day\/viewings\?day=2027-01-05"/); assert.match(html, /<a class="btn" id="to-today" href="\/dashboard\/day\/viewings" data-here data-today="2026-12-24">Today</);
  for (const bad of ['2026-02-30', '2026-13-01', 'x', '9999-01-01', '2026-12-24T10:00', "2026-12-24'"]) assert.match(await page(h, cookie, `?day=${encodeURIComponent(bad)}`), /<section class="dl cur" id="d-2026-12-24"/, bad);
  assert.match(await page(h, cookie), /id="to-today"[^>]* hidden>/, 'no button to where one already is');
  assert.match(await page(h, cookie, '?day=2026-12-26'), /id="to-today"[^>]* class="btn inwk"|class="btn inwk" id="to-today"/, 'on a computer this week is already there'); assert.doesNotMatch(html, /class="btn inwk"/);
}));

test('a card: the home the viewing is about, its photo, the client, the state, and the ways to them', () => withDay(async (h) => {
  h.client('L1', { name: 'Ziad Omar' }); h.client('L2', { name: null, listing_id: null, inbox_state: null, phone_e164: '966500000777' });
  booked(h, 'L1', at('13:00')); viewing(h, 'L2', at('15:00'));
  const html = await page(h, await h.login(OWNER)); const d = day(html, '2026-12-24');
  const [, one, two] = d.split('<li class="vc');
  assert.match(one, new RegExp(`/dashboard/day/photo/${HOME2.id}"`), 'the home of the viewing, not the one the client asked about first');
  assert.match(one, new RegExp(`href="${hrefOf('client', 'L1')}"`)); assert.match(one, new RegExp(`href="${hrefOf('chat', 'L1')}"`)); assert.match(one, /href="tel:\+9665000001\d\d"/); assert.match(flat(one), /Confirmed/);
  assert.match(flat(two), /No name …0777/); assert.match(flat(two), /To confirm/); assert.match(two, /href="https:\/\/wa\.me\/966500000777"/, 'no chat here: WhatsApp itself'); assert.match(flat(two), /No photo/);
}));

test('a home with an exact place on the map has directions; another one has none and makes none up', () => withDay(async (h) => {
  const exact = h.inventory.all().find((l) => l.mapPrecision === 'exact' && l.map); const vague = h.inventory.all().find((l) => l.mapPrecision !== 'exact');
  h.client('L1', { listing_id: exact.id }); h.client('L2', { listing_id: vague.id }); viewing(h, 'L1', at('13:00')); viewing(h, 'L2', at('15:00'));
  const [, one, two] = day(await page(h, await h.login(OWNER)), '2026-12-24').split('<li class="vc');
  assert.ok(one.includes(`https://maps.google.com/?q=${exact.map.lat},${exact.map.lng}`)); assert.doesNotMatch(two, /maps\.google/);
}));

test('a done viewing stays on its day, a cancelled one goes; two at one time stand side by side and each names the other', () => withDay(async (h) => {
  for (const id of ['L1', 'L2', 'L3', 'L4', 'L5']) h.client(id);
  const done = viewing(h, 'L1', at('09:00')); updateTask(h.db, { leadId: 'L1', taskId: done.task_id, status: 'done', actor: 'x', now: NOW });
  const gone = viewing(h, 'L2', at('13:00')); updateTask(h.db, { leadId: 'L2', taskId: gone.task_id, status: 'cancelled', actor: 'x', now: NOW });
  viewing(h, 'L3', at('17:00')); viewing(h, 'L4', at('17:30')); viewing(h, 'L5', at('18:30'));
  const html = await page(h, await h.login(OWNER)); const col = column(html, '2026-12-24');
  assert.match(col, /class="ev done/); assert.doesNotMatch(col, /Client L2/); assert.equal([...col.matchAll(/--of:2/g)].length, 2, 'half the width each'); assert.match(col, /--of:1/);
  const d = day(html, '2026-12-24');
  assert.match(flat(d), /Client L3 .*At the same hour: Client L4 17:30/); assert.match(flat(d), /Client L4 .*At the same hour: Client L3 17:00/);
  assert.equal([...flat(d).matchAll(/At the same hour/g)].length, 2, '18:30 begins when 17:30 is over');
}));

test('the server’s and the phone’s own time zone change nothing', () => withDay(async (h) => {
  h.client('L1'); h.client('L2'); viewing(h, 'L1', at('00:15', '2026-12-25')); viewing(h, 'L2', at('23:45'));
  const cookie = await h.login(OWNER); const here = process.env.TZ; const seen = [];
  try { for (const zone of ['Asia/Riyadh', 'Pacific/Auckland', 'America/Los_Angeles']) { process.env.TZ = zone; seen.push(partOf(await page(h, cookie), 'live')); } } finally { if (here === undefined) delete process.env.TZ; else process.env.TZ = here; }
  assert.ok(seen[0].length > 1000); assert.ok(seen[1] === seen[0] && seen[2] === seen[0]);
  assert.match(flat(column(seen[1], '2026-12-25')), /00:15/);
}));

/* ---------------- changes ---------------- */

test('Confirm, with Undo: the state changes, nobody is written to, and the toast says so', () => live(async (h, wa) => {
  h.client('L1'); const task = viewing(h, 'L1', at('13:00')); const cookie = await h.login(OWNER);
  const f = formOf(day(await page(h, cookie), '2026-12-24'), 'Confirm');
  assert.match(f.attrs, /data-day/); assert.match(f.attrs, /data-done="Confirmed\. The client was not told"/); assert.equal(f.action, '/v1/admin/leads/L1/task'); assert.equal(f.fields.task_id, task.task_id);
  assert.match(f.attrs, new RegExp(`data-next="${hrefOf('chat', 'L1')}"`), 'the step that follows: to tell them');
  assert.equal((await press(h, cookie, f)).status, 200); assert.equal(taskOf(h, 'L1').status, 'confirmed');
  assert.equal((await press(h, cookie, f, f.undo)).status, 200); assert.equal(taskOf(h, 'L1').status, 'requested'); assert.equal(taskOf(h, 'L1').due_ts, at('13:00'));
  assert.equal(wa.calls.length, 0);
}));

test('another time for a request: Riyadh time, to confirm again; Undo brings back the time and the state it had', () => live(async (h, wa) => {
  h.client('L1'); const task = viewing(h, 'L1', at('13:00')); updateTask(h.db, { leadId: 'L1', taskId: task.task_id, status: 'confirmed', now: NOW - HOUR }); const cookie = await h.login(OWNER);
  const f = formOf(day(await page(h, cookie), '2026-12-24'), 'Save'); assert.match(f.inner, /type="datetime-local" name="due_at" value="2026-12-24T13:00"/);
  assert.equal((await press(h, cookie, f, { due_at: '2026-12-26T17:30' })).status, 200);
  assert.equal(taskOf(h, 'L1').due_ts, at('17:30', '2026-12-26')); assert.equal(taskOf(h, 'L1').status, 'requested');
  assert.equal((await press(h, cookie, f, { due_at: '2026-12-26T17:30', ...f.undo })).status, 200);
  assert.equal(taskOf(h, 'L1').due_ts, at('13:00')); assert.equal(taskOf(h, 'L1').status, 'confirmed'); assert.equal(wa.calls.length, 0);
}));

test('a viewing booked on the calendar has no time field anywhere: the page says who decides, and leads there', () => withDay(async (h) => {
  h.client('L1'); const task = booked(h, 'L1', at('13:00')); const cookie = await h.login(OWNER);
  for (const html of [day(await page(h, cookie), '2026-12-24'), partOf(await page(h, cookie, `?day=2026-12-24&v=${task.task_id}`), 'one')]) {
    assert.doesNotMatch(html, /name="due_at"/); assert.match(flat(html), /Google Calendar decides the time/); assert.match(flat(html), /Move it there\. Bona reads the calendar at 05:00 and shows the new time then/);
    assert.match(html, /href="https:\/\/calendar\.google\.com\/calendar\/r\/day\/2026\/12\/24"/);
  }
  assert.doesNotMatch(partOf(await page(h, cookie), 'week'), /data-move/, 'and it cannot be dragged');
  assert.equal((await h.json('/v1/admin/leads/L1/task', { task_id: task.task_id, status: 'confirmed', due_at: '2026-12-25T13:00' }, cookie)).status, 409, 'the old route’s own rule');
}));

test('Cancel asks first in the page’s own words: a booked one also leaves Google Calendar, a plain one can be taken back', () => live(async (h, wa) => {
  h.client('L1'); h.client('L2'); booked(h, 'L1', at('13:00')); viewing(h, 'L2', at('15:00')); const cookie = await h.login(OWNER);
  const [, one, two] = day(await page(h, cookie), '2026-12-24').split('<li class="vc');
  assert.match(one, /<details class="when end"><summary class="btn">Cancel<\/summary>/); const f = formOf(one, 'Yes, cancel it');
  assert.match(f.words, /This also cancels it in Google Calendar\. The client is not told/); assert.equal(f.undo, null, 'the event is gone then: nothing to take back');
  const g = formOf(two, 'Yes, cancel it'); assert.doesNotMatch(g.words, /Google/); assert.match(g.words, /The client is not told/);
  assert.equal((await press(h, cookie, g)).status, 200); assert.equal(taskOf(h, 'L2').status, 'cancelled');
  assert.equal((await press(h, cookie, g, g.undo)).status, 200); assert.equal(taskOf(h, 'L2').status, 'requested');
  assert.equal((await press(h, cookie, f)).status, 200); assert.equal(taskOf(h, 'L1').status, 'cancelled');
  assert.equal(h.db.db.prepare("SELECT status FROM viewing_bookings WHERE booking_id = 'b-L1'").get().status, 'cancel_pending'); assert.equal(wa.calls.length, 0);
}));

const settled = (h, id) => h.db.db.prepare("UPDATE viewing_bookings SET status = 'done' WHERE booking_id = ?").run(`b-${id}`);
test('a booked viewing that is over: Bona reads its event no longer, so the page sends nobody to Google; a new viewing for that client is one tap', () => live(async (h) => {
  h.client('L1'); const task = booked(h, 'L1', at('09:00')); const cookie = await h.login(OWNER);
  const check = async (when) => { for (const html of [day(await page(h, cookie), '2026-12-24'), partOf(await page(h, cookie, `?v=${task.task_id}`), 'one'), partOf(await page(h, cookie), 't-over')]) {
    assert.doesNotMatch(flat(html), /Move it there|Google Calendar decides/, when); assert.match(flat(html), /Bona follows it no longer in Google Calendar/, when); assert.match(html, /href="\/dashboard\/day\/viewings\?[^"]*new=viewing&amp;lead=L1" data-new/, when); assert.doesNotMatch(html, /name="due_at"/, when); } };
  await check('before the worker has closed it'); settled(h, 'L1'); await check('after it');
  const f = formOf(day(await page(h, cookie), '2026-12-24'), 'Yes, cancel it'); assert.doesNotMatch(f.words, /Google/, 'its event stays in the calendar'); assert.notEqual(f.undo, null);
  await press(h, cookie, f); assert.equal(h.db.db.prepare('SELECT status FROM viewing_bookings').get().status, 'done'); const one = partOf(await page(h, cookie, `?v=${task.task_id}`), 'one');
  assert.doesNotMatch(flat(one), /Google/); await press(h, cookie, formOf(one, 'Open again')); assert.equal(taskOf(h, 'L1').status, 'confirmed');
}));

test('until Google says yes the page tells the truth: cancelled here, still in the calendar; later that Google does not answer', () => live(async (h) => {
  h.client('L1', { name: 'Ziad Omar' }); const task = booked(h, 'L1', at('13:00')); const cookie = await h.login(OWNER);
  assert.equal(partOf(await page(h, cookie), 'leaving'), '');
  await press(h, cookie, formOf(day(await page(h, cookie), '2026-12-24'), 'Yes, cancel it'));
  const html = await page(h, cookie); assert.doesNotMatch(partOf(html, 'week'), /class="ev /);
  assert.match(flat(partOf(html, 'leaving')), /Ziad Omar Thursday, 24 December 13:00 Cancelled here\. Google Calendar follows within minutes/);
  const one = async () => flat(partOf(await page(h, cookie, `?v=${task.task_id}`), 'one'));
  assert.match(await one(), /Cancelled/); assert.doesNotMatch(await one(), /Google Calendar|Open again/, 'the notice says how it stands there, in one place');
  h.tick(20 * 60_000); assert.match(flat(partOf(await page(h, cookie), 'leaving')), /Cancelled here, but still in Google Calendar\. Bona keeps trying; you can also delete it there/);
  h.db.db.prepare("UPDATE viewing_bookings SET status = 'cancelled'").run(); assert.equal(partOf(await page(h, cookie), 'leaving'), '');
  assert.match(await one(), /Its event in Google Calendar is cancelled\. Make a new viewing/); assert.doesNotMatch(await one(), /Open again/);
}));

test('a viewing that is over asks whether it took place: Done, with Undo, and another time', () => live(async (h) => {
  h.client('L1'); viewing(h, 'L1', at('09:00')); const cookie = await h.login(OWNER); const card = day(await page(h, cookie), '2026-12-24');
  assert.doesNotMatch(flat(card), / Confirm /); const f = formOf(card, 'Done'); assert.ok(formOf(card, 'Save'));
  await press(h, cookie, f); assert.equal(taskOf(h, 'L1').status, 'done'); const again = formOf(day(await page(h, cookie), '2026-12-24'), 'Open again');
  await press(h, cookie, again); assert.equal(taskOf(h, 'L1').status, 'requested'); assert.equal(taskOf(h, 'L1').due_ts, at('09:00'));
}));

test('a booked viewing marked done by mistake opens again as confirmed, at the calendar’s time', () => live(async (h) => {
  h.client('L1'); booked(h, 'L1', at('09:00')); const cookie = await h.login(OWNER);
  await press(h, cookie, formOf(day(await page(h, cookie), '2026-12-24'), 'Done')); assert.equal(taskOf(h, 'L1').status, 'done');
  assert.equal((await press(h, cookie, formOf(day(await page(h, cookie), '2026-12-24'), 'Open again'))).status, 200); assert.equal(taskOf(h, 'L1').status, 'confirmed'); assert.equal(taskOf(h, 'L1').due_ts, at('09:00'));
}));

test('a follow-up: done, another time, cancel; it never says that it is to confirm', () => live(async (h) => {
  h.client('L1'); follow(h, 'L1', at('16:00'), 'Send the plan'); const cookie = await h.login(OWNER); const card = day(await page(h, cookie), '2026-12-24');
  assert.match(flat(card), /Send the plan/); assert.doesNotMatch(flat(card), /To confirm/);
  await press(h, cookie, formOf(card, 'Save'), { due_at: '2026-12-25T10:00' }); assert.equal(taskOf(h, 'L1').status, 'open'); assert.equal(taskOf(h, 'L1').due_ts, at('10:00', '2026-12-25'));
  await press(h, cookie, formOf(day(await page(h, cookie), '2026-12-25'), 'Done')); assert.equal(taskOf(h, 'L1').status, 'done');
}));

test('the week says the whole words of a cut entry when the mouse rests on it, and Cancel stands apart from the button that is pressed most', () => withDay(async (h) => {
  h.client('L1', { name: 'مها سالم' }); viewing(h, 'L1', at('13:00')); follow(h, 'L1', at('13:15'), 'Send the plan'); const html = await page(h, await h.login(OWNER));
  assert.match(partOf(html, 'week'), /title="13:00 مها سالم, To confirm"/); assert.match(partOf(html, 'week'), /title="13:15 Send the plan, Follow-up"/);
  assert.match(flat(day(html, '2026-12-24').split('<li class="vc')[1]), /Confirm Change time .* Cancel This|Confirm Change time .* Cancel The client is not told/); assert.match(day(html, '2026-12-24'), /<\/div>(<a class="icon-btn"[^>]*>.*?<\/a>)+<details class="when end">/);
}));

test('a hand-off with a time is Today’s: it stands on no day here', () => withDay(async (h) => {
  h.client('L1'); addTask(h.db, { leadId: 'L1', kind: 'handoff', reason: 'request_human', dueTs: at('13:00'), now: NOW }); const html = await page(h, await h.login(OWNER));
  assert.doesNotMatch(partOf(html, 'week'), /class="ev /); assert.match(flat(day(html, '2026-12-24')), /Nothing is planned/);
}));

/* ---------------- two people ---------------- */

test('two people change one viewing: the second is told, and nothing of the first is written over', () => withDay(async (h) => {
  h.client('L1'); viewing(h, 'L1', at('13:00')); const a = await h.login(OWNER); const b = await h.login(OTHER_OWNER);
  const card = day(await page(h, a), '2026-12-24'); h.tick(1000);
  assert.equal((await press(h, b, formOf(card, 'Save'), { due_at: '2026-12-26T17:30' })).status, 200);
  const late = await press(h, a, formOf(card, 'Confirm')); assert.equal(late.status, 409); assert.deepEqual(await late.json(), { error: 'task_changed', stale: true });
  assert.equal(taskOf(h, 'L1').status, 'requested'); assert.equal(taskOf(h, 'L1').due_ts, at('17:30', '2026-12-26'));
  const plain = await h.form('/v1/admin/leads/L1/task', formOf(card, 'Confirm').fields, a); assert.equal(plain.status, 303); assert.match(plain.headers.get('location'), /error=task_changed/);
  assert.match(flat(await (await h.get('/dashboard/leads/L1?error=task_changed', a)).text()), /changed this task after you opened the page/);
  assert.equal((await h.json('/v1/admin/leads/L1/task', { task_id: taskOf(h, 'L1').task_id, status: 'confirmed' }, a)).status, 200, 'a page that does not send what it saw works as before');
}));

test('two viewings at one hour: who saves the later one is told; the hour after is free', () => withDay(async (h) => {
  for (const id of ['L1', 'L2', 'L3']) h.client(id); const cookie = await h.login(OWNER); const add = async (id, due) => (await h.json(`/v1/admin/leads/${id}/task`, { kind: 'viewing', due_at: due }, cookie)).json();
  assert.equal((await add('L1', '2026-12-26T17:00')).notice, undefined); const second = await add('L2', '2026-12-26T17:30'); assert.equal(second.ok, true, 'saved: two people may go'); assert.equal(second.notice, 'same_time');
  assert.equal((await add('L3', '2026-12-26T18:30')).notice, undefined);
  const id = taskOf(h, 'L3').task_id; const set = async (fields) => (await h.json('/v1/admin/leads/L3/task', { task_id: id, ...fields }, cookie)).json();
  assert.equal((await set({ status: 'requested', due_at: '2026-12-26T18:00' })).notice, 'same_time'); assert.equal((await set({ status: 'confirmed' })).notice, 'same_time'); assert.equal((await set({ status: 'cancelled' })).notice, undefined);
  assert.equal((await (await h.json('/v1/admin/leads/L1/task', { kind: 'followup', due_at: '2026-12-26T17:00' }, cookie)).json()).notice, undefined, 'a follow-up takes nobody’s hour');
}));

/* ---------------- what needs us ---------------- */

test('beside the week: to confirm from any week, without a time, and over but not closed, each with its button', () => live(async (h) => {
  for (const id of ['NONE', 'NEXT', 'OVER', 'OKAY']) h.client(id);
  addTask(h.db, { leadId: 'NONE', kind: 'viewing', now: NOW }); viewing(h, 'NEXT', at('17:00', '2027-01-12')); viewing(h, 'OVER', at('12:00', '2026-12-02'));
  const ok = viewing(h, 'OKAY', at('12:00', '2027-01-13')); updateTask(h.db, { leadId: 'OKAY', taskId: ok.task_id, status: 'confirmed', now: NOW });
  const cookie = await h.login(OWNER); const html = await page(h, cookie); const [confirm, none, over] = ['t-confirm', 't-none', 't-over'].map((id) => partOf(html, id));
  assert.match(flat(confirm), /To confirm 1 .*Client NEXT.*Tuesday, 12 January 2027 17:00/); assert.match(confirm, /href="\/dashboard\/day\/viewings\?day=2027-01-12&amp;v=/); assert.ok(formOf(confirm, 'Confirm'));
  assert.match(flat(none), /Without a time 1 .*Client NONE/); assert.match(flat(over), /Did it take place\? 1 .*Client OVER/); assert.ok(formOf(over, 'Done')); assert.doesNotMatch(flat(partOf(html, 'todo')), /Client OKAY/);
  const set = formOf(none, 'Save'); assert.equal((await press(h, cookie, set, { due_at: '2026-12-26T11:00' })).status, 200); assert.equal(taskOf(h, 'NONE').due_ts, at('11:00', '2026-12-26')); assert.equal(taskOf(h, 'NONE').status, 'requested');
}));

test('nothing to do says so once; an empty day says so too', () => withDay(async (h) => {
  const html = await page(h, await h.login(OWNER)); assert.match(flat(partOf(html, 'todo')), /Nothing waits for you/); assert.equal(partOf(html, 't-none'), ''); assert.match(flat(day(html, '2026-12-24')), /Nothing is planned/);
}));

test('a long list is folded, not cut: every viewing can be reached', () => withDay(async (h) => {
  for (let i = 0; i < 20; i += 1) { h.client(`N${i}`); addTask(h.db, { leadId: `N${i}`, kind: 'viewing', now: NOW - i }); }
  const none = partOf(await page(h, await h.login(OWNER)), 't-none'); assert.match(flat(none), /Without a time 20/); for (let i = 0; i < 20; i += 1) assert.match(flat(none), new RegExp(`Client N${i} `)); assert.match(none, /<details class="more" id="more-none"><summary>/);
}));

/* ---------------- one opened, and a new one ---------------- */

test('one viewing opened: its own day, the big photo, the note, and every button; a foreign id opens nothing', () => withDay(async (h) => {
  h.client('L1', { name: 'Ziad Omar' }); const task = viewing(h, 'L1', at('17:00', '2027-01-12'), { details: { note: 'Bring the plan' } });
  const cookie = await h.login(OWNER); const html = await page(h, cookie, `?v=${task.task_id}`); const one = partOf(html, 'one');
  assert.match(html, /<section class="dl cur" id="d-2027-01-12"/, 'a link to a viewing opens that viewing’s own day'); assert.match(one, new RegExp(`/dashboard/day/photo/${HOME.id}/large"`));
  assert.match(flat(one), /Tuesday, 12 January 2027 17:00 .*To confirm .*Ziad Omar .*Bring the plan/); assert.ok(formOf(one, 'Confirm')); assert.match(partOf(html, 'week'), new RegExp(`id="ev-${task.task_id}"[^>]*aria-current="true"`));
  for (const id of ['nope', "x' OR 1=1", '']) { const p = await h.get(`${URL_}?v=${encodeURIComponent(id)}`, cookie); assert.equal(p.status, 200); assert.equal(partOf(await p.text(), 'one'), ''); }
}));

test('a new viewing without a script: choose the client, then the day; the old route writes it and nothing is sent', () => live(async (h, wa) => {
  h.client('L1', { name: 'Ziad Omar' }); h.client('L2', { name: 'Rana Yousef' }); viewing(h, 'L2', at('17:00', '2026-12-26')); const cookie = await h.login(OWNER);
  assert.match(await page(h, cookie), /<a class="btn primary"[^>]*href="\/dashboard\/day\/viewings\?new=viewing"/);
  const pick = partOf(await page(h, cookie, '?new=viewing&at=2026-12-26T16:30'), 'new'); assert.match(flat(pick), /Ziad Omar/); assert.match(flat(pick), /Rana Yousef/);
  assert.match(flat(partOf(await page(h, cookie, `?new=viewing&q=${h.db.getLead('L2').phone_e164.replace('966', '0')}`), 'new')), /Rana Yousef/, 'a number in the form people dial it');
  const found = partOf(await page(h, cookie, '?new=viewing&q=rana&at=2026-12-26T16:30'), 'new'); assert.doesNotMatch(flat(found), /Ziad Omar/); assert.match(found, /value="rana"/);
  const link = text(/href="([^"]*lead=L2[^"]*)"/.exec(found)[1]); const box = partOf(await (await h.get(link, cookie)).text(), 'new');
  assert.match(flat(box), /Rana Yousef/); assert.match(flat(box), /Has one already: Saturday, 26 December 17:00/); assert.match(flat(box), /It stands in Bona only, not in Google Calendar: the assistant can still offer this hour to somebody else/); assert.match(box, /name="due_at" value="2026-12-26T16:30"/);
  const f = formOf(box, 'Save'); assert.equal(f.action, '/v1/admin/leads/L2/task'); assert.match(f.inner, /name="kind" value="viewing" checked/); assert.match(f.inner, /name="kind" value="followup"/); assert.match(f.inner, /name="note"[^>]*maxlength="500"/);
  const res = await h.form(f.action, { ...f.fields, kind: 'viewing', due_at: '2026-12-26T16:30', note: 'With her father' }, cookie); assert.equal(res.status, 303);
  const made = taskOf(h, 'L2'); assert.equal(made.status, 'requested'); assert.equal(made.due_ts, at('16:30', '2026-12-26')); assert.equal(made.details.note, 'With her father'); assert.equal(wa.calls.length, 0);
}));

test('nobody found, a client that is not there, a time that is none: said, and nothing breaks', () => withDay(async (h) => {
  h.client('L1'); const cookie = await h.login(OWNER); const box = async (q) => partOf(await page(h, cookie, q), 'new');
  assert.match(flat(await box('?new=viewing&q=nobody')), /No client matches/); assert.match(flat(await box('?new=viewing&lead=gone')), /Client L1/, 'back to the choice'); assert.doesNotMatch(await box('?new=viewing&lead=L1&at=%22%3E%3Cb%3E'), /value="[^"]*&lt;b/);
  assert.equal(await box('?new=party'), ''); assert.match(await box('?new=followup&lead=L1'), /value="followup" checked/);
}));

/* ---------------- staff ---------------- */

test('staff see the same page without a single button, and no client outside their inbox, not even by an id or as the other one of an hour', () => live(async (h) => {
  h.team.setSetting('dashboard_look', 'new'); h.client('L1', { name: 'Ziad Omar' }); h.client('HID', { name: 'Hidden One', inbox_state: null }); h.client('H2', { name: 'Hidden Two', inbox_state: null });
  viewing(h, 'L1', at('13:00')); const hid = viewing(h, 'HID', at('13:00')); booked(h, 'H2', at('16:00')); addTask(h.db, { leadId: 'HID', kind: 'viewing', now: NOW });
  const owner = await h.login(OWNER); await press(h, owner, formOf(day(await page(h, owner), '2026-12-24').split('Hidden Two')[1], 'Yes, cancel it'));
  assert.match(partOf(await page(h, owner), 'leaving'), /Hidden Two/); const staff = await h.login(STAFF);
  for (const q of ['', `?v=${hid.task_id}`, '?new=viewing', '?new=viewing&lead=L1', '?view=week']) { const html = await page(h, staff, q);
    assert.match(flat(html), /Ziad Omar/); assert.doesNotMatch(html, /Hidden/, q); assert.equal(forms(partOf(html, 'live')).length, 0); assert.doesNotMatch(html.replace(/<style[\s\S]*?<\/style>/g, ''), /href="\/dashboard\/day\/viewings\?[^"]*new=|id="new"|id="maker"|data-move|data-make|data-taken/, q); assert.doesNotMatch(flat(partOf(html, 'live')), /At the same hour/); }
  assert.equal((await h.json('/v1/admin/leads/L1/task', { kind: 'viewing', due_at: '2026-12-26T16:30' }, staff)).status, 403);
}));

/* ---------------- words ---------------- */

test('a client’s own words are text everywhere, also in what the script reads', () => withDay(async (h) => {
  const bad = '<img src=x onerror=alert(1)>"\''; h.client('L1', { name: bad }); const t = viewing(h, 'L1', at('13:00'), { details: { note: bad } }); h.client('L2', { name: bad }); viewing(h, 'L2', at('13:30')); addTask(h.db, { leadId: 'L2', kind: 'viewing', now: NOW, details: { note: bad } });
  const cookie = await h.login(OWNER);
  for (const q of ['', `?v=${t.task_id}`, '?new=viewing', '?new=viewing&lead=L1', `?new=viewing&q=${encodeURIComponent(bad)}`, `?day=${encodeURIComponent(bad)}&view=${encodeURIComponent(bad)}`]) assert.doesNotMatch(await page(h, cookie, q), /<img src=x|onerror=alert\(1\)>"/, q);
}));

test('Arabic: right to left, the same page, and every text in both languages', () => withDay(async (h) => {
  h.client('L1', { name: 'مها سالم' }); viewing(h, 'L1', at('13:00')); const cookie = `${await h.login(OWNER)}; bona_lang=ar`; const html = await page(h, cookie);
  assert.match(html, /<html lang="ar" dir="rtl"/); assert.match(flat(partOf(html, 'week')), /الأحد 20 .*الخميس 24/); assert.match(flat(day(html, '2026-12-24')), /بانتظار التأكيد/); assert.match(flat(partOf(html, 'when')), /20–26 ديسمبر/);
  for (const [k, v] of Object.entries(VIEWING_TEXTS)) { assert.equal(v.length, 2, k); assert.ok(v[0] && v[1], k); assert.match(v[1], /[\u0600-\u06ff]/, k); assert.doesNotMatch(`${v[0]}${v[1]}`, /[!—]/, k); }
}));

test('one part that fails leaves the rest of the page', () => withDay(async (h) => {
  h.client('L1', { name: 'Ziad Omar' }); viewing(h, 'L1', at('13:00')); const cookie = await h.login(OWNER); h.db.db.exec('DROP TABLE viewing_bookings');
  const html = await page(h, cookie); assert.match(flat(partOf(html, 'week')), /Ziad Omar/); assert.ok(h.logs.some((l) => l.evt === 'dash.section_failed' && l.section === 'viewings.leaving'));
}));
