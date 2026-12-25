/**
 * "Which property PDF or link went to which chat, by whom" (table `chat_property_files`, schema v16; design-bona.md §2.2).
 * One ledger for every sender (the staff picker 'human', the AI 'bot', the Claude app 'mcp'): the bot's once-per-property rule and
 * the "already sent" line of the picker read it. Reads THROW when the table cannot be read, so a caller that must not send twice
 * fails closed. A row is written only after WhatsApp accepted the send, or may have (`uncertain`): both count as sent.
 */
const ORIGINS = Object.freeze(['bot', 'human', 'mcp']);
const MODES = Object.freeze(['pdf', 'link']);
const STATUSES = Object.freeze(['accepted', 'uncertain']);
const RIYADH_OFFSET_MS = 3 * 3_600_000;
const DAY_MS = 86_400_000;
/** The instant (ms) the Riyadh calendar day of `t` began. */
export const riyadhDayStart = (t) => Math.floor((t + RIYADH_OFFSET_MS) / DAY_MS) * DAY_MS - RIYADH_OFFSET_MS;

/** @param {{ db: { db: import('node:sqlite').DatabaseSync }, now?: () => number }} o */
export function createLedger({ db, now = () => Date.now() } = {}) {
  if (!db?.db) throw new TypeError('createLedger needs the db store');
  const prep = (sql) => db.db.prepare(sql);

  /** The newest ledger row for this chat and listing (any sender), or null. `mode` limits it to 'pdf' or 'link'. */
  function alreadySent(leadId, listingId, { mode = null } = {}) {
    if (!leadId || !listingId) return null;
    if (mode !== null && !MODES.includes(mode)) throw new RangeError('bad mode');
    const row = mode
      ? prep('SELECT * FROM chat_property_files WHERE lead_id = ? AND listing_id = ? AND mode = ? ORDER BY created DESC, id DESC LIMIT 1').get(String(leadId), String(listingId), mode)
      : prep('SELECT * FROM chat_property_files WHERE lead_id = ? AND listing_id = ? ORDER BY created DESC, id DESC LIMIT 1').get(String(leadId), String(listingId));
    return row ? { ...row } : null;
  }

  /** @returns {{ id: number }} */
  function record({ leadId, listingId, mode, origin, actor = null, source = null, status = 'accepted', sendId = null } = {}) {
    if (!leadId || !listingId) throw new RangeError('leadId and listingId are required');
    if (!MODES.includes(mode)) throw new RangeError('bad mode');
    if (!ORIGINS.includes(origin)) throw new RangeError('bad origin');
    if (!STATUSES.includes(status)) throw new RangeError('bad status');
    const r = prep(`INSERT INTO chat_property_files (lead_id, listing_id, mode, origin, actor, source, status, send_id, created) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(String(leadId), String(listingId), mode, origin, actor === null ? null : String(actor), source === null ? null : String(source), status, sendId === null ? null : String(sendId), now());
    return { id: Number(r.lastInsertRowid) };
  }

  /** A row written BEFORE a send (status `uncertain`) is settled after it: a new status, or null = the send definitely did not go, the row is deleted. */
  function settle(id, status) {
    if (status === null) { prep('DELETE FROM chat_property_files WHERE id = ?').run(Number(id)); return; }
    if (!STATUSES.includes(status)) throw new RangeError('bad status');
    prep('UPDATE chat_property_files SET status = ? WHERE id = ?').run(status, Number(id));
  }

  /** How many sends this chat got since the Riyadh day began, optionally of one origin and mode. */
  function countToday(leadId, { origin = null, mode = null } = {}) {
    const since = riyadhDayStart(now());
    const where = ['lead_id = ?', 'created >= ?'];
    const args = [String(leadId), since];
    if (origin) { where.push('origin = ?'); args.push(origin); }
    if (mode) { where.push('mode = ?'); args.push(mode); }
    return prep(`SELECT COUNT(*) AS n FROM chat_property_files WHERE ${where.join(' AND ')}`).get(...args).n;
  }

  const listForLead = (leadId) => prep('SELECT * FROM chat_property_files WHERE lead_id = ? ORDER BY created ASC, id ASC').all(String(leadId ?? '')).map((r) => ({ ...r }));

  return { alreadySent, record, settle, countToday, listForLead };
}

/** What the AI calls a listing's brochure, in the language of the chat: the caption of the PDF, and the words before its link (lib/dana-commit.mjs). */
export const brochureCaption = (listingId, lang) => (lang === 'en' ? `${listingId} brochure` : `بروشور ${listingId}`);

/**
 * Second source for "this brochure already went to this chat" (R1 B6): the outbox. The AI's own document rows carry
 * `brochureCaption` (in either language), so a PDF sent before the ledger existed, or whose ledger write failed, is still known.
 * (A team member's or the Claude app's file rows keep no listing, so they only count in `staffDocumentSince`.) Throws when unreadable.
 */
export function botPdfInOutbox(db, leadId, listingId) {
  if (!db?.db || !leadId || !/^BONA-W?\d{3,4}$/.test(String(listingId))) return false;
  return Boolean(db.db.prepare("SELECT 1 FROM wa_outbox WHERE lead_id = ? AND media_kind = 'document' AND status IN ('accepted','pending','uncertain') AND (text LIKE ? OR text LIKE ?) LIMIT 1")
    .get(String(leadId), `%${brochureCaption(listingId, 'en')}%`, `%${brochureCaption(listingId, 'ar')}`));
}

/** A document a team member or the Claude app sent (or may have sent) to this chat since `sinceMs`: it counts for the AI's one-PDF-a-day gate. */
export function staffDocumentSince(db, leadId, sinceMs) {
  return Boolean(db.db.prepare("SELECT 1 FROM wa_outbox WHERE lead_id = ? AND staff_media = 'document' AND status IN ('accepted','pending','uncertain') AND created >= ? LIMIT 1")
    .get(String(leadId), sinceMs));
}
