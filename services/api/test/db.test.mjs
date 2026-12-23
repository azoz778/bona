import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openDb, newId, STAGES, FANOUT_DESTS, SCHEMA_VERSION, migrate, tokenHash } from '../lib/db.mjs';

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-db-'));
  const file = path.join(dir, 'data', 'bona.db');
  return { dir, file, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const touch = (over = {}) => ({
  ts: 1757140000000, landing: '/properties/bona-w003/', referrer: 'https://l.instagram.com/',
  utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'villas_sep', utm_content: 'reels', utm_term: null, utm_id: '1203',
  click_ids: { fbclid: 'IwAR1' }, ...over,
});

/* ---------------- opening, files, migrations ---------------- */

test('openDb creates an owner-only file inside an owner-only directory and migrates once', function (t) {
  const { file, cleanup } = tmp();
  const a = openDb(file);
  assert.equal(a.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.equal(a.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'the database holds personal data');
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  }
  a.close();
  const b = openDb(file);
  assert.equal(b.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION, 'a second open is a no-op');
  const tables = b.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => r.name);
  for (const name of ['sessions', 'events', 'leads', 'touchpoints', 'lead_stage_history', 'wa_cursor', 'wa_seen', 'ad_spend', 'fanout', 'auth_codes', 'auth_sessions', 'users', 'auth_challenges', 'audit_log', 'never_list', 'settings', 'wa_messages', 'wa_outbox', 'inbox_reads', 'wa_gaps', 'inbox_candidates']) {
    assert.ok(tables.includes(name), name);
  }
  assert.equal(b.ping(), true);
  b.close();
  cleanup();
});

test('a v2-era file db upgrades to the current schema, an existing session survives with a null user_id, and reopening is a no-op', () => {
  // `migrate(db, { upTo })` runs the real migration chain only as far as asked, so the
  // file below is a genuine v2 database — every table v1 and v2 made, from the same SQL
  // start-up runs — not a hand-built imitation that could drift from it. (v4 alters
  // `leads` and reads `touchpoints`, so a file holding only `auth_sessions` would no
  // longer open at all.) `openDb` then applies the rest of the chain exactly as start-up
  // on the VPS does, including v3's bare `ALTER TABLE auth_sessions ADD COLUMN user_id`.
  const { file, cleanup } = tmp();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const seed = new DatabaseSync(file);
  migrate(seed, { upTo: 2 });
  assert.equal(seed.prepare('PRAGMA user_version').get().user_version, 2);
  seed.prepare('INSERT INTO auth_sessions (token_hash, created, expires, ua) VALUES (?,?,?,?)').run('deadbeef', 1000, 99_999_999_999, 'UA');
  seed.close();

  const a = openDb(file);
  assert.equal(a.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION, 'v3 onwards is applied on top of the v2 file');
  const row = a.db.prepare('SELECT * FROM auth_sessions WHERE token_hash = ?').get('deadbeef');
  assert.ok(row, 'the pre-existing session row survives the migration');
  assert.equal(row.user_id, null, 'a session opened before user accounts existed has no user');
  a.close();

  const b = openDb(file);
  assert.equal(b.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION, 'reopening an up-to-date file is a no-op');
  b.close();
  cleanup();
});

test('schema v4 gives leads their inbox columns and adds the transcript, outbox, read-mark, gap and candidate tables', () => {
  const s = openDb(':memory:');
  assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  const info = (table) => s.db.prepare(`PRAGMA table_info(${table})`).all();
  const names = (table) => info(table).map((c) => c.name);
  const leadCols = info('leads');
  // v4-v6 append these, in this order; later versions append theirs after them (v8 below).
  const from = leadCols.findIndex((c) => c.name === 'inbox_state');
  assert.deepEqual(leadCols.slice(from, from + 13).map((c) => c.name), ['inbox_state', 'inbox_since', 'handler_user_id', 'last_msg_ts', 'needs_human', 'history_from', 'chat_rev', 'dana_off', 'dana_test', 'dana_chat_id', 'dana_chat_ts', 'dana_introduced', 'last_human_out_ts']);
  const needsHuman = leadCols.find((c) => c.name === 'needs_human');
  assert.equal(needsHuman.notnull, 1);
  assert.equal(needsHuman.dflt_value, '0');
  // The stale-view guard's counter (lib/inbox/store.mjs `revision`): on the lead row, which
  // is never deleted, so it never goes down.
  const chatRev = leadCols.find((c) => c.name === 'chat_rev');
  assert.equal(chatRev.type, 'INTEGER');
  assert.equal(chatRev.notnull, 1);
  assert.equal(chatRev.dflt_value, '0');
  assert.deepEqual(names('wa_messages'), ['key_id', 'lead_id', 'jid', 'direction', 'sender_kind', 'sender_user_id', 'text', 'media_type', 'ts', 'status']);
  assert.deepEqual(names('wa_outbox').slice(0, 12), ['send_id', 'lead_id', 'jid', 'text', 'user_id', 'sender_kind', 'status', 'key_id', 'created', 'updated', 'error', 'covers_ts'], 'v4 and v6; v8 appends after them');
  assert.deepEqual(names('inbox_reads'), ['user_id', 'lead_id', 'last_read_ts']);
  assert.deepEqual(names('wa_gaps'), ['key_id', 'lead_id', 'jid', 'ts', 'reason']);
  assert.deepEqual(names('inbox_candidates'), ['cand_id', 'jid', 'lid', 'phone_e164', 'name', 'first_ts', 'last_ts', 'hits', 'words', 'last_dir', 'state', 'updated']);
  assert.ok(!names('inbox_candidates').some((c) => /text|snippet|body/.test(c)), 'a candidate never holds what was written');
  const indexes = new Set(s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name));
  for (const name of ['leads_inbox', 'wa_messages_lead', 'wa_outbox_key', 'wa_outbox_lead', 'wa_outbox_created', 'wa_gaps_lead', 'inbox_candidates_state']) assert.ok(indexes.has(name), name);
  s.close();
});

test('the v4 CHECKs refuse an inbox state, direction, sender, outbox status or missing key the inbox never writes, a sender on the wrong side, and a login code\'s text', () => {
  const s = openDb(':memory:');
  s.insertLead({ lead_id: 'L1', created: 1, updated: 1 });
  assert.equal(s.getLead('L1').inbox_state, null, 'undecided until a rule or the owner decides');
  assert.equal(s.getLead('L1').needs_human, 0, 'nobody has asked for a human yet');
  for (const state of ['in', 'unsure', 'out']) assert.equal(s.updateLead('L1', { inbox_state: state }), true, state);
  assert.throws(() => s.updateLead('L1', { inbox_state: 'maybe' }), /CHECK/);
  assert.throws(() => s.updateLead('L1', { needs_human: 2 }), /CHECK/);
  assert.throws(() => s.updateLead('L1', { needs_human: null }), /NOT NULL/);

  const msg = s.db.prepare('INSERT INTO wa_messages (key_id, lead_id, direction, sender_kind, ts) VALUES (?,?,?,?,?)');
  msg.run('K-client', 'L1', 'in', 'client', 10);
  for (const kind of ['staff', 'dana', 'owner_number']) msg.run(`K-${kind}`, 'L1', 'out', kind, 11);
  assert.throws(() => msg.run('K-2', 'L1', 'sideways', 'client', 12), /CHECK/);
  assert.throws(() => msg.run('K-3', 'L1', 'out', 'owner', 12), /CHECK/);
  assert.throws(() => msg.run('K-4', 'L1', 'in', 'client', null), /NOT NULL/, 'a message always has a time');
  assert.throws(() => msg.run('K-client', 'L1', 'in', 'client', 13), /UNIQUE/, 'one row per WhatsApp message id');
  // A TEXT PRIMARY KEY on a rowid table takes NULL — several at once — unless NOT NULL says otherwise.
  assert.throws(() => msg.run(null, 'L1', 'in', 'client', 14), /NOT NULL/, 'a message always has its WhatsApp id');
  // Only the client writes in; only the owner's side (a team member, Dana, the owner's phone) writes out.
  for (const [dir, kind] of [['in', 'staff'], ['in', 'dana'], ['in', 'owner_number'], ['out', 'client']]) {
    assert.throws(() => msg.run(`K-${dir}-${kind}`, 'L1', dir, kind, 15), /CHECK/, `${dir} from ${kind}`);
  }
  assert.throws(() => s.db.prepare("UPDATE wa_messages SET sender_kind = 'staff' WHERE key_id = 'K-client'").run(), /CHECK/, 'a stored message cannot change sides');

  const out = s.db.prepare('INSERT INTO wa_outbox (send_id, jid, sender_kind, status, created, updated) VALUES (?,?,?,?,?,?)');
  for (const kind of ['staff', 'dana', 'code', 'note']) out.run(`S-${kind}`, '966500000001@s.whatsapp.net', kind, 'pending', 1, 1);
  for (const status of ['accepted', 'failed', 'uncertain']) out.run(`S-${status}`, '966500000001@s.whatsapp.net', 'staff', status, 1, 1);
  assert.throws(() => out.run('S-x', '966500000001@s.whatsapp.net', 'client', 'pending', 1, 1), /CHECK/);
  assert.throws(() => out.run('S-y', '966500000001@s.whatsapp.net', 'staff', 'sent', 1, 1), /CHECK/);
  assert.throws(() => out.run('S-z', null, 'staff', 'pending', 1, 1), /NOT NULL/, 'a send always names its recipient');
  assert.throws(() => out.run(null, '966500000001@s.whatsapp.net', 'staff', 'pending', 1, 1), /NOT NULL/, 'a send always has its id');
  // A login code is only ever hashed (auth_challenges.code_hash): its outbox row can never
  // hold the text, whether it is written with it or given it later.
  const outText = s.db.prepare('INSERT INTO wa_outbox (send_id, jid, text, sender_kind, status, created, updated) VALUES (?,?,?,?,?,?,?)');
  outText.run('S-code-blank', '966500000001@s.whatsapp.net', null, 'code', 'pending', 1, 1);
  for (const kind of ['staff', 'dana', 'note']) outText.run(`S-${kind}-text`, '966500000001@s.whatsapp.net', 'hello', kind, 'pending', 1, 1);
  assert.throws(() => outText.run('S-code-text', '966500000001@s.whatsapp.net', '123456', 'code', 'pending', 1, 1), /CHECK/);
  assert.throws(() => s.db.prepare("UPDATE wa_outbox SET text = '123456' WHERE send_id = 'S-code-blank'").run(), /CHECK/);
  assert.throws(() => s.db.prepare("UPDATE wa_outbox SET sender_kind = 'code' WHERE send_id = 'S-staff-text'").run(), /CHECK/);

  const gap = s.db.prepare('INSERT INTO wa_gaps (key_id, lead_id, ts, reason) VALUES (?,?,?,?)');
  gap.run('G-1', 'L1', 1, 'failed');
  assert.throws(() => gap.run(null, 'L1', 2, 'failed'), /NOT NULL/, 'a gap always names the message it stands for');

  const read = s.db.prepare('INSERT INTO inbox_reads (user_id, lead_id, last_read_ts) VALUES (?,?,?)');
  read.run('USR-1', 'L1', 5);
  read.run('USR-2', 'L1', 6);
  assert.throws(() => read.run('USR-1', 'L1', 7), /UNIQUE/, 'one read mark per person per chat');

  const cand = s.db.prepare('INSERT INTO inbox_candidates (cand_id, jid, lid, phone_e164, first_ts, last_ts, last_dir, state, updated) VALUES (?,?,?,?,?,?,?,?,?)');
  cand.run('CND-1', '966500000001@s.whatsapp.net', null, '966500000001', 1, 1, 'in', 'open', 1);
  cand.run('CND-2', null, '111@lid', null, 1, 1, 'out', 'dismissed', 1);
  cand.run('CND-3', null, null, '966500000003', 1, 1, null, 'open', 1);
  cand.run('CND-4', null, null, null, 1, 1, null, 'open', 1);
  cand.run('CND-5', null, null, null, 1, 1, null, 'open', 1);
  assert.equal(s.db.prepare("SELECT hits FROM inbox_candidates WHERE cand_id = 'CND-1'").get().hits, 1, 'a new row is one message');
  assert.throws(() => cand.run('CND-6', null, null, '966500000001', 1, 1, 'in', 'open', 1), /UNIQUE/, 'one row per number');
  assert.throws(() => cand.run('CND-7', '966500000001@s.whatsapp.net', null, null, 1, 1, 'in', 'open', 1), /UNIQUE/, 'one row per jid');
  assert.throws(() => cand.run('CND-8', null, '111@lid', null, 1, 1, 'in', 'open', 1), /UNIQUE/, 'one row per lid');
  assert.throws(() => cand.run('CND-9', null, null, null, 1, 1, 'sideways', 'open', 1), /CHECK/);
  assert.throws(() => cand.run('CND-10', null, null, null, 1, 1, 'in', 'maybe', 1), /CHECK/);
  assert.throws(() => cand.run(null, null, null, null, 1, 1, 'in', 'open', 1), /NOT NULL/, 'a candidate always has its id');
  assert.throws(() => cand.run('CND-11', null, null, null, null, 1, 'in', 'open', 1), /NOT NULL/);
  assert.throws(() => cand.run('CND-12', null, null, null, 1, 1, 'in', 'open', null), /NOT NULL/);
  s.close();
});

