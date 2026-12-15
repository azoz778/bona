/**
 * GET /v1/inquiries: the read-only list of NEW inquiries for the owner's own Claude Duet (owner decision E2,
 * 14 Dec 2026: Duet B only, read only, minimal fields, masked contacts). Same response shape as TK's
 * GET /api/v1/inquiries, so one reader on the owner's PC maps both.
 *
 * Who may read: a request signed like the PC's call upload (lib/calls.mjs verifyUpload: X-Bona-Timestamp and
 * X-Bona-Signature over `timestamp\nGET\n<the exact request target, query included>\nsha256('')`, five minutes), with
 * its OWN secret BONA_INQUIRY_READ_SECRET (32+ characters; off = 404 without it). The secret is the owner's: it is
 * served only while the owner account of BONA_OWNER_JID is an active owner in `users`, else 403.
 *
 * What it reads, and nothing else (SELECT only): leads created since `since` (default the last 24 h, at most 7 days
 * back; then `cursor` = the last item's "time|ref", so no lead is skipped or repeated) that are real INBOUND contacts:
 * not "not a client" (inbox_state out), not the owner's own WhatsApp test (match_method or inbox_via 'owner_test') and
 * not a lead on the owner's own phone (bare digits, as stored), and, for a WhatsApp or manual lead, only once the client wrote (a Reach send or
 * an owner-started chat nobody answered is not an inquiry). 'own_number' leads ARE inquiries: it is the match of a
 * client who wrote to Bona's own number and matched nothing else (wa-poller.mjs). Per lead: the client's last WhatsApp
 * message and the last time a PERSON answered, by the inbox's own rule (store.mjs humanOutboundAfter): a stored
 * staff / owner_number message, or a staff send in the outbox that did not fail; plus first_reply_ts (the owner's reply
 * from his phone, wa-poller recordReply), except when Dana stamped it (dana-wa.mjs; the same test as owner-notes.mjs
 * firstAnswerSince). Stored answers count from the lead's creation, or from the client's first stored message when
 * that is older (a chat merged into a later lead keeps its handset answers, as Bona's own unansweredClientMessages
 * does; a first_reply_ts older than that start is ignored); the Dana and person checks behind first_reply_ts start at
 * the lead's creation, so a backfilled handset opener never makes Dana's stamp a person's answer. An answer in the
 * same second as the client's message does not count as after it.
 *
 * Each item: ref (lead id), channel, source (the lead's own channel value), received_at, status (stage), assigned
 * (yes/no, not who), contact {name, phone masked as +966*****123, or null for a chat known only by its LID},
 * last_inbound {at, text (max 280 chars; for media its kind first, e.g. "[document]", then the caption, never a file
 * name), channel} or null, last_team_answer_at, needs_reply. The text and the name go through the brain's minimise()
 * (phone numbers in any digit form, e-mails, IBANs and ID numbers become [phone], [email], ...), then a bare 9-15 digit
 * number it left becomes [phone] too. No full phone, no LID, no staff
 * identity, no notes. Logs carry no phone, name or text. Off when its secret is the call-upload secret.
 */

import { verifyUpload } from './calls.mjs';
import { minimise } from './brain/minimise.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_WINDOW_MS = DAY_MS;
const MAX_WINDOW_MS = 7 * DAY_MS;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 25;
const TEXT_MAX = 280;
const NAME_MAX = 80;
// leads.channel -> channel (the same names as TK's route). Anything else is "other", with the value kept.
const CHANNELS = {
  whatsapp: 'whatsapp', form: 'web_form', chat: 'web_chat', concierge_chat: 'web_chat', voice: 'web_call',
  concierge_voice: 'web_call', call: 'phone_call', phone: 'phone_call', email: 'email',
};

export function maskPhone(phone) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length < 7) return '***';
  return `+${digits.slice(0, 3)}*****${digits.slice(-3)}`;
}

// The kinds of media the WhatsApp intake stores (evolution.mjs mediaOf): shown by kind only, never with a file name.
const MEDIA = new Set(['image', 'video', 'voice note', 'audio', 'document', 'location', 'contact', 'sticker']);
export function mediaLabel(media) {
  const kind = /^\[([a-z ]+)/.exec(String(media ?? ''))?.[1];
  return MEDIA.has(kind) ? `[${kind}]` : '[message]';
}

// After minimise(): a bare run of 9-15 digits, each pair maybe split by one space of any kind or one invisible mark,
// that minimise() left whole (a foreign mobile without its country code, a landline without its 0) is masked too.
// Punctuation stops it only where it joins digits: a date ("2026-12-14", "14/12/2026"), a time ("10:30") or a grouped
// price ("2,950,000") stays; "tel-612345678", "office/12 654 3210" and a full stop after the number do not.
const JOIN = '[.,:/\\-\\u2010-\\u2015]';
const BARE_NUMBER = new RegExp(`(?<!\\p{Nd})(?<!\\p{Nd}${JOIN})\\p{Nd}(?:[\\p{Zs}\\p{Cf}]?\\p{Nd}){8,14}(?!\\p{Nd})(?!${JOIN}\\p{Nd})`, 'gu');
const mask = (text) => minimise(String(text)).replace(BARE_NUMBER, '[phone]');

// Cut at `max` characters (code points: an emoji is never split in two).
const clip = (text, max) => {
  const chars = Array.from(String(text ?? ''));
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
};
const iso = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);

