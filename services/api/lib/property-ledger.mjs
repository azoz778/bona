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

  return { alreadySent, record, countToday, listForLead };
}
