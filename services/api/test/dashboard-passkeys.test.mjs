/**
 * Passkeys through the real routes (2026-12-13 spec §3.2-§3.4): adding one while signed in, signing in with it,
 * removing it, and every gate in front of them. The authenticator is a fake built on node:crypto keys
 * (helpers/webauthn-fake.mjs); the origin and rpId are the harness's public API address.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb } from '../lib/db.mjs';
import { createTeam } from '../lib/team.mjs';
import { createAudit } from '../lib/audit.mjs';
import { createInventory, WORKTREE_LISTINGS } from '../lib/inventory.mjs';
import { createDashboardRoutes } from '../lib/dashboard/routes.mjs';
import { createFakeAuthenticator, fromB64url } from './helpers/webauthn-fake.mjs';

const ORIGIN = 'https://api.example.test';
const RP_ID = 'api.example.test';
const OWNER_PHONE = '966593296933';
const STAFF_PHONE = '966500000001';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const FAILED = { error: 'passkey_failed' };
const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: 'https://bona.example.test' });
const MARK = { 'X-Bona-Dash': '1' };

async function withPasskeys(fn, { ip = '127.0.0.1' } = {}) {
  const db = openDb(':memory:');
  const team = createTeam(db);
  const owner = team.ensureOwner({ phone: OWNER_PHONE, name: 'Abdulaziz' });
  const staff = team.addUser({ name: 'Sara', phone: STAFF_PHONE, role: 'staff' });
  const audit = createAudit(db);
  const sent = [];
  const logs = [];
  const routes = createDashboardRoutes({
    db, cfg: { publicApi: ORIGIN, dashCookieDays: 30, maxBodyBytes: 16 * 1024 },
    inventory, team, audit,
    sendCode: async ({ jid, text }) => { sent.push({ jid, text }); return { ok: true }; },
    log: (o) => logs.push(o),
  });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const p = url.pathname.replace(/\/+$/, '') || '/';
    routes.handle({ req, res, url, p, ip });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const go = (p, init = {}) => fetch(base + p, { redirect: 'manual', ...init });
  const headersOf = (cookies, headers) => ({ ...(cookies.length ? { Cookie: cookies.filter(Boolean).join('; ') } : {}), ...headers });
  const get = (p, { cookies = [], headers = {} } = {}) => go(p, { headers: headersOf(cookies, headers) });
  const postJson = (p, body, { cookies = [], headers = MARK } = {}) => go(p, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headersOf(cookies, headers) }, body: JSON.stringify(body),
  });
  const postForm = (p, fields, { cookies = [], headers = {} } = {}) => go(p, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headersOf(cookies, headers) },
    body: new URLSearchParams(fields).toString(),
  });
  /** The value a response set for `name`: a string, null when it cleared it, undefined when it said nothing. */
  const cookieOf = (res, name) => {
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(';')[0];
      if (pair.slice(0, pair.indexOf('=')) !== name) continue;
      return c.includes('Max-Age=0') ? null : pair.slice(pair.indexOf('=') + 1);
    }
    return undefined;
  };
  const setCookieOf = (res, name) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) ?? null;
  async function login(phone) {
    const before = sent.length;
    const asked = await postForm('/dashboard/login/code', { _dash: '1', phone });
    await routes.auth.flush();
    assert.equal(sent.length, before + 1, 'one code went out');
    const code = /(\d{6})/.exec(sent.at(-1).text)[1];
    const nonce = cookieOf(asked, 'bona_dash_try');
    const verified = await postForm('/dashboard/login/verify', { _dash: '1', code }, { cookies: [`bona_dash_try=${nonce}`] });
    assert.equal(verified.status, 303);
    return `bona_dash=${cookieOf(verified, 'bona_dash')}`;
  }

  /** Signed in as `session`: ask for creation options, let `fa` make the credential, post it. */
  async function register(session, fa, { ua = IPHONE_UA, regOver = {} } = {}) {
    const opts = await postJson('/v1/admin/passkeys/options', {}, { cookies: [session], headers: { ...MARK, 'User-Agent': ua } });
    assert.equal(opts.status, 200);
    const pk = cookieOf(opts, 'bona_dash_pk');
    const { publicKey } = await opts.json();
    const reg = fa.register({ challenge: publicKey.challenge, ...regOver });
    const res = await postJson('/v1/admin/passkeys', { clientDataJSON: reg.clientDataJSON, attestationObject: reg.attestationObject },
      { cookies: [session, `bona_dash_pk=${pk}`], headers: { ...MARK, 'User-Agent': ua } });
    return { res, body: await res.json(), publicKey, pk };
  }

  /** Signed out: ask for request options, let `fa` sign, post the assertion. */
  async function signIn(fa, { assertOver = {}, body = {}, cookies = [] } = {}) {
    const opts = await postJson('/dashboard/login/passkey/options', {}, { cookies });
    assert.equal(opts.status, 200);
    const pk = cookieOf(opts, 'bona_dash_pk');
    const { publicKey } = await opts.json();
    const got = fa.assert({ challenge: publicKey.challenge, ...assertOver });
    const payload = { credId: got.rawId, clientDataJSON: got.clientDataJSON, authenticatorData: got.authenticatorData, signature: got.signature, userHandle: got.userHandle, ...body };
    const res = await postJson('/dashboard/login/passkey/verify', payload, { cookies: [...cookies, `bona_dash_pk=${pk}`] });
    return { res, body: await res.json(), pk, payload, publicKey };
  }

  /** A fake authenticator holding this member's WebAuthn user handle, as a browser's would after registration. */
  const authenticatorFor = (userId, over = {}) => createFakeAuthenticator({
    rpId: RP_ID, origin: ORIGIN, ...over,
    userHandle: fromB64url(db.db.prepare('SELECT webauthn_id FROM users WHERE user_id = ?').get(userId).webauthn_id ?? 'AA'),
  });

  /** Register for `userId` (signed in as `session`): the handle is only known once the options were asked for. */
  async function enrol(session, userId, over = {}) {
    const opts = await postJson('/v1/admin/passkeys/options', {}, { cookies: [session] });
    assert.equal(opts.status, 200);
    const pk = cookieOf(opts, 'bona_dash_pk');
    const { publicKey } = await opts.json();
    const fa = createFakeAuthenticator({ rpId: RP_ID, origin: ORIGIN, userHandle: fromB64url(publicKey.user.id), ...over });
    const reg = fa.register({ challenge: publicKey.challenge, signCount: over.signCount ?? 0 });
    const res = await postJson('/v1/admin/passkeys', { clientDataJSON: reg.clientDataJSON, attestationObject: reg.attestationObject },
      { cookies: [session, `bona_dash_pk=${pk}`], headers: { ...MARK, 'User-Agent': IPHONE_UA } });
    assert.equal(res.status, 200, 'enrolled');
    return fa;
  }

  const sessions = () => db.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n;
  const passkeys = (userId) => db.db.prepare('SELECT * FROM passkeys WHERE user_id = ? ORDER BY created, rowid').all(userId).map((r) => ({ ...r }));
  try {
    await fn({ db, team, audit, owner, staff, logs, routes, get, postJson, postForm, cookieOf, setCookieOf, login, register, signIn, enrol, authenticatorFor, sessions, passkeys });
  } finally {
    await routes.auth.flush();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
}

