# Easy staff sign-in, build B (Bona dashboard) — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add to the Bona dashboard (bona-api, `services/api`) the parts of the 13 Dec 2026 easy-sign-in design that
Bona does not have yet: Google / Zoho / Microsoft sign-in (§4), QR sign-in on the PC (§5), method + device on
sessions (§6), the new-device WhatsApp alert (§7), My devices (§8), the owner's sign-in history (§9), and the
People-tab extras, on the existing login page (§1) without changing its look.

**Architecture:** New logic lives in small modules under `services/api/lib/dashboard/` (one store or protocol each)
plus one route module (`routes-signin.mjs`) and one render module (`render-signin.mjs`). `routes.mjs` only wires:
it hands the new route module its response/gate helpers (a `kit`), calls it for the new paths, and calls one
`afterSignIn` hook on every existing success path. Schema change = one additive migration (v12) in `lib/db.mjs`.
bona-api keeps zero npm dependencies: node:crypto for JWT/JWKS/PKCE, a vendored QR encoder.

**Tech stack:** Node 24, `node:sqlite`, `node:test`, `node:crypto`, server-rendered HTML, `login.js`/`app.js`
(CSP `script-src 'self'`, nothing inline).

Spec: `docs/superpowers/specs/2026-12-13-easy-staff-sign-in-design.md` (this build = B). Bona's own earlier spec:
`docs/superpowers/specs/2026-12-13-team-v2-and-easy-sign-in-design.md` (§2 link, §3 passkeys; already live).

---

## Ground rules for every task

- Tests: `cd services && node --test api/test/<file>.test.mjs` for targeted runs. The FULL suite only as
  `flock ~/staff-sign-in-2026-12-13/.suite.lock run-capped node --test --test-concurrency=2 api/test/*.test.mjs`.
  Baseline before this build: 3083 pass, 0 fail.
- Keep every existing access rule: same-origin check, the `X-Bona-Dash` / `_dash` marker on every write, owner-only
  writes, 401/403, audit rows by id only. No token, code, state, nonce, verifier, email, sub, phone or key in a log
  line or audit `meta`. Every new page that has a token in its address is sent with `Referrer-Policy:
  strict-origin` and logged as a masked path.
- Commit after every task, message ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; run
  `gitleaks git --staged --redact --no-banner .` before each commit (or read the diff). Append 2-4 lines to
  `~/staff-sign-in-2026-12-13/progress-B.md` after each task.

## File map

