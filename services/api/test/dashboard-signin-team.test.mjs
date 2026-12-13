/**
 * The owner's sign-in tools on the Team page (2026-12-13 easy-staff-sign-in design §4, §8, §9): each member's sign-in
 * part on People (last sign-in, devices, Sign out everywhere, linked accounts, sign-in emails) and the Sign-ins tab.
 * All of it is the owner's alone.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withSignin, devValue, UA, STAFF_PHONE, OWNER_PHONE, MARK } from './helpers/signin-harness.mjs';

const G = 'https://accounts.google.com';
/** The People tab's sub-row of one member: from their name to the next member's row. */
const partOf = (html, name) => {
  const at = html.indexOf(`<bdi>${name}</bdi>`);
  const end = html.indexOf('</tr>', html.indexOf('<tr class="pkrow">', at));
  return html.slice(at, end);
};

test('T8-1 People: each active member\'s last sign-in and how, devices, Sign out everywhere (not on my own row), accounts with Remove, emails', async () => {
  await withSignin(async (h) => {
    await h.login(STAFF_PHONE, { dev: devValue('a'), ua: UA.iphone });
    await h.login(STAFF_PHONE, { dev: devValue('b'), ua: UA.windows });
    const owner = await h.login(OWNER_PHONE, { dev: devValue('c') });
    h.routes.signin.accounts.link({ provider: 'google', iss: G, sub: 's1', userId: h.staff.user_id, email: 'sara@gmail.com' });
    h.routes.signin.accounts.setEmails(h.staff.user_id, ['sara@company.example']);
    const html = await (await h.get('/dashboard/team/people', { cookies: [owner.session] })).text();
    const sara = partOf(html, 'Sara');
    assert.match(sara, /Last sign-in \d{1,2} [A-Z][a-z]{2} \d{2}:\d{2} Riyadh time, WhatsApp code · signed in on 2 devices/);
    assert.match(sara, new RegExp(`<a href="/dashboard/team/people/${h.staff.user_id}/signout">Sign out everywhere</a>`));
    assert.match(sara, /<b>Google<\/b><span class="muted">sara@gmail\.com · added/);
    assert.match(sara, /action="\/v1\/admin\/account\/identity\/remove"[\s\S]*?name="from" value="people"/);
    assert.match(sara, new RegExp(`action="/v1/admin/team/${h.staff.user_id}/emails"`));
    assert.match(sara, /name="email1"[^>]*value="sara@company\.example"/);
    assert.match(sara, /name="email2"[^>]*value=""/);
    const me = partOf(html, 'Abdulaziz');
    assert.match(me, /signed in on 1 device</);
    assert.doesNotMatch(me, /Sign out everywhere/, 'my own devices are on My devices');
    assert.doesNotMatch(await (await h.get('/dashboard/team/switches', { cookies: [owner.session] })).text(), /Sign-in emails/);
  });
});

test('T8-2 sign-in emails: owner only, origin + marker; saved with audit; bad, too many and taken change nothing', async () => {
  await withSignin(async (h) => {
    const owner = await h.login(OWNER_PHONE, { dev: devValue('a') });
    const staff = await h.login(STAFF_PHONE, { dev: devValue('b') });
    const path = `/v1/admin/team/${h.staff.user_id}/emails`;
    assert.equal((await h.postJson(path, { email1: 'x@y.example' }, { cookies: [staff.session] })).status, 403);
    assert.equal((await h.postJson(path, { email1: 'x@y.example' }, { cookies: [owner.session], headers: {} })).status, 403, 'no marker');
    assert.equal((await h.postJson(path, { email1: 'x@y.example' }, { cookies: [owner.session], headers: { ...MARK, Origin: 'https://evil.example' } })).status, 403);
    assert.deepEqual(h.routes.signin.accounts.emailsOf(h.staff.user_id), []);
    const ok = await h.postForm(path, { _dash: '1', email1: ' Sara@Company.Example ', email2: '', email3: 'sara@gmail.com' }, { cookies: [owner.session] });
    assert.equal(ok.headers.get('location'), '/dashboard/team/people?ok=signin_emails');
    assert.deepEqual(h.routes.signin.accounts.emailsOf(h.staff.user_id), ['sara@company.example', 'sara@gmail.com']);
    assert.deepEqual(h.auditRows('signin_emails').map((r) => [r.user_id, r.target, r.meta]), [[h.owner.user_id, h.staff.user_id, { count: 2 }]]);
    assert.match(await (await h.get('/dashboard/team/people?ok=signin_emails', { cookies: [owner.session] })).text(), /<div class="ok">Sign-in emails saved\.<\/div>/);
    const bad = await h.postForm(path, { _dash: '1', email1: 'not an email' }, { cookies: [owner.session] });
    assert.equal(bad.headers.get('location'), '/dashboard/team/people?error=bad_email');
    const taken = await h.postForm(`/v1/admin/team/${h.owner.user_id}/emails`, { _dash: '1', email1: 'sara@gmail.com' }, { cookies: [owner.session] });
    assert.equal(taken.headers.get('location'), '/dashboard/team/people?error=email_taken');
    assert.match(await (await h.get('/dashboard/team/people?error=email_taken', { cookies: [owner.session] })).text(), /already a sign-in email of another active person/);
    assert.deepEqual(h.routes.signin.accounts.emailsOf(h.staff.user_id), ['sara@company.example', 'sara@gmail.com'], 'unchanged');
    assert.equal((await h.postJson('/v1/admin/team/USR-nobody/emails', { email1: 'a@b.example' }, { cookies: [owner.session] })).status, 404);
  });
});

