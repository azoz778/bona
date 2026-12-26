/**
 * The calls store (docs/superpowers/plans/2026-12-13-bona-calls-page.md): one `calls` row per call, the Bona phone
 * line's (uploaded by the PC's call_upload.py, schema "bona-call-record/1", bona-line call_record.py) and the website
 * voice call's (lib/webcall.mjs), and the phone recordings as files in `<BONA_DATA>/call-audio/` (0700; each file
 * 0600, written atomically). Synchronous, no network.
 *
 * Owner rules (13 Dec 2026; recordings two years since 22 Dec 2026): a recording is kept two years from its call, every
 * call (AUDIO_KEEP_MS; the privacy page says so since 22 Dec 2026), the call's text 5 years like the WhatsApp chats (CALL_KEEP_MS); every signed-in team member may play and read; the owner deletes (a deletion request).
 * A caller who declined recording has no audio here, ever: the upload is refused and a stored file is deleted.
 * Logs carry call ids and counts only: never a number, a name or what was said.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { normalisePhone, phoneForms } from './phone.mjs';
import { matchesPerson } from './fold.mjs';
import { RETENTION_MS } from './inbox/store.mjs';

export const CALL_RECORD_SCHEMA = 'bona-call-record/1';
/** Owner order 22 Dec 2026: every call's recording is kept two years from the call (was a year; 90 days before 14 Dec). */
export const AUDIO_KEEP_MS = 730 * 86_400_000;
/**
 * A recording of a call that started at `started` is past what the privacy page promises at `t`: two years from the
 * call, for every call. Nothing past it is taken, kept or played (follow-up of Codex r3 C1).
 */
export function audioExpired(started, t) {
  const s = Number(started);
  if (!Number.isFinite(s)) return false;
  return s < t - AUDIO_KEEP_MS;
}
export const CALL_KEEP_MS = RETENTION_MS;
export const RECORD_MAX_BYTES = 512 * 1024;
export const AUDIO_MAX_BYTES = 16 * 1024 * 1024;
/** How far the PC's clock may be from ours on a signed upload. */
export const SIGNATURE_WINDOW_S = 300;
/**
 * A phone call's id (call_record.new_call_id), a missed ring's (bona_missed: `m` + the call log row, 5 digits or more:
 * the row passes 99999 one day, follow-up of review r1 Claude C2).
 */
export const PHONE_CALL_ID_RE = /^bona-\d{8}-\d{6}-(?:[0-9a-f]{6}|m\d{5,9})$/;
/** A website call's id: OpenAI's Realtime call id (lib/webcall.mjs). */
export const WEB_CALL_ID_RE = /^rtc_[A-Za-z0-9_-]{1,120}$/;
export const CALL_ID_RE = /^(?:bona-\d{8}-\d{6}-(?:[0-9a-f]{6}|m\d{5,9})|rtc_[A-Za-z0-9_-]{1,120})$/;
export const SHOWS = ['all', 'ai', 'person', 'missed', 'out', 'phone', 'web'];

const DETAIL_FIELDS = ['name', 'need', 'property_type', 'area', 'budget', 'timing', 'viewing_times', 'callback_number', 'notes'];
/** `no_notice` (26 Dec 2026): the notice that calls are recorded could not be played, so the line recorded nothing. */
const AUDIO_STATUSES = new Set(['ok', 'pending', 'missing', 'failed', 'declined', 'none', 'no_notice']);
/** One key of a call's saved details as SQL; NULL when they cannot be read (json_extract raises on malformed JSON, so a CASE asks first: lib/db.mjs v4). */
const detail = (key) => `CASE WHEN json_valid(details) THEN json_extract(details, '$.${key}') END`;
/**
 * Who took a call to Bona: 'ai', 'person', 'both' (a person took over from the assistant; 'owner took over' = on the phone itself, which sends
 * no staff), or NULL: nobody did, it never came up ('answer failed': the line picked it up, could not confirm it and hung up), or Bona placed it.
 */
const ANSWERED = `CASE WHEN direction = 'outbound' OR missed = 1 THEN NULL
  WHEN ${detail('staff')} IS NOT NULL THEN CASE WHEN ${detail('staff.took_over')} = 1 THEN 'both' ELSE 'person' END
  WHEN end_reason = 'owner took over' THEN 'both' WHEN end_reason IN ('failed', 'sideband_failed', 'answer failed') THEN NULL ELSE 'ai' END`;
