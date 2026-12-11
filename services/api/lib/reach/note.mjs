/**
 * Bona Reach (2026-12-11 owner order; PR 1): the text of the owner's daily list note. Pure.
 *
 * The notes ledger (lib/owner-notes.mjs) renders it at send time from the day's reach_contacts rows, so a skip made
 * before the note goes shows in it, and nothing of it is ever stored as text. The first line is the ledger's alert
 * header (the poller knows Bona's own notes by it). One line per person:
 *
 *   3. Ahmed - buy house, Al Shati, <= 3.5M -> BONA-012 (82)
 *   7. (no name) - sell house, Obhur
 *
 * then the veto line (a real list) or the DRY RUN line. The owner's commands are the ones lib/owner-test.mjs takes.
 */

/** Said under a real list: what will happen and how to stop it (lib/reach/send.mjs releases it 2 h after the note). */
export const VETO_LINE = 'Sends start 2 h after this note, one at a time. Veto: #dana reach skip 3 7 / #dana reach stop.';
export const DRY_LINE = 'DRY RUN, nothing will be sent.';
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** One line of display text: controls, format marks (bidi overrides included) and line breaks gone, at most `max` characters. */
function plain(v, max) {
  if (typeof v !== 'string') return '';
  return Array.from(v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, max).join('');
}

/** 'Sat 12 Dec' for a 'YYYY-MM-DD' day. */
export function dayLabel(day) {
  const t = Date.parse(`${day}T12:00:00Z`);
  if (!Number.isFinite(t)) return String(day);
  const d = new Date(t);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/**
 * An amount in SAR as the owner reads it: 3.5M, 1.45M, 1.005M, 800K (to the thousand). `round` is the direction: a cap is
 * rounded down and a floor up, so the note never shows a budget wider than the one read (1,005,500 max is 1.005M).
 */
function amount(v, round = Math.round) {
  const k = round(v / 1e3);
  if (k >= 1000) return `${k / 1e3}M`;
  if (v >= 1e3) return `${k}K`;
  return String(Math.round(v));
}

/** A need's budget: '<= 3.5M', '>= 800K', '1M-2M', or ''. */
export function budgetText(need) {
  const ok = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  const lo = ok(need?.budgetMin) ? need.budgetMin : null;
  const hi = ok(need?.budgetMax) ? need.budgetMax : null;
  if (lo && hi) return lo === hi ? amount(hi) : `${amount(Math.min(lo, hi), Math.ceil)}-${amount(Math.max(lo, hi), Math.floor)}`;
  if (hi) return `<= ${amount(hi, Math.floor)}`;
  if (lo) return `>= ${amount(lo, Math.ceil)}`;
  return '';
}

const parse = (json) => {
  try {
    const v = JSON.parse(json);
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
};

/** One person's line. `row` is a reach_contacts row. */
export function listLine(row) {
  const need = parse(row.need);
  const name = plain(row.first_name, 30) || '(no name)';
  const kinds = (Array.isArray(need.kinds) ? need.kinds : []).map((k) => plain(k, 12)).filter(Boolean).join('/') || 'property';
  const district = plain(Array.isArray(need.districts) ? need.districts[0] : '', 30);
  const intent = plain(row.intent ?? need.intent, 10) || 'unknown';
  const parts = [`${intent} ${kinds}`];
  if (district) parts.push(district);
  let text;
  if (intent === 'sell') {
    text = parts.join(', ');
  } else {
    const budget = budgetText(need);
    if (budget) parts.push(budget);
    text = `${parts.join(', ')} -> ${plain(row.best_listing, 20) || '?'} (${Number.isFinite(row.score) ? row.score : '?'})`;
  }
  return `${row.item_no}. ${name} - ${text}${row.status === 'skipped' ? ' (skipped)' : ''}`;
}

/**
 * The note's lines after the header.
 * @param {{ day: string, dry: boolean, rows: object[] }} o  rows: the day's numbered rows, in item order
 */
export function reachListText({ day, dry, rows }) {
  const n = rows.length;
  const title = `Bona Reach${dry ? ' DRY RUN' : ''}, ${dayLabel(day)}: ${n} old TK lead${n === 1 ? '' : 's'}`;
  const lines = [title];
  if (!n) lines.push("No one fits today's stock.");
  for (const r of rows) lines.push(listLine(r));
  lines.push(dry ? DRY_LINE : VETO_LINE);
  return lines.join('\n');
}
