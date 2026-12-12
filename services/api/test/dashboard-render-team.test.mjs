import test from 'node:test';
import assert from 'node:assert/strict';
import { layout, loginPage, esc } from '../lib/dashboard/render.mjs';
import { teamPage, fundsBanner, opsPanel, whoLine, controlWarnings, stopAllPage, STOP_ALL_LABELS, TEAM_OK } from '../lib/dashboard/render-team.mjs';
import { threadPage } from '../lib/dashboard/render-inbox.mjs';
import { leadTasksPanel } from '../lib/dashboard/render-tasks.mjs';
import { STOP_ALL_KEYS } from '../lib/team.mjs';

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
  const html = teamPage({ me: OWNER, users: [OWNER, STAFF, { ...STAFF, user_id: 'USR-x', name: 'Old', active: 0 }], never: [{ phone_e164: '966511111111', note: 'cousin', ts: 1 }], sendingEnabled: true, ok: 'added' });
  assert.match(html, /Sara &lt;b&gt;/);
  assert.doesNotMatch(html, /Sara <b>/);
  assert.match(html, /action="\/v1\/admin\/team\/USR-s\/deactivate"/);
  assert.match(html, /action="\/v1\/admin\/team\/USR-x\/reactivate"/);
  assert.doesNotMatch(html, /action="\/v1\/admin\/team\/USR-o\/deactivate"/, 'no button to deactivate yourself');
  assert.match(html, /\+966 51 111 1111/);
  assert.match(html, /cousin/);
  assert.match(html, /name="sending_enabled" value="0"/, 'switch offers to turn sending off');
  assert.match(html, /class="ok"/);
  // The name sits in its own <bdi>, closed before "(you)" — so a bidi character that
  // slips past `cleanName` can reorder the name itself, but can never pull the
  // "(you)" marker into, or in front of, the name it belongs to.
  assert.match(html, /<td dir="auto"><bdi>Abdulaziz Zidan<\/bdi> <span class="muted">\(you\)<\/span><\/td>/);
  assert.match(html, /<td dir="auto"><bdi>Sara &lt;b&gt;<\/bdi><\/td>/);
});

