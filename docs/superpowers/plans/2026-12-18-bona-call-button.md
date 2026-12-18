# Bona Call button, Part B (the dashboard: repo bona) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** The owner sees a Call button on leads and a Call back button on phone calls (only while the `phone_dial`
switch is ON); pressing it gets a signed 2-minute dial ticket and opens Bona's phone page; outbound calls show on the
Calls page.

**Architecture:** A new `lib/dial.mjs` (number rule + ticket mint), one owner-only JSON route `POST /v1/admin/dial`,
a new PC switch `phone_dial` (default OFF), buttons rendered server-side with a `data-dial` hook handled by the
existing `assets/app.js`, a v15 migration adding `calls.direction`. Contract: `/home/azoz778/bona-call-button-2026-12-18/SPEC.md`
sections 3-4 (it wins over this plan).

**Tech Stack:** Node 24 ESM, `node:test`, `node:sqlite`, no dependencies.

**Worktree:** `/home/azoz778/bona-wt/call-button`, branch `feat/dashboard-call-button` from origin/main 83882ddd.
Never push, never open a PR (the lead does that), never touch the VPS. The repo is public: only fake numbers
(`9665000000xx`) in tests and docs; never a real secret.

**Tests:** single file `cd /home/azoz778/bona-wt/call-button && node --test services/api/test/<x>.test.mjs`; full
`cd services && TMPDIR=$HOME/.cache/bona-test-tmp npm test` (mkdir that dir first; /tmp is RAM). Commit after each task
with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

---

## File structure

| File | Status | One job |
|---|---|---|
| `services/api/lib/dial.mjs` | new | `dialNumber`, `mintDialTicket`, the limiters' settings |
| `services/api/lib/config.mjs` | modify | `dialKey` (BONA_DIAL_KEY, 32+ chars else null), `deskOrigin` (BONA_DESK_ORIGIN) |
| `services/api/lib/dashboard/routes.mjs` | modify | `POST /v1/admin/dial` (owner write), limiter, audit |
| `services/api/lib/team.mjs` | modify | `phone_dial` switch (default '0'), PC key, row shown, stop-all |
| `services/api/lib/dashboard/render-team.mjs` | modify | the Team page row |
| `scripts/lib/pc-switch.mjs` | modify | the mirror writes `phone_dial` too |
| `services/api/lib/dashboard/render.mjs` | modify | Call button on the lead detail page (D14) |
| `services/api/lib/dashboard/render-calls.mjs` | modify | Call back, Outbound chip/filter/labels |
| `services/api/lib/dashboard/assets/app.js` | modify | `[data-dial]` click handler |
| `services/api/lib/db.mjs` | modify | v15: `calls.direction` |
| `services/api/lib/calls.mjs` | modify | parse + store direction; `show=outbound` |
| docs: `docs/OWNER-RUNBOOK.md`, `docs/switch-mirror.md`, `services/README.md` | modify | switch, key hand step |
| tests: `dial.test.mjs` (new), `dashboard-routes.test.mjs`, `calls.test.mjs`, `team.test.mjs`, `dashboard-render-team.test.mjs`, `db.test.mjs`, `ai-views.test.mjs`, `switches.test.mjs` | | |

---

### Task 0: spec copy
- [ ] `cp /home/azoz778/bona-call-button-2026-12-18/SPEC.md docs/superpowers/specs/2026-12-18-bona-call-button-design.md`; commit.

### Task 1: `lib/dial.mjs`

