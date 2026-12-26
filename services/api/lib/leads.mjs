/**
 * Leads.
 *
 * Two records for every enquiry: a row in `bona.db` (the working record — merged
 * by phone or WhatsApp jid, carrying the visitor's source, touchpoints and pipeline
 * stage) and a line in `${BONA_DATA}/leads.jsonl` (the append-only raw log, written
 * once per *new* lead and never rewritten — the thing that must survive a crash
 * mid-conversation).
 *
 * `createOrMergeLead()` is the one write path. The WhatsApp poller, the enquiry
 * form and Dana's `create_lead` tool all go through it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomId } from './store.mjs';
import { normalisePhone, phoneForms } from './phone.mjs';
import { sourceFromTouch } from './attribution.mjs';
import { newId } from './db.mjs';
import { JOIN_HISTORY_MS, OWNER_HISTORY_MS } from './inbox/store.mjs';

export const LEAD_FIELDS = ['name', 'phone', 'interest', 'budget', 'timeline', 'notes', 'language', 'district', 'listingId'];

export const CHANNELS = ['whatsapp', 'form', 'concierge_chat', 'concierge_voice', 'phone', 'manual'];
/**
 * How a lead was matched. `own_number` (PR-A1, DESIGN §3.1): a chat that joined because it wrote
 * to Bona's own number, under the own-number rule. `owner_test` (PR-A2, §3.2): the owner's own
 * chat, joined under his test switch. `reach` (Bona Reach, PR 2): an old TK lead Bona wrote first to, once ever
 * (lib/reach/send.mjs). JS-only vocabulary: there is no CHECK on the column.
 */
export const MATCH_METHODS = ['ref', 'phone', 'keyword', 'time_window', 'concierge', 'form', 'ad_meta', 'owner_outbound', 'owner_added', 'own_number', 'owner_test', 'reach'];
/**
 * Chats the owner started rather than the client: `owner_outbound` when the poller sees him
 * send a Bona link, brochure or listing number to a new number, `owner_added` when he adds a
 * number on the dashboard (2026-09-28 plan P2-5). No click is behind them, so the ad
 * platforms are never told; he has already written (or vouched), so nobody is waiting for a
 * first reply and the Hermes `bona-unanswered-leads` watchdog must not flag them. Vouching
 * is not answering, though: once an `owner_added` client writes in, the merge below opens
 * the reply clock again (an `owner_outbound` client is answering him, so it stays shut).
 * `owner_test` is the owner's own chat under his test switch: no ad conversion either, and
 * nobody waiting on a reply from him. `reach`: Bona wrote first, so nobody clicked an ad and
 * nobody is waiting on a reply (the client's reply is the assistant's to answer).
 */
export const OWNER_METHODS = new Set(['owner_outbound', 'owner_added', 'owner_test', 'reach']);

/** Where a lead came from when there is no session to say better. */
const DEFAULT_SOURCE = { whatsapp: 'whatsapp_organic', form: 'form', concierge_chat: 'concierge', concierge_voice: 'concierge', phone: 'phone', manual: 'manual' };
/** The touchpoint written when an existing lead is heard from again. */
const MERGE_EVENT = { whatsapp: 'inbound_message', form: 'form_submit', concierge_chat: 'concierge', concierge_voice: 'concierge', phone: 'phone_call', manual: 'manual' };
/** The raw log predates the channel vocabulary; its old names stay so the file reads as one. */
const RAW_LOG_CHANNEL = { concierge_chat: 'chat', concierge_voice: 'voice' };
/** What every destination is told about on a new lead. */
const LEAD_FANOUT = ['meta', 'ga4', 'snap', 'tiktok'];

/** Keep only known fields, trim, cap length — the values come from an LLM. */
export function normaliseLead(input = {}) {
  const out = {};
  for (const key of LEAD_FIELDS) {
    const v = input[key];
    if (v == null || v === '') continue;
    out[key] = String(v).replace(/\s+/g, ' ').trim().slice(0, 500);
  }
  if (out.language && !['ar', 'en'].includes(out.language.toLowerCase())) delete out.language;
  else if (out.language) out.language = out.language.toLowerCase();
  return out;
}

