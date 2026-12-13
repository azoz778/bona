/**
 * Passkeys on the pages (2026-12-13 spec §3.2-§3.4): the Desk's offer, the Setup page's own list, the People tab's
 * lists, and the login page's button. No inline script anywhere, everything escaped, the buttons hidden until our own
 * script finds a browser that can make a passkey.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loginPage, overviewPage, integrationsPage, passkeyList, MESSAGES, STYLE } from '../lib/dashboard/render.mjs';
import { teamPage, TEAM_OK } from '../lib/dashboard/render-team.mjs';

const OWNER = { user_id: 'USR-o', name: 'Abdulaziz Zidan', role: 'owner', phone_e164: '966593296933', active: 1, last_login: null };
const STAFF = { user_id: 'USR-s', name: 'Sara <b>', role: 'staff', phone_e164: '966500000001', active: 1, last_login: null };
const T = Date.UTC(2026, 11, 13, 1, 5); // 04:05 Riyadh
const KEY = { cred_id: 'cred_A-1"<x>', label: 'iPhone <script>', created: T, last_used: null };
const KEY2 = { cred_id: 'credB', label: 'Windows PC', created: T, last_used: T + 3_600_000 };
/** Our own two scripts, as the layout writes them; anything else that looks like a script is a failure. */
const ownScriptsOnly = (html) => !/<script/i.test(html
  .split('<script src="/dashboard/app.js" defer></script>').join('')
  .split('<script src="/dashboard/login.js" defer></script>').join(''));
const noHandlers = (html) => !/\son[a-z]+\s*=|javascript:/i.test(html);

const desk = (over = {}) => overviewPage({
  daily: [], sources: [], matchQuality: [], responseTimes: null, pipeline: [], days: 14, me: OWNER, now: T, ...over,
});
const setup = (over = {}) => integrationsPage({ keys: [], fanout: null, retell: 'ok', poller: null, lastAccepted: {}, db: { ok: true }, me: STAFF, ...over });

test('C5 passkeyList: label, added and last used in Riyadh time, one Remove form each with the marker, the id and where it came from', () => {
  const html = passkeyList([KEY, KEY2], { from: 'people' });
  assert.match(html, /iPhone &lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /added 2026-12-13 04:05 Riyadh time · never used/);
  assert.match(html, /added 2026-12-13 04:05 Riyadh time · last used 2026-12-13 05:05 Riyadh time/);
  const forms = html.match(/<form [^>]*>[\s\S]*?<\/form>/g) ?? [];
  assert.equal(forms.length, 2);
  assert.match(forms[0], /^<form method="post" action="\/v1\/admin\/passkeys\/remove"/);
  assert.match(forms[0], /<input type="hidden" name="_dash" value="1">/);
  assert.match(forms[0], /<input type="hidden" name="cred" value="cred_A-1&quot;&lt;x&gt;">/);
  assert.match(forms[0], /<input type="hidden" name="from" value="people">/);
  assert.match(forms[0], />Remove<\/button>/);
  assert.match(passkeyList([KEY2], { from: 'setup' }), /name="from" value="setup"/);
  assert.match(passkeyList([KEY2], { from: 'https://evil.example' }), /name="from" value="setup"/, 'anything else is Setup');
  assert.equal(passkeyList([], { from: 'people' }), '<p class="muted">No Face ID yet.</p>');
  assert.equal(passkeyList(null, { from: 'people' }), '<p class="muted">No Face ID yet.</p>');
  assert.ok(noHandlers(html));
});

test('C5 the Desk offers Face ID only when asked to (no passkey, not put off): hidden until app.js finds a browser that can, with a no-JS "Not now"', () => {
  const offer = desk({ pkOffer: true });
  const card = /<div class="card cp pkoffer" id="pk-offer" data-pk-offer hidden>([\s\S]*?)<\/div>/.exec(offer)?.[1];
  assert.ok(card, 'the card, hidden');
  assert.match(card, /Use Face ID or fingerprint next time\?/);
  assert.match(card, /<button type="button" data-pk-add>Yes, set it up<\/button>/);
  assert.match(card, /<form method="post" action="\/dashboard\/pk-later"[^>]*><input type="hidden" name="_dash" value="1"><button type="submit"[^>]*>Not now<\/button><\/form>/);
  assert.match(card, /<p class="muted" data-pk-msg role="status" hidden><\/p>/);
  assert.ok(offer.indexOf('id="pk-offer"') < offer.indexOf('class="kpis"'), 'at the top of the Desk');
  assert.ok(ownScriptsOnly(offer) && noHandlers(offer));
  for (const v of [false, undefined, 1, 'yes']) assert.doesNotMatch(desk({ pkOffer: v }), /pk-offer|data-pk-add/, String(v));
});

