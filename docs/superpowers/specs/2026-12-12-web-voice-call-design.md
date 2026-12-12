# Website voice call (talk to Bona's AI in the browser): design

Date: 12 Dec 2026. Owner request 11 Dec: "the website bot ... still not having the calling bot". Owner choices
(AskUserQuestion 11-12 Dec): "Both: button now, web call next"; connect **direct to OpenAI**; **120 minutes a
day**; **5 minutes a call**; the bar becomes **"Talk to our AI now"** with the phone number as a second line.
Approved 12 Dec ("go ahead ... start with implementation").

## 1. What the visitor gets

1. In the chat panel the bar under the header reads "Talk to our AI now · in your browser" with a small second
   line "or call +966 57 626 7694" (a `tel:` link, as today).
2. A tap asks for the microphone, then connects. The AI speaks first: it is Bona's AI assistant and a text record
   of the call is kept (no audio is recorded).
3. The voice, model and speed are the phone line's: `gpt-realtime-2.1`, voice `marin` (a woman), reasoning effort
   `none`. Unlike the phone line, the model answers as soon as the visitor stops speaking (server VAD with
   `create_response: true`), so replies come faster.
4. While the AI talks about a home, its card shows in the panel (the same cards the text chat shows).
5. The panel shows the state (Connecting / Listening / Speaking), a timer to 5:00, Mute and End. Closing the
   panel ends the call. A call survives a move to another page of the site (as the old Call tab did).
6. When calls are off, the day's minutes are used up, the microphone is blocked or the browser cannot do WebRTC,
   the bar is today's "Call our AI assistant" phone bar.

## 2. How it connects (the owner's choice: direct to OpenAI)

```
browser ── SDP offer ──▶ POST /v1/call/start (api.bona-real-estate.com, VPS)
                              │  POST https://api.openai.com/v1/realtime/calls  (multipart: sdp + session; Bona's key)
                              │◀─ SDP answer + Location: /v1/realtime/calls/<call_id>
                              │  WebSocket wss://api.openai.com/v1/realtime?call_id=<call_id>  ("sideband", Bona's key)
browser ◀─ SDP answer ────────┘
browser ◀════ audio (WebRTC) ════▶ OpenAI ◀════ events: tool calls, transcripts, usage ════▶ API sideband
```

- The browser never gets a key, not even a short-lived one (calls made with short-lived keys had sideband 404s in
  Sept 2026; the "unified" create-with-the-server-key path is the one the docs show with a sideband).
- The browser opens **no data channel**: it can send no events to the model. All control (instructions, tools,
  the greeting, the goodbye, the hang-up) is on the sideband.
- Guard: the sideband sees every `session.updated`. One that the API did not ask for means someone changed the
  session from outside: the API hangs the call up (`POST /v1/realtime/calls/<id>/hangup`) and logs
  `webcall.tamper`.

## 3. Server (services/api)

New module `lib/webcall.mjs` (one job: run website voice calls), created in index.mjs with its dependencies
(fetch, WebSocket, tools, store, clock, log, the OpenAI key reader, config) so tests inject fakes.

Routes (browser routes: origin check, JSON only, per-IP `token` limiter, like the chat):
- `GET  /v1/call/status` -> `{ available: boolean }` (switch on, key present, minutes left for one full call,
  fewer than 3 calls live). Cheap; no budget unit.
- `POST /v1/call/start` `{ sdp, locale, page, attr }` -> `{ sdp, callId, maxSeconds }`. Billable `calls` unit
  (the existing day count, 60) plus a minutes reservation. 503 `not_available` / `budget_exhausted`, 400 on a bad
  offer (not a string, over 20 KB, no `m=audio`, any `m=video`).
- `POST /v1/call/end` `{ callId }` -> `{ ok: true }`: the visitor pressed End or closed the panel; the API hangs up
  so billing stops at once (a closed peer connection alone can take many seconds to be noticed).
