/**
 * Dashboard login for a team: a code goes to the person's own WhatsApp, belongs to that
 * person and that browser, and says nothing about who is on the team. The clock is
 * injected, so limits and expiries are asserted exactly.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDb } from '../lib/db.mjs';
import { createTeam } from '../lib/team.mjs';
import { createAudit, AUDIT_ACTIONS } from '../lib/audit.mjs';
import {
  createAuth, COOKIE_NAME, TRY_COOKIE_NAME, parseCookies, hashEquals, generateCode, codeMessage, isCodeMessage,
  PHONE_CODES, GLOBAL_PER_MIN, CODE_TTL_MS, MAX_CODE_ATTEMPTS, DAY_MS,
  canonicalPhone, ipBucket, sendErrorLabel, USER_CODES_PER_HOUR, USER_CODES_PER_DAY,
} from '../lib/dashboard/auth.mjs';
import { normalisePhone } from '../lib/phone.mjs';
import { loginNext, LOGIN_NEXT_RE } from '../lib/dashboard/routes.mjs';

const NOW = 1_790_500_000_000;
const sha256 = (v) => crypto.createHash('sha256').update(String(v), 'utf8').digest('hex');
const codeOf = (text) => /(\d{6})/.exec(text ?? '')?.[1] ?? null;

function harness({ send = async () => ({ ok: true }), random = null, db = openDb(':memory:'), clockAt = NOW, linkBase = null } = {}) {
  let clock = clockAt;
  const team = createTeam(db, { now: () => clock });
  const owner = team.ensureOwner({ phone: '966593296933', name: 'Abdulaziz' });
  const staff = team.addUser({ name: 'Sara', phone: '0500000001', role: 'staff' });
  const audit = createAudit(db, { now: () => clock });
  const sent = [];
  const logs = [];
  const auth = createAuth({
    db, team, audit, cfg: { dashCookieDays: 30, ...(linkBase ? { linkBase } : {}) },
    sendCode: async (o) => { sent.push(o); return send(o); },
    now: () => clock, log: (o) => logs.push(o),
    ...(random ? { random } : {}),
  });
  return {
    db, team, audit, auth, owner, staff, sent, logs,
    tick: (ms) => { clock += ms; },
    get clock() { return clock; },
    res: () => {
      const headers = {};
      return {
        getHeader: (k) => headers[k.toLowerCase()],
        setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
        get cookies() { const v = headers['set-cookie']; return v === undefined ? [] : (Array.isArray(v) ? v : [v]); },
      };
    },
  };
}

/** Ask for a code the way the login form does and read the digits off "the phone". */
async function asked(h, phone = '0500000001', ip = '1.1.1.1') {
  const before = h.sent.length;
  const out = await h.auth.requestCode({ phone, ip });
  await h.auth.flush();
  const msg = h.sent.length > before ? h.sent.at(-1) : null;
  return { ...out, msg, code: codeOf(msg?.text) };
}

test('a staff code goes to that person\'s own WhatsApp; the owner\'s may pass the sending switch', async () => {
  const h = harness();
  const s = await asked(h, '0500000001');
  assert.equal(s.ok, true);
  assert.match(s.nonce, /^[0-9a-f]{32}$/);
  assert.equal(s.msg.jid, '966500000001@s.whatsapp.net');
  assert.equal(s.msg.bypassSwitch, false);
  assert.equal(s.msg.text, codeMessage(s.code));
  const o = await asked(h, '+966 59 329 6933', '2.2.2.2');
  assert.equal(o.msg.jid, '966593296933@s.whatsapp.net');
  assert.equal(o.msg.bypassSwitch, true);
  h.db.close();
});

test('a number that is not an active member gets the same answer, a decoy, and no message', async () => {
  const h = harness();
  h.team.deactivateUser(h.staff.user_id);
  for (const phone of ['0511111111', '0500000001']) {
    const out = await asked(h, phone);
    assert.equal(out.ok, true, phone);
    assert.match(out.nonce, /^[0-9a-f]{32}$/);
    assert.equal(out.msg, null, `${phone}: nothing sent`);
    const res = h.auth.verify('123456', null, { nonce: out.nonce });
    assert.deepEqual(res, { ok: false, error: 'bad_code' }, 'a decoy answers exactly like a real code typed wrong');
  }
  assert.equal(h.db.db.prepare('SELECT COUNT(*) AS n FROM auth_challenges WHERE user_id IS NULL').get().n, 2);
  h.db.close();
});

test('a code opens a session for its own person, in its own browser, once', async () => {
  const h = harness();
  const a = await asked(h, '0500000001');
  assert.deepEqual(h.auth.verify(a.code, 'UA', { nonce: null }), { ok: false, error: 'no_request' });
  const stranger = await asked(h, '0511111111', '3.3.3.3');
  assert.deepEqual(h.auth.verify(a.code, 'UA', { nonce: stranger.nonce }).error, 'bad_code', "another browser's nonce does not open this code");
  const ok = h.auth.verify(a.code, 'UA', { nonce: a.nonce });
  assert.equal(ok.ok, true);
  assert.equal(ok.user.user_id, h.staff.user_id);
  assert.match(ok.token, /^[0-9a-f]{32}$/);
  assert.equal(h.auth.check(ok.token).user_id, h.staff.user_id, 'check() returns the person');
  assert.equal(h.team.getUser(h.staff.user_id).last_login, NOW);
  assert.deepEqual(h.auth.verify(a.code, 'UA', { nonce: a.nonce }), { ok: false, error: 'used' });
  assert.equal(h.audit.recent(5)[0].action, 'login');
  h.db.close();
});

test('five wrong guesses burn that challenge only; expiry is ten minutes', async () => {
  const h = harness();
  const a = await asked(h, '0500000001');
  for (let i = 0; i < MAX_CODE_ATTEMPTS; i += 1) {
    const wrong = a.code === '000000' ? '111111' : '000000';
    assert.equal(h.auth.verify(wrong, null, { nonce: a.nonce }).error, 'bad_code');
  }
  assert.deepEqual(h.auth.verify(a.code, null, { nonce: a.nonce }), { ok: false, error: 'attempts' });
  const b = await asked(h, '0500000001', '4.4.4.4');
  h.tick(CODE_TTL_MS + 1);
  assert.deepEqual(h.auth.verify(b.code, null, { nonce: b.nonce }), { ok: false, error: 'expired' });
  h.db.close();
});

test('Arabic-Indic digits are the same code', async () => {
  const h = harness();
  const a = await asked(h, '٠٥٠٠٠٠٠٠٠١');
  assert.equal(a.msg.jid, '966500000001@s.whatsapp.net', 'the phone field accepts Arabic digits too');
  const arabic = a.code.replace(/\d/g, (d) => String.fromCharCode(0x0660 + Number(d)));
  assert.equal(h.auth.verify(arabic, null, { nonce: a.nonce }).ok, true);
  h.db.close();
});

test('deactivation ends a live session and voids a code in flight', async () => {
  const h = harness();
  const a = await asked(h, '0500000001');
  const session = h.auth.verify(a.code, null, { nonce: a.nonce });
  const pending = await asked(h, '0500000001', '5.5.5.5');
  h.team.deactivateUser(h.staff.user_id);
  assert.equal(h.auth.check(session.token), null);
  assert.deepEqual(h.auth.verify(pending.code, null, { nonce: pending.nonce }), { ok: false, error: 'bad_code' }, 'void, and answering like a decoy');
  h.db.close();
});

