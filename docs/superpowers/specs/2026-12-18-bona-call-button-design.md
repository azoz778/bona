# Bona Call button: call from Bona's SIM, talk in the browser (design, 18 Dec 2026)

Status: owner YES 18 Dec 2026 01:56 ("YES, BUILD IT", via the herdr orchestrator): "Design and build a Call button
for Bona's dashboard, like TK's, that dials from Bona's SIM on the Fold and lets the owner talk in the browser."
The owner is asleep; the design decisions below are Claude's, made with sensible defaults and written down for him.
An independent Claude reviewer checks this design before the build (in place of the owner's design review).
This replaces the 13 Dec Bona desk decision "no outgoing calls".

Ships **switched OFF**. Live call tests wait until after the Acer move (Gate 0 18 Dec 13:00, move Sat 19 Dec).

## 1. What the owner gets

- On the Bona dashboard (owner only, only while the switch is ON): a **Call** button on a lead page (D14) and a
  **Call back** button on a phone call of the Calls page.
- Pressing it opens Bona's phone page (https://call.bona-real-estate.com, the page he already uses to answer Bona
  calls) with the person's name and number and a big **Call** button. He taps Call: the Fold dials the number from
  Bona's SIM (slot 0); he hears it ring, talks through the browser (mic + speaker), can mute and hang up.
- The call is recorded and appears on the Calls page as **Outbound**, "Called by <name>", with the recording.

## 2. Approaches considered

- **A. The call happens on the desk page; the dashboard hands over a signed, short-lived call ticket (chosen).**
  The desk page already has the owner's sign-in, the mic, the speaker and the audio path to the Fold (the More staff
  phone's dial path is already in the code, Bona turns it off in five places). Live voice stays PC <-> Cloudflare
  <-> browser (owner rule: delay-sensitive and voice stays local; never through the VPS). The dashboard needs no
  microphone, no CSP connect-src change, no frame. Cost: a page change (dashboard -> phone page) instead of a panel
  inside the dashboard.
- B. The dashboard page is the phone: it opens a WebSocket to the desk with a token from the API. Needs CSP
  connect-src + microphone on the dashboard, cross-origin sign-in, and puts the audio client in a second page.
  More code, more access surface. Rejected.
- C. A PBX and SIP in the browser like TK. The owner said no Bona PBX (13 Dec). Rejected.

## 3. Decisions (D1-D13)

- **D1 Where:** the call runs on the desk page; audio never touches the VPS.
- **D2 Hand-off:** the API mints a **dial ticket** signed with a new key `BONA_DIAL_KEY` (HMAC-SHA256), valid
  120 s, single use, carried in the URL **fragment** (`#call=`), so no server log or Referer sees it. The desk
  needs BOTH its own sign-in (the desk ticket in localStorage, `BONA_DESK_KEY`) AND a valid dial ticket. A leaked
  30-day desk link alone cannot dial; a VPS-only compromise cannot dial without a signed-in desk page.
- **D3 What may be called:** only a number the server looked up itself: a lead's stored phone, or the caller number
  of a phone call on the Calls page. Never a number from the request body; no free typing, no dial pad.
  Saudi numbers only, checked at every layer: mobile `+9665XXXXXXXX` and landline `+96611`..`+96617` + 7 digits
  (regex `^\+966(5\d{8}|1[1-7]\d{7})$`). No international, 800, 9200, 700 or short numbers. (Calling the Fold's own
  Bona or More number just gives a busy line; no special rule.)
- **D4 Who:** dashboard role `owner` only (staff never see the button). On the desk: users in `BONA_DESK_USERS`
  (today the owner only).
- **D5 Switches (all must allow):** (1) new dashboard switch `phone_dial` (Team page, "On your PC" group),
  default **OFF** ('0'), part of Stop everything; mirrored to the PC file `~/bona-data/switches/phone_dial` (the
  mirror writes `value + "\n"`); the PC side reads at most 64 bytes, strips whitespace, and is ON only for "1"; a
  missing or unreadable file is **OFF** (unlike other PC jobs, where missing = ON). The mirror treats `phone_dial`
  missing from the API's answer as '0' (so a mirror that updates before the VPS deploy keeps working). (2) kill
  files, read per dial: `~/bona-line/OFF.bonadial` (this feature), and the line's existing pause files `OFF`,
  `OFF.tk` and `OFF.bonadesk` (a TK or desk test that drives the Fold must never meet a Bona dial); also no dial
  while the line has switched Bona's desk off after errors. (3) `BONA_DIAL_KEY` present on the VPS (else the
  route answers 404) and on the PC desk (else every dial is refused). Ship: switch OFF; key may be installed.
