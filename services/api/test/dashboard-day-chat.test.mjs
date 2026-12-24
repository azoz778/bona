/** One chat in the new look (lib/dashboard/day/pages/chat.mjs), its reply through the one real sender over a counted fake WhatsApp. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withDay, withCalls, fakeWhatsApp, partOf as part, OWNER, STAFF, NOW, HOUR, HOME, HOME2, at } from './helpers/day-harness.mjs';
import { addTask } from '../lib/lead-tasks.mjs';
import { CHAT_TEXTS } from '../lib/dashboard/day/pages/chat.mjs';

const URL_OF = (id) => `/dashboard/day/inbox/${id}`;
async function page(h, cookie, id = 'L1', q = '') {
  const html = await (await h.get(`${URL_OF(id)}${q}`, cookie)).text();
  assert.deepEqual(h.logs.filter((l) => l.evt === 'dash.section_failed'), [], 'no part of the page failed in silence');
  return html;
}
const flat = (html) => html.replace(/<(style|head)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const field = (html, name) => new RegExp(`<input[^>]*name="${name}"[^>]*value="([^"]*)"`).exec(html)?.[1] ?? null;
const formsTo = (html, what) => [...html.matchAll(/<form[^>]*action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)].filter((m) => m[1].endsWith(what)).map((m) => ({ tag: m[0].slice(0, m[0].indexOf('>') + 1), html: m[2] }));
const reply = (html) => ({ send_id: field(html, 'send_id'), seen_rev: field(html, 'seen_rev'), seen_ts: field(html, 'seen_ts') });
/** The look is `new`, so staff may open it too. */
function chat(h, over = {}) {
  h.team.setSetting('dashboard_look', 'new');
  return h.client('L1', { messages: [['in', 26 * 60, 'Is the villa still there?'], ['out', 25 * 60, 'Yes, it is', 'dana'], ['in', 47, 'And please send the location']], ...over });
}

test('the chat: every message with its writer and time, days between them, what could not be read, what did not go', () => withDay(async (h) => {
  chat(h);
  const put = h.db.db.prepare('INSERT INTO wa_messages (key_id, lead_id, jid, direction, sender_kind, sender_user_id, text, media_type, ts) VALUES (?,?,?,?,?,?,?,?,?)');
  put.run('m1', 'L1', 'x', 'out', 'staff', h.staff.user_id, 'I will send it', null, NOW - 40 * 60_000);
  put.run('m2', 'L1', 'x', 'out', 'owner_number', null, 'From the phone', null, NOW - 39 * 60_000);
  put.run('m3', 'L1', 'x', 'in', 'client', null, null, 'image', NOW - 30 * 60_000);
  h.inbox.addGap({ key_id: 'g1', lead_id: 'L1', jid: 'x', ts: NOW - 29 * 60_000 });
  h.inbox.insertOutbox({ send_id: 'a'.repeat(24), lead_id: 'L1', jid: 'x', text: 'Did not go', user_id: h.owner.user_id, sender_kind: 'staff', status: 'pending' });
  h.inbox.updateOutbox('a'.repeat(24), { status: 'failed', error: 'http_400' });
  h.inbox.insertOutbox({ send_id: 'b'.repeat(24), lead_id: 'L1', jid: 'x', text: 'Perhaps went', user_id: h.owner.user_id, sender_kind: 'staff', status: 'pending' });
  h.inbox.updateOutbox('b'.repeat(24), { status: 'uncertain' });
  const live = part(await page(h, await h.login(OWNER)), 'live');
  const words = ['Yesterday', 'Is the villa still there?', 'Dana', 'Yes, it is', 'Today', 'And please send the location', 'Demo Agent', 'I will send it', 'Bona’s phone', 'From the phone', 'Photo', 'could not be loaded', 'Did not go', 'Not sent', 'HTTP 400', 'Perhaps went', 'Not sure it went'];
  let from = 0;
  for (const w of words) { const i = flat(live).indexOf(w, from); assert.ok(i >= from, `${w} after ${flat(live).slice(Math.max(0, from - 40), from)}`); from = i; }
  assert.match(live, /09:53/);
  assert.doesNotMatch(live, /<form|<button/, 'nothing here sends a message again');
}));

test('with Bona’s own line the owner gets Call with its words; a staff member does not', () => withDay(async (h) => {
  chat(h);
  const html = await page(h, await h.login(OWNER));
  assert.match(html, /data-dial="lead" data-dial-id="L1"[^>]*data-w-off="[^"]+"/);
  assert.doesNotMatch(await page(h, await h.login(STAFF)), /data-dial=/);
}, { extra: withCalls }));