- `GET /v1/call/<id>/context` (exists): the cards shown so far; the panel polls it every 2 s during a call.
- `/v1/call/token` (the dead Retell web call) is left as it is.

Session sent with the call (model, voice and effort are env-overridable, defaults = the phone line):
- `type: realtime`, `model: gpt-realtime-2.1`, `audio.output.voice: marin`, `reasoning.effort: none`,
  `audio.input.turn_detection: server_vad` (threshold 0.5, prefix 300 ms, `create_response: true`),
  `audio.input.transcription: gpt-4o-transcribe` (for the text record only), `instructions` = the prompt of the
  new route `call`, `tools` = the five website tools in Realtime form, `tool_choice: auto`.

Sideband behaviour:
- On open: one `response.create` that says the greeting in the page's language (Arabic on `/ar/` pages).
- `response.function_call_arguments.done` -> `tools.run(name, envelope, { inProcess: true })` with the envelope
  `{ call: { call_id, metadata: { source: 'bona-webcall', locale, page, ...attr } }, args }`, then
  `conversation.item.create` (`function_call_output`) and `response.create`. Tools time out after 8 s with a
  neutral error output, so the model never waits forever.
- At 4:30: `response.create` with instructions to save any new details with create_lead and say a short goodbye.
  At 5:00 (or on End): hang up. A socket error or close also ends the call.
- `response.done` usage -> cost (lib/brain/prices.mjs gets the realtime audio and text prices); logged once per
  call, never per frame.
- End of call: one line in `<dataDir>/calls.jsonl` `{ ts, callId, locale, page, seconds, endedBy, leadCaptured,
  usd, transcript }`, the transcript run through `minimise()` so phone numbers are masked, clipped like the chat
  records. Log `webcall.end`.

Tools (`call` route, same five as the website chat): search_properties, show_property, listing_details,
search_units, create_lead. Differences from the chat, all keyed on source `bona-webcall`:
- create_lead gets a `phone` argument: the visitor says it, the AI reads it back once, then saves it.
- search_properties keeps the website's wider fallback (`exact: false`), as for `bona-web`.
- Leads save as channel `concierge_voice` (tools.mjs already maps every non-chat call there).

Limits:
- Switch `BONA_WEB_CALL=1` (only an exact `1` is on; off by default, so the merge changes nothing live).
- Minutes: `BONA_WEB_CALL_MIN_PER_DAY` (default 120). A call starts only while its full 5 minutes still fit in
  the day (used + reserved + 300 s <= limit). At the end the reservation becomes the real seconds. The day is the
  Jeddah day (`budget.mjs riyadhDay`). Kept in `<dataDir>/webcall-minutes.json` so a restart does not reset it.
- At most 3 calls at once (`BONA_WEB_CALL_MAX_LIVE`, default 3). Each call at most 300 s (`BONA_WEB_CALL_MAX_S`).
- When the controls work (PRs 140-145) is on main: a Team-page row "Website voice call" and "Stop everything" also
  stop it (follow-up PR, not this one).

## 4. The AI's words (prompts/assistant.md, new section "## On a website voice call")

Built like the other routes (the shared top and Rules, then this section, which wins). Content, from the phone
line's speech rules and the website section:
- You are speaking aloud with a visitor on Bona's website, through their browser. Short spoken sentences, one
  question at a time, no lists, no markdown, no links, no listing codes; prices exactly as a tool returned them,
  said in words; "Price on request" stays that.
- Greeting (once): Bona's AI assistant, a text record of the call is kept, how can I help.
- Call show_property each time you name a home: it puts the home on the visitor's screen; you may say so.
- Ask once for a name and a phone number so a principal can follow up; read the number back once; then
  create_lead with them. Never ask twice.
- Same hand-over triggers as the website chat (viewing, person, offer, finance, selling, anything you cannot
  answer): create_lead, then one sentence that a principal will be in touch.
- Calls last at most five minutes; when told the time is nearly up, save and say goodbye.
- The prompt hashes of `wa`, `mail` and `web` must not change (pinned tests).