/** Nothing secret in a log line or an audit row: no credential id, key, challenge, nonce, user handle or token. */
function assertNothingLeaked({ logs, audit }, secrets) {
  const text = JSON.stringify(logs) + JSON.stringify(audit.recent(500));
  for (const s of secrets.filter((v) => typeof v === 'string' && v.length >= 8)) assert.ok(!text.includes(s), `leaked: ${s.slice(0, 12)}…`);
}

test('C4 adding a passkey: creation options for the signed-in member, the pk cookie, then the credential is stored and audited', async () => {
  await withPasskeys(async (h) => {
    const session = await h.login('0593296933');
    const opts = await h.postJson('/v1/admin/passkeys/options', {}, { cookies: [session] });
    assert.equal(opts.status, 200);
    assert.equal(opts.headers.get('cache-control'), 'no-store');
    const cookie = h.setCookieOf(opts, 'bona_dash_pk');
    assert.match(cookie, /^bona_dash_pk=[0-9a-f]{32}; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=120$/);
    const { publicKey } = await opts.json();
    const handle = h.db.db.prepare('SELECT webauthn_id FROM users WHERE user_id = ?').get(h.owner.user_id).webauthn_id;
    assert.match(handle, /^[A-Za-z0-9_-]{22}$/);
    assert.match(publicKey.challenge, /^[A-Za-z0-9_-]{43}$/);
    assert.deepEqual({ ...publicKey, challenge: 'C' }, {
      challenge: 'C',
      rp: { id: RP_ID, name: 'Bona' },
      user: { id: handle, name: 'Abdulaziz', displayName: 'Abdulaziz' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none',
      excludeCredentials: [],
      timeout: 120000,
    });

    const fa = h.authenticatorFor(h.owner.user_id);
    const reg = fa.register({ challenge: publicKey.challenge });
    const pk = h.cookieOf(opts, 'bona_dash_pk');
    const res = await h.postJson('/v1/admin/passkeys', { clientDataJSON: reg.clientDataJSON, attestationObject: reg.attestationObject, transports: ['internal'] },
      { cookies: [session, `bona_dash_pk=${pk}`], headers: { ...MARK, 'User-Agent': IPHONE_UA } });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(h.cookieOf(res, 'bona_dash_pk'), null, 'the pk cookie is cleared');
    const rows = h.passkeys(h.owner.user_id);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].cred_id, rows[0].public_key, rows[0].alg, rows[0].sign_count, rows[0].label, rows[0].last_used],
      [fa.credIdB64, fa.spkiB64, -7, 0, 'iPhone', null]);
    const added = h.audit.recent(10).find((r) => r.action === 'passkey_add');
    assert.deepEqual([added.user_id, added.target, added.meta], [h.owner.user_id, h.owner.user_id, { label: 'iPhone' }]);

    // The next options name it, so the same device is not asked to add it twice.
    const again = await (await h.postJson('/v1/admin/passkeys/options', {}, { cookies: [session] })).json();
    assert.deepEqual(again.publicKey.excludeCredentials, [{ type: 'public-key', id: fa.credIdB64 }]);
    assert.equal(again.publicKey.user.id, handle, 'the same user handle every time');
    assertNothingLeaked(h, [fa.credIdB64, fa.spkiB64, publicKey.challenge, pk, handle, session.split('=')[1]]);
  });
});

