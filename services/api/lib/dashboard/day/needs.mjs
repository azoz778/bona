/**
 * Who waits for us, in one order, for Today, the inbox and the "Next" button after a reply (spec 2026-12-24 §4):
 *   - a chat where the client wrote and nobody answered, or that the assistant handed to a person;
 *   - a lead without a chat that never had a first reply;
 *   - a missed call, until somebody spoke to the caller (a call that was answered, or a person's message in the chat).
 * A client with a visit within two hours is first; then the longest wait. Older than a week is only counted: an old lead must
 * not stand before a client of today. A missed call and nothing else steps back after a day, behind everybody who wrote or rang
 * since: nobody can put it away, so a few of them would push the clients of today off the list. One client is one line.
 */
export const SOON_MS = 2 * 3_600_000;
export const OLD_MS = 7 * 86_400_000;
export const CALL_FRONT_MS = 86_400_000;

/**
 * @param {object} o
 * @param {object[]} o.chats  the inbox rows this person may see (inbox.listInbox)
 * @param {(leadId: string) => number|null} o.firstUnanswered  when the first message nobody answered came, or null
 * @param {object[]} o.waiting  leads without a first reply this person may see (db.waitingLeads)
 * @param {object[]} o.missed  missed calls, any order
 * @param {object[]} o.later  phone calls of the same time (only the answered ones count)
 * @param {(call: object) => object|null} o.leadOfCall
 * @param {object[]} o.viewings  open viewings: `{ lead_id, due_ts }`
 * @returns {{ list: object[], older: number, late: object[] }} `late`: the ones only counted in `older`, the latest first; each `{ lead, call, since, ms, soon, missed, callOnly, chat, text, media }`; `chat`: there is a chat to open
 */
export function collectNeeds({ now, chats, firstUnanswered, waiting, missed, later, leadOfCall, viewings }) {
  const soon = new Map();
  for (const v of viewings) {
    if (!(v.due_ts >= now && v.due_ts - now <= SOON_MS)) continue;
    soon.set(v.lead_id, Math.min(soon.get(v.lead_id) ?? Infinity, v.due_ts));
  }
  const needs = new Map();
  const add = (key, need) => {
    const had = needs.get(key);
    needs.set(key, had ? { ...need, ...had, since: Math.min(had.since, need.since), missed: had.missed || need.missed, chat: had.chat || need.chat, call: had.call ?? need.call } : need);
  };
  const row = (lead, since, over = {}) => ({ lead, call: null, since, missed: false, callOnly: false, chat: false, text: null, media: null, ...over });

  const spoken = new Set();
  for (const c of chats) {
    if (c.last_direction) spoken.add(c.lead_id);
    const handed = Number(c.needs_human) === 1;
    if (c.last_direction !== 'in' && !handed) continue;
    const since = firstUnanswered(c.lead_id) ?? (handed ? c.last_msg_ts : null);
    if (since === null || since === undefined) continue;
    add(c.lead_id, row(c, Number(since), { chat: true, text: c.last_text ?? null, media: c.last_media ?? null }));
  }
  for (const l of waiting) if (!spoken.has(l.lead_id)) add(l.lead_id, row(l, Number(l.first_inbound_ts ?? l.created)));

  // 'answer failed': the line cut the caller off when it answered, so nobody spoke to them (lib/calls.mjs).
  const answered = (caller, since) => later.some((c) => c.caller_e164 === caller && c.started > since && !c.missed && c.seconds > 0 && c.end_reason !== 'answer failed');
  for (const c of missed) {
    if (now - c.started > OLD_MS || (c.caller_e164 && answered(c.caller_e164, c.started))) continue;
    const lead = leadOfCall(c);
    if (lead && Number(lead.last_human_out_ts) > c.started) continue;
    add(lead?.lead_id ?? `call:${c.caller_e164 ?? c.call_id}`, row(lead, c.started, { missed: true, callOnly: true, call: c }));
  }

  const all = [...needs.values()].map((n) => ({ ...n, ms: Math.max(0, now - n.since), soon: soon.get(n.lead?.lead_id) ?? null }));
  const rank = (n) => (n.soon !== null ? 0 : n.callOnly && n.ms > CALL_FRONT_MS ? 2 : 1);
  const list = all.filter((n) => n.soon !== null || n.ms <= OLD_MS).sort((a, b) => rank(a) - rank(b) || a.since - b.since);
  const late = all.filter((n) => !list.includes(n)).sort((x, y) => y.since - x.since);
  return { list, older: late.length, late };
}

/** The client the "Next" button opens after an answer to `leadId`: the first in the order who is somebody else, or null. */
export const nextNeed = (list, leadId) => list.find((n) => n.lead?.lead_id !== leadId) ?? null;
