#!/usr/bin/env bash
# Run ON THE VPS by bona-auto-deploy.timer every 5 minutes (a system unit, as the service user): when main has new
# code for bona-api, deploy it with deploy.sh and tell the owner on Telegram (services/README.md, "The automatic
# deploy"). No Claude session needed.
#   OFF: sudo -n systemctl disable --now bona-auto-deploy.timer
#   ON:  sudo -n systemctl enable --now bona-auto-deploy.timer
# Each run:
#   1. takes the deploy lock without waiting (the one deploy.sh and install-vps.sh take, lib.sh DEPLOY_LOCK); a deploy
#      that runs already (by hand, or install-vps.sh) = exit 0, the next tick looks again. A lock held for more than an
#      hour (a hand deploy that hangs) is told once;
#   2. sends the messages an earlier run could not send (spool/), and settles a run that ended without reading its
#      result (killed, timed out, the server restarted). A run that does not start deploy.sh also starts
#      bona-repo-sync.timer again when a killed deploy left it stopped (lib.sh repo_sync_left_paused);
#   3. fetches main, within 2 minutes (failing for more than an hour, an expired key for example, is told once) and compares it with the code bona-api runs: the commit of started-commit when a deploy restarted
#      the API on it and /health never confirmed it, else the commit of deployed-commit (lib.sh, "Deploys"). Nothing
#      to do (exit 0, no output) when nothing bona-api loads changed between the two (lib.sh RESTART_PATHS: the
#      intake's listings commits, site pages, docs and tests change nothing it runs; it re-reads the listings itself);
#   4. never retries a code that was started and not confirmed healthy (restart, health or record failed, or a deploy
#      was killed after the restart): exit 1 until main has other code (a fix, or a revert), or a hand deploy passes.
#      Every try takes a snapshot and only the newest 5 are kept, so retries would push out the copy taken before
#      that code's migrations. And there is no rollback: the owner is told, and decides;
#   5. deploys nothing while bona-api is not enabled here (rolled back to the PC) or is stopped (a snapshot restore);
#   6. tries a code that failed before its restart (pull, tests, snapshot) at most 3 times, then once an hour, until
#      main has other code (lib.sh CAP_PATHS: also a fix to the tests or to the deploy scripts); `rm
#      ~/bona-data/deploy/attempts` gives it a try now;
#   7. runs deploy.sh (BONA_DEPLOY_BY=auto) with its whole output in ~/bona-data/deploy/logs/<UTC time>-<commit>.log
#      (the newest 30 are kept), then sends ONE message: live, with the way back and the snapshot; or the step that
#      failed, whether the API still runs the OLD code or is on the NEW code and NOT healthy, and the log. The same
#      failure of the same code is told once, not on every try.
# Exit 0 = nothing to do, or deployed; anything else = not deployed (the unit shows failed).
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$HERE/lib.sh"
need git; need flock; need timeout

# The tests point these two at stand-ins.
DEPLOY_SH=${BONA_DEPLOY_SH:-$HERE/deploy.sh}
SEND=${BONA_TELEGRAM_SEND:-$HERE/telegram-send.sh}
ATTEMPTS="$DEPLOY_STATE_DIR/attempts"   # one line: CODE TRIES STATE TIME TARGET LOG
LOG_DIR="$DEPLOY_STATE_DIR/logs"
SPOOL="$DEPLOY_STATE_DIR/spool"         # messages Telegram has not taken yet, one file each, oldest name first
TOLD="$DEPLOY_STATE_DIR/told"           # the failure keys already told, one per line
MAX_TRIES=3
KEEP_LOGS=30

LOCK_BUSY="$DEPLOY_STATE_DIR/lock-busy-since"         # when this timer first found the lock held (gone once free)
FETCH_FAILING="$DEPLOY_STATE_DIR/fetch-failing-since"  # when the fetch of main first failed (gone once it works)
HOUR=3600
# git has no limit of its own: a fetch that stalls after it connected would hang until the unit's time-out (30 min),
# holding the lock and never counted as a failure. Past this limit (seconds) it is a fetch that failed.
FETCH_TIMEOUT=${BONA_FETCH_TIMEOUT:-120}