test('C4 adding a passkey refuses, with one answer, a wrong origin, a spent or foreign challenge, a sign-in challenge, a duplicate and an eleventh', async () => {
  await withPasskeys(async (h) => {
    const owner = await h.login('0593296933');
    const staff = await h.login('0500000001');
    const fa = () => h.authenticatorFor(h.owner.user_id);

    const wrongOrigin = await h.register(owner, fa(), { regOver: { origin: 'https://evil.example' } });
    assert.deepEqual([wrongOrigin.res.status, wrongOrigin.body], [400, FAILED]);
    const noUv = await h.register(owner, fa(), { regOver: { flags: 0x01 | 0x40 } });
    assert.deepEqual([noUv.res.status, noUv.body], [400, FAILED]);

    // A challenge is spent by its first try, right or wrong: the same cookie twice is refused.
    const a = fa();
    const first = await h.register(owner, a);
    assert.equal(first.res.status, 200);
    const reg = a.register({ challenge: first.publicKey.challenge });
    const replay = await h.postJson('/v1/admin/passkeys', { clientDataJSON: reg.clientDataJSON, attestationObject: reg.attestationObject },
      { cookies: [owner, `bona_dash_pk=${first.pk}`] });
    assert.deepEqual([replay.status, await replay.json()], [400, FAILED]);

    // The owner's challenge cannot add a passkey to the staff member's account, nor the other way round.
    const opts = await h.postJson('/v1/admin/passkeys/options', {}, { cookies: [owner] });
    const ownerPk = h.cookieOf(opts, 'bona_dash_pk');
    const foreign = fa().register({ challenge: (await opts.json()).publicKey.challenge });
    const cross = await h.postJson('/v1/admin/passkeys', { clientDataJSON: foreign.clientDataJSON, attestationObject: foreign.attestationObject },
      { cookies: [staff, `bona_dash_pk=${ownerPk}`] });
    assert.deepEqual([cross.status, await cross.json()], [400, FAILED]);

    // A sign-in challenge never registers.
    const getOpts = await h.postJson('/dashboard/login/passkey/options', {});
    const getPk = h.cookieOf(getOpts, 'bona_dash_pk');
    const asGet = fa().register({ challenge: (await getOpts.json()).publicKey.challenge });
    const kind = await h.postJson('/v1/admin/passkeys', { clientDataJSON: asGet.clientDataJSON, attestationObject: asGet.attestationObject },
      { cookies: [owner, `bona_dash_pk=${getPk}`] });
    assert.deepEqual([kind.status, await kind.json()], [400, FAILED]);

    // The same credential again (for anyone) is refused.
    const dup = await h.register(owner, a);
    assert.deepEqual([dup.res.status, dup.body], [400, FAILED]);
    // No cookie, or junk in the fields.
    const none = await h.postJson('/v1/admin/passkeys', { clientDataJSON: 'x', attestationObject: 'y' }, { cookies: [owner] });
    assert.deepEqual([none.status, await none.json()], [400, FAILED]);

    for (let i = h.passkeys(h.owner.user_id).length; i < 10; i += 1) assert.equal((await h.register(owner, fa())).res.status, 200);
    const eleventh = await h.register(owner, fa());
    assert.deepEqual([eleventh.res.status, eleventh.body], [400, FAILED]);
    assert.equal(h.passkeys(h.owner.user_id).length, 10);
    assert.equal(h.passkeys(h.staff.user_id).length, 0);
    assert.ok(h.logs.some((l) => l.evt === 'dash.passkey_failed' && l.step === 'add'), 'a refusal is logged by its reason only');
  });
});

