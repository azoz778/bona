#!/usr/bin/env bash
# Move bona-intake from ~/bona to its own checkout ~/bona-intake (owner decision 2026-12-15,
# question 6 = A). Run ONCE by hand, from ~/bona (any branch that contains this file; the
# worktree is made from origin/main and the units are installed from THAT tree, which must
# therefore already contain ops/systemd/bona-intake.service — i.e. this change is merged).
#
#   bash ops/systemd/install-intake.sh            # does everything below
#   BONA_CLONE=~/bona bash ops/systemd/install-intake.sh
#
# What it does, in order (read it first; NOT run by the build):
#   1. fetch origin; add the detached worktree ~/bona-intake at origin/main (like ~/bona-publish),
#      or bring an existing clean one to origin/main
#   2. guard (it IS origin/main, clean) and install node_modules there (ensure-deps.sh)
#   3. stop the old unit (SIGTERM, waits up to 45 s for the job in flight; queued work stays in state);
#      a failed stop aborts the cutover. On a re-run the intake and the sync job are stopped BEFORE
#      the tree moves (step 1), so a running intake never sees new files under its old code.
#   4. keep the old unit file in ~/bona-data/intake/legacy-unit-backups, install the new unit,
#      the sync service and the sync timer from the NEW tree
#   5. daemon-reload, enable --now bona-intake and bona-intake-sync.timer, show status
# Roll back: systemctl --user disable --now bona-intake-sync.timer; systemctl --user stop bona-intake-sync.service
#   (waits for a run in progress); remove ~/.config/systemd/user/bona-intake-sync.{service,timer};
#   systemctl --user stop bona-intake; copy the backup unit file back to ~/.config/systemd/user/bona-intake.service;
#   systemctl --user daemon-reload; systemctl --user start bona-intake.
set -euo pipefail
clone="${BONA_CLONE:-$HOME/bona}"
tree="${BONA_INTAKE_TREE:-$HOME/bona-intake}"
dest="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
data="${BONA_DATA:-$HOME/bona-data}"
[ -e "$clone/.git" ] || { echo "install-intake: $clone is not a git clone (set BONA_CLONE)" >&2; exit 1; }
git -C "$clone" fetch --quiet origin main
if [ ! -e "$tree/.git" ]; then
  git -C "$clone" worktree add --detach "$tree" refs/remotes/origin/main
else
  # A re-run: the intake may run from this tree. Stop the sync job and the intake before the tree moves.
  systemctl --user stop bona-intake-sync.timer bona-intake-sync.service 2>/dev/null || true
  if systemctl --user cat bona-intake.service >/dev/null 2>&1; then
    systemctl --user stop bona-intake.service   # set -e: a failed stop aborts here
  fi
  git -C "$tree" diff --quiet HEAD -- || { echo "install-intake: $tree has local modifications — git -C $tree status" >&2; exit 1; }
  git -C "$tree" checkout --quiet --detach refs/remotes/origin/main
fi
here="$tree/ops/systemd"
for f in bona-intake.service bona-intake-sync.service bona-intake-sync.timer sync-intake-tree.sh; do
  [ -f "$here/$f" ] || { echo "install-intake: $here/$f is missing — origin/main does not have this change yet" >&2; exit 1; }
done
bash "$here/guard-main.sh" "$tree"
bash "$here/ensure-deps.sh" "$tree"
mkdir -p "$data/intake/legacy-unit-backups" "$dest"
if systemctl --user cat bona-intake.service >/dev/null 2>&1; then
  systemctl --user stop bona-intake.service   # set -e: a failed stop aborts here, before any unit file changes
fi
if [ -f "$dest/bona-intake.service" ] && [ ! -L "$dest/bona-intake.service" ]; then
  cp -- "$dest/bona-intake.service" "$data/intake/legacy-unit-backups/$(date -u +%Y%m%dT%H%M%S)-bona-intake.service"
fi
install -m 644 "$here/bona-intake.service" "$dest/bona-intake.service"
install -m 644 "$here/bona-intake-sync.service" "$dest/bona-intake-sync.service"
install -m 644 "$here/bona-intake-sync.timer" "$dest/bona-intake-sync.timer"
systemctl --user daemon-reload
systemctl --user enable --now bona-intake.service bona-intake-sync.timer
systemctl --user --no-pager status bona-intake.service | head -12 || true
systemctl --user list-timers 'bona-intake-sync*' --no-pager
echo "Check: journalctl --user -u bona-intake -n 30 -o cat   (a start line, no fatal / config error)"
