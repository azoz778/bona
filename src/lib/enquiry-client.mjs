/** Acknowledged form capture. Only the private enquiry API sees the entered fields.
 * Keep retries in this tab under the same event id; never persist a personal draft. */
/** How long the browser waits for the form's acknowledgement (the server's waits must fit inside it). */
export const ENQUIRY_TIMEOUT_MS = 8000;
/** The invisible marks of a number pasted from WhatsApp or an Arabic contact card: the direction marks (ALM, LRM, RLM, the
 * embeddings, overrides and isolates) and the zero-width characters. They are not white space, so the phone check refused
 * a number that looks right. The API strips the same set (PHONE_INVISIBLE_RE in services/api/lib/enquiry.mjs). */
export const PHONE_INVISIBLE_RE = /[\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
/** The phone field as the form reads it. `text` (posted to the API): without those marks, trimmed, Arabic-Indic (٠-٩) and
 * Persian (۰-۹) digits as 0-9, so AR keyboards validate. `digits` (what the phone check reads): `text` without spaces,
 * dashes, brackets and dots. */
export function enquiryPhone(value) {
  const text = String(value ?? '').replace(PHONE_INVISIBLE_RE, '').trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6F0));
  return { text, digits: text.replace(/[\s\-().]/g, '') };
}
/** The phone field as the form's WhatsApp text writes it. In an Arabic line the spaces of "+966 50 000 0000" take the
 * line's direction and WhatsApp shows the groups in reverse order; so there it is one piece, inside a left-to-right
 * isolate (LRI … PDI). English: as typed. */
export function whatsappPhone(value, arabic) {
  const { text, digits } = enquiryPhone(value);
  return arabic ? `\u2066${digits}\u2069` : text;
}
export function createEnquirySubmitter({ api, fetchImpl = globalThis.fetch, eventId, timeoutMs = ENQUIRY_TIMEOUT_MS }) {
  let attempt = null;
  let pending = null;
  return async function submit(fields, context = {}) {
    const fingerprint = JSON.stringify(fields);
    if (pending) return { ok: false, reason: 'busy' };
    if (!attempt || attempt.fingerprint !== fingerprint) {
      attempt = { fingerprint, id: eventId(), accepted: null };
    }
    if (attempt.accepted) return { ...attempt.accepted, duplicate: true };
    const current = attempt;
    if (!api) return { ok: false, reason: 'unavailable', eventId: current.id };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    pending = current;
    try {
      const res = await fetchImpl(api.replace(/\/+$/, '') + '/v1/enquiry', {
        method: 'POST', keepalive: true, credentials: 'omit', signal: controller.signal,
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify({ ...fields, ...context, event_id: current.id }),
      });
      if (!res.ok) return { ok: false, reason: res.status === 429 ? 'rate_limited' : 'unconfirmed', eventId: current.id };
      const body = await res.json();
      if (typeof body?.lead_id !== 'string' || !/^LEAD-\d{8}-[a-f0-9]{8}$/.test(body.lead_id)) {
        return { ok: false, reason: 'unconfirmed', eventId: current.id };
      }
      current.accepted = { ok: true, leadId: body.lead_id, eventId: current.id };
      return current.accepted;
    } catch {
      return { ok: false, reason: controller.signal.aborted ? 'timeout' : 'unconfirmed', eventId: current.id };
    } finally { clearTimeout(timer); pending = null; }
  };
}
