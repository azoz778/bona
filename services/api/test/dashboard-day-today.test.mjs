/** The new look's first page, Today (lib/dashboard/day/pages/today.mjs). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { hrefOf } from '../lib/dashboard/day/pages.mjs';
import { withDay, OWNER, STAFF, NOW, HOUR, DAY, HOME, HOME2, at } from './helpers/day-harness.mjs';
import { addTask, bookViewing, updateTask, tasksForLead } from '../lib/lead-tasks.mjs';
import { TODAY_TEXTS } from '../lib/dashboard/day/pages/today.mjs';

const page = async (h, cookie, q = '') => (await h.get(`/dashboard/day${q}`, cookie)).text();
/** The part of the page between two marks. */
const part = (html, id) => html.split(`id="${id}"`)[1]?.split('</section>')[0] ?? '';
const flat = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('the day line: today’s viewings and follow-ups in time order, with the time now between them', () => withDay(async (h) => {
  h.client('L1'); h.client('L2', { listing_id: HOME2.id }); h.client('L3'); h.client('L4');
  addTask(h.db, { leadId: 'L2', kind: 'viewing', dueTs: at('13:00'), now: NOW });
  addTask(h.db, { leadId: 'L1', kind: 'followup', dueTs: at('09:30'), details: { note: 'Ask about the deed' }, now: NOW });
  addTask(h.db, { leadId: 'L3', kind: 'viewing', dueTs: at('10:00', '2026-12-25'), now: NOW });
  const gone = addTask(h.db, { leadId: 'L4', kind: 'viewing', dueTs: at('15:00'), now: NOW });
  updateTask(h.db, { leadId: 'L4', taskId: gone.task_id, status: 'cancelled', now: NOW });
  const html = await page(h, await h.login(OWNER));
  const day = part(html, 'day');
  assert.match(html, /<h1[^>]*>Thursday, 24 December<\/h1>/);
  const order = ['09:30', '10:40', '13:00'].map((s) => day.indexOf(`>${s}<`));
  assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], String(order));
  assert.match(day, /Ask about the deed/);
  assert.match(day, /Client L2/);
  assert.match(day, new RegExp(`/dashboard/day/photo/${HOME2.id}"`));
  assert.doesNotMatch(day, /Client L3|Client L4/, 'tomorrow’s and cancelled ones are not today');
}));

test('a viewing to confirm: Confirm keeps the time, Change time asks again; both post to the old route with the marker', () => withDay(async (h) => {
  h.client('L1');
  const task = addTask(h.db, { leadId: 'L1', kind: 'viewing', dueTs: at('13:00'), now: NOW });
  const owner = await h.login(OWNER);
  const day = part(await page(h, owner), 'day');
  assert.match(flat(day), /To confirm/);
  const forms = [...day.matchAll(/<form[^>]*action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)].map(([, action, inner]) => ({
    action, fields: Object.fromEntries([...inner.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)].map((m) => [m[1], m[2]])) }));
  assert.deepEqual(forms, [
    { action: '/v1/admin/leads/L1/task', fields: { _dash: '1', task_id: task.task_id, status: 'confirmed' } },
    { action: '/v1/admin/leads/L1/task', fields: { _dash: '1', task_id: task.task_id, status: 'requested', due_at: '2026-12-24T13:00' } },
  ]);
  const { _dash, ...body } = forms[0].fields;
  assert.equal((await h.json(forms[0].action, body, owner)).status, 200);
  let now = tasksForLead(h.db, 'L1')[0];
  assert.equal(now.status, 'confirmed'); assert.equal(now.due_ts, at('13:00'));
  assert.match(flat(part(await page(h, owner), 'day')), /Confirmed/);
  assert.equal((await h.form(forms[1].action, { ...forms[1].fields, due_at: '2026-12-24T17:00' }, owner)).status, 303);
  now = tasksForLead(h.db, 'L1')[0];
  assert.equal(now.status, 'requested'); assert.equal(now.due_ts, at('17:00'));
}));

