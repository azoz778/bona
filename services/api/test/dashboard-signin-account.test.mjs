/**
 * My devices through the real routes (2026-12-13 easy-staff-sign-in design §8): every person's own sessions, Face IDs
 * and linked accounts, and what they may change: only their own, behind our origin and the write marker.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withSignin, devValue, sha256, UA, STAFF_PHONE, OWNER_PHONE, MARK } from './helpers/signin-harness.mjs';

const G = 'https://accounts.google.com';

test('M8-1 signed out: to the login page; signed in (staff too): my sessions with "this device", Face ID, my accounts and Connect links; the menu has My devices', async () => {
  await withSignin(async (h) => {
    const out = await h.get('/dashboard/account');
    assert.equal(out.status, 302);
    assert.equal(out.headers.get('location'), '/dashboard/login');
    const phone = await h.login(STAFF_PHONE, { dev: devValue('a'), ua: UA.iphone });
    h.tick(60_000);
    const pc = await h.login(STAFF_PHONE, { dev: devValue('b'), ua: UA.windows });
    await h.login(OWNER_PHONE, { dev: devValue('c') });
    h.routes.signin.accounts.link({ provider: 'google', iss: G, sub: 's1', userId: h.staff.user_id, email: 'sara@gmail.com' });
    h.routes.signin.accounts.link({ provider: 'google', iss: G, sub: 's9', userId: h.owner.user_id, email: 'owner@gmail.com' });
    const res = await h.get('/dashboard/account', { cookies: [pc.session] });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<h1>My devices<\/h1>/);
    assert.match(html, /href="\/dashboard\/account" aria-current="page"/);
    const items = [...html.matchAll(/<li><b>([^<]+)<\/b>( <span class="sgntag">This device<\/span>)?<span class="muted">([^<]+)<\/span>/g)];
    assert.deepEqual(items.slice(0, 2).map((m) => [m[1], Boolean(m[2]), m[3].split(' · ')[0]]), [['Chrome on Windows', true, 'WhatsApp code'], ['Safari on iPhone', false, 'WhatsApp code']]);
    const [, , other] = h.sessionRows(h.staff.user_id).map((r) => r.sid).concat([]);
    assert.equal(other, undefined, 'two sessions of mine only');
    const sidOf = (token) => h.db.db.prepare('SELECT sid FROM auth_sessions WHERE token_hash = ?').get(sha256(token)).sid;
    assert.match(html, new RegExp(`name="sid" value="${sidOf(phone.token)}"`));
    assert.doesNotMatch(html, new RegExp(`name="sid" value="${sidOf(pc.token)}"`), 'no sign-out button on this device');
    assert.match(html, /Sign out all other devices/);
    assert.match(html, /data-pk-add data-pk-back="account" hidden/);
    assert.match(html, /<b>Google<\/b><span class="muted">sara@gmail\.com · added/);
    assert.doesNotMatch(html, /owner@gmail\.com/, 'never someone else\'s');
    for (const n of ['google', 'zoho', 'microsoft']) assert.match(html, new RegExp(`href="/dashboard/login/oauth/${n}/start\\?mode=link"`));
    assert.ok(phone);
  });
  await withSignin(async (h) => {
    const { session } = await h.login(STAFF_PHONE, { dev: devValue('a') });
    const html = await (await h.get('/dashboard/account', { cookies: [session] })).text();
    assert.doesNotMatch(html, /oauth\/.*\/start\?mode=link/, 'no provider configured: no Connect');
    assert.doesNotMatch(html, /Sign out all other devices/, 'only this device');
  }, { providers: [] });
});

test('M8-2 sign out one of my sessions by its sid; another person\'s sid is 404 and nothing changes; every write needs origin + marker', async () => {
  await withSignin(async (h) => {
    const phone = await h.login(STAFF_PHONE, { dev: devValue('a') });
    const pc = await h.login(STAFF_PHONE, { dev: devValue('b') });
    const owner = await h.login(OWNER_PHONE, { dev: devValue('c') });
    const sidOf = (token) => h.db.db.prepare('SELECT sid FROM auth_sessions WHERE token_hash = ?').get(sha256(token)).sid;
    assert.equal((await h.postJson('/v1/admin/account/signout', { sid: sidOf(owner.token) }, { cookies: [pc.session] })).status, 404);
    assert.equal(h.sessionRows(h.owner.user_id).length, 1);
    assert.equal((await h.postJson('/v1/admin/account/signout', { sid: sidOf(phone.token) }, { cookies: [pc.session], headers: {} })).status, 403, 'no marker');
    assert.equal((await h.postJson('/v1/admin/account/signout', { sid: sidOf(phone.token) }, { cookies: [pc.session], headers: { ...MARK, Origin: 'https://evil.example' } })).status, 403);
    assert.equal((await h.postJson('/v1/admin/account/signout', { sid: sidOf(phone.token) })).status, 401);
    assert.equal(h.sessionRows(h.staff.user_id).length, 2);
    const form = await h.postForm('/v1/admin/account/signout', { _dash: '1', sid: sidOf(phone.token) }, { cookies: [pc.session] });
    assert.equal(form.status, 303);
    assert.equal(form.headers.get('location'), '/dashboard/account?ok=signed_out');
    assert.deepEqual(h.sessionRows(h.staff.user_id).map((r) => r.token_hash), [sha256(pc.token)]);
    assert.deepEqual(h.auditRows('session_signout').map((r) => [r.user_id, r.target, r.meta]), [[h.staff.user_id, h.staff.user_id, { count: 1 }]]);
    const again = await h.postForm('/v1/admin/account/signout', { _dash: '1', sid: '0'.repeat(24) }, { cookies: [pc.session] });
    assert.equal(again.headers.get('location'), '/dashboard/account?error=session_not_found');
  });
});

test('M8-3 sign out all other devices keeps this one; their phone alerts go too', async () => {
  await withSignin(async (h) => {
    const a = await h.login(STAFF_PHONE, { dev: devValue('a') });
    const b = await h.login(STAFF_PHONE, { dev: devValue('b') });
    const c = await h.login(STAFF_PHONE, { dev: devValue('c') });
    await h.login(OWNER_PHONE, { dev: devValue('d') });
    const res = await h.postForm('/v1/admin/account/signout-others', { _dash: '1' }, { cookies: [b.session] });
    assert.equal(res.headers.get('location'), '/dashboard/account?ok=signed_out_others');
    assert.deepEqual(h.sessionRows(h.staff.user_id).map((r) => r.token_hash), [sha256(b.token)]);
    assert.equal(h.sessionRows(h.owner.user_id).length, 1);
    assert.equal((await h.get('/dashboard', { cookies: [a.session] })).status, 302);
    assert.equal((await h.get('/dashboard', { cookies: [c.session] })).status, 302);
    assert.deepEqual(h.auditRows('session_signout')[0].meta, { count: 2 });
  });
});

test('M8-4 remove a linked account: my own only (another\'s is 403 for staff); an owner anyone\'s, back to People', async () => {
  await withSignin(async (h) => {
    const accounts = h.routes.signin.accounts;
    accounts.link({ provider: 'google', iss: G, sub: 's1', userId: h.staff.user_id, email: 'sara@gmail.com' });
    accounts.link({ provider: 'zoho', iss: 'https://accounts.zoho.com', sub: 'z1', userId: h.owner.user_id });
    const [mine] = accounts.identitiesOf(h.staff.user_id);
    const [ownerId] = accounts.identitiesOf(h.owner.user_id);
    const staff = await h.login(STAFF_PHONE, { dev: devValue('a') });
    assert.equal((await h.postJson('/v1/admin/account/identity/remove', { id: ownerId.id }, { cookies: [staff.session] })).status, 403);
    assert.equal(accounts.identitiesOf(h.owner.user_id).length, 1);
    const own = await h.postForm('/v1/admin/account/identity/remove', { _dash: '1', id: String(mine.id) }, { cookies: [staff.session] });
    assert.equal(own.headers.get('location'), '/dashboard/account?ok=identity_removed');
    assert.equal(accounts.identitiesOf(h.staff.user_id).length, 0);
    assert.deepEqual(h.auditRows('identity_remove').map((r) => [r.user_id, r.target, r.meta]), [[h.staff.user_id, h.staff.user_id, { provider: 'google' }]]);
    accounts.link({ provider: 'google', iss: G, sub: 's2', userId: h.staff.user_id });
    const [again] = accounts.identitiesOf(h.staff.user_id);
    const owner = await h.login(OWNER_PHONE, { dev: devValue('b') });
    const byOwner = await h.postForm('/v1/admin/account/identity/remove', { _dash: '1', id: String(again.id), from: 'people', user: h.staff.user_id }, { cookies: [owner.session] });
    assert.equal(byOwner.headers.get('location'), '/dashboard/team/people?ok=identity_removed');
    assert.equal(accounts.identitiesOf(h.staff.user_id).length, 0);
    assert.equal(h.auditRows('identity_remove')[0].target, h.staff.user_id);
  });
});

test('M8-5 a Face ID removed from My devices comes back to My devices', async () => {
  await withSignin(async (h) => {
    const staff = await h.login(STAFF_PHONE, { dev: devValue('a') });
    h.db.db.prepare("INSERT INTO passkeys (cred_id, user_id, public_key, alg, sign_count, label, created) VALUES ('Y3JlZA', ?, 'k', -7, 0, 'Safari on iPhone', 1)").run(h.staff.user_id);
    const html = await (await h.get('/dashboard/account', { cookies: [staff.session] })).text();
    assert.match(html, /<input type="hidden" name="from" value="account">/);
    const res = await h.postForm('/v1/admin/passkeys/remove', { _dash: '1', cred: 'Y3JlZA', from: 'account' }, { cookies: [staff.session] });
    assert.equal(res.headers.get('location'), '/dashboard/account?ok=passkey_removed');
  });
});