| File | New/Mod | Responsibility |
|---|---|---|
| `services/api/lib/db.mjs` | Mod | Migration v12; `createAuthSession` stores `sid`, `method`, `device_hash`, `device_label`, `last_used` |
| `services/api/lib/audit.mjs` | Mod | New actions: `identity_link`, `identity_remove`, `oauth_unknown`, `qr_approve`, `alert_signout`, `session_signout`, `signin_emails` |
| `services/api/lib/dashboard/auth.mjs` | Mod | `device` option on every way in; methods `qr`/`google`/`zoho`/`microsoft` in `sessionFor`; `check()` touches `last_used` (≤ once per 5 min); `verify` failures carry the challenge's user id (internal, for history) |
| `services/api/lib/team.mjs` | Mod | `deactivateUser` also deletes linked identities, known devices, alert tokens, OAuth link states, and withdraws QR approvals |
| `services/api/lib/dashboard/devices.mjs` | New | `deviceLabel(ua)`, `bona_dev` cookie, `known_devices`, new-device alert tokens, the alert text, `isAlertMessage` |
| `services/api/lib/dashboard/signin-log.mjs` | New | `signin_events`: record, list (filters, 100/page), 90-day prune (once a day, from requests) |
| `services/api/lib/dashboard/accounts.mjs` | New | Owner-typed sign-in emails (≤ 3, unique among active people) and linked identities (≤ 3 per provider per person, one person per identity) |
| `services/api/lib/dashboard/sessions.mjs` | New | A person's sessions (My devices): list, sign out one, sign out others, sign out all, count |
| `services/api/lib/dashboard/oidc.mjs` | New | Provider table (fixed endpoints), `providersFrom(cfg)`, OAuth state rows + PKCE, token exchange, JWKS cache, `verifyIdToken`, verified email per provider, Zoho userinfo |
| `services/api/lib/dashboard/qrcode.mjs` | New | Vendored QR encoder (byte mode, ECC M, v1-10) → matrix → SVG / data URL |
| `services/api/lib/dashboard/qr-login.mjs` | New | `qr_logins` rows: new, view, approve, deny, collect |
| `services/api/lib/dashboard/routes-signin.mjs` | New | HTTP for OAuth start/callback, QR new/wait/phone page/approve/cancel, alert link, `/dashboard/account`, `/v1/admin/account/*`, owner People extras, Sign-ins tab; `afterSignIn` |
| `services/api/lib/dashboard/render-signin.mjs` | New | Provider buttons + QR panel for the login page, OAuth result pages, QR phone pages, alert pages, My devices page, People extras, Sign-ins tab, sign-out-everywhere confirm page |
| `services/api/lib/dashboard/routes.mjs` | Mod | Wiring only: build the sign-in module, delegate its paths, call `afterSignIn` on the code / link / wait / passkey success paths, set `bona_dev` on the login page, mask token paths in logs |
| `services/api/lib/dashboard/render.mjs` | Mod | Login page: "or" line + provider buttons + QR panel (wide screens); NAV "My devices"; styles; `passkeyList` back target `account` |
| `services/api/lib/dashboard/render-team.mjs` | Mod | People tab: per-person sign-in details block; fifth tab "Sign-ins" |
| `services/api/lib/dashboard/assets/login.js` | Mod | QR panel: new QR every 2 min, poll `qr/wait` every 2 s, only at ≥ 860 px |
| `services/api/lib/dashboard/assets/app.js` | Mod | After adding a passkey from My devices, go back to My devices |
| `services/api/lib/inbox/ingest.mjs` | Mod | Never store a new-device alert message (as with a code message) |
| `services/api/lib/config.mjs` | Mod | `cfg.signin` from `SIGNIN_{GOOGLE,ZOHO,MICROSOFT}_CLIENT_{ID,SECRET}`; `redacted()` lists provider names only |
| `services/api/test/helpers/fake-oidc.mjs` | New | Fake provider: RSA keys, JWKS, token endpoint, userinfo, `fetchImpl`, optional real HTTP server with an authorize page |
| `services/api/test/signin-*.test.mjs`, `oidc.test.mjs`, `qrcode.test.mjs`, `dashboard-signin-*.test.mjs` | New | Unit and route tests below |
| `scripts`-free local harness: `~/staff-sign-in-2026-12-13/scratch/B/harness.mjs` | Scratch | Local run on :4730 with fake data, fake WhatsApp, fake OIDC on :4731 (not committed) |

## Data (migration v12, additive only)

