# Bona controls, Phase 1 (dashboard switches inside bona-api) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every bona-api feature that runs without a person gets an owner switch on the Team page, plus "Stop everything", AI spend limits the owner can lower, honest "who turned it off" labels and "on but does nothing" warnings; the old public `/dashboard/` page is deleted.

**Architecture:** Switches are rows in the existing `settings` table (`lib/team.mjs`), posted one per form to `/v1/admin/settings` (owner only) and read by each module with `team.isOn(key)` at the moment it acts (fail closed: only an exact `'1'` is on). New switches live in a new list `CONTROL_SWITCHES` (routes.mjs) and a new Team-page section, so the go-live list and its tests stay as they are. Spend limits are two new numeric settings capped by the env ceiling and read on every brain check.

**Tech Stack:** Node 24 ESM, zero npm deps, `node:sqlite` via `lib/db.mjs`, `node:test` + `node:assert/strict`. Site: Astro (Part E only).

**Spec:** `docs/superpowers/specs/2026-12-11-bona-controls-design.md`. Audit: `~/bona-controls-2026-12-11/audit/audit-code.md`.

---

## Ground rules (read once)

- Work in a worktree off `origin/main` (PR 138 is merged there, `11fcb7b`), never in `~/bona` (another session owns it):
  `cd ~/bona && git fetch origin && git worktree add -b feat/controls-a ~/bona-wt/controls-a origin/main`
  (one branch + worktree per Part: `feat/controls-a` … `feat/controls-e`; Part B starts from main after A merged, etc.).
- Run tests from `services/`: `cd services && node --test api/test/<file>.test.mjs`. Full API suite: `cd services && npm test`
  (about 2,800 tests; keep it green before every PR). Site tests (Part E): repo root `npm test` and `npm run build`.
- Memory rule on this PC: run the full suites with `run-capped` (`run-capped npm test`).
- One PR per Part with `fpr` (repo is on the Forgejo server): `git push -u origin feat/controls-a`, `fpr create -t "…" -F body.md`.
  It merges by itself on green CI + `Claude review: SHIP <full sha>` (`fpr verdict N claude SHIP <sha> -F report.md`).
  **Part D also needs a Codex verdict** (money). PR bodies end with the Claude Code attribution line.
- Deploy after each merge: `ssh hermes-vps 'cd ~/bona && services/deploy/vps/deploy.sh'` (records the rollback commit;
  check `git ls-remote` shows the merge on the GitHub copy first). Then do the Part's live check.
- Comments in this codebase explain *why* in full sentences; keep that style. Owner-facing text: short, plain English.

## File map

| File | Parts | Responsibility |
|---|---|---|
| `services/api/lib/team.mjs` | A, B, C, D | setting keys, defaults, allowed values, accessors, `changedBy`, `stopAll`, `STOP_ALL_KEYS` |
| `services/api/lib/dashboard/routes.mjs` | A, B, C, D | `CONTROL_SWITCHES`, Team view data, `/v1/admin/stop-all`, `/v1/admin/limits`, the stop-all confirm page route |
| `services/api/lib/dashboard/render-team.mjs` | A, B, C, D | `CONTROLS` section, who-lines, warnings, Stop-everything button + confirm page, spend-limit form |
| `services/api/lib/dashboard/render.mjs` | C, D | `MESSAGES` (error flashes) |
| `services/api/index.mjs` | A, D | website chat gate, wiring of the fan-out / Telegram switches, web share uses the effective stops |
| `services/api/lib/fanout.mjs` | A | `enabled` dependency, rows `skipped: switched_off` |
| `services/api/lib/telegram-handoff.mjs` | A | `switchOn` dependency |
| `services/api/lib/daily-summary.mjs` | A | `summaryOn` also needs `daily_summary` |
| `services/api/lib/spend-limits.mjs` (new) | D | `effectiveStops({ cfg, team })` |
| `services/api/lib/brain.mjs` | D | `usd.dayStop` / `usd.monthStop` become getters over `effectiveStops` |
| `src/pages/dashboard/`, `src/components/dashboard/`, `src/lib/dashboard/`, `src/data/privacy.json` | E | delete the static page, fix the privacy text |

---

## Part A — four new switches (PR "Dashboard: switches for the website chat, ad data, Telegram hand-off and daily summary")

### Task A1: the four setting keys and their accessors

**Files:** Modify `services/api/lib/team.mjs` (SETTINGS_DEFAULTS ~line 44, SETTINGS_ALLOWED ~line 76, `createTeam` accessors ~line 441 and its return); Test `services/api/test/team.test.mjs` (`NEW_SWITCHES` ~line 470).

- [ ] **Step 1: failing test** — in `team.test.mjs`, add to the `NEW_SWITCHES` object (after `reach_enabled`):

```js
  // Bona controls (2026-12-11): each ships in the state its feature ran in on 11 Dec.
  web_chat_enabled: ['1', 'webChatEnabled'],
  ad_data_enabled: ['1', 'adDataEnabled'],
  telegram_handoff: ['0', 'telegramHandoffEnabled'],
  daily_summary: ['1', 'dailySummaryEnabled'],
```

- [ ] **Step 2: run, expect FAIL** — `cd services && node --test api/test/team.test.mjs` → fails on `web_chat_enabled default` (undefined).

- [ ] **Step 3: implement** — in `team.mjs`:

```js
// SETTINGS_DEFAULTS: after `reach_enabled: '0',`
  web_chat_enabled: '1', ad_data_enabled: '1', telegram_handoff: '0', daily_summary: '1',
// SETTINGS_ALLOWED: after `reach_enabled: SWITCH,`
  web_chat_enabled: SWITCH, ad_data_enabled: SWITCH, telegram_handoff: SWITCH, daily_summary: SWITCH,
```

In `createTeam`, after `const reachEnabled = …`:

```js
  /**
   * The Bona controls (2026-12-11 design §3): the website AI chat (index.mjs chat routes), lead data to ad platforms
   * (lib/fanout.mjs), the Telegram hand-off (lib/telegram-handoff.mjs) and the 08:00 summary (lib/daily-summary.mjs).
   * Each module reads its switch when it acts, so the Team page's change applies at once.
   */
  const webChatEnabled = () => isOn('web_chat_enabled');
  const adDataEnabled = () => isOn('ad_data_enabled');
  const telegramHandoffEnabled = () => isOn('telegram_handoff');
  const dailySummaryEnabled = () => isOn('daily_summary');
```

Add `webChatEnabled, adDataEnabled, telegramHandoffEnabled, dailySummaryEnabled,` to the returned object (next to `reachEnabled`).

- [ ] **Step 4: run, expect PASS** — same command; also the test "every setting key has an allowed list or pattern" passes.
- [ ] **Step 5: commit** — `git add -A services/api && git commit -m "team: four Bona control switches (web chat, ad data, Telegram, summary)"`

### Task A2: the "Website and back office" section on the Team page

**Files:** Modify `services/api/lib/dashboard/routes.mjs` (after `GO_LIVE_SWITCHES` ~line 97; `SWITCHES` ~line 1264; `teamView` ~line 937); `services/api/lib/dashboard/render-team.mjs` (new `CONTROLS` after `GO_LIVE`; `teamPage`); Tests `services/api/test/dashboard-render-team.test.mjs`, `services/api/test/dashboard-routes.test.mjs`.

- [ ] **Step 1: failing render test** — append to `dashboard-render-team.test.mjs`:

