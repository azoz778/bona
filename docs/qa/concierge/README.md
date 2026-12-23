# QA — the concierge (Bona's AI assistant)

The widget lives in `src/components/concierge/` (`Concierge.astro` markup, `client.ts` controller, `api.ts` HTTP,
`render.ts` DOM builders) and is mounted for every page by `src/layouts/Base.astro`. It talks to the
concierge API described in `docs/superpowers/specs/2026-09-05-wa-intake-concierge-hero-design.md` §3.

Since PLAN T28 the panel is the chat alone. The browser voice call (the old Call tab, the Retell web SDK) is gone; the
panel head has a **Call us** link (`tel:` site.json `phone.e164`, `data-cta="concierge_tel"`) to Bona's phone line,
which an AI phone assistant answers. The API runs the chat on Retell or, with `BONA_WEB_CHAT_BRAIN=1`, on Bona's own AI
service (services/README.md §1); the widget's contract is the same either way.

Nothing here needs the real API: `scripts/dev/concierge-stub.mjs` answers the whole contract locally.

## Pointing the widget at a local API

```bash
node scripts/dev/concierge-stub.mjs --port 4111     # terminal 1
npm run build && npm run preview                    # terminal 2  (http://localhost:4321)
```

then open

```
http://localhost:4321/?concierge_api=http://127.0.0.1:4111
```

**The override is deliberately narrow.** `?concierge_api=` is honoured only when *both* are true:

1. the page itself is served from `localhost` / `127.0.0.1` / `[::1]` (dev or `npm run preview`), and
2. the target is an `http(s)` URL whose host is one of those same localhost names.

Anywhere else the parameter is ignored *and* any override still sitting in `sessionStorage` is deleted, so a link like
`https://bona.azoz.uk/?concierge_api=https://evil.example` cannot re-point a visitor's chat at someone else's server. A valid override stays sticky for the tab, so it survives the `navigate` action.

For a host where the query parameter is refused (production, a preview deploy), set it by hand in the console — only
the person already at the keyboard can do that:

```js
window.BONA_CONCIERGE_API = 'http://127.0.0.1:4111';   // then reload
```

Otherwise the widget uses `src/data/site.json` → `concierge.apiBase`.

**Content-Security-Policy.** Every page carries a CSP `<meta>` (see `src/components/seo/Head.astro`) whose
`connect-src` names the production API only. `npm run dev` adds `http://localhost:*` / `http://127.0.0.1:*`
automatically; for a *preview* build that must talk to a local API, build with the flag:

```bash
BONA_CSP_LOCAL_API=1 npm run build && npm run preview
```

## The drills

Run each in EN and AR (`/` and `/ar/`), at 375 and 1440.

| # | Drill | What to look for |
|---|---|---|
| 1 | Open the pill | Greeting bubble, quick replies, focus lands in the composer |
| 2 | "show me an apartment" | An inline listing card, image, price, "View →" pointing at a local `/properties/…` path |
| 3 | "show me the houses you represent" | "Opening the page…" note, then a soft navigation; the panel stays open |
| 4 | "talk to a person" | A WhatsApp button carrying the pre-filled message |
| 5 | API unreachable — point at a dead port, e.g. `?concierge_api=http://127.0.0.1:4998` | The calm offline card, composer disabled, WhatsApp link and "Try again" |
| 6 | Expired session — `curl http://127.0.0.1:4111/__stub/expire-next`, then send a message | A new session is opened, the message is resent once, the reply arrives, **no** offline card. The visitor sees ONE line in the chat before the reply ("The assistant restarted and does not remember your earlier messages." / «أُعيد تشغيل المساعد، ولا يتذكر رسائلك السابقة.»). One `404 (Not Found)` line in the console is the drill itself |
| 7 | **Call us** in the panel head | A `tel:` link to Bona's phone line (`+966576267694` today); on a phone it opens the dialler, on a desktop whatever handles `tel:`. No tab, no orb, no microphone prompt, and no request to any Retell or LiveKit host in the network panel |
| 8 | In-site navigation with the panel open, the header's language switch and Back included | The conversation survives and the panel re-opens on the next page; after English → Arabic → English every turn is still there. Leaving the site (`pagehide`) ends nothing on the server; the session expires after two hours without a message |
| 9 | "New conversation" | The log empties, `sessionStorage['bona.chat']` is cleared, a fresh greeting arrives |

### Accessibility

- The closed panel is `inert` **in the server-rendered HTML**, so nothing inside it is focusable before the script binds.
- Desktop (≥ 640 px) is a non-modal drawer: `Tab` may leave it, the page is not `inert`, there is no `aria-modal`. `Esc`
  still closes it and focus returns to the pill.
- Mobile (< 640 px) is a modal sheet: `aria-modal`, `main`/`footer`/header `inert`, body scroll locked, `Tab` trapped.
- **Call us** is an ordinary link in the panel head, in the tab order between the title and the close button.

### State kept in the browser

`sessionStorage['bona.chat']` is `{ v: 1, savedAt, sessionId, items, greeted, quickUsed }`. It is ignored if
the version differs or it is older than two hours, every item is validated before it is rendered, and at most 60 items
are kept. This is disclosed in `src/data/privacy.json` → `ai-concierge`.

There is one saved chat per tab, for both languages. Until 22 Dec 2026 there was one per page language
(`bona.chat.en`, `bona.chat.ar`), and coming back to the first language put its older copy over the live chat. A tab
that still holds such copies: the next page moves the newest one to `bona.chat` and erases both; "New conversation"
erases them too. `scripts/test/concierge-language.test.mjs` runs these cases.

### Expected console noise

Zero console errors, with one exception, deliberate: drill 6 logs one `404 (Not Found)` for `/v1/chat/message` —
that *is* the expired-session drill.

## The website voice call drill (12 Dec 2026)

Needs `BONA_WEB_CALL=1` on the API. Desktop Chrome, a real microphone (or a test Chrome started with
`--use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<question.wav>%noloop`):
1. Open the chat: the bar reads "Talk to our AI now · in your browser" with "or call +966 57 626 7694" under it
   (switch off, no WebRTC or the day's minutes used up: the phone bar instead).
2. Tap it, allow the microphone: Connecting, then the AI greets (AI assistant, a text record is kept).
3. Ask for villas in Al Shati: a card shows under the controls; the timer runs to 5:00; Mute toggles (aria-pressed).
4. End call: the view says "Call ended", the cards go into the chat, and back to the chat after 1.5 s.
5. Server: `journalctl -u bona-api | grep webcall.` shows `webcall.end` with seconds and usd, no `webcall.tamper`;
   `tail -1 ~/bona-data/calls.jsonl` has the masked transcript.
6. Block the microphone: "Microphone blocked" with the phone number; nothing is spent.

## Screenshots

`NN-state-<locale>-<width>.png`:

| Prefix | State |
|---|---|
| `01-cluster` | The floating cluster, panel closed |
| `02-open` | Panel open on Chat with the greeting |
| `03-card` | An inline listing card |
| `04-call-us` | The panel head with its **Call us** link |
| `06-navigated` | After a `navigate` action |
| `07-closed` | Closed again, focus back on the pill |
| `08-fallback` | The API unreachable |
| `09`–`11` | "Ask the AI assistant" entry points on the Contact and listing pages |

## Follow-ups

- The CSP `<meta>` (see `Head.astro`) no longer names any Retell or LiveKit host: nothing on the site calls them since
  the browser call went (PLAN T28; `test/concierge-panel.test.mjs` checks the built pages).