test('a long chat says how many older messages it leaves out', () => withDay(async (h) => {
  h.client('L1', { messages: Array.from({ length: 230 }, (_, i) => ['out', 5000 - i, `m${i}`]) });
  assert.match(flat(part(await page(h, await h.login(OWNER)), 'live')), /30 earlier messages are not shown/);
}));

test('opening a chat marks it read for this person only, and sends nothing', () => {
  const wa = fakeWhatsApp();
  return withDay(async (h) => {
    chat(h);
    const owner = await h.login(OWNER);
    await page(h, owner); await page(h, owner);
    const unread = (user) => h.inbox.listInbox({ userId: user.user_id })[0].unread;
    assert.equal(unread(h.owner), 0); assert.equal(unread(h.staff), 2);
    assert.equal(wa.calls.length, 0);
    assert.equal(h.db.db.prepare('SELECT COUNT(*) n FROM wa_outbox').get().n, 0);
  }, { extra: wa.extra });
});

test('a slow WhatsApp does not hold the page: it opens with what is stored', () => {
  const asked = [];
  return withDay(async (h) => {
    chat(h);
    const t = Date.now();
    assert.match(await page(h, await h.login(OWNER)), /send the location/);
    assert.ok(Date.now() - t < 2500); assert.deepEqual(asked, ['L1']);
  }, { extra: () => ({ backfill: { refresh: (lead) => { asked.push(lead.lead_id); return new Promise(() => {}); } } }) });
});

test('the reply goes out once through the old route; the same form again is the same message', () => {
  const wa = fakeWhatsApp();
  return withDay(async (h) => {
    chat(h);
    const owner = await h.login(OWNER);
    const html = await page(h, owner);
    const form = formsTo(html, '/v1/admin/inbox/L1/reply');
    assert.equal(form.length, 1); assert.match(form[0].tag, /class="reply"[^>]*data-chat-reply/); assert.match(form[0].html, /<textarea[^>]*name="text"[^>]*maxlength="4096"[^>]*required/);
    const f = reply(html);
    assert.match(f.send_id, /^[0-9a-f]{24}$/); assert.equal(f.seen_rev, String(h.inbox.revision('L1')));
    assert.equal(/data-live="\/v1\/admin\/inbox\/pulse\?lead=L1" data-live-token="(\d+)"/.exec(html)[1], f.seen_rev);
    let arrive; wa.hold = new Promise((resolve) => { arrive = resolve; });
    const first = h.json('/v1/admin/inbox/L1/reply', { ...f, text: 'Here is the location' }, owner);
    while (!wa.calls.length) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal((await h.json('/v1/admin/inbox/L1/reply', { ...f, text: 'Here is the location' }, owner)).status, 202, 'a double tap on a slow line: the first is on its way');
    arrive();
    assert.equal((await first).status, 200);
    assert.equal((await h.json('/v1/admin/inbox/L1/reply', { ...f, text: 'Here is the location' }, owner)).status, 200);
    assert.equal(wa.calls.length, 1);
    assert.match(flat(part(await page(h, owner), 'live')), /Here is the location/);
    const old = await h.json('/v1/admin/inbox/L1/reply', { ...reply(html), send_id: 'c'.repeat(24), text: 'From an old view' }, owner);
    assert.equal(old.status, 409); assert.equal(wa.calls.length, 1);
  }, { extra: wa.extra });
});

test('after a reply: who it went to, and a button to the next one who waits. Before it, or when the client wrote again: neither', () => {
  const wa = fakeWhatsApp();
  return withDay(async (h) => {
    chat(h);
    h.client('L2', { name: 'Tariq Hamdan', messages: [['in', 128, 'Can the bank finance it?']] });
    h.client('L3', { name: 'Rana Yousef', messages: [['in', 12, 'Hi']] });
    const owner = await h.login(OWNER);
    const html = await page(h, owner, 'L1', '?show=waiting');
    assert.equal(flat(part(html, 'sent')).trim(), '', 'nothing was sent yet');
    assert.equal((await h.json('/v1/admin/inbox/L1/reply', { ...reply(html), text: 'Here it is' }, owner)).status, 200);
    const bar = part(await page(h, owner, 'L1', '?show=waiting'), 'sent');
    assert.match(flat(bar), /Sent to Client L1/); assert.match(flat(bar), /Next: Tariq Hamdan/); assert.match(flat(bar), /2 h 8 min/);
    assert.match(bar, /href="\/dashboard\/day\/inbox\/L2\?show=waiting"/);
    assert.doesNotMatch(flat(part(await page(h, await h.login(STAFF)), 'sent')), /Sent to/, 'only for who sent it');
    h.tick(60_000);
    h.db.db.prepare("INSERT INTO wa_messages (key_id, lead_id, jid, direction, sender_kind, text, ts) VALUES ('z','L1','x','in','client','Thank you',?)").run(NOW + 60_000);
    assert.doesNotMatch(flat(part(await page(h, owner), 'sent')), /Sent to/);
  }, { extra: wa.extra });
});

