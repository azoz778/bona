/** The new look's client list and its "To check" tab (lib/dashboard/day/pages/inbox.mjs). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withDay, OWNER, STAFF, NOW, HOUR, DAY, at } from './helpers/day-harness.mjs';
import { addTask } from '../lib/lead-tasks.mjs';
import { INBOX_TEXTS } from '../lib/dashboard/day/pages/inbox.mjs';

async function page(h, cookie, q = '') {
  const html = await (await h.get(`/dashboard/day/inbox${q}`, cookie)).text();
  assert.deepEqual(h.logs.filter((l) => l.evt === 'dash.section_failed'), [], 'no part of the page failed in silence');
  return html;
}
const flat = (html) => html.replace(/<(style|head)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
/** The chats in the order the page lists them. */
const order = (html) => [...html.matchAll(/class="chat-row[^"]*"[^>]*href="[^"]*\/(?:inbox|clients|leads|calls)\/([^"?]+)/g)].map((m) => decodeURIComponent(m[1]));
const row = (html, id) => html.split('<li>').find((s) => s.includes(`/${id}`) && s.includes('chat-row')) ?? '';
const forms = (html) => [...html.matchAll(/<form[^>]*action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)].map(([tag, action, inner]) => ({
  action, tag, fields: Object.fromEntries([...inner.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)].map((m) => [m[1], m[2]])) }));

function people(h) {
  h.team.setSetting('dashboard_look', 'new');
  h.client('L1', { messages: [['in', 47, 'And please send the location']], handler_user_id: h.staff.user_id });
  h.client('L2', { messages: [['in', 200, 'Can the bank finance it?'], ['in', 128, 'Hello?']] });
  h.client('L3', { messages: [['in', 900, 'Thanks'], ['out', 890, 'You are welcome']], stage: 'viewing' });
  h.client('L4', { name: null, messages: [['in', 30 * 60, 'Hi'], ['out', 29 * 60, 'Hello, how can we help?', 'dana']] });
}

test('who waits longest stands first, then the rest from the newest; a row says what it needs to', () => withDay(async (h) => {
  people(h);
  addTask(h.db, { leadId: 'L1', kind: 'viewing', dueTs: at('11:30'), now: NOW });
  const html = await page(h, await h.login(OWNER));
  assert.deepEqual(order(html), ['L1', 'L2', 'L3', 'L4'], 'L1 has a visit within two hours');
  assert.match(flat(row(html, 'L1')), /Client L1 .*47 min.*11:30.*And please send the location/);
  assert.match(flat(row(html, 'L1')), /Demo Agent/);
  assert.match(flat(row(html, 'L2')), /3 h 20 min/, 'from the first message nobody answered');
  assert.match(flat(row(html, 'L2')), /2 new/); assert.match(row(html, 'L2'), /class="chat-row waits"/);
  assert.match(flat(row(html, 'L3')), /Viewing/); assert.match(flat(row(html, 'L3')), /You are welcome/); assert.doesNotMatch(row(html, 'L3'), /waits/);
  assert.match(flat(row(html, 'L4')), /No name …\d{4}/); assert.match(flat(row(html, 'L4')), /Dana: Hello, how can we help\?/);
  assert.match(flat(row(html, 'L4')), /No agent/);
  assert.doesNotMatch(html, /9665000001\d\d/, 'a list never shows a whole number');
}));

