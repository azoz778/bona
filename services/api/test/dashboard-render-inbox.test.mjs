/**
 * The inbox screens, rendered directly: the chat list, the owner's Unsure list, one
 * thread, and the inbox parts of the rail and the lead page. Every value that came from
 * a client or a team member is hostile until escaped; a list never shows a whole number;
 * an owner-only control never reaches a staff page, not even as a link.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { INBOX_FILES_CSS, layout, loginPage, leadDetailPage, knownError, NAV } from '../lib/dashboard/render.mjs';
import { inboxPage, unsurePage, threadPage, INBOX_OK, fileBlock, sizeLabel } from '../lib/dashboard/render-inbox.mjs';

const NOW = 1_790_500_000_000;
const HOUR = 3_600_000;
const EVIL = '<img src=x onerror=alert(1)>';
const OWN_SCRIPT = '<script src="/dashboard/app.js" defer></script>';
/** The one script a signed-in page may carry is our own app.js; nothing else, nothing inline. */
const onlyOurScript = (html) => !/<script/i.test(html.split(OWN_SCRIPT).join(''));

const OWNER = { user_id: 'USR-o', name: 'Abdulaziz Zidan', role: 'owner', phone_e164: '966593296933', active: 1, created: 1 };
const STAFF = { user_id: 'USR-s', name: 'Sara', role: 'staff', phone_e164: '966500000001', active: 1, created: 1 };
const GONE = { user_id: 'USR-g', name: 'Omar Old', role: 'staff', phone_e164: '966500000003', active: 0, created: 1 };
const USERS = [OWNER, STAFF, GONE];

const LEAD = {
  lead_id: 'LEAD-20260928-aaaa0001', name: 'Mona', phone_e164: '966512345678',
  wa_jid: '966512345678@s.whatsapp.net', wa_lid: '111222333@lid', stage: 'new', match_method: 'ad_meta',
  inbox_state: 'in', inbox_since: NOW - 48 * HOUR, handler_user_id: null, needs_human: 0,
  last_msg_ts: NOW - HOUR, created: NOW - 48 * HOUR, stage_ts: NOW - 48 * HOUR, channel: 'whatsapp',
};

const row = (over = {}) => ({
  ...LEAD, unread: 0, last_text: null, last_media: null, last_direction: 'in', last_sender_kind: 'client', handler_name: null, ...over,
});

const msg = (over = {}) => ({
  key_id: 'K1', lead_id: LEAD.lead_id, jid: LEAD.wa_lid, direction: 'in', sender_kind: 'client',
  sender_user_id: null, text: 'hello', media_type: null, ts: NOW - 2 * HOUR, status: null, ...over,
});

const thread = (over = {}) => threadPage({
  me: OWNER, lead: LEAD, messages: [], gaps: [], outbox: [], users: USERS,
  sendId: 'SND-abcdefghijklmnop', seenTs: NOW - HOUR, seenRev: 42, sendingEnabled: true, canReply: true, repliesEnabled: true, now: NOW, ...over,
});

/* ---------------- the rail ---------------- */

test('the rail has an Inbox entry right after Desk, with the viewer\'s own unread count, and still no Team link for staff', () => {
  assert.deepEqual(NAV.slice(0, 2).map(([href, label]) => [href, label]), [['/dashboard', 'Desk'], ['/dashboard/inbox', 'Inbox']]);

  const staff = layout({ title: 'Desk', body: '', me: { ...STAFF, unread: 3 } });
  assert.match(staff, /Desk<\/a><a class="it" href="\/dashboard\/inbox">/);
  assert.match(staff, /Inbox<span class="c">3<\/span><\/a>/);
  assert.doesNotMatch(staff, /href="\/dashboard\/team"/);

  const none = layout({ title: 'Desk', body: '', me: { ...STAFF, unread: 0 } });
  assert.match(none, /Inbox<\/a>/, 'nothing unread: no number at all, not a 0');

  const owner = layout({ title: 'Desk', body: '', me: { ...OWNER, unread: 2 } });
  assert.match(owner, /Inbox<span class="c">2<\/span><\/a>/);
  assert.match(owner, /href="\/dashboard\/team"/);

  const explicit = layout({ title: 'Inbox', body: '', me: { ...STAFF, unread: 3 }, counts: { '/dashboard/inbox': 9 } });
  assert.match(explicit, /Inbox<span class="c">9<\/span><\/a>/, 'a count the page passes itself wins');
});

test('the inbox error codes are real messages, and the login page shows none of them', () => {
  for (const code of ['stale', 'lid_only', 'not_in_inbox', 'excluded', 'sending_disabled', 'send_uncertain',
    'bad_text', 'bad_send_id', 'bad_handler', 'reply_rate_limited', 'not_a_chat']) {
    assert.equal(knownError(code), code, code);
    assert.doesNotMatch(loginPage({ step: 'request', error: code }), /class="err"/, code);
  }
});

/* ---------------- the chat list ---------------- */

test('the chat list: escaped names in bdi, masked numbers, last message, time, stage, handler, unread and Needs a human', () => {
  const html = inboxPage({
    me: STAFF,
    now: NOW,
    rows: [
      row({ name: EVIL, unread: 2, needs_human: 1, last_text: 'x'.repeat(100), handler_name: 'Sara <b>' }),
      row({ lead_id: 'LEAD-20260928-aaaa0002', name: 'Khalid', phone_e164: '966598765432', stage: 'viewing',
        last_media: '[voice note]', last_direction: 'out', last_sender_kind: 'staff', last_msg_ts: NOW - 3 * HOUR }),
      row({ lead_id: 'LEAD-20260928-aaaa0003', name: null, phone_e164: null, wa_jid: null, last_text: 'السلام <script>',
        last_direction: 'out', last_sender_kind: 'dana' }),
    ],
  });
  assert.ok(!html.includes('<img'), 'a name is text, never markup');
  assert.ok(onlyOurScript(html), 'a message is text, never markup: no script but our own app.js');
  assert.match(html, /<bdi>&lt;img src=x onerror=alert\(1\)&gt;<\/bdi>/);
  assert.match(html, /…5678/);
  assert.match(html, /…5432/);
  assert.doesNotMatch(html, /966512345678|966598765432|\+966 51/, 'a list never shows a whole number');
  assert.ok(html.includes(`${'x'.repeat(80)}…`), 'the last message is cut at 80 characters');
  assert.ok(!html.includes('x'.repeat(81)));
  assert.match(html, /Bona: \[voice note\]/, 'a media message shows its placeholder, and our side is marked');
  assert.match(html, /Dana: السلام &lt;script&gt;/);
  assert.match(html, /<span>1\sh<\/span>/, 'time since the last message');
  assert.match(html, /<span>3\sh<\/span>/);
  assert.match(html, /<span class="pl gold">2 new<\/span>/);
  assert.match(html, /<span class="pl hot">Needs a human<\/span>/);
  assert.equal(html.match(/Needs a human/g).length, 1, 'only the chat that needs one');
  assert.match(html, /<span class="pl done">New<\/span>/);
  assert.match(html, /<span class="pl done">Viewing<\/span>/);
  assert.match(html, /Handler: <bdi>Sara &lt;b&gt;<\/bdi>/);
  assert.match(html, /No handler/);
  assert.match(html, /<bdi>Unnamed<\/bdi>/);
  assert.match(html, /href="\/dashboard\/inbox\/LEAD-20260928-aaaa0001"/);
  assert.match(html, /href="\/dashboard\/inbox\/LEAD-20260928-aaaa0002"/);
  assert.match(html, /3 chats, 1 with new messages/);
  assert.ok(onlyOurScript(html), 'no script but our own app.js');
});