- **D6 Limits:** API: 3 dial tickets per user per 5 min and 20 per hour in total (in-memory limiter). Desk: 20
  dials per hour. One call at a time. Button locked 5 s after a press. Ring time 45 s (`ALERT_S`). Longest call
  **900 s** (`max_s=900`, the same cap as every person call: StaffCall's `MAX_CALL_S`, which the line's stop waits
  for, so a deploy restart never cuts a call).
- **D7 When the line may dial:** Bona's line idle, More's line idle, nothing ringing on any SIM, no AI or staff call,
  the phone lock free; read again right before the dial; `DialBona` on the phone refuses again if any SIM is not
  idle or `telecom.isInCall()`. A dial order older than 8 s is dropped (existing `STALE_S`).
- **D8 SIM:** a new `src/DialBona.java` (copy of DialMore with SLOT=0, OTHER=1) places the call only from slot 0 and
  refuses when slot 0 has no SIM, when slots 0 and 1 share one subscription, or when the phone account is not exactly
  one. More's `DialMore` is not changed. If the call is ever seen on More's SIM (slot 1 off-hook while slot 0 idle):
  hang up (only while nothing rings), and no more Bona dials until the next start.
- **D9 Recording:** the call is recorded like an owner-answered call (both sides) and uploaded the usual way.
  No recorded-call notice is played (owner rule 13 Dec for Bona person calls: `notice=b""`). TK and More play one;
  this is listed for the owner as a one-line change if he wants it.
