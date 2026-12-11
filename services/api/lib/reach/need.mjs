/**
 * Bona Reach (2026-12-11 owner order; PR 1): what an old TK lead asked for, as fields the matcher compares.
 *
 * TK's records say it in free text (an interest line, a budget line, up to five dated interest records, short
 * conversation notes), in Arabic, English or both. One model call (lib/brain.mjs reachNeed: strict JSON with enums,
 * the classifier model, prompts/reach-need.md) reads it into
 *   { intent: buy|invest|rent|sell|unknown, kinds: [house|apartment|land|building], districts: [], city,
 *     budgetMin, budgetMax, bedsMin, summary_en ≤80, summary_ar ≤80 }.
 *
 * Data minimisation first (WHY: the model needs the need, never the person): the lead's first name is replaced by
 * `[name]` wherever it appears, and lib/brain/minimise.mjs masks every phone, email, ID and account number; the
 * brain masks again before the clip. The phone goes to the brain only as the key of its safety id (hashed there).
 * Then one rule of this module's own (PR 133 Codex r1-r2 P0; minimise.mjs, which the live assistant uses, is left as
 * it is): a standalone run of 7 or 8 digits (separators as minimise joins them) is a phone too, `[phone]`: a Qatari or
 * Bahraini mobile, or a callback number typed without its 0, survives TK's 9+ digit scrub and minimise. Each field is
 * masked on its own, before the join. Only a budget field (TK's budget line, a record's budget) keeps a run that ends
 * in 000, as a price (1500000, 15000000: the budget is the need); in free text (the interest, the notes, a record's
 * type, location or requirements) every such run goes, a plain-digit price included ("call me at 55551000"). A date
 * stays anywhere (2026-11-29, 29/11/2026).
 *
 * The answer is cached in `reach_needs` per phone, with a hash of the text it was read from (and the reader's
 * version): an unchanged enquiry is never read twice, a changed one is read again. A run reads at most `perRun` new
 * enquiries (BONA_REACH_NEED_PER_RUN, default 200), newest contact first; the rest wait for the next run. Calls go
 * one at a time, and a run stops calling once the brain says it is off, out of budget or down (each later call
 * would fail the same way). A failure is null, never cached (the next run tries again), never thrown.
 *
 * Nothing here logs text or a phone: the run's journal line is counts only.
 */
import { createHash } from 'node:crypto';
import { minimise } from '../brain/minimise.mjs';

export const NEED_PER_RUN = 200;
/** Part of the cache key: a change to the prompt or to the text below bumps it, and every enquiry is read again. */
export const NEED_VERSION = 'reach-need-v1';
const INTENTS = new Set(['buy', 'invest', 'rent', 'sell', 'unknown']);
/** Brain codes after which no later call of the run can succeed (a timeout too: 200 slow calls would take 50 min). */
const STOP_CODES = new Set(['off', 'budget', 'quota', 'auth', 'down', 'rate', 'timeout']);
/** Between the groups of a short phone: what minimise joins on (spaces, dashes of any kind, `.`, `(`, `)`, `/`, `_`, format marks). */
const SHORT_SEP = String.raw`[\s\p{Pd}\u2212\p{Cf}.()/_]`;
/** 7 or 8 digits, standalone: no letter or digit before, no further digit group after. */
const SHORT_PHONE_RE = new RegExp(String.raw`(?<![\p{L}\p{N}])\d(?:${SHORT_SEP}{0,3}\d){6,7}(?!${SHORT_SEP}{0,3}\d)`, 'gu');
/** A date as minimise keeps it: yyyy-mm-dd or dd-mm-yyyy on one of `-./` (Gregorian or Hijri years). */
const DATE_SHAPE_RE = /^(?:(?:19|20|13|14)\d{2}([-./])\d{1,2}\1\d{1,2}|\d{1,2}([-./])\d{1,2}\2(?:19|20|13|14)\d{2})$/;

/**
 * The short-phone rule (see the header): applied after minimise, so every digit is ASCII by then.
 * @param {string} text  one field
 * @param {{ budget?: boolean }} [o]  budget: the field is a budget, where a run ending in 000 is a price and stays
 */
export function maskShortPhones(text, { budget = false } = {}) {
  return text.replace(SHORT_PHONE_RE, (m) => (DATE_SHAPE_RE.test(m) || (budget && /000$/.test(m.replace(/\D/g, ''))) ? m : '[phone]'));
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const line = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const isoDay = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : '');