test('the Team page URL-encodes a user id before it reaches a form action, so "/" or "?" cannot reshape the path', () => {
  const weird = { user_id: 'USR/1?x=1', name: 'Weird', role: 'staff', phone_e164: '966500000009', active: 1, last_login: null };
  const html = teamPage({ me: OWNER, users: [OWNER, weird] });
  assert.match(html, /action="\/v1\/admin\/team\/USR%2F1%3Fx%3D1\/deactivate"/);
  assert.doesNotMatch(html, /action="\/v1\/admin\/team\/USR\/1/);
});

test('the Team page carries the owner\'s switch for replies to clients, off until he turns it on', () => {
  const off = teamPage({ me: OWNER, users: [OWNER], sendingEnabled: true });
  assert.match(off, /<h2 style="margin-top:28px">Replies to clients from the dashboard<\/h2>/);
  assert.match(off, /Off\. Nobody can send a client a message from the dashboard yet/);
  assert.match(off, /name="inbox_replies" value="1"/, 'offers to turn replies on');
  assert.match(off, /Turn replies on/);
  assert.match(off, /name="sending_enabled" value="0"/, 'the Sending switch is still its own form');

  const on = teamPage({ me: OWNER, users: [OWNER], sendingEnabled: true, repliesEnabled: true });
  assert.match(on, /On\. Everyone on the team can answer Bona inbox chats/);
  assert.match(on, /name="inbox_replies" value="0"/);
  assert.match(on, /Turn replies off/);
  assert.doesNotMatch(on, /name="inbox_replies" value="1"/);

  assert.match(teamPage({ me: OWNER, users: [OWNER], repliesEnabled: 'yes' }), /name="inbox_replies" value="1"/, 'only a real true counts as on');
});

test('the AI assistant switch: off by default with the way to test it on one chat, on with what it does, and a note when it is not set up', () => {
  const off = teamPage({ me: OWNER, users: [OWNER], danaEnabled: false, danaConfigured: true });
  assert.match(off, /<h2[^>]*>The AI assistant on WhatsApp<\/h2>/);
  assert.match(off, /Off\. The AI assistant answers nobody on WhatsApp/);
  assert.match(off, /open that chat and use its “test on this chat” button/);
  assert.match(off, /name="dana_enabled" value="1"/);
  assert.match(off, /Turn the AI assistant on/);
  // The AI assistant's own note only: the Telegram hand-off row has its own "not set up" line (Bona controls, 2026-12-11).
  assert.doesNotMatch(off, /The AI assistant is not set up/);
  const on = teamPage({ me: OWNER, users: [OWNER], danaEnabled: true, danaConfigured: true });
  assert.match(on, /On\. The AI assistant answers Bona inbox chats when nobody on the team has replied for 24 hours/);
  assert.match(on, /It says it is an AI assistant, quotes only published prices, and hands the chat to the team when a client asks for a person\./);
  assert.match(on, /name="dana_enabled" value="0"/);
  assert.match(on, /Turn the AI assistant off/);
  assert.doesNotMatch(on, /name="dana_enabled" value="1"/);
  assert.match(teamPage({ me: OWNER, users: [OWNER], danaEnabled: 'yes' }), /name="dana_enabled" value="1"/, 'only a real true counts as on');
  const bare = teamPage({ me: OWNER, users: [OWNER], danaEnabled: false, danaConfigured: false });
  assert.match(bare, /The AI assistant is not set up for WhatsApp yet, so nothing would be sent either way\./);
});

test('the Bona Reach switch: off by default, on with what it does, and a system pause said as such', () => {
  const off = teamPage({ me: OWNER, users: [OWNER] });
  assert.match(off, /<h2[^>]*>Bona Reach: old TK leads<\/h2>/);
  assert.match(off, /Off\. No daily list is planned and no old TK lead is written to\./);
  assert.match(off, /name="reach_enabled" value="1"/);
  assert.match(off, /Turn Bona Reach on/);
  assert.doesNotMatch(off, /name="reach_enabled" value="0"/);
  const on = teamPage({ me: OWNER, users: [OWNER], reachEnabled: true });
  assert.match(on, /On\. Saturday to Thursday from 08:30 \(at once if you turn it on later, until 17:00\), a list of up to 10 old TK leads/);
  assert.match(on, /#dana reach stop/);
  assert.match(on, /#dana reach skip 3 7/);
  assert.match(on, /Nobody is written to twice\./);
  assert.match(on, /name="reach_enabled" value="0"/);
  assert.match(on, /Turn Bona Reach off/);
  assert.doesNotMatch(on, /name="reach_enabled" value="1"/);
  assert.match(teamPage({ me: OWNER, users: [OWNER], reachEnabled: 'yes' }), /name="reach_enabled" value="1"/, 'only a real true counts as on');
  // The form carries the stamp the page was drawn with, and nothing else when there is none.
  assert.match(teamPage({ me: OWNER, users: [OWNER], reachSeen: '1797000000123' }), /name="reach_enabled" value="1"><input type="hidden" name="reach_seen" value="1797000000123">/);
  assert.match(off, /name="reach_seen" value=""/);
  assert.match(teamPage({ me: OWNER, users: [OWNER], reachSeen: 5 }), /name="reach_seen" value=""/, 'only text is carried');
  const paused = teamPage({ me: OWNER, users: [OWNER], reachEnabled: false, reachPaused: true });
  assert.match(paused, /Paused by the system for safety/);
  assert.match(paused, /name="reach_enabled" value="1"/);
  assert.doesNotMatch(paused, /Off\. No daily list/);
  // On wins over a stale pause flag: the page never says paused while the switch is on.
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER], reachEnabled: true, reachPaused: true }), /Paused by the system/);
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER], reachPaused: 'yes' }), /Paused by the system/, 'only a real true is a pause');
});