test('only the owner sees the Unsure tab, its count and "Add chat by phone number"', () => {
  const owner = inboxPage({ me: OWNER, rows: [row()], unsureCount: 4, now: NOW });
  assert.match(owner, /<a class="on" href="\/dashboard\/inbox">Inbox<\/a><a href="\/dashboard\/inbox\?tab=unsure">Unsure · 4<\/a>/);
  assert.match(owner, /action="\/v1\/admin\/inbox\/add"/);
  assert.match(owner, /<input type="hidden" name="_dash" value="1">/);
  assert.match(owner, /name="phone" inputmode="tel"/);

  const staff = inboxPage({ me: STAFF, rows: [row()], unsureCount: 4, now: NOW });
  assert.doesNotMatch(staff, /tab=unsure/);
  assert.doesNotMatch(staff, /Unsure/);
  assert.doesNotMatch(staff, /\/v1\/admin\/inbox\/add/);
  assert.doesNotMatch(staff, /href="\/dashboard\/team"/);
});

test('an empty inbox says so, and a banner shows only for a code it knows', () => {
  const empty = inboxPage({ me: STAFF, rows: [], now: NOW });
  assert.match(empty, /No chats in the Bona inbox yet/);

  assert.ok(inboxPage({ me: OWNER, rows: [], ok: 'added', now: NOW }).includes(`<div class="ok">${INBOX_OK.added}</div>`));
  assert.match(inboxPage({ me: OWNER, rows: [], error: 'not_a_chat', now: NOW }), /<div class="err">That lead has no WhatsApp chat yet/);
  const odd = inboxPage({ me: OWNER, rows: [], ok: 'constructor', error: 'toString', now: NOW });
  assert.doesNotMatch(odd, /class="ok"|class="err"/, 'a prototype name is not a message');
});

/* ---------------- Unsure ---------------- */