- **D10 Calls during an outgoing call:** one radio: a call to Bona or More rings as call waiting and is not
  answered. The hang-up of OUR call always presses the key (the owner's Hang up, the time limit, no answer); on
  Android that key may reject a waiting caller first, then the retry ends our call; that caller is recorded as missed
  (accepted: he could not have been answered anyway). Outside our own hang-up (cleanup after the call, the
  "still up" retry), the key is never pressed while anything rings on any SIM. If the call is ever seen on More's
  SIM: the raw end key (as More's path does), and no Bona dial until the next start.
- **D11 Another device:** the desk page on a device without the desk sign-in (e.g. the PC) shows "open your Bona
  phone link on this device first". The dial ticket never signs a page in.
- **D12 Hours:** outgoing calls may be made at any hour (the desk hours 09:00-03:59 only decide who answers incoming
  calls).
- **D14 Scope for v1:** buttons on the lead page (Contact card) and on a phone call's page ("Call back") only;
  no buttons on lead cards or the Desk queue yet; an "Outbound" chip on the Calls list, no new filter.
- **D13 Records:** the call id is Bona's format `bona-YYYYMMDD-HHMMSS-<6 hex>`; the record has `direction:
  "outbound"`, `caller` = the number called, `staff {user, name}`; the API stores `direction` in a new column.

## 4. Contract between the two programs

### 4.1 Dial ticket (API mints, desk verifies)
- Text: `dial1.<body>.<sig>`. `body` = base64url (no padding) of the UTF-8 JSON object
  `{"v":1,"n":"+9665XXXXXXXX","l":"<lead_id or "">","nm":"<label, at most 40 chars>","u":"<dashboard user_id>",
  "e":<unix seconds>,"j":"<32 lowercase hex nonce>"}`.
  `sig` = base64url (no padding) of HMAC-SHA256(`BONA_DIAL_KEY`, `"dial1\n" + body`) (body = the base64url text).
- Mint: `e = now + 120`. Verify (desk): signature compare in constant time; `v == 1`; `n` matches the D3 regex;
  `e >= now` and `e <= now + 180` (60 s for a PC clock behind the VPS; the journal names "clock" as the reason);
  `e - 120` not before the desk program's start time (a restart forgets the used book, so tickets from before it are
  refused); `j` is 32 hex and not used before (kept in memory until `e`); total ticket length at most 1024 chars.
  Any failure = refusal `bad_ticket` (or `used`).
- `u` (the dashboard user id) is for the audit only: the desk has its own user list (`BONA_DESK_USERS`, local ids).
  The binding is: the API mints only for the owner role; the desk dials only for a signed-in desk user. Accepted.
- Key: `BONA_DIAL_KEY`, at least 32 characters, random, distinct from every other secret. VPS: in
  `~/.secrets/bona-vps.env`. PC: in `~/.secrets/bona-desk.env` (read by bona-desk.service only). Vault-synced.
- URL: `<BONA_DESK_ORIGIN>/#call=<ticket>`, `BONA_DESK_ORIGIN` default `https://call.bona-real-estate.com`.

### 4.2 API route (Bona dashboard)
- `POST /v1/admin/dial`, JSON body `{"lead_id":"<id>"}` or `{"call_id":"<id>"}` (exactly one), header
  `X-Bona-Dash: 1`, same-origin, owner only (in the owner-write set). Answers:
  - 200 `{"ok":true,"url":"https://call.bona-real-estate.com/#call=dial1...."}`
  - 404 `{"ok":false,"error":"off"}` when the switch is off or the key is missing
  - 404 `not_found` (no such lead/call), 409 `no_number` (no Saudi number to call), 429 `too_many`
- Audit row `dial` with the lead id or call id and the last 4 digits only. Never the full number in a log.

### 4.3 Desk page <-> desk server (WebSocket, existing framing)
- Page -> server: `{"t":"dial","ticket":"dial1...."}` (new meaning: Bona never had `dial`).
- Server -> page refusal `{"t":"no","why":W}`, W in `off`, `bad_ticket`, `used`, `too_many`, `busy`, `line_off`.
- On success the page sees the existing states: `dialing` -> `alerting` -> `staff` (mine) -> `idle` with
  `ended` in (`no_answer`, `not_connected`, ...). When the line drops a dial order (a pause file, busy, a ring came
  first) it tells `idle` with that `call_id` and `ended` ("off", "busy", "not connected") at once, so the page does
  not wait 14 s.
- Page rules: the dial is sent only from the Call press (never on load; the press also unlocks the mic); `nm` is
  shown with textContent (names come from WhatsApp); the `#call=` fragment is read where the page reads `#t=` and
  removed from the address bar before anything else; the dial ticket never goes to localStorage.

### 4.4 Desk server -> line (unix socket, existing framing)
- Order `{"do":"dial","call_id":"bona-YYYYMMDD-HHMMSS-<hex6>","number":"+966...","user":"<desk user>",
  "name":"<desk name>","max_s":900}` (int).

### 4.5 Call record and upload
- Record `bona-call-record/1` as today, plus `direction: "outbound"` (inbound records unchanged), summary text
  "Outbound call ...", `caller` = number called, `staff {user, name, spans}`.
- API `parsePhoneRecord` stores `direction` = `'outbound'` only when the record says exactly `"outbound"`, else
  `'inbound'`. DB migration v15: `ALTER TABLE calls ADD COLUMN direction TEXT NOT NULL DEFAULT 'inbound'
  CHECK (direction IN ('inbound','outbound'))` (additive; old code still opens the file).

## 5. Parts

### Part A: the PC (repo ~/bona-line, branch bona/call-button, worktree ~/bona-line-wt/call-button)
1. `src/DialBona.java` + `bin/build-dial-bona` -> `out/dial-bona.dex` (sha256 pinned in code, like the call audio
   dex). Number regex = D3.
2. `bona_dial.py` (new): `verify(ticket, key, now)`, a used-nonce book, a rate book (20/h), `switch_on(path)`
   (file content exactly "1" = on; anything else, missing or unreadable = off), `allowed()` = switch on and
   `OFF.bonadial` absent.
3. `bona_desk.py`: `{t:"dial", ticket}` from a signed-in page of a desk user -> checks (allowed, key present,
   ticket, nonce, rate, desk idle, line connected) -> a Bona call id -> order `dial` with `max_s=900`. Raw
   More-style `{t:"dial", to}` stays refused.
4. `bona_staff.py`: the outgoing staff call: `StaffCall(dial=dial_bona, line_state=<slot-0 outgoing read>,
   hang_up=end_bona_call, notice=b"")`; line read: fg DIALING/ALERTING on slot 0 = "dialing", ACTIVE = "up",
   idle = "over", slot 1 off-hook while slot 0 idle = "wrong sim".
5. `bona_line.py`: while Bona and More are idle and nothing rings, take a pending Bona dial order (the Bona desk
   Link must wake the loop), re-check `allowed()` and the line, run the call, save the record; a dialled Bona call
   that is still on the phone after the call ends is hung up again (like More's `MORE_DIALED`).
6. `human_engine.py`: `dial_bona` (pushes `out/dial-bona.dex`, runs `DialBona dial <number>`); the "wrong sim" log
   line names the right SIM. More's behaviour unchanged.
7. `call_record.py`: `direction` and the summary follow the result (`result["direction"]`).
8. `desk-bona/` page: a call view for `#call=` (the fragment is read once and removed from the address bar; the
   ticket is kept in memory/sessionStorage only): name + number, **Call** and **Cancel**; then Ringing / In call
   with timer, Mute, Hang up; the end reason in words; a link back to the dashboard. Arabic and English like the
   rest of the page. `beforeunload` warning during a call.
9. Tests (TDD), including the pins that today forbid dial words in the page (they change to: the page has the call
   view only behind `#call=`, and the server refuses without a ticket).

### Part B: the dashboard (repo bona, branch feat/dashboard-call-button, worktree ~/bona-wt/call-button)
1. `lib/dial.mjs` (new): `dialNumber(digits)` (D3, lead phones are stored without "+"), `mintDialTicket(...)`
   (4.1), limits (D6).
2. Route `POST /v1/admin/dial` (4.2) in routes.mjs, owner-only, audit, limiter; config `BONA_DIAL_KEY`
   (32+ chars, else off), `BONA_DESK_ORIGIN`.
3. Switch `phone_dial`: team.mjs (default '0', allowed, SWITCH_KEYS, PC_KEYS, PC_ROWS_SHOWN, STOP_ALL_KEYS),
   render-team.mjs row, scripts/lib/pc-switch.mjs key, docs (OWNER-RUNBOOK, switch-mirror.md).
4. Buttons (D14): lead detail (Contact card) and call detail ("Call back"), only for the owner
   while `phone_dial` is on and the number passes D3; app.js `[data-dial]` handler: 5 s lock, `post()`, then
   `location.assign(url)`; errors shown in words.
5. Calls: migration v15 (4.5), `parsePhoneRecord` direction (+ `direction = excluded.direction` in the upsert),
   Calls page: "Outbound" chip (no new filter),
   "Number called" / "Called by <name>" labels, intro "Every call to and from Bona".
6. Tests (node:test), docs: services/README (the BONA_DIAL_KEY hand step), OWNER-RUNBOOK.

## 6. Safety rules (from TK's and More's reviews)
- Number only from the server's own lookup; Saudi forms at every layer.
- Fixed SIM slot; refuse busy at every layer; never the hang-up key while something rings.
- Kill file + dashboard switch + key, OFF by default; missing switch file = OFF.
- Logs and audit: last 4 digits only.
- No new secret printed anywhere; secrets only in 0600 files.
- More's live line and desk behave exactly as before (their tests stay green, More files unchanged except shared
  code that keeps More's behaviour).

## 7. Rollout
1. Build both parts (TDD), Claude review + Codex review (both parts touch sign-in/access, a secret, and a migration).
2. API PR via fpr without hold -> merges on green CI + verdicts -> auto-deploy (switch OFF, so no button shows).
3. PC part: fast-forward ~/bona-line to the reviewed head and restart bona-desk + the Bona line only while idle,
   NOT during Gate 0 (18 Dec from 12:20) or the move (19 Dec). If that window is missed: after the move.
4. Key: generate `BONA_DIAL_KEY`, write it to both 0600 env files, vault sync, restart with the deploy.
5. After the move (owner): turn `phone_dial` ON on the Team page, call one of his own other phones from a lead,
   check: ring, talk both ways, hang up both sides, the record + recording on the Calls page. Way back: switch OFF
   (or `touch ~/bona-line/OFF.bonadial`).

## 8. Known limits
- During an outgoing Bona call the Fold cannot take any call on either SIM (one radio).
- The owner must have opened his desk link on the device he calls from (his S23 has it).
- Pickup is seen up to 2.5 s late (the phone is read every 2.5 s); the first words may be cut that much.
- Pickup detection relies on the precise foreground call state on Bona's SIM; not yet seen live on the Fold's
  slot 0 (More's slot 1 works). First live test checks it.
