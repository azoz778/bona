# Website voice call Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A visitor taps "Talk to our AI now" in the website chat and talks to Bona's AI by voice in the browser
(OpenAI Realtime over WebRTC), with property search, cards on screen and lead capture, capped at 5 min a call and
120 min a day.

**Architecture:** The browser sends its WebRTC offer to the Bona API; the API creates the call at OpenAI with its own
key (`POST /v1/realtime/calls`), returns the answer, and joins the call on a server-side "sideband" WebSocket
(`wss://api.openai.com/v1/realtime?call_id=`) where it runs the tools, the greeting, the goodbye and the hang-up.
The browser opens no data channel. Spec: `docs/superpowers/specs/2026-12-12-web-voice-call-design.md`. Spike
evidence (12 Dec): audio-only offer accepted (201, 1.5 s), Node 24 `WebSocket(url, { headers })` sideband works,
tool round trip works, hang-up 200, but the browser's peer connection stays "connected" after a hang-up, so the
page learns the end from `/v1/call/<id>/context` (`ended: true`).

**Tech Stack:** Node 24 (no dependencies; `node:test`), Astro 5 + TypeScript site, OpenAI Realtime GA
(`gpt-realtime-2.1`, voice `marin`, `reasoning.effort: none`, `gpt-4o-transcribe`).

**Ground rules for every task:** work in `~/bona-wt/web-voice-call` (branch `feat/web-voice-call-spec`). Run API
tests with `cd services/api && node --test --test-concurrency=4 test/<file>.test.mjs`. Never print the OpenAI key.
The prompts of the routes `wa`, `mail` and `web` must stay byte-identical (their sha256 pins in
`test/brain.test.mjs` must not change). Everything is off unless `BONA_WEB_CALL=1`.

---

## File map

| File | Job |
| --- | --- |
| `services/api/lib/webcall-minutes.mjs` (new) | The day's minutes ledger: reserve, settle, persist, Jeddah-day roll |
| `services/api/lib/webcall-session.mjs` (new) | The OpenAI session body and the Realtime tool list for route `call` |
| `services/api/lib/webcall.mjs` (new) | Runs calls: status, start (OpenAI call + sideband), tools, timers, end, record |
| `services/api/lib/config.mjs` | `webCall`, `webCallMinPerDay`, `webCallMaxS`, `webCallMaxLive`, `webCallModel`, `webCallVoice`, `webCallEffort` |
| `services/api/lib/brain/prompt.mjs` | `CHANNEL_SECTIONS.call` / `CHANNEL_NAMES.call` |
| `services/api/lib/brain/tool-schemas.mjs` | `ROUTE_TOOLS.call` |
| `services/api/prompts/assistant.md` | New section `## On a website voice call` |
| `services/api/lib/tools.mjs` | `WEBCALL_SOURCE = 'bona-webcall'`: the website's search fallback + row, the spoken phone kept |
| `services/api/index.mjs` | Routes `/v1/call/status`, `/v1/call/start`, `/v1/call/end`; wiring |
| `src/components/concierge/api.ts` | `getJson` back; response types |
| `src/components/concierge/call.ts` (new) | Browser `CallSession` over plain WebRTC |
| `src/components/concierge/Concierge.astro`, `client.ts`, `src/lib/i18n.ts`, `src/styles/global.css`, `src/data/site.json` | Talk bar, call view |
| `src/data/privacy.json` | "Website voice call" text (EN + AR), Changes line, `updated` |
| Tests | `services/api/test/webcall-*.test.mjs` (new), `tool-schemas`, `brain`, `tools`, `http`; `test/concierge-panel.test.mjs`, `scripts/test/concierge-call-link.test.mjs`, `test/privacy-policy.test.mjs` |

---

### Task 1: Config switches

**Files:** Modify `services/api/lib/config.mjs` (next to `webChatBrain`, line ~271, and the health/summary list at
~307); Test `services/api/test/config.test.mjs`.

- [ ] Step 1: failing test in `config.test.mjs`:

