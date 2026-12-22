import test from 'node:test';
import assert from 'node:assert/strict';
import { layout, loginPage, esc, NAV, OWNER_NAV, STYLE } from '../lib/dashboard/render.mjs';
import { teamPage, pcLine, fundsBanner, opsPanel, whoLine, controlWarnings, stopAllPage, STOP_ALL_LABELS, TEAM_OK, SWITCH_ROWS, CONTROLS, BIG_SWITCHES, confirmSwitchPage } from '../lib/dashboard/render-team.mjs';
import { GO_LIVE_SWITCHES, CONTROL_SWITCHES, PC_SWITCHES, MCP_SWITCHES, INBOX_FILE_SWITCHES } from '../lib/dashboard/routes.mjs';
import { threadPage } from '../lib/dashboard/render-inbox.mjs';
import { leadTasksPanel } from '../lib/dashboard/render-tasks.mjs';
import { STOP_ALL_KEYS, PC_ROWS_SHOWN, PC_KEYS } from '../lib/team.mjs';

const OWNER = { user_id: 'USR-o', name: 'Abdulaziz Zidan', role: 'owner', phone_e164: '966593296933', active: 1, last_login: null };
const STAFF = { user_id: 'USR-s', name: 'Sara <b>', role: 'staff', phone_e164: '966500000001', active: 1, last_login: 1_790_500_000_000 };

test('the rail shows who is signed in, and only an owner sees Team', () => {
  const asOwner = layout({ title: 'Desk', body: '', me: OWNER });
  assert.match(asOwner, /<b><bdi>Abdulaziz Zidan<\/bdi><\/b><s>Owner<\/s>/);
  assert.match(asOwner, /aria-hidden="true">AZ<\/span>/);
  assert.match(asOwner, /href="\/dashboard\/team"/);
  const asStaff = layout({ title: 'Desk', body: '', me: STAFF });
  assert.match(asStaff, /<b><bdi>Sara &lt;b&gt;<\/bdi><\/b><s>Team<\/s>/);
  assert.doesNotMatch(asStaff, /href="\/dashboard\/team"/);
});

test('the rail has a neutral fallback identity when nobody is signed in: no name, no owner label, no Team link', () => {
  const html = layout({ title: 'Desk', body: '' });
  assert.match(html, /aria-hidden="true">·<\/span>/);
  assert.match(html, /<b><bdi><\/bdi><\/b><s>Signed in<\/s>/);
  assert.doesNotMatch(html, /Abdulaziz/, 'the owner\'s name must never appear when nobody is signed in');
  assert.doesNotMatch(html, /Owner/, 'no owner label without a real, owning `me`');
  assert.doesNotMatch(html, /href="\/dashboard\/team"/);
});

test('the login asks for a phone number and never says whether it is on the team', () => {
  const ask = loginPage({ step: 'request' });
  assert.match(ask, /name="phone"/);
  assert.match(ask, /inputmode="tel"/);
  const sent = loginPage({ step: 'code', sent: true });
  assert.match(sent, /If that number is on the Bona team/);
  assert.match(sent, /name="code"/);
});

test('the login page shows a real login error, but never Team-page copy for a Team-page error code', () => {
  // `attempts` is a real login error code (auth.mjs `verify()`), so it must still show.
  const real = loginPage({ step: 'code', error: 'attempts' });
  assert.match(real, /Too many wrong attempts/);
  // `duplicate_phone` is a real, known `MESSAGES` code — just never one the login
  // routes can produce — so the login page must show nothing for it rather than
  // reaching into the Team page's copy and revealing that team membership is a thing.
  const leaked = loginPage({ step: 'request', error: 'duplicate_phone' });
  assert.doesNotMatch(leaked, /already on the team/);
  assert.doesNotMatch(leaked, /class="err"/);
  // Same for every other Team/leads/spend-only code that happens to share the MESSAGES table.
  for (const code of ['bad_name', 'bad_role', 'last_owner', 'not_found', 'bad_setting', 'owner_only', 'bad_stage', 'bad_value', 'empty_note']) {
    assert.doesNotMatch(loginPage({ step: 'request', error: code }), /class="err"/, code);
  }
});

test('the Team page lists people with the right buttons and escapes everything', () => {
  const html = teamPage({ me: OWNER, tab: 'people', users: [OWNER, STAFF, { ...STAFF, user_id: 'USR-x', name: 'Old', active: 0 }], never: [{ phone_e164: '966511111111', note: 'cousin', ts: 1 }], sendingEnabled: true, ok: 'added' });
  assert.match(html, /Sara &lt;b&gt;/);
  assert.doesNotMatch(html, /Sara <b>/);
  assert.match(html, /action="\/v1\/admin\/team\/USR-s\/deactivate"/);
  assert.match(html, /action="\/v1\/admin\/team\/USR-x\/reactivate"/);
  assert.doesNotMatch(html, /action="\/v1\/admin\/team\/USR-o\/deactivate"/, 'no button to deactivate yourself');
  assert.match(html, /\+966 51 111 1111/);
  assert.match(html, /cousin/);
  assert.match(teamPage({ me: OWNER, users: [OWNER], sendingEnabled: true }), /href="\/dashboard\/team\/confirm\?key=sending_enabled&amp;to=0"/, 'the Switches tab offers to turn sending off');
  assert.match(html, /class="ok"/);
  // The name sits in its own <bdi>, closed before "(you)" — so a bidi character that
  // slips past `cleanName` can reorder the name itself, but can never pull the
  // "(you)" marker into, or in front of, the name it belongs to.
  assert.match(html, /<td dir="auto"><bdi>Abdulaziz Zidan<\/bdi> <span class="muted">\(you\)<\/span><\/td>/);
  assert.match(html, /<td dir="auto"><bdi>Sara &lt;b&gt;<\/bdi><\/td>/);
});

test('the Team page URL-encodes a user id before it reaches a form action, so "/" or "?" cannot reshape the path', () => {
  const weird = { user_id: 'USR/1?x=1', name: 'Weird', role: 'staff', phone_e164: '966500000009', active: 1, last_login: null };
  const html = teamPage({ me: OWNER, users: [OWNER, weird], tab: 'people' });
  assert.match(html, /action="\/v1\/admin\/team\/USR%2F1%3Fx%3D1\/deactivate"/);
  assert.doesNotMatch(html, /action="\/v1\/admin\/team\/USR\/1/);
});

test('a red banner at the top of the Team page while Retell is out of credit, nameless, with the time in Riyadh; none otherwise (2026-10-05 R2)', () => {
  // 2026-10-03 09:30 UTC is 12:30 in Riyadh (UTC+3, no DST).
  const at = Date.UTC(2026, 9, 3, 9, 30);
  const html = teamPage({ me: OWNER, users: [OWNER], fundsOut: at, ok: 'setting' });
  // Today's Retell wording (credit ran out, top up Retell) without the name (brain migration):
  // true on either engine, since only the chats still on the Retell agent depend on its credit.
  const banner = /<div class="err">The AI assistant can’t answer the chats on the Retell agent: Retell credit ran out at 2026-10-03 12:30 Riyadh time\. Top up Retell and it resumes by itself; until then clients get the hand-over line\.<\/div>/;
  assert.match(html, banner);
  assert.doesNotMatch(html, /Dana can’t answer|resumes by herself/, 'not the inbox list\'s named words');
  assert.ok(html.indexOf('Retell credit ran out') < html.indexOf('<nav class="tabs"'), 'at the top');
  assert.ok(html.indexOf('Retell credit ran out') < html.indexOf('class="ok"'), 'above the flash too');
  for (const fine of [null, undefined, 0, NaN, '1790', 'x']) {
    assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER], fundsOut: fine }), /Retell credit/, String(fine));
  }
});

/* ---------------- the go-live switches, the AI-service banner and the Ops panel (PLAN T04) ---------------- */

const GO_LIVE_ROWS = [
  // [key, heading, the button offered while off, the button offered while on]
  ['own_inbox', 'Every chat on Bona’s number', 'Turn on for every chat', 'Turn off for new chats'],
  ['owner_as_client', 'Test mode: your own chat as a client', 'Turn test mode on', 'Turn test mode off'],
  ['calendar_booking', 'Viewing bookings', 'Turn bookings on', 'Turn bookings off'],
  ['owner_notes', 'Notes to your WhatsApp', 'Turn notes on', 'Turn notes off'],
  ['email_replies', 'Email replies', 'Turn email replies on', 'Turn email replies off'],
  ['owner_mail_copy', 'Platform mail to your Gmail', 'Copy to my Gmail', 'Stop the Gmail copy'],
  ['dana_brain', 'AI service for every WhatsApp chat', 'Move every chat to OpenAI', 'Back to the Retell agent'],
];

test('each go-live switch posts to the settings route, one switch per form, with the dashboard marker', () => {
  const html = teamPage({ me: OWNER, users: [OWNER] });
  for (const [key] of GO_LIVE_ROWS) {
    const form = new RegExp(`<form method="post" action="/v1/admin/settings"[^>]*><input type="hidden" name="_dash" value="1"><input type="hidden" name="${key}" value="1"><button`);
    assert.match(html, form, key);
  }
});

test('the go-live switch copy says what each one does in either state, and names no client-facing assistant', () => {
  const off = teamPage({ me: OWNER, users: [OWNER] });
  const on = teamPage({ me: OWNER, users: [OWNER], switches: Object.fromEntries(GO_LIVE_ROWS.map(([key]) => [key, true])) });
  for (const line of [
    'When off, a chat joins the Bona inbox only as before: by its Ref code, an ad or a listing number, or by your Move or Add.',
    'When off, your own chat with Bona’s number is never treated as a client’s.',
    'When off, the AI assistant passes viewing requests to the team.',
    'When off, those notes are dropped, not kept for later.',
    'When off, clients’ email is sorted by its headers and listed for you; no AI reads it.',
    'When off, platform mail stays in Bona’s mailbox only.',
    'When off, only the chats the AI assistant fully serves use Bona’s AI service (OpenAI); every other chat still uses the Retell agent. Turn this on only once the privacy page names OpenAI.',
  ]) assert.ok(off.includes(esc(line)), line);
  for (const line of [
    'When on, every one-to-one chat on Bona’s WhatsApp number joins the Bona inbox (the AI assistant answers it while it is on), except the team’s chats and the never list.',
    'It works only while Bona’s own number is linked and checked.',
    'stays on until you turn it off.',
    'When on, the AI assistant can offer free times from Bona’s viewing calendar and book a viewing in the chats it fully serves, once Google Calendar is set up.',
    'When on, notes about new enquiries, hand-overs and bookings, and the daily summary, reach your WhatsApp from Bona’s number while Sending is on.',
    'but only once the sender address has been checked.',
    'is copied to your Gmail.',
    'When on, every WhatsApp chat the AI assistant answers uses Bona’s AI service (OpenAI).',
    'do not turn this off to stop the assistant: use “Turn the AI assistant off” above.',
  ]) assert.ok(on.includes(esc(line)), line);
  for (const html of [on, off]) {
    const section = html.slice(html.indexOf('<nav class="tabs"'));
    assert.ok(section.length > 1000, 'the switches are there');
    assert.doesNotMatch(section, /Dana|دانة/, 'no client-facing name');
    assert.doesNotMatch(section, /\+?966\s?5\d|@gmail|@example/, 'no number, no address');
  }
});