test('T8-3 Sign out everywhere: a confirm page, then POST ends every session of that member only; audit by id', async () => {
  await withSignin(async (h) => {
    const owner = await h.login(OWNER_PHONE, { dev: devValue('a') });
    const s1 = await h.login(STAFF_PHONE, { dev: devValue('b') });
    const s2 = await h.login(STAFF_PHONE, { dev: devValue('c') });
    const confirm = `/dashboard/team/people/${h.staff.user_id}/signout`;
    assert.equal((await h.get(confirm, { cookies: [s1.session] })).status, 403);
    assert.equal((await h.get('/dashboard/team/people/USR-nobody/signout', { cookies: [owner.session] })).status, 404);
    const page = await (await h.get(confirm, { cookies: [owner.session] })).text();
    assert.match(page, /<bdi>Sara<\/bdi> is signed in on 2 devices\./);
    assert.match(page, new RegExp(`action="/v1/admin/team/${h.staff.user_id}/signout-all"`));
    assert.equal(h.sessionRows(h.staff.user_id).length, 2, 'the page changes nothing');
    const post = `/v1/admin/team/${h.staff.user_id}/signout-all`;
    assert.equal((await h.postForm(post, { _dash: '1' }, { cookies: [s1.session] })).status, 403);
    assert.equal((await h.postForm(post, {}, { cookies: [owner.session] })).status, 403, 'no marker');
    const res = await h.postForm(post, { _dash: '1' }, { cookies: [owner.session] });
    assert.equal(res.headers.get('location'), '/dashboard/team/people?ok=signed_out_all');
    assert.equal(h.sessionRows(h.staff.user_id).length, 0);
    assert.equal(h.sessionRows(h.owner.user_id).length, 1);
    for (const s of [s1, s2]) assert.equal((await h.get('/dashboard', { cookies: [s.session] })).status, 302);
    assert.deepEqual(h.auditRows('session_signout').map((r) => [r.user_id, r.target, r.meta]), [[h.owner.user_id, h.staff.user_id, { count: 2, everywhere: true }]]);
    assert.equal(h.db.db.prepare('SELECT active FROM users WHERE user_id = ?').get(h.staff.user_id).active, 1, 'still on the team');
  });
});