test('C4 signing in with a passkey: request options, then a session like a code login, to where the login was going', async () => {
  await withPasskeys(async (h) => {
    const owner = await h.login('0593296933');
    const fa = await h.enrol(owner, h.owner.user_id);
    const before = h.sessions();

    const opts = await h.postJson('/dashboard/login/passkey/options', {});
    assert.equal(opts.status, 200);
    assert.match(h.setCookieOf(opts, 'bona_dash_pk'), /^bona_dash_pk=[0-9a-f]{32}; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=120$/);
    const { publicKey } = await opts.json();
    assert.deepEqual({ ...publicKey, challenge: 'C' }, { challenge: 'C', rpId: RP_ID, userVerification: 'required', allowCredentials: [], timeout: 120000 });

    const out = await h.signIn(fa);
    assert.equal(out.res.status, 200);
    assert.deepEqual(out.body, { ok: true, next: '/dashboard' });
    const session = h.cookieOf(out.res, 'bona_dash');
    assert.match(session, /^[0-9a-f]{32}$/);
    assert.match(h.setCookieOf(out.res, 'bona_dash'), /HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=2592000$/);
    assert.equal(h.cookieOf(out.res, 'bona_dash_pk'), null, 'the pk cookie is cleared');
    assert.equal(h.sessions(), before + 1);
    assert.equal((await h.get('/dashboard', { cookies: [`bona_dash=${session}`] })).status, 200, 'the session works');
    const login = h.audit.recent(5).find((r) => r.action === 'login');
    assert.deepEqual([login.user_id, login.meta], [h.owner.user_id, { via: 'passkey' }]);
    assert.ok(h.team.getUser(h.owner.user_id).last_login > 0);
    assert.ok(h.passkeys(h.owner.user_id)[0].last_used > 0);

    // A return-to set at the code step (a lead page) is where the passkey login goes too.
    const deep = await h.signIn(fa, { cookies: ['bona_dash_next=%2Fdashboard%2Fleads%2FLEAD-20261213-aaaa0001'] });
    assert.deepEqual(deep.body, { ok: true, next: '/dashboard/leads/LEAD-20261213-aaaa0001' });
    assert.equal(h.cookieOf(deep.res, 'bona_dash_next'), null, 'and it is spent');
    const odd = await h.signIn(fa, { cookies: ['bona_dash_next=https%3A%2F%2Fevil.example'] });
    assert.deepEqual(odd.body, { ok: true, next: '/dashboard' }, 'anything else is no return-to');
    assertNothingLeaked(h, [fa.credIdB64, fa.spkiB64, fa.userHandleB64, out.pk, out.publicKey.challenge, session]);
  });
});

test('C4 Face ID from a deep link: the signed-out lead link\'s return-to rides the login page\'s hidden field into the verify body', async () => {
  await withPasskeys(async (h) => {
    const owner = await h.login('0593296933');
    const fa = await h.enrol(owner, h.owner.user_id);
    const deep = '/dashboard/leads/LEAD-20261213-aaaa0001';
    // Signed out, the owner's note link: to the login page with the lead in its address, and no return-to cookie.
    const out = await h.get(deep);
    assert.equal(out.status, 302);
    const loginAt = out.headers.get('location');
    assert.equal(loginAt, `/dashboard/login?next=${encodeURIComponent(deep)}`);
    assert.equal(h.cookieOf(out, 'bona_dash_next'), undefined, 'only the page carries the return-to');
    const page = await h.get(loginAt);
    assert.equal(page.status, 200);
    assert.equal(h.cookieOf(page, 'bona_dash_next'), undefined);
    const field = /<input type="hidden" name="next" value="([^"]*)">/.exec(await page.text());
    assert.ok(field, 'the hidden return-to field');
    // login.js sends that field with the assertion (dashboard-assets.test.mjs): Face ID lands on the lead.
    const signed = await h.signIn(fa, { body: { next: field[1] } });
    assert.equal(signed.res.status, 200);
    assert.deepEqual(signed.body, { ok: true, next: deep });
    const session = h.cookieOf(signed.res, 'bona_dash');
    assert.match(session, /^[0-9a-f]{32}$/);
    assert.notEqual((await h.get(deep, { cookies: [`bona_dash=${session}`] })).status, 302, 'signed in there');
    // The field beats an older cookie; anything that is not a return-to path is none, so the cookie, then the Desk.
    const older = '/dashboard/inbox/LEAD-20261213-bbbb0002';
    const cookie = `bona_dash_next=${encodeURIComponent(older)}`;
    assert.deepEqual((await h.signIn(fa, { body: { next: deep }, cookies: [cookie] })).body, { ok: true, next: deep });
    for (const bad of ['https://evil.example', '//evil.example', '/dashboard/team', '/dashboard/leads/../team', 42, null, '']) {
      assert.deepEqual((await h.signIn(fa, { body: { next: bad } })).body, { ok: true, next: '/dashboard' }, JSON.stringify(bad));
      assert.deepEqual((await h.signIn(fa, { body: { next: bad }, cookies: [cookie] })).body, { ok: true, next: older }, `${JSON.stringify(bad)} + cookie`);
    }
  });
});

