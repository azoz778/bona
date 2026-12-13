# Team page v2 + tap-to-sign-in link + passkeys — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.
> **Owner rule for this plan (13 Dec 2026): no review per task or per part. One big Claude + Codex review at the end
> (Task F2).** Implementers still work test-first and keep the whole suite green.

**Goal:** A 4-tab Team page with toggle rows, a clean Desk list, a Retell warning only when Retell is used, a one-tap
sign-in link in the WhatsApp code message (with PC approval by number match), and passkeys (Face ID / fingerprint).

**Architecture:** Server-rendered pages in `services/api/lib/dashboard/` (no inline JS; CSP `script-src 'self'`), one
static script per surface (`app.js` signed in, new `login.js` signed out). Link sign-in extends the existing
`auth_challenges` row; passkeys get their own table, an in-memory challenge map, and a zero-dependency WebAuthn
verifier on `node:crypto`.

**Tech Stack:** Node 24 ESM, `node:sqlite`, `node:test`, `node:crypto`. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-13-team-v2-and-easy-sign-in-design.md` (read it first; section numbers below
refer to it).

---

## Ground rules for every task

- Worktree `~/bona-wt/team-v2`, branch `feat/team-v2-signin`. Never touch `~/bona`.
- Run tests from the repo root, always in the memory box:
  `run-capped node --test --test-concurrency=4 services/api/test/<file>.test.mjs` for one file, and before each commit
  of a part: `run-capped node --test --test-concurrency=4 services/api/test/*.test.mjs > ~/team-v2-suite.log 2>&1;
  tail -15 ~/team-v2-suite.log`. Never pipe a test run into `head`.
- Every HTML value goes through `esc()` (render.mjs). No inline `<script>`, no `on*=` attributes, no `javascript:` URLs.
- Never log or audit a token, code, nonce, challenge, phone number, public key or credential id.
- Keep every existing access rule (owner-only writes in `OWNER_WRITES`, `sameOrigin`, `hasMarker`, 401/403, audit,
  `updated_by`, who-lines). Every new owner-only write path goes into `OWNER_WRITES` or an equally strict check.
- Commit after each task with a message `feat(dashboard): …` / `test: …` ending with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Existing tests that assert old wording/markup are updated to the new wording in the same task; never delete an
  access/security assertion — move it to the new path.

## File map

| File | Change |
|---|---|
| `services/api/lib/dashboard/render-team.mjs` | tabs, switch rows, groups, confirm page, Retell gate unchanged in fn (gate is in routes) |
| `services/api/lib/dashboard/render.mjs` | STYLE: toggle, tab strip, phone menu; `loginPage` match number + link/approve pages; `overviewPage` passkey card; `integrationsPage` passkeys section |
| `services/api/lib/dashboard/render-tasks.mjs` | Desk rows: name + masked phone, Telegram only when on |
| `services/api/lib/lead-tasks.mjs` | `openTasks` LEFT JOIN leads for `name`, `phone_e164` |
| `services/api/lib/dashboard/routes.mjs` | tab routes, confirm route, return paths, `retellInUse`, link routes, wait route, passkey routes |
| `services/api/index.mjs` | three Ops labels |
| `services/api/lib/dashboard/auth.mjs` | link token, match number, `linkState`, `linkSignIn`, `linkApprove`, `collect`, `matchNumber` |
| `services/api/lib/db.mjs` | migrations 10 (link columns) and 11 (passkeys, users.webauthn_id) |
| `services/api/lib/team.mjs` | deactivate clears link/approval and passkeys |
| `services/api/lib/dashboard/webauthn.mjs` | NEW: CBOR, authData, COSE, verifyRegistration, verifyAssertion |
| `services/api/lib/dashboard/passkeys.mjs` | NEW: passkey store + in-memory WebAuthn challenges |
| `services/api/lib/dashboard/assets/login.js` | NEW: wait-poll + passkey sign-in |
| `services/api/lib/dashboard/assets/app.js` | passkey registration |
| `services/api/lib/dashboard/assets.mjs` | serve login.js |
| `services/api/test/…` | see each task |

---

# PART A — Team page v2, Desk, Retell warning, phone menu

### Task A1: `retellInUse` gates the Retell banner (spec §1.5)

**Files:** Modify `services/api/lib/dashboard/routes.mjs` (teamView ~l.973, inbox list ~l.1769). Test:
`services/api/test/dashboard-routes.test.mjs` (or a new `dashboard-retell-gate.test.mjs` using the same harness).

- [ ] **Step 1: failing tests** — with `fundsOut` set (set the funds marker the way existing banner tests do; search
  the tests for `fundsOut`/`dana_funds` to reuse the setup):
  1. `dana_brain='1'`, web chat on, `cfg.webChatBrain=true` → Team page and owner Inbox list contain no "Retell".
  2. `dana_brain='0'`, `dana_enabled='1'` → both show the Retell box.
  3. `dana_brain='0'`, `dana_enabled='0'`, no chat under test, web chat off → no box.
  4. `dana_brain='1'`, `web_chat_enabled='1'`, `cfg.webChatBrain=false` → box shows.
  5. brain-out banner still shows whatever `retellInUse` says.
- [ ] **Step 2: run, see them fail.**
- [ ] **Step 3: implement** inside `createDashboard` near `aiSpent`:

```js
  /**
   * Does any chat still go to the Retell agent (2026-12-13 spec §1.5)? WhatsApp: chats outside auto mode use it while
   * `dana_brain` is not '1' and the assistant answers someone (on, or a chat under test; lib/dana-wa.mjs useBrain).
   * Website: the chat runs on Retell while it is on and BONA_WEB_CHAT_BRAIN is not set. Fails open (true) on a read
   * error, so a real outage is never hidden.
   */
  function retellInUse() {
    try {
      const whatsapp = team.getSetting('dana_brain') !== '1'
        && (team.danaEnabled() === true || (inbox ? inbox.countDanaTests() : 0) > 0);
      const website = team.isOn('web_chat_enabled') === true && cfg.webChatBrain !== true;
      return whatsapp || website;
    } catch {
      return true;
    }
  }
