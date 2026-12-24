/**
 * The inbox's property picker routes (2026-12-21 design-bona.md §2.4-2.5, switch `inbox_picker`): a team member picks a listing in a
 * chat and sends its PDF (the brochure on Bona's own site, by https URL) or the link to its page. The route table
 * (inbox-media-routes.mjs) hands out a handler only while the switch is ON; OFF, every path answers the 404 it always did.
 *
 *   GET  /v1/admin/inbox/picker?lead=<id>[&q=<words>]   the catalogue as JSON, with "already sent to this chat" marks (`list`)
 *   POST /v1/admin/inbox/:leadId/property               JSON { send_id, seen_rev, listing_id, mode: 'pdf'|'link', lang?, caption? } (`property`)
 *   GET  /dashboard/picker-thumb/:listingId             the listing's own thumbnail, through lib/thumb-proxy.mjs (`thumb`)
 *
 * The server decides everything from the listing id: the page never names a URL, a file name or a caption template. The id must be a
 * listing the catalogue offers (sold and unknown ids are 404); a held-back brochure (tools.mjs BLOCKED_BROCHURES) and a listing with no
 * PDF refuse the PDF and still send the link. `caption` is only the words the member typed (<= 500): for a PDF it replaces the default
 * caption (title and price), for a link it goes in front of the link text.
 *
 * Fact sheets (PR-5: the site build makes `/listings/<slug>/factsheet-<en|ar>.pdf` for a listing without a brochure) are known only by
 * the process's one check (`deps.factsheetCheck`, a cached HEAD, at most 4 out at once). The list marks a row `factsheet` from the
 * check's kept answer only and asks for at most LIST_FACTSHEET_HEADS of the sheets it shows with no answer (not awaited); `warming`
 * says how many of those are still unknown. Then, on the first list of the process and again when the last full warm is 10 min old
 * or the catalogue's sheet addresses changed, ONE background warm asks for every sheet (behind the rows shown). Nothing is asked while
 * the switch is OFF or at start-up. A PDF send confirms the sheet first (the kept answer, else a HEAD it waits for, first in the
 * queue): no sheet = 422 `no_pdf`.
 *
 * Order of `property` (the cheap refusals first, PR-2's order): marker -> chat is open for replies (openChat) -> replies + sending
 * switches -> the body (8 KB cap, JSON only) -> its fields -> session and chat again -> a send id already known (answered without a
 * second send) -> per-member limiter -> the listing -> the mode -> read the chat from WhatsApp -> session and chat again -> send ->
 * ONE ledger row. Only the send itself goes out through `sender.replyMedia` (a PDF, feature `inbox_picker`) or `sender.reply` (a link).
 *
 * ONE send id per send: the page reuses it on every retry, also after `busy` and `in_progress`. A repeat while the first request
 * runs waits for it and gets its answer; a repeat after it gets the sender's answer from the first row. Neither sends again nor writes a
 * second ledger row (only the request that really sent writes it, once). Nothing here logs a number, a name, a caption or a text.
 */
import { createLimiter } from '../ratelimit.mjs';
import { readRaw } from '../calls-upload.mjs';
import { createThumbProxy } from '../thumb-proxy.mjs';
import {
  listPickerItems, getPickerItem, searchItems, pdfFor, pdfForChecked, clientLang, linkText,
} from '../property-catalog.mjs';

export const MAX_CAPTION = 500;
export const MAX_BODY_BYTES = 8 * 1024;
export const MAX_QUERY = 80;
/** Sends one member may start in a minute (any chat). */
export const SENDS_PER_MINUTE = 20;
/** Picker lists / thumbnails one member may ask for in a minute. */
export const LISTS_PER_MINUTE = 60;
export const THUMBS_PER_MINUTE = 300;
/**
 * Sheets of the rows shown that one list request asks for ahead of the background warm (not awaited): the list answers from the
 * check's cache at once. The check itself has at most 4 HEADs out (property-catalog FACTSHEET_MAX_IN_FLIGHT), so 64 never go at once.
 */