test('limits: three per phone per ten minutes, six a minute overall, asked before charged', async () => {
  const h = harness();
  for (let i = 0; i < PHONE_CODES; i += 1) assert.equal((await asked(h, '0500000001', `10.0.0.${i}`)).ok, true);
  assert.deepEqual(await h.auth.requestCode({ phone: '0500000001', ip: '10.0.1.1' }), { ok: false, error: 'rate_limited' });
  // 10.0.1.1 was refused by the phone bucket; its own IP bucket was not charged.
  h.tick(60_000);
  for (let i = 0; i < 3; i += 1) assert.equal((await h.auth.requestCode({ phone: `05111111${10 + i}`, ip: '10.0.1.1' })).ok, true, `ip try ${i}`);
  h.tick(60_000);
  // The six a minute count real sends (bona-1-P10): six members, one code each. The seventh
  // member's request is answered like any other, but no code goes out; a stranger's too.
  for (let i = 0; i <= GLOBAL_PER_MIN; i += 1) h.team.addUser({ name: `M${i}`, phone: `05222222${10 + i}`, role: 'staff' });
  const seventh = `05222222${10 + GLOBAL_PER_MIN}`;
  const before = h.sent.length;
  for (let i = 0; i < GLOBAL_PER_MIN; i += 1) assert.equal((await h.auth.requestCode({ phone: `05222222${10 + i}`, ip: `10.0.2.${i}` })).ok, true);
  await h.auth.flush();
  assert.equal(h.sent.length - before, GLOBAL_PER_MIN);
  const stranger = await h.auth.requestCode({ phone: '0533333333', ip: '10.0.3.1' });
  const over = await asked(h, seventh, '10.0.3.3');
  assert.deepEqual(Object.keys(stranger).sort(), ['nonce', 'ok']);
  assert.deepEqual(Object.keys(over).filter((k) => !['msg', 'code'].includes(k)).sort(), ['nonce', 'ok']);
  assert.equal(over.ok, true, 'a member past the service limit gets the same answer as a stranger');
  assert.equal(over.msg, null, 'but no code is sent');
  assert.equal(h.sent.length - before, GLOBAL_PER_MIN);
  h.tick(60_000);
  assert.ok((await asked(h, seventh, '10.0.3.4')).code, 'a minute later the member gets a code');
  assert.deepEqual(await h.auth.requestCode({ phone: 'abc', ip: '10.0.3.2' }), { ok: false, error: 'bad_phone' });
  h.db.close();
});

test('decoy requests from many IPs do not use up the service-wide code limits (bona-1-P10)', async () => {
  const h = harness();
  // 300 requests for numbers that are not on the team, each from its own IP, 10 s apart (50 minutes): on the old
  // code they took the six a minute and then the 200 a day, and every staff code request after them was refused.
  for (let i = 0; i < 300; i += 1) {
    const out = await h.auth.requestCode({ phone: `0566${String(100000 + i)}`, ip: `10.${8 + (i >> 8)}.${i & 255}.9` });
    assert.equal(out.ok, true, `decoy ${i}`);
    h.tick(10_000);
  }
  await h.auth.flush();
  assert.equal(h.sent.length, 0, 'no decoy sends a message');
  const real = await asked(h, '0500000001', '10.99.0.1');
  assert.equal(real.ok, true);
  assert.ok(real.code, 'the member still gets a code');
  h.db.close();
});

test('the service-wide limit tells nothing about who is on the team (bona-1-P10, review r1)', async () => {
  // Review r1 (Claude C1): with the shared six a minute still refusing, three sends for a known member, three for a
  // candidate and one probe told whether the candidate was a member. Now the probe is answered alike either way.
  for (const candidateIsMember of [false, true]) {
    const h = harness();
    if (candidateIsMember) h.team.addUser({ name: 'Cand', phone: '0577777777', role: 'staff' });
    for (let i = 0; i < 3; i += 1) assert.equal((await h.auth.requestCode({ phone: '0500000001', ip: `10.5.0.${i}` })).ok, true);
    h.tick(1000);
    for (let i = 0; i < 3; i += 1) assert.equal((await h.auth.requestCode({ phone: '0577777777', ip: `10.5.1.${i}` })).ok, true);
    const probe = await h.auth.requestCode({ phone: '0566123456', ip: '10.5.2.1' });
    assert.equal(probe.ok, true, `candidate member: ${candidateIsMember}`);
    assert.deepEqual(Object.keys(probe).sort(), ['nonce', 'ok']);
    await h.auth.flush();
    h.db.close();
  }
});

test('a decoy and a real request answer in the same shape (bona-1-P10)', async () => {
  const h = harness();
  const decoy = await h.auth.requestCode({ phone: '0566999999', ip: '10.7.0.1' });
  const member = await h.auth.requestCode({ phone: '0500000001', ip: '10.7.0.2' });
  await h.auth.flush();
  assert.deepEqual(Object.keys(decoy).sort(), ['nonce', 'ok']);
  assert.deepEqual(Object.keys(member).sort(), ['nonce', 'ok']);
  assert.match(decoy.nonce, /^[0-9a-f]{32}$/);
  assert.match(member.nonce, /^[0-9a-f]{32}$/);
  // A full IP or phone bucket refuses a stranger and a member alike.
  for (let i = 0; i < PHONE_CODES; i += 1) await h.auth.requestCode({ phone: '0566999998', ip: `10.7.1.${i}` });
  assert.deepEqual(await h.auth.requestCode({ phone: '0566999998', ip: '10.7.2.1' }), { ok: false, error: 'rate_limited' });
  for (let i = 1; i < PHONE_CODES; i += 1) await h.auth.requestCode({ phone: '0500000001', ip: `10.7.3.${i}` });
  assert.deepEqual(await h.auth.requestCode({ phone: '0500000001', ip: '10.7.4.1' }), { ok: false, error: 'rate_limited' });
  await h.auth.flush();
  h.db.close();
});

test('nothing readable is stored and the code is never logged', async () => {
  // A fixed code that cannot occur inside the timestamps in the dump, so the test cannot flake.
  const h = harness({ random: () => 482913 });
  const a = await asked(h, '0500000001');
  const ok = h.auth.verify(a.code, null, { nonce: a.nonce });
  const dump = JSON.stringify([
    h.db.db.prepare('SELECT * FROM auth_challenges').all(),
    h.db.db.prepare('SELECT * FROM auth_sessions').all(),
    h.db.db.prepare('SELECT * FROM audit_log').all(),
    h.logs,
  ]);
  for (const secret of [a.code, a.nonce, ok.token]) assert.ok(!dump.includes(secret), 'secret leaked');
  assert.ok(dump.includes(sha256(a.nonce)));
  h.db.close();
});

test('a failed send is logged and the login page still says "sent"', async () => {
  const h = harness({ send: async () => ({ ok: false, error: 'http_500' }) });
  const a = await asked(h, '0500000001');
  assert.equal(a.ok, true);
  assert.ok(h.logs.some((l) => l.evt === 'dash.code_send_failed' && l.reason === 'http_500'));
  h.db.close();
});