test('the four lists: all, waiting, mine, no agent; a chat opened from one keeps it', () => withDay(async (h) => {
  people(h);
  h.client('L5', { inbox_state: null, created: NOW - 5 * HOUR });
  h.call('c1', { minutes: 15, caller: '966511111234' });
  const owner = await h.login(OWNER);
  const waiting = await page(h, owner, '?show=waiting');
  assert.deepEqual(order(waiting), ['L5', 'L2', 'L1', 'c1'], 'also a lead without a chat and a missed call');
  assert.match(flat(row(waiting, 'c1')), /Missed call/);
  assert.match(row(waiting, 'L2'), /\/L2\?show=waiting"/);
  assert.match(flat(waiting), /Waiting 4/);
  assert.match(waiting, /<a[^>]*show=waiting[^>]*aria-current="page"/);
  assert.deepEqual(order(await page(h, owner, '?show=nobody')), ['L2', 'L3', 'L4']);
  assert.deepEqual(order(await page(h, await h.login(STAFF), '?show=mine')), ['L1']);
  assert.deepEqual(order(await page(h, owner, '?show=constructor')), ['L2', 'L1', 'L3', 'L4'], 'a name that is no list is the whole list');
  assert.match(flat(await page(h, owner, '?show=mine')), /No chats here/);
}));

test('the list is asked after by the address and the token the old page uses', () => withDay(async (h) => {
  people(h);
  const owner = await h.login(OWNER);
  const html = await page(h, owner);
  const [, address, token] = /data-live="([^"]+)" data-live-token="([^"]*)"/.exec(html);
  assert.equal(address, '/v1/admin/inbox/pulse');
  assert.equal((await (await h.get(address, owner)).json()).token, token);
}));

test('staff: no tab for unsure chats, no adding by number, and never a colleague’s own chat', () => withDay(async (h) => {
  people(h);
  h.client('X1', { phone_e164: OWNER, name: 'The owner', messages: [['in', 5, 'private']] });
  h.client('U1', { inbox_state: 'unsure' });
  const staff = await h.login(STAFF);
  const html = await page(h, staff);
  assert.ok(!order(html).includes('X1')); assert.doesNotMatch(html, /private/);
  assert.doesNotMatch(html, /tab=unsure|inbox\/add/);
  const res = await h.get('/dashboard/day/inbox?tab=unsure&focus=U1', staff);
  assert.equal(res.status, 403);
  const refused = await res.text();
  assert.match(refused, /Only an owner/); assert.doesNotMatch(refused, /Client U1/);
}));

test('the owner adds a chat by phone number: the old route, then the new chat opens', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  const html = await page(h, owner);
  const add = forms(html).find((f) => f.action === '/v1/admin/inbox/add');
  assert.match(add.tag, /data-go="\/dashboard\/(day\/)?inbox\/\{lead_id\}\?ok=added"/);
  assert.match(html, /<input[^>]*name="phone"[^>]*inputmode="tel"/);
  const res = await h.json(add.action, { phone: '0555555555' }, owner);
  assert.equal(res.status, 200); assert.equal(h.db.getLead((await res.json()).lead_id).inbox_state, 'in');
  assert.match(flat(await page(h, owner, '?error=bad_phone')), /not a phone number/);
  assert.match(flat(await page(h, owner, '?ok=out')), /deleted/);
  assert.doesNotMatch(await page(h, owner, '?ok=%3Cb%3E&error=constructor'), /<b>x|constructor<|class="flash (ok|bad)"/);
}));

test('phone alerts and the Retell credit note stand where they stood: alerts for everybody with a key, credit for an owner', () => withDay(async (h) => {
  h.team.setSetting('dashboard_look', 'new'); h.team.setSetting('retell_funds_out', String(NOW - HOUR)); h.team.setSetting('web_chat_enabled', '1');
  const owner = await page(h, await h.login(OWNER)); const staff = await page(h, await h.login(STAFF));
  for (const html of [owner, staff]) {
    assert.match(html, /<section class="alerts" data-alerts [^>]*hidden>/); for (const part of ['text', 'on', 'off']) assert.match(html, new RegExp(`data-alerts-${part}`));
  }
  assert.match(flat(owner), /Retell credit ran out/); assert.doesNotMatch(flat(staff), /Retell/);
}, { extra: () => ({ alerts: { configured: true, publicKey: 'BKEY' } }) }));

test('no key for alerts: no panel', () => withDay(async (h) => {
  assert.doesNotMatch(await page(h, await h.login(OWNER)), /data-alerts/);
}));

