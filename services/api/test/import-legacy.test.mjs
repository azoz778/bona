import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../lib/db.mjs';
import { importJsonl } from '../lib/import-legacy.mjs';
import { appendLead, createOrMergeLead } from '../lib/leads.mjs';

const LEGACY = [
  { id: 'LEAD-20260905-0a1b2c3d', ts: '2026-09-05T20:00:00.000Z', source: 'concierge', channel: 'chat', name: 'Sara', phone: '+966 50 000 0000', interest: 'villa in Al Shati', budget: '8m', notes: 'evenings', language: 'ar', conversationId: 'chat_1', page: 'https://bona.azoz.uk/ar/' },
  { id: 'LEAD-20260905-4e5f6a7b', ts: '2026-09-05T21:30:00.000Z', source: 'concierge', channel: 'voice', phone: '0500000001', listingId: 'BONA-005', conversationId: 'call_7', page: null },
];

function dataDirWith(lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-import-'));
  fs.writeFileSync(path.join(dir, 'leads.jsonl'), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
  return dir;
}

test('every line of leads.jsonl becomes a lead once, keeping its id and its time', () => {
  const dir = dataDirWith(LEGACY);
  const db = openDb(':memory:');
  assert.deepEqual(importJsonl(db, dir), { scanned: 2, imported: 2, merged: 0, skipped: 0, bad: 0 });
  const sara = db.getLead('LEAD-20260905-0a1b2c3d');
  assert.equal(sara.legacy_id, 'LEAD-20260905-0a1b2c3d');
  assert.equal(sara.channel, 'concierge_chat');
  assert.equal(sara.source, 'concierge');
  assert.equal(sara.match_method, 'concierge');
  assert.equal(sara.created, Date.parse('2026-09-05T20:00:00.000Z'));
  assert.equal(sara.phone_e164, '966500000000');
  assert.equal(sara.name, 'Sara');
  assert.equal(sara.language, 'ar');
  assert.equal(sara.notes, 'evenings');
  assert.equal(sara.stage, 'new');
  assert.equal(sara.stage_ts, sara.created);
  assert.deepEqual(db.stageHistory(sara.lead_id).map((r) => [r.stage, r.actor]), [['new', 'system']]);
  const tps = db.touchpointsForLead(sara.lead_id);
  assert.equal(tps.length, 1);
  assert.equal(tps[0].event_type, 'lead_created');
  assert.equal(tps[0].meta.conversation_id, 'chat_1');
  const voice = db.getLead('LEAD-20260905-4e5f6a7b');
  assert.equal(voice.channel, 'concierge_voice');
  assert.equal(voice.listing_id, 'BONA-005');
  assert.equal(db.getLeadByLegacyId('LEAD-20260905-4e5f6a7b').lead_id, voice.lead_id);
  assert.equal(db.recentEvents({ name: 'lead_created' }).length, 0, 'history: no events, no fan-out');
  assert.deepEqual(db.fanoutCounts(), { pending: 0, sent: 0, failed: 0, skipped: 0 });

  assert.deepEqual(importJsonl(db, dir), { scanned: 2, imported: 0, merged: 0, skipped: 2, bad: 0 }, 'a rerun changes nothing');
  assert.equal(db.listLeads().length, 2);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a line whose phone is already a lead attaches to it, once; broken lines are counted, not fatal', () => {
  const dir = dataDirWith([LEGACY[0], '{not json', { ts: '2026-09-05T20:00:00Z', phone: 'no id' }]);
  const db = openDb(':memory:');
  const { lead } = createOrMergeLead(db, { phone: '0500000000', name: 'Sara A.' }, { channel: 'whatsapp', matchMethod: 'ref', now: Date.parse('2026-09-05T19:00:00Z') });
  assert.deepEqual(importJsonl(db, dir), { scanned: 3, imported: 0, merged: 1, skipped: 0, bad: 2 });
  assert.equal(db.listLeads().length, 1);
  assert.equal(db.getLead(lead.lead_id).legacy_id, 'LEAD-20260905-0a1b2c3d');
  const events = () => db.touchpointsForLead(lead.lead_id).map((t) => t.event_type);
  assert.deepEqual(events(), ['lead_created', 'legacy_import']);
  // The lead already has another legacy_id: the next starts must not attach the same line again.
  db.updateLead(lead.lead_id, { legacy_id: 'LEAD-20260904-00000000' });
  assert.deepEqual(importJsonl(db, dir), { scanned: 3, imported: 0, merged: 0, skipped: 1, bad: 2 });
  assert.deepEqual(events(), ['lead_created', 'legacy_import'], 'a restart adds no second legacy_import touchpoint');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('lines the store itself wrote are recognised by id and skipped, and no file at all is fine', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-import-'));
  const db = openDb(':memory:');
  assert.deepEqual(importJsonl(db, dir), { scanned: 0, imported: 0, merged: 0, skipped: 0, bad: 0 });
  const now = Date.now();
  createOrMergeLead(db, { phone: '0500000002', name: 'New' }, { channel: 'form', now: now + 1000, dataDir: dir });
  appendLead(dir, { phone: '0500000003' }, { id: 'LEAD-20260906-ffffffff', channel: 'chat', ts: now + 2000 });
  assert.deepEqual(importJsonl(db, dir), { scanned: 2, imported: 1, merged: 0, skipped: 1, bad: 0 });
  assert.equal(db.listLeads().length, 2);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A person deleted by hand, as README says: the rows go from bona.db. */
function deleteByHand(db, id) {
  for (const table of ['touchpoints', 'lead_stage_history', 'leads']) db.db.prepare(`DELETE FROM ${table} WHERE lead_id = ?`).run(id);
}

test('a person deleted by hand does not come back at the next start', () => {
  const dir = dataDirWith(LEGACY);
  const db = openDb(':memory:');
  importJsonl(db, dir);
  // The store's own lead (its line is in the file too) goes the same way.
  const { lead } = createOrMergeLead(db, { phone: '0500000009', name: 'Huda' }, { channel: 'form', now: Date.now(), dataDir: dir });
  importJsonl(db, dir, { now: Date.now() + 1000 });
  deleteByHand(db, LEGACY[0].id);
  deleteByHand(db, lead.lead_id);
  assert.deepEqual(importJsonl(db, dir, { now: Date.now() + 2000 }), { scanned: 3, imported: 0, merged: 0, skipped: 3, bad: 0 });
  assert.deepEqual(db.listLeads().map((l) => l.lead_id), [LEGACY[1].id]);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the first start of this version on the live store: a person deleted before it does not come back', () => {
  const dir = dataDirWith([...LEGACY, { ...LEGACY[0], id: 'LEAD-20260910-99999999', ts: '2026-09-10T08:00:00.000Z', phone: '0500000004' }]);
  const db = openDb(':memory:');
  importJsonl(db, dir);
  deleteByHand(db, LEGACY[0].id);
  db.db.prepare("DELETE FROM settings WHERE key = 'legacy_import_until'").run(); // as the live store is today: rows, no mark
  assert.deepEqual(importJsonl(db, dir), { scanned: 3, imported: 0, merged: 0, skipped: 3, bad: 0 });
  assert.equal(db.getLead(LEGACY[0].id), null);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a restored snapshot gets the leads taken after it back from the raw log, with or without a mark', () => {
  for (const marked of [true, false]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-import-'));
    const file = path.join(dir, 'bona.db');
    const t0 = Date.parse('2026-12-01T08:00:00Z');
    const live = openDb(file);
    importJsonl(live, dir, { now: t0 });
    createOrMergeLead(live, { phone: '0500000005', name: 'Before' }, { channel: 'form', now: t0 + 60_000, dataDir: dir });
    if (!marked) live.db.prepare("DELETE FROM settings WHERE key = 'legacy_import_until'").run();
    live.db.exec(`VACUUM INTO '${path.join(dir, 'snapshot.db')}'`);
    const { lead } = createOrMergeLead(live, { phone: '0500000006', name: 'After' }, { channel: 'form', now: t0 + 120_000, dataDir: dir });
    live.close();

    const restored = openDb(path.join(dir, 'snapshot.db'));
    assert.deepEqual(importJsonl(restored, dir, { now: t0 + 180_000 }), { scanned: 2, imported: 1, merged: 0, skipped: 1, bad: 0 }, `marked: ${marked}`);
    assert.equal(restored.getLead(lead.lead_id).name, 'After');
    restored.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a WhatsApp lead tied to a click by its time only comes back as that, not as a sure match', () => {
  const dir = dataDirWith([]);
  const live = openDb(':memory:');
  const add = (phone, matchMethod) => createOrMergeLead(live, { phone, listingId: 'BONA-005' }, { channel: 'whatsapp', matchMethod, dataDir: dir, now: Date.parse('2026-12-20T10:00:00Z') }).lead.lead_id;
  const [guessed, sure] = [add('0500000011', 'time_window'), add('0500000012', 'ref')];
  live.close();
  fs.appendFileSync(path.join(dir, 'leads.jsonl'), `${JSON.stringify({ id: 'LEAD-F', ts: '2026-12-20T11:00:00Z', channel: 'form', phone: '0500000013', match_method: 'time_window' })}\n${JSON.stringify({ id: 'LEAD-M', ts: '2026-12-20T11:00:00Z', channel: 'manual', phone: '0500000014', match_method: 'time_window' })}\n`);
  const restored = openDb(':memory:');
  importJsonl(restored, dir);
  assert.equal(restored.getLead(guessed).match_method, 'time_window');
  assert.equal(restored.getLead(guessed).listing_id, 'BONA-005');
  assert.equal(restored.getLead(sure).match_method, 'phone', 'as before');
  assert.equal(restored.getLead('LEAD-F').match_method, 'form', 'only a WhatsApp line can be such a guess');
  assert.equal(restored.getLead('LEAD-M').match_method, 'phone');
  restored.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a Reach try that was undone is no lead: its line is left out, also in a restored store; every other Reach line comes in', () => {
  const reach = (id, phone) => ({ id, ts: '2026-12-20T10:00:00.000Z', source: 'reengagement', channel: 'whatsapp', phone, match_method: 'reach' });
  // One person: a try undone, then the send that went. Another: undone, never written to since. A third: sent at once.
  const lines = [
    reach('LEAD-20261220-aaaaaaaa', '0500000021'), { id: 'LEAD-20261220-aaaaaaaa', ts: '2026-12-20T10:00:05.000Z', undone: true },
    reach('LEAD-20261220-bbbbbbbb', '0500000022'), { id: 'LEAD-20261220-bbbbbbbb', ts: '2026-12-20T10:30:05.000Z', undone: true },
    reach('LEAD-20261220-cccccccc', '0500000021'),
    reach('LEAD-20261220-dddddddd', '0500000023'),
  ];
  const dir = dataDirWith(lines);
  const db = openDb(':memory:');
  assert.deepEqual(importJsonl(db, dir), { scanned: 6, imported: 2, merged: 0, skipped: 4, bad: 0 });
  assert.deepEqual(db.listLeads().map((l) => l.lead_id).sort(), ['LEAD-20261220-cccccccc', 'LEAD-20261220-dddddddd'],
    'who was written to stays known, so Reach never writes to them again');
  assert.equal(db.touchpointsForLead('LEAD-20261220-cccccccc').length, 1, 'no second touchpoint of the undone try');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an undated line comes in on a new store and never again; a failed import leaves no mark', () => {
  const dir = dataDirWith([{ ...LEGACY[0], ts: undefined }]);
  const db = openDb(':memory:');
  const real = db.setStage;
  db.setStage = () => { throw new Error('disk full'); };
  assert.throws(() => importJsonl(db, dir), /disk full/);
  db.setStage = real;
  assert.equal(db.listLeads().length, 0);
  assert.deepEqual(importJsonl(db, dir), { scanned: 1, imported: 1, merged: 0, skipped: 0, bad: 0 });
  deleteByHand(db, LEGACY[0].id);
  assert.deepEqual(importJsonl(db, dir), { scanned: 1, imported: 0, merged: 0, skipped: 1, bad: 0 });
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
