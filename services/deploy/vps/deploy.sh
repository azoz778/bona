#!/usr/bin/env bash
# Run ON THE VPS (or: ssh hermes-vps bash /opt/bona/services/deploy/vps/deploy.sh). bona-auto-deploy.timer runs it
# too, through auto-deploy.sh, when main has new code (services/README.md, "The automatic deploy").
# One deploy at a time: the deploy lock (~/bona-data/deploy/deploy.lock, lib.sh DEPLOY_LOCK) is shared by hand and
# automatic deploys, and a second deploy stops at once, with a message, and touches nothing: the one that runs already
# deploys the head of main, so waiting for it would only repeat its tests, snapshot and restart.
# Pause the repo-sync timer, pull main, run the API test suite with the pinned node, snapshot the
# database, restart the unit, wait for /health; on exit — whatever happened in between — the timer
# starts again IF it was active when this script began (a timer the owner had paused stays paused).
# ~/bona-data/deploy/repo-sync-paused marks the pause until the timer runs again: a deploy killed with SIGKILL (no
# EXIT trap) leaves it, and the next deploy starts the timer at its end, as if it had been active (or the next
# bona-auto-deploy run that deploys nothing starts it; lib.sh repo_sync_left_paused).
# Tests failing, or the snapshot failing = the running service is left untouched.
# An automatic deploy (BONA_DEPLOY_BY=auto) looks again, before the snapshot and before the restart, that bona-api is
# still enabled and not stopped: a person may have stopped it meanwhile (a snapshot restore copies over bona.db; a
# move back to the PC disables it). Then it stops there (step check) and does not start it. A hand deploy restarts.
# Just before the restart the new commit goes to ~/bona-data/deploy/started-commit (step prepare): from then on
# bona-api may run it. Only after /health passed: that commit goes to ~/bona-data/deploy/deployed-commit,
# started-commit is deleted (step record), and one line goes to ~/bona-data/deploy/history (step history): UTC time,
# from, to, hand or auto, snapshot file name. A failed restart or health check leaves started-commit in place
# (auto-deploy.sh then does not retry that code), and never a rollback.
# Both commit files are written whole, then renamed into place (lib.sh write_commit).
# The last line printed is for auto-deploy.sh (and says the same as the lines above it):
#   deploy-result ok from=<commit|unknown> to=<commit> snapshot=<file|unknown> repo_sync=<…>
#   deploy-result failed step=<start|lock|pause|pull|tests|check|snapshot|prepare|restart|health|record|history>
#     from=… to=… snapshot=… repo_sync=<…>
# repo_sync: resumed (the timer runs again), NOT-resumed (it was paused and did not start again) or untouched.
# The snapshot (db-snapshot.mjs, PR-INFRA 2026-11-27): a VACUUM INTO copy of ~/bona-data/bona.db,
# 0600 and integrity-checked, in ~/bona-data/release-backups/bona-deploy-<UTC time>.db, taken before
# the restart because the new code applies its schema migrations at start; the newest 5 are kept, and
# every snapshot there older than 30 days (any label, a hand-made pre-v8 copy too) is deleted
# (--max-age-days 30: the copies hold conversations the live database has deleted since), and so is
# a temp copy a killed run left (.bona-<label>-<UTC time>.db.<pid>.<hex>.partial) older than 1 day.
# The units are SYSTEM units (lib.sh: BONA_UNIT_DIR, the userns restriction on Ubuntu 24.04), so
# every systemctl/journalctl here goes through $VPS_SYSTEMCTL / $VPS_JOURNALCTL (sudo -n …).
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$HERE/lib.sh"

# hand, or auto when auto-deploy.sh runs this (it sets BONA_DEPLOY_BY=auto); the history line says which.
BY=hand
[ "${BONA_DEPLOY_BY:-}" = auto ] && BY=auto
STEP=start
FROM=""   # the commit the last deploy recorded (read once the lock is held); empty = unknown
TO=""
SNAPSHOT=""
TIMER_WAS_ACTIVE=0
REPO_SYNC=untouched
resume_timer() {
  [ "$TIMER_WAS_ACTIVE" = 1 ] || return 0
  if $VPS_SYSTEMCTL start bona-repo-sync.timer; then
    rm -f "$REPO_SYNC_PAUSED"
    REPO_SYNC=resumed
  else
    REPO_SYNC=NOT-resumed
    warn "bona-repo-sync.timer did not start again — run: $VPS_SYSTEMCTL start bona-repo-sync.timer"
  fi
}
finish() {
  local rc=$?
  resume_timer
  if [ "$rc" = 0 ]; then
    printf 'deploy-result ok from=%s to=%s snapshot=%s repo_sync=%s\n' "${FROM:-unknown}" "$TO" "${SNAPSHOT:-unknown}" "$REPO_SYNC"
  else
    printf 'deploy-result failed step=%s from=%s to=%s snapshot=%s repo_sync=%s\n' "$STEP" "${FROM:-unknown}" "${TO:-unknown}" "${SNAPSHOT:-unknown}" "$REPO_SYNC"
  fi
}
# still_wanted → 0 when a hand deploy, or when bona-api is still enabled here and running, starting, reloading or
# failed (a bad start gets its fix). It refuses inactive, deactivating (a person stops it right now) and no answer:
# an automatic deploy must not start an API that a person stopped or disabled while it ran (a restore, a move back
# to the PC).
still_wanted() {
  [ "$BY" = auto ] || return 0
  [ "$($VPS_SYSTEMCTL is-enabled bona-api.service 2>/dev/null)" = enabled ] || return 1
  case "$($VPS_SYSTEMCTL is-active bona-api.service 2>/dev/null)" in
    active | activating | reloading | failed) return 0 ;;
    *) return 1 ;;
  esac
}
STOPPED_MSG="bona-api was stopped or disabled while this deploy ran (a snapshot restore, or a move back to the PC): this deploy stops here and does NOT start it"

