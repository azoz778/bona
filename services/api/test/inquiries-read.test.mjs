/**
 * GET /v1/inquiries: the read-only list of new inquiries for the owner's own Claude Duet (owner decision E2,
 * 14 Dec 2026). Signed like the PC's call upload (X-Bona-Timestamp + X-Bona-Signature, its own secret), off without
 * BONA_INQUIRY_READ_SECRET, served only while the owner's account is active. Every number, name and text here is
 * made up (this repo is public).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb } from '../lib/db.mjs';
import { createTeam } from '../lib/team.mjs';
import { signUpload } from '../lib/calls.mjs';
import { createInquiriesRead } from '../lib/inquiries-read.mjs';
import { redacted } from '../lib/config.mjs';

const SECRET = 'r'.repeat(40);
const OWNER_PHONE = '966500000009';
const NOW = Date.parse('2026-12-14T16:00:00Z');
const min = (m) => NOW - m * 60_000;

function seed(store) {
  const db = store.db;
  const lead = db.prepare(`INSERT INTO leads (lead_id, created, updated, phone_e164, wa_lid, name, channel, stage, handler_user_id, first_reply_ts)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  lead.run('L-old', min(60 * 30), min(60 * 30), '+966999000200', null, 'Synthetic Old', 'whatsapp', 'new', null, null);
  lead.run('L-wa', min(300), min(300), '+966999000201', null, 'Synthetic WA', 'whatsapp', 'new', 'u-staff', null);
  lead.run('L-ans', min(240), min(240), '+966999000202', null, 'Synthetic Answered', 'whatsapp', 'contacted', null, null);
  lead.run('L-lid', min(200), min(200), null, 'synthetic-lid-1', 'Synthetic LID', 'whatsapp', 'new', null, null);
  lead.run('L-form', min(150), min(150), '+966999000204', null, 'Synthetic Form', 'form', 'new', null, null);
  lead.run('L-call', min(120), min(120), '+966999000205', null, null, 'call', 'new', null, null);
  lead.run('L-out', min(90), min(90), '+966999000206', null, 'Synthetic Outbox', 'whatsapp', 'new', null, null);
  lead.run('L-tt', min(60), min(60), '+966999000207', null, 'Synthetic TikTok', 'tiktok', 'new', null, null);
  // not inquiries: a Reach send nobody answered, an owner-started chat, a lead the owner added, "not a client", a test
  lead.run('L-reach', min(50), min(50), '+966999000208', null, null, 'whatsapp', 'new', null, null);
  lead.run('L-ownout', min(45), min(45), '+966999000209', null, null, 'whatsapp', 'new', null, null);
  lead.run('L-manual', min(40), min(40), '+966999000210', null, 'Synthetic Manual', 'manual', 'new', null, null);
  lead.run('L-notcl', min(35), min(35), '+966999000211', null, 'Synthetic Not Client', 'whatsapp', 'new', null, null);
  lead.run('L-test', min(30), min(30), '+966999000212', null, 'Synthetic Test', 'whatsapp', 'new', null, null);
  // a Reach send the client answered IS an inquiry; a phone number as the WhatsApp name is masked
  lead.run('L-reply', min(25), min(25), '+966999000213', null, '0599 999 213', 'whatsapp', 'new', null, null);
  // own_number = a client who wrote to Bona's number and matched nothing else (wa-poller.mjs): a real inquiry
  lead.run('L-ownnum', min(22), min(22), '+966999000214', null, 'Synthetic Organic', 'whatsapp', 'new', null, null);
  // the owner's WhatsApp test that joined a form lead (inbox_via owner_test), and a lead on the owner's own phone
  lead.run('L-ownform', min(21), min(21), '+966999000215', null, 'Synthetic Owner Form', 'form', 'new', null, null);
  lead.run('L-ownph', min(20), min(20), OWNER_PHONE, null, 'Synthetic Owner Phone', 'form', 'new', null, null); // stored as bare digits (phone.mjs)
  // the owner answered from his own phone (wa-poller recordReply stamps first_reply_ts): a person's answer
  lead.run('L-phrep', min(18), min(18), '+966999000216', null, 'Synthetic Phone Reply', 'whatsapp', 'new', null, min(16));
  // a document whose file name is a phone number, sent with no caption
  lead.run('L-doc', min(15), min(15), '+966999000217', null, 'Synthetic Doc', 'whatsapp', 'new', null, null);
  // staff answered in the same whole second as the client's next message: still needs a reply
  lead.run('L-same', min(12), min(12), '+966999000218', null, 'Synthetic Same Second', 'whatsapp', 'new', null, null);
  // a handset opener from BEFORE the lead existed (backfill on join, wa-poller.mjs), then only Dana answered
  lead.run('L-opener', min(11), min(11), '966999000219', null, 'Synthetic Opener', 'whatsapp', 'new', null, min(9));
  db.prepare("UPDATE leads SET match_method = 'own_number' WHERE lead_id = 'L-opener'").run();
  // an earlier WhatsApp exchange answered on the handset, merged into a later form lead after an outage (Codex r3 C1)
  lead.run('L-formwa', min(5) + 444, min(5) + 444, '966999000220', null, 'Synthetic Form After Chat', 'form', 'new', null, min(8.5));
  db.prepare("UPDATE leads SET inbox_state = 'in', inbox_via = 'own_number' WHERE lead_id = 'L-formwa'").run();
  // a handset opener stamped by recordReply (first_reply_ts) BEFORE the client's first message and the form: no answer
  lead.run('L-m5', min(4), min(4), '966999000221', null, 'Synthetic Stamped Opener', 'form', 'new', null, min(30));
  // Dana's first answer stamps first_reply_ts (dana-wa.mjs), and is not a person's answer
  db.prepare('UPDATE leads SET first_reply_ts = ? WHERE lead_id = ?').run(min(298), 'L-wa');
  db.prepare("UPDATE leads SET match_method = 'own_number' WHERE lead_id = 'L-ownnum'").run();
  db.prepare("UPDATE leads SET inbox_via = 'owner_test' WHERE lead_id = 'L-ownform'").run();
  db.prepare("UPDATE leads SET match_method = 'reach' WHERE lead_id IN ('L-reach','L-reply')").run();
  db.prepare("UPDATE leads SET match_method = 'owner_outbound' WHERE lead_id = 'L-ownout'").run();
  db.prepare("UPDATE leads SET match_method = 'owner_test' WHERE lead_id = 'L-test'").run();
  db.prepare("UPDATE leads SET inbox_state = 'out' WHERE lead_id = 'L-notcl'").run();
  const msg = db.prepare(`INSERT INTO wa_messages (key_id, lead_id, jid, direction, sender_kind, text, media_type, ts)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  msg.run('K0', 'L-old', null, 'in', 'client', 'Synthetic: an old question', null, min(60 * 30));
  msg.run('K1', 'L-wa', null, 'in', 'client', 'Synthetic: is the flat in Abhur free?', null, min(299));
  msg.run('K2', 'L-wa', null, 'out', 'dana', 'Dana: yes, when would you like to see it?', null, min(298));
  msg.run('K3', 'L-wa', null, 'in', 'client', 'Synthetic: ' + 'y'.repeat(400), null, min(100));
  msg.run('K4', 'L-ans', null, 'in', 'client', 'Synthetic: price?', null, min(239));
  msg.run('K5', 'L-ans', null, 'out', 'staff', 'It is 1.2m SAR.', null, min(230));
  msg.run('K6', 'L-lid', null, 'in', 'client', null, '[image]', min(199));
  msg.run('K7', 'L-out', null, 'in', 'client', 'Synthetic: hello', null, min(89));
  msg.run('K8', 'L-reach', null, 'out', 'dana', 'Synthetic: are you still looking?', null, min(50));
  msg.run('K9', 'L-notcl', null, 'in', 'client', 'Synthetic: supplier invoice', null, min(34));
  msg.run('K10', 'L-test', null, 'in', 'client', 'Synthetic: test', null, min(29));
  msg.run('K11', 'L-reply', null, 'out', 'dana', 'Synthetic: are you still looking?', null, min(25));
  msg.run('K12', 'L-reply', null, 'in', 'client', 'Yes, call me on +966 599 999 777 or 0599999778 please', null, min(20));
  msg.run('K13', 'L-ownnum', null, 'in', 'client', 'Synthetic: السلام عليكم ٠٥٩٩٩٩٩٧٧٩ synthetic.person@example.invalid', null, min(22));
  msg.run('K14', 'L-ownform', null, 'in', 'client', 'Synthetic: owner test', null, min(21));
  msg.run('K15', 'L-phrep', null, 'in', 'client', 'Synthetic: hello', null, min(18));
  msg.run('K16', 'L-doc', null, 'in', 'client', null, '[document: 0599999780 contract.pdf]', min(15));
  msg.run('K17', 'L-same', null, 'in', 'client', 'Synthetic: first', null, min(12));
  msg.run('K18', 'L-same', null, 'out', 'staff', 'Synthetic: answer', null, min(10));
  msg.run('K19', 'L-same', null, 'in', 'client', 'Synthetic: and one more', null, min(10));
  msg.run('K20', 'L-opener', null, 'out', 'owner_number', 'Synthetic: hello from the office', null, min(60));
  msg.run('K21', 'L-opener', null, 'in', 'client', 'Synthetic: hi, is the villa free?', null, min(11));
  msg.run('K22', 'L-opener', null, 'out', 'dana', 'Synthetic: Dana here', null, min(9));
  // L-opener also holds an older client message (24 h history on join): stored replies count from it, the Dana check
  // still starts at the lead's creation, so the handset opener never turns Dana's stamp into a person's answer
  msg.run('K27', 'L-opener', null, 'in', 'client', 'Synthetic: older question', null, min(70));
  msg.run('K28', 'L-m5', null, 'out', 'owner_number', 'Synthetic: hello from the office', null, min(30));
  msg.run('K29', 'L-m5', null, 'in', 'client', 'Synthetic: thanks, sent the form', null, min(3.5));
  msg.run('K23', 'L-formwa', null, 'in', 'client', 'Synthetic: is it free?', null, min(9));
  msg.run('K24', 'L-formwa', null, 'out', 'owner_number', 'Synthetic: yes', null, min(8.5));
  msg.run('K25', 'L-formwa', null, 'in', 'client', 'Synthetic: and the price?', null, min(8));
  msg.run('K26', 'L-formwa', null, 'out', 'owner_number', 'Synthetic: 1.2m', null, min(7.5));
  db.prepare(`INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, created, updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('S1', 'L-out', 'synthetic@s', 'On my way', 'u-staff', 'staff', 'accepted', min(80), min(80));
  db.prepare(`INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, created, updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('S2', 'L-form', 'synthetic@s', 'x', 'u-staff', 'staff', 'failed', min(140), min(140));
  db.prepare(`INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, created, updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('S3', 'L-wa', 'synthetic@s', 'Dana', null, 'dana', 'accepted', min(298.5), min(298.5));
  db.prepare(`INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, created, updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('S4', 'L-opener', 'synthetic@s', 'Dana', null, 'dana', 'accepted', min(9.5), min(9.2));
}

async function setup({ secret = SECRET, ownerPhone = OWNER_PHONE, ownerActive = true, uploadSecret = 'u'.repeat(40) } = {}) {
  const real = openDb(':memory:');
  const team = createTeam(real, { now: () => NOW });
  const owner = team.ensureOwner({ phone: OWNER_PHONE, name: 'Synthetic Owner' });
  if (!ownerActive) real.db.prepare('UPDATE users SET active = 0 WHERE user_id = ?').run(owner.user_id);
  seed(real);
  const sql = [];
  const db = { db: { prepare: (s) => { sql.push(s); return real.db.prepare(s); } } };
  const logs = [];
  const reader = createInquiriesRead({ db, team, ownerPhone, secret, uploadSecret, now: () => NOW, log: (o) => logs.push(JSON.stringify(o)) });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname.replace(/\/+$/, '') || '/';
    if (reader.owns(p)) return reader.handle({ req, res, url, p, ip: '127.0.0.1' });
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const t = { sql, logs, real, close: () => new Promise((r) => server.close(r)) };
  t.get = async (target = '/v1/inquiries', { sign = true, method = 'GET', ts = String(Math.floor(NOW / 1000)), key = SECRET, signPath = target } = {}) => {
    const headers = {};
    if (sign) {
      headers['x-bona-timestamp'] = ts;
      headers['x-bona-signature'] = signUpload({ secret: key, timestamp: ts, method, path: signPath, body: Buffer.alloc(0) });
    }
    const res = await fetch(`http://127.0.0.1:${port}${target}`, { method, headers });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };
  return t;
}
const byRef = (body) => Object.fromEntries(body.data.map((i) => [i.ref, i]));

test('off (404) when the read secret is the call-upload secret', async () => {
  const t = await setup({ uploadSecret: SECRET });
  try {
    assert.equal((await t.get()).status, 404);
  } finally { await t.close(); }
});

test('off (404) without a secret of 32+ characters', async () => {
  const t = await setup({ secret: 'short' });
  try {
    assert.equal((await t.get()).status, 404);
  } finally { await t.close(); }
});

test('unsigned, wrongly signed, stale or signed for another address: 401', async () => {
  const t = await setup();
  try {
    assert.equal((await t.get('/v1/inquiries', { sign: false })).status, 401);
    assert.equal((await t.get('/v1/inquiries', { key: 'w'.repeat(40) })).status, 401);
    assert.equal((await t.get('/v1/inquiries', { ts: String(Math.floor(NOW / 1000) - 3600) })).status, 401);
    // the query is part of what is signed: a signature for ?limit=1 does not read ?limit=25
    assert.equal((await t.get('/v1/inquiries?limit=25', { signPath: '/v1/inquiries?limit=1' })).status, 401);
    assert.equal((await t.get('/v1/inquiries?limit=1')).status, 200);
    assert.ok(t.logs.every((l) => !l.includes(SECRET)));
  } finally { await t.close(); }
});

test('only GET: 405 for a write method', async () => {
  const t = await setup();
  try {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal((await t.get('/v1/inquiries', { method })).status, 405);
  } finally { await t.close(); }
});

test('served only while the owner account (BONA_OWNER_JID) is an active owner: 403 otherwise', async () => {
  for (const opts of [{ ownerActive: false }, { ownerPhone: '966500000001' }, { ownerPhone: null }]) {
    const t = await setup(opts);
    try {
      const res = await t.get();
      assert.equal(res.status, 403);
      assert.equal(res.body.error, 'owner_not_mapped');
    } finally { await t.close(); }
  }
});

test('new leads of the last 24 h, oldest first, minimal fields, masked phone, no store', async () => {
  const t = await setup();
  try {
    const res = await t.get();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.company, 'bona');
    assert.equal(res.body.as_of, new Date(NOW).toISOString());
    assert.equal(res.body.has_more, false);
    assert.deepEqual(res.body.data.map((i) => i.ref), ['L-wa', 'L-ans', 'L-lid', 'L-form', 'L-call', 'L-out', 'L-tt', 'L-reply', 'L-ownnum', 'L-phrep', 'L-doc', 'L-same', 'L-opener', 'L-formwa', 'L-m5']);
    assert.equal(res.body.next_cursor, null);
    const wa = byRef(res.body)['L-wa'];
    assert.deepEqual(Object.keys(wa).sort(), ['assigned', 'channel', 'contact', 'last_inbound', 'last_team_answer_at',
      'needs_reply', 'received_at', 'ref', 'source', 'status']);
    assert.deepEqual(wa.contact, { name: 'Synthetic WA', phone: '+966*****201' });
    assert.equal(wa.assigned, true);
    assert.ok(wa.last_inbound.text.length <= 280);
    assert.equal(wa.last_inbound.channel, 'whatsapp');
    const raw = JSON.stringify(res.body);
    for (const d of ['999000201', '999000202', '999000204', '999000205', '999000206', '999000207', '999000213', 'synthetic-lid-1',
      'u-staff', '599 999 777', '599999778', '599 999 213', '٩٩٩٩٧٧٩', 'synthetic.person', '599999780', 'contract']) {
      assert.ok(!raw.includes(d), d);
    }
    assert.deepEqual(byRef(res.body)['L-lid'].contact, { name: 'Synthetic LID', phone: null });
    assert.equal(byRef(res.body)['L-lid'].last_inbound.text, '[image]');
  } finally { await t.close(); }
});

test('needs_reply follows Bona\'s own "a person answered" rule (inbox store humanOutboundAfter)', async () => {
  const t = await setup();
  try {
    const items = byRef((await t.get()).body);
    assert.equal(items['L-wa'].needs_reply, true); // only Dana answered
    assert.equal(items['L-wa'].last_team_answer_at, null);
    assert.equal(items['L-ans'].needs_reply, false); // staff answered after the client
    assert.equal(items['L-ans'].last_team_answer_at, new Date(min(230)).toISOString());
    assert.equal(items['L-out'].needs_reply, false); // a staff send accepted by the outbox
    assert.equal(items['L-form'].needs_reply, true); // a failed staff send is not an answer
    assert.equal(items['L-form'].last_inbound, null);
    assert.equal(items['L-phrep'].needs_reply, false); // the owner answered from his phone (first_reply_ts)
    assert.equal(items['L-phrep'].last_team_answer_at, new Date(min(16)).toISOString());
    assert.equal(items['L-same'].needs_reply, true); // an answer in the same second as the client's next message
    // a handset message from before the lead existed is no answer, and does not make Dana's answer a person's
    assert.equal(items['L-opener'].last_team_answer_at, new Date(min(60)).toISOString()); // the opener answered K27
    assert.equal(items['L-opener'].needs_reply, true);
    // a first_reply_ts older than every stored client message and the lead is no answer (Claude R3-1)
    assert.equal(items['L-m5'].last_team_answer_at, null);
    assert.equal(items['L-m5'].needs_reply, true);
    // a chat answered on the handset, then merged into a later form lead: the handset answers still count
    assert.equal(items['L-formwa'].last_team_answer_at, new Date(min(7.5)).toISOString());
    assert.equal(items['L-formwa'].needs_reply, false);
  } finally { await t.close(); }
});

test('channel from the lead channel; an unknown one is "other" with the source kept', async () => {
  const t = await setup();
  try {
    const items = byRef((await t.get()).body);
    assert.deepEqual(['L-wa', 'L-form', 'L-call', 'L-tt'].map((r) => [items[r].channel, items[r].source]),
      [['whatsapp', 'whatsapp'], ['web_form', 'form'], ['phone_call', 'call'], ['other', 'tiktok']]);
    assert.equal(items['L-call'].contact.name, null);
  } finally { await t.close(); }
});

test('a phone number or e-mail typed in a message or used as a name is masked by minimise(); media by kind only', async () => {
  const t = await setup();
  try {
    const reply = byRef((await t.get()).body)['L-reply'];
    assert.equal(reply.contact.name, '[phone]');
    assert.equal(reply.last_inbound.text, 'Yes, call me on [phone] or [phone] please');
    const items = byRef((await t.get()).body);
    assert.equal(items['L-ownnum'].last_inbound.text, 'Synthetic: السلام عليكم [phone] [email]');
    assert.equal(items['L-doc'].last_inbound.text, '[document]'); // the kind only, never the file name
    assert.equal(items['L-lid'].last_inbound.text, '[image]');
  } finally { await t.close(); }
});

test('follow-up: a bare 9-digit number left by minimise() is masked; dates and comma prices stay', async () => {
  const t = await setup();
  try {
    t.real.db.prepare("UPDATE wa_messages SET text = ? WHERE key_id = 'K3'")
      .run('Synthetic: call 612 345 678 or 12 654 3210, meet 2026-12-14 10:30, price 2,950,000');
    t.real.db.prepare("UPDATE leads SET name = ? WHERE lead_id = 'L-wa'").run('Synthetic 777 123 456');
    const wa = byRef((await t.get()).body)['L-wa'];
    assert.equal(wa.last_inbound.text, 'Synthetic: call [phone] or [phone], meet 2026-12-14 10:30, price 2,950,000');
    assert.equal(wa.contact.name, 'Synthetic [phone]');
  } finally { await t.close(); }
});

test('follow-up: punctuation stops the fallback only when it joins digits; any Unicode space or mark may split', async () => {
  const t = await setup();
  try {
    t.real.db.prepare("UPDATE wa_messages SET text = ? WHERE key_id = 'K3'").run('Synthetic: office/12 654 3210, mob '
      + '12\u202F654\u202F3210, or 12\u200F654\u200F3210, tel-612345678, at 14/12/2026 1030, 09:00-17:00, ref 1234 5678');
    assert.equal(byRef((await t.get()).body)['L-wa'].last_inbound.text, 'Synthetic: office/[phone], mob [phone], or '
      + '[phone], tel-[phone], at 14/12/2026 1030, 09:00-17:00, ref 1234 5678');
    // each joined to a digit by punctuation, so each stays (one per message: minimise() reads two runs side by side as
    // one account number)
    for (const kept of ['2026-12-14-612345678', '612345678:30', '12:612345678', '3/612345678']) {
      t.real.db.prepare("UPDATE wa_messages SET text = ? WHERE key_id = 'K3'").run(`Synthetic: ${kept}`);
      assert.equal(byRef((await t.get()).body)['L-wa'].last_inbound.text, `Synthetic: ${kept}`);
    }
  } finally { await t.close(); }
});

test('follow-up: a captioned photo or file shows its kind before the (masked) caption, never the file name', async () => {
  const t = await setup();
  try {
    t.real.db.prepare("UPDATE wa_messages SET text = ? WHERE key_id = 'K16'").run('deed attached, call 0599999781');
    assert.equal(byRef((await t.get()).body)['L-doc'].last_inbound.text, '[document] deed attached, call [phone]');
  } finally { await t.close(); }
});

test('follow-up: the start-up summary says the reader is off when its key is short or the upload key', () => {
  const k = 'k'.repeat(40);
  assert.equal(redacted({ inquiryReadSecret: k, callsUploadSecret: 'u'.repeat(40) }).inquiryRead, true);
  assert.equal(redacted({ inquiryReadSecret: k, callsUploadSecret: k }).inquiryRead, false);
  assert.equal(redacted({ inquiryReadSecret: 'short', callsUploadSecret: null }).inquiryRead, false);
});

test('a cut text never splits a character in two', async () => {
  const t = await setup();
  try {
    t.real.db.prepare("UPDATE wa_messages SET text = ? WHERE key_id = 'K3'").run('Synthetic ' + '😀'.repeat(300));
    const text = byRef((await t.get()).body)['L-wa'].last_inbound.text;
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(text), 'no lone high surrogate');
    assert.ok([...text].length <= 280);
  } finally { await t.close(); }
});

test('only real inbound contacts: no Reach send nobody answered, owner-started chat, manual lead, "not a client" or test', async () => {
  const t = await setup();
  try {
    const refs = (await t.get()).body.data.map((i) => i.ref);
    for (const r of ['L-reach', 'L-ownout', 'L-manual', 'L-notcl', 'L-test', 'L-ownform', 'L-ownph']) assert.ok(!refs.includes(r), r);
    assert.ok(refs.includes('L-reply'));
    assert.ok(refs.includes('L-ownnum'), 'a client matched only by writing to Bona\'s number is a real inquiry');
  } finally { await t.close(); }
});

test('pages with a cursor: limit=1 walks every lead once, in order, and stops', async () => {
  const t = await setup();
  try {
    const seen = [];
    let target = '/v1/inquiries?limit=1';
    for (let i = 0; i < 20; i++) {
      const res = await t.get(target);
      assert.equal(res.status, 200);
      seen.push(...res.body.data.map((x) => x.ref));
      if (!res.body.has_more) break;
      target = `/v1/inquiries?limit=1&cursor=${encodeURIComponent(res.body.next_cursor)}`;
    }
    assert.deepEqual(seen, ['L-wa', 'L-ans', 'L-lid', 'L-form', 'L-call', 'L-out', 'L-tt', 'L-reply', 'L-ownnum', 'L-phrep', 'L-doc', 'L-same', 'L-opener', 'L-formwa', 'L-m5']);
    // two leads in the same millisecond are both read
    t.real.db.prepare("UPDATE leads SET created = ? WHERE lead_id = 'L-ans'").run(min(300));
    const first = await t.get('/v1/inquiries?limit=1');
    const second = await t.get(`/v1/inquiries?limit=1&cursor=${encodeURIComponent(first.body.next_cursor)}`);
    assert.deepEqual([first.body.data[0].ref, second.body.data[0].ref].sort(), ['L-ans', 'L-wa']);
    assert.equal((await t.get('/v1/inquiries?cursor=nonsense')).body.error, 'invalid_cursor');
  } finally { await t.close(); }
});

test('since and limit are checked', async () => {
  const t = await setup();
  try {
    assert.equal((await t.get('/v1/inquiries?since=yesterday')).body.error, 'invalid_since');
    assert.equal((await t.get(`/v1/inquiries?since=${new Date(min(8 * 24 * 60)).toISOString()}`)).body.error, 'since_too_old');
    const old = await t.get(`/v1/inquiries?since=${new Date(min(31 * 60)).toISOString()}`);
    assert.equal(old.body.data[0].ref, 'L-old');
    assert.equal((await t.get('/v1/inquiries?limit=500')).body.data.length, 15);
  } finally { await t.close(); }
});

test('read-only: every statement it prepares is a SELECT; logs hold no phone, name or text', async () => {
  const t = await setup();
  try {
    await t.get();
    await t.get('/v1/inquiries?limit=2');
    assert.ok(t.sql.length > 0);
    for (const s of t.sql) assert.match(s.trim(), /^SELECT\b/i, s);
    const logged = t.logs.join('\n');
    for (const d of ['999000201', 'Synthetic', 'Abhur']) assert.ok(!logged.includes(d), d);
  } finally { await t.close(); }
});

test('mounted in the real app: off without the key; signed and read with it, for the BONA_OWNER_JID account', async () => {
  const { createApp } = await import('../index.mjs');
  const { createInventory, WORKTREE_LISTINGS } = await import('../lib/inventory.mjs');
  const { DEFAULT_ORIGINS } = await import('../lib/cors.mjs');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const inventory = createInventory({ file: WORKTREE_LISTINGS, siteUrl: 'https://bona.azoz.uk' });
  async function withApp(inquiryReadSecret, fn) {
    const dataDir = fs.mkdtempSync(path.join(os.homedir(), '.bona-inquiries-test-'));
    const db = openDb(':memory:');
    const app = createApp({
      config: {
        port: 0, host: '127.0.0.1', siteUrl: 'https://bona.azoz.uk', publicApi: 'https://bona-api.azoz.uk',
        dataDir, inventoryFile: WORKTREE_LISTINGS, origins: DEFAULT_ORIGINS, toolToken: 'a'.repeat(32),
        retellApiKey: 'test', retellMock: true, chatAgentId: 'agent_chat', voiceAgentId: 'agent_voice',
        maxBodyBytes: 16 * 1024, chatRatePerMin: 30, tokenRatePerMin: 6, ids: {}, version: '1.0.0',
        toolRatePerMin: 600, toolAuthFailRatePerMin: 10, allowQueryToken: false, trustedProxies: [],
        maxChatsPerDay: 300, maxCallsPerDay: 60, maxTurnsPerSession: 40,
        env: { BONA_OWNER_JID: `${OWNER_PHONE}@s.whatsapp.net` }, inquiryReadSecret,
      },
      inventory, db, probeRetell: async () => 'ok', log: () => {},
    });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    try {
      await fn(base, db);
    } finally {
      await new Promise((resolve) => app.server.close(resolve));
      db.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
  const signed = (target) => {
    const ts = String(Math.floor(Date.now() / 1000));
    return { 'x-bona-timestamp': ts, 'x-bona-signature': signUpload({ secret: SECRET, timestamp: ts, method: 'GET', path: target, body: Buffer.alloc(0) }) };
  };
  await withApp(null, async (base) => {
    assert.equal((await fetch(`${base}/v1/inquiries`, { headers: signed('/v1/inquiries') })).status, 404);
  });
  await withApp(SECRET, async (base) => {
    assert.equal((await fetch(`${base}/v1/inquiries`)).status, 401);
    const res = await fetch(`${base}/v1/inquiries?limit=5`, { headers: signed('/v1/inquiries?limit=5') });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.company, 'bona');
    assert.deepEqual(body.data, []);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  });
});