/** `LEAD-YYYYMMDD-<8 hex>` — the id format the raw log has always used. */
export function leadId(now = Date.now()) {
  return `LEAD-${new Date(now).toISOString().slice(0, 10).replace(/-/g, '')}-${randomId(4)}`;
}

/**
 * Append one enquiry to the raw log. `meta.id` / `meta.ts` let the store and the
 * log share one id and one time; without them both are minted here.
 */
export function appendLead(dataDir, lead, meta = {}) {
  const record = {
    id: meta.id ?? leadId(),
    ts: meta.ts ? new Date(meta.ts).toISOString() : new Date().toISOString(),
    source: meta.source ?? 'concierge',
    channel: meta.channel ?? 'chat',
    ...normaliseLead(lead),
    ...(meta.extra ?? {}),
  };
  const file = path.join(dataDir, 'leads.jsonl');
  // Enquiries are personal data: the directory is owner-only and so is every file in it.
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
  return record;
}

/** Append one line to another jsonl in the data dir (calls.jsonl, chats.jsonl…). */
export function appendJsonl(dataDir, name, record) {
  const file = path.join(dataDir, name);
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
  return file;
}

/* ------------------------------------------------------------------ */
/* The lead model                                                      */
/* ------------------------------------------------------------------ */

const oneLine = (v, max = 500) => {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};
/** Notes keep their line breaks — a form message is a paragraph, not a field. */
const multiLine = (v, max = 2000) => {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return s ? s.slice(0, max) : null;
};
const asLanguage = (v) => { const s = oneLine(v, 8)?.toLowerCase(); return s === 'ar' || s === 'en' ? s : null; };
const asListingId = (v) => { const s = oneLine(v, 16)?.toUpperCase(); return s && /^BONA-W?\d{3}$/.test(s) ? s : null; };
const asRef = (v) => { const s = oneLine(v, 8)?.toUpperCase(); return s && /^[A-HJ-NP-Z2-9]{5,6}$/.test(s) ? s : null; };

/**
 * Create a lead, or merge into the one that already has this phone (or, failing a
 * phone, this WhatsApp jid/lid).
 *
 * @param {ReturnType<import('./db.mjs').openDb>} db
 * @param {{ name?, phone?, waJid?, waLid?, interest?, budget?, timeline?, district?, listingId?, language?, notes?, snippet? }} input
 * @param {{ channel: 'whatsapp'|'form'|'concierge_chat'|'concierge_voice'|'phone'|'manual',
 *           matchMethod?: 'ref'|'phone'|'keyword'|'time_window'|'concierge'|'form'|'ad_meta'|'owner_outbound'|'owner_added'|'own_number'|'owner_test',
 *           sessionId?, anonId?, ref?, eventId?, adMeta?, now?: number,
 *           dataDir?: string, raw?: object, part?: (name: string, fn: () => any) => any, adRows?: boolean }} meta
 *   `dataDir` is where the raw log lives (defaults to the directory of the db file);
 *   `raw` holds extra fields for the raw-log line only (e.g. the Retell conversation id).
 *
 * The Bona inbox state is set here only where this call is certain (2026-09-28 plan P2-5):
 * a chat the owner started is `in`, and an owner-started merge lifts a missing or `unsure`
 * state to `in`; it never touches `out` — "not a client" is the owner's word. Joining sets
 * the chat's history floor (`history_from`): 24 h before his message for `owner_outbound`,
 * an automatic join like a client's; 30 days back for `owner_added`, which he vouched for. A web-form or
 * concierge lead gets no state, on create or on merge (owner rule D9, which supersedes
 * planning decision P2-6 since 2026-09-29): its phone number is whatever someone typed or
 * told Dana, never verified, so it cannot decide the WhatsApp chat under that number. When
 * that person writes on WhatsApp the poller judges the chat like any other, and with no
 * certain signal it lands on the owner's Unsure list. A WhatsApp message gets no state from
 * here either: the poller judges those (lib/inbox/eligibility.mjs).
 * @returns {{ lead: object, created: boolean }}
 */
