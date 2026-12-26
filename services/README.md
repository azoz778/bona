# Bona services

Back-office processes for [bona-real-estate.com](https://bona-real-estate.com). The site itself is a
static Astro build on GitHub Pages, so anything that needs a server lives here.

| Service | Directory | Unit | What it does |
|---|---|---|---|
| Concierge API (Dana) | `api/` | `bona-api.service` | Chat + voice concierge backend, Retell tool webhooks, first-party events, leads |
| Public HTTPS | — | `cloudflared-bona.service` | Cloudflare tunnel `bona`: `api.bona-real-estate.com` (+ legacy hosts) → `127.0.0.1:4120` on the VPS |
| WhatsApp intake | `intake/` | `bona-intake.service` | PDF brochure → published listing; group commands `remove` / `hero` / `price` / `brochure` / `sold` / `hide` / `licence` / `wafi` (see `intake/README.md`) |

No runtime dependencies: `services/package.json` is `"dependencies": {}` and the API
is built on Node's own `http`. Node ≥ 22.

---

## 1. The concierge, end to end

```
visitor on bona-real-estate.com
        │  fetch (CORS allowlist)
        ▼
api.bona-real-estate.com  ──Cloudflare tunnel "bona"──▶  bona-api on 127.0.0.1:4120 on the VPS
        │                                                          │
        │  POST /create-chat, /create-chat-completion, /v2/create-web-call
        ▼                                                          │
   Retell AI  ── custom tool webhooks ─────────────────────────────┘
   (agent "Dana", one Retell LLM, two agents: voice + chat)
```

Retell hosts the model, so there is no LLM API key here — usage bills to the owner's
Retell balance. The API's job is to broker sessions, answer the three tool webhooks
from Bona's own inventory, and record leads and calls.

The same process is also the site's first-party tracking backend: the site posts one
small event per visitor action to `/v1/events`, the enquiry forms post to
`/v1/enquiry`, and every lead — from WhatsApp, a form, or Dana — lands in one SQLite
store (`bona.db`) with the campaign that brought the visitor. The **ad-platform
fan-out worker** (`lib/fanout.mjs`) re-sends the moments a browser pixel loses — a
WhatsApp click, a lead — to Meta's Conversions API, GA4's Measurement Protocol and
Snap's Conversions API, under the same `event_id` the pixel used, so the two are
counted once. It is entirely optional: a destination with no credentials in
`~/.secrets/bona-marketing.env` has its rows marked `skipped` rather than queued, and
starts flowing the moment the ids and tokens are filled in. A row is sent only for a
session that accepted **ads** in the consent banner (PDPL); the phone never leaves
this process unhashed. `/health` reports `fanout: { pending, sent, failed, skipped,
dests, running }`, and `poller: { lastRun, lastTs, lagS, unmatched, matched, running }`
for the read-only WhatsApp loop that turns a `Ref` code into a lead with its campaign
(§10). The owner dashboard (`/dashboard`, `/v1/admin/*`) builds on the same store and
arrives in its own workstream.

### The website chat on the brain (PLAN T28, `BONA_WEB_CHAT_BRAIN=1`)

The site's chat can run on Bona's own AI service (`lib/brain.mjs`, route `web`, the same one WhatsApp uses) instead
of Retell. It is off until `BONA_WEB_CHAT_BRAIN=1` is in `bona-vps.env` (exactly `1`; anything else is off), so the
code merges inert; with the switch off the chat routes are the Retell path above, byte for byte.

- **Session** (`/v1/chat/session`): no Retell call. One `chats` unit of the day's budget (shared with Dana's legacy
  Retell sessions), the nameless greeting, a session in memory (ends after 2 h without a message; 40 turns) whose chat
  id is `web:<sid>`. A brain
  that is not configured (no `~/.secrets/bona-brain.env`) answers `503 not_provisioned` and gives the unit back.
- **Message** (`/v1/chat/message`): one `brain.turn({ route:'web' })` with the session's own history, the page path
  (only a path the site has, as quoted data), the five website tools (`search_properties`, `show_property`,
  `listing_details`, `search_units`, `create_lead`) and a 25 s deadline (the widget waits 30 s). The answer goes
  through `lib/actions.mjs` as Retell's did (cards, `[[navigate:…]]`, `[[whatsapp:…]]`). One message at a time
  (`429 busy`); every brain failure is `503 ai_unavailable`; a reply the guard or the model refused is one fixed line
  with a WhatsApp button. A message is cut to 2,000 characters after its masks are read on the whole of it
  (`clipWhole`): a phone, an email or an IBAN across the cut is kept whole when it ends within 2,200 characters (so it
  is masked, and kept for `create_lead`), a longer run is cut off before it; no piece of one reaches the model in
  clear. A message that is one such long run from its start is `413 message_too_long` (nothing counted).
- **WhatsApp's health is not the website's**: the website's 25 s turn cannot always reach the backup model, so a
  website turn that times out, or fails before every model was tried, never counts toward the brain's shared breaker
  or `/health`'s `dana.brainOk`, and as the breaker's half-open trial it only frees the trial. Quota and auth still
  hold for everyone, and a website turn on which both models fail counts as a WhatsApp one does.
- **The visitor's phone**: the model never sees it (`minimise()` turns it into `[phone]`); `phonesIn()` keeps the
  number the visitor typed on the session (the last one, never one of Bona's own numbers from `site.json`: its phone,
  its WhatsApp, the licensed advertiser's phone), and `create_lead`
  takes it from code (`extra.visitorPhone`) only.
- **Money** (owner, 7 Dec 2026): the website counts every message at its maximum cost and never gives any of it back.
  Each request a website message sends (a reply that needs a tool round sends two or more) is counted at the most it
  can cost (every byte of the request as an uncached input token, plus 2,000 framing tokens, plus its output cap:
  about $0.10-0.17 today) in the spend counters (`brain_usd_day` / `brain_usd_month`) BEFORE it is sent, with the
  store's atomic add (`value = value + most` in one SQL transaction, both counters or neither, so no stale read can
  undo it). Whatever comes back (an answer, an error, nothing, a usage of any size) changes nothing: the provider's
  usage goes to the journal only (`brain.call {route:"web", inTok, cachedTok, outTok, reasoningTok}`, the fields
  WhatsApp's lines have), and the `brain.turn` line's `usd` is what the turn counted, a failed turn's too (an add that
  committed and then threw included, also across a Riyadh midnight). An add the store refuses, or
  whose outcome is unknown, sends nothing (`503 ai_unavailable`, a `brain.meter_failed {kind:"write"}` line; a commit
  stays counted). The website stops at half of the brain's day or month $ stop on these counted values (`503
  ai_unavailable`, one `chat.web_share` journal line a day), checked before every request, so WhatsApp keeps the
  other half: at the current stops ($20 a day, $300 a month) that is about 60-100 website messages a day and
  900-1,500 a month. The month alert ($40, 80% and 100%) and the stops read the counted values too, so they may fire
  on counted spend before the bill gets there, never after it. One request in flight at a Riyadh midnight (or month
  end) counts in the day (or month) it was sent in. WhatsApp and email count what each answer's usage says, as
  before.
  An add that answers without both totals, or whose totals reach the counter's 15-digit cap, counts as a refusal
  (nothing is sent); a model the price table does not list has no real maximum, so the website never sends it
  (`brain.meter_failed {kind:"price"}`); a month alert already due goes out on the next website turn even after a save
  error or a restart. **Accepted limit (owner, 7 Dec 2026):** WhatsApp's and email's own spend write
  (`flushSpend`) is an absolute write of `<period>:<total>` from its own read, and is unchanged. bona-api is one
  process with one synchronous SQLite connection, so a stale read cannot sit between a read and a write; a second
  process or connection writing the same counters could undo a website charge. Revisit if that ever changes.
- **Restart**: nothing to restore. A request in flight is already in the counters at its most, so a restart or a
  crash (the shutdown exits after 5 s and may cut requests OpenAI still bills) leaves it counted once, in its own day
  and month.
- **Ending**: `/v1/chat/end` while a reply runs ends the chat right after that reply (its lead keeps the phone, its
  transcript the last exchange).
- **No web call**: with the switch on, `/v1/call/token` answers `503 not_provisioned` (the site's Call tab is a
  `tel:` link).
- **Alerts**: with the switch on the brain counts as in use, so an outage alert reaches the owner (note and push).
- **Transcript**: `chats.jsonl` gets one line per finished chat (`engine:"brain"`, §8 data files). A message that got
  no answer (`503`) stays in the transcript, and in the history the next turn sends. Sent again as it was (the widget's
  "Try again"), it is one message: the history and the transcript keep it once.
- **Month alert**: a month alert that is due also goes out on a website message the website's spend limit refuses
  (the handler asks the brain first, `webAlert`). The website path writes the alert marker and queues the owner note in
  ONE SQLite transaction (`team.setSettingWith`): a note the ledger did not queue (an error, or `{ queued: false }`:
  an insert that changed nothing, a duplicate, owner notes off), a marker write the store refused or ignored (it is
  read back), or a crash between the two leaves neither, so the next website message sends it again. WhatsApp's own save path
  (`monthAlert` after `flushSpend`) still sets the marker before the note is queued: a failed queue there loses that
  alert (already so on main; to fix in its own PR).
- **A counter that is not a counter**: a `brain_usd_day` / `brain_usd_month` value that is neither empty nor
  `<period>:<digits>` (set by hand, or damaged) is never read as zero and never written over by the website: every
  website message is refused (`503`, `brain.meter_failed {kind:"value"}`), every website request checks it before
  anything is saved (so a WhatsApp charge left unsaved is never written over it by a website round either), the store's
  add refuses it too (`spend_unreadable`), and the owner gets a `brain_meter` note once a Riyadh day until the value is
  fixed by hand (the ledger keys it by the day, so a restart queues no second one; every refused message asks the
  ledger, so a note dropped while owner notes were paused is queued again once they are on).
  WhatsApp's and email's own save (`flushSpend`, unchanged from main) still reads such a value as 0 and writes its own
  total over it on its next charge.
- **Counter cap**: an add that would bring the day or the month counter to 999,999,999,999,999 micro-USD is refused whole
  (`spend_cap`): neither counter is charged and nothing is sent.
- **Before the website chat is switched on** (owner list, 7 Dec; PR-D3 is the planned privacy PR):
  1. The privacy notice (`src/data/privacy.json`, both languages) still says website messages and voice go to Retell.
     With the switch on, the chat text goes to OpenAI directly and the browser voice control is gone: rewrite the
     notice before the switch (PR-D3).
  2. The VPS listing inventory has no Pages publication filter.
  3. The reply guard passes bare amounts under 100,000.

---

### The Calls page (`BONA_CALLS_UPLOAD_SECRET`, 13 Dec 2026)

Every Bona call in one list on the dashboard (`/dashboard/calls`, rail entry **Calls**, every team member): the phone
line's calls with their recordings, and the website voice calls (text only). Plan:
`docs/superpowers/plans/2026-12-13-bona-calls-page.md`; code: `lib/calls.mjs` (the store and retention),
`lib/calls-upload.mjs` (the PC's signed upload), `lib/dashboard/render-calls.mjs` (the pages).
- **Upload:** the PC's `bona-line/call_upload.py` (user timer `bona-line-call-upload.timer`) POSTs each record to
  `/v1/calls` and PUTs its MP3 to `/v1/calls/<id>/audio`, HMAC-signed with `BONA_CALLS_UPLOAD_SECRET` (at least 32
  characters; in `bona-vps.env` on the VPS and `~/.secrets/bona-calls-upload.env` on the PC). Unset = the routes
  answer 404. A declined recording is never stored, nor one of a call whose notice could not be played (`no_notice`).
- **Finding a call (26 Dec 2026):** filters for who answered (the AI, a person; a call both had is in both), missed, outgoing,
  the phone line and the website, and a search over the number in any usual form, the names, what was said and the summary
  (`lib/calls.mjs` `search`, `lib/fold.mjs`). A person finds a call by a client's name only when they may see that client. The
  search is never logged.
- **Leads from calls (`BONA_CALL_LEADS=1`, off by default):** an unknown caller who left a name or what they want becomes a lead
  (`lib/call-leads.mjs`), only when the call's record first comes in. Never for a declined recording, a hidden number, a team
  number or somebody not to be contacted. It sends nothing, but the lead then counts as waiting for a first reply. Off again: remove the
  line and restart `bona-api`; the leads that were made stay. "Delete every call from this person" takes the calls, never the lead.
- **Recordings:** `$BONA_DATA/call-audio/<call id>.mp3` (0700 folder, 0600 files), played only through the signed-in
  route `/dashboard/calls/<id>/audio`. Kept two years from the call, every call (owner, 22 Dec 2026; it was a year, 90 days for calls before
  14 Dec 2026); call rows 5 years. The daily upkeep deletes them (`calls.retention` log line).
- **Deleting (a deletion request):** the owner's buttons on a call: this call, or every call from that person.
- **Website calls:** `lib/webcall.mjs` writes the row when a call ends, with the lead its `create_lead` saved. The
  calls from before 13 Dec: `node services/api/bin/calls-backfill.mjs --apply` once (Retell rows are skipped).

### New inquiries for the owner's Claude Duet (`BONA_INQUIRY_READ_SECRET`, 14 Dec 2026)

`GET /v1/inquiries` (code: `lib/inquiries-read.mjs`): the read-only list of new leads for the owner's own Claude Duet
(owner decision E2, 14 Dec 2026: the owner's Duet B only). TK has the same route (`GET /api/v1/inquiries`) with the same
answer, so one reader on the owner's PC maps both.
- **Who:** HMAC-signed like the call upload (`X-Bona-Timestamp`, `X-Bona-Signature` over the exact request target,
  query included), with its OWN key `BONA_INQUIRY_READ_SECRET` (at least 32 characters; never the call-upload key).
  Unset, or equal to `BONA_CALLS_UPLOAD_SECRET` = 404. Served only while the `BONA_OWNER_JID` account is an active
  owner (else 403). GET only.
- **What:** real inbound leads created since `since` (ISO; default the last 24 h, at most 7 days), oldest first,
  `limit` 1-25, then `cursor` (the answer's `next_cursor`) for the next page. Not listed: "not a client", the owner's
  WhatsApp test (`owner_test`), a lead on the owner's own phone, and a WhatsApp or manual lead the client never wrote
  to (a Reach send, an owner-started chat). Listed: `own_number` leads (a client who wrote to Bona's number and matched
  nothing else). Each with its channel, status, assigned yes/no, name, MASKED phone (none for a LID-only chat), the
  client's last WhatsApp message (280 characters at most; for media its kind first, e.g. `[document]`, then the
  caption, never a file name) and the last time a person answered (the inbox's own rule, plus `first_reply_ts` unless
  Dana stamped it; stored answers count from the lead's creation, or from the client's first stored message when that
  is older, as Bona's own unansweredClientMessages does: so a lead the owner moves or adds into the inbox with an older
  chat that ended in a handset reply shows that reply and no "needs reply" until the client writes again). The text and the name go through the brain's `minimise()` (phone numbers in any digit form, e-mails, IBANs,
  ID numbers), then a bare 9-15 digit number it left (split by single spaces or marks) is masked too. No full phone, LID, staff identity or notes;
  nothing is written; logs hold no phone, name or text.

### The owner's Claude app (`BONA_MCP_ACTION_KEY_SHA256`, 16 Dec 2026)

The owner's Claude app reads and changes Bona through the bridge on hermes-vps (2026-12-16 MCP spec). Two parts here:
- **Read: the `ai_*` views** (migration v14, `lib/db.mjs`; the bridge opens `bona.db` read-only): `ai_leads` (with the
  dashboard's `waiting` rule and `wait_since`), `ai_touchpoints`, `ai_stage_history`, `ai_tasks`, `ai_viewings`,
  `ai_wa_messages`, `ai_calls`, `ai_ad_spend`, `ai_events_daily`, `ai_reach`, `ai_switches`, `ai_owner_notes`, `ai_team`,
  `ai_mcp_actions`. They show names, full phones, notes, WhatsApp text and call transcripts (owner decision, 16 Dec
  2026), never an id or deed number, a password, token, secret, code, passkey or push key, a tracking id (ip, ua, fbp,
  fbc, click ids, a visitor's session or anon id, the Ref code), a WhatsApp jid or lid, a recording's file, or who moved a
  stage; deleted calls are left out, and a chat the owner threw out (Not a client, a never-list or colleague number)
  shows no words. `test/ai-views.test.mjs` checks the column names and the values.
- **Write: `POST /v1/mcp/action`** (`lib/mcp-action.mjs`, contract B1): `{"action", "args", "actor", "request_id"}`.
  Actions: `lead.stage`, `lead.note`, `lead.task` (a follow-up task), `lead.assign` (the inbox chat's handler, by user id
  or sign-in email), `viewing.book` (a viewing task, not on Google Calendar), `message.send` (the inbox reply, existing
  inbox chats only, never a raw number), `property.send` and `file.send` (a listing's PDF or link, a file of the Bona site; see "Brochure rule and connector sends"). No deletes, refunds, payment links or bulk actions.
  - **Who:** `Authorization: Bearer <key>`; the server keeps only `BONA_MCP_ACTION_KEY_SHA256`, the sha256 of the key
    in hex (`printf %s "$KEY" | sha256sum`). Unset or not 64 hex = 404. 10 wrong keys a minute an address = 429.
  - **Switches (Team page, group "Claude app"):** `mcp_writes` (any action) and `mcp_sends` (message.send as well),
    both shipped OFF, both in Stop everything. message.send also needs Sending and Replies to clients on.
  - **Rules:** Claude acts under the `BONA_OWNER_JID` account (an active owner, else `not_allowed`); actor
    `claude:owner` in the stage history, the note and the task, `via: claude:owner` in the audit log. `actor: saleh`
    is `not_allowed` (Saleh's app works on More only). Never a client who opted out of Bona Reach. 20 messages a
    Riyadh day (the day it goes out). One run per `request_id` (24 h: the
    first answer again, with `"duplicate": true`). Each request is a row in `mcp_action_log` (codes and ids, never the
    words).
  - **Off at once:** the Team page switch, or Stop everything; for good, unset the env var and restart.

### The Call button (`BONA_DIAL_KEY`, 18 Dec 2026)

The owner calls a lead (or calls back a phone call) from Bona's SIM on the Fold and talks on Bona's phone page
(https://call.bona-real-estate.com, served from the owner's PC). Design: `docs/superpowers/specs/2026-12-18-bona-call-button-design.md`;
code here: `lib/dial.mjs` (the number rule and the ticket), `POST /v1/admin/dial` (`lib/dashboard/routes.mjs` dialStart),
the buttons (`render.mjs` dialButton, `render-calls.mjs`, `assets/app.js`). The PC side (the desk page, the dial) is in
the bona-line repo. Voice never passes through this server.
- **Route:** `POST /v1/admin/dial` with `{"lead_id"}` or `{"call_id"}` (exactly one), owner only, our origin, the
  `X-Bona-Dash: 1` header on a JSON body. The number is the server's own (the lead's phone, the phone call's caller),
  a Saudi mobile or an 011-017 landline only. Answers `{"ok":true,"url":"<BONA_DESK_ORIGIN>/#call=dial1...."}`: a
  ticket valid 120 s, signed with `BONA_DIAL_KEY`, in the URL fragment (no server log or Referer sees it). 404 `off`,
  404 `not_found`, 409 `no_number`, 429 `too_many` (3 per owner per 5 minutes, 20 per hour in all; in memory).
  Audit action `dial`: the lead or call id and the last 4 digits, never the number.
- **Switch:** `phone_dial` (Team page, "On your PC", "Call from the dashboard"): ships OFF, in Stop everything, read
  here before every ticket and mirrored to the PC (`docs/switch-mirror.md`; a missing file is OFF there).
- **Hand step (once, before the owner turns the switch on; the code is safe to deploy without it):** make one random key
  of at least 32 characters (e.g. `openssl rand -base64 48`, straight into the files, never printed), distinct from every
  other secret, and write it as `BONA_DIAL_KEY=<key>` to `~/.secrets/bona-vps.env` on the VPS and to
  `~/.secrets/bona-desk.env` on the PC (both 0600; the PC's is read by `bona-desk.service` only). Then the vault sync
  (`secrets-vault.py sync`), `sudo systemctl restart bona-api` on the VPS and a restart of `bona-desk` on the PC while
  no call is up. Unset, shorter than 32 or equal to another setting's value = the route answers 404 `off` (a set key that is
  refused logs `dial.key_refused` with the reason, never the value).
- **Off:** the Team page switch or Stop everything stops new Call buttons and tickets at once; a phone page that already
  holds a ticket follows within about a minute (the PC's switch mirror) and never past the ticket's 2 minutes.
  `touch ~/bona-line/OFF.bonadial` on the PC stops every dial at once. For good: remove the key line from both files
  and restart both services (review r1, Codex C4).

### The website voice call (`BONA_WEB_CALL=1`, 12 Dec 2026)

A visitor taps "Talk to our AI now" in the chat panel and talks to Bona's AI by voice in the browser. Design:
`docs/superpowers/specs/2026-12-12-web-voice-call-design.md`; code: `lib/webcall.mjs` (the runner),
`lib/webcall-session.mjs` (OpenAI session + the five tools in Realtime form), `lib/webcall-minutes.mjs` (the day's
minutes), `src/components/concierge/call.ts` (the browser side). Off until `BONA_WEB_CALL=1` is in `bona-vps.env`
(exactly `1`); off, `/v1/call/status` says `available: false` and the panel shows the phone bar.

- **How it connects:** the page POSTs its WebRTC offer (audio only: one `m=audio` line, no data channel) to
  `POST /v1/call/start`; the API creates the call at OpenAI with the brain's key (`POST /v1/realtime/calls`, model
  `gpt-realtime-2.1`, voice `marin`, effort `none`), returns the answer and joins the call on a sideband WebSocket
  (`?call_id=`) that sends the greeting, runs the tools (source `bona-webcall`, leads as `concierge_voice`), sends the
  wrap-up at 4:30 and hangs up at 5:00. The audio goes browser <-> OpenAI; the key never reaches the browser.
- **Routes:** `GET|POST /v1/call/status` -> `{ available }`; `POST /v1/call/start` `{ sdp, locale, page, attr }` ->
  `{ sdp, callId, maxSeconds }` (one `calls` unit of the day, 60); `POST /v1/call/end` `{ callId }` (JSON or
  `text/plain`); `GET /v1/call/<id>/context` -> cards and `ended` (the page polls it every 2 s: a browser does not
  notice a server hang-up by itself). A call whose page has not polled for 60 s, and whose visitor has not spoken in that
  time, is ended as `abandoned` (the tab closed or crashed without its end request), so it stops costing money and
  holding a slot.
- **Limits:** `BONA_WEB_CALL_MAX_S` (300 s a call), `BONA_WEB_CALL_MIN_PER_DAY` (120; a call starts only while its
  full 5 minutes still fit; kept in `<dataDir>/webcall-minutes.json`, Jeddah day), `BONA_WEB_CALL_MAX_LIVE` (3).
  There is no dollar stop: 120 min is at most about USD 12-30 a day; each call logs `webcall.end` with `usd`
  (estimate, transcription not included). Not counted in the brain's day/month stops.
- **Records:** one line per call in `<dataDir>/calls.jsonl` (`engine: 'webcall'`), the transcript masked
  (`minimise()`, plus every 3+ digit run in the visitor's lines). No audio is kept.
- **Guards:** the offer allow-list; a `session.updated` that differs from what the API sent hangs up
  (`webcall.tamper`); on shutdown (`app.drain`) live calls are hung up before the process exits.
- **Rollback:** remove `BONA_WEB_CALL=1` from `~/.secrets/bona-vps.env` and restart `bona-api`; the panel falls back
  to the phone bar by itself. `site.json concierge.webCall: false` hides the button without an API change.

## 2. HTTP contract

Every response is `Cache-Control: no-store`, and every response but the dashboard's own
pages is `Content-Type: application/json`. Browser-facing routes are CORS-allowlisted;
Retell-facing routes are token-gated and deliberately **not** CORS-readable, and neither
are the dashboard and its admin JSON.

One thing happens before any of that. A request whose `Host` is a legacy site host —
`bona.azoz.uk`, left stranded because GitHub Pages serves only one
custom domain — is answered with a `301` to the same path and query on `BONA_SITE`,
ahead of CORS, the rate limiters, the token check and the routing table. The old host's
DNS points at this API's tunnel for exactly that reason; see `BONA_LEGACY_HOSTS`.

| Route | Body → Response |
|---|---|
| `GET /health` | → `{ ok, service:"bona-api", version, uptimeS, retell:"ok"\|"error", db:"ok"\|"error", inventory:<count>, budget }` — 503 when `inventory` is 0 |
| `POST /v1/chat/session` | `{ locale, page?, attr? }` → `{ sessionId, greeting }` |
| `POST /v1/chat/message` | `{ sessionId, text, locale?, page? }` → `{ messages, actions, leadCaptured? }` |
| `POST /v1/chat/end` | `{ sessionId }` → `{ ok: true }` |
| | The three chat routes run on Retell by default. With `BONA_WEB_CHAT_BRAIN=1` (PLAN T28) they run on the brain instead (route `web`, see "The website chat on the brain" below): same bodies and answers, plus `429 { error:"busy" }` (a message of the session is still being answered) and `503 { error:"ai_unavailable" }` (the brain did not answer; the widget shows its offline card) |
| `POST /v1/call/token` | `{ locale, page?, attr? }` → `{ accessToken, callId }` |
| `GET /v1/call/:callId/context` | → `{ listings: Card[], updatedAt }` |
| `POST /v1/tools/<name>` | Retell custom tool (`X-Bona-Token:`) → a JSON string result |
| `POST /v1/retell/webhook?token=` | Retell agent events → `calls.jsonl` / `chats.jsonl` |
| `POST /v1/events` | one first-party event (`text/plain` or JSON, ≤ 8 KB) → `204`, or `400 { error:"bad_event", reason }` |
| `POST /v1/enquiry` | `{ form, name, phone, … }` from the site's forms → `{ lead_id }` |
| `GET /dashboard/*` | the owner's private dashboard — HTML, `bona_dash` cookie login by WhatsApp code (§10) |
| `GET`/`POST` `/v1/admin/*` | the same data as JSON and every write, behind the same cookie (§10) |

`page` is `{ url, title }` and becomes the dynamic variables `{{page_url}}` and
`{{page_title}}`; `locale` becomes `{{locale}}`. `attr` is the optional
`{ anon_id, session_id, ref, listing_id }` the widget reads from the site's
attribution script; the ids ride to Retell as `metadata`, come back on every tool
call, and are how a lead Dana saves inherits the campaign that brought the visitor.
Malformed ids are dropped, never a 400.

### Events

The site's `attribution.js` posts one object per visitor action:

```jsonc
{ "v": 1, "event_id": "mf3k2a1b-9c4e7f21", "ts": 1757150000000, "event": "whatsapp_click",
  "anon_id": "9f1c…32 hex", "session_id": "mf3k2a-7b1c", "ref": "K7Q2XR",
  "page": "/properties/bona-w003/", "locale": "en", "listing_id": "BONA-W003",
  "props": { "cta": "listing_whatsapp", "href": "https://wa.me/…" },
  "attr": { "first": { /* touch */ }, "last": { /* touch */ }, "fbp": "fb.1.…", "fbc": "fb.1.…",
            "ga": { "client_id": "123.456", "session_id": "1757149000" }, "scid": null, "ttp": null },
  "consent": { "analytics": true, "ads": true } }
