/**
 * The inbox's file routes (2026-12-21 design-bona.md §2.3-2.4): the upload that sends a photo, video, document or voice note into a
 * chat (`attach`), and the signed-in download of a stored file (`file`). The route table (inbox-media-routes.mjs) hands out a handler
 * only while the switch `inbox_attach` is ON; with it OFF both paths answer the 404 they always did.
 *
 *   POST /v1/admin/inbox/:leadId/attach     raw bytes of ONE file; the rest rides in headers (all text URI-encoded):
 *       X-Bona-Send-Id (16-64 of A-Za-z0-9_-), X-Bona-Seen-Rev, X-Bona-File-Name (<=120), X-Bona-Caption (<=500),
 *       X-Bona-Kind (file|voice), X-Bona-Duration (seconds, voice only). Content-Type is a hint nobody reads.
 *   GET  /dashboard/inbox/:leadId/file/:fileId   a file of THAT chat, to a signed-in member who may open the chat.
 *
 * The order of the upload, so the cheap refusals come first and nothing is read before it is allowed (TK lessons, design §6):
 *   marker -> chat is open for replies (openChat: not a colleague, not "Not a client") -> replies + sending switches -> headers ->
 *   a send id already known (answered without reading) -> Content-Length against the cap (413 BEFORE a byte is read) -> uploads
 *   being read -> per-member limiter -> the body -> session and chat again -> sniff (the first bytes decide the type) ->
 *   voice: ogg/opus (ffmpeg) -> store -> refresh -> `sender.replyMedia` (the only way out) -> answer.
 *
 * ONE send id per file: the page reuses it on every retry, also after `busy`. A repeat of an id gets the first answer, never a second
 * message: while the first request is still running, the repeat waits for it and returns its answer; after `busy` the stored file is
 * reused (the body is not read again); once the sender wrote its row, the sender answers.
 * Nothing here logs a number, a name, a caption or a file name.
 */
import fs from 'node:fs';
import { createLimiter } from '../ratelimit.mjs';
import { readRaw } from '../calls-upload.mjs';
import { sniffFile, MAX_FILE_BYTES } from '../chat-files.mjs';
import { toOggOpus, isOggOpus, MAX_INPUT_BYTES } from '../audio-transcode.mjs';

/** The caption the page may send (the sender allows more; this keeps a caption a caption). */
export const MAX_CAPTION = 500;
export const MAX_NAME = 120;
/** Files one member may send into one chat in a minute (design §2.4). */
export const ATTACH_PER_MINUTE = 10;
/** Uploads being read at the same time, in this process (each holds its file in memory until it is stored). */
export const MAX_READING = 3;
/** Voice conversions waiting for the one ffmpeg or running, for the whole API; one more is answered `busy`. */
export const MAX_TRANSCODING = 3;
/** A stored file whose send was turned away with `busy` waits this long for the page's retry. */
export const PENDING_TTL_MS = 10 * 60_000;
/** The daily upkeep waits this much longer than the retry window, so the in-memory expiry always runs first. */
export const SWEEP_MARGIN_MS = 5 * 60_000;
const SEND_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** What each answer says to a person (the page shows `message`; `error` is the stable code). */
export const MESSAGES = Object.freeze({
  unauthorised: 'Sign in again.',
  forbidden: 'This request was not accepted.',
  not_found: 'This chat is not open for replies.',
  replies_off: 'Replies from the dashboard are off.',
  sending_disabled: 'Sending is switched off.',
  bad_send_id: 'This send could not be recognised. Reload the page.',
  bad_seen_rev: 'Reload the page and try again.',
  bad_text: 'The caption is too long (max 500 characters).',
  voice_caption: 'A voice note cannot have a caption.',
  length_required: 'The file size was not sent.',
  empty_file: 'The file is empty.',
  file_too_big: 'File too large (max 25 MB).',
  voice_too_big: 'Recording too long (max 12 MB).',
  bad_name: 'The file name is too long (max 120 characters).',
  file_type: 'This file type cannot be sent.',
  voice_unavailable: 'Voice notes are not available on this server.',
  voice_failed: 'The recording could not be converted. Try again.',
  upload_aborted: 'The upload was cut off. Try again.',
  attach_rate_limited: 'Too many files in a minute. Wait a moment.',
  busy: 'Another file is being sent. Wait a moment.',
  in_progress: 'Still sending. Wait a moment.',
  whatsapp_limit: 'WhatsApp limit reached. Wait and try again.',
  stale: 'This chat has changed. Reload the page before sending.',
  lid_only: 'This chat has no phone number. Reply from your phone.',
  send_uncertain: 'Not sure it went. Check WhatsApp before sending it again.',
  file_missing: 'The stored file could not be read. Send it again.',
  send_failed: 'Not sent. WhatsApp did not take it.',
  not_sent_retry: 'Not sent. Send it again.',
});