test('createAuth refuses to be built without a team store or a code sender', () => {
  const db = openDb(':memory:');
  const team = createTeam(db);
  assert.throws(() => createAuth({ db, sendCode: async () => ({ ok: true }) }), /needs the team store/);
  for (const sendCode of [undefined, null, 'send', {}]) {
    assert.throws(() => createAuth({ db, team, sendCode }), { name: 'TypeError', message: /needs a sendCode function/ });
  }
  assert.doesNotThrow(() => createAuth({ db, team, sendCode: async () => ({ ok: true }) }));
  db.close();
});

test('helpers: code shape, message, constant-time compare, cookies', () => {
  assert.equal(generateCode(() => 42), '000042');
  assert.equal(codeMessage('123456'), 'Bona dashboard code: 123456 (valid 10 min)');
  assert.equal(isCodeMessage(codeMessage(generateCode())), true, 'every code message is recognised');
  assert.equal(isCodeMessage(`  ${codeMessage('000042')}\n`), true, 'spaces around it aside');
  for (const other of ['Your viewing code is 123456', `${codeMessage('123456')} thanks`, codeMessage('12345'), null, 123456]) {
    assert.equal(isCodeMessage(other), false, String(other));
  }
  assert.equal(hashEquals(sha256('a'), sha256('a')), true);
  assert.equal(hashEquals(sha256('a'), sha256('b')), false);
  assert.equal(hashEquals('ab', 'abcd'), false);
  assert.deepEqual(parseCookies('a=1; bona_dash=x%20y; bad'), { a: '1', bona_dash: 'x y' });
  const h = harness();
  const res = h.res();
  h.auth.setCookie(res, 'f'.repeat(32));
  h.auth.setTryCookie(res, 'e'.repeat(32));
  assert.match(res.cookies[0], new RegExp(`^${COOKIE_NAME}=f{32}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000$`));
  // The try cookie only ever goes back to /dashboard/login/{code,verify}.
  assert.match(res.cookies[1], new RegExp(`^${TRY_COOKIE_NAME}=e{32}; HttpOnly; Secure; SameSite=Lax; Path=/dashboard/login; Max-Age=600$`));
  const cleared = h.res();
  h.auth.clearTryCookie(cleared);
  assert.ok(cleared.cookies.some((c) => c.includes('Path=/dashboard/login;') && c.includes('Max-Age=0')));
  assert.ok(cleared.cookies.some((c) => c.includes('Path=/;') && c.includes('Max-Age=0')), 'a pre-deploy Path=/ try cookie is cleared too');
  h.db.close();
});

/* -------------------- security review fixes (Task 6 follow-up) -------------------- */

const settle = () => new Promise((r) => setImmediate(r));

test('member-only work starts after the answer: nothing audited or sent when requestCode resolves', async () => {
  const h = harness();
  const order = [];
  const record = h.audit.record;
  h.audit.record = (o) => { order.push('audit'); return record(o); };
  const p = h.auth.requestCode({ phone: '0500000001', ip: '1.1.1.1' }).then((out) => { order.push('answered'); return out; });
  order.push('sync-return');
  const out = await p;
  assert.equal(out.ok, true);
  assert.deepEqual(order, ['sync-return', 'answered'], 'no member work in the synchronous or microtask phase');
  assert.equal(h.audit.recent(5).length, 0);
  assert.equal(h.sent.length, 0);
  await settle(); await settle();
  assert.deepEqual(order, ['sync-return', 'answered', 'audit']);
  assert.equal(h.audit.recent(5)[0].action, 'code_request');
  assert.equal(h.sent.length, 1);
  await h.auth.flush();
  h.db.close();
});

test('one canonical phone key: non-canonical spellings are refused or share a bucket', async () => {
  for (const input of ['966593296933', '+966 59 329 6933', '0593296933', '593296933', '00966593296933', '0966593296933', '٠٥٩٣٢٩٦٩٣٣', '441234567890']) {
    const canon = canonicalPhone(input);
    assert.ok(canon, input);
    assert.equal(normalisePhone(canon), canon, `${input}: canonical form is a fixed point`);
    assert.ok(!canon.startsWith('0'), input);
  }
  assert.equal(canonicalPhone('0000966593296933'), null);
  assert.equal(canonicalPhone('00000593296933'), null);
  const h = harness();
  assert.deepEqual(await h.auth.requestCode({ phone: '0000966593296933', ip: '9.9.9.1' }), { ok: false, error: 'bad_phone' });
  assert.deepEqual(await h.auth.requestCode({ phone: '00000593296933', ip: '9.9.9.2' }), { ok: false, error: 'bad_phone' });
  // Every accepted spelling of the owner lands in the same per-phone bucket.
  for (const [i, phone] of ['966593296933', '00966593296933', '0593296933'].entries()) {
    assert.equal((await h.auth.requestCode({ phone, ip: `9.9.8.${i}` })).ok, true);
  }
  assert.deepEqual(await h.auth.requestCode({ phone: '+966593296933', ip: '9.9.7.1' }), { ok: false, error: 'rate_limited' });
  await h.auth.flush();
  h.db.close();
});

test('one live challenge per person: a newer code voids the older one', async () => {
  const h = harness();
  const a = await asked(h, '0500000001', '1.1.1.1');
  const b = await asked(h, '0500000001', '1.1.1.2');
  assert.deepEqual(h.auth.verify(a.code, null, { nonce: a.nonce }), { ok: false, error: 'used' });
  assert.equal(h.auth.verify(b.code, null, { nonce: b.nonce }).ok, true);
  // A stranger's request touches nobody's live challenge.
  const c = await asked(h, '0500000001', '1.1.1.3');
  await asked(h, '0511111111', '1.1.1.4');
  assert.equal(h.auth.verify(c.code, null, { nonce: c.nonce }).ok, true);
  h.db.close();
});

test('two codes then a wrong one on the first: a member, a stranger and a deactivated member answer alike', async () => {
  const h = harness({ random: () => 482913 });
  h.team.addUser({ name: 'Omar', phone: '0500000002', role: 'staff' });
  h.team.deactivateUser(h.team.getUserByPhone('966500000002').user_id);
  const answers = {};
  let n = 0;
  for (const [who, phone] of [['member', '0500000001'], ['stranger', '0511111111'], ['deactivated', '0500000002']]) {
    const first = await asked(h, phone, `9.0.0.${n += 1}`);
    const second = await asked(h, phone, `9.0.0.${n += 1}`);
    answers[who] = [
      h.auth.verify('000000', null, { nonce: first.nonce }),
      h.auth.verify('000000', null, { nonce: second.nonce }),
    ];
    if (who === 'member') {
      assert.ok(second.code, 'the member was sent a second code');
      assert.equal(h.auth.verify(second.code, null, { nonce: second.nonce }).ok, true, "the member's newest code still works");
    }
  }
  assert.deepEqual(answers.member, [{ ok: false, error: 'used' }, { ok: false, error: 'bad_code' }]);
  assert.deepEqual(answers.stranger, answers.member, 'a stranger reads exactly like a member');
  assert.deepEqual(answers.deactivated, answers.member, 'so does a deactivated member');
  // A request for one number never touches another number's live challenge.
  h.tick(60_000); // past the six-a-minute global cap
  const mine = await asked(h, '0500000001', '9.0.1.1');
  await asked(h, '0511111111', '9.0.1.2');
  assert.equal(h.auth.verify(mine.code, null, { nonce: mine.nonce }).ok, true);
  // Nothing phone-derived that could be brute-forced offline: the key is per process.
  for (const row of h.db.db.prepare('SELECT phone_key FROM auth_challenges').all()) {
    assert.match(row.phone_key, /^[0-9a-f]{64}$/);
    for (const d of ['966500000001', '966511111111', '966500000002']) assert.notEqual(row.phone_key, sha256(d));
  }
  h.db.close();
});