test('the assistant copy is nameless and true on either engine: no personal name, no provider, no viewing promise', () => {
  // DESIGN §4.1 and brain/DESIGN-brain.md: clients see "Bona's AI assistant", never a name.
  // The same copy must hold while a chat is on the Retell agent and once it is on the AI
  // service, with bookings on or off: so it names no provider and says nothing about viewings.
  for (const danaEnabled of [true, false]) {
    for (const danaConfigured of [true, false]) {
      const html = teamPage({ me: OWNER, users: [OWNER], danaEnabled, danaConfigured, danaTests: 1 });
      const section = html.slice(html.indexOf('The AI assistant on WhatsApp'), html.indexOf('Go-live switches'));
      assert.ok(section.length > 100, 'the section is there');
      assert.doesNotMatch(section, /Dana|دانة|\b[Ss]he\b|\b[Hh]er\b/, `no name, no "she" (on=${danaEnabled}, configured=${danaConfigured})`);
      assert.doesNotMatch(section, /Retell|OpenAI|provision/i, 'no provider: the copy holds on both engines');
      assert.doesNotMatch(section, /viewing/i, 'no viewing promise: it depends on the booking switch');
    }
  }
  // Nowhere on the page, banners included: both outage banners are nameless too. (Only the
  // inbox list, render-inbox.mjs, still draws today's Retell words through the one-argument form.)
  const out = Date.UTC(2026, 9, 3, 9, 30);
  for (const page of [
    teamPage({ me: OWNER, users: [OWNER], danaEnabled: true, danaConfigured: true }),
    teamPage({ me: OWNER, users: [OWNER], danaEnabled: true, danaConfigured: true, fundsOut: out, brainOut: out }),
    teamPage({ me: OWNER, users: [OWNER], fundsOut: out }),
  ]) {
    assert.match(page, /<h2>People<\/h2>/);
    assert.doesNotMatch(page, /Dana|دانة|\b[Ss]he\b|\b[Hh]er(?:self)?\b/);
  }
});

test('the Team page\'s "Off" line does not deny a test the owner armed', () => {
  const page = (danaTests) => teamPage({ me: OWNER, users: [OWNER], danaEnabled: false, danaConfigured: true, danaTests });
  assert.match(page(2), /Off\. The AI assistant answers nobody on WhatsApp, except 2 chats under test\. To try it/);
  assert.match(page(1), /Off\. The AI assistant answers nobody on WhatsApp, except 1 chat under test\. To try it/);
  assert.match(page(0), /Off\. The AI assistant answers nobody on WhatsApp\. To try it/);
  assert.match(teamPage({ me: OWNER, users: [OWNER] }), /Off\. The AI assistant answers nobody on WhatsApp\. To try it/, 'the default is no tests');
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
  assert.ok(html.indexOf('Retell credit ran out') < html.indexOf('<h2>People</h2>'), 'at the top');
  assert.ok(html.indexOf('Retell credit ran out') < html.indexOf('class="ok"'), 'above the flash too');
  for (const fine of [null, undefined, 0, NaN, '1790', 'x']) {
    assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER], fundsOut: fine }), /Retell credit/, String(fine));
  }
});