## 5. Site (src/)

- `src/components/concierge/call.ts` (new, no SDK): `CallSession` state machine (idle, permission, connecting,
  live, speaking, ended, error) as the old Retell one: `getUserMedia({ audio: { echoCancellation, noiseSuppression,
  autoGainControl } })`, `RTCPeerConnection` with the mic track (`sendrecv` audio transceiver, no data channel),
  `createOffer`, wait for ICE gathering (max 3 s), POST the offer, set the answer, play the remote track in an
  `<audio>` element. Speaking state from the remote audio level (an AnalyserNode). End: close the connection, stop
  the mic, `POST /v1/call/end` with `keepalive`.
- `Concierge.astro` + `client.ts`: the bar becomes the talk bar when `GET /v1/call/status` says available (asked
  when the panel first opens); the call view (status, timer, Mute, End, cards) replaces the message list while a
  call runs; the phone line stays as the second line. `site.json concierge.webCall` (true) lets the site turn the
  button off without an API change.
- i18n keys (English + Gulf Arabic), CSS (reduced-motion aware), `data-cta="concierge_webcall"` for the events.
- CSP: no change (WebRTC media is not governed by `connect-src`; the API origin is already allowed).
- Privacy page (`src/data/privacy.json`): a "Website voice call" part: the visitor's voice goes to OpenAI, which
  runs the assistant, during the call; Bona keeps no audio; it keeps a text record (numbers masked) as long as
  chat records, and the details the visitor gives for follow-up. A dated "Changes" line.

## 6. Errors

| Case | What the visitor sees | Server |
| --- | --- | --- |
| Switch off / no minutes / 3 live / OpenAI down at status | phone bar (no talk bar) | status `available: false` |
| Mic denied or no WebRTC | "Microphone blocked" + the phone number | nothing spent |
| `/v1/call/start` fails (OpenAI 4xx/5xx, timeout 15 s) | "Could not connect" + the phone number | unit and minutes given back |
| Sideband cannot open | the call is hung up, same message | logged `webcall.sideband_failed`, minutes settle to the real seconds |
| A tool fails or is slow | the AI goes on without that fact (prompt rule) | tool output `{ error: 'unavailable' }` |
| Visitor silent | the call ends at 5:00 at the latest | |

## 7. Testing

- API unit tests (node:test, no network): a fake `fetch` for `/v1/realtime/calls` and `/hangup`, a fake WebSocket
  for the sideband. Cover: status rules; offer checks; session body (model, voice, effort, tools, no key leaks
  into the response); minutes reserve/settle/persist/day roll; 3-live cap; tool round trip writes cards and a
  concierge_voice lead with the spoken phone; 4:30 goodbye and 5:00 hang-up (fake clock); tamper guard; End
  route; calls.jsonl line with masked numbers; prompt pins of the other routes unchanged; switch off = no change.
- Site tests (scripts/test + test/): the talk bar and the phone line in the built page, i18n keys, the call view
  markup, `call.ts` has no data channel and no key.
- Live (after deploy, switch on): a headless Chrome with a fake microphone playing a recorded question, against
  the live API: it connects, hears the greeting, a search result card shows, the call ends at End, the minutes and
  calls.jsonl line are right. Then an Arabic run.

## 8. Rollout

1. Spike (30 min, before code): from the PC, a page in a clean headless Chrome posts its offer through a small
   local server to OpenAI with the key; check the answer, the sideband, one tool round trip and the hang-up, with
   no data channel. If OpenAI refuses a call without a data channel, the browser opens one and the guard stays.
2. One PR (API + site + privacy), Claude review, CI. On merge the site deploys itself but shows the talk bar only
   when the API says available; the API deploy is manual (`deploy.sh`) and the switch is off.
3. Deploy, `BONA_WEB_CALL=1` in `~/.secrets/bona-vps.env`, restart, live test (section 7), report to the owner.
   Rollback: remove the switch line and restart (the bar falls back to the phone bar by itself).