test('C5 the Setup page: a Face ID section with the member\'s own passkeys, Remove back to Setup, and a hidden add button; the flash says what happened', () => {
  const html = setup({ passkeys: [KEY] });
  const at = html.indexOf('<h2>Face ID and fingerprint</h2>');
  assert.ok(at > 0, 'the section');
  assert.ok(at < html.indexOf('<h2>Keys</h2>'), 'first on the page: for staff it is the reason to come here');
  assert.match(html, /iPhone &lt;script&gt;/);
  assert.match(html, /name="from" value="setup"/);
  assert.match(html, /<button type="button" data-pk-add hidden>Add Face ID on this device<\/button>/);
  assert.match(html, /<p class="muted" data-pk-msg role="status" hidden><\/p>/);
  assert.match(setup({ passkeys: [] }), /No Face ID yet\./);
  assert.match(setup(), /No Face ID yet\./, 'nothing passed is none');
  assert.match(setup({ ok: 'passkey_added' }), /<div class="ok">Face ID is set up on this device\.<\/div>/);
  assert.match(setup({ ok: 'passkey_removed' }), /<div class="ok">Removed\.<\/div>/);
  assert.match(setup({ error: 'passkey_not_found' }), new RegExp(`<div class="err">${MESSAGES.passkey_not_found.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</div>`));
  for (const odd of ['constructor', 'added', '<b>']) assert.doesNotMatch(setup({ ok: odd, error: odd }), /class="(ok|err)"/, odd);
  assert.ok(ownScriptsOnly(html) && noHandlers(html));
});

test('C5 the People tab lists each active member\'s passkeys under their row with Remove back to People, or "No Face ID yet"', () => {
  const html = teamPage({
    me: OWNER, tab: 'people', users: [OWNER, STAFF, { ...STAFF, user_id: 'USR-x', name: 'Gone', active: 0 }],
    passkeys: { 'USR-o': [KEY2], 'USR-s': [] },
  });
  const rows = html.match(/<tr class="pkrow">[\s\S]*?<\/tr>/g) ?? [];
  assert.equal(rows.length, 2, 'one sub-row per active member');
  assert.match(rows[0], /Windows PC/);
  assert.match(rows[0], /name="from" value="people"/);
  assert.match(rows[0], /name="cred" value="credB"/);
  assert.match(rows[1], /No Face ID yet\./);
  assert.doesNotMatch(teamPage({ me: OWNER, tab: 'switches', users: [OWNER], passkeys: { 'USR-o': [KEY2] } }), /class="pkrow"|credB/, 'only on People');
  assert.equal(TEAM_OK.passkey_removed, 'Removed.');
  assert.equal(TEAM_OK.passkey_added, 'Face ID is set up on this device.');
  assert.match(teamPage({ me: OWNER, tab: 'people', users: [OWNER], ok: 'passkey_removed' }), /<div class="ok">Removed\.<\/div>/);
  assert.match(teamPage({ me: OWNER, tab: 'people', users: [OWNER], error: 'passkey_not_found' }), /<div class="err">/);
  assert.ok(ownScriptsOnly(html) && noHandlers(html));
});