short() { if [[ ${1:-} =~ ^[0-9a-f]{40}$ ]]; then printf '%s' "${1:0:7}"; else printf 'unknown'; fi; }
# subject COMMIT → its subject line, at most 80 characters
subject() {
  local LC_ALL=C.UTF-8 s
  s=$(git -C "$BONA_VPS_REPO" log -1 --format=%s "$1" 2>/dev/null) || s="?"
  printf '%s' "${s:0:80}"
}
# changed A B → 0 when something bona-api loads differs between commits A and B (or git cannot tell)
changed() { ! git -C "$BONA_VPS_REPO" diff-tree --quiet -r "$1" "$2" -- "${RESTART_PATHS[@]}" 2>/dev/null; }
# same_code A B → 0 when nothing a deploy runs or bona-api loads differs between A and B (the cap of tries)
same_code() { git -C "$BONA_VPS_REPO" diff-tree --quiet -r "$1" "$2" -- "${CAP_PATHS[@]}" 2>/dev/null; }
# first_seen FILE → the time (seconds) a condition was first seen, kept in FILE until the caller deletes it. Each
# sighting touches FILE; one not touched for 15 minutes is an earlier episode (this timer was off meanwhile, or the
# fault went away and came back), and a new one starts now.
first_seen() {
  local t=""
  if [ -n "$(find "$1" -maxdepth 0 -mmin -15 2>/dev/null)" ]; then read -r t < "$1" || true; fi
  if [[ $t =~ ^[0-9]+$ ]]; then touch "$1" || true; else t=$(date +%s); printf '%s\n' "$t" > "$1" || true; fi
  printf '%s' "$t"
}
utc() { date -u -d "@$1" +%Y-%m-%dT%H:%MZ; }