test("the Team page names Bona's WhatsApp number as the sender, never \"your number\" (2026-11-19 move)", () => {
  for (const [sendingEnabled, repliesEnabled] of [[true, true], [false, false]]) {
    const html = teamPage({ me: OWNER, users: [OWNER], sendingEnabled, repliesEnabled });
    assert.doesNotMatch(html, /your number|from your WhatsApp|Sending from your/i);
    assert.match(html, /<h2[^>]*>Sending from Bona&#39;s WhatsApp<\/h2>|<h2[^>]*>Sending from Bona's WhatsApp<\/h2>/);
    assert.match(html, /from Bona(&#39;|')s WhatsApp number/);
  }
});

/* ---------------- the go-live switches, the AI-service banner and the Ops panel (PLAN T04) ---------------- */

const SWITCH_ROWS = [
  // [key, heading, the button offered while off, the button offered while on]
  ['own_inbox', 'Every chat on Bona’s number', 'Turn on for every chat', 'Turn off for new chats'],
  ['owner_as_client', 'Test mode: your own chat as a client', 'Turn test mode on', 'Turn test mode off'],
  ['calendar_booking', 'Viewing bookings', 'Turn bookings on', 'Turn bookings off'],
  ['owner_notes', 'Notes to your WhatsApp', 'Turn notes on', 'Turn notes off'],
  ['email_replies', 'Email replies', 'Turn email replies on', 'Turn email replies off'],
  ['owner_mail_copy', 'Platform mail to your Gmail', 'Copy to my Gmail', 'Stop the Gmail copy'],
  ['dana_brain', 'AI service for every WhatsApp chat', 'Move every chat to OpenAI', 'Back to the Retell agent'],
];

test('every go-live switch has its own button, off by default, offering the opposite value', () => {
  const off = teamPage({ me: OWNER, users: [OWNER] });
  assert.match(off, /<h2[^>]*>Go-live switches<\/h2>/);
  // Live code reads every go-live switch now except the two mail ones (2026-12-11): the page says so.
  assert.ok(off.includes(esc('These switches act at once. Email replies and Platform mail to your Gmail do nothing yet: email is being built.')));
  assert.match(off, /Email is being built; this switch does nothing yet\./);
  assert.equal(off.split('Email is being built; this switch does nothing yet.').length - 1, 2, 'only the two mail rows');
  assert.match(off, /A dry run \(#dana reach dry\) reads leads’ needs with the AI, so it costs a little even while Reach is off\./);
  assert.doesNotMatch(off, /once its part is deployed|as soon as its part is merged/);
  for (const [key, heading, offLabel, onLabel] of SWITCH_ROWS) {
    assert.ok(off.includes(`>${heading}</h3>`), `${key} heading`);
    assert.match(off, new RegExp(`name="${key}" value="1"`), `${key} offers on`);
    assert.ok(off.includes(`>${offLabel}</button>`), `${key} label while off`);
    assert.doesNotMatch(off, new RegExp(`name="${key}" value="0"`), `${key} never offers off while off`);
  }
  const allOn = Object.fromEntries(SWITCH_ROWS.map(([key]) => [key, true]));
  const on = teamPage({ me: OWNER, users: [OWNER], switches: allOn });
  for (const [key, , , onLabel] of SWITCH_ROWS) {
    assert.match(on, new RegExp(`name="${key}" value="0"`), `${key} offers off`);
    assert.ok(on.includes(`>${onLabel}</button>`), `${key} label while on`);
    assert.doesNotMatch(on, new RegExp(`name="${key}" value="1"`), `${key} never offers on while on`);
  }
  // Fails closed like the setting itself: only a real `true` is on.
  const fuzzy = teamPage({ me: OWNER, users: [OWNER], switches: Object.fromEntries(SWITCH_ROWS.map(([key]) => [key, 'yes'])) });
  for (const [key] of SWITCH_ROWS) assert.match(fuzzy, new RegExp(`name="${key}" value="1"`), `${key}: only true is on`);
});

test('each go-live switch posts to the settings route, one switch per form, with the dashboard marker', () => {
  const html = teamPage({ me: OWNER, users: [OWNER] });
  for (const [key] of SWITCH_ROWS) {
    const form = new RegExp(`<form method="post" action="/v1/admin/settings"[^>]*><input type="hidden" name="_dash" value="1"><input type="hidden" name="${key}" value="1"><button`);
    assert.match(html, form, key);
  }
});

test('the go-live switch copy says what each one does in either state, and names no client-facing assistant', () => {
  const off = teamPage({ me: OWNER, users: [OWNER] });
  const on = teamPage({ me: OWNER, users: [OWNER], switches: Object.fromEntries(SWITCH_ROWS.map(([key]) => [key, true])) });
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
    const section = html.slice(html.indexOf('Go-live switches'));
    assert.doesNotMatch(section, /Dana|دانة/, 'no client-facing name');
    assert.doesNotMatch(section, /\+?966\s?5\d|@gmail|@example/, 'no number, no address');
  }
});

test('each go-live row says what is saved, and words its effect as a condition: no row claims an effect is live (Codex r2)', () => {
  const off = teamPage({ me: OWNER, users: [OWNER] });
  const on = teamPage({ me: OWNER, users: [OWNER], switches: Object.fromEntries(SWITCH_ROWS.map(([key]) => [key, true])) });
  const rows = (html) => html.slice(html.indexOf('Go-live switches'), html.indexOf('<h2 style="margin-top:28px">Ops</h2>'))
    .match(/<h3[^>]*>[^<]*<\/h3>\n<p class="sub">.*?<\/p>/g) ?? [];
  for (const [html, saved, when] of [[off, 'Saved: off.', 'When off, '], [on, 'Saved: on.', 'When on, ']]) {
    const found = rows(html);
    assert.equal(found.length, SWITCH_ROWS.length, 'one paragraph per switch');
    for (const row of found) {
      assert.ok(row.includes(`<p class="sub"><b>${saved}</b> ${esc(when)}`), row);
      assert.doesNotMatch(row, /<p class="sub">(?:On|Off)\. /, 'never a bare "On." or "Off." as if it were live');
    }
  }
  // A mix reads per row: the two that ship on say so, the rest say off.
  const shipped = teamPage({ me: OWNER, users: [OWNER], switches: { owner_notes: true, owner_mail_copy: true } });
  const mixed = rows(shipped);
  assert.deepEqual(mixed.map((r) => r.includes('<b>Saved: on.</b>')), SWITCH_ROWS.map(([key]) => key === 'owner_notes' || key === 'owner_mail_copy'));
});

test('the AI-service banner: "the AI service has not answered" with the time in Riyadh, above the Retell one; none while it is fine', () => {
  const at = Date.UTC(2026, 9, 3, 9, 30);
  const html = teamPage({ me: OWNER, users: [OWNER], brainOut: at, ok: 'setting' });
  const banner = /<div class="err">The AI service has not answered since 2026-10-03 12:30 Riyadh time\. Until it is back, clients get a line saying the team will reply\.<\/div>/;
  assert.match(html, banner);
  assert.ok(html.indexOf('The AI service has not answered') < html.indexOf('<h2>People</h2>'), 'at the top');
  assert.ok(html.indexOf('The AI service has not answered') < html.indexOf('class="ok"'), 'above the flash too');
  assert.doesNotMatch(html, /Retell credit/, 'the Retell banner is its own: only while Retell is out');
  assert.doesNotMatch(html.slice(0, html.indexOf('<h2>People</h2>')), /Dana/, 'nameless');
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
  const empty = teamPage({ me: OWNER, users: [OWNER] });
  assert.match(empty, /<h2[^>]*>Ops<\/h2>/);
  assert.match(empty, /No counts yet\./);
  assert.match(teamPage({ me: OWNER, users: [OWNER], ops: {} }), /No counts yet\./);
  for (const junk of [null, 'x', 42, ['a']]) assert.match(teamPage({ me: OWNER, users: [OWNER], ops: junk }), /No counts yet\./, String(junk));
  const html = teamPage({ me: OWNER, users: [OWNER], ops: { answers_24h: 12, 'p90 <s>': '41 s', brain: { turns: 3 }, none: null } });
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
    'Latency p50 / p90 (24 h)': '12 s / 31 s',
    'Answers (24 h)': 3,
    'Skips (24 h)': { human_recent: 2, hold: 1 },
    'AI turns by model (24 h)': { 'gpt-test': 3 },
    'AI $ today / month': '$0.12 / $3.40',
  });
  assert.match(html, /<td>Latency p50 \/ p90 \(24 h\)<\/td><td>12 s \/ 31 s<\/td>/);
  assert.match(html, /<td>Skips \(24 h\)<\/td><td>human_recent 2 · hold 1<\/td>/, 'a flat object of counts reads as words, not JSON');
  assert.match(html, /<td>AI turns by model \(24 h\)<\/td><td>gpt-test 3<\/td>/);
  assert.match(opsPanel({ 'Skips (24 h)': {} }), /<td>Skips \(24 h\)<\/td><td>none<\/td>/);
});

test('the Website and back office switches: each shows its state and offers the opposite', () => {
  const all = { web_chat_enabled: true, ad_data_enabled: true, telegram_handoff: false, daily_summary: true };
  const html = teamPage({ me: OWNER, users: [OWNER], controls: all, telegramReady: false });
  assert.match(html, /<h2[^>]*>Website and back office<\/h2>/);
  assert.match(html, /name="web_chat_enabled" value="0"/);
  assert.match(html, /Turn the website chat off/);
  assert.match(html, /name="ad_data_enabled" value="0"/);
  // True to lib/fanout.mjs: leads, WhatsApp clicks and stage moves; GA4 on analytics consent, the ad platforms on ads consent.
  assert.ok(html.includes(esc('On. The server tells the ad platforms set up on it, such as Meta, Google Analytics and TikTok, about leads, WhatsApp clicks and how leads progress, only for visitors whose cookie choice allows it, so the ads learn what works.')));
  assert.doesNotMatch(html, /accepted ad cookies/);
  assert.match(html, /name="telegram_handoff" value="1"/);
  assert.match(html, /not set up on the server yet/);
  assert.match(html, /name="daily_summary" value="0"/);
  const none = teamPage({ me: OWNER, users: [OWNER] });
  for (const key of Object.keys(all)) assert.match(none, new RegExp(`name="${key}" value="1"`), `${key}: missing = off`);
  assert.match(teamPage({ me: OWNER, users: [OWNER], controls: { web_chat_enabled: 'yes' } }), /name="web_chat_enabled" value="1"/, 'only a real true is on');
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER], telegramReady: true }), /not set up on the server yet/);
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
  assert.match(teamPage({ me: OWNER, users: [OWNER], who: 'junk' }), /<h1>Team<\/h1>/, 'a who that is not an object draws no line');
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
  assert.match(html, /<h1>Stop everything\?<\/h1>/);
  assert.match(html, /<li>The AI assistant on WhatsApp, chats under test included<\/li><li>Website AI chat<\/li>/);
  assert.doesNotMatch(html, /Bona Reach|Viewing bookings/, 'a switch already off is not listed');
  assert.match(html, /action="\/v1\/admin\/stop-all"/);
  assert.match(html, /name="_dash" value="1"/);
  assert.match(html, /name="confirm" value="stop"/);
  assert.match(html, /href="\/dashboard\/team">Cancel</);
  assert.match(html, /Not changed: website forms \(leads are still saved\), Sending, notes to your WhatsApp/);
  assert.match(html, /jobs on your PC/);
  assert.doesNotMatch(html, /keeps answering|Stop the Dana test here/, 'chats under test do not keep going');
  // The assistant off by hand still answers the chats under test: Stop everything stops them, and says so.
  assert.match(stopAllPage({ me: OWNER, on: ['web_chat_enabled'], tests: 2 }), /<li>Website AI chat<\/li><li>The AI assistant on the 2 chats under test<\/li>/);
  assert.match(stopAllPage({ me: OWNER, on: [], tests: 1 }), /This turns off at once:<\/p><ul><li>The AI assistant on the 1 chat under test<\/li><\/ul>/);
  assert.doesNotMatch(stopAllPage({ me: OWNER, on: ['dana_enabled'], tests: 2 }), /on the 2 chats/, 'the assistant item already says it');
  assert.match(stopAllPage({ me: OWNER, on: [] }), /Nothing on its list is on right now/);
  assert.match(stopAllPage({ me: OWNER, on: ['<b>'] }), /<li>&lt;b&gt;<\/li>/, 'an unknown key is escaped');
  assert.match(TEAM_OK.stopped, /Every switch on the Stop everything list is off, and the AI assistant answers no chat, chats under test included\./);
  assert.doesNotMatch(TEAM_OK.stopped, /chats under test (and|are not)/);
  const team = teamPage({ me: OWNER, users: [OWNER] });
  assert.match(team, /<a href="\/dashboard\/team\/stop-all"[^>]*>Stop everything<\/a>/);
  assert.match(teamPage({ me: OWNER, users: [OWNER], ok: 'stopped' }), /Every switch on the Stop everything list is off/);
});