export const LIST_FACTSHEET_HEADS = 8;
const SEND_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const LEAD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** What each answer says to a person (the page shows `message`; `error` is the stable code). */
export const MESSAGES = Object.freeze({
  unauthorised: 'Sign in again.',
  forbidden: 'This request was not accepted.',
  not_found: 'This chat is not open for replies.',
  replies_off: 'Replies from the dashboard are off.',
  sending_disabled: 'Sending is switched off.',
  body_too_big: 'The request was too big.',
  bad_body: 'The request could not be read. Reload the page.',
  bad_send_id: 'This send could not be recognised. Reload the page.',
  bad_seen_rev: 'Reload the page and try again.',
  bad_listing: 'Choose a property from the list.',
  unknown_listing: 'This property is not on offer any more. Reload the list.',
  bad_mode: 'Choose Send PDF or Send link.',
  bad_lang: 'Choose English or Arabic.',
  bad_text: 'The caption is too long (max 500 characters).',
  no_pdf: 'This property has no PDF. Send the link instead.',
  pdf_held: 'The PDF of this property is held back. Send the link instead.',
  picker_rate_limited: 'Too many sends in a minute. Wait a moment.',
  busy: 'Another file is being sent. Wait a moment.',
  in_progress: 'This is still sending. Wait a moment.',
  whatsapp_limit: 'WhatsApp limit reached. Wait and try again.',
  stale: 'This chat has changed. Reload the page before sending.',
  lid_only: 'This chat has no phone number. Reply from your phone.',
  send_uncertain: 'Not sure it went. Check WhatsApp before sending it again.',
  send_failed: 'Not sent. WhatsApp did not take it.',
  not_sent_retry: 'Not sent. Send it again.',
  listing_changed: 'This property has changed since the list was loaded. The list is loaded again: check it and send again.',
  send_id_reused: 'This send id was used for another send. Reload the page.',
  list_failed: 'The list could not be loaded. Try again.',
});

/**
 * A code this module does not know, from a sender that is newer or older than it, is NOT a refusal: it may have gone. Only a row that
 * ended `failed`, an http_ refusal of the provider or a code listed here is a definite no.
 */
const KNOWN = ['busy', 'in_progress', 'rate_limited', 'stale', 'lid_only', 'not_found', 'not_in_inbox', 'excluded', 'feature_off', 'replies_off',
  'sending_disabled', 'bad_send_id', 'bad_text', 'bad_media', 'inactive_user'];
const unknownAnswer = (out) => !out.ok && !out.uncertain && !KNOWN.includes(out.error) && out.status !== 'failed' && !String(out.error ?? '').startsWith('http_')
  && !(out.duplicate && (out.status === 'pending' || out.status === 'uncertain'));

/** An answer: `{ status, payload, headers }`. */
const fail = (status, error, { payload = {}, headers = {} } = {}) => ({ status, payload: { ok: false, error, message: MESSAGES[error] ?? MESSAGES.send_failed, ...payload }, headers });

/** Words a member typed: line breaks kept, other control characters and the bidi override / embedding / isolate marks out. */
export const cleanText = (v) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();

/** The default caption of a PDF: the listing's title and price in the client's language. */
export const defaultCaption = (item, lang) => [item.title[lang] || item.title.en, item.price[lang]].filter(Boolean).join('\n');

/**
 * @param {object} deps team, inbox, sender, propertyLedger, inventory, db, log, now, cfg, audit, openChat, currentUser, hasMarker, sendJson,
 *   refreshChat, securityHeaders, factsheetCheck (property-catalog createFactsheetCheck: the process's one cached HEAD check of the fact sheets)
 */