# Armed first: a `die` exits through it, and so does a signal (Ctrl-C, a lost ssh session, the unit's timeout).
trap finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

need git; need systemctl; need curl; need sudo; need flock
[ -x "$NODE_BIN/node" ] || die "node $NODE_VERSION missing — run install-vps.sh"

STEP=lock
install -d -m 700 "$DEPLOY_STATE_DIR"
# auto-deploy.sh holds the lock already and passes it down on fd 9: the same open file, so the flock below succeeds
# at once. A hand run opens the file here.
[ /proc/self/fd/9 -ef "$DEPLOY_LOCK" ] || exec 9>>"$DEPLOY_LOCK"
flock -n 9 || die "another deploy is running (by hand, or bona-auto-deploy: $VPS_SYSTEMCTL status bona-auto-deploy). Nothing was done. When it has finished, $DEPLOY_HISTORY says what it deployed."
FROM=$(commit_in "$DEPLOYED_FILE")
# What bona-api runs until the restart: an unconfirmed start of an earlier deploy, else the recorded commit.
RUNNING=$(commit_in "$STARTED_FILE")
RUNNING=${RUNNING:-$FROM}
RUNNING=${RUNNING:0:7}
RUNNING=${RUNNING:-the code it runs now}
# A deploy that was killed left bona-repo-sync.timer stopped: this one starts it at its end, as if it had been active
# (not now: a pull it would start could be stopped by the pause below in the middle of writing files).
if repo_sync_left_paused; then
  TIMER_WAS_ACTIVE=1
  ok "bona-repo-sync.timer was left stopped by a deploy that was killed: it starts again when this deploy ends"
fi

STEP=pause
say "Pause bona-repo-sync.timer"
# The timer's own `git pull` must not collide with this one (or run mid-test): stop the timer AND
# its service (a pull already in flight) now, and start the timer again on exit — the EXIT trap
# also runs after a `die` — but only if it was active to begin with: deploy.sh must not switch on
# a timer the owner paused, nor one the cutover has not enabled yet.
# The marker first: a deploy killed after the stop leaves it, and the next one starts the timer again.
if $VPS_SYSTEMCTL is-active --quiet bona-repo-sync.timer; then : > "$REPO_SYNC_PAUSED"; TIMER_WAS_ACTIVE=1; fi
$VPS_SYSTEMCTL stop bona-repo-sync.timer bona-repo-sync.service
if [ "$TIMER_WAS_ACTIVE" = 1 ]; then ok "paused until this script exits"; else ok "was not active; it stays off"; fi

STEP=pull
say "Pull"
# The checkout can be ahead of the running API (the timer pulls code too), so "live" is the recorded commit, not HEAD.
before=$(git -C "$BONA_VPS_REPO" rev-parse --short HEAD)
git -C "$BONA_VPS_REPO" pull --ff-only --quiet 9>&-   # 9>&-: a gc that git leaves running must not keep the lock
TO=$(git -C "$BONA_VPS_REPO" rev-parse HEAD)
live=${FROM:0:7}
ok "checkout $before -> ${TO:0:7}; live until now: ${live:-unknown}"

STEP=tests
say "Tests"
# 9>&-: nothing the tests leave behind may keep the deploy lock.
( cd "$BONA_VPS_REPO/services" && "$NODE_BIN/node" --test api/test/*.test.mjs ) 9>&- || die "tests failed — service NOT restarted (still on $RUNNING)"
ok "tests green"

STEP=check
still_wanted || die "$STOPPED_MSG"
STEP=snapshot
say "Snapshot bona.db"
snap=$("$NODE_BIN/node" "$HERE/db-snapshot.mjs" --db "$DATA_DIR/bona.db" --out "$DATA_DIR/release-backups" --label deploy --keep 5 --max-age-days 30 9>&-) \
  || { [ -z "${snap:-}" ] || printf '%s\n' "$snap"; die "database snapshot failed — service NOT restarted (still on $RUNNING)"; }
printf '%s\n' "$snap"
# "ok snapshot <dir>/bona-deploy-<UTC time>.db (…)" → the file name
SNAPSHOT=$(printf '%s\n' "$snap" | awk '$1 == "ok" && $2 == "snapshot" { n = split($3, p, "/"); print p[n]; exit }')

STEP=check
still_wanted || die "$STOPPED_MSG"
STEP=prepare
write_commit "$STARTED_FILE" "$TO"
STEP=restart
say "Restart bona-api"
$VPS_SYSTEMCTL restart bona-api.service
STEP=health
health() { curl -fsS "http://127.0.0.1:$BONA_VPS_PORT/health" | grep -q '"ok":true'; }
wait_for 30 1 health || { $VPS_JOURNALCTL -u bona-api -n 30 --no-pager || true; die "bona-api did not become healthy"; }
curl -sS "http://127.0.0.1:$BONA_VPS_PORT/health"; echo

STEP=record
# Only now: the commit is live and healthy.
write_commit "$DEPLOYED_FILE" "$TO"
rm -f "$STARTED_FILE"
STEP=history
printf '%s %s %s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${FROM:-unknown}" "$TO" "$BY" "${SNAPSHOT:-unknown}" >> "$DEPLOY_HISTORY"
STEP=done
ok "deployed ${TO:0:7} (recorded in $DEPLOYED_FILE and $DEPLOY_HISTORY)"