const LIST_COLUMNS = `call_id, kind, direction, started, seconds, caller_e164, end_reason, missed, language, lead_id, summary, audio_status,
        audio_file IS NOT NULL AS has_audio, ${ANSWERED} AS answered, ${detail('staff.name')} AS staff_name`;
const LISTING_RE = /^BONA-W?\d{3}$/;
const MAX_TURNS = 400;
const TURN_MAX = 2000;
const AUDIO_FILE_RE = /^(bona-\d{8}-\d{6}-[0-9a-f]{6})\.mp3$/;
/** A leftover temp file or a file with no row is swept once it is this old (an upload in flight is never older). */
const ORPHAN_AFTER_MS = 60 * 60_000;

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const text = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const ids = (v, max) => (Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim().toUpperCase()).filter((x) => LISTING_RE.test(x)))].slice(0, max) : []);
const fromJson = (v, fallback) => { if (v == null) return fallback; try { return JSON.parse(v); } catch { return fallback; } };

/**
 * A signed upload from the PC: `X-Bona-Timestamp` (unix seconds) within SIGNATURE_WINDOW_S of `now`, and
 * `X-Bona-Signature: v1=<hex HMAC-SHA256(secret, ts \n METHOD \n path \n sha256hex(body))>`, compared in constant
 * time. False for anything missing or malformed; a short secret is no secret.
 */
export function verifyUpload({ secret, timestamp, signature, method, path: p, body, now = Date.now() }) {
  if (typeof secret !== 'string' || secret.length < 32) return false;
  if (typeof timestamp !== 'string' || !/^\d{9,11}$/.test(timestamp)) return false;
  if (Math.abs(Number(timestamp) - now / 1000) > SIGNATURE_WINDOW_S) return false;
  const m = /^v1=([0-9a-f]{64})$/.exec(typeof signature === 'string' ? signature : '');
  if (!m) return false;
  const want = createHmac('sha256', secret)
    .update(`${timestamp}\n${String(method).toUpperCase()}\n${p}\n${sha256(body ?? Buffer.alloc(0))}`).digest();
  return timingSafeEqual(Buffer.from(m[1], 'hex'), want);
}

/** The signature the PC sends (the tests' and the backfill's way to make one). */
export function signUpload({ secret, timestamp, method, path: p, body }) {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}\n${String(method).toUpperCase()}\n${p}\n${sha256(body ?? Buffer.alloc(0))}`).digest('hex')}`;
}

/** An MP3: an ID3 tag or an MPEG audio frame sync at the start. */
export function looksLikeMp3(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return false;
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return true;
  return buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
}

/**
 * A phone record as the PC sent it -> `{ ok: true, row, declined }` or `{ ok: false, error }`. Every text is capped
 * and single-spaced; only known keys are kept.
 */
export function parsePhoneRecord(rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return { ok: false, error: 'bad_record' };
  if (rec.schema !== CALL_RECORD_SCHEMA) return { ok: false, error: 'bad_schema' };
  const callId = typeof rec.call_id === 'string' ? rec.call_id : '';
  if (!PHONE_CALL_ID_RE.test(callId)) return { ok: false, error: 'bad_call_id' };
  const started = Date.parse(rec.started_at);
  if (!Number.isFinite(started)) return { ok: false, error: 'bad_time' };
  const endedRaw = Date.parse(rec.ended_at);
  const ended = Number.isFinite(endedRaw) ? endedRaw : null;
  const duration = Number(rec.duration_s);
  const seconds = Number.isFinite(duration) ? Math.max(0, Math.min(4 * 3600, Math.round(duration))) : 0;
  const caller = rec.caller === 'hidden' ? null : normalisePhone(typeof rec.caller === 'string' ? rec.caller : '');
  const raw = rec.details && typeof rec.details === 'object' ? rec.details : {};
  const details = {};
  for (const k of DETAIL_FIELDS) details[k] = text(raw[k], k === 'notes' ? 1000 : 200);
  details.listing_ids = ids(raw.listing_ids, 20);
  details.recording_declined = raw.recording_declined === true || rec.recording_declined === true;
  if (raw.paused === true) details.paused = true;
  // The Bona desk's key (bona-line call_record.py): a person had the call. No spans = the person answered it; spans =
  // they took it over from the assistant. Only the name and which of the two are kept.
  const staff = rec.staff && typeof rec.staff === 'object' && !Array.isArray(rec.staff) ? rec.staff : null;
  if (staff) details.staff = { name: text(staff.name, 60), took_over: Array.isArray(staff.spans) && staff.spans.length > 0 };
  const listings = { found: ids(rec.listings?.found, 50), shown: ids(rec.listings?.shown, 50) };
  const turns = (Array.isArray(rec.turns) ? rec.turns : []).slice(0, MAX_TURNS).map((t) => ({
    role: t?.role === 'assistant' ? 'assistant' : 'caller',
    text: text(t?.text, TURN_MAX),
    t: Number.isFinite(Number(t?.t)) ? Math.max(0, Math.round(Number(t.t) * 10) / 10) : null,
  })).filter((t) => t.text);
  const sent = AUDIO_STATUSES.has(rec.audio?.status) ? rec.audio.status : 'missing';
  const declined = sent === 'declined' || details.recording_declined;
  const endReason = text(rec.end_reason, 40) || 'unknown';
  // The Call button (2026-12-18 design §4.5): a call the owner placed says so exactly; anything else is a call to Bona.
  const direction = rec.direction === 'outbound' ? 'outbound' : 'inbound';
  return {
    ok: true,
    declined,
    row: {
      call_id: callId, kind: 'phone', direction, started, ended, seconds, caller_e164: caller, end_reason: endReason,
      // Missed = a call to Bona nobody answered; a call we placed that was not answered is not one.
      missed: direction === 'inbound' && endReason === 'missed' ? 1 : 0, language: text(rec.language, 20) || null, lead_id: null,
      summary: typeof rec.summary === 'string' ? rec.summary.slice(0, 3000) : null,
      turns: JSON.stringify(turns), details: JSON.stringify(details), listings: JSON.stringify(listings), page: null,
      audio_status: declined ? 'declined' : sent,
    },
  };
}