test('the AI-service banner: "the AI service has not answered" with the time in Riyadh, above the Retell one; none while it is fine', () => {
  const at = Date.UTC(2026, 9, 3, 9, 30);
  const html = teamPage({ me: OWNER, users: [OWNER], brainOut: at, ok: 'setting' });
  const banner = /<div class="err">The AI service has not answered since 2026-10-03 12:30 Riyadh time\. Until it is back, clients get a line saying the team will reply\.<\/div>/;
  assert.match(html, banner);
  assert.ok(html.indexOf('The AI service has not answered') < html.indexOf('<nav class="tabs"'), 'at the top');
  assert.ok(html.indexOf('The AI service has not answered') < html.indexOf('class="ok"'), 'above the flash too');
  assert.doesNotMatch(html, /Retell credit/, 'the Retell banner is its own: only while Retell is out');
  assert.doesNotMatch(html.slice(0, html.indexOf('<nav class="tabs"')), /Dana/, 'nameless');
  for (const fine of [null, undefined, 0, NaN, '1790', 'x']) {
    assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER], brainOut: fine }), /AI service has not answered/, String(fine));
  }
  // Both out: both banners, the AI service first; the Retell one keeps today's Retell wording without the name
  // (the website chat stays on Retell until T28).
  const both = teamPage({ me: OWNER, users: [OWNER], brainOut: at, fundsOut: at });
  assert.match(both, banner);
  assert.match(both, /<div class="err">The AI assistant can’t answer the chats on the Retell agent: Retell credit ran out at 2026-10-03 12:30 Riyadh time\. Top up Retell and it resumes by itself; until then clients get the hand-over line\.<\/div>/);
  assert.ok(both.indexOf('The AI service has not answered') < both.indexOf('Retell credit ran out'));
});

test('fundsBanner keeps its one-argument form for the inbox list: the Retell banner only, byte for byte', () => {
  const at = Date.UTC(2026, 9, 3, 9, 30);
  assert.equal(fundsBanner(at), '<div class="err">Dana can’t answer: Retell credit ran out at 2026-10-03 12:30 Riyadh time. Top up Retell and she resumes by herself; until then clients get the hand-over line.</div>');
  assert.equal(fundsBanner(null), '');
  assert.equal(fundsBanner(null, { brainOut: at }), '<div class="err">The AI service has not answered since 2026-10-03 12:30 Riyadh time. Until it is back, clients get a line saying the team will reply.</div>');
  assert.equal(fundsBanner(null, {}), '');
  assert.equal(fundsBanner(at, { brainOut: at }), '<div class="err">The AI service has not answered since 2026-10-03 12:30 Riyadh time. Until it is back, clients get a line saying the team will reply.</div>' +
    '<div class="err">Dana can’t answer: Retell credit ran out at 2026-10-03 12:30 Riyadh time. Top up Retell and she resumes by herself; until then clients get the hand-over line.</div>', 'without `nameless`, today\'s words');
  // The Team page's form: `nameless` swaps in the nameless Retell banner and changes nothing else.
  assert.equal(fundsBanner(at, { nameless: true }), '<div class="err">The AI assistant can’t answer the chats on the Retell agent: Retell credit ran out at 2026-10-03 12:30 Riyadh time. Top up Retell and it resumes by itself; until then clients get the hand-over line.</div>');
  assert.equal(fundsBanner(null, { nameless: true }), '');
  assert.equal(fundsBanner(null, { brainOut: at, nameless: true }), fundsBanner(null, { brainOut: at }));
});

test('the Ops panel renders an injected ops() result: a placeholder while it is empty, escaped rows otherwise', () => {
  const empty = teamPage({ me: OWNER, users: [OWNER], tab: 'stats' });
  assert.match(empty, /<h2[^>]*>Ops<\/h2>/);
  assert.match(empty, /No counts yet\./);
  assert.match(teamPage({ me: OWNER, users: [OWNER], ops: {}, tab: 'stats' }), /No counts yet\./);
  for (const junk of [null, 'x', 42, ['a']]) assert.match(teamPage({ me: OWNER, users: [OWNER], ops: junk, tab: 'stats' }), /No counts yet\./, String(junk));
  const html = teamPage({ me: OWNER, users: [OWNER], ops: { answers_24h: 12, 'p90 <s>': '41 s', brain: { turns: 3 }, none: null }, tab: 'stats' });
  assert.doesNotMatch(html, /No counts yet/);
  assert.match(html, /<td>answers_24h<\/td><td>12<\/td>/);
  assert.match(html, /<td>p90 &lt;s&gt;<\/td><td>41 s<\/td>/);
  assert.match(html, /<td>brain<\/td><td>turns 3<\/td>/, 'a flat object of counts reads as words (PR-INT)');
  assert.match(html, /<td>none<\/td><td>—<\/td>/);
  assert.equal(opsPanel({}), opsPanel(undefined), 'the stub and nothing at all render the same');
});

test('an ops() value that cannot be shown is a dash, never a thrown page: a cycle, a BigInt, a function', () => {
  const loop = { a: 1 };
  loop.self = loop;
  let html;
  assert.doesNotThrow(() => { html = opsPanel({ loop, big: { n: 10n }, fn: () => 'secret source', plain: 3 }); });
  assert.match(html, /<td>loop<\/td><td>—<\/td>/);
  assert.match(html, /<td>big<\/td><td>—<\/td>/);
  assert.match(html, /<td>fn<\/td><td>—<\/td>/);
  assert.doesNotMatch(html, /secret source/, 'a function is never printed as its source');
  assert.match(html, /<td>plain<\/td><td>3<\/td>/);
  assert.doesNotThrow(() => teamPage({ me: OWNER, users: [OWNER], ops: { loop } }));
});

test('an ops() result that throws while it is read is still no thrown page: a getter is a dash, a proxy that cannot list its keys is the placeholder', () => {
  let html;
  const getter = { get count() { throw new Error('unavailable 966500000000'); }, plain: 3 };
  assert.doesNotThrow(() => { html = opsPanel(getter); });
  assert.match(html, /<td>count<\/td><td>—<\/td>/);
  assert.match(html, /<td>plain<\/td><td>3<\/td>/);
  assert.doesNotMatch(html, /unavailable|966500000000/);
  const proxy = new Proxy({}, { ownKeys() { throw new Error('no keys'); } });
  assert.doesNotThrow(() => { html = opsPanel(proxy); });
  assert.match(html, /No counts yet\./);
  assert.doesNotThrow(() => teamPage({ me: OWNER, users: [OWNER], ops: getter }));
  // A nested value whose toJSON throws is a dash too.
  assert.match(opsPanel({ odd: { toJSON() { throw new Error('no'); } } }), /<td>odd<\/td><td>—<\/td>/);
});

/* ---------------- PR-INT (PLAN T14): the labels T12's holds and missed hand-overs need on T08's pages ---------------- */

test('T14 the thread names the T12 holds in words: cap_day, owed_handover and owed_closing', () => {
  const NOW = Date.UTC(2026, 11, 3, 9, 0);
  const lead = {
    lead_id: 'LEAD-20261203-hold0001', name: 'Example', phone_e164: '966500000051', wa_jid: '966500000051@s.whatsapp.net', stage: 'new',
    match_method: 'own_number', inbox_state: 'in', inbox_since: NOW - 86_400_000, handler_user_id: null, needs_human: 0, last_msg_ts: NOW - 60_000,
    created: NOW - 86_400_000, stage_ts: NOW - 86_400_000, channel: 'whatsapp',
  };
  const EXAMPLE_OWNER = { user_id: 'USR-example', name: 'Owner Example', role: 'owner', phone_e164: '966500000008', active: 1, last_login: null };
  const page = (reason) => threadPage({
    me: EXAMPLE_OWNER, lead: { ...lead, dana_hold_reason: reason, dana_hold_until: NOW + 3_600_000 }, messages: [], gaps: [], outbox: [], users: [EXAMPLE_OWNER],
    sendId: 'SND-abcdefghijklmnop', seenTs: NOW, seenRev: 1, sendingEnabled: true, canReply: true, repliesEnabled: true, now: NOW,
    danaEnabled: true, danaConfigured: true,
  });
  const want = {
    cap_day: /The AI is paused in this chat \(it reached the day’s message limit\) until /,
    owed_handover: /The AI is paused in this chat \(its hand-over message to the client is waiting to go\) until /,
    owed_closing: /The AI is paused in this chat \(its closing message to the client is waiting to go\) until /,
  };
  for (const [reason, re] of Object.entries(want)) {
    const html = page(reason);
    assert.match(html, re, reason);
    const line = /The AI is paused in this chat[^<]*/.exec(html)[0];
    assert.doesNotMatch(line, /Dana|دانة/, `${reason}: nameless`);
  }
  // The earlier labels are unchanged.
  assert.match(page('brain_out'), /\(the AI service was down\)/);
});

test('T14 a task card never prints the missed hand-over\'s internal keys (missed_rid, missed_at); the rest of its details still show', () => {
  const task = {
    task_id: 'TSK-1', lead_id: 'LEAD-20261203-miss0001', kind: 'handoff', status: 'open', reason: 'Missed while the AI was off', due_ts: null,
    telegram_status: null, details: { missed_rid: 4242, missed_at: 1_796_000_000_000, budget: '2 million', area: 'Al Shati' },
  };
  const html = leadTasksPanel(task.lead_id, [task], true, []);
  assert.doesNotMatch(html, /missed_rid|missed_at|4242|1796000000000/);
  assert.match(html, /<dt>Budget<\/dt><dd dir="auto">2 million<\/dd>/);
  assert.match(html, /<dt>Preferred area<\/dt><dd dir="auto">Al Shati<\/dd>/);
});