test('C4 signing in refuses, with one answer and no session: a replay, another origin, a create challenge, no user handle, a wrong one, a bad signature, an unknown key', async () => {
  await withPasskeys(async (h) => {
    const owner = await h.login('0593296933');
    const fa = await h.enrol(owner, h.owner.user_id);
    const before = h.sessions();

    const ok = await h.signIn(fa);
    assert.equal(ok.res.status, 200);
    const replay = await h.postJson('/dashboard/login/passkey/verify', ok.payload, { cookies: [`bona_dash_pk=${ok.pk}`] });
    assert.deepEqual([replay.status, await replay.json()], [400, FAILED], 'a challenge is spent once');

    const refusals = {
      origin: await h.signIn(fa, { assertOver: { origin: 'https://evil.example' } }),
      type: await h.signIn(fa, { assertOver: { type: 'webauthn.create' } }),
      rp: await h.signIn(fa, { assertOver: { rpId: 'evil.example' } }),
      uv: await h.signIn(fa, { assertOver: { flags: 0x01 } }),
      noHandle: await h.signIn(fa, { assertOver: { userHandle: null } }),
      otherHandle: await h.signIn(fa, { assertOver: { userHandle: Buffer.alloc(16, 7) } }),
      signature: await h.signIn(fa, { body: { signature: Buffer.alloc(70, 1).toString('base64url') } }),
      unknown: await h.signIn(fa, { body: { credId: Buffer.alloc(16, 9).toString('base64url') } }),
      junk: await h.signIn(fa, { body: { credId: { $ne: null }, clientDataJSON: 42 } }),
    };
    for (const [name, r] of Object.entries(refusals)) {
      assert.deepEqual([r.res.status, r.body], [400, FAILED], name);
      assert.equal(h.cookieOf(r.res, 'bona_dash'), undefined, `${name}: no session cookie`);
      assert.equal(h.cookieOf(r.res, 'bona_dash_pk'), null, `${name}: the spent challenge's cookie is cleared`);
    }

    // A registration (create) challenge never signs anyone in.
    const create = await h.postJson('/v1/admin/passkeys/options', {}, { cookies: [owner] });
    const createPk = h.cookieOf(create, 'bona_dash_pk');
    const got = fa.assert({ challenge: (await create.json()).publicKey.challenge });
    const kind = await h.postJson('/dashboard/login/passkey/verify',
      { credId: got.rawId, clientDataJSON: got.clientDataJSON, authenticatorData: got.authenticatorData, signature: got.signature, userHandle: got.userHandle },
      { cookies: [`bona_dash_pk=${createPk}`] });
    assert.deepEqual([kind.status, await kind.json()], [400, FAILED]);
    // No pk cookie at all.
    const bare = fa.assert({ challenge: ok.publicKey.challenge });
    const nocookie = await h.postJson('/dashboard/login/passkey/verify', { credId: bare.rawId, clientDataJSON: bare.clientDataJSON,
      authenticatorData: bare.authenticatorData, signature: bare.signature, userHandle: bare.userHandle });
    assert.deepEqual([nocookie.status, await nocookie.json()], [400, FAILED]);

    assert.equal(h.sessions(), before + 1, 'only the one good sign-in made a session');
    const failed = h.logs.filter((l) => l.evt === 'dash.passkey_failed' && l.step === 'signin');
    assert.ok(failed.length >= 10);
    for (const l of failed) assert.deepEqual(Object.keys(l).sort(), ['evt', 'level', 'reason', 'step'], 'a refusal is logged by its reason only');
    assertNothingLeaked(h, [fa.credIdB64, fa.spkiB64, fa.userHandleB64, ok.pk]);
  });
});