```

  Team page: `fundsOut: retellInUse() ? fundsOutSince(team) : null,`. Inbox list: `fundsOut: owner && retellInUse() ?
  fundsOutSince(team) : null,`. Update the comment lines above both. `fundsBanner` itself does not change.
- [ ] **Step 4: tests pass; run the dashboard tests.**
- [ ] **Step 5: commit** `feat(dashboard): Retell warning only while a chat still uses Retell`.

### Task A2: plain Ops labels (spec §1.4)

**Files:** Modify `services/api/index.mjs` (opsCounts ~l.986, ~l.1012, ~l.1025). Tests: grep
`services/api/test` for `Latency p50`, `Lid-only chats`, `cached-token` and update them.

- [ ] Step 1: change the expected strings in the tests to:
  `'AI answer time, typical / slowest 1 in 10 (24 h)'`, `'Chats with no phone number to check'`,
  `'AI text reused (cheaper)'`. Run: they fail.
- [ ] Step 2: change the three keys in `opsCounts` to those strings. Run: pass.
- [ ] Step 3: commit `feat(dashboard): plain words in the Ops table`.

### Task A3: Desk rows show names, masked phone, Telegram only when on (spec §1.6)

**Files:** Modify `services/api/lib/lead-tasks.mjs:18-20`, `services/api/lib/dashboard/render-tasks.mjs`
(`taskQueue`), `services/api/lib/dashboard/routes.mjs` (~l.839-845 passes `telegramOn`), `render.mjs` ~l.1207 (pass
through). Tests: the existing render/overview tests that mention `taskQueue` or `Handoffs` (grep), plus
`lead-tasks` tests if present.

- [ ] Step 1: failing tests:
  - `openTasks(db)` rows carry `lead_name` and `lead_phone` (from `leads.name`, `leads.phone_e164`), null when the lead
    row is missing.
  - `taskQueue([{lead_id:'LEAD-1', lead_name:'Sara', lead_phone:'+966501234907', kind:'handoff', status:'open',
    due_ts:null, details:{}, telegram_status:'uncertain'}], {telegramOn:false})` contains `Sara`, `••4907`, a link
    to `/dashboard/leads/LEAD-1`, does NOT contain `LEAD-1</a>` text, `Telegram`, `Not scheduled`, or `· open`.
  - Same with `telegramOn:true` → contains `Telegram: not confirmed; check Telegram before resending`.
  - A viewing task with status `requested` shows `requested`; a task with `due_ts` shows the Riyadh time.
  - `lead_name` null → `No name`; `lead_phone` null → no `••` part. Names render inside `<bdi>` with `dir="auto"`.
- [ ] Step 2: implement.
  - SQL: `SELECT t.*, l.name AS lead_name, l.phone_e164 AS lead_phone FROM lead_tasks t LEFT JOIN leads l ON
    l.lead_id = t.lead_id WHERE t.status IN (...) ORDER BY ...` (keep the existing ORDER BY, prefix columns with `t.`).
    Check `decode` still works with the two extra columns.
  - Normal open state per kind: `handoff`/`followup` → `open`; `viewing` → none (always show its status).
  - `const last4 = (p) => { const d = String(p ?? '').replace(/\D/g, ''); return d.length >= 4 ? `••${d.slice(-4)}` : ''; };`
  - Row: `<a href="/dashboard/leads/${encodeURIComponent(id)}"><bdi dir="auto">${esc(name ?? 'No name')}</bdi>${phone ? ` ${esc(phone)}` : ''}</a> · ${kind}${status}${due}${noMatch}${telegram}`.
  - `taskQueue(tasks, { page, total, limit, telegramOn = false })`; routes passes `telegramOn: team.isOn('telegram_handoff') === true` into `overviewPage` → `taskQueue`.
- [ ] Step 3: tests pass. Commit `feat(dashboard): Desk hand-offs show names, not lead ids`.

### Task A4: Team tabs + return paths (spec §1.1)

**Files:** Modify `render-team.mjs` (`teamPage` gains `tab`), `routes.mjs` (routing ~l.2139, `teamBack`/`teamWrite`
~l.1199, saveSetting, saveLimit, stopAllPost, funds redirect stays), `render.mjs` STYLE (tab strip). Tests:
`dashboard-render-team.test.mjs`, `dashboard-routes.test.mjs`.

- [ ] Step 1: failing tests:
  - GET `/dashboard/team`, `/dashboard/team/switches` → 200, Switches content (a switch name such as `Website AI
    chat`), tab strip with 4 links (`/dashboard/team/people`, `/switches`, `/money`, `/stats`), `aria-current="page"`
    on Switches, the Stop everything link.
  - `/dashboard/team/people` → members table and "Add a person" and "Never a client"; no switch rows.
  - `/dashboard/team/money` → "AI spend limits" forms; `/dashboard/team/stats` → Ops table.
  - Each tab has the Stop everything link. Staff → 403 on all four; signed out → 302 login.
  - `/dashboard/team/nope` → 404 (same as any unknown dashboard page).
  - Warnings present → Switches tab link text contains a count badge (`<span class="c">2</span>` or similar) on every
    tab; the "Check these" box renders only on the Switches tab.
  - POST `/v1/admin/settings` (form) → 303 to `/dashboard/team/switches?ok=setting`; error →
    `/dashboard/team/switches?error=…`.
  - POST `/v1/admin/team`, `/v1/admin/team/<id>/deactivate`, `/never`, `/never/remove` → `/dashboard/team/people?…`.
  - POST `/v1/admin/limits` → `/dashboard/team/money?…`. POST `/v1/admin/stop-all` → `/dashboard/team/switches?ok=stopped`.
  - JSON answers unchanged.
- [ ] Step 2: implement.
  - `export const TEAM_TABS = [['people','People'],['switches','Switches'],['money','Money'],['stats','Stats']];`
  - `teamPage({ tab = 'switches', ... })`: body = funds banner + flash + Stop-everything paragraph + tab strip
    (`<nav class="tabs" aria-label="Team">` of `<a href="/dashboard/team/${k}">`) + only that tab's sections. Move
    existing sections unchanged in this task (rows change in A5): People = people table + add form + never list;
    Switches = Check these box + Sending, Replies, Reach, AI assistant, Website and back office, Go-live; Money =
    `limitsSection`; Stats = `opsPanel`. The page `<h1>` stays "Team".
  - Routes: `const TEAM_TAB_PATH = /^\/dashboard\/team(?:\/(people|switches|money|stats))?$/;` before the stop-all
    route; `teamView({ res, url, me, tab })`. Only compute what the tab needs when cheap; it is fine to compute all.
  - `teamBack(tab, query)` → `/dashboard/team/${tab}?${query}`; `teamWrite(ctx, fn, okKey, tab = 'people')`;
    `saveSetting` passes `'switches'`; limits and stop-all their `back` to money / switches.
  - CSS (append to STYLE): `.tabs{display:flex;gap:4px;margin:6px 0 18px;border-bottom:1px solid var(--bd);overflow-x:auto}`
    `.tabs a{padding:10px 14px;min-height:var(--tap);text-decoration:none;color:var(--t2);border-bottom:2px solid transparent;white-space:nowrap}`
    `.tabs a[aria-current="page"]{color:var(--t1);border-bottom-color:var(--gold, currentColor);font-weight:600}`
    (use the variables STYLE already defines; check their names).
- [ ] Step 3: tests pass; full dashboard tests pass. Commit `feat(dashboard): Team page in four tabs`.

### Task A5: one row per switch, groups, toggles (spec §1.2, §1.4)

**Files:** Modify `render-team.mjs`, `render.mjs` STYLE. Tests: `dashboard-render-team.test.mjs`.

- [ ] Step 1: failing tests:
  - Each of the 15 switches (`sending_enabled, inbox_replies, dana_enabled, reach_enabled, own_inbox, owner_as_client,
    calendar_booking, owner_notes, email_replies, owner_mail_copy, dana_brain, web_chat_enabled, ad_data_enabled,
    telegram_handoff, daily_summary`) renders exactly one `class="sw"` row with `role="switch"` and
    `aria-checked="true|false"` matching its state, and a `<details>` whose `<summary>` is `more`.
  - No `Saved: on.`/`Saved: off.` and no leading `On.`/`Off.` sentence anywhere on the Switches tab.
  - The who-line text (e.g. `Last changed by Sara`) is inside the switch's `<details>`, not in the row's line.
  - Group headings in order: `WhatsApp`, `Website and ads`, `Bona Reach`, `Back office`, `Email (not built yet)`.
  - Non-big toggle = `<form method="post" action="/v1/admin/settings">` with `_dash=1` and `{key: '0'|'1'}` — the same
    fields as today. Big toggle (`dana_enabled`, `sending_enabled`, `reach_enabled`, `web_chat_enabled`) = `<a
    role="switch" aria-checked=… href="/dashboard/team/confirm?key=<key>&amp;to=<0|1>">` and no form for that key on the
    Switches tab.
  - Special states: danaStopped → line contains `stopped by Stop everything`; danaTests=2 and off → `2 chats under
    test`; !danaConfigured → `not set up for WhatsApp yet`; reachPaused → `Paused by the system`; telegram on and not
    ready → line or more says `not set up on the server`.
  - `dana_brain` line on: `Every chat uses Bona’s AI service (OpenAI).`; off: `Some chats still use the old Retell agent.`
  - Every value escaped (reuse the existing hostile-name tests).
- [ ] Step 2: implement.
  - One table of switch definitions in render-team.mjs (merge GO_LIVE + CONTROLS + the four hand-written ones) — keep
    `CONTROLS` and `STOP_ALL_LABELS` exported names working (tests and routes import them):

```js
/** Every Team-page switch (2026-12-13 spec §1.2): its group, name, one line per state, the long text, big = confirm. */
export const SWITCH_ROWS = [
  { group: 'WhatsApp', key: 'sending_enabled', title: 'Sending', big: true,
    on: 'Bona’s WhatsApp may send codes, notes and replies.', off: 'Nothing is sent from Bona’s WhatsApp except your own code.',
    more: { on: 'On. The dashboard may send login codes to your team (and replies to clients) from Bona’s WhatsApp number.', off: 'Off. Nothing is sent from Bona’s WhatsApp number except your own login code.' } },
  { group: 'WhatsApp', key: 'dana_enabled', title: 'The AI assistant', big: true,
    on: 'Answers Bona inbox chats nobody has replied to for 24 h.', off: 'Answers nobody on WhatsApp.',
    more: { /* today's long dana texts (on / stopped / tests / off) — moved verbatim */ } },
  { group: 'WhatsApp', key: 'inbox_replies', title: 'Replies from the dashboard', on: 'The team can answer clients from the dashboard.', off: 'Nobody can message a client from the dashboard.', more: { /* today's texts */ } },
  // own_inbox, owner_as_client, calendar_booking, owner_notes, dana_brain — from GO_LIVE (one line each, long text = more)
  // web_chat_enabled (big), ad_data_enabled — group 'Website and ads', from CONTROLS
  // reach_enabled (big) — group 'Bona Reach', today's long text + the dry-run cost line in more
  // telegram_handoff, daily_summary — group 'Back office'
  // email_replies, owner_mail_copy — group 'Email (not built yet)'
];
```

  The implementer writes every one-line text (≤ ~70 chars, plain words, present tense, says what happens now) and
  moves today's long texts verbatim into `more`. Special-state lines override the one line (dana: stopped / tests /
  not configured; reach: paused).
  - `switchRow(def, { isOn, line, more, who })` → 

```html
<div class="sw">
  <form method="post" action="/v1/admin/settings">  <!-- or <a ...> for big ones -->
    <input type="hidden" name="_dash" value="1"><input type="hidden" name="KEY" value="0|1">[reach_seen]
    <button type="submit" class="tgl" role="switch" aria-checked="true|false" aria-label="Turn off NAME"><span class="knb"></span></button>
  </form>
  <div class="swt"><b>NAME</b><span class="sub">LINE</span></div>