test('the AI assistant row after Stop everything: off for every chat, chats under test included', () => {
  const html = teamPage({ me: OWNER, users: [OWNER], danaEnabled: false, danaStopped: true, danaTests: 2, danaConfigured: true });
  assert.match(html, /Off\. The AI assistant answers nobody on WhatsApp, chats under test included, until you turn it on here\./);
  assert.doesNotMatch(html, /except 2 chats under test/);
  assert.match(teamPage({ me: OWNER, users: [OWNER], danaEnabled: false, danaTests: 2, danaConfigured: true }), /except 2 chats under test/, 'off by hand: as before');
  assert.match(teamPage({ me: OWNER, users: [OWNER], danaEnabled: true, danaStopped: true, danaConfigured: true }), /On\. The AI assistant answers/, 'on wins');
});

test('the AI spend limits: the stop in force, the server ceiling and the spend, one form each to the owner-only route', () => {
  const html = teamPage({ me: OWNER, users: [OWNER], limits: { dayStop: 5, monthStop: 300, dayCeiling: 20, monthCeiling: 300, daySet: 5, monthSet: null, spentToday: 0.5, spentMonth: 12.345 } });
  assert.match(html, /<h2[^>]*>AI spend limits<\/h2>/);
  assert.match(html, /stops at \$5;/);
  assert.match(html, /stops at \$300 \(the server’s ceiling\)/);
  assert.match(html, /Per day: stops at \$5; the server’s ceiling is \$20\. Spent today: \$0\.50\./);
  assert.match(html, /Per month: stops at \$300 \(the server’s ceiling\)\. Spent this month: \$12\.35\./);
  assert.match(html, /<form method="post" action="\/v1\/admin\/limits"[^>]*>\s*<input type="hidden" name="_dash" value="1">/);
  assert.match(html, /name="brain_day_stop_usd" inputmode="numeric" maxlength="6" dir="ltr" value="5" placeholder="20"/);
  assert.match(html, /name="brain_month_stop_usd" inputmode="numeric" maxlength="6" dir="ltr" value="" placeholder="300"/);
  assert.match(html, /0 stops the AI now\./);
  assert.ok(html.indexOf('AI spend limits') < html.indexOf('Go-live switches'), 'before the go-live switches');
  // A saved value above a lowered ceiling, a fractional env ceiling, and spend that cannot be read.
  const odd = teamPage({ me: OWNER, users: [OWNER], limits: { dayStop: 2.5, monthStop: 50, dayCeiling: 2.5, monthCeiling: 50, daySet: 3, monthSet: 900, spentToday: null, spentMonth: undefined } });
  assert.match(odd, /Per day: stops at \$2\.50 \(the server’s ceiling; your \$3 is above it\)\. Spent today: not known\./);
  assert.match(odd, /Per month: stops at \$50 \(the server’s ceiling; your \$900 is above it\)\. Spent this month: not known\./);
  // No limits (routes built without them): no section, nothing else changes.
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER] }), /AI spend limits|\/v1\/admin\/limits/);
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER], limits: 'x' }), /AI spend limits/);
  assert.equal(TEAM_OK.limit, 'Limit saved. It applies from the next AI answer.');
});