# flush → sends what waits in the spool, oldest first, and stops at the first message Telegram does not take (the
# next run tries again). One that waited more than a day is dropped, with a line in the journal. Never fails the run.
flush() {
  local f
  find "$SPOOL" -maxdepth 1 -type f -mmin +1440 -printf 'dropped a message that could not be sent for a day: %f\n' -delete 2>/dev/null || true
  for f in "$SPOOL"/*; do
    [ -f "$f" ] || continue
    if "$SEND" < "$f" > /dev/null 9>&-; then rm -f "$f"; else echo "Telegram did not take $(basename "$f"); kept for the next run"; return 0; fi
  done
}
# queue NAME TEXT → into the spool, then flush. tell KEY TEXT → the same, once per KEY ever.
queue() {
  printf '%s\n' "$2" > "$SPOOL/$(date -u +%Y%m%dT%H%M%SZ)-$1" || { warn "could not keep the message $1"; return 0; }
  flush
}
tell() {
  if grep -qxF -- "$1" "$TOLD" 2>/dev/null; then return 0; fi
  printf '%s\n' "$1" >> "$TOLD" || true
  queue "$1" "$2"
}
# tell_repo_sync → bona-repo-sync.timer did not start again (after a deploy, or a repair below): its own message, at
# most once a day (UTC), whichever deploy or repair found it.
tell_repo_sync() {
  tell "repo-sync-$(date -u +%Y%m%d)" "Bona API: bona-repo-sync.timer did NOT start again after a deploy, so new listings do not reach the API until it runs: sudo -n systemctl start bona-repo-sync.timer"
}
# heal_repo_sync → a killed deploy left bona-repo-sync.timer stopped (lib.sh repo_sync_left_paused): start it, delete
# the marker, say so. Only on a run that does not start deploy.sh (deploy.sh starts it at its own end).
heal_repo_sync() {
  repo_sync_left_paused || return 0
  if $VPS_SYSTEMCTL start bona-repo-sync.timer; then
    rm -f "$REPO_SYNC_PAUSED"
    ok "started bona-repo-sync.timer again: a deploy that was killed had left it stopped"
  else
    warn "bona-repo-sync.timer was left stopped by a deploy that was killed, and did not start — run: $VPS_SYSTEMCTL start bona-repo-sync.timer"
    tell_repo_sync
  fi
}

read_attempts() {
  A_CODE="" A_TRIES=0 A_STATE="" A_TIME=0 A_TARGET="" A_LOG=""
  if [ -r "$ATTEMPTS" ]; then read -r A_CODE A_TRIES A_STATE A_TIME A_TARGET A_LOG < "$ATTEMPTS" || true; fi
  [[ $A_CODE =~ ^[0-9a-f]{40}$ ]] || A_CODE=""
  [[ $A_TRIES =~ ^[0-9]+$ ]] || A_TRIES=0
  [[ $A_TIME =~ ^[0-9]+$ ]] || A_TIME=0
}
save_attempts() { printf '%s %s %s %s %s %s\n' "$@" > "$ATTEMPTS.tmp" && mv -f "$ATTEMPTS.tmp" "$ATTEMPTS"; }

# outcome LOG CODE TRIES TIME TARGET → reads the result line deploy.sh printed last into LOG, tells the owner and
# records the try. 0 = deployed.
outcome() {
  local log=$1 code=$2 tries=$3 time=$4 target=$5 line step from to snapshot what old note
  line=$(grep '^deploy-result ' "$log" 2>/dev/null | tail -n 1) || line=""
  kv() { if [[ $line =~ (^|\ )$1=([^ ]*) ]]; then printf '%s' "${BASH_REMATCH[2]}"; fi; }
  from=$(kv from); to=$(kv to); snapshot=$(kv snapshot)
  [[ $to =~ ^[0-9a-f]{40}$ ]] || to=$target
  what="${to:0:7} \"$(subject "$to")\""
  if [[ $line == "deploy-result ok "* ]]; then
    rm -f "$ATTEMPTS"
    queue "live-$to" "Bona API live: $what (was $(short "$from")). Way back: revert on main. Snapshot: ${snapshot:-unknown}."
    if [ "$(kv repo_sync)" = NOT-resumed ]; then tell_repo_sync; fi
    return 0
  fi
  step=$(kv step)
  case ${line:+$step} in
    check)
      old=$(commit_in "$STARTED_FILE")
      what="Bona API deploy of $what stopped before the restart: bona-api was stopped or disabled while it ran (a snapshot restore, or a move back to the PC), so it was NOT restarted and keeps the OLD code ($(short "${old:-$from}")). It deploys when bona-api is enabled and running again. Log: $log" ;;
    start | lock | pause | pull | tests | snapshot | prepare)
      # Not restarted: the API runs what it ran before, the code of an earlier deploy that /health never confirmed
      # (started-commit) if there is one, else the live commit.
      old=$(commit_in "$STARTED_FILE")
      note=${old:+, started by an earlier deploy and NOT confirmed healthy}
      what="Bona API deploy FAILED at $step for $what. The API still runs the OLD code ($(short "${old:-$from}")$note). It tries again ($MAX_TRIES times, then once an hour) until main has new code. Log: $log" ;;
    restart)
      what="Bona API deploy FAILED at restart for $what. systemd did not restart it: the API may be on the NEW code or down, and is NOT healthy. No rollback and no retry of this code: revert on main, or fix it on main. Snapshot before it: ${snapshot:-unknown}. Log: $log" ;;
    health)
      what="Bona API deploy FAILED at health for $what. The API is on the NEW code and is NOT healthy. No rollback and no retry of this code: revert on main, or fix it on main. Snapshot before it: ${snapshot:-unknown}. Log: $log" ;;
    record)
      what="Bona API $what is live and healthy, but deploy.sh could not record it in $DEPLOYED_FILE. No retry of this code. Log: $log" ;;
    history)
      what="Bona API live: $what (was $(short "$from")), healthy and recorded in $DEPLOYED_FILE, but its line could not be added to $DEPLOY_HISTORY (the disk is full?). Way back: revert on main. Snapshot: ${snapshot:-unknown}. Log: $log" ;;
    *)
      # No result line: the run was killed. Whether the API was restarted on the new code, started-commit says.
      step=unknown
      if [ -n "$(commit_in "$STARTED_FILE")" ] && ! changed "$(commit_in "$STARTED_FILE")" "$to"; then
        what="Bona API deploy of $what ended without a result (killed, timed out, or the server restarted) after the restart: the API may be on the NEW code and NOT healthy. No retry of this code. Log: $log"
      else
        what="Bona API deploy of $what ended without a result (killed, timed out, or the server restarted) before the restart: the API still runs the OLD code. It tries again ($MAX_TRIES times, then once an hour). Log: $log"
      fi ;;
  esac
  save_attempts "$code" "$tries" "failed:$step" "$time" "$target" "$log"
  tell "fail-$code-$step" "$what"
  if [ "$(kv repo_sync)" = NOT-resumed ]; then tell_repo_sync; fi
  return 1
}

prune_logs() {
  local f
  for f in $(find "$LOG_DIR" -maxdepth 1 -type f -regextype posix-extended -regex '.*/[0-9]{8}T[0-9]{6}Z-[0-9a-f]{7}\.log' -printf '%f\n' | sort | head -n -"$KEEP_LOGS"); do
    rm -f "$LOG_DIR/$f"
  done
}