test('T14 the Ops panel shows grouped counts as rows of their own, owner copy only: the latency, answers, skips and the AI rows', () => {
  const html = opsPanel({
    'AI answer time, typical / slowest 1 in 10 (24 h)': '12 s / 31 s',
    'Answers (24 h)': 3,
    'Skips (24 h)': { human_recent: 2, hold: 1 },
    'AI turns by model (24 h)': { 'gpt-test': 3 },
    'AI $ today / month': '$0.12 / $3.40',
  });
  assert.match(html, /<td>AI answer time, typical \/ slowest 1 in 10 \(24 h\)<\/td><td>12 s \/ 31 s<\/td>/);
  assert.match(html, /<td>Skips \(24 h\)<\/td><td>human_recent 2 · hold 1<\/td>/, 'a flat object of counts reads as words, not JSON');
  assert.match(html, /<td>AI turns by model \(24 h\)<\/td><td>gpt-test 3<\/td>/);
  assert.match(opsPanel({ 'Skips (24 h)': {} }), /<td>Skips \(24 h\)<\/td><td>none<\/td>/);
});

test('each switch says who last changed it; the AI assistant says when the system turned it off', () => {
  // 15:02 UTC is 18:02 in Riyadh.
  const at = Date.UTC(2026, 11, 11, 15, 2);
  const html = teamPage({ me: OWNER, users: [OWNER], who: {
    dana_enabled: { by: 'system', name: null, at },
    web_chat_enabled: { by: 'stop-all', name: 'Abdulaziz', at },
    own_inbox: { by: 'person', name: 'Sara', at },
    sending_enabled: { by: 'person', name: null, at },
    reach_enabled: { by: 'unknown', name: null, at },
    inbox_replies: { by: 'person', name: 'Sara <b>', at },
  } });
  // The breaker (lib/dana-wa.mjs afterFailure) trips on WhatsApp send failures, never on AI errors.
  assert.match(html, /The system turned the AI assistant off after 3 of its WhatsApp messages failed within 30 minutes, 2026-12-11 18:02 Riyadh time\. Turn it on again once WhatsApp works\./);
  assert.doesNotMatch(html, /AI errors|Check the AI service/);
  assert.match(html, /Turned off by Stop everything \(Abdulaziz\), 2026-12-11 18:02 Riyadh time\./);
  assert.match(html, /Last changed by Sara, 2026-12-11 18:02 Riyadh time\./);
  assert.match(html, /Last changed by a former team member, 2026-12-11 18:02 Riyadh time\./);
  assert.match(html, /Last changed 2026-12-11 18:02 Riyadh time\./);
  assert.match(html, /Last changed by Sara &lt;b&gt;, /, 'escaped');
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER] }), /Last changed|Stop everything \(/);
  assert.equal(whoLine({ by: 'system', name: null, at }, 'reach_enabled'), ' Last changed by the system, 2026-12-11 18:02 Riyadh time.');
  assert.equal(whoLine({ by: 'person', name: 'Sara', at: 0 }, 'own_inbox'), '', 'no time, no line');
  assert.equal(whoLine(null, 'own_inbox'), '');
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER], who: 'junk' }), /Last changed/, 'a who that is not an object draws no line');
});

test('warnings name a switch that is on but cannot act', () => {
  const w = (s) => controlWarnings(s);
  assert.deepEqual(w({ sending: true, notes: true, dana: true, reach: true, summary: false, ownInbox: true, ownerAsClient: false, telegramOn: false, telegramReady: false }), []);
  assert.deepEqual(w(), [], 'nothing on: nothing to warn about');
  assert.match(w({ sending: false, dana: true }).join(' '), /Sending is off/);
  assert.deepEqual(w({ sending: false, dana: true, notes: true }), ['Sending is off, so nothing goes out from Bona’s WhatsApp: AI replies and your notes wait.']);
  // Reach does not wait: its next due send pauses it (lib/reach/send.mjs), and it stays off until the owner turns it on.
  assert.deepEqual(w({ sending: false, reach: true, notes: true, dana: true }), [
    'Sending is off, so nothing goes out from Bona’s WhatsApp: AI replies and your notes wait.',
    'Bona Reach is on but Sending is off: Reach turns itself off at its next send. Turn Sending on first, or turn Reach on again afterwards.',
  ]);
  assert.deepEqual(w({ sending: true, reach: true, notes: true, dana: false }), [
    'Bona Reach is on but the AI assistant is off: Reach turns itself off at its next send. Turn the assistant on first, or turn Reach on again afterwards.',
  ]);
  assert.doesNotMatch(w({ sending: false, reach: true, notes: true, dana: false }).join(' '), /Reach messages|wait until|sends nothing until/);
  assert.match(w({ sending: true, reach: true, notes: false, dana: true }).join(' '), /Bona Reach is on but Notes is off/);
  assert.match(w({ sending: true, reach: true, notes: true, dana: false }).join(' '), /Bona Reach is on but the AI assistant is off/);
  assert.match(w({ sending: true, telegramOn: true, telegramReady: false }).join(' '), /Telegram hand-off is on but not set up/);
  assert.deepEqual(w({ sending: true, telegramOn: true, telegramReady: true }), []);
  assert.match(w({ sending: true, notes: true, summary: true, ownInbox: false, ownerAsClient: false }).join(' '), /daily summary is on but runs only while/);
  assert.deepEqual(w({ sending: true, notes: true, summary: true, ownInbox: false, ownerAsClient: true }), []);
  const html = teamPage({ me: OWNER, users: [OWNER], warnings: ['X <b>'] });
  assert.match(html, /Check these/);
  assert.match(html, /X &lt;b&gt;/);
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER] }), /Check these/, 'no warnings: no box');
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER], warnings: 'junk' }), /Check these/);
});

test('Stop everything: every key it turns off has a name, the confirm page lists only what is on and says what it leaves', () => {
  for (const k of STOP_ALL_KEYS) assert.equal(typeof STOP_ALL_LABELS[k], 'string', `${k} has a name`);
  assert.deepEqual(Object.keys(STOP_ALL_LABELS).sort(), [...STOP_ALL_KEYS].sort(), 'and nothing else has one');
  const html = stopAllPage({ me: OWNER, on: ['dana_enabled', 'web_chat_enabled'] });
  assert.deepEqual([...html.matchAll(/<h1>([\s\S]*?)<\/h1>/g)].map((m) => m[1]), ['Stop everything?'], 'one title, the bar\'s');
  assert.match(html, /<li>The AI assistant on WhatsApp, chats under test included<\/li><li>Website AI chat<\/li>/);
  assert.doesNotMatch(html, /Bona Reach|Viewing bookings/, 'a switch already off is not listed');
  assert.match(html, /action="\/v1\/admin\/stop-all"/);
  assert.match(html, /name="_dash" value="1"/);
  assert.match(html, /name="confirm" value="stop"/);
  assert.match(html, /href="\/dashboard\/team\/switches">Cancel</);
  assert.match(html, /Not changed: website forms \(leads are still saved\), Sending, notes to your WhatsApp/);
  assert.match(html, /jobs on your PC/);
  assert.doesNotMatch(html, /keeps answering|Stop the Dana test here/, 'chats under test do not keep going');
  // The assistant off by hand still answers the chats under test: Stop everything stops them, and says so.
  assert.match(stopAllPage({ me: OWNER, on: ['web_chat_enabled'], tests: 2 }), /<li>Website AI chat<\/li><li>The AI assistant on the 2 chats under test<\/li>/);
  assert.match(stopAllPage({ me: OWNER, on: [], tests: 1 }), /This turns off at once:<\/p><ul><li>The AI assistant on the 1 chat under test<\/li><\/ul>/);
  assert.doesNotMatch(stopAllPage({ me: OWNER, on: ['dana_enabled'], tests: 2 }), /on the 2 chats/, 'the assistant item already says it');
  assert.match(stopAllPage({ me: OWNER, on: [] }), /Nothing on its list is on right now/);
  // Already off: named, and the page says Stop everything still locks the assistant (chats under test stay silent).
  const byHand = stopAllPage({ me: OWNER, on: [], off: ['dana_enabled', 'reach_enabled'] });
  assert.match(byHand, /Already off: The AI assistant on WhatsApp, chats under test included, Bona Reach\./);
  assert.match(byHand, /Stop everything still locks the AI assistant, so chats under test stay silent/);
  assert.doesNotMatch(stopAllPage({ me: OWNER, on: [], off: ['reach_enabled'] }), /still locks the AI assistant/, 'only when the assistant is among them');
  assert.doesNotMatch(stopAllPage({ me: OWNER, on: [] }), /Already off:/);
  assert.match(stopAllPage({ me: OWNER, on: ['<b>'] }), /<li>&lt;b&gt;<\/li>/, 'an unknown key is escaped');
  assert.match(TEAM_OK.stopped, /Every switch on the Stop everything list is off, and the AI assistant answers no chat, chats under test included\./);
  assert.doesNotMatch(TEAM_OK.stopped, /chats under test (and|are not)/);
  const team = teamPage({ me: OWNER, users: [OWNER] });
  assert.match(team, /<a href="\/dashboard\/team\/stop-all"[^>]*>Stop everything<\/a>/);
  assert.match(teamPage({ me: OWNER, users: [OWNER], ok: 'stopped' }), /Every switch on the Stop everything list is off/);
});

test('the AI spend limits: the stop in force, the server ceiling and the spend, one form each to the owner-only route', () => {
  const limits = { dayStop: 5, monthStop: 300, dayCeiling: 20, monthCeiling: 300, daySet: 5, monthSet: null, spentToday: 0.5, spentMonth: 12.345 };
  const html = teamPage({ me: OWNER, users: [OWNER], limits, tab: 'money' });
  assert.match(html, /<h2[^>]*>AI spend limits<\/h2>/);
  assert.match(html, /stops at \$5;/);
  assert.match(html, /stops at \$300 \(the server’s ceiling\)/);
  assert.match(html, /Per day: stops at \$5; the server’s ceiling is \$20\. Spent today: \$0\.50\./);
  assert.match(html, /Per month: stops at \$300 \(the server’s ceiling\)\. Spent this month: \$12\.35\./);
  assert.match(html, /<form method="post" action="\/v1\/admin\/limits"[^>]*>\s*<input type="hidden" name="_dash" value="1">/);
  assert.match(html, /name="brain_day_stop_usd" inputmode="numeric" maxlength="6" dir="ltr" value="5" placeholder="20"/);
  assert.match(html, /name="brain_month_stop_usd" inputmode="numeric" maxlength="6" dir="ltr" value="" placeholder="300"/);
  assert.match(html, /0 stops the AI now\./);
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER], limits }), /AI spend limits/, 'on the Money tab only');
  // A saved value above a lowered ceiling, a fractional env ceiling, and spend that cannot be read.
  const odd = teamPage({ me: OWNER, users: [OWNER], tab: 'money', limits: { dayStop: 2.5, monthStop: 50, dayCeiling: 2.5, monthCeiling: 50, daySet: 3, monthSet: 900, spentToday: null, spentMonth: undefined } });
  assert.match(odd, /Per day: stops at \$2\.50 \(the server’s ceiling; your \$3 is above it\)\. Spent today: not known\./);
  assert.match(odd, /Per month: stops at \$50 \(the server’s ceiling; your \$900 is above it\)\. Spent this month: not known\./);
  // No limits (routes built without them): no section, nothing else changes.
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER], tab: 'money' }), /AI spend limits|\/v1\/admin\/limits/);
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER], limits: 'x', tab: 'money' }), /AI spend limits/);
  assert.equal(TEAM_OK.limit, 'Limit saved. It applies from the next AI answer.');
});

