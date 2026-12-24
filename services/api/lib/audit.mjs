/**
 * Who did what on the dashboard (2026-09-27 design §3.1). Append-only; never a code,
 * never message text. A write that fails to be audited is logged, not thrown: the
 * owner's action already happened, and refusing to show it would only hide it.
 * The inbox actions carry no text and no number either: a reply is audited with its
 * send status, a handler change with the user it went to.
 *
 * `inbox_move` and `inbox_out` also stand for the owner's real-estate chats to check (D17):
 * *Move to Bona inbox* is `inbox_move` with the candidate as `target` (`CND-…`) and the lead
 * it became as `meta.lead_id`; *Not a client* is `inbox_out` with the candidate as `target`.
 * On a lead both have the lead (`LEAD-…`) as `target`. So the id's prefix tells the two
 * apart, and a lead's whole history is its `target` rows plus `inbox_move` rows whose
 * `meta.lead_id` is that lead.
 */
import { newId } from './db.mjs';

export const AUDIT_ACTIONS = [
  'login', 'logout', 'code_request', 'link_signin', 'link_approve', 'passkey_add', 'passkey_remove',
  // Easy staff sign-in (2026-12-13 easy-staff-sign-in design §4-§9): ids, providers and counts only, never an email.
  'identity_link', 'identity_remove', 'oauth_unknown', 'qr_approve', 'alert_signout', 'session_signout', 'signin_emails',
  'team_add', 'team_deactivate', 'team_reactivate', 'team_role',
  'never_add', 'never_remove', 'setting', 'stop_all', 'limit',
  // `stage_undo` (page Pipeline): a move taken back by its maker; meta the stage the lead has again and the one it left.
  'stage', 'stage_undo', 'note', 'lead_task',
  'reply_sent', 'inbox_move', 'inbox_out', 'inbox_add', 'handler', 'dana_chat',
  // The owner's delete on the Calls page (2026-12-13): target the call id, meta the scope and counts, never a number.
  'call_delete',
  // The Call button (2026-12-18 design §4.2): target the lead or call id, meta how and the last 4 digits only, never a number.
  'dial',
  // A spend save on the Spend page (LOW wave bona-1-P11): target `day:platform`, meta the amount in SAR.
  'spend',
];

export function createAudit(store, { now = () => Date.now(), log = () => {} } = {}) {
  const insert = store.db.prepare('INSERT INTO audit_log (id, ts, user_id, action, target, meta) VALUES (?,?,?,?,?,?)');
  // Ties on `ts` (two actions in one millisecond, or an injected clock) fall back to
  // insertion order: `id` ends in random characters, so it cannot order them.
  const latest = store.db.prepare('SELECT * FROM audit_log ORDER BY ts DESC, rowid DESC LIMIT ?');

  function record({ userId = null, action, target = null, meta = null } = {}) {
    if (!AUDIT_ACTIONS.includes(action)) throw new TypeError(`unknown audit action: ${action}`);
    try {
      insert.run(newId('AUD'), now(), userId, action, target == null ? null : String(target), meta == null ? null : JSON.stringify(meta));
    } catch (err) {
      log({ level: 'error', evt: 'audit.failed', action, error: String(err?.message ?? err).slice(0, 200) });
    }
  }

  function recent(limit = 50) {
    return latest.all(Math.max(1, Math.min(500, Number(limit) || 50))).map((r) => {
      let meta = null;
      try { meta = r.meta ? JSON.parse(r.meta) : null; } catch { meta = null; }
      return { ...r, meta };
    });
  }

  return { record, recent };
}