/** "Visitor: ..." / "AI: ..." lines (lib/webcall.mjs addLine) -> turns. */
export function webTurns(transcript) {
  return String(transcript ?? '').split('\n').map((line) => {
    const m = /^(Visitor|AI): (.*)$/.exec(line);
    if (!m) return null;
    const said = text(m[2], TURN_MAX);
    return said ? { role: m[1] === 'AI' ? 'assistant' : 'caller', text: said, t: null } : null;
  }).filter(Boolean).slice(0, MAX_TURNS);
}

/** The end of a website call's own summary when the visitor left their details. */
export const WEB_SAVED = 'Details saved as a lead.';
/** The short English line a website call gets (the phone record brings its own). */
export function webSummary({ seconds, locale, endedBy, saved }) {
  const min = Math.floor(seconds / 60);
  const sec = String(seconds % 60).padStart(2, '0');
  return `Website call, ${min} min ${sec} s, ${locale === 'ar' ? 'Arabic' : 'English'} page, ended: ${endedBy || 'unknown'}. ${saved ? WEB_SAVED : 'No details saved.'}`;
}

/**
 * @param {{ db: ReturnType<import('./db.mjs').openDb>, dataDir?: string|null, now?: () => number, log?: Function }} o
 */
/**
 * `audioEarlyMs`: the upkeep deletes a recording whose limit falls before its next run (retention's horizon), so a
 * record or a PUT inside that window takes no audio either: otherwise a late upload could sit on disk past the limit
 * until the following run (review r2 Codex C12). 0 = the exact limit (today's rule).
 */