test('the Unsure list: escaped snippet, masked number, why it is unsure, and the two decisions', () => {
  const html = unsurePage({
    me: OWNER,
    now: NOW,
    rows: [
      { ...LEAD, inbox_state: 'unsure', match_method: 'keyword', name: 'Ali', snippet: 'is bona <b>real</b>?' },
      { ...LEAD, lead_id: 'LEAD/1?x=1', inbox_state: null, match_method: 'time_window', name: EVIL, snippet: null },
    ],
  });
  assert.match(html, /is bona &lt;b&gt;real&lt;\/b&gt;\?/);
  assert.ok(!html.includes('<b>real</b>'));
  assert.ok(!html.includes('<img'));
  assert.match(html, /…5678/);
  assert.doesNotMatch(html, /966512345678/);
  assert.match(html, /wrote the word “bona”/);
  assert.match(html, /wrote within 15 minutes of a tap on the site/);
  assert.match(html, /action="\/v1\/admin\/inbox\/LEAD-20260928-aaaa0001\/move"/);
  assert.match(html, /action="\/v1\/admin\/inbox\/LEAD-20260928-aaaa0001\/out"/);
  assert.match(html, />Move to Bona inbox<\/button>/);
  assert.match(html, />Not a client<\/button>/);
  assert.match(html, /action="\/v1\/admin\/inbox\/LEAD%2F1%3Fx%3D1\/move"/, 'an odd id stays one path segment');
  assert.doesNotMatch(html, /action="\/v1\/admin\/inbox\/LEAD\/1/);
  assert.match(html, /<a href="\/dashboard\/inbox">Inbox<\/a><a class="on" href="\/dashboard\/inbox\?tab=unsure">Unsure · 2<\/a>/);
  assert.match(unsurePage({ me: OWNER, rows: [], now: NOW }), /Nothing to decide/);
});

test('the Unsure list: the focused chat (a tapped "chat to check") is drawn first, marked, its decisions right there (U4)', () => {
  const A = { ...LEAD, lead_id: 'LEAD-A1', inbox_state: 'unsure', match_method: 'keyword', name: 'Ali First' };
  const B = { ...LEAD, lead_id: 'LEAD-B2', inbox_state: 'unsure', match_method: null, name: 'Basma Second' };
  const PILL = '<span class="pl hot">new chat to check</span>';
  const focused = unsurePage({ me: OWNER, now: NOW, rows: [A, B], focus: B.lead_id });
  assert.ok(focused.indexOf('Basma Second') < focused.indexOf('Ali First'), 'the focused chat first');
  assert.equal(focused.split('class="lr ix focus"').length, 2, 'exactly one focused row');
  assert.equal(focused.split(PILL).length, 2, 'exactly one pill');
  const row = focused.slice(focused.indexOf('class="lr ix focus"'), focused.indexOf('Ali First'));
  assert.ok(row.includes('Basma Second') && row.includes(PILL), 'the pill is on the focused row');
  assert.ok(row.indexOf('Basma Second') < row.indexOf(PILL), 'after its name');
  assert.match(row, /action="\/v1\/admin\/inbox\/LEAD-B2\/move"/, 'its Move button right there');
  assert.match(focused, /\.lr\.ix\.focus\{border-inline-start:3px solid var\(--red\)\}/, 'the stylesheet marks it as the hot lead card does');

  const plain = unsurePage({ me: OWNER, now: NOW, rows: [A, B] });
  assert.ok(plain.indexOf('Ali First') < plain.indexOf('Basma Second'), 'no focus: the order as given');
  assert.ok(!plain.includes('new chat to check'));
  assert.ok(!plain.includes(' focus"'));
  assert.equal(unsurePage({ me: OWNER, now: NOW, rows: [A, B], focus: 'LEAD-nope' }), plain, 'a focus that matches nothing changes nothing');
  assert.ok(!unsurePage({ me: OWNER, now: NOW, rows: [A, B], focus: EVIL }).includes('<img'), 'nothing of the focus is drawn');
});

/* ---------------- one chat ---------------- */

test('a thread: client bubbles left, ours right, each labelled; media shows its placeholder and caption', () => {
  const messages = [
    msg({ key_id: 'K1', text: `hi ${EVIL}`, ts: NOW - 5 * HOUR }),
    msg({ key_id: 'K2', direction: 'out', sender_kind: 'owner_number', text: 'Welcome', ts: NOW - 4 * HOUR }),
    msg({ key_id: 'K3', direction: 'out', sender_kind: 'staff', sender_user_id: 'USR-s', text: 'Here is the villa', ts: NOW - 3 * HOUR }),
    msg({ key_id: 'K4', direction: 'out', sender_kind: 'staff', sender_user_id: 'USR-g', text: 'Old reply', ts: NOW - 170 * 60_000 }),
    msg({ key_id: 'K5', direction: 'out', sender_kind: 'dana', text: 'Dana here', ts: NOW - 160 * 60_000 }),
    msg({ key_id: 'K6', media_type: '[image]', text: 'the view', ts: NOW - 150 * 60_000 }),
    msg({ key_id: 'K7', media_type: '[document: <b>plan</b>.pdf]', text: null, ts: NOW - 140 * 60_000 }),
    msg({ key_id: 'K8', direction: 'out', sender_kind: 'staff', sender_user_id: 'USR-unknown', text: 'who?', ts: NOW - 130 * 60_000 }),
  ];
  const html = thread({ messages });
  assert.ok(!html.includes('<img'), 'message text is escaped');
  assert.ok(!html.includes('<b>plan</b>'), 'a file name is escaped');
  assert.match(html, /\[document: &lt;b&gt;plan&lt;\/b&gt;\.pdf\]/);
  assert.match(html, /<div class="bub in"><span class="who"><bdi>Client<\/bdi><\/span><div class="tx" dir="auto">hi &lt;img/);
  assert.match(html, /<div class="bub out"><span class="who"><bdi>Bona&#39;s phone<\/bdi><\/span><div class="tx" dir="auto">Welcome/);
  assert.match(html, /<div class="bub out"><span class="who"><bdi>Sara<\/bdi><\/span><div class="tx" dir="auto">Here is the villa/);
  assert.match(html, /<bdi>Omar Old<\/bdi><\/span><div class="tx" dir="auto">Old reply/, 'a reply keeps its author after they leave');
  assert.match(html, /<div class="bub out"><span class="who"><bdi>Dana<\/bdi><\/span>/);
  assert.match(html, /<bdi>Team<\/bdi><\/span><div class="tx" dir="auto">who\?/, 'an author we cannot name is still "Team"');
  assert.match(html, /<span class="md">\[image\]<\/span><div class="tx" dir="auto">the view<\/div>/);
  assert.ok(html.indexOf('K1') === -1, 'no WhatsApp message id is printed');
  assert.ok(html.indexOf('hi &lt;img') < html.indexOf('Welcome') && html.indexOf('Welcome') < html.indexOf('Here is the villa'), 'oldest first');

  const asStaff = thread({ me: STAFF, messages });
  assert.match(asStaff, /<bdi>Bona&#39;s phone<\/bdi>/);
  assert.doesNotMatch(asStaff, /Your number|Owner&#39;s number/);
});

test('the thread header shows the whole number, the stage, the handler and a link to the lead', () => {
  const html = thread({ lead: { ...LEAD, handler_user_id: 'USR-s', needs_human: 1, stage: 'viewing', name: 'Mona <i>' } });
  assert.match(html, /<span dir="ltr">\+966 51 234 5678<\/span>/);
  assert.match(html, /Viewing/);
  assert.match(html, /Handler: <bdi>Sara<\/bdi>/);
  assert.match(html, /<span class="pl hot">Needs a human<\/span>/);
  assert.match(html, /<h2><bdi>Mona &lt;i&gt;<\/bdi><\/h2>/);
  assert.match(html, /href="\/dashboard\/leads\/LEAD-20260928-aaaa0001"/);
  assert.match(html, /href="\/dashboard\/inbox">← Inbox<\/a>/);
  assert.match(thread({ lead: { ...LEAD, handler_user_id: 'USR-g' } }), /No handler/, 'a deactivated handler is nobody');
  assert.match(thread(), /No messages stored for this chat yet/);
});

test('gaps and unconfirmed replies sit in time order with an honest status line', () => {
  const html = thread({
    messages: [msg({ key_id: 'K1', text: 'first', ts: NOW - 5 * HOUR }), msg({ key_id: 'K9', text: 'last', ts: NOW - HOUR })],
    gaps: [{ key_id: 'G1', lead_id: LEAD.lead_id, jid: LEAD.wa_lid, ts: NOW - 4 * HOUR, reason: 'failed' }],
    outbox: [
      { send_id: 'S1', lead_id: LEAD.lead_id, text: 'going <now>', user_id: 'USR-s', sender_kind: 'staff', status: 'pending', key_id: null, created: NOW - 3 * HOUR, error: null },
      { send_id: 'S2', lead_id: LEAD.lead_id, text: 'maybe', user_id: 'USR-s', sender_kind: 'staff', status: 'uncertain', key_id: null, created: NOW - 2.5 * HOUR, error: 'timeout' },
      { send_id: 'S3', lead_id: LEAD.lead_id, text: 'refused', user_id: 'USR-o', sender_kind: 'staff', status: 'failed', key_id: null, created: NOW - 2.2 * HOUR, error: 'http_500' },
      { send_id: 'S4', lead_id: LEAD.lead_id, text: 'too fast', user_id: 'USR-o', sender_kind: 'staff', status: 'failed', key_id: null, created: NOW - 2.1 * HOUR, error: 'rate_limited' },
      { send_id: 'S5', lead_id: LEAD.lead_id, text: 'odd', user_id: 'USR-o', sender_kind: 'staff', status: 'failed', key_id: null, created: NOW - 2 * HOUR, error: 'constructor' },
      { send_id: 'S6', lead_id: LEAD.lead_id, text: 'last', user_id: 'USR-s', sender_kind: 'staff', status: 'uncertain', key_id: 'K9', created: NOW - HOUR, error: null },
    ],
  });
  assert.match(html, /<div class="wgap">A message could not be loaded — check WhatsApp\.<\/div>/);
  assert.match(html, /<div class="bub out pend"><span class="who"><bdi>Sara<\/bdi><\/span><div class="tx" dir="auto">going &lt;now&gt;<\/div>/);
  assert.match(html, /Sending…/);
  assert.match(html, /Not sure it went — check WhatsApp\./);
  assert.match(html, /Not sent — WhatsApp refused it \(HTTP 500\)\./);
  assert.match(html, /Not sent — too many messages this minute, try again shortly\./);
  assert.match(html, /Not sent — something went wrong\./, 'an unknown code is not printed');
  assert.doesNotMatch(html, /constructor|function/);
  const order = ['first', 'A message could not be loaded', 'going &lt;now&gt;', 'maybe', 'refused', 'too fast', '>odd<', '>last<'].map((s) => html.indexOf(s));
  assert.ok(order.every((at) => at >= 0), 'every item is on the page');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in time order');
  assert.equal(html.match(/>last</g).length, 1, 'an outbox row that is already a stored message is not shown twice');
});

test('the reply form carries send_id, seen_rev, seen_ts and the kept draft, and posts to this chat', () => {
  const html = thread({ draft: 'my text </textarea><script>x</script>', error: 'stale' });
  assert.match(html, /<form class="reply" method="post" action="\/v1\/admin\/inbox\/LEAD-20260928-aaaa0001\/reply">/);
  assert.match(html, /<input type="hidden" name="_dash" value="1">/);
  assert.match(html, /<input type="hidden" name="send_id" value="SND-abcdefghijklmnop">/);
  assert.match(html, /<input type="hidden" name="seen_rev" value="42">/, 'the revision the stale-view guard compares');
  assert.match(html, new RegExp(`<input type="hidden" name="seen_ts" value="${NOW - HOUR}">`));
  assert.match(html, /<textarea id="r-text" name="text" maxlength="4096" dir="auto" required>my text &lt;\/textarea&gt;&lt;script&gt;x&lt;\/script&gt;<\/textarea>/);
  assert.ok(onlyOurScript(html), 'no script but our own app.js');
  assert.match(html, /<div class="err">New activity since you opened this chat/);
  assert.match(html, /it goes from Bona&#39;s WhatsApp number/);
  assert.match(thread({ me: STAFF }), /it goes from Bona&#39;s WhatsApp number/);
  assert.doesNotMatch(html, /your WhatsApp|the owner&#39;s WhatsApp/);
});

test('no reply box for a chat with no phone number, or while sending is off', () => {
  const lid = thread({ lead: { ...LEAD, phone_e164: null, wa_jid: null }, canReply: false });
  assert.match(lid, /This chat has no phone number — reply from your phone\./);
  assert.doesNotMatch(lid, /\/reply"/);
  assert.doesNotMatch(lid, /name="text"/);
  assert.match(lid, /<span dir="ltr">—<\/span>/, 'no number to show');

  const offStaff = thread({ me: STAFF, sendingEnabled: false });
  assert.match(offStaff, /Sending is off \(Team page\)\./);
  assert.doesNotMatch(offStaff, /\/reply"/);
  assert.doesNotMatch(offStaff, /href="\/dashboard\/team"/, 'a staff page never carries the Team link');

  const offOwner = thread({ sendingEnabled: false });
  assert.match(offOwner, /Sending is off \(<a href="\/dashboard\/team">Team page<\/a>\)\./);

  const both = thread({ lead: { ...LEAD, phone_e164: null, wa_jid: null }, canReply: false, sendingEnabled: false });
  assert.match(both, /reply from your phone/, 'turning sending on would not help a chat with no number, so that is what it says');
  assert.doesNotMatch(both, /Sending is off/);
});

test('no reply box until the owner turns dashboard replies on, and only an owner is pointed to the Team page', () => {
  const offOwner = thread({ repliesEnabled: false });
  assert.match(offOwner, /Replies from the dashboard are not switched on yet \(<a href="\/dashboard\/team">Team page<\/a>\)\./);
  assert.doesNotMatch(offOwner, /\/reply"/);
  assert.doesNotMatch(offOwner, /name="text"/);
  assert.doesNotMatch(offOwner, /name="send_id"/);

  const offStaff = thread({ me: STAFF, repliesEnabled: false });
  assert.match(offStaff, /Replies from the dashboard are not switched on yet — the owner turns them on\./);
  assert.doesNotMatch(offStaff, /\/reply"/);
  assert.doesNotMatch(offStaff, /href="\/dashboard\/team"/, 'a staff page never carries the Team link');

  assert.match(thread({ repliesEnabled: 'yes' }), /not switched on yet/, 'only a real true turns the box on');
  const leftOut = threadPage({
    me: OWNER, lead: LEAD, messages: [], users: USERS, sendId: 'SND-abcdefghijklmnop', seenTs: NOW, sendingEnabled: true, canReply: true, now: NOW,
  });
  assert.match(leftOut, /not switched on yet/, 'a caller that does not say gets no reply box');

  const bothOff = thread({ repliesEnabled: false, sendingEnabled: false });
  assert.match(bothOff, /Sending is off/, 'the switch that stops everything is named first');
  assert.doesNotMatch(bothOff, /not switched on yet/);
  const lid = thread({ repliesEnabled: false, lead: { ...LEAD, phone_e164: null, wa_jid: null }, canReply: false });
  assert.match(lid, /reply from your phone/, 'a chat with no number says so, whatever the switches are');

  assert.match(thread({ repliesEnabled: false, error: 'replies_off' }), /<div class="err">Replies from the dashboard are not switched on yet\.<\/div>/);
  assert.equal(knownError('replies_off'), 'replies_off');
  assert.doesNotMatch(loginPage({ step: 'request', error: 'replies_off' }), /class="err"/, 'never on the login page');
});

test('the handler picker offers active people and Nobody, with the current handler chosen', () => {
  const html = thread({ lead: { ...LEAD, handler_user_id: 'USR-s' }, users: [...USERS, { ...STAFF, user_id: 'USR-x', name: 'X <b>', active: 1 }] });
  assert.match(html, /<form class="row" method="post" action="\/v1\/admin\/inbox\/LEAD-20260928-aaaa0001\/handler"/);
  assert.match(html, /<select id="h-user" name="user_id"><option value="">Nobody<\/option>/);
  assert.match(html, /<option value="USR-o" dir="auto">Abdulaziz Zidan<\/option>/);
  assert.match(html, /<option value="USR-s" dir="auto" selected>Sara<\/option>/);
  assert.match(html, /<option value="USR-x" dir="auto">X &lt;b&gt;<\/option>/);
  assert.doesNotMatch(html, /value="USR-g"/, 'a deactivated person cannot be picked');
  assert.match(thread(), /<option value="" selected>Nobody<\/option>/);
});

test('only the owner gets "Not a client" on a thread; nobody gets Move there', () => {
  const owner = thread();
  assert.match(owner, /action="\/v1\/admin\/inbox\/LEAD-20260928-aaaa0001\/out"/);
  assert.doesNotMatch(owner, /\/move"/);
  const staff = thread({ me: STAFF });
  assert.doesNotMatch(staff, /\/out"/);
  assert.doesNotMatch(staff, /Not a client/);
  assert.doesNotMatch(staff, /\/move"/);
  assert.match(thread({ ok: 'sent' }), /<div class="ok">Sent\.<\/div>/);
});

test('rows full of nulls render without "undefined", "NaN", "[object" or a 1970 date', () => {
  const blank = Object.fromEntries(Object.keys(row({ snippet: null })).map((k) => [k, null]));
  blank.lead_id = 'n';
  const blankMsg = Object.fromEntries(Object.keys(msg()).map((k) => [k, null]));
  const pages = [
    inboxPage({ me: null, rows: [blank] }),
    inboxPage({ me: null, rows: null }),
    unsurePage({ me: null, rows: [blank] }),
    threadPage({
      me: null, lead: blank, messages: [blankMsg], gaps: [{ ts: null }], outbox: [{ status: 'failed', created: null, error: null, text: null }],
      users: null, sendId: null, seenTs: null, sendingEnabled: true, canReply: true,
    }),
    threadPage({ me: null, lead: blank, messages: null, users: null, sendingEnabled: true, canReply: true, repliesEnabled: true }),
    threadPage({ me: null, lead: blank, messages: null, gaps: null, outbox: null, users: null }),
  ];
  for (const html of pages) assert.doesNotMatch(html, /undefined|NaN|\[object|1970-01-01/);
});

/* ---------------- the lead page ---------------- */

test('the lead page offers the inbox controls that fit the viewer and the lead', () => {
  const page = (lead, me) => leadDetailPage({ lead: { ...LEAD, ...lead }, journey: [], now: NOW, me });
  const OPEN = /<a class="btn pri" href="\/dashboard\/inbox\/LEAD-20260928-aaaa0001">Open chat<\/a>/;
  const MOVE = /action="\/v1\/admin\/inbox\/LEAD-20260928-aaaa0001\/move"/;
  const OUT = /action="\/v1\/admin\/inbox\/LEAD-20260928-aaaa0001\/out"/;

  const ownerIn = page({ inbox_state: 'in' }, OWNER);
  assert.match(ownerIn, OPEN);
  assert.match(ownerIn, OUT);
  assert.doesNotMatch(ownerIn, MOVE);
  assert.match(ownerIn, /<dt>Inbox<\/dt><dd dir="auto">In the Bona inbox<\/dd>/);

  const ownerUnsure = page({ inbox_state: 'unsure' }, OWNER);
  assert.match(ownerUnsure, MOVE);
  assert.match(ownerUnsure, OUT);
  assert.doesNotMatch(ownerUnsure, OPEN);
  assert.match(ownerUnsure, /Unsure — waiting for your decision/);

  const ownerOut = page({ inbox_state: 'out' }, OWNER);
  assert.match(ownerOut, MOVE, 'the owner can change his mind');
  assert.doesNotMatch(ownerOut, OUT);
  assert.match(ownerOut, /<dd dir="auto">Not a client<\/dd>/);

  const ownerNone = page({ inbox_state: null }, OWNER);
  assert.match(ownerNone, MOVE);
  assert.doesNotMatch(ownerNone, OUT);

  const noChat = page({ inbox_state: 'in', wa_jid: null, wa_lid: null, channel: 'form' }, OWNER);
  assert.doesNotMatch(noChat, OPEN, 'nothing to open until they write on WhatsApp');
  assert.match(noChat, /In the Bona inbox — no WhatsApp chat yet/);

  const staffIn = page({ inbox_state: 'in' }, STAFF);
  assert.match(staffIn, OPEN);
  assert.doesNotMatch(staffIn, MOVE);
  assert.doesNotMatch(staffIn, OUT);

  const staffUnsure = page({ inbox_state: 'unsure' }, STAFF);
  assert.doesNotMatch(staffUnsure, MOVE);
  assert.doesNotMatch(staffUnsure, OUT);
  assert.doesNotMatch(staffUnsure, OPEN);
  assert.doesNotMatch(staffUnsure, /Unsure/, 'Unsure is the owner\'s word');
  assert.match(staffUnsure, /Not in the Bona inbox/);

  const odd = page({ lead_id: 'LEAD/1?x=1', inbox_state: 'unsure' }, OWNER);
  assert.match(odd, /action="\/v1\/admin\/inbox\/LEAD%2F1%3Fx%3D1\/move"/);
});

/* ---------------- real-estate chats to check (D17) ---------------- */

const cand = (over = {}) => ({
  cand_id: 'CND-mf3k2a-1a2b', jid: '966512340077@s.whatsapp.net', lid: null, phone_e164: '966512340077', name: 'Umm Khalid',
  first_ts: NOW - 50 * HOUR, last_ts: NOW - HOUR, hits: 3, words: ['شقة', 'إيجار'], last_dir: 'in', state: 'open', updated: NOW - HOUR, ...over,
});

test('the owner\'s Unsure tab lists the real-estate chats to check: name or masked number, words, times, count, who wrote last, two decisions', () => {
  const html = unsurePage({
    me: OWNER,
    now: NOW,
    rows: [],
    candidates: [
      cand(),
      cand({ cand_id: 'CND/1?x=1', name: EVIL, phone_e164: '966598760011', words: ['villa', '<b>x</b>'], hits: 1, last_dir: 'out', first_ts: NOW - 30_000, last_ts: NOW - 30_000 }),
      cand({ cand_id: 'CND-3', name: null, phone_e164: '966555550022', words: [], last_dir: null }),
    ],
  });
  assert.match(html, /<h2[^>]*>Real-estate chats to check<\/h2>/);
  assert.match(html, /<bdi>Umm Khalid<\/bdi>/);
  assert.match(html, /<bdi>&lt;img src=x onerror=alert\(1\)&gt;<\/bdi>/);
  assert.ok(!html.includes('<img'), 'a name is text, never markup');
  assert.ok(!html.includes('<b>x</b>'), 'so is a word');
  assert.match(html, /شقة · إيجار/);
  assert.match(html, /…0077/);
  assert.match(html, /<span class="nm"><span class="tel">…0022<\/span><\/span>/, 'no name: the masked number stands in');
  assert.doesNotMatch(html, /966512340077|966598760011|966555550022/, 'never a whole number');
  assert.match(html, /first 2\sd ago/);
  assert.match(html, /last 1\sh ago/);
  assert.match(html, /last just now/);
  assert.match(html, /3 messages/);
  assert.match(html, /1 message</);
  assert.match(html, /they wrote last/);
  assert.match(html, /you wrote last/);
  assert.match(html, /action="\/v1\/admin\/inbox\/candidates\/CND-mf3k2a-1a2b\/move"/);
  assert.match(html, /action="\/v1\/admin\/inbox\/candidates\/CND-mf3k2a-1a2b\/dismiss"/);
  assert.match(html, /action="\/v1\/admin\/inbox\/candidates\/CND%2F1%3Fx%3D1\/move"/, 'an odd id stays one path segment');
  assert.equal(html.match(/>Move to Bona inbox<\/button>/g).length, 3);
  assert.equal(html.match(/>Not a client<\/button>/g).length, 3);
  assert.match(html, /Unsure · 3<\/a>/, 'the tab counts the chats to check');
  assert.match(html, /until 30 days after the last such message/, 'how long, as the privacy page says');
  assert.match(html, /No chats that mention Bona to decide/);
  assert.doesNotMatch(html, /Nothing to decide/);
});

test('the Unsure tab counts guesses and chats to check together, and says so when there is neither', () => {
  const both = unsurePage({ me: OWNER, now: NOW, rows: [{ ...LEAD, inbox_state: 'unsure', match_method: 'keyword', snippet: 'bona?' }], candidates: [cand()] });
  assert.match(both, /Unsure · 2<\/a>/);
  assert.match(both, /wrote the word “bona”/);
  assert.match(both, /Real-estate chats to check/);
  const none = unsurePage({ me: OWNER, now: NOW, rows: [], candidates: [] });
  assert.match(none, /Nothing to decide/);
  assert.doesNotMatch(none, /Real-estate chats to check/);
});

test('only an owner\'s page ever draws a chat to check, even when one is passed', () => {
  for (const me of [STAFF, null, { ...OWNER, role: 'staff' }]) {
    const html = unsurePage({ me, now: NOW, rows: [], candidates: [cand()] });
    assert.doesNotMatch(html, /Umm Khalid|Real-estate chats to check|\/candidates\/|…0077|شقة/, JSON.stringify(me?.role ?? null));
    assert.doesNotMatch(html, /Unsure · \d/, 'and it counts none');
  }
});

test('a chat to check full of nulls renders without "undefined", "NaN", "[object" or a 1970 date', () => {
  const blank = Object.fromEntries(Object.keys(cand()).map((k) => [k, null]));
  blank.cand_id = 'n';
  const html = unsurePage({ me: OWNER, now: NOW, rows: [], candidates: [blank, { cand_id: 'w', words: 'villa,flat' }] });
  assert.doesNotMatch(html, /undefined|NaN|\[object|1970-01-01/);
  assert.match(html, /villa · flat/, 'words stored as text still read as words');
  assert.match(html, /action="\/v1\/admin\/inbox\/candidates\/n\/dismiss"/);
});

test('a chat to check has its own banners: dismissed, gone, and no number to move in', () => {
  assert.equal(knownError('candidate_gone'), 'candidate_gone');
  assert.equal(knownError('candidate_no_number'), 'candidate_no_number');
  assert.match(unsurePage({ me: OWNER, rows: [], error: 'candidate_no_number', now: NOW }), /<div class="err">That chat has no phone number/);
  assert.ok(unsurePage({ me: OWNER, rows: [], ok: 'dismissed', now: NOW }).includes(`<div class="ok">${INBOX_OK.dismissed}</div>`));
  assert.match(unsurePage({ me: OWNER, rows: [], error: 'candidate_gone', now: NOW }), /<div class="err">That chat is no longer on the list/);
});

/* ---------------- final review fixes 2026-09-29: a long thread ---------------- */

test('a thread that does not draw every message says how many earlier ones are not shown, before the first it draws', () => {
  const many = thread({ messages: [msg({ key_id: 'K9', text: 'the newest' })], hidden: 1250 });
  assert.match(many, /1,250 earlier messages are not shown here\./);
  assert.ok(many.indexOf('earlier messages are not shown') < many.indexOf('the newest'), 'above the messages it draws');
  assert.match(thread({ messages: [msg()], hidden: 1 }), /1 earlier message is not shown here\./);
  for (const hidden of [0, undefined, null, -3, 'x']) {
    assert.doesNotMatch(thread({ messages: [msg()], hidden }), /not shown here/, String(hidden));
  }
});

test('a thread that leaves earlier messages out leaves out the gaps and unconfirmed replies among them too', () => {
  const window = {
    messages: [msg({ key_id: 'K1', text: 'first drawn', ts: NOW - 5 * HOUR }), msg({ key_id: 'K9', text: 'last drawn', ts: NOW - HOUR })],
    gaps: [
      { key_id: 'G0', lead_id: LEAD.lead_id, jid: LEAD.wa_lid, ts: NOW - 9 * HOUR, reason: 'failed' },
      { key_id: 'G1', lead_id: LEAD.lead_id, jid: LEAD.wa_lid, ts: NOW - 4 * HOUR, reason: 'failed' },
    ],
    outbox: [
      { send_id: 'S0', lead_id: LEAD.lead_id, text: 'an old failed reply', user_id: 'USR-s', sender_kind: 'staff', status: 'failed', key_id: null, created: NOW - 8 * HOUR, error: 'http_500' },
      { send_id: 'S1', lead_id: LEAD.lead_id, text: 'a newer failed reply', user_id: 'USR-s', sender_kind: 'staff', status: 'failed', key_id: null, created: NOW - 3 * HOUR, error: 'http_500' },
    ],
  };
  const gapCount = (html) => (html.match(/class="wgap"/g) ?? []).length;

  const cut = thread({ ...window, hidden: 300 });
  assert.equal(gapCount(cut), 1, 'the gap among the hidden messages is not drawn under "not shown here"');
  assert.doesNotMatch(cut, /an old failed reply/);
  assert.match(cut, /a newer failed reply/, 'what sits among the drawn messages stays');
  assert.ok(cut.indexOf('not shown here') < cut.indexOf('first drawn'));

  const whole = thread(window);
  assert.equal(gapCount(whole), 2, 'with nothing left out, a gap before the first message is the chat\'s own start');
  assert.match(whole, /an old failed reply/);
});

/* ---------------- phone alerts and the pulse (Phase 3) ---------------- */

test('the inbox list draws the Phone alerts panel, hidden until app.js shows it, only when push is configured', () => {
  const me = { user_id: 'U1', name: 'Sara', role: 'staff', pushKey: 'BKEY' };
  const html = inboxPage({ me, rows: [], pulseToken: '0:0:0' });
  assert.match(html, /<section class="card cp alerts" data-alerts hidden>/);
  assert.match(html, /<button type="button" data-alerts-on hidden>Turn on alerts<\/button>/);
  assert.match(html, /<button type="button" data-alerts-off hidden>Turn off alerts on this device<\/button>/);
  assert.match(html, /<p class="sub" data-alerts-text><\/p>/);
  assert.doesNotMatch(inboxPage({ me: { ...me, pushKey: '' }, rows: [] }), /data-alerts/);
  assert.doesNotMatch(html, /onclick|onload|javascript:/i, 'no inline handlers: the CSP would block them');
  // Above the list: a new member finds "Turn on alerts" without scrolling past the chats.
  const listed = inboxPage({ me, rows: [row({ unread: 1 })], pulseToken: '1:1:5', now: NOW });
  assert.ok(listed.indexOf('data-alerts') < listed.indexOf('data-pulse='), 'the panel comes before the list');
});

test('the list and the thread carry their pulse, each with a hidden "new activity" note', () => {
  const me = { user_id: 'U1', name: 'Sara', role: 'staff' };
  const list = inboxPage({ me, rows: [], pulseToken: '3:1:17"x' });
  assert.match(list, /<div data-pulse="\/v1\/admin\/inbox\/pulse" data-pulse-token="3:1:17&quot;x">/);
  // The list's note (shown over a half-typed "Add chat" number) links to the list's own GET.
  assert.match(list, /<p class="flash" data-pulse-note hidden>New messages — <a href="\/dashboard\/inbox">reload<\/a> to see them\.<\/p>/);
  const html = thread({ pulseToken: '42', messages: [msg()] }); // the file's `thread(over)` helper, with threadPage's usual fields
  assert.match(html, /data-pulse="\/v1\/admin\/inbox\/pulse\?lead=[A-Za-z0-9_-]+" data-pulse-token="42"/);
  assert.match(html, /<p class="flash" data-pulse-note hidden>New activity in this chat — <a href="[^"]+">reload<\/a> to see it\.<\/p>/);
  // Right above the reply box, after the messages: where the person typing is looking.
  const note = html.indexOf('data-pulse-note');
  assert.ok(html.indexOf('class="thread"') < note && note < html.indexOf('<form class="reply"'), 'the note sits between the messages and the reply box');
});

test("the thread's Dana row: her state, anyone's off switch, the owner's test switch", () => {
  const html = thread({ danaEnabled: true, danaConfigured: true });
  assert.match(html, /Dana answers this chat when nobody on the team has replied for 24 hours/);
  assert.match(html, new RegExp(`action="/v1/admin/inbox/${LEAD.lead_id}/dana"`));
  assert.match(html, /name="dana_off" value="1"/);
  assert.match(html, /Turn Dana off for this chat/);
  assert.match(html, /name="dana_test" value="1"/);
  assert.match(html, /Let Dana test on this chat/);

  const off = thread({ lead: { ...LEAD, dana_off: 1 }, danaEnabled: true, danaConfigured: true });
  assert.match(off, /Dana is off for this chat\./);
  // T08 (DESIGN §3.3): the way back is "Let the AI answer again", which clears the holds too.
  assert.match(off, new RegExp(`action="/v1/admin/inbox/${LEAD.lead_id}/answer_again"`));
  assert.match(off, />Let the AI answer again<\/button>/);
  assert.doesNotMatch(off, /name="dana_off"|Let Dana answer here/, 'no second, half-way switch back');
  assert.doesNotMatch(off, /name="dana_test"/, 'no test switch while she is off here');

  const testing = thread({ lead: { ...LEAD, dana_test: 1 }, danaEnabled: false, danaConfigured: true });
  assert.match(testing, /Dana is testing on this chat/);
  assert.match(testing, /name="dana_test" value="0"/);
  assert.match(testing, /Stop the Dana test here/);

  const global = thread({ danaEnabled: false, danaConfigured: true });
  assert.match(global, /Dana is off everywhere \(<a href="\/dashboard\/team">Team page<\/a>\)/);
  const staff = thread({ me: STAFF, danaEnabled: false, danaConfigured: true });
  assert.match(staff, /Dana is off everywhere;/);
  assert.doesNotMatch(staff, /href="\/dashboard\/team"|name="dana_test"/, 'a staff page never links the Team page nor offers the test');
  assert.match(staff, /name="dana_off" value="1"/, 'but may turn her off here');

  const bare = thread({ danaEnabled: true, danaConfigured: false });
  assert.match(bare, /not provisioned/);
  assert.match(thread({ ok: 'dana' }), /Dana setting saved\./);
  assert.match(thread({ error: 'bad_dana' }), /not one of the two/);
});

test('the thread\'s Dana row: off wins over a test, the testing sentence names the hand-over rules, and on-but-unprovisioned says so once', () => {
  const both = thread({ lead: { ...LEAD, dana_off: 1, dana_test: 1 }, danaEnabled: true, danaConfigured: true });
  assert.match(both, /Dana is off for this chat\./);
  assert.doesNotMatch(both, /name="dana_test"/, 'off wins: no test control');
  assert.doesNotMatch(both, /Dana is testing/);

  const testing = thread({ lead: { ...LEAD, dana_test: 1 }, danaEnabled: false, danaConfigured: true });
  assert.match(testing, /Dana is testing on this chat: she answers here even while she is off everywhere \(the usual hand-over rules still apply\)\./);

  const bare = thread({ danaEnabled: true, danaConfigured: false });
  assert.match(bare, /Dana would answer this chat when nobody on the team has replied for 24 hours, but she is not provisioned yet, so nothing is sent\./);
  assert.doesNotMatch(bare, /Dana answers this chat when/, 'no self-contradiction');
  assert.doesNotMatch(bare, /nothing is sent either way/, 'no second note');
  assert.match(thread({ danaEnabled: false, danaConfigured: false }), /nothing is sent either way/, 'the note stays for the other states');
});

test('the inbox list carries the Retell out-of-credit banner for an owner while flagged; never for staff (2026-10-05 R2)', () => {
  const at = Date.UTC(2026, 9, 3, 9, 30);
  assert.match(inboxPage({ me: OWNER, rows: [row()], now: NOW, fundsOut: at }), /<div class="err">Dana can’t answer: Retell credit ran out at 2026-10-03 12:30 Riyadh time\./);
  assert.doesNotMatch(inboxPage({ me: STAFF, rows: [row()], now: NOW, fundsOut: at }), /Retell credit/);
  assert.doesNotMatch(inboxPage({ me: OWNER, rows: [row()], now: NOW, fundsOut: null }), /Retell credit/);
});

/* ---------------- T08 (PR-A3, DESIGN §3.3) ---------------- */

test('T08-2 the login page carries next as a hidden field on both steps, and "Send another code" keeps it', () => {
  const deep = '/dashboard/leads/LEAD-20260928-aaaa0001';
  const first = loginPage({ step: 'request', next: deep });
  assert.match(first, /<form method="post" action="\/dashboard\/login\/code">\s*<input type="hidden" name="_dash" value="1">\s*<input type="hidden" name="next" value="\/dashboard\/leads\/LEAD-20260928-aaaa0001">/);
  const second = loginPage({ step: 'code', sent: true, next: deep });
  assert.match(second, /<form method="post" action="\/dashboard\/login\/verify">\s*<input type="hidden" name="_dash" value="1">\s*<input type="hidden" name="next" value="\/dashboard\/leads\/LEAD-20260928-aaaa0001">/);
  assert.match(second, /<a href="\/dashboard\/login\?next=%2Fdashboard%2Fleads%2FLEAD-20260928-aaaa0001">Send another code<\/a>/);
  for (const none of [null, undefined, '', 42, ['/dashboard/leads/x']]) {
    for (const step of ['request', 'code']) assert.doesNotMatch(loginPage({ step, next: none }), /name="next"|\?next=/, `${step}: ${String(none)}`);
  }
  assert.match(loginPage({ step: 'code' }), /<a href="\/dashboard\/login">Send another code<\/a>/, 'as before without one');
  const hostile = loginPage({ step: 'code', next: '"><script>alert(1)</script>' });
  assert.ok(!hostile.includes('<script>'), 'whatever reaches it is text, never markup');
});

test('T08-3 the thread offers "Let the AI answer again" on a stopped or held chat (only if the client asked), to anyone on the team; never on a free chat', () => {
  const action = new RegExp(`action="/v1/admin/inbox/${LEAD.lead_id}/answer_again"`);
  for (const me of [OWNER, STAFF]) {
    const off = thread({ me, lead: { ...LEAD, dana_off: 1 }, danaEnabled: true, danaConfigured: true });
    assert.match(off, action);
    assert.match(off, />Let the AI answer again<\/button>/);
    assert.match(off, /only if the client asked you/);
  }

  const held = thread({ lead: { ...LEAD, dana_hold_reason: 'loop', dana_hold_until: null }, danaEnabled: true, danaConfigured: true });
  assert.match(held, action);
  assert.match(held, /The AI is paused in this chat \(the conversation was going in circles\) until someone on the team writes\./);
  assert.match(held, /Turn Dana off for this chat/, 'a hold is not a stop: the off switch stays');
  const timed = thread({ lead: { ...LEAD, dana_hold_reason: 'cap_chat', dana_hold_until: Date.UTC(2026, 10, 29, 9, 0) }, now: Date.UTC(2026, 10, 28, 9, 0) });
  assert.match(timed, action);
  assert.match(timed, /The AI is paused in this chat \(it reached its message limit for this chat\) until 2026-11-29 12:00/);
  const over = thread({ lead: { ...LEAD, dana_hold_reason: 'cap_chat', dana_hold_until: NOW - 1 } });
  assert.doesNotMatch(over, action, 'a timed hold that is over holds nothing');
  assert.doesNotMatch(over, /is paused/);
  const free = thread({ danaEnabled: true, danaConfigured: true });
  assert.doesNotMatch(free, action);
  assert.doesNotMatch(free, /Let the AI answer again|is paused/);

  const odd = thread({ lead: { ...LEAD, dana_hold_reason: EVIL, dana_hold_until: null } });
  assert.match(odd, /The AI is paused in this chat until someone on the team writes\./, 'an unknown reason code is never printed');
  assert.ok(!odd.includes('<img'));
  for (const html of [held, timed]) {
    const line = /The AI is paused[^<]*/.exec(html)[0];
    assert.doesNotMatch(line, /Dana/, 'new owner-facing text is nameless');
  }
  assert.match(thread({ ok: 'again' }), new RegExp(`<div class="ok">${INBOX_OK.again}</div>`));
  assert.doesNotMatch(INBOX_OK.again, /Dana/);
});

test('T08-6 the owner\'s Unsure tab lists old out leads that wrote: the lead\'s name, the time, no text, and Move; the tab counts them', () => {
  const html = unsurePage({
    me: OWNER, now: NOW, rows: [], candidates: [],
    oldOut: [
      { lead_id: 'LEAD-20260928-aaaa0002', name: 'Old Out Client', ts: NOW - 2 * HOUR },
      { lead_id: 'LEAD/2?x=1', name: EVIL, ts: NOW - 30_000 },
      { lead_id: 'LEAD-3', name: null, ts: null },
    ],
  });
  assert.match(html, /<h2[^>]*>Marked Not a client, wrote again<\/h2>/);
  assert.match(html, /<a href="\/dashboard\/leads\/LEAD-20260928-aaaa0002"><bdi>Old Out Client<\/bdi><\/a>/);
  assert.match(html, /wrote 2\sh ago/);
  assert.match(html, /wrote just now/);
  assert.match(html, /<bdi>&lt;img src=x onerror=alert\(1\)&gt;<\/bdi>/);
  assert.ok(!html.includes('<img'));
  assert.match(html, /<bdi>Unnamed<\/bdi>/);
  assert.match(html, /action="\/v1\/admin\/inbox\/LEAD-20260928-aaaa0002\/move"/);
  assert.match(html, /action="\/v1\/admin\/inbox\/LEAD%2F2%3Fx%3D1\/move"/, 'an odd id stays one path segment');
  assert.equal(html.match(/>Move to Bona inbox<\/button>/g).length, 3);
  assert.doesNotMatch(html, />Not a client<\/button>/, 'they are out already: Move is the one decision');
  assert.match(html, /The AI does not answer them, and nothing they wrote is kept/);
  assert.match(html, /Unsure · 3<\/a>/);
  assert.match(html, /No chats that mention Bona to decide/);
  assert.doesNotMatch(html, /undefined|NaN|\[object|1970-01-01/);

  for (const me of [STAFF, null]) assert.doesNotMatch(unsurePage({ me, now: NOW, rows: [], oldOut: [{ lead_id: 'L', name: 'Old Out Client', ts: NOW }] }), /Old Out Client|Marked Not a client/);
  const none = unsurePage({ me: OWNER, now: NOW, rows: [], candidates: [], oldOut: [] });
  assert.doesNotMatch(none, /Marked Not a client, wrote again/);
  assert.match(none, /Nothing to decide/);
});

test('the thread\'s Dana row after Stop everything: a test chat says she does not answer here, until she is turned on again', () => {
  const stopped = thread({ lead: { ...LEAD, dana_test: 1 }, danaEnabled: false, danaStopped: true, danaConfigured: true });
  assert.match(stopped, /Dana is testing on this chat, but Stop everything turned her off everywhere, so she does not answer here until she is turned on again \(<a href="\/dashboard\/team">Team page<\/a>\)\./);
  assert.doesNotMatch(stopped, /she answers here even while/);
  assert.match(stopped, /Stop the Dana test here/, 'the test switch stays');
  const staff = thread({ me: STAFF, lead: { ...LEAD, dana_test: 1 }, danaEnabled: false, danaStopped: true, danaConfigured: true });
  assert.match(staff, /so she does not answer here until she is turned on again\./);
  assert.doesNotMatch(staff, /href="\/dashboard\/team"/);
  assert.match(thread({ danaEnabled: false, danaStopped: true, danaConfigured: true }), /Dana is off everywhere/);
  assert.match(thread({ lead: { ...LEAD, dana_test: 1 }, danaEnabled: false, danaStopped: 'yes', danaConfigured: true }), /she answers here even while/, 'only a real true');
});

/* ---------------- the tools slot (2026-12-21 design-bona.md §2.5): off = today's page, byte for byte ---------------- */

test('tools slot: with both switches off (or no prop) the thread page is the page it was before, byte for byte', async () => {
  const { createHash } = await import('node:crypto');
  const sha = (h) => createHash('sha256').update(h).digest('hex');
  const base = thread();
  for (const tools of [undefined, null, {}, { attach: false, picker: false }, { attach: 'yes', picker: 1 }]) {
    assert.equal(sha(thread({ tools })), sha(base), JSON.stringify(tools));
  }
  assert.doesNotMatch(base, /data-bona-tools|inbox-tools\.js|inbox-picker\.js/);
  // Pinned against the page of the release before this change (its render-inbox.mjs, kept in a throwaway copy while this was written).
  assert.equal(sha(base), 'e8167deea5e44e26bf1804ade1a0240e9e1c63ff3837379bf4a64fb87de925fd', 'the OFF page is unchanged');
});

test('tools slot: a switch on draws a hidden row and only its own script; a CSP-clean same-origin file', () => {
  const both = thread({ tools: { attach: true, picker: true } });
  assert.match(both, /<div class="tools" data-bona-tools data-attach="1" data-picker="1" hidden><\/div>/);
  assert.match(both, /<script src="\/dashboard\/inbox-tools\.js" defer><\/script>/);
  assert.match(both, /<script src="\/dashboard\/inbox-picker\.js" defer><\/script>/);
  const one = thread({ tools: { attach: true, picker: false } });
  assert.match(one, /data-attach="1"/);
  assert.doesNotMatch(one, /data-picker|inbox-picker\.js/);
  assert.doesNotMatch(both, /<script(?![^>]*\bsrc="\/dashboard\/)[^>]*>/, 'no inline script');
});

/* ---------------- staff files in the thread (PR-2, switch inbox_attach) ---------------- */

const FILE = (over = {}) => ({ file_id: 'cf-0123456789abcdef01234567', kind: 'document', mime: 'application/pdf', name: 'Offer.pdf', size: 123456, ...over });

test('fileBlock: a photo, a voice note, a video and a document each get their own element, from the signed-in file route only', () => {
  const href = `/dashboard/inbox/${LEAD.lead_id}/file/cf-0123456789abcdef01234567`;
  assert.match(fileBlock(LEAD.lead_id, FILE({ kind: 'image', name: 'p.jpg' })), new RegExp(`<a class="mf" href="${href}" target="_blank" rel="noopener"><img src="${href}" alt="p\\.jpg" loading="lazy"></a>`));
  assert.equal(fileBlock(LEAD.lead_id, FILE({ kind: 'voice' })), `<audio class="mf" controls preload="none" src="${href}"></audio>`);
  assert.equal(fileBlock(LEAD.lead_id, FILE({ kind: 'video' })), `<video class="mf" controls preload="metadata" playsinline src="${href}"></video>`);
  assert.equal(fileBlock(LEAD.lead_id, FILE()), `<a class="mf doc" href="${href}" download="Offer.pdf"><span class="dn" dir="auto">Offer.pdf</span><span class="ds">121 KB</span></a>`);
  assert.equal(fileBlock(LEAD.lead_id, null), '');
  assert.equal(fileBlock(LEAD.lead_id, { kind: 'image' }), '');
});

test('fileBlock: a hostile name or an odd file id is escaped, never markup', () => {
  const html = fileBlock(LEAD.lead_id, FILE({ name: EVIL }));
  assert.ok(!html.includes('<img'), html);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.ok(!fileBlock(LEAD.lead_id, FILE({ file_id: '"><script>x</script>' })).includes('<script'));
});

test('sizeLabel: bytes, KB and MB for a person', () => {
  assert.equal(sizeLabel(12), '12 B');
  assert.equal(sizeLabel(2048), '2 KB');
  assert.equal(sizeLabel(5.5 * 1024 * 1024), '5.5 MB');
  assert.equal(sizeLabel(-1), '');
  assert.equal(sizeLabel('x'), '');
});

test('thread: a message sent with a file shows the file instead of the "[document]" label; the caption stays; client media keeps its label', () => {
  const files = { byKey: new Map([['K-OUT', FILE()]]), byId: new Map() };
  const html = thread({
    files, tools: { attach: true },
    messages: [
      msg({ key_id: 'K-OUT', direction: 'out', sender_kind: 'staff', sender_user_id: STAFF.user_id, text: 'As asked', media_type: '[document: Offer.pdf]' }),
      msg({ key_id: 'K-IN', media_type: '[image]', text: null }),
    ],
  });
  assert.match(html, /class="mf doc"/);
  assert.match(html, /As asked/);
  assert.ok(!html.includes('[document: Offer.pdf]'));
  assert.match(html, /<span class="md">\[image\]<\/span>/, 'a client\'s photo is still a label');
});

test('thread: an unconfirmed send shows its file, found by attach id', () => {
  const files = { byKey: new Map(), byId: new Map([['cf-0123456789abcdef01234567', FILE({ kind: 'image', name: 'x.jpg' })]]) };
  const html = thread({ files, outbox: [{ send_id: 'S1', sender_kind: 'staff', user_id: STAFF.user_id, text: null, status: 'uncertain', created: NOW - HOUR, attach_id: 'cf-0123456789abcdef01234567' }] });
  assert.match(html, /<img src="[^"]*cf-0123456789abcdef01234567"/);
  assert.match(html, /Not sure it went/);
});

test('thread: no files prop (or files null) draws the same page as before, with the switch on or off; the files CSS comes only with the switch', () => {
  const base = thread({ messages: [msg()] });
  assert.equal(thread({ messages: [msg()], files: null }), base);
  assert.doesNotMatch(base, /\.bub \.mf/);
  const on = thread({ messages: [msg()], tools: { attach: true } });
  assert.match(on, /<style>\/\* ---- staff files in a thread/);
  assert.match(on, /\.bub a\.doc/);
});

test('narrow phones (G8): only a button with an icon loses its words; Send, Stop, Cancel and Discard keep theirs', async () => {
  const narrow = /@media \(max-width:360px\)\{([^}]*\{[^}]*\})\}/.exec(INBOX_FILES_CSS)[1];
  assert.equal(narrow, '.tools .btn.ico .tl{display:none}');
  assert.doesNotMatch(INBOX_FILES_CSS, /\.tools \.btn \.tl/);
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../lib/dashboard/assets/inbox-tools.js', import.meta.url), 'utf8');
  // The script marks a button `ico` only when it is given an icon, and then names it for a screen reader.
  assert.match(src, /'class': 'btn ' \+ \(cls \|\| ''\) \+ \(svgPath \? ' ico' : ''\)/);
  for (const label of ['Send', 'Stop', 'Cancel', 'Discard', 'Clear', 'Remove', 'Send voice note']) assert.match(src, new RegExp(`button\\('${label}', '[a-z]*'\\)`), label);
  for (const iconic of ['Attach', 'Voice note']) assert.match(src, new RegExp(`button\\('${iconic}', '', '`), iconic);
});