test('the last one who waited: it says nobody else does; an hour later the line is gone', () => {
  const wa = fakeWhatsApp();
  return withDay(async (h) => {
    chat(h);
    const owner = await h.login(OWNER);
    await h.json('/v1/admin/inbox/L1/reply', { ...reply(await page(h, owner)), text: 'Here it is' }, owner);
    const bar = part(await page(h, owner), 'sent');
    assert.match(flat(bar), /Nobody else is waiting/); assert.match(bar, /href="\/dashboard\/day\/inbox"/);
    h.tick(HOUR);
    assert.doesNotMatch(flat(part(await page(h, owner), 'sent')), /Sent to/);
  }, { extra: wa.extra });
});

test('a reply that WhatsApp refused, or that may not have gone, never offers the next one as if it went', () => {
  const wa = fakeWhatsApp();
  return withDay(async (h) => {
    chat(h);
    const owner = await h.login(OWNER);
    wa.reply = () => ({ status: 400, body: {} });
    assert.equal((await h.json('/v1/admin/inbox/L1/reply', { ...reply(await page(h, owner)), text: 'One' }, owner)).status, 503);
    assert.doesNotMatch(flat(part(await page(h, owner), 'sent')), /Sent to/);
    wa.reply = () => 'timeout';
    assert.equal((await h.json('/v1/admin/inbox/L1/reply', { ...reply(await page(h, owner)), text: 'Two' }, owner)).status, 202);
    const html = await page(h, owner);
    assert.doesNotMatch(flat(part(html, 'sent')), /Sent to/); assert.match(flat(part(html, 'live')), /Two .*Not sure it went/);
    assert.equal(wa.calls.length, 2);
  }, { extra: wa.extra });
});

test('no box to write in when a reply cannot go, and why: no number, sending off, replies off', () => {
  const wa = fakeWhatsApp();
  return withDay(async (h) => {
    chat(h);
    h.client('LID', { phone_e164: null, wa_jid: null, wa_lid: '1234@lid', messages: [] });
    const owner = await h.login(OWNER); const staff = await h.login(STAFF);
    const none = async (cookie, id, words) => { const html = await page(h, cookie, id); assert.equal(formsTo(html, '/reply').length, 0); assert.match(flat(html), words); return html; };
    await none(owner, 'LID', /no phone number/);
    h.team.setSetting('inbox_replies', '0');
    assert.match(await none(owner, 'L1', /not switched on/), /href="\/dashboard\/(day\/)?team"/);
    assert.doesNotMatch(await none(staff, 'L1', /not switched on/), /href="\/dashboard\/(day\/)?team"/);
    h.team.setSetting('inbox_replies', '1'); h.team.setSetting('sending_enabled', '0');
    await none(owner, 'L1', /Sending is off/);
  }, { extra: wa.extra });
});

test('why the assistant is paused and until when, and the way to let it answer again', () => withDay(async (h) => {
  chat(h, { dana_hold_reason: 'cap_chat', dana_hold_until: at('14:30') });
  const staff = await h.login(STAFF);
  const ai = part(await page(h, staff), 'ai');
  assert.match(flat(ai), /paused/); assert.match(flat(ai), /message limit for this chat/); assert.match(flat(ai), /until 14:30/); assert.match(flat(ai), /only if the client asked/i);
  assert.equal(formsTo(ai, '/v1/admin/inbox/L1/answer_again').length, 1);
  assert.equal((await h.json('/v1/admin/inbox/L1/answer_again', { _dash: '1' }, staff)).status, 200);
  assert.equal(formsTo(part(await page(h, staff), 'ai'), 'answer_again').length, 0);
  h.db.updateLead('L1', { dana_hold_reason: 'loop', dana_hold_until: null });
  assert.match(flat(part(await page(h, staff), 'ai')), /going in circles.*until someone on the team writes/);
  h.db.updateLead('L1', { dana_hold_reason: 'loop', dana_hold_until: at('15:00', '2026-12-26') });
  assert.match(flat(part(await page(h, staff), 'ai')), /26 December 15:00/);
  h.db.updateLead('L1', { dana_hold_reason: 'brain_out', dana_hold_until: NOW - 1 });
  assert.doesNotMatch(flat(part(await page(h, staff), 'ai')), /paused/, 'a pause that is over holds nothing');
  h.db.updateLead('L1', { dana_hold_reason: null, dana_off: 1 });
  const off = part(await page(h, staff), 'ai'); assert.match(flat(off), /off for this chat/); assert.equal(formsTo(off, 'answer_again').length, 1);
}));