test('Part D fix round 1: the AI spend limits say what they cover, that the website chat on Retell is not covered, and when they are checked', () => {
  const base = { dayStop: 20, monthStop: 300, dayCeiling: 20, monthCeiling: 300, daySet: null, monthSet: null, spentToday: 1, spentMonth: 2 };
  const onBrain = teamPage({ me: OWNER, users: [OWNER], limits: { ...base, webChatBrain: true }, tab: 'money' });
  assert.match(onBrain, /These limits cover the Bona AI: WhatsApp answers, Bona Reach, email sorting, and the website chat when it runs on the AI\./);
  assert.match(onBrain, /the website chat asks visitors to write on WhatsApp\. The website chat stops at half of each limit, so WhatsApp keeps the rest\./);
  assert.doesNotMatch(onBrain, /runs on Retell/);
  assert.match(onBrain, /The limit is checked before every AI request: one that could pass the limit is not sent, so the AI stops a little before it\./);
  for (const flag of [false, undefined, 'yes']) {
    const onRetell = teamPage({ me: OWNER, users: [OWNER], limits: { ...base, webChatBrain: flag }, tab: 'money' });
    assert.match(onRetell, /The website chat runs on Retell now; this limit does not cover it\./, String(flag));
    assert.doesNotMatch(onRetell, /website chat asks visitors|stops at half of each limit/, String(flag));
  }
});

/* ---------------- Team page v2: four tabs (2026-12-13 spec §1.1) ---------------- */

