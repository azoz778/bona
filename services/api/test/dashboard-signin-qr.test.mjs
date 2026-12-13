/**
 * QR sign-in through the real routes (2026-12-13 easy-staff-sign-in design §5): the PC's QR and poll, the phone's
 * pages, approve and cancel, every gate, the limits, and the login page's panel.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withSignin, devValue, sha256, UA, STAFF_PHONE, MARK, ORIGIN } from './helpers/signin-harness.mjs';
import { qrDataUrl } from '../lib/dashboard/qrcode.mjs';
import { QR_TTL_MS, QR_LAST_MS } from '../lib/dashboard/qr-login.mjs';

/** A QR row made in the store (the token is otherwise only inside the QR image) and the PC's poll cookie. */
const pcRow = (h, label = 'Chrome on Windows') => {
  const r = h.routes.signin.qr.create({ label });
  return { ...r, pc: `bona_qr=${r.poll}`, path: `/dashboard/login/qr/${r.token}` };
};

test('Q5-1 qr/new: our origin, the X-Bona-Dash header and JSON; a data-URL SVG of the phone link and the poll cookie', async () => {
  await withSignin(async (h) => {
    assert.equal((await h.postJson('/dashboard/login/qr/new', {}, { headers: { ...MARK, Origin: 'https://evil.example' } })).status, 403);
    assert.equal((await h.postJson('/dashboard/login/qr/new', {}, { headers: {} })).status, 403, 'no header');
    assert.equal((await h.postForm('/dashboard/login/qr/new', { _dash: '1' })).status, 403, 'a form field is not enough');
    assert.equal((await h.postForm('/dashboard/login/qr/new', { _dash: '1' }, { headers: MARK })).status, 415);
    const res = await h.postJson('/dashboard/login/qr/new', {}, { headers: { ...MARK, 'User-Agent': UA.windows } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ttl, 120_000);
    assert.match(body.img, /^data:image\/svg\+xml;base64,/);
    const svg = Buffer.from(body.img.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8');
    assert.match(svg, /^<svg [^>]*viewBox="0 0 \d+ \d+"/);
    assert.doesNotMatch(svg, /dashboard|api\.example|login\/qr/, 'the link is only modules, never text');
    assert.match(h.setCookieOf(res, 'bona_qr'), /^bona_qr=[A-Za-z0-9_-]{43}; HttpOnly; Secure; SameSite=Lax; Path=\/dashboard\/login; Max-Age=120$/);
    const row = h.db.db.prepare('SELECT * FROM qr_logins').get();
    assert.equal(row.poll_hash, sha256(h.cookieOf(res, 'bona_qr')));
    assert.equal(row.label, 'Chrome on Windows');
    // The image is the QR of <publicApi>/dashboard/login/qr/<token> for the row's token: checked for a known token.
    assert.match(qrDataUrl(`${ORIGIN}/dashboard/login/qr/${'A'.repeat(43)}`), /^data:image\/svg\+xml;base64,/);
    assert.equal((await h.get('/dashboard/login/qr/new')).status, 405);
  });
});

test('Q5-2 qr/wait: no cookie or an unknown one is expired; a waiting row is waiting', async () => {
  await withSignin(async (h) => {
    assert.deepEqual(await (await h.postJson('/dashboard/login/qr/wait', {})).json(), { state: 'expired' });
    assert.deepEqual(await (await h.postJson('/dashboard/login/qr/wait', {}, { cookies: [`bona_qr=${'x'.repeat(43)}`] })).json(), { state: 'expired' });
    const row = pcRow(h);
    assert.deepEqual(await (await h.postJson('/dashboard/login/qr/wait', {}, { cookies: [row.pc] })).json(), { state: 'waiting' });
    assert.equal((await h.postJson('/dashboard/login/qr/wait', {}, { cookies: [row.pc], headers: {} })).status, 403);
  });
});

test('Q5-3 the phone: signed out, "sign in here first"; signed in, the PC\'s label and time with Approve and Cancel; gone, a plain page', async () => {
  await withSignin(async (h) => {
    const row = pcRow(h);
    const out = await h.get(row.path);
    assert.equal(out.status, 200);
    assert.equal(out.headers.get('referrer-policy'), 'strict-origin');
    assert.match(await out.text(), /Sign in on this phone first, then scan again\./);
    const { session } = await h.login(STAFF_PHONE, { dev: devValue('p') });
    const page = await (await h.get(row.path, { cookies: [session] })).text();
    assert.match(page, /Sign in on the computer\?/);
    assert.match(page, /Chrome on Windows, asked at \d{1,2} [A-Z][a-z]{2} \d{2}:\d{2} Riyadh time/);
    assert.match(page, /Approve only if you are looking at that screen yourself right now\./);
    assert.match(page, new RegExp(`action="${row.path}/approve"`));
    assert.match(page, new RegExp(`action="${row.path}/cancel"`));
    assert.match(await (await h.get('/dashboard/login/qr/nope', { cookies: [session] })).text(), /This code has expired/);
    assert.equal(h.db.db.prepare('SELECT state FROM qr_logins').get().state, 'waiting', 'a read changes nothing');
  });
});

test('Q5-4 approve: origin + marker + session; the PC then gets a session for the approver (method qr), once', async () => {
  await withSignin(async (h) => {
    const row = pcRow(h);
    const { session } = await h.login(STAFF_PHONE, { dev: devValue('p') });
    assert.equal((await h.postForm(`${row.path}/approve`, { _dash: '1' })).status, 200, 'no session: the sign-in-first page');
    assert.equal((await h.postForm(`${row.path}/approve`, {}, { cookies: [session] })).status, 303, 'no marker');
    assert.equal((await h.postForm(`${row.path}/approve`, { _dash: '1' }, { cookies: [session], headers: { Origin: 'https://evil.example' } })).status, 303);
    assert.equal(h.db.db.prepare('SELECT state FROM qr_logins').get().state, 'waiting');
    const ok = await h.postForm(`${row.path}/approve`, { _dash: '1' }, { cookies: [session] });
    assert.match(await ok.text(), /Approved\. The computer is signing in\./);
    assert.deepEqual(h.auditRows('qr_approve').map((r) => [r.user_id, r.meta]), [[h.staff.user_id, { label: 'Chrome on Windows' }]]);
    const pcDev = devValue('w');
    const waited = await h.postJson('/dashboard/login/qr/wait', { next: '/dashboard/leads/LEAD-20261213-aaaa0001' },
      { cookies: [row.pc, `bona_dev=${pcDev}`], headers: { ...MARK, 'User-Agent': UA.windows } });
    assert.deepEqual(await waited.json(), { state: 'in', next: '/dashboard/leads/LEAD-20261213-aaaa0001' });
    assert.equal(h.cookieOf(waited, 'bona_qr'), null, 'the poll cookie is cleared');
    const pcSession = h.cookieOf(waited, 'bona_dash');
    assert.equal((await h.get('/dashboard', { cookies: [`bona_dash=${pcSession}`] })).status, 200);
    await h.routes.signin.flush();
    const last = h.sessionRows(h.staff.user_id).at(-1);
    assert.deepEqual([last.method, last.device_hash, last.device_label], ['qr', sha256(pcDev), 'Chrome on Windows']);
    assert.equal(h.alertsSent.length, 1, 'the PC is a new device');
    assert.deepEqual(await (await h.postJson('/dashboard/login/qr/wait', {}, { cookies: [row.pc] })).json(), { state: 'expired' }, 'once');
    assert.match(await (await h.postForm(`${row.path}/approve`, { _dash: '1' }, { cookies: [session] })).text(), /This code has expired/, 'one use');
    h.assertNothingLeaked([row.token, row.poll]);
  });
});

test('Q5-5 cancel: the PC is told expired and shows a new QR; nobody is signed in', async () => {
  await withSignin(async (h) => {
    const row = pcRow(h);
    const { session } = await h.login(STAFF_PHONE, { dev: devValue('p') });
    const cancelled = await h.postForm(`${row.path}/cancel`, { _dash: '1' }, { cookies: [session] });
    assert.match(await cancelled.text(), /Cancelled\. The computer was not signed in\./);
    assert.deepEqual(await (await h.postJson('/dashboard/login/qr/wait', {}, { cookies: [row.pc] })).json(), { state: 'expired' });
    assert.equal(h.sessionRows(h.staff.user_id).length, 1);
  });
});

test('Q5-6 limits per address: qr/new 30 and approve 20 in 10 minutes', async () => {
  await withSignin(async (h) => {
    for (let i = 0; i < 30; i += 1) assert.equal((await h.postJson('/dashboard/login/qr/new', {})).status, 200, `new ${i}`);
    assert.equal((await h.postJson('/dashboard/login/qr/new', {})).status, 429);
    const { session } = await h.login(STAFF_PHONE, { dev: devValue('p') });
    for (let i = 0; i < 20; i += 1) await h.postForm(`/dashboard/login/qr/${'B'.repeat(43)}/approve`, { _dash: '1' }, { cookies: [session] });
    assert.equal((await h.postForm(`/dashboard/login/qr/${'B'.repeat(43)}/approve`, { _dash: '1' }, { cookies: [session] })).status, 429);
    h.tick(10 * 60_000 + 1);
    assert.equal((await h.postJson('/dashboard/login/qr/new', {})).status, 200);
  });
});

test('Q5-7 the login page: the QR panel beside the first step only, hidden until login.js shows it', async () => {
  await withSignin(async (h) => {
    const html = await (await h.get('/dashboard/login')).text();
    assert.match(html, /<div class="loginwrap"><div class="login">/);
    assert.match(html, /<aside class="qrpanel" data-qr hidden>/);
    assert.match(html, /Scan with your phone to sign in/);
    assert.match(html, /<img alt="[^"]+" width="200" height="200" hidden>/);
    const code = await (await h.get('/dashboard/login?step=code')).text();
    assert.doesNotMatch(code, /<aside class="qrpanel"|<div class="loginwrap">/);
  });
});

test('Q5-8 a QR\'s last 10 seconds: the phone can no longer open or approve it (the PC is about to show a new one); cancel still works', async () => {
  await withSignin(async (h) => {
    const { session } = await h.login(STAFF_PHONE, { dev: devValue('p') });
    const row = pcRow(h);
    h.tick(QR_TTL_MS - QR_LAST_MS);
    assert.match(await (await h.get(row.path, { cookies: [session] })).text(), /Approve/, 'exactly 10 s left: still open');
    h.tick(1);
    assert.match(await (await h.get(row.path, { cookies: [session] })).text(), /This code has expired/);
    assert.match(await (await h.postForm(`${row.path}/approve`, { _dash: '1' }, { cookies: [session] })).text(), /This code has expired/);
    assert.equal(h.db.db.prepare('SELECT state FROM qr_logins').get().state, 'waiting', 'nobody approved it');
    assert.deepEqual(await (await h.postJson('/dashboard/login/qr/wait', {}, { cookies: [row.pc] })).json(), { state: 'waiting' }, 'the PC renews it itself');
    assert.equal(h.auditRows('qr_approve').length, 0);
    // The module itself: view null, approve false, deny still true.
    const qr = h.routes.signin.qr;
    const r2 = qr.create({ label: 'x' });
    h.tick(QR_TTL_MS - QR_LAST_MS + 1);
    assert.equal(qr.view(r2.token), null);
    assert.equal(qr.approve(r2.token, h.staff), false);
    assert.equal(qr.deny(r2.token), true);
  });
});