test('C4 a deactivated member cannot sign in with a passkey: deactivating deletes them, and an inactive member\'s left-over key is refused', async () => {
  await withPasskeys(async (h) => {
    const owner = await h.login('0593296933');
    const staff = await h.login('0500000001');
    const fa = await h.enrol(staff, h.staff.user_id);
    assert.equal((await h.signIn(fa)).res.status, 200);

    // A key whose member is inactive (a row left behind by hand) is refused like an unknown one.
    h.db.db.prepare('UPDATE users SET active = 0 WHERE user_id = ?').run(h.staff.user_id);
    const inactive = await h.signIn(fa);
    assert.deepEqual([inactive.res.status, inactive.body], [400, FAILED]);
    h.db.db.prepare('UPDATE users SET active = 1 WHERE user_id = ?').run(h.staff.user_id);

    const off = await h.postForm(`/v1/admin/team/${encodeURIComponent(h.staff.user_id)}/deactivate`, { _dash: '1' }, { cookies: [owner] });
    assert.equal(off.status, 303);
    assert.deepEqual(h.passkeys(h.staff.user_id), [], 'their passkeys went with their sessions');
    const gone = await h.signIn(fa);
    assert.deepEqual([gone.res.status, gone.body], [400, FAILED]);
  });
});

test('C4 a counter that goes back is refused and logged as a possible clone; synced passkeys that never count sign in every time', async () => {
  await withPasskeys(async (h) => {
    const owner = await h.login('0593296933');
    const counting = await h.enrol(owner, h.owner.user_id, { signCount: 5 });
    assert.equal(h.passkeys(h.owner.user_id)[0].sign_count, 5);
    const up = await h.signIn(counting, { assertOver: { signCount: 9 } });
    assert.equal(up.res.status, 200);
    assert.equal(h.passkeys(h.owner.user_id)[0].sign_count, 9, 'the new count is kept');
    for (const n of [9, 3]) {
      const back = await h.signIn(counting, { assertOver: { signCount: n } });
      assert.deepEqual([back.res.status, back.body], [400, FAILED], `count ${n}`);
    }
    assert.equal(h.passkeys(h.owner.user_id)[0].sign_count, 9);
    const clone = h.logs.filter((l) => l.evt === 'dash.passkey_counter');
    assert.equal(clone.length, 2);
    for (const l of clone) assert.deepEqual(Object.keys(l).sort(), ['evt', 'level', 'role'], 'by role only');

    const synced = await h.enrol(owner, h.owner.user_id);
    for (let i = 0; i < 3; i += 1) assert.equal((await h.signIn(synced, { assertOver: { signCount: 0 } })).res.status, 200, `zero, try ${i + 1}`);
  });
});

test('C4 removing a passkey: the owner removes anyone\'s from People, a member only their own from Setup; staff get 403 for another\'s', async () => {
  await withPasskeys(async (h) => {
    const owner = await h.login('0593296933');
    const staff = await h.login('0500000001');
    const ownerKey = await h.enrol(owner, h.owner.user_id);
    const staffKey = await h.enrol(staff, h.staff.user_id);
    const staffKey2 = await h.enrol(staff, h.staff.user_id);

    // Staff cannot remove the owner's, by form or by JSON: the same refusal as one that does not exist.
    const json = await h.postJson('/v1/admin/passkeys/remove', { cred: ownerKey.credIdB64 }, { cookies: [staff] });
    assert.deepEqual([json.status, await json.json()], [403, { error: 'forbidden' }]);
    const nothing = await h.postJson('/v1/admin/passkeys/remove', { cred: Buffer.alloc(16, 3).toString('base64url') }, { cookies: [staff] });
    assert.deepEqual([nothing.status, await nothing.json()], [403, { error: 'forbidden' }]);
    const form = await h.postForm('/v1/admin/passkeys/remove', { _dash: '1', cred: ownerKey.credIdB64, from: 'people' }, { cookies: [staff] });
    assert.deepEqual([form.status, form.headers.get('location')], [303, '/dashboard/integrations?error=passkey_not_found'], 'staff always go back to Setup');
    assert.equal(h.passkeys(h.owner.user_id).length, 1);

    // Their own, from Setup.
    const mine = await h.postForm('/v1/admin/passkeys/remove', { _dash: '1', cred: staffKey.credIdB64, from: 'setup' }, { cookies: [staff] });
    assert.deepEqual([mine.status, mine.headers.get('location')], [303, '/dashboard/integrations?ok=passkey_removed']);
    assert.equal(h.passkeys(h.staff.user_id).length, 1);

    // The owner, from People: anyone's; from Setup: back to Setup; anything else in `from` is Setup.
    const people = await h.postForm('/v1/admin/passkeys/remove', { _dash: '1', cred: staffKey2.credIdB64, from: 'people' }, { cookies: [owner] });
    assert.deepEqual([people.status, people.headers.get('location')], [303, '/dashboard/team/people?ok=passkey_removed']);
    assert.deepEqual(h.passkeys(h.staff.user_id), []);
    const missing = await h.postForm('/v1/admin/passkeys/remove', { _dash: '1', cred: staffKey2.credIdB64, from: 'people' }, { cookies: [owner] });
    assert.deepEqual([missing.status, missing.headers.get('location')], [303, '/dashboard/team/people?error=passkey_not_found']);
    const odd = await h.postForm('/v1/admin/passkeys/remove', { _dash: '1', cred: ownerKey.credIdB64, from: 'https://evil.example' }, { cookies: [owner] });
    assert.deepEqual([odd.status, odd.headers.get('location')], [303, '/dashboard/integrations?ok=passkey_removed']);
    const jsonMissing = await h.postJson('/v1/admin/passkeys/remove', { cred: ownerKey.credIdB64 }, { cookies: [owner] });
    assert.deepEqual([jsonMissing.status, await jsonMissing.json()], [404, { error: 'passkey_not_found' }]);

    const removed = h.audit.recent(50).filter((r) => r.action === 'passkey_remove');
    assert.deepEqual(removed.map((r) => [r.user_id, r.target]).reverse(),
      [[h.staff.user_id, h.staff.user_id], [h.owner.user_id, h.staff.user_id], [h.owner.user_id, h.owner.user_id]]);
    assertNothingLeaked(h, [ownerKey.credIdB64, staffKey.credIdB64, staffKey2.credIdB64]);
  });
});