install -d -m 700 "$DEPLOY_STATE_DIR" "$LOG_DIR" "$SPOOL"
exec 9>>"$DEPLOY_LOCK"
if ! flock -n 9; then
  # Another deploy holds it. Only this timer writes these files and its runs never overlap (a oneshot unit).
  since=$(first_seen "$LOCK_BUSY")
  if [ $(($(date +%s) - since)) -gt "$HOUR" ]; then
    tell "lock-$since" "Bona API automatic deploy: the deploy lock ($DEPLOY_LOCK) has been held since $(utc "$since"), more than an hour: a deploy by hand or install-vps.sh still runs, or hangs. Nothing is deployed until it ends. See: ps -ef | grep -E 'deploy.sh|install-vps.sh'"
  fi
  flush   # what waits in the spool (that message too, if Telegram did not take it) goes while the lock stays busy
  exit 0
fi
rm -f "$LOCK_BUSY"
DEPLOYING=0
trap '[ "$DEPLOYING" = 1 ] || heal_repo_sync' EXIT
flush
read_attempts
if [ "$A_STATE" = running ]; then
  outcome "$A_LOG" "$A_CODE" "$A_TRIES" "$A_TIME" "$A_TARGET" || true
  read_attempts
fi

# 9>&- here and for every other child that may outlive its call (git can leave a gc running): none keeps the lock.
if ! timeout "$FETCH_TIMEOUT" git -C "$BONA_VPS_REPO" fetch --quiet origin main 9>&-; then
  since=$(first_seen "$FETCH_FAILING")
  if [ $(($(date +%s) - since)) -gt "$HOUR" ]; then
    tell "fetch-$since" "Bona API automatic deploy: main could not be fetched from GitHub since $(utc "$since"), more than an hour (an expired access key, or GitHub or the network down). Nothing new is deployed until it works. See: sudo journalctl -u bona-auto-deploy -n 20"
  fi
  die "could not fetch main; nothing deployed (the next run tries again)"
fi
rm -f "$FETCH_FAILING"
target=$(git -C "$BONA_VPS_REPO" rev-parse --verify --quiet 'refs/remotes/origin/main^{commit}') || die "no origin/main after the fetch"
live=$(commit_in "$DEPLOYED_FILE")
started=$(commit_in "$STARTED_FILE")
if [ -n "$started" ]; then
  if ! changed "$started" "$target"; then
    echo "not deploying $(short "$target"): bona-api was restarted on its code ($(short "$started")) and /health did not confirm it. Waiting for other code on main (a fix or a revert), or a hand deploy that passes"
    exit 1
  fi
elif [ "$live" = "$target" ] || { [ -n "$live" ] && ! changed "$live" "$target"; }; then
  rm -f "$ATTEMPTS"
  exit 0
fi

# Deploy only to an API that is meant to run here (rollback.sh disables it when the PC takes over) and that nobody
# stopped on purpose (a snapshot restore stops it). A crash loop is "activating", not "inactive": that gets the fix.
enabled=$($VPS_SYSTEMCTL is-enabled bona-api.service 2>/dev/null || true)
state=$($VPS_SYSTEMCTL is-active bona-api.service 2>/dev/null || true)
[ -n "$enabled" ] && [ -n "$state" ] || die "could not ask systemd about bona-api ($VPS_SYSTEMCTL); nothing deployed"
if [ "$enabled" != enabled ] || [ "$state" = inactive ]; then
  echo "bona-api is $enabled and $state here: no automatic deploy of $(short "$target") until it is enabled and running"
  exit 0
fi

now=$(date +%s)
if [ -n "$A_CODE" ] && same_code "$A_CODE" "$target"; then
  code=$A_CODE
  tries=$((A_TRIES + 1))
  if [ "$tries" -gt "$MAX_TRIES" ] && [ $((now - A_TIME)) -lt 3600 ]; then
    echo "not deploying $(short "$target"): $A_TRIES tries of its code failed ($A_STATE); the next try comes within the hour"
    exit 1
  fi
else
  code=$target
  tries=1
fi

log="$LOG_DIR/$(date -u +%Y%m%dT%H%M%SZ)-${target:0:7}.log"
save_attempts "$code" "$tries" running "$now" "$target" "$log"
echo "deploying $(short "$target") (live: $(short "$live"), try $tries); log: $log"
DEPLOYING=1
BONA_DEPLOY_BY=auto bash "$DEPLOY_SH" > "$log" 2>&1 || true
prune_logs
if outcome "$log" "$code" "$tries" "$now" "$target"; then
  tail -n 1 "$log"
  exit 0
fi
tail -n 1 "$log"
exit 1
