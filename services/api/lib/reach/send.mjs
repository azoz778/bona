/**
 * Bona Reach (owner order 2026-12-11), PR 2: the send side of lib/reach/index.mjs. Each piece runs inside the planner's
 * serialized tick, so a release, a send and a reconcile never overlap within the process.
 *
 * The owner's rules, all held here or in the sender:
 *   - ONE message per person, ever, never a reminder: a reach row at `sending` or later is never sent again (and the
 *     db trigger keeps it from going back to planned); the sender (lib/wa-send.mjs) sends a reach row only when
 *     `vouch` says yes for that exact row, and a row is decided once.
 *   - At most `perDay` (10) a day, counted from the store (every row with a send id planned for the day).
 *   - Saturday to Thursday, 10:30-19:30 Riyadh (the dispatch starts before 19:30); the first send of a day not
 *     before its release (2 h after WhatsApp took the owner's note, and only once a good poll that started after it
 *     has read any veto), each later one at least 25 min plus a 0-15 min jitter after the previous one's dispatch. The
 *     jitter is a hash of the previous send id, so a restart waits exactly as long as the process before it would
 *     have; the previous dispatch is read from the store (`due_ts`). Each send needs a good poll in the last 3 min,
 *     and room in the sender's shared day (openers leave max(20, 25%) of its cap to client replies); short of either
 *     it waits, never pauses. A full sender minute at the send itself (refused before any call) waits too: the try is
 *     undone and the person stays planned (`unsend`).
 *   - The kill switch (`pause`): a send that was not accepted (refused, failed or unsure), Bona's own number wrong or
 *     the WhatsApp link down when a send is due, the assistant off (or its breaker open, or no brain, or Sending off),
 *     a person asking not to be written to (`opted_out`), or two declines in one day since the last resume. Pausing
 *     sets `reach_enabled` to '0' by 'system' (in the same transaction as the row that caused it) and then queues one
 *     owner alert (`reach_paused`, the why and
 *     `#dana reach on`). Only reach pauses: the assistant and every other send carry on. An own number not proven
 *     YET (the identity probe has not answered since a restart) only waits: a restart must not pause the campaign.
 *
 * A send, in order: the gates above and the person (a number Bona knows by now, the never list, the owner's and the
 * instance's own numbers, a test-mode list); "typing…" (not awaited) and a short wait; then ONE transaction that asks
 * every gate and the person again at its own clock and only then writes the lead (lib/leads.mjs createOrMergeLead,
 * match method `reach`: in the inbox, inbox_via 'reach', no ad conversion, no name or budget), the outbox row (kind
 * dana, origin reach, no covers_ts) and the reach row (`sending`, its send id, the lead, the form, the dispatch time);
 * then the one sender at once. Accepted: the row is `sent`, the message stored as the assistant's and the lead
 * `dana_introduced` (the opener said who she is).
 *
 * `reconcile` (every tick) settles what a send left: a `sending` row by its outbox row (a restart mid-send leaves it
 * unsure, which pauses), an unsure one that WhatsApp's copy later proved, a failed or unsure row newer than the last
 * resume with reach still on (it pauses), and a chat that ended, read from the chat itself: the client's opt-out
 * (lib/reach/opt-out.mjs, or the stop or deletion words) is `opted_out` (the ban-like signal: it pauses at once); her
 * stop on a "no" (lib/dana-wa.mjs writes it at the stop) is `declined`. A team member taking the chat over (dana_off,
 * no stop) is no decline. Bona's never list is never written to from here.
 *
 * Nothing here logs a number, a name, a need or a text: event names, reasons and counts only.
 */
import { createHash, randomBytes } from 'node:crypto';
import { appendJsonl, createOrMergeLead } from '../leads.mjs';
import { canonicalDistrict, DISTRICT_ALIASES, fold } from './districts.mjs';
import { openerFor, variantFor } from './messages.mjs';
import { reachOptOut } from './opt-out.mjs';