```sql
ALTER TABLE auth_sessions ADD COLUMN sid TEXT;
ALTER TABLE auth_sessions ADD COLUMN method TEXT;
ALTER TABLE auth_sessions ADD COLUMN device_hash TEXT;
ALTER TABLE auth_sessions ADD COLUMN device_label TEXT;
ALTER TABLE auth_sessions ADD COLUMN last_used INTEGER;
UPDATE auth_sessions SET sid = lower(hex(randomblob(12))) WHERE sid IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS auth_sessions_sid ON auth_sessions(sid) WHERE sid IS NOT NULL;
CREATE TABLE IF NOT EXISTS signin_emails (user_id TEXT NOT NULL, email TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (user_id, email));
CREATE INDEX IF NOT EXISTS signin_emails_email ON signin_emails(email);
CREATE TABLE IF NOT EXISTS linked_identities (provider TEXT NOT NULL CHECK (provider IN ('google','zoho','microsoft')), iss TEXT NOT NULL, sub TEXT NOT NULL,
  user_id TEXT NOT NULL, email TEXT, created INTEGER NOT NULL, last_used INTEGER, PRIMARY KEY (provider, iss, sub));
CREATE INDEX IF NOT EXISTS linked_identities_user ON linked_identities(user_id);
CREATE TABLE IF NOT EXISTS oauth_states (state_hash TEXT PRIMARY KEY, provider TEXT NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('signin','link')),
  user_id TEXT, nonce TEXT NOT NULL, verifier TEXT NOT NULL, return_path TEXT, created INTEGER NOT NULL, expires INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0 CHECK (used IN (0,1)));
CREATE TABLE IF NOT EXISTS known_devices (user_id TEXT NOT NULL, device_hash TEXT NOT NULL, label TEXT, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_hash));
CREATE TABLE IF NOT EXISTS qr_logins (token_hash TEXT PRIMARY KEY, poll_hash TEXT NOT NULL UNIQUE, label TEXT, created INTEGER NOT NULL, expires INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting','approved','denied','used')), approver_id TEXT, decided INTEGER);
CREATE TABLE IF NOT EXISTS signin_alerts (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, session_hash TEXT, label TEXT, created INTEGER NOT NULL,
  expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0 CHECK (used IN (0,1)), all_until INTEGER);
CREATE INDEX IF NOT EXISTS signin_alerts_user ON signin_alerts(user_id);
CREATE TABLE IF NOT EXISTS signin_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, user_id TEXT, method TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('ok','wrong_code','not_on_team','expired','refused','alert_signout')), device_label TEXT);
CREATE INDEX IF NOT EXISTS signin_events_ts ON signin_events(ts);
```

All nullable / new tables: the v11 code names none of them, so a code rollback still starts and signs in.

## Interfaces (locked here; later tasks use exactly these names)

```js
// devices.mjs
export const DEVICE_COOKIE = 'bona_dev';
export function deviceLabel(ua)            // 'Chrome on Windows', 'Safari on iPhone', … 'Browser on Device'
export function readDevice(req)            // raw cookie value (43-char base64url) or null
export function deviceCookieValue(raw)     // `bona_dev=…; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=34560000`
export function newDeviceValue()           // 32 random bytes, base64url
export const deviceHash = (raw) => sha256 hex
export function alertMessage({ label, at, link })   // the WhatsApp text
export const isAlertMessage = (text) => boolean
export function createDevices({ db, now })  // → { noteSignIn({ userId, deviceHash, label, sessionHash }) → { alert: null | { token } },
                                            //      alertState(token), alertSignOut(token) → {ok,userId,label}|{ok:false},
                                            //      alertSignOutAll(token) → {ok,userId,n}|{ok:false}, prune(t) }
// signin-log.mjs
export const RESULTS = ['ok','wrong_code','not_on_team','expired','refused','alert_signout'];
export function createSigninLog({ db, now }) // → { record({ userId, method, result, label }), list({ userId, failedOnly, page }) → { rows, more }, lastOk(userId), prune() }
// accounts.mjs
export function cleanEmail(v)               // lower-cased, trimmed, or null
export function createAccounts({ db, team, now }) // → { emailsOf(userId), setEmails(userId, list) → {ok}|{ok:false,error:'bad_email'|'too_many'|'email_taken'},
                                            //      findIdentity({provider,iss,sub}), identitiesOf(userId), link({provider,iss,sub,userId,email}) → {ok}|{ok:false,error:'taken'|'limit'|'no_user'},
                                            //      remove({ userId, key, owner }) → removed row|null, userByEmail(email) → active user|null, touch(...) }
// sessions.mjs
export function createSessions({ db, now }) // → { listFor(userId, currentHash), signOut({ userId, sid }) → hash|null, signOutOthers(userId, currentHash) → n,
                                            //      signOutAll(userId) → n, countFor(userId) }
// oidc.mjs
export const PROVIDERS                      // { google, zoho, microsoft }: { name, label, authUrl, tokenUrl, jwksUrl, userinfoUrl?, prompt? }
export function providersFrom(cfg, overrides) // configured providers only: { key: { …PROVIDERS[key], clientId, clientSecret } }
export class OidcError extends Error { code }
export function createOidc({ db, providers, publicApi, fetchImpl, now, log }) // → { configured(name), begin({ provider, mode, userId, returnPath }) → { state, url },
                                            //      consume({ provider, state, cookieState }) → row|null, exchange(provider, row, code) → { claims, accessToken },
                                            //      verifyIdToken(provider, jwt, { nonce }) → claims, verifiedEmail(provider, claims, accessToken) → email|null, prune(t) }
// qrcode.mjs
export function qrMatrix(text)              // { size, get(x, y) → boolean } (byte mode, ECC M, versions 1-10)
export function qrSvg(text, { margin = 4 }) // '<svg …><path d="…"/></svg>'
export const qrDataUrl = (text) => 'data:image/svg+xml;base64,…'
// qr-login.mjs
export function createQrLogins({ db, team, now }) // → { create({ label }) → { token, poll, expires }, view(token) → row|null, approve(token, user) → bool,
                                            //      deny(token) → bool, collect(poll) → { state: 'in', user } | { state: 'waiting'|'expired' }, prune(t) }
// routes-signin.mjs
export function createSigninRoutes({ db, cfg, team, audit, authenticator, passkeyStore, alerts, sendAlert, fetchImpl, oidcProviders, log, now, kit })
  // → { owns(p), handle({ req, res, url, p, ip, me }), deviceFor(req, res), afterSignIn({ req, res, user, method, device, token }),
  //      recordFailure({ userId, method, result, req }), loginExtras(req) → { providers, qr }, peopleExtras(users), signinsTab(url), adminOwns(p), handleAdmin(ctx, p) }
```