</div>
<details class="swm"><summary>more</summary><p class="sub">LONG TEXT WHO-LINE</p></details>
```

  - CSS: `.sw{display:flex;align-items:center;gap:12px;padding:12px 0 4px}` `.swt{display:flex;flex-direction:column;gap:2px;min-width:0}`
    `.tgl{flex:none;width:52px;height:30px;border-radius:99px;border:0;padding:3px;background:#5f6368;display:inline-flex;align-items:center;cursor:pointer}`
    `.tgl[aria-checked="true"]{background:#1e8e3e;justify-content:flex-end}` `.tgl .knb{width:24px;height:24px;border-radius:50%;background:#fff}`
    `.swm{margin:0 0 8px 64px}` `.swm summary{cursor:pointer;color:var(--t3);font-size:13px}`. Make sure the generic
    `button` gold style does not override `.tgl` (higher specificity: `button.tgl`). `a.tgl` gets the same look.
- [ ] Step 3: tests pass. Commit `feat(dashboard): switches as one-line toggle rows`.

### Task A6: confirm page for the four big switches (spec §1.3)

**Files:** Modify `render-team.mjs` (new `confirmSwitchPage`), `routes.mjs` (route `/dashboard/team/confirm`). Tests:
render + routes.

- [ ] Step 1: failing tests:
  - Owner GET `/dashboard/team/confirm?key=web_chat_enabled&to=0` (web chat on) → 200, `<h1>` `Turn off Website AI
    chat?`, the long "off" text, a form posting `/v1/admin/settings` with `_dash=1`, `web_chat_enabled=0`, button `Yes,
    turn it off`, and a Cancel link to `/dashboard/team/switches`.
  - `key=reach_enabled&to=1` → the form also carries `reach_seen` = `team.reachStamp()` drawn now.
  - `to` equal to the current state → page says `already on`/`already off`, no form, a Back link.
  - `key=own_inbox` (not big) or unknown key, or `to=2` → 400 message page. Staff → 403. Signed out → 302 login.
  - Posting the confirm form changes the switch and returns to `/dashboard/team/switches?ok=setting` (A4).
- [ ] Step 2: implement. `export const BIG_SWITCHES = Object.freeze(['dana_enabled','sending_enabled','reach_enabled','web_chat_enabled']);`
  `confirmSwitchPage({ me, def, to, isOn, reachSeen })` uses `layout({ title, active: '/dashboard/team', me, body })`.
  Route before the tab regex: `if (p === '/dashboard/team/confirm') return confirmView({ res, url, me });` (GET/HEAD
  only, owner only).
- [ ] Step 3: tests pass. Commit `feat(dashboard): ask before the four big switches`.

### Task A7: phone menu in two rows (spec §1.7)

**Files:** Modify `render.mjs` STYLE (`@media (max-width:860px)` block ~l.473-490). Test: a render test that the
STYLE contains the new rules (cheap guard); real check is the 390 px screenshot in F1.

- [ ] Step 1: change `layout()` to wrap the rail items (and their `.grp` headings) in `<nav class="railnav">…</nav>`;
  on desktop `.railnav{display:contents}` keeps today's look. In the 860 px block: `.rail{display:grid;
  grid-template-columns:auto 1fr auto;grid-template-areas:"brand . end" "nav nav nav";row-gap:6px}` and `.railnav{display:flex;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;grid-area:nav;gap:2px}`
  `.railnav::-webkit-scrollbar{display:none}` `.brandrow{grid-area:brand}` `.brandrow span:last-child{display:none}`
  `.railend{grid-area:end}` `.rail a.it{white-space:nowrap}`. Keep `.grp` hidden on phones. Check the desktop rail
  still groups (the `.grp` headings sit inside `.railnav`; with `display:contents` they keep their place).
- [ ] Step 2: add a test: `layout({me:{role:'owner',name:'A'},title:'T',body:''})` contains `class="railnav"` and every
  NAV href once. Run dashboard tests.
- [ ] Step 3: commit `feat(dashboard): phone menu fits in two rows`.

### Task A8: Part A suite + commit point

- [ ] Run the full suite (ground rules). All pass (the 8 known skips stay skips). Fix anything red in the files this
  part touched.

---

# PART B — tap-to-sign-in link (spec §2)

### Task B1: migration 10 — link columns

**Files:** Modify `services/api/lib/db.mjs` (append to `MIGRATIONS` after version 9). Test:
`services/api/test/db.test.mjs` or the migration test that exists (grep `version: 9`).

- [ ] Step 1: failing test: after `openDb(':memory:')`, `PRAGMA table_info(auth_challenges)` lists `link_hash`,
  `match_n`, `approved_at`; inserting two rows with the same non-null `link_hash` throws; two NULLs are fine.
- [ ] Step 2: add

```js
  {
    version: 10,
    sql: `
      ALTER TABLE auth_challenges ADD COLUMN link_hash TEXT;
      ALTER TABLE auth_challenges ADD COLUMN match_n INTEGER;
      ALTER TABLE auth_challenges ADD COLUMN approved_at INTEGER;
      CREATE UNIQUE INDEX IF NOT EXISTS auth_challenges_link ON auth_challenges(link_hash) WHERE link_hash IS NOT NULL;
    `,
  },