test('a v3 file db moves to v4: each existing lead is placed by what is certain about it, nothing else changes, and reopening is a no-op', () => {
  const { file, cleanup } = tmp();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const seed = new DatabaseSync(file);
  migrate(seed, { upTo: 3 });
  assert.equal(seed.prepare('PRAGMA user_version').get().user_version, 3);
  assert.ok(!seed.prepare('PRAGMA table_info(leads)').all().some((c) => c.name === 'inbox_state'), 'a genuine v3 file: no inbox columns yet');

  // One lead per P2-13 rule. Each gets the lead_created touchpoint lib/leads.mjs writes,
  // with `snippet` as its first message; `meta` replaces that JSON (a legacy import's),
  // `rawMeta` replaces the stored text outright (a broken row, or NULL), `later` adds a
  // second, non-creation touchpoint whose snippet must not count, `noTouchpoint` leaves
  // the lead without its lead_created touchpoint. Only a snippet that is a string counts:
  // json_extract hands back an object or array as its JSON text, which a GLOB would match.
  const cases = [
    { id: 'L-ref', channel: 'whatsapp', method: 'ref', snippet: 'Hello\nRef K7Q2XR', want: 'in' },
    // Ad context is certain only with real ad evidence on the lead_created touchpoint (D15):
    // a click id, a conversion source, a ctwa_ad entry point or an ad source type. The three
    // organic entry points every live ad_meta lead had on 2026-09-29 are not.
    { id: 'L-ad', channel: 'whatsapp', method: 'ad_meta', snippet: 'Hi', want: 'unsure' },
    ...['click_to_chat_link', 'global_search_new_chat', 'phone_number_hyperlink'].map((source) => (
      { id: `L-ad-${source}`, channel: 'whatsapp', method: 'ad_meta', snippet: 'Hi', adMeta: { entry_point_conversion_source: source, entry_point_conversion_app: 'whatsapp' }, want: 'unsure' })),
    { id: 'L-ad-ctwa', channel: 'whatsapp', method: 'ad_meta', snippet: 'Hi', adMeta: { source_id: '120210987654321', source_type: 'ad', source_app: 'instagram', ctwa_clid: 'ARZ1xyz', conversion_source: 'FB_Ads' }, want: 'in' },
    { id: 'L-ad-clid', channel: 'whatsapp', method: 'ad_meta', adMeta: { ctwa_clid: 'ARZ1xyz' }, want: 'in' },
    { id: 'L-ad-conv', channel: 'whatsapp', method: 'ad_meta', adMeta: { conversion_source: 'FB_Ads' }, want: 'in' },
    { id: 'L-ad-entry', channel: 'whatsapp', method: 'ad_meta', adMeta: { entry_point_conversion_source: 'ctwa_ad', entry_point_conversion_app: 'facebook' }, want: 'in' },
    { id: 'L-ad-type', channel: 'whatsapp', method: 'ad_meta', adMeta: { source_type: 'AD' }, want: 'in' },
    { id: 'L-ad-types', channel: 'whatsapp', method: 'ad_meta', adMeta: { source_type: ' Ads\t' }, want: 'in' },
    { id: 'L-ad-post', channel: 'whatsapp', method: 'ad_meta', adMeta: { source_type: 'post', source_app: 'instagram' }, want: 'unsure' },
    // The source type is the token "ad", not any word with the two letters in it (hasAdEvidence).
    ...['broadcast', 'thread', 'upload', 'ad_hoc', '\u00a0ad'].map((sourceType, i) => (
      { id: `L-ad-word-${i}`, channel: 'whatsapp', method: 'ad_meta', adMeta: { source_type: sourceType }, want: 'unsure' })),
    { id: 'L-ad-empty', channel: 'whatsapp', method: 'ad_meta', adMeta: { ctwa_clid: ' \t\n ', conversion_source: '' }, want: 'unsure' },
    { id: 'L-ad-num', channel: 'whatsapp', method: 'ad_meta', adMeta: { ctwa_clid: 123 }, want: 'unsure' },
    { id: 'L-ad-string', channel: 'whatsapp', method: 'ad_meta', meta: { ad_meta: 'ctwa_clid' }, want: 'unsure' },
    { id: 'L-ad-bad-json', channel: 'whatsapp', method: 'ad_meta', rawMeta: '{"ad_meta": {"ctwa_clid": "ARZ1xyz"}', want: 'unsure' },
    { id: 'L-ad-id', channel: 'whatsapp', method: 'ad_meta', snippet: 'BONA-W003?', adMeta: { entry_point_conversion_source: 'click_to_chat_link' }, want: 'in' },
    // Evidence on a later touchpoint is not how the lead was made.
    { id: 'L-ad-later', channel: 'whatsapp', method: 'ad_meta', snippet: 'Hi', laterMeta: { ad_meta: { ctwa_clid: 'ARZ1xyz' } }, want: 'unsure' },
    // A phone from the web form or Dana was never verified: it does not decide the chat
    // under that number (D9). Only a listing id in the first message would.
    { id: 'L-form', channel: 'form', method: 'form', want: 'unsure' },
    { id: 'L-chat', channel: 'concierge_chat', method: 'concierge', want: 'unsure' },
    { id: 'L-voice', channel: 'concierge_voice', method: 'concierge', want: 'unsure' },
    { id: 'L-form-id', channel: 'form', method: 'form', snippet: 'About BONA-W003', want: 'in' },
    { id: 'L-old-form', channel: 'form', method: 'form', legacy: 'lead-2025-017', meta: { legacy_id: 'lead-2025-017', conversation_id: null, page: null }, want: 'unsure' },
    { id: 'L-old-chat', channel: 'concierge_chat', method: 'concierge', legacy: 'lead-2025-018', meta: { legacy_id: 'lead-2025-018', conversation_id: null, page: null }, want: 'unsure' },
    { id: 'L-kw-id', channel: 'whatsapp', method: 'keyword', snippet: 'Is BONA-W003 still available?', want: 'in' },
    { id: 'L-kw-id-ar', channel: 'whatsapp', method: 'keyword', snippet: 'السلام عليكم، أبغى تفاصيل bona-012', want: 'in' },
    { id: 'L-kw-word', channel: 'whatsapp', method: 'keyword', snippet: 'I saw Bona on Instagram', later: 'and BONA-W009?', want: 'unsure' },
    { id: 'L-tw', channel: 'whatsapp', method: 'time_window', snippet: 'Hello', want: 'unsure' },
    { id: 'L-tw-id', channel: 'whatsapp', method: 'time_window', snippet: 'Hello, BONA-W021 please', want: 'in' },
    { id: 'L-bad-json', channel: 'whatsapp', method: 'keyword', rawMeta: '{"snippet": "BONA-W003"', want: 'unsure' },
    { id: 'L-null-meta', channel: 'whatsapp', method: 'keyword', rawMeta: null, want: 'unsure' },
    { id: 'L-obj-snippet', channel: 'whatsapp', method: 'keyword', meta: { snippet: { text: 'BONA-W003' } }, want: 'unsure' },
    { id: 'L-arr-snippet', channel: 'whatsapp', method: 'time_window', meta: { snippet: ['BONA-012'] }, want: 'unsure' },
    { id: 'L-no-tp', channel: 'whatsapp', method: 'keyword', noTouchpoint: true, want: 'unsure' },
    { id: 'L-manual', channel: 'manual', method: 'phone', snippet: 'Called about the villas', want: 'unsure' },
    { id: 'L-ref-legacy', channel: 'whatsapp', method: 'ref', legacy: 'lead-2025-019', snippet: 'Ref K7Q2XR', want: 'in' },
  ];
  const T0 = 1_757_140_000_000;
  const createdOf = (i) => T0 + i * 1000;
  const insLead = seed.prepare('INSERT INTO leads (lead_id, created, updated, channel, match_method, legacy_id, stage, first_reply_ts) VALUES (?,?,?,?,?,?,?,?)');
  const insTp = seed.prepare('INSERT INTO touchpoints (id, lead_id, ts, channel, event_type, meta) VALUES (?,?,?,?,?,?)');
  cases.forEach((c, i) => {
    insLead.run(c.id, createdOf(i), createdOf(i) + 1, c.channel, c.method, c.legacy ?? null, 'new', i % 2 ? createdOf(i) + 60_000 : null);
    const meta = 'rawMeta' in c ? c.rawMeta
      : JSON.stringify(c.meta ?? { match_method: c.method, ref: null, session_id: null, event_id: null, ad_meta: c.adMeta ?? null, snippet: c.snippet ?? null });
    if (!c.noTouchpoint) insTp.run(`tp-${c.id}`, c.id, createdOf(i), c.channel, 'lead_created', meta);
    if (c.later) insTp.run(`tp-${c.id}-2`, c.id, createdOf(i) + 5000, c.channel, 'inbound_message', JSON.stringify({ snippet: c.later }));
    if (c.laterMeta) insTp.run(`tp-${c.id}-3`, c.id, createdOf(i) + 6000, c.channel, 'inbound_message', JSON.stringify(c.laterMeta));
  });
  const snapshot = (db) => db.prepare('SELECT * FROM leads ORDER BY lead_id').all().map((r) => ({ ...r }));
  const countOf = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  const before = snapshot(seed);
  const touchpointsBefore = countOf(seed, 'touchpoints');
  seed.close();

  const a = openDb(file);
  assert.equal(a.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  // Every leads column added after v3: v4, v6 and v8 (the file goes all the way up).
  const added = ['inbox_state', 'inbox_since', 'handler_user_id', 'last_msg_ts', 'needs_human', 'history_from', 'chat_rev', 'dana_off', 'dana_test', 'dana_chat_id', 'dana_chat_ts', 'dana_introduced', 'last_human_out_ts',
    'inbox_via', 'dana_hold_until', 'dana_hold_reason'];
  const after = snapshot(a.db);
  assert.equal(after.length, before.length, 'no lead is added or lost');
  assert.equal(countOf(a.db, 'touchpoints'), touchpointsBefore);
  assert.deepEqual(after.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !added.includes(k)))), before, 'every v3 column is untouched');
  cases.forEach((c, i) => {
    const row = a.getLead(c.id);
    assert.equal(row.inbox_state, c.want, c.id);
    assert.equal(row.inbox_since, c.want === 'in' ? createdOf(i) : null, `${c.id}: in since the lead was created, and only if in`);
    // The durable history floor: what an automatic join keeps, the 24 h before it joined.
    assert.equal(row.history_from, c.want === 'in' ? createdOf(i) - 86_400_000 : null, `${c.id}: its history floor`);
    assert.equal(row.needs_human, 0, c.id);
    assert.equal(row.handler_user_id, null, c.id);
    assert.equal(row.last_msg_ts, null, c.id);
    assert.equal(row.chat_rev, 0, `${c.id}: its chat revision starts at 0`);
  });
  for (const table of ['wa_messages', 'wa_outbox', 'inbox_reads', 'wa_gaps', 'inbox_candidates']) assert.equal(countOf(a.db, table), 0, table);

  // The owner moves one guess in and rules one certain lead out. Reopening must not run
  // the v4 placement again and undo either.
  a.updateLead('L-kw-word', { inbox_state: 'in', inbox_since: T0 + 99_000 });
  a.updateLead('L-ref', { inbox_state: 'out', inbox_since: null });
  a.close();
  const b = openDb(file);
  assert.equal(b.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION, 'reopening an up-to-date file is a no-op');
  assert.equal(b.getLead('L-kw-word').inbox_state, 'in');
  assert.equal(b.getLead('L-kw-word').inbox_since, T0 + 99_000);
  assert.equal(b.getLead('L-ref').inbox_state, 'out');
  assert.equal(b.getLead('L-ref').inbox_since, null);
  b.close();
  cleanup();
});

