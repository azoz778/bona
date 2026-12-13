# Easy staff sign-in for TK, More, Bona and the TK staff app — design

Date: 13 Dec 2026. Owner decisions: 13 Dec 2026 (question dialogs + "Perfect, go ahead, start building").
Base: Bona's sign-in (PR 152, live d688a49), spec `bona: docs/superpowers/specs/2026-12-13-team-v2-and-easy-sign-in-design.md`
(§2 tap link + number approve, §3 passkeys). This design reuses that spec. Where it says "as Bona", copy Bona's
behaviour and Bona's tested code, adapted to the repo.

## 0. Shape of the work

Four builds at the same time. Each: own git worktree, own branch, ONE pull request, one CI run, ONE review at the end
(Claude + Codex with one brief, sign-in = Codex needed), then deploy.

| Build | Repo | Live address | Branch |
|---|---|---|---|
| T  TK dashboard | `tk` (Express, Supabase) | https://dashboard.azoz.uk | `feat/easy-sign-in` |
| M  More staff pages | `a2z-more` (core: Fastify + TS + Postgres) | https://team.morerentcar.com | `feat/easy-sign-in` |
| B  Bona dashboard | `bona` (bona-api, SQLite) | https://api.bona-real-estate.com/dashboard | `feat/easy-sign-in` |
| A  TK staff app | `tk`, folder `tk-mobile` (Expo) | APK (EAS preview) | `feat/app-easy-sign-in` |

A uses T's new endpoints (§10). A merges after T is live. The TK customer app (`tk-estates-web/app`, Play
`com.tkestates.app`) has no sign-in and is NOT touched.

Owner choices (do not ask again):
- Account buttons: Google, Zoho (work mail of TK and More is Zoho), Microsoft. No Apple.
- Places: TK dashboard, More staff pages, Bona, TK staff app.
- TK password stays as one option (small link). TK's authenticator-app step (TOTP, `auth-2fa.js`) stays for people
  who have it on.
- Look: Bona's layout, each company in its own colors and logo (TK dark + gold, More its Rosso staff look, Bona as now).
- Linking: both ways (owner types a person's email; the person connects an account after signing in).
- Extras: QR sign-in on the PC, new-device WhatsApp alert, My devices page, sign-in history for the owner.
- Session: 30 days everywhere.
- More's sign-in apps (Google/Microsoft/Zoho registrations) are under the owner's A2Z accounts for now.

## 1. The sign-in screen (T, M, B)

One page, in this order (each repo keeps its languages: TK and More Arabic + English as now, Bona English):

1. Logo + company name.
2. "Your WhatsApp number" + **Send me a code** (main button).
3. **Sign in with Face ID or fingerprint** (hidden when the browser has no `PublicKeyCredential`).
4. A thin "or" line, then **Continue with Google**, **Continue with Zoho**, **Continue with Microsoft**: each shown
   only when that provider is configured (§4.1). Plain buttons with the provider's small mark (inline SVG, no CDN).
5. PC only (wide screen ≥ 860 px): a QR panel to the side: "Scan with your phone to sign in" (§5). Hidden on phones.
6. TK only: a small link **Sign in with password** that opens today's username + password form (and today's 2FA step).

The code step is as Bona (code field, the 2-digit number for the link on another device, Face ID button, Send
another code). All messages stay generic (same answer for staff and unknown numbers). The page works without JS for
the code path; Face ID, QR and the waiting poll need JS (`login.js`, same origin, CSP `script-src 'self'`).

## 2. WhatsApp code, tap link, number approve

- B: has it. No change except §6-§9 hooks.
- M: has codes (`core/src/auth/*`). Add, as Bona §2: one-time link in the code message (32 random bytes, only its
  sha256 stored, same challenge row, same 10 min life, same `used` flag), GET link = page with one button only,
  POST acts; same browser → session; other browser → pick 1 of 3 numbers, the waiting code page polls and signs in.
  Keep More's own rules (decoys, answer-time floor, locks, PDPL: no phone numbers or codes in logs/audit).
- T: NEW. Staff get a WhatsApp number field (`employees.phone_e164` if there is none; owner fills it on the team
  page; E.164, unique among active staff). Codes go from TK's company WhatsApp (`webhook.js sendWhatsAppMessage`).
  Copy Bona §2 completely: decoy challenge for unknown numbers, same answer and timing, per-number and per-IP limits,
  6-digit code, 10 min, 5 tries, link + number approve + waiting poll. The break-glass env admin (`DASHBOARD_USERNAME`)
  stays password-only.