export function createOrMergeLead(db, input = {}, meta = {}) {
  const now = meta.now ?? Date.now();
  const channel = CHANNELS.includes(meta.channel) ? meta.channel : 'manual';
  const matchMethod = MATCH_METHODS.includes(meta.matchMethod)
    ? meta.matchMethod
    : (channel === 'form' ? 'form' : channel.startsWith('concierge') ? 'concierge' : 'phone');
  const ownerStarted = OWNER_METHODS.has(matchMethod);
  const joined = ownerStarted
    ? { inbox_state: 'in', inbox_since: now, history_from: now - (matchMethod === 'owner_added' ? OWNER_HISTORY_MS : JOIN_HISTORY_MS) }
    : { inbox_state: null, inbox_since: null, history_from: null };

  const phone = normalisePhone(input.phone);
  const waJid = oneLine(input.waJid, 100);
  const waLid = oneLine(input.waLid, 100);
  const fields = {
    name: oneLine(input.name, 200), interest: oneLine(input.interest), budget: oneLine(input.budget, 200),
    timeline: oneLine(input.timeline, 200), district: oneLine(input.district, 200),
    language: asLanguage(input.language), listing_id: asListingId(input.listingId),
  };
  const notes = multiLine(input.notes);
  const snippet = oneLine(input.snippet, 200);

  // The visitor's session: by id when the caller has one, else by the Ref code.
  let session = meta.sessionId ? db.getSession(meta.sessionId) : null;
  if (!session && meta.ref) session = db.getSessionByRef(meta.ref);
  const src = session
    ? sourceFromTouch(session.last_touch)
    : { source: DEFAULT_SOURCE[channel], medium: '(none)', campaign: null, campaign_id: null, content: null, click_ids: null };
  const ref = asRef(meta.ref) ?? session?.ref ?? null;
  const sessionId = session?.session_id ?? null;
  const anonId = oneLine(meta.anonId, 32) ?? session?.anon_id ?? null;
  const touchMeta = { match_method: matchMethod, ref, session_id: sessionId, event_id: meta.eventId ?? null, ad_meta: meta.adMeta ?? null, snippet };

  // How the writes that only go with the lead are run: as they are, so one that throws takes the lead back with it and the
  // caller tries again (the poller does). The site's form hands in its own: there a lost lead costs more than a lost part.
  const part = typeof meta.part === 'function' ? meta.part : (_name, fn) => fn();

  return db.transaction(() => {
    // A landline stands in two forms: as somebody types it, and as the phone line writes it (lib/phone.mjs phoneForms). The
    // other form is asked last: a lead that has this very WhatsApp comes before it.
    const [stored, ...otherForms] = phoneForms(phone);
    let existing = stored ? db.getLeadByPhone(stored) : null;
    if (!existing && waJid) existing = db.getLeadByJid(waJid);
    if (!existing && waLid) existing = db.getLeadByJid(waLid);
    for (const form of otherForms) existing ??= db.getLeadByPhone(form);

    if (existing) {
      // A merge fills what is empty and appends notes; it never blanks a field.
      const patch = { updated: now };
      for (const k of Object.keys(fields)) if (fields[k] && !existing[k]) patch[k] = fields[k];
      if (phone && !existing.phone_e164) patch.phone_e164 = phone;
      if (waJid && !existing.wa_jid) patch.wa_jid = waJid;
      if (waLid && !existing.wa_lid) patch.wa_lid = waLid;
      if (notes) patch.notes = existing.notes ? (existing.notes.includes(notes) ? existing.notes : `${existing.notes}\n${notes}`) : notes;
      if (session && !existing.session_id) {
        Object.assign(patch, {
          session_id: sessionId, anon_id: existing.anon_id ?? anonId, ref: existing.ref ?? ref,
          first_touch: existing.first_touch ?? session.first_touch, last_touch: existing.last_touch ?? session.last_touch,
          consent_ads: existing.consent_ads || session.consent_ads || 0, consent_analytics: existing.consent_analytics || session.consent_analytics || 0,
        });
      } else if (session) {
        // The first touch is immutable. A later touch replaces campaign attribution
        // only when it carries deterministic external evidence; a direct return must
        // never erase the paid/organic campaign that originally identified the lead.
        // A populated listing remains because a session is campaign evidence, not
        // proof that a later page is the property's subject.
        const latest = sourceFromTouch(session.last_touch);
        const existingTs = Number(existing.last_touch?.ts ?? 0);
        const incomingTs = Number(session.last_touch?.ts ?? 0);
        const notOlder = !existing.last_touch || !Number.isFinite(existingTs) || !Number.isFinite(incomingTs) || incomingTs >= existingTs;
        const deterministic = notOlder && (latest.campaign_id || latest.click_ids
          || !['(direct)', 'direct', 'unknown', '(unknown)'].includes(String(latest.source ?? '').toLowerCase()));
        Object.assign(patch, {
          first_touch: existing.first_touch ?? session.first_touch,
          last_touch: deterministic ? (session.last_touch ?? existing.last_touch) : existing.last_touch,
          consent_ads: existing.consent_ads || session.consent_ads || 0,
          consent_analytics: existing.consent_analytics || session.consent_analytics || 0,
        });
        if (deterministic) Object.assign(patch, {
          source: latest.source, medium: latest.medium, campaign: latest.campaign,
          campaign_id: latest.campaign_id, content: latest.content, click_ids: latest.click_ids,
        });
      } else if (ref && !existing.ref) {
        patch.ref = ref;
      }
      // The owner writing to (or vouching for) a lead is not the client writing in: the
      // response clock starts only at the client's own first message. A message sent before
      // the owner added the chat, read late (the poller behind after an outage), is not one:
      // on time it would have been read while there was no lead to merge into, and the add
      // (which pulls those 30 days in) still answers it.
      const beforeAdd = existing.match_method === 'owner_added' && now < existing.created;
      if (channel === 'whatsapp' && !ownerStarted && !existing.first_inbound_ts && !beforeAdd) {
        patch.first_inbound_ts = now;
        // A number the owner only added was born "answered" so it would not wait in the
        // queue before anyone had written. Now the client has: whatever was said before,
        // this message is owed a reply, and the Hermes watchdog has to be able to see it.
        // `first_reply_ts` still equal to `created` is the stamp the add itself left (a
        // real reply only ever fills an empty one), so it is the add's to take back.
        if (existing.match_method === 'owner_added' && existing.first_reply_ts === existing.created) patch.first_reply_ts = null;
      }
      if (ownerStarted && (existing.inbox_state == null || existing.inbox_state === 'unsure')) Object.assign(patch, joined);
      db.updateLead(existing.lead_id, patch);
      part('touchpoint', () => db.addTouchpoint({
        lead_id: existing.lead_id, ts: now, channel, event_type: ownerStarted ? 'owner_contact' : MERGE_EVENT[channel],
        source: src.source, medium: src.medium, campaign: src.campaign, campaign_id: src.campaign_id,
        listing_id: fields.listing_id ?? existing.listing_id ?? null, meta: touchMeta,
      }));
      if (meta.eventId) part('event_lead', () => db.setEventLead(meta.eventId, existing.lead_id));
      return { lead: db.getLead(existing.lead_id), created: false };
    }

    const id = leadId(now);
    db.insertLead({
      lead_id: id, created: now, updated: now, phone_e164: phone, wa_jid: waJid, wa_lid: waLid,
      ...fields, language: fields.language ?? session?.locale ?? null,
      channel, source: src.source, medium: src.medium, campaign: src.campaign, campaign_id: src.campaign_id, content: src.content,
      click_ids: src.click_ids, ref, match_method: matchMethod, session_id: sessionId, anon_id: anonId,
      first_touch: session?.first_touch ?? null, last_touch: session?.last_touch ?? null, notes,
      stage: 'new', stage_ts: now, value_sar: null,
      first_inbound_ts: channel === 'whatsapp' && !ownerStarted ? now : null, first_reply_ts: ownerStarted ? now : null, legacy_id: null,
      consent_ads: session?.consent_ads ?? 0, consent_analytics: session?.consent_analytics ?? 0,
      ...joined,
    });
    part('stage', () => db.setStage(id, 'new', { actor: 'system', now }));
    part('touchpoint', () => db.addTouchpoint({
      lead_id: id, ts: now, channel, event_type: 'lead_created',
      source: src.source, medium: src.medium, campaign: src.campaign, campaign_id: src.campaign_id,
      listing_id: fields.listing_id, meta: touchMeta,
    }));

    // The server-side event every destination hears about. It carries the session's
    // client context so the Conversions APIs can match the person to the click.
    const event = {
      event_id: newId('ev'), ts: now, name: 'lead_created', anon_id: anonId, session_id: sessionId, lead_id: id,
      listing_id: fields.listing_id, path: null, props: { channel, match_method: matchMethod, source: src.source, medium: src.medium, _consent_analytics: meta.consent ? meta.consent.analytics === true : session?.consent_analytics === 1, _consent_ads: meta.consent ? meta.consent.ads === true : session?.consent_ads === 1 },
      src_first: session?.first_touch ?? null, src_last: session?.last_touch ?? null,
      ip: session?.ip ?? null, ua: session?.ua ?? null, country: session?.country ?? null,
    };
    part('event', () => db.insertEvent(event));
    if (meta.eventId) part('event_lead', () => db.setEventLead(meta.eventId, id));

    // Which id the ad platforms hear this under decides whether they count one lead or two.
    // Meta and Snap de-duplicate on `event_id`, and when the lead came from the site's own
    // form the browser has ALREADY fired Lead under the enquiry's id — so the Conversions
    // API call has to carry that same id, not a fresh one, or Events Manager shows the same
    // person twice: once from the pixel, once from the server. A lead that reached us with
    // no browser event behind it (the WhatsApp poller, a concierge conversation) has no
    // pixel to agree with, so it goes out under this record's own id.
    // An owner-started chat is not an ad conversion at all: nobody clicked anything, and
    // reporting it would credit a campaign that never reached this person. Its event row
    // above stays — it is the lead's own history — only the ad queue is skipped.
    const browserEvent = meta.eventId ? db.getEvent(meta.eventId) : null;
    // `adRows: false`: the form's own event could not be written, so the id the pixel used is not here to report under.
    if (!ownerStarted && meta.adRows !== false) part('fanout', () => db.enqueueFanout(browserEvent ? meta.eventId : event.event_id, LEAD_FANOUT, { now }));

    const dataDir = meta.dataDir ?? db.dataDir;
    if (dataDir) {
      part('raw_log', () => appendLead(dataDir, input, {
        id, ts: now, channel: RAW_LOG_CHANNEL[channel] ?? channel,
        source: channel.startsWith('concierge') ? 'concierge' : src.source,
        extra: { ...(meta.raw ?? {}), session_id: sessionId, ref, match_method: matchMethod },
      }));
    }
    return { lead: db.getLead(id), created: true };
  });
}

