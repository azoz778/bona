/**
 * Import of the raw log `leads.jsonl` at start: the enquiries Dana recorded
 * before the store existed and, after a restored snapshot, those taken since.
 *
 * Each line becomes a lead with `legacy_id` = its `id` (and the same `lead_id`,
 * so the ids the owner already has in WhatsApp notes stay valid). A line whose
 * id is already a lead — imported earlier, or written by `createOrMergeLead`,
 * which logs and stores under one id — is skipped. A line whose phone already
 * belongs to another lead is attached as a touchpoint rather than duplicated.
 * Nothing here fans out or notifies: it is history.
 *
 * A Reach try that was undone (lib/reach/send.mjs `unsend`: nothing went, the person stays planned) has a second line
 * with its id and `undone`: neither line is a lead. Every other Reach line is one, so that after a restored snapshot
 * Reach still knows who it wrote to and never writes to them again.
 *
 * Each line is read in once. The setting `legacy_import_until` holds the time of
 * the last good run; a line dated up to it is never imported again, so a person
 * deleted by hand does not come back at the next restart. It lives in `bona.db`,
 * so a restored snapshot brings its own older mark and the lines after it come
 * in. A store with leads and no mark (before this rule, or such a snapshot)
 * counts as read up to its newest lead.
 */
import fs from 'node:fs';
import path from 'node:path';
import { normalisePhone } from './phone.mjs';
import { CHANNELS } from './leads.mjs';

/** The raw log's channel names predate the vocabulary. */
const CHANNEL_MAP = { chat: 'concierge_chat', voice: 'concierge_voice' };

const MARK = 'legacy_import_until';

/** The time up to which the raw log is in this store already, or null for a new store. */
function readUntil(db) {
  const mark = Number(db.db.prepare('SELECT value FROM settings WHERE key = ?').get(MARK)?.value);
  if (mark > 0) return mark;
  return db.db.prepare('SELECT MAX(created) AS newest FROM leads').get()?.newest ?? null;
}

const clean = (v, max = 500) => {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};

/**
 * @param {ReturnType<import('./db.mjs').openDb>} db
 * @param {string} dataDir  where `leads.jsonl` lives
 * @param {{ now?: number }} [options]
 * @returns {{ scanned: number, imported: number, merged: number, skipped: number, bad: number }}
 */
export function importJsonl(db, dataDir, { now = Date.now() } = {}) {
  const counts = { scanned: 0, imported: 0, merged: 0, skipped: 0, bad: 0 };
  const file = path.join(dataDir, 'leads.jsonl');
  if (!fs.existsSync(file)) return counts;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim())
    .map((l) => { try { return JSON.parse(l); } catch { return null; } });
  const undone = new Set(lines.filter((r) => r?.undone === true).map((r) => String(r.id)));

  db.transaction(() => {
    const until = readUntil(db);
    for (const rec of lines) {
      counts.scanned += 1;
      if (!rec || typeof rec !== 'object' || !rec.id) { counts.bad += 1; continue; }
      const id = String(rec.id);
      if (undone.has(id)) { counts.skipped += 1; continue; }
      const ts = Date.parse(rec.ts);
      if (until !== null && !(ts > until)) { counts.skipped += 1; continue; }
      if (db.getLead(id) || db.getLeadByLegacyId(id)) { counts.skipped += 1; continue; }

      const created = ts || now;
      const phone = normalisePhone(rec.phone);
      const channel = CHANNEL_MAP[rec.channel] ?? (CHANNELS.includes(rec.channel) ? rec.channel : 'manual');
      const concierge = channel.startsWith('concierge');
      // A lead tied to a click only by its time stays one: its listing is a guess that Dana is not told (dana-wa.mjs).
      const guessed = channel === 'whatsapp' && rec.match_method === 'time_window';
      const source = concierge ? 'concierge' : (clean(rec.source, 100) ?? channel);
      const listingId = clean(rec.listingId, 16)?.toUpperCase() ?? null;
      const meta = { legacy_id: id, conversation_id: rec.conversationId ?? null, page: rec.page ?? null };

      const existing = phone ? db.getLeadByPhone(phone) : null;
      if (existing) {
        db.addTouchpoint({ lead_id: existing.lead_id, ts: created, channel, event_type: 'legacy_import', source, medium: '(none)', listing_id: listingId, meta });
        if (!existing.legacy_id) db.updateLead(existing.lead_id, { legacy_id: id });
        counts.merged += 1;
        continue;
      }

      db.insertLead({
        lead_id: id, created, updated: created, phone_e164: phone, wa_jid: null, wa_lid: null,
        name: clean(rec.name, 200), channel, source, medium: '(none)', campaign: null, campaign_id: null, content: null, click_ids: null,
        ref: clean(rec.ref, 8)?.toUpperCase() ?? null, match_method: concierge ? 'concierge' : (channel === 'form' ? 'form' : (guessed ? 'time_window' : 'phone')),
        session_id: clean(rec.session_id, 24), anon_id: null, listing_id: /^BONA-W?\d{3}$/.test(listingId ?? '') ? listingId : null,
        first_touch: null, last_touch: null,
        interest: clean(rec.interest), budget: clean(rec.budget, 200), timeline: clean(rec.timeline, 200), district: clean(rec.district, 200),
        language: ['ar', 'en'].includes(String(rec.language ?? '').toLowerCase()) ? String(rec.language).toLowerCase() : null,
        notes: clean(rec.notes, 2000), stage: 'new', stage_ts: created, value_sar: null, first_inbound_ts: null, first_reply_ts: null,
        legacy_id: id, consent_ads: 0, consent_analytics: 0,
      });
      db.setStage(id, 'new', { actor: 'system', note: 'imported from leads.jsonl', now: created });
      db.addTouchpoint({ lead_id: id, ts: created, channel, event_type: 'lead_created', source, medium: '(none)', listing_id: listingId, meta });
      counts.imported += 1;
    }
    db.db.prepare(`INSERT INTO settings (key, value, updated, updated_by) VALUES (?, ?, ?, 'system')
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated = excluded.updated, updated_by = excluded.updated_by`).run(MARK, String(Math.max(now, until ?? 0)), now);
  }, { immediate: true }); // reads before it writes: without the lock first, another process's commit in between fails it
  return counts;
}