---

### Task 1: Migration v12 and session fields

**Files:** Modify `lib/db.mjs` (MIGRATIONS, SCHEMA_VERSION 12, `createAuthSession`); Test `test/db.test.mjs` (new tests at the end).

- [ ] Write failing tests: (a) a fresh file is v12 and has the seven new tables/columns; (b) a genuine v11 file
  (`migrate(raw, { upTo: 11 })`) with one session row upgrades to v12, keeps the row, and gives it a 24-hex `sid`;
  (c) `createAuthSession(token, { userId, method: 'code', deviceHash: 'h', deviceLabel: 'Chrome on Windows' })`
  stores those, `sid` is 24 hex and unique, `last_used` = now; old call shape (no method) still works.
- [ ] Run `node --test api/test/db.test.mjs` → the new tests fail.
- [ ] Add the v12 migration (SQL above) with a comment block in the file's style; `SCHEMA_VERSION = 12`;
  `createAuthSession` writes `sid = crypto.randomBytes(12).toString('hex')`, `method`, `device_hash`,
  `device_label` (≤ 60 chars), `last_used = now`.
- [ ] Run → pass. Commit "Sign-in v12: session method + device, and the sign-in tables".

### Task 2: auth.mjs — device and method on every way in; audit actions

**Files:** Modify `lib/dashboard/auth.mjs`, `lib/audit.mjs`; Test `test/dashboard-auth.test.mjs` (append).

- [ ] Failing tests: `verify(code, ua, { nonce, device: { hash, label } })` → the session row has method `code` and
  that device; `linkSignIn` / `collect` → method `link`; `sessionFor(id, ua, 'google', { device })` works for
  `passkey|qr|google|zoho|microsoft` and still throws for `'code'`; `check()` moves `last_used` only after 5 min;
  `verify` with a wrong code on a real challenge returns `{ ok:false, error:'bad_code', userId }` (decoy: `userId: null`);
  `AUDIT_ACTIONS` contains the seven new actions.
- [ ] Implement: `startSession(user, ua, t, via, device)` passes `method: via, deviceHash: device?.hash ?? null,
  deviceLabel: device?.label ?? null`; `SESSION_VIAS = new Set(['passkey','qr','google','zoho','microsoft'])`;
  `refuse(error, userId)` keeps the user id on the result only; `check()` runs `UPDATE auth_sessions SET last_used = ?
  WHERE token_hash = ? AND (last_used IS NULL OR last_used < ?)` with `t - 5 min`; `auth.sessionHashOf(token)`.
