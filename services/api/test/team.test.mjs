/**
 * Team accounts: the schema they live in, the people, the never-a-client list, the
 * switches and the audit log. The clock is injected so every timestamp is exact.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDb, SCHEMA_VERSION } from '../lib/db.mjs';
import { createTeam, SETTINGS_DEFAULTS, SETTINGS_ALLOWED, SWITCH_KEYS, STOP_ALL_KEYS, PC_KEYS, PC_ROWS_SHOWN, TeamError, isTeamLid, learnTeamLid, isExcludedLead } from '../lib/team.mjs';
import { createAudit, AUDIT_ACTIONS } from '../lib/audit.mjs';
import { jidsOf } from '../lib/wa-poller.mjs';
import { createPasskeys } from '../lib/dashboard/passkeys.mjs';

const NOW = 1_790_500_000_000;

test('schema v3 adds the team tables and a user on every session', () => {
  const s = openDb(':memory:');
  // db.test.mjs proves a v5 file upgrades to SCHEMA_VERSION and gains the v6 columns (no exact number is pinned here); this test only needs v3's tables.
  assert.ok(SCHEMA_VERSION >= 3);
  assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  const tables = new Set(s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  for (const name of ['users', 'auth_challenges', 'audit_log', 'never_list', 'settings']) assert.ok(tables.has(name), name);
  const cols = s.db.prepare('PRAGMA table_info(auth_sessions)').all().map((c) => c.name);
  assert.ok(cols.includes('user_id'));
  s.createAuthSession('tok_one', { now: NOW, ttlMs: 1000, ua: 'UA', userId: 'USR-1' });
  assert.equal(s.checkAuthSession('tok_one', { now: NOW }).user_id, 'USR-1');
  s.close();
});

function teamHarness(opts = {}) {
  const s = openDb(':memory:');
  let clock = NOW;
  const team = createTeam(s, { now: () => clock, ...opts });
  return { s, team, tick: (ms) => { clock += ms; } };
}
const codeOf = (fn) => { try { fn(); } catch (err) { return err instanceof TeamError ? err.code : `not a TeamError: ${err}`; } return null; };

test('ensureOwner seeds the owner once and hands him the sessions from before accounts existed', () => {
  const { s, team } = teamHarness();
  // A session from before accounts: no user_id. createAuthSession no longer writes one.
  s.db.prepare('INSERT INTO auth_sessions (token_hash, created, expires, ua, user_id) VALUES (?,?,?,?,NULL)')
    .run(crypto.createHash('sha256').update('tok_old', 'utf8').digest('hex'), NOW, NOW + 1000, null);
  const owner = team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  assert.equal(owner.role, 'owner');
  assert.equal(owner.phone_e164, '966593296933');
  assert.equal(owner.wa_jid, '966593296933@s.whatsapp.net');
  assert.equal(s.checkAuthSession('tok_old', { now: NOW }).user_id, owner.user_id);
  const again = team.ensureOwner({ phone: '966593296933', name: 'Someone else' });
  assert.equal(again.user_id, owner.user_id, 'idempotent');
  assert.equal(team.listUsers().length, 1);
  s.close();
});

test('addUser normalises the phone and refuses bad or duplicate input', () => {
  const { s, team } = teamHarness();
  team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const sara = team.addUser({ name: '  Sara  ', phone: '0500000001', role: 'staff' });
  assert.equal(sara.name, 'Sara');
  assert.equal(sara.phone_e164, '966500000001');
  assert.equal(sara.active, 1);
  assert.equal(team.getUserByPhone('+966 50 000 0001').user_id, sara.user_id);
  assert.equal(codeOf(() => team.addUser({ name: '', phone: '0500000002' })), 'bad_name');
  assert.equal(codeOf(() => team.addUser({ name: 'X', phone: '12' })), 'bad_phone');
  assert.equal(codeOf(() => team.addUser({ name: 'X', phone: '0500000001' })), 'duplicate_phone');
  assert.equal(codeOf(() => team.addUser({ name: 'X', phone: '0500000003', role: 'admin' })), 'bad_role');
  s.close();
});

/**
 * A team whose next `clashNext(n)` user inserts each find their new user_id already taken: just before the insert, a
 * "twin" row with that same id (and a free fake phone) goes in, so SQLite itself refuses the insert on the users
 * PRIMARY KEY, the way it does when two newId('USR') calls land in one millisecond with the same random part
 * (the CI flake on PR 232, when it was 2 bytes). No clock is faked. `tried` lists the id of every insert try, in order.
 */
function idClashHarness() {
  const h = teamHarness();
  const realPrepare = h.s.db.prepare.bind(h.s.db);
  const twin = realPrepare("INSERT INTO users (user_id, name, phone_e164, wa_jid, role, active, created) VALUES (?, 'Twin', ?, ?, 'staff', 1, ?)");
  const tried = [];
  let clashes = 0;
  let twins = 0;
  h.s.db.prepare = (sql) => {
    const stmt = realPrepare(sql);
    if (!sql.startsWith('INSERT INTO users ')) return stmt;
    return {
      run(userId, ...rest) {
        tried.push(userId);
        if (clashes > 0) {
          clashes -= 1;
          const phone = `96650000009${twins++}`;
          twin.run(userId, phone, `${phone}@s.whatsapp.net`, NOW);
        }
        return stmt.run(userId, ...rest);
      },
    };
  };
  return { ...h, tried, clashNext: (n) => { clashes = n; } };
}

test('a user_id clash on insert gets a fresh id and the add goes through, for ensureOwner and addUser (CI flake, PR 232)', () => {
  const { s, team, tried, clashNext } = idClashHarness();
  clashNext(1);
  const owner = team.ensureOwner({ phone: '966500000000', name: 'Owner' });
  assert.equal(tried.length, 2, 'one clash, one retry');
  assert.equal(owner.user_id, tried[1], 'the owner has the fresh id');
  assert.notEqual(owner.user_id, tried[0]);
  assert.deepEqual([owner.role, owner.phone_e164, owner.active], ['owner', '966500000000', 1]);
  assert.equal(team.getUser(tried[0]).name, 'Twin', 'the row that had the id first is left alone');

  tried.length = 0;
  clashNext(2);
  const sara = team.addUser({ name: 'Sara', phone: '0500000001' });
  assert.equal(tried.length, 3, 'two clashes: the third try is the last one, and it works');
  assert.equal(sara.user_id, tried[2]);
  assert.deepEqual([sara.name, sara.phone_e164, sara.role], ['Sara', '966500000001', 'staff']);
  assert.equal(team.getUserByPhone('0500000001').user_id, sara.user_id);
  assert.equal(team.listUsers().length, 5, 'owner, Sara and the three twins');
  s.close();
});

test('a phone that is already on the team is still duplicate_phone, and is not retried', () => {
  const { s, team, tried, clashNext } = idClashHarness();
  team.addUser({ name: 'Sara', phone: '0500000001' });
  tried.length = 0;
  assert.equal(codeOf(() => team.addUser({ name: 'Other', phone: '+966 50 000 0001' })), 'duplicate_phone');
  assert.equal(tried.length, 1, 'a phone clash gets no second try');
  // An id clash on the same try: whichever constraint SQLite names first, the answer is still duplicate_phone.
  clashNext(1);
  assert.equal(codeOf(() => team.addUser({ name: 'Other', phone: '0500000001' })), 'duplicate_phone');
  assert.equal(team.getUserByPhone('0500000001').name, 'Sara');
  s.close();
});

test('three user_id clashes in a row throw the SQLite error itself, not duplicate_phone', () => {
  const { s, team, tried, clashNext } = idClashHarness();
  clashNext(3);
  assert.throws(() => team.addUser({ name: 'Sara', phone: '0500000001' }), (err) => {
    assert.equal(err instanceof TeamError, false, `a TeamError (${err.code}): the phone is free, the id is not`);
    assert.equal(err.message, 'UNIQUE constraint failed: users.user_id');
    return true;
  });
  assert.equal(tried.length, 3, 'three tries, no more');
  assert.equal(team.getUserByPhone('0500000001'), null, 'nothing was added');
  s.close();
});

test('deactivating kills that person\'s sessions and codes at once; the last owner stays', () => {
  const { s, team } = teamHarness();
  const owner = team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const sara = team.addUser({ name: 'Sara', phone: '0500000001' });
  s.createAuthSession('tok_sara', { now: NOW, ttlMs: 86_400_000, userId: sara.user_id });
  s.db.prepare("INSERT INTO auth_challenges (challenge_id, user_id, code_hash, nonce_hash, created, expires) VALUES ('CH-1', ?, 'h', 'n', ?, ?)").run(sara.user_id, NOW, NOW + 1000);
  const off = team.deactivateUser(sara.user_id);
  assert.equal(off.active, 0);
  assert.equal(off.deactivated, NOW);
  assert.equal(s.checkAuthSession('tok_sara', { now: NOW }), null);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM auth_challenges WHERE user_id = ?').get(sara.user_id).n, 0);
  assert.equal(codeOf(() => team.deactivateUser(owner.user_id)), 'last_owner');
  assert.equal(codeOf(() => team.setRole(owner.user_id, 'staff')), 'last_owner');
  assert.equal(team.reactivateUser(sara.user_id).active, 1);
  team.setRole(sara.user_id, 'owner');
  assert.equal(team.deactivateUser(owner.user_id).active, 0, 'with a second owner the first can go');
  assert.equal(codeOf(() => team.deactivateUser('USR-nope')), 'not_found');
  s.close();
});

test('deactivating clears the sign-in link and any approval on that person\'s challenges, and still turns them into decoys (2026-12-13 spec §2.5)', () => {
  const { s, team } = teamHarness();
  team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const sara = team.addUser({ name: 'Sara', phone: '0500000001' });
  const omar = team.addUser({ name: 'Omar', phone: '0500000002' });
  const add = s.db.prepare('INSERT INTO auth_challenges (challenge_id, user_id, code_hash, nonce_hash, created, expires, link_hash, match_n, approved_at) VALUES (?,?,?,?,?,?,?,?,?)');
  add.run('CH-1', sara.user_id, 'h1', 'n1', NOW, NOW + 1000, 'link1', 42, NOW + 10);
  add.run('CH-2', sara.user_id, 'h2', 'n2', NOW, NOW + 1000, 'link2', 17, null);
  add.run('CH-3', omar.user_id, 'h3', 'n3', NOW, NOW + 1000, 'link3', 64, NOW + 20);
  team.deactivateUser(sara.user_id);
  const row = (id) => ({ ...s.db.prepare('SELECT user_id, link_hash, match_n, approved_at, used FROM auth_challenges WHERE challenge_id = ?').get(id) });
  // A decoy has no link and nothing approved; its match number stays, as every decoy has one.
  assert.deepEqual(row('CH-1'), { user_id: null, link_hash: null, match_n: 42, approved_at: null, used: 0 });
  assert.deepEqual(row('CH-2'), { user_id: null, link_hash: null, match_n: 17, approved_at: null, used: 0 });
  assert.deepEqual(row('CH-3'), { user_id: omar.user_id, link_hash: 'link3', match_n: 64, approved_at: NOW + 20, used: 0 }, 'nobody else\'s');
  s.close();
});