```

A *touch* is `{ ts, landing, referrer, utm_source, utm_medium, utm_campaign,
utm_content, utm_term, utm_id, click_ids: { fbclid, gclid, … } }`. Browser event
names: `page_view listing_view gallery_open tour_open video_play brochure_download
whatsapp_click call_click form_submit consent_update concierge_open`. The server-only
names `concierge_chat_start concierge_call_start concierge_webcall_start lead_created lead_stage` are refused
from a browser. Shapes: `anon_id` 32 hex, `session_id` `[a-z0-9-]{6,24}`, `ref`
`[A-HJ-NP-Z2-9]{5,6}`, `event_id` `[a-z0-9-]{8,40}`, `listing_id` `BONA-W?\d{3}`;
strings are capped at 300 characters, `props` at 2 KB, the body at 8 KB; unknown keys
are dropped; a `ts` more than a week from now is replaced by now. Each event upserts
the session (first touch kept from the first event, last touch and consent moved) and
stores the event with the server's view: client IP, user agent, and Cloudflare's
`CF-IPCountry` (believed only from the tunnel, like the IP). A `whatsapp_click` is
queued for Meta's Conversions API under the same `event_id` the browser pixel sends,
so Meta de-duplicates the pair.

### Ref line

The site appends `Ref BONA-W003 · K7Q2XR` to every prefilled WhatsApp message —
the listing and the session's six-character code (alphabet
`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, no 0/O/1/I). `lib/attribution.mjs` reads it
back out of an inbound message, in any spelling a phone keyboard produces, and
ties the sender to the exact session that produced the click.

### Enquiry

`{ form: "contact"|"sell"|"listing", name, phone, interest, type, budget, location,
message, listing_id, page, locale, event_id, attr, consent }`. Name (≥ 2 characters)
and a phone that normalises (7–15 digits after Arabic digits and punctuation are
folded) are the only hard requirements; everything else is optional and capped. The
route records a `form_submit` event under the browser's own `event_id` (a no-op when
the site already sent it), creates or merges the lead (`channel: "form"`), messages
the owner, and answers `{ lead_id }`. The form posts here *before* it opens WhatsApp,
so a lead lands even when the visitor never sends the message.

### Leads

Every enquiry — WhatsApp, form, or Dana's `create_lead` — goes through one write
path (`createOrMergeLead` in `lib/leads.mjs`). A lead merges on the normalised phone
(`966593296933`, whatever the spelling), or failing that on the WhatsApp jid; a merge
fills what is empty and appends notes, never blanks a name, and leaves a touchpoint.
Source, medium and campaign are resolved once, at creation, from the visitor's
session's **last** touch (UTMs, else a click id, else the referrer host); the first
touch is kept alongside. Stages: `new contacted qualified viewing offer negotiation
won lost`. A new lead also writes a `lead_created` event queued for Meta, GA4 and
Snap, and still appends its line to `leads.jsonl`.

### Card

Returned inside `actions[].listing` and in the call context.

```jsonc
{
  "id": "BONA-005",
  "slug": "contemporary-villa-al-khalidiyah",
  "title":    { "en": "Contemporary Villa, Al Khalidiyah", "ar": "فيلا عصرية، الخالدية" },
  "district": { "en": "Al Khalidiyah", "ar": "الخالدية" },
  "price":    { "en": "SAR 6,700,000", "ar": "6,700,000 ر.س" },   // formatted, never computed
  "beds": 5, "baths": 8, "areaSqm": 640,
  "image": { "src": "https://…", "thumb": "https://…" },          // always absolute
  "url":   { "en": "https://bona-real-estate.com/properties/…/", "ar": "https://bona-real-estate.com/ar/properties/…/" }
}
```

Prices come from `listings.json` through the same formatter as `src/lib/i18n.ts`, with
each listing's price and category as the live site shows them, and a listing on sale only
when the site and `listings.json` both say so (`BONA_PUBLISHED_LISTINGS`, below). A listing
with no printed price formats as "Price on request" / "السعر عند الطلب" — the API never
estimates one (TAQEEM).

### Actions

`POST /v1/chat/message` returns `actions`, in this order:

```jsonc
{ "type": "show_listing", "listing": { /* Card */ } }   // Dana named a property
{ "type": "whatsapp", "message": "…" }                  // offer a WhatsApp button
{ "type": "navigate", "path": "/properties/houses/" }   // same-site path, validated
```

They are built from Dana's tool calls (`show_property`, `search_properties`) plus any
`[[navigate:…]]` / `[[whatsapp:…]]` / `[[show:…]]` marker in her reply. Markers are
stripped from the text before it reaches `messages`, so the widget never renders one.

### Errors