test('an over-budget decoy voids the older real code, exactly as a new real code would', async () => {
  const h = harness({ random: () => 482913 });
  let last = null;
  for (let i = 0; i < USER_CODES_PER_HOUR; i += 1) { last = await asked(h, '0500000001', `9.1.0.${i}`); assert.ok(last.msg); h.tick(4 * 60_000); }
  const over = await asked(h, '0500000001', '9.1.1.1');
  assert.equal(over.msg, null);
  assert.deepEqual(h.auth.verify('482913', null, { nonce: last.nonce }), { ok: false, error: 'used' });
  assert.deepEqual(h.auth.verify('482913', null, { nonce: over.nonce }), { ok: false, error: 'bad_code' });
  h.db.close();
});

test('a code in flight when its member is deactivated then answers like a decoy', async () => {
  const h = harness({ random: () => 482913 });
  const pending = await asked(h, '0500000001');
  const stranger = await asked(h, '0511111111', '9.2.0.1');
  h.team.deactivateUser(h.staff.user_id);
  assert.deepEqual(h.auth.verify('000000', null, { nonce: pending.nonce }), h.auth.verify('000000', null, { nonce: stranger.nonce }));
  assert.deepEqual(h.auth.verify(pending.code, null, { nonce: pending.nonce }), { ok: false, error: 'bad_code' }, 'the right code no longer opens anything');
  h.db.close();
});

test('per-person code budget: over five an hour the answer is a decoy', async () => {
  const h = harness({ random: () => 482913 });
  for (let i = 0; i < USER_CODES_PER_HOUR; i += 1) {
    assert.ok((await asked(h, '0500000001', `7.0.0.${i}`)).msg, `code ${i} sent`);
    h.tick(4 * 60_000);
  }
  const over = await asked(h, '0500000001', '7.0.1.1');
  assert.equal(over.ok, true);
  assert.match(over.nonce, /^[0-9a-f]{32}$/);
  assert.equal(over.msg, null, 'nothing sent over budget');
  assert.deepEqual(h.auth.verify('482913', null, { nonce: over.nonce }), { ok: false, error: 'bad_code' });
  h.db.close();
});

test('per-person code budget: the 11th code in a day is a decoy, and a restart keeps the count', async () => {
  const db = openDb(':memory:');
  const h = harness({ db, random: () => 482913 });
  for (let i = 0; i < USER_CODES_PER_DAY; i += 1) {
    assert.ok((await asked(h, '0500000001', `8.0.0.${i}`)).msg, `code ${i} sent`);
    h.tick(13 * 60_000);
  }
  const over = await asked(h, '0500000001', '8.0.1.1');
  assert.equal(over.msg, null, '11th in a day: no send');
  assert.deepEqual(h.auth.verify('482913', null, { nonce: over.nonce }), { ok: false, error: 'bad_code' });
  // A restart: a fresh createAuth on the same database (fresh in-memory limiters).
  const sent = [];
  const again = createAuth({
    db, team: h.team, audit: h.audit, cfg: {}, now: () => h.clock, random: () => 482913,
    sendCode: async (o) => { sent.push(o); return { ok: true }; },
  });
  const after = await again.requestCode({ phone: '0500000001', ip: '8.0.2.1' });
  await again.flush();
  assert.equal(after.ok, true);
  assert.equal(sent.length, 0, 'the budget survived the restart');
  // A day later the budget has refilled.
  h.tick(DAY_MS);
  const later = await again.requestCode({ phone: '0500000001', ip: '8.0.3.1' });
  await again.flush();
  assert.equal(sent.length, 1);
  assert.equal(again.verify('482913', null, { nonce: later.nonce }).ok, true);
  db.close();
});

test('expired challenges and sessions are pruned without a timer', async () => {
  const h = harness();
  const a = await asked(h, '0500000001', '6.0.0.1');
  const session = h.auth.verify(a.code, null, { nonce: a.nonce });
  assert.equal(session.ok, true);
  h.tick(31 * DAY_MS);
  await asked(h, '0511111111', '6.0.0.2');
  const n = (t) => h.db.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  assert.equal(n('auth_sessions'), 0, 'the expired session was pruned by a code request');
  assert.equal(n('auth_challenges'), 1, 'only the fresh challenge remains');
  // check() prunes too, at most once a minute, even for a token it has never seen.
  const b = await asked(h, '0500000001', '6.0.0.3');
  h.auth.verify(b.code, null, { nonce: b.nonce });
  h.tick(31 * DAY_MS);
  assert.equal(h.auth.check('a'.repeat(32)), null);
  assert.equal(n('auth_sessions'), 0, 'check() pruned the expired session');
  h.db.close();
});

test('send errors are logged by allowlisted label only', async () => {
  assert.equal(sendErrorLabel('http_500'), 'http_500');
  assert.equal(sendErrorLabel('sending_disabled'), 'sending_disabled');
  assert.equal(sendErrorLabel('966500000001@s.whatsapp.net refused'), 'other');
  assert.equal(sendErrorLabel(undefined), 'other');
  const h = harness({ send: async () => ({ ok: false, error: 'boom 966500000001' }) });
  await asked(h, '0500000001');
  assert.ok(h.logs.some((l) => l.evt === 'dash.code_send_failed' && l.reason === 'other'));
  const t = harness({ send: async () => { const e = new Error('966500000001'); e.code = '966500000001'; throw e; } });
  await asked(t, '0500000001');
  assert.ok(t.logs.some((l) => l.evt === 'dash.code_send_error' && l.error === 'other'));
  assert.ok(!JSON.stringify(t.logs).includes('966500000001'));
  h.db.close(); t.db.close();
});

