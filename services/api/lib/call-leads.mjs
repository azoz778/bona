/**
 * An unknown caller who left details becomes a lead, as at TK (26 Dec 2026). Off unless BONA_CALL_LEADS=1.
 *
 * The lead waits on the dashboard as any other does. Nothing here writes to or calls anybody: no owner note (the phone line
 * tells him of a call itself), no hand-over task, no ad report (a call has no click and no consent behind it), and no state
 * for the WhatsApp chat of that number (owner rule D9). A client Bona has already is not touched.
 *
 * Never a lead: a call Bona placed, a missed call, a hidden number, a caller who declined recording, a number of the team or
 * of Bona itself, and anybody who is not to be contacted: the never list, a Reach contact who said no, the owner's "Not a client".
 */
import { createOrMergeLead } from './leads.mjs';
import { phoneForms } from './phone.mjs';

const LANGUAGE = { Arabic: 'ar', English: 'en' };

/**
 * @param {{ db: ReturnType<import('./db.mjs').openDb>, team: object, inbox: object, ownNumbers?: Set<string>, now?: () => number, log?: Function }} o
 * @returns {(call: object|null) => string|null} a call as `calls.get` gives it -> the new lead's id, or null
 */
export function createCallLeads({ db, team, inbox, ownNumbers = new Set(), now = () => Date.now(), log = () => {} }) {
  const said = (d) => Boolean(d.name || d.need || d.property_type || d.area || d.budget || d.listing_ids?.length);
  const refused = (phone) => Boolean(db.db.prepare("SELECT 1 FROM reach_contacts WHERE phone_e164 = ? AND status IN ('opted_out','declined')").get(phone));
  /** Somebody Bona has already, or must not take as a client. */
  const known = (phone) => Boolean(ownNumbers.has(phone) || team.isExcludedPhone(phone) || team.getUserByPhone(phone) || refused(phone)
    || db.getLeadByPhone(phone) || db.getLeadByJid(`${phone}@s.whatsapp.net`) || inbox.dismissedCandidateFor({ phone, jid: `${phone}@s.whatsapp.net` }));

  function save(call) {
    const d = call.details;
    const t = now();
    const { lead } = createOrMergeLead(db, {
      name: d.name, phone: call.caller_e164, interest: [d.need, d.property_type].filter(Boolean).join(', '), budget: d.budget, timeline: d.timing, district: d.area,
      listingId: d.listing_ids?.[0], language: LANGUAGE[call.language], notes: [d.notes, d.viewing_times && `Viewing times: ${d.viewing_times}`].filter(Boolean).join('\n'),
    }, { channel: 'phone', now: t, adRows: false, raw: { call_id: call.call_id } });
    // A person at Bona was on the call: this client is not waiting for a first reply.
    if (d.staff) db.updateLead(lead.lead_id, { first_reply_ts: t });
    log({ evt: 'calls.lead_saved', callId: call.call_id, id: lead.lead_id });
    return lead.lead_id;
  }

  return (call) => {
    if (call?.kind !== 'phone' || call.direction !== 'inbound' || call.missed || !call.caller_e164) return null;
    if (call.audio_status === 'declined' || !said(call.details ?? {})) return null;
    try {
      return phoneForms(call.caller_e164).some(known) ? null : save(call);
    } catch (err) {
      // The call itself is saved: a lead that could not be made never costs the record.
      log({ level: 'error', evt: 'calls.lead_failed', callId: call.call_id, code: err?.code ?? 'error' });
      return null;
    }
  };
}
