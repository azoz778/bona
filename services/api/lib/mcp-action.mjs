/**
 * POST /v1/mcp/action: the owner's Claude app changes Bona leads and answers inbox chats (2026-12-16 MCP spec §3,
 * contract B1). The bridge on hermes-vps calls it; the Claude app never reaches this server itself.
 *
 *   Body {"action", "args", "actor": "owner"|"saleh", "request_id": uuid v4}
 *   200 {"ok": true, "result": {...}}   4xx/5xx {"ok": false, "error": "<code>", "message": "<short text>"}
 *
 * The door, in this order: dark (404, as if there were no route) unless BONA_MCP_ACTION_KEY_SHA256 holds the 64-hex
 * sha256 of the key; 60 requests a minute an address; the key (`Authorization: Bearer`, only there) before the method
 * and before any body, compared as sha256 digests in constant time, 10 failures a minute an address; POST; a JSON
 * object of exactly those four fields, 16 KB at most, a known action and its arguments in shape. Those refusals are not
 * logged: they are no request yet, so a bad body never takes its request_id.
 *
 * Then one row per request_id in `mcp_action_log` (migration v14), with the digest of the call (action, args, actor). The
 * same request_id for the SAME call within 24 h answers 200 with the first answer and `"duplicate": true`, and runs
 * nothing; one still running is `in_progress` (409); an older one is refused. The same request_id for ANOTHER call is
 * refused (400) and never given the first answer: a retry under a wrong id must not report another call's success.
 * Every later refusal is logged too, so a replay gives it again.
 *
 * Rules (decisions in docs/superpowers/plans/2026-12-16-mcp-bona-app.md):
 * - Two Team-page switches, both shipped off and both in Stop everything: `mcp_writes` for any action, `mcp_sends`
 *   as well for message.send.
 * - Saleh's Claude app works on More only: `actor: "saleh"` is not_allowed here.
 * - Claude acts under the owner's account (BONA_OWNER_JID): it must be an active owner, else not_allowed. The audit
 *   rows carry his user id with `via: "claude:owner"`; the stage history, the note and the task carry `claude:owner`.
 * - Each action is the dashboard's own path: the same store calls and helpers as lib/dashboard/routes.mjs.
 * - message.send is the inbox reply (sender.reply): rule 1 (an inbox chat, not a colleague's or a never-list number,
 *   not hidden by the rollback guard), a phone jid (never a raw number from the caller), the Sending and Replies
 *   switches, the sender's own limits, never a client who opted out of Bona Reach, and 20 a Riyadh day from here (sent,
 *   maybe sent, or on its way), counted on the day the message goes out.
 * - property.send and file.send (Inbox files PR-4) are two more WhatsApp sends under the same two switches: ONE preflight
 *   (`sendPreflight`: refresh, switches again, owner account, open chat, Reach opt-out, `unchanged_since`, the day's cap, no await
 *   before the outbox row) serves all three, and the 20 a day and "one on its way" count all three together. property.send sends a
 *   listing's PDF by its URL (or its page link) and writes the property ledger (origin mcp); file.send sends one file from Bona's
 *   own site (https, the site's host only, .pdf .jpg .png .webp .mp4, 25 MB at most, no redirect, type checked). A PDF by URL
 *   also needs the Team page's "Send a property" switch, a photo or video the "Photos, files" one (the sender's own gate).
 * - Never a delete, a refund, a payment link or a bulk action: there is no such action.
 *
 * Logs carry codes and the lead id, never a note's or a message's words, a phone number or the key.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { readRaw } from './calls-upload.mjs';
import { STAGES, newId } from './db.mjs';
import { enqueueStage } from './fanout.mjs';
import { addTask } from './lead-tasks.mjs';
import { isExcludedLead } from './team.mjs';
import { replyJidFor } from './wa-send.mjs';
import { createAccounts } from './dashboard/accounts.mjs';
import { brochureUrlOn, BLOCKED_BROCHURES } from './tools.mjs';
import { getPickerItem, pdfFor, linkText, clientLang, factsheetUrl } from './property-catalog.mjs';
import { botPdfInOutbox } from './property-ledger.mjs';
import { sniffFile, cleanName, MAX_FILE_BYTES } from './chat-files.mjs';

const OFFERED_STATUS = new Set(['available', 'reserved']); // the same two as property-catalog.mjs STATUS_OFFERED
export const MCP_ACTION_PATH = '/v1/mcp/action';
/** Claude's WhatsApp messages a Riyadh day (sent, maybe sent, or on their way). */
export const SEND_CAP_PER_DAY = 20;
/** A request_id answers with its first answer for this long. */
export const DEDUPE_MS = 24 * 3_600_000;
export const MAX_BODY_BYTES = 16 * 1024;
export const ACTIONS = Object.freeze(['lead.stage', 'lead.note', 'lead.task', 'lead.assign', 'viewing.book', 'message.send', 'property.send', 'file.send']);
/** The three actions that put a WhatsApp message in a client's chat: one cap, one "on its way", the same switches. */
export const SEND_ACTIONS = Object.freeze(['message.send', 'property.send', 'file.send']);
export const MAX_CAPTION = 300;
/** The most a file.send reads: the sender's own 25 MB. */
export const MAX_FILE_SEND_BYTES = MAX_FILE_BYTES;
const FILE_HEAD_MS = 8_000;
const FILE_GET_MS = 25_000;
/** file.send: the extensions it may send, with the type the site must answer and the bytes must show. */
const FILE_TYPES = Object.freeze({
  pdf: { mime: 'application/pdf', type: 'document' },
  jpg: { mime: 'image/jpeg', type: 'image' },
  png: { mime: 'image/png', type: 'image' },
  webp: { mime: 'image/webp', type: 'image' },
  mp4: { mime: 'video/mp4', type: 'video' },
});

export const MAX_NOTE = 2000;
export const MAX_TITLE = 200;
export const MAX_VIEWING_NOTES = 500;
export const MAX_MESSAGE = 1000;

const DAY_MS = 24 * 3_600_000;
/** Riyadh is UTC+3 all year (no summer time). */
const RIYADH_OFFSET_MS = 3 * 3_600_000;
/** The start (UTC ms) of the Riyadh day `t` falls in. */
export function riyadhDayStart(t) {
  return Math.floor((t + RIYADH_OFFSET_MS) / DAY_MS) * DAY_MS - RIYADH_OFFSET_MS;
}

/** HTTP status of each code. 202: the message may have gone (never retried). */
export const STATUS = Object.freeze({
  unauthorized: 401, writes_off: 403, sends_off: 403, not_allowed: 403, unknown_action: 400, bad_args: 400, not_found: 404,
  send_cap: 429, rate_limited: 429, in_progress: 409, changed: 409, send_uncertain: 202, send_failed: 503, internal: 500,
});