```js
test('the Website and back office switches: each shows its state and offers the opposite', () => {
  const all = { web_chat_enabled: true, ad_data_enabled: true, telegram_handoff: false, daily_summary: true };
  const html = teamPage({ me: OWNER, users: [OWNER], controls: all, telegramReady: false });
  assert.match(html, /<h2[^>]*>Website and back office<\/h2>/);
  assert.match(html, /name="web_chat_enabled" value="0"/);
  assert.match(html, /Turn the website chat off/);
  assert.match(html, /name="ad_data_enabled" value="0"/);
  assert.match(html, /name="telegram_handoff" value="1"/);
  assert.match(html, /not set up on the server yet/);
  assert.match(html, /name="daily_summary" value="0"/);
  const none = teamPage({ me: OWNER, users: [OWNER] });
  for (const key of Object.keys(all)) assert.match(none, new RegExp(`name="${key}" value="1"`), `${key}: missing = off`);
  assert.match(teamPage({ me: OWNER, users: [OWNER], controls: { web_chat_enabled: 'yes' } }), /name="web_chat_enabled" value="1"/, 'only a real true is on');
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER], telegramReady: true }), /not set up on the server yet/);
});
```

- [ ] **Step 2: failing routes test** — append to `dashboard-routes.test.mjs` (after the go-live tests ~line 1532):

```js
const CONTROL_SWITCHES = ['web_chat_enabled', 'ad_data_enabled', 'telegram_handoff', 'daily_summary'];

test('the Bona controls: owner-only, flipped and audited from the Team page', async () => {
  await withTeamRoutes(async ({ team, audit, owner, postForm, login, get }) => {
    const staff = await login('0500000001');
    for (const key of CONTROL_SWITCHES) {
      const before = team.getSetting(key);
      const res = await postForm('/v1/admin/settings', { _dash: '1', [key]: before === '1' ? '0' : '1' }, { cookie: staff });
      assert.equal(res.status, 403, key);
      assert.equal(team.getSetting(key), before, key);
    }
    const cookie = await login(OWNER_PHONE);
    for (const key of CONTROL_SWITCHES) {
      const want = team.getSetting(key) === '1' ? '0' : '1';
      const res = await postForm('/v1/admin/settings', { _dash: '1', [key]: want }, { cookie });
      assert.equal(res.headers.get('location'), '/dashboard/team?ok=setting', key);
      assert.equal(team.getSetting(key), want, key);
      const row = audit.recent(1)[0];
      assert.deepEqual([row.user_id, row.action, row.target, row.meta], [owner.user_id, 'setting', key, { value: want }], key);
    }
    const html = await (await get('/dashboard/team', { cookie })).text();
    assert.match(html, /<h2[^>]*>Website and back office<\/h2>/);
    for (const key of CONTROL_SWITCHES) {
      assert.match(html, new RegExp(`name="${key}" value="${team.getSetting(key) === '1' ? '0' : '1'}"`), key);
    }
  });
});
```

- [ ] **Step 3: run both, expect FAIL** — `cd services && node --test api/test/dashboard-render-team.test.mjs api/test/dashboard-routes.test.mjs`.

- [ ] **Step 4: implement routes.mjs** — after `GO_LIVE_SWITCHES`:

```js
/**
 * The Bona controls (2026-12-11 design §3): owner-only switches for features that run with nobody watching, each read
 * by its own module when it acts. They ship in the state each feature ran in on 11 Dec. Later phases add the PC jobs'.
 */
export const CONTROL_SWITCHES = ['web_chat_enabled', 'ad_data_enabled', 'telegram_handoff', 'daily_summary'];
```

`SWITCHES` becomes `['sending_enabled', 'inbox_replies', 'dana_enabled', 'reach_enabled', ...GO_LIVE_SWITCHES, ...CONTROL_SWITCHES]`.
In `teamView`, after the `switches:` line add:

```js
      // The Bona controls (2026-12-11), read fail-closed like the go-live switches.
      controls: Object.fromEntries(CONTROL_SWITCHES.map((k) => [k, team.isOn(k)])),
      // The Telegram hand-off needs its env too (lib/telegram-handoff.mjs); the page says when it is missing.
      telegramReady: cfg?.env?.BONA_TELEGRAM_HANDOFFS === '1',
```

- [ ] **Step 5: implement render-team.mjs** — after the `GO_LIVE` array:

```js
/**
 * The Bona controls (2026-12-11 design §3), shown under "Website and back office". Unlike the go-live rows these act
 * at once, so each row states the effect, not a saved value.
 */
export const CONTROLS = [
  {
    key: 'web_chat_enabled', title: 'Website AI chat',
    on: 'On. Visitors to the website can chat with the AI assistant, which answers from the published listings using Bona’s AI service (OpenAI).',
    off: 'Off. The website chat answers nobody: a visitor who opens it is asked to write on WhatsApp. No AI cost.',
    turnOn: 'Turn the website chat on', turnOff: 'Turn the website chat off',
  },
  {
    key: 'ad_data_enabled', title: 'Lead data to ad platforms',
    on: 'On. When a visitor who accepted ad cookies becomes a lead, the server tells Meta, Google Analytics and TikTok, as the privacy page says, so the ads learn what works.',
    off: 'Off. The server tells no ad platform about leads; what happens while it is off is not sent later. The tags in the website itself are not changed by this switch.',
    turnOn: 'Send lead data again', turnOff: 'Stop sending lead data',
  },
  {
    key: 'telegram_handoff', title: 'Telegram hand-off',
    on: 'On. Each new buyer hand-off also goes to the secretary’s Telegram, without the client’s name or number.',
    off: 'Off. Hand-offs reach you on WhatsApp only.',
    turnOn: 'Turn the Telegram hand-off on', turnOff: 'Turn the Telegram hand-off off',
  },
  {
    key: 'daily_summary', title: 'The 08:00 daily summary',
    on: 'On. Each morning at 08:00 a summary of new enquiries, viewings and chats waiting for a reply comes to your WhatsApp, while Notes is on.',
    off: 'Off. No morning summary; your other notes still come.',
    turnOn: 'Turn the summary on', turnOff: 'Turn the summary off',
  },
];
```

In `teamPage`, add `controls = {}, telegramReady = false,` to the parameters, and before `const body =`:

```js
  const ctl = controls && typeof controls === 'object' ? controls : {};
  const controlRows = CONTROLS.map(({ key, title, on, off, turnOn, turnOff }) => {
    const isOn = ctl[key] === true;
    const unset = key === 'telegram_handoff' && telegramReady !== true
      ? ' It is not set up on the server yet, so nothing is sent either way.' : '';
    return `<h3 style="margin-top:18px">${esc(title)}</h3>
<p class="sub">${esc((isOn ? on : off) + unset)}</p>
${post('/v1/admin/settings', isOn ? turnOff : turnOn, { [key]: isOn ? '0' : '1' })}`;
  }).join('\n');
```

In the `body` template, insert right before `<h2 style="margin-top:28px">Go-live switches</h2>`:

```html
<h2 style="margin-top:28px">Website and back office</h2>
<p class="sub">Each of these acts at once.</p>
${controlRows}

```

- [ ] **Step 6: run, expect PASS**, then the two whole files again.
- [ ] **Step 7: commit** — `git commit -am "dashboard: Website and back office switches on the Team page"`

### Task A3: the website chat obeys `web_chat_enabled`

**Files:** Modify `services/api/index.mjs` (`chatSession` ~line 1333, `chatMessage` ~line 1358); Test `services/api/test/http.test.mjs`.

- [ ] **Step 1: failing test** — append to `http.test.mjs` (check the message path in the route switch near `case '/v1/enquiry'`, ~line 1950; it is `/v1/chat/message` unless that switch says otherwise):