const strip = (html) => /<nav class="tabs" aria-label="Team">([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '';

test('Team v2 tabs: the strip names the four tabs, marks the current one, and the page holds only that tab\'s sections', () => {
  const full = { me: OWNER, users: [OWNER, STAFF], never: [{ phone_e164: '966511111111', note: 'cousin' }], ops: { 'Answers (24 h)': 3 },
    limits: { dayStop: 5, monthStop: 300, dayCeiling: 20, monthCeiling: 300, daySet: 5, monthSet: null, spentToday: 0.5, spentMonth: 1 } };
  const want = {
    people: [/<h2[^>]*>People<\/h2>/, /<b>Add a person<\/b>/, /<h2[^>]*>Never a client<\/h2>/, /cousin/],
    switches: [/Website AI chat/, /name="daily_summary"/],
    money: [/<h2[^>]*>AI spend limits<\/h2>/, /action="\/v1\/admin\/limits"/],
    stats: [/<h2[^>]*>Ops<\/h2>/, /<td>Answers \(24 h\)<\/td><td>3<\/td>/],
  };
  for (const tab of Object.keys(want)) {
    const html = teamPage({ ...full, tab });
    const s = strip(html);
    // Sign-ins, the fifth, since the 2026-12-13 easy-staff-sign-in design §9.
    assert.equal(s, [['people', 'People'], ['switches', 'Switches'], ['money', 'Money'], ['stats', 'Stats'], ['signins', 'Sign-ins']].map(([t, label]) =>
      `<a href="/dashboard/team/${t}"${t === tab ? ' aria-current="page"' : ''}>${label}</a>`).join(''), tab);
    for (const re of want[tab]) assert.match(html, re, `${tab}: ${re}`);
    for (const other of Object.keys(want).filter((t) => t !== tab)) {
      for (const re of want[other]) assert.doesNotMatch(html, re, `${tab} must not hold ${other}: ${re}`);
    }
    assert.match(html, /<a href="\/dashboard\/team\/stop-all"[^>]*>Stop everything<\/a>/, `${tab}: Stop everything`);
    assert.equal((html.match(/<h1>/g) ?? []).length, 1, `${tab}: one title, the bar's`);
    assert.match(html, /<div class="bar"><div><h1>Team<\/h1>/);
  }
  assert.equal(teamPage(full), teamPage({ ...full, tab: 'switches' }), 'the default tab is Switches');
  for (const junk of ['nope', '', null, 'constructor', '__proto__', 7]) {
    assert.match(strip(teamPage({ ...full, tab: junk })), /<a href="\/dashboard\/team\/switches" aria-current="page">/, String(junk));
  }
});

test('Team v2 tabs: the "Check these" count rides on the Switches link of every tab; the box shows only on Switches', () => {
  const warnings = ['Bona Reach is on but Notes is off', 'X <b>'];
  for (const tab of ['people', 'switches', 'money', 'stats']) {
    const html = teamPage({ me: OWNER, users: [OWNER], warnings, tab });
    assert.match(strip(html), /<a href="\/dashboard\/team\/switches"[^>]*>Switches <span class="c">2<\/span><\/a>/, tab);
    if (tab === 'switches') assert.match(html, /<b>Check these<\/b><ul><li>Bona Reach is on but Notes is off<\/li><li>X &lt;b&gt;<\/li><\/ul>/);
    else assert.doesNotMatch(html, /Check these/, tab);
  }
  assert.doesNotMatch(strip(teamPage({ me: OWNER, users: [OWNER] })), /class="c"/, 'no lines: no count');
});

test('Team v2 tabs: banners and the flash show on every tab, above the tab strip', () => {
  const at = Date.UTC(2026, 9, 3, 9, 30);
  for (const tab of ['people', 'switches', 'money', 'stats']) {
    const html = teamPage({ me: OWNER, users: [OWNER], tab, fundsOut: at, brainOut: at, ok: 'limit' });
    const top = html.indexOf('<nav class="tabs"');
    for (const s of ['The AI service has not answered', 'Retell credit ran out', '<div class="ok">Limit saved.']) {
      assert.ok(html.indexOf(s) > -1 && html.indexOf(s) < top, `${tab}: ${s} above the tabs`);
    }
  }
});

test('Team v2 tabs: the page styles the tab strip (no script, no inline handler)', () => {
  const html = teamPage({ me: OWNER, users: [OWNER], warnings: ['x'] });
  assert.match(html, /\.tabs\{[^}]*overflow-x:auto/);
  assert.match(html, /\.tabs a\[aria-current="page"\]\{/);
  assert.match(html, /\.tabs \.c\{[^}]*background:var\(--red\)/);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
  assert.doesNotMatch(html.split('<script src="/dashboard/app.js" defer></script>').join(''), /<script/i);
});

/* ---------------- Team page v2: one row per switch, groups, toggles (2026-12-13 spec §1.2-§1.4) ---------------- */

const GROUP_ORDER = [
  ['WhatsApp', ['sending_enabled', 'dana_enabled', 'inbox_replies', 'inbox_attach', 'inbox_picker', 'bot_brochure_ask', 'own_inbox', 'owner_as_client', 'calendar_booking', 'owner_notes', 'dana_brain']],
  ['Website and ads', ['web_chat_enabled', 'ad_data_enabled']],
  ['Bona Reach', ['reach_enabled']],
  ['Back office', ['telegram_handoff', 'daily_summary']],
  ['Claude app', ['mcp_writes', 'mcp_sends']],
  ['On your PC', ['post_instagram', 'post_facebook', 'post_tiktok', 'post_linkedin', 'intake_enabled', 'cold_email_enabled', 'call_alert', 'phone_dial']],
  ['Email (not built yet)', ['email_replies', 'owner_mail_copy']],
];
const ALL_KEYS = GROUP_ORDER.flatMap(([, keys]) => keys);
const BIG_KEYS = ['dana_enabled', 'sending_enabled', 'reach_enabled', 'web_chat_enabled'];
/** The page props that put every switch in one state (`on` is passed through as is, so 'yes' tests fail-closed). */
const allState = (on) => ({
  sendingEnabled: on, repliesEnabled: on, danaEnabled: on, reachEnabled: on, danaConfigured: true, telegramReady: true,
  switches: Object.fromEntries([...GO_LIVE_SWITCHES, ...PC_SWITCHES, ...MCP_SWITCHES, ...INBOX_FILE_SWITCHES].map((k) => [k, on])), controls: Object.fromEntries(CONTROL_SWITCHES.map((k) => [k, on])),
});
/** One switch as drawn: the whole block, the visible row, and its "more". */
function sw(html, key) {
  const all = [...html.matchAll(new RegExp(`<div class="swr" id="sw-${key}">([\\s\\S]*?)</details></div>`, 'g'))];
  assert.equal(all.length, 1, `${key}: exactly one row`);
  const block = all[0][1];
  const cut = block.indexOf('<details class="swm">');
  assert.ok(cut > 0, `${key}: a "more" under the row`);
  return { block, row: block.slice(0, cut), more: block.slice(cut) };
}
/** The visible one-line text of a row. */
const lineOf = (row) => /<span class="sub">([^<]*)<\/span>/.exec(row)?.[1] ?? '';

test('Team v2 switches: one row per switch, 28 in all, a role="switch" toggle whose aria-checked is the state, and a "more" under it', () => {
  assert.deepEqual([...SWITCH_ROWS.map((r) => r.key)].sort(), ['sending_enabled', 'inbox_replies', 'dana_enabled', 'reach_enabled', ...GO_LIVE_SWITCHES, ...CONTROL_SWITCHES, ...PC_ROWS_SHOWN, ...MCP_SWITCHES, ...INBOX_FILE_SWITCHES].sort(),
    'exactly the switches the settings route accepts');
  for (const on of [true, false]) {
    const html = teamPage({ me: OWNER, users: [OWNER], ...allState(on) });
    assert.equal((html.match(/<div class="swr" /g) ?? []).length, 28);
    for (const key of ALL_KEYS) {
      const { row, more } = sw(html, key);
      assert.equal((row.match(/role="switch"/g) ?? []).length, 1, key);
      assert.match(row, new RegExp(`role="switch" aria-checked="${on}"`), `${key} reads ${on}`);
      assert.match(more, /^<details class="swm"><summary>more<\/summary>/, key);
    }
  }
  // Fails closed like the settings themselves: only a real `true` is on.
  const fuzzy = teamPage({ me: OWNER, users: [OWNER], ...allState('yes') });
  for (const key of ALL_KEYS) assert.match(sw(fuzzy, key).row, /aria-checked="false"/, key);
  // Each state on its own: only that row reads on.
  const one = teamPage({ me: OWNER, users: [OWNER], ...allState(false), controls: { ad_data_enabled: true } });
  assert.deepEqual(ALL_KEYS.filter((k) => /aria-checked="true"/.test(sw(one, k).row)), ['ad_data_enabled']);
});

test('Team v2 switches: no "Saved: on." and no bare "On." / "Off." sentence on the Switches tab: the toggle is the state', () => {
  for (const on of [true, false]) {
    for (const extra of [{}, { danaStopped: true, danaTests: 2 }, { reachPaused: true }, { danaConfigured: false, telegramReady: false }]) {
      const html = teamPage({ me: OWNER, users: [OWNER], ...allState(on), ...extra });
      assert.doesNotMatch(html, /Saved: (?:on|off)\./);
      assert.doesNotMatch(html, /(?:>|\. )(?:On|Off)\. /, `on=${on} ${JSON.stringify(extra)}`);
    }
  }
});

test('Team v2 switches: the groups in order, each switch under its own group', () => {
  const html = teamPage({ me: OWNER, users: [OWNER] });
  const heads = [...html.matchAll(/<h2 class="swg">([^<]*)<\/h2>/g)].map((m) => m[1]);
  assert.deepEqual(heads, GROUP_ORDER.map(([g]) => g));
  assert.deepEqual([...html.matchAll(/<div class="swr" id="sw-([a-z_]+)">/g)].map((m) => m[1]), ALL_KEYS, 'every row in its group, in order');
  for (const [i, [group, keys]] of GROUP_ORDER.entries()) {
    const from = html.indexOf(`<h2 class="swg">${group}</h2>`);
    const to = i + 1 < GROUP_ORDER.length ? html.indexOf(`<h2 class="swg">${GROUP_ORDER[i + 1][0]}</h2>`) : html.length;
    for (const key of keys) {
      const at = html.indexOf(`id="sw-${key}"`);
      assert.ok(at > from && at < to, `${key} under ${group}`);
    }
  }
  // The email rows say they are not built yet, and their toggles still work.
  for (const key of ['email_replies', 'owner_mail_copy']) {
    const { row, more } = sw(html, key);
    assert.match(row, /<span class="tag warn">not built yet<\/span>/, key);
    assert.match(more, /Email is being built; this switch does nothing yet\./, key);
    assert.match(row, new RegExp(`<input type="hidden" name="${key}" value="1">`), key);
  }
});

test('Team v2 switches: a small switch is a form that posts the same fields as before; a big one is a link to its confirm page', () => {
  for (const on of [true, false]) {
    const html = teamPage({ me: OWNER, users: [OWNER], ...allState(on) });
    for (const def of SWITCH_ROWS) {
      const { row } = sw(html, def.key);
      const to = on ? '0' : '1';
      const label = `${on ? 'Turn off' : 'Turn on'} ${def.title.replace(/^The /, 'the ')}`;
      assert.match(row, new RegExp(`<b>${def.title.replace(/[()]/g, '\\$&')}</b>`), `${def.key}: the visible label is the name`);
      if (BIG_KEYS.includes(def.key)) {
        assert.equal(def.big, true, def.key);
        assert.ok(row.includes(`<a class="tgl" role="switch" aria-checked="${on}" aria-label="${esc(label)}" href="/dashboard/team/confirm?key=${def.key}&amp;to=${to}">`), def.key);
        assert.doesNotMatch(html, new RegExp(`name="${def.key}"`), `${def.key}: no form on the Switches tab`);
      } else {
        assert.notEqual(def.big, true, def.key);
        assert.ok(row.includes(`<form method="post" action="/v1/admin/settings" class="swf"><input type="hidden" name="_dash" value="1"><input type="hidden" name="${def.key}" value="${to}"><button type="submit" class="tgl" role="switch" aria-checked="${on}" aria-label="${esc(label)}">`), def.key);
        assert.equal((html.match(new RegExp(`name="${def.key}"`, 'g')) ?? []).length, 1, `${def.key}: one form`);
      }
    }
  }
  assert.deepEqual([...BIG_SWITCHES].sort(), [...BIG_KEYS].sort());
  assert.ok(Object.isFrozen(BIG_SWITCHES));
});

test('Team v2 switches: every one-line text is short, plain and says what happens now; the long text moved verbatim into "more"', () => {
  for (const def of SWITCH_ROWS) {
    for (const k of ['on', 'off']) {
      assert.equal(typeof def[k], 'string', `${def.key}.${k}`);
      assert.ok(def[k].length > 10 && def[k].length <= 72, `${def.key}.${k}: ${def[k].length} chars`);
      assert.doesNotMatch(def[k], /^(?:On|Off|Saved)\b/, `${def.key}.${k}`);
    }
  }
  const on = teamPage({ me: OWNER, users: [OWNER], ...allState(true) });
  const off = teamPage({ me: OWNER, users: [OWNER], ...allState(false) });
  // Today's long texts, now under "more".
  assert.ok(sw(on, 'sending_enabled').more.includes(esc("The dashboard may send login codes to your team (and, later, replies to clients) from Bona's WhatsApp number.")));
  assert.ok(sw(off, 'sending_enabled').more.includes(esc("Nothing is sent from Bona's WhatsApp number except your own login code.")));
  assert.match(sw(on, 'inbox_replies').more, /Everyone on the team can answer Bona inbox chats from the dashboard/);
  assert.match(sw(off, 'inbox_replies').more, /Nobody can send a client a message from the dashboard yet/);
  assert.match(sw(on, 'dana_enabled').more, /The AI assistant answers Bona inbox chats when nobody on the team has replied for 24 hours\. It says it is an AI assistant, quotes only published prices, and hands the chat to the team when a client asks for a person\./);
  assert.match(sw(off, 'dana_enabled').more, /The AI assistant answers nobody on WhatsApp\. To try it on one chat first, open that chat and use its “test on this chat” button\./);
  assert.match(sw(on, 'reach_enabled').more, /Saturday to Thursday from 08:30 \(at once if you turn it on later, until 17:00\), a list of up to 10 old TK leads/);
  assert.match(sw(on, 'reach_enabled').more, /#dana reach skip 3 7/);
  assert.match(sw(off, 'reach_enabled').more, /No daily list is planned and no old TK lead is written to\./);
  for (const html of [on, off]) assert.match(sw(html, 'reach_enabled').more, /A dry run \(#dana reach dry\) reads leads’ needs with the AI, so it costs a little even while Reach is off\./);
  assert.ok(sw(on, 'ad_data_enabled').more.includes(esc('The server tells the ad platforms set up on it, such as Meta, Google Analytics and TikTok, about leads, WhatsApp clicks and how leads progress, only for visitors whose cookie choice allows it, so the ads learn what works.')));
  assert.match(sw(off, 'web_chat_enabled').more, /The website chat answers nobody: a visitor who opens it is asked to write on WhatsApp\. No AI cost\./);
  assert.match(sw(on, 'daily_summary').more, /Each morning at 08:00 a summary of new enquiries/);
  assert.match(sw(off, 'telegram_handoff').more, /Hand-offs reach you on WhatsApp only\./);
  // The visible line is the one-line text of the state.
  for (const def of SWITCH_ROWS) {
    if (['dana_enabled', 'telegram_handoff'].includes(def.key)) continue;
    assert.equal(lineOf(sw(on, def.key).row), esc(def.on), `${def.key} on`);
    assert.equal(lineOf(sw(off, def.key).row), esc(def.off), `${def.key} off`);
  }
  // "AI service for every WhatsApp chat": the owner's words, one line each way.
  assert.equal(lineOf(sw(on, 'dana_brain').row), 'Every chat uses Bona’s AI service (OpenAI).');
  assert.equal(lineOf(sw(off, 'dana_brain').row), 'Some chats still use the old Retell agent.');
});

test('Team v2 switches: the special states stay visible in the one line', () => {
  const base = { me: OWNER, users: [OWNER], ...allState(false) };
  // Stopped by Stop everything: one form back to "test chats only" (the assistant stays off, posted as a person).
  const back = sw(teamPage({ ...base, danaStopped: true, danaSeen: '1765000000000' }), 'dana_enabled').row;
  assert.match(back, /<form method="post" action="\/v1\/admin\/settings"[^>]*><input type="hidden" name="_dash" value="1"><input type="hidden" name="dana_enabled" value="0"><input type="hidden" name="dana_seen" value="1765000000000"><button type="submit">Back to test chats only<\/button><\/form>/);
  for (const state of [{}, { danaEnabled: true, danaStopped: true }]) assert.doesNotMatch(sw(teamPage({ ...base, ...state }), 'dana_enabled').row, /Back to test chats only/);
  assert.match(lineOf(sw(teamPage({ ...base, danaStopped: true, danaTests: 2 }), 'dana_enabled').row), /stopped by Stop everything/);
  assert.match(sw(teamPage({ ...base, danaStopped: true, danaTests: 2 }), 'dana_enabled').more, /The AI assistant answers nobody on WhatsApp, chats under test included, until you turn it on here\./);
  const tests = teamPage({ ...base, danaTests: 2 });
  assert.match(lineOf(sw(tests, 'dana_enabled').row), /2 chats under test/);
  assert.match(sw(tests, 'dana_enabled').more, /The AI assistant answers nobody on WhatsApp, except 2 chats under test\. To try it/);
  assert.match(lineOf(sw(teamPage({ ...base, danaTests: 1 }), 'dana_enabled').row), /1 chat under test/);
  assert.match(sw(teamPage({ ...base, danaTests: 1 }), 'dana_enabled').more, /except 1 chat under test\./);
  assert.doesNotMatch(lineOf(sw(teamPage({ ...base, danaStopped: true, danaTests: 2 }), 'dana_enabled').row), /2 chats under test/, 'a stop holds the tests too');
  for (const danaEnabled of [true, false]) {
    const bare = teamPage({ ...base, danaEnabled, danaConfigured: false });
    assert.match(lineOf(sw(bare, 'dana_enabled').row), /^Not set up for WhatsApp yet/);
    assert.match(sw(bare, 'dana_enabled').more, /The AI assistant is not set up for WhatsApp yet, so nothing would be sent either way\./);
  }
  assert.match(lineOf(sw(teamPage({ ...base, danaEnabled: true, danaStopped: true }), 'dana_enabled').row), /^Answers Bona inbox chats/, 'on wins over a stale stop');
  const paused = teamPage({ ...base, reachPaused: true });
  assert.match(lineOf(sw(paused, 'reach_enabled').row), /^Paused by the system/);
  assert.match(sw(paused, 'reach_enabled').more, /Paused by the system for safety \(a WhatsApp alert says why\)\./);
  assert.match(sw(paused, 'reach_enabled').row, /aria-checked="false"/);
  assert.doesNotMatch(teamPage({ ...base, reachEnabled: true, reachPaused: true }), /Paused by the system/, 'on wins over a stale pause');
  assert.doesNotMatch(teamPage({ ...base, reachPaused: 'yes' }), /Paused by the system/, 'only a real true is a pause');
  const tg = teamPage({ ...base, controls: { telegram_handoff: true }, telegramReady: false });
  assert.match(lineOf(sw(tg, 'telegram_handoff').row), /not set up on the server/);
  assert.match(sw(tg, 'telegram_handoff').more, /It is not set up on the server yet, so nothing is sent either way\./);
  assert.match(sw(teamPage({ ...base, telegramReady: false }), 'telegram_handoff').more, /not set up on the server yet/);
  assert.doesNotMatch(teamPage({ ...base, controls: { telegram_handoff: true }, telegramReady: true }), /not set up on the server/);
});

test('Team v2 switches: the who-line sits in "more", never in the row, and is escaped', () => {
  const at = Date.UTC(2026, 11, 11, 15, 2);
  const html = teamPage({ me: OWNER, users: [OWNER], who: {
    own_inbox: { by: 'person', name: 'Sara <b>', at }, dana_enabled: { by: 'system', name: null, at }, web_chat_enabled: { by: 'stop-all', name: 'Abdulaziz', at },
  } });
  const own = sw(html, 'own_inbox');
  assert.match(own.more, /Last changed by Sara &lt;b&gt;, 2026-12-11 18:02 Riyadh time\./);
  assert.doesNotMatch(own.row, /Last changed/);
  assert.match(sw(html, 'dana_enabled').more, /The system turned the AI assistant off after 3 of its WhatsApp messages failed/);
  assert.match(sw(html, 'web_chat_enabled').more, /Turned off by Stop everything \(Abdulaziz\)/);
  assert.doesNotMatch(html, /Sara <b>/);
});

test('Team v2 switches: the AI assistant row is nameless and true on either engine; no Dana, no provider, no viewing promise', () => {
  for (const danaEnabled of [true, false]) {
    for (const danaConfigured of [true, false]) {
      for (const extra of [{}, { danaStopped: true }, { danaTests: 1 }]) {
        const { block } = sw(teamPage({ me: OWNER, users: [OWNER], danaEnabled, danaConfigured, ...extra }), 'dana_enabled');
        assert.doesNotMatch(block, /Dana|دانة|\b[Ss]he\b|\b[Hh]er\b/);
        assert.doesNotMatch(block, /Retell|OpenAI|provision/i);
        assert.doesNotMatch(block, /viewing/i);
      }
    }
  }
  const out = Date.UTC(2026, 9, 3, 9, 30);
  const page = teamPage({ me: OWNER, users: [OWNER], danaEnabled: true, danaConfigured: true, fundsOut: out, brainOut: out });
  assert.doesNotMatch(page, /Dana|دانة|\b[Ss]he\b|\b[Hh]er(?:self)?\b/);
  // Sending names Bona's number as the sender, never "your number" (2026-11-19 move).
  for (const s of [true, false]) {
    const { block } = sw(teamPage({ me: OWNER, users: [OWNER], sendingEnabled: s }), 'sending_enabled');
    assert.doesNotMatch(block, /your number|from your WhatsApp/i);
    assert.match(block, /Bona(&#39;|’|')s WhatsApp/);
  }
});

test('Team v2 switches: CONTROLS is still the four Bona controls; the page styles the toggle without touching the theme knob', () => {
  assert.deepEqual(CONTROLS.map((c) => c.key), CONTROL_SWITCHES);
  for (const c of CONTROLS) for (const k of ['title', 'on', 'off']) assert.equal(typeof c[k], 'string', `${c.key}.${k}`);
  const html = teamPage({ me: OWNER, users: [OWNER] });
  assert.match(html, /\.tgl\{[^}]*\}/);
  assert.match(html, /\.tgl\[aria-checked="true"\]\{/);
  assert.match(html, /\.tgl \.kn\{/);
  assert.match(html, /<span class="kn"><\/span>/);
  assert.doesNotMatch(html, /class="tgl"[^>]*><span class="knb">/, 'the theme toggle\'s knob class is its own');
  assert.doesNotMatch(html, /\son[a-z]+=/i);
});

/* ---------------- Team page v2: ask before the four big switches (2026-12-13 spec §1.3) ---------------- */

const defOf = (key) => SWITCH_ROWS.find((r) => r.key === key);

test('Team v2 confirm page: says what will happen and holds the real form, posting the same fields as before; Cancel goes back', () => {
  for (const key of BIG_SWITCHES) {
    const def = defOf(key);
    const noun = def.title.replace(/^The /, 'the ');
    for (const to of ['0', '1']) {
      const html = confirmSwitchPage({ me: OWNER, def, to, isOn: to === '0', reachSeen: '1797000000123' });
      const word = to === '1' ? 'on' : 'off';
      assert.match(html, new RegExp(`<div class="bar"><div><h1>Turn ${word} ${noun}\\?</h1>`), `${key} ${to}`);
      assert.equal((html.match(/<h1>/g) ?? []).length, 1, `${key} ${to}: one title, the bar's`);
      assert.ok(html.includes(`<p class="sub">${esc(def.more[word])}</p>`), `${key} ${to}: the long text of the state it turns to`);
      const form = /<form method="post" action="\/v1\/admin\/settings"[^>]*>([\s\S]*?)<\/form>/.exec(html);
      assert.ok(form, `${key} ${to}: the form`);
      const fields = [...form[1].matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1], m[2]]);
      const want = [['_dash', '1'], [key, to], ...(key === 'reach_enabled' ? [['reach_seen', '1797000000123']] : [])];
      assert.deepEqual(fields, want, `${key} ${to}: the same fields as the old button`);
      assert.match(form[1], new RegExp(`<button type="submit">Yes, turn it ${word}</button>`));
      assert.match(html, /<a href="\/dashboard\/team\/switches">Cancel<\/a>/);
      assert.equal((html.match(/<form /g) ?? []).length, 2, 'the real form and the rail\'s Log out, nothing else');
    }
  }
  // The stamp is escaped and only text is carried.
  const reach = defOf('reach_enabled');
  assert.match(confirmSwitchPage({ me: OWNER, def: reach, to: '1', isOn: false, reachSeen: '"><b>' }), /name="reach_seen" value="&quot;&gt;&lt;b&gt;"/);
  assert.match(confirmSwitchPage({ me: OWNER, def: reach, to: '1', isOn: false, reachSeen: 5 }), /name="reach_seen" value=""/);
});

test('Team v2 confirm page: a switch already in that state says so and shows only the Back link', () => {
  const def = defOf('web_chat_enabled');
  const on = confirmSwitchPage({ me: OWNER, def, to: '1', isOn: true });
  assert.match(on, /Website AI chat is already on\./);
  assert.doesNotMatch(on, /action="\/v1\/admin\/settings"|Yes, turn it/);
  assert.match(on, /<a href="\/dashboard\/team\/switches">Back<\/a>/);
  const off = confirmSwitchPage({ me: OWNER, def: defOf('dana_enabled'), to: '0', isOn: false });
  assert.match(off, /The AI assistant is already off\./);
  assert.doesNotMatch(off, /action="\/v1\/admin\/settings"/);
});

test('Team v2 confirm page: turning the AI assistant off with chats under test says they keep their answers, in the Switches tab\'s words', () => {
  const def = defOf('dana_enabled');
  const tail = ' To try it on one chat first, open that chat and use its “test on this chat” button.';
  for (const [tests, n] of [[1, '1 chat'], [3, '3 chats']]) {
    const html = confirmSwitchPage({ me: OWNER, def, to: '0', isOn: true, tests });
    const want = `The AI assistant answers nobody on WhatsApp, except ${n} under test.${tail}`;
    assert.ok(html.includes(`<p class="sub">${esc(want)}</p>`), `${tests}: the count, singular or plural`);
    assert.doesNotMatch(html, /answers nobody on WhatsApp\. /, `${tests}: never the plain "answers nobody"`);
    // The same words as the Switches tab's long text for the assistant off by hand with those chats under test.
    const tab = teamPage({ me: OWNER, users: [OWNER], danaEnabled: false, danaConfigured: true, danaTests: tests });
    assert.ok(tab.includes(esc(want)), `${tests}: as the Switches tab says it`);
    assert.match(html, /name="dana_enabled" value="0"><button type="submit">Yes, turn it off<\/button>/, 'the form is unchanged');
  }
  // No chat under test (or a count that is not one): the long text as before.
  for (const tests of [0, undefined, -1, 1.5, '2', null, Number.NaN]) {
    const html = confirmSwitchPage({ me: OWNER, def, to: '0', isOn: true, tests });
    assert.ok(html.includes(`<p class="sub">${esc(def.more.off)}</p>`), String(tests));
    assert.doesNotMatch(html, /under test/, String(tests));
  }
  // Turning it on, or another switch, is not changed by the count.
  assert.ok(confirmSwitchPage({ me: OWNER, def, to: '1', isOn: false, tests: 3 }).includes(`<p class="sub">${esc(def.more.on)}</p>`));
  const web = defOf('web_chat_enabled');
  assert.ok(confirmSwitchPage({ me: OWNER, def: web, to: '0', isOn: true, tests: 3 }).includes(`<p class="sub">${esc(web.more.off)}</p>`));
});

test('Team v2 confirm page: turning Bona Reach on while the system paused it also says so', () => {
  const def = defOf('reach_enabled');
  const PAUSED = '<p class="sub">Paused by the system for safety; a WhatsApp alert says why.</p>';
  const paused = confirmSwitchPage({ me: OWNER, def, to: '1', isOn: false, reachSeen: '1797000000123', reachPaused: true });
  assert.ok(paused.includes(PAUSED), 'the pause is named');
  assert.ok(paused.includes(`<p class="sub">${esc(def.more.on)}</p>`), 'with the long text of on, as before');
  assert.ok(paused.indexOf(PAUSED) < paused.indexOf('<form method="post" action="/v1/admin/settings"'), 'above the form');
  assert.match(paused, /name="reach_enabled" value="1"><input type="hidden" name="reach_seen" value="1797000000123"><button type="submit">Yes, turn it on<\/button>/);
  // Not paused, or anything but a real true: no such line.
  for (const reachPaused of [false, undefined, 'true', 1]) {
    assert.doesNotMatch(confirmSwitchPage({ me: OWNER, def, to: '1', isOn: false, reachPaused }), /Paused by the system/, String(reachPaused));
  }
  // Only on the way on: the other switches never say it.
  for (const key of ['dana_enabled', 'sending_enabled', 'web_chat_enabled']) {
    assert.doesNotMatch(confirmSwitchPage({ me: OWNER, def: defOf(key), to: '1', isOn: false, reachPaused: true }), /Paused by the system/, key);
  }
});

/* ---------------- the phone menu in two rows (2026-12-13 spec §1.7) ---------------- */

test('the rail\'s menu items sit in one <nav class="railnav">, every one once; a phone gets two rows and sideways scrolling, a desktop is unchanged', () => {
  for (const me of [OWNER, STAFF]) {
    const html = layout({ me, title: 'T', body: '' });
    const nav = /<nav class="railnav" aria-label="Menu">([\s\S]*?)<\/nav>/.exec(html);
    assert.ok(nav, 'one menu nav');
    const want = me.role === 'owner' ? [...NAV, ...OWNER_NAV] : NAV;
    for (const [href] of want) {
      const markup = html.replace(/<style>[\s\S]*?<\/style>/, '');
      assert.equal(markup.split(`href="${href}"`).length - 1, 1, `${href} once`);
      assert.ok(nav[1].includes(`href="${href}"`), `${href} inside the menu`);
    }
    assert.equal((nav[1].match(/<a class="it/g) ?? []).length, want.length);
    assert.match(nav[1], /<div class="grp">Workspace<\/div>/, 'the group headings stay in place for the desktop rail');
    assert.ok(html.indexOf('<div class="brandrow">') < html.indexOf('<nav class="railnav"'), 'brand first');
    assert.ok(html.indexOf('</nav>') < html.indexOf('<div class="railend">'), 'then the end (Dark, Log out)');
  }
  const html = layout({ me: OWNER, title: 'T', body: '' });
  // Desktop: the nav is not a box of its own, so the rail looks as before.
  assert.match(html, /\.railnav\{display:contents\}/);
  // Phone (≤ 860 px): row 1 = mark, Dark, Log out; row 2 = the menu on one line, scrolling sideways; brand text hidden.
  const phone = html.slice(html.indexOf('@media (max-width:860px){'));
  assert.match(phone, /\.rail\{display:grid;grid-template-columns:auto 1fr auto;grid-template-areas:"brand \. end" "nav nav nav"/);
  assert.match(phone, /\.railnav\{display:flex;flex-wrap:nowrap;overflow-x:auto;[^}]*grid-area:nav/);
  assert.match(phone, /\.brandrow\{[^}]*grid-area:brand/);
  assert.match(phone, /\.brandrow>span:last-child\{display:none\}/);
  assert.match(phone, /\.railend\{[^}]*grid-area:end/);
  assert.match(phone, /\.rail a\.it\{[^}]*white-space:nowrap/);
});

test('on a phone the page\'s rows start at the top, so the menu bar does not stretch on a page shorter than the screen', () => {
  const start = STYLE.indexOf('@media (max-width:860px){');
  assert.ok(start >= 0);
  const phone = STYLE.slice(start, STYLE.indexOf('\n}', start));
  assert.match(phone, /\n\s*\.app\{[^}]*align-content:start[^}]*\}/, 'inside the ≤ 860 px block');
  const desktop = STYLE.slice(0, start);
  assert.match(desktop, /\.app\{display:grid;grid-template-columns:230px minmax\(0,1fr\);min-height:100vh;width:100%\}/, 'the desktop grid is unchanged');
});

/* ---------------- P1 polish (2026-12-13): one title per page, the Money tiles, the phone menu ---------------- */

const h1s = (html) => [...html.matchAll(/<h1>([\s\S]*?)<\/h1>/g)].map((m) => m[1]);
const inBar = (html, title) => html.includes(`<div class="bar"><div><h1>${title}</h1>`);

test('P1 each Team page has exactly one title, the bar\'s: the four tabs, Stop everything and both confirm pages', () => {
  for (const tab of ['people', 'switches', 'money', 'stats']) {
    const html = teamPage({ me: OWNER, users: [OWNER], tab, limits: { dayStop: 1, monthStop: 2, dayCeiling: 1, monthCeiling: 2, spentToday: 0, spentMonth: 0 } });
    assert.deepEqual(h1s(html), ['Team'], tab);
    assert.ok(inBar(html, 'Team'), tab);
  }
  const stop = stopAllPage({ me: OWNER, on: ['dana_enabled'] });
  assert.deepEqual(h1s(stop), ['Stop everything?']);
  assert.ok(inBar(stop, 'Stop everything?'));
  const def = defOf('web_chat_enabled');
  const ask = confirmSwitchPage({ me: OWNER, def, to: '0', isOn: true });
  assert.deepEqual(h1s(ask), ['Turn off Website AI chat?']);
  assert.ok(inBar(ask, 'Turn off Website AI chat?'));
  const already = confirmSwitchPage({ me: OWNER, def, to: '1', isOn: true });
  assert.deepEqual(h1s(already), ['Website AI chat']);
  assert.ok(inBar(already, 'Website AI chat'));
});

test('P1 the Money tab opens with two tiles, spent today and this month against the stop in force; the long text folds into "How the limits work…"', () => {
  const limits = { dayStop: 40, monthStop: 300, dayCeiling: 40, monthCeiling: 300, daySet: null, monthSet: null, spentToday: 2.83, spentMonth: 9.14 };
  const html = teamPage({ me: OWNER, users: [OWNER], tab: 'money', limits });
  const tiles = /<div class="kpis">([\s\S]*?)<\/div>\s*<form/.exec(html)?.[1];
  assert.ok(tiles, 'the tiles, before the forms');
  assert.match(tiles, /<div class="kc"><u>Spent today<\/u><b class="n">\$2\.83<i>of \$40<\/i><\/b><\/div>/);
  assert.match(tiles, /<div class="kc"><u>Spent this month<\/u><b class="n">\$9\.14<i>of \$300<\/i><\/b><\/div>/);
  assert.ok(html.indexOf('class="kpis"') < html.indexOf('action="/v1/admin/limits"'), 'at the top');
  const fold = /<details class="how"><summary>How the limits work…<\/summary>([\s\S]*?)<\/details>/.exec(html)?.[1];
  assert.ok(fold, 'the explanation folds');
  assert.match(fold, /These limits cover the Bona AI/);
  assert.match(fold, /0 stops the AI now\./);
  assert.match(fold, /The limit is checked before every AI request/);
  const outside = html.replace(/<details class="how"><summary>How the limits work…[\s\S]*?<\/details>/, '');
  assert.doesNotMatch(outside, /These limits cover the Bona AI|0 stops the AI now/, 'only inside the fold');
  // The forms keep their fields and their labels.
  assert.equal((html.match(/action="\/v1\/admin\/limits"/g) ?? []).length, 2);
  assert.match(html, /name="brain_day_stop_usd"/);
  assert.match(html, /name="brain_month_stop_usd"/);

  // Unknown spend or stop says so; spend at the stop is red; a fractional stop shows cents.
  const odd = teamPage({ me: OWNER, users: [OWNER], tab: 'money', limits: { ...limits, dayStop: 2.5, spentToday: null, monthStop: null, spentMonth: 0 } });
  assert.match(odd, /<u>Spent today<\/u><b class="n">not known<i>of \$2\.50<\/i><\/b>/);
  assert.match(odd, /<u>Spent this month<\/u><b class="n">\$0\.00<i>limit not known<\/i><\/b>/);
  const hit = teamPage({ me: OWNER, users: [OWNER], tab: 'money', limits: { ...limits, dayStop: 0, spentToday: 0, spentMonth: 300 } });
  assert.match(hit, /<u>Spent today<\/u><b class="n alert">\$0\.00<i>of \$0<\/i><\/b>/);
  assert.match(hit, /<u>Spent this month<\/u><b class="n alert">\$300\.00<i>of \$300<\/i><\/b>/);
});

test('P1 a narrow phone (≤ 480 px) drops the menu icons and tightens the items; wider screens are unchanged', () => {
  const html = layout({ me: OWNER, title: 'T', body: '' });
  const at = html.indexOf('@media (max-width:480px){');
  assert.ok(at > html.indexOf('@media (max-width:860px){'), 'after the 860 px rules, so it wins');
  const narrow = html.slice(at, html.indexOf('}\n', html.indexOf('{', at) + 1) + 400);
  assert.match(narrow, /\.rail a\.it \.i\{display:none\}/);
  assert.match(narrow, /\.rail a\.it\{[^}]*padding:/);
  assert.match(html, /\.rail a\.it \.i\{width:14px;height:14px;/, 'the desktop icon rule is untouched');
});

/* ---------------- Phase 2 step 1: the "On your PC" group ---------------- */

const PC_NOW = Date.UTC(2026, 11, 15, 11, 5); // 14:05 in Riyadh
const pcState = (state, extra = {}) => ({ state, at: state === 'confirmed' ? PC_NOW : null, localOff: false, ...extra });

test('On your PC: a row for each shown PC key only, in its own group, with the note about the link', () => {
  assert.deepEqual(SWITCH_ROWS.filter((r) => r.group === 'On your PC').map((r) => r.key), [...PC_ROWS_SHOWN]);
  assert.deepEqual([...PC_SWITCHES], [...PC_ROWS_SHOWN]);
  for (const key of PC_KEYS.filter((k) => !PC_ROWS_SHOWN.includes(k))) assert.ok(!SWITCH_ROWS.some((r) => r.key === key), `${key} has no row yet`);
  // The Call button is the one PC row in Stop everything: it ships off and the API checks it before each dial ticket.
  for (const key of PC_ROWS_SHOWN) assert.equal(STOP_ALL_KEYS.includes(key), key === 'phone_dial', `${key} in Stop everything`);
  const html = teamPage({ me: OWNER, users: [OWNER], ...allState(true) });
  assert.equal((html.match(/<h2 class="swg">On your PC<\/h2>/g) ?? []).length, 1);
  assert.match(html, /<h2 class="swg">On your PC<\/h2>\n<p class="sub">These reach jobs on your PC through a link the PC checks about once a minute\./);
  assert.doesNotMatch(html, /name="phone_ai_enabled"|name="phone_voice_eleven"|name="phone_ai_minutes_day"/, 'the keys without a row show nothing');
  for (const key of PC_ROWS_SHOWN) {
    assert.equal(BIG_SWITCHES.includes(key), false, `${key} is a small switch: one tap`);
    assert.match(sw(html, key).row, new RegExp(`action="/v1/admin/settings"[^>]*><input type="hidden" name="_dash" value="1"><input type="hidden" name="${key}" value="0">`), key);
  }
});

test('On your PC: each row says what the PC confirmed, waits, or has not reported; a local stop file is named', () => {
  assert.equal(pcLine(pcState('none')), 'PC not confirmed yet');
  assert.equal(pcLine(pcState('confirmed')), 'PC confirmed at 14:05');
  assert.equal(pcLine(pcState('waiting')), 'waiting for the PC');
  assert.equal(pcLine(pcState('confirmed', { localOff: true })), 'PC confirmed at 14:05; also stopped on the PC (local file)');
  assert.equal(pcLine(pcState('waiting', { localOff: true })), 'waiting for the PC; also stopped on the PC (local file)');
  for (const junk of [undefined, null, 5, 'x', {}, { state: 'confirmed' }, { state: 'confirmed', at: 'x' }, { state: 'confirmed', at: -1 }, { state: 'yes', at: PC_NOW }]) {
    assert.equal(pcLine(junk), 'PC not confirmed yet', JSON.stringify(junk));
  }
  const pc = {
    post_instagram: pcState('confirmed'), post_facebook: pcState('waiting'), post_tiktok: pcState('none'),
    post_linkedin: pcState('confirmed', { localOff: true }),
  };
  const html = teamPage({ me: OWNER, users: [OWNER], ...allState(true), pc });
  const lineIn = (key) => /<div class="sub pcl"[^>]*>([^<]*)<\/div>/.exec(sw(html, key).block)?.[1];
  assert.equal(lineIn('post_instagram'), 'PC confirmed at 14:05');
  assert.equal(lineIn('post_facebook'), 'waiting for the PC');
  assert.equal(lineIn('post_tiktok'), 'PC not confirmed yet');
  assert.equal(lineIn('post_linkedin'), 'PC confirmed at 14:05; also stopped on the PC (local file)');
  assert.equal(lineIn('intake_enabled'), 'PC not confirmed yet', 'intake has its row (16 Dec 2026: bona-intake runs the new code)');
  assert.equal(lineIn('call_alert'), 'PC not confirmed yet', 'the call alert has its row (16 Dec 2026: ~/bona-line runs the switch code)');
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER], ...allState(true), pc: 'junk' }), /PC confirmed/);
  // Only the PC rows carry the line.
  assert.equal((html.match(/class="sub pcl"/g) ?? []).length, PC_ROWS_SHOWN.length);
});

test('On your PC: a stale report is said with its date under each row and as one "Check these" line; a fresh report adds nothing', () => {
  // team.pcStatuses' shape while the last report is older than 5 minutes: `at` is when that report came.
  const stale = (extra = {}) => ({ state: 'stale', at: PC_NOW, waiting: false, localOff: false, ...extra });
  assert.equal(pcLine(stale()), 'PC last confirmed 2026-12-15 14:05; no report since');
  assert.equal(pcLine(stale({ waiting: true })), 'waiting for the PC; no report since 2026-12-15 14:05');
  assert.equal(pcLine(stale({ localOff: true })), 'PC last confirmed 2026-12-15 14:05; no report since; also stopped on the PC (local file)');
  // The day is the owner's too: 22:30 UTC on the 14th is 01:30 on the 15th in Riyadh.
  assert.equal(pcLine(stale({ at: Date.UTC(2026, 11, 14, 22, 30) })), 'PC last confirmed 2026-12-15 01:30; no report since');
  for (const junk of [{ state: 'stale' }, { state: 'stale', at: 'x' }, { state: 'stale', at: -1, waiting: true }]) {
    assert.equal(pcLine(junk), 'PC not confirmed yet', JSON.stringify(junk));
  }
  const pc = { post_instagram: stale({ waiting: true }), post_facebook: stale(), post_tiktok: pcState('confirmed') };
  const html = teamPage({ me: OWNER, users: [OWNER], ...allState(true), pc });
  const lineIn = (key) => /<div class="sub pcl"[^>]*>([^<]*)<\/div>/.exec(sw(html, key).block)?.[1];
  assert.equal(lineIn('post_instagram'), 'waiting for the PC; no report since 2026-12-15 14:05');
  assert.equal(lineIn('post_facebook'), 'PC last confirmed 2026-12-15 14:05; no report since');
  assert.equal(lineIn('post_tiktok'), 'PC confirmed at 14:05', 'a fresh report keeps its short line');
  // The line for the box at the top: `pcStaleSince` is team.pcStaleSince() (when the last report came, or null).
  const line = 'The PC has not reported its switches since 2026-12-15 14:05 Riyadh time. Until it reports again, a change under “On your PC” may not reach the PC: its jobs keep the last values they got. The PC may be off or offline.';
  assert.deepEqual(controlWarnings({ pcStaleSince: PC_NOW }), [line]);
  assert.deepEqual(controlWarnings({ sending: false, dana: true, notes: true, pcStaleSince: PC_NOW }), [
    'Sending is off, so nothing goes out from Bona’s WhatsApp: AI replies and your notes wait.', line,
  ]);
  for (const fresh of [undefined, null, 0, -1, NaN, '1765796700000', true, {}]) {
    assert.deepEqual(controlWarnings({ sending: true, pcStaleSince: fresh }), [], `no line for ${JSON.stringify(fresh)}`);
  }
});

test('On your PC: the toggle follows the state (fails closed), and the off text says what the job does', () => {
  const off = teamPage({ me: OWNER, users: [OWNER], ...allState(false) });
  const fuzzy = teamPage({ me: OWNER, users: [OWNER], ...allState('yes') });
  for (const key of PC_ROWS_SHOWN) {
    assert.match(sw(off, key).row, /aria-checked="false"/, key);
    assert.match(sw(fuzzy, key).row, /aria-checked="false"/, key);
    assert.match(sw(off, key).more, /skips|starts no new job|makes no new list|sends you nothing|places no outgoing call/, key);
  }
  assert.match(sw(off, 'post_tiktok').more, /Posts to the other platforms are not affected/);
  assert.match(sw(off, 'intake_enabled').more, /kept and handled when you turn it back on/);
  assert.match(sw(off, 'cold_email_enabled').more, /Replies to emails already sent are still watched[\s\S]*A2Z’s cold emails are not affected/);
  assert.match(sw(off, 'call_alert').more, /No call is lost: when you turn it back on, the calls that came meanwhile reach you as one “earlier calls” note\./);
  assert.match(sw(off, 'call_alert').more, /The calls themselves, their recordings and the Calls page are not affected\./);
});

test('Stop everything names every other PC job as not stopped (review r2 Codex C1), and lists none of them as stopped', () => {
  const html = stopAllPage({ me: OWNER, on: ['dana_enabled'] });
  assert.match(html, /Not stopped from here: the other jobs on your PC. That is the social posts \(Instagram, Facebook, TikTok, LinkedIn\), listing intake, the Sellbird cold emails, the call alert to you and the phone line’s AI\. Turn the four social posts, listing intake, the Sellbird cold emails and the call alert off one by one on the Team page, under “On your PC”; the phone line’s AI cannot be switched from the dashboard yet\./);
  for (const job of ['listing intake', 'Sellbird cold emails', 'call alert', 'phone line’s AI']) assert.match(html, new RegExp(job), job);
  assert.doesNotMatch(html.split('Not stopped from here')[0], /Instagram|intake|Sellbird/, 'not in the list of what is turned off');
  for (const key of PC_ROWS_SHOWN) assert.equal(Object.hasOwn(STOP_ALL_LABELS, key), key === 'phone_dial', key);
});

test('Call from the dashboard (phone_dial): a small switch under On your PC, off by default, in Stop everything', () => {
  const row = SWITCH_ROWS.find((r) => r.key === 'phone_dial');
  assert.equal(row.group, 'On your PC');
  assert.equal(row.title, 'Call from the dashboard');
  assert.equal(row.on, 'Call buttons ring leads from Bona’s SIM; you talk on Bona’s phone page.');
  assert.equal(BIG_SWITCHES.includes('phone_dial'), false, 'one tap');
  const off = teamPage({ me: OWNER, users: [OWNER], ...allState(false) });
  const on = teamPage({ me: OWNER, users: [OWNER], ...allState(true) });
  assert.match(sw(off, 'phone_dial').row, /aria-checked="false"/);
  assert.match(sw(off, 'phone_dial').row, /<input type="hidden" name="phone_dial" value="1">/);
  assert.match(sw(on, 'phone_dial').row, /<input type="hidden" name="phone_dial" value="0">/);
  assert.match(sw(off, 'phone_dial').more, /no Call button/i);
  assert.match(sw(off, 'phone_dial').more, /Incoming calls to Bona are not affected/);
  assert.match(sw(on, 'phone_dial').more, /Stop everything turns this off/);
  assert.equal(typeof STOP_ALL_LABELS.phone_dial, 'string');
  const stop = stopAllPage({ me: OWNER, on: ['phone_dial'] });
  assert.match(stop.split('Not stopped from here')[0], new RegExp(STOP_ALL_LABELS.phone_dial.replace(/[()]/g, '\\$&')));
});

test('Claude app: two small switches in their own group, posted to the settings route, both in Stop everything', () => {
  assert.deepEqual([...MCP_SWITCHES], ['mcp_writes', 'mcp_sends']);
  assert.deepEqual(SWITCH_ROWS.filter((r) => r.group === 'Claude app').map((r) => r.key), [...MCP_SWITCHES]);
  for (const on of [true, false]) {
    const html = teamPage({ me: OWNER, users: [OWNER], ...allState(on) });
    assert.equal((html.match(/<h2 class="swg">Claude app<\/h2>/g) ?? []).length, 1);
    for (const key of MCP_SWITCHES) {
      assert.equal(BIG_SWITCHES.includes(key), false, `${key} is a small switch: one tap`);
      assert.ok(STOP_ALL_KEYS.includes(key), `${key} is in Stop everything`);
      assert.match(sw(html, key).row, new RegExp(`action="/v1/admin/settings"[^>]*><input type="hidden" name="_dash" value="1"><input type="hidden" name="${key}" value="${on ? '0' : '1'}">`), key);
    }
  }
  const page = stopAllPage({ me: OWNER, on: ['mcp_writes', 'mcp_sends'] });
  assert.match(page, /Claude app: changes to leads/);
  assert.match(page, /Claude app: WhatsApp messages to clients/);
});
