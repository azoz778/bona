/**
 * Bona Reach (owner order 2026-12-11): the planner of the daily list (PR 1), and through lib/reach/send.mjs (PR 2) the
 * release of the list, the one opener per person, the kill switch and the reconcile of what the sends left.
 *
 * The owner's rules (final): one first WhatsApp message from Bona to an old TK lead whose last inbound contact was
 * 60-365 days ago and whose need fits Bona's stock; at most 10 a day, Saturday to Thursday, one message per person
 * ever. Buyers, land buyers and investors only when an available listing matches; renters only when rent stock exists;
 * sellers and landlords always, after every matched buyer. Best score first, ties to the newest contact. Each morning
 * the owner gets the list as a note; it is released 2 h after WhatsApp accepted that note unless he vetoed it.
 *
 * `tick()` (index.mjs TIMERS `reach`, every 60 s; it never throws, and a call while a run is out waits for that run):
 *   1. The day's end, on every tick: a planned row of an earlier day becomes `expired` (it may be planned again), and
 *      that day `done`; today's list becomes `noted` once its owner note went (owner_notes `sent`, or `merged` into a
 *      note that went and not held over the day's limit), with `noted_ts` the moment WhatsApp took it, and `released`
 *      2 h later (send.mjs `release`). Then the reconcile (send.mjs).
 *   2. A plan, at most one at a time: a dry run when the owner asked for one (`#dana reach dry`: any day, any hour, the
 *      switch on or off), else the real list once a Riyadh day, Saturday to Thursday, from 08:30 (START_MINUTE) to 17:00
 *      (LAST_PLAN_MINUTE: a list planned later could not go before 19:30), while `reach_enabled` is on.
 *
 * A plan:
 *   - TK's view (lib/reach/tk-source.mjs), one row per phone (the newest contact kept);
 *   - drops, before anything is asked of anyone: the owner's and the instance's own numbers, Bona's team and the
 *     never-list (team.isExcludedPhone), a number Bona already knows as a lead or an inbox chat (by its number or its
 *     phone jid), and a person with a reach row that is not `expired` (one message ever; `skipped` and `vetoed` are
 *     never planned again);
 *   - the needs (lib/reach/need.mjs, cached, at most BONA_REACH_NEED_PER_RUN new model calls), the score of each
 *     (lib/reach/match.mjs) against the inventory's published listings, the eligible ones ranked;
 *   - WhatsApp's own word (whatsappNumbers, at most ten numbers a call, at most two calls a plan): a number not on
 *     WhatsApp is left out for today only (no row is written: tomorrow may find it), the @lid it answers with is kept,
 *     and a lid Bona already knows (a lead, an inbox chat, a team member, another reach row) is the same person, left
 *     out. The list is refilled from the next ranked ones while calls are left;
 *   - one transaction: the day's row (`reach_days`), the people as `planned` items 1..n (an upsert that only ever takes
 *     a new phone or an `expired` row, and the db trigger refuses anything else as well), a dry list of the same day
 *     replaced (its planned rows expired, its numbers cleared);
 *   - one owner note (notes.reachList, deduplicated per day; a dry run's per request). A real day with no one is
 *     `done` with no note.
 * Fail closed: TK unreadable, the WhatsApp check failing, or anything else breaking inside a plan makes no list; the
 * owner gets one alert (code `reach`, step tk|whatsapp|plan, once a day per step) and a real list is not tried again
 * that day (kept in memory: a restart may try once more, still at most one list a day).
 *   3. The send step (send.mjs `step`): at most one opener a tick, on a released real list, in the send window.
 *
 * Test-numbers mode (`config.testPhones`, BONA_REACH_TEST_PHONES present at all, even empty): only those phones are
 * planned or written to (none of them: nobody); the owner's own number only while his test switch (owner_as_client) is
 * on, at the plan, its write and the send alike. index.mjs hands in test-mode.mjs's source, never TK's.
 *
 * The owner's commands (lib/owner-test.mjs) call requestDry, skip, stop and statusText; each returns its reply text.
 *
 * Nothing here logs a number, a name or a need: event names and counts only.
 */