```js
test('the Website AI chat switch: off answers 503 ai_unavailable before anything else; on again opens chats', async () => {
  await withServer({}, async ({ call, app }) => {
    app.team.setSetting('web_chat_enabled', '0');
    const s = await call('/v1/chat/session', { method: 'POST', body: JSON.stringify({ locale: 'en' }) });
    assert.equal(s.status, 503);
    assert.deepEqual(await s.json(), { error: 'ai_unavailable' });
    // Before the session lookup: an unknown session is still "off", not "not found".
    const m = await call('/v1/chat/message', { method: 'POST', body: JSON.stringify({ sessionId: 'nope', text: 'hi' }) });
    assert.equal(m.status, 503);
    app.team.setSetting('web_chat_enabled', '1');
    const back = await call('/v1/chat/session', { method: 'POST', body: JSON.stringify({ locale: 'en' }) });
    assert.equal(back.status, 200);
  });
});
```

- [ ] **Step 2: run, expect FAIL** (`200 !== 503`): `cd services && node --test --test-name-pattern "Website AI chat switch" api/test/http.test.mjs`.
- [ ] **Step 3: implement** — in `index.mjs`, just above `async function chatSession`:

```js
  /**
   * The owner's Website AI chat switch (Team page, 2026-12-11). Off: no session, no turn and no AI call; the error is the
   * one every brain failure already uses, so the widget shows its offline card ("write to us on WhatsApp") and the
   * route hands the day's chat unit back (the catch below). Unreadable = off.
   */
  function webChatGate() {
    let on = false;
    try { on = team.isOn('web_chat_enabled') === true; } catch { on = false; }
    if (on) return;
    const err = new Error('the website chat is switched off');
    err.code = 'AI_UNAVAILABLE';
    throw err;
  }
```

Make `webChatGate();` the first line of `chatSession` and the first line of `chatMessage`.

- [ ] **Step 4: run, expect PASS**; then `node --test api/test/http.test.mjs` whole file.
- [ ] **Step 5: commit** — `git commit -am "chat: the website chat obeys the owner's switch"`

### Task A4: lead data to ad platforms obeys `ad_data_enabled`

**Files:** Modify `services/api/lib/fanout.mjs` (`createFanout` ~line 312, `drainOnce` ~line 354), `services/api/index.mjs` (~line 359); Test `services/api/test/fanout.test.mjs`.

- [ ] **Step 1: failing test** — append to `fanout.test.mjs`:

```js
test('the owner\'s ad-data switch: off marks due rows skipped (switched_off) and calls no platform', async () => {
  for (const enabled of [() => false, () => { throw new Error('db'); }, () => 'yes']) {
    const db = seeded();
    const { fetch, calls } = recorder();
    const fanout = createFanout({ db, cfg: CFG, fetch, now: () => NOW, enabled });
    assert.deepEqual(await fanout.drainOnce(), { sent: 0, skipped: 3, retried: 0, failed: 0 });
    assert.equal(calls.length, 0);
    assert.deepEqual(db.fanoutCounts(), { pending: 0, sent: 0, failed: 0, skipped: 3 });
    db.close();
  }
});
```

- [ ] **Step 2: run, expect FAIL** (rows are sent): `cd services && node --test api/test/fanout.test.mjs`.
- [ ] **Step 3: implement** — `createFanout({ db, cfg, log = () => {}, fetch: doFetch = globalThis.fetch, now = () => Date.now(), timeoutMs = 10_000, enabled = () => true } = {})`, and inside:

```js
  /** The owner's "Lead data to ad platforms" switch (Team page, 2026-12-11): only a real true sends. */
  const switchedOn = () => { try { return enabled() === true; } catch { return false; } };
```

In `drainOnce`, first statement inside `for (const row of db.dueFanout(t, { limit })) {`:

```js
        // Off: the row is closed, not kept: what happened while the owner had it off is never sent later.
        if (!switchedOn()) {
          db.markFanout(row.event_id, row.dest, { status: 'skipped', lastError: 'switched_off' });
          tally.skipped += 1;
          continue;
        }
```

In `index.mjs` change the fan-out line to:

```js
  // `team` is created a few lines below; the switch is read only when the worker drains (after start), never here.
  const fanout = options.fanout ?? createFanout({ db, cfg, log, enabled: () => team.isOn('ad_data_enabled') });
```

- [ ] **Step 4: run, expect PASS** (whole `fanout.test.mjs`).
- [ ] **Step 5: commit** — `git commit -am "fanout: lead data to ad platforms obeys the owner's switch"`

### Task A5: the Telegram hand-off obeys `telegram_handoff`

**Files:** Modify `services/api/lib/telegram-handoff.mjs` (`createTelegramHandoffs`), `services/api/index.mjs` (~line 432); Test `services/api/test/telegram-handoff.test.mjs`.

- [ ] **Step 1: failing test** — append:

```js
test('the owner\'s Telegram switch: off sends nothing and claims nothing',async()=>{
 for(const switchOn of [()=>false,()=>{throw new Error('db');}]){
  const {db}=fixture();try{
   let n=0;const h=createTelegramHandoffs({db,env,fetchImpl:async()=>{n++;return accepted();},switchOn});
   assert.deepEqual(await h.notifyLead(payload.leadId),{status:'skipped'});
   assert.equal(n,0);assert.equal(tasksForLead(db,payload.leadId)[0].telegram_status??null,null);
  }finally{db.close();}
 }
});
```

- [ ] **Step 2: run, expect FAIL**: `cd services && node --test api/test/telegram-handoff.test.mjs`.
  (If `telegram_status` of an untouched task is not `null` in this schema, assert it equals the value a fresh `fixture()` task has.)
- [ ] **Step 3: implement** — signature `createTelegramHandoffs({db,env={},publicApi,fetchImpl,isExcludedLead=()=>false,log=()=>{},switchOn=()=>true})`; first line inside `notifyLead`'s `try {`:

```js
   // The owner's Telegram hand-off switch (Team page, 2026-12-11): only a real true sends; unreadable = off.
   let on=false;try{on=switchOn()===true;}catch{on=false;}if(!on)return {status:'skipped'};
```

`index.mjs` line ~432: add `switchOn:()=>team.isOn('telegram_handoff')` to the `createTelegramHandoffs({…})` call.
- [ ] **Step 4: run, expect PASS.**
- [ ] **Step 5: commit** — `git commit -am "telegram: the hand-off obeys the owner's switch"`

### Task A6: the daily summary obeys `daily_summary`

**Files:** Modify `services/api/lib/daily-summary.mjs` (`summaryOn` ~line 88); Test `services/api/test/daily-summary.test.mjs`.