test('the assistant’s switches: off here for everybody, the test for an owner only; the words say what is true', () => withDay(async (h) => {
  chat(h);
  const owner = await h.login(OWNER); const staff = await h.login(STAFF);
  const mine = part(await page(h, owner), 'side'); const theirs = part(await page(h, staff), 'side');
  assert.match(flat(mine), /off everywhere/);
  assert.deepEqual(formsTo(mine, '/dana').map((f) => /name="(dana_\w+)" value="(\d)"/.exec(f.html).slice(1)), [['dana_off', '1'], ['dana_test', '1']]);
  assert.deepEqual(formsTo(theirs, '/dana').map((f) => /name="(dana_\w+)" value="(\d)"/.exec(f.html).slice(1)), [['dana_off', '1']]);
  assert.equal((await h.json('/v1/admin/inbox/L1/dana', { dana_test: '1' }, owner)).status, 200);
  assert.match(flat(part(await page(h, owner), 'side')), /testing on this chat/);
  assert.equal((await h.json('/v1/admin/inbox/L1/dana', { dana_off: '1' }, staff)).status, 200);
  assert.deepEqual(formsTo(part(await page(h, owner), 'side'), '/dana'), []);
}));

test('the client side: the photo of the home first, then who, what they want, the next visit and the agent', () => withDay(async (h) => {
  chat(h, { stage: 'viewing', budget: 'SAR 2,000,000', district: 'Al Rawdah', timeline: 'this month', interest: 'Villa', source: 'tiktok' });
  addTask(h.db, { leadId: 'L1', kind: 'viewing', dueTs: at('17:00'), details: { listing_id: HOME2.id }, now: NOW });
  addTask(h.db, { leadId: 'L1', kind: 'followup', dueTs: at('12:00', '2026-12-25'), details: { note: 'Ask about the deed' }, now: NOW });
  const staff = await h.login(STAFF);
  const html = await page(h, staff); const side = part(html, 'side');
  const order = [`photo/${HOME.id}/large`, 'Client L1', '+966 50', 'Viewing', 'Villa', 'SAR 2,000,000', 'Al Rawdah', 'this month', 'TikTok', '17:00', 'Ask about the deed'];
  let from = 0; for (const w of order) { const i = side.indexOf(w, from); assert.ok(i >= from, w); from = i; }
  assert.match(side, /href="\/dashboard\/(day\/clients|leads)\/L1"/);
  const agent = formsTo(side, '/v1/admin/inbox/L1/handler'); assert.equal(agent.length, 1); assert.match(agent[0].html, /<select[^>]*name="user_id"/); assert.match(agent[0].html, /Demo Agent/);
  assert.equal((await h.json('/v1/admin/inbox/L1/handler', { user_id: h.staff.user_id }, await h.login(OWNER))).status, 200);
  assert.match(part(await page(h, staff), 'side'), new RegExp(`value="${h.staff.user_id}"[^>]*selected`));
  assert.match(html.split('id="live"')[0], new RegExp(`photo/${HOME.id}"`), 'on a phone the home stands under the name');
  h.client('L9', { listing_id: null, messages: [['in', 5, 'Hi']] });
  const none = await page(h, staff, 'L9'); assert.doesNotMatch(none, /\/photo\//); assert.match(flat(part(none, 'side')), /No home yet/);
}));

test('Not a client: the owner only, asked twice, and it opens the list', () => withDay(async (h) => {
  chat(h);
  const owner = await h.login(OWNER);
  const side = part(await page(h, owner), 'side');
  const [out] = formsTo(side, '/v1/admin/inbox/L1/out');
  assert.match(out.tag, /data-go="\/dashboard\/day\/inbox\?ok=out"/); assert.match(side.slice(0, side.indexOf('/out"')), /<details[^>]*class="when/);
  assert.match(flat(side), /never comes back on its own/);
  assert.equal(formsTo(await page(h, await h.login(STAFF)), '/out').length, 0);
}));

test('files and homes: their tools only while the switch is on, and the player’s own address only then', () => withDay(async (h) => {
  chat(h);
  const owner = await h.login(OWNER);
  const off = await h.get(URL_OF('L1'), owner);
  assert.doesNotMatch(await off.text(), /inbox-tools|inbox-picker|data-bona-tools/); assert.doesNotMatch(off.headers.get('content-security-policy'), /blob:/);
  h.team.setSetting('inbox_attach', '1'); h.team.setSetting('inbox_picker', '1'); h.team.setSetting('inbox_replies', '1');
  const on = await h.get(URL_OF('L1'), owner); const html = await on.text();
  assert.match(on.headers.get('content-security-policy'), /media-src 'self' blob:/);
  const [form] = formsTo(html, '/reply'); assert.match(form.html, /data-bona-tools data-attach="1" data-picker="1" hidden/);
  assert.match(form.html, /inbox-tools\.js" defer/); assert.match(form.html, /inbox-picker\.js" defer/);
  assert.match(html, /\.pkr\{/);
}, { extra: ({ db, dir, now }) => ({ sender: { reply: async () => ({ ok: false, error: 'not_found' }) }, chatFiles: { forLead: () => [] } }) }));

test('a chat that is not in the inbox, or is a colleague’s, does not open', () => withDay(async (h) => {
  h.client('OUT', { inbox_state: 'out', messages: [['in', 5, 'private']] }); h.client('X1', { phone_e164: STAFF, messages: [['in', 5, 'private']] });
  const owner = await h.login(OWNER);
  for (const id of ['OUT', 'X1', 'nobody', '%2e%2e%2fteam']) { const res = await h.get(URL_OF(id), owner); assert.equal(res.status, 404, id); assert.doesNotMatch(await res.text(), /private/); }
}));

test('the list beside it: this chat is marked, and the filter it was opened from stays', () => withDay(async (h) => {
  chat(h); h.client('L2', { messages: [['in', 5, 'Hi']] });
  const list = part(await page(h, await h.login(OWNER), 'L1', '?show=waiting'), 'chats');
  assert.match(list, /href="[^"]*\/L1\?show=waiting"[^>]*aria-current="true"/); assert.match(list, /href="[^"]*\/L2\?show=waiting"/);
}));

test('the Call button only where the old page has it', () => withDay(async (h) => {
  chat(h); h.team.setSetting('phone_dial', '1');
  assert.doesNotMatch(await page(h, await h.login(OWNER)), /data-dial=/, 'no key for calls on this server');
}));

test('words from an address of the old page: moved, added, not sure it went', () => withDay(async (h) => {
  chat(h);
  const owner = await h.login(OWNER);
  assert.match(flat(await page(h, owner, 'L1', '?ok=moved')), /Moved to the inbox/);
  assert.match(flat(await page(h, owner, 'L1', '?error=send_uncertain')), /Not sure it went/);
}));

test('Arabic: the same chat, every word there; names, numbers and messages are text', () => withDay(async (h) => {
  chat(h, { name: '<b>x</b>', dana_hold_reason: 'cap_day', dana_hold_until: at('18:00') });
  const html = await page(h, `${await h.login(OWNER)}; bona_lang=ar`);
  assert.match(html, /dir="rtl"/); assert.doesNotMatch(html, /<b>x<\/b>/); assert.match(html, /dir="ltr">\+966/);
  for (const [k, v] of Object.entries(CHAT_TEXTS)) { assert.equal(v.length, 2, k); assert.match(v[1], /[؀-ۿ]/, k); }
}));

test('when the look is new, the old chat’s address opens this one with its words', () => withDay(async (h) => {
  chat(h); h.team.setSetting('dashboard_look', 'new');
  const res = await h.get('/dashboard/inbox/L1?ok=moved', await h.login(STAFF));
  assert.equal(res.status, 302); assert.equal(res.headers.get('location'), '/dashboard/day/inbox/L1?ok=moved');
  assert.equal((await h.get('/dashboard/inbox?tab=unsure&focus=U1', await h.login(OWNER))).headers.get('location'), '/dashboard/day/inbox?tab=unsure&focus=U1');
}));
