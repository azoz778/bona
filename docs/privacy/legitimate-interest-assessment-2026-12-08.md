# Legitimate-interest assessment: first-party visit records (draft, 2026-12-08)

**Draft prepared for the controller, Abdulaziz Zaidan, to review and keep.** It is not legal advice and is not in force until he
reviews it, corrects it where it is wrong, and signs and dates it below.

- **Why it exists.** The privacy policy (`src/data/privacy.json`, "Legal basis") now relies on legitimate interest
  (PDPL Article 6(4)) for answering enquiries and for "keeping a basic first-party record of visits and of which campaign or page
  led to an enquiry, to run and secure the site and measure our own marketing". The PDPL Implementing Regulations (Article 16)
  require the controller to carry out and document an assessment of the processing and its effect on data subjects' rights and
  interests before relying on that basis. This is that assessment.
  - Confirm the article and paragraph number against the official SDAIA text: the official pages were not reachable when this
    draft was written.
- **Scope.** This covers only what the site sends before any consent choice, or after "Essential only". Optional analytics and
  advertising tags (GA4, Meta, TikTok) and the server-side forwarding to those platforms rely on consent, not on this assessment.
- **Sources.** Everything below is taken from the code as it is on 2026-12-08:
  - `src/scripts/attribution.js`, `src/scripts/tags.js` and `src/scripts/measurement.js`;
  - in `services/api/`: `index.mjs` (`/v1/events`), `lib/events.mjs`, `lib/fanout.mjs` and `lib/db.mjs`.

## 1. Purpose

| Purpose | What it serves |
|---|---|
| Run the site | Know which pages and properties are viewed, so the portfolio and the site can be kept useful. |
| Secure the site | Accept events only from the site's origin, and rate-limit each IP address on `/v1/events`. |
| Measure our own marketing | Link an enquiry (a WhatsApp message carrying the `Ref` code, a form or a call click) to the visit and to the campaign, referrer or page that led to it, so Bona knows which of its own channels produce enquiries. |

## 2. The data

**Sent from the browser.** Records go to Bona's own API (`/v1/events`). Each record holds:
- **The event:** its name, from a fixed list (page view, listing view, gallery, tour, video, brochure, WhatsApp/call click, form,
  consent change, concierge, map, enquiry), and the time.
- **Identifiers:** a random visitor id, a 30-minute session id and a short `Ref` code.
- **Where on the site:** the page path, the language and the listing id.
- **Event details:** only the `cta`, `form`, `tab`, `analytics` and `ads` fields.
- **Where the visit came from:** first and last touch. These are the landing path, the referring host (never the full referrer
  URL), the `utm_*` campaign tags and advertising click ids (`gclid`, `fbclid`, `ttclid` and similar) taken from the landing URL.
- **Advertising-platform browser ids:** a random id in Meta's `_fbp` format, made in the browser, and any `_fbc`, `_ga`, `_scid`
  or `_ttp` cookie values already present.
- **The visitor's consent flags.**

**Added by the server.** The server stores, next to each event and session:
- the IP address;
- the user agent;
- the country Cloudflare reports.

**Not collected here.** Names, phone numbers and message text are not part of these records. They arrive only if the person
enquires, and then under the enquiry basis.

## 3. Necessity

- **Basic measurement.** Without a first-party record Bona cannot tell which pages and campaigns lead to enquiries. Before
  consent, no third-party tool collects this.
- **The `Ref` code.** It is the only way to connect a WhatsApp enquiry to the visit it came from.
- **IP address.** The rate limit needs it at the time of the request.
- **Points to review.** Whether these need to be **stored**:
  - the IP address, user agent and country with every event and session row;
  - the Meta-format browser id, before consent.

## 4. Balance against the visitor's rights and interests

**For the processing:**
- The data is not sensitive.
- The ids are random, not names.
- The records stay with Bona; they are not forwarded to advertising or analytics platforms without consent.
- A visitor to a broker's website can reasonably expect the broker to count visits and see which advert brought them.

**Against it:**
- The records are collected before any choice, and "Essential only" does not stop them; the policy says this plainly.
- IP address and click ids are personal data.
- The server keeps the records with no automatic deletion.

**Draft view:** acceptable, if the safeguards below are kept and the open points in section 6 are closed.

## 5. Safeguards the code and the policy have today

- **Disclosure.** The policy states the processing, including that it happens before consent ("What this website collects").
- **Browser storage before consent.** The state lives only in session storage and ends with the tab. There is no `bona_id`
  cookie and no local storage until analytics or advertising is accepted.
- **No third-party tags before consent.** Nothing from Google, Meta, Snap or TikTok loads until the matching consent
  (`tags.js`).
- **Server forwarding needs consent.** Server-side forwarding to GA4 needs analytics consent. Forwarding to ad platforms needs
  advertising consent under the default setting.
  - `BONA_FANOUT_REQUIRE_CONSENT=0` would lift that for Meta and Snap. Keep it unset.
- **Minimisation.**
  - Only the listed events and fields are accepted.
  - Strings are cut to 300 characters and an event body to 8 KB.
  - The referrer is kept as a host only.
  - Cookies are never sent with the request (`credentials: 'omit'`).
- **Security.** Events are accepted only from the site's origin and are rate-limited per IP.
- **Off where it should be.** Measurement is off on the dashboard, on non-production hosts and in test mode.
- **Rights.** Rights requests go through WhatsApp under "Your rights", including deletion of enquiry and related records.

## 6. Open points for the controller

1. **Retention.** Set a retention period for `events` and `sessions` rows and make the server enforce it.
   - The transfer risk assessment (`docs/compliance/pdpl-transfer-risk-assessment.md`) says analytics events are kept 13 months.
   - The code does not delete them automatically today.
2. **IP address.** Decide whether to keep it with every stored row, or keep it only for the rate limit and drop or truncate it
   at storage.
3. **Visitor opt-out.** Decide whether to offer an opt-out from first-party visit records, beyond asking for deletion.
4. **Review.** Review this assessment when the tracking code changes, and at least once a year.

## Sign-off

| Reviewed by (controller) | Decision | Date |
|---|---|---|
| Abdulaziz Zaidan | | |
