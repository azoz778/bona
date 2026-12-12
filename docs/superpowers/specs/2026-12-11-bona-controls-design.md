# Bona controls: an on/off switch on the dashboard for every feature

Date: 11 Dec 2026. Owner request (11 Dec 18:11 KSA): "Check every feature we built and anything that doesn't have a
control; on/off on the dashboard, we make a control for it." Scope: **Bona only** (owner answer).
Audit (read-only, 11 Dec): `~/bona-controls-2026-12-11/audit/` — `audit-code.md` (65 rows, file:line), `audit-runtime.md`
(live switch states on hermes-vps), `audit-outside.md` (PC jobs, Paperclip, Hermes), `audit-website.md`, `audit-infra.md`.

## 1. Owner decisions (11 Dec, AskUserQuestion)

| Question | Answer |
|---|---|
| Scope | Bona only |
| Which features get a switch | All four groups: public-facing, social posts, money limits, back office |
| One "Stop everything" button | Yes |
| What "Stop everything" leaves on | Website forms (leads still saved), WhatsApp notes to the owner, staff hand replies |
| Phone line AI switched off | Callers hear a short recorded message (Arabic + English), owner gets a WhatsApp note with the number |
| The two dead email switches | Build email now (as the last phase) |
| More's hourly test from Bona's WhatsApp | Stop it now — **done 11 Dec 18:45** (`more-bot-chat.timer` disabled; its Kuma monitor not paused: the Kuma API login was refused, owner pauses it in the UI) |
| Old public `/dashboard/` page on the site | Delete it (and its privacy line) |
| Order | Switches first (Phase 1), PC jobs (Phase 2), email last (Phase 3) |
| Design | Approved (approach A below) |

## 2. Approach

**A (chosen): one switch list in bona-api, mirrored to the PC.** Every switch is a row in bona-api's `settings` table (the
pattern of today's 10 Team-page switches, read per use from SQLite, so a flip acts at once). Features inside bona-api
read `team.isOn(key)` when they act. Jobs on the owner's PC (phone line, social publishers, Sellbird, intake, call alert)
cannot be reached by bona-api (sandboxed, no `systemctl`), so a small PC timer reads the switches every 60 s and writes
one file per switch; each job checks its file before it acts.

Rejected: **B** each PC job calls the API itself (4 code bases, 4 failure rules); **C** a switches file in git (a merge
per flip; too slow for a stop button).

## 3. The switch catalogue

"Default" = the value written when the switch is created. **Rule: every feature keeps its live state of 11 Dec**;
adding a switch never turns a running feature on or off. New keys ship as `SWITCH` in `SETTINGS_ALLOWED` and in
`GO_LIVE_SWITCHES` (or a new section list), read fail-closed (only an exact `'1'` is on) **except** where noted.

### Already on the Team page (unchanged keys)
`sending_enabled`, `inbox_replies`, `dana_enabled`, `own_inbox`, `owner_as_client`, `calendar_booking`, `owner_notes`,
`dana_brain`, and `reach_enabled` (added by PR 138, another session; Phase 1 starts after it merges).

### Phase 1 — inside bona-api (VPS)