test('T9-1 Sign-ins tab: owner only; newest first with name or "unknown", how, result, device; person and failed filters', async () => {
  await withSignin(async (h) => {
    const owner = await h.login(OWNER_PHONE, { dev: devValue('a'), ua: UA.windows });
    h.tick(60_000);
    const staff = await h.login(STAFF_PHONE, { dev: devValue('b'), ua: UA.iphone });
    h.tick(60_000);
    h.routes.signin.history.record({ userId: null, method: 'google', result: 'not_on_team', label: 'Chrome on Windows' });
    h.tick(60_000);
    h.routes.signin.history.record({ userId: h.staff.user_id, method: 'code', result: 'wrong_code', label: 'Safari on iPhone' });
    assert.equal((await h.get('/dashboard/team/signins', { cookies: [staff.session] })).status, 403);
    assert.equal((await h.get('/dashboard/team/signins')).status, 302);
    const html = await (await h.get('/dashboard/team/signins', { cookies: [owner.session] })).text();
    assert.match(html, /<a href="\/dashboard\/team\/signins" aria-current="page">Sign-ins<\/a>/);
    const rows = [...html.matchAll(/<tr><td class="sgnt">[^<]+<\/td><td dir="auto">(.*?)<\/td><td>(.*?)<\/td><td>(.*?)<\/td><td>(.*?)<\/td><\/tr>/g)]
      .map((m) => m.slice(1).map((x) => x.replace(/<[^>]+>/g, '')));
    assert.deepEqual(rows, [
      ['Sara', 'WhatsApp code', 'Wrong code', 'Safari on iPhone'],
      ['unknown', 'Google', 'Not on the team', 'Chrome on Windows'],
      ['Sara', 'WhatsApp code', 'Signed in', 'Safari on iPhone'],
      ['Abdulaziz', 'WhatsApp code', 'Signed in', 'Chrome on Windows'],
    ]);
    const failed = await (await h.get('/dashboard/team/signins?failed=1', { cookies: [owner.session] })).text();
    assert.equal((failed.match(/<tr><td class="sgnt">/g) ?? []).length, 2);
    assert.match(failed, /name="failed" value="1" checked/);
    const sara = await (await h.get(`/dashboard/team/signins?person=${h.staff.user_id}`, { cookies: [owner.session] })).text();
    assert.equal((sara.match(/<tr><td class="sgnt">/g) ?? []).length, 2);
    assert.match(sara, new RegExp(`<option value="${h.staff.user_id}" selected>Sara</option>`));
    const junk = await (await h.get('/dashboard/team/signins?person=USR-nobody&page=-3', { cookies: [owner.session] })).text();
    assert.equal((junk.match(/<tr><td class="sgnt">/g) ?? []).length, 4, 'an unknown person is everyone');
    assert.doesNotMatch(html, /966\d{9}/, 'no phone numbers');
  });
});

test('T9-2 Sign-ins tab: 100 a page with Older and Newer links that keep the filters', async () => {
  await withSignin(async (h) => {
    const owner = await h.login(OWNER_PHONE, { dev: devValue('a') });
    for (let i = 0; i < 120; i += 1) { h.tick(1000); h.routes.signin.history.record({ userId: h.staff.user_id, method: 'code', result: 'wrong_code' }); }
    const q = `person=${h.staff.user_id}&failed=1`;
    const first = await (await h.get(`/dashboard/team/signins?${q}`, { cookies: [owner.session] })).text();
    assert.equal((first.match(/<tr><td class="sgnt">/g) ?? []).length, 100);
    assert.match(first, new RegExp(`<a href="/dashboard/team/signins\\?${q.replace('&', '&amp;')}&amp;page=1">Older</a>`));
    assert.doesNotMatch(first, />Newer</);
    const second = await (await h.get(`/dashboard/team/signins?${q}&page=1`, { cookies: [owner.session] })).text();
    assert.equal((second.match(/<tr><td class="sgnt">/g) ?? []).length, 20);
    assert.match(second, new RegExp(`<a href="/dashboard/team/signins\\?${q.replace('&', '&amp;')}">Newer</a>`));
    assert.doesNotMatch(second, />Older</);
  });
});

test('T8-4 an owner removes a member\'s linked account from People; the flash says so', async () => {
  await withSignin(async (h) => {
    const owner = await h.login(OWNER_PHONE, { dev: devValue('a') });
    h.routes.signin.accounts.link({ provider: 'microsoft', iss: 'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0', sub: 'm1', userId: h.staff.user_id, email: 'sara@outlook.com' });
    const [row] = h.routes.signin.accounts.identitiesOf(h.staff.user_id);
    const res = await h.postForm('/v1/admin/account/identity/remove', { _dash: '1', id: String(row.id), from: 'people', user: h.staff.user_id }, { cookies: [owner.session] });
    assert.equal(res.headers.get('location'), '/dashboard/team/people?ok=identity_removed');
    assert.match(await (await h.get('/dashboard/team/people?ok=identity_removed', { cookies: [owner.session] })).text(), /<div class="ok">Removed\.<\/div>/);
    const gone = await h.postForm('/v1/admin/account/identity/remove', { _dash: '1', id: String(row.id), from: 'people', user: h.staff.user_id }, { cookies: [owner.session] });
    assert.equal(gone.headers.get('location'), '/dashboard/team/people?error=identity_not_found');
    assert.match(await (await h.get('/dashboard/team/people?error=identity_not_found', { cookies: [owner.session] })).text(), /not linked any more/);
  });
});

