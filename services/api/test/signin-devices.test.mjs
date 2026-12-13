/**
 * Known devices and the new-device alert (2026-12-13 easy-staff-sign-in design §7): the device label, the
 * `bona_dev` cookie, the first device (no alert), a new one (an alert link), and what that link may do.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDb, tokenHash } from '../lib/db.mjs';
import { createTeam } from '../lib/team.mjs';
import {
  createDevices, deviceLabel, readDevice, deviceCookieValue, newDeviceValue, deviceHash, alertMessage, isAlertMessage,
  DEVICE_COOKIE, ALERT_TTL_MS, ALERT_ALL_MS,
} from '../lib/dashboard/devices.mjs';

const NOW = 1_790_500_000_000;
const sha256 = (v) => crypto.createHash('sha256').update(String(v), 'utf8').digest('hex');

function harness() {
  let clock = NOW;
  const db = openDb(':memory:');
  const team = createTeam(db, { now: () => clock });
  const owner = team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const staff = team.addUser({ name: 'Sara', phone: '0500000001', role: 'staff' });
  const devices = createDevices({ db, now: () => clock });
  const session = (userId, token) => { db.createAuthSession(token, { now: clock, userId }); return tokenHash(token); };
  const sessions = (userId) => db.db.prepare('SELECT token_hash FROM auth_sessions WHERE user_id = ? ORDER BY token_hash').all(userId).map((r) => r.token_hash);
  return { db, team, owner, staff, devices, session, sessions, tick: (ms) => { clock += ms; }, get clock() { return clock; } };
}

const UA = {
  chromeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  edgeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  safariIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  chromeIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  samsung: 'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  firefoxMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:133.0) Gecko/20100101 Firefox/133.0',
  safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  opera: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0',
};

test('D7-1 deviceLabel: "<browser> on <device>" in plain words; anything unknown is plain too', () => {
  assert.equal(deviceLabel(UA.chromeWin), 'Chrome on Windows');
  assert.equal(deviceLabel(UA.edgeWin), 'Edge on Windows');
  assert.equal(deviceLabel(UA.safariIphone), 'Safari on iPhone');
  assert.equal(deviceLabel(UA.chromeIphone), 'Chrome on iPhone');
  assert.equal(deviceLabel(UA.samsung), 'Samsung Internet on Android');
  assert.equal(deviceLabel(UA.chromeAndroid), 'Chrome on Android');
  assert.equal(deviceLabel(UA.firefoxMac), 'Firefox on Mac');
  assert.equal(deviceLabel(UA.safariMac), 'Safari on Mac');
  assert.equal(deviceLabel(UA.ipad), 'Safari on iPad');
  assert.equal(deviceLabel(UA.linuxFirefox), 'Firefox on Linux');
  assert.equal(deviceLabel(UA.opera), 'Opera on Windows');
  for (const v of [undefined, null, '', 42, 'curl/8.0', '<script>']) assert.equal(deviceLabel(v), 'Browser on a device', String(v));
});

test('D7-2 the bona_dev cookie: 32 random bytes in base64url, HttpOnly, Secure, Lax, Path=/, 400 days; only its own shape is read', () => {
  const v = newDeviceValue();
  assert.match(v, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(v, newDeviceValue());
  assert.equal(DEVICE_COOKIE, 'bona_dev');
  assert.equal(deviceCookieValue(v), `bona_dev=${v}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=34560000`);
  assert.equal(readDevice({ headers: { cookie: `a=b; bona_dev=${v}` } }), v);
  for (const bad of ['', 'x', 'a'.repeat(42), `${'a'.repeat(42)}!`, 'a'.repeat(44)]) {
    assert.equal(readDevice({ headers: { cookie: `bona_dev=${bad}` } }), null, bad);
  }
  assert.equal(readDevice({ headers: {} }), null);
  assert.equal(deviceHash(v), sha256(v));
});

test('D7-3 the first device ever: remembered, no alert; the same device again: no alert; a second device: an alert link (only its hash kept)', () => {
  const h = harness();
  const s1 = h.session(h.staff.user_id, 'tok-1');
  const first = h.devices.noteSignIn({ userId: h.staff.user_id, deviceHash: 'a'.repeat(64), label: 'Chrome on Windows', sessionHash: s1 });
  assert.deepEqual(first, { alert: null });
  h.tick(1000);
  assert.deepEqual(h.devices.noteSignIn({ userId: h.staff.user_id, deviceHash: 'a'.repeat(64), label: 'Chrome on Windows', sessionHash: s1 }), { alert: null });
  const row = h.db.db.prepare('SELECT * FROM known_devices WHERE user_id = ?').get(h.staff.user_id);
  assert.deepEqual([row.first_seen, row.last_seen, row.label], [NOW, NOW + 1000, 'Chrome on Windows']);
  const s2 = h.session(h.staff.user_id, 'tok-2');
  const second = h.devices.noteSignIn({ userId: h.staff.user_id, deviceHash: 'b'.repeat(64), label: 'Safari on iPhone', sessionHash: s2 });
  assert.match(second.alert.token, /^[A-Za-z0-9_-]{43}$/);
  const alert = h.db.db.prepare('SELECT * FROM signin_alerts').get();
  assert.deepEqual([alert.token_hash, alert.user_id, alert.session_hash, alert.label, alert.expires, alert.used],
    [sha256(second.alert.token), h.staff.user_id, s2, 'Safari on iPhone', NOW + 1000 + ALERT_TTL_MS, 0]);
  assert.ok(!JSON.stringify(h.db.db.prepare('SELECT * FROM signin_alerts').all()).includes(second.alert.token), 'never the token itself');
  // Another person's first device is their own first: no alert.
  assert.deepEqual(h.devices.noteSignIn({ userId: h.owner.user_id, deviceHash: 'b'.repeat(64), label: 'x', sessionHash: null }), { alert: null });
  // No device (a caller that could not tell): nothing remembered, no alert.
  assert.deepEqual(h.devices.noteSignIn({ userId: h.staff.user_id, deviceHash: null, label: 'x', sessionHash: s2 }), { alert: null });
  h.db.close();
});

test('D7-4 the alert link: a read changes nothing; the post signs out that one session, once; "all my devices" only within 10 minutes, once', () => {
  const h = harness();
  h.devices.noteSignIn({ userId: h.staff.user_id, deviceHash: 'a'.repeat(64), label: 'A', sessionHash: h.session(h.staff.user_id, 'tok-1') });
  const s2 = h.session(h.staff.user_id, 'tok-2');
  const s3 = h.session(h.staff.user_id, 'tok-3');
  const keepOwner = h.session(h.owner.user_id, 'tok-o');
  const { alert } = h.devices.noteSignIn({ userId: h.staff.user_id, deviceHash: 'b'.repeat(64), label: 'Safari on iPhone', sessionHash: s2 });
  assert.equal(h.devices.alertState(alert.token).state, 'live');
  assert.equal(h.devices.alertState(alert.token).label, 'Safari on iPhone');
  assert.equal(h.sessions(h.staff.user_id).length, 3, 'a read signs nobody out');
  for (const bad of [null, '', 'x', 'A'.repeat(43)]) {
    assert.equal(h.devices.alertState(bad).state, 'gone');
    assert.deepEqual(h.devices.alertSignOut(bad), { ok: false });
    assert.deepEqual(h.devices.alertSignOutAll(bad), { ok: false });
  }
  assert.deepEqual(h.devices.alertSignOutAll(alert.token), { ok: false }, 'all only after the one');
  const out = h.devices.alertSignOut(alert.token);
  assert.deepEqual(out, { ok: true, userId: h.staff.user_id, label: 'Safari on iPhone', signedOut: 1, ended: [s2] });
  assert.deepEqual(h.sessions(h.staff.user_id).sort(), [tokenHash('tok-1'), s3].sort(), 'that one session only');
  assert.deepEqual(h.devices.alertSignOut(alert.token), { ok: false }, 'once');
  assert.equal(h.devices.alertState(alert.token).state, 'all', 'the page now offers "all my devices"');
  h.tick(10 * 60_000 - 1);
  assert.deepEqual(h.devices.alertSignOutAll(alert.token), { ok: true, userId: h.staff.user_id, label: 'Safari on iPhone', signedOut: 2, ended: [tokenHash('tok-1'), s3].sort() });
  assert.deepEqual(h.sessions(h.staff.user_id), []);
  assert.deepEqual(h.sessions(h.owner.user_id), [keepOwner], 'nobody else');
  assert.deepEqual(h.devices.alertSignOutAll(alert.token), { ok: false }, 'once');
  assert.equal(h.devices.alertState(alert.token).state, 'gone');
  h.db.close();
});

test('D7-5 the alert link expires after 7 days; "all" after 10 minutes; prune keeps nothing past both', () => {
  const h = harness();
  h.devices.noteSignIn({ userId: h.staff.user_id, deviceHash: 'a'.repeat(64), label: 'A', sessionHash: null });
  const a = h.devices.noteSignIn({ userId: h.staff.user_id, deviceHash: 'b'.repeat(64), label: 'B', sessionHash: h.session(h.staff.user_id, 't2') }).alert;
  const b = h.devices.noteSignIn({ userId: h.staff.user_id, deviceHash: 'c'.repeat(64), label: 'C', sessionHash: h.session(h.staff.user_id, 't3') }).alert;
  assert.equal(h.devices.alertSignOut(b.token).ok, true);
  h.tick(ALERT_ALL_MS + 1);
  assert.deepEqual(h.devices.alertSignOutAll(b.token), { ok: false }, 'too late for all');
  h.tick(ALERT_TTL_MS);
  assert.equal(h.devices.alertState(a.token).state, 'gone');
  assert.deepEqual(h.devices.alertSignOut(a.token), { ok: false });
  h.devices.prune(h.clock);
  assert.equal(h.db.db.prepare('SELECT COUNT(*) AS n FROM signin_alerts').get().n, 0);
  h.db.close();
});

test('D7-6 the alert text: label, Riyadh time and the link; isAlertMessage knows it and nothing else', () => {
  const link = `https://api.example.test/dashboard/login/alert/${'A'.repeat(43)}`;
  // 13 Dec 2026 18:40 UTC = 21:40 Riyadh.
  const text = alertMessage({ label: 'Chrome on Windows', at: Date.UTC(2026, 11, 13, 18, 40), link });
  assert.equal(text, `New sign-in to Bona dashboard: Chrome on Windows, 13 Dec 21:40 Riyadh. Not you? Tap to sign it out: ${link}`);
  assert.equal(isAlertMessage(text), true);
  assert.equal(isAlertMessage(` ${text}\n`), true);
  for (const other of ['hello', 'Bona dashboard code: 123456 (valid 10 min)', `${text} and more`, text.replace('A'.repeat(43), 'short'), null, 42]) {
    assert.equal(isAlertMessage(other), false, String(other));
  }
});

test('D7-6 the first remembered device after the upgrade alerts when the person is signed in elsewhere (a live session from before, or one with no device); not for an ended one or one on this device', () => {
  const h = harness();
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);
  // A session from before v13: no device on it. The person now signs in on B: an alert.
  h.session(h.staff.user_id, 'old-1');
  const sNew = h.session(h.staff.user_id, 'new-1');
  const first = h.devices.noteSignIn({ userId: h.staff.user_id, deviceHash: B, label: 'Safari on iPhone', sessionHash: sNew });
  assert.match(first.alert?.token ?? '', /^[A-Za-z0-9_-]{43}$/, 'another live session = not the very first sign-in');
  assert.equal(h.db.db.prepare('SELECT device_hash FROM signin_alerts').get().device_hash, B, 'the alert knows its device');
  // The owner: the only other session has expired: no alert.
  h.db.db.prepare('INSERT INTO auth_sessions (token_hash, created, expires, user_id) VALUES (?, ?, ?, ?)').run('e'.repeat(64), NOW - 10, h.clock - 1, h.owner.user_id);
  const o = h.session(h.owner.user_id, 'own-1');
  assert.deepEqual(h.devices.noteSignIn({ userId: h.owner.user_id, deviceHash: A, label: 'x', sessionHash: o }), { alert: null });
  // A third person whose other live session is on this same device: no alert.
  const ali = h.team.addUser({ name: 'Ali', phone: '0500000002', role: 'staff' });
  h.db.createAuthSession('ali-1', { now: h.clock, userId: ali.user_id, deviceHash: A });
  const a2 = h.session(ali.user_id, 'ali-2');
  assert.deepEqual(h.devices.noteSignIn({ userId: ali.user_id, deviceHash: A, label: 'x', sessionHash: a2 }), { alert: null });
  h.db.close();
});

test('D7-7 the alert\'s "sign it out" ends every session of that person on that device and forgets the device; others stay; a sign-in there alerts again', () => {
  const h = harness();
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);
  const u = h.staff.user_id;
  h.devices.noteSignIn({ userId: u, deviceHash: A, label: 'A', sessionHash: h.session(u, 'tok-a') });
  h.db.createAuthSession('tok-b1', { now: h.clock, userId: u, deviceHash: B });
  const { alert } = h.devices.noteSignIn({ userId: u, deviceHash: B, label: 'B', sessionHash: tokenHash('tok-b1') });
  // The same device signs in again (no alert: it is known now), and the owner uses that device too.
  h.db.createAuthSession('tok-b2', { now: h.clock, userId: u, deviceHash: B });
  assert.deepEqual(h.devices.noteSignIn({ userId: u, deviceHash: B, label: 'B', sessionHash: tokenHash('tok-b2') }), { alert: null });
  h.db.createAuthSession('tok-ob', { now: h.clock, userId: h.owner.user_id, deviceHash: B });
  h.devices.noteSignIn({ userId: h.owner.user_id, deviceHash: B, label: 'B', sessionHash: tokenHash('tok-ob') });
  const out = h.devices.alertSignOut(alert.token);
  assert.deepEqual(out, { ok: true, userId: u, label: 'B', signedOut: 2, ended: [tokenHash('tok-b1'), tokenHash('tok-b2')].sort() });
  assert.deepEqual(h.sessions(u), [tokenHash('tok-a')], 'the other device stays in');
  assert.deepEqual(h.sessions(h.owner.user_id), [tokenHash('tok-ob')], 'nobody else');
  assert.deepEqual(h.db.db.prepare('SELECT device_hash FROM known_devices WHERE user_id = ?').all(u).map((r) => r.device_hash), [A], 'B is forgotten');
  assert.equal(h.db.db.prepare('SELECT COUNT(*) AS n FROM known_devices WHERE user_id = ?').get(h.owner.user_id).n, 1, 'the owner keeps B');
  h.db.createAuthSession('tok-b3', { now: h.clock, userId: u, deviceHash: B });
  assert.match(h.devices.noteSignIn({ userId: u, deviceHash: B, label: 'B', sessionHash: tokenHash('tok-b3') }).alert?.token ?? '', /^[A-Za-z0-9_-]{43}$/, 'B is new again');
  h.db.close();
});
