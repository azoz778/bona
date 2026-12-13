/**
 * Continue with Google / Zoho / Microsoft through the real routes (2026-12-13 easy-staff-sign-in design §1, §4): the
 * login buttons, start, the callback, who an account is, connecting one from My devices, and every refusal.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withSignin, devValue, sha256, STAFF_PHONE } from './helpers/signin-harness.mjs';
import { createAccounts } from '../lib/dashboard/accounts.mjs';

const accountsOf = (h) => createAccounts({ db: h.db, team: h.team });

test('G1-1 the login page: one button per configured provider, after an "or" line, with the return-to; none configured, none shown', async () => {
  await withSignin(async (h) => {
    const html = await (await h.get('/dashboard/login?next=/dashboard/leads/LEAD-20261213-aaaa0001')).text();
    assert.match(html, /class="or"/);
    for (const [name, label] of [['google', 'Google'], ['zoho', 'Zoho'], ['microsoft', 'Microsoft']]) {
      assert.match(html, new RegExp(`href="/dashboard/login/oauth/${name}/start\\?next=%2Fdashboard%2Fleads%2FLEAD-20261213-aaaa0001"`));
      assert.match(html, new RegExp(`Continue with ${label}`));
    }
    assert.ok(html.indexOf('Send me a code') < html.indexOf('Continue with Google'), 'the code first');
    assert.ok(html.indexOf('pk-signin') < html.indexOf('Continue with Google'), 'Face ID before the providers');
    const code = await (await h.get('/dashboard/login?step=code')).text();
    assert.doesNotMatch(code, /Continue with/, 'only on the first step');
  });
  await withSignin(async (h) => {
    const html = await (await h.get('/dashboard/login')).text();
    assert.match(html, /Continue with Zoho/);
    assert.doesNotMatch(html, /Continue with Google|Continue with Microsoft/);
  }, { providers: ['zoho'] });
  await withSignin(async (h) => {
    const html = await (await h.get('/dashboard/login')).text();
    assert.doesNotMatch(html, /Continue with|class="or"/);
  }, { providers: [] });
});

test('G4-1 an unconfigured or unknown provider: 404 on start and callback', async () => {
  await withSignin(async (h) => {
    for (const p of ['/dashboard/login/oauth/google/start', '/dashboard/login/oauth/google/callback?code=x&state=y', '/dashboard/login/oauth/apple/start', '/dashboard/login/oauth/zoho/nope']) {
      assert.equal((await h.get(p)).status, 404, p);
    }
    assert.equal((await h.get('/dashboard/login/oauth/zoho/start')).status, 302);
  }, { providers: ['zoho'] });
});

test('G4-2 start: the state cookie (Lax, its own path, 10 minutes) and a redirect with code + PKCE + nonce; the account picker for Google and Microsoft', async () => {
  await withSignin(async (h) => {
    const start = await h.get('/dashboard/login/oauth/google/start');
    assert.equal(start.status, 302);
    assert.match(h.setCookieOf(start, 'bona_oauth'), /^bona_oauth=[A-Za-z0-9_-]{43}; HttpOnly; Secure; SameSite=Lax; Path=\/dashboard\/login\/oauth; Max-Age=600$/);
    const loc = new URL(start.headers.get('location'));
    assert.equal(`${loc.origin}${loc.pathname}`, 'https://fake-idp.test/google/authorize');
    const q = loc.searchParams;
    assert.equal(q.get('state'), h.cookieOf(start, 'bona_oauth'));
    assert.deepEqual([q.get('response_type'), q.get('scope'), q.get('code_challenge_method'), q.get('prompt'), q.get('client_id')],
      ['code', 'openid email profile', 'S256', 'select_account', 'g-client']);
    assert.equal(q.get('redirect_uri'), 'https://api.example.test/dashboard/login/oauth/google/callback');
    assert.match(q.get('nonce'), /^[A-Za-z0-9_-]{43}$/);
    const zoho = new URL((await h.get('/dashboard/login/oauth/zoho/start')).headers.get('location'));
    assert.equal(zoho.searchParams.has('prompt'), false);
    assert.equal(zoho.searchParams.get('scope'), 'openid,email,profile', 'Zoho separates scopes with commas');
    assert.match(zoho.search, /scope=openid%2Cemail%2Cprofile(&|$)/);
    const ms = new URL((await h.get('/dashboard/login/oauth/microsoft/start')).headers.get('location'));
    assert.equal(ms.searchParams.get('prompt'), 'select_account');
    assert.equal(ms.searchParams.get('scope'), 'openid email profile');
    assert.equal((await h.postForm('/dashboard/login/oauth/google/start', { _dash: '1' })).status, 405);
  });
});

test('G4-3 the owner typed the verified email: the account is linked to that person and they are in (method google); next time the link alone names them', async () => {
  await withSignin(async (h) => {
    accountsOf(h).setEmails(h.staff.user_id, ['sara@gmail.com']);
    const { cb, state } = await h.oauthRound('google', { cookies: [`bona_dev=${devValue('a')}`] });
    assert.equal(cb.status, 302);
    assert.equal(cb.headers.get('location'), '/dashboard');
    assert.equal(h.cookieOf(cb, 'bona_oauth'), null, 'the state cookie is cleared');
    const session = h.cookieOf(cb, 'bona_dash');
    assert.match(session, /^[0-9a-f]{32}$/);
    assert.equal((await h.get('/dashboard', { cookies: [`bona_dash=${session}`] })).status, 200);
    const [row] = h.sessionRows(h.staff.user_id);
    assert.equal(row.method, 'google');
    const [link] = accountsOf(h).identitiesOf(h.staff.user_id);
    assert.deepEqual([link.provider, link.email], ['google', 'sara@gmail.com']);
    assert.deepEqual(h.auditRows('identity_link').map((r) => [r.user_id, r.target, r.meta]), [[h.staff.user_id, h.staff.user_id, { provider: 'google', via: 'owner_email' }]]);
    assert.deepEqual(h.auditRows('login').at(0).meta, { via: 'google' });
    assert.deepEqual(h.events().map((e) => [e.user_id, e.method, e.result]), [[h.staff.user_id, 'google', 'ok']]);
    // The email is no longer verified (or changed): the linked account still names Sara.
    const again = await h.oauthRound('google', { claims: { email: 'new@gmail.com', email_verified: false } });
    assert.equal(again.cb.status, 302);
    assert.equal(h.sessionRows(h.staff.user_id).length, 2);
    assert.equal(h.auditRows('identity_link').length, 1, 'linked once');
    h.assertNothingLeaked([state, 'google-sub-1', 'sara@gmail.com', 'g-secret-value']);
  });
});

test('G4-4 an account nobody knows: the "not on the team" page, no session, audit with the provider only, a history row with no person', async () => {
  await withSignin(async (h) => {
    const { cb } = await h.oauthRound('google', { claims: { email: 'stranger@gmail.com' } });
    assert.equal(cb.status, 403);
    assert.match(await cb.text(), /This account is not on the team\. Ask your manager to add it\./);
    assert.equal(h.cookieOf(cb, 'bona_dash'), undefined);
    assert.equal(h.db.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 0);
    assert.deepEqual(h.auditRows('oauth_unknown').map((r) => [r.user_id, r.meta]), [[null, { provider: 'google' }]]);
    assert.deepEqual(h.events().map((e) => [e.user_id, e.method, e.result]), [[null, 'google', 'not_on_team']]);
    h.assertNothingLeaked(['stranger@gmail.com', 'google-sub-1']);
    // An unverified email that matches is no match.
    accountsOf(h).setEmails(h.staff.user_id, ['sara@gmail.com']);
    assert.equal((await h.oauthRound('google', { claims: { email_verified: false } })).cb.status, 403);
    // Microsoft without xms_edov: no match either; the person connects it from My devices once.
    accountsOf(h).setEmails(h.staff.user_id, ['sara@outlook.com']);
    assert.equal((await h.oauthRound('microsoft', { claims: { xms_edov: undefined } })).cb.status, 403);
    assert.equal((await h.oauthRound('microsoft')).cb.status, 302, 'with xms_edov it matches');
  });
});

test('G4-5 a turned-off person is not in, by email or by a linked account', async () => {
  await withSignin(async (h) => {
    accountsOf(h).setEmails(h.staff.user_id, ['sara@gmail.com']);
    assert.equal((await h.oauthRound('google')).cb.status, 302);
    h.team.deactivateUser(h.staff.user_id);
    const { cb } = await h.oauthRound('google');
    assert.equal(cb.status, 403);
    assert.equal(h.sessionRows(h.staff.user_id).length, 0);
  });
});

test('G4-6 connect from My devices: needs a session; links to that person; someone else\'s account is refused; the cap is three', async () => {
  await withSignin(async (h) => {
    const signedOut = await h.get('/dashboard/login/oauth/zoho/start?mode=link');
    assert.equal(signedOut.status, 302);
    assert.equal(signedOut.headers.get('location'), '/dashboard/login');
    const { session } = await h.login(STAFF_PHONE, { dev: devValue('a') });
    const { cb } = await h.oauthRound('zoho', { cookies: [session], startQuery: '?mode=link' });
    assert.equal(cb.status, 302);
    assert.equal(cb.headers.get('location'), '/dashboard/account?ok=connected_zoho');
    assert.deepEqual(accountsOf(h).identitiesOf(h.staff.user_id).map((r) => r.provider), ['zoho']);
    assert.deepEqual(h.auditRows('identity_link').at(0).meta, { provider: 'zoho', via: 'self' });
    assert.equal(h.sessionRows(h.staff.user_id).length, 1, 'connecting makes no new session');
    // The same account for the owner: taken.
    const { session: ownerSession } = await h.login('966593296933', { dev: devValue('b') });
    const taken = await h.oauthRound('zoho', { cookies: [ownerSession], startQuery: '?mode=link' });
    assert.equal(taken.cb.headers.get('location'), '/dashboard/account?error=identity_taken');
    // Three per provider.
    for (const sub of ['z2', 'z3']) {
      assert.equal((await h.oauthRound('zoho', { cookies: [session], startQuery: '?mode=link', claims: { sub } })).cb.headers.get('location'), '/dashboard/account?ok=connected_zoho');
    }
    const fourth = await h.oauthRound('zoho', { cookies: [session], startQuery: '?mode=link', claims: { sub: 'z4' } });
    assert.equal(fourth.cb.headers.get('location'), '/dashboard/account?error=identity_limit');
    // A link round whose session ended before the callback: nothing is linked.
    const start = await h.get('/dashboard/login/oauth/google/start?mode=link', { cookies: [ownerSession] });
    const params = new URL(start.headers.get('location')).searchParams;
    const code = h.fake.authorize({ provider: 'google', params });
    const cb2 = await h.get(`/dashboard/login/oauth/google/callback?code=${code}&state=${params.get('state')}`, { cookies: [`bona_oauth=${h.cookieOf(start, 'bona_oauth')}`] });
    assert.equal(cb2.status, 403);
    assert.equal(accountsOf(h).identitiesOf(h.owner.user_id).length, 0);
  });
});

test('G4-7 cancelled, a state from another browser, a reused state, another Zoho data centre, a bad token: no session, a plain page', async () => {
  await withSignin(async (h) => {
    accountsOf(h).setEmails(h.staff.user_id, ['sara@gmail.com', 'sara@zohomail.com']);
    const cancelled = await h.oauthRound('google', { callbackQuery: 'error=access_denied&state=x' });
    assert.equal(cancelled.cb.status, 200);
    assert.match(await cancelled.cb.text(), /cancelled/i);
    const other = await h.oauthRound('google', { callbackQuery: null });
    assert.equal(other.cb.status, 302, 'a good round for the reuse below');
    const reused = await h.get(`/dashboard/login/oauth/google/callback?code=${other.code}&state=${other.params.get('state')}`, { cookies: [`bona_oauth=${other.state}`] });
    assert.equal(reused.status, 400);
    assert.match(await reused.text(), /expired/i);
    // The state of one browser with another browser's cookie.
    const a = await h.get('/dashboard/login/oauth/google/start');
    const b = await h.get('/dashboard/login/oauth/google/start');
    const qa = new URL(a.headers.get('location')).searchParams;
    const codeA = h.fake.authorize({ provider: 'google', params: qa });
    const swapped = await h.get(`/dashboard/login/oauth/google/callback?code=${codeA}&state=${qa.get('state')}`, { cookies: [`bona_oauth=${h.cookieOf(b, 'bona_oauth')}`] });
    assert.equal(swapped.status, 400);
    const eu = await h.oauthRound('zoho', { callbackQuery: 'code=x&state=y&accounts-server=https%3A%2F%2Faccounts.zoho.eu' });
    assert.equal(eu.cb.status, 403);
    const forged = await h.oauthRound('google', { tamper: { signWith: 'other' } });
    assert.equal(forged.cb.status, 400);
    assert.ok(h.logs.some((l) => l.evt === 'dash.oauth_failed' && l.provider === 'google' && l.code === 'signature'));
    assert.equal(h.sessionRows(h.staff.user_id).length, 1, 'only the one good round');
  });
});

test('G4-8 the return-to rides the round: a lead\'s page; anything else is the Desk', async () => {
  await withSignin(async (h) => {
    accountsOf(h).setEmails(h.staff.user_id, ['sara@gmail.com']);
    const deep = await h.oauthRound('google', { startQuery: '?next=%2Fdashboard%2Fleads%2FLEAD-20261213-aaaa0001' });
    assert.equal(deep.cb.headers.get('location'), '/dashboard/leads/LEAD-20261213-aaaa0001');
    const odd = await h.oauthRound('google', { startQuery: '?next=https%3A%2F%2Fevil.example' });
    assert.equal(odd.cb.headers.get('location'), '/dashboard');
  });
});

test('G4-9 Google\'s and Zoho\'s bare issuer and the https one are one identity: linked once, found again either way', async () => {
  await withSignin(async (h) => {
    accountsOf(h).setEmails(h.staff.user_id, ['sara@gmail.com']);
    const first = await h.oauthRound('google', { claims: { iss: 'accounts.google.com' } });
    assert.equal(first.cb.status, 302);
    const [link] = h.db.db.prepare('SELECT iss FROM linked_identities').all();
    assert.equal(link.iss, 'https://accounts.google.com', 'stored in the one form');
    // The email no longer verified: only the identity can name her, whichever form the issuer comes in.
    const again = await h.oauthRound('google', { claims: { email_verified: false } });
    assert.equal(again.cb.headers.get('location'), '/dashboard');
    const bare = await h.oauthRound('google', { claims: { iss: 'accounts.google.com', email_verified: false } });
    assert.equal(bare.cb.headers.get('location'), '/dashboard');
    accountsOf(h).setEmails(h.staff.user_id, ['sara@gmail.com', 'sara@zohomail.com']);
    await h.oauthRound('zoho', { claims: { iss: 'accounts.zoho.com', nonce: undefined } });
    const z = await h.oauthRound('zoho', { claims: { email_verified: false } });
    assert.equal(z.cb.headers.get('location'), '/dashboard', 'Zoho without a nonce, found by the https form');
    assert.deepEqual(h.db.db.prepare('SELECT provider, iss FROM linked_identities ORDER BY provider').all().map((r) => [r.provider, r.iss]),
      [['google', 'https://accounts.google.com'], ['zoho', 'https://accounts.zoho.com']]);
    assert.equal(h.sessionRows(h.staff.user_id).length, 5);
  });
});

test('G4-10 connect: a sign-out while Zoho\'s userinfo is awaited means no link', async () => {
  await withSignin(async (h) => {
    const { session, token } = await h.login(STAFF_PHONE, { dev: devValue('a') });
    h.fake.onUserinfo(async () => { h.db.db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(sha256(token)); });
    const { cb } = await h.oauthRound('zoho', { cookies: [session], startQuery: '?mode=link', claims: { email_verified: undefined } });
    assert.equal(cb.status, 403);
    assert.equal(accountsOf(h).identitiesOf(h.staff.user_id).length, 0);
    assert.equal(h.auditRows('identity_link').length, 0);
  });
});

test('G4-11 an owner-typed email links a Google account by itself only where Google is authoritative (@gmail.com, or Workspace hd); otherwise the person connects it from My devices', async () => {
  await withSignin(async (h) => {
    accountsOf(h).setEmails(h.staff.user_id, ['sara@office.example']);
    const outside = await h.oauthRound('google', { claims: { email: 'sara@office.example' } });
    assert.equal(outside.cb.status, 403, 'a Google account on an outside mailbox: not linked by the email');
    assert.equal(accountsOf(h).identitiesOf(h.staff.user_id).length, 0);
    assert.equal(h.sessionRows(h.staff.user_id).length, 0);
    const other = await h.oauthRound('google', { claims: { email: 'sara@office.example', hd: 'other.example', sub: 'g-other' } });
    assert.equal(other.cb.status, 403);
    const workspace = await h.oauthRound('google', { claims: { email: 'sara@office.example', hd: 'office.example', sub: 'g-ws' } });
    assert.equal(workspace.cb.headers.get('location'), '/dashboard', 'Workspace for that domain: linked and in');
    assert.deepEqual(h.auditRows('identity_link').map((r) => r.meta), [{ provider: 'google', via: 'owner_email' }]);
    // The outside-mailbox account, connected by Sara herself, then signs her in.
    const { session } = await h.login(STAFF_PHONE, { dev: devValue('a') });
    const own = await h.oauthRound('google', { cookies: [session], startQuery: '?mode=link', claims: { email: 'sara@office.example' } });
    assert.equal(own.cb.headers.get('location'), '/dashboard/account?ok=connected_google');
    const again = await h.oauthRound('google', { claims: { email: 'sara@office.example' } });
    assert.equal(again.cb.headers.get('location'), '/dashboard');
  });
});