export function createCalls({ db, dataDir = null, now = () => Date.now(), log = () => {}, audioEarlyMs = 0 } = {}) {
  const early = Number.isFinite(audioEarlyMs) && audioEarlyMs > 0 ? audioEarlyMs : 0;
  const audioDir = dataDir ? path.join(dataDir, 'call-audio') : null;
  const q = (sql) => db.db.prepare(sql);

  function ensureAudioDir() {
    if (!audioDir) throw new Error('no data directory for recordings');
    fs.mkdirSync(audioDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(audioDir, 0o700);
  }
  const fileOf = (name) => (audioDir && AUDIO_FILE_RE.test(name ?? '') ? path.join(audioDir, name) : null);
  /** -> true (deleted), false (not there), or 'error' (there, or unknown, and not deleted: logged with a code only). */
  function unlinkQuiet(name) {
    const f = fileOf(name);
    if (!f) return false;
    try { fs.unlinkSync(f); return true; } catch (err) {
      if (err?.code === 'ENOENT') return false;
      log({ level: 'warn', evt: 'calls.unlink_failed', code: err?.code ?? 'error' });
      return 'error';
    }
  }

  const getRow = (callId) => q('SELECT * FROM calls WHERE call_id = ?').get(String(callId ?? '')) ?? null;
  /** A call the owner deleted (Codex r1 C3): a late resend from the PC, or the backfill, never brings it back. */
  const isDeleted = (callId) => Boolean(q('SELECT 1 FROM calls_deleted WHERE call_id = ?').get(String(callId ?? '')));

  /**
   * A phone record from the PC, inserted or (a resend) replaced, by call id. The stored recording is never touched
   * by a resend, except that a record which now says "declined" deletes it. -> `{ ok, audio }` where audio is
   * "wanted" (the record has audio and none is stored), "stored" or "none"; or `{ ok: false, status, error }`.
   */
  function upsertPhone(rec) {
    const parsed = parsePhoneRecord(rec);
    if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
    const { row } = parsed;
    let drop = null;
    const out = db.transaction(() => {
      // Deleted by the owner: the PC is told it is done (no audio), and nothing is written.
      if (isDeleted(row.call_id)) return { ok: true, audio: 'none', created: false, deleted: true };
      const old = getRow(row.call_id);
      if (old && old.kind !== 'phone') return { ok: false, status: 409, error: 'conflict' };
      // A decline is for good (Codex r1 C9): an older copy of the record sent again never takes it back.
      const declined = parsed.declined || old?.audio_status === 'declined';
      // Past the privacy page's limit (Codex r3 C1 follow-up): no audio is wanted, and a copy still here goes.
      const expired = !declined && audioExpired(row.started, now() + early)
        && (Boolean(old?.audio_file) || ['ok', 'pending'].includes(row.audio_status) || old?.audio_status === 'expired');
      const stored = Boolean(old?.audio_file) && !declined && !expired;
      if (old?.audio_file && (declined || expired)) drop = old.audio_file;
      const audioStatus = declined ? 'declined' : expired ? 'expired' : stored ? 'stored' : row.audio_status;
      q(`INSERT INTO calls (call_id, kind, started, ended, seconds, caller_e164, end_reason, missed, language, lead_id, summary,
           turns, details, listings, page, audio_status, received, direction)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(call_id) DO UPDATE SET started = excluded.started, ended = excluded.ended, seconds = excluded.seconds,
           caller_e164 = excluded.caller_e164, end_reason = excluded.end_reason, missed = excluded.missed,
           language = excluded.language, summary = excluded.summary, turns = excluded.turns, details = excluded.details,
           listings = excluded.listings, audio_status = excluded.audio_status, received = excluded.received,
           direction = excluded.direction`)
        .run(row.call_id, 'phone', row.started, row.ended, row.seconds, row.caller_e164, row.end_reason, row.missed,
          row.language, null, row.summary, row.turns, row.details, row.listings, null, audioStatus, now(), row.direction);
      if (drop) q('UPDATE calls SET audio_file = NULL, audio_bytes = NULL, audio_sha256 = NULL, audio_at = NULL WHERE call_id = ?').run(row.call_id);
      return { ok: true, audio: stored ? 'stored' : audioStatus === 'ok' ? 'wanted' : 'none', created: !old };
    });
    if (drop) unlinkQuiet(drop);
    if (out.ok) log({ evt: 'calls.record', callId: row.call_id, created: out.created, audio: out.audio, ...(out.deleted ? { deleted: true } : {}) });
    return out;
  }

  /**
   * A phone call's recording (MP3 bytes). Only for a known phone call whose record has audio ("ok", or one stored
   * already: the same bytes again answer ok). -> `{ ok, sha256, bytes }` or `{ ok: false, status, error }`.
   */
  function storeAudio(callId, buf) {
    const id = String(callId ?? '');
    if (!PHONE_CALL_ID_RE.test(id) || /-m\d+$/.test(id)) return { ok: false, status: 404, error: 'not_found' };
    if (!Buffer.isBuffer(buf) || !buf.length) return { ok: false, status: 400, error: 'empty' };
    if (buf.length > AUDIO_MAX_BYTES) return { ok: false, status: 413, error: 'too_large' };
    if (!looksLikeMp3(buf)) return { ok: false, status: 415, error: 'not_mp3' };
    const row = getRow(id);
    if (!row || row.kind !== 'phone') return { ok: false, status: 404, error: 'not_found' };
    if (row.audio_status === 'declined') return { ok: false, status: 409, error: 'declined' };
    if (audioExpired(row.started, now() + early)) return { ok: false, status: 409, error: 'expired' };
    if (row.audio_status !== 'ok' && row.audio_status !== 'stored') return { ok: false, status: 409, error: 'not_wanted' };
    const digest = sha256(buf);
    if (row.audio_file && row.audio_sha256 === digest) return { ok: true, sha256: digest, bytes: buf.length };
    ensureAudioDir();
    const name = `${id}.mp3`;
    const tmp = path.join(audioDir, `.${id}.${process.pid}.${Date.now()}.tmp`);
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      // Every byte, however many writes it takes (Codex r1 C2), then the size on disk is checked before the rename:
      // the PC deletes its own copy once we answer with this hash.
      for (let off = 0; off < buf.length;) off += fs.writeSync(fd, buf, off, buf.length - off);
      fs.fsyncSync(fd);
      if (fs.fstatSync(fd).size !== buf.length) throw new Error('short write');
    } catch (err) {
      fs.closeSync(fd);
      try { fs.unlinkSync(tmp); } catch { /* gone */ }
      throw err;
    }
    fs.closeSync(fd);
    try {
      fs.renameSync(tmp, path.join(audioDir, name));
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* gone */ }
      throw err;
    }
    // The row may have been deleted (the owner's delete) or declined while the file was written: then the file goes.
    const kept = db.transaction(() => {
      const now2 = getRow(id);
      if (!now2 || now2.kind !== 'phone' || now2.audio_status === 'declined') return false;
      q("UPDATE calls SET audio_file = ?, audio_bytes = ?, audio_sha256 = ?, audio_at = ?, audio_status = 'stored' WHERE call_id = ?")
        .run(name, buf.length, digest, now(), id);
      return true;
    });
    if (!kept) {
      unlinkQuiet(name);
      return { ok: false, status: 409, error: 'gone' };
    }
    log({ evt: 'calls.audio', callId: id, bytes: buf.length });
    return { ok: true, sha256: digest, bytes: buf.length };
  }

  /** A website call (lib/webcall.mjs end, and the backfill): written once, a repeat is ignored. -> true when new. */
  function addWeb({ callId, startedAt, seconds = 0, locale = null, page = null, endedBy = null, leadId = null, leadCaptured = false, shown = [], transcript = '' }) {
    const id = String(callId ?? '');
    if (!WEB_CALL_ID_RE.test(id) || isDeleted(id)) return false;
    const secs = Math.max(0, Math.min(4 * 3600, Math.round(Number(seconds) || 0)));
    const ended = Number.isFinite(startedAt) ? startedAt + secs * 1000 : now();
    const started = Number.isFinite(startedAt) ? startedAt : ended - secs * 1000;
    const lead = typeof leadId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(leadId) ? leadId : null;
    const lang = locale === 'ar' ? 'Arabic' : locale === 'en' ? 'English' : null;
    const reason = text(endedBy, 40) || 'unknown';
    const saved = Boolean(lead) || leadCaptured === true;
    const res = q(`INSERT OR IGNORE INTO calls (call_id, kind, started, ended, seconds, caller_e164, end_reason, missed, language, lead_id,
        summary, turns, details, listings, page, audio_status, received) VALUES (?,?,?,?,?,NULL,?,0,?,?,?,?,?,?,?,'none',?)`)
      .run(id, 'web', started, ended, secs, reason, lang, lead, webSummary({ seconds: secs, locale, endedBy: reason, saved }),
        JSON.stringify(webTurns(transcript)), JSON.stringify({ lead_saved: saved }), JSON.stringify({ found: [], shown: ids(shown, 50) }),
        typeof page === 'string' ? page.slice(0, 200) : null, now());
    return res.changes === 1;
  }

  /** A list row: has_audio only while the recording is inside its limit (before the daily upkeep deletes it). */
  const withAudio = (r) => ({ ...r, has_audio: r.has_audio === 1 && !audioExpired(r.started, now()) });

  function where(show) {
    if (show === 'ai' || show === 'person') return `WHERE ${ANSWERED} IN ('${show}', 'both')`;
    if (show === 'missed') return 'WHERE missed = 1';
    if (show === 'out') return "WHERE direction = 'outbound'";
    if (show === 'phone') return "WHERE kind = 'phone'";
    if (show === 'web') return "WHERE kind = 'web'";
    return '';
  }

  /** Newest first, without the transcript. */
  function list({ show = 'all', limit = 50, offset = 0 } = {}) {
    const n = Math.trunc(Math.max(1, Math.min(200, Number(limit) || 50)));
    const skip = Math.trunc(Math.max(0, Number(offset) || 0));
    return q(`SELECT ${LIST_COLUMNS} FROM calls ${where(SHOWS.includes(show) ? show : 'all')} ORDER BY started DESC, call_id DESC LIMIT ? OFFSET ?`)
      .all(n, skip).map(withAudio);
  }

  const count = (show = 'all') => q(`SELECT COUNT(*) AS n FROM calls ${where(SHOWS.includes(show) ? show : 'all')}`).get().n;

  /**
   * Whether a call answers this search: a number (the caller's, the one they gave, their client's), or every word in what was saved, said and
   * summed up. Its id only for 8 letters or more: it holds the date, so the last four digits of a number (1224) would find a whole day.
   */
  function finds(what, { call_id, caller_e164, summary, details, turns }, lead) {
    const d = fromJson(details, null) ?? {};
    const said = (fromJson(turns, null) ?? []).map((t) => t.text);
    const phones = [caller_e164, normalisePhone(d.callback_number), lead?.phone_e164].filter(Boolean).join(' ');
    return matchesPerson(what, [lead?.name, d.staff?.name, ...DETAIL_FIELDS.map((k) => d[k]), ...(d.listing_ids ?? []), summary, ...said], phones, what.length < 8 ? [] : [call_id]);
  }

  /**
   * Every call of `show` that answers the search, newest first, as `list` gives them. `leadOf(row)` is the client the searcher may see for
   * a call, or null: a call is never found by a name they may not see. SQLite reads the rows one by one; the search is never logged.
   */
  function search(what, { show = 'all', leadOf = () => null } = {}) {
    const found = [];
    for (const row of q(`SELECT ${LIST_COLUMNS}, details, turns FROM calls ${where(SHOWS.includes(show) ? show : 'all')} ORDER BY started DESC, call_id DESC`).iterate()) {
      if (!finds(what, row, null) && !finds(what, row, leadOf(row))) continue;
      const { details, turns, ...listed } = row;
      found.push(withAudio(listed));
    }
    return found;
  }

  /** One call with its JSON parsed, or null. */
  function get(callId) {
    const r = getRow(callId);
    if (!r) return null;
    return {
      ...r, turns: fromJson(r.turns, []), details: fromJson(r.details, {}), listings: fromJson(r.listings, { found: [], shown: [] }),
      has_audio: Boolean(r.audio_file) && !audioExpired(r.started, now()),
    };
  }

  /** A lead's calls (its own web calls, and the calls from its number), newest first. */
  function forLead(lead, { limit = 50 } = {}) {
    if (!lead?.lead_id) return [];
    // A landline lead kept in the domestic form also matches the 966 form the phone line records (lib/phone.mjs phoneForms).
    const forms = phoneForms(lead.phone_e164);
    const byNumber = forms.length ? ` OR caller_e164 IN (${forms.map(() => '?').join(', ')})` : '';
    return q(`SELECT ${LIST_COLUMNS} FROM calls WHERE lead_id = ?${byNumber}
        ORDER BY started DESC LIMIT ?`).all(lead.lead_id, ...forms, limit).map(withAudio);
  }

  /** The stored recording of a call: `{ file, bytes }`, or null (none, its file is gone, or it is past its limit). */
  function audioFile(callId) {
    const r = getRow(callId);
    if (r && audioExpired(r.started, now())) return null;
    const f = fileOf(r?.audio_file);
    if (!f) return null;
    try {
      const st = fs.statSync(f);
      return st.isFile() ? { file: f, bytes: st.size } : null;
    } catch {
      return null;
    }
  }

  /**
   * calls.jsonl without the lines of these website calls (rewritten atomically, 0600). Sync, so no append interleaves.
   * Throws when the file could not be read (other than missing) or rewritten: the caller deletes nothing then.
   */
  function scrubJsonl(webIds) {
    return rewriteJsonl((o) => webIds.has(o?.callId));
  }

  /**
   * The first non-blank line of calls.jsonl (only the start of the file is read): `{ none: true }` when there is no
   * file or no line, `{ line: true, value }` when it parses, `{ bad: true }` when it does not or is over 64 KiB.
   * Throws on other read errors.
   */
  function firstJsonlLine() {
    if (!dataDir) return { none: true };
    let fd;
    try {
      fd = fs.openSync(path.join(dataDir, 'calls.jsonl'), 'r');
    } catch (err) {
      if (err?.code === 'ENOENT') return { none: true };
      throw err;
    }
    try {
      const buf = Buffer.alloc(64 * 1024);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const head = buf.subarray(0, n).toString('utf8');
      const lines = head.split('\n');
      const complete = n < buf.length ? lines : lines.slice(0, -1);      // a cut last line is not a line
      const line = complete.find((l) => l.trim());
      if (line === undefined) return n < buf.length ? { none: true } : { bad: true };
      try { return { line: true, value: JSON.parse(line) }; } catch { return { bad: true }; }
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * calls.jsonl without the lines `drop(parsedLine)` says go (a line that does not parse stays) -> how many went.
   * Atomic (a temp file, then a rename; 0600), sync, so no append interleaves. Throws when the file could not be
   * read (other than missing) or rewritten.
   */
  function rewriteJsonl(drop) {
    if (!dataDir) return 0;
    const file = path.join(dataDir, 'calls.jsonl');
    let textIn;
    try {
      textIn = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return 0;
      throw err;
    }
    const lines = textIn.split('\n').filter((l) => l.trim());
    const kept = lines.filter((line) => {
      try { return !drop(JSON.parse(line)); } catch { return true; }
    });
    if (kept.length === lines.length) return 0;
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmp, kept.length ? `${kept.join('\n')}\n` : '', { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, file);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* gone */ }
      throw err;
    }
    return lines.length - kept.length;
  }

  /**
   * The calls a delete takes: this one, or (`scope` "caller") every call from its number and the website calls of the lead with that number.
   * A hidden number has no phone: only its own call. May name a call twice.
   */
  function rowsToDelete(r, scope) {
    if (scope !== 'caller') return [r];
    let rows = [r];
    const phone = r.caller_e164 ?? (r.lead_id ? db.getLead(r.lead_id)?.phone_e164 : null) ?? null;
    const leadIds = new Set(r.lead_id ? [r.lead_id] : []);
    if (phone) {
      // Every stored spelling of the same number (lib/phone.mjs phoneForms: a landline is '0110000001' from a form
      // and '966110000001' from the phone line), and nothing wider.
      const forms = phoneForms(phone);
      for (const form of forms) {
        const lead = db.getLeadByPhone(form);
        if (lead) leadIds.add(lead.lead_id);
      }
      rows = q(`SELECT * FROM calls WHERE caller_e164 IN (${forms.map(() => '?').join(', ')})`).all(...forms);
    }
    for (const id of leadIds) rows.push(...q('SELECT * FROM calls WHERE lead_id = ?').all(id));
    if (!rows.some((x) => x.call_id === r.call_id)) rows.push(r);
    return rows;
  }

  /** How many calls "every call from this person" would delete, by the rule `remove` uses; 0 for a call that is not there. */
  function callerCount(callId) {
    const r = getRow(callId);
    return r ? new Set(rowsToDelete(r, 'caller').map((x) => x.call_id)).size : 0;
  }

  /**
   * The owner's delete (a deletion request): `scope` "call" takes this call; "caller" every call from its number and
   * the website calls of the lead with that number. Rows first (one transaction), then their files.
   * -> `{ ok, calls, recordings, left }` (left: recordings whose file could not be deleted now; nothing can open them,
   * and the daily upkeep tries again) or `{ ok: false, status, error }`.
   */
  function remove(callId, { scope = 'call' } = {}) {
    const r = getRow(callId);
    if (!r) return { ok: false, status: 404, error: 'not_found' };
    const files = [];
    const webIds = new Set();
    let n;
    try {
      n = db.transaction(() => {
        const rows = rowsToDelete(r, scope);
        const seen = new Set();
        const t = now();
        for (const x of rows) {
          if (seen.has(x.call_id)) continue;
          seen.add(x.call_id);
          if (x.audio_file) files.push(x.audio_file);
          if (x.kind === 'web') webIds.add(x.call_id);
        }
        // A website call's text is also a line of calls.jsonl (lib/webcall.mjs): it goes first (Codex r1 C4). A failed
        // rewrite throws, the rows stay, and the owner sees an error and can try again (review r2: Codex C3).
        if (webIds.size) scrubJsonl(webIds);
        for (const id of seen) {
          q('DELETE FROM calls WHERE call_id = ?').run(id);
          q('INSERT OR REPLACE INTO calls_deleted (call_id, ts) VALUES (?, ?)').run(id, t);
        }
        return seen.size;
      }, { immediate: true }); // the write lock before the calls.jsonl rewrite: no writer can fail a DELETE after it (Codex r3 C4)
    } catch (err) {
      log({ level: 'error', evt: 'calls.delete_failed', code: err?.code ?? 'error' });
      return { ok: false, status: 500, error: 'not_deleted' };
    }
    let gone = 0;
    let left = 0;
    for (const f of files) {
      const r = unlinkQuiet(f);
      if (r === true) gone += 1;
      else if (r === 'error') left += 1;          // a folder that cannot be read counts too (review r1: Codex C1)
    }
    log({ evt: 'calls.deleted', calls: n, recordings: gone, ...(left ? { left } : {}) });
    return { ok: true, calls: n, recordings: gone, left };
  }

  /**
   * The daily upkeep: recordings past their limit go (the row says "expired"), calls older than CALL_KEEP_MS go with
   * their files and their calls.jsonl lines (review r2 Claude C4), and files with no row (or a temp file) older than
   * an hour are swept. -> counts; `stuck` = files that could not be deleted (they are tried again the next day).
   * `horizonMs`: a recording whose limit falls within that time after `t` goes now, so with a daily run it is never
   * on disk past its limit. Only recording files; calls, transcripts and the sweep use `t` as before (default 0).
   */
  function retention(t = now(), { horizonMs = 0 } = {}) {
    const tAudio = t + horizonMs;
    const files = [];
    const out = db.transaction(() => {
      const old = q('SELECT call_id, audio_file FROM calls WHERE started < ?').all(t - CALL_KEEP_MS);
      for (const r of old) if (r.audio_file) files.push(r.audio_file);
      const rows = q('DELETE FROM calls WHERE started < ?').run(t - CALL_KEEP_MS).changes;
      const expired = q('SELECT call_id, audio_file FROM calls WHERE audio_file IS NOT NULL AND started < ?')
        .all(tAudio - AUDIO_KEEP_MS);
      for (const r of expired) {
        files.push(r.audio_file);
        q("UPDATE calls SET audio_file = NULL, audio_bytes = NULL, audio_sha256 = NULL, audio_at = NULL, audio_status = 'expired' WHERE call_id = ?").run(r.call_id);
      }
      // A recording that never came is not "on its way" past its limit either (review r1 Claude C2).
      q(`UPDATE calls SET audio_status = 'expired' WHERE kind = 'phone' AND audio_file IS NULL AND audio_status IN ('ok', 'pending')
          AND started < ?`).run(t - AUDIO_KEEP_MS);
      q('DELETE FROM calls_deleted WHERE ts < ?').run(t - AUDIO_KEEP_MS);
      return { rows, recordings: expired.length };
    });
    const failed = new Set();                        // counted once: the sweep below does not count them again
    for (const f of files) if (unlinkQuiet(f) === 'error') failed.add(f);
    let stuck = failed.size;
    // A calls.jsonl line's time is when the call ended (`ts`); a website line also has its seconds. The file only
    // grows at its end, so when its first line is inside the five years nothing is due, and the file is not read
    // whole (follow-up of review r1 Claude C3).
    let lines = 0;
    const lineStart = (o) => {
      const end = Date.parse(o?.ts);
      if (!Number.isFinite(end)) return null;
      const secs = Number(o?.seconds);
      return end - (Number.isFinite(secs) && secs > 0 ? secs * 1000 : 0);
    };
    try {
      const first = firstJsonlLine();
      const start = first.line ? lineStart(first.value) : null;
      if (first.none) lines = 0;                                        // no file, or no line
      else if (start !== null && start >= t - CALL_KEEP_MS) lines = 0;
      else lines = rewriteJsonl((o) => { const s0 = lineStart(o); return s0 !== null && s0 < t - CALL_KEEP_MS; });
    } catch (err) {
      log({ level: 'warn', evt: 'calls.jsonl_retention_failed', code: err?.code ?? 'error' });
    }
    let orphans = 0;
    if (audioDir) {
      let names = [];
      try {
        names = fs.readdirSync(audioDir);
      } catch (err) {
        if (err?.code !== 'ENOENT') {                // a folder we cannot read is not "nothing to sweep" (review r1: Codex C1)
          stuck += 1;
          log({ level: 'warn', evt: 'calls.sweep_failed', code: err?.code ?? 'error' });
        }
      }
      const known = new Set(q('SELECT audio_file FROM calls WHERE audio_file IS NOT NULL').all().map((r) => r.audio_file));
      for (const name of names) {
        if (known.has(name) || failed.has(name)) continue;
        const f = path.join(audioDir, name);
        try {
          const st = fs.lstatSync(f);
          if (!st.isFile() || t - st.mtimeMs < ORPHAN_AFTER_MS) continue;
          fs.unlinkSync(f);
          orphans += 1;
        } catch (err) {
          if (err?.code !== 'ENOENT') stuck += 1;   // counted (and logged by the upkeep), tried again tomorrow
        }
      }
    }
    return { ...out, lines, orphans, stuck };
  }

  return { upsertPhone, storeAudio, addWeb, list, count, search, get, forLead, audioFile, remove, callerCount, retention, audioDir };
}