| Key | Page label | Off means | Default | Where it is read |
|---|---|---|---|---|
| `web_chat_enabled` | Website AI chat | `/v1/chat/*` answers 503 `ai_unavailable` (the widget's existing offline card: "write to us on WhatsApp"); no AI call | `1` (live) | chat session + message handlers (index.mjs ~1333, ~1358), before any budget or brain call. `BONA_WEB_CHAT_BRAIN` stays as the engine/hard kill |
| `ad_data_enabled` | Lead data to ad platforms | the fan-out worker marks due rows `skipped` (nothing queued for later) | `1` (live) | `fanout.mjs` drain, per row. Env credentials stay the per-destination hard kill. Browser pixels are build-time (`site.json`): the page says so |
| `telegram_handoff` | Telegram hand-off | no Telegram note | `0` (env off today) | `telegram-handoff.mjs` per send, AND the env flag; the page shows "not set up" when the env is missing |
| `daily_summary` | 08:00 daily summary | no summary note | `1` | `daily-summary.mjs` (still also needs its current conditions) |
| `brain_day_stop_usd`, `brain_month_stop_usd` | AI spend limit per day / month (numbers) | — | unset = env value (20 / 300) | `brain.mjs` spend stop: effective stop = `min(setting, env)`. Env = ceiling; the form refuses a value above it or below 0. Spent today/month shown beside it |

Plus, in Phase 1:
- **Stop everything** (owner only, `POST /v1/admin/stop-all`): one transaction sets to `'0'` every automatic switch —
  `dana_enabled`, `reach_enabled`, `calendar_booking`, `web_chat_enabled`, `ad_data_enabled`, and the Phase 2/3 keys
  `phone_ai_enabled`, `post_instagram`, `post_facebook`, `post_tiktok`, `post_linkedin`, `cold_email_enabled`,
  `intake_enabled`, `email_replies` — with `updated_by = 'stop-all:<owner>'`. It leaves on: `sending_enabled`,
  `inbox_replies`, `owner_notes`, `daily_summary`, `telegram_handoff`, `call_alert`, forms. One audit row; the page
  confirms it (no WhatsApp note: the owner pressed it). Turning back on = the single switches. A confirm page first.
  Phase 1 ships the bona-api keys only; Phases 2-3 add theirs to the list as they land.
- **Who turned it off:** each row shows "Off — by you / by <team member> / by the system (WhatsApp send failures) / by Stop
  everything, at HH:MM" from `settings.updated_by` + `updated`. The Dana breaker and the Reach auto-pause already write
  `'system'`; the writers stay as they are (Reach's own check reads exactly `'system'`), and the page words the reason
  per switch (AI assistant: "after 3 of its WhatsApp messages failed within 30 minutes": the breaker counts send
  failures, never AI errors).
- **"On, but does nothing" warnings**, computed on render: anything that sends while `sending_enabled` is off; AI
  features while `dana_enabled` is off; Reach while `owner_notes` is off (its list note is dropped, so it never sends but
  still pays for AI reads); Telegram on without env; a PC switch whose last mirror report is older than 5 min.
- **Page text:** replace the stale "does nothing until its part … is running" line (render-team.mjs:257-258) and the
  matching team.mjs comment. Email switches read "Email is being built (Phase 3); this switch does nothing yet" until
  Phase 3 lands.
- **`#dana reach dry`** text notes that a dry run reads needs with the AI (costs money) even with Reach off.
- **Moved to Phase 2 (only the mirror uses it): switch read link for the PC mirror:** `GET /v1/switches` — bearer token from a new file
  `~/.secrets/bona-switches.env` (0600, vault-collected), returns only switch keys, values and the minutes limit; no client
  data. `POST /v1/switches/applied` (same token) stores the mirror's report (what it applied, local overrides seen, time)
  in one `settings` row; the Team page shows "PC applied at HH:MM". Constant-time token compare, rate limit, no CORS.
- **Delete the old static planning page** `src/pages/dashboard/` (+ what only it uses, e.g. the display of
  `integrations.json`), and the privacy line about "the older static planning dashboard" (with a Changes entry).

### Phase 2 — the PC side (owner's main PC, WSL user units)

**Mirror:** `bona-switch-mirror.timer` (every 60 s) → `GET /v1/switches` → writes `~/bona-data/switches/<key>` (`0`/`1`
or a number; write to a temp file + rename) → `POST /v1/switches/applied`. API unreachable or an error: files are left
as they are (last state), and a Kuma push monitor "Bona switch mirror" goes DOWN after 10 min. A missing file reads as
the current behaviour (on), so installing the mirror changes nothing by itself.

**Two layers, no fights:** each job is off when **either** its mirror file says `0` **or** its existing local off-file is
present (`~/bona-line/OFF`, Sellbird `auto-off`, …). The mirror never writes the old files, so a local emergency stop
(or "stop bona emails" to Hermes) is never undone by the dashboard; the mirror reports such local stops and the page
shows "also stopped on the PC".

| Key | Page label | Job and what off means | Default |
|---|---|---|---|
| `phone_ai_enabled` | Phone AI | `hl-voice-agent-bona`: answers, plays the recorded message (AR + EN, ~10 s), hangs up; writes the call row; owner gets the usual WhatsApp call note. No AI call, no audio kept. Read per incoming call | `1` |
| `phone_ai_minutes_day` | Phone AI minutes per day (number) | past it, calls get the recorded message for the rest of the day (KSA) | unset = no limit (today) |
| `phone_voice_eleven` | ElevenLabs voice | read per call instead of `BONA_VOICE` + restart | `0` (off today) |
| `post_instagram`, `post_facebook`, `post_tiktok`, `post_linkedin` | one switch per channel | `daily-publish.mjs` / `browser-publish.mjs` exit "paused by switch" before posting; heartbeat pushes so Kuma does not alert | `1` each |
| `cold_email_enabled` | Sellbird cold emails | `sb_daily.py` prepares no list and the send step sends nothing; reply watching continues | `1` (armed today) |
| `intake_enabled` | Listing intake | `bona-intake` leaves new PDFs and group commands untouched; one group reply "intake is paused on the dashboard" per pause | `1` |
| `call_alert` | Call alert to you | `call_alert.py` exits early | `1` |

Also in Phase 2: the recorded message (owner approves the words; made once as audio, stored with the line), and a
**90-day cleanup of Bona call audio** (`~/bona-line/calls`; the privacy page promises audio is deleted after 90 days,
transcripts kept; oldest audio is 17 Nov, so it must run before 15 Feb 2027) — extend the existing TK retention timer.
Restarting `hl-voice-agent-bona` also restarts More's test line (same process): restart between calls only.

### Phase 3 — email (makes `email_replies` and `owner_mail_copy` real)

Build the 26 Nov design `~/bona-automation-2026-11-27/DESIGN-mail.md` (Stalwart on hermes-vps, JMAP from bona-api, an
Email tab on the dashboard, platform mail copied to the owner's Gmail behind `owner_mail_copy`, AI replies behind
`email_replies` after the sender check) — tasks CI-1..CI-17 and PLAN T20-T22. Not on azoz-a1 (personal infra). Before
building: re-check the design's facts (2 weeks old: Stalwart version, VPS room, port 25, blocklists) in a short refresh of
that spec. Owner gates: port 25, the DNS changes (MX/SPF/DKIM/DMARC), test mails, removing info@ from TK's Zoho ~1 week
after the switch.

## 4. Out of scope (left off the dashboard)

WhatsApp link + identity probe, daily upkeep and retention purge, the poller (turning it off would also kill `#dana`
commands), the tunnel, enquiry forms, the consent banner, repo sync, the daily site rebuild, IndexNow, Paperclip
Bona agents (pause via their board API), Hermes jobs (already paused), Kuma monitors, paid ads and Retell (their own
consoles; none active), More's phone test line.

## 5. Errors and safety

- In bona-api a switch is on only for an exact `'1'` (today's `isOn` rule). A key with no row takes its value from
  `SETTINGS_DEFAULTS` (team.mjs), so the defaults in §3 are what a fresh deploy sees; a corrupt value reads as off.
- The PC keeps its last state when the API is unreachable, and says so (Kuma + "PC applied" age on the page).
- Stop everything is one transaction; a failure leaves every switch as it was and shows an error.
- Every change is audited (who, what, old → new) and switches stay owner-only.

## 6. Testing

- Unit: each new key (default, on, off, fail-closed, allow-list POST), stop-all (keys set, keys kept, one audit row,
  rollback on error), spend-limit bounds, warnings rendering, `/v1/switches` (no token 401, wrong token 401, only switch
  keys returned, rate limit), applied report.
- PC: mirror (atomic write, unreachable API keeps files, missing file = on), each job's check (publishers exit before
  posting, phone message mode, intake pause reply once, Sellbird no list).
- Live, after each deploy: flip each switch with the owner's test numbers / a test call from the S23 and watch the
  effect; one Stop-everything test at a quiet hour, restored at once.

## 7. Shipping

Forgejo PRs (`fpr`), branch per phase part, CI green + `Claude review: SHIP <sha>`. **Codex as well** for the
`/v1/switches` token endpoint (access control) and the spend-limit change (money), per the 11 Dec rule. bona-api deploys
with `services/deploy/vps/deploy.sh` (records the rollback commit); PC units installed by their install scripts.
Another session owns `~/bona`: work only in `~/bona-wt/*` worktrees.

Phase 1 plan: `docs/superpowers/plans/2026-12-11-bona-controls-phase1.md` (Parts A-E, one PR each).
