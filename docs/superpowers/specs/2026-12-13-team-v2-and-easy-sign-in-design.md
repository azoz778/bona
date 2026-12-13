# Team page v2, Desk clean-up, tap-to-sign-in link, passkeys — design

Date: 13 Dec 2026. Owner decisions: 12 Dec 2026 (see `~/bona-controls-2026-12-11/NEXT-SESSION-PROMPT.md` §1) and
13 Dec 2026 (this design, approved with one change: **no review per task or per part; one big Claude + Codex review at
the end**). Follows the Phase 1 controls design `2026-12-11-bona-controls-design.md`.

## 0. Shape of the work

- One branch `feat/team-v2-signin`, one pull request, three parts built in order: **A** (Team page v2 + Desk + warning),
  **B** (tap-to-sign-in link), **C** (passkeys). One CI run, one review, one deploy.
- Review: none during the build. At the end, one Claude review and one Codex review of the whole diff (B and C are
  sign-in = access control, so Codex is needed). Bar: HIGH or a realistic MEDIUM blocks; LOW-only = SHIP. Fix rounds
  fix only what the review found.
- Every existing access rule stays: owner-only writes, the `X-Bona-Dash`/`_dash` marker, the same-origin check,
  401/403, audit rows, `updated_by` and the who-lines. CSP stays `script-src 'self'` with no inline JS.
- bona-api keeps zero dependencies (Node 24, node:sqlite, node:test, node:crypto).

## 1. Part A — Team page v2 (owner only)

### 1.1 Tabs

- Four server-rendered pages, plain links (work without JS):
  - `/dashboard/team/people` — members (+ passkeys from Part C), Add a person, Never a client.
  - `/dashboard/team/switches` — the "Check these" box, then every on/off switch.
  - `/dashboard/team/money` — AI spend limits, spent today and this month.
  - `/dashboard/team/stats` — the Ops table.
- `/dashboard/team` draws the Switches tab (no redirect; old links and the funds-alert redirect keep working).
- A tab strip under the page title: People · Switches · Money · Stats. The current tab has `aria-current="page"`.
  The Switches tab shows a red count when "Check these" has lines.
- The red **Stop everything** link stays at the top of every tab, above the tab strip's content.
- Flash messages (`?ok=` / `?error=`) show on the tab the write returns to.
- Writes return to their tab: switches → switches; `/v1/admin/limits` → money; team members, never list,
  passkeys → people; Stop everything → switches. The return path is chosen on the server from the action, never
  from a form field.
- Staff get 403 on every tab, as today.

### 1.2 One row per switch

- Each switch is one row: a toggle (green = on, grey = off), the name, one short line (≤ ~70 characters) that says
  what it does now.
- The toggle is the form's submit button (`role="switch"`, `aria-checked`), posting the same fields as today to
  `/v1/admin/settings`. Its visible label is the switch name; its accessible name says the action
  ("Turn off Website AI chat").
- Under the row, `<details><summary>more</summary>` holds today's long text (the on/off paragraph, the
  "does nothing yet" notes, the Telegram "not set up" note) and the who-line.
- "On." / "Saved: on." words go away: the toggle is the state.
- Groups on the Switches tab, in this order:
  1. **WhatsApp:** Sending, The AI assistant, Replies from the dashboard, Every chat on Bona's number, Test mode,
     Viewing bookings, Notes to your WhatsApp, AI service for every WhatsApp chat.
  2. **Website and ads:** Website AI chat, Lead data to ad platforms.
  3. **Bona Reach:** Bona Reach (+ the dry-run cost line inside "more").
  4. **Back office:** Telegram hand-off, The 08:00 daily summary.
  5. **Email (not built yet):** Email replies, Platform mail to your Gmail — shown with a "not built yet" tag; the
     toggles still work as today.
- The AI assistant's special states stay visible in its one line: "Off — stopped by Stop everything", "Off — N chats
  under test", "Not set up for WhatsApp yet". Reach's "Paused by the system" likewise.

### 1.3 Confirm for the four big switches

- Big switches: `dana_enabled` (the AI assistant), `sending_enabled` (Sending), `reach_enabled` (Bona Reach),
  `web_chat_enabled` (Website AI chat). Both directions.