- [ ] **Step 1: failing test** — append (add `summaryOn` to the file's import from `../lib/daily-summary.mjs` if missing):

```js
test('the owner\'s summary switch turns the summary off on its own', () => {
  const base = { ownerAsClientEnabled: () => false, ownInboxEnabled: () => true };
  assert.equal(summaryOn({ ...base, isOn: (k) => k !== 'daily_summary' }), false);
  assert.equal(summaryOn({ ...base, isOn: () => true }), true);
  assert.equal(summaryOn({ ...base, isOn: () => { throw new Error('db'); } }), false);
  assert.equal(summaryOn({ ownerAsClientEnabled: () => false, ownInboxEnabled: () => false, isOn: () => true }), false, 'the old gate still applies');
});
```

- [ ] **Step 2: run, expect FAIL**: `cd services && node --test api/test/daily-summary.test.mjs`.
- [ ] **Step 3: implement**:

```js
/**
 * The same-release gate for every summary: the owner's test switch or the go-live switch, and (2026-12-11) the
 * owner's own "08:00 daily summary" switch. A team object without isOn (an older test fake) keeps the old gate.
 */
export function summaryOn(team) {
  try {
    const gate = team?.ownerAsClientEnabled?.() === true || team?.ownInboxEnabled?.() === true;
    if (!gate) return false;
    return typeof team.isOn === 'function' ? team.isOn('daily_summary') === true : true;
  } catch {
    return false;
  }
}
```

- [ ] **Step 4: run, expect PASS**; then `node --test api/test/owner-notes*.test.mjs api/test/daily-summary.test.mjs` (owner-notes also calls `summaryOn`).
- [ ] **Step 5: commit** — `git commit -am "summary: the 08:00 summary obeys the owner's switch"`

### Task A7: full suite, PR, deploy, live check

- [ ] `cd services && run-capped npm test` → all pass.
- [ ] Push, `fpr create -t "Dashboard: switches for the website chat, ad data, Telegram hand-off and daily summary" -F body.md`, Claude review (`/code-review` or an Opus reviewer on the diff), `fpr verdict N claude SHIP <sha> -F report.md`.
- [ ] After merge + deploy: on the live Team page, confirm the four rows show On/On/Off/On (the 11 Dec states). Flip "Website AI chat" off, open bona-real-estate.com chat, send "hi" → the offline card; flip it on → a normal answer. Leave all four as found.

---

## Part B — who changed it, warnings, honest text (PR "Team page: who turned a switch off, and warnings")

### Task B1: `team.changedBy(key)`

**Files:** Modify `services/api/lib/team.mjs`; Test `services/api/test/team.test.mjs`.

- [ ] **Step 1: failing test**:

```js
test('changedBy says who last wrote a switch: a person, the system, or Stop everything', () => {
  const { s, team } = teamHarness();
  const owner = team.ensureOwner({ phone: '0500000010', name: 'Abdulaziz' });
  assert.equal(team.changedBy('web_chat_enabled'), null, 'never written');
  team.setSetting('web_chat_enabled', '0', { by: owner.user_id });
  assert.deepEqual({ ...team.changedBy('web_chat_enabled'), at: 0 }, { by: 'person', name: 'Abdulaziz', at: 0 });
  team.setSetting('dana_enabled', '0', { by: 'system' });
  assert.equal(team.changedBy('dana_enabled').by, 'system');
  team.setSetting('reach_enabled', '0', { by: `stop-all:${owner.user_id}` });
  assert.deepEqual([team.changedBy('reach_enabled').by, team.changedBy('reach_enabled').name], ['stop-all', 'Abdulaziz']);
  team.setSetting('daily_summary', '0', { by: 'gone-user' });
  assert.deepEqual([team.changedBy('daily_summary').by, team.changedBy('daily_summary').name], ['person', null]);
  s.close();
});
```

(Use the phone format `teamHarness`'s other tests use if `0500000010` is refused.)
- [ ] **Step 2: run, expect FAIL** (`team.changedBy is not a function`).
- [ ] **Step 3: implement** in `createTeam` (check the users table's name column with `grep -n "CREATE TABLE IF NOT EXISTS users" services/api/lib/db.mjs`):

```js
  /**
   * Who last wrote a setting, for the Team page (2026-12-11): { by: 'person' | 'system' | 'stop-all', name, at } or
   * null when it was never written. 'system' is the Dana breaker (dana-wa.mjs) or the Reach pause (reach/send.mjs);
   * 'stop-all' is Stop everything (stopAll below). `name` is null for a user no longer in the table. Never throws.
   */
  const changedBy = (key) => {
    try {
      const row = prep('SELECT updated, updated_by FROM settings WHERE key = ?').get(key);
      const at = Number(row?.updated);
      if (!row || !Number.isSafeInteger(at) || at <= 0) return null;
      const raw = String(row.updated_by ?? '');
      const nameOf = (id) => prep('SELECT name FROM users WHERE user_id = ?').get(id)?.name ?? null;
      if (raw === 'system') return { by: 'system', name: null, at };
      if (raw.startsWith('stop-all:')) return { by: 'stop-all', name: nameOf(raw.slice('stop-all:'.length)), at };
      return { by: 'person', name: nameOf(raw), at };
    } catch { return null; }
  };
```

Export it in the returned object.
- [ ] **Step 4: run, expect PASS.** **Step 5: commit** `"team: changedBy for the Team page"`.

### Task B2: who-lines on every switch row

**Files:** Modify `render-team.mjs`, `routes.mjs` (`teamView`); Test `dashboard-render-team.test.mjs`.

- [ ] **Step 1: failing test**:

```js
test('each switch says who last changed it; the AI assistant says when the system turned it off', () => {
  const at = Date.UTC(2026, 11, 11, 15, 2);
  const html = teamPage({ me: OWNER, users: [OWNER], who: {
    dana_enabled: { by: 'system', name: null, at },
    web_chat_enabled: { by: 'stop-all', name: 'Abdulaziz', at },
    own_inbox: { by: 'person', name: 'Sara', at },
  } });
  assert.match(html, /The system turned the AI assistant off after 3 of its WhatsApp messages failed within 30 minutes/);
  assert.match(html, /Turned off by Stop everything \(Abdulaziz\), 11 Dec 2026/);
  assert.match(html, /Last changed by Sara, /);
  assert.doesNotMatch(teamPage({ me: OWNER, users: [OWNER] }), /Last changed by|Stop everything \(/);
});
```

(Adjust the date regex to what `dateTime` prints; check one existing assertion in this file that uses `riyadh(` output.)
- [ ] **Step 2: run, expect FAIL.**
- [ ] **Step 3: implement** — in `render-team.mjs`:

```js
/** " Last changed by Sara, <time>." / " Turned off by Stop everything (Abdulaziz), <time>." / system text, or ''. */
export function whoLine(info, key = '') {
  if (!info || !isInstant(info.at)) return '';
  const when = riyadh(info.at);
  if (info.by === 'system') {
    return key === 'dana_enabled'
      ? ` The system turned the AI assistant off after 3 of its WhatsApp messages failed within 30 minutes, ${when}. Turn it on again once WhatsApp works.`
      : ` Last changed by the system, ${when}.`;
  }
  if (info.by === 'stop-all') return ` Turned off by Stop everything${info.name ? ` (${info.name})` : ''}, ${when}.`;
  return ` Last changed by ${info.name ?? 'a former team member'}, ${when}.`;
}
```

Add `who = {}` to `teamPage` params; `const whoOf = (k) => esc(whoLine(who && typeof who === 'object' ? who[k] : null, k));`.
Append `${whoOf('<key>')}` inside the `<p class="sub">…</p>` of: Sending (`sending_enabled`), Replies (`inbox_replies`), Reach (`reach_enabled`), AI assistant (`dana_enabled`), each go-live row (`key`), each control row (`key`).
In `routes.mjs` `teamView` add: `who: Object.fromEntries(SWITCHES.map((k) => [k, team.changedBy(k)])),` (`SWITCHES` is defined further down in the same closure; move the `const SWITCHES = …` line above `teamView` if the linter or a TDZ error complains).
- [ ] **Step 4: run, expect PASS** (whole render-team and routes test files). **Step 5: commit** `"team page: who last changed each switch"`.

### Task B3: "on, but does nothing" warnings

**Files:** Modify `render-team.mjs`, `routes.mjs` (`teamView`); Test `dashboard-render-team.test.mjs`.

- [ ] **Step 1: failing test**:

```js
test('warnings name a switch that is on but cannot act', () => {
  const w = (s) => controlWarnings(s);
  assert.deepEqual(w({ sending: true, notes: true, dana: true, reach: true, summary: false, ownInbox: true, ownerAsClient: false, telegramOn: false, telegramReady: false }), []);
  assert.match(w({ sending: false, dana: true }).join(' '), /Sending is off/);
  assert.match(w({ sending: true, reach: true, notes: false, dana: true }).join(' '), /Bona Reach is on but Notes is off/);
  assert.match(w({ sending: true, reach: true, notes: true, dana: false }).join(' '), /Bona Reach is on but the AI assistant is off/);
  assert.match(w({ sending: true, telegramOn: true, telegramReady: false }).join(' '), /Telegram hand-off is on but not set up/);
  assert.match(w({ sending: true, notes: true, summary: true, ownInbox: false, ownerAsClient: false }).join(' '), /daily summary is on but runs only while/);
  const html = teamPage({ me: OWNER, users: [OWNER], warnings: ['X <b>'] });
  assert.match(html, /Check these/);
  assert.match(html, /X &lt;b&gt;/);
});
```

(Import `controlWarnings` from `../lib/dashboard/render-team.mjs`.)
- [ ] **Step 2: run, expect FAIL.**
- [ ] **Step 3: implement** in `render-team.mjs`:

```js
/**
 * Switches that are on but cannot act, in the owner's words (2026-12-11 design §3). `s` holds booleans read the same
 * fail-closed way as the switches. Reach's needs come from lib/reach/send.mjs (dana_enabled, sending_enabled) and
 * lib/reach/index.mjs (its list note must be sent: owner_notes).
 */
export function controlWarnings(s = {}) {
  const out = [];
  if (s.sending !== true && (s.dana === true || s.notes === true)) {
    out.push('Sending is off, so nothing goes out from Bona’s WhatsApp: AI replies and your notes wait.');
  }
  // Reach does not wait: its next due send finds Sending or the assistant off and pauses Reach itself ('system').
  if (s.reach === true && s.sending !== true) {
    out.push('Bona Reach is on but Sending is off: Reach turns itself off at its next send. Turn Sending on first, or turn Reach on again afterwards.');
  }
  if (s.reach === true && s.notes !== true) {
    out.push('Bona Reach is on but Notes is off: its daily list note is dropped, so Reach never sends, yet it still pays for its AI reads. Turn Notes on, or Reach off.');
  }
  if (s.reach === true && s.dana !== true) {
    out.push('Bona Reach is on but the AI assistant is off: Reach turns itself off at its next send. Turn the assistant on first, or turn Reach on again afterwards.');
  }
  if (s.telegramOn === true && s.telegramReady !== true) out.push('The Telegram hand-off is on but not set up on the server: nothing is sent.');
  if (s.summary === true && s.ownInbox !== true && s.ownerAsClient !== true) {
    out.push('The daily summary is on but runs only while “Every chat on Bona’s number” or test mode is on.');
  }
  return out;
}
```

`teamPage` gets `warnings = []`; at the top of `body`, after `${flash}`:

```js
${Array.isArray(warnings) && warnings.length ? `<div class="err"><b>Check these</b><ul>${warnings.map((x) => `<li>${esc(String(x))}</li>`).join('')}</ul></div>` : ''}
```

`teamView` passes:

```js
      warnings: controlWarnings({
        sending: team.sendingEnabled(), notes: team.isOn('owner_notes'), dana: team.danaEnabled(), reach: team.reachEnabled(),
        summary: team.isOn('daily_summary'), ownInbox: team.isOn('own_inbox'), ownerAsClient: team.isOn('owner_as_client'),
        telegramOn: team.isOn('telegram_handoff'), telegramReady: cfg?.env?.BONA_TELEGRAM_HANDOFFS === '1',
      }),
```

(import `controlWarnings` in routes.mjs next to `teamPage`).
- [ ] **Step 4: run, expect PASS.** **Step 5: commit** `"team page: warnings for switches that cannot act"`.

### Task B4: honest text

**Files:** Modify `render-team.mjs` (go-live intro ~line 258, go-live rows, Reach section), `team.mjs` (comment above `isOn` ~line 433 that says "until then nothing reads them"); Test `dashboard-render-team.test.mjs` (line ~224 asserts the old intro).

- [ ] **Step 1: change the test first** — replace the assertion at ~line 224 with:

```js
  assert.ok(off.includes(esc('These switches act at once. Email replies and Platform mail to your Gmail do nothing yet: email is being built.')));
  assert.match(off, /Email is being built; this switch does nothing yet\./);
  assert.match(off, /A dry run \(#dana reach dry\) reads leads’ needs with the AI, so it costs a little even while Reach is off\./);
```

- [ ] **Step 2: run, expect FAIL.**
- [ ] **Step 3: implement** — the go-live `<p class="sub">` becomes `These switches act at once. Email replies and Platform mail to your Gmail do nothing yet: email is being built.`; in the go-live row map add `const pending = key === 'email_replies' || key === 'owner_mail_copy' ? ' Email is being built; this switch does nothing yet.' : '';` and append `${esc(pending)}` after the on/off text; after the Reach form add `<p class="sub">A dry run (#dana reach dry) reads leads’ needs with the AI, so it costs a little even while Reach is off.</p>`. Fix the team.mjs comment to say the switches are read by live code now, except the two mail switches.
- [ ] **Step 4: run the whole render-team + routes files, expect PASS.** **Step 5: commit** `"team page: honest go-live text, email not built yet, dry-run cost"`.
- [ ] **Step 6:** full suite, PR "Team page: who turned a switch off, warnings, honest text", Claude review, merge, deploy; live: open the Team page, confirm no warning shows today (Reach on, Notes on, AI on, Sending on).

---

## Part C — Stop everything (PR "Team page: Stop everything")

### Task C1: `STOP_ALL_KEYS` and `team.stopAll`

**Files:** Modify `team.mjs`; Test `team.test.mjs`.

- [ ] **Step 1: failing test**:

```js
test('stopAll turns every automatic switch off in one go, by stop-all:<user>, and leaves the rest', () => {
  const { s, team } = teamHarness();
  const owner = team.ensureOwner({ phone: '0500000010', name: 'Abdulaziz' });
  for (const k of ['dana_enabled', 'reach_enabled', 'web_chat_enabled', 'ad_data_enabled', 'owner_notes', 'sending_enabled', 'daily_summary']) team.setSetting(k, '1', { by: owner.user_id });
  team.setSetting('calendar_booking', '0', { by: owner.user_id });
  const off = team.stopAll({ by: owner.user_id });
  assert.deepEqual(off.sort(), ['ad_data_enabled', 'dana_enabled', 'reach_enabled', 'web_chat_enabled']);
  for (const k of off) assert.equal(team.getSetting(k), '0', k);
  for (const k of ['owner_notes', 'sending_enabled', 'daily_summary', 'inbox_replies']) assert.equal(team.getSetting(k), k === 'inbox_replies' ? '0' : '1', `${k} kept`);
  assert.equal(team.changedBy('dana_enabled').by, 'stop-all');
  assert.notEqual(team.changedBy('calendar_booking').by, 'stop-all', 'an already-off switch is not rewritten');
  assert.deepEqual(team.stopAll({ by: owner.user_id }), [], 'a second press changes nothing');
  assert.throws(() => team.stopAll({ by: '' }), /bad_user/);
  for (const k of STOP_ALL_KEYS) assert.ok(SETTINGS_ALLOWED[k] === SETTINGS_ALLOWED.dana_enabled, `${k} is a switch`);
  s.close();
});
```

(import `STOP_ALL_KEYS` from `../lib/team.mjs`.)
- [ ] **Step 2: run, expect FAIL.**
- [ ] **Step 3: implement** in `team.mjs` (module level, after `SWITCH_KEYS`):

```js
/**
 * What Stop everything turns off (2026-12-11 design §3): every switch for a feature that acts with nobody watching.
 * It leaves Sending, Replies, Notes, the daily summary, the Telegram hand-off and forms alone (owner decision 11 Dec:
 * leads are still saved, the owner is still told, the team can still answer by hand). Phases 2-3 add their keys.
 */
export const STOP_ALL_KEYS = Object.freeze(['dana_enabled', 'reach_enabled', 'calendar_booking', 'web_chat_enabled', 'ad_data_enabled', 'email_replies']);
```

In `createTeam`:

```js
  /**
   * Stop everything: each STOP_ALL_KEYS switch that is on becomes '0', written by `stop-all:<userId>`, in one
   * transaction (all or nothing). Returns the keys it turned off; one already off is not rewritten, so its "who" stays.
   */
  const stopAll = ({ by } = {}) => {
    const id = typeof by === 'string' ? by : '';
    if (!id || id.length > 64) throw new TeamError('bad_user');
    return store.transaction(() => {
      const off = [];
      for (const key of STOP_ALL_KEYS) {
        if (getSetting(key) !== '1') continue;
        setSetting(key, '0', { by: `stop-all:${id}` });
        off.push(key);
      }
      return off;
    });
  };
```

(If `store.transaction` returns a function instead of running it — check `lib/db.mjs` — call it: `store.transaction(() => …)()`. routes.mjs uses `db.transaction(() => …)` as a direct call.) Export `stopAll`.
- [ ] **Step 4: run, expect PASS.** **Step 5: commit** `"team: Stop everything (stopAll)"`.

### Task C2: confirm page and the post

**Files:** Modify `routes.mjs` (dispatch near `if (p === '/dashboard/team')` ~line 2028 and `if (p === '/v1/admin/settings')` ~line 2122; `OWNER_WRITES` ~line 1961), `render-team.mjs` (`TEAM_OK`, `stopAllPage`, button); Test `dashboard-routes.test.mjs`, `dashboard-render-team.test.mjs`.

- [ ] **Step 1: failing routes test**:

```js
test('Stop everything: owner-only confirm page, one post turns the automatic switches off, audited once', async () => {
  await withTeamRoutes(async ({ team, audit, owner, postForm, login, get }) => {
    for (const k of ['dana_enabled', 'reach_enabled', 'web_chat_enabled']) team.setSetting(k, '1', { by: owner.user_id });
    const staff = await login('0500000001');
    assert.equal((await get('/dashboard/team/stop-all', { cookie: staff })).status, 403);
    assert.equal((await postForm('/v1/admin/stop-all', { _dash: '1', confirm: 'stop' }, { cookie: staff })).status, 403);
    assert.equal(team.getSetting('dana_enabled'), '1');
    const cookie = await login(OWNER_PHONE);
    const page = await (await get('/dashboard/team/stop-all', { cookie })).text();
    assert.match(page, /Stop everything\?/);
    assert.match(page, /The AI assistant on WhatsApp/);
    assert.match(page, /name="confirm" value="stop"/);
    const noConfirm = await postForm('/v1/admin/stop-all', { _dash: '1' }, { cookie });
    assert.equal(noConfirm.headers.get('location'), '/dashboard/team?error=bad_setting');
    assert.equal(team.getSetting('dana_enabled'), '1');
    const res = await postForm('/v1/admin/stop-all', { _dash: '1', confirm: 'stop' }, { cookie });
    assert.equal(res.headers.get('location'), '/dashboard/team?ok=stopped');
    for (const k of ['dana_enabled', 'reach_enabled', 'web_chat_enabled']) assert.equal(team.getSetting(k), '0', k);
    const row = audit.recent(1)[0];
    assert.equal(row.action, 'stop_all');
    assert.deepEqual(row.meta.off.slice().sort(), ['dana_enabled', 'reach_enabled', 'web_chat_enabled']);
    assert.match(await (await get('/dashboard/team?ok=stopped', { cookie })).text(), /Every automatic feature is off/);
  });
});
```

- [ ] **Step 2: run, expect FAIL.**
- [ ] **Step 3: implement render-team.mjs**:

```js
// TEAM_OK: add
  stopped: 'Stopped. Every automatic feature is off; forms, your notes and replies by hand still work. Turn features back on one by one below.',

/** The Stop-everything confirm page's names for STOP_ALL_KEYS (a test checks every key has one). */
export const STOP_ALL_LABELS = {
  dana_enabled: 'The AI assistant on WhatsApp', reach_enabled: 'Bona Reach', calendar_booking: 'Viewing bookings',
  web_chat_enabled: 'Website AI chat', ad_data_enabled: 'Lead data to ad platforms', email_replies: 'Email replies',
};

/** The confirm step: what is on now and would be turned off, and what keeps working. Owner only (routes.mjs). */
export function stopAllPage({ me, on = [] }) {
  const items = on.length
    ? `<ul>${on.map((k) => `<li>${esc(STOP_ALL_LABELS[k] ?? k)}</li>`).join('')}</ul>`
    : '<p class="sub">Nothing automatic is on right now.</p>';
  const body = `<h1>Stop everything?</h1>
<p class="sub">This turns off at once:</p>${items}
<p class="sub">Still working after it: website forms (leads are saved), notes to your WhatsApp, and replies the team sends by hand. You turn features back on one by one on the Team page.</p>
${post('/v1/admin/stop-all', 'Yes, stop everything', { confirm: 'stop' })} <a href="/dashboard/team">Cancel</a>`;
  return layout({ title: 'Stop everything', active: '/dashboard/team', me, body });
}
```

In `teamPage`'s `body`, right after the warnings block, add the button:

```html
<p style="margin:10px 0 22px"><a href="/dashboard/team/stop-all" style="display:inline-block;padding:.55rem 1rem;border-radius:8px;background:#b42318;color:#fff;font-weight:600;text-decoration:none">Stop everything</a> <span class="sub">Turns off every automatic feature at once.</span></p>
```

- [ ] **Step 4: implement routes.mjs** — import `stopAllPage` and `STOP_ALL_KEYS`; add `'/v1/admin/stop-all'` to `OWNER_WRITES`; next to `if (p === '/dashboard/team') return teamView(…)` add `if (p === '/dashboard/team/stop-all') return stopAllView({ res, me });`; next to the settings post add `if (p === '/v1/admin/stop-all') return stopAllPost(ctx);`; and:

```js
  function stopAllView({ res, me }) {
    if (me.role !== 'owner') return sendHtml(res, 403, messagePage({ title: 'Owners only', message: 'Only an owner can stop everything.', me }));
    return sendHtml(res, 200, stopAllPage({ me, on: STOP_ALL_KEYS.filter((k) => team.isOn(k)) }));
  }

  /** Stop everything (2026-12-11 design §3): owner only (OWNER_WRITES), needs the confirm page's `confirm=stop`. */
  function stopAllPost(ctx) {
    const { fields, me } = ctx;
    let off = [];
    const answered = teamWrite(ctx, () => {
      if (asText(fields.confirm) !== 'stop') throw new TeamError('bad_setting');
      off = team.stopAll({ by: me.user_id });
      audit?.record({ userId: me.user_id, action: 'stop_all', target: 'switches', meta: { off } });
    }, 'stopped');
    // Each switch that really changed is told like a Team-page flip, after the transaction and its audit.
    for (const key of off) callHook('onSettingChanged', key, onSettingChanged, undefined, [key, '0']);
    return answered;
  }
```

(Match how the existing owner-only GET guard reads `me`/role in the dispatcher; `teamView` shows the pattern.)
- [ ] **Step 5: run routes + render tests, expect PASS** (also add a render test: every `STOP_ALL_KEYS` entry has a `STOP_ALL_LABELS` entry). **Step 6: commit** `"team page: Stop everything"`.
- [ ] **Step 7:** full suite, PR "Team page: Stop everything", Claude review, merge, deploy. Live check at a quiet hour with the owner's OK: note the switch states, press Stop everything, confirm each listed switch reads off and the website chat shows the offline card, then turn each back on to the noted state.

---

## Part D — AI spend limits on the dashboard (PR "Team page: AI spend limits"; **Claude + Codex**)

### Task D1: the two limit settings

**Files:** Modify `team.mjs`; Test `team.test.mjs`.
- [ ] **Step 1: failing test**:

```js
test('the AI spend limits are whole dollars or empty (= the server ceiling)', () => {
  for (const key of ['brain_day_stop_usd', 'brain_month_stop_usd']) {
    assert.equal(SETTINGS_DEFAULTS[key], '');
    for (const ok of ['', '0', '7', '300', '999999']) assert.ok(SETTINGS_ALLOWED[key].test(ok), `${key} ${ok}`);
    for (const bad of ['-1', '07', '1.5', '1e3', '1000000', ' 5', 'abc']) assert.ok(!SETTINGS_ALLOWED[key].test(bad), `${key} ${bad}`);
  }
});
```

- [ ] **Step 2: FAIL. Step 3:** `SETTINGS_DEFAULTS`: `brain_day_stop_usd: '', brain_month_stop_usd: '',`; `SETTINGS_ALLOWED`: `brain_day_stop_usd: /^(?:|0|[1-9]\d{0,5})$/, brain_month_stop_usd: /^(?:|0|[1-9]\d{0,5})$/,` (not `SWITCH`, so not in `SWITCH_KEYS` and never postable to `/v1/admin/settings`). **Step 4: PASS. Step 5: commit** `"team: AI spend limit settings"`.

### Task D2: `lib/spend-limits.mjs`

**Files:** Create `services/api/lib/spend-limits.mjs`; Test create `services/api/test/spend-limits.test.mjs`.
- [ ] **Step 1: failing test**:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { effectiveStops } from '../lib/spend-limits.mjs';

const team = (vals) => ({ getSetting: (k) => vals[k] ?? '' });
test('the effective stop is the owner\'s value, never above the server ceiling; empty or junk = the ceiling', () => {
  const cfg = { brainDayStopUsd: 20, brainMonthStopUsd: 300 };
  assert.deepEqual(effectiveStops({ cfg, team: team({}) }), { dayStop: 20, monthStop: 300, dayCeiling: 20, monthCeiling: 300, daySet: null, monthSet: null });
  assert.equal(effectiveStops({ cfg, team: team({ brain_day_stop_usd: '5' }) }).dayStop, 5);
  assert.equal(effectiveStops({ cfg, team: team({ brain_day_stop_usd: '0' }) }).dayStop, 0);
  assert.equal(effectiveStops({ cfg, team: team({ brain_month_stop_usd: '900' }) }).monthStop, 300, 'capped at the ceiling');
  assert.equal(effectiveStops({ cfg, team: team({ brain_day_stop_usd: 'x' }) }).dayStop, 20);
  assert.equal(effectiveStops({ cfg, team: { getSetting: () => { throw new Error('db'); } } }).dayStop, 20);
  assert.equal(effectiveStops({ cfg: {}, team: null }).dayStop, 20, 'BRAIN_DEFAULTS when cfg has none');
});
```

- [ ] **Step 2: FAIL. Step 3: implement**:

```js
/**
 * The AI spend stops (Bona controls, 2026-12-11 design §3). The server's env values (BONA_BRAIN_DAY_STOP_USD and
 * BONA_BRAIN_MONTH_STOP_USD, defaults 20 and 300) are the ceiling; the owner may set a lower stop on the Team page
 * (settings brain_day_stop_usd / brain_month_stop_usd, whole USD, '' = the ceiling). Read at every check, so a saved
 * limit applies from the next AI answer. An unreadable value falls back to the ceiling: the env cap is the safety net.
 */
import { BRAIN_DEFAULTS } from './config.mjs';

const WHOLE = /^(?:0|[1-9]\d{0,5})$/;

function pick(team, key, ceiling) {
  let raw = '';
  try { raw = String(team?.getSetting?.(key) ?? ''); } catch { raw = ''; }
  if (!WHOLE.test(raw)) return { stop: ceiling, set: null };
  const n = Number(raw);
  return { stop: Math.min(n, ceiling), set: n };
}

export function effectiveStops({ cfg = {}, team = null } = {}) {
  const dayCeiling = cfg?.brainDayStopUsd ?? BRAIN_DEFAULTS.dayStopUsd;
  const monthCeiling = cfg?.brainMonthStopUsd ?? BRAIN_DEFAULTS.monthStopUsd;
  const day = pick(team, 'brain_day_stop_usd', dayCeiling);
  const month = pick(team, 'brain_month_stop_usd', monthCeiling);
  return { dayStop: day.stop, monthStop: month.stop, dayCeiling, monthCeiling, daySet: day.set, monthSet: month.set };
}
```

- [ ] **Step 4: PASS. Step 5: commit** `"spend-limits: the owner's lower AI stop, capped by the env ceiling"`.

### Task D3: the brain and the website share use the effective stops

**Files:** Modify `services/api/lib/brain.mjs` (`usd` object ~line 294), `services/api/index.mjs` (`webShareReached` ~line 1470); Test `services/api/test/brain.test.mjs` (its `harness`, `webArgs`, `reply`, `COSTLY` helpers; see the $1 day-stop test ~line 590).
- [ ] **Step 1: failing test** — append to `brain.test.mjs`:

```js
test('the owner\'s lower day limit (Team page) stops the website share like the env stop; cleared, it answers again', async () => {
  // No BONA_BRAIN_DAY_STOP_USD: the env ceiling is the default $20. The owner's $1 must win.
  const h = harness({ script: Array.from({ length: 14 }, () => reply('Fine.', COSTLY)) });
  h.team.setSetting('brain_day_stop_usd', '1');
  const out = [];
  for (let i = 0; i < 10; i += 1) out.push(await h.brain.turn(webArgs({ leadId: `web-limit-${i}`, spendShare: 0.5 })));
  assert.ok(out.some((r) => r.code === 'budget'), 'the $1 owner limit is reached');
  assert.ok(h.brain.ops().usdToday <= 0.5, 'the website stays within half of the owner\'s $1');
  h.team.setSetting('brain_day_stop_usd', '');
  assert.equal((await h.brain.turn(webArgs({ leadId: 'web-limit-after', spendShare: 0.5 }))).ok, true, 'back to the $20 ceiling');
});
```
- [ ] **Step 2: FAIL. Step 3: implement** — `brain.mjs`: `import { effectiveStops } from './spend-limits.mjs';` and

```js
  const usd = {
    alert: cfg.brainMonthAlertUsd ?? BRAIN_DEFAULTS.monthAlertUsd,
    // The owner may lower these on the Team page (lib/spend-limits.mjs); read at every check.
    get dayStop() { return effectiveStops({ cfg, team }).dayStop; },
    get monthStop() { return effectiveStops({ cfg, team }).monthStop; },
  };
```

Check with `grep -n "usd\b\|\.\.\.usd" services/api/lib/brain.mjs` that nothing spreads or serialises `usd` (getters would be read once there). `index.mjs` `webShareReached`: replace the two `cfg.brain…StopUsd ?? …` lines with `const { dayStop, monthStop } = effectiveStops({ cfg, team });` (import it).
- [ ] **Step 4: PASS** (brain test file + `http.test.mjs`). **Step 5: commit** `"brain: spend stops follow the owner's limits"`.

### Task D4: the Team page form

**Files:** Modify `routes.mjs`, `render-team.mjs`, `render.mjs` (`MESSAGES`); Tests routes + render.
- [ ] **Step 1: failing routes test**:

```js
test('AI spend limits: owner-only, whole dollars up to the ceiling, empty = ceiling, audited', async () => {
  await withTeamRoutes(async ({ team, audit, postForm, login, get }) => {
    const staff = await login('0500000001');
    assert.equal((await postForm('/v1/admin/limits', { _dash: '1', brain_day_stop_usd: '5' }, { cookie: staff })).status, 403);
    const cookie = await login(OWNER_PHONE);
    const ok = await postForm('/v1/admin/limits', { _dash: '1', brain_day_stop_usd: '5' }, { cookie });
    assert.equal(ok.headers.get('location'), '/dashboard/team?ok=limit');
    assert.equal(team.getSetting('brain_day_stop_usd'), '5');
    assert.deepEqual([audit.recent(1)[0].action, audit.recent(1)[0].target, audit.recent(1)[0].meta], ['limit', 'brain_day_stop_usd', { value: '5' }]);
    for (const bad of ['21', '-1', '1.5', 'abc']) {
      const r = await postForm('/v1/admin/limits', { _dash: '1', brain_day_stop_usd: bad }, { cookie });
      assert.equal(r.headers.get('location'), '/dashboard/team?error=bad_limit', bad);
    }
    assert.equal(team.getSetting('brain_day_stop_usd'), '5');
    const two = await postForm('/v1/admin/limits', { _dash: '1', brain_day_stop_usd: '1', brain_month_stop_usd: '1' }, { cookie });
    assert.equal(two.headers.get('location'), '/dashboard/team?error=bad_limit');
    await postForm('/v1/admin/limits', { _dash: '1', brain_day_stop_usd: '' }, { cookie });
    assert.equal(team.getSetting('brain_day_stop_usd'), '');
    const html = await (await get('/dashboard/team', { cookie })).text();
    assert.match(html, /<h2[^>]*>AI spend limits<\/h2>/);
    assert.match(html, /name="brain_day_stop_usd"/);
  });
});
```

(`withTeamRoutes` passes no `cfg.brainDayStopUsd`, so the ceiling is BRAIN_DEFAULTS' 20 and `21` is refused.)
- [ ] **Step 2: FAIL. Step 3: implement routes.mjs** — import `effectiveStops`; add `'/v1/admin/limits'` to `OWNER_WRITES`; dispatch `if (p === '/v1/admin/limits') return saveLimit(ctx);`;

```js
  /** The AI spend limits (2026-12-11 design §3): one per post, '' (= the ceiling) or whole USD up to the env ceiling. */
  const LIMIT_CEILING = { brain_day_stop_usd: 'dayCeiling', brain_month_stop_usd: 'monthCeiling' };
  function saveLimit(ctx) {
    const { fields, me } = ctx;
    return teamWrite(ctx, () => {
      const keys = Object.keys(LIMIT_CEILING).filter((k) => Object.hasOwn(fields, k));
      if (keys.length !== 1) throw new TeamError('bad_limit');
      const [key] = keys;
      const value = asText(fields[key]).trim();
      const ceiling = effectiveStops({ cfg, team })[LIMIT_CEILING[key]];
      if (value !== '' && (!/^(?:0|[1-9]\d{0,5})$/.test(value) || Number(value) > ceiling)) throw new TeamError('bad_limit');
      team.setSetting(key, value, { by: me.user_id });
      audit?.record({ userId: me.user_id, action: 'limit', target: key, meta: { value } });
    }, 'limit');
  }
```

`teamView` adds `limits: effectiveStops({ cfg, team }),` (the spend shown comes from `ops`, whose `'AI $ today / month'` text the Ops panel already prints; keep that panel as the "spent" source).
- [ ] **Step 4: implement render** — `render.mjs` `MESSAGES`: `bad_limit: 'That limit is not allowed: use a whole number of dollars from 0 up to the server’s ceiling.',`; `TEAM_OK`: `limit: 'Limit saved. It applies from the next AI answer.',`; `teamPage` gets `limits = null` and, before the Go-live section:

```js
function limitsSection(l) {
  if (!l || typeof l !== 'object') return '';
  const row = (key, label, stop, ceiling, set) => `<form method="post" action="/v1/admin/limits" class="stack" style="margin-top:10px">
  <input type="hidden" name="_dash" value="1">
  <label for="l-${key}">${esc(label)}: stops at $${esc(String(stop))}${set === null ? ' (the server’s ceiling)' : ''}; ceiling $${esc(String(ceiling))}</label>
  <input id="l-${key}" name="${key}" inputmode="numeric" maxlength="6" dir="ltr" value="${set === null ? '' : esc(String(set))}" placeholder="${esc(String(ceiling))}">
  <button type="submit">Save</button>
</form>`;
  return `<h2 style="margin-top:28px">AI spend limits</h2>
<p class="sub">When the AI service reaches a limit it stops answering until the next day or month: clients get the hand-over line and the website chat asks visitors to write on WhatsApp. What was spent is in the Ops panel below. Leave a box empty to use the server’s ceiling.</p>
${row('brain_day_stop_usd', 'Per day', l.dayStop, l.dayCeiling, l.daySet)}
${row('brain_month_stop_usd', 'Per month', l.monthStop, l.monthCeiling, l.monthSet)}`;
}
```

and `${limitsSection(limits)}` in the body before the Go-live heading. Add a render test: with `limits: { dayStop: 5, monthStop: 300, dayCeiling: 20, monthCeiling: 300, daySet: 5, monthSet: null }` the page shows `stops at $5;` and `stops at $300 (the server’s ceiling)`.
- [ ] **Step 5: PASS. Step 6: commit** `"team page: AI spend limits"`.
- [ ] **Step 7:** full suite, PR, **Claude review + Codex review** (`/gstack-codex` or `codex exec`; money rule), both verdicts SHIP on the head, merge, deploy. Live: set Per day to the current spend rounded down (e.g. `0` for one minute) at a quiet hour, send a test WhatsApp from the owner's test chat → the hand-over line; clear the box → normal answers.

---

## Part E — delete the old public `/dashboard/` page (PR "Site: remove the old static planning page")

**Files:** Delete `src/pages/dashboard/index.astro`, `src/components/dashboard/*.astro`, `src/lib/dashboard/client/data.ts` (only if nothing else imports them: `grep -rn "components/dashboard\|lib/dashboard" src scripts test`). Keep `src/data/integrations.json` if `scripts/marketing/verify-integrations.mjs` still reads it. Modify `src/data/privacy.json` (section `internal-dashboard`, EN + AR; `updated`; the `changes` section). Tests: `scripts/test/privacy-policy.test.mjs`, `test/*.test.mjs`.

- [ ] **Step 1: failing test** — add to `scripts/test/privacy-policy.test.mjs`:

```js
test('the internal-dashboard section no longer mentions the old static planning page', () => {
  const s = policy.sections.find((x) => x.id === 'internal-dashboard');
  assert.ok(!s.body.en.join(' ').includes('static planning'));
  assert.ok(s.body.ar.length === s.body.en.length);
});
```

(use the file's existing loader for `policy`).
- [ ] **Step 2: FAIL. Step 3:** delete the files; remove the sentence "The older static planning dashboard stores some planning notes locally in the staff member’s browser; this does not mean all Bona records are browser-only." and its Arabic twin (ask a reviewer to check the Arabic edit); set `updated` to the deploy date; add a dated first entry to the `changes` section body (EN + AR): "11 December 2026: we removed an old planning page from the website; the staff dashboard is unchanged." Follow the wording style of the existing entries.
- [ ] **Step 4:** `npm test` and `npm run build` at the repo root → PASS; `grep -rn "/dashboard/" dist | grep -v "api.bona-real-estate.com" | head` shows no static page.
- [ ] **Step 5: commit, PR, Claude review, merge** (the site deploys from the GitHub copy). Live: `curl -s -o /dev/null -w "%{http_code}" https://bona-real-estate.com/dashboard/` → 404.

---

## After Phase 1

- Update `~/bona-controls-2026-12-11/PROGRESS.md` and the memory note after each Part.
- Phase 2 plan (`docs/superpowers/plans/…-bona-controls-phase2.md`): `/v1/switches` + `/v1/switches/applied` (Codex: access), PC mirror timer, phone recorded message + minutes limit + ElevenLabs switch, four post switches, Sellbird, intake, call alert, 90-day Bona call-audio cleanup; each new key joins `CONTROL_SWITCHES`, and the automatic ones join `STOP_ALL_KEYS`.
- Phase 3: refresh and build `DESIGN-mail.md` (email).