test('a v4 step that fails part-way leaves a clean v3 file, and a retry upgrades it', () => {
  // v4 is several statements (ALTERs, CREATEs, then two UPDATEs over existing leads). If
  // the last of them fails, the ALTERs and CREATEs before it must go too — a half-migrated
  // file at user_version 3 would crash the retry on "duplicate column". The trigger makes
  // the placement UPDATE fail after every ALTER and CREATE has already run.
  const { file, cleanup } = tmp();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const seed = new DatabaseSync(file);
  migrate(seed, { upTo: 3 });
  const insLead = seed.prepare('INSERT INTO leads (lead_id, created, updated, channel, match_method) VALUES (?,?,?,?,?)');
  const insTp = seed.prepare('INSERT INTO touchpoints (id, lead_id, ts, channel, event_type, meta) VALUES (?,?,?,?,?,?)');
  insLead.run('L-ref', 1000, 1001, 'whatsapp', 'ref');
  insTp.run('tp-ref', 'L-ref', 1000, 'whatsapp', 'lead_created', JSON.stringify({ snippet: 'Hello\nRef K7Q2XR' }));
  insLead.run('L-kw', 2000, 2001, 'whatsapp', 'keyword');
  insTp.run('tp-kw', 'L-kw', 2000, 'whatsapp', 'lead_created', JSON.stringify({ snippet: 'I saw Bona on Instagram' }));
  seed.exec("CREATE TRIGGER t BEFORE UPDATE ON leads BEGIN SELECT RAISE(ABORT,'x'); END");
  seed.close();

  assert.throws(() => openDb(file), { message: 'x' }, 'the v4 placement UPDATE hits the trigger');
  // SQLite deletes the WAL file when the last connection to the file closes, so a WAL
  // file left behind means the failed open kept its handle.
  assert.equal(fs.existsSync(`${file}-wal`), false, 'a failed open closes the connection it opened');

  const check = new DatabaseSync(file);
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, 3, 'still v3');
  assert.ok(!check.prepare('PRAGMA table_info(leads)').all().some((c) => c.name === 'inbox_state'), 'the ALTERs were rolled back');
  assert.ok(!check.prepare('PRAGMA table_info(leads)').all().some((c) => c.name === 'chat_rev'), 'chat_rev too');
  assert.equal(check.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'wa_messages'").get().n, 0, 'the CREATEs were rolled back');
  assert.equal(check.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'inbox_candidates'").get().n, 0, 'the candidates table too');
  assert.equal(check.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 2, 'no lead lost');
  check.exec('DROP TRIGGER t');
  check.close();

  const a = openDb(file);
  assert.equal(a.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION, 'the retry upgrades the file');
  assert.equal(a.getLead('L-ref').inbox_state, 'in');
  assert.equal(a.getLead('L-ref').inbox_since, 1000);
  assert.equal(a.getLead('L-ref').history_from, 1000 - 86_400_000);
  assert.equal(a.getLead('L-kw').inbox_state, 'unsure');
  assert.equal(a.getLead('L-kw').inbox_since, null);
  assert.equal(a.getLead('L-kw').history_from, null);
  assert.deepEqual([a.getLead('L-ref').chat_rev, a.getLead('L-kw').chat_rev], [0, 0], 'and every lead has its chat revision, at 0');
  a.close();
  cleanup();
});

test('insertLead and updateLead carry the inbox columns', () => {
  const s = openDb(':memory:');
  assert.equal(s.insertLead({ lead_id: 'L0', created: 1, updated: 1 }).chat_rev, 0, 'a new lead starts at chat revision 0');
  const l = s.insertLead({
    lead_id: 'L1', created: 1, updated: 1, wa_jid: '966500000001@s.whatsapp.net',
    inbox_state: 'in', inbox_since: 1, handler_user_id: 'USR-1', last_msg_ts: 7, needs_human: true, history_from: -5,
  });
  assert.deepEqual([l.inbox_state, l.inbox_since, l.handler_user_id, l.last_msg_ts, l.needs_human, l.history_from], ['in', 1, 'USR-1', 7, 1, -5]);
  assert.equal(s.updateLead('L1', { inbox_state: 'out', inbox_since: null, handler_user_id: null, last_msg_ts: null, needs_human: false, history_from: null }), true);
  const after = s.getLead('L1');
  assert.deepEqual([after.inbox_state, after.inbox_since, after.handler_user_id, after.last_msg_ts, after.needs_human, after.history_from], ['out', null, null, null, 0, null]);
  s.close();
});

test('newId is prefix, base-36 time and twelve hex characters', () => {
  const id = newId('ev');
  assert.match(id, /^ev-[0-9a-z]{6,10}-[0-9a-f]{12}$/);
  assert.notEqual(id, newId('ev'));
  assert.deepEqual(STAGES, ['new', 'contacted', 'qualified', 'viewing', 'offer', 'negotiation', 'won', 'lost']);
  assert.deepEqual(FANOUT_DESTS, ['meta', 'ga4', 'snap', 'tiktok']);
});

test('newId: many ids made in one frozen millisecond never clash (CI runs 282 and 289: two ids in one ms did)', (t) => {
  t.mock.method(Date, 'now', () => 1_766_400_000_000);
  const ids = new Set();
  for (let i = 0; i < 20_000; i++) ids.add(newId('task'));
  assert.equal(ids.size, 20_000);
  for (const id of ids) assert.match(id, /^task-[0-9a-z]{6,10}-[0-9a-f]{12}$/);
});

/* ---------------- sessions ---------------- */

test('a session keeps its first touch and moves its last touch, count and consent', () => {
  const s = openDb(':memory:');
  const first = touch();
  s.upsertSession({
    session_id: 'mf3k2a-7b1c', anon_id: 'a'.repeat(32), ref: 'K7Q2XR', started: 1000, last_seen: 1000, pages: 1, locale: 'en',
    first_touch: first, last_touch: first, fbp: 'fb.1.1', fbc: 'fb.1.2', ga_client_id: '1.2', ga_session_id: '3',
    ip: '1.2.3.4', ua: 'UA', country: 'SA', consent_analytics: false, consent_ads: false,
  });
  const later = touch({ ts: 2000, utm_campaign: 'villas_oct', referrer: 'https://www.google.com/' });
  s.upsertSession({ session_id: 'mf3k2a-7b1c', anon_id: 'a'.repeat(32), started: 2000, last_seen: 2000, pages: 1, last_touch: later, consent_analytics: true, consent_ads: true, ua: 'UA2' });
  const row = s.getSession('mf3k2a-7b1c');
  assert.equal(row.started, 1000, 'the start never moves');
  assert.equal(row.last_seen, 2000);
  assert.equal(row.pages, 2, 'pages count up');
  assert.deepEqual(row.first_touch, first, 'first touch is never overwritten');
  assert.deepEqual(row.last_touch, later);
  assert.equal(row.consent_analytics, 1);
  assert.equal(row.consent_ads, 1);
  assert.equal(row.ref, 'K7Q2XR');
  assert.equal(row.fbp, 'fb.1.1', 'ids the second call did not send are kept');
  assert.equal(row.ua, 'UA2', 'ids the second call did send are updated');
  assert.equal(s.getSessionByRef('k7q2xr').session_id, 'mf3k2a-7b1c', 'ref lookup is case-blind');
  assert.equal(s.getSession('nope'), null);
  assert.equal(s.getSessionByRef('ZZZZZZ'), null);
  s.close();
});

test('a ref that another session already owns is not stolen — the newer session simply has none', () => {
  const s = openDb(':memory:');
  s.upsertSession({ session_id: 'first0', anon_id: 'a'.repeat(32), ref: 'K7Q2XR', started: 1, last_seen: 1 });
  s.upsertSession({ session_id: 'second', anon_id: 'b'.repeat(32), ref: 'K7Q2XR', started: 2, last_seen: 2 });
  assert.equal(s.getSession('second').ref, null);
  assert.equal(s.getSessionByRef('K7Q2XR').session_id, 'first0');
  // …and a session that had no ref picks one up on a later call.
  s.upsertSession({ session_id: 'second', anon_id: 'b'.repeat(32), ref: 'ABCDEF', started: 3, last_seen: 3 });
  assert.equal(s.getSession('second').ref, 'ABCDEF');
  s.close();
});

/* ---------------- events ---------------- */

test('events insert once per event_id and can be read back by session, by name and by time', () => {
  const s = openDb(':memory:');
  const base = { anon_id: 'a'.repeat(32), session_id: 'sess-1', listing_id: 'BONA-W003', path: '/p/', props: { cta: 'x' }, src_first: touch(), src_last: touch(), ip: '1.1.1.1', ua: 'UA', country: 'SA' };
  assert.equal(s.insertEvent({ event_id: 'ev-1', ts: 100, name: 'page_view', ...base }), true);
  assert.equal(s.insertEvent({ event_id: 'ev-1', ts: 100, name: 'page_view', ...base }), false, 'a retry is ignored');
  assert.equal(s.insertEvent({ event_id: 'ev-2', ts: 200, name: 'whatsapp_click', ...base }), true);
  assert.equal(s.insertEvent({ event_id: 'ev-3', ts: 300, name: 'whatsapp_click', ...base, session_id: 'sess-2' }), true);
  const forSession = s.eventsForSession('sess-1');
  assert.deepEqual(forSession.map((e) => e.event_id), ['ev-1', 'ev-2']);
  assert.deepEqual(forSession[0].props, { cta: 'x' });
  assert.equal(forSession[0].src_last.utm_campaign, 'villas_sep');
  assert.deepEqual(s.recentEvents({ name: 'whatsapp_click', sinceTs: 150, untilTs: 250 }).map((e) => e.event_id), ['ev-2']);
  assert.deepEqual(s.recentEvents({ name: 'whatsapp_click', sinceTs: 0 }).map((e) => e.event_id), ['ev-3', 'ev-2'], 'newest first');
  assert.equal(s.getEvent('ev-2').name, 'whatsapp_click');
  assert.equal(s.getEvent('nope'), null);
  s.close();
});

/* ---------------- leads ---------------- */

test('leads round-trip, are found by phone or jid, and update without losing fields', () => {
  const s = openDb(':memory:');
  const lead = s.insertLead({
    lead_id: 'LEAD-20260906-abcd1234', created: 1, updated: 1, phone_e164: '966593296933', wa_jid: '966593296933@s.whatsapp.net', wa_lid: '1234@lid',
    name: 'Sara', channel: 'whatsapp', source: 'meta', medium: 'paid', campaign: 'villas_sep', campaign_id: '1203', content: 'reels',
    click_ids: { fbclid: 'x' }, ref: 'K7Q2XR', match_method: 'ref', session_id: 'sess-1', anon_id: 'a'.repeat(32), listing_id: 'BONA-W003',
    first_touch: touch(), last_touch: touch(), interest: 'villa', budget: '8m', timeline: 'soon', district: 'Al Shati', language: 'ar', notes: 'evenings',
    stage: 'new', stage_ts: 1, consent_ads: true, consent_analytics: true,
  });
  assert.equal(lead.lead_id, 'LEAD-20260906-abcd1234');
  assert.deepEqual(s.getLead('LEAD-20260906-abcd1234').click_ids, { fbclid: 'x' });
  assert.equal(s.getLeadByPhone('966593296933').name, 'Sara');
  assert.equal(s.getLeadByPhone('0593296933'), null, 'callers normalise before they ask');
  assert.equal(s.getLeadByJid('966593296933@s.whatsapp.net').name, 'Sara');
  assert.equal(s.getLeadByJid('1234@lid').name, 'Sara', 'the lid alias finds the same person');
  assert.equal(s.getLeadByJid('nope@lid'), null);
  s.updateLead('LEAD-20260906-abcd1234', { budget: '9m', updated: 5, not_a_column: 'x' });
  const after = s.getLead('LEAD-20260906-abcd1234');
  assert.equal(after.budget, '9m');
  assert.equal(after.name, 'Sara');
  assert.equal(after.updated, 5);
  assert.throws(() => s.insertLead({ lead_id: 'LEAD-2', phone_e164: '966593296933', created: 2, updated: 2 }), /UNIQUE/, 'one phone, one lead');
  s.close();
});

test('listLeads filters by stage and by a search term', () => {
  const s = openDb(':memory:');
  s.insertLead({ lead_id: 'L1', created: 1, updated: 1, phone_e164: '966500000001', name: 'Sara Ahmed', stage: 'new', stage_ts: 1 });
  s.insertLead({ lead_id: 'L2', created: 2, updated: 2, phone_e164: '966500000002', name: 'Omar', stage: 'viewing', stage_ts: 2, notes: 'wants Al Shati' });
  s.insertLead({ lead_id: 'L3', created: 3, updated: 3, wa_jid: 'x@lid', name: 'Nobody', stage: 'lost', stage_ts: 3 });
  assert.deepEqual(s.listLeads().map((l) => l.lead_id), ['L3', 'L2', 'L1'], 'newest first');
  assert.deepEqual(s.listLeads({ stage: 'viewing' }).map((l) => l.lead_id), ['L2']);
  assert.deepEqual(s.listLeads({ q: 'shati' }).map((l) => l.lead_id), ['L2']);
  assert.deepEqual(s.listLeads({ q: '0000001' }).map((l) => l.lead_id), ['L1']);
  assert.deepEqual(s.listLeads({ limit: 1 }).map((l) => l.lead_id), ['L3']);
  s.close();
});

test('touchpoints and stage history accumulate on a lead', () => {
  const s = openDb(':memory:');
  s.insertLead({ lead_id: 'L1', created: 1, updated: 1, phone_e164: '966500000001', stage: 'new', stage_ts: 1 });
  const tp = s.addTouchpoint({ lead_id: 'L1', ts: 10, channel: 'whatsapp', event_type: 'lead_created', source: 'meta', medium: 'paid', campaign: 'villas_sep', campaign_id: '1203', listing_id: 'BONA-W003', meta: { ref: 'K7Q2XR' } });
  assert.match(tp.id, /^tp-/);
  s.addTouchpoint({ id: 'tp-custom', lead_id: 'L1', ts: 20, channel: 'whatsapp', event_type: 'inbound_message' });
  const tps = s.touchpointsForLead('L1');
  assert.deepEqual(tps.map((t) => t.event_type), ['lead_created', 'inbound_message']);
  assert.deepEqual(tps[0].meta, { ref: 'K7Q2XR' });

  const h = s.setStage('L1', 'viewing', { actor: 'owner', note: 'Sat 4pm', now: 30 });
  assert.equal(h.stage, 'viewing');
  s.setStage('L1', 'won', { actor: 'owner', valueSar: 6700000, now: 40 });
  const lead = s.getLead('L1');
  assert.equal(lead.stage, 'won');
  assert.equal(lead.stage_ts, 40);
  assert.equal(lead.value_sar, 6700000);
  assert.equal(lead.updated, 40);
  assert.deepEqual(s.stageHistory('L1').map((r) => [r.stage, r.actor, r.note]), [['viewing', 'owner', 'Sat 4pm'], ['won', 'owner', null]]);
  assert.throws(() => s.setStage('L1', 'closed', {}), /stage/);
  assert.throws(() => s.setStage('nope', 'won', {}), /lead/);
  s.close();
});

/* ---------------- fan-out ---------------- */

test('fan-out rows are queued once per destination, come due in order, and record their outcome', () => {
  const s = openDb(':memory:');
  assert.equal(s.enqueueFanout('ev-1', ['meta', 'ga4', 'snap'], { now: 100 }), 3);
  assert.equal(s.enqueueFanout('ev-1', ['meta'], { now: 100 }), 0, 'already queued');
  assert.throws(() => s.enqueueFanout('ev-2', ['pinterest']), /dest/);
  assert.equal(s.dueFanout(99).length, 0, 'nothing is due before it was queued');
  assert.deepEqual(s.dueFanout(100).map((r) => r.dest), ['meta', 'ga4', 'snap']);
  s.markFanout('ev-1', 'meta', { status: 'sent', attempts: 1, response: '{"events_received":1}' });
  s.markFanout('ev-1', 'ga4', { status: 'pending', attempts: 1, nextAt: 5000, lastError: 'http_500' });
  s.markFanout('ev-1', 'snap', { status: 'skipped', attempts: 0, lastError: 'no_consent' });
  assert.deepEqual(s.dueFanout(100), []);
  const retry = s.dueFanout(5000);
  assert.equal(retry.length, 1);
  assert.equal(retry[0].dest, 'ga4');
  assert.equal(retry[0].attempts, 1);
  assert.equal(retry[0].last_error, 'http_500');
  assert.deepEqual(s.fanoutCounts(), { pending: 1, sent: 1, failed: 0, skipped: 1 });
  assert.throws(() => s.markFanout('ev-1', 'ga4', { status: 'lost' }), /status/);
  s.close();
});

/* ---------------- dashboard auth ---------------- */

test('a dashboard session is checked by token hash and can be deleted or expire', () => {
  const s = openDb(':memory:');
  s.createAuthSession('tok_secret', { now: 1000, ttlMs: 30 * 86_400_000, ua: 'UA', userId: 'USR-1' });
  assert.equal(s.checkAuthSession('tok_secret', { now: 2000 }).ua, 'UA');
  assert.equal(s.checkAuthSession('tok_other', { now: 2000 }), null);
  assert.equal(s.checkAuthSession('tok_secret', { now: 1000 + 31 * 86_400_000 }), null, 'expired');
  s.createAuthSession('tok_two', { now: 1000, ttlMs: 1000, userId: 'USR-1' });
  assert.throws(() => s.createAuthSession('tok_three', { now: 1000, ttlMs: 1000 }), /userId/, 'a session always names its person');
  assert.equal(s.deleteAuthSession('tok_two'), true);
  assert.equal(s.deleteAuthSession('tok_two'), false);
  assert.ok(!s.db.prepare('SELECT token_hash FROM auth_sessions').all().some((r) => r.token_hash.includes('tok_')), 'tokens are stored hashed');
  s.close();
});

/* ---------------- WhatsApp poller state, spend ---------------- */

test('the poller cursor and the seen-set persist, and old keys are pruned', () => {
  const s = openDb(':memory:');
  assert.equal(s.waCursorGet('abdulaziz-personal'), null);
  s.waCursorSet('abdulaziz-personal', { lastTs: 100, lastRun: 110, unmatched: 3 });
  s.waCursorSet('abdulaziz-personal', { lastTs: 200, lastRun: 210, unmatched: 4 });
  assert.deepEqual(s.waCursorGet('abdulaziz-personal'), { instance: 'abdulaziz-personal', last_ts: 200, last_run: 210, unmatched: 4 });
  assert.equal(s.waSeenHas('k1'), false);
  assert.equal(s.waSeenAdd('k1', 100), true);
  assert.equal(s.waSeenAdd('k1', 100), false);
  s.waSeenAdd('k2', 500);
  assert.equal(s.waSeenHas('k1'), true);
  assert.equal(s.pruneWaSeen(300), 1);
  assert.equal(s.waSeenHas('k1'), false);
  assert.equal(s.waSeenHas('k2'), true);
  s.close();
});

test('ad spend upserts per day, platform and campaign', () => {
  const s = openDb(':memory:');
  s.upsertSpend({ day: '2026-09-01', platform: 'meta', campaign_id: '1203', campaign_name: 'villas_sep', spend_sar: 100, clicks: 10, impressions: 1000 });
  s.upsertSpend({ day: '2026-09-01', platform: 'meta', campaign_id: '1203', campaign_name: 'villas_sep', spend_sar: 120, clicks: 12, impressions: 1200 });
  s.upsertSpend({ day: '2026-09-02', platform: 'snap', campaign_id: 's1', campaign_name: 'snap_sep', spend_sar: 50, clicks: 5, impressions: 500 });
  const all = s.listSpend();
  assert.equal(all.length, 2);
  assert.equal(all.find((r) => r.platform === 'meta').spend_sar, 120, 'the later entry replaces the earlier one');
  assert.deepEqual(s.listSpend({ fromDay: '2026-09-02' }).map((r) => r.platform), ['snap']);
  assert.deepEqual(s.listSpend({ platform: 'meta' }).map((r) => r.day), ['2026-09-01']);
  s.close();
});

test('the latest schema keeps push_subscriptions, one row per endpoint, bound to a member and a session', () => {
  const s = openDb(':memory:');
  assert.ok(SCHEMA_VERSION >= 5, 'push_subscriptions arrived in v5 and stays');
  assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  const cols = s.db.prepare('PRAGMA table_info(push_subscriptions)').all().map((c) => c.name);
  assert.deepEqual(cols, ['id', 'user_id', 'endpoint', 'p256dh', 'auth', 'session_hash', 'created', 'updated', 'last_ok', 'fail_count']);
  const ins = s.db.prepare('INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, session_hash, created, updated) VALUES (?,?,?,?,?,?,?,?)');
  ins.run('P1', 'U1', 'https://fcm.googleapis.com/fcm/send/a', 'k', 'a', 'h', 1, 1);
  assert.throws(() => ins.run('P2', 'U2', 'https://fcm.googleapis.com/fcm/send/a', 'k', 'a', 'h', 1, 1), /UNIQUE/);
  assert.throws(() => ins.run(null, 'U2', 'https://fcm.googleapis.com/fcm/send/b', 'k', 'a', 'h', 1, 1), /NOT NULL/);
  assert.equal(s.db.prepare('SELECT fail_count FROM push_subscriptions WHERE id = ?').get('P1').fail_count, 0);
  const idx = s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'push_subscriptions' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  assert.deepEqual(idx, ['push_subscriptions_session', 'push_subscriptions_user']);
  s.close();
});

test('a v4 file upgrades to v5 with every lead, session, message and setting kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-v5-'));
  const file = path.join(dir, 'bona.db');
  const raw = new DatabaseSync(file);
  migrate(raw, { upTo: 4 });
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 4);
  raw.prepare("INSERT INTO leads (lead_id, created, updated, phone_e164, channel, stage, inbox_state, chat_rev) VALUES ('L1', 1, 1, '966500000001', 'whatsapp', 'new', 'in', 3)").run();
  raw.prepare("INSERT INTO auth_sessions (token_hash, created, expires, ua, user_id) VALUES ('h1', 1, 9e15, 'ua', 'U1')").run();
  raw.prepare("INSERT INTO wa_messages (key_id, lead_id, jid, direction, sender_kind, text, ts) VALUES ('K1', 'L1', 'j', 'in', 'client', 'hi', 1)").run();
  raw.prepare("INSERT INTO settings (key, value) VALUES ('inbox_replies', '1')").run();
  raw.close();
  const s = openDb(file);
  assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.equal(s.db.prepare('SELECT chat_rev FROM leads WHERE lead_id = ?').get('L1').chat_rev, 3);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM auth_sessions').get().n, 1);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM wa_messages').get().n, 1);
  assert.equal(s.db.prepare("SELECT value FROM settings WHERE key = 'inbox_replies'").get().value, '1');
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM push_subscriptions').get().n, 0);
  s.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('tokenHash is the hash auth_sessions keeps for a session token', () => {
  const s = openDb(':memory:');
  const token = 'ab'.repeat(16);
  s.createAuthSession(token, { userId: 'U1' });
  assert.ok(s.db.prepare('SELECT 1 FROM auth_sessions WHERE token_hash = ?').get(tokenHash(token)));
  assert.match(tokenHash(token), /^[0-9a-f]{64}$/);
  assert.equal(tokenHash(null), tokenHash(''), 'a missing token hashes as the empty string and never throws');
  s.close();
});

test('v6: the Dana columns, and last_human_out_ts backfilled from the newest human outbound of each in chat', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-v6-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'bona.db');
  const raw = new DatabaseSync(file);
  migrate(raw, { upTo: 5 });
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 5, 'a genuine v5 file');
  raw.prepare(`INSERT INTO leads (lead_id, created, updated, phone_e164, channel, stage, inbox_state) VALUES
    ('L1',1,1,'966500000001','whatsapp','new','in'), ('L2',1,1,'966500000002','whatsapp','new','in'), ('L3',1,1,'966500000003','whatsapp','new','unsure')`).run();
  const ins = raw.prepare('INSERT INTO wa_messages (key_id, lead_id, direction, sender_kind, text, ts) VALUES (?,?,?,?,?,?)');
  ins.run('K1', 'L1', 'out', 'owner_number', 'hi', 1000);
  ins.run('K2', 'L1', 'out', 'staff', 'later', 5000);
  ins.run('K3', 'L1', 'out', 'dana', 'dana said', 9000);
  ins.run('K4', 'L1', 'in', 'client', 'q', 7000);
  ins.run('K5', 'L3', 'out', 'owner_number', 'x', 3000);
  raw.close();

  let s;
  try {
    s = openDb(file);
    assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    const cols = s.db.prepare('PRAGMA table_info(leads)').all().map((c) => c.name);
    for (const c of ['dana_off', 'dana_test', 'dana_chat_id', 'dana_chat_ts', 'dana_introduced', 'last_human_out_ts']) assert.ok(cols.includes(c), c);
    assert.ok(s.db.prepare('PRAGMA table_info(wa_outbox)').all().some((c) => c.name === 'covers_ts'), "wa_outbox.covers_ts: what a Dana send answers");
    const l1 = s.getLead('L1');
    assert.equal(l1.last_human_out_ts, 5000, "the newest staff/owner message — never Dana's");
    assert.deepEqual([l1.dana_off, l1.dana_test, l1.dana_chat_id, l1.dana_chat_ts, l1.dana_introduced], [0, 0, null, null, 0]);
    assert.equal(s.getLead('L2').last_human_out_ts, null, 'nothing human stored');
    assert.equal(s.getLead('L3').last_human_out_ts, null, 'only in chats are backfilled');
    assert.equal(s.updateLead('L1', { dana_off: 1, dana_test: 1, dana_chat_id: 'chat_1', dana_chat_ts: 10, dana_introduced: 1, last_human_out_ts: 20 }), true, 'every new column is writable through updateLead');
    assert.deepEqual(Object.fromEntries(['dana_off', 'dana_test', 'dana_chat_id', 'dana_chat_ts', 'dana_introduced', 'last_human_out_ts'].map((k) => [k, s.getLead('L1')[k]])),
      { dana_off: 1, dana_test: 1, dana_chat_id: 'chat_1', dana_chat_ts: 10, dana_introduced: 1, last_human_out_ts: 20 });
    for (const col of ['dana_off', 'dana_test', 'dana_introduced']) {
      assert.throws(() => s.db.prepare(`UPDATE leads SET ${col} = 2 WHERE lead_id = 'L1'`).run(), /CHECK/, `${col} is 0 or 1`);
    }
    s.close();
    s = openDb(file);
    assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION, 'opening again is a no-op');
    assert.equal(s.getLead('L1').dana_off, 1, 'the second open kept what was written');
  } finally {
    s?.close();
  }
});