test('T9-3 the daily cleanup: history past 90 days, spent alert links, OAuth states and QR rows go', async () => {
  await withSignin(async (h) => {
    h.routes.signin.history.record({ userId: h.staff.user_id, method: 'code', result: 'wrong_code' });
    h.routes.signin.qr.create({ label: 'Chrome on Windows' });
    h.db.db.prepare("INSERT INTO oauth_states (state_hash, provider, mode, nonce, verifier, return_path, created, expires) VALUES ('s', 'google', 'signin', 'n', 'v', '/dashboard', 1, 2)").run();
    h.tick(91 * 24 * 3600_000);
    h.routes.signin.history.record({ userId: h.staff.user_id, method: 'code', result: 'ok' });
    const out = h.routes.signin.prune();
    assert.equal(out.qr, 1);
    assert.equal(out.oauth, 1);
    assert.deepEqual(h.db.db.prepare('SELECT result FROM signin_events').all().map((r) => r.result), ['ok']);
    assert.deepEqual(h.routes.signin.prune(), { alerts: 0, oauth: 0, qr: 0, history: 0 });
  });
});

test('T8-5 a stale People page: Remove names the member too, so a reused row id that is now someone else\'s link is not removed', async () => {
  await withSignin(async (h) => {
    const owner = await h.login(OWNER_PHONE, { dev: devValue('a') });
    const accounts = h.routes.signin.accounts;
    const ali = h.team.addUser({ name: 'Ali', phone: '0500000002', role: 'staff' });
    accounts.link({ provider: 'google', iss: 'https://accounts.google.com', sub: 'g1', userId: h.staff.user_id, email: 'sara@gmail.com' });
    // The People page the owner has open: Sara's Remove carries her row id and her id.
    const page = await (await h.get('/dashboard/team/people', { cookies: [owner.session] })).text();
    const [sara] = accounts.identitiesOf(h.staff.user_id);
    assert.ok(page.includes(`name="id" value="${sara.id}"`) && page.includes(`name="user" value="${h.staff.user_id}"`), 'the form names the member');
    // Meanwhile Sara's link goes and Ali connects a new one, which takes the same row id.
    assert.ok(accounts.remove({ id: sara.id, userId: h.staff.user_id }));
    accounts.link({ provider: 'microsoft', iss: 'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0', sub: 'm1', userId: ali.user_id });
    const [alis] = accounts.identitiesOf(ali.user_id);
    assert.equal(alis.id, sara.id, 'SQLite reused the row id');
    const stale = await h.postForm('/v1/admin/account/identity/remove', { _dash: '1', id: String(sara.id), from: 'people', user: h.staff.user_id }, { cookies: [owner.session] });
    assert.equal(stale.headers.get('location'), '/dashboard/team/people?error=identity_not_found');
    assert.equal(accounts.identitiesOf(ali.user_id).length, 1, 'Ali\'s link stays');
    // Without the member's id, from People: nothing either.
    const bare = await h.postForm('/v1/admin/account/identity/remove', { _dash: '1', id: String(alis.id), from: 'people' }, { cookies: [owner.session] });
    assert.equal(bare.headers.get('location'), '/dashboard/team/people?error=identity_not_found');
    // From the owner's own My devices page: only the owner's own.
    const own = await h.postForm('/v1/admin/account/identity/remove', { _dash: '1', id: String(alis.id) }, { cookies: [owner.session] });
    assert.equal(own.headers.get('location'), '/dashboard/account?error=identity_not_found');
    assert.equal(accounts.identitiesOf(ali.user_id).length, 1);
    assert.equal(h.auditRows('identity_remove').length, 0);
  });
});