/**
 * Human-readable WhatsApp note for the owner. Takes a store row (`phone_e164`,
 * `listing_id`, `created`) or a raw-log record (`phone`, `listingId`, `ts`).
 */
export function leadNote(lead, { siteUrl = 'https://bona.azoz.uk' } = {}) {
  const phone = lead.phone ?? (lead.phone_e164 ? `+${lead.phone_e164}` : null);
  const listing = lead.listingId ?? lead.listing_id ?? null;
  const ts = lead.ts ?? (lead.created ? new Date(lead.created).toISOString() : new Date().toISOString());
  const lines = ['*Bona — new enquiry*'];
  if (lead.name) lines.push(`Name: ${lead.name}`);
  if (phone) lines.push(`Phone: ${phone}`);
  if (lead.interest) lines.push(`Interest: ${lead.interest}`);
  if (lead.district) lines.push(`Area: ${lead.district}`);
  if (lead.budget) lines.push(`Budget: ${lead.budget}`);
  if (lead.timeline) lines.push(`Timeline: ${lead.timeline}`);
  if (listing) lines.push(`Property: ${listing}`);
  if (lead.notes) lines.push(`Notes: ${lead.notes}`);
  if (lead.source) {
    const parts = [`${lead.source}${lead.medium ? ` / ${lead.medium}` : ''}`, lead.campaign, lead.ref ? `Ref ${lead.ref}` : null, listing].filter(Boolean);
    lines.push(`Source: ${parts.join(' · ')}`);
  }
  if (lead.match_method === 'time_window') lines.push('Match: inferred (time window)');
  lines.push(`Channel: ${lead.channel ?? 'chat'} · ${ts}`);
  lines.push(siteUrl);
  return lines.join('\n');
}