| Status | Meaning |
|---|---|
| 400 | malformed JSON, or empty `text`; `bad_event` on `/v1/events`; `bad_request` with a message on `/v1/enquiry` |
| 401 | wrong or missing tool token |
| 403 | `forbidden_origin` — an `Origin` that is not on the allowlist, or no `Origin` at all |
| 404 | unknown route, unknown tool, expired `sessionId` |
| 405 | known route, wrong method |
| 413 | body over 16 KB (8 KB on `/v1/events`) |
| 415 | a browser POST that is not `application/json` (`/v1/events` and `/v1/enquiry` also take `text/plain`) |
| 429 | `rate_limited` (`Retry-After` in seconds), or `session_limit` — this chat hit its turn cap |
| 500 | unexpected failure |
| 502 | `upstream_error` — Retell unreachable or broken |
| 503 | `not_provisioned` · `budget_exhausted` (the day's ceiling) · `billing` (Retell balance empty) |

**Who may call.** Browser routes are origin-checked **fail-closed**, *before* Retell is
contacted, before the body is parsed and before anything is written: an `Origin` that is
not on the allowlist is 403, and so is no `Origin` at all. CORS alone only stops the
browser *reading* the answer — by then the call has already cost money, created a lead and
messaged the owner.

This is defence in depth, not authentication. A non-browser caller sets whatever header it
likes, so what this actually turns away is the accidental and the scripted: a scraper, a
copied curl, a client written without thinking about it. Every legitimate caller is a
cross-origin `fetch` from the site, which the browser always stamps with an `Origin`, so
nothing real loses by it. What bounds a determined caller is the per-IP limiter and the
daily Retell budget below it. The token-gated Retell routes (`/v1/tools/*`,
`/v1/retell/webhook`) are unaffected — Retell sends no origin and authenticates with
`X-Bona-Token`.

The allowlist is `BONA_CORS_ORIGINS`, or `DEFAULT_ORIGINS` in `lib/cors.mjs` when that is
unset — and the site's own origin from `src/data/site.json` is unioned into it either way,
so a domain move cannot lock the browser out of its own API.

**Rate limits**, per IP, per minute: chat 30, `/v1/call/token` 6, `/v1/enquiry` 6,
`/v1/events` 240, call context 120, tool routes 600, and *failed* tool
authentications 10 — so Retell can call tools as freely as a conversation needs while
guessing the token gets you nowhere. Events and enquiries are never charged to the
daily Retell ceilings. Tool routes
authenticate before the body is read, so an unauthenticated caller never gets this
process to parse its JSON.

**Daily ceilings**, counted across everybody and reset at midnight Asia/Riyadh:
`BONA_MAX_CHATS_PER_DAY` (300), `BONA_MAX_CALLS_PER_DAY` (60) → 503
`budget_exhausted`; `BONA_MAX_TURNS_PER_SESSION` (40) → 429 `session_limit`. Each is
logged once when it trips, and `/health` carries the running counters. One address (an
IPv6 address counts as its /64) has its own share of the day on the website's routes:
`BONA_MAX_CHATS_PER_IP_PER_DAY` (20), `BONA_MAX_CALLS_PER_IP_PER_DAY` (4) → 429
`rate_limited` with `Retry-After` until midnight, without touching the day's counter
(`budget.ip_share_used` in the log, once per address and day).

---

## 3. curl examples

Every browser-facing route is origin-checked **fail-closed**: a request with an origin that
is not on the allowlist — or with no `Origin` header at all — is `403 forbidden_origin`
before anything is parsed, charged or written. So each example below states one. (The
token-gated Retell routes are the exception: Retell sends no origin, and it authenticates
with `X-Bona-Token` instead.)

```bash
API=https://api.bona-real-estate.com   # or http://localhost:4102 while testing

# health
curl -s $API/health | jq

# open a chat and ask something
SID=$(curl -s -X POST $API/v1/chat/session \
      -H 'Content-Type: application/json' -H 'Origin: https://bona-real-estate.com' \
      -d '{"locale":"ar","page":{"url":"https://bona-real-estate.com/ar/","title":"بونا"}}' | jq -r .sessionId)

curl -s -X POST $API/v1/chat/message \
  -H 'Content-Type: application/json' -H 'Origin: https://bona-real-estate.com' \
  -d "{\"sessionId\":\"$SID\",\"text\":\"أبغى فيلا في الخالدية\"}" | jq

curl -s -X POST $API/v1/chat/end -H 'Content-Type: application/json' \
  -H 'Origin: https://bona-real-estate.com' -d "{\"sessionId\":\"$SID\"}"

# a web-call token (the widget passes accessToken to RetellWebClient.startCall)
curl -s -X POST $API/v1/call/token -H 'Content-Type: application/json' \
  -H 'Origin: https://bona-real-estate.com' -d '{"locale":"en"}' | jq

# what Dana has shown during that call
curl -s $API/v1/call/<callId>/context | jq

# a first-party event, exactly as the site sends it (text/plain, no preflight) -> 204
curl -s -o /dev/null -w '%{http_code}\n' -X POST $API/v1/events \
  -H 'Content-Type: text/plain' -H 'Origin: https://bona-real-estate.com' \
  --data '{"v":1,"event_id":"mf3k2a1b-9c4e7f21","ts":1757150000000,"event":"whatsapp_click","anon_id":"9f1c9f1c9f1c9f1c9f1c9f1c9f1c9f1c","session_id":"mf3k2a-7b1c","ref":"K7Q2XR","page":"/properties/bona-w003/","locale":"en","listing_id":"BONA-W003","props":{"cta":"listing_whatsapp"},"attr":{"first":{"utm_source":"meta","utm_medium":"paid"},"last":{"utm_source":"meta","utm_medium":"paid"}},"consent":{"analytics":true,"ads":true}}'

# an enquiry form -> { lead_id }.  The site posts this as text/plain + keepalive (a CORS
# simple request, no preflight) so the lead survives the hand-off to WhatsApp on mobile;
# application/json is accepted too.  The routes that spend Retell money stay JSON-only.
curl -s -X POST $API/v1/enquiry -H 'Content-Type: text/plain' -H 'Origin: https://bona-real-estate.com' \
  -d '{"form":"listing","name":"Sara","phone":"0500000000","listing_id":"BONA-W003","message":"Still available?","attr":{"anon_id":"9f1c9f1c9f1c9f1c9f1c9f1c9f1c9f1c","session_id":"mf3k2a-7b1c","ref":"K7Q2XR"}}'

# a tool webhook, exactly as Retell sends it
TOKEN=$(grep '^BONA_TOOL_TOKEN=' ~/.secrets/bona-services.env | cut -d= -f2)
curl -s -X POST "$API/v1/tools/search_properties" \
  -H "X-Bona-Token: $TOKEN" -H 'Content-Type: application/json' \
  -d '{"call":{"call_id":"c1"},"name":"search_properties","args":{"district":"Al Khalidiyah"}}'
```

The tool response body is a **JSON string** whose content is compact JSON — the shape
Retell's own example returns (`res.json("…")`). Retell truncates tool results at
~4000 characters, which is why `search_properties` returns at most five slim rows.

---

## 4. Environment

Secrets are read by the process itself from `~/.secrets/*.env` (mode 0600) and are
never logged. `process.env` always wins over a file.

| File | Keys used |
|---|---|
| `~/.secrets/retell.env` | `RETELL_API_KEY` |
| `~/.secrets/evolution-api.env` | `EVOLUTION_API_URL`, `EVOLUTION_API_KEY` |
| `~/.secrets/bona-services.env` | everything below |
| `~/.secrets/bona-marketing.env` | `META_PIXEL_ID`, `META_CAPI_TOKEN`, `META_TEST_EVENT_CODE`, `GA4_MEASUREMENT_ID`, `GA4_API_SECRET`, `SNAP_PIXEL_ID`, `SNAP_CAPI_TOKEN` — read after `bona-services.env`, so it wins over it; every key optional, and a missing one skips that destination rather than failing (the fan-out marks those rows `skipped`). Template: `deploy/bona-marketing.env.example`, copied there by `install.sh` |
| `~/.secrets/bona-vps.env` | the VPS's own `BONA_*` knobs (the full-automation keys below) — VPS only, written there (0600), read **last**, so it wins over every other file (`process.env` still wins over it). Not in `deploy/vps/lib.sh` `SECRET_FILES`, so `sync-secrets.sh` never overwrites it. Missing = `{}` |

The AI key (`~/.secrets/bona-brain.env`) and the mailbox password (`~/.secrets/bona-mail.env`) are not
in this list on purpose: each is read only by the module that needs it, so neither reaches `cfg.env`.
`lib/config.mjs` never reads a generic `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`, and drops every
`OPENAI_*` / `ANTHROPIC_*` / `BONA_OPENAI_*` / `BONA_ANTHROPIC_*` name from `cfg.env`.

| Variable | Default | Notes |
|---|---|---|
| `BONA_API_PORT` | `4102` | `4120` on the VPS (set in its unit; 4102 is taken there) |
| `BONA_API_HOST` | `127.0.0.1` | the tunnel is the only way in |
| `BONA_SITE` | `https://bona-real-estate.com` | used to absolutise image and page URLs |
| `BONA_PUBLIC_API` | `https://api.bona-real-estate.com` | baked into the Retell tool URLs |
| `BONA_TOOL_TOKEN` | *(generated)* | 32 hex; gates `/v1/tools/*` and the webhook |
| `BONA_DIAL_KEY` | unset | the Call button's ticket key (32+ characters, distinct from every other setting; also in the PC's `~/.secrets/bona-desk.env`); unset = `POST /v1/admin/dial` answers 404 `off` |
| `BONA_DESK_ORIGIN` | `https://call.bona-real-estate.com` | Bona's phone page, where a dial ticket is sent; an https origin only, anything else is the default |
| `BONA_ALLOW_QUERY_TOKEN` | `0` | `1` also accepts `?token=` on `/v1/tools/*` (the webhook always does) |
| `BONA_TRUSTED_PROXY` | — | comma separated; addresses allowed to set `CF-Connecting-IP` |
| `BONA_DATA` | `~/bona-data` | `bona.db`, `leads.jsonl`, `calls.jsonl`, `chats.jsonl`, `published-listings.json` |
| `BONA_DB_FILE` | `$BONA_DATA/bona.db` | the SQLite store (WAL; created 0600) |
| `BONA_REPO` | `~/bona-bot` | checkout whose `src/data/listings.json` is served |
| `BONA_INVENTORY_FILE` | — | overrides the two rules above outright |
| `BONA_PUBLISHED_LISTINGS` | `1` when `NODE_ENV=production` (the VPS unit), else `0` | serve each listing's price and category from the live site's `/social-catalogue.json` on `BONA_SITE`, available only when the site and the committed file both say so (lib/published-listings.mjs); `0` is the kill switch |
| `BONA_CORS_ORIGINS` | site, Pages, localhost:4321 | comma separated |
| `BONA_LEGACY_HOSTS` | `bona.azoz.uk` | comma separated; each is 301'd to `BONA_SITE`, path and query kept. Anything listed must also be routed to the tunnel via `BONA_EXTRA_HOSTNAMES` |
| `BONA_RETELL_VOICE_AGENT_ID` / `_CHAT_AGENT_ID` | from `ids.json` | env wins |
| `BONA_RETELL_WA_CHAT_AGENT_ID` | `waChatAgentId` from `ids.json` | Dana's WhatsApp chat agent (Phase 4); env wins. Without one, `/health` says `dana.configured: false` and nothing is sent |
| `BONA_RETELL_MODEL` / `_MODEL_FALLBACK` | `claude-4.6-sonnet` / `gpt-4.1` | |
| `BONA_RETELL_SEPARATE_CHAT_AGENT` | `1` | `0` reuses the voice agent for chat |
| `BONA_RETELL_MOCK` | `0` | `1` answers chat locally, contacts no one |
| `BONA_WA_NOTIFY` | `1` | `0` stops the WhatsApp lead note and team members' replies from the dashboard inbox; login codes still go |
| `BONA_WA_POLL` | `1` | the in-process WhatsApp poller defaults to ON inside the process (`lib/config.mjs`); opt out with `BONA_WA_POLL=0` in `bona-services.env`. No unit sets it — an `Environment=` line would override the file (§10) |
| `BONA_WA_POLL_MS` | `20000` | poll interval; each tick reads the last 2 minutes of `chat/findMessages`, and one tick in 5 minutes reads 1 hour back instead, for a message that WhatsApp hands over late (§10). 20 s since Phase 2 of the team inbox (it was 45 s); the VPS sets it in `bona-services.env`, and a value there wins over this default |
| `BONA_WA_INSTANCE` | `abdulaziz-personal` | the Evolution instance every read and send uses (poller, backfill, notes, codes, replies, Dana). On the VPS `bona2` (Bona's own WhatsApp) since the 26 Nov 2026 cutover (the first instance, `bona`, was logged out by WhatsApp and deleted); the PC file keeps `abdulaziz-personal` for bona-intake |
| `BONA_WA_INSTANCE_JID` | unset | that instance's own number (`966576267694@s.whatsapp.net` on the VPS): the chat the poller never reads, the number a sent record's alt may name, outside the shared send budget. Unset or blank = `BONA_OWNER_JID`, the state before the move: removing the line is the rollback. Never defaulted by `provision.mjs`; a value that is not a phone jid is treated as unset (the owner's number; `/health` `ownNumber` = `"invalid"`) and logged at start-up (`wa.instance_jid_invalid`, no value) |
| `BONA_OWNER_JID` | `966593296933@s.whatsapp.net` | the owner: where lead notes and his login codes go (sent from the instance), the owner account seeded on every start, the one login code that may pass the Sending switch |
| `BONA_FANOUT_MS` | `20000` | fan-out worker interval (Meta CAPI, GA4 MP, Snap CAPI) |
| `BONA_DB_FILE` | `${BONA_DATA}/bona.db` | the SQLite lead store (0600); set only to move it |
| `BONA_DASH_COOKIE_DAYS` | `30` | how long a dashboard login lasts (the `bona_dash` cookie and its row in `auth_sessions`) |
| `BONA_RATE_CHAT` / `BONA_RATE_TOKEN` | `30` / `6` | per IP per minute |
| `BONA_RATE_TOOL` / `BONA_RATE_TOOL_AUTH_FAIL` | `600` / `10` | per IP per minute |
| `BONA_MAX_CHATS_PER_DAY` / `BONA_MAX_CALLS_PER_DAY` | `300` / `60` | reset at midnight Asia/Riyadh |
| `BONA_MAX_CHATS_PER_IP_PER_DAY` / `BONA_MAX_CALLS_PER_IP_PER_DAY` | `20` / `4` | one address's share of the day (IPv6: its /64); a bad value or 0 is the default |
| `BONA_MAX_TURNS_PER_SESSION` | `40` | one chat cannot run for ever |
| `BONA_RATE_EVENTS` / `BONA_RATE_ENQUIRY` | `240` / `6` | per IP per minute |
| `BONA_FANOUT_MS` | `20000` | ad-platform fan-out worker interval; `0` turns the worker off |
| `BONA_FANOUT_REQUIRE_CONSENT` | `1` | fan out only for a session that accepted ads (PDPL) |
| `BONA_WA_LINKED_AT` | unset | full automation: when Bona's own number was linked, an ISO instant **with its offset** (`2026-11-26T05:25:00+03:00`); unset or anything else = the strictest warm-up tier |
| `BONA_WA_PERSONAL_INSTANCES` | `abdulaziz-personal` | comma separated; instances that are never Bona's (the identity guard). `abdulaziz-personal` is always in the list |
| `BONA_DANA_TURNS_MONTH_ALERT` | `1500` | a volume alert at 80% and 100% of this many turns a month |
| `BONA_GCAL_SA_FILE` / `BONA_GCAL_CALENDAR_ID` / `BONA_GCAL_EXTRA_BUSY_IDS` | unset | the viewing calendar: the service-account key file, the calendar id, extra busy calendars (comma separated); env only, never the repo |
| `BONA_KUMA_WA_LINK_PUSH` | unset | the Kuma push URL for the WhatsApp link probe |
| `BONA_BRAIN_MODEL` / `_BACKUP_MODEL` / `_CLASSIFY_MODEL` | `gpt-5.6-sol` / `gpt-6.1-terra` / `gpt-6.1-terra` | the AI service's models; a value that is not a plain model id is the default |
| `BONA_BRAIN_BACKUP_MODE` | `answer` | `answer` or `handover` (the backup is never called); any other value is `handover` |
| `BONA_BRAIN_MONTH_ALERT_USD` / `_DAY_STOP_USD` / `_MONTH_STOP_USD` | `40` / `20` / `300` | the month check-in alert and the runaway stops, in $; a value that is not a plain positive number is the default |
| `BONA_WEB_CHAT_BRAIN` | unset | `1` (exactly) puts the website chat on the brain (PLAN T28); unset or anything else keeps the Retell chat path. Written to `bona-vps.env` only with the owner's OK; rollback = remove the line and restart |
| `BONA_EVENTS_PRUNE` | unset | `1` (exactly) lets the daily upkeep DELETE old rows (step `events.prune`: events and site sessions older than 13 months, fan-out rows done more than 30 days ago, audit rows older than 13 months; see *Polling and upkeep*). Unset or anything else deletes nothing: the line only counts the rows it would delete. It deletes live data, so it is written to `bona-vps.env` only with the owner's yes; off = remove the line and restart |

Inventory resolution order: `BONA_INVENTORY_FILE` → `$BONA_REPO/src/data/listings.json`
→ the checkout the service is running from. The file's mtime is checked with one cheap
`stat`, at most every 30 seconds, and the file is re-read as soon as it changes — so a
WhatsApp-intake publish is being served within half a minute, without a restart. Failing
that it is re-read every 10 minutes anyway. A broken `listings.json` keeps the last good
copy in memory; a *first* load that yields nothing makes `/health` answer
`503 { ok: false, inventory: 0 }` rather than quietly serving an empty portfolio.

The committed file is not what the site shows. The deploy (`deploy.yml`) runs
`scripts/sync-listings.mjs` in the build runner — status, price and tour from TK's public
list (every page), plots over the land cap or without a price it can read in full dropped —
and builds the site from that copy; nothing is committed back. If any page of TK's list cannot
be read (or does not add up, or the list moved while it was read), the sync exits 1 and the
deploy stops before it builds, so the site and its catalogue stay as they were (owner
decision, 6 Dec 2026). So with `BONA_PUBLISHED_LISTINGS` on,
the API reads the live site's `/social-catalogue.json` (every built listing) at start and
every 10 minutes (after a
failure, the next request that comes 1 minute later or more tries again) and serves each
committed listing the site lists, with the site's price and category (the category
travels with the price: the validator checks the two together, and it is the section the site
lists the listing in). Its status is `available` only when the site and the committed file
both say so: a listing committed as sold or reserved keeps that status while the site has not
rebuilt yet (a delayed or failed deploy), so it is not quoted and gets no viewing slot, and one
committed as available that the site has off sale takes the site's status. Off sale on both
sides, the committed status is kept (committed reserved, site sold: reserved; neither is
quoted or booked). (So a listing committed as sold that TK puts
back on sale stays off sale in the API until `listings.json` says available again.) A listing
the site does not list is not served (taken off by the sync, or committed after the last build), nor is one the
site lists under another type than the committed file (a type change one side has not caught up with: the site's
price never goes out under another type). A catalogue is used whole or not at all: one with fewer
than 24 or more than 80 listings (the validator's count), an id, a type or a price the site's
validator refuses (a currency, period or Sakani price `validate.mjs` would not build) or a
plot at or above the land cap is a failed refresh, and
a committed plot is served only at a price under the cap (the rules are copied into `lib/published-listings.mjs`, since the VPS checkout has no
`scripts/`; `scripts/test/published-listings-parity.test.mjs` holds them to the site's). The last
good catalogue is kept in `$BONA_DATA/published-listings.json` (id, status, category, type
and price only), and a restart starts from it, so a plot the site took off stays off while the site cannot be
reached. With no catalogue yet and no kept one (the first start) it serves the file without
its land plots until the site answers: a plot is the one kind the sync takes off (the land
cap, no published price), and only the site knows which plots it shows. A failed refresh
keeps the last good catalogue, but once no GET has confirmed it for 30 minutes (a kept one
counts from its `savedAt`, which every good GET rewrites) its plots are held back the same way until the site answers again
(a listing is served only when both sides give it the same type, so a plot by either side's type is held back);
houses and apartments keep the last price the site showed (journal: `listings.published`,
`listings.published_cached`, `listings.published_failed` with `serving` =
`last_catalogue`, `last_catalogue_without_land` or `committed_file_without_land`,
`listings.published_cache_failed`).

---

## 5. Provisioning Retell

```bash
cd ~/bona/services

node api/retell/provision.mjs --dry-run   # prints every payload, calls nothing
node api/retell/provision.mjs             # creates or updates, writes retell/ids.json
node api/retell/provision.mjs --publish   # also publishes the three agents (voice, chat, WhatsApp chat)
node api/retell/provision.mjs --rebuild-kb  # replace the knowledge base after a site move
node api/retell/provision.mjs --ensure-env  # only create ~/.secrets/bona-services.env
node api/retell/provision.mjs --whatsapp-only  # only Dana's WhatsApp LLM + chat agent
```

Idempotent: it reads `api/retell/ids.json` (committed — ids are not secrets), verifies
each object still exists in Retell, and updates it in place. An id that has been
deleted upstream is recreated; a knowledge base created by hand is adopted by name.
Re-running never leaves duplicate agents in the account.

What it creates:

1. **Knowledge base "Bona site"** — `knowledge_base_urls: [/llms-full.txt, /llms.txt]`,
   `enable_auto_refresh: true` (Retell re-fetches every 12 h). `POST /create-knowledge-base`
   is `multipart/form-data`, and an array field is **one** field holding a JSON-encoded
   array — verified against the live API on 2026-09-06: repeating the field name gives a
   500, and so does sending a JSON body.
   **After a site move, use `--rebuild-kb`.** Retell has no endpoint that re-points a
   knowledge base at new URLs, so a base created for the old domain keeps auto-refreshing
   URLs that now 404 — a silent decay, since nothing errors. A plain run therefore compares
   the base's `knowledge_base_sources` against `BONA_SITE` and warns; `--rebuild-kb` creates
   the replacement, moves the LLM's `knowledge_base_ids` to it, and only then deletes the old
   one, so a failure anywhere leaves Dana on a stale base rather than on none.
2. **Retell LLM "Bona Dana"** — `general_prompt` from `api/retell/prompt.md`, bilingual
   `begin_message`, `start_speaker: agent`, `knowledge_base_ids`, and three custom
   tools pointing at `${BONA_PUBLIC_API}/v1/tools/<name>`, each carrying the token in an
   `X-Bona-Token` header (Retell's `CustomTool` takes a `headers` object, so the token
   never enters a URL). The agent `webhook_url` still carries `?token=`: Retell sends no
   custom headers with agent webhooks, only its own `X-Retell-Signature`.
   Model `claude-4.6-sonnet`, falling back to `gpt-4.1` on any 4xx.
3. **Voice agent "Bona Dana (voice)"** — `11labs-Nyla` / `eleven_flash_v2_5`,
   `language: ["ar-SA","en-US"]`, responsiveness 1, interruption sensitivity 0.8,
   backchannel on, 30 s silence hang-up, 15 min cap, webhook → `/v1/retell/webhook`.
4. **Chat agent "Bona Dana (chat)"** — the same LLM through `POST /create-chat-agent`.
5. **Retell LLM "Bona Dana (WhatsApp)"** — Dana's WhatsApp LLM (`prompt-whatsapp.md`) on the
   same knowledge base, with three tools: `search_properties`, `search_units`, `request_human`.
6. **Chat agent "Bona Dana (WhatsApp)"** — her WhatsApp chat agent on that LLM: 24 h
   session (`end_chat_after_silence_ms`), no webhook (bona-api keeps the transcript itself).

**Why two agents.** Retell models chat agents as their own object: `/create-chat-agent`
and `/update-chat-agent/{id}` are separate endpoints from `/create-agent`, an agent
carries a read-only `channel` field (`"voice"` on the existing "Lisa" agent), and
`POST /create-chat` documents `agent_id` as "the chat agent to use for the chat" — a
voice agent id is not accepted. Both agents share one Retell LLM, so the persona,
prompt and tools live in exactly one place. Set
`BONA_RETELL_SEPARATE_CHAT_AGENT=0` to fall back to a single agent if that ever
changes.

**Publishing.** Not required: the existing "Lisa" agent runs unpublished (draft
version 0) and `create-web-call` / `create-chat` accept it. `--publish` is there if a
future account setting demands a published version.

**`--whatsapp-only`** creates or updates only Dana's WhatsApp objects: the Retell LLM "Bona Dana (WhatsApp)" (`prompt-whatsapp.md`, the same knowledge base, three tools: `search_properties`, `search_units`, `request_human`) and the chat agent "Bona Dana (WhatsApp)". The site's objects and Lisa's are not touched. It needs a knowledge base id already in `ids.json`; without one it stops and says to run the full provisioning (no flag) first. Ids go to `retell/ids.json` as `waLlmId`, `waChatAgentId` and `waModel`. `--rebuild-kb` is ignored with it.

After provisioning, restart the service so it picks up the new ids (the live one is on the VPS;
`ids.json` reaches `/opt/bona` with the next `bona-repo-sync` pull, or run `deploy.sh`):

```bash
ssh hermes-vps sudo systemctl restart bona-api
```

---

## 6. Install and run

### Where it runs (since 2026-09-08): the VPS

The live `bona-api` runs on the VPS (`ssh hermes-vps`) as **system** units in `/etc/systemd/system`
that run as user `azoz` (`User=azoz`, driven with `sudo systemctl`, never `systemctl --user`):
`bona-api.service` (port **4120**, loopback) and `cloudflared-bona.service` (tunnel `bona`, hostnames
`api.bona-real-estate.com`, `bona-api.azoz.uk`, `bona.azoz.uk`), from a sparse checkout of this repo
at `/opt/bona` that `bona-repo-sync.timer` fast-forwards every 5 minutes (so listings published by
the intake reach Dana's inventory without a deploy). Data: `~/bona-data`. Secrets: `~/.secrets/*.env`.
Why system units: Ubuntu 24.04 restricts unprivileged user namespaces, and a `systemctl --user` unit
cannot apply the hardening directives (`ProtectSystem`, `PrivateTmp`, …) — it dies with
`218/CAPABILITIES`; the same directives under `User=` in a system unit run fine (first live attempt,
2026-09-08). `azoz` has passwordless sudo, and every script uses `sudo -n` (never a prompt).

| I want to… | Run |
|---|---|
| deploy a code change (pull, test, snapshot, restart, health) | nothing: `bona-auto-deploy.timer` does it after a merge (below, "The automatic deploy"); by hand: `ssh hermes-vps bash /opt/bona/services/deploy/vps/deploy.sh` |
| see logs | `ssh hermes-vps sudo journalctl -u bona-api -f` (tunnel: `-u cloudflared-bona`) |
| unit status / restart by hand | `ssh hermes-vps sudo systemctl status bona-api cloudflared-bona` / `… sudo systemctl restart bona-api` |
| is the repo-sync timer ticking | `ssh hermes-vps sudo systemctl list-timers bona-repo-sync.timer` |
| check readiness / what is missing | `ssh hermes-vps bash /opt/bona/services/deploy/vps/install-vps.sh --check` |
| copy changed secrets from the PC | `bash services/deploy/vps/sync-secrets.sh` (on the PC) |
| undo the WhatsApp move | on the VPS only: the two `BONA_WA_INSTANCE*` env lines back, then `ssh hermes-vps sudo systemctl restart bona-api` (cutover runbook R1, minutes); the PC twin stays locked (below) |
| bring it back to the PC | first switch the automatic deploy off and let a deploy that runs finish: `ssh hermes-vps 'sudo -n systemctl disable --now bona-auto-deploy.timer && while [ "$(sudo -n systemctl is-active bona-auto-deploy.service)" = activating ]; do sleep 5; done && flock ~/bona-data/deploy/deploy.lock true'` (the loop waits for a run the timer has started; `flock` returns when no deploy runs, a hand deploy too); then `bash services/deploy/vps/rollback.sh [--copy-back]` (on the PC): refuses while the PC twin is locked, and until it has its WhatsApp drop-in (below); unlock only with the owner. Moving to the VPS again: switch the timer back on after `cutover.sh` |

`install.sh` in this directory is the **PC/WSL** installer and is kept only for rollback; its units
are disabled on the PC. `bona-intake` (WhatsApp PDF → listing) still runs on the PC — it needs the
owner's Claude login — and never talks to the API. Scripts: the header comment of each script in
`services/deploy/vps/`; the move itself: `docs/superpowers/specs/2026-09-08-bona-api-vps-move-design.md`.

**The PC `bona-api` twin since the WhatsApp move (2026-11-19).** The user unit is disabled but its
preset is `enabled`, and the PC's `~/.secrets/bona-services.env` keeps
`BONA_WA_INSTANCE=abdulaziz-personal` for bona-intake. Started as it is, the twin would poll the
owner's personal WhatsApp again and undo A2Z go-live item 7.

*Locked at the switch* (owner decision 2026-11-19, "Lock the PC backup"; cutover runbook B5a). The
unit gets the drop-in `~/.config/systemd/user/bona-api.service.d/locked.conf` with
`AssertPathExists=!%h/.config/systemd/user/bona-api.service.d/LOCKED`, and that `LOCKED` file
beside it. While the file exists systemd refuses every start of the unit (a reboot, a manual
`systemctl --user start`, an older checkout's script), and `install.sh` and `rollback.sh` refuse
before they write, stop or start anything, saying why (lib.sh `pc_twin_lock_check`;
`install.sh --uninstall` still runs). After the switch the fall-back is the VPS env alone (table
above), not this PC. Unlock only with the owner, one command (the drop-in left behind changes
nothing): `rm ~/.config/systemd/user/bona-api.service.d/LOCKED`.

Once unlocked, never start it by hand. `rollback.sh`
starts it, and refuses before it stops anything on the VPS unless the unit loads a drop-in whose env
file is read after the shared one and names Bona's own instance and number (lib.sh
`pc_wa_dropin_ok`; a later `EnvironmentFile=` wins, and the process env wins over the files it loads
itself, `lib/env.mjs`). The refusal prints the steps; they are:

    # ~/.config/systemd/user/bona-api.service.d/wa-own-number.conf
    [Service]
    EnvironmentFile=%h/.secrets/bona-api-pc-wa.env
    # ~/.secrets/bona-api-pc-wa.env (0600): BONA_WA_INSTANCE=bona2 and BONA_WA_INSTANCE_JID=966576267694@s.whatsapp.net
    # then: systemctl --user daemon-reload

`rollback.sh --personal-instance` starts the twin on the personal number instead, with a warning:
only once the VPS env and the site are back on that number (cutover runbook R1 + R2). It refuses,
before it stops anything, while the unit still loads `bona-api-pc-wa.env`: the twin would otherwise
poll and send through Bona's instance after all. It prints the two commands that take the drop-in
away (`rm` the `.conf` above, then `systemctl --user daemon-reload`).

`sync-secrets.sh` keeps the VPS's own lines for the keys set there on purpose (lib.sh `vps_keep_keys`):
in `bona-services.env` `BONA_WA_INSTANCE` / `BONA_WA_INSTANCE_JID`, `BONA_WA_POLL_MS` and the push pair
`BONA_VAPID_PUBLIC` / `BONA_VAPID_PRIVATE`; in `bona-marketing.env` the three `TIKTOK_*` keys. Any other key a
VPS file has and the PC copy lacks stops the copy before anything is sent, with the key names (never a value):
add it to the PC file, or run `sync-secrets.sh --force` to drop it on the VPS. It copies nothing when it cannot
read the VPS, or when an answer is not whole (each one gives every file a record and ends with `= end`) or does not
look like the VPS files (a banner or a profile script on stdout, two reads that disagree). Every read of a key line,
on both machines and in the merge, is one awk function (lib.sh `KEY_AWK`) that reads it as `lib/env.mjs` does,
white space included (a BOM, a no-break space, `export ` with a space). Run it only from a checkout that has these
guards (PR-INFRA, 2026-11-27).

`deploy.sh` snapshots `~/bona-data/bona.db` after the tests and before the restart (`db-snapshot.mjs`:
VACUUM INTO, 0600, integrity-checked, `~/bona-data/release-backups/bona-deploy-<UTC time>.db`, newest 5 kept,
never the one just made; a file without Bona's schema, such as a zero-byte one, is refused; one run per label
at a time, `release-backups/.bona-<label>.lock`); a failed snapshot leaves the running service as it is. Each
deploy also deletes every snapshot in `release-backups` older than 30 days, of every label (`--max-age-days 30`,
judged by the UTC time in its name), and every temp copy a snapshot run that was killed left behind
(`.bona-<label>-<UTC time>.db.<pid>.<random>.partial`, a whole copy when the run died after the copy and before it
was checked and named) once its file is older than 1 day; a younger one can be a run still writing it, so it stays.
Other files and sub-folders there are not touched. A copy by hand:
`ssh hermes-vps '~/.local/opt/node-v24.19.0-linux-x64/bin/node /opt/bona/services/deploy/vps/db-snapshot.mjs --label pre-v8'`;
its own run deletes nothing, and the first deploy after it is 30 days old deletes it. Nothing deletes a snapshot
between deploys: when no deploy has run for a while, the copies there can be older than 30 days, so delete them by
hand (`ls ~/bona-data/release-backups`; the name says when each was made). The snapshots are whole copies of
bona.db, so every lead and conversation is in them, including conversations the live database has deleted since: a
deletion request must reach `~/bona-data/release-backups` too (delete the person's rows from each copy, or delete
the copies and take a new one), and a labelled copy such as `pre-v8` can be deleted by hand sooner, once its
migration is verified. The privacy notice (`src/data/privacy.json`) does not name these copies yet: the two copies
it says the automatic deletion does not reach are the WhatsApp gateway and the phones; the sentence on database
backups kept for up to 30 days comes with PR-D1 (PLAN T15), not with this change.

To restore a snapshot (the last resort, owner OK; on the VPS; the copies there are the newest 5 deploys and any copy
by hand, going back at most 30 days before the last deploy): switch the automatic deploy off
(`sudo -n systemctl disable --now bona-auto-deploy.timer`, and back on at the end), wait while a run it has started
goes on (`while [ "$(sudo -n systemctl is-active bona-auto-deploy.service)" = activating ]; do sleep 5; done`:
`is-active` without `--quiet`, because a run that goes on reads `activating`; do not stop that run, it may be past
its restart), then wait until no deploy runs (`flock ~/bona-data/deploy/deploy.lock true` returns once a deploy that
runs has finished; a hand deploy too must not run during a restore), stop bona-api (`sudo -n systemctl stop bona-api`),
check that nothing else has the database open (`ls -l /proc/[0-9]*/fd 2>/dev/null | grep -F bona-data/bona.db`
prints nothing), move `~/bona-data/bona.db-wal` and `~/bona-data/bona.db-shm` aside (SQLite replays a WAL left
beside the restored file onto it, so the restore would quietly not restore), copy the snapshot to
`~/bona-data/bona.db`, `chmod 600` it, then start bona-api (`sudo -n systemctl start bona-api`). At that start the
leads taken after the snapshot come back from `leads.jsonl` (`import.legacy` in the log says how many): the name, the
number and the enquiry, not the chat, the stage or notes added later. To read older lines of the file again, stop bona-api,
set the mark back and start it (the VPS has no `sqlite3` program, so with the pinned node):

```bash
~/.local/opt/node-v24.19.0-linux-x64/bin/node -e 'const { DatabaseSync } = require("node:sqlite");
new DatabaseSync(process.argv[1]).prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run("legacy_import_until", process.argv[2]);' \
  ~/bona-data/bona.db <time in ms, above 0>
```

The time must be above 0 (0 counts as no mark: nothing older comes in); 1 reads every line that has a time.
Every line after that time whose lead is not in the store comes in, also a person deleted by hand.

### The automatic deploy (since 16 Dec 2026)

A merge to main is live in about 10 minutes. A PR that needs a hand step on the server before its code starts (a new secret, a unit) gets that step first, or stays on hold with that reason.

`bona-auto-deploy.timer` (a system unit like the others, run as `azoz`) deploys main by itself, the way TK does;
no Claude session is needed. Every 5 minutes, two minutes after the repo-sync timer, `auto-deploy.sh` fetches main
and compares it with the code bona-api runs. When something bona-api loads at start changed (lib.sh
`RESTART_PATHS`: `services/api` without its tests, eval and bin tools and the Retell provisioning files
`retell/provision.mjs`, `retell/prompt.md` and `retell/prompt-whatsapp.md`, plus `services/package.json` and
`src/data/site.json`), it runs `deploy.sh`, the same steps as a hand deploy (tests with the pinned node, snapshot,
restart, /health), and sends the owner one Telegram message. A listings commit of the intake, a site page or a
docs change restarts nothing: the API re-reads the listings by itself. The message goes through the bot and chat of
Uptime Kuma's Telegram notification (`telegram-send.sh`, as `/usr/local/lib/power-back` does), with no AI and
without bona-api, so a failure is told while the API is down.

| I want to… | Run (on the VPS: `ssh hermes-vps '…'`) |
|---|---|
| switch it off | `sudo -n systemctl disable --now bona-auto-deploy.timer` |
| switch it on | `sudo -n systemctl enable --now bona-auto-deploy.timer` |
| see what it did | `sudo journalctl -u bona-auto-deploy -n 50`; `systemctl list-timers bona-auto-deploy.timer` |
| see what is live | `cat ~/bona-data/deploy/deployed-commit` (the full commit) |
| see every deploy | `tail ~/bona-data/deploy/history`: UTC time, from, to, `hand` or `auto`, snapshot file |
| read a deploy's output | `ls ~/bona-data/deploy/logs/` (one file per automatic deploy, the newest 30) |

`install-vps.sh` installs the two units and never switches them on or off, so a re-run keeps the owner's OFF. It
takes the deploy lock before it touches the checkout: while a deploy runs it stops at once and changes nothing; run
it again when that deploy has finished.

- **Messages.** Live: `Bona API live: <commit> "<subject>" (was <commit>). Way back: revert on main. Snapshot:
  <file>.` Failed: the step (pull, tests, check, snapshot, prepare, restart, health, record, history), whether
  the API still runs the OLD code or is (or may be) on the NEW code and NOT healthy, and the log. One message per
  failure of one code, not one per try. Told once each, too: main could not be fetched for more than an hour (an
  expired access key, or a fetch that stalls: 2 minutes is a failed fetch), and the deploy lock was held for more
  than an hour (a hand deploy that hangs); a fault not seen for 15 minutes (the timer was off) starts a new hour.
  `bona-repo-sync.timer` that did not start again (after a deploy, or after the repair below) is its own message,
  at most once a day. A message Telegram does not take waits in `~/bona-data/deploy/spool/` and goes with the next
  run, a run that finds the lock busy too (dropped after a day, with a line in the journal).
- **The way back** is a revert on main: it is deployed like any other code, tests and snapshot first. There is no
  automatic rollback. Restoring a snapshot stays the hand job above, with the owner.
- **Tries.** A failure before the restart (pull, tests, snapshot) is tried again up to 3 times, then once an hour,
  while main has that code (a listings commit on top is the same code). A code that was restarted and not
  confirmed healthy (restart, health or record failed, or a deploy was killed after the restart;
  `~/bona-data/deploy/started-commit` names it) is not tried again at all: every try takes a snapshot and only
  the newest 5 are kept, so the copy from before that code's migrations would go. Other code on main (a fix or a
  revert), or a hand deploy that passes, ends the wait; `rm ~/bona-data/deploy/attempts` gives a code that failed
  before its restart a try now. For the 3 tries, a change to the tests or to the deploy scripts is other code too
  (lib.sh `CAP_PATHS`): a fix to a test that fails only on the VPS is tried at once.
- **One deploy at a time.** Hand and automatic deploys share the lock `~/bona-data/deploy/deploy.lock`. A hand
  deploy while another one runs stops at once, does nothing and says so: the one that runs deploys the head of
  main; read the history when it is done. The timer skips its turn while any deploy runs. The "BONA-DEPLOY by
  <who>" line that sessions wrote is not needed any more.
- **When it does nothing.** While bona-api is disabled on the VPS (`rollback.sh` disables it and leaves this timer
  as it is, so the VPS never starts a second API) or stopped (a snapshot restore). A deploy that runs looks again
  before the snapshot and before the restart: when a person stopped or disabled bona-api meanwhile, it stops there
  (step check) and does not start it. Before a restore or a move back to the PC, still switch the timer off and
  wait for the lock (above), so that no deploy runs at all.
- **A killed deploy and the repo-sync timer.** `deploy.sh` pauses `bona-repo-sync.timer` and writes
  `~/bona-data/deploy/repo-sync-paused` until the timer runs again. A deploy killed in between (SIGKILL) leaves the
  file; the next deploy starts the timer at its end, or the next run of this timer that deploys nothing starts it,
  and says so in its output; only while bona-api and the repo-sync timer are both enabled. A timer that a person
  stopped has no such file and stays stopped. To keep it stopped after a killed deploy: `rm
  ~/bona-data/deploy/repo-sync-paused` (or `sudo -n systemctl disable --now bona-repo-sync.timer`).
- **A stale deployed-commit.** Only a deploy writes `deployed-commit`, after /health passed. A crash restart
  (`Restart=always`) or a hand `sudo systemctl restart bona-api` can start newer code without a deploy (the
  repo-sync timer pulls code commits too), and then the file is stale until the next deploy. With the timer on,
  that is its next run: main's code differs from the recorded commit, so it deploys main (one more restart, after
  the tests and a snapshot).

### Legacy / rollback only: the PC installer

Everything in this subsection describes the **PC path, which is no longer live**. It exists
so `rollback.sh` has something to come back to; do not run it to "deploy" — that is
`ssh hermes-vps bash /opt/bona/services/deploy/vps/deploy.sh` (table above).

Running the PC installer is the **owner's** command — creating a Cloudflare tunnel and routing
DNS is refused by the agent's permission classifier:

```bash
bash ~/bona/services/deploy/install.sh        # legacy / rollback only
```

It checks prerequisites, creates the tunnel `bona` (if absent), writes the PC's
`~/.cloudflared/bona.yml` with `bona-api.azoz.uk → http://localhost:4102` plus a
catch-all 404, routes DNS, installs the two systemd `--user` units on the PC, enables linger,
and health-checks both the local and the public endpoint. Safe to re-run; nothing is
duplicated. `--no-dns` installs the units only, `--restart` forces a restart,
`--uninstall` stops and disables both units. While the VPS is live the PC units stay
**disabled**: two APIs or two tunnel connectors must never run (`cutover.sh` / `rollback.sh`
enforce that; a manual `--restart` here would break it).

Run it in the foreground instead, for a quick look:

```bash
cd ~/bona/services && node api/index.mjs
BONA_RETELL_MOCK=1 node api/index.mjs      # no Retell traffic at all
```

---

## 7. Tests

```bash
cd ~/bona/services && node --test api/test/*.test.mjs
```

The whole repo in one go, the same list the PR check runs, with the offline concierge and intake smoke:
`npm run validate` from the repo root (`docs/validation-baseline.md`).

477 tests, no network, no Retell and no WhatsApp: search and Card formatting in EN and AR, price
parsing ("4.5m", "٤ ملايين"), token buckets and the trusted-proxy rules for client IPs,
the CORS allowlist and the origin refusal, tool authentication (header, bearer, and the
auth-failure throttle), the navigation allowlist, lead de-duplication, the daily
budgets and their Riyadh-midnight reset, inventory hot-reload and degraded health,
action extraction from mocked Retell messages, every HTTP route against a scripted
Retell double, the provisioning payloads including the model fallback, the phone
normaliser, the SQLite store and its migrations, the Ref parser and source
resolution, the event validator and intake, the lead model (create, merge by phone
or jid, touchpoints, stages, fan-out), the enquiry route and the text/plain media type
the form actually posts, the fan-out worker (credentials absent, consent absent,
payload shape, hashing, delivery, backoff and giving up, and the stage-move mapping),
the Retell metadata plumbing, the one-time JSONL import, and the dashboard: the login
code's whole life (hashes only, all three rate limits, five wrong guesses, expiry,
cookie flags, and a stranger failing to burn the code the owner is holding), every
statistic over a seeded store, and every route through the real HTTP server — the
redirect when logged out, the login round trip with the code read back out of the
mocked WhatsApp message, the write gates, and a lead named `<script>` rendering as
text.

---

## 8. Runbook

The live service is on the VPS: every `systemctl` / `journalctl` below runs there (`ssh hermes-vps sudo …`
— the units are system units, see §6). On the PC (only after `rollback.sh` has brought the service
back, legacy path) the same commands are `systemctl --user …` / `journalctl --user …` without sudo.

| Symptom | Where to look |
|---|---|
| Widget shows the WhatsApp fallback | `curl https://bona-api.azoz.uk/health`; then `ssh hermes-vps sudo systemctl status bona-api cloudflared-bona` |
| `503 not_provisioned` | `node api/retell/provision.mjs`, then `ssh hermes-vps sudo systemctl restart bona-api` |
| `/health` says `retell: "error"` | Retell key or balance — `ssh hermes-vps sudo journalctl -u bona-api -n 50` |
| Chat works, calls do not | mic permission in the browser, then the voice agent id in `ids.json` |
| Dana quotes a property that is gone | `curl -s https://bona-api.azoz.uk/health \| jq .inventory`; the file reloads within 30 s of a publish |
| Dana's price differs from the site's | `ssh hermes-vps sudo journalctl -u bona-api \| grep listings.published` (`_failed` names the reason); `curl -s https://bona-real-estate.com/social-catalogue.json \| jq '.listings[] \| select(.id=="BONA-005") \| .price'` is what she should quote |
| No lead reached WhatsApp | the lead is still in `~/bona-data/leads.jsonl`; check `EVOLUTION_API_URL` reachability |
| Tool webhooks 401 | `BONA_TOOL_TOKEN` changed after provisioning — re-run `provision.mjs` so the tools carry the new header |
| `503 budget_exhausted` | the day's chat/call ceiling is spent; `ssh hermes-vps sudo journalctl -u bona-api \| grep budget.exhausted`, raise `BONA_MAX_*` if that is the answer |
| `503 billing` | the owner's Retell balance is empty — top it up; the log line says so loudly |
| `/health` 503, `inventory: 0` | `listings.json` is missing or broken at the path in `redacted` config; fix it, no restart needed |
| Dashboard code never arrives | `/health` → `evolution` must be reachable; `ssh hermes-vps sudo journalctl -u bona-api \| grep dashboard`; the owner JID is `BONA_OWNER_JID` |
| `/health` `poller.lagS` keeps growing | Evolution outage or wrong `EVOLUTION_API_URL`; messages are picked up when it is back. Meanwhile login codes do not arrive, dashboard replies fail or come back uncertain (check WhatsApp before sending again), threads show only what is stored, and an automatic join or the inbox catch-up leaves a gap in the thread (opening the thread later reads the chat again) |
| `/health` `fanout.failed` > 0 | a platform refused a result, or a key was dead for too long — `node scripts/marketing/verify-integrations.mjs` says which; an outage is retried ≤ 5 times with backoff |
| owner note "… does not accept Bona's key for ad results", journal `fanout.key_refused` | the key is expired or withdrawn. The results stay `pending` and are tried every hour without using up attempts: 48 h for a form or a WhatsApp click, 7 days for a new lead or a stage move. Put the new key in `bona-marketing.env` and restart: they go by themselves, each once. Rows already `failed` are never sent again |
| A merge is not live after 15 minutes | the owner got a Telegram message if a deploy failed; `ssh hermes-vps sudo journalctl -u bona-auto-deploy -n 30` and `ssh hermes-vps systemctl list-timers bona-auto-deploy.timer` (§6, "The automatic deploy") |
| PC is off | nothing happens to Dana (she runs on the VPS); only `bona-intake` (PC) pauses — legacy path: everything pauses, the site falls back to WhatsApp and no data is lost |

Logs are one JSON object per line: `ssh hermes-vps sudo journalctl -u bona-api -f`.

Data files under `~/bona-data` (owner-only, mode 0600):

| File | What |
|---|---|
| `bona.db` (+ `-wal`, `-shm`) | the SQLite store: sessions, events, leads, touchpoints, stage history, WhatsApp poller cursor, ad spend, fan-out queue, dashboard logins, the WhatsApp inbox (transcripts, outbox, read marks, gaps). Migrations run on start (`PRAGMA user_version`). Back it up with `sqlite3 bona.db ".backup …"`, not `cp`, while the service runs |
| `chat-files/<yyyy-mm>/<24 hex>` | files a team member sent into a chat (photos, videos, documents, voice notes; schema v16, written from PR-2 on): client files, 0700 folders and 0600 files, a random name with no chat, number or person in the path, never served by a public or signed link. The rows (`chat_files`, `chat_property_files`) go with the chat's purge (*Not a client*, retention); the bytes go in the daily upkeep sweep (step `chat_files`, files no row names and older than 1 h; it never follows a link). **Not in any backup**: the deploy snapshot (`db-snapshot.mjs`) copies `bona.db` only, so a lost data folder loses these files (the thread still shows what was sent) |
| `leads.jsonl` | the append-only raw log: one line per **new** lead, same `id` as the store's `lead_id`. At start each line is read into `bona.db` once (`import.legacy` in the log): the setting `legacy_import_until` holds the time of the last good run, and a line dated up to it never comes in again. A restored snapshot has its own older mark, so the leads taken after it come back from this file. A Reach try that was undone before anything went has a second line, `{ id, ts, undone: true }`: neither line is a lead |
| `calls.jsonl`, `chats.jsonl` | Retell webhook events and transcripts, one line per finished conversation. A website chat on the brain (`BONA_WEB_CHAT_BRAIN=1`) writes one `chats.jsonl` line when it ends, expires, is trimmed or the API restarts: `{ ts, sessionId, chatId:"web:<sid>", engine:"brain", end:"end"\|"expired"\|"trim"\|"restart", locale, turns, leadCaptured, page, transcript }` (the transcript at most 20,000 characters) |

- **Dana down, site shows the WhatsApp fallback** → `ssh hermes-vps sudo systemctl status bona-api cloudflared-bona`; `ssh hermes-vps sudo journalctl -u bona-api -n 50`. Uptime Kuma #25 (`api.bona-real-estate.com/health`, keyword `"retell":"ok"`) pages Telegram after ~3 minutes. If the VPS itself is gone: the PC twin is locked since the WhatsApp move, so `bash services/deploy/vps/rollback.sh` on the PC refuses; only with the owner, unlock it and give it its WhatsApp drop-in, and the script then restores the previous setup in about a minute (§6, "The PC `bona-api` twin since the WhatsApp move"; it says what is missing until then). Undoing the WhatsApp move itself is the VPS env alone (cutover runbook R1).
- **Inventory stale after an intake publish** → `ssh hermes-vps sudo systemctl list-timers bona-repo-sync.timer` and `ssh hermes-vps sudo journalctl -u bona-repo-sync -n 5`; the API re-reads `listings.json` within 30 s of the pull.
- **A client asks for a WhatsApp conversation to be deleted** (the privacy page offers it) →
  the owner's *Not a client* on the chat deletes what this service stored of it — messages,
  gaps, read marks and reply outbox rows (a send of the last 24 h stays as a stub with no
  text and no chat, for the day cap) — and puts the chat `out`, where it never comes back on
  its own. It leaves the lead row (name, number, jids), its touchpoints (the `lead_created`
  one keeps the first ≤ 200 characters of the first message), stage history, notes and its
  line in `leads.jsonl`; no button removes those, so a request that covers the enquiry record
  too is a manual edit of `bona.db` and of every line of the person in `leads.jsonl`,
  `chats.jsonl` and `calls.jsonl`: look for the phone in every spelling (it is kept as typed) and for
  the lead's id (a WhatsApp line can have no phone; a person can have more than one line), and in the
  last two files also for the `conversationId` of the lead's line (their `chatId` / `callId`). A line of
  `leads.jsonl` newer than the last start of bona-api, or a restored snapshot, would bring the lead
  back. The gateway's copy is in Evolution's
  own Postgres, which keeps every message, and nothing here deletes from it
  (`lib/evolution.mjs` only reads, `lib/wa-send.mjs` only sends): remove that chat's messages
  there by hand, under both its jids (the `@lid` and the phone jid) — until then a *Move* or
  *Add* would pull its last 30 days back in. The phones' copy is deleted in WhatsApp on each
  phone.
- **A unit dies with `218/CAPABILITIES`** → it is running under the user manager again (`systemctl --user`), which Ubuntu 24.04's userns restriction forbids for the hardened units; re-run `install-vps.sh` (it retires the user units and reinstalls the system ones), then `cutover.sh` from the PC.

---

## 9. Cost

Retell bills the owner's Retell balance per voice minute and per chat message; there
is no separate LLM key. The knowledge base re-crawls two static text files every 12
hours. Cloudflare Tunnel is free. The tighter budget on `/v1/call/token` (6 per IP per
minute) is the guard against someone opening calls in a loop — a web call is the only
route here that costs money by the minute.

---

## 10. Tracking: WhatsApp poller, fan-out, dashboard

Design: `docs/superpowers/specs/2026-09-06-client-acquisition-tracking-design.md`. Owner
side: `docs/OWNER-RUNBOOK.md` §4, §9–§11 and `docs/checklists/`.

**Store.** `${BONA_DATA}/bona.db` (SQLite, WAL, mode 0600): sessions, events, leads,
touchpoints, stage history, spend, fan-out queue, dashboard auth, the transcripts of the
chats in the Bona inbox ([Dashboard → Inbox](#inbox), below) and the owner's list of
real-estate chats to check (ids, the WhatsApp name and property words, never text). The
JSONL files stay as the append-only raw log and are imported once on start-up. Ad platforms
get hashed identifiers only. The transcripts are shown only to signed-in team members, the
list to check only to the owner, and the
WhatsApp gateway (Evolution) is sent only what a message it delivers needs: your new-lead
note, a login code, a dashboard reply.

**Poller** (`BONA_WA_POLL=1`, every `BONA_WA_POLL_MS`; `lib/wa-poller.mjs` over
`lib/evolution.mjs`). A read-only loop inside this process. Each tick asks Evolution for
`POST /chat/findMessages/{instance}` with `{ messageTimestamp: { gte: <cursor − 2 min>,
lte: <now> } }` — both bounds, because 2.3.7 ignores the filter without them — read by
`readWindow`: pages of 100, newest first, up to 5, and a window whose `total` is larger than
that is split in halves by time instead (below); deduplicated on `key.id` (`wa_seen`,
pruned after 7 days). One tick in 5 minutes (`LOOKBACK_EVERY_MS`) asks from 1 hour behind the
cursor instead (`LOOKBACK_MS`), for a message that WhatsApp hands over late under the time it
was sent; `wa_seen` skips what was already handled.
Groups, status broadcasts and the instance's own chat (`BONA_WA_INSTANCE_JID`, else
`BONA_OWNER_JID`) are skipped; an `…@lid` chat takes its phone
from `key.remoteJidAlt` and stores both jids. Evolution is **never** given a webhook: until the
2026-11-19 move the instance was your personal WhatsApp, which another agent also uses, and
nothing consumes its events (checked 2026-09-27: no webhook, websocket or queue; Lisa reads on
demand and sends only on your request, through the same API). Bona's own instance (`bona2`) was
created with none either.

*Matched-only storage* (your decision). An incoming message is kept, as a new lead or on the
lead it belongs to, only when one of these claims it, in order — the first hit wins (Phase 2
adds the owner's own ways in, below the table):

| # | `match_method` | What claims it | The source it gets |
|---|---|---|---|
| 1 | `ref` | `Ref BONA-W003 · K7Q2XR`, the code the site prefills into every `wa.me` link | that session's last touch — the real campaign |
| 2 | `phone` | the sender is already a lead (phone, `wa_jid` or `wa_lid`) | unchanged; an `inbound_message` touchpoint is added |
| 3 | `ad_meta` | click-to-WhatsApp context: `externalAdReply`, `conversionSource`, `entryPointConversion*`, `utm` | `instagram` / `facebook` from the app the record names, else `whatsapp_ad`; `paid` when the context says ad (or carries a `ctwaClid`), else `social_or_organic`. The raw metadata is kept on the touchpoint |
| 4 | `keyword` | the text says Bona, بونا, or `BONA-W###` | `whatsapp_organic` |
| 5 | `time_window` | the sender is unknown and a `whatsapp_click` from a session with no lead landed within ±15 min — the closest one | that session's touch; the note says *inferred* |

The order is the rule, not a formality. A Ref code wins over everything, because it is the
only thing that knows the campaign for certain — even from somebody who is already a lead.
Ad context is read **before** the keyword rule, so an ad-originated message that also says
"Bona" is attributed to the ad rather than to organic WhatsApp. And the time window is last
because it is the weakest: two visitors clicking in the same quarter hour are told apart by
nothing, which is why its leads are marked *inferred*.

Everything else — your private conversations, which this loop can also see — is discarded
in memory: counted in `poller.unmatched`, never sent anywhere, and never written to disk,
with one exception (D17): for a message that looks like a property enquiry but is not
clearly for Bona, only the chat's number, the name WhatsApp shows and the property words
are kept, until 30 days after the last such message, on the owner's list of real-estate
chats to check (a chat he marks *Not a client* keeps only its ids, for a year; see
[Dashboard → Inbox](#inbox)). Never its text. No log line here carries a phone number, a
name or message text.

Two exceptions since Phase 2 of the team inbox ([Dashboard → Inbox](#inbox)). Leads are also
made without the table: from the owner's own message when it passes the *Owner-started* rule
(a Bona site link, a listing id or a qualifying document: `owner_outbound`), and by his *Add
chat by phone number* (`owner_added`). And a message discarded here when it arrived can
still be stored later: when its chat joins the inbox, the 24 h before the join (30 days for
the owner's *Move* and *Add*) are fetched from Evolution and stored with it.

Each window is handled oldest-first (Evolution answers the other way round, and judging a
follow-up before the `Ref` line that explains it would discard it), and a message is
remembered as handled only once it is stored — so a transient store failure costs a retry,
not the lead. The cursor is held back to the oldest message it could not store, or that
message would fall out of the window and be lost silently; one that keeps failing is
written off after three tries (`wa.poll.record_failed`), and one the cursor can no longer
reach — after downtime long enough to move the floor past it — is given up on out loud
(`wa.poll.abandoned`). Evolution answers newest-first and 5 pages of 100 is the cap, so a
window holding more than 500 messages would hide its *oldest* ones. Its answer says how many
the window holds (`total`), so `readWindow` (`lib/evolution.mjs`) splits such a window in
halves on whole-second boundaries, at most 4 levels deep (16 pieces: 8,000 messages at most,
and only when they are spread evenly over the pieces), and hands the pieces over
oldest-first. A piece that comes back with fewer messages than its `total` (they slid
between pages while it was read) is split and read again the same way. Only a piece still
over the cap or still short at the deepest level (or one second wide: a single second
holding more than 500 messages cannot be split) is kept partial — a loss, not a deferral,
because asking again returns the same newest pages — and the log says `wa.poll.truncated`
with the number missed where the answer states a total. In practice that takes downtime
long enough for thousands of messages to pile up in one window. An answer without a `total`
is read page by page until a short one, and one still full at the fifth page is split the
same way; at the deepest level it is kept partial with `missing` 0, because nothing says how
many more there were.

A match creates the lead (or merges into the person it already is) **at the message's own
timestamp**, so `first_inbound_ts` is when the enquiry actually happened; the first ≤ 200
characters are kept on the touchpoint of a *new* lead only (a chat in the Bona inbox keeps its
whole conversation as well — [Dashboard → Inbox](#inbox), below). You get the note once, on
create. Your own outbound message to a lead sets `first_reply_ts` — the response time on
the dashboard. Every tick is wrapped: a failure logs `wa.poll.failed` and leaves the cursor
untouched, so an Evolution outage loses nothing and shows up only as growing lag.

`/health` → `poller`:

| Field | |
|---|---|
| `instance` | the Evolution instance being read (`BONA_WA_INSTANCE`) |
| `configured` | `false` when `EVOLUTION_API_URL` / `EVOLUTION_API_KEY` are missing — every tick then skips rather than guessing a URL |
| `lastRun` / `lastTs` | ms: when the last tick ran, and the newest message it saw |
| `lagS` | seconds since the last tick that *finished* — the number to watch. It grows only when Evolution is unreachable; a quiet WhatsApp still reads ~0 |
| `unmatched` | messages discarded since the store was created (it lives in the cursor row, so it survives restarts) |
| `matched` | messages kept since this process started |
| `running` | whether the interval is on |
| `ownNumber` | `"instance"` when `BONA_WA_INSTANCE_JID` is a phone JID, `"owner"` when it is unset or blank (falls back to `BONA_OWNER_JID`), `"invalid"` when it is set but not a phone JID (also falls back to `BONA_OWNER_JID`); never the digits |

`ok` never depends on any of it: a poller that is behind is a gap in attribution, not a
site that stopped answering.

**Fan-out** (every `BONA_FANOUT_MS`). Per event, per destination, idempotent by
`event_id`, retried ≤ 5 times with backoff: Meta CAPI `Contact` / `Lead` / `Schedule` /
`Purchase`, GA4 Measurement Protocol `generate_lead` → `close_convert_lead`, Snap
`SIGN_UP` / `PURCHASE`. Consent-gated: every destination — Meta, GA4 and Snap — fires only for sessions that
allowed *advertising* in the banner (the banner grants analytics and advertising together,
so this is the conservative reading of PDPL); a lead without a session gets no ad-platform
event. Keys in `~/.secrets/bona-marketing.env`; `node scripts/marketing/verify-integrations.mjs`
checks each one and updates the site's Integrations board.

### Dashboard

`https://api.bona-real-estate.com/dashboard` — the owner's private view of everything above,
server-rendered by this same process. No CDN, no framework: every page is HTML with one
embedded stylesheet, every chart is inline SVG, every filter is a GET and every write is a
form post. The one script a signed-in page carries is our own `/dashboard/app.js` (phone
alerts and the live refresh, *Phone alerts* below) — nothing inline, no event-handler
attributes, and every screen works without it. That is what lets the response headers be
as tight as they are, on every dashboard and admin answer. Three sets, exactly as the code
sends them:

```
# every answer (the TikTok callback answers Referrer-Policy: no-referrer)
Cache-Control: no-store
X-Frame-Options: DENY
Referrer-Policy: same-origin
X-Content-Type-Options: nosniff

# an HTML page: our own script, worker, fetches and manifest, and nothing else
Content-Security-Policy: default-src 'none'; base-uri 'none'; frame-ancestors 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'; manifest-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'

# JSON answers and redirects
Content-Security-Policy: default-src 'none'; base-uri 'none'; frame-ancestors 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'

# /dashboard/sw.js (the service worker loads the notification icon and asks /dashboard/push/latest, nothing else)
Content-Security-Policy: default-src 'none'; connect-src 'self'; img-src 'self'
```

`Referrer-Policy: same-origin`, not `no-referrer`: under `no-referrer` Chrome sends
`Origin: null` on the login form's own same-origin POST, which the origin check rightly
refuses (the TikTok callback answers `no-referrer`: its URL carries a code). Nothing here
is CORS-enabled, so no other origin can read a byte of it.

**Login (team accounts, since 2026-09).** `GET /dashboard/login` asks for a WhatsApp number.
`POST /dashboard/login/code` — if the number belongs to an active member of the team
(`users`, managed on the owner-only **Team** page), six digits go to that member's WhatsApp
from the instance's number (`BONA_WA_INSTANCE`; Bona's own WhatsApp since 2026-11-19, the owner's own code going to his personal chat). Any other number gets
the same answer, the same `bona_dash_try` cookie (`Path=/dashboard/login`) and a decoy
challenge no code opens, and all member-only work (the audit row, the send) runs only after
the answer is written, so the login says nothing about who is on the team. A challenge
belongs to one person and one browser (found by the nonce, never by the code); five wrong
guesses burn it; it lives 10 minutes; a new code voids that person's older one. Each person
gets at most 5 real codes an hour and 10 a day (counted in the db, so a restart does not
reset it); past that the request quietly gets a decoy. Limits: 3 per 10 min per number and
per IP (IPv6 by /64), 6 a minute and 200 a day overall; the send also passes the shared gate
in `lib/wa-send.mjs` (Sending switch on the Team page — only the owner's own code skips it;
20/min, 500/day, 6/min per recipient). Known limit: anyone who knows a member's number can
spend that member's code budget and block *new* logins for up to a day; existing sessions
keep working.
Known exposure since the move to Bona's own number (2026-11-19; the route is the owner's decision,
design §11): every code, the owner's own included, is a message *sent from* the Bona account, so it
also shows in that account's chat with the member on the Fold (WhatsApp Business) and on every
device linked to it (the owner's warm-up companion, Evolution). Whoever can read the Fold's
WhatsApp can type the owner's number at `/dashboard/login`, read his code there and get an owner
session (Team page, Sending switch, Dana). Before then only his own phone and Evolution showed it.
So the Fold stays screen-locked with WhatsApp's notification text hidden on the lock screen, is
not a shared staff phone, and no bot or viewer gets screen access to WhatsApp Business on it
(cutover runbook A2; the owner confirms).
Sessions carry the member; deactivating someone deletes their sessions and codes at once, and
every admin write re-checks the person after the body is read. Every stage change and note
records who made it, and `audit_log` records logins, team changes and switches (ids only —
never a phone, name, code or note text). Team numbers (and their learned `@lid` ids) and the
owner's never-a-client list are skipped by the WhatsApp poller. The owner is seeded from
`BONA_OWNER_JID` at start-up and adopts sessions from before team accounts.
Because of that seeding, the `BONA_OWNER_JID` account is re-activated as an owner on every
restart even if another owner switched it off — change the env to retire it. With the Sending
switch off, only that owner's own code still goes out; other members (other owners included)
get the usual neutral answer but no code until Sending is back on.

`POST /dashboard/login/verify` (form-encoded, 5 wrong attempts burn the code) sets
`bona_dash`: `HttpOnly; Secure; SameSite=Lax; Path=/;
Max-Age=BONA_DASH_COOKIE_DAYS`, with only the token's hash in `auth_sessions`.
`POST /dashboard/logout` (the nav button; `_dash=1`, same-origin) deletes the session
server-side and clears the cookie — a GET there only offers the button, because
`SameSite=Lax` sends the cookie on a top-level navigation and a link on any page would
otherwise end the session. Every other `/dashboard/*` route 302s to the login without a
valid cookie; every `/v1/admin/*` route answers 401.

**Writes** — including the logout — carry a marker: `X-Bona-Dash: 1` on a JSON call, a
hidden `_dash=1` field on a form. What actually stops a cross-site write is
`SameSite=Lax` (the cookie does not ride one) plus the `Origin`/`Referer` check; the
header half of the marker is a real barrier on top of that, the form field is not a CSRF
token and is not pretending to be one. A stage change also writes a `lead_stage` event and enqueues the fan-out
(`qualified` → GA4 `qualify_lead`; `viewing`/`offer`/`negotiation` → GA4 `working_lead`
plus Meta `Schedule` for a viewing; `won` → Meta `Purchase` with the value, GA4
`close_convert_lead`, Snap `PURCHASE`; `lost` → GA4 `close_unconvert_lead`; anything else
is recorded and not sent).

Phone numbers are masked to `…6933` in every list — pages and JSON alike — and whole only
on `GET /dashboard/leads/:id`, `GET /v1/admin/leads/:id` and the header of a chat
(`GET /dashboard/inbox/:leadId`).

**Who sees which lead.** An owner sees every lead. A staff member sees only the Bona inbox's
leads — `inbox_state = 'in'` and a number that is neither a colleague's nor on the never list
(`team.isExcludedLead`) — on the Leads board and list (and its total), the Desk's waiting queue
and its count, the lead page, `GET /v1/admin/leads` (and its `total`) and
`GET /v1/admin/leads/:id`, and only such a lead takes their stage change or note. Any other
lead (a guess on the Unsure list, *Not a client*, one no rule has placed, a TK or private chat
that is a lead only for the statistics) answers them exactly as a lead that does not exist:
absent from lists, 404 on its page, its JSON and its writes (a form lands back on
`/dashboard/leads`), so its touchpoints and the first-message snippet they keep are never
shown to them. The aggregates — charts, sources, match quality, pipeline counts (the Leads
rail's stage numbers too), response times — stay as they are for everyone.

| Route | What |
|---|---|
| `GET /dashboard` | Overview — a 14-day strip (sessions, WA clicks, leads, viewings) as inline SVG, `?days=` 1–90. Everything below the strip — sources with first-touch and last-touch columns side by side, match quality, first-reply median and p90 — is **all time**, and the page says so. Leads the owner started himself (`owner_outbound`, `owner_added`) are not acquisitions: they are left out of the strip's and the KPI's lead counts, the sources table and the Spend page's cost per lead and ROI, and stay on the pipeline board and in match quality |
| `GET /dashboard/leads` | pipeline board (one column per stage: name, masked phone, source, listing, age, response) and a list below with `?stage=&q=` |
| `GET /dashboard/leads/:id` | the whole record, the journey (events + touchpoints + stage moves + notes, oldest first), the stage form and the note form |
| `GET /dashboard/listings` | per-listing funnel (views → gallery/tour/brochure → WA clicks → leads) and REGA flags: `no_ad_licence`, `expiring_30d`, `expired`, `wafi_missing` (off-plan) |
| `GET /dashboard/spend` | spend entry form, cost per lead per campaign, and the last 90 days of entries |
| `GET /dashboard/integrations` | which keys are present (booleans only, never a value), fan-out counts and last accepted event per destination, poller status when one is running, Retell, and the owner checklists |
| `GET /v1/admin/stats?days=14` | the whole bundle: `daily`, `sources`, `match_quality`, `pipeline`, `response_times`, `cpl_by_campaign`, `totals` |
| `GET /v1/admin/leads?stage=&q=&limit=100` | `{count, total, leads}` — phones masked |
| `GET /v1/admin/leads/:id` | `{lead, journey, stage_history, touchpoints}` — phone in full |
| `GET /v1/admin/listings` | the same funnel rows as the Listings page |
| `POST /v1/admin/leads/:id/stage` | `{stage, value_sar?, note?}` → stage, history row, `lead_stage` event, fan-out |
| `POST /v1/admin/leads/:id/note` | `{note}` → a `note` touchpoint and an appended line on the lead |
| `POST /v1/admin/spend` | `{day, platform, campaign_id, campaign_name, spend_sar, clicks?, impressions?}`, upserted on `(day, platform, campaign_id)` |
| `GET /dashboard/inbox` | the Bona chats, unread first, then newest: name, masked number, last message, stage, handler, *Needs a human*. The owner also gets the **Unsure** tab (`?tab=unsure`; 403 for staff) and *Add chat by phone number* |
| `GET /dashboard/inbox/:leadId` | one chat, refreshed from Evolution first and then marked read: bubbles labelled client / team member / Dana / Bona's phone (typed on the instance's phone), gaps, sends still open, the reply box and the handler picker; the number in full in the header. 404 unless it is an `in` chat (a `wa_jid` or `wa_lid`) and its number is not excluded |
| `POST /v1/admin/inbox/:leadId/reply` | any member: one reply through the shared gate; its answers, form and JSON, are under *Reply answers* ([Inbox](#inbox)), and none puts message text in a URL |
| `POST /v1/admin/inbox/:leadId/handler` | any member: hand the chat to an active member, or to nobody |
| `POST /v1/admin/inbox/:leadId/move` · `…/out` | owner: *Move to Bona inbox* (pulls 30 days) · *Not a client* (`out`, transcript purged now) |
| `POST /v1/admin/inbox/add` | owner: *Add chat by phone number* — creates or reuses the lead (`owner_added`), puts it `in`, pulls 30 days |
| `POST /v1/admin/inbox/candidates/:candId/move` · `…/dismiss` | owner: a real-estate chat to check → *Move to Bona inbox* (an `owner_added` lead, `in`, pulls 30 days, off the list; a team or never-list number is refused `excluded` and taken off) · *Not a client* (off the list; kept dismissed for a year so it is not listed again) |

Spend is matched to leads on **platform and campaign id together**, never the id alone —
Meta and Snap can both run a campaign `1203`. The two vocabularies are folded by
`PLATFORM_ALIASES` in `lib/dashboard/stats.mjs`, so "instagram" typed on the Spend page
meets a lead that arrived with `utm_source=meta`. A platform name nothing recognises
matches no spend rather than borrowing another platform's budget — and when that
happens, the row carries `unmatched_leads` and the page says "unmatched — check the UTM
source" instead of printing a zero that reads like a dud campaign.

A form post answers `303` back to the page it came from, with two exceptions in the inbox: a
reply or handover for a chat that may not be answered gets the 404 page, and a refused reply
draws the thread again with the text kept ([Inbox](#inbox)). A JSON call answers JSON.

**One thing rate limits cannot fix.** `POST /dashboard/login/code` has to be reachable by
an unauthenticated owner, so it is reachable by everyone. The limits above bound what a
flood costs — sixty WhatsApp messages a day rather than 1,440, and a drained ceiling
delays the owner's next code by about 24 minutes rather than until tomorrow — but they
cannot make the endpoint available to him and not to an attacker. If it is ever actually
attacked, the answer is a rate rule or a Cloudflare Access policy in front of
`/dashboard/login*` on the tunnel, not a smaller number in `lib/dashboard/auth.mjs`.

#### Inbox

**Files and property picker (schema v16, 21 Dec 2026; three switches, all OFF).** PR-1 only lays the ground; nothing shows or runs until a switch is on and the later PRs ship. On the Team page, group WhatsApp: `inbox_attach` (photos, files and voice notes in a chat), `inbox_picker` (send a property from a chat), `bot_brochure_ask` (the AI sends a brochure only when asked). Each is a plain row in `ai_switches`, off by default, and not part of Stop everything. Stored files: see the `chat-files/` row in the data-file table in the Runbook (section 8). A file the team sends goes through `sender.replyMedia` (one at a time, at most two waiting, the same checks and limits as a text reply).

**Photos, files and voice notes (PR-2, switch `inbox_attach`).** With the switch on, a chat's reply box gets *Attach* and *Voice note* (script `inbox-tools.js`; without script the plain form works). `POST /v1/admin/inbox/:leadId/attach` takes the raw bytes of ONE file, the rest in headers (`X-Bona-Send-Id`, `X-Bona-Seen-Rev`, `X-Bona-File-Name`, `X-Bona-Caption`, `X-Bona-Kind` = `file`/`voice`, `X-Bona-Duration`), behind sign-in, same-origin and `X-Bona-Dash`. Limits: 25 MB a file (a recording 12 MB in, converted), a caption of 500 characters, 10 files a minute for one member in one chat, 3 uploads read at once, one WhatsApp send at a time. The size is checked from `Content-Length` before any byte is read (413, connection closed; no length = 411). The type is decided by the first bytes (`chat-files.mjs`), never by the name or the browser; svg, html, scripts and programs are refused (415). A voice note is made into ogg/opus with `ffmpeg` (`lib/audio-transcode.mjs`: no shell, 30 s, 5 minutes of audio at most; the path comes from `BONA_FFMPEG`, default `ffmpeg` on the PATH); without ffmpeg a voice note answers 503 `voice_unavailable`. One send id per file; a repeat gets the first answer, a retry after `busy` reuses the stored file. `GET /dashboard/inbox/:leadId/file/:fileId` serves a stored file only to a signed-in member who may open that chat (a file of another chat is 404): `no-store`, `nosniff`, the sniffed type, inline for photo, audio, video and pdf, download for the rest, Range for audio and video. Off: both routes answer the 404 they always did and the thread page is the same bytes as before.

**Property picker (PR-3, switch `inbox_picker`).** With the switch on, a chat's reply box gets *Properties* (script `inbox-picker.js`): a window with search (Arabic and English, listing id, project, developer; letters and digits are folded by `normaliseQuery`), a thumbnail, price, status, whether a PDF exists, an "Already sent" line from the ledger (`chat_property_files`), then *Send PDF* or *Send link* and a confirm step that names the client. Routes, all behind sign-in, same-origin and `X-Bona-Dash`: `GET /v1/admin/inbox/picker?lead=ID[&q=words]` (the catalogue as JSON), `POST /v1/admin/inbox/:leadId/property` (JSON `send_id`, `seen_rev`, `listing_id`, `mode` pdf|link, `lang` en|ar, `caption`), `GET /dashboard/picker-thumb/:listingId` (signed in). The server decides everything from the listing id: the PDF is the listing's brochure by its address on Bona's own site (`brochureUrlOn`; Evolution fetches it, nothing is stored), a held-back brochure (`BLOCKED_BROCHURES`) and a listing with no PDF refuse the PDF (422 `pdf_held` / `no_pdf`) and still send the link, sold and unknown ids are 404, and the page never sends a URL, a file name or a template. The caption is only the words the member typed (500 characters at most, control and bidi override characters removed): for a PDF it replaces the default (title and price, built at send time), for a link it goes in front of the link text. The page also sends `shown`, the text the confirm step showed; if the server's default differs now the answer is 409 `listing_changed` and nothing goes. The same send id for another listing or mode is 409 `send_id_reused`; when the first send's ledger row is missing or unreadable its listing cannot be established, so a repeat that would say "accepted" says 202 "not sure it went" instead. An answer the route does not know from the sender is 202 "not sure it went", never a refusal. A sender (or the route itself) that throws is 202 too when the send's outbox row exists or cannot be read; with no row nothing can have gone, so it is 503 `send_failed` with `keep_id: true` ("Not sent. Send it again.") and the page asks again with the same send id. One send id per send, reused on every retry; a repeat gets the first answer (`duplicate: true`), `busy` and `in_progress` answer 429 with `Retry-After`, "not sure it went" is 202 and never retried. After a WhatsApp limit (429 `whatsapp_limit`) or a send WhatsApp turned down (503 `send_failed`) the page stops and asks for a reload, with no automatic retry: that send's own outbox row moved the chat's revision on, and the page takes a revision only from a 200, so any next send from it could only be `stale`. Two refusals of the dashboard itself before the route ran are definite too: 429 `rate_limited` (the per-address limiter, which the thumbnails also use: "Too many requests. Wait a minute.", the send id kept, as an earlier try may have had a lost answer) and 403 `forbidden_origin` ("Reload the page and sign in again."). One ledger row (origin `human`) is written for a send that went or may have (`uncertain`), by the request that sent it, never for a refusal or a repeat. Limits: 20 sends a minute per member, the catalogue 60 a minute, thumbnails 300 a minute. Thumbnails go through `lib/thumb-proxy.mjs`: https only, hosts `tk-storage.azoz.uk`, `bona-real-estate.com`, `www.bona-real-estate.com` and the site's own host, no redirect to another host, 5 s for the whole chain, 300 KB, every address the host resolves to must be public (checked, not pinned; IPv6 only from 2000::/3, less 2001::/23 with Teredo, 6to4 2002::/16 and the documentation blocks), jpeg/png/webp decided from the bytes, nothing of the member passed on, 80 kept in memory for a day. A listing without a brochure offers its fact sheet (PR-5, `/listings/<slug>/factsheet-en.pdf` / `-ar.pdf`, made by the site build, sent as `BONA-xxx-fact-sheet-<lang>.pdf`, ledger source `factsheet`) only on the word of ONE cached HEAD check per process (`createFactsheetCheck`: 200 `application/pdf` = there, kept 12 h, a no or a failure 10 min; at most 4 HEADs out at once, queued in this order: a send waiting for its sheet, then the rows a list shows, then the background warm): the list marks a row *Fact sheet* from that cache alone, asks for at most 8 of the sheets it shows, never awaited (`warming` = the shown rows' sheets still unknown; the page asks once more after 1.5 s, and an open confirm step takes the newer row), and then starts ONE background warm of every sheet in the catalogue (on the first list of the process, again only when the last one is 10 min old or the catalogue's sheet addresses changed; never at start-up or while the switch is off; turned off, what still waits is dropped with no request); Send PDF confirms the sheet first (the cache, else a HEAD it waits for), so a sheet that is not there answers 422 `no_pdf` and only the link can go. Off: the three paths answer the 404 they always did and the thread page is the same bytes as before.

**Brochure rule and connector sends (PR-4).** Switch `bot_brochure_ask` OFF = today's behaviour. ON: the AI sends a property PDF only when the client's unanswered messages ask for one (`lib/brochure-ask.mjs`, plain word lists in Arabic and English, a doubt is "no"; the model's text still goes without the PDF) and only once per home per chat, whoever sent the first (`chat_property_files`: the AI, a team member's picker, the Claude app). `send_brochure` then answers `not_asked` or the link with reason `already_sent`; the row (origin `bot`) is written after WhatsApp took the document or may have (also while the switch is OFF, so turning it on later knows what went). The old limits stay: one PDF per answer and per chat per day, a first message is a link, 8 MB, the held-back list, the price caps. The Claude app (`POST /v1/mcp/action`, switches `mcp_writes` + `mcp_sends`, no new switch) gets two more sends: `property.send` `{lead_id, property_id, mode: pdf|link, lang, caption, unchanged_since}` (the listing's PDF by its URL: its brochure, else its fact sheet on the word of the picker's own HEAD check while `inbox_picker` is on; or its page link; held-back brochure or no PDF = refusal; already sent to that chat = `not_allowed` with the date) and `file.send` `{lead_id, url, file_name, caption, unchanged_since}` (https on Bona's own site only, `.pdf .jpg .png .webp .mp4`, 25 MB at most, no redirect, the type must match). All three sends share one preflight (`sendPreflight` in `lib/mcp-action.mjs`), the 20 a day and "one on its way". A PDF by URL also needs `inbox_picker` and a photo or video `inbox_attach` (the sender's own gate for team files); with it off the answer says which switch. A repeat of the same `request_id` answers the first result; an unsure send is never sent again by itself. Limits (R1): (1) `file.send` refuses an explicit port, `:443` included, and any `?`, `#` or `%` in the address; a PDF under `/listings/<slug>/` is looked up in the catalogue (unknown slug = `not_found`, held back = `not_allowed`, unreadable catalogue = `send_failed`). (2) The `HEAD` check of a PDF is advisory only: the provider downloads the file itself, the address is on the owner's own site, redirects stay refused, and there is no DNS pinning. A PDF by URL is also checked only before the sender's media slot (the sender has no hook inside its slot for URL files); a photo or video is checked again inside the slot. (3) The answer of `file.send` names only the kind and the extension, never the caller's file name. (4) "Already sent" has two sources: the ledger, and the assistant's own document rows in the outbox (caption `<id> brochure`); a PDF sent by a team member or the Claude app before the ledger existed has no listing in the outbox and is unknown (it counts only for the AI's one-PDF-a-day gate while the switch is ON). The connector's ledger row is written before the send as `uncertain` and settled after (deleted when the send definitely failed); the bot's row is written after its answer went, so a restart in between is a logged miss covered by the outbox source. (4b) A restart while a PDF send waits for its media slot leaves an `uncertain` ledger row, so that listing reads "already sent" for that chat although nothing went (it fails safe; a person can send it from the inbox). (4c) The connector writes its ledger row before the send; if that row cannot be written nothing is sent (503 `send_failed`). An outbox that cannot be read after a send threw is `send_uncertain` (202), never the definite error. (4d) `file.send` looks the listing up again right before the send, and any PDF under `/listings/<slug>/` (nested folders too) must be that listing's own brochure or fact sheet, else `not_allowed`. The URL text must be exactly `https://<host>/...` as written. (5) Tool time and commit time judge the same batch of client messages (the ones this answer covers); inside it the last ask-or-refusal decides. (6) The detector cuts an acknowledgement in either word order ("thanks for the brochure", "brochure received", "البروشور وصلني"), and a line that thanks or says something arrived asks only with a request word left; the client's own "I can share it" cancels only its own clause. Live check before the switch goes ON, on the owner's test chat: "send me the brochure" = one PDF; right after it, "البروشور وصلني" and "Thanks for sending me the brochure" = no second PDF; the same two lines a day later, with another listing in the talk, = no PDF.


Since 2026-09, `GET /dashboard/inbox` is where the team reads and answers the Bona chats on
the instance's number (the owner's until 2026-11-19, Bona's own since; design §4, 2026-09-27;
routes in the table above). A *chat* is a lead
with a `wa_jid` or a `wa_lid`. Whether it belongs is **stored** in `leads.inbox_state`
(`in`, `unsure`, `out`) and never re-derived, so a guess cannot slip in later through the
`phone` rule:

- *Certain*: an inbound message with a Ref line as the site writes it
  (`Ref BONA-W003 · K7Q2XR`, with its listing part) or a code a site session holds,
  click-to-WhatsApp ad evidence, or a listing id (`BONA-###`, `BONA-W###`) puts the chat `in`
  by itself, together with the 24 h of that chat before it (the "Hi" before the Ref line).
  A web-form or concierge lead is not a signal: its phone number is whatever someone typed or
  told Dana, never verified, so it is born with no inbox state and a later form or concierge
  merge never lifts a missing or `unsure` state to `in` (owner rule D9; this replaced planning
  decision P2-6 on 2026-09-29). When that person writes on WhatsApp, the poller matches the
  chat to the lead and judges it like any other: with no certain signal it goes on the Unsure
  tab.
  TK runs no click-to-WhatsApp ads to this number (owner, 2026-09-28, D15), so an ad-origin
  chat here is a Bona client — but only real ad evidence counts (`hasAdEvidence`): a click id
  (`ctwa_clid`), a conversion source, the `ctwa_ad` entry point or an ad source type (the
  token `ad` / `ads`, never `broadcast` or `thread`; migration v4 reads it the same). WhatsApp
  attaches the same kind of context to organic entry points — a wa.me link
  (`click_to_chat_link`), its own search (`global_search_new_chat`), a tapped phone number
  (`phone_number_hyperlink`) — and every live `ad_meta` lead on 2026-09-29 was one of those.
  Such a message still makes an `ad_meta` lead with the same attribution as before; its chat
  goes to the Unsure tab.
- *Unsure*: only the word Bona/بونا, a bare Ref-shaped code no session holds, ad context
  from an organic entry point, or only the ±15-min click window. The lead is kept for the statistics as before and goes to the
  owner-only **Unsure** tab (`?tab=unsure`; staff get 403), where *Move to Bona inbox* or
  *Not a client* settles it. A chat that newly enters the Unsure list sends the owners a phone
  alert, "Bona: new chat to check" (*Phone alerts* below); tapping it opens the Unsure tab with
  that chat first, marked "new chat to check" (`?focus=<lead id>`). *Move* pulls its last 30
  days and, when the client's newest unanswered message is under 6 hours old
  (`MOVE_ANSWER_WINDOW_MS`), wakes Dana (when she is configured), who answers it within about a
  minute under her usual rules (*Dana on WhatsApp* below: her switch or the chat's test, no
  human in 24 h, caps, hand-over) — with one difference: the Move itself counts as the fresh
  trigger, so for that one answer her 30-minute freshness rule is replaced by the 6-hour
  window. An older waiting message is left to the team. *Add chat by phone number* and
  *Move* on a chat to check do the same (log `dash.dana_woken`, the lead id only).
- *Owner-started*: the owner's own message in a 1:1 chat puts that chat `in` (a new lead gets
  `match_method = 'owner_outbound'`) with the 24 h before it when it carries a Bona site link
  (`bona-real-estate.com`, legacy `bona.azoz.uk`) or a listing id, or when it is a property
  document (D16): a brochure from any developer, on its own; a floor plan, price list,
  payment plan, master plan, fact sheet, booklet (كتيب) or plan (مخطط) only with a property
  word (villa, apartment, unit, project, فيلا, شقة, مشروع …) in the same file name or caption,
  because TK's fit-out work sends those papers too (owner, 2026-09-28); each in English or
  Arabic, named in its file name or caption; or a document whose file name carries a listing
  id or a site link. A document whose file name or caption names TK (`TK`, `T.K.`,
  `tk-estates`, `تي كي` / `تى كى`) never joins, whatever else it says. A document that names
  Bona joins only by a listing id or a site link: Bona AB also makes wood-floor finishes, with
  brochures and price lists of its own, so "Bona Traffic HD brochure.pdf" goes on the owner's
  list of real-estate chats to check instead. A document name cut at 120 characters joins
  only where the whole name would (`fileNameTk` and `fileNameBona` carry whether the whole
  name named TK or Bona). Nothing else he types counts — TK and private chats share the
  number. These leads fan out to no ad platform (no click is behind them), send him no
  new-lead note, and are born answered (`first_reply_ts` set, `first_inbound_ts` empty), so
  neither the waiting queue nor the Hermes `bona-unanswered-leads` watchdog flags them.
- *Owner buttons*: *Move to Bona inbox* (Unsure tab or the lead page) and *Add chat by phone
  number* (`owner_added`) put a chat `in` and pull its last 30 days — he vouched for it.
  An added chat is born answered and starts the reply clock at the client's first message
  after the add; a message from before the add that the poller reads late (behind after an
  outage) does not put it in the waiting queue. *Not a client* puts it `out`: its transcript is purged there and then, it is
  out of the waiting queue and its count (and `ai_leads.waiting`; schema v17) until he moves it back in, and it never comes
  back on its own. A stop on the chat (the client's own, or the team's switch) stays: moved back in, the assistant is silent
  there until a person lets it answer.
- *Real-estate chats to check* (D17): a chat with no lead behind it where a message sent or
  received uses one of these property words (`PROPERTY_WORD_FORMS`, `propertyWordsIn`:
  villa, apartment, rent / rental / for rent, for sale, real estate, property, duplex,
  penthouse, townhouse; فيلا, شقة, إيجار / للإيجار, للبيع, عقار, دوبلكس, بنتهاوس, تاون هاوس —
  and nothing else: everyday words such as land, flat, plot, compound, bedroom, broker, lease,
  listing, commission, أرض, غرفة, مخطط, صك, سمسار or عمولة never count by themselves, so "My
  flight will land at 9" or "غرفة النوم" keeps nothing), or mentions a property document by
  D16's own test (`mentionsPropertyDocument`, in its text or caption or a document's file
  name): a brochure (بروشور), or a floor plan, plan (مخطط), price list, payment plan, master
  plan, fact sheet or booklet (كتيب) with a property word beside it (unit, project, tower,
  land, مشروع, وحدة, أرض …) — a plan, a price list or a booklet on its own is as often a
  trip's plan (مخطط للسفر), a car's payment plan, a restaurant's price list or a car manual
  (كتيب السيارة) and keeps nothing; or where the owner sends a document whose file name or
  caption has any of those document words (`PROPERTY_DOC_RE`) or names TK, goes on a second
  list on the owner's **Unsure** tab (`inbox_candidates`) — so every property document he
  sends that did not join (one that names Bona, a name cut too close to the word, or a price
  list with no property word beside it) is on it. The privacy page lists exactly these words
  and says the same of documents, and tests hold the page to both. Only a chat with a
  phone number: never a lid alone or a WhatsApp channel. Kept: the number and jid (and lid),
  the name WhatsApp shows for the client (never the name on a message the owner sent), the
  property words, first and last time, how many messages and who wrote last — never the
  text, never a lead, no note to anyone — until 30 days after its last such message.
  *Move to Bona inbox* makes it an `owner_added` lead, puts it `in` and pulls its last 30
  days; *Not a client* keeps only its ids, so it is not listed again. A chat that becomes a
  lead leaves the list, team and never-list numbers are never on it, and staff never see
  it. This is how TK clients who write to this number stay out of the inbox: nothing joins
  without a sure signal.
- *Never*: team numbers and the never-a-client list are not matched, stored or shown.
  Adding a number to the team or to the never list moves its lead `out` and purges its
  transcript at once, the daily upkeep (below) does the same for any chat whose number is
  excluded, and every inbox page, reply, handover, move and add also refuses an excluded
  number.

Schema v4 sorted the leads that already existed: `in` for `ref`, for `ad_meta` only when its
`lead_created` touchpoint's `meta.ad_meta` shows ad evidence (the same test as
`hasAdEvidence`), and for a listing id in the first snippet; everything else — organic
`ad_meta` leads, web-form and concierge leads included — `unsure`, for the owner to settle.
On the live db that is 2 in (the two Ref leads) and every other lead unsure (read-only checks
on 2026-09-28 and 2026-09-29: no `ad_meta` lead carries ad evidence, and only the Ref leads'
first snippets carry a listing id); the Phase 2 deploy checks it. A thread page left open
across the deploy by a build whose form has no `seen_rev` (it posts only `seen_ts`) is
refused `stale` once: that 409 answer draws the thread again with the words kept in the box
and a fresh `send_id` and `seen_rev`, so the next send from it goes through.

*What is stored* (`wa_messages`, `in` chats only): every message in both directions and who
sent it — the client, a team member (by user id), Dana (from Phase 4), or `owner_number`
(typed on the owner's phone, or sent for him by Lisa: WhatsApp cannot tell those apart).
Text is capped at 8,000 characters. Media are placeholders only (`[voice note]`, `[audio]`,
`[image]`, `[video]`, `[document: name]`, `[location]`, `[contact]`, `[sticker]`, else
`[message]`) plus the caption, never the file. Reactions, deletes and edits, poll votes and
key-distribution records are noise and are never stored, and neither is a login code, even
in an `in` chat. Noise never touches a lead either, whoever sent it: no touchpoint, no reply
clock (`first_inbound_ts` / `first_reply_ts`), no reopened add, no inbox state, and it never
creates one — not from a Ref line or a Bona link in an edit's new text. Evolution files one conversation under two jids — what arrives and what the
owner types under the `@lid`, what the API sends to a number under the phone jid — so every
per-chat read (join history, opening a thread, the check before a reply) asks for both and
de-duplicates on `key.id`. A message the poller writes off after three tries, or gives up on
once the window has moved past it, becomes a `wa_gaps` row, shown in the thread as a message
that could not be loaded, instead of vanishing; so does a failed history read of an
automatic join or of the catch-up. A later per-chat read that covers that join's whole window
— from the chat's history floor to when it joined, every question read to its last page, not
cut by the refresh budget, not failed — takes the join's gap back (`join:<lead>:…`), so
opening the thread once Evolution is back clears it. The owner's *Move* and *Add* do not write one yet: their
failed 30-day read is only logged (`inbox.backfill.failed`); if the chat is still empty the
next catch-up asks for the same 30 days (it reads from the chat's history floor, below).
*History floor* (`leads.history_from`): every join records how far back that chat may be
stored — 24 h before the joining message for an automatic join (a certain inbound signal, or
the owner's Bona link or property document), 30 days back for *Move* and *Add* (the Unsure
tab's, a lead page's and a chat to check's), `created − 24 h` for every lead schema v4 put `in`.
A chat already `in` keeps the floor it joined with; `out` and `unsure` clear it. Ingest
refuses any record older than it (`before_floor`: nothing stored, nothing learned), whichever
read brings it — the poller (whose window can reach weeks back after an outage), a join's
history, a thread refresh or the catch-up — and the refresh and the catch-up start from it.
Unread means inbound
messages newer than the newest one that person saw when they last opened the thread (a new
member starts from the day the account was made); the total is the Inbox count in the nav.
A thread draws its newest 200 messages, or every message from the oldest unread one on
(replies between unread messages included) and the 20 before them, up to 1,000; it says how
many older ones it does not show (their gaps and unconfirmed replies are left out with them),
and marks read only up to the newest message it drew.
Past the cap (more than 980 unread messages in one chat for one person) the unread ones it
cannot draw count as read too: the read mark is one timestamp, and a page drawn from the
oldest unread one forward would leave out the newest messages, the ones a reply answers.

*Retention.* Five years after a chat's last message (`leads.last_msg_ts`) its transcript —
messages, reply outbox rows, gaps and read marks — is deleted; the lead row stays for
attribution. *Not a client*, a team add and a never-list add purge at once. A purged send
of the last 24 h is cut to a stub (no text, no chat) that still counts toward the day cap. A
login code's outbox row never holds the code (`text` is NULL); code rows and stubs are
pruned after 2 days. A failed or uncertain reply into a chat with nothing stored is only its
outbox row, and it has text too: a chat with no stored message loses its staff and Dana
outbox rows five years after they were written. The privacy page (*WhatsApp conversations with
our team*) tells clients the five years, the at-once purge of a chat that is not about a
Bona enquiry (the first-message snippet stays with the lead), and the copies this retention
does not reach: Evolution's own database — "the WhatsApp gateway server that Bona runs for
this number", which keeps every message with no time limit — and the phones.

*Replies* go out from the instance's number (`BONA_WA_INSTANCE`; Bona's own WhatsApp since 2026-11-19) and only into `in` chats.
`POST /v1/admin/inbox/:leadId/reply` sends to the lead's **phone** jid (`…@s.whatsapp.net`);
a chat known only by its `@lid` is refused (`lid_only`) and answered from the phone, because
`lid` digits are not a phone number. Every reply passes the gate the login codes pass
(`lib/wa-send.mjs`): the Sending switch, `BONA_WA_NOTIFY` not `0` (§4; a login code does
not need it), 20 a minute overall, 6 a minute per recipient, 30 a minute per person, and
500 a day — counted from `wa_outbox` over a rolling 24 h, so a restart does not reset it.
Only a login code or an owner note (kind `note`, below) to the owner's chat or to the
instance's own number stays out of the shared minute and day budget; Dana's answers and a
team reply into the owner's own chat (his test chat) count like any client's. A note goes to
the owner's jid alone (anyone else is `bad_recipient`), pays its own 6 a minute (a separate
limiter key from Dana's sends into that chat), and its outbox row keeps the message id but no
text and no lead. No production caller sends a note yet: the site form's new-enquiry note
still goes the way it always has (`lib/wa.mjs`, to the owner's chat only), outside this gate
(no Sending switch, no per-minute limit, no outbox row), until the notes ledger (PR-B2) moves
it onto this kind and holds a note the gate refuses for now. The reply form
carries a random `send_id`, and its outbox row is written before the HTTP call, so a double
submit gets the first answer back, never a second message. A reply is `accepted` only when
Evolution answers with a `key.id`. A timeout, a network error other than a refused
connection or a failed DNS lookup, any 5xx or a 2xx without an id is `uncertain`: the
thread says to check WhatsApp, the text is not put back (it may have gone), it counts
toward the day cap, and nothing retries it. Only a 4xx or a refused connection / failed
DNS lookup is `failed` (never reached WhatsApp: the text is kept in the box). When the message turns up in a poll the row is settled — by its `key.id`, or
else the same lead and the same text within 2 minutes — and the bubble gets its sender; a
row interrupted by a restart becomes `uncertain` (`interrupted`): at start-up every `pending`
row does, however young (the new process has sent nothing yet). The form also carries the
chat's revision when the page was drawn (`seen_rev`): a counter on the chat's lead row
(`leads.chat_rev`, schema v4, 0 for every lead that already existed) that goes up by one,
in the same transaction, with every message stored for the chat, whatever its WhatsApp
time, every staff or Dana send to it, whatever became of the send, and that send again when
it leaves `pending` (accepted, failed, or "not sure it went", a send a restart interrupted
included: a page drawn while it was on its way does not show that it may have gone), every
new "a message could not be loaded" line, and every purge of it (leaving the inbox, a team
or never-list number, the retention purge). The lead row is
never deleted, so the number never goes down and never comes back: a page drawn before a
purge never matches one drawn after it, however the thread fills again. The chat is
refreshed from Evolution just before
the check — best effort: at most ~3 s, the newest 50 records per question, skipped within
5 s of the last refresh, and a failed read leaves only what is already stored. A reply goes
only while the chat is still at exactly the page's revision: anything written to the chat
by then that the page did not have, in either direction, holds the reply (`stale`) with the
text kept in the box, and so does a `seen_rev` above the chat's (never drawn, so forged)
and another reply to it still on its way. The check is not by time: an accepted reply is stored at the moment its send started
(its outbox row's `created`, to the whole second), not when WhatsApp answered, so it can
carry the same second as the newest message on another person's page. A client message sent
during the round trip reads after the reply — unread for its writer; the lead's
`first_reply_ts` is when WhatsApp took it. The first
person to reply becomes the chat's handler when it has none (a
reply typed on the owner's phone makes the owner the handler); anyone can hand it to
another active member or to nobody. Audit rows name the chat's lead as their target and
carry little else: `reply_sent` its outcome (`{status}`: `accepted`, `uncertain` or
`failed`), `handler` the new handler's user id (`{to}`, null for nobody), and `inbox_move`,
`inbox_out` and `inbox_add` nothing more — never text or a number. Replies ship
**switched off** (`settings.inbox_replies` = `'0'`): the thread shows "not switched on yet"
in place of the box, and `reply` refuses `replies_off` (503) before anything is written,
until the owner switches *Replies to clients from the dashboard* on from the Team page
(one switch per post, audited `setting`). That is how the first real client reply from the
dashboard is sent with the owner beside it (design D14). Login codes do not wait for it.

*Reply answers.* A form: sent → 303 to the thread `?ok=sent`; uncertain → 303
`?error=send_uncertain` (the text is not kept: it may have gone); a chat that may not be
answered → the same 404 page as the thread; a writer deactivated (or signed out) while the
chat refreshed → 303 to the login, nothing sent or written (the session is asked again after
the refresh, and the sender reads the member again right before its outbox row,
`inactive_user`); any other refusal → the thread again with the
text kept in the box, a fresh `send_id` and the HTTP status listed below. A JSON call:

- 200 `{ok: true, status: 'accepted', send_id}`: sent.
- 202 `{ok: false, error: 'send_uncertain', send_id}`: it may have gone; check WhatsApp.
- 404 `{error: 'not_in_inbox'}`: a chat that may not be answered.
- 401 `{error: 'unauthorised'}`: the writer is no longer signed in; nothing was sent.
- `{error}` with 409 (`stale`, `lid_only`), 400 (`bad_text`, `bad_send_id`), 429
  (`reply_rate_limited`) or 503 (`sending_disabled`, `replies_off`, and `send_failed`: anything
  else, and a resubmit of a send that failed).

No reply answer is ever 502 or 504: Cloudflare replaces those pages with its own, and the
thread with the typed words would never reach the browser.

A reply's body may be up to 64 KiB — 4,096 characters, each at most nine bytes once a form
percent-encodes it, plus the other fields; every other dashboard write keeps the 16 KB cap
(`BONA_MAX_BODY_BYTES`). A form reply bigger than that, up to 1 MiB, is read to its end and
thrown away: the thread comes back (400) with `bad_text` and an empty box, never raw JSON, on a
connection that stays open. Past 1 MiB the rest is never read: the same page at 413, and the
connection closes with it (`Connection: close`). A JSON call gets 413
`{error: 'payload_too_large'}`.

*Polling and upkeep.* The poller runs every 20 s (`BONA_WA_POLL_MS`, §4). The VPS sets it in
`~/.secrets/bona-services.env`, and a value there wins over the default — a stale
`BONA_WA_POLL_MS=45000` keeps the old pace. Opening a thread also reads that chat at once,
but only messages since the chat's history floor, and never for more than ~3 s.
Inbox upkeep (`app.inboxMaintenance()`) runs at start-up and then every 24 h: first every
listed chat whose number is a team or never-list number goes `out` with its transcript
(logged `inbox.excluded_out`); then the 5-year purge (`purgedChats`, `purgedMessages`, and
`purgedSends` for the staff and Dana sends it deleted), code rows and stubs older than 2 days,
and `pending` sends older than 2 minutes marked `uncertain` (a process that died mid-send
cannot know whether the message went; the start-up recovery before it has already marked
every row that was pending when the process started); then every `in` chat with nothing stored yet — at
most 200 a run, the longest-joined first — fetches its history from its history floor (the
24 h an automatic join takes, the 30 days of an owner join), never from before the 5-year
horizon (logged `inbox.catchup`; a read that fails leaves a
gap). That is how the chats schema v4 put `in` get a thread on day one; one whose
history comes back empty stays empty and is asked again on the next run. The upkeep also
prunes the real-estate chats to check: an open one 30 days after its last property message, a
dismissed one a year after it was dismissed (`candidatesExpired`, `dismissalsExpired` in the
`inbox.maintenance` line). Last, the prune of old first-party records (`lib/events.mjs` `pruneOld`, its own
`events.prune` line with `on`, `fanout`, `events`, `sessions`, `audit`, `capped`): events and site sessions older than 13
months, fan-out rows `sent`/`skipped`/`failed` more than 30 days ago, audit rows older than 13 months. It keeps a session a
lead names and every event of it, every event linked to a lead, a `pending` fan-out row and its event, the newest `sent`
row of each destination, and every `inbox_out` audit row. It deletes only with `BONA_EVENTS_PRUNE=1` (off by default):
500 rows a statement, the API served between two, at most 2,000 batches a table a run (`capped`: rows are left for the
next run; a session goes only once no event names it). Off, the counts are the rows a run that is on would delete,
the cap included.

#### Phone alerts (Phase 3)

- **What a member sees:** "New Bona message" on their phone within about a minute of a client writing in a Bona inbox chat (the poll interval). Tapping it opens their newest unread chat, else their newest inbox chat — in the dashboard tab already open when it has nothing half-typed; when it has (a reply, a number in *Add chat*), that tab is only brought to the front and shows a "new activity" note with the chat's link, and nothing typed is touched. The notification never says who wrote or what: the push carries no data, so no client text, name or number passes through Google, Apple or Mozilla.
- **Who is alerted:** the chat's handler; nobody handling it → everyone active; a chat that needs a human → everyone. Never the member whose own action caused it. At most one alert per chat per member every 2 minutes. A message more than 30 minutes old (the poller catching up after an outage) waits as unread instead.
- **New chat to check (owners):** when a client's message puts a chat on the Unsure list, the active owners (never staff) get "Bona: new chat to check" — "Someone new wrote to you. Tap to decide." — under the same 2-minute and 30-minute rules. Each owner's newest check stays pending for 2 hours, until a newer one replaces it, or until the chat leaves the Unsure list. A tap opens the Unsure tab with that chat first and marked; *Move to Bona inbox* there brings its 30 days and wakes Dana for a waiting message under 6 hours old (*Inbox → Unsure* above).
- **The worker's two notifications:** the push carries nothing, so on each push the service worker (`/dashboard/sw.js`) makes one same-origin request, `GET /dashboard/push/latest` (signed in by the member's cookie; `401` otherwise), which answers only `{ "kind": "check" }` or `{ "kind": "inbound" }` — `check` when the member is an owner with a pending check newer than their newest unread inbox message. It shows "Bona: new chat to check" (tag `bona-check`) for `check`, and "New Bona message" (tag `bona-inbox`) for anything else, including a failed request, a non-2xx answer or no answer within 2 s, so every push shows exactly one notification. The worker still has no fetch listener and no cache; its CSP allows `connect-src 'self'` for that one request. `GET /dashboard/push/open` (the tap) decides the same way: a check → `/dashboard/inbox?tab=unsure&focus=<lead id>`, else the newest unread chat.
- **Turning it on:** Inbox page → *Phone alerts* (the panel sits above the chat list) → *Turn on alerts*. Android: Chrome, any recent version. iPhone: iOS 16.4 or later, and only from the Home-Screen app: Safari → Share → *Add to Home Screen*, open Bona from the Home Screen, sign in there (it keeps its own login), then turn alerts on.
- **Which devices:** alerts belong to the login they were turned on in. Logging out on a device ends alerts on that device only. Deactivating a member ends all their devices' alerts. A login that expires (30 days) ends its device's alerts until the member signs in again on it, when they come back by themselves. At most 10 devices per member.
- **Live refresh:** the Inbox list and an open chat check every 15 s and reload by themselves when something changed, so nobody reloads by hand. While any field on the page holds text or is being typed in (the reply box, the owner's *Add chat by phone number* field), the page does not reload; a "new activity" note with a link appears instead (in a chat: "New activity in this chat"), and nothing typed is touched.
- **Keys:** generated once on the VPS: `node /opt/bona/services/api/bin/vapid-keys.mjs --file ~/.secrets/bona-services.env`, then `deploy.sh` (bona-api reads them at start). Never generate a second pair: every phone's alerts would end until each member turns them on again. The generator always writes a 32-byte private scalar (about 1 key in 256 used to come out short and was refused at start-up); a pair already stored short still loads. `/health` shows `push.configured`; the daily upkeep's `inbox.maintenance` line counts `pushOrphans` (devices whose login has gone).
- **Logs:** `push.sent` (counts and the reason: `inbound`, `needs_human` or `check`), `push.refused` (a push service's status), `push.subscribed` (a new device, or one that changed hands: member id and `moved`) / `push.unsubscribed` (member id), `push.failed` (an alert whose run threw: the error's class name only), `push.keys_invalid` (keys malformed or mismatched: alerts stay off), `poll.alert_failed` (an alert that could not be started). Never an endpoint, a key, a name, a number or message text.

#### Dana on WhatsApp (Phase 4)

When a client writes in a Bona inbox chat and nobody on the team has answered for 24 hours, Dana answers on WhatsApp from the instance's number (Bona's own since 2026-11-19), through the same sender as a team member's reply. She ships **off**: `settings.dana_enabled` is `'0'` until an owner turns her on from the Team page ("The AI assistant on WhatsApp", button "Turn the AI assistant on"). Before that, an owner can let her **test on one chat** from that chat's page ("Let Dana test on this chat"); anyone on the team can turn her **off for one chat** ("Turn Dana off for this chat"). Off for a chat also ends a test on it. While she is off, the Team page says how many chats are under test.

She is a separate Retell LLM and chat agent (`retell/provision.mjs --whatsapp-only`; ids `waLlmId` / `waChatAgentId` in `retell/ids.json`, or `BONA_RETELL_WA_CHAT_AGENT_ID`) on the site's knowledge base, with `search_properties`, `search_units` and `request_human`. Without an agent id `/health` shows `dana.configured: false` and nothing is sent. She is never built on the Retell mock: with `BONA_RETELL_MOCK=1` she is not configured and start-up logs one `dana.mock_off` warning. On shutdown she is given up to 4 s to finish what is in flight.

What she does, in `lib/dana-wa.mjs`:

- **When:** The poller stores a client message in an `in` chat and wakes her; a 2 s timer turns a burst into one run. She answers only if the chat is `in` and not a colleague's number, she is on (globally, or testing on this chat), Sending from your WhatsApp is on (Team page), she is not off for this chat, the chat is not flagged "Needs a human", no staff, owner or Lisa message went out in the last 24 h (`leads.last_human_out_ts`), the chat has a phone jid, the message is under 30 min old, and she has sent fewer than 6 messages to this chat in the hour and 200 in the day (counted from `wa_outbox`, kind `dana`). The 30-minute freshness is checked when she wakes, not again right before sending.
- **What she reads:** The client messages nobody has answered yet (newer than the newest human reply and than what her last answer covered, `covers_ts`), at most 10, sent to Retell as one message. There is one Retell chat per WhatsApp chat (`leads.dana_chat_id`), reused while under 23 h idle, else created anew with the client's language, the lead's facts (never the number) and the last 10 stored messages as context.
- **What she sends:** Plain text: markdown and widget markers stripped, her words cut at 1,500 characters, then up to 3 listing links appended in the client's language and, on her first message in a chat, the disclosure line added in code in front: `Dana — Bona's AI assistant` / `دانة — مساعدة بونا بالذكاء الاصطناعي`. Her outbox row is written before the send and carries `covers_ts`, the newest client message it answers; a client message that arrives while she composes is not counted as answered and gets the next run. Right before sending she re-reads the chat from WhatsApp and drops the answer if a person answered meanwhile. The message is stored as `sender_kind 'dana'` and never stamps `first_reply_ts` (the unanswered-leads watchdog means "no human answered"). A run that throws after the row is written leaves it `pending`; start-up or the daily upkeep turns it `uncertain`, the batch counts as answered and the chat is not flagged.
- **Hand-over:** The model calling `request_human`, a Retell failure, an empty answer, or a spent budget or cap sets `needs_human = 1`, sends a phone alert to everyone and sends one line ("a member of the Bona team will reply to you shortly") — once: not when the chat is already flagged, and not when it has no phone jid to send to. Such a hand-over runs the same pre-send check first: if a person answered meanwhile, or a switch went off, there is no flag, no alert and no line. A **failed send** is different: it flags the chat and alerts everyone, but runs no pre-send check and sends no line (it cannot send). Either way she then stays silent in that chat until a person replies and 24 h pass.
- **Logs:** `dana.answered`, `dana.session`, `dana.handover`, `dana.skipped`, `dana.retell_failed`, `dana.send_failed`, `dana.record_failed`, `dana.failed`, `dana.mock_off` and `tool.request_human` carry ids, counts and reasons only. Never message text, a name, a number or a Retell chat id.