```

  (match the existing entries' exact shape — check whether entries use `sql` or a function.)
- [ ] Step 3: pass. Commit `feat(db): link sign-in columns on auth_challenges`.

### Task B2: auth.mjs — link token, match number, approve, collect

**Files:** Modify `services/api/lib/dashboard/auth.mjs`; `services/api/index.mjs` / wherever `createAuth` is called
(pass `linkBase`). Test: `services/api/test/dashboard-auth.test.mjs`.

- [ ] Step 1: failing tests (use the file's `harness()`; give `createAuth` `cfg.linkBase =
  'https://api.example.test/dashboard/login/link/'`):
  1. A member's code message equals `codeMessage(code, link)` = `Bona dashboard code: NNNNNN (valid 10 min)\nOr tap to
     sign in: https://api.example.test/dashboard/login/link/<43-char base64url>`; `isCodeMessage` is true for it and for
     the old one-line text, false for `hello`.
  2. The DB row holds `sha256(token)` in `link_hash`, never the token; a decoy row has `link_hash` NULL and a
     `match_n` in 10..99; a real row has `match_n` in 10..99.
  3. `auth.matchNumber(nonce)` → the row's `match_n` while live; null for a bad/unknown/expired/used nonce.
  4. `auth.linkState(token)` → `'live'` for a fresh real link; `'gone'` for unknown, used, expired, deactivated member.
  5. `auth.linkSignIn(token, { nonce, ua })` with the asking browser's nonce → `{ ok: true, token, expires, user }`;
     row `used=1`; the same code now answers `used` at `verify`; a second `linkSignIn` → `{ ok:false, error:'gone' }`.
     Audit `link_signin`.
  6. `linkSignIn` with another/no nonce → `{ ok:false, error:'other_browser', choices:[a,b,c] }`: three distinct
     2-digit numbers including `match_n`, no session, row unchanged.
  7. `auth.linkApprove(token, pick)` right pick → `{ ok:true }`, `approved_at` set, `used` still 0, audit
     `link_approve`; wrong pick → `{ ok:false, error:'mismatch' }` and row `used=1`; gone link → `'gone'`.
  8. `auth.collect(nonce, ua)`: before approve → `{ state:'waiting' }`; after approve → `{ state:'in', token, expires,
     user }` once, row used, audit `login` with `meta {via:'link'}`; a second call → `{ state:'expired' }`. Used row,
     past expiry, unknown nonce → `'expired'`. Decoy row (no user) → `'waiting'` until expiry, then `'expired'`.
  9. A code `verify` after `linkApprove` but before `collect` still works (one challenge; whoever finishes first wins;
     the other gets `used`/`expired`).
  10. Member deactivated after approve → `collect` gives `'expired'` and no session.
- [ ] Step 2: implement in `createAuth` (add `linkBase` from `cfg.linkBase`, required for real sends — when missing,
  send the old one-line message and store no link):

```js
const b64url = (buf) => buf.toString('base64url');
export const codeMessage = (code, link = null) =>
  link ? `Bona dashboard code: ${code} (valid 10 min)\nOr tap to sign in: ${link}` : `Bona dashboard code: ${code} (valid 10 min)`;
export const isCodeMessage = (text) => typeof text === 'string'
  && /^Bona dashboard code: \d{6} \(valid 10 min\)(?:\nOr tap to sign in: https:\/\/\S+\/dashboard\/login\/link\/[A-Za-z0-9_-]{43})?$/.test(text.trim());
const isLinkToken = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);
```

  In `requestCode`: `const linkToken = real && linkBase ? b64url(crypto.randomBytes(32)) : null;`
  `const matchN = random(10, 100);` (use the injected `random`), insert `link_hash = linkToken ? sha256(linkToken) :
  null`, `match_n = matchN`. Send `codeMessage(code, linkToken ? linkBase + linkToken : null)`.