/** An answer: `{ status, payload, headers }`. */
const fail = (status, error, { payload = {}, headers = {} } = {}) => ({ status, payload: { ok: false, error, message: MESSAGES[error] ?? MESSAGES.send_failed, ...payload }, headers });

/**
 * The staff files of a chat, for the thread page: `{ byKey, byId }` (a Map of WhatsApp message id -> file row for the messages the
 * team sent with a file, and of file id -> row for sends not confirmed yet). Never throws: a thread must draw even when this cannot
 * be read (design §6, "migration not applied -> every thread 500").
 */
export function threadFiles({ db, chatFiles }, leadId) {
  try {
    if (!chatFiles || !db?.db) return null;
    const byId = new Map();
    for (const f of chatFiles.forLead(leadId)) byId.set(f.file_id, f);
    const byKey = new Map();
    const rows = db.db.prepare('SELECT key_id, attach_id FROM wa_outbox WHERE lead_id = ? AND key_id IS NOT NULL AND attach_id IS NOT NULL').all(String(leadId));
    for (const r of rows) { const f = byId.get(r.attach_id); if (f) byKey.set(r.key_id, f); }
    return { byKey, byId };
  } catch {
    return null;
  }
}

/**
 * Daily upkeep (also once at start): remove every dashboard-uploaded file that no send row names and that is older than `olderThanMs`
 * (an upload stored and then never sent: the process stopped first, or the retry after `busy` never came). Nothing depends on the
 * memory of the handler. A file a send row points at (any status) is never touched. Never throws; returns the count.
 */
export function sweepUnsentAttach({ db, chatFiles, now = () => Date.now(), olderThanMs = PENDING_TTL_MS, log = () => {} }) {
  let removed = 0;
  try {
    const rows = db.db.prepare(
      `SELECT file_id FROM chat_files WHERE created < ? AND meta LIKE '%"source":"dashboard"%'
         AND NOT EXISTS (SELECT 1 FROM wa_outbox o WHERE o.attach_id = chat_files.file_id)`,
    ).all(now() - (Number(olderThanMs) > 0 ? Number(olderThanMs) : PENDING_TTL_MS) - SWEEP_MARGIN_MS);
    for (const r of rows) { if (chatFiles.remove(r.file_id)) removed += 1; }
    if (removed) log({ evt: 'chat_files.unsent_swept', removed });
  } catch (err) {
    log({ level: 'warn', evt: 'chat_files.unsent_sweep_failed', code: err?.code ?? 'error' });
  }
  return { removed };
}

/** A header's text: URI-decoded, control characters out; `null` when it is longer than `max`, `undefined` when it is not decodable. */
function headerText(req, name, max) {
  const raw = req.headers[name];
  if (raw === undefined) return '';
  let s;
  try { s = decodeURIComponent(String(raw)); } catch { return undefined; }
  s = s.replace(/[\u0000-\u001f\u007f]/g, '');
  return s.length > max ? null : s;
}

/** Inline in the browser only for what cannot run: a photo, audio, video, a pdf of the SNIFFED type. Everything else downloads. */
export const inlineOk = (row) => ['image', 'voice', 'video'].includes(row.kind) || row.mime === 'application/pdf';

