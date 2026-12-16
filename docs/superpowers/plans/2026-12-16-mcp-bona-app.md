# Bona app side of the MCP connector (lane BONA) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the owner's Claude app (through the `mcp-bridge` on hermes-vps, built by another lane) read every Bona data area through
safe SQLite views, and make a small set of safe edits and WhatsApp sends through one key-protected endpoint, behind two Team-page
switches that ship OFF.

**Architecture:** Migration v14 adds `ai_*` views (the only thing the bridge's read-only SQLite handle is meant to read) and the
`mcp_action_log` table. A new module `lib/mcp-action.mjs` serves `POST /v1/mcp/action` (B1 contract), mounted in `index.mjs` next to
the PC mirror's routes; it reuses the dashboard's own helpers (`db.setStage` + `enqueueStage`, the note write, `addTask`,
`inbox.setHandler`, `sender.reply`) and records `actor = claude:<owner|saleh>`. Two switches `mcp_writes` and `mcp_sends` join
`SETTINGS_DEFAULTS`, the Team page and Stop everything.

**Tech Stack:** Node 24, `node:sqlite`, `node:test`, no npm deps (services/api).

Spec: `~/mcp-all-2026-12-16/SPEC.md` §2-§3 and the lane brief (B1 contract). Owner approved 16 Dec 2026.

---

## Decisions (made here, written down)

1. **Saleh:** the spec gives Saleh More only. `actor: "saleh"` is valid syntax but every Bona action answers `not_allowed`.
2. **Who the action runs as:** the owner account of `BONA_OWNER_JID` (as `GET /v1/inquiries` does); it must be an active owner,
   else `not_allowed`. Audit rows keep `user_id` = that account and add `meta.via = "claude:owner"`; stage history, the note's
   touchpoint and the task's `source` carry `claude:owner`.
3. **message.send** is the dashboard reply (`sender.reply`), so it obeys rule 1 (Bona inbox chat, phone jid, not a team or
   never-list number, the own-number rollback guard), the Sending and Replies switches, the sender's per-minute and daily pacing and
   its outbox ledger. Staff replies have no 24 h window in Bona (Evolution, not the Cloud API), so none is added. The page's stale
   guard (`seen_rev`) has no meaning for Claude: the chat is refreshed from WhatsApp first and the current revision is passed; a reply
   still on its way to the same chat refuses (`not_allowed`). The outbox `send_id` is derived from `request_id`, so even a lost log
   row can never send twice.
4. **Send cap:** 20 a Riyadh day, counted from `mcp_action_log` rows of `message.send` that went (`ok = 1`), may have gone
   (`send_uncertain`) or are in flight (`pending`). Checked and reserved in one synchronous step, so two requests cannot both take
   the 20th place.
5. **lead.task:** a `followup` task (the dashboard's own kind), title in `details.note`, due optional. Bona tasks have no assignee
   column: `assignee` answers `not_allowed` ("use lead.assign").
6. **lead.assign:** the dashboard's chat handler (`inboxHandler`): Bona inbox chats only (else `not_allowed`), the agent an active
   team member by user id or by sign-in email (exactly one match).
7. **viewing.book:** the dashboard's owner path is a `viewing` task (status `requested`, the time as its due date); calendar bookings
   are Dana's (Google Calendar, slot rules). So `viewing.book` adds the viewing task, with `details.listing_id` when a known
   `property_id` is given (as `bookViewing` writes it). It is not put on Google Calendar. `at` must be in the future.
8. **Codes beyond B1**, because a send has outcomes B1 does not name: `send_failed` (503, WhatsApp refused or unreachable),
   `send_uncertain` (202, it may have gone), `in_progress` (409, the same request_id is still running), `rate_limited` (429, per-IP
   transport limit), `internal` (500, nothing kept). A malformed body is `bad_args` (400).
9. **Dedupe:** a request_id seen in the last 24 h answers 200 with the first answer's body plus `"duplicate": true`, whatever that
   answer was. Older than 24 h: `bad_args` ("request_id already used"), never a second run. Transport refusals (401, malformed
   body) are not logged and so never deduped. `result_json` keeps that first answer's body (codes, ids and the result, never a
   note's or a message's words). A message.send row still `pending` when the process starts was cut off by a restart: it becomes
   `send_uncertain` (counts against the day, never sent again under that request_id).
10. **Views** keep tables 1:1 (the bridge's query tool joins them), add ISO-8601 UTC text next to the main ms times (`*_at`), drop
    every tracking id and auth column, and read JSON only under `json_valid` inside a CASE (a damaged row must never make a view
    raise). `ai_team` (user id, name, role) and `ai_mcp_actions` are added because `lead.assign` needs agent ids and the owner needs
    to see what Claude did. Listings are JSON files, not in SQLite: no view (the bridge reads them elsewhere).

## File map

- Modify `services/api/lib/db.mjs`: `SCHEMA_VERSION = 14`, migration v14 (views + `mcp_action_log`), header comment.
- Modify `services/api/lib/team.mjs`: `mcp_writes`, `mcp_sends` in `SETTINGS_DEFAULTS` ('0'), `SETTINGS_ALLOWED` (SWITCH),
  `STOP_ALL_KEYS`.
- Modify `services/api/lib/dashboard/render-team.mjs`: two `SWITCH_ROWS` (group "Claude app"), two `STOP_ALL_LABELS`.
- Modify `services/api/lib/dashboard/routes.mjs`: `MCP_SWITCHES`, in `SWITCHES` and the Team page's `switches` prop.
- Create `services/api/lib/mcp-action.mjs`: the route (auth, body, B1 dispatch, log, cap, dedupe).
- Modify `services/api/lib/config.mjs`: `mcpActionKeySha256` from `BONA_MCP_ACTION_KEY_SHA256`; `redacted().mcpAction`.
- Modify `services/api/index.mjs`: build `createMcpAction`, mount before the CORS preflight.
- Create `services/api/test/ai-views.test.mjs`, `services/api/test/mcp-action.test.mjs`; update
  `test/dashboard-render-team.test.mjs` (row count 21 -> 23, the settings-route key list).
- Modify `services/README.md`: one section (env, switches, contract, rollback).

## Task 1: switches `mcp_writes` and `mcp_sends`

**Files:** `lib/team.mjs`, `lib/dashboard/render-team.mjs`, `lib/dashboard/routes.mjs`, `test/team.test.mjs` (new test),
`test/dashboard-render-team.test.mjs`.

- [ ] Step 1: failing test in `test/team.test.mjs`:

```js
test('the Claude app switches ship off, are switches, and Stop everything turns them off', () => {
  const { s, team } = teamHarness();
  const owner = team.ensureOwner({ phone: '0500000010', name: 'Owner' });
  for (const k of ['mcp_writes', 'mcp_sends']) {
    assert.equal(SETTINGS_DEFAULTS[k], '0');
    assert.ok(SWITCH_KEYS.includes(k));
    assert.ok(STOP_ALL_KEYS.includes(k));
    assert.equal(team.isOn(k), false);
    team.setSetting(k, '1', { by: owner.user_id });
  }
  assert.deepEqual(team.stopAll({ by: owner.user_id }).filter((k) => k.startsWith('mcp_')).sort(), ['mcp_sends', 'mcp_writes']);
  assert.equal(team.isOn('mcp_writes'), false);
  assert.equal(team.isOn('mcp_sends'), false);
  s.close();
});
```

- [ ] Step 2: run `node --test services/api/test/team.test.mjs` -> FAIL (default undefined).
- [ ] Step 3: in `SETTINGS_DEFAULTS` add `mcp_writes: '0', mcp_sends: '0'`; in `SETTINGS_ALLOWED` add `mcp_writes: SWITCH,
  mcp_sends: SWITCH`; append `'mcp_writes', 'mcp_sends'` to `STOP_ALL_KEYS`. Add to render-team `STOP_ALL_LABELS`:
  `mcp_writes: 'Claude app: changes to leads', mcp_sends: 'Claude app: WhatsApp messages to clients'`, and two `SWITCH_ROWS` at
  the end of the "Back office" group's neighbours, group `'Claude app'` (small switches, not big):

```js
  {
    group: 'Claude app', key: 'mcp_writes', title: 'Claude app: changes',
    on: 'Claude in your Claude app may change leads: stage, notes, tasks, handler, viewings.',
    off: 'Claude in your Claude app can read Bona but changes nothing.',
    more: {
      on: 'Claude in your own Claude app (the Bona connector) may move a lead’s stage, add a note, a follow-up task or a viewing task, and hand an inbox chat to someone on the team. The Claude app asks you before each change, and each one is logged under your name as done by Claude. It never deletes anything. Stop everything turns this off.',
      off: 'Claude in your Claude app can still read Bona’s leads, chats, calls and numbers, but every change it tries is refused.',
    },
  },
  {
    group: 'Claude app', key: 'mcp_sends', title: 'Claude app: WhatsApp messages',
    on: 'Claude may send a WhatsApp reply to a Bona inbox client, 20 a day at most.',
    off: 'Claude in your Claude app sends no WhatsApp message.',
    more: {
      on: 'Claude may send a reply to a client already in the Bona inbox, from Bona’s number, exactly like a reply from the dashboard: never to a new number, a colleague or the never list, and only while Changes above, Sending and Replies from the dashboard are on. At most 20 a day (Riyadh time). The Claude app shows you the exact text and asks before each one. Stop everything turns this off.',
      off: 'Claude in your Claude app sends no WhatsApp message to anyone.',
    },
  },
```

  In routes.mjs: `export const MCP_SWITCHES = ['mcp_writes', 'mcp_sends'];` (with a doc comment), add `...MCP_SWITCHES` to
  `SWITCHES` and to the `switches:` prop (`[...GO_LIVE_SWITCHES, ...PC_SWITCHES, ...MCP_SWITCHES]`).
- [ ] Step 4: update `dashboard-render-team.test.mjs`: the key list gets `...MCP_SWITCHES`, the row count 21 -> 23; add an
  assertion that both MCP rows are small (not in `BIG_SWITCHES`). Run team + render-team + dashboard-routes tests -> PASS.
- [ ] Step 5: commit `feat(bona-api): Claude app switches mcp_writes and mcp_sends (off, Team page, Stop everything)`.

## Task 2: migration v14: `ai_*` views and `mcp_action_log`

**Files:** `lib/db.mjs`, `test/ai-views.test.mjs` (new), `test/db.test.mjs` unchanged (it reads SCHEMA_VERSION).

- [ ] Step 1: failing tests in `test/ai-views.test.mjs` (temp DB file under `os.tmpdir()`, removed after):
  1. the `ai_%` views are exactly: ai_leads, ai_touchpoints, ai_stage_history, ai_tasks, ai_viewings, ai_wa_messages, ai_calls,
     ai_ad_spend, ai_events_daily, ai_reach, ai_switches, ai_owner_notes, ai_team, ai_mcp_actions; and `SCHEMA_VERSION === 14`.
  2. BANNED column names in no `ai_` view (PRAGMA table_info): patterns `^id_number`, `deed_number`, `password`, `token`,
     `secret`, `^otp`, `passkey`, `webauthn`, `p256dh`, `^auth$`, `endpoint`, `^ip$`, `^ua$`, `user_agent`, `^fbp$`, `^fbc$`,
     `click_id`, `gclid`, `^ttp$`, `^scid$`, `dana_chat_id`, `audio_file`, `audio_sha256`, `^meta$`, `first_touch`, `last_touch`,
     `session_id`, `anon_id`, `^jid$`, `wa_jid`, `wa_lid`, `event_id`.
  3. no view's SQL reads an auth table: `/\b(FROM|JOIN)\s+(auth_\w+|passkeys|push_subscriptions|signin_\w+|linked_identities|oauth_states|known_devices|qr_logins|sessions)\b/i`.
  4. values never leak: a lead with `click_ids`, `first_touch` holding a gclid marker, `dana_chat_id` marker; a touchpoint whose
     `meta.ad_meta.ctwa_clid` holds a marker, one with broken JSON; a session row with ip/ua markers; an event with ip/ua; then
     `JSON.stringify` of every row of every ai_ view holds none of the markers, and every view answers `SELECT *` (no raise).
  5. `ai_leads.waiting` and `wait_since` agree with `db.waitingLeads()` (stage NULL, new, won, lost, replied; first_inbound_ts
     NULL falls back to created).
  6. `ai_calls` leaves out a call listed in `calls_deleted` and strips the query from `page`.
  7. `ai_viewings`: a hold (booked, no task) reads `status = 'hold'`, `active = 0`; a booking with its task `active = 1`; a viewing
     task without a booking is listed once as kind `task` with `details.listing_id`; the booked viewing's task is not listed twice.
  8. `ai_switches` lists exactly `SWITCH_KEYS`, `is_on` from defaults and settings, a damaged value is off, `changed_by` kinds.
  9. `ai_events_daily` counts by Riyadh day (an event at 22:30 UTC is the next Riyadh day).
  10. a v13 file upgrades (migrate upTo 13, a lead, then openDb): views answer; `mcp_action_log.request_id` is unique.
- [ ] Step 2: run -> FAIL (no views).
- [ ] Step 3: add migration v14 in `MIGRATIONS` (SQL built once from a small `iso(col)` helper: `strftime('%Y-%m-%dT%H:%M:%SZ',
  col / 1000, 'unixepoch')`), JSON read as `CASE WHEN json_valid(x) THEN CASE WHEN json_type(x, '$.k') = 'text' THEN
  json_extract(x, '$.k') END END`; `ai_switches` from a VALUES list of the switch keys and their defaults (a test pins it to
  `SWITCH_KEYS`; a later switch needs a migration that recreates the view). Table:

```sql
CREATE TABLE IF NOT EXISTS mcp_action_log (
  id TEXT NOT NULL PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, action TEXT NOT NULL, actor TEXT NOT NULL, lead_id TEXT,
  ok INTEGER CHECK (ok IS NULL OR ok IN (0,1)), error TEXT, result_json TEXT, created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_action_log_day ON mcp_action_log(action, created);
```

- [ ] Step 4: run ai-views + db tests -> PASS.
- [ ] Step 5: commit `feat(bona-api): migration v14, ai_* read views and mcp_action_log`.

## Task 3: `POST /v1/mcp/action`

**Files:** `lib/mcp-action.mjs` (new), `test/mcp-action.test.mjs` (new).

Interface: `createMcpAction({ db, team, inbox, sender, backfill, audit, fanout, inventory, ownerTest, ownerPhone, keySha256,
limiter, authLimiter, now, log })` -> `{ owns(p), handle({ req, res, p, ip }), on }`.

Order: off (no valid 64-hex key) -> 404 `{error:'not_found'}`; per-IP limit; failed-key limit (peek); Bearer key: sha256(key)
vs the env digest with `timingSafeEqual` -> 401 `unauthorized`; POST only (405); `application/json`, at most 16 KB, a JSON object
with only `action`, `args`, `actor`, `request_id` (uuid v4) -> else 400 `bad_args` (not logged); then dedupe (log row by
request_id: pending -> 409 `in_progress`; < 24 h -> 200 replay `duplicate: true`; older -> 400 `bad_args`); then, logged:
`unknown_action`, actor `saleh` -> `not_allowed`, `mcp_writes` off -> `writes_off`, message.send with `mcp_sends` off ->
`sends_off`, args (strict: unknown keys refused, so a raw `phone`/`to`/`jid` is `bad_args`) -> `bad_args`, owner account not an
active owner -> `not_allowed`, unknown lead -> `not_found`, then the action.

Actions (each in one transaction with its log row; audit after commit, best-effort as the dashboard):
- `lead.stage {lead_id, stage}`: `db.setStage(..., { actor: 'claude:owner' })`, `fanout.enqueueStage` (dashboard's path), audit
  `stage`. Result `{lead_id, stage, stage_ts, history_id}`.
- `lead.note {lead_id, text<=2000}`: touchpoint `manual`/`note` with `meta {note, actor, actor_id}`, appended to `leads.notes`,
  audit `note`. Result `{lead_id, touchpoint_id}`.
- `lead.task {lead_id, title<=200, due_at?, assignee?}`: assignee -> `not_allowed`; `addTask(kind 'followup', source
  'claude:owner', reason 'Added from the Claude app', details {note: title}, dueTs)`, audit `lead_task`.
- `lead.assign {lead_id, agent}`: open inbox chat only; agent = active user by id or by sign-in email; `inbox.setHandler`, audit
  `handler`. Result `{lead_id, handler_user_id, handler_name}`.
- `viewing.book {lead_id, at, property_id?, notes?<=500}`: `at` future; property known to the inventory; `addTask(kind 'viewing')`
  + `details.listing_id`; audit `lead_task`. Result `{lead_id, task_id, status:'requested', due_ts, due_at, property_id,
  on_calendar:false}`.
- `message.send {lead_id, text<=1000}`: open inbox chat, phone jid, Sending + Replies on, cap 20 per Riyadh day; reserve a
  pending log row; refresh the chat; check again (chat open, both switches); `sender.reply({ sendId: 'mcp_' + sha256(request_id)
  .slice(0, 32), userId: owner, seenRev: inbox.revision(lead) })`; map: accepted -> 200 `{lead_id, send_id, status}`, uncertain
  -> 202 `send_uncertain`, replies_off/sending_disabled -> `sends_off`, rate_limited -> `send_cap`, stale/lid_only/excluded/
  not_in_inbox/inactive_user -> `not_allowed`, not_found -> `not_found`, bad_text -> `bad_args`, anything else -> 503
  `send_failed`; audit `reply_sent` when WhatsApp was reached.

- [ ] Step 1: write `test/mcp-action.test.mjs` (HTTP harness like `switches.test.mjs`, a fake Evolution fetch like
  `wa-send.test.mjs`, owner `966500000010`, client numbers `9665000000xx`, no real data): dark 404 (no key, short key, non-hex);
  401 (none, wrong, query token ignored) and nothing logged; 405; bad bodies (not JSON, wrong type, extra key, bad uuid, array
  args, raw `phone` arg) -> 400 not logged; writes_off by default; Stop everything -> writes_off; sends_off; unknown_action;
  saleh -> not_allowed; owner account inactive -> not_allowed; unknown lead -> not_found; each action's success with its rows and
  actor; each action's bad args; assignee -> not_allowed; assign outside the inbox -> not_allowed; assign by email; viewing in the
  past / unknown property -> bad_args; message.send success (outbox row kind staff, user = owner, message stored, log ok, audit
  reply_sent with via); never-list number -> not_allowed and no HTTP call; not in inbox -> not_allowed; lid only -> not_allowed;
  Replies off -> sends_off; cap: 20 ok rows today -> 429 send_cap, yesterday's (Riyadh) rows do not count; Evolution 400 ->
  503 send_failed; 500 -> 202 send_uncertain; dedupe replay (one history row, one send), older than 24 h -> bad_args.
- [ ] Step 2: run -> FAIL (module missing).
- [ ] Step 3: write `lib/mcp-action.mjs` as above.
- [ ] Step 4: run -> PASS.
- [ ] Step 5: commit `feat(bona-api): POST /v1/mcp/action for the Claude app connector (dark without its key)`.

## Task 4: wiring, config, docs

- [ ] Step 1: `config.mjs`: `mcpActionKeySha256: env.BONA_MCP_ACTION_KEY_SHA256 ?? null`; `redacted()`: `mcpAction:
  /^[0-9a-f]{64}$/i.test(String(cfg.mcpActionKeySha256 ?? ''))`.
- [ ] Step 2: `index.mjs`: build `createMcpAction` after `inquiriesRead` (limiter 60/min per IP, 10 failed keys/min); route it
  next to `pcSwitches`, before the OPTIONS preflight (machine route, no CORS). Test: `createApp` with the env answers the route
  (401 without the key) and without it 404 (in `test/mcp-action.test.mjs`).
- [ ] Step 3: `services/README.md` section: what, env var (the sha256 hex of the key, never the key), switches, cap, rollback.
- [ ] Step 4: full suite `node --test --test-concurrency=4 services/api/test/*.test.mjs` -> all pass; `gitleaks git --staged`
  (or a diff read) before each commit.
- [ ] Step 5: commit `docs(bona-api): Claude app connector endpoint and views`; push; `fpr create` (no hold); wait for CI.

## Deploy notes (not done by this lane)

- Env on hermes-vps (bona-api): `BONA_MCP_ACTION_KEY_SHA256=<sha256 hex of the bridge's key>`; the key itself lives only in the
  bridge's env and the vault. Without it the route is 404.
- The migration runs on start (openDb). Rollback: the v13 code opens a v14 file (migrate skips higher steps); the views and the
  table stay, unused. Switch OFF lines: Team page, or Stop everything.
- Bona main deploys itself after a merge (bona-auto-deploy.timer, PR #168): merge = live, dark until the env is set.