- Their toggle is a link to `GET /dashboard/team/confirm?key=<key>&to=<0|1>` (owner only). The page says what will
  happen (the long on/off text for the target state) and holds the real form: a "Yes, turn it on/off" button posting
  the same fields as today (Reach: with `reach_seen` drawn fresh on the confirm page) + a Cancel link back to the
  Switches tab.
- An unknown key or a `to` that is not `0`/`1` → 400 page. A `to` equal to the current state → the page says "already
  on/off" and shows only the Back link.
- All other switches act at once on tap.

### 1.4 Plain words

- Ops labels (index.mjs `opsCounts`): "Latency p50 / p90 (24 h)" → "AI answer time, typical / slowest 1 in 10
  (24 h)"; "Lid-only chats to check" → "Chats with no phone number to check"; "AI cached-token ratio" → "AI text
  reused (cheaper)". Other technical rows keep their names; they live only on the Stats tab.
- The "AI service for every WhatsApp chat" row: one line "Every chat uses Bona's AI service (OpenAI)" /
  "Some chats still use the old Retell agent"; the long text stays in "more".

### 1.5 The Retell warning

- `fundsBanner` draws its Retell part only when `retellInUse` is true and `fundsOut` is set. The AI-service
  (`brainOut`) part is unchanged.
- `retellInUse` (computed in routes.mjs, one helper used by the Team page and the owners' Inbox list):
  - WhatsApp: `dana_brain` is not `'1'` AND (`dana_enabled` is on OR some chat is under test) — then chats outside
    auto mode go to the Retell agent (lib/dana-wa.mjs `useBrain`).
  - Website: `web_chat_enabled` is on AND `cfg.webChatBrain` is not true — the website chat then runs on Retell.
- Live today: `dana_brain = 1`, `BONA_WEB_CHAT_BRAIN=1` → the box disappears. `/health dana.fundsOut` is unchanged.
- A tapped funds alert that lands on the Team page (routes.mjs `kind === 'funds'`) still lands there.

### 1.6 Desk "Handoffs & next actions"

- Each row: the lead's name (or "No name") and the phone's last 4 digits as `••1234` (the dashboard masks numbers
  everywhere but a lead's own page), linking to the lead page as today; then kind; status only when it is not the
  kind's normal open state; due time only when set; "External sourcing needed" as today.
- "Telegram: …" shows only while the `telegram_handoff` switch is on.
- `openTasks` gains the lead's `name` and `phone_e164` by a LEFT JOIN; the phone is masked in the renderer, never sent
  whole to the page.

### 1.7 Phone menu (≤ 860 px)

- Two rows: row 1 = the B mark, the Dark toggle and Log out; row 2 = the seven menu items on one line, scrolling
  sideways if they do not fit (`overflow-x:auto`, no wrap, no visible scrollbar needed). Icons stay; the brand text
  hides on a phone. Desktop is unchanged.

### 1.8 Tests (Part A)

- Update `dashboard-render-team.test.mjs` and route tests for the tabs, rows, confirm page, return paths, banner rule,
  Desk rows. Keep every existing access test (staff 403, signed-out 302/401, marker, origin) green on every new path.

## 2. Part B — tap-to-sign-in link

### 2.1 The message and the link

- `codeMessage(code, link)` → `Bona dashboard code: 123456 (valid 10 min)\nOr tap to sign in: https://api.bona-real-estate.com/dashboard/login/link/<token>`.
- `isCodeMessage` matches the old text and the new one (the inbox must never ingest either).
- Token: 32 random bytes, base64url. Stored only as `sha256` in a new column `auth_challenges.link_hash` (UNIQUE,
  NULL for decoys). Same row, same 10-minute life (`CODE_TTL_MS`), same `used` flag: using the link or the code
  burns both. The token is never logged, audited or returned in a response; it appears only in the WhatsApp message.
- Path under `/dashboard/login/…` so the `bona_dash_try` and `next` cookies (Path=/dashboard/login) are sent.

### 2.2 Link previews cannot use it

- `GET /dashboard/login/link/<token>` changes nothing. It shows a page with one "Sign in" button (a form POST to
  the same path). Unknown, used or expired token → "This link no longer works. Ask for a new code." (one text for
  all three).
- Only `POST /dashboard/login/link/<token>` (same-origin check + `_dash` marker, like the login form) acts.

### 2.3 Same browser

- POST with a `bona_dash_try` nonce whose hash equals the challenge's `nonce_hash` → the challenge is marked used,
  the session cookie is set, the try cookie cleared, redirect to the `next` return-to or `/dashboard`. Audit
  `link_signin` (user id only). `team.touchLogin` as for a code.

### 2.4 Another browser or device (number match)

- The page that asked for the code (the code step) shows a 2-digit number (10–99) and "Or tap the link we sent on
  WhatsApp, then pick this number". The number is drawn per challenge with `crypto.randomInt` and stored in
  `auth_challenges.match_n` (decoys get one too, so the code page looks the same for anyone).
- POST without a matching nonce → a page "Approve the sign-in waiting on your other screen?" with **three** number
  buttons in random order: the right one and two other distinct 2-digit numbers. Each button posts
  `POST /dashboard/login/link/<token>/approve` with `pick=<n>`.
  - Right pick → the challenge is marked `approved_at = now` (not yet used); page "Done. Your other screen is
    signing in." This browser gets no session. Audit `link_approve`.
  - Wrong pick → the challenge is burned (`used = 1`), page "That number did not match. Nothing was approved.
    Ask for a new code." Log `dash.link_mismatch`.
- The waiting page polls with `/dashboard/login.js` (new static file; the login pages get CSP
  `script-src 'self'; connect-src 'self'`): `POST /dashboard/login/wait` (same origin + marker header) every 2 s,
  for at most the code's 10 minutes.
  - The server finds the challenge by the try nonce (never by anything else). Approved, not used, not expired, user
    still active → mark used, create the session, set the cookie, clear the try cookie, answer
    `{ state: 'in', next }`; the script goes to `next`. Audit `login` with `meta: { via: 'link' }`.
  - Otherwise `{ state: 'waiting' }` until expiry, then `{ state: 'expired' }`. A decoy challenge answers exactly like
    an unapproved real one (no member enumeration).
- Without JS the code box still works as today; the page also has a "I approved it — continue" button that does one
  `wait` check as a form POST.

### 2.5 Limits and what stays

- Kept: decoys for unknown numbers, per-number / per-IP / global code limits, one live challenge per number,
  `bypassSwitch` for owners, audit `code_request`, 5 code attempts.
- New in-memory limiters: link GET/POST and approve: 20 per 10 min per IP; `wait`: 400 per 10 min per IP (one tab
  polling every 2 s = 300).
- Approve and same-browser sign-in both need: challenge not used, not expired, a real member (`user_id` set), member
  still active. Deactivating a member already turns their challenges into decoys (lib/team.mjs); it also clears
  `approved_at` and `link_hash`.
- New audit actions: `link_signin`, `link_approve` (and `login` with `via: 'link'`).

## 3. Part C — passkeys (Face ID / fingerprint)

### 3.1 Data

- New table `passkeys`: `cred_id TEXT PRIMARY KEY` (base64url), `user_id TEXT NOT NULL`, `public_key TEXT NOT NULL`
  (SPKI DER, base64), `alg INTEGER NOT NULL` (-7 or -257), `sign_count INTEGER NOT NULL DEFAULT 0`,
  `created INTEGER NOT NULL`, `last_used INTEGER`, `label TEXT` (from the browser's user agent: "iPhone", "Android
  phone", "Windows PC", "Mac", else "Device"). Index on `user_id`.
- `users.webauthn_id`: 16 random bytes (base64url), made on first registration; used as WebAuthn `user.id` (never the
  phone or the user id).
- WebAuthn challenges live in memory (Map, 32 random bytes, 2-minute life, at most 200 live), keyed by the hash of a
  `bona_dash_pk` HttpOnly cookie nonce (Path=/dashboard, SameSite=Lax, 2 minutes). Single use.

### 3.2 Register ("Use Face ID next time")

- Offered after sign-in: a card at the top of the Desk while the person has no passkey at all ("Use Face ID next
  time" + "Not now", which hides it for 30 days via a `bona_pk_later` cookie). Always available on the Setup page
  ("Add Face ID on this device", §3.4).
- `POST /v1/admin/passkeys/options` (signed in, marker, same origin) → creation options: rp `{ id:
  api.bona-real-estate.com, name: 'Bona' }`, user `{ id: webauthn_id, name: <display name>, displayName }`,
  `pubKeyCredParams` [-7, -257], `authenticatorSelection { residentKey: 'required', userVerification: 'required' }`,
  `attestation: 'none'`, `excludeCredentials` = their existing ones, timeout 120 s.
- `app.js` calls `navigator.credentials.create` and posts the result to `POST /v1/admin/passkeys`. The server checks:
  - clientDataJSON: `type === 'webauthn.create'`, challenge equals the live one (then burned), `origin ===
    https://api.bona-real-estate.com`, no `crossOrigin: true`.
  - attestationObject (CBOR): `authData` rpIdHash = sha256(rpId); flags UP, UV and AT set; attested credential data
    present; COSE key ES256 (kty 2, crv 1, alg -7) or RS256 (kty 3, alg -257, n ≥ 2048 bits). `fmt` any; the
    attestation statement is not trusted or checked (`attestation: 'none'`).
  - cred_id not already stored (for anyone).
- Each person at most 10 passkeys. Audit `passkey_add`.

### 3.3 Sign in with Face ID

- The login page shows "Sign in with Face ID or fingerprint" (login.js; hidden without `PublicKeyCredential`).
- `POST /dashboard/login/passkey/options` (same origin + marker; per-IP limiter 20 per 10 min) → request options:
  challenge, rpId, `userVerification: 'required'`, empty `allowCredentials` (discoverable credentials), timeout 120 s.
- `navigator.credentials.get` → `POST /dashboard/login/passkey/verify`:
  - cred_id known; its user active.
  - clientDataJSON: `type === 'webauthn.get'`, live challenge (burned), origin as above.
  - authenticatorData: rpIdHash, UP and UV set.
  - signature over `authData || sha256(clientDataJSON)`: ES256 (DER, `dsaEncoding: 'der'`) or RS256 PKCS#1 v1.5.
  - userHandle, when present, equals the user's `webauthn_id`.
  - signCount: when stored or new count is non-zero, new must be greater than stored; otherwise refuse and log
    `dash.passkey_counter` (a possible clone). Both zero (synced passkeys) is fine. Store the new count and
    `last_used`.
  - OK → session (30 days, as now), `team.touchLogin`, audit `login` with `via: 'passkey'`, redirect target from the
    `next` cookie or `/dashboard`.
- Every failure answers one generic error ("That did not work. Use the WhatsApp code.").

### 3.4 Manage

- Owners: People tab, under each member, that member's passkeys (label, added, last used) with "Remove" (POST
  `/v1/admin/passkeys/<cred_id>/remove`, owner may remove anyone's; audit `passkey_remove`).
- Everyone (staff cannot open the Team page): a "Face ID" section on the Setup page (`/dashboard/integrations`) with
  their own passkeys, "Remove" (own only) and "Add Face ID on this device".
- Deactivating a member deletes their passkeys (and, as today, their sessions and push subscriptions), in the same
  transaction.

### 3.5 CBOR / COSE / crypto

- `lib/dashboard/webauthn.mjs`: a minimal CBOR decoder (major types 0–5 and 7 for false/true/null; definite lengths
  only; nesting depth ≤ 8; refuses trailing bytes in clientData-bound structures and any length past the buffer),
  `parseAuthData`, `coseToPublicKey` (EC2 P-256 via JWK; RSA via JWK), `verifyRegistration`, `verifyAssertion`.
- Tests: real vectors captured from Chrome's virtual authenticator (CDP `WebAuthn.addVirtualAuthenticator`, internal
  + ctap2, `hasUserVerification`), stored as fixtures; plus generated vectors (node:crypto keys) for each refusal:
  wrong origin, wrong type, wrong challenge, rpIdHash, missing UV, counter going back, bad signature, unknown
  credential, deactivated user, CBOR truncation.

## 4. Error handling

- Every new page and endpoint fails closed: unknown state → the generic message, no session.
- No token, code, challenge, nonce, phone number or public key goes to a log line or audit `meta`.
- In-memory limiters reset on restart (as the code limiters do); the database-backed one-live-challenge and budget
  rules still bound guessing.

## 5. Out of scope

- Phase 2 switches (next, own plan). Email (Phase 3). PR 143 (stays on hold). Live Stop / $0 tests (with the owner).