## 3. Face ID / fingerprint (passkeys)

As Bona §3 (copy Bona's `webauthn.mjs` and its test vectors; table `passkeys`; at most 10 per person; signCount rule;
UV required; ES256 + RS256). rpId = the dashboard host: `dashboard.azoz.uk`, `team.morerentcar.com`,
`api.bona-real-estate.com` (as now). Offer card "Use Face ID next time" on the first page after sign-in while the
person has no passkey. Manage on My devices (§8) and on the owner's People page.

## 4. Continue with Google / Zoho / Microsoft (OpenID Connect)

### 4.1 Config
- Env per provider: `SIGNIN_GOOGLE_CLIENT_ID` / `SIGNIN_GOOGLE_CLIENT_SECRET`, `SIGNIN_ZOHO_…`, `SIGNIN_MICROSOFT_…`.
  Missing → button hidden and its routes answer 404. Never log or show the secret.
- Endpoints are fixed in code (verify each against the live discovery document when building and note the date
  in a comment; no runtime discovery except JWKS):
  - Google: auth `https://accounts.google.com/o/oauth2/v2/auth`, token `https://oauth2.googleapis.com/token`,
    JWKS `https://www.googleapis.com/oauth2/v3/certs`, iss `https://accounts.google.com` or `accounts.google.com`.
  - Microsoft (personal + work accounts): `https://login.microsoftonline.com/common/oauth2/v2.0/authorize` and
    `/token`, JWKS `https://login.microsoftonline.com/common/discovery/v2.0/keys`; iss must equal
    `https://login.microsoftonline.com/<tid>/v2.0` with `<tid>` = the token's own `tid` (GUID form only).
  - Zoho (US data centre, where TK and More mail is): `https://accounts.zoho.com/oauth/v2/auth`, `/oauth/v2/token`,
    JWKS `https://accounts.zoho.com/oauth/v2/keys`, iss `https://accounts.zoho.com`. Other Zoho data centres: refused.
- Redirect URI (one per provider, exact): `https://<host><login-base>/oauth/<provider>/callback`
  (T `/login/oauth/…`, M `/admin/login/oauth/…`, B `/dashboard/login/oauth/…`).

### 4.2 Flow
- `GET <login-base>/oauth/<provider>/start?mode=signin|link` → new state (32 random bytes), nonce (32), PKCE verifier
  (S256). Stored server-side (row: state hash, nonce, verifier, provider, mode, user id when mode=link, return path,
  expires 10 min, used) and bound to this browser by an HttpOnly Secure `SameSite=Lax` cookie with the state, Path =
  the oauth base (Lax: the callback is a top-level cross-site GET). mode=link needs a signed-in session (else 302
  login). Redirect to the provider: `response_type=code`, `scope=openid email profile`, state, nonce,
  `code_challenge`, `code_challenge_method=S256`, `prompt=select_account` (Google, Microsoft).
- `GET …/callback?code&state` (or `error`) → state must match the cookie and an unused, unexpired row (constant-time
  compare; mark used first). Swap the code at the token endpoint (POST, `client_secret_post`, `code_verifier`,
  10 s timeout, `redirect: 'error'`, check HTTP 200 + JSON). Check the `id_token`:
  - alg RS256 only (refuse none / HS* / anything else), `kid` in the provider JWKS (cache 1 h; on an unknown kid
    fetch once more, at most once per minute), signature, iss (above), `aud` = our client id (string or array with
    only ours; `azp` if present = ours), `exp` > now − 60 s, `iat` ≤ now + 60 s, nonce = the row's nonce.
  - Identity key = (provider, iss, sub). Microsoft: iss includes the tenant, so the key is unique.