function unsure(h) {
  h.client('U1', { inbox_state: 'unsure', match_method: 'keyword', name: 'Maybe One' });
  h.client('U2', { inbox_state: 'unsure', match_method: 'time_window', name: 'Maybe Two', created: NOW - 2 * DAY });
  h.inbox.noteCandidate({ phone: '966500000555', jid: '966500000555@s.whatsapp.net', name: 'Asks about villas', words: ['villa', 'price'], ts: NOW - HOUR, dir: 'in' });
  h.client('O1', { inbox_state: 'out', name: 'Old One' });
  h.db.db.prepare("INSERT INTO owner_notes (note_id, kind, lead_id, dedupe_key, due_ts, status, created, updated) VALUES ('n1','alert','O1','al:old_out_wrote:O1:1',?,'sent',?,?)").run(NOW - HOUR, NOW - HOUR, NOW - HOUR);
}

test('chats to check, for the owner: three lists, the tapped one first, and each decision goes to its old route', () => withDay(async (h) => {
  unsure(h);
  const owner = await h.login(OWNER);
  assert.match(flat(await page(h, owner)), /To check 4/);
  const html = await page(h, owner, '?tab=unsure&focus=U2');
  assert.ok(html.indexOf('Maybe Two') < html.indexOf('Maybe One'), 'the tapped alert’s chat first');
  assert.match(flat(html), /Maybe Two .*New/); assert.match(flat(html), /bona/i); assert.match(flat(html), /15 minutes/);
  assert.match(flat(html), /Asks about villas/); assert.match(flat(html), /villa · price/); assert.doesNotMatch(html, /966500000555/);
  assert.match(flat(html), /Old One/);
  const all = forms(html.split('id="main"')[1]).map((f) => f.action);
  assert.ok(all.includes('/v1/admin/inbox/U1/move') && all.includes('/v1/admin/inbox/U1/out') && all.includes('/v1/admin/inbox/O1/move'), String(all));
  assert.ok(!all.includes('/v1/admin/inbox/O1/out'), 'it is out already');
  const cand = all.filter((a) => a.includes('/candidates/')); assert.equal(cand.length, 2);
  assert.equal((await h.json('/v1/admin/inbox/U1/move', { _dash: '1' }, owner)).status, 200);
  assert.equal(h.db.getLead('U1').inbox_state, 'in');
  assert.equal((await h.json(cand.find((a) => a.endsWith('/dismiss')), { _dash: '1' }, owner)).status, 200);
  const after = await page(h, owner, '?tab=unsure&focus=nobody');
  assert.doesNotMatch(after, /Maybe One|Asks about villas/); assert.match(after, /Maybe Two/);
}));

test('nothing to check says so', () => withDay(async (h) => {
  assert.match(flat(await page(h, await h.login(OWNER), '?tab=unsure')), /Nothing to check/);
}));

test('Arabic: the same page, every word there', () => withDay(async (h) => {
  people(h); unsure(h);
  const owner = `${await h.login(OWNER)}; bona_lang=ar`;
  const html = await page(h, owner);
  assert.match(html, /<html lang="ar" dir="rtl"/); assert.match(html, new RegExp(INBOX_TEXTS.l_waiting[1]));
  assert.deepEqual(order(html), order(await page(h, await h.login(OWNER))));
  assert.match(await page(h, owner, '?tab=unsure'), new RegExp(INBOX_TEXTS.not_client[1]));
  for (const [k, v] of Object.entries(INBOX_TEXTS)) { assert.equal(v.length, 2, k); assert.match(v[1], /[؀-ۿ]/, k); }
}));

test('Today’s "more" goes to the whole list of who waits', () => withDay(async (h) => {
  for (let i = 0; i < 10; i += 1) h.client(`W${i}`, { messages: [['in', 10 + i, 'Hello']] });
  assert.match(await (await h.get('/dashboard/day', await h.login(OWNER))).text(), /href="\/dashboard\/day\/inbox\?show=waiting"/);
}));

test('names and messages are text, never markup', () => withDay(async (h) => {
  h.client('L1', { name: '<img src=x onerror=alert(1)>', messages: [['in', 5, '<script>alert(1)</script>']] });
  const html = await page(h, await h.login(OWNER));
  assert.doesNotMatch(html, /<img src=x|<script>alert/);
}));