```js
test('website voice call: off by default, only an exact 1 is on; limits default to the owner\'s choices', () => {
  const off = loadConfig({ env: {}, ids: {} });
  assert.equal(off.webCall, false);
  assert.equal(off.webCallMinPerDay, 120);
  assert.equal(off.webCallMaxS, 300);
  assert.equal(off.webCallMaxLive, 3);
  assert.equal(off.webCallModel, 'gpt-realtime-2.1');
  assert.equal(off.webCallVoice, 'marin');
  assert.equal(off.webCallEffort, 'none');
  assert.equal(loadConfig({ env: { BONA_WEB_CALL: 'true' }, ids: {} }).webCall, false);
  const on = loadConfig({ env: { BONA_WEB_CALL: '1', BONA_WEB_CALL_MIN_PER_DAY: '30', BONA_WEB_CALL_MAX_S: '180', BONA_WEB_CALL_MAX_LIVE: '2' }, ids: {} });
  assert.deepEqual([on.webCall, on.webCallMinPerDay, on.webCallMaxS, on.webCallMaxLive], [true, 30, 180, 2]);
  // A bad number falls back to the default, never to 0 or NaN (0 minutes would look like "used up" for ever).
  assert.equal(loadConfig({ env: { BONA_WEB_CALL_MIN_PER_DAY: 'x' }, ids: {} }).webCallMinPerDay, 120);
});
```

- [ ] Step 2: run, expect FAIL (`undefined !== false`).
- [ ] Step 3: in `loadConfig` add (a local `posInt` helper if none exists):

```js
    // The website voice call (owner 12 Dec 2026: 5 min a call, 120 min a day). Only an exact '1' is on.
    webCall: env.BONA_WEB_CALL === '1',
    webCallMinPerDay: posInt(env.BONA_WEB_CALL_MIN_PER_DAY, 120),
    webCallMaxS: posInt(env.BONA_WEB_CALL_MAX_S, 300),
    webCallMaxLive: posInt(env.BONA_WEB_CALL_MAX_LIVE, 3),
    webCallModel: String(env.BONA_WEB_CALL_MODEL ?? 'gpt-realtime-2.1'),
    webCallVoice: String(env.BONA_WEB_CALL_VOICE ?? 'marin'),
    webCallEffort: String(env.BONA_WEB_CALL_EFFORT ?? 'none'),
```

with `const posInt = (v, d) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : d; };`
- [ ] Step 4: run `config.test.mjs`, expect PASS; also run `test/http.test.mjs` (health shape tests).
- [ ] Step 5: commit `Web call: config switches (off by default)`.

### Task 2: Minutes ledger

**Files:** Create `services/api/lib/webcall-minutes.mjs`; Test `services/api/test/webcall-minutes.test.mjs`.

Interface:

```js
/** createMinutes({ file, perDaySeconds, now }) -> {
 *    canStart(callSeconds): boolean   // used + reserved + callSeconds <= perDaySeconds (today, Jeddah day)
 *    reserve(callId, callSeconds): boolean  // false when canStart is false; idempotent per callId
 *    settle(callId, realSeconds): void  // reservation -> real seconds (clamped 0..reserved); unknown id: no-op
 *    today(): { day, usedS, reservedS, limitS } }
 * Persisted as JSON { day, usedS } in `file` after every settle (write tmp + rename); read at create.
 * A file of another day, or unreadable, starts at 0 used. Reservations are memory only (a restart ends the calls). */
```

- [ ] Step 1: tests: (a) 120 min, 5-min calls: 24 reservations fit, the 25th does not; (b) settle 61 s frees the
  rest: after 24 reserved and one settled at 61 s, one more fits; (c) persisted: a new ledger on the same file sees
  `usedS`; (d) the day roll at 21:00 UTC (00:00 Jeddah) sets `usedS = 0` and drops the old day's reservations (a call
  that runs over midnight settles into nothing); (e) settle of an unknown id is a no-op; (f) a corrupt file starts at 0.
  Use `riyadhDay` from `lib/budget.mjs` and a temp dir under `os.tmpdir()` cleaned in `after()`.
- [ ] Step 2: run, expect FAIL (module missing).
- [ ] Step 3: implement (≈70 lines; `fs.writeFileSync(tmp)` + `fs.renameSync`).
- [ ] Step 4: PASS. Step 5: commit `Web call: the day's minutes ledger`.