- [ ] Pass. Commit.

### Task 3: QR encoder (helper agent, independent)

**Files:** Create `lib/dashboard/qrcode.mjs`, `test/qrcode.test.mjs`, `test/fixtures/qr-vectors.json`.

- [ ] Fixture: matrices for 6 strings (1 char … a 120-char URL) made with python `segno` (`segno.make(text,
  error='m', mode='byte', boost_error=False)`, recording version + mask), committed as JSON (rows as '0'/'1' strings).
- [ ] Failing test: for each vector, `qrMatrix(text)` gives the same version and, with the fixture's mask forced
  (`qrMatrix(text, { mask })`), the same modules; the automatic mask choice equals segno's; `qrSvg` is one `<path>`,
  `viewBox` = size + 2·margin, `shape-rendering="crispEdges"`; text over v10-M capacity throws `RangeError`.
- [ ] Implement (Reed-Solomon over GF(256) poly 0x11D, block table for v1-10 M, finder/timing/alignment patterns,
  format info BCH with mask 0x5412, version info for v7+, 8 masks with the four penalty rules).
- [ ] Pass. Commit.

### Task 4: devices.mjs + alert text + inbox guard

**Files:** Create `lib/dashboard/devices.mjs`, `test/signin-devices.test.mjs`; Modify `lib/inbox/ingest.mjs` (one guard), test in `test/inbox-ingest.test.mjs` (append one test).

- [ ] Failing tests: `deviceLabel` for Chrome/Edge/Firefox/Safari/Samsung on Windows/Mac/iPhone/Android/Linux;
  `noteSignIn` first device → no alert; second device → `{ alert: { token } }` (43 chars) and a `signin_alerts` row
  with only its sha256; same device again → no alert; `alertState` read-only; `alertSignOut` deletes exactly that
  session, marks used, sets `all_until = now + 10 min`, second use fails; `alertSignOutAll` deletes all the person's
  sessions only inside the 10 minutes and only once; expired (7 days) fails; `alertMessage` matches
  `isAlertMessage`; ingest refuses a record whose text is an alert message.
- [ ] Implement. Commit.

### Task 5: signin-log.mjs

**Files:** Create `lib/dashboard/signin-log.mjs`, `test/signin-log.test.mjs`.

- [ ] Failing tests: record/list newest first, 100 per page + `more`; filter by person; failed only (`result <> 'ok'`);
  an unknown `result`/`method` is refused (TypeError); `prune` deletes rows older than 90 days and runs at most once a
  day from `record`; `lastOk(userId)`.
- [ ] Implement. Commit.

### Task 6: accounts.mjs + deactivation clean-up

**Files:** Create `lib/dashboard/accounts.mjs`, `test/signin-accounts.test.mjs`; Modify `lib/team.mjs` `deactivateUser`; Test `test/team.test.mjs` (append).

- [ ] Failing tests: `setEmails` lower-cases, trims, refuses bad shapes and more than 3, refuses one used by another
  ACTIVE person (`email_taken`), replaces the list; `userByEmail` finds the active person only, and none when two
  active people share it; `link` refuses an identity linked to someone else (`taken`), a 4th per provider (`limit`),
  an inactive person (`no_user`); `remove` only the person's own unless owner; deactivation deletes the person's
  sessions, passkeys (as before), linked identities, known devices, alert rows, OAuth link states, and sets their
  approved-but-uncollected QR rows to `denied` — one transaction.
- [ ] Implement. Commit.

### Task 7: sessions.mjs

**Files:** Create `lib/dashboard/sessions.mjs`, `test/signin-sessions.test.mjs`.