/** `Content-Disposition` with an ASCII fallback and the real name in `filename*` (RFC 5987). */
export function dispositionOf(row) {
  const ascii = String(row.name ?? 'file').replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  const star = encodeURIComponent(String(row.name ?? 'file')).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${inlineOk(row) ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${star}`;
}

/** @param {object} deps team, inbox, sender, chatFiles, db, log, now, cfg, audit, openChat, currentUser, hasMarker, sendJson, refreshChat, securityHeaders */
export function createAttachHandlers(deps = {}) {
  const {
    team, inbox, sender, chatFiles, db, log = () => {}, now = () => Date.now(), cfg = {}, audit = null,
    openChat, currentUser, hasMarker, sendJson, refreshChat = null, securityHeaders = {}, spawn = null, transcode = toOggOpus,
  } = deps;
  if (!team || !inbox || !sender || !chatFiles || !db || typeof openChat !== 'function' || typeof currentUser !== 'function'
    || typeof hasMarker !== 'function' || typeof sendJson !== 'function' || typeof sender.replyMedia !== 'function') {
    return { attach: null, file: null };
  }

  const limiter = createLimiter({ capacity: ATTACH_PER_MINUTE, perMs: 60_000, now });
  /** Uploads whose body is being read now. */
  let reading = 0;
  /** send id -> the running request's promise of its answer (a double tap waits for it). */
  const inflight = new Map();
  /** send id -> a stored file whose send was turned away with `busy`: the retry reuses it. */
  const pending = new Map();

  function dropFile(sendId, fileId) {
    pending.delete(sendId);
    try { chatFiles.remove(fileId); } catch { /* the daily sweep is the backstop */ }
  }

  /** How long a kept file waits for its retry (`cfg.attachPendingMs` overrides it; tests use a short one). */
  const pendingMs = Number(cfg.attachPendingMs) > 0 ? Number(cfg.attachPendingMs) : PENDING_TTL_MS;
  function expirePending() {
    const t = now();
    for (const [id, p] of pending) {
      if (t - p.t < pendingMs) continue;
      pending.delete(id);
      // Only a file that never got a send row: a row names it and keeps it.
      try { if (!inbox.getOutbox(id)) chatFiles.remove(p.fileId); } catch { /* the daily sweep is the backstop */ }
    }
  }

  /** Voice notes waiting for the one ffmpeg or being converted (each holds its buffer, up to 12 MB): at most MAX_TRANSCODING. */
  let transcoding = 0;
  /** At most ONE ffmpeg at a time: a second voice note waits for the first. The waiting line itself is bounded by `transcoding`. */
  let transcodeTail = Promise.resolve();
  function oneAtATime(fn) {
    const run = transcodeTail.then(fn, fn);
    transcodeTail = run.then(() => {}, () => {});
    return run;
  }

  /**
   * What a sender that THREW means. The outbox row is written right before the provider call with no await between them, so with no
   * row nothing can have gone: a definite failure. A row: it may have gone. A lookup that throws too: we do not know.
   */
  function threwOutcome(sendId) {
    try {
      if (!inbox.getOutbox(sendId)) return { ok: false, error: 'send_failed', status: 'failed', noRow: true };
    } catch { /* unknown */ }
    return { ok: false, error: 'send_threw', uncertain: true };
  }

  const reply = (res, a) => sendJson(res, a.status, a.payload, a.headers);
  const infoOf = (f) => (f ? { id: f.file_id, kind: f.kind, name: f.name, size: f.size } : null);

  /** The answer for what `replyMedia` returned; `outcome` is for the caller (accepted | uncertain | busy | failed). */
  function mapOutcome(out, { sendId, file }) {
    if (out.ok) return { status: 200, payload: { ok: true, status: 'accepted', send_id: out.sendId ?? sendId, file }, headers: {}, outcome: 'accepted' };
    const inFlight = out.duplicate && (out.status === 'pending' || out.status === 'uncertain');
    if (out.uncertain || inFlight) {
      return { status: 202, payload: { ok: false, error: 'send_uncertain', message: MESSAGES.send_uncertain, send_id: out.sendId ?? sendId, file }, headers: {}, outcome: 'uncertain' };
    }
    const e = out.error;
    // A code this module does not know, from a sender that is newer or older than it, is NOT a refusal: it may have gone.
    // Only a row that ended `failed`, an http_ refusal of the provider or a code listed below is a definite no.
    const KNOWN = ['busy', 'in_progress', 'rate_limited', 'stale', 'lid_only', 'not_found', 'not_in_inbox', 'excluded', 'feature_off', 'replies_off',
      'sending_disabled', 'bad_send_id', 'bad_text', 'bad_media', 'file_missing', 'inactive_user'];
    if (!KNOWN.includes(e) && out.status !== 'failed' && !String(e ?? '').startsWith('http_')) {
      return { status: 202, payload: { ok: false, error: 'send_uncertain', message: MESSAGES.send_uncertain, send_id: out.sendId ?? sendId, file }, headers: {}, outcome: 'uncertain' };
    }
    let status = 503; let code = 'send_failed';
    if (e === 'busy') { status = 429; code = 'busy'; } else if (e === 'in_progress') { status = 429; code = 'in_progress'; } else if (e === 'rate_limited') { status = 429; code = 'whatsapp_limit'; }
    else if (e === 'stale') { status = 409; code = 'stale'; } else if (e === 'lid_only') { status = 409; code = 'lid_only'; }
    else if (['not_found', 'not_in_inbox', 'excluded', 'feature_off'].includes(e)) { status = 404; code = 'not_found'; }
    else if (e === 'replies_off' || e === 'sending_disabled') { status = 503; code = e; }
    else if (e === 'bad_send_id') { status = 400; code = 'bad_send_id'; } else if (e === 'bad_text') { status = 400; code = 'bad_text'; }
    else if (e === 'bad_media') { status = 415; code = 'file_type'; } else if (e === 'file_missing') { status = 410; code = 'file_missing'; }
    else if (e === 'inactive_user') { status = 401; code = 'unauthorised'; }
    const payload = { send_id: out.sendId ?? sendId };
    if (out.limit) payload.limit = out.limit;
    if (out.duplicate) payload.duplicate = true;
    if (code === 'whatsapp_limit') payload.retry_after_s = out.limit === 'day' ? 0 : 30;
    if (code === 'busy' || code === 'in_progress') payload.retry_after_s = 3;
    return { ...fail(status, code, { payload, headers: code === 'busy' || code === 'in_progress' || code === 'whatsapp_limit' ? { 'Retry-After': String(payload.retry_after_s || 60) } : {} }), outcome: e === 'busy' || e === 'in_progress' ? 'busy' : 'failed' };
  }

  /** Everything after the checks that need no body: read, sniff, convert, store, send. Returns `{ status, payload, headers }`. */
  async function work({ req, me, leadId, sendId, seenRev, caption, name, kind, duration, reuse }) {
    let fileId = reuse?.fileId ?? null;
    if (!fileId) {
      // --- the size, before a byte is read
      const declared = req.headers['content-length'];
      if (declared === undefined || !/^\d{1,12}$/.test(String(declared))) { req.resume(); return fail(411, 'length_required', { headers: { Connection: 'close' } }); }
      const cap = kind === 'voice' ? MAX_INPUT_BYTES : MAX_FILE_BYTES;
      const n = Number(declared);
      if (n === 0) { req.resume(); return fail(400, 'empty_file'); }
      if (n > cap) return fail(413, kind === 'voice' ? 'voice_too_big' : 'file_too_big', { headers: { Connection: 'close' } });
      if (reading >= MAX_READING) { req.resume(); return fail(429, 'busy', { headers: { 'Retry-After': '3', Connection: 'close' }, payload: { retry_after_s: 3 } }); }
      if (!limiter.take(`${me.user_id}:${leadId}`).ok) {
        req.resume();
        return fail(429, 'attach_rate_limited', { headers: { 'Retry-After': '30', Connection: 'close' }, payload: { retry_after_s: 30 } });
      }
      let buf;
      reading += 1;
      try {
        buf = await readRaw(req, cap);
      } catch (err) {
        if (err?.code === 'BODY_TOO_LARGE') return fail(413, kind === 'voice' ? 'voice_too_big' : 'file_too_big', { headers: { Connection: 'close' } });
        return fail(400, 'upload_aborted');
      } finally {
        reading -= 1;
      }
      if (buf.length === 0) return fail(400, 'empty_file');
      // A body that is not exactly what it declared, or a request that did not end cleanly, is a cut file: nothing is stored.
      if (buf.length !== n || req.complete !== true) return fail(400, 'upload_aborted');
      // Asked again now the body is in: reading takes as long as the client likes.
      if (!currentUser(req)) return fail(401, 'unauthorised');
      if (!openChat(db.getLead(leadId))) return fail(404, 'not_found');

      let sniffed;
      try { sniffed = sniffFile(buf, name); } catch { return fail(415, 'file_type'); }
      if (kind === 'voice' && sniffed.kind !== 'voice') return fail(415, 'file_type');
      let fileName = name;
      if (sniffed.kind === 'voice') {
        if (caption) return fail(400, 'voice_caption');
        if (!isOggOpus(buf)) {
          if (transcoding >= MAX_TRANSCODING) return fail(429, 'busy', { headers: { 'Retry-After': '3' }, payload: { retry_after_s: 3 } });
          transcoding += 1;
          try {
            buf = await oneAtATime(() => transcode(buf, { ffmpegPath: cfg.env?.BONA_FFMPEG || 'ffmpeg', ...(spawn ? { spawn } : {}) }));
          } catch (err) {
            if (err?.code === 'FFMPEG_MISSING') return fail(503, 'voice_unavailable');
            if (err?.code === 'TOO_BIG') return fail(413, 'voice_too_big');
            log({ level: 'warn', evt: 'dash.attach.transcode_failed', code: err?.code ?? 'error' });
            return err?.code === 'FFMPEG_TIMEOUT' ? fail(503, 'voice_failed') : fail(415, 'file_type');
          } finally {
            transcoding -= 1;
          }
        }
        if (kind === 'voice' || !fileName) fileName = 'voice-note.ogg';
      }
      let row;
      try {
        row = chatFiles.store({
          leadId, userId: me.user_id, buf, name: fileName, kind: sniffed.kind === 'voice' ? 'voice' : 'auto',
          meta: duration ? { duration_s: duration, source: 'dashboard' } : { source: 'dashboard' },
        });
      } catch (err) {
        if (err?.code === 'too_big') return fail(413, 'file_too_big');
        if (err?.code === 'UNSUPPORTED') return fail(415, 'file_type');
        log({ level: 'error', evt: 'dash.attach.store_failed', code: err?.code ?? 'error' });
        return fail(503, 'send_failed');
      }
      buf = null; // the send loads the bytes again inside the slot: no upload waits holding its buffer
      fileId = row.file_id;
      pending.set(sendId, { fileId, leadId, userId: me.user_id, t: now() });
    } else {
      req.resume();
      if (!currentUser(req)) return fail(401, 'unauthorised');
    }

    // Like the text reply: read the chat from WhatsApp first, so the revision the person saw is the one that counts.
    if (!openChat(db.getLead(leadId))) { dropFile(sendId, fileId); return fail(404, 'not_found'); }
    if (refreshChat) { try { await refreshChat(db.getLead(leadId)); } catch { /* the sender's own checks decide */ } }
    if (!currentUser(req)) { dropFile(sendId, fileId); return fail(401, 'unauthorised'); }
    if (!openChat(db.getLead(leadId))) { dropFile(sendId, fileId); return fail(404, 'not_found'); }

    const f = chatFiles.get(fileId);
    if (!f) { pending.delete(sendId); return fail(410, 'file_missing'); }
    const media = f.kind === 'voice' ? { type: 'voice', encoding: false } : { type: f.kind, mimetype: f.mime, fileName: f.name };
    let out;
    // The send may wait for the one-at-a-time slot. The loader runs INSIDE the slot, right before the outbox row and the provider call:
    // the session and the chat are asked once more there. A refusal gives the sender nothing to send (it answers `file_missing`, no row).
    let denied = null;
    const load = () => {
      if (!currentUser(req)) { denied = 'unauthorised'; return null; }
      if (!openChat(db.getLead(leadId))) { denied = 'not_found'; return null; }
      return chatFiles.base64Of(f.file_id);
    };
    try {
      out = await sender.replyMedia({
        sendId, leadId, userId: me.user_id, seenRev, caption: f.kind === 'voice' ? '' : caption, feature: 'inbox_attach',
        attachId: f.file_id, media, loadBase64: load,
      });
    } catch (err) {
      log({ level: 'error', evt: 'dash.attach.send_threw', code: err?.code ?? err?.name ?? 'error' });
      out = threwOutcome(sendId); // no outbox row: nothing went; a row (or no answer from the lookup): it may have
    }
    if (denied && out.error === 'file_missing') { dropFile(sendId, f.file_id); return denied === 'unauthorised' ? fail(401, 'unauthorised') : fail(404, 'not_found'); }
    const a = mapOutcome(out, { sendId, file: infoOf(f) });
    if (out.noRow) { a.payload.keep_id = true; a.payload.message = MESSAGES.not_sent_retry; } // nothing went and no row names this id: the page may ask again with the same id
    // What became of the file. busy: kept for the retry. A row names it (accepted, uncertain): kept. Else it was never sent: gone.
    if (a.outcome === 'busy') {
      // kept in `pending`
    } else if (a.outcome === 'accepted' || a.outcome === 'uncertain') {
      pending.delete(sendId);
      if (out.duplicate && inbox.getOutbox(sendId)?.attach_id !== f.file_id) dropFile(sendId, f.file_id);
    } else {
      dropFile(sendId, f.file_id);
    }
    const attempted = out.ok || out.uncertain || out.error === 'network' || String(out.error ?? '').startsWith('http_');
    if (!out.duplicate && attempted) {
      audit?.record({ userId: me.user_id, action: 'reply_sent', target: leadId, meta: { status: a.outcome === 'accepted' ? 'accepted' : a.outcome === 'uncertain' ? 'uncertain' : 'failed', kind: f.kind } });
      log({ evt: 'dash.attach', leadId, kind: f.kind, status: a.outcome });
    }
    if (Number.isSafeInteger(out.rev)) a.payload.rev = out.rev; // what the page has seen plus this send, never the newest: see lib/wa-send.mjs
    return a;
  }

  async function attach({ req, res, me }, leadId) {
    // Sign-in and same-origin were checked by the caller (handleAdmin); the marker is this route's own.
    const refuse = (a) => {
      // The body is never read on a refusal: a big one is not left on a connection that stays open.
      if (Number(req.headers['content-length']) > 64 * 1024) a.headers = { ...a.headers, Connection: 'close' };
      req.resume();
      return reply(res, a);
    };
    if (!hasMarker(req, null)) {
      log({ level: 'warn', evt: 'dash.marker_missing', path: '/v1/admin/inbox/:id/attach' });
      return refuse(fail(403, 'forbidden'));
    }
    const lead = db.getLead(leadId);
    if (!openChat(lead)) return refuse(fail(404, 'not_found'));
    if (!team.repliesEnabled()) return refuse(fail(503, 'replies_off'));
    if (!team.sendingEnabled()) return refuse(fail(503, 'sending_disabled'));

    const sendId = String(req.headers['x-bona-send-id'] ?? '');
    if (!SEND_ID_RE.test(sendId)) return refuse(fail(400, 'bad_send_id'));
    const revText = String(req.headers['x-bona-seen-rev'] ?? '').trim();
    if (!/^\d{1,15}$/.test(revText)) return refuse(fail(400, 'bad_seen_rev'));
    const seenRev = Number(revText);
    const caption = headerText(req, 'x-bona-caption', MAX_CAPTION);
    const name = headerText(req, 'x-bona-file-name', MAX_NAME);
    if (caption === null || caption === undefined) return refuse(fail(400, 'bad_text'));
    if (name === undefined) return refuse(fail(400, 'bad_name', { payload: { message: 'The file name cannot be read. Rename the file.' } }));
    if (name === null) return refuse(fail(400, 'bad_name'));
    const kind = String(req.headers['x-bona-kind'] ?? 'file') === 'voice' ? 'voice' : 'file';
    if (kind === 'voice' && caption) return refuse(fail(400, 'voice_caption')); // before any byte is read
    const dur = Number(req.headers['x-bona-duration']);
    const duration = Number.isFinite(dur) && dur > 0 ? Math.min(300, Math.round(dur)) : 0;
    expirePending();

    // A repeat of a send id: the first answer, never a second message.
    const running = inflight.get(sendId);
    if (running) {
      if (running.userId !== me.user_id || running.leadId !== leadId) return refuse(fail(400, 'bad_send_id'));
      req.resume();
      const first = await running.promise;
      return reply(res, { ...first, payload: { ...first.payload, duplicate: true } });
    }
    const known = inbox.getOutbox(sendId);
    if (known) {
      req.resume();
      // The row's file is described only to the member who sent it, in the chat it was sent to (also when the sender's lookup throws).
      if (known.user_id !== me.user_id || known.lead_id !== leadId) return reply(res, fail(400, 'bad_send_id'));
      let out;
      try {
        // The sender answers a known id from its row. The stand-in file cannot be loaded, so if the row had vanished nothing would go.
        out = await sender.replyMedia({ sendId, leadId, userId: me.user_id, seenRev, caption: '', feature: 'inbox_attach', media: { type: 'voice', encoding: false }, loadBase64: () => null });
      } catch { out = { ok: false, error: 'send_threw', uncertain: true }; } // a known send may have gone: never "Not sent" here
      if (out.error === 'file_missing') return reply(res, fail(409, 'bad_send_id'));
      const a = mapOutcome(out, { sendId, file: infoOf(known.attach_id ? chatFiles.get(known.attach_id) : null) });
      a.payload.duplicate = true;
      if (Number.isSafeInteger(out.rev)) a.payload.rev = out.rev; // what the page has seen plus this send, never the newest: see lib/wa-send.mjs
      return reply(res, a);
    }
    const reuse = pending.get(sendId);
    if (reuse && (reuse.userId !== me.user_id || reuse.leadId !== leadId || !chatFiles.get(reuse.fileId))) return refuse(fail(400, 'bad_send_id'));

    const promise = work({ req, me, leadId, sendId, seenRev, caption, name, kind, duration, reuse: reuse ? { fileId: reuse.fileId } : null })
      .catch((err) => {
        log({ level: 'error', evt: 'dash.attach.failed', code: err?.code ?? err?.name ?? 'error' });
        return fail(503, 'send_failed');
      });
    inflight.set(sendId, { userId: me.user_id, leadId, promise });
    let answer;
    try { answer = await promise; } finally { inflight.delete(sendId); }
    return reply(res, answer);
  }

  /** GET a stored file of this chat. */
  function file({ req, res, me }, leadId, fileId) {
    const notFound = () => sendJson(res, 404, { error: 'not_found' });
    if (!me) return sendJson(res, 401, { error: 'unauthorised' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, HEAD' });
    if (!openChat(db.getLead(leadId))) return notFound();
    const found = chatFiles.open(fileId);
    // The file of another chat is not found: the row's chat must be the chat of the URL.
    if (!found || found.row.lead_id !== leadId) return notFound();
    const size = found.bytes;
    const headers = {
      ...securityHeaders, 'Content-Type': found.row.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Content-Disposition': dispositionOf(found.row),
    };
    let start = 0;
    let end = size - 1;
    let status = 200;
    const range = req.headers.range;
    if (typeof range === 'string') {
      const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(range.trim());
      if (m && (m[1] !== '' || m[2] !== '')) {
        if (m[1] === '') start = Math.max(0, size - Number(m[2]));
        else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
      }
      if (!m || (m[1] === '' && m[2] === '') || (m[1] === '' && Number(m[2]) === 0) || start > end || start >= size) {
        res.writeHead(416, { ...securityHeaders, 'Content-Range': `bytes */${size}`, 'Content-Length': 0 });
        return res.end();
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    headers['Content-Length'] = end - start + 1;
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || size === 0) return res.end();
    return new Promise((resolve) => {
      const stream = fs.createReadStream(found.file, { start, end });
      stream.on('error', () => { res.destroy(); resolve(); });
      res.on('close', () => { stream.destroy(); resolve(); });
      stream.pipe(res);
    });
  }

  return { attach, file };
}