/** `since` (ISO) starts a read; `cursor` ("<ISO time>|<ref>", the last item read) goes on after it. */
export function parseStart(since, cursor, now) {
  let ms;
  let after = null;
  if (cursor !== null && cursor !== undefined) {
    const bar = cursor.indexOf('|');
    after = bar > 0 ? cursor.slice(bar + 1) : '';
    ms = /^\d{4}-\d{2}-\d{2}T/.test(cursor) ? Date.parse(cursor.slice(0, bar)) : NaN;
    if (!Number.isFinite(ms) || !after || after.length > 100) return { error: 'invalid_cursor' };
  } else if (since !== null && since !== undefined) {
    ms = /^\d{4}-\d{2}-\d{2}T/.test(since) ? Date.parse(since) : NaN;
    if (!Number.isFinite(ms)) return { error: 'invalid_since' };
  } else {
    ms = now - DEFAULT_WINDOW_MS;
  }
  if (ms < now - MAX_WINDOW_MS) return { error: 'since_too_old' };
  return { since: ms, after };
}

// A real inbound contact (see the header); `l` is the lead.
const INBOUND = `COALESCE(l.inbox_state, '') <> 'out'
  AND COALESCE(l.match_method, '') <> 'owner_test' AND COALESCE(l.inbox_via, '') <> 'owner_test'
  AND (@owner = '' OR REPLACE(COALESCE(l.phone_e164, ''), '+', '') <> @owner)
  AND (COALESCE(l.channel, '') NOT IN ('whatsapp', 'manual')
       OR EXISTS (SELECT 1 FROM wa_messages m WHERE m.lead_id = l.lead_id AND m.direction = 'in'))`;

/**
 * @param {{ db: ReturnType<import("./db.mjs").openDb>, team: { getUserByPhone: (p: string) => any }, ownerPhone?: string|null,
 *   secret?: string|null, uploadSecret?: string|null, limiter?: { take: (k: string) => { ok: boolean } }|null, now?: () => number, log?: Function }} o
 */