test('the People tab\'s "Last login" is Riyadh time, like the Face ID row under it: a sign-in by passkey reads the same in both', () => {
  // 01:05 UTC is 04:05 in Riyadh: the member signed in with the passkey added then.
  const html = teamPage({
    me: OWNER, tab: 'people', users: [OWNER, { ...STAFF, last_login: T }],
    passkeys: { 'USR-s': [{ cred_id: 'credS', label: 'iPhone', created: T - 60_000, last_used: T }] },
  });
  const row = /<tr><td dir="auto"><bdi>Sara &lt;b&gt;<\/bdi><\/td>[\s\S]*?<\/tr>/.exec(html)?.[0] ?? '';
  assert.match(row, /<td>2026-12-13 04:05 Riyadh time<\/td>/, 'Last login, shifted and labelled');
  assert.doesNotMatch(row, /01:05/, 'never the UTC clock');
  assert.match(html, /last used 2026-12-13 04:05 Riyadh time/, 'the passkey row says the same time');
  assert.match(html, /<td dir="auto"><bdi>Abdulaziz Zidan<\/bdi> <span class="muted">\(you\)<\/span><\/td>[\s\S]*?<td>—<\/td>/, 'never signed in: a dash');
  for (const odd of [null, 0, '', 'soon', Number.NaN]) {
    const page = teamPage({ me: OWNER, tab: 'people', users: [OWNER, { ...STAFF, last_login: odd }] });
    assert.doesNotMatch(page, /Riyadh time<\/td>/, String(odd));
  }
});

test('the Desk header under "Desk" is the owner\'s clock (Riyadh), short form, never UTC', () => {
  const header = (now) => /<h1>Desk<\/h1><div class="cr">([^<]*)<\/div>/.exec(desk({ now }))?.[1];
  // 01:05 UTC is 04:05 in Riyadh; 16:26 UTC is 19:26 (the time the owner saw as 16:26); 22:30 UTC is already tomorrow.
  assert.equal(header(T), '2026-12-13 04:05');
  assert.equal(header(Date.UTC(2026, 11, 13, 16, 26)), '2026-12-13 19:26');
  assert.equal(header(Date.UTC(2026, 11, 13, 22, 30)), '2026-12-14 01:30');
});

test('C5 the login page, both steps: a hidden "Sign in with Face ID or fingerprint" button, a hidden message, and login.js as its one script', () => {
  for (const page of [loginPage({ step: 'request' }), loginPage({ step: 'code' }), loginPage({ step: 'code', match: 42 })]) {
    assert.match(page, /<button type="button" id="pk-signin" class="alt" hidden>Sign in with Face ID or fingerprint<\/button>/);
    assert.match(page, /<div class="pkmsg" id="pk-msg" role="status" hidden><\/div>/);
    assert.equal((page.match(/<script\b[^>]*>/g) ?? []).join('|'), '<script src="/dashboard/login.js" defer>', 'one script, ours, no inline code');
    assert.ok(noHandlers(page));
    assert.doesNotMatch(page, /name="bona-push-key"|src="\/dashboard\/app\.js"/, 'never the signed-in script');
  }
  assert.doesNotMatch(loginPage({ step: 'request' }), /data-wait/, 'the wait box only on a live code step');
});

test('the code step\'s wait box has its own class: the leads board\'s round `.wait` pill never draws an oval through it', () => {
  const page = loginPage({ step: 'code', match: 42 });
  const box = /<div class="([^"]*)" data-wait="\/dashboard\/login\/wait">/.exec(page);
  assert.ok(box, 'the wait box, found by login.js by its data-wait');
  assert.equal(box[1], 'waitbox');
  assert.doesNotMatch(page.replace(/<style>[\s\S]*?<\/style>/, ''), /class="(?:[^"]*\s)?wait(?:\s[^"]*)?"/, 'nothing on the login page carries the pill class');
  const rules = [...STYLE.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  const own = rules.filter((r) => /\.waitbox(?![\w-])/.test(r.sel));
  assert.ok(own.length > 0, 'the box keeps its layout rule');
  assert.match(own.map((r) => r.body).join(';'), /border-top:1px solid var\(--bd\)/);
  for (const r of own) assert.doesNotMatch(r.body, /border-radius|white-space:nowrap|padding:2px 7px/, `${r.sel}: nothing that rounds it`);
  assert.ok(!rules.some((r) => /\.login \.wait(?![\w-])/.test(r.sel)), 'no rule left for the old name');
  // The pill itself is unchanged for the leads board.
  assert.ok(rules.some((r) => r.sel === '.wait' && /border-radius:99px/.test(r.body)));
});