test('team numbers (active or not) and never-list numbers are excluded from client matching', () => {
  const { s, team } = teamHarness();
  team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const sara = team.addUser({ name: 'Sara', phone: '0500000001' });
  team.deactivateUser(sara.user_id);
  assert.equal(team.isExcludedPhone('966500000001'), true, 'a former employee is still not a client');
  assert.equal(team.isExcludedPhone('966511111111'), false);
  team.addNever({ phone: '0511111111', note: 'cousin', by: 'USR-x' });
  assert.equal(team.isExcludedPhone('966511111111'), true);
  assert.deepEqual(team.listNever().map((r) => r.phone_e164), ['966511111111']);
  assert.equal(team.removeNever('0511111111'), true);
  assert.equal(team.isExcludedPhone('966511111111'), false);
  assert.equal(codeOf(() => team.addNever({ phone: 'abc' })), 'bad_phone');
  s.close();
});

test('settings default to on, can be switched, and refuse unknown keys', () => {
  const { s, team } = teamHarness();
  assert.equal(team.sendingEnabled(), true);
  team.setSetting('sending_enabled', '0', { by: 'USR-1' });
  assert.equal(team.sendingEnabled(), false);
  assert.equal(s.db.prepare("SELECT updated_by FROM settings WHERE key = 'sending_enabled'").get().updated_by, 'USR-1');
  assert.equal(codeOf(() => team.setSetting('no_such_setting', '1')), 'bad_setting');
  s.close();
});

test('replies to clients from the dashboard ship off, go on only with an exact "1", and fail closed', () => {
  const { s, team } = teamHarness();
  assert.equal(team.getSetting('inbox_replies'), '0');
  assert.equal(team.repliesEnabled(), false, 'off until the owner turns them on (design D14)');
  assert.equal(team.sendingEnabled(), true, 'a separate switch: login codes do not wait for it');
  team.setSetting('inbox_replies', '1', { by: 'USR-1' });
  assert.equal(team.repliesEnabled(), true);
  assert.equal(s.db.prepare("SELECT updated_by FROM settings WHERE key = 'inbox_replies'").get().updated_by, 'USR-1');
  team.setSetting('inbox_replies', '0');
  assert.equal(team.repliesEnabled(), false);
  assert.equal(codeOf(() => team.setSetting('inbox_replies', 'yes')), 'bad_setting_value');
  assert.equal(codeOf(() => team.setSetting('inbox_replies', '')), 'bad_setting_value');
  s.db.prepare("INSERT OR REPLACE INTO settings (key, value, updated, updated_by) VALUES ('inbox_replies','true',?,NULL)").run(NOW);
  assert.equal(team.repliesEnabled(), false, "fail closed on anything but exactly '1'");
  s.close();
});

test('ensureOwner promotes an existing staff member found at the env phone number', () => {
  const { s, team } = teamHarness();
  team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const sara = team.addUser({ name: 'Sara', phone: '0500000001', role: 'staff' });
  const promoted = team.ensureOwner({ phone: '0500000001', name: 'Sara' });
  assert.equal(promoted.user_id, sara.user_id);
  assert.equal(promoted.role, 'owner');
  assert.equal(promoted.active, 1);
  s.close();
});

test('ensureOwner adds a new owner when the env phone changes; the old owner is left alone', () => {
  const { s, team } = teamHarness();
  const first = team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const second = team.ensureOwner({ phone: '966500000009', name: 'New Owner' });
  assert.notEqual(second.user_id, first.user_id);
  assert.equal(second.role, 'owner');
  assert.equal(second.active, 1);
  const stillOwner = team.getUser(first.user_id);
  assert.equal(stillOwner.role, 'owner');
  assert.equal(stillOwner.active, 1);
  assert.equal(team.listUsers().filter((u) => u.role === 'owner' && u.active).length, 2);
  s.close();
});

test('ensureOwner logs a bare event, with no phone or name, when the env phone differs from another active owner', () => {
  const events = [];
  const { s, team } = teamHarness({ log: (e) => events.push(e) });
  team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  assert.equal(events.length, 0, 'first-ever seeding is not a change');
  team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  assert.equal(events.length, 0, 'the same env phone again is not a change');
  team.ensureOwner({ phone: '966500000009', name: 'New Owner' });
  assert.equal(events.length, 1);
  assert.equal(events[0].evt, 'team.owner_env_changed');
  const dump = JSON.stringify(events[0]);
  assert.ok(!dump.includes('9665'), 'no phone digits in the log');
  assert.ok(!dump.includes('Abdulaziz') && !dump.includes('New Owner'), 'no names in the log');
  s.close();
});

test('ensureOwner defaults an owner with no name to "Owner", never the string "null"', () => {
  const { s, team } = teamHarness();
  const owner = team.ensureOwner({ phone: '966593296933', name: null });
  assert.equal(owner.name, 'Owner');
  const { s: s2, team: team2 } = teamHarness();
  const owner2 = team2.ensureOwner({ phone: '966593296933' });
  assert.equal(owner2.name, 'Owner');
  s.close(); s2.close();
});

test('ensureOwner still accepts the phone forms the env var and a bare jid produce', () => {
  const { s, team } = teamHarness();
  const a = team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const { s: s2, team: team2 } = teamHarness();
  const b = team2.ensureOwner({ phone: '+966 59 329 6933', name: 'Abdulaziz' });
  const { s: s3, team: team3 } = teamHarness();
  const c = team3.ensureOwner({ phone: '0593296933', name: 'Abdulaziz' });
  for (const owner of [a, b, c]) assert.equal(owner.phone_e164, '966593296933');
  s.close(); s2.close(); s3.close();
});

test('addUser and addNever reject a lid id, a device-suffixed jid, letters and an unconvertible local number', () => {
  const { s, team } = teamHarness();
  team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  for (const bad of ['272516946294519@lid', '966500000002:3@s.whatsapp.net', 'abc1234567', '0126543210']) {
    assert.equal(codeOf(() => team.addUser({ name: 'X', phone: bad })), 'bad_phone', bad);
    assert.equal(codeOf(() => team.addNever({ phone: bad })), 'bad_phone', bad);
  }
  s.close();
});

test('names are truncated by code point, stripped of control characters, and whitespace-collapsed', () => {
  const { s, team } = teamHarness();
  const cleaned = team.addUser({ name: 'Sa\u0000ra   Ali\t', phone: '0500000001' });
  assert.equal(cleaned.name, 'Sara Ali');
  const longName = `${'a'.repeat(80)}\u{1F600}`; // 81 code points; the emoji must not be split into a lone surrogate
  const truncated = team.addUser({ name: longName, phone: '0500000002' });
  assert.equal(truncated.name, 'a'.repeat(80));
  assert.equal([...truncated.name].length, 80);
  s.close();
});

test('names are stripped of bidi control characters, not just \\p{Cc} control characters', () => {
  const { s, team } = teamHarness();
  // U+202E (RLO) is category Cf, not Cc, so the old `\p{Cc}`-only strip left it in
  // place; U+200F (RLM) and U+2066 (LRI) are the same story. A name carrying one could
  // repaint everything rendered after it (e.g. the literal "(you)" marker on the Team
  // page) right-to-left, or hide characters a reviewer would otherwise see.
  const rlo = team.addUser({ name: 'Sara‮forcedRTL', phone: '0500000001' });
  assert.equal(rlo.name, 'SaraforcedRTL');
  const marks = team.addUser({ name: '‏Sara‎⁦Ali⁩؜', phone: '0500000002' });
  assert.equal(marks.name, 'SaraAli');
  s.close();
});

test('isExcludedPhone normalises its input and never throws on garbage', () => {
  const { s, team } = teamHarness();
  team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  team.addUser({ name: 'Sara', phone: '0500000001' });
  assert.equal(team.isExcludedPhone('+966 50 000 0001'), true, 'a loosely formatted team number still matches');
  assert.equal(team.isExcludedPhone('not a phone'), false);
  assert.equal(team.isExcludedPhone(''), false);
  assert.equal(team.isExcludedPhone(undefined), false);
  assert.equal(team.isExcludedPhone(null), false);
  assert.equal(team.isExcludedPhone(12345), false);
  s.close();
});

test('setSetting refuses a value outside the allowed set, and sendingEnabled fails closed on anything but \'1\'', () => {
  const { s, team } = teamHarness();
  assert.equal(codeOf(() => team.setSetting('sending_enabled', 'yes')), 'bad_setting_value');
  assert.equal(codeOf(() => team.setSetting('sending_enabled', '2')), 'bad_setting_value');
  s.db.prepare("INSERT OR REPLACE INTO settings (key, value, updated, updated_by) VALUES ('sending_enabled','yes',?,NULL)").run(NOW);
  assert.equal(team.sendingEnabled(), false, "fail closed on anything but exactly '1'");
  s.close();
});

test('reactivateUser runs its write inside a transaction and refuses an unknown id', () => {
  const s = openDb(':memory:');
  let txCalls = 0;
  const originalTransaction = s.transaction;
  const spiedStore = { ...s, transaction: (fn) => { txCalls += 1; return originalTransaction(fn); } };
  const team = createTeam(spiedStore, { now: () => NOW });
  team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const sara = team.addUser({ name: 'Sara', phone: '0500000001' });
  team.deactivateUser(sara.user_id);
  txCalls = 0;
  const reactivated = team.reactivateUser(sara.user_id);
  assert.equal(reactivated.active, 1);
  assert.equal(txCalls, 1, 'reactivateUser wraps its write in a transaction');
  assert.equal(codeOf(() => team.reactivateUser('USR-nope')), 'not_found');
  s.close();
});

test('demoting an owner is refused when the only other owner is inactive', () => {
  const { s, team } = teamHarness();
  const owner = team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const bob = team.addUser({ name: 'Bob', phone: '0500000002', role: 'owner' });
  team.deactivateUser(bob.user_id);
  assert.equal(codeOf(() => team.setRole(owner.user_id, 'staff')), 'last_owner');
  s.close();
});

test('deactivating an already-inactive user is a no-op, not an error', () => {
  const { s, team } = teamHarness();
  team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const sara = team.addUser({ name: 'Sara', phone: '0500000001' });
  const first = team.deactivateUser(sara.user_id);
  const second = team.deactivateUser(sara.user_id);
  assert.deepEqual(second, first);
  s.close();
});

test('setRole refuses an unknown role', () => {
  const { s, team } = teamHarness();
  const owner = team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  assert.equal(codeOf(() => team.setRole(owner.user_id, 'admin')), 'bad_role');
  s.close();
});

test('removeNever on a number that was never added returns false, not an error', () => {
  const { s, team } = teamHarness();
  assert.equal(team.removeNever('0511111111'), false);
  s.close();
});

test('learnTeamLid records a phone+lid pairing on the users row, and isTeamLid reads it back', () => {
  const { s, team } = teamHarness();
  const sara = team.addUser({ name: 'Sara', phone: '0500000001' });
  assert.equal(sara.wa_lid, null);
  assert.equal(isTeamLid(s, '272516946294519@lid'), false);

  assert.equal(learnTeamLid(s, '966500000001', '272516946294519@lid'), true);
  assert.equal(team.getUser(sara.user_id).wa_lid, '272516946294519@lid');
  assert.equal(isTeamLid(s, '272516946294519@lid'), true);

  // Learning it again, with the same lid, is a no-op — not an error, not a second write.
  assert.equal(learnTeamLid(s, '0500000001', '272516946294519@lid'), false);
  // A phone that is not on the team touches nothing.
  assert.equal(learnTeamLid(s, '966511111111', '999@lid'), false);
  assert.equal(isTeamLid(s, '999@lid'), false);
  // Garbage input never throws.
  assert.equal(learnTeamLid(s, '', '272516946294519@lid'), false);
  assert.equal(learnTeamLid(s, '966500000001', null), false);
  assert.equal(isTeamLid(s, null), false);
  assert.equal(isTeamLid(s, ''), false);
  s.close();
});