```js
  const liveByLink = (token, t) => {
    if (!isLinkToken(token)) return null;
    const row = prep('SELECT * FROM auth_challenges WHERE link_hash = ?').get(sha256(token));
    if (!row || row.used || row.expires < t || !row.user_id) return null;
    const user = team.getUser(row.user_id);
    return user && user.active ? { row, user } : null;
  };
  function linkState(token) { return liveByLink(token, now()) ? 'live' : 'gone'; }
  function choicesFor(n) {
    const set = new Set([n]);
    while (set.size < 3) set.add(random(10, 100));
    const out = [...set];
    for (let k = out.length - 1; k > 0; k--) { const j = random(0, k + 1); [out[k], out[j]] = [out[j], out[k]]; }
    return out;
  }
  function startSession(user, ua, t, via) { /* createAuthSession + touchLogin + audit login {via} + log, as verify() */ }
  function linkSignIn(token, { nonce = null, ua = null } = {}) {
    const t = now();
    return db.transaction(() => {
      const live = liveByLink(token, t);
      if (!live) return { ok: false, error: 'gone' };
      if (!isHex32(nonce) || !hashEquals(sha256(nonce), live.row.nonce_hash)) {
        return { ok: false, error: 'other_browser', choices: choicesFor(live.row.match_n) };
      }
      prep('UPDATE auth_challenges SET used = 1 WHERE challenge_id = ?').run(live.row.challenge_id);
      audit?.record({ userId: live.user.user_id, action: 'link_signin' });
      return startSession(live.user, ua, t, 'link');
    });
  }
  function linkApprove(token, pick) {
    const t = now();
    return db.transaction(() => {
      const live = liveByLink(token, t);
      if (!live) return { ok: false, error: 'gone' };
      const n = Number.parseInt(String(pick ?? ''), 10);
      if (n !== live.row.match_n) {
        prep('UPDATE auth_challenges SET used = 1 WHERE challenge_id = ?').run(live.row.challenge_id);
        log({ level: 'warn', evt: 'dash.link_mismatch' });
        return { ok: false, error: 'mismatch' };
      }
      prep('UPDATE auth_challenges SET approved_at = ? WHERE challenge_id = ?').run(t, live.row.challenge_id);
      audit?.record({ userId: live.user.user_id, action: 'link_approve' });
      return { ok: true };
    });
  }
  function collect(nonce, ua = null) {
    if (!isHex32(nonce)) return { state: 'expired' };
    const t = now();
    return db.transaction(() => {
      const row = prep('SELECT * FROM auth_challenges WHERE nonce_hash = ?').get(sha256(nonce));
      if (!row || row.used || row.expires < t) return { state: 'expired' };
      if (!row.approved_at || !row.user_id) return { state: 'waiting' };
      const user = team.getUser(row.user_id);
      if (!user || !user.active) return { state: 'expired' };
      prep('UPDATE auth_challenges SET used = 1 WHERE challenge_id = ?').run(row.challenge_id);
      const s = startSession(user, ua, t, 'link');
      return { state: 'in', ...s };
    });
  }
  function matchNumber(nonce) {
    if (!isHex32(nonce)) return null;
    const row = prep('SELECT match_n, used, expires FROM auth_challenges WHERE nonce_hash = ?').get(sha256(nonce));
    return row && !row.used && row.expires >= now() && Number.isInteger(row.match_n) ? row.match_n : null;
  }
```

  Refactor `verify()` to use `startSession(user, ua, t, 'code')` (its audit row stays `login`; add `meta:{via:'code'}`
  only if `audit.record` accepts `meta` — check lib/audit.mjs). Return the new functions from `createAuth`.
  Where `createAuth` is built (grep `createAuth(` outside tests), pass `cfg.linkBase = `${cfg.publicApi}/dashboard/login/link/``.
- [ ] Step 3: tests pass + existing auth tests pass. Commit `feat(auth): tap-to-sign-in link with number-match approval`.

### Task B3: deactivate clears link state

**Files:** `services/api/lib/team.mjs` (`deactivateUser` ~l.292). Test: `team.test.mjs`.
- [ ] Failing test: a live real challenge with `link_hash` and `approved_at` set → after `deactivateUser` both are
  NULL (and the existing decoy conversion still happens). Implement: in the same transaction
  `UPDATE auth_challenges SET link_hash = NULL, approved_at = NULL WHERE user_id = ?` before the decoy conversion (read
  how the decoy conversion works; keep its order and comments). Commit.

### Task B4: link pages + routes + wait endpoint

**Files:** `routes.mjs` (dispatch ~l.2084-2105, new handlers next to `loginVerify`, new limiters), `render.mjs`
(`loginPage` code step + new `linkPage`, `approvePage`, `linkDonePage`, `linkGonePage`). Test:
`dashboard-routes.test.mjs` (login section) or new `dashboard-link-login.test.mjs` using the routes test harness.

- [ ] Step 1: failing tests:
  - GET `/dashboard/login/link/<valid>` → 200 page with a form POST to the same path with `_dash=1` and a `Sign in`
    button; nothing in the DB changes (row `used=0`, `approved_at` NULL). HEAD same. Unknown/used/expired token → 200
    `This link no longer works` page (same text for all). A token with bad characters or length → same page (not 404).
  - POST with the asking browser's `bona_dash_try` cookie → 303 to `/dashboard` (or the `bona_dash_next` return-to),
    `Set-Cookie` session + cleared try cookie.
  - POST without the try cookie → 200 approve page: text `Approve the sign-in waiting on your other screen?`, the
    line `If you did not just try to sign in on another screen, close this page.`, three buttons each a form POST to
    `/dashboard/login/link/<token>/approve` with `_dash=1` and `pick=<n>`; no session cookie set.
  - POST approve with the right pick → 200 `Done. Your other screen is signing in.`, no session cookie; wrong pick →
    200 `That number did not match. Nothing was approved.`
  - Foreign `Origin` on any POST → refused like `/dashboard/login/code` (303 to `/dashboard/login?error=forbidden`),
    nothing changes. Missing marker on POST → same refusal.
  - GET `/dashboard/login?step=code` with a live try cookie → page shows the match number in an element
    `<b class="match" id="match">NN</b>`, the text `Or tap the link we sent on WhatsApp, then pick this number.`, a
    `<script src="/dashboard/login.js" defer></script>`, a `data-wait="/dashboard/login/wait"` attribute on the
    container, and a no-JS form POST to `/dashboard/login/wait` with `_dash=1` and button `I approved it — continue`.
    Without a live nonce → no number, no wait form.
  - POST `/dashboard/login/wait` (header `X-Bona-Dash: 1`, JSON or form) with the try cookie: before approval → JSON
    `{state:'waiting'}` (JSON request) / 303 back to `/dashboard/login?step=code&error=not_yet` (form request); after
    approval → JSON `{state:'in', next:'/dashboard'}` + session `Set-Cookie` + cleared try cookie (form → 303 to next).
    Expired → `{state:'expired'}`.
  - Limiters: the 21st link GET/POST from one IP in 10 min → 429 page; the 401st wait → 429 JSON.
  - Signed-in browser opening a link GET → still shows the page (does not auto-redirect; a phone may approve for a PC).