test('a viewing booked on the calendar shows no way to change its time here, and says who decides it', () => withDay(async (h) => {
  h.client('L1');
  bookViewing(h.db, { leadId: 'L1', bookingId: 'b1', listingId: HOME2.id, slotStart: 'x', dueTs: at('17:00'), now: NOW });
  const day = part(await page(h, await h.login(OWNER)), 'day');
  assert.match(flat(day), /Google Calendar/);
  assert.doesNotMatch(day, /due_at|value="confirmed"/);
  assert.match(day, new RegExp(`photo/${HOME2.id}"`), 'the home that was booked, not the one first asked about');
}));

test('a viewing whose time is past can be closed here; Undo gives it the state it had', () => withDay(async (h) => {
  h.client('L1'); h.client('L2'); h.client('L3');
  const past = addTask(h.db, { leadId: 'L1', kind: 'viewing', dueTs: at('09:00'), now: NOW });
  updateTask(h.db, { leadId: 'L1', taskId: past.task_id, status: 'confirmed', now: NOW });
  addTask(h.db, { leadId: 'L2', kind: 'viewing', dueTs: at('13:00'), now: NOW });
  const yesterday = addTask(h.db, { leadId: 'L3', kind: 'viewing', dueTs: at('13:00', '2026-12-23'), now: NOW });
  const owner = await h.login(OWNER);
  const html = await page(h, owner);
  const doneForms = (s) => [...s.matchAll(/<form[^>]*data-undo="([^"]+)"[^>]*>(?:(?!<\/form>)[\s\S])*?value="([^"]+)"><input[^>]*name="status" value="done"/g)].map((m) => [m[1].replaceAll('&quot;', '"'), m[2]]);
  assert.deepEqual(doneForms(part(html, 'day')), [['{"status":"confirmed"}', past.task_id]], 'only the one that is over');
  assert.deepEqual(doneForms(part(html, 'open')), [['{"status":"requested"}', yesterday.task_id]]);
  assert.equal((await h.json('/v1/admin/leads/L1/task', { task_id: past.task_id, status: 'done' }, owner)).status, 200);
  assert.equal(tasksForLead(h.db, 'L1')[0].due_ts, at('09:00'), 'its time stays');
  assert.match(flat(part(await page(h, owner), 'day')), /Client L1 [^:]*Done 10:40/);
}));

test('a follow-up can be marked done, with Undo; done ones stay on the line', () => withDay(async (h) => {
  h.client('L1');
  const task = addTask(h.db, { leadId: 'L1', kind: 'followup', dueTs: at('09:30'), details: { note: 'Call the bank' }, now: NOW });
  const owner = await h.login(OWNER);
  const day = part(await page(h, owner), 'day');
  assert.match(day, /name="status" value="done"/);
  assert.match(day, /data-undo="\{&quot;status&quot;:&quot;open&quot;\}"/);
  updateTask(h.db, { leadId: 'L1', taskId: task.task_id, status: 'done', actor: 'x', now: NOW });
  const after = part(await page(h, owner), 'day');
  assert.match(after, /Call the bank/);
  assert.match(after, /aria-checked="true"/);
  assert.match(after, /name="status" value="open"/);
}));

