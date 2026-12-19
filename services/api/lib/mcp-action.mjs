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

export const MCP_ACTION_PATH = '/v1/mcp/action';
/** Claude's WhatsApp messages a Riyadh day (sent, maybe sent, or on their way). */
export const SEND_CAP_PER_DAY = 20;
/** A request_id answers with its first answer for this long. */
export const DEDUPE_MS = 24 * 3_600_000;
export const MAX_BODY_BYTES = 16 * 1024;
export const ACTIONS = Object.freeze(['lead.stage', 'lead.note', 'lead.task', 'lead.assign', 'viewing.book', 'message.send']);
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
 */
export function createMcpAction({
  db, team, inbox = null, sender = null, backfill = null, audit = null, fanout = null, inventory = null, ownerTest = null,
  ownerPhone = null, keySha256 = null, limiter = null, authLimiter = null, now = () => Date.now(), log = () => {},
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
  const sentToday = q(`SELECT COUNT(*) AS n FROM mcp_action_log WHERE action = 'message.send' AND created >= ?
    AND (ok = 1 OR error IN ('send_uncertain', 'pending'))`);
  const optedOut = q(`SELECT 1 FROM reach_contacts WHERE status = 'opted_out' AND (lead_id = ? OR phone_e164 = ?) LIMIT 1`);
  const moveToDay = q('UPDATE mcp_action_log SET created = ? WHERE request_id = ?');
  // Newest message time of a chat = MAX(wa_messages.ts), epoch ms: the same history the read tool shows. wa_outbox.created is
  // left out on purpose (a reply is queued seconds before it goes out and may be declined, so its time is no chat message).
  // Only a pending or uncertain outbox row counts as a change, whatever its time.
  const chatNewest = q('SELECT MAX(ts) AS t, COUNT(*) AS n FROM wa_messages WHERE lead_id = ?');
  const chatInFlight = q(`SELECT 1 FROM wa_outbox WHERE lead_id = ? AND status IN ('pending','uncertain') LIMIT 1`);
  const chatPending = q(`SELECT 1 FROM mcp_action_log WHERE action = 'message.send' AND lead_id = ? AND ok IS NULL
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
        // Optional guard: "empty", or an ISO 8601 time with an explicit zone (UTC "Z" expected), at most 40 characters.
        if (args.unchanged_since !== undefined) {
          const u = args.unchanged_since;
          if (u === 'empty') v.unchangedSince = 'empty';
          else {
            const ms = typeof u === 'string' && /(Z|[+-]\d{2}:\d{2})$/.test(u) ? parseWhen(u) : null;
            if (ms === null) return refusal('bad_args', 'unchanged_since must be "empty" or an ISO 8601 time with a zone, e.g. 2026-12-19T10:15:30.000Z.');
            v.unchangedSince = ms;
          }
        }
        break;
      default:
        break;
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

  /* ---------------- message.send: the inbox reply ---------------- */

  /** How each of sender.reply's refusals is answered here. */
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
  };

  async function messageSend(ctx, v, owner) {
    const { requestId, who } = ctx;
    const finish = (out) => {
      updateLog.run(out.body.ok ? 1 : 0, out.body.ok ? null : out.body.error, JSON.stringify(out.body), v.leadId, requestId);
      return out;
    };
    // Read from WhatsApp first, as the dashboard does before a reply: the revision then covers what is really there.
    try { await backfill?.refresh?.(db.getLead(v.leadId)); } catch (err) {
      log({ level: 'warn', evt: 'mcp.refresh_failed', leadId: v.leadId, error: err?.code ?? err?.name ?? 'error' });
    }
    // Asked again after the await: a switch, the account or the chat may have changed meanwhile.
    if (!team.isOn('mcp_writes')) return finish(refusal('writes_off', 'Changes from the Claude app are off (Team page).'));
    if (!team.isOn('mcp_sends')) return finish(refusal('sends_off', 'WhatsApp messages from the Claude app are off (Team page).'));
    const ownerNow = ownerAccount();
    if (!ownerNow) return finish(refusal('not_allowed', "The owner's account is not an active owner."));
    const lead = db.getLead(v.leadId);
    if (!openChat(lead)) return finish(refusal('not_allowed', 'This chat is not in the Bona inbox.'));
    if (optedOut.get(v.leadId, lead.phone_e164 ?? null)) return finish(OPTED_OUT());
    // Optional guard (Lisa's desk): anything written in this chat since the caller read it, after the refresh above, stops the send.
    if (v.unchangedSince !== undefined) {
      const newest = chatNewest.get(v.leadId);
      const changed = chatInFlight.get(v.leadId) != null
        || (v.unchangedSince === 'empty' ? newest.n > 0 : newest.t !== null && newest.t > v.unchangedSince);
      if (changed) return finish(refusal('changed', 'the chat has new messages since you read it: read it again'));
    }
    // The day is the one the message goes out on: the reservation moves there (a refresh can cross Riyadh midnight),
    // then the cap is asked again with this send counted. No await from here to the sender's outbox row.
    const dispatchAt = now();
    moveToDay.run(dispatchAt, requestId);
    if (sentToday.get(riyadhDayStart(dispatchAt)).n > SEND_CAP_PER_DAY) return finish(CAPPED());
    const sendId = `mcp_${createHash('sha256').update(requestId, 'utf8').digest('hex').slice(0, 32)}`;
    let out;
    try {
      out = await sender.reply({ sendId, leadId: v.leadId, userId: ownerNow.user_id, text: v.text, seenRev: inbox.revision(v.leadId) });
    } catch (err) {
      log({ level: 'error', evt: 'mcp.send_threw', leadId: v.leadId, error: err?.code ?? err?.name ?? 'error' });
      return finish(refusal('send_uncertain', 'Something went wrong while sending; it may have gone. Check the chat before sending again.'));
    }
    const inFlight = out.duplicate && (out.status === 'pending' || out.status === 'uncertain');
    const outcome = out.ok ? 'accepted' : (out.uncertain || inFlight) ? 'uncertain' : 'failed';
    // Audited once per request that reached WhatsApp, as the dashboard does (lib/dashboard/routes.mjs inboxReply).
    const attempted = out.ok || out.uncertain || out.error === 'network' || String(out.error ?? '').startsWith('http_');
    if (!out.duplicate && attempted) audit?.record({ userId: ownerNow.user_id, action: 'reply_sent', target: v.leadId, meta: { status: outcome, via: via(who) } });
    if (outcome === 'accepted') return finish(success({ lead_id: v.leadId, send_id: out.sendId ?? sendId, status: 'accepted' }));
    if (outcome === 'uncertain') return finish(refusal('send_uncertain', 'WhatsApp did not confirm; it may have gone. Check the chat before sending again.'));
    const [code, message] = !out.duplicate && Object.hasOwn(REPLY_CODES, out.error) ? REPLY_CODES[out.error] : ['send_failed', 'WhatsApp did not take the message; nothing was sent.'];
    return finish(refusal(code, message));
  }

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
    if (action === 'message.send' && !team.isOn('mcp_sends')) return answerLogged(refusal('sends_off', 'WhatsApp messages from the Claude app are off (Team page: Claude app: WhatsApp messages).'));
    if (v.assignee) return answerLogged(refusal('not_allowed', 'Bona tasks have no assignee. Use lead.assign to hand the chat to a person.'));
    const owner = ownerAccount();
    if (!owner) return answerLogged(refusal('not_allowed', "The owner's account (BONA_OWNER_JID) is not an active owner."));
    const lead = db.getLead(v.leadId);
    if (!lead) return answerLogged(refusal('not_found', 'No lead has that id.'));

    if (action === 'message.send') {
      if (!inbox || !sender) return answerLogged(refusal('not_allowed', 'WhatsApp is not set up on this server.'), v.leadId);
      if (!openChat(lead)) return answerLogged(refusal('not_allowed', 'Only a chat in the Bona inbox can be answered (never a colleague or a never-list number).'), v.leadId);
      if (!replyJidFor(lead)) return answerLogged(refusal('not_allowed', 'This chat has no phone number to answer on.'), v.leadId);
      if (optedOut.get(v.leadId, lead.phone_e164 ?? null)) return answerLogged(OPTED_OUT(), v.leadId);
      if (!team.sendingEnabled() || !team.repliesEnabled()) return answerLogged(refusal('sends_off', 'Sending or replies to clients are off (Team page).'), v.leadId);
      if (chatPending.get(v.leadId)) return answerLogged(refusal('not_allowed', 'Another message to this chat is still on its way.'), v.leadId);
      if (sentToday.get(riyadhDayStart(t)).n >= SEND_CAP_PER_DAY) return answerLogged(CAPPED(), v.leadId);
      // The row first, with no await before it: a second request with this id is in_progress, and the send counts.
      insertLog.run(newId('mcp'), requestId, action, ctx.actor, v.leadId, null, 'pending', null, t, digest);
      const out = await messageSend(ctx, v, owner);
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