const BODY_KEYS = new Set(['action', 'args', 'actor', 'request_id']);
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** A lead id as stored (LEAD-yyyymmdd-xxxx, or a legacy import's id): printable, no spaces. */
const LEAD_ID_RE = /^[\x21-\x7e]{1,128}$/;
const PROPERTY_RE = /^BONA-W?\d{3,4}$/;
const KEY_HEX_RE = /^[0-9a-f]{64}$/i;
const BEARER_RE = /^Bearer ([\x21-\x7e]{1,512})$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/;
/**
 * An ISO 8601 date and time to UTC ms, or null. Without a zone it is Riyadh time (+03:00), as the dashboard's task
 * form reads its times. Every part is checked (31 February is no date), years 2000-2100 only.
 */
export function parseWhen(value) {
  if (typeof value !== 'string' || value.length > 40) return null;
  const m = ISO_RE.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s = '00', ms = '0', zone = '+03:00'] = m;
  const Y = Number(y); const M = Number(mo); const D = Number(d);
  if (Y < 2000 || Y > 2100 || M < 1 || M > 12 || D < 1 || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return null;
  if (D > new Date(Date.UTC(Y, M, 0)).getUTCDate()) return null;
  if (zone !== 'Z' && (Number(zone.slice(1, 3)) > 14 || Number(zone.slice(4, 6)) > 59)) return null;
  const t = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}.${ms.padEnd(3, '0')}${zone}`);
  return Number.isSafeInteger(t) && t > 0 ? t : null;
}

/** JSON with object keys sorted at every level: one text per call, whatever order its keys came in. */
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
/** The call a request_id was first used for: sha256 of its action, its arguments as sent, and its actor. */
export function callDigest(action, args, who) {
  return createHash('sha256').update(canonical({ action, args, actor: who }), 'utf8').digest('hex');
}

/**
 * file.send's address check: an https URL on Bona's own site (the brochure host list plus the configured site: no other host, no
 * look-alike sub- or parent domain, no user, no port, no IP literal), a plain path with no `%` escapes, no `..`, no `//`, no query
 * and no fragment, ending in .pdf .jpg .png .webp or .mp4. Returns `{ url, ext }` (the normalised address) or `{ problem }`.
 */
export function checkFileUrl(raw, siteUrl = null) {
  if (typeof raw !== 'string' || !raw || raw.length > 500) return { problem: 'url must be the address of a file on the Bona site.' };
  if (/[\s\\\u0000-\u001f\u007f%?#]/.test(raw) || raw.includes('@')) return { problem: 'url must be a plain https address with no spaces, backslashes, % escapes, ? or # or user part.' };
  // The raw text itself, before any parsing (the URL parser repairs "https:///host:443/", drops a default port and lower-cases a scheme):
  // exactly "https://" + the host as written (letters, digits, dots, hyphens; no port, no user part, no trailing dot) + "/" (R1 M6, R2 S7).
  if (!/^https:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])\//.test(raw)) return { problem: 'url must be an https address on the Bona site itself (no other host, no port).' };
  const href = brochureUrlOn(raw, siteUrl);
  if (!href) return { problem: 'url must be an https address on the Bona site itself (no other host, no port).' };
  if (/\/\.{1,2}(?:\/|$)/.test(raw)) return { problem: 'url must be a plain path on the site.' }; // the parser would fold "a/../b" into "b" and hide it
  const u = new URL(href);
  if (u.search || u.hash) return { problem: 'url must have no query and no fragment.' };
  if (!/^\/[A-Za-z0-9._~\-/]*$/.test(u.pathname) || u.pathname.split('/').some((seg) => seg === '..' || seg === '.') || u.pathname.includes('//')) {
    return { problem: 'url must be a plain path on the site.' };
  }
  const ext = /\.(pdf|jpg|png|webp|mp4)$/i.exec(u.pathname)?.[1]?.toLowerCase();
  if (!ext) return { problem: 'The file must be a .pdf, .jpg, .png, .webp or .mp4.' };
  return { url: href, ext };
}

/** A text argument: CRLF to LF, trimmed, 1..max characters, else null. */
function cleanText(v, max) {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\r\n?/g, '\n').trim();
  return t && t.length <= max ? t : null;
}

/**
 * @param {object} o
 * @param {ReturnType<import('./db.mjs').openDb>} o.db
 * @param {ReturnType<import('./team.mjs').createTeam>} o.team
 * @param {ReturnType<import('./inbox/store.mjs').createInboxStore>|null} [o.inbox]
 * @param {ReturnType<import('./wa-send.mjs').createSender>|null} [o.sender]
 * @param {{ refresh: (lead: object) => Promise<void> }|null} [o.backfill]
 * @param {ReturnType<import('./audit.mjs').createAudit>|null} [o.audit]
 * @param {{ enqueueStage?: Function }|null} [o.fanout]
 * @param {{ exact?: (ref: string) => object|null }|null} [o.inventory]
 * @param {{ ownNumberOk?: () => boolean }|null} [o.ownerTest]
 * @param {string|null} [o.ownerPhone]  the owner's digits (BONA_OWNER_JID): the account Claude acts under
 * @param {string|null} [o.keySha256]   BONA_MCP_ACTION_KEY_SHA256: 64 hex, else the route is dark
 * @param {ReturnType<import('./property-ledger.mjs').createLedger>|null} [o.propertyLedger]  which property PDF or link went to which chat
 * @param {string|null} [o.siteUrl]   the configured site (its https host is allowed for file.send, besides bona-real-estate.com)
 * @param {ReturnType<import('./property-catalog.mjs').createFactsheetCheck>|null} [o.factsheetCheck]  the picker's fact-sheet check (property.send)
 * @param {typeof globalThis.fetch} [o.fetchImpl]  file.send's HEAD and GET of the file (never followed through a redirect)
 */
export function createMcpAction({
  db, team, inbox = null, sender = null, backfill = null, audit = null, fanout = null, inventory = null, ownerTest = null,
  ownerPhone = null, keySha256 = null, limiter = null, authLimiter = null, now = () => Date.now(), log = () => {},
  propertyLedger = null, siteUrl = null, factsheetCheck = null, fetchImpl = (...a) => globalThis.fetch(...a),
}) {
  if (!db || !team) throw new TypeError('createMcpAction needs the store and the team');
  const on = typeof keySha256 === 'string' && KEY_HEX_RE.test(keySha256);
  const wantDigest = on ? Buffer.from(keySha256, 'hex') : null;
  const accounts = createAccounts({ db, team, now });
  const q = (sql) => db.db.prepare(sql);
  const owns = (p) => p === MCP_ACTION_PATH;

  const insertLog = q(`INSERT INTO mcp_action_log (id, request_id, action, actor, lead_id, ok, error, result_json, created, call_digest)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const updateLog = q('UPDATE mcp_action_log SET ok = ?, error = ?, result_json = ?, lead_id = COALESCE(lead_id, ?) WHERE request_id = ?');
  const priorLog = q('SELECT * FROM mcp_action_log WHERE request_id = ?');
  // The three send actions share the day's cap and the "one on its way" rule.
  const SEND_IN = SEND_ACTIONS.map((a) => `'${a}'`).join(', ');
  const sentToday = q(`SELECT COUNT(*) AS n FROM mcp_action_log WHERE action IN (${SEND_IN}) AND created >= ?
    AND (ok = 1 OR error IN ('send_uncertain', 'pending'))`);
  const optedOut = q(`SELECT 1 FROM reach_contacts WHERE status = 'opted_out' AND (lead_id = ? OR phone_e164 = ?) LIMIT 1`);
  const moveToDay = q('UPDATE mcp_action_log SET created = ? WHERE request_id = ?');
  // Newest message time of a chat = MAX(wa_messages.ts), epoch ms: the same history the read tool shows. wa_outbox.created is
  // left out on purpose (a reply is queued seconds before it goes out and may be declined, so its time is no chat message).
  // Only a pending or uncertain outbox row counts as a change, whatever its time.
  const chatNewest = q('SELECT MAX(ts) AS t, COUNT(*) AS n FROM wa_messages WHERE lead_id = ?');
  const chatInFlight = q(`SELECT 1 FROM wa_outbox WHERE lead_id = ? AND status IN ('pending','uncertain') LIMIT 1`);
  const chatPending = q(`SELECT 1 FROM mcp_action_log WHERE action IN (${SEND_IN}) AND lead_id = ? AND ok IS NULL
    AND error = 'pending' LIMIT 1`);

  // A send still `pending` at start-up was cut off by a restart (this process has none of its own yet): it may have
  // gone, so it counts against the day and its request_id answers "check WhatsApp", never a second send.
  q("UPDATE mcp_action_log SET ok = 0, error = 'send_uncertain', result_json = ? WHERE ok IS NULL")
    .run(JSON.stringify({ ok: false, error: 'send_uncertain', message: 'The server restarted while this was running; check the chat before sending again.' }));

  function send(res, status, payload, extra = {}) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', ...extra,
    });
    res.end(body);
  }
  const refusal = (code, message) => ({ status: STATUS[code], body: { ok: false, error: code, message } });
  const success = (result) => ({ status: 200, body: { ok: true, result } });
  const OPTED_OUT = () => refusal('not_allowed', 'This client opted out of messages from Bona (Reach); a person answers if they write.');
  const CAPPED = () => refusal('send_cap', `The Claude app sends ${SEND_CAP_PER_DAY} WhatsApp messages a day at most.`);
  const fail = (res, code, message, extra = {}) => send(res, STATUS[code], { ok: false, error: code, message }, extra);
  const limited = (res, gate) => fail(res, 'rate_limited', 'Too many requests; wait a minute.', { 'Retry-After': String(gate.retryAfterS ?? 30) });

  function keyOk(header) {
    const m = BEARER_RE.exec(String(header ?? ''));
    if (!m) return false;
    return timingSafeEqual(createHash('sha256').update(m[1], 'utf8').digest(), wantDigest);
  }

  /** The four fields, checked; null with the reason when the body is no request. */
  function parseBody(body) {
    if (!isObj(body)) return { bad: 'The body must be a JSON object.' };
    if (Object.keys(body).some((k) => !BODY_KEYS.has(k))) return { bad: 'Only action, args, actor and request_id are allowed.' };
    if (typeof body.action !== 'string' || !body.action || body.action.length > 64) return { bad: 'action must be a name.' };
    if (!isObj(body.args)) return { bad: 'args must be an object.' };
    if (body.actor !== 'owner' && body.actor !== 'saleh') return { bad: 'actor must be owner or saleh.' };
    if (typeof body.request_id !== 'string' || !UUID_V4_RE.test(body.request_id)) return { bad: 'request_id must be a uuid v4.' };
    return { action: body.action, args: body.args, who: body.actor, requestId: body.request_id.toLowerCase() };
  }

  /** The owner's account, when it is an active owner: Claude acts under it. */
  function ownerAccount() {
    const owner = ownerPhone ? team.getUserByPhone(ownerPhone) : null;
    return owner && owner.role === 'owner' && Number(owner.active) === 1 ? owner : null;
  }

  const ownNumberOk = () => {
    try { return ownerTest?.ownNumberOk?.() === true; } catch { return false; }
  };
  /** Rule 1 (lib/dashboard/routes.mjs openChat): an inbox chat, not excluded, not hidden by the rollback guard. */
  const openChat = (lead) => Boolean(lead && lead.inbox_state === 'in' && (lead.wa_jid || lead.wa_lid)
    && !isExcludedLead(team, db, lead) && !(lead.inbox_via && !ownNumberOk()));

  /**
   * Each action's arguments, exactly (an unknown one is refused, so a phone number or a jid cannot ride along).
   * Returns the clean values or a refusal.
   */
  function checkArgs(action, args) {
    const allowed = {
      'lead.stage': ['lead_id', 'stage'], 'lead.note': ['lead_id', 'text'], 'lead.task': ['lead_id', 'title', 'due_at', 'assignee'],
      'lead.assign': ['lead_id', 'agent'], 'viewing.book': ['lead_id', 'at', 'property_id', 'notes'], 'message.send': ['lead_id', 'text', 'unchanged_since'],
      'property.send': ['lead_id', 'property_id', 'mode', 'lang', 'caption', 'unchanged_since'],
      'file.send': ['lead_id', 'url', 'file_name', 'caption', 'unchanged_since'],
    }[action];
    const extra = Object.keys(args).filter((k) => !allowed.includes(k));
    if (extra.length) return refusal('bad_args', `Unknown argument for ${action}; allowed: ${allowed.join(', ')}.`);
    if (typeof args.lead_id !== 'string' || !LEAD_ID_RE.test(args.lead_id)) return refusal('bad_args', 'lead_id must be the lead id from ai_leads.');
    const v = { leadId: args.lead_id };
    switch (action) {
      case 'lead.stage':
        if (!STAGES.includes(args.stage)) return refusal('bad_args', `stage must be one of: ${STAGES.join(', ')}.`);
        v.stage = args.stage;
        break;
      case 'lead.note':
        v.text = cleanText(args.text, MAX_NOTE);
        if (!v.text) return refusal('bad_args', `text must be 1 to ${MAX_NOTE} characters.`);
        break;
      case 'lead.task':
        v.title = cleanText(args.title, MAX_TITLE);
        if (!v.title) return refusal('bad_args', `title must be 1 to ${MAX_TITLE} characters.`);
        v.dueTs = null;
        if (args.due_at !== undefined && args.due_at !== null) {
          v.dueTs = parseWhen(args.due_at);
          if (v.dueTs === null) return refusal('bad_args', 'due_at must be an ISO 8601 date and time.');
        }
        // Refused after the dedupe (logged): a well-formed request Bona cannot do, not a bad body.
        v.assignee = args.assignee !== undefined && args.assignee !== null;
        break;
      case 'lead.assign':
        v.agent = typeof args.agent === 'string' ? args.agent.trim() : '';
        if (!v.agent || v.agent.length > 254) return refusal('bad_args', 'agent must be a user id or a sign-in email.');
        break;
      case 'viewing.book': {
        v.dueTs = parseWhen(args.at);
        if (v.dueTs === null) return refusal('bad_args', 'at must be an ISO 8601 date and time.');
        if (v.dueTs <= now()) return refusal('bad_args', 'at must be in the future.');
        v.property = null;
        if (args.property_id !== undefined && args.property_id !== null) {
          const ref = typeof args.property_id === 'string' ? args.property_id.trim().toUpperCase() : '';
          const listing = PROPERTY_RE.test(ref) ? inventory?.exact?.(ref) : null;
          if (!listing) return refusal('bad_args', 'property_id must be a Bona listing id (BONA-001).');
          v.property = String(listing.id ?? ref).toUpperCase();
        }
        v.notes = null;
        if (args.notes !== undefined && args.notes !== null) {
          if (typeof args.notes !== 'string' || args.notes.length > MAX_VIEWING_NOTES) return refusal('bad_args', `notes must be text of ${MAX_VIEWING_NOTES} characters at most.`);
          v.notes = cleanText(args.notes, MAX_VIEWING_NOTES);
        }
        break;
      }
      case 'message.send':
        v.text = cleanText(args.text, MAX_MESSAGE);
        if (!v.text) return refusal('bad_args', `text must be 1 to ${MAX_MESSAGE} characters.`);
        break;
      case 'property.send': {
        const ref = typeof args.property_id === 'string' ? args.property_id.trim().toUpperCase() : '';
        if (!PROPERTY_RE.test(ref)) return refusal('bad_args', 'property_id must be a Bona listing id (BONA-W003).');
        v.property = ref;
        if (args.mode !== undefined && args.mode !== 'pdf' && args.mode !== 'link') return refusal('bad_args', 'mode must be "pdf" or "link".');
        v.mode = args.mode ?? 'pdf';
        if (args.lang !== undefined && args.lang !== 'en' && args.lang !== 'ar') return refusal('bad_args', 'lang must be "en" or "ar".');
        v.lang = args.lang ?? null;
        v.caption = null;
        if (args.caption !== undefined && args.caption !== null) {
          v.caption = cleanText(args.caption, MAX_CAPTION);
          if (!v.caption) return refusal('bad_args', `caption must be 1 to ${MAX_CAPTION} characters.`);
        }
        break;
      }
      case 'file.send': {
        const f = checkFileUrl(args.url, siteUrl);
        if (f.problem) return refusal('bad_args', f.problem);
        v.url = f.url;
        v.ext = f.ext;
        v.fileName = null;
        if (args.file_name !== undefined && args.file_name !== null) {
          v.fileName = cleanText(args.file_name, 120);
          if (!v.fileName || /[\\/]/.test(v.fileName)) return refusal('bad_args', 'file_name must be a plain name of 1 to 120 characters.');
        }
        v.caption = null;
        if (args.caption !== undefined && args.caption !== null) {
          v.caption = cleanText(args.caption, MAX_CAPTION);
          if (!v.caption) return refusal('bad_args', `caption must be 1 to ${MAX_CAPTION} characters.`);
        }
        break;
      }
      default:
        break;
    }
    // Optional guard on the three sends (Lisa's desk): "empty", or an ISO 8601 time with an explicit zone (UTC "Z" expected), at most 40 characters.
    if (SEND_ACTIONS.includes(action) && args.unchanged_since !== undefined) {
      const u = args.unchanged_since;
      if (u === 'empty') v.unchangedSince = 'empty';
      else {
        const ms = typeof u === 'string' && /(Z|[+-]\d{2}:\d{2})$/.test(u) ? parseWhen(u) : null;
        if (ms === null) return refusal('bad_args', 'unchanged_since must be "empty" or an ISO 8601 time with a zone, e.g. 2026-12-19T10:15:30.000Z.');
        v.unchangedSince = ms;
      }
    }
    return { v };
  }

  /* ---------------- the actions that write the store only (one transaction with their log row) ---------------- */

  const via = (who) => `claude:${who}`;

  function leadStage(v, owner, who, t) {
    const history = db.setStage(v.leadId, v.stage, { actor: via(who), now: t });
    const updated = db.getLead(v.leadId);
    const queue = fanout?.enqueueStage ?? ((lead, opts) => enqueueStage(db, lead, opts));
    queue(updated, { stage: v.stage, valueSar: updated.value_sar, now: t });
    return {
      ...success({ lead_id: v.leadId, stage: v.stage, stage_ts: t, history_id: history.id }),
      after: () => audit?.record({ userId: owner.user_id, action: 'stage', target: v.leadId, meta: { stage: v.stage, via: via(who) } }),
    };
  }

  function leadNote(v, owner, who, t, lead) {
    const tp = db.addTouchpoint({
      lead_id: v.leadId, ts: t, channel: 'manual', event_type: 'note',
      listing_id: lead.listing_id ?? null, meta: { note: v.text, actor: via(who), actor_id: owner.user_id },
    });
    db.updateLead(v.leadId, { notes: lead.notes ? `${lead.notes}\n${v.text}` : v.text, updated: t });
    return {
      ...success({ lead_id: v.leadId, touchpoint_id: tp.id }),
      after: () => audit?.record({ userId: owner.user_id, action: 'note', target: v.leadId, meta: { via: via(who) } }),
    };
  }

  function leadTask(v, owner, who, t) {
    const task = addTask(db, { leadId: v.leadId, kind: 'followup', source: via(who), reason: 'Added from the Claude app', details: { note: v.title }, dueTs: v.dueTs, now: t });
    return {
      ...success({ lead_id: v.leadId, task_id: task.task_id, kind: task.kind, status: task.status, due_ts: task.due_ts, due_at: iso(task.due_ts) }),
      after: () => audit?.record({ userId: owner.user_id, action: 'lead_task', target: v.leadId, meta: { taskId: task.task_id, kind: task.kind, status: task.status, via: via(who) } }),
    };
  }

  function leadAssign(v, owner, who, _t, lead) {
    if (!inbox) return refusal('not_allowed', 'The inbox is not set up on this server.');
    // The dashboard's inbox handler: inbox chats only, any active person (lib/dashboard/routes.mjs inboxHandler).
    if (!openChat(lead)) return refusal('not_allowed', 'Only a chat in the Bona inbox has a handler.');
    const target = v.agent.includes('@') ? accounts.userByEmail(v.agent) : team.getUser(v.agent);
    if (!target || Number(target.active) !== 1) return refusal('bad_args', 'No active team member has that user id or sign-in email.');
    inbox.setHandler(v.leadId, target.user_id);
    return {
      ...success({ lead_id: v.leadId, handler_user_id: target.user_id, handler_name: target.name }),
      after: () => audit?.record({ userId: owner.user_id, action: 'handler', target: v.leadId, meta: { to: target.user_id, via: via(who) } }),
    };
  }

  function viewingBook(v, owner, who, t) {
    // A viewing task, as the dashboard's task form adds one (status requested); the calendar booking stays the
    // assistant's (lib/viewing.mjs), so it is not on Google Calendar.
    const task = addTask(db, { leadId: v.leadId, kind: 'viewing', source: via(who), reason: 'Booked from the Claude app', details: v.notes ? { note: v.notes } : {}, dueTs: v.dueTs, now: t });
    if (v.property) q("UPDATE lead_tasks SET details = json_set(details, '$.listing_id', ?) WHERE task_id = ?").run(v.property, task.task_id);
    return {
      ...success({ lead_id: v.leadId, task_id: task.task_id, kind: 'viewing', status: task.status, due_ts: task.due_ts, due_at: iso(task.due_ts), property_id: v.property, on_calendar: false }),
      after: () => audit?.record({ userId: owner.user_id, action: 'lead_task', target: v.leadId, meta: { taskId: task.task_id, kind: 'viewing', status: task.status, via: via(who) } }),
    };
  }

  const SYNC = { 'lead.stage': leadStage, 'lead.note': leadNote, 'lead.task': leadTask, 'lead.assign': leadAssign, 'viewing.book': viewingBook };

  /* ---------------- the three sends: message.send, property.send, file.send ---------------- */

  /** How each of the sender's refusals is answered here. */
  const REPLY_CODES = {
    replies_off: ['sends_off', 'Replies to clients are off (Team page).'],
    sending_disabled: ['sends_off', "Sending from Bona's WhatsApp number is off (Team page)."],
    rate_limited: ['send_cap', "Bona's WhatsApp sending limit is reached; try later."],
    stale: ['not_allowed', 'The chat changed or another reply is on its way; read it again first.'],
    lid_only: ['not_allowed', 'This chat has no phone number to answer on.'],
    excluded: ['not_allowed', 'This number is a colleague or on the never list.'],
    not_in_inbox: ['not_allowed', 'This chat is not in the Bona inbox.'],
    inactive_user: ['not_allowed', "The owner's account is not active."],
    not_found: ['not_found', 'No lead has that id.'],
    bad_text: ['bad_args', 'The text cannot be sent.'],
    bad_media: ['bad_args', 'The file cannot be sent.'],
    busy: ['not_allowed', 'Another file is being sent; try again in a minute.'],
  };

  /**
   * THE preflight of every send, right before its outbox row (design-bona.md §2.8): read the chat from WhatsApp, then, asked AGAIN after
   * that await (a switch, the account or the chat may have changed): the switches, the owner's account, an open chat, Reach opt-out, the
   * optional `unchanged_since` guard, and the day's cap with this send counted (the reservation moves to the day the message goes out).
   * Returns `{ refused: <refusal> }` or `{ ownerNow, lead, sendId }`. The caller does no await between this and the sender's outbox row.
   */
  async function sendPreflight({ requestId }, v) {
    // Read from WhatsApp first, as the dashboard does before a reply: the revision then covers what is really there.
    try { await backfill?.refresh?.(db.getLead(v.leadId)); } catch (err) {
      log({ level: 'warn', evt: 'mcp.refresh_failed', leadId: v.leadId, error: err?.code ?? err?.name ?? 'error' });
    }
    // Asked again after the await: a switch, the account or the chat may have changed meanwhile.
    if (!team.isOn('mcp_writes')) return { refused: refusal('writes_off', 'Changes from the Claude app are off (Team page).') };
    if (!team.isOn('mcp_sends')) return { refused: refusal('sends_off', 'WhatsApp messages from the Claude app are off (Team page).') };
    const ownerNow = ownerAccount();
    if (!ownerNow) return { refused: refusal('not_allowed', "The owner's account is not an active owner.") };
    const lead = db.getLead(v.leadId);
    if (!openChat(lead)) return { refused: refusal('not_allowed', 'This chat is not in the Bona inbox.') };
    if (optedOut.get(v.leadId, lead.phone_e164 ?? null)) return { refused: OPTED_OUT() };
    // Optional guard (Lisa's desk): anything written in this chat since the caller read it, after the refresh above, stops the send.
    if (v.unchangedSince !== undefined) {
      const newest = chatNewest.get(v.leadId);
      const changed = chatInFlight.get(v.leadId) != null
        || (v.unchangedSince === 'empty' ? newest.n > 0 : newest.t !== null && newest.t > v.unchangedSince);
      if (changed) return { refused: refusal('changed', 'the chat has new messages since you read it: read it again') };
    }
    // The day is the one the message goes out on: the reservation moves there (a refresh can cross Riyadh midnight),
    // then the cap is asked again with this send counted. After this the sender may still make the send wait for its one media slot, so a
    // photo or video asks the same switches again INSIDE the slot (`slotRecheck`); a PDF by URL has no such hook (wa-send.mjs gives none).
    const dispatchAt = now();
    moveToDay.run(dispatchAt, requestId);
    if (sentToday.get(riyadhDayStart(dispatchAt)).n > SEND_CAP_PER_DAY) return { refused: CAPPED() };
    return { ownerNow, lead, sendId: sendIdOf(requestId) };
  }

  /** What a sender answer is: accepted, uncertain (it may have gone, or is still on its way: never sent again) or failed. */
  function outcomeOf(out) {
    const inFlight = (out.duplicate && (out.status === 'pending' || out.status === 'uncertain')) || (!out.ok && out.error === 'in_progress');
    return out.ok ? 'accepted' : (out.uncertain || inFlight) ? 'uncertain' : 'failed';
  }
  const sendIdOf = (requestId) => `mcp_${createHash('sha256').update(requestId, 'utf8').digest('hex').slice(0, 32)}`;

  /**
   * The checks of `sendPreflight` that can change while a media send waits for the sender's one slot, asked again INSIDE the slot (R1 M2):
   * both Claude switches, the owner's account, an open chat, Reach opt-out, and the reservation's day (it moves to today; the cap is counted
   * again). Synchronous. Returns a refusal or null.
   */
  function slotRecheck({ requestId }, v) {
    if (!team.isOn('mcp_writes')) return refusal('writes_off', 'Changes from the Claude app are off (Team page).');
    if (!team.isOn('mcp_sends')) return refusal('sends_off', 'WhatsApp messages from the Claude app are off (Team page).');
    if (!ownerAccount()) return refusal('not_allowed', "The owner's account is not an active owner.");
    const lead = db.getLead(v.leadId);
    if (!openChat(lead)) return refusal('not_allowed', 'This chat is not in the Bona inbox.');
    if (optedOut.get(v.leadId, lead.phone_e164 ?? null)) return OPTED_OUT();
    const t = now();
    moveToDay.run(t, requestId);
    if (sentToday.get(riyadhDayStart(t)).n > SEND_CAP_PER_DAY) return CAPPED();
    return null;
  }

  /**
   * A throw around a send: with an outbox row for this send it may have gone (`send_uncertain`, counted); with none nothing reached
   * the provider (the row is written before it), so the answer is a plain definite error and the day's reservation is released (R1 M5).
   */
  function sendThrew({ requestId }, v, mark = null) {
    // The definite error only when the outbox WAS read and has no row for this send. A lookup that throws, or no lookup at all, is "unknown":
    // the send may have gone, so it stays send_uncertain, counted, with its ledger row (R2 S1).
    let row = null; let read = false;
    try { if (typeof inbox?.getOutbox === 'function') { row = inbox.getOutbox(sendIdOf(requestId)); read = true; } } catch { read = false; }
    if (row || !read || (row !== null && row !== undefined)) return refusal('send_uncertain', 'Something went wrong while sending; it may have gone. Check the chat before sending again.');
    settleMark(mark, 'failed', {}, v.leadId);
    return refusal('internal', 'Something went wrong before anything was sent; nothing was sent. Try again with a new request_id.');
  }
  const UNSURE = 'WhatsApp did not confirm; it may have gone. Check the chat before sending again.';

  /** The refusal of a send that did not go: the sender's code mapped, else a plain failure. `feature` names the switch a media send needs. */
  function failedSend(out, feature = null) {
    if (!out.duplicate && out.error === 'feature_off') {
      return refusal('sends_off', feature === 'inbox_picker' ? 'Sending a property or a PDF needs the Team page switch "Send a property" (inbox_picker).'
        : 'Sending a photo or video needs the Team page switch "Photos, files and voice notes" (inbox_attach).');
    }
    const [code, message] = !out.duplicate && Object.hasOwn(REPLY_CODES, out.error) ? REPLY_CODES[out.error] : ['send_failed', 'WhatsApp did not take the message; nothing was sent.'];
    return refusal(code, message);
  }

  const auditSend = (ownerNow, who, leadId, out, outcome, kind = null) => {
    // Audited once per request that reached WhatsApp, as the dashboard does (lib/dashboard/routes.mjs inboxReply).
    const attempted = out.ok || out.uncertain || out.error === 'network' || String(out.error ?? '').startsWith('http_');
    if (!out.duplicate && attempted) audit?.record({ userId: ownerNow.user_id, action: 'reply_sent', target: leadId, meta: { status: outcome, via: via(who), ...(kind ? { kind } : {}) } });
  };

  async function messageSend(ctx, v) {
    const { requestId, who } = ctx;
    const finish = (out) => {
      updateLog.run(out.body.ok ? 1 : 0, out.body.ok ? null : out.body.error, JSON.stringify(out.body), v.leadId, requestId);
      return out;
    };
    const pf = await sendPreflight(ctx, v);
    if (pf.refused) return finish(pf.refused);
    const { ownerNow, sendId } = pf;
    let out;
    try {
      out = await sender.reply({ sendId, leadId: v.leadId, userId: ownerNow.user_id, text: v.text, seenRev: inbox.revision(v.leadId) });
    } catch (err) {
      log({ level: 'error', evt: 'mcp.send_threw', leadId: v.leadId, error: err?.code ?? err?.name ?? 'error' });
      return finish(sendThrew(ctx, v));
    }
    const outcome = outcomeOf(out);
    auditSend(ownerNow, who, v.leadId, out, outcome);
    if (outcome === 'accepted') return finish(success({ lead_id: v.leadId, send_id: out.sendId ?? sendId, status: 'accepted' }));
    if (outcome === 'uncertain') return finish(refusal('send_uncertain', UNSURE));
    return finish(failedSend(out));
  }

  /* ---- property.send ---- */

  const riyadhDate = (t) => new Date(t + RIYADH_OFFSET_MS).toISOString().slice(0, 10);

  /**
   * The listing, its PDF (mode pdf) and the language, or a refusal. Reads only: nothing is sent, written or asked of the site. A listing
   * with no brochure has its fact sheet when the picker's check (switch inbox_picker ON) already knows the file is there; a refusal for a
   * sheet it does not know yet carries the address to ask it about (`ask`).
   */
  function propertyPlan(v, lead) {
    const found = typeof inventory?.exact === 'function' ? getPickerItem(inventory, v.property, { siteUrl: siteUrl ?? inventory.siteUrl ?? null }) : null;
    if (!found) return { refused: refusal('not_found', 'No listing on offer has that id.') };
    const { listing, item } = found;
    let lastText = '';
    try { lastText = (inbox?.messagesFor?.(v.leadId, { limit: 20 }) ?? []).filter((m) => m.direction === 'in').at(-1)?.text ?? ''; } catch { lastText = ''; }
    const lang = v.lang ?? clientLang(lead, lastText);
    let pdf = null;
    if (v.mode === 'pdf') {
      if (BLOCKED_BROCHURES.includes(listing.id)) return { refused: refusal('not_allowed', 'This brochure is held back; send the link instead.') };
      const sp = siteUrl ?? inventory.siteUrl ?? null;
      const check = factsheetCheck && team.isOn('inbox_picker') ? factsheetCheck : null;
      pdf = pdfFor(listing, lang, { siteUrl: sp, factsheetExists: (u) => check?.peek(u) === true });
      if (!pdf.source) {
        const sheet = check ? pdfFor(listing, lang, { siteUrl: sp, factsheetExists: () => true }).url ?? null : null;
        return {
          refused: refusal('bad_args', 'This listing has no PDF to send; send the link instead.'),
          ask: sheet && check.peek(sheet) === null ? sheet : null,
        };
      }
    }
    return { listing, item, lang, pdf };
  }

  /** Already sent into this chat (any sender) = not_allowed with the date; an unreadable ledger fails closed. */
  function sentBefore(leadId, listingId, mode) {
    if (!propertyLedger) return null;
    let row;
    try { row = propertyLedger.alreadySent(leadId, listingId, { mode }); } catch {
      return refusal('send_failed', 'Cannot read what was sent to this chat before; nothing was sent.');
    }
    if (row) return refusal('not_allowed', `Already sent to this chat on ${riyadhDate(row.created)} (${mode}); a person can send it again from the inbox.`);
    // Second source (R1 B6): the AI's own document rows in the outbox (they name the listing in their caption).
    if (mode === 'pdf') {
      try { if (botPdfInOutbox(db, leadId, listingId)) return refusal('not_allowed', 'Already sent to this chat by the assistant (pdf); a person can send it again from the inbox.'); } catch {
        return refusal('send_failed', 'Cannot read what was sent to this chat before; nothing was sent.');
      }
    }
    return null;
  }

  /**
   * The ledger row is written BEFORE the sender is called, as `uncertain` (a restart in the seconds of the send then still leaves it: never a
   * second PDF), and settled after: accepted, kept as uncertain, or deleted when the send definitely did not go (R1 B6, Claude C4).
   * A ledger that cannot be written never changes the answer (it was read just before, so an unreadable one was refused already).
   */
  function markBefore({ leadId, listingId, mode, ownerNow, source, sendId }) {
    if (!propertyLedger) return { id: null };
    try {
      // The chat must still be an open inbox chat (R1 B5 b): a chat purged or marked "not a client" since the send began gets no row and no send.
      if (!openChat(db.getLead(leadId))) {
        log({ level: 'warn', evt: 'mcp.ledger_skipped', leadId, code: 'chat_gone' });
        return { refused: refusal('not_allowed', 'This chat is not in the Bona inbox.') };
      }
      return { id: propertyLedger.record({ leadId, listingId, mode, origin: 'mcp', actor: ownerNow.user_id, source, status: 'uncertain', sendId }).id };
    } catch (err) {
      // Fail closed (R2 S2): no ledger row = no provider call; the failed answer frees the day's reservation.
      log({ level: 'error', evt: 'mcp.ledger_failed', leadId, error: err?.code ?? err?.name ?? 'error' });
      return { refused: refusal('send_failed', 'Could not record the send; nothing was sent. Try again with a new request_id.') };
    }
  }
  function settleMark(rowId, outcome, out, leadId) {
    if (rowId === null || rowId === undefined || !propertyLedger || out?.duplicate) return;
    try {
      // A chat that left the inbox while the send ran keeps no row either (R1 B5 b).
      const gone = !openChat(db.getLead(leadId));
      if (gone) log({ level: 'warn', evt: 'mcp.ledger_skipped', leadId, code: 'chat_gone' });
      propertyLedger.settle(rowId, gone ? null : outcome === 'accepted' ? 'accepted' : outcome === 'uncertain' ? 'uncertain' : null);
    } catch (err) {
      log({ level: 'error', evt: 'mcp.ledger_failed', leadId, error: err?.code ?? err?.name ?? 'error' });
    }
  }

  async function propertySend(ctx, v) {
    const { requestId, who } = ctx;
    const finish = (out) => {
      updateLog.run(out.body.ok ? 1 : 0, out.body.ok ? null : out.body.error, JSON.stringify(out.body), v.leadId, requestId);
      return out;
    };
    const lead0 = db.getLead(v.leadId);
    let plan0 = propertyPlan(v, lead0);
    if (plan0.ask) {
      await factsheetCheck.check(plan0.ask); // its HEAD, about 10 s at most; the answer is kept, so the last look below needs no await
      plan0 = propertyPlan(v, lead0);
    }
    if (plan0.refused) return finish(plan0.refused);
    const early = sentBefore(v.leadId, plan0.listing.id, v.mode);
    if (early) return finish(early);
    const pf = await sendPreflight(ctx, v);
    if (pf.refused) return finish(pf.refused);
    const { ownerNow, lead, sendId } = pf;
    // Last look, no await before the sender's outbox row: the listing as it is now, and the ledger again.
    const plan = propertyPlan(v, lead);
    if (plan.refused) return finish(plan.refused);
    const again = sentBefore(v.leadId, plan.listing.id, v.mode);
    if (again) return finish(again);
    const { listing, item, lang, pdf } = plan;
    const marked = markBefore({ leadId: v.leadId, listingId: listing.id, mode: v.mode, ownerNow, source: pdf?.source ?? 'page', sendId });
    if (marked.refused) return finish(marked.refused);
    const mark = marked.id;
    let out;
    try {
      if (v.mode === 'pdf') {
        out = await sender.replyMedia({
          sendId, leadId: v.leadId, userId: ownerNow.user_id, seenRev: inbox.revision(v.leadId), caption: v.caption ?? '', feature: 'inbox_picker',
          media: { type: 'document', mimetype: 'application/pdf', fileName: pdf.fileName, url: pdf.url },
        });
      } else {
        out = await sender.reply({
          sendId, leadId: v.leadId, userId: ownerNow.user_id, seenRev: inbox.revision(v.leadId),
          text: [v.caption, linkText(item, lang)].filter(Boolean).join('\n\n'),
        });
      }
    } catch (err) {
      log({ level: 'error', evt: 'mcp.send_threw', leadId: v.leadId, error: err?.code ?? err?.name ?? 'error' });
      return finish(sendThrew(ctx, v, mark));
    }
    const outcome = outcomeOf(out);
    auditSend(ownerNow, who, v.leadId, out, outcome, 'property');
    settleMark(mark, outcome, out, v.leadId);
    if (outcome === 'accepted') return finish(success({ lead_id: v.leadId, property_id: listing.id, mode: v.mode, send_id: out.sendId ?? sendId, status: 'accepted' }));
    if (outcome === 'uncertain') return finish(refusal('send_uncertain', out.error === 'in_progress' ? 'This send is still on its way; do not send it again. Check the chat in a minute.' : UNSURE));
    return finish(failedSend(out, 'inbox_picker'));
  }

  /* ---- file.send ---- */

  let readingFile = false; // one file's bytes in memory at a time (MemoryMax 512M)

  /** The HEAD of the file: no redirect, a size, a type that matches the extension. Returns `{ size }` or `{ refused }`. */
  async function headFile(v) {
    const want = FILE_TYPES[v.ext];
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), FILE_HEAD_MS);
    try {
      const res = await fetchImpl(v.url, { method: 'HEAD', redirect: 'manual', signal: ac.signal });
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return { refused: refusal('bad_args', 'The file address redirects; give its final address on the Bona site.') };
      if (!res.ok) return { refused: refusal('bad_args', `The file cannot be read from the site (status ${Number(res.status) || 'none'}).`) };
      const size = Number(res.headers?.get?.('content-length'));
      if (!Number.isSafeInteger(size) || size <= 0) return { refused: refusal('bad_args', 'The site did not say how big the file is; nothing was sent.') };
      if (size > MAX_FILE_SEND_BYTES) return { refused: refusal('bad_args', 'The file is bigger than 25 MB; nothing was sent.') };
      const type = String(res.headers?.get?.('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (type !== want.mime) return { refused: refusal('bad_args', `The site serves this file as another type than .${v.ext}; nothing was sent.`) };
      return { size };
    } catch {
      return { refused: refusal('send_failed', 'The file could not be read from the site; nothing was sent.') };
    } finally {
      clearTimeout(timer);
    }
  }

  /** A photo or video: its bytes, read with a hard cap, no redirect, and checked against the extension. Returns `{ buf }` or `{ refused }`. */
  async function getFile(v) {
    const want = FILE_TYPES[v.ext];
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), FILE_GET_MS);
    try {
      const res = await fetchImpl(v.url, { method: 'GET', redirect: 'manual', signal: ac.signal });
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return { refused: refusal('bad_args', 'The file address redirects; give its final address on the Bona site.') };
      if (!res.ok || !res.body?.getReader) return { refused: refusal('bad_args', 'The file cannot be read from the site; nothing was sent.') };
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_FILE_SEND_BYTES) { ac.abort(); return { refused: refusal('bad_args', 'The file is bigger than 25 MB; nothing was sent.') }; }
        chunks.push(value);
      }
      const buf = Buffer.concat(chunks, total);
      let sniffed;
      try { sniffed = sniffFile(buf, `x.${v.ext}`); } catch { return { refused: refusal('bad_args', `The file is not a real .${v.ext}; nothing was sent.`) }; }
      if (sniffed.mime !== want.mime) return { refused: refusal('bad_args', `The file is not a real .${v.ext}; nothing was sent.`) };
      return { buf };
    } catch {
      return { refused: refusal('send_failed', 'The file could not be read from the site; nothing was sent.') };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The listing a PDF under `/listings/<slug>/` belongs to, resolved by its slug (case-insensitive, any allowed host) against the CURRENT
   * catalogue. `{ none: true }` = not a listing file; `{ refused }` = a listing PDF that cannot be resolved or an unreadable catalogue
   * (fail closed); `{ listing }` = the owner, whose held-back, "already sent" and ledger rules then apply exactly as for property.send.
   */
  function listingOfPdf(url) {
    // ANY path under /listings/<slug>/ belongs to that listing (R2 S6), nested folders included.
    const m = /^\/listings\/([^/]+)\/.+$/i.exec(new URL(url).pathname);
    if (!m) return { none: true };
    let all = null;
    try { all = typeof inventory?.all === 'function' ? inventory.all() : null; } catch { all = null; }
    if (!Array.isArray(all)) return { refused: refusal('send_failed', 'The catalogue cannot be read; nothing was sent.') };
    const slug = m[1].toLowerCase();
    const listing = all.find((l) => typeof l.slug === 'string' && l.slug.toLowerCase() === slug) ?? null;
    if (!listing) return { refused: refusal('not_found', 'No listing on offer has that file; nothing was sent.') };
    // The held-back rule first: it covers every PDF under the listing, whatever its name.
    if (BLOCKED_BROCHURES.includes(listing.id)) return { listing };
    // The picker's offered-status rule (property-catalog.mjs getPickerItem): a listing sold or withdrawn meanwhile is not sent (R2 S3).
    if (!OFFERED_STATUS.has(String(listing.status ?? 'available'))) return { refused: refusal('not_found', 'No listing on offer has that file; nothing was sent.') };
    // A PDF that is not this listing's own brochure or fact sheet is not sent from here (R2 S6). With no site base the fact-sheet path is
    // relative: it is resolved against the request URL, which checkFileUrl already held to Bona's own hosts (F4, Codex C4).
    const sp = siteUrl ?? inventory.siteUrl ?? null;
    const own = new Set([brochureUrlOn(listing.brochureUrl, sp), factsheetUrl(listing, 'en', sp), factsheetUrl(listing, 'ar', sp)].filter(Boolean).map((u) => new URL(u, url).pathname.toLowerCase()));
    if (!own.has(new URL(url).pathname.toLowerCase())) return { refused: refusal('not_allowed', 'This PDF is not the listing\'s brochure; send the listing with property.send.') };
    return { listing };
  }

  /**
   * One file.send. A photo or video holds `readingFile` from its GET until the send has ended (every path releases it: refusal, throw, timeout,
   * success), so at most one file's bytes and base64 are alive at a time (R1 M3). Its base64 is built only INSIDE the sender's slot, by the
   * loader, which first asks again everything the preflight asked (R1 M2); a PDF goes by URL and the sender has no hook inside its slot for it.
   */
  async function fileSend(ctx, v) {
    const lock = { held: false };
    try { return await fileSendBody(ctx, v, lock); } finally { if (lock.held) readingFile = false; }
  }

  async function fileSendBody(ctx, v, lock) {
    const { requestId, who } = ctx;
    const finish = (out) => {
      updateLog.run(out.body.ok ? 1 : 0, out.body.ok ? null : out.body.error, JSON.stringify(out.body), v.leadId, requestId);
      return out;
    };
    const want = FILE_TYPES[v.ext];
    let owned = null;
    if (want.mime === 'application/pdf') {
      const r = listingOfPdf(v.url);
      if (r.refused) return finish(r.refused);
      owned = r.listing ?? null;
    }
    if (owned && BLOCKED_BROCHURES.includes(owned.id)) return finish(refusal('not_allowed', 'This brochure is held back; send the link instead.'));
    if (owned) { const early = sentBefore(v.leadId, owned.id, 'pdf'); if (early) return finish(early); }
    const head = await headFile(v);
    if (head.refused) return finish(head.refused);
    let bytes = null;
    if (v.ext !== 'pdf') {
      if (readingFile) return finish(refusal('not_allowed', 'Another file is being prepared; try again in a minute.'));
      readingFile = true;
      lock.held = true;
      const got = await getFile(v);
      if (got.refused) return finish(got.refused);
      bytes = got.buf;
    }
    const pf = await sendPreflight(ctx, v);
    if (pf.refused) return finish(pf.refused);
    const { ownerNow, sendId } = pf;
    if (owned) {
      // The catalogue again, after the last await of the preflight (R2 S3): sold, withdrawn or removed meanwhile = nothing sent.
      const now2 = listingOfPdf(v.url);
      if (now2.refused) return finish(now2.refused);
      owned = now2.listing ?? null;
    }
    if (owned) {
      if (BLOCKED_BROCHURES.includes(owned.id)) return finish(refusal('not_allowed', 'This brochure is held back; send the link instead.'));
      const again = sentBefore(v.leadId, owned.id, 'pdf');
      if (again) return finish(again);
    }
    const name = cleanName(v.fileName ?? decodeURIComponent(new URL(v.url).pathname.split('/').pop() ?? ''), v.ext);
    const feature = v.ext === 'pdf' ? 'inbox_picker' : 'inbox_attach';
    const marked = owned ? markBefore({ leadId: v.leadId, listingId: owned.id, mode: 'pdf', ownerNow, source: 'file', sendId }) : { id: null };
    if (marked.refused) return finish(marked.refused);
    const mark = marked.id;
    let inSlot = null; // why the in-slot recheck refused, if it did
    const media = v.ext === 'pdf'
      ? { type: 'document', mimetype: want.mime, fileName: name, url: v.url }
      : { type: want.type, mimetype: want.mime, fileName: name };
    // Inside the sender's slot, right before the file is read for the provider: the switches, the owner's account, the open chat, the opt-out
    // and the day of the reservation are asked AGAIN, because the send may have waited there (R1 M2). A refusal = no provider call.
    const loadBase64 = bytes ? () => {
      inSlot = slotRecheck(ctx, v);
      if (inSlot) return null;
      const b64 = bytes.toString('base64');
      bytes = null;
      return b64;
    } : null;
    let out;
    try {
      out = await sender.replyMedia({
        sendId, leadId: v.leadId, userId: ownerNow.user_id, seenRev: inbox.revision(v.leadId), caption: v.caption ?? '', feature, media, ...(loadBase64 ? { loadBase64 } : {}),
      });
    } catch (err) {
      log({ level: 'error', evt: 'mcp.send_threw', leadId: v.leadId, error: err?.code ?? err?.name ?? 'error' });
      return finish(sendThrew(ctx, v, mark));
    }
    if (inSlot) { settleMark(mark, 'failed', {}, v.leadId); return finish(inSlot); }
    const outcome = outcomeOf(out);
    auditSend(ownerNow, who, v.leadId, out, outcome, 'file');
    settleMark(mark, outcome, out, v.leadId);
    // The answer and the log row carry only the kind and the extension, never the caller's file name (it may hold a client's name).
    if (outcome === 'accepted') return finish(success({ lead_id: v.leadId, send_id: out.sendId ?? sendId, kind: want.type, ext: v.ext, status: 'accepted' }));
    if (outcome === 'uncertain') return finish(refusal('send_uncertain', out.error === 'in_progress' ? 'This send is still on its way; do not send it again. Check the chat in a minute.' : UNSURE));
    return finish(failedSend(out, feature));
  }

  const SEND_RUN = { 'message.send': messageSend, 'property.send': propertySend, 'file.send': fileSend };

  /* ---------------- the route ---------------- */

  async function handle({ req, res, p, ip }) {
    if (!on || !owns(p)) return send(res, 404, { error: 'not_found' });
    if (limiter) {
      const gate = limiter.take(`mcp:${ip}`);
      if (!gate.ok) return limited(res, gate);
    }
    // The key first, before the method and before any body: a stranger gets nothing buffered, parsed or told.
    if (authLimiter) {
      const peek = authLimiter.peek(`mcpauth:${ip}`);
      if (!peek.ok) return limited(res, peek);
    }
    if (!keyOk(req.headers.authorization)) {
      const miss = authLimiter ? authLimiter.take(`mcpauth:${ip}`) : { ok: true };
      log({ level: 'warn', evt: 'mcp.unauthorized', blocked: !miss.ok });
      if (!miss.ok) return limited(res, miss);
      return fail(res, 'unauthorized', 'Missing or wrong key.', { Connection: 'close' });
    }
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method_not_allowed', message: 'POST only.' }, { Allow: 'POST' });
    const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return fail(res, 'bad_args', 'The body must be JSON (Content-Type: application/json).', { Connection: 'close' });
    let raw;
    try {
      raw = await readRaw(req, MAX_BODY_BYTES);
    } catch (err) {
      if (err?.code === 'BODY_TOO_LARGE') return fail(res, 'bad_args', 'The body is too large.', { Connection: 'close' });
      throw err;
    }
    let json;
    try { json = JSON.parse(raw.toString('utf8')); } catch { return fail(res, 'bad_args', 'The body is not JSON.'); }
    const req1 = parseBody(json);
    if (req1.bad) return fail(res, 'bad_args', req1.bad);
    const { action, args, who, requestId } = req1;
    if (!ACTIONS.includes(action)) return fail(res, 'unknown_action', `Known actions: ${ACTIONS.join(', ')}.`);
    const checked = checkArgs(action, args);
    if (!checked.v) return send(res, checked.status, checked.body);
    const v = checked.v;
    const t = now();
    const digest = callDigest(action, args, who);

    // One run per request_id, and only for the call it was first used for.
    const prior = priorLog.get(requestId);
    if (prior) {
      if (prior.call_digest !== digest) return fail(res, 'bad_args', 'This request_id was already used for another call; send a new one.');
      if (prior.ok === null) return fail(res, 'in_progress', 'This request is still running.');
      if (t - prior.created >= DEDUPE_MS) return fail(res, 'bad_args', 'This request_id was used more than 24 hours ago; send a new one.');
      let first = null;
      try { first = JSON.parse(prior.result_json); } catch { first = null; }
      if (!isObj(first)) first = prior.ok === 1 ? { ok: true, result: {} } : { ok: false, error: prior.error, message: 'Refused.' };
      return send(res, 200, { ...first, duplicate: true });
    }

    const ctx = { requestId, action, actor: via(who), who };
    /** Log a refusal or result that wrote nothing else, then answer. */
    const answerLogged = (out, leadId = null) => {
      insertLog.run(newId('mcp'), requestId, action, ctx.actor, leadId, out.body.ok ? 1 : 0, out.body.ok ? null : out.body.error, JSON.stringify(out.body), t, digest);
      log({ evt: 'mcp.action', action, leadId, ok: out.body.ok, error: out.body.ok ? null : out.body.error });
      return send(res, out.status, out.body);
    };

    if (who !== 'owner') return answerLogged(refusal('not_allowed', "Saleh's Claude app works on More only; Bona's changes are the owner's."));
    if (!team.isOn('mcp_writes')) return answerLogged(refusal('writes_off', 'Changes from the Claude app are off (Team page: Claude app: changes).'));
    if (SEND_ACTIONS.includes(action) && !team.isOn('mcp_sends')) return answerLogged(refusal('sends_off', 'WhatsApp messages from the Claude app are off (Team page: Claude app: WhatsApp messages).'));
    if (v.assignee) return answerLogged(refusal('not_allowed', 'Bona tasks have no assignee. Use lead.assign to hand the chat to a person.'));
    const owner = ownerAccount();
    if (!owner) return answerLogged(refusal('not_allowed', "The owner's account (BONA_OWNER_JID) is not an active owner."));
    const lead = db.getLead(v.leadId);
    if (!lead) return answerLogged(refusal('not_found', 'No lead has that id.'));

    if (SEND_ACTIONS.includes(action)) {
      if (!inbox || !sender) return answerLogged(refusal('not_allowed', 'WhatsApp is not set up on this server.'), v.leadId);
      if (!openChat(lead)) return answerLogged(refusal('not_allowed', 'Only a chat in the Bona inbox can be answered (never a colleague or a never-list number).'), v.leadId);
      if (!replyJidFor(lead)) return answerLogged(refusal('not_allowed', 'This chat has no phone number to answer on.'), v.leadId);
      if (optedOut.get(v.leadId, lead.phone_e164 ?? null)) return answerLogged(OPTED_OUT(), v.leadId);
      if (!team.sendingEnabled() || !team.repliesEnabled()) return answerLogged(refusal('sends_off', 'Sending or replies to clients are off (Team page).'), v.leadId);
      if (chatPending.get(v.leadId)) return answerLogged(refusal('not_allowed', 'Another message to this chat is still on its way.'), v.leadId);
      if (sentToday.get(riyadhDayStart(t)).n >= SEND_CAP_PER_DAY) return answerLogged(CAPPED(), v.leadId);
      // The log row first, before the first await of this request (the preflight and the media slot come after it): a second request
      // with this id is in_progress, and the pending row counts toward the day's cap.
      insertLog.run(newId('mcp'), requestId, action, ctx.actor, v.leadId, null, 'pending', null, t, digest);
      let out;
      try {
        out = await SEND_RUN[action](ctx, v);
      } catch (err) {
        // Nothing here throws on purpose; if something does, the send may have started: never a second one under this id.
        log({ level: 'error', evt: 'mcp.send_failed', action, leadId: v.leadId, error: err?.code ?? err?.name ?? 'error' });
        out = sendThrew(ctx, v);
        updateLog.run(0, out.body.error, JSON.stringify(out.body), v.leadId, requestId);
      }
      log({ evt: 'mcp.action', action, leadId: v.leadId, ok: out.body.ok, error: out.body.ok ? null : out.body.error });
      return send(res, out.status, out.body);
    }

    let out;
    try {
      out = db.transaction(() => {
        const r = SYNC[action](v, owner, who, t, lead);
        insertLog.run(newId('mcp'), requestId, action, ctx.actor, v.leadId, r.body.ok ? 1 : 0, r.body.ok ? null : r.body.error, JSON.stringify(r.body), t, digest);
        return r;
      });
    } catch (err) {
      // Nothing was kept (the transaction rolled back, the log row with it): the same request_id may be sent again.
      log({ level: 'error', evt: 'mcp.action_failed', action, leadId: v.leadId, error: err?.code ?? err?.name ?? 'error' });
      return fail(res, 'internal', 'Something went wrong; nothing was changed.');
    }
    try { out.after?.(); } catch { /* the audit never fails the answer */ }
    log({ evt: 'mcp.action', action, leadId: v.leadId, ok: out.body.ok, error: out.body.ok ? null : out.body.error });
    return send(res, out.status, out.body);
  }

  return { owns, handle, on };
}