export const SEND_START_MINUTE = 10 * 60 + 30;
export const SEND_END_MINUTE = 19 * 60 + 30;
export const GAP_MS = 25 * 60_000;
export const JITTER_MS = 15 * 60_000;
export const RELEASE_AFTER_MS = 2 * 3_600_000;
/** Declines in one day (since the last resume) that pause reach: one is a client saying no; two is a pattern. */
export const DECLINES_TO_PAUSE = 2;
/** Why reach paused itself: owner-notes words each (`reach_paused`). */
export const PAUSE_REASONS = Object.freeze([
  'not_accepted', 'uncertain', 'refused', 'own_number', 'assistant_off', 'breaker', 'brain', 'sending_off', 'opted_out', 'declined', 'opener', 'error',
]);
/** A send needs a good WhatsApp poll that started this recently (the poller polls every 20 s): an owner's veto is read first. */
export const POLL_FRESH_MS = 3 * 60_000;
/** The share of the sender's day cap openers leave to client replies: max(20, 25%) (Codex r1 P1). */
export const senderHeadroom = (cap) => Math.max(20, Math.ceil(Number(cap) * 0.25));
/** How far back a chat's newest client message keeps it in reconcile's stop scan. */
const CHAT_SCAN_MS = 14 * 86_400_000;
const TYPING_MIN_MS = 3_000;
const TYPING_MAX_MS = 9_000;
const FRIDAY = 5;
/** Every status a reach row reaches once its send began: each counts against the day's ten. */
const STARTED = ['sending', 'sent', 'failed', 'uncertain', 'declined', 'opted_out'];
const INTENT_WORD = Object.freeze({ buy: 'Buy', invest: 'Invest', rent: 'Rent', sell: 'Sell or let' });
const KIND_WORDS = new Set(['house', 'apartment', 'land', 'building']);
const KNOWN = Symbol('known');

/** 0 to JITTER_MS - 1, the same for the same seed in every process. */
export function jitterOf(seed) {
  const h = createHash('sha256').update(String(seed)).digest();
  return Math.floor((h.readUInt32BE(0) / 2 ** 32) * JITTER_MS);
}
/** How long "typing…" shows before the opener: longer for a longer text, 3-9 s. */
export const typingMs = (text) => Math.max(TYPING_MIN_MS, Math.min(TYPING_MAX_MS, 2_500 + 35 * String(text ?? '').length));
const newSendId = () => `SND-reach-${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`;

/** The CRM interest line, built in code from the need's closed vocabulary (never the model's words). */
export function interestOf(intent, need) {
  const word = INTENT_WORD[intent];
  if (!word) return null;
  const kinds = (Array.isArray(need?.kinds) ? need.kinds : []).filter((k) => KIND_WORDS.has(k));
  return kinds.length ? `${word}: ${[...new Set(kinds)].join(', ')}` : word;
}
/** A known district's folded key → its Arabic name as the alias table writes it. */
const DISTRICT_NAMES = new Map(Object.keys(DISTRICT_ALIASES).map((name) => [fold(name), name]));
/** The first district of the need Bona knows by name (its Arabic name), else null: no free text reaches the CRM. */
export function districtOf(need) {
  for (const d of Array.isArray(need?.districts) ? need.districts : []) {
    const name = DISTRICT_NAMES.get(canonicalDistrict(d));
    if (name) return name;
  }
  return null;
}
const parse = (s) => { try { return JSON.parse(s ?? 'null'); } catch { return null; } };

/**
 * The reach rows of a span of Riyadh days (inclusive), for the daily summary: sent (went, or may have: sent, unsure,
 * declined, opted out), replied (the client wrote back), interested (replied, not declined), declined (declined or
 * opted out), handed over (a hand-over other than an opt-out, a deletion or a polite no, a privacy one included, or a
 * team member took the chat over).
 */
export function reachReport(db, { fromDay, toDay }) {
  const rows = db.db.prepare(`SELECT rc.status, rc.lead_id,
      EXISTS (SELECT 1 FROM wa_messages m WHERE m.lead_id = rc.lead_id AND m.direction = 'in') AS replied,
      (EXISTS (SELECT 1 FROM lead_tasks k WHERE k.lead_id = rc.lead_id AND k.kind = 'handoff'
               AND COALESCE(k.reason, '') NOT IN ('stop','deletion','declined'))
       OR EXISTS (SELECT 1 FROM leads l WHERE l.lead_id = rc.lead_id AND l.dana_off = 1)) AS handed
    FROM reach_contacts rc
    WHERE rc.plan_day >= ? AND rc.plan_day <= ? AND rc.send_id IS NOT NULL AND rc.status IN ('sent','uncertain','declined','opted_out')`)
    .all(String(fromDay), String(toDay));
  const declined = (r) => r.status === 'declined' || r.status === 'opted_out';
  return {
    sent: rows.length,
    replied: rows.filter((r) => r.replied === 1).length,
    interested: rows.filter((r) => r.replied === 1 && !declined(r)).length,
    declined: rows.filter(declined).length,
    handedOver: rows.filter((r) => r.handed === 1 && !declined(r)).length,
  };
}

/**
 * @param {object} c  the planner's context: db, settings, sender, inbox, health, brain, poll, clock, say, useNotes, sleep,
 *   perDay, off, today, minuteOf, weekday, dayRow, enabled, knownPhone, knownLidOther, excludedPhone, testPhones (Set|null),
 *   ownerDigits, selfDigits
 */
