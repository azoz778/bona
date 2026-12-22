# PC switches: the mirror, the jobs that obey it, and how to install (Bona controls, Phase 2 step 1)

The dashboard (Team page, "On your PC") holds the switches. A small timer copies them to files on the main PC;
each PC job reads its own file. Installing the mirror changes nothing by itself: a missing file means ON.

## What obeys which key (step 1)

| Key | Job | Off means |
|---|---|---|
| `post_instagram`, `post_facebook` | `scripts/social/daily-publish.mjs` | exits "paused by switch" before any post; Kuma heartbeat stays up ("paused by switch") |
| `post_tiktok`, `post_linkedin` | `scripts/social/browser-publish.mjs` | same, before the ledger or any browser step |
| `intake_enabled` (Team page row since 16 Dec 2026) | `services/intake` (`bona-intake`) | no new job starts; queued work is kept; a running publish finishes; what the owner sends is kept and handled on resume (paged back to the pause cursor); one group reply per pause |
| `cold_email_enabled` (Team page row since 16 Dec 2026) | Sellbird `sb_daily.py` `prepare` and `auto`, Bona home only | no new list and no automatic send; replies are still watched; a list sent by hand through Hermes still goes; also off while Sellbird's own `data/auto-off` exists |
| `call_alert` (Team page row since 16 Dec 2026) | `~/bona-line` `call_alert.py` (`bona-line-call-alert.timer`, every minute) | no WhatsApp call note to the owner; every call stays pending (none is dropped, its audio stays); Kuma stays up with "paused"; when it is on again, the calls that waited go out as one "earlier calls" note |
| `phone_dial` (the Call button, 18 Dec 2026; ships OFF, in Stop everything) | the bona-api itself (no dial ticket while it is off) and `~/bona-line` `bona_dial.switch_on` (the desk, before every dial) | no Call button on the dashboard, no ticket, and the PC places no outgoing call; incoming calls are not affected. **A missing file is OFF** (a new feature): the PC reads at most 64 bytes, strips whitespace, ON only for `1`. Also off while `~/bona-line/OFF.bonadial` (or the line's `OFF`, `OFF.tk`, `OFF.bonadesk`) exists |

A dry run (`--dry-run`) is never stopped by a switch: it posts nothing.

The other phone keys (`phone_ai_enabled`, `phone_voice_eleven`, `phone_ai_minutes_day`) are mirrored to files too, but no job reads them yet.

**An API that does not know `phone_dial` yet** (this checkout follows main and may update before the API's deploy): the
mirror writes `phone_dial` as `0` and leaves it out of its report (such an API refuses a report that names a key it does
not know). Only `phone_dial` may be missing: an answer without any other key is still refused whole and every file kept.

## Files

- Folder: `~/bona-data/switches/<key>` (tests: `BONA_SWITCHES_DIR`). Content: the value and a newline.
- Reading rule, for every job (Node: `scripts/lib/pc-switch.mjs`): file missing = ON (except `phone_dial`: missing = OFF);
  content (trimmed) `1` = ON; anything else, or a read error other than "not found" = OFF. A job is also OFF while its own old local off-file exists
  (`~/bona-line/OFF` for the phone AI; Sellbird's `data/auto-off`). The mirror never writes those; it only reports them.
- A failed run keeps every file as it is. When the GET's fetch itself fails (network error, refused or reset connection,
  the 10 s time-out), the mirror tries the GET once more after 5 s and logs `GET failed (network); one more try in 5 s`;
  only when that try fails too does the run end with exit 1 (`GET failed (network); files kept`). An answer from the API
  (any http status, a bad body) is never tried again. (22 Dec 2026: 12 runs in 14 h had failed on one short network
  error each, and the run 60 s later was good every time.)

## Install (by the owner or the lead, later; nothing here is installed yet)

1. The token is made on the VPS side (vault rule) and written by the installer to `~/.secrets/bona-switches.env`, mode 600:

   ```
   BONA_API_BASE=https://<the bona-api host>
   BONA_SWITCHES_TOKEN=<at least 32 characters>
   BONA_SWITCHES_KUMA_PUSH_URL=<optional, https push URL of the Kuma monitor "Bona switch mirror">
   BONA_LOCAL_OFF_COLD_EMAIL=<optional, path of Sellbird's data/auto-off>
   ```
2. `mkdir -p ~/bona-data/switches`
3. Copy the units (the publish tree `~/bona-publish` must already carry `scripts/switch-mirror.mjs`, i.e. be on a main that has this change):
   `install -m 644 ops/systemd/bona-switch-mirror.{service,timer} ~/.config/systemd/user/`
   The `PATH=` line of the installed mirror unit must match the installed `bona-daily@.service` (same node version; the repo copy pins an older one). The mirror does not sync `~/bona-publish` itself, so put that tree on the new main first, before the API starts answering a changed contract.
4. `systemctl --user daemon-reload && systemctl --user enable --now bona-switch-mirror.timer`
5. Check: `journalctl --user -u bona-switch-mirror -n 5 -o cat` shows `switch-mirror: ok, N changed, M local off`;
   the Team page then says "PC confirmed at HH:MM" for the shown keys.
6. Kuma: a push monitor with a 3 minute heartbeat; it goes down when the mirror stops (the push happens after each good run only).

Order on the server side: the bona-api change with `GET /v1/switches` and `POST /v1/switches/applied` first (it answers 404
until `BONA_SWITCHES_TOKEN` is set there), then the PC install. The mirror's logs carry counts only: no token, no URL, no value.

## Intake needs its own checkout

`bona-intake` reads the switch file on every poll, but the code that does it only exists in the running daemon after the intake runs
a main that has this change. The intake runs from its own checkout `~/bona-intake` (detached at origin/main, like `~/bona-publish`;
installed once by `ops/systemd/install-intake.sh`, steps in `services/intake/README.md`, "Install"). After that, `bona-intake-sync.timer`
(daily 04:30 Riyadh, retry 05:30) restarts the intake when origin/main has a new commit and no job holds the intake lock; the
intake's start-up then moves the tree, so later merges arrive without a manual step.
Until the install has been done the unit still runs from `~/bona` and ignores the file.
The Team page's "Listing intake" row came with its own small change on 16 Dec 2026, after intake ran the new code from `~/bona-intake` (before that it would have said "PC confirmed" for a daemon that ignored the file).
The social jobs run from `~/bona-publish`, which syncs to origin/main before each run: they obey from the first run after the merge.

## Tests

`node --test scripts/test/pc-switch.test.mjs scripts/test/switch-mirror.test.mjs services/intake/test/pause.test.mjs scripts/test/intake-checkout.test.mjs`
(the mirror test uses a fake HTTP server on 127.0.0.1 and a temp folder under `.scratch/`).
