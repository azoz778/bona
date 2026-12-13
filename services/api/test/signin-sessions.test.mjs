/**
 * A person's own sessions, for My devices and the owner's "Sign out everywhere" (2026-12-13 easy-staff-sign-in
 * design §8): only their own, never anyone else's.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, tokenHash } from '../lib/db.mjs';
import { createSessions } from '../lib/dashboard/sessions.mjs';

const NOW = 1_790_500_000_000;
const CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function harness() {
  let clock = NOW;
  const db = openDb(':memory:');
  const sessions = createSessions({ db, now: () => clock });
  const open = (userId, token, o = {}) => { const { sid } = db.createAuthSession(token, { now: clock, userId, ...o }); clock += 1000; return { sid, hash: tokenHash(token) }; };
  return { db, sessions, open, tick: (ms) => { clock += ms; }, left: (u) => db.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ?').get(u).n };
}

test('S8-1 listFor: only that person\'s live sessions, newest first, with how, where, when and "this device"; an old row reads its label from the browser', () => {
  const h = harness();
  const a = h.open('U1', 'ta', { method: 'code', deviceLabel: 'Safari on iPhone' });
  const b = h.open('U1', 'tb', { method: 'google', deviceLabel: 'Chrome on Windows' });
  h.open('U2', 'tc', { method: 'code' });
  h.open('U1', 'td', { method: null, ua: CHROME_WIN, ttlMs: 10 }); // expired before the list
  h.db.db.prepare("INSERT INTO auth_sessions (token_hash, created, expires, ua, user_id, sid) VALUES ('old', 1, 9e15, ?, 'U1', 'oldsid')").run(CHROME_WIN);
  const list = h.sessions.listFor('U1', b.hash);
  assert.deepEqual(list.map((r) => [r.sid, r.method, r.label, r.current]), [
    [b.sid, 'google', 'Chrome on Windows', true],
    [a.sid, 'code', 'Safari on iPhone', false],
    ['oldsid', null, 'Chrome on Windows', false],
  ]);
  assert.ok(list.every((r) => !('token_hash' in r)), 'a token hash never leaves');
  assert.equal(h.sessions.countFor('U1'), 3);
  assert.equal(h.sessions.countFor('U2'), 1);
  h.db.close();
});

test('S8-2 signOut: one of my own by sid; someone else\'s sid or a bad one changes nothing', () => {
  const h = harness();
  const a = h.open('U1', 'ta');
  const other = h.open('U2', 'tb');
  assert.equal(h.sessions.signOut({ userId: 'U1', sid: other.sid }), null);
  assert.equal(h.left('U2'), 1);
  for (const bad of [null, '', 'x', 42, {}]) assert.equal(h.sessions.signOut({ userId: 'U1', sid: bad }), null);
  assert.equal(h.sessions.signOut({ userId: 'U1', sid: a.sid }), a.hash);
  assert.equal(h.left('U1'), 0);
  h.db.close();
});

test('S8-3 signOutOthers keeps this one; signOutAll ends every one of that person\'s; both return the hashes they ended', () => {
  const h = harness();
  const a = h.open('U1', 'ta');
  const b = h.open('U1', 'tb');
  const c = h.open('U1', 'tc');
  h.open('U2', 'td');
  assert.deepEqual(h.sessions.signOutOthers('U1', b.hash).sort(), [a.hash, c.hash].sort());
  assert.equal(h.left('U1'), 1);
  assert.deepEqual(h.sessions.signOutOthers('U1', null), [], 'without "this one" nothing is ended');
  assert.deepEqual(h.sessions.signOutAll('U1'), [b.hash]);
  assert.equal(h.left('U1'), 0);
  assert.equal(h.left('U2'), 1);
  h.db.close();
});