export function createSendSide(c) {
  const sql = (q) => c.db.db.prepare(q);
  const dayStart = (day) => Date.parse(`${day}T00:00:00.000Z`) - c.off;
  const ownerAsClient = () => { try { return c.settings?.isOn?.('owner_as_client') === true; } catch { return false; } };
  const ownNumber = () => { try { return c.health?.ownNumber?.() ?? 'wait'; } catch { return 'wait'; } };
  const brainConfigured = () => { try { return c.brain?.configured === true; } catch { return false; } };
  /** When the WhatsApp poller's last good poll STARTED (ms), or null: no good poll, no answer, or no poller. */
  const lastPoll = () => { try { const v = c.poll?.lastOk?.(); return Number.isFinite(v) ? Number(v) : null; } catch { return null; } };
  const waitingSaid = new Map();

  /** The pause's write alone, for the caller's own transaction: true when it switched reach off (only once). */
  function pauseWrite() {
    if (!c.enabled()) return false;
    c.settings.setSetting('reach_enabled', '0', { by: 'system' });
    return true;
  }
  /** After the commit: the journal line and the one owner alert. A lost alert never undoes the pause. */
  function announce(why) {
    c.say({ level: 'error', evt: 'reach.paused', why });
    try { c.useNotes()?.alert?.('reach_paused', { why }); } catch { /* the journal has it */ }
  }
  /** Reach stops itself; the owner resumes with `#dana reach on`. Only once: a switch already off is left alone. */
  function pause(why) {
    const did = c.db.transaction(() => pauseWrite(), { immediate: true });
    if (did) announce(why);
    return did;
  }
  /** A wait is no failure: said once a Riyadh day for each kind. */
  function waiting(evt, day) {
    if (waitingSaid.get(evt) === day) return;
    waitingSaid.set(evt, day);
    c.say({ level: 'warn', evt });
  }

  /**
   * A real list becomes `released` 2 h after its note went (noted_ts), and only once a good WhatsApp poll that started
   * after the note was accepted has finished: an owner's veto sent meanwhile has then been read (Codex r1 P0). A dry,
   * vetoed or cancelled day never does.
   */
  function release(t) {
    const polled = lastPoll();
    if (polled === null) return;
    sql(`UPDATE reach_days SET status = 'released', release_ts = noted_ts + ?, updated = ?
         WHERE day = ? AND status = 'noted' AND dry = 0 AND noted_ts IS NOT NULL AND noted_ts + ? <= ? AND noted_ts < ?`)
      .run(RELEASE_AFTER_MS, t, c.today(t), RELEASE_AFTER_MS, t, polled);
  }

  /** Why a person may not be written to now, or null. The test list and the own numbers first: they never are. */
  function personBlock(p, lid) {
    if (c.testPhones && !c.testPhones.has(p)) return 'test_mode';
    if (p === c.selfDigits) return 'own';
    if (p === c.ownerDigits && !(c.testPhones && ownerAsClient())) return 'own';
    if (c.excludedPhone(p)) return 'excluded';
    if (c.knownPhone(p)) return 'known';
    if (lid && c.knownLidOther(lid, p)) return 'known_lid';
    return null;
  }

  /** Why reach cannot send now, as a pause reason, or null. Read when a send is due, never before. */
  function assistantBlock() {
    const row = sql("SELECT value, updated_by FROM settings WHERE key = 'dana_enabled'").get();
    if (row?.value !== '1') return row?.value === '0' && row?.updated_by === 'system' ? 'breaker' : 'assistant_off';
    if (!brainConfigured()) return 'brain';
    if (!c.settings.sendingEnabled()) return 'sending_off';
    return null;
  }

  const startedToday = (day) => sql('SELECT COUNT(*) AS n FROM reach_contacts WHERE plan_day = ? AND send_id IS NOT NULL').get(day).n;

  /**
   * When the next send may go: the day's release (not before 10:30), then the gap after the last reach send, measured
   * from its stored dispatch time (`due_ts`, written in the same transaction that let it go), so a restart waits as long.
   */
  function dueAt(day, d) {
    const first = Math.max(dayStart(day) + SEND_START_MINUTE * 60_000, Number(d.release_ts) || 0);
    const last = sql('SELECT send_id, due_ts FROM reach_contacts WHERE send_id IS NOT NULL AND due_ts IS NOT NULL ORDER BY due_ts DESC LIMIT 1').get();
    return last ? Math.max(first, last.due_ts + GAP_MS + jitterOf(last.send_id)) : first;
  }

  /**
   * Room in the sender's shared day for an opener: after it, the full client reserve must still be free (sent + 1 <=
   * cap - headroom; Codex r1 P1, r2 P1). Unknown = no room.
   */
  function senderRoom() {
    try {
      const b = c.sender?.dayBudget?.();
      const sent = Number(b?.sent);
      const cap = Number(b?.cap);
      if (!Number.isFinite(sent) || !Number.isFinite(cap) || cap <= 0) return false;
      return sent + 1 <= cap - senderHeadroom(cap);
    } catch {
      return false;
    }
  }

  /**
   * Whether the poller has read WhatsApp late enough: a completed good poll that STARTED at or after the day's veto
   * deadline (its release, noted_ts + 2 h), so a veto sent even a second before the deadline has been read (Codex r2 P0),
   * and in the last POLL_FRESH_MS, so a later `#dana reach stop` has too.
   */
  function pollFresh(t, d) {
    const polled = lastPoll();
    const noted = d?.noted_ts;
    if (polled === null || noted === null || noted === undefined || !Number.isFinite(Number(noted))) return false;
    return polled >= Number(noted) + RELEASE_AFTER_MS && polled >= t - POLL_FRESH_MS;
  }

  /**
   * Every rule an opener must meet at `t`, for the day `day`: null when it may go; `{ wait }` (not now, no pause: the
   * hours, Friday, the veto or the switch, the ten, the gap, an unproven number, a poller behind, a full sender day);
   * `{ pause }` (the number wrong or the link down, the assistant off, its breaker open, no brain, Sending off). Asked
   * before "typing…" and again inside the write that lets the opener go.
   */
  function gate(t, day) {
    if (c.weekday(t) === FRIDAY || c.today(t) !== day) return { wait: null };
    const m = c.minuteOf(t);
    if (m < SEND_START_MINUTE || m >= SEND_END_MINUTE) return { wait: null };
    const d = c.dayRow(day);
    if (!d || d.status !== 'released' || d.dry !== 0 || !c.enabled()) return { wait: null };
    if (startedToday(day) >= c.perDay) return { wait: null };
    if (t < dueAt(day, d)) return { wait: null };
    const own = ownNumber();
    if (own === 'bad') return { pause: 'own_number' };
    if (own !== 'ok') return { wait: 'reach.waiting_identity' };
    const why = assistantBlock();
    if (why) return { pause: why };
    if (!pollFresh(t, d)) return { wait: 'reach.waiting_poll' };
    if (!senderRoom()) return { wait: 'reach.waiting_sender' };
    return null;
  }
  function act(g, day) {
    if (g?.pause) pause(g.pause);
    else if (g?.wait) waiting(g.wait, day);
  }

  function expire(p, why, t) {
    sql("UPDATE reach_contacts SET status = 'expired', updated = ? WHERE phone_e164 = ? AND status = 'planned'").run(t, p);
    c.say({ evt: 'reach.left', why });
  }

  /** The step: at most one opener. */
  async function step(t) {
    const day = c.today(t);
    const planned = () => sql("SELECT * FROM reach_contacts WHERE plan_day = ? AND status = 'planned' AND item_no IS NOT NULL ORDER BY item_no").all(day);
    if (!planned().length) return;
    const g = gate(t, day);
    if (g) { act(g, day); return; }
    for (const row of planned()) {
      const block = personBlock(row.phone_e164, row.lid);
      if (block) { expire(row.phone_e164, block, t); continue; }
      await sendOne(row, t, day);
      return;
    }
  }

  /**
   * A full sender minute (lib/wa-send.mjs: the shared 8 a minute, or one person's 6): refused before any call was made
   * (`failure` 'local', `limit` 'minute'), so nothing went. Its day (`limit` 'day') and every other refusal are not.
   */
  const minuteFull = (res) => res?.ok === false && res.uncertain !== true && res.failure === 'local'
    && res.error === 'rate_limited' && res.limit === 'minute';

  /**
   * Undoes the write of a send the sender refused before any call (`minuteFull`), so the person is tried again on a
   * later tick: in ONE write, the outbox row, the lead and the rows createOrMergeLead wrote with it (its stage row, its
   * touchpoint, its lead_created event), and the reach row put back exactly as it was before the try. Only while the
   * store agrees nothing went: the reach row still `sending` for this send and its lead, the outbox row closed `failed`
   * `rate_limited` by the sender, and no message, no other send and no task for that lead. Else false, and the caller
   * ends the row as for any refusal (fail closed). The db trigger keeps an UPDATE from taking a row past planning back
   * to planned; here alone, where the sender proved nothing was posted, the row is deleted and its own earlier copy
   * inserted again. A new try writes a new send id, lead and outbox row, so one message per person still holds.
   */
  function unsend(before, sendId, leadId, at) {
    try {
      return c.db.transaction(() => {
        const p = before?.phone_e164;
        const rc = sql('SELECT status, send_id, lead_id FROM reach_contacts WHERE phone_e164 = ?').get(p);
        if (rc?.status !== 'sending' || rc.send_id !== sendId || rc.lead_id !== leadId) return false;
        const ob = sql('SELECT status, error, lead_id FROM wa_outbox WHERE send_id = ?').get(sendId);
        if (ob?.status !== 'failed' || ob.error !== 'rate_limited' || ob.lead_id !== leadId) return false;
        if (sql('SELECT 1 FROM wa_messages WHERE lead_id = ? LIMIT 1').get(leadId)) return false;
        if (sql('SELECT 1 FROM wa_outbox WHERE lead_id = ? AND send_id <> ? LIMIT 1').get(leadId, sendId)) return false;
        if (sql('SELECT 1 FROM lead_tasks WHERE lead_id = ? LIMIT 1').get(leadId)) return false;
        sql('DELETE FROM wa_outbox WHERE send_id = ?').run(sendId);
        // createOrMergeLead wrote its one lead_created event at the write's clock (`at`; events has no lead index).
        if (sql("DELETE FROM events WHERE ts = ? AND lead_id = ? AND name = 'lead_created'").run(at, leadId).changes !== 1) throw new Error('reach: the event moved');
        sql('DELETE FROM touchpoints WHERE lead_id = ?').run(leadId);
        sql('DELETE FROM lead_stage_history WHERE lead_id = ?').run(leadId);
        if (sql("DELETE FROM leads WHERE lead_id = ? AND match_method = 'reach'").run(leadId).changes !== 1) throw new Error('reach: the lead moved');
        if (sql("DELETE FROM reach_contacts WHERE phone_e164 = ? AND send_id = ? AND status = 'sending'").run(p, sendId).changes !== 1) throw new Error('reach: the row moved');
        const cols = Object.keys(before);
        sql(`INSERT INTO reach_contacts (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((k) => before[k]));
        // The raw log is only ever added to: this line says that the lead's own line is no lead (import-legacy.mjs).
        if (c.db.dataDir) appendJsonl(c.db.dataDir, 'leads.jsonl', { id: leadId, ts: new Date(c.clock()).toISOString(), undone: true });
        return true;
      }, { immediate: true });
    } catch (err) {
      c.say({ level: 'error', evt: 'reach.unsend_failed', error: String(err?.name ?? 'Error').slice(0, 40) });
      return false;
    }
  }

  /**
   * One opener (Codex r1 P0): "typing…" first; then ONE transaction that checks every rule again at its own clock and
   * only then writes the lead, the outbox row and the reach row (`sending`, due_ts = this dispatch time); then the
   * sender at once. Anything that changed during "typing…" (a skip, a stop, the switch, the breaker, the hour) leaves
   * nothing written and the person planned.
   */
  async function sendOne(row, t, day) {
    const p = row.phone_e164;
    const language = row.language === 'en' ? 'en' : 'ar';
    let text;
    try {
      text = openerFor({ language, intent: row.intent, variant: variantFor(row.item_no), firstName: row.first_name });
    } catch {
      pause('opener');
      return;
    }
    const wait = typingMs(text);
    // "typing…" only for an opener that can still start before 19:30 (never "typing…" and then nothing at 19:29:58).
    if (c.today(t + wait) !== day || c.minuteOf(t + wait) >= SEND_END_MINUTE) return;
    const jid = `${p}@s.whatsapp.net`;
    // Never awaited: a slow presence call must not hold the send.
    try { Promise.resolve(c.sender.presence?.({ jid, delayMs: wait })).catch(() => {}); } catch { /* the text still goes */ }
    await c.sleep(wait);
    // What happened during "typing…" first (Codex r2 P0): an opt-out stored, the day's second decline, a failure. The
    // reconcile pauses reach for any of them; no await separates it from the write below, whose gate then sees the
    // switch off. A reconcile that could not read everything lets nothing go (fail closed).
    if (!reconcile(c.clock())) return;
    const sendId = newSendId();
    const need = parse(row.need);
    let w;
    try {
      w = c.db.transaction(() => {
        const at = c.clock();
        const g = gate(at, day);
        if (g) return { gate: g };
        const now = sql('SELECT * FROM reach_contacts WHERE phone_e164 = ?').get(p);
        if (now?.status !== 'planned') return { gate: { wait: null } };
        const block = personBlock(p, now.lid ?? null);
        if (block) {
          sql("UPDATE reach_contacts SET status = 'expired', updated = ? WHERE phone_e164 = ? AND status = 'planned'").run(at, p);
          return { left: block };
        }
        const { lead, created } = createOrMergeLead(c.db, { phone: p, waJid: jid, waLid: now.lid ?? undefined, language }, { channel: 'whatsapp', matchMethod: 'reach', now: at });
        // Someone with this number or lid became a lead meanwhile: rolled back, never written to.
        if (!created) throw KNOWN;
        c.db.updateLead(lead.lead_id, { inbox_via: 'reach', source: 'reengagement', interest: interestOf(row.intent, need), district: districtOf(need), language });
        c.inbox.insertOutbox({ send_id: sendId, lead_id: lead.lead_id, jid, text, user_id: null, sender_kind: 'dana', origin: 'reach' });
        const u = sql(`UPDATE reach_contacts SET status = 'sending', send_id = ?, lead_id = ?, variant = ?, due_ts = ?, updated = ?
                       WHERE phone_e164 = ? AND status = 'planned'`).run(sendId, lead.lead_id, variantFor(row.item_no), at, at, p);
        if (u.changes !== 1) throw new Error('reach: the row moved');
        return { leadId: lead.lead_id, at, before: { ...now } };
      }, { immediate: true });
    } catch (err) {
      if (err === KNOWN) { expire(p, 'known', c.clock()); return; }
      c.say({ level: 'error', evt: 'reach.write_failed', error: String(err?.name ?? 'Error').slice(0, 40) });
      pause('error');
      return;
    }
    if (w.gate) { act(w.gate, day); return; }
    if (w.left) { c.say({ evt: 'reach.left', why: w.left }); return; }
    const { leadId, at, before } = w;
    let res;
    try {
      res = await c.sender.sendTo({ jid, text, kind: 'dana', origin: 'reach', leadId, sendId });
    } catch (err) {
      c.say({ level: 'error', evt: 'reach.send_threw', error: String(err?.name ?? 'Error').slice(0, 40) });
      try { if (c.inbox.getOutbox(sendId)?.status === 'pending') c.inbox.updateOutbox(sendId, { status: 'uncertain', error: 'error' }); } catch { /* reconcile */ }
      res = { ok: false, uncertain: true, failure: 'local' };
    }
    const t2 = c.clock();
    if (res?.ok) {
      try {
        c.db.transaction(() => {
          sql("UPDATE reach_contacts SET status = 'sent', updated = ? WHERE send_id = ? AND status = 'sending'").run(t2, sendId);
          c.inbox.upsertMessage({ key_id: res.keyId, lead_id: leadId, jid, direction: 'out', sender_kind: 'dana', text, ts: Math.floor(at / 1000) * 1000, status: 'sent' });
          c.db.updateLead(leadId, { dana_introduced: 1 });
        });
      } catch (err) {
        // It went; the next tick's reconcile marks the row from the outbox.
        c.say({ level: 'error', evt: 'reach.record_failed', error: String(err?.name ?? 'Error').slice(0, 40) });
      }
      c.say({ evt: 'reach.sent', item: row.item_no });
      return;
    }
    // A full sender minute is a wait (audit bona.u11.ops.1): nothing went, the person stays planned, reach stays on.
    if (minuteFull(res) && unsend(before, sendId, leadId, at)) { waiting('reach.waiting_minute', day); return; }
    const unsure = res?.uncertain === true;
    const why = unsure ? 'uncertain' : res?.failure === 'evolution' ? 'not_accepted' : 'refused';
    const error = /^[a-z0-9_-]{1,40}$/.test(String(res?.error ?? '')) ? res.error : 'error';
    c.say({ level: 'error', evt: 'reach.not_sent', item: row.item_no, unsure, error });
    // The row's end and the pause in ONE write (Codex r1 P0): a crash after it never leaves reach on past a failure.
    let paused = false;
    try {
      paused = c.db.transaction(() => {
        sql("UPDATE reach_contacts SET status = ?, updated = ? WHERE send_id = ? AND status = 'sending'").run(unsure ? 'uncertain' : 'failed', t2, sendId);
        // It may have gone: no disclosure prefix on a later answer either (as dana-wa does for an unsure send).
        if (unsure) c.db.updateLead(leadId, { dana_introduced: 1 });
        return pauseWrite();
      }, { immediate: true });
    } catch (err) {
      c.say({ level: 'error', evt: 'reach.record_failed', error: String(err?.name ?? 'Error').slice(0, 40) });
      pause(why);
      return;
    }
    if (paused) announce(why);
  }

  /**
   * The sender's question about a reach row (wa-send `firstContact`): yes only for the exact row being sent now, and only
   * when what is being posted (`post`: the jid and the text) is that row's text to the stored lead's number.
   */
  function vouch(row, post) {
    try {
      if (!row || row.origin !== 'reach' || row.sender_kind !== 'dana' || typeof row.send_id !== 'string') return false;
      if (!post || typeof post !== 'object') return false;
      const rc = sql('SELECT * FROM reach_contacts WHERE send_id = ?').get(row.send_id);
      if (!rc || rc.status !== 'sending' || !rc.lead_id || rc.lead_id !== row.lead_id) return false;
      const want = `${rc.phone_e164}@s.whatsapp.net`;
      if (row.jid !== want || post.jid !== want) return false;
      if (typeof row.text !== 'string' || !row.text || post.text !== row.text) return false;
      if (c.db.getLead(rc.lead_id)?.wa_jid !== want) return false;
      const t = c.clock();
      const day = c.today(t);
      if (rc.plan_day !== day) return false;
      const d = c.dayRow(day);
      if (!d || d.status !== 'released' || d.dry !== 0 || !c.enabled()) return false;
      if (ownNumber() !== 'ok') return false;
      const p = rc.phone_e164;
      if (c.testPhones && !c.testPhones.has(p)) return false;
      if (p === c.selfDigits || (p === c.ownerDigits && !(c.testPhones && ownerAsClient()))) return false;
      // Never first, still: the person has written nothing and been sent nothing before this.
      if (sql('SELECT 1 FROM wa_messages WHERE lead_id = ? LIMIT 1').get(rc.lead_id)) return false;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * A client's text that says not to be written to, or to delete their data: the reach matcher only, never the global
   * stop list, which takes enquiries ("Stop by the villa") and privacy questions (PR 134 r3).
   */
  const optedOut = (text) => reachOptOut(text);

  /**
   * What sends and chats left behind (see the header). Each settled row is its own transaction, its pause written in
   * it and announced after it, so a later error in this reconcile never undoes a pause (Claude r1 P3); each stage
   * apart, so one that breaks never keeps the others from running.
   */
  function reconcile(t) {
    let ok = true;
    const stage = (name, fn) => {
      try {
        fn();
      } catch (err) {
        ok = false;
        c.say({ level: 'error', evt: 'reach.reconcile_failed', stage: name, error: String(err?.name ?? 'Error').slice(0, 40) });
      }
    };
    // 1. A send by its outbox row. Only a row with a send id: the send step sets both in one write. A failed or unsure
    //    one whose outbox row WhatsApp's copy later proved (store.reachOpenerFor) is `sent`, so its chat is watched for
    //    an opt-out like any other (Codex r2 P3); the pause it caused stays until the owner's `#dana reach on`.
    stage('sends', () => {
      for (const r of sql("SELECT phone_e164 FROM reach_contacts WHERE status IN ('sending','uncertain','failed') AND send_id IS NOT NULL").all().map((x) => ({ ...x }))) {
        let why = null;
        const paused = c.db.transaction(() => {
          const rc = sql('SELECT status, send_id, lead_id FROM reach_contacts WHERE phone_e164 = ?').get(r.phone_e164);
          const ob = sql('SELECT status FROM wa_outbox WHERE send_id = ?').get(String(rc?.send_id ?? ''))?.status ?? null;
          let next = null;
          if (ob === 'accepted') next = 'sent';
          else if (rc?.status === 'sending' && ob !== 'pending') next = ob === 'failed' ? 'failed' : 'uncertain';
          if (!next) return false;
          sql('UPDATE reach_contacts SET status = ?, updated = ? WHERE phone_e164 = ?').run(next, t, r.phone_e164);
          // It went: the opener said who she is (no disclosure prefix on her first answer).
          if (next === 'sent' && rc.status === 'failed' && rc.lead_id) c.db.updateLead(rc.lead_id, { dana_introduced: 1 });
          if (next === 'sent') return false;
          why = next === 'failed' ? 'not_accepted' : 'uncertain';
          return pauseWrite();
        }, { immediate: true });
        if (paused) announce(why);
      }
    });
    // 2. A failed, unsure or opted-out row newer than the owner's last `#dana reach on` keeps reach paused: the repair of
    //    a crash between such a row and its pause (Codex r1 P0), and the pause for an opt-out lib/dana-wa.mjs recorded at
    //    the client's stop (request_human kind stop or deletion, or the reach matcher; Codex r2 P0, r3 P0).
    stage('repair', () => {
      if (!c.enabled()) return;
      const resumed = Number(sql("SELECT updated FROM settings WHERE key = 'reach_enabled'").get()?.updated ?? 0) || 0;
      const bad = sql(`SELECT status FROM reach_contacts WHERE status IN ('failed','uncertain','opted_out') AND updated > ?
                       ORDER BY status = 'opted_out' DESC, updated DESC LIMIT 1`).get(resumed);
      if (bad) pause(bad.status === 'opted_out' ? 'opted_out' : bad.status === 'failed' ? 'not_accepted' : 'uncertain');
    });
    // 3. A chat that ended, read from the chat itself (Codex r1 P0: a hand-over already open keeps its old reason).
    //    The client's opt-out or deletion request (the reach matcher only) is `opted_out` and pauses at once, a row her
    //    polite no already made `declined` included. lib/dana-wa.mjs writes her stop to the row itself (stop, deletion:
    //    opted_out; declined: declined); the one here is for a stop recorded only by its hand-over, when the row was not
    //    sent then (a failed opener proved later; r2). A privacy question is a hand-over, no stop (r3, the
    //    coordinator's call). A team member switching her off (taking the chat over: usually a good sign) is neither:
    //    the row stays `sent`, counted as handed over.
    stage('chats', () => {
      const rows = sql(`SELECT rc.phone_e164, rc.lead_id, rc.status, l.dana_off,
                          EXISTS (SELECT 1 FROM lead_tasks k WHERE k.lead_id = rc.lead_id AND k.kind = 'handoff'
                                  AND k.reason IN ('stop','deletion')) AS stopped,
                          EXISTS (SELECT 1 FROM lead_tasks k WHERE k.lead_id = rc.lead_id AND k.kind = 'handoff'
                                  AND k.reason = 'declined') AS said_no
                        FROM reach_contacts rc JOIN leads l ON l.lead_id = rc.lead_id
                        WHERE rc.status IN ('sent','uncertain','declined')
                          AND EXISTS (SELECT 1 FROM wa_messages m WHERE m.lead_id = rc.lead_id AND m.direction = 'in' AND m.ts >= ?)`)
        .all(t - CHAT_SCAN_MS).map((x) => ({ ...x }));
      for (const r of rows) {
        const texts = sql("SELECT text FROM wa_messages WHERE lead_id = ? AND direction = 'in' AND text IS NOT NULL ORDER BY ts DESC LIMIT 50").all(r.lead_id);
        const off = Number(r.dana_off) === 1;
        const hard = texts.some((x) => optedOut(x.text)) || (off && r.stopped === 1);
        const how = hard ? 'opted_out' : r.status !== 'declined' && off && r.said_no === 1 ? 'declined' : null;
        if (!how) continue;
        const paused = c.db.transaction(() => {
          const u = sql("UPDATE reach_contacts SET status = ?, updated = ? WHERE phone_e164 = ? AND status IN ('sent','uncertain','declined')").run(how, t, r.phone_e164);
          return u.changes === 1 && hard ? pauseWrite() : false;
        }, { immediate: true });
        c.say({ evt: 'reach.ended', how });
        if (paused) announce('opted_out');
      }
    });
    // 4. Two declines in one Riyadh day since the last resume pause reach.
    stage('declines', () => {
      if (!c.enabled()) return;
      const resumed = Number(sql("SELECT updated FROM settings WHERE key = 'reach_enabled'").get()?.updated ?? 0) || 0;
      const since = Math.max(dayStart(c.today(t)), resumed);
      const n = sql("SELECT COUNT(*) AS n FROM reach_contacts WHERE status IN ('declined','opted_out') AND updated >= ?").get(since).n;
      if (n >= DECLINES_TO_PAUSE) pause('declined');
    });
    return ok;
  }

  /** A purged lead: its reach row stays (one message ever), without the name and the need. `updated` is kept. */
  function onPurge(leadId) {
    if (typeof leadId !== 'string' || !leadId) return;
    sql('UPDATE reach_contacts SET first_name = NULL, need = NULL WHERE lead_id = ?').run(leadId);
  }

  /** Status lines for `#dana reach status`. */
  function statusLines(t) {
    const day = c.today(t);
    const today = sql(`SELECT COUNT(*) AS n, SUM(status = 'uncertain') AS u, SUM(status = 'failed') AS f
                       FROM reach_contacts WHERE plan_day = ? AND send_id IS NOT NULL`).get(day);
    const all = sql(`SELECT COUNT(*) AS n,
                       SUM(EXISTS (SELECT 1 FROM wa_messages m WHERE m.lead_id = rc.lead_id AND m.direction = 'in')) AS r,
                       SUM(status IN ('declined','opted_out')) AS d
                     FROM reach_contacts rc WHERE status IN (${STARTED.map(() => '?').join(',')})`).get(...STARTED);
    return [
      `Sent today: ${today.n ?? 0} of ${c.perDay} (${today.u ?? 0} unsure, ${today.f ?? 0} failed)`,
      `All time: written to ${all.n ?? 0}, replied ${all.r ?? 0}, declined ${all.d ?? 0}`,
    ];
  }

  return { step, release, reconcile, vouch, onPurge, pause, statusLines };
}
