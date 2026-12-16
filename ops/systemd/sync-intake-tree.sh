#!/usr/bin/env bash
# Daily job for the intake checkout (~/bona-intake), run by bona-intake-sync.service. It never moves
# the tree: it fetches, and when origin/main has a commit the tree does not run yet, it try-restarts
# bona-intake. The unit's own start-up (sync-publish-tree.sh, guard, deps) then moves the tree while
# the daemon is stopped, so new code is never half in place under a running daemon.
# Order: fetch first, then the lock check, then try-restart at once, so only milliseconds pass
# between the check and the restart. The lock is $BONA_DATA/intake.lock, JSON from
# services/intake/lib/lock.mjs ({"pid":N,"label":...,"at":...}); a live pid = a publish in its repo
# phase: "busy", exit 0, and the tree stays behind, so the 05:30 run (or tomorrow's) tries again.
# A lock older than 6 h is stale even with a live-looking pid (a recycled pid after a reboot), the
# same ceiling as lock.mjs (LOCK_CEILING_MS).
# Only a RUNNING intake is restarted: a stopped or failed unit stays as it is, and a unit still
# starting is never cut (its own start-up is moving the tree; a restart could stop that checkout
# half-way and leave a dirty tree that every later start refuses).
# The lock does not cover a job in its AI step; a restart then is the normal SIGTERM path (the
# daemon waits up to 40 s for the job in flight; unfinished PDF and video jobs stay queued in the
# state file and are replayed on start). `try-restart` never starts a stopped unit.
# A failed fetch or local edits in the tree: exit 1 (the service retries a failed run, then stays
# failed, so it shows in `systemctl --user --failed`).
set -u
main() {
  tree="${1:-$HOME/bona-intake}"
  data="${BONA_DATA:-$HOME/bona-data}"
  say() { echo "bona-intake-sync: $*"; }
  [ -e "$tree/.git" ] || { say "$tree is not a git worktree — run ops/systemd/install-intake.sh"; return 1; }
  git -C "$tree" diff --quiet HEAD -- 2>/dev/null || { say "$tree has local modifications to tracked files; the intake start-up refuses it — git -C $tree status"; return 1; }
  git -C "$tree" fetch --quiet origin main || { say "fetch failed — nothing changed"; return 1; }
  head="$(git -C "$tree" rev-parse HEAD)" || return 1
  want="$(git -C "$tree" rev-parse refs/remotes/origin/main)" || return 1
  if [ "$head" = "$want" ]; then say "already at origin/main (${want:0:9}) — no restart"; return 0; fi
  lock="$data/intake.lock"
  if [ -s "$lock" ] && [ -z "$(find "$lock" -mmin +360 2>/dev/null)" ]; then
    pid="$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\([0-9]\{1,10\}\).*/\1/p' "$lock" 2>/dev/null | head -n 1)"
    if [ -z "$pid" ] || kill -0 "$pid" 2>/dev/null; then say "intake holds its lock (a job is in its repo phase) — no restart, the next run tries again"; return 0; fi
  fi
  state="$(systemctl --user is-active bona-intake.service 2>/dev/null)" || { say "intake is not running (${state:-unknown}) — no restart; its next start moves the tree"; return 0; }
  # --no-block: queue the restart and finish; the intake's own start-up (up to 15 min with a deps refresh) is its business.
  systemctl --user --no-block try-restart bona-intake.service || { say "try-restart failed"; return 1; }
  say "${head:0:9} -> ${want:0:9}: restart requested (the unit start-up moves the tree)"
}
main "$@"
exit $?