test('staff: only clients of the inbox, and no button the server would refuse', () => withDay(async (h) => {
  h.client('IN'); h.client('OUT', { inbox_state: null, first_reply_ts: null });
  addTask(h.db, { leadId: 'IN', kind: 'viewing', dueTs: at('13:00'), now: NOW });
  addTask(h.db, { leadId: 'OUT', kind: 'viewing', dueTs: at('14:00'), now: NOW });
  addTask(h.db, { leadId: 'OUT', kind: 'handoff', now: NOW });
  h.team.setSetting('dashboard_look', 'new');
  const html = await page(h, await h.login(STAFF));
  assert.match(html, /Client IN/);
  assert.doesNotMatch(html, /Client OUT/);
  assert.doesNotMatch(html, /\/task"/);
  assert.match(await page(h, await h.login(OWNER)), /Client OUT/);
}));

test('waiting for you: the order, the wait, the words, and a link into the chat', () => withDay(async (h) => {
  h.client('L1', { messages: [['in', 47, 'And please send the location']] });
  h.client('L2', { messages: [['in', 128, 'Can the bank finance it?'], ['in', 20, 'Hello?']] });
  h.client('L3', { messages: [['in', 60, 'Price?'], ['out', 30, 'SAR 3,150,000']], first_reply_ts: NOW - HOUR / 2 });
  addTask(h.db, { leadId: 'L1', kind: 'viewing', dueTs: at('11:30'), now: NOW });
  const w = part(await page(h, await h.login(OWNER)), 'waiting');
  const text = flat(w);
  assert.ok(text.indexOf('Client L1') < text.indexOf('Client L2'), 'a visit soon goes first');
  assert.match(text, /Visit at 11:30/);
  assert.match(text, /47 min/);
  assert.match(text, /2 h 8 min/);
  assert.match(text, /Hello\?/);
  assert.doesNotMatch(text, /Client L3/);
  assert.match(w, /href="\/dashboard\/day\/inbox\/L1"/);
}));

test('a missed call waits too; without a lead it shows the last digits and opens the call', () => withDay(async (h) => {
  h.client('L1', { phone_e164: '966500000111', first_reply_ts: NOW - DAY });
  h.call('call-000001', { minutes: 45, caller: '966500000111' });
  h.call('call-000002', { minutes: 15, caller: '966511111234' });
  const w = part(await page(h, await h.login(OWNER)), 'waiting');
  assert.equal((flat(w).match(/Missed call/g) ?? []).length, 2);
  assert.match(w, /href="\/dashboard\/day\/clients\/L1"/);
  assert.match(w, new RegExp(`href="${hrefOf('call', 'call-000002')}"`));
  assert.match(w, /…1234/);
  assert.doesNotMatch(w, /966511111234/);
}));

test('open tasks: late ones and ones without a time, with the way to all of them', () => withDay(async (h) => {
  h.client('L1'); h.client('L2'); h.client('L3');
  addTask(h.db, { leadId: 'L1', kind: 'handoff', reason: 'Asked for a person', now: NOW });
  addTask(h.db, { leadId: 'L2', kind: 'followup', dueTs: at('09:00', '2026-12-22'), details: { note: 'Send the plan' }, now: NOW });
  addTask(h.db, { leadId: 'L3', kind: 'viewing', reason: 'Wants to see it', now: NOW });
  const html = await page(h, await h.login(OWNER));
  const o = part(html, 'open'); const text = flat(o);
  assert.ok(text.indexOf('Send the plan') < text.indexOf('Asked for a person'), 'late first');
  assert.match(text, /Late/);
  assert.match(text, /Viewing without a time/);
  assert.match(o, /type="datetime-local"[^>]*name="due_at"/, 'a time can be given at once');
  assert.match(o, /href="\/dashboard\?look=old#task-queue"/);
}));

test('nothing to do says so, and no empty box asks for attention', () => withDay(async (h) => {
  const html = await page(h, await h.login(OWNER));
  assert.match(flat(part(html, 'waiting')), /Nobody is waiting/);
  assert.match(flat(part(html, 'day')), /Nothing is planned for today/);
  assert.equal(part(html, 'open'), '');
}));

test('a client’s words and name are escaped wherever they stand', () => withDay(async (h) => {
  const bad = '<img src=x onerror=alert(1)>"\'';
  h.client('L1', { name: bad, messages: [['in', 5, bad]] });
  addTask(h.db, { leadId: 'L1', kind: 'followup', dueTs: at('12:00'), details: { note: bad }, now: NOW });
  addTask(h.db, { leadId: 'L1', kind: 'handoff', reason: bad, now: NOW });
  addTask(h.db, { leadId: 'L1', kind: 'viewing', dueTs: at('13:00'), now: NOW });
  for (const lang of ['en', 'ar']) assert.doesNotMatch(await page(h, `${await h.login(OWNER)}; bona_lang=${lang}`), /<img src=x|onerror=alert\(1\)>/);
}));

test('one broken part does not take the page down', () => withDay(async (h) => {
  h.client('L1');
  addTask(h.db, { leadId: 'L1', kind: 'viewing', dueTs: at('13:00'), now: NOW });
  const owner = await h.login(OWNER);
  h.db.db.exec('DROP TABLE calls');
  const res = await h.get('/dashboard/day', owner);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(part(html, 'day'), /Client L1/);
  assert.match(flat(part(html, 'waiting')), /did not load/);
  assert.ok(h.logs.some((l) => l.evt === 'dash.section_failed' && l.section === 'day.waiting'));
}));

test('Face ID next time: the same offer as on the old Desk, outside the part the script draws again', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const html = await page(h, owner);
  assert.ok(html.indexOf('data-pk-offer') > 0 && html.indexOf('data-pk-offer') < html.indexOf('id="live"'));
  assert.match(html, /action="\/dashboard\/pk-later"/);
  assert.doesNotMatch(await page(h, `${owner}; bona_pk_later=1`), /data-pk-offer/);
}));