export function createPickerHandlers(deps = {}) {
  const {
    team, inbox, sender, propertyLedger, inventory, db, log = () => {}, now = () => Date.now(), cfg = {}, audit = null,
    openChat, currentUser, hasMarker, sendJson, refreshChat = null, securityHeaders = {}, factsheetCheck = null,
  } = deps;
  if (!team || !inbox || !sender || !propertyLedger || !inventory || !db || typeof openChat !== 'function' || typeof currentUser !== 'function'
    || typeof hasMarker !== 'function' || typeof sendJson !== 'function' || typeof sender.replyMedia !== 'function' || typeof sender.reply !== 'function') {
    return { property: null, list: null, thumb: null };
  }

  const siteUrl = cfg.siteUrl ?? inventory.siteUrl ?? null;
  // The fact sheets (PR-5, build-time PDFs) are offered only on the word of the check: a HEAD that found the file. Without a check (a
  // bare build) a caller may still say it with `cfg.factsheetExists`; else none is offered.
  const fsCheck = factsheetCheck && ['check', 'peek', 'start'].every((k) => typeof factsheetCheck[k] === 'function') ? factsheetCheck : null;
  const factsheetExists = typeof cfg.factsheetExists === 'function' ? cfg.factsheetExists : () => false;
  const catalog = { siteUrl, factsheetExists };
  /** What the list trusts: the check's kept answer only (never a request; warmSheets starts those), else the caller's word. */
  const listed = fsCheck ? { siteUrl, factsheetExists: (u) => fsCheck.peek(u) === true } : catalog;
  /** The thumbnail and the send's own lookup need no PDF answer: no fact sheet is asked for there. */
  const bare = { siteUrl };
  const sendLimiter = createLimiter({ capacity: SENDS_PER_MINUTE, perMs: 60_000, now });
  const listLimiter = createLimiter({ capacity: LISTS_PER_MINUTE, perMs: 60_000, now });
  const thumbLimiter = createLimiter({ capacity: THUMBS_PER_MINUTE, perMs: 60_000, now });
  // `cfg.pickerFetch` and `cfg.pickerLookup` are for the tests only (a fake host); the real run uses the global fetch and the system resolver.
  const thumbs = createThumbProxy({
    ...(typeof cfg.pickerFetch === 'function' ? { fetchImpl: cfg.pickerFetch } : {}), ...(typeof cfg.pickerLookup === 'function' ? { lookup: cfg.pickerLookup } : {}), siteUrl, now,
  });
  /** send id -> the running request's promise of its answer (a double tap waits for it). */
  const inflight = new Map();

  const reply = (res, a) => sendJson(res, a.status, a.payload, a.headers);
  const rate = (res, error, s) => reply(res, fail(429, error, { payload: { retry_after_s: s }, headers: { 'Retry-After': String(s) } }));

  /**
   * What a send that THREW means (the sender, or this route before it), as in the attach route. The sender writes its outbox row right
   * before the provider call with no await between them, and a row this young is never deleted (a purge keeps it, without its text):
   * with no row nothing can have gone, a definite "Not sent" that keeps the send id (`noRow`). A row: it may have gone. A lookup that
   * throws too: we do not know.
   */
  function threwOutcome(sendId) {
    try {
      if (!inbox.getOutbox(sendId)) return { ok: false, error: 'send_failed', status: 'failed', noRow: true };
    } catch { /* unknown */ }
    return { ok: false, error: 'send_threw', uncertain: true };
  }
  /** No row: the chat did not move and nothing names this id, so the page may ask again with the same id. */
  const keepIfNoRow = (a, out) => {
    if (out.noRow) { a.payload.keep_id = true; a.payload.message = MESSAGES.not_sent_retry; }
    return a;
  };

  /** The text of the newest message the client sent (language only; never logged or returned). */
  function lastClientText(leadId) {
    try {
      const rows = inbox.messagesFor(leadId, { limit: 30 });
      for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i].direction === 'in' && rows[i].text) return rows[i].text;
    } catch { /* the language falls back to the script of nothing: Arabic */ }
    return '';
  }

  /** Per listing id: the newest PDF and link rows of this chat, as `{ at, by, origin, status }`. Throws when the ledger cannot be read. */
  function sentMarks(leadId) {
    const marks = new Map();
    for (const r of propertyLedger.listForLead(leadId)) { // oldest first, so the newest wins
      const m = marks.get(r.listing_id) ?? {};
      let by = null;
      if (r.origin === 'human' && r.actor) { try { by = team.getUser(r.actor)?.name ?? null; } catch { by = null; } }
      m[r.mode] = { at: r.created, by, origin: r.origin, status: r.status };
      marks.set(r.listing_id, m);
    }
    return marks;
  }

  /**
   * Starts the HEADs of the fact sheets the list shows that have no answer yet: the rows in the order shown, the client's language
   * first, at most LIST_FACTSHEET_HEADS for this request (one already out is not started again), none awaited. Returns how many of
   * those sheets still have no answer (the page asks for the list once more when it is not 0).
   */
  function warmSheets(items, byId, lang) {
    if (!fsCheck) return 0;
    let started = 0;
    let unknown = 0;
    for (const l of lang === 'en' ? ['en', 'ar'] : ['ar', 'en']) {
      for (const it of items) {
        const want = pdfFor(byId.get(it.id), l, { siteUrl, factsheetExists: () => true });
        if (want.source !== 'factsheet' || fsCheck.peek(want.url) !== null) continue;
        unknown += 1;
        if (started < LIST_FACTSHEET_HEADS && fsCheck.start(want.url)) started += 1;
      }
    }
    return unknown;
  }

  /**
   * ONE background warm of every sheet the offered listings have (the check's warmAll(): last in its queue, so the rows shown go
   * first), not awaited. The check does it again only when its last one is 10 min old (the life of a "no") or the addresses changed (a
   * listing came, went, got a brochure or a new slug); it keeps that time on its own clock. Called by a list request only: never while
   * the switch is OFF, never at start-up.
   */
  function warmCatalogue(all, byId) {
    if (!fsCheck || typeof fsCheck.warmAll !== 'function') return;
    let sheets = null;
    try { sheets = fsCheck.warmAll(all.map((it) => byId.get(it.id)).filter(Boolean)); } catch { /* the rows already have their answer */ }
    if (sheets !== null) log({ evt: 'dash.picker.factsheet_warm', sheets });
  }

  function rowOf(item, listing, marks) {
    const pdf = { en: pdfFor(listing, 'en', listed), ar: pdfFor(listing, 'ar', listed) };
    return {
      id: item.id, status: item.status,
      title: item.title, district: item.district, price: item.price,
      thumb: item.thumb ? `/dashboard/picker-thumb/${item.id}` : null,
      held: item.held,
      pdf: { en: pdf.en.source, ar: pdf.ar.source },
      pdf_name: { en: pdf.en.fileName ?? null, ar: pdf.ar.fileName ?? null },
      pdf_url: { en: pdf.en.url ?? null, ar: pdf.ar.url ?? null },
      url: item.url,
      link_text: { en: linkText(item, 'en'), ar: linkText(item, 'ar') },
      caption: { en: defaultCaption(item, 'en'), ar: defaultCaption(item, 'ar') },
      sent: marks ? (marks.get(item.id) ?? null) : null,
    };
  }

  /** GET the catalogue. */
  function list({ req, res, url, me }) {
    if (!me) return sendJson(res, 401, { ok: false, error: 'unauthorised', message: MESSAGES.unauthorised });
    if (!hasMarker(req, null)) { log({ level: 'warn', evt: 'dash.marker_missing', path: '/v1/admin/inbox/picker' }); return reply(res, fail(403, 'forbidden')); }
    const leadId = String(url.searchParams.get('lead') ?? '');
    const lead = LEAD_ID_RE.test(leadId) ? db.getLead(leadId) : null;
    if (!openChat(lead)) return reply(res, fail(404, 'not_found'));
    if (!listLimiter.take(me.user_id).ok) return rate(res, 'picker_rate_limited', 10);
    const q = String(url.searchParams.get('q') ?? '').slice(0, MAX_QUERY);
    let marks = null;
    let ledger = true;
    try { marks = sentMarks(leadId); } catch (err) { ledger = false; log({ level: 'error', evt: 'dash.picker.ledger_unreadable', code: err?.code ?? err?.name ?? 'error' }); }
    try {
      const all = listPickerItems({ inventory, ...listed });
      const items = searchItems(all, q);
      const byId = new Map((inventory.all?.() ?? []).map((l) => [l.id, l]));
      const rows = items.map((it) => rowOf(it, byId.get(it.id), marks));
      const lang = clientLang(lead, lastClientText(leadId));
      const warming = warmSheets(items, byId, lang);
      warmCatalogue(all, byId); // after the rows shown: they are first in the check's queue
      return sendJson(res, 200, {
        ok: true, lead: leadId, client: String(lead.name ?? '').trim().slice(0, 80), lang, ledger, total: all.length, items: rows, warming,
      });
    } catch (err) {
      log({ level: 'error', evt: 'dash.picker.list_failed', code: err?.code ?? err?.name ?? 'error' });
      return reply(res, fail(503, 'list_failed'));
    }
  }

  /** The answer for what the sender returned; `outcome` is for the caller (accepted | uncertain | busy | failed). */
  function mapOutcome(out, { sendId, mode, listingId }) {
    const base = { send_id: out.sendId ?? sendId, mode, listing_id: listingId };
    if (out.ok) return { status: 200, payload: { ok: true, status: 'accepted', ...base, ...(out.duplicate ? { duplicate: true } : {}) }, headers: {}, outcome: 'accepted' };
    const inFlight = out.duplicate && (out.status === 'pending' || out.status === 'uncertain');
    if (out.uncertain || inFlight) return { status: 202, payload: { ok: false, error: 'send_uncertain', message: MESSAGES.send_uncertain, ...base }, headers: {}, outcome: 'uncertain' };
    const e = out.error;
    if (unknownAnswer(out)) {
      return { status: 202, payload: { ok: false, error: 'send_uncertain', message: MESSAGES.send_uncertain, ...base }, headers: {}, outcome: 'uncertain' };
    }
    let status = 503; let code = 'send_failed';
    if (e === 'busy') { status = 429; code = 'busy'; } else if (e === 'in_progress') { status = 429; code = 'in_progress'; }
    else if (e === 'rate_limited') { status = 429; code = 'whatsapp_limit'; }
    else if (e === 'stale') { status = 409; code = 'stale'; } else if (e === 'lid_only') { status = 409; code = 'lid_only'; }
    else if (['not_found', 'not_in_inbox', 'excluded', 'feature_off'].includes(e)) { status = 404; code = 'not_found'; }
    else if (e === 'replies_off' || e === 'sending_disabled') { status = 503; code = e; }
    else if (e === 'bad_send_id') { status = 400; code = 'bad_send_id'; } else if (e === 'bad_text') { status = 400; code = 'bad_text'; }
    else if (e === 'bad_media') { status = 422; code = 'no_pdf'; }
    else if (e === 'inactive_user') { status = 401; code = 'unauthorised'; }
    const payload = { ...base };
    if (out.limit) payload.limit = out.limit;
    if (out.duplicate) payload.duplicate = true;
    if (code === 'whatsapp_limit') payload.retry_after_s = out.limit === 'day' ? 0 : 30;
    if (code === 'busy' || code === 'in_progress') payload.retry_after_s = 3;
    const headers = payload.retry_after_s ? { 'Retry-After': String(payload.retry_after_s) } : {};
    return { ...fail(status, code, { payload, headers }), outcome: code === 'busy' || code === 'in_progress' ? 'busy' : 'failed' };
  }

  /** Everything after the checks that need no catalogue: the listing, the mode, the send, the ledger. */
  async function work({ req, me, leadId, sendId, seenRev, listingId, mode, lang, caption, shown }) {
    const got = getPickerItem(inventory, listingId, bare);
    if (!got) return fail(404, 'unknown_listing');
    const { listing, item } = got;
    let pdf = null;
    if (mode === 'pdf') {
      if (item.held) return fail(422, 'pdf_held');
      // A fact sheet goes only when the check confirms it now (its kept answer, else a HEAD this send waits for: about 10 s at most, 5 s
      // for a slot when all 4 are out and 5 s for its own): a sheet the site does not have (a 404, not a PDF, a failed HEAD) is "No PDF",
      // the link only. A brochure asks no HEAD.
      pdf = fsCheck ? await pdfForChecked(listing, lang, { siteUrl, check: fsCheck }) : pdfFor(listing, lang, catalog);
      if (!pdf.source) {
        if (fsCheck && pdfFor(listing, lang, { siteUrl, factsheetExists: () => true }).source === 'factsheet') {
          log({ level: 'warn', evt: 'dash.picker.factsheet_unconfirmed', listing: item.id, lang });
        }
        return fail(422, 'no_pdf');
      }
    }

    // What the member SAW is what goes: the default caption and the link text are built here, from the listing as it is now. If
    // that is no longer the text the confirm step showed (a price changed meanwhile), nothing is sent.
    if (shown !== null) {
      const now_ = mode === 'pdf' ? (caption ? null : defaultCaption(item, lang)) : linkText(item, lang);
      if (now_ !== null && cleanText(now_) !== shown) return fail(409, 'listing_changed');
    }

    // Like the text reply: read the chat from WhatsApp first, so the revision the person saw is the one that counts.
    if (!openChat(db.getLead(leadId))) return fail(404, 'not_found');
    if (refreshChat) { try { await refreshChat(db.getLead(leadId)); } catch { /* the sender's own checks decide */ } }
    if (!currentUser(req)) return fail(401, 'unauthorised');
    if (!openChat(db.getLead(leadId))) return fail(404, 'not_found');
    if (!team.isOn('inbox_picker')) return fail(404, 'not_found');

    let out;
    try {
      out = mode === 'pdf'
        ? await sender.replyMedia({
          sendId, leadId, userId: me.user_id, seenRev, caption: caption || defaultCaption(item, lang), feature: 'inbox_picker',
          media: { type: 'document', mimetype: 'application/pdf', fileName: pdf.fileName, url: pdf.url },
        })
        : await sender.reply({ sendId, leadId, userId: me.user_id, seenRev, text: caption ? `${caption}\n\n${linkText(item, lang)}` : linkText(item, lang) });
    } catch (err) {
      out = threwOutcome(sendId); // no outbox row: nothing went; a row (or no answer from the lookup): it may have
      log({ level: 'error', evt: 'dash.picker.send_threw', code: err?.code ?? err?.name ?? 'error', row: out.noRow ? 'none' : 'maybe' });
    }
    if (unknownAnswer(out)) out = { ...out, uncertain: true };
    const a = keepIfNoRow(mapOutcome(out, { sendId, mode, listingId: item.id }), out);
    const attempted = out.ok || out.uncertain || out.error === 'network' || String(out.error ?? '').startsWith('http_');
    if (!out.duplicate && attempted) {
      // The ledger: ONE row for a send that went, or may have (the bot and the staff both read it). Never for a refusal.
      // Only while the chat is still open and this send's row still stands: a chat the owner marked "Not a client" meanwhile was
      // purged (its rows lose their lead), and a ledger row written now would outlive it. The log says which: `chat_gone`, `no_row`
      // (no outbox row of this send: an answer the route does not know, from a sender that wrote none) or `check_failed`.
      let gone = null;
      try {
        if (!openChat(db.getLead(leadId))) gone = 'chat_gone';
        else {
          const row = inbox.getOutbox(sendId);
          gone = !row ? 'no_row' : row.lead_id !== leadId ? 'chat_gone' : null;
        }
      } catch { gone = 'check_failed'; }
      const alive = !gone;
      if ((out.ok || out.uncertain) && !alive) log({ level: 'warn', evt: 'dash.picker.ledger_skipped', code: gone });
      if ((out.ok || out.uncertain) && alive) {
        try {
          propertyLedger.record({
            leadId, listingId: item.id, mode, origin: 'human', actor: me.user_id, source: mode === 'pdf' ? pdf.source : 'page',
            status: out.ok ? 'accepted' : 'uncertain', sendId,
          });
        } catch (err) { log({ level: 'error', evt: 'dash.picker.ledger_failed', code: err?.code ?? err?.name ?? 'error' }); }
      }
      audit?.record({ userId: me.user_id, action: 'reply_sent', target: leadId, meta: { status: a.outcome === 'accepted' ? 'accepted' : a.outcome === 'uncertain' ? 'uncertain' : 'failed', kind: 'property', mode } });
      log({ evt: 'dash.picker', leadId, mode, status: a.outcome });
    }
    if (Number.isSafeInteger(out.rev)) a.payload.rev = out.rev; // what the page has seen plus this send, never the newest: see lib/wa-send.mjs
    return a;
  }

  /** POST: send a listing's PDF or link into a chat. */
  async function property({ req, res, me }, leadId) {
    const refuse = (a) => {
      // The body is never read on an early refusal: a big one is not left on a connection that stays open.
      if (Number(req.headers['content-length']) > 64 * 1024) a.headers = { ...a.headers, Connection: 'close' };
      req.resume();
      return reply(res, a);
    };
    if (!hasMarker(req, null)) {
      log({ level: 'warn', evt: 'dash.marker_missing', path: '/v1/admin/inbox/:id/property' });
      return refuse(fail(403, 'forbidden'));
    }
    if (!openChat(db.getLead(leadId))) return refuse(fail(404, 'not_found'));
    if (!team.repliesEnabled()) return refuse(fail(503, 'replies_off'));
    if (!team.sendingEnabled()) return refuse(fail(503, 'sending_disabled'));
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) return refuse(fail(415, 'bad_body'));
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return refuse(fail(413, 'body_too_big', { headers: { Connection: 'close' } }));

    let text;
    try {
      text = (await readRaw(req, MAX_BODY_BYTES)).toString('utf8');
    } catch (err) {
      return reply(res, err?.code === 'BODY_TOO_LARGE' ? fail(413, 'body_too_big', { headers: { Connection: 'close' } }) : fail(400, 'bad_body'));
    }
    let b;
    try { b = JSON.parse(text); } catch { b = null; }
    if (!b || typeof b !== 'object' || Array.isArray(b)) return reply(res, fail(400, 'bad_body'));

    const sendId = typeof b.send_id === 'string' ? b.send_id : '';
    if (!SEND_ID_RE.test(sendId)) return reply(res, fail(400, 'bad_send_id'));
    const rev = typeof b.seen_rev === 'number' ? String(b.seen_rev) : typeof b.seen_rev === 'string' ? b.seen_rev.trim() : '';
    if (!/^\d{1,15}$/.test(rev)) return reply(res, fail(400, 'bad_seen_rev'));
    const seenRev = Number(rev);
    const listingId = typeof b.listing_id === 'string' ? b.listing_id.trim().toUpperCase() : '';
    if (!/^BONA-W?\d{3,5}$/.test(listingId)) return reply(res, fail(400, 'bad_listing'));
    const mode = b.mode === 'pdf' || b.mode === 'link' ? b.mode : null;
    if (!mode) return reply(res, fail(400, 'bad_mode'));
    if (b.lang !== undefined && b.lang !== 'en' && b.lang !== 'ar') return reply(res, fail(400, 'bad_lang'));
    if (b.caption !== undefined && b.caption !== null && typeof b.caption !== 'string') return reply(res, fail(400, 'bad_text'));
    const caption = cleanText(b.caption);
    if (b.shown !== undefined && (typeof b.shown !== 'string' || b.shown.length > 1500)) return reply(res, fail(400, 'bad_body'));
    const shown = typeof b.shown === 'string' ? cleanText(b.shown) : null;
    if (caption.length > MAX_CAPTION) return reply(res, fail(400, 'bad_text'));

    // Asked again now the body is in: reading takes as long as the client likes.
    if (!currentUser(req)) return reply(res, fail(401, 'unauthorised'));
    const lead = db.getLead(leadId);
    if (!openChat(lead)) return reply(res, fail(404, 'not_found'));

    // A repeat of a send id: the first answer, never a second message and never a second ledger row.
    const running = inflight.get(sendId);
    if (running) {
      if (running.userId !== me.user_id || running.leadId !== leadId) return reply(res, fail(400, 'bad_send_id'));
      if (running.listingId !== listingId || running.mode !== mode) return reply(res, fail(409, 'send_id_reused'));
      const first = await running.promise;
      return reply(res, { ...first, payload: { ...first.payload, duplicate: true } });
    }
    const knownRow = inbox.getOutbox(sendId);
    if (knownRow) {
      // The same id for another listing or mode is not "the same send again": never answer "accepted" for something that did not go.
      let was = null;
      try { was = propertyLedger.listForLead(leadId).find((r) => r.send_id === sendId) ?? null; } catch { was = null; }
      const modeWas = was ? was.mode : (knownRow.staff_media ? 'pdf' : 'link');
      if (modeWas !== mode || (was && was.listing_id !== listingId)) return reply(res, fail(409, 'send_id_reused'));
      let out;
      try {
        // The sender answers a known id from its row, before it looks at anything else; the words here are never sent.
        out = await sender.reply({ sendId, leadId, userId: me.user_id, seenRev, text: 'x' });
      } catch { out = { ok: false, error: 'send_threw', uncertain: true }; } // a known send may have gone: never "Not sent" here
      let a = mapOutcome({ ...out, duplicate: true }, { sendId, mode, listingId });
      // Without its ledger row (the write failed, or the ledger cannot be read) the first send's listing cannot be established:
      // "accepted" would be a guess about THIS listing, so the answer is "not sure". A refusal stays one (nothing went, whatever listing).
      if (!was && a.outcome === 'accepted') {
        log({ level: 'warn', evt: 'dash.picker.repeat_unproven', mode });
        a = mapOutcome({ ok: false, uncertain: true, duplicate: true, sendId }, { sendId, mode, listingId });
        a.payload.duplicate = true;
      }
      if (Number.isSafeInteger(out.rev)) a.payload.rev = out.rev; // what the page has seen plus this send, never the newest: see lib/wa-send.mjs
      return reply(res, a);
    }
    if (!sendLimiter.take(me.user_id).ok) return rate(res, 'picker_rate_limited', 20);

    const lang = b.lang ?? clientLang(lead, lastClientText(leadId));
    const promise = work({ req, me, leadId, sendId, seenRev, listingId, mode, lang, caption, shown })
      .catch((err) => {
        // Before the sender wrote its row nothing can have gone: "Not sent", the same id may ask again. After it (or when the lookup
        // throws too) it may have got as far as the provider: "not sure", never a refusal.
        const out = threwOutcome(sendId);
        log({ level: 'error', evt: 'dash.picker.failed', code: err?.code ?? err?.name ?? 'error', row: out.noRow ? 'none' : 'maybe' });
        return keepIfNoRow(mapOutcome(out, { sendId, mode, listingId }), out);
      });
    inflight.set(sendId, { userId: me.user_id, leadId, listingId, mode, promise });
    let answer;
    try { answer = await promise; } finally { inflight.delete(sendId); }
    return reply(res, answer);
  }

  /** GET a listing's thumbnail, through the proxy. */
  async function thumb({ req, res, me }, listingId) {
    const notFound = () => sendJson(res, 404, { error: 'not_found' });
    if (!me) return sendJson(res, 401, { error: 'unauthorised' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, HEAD' });
    const got = getPickerItem(inventory, listingId, bare);
    if (!got?.item.thumb) return notFound();
    if (!thumbLimiter.take(me.user_id).ok) return sendJson(res, 429, { error: 'rate_limited' }, { 'Retry-After': '10' });
    const r = await thumbs.get(got.item.id, got.item.thumb);
    if (!r.ok) {
      if (r.error !== 'bad_source') log({ level: 'warn', evt: 'dash.picker.thumb_failed', code: r.error });
      return notFound();
    }
    res.writeHead(200, {
      ...securityHeaders, 'Content-Type': r.type, 'Content-Length': r.bytes.length, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff',
    });
    return res.end(req.method === 'HEAD' ? undefined : r.bytes);
  }

  return { property, list, thumb };
}
