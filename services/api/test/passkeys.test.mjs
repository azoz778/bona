/**
 * The passkey store (2026-12-13 spec §3.1): the `passkeys` rows, a person's WebAuthn user id, and the in-memory
 * WebAuthn challenges, each bound to the hash of a cookie nonce, single use, two minutes, at most 200 live.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDb } from '../lib/db.mjs';
import { createTeam } from '../lib/team.mjs';
import {
  createPasskeys, labelFromUa, PK_COOKIE_NAME, CHALLENGE_TTL_MS, MAX_LIVE_CHALLENGES, MAX_PASSKEYS,
} from '../lib/dashboard/passkeys.mjs';

const NOW = 1_790_500_000_000;
const b64url = (n) => crypto.randomBytes(n).toString('base64url');

function harness() {
  const db = openDb(':memory:');
  let clock = NOW;
  const now = () => clock;
  const team = createTeam(db, { now });
  const owner = team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const sara = team.addUser({ name: 'Sara', phone: '966500000001' });
  const pk = createPasskeys({ db, team, now });
  const key = (over = {}) => ({ userId: sara.user_id, credId: b64url(16), publicKey: 'MFkw', alg: -7, signCount: 0, label: 'iPhone', ...over });
  return { db, team, owner, sara, pk, key, tick: (ms) => { clock += ms; } };
}

test('the limits and the cookie name are the spec\'s', () => {
  assert.equal(PK_COOKIE_NAME, 'bona_dash_pk');
  assert.equal(CHALLENGE_TTL_MS, 120_000);
  assert.equal(MAX_LIVE_CHALLENGES, 200);
  assert.equal(MAX_PASSKEYS, 10);
});

test('webauthnId: 16 random bytes in base64url, made once per person and kept; none for nobody', () => {
  const { db, pk, owner, sara } = harness();
  const a = pk.webauthnId(sara.user_id);
  assert.match(a, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(Buffer.from(a, 'base64url').length, 16);
  assert.equal(pk.webauthnId(sara.user_id), a, 'the same on every call');
  assert.equal(db.db.prepare('SELECT webauthn_id FROM users WHERE user_id = ?').get(sara.user_id).webauthn_id, a);
  const b = pk.webauthnId(owner.user_id);
  assert.notEqual(b, a);
  assert.ok(!a.includes('966') && !a.includes(sara.user_id), 'never the phone or the user id');
  assert.equal(pk.webauthnId('USR-nobody'), null);
  assert.equal(pk.webauthnId(null), null);
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM users WHERE webauthn_id IS NOT NULL").get().n, 2);
});

test('a challenge is 32 random bytes, bound to the hash of a hex nonce, taken once, for its own kind only', () => {
  const { pk, sara } = harness();
  const c = pk.newChallenge('create', { userId: sara.user_id });
  assert.match(c.nonce, /^[0-9a-f]{32}$/);
  assert.match(c.challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(c.challenge, 'base64url').length, 32);
  assert.deepEqual(pk.takeChallenge(c.nonce, 'create'), { challenge: c.challenge, userId: sara.user_id });
  assert.equal(pk.takeChallenge(c.nonce, 'create'), null, 'single use');

  const g = pk.newChallenge('get');
  assert.equal(pk.takeChallenge(g.nonce, 'create'), null, 'a sign-in challenge never registers');
  assert.equal(pk.takeChallenge(g.nonce, 'get'), null, 'and a try of the wrong kind burns it');
  const g2 = pk.newChallenge('get');
  assert.deepEqual(pk.takeChallenge(g2.nonce, 'get'), { challenge: g2.challenge, userId: null });

  for (const bad of [null, undefined, '', 'x', 'F'.repeat(32), 'a'.repeat(31), 'a'.repeat(33), 42, {}]) {
    assert.equal(pk.takeChallenge(bad, 'get'), null, JSON.stringify(bad));
  }
  assert.throws(() => pk.newChallenge('other'), TypeError);
});

test('a challenge lives two minutes; the map keeps only nonce hashes and at most 200 live, the oldest dropped first', () => {
  const { pk, tick } = harness();
  const a = pk.newChallenge('get');
  tick(CHALLENGE_TTL_MS);
  const b = pk.newChallenge('get');
  tick(1);
  assert.equal(pk.takeChallenge(a.nonce, 'get'), null, 'past two minutes');
  assert.ok(pk.takeChallenge(b.nonce, 'get'), 'within two minutes');

  const made = Array.from({ length: MAX_LIVE_CHALLENGES + 5 }, () => pk.newChallenge('get'));
  assert.equal(pk.liveChallenges(), MAX_LIVE_CHALLENGES);
  for (const c of made.slice(0, 5)) assert.equal(pk.takeChallenge(c.nonce, 'get'), null, 'the oldest went');
  assert.ok(pk.takeChallenge(made.at(-1).nonce, 'get'));
  assert.ok(pk.takeChallenge(made[5].nonce, 'get'));
});

test('add, list, find: one row per credential, at most ten a person, only for an active member', () => {
  const { pk, key, sara, owner, team, tick } = harness();
  const first = key({ label: 'iPhone' });
  assert.deepEqual(pk.add(first), { ok: true });
  tick(1000);
  const second = key({ alg: -257, signCount: 7, label: 'Windows PC' });
  assert.deepEqual(pk.add(second), { ok: true });
  assert.deepEqual(pk.add({ ...first, userId: owner.user_id }), { ok: false, error: 'exists' }, 'a credential id is anyone\'s once');

  assert.deepEqual(pk.list(sara.user_id), [
    { cred_id: first.credId, label: 'iPhone', created: NOW, last_used: null },
    { cred_id: second.credId, label: 'Windows PC', created: NOW + 1000, last_used: null },
  ]);
  assert.deepEqual(pk.list(owner.user_id), []);
  assert.equal(pk.count(sara.user_id), 2);
  assert.deepEqual(pk.find(second.credId), {
    cred_id: second.credId, user_id: sara.user_id, public_key: 'MFkw', alg: -257, sign_count: 7, created: NOW + 1000, last_used: null, label: 'Windows PC',
  });
  assert.equal(pk.find(b64url(16)), null);
  for (const bad of [null, '', 'a b', 'a'.repeat(1400), 42]) assert.equal(pk.find(bad), null, JSON.stringify(bad));

  for (let i = pk.count(sara.user_id); i < MAX_PASSKEYS; i += 1) assert.equal(pk.add(key()).ok, true);
  assert.deepEqual(pk.add(key()), { ok: false, error: 'too_many' });
  assert.equal(pk.count(sara.user_id), MAX_PASSKEYS);

  team.deactivateUser(sara.user_id);
  team.reactivateUser(sara.user_id);
  team.deactivateUser(sara.user_id);
  assert.deepEqual(pk.add(key()), { ok: false, error: 'no_user' }, 'a deactivated member gets none');
  assert.deepEqual(pk.add(key({ userId: 'USR-nobody' })), { ok: false, error: 'no_user' });
  for (const over of [{ alg: -8 }, { credId: '' }, { credId: 'a+b' }, { publicKey: '' }, { publicKey: 42 }, { signCount: -1 }, { signCount: 1.5 }, { label: 42 }]) {
    assert.deepEqual(pk.add(key({ userId: owner.user_id, ...over })), { ok: false, error: 'bad_input' }, JSON.stringify(over));
  }
});

test('touch stores the new count and when it was used, only over the count it was read with', () => {
  const { pk, key, tick } = harness();
  const k = key({ signCount: 3 });
  pk.add(k);
  tick(5000);
  assert.equal(pk.touch(k.credId, 4, { from: 3 }), true);
  assert.deepEqual([pk.find(k.credId).sign_count, pk.find(k.credId).last_used], [4, NOW + 5000]);
  assert.equal(pk.touch(k.credId, 9, { from: 3 }), false, 'someone else moved it first: nothing written');
  assert.equal(pk.find(k.credId).sign_count, 4);
  assert.equal(pk.touch(b64url(16), 1, { from: 0 }), false);
});

test('remove: anyone\'s for an owner, only one\'s own when a user id is given; removeAllFor clears one person', () => {
  const { pk, key, sara, owner } = harness();
  const mine = key();
  const theirs = key({ userId: owner.user_id });
  pk.add(mine);
  pk.add(theirs);
  assert.equal(pk.remove(theirs.credId, { userId: sara.user_id }), null, 'not hers');
  assert.ok(pk.find(theirs.credId));
  assert.deepEqual(pk.remove(mine.credId, { userId: sara.user_id }), { user_id: sara.user_id });
  assert.equal(pk.find(mine.credId), null);
  assert.equal(pk.remove(mine.credId), null, 'already gone');
  assert.deepEqual(pk.remove(theirs.credId), { user_id: owner.user_id }, 'with no user id: anyone\'s');
  for (const bad of [null, '', 'a b']) assert.equal(pk.remove(bad), null);

  pk.add(key());
  pk.add(key());
  pk.add(key({ userId: owner.user_id }));
  assert.equal(pk.removeAllFor(sara.user_id), 2);
  assert.deepEqual([pk.count(sara.user_id), pk.count(owner.user_id)], [0, 1]);
});

test('labelFromUa names the device in plain words, never more', () => {
  const ua = {
    iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    ipad: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    android: 'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };
  assert.equal(labelFromUa(ua.iphone), 'iPhone');
  assert.equal(labelFromUa(ua.ipad), 'iPad');
  assert.equal(labelFromUa(ua.android), 'Android phone');
  assert.equal(labelFromUa(ua.windows), 'Windows PC');
  assert.equal(labelFromUa(ua.mac), 'Mac');
  assert.equal(labelFromUa(ua.linux), 'Device');
  for (const v of [null, undefined, '', 42, {}]) assert.equal(labelFromUa(v), 'Device');
});

test('a flood of sign-in challenges never evicts a live create challenge', () => {
  const { pk, sara } = harness();
  const c = pk.newChallenge('create', { userId: sara.user_id });
  for (let i = 0; i < MAX_LIVE_CHALLENGES * 2; i++) pk.newChallenge('get');
  assert.equal(pk.liveChallenges(), MAX_LIVE_CHALLENGES);
  assert.deepEqual(pk.takeChallenge(c.nonce, 'create'), { challenge: c.challenge, userId: sara.user_id });
});