test('learnTeamLid and isTeamLid cache their prepared statements per store, rather than re-preparing on every call', () => {
  const { s, team } = teamHarness();
  team.addUser({ name: 'Sara', phone: '0500000001' });
  let prepares = 0;
  const realPrepare = s.db.prepare.bind(s.db);
  s.db.prepare = (sql) => { prepares += 1; return realPrepare(sql); };

  learnTeamLid(s, '966500000001', '111@lid');
  isTeamLid(s, '111@lid');
  isTeamLid(s, '111@lid');
  learnTeamLid(s, '966500000001', '222@lid');

  assert.equal(prepares, 2, 'one prepare per distinct statement text (the UPDATE, the SELECT), not per call');
  s.db.prepare = realPrepare;
  s.close();
});

test('the audit log records who did what, newest first, and refuses an unknown action', () => {
  const s = openDb(':memory:');
  let clock = NOW;
  const audit = createAudit(s, { now: () => clock });
  audit.record({ userId: 'USR-1', action: 'login' });
  clock += 1000;
  audit.record({ userId: 'USR-1', action: 'team_add', target: 'USR-2', meta: { role: 'staff' } });
  const [latest, first] = audit.recent(10);
  assert.equal(latest.action, 'team_add');
  assert.deepEqual(latest.meta, { role: 'staff' });
  assert.equal(first.action, 'login');
  assert.equal(first.ts, NOW);
  assert.throws(() => audit.record({ userId: 'USR-1', action: 'made_up' }), /unknown audit action/);
  assert.ok(AUDIT_ACTIONS.includes('stage'));
  s.close();
});

test('the audit log accepts the inbox actions, with a target and no text', () => {
  const s = openDb(':memory:');
  const audit = createAudit(s, { now: () => NOW });
  for (const action of ['reply_sent', 'inbox_move', 'inbox_out', 'inbox_add', 'handler']) {
    assert.ok(AUDIT_ACTIONS.includes(action), action);
    audit.record({ userId: 'USR-1', action, target: 'LEAD-1', meta: action === 'handler' ? { to: 'USR-2' } : null });
  }
  const rows = audit.recent(10);
  assert.deepEqual(rows.map((r) => r.action).sort(), ['handler', 'inbox_add', 'inbox_move', 'inbox_out', 'reply_sent']);
  assert.deepEqual(rows.find((r) => r.action === 'handler').meta, { to: 'USR-2' });
  assert.ok(rows.every((r) => r.target === 'LEAD-1'));
  s.close();
});

test('isExcludedLead: a lead is a colleague\'s or a never-list number\'s by its phone, its phone jid or a learned team lid', () => {
  const { s, team } = teamHarness();
  team.addUser({ name: 'Sara', phone: '0500000001', role: 'staff' });
  const gone = team.addUser({ name: 'Old Hand', phone: '0500000002', role: 'staff' });
  team.deactivateUser(gone.user_id);
  team.addNever({ phone: '0500000003' });
  learnTeamLid(s, '966500000001', '272516946294519@lid');
  const lead = (over) => ({ lead_id: 'LEAD-1', phone_e164: null, wa_jid: null, wa_lid: null, ...over });
  assert.equal(isExcludedLead(team, s, lead({ phone_e164: '966500000001' })), true, 'a team number');
  assert.equal(isExcludedLead(team, s, lead({ phone_e164: '966500000002' })), true, 'a deactivated one too');
  assert.equal(isExcludedLead(team, s, lead({ phone_e164: '966500000003' })), true, 'a never-list number');
  assert.equal(isExcludedLead(team, s, lead({ wa_jid: '966500000003:12@s.whatsapp.net' })), true, 'by its phone jid, device suffix and all');
  assert.equal(isExcludedLead(team, s, lead({ wa_lid: '272516946294519@lid' })), true, 'by a lid learned as a colleague\'s');
  assert.equal(isExcludedLead(team, s, lead({ phone_e164: '966500000077', wa_jid: '966500000077@s.whatsapp.net', wa_lid: '111@lid' })), false, 'a client');
  // A lid's digits are an opaque id, never a phone number, even when they spell a colleague's.
  assert.equal(isExcludedLead(team, s, lead({ wa_jid: '966500000001@lid' })), false);
  assert.equal(isExcludedLead(team, s, null), false);
  s.close();
});

test('isExcludedLead reads a jid the way ingest does, and only the identifiers it is handed', () => {
  const { s, team } = teamHarness();
  team.addNever({ phone: '0500000003' });
  const lead = (over) => ({ lead_id: 'LEAD-1', phone_e164: null, wa_jid: null, wa_lid: null, ...over });
  // Ingest (lib/inbox/ingest.mjs) takes a jid's number with lib/wa-poller.mjs `jidsOf`: any
  // jid that is not a lid, a group or a broadcast. The one exclusion rule must agree with it.
  const cases = [
    ['966500000003@s.whatsapp.net', true], ['966500000003:7@s.whatsapp.net', true], ['966500000003@c.us', true],
    ['966500000003@lid', false], ['966500000003@g.us', false], ['966500000003@broadcast', false], ['status@broadcast', false],
    ['966500000077@s.whatsapp.net', false], ['', false],
  ];
  for (const [jid, excluded] of cases) {
    assert.equal(isExcludedLead(team, s, lead({ wa_jid: jid })), excluded, jid);
    assert.equal(team.isExcludedPhone(jidsOf({ jid }).phone), excluded, `jidsOf agrees on ${jid}`);
  }
  // Callers hand in per-identifier views of a lead (ingest checks each number a record
  // names as if the row held it): the stored row is never read back by its id.
  s.insertLead({ lead_id: 'LEAD-1', created: NOW, updated: NOW, channel: 'whatsapp', stage: 'new', phone_e164: '966500000003' });
  assert.equal(isExcludedLead(team, s, lead({ wa_jid: '966500000077@s.whatsapp.net' })), false, 'the row\'s own phone is not looked up');
  assert.equal(isExcludedLead(team, s, s.getLead('LEAD-1')), true);
  s.close();
});

test('deactivating a member deletes their push subscriptions in the same transaction as their sessions (§3.4)', () => {
  const s = openDb(':memory:');
  const team = createTeam(s);
  team.ensureOwner({ phone: '966593296933' });
  const sara = team.addUser({ name: 'Sara', phone: '966500000001' });
  const omar = team.addUser({ name: 'Omar', phone: '966500000002' });
  const ins = s.db.prepare('INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, session_hash, created, updated) VALUES (?,?,?,?,?,?,1,1)');
  ins.run('P1', sara.user_id, 'https://fcm.googleapis.com/fcm/send/1', 'k', 'a', 'h1');
  ins.run('P2', sara.user_id, 'https://web.push.apple.com/2', 'k', 'a', 'h2');
  ins.run('P3', omar.user_id, 'https://fcm.googleapis.com/fcm/send/3', 'k', 'a', 'h3');
  team.deactivateUser(sara.user_id);
  const left = s.db.prepare('SELECT id FROM push_subscriptions ORDER BY id').all().map((r) => r.id);
  assert.deepEqual(left, ['P3']);
  team.reactivateUser(sara.user_id);
  assert.deepEqual(s.db.prepare('SELECT id FROM push_subscriptions ORDER BY id').all().map((r) => r.id), ['P3'], 'reactivating brings no device back');
  s.close();
});

test('deactivating a member deletes their passkeys in the same transaction as their sessions; reactivating brings none back', () => {
  const db = openDb(':memory:');
  const team = createTeam(db, { now: () => NOW });
  const owner = team.ensureOwner({ phone: '966593296933' });
  const sara = team.addUser({ name: 'Sara', phone: '966500000001' });
  const pk = createPasskeys({ db, team, now: () => NOW });
  const key = (over = {}) => ({ userId: sara.user_id, credId: crypto.randomBytes(16).toString('base64url'), publicKey: 'MFkw', alg: -7, signCount: 0, label: 'iPhone', ...over });
  pk.add(key());
  pk.add(key());
  pk.add(key({ userId: owner.user_id }));
  db.createAuthSession('a'.repeat(32), { now: NOW, ttlMs: 1000, ua: 'UA', userId: sara.user_id });
  team.deactivateUser(sara.user_id);
  assert.deepEqual([pk.count(sara.user_id), pk.count(owner.user_id)], [0, 1]);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ?').get(sara.user_id).n, 0);
  team.reactivateUser(sara.user_id);
  assert.equal(pk.count(sara.user_id), 0, 'reactivating brings no passkey back');

  // One transaction: when a later step fails, the passkeys stay with everything else.
  pk.add(key());
  db.db.exec("CREATE TRIGGER fail_deactivate BEFORE UPDATE OF user_id ON auth_challenges BEGIN SELECT RAISE(ABORT, 'boom'); END");
  db.db.prepare('INSERT INTO auth_challenges (challenge_id, user_id, code_hash, nonce_hash, created, expires) VALUES (?, ?, ?, ?, 1, 2)')
    .run('CH-1', sara.user_id, 'c', 'n');
  assert.throws(() => team.deactivateUser(sara.user_id), /boom/);
  assert.equal(pk.count(sara.user_id), 1, 'rolled back with the rest');
  assert.equal(team.getUser(sara.user_id).active, 1);
});

