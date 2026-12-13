/**
 * QR sign-in rows (2026-12-13 easy-staff-sign-in design §5): the PC asks, a signed-in phone approves or cancels, the PC
 * collects once.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDb } from '../lib/db.mjs';
import { createTeam } from '../lib/team.mjs';
import { createQrLogins, QR_TTL_MS, QR_COLLECT_GRACE_MS, QR_LAST_MS } from '../lib/dashboard/qr-login.mjs';

const NOW = 1_790_500_000_000;
const sha256 = (v) => crypto.createHash('sha256').update(String(v), 'utf8').digest('hex');

function harness() {
  let clock = NOW;
  const db = openDb(':memory:');
  const team = createTeam(db, { now: () => clock });
  const owner = team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const staff = team.addUser({ name: 'Sara', phone: '0500000001', role: 'staff' });
  const qr = createQrLogins({ db, team, now: () => clock });
  return { db, team, owner, staff, qr, tick: (ms) => { clock += ms; } };
}

test('Q5-1 create: two random secrets, only their hashes kept, two minutes, waiting', () => {
  const h = harness();
  assert.equal(QR_TTL_MS, 120_000);
  const r = h.qr.create({ label: 'Chrome on Windows' });
  assert.match(r.token, /^[A-Za-z0-9_-]{43}$/);
  assert.match(r.poll, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(r.token, r.poll);
  assert.equal(r.expires, NOW + QR_TTL_MS);
  const row = h.db.db.prepare('SELECT * FROM qr_logins').get();
  assert.deepEqual([row.token_hash, row.poll_hash, row.label, row.state, row.expires], [sha256(r.token), sha256(r.poll), 'Chrome on Windows', 'waiting', NOW + QR_TTL_MS]);
  assert.ok(!JSON.stringify(row).includes(r.token) && !JSON.stringify(row).includes(r.poll));
  h.db.close();
});

test('Q5-2 view: the waiting row\'s label and time; nothing after expiry, a decision, or for a bad token', () => {
  const h = harness();
  const r = h.qr.create({ label: 'Edge on Windows' });
  assert.deepEqual(h.qr.view(r.token), { label: 'Edge on Windows', created: NOW, expires: NOW + QR_TTL_MS });
  for (const bad of [null, '', 'x', r.poll]) assert.equal(h.qr.view(bad), null);
  h.tick(QR_TTL_MS + 1);
  assert.equal(h.qr.view(r.token), null);
  const d = h.qr.create({ label: 'x' });
  h.qr.deny(d.token);
  assert.equal(h.qr.view(d.token), null);
  h.db.close();
});

test('Q5-3 approve: waiting, in time, an active person; once; the PC then collects once and is that person', () => {
  const h = harness();
  const r = h.qr.create({ label: 'x' });
  assert.deepEqual(h.qr.collect(r.poll), { state: 'waiting' });
  assert.equal(h.qr.approve(r.token, h.staff), true);
  assert.equal(h.qr.approve(r.token, h.owner), false, 'once');
  const row = h.db.db.prepare('SELECT state, approver_id, decided FROM qr_logins').get();
  assert.deepEqual([row.state, row.approver_id, row.decided], ['approved', h.staff.user_id, NOW]);
  const got = h.qr.collect(r.poll);
  assert.equal(got.state, 'in');
  assert.equal(got.user.user_id, h.staff.user_id);
  assert.deepEqual(h.qr.collect(r.poll), { state: 'expired' }, 'once');
  assert.equal(h.db.db.prepare('SELECT state FROM qr_logins').get().state, 'used');
  assert.deepEqual(h.qr.collect('x'), { state: 'expired' });
  assert.deepEqual(h.qr.collect(r.token), { state: 'expired' }, 'the phone\'s token is not the PC\'s poll secret');
  h.db.close();
});

test('Q5-4 approve is refused for an inactive person, a late scan (the last 10 s too), or a denied row; an approval with 10 s left gets 30 s to be collected', () => {
  const h = harness();
  const a = h.qr.create({ label: 'x' });
  h.team.deactivateUser(h.staff.user_id);
  assert.equal(h.qr.approve(a.token, h.staff), false);
  assert.equal(h.qr.approve(a.token, null), false);
  const late = h.qr.create({ label: 'x' });
  h.tick(QR_TTL_MS + 1);
  assert.equal(h.qr.approve(late.token, h.owner), false);
  const d = h.qr.create({ label: 'x' });
  assert.equal(h.qr.deny(d.token), true);
  assert.equal(h.qr.deny(d.token), false);
  assert.equal(h.qr.approve(d.token, h.owner), false);
  assert.deepEqual(h.qr.collect(d.poll), { state: 'expired' });
  const last = h.qr.create({ label: 'x' });
  h.tick(QR_TTL_MS - 1000);
  assert.equal(h.qr.approve(last.token, h.owner), false, 'one second left: the PC is already showing a new QR');
  const near = h.qr.create({ label: 'x' });
  h.tick(QR_TTL_MS - QR_LAST_MS);
  assert.equal(h.qr.approve(near.token, h.owner), true);
  h.tick(QR_COLLECT_GRACE_MS - 1000);
  assert.equal(h.qr.collect(near.poll).state, 'in');
  h.db.close();
});

test('Q5-5 an approval whose person is turned off before the PC collects is not a sign-in', () => {
  const h = harness();
  const r = h.qr.create({ label: 'x' });
  h.qr.approve(r.token, h.staff);
  h.team.deactivateUser(h.staff.user_id);
  assert.deepEqual(h.qr.collect(r.poll), { state: 'expired' });
  h.tick(QR_TTL_MS + QR_COLLECT_GRACE_MS + 1);
  h.qr.prune();
  assert.equal(h.db.db.prepare('SELECT COUNT(*) AS n FROM qr_logins').get().n, 0);
  h.db.close();
});