```js
// services/api/lib/dial.mjs
// Outgoing calls from Bona's SIM (SPEC.md 4.1): which numbers may be called, and the 2-minute signed dial ticket that
// Bona's phone page (call.bona-real-estate.com, on the PC) checks before the Fold dials. The ticket carries no secret.
import crypto from 'node:crypto';

export const DIAL_RE = /^966(5\d{8}|1[1-7]\d{7})$/;   // stored digits (no "+"): mobiles and 011-017 landlines
export const TICKET_LIFE_S = 120;
export const LABEL_MAX = 40;

/** Stored digits (e.g. '966500000001') -> '+966500000001', or null when it may not be called. */
export function dialNumber(digits) { ... }

/** Strip control and bidi-control characters, collapse spaces, cut to LABEL_MAX (by code points). */
export function dialLabel(name) { ... }

const b64url = (buf) => Buffer.from(buf).toString('base64url');

/** -> 'dial1.<body>.<sig>' ; key: string of 32+ chars; now: unix seconds. Throws on a bad number or key. */
export function mintDialTicket({ number, leadId = '', label = '', userId, key, now = Math.floor(Date.now() / 1000),
                                 nonce = crypto.randomBytes(16).toString('hex') }) {
  // body = b64url(JSON.stringify({ v: 1, n: number, l: leadId, nm: dialLabel(label), u: String(userId), e: now + TICKET_LIFE_S, j: nonce }))
  // sig  = b64url(HMAC-SHA256(key, 'dial1\n' + body))
}

export function dialUrl(origin, ticket) { return `${origin}/#call=${ticket}`; }
```

- [ ] Failing tests `services/api/test/dial.test.mjs`:
  1. `dialNumber('966500000001')` -> '+966500000001'; '966112345678' -> '+966112345678'; null for '966812345678',
     '96650000000', '9665000000011', '966800123456', '9669200123', '447700900123', '0500000001', '966102345678',
     '966182345678', '', null, undefined, '+966500000001' (stored form never has '+').
  2. `mintDialTicket` -> matches `/^dial1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/`; the body decodes to exactly the
     fields with `e = now + 120`, `j` 32 hex; the signature equals an independent `crypto.createHmac` over
     `'dial1\n' + body`.
  3. **Cross-language fixture**: with key `'k'.repeat(32)`, now `1766000000`, nonce `'0'.repeat(32)`, number
     '+966500000001', leadId 'L-1', label 'Test', userId 'U-1', the ticket equals the fixed string in
     `/home/azoz778/bona-call-button-2026-12-18/FIXTURE.md` (Part A's Python test verifies the same string).
  4. key shorter than 32 -> throws; bad number -> throws.
  5. `dialLabel`: control chars and U+202A-202E, U+2066-2069 removed; 41+ code points cut to 40; Arabic kept.
- [ ] Implement; run; commit.

### Task 2: config
- [ ] Read config.mjs:195-215. Add `dialKey: (env.BONA_DIAL_KEY ?? '').length >= 32 ? env.BONA_DIAL_KEY : null` and
  `deskOrigin: env.BONA_DESK_ORIGIN || 'https://call.bona-real-estate.com'` following the file's style (look how
  `BONA_CALLS_UPLOAD_SECRET` is read and validated, and mirror it, incl. any "must differ from other secrets" check
  the file already does for the upload vs inquiry secret; add the same check: the dial key must differ from the
  upload secret, the switches token and the inquiry secret, else null + one warning log without the value).
- [ ] Tests in the existing config test file (find it: `grep -l BONA_CALLS_UPLOAD_SECRET services/api/test`); commit.

### Task 3: the `phone_dial` switch
Follow PR #165 (`git show 90393b45 --stat`) for a new PC key and PR #177 (`git show 0fd69188`) for its Team row.
- [ ] team.mjs: `SETTINGS_DEFAULTS.phone_dial = '0'`, `SETTINGS_ALLOWED` ('0'/'1'), `SWITCH_KEYS`, `PC_KEYS`,
  `PC_ROWS_SHOWN`, `STOP_ALL_KEYS` (Stop everything turns it off). Check `isOn` and the stop-all code handle a default
  of '0' (most defaults are '1'): Stop everything -> '0'; "Start again" must NOT turn phone_dial on (read how
  start-again restores keys; if it restores to defaults, '0' is right; if it sets all to '1', exclude phone_dial and
  test it).
- [ ] render-team.mjs `SWITCH_ROWS` entry in the 'On your PC' group: title "Call from the dashboard", text "The Call
  buttons on leads and calls ring the number from Bona's SIM; you talk on Bona's phone page." (Arabic if the page has
  Arabic rows: follow the neighbours).
- [ ] scripts/lib/pc-switch.mjs `SWITCH_KEYS` + `phone_dial`. NOTE in the code comment: the PC phone program reads
  this file itself and treats a missing file as OFF (bona-line `bona_dial.switch_on`), unlike the rule in this file.
- [ ] scripts/switch-mirror.mjs: today it refuses the WHOLE `/v1/switches` answer when one of its keys is missing
  (switch-mirror.mjs:97). If ~/bona-publish (the PC mirror's checkout, follows main) updates before the VPS deploy,
  every PC switch would freeze. Fix: a small `OPTIONAL = { phone_dial: '0' }` map: a key in it that is missing from
  the answer is read as its fallback; any other missing key still refuses the answer as today. Test it (missing
  phone_dial -> file '0' written; missing call_alert -> refused as before). Update the "ten PC keys" comments/tests
  (team.mjs:137, :605) and the STOP_ALL_KEYS comment (team.mjs:136: this key ships '0' and the VPS checks it at mint,
  so joining Stop everything before a live check is safe).
- [ ] Tests: team.test.mjs (default '0', allowed values, in PC_KEYS, stop-all turns it off, start-again leaves it
  off), dashboard-render-team.test.mjs (row shown, PC group), dashboard-routes.test.mjs `PC_SHOWN` list,
  switches.test.mjs (GET /v1/switches includes `phone_dial: '0'` by default). Commit.

### Task 4: the route `POST /v1/admin/dial`
Read routes.mjs: `handleAdmin` (:2769-2830), `OWNER_WRITES` (:2659), `answer()` (:1508), `leadFor` (:1100),
`callDelete` (:1307) for an owner write, audit helpers, `createLimiter` (lib/ratelimit.mjs) and the existing limiters
(:432-443).
- [ ] Failing tests in dashboard-routes.test.mjs (use `withDash()` and its login helper; fake numbers only):
  1. switch off (default) -> 404 `{ok:false,error:'off'}`; key missing (switch on) -> 404 `off`.
  2. staff user -> 403 `owner_only`; signed out -> 401; wrong Origin -> 403 `forbidden_origin`; no `X-Bona-Dash`
     marker -> 403.
  3. owner, switch on, key set, `{lead_id}` of a lead with phone '966500000001' -> 200 `{ok:true,url}`; url starts
     with `https://call.bona-real-estate.com/#call=dial1.`; the ticket verifies with the key; `n` '+966500000001',
     `l` the lead id, `nm` the lead's name (cut), `u` the owner's user_id.
  4. `{call_id}` of a phone call with caller_e164 '966500000002' -> ticket for '+966500000002', `l` = the lead found
     by `leadOfCall` or ''. A web call or a hidden-number call -> 409 `no_number`.
  5. unknown lead/call -> 404 `not_found`; lead without phone or with '966800123456' -> 409 `no_number`; body with
     both or neither id -> 400; body with an extra `number` field: ignored (the ticket has the lead's number).
  6. limits: the 4th request in 5 min from the same owner -> 429 `too_many`; 21 per hour in total -> 429 (use an
     injectable clock if the limiter supports it; else construct the route with small limits in the test).
  7. audit row `dial` written with `last4` only; the full number appears in no audit row and no captured log line.
  8. the response has `Cache-Control: no-store` (the admin default) and the page CSP is unchanged.
- [ ] Implement: add the route path to the owner-write set; handler `dialStart({me, fields})`; limiters
  `dialUser = createLimiter({capacity: 3, perMs: 5*60_000})` keyed by user id and `dialAll = createLimiter({capacity:
  20, perMs: 3_600_000})`; take from the user bucket first; only take tokens after the lookup succeeded (a 404/409 does
  not use the hour). Commit.

### Task 5: buttons + app.js
- [ ] render.mjs: a helper `dialButton(kind, id, label = 'Call')` -> `<button type="button" class="btn dial"
  data-dial="lead|call" data-dial-id="<escaped id>">Call</button>`; render it only when `me.role === 'owner'`,
  `settings.isOn('phone_dial')` (find how pages get settings; pass a boolean `canDial` down from the route like other
  page flags) and `dialNumber(phone)` is not null. Places (SPEC D14, v1 only): lead detail Contact card (next to the
  phone field) and call detail (`render-calls.mjs` "Call back" next to Caller, phone calls with a callable caller
  only). Lead cards and the Desk queue keep their `tel:` links unchanged.
- [ ] app.js: one delegated click handler for `[data-dial]`: if `el.dataset.busy` return; set busy 5 s; `post('/v1/admin/dial',
  {lead_id|call_id})`; on `ok` -> `location.assign(json.url)`; else show a short message in words (off: "Calling from
  the dashboard is off", too_many: "Too many calls, wait a few minutes", no_number: "No number that Bona's line can
  call", otherwise "Could not start the call") using the page's existing message/toast pattern (find one in app.js).
- [ ] Tests: render tests assert the button shows only for the owner with the switch on and a callable number, the
  `tel:` link stays for staff/off, no inline script, `onlyOurScript` still passes; an app.js test if the repo has a
  pattern for asset JS (else a static check that the handler exists and uses `post(`). Commit.

### Task 6: calls direction (migration v15) + Calls page
- [ ] db.mjs: `SCHEMA_VERSION = 15`; MIGRATIONS entry 15:
  `ALTER TABLE calls ADD COLUMN direction TEXT NOT NULL DEFAULT 'inbound' CHECK (direction IN ('inbound','outbound'))`.
  Leave the `ai_calls` view as it is (it lists columns explicitly). Tests: db.test.mjs (fresh DB has the column; a v14
  file migrates with old rows 'inbound'), ai-views.test.mjs version pin 14 -> 15 and the view still works.
- [ ] calls.mjs `parsePhoneRecord`: `direction = rec.direction === 'outbound' ? 'outbound' : 'inbound'`; the upsert
  writes it (add `direction = excluded.direction`, calls.mjs:218); an upsert of an existing row keeps working. No new
  filter (SPEC D14). Tests in calls.test.mjs (fixture with direction outbound -> stored; missing -> inbound). Before
  the merge the lead checks the open PRs on Forgejo for another v15.
- [ ] render-calls.mjs: `callRow` shows an "Outbound" chip and "To …1234" for outbound; detail page: "Number called"
  instead of "Caller", "Called by <staff name>" (from `details.staff.name`), the Recording section unchanged (phone,
  not missed); intro "Every call to and from Bona". Tests. Commit.

### Task 7: docs + full suite
- [ ] docs/switch-mirror.md job table row; docs/OWNER-RUNBOOK.md: how to turn calling on/off and the way back;
  services/README.md: `BONA_DIAL_KEY` (in `~/.secrets/bona-vps.env` on the VPS, 32+ chars, also in the PC's
  `~/.secrets/bona-desk.env`), `BONA_DESK_ORIGIN`, the route. No secret values.
- [ ] Full suite green; report the count and duration; commit.
