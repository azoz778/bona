/**
 * The phone line's upload (docs/superpowers/plans/2026-12-13-bona-calls-page.md §1), from the PC's call_upload.py:
 *   POST /v1/calls                    the bona-call-record/1 JSON (cap RECORD_MAX_BYTES)
 *        -> 200 { ok: true, audio: "wanted" | "stored" | "none" }
 *   PUT  /v1/calls/<call_id>/audio    MP3 bytes, Content-Type audio/mpeg (cap AUDIO_MAX_BYTES)
 *        -> 200 { ok: true, sha256, bytes }; 409 { error: "declined" } when the caller declined recording
 * Both signed (lib/calls.mjs verifyUpload): X-Bona-Timestamp and X-Bona-Signature over the exact body. Off (404, the
 * body unread) unless BONA_CALLS_UPLOAD_SECRET is set. A wrong signature is 401 and changes nothing. A body past its
 * cap is 413 and not read further. Logs: the call id and the outcome, never a number or what was said.
 */
import { AUDIO_MAX_BYTES, RECORD_MAX_BYTES, SIGNATURE_WINDOW_S, verifyUpload } from './calls.mjs';

const AUDIO_PATH = /^\/v1\/calls\/(bona-\d{8}-\d{6}-[0-9a-f]{6})\/audio$/;

/** The body as a Buffer, refused (code BODY_TOO_LARGE) once it passes `max`; reading stops there. */
export function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > max) {
      reject(Object.assign(new Error('body too large'), { code: 'BODY_TOO_LARGE' }));
      return;
    }
    let size = 0;
    const chunks = [];
    const onData = (chunk) => {
      size += chunk.length;
      if (size > max) {
        req.off('data', onData);
        req.pause();
        reject(Object.assign(new Error('body too large'), { code: 'BODY_TOO_LARGE' }));
        return;
      }
      chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * @param {{ calls: ReturnType<import('./calls.mjs').createCalls>, secret?: string|null, limiter?: { take: (k: string) => { ok: boolean } },
 *   now?: () => number, log?: Function, onNewCall?: ((call: object|null) => any)|null }} o
 *   `onNewCall` gets a call the first time its record comes in, never a resend (lib/call-leads.mjs)
 */
export function createCallUpload({ calls, secret = null, limiter = null, now = () => Date.now(), log = () => {}, onNewCall = null }) {
  const on = typeof secret === 'string' && secret.length >= 32;
  const owns = (p) => p === '/v1/calls' || p.startsWith('/v1/calls/');

  function send(res, status, payload, extra = {}) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', ...extra,
    });
    res.end(body);
  }

  async function handle({ req, res, p, ip }) {
    if (!on) return send(res, 404, { error: 'not_found' });
    const audioMatch = AUDIO_PATH.exec(p);
    const isRecord = p === '/v1/calls';
    if (!isRecord && !audioMatch) return send(res, 404, { error: 'not_found' });
    const method = isRecord ? 'POST' : 'PUT';
    if (req.method !== method) return send(res, 405, { error: 'method_not_allowed' }, { Allow: method });
    if (limiter && !limiter.take(`calls:${ip}`).ok) return send(res, 429, { error: 'rate_limited' }, { 'Retry-After': '30' });
    // Headers first (Codex r1 C8): no body is read for a request with no well-formed, fresh signature headers.
    const ts = req.headers['x-bona-timestamp'];
    if (typeof ts !== 'string' || !/^\d{9,11}$/.test(ts) || Math.abs(Number(ts) - now() / 1000) > SIGNATURE_WINDOW_S
        || !/^v1=[0-9a-f]{64}$/.test(String(req.headers['x-bona-signature'] ?? ''))) {
      log({ level: 'warn', evt: 'calls.upload_unauthorised', path: isRecord ? '/v1/calls' : '/v1/calls/:id/audio' });
      return send(res, 401, { error: 'unauthorised' }, { Connection: 'close' });
    }
    const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== (isRecord ? 'application/json' : 'audio/mpeg')) return send(res, 415, { error: 'unsupported_media_type' });
    let body;
    try {
      body = await readRaw(req, isRecord ? RECORD_MAX_BYTES : AUDIO_MAX_BYTES);
    } catch (err) {
      if (err?.code === 'BODY_TOO_LARGE') return send(res, 413, { error: 'too_large' }, { Connection: 'close' });
      throw err;
    }
    const ok = verifyUpload({
      secret, timestamp: req.headers['x-bona-timestamp'], signature: req.headers['x-bona-signature'],
      method, path: p, body, now: now(),
    });
    if (!ok) {
      log({ level: 'warn', evt: 'calls.upload_unauthorised', path: isRecord ? '/v1/calls' : '/v1/calls/:id/audio' });
      return send(res, 401, { error: 'unauthorised' });
    }
    if (isRecord) {
      let rec;
      try { rec = JSON.parse(body.toString('utf8')); } catch { return send(res, 400, { error: 'bad_json' }); }
      const out = calls.upsertPhone(rec);
      if (!out.ok) {
        log({ level: 'warn', evt: 'calls.record_refused', error: out.error });
        return send(res, out.status, { error: out.error });
      }
      if (out.created) onNewCall?.(calls.get(rec.call_id));
      return send(res, 200, { ok: true, audio: out.audio });
    }
    const out = calls.storeAudio(audioMatch[1], body);
    if (!out.ok) {
      log({ level: 'warn', evt: 'calls.audio_refused', callId: audioMatch[1], error: out.error });
      return send(res, out.status, { error: out.error });
    }
    return send(res, 200, { ok: true, sha256: out.sha256, bytes: out.bytes });
  }

  return { owns, handle, on };
}