test('v6 upgrades preserve inbox and leads; v7 receipt and task rows survive reopen',()=>{
 const {file,cleanup}=tmp();fs.mkdirSync(path.dirname(file),{recursive:true});const raw=new DatabaseSync(file);migrate(raw,{upTo:6});
 raw.prepare("INSERT INTO leads(lead_id,created,updated,stage,inbox_state) VALUES('old-lead',1,2,'new','in')").run();raw.close();
 let db=openDb(file);assert.equal(db.getLead('old-lead').inbox_state,'in');
 db.db.prepare("INSERT INTO enquiry_receipts VALUES('evt-123456789','hash','old-lead',3,'sent')").run();
 db.db.prepare("INSERT INTO lead_tasks(task_id,lead_id,kind,source,status,created,updated) VALUES('task1','old-lead','handoff','test','open',3,3)").run();db.close();
 db=openDb(file);assert.equal(db.getLead('old-lead').updated,2);assert.equal(db.db.prepare('SELECT COUNT(*) n FROM enquiry_receipts').get().n,1);assert.equal(db.db.prepare('SELECT COUNT(*) n FROM lead_tasks').get().n,1);db.close();cleanup();
});


test('BEGIN IMMEDIATE lock timeout never poisons later transaction rollback',()=>{
 const {file,cleanup}=tmp();const a=openDb(file);const b=openDb(file);try{
  b.db.exec('PRAGMA busy_timeout=1');a.db.exec('BEGIN IMMEDIATE');
  assert.throws(()=>b.transaction(()=>{}, {immediate:true}),/locked/);a.db.exec('ROLLBACK');
  assert.throws(()=>b.transaction(()=>{b.insertLead({lead_id:'must-rollback',created:1,updated:1});throw Error('rollback proof');}),/rollback proof/);
  assert.equal(b.getLead('must-rollback'),null);b.transaction(()=>b.insertLead({lead_id:'committed',created:1,updated:1}),{immediate:true});assert.ok(b.getLead('committed'));
 }finally{a.close();b.close();cleanup();}
});

/* ---------------- v8: own-number inbox, holds, media, the reply guard, owner notes, viewing bookings ---------------- */

const V8_LEAD_COLUMNS = ['inbox_via', 'dana_hold_until', 'dana_hold_reason'];
const V8_OUTBOX_COLUMNS = ['media_kind', 'guarded'];
const NOTE_KINDS = ['new_client', 'handover', 'booking', 'stopped', 'summary', 'command', 'alert', 'mail'];
const NOTE_STATUSES = ['queued', 'sent', 'failed', 'uncertain', 'merged', 'dropped'];
const BOOKING_STATUSES = ['booked', 'cancel_pending', 'cancelled', 'done'];
const CLIENT_JID = '966500000001@s.whatsapp.net';
const OWNER_JID = '966500000009@s.whatsapp.net';
/** What v9 (Bona Reach, after v8) adds: openDb runs the whole chain, so the v8 tests see these too and set them aside. */
const V9_OUTBOX_COLUMNS = ['origin'];
const V9_TABLES = ['reach_contacts', 'reach_days', 'reach_needs'];
/** What v11 (passkeys, 2026-12-13 spec §3.1) adds: a table, and a column on users. Earlier steps' tests leave them out. */
const V11_TABLES = ['passkeys'];
/** What v12 (the Calls page, 2026-12-13) adds: one table. Earlier steps' tests leave it out. */
const V12_TABLES = ['calls', 'calls_deleted'];
const V11_USER_COLUMNS = ['webauthn_id'];
/** What v13 (easy staff sign-in, 2026-12-13) adds: seven tables and five session columns. Earlier steps' tests leave them out. */
const V13_TABLES = ['known_devices', 'linked_identities', 'oauth_states', 'qr_logins', 'signin_alerts', 'signin_emails', 'signin_events'];
const V13_SESSION_COLUMNS = ['sid', 'method', 'device_hash', 'device_label', 'last_used'];
/** What v14 (the Claude app, 2026-12-16) adds: one table (and the ai_ views, which dumpTables does not read). */
const V14_TABLES = ['mcp_action_log'];
/** What v16 (files and the property picker in the inbox, 2026-12-21) adds: two tables and one wa_outbox column. Earlier steps' tests leave them out. */
const V16_TABLES = ['chat_files', 'chat_property_files'];
const V16_OUTBOX_COLUMNS = ['attach_id', 'staff_media'];
const NOT_EARLIER = [...V11_TABLES, ...V12_TABLES, ...V13_TABLES, ...V14_TABLES, ...V16_TABLES, 'sqlite_sequence'];

/** Every row of every table, in rowid order: what a migration must leave exactly as it found it. */
function dumpTables(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  return Object.fromEntries(tables.map((name) => [name, db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all().map((r) => ({ ...r }))]));
}

const withoutColumns = (rows, cols) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !cols.includes(k))));

/** A file the bona-api of today (v7) would leave: the real chain stopped at 7, with rows the inbox, Dana, tasks and the team write. */
function v7File(t) {
  const { file, cleanup } = tmp();
  t.after(cleanup);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const seed = new DatabaseSync(file);
  seed.exec('PRAGMA foreign_keys=ON');
  migrate(seed, { upTo: 7 });
  assert.equal(seed.prepare('PRAGMA user_version').get().user_version, 7, 'a genuine v7 file');
  assert.ok(!seed.prepare('PRAGMA table_info(leads)').all().some((c) => c.name === 'inbox_via'), 'no v8 column yet');
  seed.exec(`
    INSERT INTO users (user_id, name, phone_e164, wa_jid, role, active, created) VALUES ('USR-1', 'Owner', '966500000009', '${OWNER_JID}', 'owner', 1, 1);
    INSERT INTO settings (key, value, updated, updated_by) VALUES ('dana_enabled', '1', 5, 'USR-1');
    INSERT INTO audit_log (id, ts, user_id, action, target, meta) VALUES ('A-1', 6, 'USR-1', 'setting', 'dana_enabled', '{"value":"1"}');
    INSERT INTO leads (lead_id, created, updated, phone_e164, wa_jid, name, channel, match_method, stage, stage_ts, inbox_state, inbox_since,
                       history_from, needs_human, chat_rev, dana_off, dana_introduced, last_human_out_ts, last_msg_ts, dana_chat_id, dana_chat_ts)
      VALUES ('L-in', 1000, 2000, '966500000001', '${CLIENT_JID}', 'Client One', 'whatsapp', 'ref', 'new', 1000, 'in', 1000,
              -85399000, 1, 4, 0, 1, 1500, 1900, 'chat_1', 1200),
             ('L-unsure', 3000, 3000, '966500000002', '966500000002@s.whatsapp.net', NULL, 'whatsapp', 'keyword', 'contacted', 3000, 'unsure', NULL,
              NULL, 0, 0, 1, 0, NULL, NULL, NULL, NULL),
             ('L-form', 4000, 4000, '966500000003', NULL, 'Form Client', 'form', 'form', NULL, NULL, NULL, NULL,
              NULL, 0, 0, 0, 0, NULL, NULL, NULL, NULL);
    INSERT INTO touchpoints (id, lead_id, ts, channel, event_type, meta) VALUES ('tp-1', 'L-in', 1000, 'whatsapp', 'lead_created', '{"snippet":"Ref K7Q2XR"}');
    INSERT INTO wa_messages (key_id, lead_id, jid, direction, sender_kind, text, ts) VALUES
      ('K-in', 'L-in', '${CLIENT_JID}', 'in', 'client', 'Is BONA-W003 still available?', 1100),
      ('K-dana', 'L-in', '${CLIENT_JID}', 'out', 'dana', 'Yes, it is.', 1200),
      ('K-staff', 'L-in', '${CLIENT_JID}', 'out', 'staff', 'Hello from the team.', 1500);
    INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, key_id, created, updated, error, covers_ts) VALUES
      ('S-dana', 'L-in', '${CLIENT_JID}', 'Yes, it is.', NULL, 'dana', 'accepted', 'K-dana', 1200, 1201, NULL, 1100),
      ('S-code', NULL, '${OWNER_JID}', NULL, 'USR-1', 'code', 'accepted', 'K-code', 1300, 1301, NULL, NULL),
      ('S-note', NULL, '${OWNER_JID}', 'Bona — new enquiry', NULL, 'note', 'failed', NULL, 1400, 1401, 'http_500', NULL),
      ('S-staff', 'L-in', '${CLIENT_JID}', 'Hello from the team.', 'USR-1', 'staff', 'accepted', 'K-staff', 1500, 1501, NULL, NULL);
    INSERT INTO enquiry_receipts (event_id, payload_hash, lead_id, created, notify_status) VALUES ('evt-1', 'hash', 'L-form', 4000, 'sent');
    INSERT INTO lead_tasks (task_id, lead_id, kind, source, reason, details, status, due_ts, created, updated) VALUES
      ('task-viewing', 'L-in', 'viewing', 'dana', NULL, '{"listing_id":"BONA-W003"}', 'requested', NULL, 1600, 1600),
      ('task-handoff', 'L-in', 'handoff', 'dana', 'asked for a person', '{}', 'open', NULL, 1700, 1700);
  `);
  const before = dumpTables(seed);
  seed.close();
  return { file, before };
}