test('Today’s texts are there in both languages', () => {
  for (const [k, v] of Object.entries(TODAY_TEXTS)) { assert.equal(v.length, 2, k); assert.match(v[1], /[؀-ۿ]/, k); }
});

test('a hand-over is said in words, never by the assistant’s code word; a person’s own words stay', () => withDay(async (h) => {
  h.client('L1'); h.client('L2');
  addTask(h.db, { leadId: 'L1', kind: 'handoff', reason: 'send_failed', now: NOW });
  addTask(h.db, { leadId: 'L2', kind: 'handoff', reason: 'Asks about the bank', now: NOW });
  const open = flat(part(await page(h, await h.login(OWNER)), 'open'));
  assert.doesNotMatch(open, /send_failed|Asked for a person/); assert.match(open, /A message to them did not go out/); assert.match(open, /Asks about the bank/);
}));

test('a waiting client without a chat to open leads to the client’s page', () => withDay(async (h) => {
  h.client('L1', { first_reply_ts: null, stage: 'new', wa_jid: null, last_msg_ts: null });
  const waiting = part(await page(h, await h.login(OWNER)), 'waiting');
  assert.match(waiting, /href="\/dashboard\/day\/clients\/L1"/); assert.doesNotMatch(waiting, /inbox\/L1"/);
}));

test('somebody who waits is found behind 200 unread chats', () => withDay(async (h) => {
  for (let i = 0; i < 230; i += 1) h.client(`L${i}`, { messages: [['in', i + 5, 'Hello']] });
  assert.match(flat(part(await page(h, await h.login(OWNER)), 'waiting')), /222 more/);
}));

test('a booked viewing set back to "requested" can be confirmed, and still has no time field', () => withDay(async (h) => {
  h.client('L1');
  bookViewing(h.db, { leadId: 'L1', bookingId: 'b1', listingId: HOME2.id, slotStart: 'x', dueTs: at('17:00'), now: NOW });
  const task = tasksForLead(h.db, 'L1')[0];
  updateTask(h.db, { leadId: 'L1', taskId: task.task_id, status: 'requested', now: NOW });
  const day = part(await page(h, await h.login(OWNER)), 'day');
  assert.match(day, /name="status" value="confirmed"/); assert.doesNotMatch(day, /due_at/);
}));

test('"Not now" on the Face ID card comes back to Today, and only there for who may open it', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  assert.match((await page(h, owner)).split('data-pk-offer')[1].split('</form>')[0], /name="back" value="day"/);
  const go = async (cookie, fields) => (await h.form('/dashboard/pk-later', { _dash: '1', ...fields }, cookie)).headers.get('location');
  assert.equal(await go(owner, { back: 'day' }), '/dashboard/day');
  assert.equal(await go(owner, {}), '/dashboard');
  assert.equal(await go(owner, { back: 'https://example.com' }), '/dashboard');
  assert.equal(await go(await h.login(STAFF), { back: 'day' }), '/dashboard');
}));

test('a photo does not count the unread chats', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  let asked = 0; const list = h.inbox.listInbox; h.inbox.listInbox = (...a) => { asked += 1; return list(...a); };
  assert.equal((await h.get(`/dashboard/day/photo/${HOME.id}`, owner)).status, 200);
  assert.equal(asked, 0);
}));