- [ ] Step 2: implement.
  - Limiters: `link: createLimiter({ capacity: 20, perMs: 10 * 60_000, now })`, `wait: createLimiter({ capacity: 400,
    perMs: 10 * 60_000, now })`, keyed `dashlink:${ipBucket(ip)}` / `dashwait:${ipBucket(ip)}` (import `ipBucket` from
    auth.mjs).
  - Dispatch: `const LINK_PATH = /^\/dashboard\/login\/link\/([^/]{1,100})(\/approve)?$/;` — token validity is checked
    inside auth (bad shape = gone).
  - `loginView` passes `match: authenticator.matchNumber(authenticator.readTryCookie(req))` when `step === 'code'`.
  - Error key `not_yet` added to the login messages: `Not approved yet. Tap the link on your phone and pick the number.`
  - Pages use `layout({ chrome: false, ... })` like `loginPage`, inside `<div class="login">`.
- [ ] Step 3: tests pass. Commit `feat(dashboard): sign in by tapping the WhatsApp link`.

### Task B5: login.js (wait poll)

**Files:** Create `services/api/lib/dashboard/assets/login.js`; modify `assets.mjs` (`['/dashboard/login.js',
'login.js', JS]`). Test: `dashboard-assets.test.mjs` (served, `text/javascript`), plus a node:test that loads the file
text and checks it has no `eval`/`innerHTML`.

- [ ] Write:

```js
// Bona dashboard sign-in helper (2026-12-13 spec §2.4, §3.3). No inline JS anywhere: the CSP allows only this file.
(() => {
  'use strict';
  const box = document.querySelector('[data-wait]');
  if (box) {
    const url = box.getAttribute('data-wait');
    const until = Date.now() + 10 * 60_000;
    const tick = async () => {
      if (Date.now() > until) return;
      try {
        const r = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'X-Bona-Dash': '1', 'Content-Type': 'application/json' }, body: '{}' });
        if (r.ok) {
          const j = await r.json();
          if (j && j.state === 'in' && typeof j.next === 'string' && j.next.startsWith('/dashboard')) { location.assign(j.next); return; }
          if (j && j.state === 'expired') return;
        }
      } catch { /* try again */ }
      setTimeout(tick, 2000);
    };
    setTimeout(tick, 2000);
  }
  // Part C adds the passkey button handler below.
})();
```

- [ ] Commit `feat(dashboard): login.js waits for a phone approval`.

### Task B6: Part B suite

- [ ] Full suite green. Commit point.

---

# PART C — passkeys (spec §3)

### Task C1: webauthn.mjs core with generated vectors

**Files:** Create `services/api/lib/dashboard/webauthn.mjs`, `services/api/test/webauthn.test.mjs`.

- [ ] Step 1: failing tests (generate vectors in the test with `crypto.generateKeyPairSync('ec', { namedCurve:
  'P-256' })` and `('rsa', { modulusLength: 2048 })`; build clientDataJSON, authData, a CBOR attestationObject with a
  tiny test-only CBOR encoder inside the test file):
  - `decodeCbor` round-trips ints (incl. negative, 1/2/4/8-byte lengths), byte strings, text, arrays, maps, true/false/
    null; refuses indefinite lengths, depth > 8, lengths past the buffer, trailing bytes when `{ exact: true }`.
  - `parseAuthData(buf)` → `{ rpIdHash, flags:{up,uv,at,ed}, signCount, credId?, cosePublicKey? }`; refuses < 37 bytes,
    AT set but data short.
  - `coseToKey(map)` → `{ alg:-7|-257, key: KeyObject }`; refuses EC with crv≠1, missing x/y, x/y ≠ 32 bytes, RSA <
    2048 bits, unknown alg.
  - `verifyRegistration({ clientDataJSON, attestationObject, expectedChallenge, origin, rpId })` → `{ credId (b64url),
    publicKey (SPKI DER b64), alg, signCount }`; each refusal throws `WebAuthnError` with a code: `type`, `challenge`,
    `origin`, `cross_origin`, `rp`, `up`, `uv`, `no_credential`, `alg`, `cbor`.
  - `verifyAssertion({ clientDataJSON, authenticatorData, signature, userHandle, expectedChallenge, origin, rpId,
    publicKey, alg, storedCount, expectedUserHandle })` → `{ signCount }`; refusals: `type`, `challenge`, `origin`,
    `rp`, `up`, `uv`, `signature`, `user_handle`, `counter` (new ≤ stored when either is non-zero). Both zero passes.
  - ES256 signatures in DER verify; a raw (r||s) signature is refused.
- [ ] Step 2: implement (zero deps). Key pieces:

```js
import crypto from 'node:crypto';
export class WebAuthnError extends Error { constructor(code) { super(code); this.code = code; } }
const fail = (code) => { throw new WebAuthnError(code); };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();

export function decodeCbor(buf, { exact = false } = {}) {
  let i = 0;
  const need = (n) => { if (i + n > buf.length) fail('cbor'); };
  const len = (ai) => {
    if (ai < 24) return ai;
    if (ai === 24) { need(1); return buf[i++]; }
    if (ai === 25) { need(2); const v = buf.readUInt16BE(i); i += 2; return v; }
    if (ai === 26) { need(4); const v = buf.readUInt32BE(i); i += 4; return v; }
    if (ai === 27) { need(8); const v = buf.readBigUInt64BE(i); i += 8; if (v > BigInt(Number.MAX_SAFE_INTEGER)) fail('cbor'); return Number(v); }
    fail('cbor');
  };
  const item = (depth) => {
    if (depth > 8) fail('cbor');
    need(1);
    const b = buf[i++]; const mt = b >> 5; const ai = b & 31;
    switch (mt) {
      case 0: return len(ai);
      case 1: return -1 - len(ai);
      case 2: { const n = len(ai); need(n); const v = buf.subarray(i, i + n); i += n; return Buffer.from(v); }
      case 3: { const n = len(ai); need(n); const v = buf.toString('utf8', i, i + n); i += n; return v; }
      case 4: { const n = len(ai); const a = []; for (let k = 0; k < n; k++) a.push(item(depth + 1)); return a; }
      case 5: { const n = len(ai); const m = new Map(); for (let k = 0; k < n; k++) { const key = item(depth + 1); m.set(key, item(depth + 1)); } return m; }
      case 7: if (ai === 20) return false; if (ai === 21) return true; if (ai === 22) return null; fail('cbor');
      default: fail('cbor');
    }
  };
  const value = item(0);
  if (exact && i !== buf.length) fail('cbor');
  return { value, length: i };
}
```

  `parseAuthData`: rpIdHash = bytes 0..32, flags = byte 32 (UP 0x01, UV 0x04, AT 0x40, ED 0x80), signCount =
  readUInt32BE(33); if AT: aaguid 37..53, credIdLen = readUInt16BE(53), credId, then `decodeCbor(rest)` for the COSE
  key (its `length` tells where extensions start; if ED is not set, the COSE key must end the buffer).
  `coseToKey`: map keys are integers: 1 kty, 3 alg, -1 crv/n, -2 x/e, -3 y. EC2 → `crypto.createPublicKey({ key: {
  kty:'EC', crv:'P-256', x: b64url(x), y: b64url(y) }, format:'jwk' })`; RSA → `{ kty:'RSA', n, e }`, check
  `key.asymmetricKeyDetails.modulusLength >= 2048`. Store `key.export({ type:'spki', format:'der' })` base64.
  clientData check: `JSON.parse(buf.toString('utf8'))`; `type`; `challenge === expectedChallenge` (both base64url
  strings, compare with `crypto.timingSafeEqual` on equal-length buffers); `origin === origin`; `crossOrigin !== true`.
  Assertion signature: `crypto.verify(alg === -7 ? 'sha256' : 'sha256', Buffer.concat([authData, sha256(clientDataJSON)]),
  alg === -7 ? { key, dsaEncoding: 'der' } : { key, padding: crypto.constants.RSA_PKCS1_PADDING }, signature)`.
- [ ] Step 3: tests pass. Commit `feat(auth): WebAuthn verification on node:crypto`.

### Task C2: real vectors from Chrome's virtual authenticator

**Files:** Create `services/api/test/fixtures/webauthn-chrome.json`, a capture script kept OUT of the repo
(`~/team-v2-webauthn-capture/capture.mjs`), add tests to `webauthn.test.mjs`.

- [ ] Step 1: start Chrome: `~/.claude/scripts/chrome-debug.sh` (CDP :9222, Windows Chrome, throwaway profile).
- [ ] Step 2: serve a static page on `http://localhost:8799/` (a tiny `node:http` server in the capture dir; localhost
  is a secure context). The page has no logic; the capture script drives it over CDP: `WebAuthn.enable`,
  `WebAuthn.addVirtualAuthenticator({ options: { protocol:'ctap2', transport:'internal', hasResidentKey:true,
  hasUserVerification:true, isUserVerified:true } })`, then `Runtime.evaluate` of `navigator.credentials.create(...)`
  with rp `{ id:'localhost', name:'Bona' }`, ES256 then RS256 (`pubKeyCredParams:[{type:'public-key',alg:-257}]`),
  `residentKey:'required'`, `userVerification:'required'`, `attestation:'none'`, fixed known challenge bytes; then
  `navigator.credentials.get` with another known challenge. Return base64url of every ArrayBuffer.
  Use `node ~/.claude/scripts/browse.mjs` as a reference for connecting via `connectOverCDP`, or raw CDP over
  WebSocket (Node 24 has a global `WebSocket`).
- [ ] Step 3: save `{ rpId:'localhost', origin:'http://localhost:8799', es256:{ create:{…}, get:{…}, challenges:{…} },
  rs256:{…} }` as the fixture (it holds no secret: a throwaway virtual key). Tests: `verifyRegistration` then
  `verifyAssertion` pass on both; flipping one byte of the signature → `signature`; wrong origin → `origin`.
- [ ] Step 4: remove the virtual authenticator, stop the local server. Commit `test(auth): real Chrome WebAuthn vectors`.

### Task C3: migration 11 + passkey store

**Files:** `db.mjs` (version 11), create `services/api/lib/dashboard/passkeys.mjs`, `team.mjs` (deactivate),
tests `services/api/test/passkeys.test.mjs`, `team.test.mjs`.

- [ ] Migration:

```sql
CREATE TABLE IF NOT EXISTS passkeys (
  cred_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, public_key TEXT NOT NULL, alg INTEGER NOT NULL,
  sign_count INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, last_used INTEGER, label TEXT
);
CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys(user_id);
ALTER TABLE users ADD COLUMN webauthn_id TEXT;
```