test('IPv6 callers share an IP bucket per /64; IPv4-mapped addresses count as IPv4', async () => {
  assert.equal(ipBucket('1.2.3.4'), '1.2.3.4');
  assert.equal(ipBucket('::ffff:1.2.3.4'), '1.2.3.4');
  assert.equal(ipBucket('2001:db8:0:1::1'), '2001:db8:0:1::/64');
  assert.equal(ipBucket('2001:DB8:0:1:ffff:1:2:3'), '2001:db8:0:1::/64');
  assert.equal(ipBucket('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(ipBucket('fe80::1%eth0'), 'fe80:0:0:0::/64');
  assert.equal(ipBucket(undefined), 'unknown');
  const h = harness();
  for (let i = 0; i < 3; i += 1) assert.equal((await h.auth.requestCode({ phone: `05444444${10 + i}`, ip: `2001:db8:0:1::${i + 1}` })).ok, true);
  assert.deepEqual(await h.auth.requestCode({ phone: '0544444420', ip: '2001:db8:0:1:ab::9' }), { ok: false, error: 'rate_limited' });
  assert.equal((await h.auth.requestCode({ phone: '0544444421', ip: '2001:db8:0:2::1' })).ok, true);
  h.tick(60_000);
  for (let i = 0; i < 3; i += 1) assert.equal((await h.auth.requestCode({ phone: `05555555${10 + i}`, ip: '5.6.7.8' })).ok, true);
  h.tick(60_000);
  assert.deepEqual(await h.auth.requestCode({ phone: '0555555520', ip: '::ffff:5.6.7.8' }), { ok: false, error: 'rate_limited' });
  h.db.close();
});

/* ---------------- T08 (PR-A3, DESIGN §3.3): where a login may return to ---------------- */

test('T08-1 next= is honoured only for a lead page or an inbox chat by id; every other value is no return-to at all', () => {
  assert.equal(String(LOGIN_NEXT_RE), String(/^\/dashboard\/(leads|inbox)\/[A-Za-z0-9-]{1,80}$/), 'the one shape DESIGN §3.3 names');
  for (const ok of [
    '/dashboard/leads/LEAD-20260908-aaaa0001', '/dashboard/inbox/LEAD-20260908-aaaa0001', `/dashboard/leads/${'a'.repeat(80)}`, '/dashboard/inbox/x',
  ]) assert.equal(loginNext(ok), ok, ok);
  // PLAN T08 test 1, verbatim, then the near misses around them.
  for (const bad of [
    '//evil.example', '/dashboard//x', '/dashboard/leads/../../v1', 'https://evil.example', '%2F%2Fevil', `/dashboard/leads/${'a'.repeat(81)}`,
    '%2Fdashboard%2Fleads%2FLEAD-1', '/dashboard/leads/LEAD%2F..', '/dashboard', '/dashboard/', '/dashboard/leads', '/dashboard/leads/',
    '/dashboard/team/x', '/dashboard/leads/a_b', '/dashboard/leads/a?b=1', '/dashboard/leads/a#b', '/dashboard/leads/a/b',
    ' /dashboard/leads/a', '/dashboard/leads/a ', '/dashboard/leads/a\n', '\\dashboard\\leads\\a', '/Dashboard/leads/a',
    '/v1/admin/leads/a', 'javascript:alert(1)', '/dashboard/leads/ا', '', null, undefined, 42, ['/dashboard/leads/a'], { toString: () => '/dashboard/leads/a' },
  ]) assert.equal(loginNext(bad), null, JSON.stringify(String(bad)));
});

/* ---------------- Part B (2026-12-13 spec §2): the tap-to-sign-in link ---------------- */

const LINK_BASE = 'https://api.example.test/dashboard/login/link/';
const linkOf = (text) => /\/dashboard\/login\/link\/([A-Za-z0-9_-]{43})$/.exec(text ?? '')?.[1] ?? null;
const rowOf = (h, nonce) => ({ ...h.db.db.prepare('SELECT * FROM auth_challenges WHERE nonce_hash = ?').get(sha256(nonce)) });
const sessions = (h) => h.db.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n;
const wrongPick = (n) => (n === 99 ? 98 : n + 1);
/** Everything a secret could leak into: every row of the login tables, the audit log and every log line. */
const leakDump = (h) => JSON.stringify([
  h.db.db.prepare('SELECT * FROM auth_challenges').all(),
  h.db.db.prepare('SELECT * FROM auth_sessions').all(),
  h.db.db.prepare('SELECT * FROM audit_log').all(),
  h.logs,
]);

test('B2-1 a member\'s code message carries the link; isCodeMessage knows the old text and the new', async () => {
  const h = harness({ linkBase: LINK_BASE });
  const s = await asked(h, '0500000001');
  const token = linkOf(s.msg.text);
  assert.match(token ?? '', /^[A-Za-z0-9_-]{43}$/, '32 random bytes, base64url');
  assert.equal(s.msg.text, codeMessage(s.code, `${LINK_BASE}${token}`));
  assert.equal(s.msg.text, `Bona dashboard code: ${s.code} (valid 10 min)\nOr tap to sign in: ${LINK_BASE}${token}`);
  assert.equal(isCodeMessage(s.msg.text), true);
  assert.equal(isCodeMessage(`  ${s.msg.text}\n`), true, 'spaces around it aside');
  assert.equal(isCodeMessage(codeMessage('123456')), true, 'the old one-line text still');
  for (const other of [
    'hello', `${s.msg.text} thanks`, `${s.msg.text}x`,
    codeMessage('123456', 'https://x.test/dashboard/login/link/short'),
    codeMessage('123456', `http://x.test/dashboard/login/link/${token}`),
    'Bona dashboard code: 123456 (valid 10 min)\nOr tap to sign in: ',
    `Bona dashboard code: 12345 (valid 10 min)\nOr tap to sign in: ${LINK_BASE}${token}`,
  ]) assert.equal(isCodeMessage(other), false, JSON.stringify(other));
  // Without a link base (tools, older wiring) the message is the old one line and no link is stored.
  const plain = harness();
  const p = await asked(plain, '0500000001');
  assert.equal(p.msg.text, codeMessage(p.code));
  assert.equal(rowOf(plain, p.nonce).link_hash, null);
  h.db.close(); plain.db.close();
});

test('B2-1 a link base that would not make a recognisable code message is refused when the auth is built', () => {
  const db = openDb(':memory:');
  const team = createTeam(db);
  for (const linkBase of ['http://api.example.test/dashboard/login/link/', 'https://api.example.test/dashboard/login/', 'https://api.example.test/dashboard/login/link',
    'https://a b/dashboard/login/link/', 'https:///dashboard/login/link/', 42, {}]) {
    assert.throws(() => createAuth({ db, team, sendCode: async () => ({ ok: true }), cfg: { linkBase } }), { name: 'TypeError', message: /linkBase/ }, String(linkBase));
  }
  assert.doesNotThrow(() => createAuth({ db, team, sendCode: async () => ({ ok: true }), cfg: { linkBase: LINK_BASE } }));
  db.close();
});

test('B2-2 only the link\'s hash is stored, a decoy has none, and every challenge, decoys too, has a 2-digit match number', async () => {
  const h = harness({ linkBase: LINK_BASE });
  const s = await asked(h, '0500000001');
  const token = linkOf(s.msg.text);
  const real = rowOf(h, s.nonce);
  assert.equal(real.link_hash, sha256(token));
  assert.ok(Number.isInteger(real.match_n) && real.match_n >= 10 && real.match_n <= 99, String(real.match_n));
  assert.equal(real.approved_at, null);
  const d = await asked(h, '0511111111', '1.1.1.2');
  assert.equal(d.msg, null);
  const decoy = rowOf(h, d.nonce);
  assert.equal(decoy.link_hash, null);
  assert.ok(Number.isInteger(decoy.match_n) && decoy.match_n >= 10 && decoy.match_n <= 99, String(decoy.match_n));
  assert.equal(decoy.approved_at, null);
  assert.ok(!leakDump(h).includes(token), 'the token is never stored, audited or logged');
  // Match numbers are drawn, not fixed: over many challenges more than one value turns up.
  const seen = new Set();
  for (let i = 0; i < 40; i += 1) { h.tick(60_000); seen.add(rowOf(h, (await asked(h, `05333333${10 + i}`, `1.2.${i}.1`)).nonce).match_n); }
  assert.ok(seen.size > 5, `${seen.size} distinct numbers`);
  h.db.close();
});

test('B2-3 matchNumber: the number while the challenge is live, a member\'s and a stranger\'s alike; null otherwise', async () => {
  const h = harness({ linkBase: LINK_BASE });
  const s = await asked(h, '0500000001');
  const d = await asked(h, '0511111111', '1.1.1.2');
  assert.equal(h.auth.matchNumber(s.nonce), rowOf(h, s.nonce).match_n);
  assert.equal(h.auth.matchNumber(d.nonce), rowOf(h, d.nonce).match_n);
  for (const bad of [null, undefined, '', 'x', 'f'.repeat(32), 'F'.repeat(32), 42, {}]) assert.equal(h.auth.matchNumber(bad), null, String(bad));
  assert.equal(h.auth.verify(s.code, null, { nonce: s.nonce }).ok, true);
  assert.equal(h.auth.matchNumber(s.nonce), null, 'used');
  h.tick(CODE_TTL_MS + 1);
  assert.equal(h.auth.matchNumber(d.nonce), null, 'expired');
  h.db.close();
});

test('B2-4 linkState: live for a fresh real link; gone for an unknown, used, voided, expired or deactivated member\'s one', async () => {
  const h = harness({ linkBase: LINK_BASE });
  const s = await asked(h, '0500000001');
  const token = linkOf(s.msg.text);
  assert.equal(h.auth.linkState(token), 'live');
  for (const bad of ['A'.repeat(43), token.slice(1), `${token}A`, `${token.slice(0, 42)}!`, '', null, undefined, 42, [token]]) {
    assert.equal(h.auth.linkState(bad), 'gone', String(bad));
  }
  assert.equal(h.auth.verify(s.code, null, { nonce: s.nonce }).ok, true);
  assert.equal(h.auth.linkState(token), 'gone', 'used by the code');
  const older = await asked(h, '0500000001', '1.1.1.2');
  const newer = await asked(h, '0500000001', '1.1.1.3');
  assert.equal(h.auth.linkState(linkOf(older.msg.text)), 'gone', 'voided by a newer code for the same number');
  assert.equal(h.auth.linkState(linkOf(newer.msg.text)), 'live');
  h.tick(CODE_TTL_MS + 1);
  assert.equal(h.auth.linkState(linkOf(newer.msg.text)), 'gone', 'expired');
  const owner = await asked(h, '0593296933', '1.1.1.4');
  h.team.addUser({ name: 'Omar', phone: '0500000002', role: 'owner' });
  assert.equal(h.auth.linkState(linkOf(owner.msg.text)), 'live');
  h.team.deactivateUser(h.owner.user_id);
  assert.equal(h.auth.linkState(linkOf(owner.msg.text)), 'gone', 'deactivated');
  h.db.close();
});

test('B2-5 linkSignIn from the browser that asked: a session, the row used, the code spent; a second tap is gone', async () => {
  const h = harness({ linkBase: LINK_BASE });
  const s = await asked(h, '0500000001');
  const token = linkOf(s.msg.text);
  const out = h.auth.linkSignIn(token, { nonce: s.nonce, ua: 'UA' });
  assert.equal(out.ok, true);
  assert.match(out.token, /^[0-9a-f]{32}$/);
  assert.equal(out.expires, NOW + 30 * DAY_MS);
  assert.equal(out.user.user_id, h.staff.user_id);
  assert.equal(h.auth.check(out.token).user_id, h.staff.user_id);
  assert.equal(rowOf(h, s.nonce).used, 1);
  assert.equal(h.team.getUser(h.staff.user_id).last_login, NOW);
  assert.deepEqual(h.auth.verify(s.code, null, { nonce: s.nonce }), { ok: false, error: 'used' }, 'one challenge: the link spent the code');
  assert.deepEqual(h.auth.linkSignIn(token, { nonce: s.nonce }), { ok: false, error: 'gone' });
  assert.deepEqual(h.auth.collect(s.nonce), { state: 'expired' });
  const rows = h.audit.recent(10).map((r) => [r.action, r.user_id, r.target, r.meta]);
  assert.deepEqual(rows.slice(0, 2), [['login', h.staff.user_id, null, { via: 'link' }], ['link_signin', h.staff.user_id, null, null]]);
  assert.ok(h.logs.some((l) => l.evt === 'dash.login' && l.via === 'link'));
  for (const secret of [token, s.nonce, out.token, s.code]) assert.ok(!leakDump(h).includes(secret), 'secret leaked');
  h.db.close();
});

test('B2-6 linkSignIn from any other browser: three distinct 2-digit choices with the right one, no session, nothing changed', async () => {
  const h = harness({ linkBase: LINK_BASE });
  const s = await asked(h, '0500000001');
  const other = await asked(h, '0511111111', '1.1.1.2');
  const token = linkOf(s.msg.text);
  const before = rowOf(h, s.nonce);
  let first = null;
  for (const nonce of [undefined, null, '', 'f'.repeat(32), other.nonce, ...Array(10).fill(null)]) {
    const out = h.auth.linkSignIn(token, { nonce, ua: 'UA' });
    assert.deepEqual(Object.keys(out).sort(), ['choices', 'error', 'ok']);
    assert.equal(out.ok, false);
    assert.equal(out.error, 'other_browser');
    assert.equal(out.choices.length, 3);
    assert.equal(new Set(out.choices).size, 3, 'three distinct numbers');
    for (const n of out.choices) assert.ok(Number.isInteger(n) && n >= 10 && n <= 99, String(n));
    assert.ok(out.choices.includes(before.match_n), 'the right one is there');
    // The same three, in the same order, every time: were the other two drawn afresh, reloading
    // the page would show the right one as the number that never changes.
    first ??= out.choices;
    assert.deepEqual(out.choices, first, 'stable for the challenge');
  }
  assert.deepEqual(rowOf(h, s.nonce), before, 'the row is unchanged');
  assert.equal(sessions(h), 0, 'no session for anyone');
  assert.equal(h.auth.verify(s.code, null, { nonce: s.nonce }).ok, true, 'the code still works where it was asked for');
  // Across challenges the other two numbers and the right one's place vary.
  const places = new Set();
  const others = new Set();
  for (let i = 0; i < 12; i += 1) {
    h.tick(60_000);
    h.team.addUser({ name: `Member ${i}`, phone: `05400000${10 + i}`, role: 'staff' });
    const t = await asked(h, `05400000${10 + i}`, `1.4.0.${i}`);
    const { choices } = h.auth.linkSignIn(linkOf(t.msg.text), {});
    const n = rowOf(h, t.nonce).match_n;
    places.add(choices.indexOf(n));
    for (const c of choices) if (c !== n) others.add(c);
  }
  assert.ok(places.size > 1, 'the right number does not always sit in the same place');
  assert.ok(others.size > 4, 'the other numbers are not fixed');
  h.db.close();
});

test('B2-7 linkApprove: the right pick approves without a session; a wrong one burns the challenge; a gone link is gone', async () => {
  const h = harness({ linkBase: LINK_BASE });
  const s = await asked(h, '0500000001');
  const token = linkOf(s.msg.text);
  const n = rowOf(h, s.nonce).match_n;
  h.tick(1000);
  const ok = h.auth.linkApprove(token, String(n));
  assert.deepEqual(ok, { ok: true }, 'nothing for the approving browser: no token, no session');
  const row = rowOf(h, s.nonce);
  assert.equal(row.approved_at, NOW + 1000);
  assert.equal(row.used, 0, 'approved is not used: the asking browser still has to collect it');
  assert.equal(sessions(h), 0);
  assert.deepEqual(h.audit.recent(1).map((r) => [r.action, r.user_id, r.meta]), [['link_approve', h.staff.user_id, null]]);
  assert.deepEqual(h.auth.linkApprove(token, n), { ok: true }, 'a number from JSON is the same pick');

  // A wrong pick, or anything that is not exactly the number, burns it.
  const badPicks = [
    (m) => wrongPick(m), (m) => String(wrongPick(m)), (m) => `${m}x`, (m) => ` ${m}`, (m) => `0${m}`, (m) => m + 0.5,
    () => '', () => null, () => undefined, (m) => [m], (m) => ({ m }),
  ];
  for (const [i, bad] of badPicks.entries()) {
    h.tick(60_000);
    h.team.addUser({ name: `Member ${i}`, phone: `05400000${10 + i}`, role: 'staff' });
    const t = await asked(h, `05400000${10 + i}`, `1.3.0.${i}`);
    const tok = linkOf(t.msg.text);
    const pick = bad(rowOf(h, t.nonce).match_n);
    assert.deepEqual(h.auth.linkApprove(tok, pick), { ok: false, error: 'mismatch' }, JSON.stringify(pick));
    assert.equal(rowOf(h, t.nonce).used, 1, `${JSON.stringify(pick)}: burned`);
    assert.equal(rowOf(h, t.nonce).approved_at, null);
    assert.equal(h.auth.linkState(tok), 'gone');
    assert.deepEqual(h.auth.collect(t.nonce), { state: 'expired' });
    assert.deepEqual(h.auth.verify(t.code, null, { nonce: t.nonce }), { ok: false, error: 'used' }, 'nor does the code work any more');
  }
  assert.ok(h.logs.some((l) => l.evt === 'dash.link_mismatch'));
  assert.deepEqual(h.auth.linkApprove('A'.repeat(43), n), { ok: false, error: 'gone' });
  h.tick(CODE_TTL_MS + 1);
  assert.deepEqual(h.auth.linkApprove(token, n), { ok: false, error: 'gone' }, 'expired');
  for (const secret of [token]) assert.ok(!leakDump(h).includes(secret), 'secret leaked');
  h.db.close();
});

test('B2-8 collect: waiting until approved, then one session for the browser that asked; a decoy waits exactly like an unapproved real one', async () => {
  const h = harness({ linkBase: LINK_BASE });
  const s = await asked(h, '0500000001');
  const d = await asked(h, '0511111111', '1.1.1.2');
  const token = linkOf(s.msg.text);
  assert.deepEqual(h.auth.collect(s.nonce, 'UA'), { state: 'waiting' });
  assert.deepEqual(h.auth.collect(d.nonce, 'UA'), { state: 'waiting' });
  for (const bad of [null, undefined, '', 'x', 'f'.repeat(32), 42]) assert.deepEqual(h.auth.collect(bad), { state: 'expired' }, String(bad));
  h.tick(2000);
  assert.deepEqual(h.auth.linkApprove(token, rowOf(h, s.nonce).match_n), { ok: true });
  assert.equal(sessions(h), 0);
  h.tick(2000);
  const inside = h.auth.collect(s.nonce, 'UA');
  assert.equal(inside.state, 'in');
  assert.match(inside.token, /^[0-9a-f]{32}$/);
  assert.equal(inside.expires, NOW + 4000 + 30 * DAY_MS);
  assert.equal(inside.user.user_id, h.staff.user_id);
  assert.equal(h.auth.check(inside.token).user_id, h.staff.user_id);
  assert.equal(rowOf(h, s.nonce).used, 1);
  assert.deepEqual(h.audit.recent(1).map((r) => [r.action, r.user_id, r.meta]), [['login', h.staff.user_id, { via: 'link' }]]);
  assert.deepEqual(h.auth.collect(s.nonce, 'UA'), { state: 'expired' }, 'once');
  assert.deepEqual(h.auth.verify(s.code, null, { nonce: s.nonce }), { ok: false, error: 'used' });
  // The decoy still waits, then expires when a real one would.
  assert.deepEqual(h.auth.collect(d.nonce), { state: 'waiting' });
  const r = await asked(h, '0500000001', '1.1.1.3');
  h.tick(CODE_TTL_MS - 4000);
  assert.deepEqual([h.auth.collect(d.nonce), h.auth.collect(r.nonce)], [{ state: 'waiting' }, { state: 'waiting' }], 'both at the decoy\'s last moment');
  h.tick(1);
  assert.deepEqual([h.auth.collect(d.nonce), h.auth.collect(r.nonce)], [{ state: 'expired' }, { state: 'waiting' }]);
  h.tick(4000);
  assert.deepEqual(h.auth.collect(r.nonce), { state: 'expired' }, 'and the real one at its own expiry');
  assert.equal(sessions(h), 1);
  for (const secret of [token, s.nonce, inside.token]) assert.ok(!leakDump(h).includes(secret), 'secret leaked');
  h.db.close();
});

test('B2-9 one challenge, whoever finishes first: a code typed after the approval wins, and the collect then finds it used', async () => {
  const h = harness({ linkBase: LINK_BASE });
  const s = await asked(h, '0500000001');
  const token = linkOf(s.msg.text);
  assert.deepEqual(h.auth.linkApprove(token, rowOf(h, s.nonce).match_n), { ok: true });
  assert.equal(h.auth.verify(s.code, 'UA', { nonce: s.nonce }).ok, true, 'the code still works after an approval');
  assert.deepEqual(h.auth.collect(s.nonce), { state: 'expired' });
  assert.deepEqual(h.auth.linkSignIn(token, { nonce: s.nonce }), { ok: false, error: 'gone' });
  assert.deepEqual(h.auth.linkApprove(token, rowOf(h, s.nonce).match_n), { ok: false, error: 'gone' });
  assert.equal(sessions(h), 1);
  // And the other way round: a link sign-in first, the code after it is used.
  const t = await asked(h, '0500000001', '1.1.1.2');
  assert.equal(h.auth.linkSignIn(linkOf(t.msg.text), { nonce: t.nonce }).ok, true);
  assert.deepEqual(h.auth.verify(t.code, null, { nonce: t.nonce }), { ok: false, error: 'used' });
  h.db.close();
});

test('B2-10 a member deactivated after the approval gets no session: the challenge waits like a decoy, then expires', async () => {
  const h = harness({ linkBase: LINK_BASE });
  const s = await asked(h, '0500000001');
  assert.deepEqual(h.auth.linkApprove(linkOf(s.msg.text), rowOf(h, s.nonce).match_n), { ok: true });
  h.team.deactivateUser(h.staff.user_id);
  assert.deepEqual(h.auth.collect(s.nonce), { state: 'waiting' });
  h.tick(CODE_TTL_MS + 1);
  assert.deepEqual(h.auth.collect(s.nonce), { state: 'expired' });
  assert.equal(sessions(h), 0);
  h.db.close();
});

test('B2 the code verify still opens its session through the one session helper: audit login via code', async () => {
  const h = harness({ linkBase: LINK_BASE });
  const s = await asked(h, '0500000001');
  assert.equal(h.auth.verify(s.code, 'UA', { nonce: s.nonce }).ok, true);
  assert.deepEqual(h.audit.recent(1).map((r) => [r.action, r.user_id, r.meta]), [['login', h.staff.user_id, { via: 'code' }]]);
  assert.ok(h.logs.some((l) => l.evt === 'dash.login' && l.via === 'code'));
  h.db.close();
});

test('C4 sessionFor: a passkey sign-in opens its session through the one session helper, for an active member only', () => {
  const h = harness();
  const out = h.auth.sessionFor(h.staff.user_id, 'UA-pk', 'passkey');
  assert.equal(out.ok, true);
  assert.match(out.token, /^[0-9a-f]{32}$/);
  assert.equal(out.expires, NOW + 30 * DAY_MS, 'thirty days, as a code login');
  assert.equal(out.user.user_id, h.staff.user_id);
  assert.equal(h.auth.check(out.token).user_id, h.staff.user_id);
  assert.equal(h.team.getUser(h.staff.user_id).last_login, NOW, 'touchLogin');
  const row = h.db.db.prepare('SELECT ua, user_id FROM auth_sessions WHERE token_hash = ?').get(sha256(out.token));
  assert.deepEqual({ ...row }, { ua: 'UA-pk', user_id: h.staff.user_id });
  const login = h.audit.recent(5).find((r) => r.action === 'login');
  assert.deepEqual([login.user_id, login.meta], [h.staff.user_id, { via: 'passkey' }]);
  assert.deepEqual(h.logs.find((l) => l.evt === 'dash.login'), { evt: 'dash.login', days: 30, role: 'staff', via: 'passkey' });

  const sessions = () => h.db.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n;
  const before = sessions();
  h.team.deactivateUser(h.staff.user_id);
  assert.deepEqual(h.auth.sessionFor(h.staff.user_id, null, 'passkey'), { ok: false, error: 'no_user' }, 'a deactivated member gets none');
  assert.deepEqual(h.auth.sessionFor('USR-nobody', null, 'passkey'), { ok: false, error: 'no_user' });
  assert.equal(sessions(), before - 1, 'only the deactivation removed one');
  assert.throws(() => h.auth.sessionFor(h.owner.user_id, null, 'magic'), TypeError, 'only a known way in');
  assert.throws(() => h.auth.sessionFor(h.owner.user_id, null), TypeError);
  h.db.close();
});

/* ---------------- easy staff sign-in (2026-12-13 easy-staff-sign-in design §6) ---------------- */

const DEVICE = { hash: 'e'.repeat(64), label: 'Chrome on Windows' };
const sessionRow = (h, token) => ({ ...h.db.db.prepare('SELECT method, device_hash, device_label, last_used, sid FROM auth_sessions WHERE token_hash = ?').get(sha256(token)) });

test('S6-1 every way in stores how and on which device: code, link, collect, and the ways checked outside (passkey, qr, google, zoho, microsoft)', async () => {
  const h = harness({ linkBase: LINK_BASE });
  const s = await asked(h, '0500000001');
  const byCode = h.auth.verify(s.code, 'UA', { nonce: s.nonce, device: DEVICE });
  assert.equal(byCode.ok, true);
  assert.deepEqual(Object.values(sessionRow(h, byCode.token)).slice(0, 4), ['code', DEVICE.hash, DEVICE.label, NOW]);
  const l = await asked(h, '0500000001', '1.1.1.2');
  const byLink = h.auth.linkSignIn(linkOf(l.msg.text), { nonce: l.nonce, ua: 'UA', device: DEVICE });
  assert.equal(sessionRow(h, byLink.token).method, 'link');
  const w = await asked(h, '0500000001', '1.1.1.3');
  h.auth.linkApprove(linkOf(w.msg.text), rowOf(h, w.nonce).match_n);
  const byWait = h.auth.collect(w.nonce, 'UA', { device: DEVICE });
  assert.equal(byWait.state, 'in');
  assert.deepEqual([sessionRow(h, byWait.token).method, sessionRow(h, byWait.token).device_label], ['link', DEVICE.label]);
  for (const via of ['passkey', 'qr', 'google', 'zoho', 'microsoft']) {
    const out = h.auth.sessionFor(h.staff.user_id, 'UA', via, { device: DEVICE });
    assert.equal(out.ok, true, via);
    assert.equal(sessionRow(h, out.token).method, via);
    assert.deepEqual(h.audit.recent(1).map((r) => r.meta), [{ via }]);
  }
  // Code and link are proven in auth.mjs itself: no caller may name them.
  for (const via of ['code', 'link', 'app', 'password']) assert.throws(() => h.auth.sessionFor(h.staff.user_id, 'UA', via), TypeError, via);
  // Without a device the session still opens (an old caller): device unknown.
  const bare = h.auth.sessionFor(h.staff.user_id, 'UA', 'qr');
  assert.deepEqual([sessionRow(h, bare.token).device_hash, sessionRow(h, bare.token).device_label], [null, null]);
  h.db.close();
});

test('S6-2 check() moves last_used at most once in five minutes, and a session still lasts thirty days', async () => {
  const h = harness();
  const out = h.auth.sessionFor(h.staff.user_id, 'UA', 'passkey');
  assert.equal(out.expires, NOW + 30 * DAY_MS);
  h.tick(60_000);
  assert.equal(h.auth.check(out.token).user_id, h.staff.user_id);
  assert.equal(sessionRow(h, out.token).last_used, NOW, 'a minute later: not written');
  h.tick(5 * 60_000);
  h.auth.check(out.token);
  assert.equal(sessionRow(h, out.token).last_used, NOW + 6 * 60_000, 'past five minutes: written');
  h.db.close();
});

test('S9-1 challengeUser: the member behind a try nonce for the history (a decoy has none); it reads only', async () => {
  const h = harness();
  const s = await asked(h, '0500000001');
  const d = await asked(h, '0511111111', '1.1.1.2');
  assert.equal(h.auth.challengeUser(s.nonce), h.staff.user_id);
  assert.equal(h.auth.challengeUser(d.nonce), null);
  for (const bad of [null, '', 'x', 'f'.repeat(32)]) assert.equal(h.auth.challengeUser(bad), null);
  assert.equal(rowOf(h, s.nonce).attempts, 0, 'nothing spent');
  h.db.close();
});

test('S4-0 the audit log knows the sign-in actions of the easy-sign-in design', () => {
  for (const a of ['identity_link', 'identity_remove', 'oauth_unknown', 'qr_approve', 'alert_signout', 'session_signout', 'signin_emails']) {
    assert.ok(AUDIT_ACTIONS.includes(a), a);
  }
});