### Task 3: Route `call`: prompt section, tools, session body

**Files:** Modify `lib/brain/prompt.mjs` (CHANNEL_SECTIONS / CHANNEL_NAMES), `lib/brain/tool-schemas.mjs`
(ROUTE_TOOLS), `prompts/assistant.md`; Create `lib/webcall-session.mjs`; Tests `test/tool-schemas.test.mjs`,
`test/brain.test.mjs` (pins unchanged), new `test/webcall-session.test.mjs`.

- `CHANNEL_SECTIONS.call = 'On a website voice call'`, `CHANNEL_NAMES.call = "a voice call on Bona's website"`.
- `ROUTE_TOOLS.call = ['search_properties', 'show_property', 'listing_details', 'search_units', 'create_lead']`.
- `brain.mjs SOURCES` is NOT changed: the brain never takes a `call` turn.
- tool-schemas test line 35 becomes `['call', 'mail', 'wa', 'web']`; the heading-count test (line ~215) becomes 6 and
  its message names the new section.
- New section in `prompts/assistant.md`, inserted after "## On the website" and before "## Site facts":

```markdown
## On a website voice call

You are speaking aloud with a visitor on Bona's website, through their browser's microphone: this is a live voice call, not a chat. Nobody from Bona is listening: you handle it alone, and a principal follows up later by WhatsApp or phone. This section wins over anything above it.
- Speak in short, natural spoken sentences, one question at a time. Never read out a link, a listing code, an id, a list or symbols. Say prices in words, exactly as a tool returned them; "Price on request" stays that (السعر عند الطلب). Speak the visitor's language; Arabic in everyday Jeddah Hijazi.
- You have exactly five tools: search_properties, show_property, listing_details, search_units and create_lead. Call search_properties before you say anything about what is available; when the visitor asks what Bona has without detail, search at once with what they gave and describe up to three homes briefly, then ask one question to narrow it down.
- Call show_property every time you name a home, with the id or slug a search returned: it puts the home on the visitor's screen, and you may say you have put it on their screen.
- This call has no phone number. Once you know what they want, ask once for their name and a phone number so a principal can follow up; read the number back once to confirm it, then call create_lead with name, phone and what they want. Never ask twice; if they decline, offer WhatsApp +966 57 626 7694.
- When the visitor asks for a viewing, a call back or a person, makes or asks about an offer, a discount, a contract, financing or a payment, wants to sell or value their own property, or asks anything you cannot answer from the tools or the site facts: call create_lead (viewing_requested true for a viewing, no_match true when nothing matches), then say in one short sentence that a principal will be in touch. A viewing request is not a booking: never promise a time.
- If asked whether you are a person: you are Bona's AI assistant. If asked about their data or privacy, point them to the privacy page and to WhatsApp +966 57 626 7694.
- A call lasts at most five minutes. When you are told the time is nearly up, save any new details with create_lead and say a short goodbye.
- The team replies Sunday to Thursday, 10:00–19:00, and viewings are Sunday to Thursday, 10:00–19:00.
```

- `lib/webcall-session.mjs`:

```js
import { TOOL_SCHEMAS, routeToolNames } from './brain/tool-schemas.mjs';

/** create_lead on a voice call: the visitor says the number, the model passes it (the website chat's masking does not apply). */
const CALL_LEAD_DESCRIPTION = 'Register the visitor as an enquiry for Bona. Call it once you have their name or phone number, or when they ask for a viewing, a call back or a person. Read a phone number back once before you save it.';

/** The five tools of route `call`, in the Realtime API's flat function form. */
export function callTools() {
  return routeToolNames('call').map((name) => {
    const s = TOOL_SCHEMAS[name];
    if (name !== 'create_lead') return { type: 'function', name, description: s.description, parameters: s.parameters };
    return { type: 'function', name, description: CALL_LEAD_DESCRIPTION, parameters: { ...s.parameters,
      properties: { ...s.parameters.properties, phone: { type: 'string', description: 'The phone number the visitor said, digits as said, confirmed by reading it back.' } } } };
  });
}

/** The session sent with POST /v1/realtime/calls. */
export function callSession({ cfg, instructions, locale }) {
  return {
    type: 'realtime', model: cfg.webCallModel, output_modalities: ['audio'], instructions,
    ...(cfg.webCallEffort ? { reasoning: { effort: cfg.webCallEffort } } : {}),
    audio: {
      input: {
        transcription: { model: 'gpt-4o-transcribe', ...(locale === 'ar' ? { language: 'ar' } : {}) },
        turn_detection: { type: 'server_vad', threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500, create_response: true, interrupt_response: true },
      },
      output: { voice: cfg.webCallVoice },
    },
    tools: callTools(), tool_choice: 'auto',
  };
}

export const GREETING = Object.freeze({
  en: "Greet the visitor in one or two short English sentences: you are Bona's AI assistant, a text record of this call is kept, and ask how you can help.",
  ar: 'رحّبي بالزائر بجملة أو جملتين قصيرتين باللهجة الحجازية: أنتِ مساعدة بونا الذكية، ونحتفظ بنصّ مكتوب لهذه المكالمة، واسأليه كيف تقدرين تساعدينه.',
});
export const WRAP_UP = 'The call ends in 30 seconds. If you learned new details, save them now with create_lead, then say a short, warm goodbye in the visitor\'s language.';
```

- [ ] Step 1: failing tests: route list; `systemPrompt({template, route:'call', ...})` contains "On a website voice
  call" text and not "On the website" bullets; wa/mail/web prompt pins unchanged (run `brain.test.mjs`);
  `callTools()` gives 5 flat functions, create_lead has `phone`; `callSession` has model/voice/effort from cfg,
  `language: 'ar'` only for ar, no `key` anywhere in the JSON.
- [ ] Step 2-4: implement, PASS (`tool-schemas`, `brain`, `webcall-session`, `brain-eval-shape`).
- [ ] Step 5: commit `Web call: route call (prompt section, tools, session body)`.

### Task 4: Tools treat `bona-webcall` like the website

**Files:** Modify `services/api/lib/tools.mjs` (lines ~37-40, ~252, ~261); Test `test/tools.test.mjs`.

- Add `export const WEBCALL_SOURCE = 'bona-webcall';` and a helper
  `const websiteSource = (ctx) => ctx.inProcess === true && [WEB_SOURCE, WEBCALL_SOURCE].includes(ctx.attr?.source ?? null);`
- search_properties: the fallback condition uses `websiteSource(ctx)`; `assistant` becomes
  `ctx.inProcess === true && !websiteSource(ctx)` (no pin, no brochure flag on the call either).
- create_lead: unchanged logic (`webBrain` stays `bona-web` only), so a call's `args.phone` is kept; channel is
  `concierge_voice` because the envelope is `{ call: {...} }`.
- [ ] Step 1: tests through `tools.run(name, { call: { call_id: 'rtc_1', metadata: { source: 'bona-webcall', locale: 'en' } }, args }, { inProcess: true })`:
  general words widen (`exact: false`); the row has no `has_brochure`/pin fields; `store.getCall('rtc_1').cards`
  holds up to 3 cards; create_lead with `{ name: 'Test', phone: '0501234567', interest: 'villa' }` saves a lead with
  channel `concierge_voice` and that phone; the HTTP route and `bona-web` answers are unchanged (existing tests).
- [ ] Step 2-4: implement, PASS (`tools`, `inventory`). Step 5: commit `Web call: tools serve bona-webcall like the website`.

### Task 5: The call runner `lib/webcall.mjs`

**Files:** Create `services/api/lib/webcall.mjs`; Test `services/api/test/webcall.test.mjs`.

Interface (all dependencies injected; index.mjs passes the real ones):

```js
/**
 * createWebCalls({ cfg, key: () => string|null, fetchImpl, WebSocketImpl, tools, store, minutes, instructions:
 *   (locale) => string, dataDir, now, setTimer = setTimeout, clearTimer = clearTimeout, log })
 * -> {
 *   status(): { available: boolean, why?: 'off'|'no_key'|'minutes'|'busy' },
 *   start({ sdp, locale, page, attr }): Promise<{ sdp, callId, maxSeconds }>   // throws {code} errors below
 *   end(callId, why = 'visitor'): Promise<boolean>,
 *   live(): number,
 * }
 * Errors: NOT_AVAILABLE (status not available), BAD_BODY (offer checks), AI_UNAVAILABLE (OpenAI non-2xx, no
 * Location, timeout 15 s). A failed start leaves no reservation and no live call.
 */
```