import { dayKey, TZ_OFFSET_MS } from '../dashboard/stats.mjs';
import { normalisePhone } from '../phone.mjs';
import { isTeamLid } from '../team.mjs';
import { scoreCandidate, isEligible } from './match.mjs';
import { TkSourceError } from './tk-source.mjs';
import { createSendSide } from './send.mjs';

export {
  SEND_START_MINUTE, SEND_END_MINUTE, GAP_MS, JITTER_MS, RELEASE_AFTER_MS, DECLINES_TO_PAUSE, PAUSE_REASONS, reachReport,
} from './send.mjs';
export { testSource, testNeeds } from './test-mode.mjs';

export const PER_DAY = 10;
/** 08:30 Riyadh: the list goes to the owner in the morning. */
export const START_MINUTE = 8 * 60 + 30;
/** 17:00 Riyadh: the latest a real list is planned (released 2 h after its note, sends end 19:30). */
export const LAST_PLAN_MINUTE = 17 * 60;
/** whatsappNumbers takes 1-10 numbers a call; a plan makes at most two calls. */
export const CHECK_BATCH = 10;
export const MAX_CHECKS = 2;
const FRIDAY = 5;
const COMMAND_HEADER = '*Bona — test mode*';

const codeOf = (err) => (err instanceof TkSourceError ? err.code : 'error');
const errName = (err) => String(err?.name ?? 'Error').slice(0, 40);

/**
 * @param {object} deps
 * @param {object} deps.db  openDb()
 * @param {object} deps.settings  the team (lib/team.mjs): reachEnabled(), isExcludedPhone()
 * @param {{ all: () => object[] }} deps.inventory
 * @param {{ candidates: () => Promise<object[]>, configured?: () => boolean }} deps.tkSource
 * @param {{ needsFor: (c: object[]) => Promise<Map<string, object|null>> }} deps.need
 * @param {{ checkNumbers: (digits: string[]) => Promise<Array<{ digits: string, exists: boolean, lid?: string|null }>> }} deps.evolution
 * @param {object|(() => object)} deps.notes  lib/owner-notes.mjs (reachList, alert), or a function that returns it
 * @param {() => number} [deps.clock]
 * @param {(e: object) => void} [deps.log]
 * @param {{ ownerDigits?: string|null, selfDigits?: string|null, tzOffsetMs?: number, perDay?: number, testPhones?: string[]|null }} [deps.config]
 * @param {object} [deps.sender]  lib/wa-send.mjs (sendTo, presence, dayFull): the one door; without it nothing is sent
 * @param {object} [deps.inbox]   lib/inbox/store.mjs (insertOutbox, getOutbox, updateOutbox, upsertMessage)
 * @param {{ ownNumber: () => 'ok'|'wait'|'bad' }} [deps.health]  Bona's own number and the link, now (index.mjs)
 * @param {{ configured: boolean }} [deps.brain]  the assistant's brain: a reach chat is answered only through it
 * @param {(ms: number) => Promise<void>} [deps.sleep]  the "typing…" wait (tests pass a no-op)
 * @param {{ lastOk: () => number|null }} [deps.poll]  when the WhatsApp poller's last good poll started (index.mjs: the
 *   cursor's last_run); without it no list is released and nothing is sent
 */