test('Part D fix round 1: the AI spend limits say what they cover, that the website chat on Retell is not covered, and when they are checked', () => {
  const base = { dayStop: 20, monthStop: 300, dayCeiling: 20, monthCeiling: 300, daySet: null, monthSet: null, spentToday: 1, spentMonth: 2 };
  const onBrain = teamPage({ me: OWNER, users: [OWNER], limits: { ...base, webChatBrain: true } });
  assert.match(onBrain, /These limits cover the Bona AI: WhatsApp answers, Bona Reach, email sorting, and the website chat when it runs on the AI\./);
  assert.match(onBrain, /the website chat asks visitors to write on WhatsApp\. The website chat stops at half of each limit, so WhatsApp keeps the rest\./);
  assert.doesNotMatch(onBrain, /runs on Retell/);
  assert.match(onBrain, /The limit is checked before every AI request: one that could pass the limit is not sent, so the AI stops a little before it\./);
  for (const flag of [false, undefined, 'yes']) {
    const onRetell = teamPage({ me: OWNER, users: [OWNER], limits: { ...base, webChatBrain: flag } });
    assert.match(onRetell, /The website chat runs on Retell now; this limit does not cover it\./, String(flag));
    assert.doesNotMatch(onRetell, /website chat asks visitors|stops at half of each limit/, String(flag));
  }
});