- Who it is, in this order:
  1. A linked identity → that person, if active.
  2. mode=link → link the identity to the signed-in person (the row's user id; the person must still be active and
     the session still valid). One identity belongs to one person only (refuse if linked to someone else). At most
     3 identities per provider per person. Audit `identity_link`. Back to My devices with "Google connected".
  3. A **verified** email equal (lower-case, exact) to a sign-in email the owner typed for an active person → link
     the identity to that person (audit `identity_link` with `via: 'owner_email'`), then sign in.
     Verified = Google `email_verified === true`; Zoho `email_verified === true` (if Zoho does not send the claim,
     read it from Zoho's userinfo endpoint; no claim = not verified); Microsoft only when the token has
     `xms_edov === true` (request it as an optional claim in the app registration); otherwise not verified, and
     the person connects Microsoft once from My devices.
  4. Else → page "This account is not on the team. Ask your manager to add it." No session. Audit `oauth_unknown`
     (provider only; no email, no sub stored).
- Sign-in OK → session (§6), new-device check (§7), audit `login` with `via: 'google'|'zoho'|'microsoft'`, go to
  the saved return path (same-site path only) or the home page.
- Owner's People page: per person up to 3 "sign-in emails" (unique across active people); linked accounts with
  Remove. My devices: Connect / Remove for the person's own accounts.
- Turning a person off deletes their sessions, passkeys, linked identities, known devices and open QR/alert tokens
  in the same transaction.

## 5. QR sign-in on the PC

- The login page on a wide screen calls `POST <login-base>/qr/new` (same origin + marker header) → new row: token
  (32 random bytes, sha256 stored), browser binding (HttpOnly cookie with a random poll secret, Path = login base),
  device label from User-Agent (e.g. "Chrome on Windows"), created, expires in 2 minutes, state
  `waiting|approved|denied|used`. The answer has the QR as inline SVG made on the server (npm `qrcode` or a vendored
  encoder; no outside service) for the URL `https://<host><login-base>/qr/<token>`. The page shows it and makes a
  new one every 2 minutes while the page is open.
- The PC polls `POST <login-base>/qr/wait` every 2 s (poll secret cookie). `approved` → mark `used`, make the
  session for the approver, set the cookie, answer `{ state: 'in', next }`. `denied`/expired → the page shows a new QR.
- The phone opens `GET <login-base>/qr/<token>` (camera app):
  - Not signed in on the phone → "Sign in on this phone first, then scan again." with a sign-in link (return to here).
  - Signed in → page: "Sign in on the computer? <Chrome on Windows>, asked at 21:40. Approve only if you are looking at
    that screen yourself right now." Buttons **Approve** and **Cancel** (both POST, same origin + marker + session).
- Approve: row `waiting` + not expired + approver active → `approved` with approver id. Audit `qr_approve`.
  Cancel → `denied`. One use. Limits per IP: `qr/new` 30 per 10 min, `qr/wait` 400 per 10 min, approve 20 per 10 min.

## 6. Sessions: 30 days

- T: session life 30 days for the cookie and for app Bearer tokens (`Max-Age`, HMAC expiry); every new session
  gets an `active_sessions` row (revocable) with user, method, device id hash, device label, created, last used.
  M: `SESSION_ABSOLUTE_HOURS` 12 → 720 (30 days); check any idle limit and keep it ≥ 7 days. B: already 30 days.
- Method values: `code`, `link`, `qr`, `passkey`, `google`, `zoho`, `microsoft`, `password` (T), `app` (A).

## 7. New-device alert

- Device cookie (`<brand>_dev`): 32 random bytes, HttpOnly, Secure, SameSite=Lax, Path=/, 400 days. Set when the
  login page is opened without it. Server keeps `known_devices(user_id, device_hash, label, first_seen, last_seen)`.
  The TK app sends an install id (random, kept in secure store) as its device id.
- Each sign-in: device not known for that person → add it. If the person already had another known device (not
  their very first sign-in) → WhatsApp to the person's own number: "New sign-in to <Brand> dashboard: <Chrome on
  Windows>, <13 Dec 21:40 Riyadh>. Not you? Tap to sign it out: <link>". Link token 32 bytes (sha256 stored), 7 days,
  one use. GET = page with a button only; POST → sign out that session, audit `alert_signout`, then offer
  "Sign out all my devices" (POST, same token, valid 10 more minutes).
- Sending is after the sign-in commits and never blocks or fails it. A person without a WhatsApp number gets no
  alert (logged). B sends from Bona's number, M from More's code sender, T from TK's number.

## 8. My devices (every person)

- Page: T `/account/devices`, M `/admin/account/devices`, B `/dashboard/account`, linked from the menu.
- Shows: active sessions (device label, how signed in, signed in at, last used, "this device"), **Sign out** per row,
  **Sign out all other devices**; Face IDs (label, added, last used, Remove, "Add Face ID on this device"); linked
  accounts (provider + email shown at link time, Remove) and **Connect Google / Zoho / Microsoft** for the
  configured ones. All changes are POST with same origin + marker; a person only touches their own things.
- Owner People page, per person: sign-in emails (edit), linked accounts (Remove), Face IDs (Remove), active
  session count + **Sign out everywhere** (confirm page), last sign-in and how.

## 9. Sign-in history (owner only)

- Page/tab: time (Riyadh), person (name, or "unknown"), how, result (signed in / wrong code / not on team / link
  expired / refused / signed out by alert), device label. Filters: person, failed only. Newest first, 100 per page.
- From the audit log (add the needed actions) or a new `signin_events` table. Keep 90 days: a daily cleanup deletes
  older rows. M: no phone numbers and no raw IPs (use its `ipHmac`), as its PDPL rule says.

## 10. TK staff app (A) — uses T

- T adds: the login page accepts `?app=1&state=<s>&challenge=<S256 b64url, 43 chars>`, keeps them in the login
  browser's state (cookie, 10 min). After ANY successful sign-in in that browser it does not end on the dashboard:
  it makes a one-time app code (32 bytes, sha256 stored, 2 min, bound to challenge + state + user) and redirects to
  `tkestate://auth?code=<c>&state=<s>`. New `POST /api/mobile/exchange {code, verifier, installId}` → code unused
  + unexpired + `S256(verifier) === challenge` → mark used, return the same Bearer token as `/api/mobile/login`
  (30 days, tracked session, method `app`, device = installId hash). Limits 20 per 10 min per IP.
- A: login screen gets one main button **Sign in** (`expo-web-browser` `openAuthSessionAsync` to that URL; state +
  verifier made with `expo-crypto`), keeps "Sign in with password" (today's form). Checks the returned state.
  After sign-in: "Unlock with fingerprint / Face ID?" (`expo-local-authentication`); token stays in
  `expo-secure-store`; when on, the app asks for the fingerprint on open; fail → locked screen with Try again and
  Sign out. New EAS preview build, version bump.

## 11. Provider registrations (Claude, in the shared browser)

- Google Cloud: one project per company ("TK staff sign-in", "More staff sign-in", "Bona staff sign-in") so the
  consent screen shows the company name; External, scopes `openid email profile` only, published (these scopes need
  no Google review); one Web client each with its one redirect URI.
- Microsoft Entra: one app registration per company, "any organizational directory and personal Microsoft
  accounts", one Web redirect URI, a client secret (24 months; note the end date in the vault notes), optional ID
  token claim `xms_edov`.
- Zoho API console: one Server-based client per company, its redirect URI.
- Secrets → 0600 files in `~/.secrets/` (vault picks them up), then into each server's env at deploy. Buttons stay
  hidden until their secrets are set, so code can ship before registration.

## 12. Tests

- A fake OIDC provider inside the tests (own RSA key, JWKS, token endpoint): good login; bad/reused/expired state;
  wrong iss/aud/azp; expired; future iat; wrong nonce; alg none and HS256 refused; unknown kid → one refetch;
  unverified email does not match; Microsoft without `xms_edov` does not match by email; link mode needs a session;
  identity linked to someone else refused; inactive person refused; unknown account page; provider not configured → 404.
- QR: expiry, one use, deny, approve needs a session, the poll gets the session once, binding cookie required.
- Devices: alert only on a new device and not on the first ever; GET link changes nothing; POST signs that session
  out; sending failure does not block sign-in. My devices: own sessions only; sign out others.
- Sessions 30 days. History rows + 90-day cleanup. App code exchange: wrong verifier, reuse, expiry.
- Every existing access test stays green.
- Real Chrome check (local, fake data, CDP virtual authenticator for Face ID, the fake OIDC provider): every screen at
  390 px and 1280 px → `~/staff-sign-in-2026-12-13/shots/<T|M|B>/`.

## 13. Review and shipping

- Per build: `codex-review --template` brief, filled; same brief to the Claude reviewer and to Codex
  (`codex-review -b … -r origin/<main>...HEAD -C <worktree>`), Codex FIX triaged by an Opus reviewer, max 2 rounds,
  bar = HIGH or realistic MEDIUM. `fpr create`, CI green, verdicts on the head, merge by fpr.
- Deploy: T → TK green-CI deploy (~12-15 min after merge); B → `deploy.sh` on the VPS; M → its deploy runbook.
  Migrations only add. Rollback = revert the merge commit + deploy. A → EAS preview APK after T is live.
- Then the owner tries each way in on their phone and PC.

## 14. Not in scope

Apple sign-in; customer sign-in; the TK customer app; Zoho data centres other than .com; SMS codes.
