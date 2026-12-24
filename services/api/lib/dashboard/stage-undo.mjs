/**
 * Undo of a stage move made on the dashboard. A move is queued for the ad platforms (lib/fanout.mjs), and a platform cannot be told
 * that a sale was a slip of the finger: moving the lead back would only add a second event. So the queue holds a move for
 * STAGE_HOLD_MS, and until then its maker can take it back whole: stage, date, value, history, event and queue (db.undoStage).
 *
 * What was there before a move is kept in memory only. After a restart Undo says that it is too late, which is true.
 */
import { STAGE_HOLD_MS } from '../fanout.mjs';

export function createStageUndo({ db, now }) {
  /** lead_id → its last move here. */
  const moves = new Map();
  const drop = (t) => { for (const [id, m] of moves) if (t - m.at >= STAGE_HOLD_MS) moves.delete(id); };

  return {
    /** `before`: the lead's row as it was; `eventId`: null when nothing was queued (the stage was saved again). */
    remember({ before, stage, userId, historyId, eventId, at }) {
      drop(at);
      moves.set(before.lead_id, { before, stage, userId, historyId, eventId, at });
    },
    /** True when the move `from` → `stage` was this person's, is still the last one, and is taken back. `from` may be missing (old pages have no Undo). */
    take(leadId, { userId, stage, from }) {
      const t = now();
      drop(t);
      const m = moves.get(leadId);
      if (!m || m.userId !== userId || m.stage !== stage || (from && m.before.stage !== from)) return false;
      moves.delete(leadId);
      return db.undoStage({ leadId, historyId: m.historyId, eventId: m.eventId, before: m.before, now: t });
    },
  };
}
