# The staff dashboard's new look ("Daybook"): design and split into page lanes

Date: 24 Dec 2026. The owner picked the look the same day: "Daybook: light and calm, your day as one line. Plus the photo of the
client's home, and a "Next" button after each reply." English first, with a button for Arabic. Phone first, and good on a computer.

## 1. What stays as it is

Sign-in, roles, every write (`/v1/admin/...`), every rule about who sees what, the page CSP, the service worker, and the old pages.
The new look is a second set of pages under `/dashboard/day`. They read through the same helpers and write through the same routes.

## 2. The switch

- Setting `dashboard_look`: `old` (default) or `new`. It is a choice of look and not one of the 0/1 switches, so it is not in
  `SWITCH_KEYS`, in the `ai_switches` view (no migration) or in Stop everything: it starts and stops nothing.
- `old`: staff see the old dashboard. Only the owner's own account (role owner **and** the number of `BONA_OWNER_JID`) can open
  `/dashboard/day...` and sees the link "New look" in the old menu. Everybody else gets the same 404 as for any unknown page.
- `new`: every signed-in member may open the new pages, and a GET of an old page whose new page is ready goes there (302, query kept).
  `?look=old` on an old address still opens the old page, for one visit.
- It is turned on the Team page, Switches ("The new dashboard"), route `POST /v1/admin/look`: to `new` only by the owner's own account,
  back to `old` by any owner.

## 3. How a page is made

- Server-rendered HTML, like today. Every form works without a script: a plain post with `_dash=1`.
- `day.js` makes it quick: it posts `form[data-day]` as JSON (header `X-Bona-Dash: 1`), shows what happened with Undo where there is
  one, and draws the part `#live` and the menu's counts again from the server, after a change and once a minute while nobody types.
  What must not be drawn again (the Face ID offer, a half-typed reply) stands outside `#live`, or marks itself `data-bona-busy`.
  Forms go out one after the other. The browser never builds a page from data.
- `app.js` (phone alerts, Face ID, the Call button, live refresh) is loaded unchanged.
- CSP is unchanged: styles are in the page, scripts are our own files, photos come from our own address, no web font. The font names
  "Plex Sans" and "Plex Arabic" stand first in the stack; the files and `font-src 'self'` are a separate change with its own review.

### Files

| File (under `services/api/lib/dashboard/day/`) | Holds |
|---|---|
| `look.mjs` | the setting, who may open the new pages |
| `pages.mjs` | the list of pages: key, new address, old address, icon, group, ready or not; `hrefOf`, `newFor` |
| `routes.mjs` | `/dashboard/day...`: language, photo, the page list, 404 |
| `frame.mjs` | the frame: menu, top bar, bottom bar, language, sign out |
| `styles.mjs`, `icons.mjs`, `texts.mjs` | tokens and shared styles, line icons, shared texts in English and Arabic |
| `parts.mjs` | avatar, photo of a home, waiting time, box, empty state, button that posts |
| `photo.mjs` | the photo route |
| `needs.mjs` | who waits for us, in one order; `nextNeed` for the "Next" button |
| `pages/<page>.mjs` | one page: its data, markup, own styles and own texts |
| `../assets/day.js` | the shared script; a page with its own script gets `../assets/day-<page>.js` |

### Links

`hrefOf('chat', leadId)` gives the new page when it is ready and the old one until then. So the menu and every link work from the first
day, and no function is lost while the lanes are open.

### Photos

A client's photo is the photo of the **home they ask about** (`lead.listing_id`, the published listing), never a picture of a person.
Without a listing: a quiet empty tile. `GET /dashboard/day/photo/:listingId` (small) and `/large` go through `lib/thumb-proxy.mjs`: the
address comes from the listing, never from the request. A person is shown by initials. The route gives the first photo only: lane 4 adds
the number of the photo when it builds the gallery. Photos load lazily, because one address may ask the dashboard 240 times a minute.

### Language

`?lang=ar` or `?lang=en` on any new page stores the choice in the cookie `bona_lang` and opens the same page without the parameter.
Arabic: `dir="rtl"`, logical properties only, Latin digits, names and numbers in `<bdi>`.

## 4. Who waits (`needs.mjs`)

One list for Today, the inbox and "Next": chats where the client wrote last or where the assistant handed over to a person; leads
without a chat and without a first reply; missed calls nobody answered since. Order: a visit within 2 hours first, then the longest
wait. Older than 7 days is counted and linked, not listed, so an old lead never hides a client of today.

"Next" never moves by itself. After Send the same chat stays open, the message says who it went to, and the button opens the next one.

## 5. Viewings

Google Calendar decides the time of a booked viewing (`lib/viewing.mjs`). A viewing with `details.booking_id` has no time field and says
so. Only a request without a booking can get another time here, and it then goes back to "to confirm". Confirm sends nothing to the client.
A viewing whose time is past gets a "Done" button, a booked one too: nothing else closes the task, and the calendar event stays as it is.

## 6. Page lanes

One pull request at a time. Each lane owns its page file, its test file and its script, and changes one line in `pages.mjs` (`page:`).

| Lane | Own files | Must keep (old page) |
|---|---|---|
| base | everything in the table above, `pages/today.mjs` | Desk: tasks, waiting list, Face ID offer; the numbers stay on the old Desk until lane 5 |
| 1 Clients + chat | `pages/inbox.mjs`, `pages/client.mjs`, `assets/day-chat.js` | replies, files, voice notes, property picker, handler, assistant on/off, Unsure tab, Not a client, stage, notes, tasks, Call button, phone alerts panel |
| 2 Pipeline board | `pages/pipeline.mjs`, `assets/day-pipeline.js` | the eight stages, counts, search, paging |
| 3 Viewings calendar | `pages/viewings.mjs`, `assets/day-viewings.js` | confirm, cancel, done, new request, the calendar rule of section 5 |
| 4 Listings + search + alerts | `pages/listings.mjs`, `pages/search.mjs`, `assets/day-search.js` | every listing with its leads, search over leads |
| 5 Calls, ad spend, numbers, Team, Setup, My devices | one file each in `pages/` | recordings, delete a call, spend form, all switches with their confirm pages, limits, people, never list, sign-ins, TikTok, Face ID, linked accounts |

When every page is ready the owner looks at them first; then the switch goes to `new`, and he gets the line that turns it back.

Open point for lane 1, before the switch goes to `new`: missed calls stand in the same order as messages for 7 days, so several old ones
can push a client of today behind "more". Decide there how a missed call is put away or when it steps back.

## 7. Tests

Each page: opens for the owner's account while the look is `old`; 404 for staff and for another owner account; opens for staff while it is
`new`; a staff member never sees a lead outside the inbox; every value from a client is escaped; every form posts to an existing route with
the marker; Arabic is `dir="rtl"`; every text exists in both languages. By eye at 390, 834, 1180 and 1440 px in both languages.
