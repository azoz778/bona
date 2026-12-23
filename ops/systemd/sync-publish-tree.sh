#!/usr/bin/env bash
# Bring the publish worktree (~/bona-publish) to origin/main before a run. Best-effort by
# design: the unit runs it with "-" and a 60 s timeout, so no network / no credentials means
# "run what is there" — guard-main.sh still insists that what is there IS origin/main and clean.
set -u
tree="${1:-$HOME/bona-publish}"
say() { echo "bona-ig-publish sync: $*"; }
[ -e "$tree/.git" ] || { say "$tree is not a git worktree — run ops/systemd/install-daily.sh"; exit 1; }
# One sync of a tree at a time: bona-daily@facebook and @instagram start in the same second. Without the lock one of them
# failed ("checkout of origin/main failed", 23 Dec 2026 20:30:00), and its guard then looked at a tree that the other one
# was still changing: a refusal there is a channel that does not post. The second one waits, then finds "already at".
# The lock lives in the tree's own git folder (the units may write there, and it never shows in `git status`). `-o`: git's
# background jobs do not inherit it. No lock after 30 s (the unit stops this script at 60 s): the tree is not touched.
if [ "${BONA_SYNC_LOCKED:-}" != "$tree" ]; then
  gitdir="$(git -C "$tree" rev-parse --absolute-git-dir)" || { say "$tree has no readable git folder — running the tree as it is"; exit 1; }
  BONA_SYNC_LOCKED="$tree" flock -o -w 30 -E 75 "$gitdir/bona-sync.lock" bash "$0" "$tree"; rc=$?
  [ "$rc" != 75 ] || say "another sync of $tree still runs after 30 s — running the tree as it is"
  exit "$rc"
fi
if ! git -C "$tree" diff --quiet HEAD -- 2>/dev/null; then
  say "$tree has local modifications to tracked files — not touching it (the guard will refuse)"; exit 1
fi
if ! git -C "$tree" fetch --quiet origin main; then
  say "fetch failed — running the tree as it is ($(git -C "$tree" rev-parse --short HEAD))"; exit 1
fi
want="$(git -C "$tree" rev-parse refs/remotes/origin/main)"
if [ "$(git -C "$tree" rev-parse HEAD)" = "$want" ]; then say "already at origin/main (${want:0:9})"; exit 0; fi
git -C "$tree" checkout --quiet --detach refs/remotes/origin/main || { say "checkout of origin/main failed"; exit 1; }
say "now at origin/main (${want:0:9})"