test('reactivating a member deletes any passkeys left from while they were inactive (a deactivation under the old code), in its transaction', () => {
  const db = openDb(':memory:');
  const team = createTeam(db, { now: () => NOW });
  const owner = team.ensureOwner({ phone: '966593296933' });
  const sara = team.addUser({ name: 'Sara', phone: '966500000001' });
  const pk = createPasskeys({ db, team, now: () => NOW });
  pk.add({ userId: owner.user_id, credId: crypto.randomBytes(16).toString('base64url'), publicKey: 'MFkw', alg: -7, signCount: 0, label: 'iPhone' });
  // The old code deactivated her without touching her passkeys: the rows are still there while she is inactive.
  const leftOver = () => {
    for (let i = 0; i < 2; i += 1) {
      db.db.prepare('INSERT INTO passkeys (cred_id, user_id, public_key, alg, sign_count, created, label) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(crypto.randomBytes(16).toString('base64url'), sara.user_id, 'MFkw', -7, 0, NOW, 'Phone');
    }
  };
  team.deactivateUser(sara.user_id);
  leftOver();
  assert.equal(pk.count(sara.user_id), 2);
  assert.equal(team.reactivateUser(sara.user_id).active, 1);
  assert.equal(pk.count(sara.user_id), 0, 'her old Face ID does not sign her in again: she adds a new one');
  assert.equal(pk.count(owner.user_id), 1, 'nobody else\'s');
  // Already active (a second tap on Reactivate, an old tab): the passkeys she added since stay.
  pk.add({ userId: sara.user_id, credId: crypto.randomBytes(16).toString('base64url'), publicKey: 'MFkw', alg: -7, signCount: 0, label: 'New phone' });
  assert.equal(team.reactivateUser(sara.user_id).active, 1);
  assert.equal(pk.count(sara.user_id), 1, 'an active member keeps hers');

  // One transaction: when the delete fails, she stays inactive with the rest.
  team.deactivateUser(sara.user_id);
  leftOver();
  db.db.exec("CREATE TRIGGER fail_reactivate BEFORE DELETE ON passkeys BEGIN SELECT RAISE(ABORT, 'boom'); END");
  assert.throws(() => team.reactivateUser(sara.user_id), /boom/);
  assert.equal(team.getUser(sara.user_id).active, 0, 'rolled back');
  assert.equal(pk.count(sara.user_id), 2);
  db.close();
});

test('dana_enabled: ships off, fails closed, and is a switch like the other two', () => {
  const { s, team } = teamHarness();
  assert.equal(SETTINGS_DEFAULTS.dana_enabled, '0');
  assert.deepEqual(SETTINGS_ALLOWED.dana_enabled, ['0', '1']);
  assert.equal(team.getSetting('dana_enabled'), '0');
  assert.equal(team.danaEnabled(), false);
  assert.equal(team.setSetting('dana_enabled', '1', { by: 'USR-1' }), '1');
  assert.equal(team.danaEnabled(), true);
  assert.equal(s.db.prepare("SELECT updated_by FROM settings WHERE key = 'dana_enabled'").get().updated_by, 'USR-1');
  assert.equal(codeOf(() => team.setSetting('dana_enabled', 'yes')), 'bad_setting_value');
  assert.equal(codeOf(() => team.setSetting('dana_enabled', '')), 'bad_setting_value');
  s.db.prepare("INSERT OR REPLACE INTO settings (key, value, updated, updated_by) VALUES ('dana_enabled','true',?,NULL)").run(NOW);
  assert.equal(team.danaEnabled(), false, 'only the exact string 1 is on');
  assert.equal(team.repliesEnabled(), false, 'the other switches are untouched');
  s.close();
});

test('dana_chat is an audit action', () => {
  const s = openDb(':memory:');
  const audit = createAudit(s, { now: () => NOW });
  audit.record({ userId: 'USR-1', action: 'dana_chat', target: 'LEAD-1', meta: { dana_off: 1 } });
  assert.deepEqual(audit.recent(1).map((r) => [r.action, r.target, r.meta]), [['dana_chat', 'LEAD-1', { dana_off: 1 }]]);
  s.close();
});

test('retell_funds_out / retell_funds_alerted: absent is \'\', only \'\' or a ms timestamp is stored, and the Team page form cannot set them', () => {
  const { s, team } = teamHarness();
  for (const key of ['retell_funds_out', 'retell_funds_alerted']) {
    assert.equal(SETTINGS_DEFAULTS[key], '', `${key} ships empty: fine`);
    assert.equal(team.getSetting(key), '');
    assert.equal(team.setSetting(key, String(NOW)), String(NOW));
    assert.equal(team.setSetting(key, ''), '');
    for (const bad of ['yes', '-1', '1.5', ' 1', '1e12', '12345678901234567', 'NaN']) {
      assert.equal(codeOf(() => team.setSetting(key, bad)), 'bad_setting_value', `${key} = ${bad}`);
    }
  }
  assert.deepEqual(SETTINGS_ALLOWED.dana_enabled, ['0', '1'], 'the switches keep their lists');
  s.close();
});

/* -------------------- the automation switches and markers (PLAN T04, DESIGN §5.1) -------------------- */

const NEW_SWITCHES = {
  own_inbox: ['0', 'ownInboxEnabled'],
  owner_as_client: ['0', 'ownerAsClientEnabled'],
  calendar_booking: ['0', 'calendarBookingEnabled'],
  owner_notes: ['1', 'ownerNotesEnabled'],
  email_replies: ['0', 'emailRepliesEnabled'],
  owner_mail_copy: ['1', 'ownerMailCopyEnabled'],
  dana_brain: ['0', 'danaBrainEnabled'],
  // Bona Reach (2026-12-11): the daily list of old TK leads. Off until the owner turns it on (#dana reach on).
  reach_enabled: ['0', 'reachEnabled'],
  // Bona controls (2026-12-11): each ships in the state its feature ran in on 11 Dec.
  web_chat_enabled: ['1', 'webChatEnabled'],
  ad_data_enabled: ['1', 'adDataEnabled'],
  telegram_handoff: ['0', 'telegramHandoffEnabled'],
  daily_summary: ['1', 'dailySummaryEnabled'],
};

test('the automation switches ship with their DESIGN §5.1 defaults, and only an exact "1" is on', () => {
  const { s, team } = teamHarness();
  for (const [key, [dflt, accessor]] of Object.entries(NEW_SWITCHES)) {
    assert.equal(SETTINGS_DEFAULTS[key], dflt, `${key} default`);
    assert.deepEqual(SETTINGS_ALLOWED[key], ['0', '1'], `${key} is a switch`);
    assert.equal(team.getSetting(key), dflt, `${key} read before any write`);
    assert.equal(typeof team[accessor], 'function', `${key} has an accessor`);
    assert.equal(team[accessor](), dflt === '1', `${key} accessor follows the default`);
    assert.equal(team.isOn(key), dflt === '1', `${key} isOn follows the default`);
    assert.equal(team.setSetting(key, '1', { by: 'USR-1' }), '1');
    assert.equal(team[accessor](), true);
    assert.equal(s.db.prepare('SELECT updated_by FROM settings WHERE key = ?').get(key).updated_by, 'USR-1');
    assert.equal(team.setSetting(key, '0'), '0');
    assert.equal(team[accessor](), false);
    for (const bad of ['', 'yes', 'on', 'true', '2', ' 1', '1 ']) {
      assert.equal(codeOf(() => team.setSetting(key, bad)), 'bad_setting_value', `${key} = ${JSON.stringify(bad)}`);
    }
    // Old or corrupt data written past setSetting: anything but the exact '1' is off,
    // even for the two switches that ship on.
    for (const corrupt of ['true', 'on', ' 1', '1.0', 'yes']) {
      s.db.prepare('INSERT OR REPLACE INTO settings (key, value, updated, updated_by) VALUES (?,?,?,NULL)').run(key, corrupt, NOW);
      assert.equal(team[accessor](), false, `${key} = ${JSON.stringify(corrupt)} is off`);
      assert.equal(team.isOn(key), false);
    }
  }
  assert.equal(team.isOn('no_such_setting'), false, 'an unknown key is never on');
  assert.equal(team.isOn('brain_out'), false, 'a marker is never a switch');
  s.close();
});

test('the automation switches are independent of each other and of the three switches that exist today', () => {
  const { s, team } = teamHarness();
  const snapshot = () => Object.fromEntries([...Object.keys(NEW_SWITCHES), 'sending_enabled', 'inbox_replies', 'dana_enabled'].map((k) => [k, team.getSetting(k)]));
  const before = snapshot();
  team.setSetting('own_inbox', '1');
  assert.deepEqual(snapshot(), { ...before, own_inbox: '1' });
  team.setSetting('dana_brain', '1');
  assert.deepEqual(snapshot(), { ...before, own_inbox: '1', dana_brain: '1' });
  assert.equal(team.danaEnabled(), false, 'dana_brain does not switch Dana on');
  s.close();
});

test('the instant markers (brain_out, mail_since, mail_from_ok) ship empty and take only \'\' or a ms timestamp', () => {
  const { s, team } = teamHarness();
  for (const key of ['brain_out', 'mail_since', 'mail_from_ok']) {
    assert.equal(SETTINGS_DEFAULTS[key], '', `${key} ships empty`);
    assert.equal(team.getSetting(key), '');
    assert.equal(team.setSetting(key, String(NOW)), String(NOW));
    assert.equal(team.setSetting(key, ''), '');
    for (const bad of ['yes', '-1', '1.5', ' 1', '1e12', '12345678901234567', 'NaN', '2026-11-27']) {
      assert.equal(codeOf(() => team.setSetting(key, bad)), 'bad_setting_value', `${key} = ${bad}`);
    }
  }
  s.close();
});

test('brainOutSince reads the brain_out marker as a ms instant, or null while the AI service is fine', () => {
  const { s, team } = teamHarness();
  assert.equal(team.brainOutSince(), null);
  team.setSetting('brain_out', String(NOW));
  assert.equal(team.brainOutSince(), NOW);
  team.setSetting('brain_out', '0');
  assert.equal(team.brainOutSince(), null, 'zero is not an instant');
  team.setSetting('brain_out', '');
  assert.equal(team.brainOutSince(), null);
  s.db.prepare("INSERT OR REPLACE INTO settings (key, value, updated, updated_by) VALUES ('brain_out','soon',?,NULL)").run(NOW);
  assert.equal(team.brainOutSince(), null, 'corrupt data is no instant');
  s.close();
});

test('brainOutSince is null for a stored value no clock can show: past a safe integer, or past the last date a Date holds', () => {
  const { s, team } = teamHarness();
  // Each fits the write pattern (16 digits at most), so only the read can refuse it; a banner
  // "not answering since — Riyadh time" would otherwise claim an outage from junk.
  for (const junk of ['9999999999999999', '9007199254740993', '8640000000000000', '8639999999999999']) {
    team.setSetting('brain_out', junk);
    assert.equal(team.brainOutSince(), null, junk);
  }
  const late = Date.UTC(9999, 11, 31, 20, 59);
  team.setSetting('brain_out', String(late));
  assert.equal(team.brainOutSince(), late, 'a far but real date is still an instant');
  s.close();
});

test('owner_summary_day takes \'\' or a YYYY-MM-DD day only', () => {
  const { s, team } = teamHarness();
  assert.equal(SETTINGS_DEFAULTS.owner_summary_day, '');
  assert.equal(team.setSetting('owner_summary_day', '2026-11-27'), '2026-11-27');
  assert.equal(team.setSetting('owner_summary_day', ''), '');
  for (const bad of ['2026-13-01', '2026-11-32', '2026-00-10', '26-11-27', '2026-11-27T08:00', String(NOW), '2026/11/27', ' 2026-11-27']) {
    assert.equal(codeOf(() => team.setSetting('owner_summary_day', bad)), 'bad_setting_value', bad);
  }
  s.close();
});

test("owner_command_ts (PR-A2) takes '' or comma-separated <switch>:<ms> pairs only, and is no switch", () => {
  const { s, team } = teamHarness();
  assert.equal(SETTINGS_DEFAULTS.owner_command_ts, '');
  for (const ok of ['', `owner_as_client:${NOW}`, `owner_as_client:${NOW},dana_enabled:${NOW + 1}`]) {
    assert.equal(team.setSetting('owner_command_ts', ok), ok);
  }
  for (const bad of ['owner_as_client', `owner_as_client:${NOW},`, `,owner_as_client:${NOW}`, `Owner:${NOW}`, 'own_inbox:-1', 'own_inbox:1.5',
    'own_inbox:12345678901234567', `own_inbox:${NOW} `, `own_inbox:${NOW};dana_enabled:1`]) {
    assert.equal(codeOf(() => team.setSetting('owner_command_ts', bad)), 'bad_setting_value', bad);
  }
  assert.equal(team.isOn('owner_command_ts'), false, 'a marker is never a switch');
  s.close();
});

test("greeting_seen (PR-A2, Codex T07 r5) takes '' or up to 500 comma-separated <text hash>.<chat hash>.<ms> marks only, and is no switch", () => {
  const { s, team } = teamHarness();
  assert.equal(SETTINGS_DEFAULTS.greeting_seen, '');
  const mark = (i = 0) => `${'aB3-_'.repeat(3)}${i % 10}.${'Zz9_-'.repeat(2)}x.${NOW + i}`;
  for (const ok of ['', mark(), `${mark(0)},${mark(1)}`, Array.from({ length: 500 }, (_, i) => mark(i)).join(',')]) {
    assert.equal(team.setSetting('greeting_seen', ok), ok);
  }
  const bad = [
    Array.from({ length: 501 }, (_, i) => mark(i)).join(','), `${mark()},`, `,${mark()}`, mark().replace('.', ':'),
    `${'a'.repeat(15)}.${'b'.repeat(11)}.${NOW}`, `${'a'.repeat(16)}.${'b'.repeat(12)}.${NOW}`, `${'a'.repeat(16)}.${'b'.repeat(11)}.`,
    `${'a'.repeat(16)}.${'b'.repeat(11)}.12345678901234567`, `${'a'.repeat(16)}.${'b'.repeat(11)}.-1`, `${'a+/='.repeat(4)}.${'b'.repeat(11)}.${NOW}`,
    'Back tomorrow', '966500000000', `${mark()} `,
  ];
  for (const v of bad) assert.equal(codeOf(() => team.setSetting('greeting_seen', v)), 'bad_setting_value', v.slice(0, 60));
  assert.equal(team.isOn('greeting_seen'), false, 'a marker is never a switch');
  s.close();
});

test('brain_usd_day / brain_usd_month take only YYYY-MM-DD:<int> / YYYY-MM:<int> micro-USD counters (or \'\')', () => {
  const { s, team } = teamHarness();
  assert.equal(SETTINGS_DEFAULTS.brain_usd_day, '');
  assert.equal(SETTINGS_DEFAULTS.brain_usd_month, '');
  for (const ok of ['2026-11-27:0', '2026-11-27:1234567', '2026-11-27:300000000', '']) {
    assert.equal(team.setSetting('brain_usd_day', ok), ok, ok);
  }
  for (const ok of ['2026-11:0', '2026-11:20000000', '']) {
    assert.equal(team.setSetting('brain_usd_month', ok), ok, ok);
  }
  const badDay = ['2026-11-27', '2026-11:5', '2026-11-27:', '2026-11-27:-1', '2026-11-27:1.5', '2026-11-27:01', '2026-13-27:5',
    '2026-11-32:5', '2026-11-27:5 ', '2026-11-27:1e9', '2026-11-27:12345678901234567', String(NOW)];
  for (const bad of badDay) assert.equal(codeOf(() => team.setSetting('brain_usd_day', bad)), 'bad_setting_value', `day ${bad}`);
  const badMonth = ['2026-11', '2026-11-27:5', '2026-13:5', '2026-00:5', '2026-11:', '2026-11:-1', '2026-11:1.5', '2026-11:007', '2026-11:5x'];
  for (const bad of badMonth) assert.equal(codeOf(() => team.setSetting('brain_usd_month', bad)), 'bad_setting_value', `month ${bad}`);
  s.close();
});

test('T28 addBrainSpend adds to both spend counters in SQL (value = value + micro), one transaction: a new period or an empty value starts at micro, a value that is not a counter is refused (fix round 3), a total never reaches 15 digits, a stale read cannot undo it', () => {
  const { s, team, tick } = teamHarness();
  const add = (micro, day = '2026-11-27', month = '2026-11') => team.addBrainSpend({ day, month, micro, by: 'system' });
  assert.deepEqual(add(170_000), { dayMicro: 170_000, monthMicro: 170_000 }, 'no row yet: the period starts at micro');
  assert.deepEqual(add(5), { dayMicro: 170_005, monthMicro: 170_005 });
  assert.equal(team.getSetting('brain_usd_day'), '2026-11-27:170005', 'stored as the counter shape setSetting takes (no REAL ".0")');
  assert.equal(team.getSetting('brain_usd_month'), '2026-11:170005');
  assert.equal(s.db.prepare("SELECT updated_by FROM settings WHERE key = 'brain_usd_day'").get().updated_by, 'system');
  // A read taken before an add, written back after it, is what a read-modify-write does; the add itself never reads in
  // code, so two adds after one stale read both count.
  const stale = team.getSetting('brain_usd_day');
  add(100);
  add(100);
  assert.equal(team.getSetting('brain_usd_day'), '2026-11-27:170205', `both adds count (the stale read said ${stale})`);
  // The next day, the same month: the day starts again, the month goes on.
  assert.deepEqual(add(7, '2026-11-28'), { dayMicro: 7, monthMicro: 170_212 });
  // The next month.
  assert.deepEqual(add(9, '2026-12-01', '2026-12'), { dayMicro: 9, monthMicro: 9 });
  // An empty value starts the period at micro.
  s.db.prepare("UPDATE settings SET value = '' WHERE key = 'brain_usd_day'").run();
  assert.equal(add(3, '2026-12-01', '2026-12').dayMicro, 3, '"" starts the day at micro');
  // A value that is not <period>:<digits> (set by hand in the database) is never read as 0 or written over (fix round 3,
  // Codex 2): the add is refused whole (the fix round 3 test below).
  for (const junk of ['2026-12-01:', '2026-12-01:12x', '2026-12-01: 5', 'junk']) {
    s.db.prepare("UPDATE settings SET value = ? WHERE key = 'brain_usd_day'").run(junk);
    assert.equal(codeOf(() => add(3, '2026-12-01', '2026-12')), 'spend_unreadable', `"${junk}" is refused`);
    assert.equal(team.getSetting('brain_usd_day'), junk, `"${junk}" stays as it is`);
  }
  s.db.prepare("UPDATE settings SET value = '2026-12-01:3' WHERE key = 'brain_usd_day'").run();
  // The 15-digit cap: an add that would reach it is refused whole (the next test).
  team.setSetting('brain_usd_day', '2026-12-01:999999999999990');
  assert.equal(codeOf(() => add(70, '2026-12-01', '2026-12')), 'spend_cap');
  assert.equal(team.getSetting('brain_usd_day'), '2026-12-01:999999999999990', 'nothing written');
  tick(1);
  // Refused before anything is written: a bad amount or period.
  const before = [team.getSetting('brain_usd_day'), team.getSetting('brain_usd_month')];
  for (const [label, bad] of [
    ['negative', { day: '2026-12-01', month: '2026-12', micro: -1 }],
    ['fraction', { day: '2026-12-01', month: '2026-12', micro: 1.5 }],
    ['not a number', { day: '2026-12-01', month: '2026-12', micro: 'x' }],
    ['16 digits', { day: '2026-12-01', month: '2026-12', micro: 1e15 }],
    ['bad day', { day: '2026-12-1', month: '2026-12', micro: 1 }],
    ['bad month', { day: '2026-12-01', month: '2026-12-01', micro: 1 }],
    ['no periods', { micro: 1 }],
  ]) {
    assert.equal(codeOf(() => team.addBrainSpend(bad)), 'bad_setting_value', label);
  }
  assert.deepEqual([team.getSetting('brain_usd_day'), team.getSetting('brain_usd_month')], before, 'nothing written');
  s.close();
});

test('T28 fix round (Codex item 5), fix round 3: a stored counter with an embedded NUL byte is no counter: the add is refused (spend_unreadable), never carries its numeric prefix and never writes over it', () => {
  const { s, team } = teamHarness();
  for (const junk of ['2026-11-27:150000000\u0000x', '2026-11-27:150000000\u0000', '2026-11-27:15\u000000000000']) {
    s.db.prepare("INSERT INTO settings (key, value, updated, updated_by) VALUES ('brain_usd_day', ?, 1, 'x') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(junk);
    s.db.prepare("INSERT INTO settings (key, value, updated, updated_by) VALUES ('brain_usd_month', ?, 1, 'x') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(junk.replace('2026-11-27', '2026-11'));
    assert.equal(codeOf(() => team.addBrainSpend({ day: '2026-11-27', month: '2026-11', micro: 7 })), 'spend_unreadable', JSON.stringify(junk));
    assert.deepEqual([team.getSetting('brain_usd_day'), team.getSetting('brain_usd_month')], [junk, junk.replace('2026-11-27', '2026-11')], `${JSON.stringify(junk)}: nothing written`);
  }
  s.close();
});

test('T28 fix round 3 (Codex 2): a counter that holds a value that is not a counter (a stray character after the current month\'s total, set by hand) is refused whole (spend_unreadable): neither counter is written, never restarted at micro; an empty or another period\'s counter still starts at micro', () => {
  const { s, team } = teamHarness();
  const force = (key, v) => s.db.prepare("INSERT INTO settings (key, value, updated, updated_by) VALUES (?, ?, 1, 'x') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, v);
  const add = () => team.addBrainSpend({ day: '2026-12-03', month: '2026-12', micro: 170_340, by: 'system' });
  for (const [label, key, junk] of [
    ['month, a stray character', 'brain_usd_month', '2026-12:40100000x'],
    ['month, a space', 'brain_usd_month', '2026-12:40100000 '],
    ['month, 16 digits', 'brain_usd_month', '2026-12:1234567890123456'],
    ['month, a day shape', 'brain_usd_month', '2026-12-03:5'],
    ['day, a stray character', 'brain_usd_day', '2026-12-03:9x'],
    ['day, no digits', 'brain_usd_day', '2026-12-03:'],
    ['day, junk', 'brain_usd_day', 'junk'],
  ]) {
    force('brain_usd_day', '2026-12-03:1000');
    force('brain_usd_month', '2026-12:2000');
    force(key, junk);
    const before = [team.getSetting('brain_usd_day'), team.getSetting('brain_usd_month')];
    assert.equal(codeOf(add), 'spend_unreadable', label);
    assert.deepEqual([team.getSetting('brain_usd_day'), team.getSetting('brain_usd_month')], before, `${label}: nothing written, the value stays`);
  }
  // An empty counter, another period's counter, or none: the period starts at micro, as before.
  force('brain_usd_day', '');
  force('brain_usd_month', '2026-11:40100000');
  assert.deepEqual(add(), { dayMicro: 170_340, monthMicro: 170_340 });
  s.db.prepare("DELETE FROM settings WHERE key IN ('brain_usd_day', 'brain_usd_month')").run();
  assert.deepEqual(add(), { dayMicro: 170_340, monthMicro: 170_340 });
  s.close();
});

test('T28 fix round 3 (Codex 1): setSettingWith writes the setting and runs its step in ONE transaction: both stay when the step answers true, neither when it answers false, throws, or the write is refused; refused inside another transaction', () => {
  const { s, team } = teamHarness();
  const notes = () => s.db.prepare("SELECT COUNT(*) AS n FROM owner_notes WHERE dedupe_key LIKE 'test:%'").get().n;
  const note = (k) => { s.db.prepare("INSERT INTO owner_notes (note_id, kind, dedupe_key, due_ts, status, meta, created, updated) VALUES (?, 'alert', ?, 1, 'queued', '{}', 1, 1)").run(`NOTE-${k}`, `test:${k}`); };
  team.setSetting('brain_month_alerted', '2026-12:80');
  assert.equal(team.setSettingWith('brain_month_alerted', '2026-12:100', () => { note('a'); return true; }, { by: 'system' }), true);
  assert.equal(team.getSetting('brain_month_alerted'), '2026-12:100');
  assert.equal(notes(), 1, 'the step\'s own write stays too');
  team.setSetting('brain_month_alerted', '2026-12:80');
  assert.equal(team.setSettingWith('brain_month_alerted', '2026-12:100', () => { note('b'); return false; }), false, 'the step answered false');
  assert.equal(team.getSetting('brain_month_alerted'), '2026-12:80', 'false: the write is rolled back');
  assert.equal(notes(), 1, 'false: the step\'s own write is rolled back');
  assert.throws(() => team.setSettingWith('brain_month_alerted', '2026-12:100', () => { note('c'); throw new Error('the sink broke'); }), /the sink broke/);
  assert.equal(team.getSetting('brain_month_alerted'), '2026-12:80', 'a throw: the write is rolled back');
  assert.equal(notes(), 1);
  s.db.exec(`CREATE TRIGGER refuse_marker BEFORE UPDATE ON settings WHEN NEW.key = 'brain_month_alerted' BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
  let ran = false;
  assert.throws(() => team.setSettingWith('brain_month_alerted', '2026-12:100', () => { ran = true; return true; }), /database or disk is full/);
  assert.equal(ran, false, 'a refused write never runs the step');
  s.db.exec('DROP TRIGGER refuse_marker');
  assert.equal(codeOf(() => team.setSettingWith('brain_month_alerted', 'yes', () => true)), 'bad_setting_value');
  s.transaction(() => {
    assert.equal(codeOf(() => team.setSettingWith('brain_month_alerted', '2026-12:100', () => true)), 'in_transaction');
  });
  assert.equal(team.getSetting('brain_month_alerted'), '2026-12:80');
  s.close();
});

test('T28 fix round 4 (Codex 1): setSettingWith reads its write back: a write the store skips without an error (an update or an insert ignored) answers false, never runs the step and leaves nothing; once the store takes it, both stay', () => {
  const { s, team } = teamHarness();
  const notes = () => s.db.prepare("SELECT COUNT(*) AS n FROM owner_notes WHERE dedupe_key LIKE 'test:%'").get().n;
  const note = (k) => { s.db.prepare("INSERT INTO owner_notes (note_id, kind, dedupe_key, due_ts, status, meta, created, updated) VALUES (?, 'alert', ?, 1, 'queued', '{}', 1, 1)").run(`NOTE-${k}`, `test:${k}`); };
  team.setSetting('brain_month_alerted', '2026-12:80');
  s.db.exec(`CREATE TRIGGER skip_marker BEFORE UPDATE ON settings WHEN NEW.key = 'brain_month_alerted' BEGIN SELECT RAISE(IGNORE); END`);
  let ran = false;
  assert.equal(team.setSettingWith('brain_month_alerted', '2026-12:100', () => { ran = true; note('a'); return true; }, { by: 'system' }), false, 'the write did not take');
  assert.equal(ran, false, 'the step never ran');
  assert.equal(team.getSetting('brain_month_alerted'), '2026-12:80');
  assert.equal(notes(), 0, 'no note without its marker');
  s.db.exec('DROP TRIGGER skip_marker');
  // A first write (an insert) the store skips is no write either.
  s.db.prepare("DELETE FROM settings WHERE key = 'brain_month_alerted'").run();
  s.db.exec(`CREATE TRIGGER skip_insert BEFORE INSERT ON settings WHEN NEW.key = 'brain_month_alerted' BEGIN SELECT RAISE(IGNORE); END`);
  assert.equal(team.setSettingWith('brain_month_alerted', '2026-12:100', () => { note('b'); return true; }), false);
  assert.equal(notes(), 0);
  s.db.exec('DROP TRIGGER skip_insert');
  assert.equal(team.setSettingWith('brain_month_alerted', '2026-12:100', () => { note('c'); return true; }), true, 'the store takes it: both stay');
  assert.equal(team.getSetting('brain_month_alerted'), '2026-12:100');
  assert.equal(notes(), 1);
  // The same value again reads back as written: the step runs.
  assert.equal(team.setSettingWith('brain_month_alerted', '2026-12:100', () => { note('d'); return true; }), true);
  assert.equal(notes(), 2);
  s.close();
});

test('T28 fix round 2 (Codex 2): an add that would reach the 15-digit cap in either counter is refused whole (spend_cap): neither counter is written', () => {
  const { s, team } = teamHarness();
  const CAP = 999_999_999_999_999;
  for (const [label, day, month] of [
    ['day one below the cap', `2026-11-27:${CAP - 1}`, '2026-11:1000'],
    ['month one below the cap', '2026-11-27:1000', `2026-11:${CAP - 1}`],
    ['both at the cap', `2026-11-27:${CAP}`, `2026-11:${CAP}`],
  ]) {
    team.setSetting('brain_usd_day', day);
    team.setSetting('brain_usd_month', month);
    assert.equal(codeOf(() => team.addBrainSpend({ day: '2026-11-27', month: '2026-11', micro: 170_880, by: 'system' })), 'spend_cap', label);
    assert.deepEqual([team.getSetting('brain_usd_day'), team.getSetting('brain_usd_month')], [day, month], `${label}: nothing written`);
  }
  // Just below the cap on both: taken in full.
  team.setSetting('brain_usd_day', `2026-11-27:${CAP - 10}`);
  team.setSetting('brain_usd_month', `2026-11:${CAP - 10}`);
  assert.deepEqual(team.addBrainSpend({ day: '2026-11-27', month: '2026-11', micro: 9 }), { dayMicro: CAP - 1, monthMicro: CAP - 1 });
  s.close();
});

test('T28 addBrainSpend is both counters or neither: a month write the database refuses rolls the day back', () => {
  const { s, team } = teamHarness();
  team.addBrainSpend({ day: '2026-11-27', month: '2026-11', micro: 1_000 });
  s.db.exec(`CREATE TRIGGER refuse_month BEFORE UPDATE ON settings WHEN NEW.key = 'brain_usd_month' BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
  assert.throws(() => team.addBrainSpend({ day: '2026-11-27', month: '2026-11', micro: 500 }), /database or disk is full/);
  assert.equal(team.getSetting('brain_usd_day'), '2026-11-27:1000', 'the day add was rolled back');
  assert.equal(team.getSetting('brain_usd_month'), '2026-11:1000');
  s.db.exec('DROP TRIGGER refuse_month');
  assert.deepEqual(team.addBrainSpend({ day: '2026-11-27', month: '2026-11', micro: 500 }), { dayMicro: 1_500, monthMicro: 1_500 });
  s.close();
});

test('the month-alert markers take \'\' or YYYY-MM with an optional :80 / :100 level', () => {
  const { s, team } = teamHarness();
  for (const key of ['brain_month_alerted', 'dana_month_alerted']) {
    assert.equal(SETTINGS_DEFAULTS[key], '', `${key} ships empty`);
    for (const ok of ['2026-11', '2026-11:80', '2026-11:100', '']) assert.equal(team.setSetting(key, ok), ok, `${key} = ${ok}`);
    for (const bad of ['2026-13', '2026-11:50', '2026-11:', '2026-11-27', String(NOW), 'yes', '2026-11:80,100']) {
      assert.equal(codeOf(() => team.setSetting(key, bad)), 'bad_setting_value', `${key} = ${bad}`);
    }
  }
  s.close();
});

test('mail_cursor is an opaque state string: visible ASCII only, at most 256 characters', () => {
  const { s, team } = teamHarness();
  assert.equal(SETTINGS_DEFAULTS.mail_cursor, '');
  for (const ok of ['', 'sb2k', 'a1B2-c3_d4.e5:f6/g7+h8=', 'x'.repeat(256)]) assert.equal(team.setSetting('mail_cursor', ok), ok);
  for (const bad of ['has space', 'tab\there', 'line\nbreak', 'x'.repeat(257), 'ü']) {
    assert.equal(codeOf(() => team.setSetting('mail_cursor', bad)), 'bad_setting_value', JSON.stringify(bad));
  }
  s.close();
});

test('every setting key has an allowed list or pattern: none accepts any string', () => {
  for (const key of Object.keys(SETTINGS_DEFAULTS)) {
    const allowed = SETTINGS_ALLOWED[key];
    assert.ok(Array.isArray(allowed) || allowed instanceof RegExp, `${key} has no allowed values`);
    const dflt = SETTINGS_DEFAULTS[key];
    assert.ok(Array.isArray(allowed) ? allowed.includes(dflt) : allowed.test(dflt), `${key}'s default is itself allowed`);
  }
});

/* ---------------- PR-A2 (PLAN T07 test 3; DESIGN §3.2): the owner's test override ---------------- */

/**
 * A fake test switch the way lib/owner-test.mjs answers it: `active()` and BONA_OWNER_JID's
 * digits (`ownerDigits()`), and the owner's users-row lid while active (`ownerLid()`).
 */
function fakeOwnerTest(s, { ownerDigits = '966500000010', on = true } = {}) {
  const t = {
    on,
    active() { return this.on; },
    ownerDigits: () => ownerDigits,
    ownerLid() { return this.on ? (s.db.prepare('SELECT wa_lid FROM users WHERE phone_e164 = ?').get(ownerDigits)?.wa_lid ?? null) : null; },
  };
  return t;
}

test("the test override: while the test is active, only BONA_OWNER_JID's digits and his users-row lid stop being excluded", () => {
  const s = openDb(':memory:');
  let t = null;
  // Handed in as a function: index.mjs builds the test switch after the team (it reads the team).
  const team = createTeam(s, { now: () => NOW, ownerTest: () => t });
  team.ensureOwner({ phone: '966500000010', name: 'Owner' });
  team.addUser({ name: 'Second Owner', phone: '966500000011', role: 'owner' });
  team.addUser({ name: 'Colleague', phone: '966500000012', role: 'staff' });
  learnTeamLid(s, '966500000010', '100000000000010@lid');
  learnTeamLid(s, '966500000011', '100000000000011@lid');
  learnTeamLid(s, '966500000012', '100000000000012@lid');
  const lead = (over) => ({ lead_id: 'L-1', phone_e164: null, wa_jid: null, wa_lid: null, ...over });

  const before = () => {
    for (const phone of ['966500000010', '966500000011', '966500000012']) assert.equal(team.isExcludedPhone(phone), true, phone);
    for (const lid of ['100000000000010@lid', '100000000000011@lid', '100000000000012@lid']) {
      assert.equal(isExcludedLead(team, s, lead({ wa_lid: lid })), true, lid);
    }
  };
  before();
  t = fakeOwnerTest(s);
  // Active: the owner's number, phone jid and lid are a client's chat; nobody else's.
  assert.equal(team.isExcludedPhone('966500000010'), false);
  assert.equal(team.isExcludedPhone('+966 50 000 0010'), false, 'normalised like every other number');
  assert.equal(isExcludedLead(team, s, lead({ phone_e164: '966500000010', wa_jid: '966500000010@s.whatsapp.net', wa_lid: '100000000000010@lid' })), false);
  assert.equal(isExcludedLead(team, s, lead({ wa_lid: '100000000000010@lid' })), false, 'his lid alone');
  assert.equal(team.isExcludedPhone('966500000011'), true, 'another owner-role account stays excluded: never role-based');
  assert.equal(team.isExcludedPhone('966500000012'), true, 'the colleague stays excluded');
  assert.equal(isExcludedLead(team, s, lead({ wa_lid: '100000000000011@lid' })), true);
  assert.equal(isExcludedLead(team, s, lead({ wa_lid: '100000000000012@lid' })), true, "the colleague's lid stays excluded");
  // His lid with a colleague's number is still the colleague's chat.
  assert.equal(isExcludedLead(team, s, lead({ phone_e164: '966500000012', wa_lid: '100000000000010@lid' })), true);
  // The never list still wins over the override.
  team.addNever({ phone: '966500000010', note: 'test' });
  assert.equal(team.isExcludedPhone('966500000010'), true, 'a never-list number is never a client, the owner\'s included');
  team.removeNever('966500000010');
  // Off again, and a switch that throws: excluded (fail closed).
  t.on = false;
  before();
  t = { active() { throw new Error('state lost'); }, ownerDigits: () => '966500000010', ownerLid: () => '100000000000010@lid' };
  before();
  // Handed in as the module itself, too.
  const direct = createTeam(s, { now: () => NOW, ownerTest: fakeOwnerTest(s) });
  assert.equal(direct.isExcludedPhone('966500000010'), false);
  assert.equal(direct.isExcludedPhone('966500000011'), true);
  // No test switch handed in: exactly as before.
  const plain = createTeam(s, { now: () => NOW });
  assert.equal(plain.isExcludedPhone('966500000010'), true);
  assert.equal(isExcludedLead(plain, s, lead({ wa_lid: '100000000000010@lid' })), true);
  s.close();
});

test('changedBy says who last wrote a switch: a person, the system, or Stop everything', () => {
  const { s, team } = teamHarness();
  const owner = team.ensureOwner({ phone: '0500000010', name: 'Abdulaziz' });
  assert.equal(team.changedBy('web_chat_enabled'), null, 'never written');
  team.setSetting('web_chat_enabled', '0', { by: owner.user_id });
  assert.deepEqual({ ...team.changedBy('web_chat_enabled'), at: 0 }, { by: 'person', name: 'Abdulaziz', at: 0 });
  assert.equal(team.changedBy('web_chat_enabled').at, NOW);
  team.setSetting('dana_enabled', '0', { by: 'system' });
  assert.equal(team.changedBy('dana_enabled').by, 'system');
  team.setSetting('reach_enabled', '0', { by: `stop-all:${owner.user_id}` });
  assert.deepEqual([team.changedBy('reach_enabled').by, team.changedBy('reach_enabled').name], ['stop-all', 'Abdulaziz']);
  team.setSetting('daily_summary', '0', { by: 'gone-user' });
  assert.deepEqual([team.changedBy('daily_summary').by, team.changedBy('daily_summary').name], ['person', null]);
  // A write that names nobody (no `by`) is not said to be a person's.
  team.setSetting('own_inbox', '1');
  assert.deepEqual([team.changedBy('own_inbox').by, team.changedBy('own_inbox').name], ['unknown', null]);
  s.close();
});

test('stopAll turns every automatic switch off in one go, by stop-all:<user>, and leaves the rest', () => {
  const { s, team } = teamHarness();
  const owner = team.ensureOwner({ phone: '0500000010', name: 'Abdulaziz' });
  for (const k of ['dana_enabled', 'reach_enabled', 'web_chat_enabled', 'ad_data_enabled', 'owner_notes', 'sending_enabled', 'daily_summary']) team.setSetting(k, '1', { by: owner.user_id });
  team.setSetting('calendar_booking', '0', { by: owner.user_id });
  const off = team.stopAll({ by: owner.user_id });
  assert.deepEqual(off.sort(), ['ad_data_enabled', 'dana_enabled', 'reach_enabled', 'web_chat_enabled']);
  for (const k of off) assert.equal(team.getSetting(k), '0', k);
  for (const k of ['owner_notes', 'sending_enabled', 'daily_summary', 'inbox_replies']) assert.equal(team.getSetting(k), k === 'inbox_replies' ? '0' : '1', `${k} kept`);
  assert.equal(team.changedBy('dana_enabled').by, 'stop-all');
  assert.notEqual(team.changedBy('calendar_booking').by, 'stop-all', 'an already-off switch is not rewritten');
  assert.deepEqual(team.stopAll({ by: owner.user_id }), [], 'a second press changes nothing');
  assert.throws(() => team.stopAll({ by: '' }), /bad_user/);
  for (const k of STOP_ALL_KEYS) assert.ok(SETTINGS_ALLOWED[k] === SETTINGS_ALLOWED.dana_enabled, `${k} is a switch`);
  s.close();
});

test('stopAll is all or nothing, and leaves a system pause as the system wrote it', () => {
  const { s, team, tick } = teamHarness();
  const owner = team.ensureOwner({ phone: '0500000010', name: 'Abdulaziz' });
  for (const k of ['dana_enabled', 'reach_enabled', 'web_chat_enabled']) team.setSetting(k, '1', { by: owner.user_id });
  // A write the database refuses part-way (the website chat comes after the assistant and Reach): nothing stays.
  s.db.exec("CREATE TRIGGER no_web_chat BEFORE UPDATE ON settings WHEN NEW.key = 'web_chat_enabled' BEGIN SELECT RAISE(ABORT, 'refused'); END");
  assert.throws(() => team.stopAll({ by: owner.user_id }), /refused/);
  for (const k of ['dana_enabled', 'reach_enabled', 'web_chat_enabled']) assert.equal(team.getSetting(k), '1', `${k} rolled back`);
  assert.equal(team.changedBy('dana_enabled').by, 'person');
  s.db.exec('DROP TRIGGER no_web_chat');
  // Reach paused by the system and the assistant's breaker are already off: their 'system' mark and stamp stay.
  team.setSetting('reach_enabled', '0', { by: 'system' });
  team.setSetting('dana_enabled', '0', { by: 'system' });
  const stamp = team.reachStamp();
  tick(60_000);
  assert.deepEqual(team.stopAll({ by: owner.user_id }), ['web_chat_enabled', 'ad_data_enabled'], 'ad data ships on');
  assert.equal(team.reachPausedBySystem(), true);
  assert.equal(team.reachStamp(), stamp);
  assert.equal(team.changedBy('dana_enabled').by, 'system');
  // Reach on when it is pressed: off by Stop everything, not the system's pause, and its stamp moves.
  team.setSetting('reach_enabled', '1', { by: owner.user_id });
  tick(60_000);
  const before = team.reachStamp();
  tick(60_000);
  assert.deepEqual(team.stopAll({ by: owner.user_id }), ['reach_enabled']);
  assert.equal(team.reachPausedBySystem(), false);
  assert.notEqual(team.reachStamp(), before);
  assert.equal(team.changedBy('reach_enabled').by, 'stop-all');
  s.close();
});

test('stopAll marks the assistant stopped when it is already off by a person (or never set), since chats under test still answer then', () => {
  const { s, team } = teamHarness();
  const owner = team.ensureOwner({ phone: '0500000010', name: 'Abdulaziz' });
  team.setSetting('web_chat_enabled', '0', { by: owner.user_id });
  team.setSetting('ad_data_enabled', '0', { by: owner.user_id });
  assert.deepEqual(team.stopAll({ by: owner.user_id }), ['dana_enabled'], 'never written: the mark goes on');
  assert.deepEqual([team.getSetting('dana_enabled'), team.changedBy('dana_enabled').by], ['0', 'stop-all']);
  assert.deepEqual(team.stopAll({ by: owner.user_id }), [], 'already stopped: not rewritten');
  team.setSetting('dana_enabled', '0', { by: owner.user_id });
  assert.deepEqual(team.stopAll({ by: owner.user_id }), ['dana_enabled'], "the owner's own off: the mark goes on");
  team.setSetting('dana_enabled', '0', { by: 'system' });
  assert.deepEqual(team.stopAll({ by: owner.user_id }), [], "the breaker's mark stays");
  assert.equal(team.changedBy('dana_enabled').by, 'system');
  team.setSetting('calendar_booking', '0', { by: owner.user_id });
  team.stopAll({ by: owner.user_id });
  assert.equal(team.changedBy('calendar_booking').by, 'person', 'only the assistant gets the mark while off');
  s.close();
});

test('the AI spend limits are whole dollars or empty (= the server ceiling)', () => {
  for (const key of ['brain_day_stop_usd', 'brain_month_stop_usd']) {
    assert.equal(SETTINGS_DEFAULTS[key], '');
    for (const ok of ['', '0', '7', '300', '999999']) assert.ok(SETTINGS_ALLOWED[key].test(ok), `${key} ${ok}`);
    for (const bad of ['-1', '07', '1.5', '1e3', '1000000', ' 5', '5 ', '5\n', 'abc']) assert.ok(!SETTINGS_ALLOWED[key].test(bad), `${key} ${bad}`);
    // Not a switch: never postable to /v1/admin/settings, and Stop everything leaves it as it is.
    assert.ok(!SWITCH_KEYS.includes(key), `${key} is no switch`);
    assert.ok(!STOP_ALL_KEYS.includes(key), `${key} is not Stop everything's`);
  }
});

test('ensureOwner reactivating an inactive owner row drops his passkeys; an active owner keeps his', () => {
  const db = openDb(':memory:');
  const team = createTeam(db, { now: () => NOW });
  const owner = team.ensureOwner({ phone: '966500000071', name: 'Owner' });
  team.addUser({ name: 'Second', phone: '966500000001', role: 'owner' });
  const pk = createPasskeys({ db, team, now: () => NOW });
  const key = () => ({ userId: owner.user_id, credId: crypto.randomBytes(16).toString('base64url'), publicKey: 'MFkw', alg: -7, signCount: 0, label: 'iPhone' });
  pk.add(key());
  team.ensureOwner({ phone: '966500000071' });
  assert.equal(pk.count(owner.user_id), 1, 'an active owner keeps his passkey');

  team.deactivateUser(owner.user_id);
  // One kept by a deactivation under older code (a rollback), written straight into the table.
  db.db.prepare('INSERT INTO passkeys (cred_id, user_id, public_key, alg, sign_count, created) VALUES (?, ?, ?, ?, 0, 1)')
    .run('old-cred', owner.user_id, 'MFkw', -7);
  assert.equal(pk.count(owner.user_id), 1);
  team.ensureOwner({ phone: '966500000071' });
  assert.equal(team.getUser(owner.user_id).active, 1);
  assert.equal(pk.count(owner.user_id), 0, 'reactivated by ensureOwner: no passkey left');
});

/* ---------------- Phase 2 step 1: the keys the PC mirror serves (switch API) ---------------- */

const PC_DEFAULTS = {
  phone_ai_enabled: '1', phone_voice_eleven: '0', post_instagram: '1', post_facebook: '1', post_tiktok: '1', post_linkedin: '1',
  cold_email_enabled: '1', intake_enabled: '1', call_alert: '1', phone_ai_minutes_day: '', phone_dial: '0',
};

test('PC keys: eleven keys, today\'s defaults, the number written one way, only the Call button in Stop everything', () => {
  assert.deepEqual([...PC_KEYS].sort(), Object.keys(PC_DEFAULTS).sort());
  for (const [key, dflt] of Object.entries(PC_DEFAULTS)) {
    assert.equal(SETTINGS_DEFAULTS[key], dflt, `${key} default`);
    assert.ok(SETTINGS_ALLOWED[key], `${key} has an allow-list entry`);
    // phone_dial ships off and the API checks it before every dial ticket, so Stop everything reaches it at once.
    assert.equal(STOP_ALL_KEYS.includes(key), key === 'phone_dial', `${key} in Stop everything`);
    assert.equal(SWITCH_KEYS.includes(key), key !== 'phone_ai_minutes_day', `${key} switch or number`);
  }
  for (const ok of ['', '1', '60', '999', '1000', '1399', '1400', '1439', '1440']) assert.ok(SETTINGS_ALLOWED.phone_ai_minutes_day.test(ok), ok);
  for (const bad of ['0', '01', '1441', '1500', '9999', '-1', '1.5', '1e3', ' 5', '5 ', '5\n', 'abc', '10000']) assert.ok(!SETTINGS_ALLOWED.phone_ai_minutes_day.test(bad), bad);
  assert.deepEqual(PC_ROWS_SHOWN, ['post_instagram', 'post_facebook', 'post_tiktok', 'post_linkedin', 'intake_enabled', 'cold_email_enabled', 'call_alert', 'phone_dial']);
  for (const k of PC_ROWS_SHOWN) assert.ok(PC_KEYS.includes(k), k);
});

test('the Call button switch (phone_dial) ships off, takes only 0 or 1, is served to the PC, and Stop everything turns it off', () => {
  const { s, team } = teamHarness();
  const owner = team.ensureOwner({ phone: '0500000010', name: 'Owner' });
  assert.equal(SETTINGS_DEFAULTS.phone_dial, '0');
  assert.ok(SWITCH_KEYS.includes('phone_dial'));
  assert.equal(team.isOn('phone_dial'), false, 'off until the owner turns it on');
  assert.equal(team.pcSwitches().switches.phone_dial, '0');
  for (const bad of ['', 'yes', 'on', '2', ' 1', '1 ', '1\n']) assert.equal(codeOf(() => team.setSetting('phone_dial', bad)), 'bad_setting_value', JSON.stringify(bad));
  // Already off: Stop everything does not rewrite it, and never turns anything on.
  assert.deepEqual(team.stopAll({ by: owner.user_id }).filter((k) => k === 'phone_dial'), []);
  assert.equal(team.getSetting('phone_dial'), '0');
  team.setSetting('phone_dial', '1', { by: owner.user_id });
  assert.equal(team.isOn('phone_dial'), true);
  assert.equal(team.pcSwitches().switches.phone_dial, '1');
  assert.ok(team.stopAll({ by: owner.user_id }).includes('phone_dial'));
  assert.equal(team.isOn('phone_dial'), false);
  assert.equal(team.changedBy('phone_dial')?.by, 'stop-all');
  // There is no "start again": a second Stop everything leaves it off and writes nothing.
  assert.deepEqual(team.stopAll({ by: owner.user_id }).filter((k) => k === 'phone_dial'), []);
  assert.equal(team.getSetting('phone_dial'), '0');
  // A damaged row is served to the PC as off.
  s.db.prepare("UPDATE settings SET value = 'garbage' WHERE key = 'phone_dial'").run();
  assert.equal(team.pcSwitches().switches.phone_dial, '0');
  assert.equal(team.isOn('phone_dial'), false);
  s.close();
});

test('PC switches: only an exact 0 or 1 is stored; a damaged row is served as off, never as on', () => {
  const { s, team } = teamHarness();
  for (const key of PC_KEYS.filter((k) => k !== 'phone_ai_minutes_day')) {
    for (const bad of ['', 'yes', 'on', 'true', '2', ' 1', '1 ']) assert.equal(codeOf(() => team.setSetting(key, bad)), 'bad_setting_value', `${key} ${JSON.stringify(bad)}`);
  }
  assert.equal(codeOf(() => team.setSetting('phone_ai_minutes_day', '0')), 'bad_setting_value');
  team.setSetting('post_tiktok', '0');
  assert.equal(team.pcSwitches().switches.post_tiktok, '0');
  s.db.prepare("UPDATE settings SET value = 'garbage' WHERE key = 'post_tiktok'").run();
  assert.equal(team.pcSwitches().switches.post_tiktok, '0', 'damaged row: off');
  s.db.prepare("INSERT INTO settings (key, value, updated, updated_by) VALUES ('post_facebook', '', 5, NULL)").run();
  assert.equal(team.pcSwitches().switches.post_facebook, '0', 'an empty row is not on');
  s.close();
});

test('pcSwitches serves all eleven keys and a revision that moves with any change', () => {
  const { s, team, tick } = teamHarness();
  const first = team.pcSwitches();
  assert.deepEqual(first.switches, PC_DEFAULTS);
  assert.equal(first.revision, '0', 'nothing stored yet');
  tick(1000);
  team.setSetting('post_instagram', '0');
  const second = team.pcSwitches();
  assert.match(second.revision, /^\d+$/);
  assert.notEqual(second.revision, first.revision);
  assert.equal(second.switches.post_instagram, '0');
  tick(1000);
  team.setSetting('phone_ai_minutes_day', '60');
  const third = team.pcSwitches();
  assert.notEqual(third.revision, second.revision);
  assert.equal(third.switches.phone_ai_minutes_day, '60');
  tick(1000);
  team.setSetting('sending_enabled', '0');
  assert.equal(team.pcSwitches().revision, third.revision, 'a key that is not one of the eleven does not move it');
  s.close();
});

test('the PC report: one fixed row, strict shape, nothing else stored', () => {
  const { s, team, tick } = teamHarness();
  assert.equal(team.pcReport(), null);
  const bad = [
    null, [], 'x', {}, { revision: 5, applied: {}, local_off: [] }, { revision: 'abc', applied: {}, local_off: [] },
    { revision: '1', applied: { nope: '1' }, local_off: [] }, { revision: '1', applied: { post_instagram: '2' }, local_off: [] },
    { revision: '1', applied: { post_instagram: 1 }, local_off: [] }, { revision: '1', applied: { phone_ai_minutes_day: '0' }, local_off: [] },
    { revision: '1', applied: [], local_off: [] }, { revision: '1', applied: {}, local_off: 'post_instagram' },
    { revision: '1', applied: {}, local_off: ['nope'] }, { revision: '1', applied: {}, local_off: ['post_instagram', 'post_instagram'] },
    { revision: '1', applied: {}, local_off: [], extra: 1 }, { revision: '1', applied: {} },
  ];
  for (const b of bad) assert.equal(codeOf(() => team.savePcReport(b)), 'bad_report', JSON.stringify(b));
  assert.equal(team.pcReport(), null, 'a refused report stores nothing');
  tick(5000);
  team.savePcReport({ revision: '17', applied: { post_instagram: '1', phone_ai_minutes_day: '' }, local_off: ['phone_ai_enabled'] });
  assert.deepEqual(team.pcReport(), { at: NOW + 5000, revision: '17', applied: { post_instagram: '1', phone_ai_minutes_day: '' }, local_off: ['phone_ai_enabled'] });
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'pc_%'").get().n, 1);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0, 'no person row');
  tick(5000);
  team.savePcReport({ revision: '18', applied: {}, local_off: [] });
  assert.equal(team.pcReport().revision, '18', 'the next report replaces it');
  s.db.prepare("UPDATE settings SET value = '{not json' WHERE key = 'pc_switch_report'").run();
  assert.equal(team.pcReport(), null, 'a damaged row reads as no report');
  s.close();
});

test('pcStatuses: confirmed only when the report holds the current value and is newer than its last change', () => {
  const { s, team, tick } = teamHarness();
  const keys = ['post_instagram', 'post_facebook', 'intake_enabled'];
  const none = team.pcStatuses(keys);
  for (const k of keys) assert.deepEqual(none[k], { state: 'none', at: null, localOff: false }, k);
  tick(1000);
  team.setSetting('post_facebook', '0');
  tick(1000);
  team.savePcReport({ revision: '1', applied: { post_instagram: '1', post_facebook: '1', intake_enabled: '1' }, local_off: ['intake_enabled'] });
  const st = team.pcStatuses(keys);
  assert.deepEqual(st.post_instagram, { state: 'confirmed', at: NOW + 2000, localOff: false }, 'never changed: the report counts');
  assert.deepEqual(st.post_facebook, { state: 'waiting', at: null, localOff: false }, 'the PC wrote the old value');
  assert.deepEqual(st.intake_enabled, { state: 'confirmed', at: NOW + 2000, localOff: true });
  tick(1000);
  team.setSetting('post_instagram', '0');
  assert.equal(team.pcStatuses(keys).post_instagram.state, 'waiting', 'changed after the report');
  tick(1000);
  team.savePcReport({ revision: '2', applied: { post_instagram: '0', post_facebook: '0' }, local_off: [] });
  const after = team.pcStatuses(keys);
  assert.equal(after.post_instagram.state, 'confirmed');
  assert.equal(after.post_facebook.state, 'confirmed');
  assert.equal(after.intake_enabled.state, 'waiting', 'a key the report does not carry is not confirmed');
  assert.equal(after.intake_enabled.localOff, false);
  s.close();
});

test('pcStatuses: a report older than 5 minutes is stale, with the time of that report; a fresh one is not', () => {
  const { s, team, tick } = teamHarness();
  const keys = ['post_instagram', 'post_facebook'];
  const FIVE_MIN = 5 * 60 * 1000;
  const THREE_DAYS = 3 * 24 * 3600 * 1000;
  tick(1000);
  team.savePcReport({ revision: '1', applied: { post_instagram: '1', post_facebook: '1' }, local_off: ['post_facebook'] });
  const reported = NOW + 1000;
  tick(FIVE_MIN);
  assert.deepEqual(team.pcStatuses(keys).post_instagram, { state: 'confirmed', at: reported, localOff: false }, 'exactly 5 minutes old: still fresh');
  tick(1);
  assert.deepEqual(team.pcStatuses(keys).post_instagram, { state: 'stale', at: reported, waiting: false, localOff: false });
  assert.equal(team.pcStaleSince(), reported, 'since when the PC is silent');
  // Three days without a report, then the owner turns Instagram off: that row still waits, and both say since when.
  tick(THREE_DAYS);
  team.setSetting('post_instagram', '0');
  const st = team.pcStatuses(keys);
  assert.deepEqual(st.post_instagram, { state: 'stale', at: reported, waiting: true, localOff: false }, 'changed after the last report');
  assert.deepEqual(st.post_facebook, { state: 'stale', at: reported, waiting: false, localOff: true }, 'the last report had confirmed it');
  assert.equal(team.pcStaleSince(), reported);
  // The mirror runs again: its next report ends it.
  tick(1000);
  team.savePcReport({ revision: '2', applied: { post_instagram: '0', post_facebook: '1' }, local_off: [] });
  assert.deepEqual(team.pcStatuses(keys).post_instagram, { state: 'confirmed', at: reported + FIVE_MIN + 1 + THREE_DAYS + 1000, localOff: false });
  assert.equal(team.pcStaleSince(), null, 'a fresh report: nothing is stale');
  s.close();
});

test('pcStaleSince: null without a report, with a fresh one, and with a row that does not read back as a report', () => {
  const { s, team, tick } = teamHarness();
  assert.equal(team.pcStaleSince(), null, 'no report yet');
  team.savePcReport({ revision: '1', applied: {}, local_off: [] });
  tick(60 * 1000);
  assert.equal(team.pcStaleSince(), null, 'one minute old');
  tick(60 * 60 * 1000);
  assert.equal(team.pcStaleSince(), NOW);
  s.db.prepare("UPDATE settings SET value = '{not json' WHERE key = 'pc_switch_report'").run();
  assert.equal(team.pcStaleSince(), null, 'a damaged row reads as no report, as pcStatuses does');
  s.close();
});

test('the Claude app switches (mcp_writes, mcp_sends) ship off, are switches, and Stop everything turns them off', () => {
  const { s, team } = teamHarness();
  const owner = team.ensureOwner({ phone: '0500000010', name: 'Owner' });
  for (const k of ['mcp_writes', 'mcp_sends']) {
    assert.equal(SETTINGS_DEFAULTS[k], '0', `${k} ships off`);
    assert.ok(SWITCH_KEYS.includes(k), `${k} is a switch`);
    assert.ok(STOP_ALL_KEYS.includes(k), `${k} is in Stop everything`);
    assert.equal(team.isOn(k), false);
    team.setSetting(k, '1', { by: owner.user_id });
    assert.equal(team.isOn(k), true);
  }
  assert.deepEqual(team.stopAll({ by: owner.user_id }).filter((k) => k.startsWith('mcp_')).sort(), ['mcp_sends', 'mcp_writes']);
  assert.equal(team.isOn('mcp_writes'), false);
  assert.equal(team.isOn('mcp_sends'), false);
  assert.equal(team.changedBy('mcp_sends').by, 'stop-all');
  s.close();
});