test('v8: a v7 file opens as v8 with the inbox, hold, media and guard columns and the notes and bookings tables, and every v7 row is unchanged', (t) => {
  const { file, before } = v7File(t);
  const a = openDb(file);
  try {
    assert.ok(SCHEMA_VERSION >= 8);
    assert.equal(a.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    const info = (table) => a.db.prepare(`PRAGMA table_info(${table})`).all();
    const shape = (c) => [c.name, c.type, c.notnull, c.dflt_value];

    // leads: three nullable columns at the end, no default (NULL = joined by proof, no hold).
    assert.deepEqual(info('leads').slice(-3).map(shape), [['inbox_via', 'TEXT', 0, null], ['dana_hold_until', 'INTEGER', 0, null], ['dana_hold_reason', 'TEXT', 0, null]]);
    // wa_outbox: media keeps sender_kind 'dana' and is marked here; `guarded` is 0 unless the reply guard passed a brain turn.
    const outCols = info('wa_outbox').filter((c) => !V9_OUTBOX_COLUMNS.includes(c.name) && !V16_OUTBOX_COLUMNS.includes(c.name));
    assert.deepEqual(outCols.map((c) => c.name), ['send_id', 'lead_id', 'jid', 'text', 'user_id', 'sender_kind', 'status', 'key_id', 'created', 'updated', 'error', 'covers_ts', 'media_kind', 'guarded']);
    assert.deepEqual(outCols.slice(-2).map(shape), [['media_kind', 'TEXT', 0, null], ['guarded', 'INTEGER', 1, '0']]);

    // Nothing that was there moved: every table and row of the v7 file, less the new columns.
    const after = dumpTables(a.db);
    assert.deepEqual(Object.keys(after).filter((name) => !(name in before) && !V9_TABLES.includes(name) && !NOT_EARLIER.includes(name)), ['owner_notes', 'viewing_bookings'], 'two new tables, nothing else');
    for (const name of Object.keys(before)) {
      const added = name === 'leads' ? V8_LEAD_COLUMNS : name === 'wa_outbox' ? [...V8_OUTBOX_COLUMNS, ...V9_OUTBOX_COLUMNS, ...V16_OUTBOX_COLUMNS]
        : name === 'users' ? V11_USER_COLUMNS : name === 'auth_sessions' ? V13_SESSION_COLUMNS : [];
      assert.ok(before[name].length === after[name].length, `${name}: no row added or lost`);
      assert.deepEqual(withoutColumns(after[name], added), before[name], `${name}: every v7 row is unchanged`);
    }
    assert.ok(before.leads.length === 3 && before.wa_outbox.length === 4, 'the fixture has rows to keep');
    assert.deepEqual(after.leads.map((r) => V8_LEAD_COLUMNS.map((c) => r[c])), [[null, null, null], [null, null, null], [null, null, null]], 'no lead came by the new rules or is held');
    assert.deepEqual(after.wa_outbox.map((r) => [r.send_id, r.media_kind, r.guarded]),
      [['S-dana', null, 0], ['S-code', null, 0], ['S-note', null, 0], ['S-staff', null, 0]], 'every v7 send is text and was never guarded, Dana\'s included');
    assert.deepEqual([after.owner_notes, after.viewing_bookings], [[], []]);
    assert.throws(() => a.db.prepare("UPDATE wa_outbox SET guarded = 2 WHERE send_id = 'S-dana'").run(), /CHECK/, 'guarded is 0 or 1');
    assert.throws(() => a.db.prepare("UPDATE wa_outbox SET guarded = NULL WHERE send_id = 'S-dana'").run(), /NOT NULL/);

    // The new tables and their indexes.
    assert.deepEqual(info('owner_notes').map((c) => c.name), ['note_id', 'kind', 'lead_id', 'dedupe_key', 'due_ts', 'status', 'send_id', 'meta', 'created', 'updated']);
    assert.ok(!info('owner_notes').some((c) => /text|body|quote/.test(c.name)), 'a note is rendered at send time; its text is never stored');
    assert.deepEqual(info('viewing_bookings').map((c) => c.name), ['booking_id', 'lead_id', 'task_id', 'listing_id', 'start_ts', 'end_ts', 'event_id', 'status', 'client_told', 'created', 'updated']);
    const indexes = (table) => a.db.prepare(`PRAGMA index_list(${table})`).all().filter((i) => i.origin === 'c')
      .map((i) => [i.name, i.unique, i.partial, a.db.prepare(`PRAGMA index_info(${i.name})`).all().map((c) => c.name)]).sort();
    assert.deepEqual(indexes('owner_notes'), [['owner_notes_due', 0, 0, ['status', 'due_ts']]]);
    assert.deepEqual(indexes('viewing_bookings'), [['viewing_bookings_lead', 1, 1, ['lead_id']], ['viewing_bookings_slot', 1, 1, ['start_ts']]]);
    for (const name of ['viewing_bookings_lead', 'viewing_bookings_slot']) {
      assert.match(a.db.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(name).sql, /WHERE status = 'booked'$/, `${name} counts booked rows only`);
    }
    // No foreign key on either: a note or a booking outlives its lead (purge deletes the notes; a booking's event can still be cancelled).
    assert.deepEqual([a.db.prepare('PRAGMA foreign_key_list(owner_notes)').all(), a.db.prepare('PRAGMA foreign_key_list(viewing_bookings)').all()], [[], []]);

    // Every v7 CHECK, key and foreign key still holds.
    assert.throws(() => a.db.prepare("UPDATE wa_outbox SET text = '123456' WHERE send_id = 'S-code'").run(), /CHECK/, "a login code's row never holds its text");
    assert.throws(() => a.db.prepare("UPDATE wa_outbox SET sender_kind = 'client' WHERE send_id = 'S-staff'").run(), /CHECK/);
    assert.throws(() => a.db.prepare("UPDATE wa_outbox SET status = 'sent' WHERE send_id = 'S-staff'").run(), /CHECK/);
    assert.throws(() => a.db.prepare("UPDATE wa_messages SET sender_kind = 'staff' WHERE key_id = 'K-in'").run(), /CHECK/);
    assert.throws(() => a.updateLead('L-in', { inbox_state: 'maybe' }), /CHECK/);
    assert.throws(() => a.updateLead('L-in', { needs_human: 2 }), /CHECK/);
    assert.throws(() => a.updateLead('L-in', { dana_off: 2 }), /CHECK/);
    assert.throws(() => a.insertLead({ lead_id: 'L-twin', created: 1, updated: 1, phone_e164: '966500000001' }), /UNIQUE/, 'one phone, one lead');
    const task = a.db.prepare("INSERT INTO lead_tasks (task_id, lead_id, kind, source, status, created, updated) VALUES (?, ?, ?, 'dana', ?, 1, 1)");
    assert.throws(() => task.run('task-2', 'L-in', 'handoff', 'open'), /UNIQUE/, 'still one open hand-over per lead');
    assert.throws(() => task.run('task-3', 'L-in', 'call', 'open'), /CHECK/);
    assert.throws(() => task.run('task-4', 'L-nobody', 'followup', 'open'), /FOREIGN KEY/);
  } finally {
    a.close();
  }
});

test('v8 CHECKs: media is a document or nothing, guarded is 0 or 1, and owner notes and viewing bookings take only the kinds and statuses the design names', () => {
  const s = openDb(':memory:');
  try {
    const media = s.db.prepare('INSERT INTO wa_outbox (send_id, lead_id, jid, sender_kind, status, created, updated, media_kind) VALUES (?, ?, ?, ?, ?, 1, 1, ?)');
    media.run('S-doc', 'L1', CLIENT_JID, 'dana', 'pending', 'document');
    media.run('S-null', 'L1', CLIENT_JID, 'dana', 'pending', null);
    for (const kind of ['location', 'image', 'video', 'audio', 'Document', '']) {
      assert.throws(() => media.run(`S-${kind || 'blank'}`, 'L1', CLIENT_JID, 'dana', 'pending', kind), /CHECK/, `media_kind ${JSON.stringify(kind)}`);
    }
    assert.throws(() => media.run('S-doc-media', 'L1', CLIENT_JID, 'dana_media', 'pending', 'document'), /CHECK/, "media keeps sender_kind 'dana'; there is no media kind of sender");
    const plain = s.db.prepare('INSERT INTO wa_outbox (send_id, lead_id, jid, sender_kind, status, created, updated) VALUES (?, ?, ?, ?, ?, 1, 1)');
    plain.run('S-plain', 'L1', CLIENT_JID, 'staff', 'pending');
    assert.deepEqual({ ...s.db.prepare("SELECT media_kind, guarded FROM wa_outbox WHERE send_id = 'S-plain'").get() }, { media_kind: null, guarded: 0 }, 'a send that names neither is text and unguarded');
    const guard = s.db.prepare('INSERT INTO wa_outbox (send_id, lead_id, jid, sender_kind, status, created, updated, guarded) VALUES (?, ?, ?, ?, ?, 1, 1, ?)');
    guard.run('S-g0', 'L1', CLIENT_JID, 'dana', 'accepted', 0);
    guard.run('S-g1', 'L1', CLIENT_JID, 'dana', 'accepted', 1);
    for (const v of [2, -1]) assert.throws(() => guard.run(`S-g${v}`, 'L1', CLIENT_JID, 'dana', 'accepted', v), /CHECK/, `guarded ${v}`);
    assert.throws(() => guard.run('S-gnull', 'L1', CLIENT_JID, 'dana', 'accepted', null), /NOT NULL/);

    const note = s.db.prepare('INSERT INTO owner_notes (note_id, kind, lead_id, dedupe_key, due_ts, status, send_id, meta, created, updated) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)');
    for (const kind of NOTE_KINDS) note.run(`N-${kind}`, kind, 'L1', `key:${kind}`, 10, 'queued', '{"test":1}', 1, 1);
    for (const status of NOTE_STATUSES) note.run(`N-${status}`, 'alert', null, `al:${status}`, 10, status, null, 1, 1);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM owner_notes').get().n, NOTE_KINDS.length + NOTE_STATUSES.length);
    for (const kind of ['reminder', 'note', 'Alert', '']) assert.throws(() => note.run(`N-bad-${kind}`, kind, null, `bad:${kind}`, 10, 'queued', null, 1, 1), /CHECK/, `kind ${JSON.stringify(kind)}`);
    for (const status of ['pending', 'accepted', 'Sent', '']) assert.throws(() => note.run(`N-bad-${status}`, 'alert', null, `bad-status:${status}`, 10, status, null, 1, 1), /CHECK/, `status ${JSON.stringify(status)}`);
    assert.throws(() => note.run('N-dup', 'alert', null, 'key:alert', 10, 'queued', null, 1, 1), /UNIQUE/, 'one note per dedupe key, ever');
    assert.throws(() => note.run('N-alert', 'alert', null, 'other-key', 10, 'queued', null, 1, 1), /UNIQUE/, 'one row per note id');
    for (const [col, row] of [
      ['note_id', [null, 'alert', null, 'k1', 10, 'queued', null, 1, 1]],
      ['kind', ['N-k', null, null, 'k2', 10, 'queued', null, 1, 1]],
      ['dedupe_key', ['N-d', 'alert', null, null, 10, 'queued', null, 1, 1]],
      ['due_ts', ['N-t', 'alert', null, 'k3', null, 'queued', null, 1, 1]],
      ['status', ['N-s', 'alert', null, 'k4', 10, null, null, 1, 1]],
      ['created', ['N-c', 'alert', null, 'k5', 10, 'queued', null, null, 1]],
      ['updated', ['N-u', 'alert', null, 'k6', 10, 'queued', null, 1, null]],
    ]) assert.throws(() => note.run(...row), /NOT NULL/, `owner_notes.${col}`);

    const booking = s.db.prepare('INSERT INTO viewing_bookings (booking_id, lead_id, task_id, listing_id, start_ts, end_ts, event_id, status, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1)');
    BOOKING_STATUSES.forEach((status, i) => booking.run(`B-${status}`, `L-${status}`, null, 'BONA-W003', 1000 * (i + 1), 1000 * (i + 1) + 500, `ev-${status}`, status));
    assert.equal(s.db.prepare("SELECT client_told FROM viewing_bookings WHERE booking_id = 'B-booked'").get().client_told, 0, 'nobody is told until the confirmation is accepted');
    for (const status of ['pending', 'confirmed', 'requested', 'Booked', '']) {
      assert.throws(() => booking.run(`B-bad-${status}`, 'L-x', null, 'BONA-W003', 9000, 9500, `ev-bad-${status}`, status), /CHECK/, `status ${JSON.stringify(status)}`);
    }
    assert.throws(() => booking.run('B-dup-event', 'L-y', null, 'BONA-W003', 9000, 9500, 'ev-done', 'done'), /UNIQUE/, 'one booking per calendar event');
    assert.throws(() => booking.run('B-done', 'L-z', null, 'BONA-W003', 9000, 9500, 'ev-other', 'done'), /UNIQUE/, 'one row per booking id');
    for (const [col, row] of [
      ['booking_id', [null, 'L-n', null, 'BONA-W003', 9000, 9500, 'ev-n1', 'done']],
      ['lead_id', ['B-n2', null, null, 'BONA-W003', 9000, 9500, 'ev-n2', 'done']],
      ['listing_id', ['B-n3', 'L-n', null, null, 9000, 9500, 'ev-n3', 'done']],
      ['start_ts', ['B-n4', 'L-n', null, 'BONA-W003', null, 9500, 'ev-n4', 'done']],
      ['end_ts', ['B-n5', 'L-n', null, 'BONA-W003', 9000, null, 'ev-n5', 'done']],
      ['event_id', ['B-n6', 'L-n', null, 'BONA-W003', 9000, 9500, null, 'done']],
      ['status', ['B-n7', 'L-n', null, 'BONA-W003', 9000, 9500, 'ev-n7', null]],
    ]) assert.throws(() => booking.run(...row), /NOT NULL/, `viewing_bookings.${col}`);
    assert.equal(s.db.prepare("UPDATE viewing_bookings SET client_told = 1 WHERE booking_id = 'B-booked'").run().changes, 1);
    for (const v of [2, null]) assert.throws(() => s.db.prepare('UPDATE viewing_bookings SET client_told = ? WHERE booking_id = ?').run(v, 'B-booked'), /CHECK|NOT NULL/, `client_told ${v}`);

    // No foreign key: a booking and a note keep their rows when the lead they name is gone (or never was).
    s.insertLead({ lead_id: 'L-gone', created: 1, updated: 1 });
    note.run('N-gone', 'booking', 'L-gone', 'bk:B-gone', 10, 'sent', null, 1, 1);
    booking.run('B-gone', 'L-gone', 'task-1', 'BONA-W003', 20_000, 20_500, 'ev-gone', 'booked');
    s.db.prepare("DELETE FROM leads WHERE lead_id = 'L-gone'").run();
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM viewing_bookings WHERE lead_id = 'L-gone'").get().n, 1, 'the event can still be cancelled');
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM owner_notes WHERE lead_id = 'L-gone'").get().n, 1, 'the purge, not a cascade, deletes notes');
  } finally {
    s.close();
  }
});

test('v8 viewing_bookings: one booked viewing per slot and per lead; done, cancelled and cancel-pending rows never block one', () => {
  const s = openDb(':memory:');
  try {
    const H = 3_600_000;
    const T = 1_764_410_400_000;
    const ins = s.db.prepare('INSERT INTO viewing_bookings (booking_id, lead_id, listing_id, start_ts, end_ts, event_id, status, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1)');
    const book = (id, lead, start, status) => ins.run(id, lead, 'BONA-W003', start, start + H, `ev-${id}`, status);
    const setStatus = (id, status) => s.db.prepare('UPDATE viewing_bookings SET status = ? WHERE booking_id = ?').run(status, id);

    book('B1', 'L1', T, 'booked');
    assert.throws(() => book('B2', 'L2', T, 'booked'), /UNIQUE/, 'two booked rows with the same start');
    book('B3', 'L3', T + 2 * H, 'done');
    book('B4', 'L4', T + 2 * H, 'booked');
    book('B5', 'L5', T + 2 * H, 'cancelled');
    book('B6', 'L6', T + 2 * H, 'cancel_pending');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM viewing_bookings WHERE start_ts = ?').get(T + 2 * H).n, 4, 'done, cancelled and cancel-pending share the slot with one booked row');

    assert.throws(() => book('B7', 'L1', T + 4 * H, 'booked'), /UNIQUE/, 'two booked rows for one lead');
    book('B8', 'L8', T + 6 * H, 'cancelled');
    book('B9', 'L8', T + 8 * H, 'booked');
    book('B10', 'L8', T + 10 * H, 'done');
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM viewing_bookings WHERE lead_id = 'L8'").get().n, 3, 'cancelled + booked (+ done) for one lead');

    // An UPDATE is held to the same rule: the slot and the lead are free only while no other row there is booked.
    assert.throws(() => setStatus('B3', 'booked'), /UNIQUE/, 'B4 is booked in that slot');
    assert.throws(() => setStatus('B8', 'booked'), /UNIQUE/, 'L8 already has B9 booked');
    setStatus('B1', 'cancel_pending');
    book('B11', 'L11', T, 'booked');
    book('B12', 'L1', T + 12 * H, 'booked');
    assert.throws(() => setStatus('B1', 'booked'), /UNIQUE/, 'its slot and its lead are both taken again');
    assert.deepEqual(s.db.prepare("SELECT booking_id FROM viewing_bookings WHERE status = 'booked' ORDER BY start_ts").all().map((r) => r.booking_id), ['B11', 'B4', 'B9', 'B12']);
  } finally {
    s.close();
  }
});

test('v8: a second open is a no-op, and insertLead and updateLead carry the inbox_via and hold columns', (t) => {
  const { file, cleanup } = tmp();
  t.after(cleanup);
  let s = openDb(file);
  try {
    assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    const pick = (l) => Object.fromEntries(V8_LEAD_COLUMNS.map((c) => [c, l[c]]));
    assert.deepEqual(pick(s.insertLead({ lead_id: 'L0', created: 1, updated: 1 })), { inbox_via: null, dana_hold_until: null, dana_hold_reason: null }, 'NULL: joined by proof, as today, and not held');
    assert.deepEqual(pick(s.insertLead({ lead_id: 'L1', created: 1, updated: 1, inbox_via: 'owner_test', dana_hold_until: 5000, dana_hold_reason: 'brain_out' })),
      { inbox_via: 'owner_test', dana_hold_until: 5000, dana_hold_reason: 'brain_out' });
    assert.equal(s.updateLead('L1', { dana_hold_reason: 'cap_chat' }), true, 'a patch of one v8 column alone is a known column');
    assert.equal(s.updateLead('L1', { inbox_via: 'own_number', dana_hold_until: null }), true);
    assert.deepEqual(pick(s.getLead('L1')), { inbox_via: 'own_number', dana_hold_until: null, dana_hold_reason: 'cap_chat' });
    assert.equal(s.updateLead('L0', { dana_hold_until: 7000, dana_hold_reason: 'loop' }), true);
    s.db.prepare("INSERT INTO wa_outbox (send_id, lead_id, jid, text, sender_kind, status, created, updated, media_kind, guarded) VALUES ('S-1', 'L1', ?, NULL, 'dana', 'accepted', 2, 2, 'document', 1)").run(CLIENT_JID);
    s.db.prepare("INSERT INTO owner_notes (note_id, kind, lead_id, dedupe_key, due_ts, status, created, updated) VALUES ('N-1', 'new_client', 'L1', 'new:L1', 3, 'queued', 3, 3)").run();
    s.db.prepare("INSERT INTO viewing_bookings (booking_id, lead_id, listing_id, start_ts, end_ts, event_id, status, created, updated) VALUES ('B-1', 'L1', 'BONA-W003', 4, 5, 'ev-1', 'booked', 4, 4)").run();
    const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().length;
    const widths = ['leads', 'wa_outbox', 'owner_notes', 'viewing_bookings'].map((table) => columns(s.db, table));
    const rows = dumpTables(s.db);
    s.close();

    s = openDb(file);
    assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION, 'opening again is a no-op');
    assert.deepEqual(['leads', 'wa_outbox', 'owner_notes', 'viewing_bookings'].map((table) => columns(s.db, table)), widths, 'no column added twice');
    assert.deepEqual(dumpTables(s.db), rows, 'every row written at v8 is kept');
    assert.deepEqual(pick(s.getLead('L0')), { inbox_via: null, dana_hold_until: 7000, dana_hold_reason: 'loop' });
  } finally {
    s.close();
  }
});