- [ ] Failing tests: `listFor` returns only that person's unexpired sessions with `sid, method, device_label,
  created, last_used, current`; `signOut` refuses another person's sid; `signOutOthers` keeps the current one;
  `signOutAll` and `countFor`.
- [ ] Implement. Commit.

### Task 8: config + oidc.mjs + fake provider

**Files:** Modify `lib/config.mjs`; Create `lib/dashboard/oidc.mjs`, `test/helpers/fake-oidc.mjs`, `test/oidc.test.mjs`; Test `test/config.test.mjs` (append).

- [ ] Endpoints verified against the live discovery documents on 13 Dec 2026 (Google, Microsoft common v2.0,
  Zoho .com): auth/token/JWKS as the design lists; Zoho userinfo `https://accounts.zoho.com/oauth/v2/userinfo`.
- [ ] Failing tests (design §12): good login; bad / reused / expired state; state not matching the cookie; wrong
  iss / aud (other id, array with a second id) / azp; expired; `iat` in the future; wrong nonce; alg `none`, `HS256`,
  `RS384` refused; unknown kid → exactly one JWKS refetch, and no second refetch within a minute; bad signature;
  Google `email_verified` true / false / missing; Zoho without the claim → userinfo (its `sub` must match);
  Microsoft iss with the token's own GUID `tid` only, `xms_edov` true → email, missing → null; token endpoint not 200 /
  not JSON / no id_token → `OidcError('token')`; `providersFrom` hides a provider missing its id or secret;
  `redacted(cfg).signin` lists names only.
- [ ] Implement `oidc.mjs`: state 32 bytes b64url, nonce 32, verifier 32 (S256 challenge), row keyed by
  sha256(state), 10 min; JWKS cache 1 h, refetch on unknown kid at most once a minute; `crypto.createPublicKey({
  key: jwk, format: 'jwk' })`, RSA ≥ 2048 bits, `crypto.verify('RSA-SHA256', …)`; exchange with `client_secret_post`,
  `code_verifier`, `redirect: 'error'`, `AbortSignal.timeout(10_000)`.
- [ ] Pass. Commit.

### Task 9: qr-login.mjs

**Files:** Create `lib/dashboard/qr-login.mjs`, `test/qr-login.test.mjs`.

- [ ] Failing tests: `create` stores only hashes, 2 min life; `view` null after expiry; `approve` needs `waiting`, not
  expired, an active user; one use; `deny`; `collect` → `in` once (then `used`), `waiting`, `expired` for
  denied/expired/unknown; approve extends a nearly expired row by 30 s so the PC can collect.
- [ ] Implement. Commit.

### Task 10: routes-signin.mjs skeleton + afterSignIn on every existing way in + alert link

**Files:** Create `lib/dashboard/routes-signin.mjs`, `lib/dashboard/render-signin.mjs`; Modify `lib/dashboard/routes.mjs`; Test `test/dashboard-signin-devices.test.mjs`.

- [ ] Failing tests (real routes, spy sender): the login page sets `bona_dev` (HttpOnly, Secure, Lax, Path=/, 400
  days) only when missing; a code sign-in's session row has method `code` + device label; first sign-in ever → no
  alert; a second browser → one WhatsApp to the member's jid matching `isAlertMessage`, sent after the response; a
  failing sender does not stop the sign-in; link, wait and passkey sign-ins carry `link`/`link`/`passkey`; alert
  `GET` changes nothing; `POST` (origin + marker) signs out that session only, audit `alert_signout`; "Sign out all
  my devices" works within 10 min, once; history rows: ok / wrong_code / expired; logs never hold the token.
- [ ] Implement `afterSignIn` (known device → alert after commit via `setImmediate`, history row), `deviceFor`,
  alert routes under `/dashboard/login/alert/<token>[/all]`, masked log path. Wire into `loginVerify`, `linkRoute`,
  `loginWait`, `passkeyLogin`. Commit.

### Task 11: Google / Zoho / Microsoft routes + login buttons

**Files:** Modify `routes-signin.mjs`, `render-signin.mjs`, `render.mjs` (login page); Test `test/dashboard-signin-oauth.test.mjs`.