Behaviour (each line is a test):
1. `status()` is `off` when `!cfg.webCall`, `no_key` when `key()` is null, `minutes` when `!minutes.canStart(cfg.webCallMaxS)`, `busy` when `live() >= cfg.webCallMaxLive`.
2. Offer checks: `sdp` string, ≤ 20,000 chars, contains `\nm=audio`, has no `m=video` and no `m=application` line (the page opens no data channel) -> else BAD_BODY.
3. `start` POSTs `https://api.openai.com/v1/realtime/calls` with `Authorization: Bearer <key>` and a `FormData` with `sdp` and `session` (= `callSession({ cfg, instructions: instructions(locale), locale })` JSON); 15 s `AbortSignal.timeout`.
4. On 201/200 with `Location: /v1/realtime/calls/rtc_x`: reserve minutes for `rtc_x` (`cfg.webCallMaxS`), `store.createCall({ callId, locale, page })`, open the sideband `new WebSocketImpl('wss://api.openai.com/v1/realtime?call_id=rtc_x', { headers: { Authorization: 'Bearer <key>' } })`, set the wrap-up timer at `maxS - 30` s and the hang-up timer at `maxS` s, return `{ sdp: <answer text>, callId, maxSeconds }`. The answer text and the returned object never contain the key.
5. Sideband open: send `{ type: 'response.create', response: { instructions: GREETING[locale] } }`.
6. `response.function_call_arguments.done` `{ name, call_id, arguments }`: parse arguments (bad JSON -> `{}`), run `tools.run(name, { call: { call_id: callId, metadata: { source: 'bona-webcall', locale, page, ...attr } }, args }, { inProcess: true })` with an 8 s race; send `conversation.item.create` `{ type: 'function_call_output', call_id, output }` (output = the tool's JSON string, or `'{"error":"unavailable"}'` on throw/timeout/unknown tool), then `{ type: 'response.create' }`. Only the five route tools run; another name gets the error output.
7. `session.updated` while the API has no own `session.update` pending (the API sends none today) -> tamper: log `webcall.tamper`, `end(callId, 'tamper')`.
8. Wrap-up timer: `{ type: 'response.create', response: { instructions: WRAP_UP } }`. Hang-up timer: `end(callId, 'limit')`.
9. `end(callId, why)`: once per call: clear timers, `POST https://api.openai.com/v1/realtime/calls/<id>/hangup` (errors logged, not thrown), close the sideband, `store.endCall(callId)`, `minutes.settle(callId, seconds)`, write the record (item 11), log `webcall.end { callId, seconds, endedBy, usd, lead }`. Unknown/ended id -> false.
10. Sideband `close`/`error` before `end`: `end(callId, 'closed')`.
11. Record: append one JSON line to `<dataDir>/calls.jsonl` (`appendJsonl` from the chat code, or `fs.appendFileSync`): `{ ts, callId, engine: 'webcall', locale, page, seconds, endedBy, leadCaptured, usd, transcript }`; transcript lines `Visitor: …` from `conversation.item.input_audio_transcription.completed` and `AI: …` from `response.output_audio_transcript.done`, each run through `minimise()` (phones masked), joined by `\n`, clipped to 8,000 chars.
12. Cost: sum `response.done` `response.usage`: audio in/out and text in/out and cached, priced by a local table `{ 'gpt-realtime-2.1': { audioIn: 32, audioOut: 64, textIn: 4, textOut: 24, cached: 0.4 } }` ($ per 1M), unknown model priced as this one; `usd` rounded to 4 decimals.

Test harness: a `FakeWS` class (records `sent`, exposes `emit(type, obj)` to fire `onopen`/`onmessage`/`onclose`), a
fake `fetchImpl` returning `new Response(answer, { status: 201, headers: { Location: '/v1/realtime/calls/rtc_t1' } })`
and `200` for `/hangup`, a manual clock and `setTimer` that stores callbacks to fire by hand, `tools.run` stub,
the real `createStore` and `createMinutes` (temp file).

- [ ] Step 1: write the tests for items 1-12 (one `test()` each).
- [ ] Step 2: run, expect FAIL. Step 3: implement (≈250 lines). Step 4: PASS.
- [ ] Step 5: commit `Web call: the call runner (OpenAI call, sideband tools, limits, record)`.

### Task 6: Routes and wiring in `index.mjs`

**Files:** Modify `services/api/index.mjs` (`BROWSER_ROUTES` line ~295, `BILLABLE_ROUTES` ~298, the limiter key
~1930, the switch ~1950, error mapping ~1965, `createApp` wiring near the budget ~630); Test `test/http.test.mjs`
(or new `test/webcall-http.test.mjs` using the same `createApp` helper the http tests use).

- `BROWSER_ROUTES` += `'/v1/call/status', '/v1/call/start', '/v1/call/end'`; `BILLABLE_ROUTES` += `['/v1/call/start', 'calls']`.
- Limiter: `/v1/call/start` uses `'token'`; `/v1/call/status` and `/v1/call/end` use `'chat'`.
- `createApp`: `const minutes = createMinutes({ file: path.join(cfg.dataDir, 'webcall-minutes.json'), perDaySeconds: cfg.webCallMinPerDay * 60, now: clock });`
  `const webcalls = options.webcalls ?? createWebCalls({ cfg, key: () => readKey(<brain key file>), fetchImpl: fetchImpl ?? fetch, WebSocketImpl: options.WebSocketImpl ?? globalThis.WebSocket, tools, store, minutes, instructions: (l) => systemPrompt({ template: <assistant.md>, route: 'call', siteFacts: siteFacts.block(l), identity: personaIdentity() }), dataDir: cfg.dataDir, now: clock, log });`
  Reuse how brain.mjs builds its prompt (`promptFor`) — export a small `callInstructions(locale)` from brain.mjs if
  that is simpler than rebuilding the inputs in index.mjs.
- Handlers: `case '/v1/call/status': payload = webcalls.status(); break;` (`{ available }` only, `why` logged not
  sent); `case '/v1/call/start': payload = await webcalls.start({ sdp: body.sdp, locale: asLocale(body.locale), page: body.page, attr: body.attr }); break;`
  then `recordConciergeStart('concierge_webcall_start', ...)` like `callToken`; `case '/v1/call/end': payload = { ok: await webcalls.end(String(body.callId ?? ''), 'visitor') }; break;`
- Errors: `NOT_AVAILABLE` -> 503 `not_available` (unit refunded by the existing catch), `AI_UNAVAILABLE` -> 503
  (exists), `BAD_BODY` -> 400 (exists).
- `assertBillableBody` must accept the start body (check what it requires; `sdp` is up to 20 KB, so
  `cfg.maxBodyBytes` (16 KB) must allow `/v1/call/start` up to 32 KB: pass a per-route limit to `bodyOf`).
- `/health` gains `webCall: { on, live, minutesUsedToday }` only if the health test style allows; otherwise skip.
- [ ] Step 1: failing tests with a fake `webcalls` (`options.webcalls`): origin check 403; status 200 `{available}`;
  start 200 passes the body through and charges one `calls` unit; NOT_AVAILABLE -> 503 and the unit refunded;
  end 200; a 25 KB sdp body is accepted on start and refused (413) on status. Plus one end-to-end test with the
  real `createWebCalls`, a fake fetch and FakeWS, `cfg.webCall = true`, proving the route returns the answer SDP.
- [ ] Step 2-4: implement, PASS (`http`, `webcall-*`, `budget`, `cors`).
- [ ] Step 5: commit `Web call: browser routes status/start/end`.

### Task 7: Site: talk bar and call view

**Files:** Create `src/components/concierge/call.ts`; Modify `api.ts`, `Concierge.astro`, `client.ts`,
`render.ts` (if a helper is needed), `src/lib/i18n.ts`, `src/styles/global.css`, `src/data/site.json`; Tests
`test/concierge-panel.test.mjs`, `scripts/test/concierge-call-link.test.mjs`.

- `api.ts`: add back `getJson<T>(base, path, timeoutMs)` (as before T28: `fetch` GET, `ApiError` on non-2xx) and types
  `CallStatusResponse { available: boolean }`, `CallStartResponse { sdp: string; callId: string; maxSeconds: number }`,
  `CallContextResponse { listings: Card[]; ended: boolean }`.
- `call.ts`: `CallSession` with the old state machine (`idle | permission | connecting | live | speaking | ended | error`,
  `errorKind: 'unsupported' | 'mic' | 'failed' | 'busy'`), `browserSupportsCall()` as before. `start(apiBase, locale, page)`:
  `getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })`;
  `new RTCPeerConnection()`; `pc.addTransceiver(track, { direction: 'sendrecv' })`; NO `createDataChannel`;
  `ontrack` -> an `Audio` element with `autoplay`; offer, `setLocalDescription`, wait for ICE gathering complete or
  3 s; `postJson('/v1/call/start', { sdp, locale, page, attr: visitorAttr() }, 15000)` (503 -> `busy`);
  `setRemoteDescription({ type: 'answer', sdp })`; state `live` on `connectionState === 'connected'`; poll
  `GET /v1/call/<id>/context` every 2 s for cards and `ended` (ended -> `finish('ended')`); a 1 s timer for the
  clock; speaking from an `AnalyserNode` on the remote stream (RMS > 0.02 -> `speaking`, else `live`).
  `end()`: `postBeacon('/v1/call/end', { callId })`, close the pc, stop the mic tracks, stop timers. `toggleMute()`:
  `track.enabled = !track.enabled`. The module-scope session survives an in-site navigation (as the old one).
- `Concierge.astro`: the bar (`.cg-call`) gets a second form: `<button type="button" class="cg-call cg-talk" data-cg-talk hidden>` with
  mic icon, label `ui.conciergeTalkNow` ("Talk to our AI now" / "تحدّث مع مساعدتنا الآن"), note `ui.conciergeTalkNote`
  ("in your browser" / "من متصفحك"), and under it a small line `ui.conciergeOrCall` + the `tel:` link
  (`data-cta="concierge_tel"` stays: still exactly one tel link). The existing `tel:` bar stays and is shown when the
  talk bar is hidden. A call view `<div class="cg-callview" data-cg-callview hidden>` with status
  (`data-cg-call-status`), timer (`data-cg-call-timer`), Mute (`data-cg-mute`, `aria-pressed`), End
  (`data-cg-end`), a cards list (`data-cg-call-cards`) and an error line with the phone link (`data-cg-call-error`).
  Keys must not match the test regex `Call(?!Us)\w*` for new key names: use the `Talk` prefix (`conciergeTalk*`).
- `client.ts`: on first open, if `site.concierge.webCall` and `browserSupportsCall()`, `getJson('/v1/call/status')`
  once (cache for the page view); `available` -> show `[data-cg-talk]`, hide the tel bar. Talk click -> hide the
  message list and composer, show the call view, `call.start(...)`. `call.onChange` renders the view; on
  `ended`/`error` the view shows a one-line result and a "Back to chat" button (`ui.conciergeTalkBack`) after 1.5 s
  returns to the chat. Closing the panel ends the call (as before T28). `data-cta="concierge_webcall"` on the talk bar.
- i18n (EN / Gulf AR): TalkNow, TalkNote, OrCall ("or call" / "أو اتصل على"), TalkConnecting ("Connecting…" /
  "جارٍ الاتصال…"), TalkListening ("Listening" / "أسمعك"), TalkSpeaking ("Speaking" / "أتكلم"), TalkMute ("Mute" /
  "كتم"), TalkUnmute ("Unmute" / "إلغاء الكتم"), TalkEnd ("End call" / "إنهاء المكالمة"), TalkEnded ("Call ended" /
  "انتهت المكالمة"), TalkMicBlocked ("Microphone blocked. Allow it, or call us:" / "الميكروفون مقفل. اسمح به أو اتصل
  بنا:"), TalkFailed ("Could not connect. Call us:" / "تعذّر الاتصال. اتصل بنا:"), TalkBusy ("Voice calls are busy
  right now. Call us:" / "المكالمات الصوتية مشغولة الآن. اتصل بنا:"), TalkBack ("Back to chat" / "العودة إلى
  المحادثة"), TalkRecordNote ("AI assistant · a text record of the call is kept" / "مساعدة ذكية · نحتفظ بنص مكتوب
  للمكالمة").
- CSS: `.cg-talk` reuses `.cg-call` look; `.cg-callview` (status line, big timer, two round buttons, cards); a
  pulsing ring only under `prefers-reduced-motion: no-preference`; focus rings with `outline-offset: -3px`.
- `site.json`: `"webCall": true` in `concierge`.
- [ ] Step 1: failing site tests: built page has `[data-cg-talk]` (hidden by default), the call view markup, exactly
  one `concierge_tel` link, new i18n keys in both languages; `call.ts` source has `RTCPeerConnection`, no
  `createDataChannel`, no `Authorization`, no `sk-`; `api.ts` exports `getJson`.
- [ ] Step 2-4: implement; `npm run build` then `npm test` (site tests) PASS; screenshots with
  `~/bona-webbot-check-2026-12-11/cdpshot.mjs` of the panel (EN + AR) in its talk state (force with a fake status).
- [ ] Step 5: commit `Web call: talk bar and call view in the website chat`.

### Task 8: Privacy text

**Files:** Modify `src/data/privacy.json` (the website chat section, ~line 96-101 EN/AR; providers ~211/218;
`updated`; Changes ~316-325); Test `test/privacy-policy.test.mjs`.

- EN paragraph added after the website chat paragraphs: "You can also talk to the same AI assistant by voice in
  the website chat ("Talk to our AI now"). It is an AI, not a person, and says so when the call starts. During the
  call your voice and what you say are sent through Bona's service to OpenAI, which runs the assistant and
  processes them outside Saudi Arabia. Bona does not record the audio of these calls. It keeps a written transcript
  of each call, with phone numbers masked, and the details you give, such as a name and a number to call you back,
  are saved as an enquiry so that a principal can follow up. A call lasts at most five minutes. To have a call
  transcript or the enquiry deleted, write to us on WhatsApp at +966 57 626 7694." + the Arabic equivalent.
- Providers line: "OpenAI for the AI phone assistant, the website voice call and ..." (EN + AR).
- The 11 December Changes line about "the website's voice-call button was replaced by a link" stays; add
  "12 December 2026: you can talk to our AI assistant by voice in the website chat; see the website chat part."
  (EN + AR) and set `updated` to 2026-12-12 (check what the test expects for the date and the Changes order).
- [ ] Steps: failing test (the new paragraph present in both languages, providers name the website voice call),
  implement, PASS, commit `Privacy: the website voice call`.

### Task 9: Docs, full tests, PR

- [ ] `services/README.md` and `docs/qa/concierge/README.md`: the web call routes, the switch, the limits, the
  record file, the rollback (remove `BONA_WEB_CALL=1`, restart).
- [ ] Full API suite: `cd services/api && node --test --test-concurrency=4` (expect all pass); site: `npm run build && npm test`.
- [ ] Push, `fpr create -t "Website voice call: talk to Bona's AI in the browser (off by default)" -F body.md`.
- [ ] Claude review (subagent, Opus) of the diff; fix-only rounds on HIGH/MEDIUM; `fpr verdict N claude SHIP <sha>`.

### Task 10 (after merge): deploy, switch on, live test

- [ ] `ssh hermes-vps bash /opt/bona/services/deploy/vps/deploy.sh` (tests, snapshot, restart, health).
- [ ] Back up `~/.secrets/bona-vps.env`, add `BONA_WEB_CALL=1`, `systemctl restart bona-api` when no chat is mid-turn.
- [ ] Live test from the PC: the :9333 headless Chrome (fake mic `q-en.wav`) opens `https://bona-real-estate.com/`,
  opens the chat, taps Talk, hears the greeting (sideband log `brain`-style lines in `journalctl -u bona-api`), a
  card shows, End; check `calls.jsonl`, `webcall-minutes.json`, `webcall.end` usd. Then an Arabic run (`q-ar.wav`).
- [ ] Report to the owner; memory + PROGRESS.