/** `text` with the first name replaced by [name] wherever it stands as a word (any case). Two letters or fewer: left alone. */
function withoutName(text, firstName) {
  const name = line(firstName);
  if (Array.from(name).length < 3) return text;
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(name)}(?![\\p{L}\\p{N}])`, 'giu'), '[name]');
}

/**
 * The enquiry as the model reads it: the fields that carry a need, the name and every number-like detail taken out.
 * '' when there is nothing to read.
 * @param {object} c  a lib/reach/tk-source.mjs candidate
 */
export function enquiryText(c) {
  // One field as the model may read it: the name out, minimise, then the short-phone rule, each field on its own.
  const clean = (v, budget = false) => {
    const t = line(v);
    return t ? line(maskShortPhones(minimise(withoutName(t, c?.firstName)), { budget })) : '';
  };
  const parts = [];
  const add = (label, v, budget = false) => { const t = clean(v, budget); if (t) parts.push(`${label}: ${t}`); };
  add('Interest', c?.interest);
  add('Budget', c?.budget, true);
  add('Location', c?.location);
  const records = (Array.isArray(c?.interests) ? c.interests : []).map((r) => {
    const fields = ['intent', 'type', 'location', 'budget', 'bedrooms', 'size', 'requirements']
      .map((k) => [k, clean(r?.[k], k === 'budget')]).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`);
    if (!fields.length) return '';
    const day = isoDay(r?.at);
    return `- ${day ? `${day}: ` : ''}${fields.join('; ')}`;
  }).filter(Boolean);
  if (records.length) parts.push(`Records (newest first):\n${records.join('\n')}`);
  add('Notes (newest first)', c?.memory);
  return parts.join('\n');
}

/** The cache key of a text: sha256 of the reader's version and the text, hex. */
export const sourceHash = (text) => createHash('sha256').update(`${NEED_VERSION}\n${text}`).digest('hex');

/** A cached need as stored, or null when the row is not one (a hand edit, an older shape). */
function parseNeed(json) {
  try {
    const n = JSON.parse(json);
    return n && typeof n === 'object' && INTENTS.has(n.intent) && Array.isArray(n.kinds) && Array.isArray(n.districts) ? n : null;
  } catch {
    return null;
  }
}

/**
 * @param {object} deps
 * @param {object} deps.store  openDb()
 * @param {object} deps.brain  lib/brain.mjs (or the fake): reachNeed({ key, text }) → { need } | { error }
 * @param {number} [deps.perRun]  new calls a run may make (default 200)
 * @param {() => number} [deps.now]
 * @param {(o: object) => void} [deps.log]
 */
export function createNeeds({ store, brain, perRun = NEED_PER_RUN, now = Date.now, log = () => {} } = {}) {
  const db = store.db;
  const getRow = db.prepare('SELECT src_hash, need FROM reach_needs WHERE tk_key = ?');
  const putRow = db.prepare(`INSERT INTO reach_needs (tk_key, src_hash, need, created) VALUES (?, ?, ?, ?)
                             ON CONFLICT(tk_key) DO UPDATE SET src_hash = excluded.src_hash, need = excluded.need, created = excluded.created`);

  /**
   * One candidate's need: the cached one when the text is unchanged, else one call when the run allows it.
   * @param {object} c  a candidate
   * @param {{ calls: number, stopped: string|null, hits: number, failed: number, capped: number }} [run]
   */
  async function needFor(c, run = newRun()) {
    try {
      const text = enquiryText(c);
      if (!text || typeof c?.phone !== 'string') return null;
      const hash = sourceHash(text);
      const row = getRow.get(c.phone);
      if (row && row.src_hash === hash) {
        const cached = parseNeed(row.need);
        if (cached) { run.hits += 1; return cached; }
      }
      if (run.stopped || run.calls >= perRun) { run.capped += 1; return null; }
      run.calls += 1;
      let res;
      try { res = await brain.reachNeed({ key: c.phone, text }); } catch { res = { error: 'bad_response' }; }
      const need = res && typeof res === 'object' && res.need && typeof res.need === 'object' && INTENTS.has(res.need.intent) ? res.need : null;
      if (!need) {
        run.failed += 1;
        if (STOP_CODES.has(res?.error)) run.stopped = res.error;
        return null;
      }
      putRow.run(c.phone, hash, JSON.stringify(need), now());
      return need;
    } catch {
      run.failed += 1;
      return null;
    }
  }

  const newRun = () => ({ calls: 0, stopped: null, hits: 0, failed: 0, capped: 0 });

  /**
   * Every candidate's need (or null), newest contact first, one run: at most `perRun` new calls in all.
   * @param {object[]} candidates
   * @param {object} [stats]  filled with the run's counts ({ calls, failed, hits, capped, stopped }) for the planner
   * @returns {Promise<Map<string, object|null>>} phone → need, in the order read
   */
  async function needsFor(candidates, stats = null) {
    const run = newRun();
    const list = [...(Array.isArray(candidates) ? candidates : [])].sort((a, b) => (b?.lastInboundTs ?? 0) - (a?.lastInboundTs ?? 0));
    const out = new Map();
    for (const c of list) {
      if (typeof c?.phone !== 'string' || out.has(c.phone)) continue;
      out.set(c.phone, await needFor(c, run));
    }
    log({ evt: 'reach.needs', candidates: out.size, hits: run.hits, calls: run.calls, failed: run.failed, capped: run.capped, stopped: run.stopped });
    if (stats && typeof stats === 'object') Object.assign(stats, { calls: run.calls, failed: run.failed, hits: run.hits, capped: run.capped, stopped: run.stopped });
    return out;
  }

  return { needFor, needsFor };
}