- [ ] `createPasskeys({ db, team, now, random })` returns:
  - `webauthnId(userId)` → existing or new 16-byte base64url (stored on `users.webauthn_id`).
  - `newChallenge(kind, { userId = null })` → `{ nonce (hex32 for the cookie), challenge (b64url of 32 bytes) }`;
    Map keyed by `sha256(nonce)`, value `{ kind:'create'|'get', challenge, userId, expires: now+120_000 }`; at most 200
    live (drop the oldest); `takeChallenge(nonce, kind)` returns and deletes it if live and kind matches, else null.
  - `add({ userId, credId, publicKey, alg, signCount, label })` (refuse duplicate cred_id → `exists`; refuse 11th →
    `too_many`), `list(userId)`, `find(credId)`, `touch(credId, signCount)`, `remove(credId, { userId = null })`
    (userId given → only that user's), `removeAllFor(userId)`.
  - `labelFromUa(ua)` → `iPhone` | `iPad` | `Android phone` | `Windows PC` | `Mac` | `Device`.
- [ ] `team.deactivateUser`: `DELETE FROM passkeys WHERE user_id = ?` in its transaction (guard with a table-exists
  check only if older test DBs lack the table — migrations run in `openDb`, so it exists).
- [ ] Tests for every function + deactivate. Commit `feat(auth): passkey store`.

### Task C4: passkey routes

**Files:** `routes.mjs`; the routes test harness. Test: new `services/api/test/dashboard-passkeys.test.mjs`.

- [ ] Signed-in (any member; marker + same origin; JSON):
  - `POST /v1/admin/passkeys/options` → creation options JSON (spec §3.2) + `Set-Cookie bona_dash_pk=<nonce>;
    HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=120` (Path=/ because the verify goes to `/v1/admin/…` and the
    login to `/dashboard/login/…`).
  - `POST /v1/admin/passkeys` body `{ clientDataJSON, attestationObject, transports? }` (base64url strings, each ≤
    16 KB) → `verifyRegistration` with the taken challenge, `origin = cfg.publicApi`, `rpId = new
    URL(cfg.publicApi).hostname` → `add` → audit `passkey_add` → `{ ok:true }`. Any failure → 400 `{ error:'passkey_failed' }`.
  - `POST /v1/admin/passkeys/<cred_id>/remove` (form or JSON) → owner may remove anyone's; staff only their own;
    audit `passkey_remove`; form → 303 back (owner from People → `/dashboard/team/people?ok=passkey_removed`; from
    Setup → `/dashboard/integrations?ok=passkey_removed`, chosen by a `from=people|setup` field validated to those two).
- [ ] Signed out (same origin + marker header; limiter 20/10 min per IP bucket):
  - `POST /dashboard/login/passkey/options` → request options JSON + `bona_dash_pk` cookie.
  - `POST /dashboard/login/passkey/verify` body `{ credId, clientDataJSON, authenticatorData, signature, userHandle }`
    → find credential → user active → `verifyAssertion` (storedCount, expectedUserHandle = user's webauthn_id) →
    `touch` → session via the same path as the code login (30 days, `touchLogin`, audit `login {via:'passkey'}`) →
    `{ ok:true, next }` + session cookie (next from `bona_dash_next` cookie or `/dashboard`). Counter refusal logs
    `dash.passkey_counter`. Every failure → 400 `{ error:'passkey_failed' }`.
  - Add a method to `createAuth`: `sessionFor(userId, ua, via)` that does exactly what `startSession` does, so routes
    never create sessions by hand.
- [ ] Tests: drive the whole flow with generated keys (the C1 test helpers — move them to
  `services/api/test/helpers/webauthn-fake.mjs`), using `origin = https://api.example.test` / rpId
  `api.example.test` in the harness cfg. Cover: happy path register + sign in; wrong origin; replayed challenge;
  challenge of the other kind; deactivated user; staff removing someone else's (403); owner removing anyone's;
  foreign Origin (403/refused); missing marker; limiter 429; counter going back.
- [ ] Commit `feat(auth): passkey sign-in and registration routes`.

### Task C5: passkey UI (Desk card, Setup section, People list, login button)

**Files:** `render.mjs` (`overviewPage`, `integrationsPage`, `loginPage`), `render-team.mjs` (People: passkeys under
each member), `assets/app.js`, `assets/login.js`, `routes.mjs` (pass `passkeys` lists, `pkOffer`). Tests: render tests.

- [ ] Desk: when `me` has 0 passkeys and no `bona_pk_later` cookie → card `<div class="card" id="pk-offer"
  data-pk-register="/v1/admin/passkeys/options">Use Face ID or fingerprint next time? <button type="button"
  data-pk-add>Yes, set it up</button> <form method="post" action="/dashboard/pk-later">…<button>Not now</button></form></div>`.
  `POST /dashboard/pk-later` (signed in, same origin, marker) sets `bona_pk_later=1; Path=/dashboard; Max-Age=2592000;
  HttpOnly; Secure; SameSite=Lax` and 303s to `/dashboard`.
- [ ] Setup page section "Face ID and fingerprint": the member's own passkeys (label, added, last used — Riyadh
  time), `Remove` forms (`from=setup`), and the `data-pk-add` button.
- [ ] People tab: under each member row, a sub-row listing their passkeys with `Remove` (`from=people`) or `No Face ID
  yet`.
- [ ] Login page (request and code steps): `<button type="button" id="pk-signin" hidden>Sign in with Face ID or
  fingerprint</button>` + `<script src="/dashboard/login.js" defer></script>`.
- [ ] app.js: on `[data-pk-add]` click → POST options (`X-Bona-Dash: 1`) → decode base64url fields to ArrayBuffers →
  `navigator.credentials.create({ publicKey })` → encode `clientDataJSON`, `attestationObject` → POST
  `/v1/admin/passkeys` → reload with `?ok=passkey_added` on success; show a short text on failure. Hide the button when
  `!window.PublicKeyCredential`.
- [ ] login.js: unhide `#pk-signin` when `window.PublicKeyCredential`; on click → POST options → `navigator.credentials.get`
  → POST verify with `credId` (`rawId` b64url), `clientDataJSON`, `authenticatorData`, `signature`, `userHandle` →
  on `{ok:true,next}` `location.assign(next)` (only if it starts with `/dashboard`); else show `That did not work. Use
  the WhatsApp code.`
- [ ] Flash texts: `passkey_added: 'Face ID is set up on this device.'`, `passkey_removed: 'Removed.'` (Team and Setup).
- [ ] Tests: render tests for each surface (escaping, owner vs staff, no inline script, `hidden` button present).
- [ ] Full suite green. Commit `feat(dashboard): Face ID / fingerprint sign-in`.

---

# FINAL

### Task F1: local look + end-to-end check

- [ ] Run bona-api locally against a copy-free temp DB (see how the route tests build the app, or `node
  services/api/index.mjs` with `BONA_DATA` pointing at an empty dir under `~/team-v2-run/` and no secrets) if
  practical; otherwise rely on tests. Screenshot the Team tabs and login pages at 390 px through Chrome :9222
  (`node ~/.claude/scripts/browse.mjs <url> out.png`), store shots in `~/bona-controls-2026-12-11/shots/v2/` (0700).
- [ ] With Chrome's virtual authenticator, register and sign in with a passkey on the local run (origin
  `http://localhost:<port>` — set `BONA_PUBLIC_API` to that origin for the run).

### Task F2: one big review (owner rule 13 Dec)

- [ ] Claude review: an Opus subagent reviews `git diff origin/main...HEAD` for correctness and security (focus:
  sign-in, enumeration, CSRF/origin, session creation, WebAuthn checks, escaping, access rules). Bar: HIGH or realistic
  MEDIUM blocks; LOW-only = SHIP.
- [ ] Codex review: `codex exec --skip-git-repo-check -s read-only "<prompt incl. 'LOW-only = SHIP'>" < /dev/null >
  ~/team-v2-codex-r1.log 2>&1; echo "CODEX-EXIT $?" >> ~/team-v2-codex-r1.log` from the worktree.
- [ ] Fix rounds fix only the found HIGH/MEDIUMs; re-run only the reviewer(s) that found them.

### Task F3: ship

- [ ] `git push -u origin feat/team-v2-signin`; `fpr create -t "Team page in 4 tabs, one-tap sign-in link, Face ID"
  -F body.md`; when CI is green: `fpr verdict N claude SHIP <full sha> -F claude.md` and `fpr verdict N codex SHIP
  <full sha> -F codex.md` (re-post if they turn "old"). It merges itself.
- [ ] Deploy: on the VPS `git ls-remote origin refs/heads/main` shows the merge sha; then `ssh hermes-vps bash
  /opt/bona/services/deploy/vps/deploy.sh > ~/team-v2-deploy.log 2>&1` (log to a file on the PC; never `| head`);
  grep the log for the test summary, snapshot name, health.
- [ ] Live check (signed out: tabs 302, login page has login.js, link GET page for a bogus token says "no longer
  works"). The owner signs in by link and sets up Face ID on the phone.
- [ ] Update PROGRESS.md, memory, MEMORY.md line, shared handoff.
