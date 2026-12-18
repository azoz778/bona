// Outgoing calls from Bona's SIM (2026-12-18 Call button design, SPEC.md 3 D3 + 4.1): the number rule and the
// dial ticket. Fake numbers only (this repo is public).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DIAL_RE, DIAL_E164_RE, DIAL_LIMITS, TICKET_LIFE_S, LABEL_MAX, dialNumber, dialLabel, mintDialTicket, dialUrl, last4 } from '../lib/dial.mjs';

const KEY = 'k'.repeat(32);

test('dialNumber: Saudi mobiles and 011-017 landlines (stored digits) get a plus; everything else is null', () => {
  assert.equal(dialNumber('966500000001'), '+966500000001');
  assert.equal(dialNumber('966112345678'), '+966112345678');
  assert.equal(dialNumber('966172345678'), '+966172345678');
  // A landline stored in the domestic form (normalisePhone keeps it as typed): review r1, Codex C3.
  assert.equal(dialNumber('0110000001'), '+966110000001');
  assert.equal(dialNumber('0170000001'), '+966170000001');
  for (const bad of ['0100000001', '0180000001', '011000000', '01100000011', '0500000001', '00110000001']) {
    assert.equal(dialNumber(bad), null, JSON.stringify(bad));
  }
  for (const bad of ['966812345678', '96650000000', '9665000000011', '966800123456', '9669200123', '447700900123',
    '0500000001', '966102345678', '966182345678', '', null, undefined, '+966500000001', ' 966500000001',
    '966500000001\n', 966500000001, '٩٦٦٥٠٠٠٠٠٠٠١']) {
    assert.equal(dialNumber(bad), null, JSON.stringify(bad));
  }
  assert.ok(DIAL_RE.test('966500000001'));
  assert.ok(!DIAL_RE.test('+966500000001'));
});

test('mintDialTicket: dial1.<body>.<sig>, the body has exactly the contract fields, e = now + 120', () => {
  const now = 1766000000;
  const t = mintDialTicket({ number: '+966500000001', leadId: 'LEAD-1', label: 'Name', userId: 'USR-1', key: KEY, now });
  assert.match(t, /^dial1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  const [, body, sig] = t.split('.');
  const obj = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  assert.deepEqual(Object.keys(obj), ['v', 'n', 'l', 'nm', 'u', 'e', 'j']);
  assert.equal(obj.v, 1);
  assert.equal(obj.n, '+966500000001');
  assert.equal(obj.l, 'LEAD-1');
  assert.equal(obj.nm, 'Name');
  assert.equal(obj.u, 'USR-1');
  assert.equal(obj.e, now + TICKET_LIFE_S);
  assert.equal(TICKET_LIFE_S, 120);
  assert.match(obj.j, /^[0-9a-f]{32}$/);
  const expect = crypto.createHmac('sha256', KEY).update(`dial1\n${body}`).digest('base64url');
  assert.equal(sig, expect);
  assert.ok(t.length <= 1024);
});

test('mintDialTicket: every ticket has its own nonce', () => {
  const a = mintDialTicket({ number: '+966500000001', userId: 'USR-1', key: KEY });
  const b = mintDialTicket({ number: '+966500000001', userId: 'USR-1', key: KEY });
  const j = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString('utf8')).j;
  assert.notEqual(j(a), j(b));
});

test('mintDialTicket: reproduces the cross-language fixture byte for byte (Part A verifies the same string)', () => {
  const t = mintDialTicket({ number: '+966500000001', leadId: 'L-1', label: 'Test', userId: 'U-1', key: KEY,
    now: 1766000000, nonce: '0'.repeat(32) });
  assert.equal(t, 'dial1.eyJ2IjoxLCJuIjoiKzk2NjUwMDAwMDAwMSIsImwiOiJMLTEiLCJubSI6IlRlc3QiLCJ1IjoiVS0xIiwiZSI6MTc2NjAwMDEyMCwiaiI6IjAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwIn0.SI_NiD9rYad7XxfPZhawDjn4fJrQHKIi161FxxcN3bs');
});

test('mintDialTicket: refuses a short or missing key, a number outside the rule, a bad nonce, a missing user', () => {
  const ok = { number: '+966500000001', userId: 'USR-1', key: KEY };
  assert.throws(() => mintDialTicket({ ...ok, key: 'k'.repeat(31) }));
  assert.throws(() => mintDialTicket({ ...ok, key: null }));
  assert.throws(() => mintDialTicket({ ...ok, key: undefined }));
  for (const number of ['966500000001', '+966800123456', '+447700900123', '', null]) {
    assert.throws(() => mintDialTicket({ ...ok, number }), String(number));
  }
  assert.throws(() => mintDialTicket({ ...ok, nonce: 'xyz' }));
  assert.throws(() => mintDialTicket({ ...ok, userId: '' }));
  assert.throws(() => mintDialTicket({ ...ok, userId: undefined }));
});

test('dialLabel: control and bidi-control characters go, spaces collapse, cut to 40 code points, Arabic kept', () => {
  assert.equal(LABEL_MAX, 40);
  assert.equal(dialLabel('A\u0000B\u001fC\u007fD\u0085E'), 'ABCDE');
  assert.equal(dialLabel('‪A‫‬‭‮B⁦⁧⁨⁩C'), 'ABC');
  assert.equal(dialLabel('‎A‏؜B'), 'AB');
  assert.equal(dialLabel('  Abu   Fahd \n\t Test  '), 'Abu Fahd Test');
  assert.equal(dialLabel('x'.repeat(41)), 'x'.repeat(40));
  assert.equal(dialLabel('😀'.repeat(41)), '😀'.repeat(40));
  assert.equal(dialLabel('محمد عبدالله'), 'محمد عبدالله');
  assert.equal(dialLabel('ع'.repeat(50)), 'ع'.repeat(40));
  assert.equal(dialLabel(null), '');
  assert.equal(dialLabel(undefined), '');
  assert.equal(dialLabel('\ud800x'), '�x');
});

test('dialUrl: the ticket rides in the fragment, never in the query', () => {
  assert.equal(dialUrl('https://call.bona-real-estate.com', 'dial1.a.b'), 'https://call.bona-real-estate.com/#call=dial1.a.b');
});

test('last4: only the last 4 digits ever leave for a log or an audit row', () => {
  assert.equal(last4('+966500000001'), '0001');
  assert.equal(last4('966500000042'), '0042');
  assert.equal(last4('12'), '');
  assert.equal(last4(null), '');
});

test('the "+" rule matches the stored rule, and the limits are the design\'s (3 per 5 min per owner, 20 per hour)', () => {
  for (const d of ['966500000001', '966112345678', '966812345678', '966800123456']) {
    assert.equal(DIAL_E164_RE.test(`+${d}`), DIAL_RE.test(d), d);
  }
  assert.deepEqual(DIAL_LIMITS, { perUser: { capacity: 3, perMs: 300_000 }, total: { capacity: 20, perMs: 3_600_000 } });
});