test('C4 every passkey write is refused from another origin or without the marker; signed out, the admin ones are 401', async () => {
  await withPasskeys(async (h) => {
    const owner = await h.login('0593296933');
    const fa = await h.enrol(owner, h.owner.user_id);
    const keys = h.passkeys(h.owner.user_id).length;
    const sessionsBefore = h.sessions();
    const evil = { ...MARK, Origin: 'https://evil.example' };

    for (const p of ['/v1/admin/passkeys/options', '/v1/admin/passkeys', '/v1/admin/passkeys/remove']) {
      const foreign = await h.postJson(p, { cred: fa.credIdB64 }, { cookies: [owner], headers: evil });
      assert.equal(foreign.status, 403, `${p}: foreign origin`);
      const unmarked = await h.postJson(p, { cred: fa.credIdB64 }, { cookies: [owner], headers: {} });
      assert.equal(unmarked.status, 403, `${p}: no marker`);
      assert.equal(h.cookieOf(unmarked, 'bona_dash_pk'), undefined, `${p}: no challenge handed out`);
      const out = await h.postJson(p, { cred: fa.credIdB64 }, {});
      assert.equal(out.status, 401, `${p}: signed out`);
      assert.equal((await h.get(p, { cookies: [owner] })).status, 404, `${p}: GET is nothing`);
    }
    for (const p of ['/dashboard/login/passkey/options', '/dashboard/login/passkey/verify']) {
      const foreign = await h.postJson(p, {}, { headers: evil });
      assert.deepEqual([foreign.status, await foreign.json()], [403, { error: 'forbidden' }], `${p}: foreign origin`);
      const unmarked = await h.postJson(p, {}, { headers: {} });
      assert.deepEqual([unmarked.status, await unmarked.json()], [403, { error: 'forbidden' }], `${p}: no marker`);
      assert.equal(h.cookieOf(unmarked, 'bona_dash_pk'), undefined, `${p}: no challenge handed out`);
      assert.equal((await h.get(p)).status, 405, `${p}: only POST`);
    }
    // The sign-in endpoints want the marker as a header (a form's field is not enough) and a JSON body.
    assert.equal((await h.postForm('/dashboard/login/passkey/options', { _dash: '1' })).status, 403);
    assert.equal((await h.postForm('/dashboard/login/passkey/options', { _dash: '1' }, { headers: MARK })).status, 415);
    assert.equal(h.passkeys(h.owner.user_id).length, keys);
    assert.equal(h.sessions(), sessionsBefore);
  });
});

test('C4 the signed-out passkey endpoints are limited to 20 a 10 minutes per address, each', async () => {
  await withPasskeys(async (h) => {
    for (let i = 0; i < 20; i += 1) assert.equal((await h.postJson('/dashboard/login/passkey/options', {})).status, 200, `options ${i + 1}`);
    const limited = await h.postJson('/dashboard/login/passkey/options', {});
    assert.equal(limited.status, 429);
    assert.deepEqual(await limited.json(), { error: 'rate_limited' });
    assert.equal(h.cookieOf(limited, 'bona_dash_pk'), undefined);
    for (let i = 0; i < 20; i += 1) assert.equal((await h.postJson('/dashboard/login/passkey/verify', {})).status, 400, `verify ${i + 1}`);
    assert.equal((await h.postJson('/dashboard/login/passkey/verify', {})).status, 429);
  });
});