export function createReach({
  db, settings, inventory, tkSource, need, evolution, notes, clock = () => Date.now(), log = () => {}, config = {},
  sender = null, inbox = null, health = null, brain = null, sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  poll = null,
} = {}) {
  const off = config.tzOffsetMs ?? TZ_OFFSET_MS;
  const perDay = config.perDay ?? PER_DAY;
  const ownerDigits = normalisePhone(config.ownerDigits ?? '') ?? null;
  const selfDigits = normalisePhone(config.selfDigits ?? '') ?? null;
  const own = new Set([ownerDigits, selfDigits].filter(Boolean));
  const testList = (Array.isArray(config.testPhones) ? config.testPhones : []).map((p) => normalisePhone(p ?? '')).filter(Boolean);
  // A list that is given is test mode even when it is empty or none of it reads as a phone: it then writes to nobody
  // (fail closed; Codex r1 P0: BONA_REACH_TEST_PHONES present but empty must never fall back to the real list).
  const testPhones = Array.isArray(config.testPhones) ? new Set(testList) : null;
  const say = (e) => { try { log(e); } catch { /* a logger never stops the planner */ } };
  const useNotes = () => {
    try { return (typeof notes === 'function' ? notes() : notes) ?? null; } catch { return null; }
  };
  const sql = (q) => db.db.prepare(q);

  let running = null;
  let dryAsked = null;          // { at } while a dry run waits for the next tick
  let failedDay = null;         // the day a real plan failed closed: not tried again that day
  let lastFailure = null;       // { day, step, code } for the status

  /* ---------------- time ---------------- */
  const today = (t) => dayKey(t, off);
  const minuteOf = (t) => { const d = new Date(t + off); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
  const weekday = (t) => new Date(t + off).getUTCDay();
  const enabled = () => {
    try { return settings?.reachEnabled?.() === true; } catch { return false; }
  };

  /* ---------------- step 1: the day's end, and the note's acceptance ---------------- */
  function housekeeping(t) {
    const day = today(t);
    db.transaction(() => {
      sql("UPDATE reach_contacts SET status = 'expired', updated = ? WHERE status = 'planned' AND plan_day < ?").run(t, day);
      sql("UPDATE reach_days SET status = 'done', updated = ? WHERE day < ? AND status IN ('planned','noted','released')").run(t, day);
      // The note went: WhatsApp accepted it (sent), or it rode in a message that went (merged, not held over).
      for (const d of sql("SELECT day, note_id FROM reach_days WHERE status = 'planned' AND note_id IS NOT NULL").all()) {
        const n = sql('SELECT status, meta, updated FROM owner_notes WHERE note_id = ?').get(d.note_id);
        if (!n) continue;
        let meta = {};
        try { meta = JSON.parse(n.meta ?? '{}') ?? {}; } catch { meta = {}; }
        const went = n.status === 'sent' || (n.status === 'merged' && meta.into && !meta.over);
        if (went) sql("UPDATE reach_days SET status = 'noted', noted_ts = ?, updated = ? WHERE day = ? AND status = 'planned'").run(n.updated, t, d.day);
      }
      side.release(t);
    }, { immediate: true });
    // Apart from the day's end above: a reconcile that breaks never holds a list back from its release. Not inside a
    // transaction of ours: each row it settles is its own, so a later error never undoes a pause it wrote.
    try {
      side.reconcile(t);
    } catch (err) {
      say({ level: 'error', evt: 'reach.reconcile_failed', error: errName(err) });
    }
  }

  const dayRow = (day) => sql('SELECT * FROM reach_days WHERE day = ?').get(day) ?? null;

  /** Whether the real list is due now (step 2). */
  function realDue(t) {
    if (!enabled()) return false;
    const day = today(t);
    if (weekday(t) === FRIDAY || failedDay === day) return false;
    const m = minuteOf(t);
    if (m < START_MINUTE || m >= LAST_PLAN_MINUTE) return false;
    const d = dayRow(day);
    return !d || d.dry === 1;
  }

  /* ---------------- the plan ---------------- */

  /** A phone (or its lid) Bona already knows: a lead, an inbox chat. */
  function knownPhone(p) {
    const jids = [`${p}@s.whatsapp.net`, `${p}@c.us`];
    return Boolean(sql('SELECT 1 FROM leads WHERE phone_e164 = ? OR wa_jid IN (?, ?) LIMIT 1').get(p, ...jids)
      || sql('SELECT 1 FROM inbox_candidates WHERE phone_e164 = ? OR jid IN (?, ?) LIMIT 1').get(p, ...jids));
  }
  function knownLid(lid) {
    return Boolean(sql('SELECT 1 FROM leads WHERE wa_lid = ? LIMIT 1').get(lid)
      || sql('SELECT 1 FROM inbox_candidates WHERE lid = ? LIMIT 1').get(lid)
      || sql("SELECT 1 FROM reach_contacts WHERE lid = ? AND status <> 'expired' LIMIT 1").get(lid)
      || isTeamLid(db, lid));
  }
  /** A lid Bona knows for anyone but `p` (its own reach row is not someone else). */
  function knownLidOther(lid, p) {
    return Boolean(sql('SELECT 1 FROM leads WHERE wa_lid = ? LIMIT 1').get(lid)
      || sql('SELECT 1 FROM inbox_candidates WHERE lid = ? LIMIT 1').get(lid)
      || sql("SELECT 1 FROM reach_contacts WHERE lid = ? AND phone_e164 <> ? AND status <> 'expired' LIMIT 1").get(lid, p)
      || isTeamLid(db, lid));
  }
  const taken = (p) => Boolean(sql("SELECT 1 FROM reach_contacts WHERE phone_e164 = ? AND status <> 'expired'").get(p));
  const excludedPhone = (p) => {
    try { return settings?.isExcludedPhone?.(p) === true; } catch { return true; }
  };

  // The send side (PR 2): it reads the same helpers, the same clock and the same switch.
  const side = createSendSide({
    db, settings, sender, inbox, health, brain, poll, clock, say, useNotes, sleep, perDay, off, today, minuteOf, weekday, dayRow,
    enabled, knownPhone, knownLidOther, excludedPhone, testPhones, ownerDigits, selfDigits,
  });

  /** TK's rows, one per phone (the newest contact), less everyone who may not be on a list. */
  function openCandidates(rows) {
    const byPhone = new Map();
    for (const r of Array.isArray(rows) ? rows : []) {
      const p = normalisePhone(r?.phone ?? '');
      if (!p) continue;
      const had = byPhone.get(p);
      if (!had || (r.lastInboundTs ?? 0) > (had.lastInboundTs ?? 0)) byPhone.set(p, { ...r, phone: p });
    }
    return [...byPhone.values()].filter((c) => ownAllowed(c.phone) && (!testPhones || testPhones.has(c.phone))
      && !excludedPhone(c.phone) && !knownPhone(c.phone) && !taken(c.phone));
  }
  /** The owner's and the instance's own numbers are never on a list; the owner's only in test mode with his test on. */
  function ownAllowed(p) {
    if (!own.has(p)) return true;
    try { return Boolean(testPhones) && p === ownerDigits && settings?.isOn?.('owner_as_client') === true; } catch { return false; }
  }

  /** The eligible ones, ranked: score, then the newest contact, then the phone (a stable order). */
  function ranked(cands, needs) {
    const listings = inventory?.all?.() ?? [];
    const out = [];
    for (const c of cands) {
      const n = needs.get(c.phone) ?? null;
      if (!n || n.intent === 'unknown') continue;
      const s = scoreCandidate(n, listings);
      if (!isEligible(n, s)) continue;
      out.push({ c, need: n, score: s.score, listingId: s.listingId });
    }
    return out.sort((a, b) => b.score - a.score || (b.c.lastInboundTs ?? 0) - (a.c.lastInboundTs ?? 0) || (a.c.phone < b.c.phone ? -1 : 1));
  }

  /** WhatsApp's word on the ranked list: up to `perDay` who are on it and not known by their lid. Throws when the first call fails. */
  async function confirmed(list) {
    const chosen = [];
    const lids = new Set();
    let next = 0;
    for (let calls = 0; calls < MAX_CHECKS && chosen.length < perDay && next < list.length; calls += 1) {
      const batch = list.slice(next, next + CHECK_BATCH);
      next += batch.length;
      let answers;
      try {
        answers = await evolution.checkNumbers(batch.map((x) => x.c.phone));
      } catch (err) {
        if (calls === 0) throw Object.assign(new Error('whatsapp check failed'), { step: 'whatsapp', cause: err });
        say({ level: 'warn', evt: 'reach.check_failed', call: calls + 1, error: errName(err) });
        break;
      }
      const byDigits = new Map((Array.isArray(answers) ? answers : []).map((a) => [a?.digits, a]));
      for (const x of batch) {
        if (chosen.length >= perDay) break;
        const a = byDigits.get(x.c.phone);
        if (a?.exists !== true) continue;
        const lid = typeof a.lid === 'string' && a.lid ? a.lid : null;
        if (lid && (lids.has(lid) || knownLid(lid))) continue;
        if (lid) lids.add(lid);
        chosen.push({ ...x, lid });
      }
    }
    return chosen;
  }

  /**
   * Why nothing may be written now, read inside the write's transaction (PR 133 Codex r1-r2 P1), else null: the day's
   * real list exists (another process planned it), the day was stopped (`#dana reach stop` always makes today a vetoed
   * real day, whatever it held, a plan in flight included), or a real plan finds the switch turned off while it ran.
   */
  function refusal(day, dry) {
    const cur = dayRow(day);
    if (cur?.dry === 0) return cur.status === 'vetoed' ? 'stopped' : 'planned_elsewhere';
    if (!dry && !enabled()) return 'switched_off';
    return null;
  }

  /**
   * Whether the person may still be written to, read again inside the write (Codex r1 P1): the run read TK, the model
   * and WhatsApp over minutes, and meanwhile the number may have become a lead or an inbox chat, been put on the
   * never-list or the team, been claimed by another reach row, or its lid become known.
   */
  const stillOpen = (x) => ownAllowed(x.c.phone) && (!testPhones || testPhones.has(x.c.phone))
    && !excludedPhone(x.c.phone) && !knownPhone(x.c.phone) && !taken(x.c.phone) && !(x.lid && knownLid(x.lid));

  /** The day's rows and its row, in one transaction. Returns { written } (the people, in item order) or { skip }. */
  function write(day, dry, chosen, t) {
    return db.transaction(() => {
      const skip = refusal(day, dry);
      if (skip) return { skip };
      // A dry list of the same day is replaced (clearDry did it before the plan; again here, in the write's own
      // transaction, for one planned since).
      sql("UPDATE reach_contacts SET status = 'expired', updated = ? WHERE plan_day = ? AND status = 'planned'").run(t, day);
      sql('UPDATE reach_contacts SET item_no = NULL, updated = ? WHERE plan_day = ? AND item_no IS NOT NULL').run(t, day);
      sql(`INSERT INTO reach_days (day, status, note_id, noted_ts, release_ts, dry, created, updated) VALUES (?, ?, NULL, NULL, NULL, ?, ?, ?)
           ON CONFLICT(day) DO UPDATE SET status = excluded.status, note_id = NULL, noted_ts = NULL, release_ts = NULL, dry = excluded.dry, updated = excluded.updated`)
        .run(day, chosen.length || dry ? 'planned' : 'done', dry ? 1 : 0, t, t);
      // Only a new phone or an expired row is (re)planned: never one past planning (the trigger holds that too).
      const put = sql(`INSERT INTO reach_contacts (phone_e164, tk_id, lead_id, intent, language, first_name, need, best_listing, score,
                         last_inbound_ts, tk_created_ts, plan_day, item_no, due_ts, status, send_id, variant, lid, created, updated)
                       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'planned', NULL, NULL, ?, ?, ?)
                       ON CONFLICT(phone_e164) DO UPDATE SET tk_id = excluded.tk_id, intent = excluded.intent, language = excluded.language,
                         first_name = excluded.first_name, need = excluded.need, best_listing = excluded.best_listing, score = excluded.score,
                         last_inbound_ts = excluded.last_inbound_ts, tk_created_ts = excluded.tk_created_ts, plan_day = excluded.plan_day,
                         item_no = excluded.item_no, due_ts = NULL, status = 'planned', lid = excluded.lid, updated = excluded.updated
                       WHERE reach_contacts.status = 'expired'`);
      const written = [];
      for (const x of chosen) {
        if (!stillOpen(x)) continue;
        const item = written.length + 1;
        const r = put.run(x.c.phone, x.c.tkId ?? null, x.need.intent, x.c.language === 'en' ? 'en' : 'ar', x.c.firstName ?? null, JSON.stringify(x.need),
          x.listingId, x.score, x.c.lastInboundTs ?? null, x.c.leadCreatedTs ?? null, day, item, x.lid, t, t);
        if (r.changes === 1) written.push(x);
      }
      if (!written.length && !dry) sql("UPDATE reach_days SET status = 'done' WHERE day = ?").run(day);
      return { written };
    }, { immediate: true });
  }

  function alert(step, code, dry) {
    try { useNotes()?.alert?.('reach', dry ? { step, code, dry: true } : { step, code }); } catch { /* the failure is in the journal */ }
  }

  /**
   * A dry list of `day` makes way for the plan about to run (a dry run again, or the real list): its planned rows
   * expire (so its people are open again), its numbers are cleared, and its note, if it has not gone, is dropped (the
   * day no longer names it).
   */
  function clearDry(day, t) {
    db.transaction(() => {
      if (dayRow(day)?.dry !== 1) return;
      sql("UPDATE reach_contacts SET status = 'expired', updated = ? WHERE plan_day = ? AND status = 'planned'").run(t, day);
      sql('UPDATE reach_contacts SET item_no = NULL, updated = ? WHERE plan_day = ? AND item_no IS NOT NULL').run(t, day);
      sql('UPDATE reach_days SET note_id = NULL, updated = ? WHERE day = ?').run(t, day);
    }, { immediate: true });
  }

  async function plan(t, dry) {
    const day = today(t);
    clearDry(day, t);
    let rows;
    try {
      rows = await tkSource.candidates();
    } catch (err) {
      return fail(day, dry, 'tk', codeOf(err));
    }
    const open = openCandidates(rows);
    const stats = {};
    const needs = await need.needsFor(open, stats);
    // Every enquiry the model was asked about came back empty (Claude r1 P3): the AI is not answering, which is a
    // failure to say, not an empty day.
    if (stats.calls > 0 && open.length > 0 && [...needs.values()].every((n) => n == null)) {
      return fail(day, dry, 'need', typeof stats.stopped === 'string' ? stats.stopped : 'error');
    }
    const list = ranked(open, needs);
    let chosen;
    try {
      chosen = await confirmed(list);
    } catch (err) {
      return fail(day, dry, 'whatsapp', codeOf(err?.cause));
    }
    const t2 = clock();
    const out = write(day, dry, chosen, t2);
    if (out.skip) { say({ evt: 'reach.plan_skipped', dry, reason: out.skip }); return; }
    const { written } = out;
    say({ evt: 'reach.planned', dry, candidates: Array.isArray(rows) ? rows.length : 0, open: open.length, eligible: list.length, planned: written.length });
    if (!written.length && !dry) return;
    const key = dry ? `reach-dry:${day}:${t2}` : `reach:${day}`;
    let res = null;
    try { res = useNotes()?.reachList?.({ day, dry, key }) ?? null; } catch { res = null; }
    if (res?.noteId) sql('UPDATE reach_days SET note_id = ?, updated = ? WHERE day = ?').run(res.noteId, t2, day);
    if (!res?.queued) say({ level: 'warn', evt: 'reach.note_not_queued', dry, reason: String(res?.reason ?? 'none').slice(0, 40) });
  }

  function fail(day, dry, step, code) {
    if (!dry) failedDay = day;
    lastFailure = { day, step, code };
    say({ level: 'error', evt: 'reach.source_failed', dry, step, code });
    alert(step, code, dry);
  }

  async function run() {
    const t = clock();
    let planning = null; // 'dry' | 'real' while a plan runs
    try {
      housekeeping(t);
      if (dryAsked) {
        dryAsked = null;
        if (dayRow(today(t))?.dry === 0) return;
        planning = 'dry';
        await plan(t, true);
      } else if (realDue(t)) {
        planning = 'real';
        await plan(t, false);
      }
    } catch (err) {
      say({ level: 'error', evt: 'reach.failed', error: errName(err) });
      // A plan that broke on anything else (the store, the needs, a bug) fails closed like TK or WhatsApp: no list,
      // one alert, and a real list is not tried again that day (not a TK read and up to 200 need reads a minute).
      if (planning) { try { fail(today(t), planning === 'dry', 'plan', 'error'); } catch { /* journal only */ } }
    }
    // The send step, on its own: a plan that failed above never stops a released list, nor the other way round.
    if (!sender || !inbox) return;
    try {
      await side.step(clock());
    } catch (err) {
      say({ level: 'error', evt: 'reach.send_failed', error: errName(err) });
      try { side.pause('error'); } catch { /* journal only */ }
    }
  }

  /** The timer's tick. Never rejects; a call while a run is out returns that run. */
  function tick() {
    if (running) return running;
    running = run().finally(() => { running = null; });
    return running;
  }

  /* ---------------- the owner's commands (each returns its reply) ---------------- */

  const reply = (...lines) => [COMMAND_HEADER, ...lines].join('\n');

  function requestDry() {
    try {
      const d = dayRow(today(clock()));
      if (d && d.dry === 0 && d.status === 'vetoed') return reply('Bona Reach: today is stopped (#dana reach stop); no dry run today.');
      if (d && d.dry === 0) return reply("Bona Reach: today's real list is already planned. #dana reach status shows it.");
    } catch { return reply('Bona Reach: not available right now.'); }
    dryAsked = { at: clock() };
    void tick();
    return reply('Bona Reach: dry run started. The list follows in its own note; nothing will be sent.');
  }

  function skip(items) {
    const want = [...new Set((Array.isArray(items) ? items : []).filter((n) => Number.isInteger(n) && n >= 1 && n <= 99))].sort((a, b) => a - b);
    const t = clock();
    const day = today(t);
    const done = [];
    const missing = [];
    try {
      db.transaction(() => {
        const st = sql("UPDATE reach_contacts SET status = 'skipped', updated = ? WHERE plan_day = ? AND item_no = ? AND status = 'planned'");
        for (const n of want) (st.run(t, day, n).changes === 1 ? done : missing).push(n);
      }, { immediate: true });
    } catch (err) {
      say({ level: 'error', evt: 'reach.skip_failed', error: errName(err) });
      return reply('Bona Reach: the skip could not be saved. Try again.');
    }
    say({ evt: 'reach.skipped', n: done.length, missing: missing.length });
    const lines = [];
    if (done.length) lines.push(`Bona Reach: Skipped: ${done.join(', ')}. They will never be written to.`);
    if (missing.length) lines.push(`Not on today's list: ${missing.join(', ')}.`);
    return reply(...(lines.length ? lines : ['Bona Reach: nothing to skip.']));
  }

  function stop() {
    const t = clock();
    const day = today(t);
    let d = null;
    let n = 0;
    try {
      db.transaction(() => {
        d = dayRow(day);
        if (d?.dry === 0 && d.status === 'vetoed') return;
        // The owner's stop means nothing today (Codex r2 P1), whatever the day held: a real list, a dry list (stopped
        // or not), or no list yet (one may be planning right now: its write finds the day vetoed and writes nothing,
        // r1). Today becomes a vetoed real day, which no plan ever runs on, and its planned people expire: they are not
        // lost, another day may plan them. A real day's note stays named (it went or is dropped: the day is vetoed).
        n = sql("UPDATE reach_contacts SET status = 'expired', updated = ? WHERE plan_day = ? AND status = 'planned'").run(t, day).changes;
        sql(`INSERT INTO reach_days (day, status, note_id, noted_ts, release_ts, dry, created, updated) VALUES (?, 'vetoed', NULL, NULL, NULL, 0, ?, ?)
             ON CONFLICT(day) DO UPDATE SET status = 'vetoed', note_id = CASE WHEN reach_days.dry = 1 THEN NULL ELSE reach_days.note_id END,
               noted_ts = CASE WHEN reach_days.dry = 1 THEN NULL ELSE reach_days.noted_ts END, release_ts = NULL, dry = 0, updated = excluded.updated`)
          .run(day, t, t);
      }, { immediate: true });
    } catch (err) {
      say({ level: 'error', evt: 'reach.stop_failed', error: errName(err) });
      return reply('Bona Reach: the stop could not be saved. Try again.');
    }
    if (d?.dry === 0 && d.status === 'vetoed') return reply('Bona Reach: today is already stopped.');
    say({ evt: 'reach.stopped', had: d ? (d.dry === 1 ? 'dry' : 'real') : 'none', n });
    return reply(`Bona Reach: today is stopped; nothing will be planned or sent today${n ? ` (${n} taken off today's list)` : ''}. #dana reach off stops the daily list.`);
  }

  function statusText() {
    const t = clock();
    const day = today(t);
    const lines = [`Bona Reach: ${enabled() ? 'ON' : 'OFF'} (Sat-Thu: list from 08:30, sends 10:30-19:30 once released, ${perDay} a day at most)`];
    try {
      const sw = sql("SELECT value, updated_by FROM settings WHERE key = 'reach_enabled'").get();
      if (sw?.value === '0' && sw?.updated_by === 'system') lines.push('Paused by the system (the alert said why). #dana reach on resumes it.');
      if (testPhones) {
        lines.push(`TEST NUMBERS ONLY (${testPhones.size}): nobody else is written to.`);
        // A test number Bona already has as a lead or a chat is never planned (one message, never first): say so.
        const known = [...testPhones].filter((p) => knownPhone(p)).length;
        if (known) lines.push(`${known} test number${known === 1 ? ' is' : 's are'} already known to Bona (a lead or a chat): never written to; use a new number.`);
      }
      lines.push(`TK list: ${tkSource?.configured?.() === false ? 'not set up ✗' : 'set up ✓'}`);
      const d = dayRow(day);
      if (!d) {
        const what = { tk: 'the TK read failed', whatsapp: 'the WhatsApp check failed', plan: 'the plan failed' };
        lines.push(lastFailure?.day === day ? `Today: no list (${what[lastFailure.step] ?? 'failed'}: ${lastFailure.code}).` : 'Today: no list yet.');
      } else {
        const c = sql("SELECT COUNT(*) AS n, SUM(status = 'planned') AS p FROM reach_contacts WHERE plan_day = ? AND item_no IS NOT NULL").get(day);
        const noted = d.status === 'noted' ? ', note sent' : d.status === 'released' ? ', sending' : '';
        lines.push(`Today${d.dry === 1 ? ' (DRY RUN)' : ''}: ${d.status}${noted}, ${c.p ?? 0} of ${c.n ?? 0} still planned.`);
      }
      lines.push(...side.statusLines(t));
    } catch {
      lines.push('Today: unknown (the store did not answer).');
    }
    return reply(...lines);
  }

  return { tick, requestDry, skip, stop, statusText, vouch: side.vouch, onPurge: side.onPurge };
}