test('a file a schema version ahead of this code still opens: no step re-runs and the version is never lowered (a code rollback still starts)', (t) => {
  // Guard, green before v8 (the tolerance is migrate()'s `m.version <= current` skip): run on the v7 code, this is
  // "a v8 file opens under the v7 code"; from v8 on it keeps the next rollback (v9, the email phase) safe too.
  const { file, cleanup } = tmp();
  t.after(cleanup);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const raw = new DatabaseSync(file);
  migrate(raw);
  raw.exec(`ALTER TABLE leads ADD COLUMN from_a_newer_version TEXT; PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  raw.prepare("INSERT INTO leads (lead_id, created, updated, name, from_a_newer_version) VALUES ('L1', 1, 1, 'Client One', 'kept')").run();
  raw.close();

  let s = openDb(file);
  try {
    assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION + 1, 'the newer version is kept');
    assert.equal(s.getLead('L1').name, 'Client One');
    assert.equal(s.getLead('L1').from_a_newer_version, 'kept', 'what the newer code added is left alone');
    assert.equal(s.insertLead({ lead_id: 'L2', created: 2, updated: 2, phone_e164: '966500000002' }).lead_id, 'L2', 'and this code still writes');
    assert.equal(s.updateLead('L2', { name: 'Client Two' }), true);
    assert.equal(s.ping(), true);
    s.close();
    s = openDb(file);
    assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION + 1, 'and again');
  } finally {
    s.close();
  }
});

test('v8 rolled back: a real v8 file opens under the v7 chain untouched, and the v7 code\'s own writes still work with the v8 defaults', (t) => {
  const { file, cleanup } = tmp();
  t.after(cleanup);
  const s = openDb(file);
  s.insertLead({ lead_id: 'L1', created: 1, updated: 1, phone_e164: '966500000001', wa_jid: CLIENT_JID, inbox_state: 'in', inbox_via: 'own_number', dana_hold_until: 9000, dana_hold_reason: 'send_failed' });
  s.db.prepare("INSERT INTO wa_outbox (send_id, lead_id, jid, text, sender_kind, status, created, updated, guarded) VALUES ('S-guarded', 'L1', ?, 'From SAR 1,000,000.', 'dana', 'accepted', 2, 2, 1)").run(CLIENT_JID);
  s.db.prepare("INSERT INTO owner_notes (note_id, kind, lead_id, dedupe_key, due_ts, status, created, updated) VALUES ('N-1', 'handover', 'L1', 'ho:L1:cap_day:1', 3, 'queued', 3, 3)").run();
  s.close();

  // What the v7 bona-api does at start (openDb at 13e4954): the same pragmas, then the chain, which ends at 7.
  // Copied by hand, so it also runs where the history is missing (a shallow clone); the next test runs the
  // real v7 release itself.
  const old = new DatabaseSync(file);
  try {
    old.exec('PRAGMA journal_mode=WAL');
    old.exec('PRAGMA foreign_keys=ON');
    old.exec('PRAGMA busy_timeout=3000');
    const before = dumpTables(old);
    migrate(old, { upTo: 7 });
    assert.equal(old.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION, 'every v1-v7 step is skipped and the version is not lowered');
    assert.deepEqual(dumpTables(old), before, 'nothing in the file changed');

    // The v7 code's statements, as it writes them (store.mjs insertOutbox, lead-tasks.mjs, db.mjs insertRow): none names a v8 column.
    old.prepare('INSERT INTO leads (lead_id, created, updated, phone_e164, channel, match_method) VALUES (?, ?, ?, ?, ?, ?)').run('L2', 4, 4, '966500000002', 'whatsapp', 'keyword');
    old.prepare(`INSERT OR IGNORE INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, key_id, created, updated, error, covers_ts)
                 VALUES (?,?,?,?,?,?,?,NULL,?,?,NULL,?)`).run('S-legacy', 'L2', '966500000002@s.whatsapp.net', 'Hello', null, 'dana', 'pending', 5, 5, 4);
    old.prepare("UPDATE wa_outbox SET status = 'accepted', key_id = 'K-legacy' WHERE send_id = 'S-legacy'").run();
    old.prepare('INSERT INTO lead_tasks(task_id,lead_id,kind,source,reason,details,status,due_ts,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run('task-1', 'L2', 'viewing', 'dana', null, '{}', 'requested', null, 6, 6);
    old.prepare("UPDATE leads SET needs_human = 1, dana_off = 1 WHERE lead_id = 'L1'").run();
    const out = (id) => ({ ...old.prepare('SELECT media_kind, guarded FROM wa_outbox WHERE send_id = ?').get(id) });
    assert.deepEqual(out('S-legacy'), { media_kind: null, guarded: 0 }, 'a send made by the rolled-back code is text and never guarded');
    assert.deepEqual(out('S-guarded'), { media_kind: null, guarded: 1 }, 'what v8 wrote is left as it was');
    const holds = (id) => ({ ...old.prepare('SELECT inbox_via, dana_hold_until, dana_hold_reason FROM leads WHERE lead_id = ?').get(id) });
    assert.deepEqual(holds('L2'), { inbox_via: null, dana_hold_until: null, dana_hold_reason: null });
    assert.deepEqual(holds('L1'), { inbox_via: 'own_number', dana_hold_until: 9000, dana_hold_reason: 'send_failed' });
    assert.equal(old.prepare('SELECT COUNT(*) AS n FROM owner_notes').get().n, 1, 'the notes ledger waits, untouched, for the roll forward');
  } finally {
    old.close();
  }

  // Rolling forward again is a no-op too.
  const again = openDb(file);
  try {
    assert.equal(again.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    assert.equal(again.getLead('L2').inbox_via, null);
  } finally {
    again.close();
  }
});

/** The v7 release, the last one before v8: what a code rollback of this PR runs. */
const V7_COMMIT = '13e4954cbf9e61140eb235f0dca779f5f13268ec';
const git = (args, o = {}) => execFileSync('git', args, { cwd: import.meta.dirname, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 << 20, ...o });
/** The checkout's top, or null; a test is skipped where the v7 commit is not in the history (a shallow clone, or no git). */
const REPO_ROOT = (() => {
  try {
    git(['cat-file', '-e', `${V7_COMMIT}^{commit}`]);
    return git(['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
})();
const V7_MISSING = REPO_ROOT ? false : 'the v7 release (13e4954) is not in this checkout\'s history (a shallow clone or no git)';

/** services/api/lib exactly as the v7 release shipped it, unpacked into `dir`, so its own relative imports resolve to v7 code. */
async function importV7(dir) {
  // Run from the top: in a subdirectory, git archive keeps only what lies under it.
  const tar = git(['archive', '--format=tar', `${V7_COMMIT}:services/api/lib`], { cwd: REPO_ROOT });
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('tar', ['-x', '-C', dir], { input: tar });
  const lib = (name) => import(pathToFileURL(path.join(dir, name)).href);
  return { db: await lib('db.mjs'), inbox: await lib('inbox/store.mjs'), tasks: await lib('lead-tasks.mjs') };
}

test('v8 rolled back for real: the v7 release itself (13e4954) starts on a v8 file, changes nothing in it, and its own writes still work', { skip: V7_MISSING }, async (t) => {
  const { dir, file, cleanup } = tmp();
  t.after(cleanup);
  const s = openDb(file);
  s.insertLead({ lead_id: 'L1', created: 1, updated: 1, phone_e164: '966500000001', wa_jid: CLIENT_JID, inbox_state: 'in', inbox_via: 'own_number', dana_hold_until: 9000, dana_hold_reason: 'send_failed' });
  s.db.prepare("INSERT INTO wa_outbox (send_id, lead_id, jid, text, sender_kind, status, created, updated, guarded) VALUES ('S-guarded', 'L1', ?, 'From SAR 1,000,000.', 'dana', 'accepted', 2, 2, 1)").run(CLIENT_JID);
  s.db.prepare("INSERT INTO wa_outbox (send_id, lead_id, jid, text, sender_kind, status, created, updated, media_kind) VALUES ('S-doc', 'L1', ?, NULL, 'dana', 'accepted', 2, 2, 'document')").run(CLIENT_JID);
  s.db.prepare("INSERT INTO owner_notes (note_id, kind, lead_id, dedupe_key, due_ts, status, created, updated) VALUES ('N-1', 'handover', 'L1', 'ho:L1:cap_day:1', 3, 'queued', 3, 3)").run();
  s.db.prepare("INSERT INTO viewing_bookings (booking_id, lead_id, listing_id, start_ts, end_ts, event_id, status, created, updated) VALUES ('B-1', 'L1', 'BONA-W003', 4, 5, 'ev-1', 'booked', 4, 4)").run();
  const before = dumpTables(s.db);
  s.close();

  const v7 = await importV7(path.join(dir, 'v7'));
  assert.equal(v7.db.SCHEMA_VERSION, 7, 'this is the v7 code, not this branch');
  const old = v7.db.openDb(file); // the v7 bona-api's own start: files, pragmas, its chain, its statements
  try {
    assert.equal(old.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION, 'the v7 start skips every step and never lowers the version');
    assert.deepEqual(dumpTables(old.db), before, 'nothing in the file changed');
    assert.equal(old.ping(), true);

    // The v7 code's own writes, through its own helpers: none names a v8 column, so the v8 defaults fill them.
    assert.equal(old.insertLead({ lead_id: 'L2', created: 4, updated: 4, phone_e164: '966500000002', wa_jid: '966500000002@s.whatsapp.net', channel: 'whatsapp', match_method: 'keyword' }).lead_id, 'L2');
    assert.equal(old.updateLead('L1', { needs_human: 1, dana_off: 1 }), true);
    assert.deepEqual(old.listLeads({}).map((l) => l.lead_id).sort(), ['L1', 'L2']);
    const inbox = v7.inbox.createInboxStore(old, { now: () => 5 });
    assert.equal(inbox.insertOutbox({ send_id: 'S-legacy', lead_id: 'L2', jid: '966500000002@s.whatsapp.net', text: 'Hello', sender_kind: 'dana', covers_ts: 4 }).inserted, true);
    assert.equal(inbox.updateOutbox('S-legacy', { status: 'accepted', key_id: 'K-legacy' }), true);
    assert.equal(v7.tasks.addTask(old, { leadId: 'L2', kind: 'viewing', source: 'dana', now: 6 }).status, 'requested');
    assert.deepEqual(inbox.retentionPurge(0), { leads: 0, messages: 0, outbox: 0 }, 'the v7 retention timer still runs on a v8 file');

    const out = (id) => ({ ...old.db.prepare('SELECT media_kind, guarded FROM wa_outbox WHERE send_id = ?').get(id) });
    assert.deepEqual(out('S-legacy'), { media_kind: null, guarded: 0 }, 'a send made by the rolled-back code is text and never guarded');
    assert.deepEqual(out('S-guarded'), { media_kind: null, guarded: 1 }, 'what v8 wrote is left as it was');
    assert.deepEqual(out('S-doc'), { media_kind: 'document', guarded: 0 });
    const pick = (l) => Object.fromEntries(V8_LEAD_COLUMNS.map((c) => [c, l[c]]));
    assert.deepEqual(pick(old.getLead('L2')), { inbox_via: null, dana_hold_until: null, dana_hold_reason: null });
    assert.deepEqual(pick(old.getLead('L1')), { inbox_via: 'own_number', dana_hold_until: 9000, dana_hold_reason: 'send_failed' }, 'a v7 update keeps the v8 columns');
    assert.equal(old.getLead('L1').dana_off, 1);
  } finally {
    old.close();
  }

  // Rolling forward again is a no-op, and the v8 ledgers are as v8 left them.
  const again = openDb(file);
  try {
    assert.equal(again.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    assert.deepEqual(dumpTables(again.db).owner_notes, before.owner_notes);
    assert.deepEqual(dumpTables(again.db).viewing_bookings, before.viewing_bookings);
    assert.equal(again.getLead('L2').inbox_via, null);
  } finally {
    again.close();
  }
});

/* ---------------- v9: Bona Reach (the daily list of old TK leads; PR 1 plans, nothing sends) ---------------- */

const REACH_STATUSES = ['planned', 'skipped', 'vetoed', 'expired', 'sending', 'sent', 'failed', 'uncertain', 'declined', 'opted_out'];
const DAY_STATUSES = ['planned', 'noted', 'released', 'vetoed', 'done', 'cancelled'];
const REACH_CONTACT_COLUMNS = ['phone_e164', 'tk_id', 'lead_id', 'intent', 'language', 'first_name', 'need', 'best_listing', 'score', 'last_inbound_ts',
  'tk_created_ts', 'plan_day', 'item_no', 'due_ts', 'status', 'send_id', 'variant', 'lid', 'created', 'updated'];

/** A file the v8 bona-api would leave: the real chain stopped at 8, with rows in the tables v8 added. */
function v8File(t) {
  const { file, cleanup } = tmp();
  t.after(cleanup);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const seed = new DatabaseSync(file);
  seed.exec('PRAGMA foreign_keys=ON');
  migrate(seed, { upTo: 8 });
  assert.equal(seed.prepare('PRAGMA user_version').get().user_version, 8, 'a genuine v8 file');
  seed.exec(`
    INSERT INTO leads (lead_id, created, updated, phone_e164, wa_jid, name, channel, match_method, inbox_state, inbox_via, dana_hold_until, dana_hold_reason)
      VALUES ('L-in', 1000, 2000, '966500000001', '${CLIENT_JID}', 'Client One', 'whatsapp', 'ref', 'in', 'own_number', 5000, 'loop');
    INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, key_id, created, updated, error, covers_ts, media_kind, guarded) VALUES
      ('S-dana', 'L-in', '${CLIENT_JID}', 'Yes, it is.', NULL, 'dana', 'accepted', 'K-dana', 1200, 1201, NULL, 1100, NULL, 1),
      ('S-doc', 'L-in', '${CLIENT_JID}', NULL, NULL, 'dana', 'accepted', 'K-doc', 1250, 1251, NULL, NULL, 'document', 0),
      ('S-note', NULL, '${OWNER_JID}', NULL, NULL, 'note', 'accepted', 'K-note', 1400, 1401, NULL, NULL, NULL, 0);
    INSERT INTO owner_notes (note_id, kind, lead_id, dedupe_key, due_ts, status, send_id, meta, created, updated)
      VALUES ('N-1', 'new_client', 'L-in', 'new:L-in', 1300, 'sent', 'S-note', '{"via":"own_number"}', 1300, 1400);
    INSERT INTO viewing_bookings (booking_id, lead_id, listing_id, start_ts, end_ts, event_id, status, created, updated)
      VALUES ('B-1', 'L-in', 'BONA-W003', 4000, 5000, 'ev-1', 'booked', 1500, 1500);
  `);
  const before = dumpTables(seed);
  seed.close();
  return { file, before };
}

test('v9: a v8 file opens as v9 with wa_outbox.origin and the three reach tables, and every v8 row is unchanged', (t) => {
  const { file, before } = v8File(t);
  const a = openDb(file);
  try {
    assert.ok(SCHEMA_VERSION >= 9, 'v10 (the sign-in link) follows; this test pins what v9 itself adds');
    assert.equal(a.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    const info = (table) => a.db.prepare(`PRAGMA table_info(${table})`).all();
    const shape = (c) => [c.name, c.type, c.notnull, c.dflt_value];
    // wa_outbox: one nullable column at the end; NULL = every send there was before reach (staff, Dana, codes, notes).
    assert.deepEqual(info('wa_outbox').filter((c) => !V16_OUTBOX_COLUMNS.includes(c.name)).slice(-1).map(shape), [['origin', 'TEXT', 0, null]]);
    const after = dumpTables(a.db);
    assert.deepEqual(Object.keys(after).filter((name) => !(name in before) && !NOT_EARLIER.includes(name)), V9_TABLES, 'three new tables, nothing else');
    for (const name of Object.keys(before)) {
      const added = name === 'wa_outbox' ? [...V9_OUTBOX_COLUMNS, ...V16_OUTBOX_COLUMNS] : name === 'users' ? V11_USER_COLUMNS : name === 'auth_sessions' ? V13_SESSION_COLUMNS : [];
      assert.equal(after[name].length, before[name].length, `${name}: no row added or lost`);
      assert.deepEqual(withoutColumns(after[name], added), before[name], `${name}: every v8 row is unchanged`);
    }
    assert.deepEqual(after.wa_outbox.map((r) => [r.send_id, r.origin]), [['S-dana', null], ['S-doc', null], ['S-note', null]], 'no v8 send came from reach');
    assert.deepEqual(V9_TABLES.map((name) => after[name]), [[], [], []]);

    assert.deepEqual(info('reach_contacts').map((c) => c.name), REACH_CONTACT_COLUMNS);
    assert.deepEqual(info('reach_contacts').filter((c) => c.pk).map((c) => c.name), ['phone_e164'], 'one row per person, ever');
    assert.deepEqual(info('reach_days').map((c) => c.name), ['day', 'status', 'note_id', 'noted_ts', 'release_ts', 'dry', 'created', 'updated']);
    assert.deepEqual(info('reach_needs').map((c) => c.name), ['tk_key', 'src_hash', 'need', 'created']);
    const indexes = (table) => a.db.prepare(`PRAGMA index_list(${table})`).all()
      .map((i) => [i.origin, i.unique, a.db.prepare(`PRAGMA index_info(${i.name})`).all().map((c) => c.name)]).sort();
    assert.deepEqual(indexes('reach_contacts'), [['c', 0, ['plan_day', 'item_no']], ['pk', 1, ['phone_e164']], ['u', 1, ['send_id']]]);
    // No foreign key: a reach row outlives a lead purge, so "one message per person, ever" survives it.
    assert.deepEqual(['reach_contacts', 'reach_days', 'reach_needs'].map((n) => a.db.prepare(`PRAGMA foreign_key_list(${n})`).all()), [[], [], []]);

    // The v8 code's own statement (inbox/store.mjs insertOutbox at 99c7def) names no v9 column and still works.
    a.db.prepare(`INSERT OR IGNORE INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, key_id, created, updated, error, covers_ts, media_kind)
                  VALUES (?,?,?,?,?,?,?,NULL,?,?,NULL,?,?)`).run('S-v8', 'L-in', CLIENT_JID, 'Hello', null, 'staff', 'pending', 6, 6, null, null);
    assert.deepEqual({ ...a.db.prepare("SELECT origin, guarded, media_kind FROM wa_outbox WHERE send_id = 'S-v8'").get() }, { origin: null, guarded: 0, media_kind: null });
    const origin = a.db.prepare("INSERT INTO wa_outbox (send_id, lead_id, jid, sender_kind, status, created, updated, origin) VALUES (?, 'L-in', ?, 'dana', 'pending', 7, 7, ?)");
    origin.run('S-reach', CLIENT_JID, 'reach');
    for (const bad of ['Reach', 'campaign', '']) assert.throws(() => origin.run(`S-${bad || 'blank'}`, CLIENT_JID, bad), /CHECK/, `origin ${JSON.stringify(bad)}`);
  } finally {
    a.close();
  }
});

test('v9 CHECKs: the contact and day statuses, dry 0/1, one send per contact, and a contact past planning never goes back to planned', () => {
  const s = openDb(':memory:');
  try {
    const add = s.db.prepare("INSERT INTO reach_contacts (phone_e164, status, plan_day, item_no, created, updated) VALUES (?, ?, '2026-12-12', 1, 1, 1)");
    REACH_STATUSES.forEach((st, i) => add.run(`96650000010${i}`, st));
    for (const bad of ['queued', 'Planned', '', 'done']) assert.throws(() => add.run('966500000199', bad), /CHECK/, `status ${JSON.stringify(bad)}`);
    assert.throws(() => add.run('966500000100', 'planned'), /UNIQUE|PRIMARY KEY/, 'one row per phone');
    assert.throws(() => s.db.prepare("INSERT INTO reach_contacts (phone_e164, status, created, updated) VALUES (NULL, 'planned', 1, 1)").run(), /NOT NULL/);
    const sendId = s.db.prepare('UPDATE reach_contacts SET send_id = ? WHERE phone_e164 = ?');
    sendId.run('S-1', '966500000104');
    assert.throws(() => sendId.run('S-1', '966500000105'), /UNIQUE/, 'one wa_outbox row is one contact');

    // Planned again only from planned or expired: what is sending or later, skipped or vetoed, stays as it is.
    const replan = s.db.prepare("UPDATE reach_contacts SET status = 'planned', plan_day = '2026-12-13' WHERE phone_e164 = ?");
    REACH_STATUSES.forEach((st, i) => {
      const phone = `96650000010${i}`;
      if (st === 'planned' || st === 'expired') {
        assert.equal(replan.run(phone).changes, 1, `${st} may be planned again`);
      } else {
        assert.throws(() => replan.run(phone), /never goes back to planned/, `${st} is never planned again`);
        assert.equal(s.db.prepare('SELECT status FROM reach_contacts WHERE phone_e164 = ?').get(phone).status, st);
      }
    });
    // The upsert the planner runs (ON CONFLICT DO UPDATE) is an UPDATE: the same guard holds there.
    assert.throws(() => s.db.prepare("INSERT INTO reach_contacts (phone_e164, status, created, updated) VALUES ('966500000106', 'planned', 2, 2) ON CONFLICT(phone_e164) DO UPDATE SET status = 'planned'").run(),
      /never goes back to planned/);

    const day = s.db.prepare('INSERT INTO reach_days (day, status, dry, created, updated) VALUES (?, ?, ?, 1, 1)');
    DAY_STATUSES.forEach((st, i) => day.run(`2026-12-1${i}`, st, i % 2));
    for (const bad of ['sent', 'queued', '']) assert.throws(() => day.run('2026-12-20', bad, 0), /CHECK/, `day status ${JSON.stringify(bad)}`);
    assert.throws(() => day.run('2026-12-21', 'planned', 2), /CHECK/, 'dry is 0 or 1');
    assert.equal(s.db.prepare("INSERT INTO reach_days (day, status, created, updated) VALUES ('2026-12-22', 'planned', 1, 1)").run().changes, 1);
    assert.equal(s.db.prepare("SELECT dry FROM reach_days WHERE day = '2026-12-22'").get().dry, 0, 'a day is real unless it says dry');
    s.db.prepare("INSERT INTO reach_needs (tk_key, src_hash, need, created) VALUES ('966500000101', 'h1', '{}', 1)").run();
    assert.throws(() => s.db.prepare("INSERT INTO reach_needs (tk_key, src_hash, need, created) VALUES ('966500000101', 'h2', '{}', 2)").run(), /UNIQUE|PRIMARY KEY/);
    assert.throws(() => s.db.prepare("INSERT INTO reach_needs (tk_key, src_hash, need, created) VALUES ('966500000102', NULL, '{}', 2)").run(), /NOT NULL/);
  } finally {
    s.close();
  }
});

/** The v8 release (origin/main when reach began, 2026-12-11): what a code rollback of the reach PR runs. */
const V8_COMMIT = '99c7def6532e3be69fa17e0d5bc54a84a72d80dd';
const V8_MISSING = (() => {
  try {
    git(['cat-file', '-e', `${V8_COMMIT}^{commit}`]);
    return REPO_ROOT ? false : 'no git checkout';
  } catch {
    return 'the v8 release (99c7def) is not in this checkout\'s history (a shallow clone or no git)';
  }
})();

/** services/api/lib exactly as a release shipped it, unpacked into `dir`. */
async function importRelease(commit, dir) {
  const tar = git(['archive', '--format=tar', `${commit}:services/api/lib`], { cwd: REPO_ROOT });
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('tar', ['-x', '-C', dir], { input: tar });
  const lib = (name) => import(pathToFileURL(path.join(dir, name)).href);
  return { db: await lib('db.mjs'), inbox: await lib('inbox/store.mjs') };
}

test('v9 rolled back for real: the v8 release itself (99c7def) starts on a v9 file, changes nothing in it, and its own writes still work', { skip: V8_MISSING }, async (t) => {
  const { dir, file, cleanup } = tmp();
  t.after(cleanup);
  const s = openDb(file);
  s.insertLead({ lead_id: 'L1', created: 1, updated: 1, phone_e164: '966500000001', wa_jid: CLIENT_JID, inbox_state: 'in' });
  s.db.prepare("INSERT INTO wa_outbox (send_id, lead_id, jid, text, sender_kind, status, created, updated, origin) VALUES ('S-reach', 'L1', ?, 'Hello', 'dana', 'accepted', 2, 2, 'reach')").run(CLIENT_JID);
  s.db.prepare("INSERT INTO reach_days (day, status, dry, created, updated) VALUES ('2026-12-12', 'noted', 0, 3, 3)").run();
  s.db.prepare("INSERT INTO reach_contacts (phone_e164, intent, plan_day, item_no, status, send_id, created, updated) VALUES ('966500000001', 'buy', '2026-12-12', 1, 'sent', 'S-reach', 3, 3)").run();
  s.db.prepare("INSERT INTO reach_needs (tk_key, src_hash, need, created) VALUES ('966500000001', 'h', '{\"intent\":\"buy\"}', 3)").run();
  const before = dumpTables(s.db);
  s.close();

  const v8 = await importRelease(V8_COMMIT, path.join(dir, 'v8'));
  assert.equal(v8.db.SCHEMA_VERSION, 8, 'this is the v8 code, not this branch');
  const old = v8.db.openDb(file);
  try {
    assert.equal(old.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION, 'the v8 start skips every step and never lowers the version');
    assert.deepEqual(dumpTables(old.db), before, 'nothing in the file changed');
    const inbox = v8.inbox.createInboxStore(old, { now: () => 5 });
    assert.equal(inbox.insertOutbox({ send_id: 'S-legacy', lead_id: 'L1', jid: CLIENT_JID, text: 'Hello again', sender_kind: 'staff' }).inserted, true);
    assert.equal(inbox.updateOutbox('S-legacy', { status: 'accepted', key_id: 'K-legacy' }), true);
    assert.equal(old.db.prepare("SELECT origin FROM wa_outbox WHERE send_id = 'S-legacy'").get().origin, null, 'a send by the rolled-back code is no reach send');
    assert.equal(old.db.prepare("SELECT origin FROM wa_outbox WHERE send_id = 'S-reach'").get().origin, 'reach');
    assert.deepEqual(inbox.retentionPurge(0), { leads: 0, messages: 0, outbox: 0 }, 'the v8 retention timer still runs on a v9 file');
  } finally {
    old.close();
  }
  const again = openDb(file);
  try {
    assert.equal(again.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    for (const name of V9_TABLES) assert.deepEqual(dumpTables(again.db)[name], before[name], `${name} waits, untouched, for the roll forward`);
  } finally {
    again.close();
  }
});

/* ---------------- v10: the tap-to-sign-in link (2026-12-13 spec §2.1, §2.4) ---------------- */

const V10_CHALLENGE_COLUMNS = ['link_hash', 'match_n', 'approved_at'];

test('v10: a v9 file opens as v10 with link_hash, match_n and approved_at on auth_challenges, and every v9 row is unchanged', (t) => {
  const { file, cleanup } = tmp();
  t.after(cleanup);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const seed = new DatabaseSync(file);
  migrate(seed, { upTo: 9 });
  assert.equal(seed.prepare('PRAGMA user_version').get().user_version, 9, 'a genuine v9 file');
  seed.exec(`INSERT INTO auth_challenges (challenge_id, user_id, code_hash, nonce_hash, created, expires, attempts, used, phone_key)
    VALUES ('CH-1', 'USR-1', 'c1', 'n1', 1, 2, 1, 0, 'k1'), ('CH-2', NULL, 'c2', 'n2', 3, 4, 0, 1, 'k1')`);
  const before = dumpTables(seed);
  seed.close();
  const a = openDb(file);
  try {
    assert.ok(SCHEMA_VERSION >= 10);
    assert.equal(a.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    const shape = (c) => [c.name, c.type, c.notnull, c.dflt_value];
    // Three nullable columns at the end: NULL is every challenge there was before the link (and every decoy's link).
    assert.deepEqual(a.db.prepare('PRAGMA table_info(auth_challenges)').all().slice(-3).map(shape),
      [['link_hash', 'TEXT', 0, null], ['match_n', 'INTEGER', 0, null], ['approved_at', 'INTEGER', 0, null]]);
    const after = dumpTables(a.db);
    assert.deepEqual(Object.keys(after).filter((name) => !NOT_EARLIER.includes(name)), Object.keys(before).filter((name) => name !== 'sqlite_sequence'), 'no table added or lost');
    for (const name of Object.keys(before)) {
      const added = name === 'wa_outbox' ? V16_OUTBOX_COLUMNS : name === 'auth_challenges' ? V10_CHALLENGE_COLUMNS : name === 'users' ? V11_USER_COLUMNS : name === 'auth_sessions' ? V13_SESSION_COLUMNS : [];
      assert.deepEqual(withoutColumns(after[name], added), before[name], `${name}: every v9 row is unchanged`);
    }
    assert.deepEqual(after.auth_challenges.map((r) => V10_CHALLENGE_COLUMNS.map((c) => r[c])), [[null, null, null], [null, null, null]]);
    // The v9 code's own insert (dashboard/auth.mjs requestCode) names no v10 column and still works: a rollback starts.
    a.db.prepare('INSERT INTO auth_challenges (challenge_id, user_id, code_hash, nonce_hash, created, expires, attempts, used, phone_key) VALUES (?,?,?,?,?,?,0,0,?)')
      .run('CH-3', null, 'c3', 'n3', 5, 6, 'k2');
    assert.equal(a.db.prepare("SELECT link_hash FROM auth_challenges WHERE challenge_id = 'CH-3'").get().link_hash, null);
  } finally {
    a.close();
  }
});

test('v10: a link hash is unique when set; any number of challenges (decoys, old rows) have none', () => {
  const s = openDb(':memory:');
  try {
    const add = s.db.prepare('INSERT INTO auth_challenges (challenge_id, user_id, code_hash, nonce_hash, created, expires, link_hash, match_n) VALUES (?, NULL, ?, ?, 1, 2, ?, 42)');
    add.run('CH-1', 'c1', 'n1', null);
    add.run('CH-2', 'c2', 'n2', null);
    add.run('CH-3', 'c3', 'n3', 'h');
    assert.throws(() => add.run('CH-4', 'c4', 'n4', 'h'), /UNIQUE/);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM auth_challenges').get().n, 3);
  } finally {
    s.close();
  }
});

/* ---------------- v11: passkeys (2026-12-13 spec §3.1) ---------------- */

test('v11: a v10 file opens as v11 with the passkeys table and users.webauthn_id, and every v10 row is unchanged', (t) => {
  const { file, cleanup } = tmp();
  t.after(cleanup);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const seed = new DatabaseSync(file);
  migrate(seed, { upTo: 10 });
  assert.equal(seed.prepare('PRAGMA user_version').get().user_version, 10, 'a genuine v10 file');
  seed.exec(`INSERT INTO users (user_id, name, phone_e164, wa_jid, role, active, created) VALUES
      ('USR-1', 'Owner', '966500000009', '966500000009@s.whatsapp.net', 'owner', 1, 1),
      ('USR-2', 'Sara', '966500000001', '966500000001@s.whatsapp.net', 'staff', 0, 2);
    INSERT INTO auth_sessions (token_hash, created, expires, ua, user_id) VALUES ('th1', 1, 2, 'UA', 'USR-1')`);
  const before = dumpTables(seed);
  seed.close();
  const a = openDb(file);
  try {
    assert.ok(SCHEMA_VERSION >= 11, 'v12 (calls) and v13 (easy staff sign-in) follow; this test pins what v11 itself adds');
    assert.equal(a.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    const info = (table) => a.db.prepare(`PRAGMA table_info(${table})`).all();
    const shape = (c) => [c.name, c.type, c.notnull, c.dflt_value, c.pk];
    // users: one nullable column at the end; NULL until the person's first passkey.
    assert.deepEqual(info('users').slice(-1).map(shape), [['webauthn_id', 'TEXT', 0, null, 0]]);
    assert.deepEqual(info('passkeys').map(shape), [
      ['cred_id', 'TEXT', 0, null, 1], ['user_id', 'TEXT', 1, null, 0], ['public_key', 'TEXT', 1, null, 0], ['alg', 'INTEGER', 1, null, 0],
      ['sign_count', 'INTEGER', 1, '0', 0], ['created', 'INTEGER', 1, null, 0], ['last_used', 'INTEGER', 0, null, 0], ['label', 'TEXT', 0, null, 0],
    ]);
    const indexes = (table) => a.db.prepare(`PRAGMA index_list(${table})`).all()
      .map((i) => [i.origin, i.unique, i.partial, a.db.prepare(`PRAGMA index_info(${i.name})`).all().map((c) => c.name)]).sort();
    assert.deepEqual(indexes('passkeys'), [['c', 0, 0, ['user_id']], ['pk', 1, 0, ['cred_id']]]);
    assert.ok(indexes('users').some(([origin, unique, partial, cols]) => origin === 'c' && unique === 1 && partial === 1 && cols.join() === 'webauthn_id'),
      'a WebAuthn user id is unique when set');

    const after = dumpTables(a.db);
    assert.deepEqual(Object.keys(after).filter((name) => !(name in before) && !V12_TABLES.includes(name) && !V13_TABLES.includes(name) && !V14_TABLES.includes(name) && !V16_TABLES.includes(name) && name !== 'sqlite_sequence'), V11_TABLES, 'one new table, nothing else');
    for (const name of Object.keys(before)) {
      const added = name === 'wa_outbox' ? V16_OUTBOX_COLUMNS : name === 'users' ? V11_USER_COLUMNS : name === 'auth_sessions' ? V13_SESSION_COLUMNS : [];
      assert.equal(after[name].length, before[name].length, `${name}: no row added or lost`);
      assert.deepEqual(withoutColumns(after[name], added), before[name], `${name}: every v10 row is unchanged`);
    }
    assert.deepEqual(after.users.map((r) => r.webauthn_id), [null, null]);
    assert.deepEqual(after.passkeys, []);
    // The v10 code's own insert (lib/team.mjs insertUser) names no v11 column and still works: a rollback starts.
    a.db.prepare('INSERT INTO users (user_id, name, phone_e164, wa_jid, role, active, created) VALUES (?,?,?,?,?,1,?)')
      .run('USR-3', 'Omar', '966500000002', '966500000002@s.whatsapp.net', 'staff', 3);
    assert.equal(a.db.prepare("SELECT webauthn_id FROM users WHERE user_id = 'USR-3'").get().webauthn_id, null);
  } finally {
    a.close();
  }
});

test('v11 CHECKs: a passkey is ES256 or RS256 with a count of 0 or more, its id is unique, and a WebAuthn user id is unique when set', () => {
  const s = openDb(':memory:');
  try {
    const add = s.db.prepare('INSERT INTO passkeys (cred_id, user_id, public_key, alg, sign_count, created) VALUES (?, ?, ?, ?, ?, 1)');
    add.run('c1', 'USR-1', 'k', -7, 0);
    add.run('c2', 'USR-1', 'k', -257, 5);
    for (const alg of [-8, -35, 0, 1]) assert.throws(() => add.run(`c-${alg}`, 'USR-1', 'k', alg, 0), /CHECK/, `alg ${alg}`);
    assert.throws(() => add.run('c3', 'USR-1', 'k', -7, -1), /CHECK/, 'a count is never negative');
    assert.throws(() => add.run('c1', 'USR-2', 'k', -7, 0), /UNIQUE|PRIMARY KEY/, 'one row per credential, whoever holds it');
    assert.throws(() => add.run('c4', null, 'k', -7, 0), /NOT NULL/);
    assert.throws(() => add.run('c5', 'USR-1', null, -7, 0), /NOT NULL/);
    const user = s.db.prepare("INSERT INTO users (user_id, name, phone_e164, wa_jid, role, active, created, webauthn_id) VALUES (?, 'X', ?, 'j', 'staff', 1, 1, ?)");
    user.run('USR-1', '966500000001', null);
    user.run('USR-2', '966500000002', null);
    user.run('USR-3', '966500000003', 'w1');
    assert.throws(() => user.run('USR-4', '966500000004', 'w1'), /UNIQUE/);
  } finally {
    s.close();
  }
});

/* ---------------- v13: easy staff sign-in (2026-12-13 easy-staff-sign-in design §4-§9) ---------------- */

test('v13: a v12 file (main\'s Calls page step) opens as v13 with the seven sign-in tables and the session columns; every v12 row is unchanged and each session gets a sid', (t) => {
  const { file, cleanup } = tmp();
  t.after(cleanup);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const seed = new DatabaseSync(file);
  migrate(seed, { upTo: 12 });
  assert.equal(seed.prepare('PRAGMA user_version').get().user_version, 12, 'a genuine v12 file: the Calls page step ran');
  for (const name of V12_TABLES) assert.ok(seed.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name), `${name} exists at v12`);
  assert.equal(seed.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'signin_events'").get(), undefined, 'no sign-in table at v12');
  seed.exec(`INSERT INTO users (user_id, name, phone_e164, wa_jid, role, active, created) VALUES
      ('USR-1', 'Owner', '966500000009', '966500000009@s.whatsapp.net', 'owner', 1, 1);
    INSERT INTO auth_sessions (token_hash, created, expires, ua, user_id) VALUES ('th1', 1, 2, 'UA', 'USR-1'), ('th2', 3, 4, 'UA', 'USR-1');
    INSERT INTO passkeys (cred_id, user_id, public_key, alg, sign_count, created) VALUES ('c1', 'USR-1', 'k', -7, 0, 1);
    INSERT INTO calls (call_id, kind, started, seconds, received) VALUES ('CALL-1', 'web', 1, 30, 2);
    INSERT INTO calls_deleted (call_id, ts) VALUES ('CALL-0', 1)`);
  const before = dumpTables(seed);
  seed.close();
  const a = openDb(file);
  try {
    assert.ok(SCHEMA_VERSION >= 13, 'v14 (the Claude app) follows; this test pins what v13 itself adds');
    assert.equal(a.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    const shape = (c) => [c.name, c.type, c.notnull, c.dflt_value];
    assert.deepEqual(a.db.prepare('PRAGMA table_info(auth_sessions)').all().slice(-5).map(shape), [
      ['sid', 'TEXT', 0, null], ['method', 'TEXT', 0, null], ['device_hash', 'TEXT', 0, null], ['device_label', 'TEXT', 0, null], ['last_used', 'INTEGER', 0, null],
    ]);
    const after = dumpTables(a.db);
    assert.deepEqual(Object.keys(after).filter((name) => !(name in before) && !V14_TABLES.includes(name) && !V16_TABLES.includes(name)).sort(), V13_TABLES, 'seven new tables, nothing else');
    for (const name of Object.keys(before)) {
      // v15 (the Call button) adds calls.direction, 'inbound' on every older row.
      const added = name === 'wa_outbox' ? V16_OUTBOX_COLUMNS : name === 'auth_sessions' ? V13_SESSION_COLUMNS : name === 'calls' ? ['direction'] : [];
      assert.equal(after[name].length, before[name].length, `${name}: no row added or lost`);
      assert.deepEqual(withoutColumns(after[name], added), before[name], `${name}: every v12 row is unchanged`);
      if (name === 'calls') assert.ok(after.calls.every((r) => r.direction === 'inbound'), 'calls: every older row is inbound');
    }
    const sids = after.auth_sessions.map((r) => r.sid);
    assert.ok(sids.every((sid) => /^[0-9a-f]{24}$/.test(sid)), 'every older session has a sid');
    assert.notEqual(sids[0], sids[1]);
    assert.deepEqual(after.auth_sessions.map((r) => [r.method, r.device_hash, r.device_label, r.last_used]), [[null, null, null, null], [null, null, null, null]]);
    for (const name of V13_TABLES) assert.deepEqual(after[name], [], `${name} starts empty`);
    assert.equal(after.calls.length, 1, 'the calls are kept');
    // The v12 code's own session insert (db.mjs createAuthSession before v13) names no v13 column and still works.
    a.db.prepare('INSERT OR REPLACE INTO auth_sessions (token_hash, created, expires, ua, user_id) VALUES (?,?,?,?,?)').run('th3', 5, 6, 'UA', 'USR-1');
    assert.equal(a.db.prepare("SELECT sid FROM auth_sessions WHERE token_hash = 'th3'").get().sid, null);
  } finally {
    a.close();
  }
});

test('v13 CHECKs: providers, modes, QR states and history results are fixed lists; one identity per (provider, iss, sub); a sid is unique', () => {
  const s = openDb(':memory:');
  try {
    const ident = s.db.prepare('INSERT INTO linked_identities (provider, iss, sub, user_id, created) VALUES (?, ?, ?, ?, 1)');
    ident.run('google', 'https://accounts.google.com', 's1', 'USR-1');
    assert.throws(() => ident.run('google', 'https://accounts.google.com', 's1', 'USR-2'), /UNIQUE|PRIMARY KEY/, 'one person per identity');
    assert.throws(() => ident.run('apple', 'x', 's2', 'USR-1'), /CHECK/);
    const state = s.db.prepare("INSERT INTO oauth_states (state_hash, provider, mode, nonce, verifier, created, expires) VALUES (?, 'zoho', ?, 'n', 'v', 1, 2)");
    state.run('h1', 'signin');
    state.run('h2', 'link');
    assert.throws(() => state.run('h3', 'app'), /CHECK/);
    const qr = s.db.prepare('INSERT INTO qr_logins (token_hash, poll_hash, created, expires, state) VALUES (?, ?, 1, 2, ?)');
    for (const [i, st] of ['waiting', 'approved', 'denied', 'used'].entries()) qr.run(`t${i}`, `p${i}`, st);
    assert.throws(() => qr.run('t9', 'p9', 'open'), /CHECK/);
    assert.throws(() => qr.run('t8', 'p0', 'waiting'), /UNIQUE/, 'a poll secret is one row');
    const ev = s.db.prepare("INSERT INTO signin_events (ts, method, result) VALUES (1, 'code', ?)");
    for (const r of ['ok', 'wrong_code', 'not_on_team', 'expired', 'refused', 'alert_signout']) ev.run(r);
    assert.throws(() => ev.run('maybe'), /CHECK/);
    s.db.prepare("INSERT INTO auth_sessions (token_hash, created, expires, user_id, sid) VALUES ('a', 1, 2, 'U', 'x1')").run();
    assert.throws(() => s.db.prepare("INSERT INTO auth_sessions (token_hash, created, expires, user_id, sid) VALUES ('b', 1, 2, 'U', 'x1')").run(), /UNIQUE/);
  } finally {
    s.close();
  }
});

test('v13: createAuthSession stores how and where, a fresh sid each time and last_used = now; the old call shape still works', () => {
  const s = openDb(':memory:');
  try {
    const out = s.createAuthSession('tok-1', { now: 1000, userId: 'USR-1', method: 'google', deviceHash: 'd'.repeat(64), deviceLabel: 'Chrome on Windows' });
    assert.match(out.sid, /^[0-9a-f]{24}$/);
    const row = s.db.prepare('SELECT * FROM auth_sessions WHERE token_hash = ?').get(tokenHash('tok-1'));
    assert.deepEqual([row.sid, row.method, row.device_hash, row.device_label, row.last_used], [out.sid, 'google', 'd'.repeat(64), 'Chrome on Windows', 1000]);
    const plain = s.createAuthSession('tok-2', { now: 2000, userId: 'USR-1' });
    const row2 = s.db.prepare('SELECT * FROM auth_sessions WHERE token_hash = ?').get(tokenHash('tok-2'));
    assert.deepEqual([row2.method, row2.device_hash, row2.device_label, row2.last_used], [null, null, null, 2000]);
    assert.notEqual(plain.sid, out.sid);
  } finally {
    s.close();
  }
});

/* ---------------- v15: the Call button (2026-12-18 design §4.5) ---------------- */

test('v15: calls.direction is inbound by default and takes only inbound or outbound', () => {
  const s = openDb(':memory:');
  try {
    assert.equal(SCHEMA_VERSION, 18);
    const col = s.db.prepare('PRAGMA table_info(calls)').all().find((c) => c.name === 'direction');
    assert.ok(col, 'the column exists');
    assert.equal(col.notnull, 1);
    assert.equal(col.dflt_value, "'inbound'");
    const ins = s.db.prepare("INSERT INTO calls (call_id, kind, started, seconds, missed, received) VALUES (?, 'phone', 1, 0, 0, 1)");
    ins.run('bona-20261218-000001-000001');
    assert.equal(s.db.prepare("SELECT direction FROM calls WHERE call_id = 'bona-20261218-000001-000001'").get().direction, 'inbound');
    const set = s.db.prepare('UPDATE calls SET direction = ? WHERE call_id = ?');
    set.run('outbound', 'bona-20261218-000001-000001');
    for (const bad of ['Outbound', 'sideways', '', null]) assert.throws(() => set.run(bad, 'bona-20261218-000001-000001'), /CHECK|NOT NULL/, String(bad));
  } finally { s.close(); }
});

test('v15: a v14 file gets the column with every old call inbound, and its rows untouched', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-v15-'));
  const file = path.join(dir, 'bona.db');
  try {
    const raw = new DatabaseSync(file);
    migrate(raw, { upTo: 14 });
    assert.equal(raw.prepare('PRAGMA table_info(calls)').all().some((c) => c.name === 'direction'), false, 'a genuine v14 file');
    raw.prepare("INSERT INTO calls (call_id, kind, started, seconds, caller_e164, end_reason, missed, received) VALUES ('bona-20261217-120000-abcdef', 'phone', 5, 30, '966500000077', 'goodbye', 0, 6)").run();
    raw.close();
    const s = openDb(file);
    try {
      assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, 18);
      assert.deepEqual({ ...s.db.prepare('SELECT call_id, caller_e164, end_reason, seconds, direction FROM calls').get() },
        { call_id: 'bona-20261217-120000-abcdef', caller_e164: '966500000077', end_reason: 'goodbye', seconds: 30, direction: 'inbound' });
      // The ai_ views still read (SQLite refuses a column change that breaks one).
      assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM ai_calls').get().n, 1);
    } finally { s.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/* ---------------- v16: files and the property picker in the inbox (2026-12-21) ---------------- */

test('v16: a fresh file and a v15 file upgraded end up with the same schema (tables, columns, view)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-v16-'));
  try {
    const fresh = openDb(':memory:');
    const file = path.join(dir, 'bona.db');
    const raw = new DatabaseSync(file);
    migrate(raw, { upTo: 15 });
    assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 15, 'a genuine v15 file');
    assert.equal(raw.prepare('PRAGMA table_info(wa_outbox)').all().some((c) => c.name === 'attach_id'), false);
    raw.close();
    const up = openDb(file);
    try {
      const shape = (s) => s.db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map((r) => ({ ...r }));
      const norm = (rows) => rows.map((r) => ({ ...r, sql: String(r.sql).replace(/\s+/g, ' ').trim() }));
      const names = (rows) => rows.map((r) => `${r.type}:${r.name}`);
      assert.deepEqual(names(shape(up)), names(shape(fresh)));
      // wa_outbox was altered in place (one column appended), so only its text differs; every other object is identical.
      assert.deepEqual(norm(shape(up)).filter((r) => r.name !== 'wa_outbox'), norm(shape(fresh)).filter((r) => r.name !== 'wa_outbox'));
      const cols = (s, t) => s.db.prepare(`PRAGMA table_info(${t})`).all().map((c) => [c.name, c.type, c.notnull, c.dflt_value]);
      for (const t of ['wa_outbox', 'chat_files', 'chat_property_files']) assert.deepEqual(cols(up, t), cols(fresh, t), t);
      assert.deepEqual(cols(up, 'wa_outbox').slice(-2), [['attach_id', 'TEXT', 0, null], ['staff_media', 'TEXT', 0, null]]);
      assert.equal(up.db.prepare('PRAGMA user_version').get().user_version, 18);
    } finally { up.close(); }
    fresh.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v16: the three new switches are in ai_switches, off, and every old row is unchanged', () => {
  const s = openDb(':memory:');
  try {
    const rows = Object.fromEntries(s.db.prepare('SELECT key, default_on, is_on FROM ai_switches').all().map((r) => [r.key, r]));
    for (const k of ['inbox_attach', 'inbox_picker', 'bot_brochure_ask']) assert.deepEqual([rows[k].default_on, rows[k].is_on], [0, 0], k);
    assert.deepEqual([rows.phone_dial.default_on, rows.phone_dial.is_on], [0, 0]);
  } finally { s.close(); }
});

test('v16 CHECKs: a file kind is image, video, document or voice; the ledger takes only its modes, origins and statuses', () => {
  const s = openDb(':memory:');
  try {
    const f = s.db.prepare("INSERT INTO chat_files (file_id, lead_id, kind, mime, name, size, rel_path, sha256, created) VALUES (?,?,?,?,?,?,?,?,?)");
    f.run('cf-aaaaaaaaaaaaaaaaaaaaaaaa', 'L', 'voice', 'audio/ogg', 'v.ogg', 1, '2026-12/aa', 'x', 1);
    assert.throws(() => f.run('cf-bbbbbbbbbbbbbbbbbbbbbbbb', 'L', 'script', 'x/y', 'n', 1, '2026-12/bb', 'x', 1), /CHECK/);
    assert.throws(() => f.run('cf-aaaaaaaaaaaaaaaaaaaaaaaa', 'L', 'image', 'image/png', 'n', 1, '2026-12/cc', 'x', 1), /UNIQUE|PRIMARY/);
    const p = s.db.prepare("INSERT INTO chat_property_files (lead_id, listing_id, mode, origin, status, created) VALUES ('L','BONA-W001',?,?,?,1)");
    p.run('pdf', 'bot', 'accepted');
    for (const bad of [['zip', 'bot', 'accepted'], ['pdf', 'dana', 'accepted'], ['pdf', 'bot', 'failed']]) assert.throws(() => p.run(...bad), /CHECK/, bad.join());
  } finally { s.close(); }
});

test('v16 rolled back: the v15 code shape (its own inserts and selects on wa_outbox, no attach_id) works on a v16 file', () => {
  const s = openDb(':memory:');
  try {
    // What the v15 release writes and reads: a named-column insert without attach_id, `SELECT *` rows with one more key.
    s.db.prepare("INSERT INTO wa_outbox (send_id, lead_id, jid, text, user_id, sender_kind, status, key_id, created, updated) VALUES ('S1','L','j','t',NULL,'staff','pending',NULL,1,1)").run();
    const row = s.db.prepare("SELECT * FROM wa_outbox WHERE send_id = 'S1'").get();
    assert.equal(row.attach_id, null);
    assert.equal(s.db.prepare("SELECT COUNT(*) n FROM ai_calls").get().n, 0);
    // A file one version ahead of this code still opens and is never lowered (the existing test above), and a v16 file opens under v15's chain.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-v16b-'));
    try {
      const file = path.join(dir, 'bona.db');
      s.db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
      const old = new DatabaseSync(file);
      migrate(old, { upTo: 15 });
      assert.equal(old.prepare('PRAGMA user_version').get().user_version, 18, 'migrate never lowers the version');
      old.close();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  } finally { s.close(); }
});

/* ---------------- v17: ai_leads.waiting leaves out a chat the owner threw out (audit bona.u09.data.1) ---------------- */

test('v17: a v16 file gets the ai_leads view again (same columns; a Not a client chat no longer waits), no lead row changes, and it matches a fresh file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-v17-'));
  try {
    const file = path.join(dir, 'bona.db');
    const raw = new DatabaseSync(file);
    migrate(raw, { upTo: 16 });
    assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 16, 'a genuine v16 file');
    const ins = raw.prepare("INSERT INTO leads (lead_id, created, updated, name, stage, first_inbound_ts, first_reply_ts, inbox_state) VALUES (?, 1000, 1000, ?, 'new', 2000, ?, ?)");
    ins.run('L-IN', 'In', null, 'in');
    ins.run('L-NONE', 'No state', null, null);
    ins.run('L-OUT', 'Not a client', null, 'out');
    ins.run('L-OUT-ANSWERED', 'Answered, then out', 3000, 'out');
    const waitingOf = (db) => db.prepare('SELECT lead_id, waiting, wait_since FROM ai_leads ORDER BY lead_id').all().map((r) => [r.lead_id, r.waiting, r.wait_since]);
    const viewCols = (db) => db.prepare('PRAGMA table_info(ai_leads)').all().map((c) => c.name);
    const leadRows = (db) => db.prepare('SELECT * FROM leads ORDER BY lead_id').all().map((r) => ({ ...r }));
    assert.deepEqual(waitingOf(raw), [['L-IN', 1, 2000], ['L-NONE', 1, 2000], ['L-OUT', 1, 2000], ['L-OUT-ANSWERED', 0, null]], 'the v16 view: a thrown-out chat still waits');
    const colsBefore = viewCols(raw);
    const leadsBefore = leadRows(raw);
    raw.close();

    const up = openDb(file);
    const fresh = openDb(':memory:');
    try {
      assert.equal(SCHEMA_VERSION, 18);
      assert.equal(up.db.prepare('PRAGMA user_version').get().user_version, 18);
      assert.deepEqual(waitingOf(up.db), [['L-IN', 1, 2000], ['L-NONE', 1, 2000], ['L-OUT', 0, null], ['L-OUT-ANSWERED', 0, null]]);
      assert.deepEqual(viewCols(up.db), colsBefore, 'the same columns in the same order: a reader of the v16 view reads this one');
      assert.deepEqual(leadRows(up.db), leadsBefore, 'the step writes no lead row');
      const shape = (s) => s.db.prepare("SELECT type, name, sql FROM sqlite_master WHERE type = 'view' ORDER BY name").all().map((r) => ({ ...r, sql: String(r.sql).replace(/\s+/g, ' ').trim() }));
      assert.deepEqual(shape(up), shape(fresh), 'every view is the one a fresh file has');
      // The dashboard's own list agrees with the view on the upgraded file.
      assert.deepEqual(up.waitingLeads({ limit: 500 }).map((l) => l.lead_id), ['L-IN', 'L-NONE']);
      assert.equal(up.countWaitingLeads(), 2);
    } finally { up.close(); fresh.close(); }

    // Opening it again changes nothing, and the v16 chain (a code rollback) opens the v17 file without lowering it.
    const again = new DatabaseSync(file);
    try {
      migrate(again, { upTo: 16 });
      assert.equal(again.prepare('PRAGMA user_version').get().user_version, 18, 'migrate never lowers the version');
      assert.deepEqual(waitingOf(again), [['L-IN', 1, 2000], ['L-NONE', 1, 2000], ['L-OUT', 0, null], ['L-OUT-ANSWERED', 0, null]]);
    } finally { again.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/* ---------------- v18: an index for the daily prune of done fan-out rows (audit bona.u09.ops.1) ---------------- */

test('v18: a v17 file gets the fan-out index and nothing else, no row changes, and it matches a fresh file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-v18-'));
  try {
    const file = path.join(dir, 'bona.db');
    const raw = new DatabaseSync(file);
    migrate(raw, { upTo: 17 });
    assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 17, 'a genuine v17 file');
    assert.equal(raw.prepare("SELECT 1 FROM sqlite_master WHERE name = 'fanout_done'").get(), undefined, 'no index at v17');
    raw.prepare("INSERT INTO fanout (event_id, dest, status, attempts, next_at, ts) VALUES ('ev-1', 'meta', 'sent', 1, 1000, 1000)").run();
    const shape = (db) => db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map((r) => ({ ...r }));
    const before = shape(raw);
    const rows = (db) => db.prepare('SELECT * FROM fanout').all().map((r) => ({ ...r }));
    const rowsBefore = rows(raw);
    raw.close();

    const up = openDb(file);
    const fresh = openDb(':memory:');
    try {
      assert.equal(SCHEMA_VERSION, 18);
      assert.equal(up.db.prepare('PRAGMA user_version').get().user_version, 18);
      const added = shape(up.db).filter((r) => !before.some((b) => b.name === r.name));
      assert.deepEqual(added, [{ type: 'index', name: 'fanout_done', sql: 'CREATE INDEX fanout_done ON fanout(status, ts)' }], 'one index, nothing else');
      assert.deepEqual(shape(up.db).filter((r) => r.name !== 'fanout_done'), before, 'every other object is unchanged');
      const norm = (list) => list.map((r) => ({ ...r, sql: String(r.sql).replace(/\s+/g, ' ').trim() }));
      assert.deepEqual(norm(shape(up.db)), norm(shape(fresh.db)), 'the same schema as a fresh file');
      assert.deepEqual(rows(up.db), rowsBefore, 'the step writes no row');
      const plan = up.db.prepare("EXPLAIN QUERY PLAN SELECT rowid FROM fanout WHERE status IN ('sent', 'skipped', 'failed') AND ts < ?").all(5000);
      assert.ok(plan.some((p) => /fanout_done/.test(p.detail)), 'the prune\'s search uses it');
    } finally { up.close(); fresh.close(); }

    // The v17 chain (a code rollback) opens the v18 file without lowering it.
    const again = new DatabaseSync(file);
    try {
      migrate(again, { upTo: 17 });
      assert.equal(again.prepare('PRAGMA user_version').get().user_version, 18, 'migrate never lowers the version');
    } finally { again.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
