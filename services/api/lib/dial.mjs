/**
 * Outgoing calls from Bona's SIM (2026-12-18 Call button design, docs/superpowers/specs/2026-12-18-bona-call-button-
 * design.md, sections 3 D3 and 4.1): which numbers may be called, and the 2-minute signed dial ticket that Bona's
 * phone page (call.bona-real-estate.com, served from the owner's PC) checks before the Fold dials.
 *
 * The ticket carries no secret and signs nobody in: the desk page needs its own sign-in too. It rides in the URL
 * fragment, so no server log and no Referer ever sees it. The number in it is always one the server looked up
 * itself (a lead's phone or a phone call's caller), never one from a request body.
 *
 * The PC side (repo bona-line, `bona_dial.verify`) checks the same string; both test against the fixture in
 * test/dial.test.mjs, so a change to the field order or the encoding breaks a test on each side.
 */
import crypto from 'node:crypto';

/** Stored digits (leads and calls keep E.164 without the "+"): Saudi mobiles and the 011-017 landlines only. */
export const DIAL_RE = /^966(5\d{8}|1[1-7]\d{7})$/;
/** The same rule on the "+" form the ticket carries (the desk and the phone check this one). */
export const DIAL_E164_RE = /^\+966(5\d{8}|1[1-7]\d{7})$/;
export const TICKET_LIFE_S = 120;
export const LABEL_MAX = 40;
export const KEY_MIN = 32;
/** Bona's phone page, served from the owner's PC (BONA_DESK_ORIGIN overrides it, config.mjs). */
export const DESK_ORIGIN_DEFAULT = 'https://call.bona-real-estate.com';

/** The API's limits (D6): per owner, and for the whole dashboard. In memory: a restart resets them (accepted). */
export const DIAL_LIMITS = Object.freeze({
  perUser: Object.freeze({ capacity: 3, perMs: 5 * 60_000 }),
  total: Object.freeze({ capacity: 20, perMs: 60 * 60_000 }),
});

/** A landline in the domestic form ('011'..'017' + 7 digits). lib/phone.mjs normalisePhone keeps such a number as typed
 * (it only adds 966 to mobiles), so a website enquiry can store it this way (review r1, Codex C3). */
const DOMESTIC_LANDLINE_RE = /^0(1[1-7]\d{7})$/;

/** Stored digits (e.g. '966500000001', or a domestic landline '0110000001') -> '+966500000001' / '+966110000001', or
 * null when Bona's line may not call it. Only the dial rule reads the domestic form; the stored value is not changed. */
export function dialNumber(digits) {
  if (typeof digits !== 'string') return null;
  const domestic = DOMESTIC_LANDLINE_RE.exec(digits);
  const full = domestic ? `966${domestic[1]}` : digits;
  return DIAL_RE.test(full) ? `+${full}` : null;
}

/** The last 4 digits, the only part of a number a log line or an audit row may carry. */
export function last4(number) {
  const d = String(number ?? '').replace(/\D+/g, '');
  return d.length >= 4 ? d.slice(-4) : '';
}

// C0 and C1 controls and DEL (\p{Cc}), the Arabic letter mark, LRM/RLM, the bidi embeddings and overrides
// (U+202A-202E) and the bidi isolates (U+2066-2069). Names come from WhatsApp: none of these may reach the page.
const LABEL_DROP = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/** A lead's name for the ticket: controls and bidi controls dropped, spaces collapsed, at most 40 code points. */
export function dialLabel(name) {
  const s = String(name ?? '').toWellFormed().replace(/\s+/gu, ' ').replace(LABEL_DROP, '').replace(/ {2,}/g, ' ').trim();
  return Array.from(s).slice(0, LABEL_MAX).join('').trim();
}

/** -> 'dial1.<body>.<sig>'. key: a string of 32+ chars; now: unix seconds. Throws on a bad number, key or nonce. */
export function mintDialTicket({ number, leadId = '', label = '', userId, key, now = Math.floor(Date.now() / 1000),
  nonce = crypto.randomBytes(16).toString('hex') } = {}) {
  if (typeof key !== 'string' || key.length < KEY_MIN) throw new TypeError('dial key missing or too short');
  if (typeof number !== 'string' || !DIAL_E164_RE.test(number)) throw new TypeError('number may not be dialled');
  if (typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce)) throw new TypeError('nonce must be 32 hex');
  if (userId == null || String(userId) === '') throw new TypeError('user id missing');
  if (!Number.isInteger(now)) throw new TypeError('now must be unix seconds');
  const payload = { v: 1, n: number, l: String(leadId ?? ''), nm: dialLabel(label), u: String(userId), e: now + TICKET_LIFE_S, j: nonce };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(`dial1\n${body}`).digest('base64url');
  return `dial1.${body}.${sig}`;
}

/** The desk page's address with the ticket in the fragment. */
export function dialUrl(origin, ticket) {
  return `${String(origin).replace(/\/+$/, '')}/#call=${ticket}`;
}