export function createInquiriesRead({ db, team, ownerPhone = null, secret = null, uploadSecret = null, limiter = null,
  now = () => Date.now(), log = () => {} }) {
  // its own key: never the call-upload key (a key that can upload must not also read)
  const on = typeof secret === 'string' && secret.length >= 32 && secret !== uploadSecret;
  // leads.phone_e164 holds bare digits (phone.mjs normalisePhone); compare bare digits
  const ownerDigits = ownerPhone ? String(ownerPhone).replace(/\D/g, '') : '';
  const owns = (p) => p === '/v1/inquiries';
  const q = (sql) => db.db.prepare(sql);

  function send(res, status, payload, extra = {}) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', ...extra,
    });
    res.end(body);
  }

  function ownerMapped() {
    if (!ownerPhone) return false;
    const owner = team.getUserByPhone(ownerPhone);
    return Boolean(owner && owner.role === 'owner' && Number(owner.active) === 1);
  }

  function item(lead) {
    const last = q(`SELECT text, media_type, ts FROM wa_messages WHERE lead_id = ? AND direction = 'in'
      ORDER BY ts DESC LIMIT 1`).get(lead.lead_id);
    const from = Math.floor(Number(lead.created) / 1000) * 1000;
    // Codex r3 C1: a stored reply counts from the client's first stored message when that is older than the lead (an
    // earlier WhatsApp exchange merged into a later lead, or history the owner brought in with inboxMove/inboxAdd).
    // The Dana attribution below stays at `from`.
    const firstIn = Number(q(`SELECT MIN(ts) AS t FROM wa_messages WHERE lead_id = ? AND direction = 'in'`).get(lead.lead_id)?.t);
    const replyFrom = Number.isFinite(firstIn) && firstIn > 0 ? Math.min(from, firstIn) : from;
    const said = q(`SELECT MAX(ts) AS t FROM wa_messages WHERE lead_id = ? AND direction = 'out'
      AND sender_kind IN ('staff','owner_number') AND ts >= ?`).get(lead.lead_id, replyFrom);
    const queued = q(`SELECT MAX(created) AS t FROM wa_outbox WHERE lead_id = ? AND sender_kind = 'staff'
      AND status <> 'failed' AND created >= ?`).get(lead.lead_id, replyFrom);
    // first_reply_ts is a person's answer unless Dana stamped it: an accepted Dana send done by then, and no person's
    // message by then (owner-notes.mjs firstAnswerSince). Both looks start at the lead's creation (to the whole second,
    // as WhatsApp times are), like firstAnswerSince's `from`: a handset message from before the lead existed (backfill on
    // join, wa-poller.mjs) is no answer to this inquiry.
    const fr = Number(lead.first_reply_ts);
    let firstReply = 0;
    if (Number.isFinite(fr) && fr > 0 && fr >= replyFrom) {
      const dana = q(`SELECT 1 FROM wa_outbox WHERE lead_id = ? AND sender_kind = 'dana' AND status = 'accepted'
        AND created >= ? AND updated <= ? LIMIT 1`).get(lead.lead_id, from, fr);
      const person = q(`SELECT 1 FROM wa_messages WHERE lead_id = ? AND direction = 'out' AND sender_kind <> 'dana'
        AND ts >= ? AND ts <= ? LIMIT 1`).get(lead.lead_id, from, fr);
      if (!dana || person) firstReply = fr;
    }
    const answered = Math.max(Number(said?.t) || 0, Number(queued?.t) || 0, firstReply);
    const inbound = last ? {
      at: iso(Number(last.ts)),
      // media: its kind first, then the client's caption (masked); never the file name
      text: clip([last.media_type ? mediaLabel(last.media_type) : '', last.text ? mask(last.text) : ''].filter(Boolean).join(' '), TEXT_MAX),
      channel: 'whatsapp',
    } : null;
    const asked = last ? Number(last.ts) : Number(lead.created);
    return {
      ref: String(lead.lead_id),
      channel: CHANNELS[String(lead.channel ?? '').toLowerCase()] ?? 'other',
      source: lead.channel == null ? null : clip(lead.channel, 40),
      received_at: iso(Number(lead.created)),
      status: lead.stage == null ? null : String(lead.stage),
      assigned: Boolean(lead.handler_user_id),
      contact: { name: lead.name ? clip(mask(lead.name), NAME_MAX) : null, phone: maskPhone(lead.phone_e164) },
      last_inbound: inbound,
      last_team_answer_at: answered > 0 ? iso(answered) : null,
      // an answer in the same (whole) second as the client's message is not counted as after it
      needs_reply: !(answered > 0) || answered <= asked,
    };
  }

  async function handle({ req, res, url, ip }) {
    if (!on) return send(res, 404, { error: 'not_found' });
    if (req.method !== 'GET') return send(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
    if (limiter && !limiter.take(`inquiries:${ip}`).ok) return send(res, 429, { error: 'rate_limited' }, { 'Retry-After': '30' });
    const ok = verifyUpload({
      secret, timestamp: req.headers['x-bona-timestamp'], signature: req.headers['x-bona-signature'],
      method: 'GET', path: req.url, body: Buffer.alloc(0), now: now(),
    });
    if (!ok) {
      log({ level: 'warn', evt: 'inquiries.read_unauthorised' });
      return send(res, 401, { error: 'unauthorised' });
    }
    if (!ownerMapped()) {
      log({ level: 'warn', evt: 'inquiries.owner_not_mapped' });
      return send(res, 403, { error: 'owner_not_mapped' });
    }
    const at = now();
    const parsed = parseStart(url.searchParams.get('since'), url.searchParams.get('cursor'), at);
    if (parsed.error) return send(res, 400, { error: parsed.error });
    const limit = Math.max(1, Math.min(MAX_LIMIT, Number.parseInt(url.searchParams.get('limit') ?? '', 10) || DEFAULT_LIMIT));
    try {
      const cols = 'l.lead_id, l.created, l.phone_e164, l.name, l.channel, l.stage, l.handler_user_id, l.first_reply_ts';
      const leads = parsed.after === null
        ? q(`SELECT ${cols} FROM leads l WHERE l.created >= @since AND ${INBOUND}
            ORDER BY l.created ASC, l.lead_id ASC LIMIT @lim`).all({ since: parsed.since, owner: ownerDigits, lim: limit + 1 })
        : q(`SELECT ${cols} FROM leads l WHERE (l.created > @since OR (l.created = @since AND l.lead_id > @after)) AND ${INBOUND}
            ORDER BY l.created ASC, l.lead_id ASC LIMIT @lim`).all({ since: parsed.since, after: parsed.after, owner: ownerDigits, lim: limit + 1 });
      const page = leads.slice(0, limit);
      const hasMore = leads.length > limit;
      return send(res, 200, {
        company: 'bona',
        as_of: new Date(at).toISOString(),
        since: new Date(parsed.since).toISOString(),
        has_more: hasMore,
        // the next page goes on after the last item (time, then ref): nothing skipped, nothing repeated
        next_cursor: hasMore ? `${iso(Number(page[page.length - 1].created))}|${page[page.length - 1].lead_id}` : null,
        data: page.map(item),
      });
    } catch (err) {
      log({ level: 'error', evt: 'inquiries.read_failed', error: err?.name ?? 'error' });
      return send(res, 500, { error: 'internal_error' });
    }
  }

  return { owns, handle, on };
}
