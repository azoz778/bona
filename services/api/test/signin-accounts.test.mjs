/**
 * Sign-in emails the owner types and linked Google / Zoho / Microsoft accounts (2026-12-13 easy-staff-sign-in design
 * §4.2), and what turning a person off takes with it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../lib/db.mjs';
import { createTeam } from '../lib/team.mjs';
import { createAccounts, cleanEmail, MAX_EMAILS, MAX_PER_PROVIDER } from '../lib/dashboard/accounts.mjs';

const NOW = 1_790_500_000_000;
const G = 'https://accounts.google.com';

function harness() {
  let clock = NOW;
  const db = openDb(':memory:');
  const team = createTeam(db, { now: () => clock });
  const owner = team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const staff = team.addUser({ name: 'Sara', phone: '0500000001', role: 'staff' });
  const other = team.addUser({ name: 'Omar', phone: '0500000002', role: 'staff' });
  const accounts = createAccounts({ db, team, now: () => clock });
  return { db, team, owner, staff, other, accounts, tick: (ms) => { clock += ms; } };
}

test('A4-1 cleanEmail: trimmed, lower-case, one plain address; anything else is none', () => {
  assert.equal(cleanEmail('  Sara.Q@Bona-Real-Estate.com '), 'sara.q@bona-real-estate.com');
  assert.equal(cleanEmail('a+b@x.co'), 'a+b@x.co');
  for (const bad of ['', 'sara', 'sara@', '@x.com', 'a b@x.com', 'a@x', 'a@@x.com', '<a@x.com>', 'a@x.com, b@y.com', `${'a'.repeat(250)}@x.com`, null, 42, {}]) {
    assert.equal(cleanEmail(bad), null, String(bad));
  }
});

test('A4-2 setEmails: up to three, cleaned, the list replaced; one used by another ACTIVE person is refused', () => {
  const h = harness();
  assert.equal(MAX_EMAILS, 3);
  assert.deepEqual(h.accounts.setEmails(h.staff.user_id, ['Sara@x.com', '', 'sara@x.com', 'sara@zoho.com']), { ok: true, emails: ['sara@x.com', 'sara@zoho.com'] });
  assert.deepEqual(h.accounts.emailsOf(h.staff.user_id), ['sara@x.com', 'sara@zoho.com']);
  assert.deepEqual(h.accounts.setEmails(h.staff.user_id, ['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com']), { ok: false, error: 'too_many_emails' });
  assert.deepEqual(h.accounts.setEmails(h.staff.user_id, ['not an email']), { ok: false, error: 'bad_email' });
  assert.deepEqual(h.accounts.emailsOf(h.staff.user_id), ['sara@x.com', 'sara@zoho.com'], 'a refusal changes nothing');
  assert.deepEqual(h.accounts.setEmails(h.other.user_id, ['SARA@x.com']), { ok: false, error: 'email_taken' });
  assert.deepEqual(h.accounts.setEmails(h.staff.user_id, []), { ok: true, emails: [] });
  assert.deepEqual(h.accounts.setEmails('USR-nobody', ['a@x.com']), { ok: false, error: 'not_found' });
  // A deactivated person's email is free for someone active.
  h.accounts.setEmails(h.staff.user_id, ['sara@x.com']);
  h.team.deactivateUser(h.staff.user_id);
  assert.deepEqual(h.accounts.setEmails(h.other.user_id, ['sara@x.com']), { ok: true, emails: ['sara@x.com'] });
  h.db.close();
});

test('A4-3 userByEmail: the one active person with that sign-in email; nobody when none or two', () => {
  const h = harness();
  h.accounts.setEmails(h.staff.user_id, ['sara@x.com']);
  assert.equal(h.accounts.userByEmail('SARA@x.com').user_id, h.staff.user_id);
  assert.equal(h.accounts.userByEmail('nobody@x.com'), null);
  assert.equal(h.accounts.userByEmail(null), null);
  // Two active people with one email can only come from rows written past setEmails (a reactivation): nobody, fail closed.
  h.db.db.prepare('INSERT INTO signin_emails (user_id, email, created) VALUES (?, ?, 1)').run(h.other.user_id, 'sara@x.com');
  assert.equal(h.accounts.userByEmail('sara@x.com'), null);
  h.team.deactivateUser(h.other.user_id);
  assert.equal(h.accounts.userByEmail('sara@x.com').user_id, h.staff.user_id);
  h.team.deactivateUser(h.staff.user_id);
  assert.equal(h.accounts.userByEmail('sara@x.com'), null, 'an inactive person is nobody');
  h.db.close();
});

test('A4-4 link: one person per identity, three per provider per person, active people only; linking again is fine', () => {
  const h = harness();
  assert.equal(MAX_PER_PROVIDER, 3);
  const id = (sub) => ({ provider: 'google', iss: G, sub });
  assert.deepEqual(h.accounts.link({ ...id('s1'), userId: h.staff.user_id, email: 'sara@gmail.com' }), { ok: true, created: true });
  assert.deepEqual(h.accounts.link({ ...id('s1'), userId: h.staff.user_id, email: 'sara@gmail.com' }), { ok: true, created: false });
  assert.deepEqual(h.accounts.link({ ...id('s1'), userId: h.other.user_id, email: 'x' }), { ok: false, error: 'taken' });
  assert.equal(h.accounts.findIdentity(id('s1')).user_id, h.staff.user_id);
  h.accounts.link({ ...id('s2'), userId: h.staff.user_id });
  h.accounts.link({ ...id('s3'), userId: h.staff.user_id });
  assert.deepEqual(h.accounts.link({ ...id('s4'), userId: h.staff.user_id }), { ok: false, error: 'limit' });
  assert.deepEqual(h.accounts.link({ provider: 'zoho', iss: 'https://accounts.zoho.com', sub: 'z1', userId: h.staff.user_id }), { ok: true, created: true }, 'the cap is per provider');
  assert.deepEqual(h.accounts.link({ provider: 'apple', iss: 'x', sub: 'a', userId: h.staff.user_id }), { ok: false, error: 'bad_input' });
  assert.deepEqual(h.accounts.link({ provider: 'google', iss: G, sub: '', userId: h.staff.user_id }), { ok: false, error: 'bad_input' });
  h.team.deactivateUser(h.other.user_id);
  assert.deepEqual(h.accounts.link({ ...id('s9'), userId: h.other.user_id }), { ok: false, error: 'no_user' });
  const list = h.accounts.identitiesOf(h.staff.user_id);
  assert.deepEqual(list.map((r) => [r.provider, r.email]), [['google', 'sara@gmail.com'], ['google', null], ['google', null], ['zoho', null]]);
  assert.ok(list.every((r) => Number.isInteger(r.id)));
  h.db.close();
});

test('A4-5 remove: only while the row is the named person\'s (their own, or the People row an owner removes from); no person or an unknown id is nothing', () => {
  const h = harness();
  h.accounts.link({ provider: 'google', iss: G, sub: 's1', userId: h.staff.user_id });
  const [mine] = h.accounts.identitiesOf(h.staff.user_id);
  assert.equal(h.accounts.remove({ id: mine.id, userId: h.other.user_id }), null, 'not theirs');
  assert.equal(h.accounts.identitiesOf(h.staff.user_id).length, 1);
  assert.deepEqual(h.accounts.remove({ id: mine.id, userId: h.staff.user_id }), { user_id: h.staff.user_id, provider: 'google' });
  h.accounts.link({ provider: 'microsoft', iss: 'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0', sub: 'm1', userId: h.staff.user_id });
  const [ms] = h.accounts.identitiesOf(h.staff.user_id);
  assert.equal(h.accounts.remove({ id: String(ms.id), userId: null }), null, 'no person named: nothing');
  assert.equal(h.accounts.remove({ id: String(ms.id) }), null);
  assert.deepEqual(h.accounts.remove({ id: String(ms.id), userId: h.staff.user_id }), { user_id: h.staff.user_id, provider: 'microsoft' }, 'by the id and person a form posts');
  for (const bad of [null, 'x', -1, 999]) assert.equal(h.accounts.remove({ id: bad, userId: h.staff.user_id }), null, String(bad));
  h.db.close();
});

test('A4-6 turning a person off takes their linked accounts, known devices, alert links, OAuth link states and QR approvals in one go', () => {
  const h = harness();
  const u = h.staff.user_id;
  h.accounts.link({ provider: 'google', iss: G, sub: 's1', userId: u });
  h.accounts.setEmails(u, ['sara@x.com']);
  h.db.db.prepare('INSERT INTO known_devices (user_id, device_hash, label, first_seen, last_seen) VALUES (?, ?, ?, 1, 1)').run(u, 'd'.repeat(64), 'x');
  h.db.db.prepare('INSERT INTO signin_alerts (token_hash, user_id, created, expires) VALUES (?, ?, 1, 9e15)').run('t1', u);
  h.db.db.prepare("INSERT INTO oauth_states (state_hash, provider, mode, user_id, nonce, verifier, created, expires) VALUES ('s1', 'google', 'link', ?, 'n', 'v', 1, 9e15)").run(u);
  h.db.db.prepare("INSERT INTO qr_logins (token_hash, poll_hash, created, expires, state, approver_id) VALUES ('q1', 'p1', 1, 9e15, 'approved', ?)").run(u);
  h.db.db.prepare("INSERT INTO qr_logins (token_hash, poll_hash, created, expires, state, approver_id) VALUES ('q2', 'p2', 1, 9e15, 'used', ?)").run(u);
  // Someone else's rows stay.
  h.accounts.link({ provider: 'google', iss: G, sub: 's2', userId: h.other.user_id });
  h.team.deactivateUser(u);
  const count = (sql) => h.db.db.prepare(sql).get(u).n;
  assert.equal(count('SELECT COUNT(*) AS n FROM linked_identities WHERE user_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM known_devices WHERE user_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM signin_alerts WHERE user_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM oauth_states WHERE user_id = ?'), 0);
  assert.deepEqual(h.db.db.prepare('SELECT token_hash, state FROM qr_logins ORDER BY token_hash').all().map((r) => [r.token_hash, r.state]), [['q1', 'denied'], ['q2', 'used']]);
  assert.equal(h.accounts.identitiesOf(h.other.user_id).length, 1);
  assert.deepEqual(h.accounts.emailsOf(u), ['sara@x.com'], 'the owner\'s typed emails stay; they match only an active person');
  h.db.close();
});
