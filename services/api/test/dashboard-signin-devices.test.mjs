/**
 * Through the real routes (2026-12-13 easy-staff-sign-in design §6, §7, §9): every way in records how and on which
 * device, a second device gets the WhatsApp alert after the sign-in, the alert link signs that device out, and the
 * owner's history gets a row per try.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withSignin, devValue, sha256, UA, STAFF_PHONE, OWNER_PHONE, MARK, ORIGIN } from './helpers/signin-harness.mjs';
import { isAlertMessage } from '../lib/dashboard/devices.mjs';
import { createFakeAuthenticator, fromB64url } from './helpers/webauthn-fake.mjs';

const RP_ID = 'api.example.test';
const tokenOf = (text) => /\/dashboard\/login\/alert\/([A-Za-z0-9_-]{43})$/.exec(text)?.[1] ?? null;

test('E7-1 the login page gives a browser its device cookie once: HttpOnly, Secure, Lax, Path=/, 400 days', async () => {
  await withSignin(async (h) => {
    const first = await h.get('/dashboard/login');
    assert.equal(first.status, 200);
    const set = h.setCookieOf(first, 'bona_dev');
    assert.match(set, /^bona_dev=[A-Za-z0-9_-]{43}; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=34560000$/);
    const again = await h.get('/dashboard/login', { cookies: [`bona_dev=${devValue('a')}`] });
    assert.equal(h.setCookieOf(again, 'bona_dev'), null, 'not again while it has one');
    const odd = await h.get('/dashboard/login', { cookies: ['bona_dev=short'] });
    assert.match(h.setCookieOf(odd, 'bona_dev'), /^bona_dev=[A-Za-z0-9_-]{43};/, 'a cookie of the wrong shape is replaced');
  });
});

test('E6-1 a code sign-in stores method and device; the first device ever sends no alert; history says ok', async () => {
  await withSignin(async (h) => {
    const dev = devValue('a');
    await h.login(STAFF_PHONE, { dev, ua: UA.iphone });
    const [row] = h.sessionRows(h.staff.user_id);
    assert.deepEqual([row.method, row.device_hash, row.device_label], ['code', sha256(dev), 'Safari on iPhone']);
    assert.equal(h.alertsSent.length, 0, 'the very first device: no alert');
    assert.deepEqual(h.events().map((e) => [e.user_id, e.method, e.result, e.device_label]), [[h.staff.user_id, 'code', 'ok', 'Safari on iPhone']]);
    // The same device again: still no alert.
    await h.login(STAFF_PHONE, { dev, ua: UA.iphone });
    assert.equal(h.alertsSent.length, 0);
  });
});

test('E6-2 a sign-in from a browser without a device cookie gets one with the session', async () => {
  await withSignin(async (h) => {
    const { res } = await h.login(STAFF_PHONE, { dev: null, ua: UA.windows });
    const dev = h.cookieOf(res, 'bona_dev');
    assert.match(dev, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(h.sessionRows(h.staff.user_id)[0].device_hash, sha256(dev));
  });
});

test('E7-2 a second device: one WhatsApp alert to the member, after the response, from the code sender kind; the link is only in it', async () => {
  await withSignin(async (h) => {
    await h.login(STAFF_PHONE, { dev: devValue('a'), ua: UA.iphone });
    await h.login(STAFF_PHONE, { dev: devValue('b'), ua: UA.windows });
    assert.equal(h.alertsSent.length, 1);
    const a = h.alertsSent[0];
    assert.equal(a.jid, h.staff.wa_jid);
    assert.equal(a.kind, 'code');
    assert.equal(a.bypassSwitch, false);
    assert.ok(isAlertMessage(a.text), a.text);
    assert.match(a.text, /^New sign-in to Bona dashboard: Chrome on Windows, /);
    assert.ok(a.text.includes(`${ORIGIN}/dashboard/login/alert/`));
    const token = tokenOf(a.text);
    h.assertNothingLeaked([token]);
    // The owner's alert may pass a stopped sender, as the owner's code does.
    await h.login(OWNER_PHONE, { dev: devValue('c') });
    await h.login(OWNER_PHONE, { dev: devValue('d') });
    assert.equal(h.alertsSent.at(-1).bypassSwitch, true);
  });
});

test('E7-3 a sender that fails or throws never stops the sign-in; the failure is logged without the link', async () => {
  for (const sendAlert of [async () => ({ ok: false, error: 'down' }), async () => { throw new Error('boom'); }]) {
    await withSignin(async (h) => {
      await h.login(STAFF_PHONE, { dev: devValue('a') });
      const { res } = await h.login(STAFF_PHONE, { dev: devValue('b') });
      assert.equal(res.status, 303);
      assert.equal(h.sessionRows(h.staff.user_id).length, 2);
      assert.ok(h.logs.some((l) => l.evt === 'dash.alert_send_failed'));
    }, { sendAlert });
  }
  // A member without a WhatsApp number (Bona's users table requires one; this is the guard) gets no alert: logged.
  await withSignin(async (h) => {
    await h.login(STAFF_PHONE, { dev: devValue('a') });
    const r = h.routes.signin.afterSignIn({ user: { ...h.team.getUser(h.staff.user_id), wa_jid: null }, method: 'code', device: { hash: 'e'.repeat(64), label: 'x' }, token: 'tok' });
    assert.equal(r, undefined);
    await h.routes.signin.flush();
    assert.equal(h.alertsSent.length, 0);
    assert.ok(h.logs.some((l) => l.evt === 'dash.alert_no_number'));
  });
});

test('E6-3 the link, the wait and a passkey store link / link / passkey and the device', async () => {
  await withSignin(async (h) => {
    // The link tapped in the same browser that asked.
    const dev = devValue('a');
    const { nonce, link } = await h.askCode(STAFF_PHONE, { dev });
    const path = new URL(link).pathname;
    const tapped = await h.postForm(path, { _dash: '1' }, { cookies: [`bona_dash_try=${nonce}`, `bona_dev=${dev}`], headers: { 'User-Agent': UA.iphone } });
    assert.equal(tapped.status, 303);
    await h.routes.signin.flush();
    assert.deepEqual(h.sessionRows(h.staff.user_id).map((r) => [r.method, r.device_hash]), [['link', sha256(dev)]]);
    // The link approved on a phone; the waiting PC collects.
    const pc = devValue('b');
    const asked = await h.askCode(STAFF_PHONE, { dev: pc, ua: UA.windows });
    const other = await h.postForm(new URL(asked.link).pathname, { _dash: '1' }, { headers: { 'User-Agent': UA.iphone } });
    const choices = [...(await other.text()).matchAll(/name="pick" value="(\d\d)"/g)].map((m) => m[1]);
    const page = await (await h.get('/dashboard/login?step=code', { cookies: [`bona_dash_try=${asked.nonce}`] })).text();
    const match = /id="match">(\d\d)</.exec(page)[1];
    assert.ok(choices.includes(match));
    await h.postForm(`${new URL(asked.link).pathname}/approve`, { _dash: '1', pick: match });
    const waited = await h.postJson('/dashboard/login/wait', {}, { cookies: [`bona_dash_try=${asked.nonce}`, `bona_dev=${pc}`], headers: { ...MARK, 'User-Agent': UA.windows } });
    assert.equal((await waited.json()).state, 'in');
    await h.routes.signin.flush();
    assert.deepEqual(h.sessionRows(h.staff.user_id).map((r) => [r.method, r.device_label]), [['link', 'Safari on iPhone'], ['link', 'Chrome on Windows']]);
    assert.equal(h.alertsSent.length, 1, 'the PC was a second device');
    // A passkey.
    const { session } = await h.login(STAFF_PHONE, { dev });
    const opts = await h.postJson('/v1/admin/passkeys/options', {}, { cookies: [session] });
    const { publicKey } = await opts.json();
    const fa = createFakeAuthenticator({ rpId: RP_ID, origin: ORIGIN, userHandle: fromB64url(publicKey.user.id) });
    const reg = fa.register({ challenge: publicKey.challenge });
    const added = await h.postJson('/v1/admin/passkeys', { clientDataJSON: reg.clientDataJSON, attestationObject: reg.attestationObject },
      { cookies: [session, `bona_dash_pk=${h.cookieOf(opts, 'bona_dash_pk')}`] });
    assert.equal(added.status, 200);
    const pkDev = devValue('c');
    const o2 = await h.postJson('/dashboard/login/passkey/options', {});
    const got = fa.assert({ challenge: (await o2.json()).publicKey.challenge });
    const signedIn = await h.postJson('/dashboard/login/passkey/verify', {
      credId: got.rawId, clientDataJSON: got.clientDataJSON, authenticatorData: got.authenticatorData, signature: got.signature, userHandle: got.userHandle,
    }, { cookies: [`bona_dash_pk=${h.cookieOf(o2, 'bona_dash_pk')}`, `bona_dev=${pkDev}`], headers: { ...MARK, 'User-Agent': UA.iphone } });
    assert.equal(signedIn.status, 200);
    await h.routes.signin.flush();
    const last = h.sessionRows(h.staff.user_id).at(-1);
    assert.deepEqual([last.method, last.device_hash], ['passkey', sha256(pkDev)]);
    assert.deepEqual(h.events().filter((e) => e.result === 'ok').map((e) => e.method), ['link', 'link', 'code', 'passkey']);
  });
});

test('E7-4 the alert link: GET only shows; POST (origin + marker) signs that one session out, then "all my devices" within 10 minutes, once', async () => {
  await withSignin(async (h) => {
    const keep = await h.login(STAFF_PHONE, { dev: devValue('a') });
    const bad = await h.login(STAFF_PHONE, { dev: devValue('b'), ua: UA.windows });
    const ownerSession = await h.login(OWNER_PHONE, { dev: devValue('c') });
    const token = tokenOf(h.alertsSent[0].text);
    const path = `/dashboard/login/alert/${token}`;
    const page = await h.get(path);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('referrer-policy'), 'strict-origin');
    const html = await page.text();
    assert.match(html, /Chrome on Windows/);
    assert.match(html, new RegExp(`action="${path}"`));
    assert.equal(h.sessionRows(h.staff.user_id).length, 2, 'a read signs nobody out');
    // No marker, or another origin: refused, nothing changes.
    assert.equal((await h.postForm(path, {})).status, 303);
    assert.equal((await h.postForm(path, { _dash: '1' }, { headers: { Origin: 'https://evil.example' } })).status, 303);
    assert.equal(h.sessionRows(h.staff.user_id).length, 2);
    const out = await h.postForm(path, { _dash: '1' });
    assert.equal(out.status, 200);
    assert.match(await out.text(), new RegExp(`action="${path}/all"`));
    assert.deepEqual(h.sessionRows(h.staff.user_id).map((r) => r.token_hash), [sha256(keep.token)], 'only that one session');
    assert.equal((await h.get('/dashboard', { cookies: [bad.session] })).status, 302);
    assert.equal(h.auditRows('alert_signout').length, 1);
    assert.equal(h.auditRows('alert_signout')[0].user_id, h.staff.user_id);
    assert.deepEqual(h.events().filter((e) => e.result === 'alert_signout').map((e) => [e.user_id, e.method, e.device_label]), [[h.staff.user_id, 'alert', 'Chrome on Windows']]);
    // Once.
    assert.doesNotMatch(await (await h.postForm(path, { _dash: '1' })).text(), /Signed out\./);
    // All my devices.
    h.tick(9 * 60_000);
    const all = await h.postForm(`${path}/all`, { _dash: '1' });
    assert.equal(all.status, 200);
    assert.deepEqual(h.sessionRows(h.staff.user_id), []);
    assert.equal(h.sessionRows(h.owner.user_id).length, 1, 'nobody else');
    assert.ok(ownerSession);
    assert.equal(h.auditRows('alert_signout').length, 2);
    assert.match(await (await h.postForm(`${path}/all`, { _dash: '1' })).text(), /no longer works/);
    h.assertNothingLeaked([token]);
    assert.ok(!JSON.stringify(h.logs).includes(token));
  });
});

test('E9-1 the history: a wrong code, a spent code and too many tries are rows with the member; a decoy is no row', async () => {
  await withSignin(async (h) => {
    const dev = devValue('a');
    const { nonce } = await h.askCode(STAFF_PHONE, { dev });
    await h.postForm('/dashboard/login/verify', { _dash: '1', code: '000000' }, { cookies: [`bona_dash_try=${nonce}`, `bona_dev=${dev}`] });
    for (let i = 0; i < 5; i += 1) await h.postForm('/dashboard/login/verify', { _dash: '1', code: '000001' }, { cookies: [`bona_dash_try=${nonce}`] });
    const second = await h.askCode(STAFF_PHONE, { dev });
    h.tick(11 * 60_000);
    await h.postForm('/dashboard/login/verify', { _dash: '1', code: second.code }, { cookies: [`bona_dash_try=${second.nonce}`] });
    const decoy = await h.postForm('/dashboard/login/code', { _dash: '1', phone: '0555555555' });
    await h.postForm('/dashboard/login/verify', { _dash: '1', code: '123456' }, { cookies: [`bona_dash_try=${h.cookieOf(decoy, 'bona_dash_try')}`] });
    await h.routes.signin.flush();
    const rows = h.events().map((e) => [e.user_id, e.method, e.result]);
    assert.deepEqual(rows.slice(0, 1), [[h.staff.user_id, 'code', 'wrong_code']]);
    assert.ok(rows.some((r) => r[2] === 'refused'), 'too many tries');
    assert.deepEqual(rows.at(-1), [h.staff.user_id, 'code', 'expired']);
    assert.ok(rows.every((r) => r[0] === h.staff.user_id), 'a decoy writes no row');
  });
});

test('E9-2 a refused code\'s history row is written after the answer has gone (a member\'s refusal is no slower than a decoy\'s)', async () => {
  const atEnd = [];
  await withSignin(async (h) => {
    const { nonce } = await h.askCode(STAFF_PHONE, { dev: devValue('a') });
    atEnd.length = 0;
    const res = await h.postForm('/dashboard/login/verify', { _dash: '1', code: '000000' }, { cookies: [`bona_dash_try=${nonce}`] });
    assert.equal(res.status, 303);
    await h.routes.signin.flush();
    const verify = atEnd.filter((x) => x.p === '/dashboard/login/verify');
    assert.deepEqual(verify.map((x) => x.rows), [0], 'no row yet when the answer went');
    assert.deepEqual(h.events().map((e) => [e.user_id, e.method, e.result]), [[h.staff.user_id, 'code', 'wrong_code']], 'the row, right after');
  }, { onEnd: ({ p, events }) => atEnd.push({ p, rows: events().length }) });
});

test('E9-3 a refused passkey of a known key is a Sign-ins row for its person (after the answer); an unknown key writes none', async () => {
  const atEnd = [];
  await withSignin(async (h) => {
    const { session } = await h.login(STAFF_PHONE, { dev: devValue('a') });
    const opts = await h.postJson('/v1/admin/passkeys/options', {}, { cookies: [session] });
    const { publicKey } = await opts.json();
    const fa = createFakeAuthenticator({ rpId: RP_ID, origin: ORIGIN, userHandle: fromB64url(publicKey.user.id) });
    const reg = fa.register({ challenge: publicKey.challenge });
    assert.equal((await h.postJson('/v1/admin/passkeys', { clientDataJSON: reg.clientDataJSON, attestationObject: reg.attestationObject },
      { cookies: [session, `bona_dash_pk=${h.cookieOf(opts, 'bona_dash_pk')}`] })).status, 200);
    const tryWith = async (make) => {
      const o = await h.postJson('/dashboard/login/passkey/options', {});
      const got = make((await o.json()).publicKey.challenge);
      return h.postJson('/dashboard/login/passkey/verify', {
        credId: got.rawId, clientDataJSON: got.clientDataJSON, authenticatorData: got.authenticatorData, signature: got.signature, userHandle: got.userHandle,
      }, { cookies: [`bona_dash_pk=${h.cookieOf(o, 'bona_dash_pk')}`], headers: { ...MARK, 'User-Agent': UA.iphone } });
    };
    const before = h.events().length;
    atEnd.length = 0;
    // Sara's key, but signed for another challenge: refused, and a row for Sara.
    const bad = await tryWith(() => fa.assert({ challenge: 'A'.repeat(43) }));
    assert.equal(bad.status, 400);
    assert.deepEqual(atEnd.filter((x) => x.p === '/dashboard/login/passkey/verify').map((x) => x.rows), [before], 'no row before the answer');
    await h.routes.signin.flush();
    assert.deepEqual(h.events().slice(before).map((e) => [e.user_id, e.method, e.result, e.device_label]), [[h.staff.user_id, 'passkey', 'refused', 'Safari on iPhone']]);
    // A key nobody has: refused the same way, no row.
    const stranger = createFakeAuthenticator({ rpId: RP_ID, origin: ORIGIN, userHandle: fromB64url(publicKey.user.id) });
    stranger.register({ challenge: publicKey.challenge });
    const unknown = await tryWith((c) => stranger.assert({ challenge: c }));
    assert.equal(unknown.status, 400);
    assert.deepEqual(await unknown.json(), await bad.json(), 'the same answer');
    await h.routes.signin.flush();
    assert.equal(h.events().length, before + 1);
    // Sara's key, right: in, and an ok row.
    assert.equal((await tryWith((c) => fa.assert({ challenge: c }))).status, 200);
    await h.routes.signin.flush();
    assert.deepEqual(h.events().at(-1).result, 'ok');
  }, { onEnd: ({ p, events }) => atEnd.push({ p, rows: events().length }) });
});