test('C4 the signed-out endpoints answer the same for a signed-in browser: no account is told apart by them', async () => {
  await withPasskeys(async (h) => {
    const owner = await h.login('0593296933');
    const opts = await h.postJson('/dashboard/login/passkey/options', {}, { cookies: [owner] });
    assert.equal(opts.status, 200);
    const { publicKey } = await opts.json();
    assert.deepEqual(publicKey.allowCredentials, [], 'never a list of anyone\'s credentials');
    assert.equal(Object.hasOwn(publicKey, 'user'), false);
  });
});

/* ---------------- C5: the pages ---------------- */

test('C5 the Desk offers Face ID until the member has a passkey or says "Not now" (30 days, this browser)', async () => {
  await withPasskeys(async (h) => {
    const owner = await h.login('0593296933');
    const desk = async (cookies) => (await h.get('/dashboard', { cookies })).text();
    assert.match(await desk([owner]), /id="pk-offer"/);

    const later = await h.postForm('/dashboard/pk-later', { _dash: '1' }, { cookies: [owner] });
    assert.deepEqual([later.status, later.headers.get('location')], [303, '/dashboard']);
    assert.equal(h.setCookieOf(later, 'bona_pk_later'), 'bona_pk_later=1; HttpOnly; Secure; SameSite=Lax; Path=/dashboard; Max-Age=2592000');
    assert.doesNotMatch(await desk([owner, 'bona_pk_later=1']), /id="pk-offer"/);
    assert.match(await desk([owner, 'bona_pk_later=0']), /id="pk-offer"/, 'only the value we set counts');

    // "Not now" is a write like any other: our origin, the marker, signed in, POST.
    const evil = await h.postForm('/dashboard/pk-later', { _dash: '1' }, { cookies: [owner], headers: { Origin: 'https://evil.example' } });
    assert.equal(evil.status, 403);
    assert.equal(h.setCookieOf(evil, 'bona_pk_later'), null);
    const unmarked = await h.postForm('/dashboard/pk-later', {}, { cookies: [owner] });
    assert.equal(unmarked.status, 403);
    assert.equal(h.setCookieOf(unmarked, 'bona_pk_later'), null);
    const out = await h.postForm('/dashboard/pk-later', { _dash: '1' });
    assert.equal(out.status, 302);
    assert.equal(h.setCookieOf(out, 'bona_pk_later'), null);
    assert.equal((await h.get('/dashboard/pk-later', { cookies: [owner] })).status, 405);

    await h.enrol(owner, h.owner.user_id);
    assert.doesNotMatch(await desk([owner]), /id="pk-offer"/, 'a member with a passkey is not asked again');
  });
});

test('C5 Setup lists only the signed-in member\'s own passkeys; the owner\'s People tab lists everyone\'s', async () => {
  await withPasskeys(async (h) => {
    const owner = await h.login('0593296933');
    const staff = await h.login('0500000001');
    const ownerKey = await h.enrol(owner, h.owner.user_id);
    const staffKey = await h.enrol(staff, h.staff.user_id);

    const mine = await (await h.get('/dashboard/integrations?ok=passkey_added', { cookies: [staff] })).text();
    assert.match(mine, /Face ID and fingerprint/);
    assert.match(mine, new RegExp(`name="cred" value="${staffKey.credIdB64}"`));
    assert.doesNotMatch(mine, new RegExp(ownerKey.credIdB64), 'never another member\'s');
    assert.match(mine, /<div class="ok">Face ID is set up on this device\.<\/div>/);
    assert.match(mine, /data-pk-add hidden/);

    const people = await (await h.get('/dashboard/team/people', { cookies: [owner] })).text();
    assert.match(people, new RegExp(`name="cred" value="${ownerKey.credIdB64}"`));
    assert.match(people, new RegExp(`name="cred" value="${staffKey.credIdB64}"`));
    assert.match(people, /name="from" value="people"/);
    assert.doesNotMatch(await (await h.get('/dashboard/team/switches', { cookies: [owner] })).text(), new RegExp(staffKey.credIdB64));
    assert.equal((await h.get('/dashboard/team/people', { cookies: [staff] })).status, 403, 'staff still cannot open Team');
  });
});

test('C5 the login page carries the Face ID button and login.js, on both steps', async () => {
  await withPasskeys(async (h) => {
    for (const p of ['/dashboard/login', '/dashboard/login?step=code']) {
      const html = await (await h.get(p)).text();
      assert.match(html, /id="pk-signin"/, p);
      assert.equal((html.match(/<script\b[^>]*>/g) ?? []).join('|'), '<script src="/dashboard/login.js" defer>', p);
    }
  });
});
