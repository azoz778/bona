/**
 * The PC mirror's two routes (Phase 2 step 1, docs/superpowers/specs/2026-12-11-bona-controls-design.md):
 *   GET  /v1/switches          -> 200 { ok, revision, switches: { <the eleven PC keys>: value } }
 *   POST /v1/switches/applied  { revision, applied: { key: value }, local_off: [key] } -> 200 { ok: true }
 * The mirror on the owner's PC reads the switches here and reports what it wrote and which local stop files it saw.
 * Off (404, nothing read) unless BONA_SWITCHES_TOKEN is set and at least 32 characters. Authorised by
 * `Authorization: Bearer <token>`, checked before any body is read; per address 60 requests a minute and 10 failed
 * tokens a minute (then 429, whatever the token). No CORS headers, preflight included; every answer is no-store.
 * The body is at most 2 KB; a report with anything unknown or malformed is 400 and stores nothing (team.savePcReport).
 * Logs: counts and the outcome, never the token, a key or a value.
 */
import { extractToken, tokenMatches } from './tools.mjs';
import { readRaw } from './calls-upload.mjs';

export const REPORT_MAX_BYTES = 2048;
export const MIN_TOKEN_LENGTH = 32;

/**
 * @param {{ team: ReturnType<import('./team.mjs').createTeam>, token?: string|null,
 *   limiter?: { take: (k: string) => { ok: boolean, retryAfterS?: number } },
 *   authLimiter?: { take: Function, peek: Function }, log?: Function }} o
 */
export function createSwitches({ team, token = null, limiter = null, authLimiter = null, log = () => {} }) {
  const on = typeof token === 'string' && token.length >= MIN_TOKEN_LENGTH;
  const owns = (p) => p === '/v1/switches' || p === '/v1/switches/applied';

  function send(res, status, payload, extra = {}) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', ...extra,
    });
    res.end(body);
  }
  const limited = (res, gate) => send(res, 429, { error: 'rate_limited' }, { 'Retry-After': String(gate.retryAfterS ?? 30) });

  async function handle({ req, res, p, ip }) {
    if (!on || !owns(p)) return send(res, 404, { error: 'not_found' });
    if (limiter) {
      const gate = limiter.take(`switches:${ip}`);
      if (!gate.ok) return limited(res, gate);
    }
    // The token first, before the method and before any body: a stranger gets nothing buffered, parsed or told.
    // Only the Bearer header counts (no X-Bona-Token, no query).
    if (authLimiter) {
      const peek = authLimiter.peek(`switchauth:${ip}`);
      if (!peek.ok) return limited(res, peek);
    }
    const provided = extractToken({ headers: { authorization: req.headers.authorization } });
    if (!tokenMatches(provided, token)) {
      const miss = authLimiter ? authLimiter.take(`switchauth:${ip}`) : { ok: true };
      log({ level: 'warn', evt: 'switches.unauthorised', blocked: !miss.ok });
      if (!miss.ok) return limited(res, miss);
      return send(res, 401, { error: 'unauthorised' }, { Connection: 'close' });
    }
    const isGet = p === '/v1/switches';
    const method = isGet ? 'GET' : 'POST';
    if (req.method !== method) return send(res, 405, { error: 'method_not_allowed' }, { Allow: method });
    if (isGet) {
      const { revision, switches } = team.pcSwitches();
      return send(res, 200, { ok: true, revision, switches });
    }
    const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return send(res, 415, { error: 'unsupported_media_type' }, { Connection: 'close' });
    let body;
    try {
      body = await readRaw(req, REPORT_MAX_BYTES);
    } catch (err) {
      if (err?.code === 'BODY_TOO_LARGE') return send(res, 413, { error: 'too_large' }, { Connection: 'close' });
      throw err;
    }
    let report;
    try { report = JSON.parse(body.toString('utf8')); } catch { return send(res, 400, { error: 'bad_json' }); }
    try {
      team.savePcReport(report);
    } catch (err) {
      if (err?.code !== 'bad_report' && err?.code !== 'bad_setting_value') throw err;
      log({ level: 'warn', evt: 'switches.report_refused' });
      return send(res, 400, { error: 'bad_report' });
    }
    log({ level: 'info', evt: 'switches.report', applied: Object.keys(report.applied).length, localOff: report.local_off.length });
    return send(res, 200, { ok: true });
  }

  return { owns, handle, on };
}