- [ ] Failing tests: buttons only for configured providers, with `next` carried; unconfigured → 404 on start and
  callback; start sets `bona_oauth` (Path=/dashboard/login/oauth, Lax, 600 s) and 302s to the provider with
  response_type, scope, state, nonce, S256 challenge, `prompt=select_account` (Google, Microsoft); callback: linked
  identity → session (method google), audit `login` via google; owner-typed verified email → link (audit
  `identity_link` via owner_email) + session; unknown → "not on the team" page, no session, audit `oauth_unknown`
  with provider only, history `not_on_team`; inactive person refused; `mode=link` without a session → 302 login;
  with one → linked, back to `/dashboard/account?ok=connected_google`; linked to someone else → refused; provider
  `error` → cancelled page; Zoho `accounts-server` other than .com refused; the state cookie is cleared.
- [ ] Implement. Commit.

### Task 12: QR routes + login panel + login.js

**Files:** Modify `routes-signin.mjs`, `render-signin.mjs`, `render.mjs`, `assets/login.js`; Test `test/dashboard-signin-qr.test.mjs`, `test/dashboard-assets.test.mjs` (append a login.js QR test in its fake-DOM style).

- [ ] Failing tests: `qr/new` needs origin + marker + JSON, sets `bona_qr` (Path=/dashboard/login, 120 s), answers a
  data-URL SVG for `<publicApi>/dashboard/login/qr/<token>`; `qr/wait` without the cookie → expired; phone GET
  signed out → "Sign in on this phone first"; signed in → approve page with the PC's label and time; approve/cancel
  need origin + marker + session; approve → the PC's next wait gets `{ state: 'in' }` + session cookie for the
  approver (method `qr`), once; deny → expired; limits (new 30, wait 400, approve 20 per 10 min); audit `qr_approve`.
- [ ] Implement; login.js starts the QR only when `matchMedia('(min-width: 860px)').matches`. Commit.

### Task 13: My devices (`/dashboard/account`)

**Files:** Modify `routes-signin.mjs`, `render-signin.mjs`, `render.mjs` (NAV, `passkeyList` `account`), `routes.mjs` (passkey remove back target), `assets/app.js`; Test `test/dashboard-signin-account.test.mjs`.

- [ ] Failing tests: signed out → login; the page lists only my sessions with "this device", my Face IDs, my linked
  accounts and Connect links for configured providers; sign out one (own only; another person's sid → 404 and
  nothing changes), sign out others (keeps this one), remove my identity (audit `identity_remove`); every write needs
  origin + marker; staff can use it; NAV shows "My devices".
- [ ] Implement. Commit.

### Task 14: Owner People extras + Sign-ins tab

**Files:** Modify `routes-signin.mjs`, `render-signin.mjs`, `render-team.mjs`, `routes.mjs` (ADMIN_TEAM actions, TEAM_TAB_PATH); Test `test/dashboard-signin-owner.test.mjs`, `test/dashboard-render-team.test.mjs` (tab list now five).

- [ ] Failing tests: People shows per active person: sign-in emails form, linked accounts (Remove), Face IDs,
  "Signed in on N devices", last sign-in and how; save emails (owner only, staff 403, `email_taken` message);
  remove someone's identity; "Sign out everywhere" confirm page (GET reads only) → POST signs them out (audit
  `session_signout`); Sign-ins tab: owner only, newest first, filters person + failed only, 100 per page, Riyadh
  time, "unknown" for no person.
- [ ] Implement. Commit.

### Task 15: Full suite, local run, real browser

- [ ] Full suite with the lock. Fix anything red.
- [ ] Scratch harness on :4730 (fake data, spy WhatsApp, fake OIDC on :4731, rpId localhost), Chrome on :9222 with
  an own context, CDP virtual authenticator; walk: login page (390/1280), QR panel (1280), code step, Google /
  Zoho / Microsoft round trips (known, owner email, unknown), QR approve from a second context, new-device alert
  page, My devices, People extras, Sign-ins tab, Face ID add + sign in. Shots to
  `~/staff-sign-in-2026-12-13/shots/B/NN-what-{390,1280}.png`; check each.
- [ ] Final report.
