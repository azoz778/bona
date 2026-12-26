# Daily TikTok and LinkedIn posts (browser publisher)

One TikTok video and one LinkedIn Page post on each property day (Sunday, Tuesday and Thursday
since 2026-12-08), fully automatic, posted through Bona's own Windows Chrome (CDP `:9230`), which
is logged in to both accounts. Owner decision 2026-10-20: same approved Saudi property register as
Instagram/Facebook (under the 2026-10-05 ad-licence waiver), no per-post approval. Since
2026-10-21 a property on every posting day, with licence-free education only when no property is
eligible. Owner decision 2026-12-08: property posts three a week on every channel (the property
policy's `days`); videos will take Mon, Wed and Sat; Friday rests.

| | TikTok `@bonarealestatesa` | LinkedIn Page "Bona \| بونا" (company 145349037) |
|---|---|---|
| When (Riyadh) | Sun, Tue, Thu 21:45, retries 22:15, 22:45 (window 21:30–23:30, after Isha); the timer fires daily | Sun, Tue, Thu 09:30, retries 10:00, 10:30 (window 09:00–12:00); the timer fires Sun–Thu |
| Media | a 9:16 silent reel rendered for TikTok | its own JPEGs (never the Instagram/Facebook files) |
| Caption | Arabic-led, one short English line, hashtags incl. `#عقارات_جدة #جدة #بونا` (≤ 2,200) | English-led, Arabic title and advertiser line, ≤ 5 hashtags (≤ 3,000) |
| Ledger | `~/bona-data/tiktok/published.jsonl` | `~/bona-data/linkedin/published.jsonl` |

Why a browser: TikTok's Content Posting API publishes private-only until an app audit, and
LinkedIn's posting API needs partner approval.

## Bona's own Chrome (`:9230`)

Both accounts are logged in in a Chrome that only this publisher drives:
`ops/systemd/bona-chrome.sh` starts it (profile `C:\Users\ASUS\AppData\Local\bona-social-chrome`,
CDP `http://localhost:9230`, a normal visible window started minimised, with the no-throttling
switches so a minimised window keeps rendering). The unit sets `BONA_CDP_URL=http://localhost:9230`
and `BONA_CHROME_ENSURE=…/ops/systemd/bona-chrome.sh`, so a run starts it when it is not running
(after a reboot, say). DevTools listens on 127.0.0.1 without `--remote-allow-origins=*`, so no web
page can open a DevTools socket to this profile. Each tab the publisher opens turns on CDP focus
emulation (`Emulation.setFocusEmulationEnabled`): in a real, minimised window `document.hasFocus()` is
false, which most likely made TikTok's caption editor drop 16 of 574 characters in the 2026-11-11
dry run. The window is never raised.

Until 2026-11-08 the publisher used the shared automation Chrome on `:9222`
(`~/.claude/scripts/chrome-debug.sh`). Other bots browse with that one (LinkedIn job search and
applications) and it runs headless (user agent `HeadlessChrome`). On 2026-11-08 LinkedIn served it
a Cloudflare "Sorry, you have been blocked" page and TikTok had logged it out and showed a captcha.
Never point the publisher back at it.

Log in (once, and whenever a run reports `not logged in`):

```bash
bash ~/bona-publish/ops/systemd/bona-chrome.sh show https://www.tiktok.com/login     # @bonarealestatesa
bash ~/bona-publish/ops/systemd/bona-chrome.sh show https://www.linkedin.com/login   # a Page admin of company 145349037
```

## Monitoring (Uptime Kuma → owner's Telegram)

Push monitors "Bona daily post — tiktok" and "Bona daily post — linkedin" (next to — instagram /
— facebook), created with `ops/systemd/add-browser-monitors.py`; their push URLs are secrets in
`~/bona-data/daily/heartbeat-<channel>.url` (0600, never logged). Each live run reports
(`browserBeat()` in `browser-publish.mjs`, same rules as `heartbeatFor()`):

- **up** on a publication or "already published today" (also from an `--any-time` run), and on
  every run of a day with nothing due (`off-day`: TikTok Fri; LinkedIn Mon, Wed; `video-manual`: a
  video day on a channel taken out of the video policy's `autoPublish`) — unless the channel is blocked: while an earlier post is uncertain or the ledger ends
  in a torn record, an off-day run fails `uncertain` exactly as a property-day run does and
  reports **down**, so an open incident is not cleared before it is settled. A failure that only
  a posting attempt can see (a logged-out browser) shows on the next property day;
- **down at once** while the channel is blocked by an `uncertain` post (no retry can clear it; also
  from an `--any-time` run);
- **down when the day's last run has no post** (also a video day with no approved video,
  `skipped-no-approved-video`): a run that ENDED at or after the last timer time
  (`CHANNELS.<channel>.lastRun`: TikTok 22:45, LinkedIn 10:30 — the timers' last `OnCalendar`, a test
  keeps them equal). A run still going at that time absorbs the timer's start, so it is the last
  one; a missed earlier run caught up late (`Persistent=true`) that ends before it is not. The same rule covers
  missing modules: when `ensure-deps.sh` could not repair `node_modules` and sharp does not load, a run with a post due
  posts nothing, records nothing in the ledger, and the last one reports "its modules do not load and the self-repair
  (ensure-deps.sh) did not help" (a paused, rest or already-posted day stays up);
- nothing for dry runs, or for any other outcome of a run started outside the channel's window or days.

The monitors are created paused. Start them once the channel is posting:
`uv run --exclude-newer 2026-10-09 --with uptime-kuma-api==1.2.1 python3 ops/systemd/add-browser-monitors.py --resume`
(with `ssh -f -N -L 13010:127.0.0.1:3010 hermes-vps` open); re-running it only rewrites the URL files.

Backstops when no run reports at all: TikTok 26 h, LinkedIn 76 h (Thursday 09:30 → Sunday 10:30 is
73 h). A missing URL file or a failed push is logged and never changes the run's outcome. Before
2026-11-08 there were no monitors for these two channels: the 2026-10-21 posts went `uncertain` and
both channels sat blocked for 18 days with the alerts only in `<channel>/alerts.jsonl`.

## What gets posted

`scripts/social/browser-publish.mjs <tiktok|linkedin>` picks one item per channel per property
day (`lib/browser-daily.mjs`), and on TikTok one approved voiced video per video day:

- **Video days** (Mon, Wed, Sat: `marketing/video/policy.json` `days`; PR-3a,
  `docs/video-publishing.md`). TikTok is in the video policy's `autoPublish`, so it posts the oldest
  approved video not yet posted on TikTok. It reads no catalogue and renders nothing: the approved
  MP4 is uploaded byte for byte (the work copy and the staged copy are hash-checked). The caption is
  the approved one: the Arabic title line leads, then the Arabic and English blocks, then the tags,
  at most 2,200 characters. The Arabic title is the binding evidence. The confirmation polls Studio
  for up to 10 minutes (property: 6). The ledger line has `kind:"video"`, `itemId` and `mp4Sha256`.
  With no usable approved video the run records `skipped-no-approved-video` once and exits 0. A
  channel taken out of `autoPublish` returns `video-manual` on a video day, through the same
  unlocked check as an off day. `--kind video --any-time` posts a video by hand on any day.

- **Property days only** (owner, 2026-12-08). The property policy's `days` (`["sun","tue","thu"]`)
  holds here too. On any other day that is not a video day a run stops right after the window check and one unlocked
  read of the ledger, before the lock and the catalogue, logs
  `<channel>: not a property day (Riyadh Mon); no post` and returns `off-day`; there is no
  education fallback that day. If that read shows the channel blocked (an `uncertain` post, or a
  torn last record) the run takes the lock and does exactly what a property-day run does: a torn
  tail gets its repair marker, and the run fails `uncertain` with the usual alert, so the
  reconciliation below applies unchanged; it still never reaches the catalogue. LinkedIn also keeps its own
  Sun–Thu rule, so it posts Sun, Tue and Thu. `--any-time` ignores the day as it ignores the window.
- **Property on every posting day** (owner, 2026-10-21: "posting properties all the time"; until
  then property on odd days and education on even days). Education is only the fallback when no
  property is eligible; if neither has anything, the run records `skipped-nothing-eligible` once
  and exits 0.
- **Property:** the live `social-catalogue.json` and `marketing/daily/property-reviews.json`
  through the same `chooseProperty()` / `eligibility()` as the Instagram/Facebook daily posts:
  fingerprinted listing facts, the advertiser fingerprint, approved frames, the review's
  `captionSha256`, the review age, the policy scope and the policy's `repeatDays` (14 Riyadh calendar days, read through
  `policyRules()`, the same value Instagram and Facebook use), counted **per channel** (TikTok and
  LinkedIn have their own ledgers). Never-posted first, then least recently posted on that channel. The catalogue is
  read again just before upload; a changed listing stops the run before anything is sent. If the
  catalogue is unavailable or stale, property is off for that run and education is used.
- **Captions** are built from the reviewed copy itself (`reviewedCopy()`, checked against the
  review's `captionSha256`), so the disclosures are the Instagram ones: price disclaimer, viewing
  or off-plan disclaimer, `المعلن … · فال 1100313556 · phone`, the ad-licence line once a listing
  carries a number, the render note for developer renders, and the photo note when set.
  `refuseText()` runs on every caption (no `{{AD_LICENCE}}`, never «تقييم مجاني»).
- **Education:** the reviewed daily-pack notes in `marketing/daily/content.json`, then the
  education cards in `lib/editorial.mjs` (minus `edu-ad-licence`, which explains the per-ad licence
  the waiver does without). Oldest-unposted-first per channel; an item repeats after 28 days.
- **Media, never the same file on two platforms:** TikTok property reels come from
  `make-reel.mjs --listing-json … --frames …` with the approved frames in this post's order and the
  advertiser/FAL pair on the closing card (no placeholder); TikTok education is a slideshow of
  the 1080x1920 cards. LinkedIn property images are the approved frames re-encoded at 1200 px with
  a small BONA mark. A listing approved padded to 4:5 (`"fit": "pad-4x5"`,
  docs/daily-property-publishing.md) gets a reel rendered with `--fit pad` from the source photos
  (each whole on a 9:16 ink canvas, no cover crop) and LinkedIn images re-encoded from the padded
  files without a second mark; both hashes of every frame are checked first. A land listing's plot
  cards go into the reel whole and still (`--fit pad --plain`: no Ken Burns move, no hook or lower
  third, which would cover the card's own text) and to LinkedIn re-encoded. A padded reel has no Ken
  Burns move either: each frame stays whole on its 9:16 canvas (`lib/reel-motion.mjs segmentFilter`).
  If a property's reviewed media is unavailable or changed before the intent record, the run logs it
  to `<channel>/alerts.jsonl` (`media-fallback`) and renders the next candidate, up to three; the
  spacing rule (no same family on consecutive days) applies as on Instagram. LinkedIn education uses the dark 1080x1350 card variant (Instagram had the
  light 1080x1350, Facebook the 1080x1080). Reels are silent by design.
- **Repeats look different:** a listing's second and later posts on a channel use another cover
  and frame order of the same approved frames (`pickFrames()`, the rule in
  docs/daily-property-publishing.md: never the sequence last posted on this channel),
  so TikTok gets a freshly rendered reel and LinkedIn re-encodes the frames in that order. The
  caption stays the reviewed one. The order is logged and written as `frameOrder` and `images` on
  the `intent` / `published` lines. A hand-written `published` line (see below) must carry
  `listingId`, and `frameOrder` if known.

## How a run goes

1. Outside the channel's window (or on a Friday/Saturday for LinkedIn) it does nothing.
2. Lock `~/bona-data/<channel>/.publish.lock` — dry runs too, since a dry run discards drafts.
   It is a kernel lock: `flock(LOCK_EX|LOCK_NB)` held on an open file descriptor for the whole run
   (taken with util-linux `flock` on our own fd; under the unit, ExecStart takes it on fd 9 and
   node verifies `BONA_LOCK_FD=9` is that file and holds the lock). The kernel releases it when the
   process ends or is killed, so there is no stale lock, takeover or token; the file's contents mean
   nothing. Read the ledger strictly (see below).
3. Choose, build the caption, render media into `~/bona-data/<channel>/assets/<date>/<item id>/` (a fallback candidate gets its own, the failed one's is removed), copy it to
   `C:\Users\ASUS\AppData\Local\bona-social-upload\<run>\` (the Windows Chrome cannot read WSL paths).
4. Open **our own tab** (`PUT /json/new`), never touching other tabs; closed at the end.
5. Identity first. TikTok: *Edit profile* on `@bonarealestatesa` and TikTok's own session
   endpoint (`/passport/web/account/info/`) must say `bonarealestatesa`. LinkedIn: the composer
   actor is read inside the share modal (its name and its logo's image asset id) and must match
   LinkedIn's own record for company 145349037 (`/voyager/api/organization/companies/145349037`:
   `entityUrn`, `name`, logo `digitalmediaAsset`, `viewerPermissions.canUpdateOrganizationProfile`).
   The baseline is then taken from BOTH places each account lists posts, each only once it shows
   rendered posts or the site's explicit empty state (TikTok profile grid items, or both lines of
   "Upload your first video / Your videos will appear here"; Studio rows, or both lines of "No posts
   yet"; LinkedIn admin feed items; LinkedIn public posts, or "doesn't have any posts"). The
   "Start a post" box is not a signal. A page that does not settle stops the run before upload.
6. Upload, type the caption, read the caption box back and compare (whitespace-normalised).
7. Re-check the window on the real clock, append `intent` (fsync'd before the click), wait for
   the Post button to be enabled, and only then re-check the account / Page actor and the caption
   box and click **Post** once (a dry run runs these same pre-click checks, then discards). A
   caption mismatch at that point records `confirmed-not-published` (nothing was clicked). If TikTok
   answers with its "Post now" confirmation, that is pressed at most once too. Neither is ever
   pressed again.
8. Confirm — only TOP-LEVEL posts are candidates (a reshared/quoted container never is), and each
   new one is read in full first: LinkedIn from the Page's own list (admin posts list, public posts
   page), whose post elements carry the URN. So far the list has held each post's whole own text,
   clamped on screen only: OBSERVED on 2026-11-16 and 11-17 for four posts of 584–629 characters,
   not guaranteed (a longer text may be cut in the list itself). When a list visit binds nothing (a
   text cut short, no match, or a match held back by the toast rule below), the first five new
   posts on that list (the toast's post first) are read from their own pages `/feed/update/<urn>/`
   with "…see more" expanded. Since 2026-11-15 LinkedIn often serves that page as a server-driven
   screen (`data-sdui-screen="com.linkedin.sdui.flagshipnav.feed.UpdateDetail"`) on which no
   element carries the URN and whose markup changes between visits. Nothing is read there, so on
   such a day a post whose list text is cut short stays `uncertain`. (Before the list was read
   first, that is how the live 11-15 BONA-015 and 11-16 BONA-022 posts went `uncertain`.)
   TikTok from its row in TikTok Studio's content list (`/tiktokstudio/content`), which
   shows each video's whole description next to its id. TikTok's confirmation opens ONLY that list:
   on 2026-10-21 and 2026-11-11 every visit to the new video's own page `/@…/video/<id>` answered
   HTTP 403 to the publisher's browser while the profile and Studio loaded, so the post was live but
   never bound (`uncertain`). A post counts only if
   it is new (not in the baseline) AND the post's OWN text node
   contains the FULL submitted caption (normalised only for whitespace, emoji, LinkedIn's
   "hashtag#tag" link text, a trailing "…see more", and links: the caption's OWN web addresses
   (with or without the scheme, without punctuation right after them such as a full stop or «،»,
   found after emoji are removed) and — on LinkedIn only — LinkedIn's `lnkd.in` short links compare
   as one token, because LinkedIn swaps a link for its own short link; TikTok never makes lnkd.in
   links, so a video carrying one is not ours; any other address stays literal, so a post linking
   elsewhere never matches) AND the submission's evidence (the listing
   id, or the education topic line). TikTok reads each video's Studio row: the largest block around
   the video's link that holds no `/video/` link to another id, another account's video or a
   `/video/` page without an id (a second link to the same id, e.g. its analytics link, does not end
   the row; when one id is linked from several places each block is a candidate). Studio lists only
   the account's own posts; a description it shortened never binds; a list with only ONE video has
   no neighbour to end the row, so it never binds (settle by hand); and when Studio shows two or
   more new videos created since the run started, nothing binds (one Post click makes one video, so
   something else posted too; the one case left: a second post made on the account DURING the run
   whose Studio row appears while ours is still a card without a link — that video's row can then
   take in our caption and be bound instead, so do not post to the TikTok account by hand during
   21:30–23:30). A bound row's status words (e.g. `00:20 · Nov 11, 9:47 PM · Everyone
   · 0 · 0 · 0`, or a processing / under-review label) go into the `published` line as `studio`:
   the click made that video whatever its status, so the day is done and is never posted again.
   LinkedIn reads the commentary block whose nearest post container is
   that post (not a reshared post, not comments), in the list as on the post's page. Unlike TikTok,
   two new qualifying posts do not stop the bind: LinkedIn takes the success toast's post when it
   qualifies the same way, otherwise the newest qualifying post. On one list read, another list post
   is not bound over the toast's post while that post is listed; the post-page step and the other
   list can still bind another one. So a post, repost or quote made on the Page BY HAND during the
   run with the same caption could be bound instead: do not post, repost or quote on the LinkedIn
   Page by hand during 09:00–12:00 Sunday–Thursday. The URL keeps the real URN type
   (`urn:li:activity|share|ugcPost`). A post whose id shows it was created before this run started
   (10 min clock slack) is never ours either, even when the baseline missed it — a repeat of the same
   listing carries the same caption: LinkedIn ids hold epoch ms (`id >> 22`), TikTok video ids epoch
   seconds (`id >> 32`); an id that does not decode to a plausible time is judged by the baseline only.
   Anything less → `uncertain`. Append `published` with `url`.
   If a page the confirmation needed (a list, or a new post's own page) was still a login, captcha or
   block page at the end — each page is tracked by its URL and forgotten only when THAT page later
   loads normally — the `uncertain` line and the alert carry `blocked` with the reasons (2026-10-21:
   TikTok answered "Access denied / HTTP 403"). On LinkedIn a new post's own page that never shows
   the post is checked the same way, because a block page with a body (Cloudflare on
   `/feed/update/…`) loads without any navigation error; on TikTok, Studio's list is checked the same
   way (a TikTok captcha also loads without a navigation error). Block pages are recognised by their structure only:
   an empty-body HTTP error fails the navigation itself (`net::ERR_HTTP_RESPONSE_CODE_FAILURE`) and
   Chrome's error page shows the status (read only from a Chrome error page, not from an ordinary page
   still showing before it). On it, and on any `chrome-error://` page, HTTP 401/403/429 or 999 (LinkedIn's
   "Request denied"), or `ERR_BLOCKED_BY_RESPONSE`, is `blocked`; any other status (404, 410, an empty
   500/503) is "answered HTTP nnn" and a network error (`ERR_INTERNET_DISCONNECTED`, …) "did not
   load", both `navigation` (one rule, `isRefusalStatus()` in `lib/cdp.mjs`). Cloudflare's page is
   matched by its title ("Attention Required! | Cloudflare", or "… used Cloudflare to restrict
   access"), or by text that BEGINS with "Sorry, you have been blocked" and carries a "Cloudflare Ray
   ID"; LinkedIn's security check by its `/checkpoint/` URL, a title that BEGINS with "Security
   Verification", or text that BEGINS with its heading (after at most the "LinkedIn" wordmark) — a
   post or comment quoting any of those lines inside a feed (or a post page whose title is the post's
   text) is not a block page. A new post's own page is checked only when the post is not on it at all.

Everything burned into the media (reel hook, subhook, lower third, CTA lines, card slides) goes
through the same refusal as the caption: no `{{…}}` placeholder, never «تقييم مجاني». The reel's
ad-licence line follows the caption's rule exactly (a number with a real expiry); property
outside the Kingdom keeps the developer-authorisation CTA. SIGTERM/SIGINT (stop, unit timeout)
closes our tab, removes the staged copies and releases the lock; an intent already written stays,
so the day is uncertain rather than posted twice.

Screenshots of every stage land in `~/bona-data/<channel>/shots/`; failures also go to
`~/bona-data/<channel>/alerts.jsonl`.

## Ledger and the `uncertain` block

One JSON line per event, `{channel, date, id: "bona-<channel>-<date>", kind, itemId, listingId?, mp4Sha256?, status, url?, at}`
(`kind` is `property`, `education` or `video`):

| status | meaning | next run |
|---|---|---|
| `intent` | written right before Post was clicked | blocks (a crash here is unknown) |
| `published` | the new post was seen on the account; `url` recorded | "already published" |
| `uncertain` | Post was clicked but the post was not seen within the confirmation window | **blocks the channel**, every later day too |
| `confirmed-not-published` | failed before any click reached Post (button disabled/vanished), or a human settled an uncertain one | retries |
| `skipped-nothing-eligible` | nothing to post today | — |
| `skipped-no-approved-video` | a video day with no usable approved video (`refused` lists the reasons) | — |

The ledger is read strictly: any line that is not a JSON record stops every run ("line N is not a
ledger record") until it is fixed by hand — a corrupt audit trail never reads as "nothing
published". The one exception is a final line with no newline (a crash mid-write): the run
newline-terminates it, appends `{"status":"uncertain","reason":"truncated final ledger line repaired"}`
for the day of THAT run (an off day too) and stops; a dry or render-only run reports the torn
tail and leaves it as it is. The marker's `id`/`date` are the repairing run's, which can differ
from the attempt that was cut off: settle the marker AND every earlier `intent`/`uncertain` entry
still open (step 2 records a live post against the original attempt's `id` and `date`; step 3
settles each remaining id), or the channel stays blocked.

**To unblock `uncertain`** (exit 2, `systemctl --user --failed` shows it). Run every step in the
same shell; `L` is the channel's ledger:

```bash
L=~/bona-data/tiktok/published.jsonl     # or ~/bona-data/linkedin/published.jsonl
```

1. Look at the account: TikTok Studio → Posts (`https://www.tiktok.com/tiktokstudio/content`) or
   the LinkedIn Page → Page posts. Check the screenshots in `~/bona-data/<channel>/shots/`. Bona
   Chrome's History lists the post pages the confirmation opened. Copy
   `C:\Users\ASUS\AppData\Local\bona-social-chrome\Default\History` and read the copy with sqlite3
   (`visits` joined to `urls`, times in µs since 1601 UTC). Those are only CANDIDATES: after each
   list visit that did not bind, the first five posts on that list that are not in the baseline
   (the toast's post first; older posts the baseline missed can be among them), plus any hand
   visit. A round visits the admin list and then the public page and waits 15 s; rounds repeat
   until the 4-minute confirm timeout, so one run can leave many visits, often to the same post.
   Settle with one only after it
   shows the Page as author, the full caption of the attempt being settled (its listing id; for a
   video its Arabic title), and an
   id time after that attempt's run started (`id >> 22` = epoch ms).
   Then make the file safe to append to. Never add a bare newline after a torn record: that turns
   it into a malformed middle line, which stops every run. If the last line has no newline, check
   whether it is a complete record, by the publisher's own rule: a JSON object with a string
   `status` (valid JSON alone is not enough: `{"channel":"tiktok"}` or `null` is not a record, and a
   newline after it would make it a malformed middle line). If it is not (a torn tail), add the same
   repair marker the publisher writes, which the strict reader accepts after a torn line, and settle
   the marker's id too (one line per open id, below):
   ```bash
   if [ -n "$(tail -c1 "$L")" ]; then
     if tail -n1 "$L" | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8")); process.exit(r && typeof r==="object" && typeof r.status==="string" ? 0 : 1)' 2>/dev/null
     then echo >> "$L"   # a complete record, only its newline is missing
     else D=$(TZ=Asia/Riyadh date +%F); C=$(basename "$(dirname "$L")")
          printf '\n{"channel":"%s","date":"%s","id":"bona-%s-%s","status":"uncertain","reason":"truncated final ledger line repaired","manual":true}\n' "$C" "$D" "$C" "$D" >> "$L"
     fi
   fi
   ```
2. If the post **is live**, append the URL against the original attempt's `id` and `date`, so it is
   never posted again (a video: `"kind":"video","itemId":"v-…"` and no `listingId`):
   ```bash
   echo '{"channel":"tiktok","date":"2026-10-21","id":"bona-tiktok-2026-10-21","kind":"property","itemId":"BONA-001","listingId":"BONA-001","status":"published","url":"https://www.tiktok.com/@bonarealestatesa/video/…","manual":true,"at":"'$(date -u +%FT%TZ)'"}' >> "$L"
   ```
3. For every other open id (the attempt if it is **not** live, and no half-posted draft is
   processing; any repair marker), append:
   ```bash
   echo '{"channel":"tiktok","date":"2026-10-21","id":"bona-tiktok-2026-10-21","status":"confirmed-not-published","evidence":"checked Studio by hand","at":"'$(date -u +%FT%TZ)'"}' >> "$L"
   ```
   Use the same `id` and `date` as each blocking line (one line per open id). The next tick inside
   the window on a property day posts again; on an off day it reports `off-day`.

## Voyager fields relied on

The LinkedIn actor check reads LinkedIn's own record for the Page from the logged-in tab:
`GET /voyager/api/organization/companies/145349037` (same-origin `fetch` with the page's cookies,
`csrf-token` = the `JSESSIONID` cookie, `accept: application/vnd.linkedin.normalized+json+2.1`).
Fields used, all under `data`:

| field | must be |
|---|---|
| `entityUrn` | `urn:li:fs_normalized_company:145349037` |
| `name` | `Bona \| بونا` (and equal to the composer actor's name) |
| `logos.logo.digitalmediaAsset` (fallback `logo.image.digitalmediaAsset`) | `urn:li:digitalmediaAsset:<id>` where `<id>` is the asset in the composer actor's `…/dms/image/v2/<id>/company-logo…` picture |
| `viewerPermissions.canUpdateOrganizationProfile` | `true` (the logged-in member administers the Page) |

The record is fetched first; then ONE page evaluation reads the actor inside the share modal,
compares it, and returns the Post button's position, and the only thing after it is the click.
If LinkedIn renames or blocks this endpoint, every LinkedIn run stops before the click.

## What a refusal looks like

A refusal stops the run before anything is sent and lands in `~/bona-data/<channel>/alerts.jsonl`
(and the journal of `systemctl --user status bona-browser@<channel>`), e.g.:

```json
{"channel":"linkedin","status":"needs-attention","kind":"wrong-actor","reason":"LinkedIn: composer actor logo C4E0AQ… is not the logo of company 145349037","at":"2026-10-21T06:31:12.004Z"}
```

```
browser-publish linkedin: LinkedIn: composer actor logo C4E0AQ… is not the logo of company 145349037
```

If the refusal came after `intent` (the pre-click checks), the ledger also gets
`{"status":"confirmed-not-published","evidence":"failed before Post was clicked: …"}` and the next
tick retries; before `intent` nothing is written to the ledger at all. Only `status:"uncertain"`
alerts (exit 2) need the reconciliation above. A busy lock exits 75 from the unit's `flock` (or
`another run holds …` from a hand run) and writes nothing. That happens before Node starts, on any
day, so such a run reports nothing to Uptime Kuma, an off day included. Off-day runs end in
milliseconds, so only a hand run (dry or `--any-time`) can be holding the lock then; the channel's
next timer run reports instead (both channels have three a day: TikTok 21:45, 22:15, 22:45;
LinkedIn 09:30, 10:00, 10:30), and the monitor's interval (TikTok 26 h, LinkedIn 76 h) is the
backstop. A hand run that holds the lock across all three ticks of a day silences that day, as it
always could on any day. Do not hold the lock across a day's timer times by hand.

## Failure modes

| Symptom (journal / alerts.jsonl) | Cause | Fix |
|---|---|---|
| `Chrome DevTools not reachable` | Bona's Chrome not running and `bona-chrome.sh` could not start it | `bash ~/bona-publish/ops/systemd/bona-chrome.sh`; then `systemctl --user start bona-browser@tiktok.service` |
| `not logged in` / no "Edit profile" | Bona's Chrome lost the session | log in again: `bona-chrome.sh show https://www.tiktok.com/login` (or the LinkedIn login). Before a click nothing was recorded and the next tick retries; if it is the `blocked` reason of an `uncertain` line (the session went during the confirmation), the channel stays blocked until that day is settled as above |
| `captcha` / `verification` / `checkpoint` | the site wants a human check | solve it once in a `bona-chrome.sh show` window. Before a click nothing was recorded and the next tick retries; after one (it is the `blocked` reason of an `uncertain` line, e.g. a captcha on Studio's list (TikTok) or on the new post's own page (LinkedIn)), also settle that day as above — the channel stays blocked until then |
| `refused this browser` (`blocked`) | the site served its block page (TikTok "Access denied / HTTP 403", Cloudflare "Sorry, you have been blocked") | look in a `bona-chrome.sh show` window; if the site keeps refusing, stop the timers and tell the owner — do not retry in a loop. Before a click nothing was sent; after one, settle the `uncertain` day as above |
| `Could not open <url>: net::ERR_…` / `Timed out loading <url>` / `did not load (Chrome error page: ERR_…)` / `answered HTTP nnn` (`navigation`: 404, 410, 5xx) | a network error on this PC, or the site failing | retries next tick; nothing was sent |
| `not an admin of this Page` / `posts as "…", not the Page` | LinkedIn member lost Page admin, or the composer defaulted to the person | fix the role / actor; nothing was sent |
| `Caption box does not hold the caption` | a popup stole focus mid-typing (retried 3×), the page was not focused, or the editor changed | the message names the first difference (`first difference at char N: have "…", want "…"`; N counts the whitespace-normalised text, not the raw caption); look at `failed-before-post.png`; adjust `lib/browser-sites.mjs` |
| `upload-timeout` | slow upload / processing | retries next tick |
| `caption refused` / `caption changed since review` | compliance stop | fix the review or the copy; nothing was sent |
| `line N is not a ledger record` | hand edit or disk damage | fix that line (keep every real record); nothing runs until then |
| `truncated final ledger line repaired` (exit 2) | a crash mid-write | settle the day as above |
| `TikTok session is @…, not @bonarealestatesa` / `wrong-actor` | another account logged in, or the composer is not the Page | fix the login / Page role; nothing was sent |
| `baseline` (`grid did not load`, `… did not load`) | the account's post list did not load | retries next tick; nothing was sent |
| `another run holds …/.publish.lock` | a live or dry run is in progress | wait; the kernel frees the lock the moment the holder exits or is killed. **Never delete the lock file**: a run holding the old file would overlap with one locking a new file |
| exit 2, `uncertain` | see above | reconcile by hand |

A half-filled draft is discarded on failure, and a leftover "video you were editing wasn't saved"
TikTok draft is discarded before a new upload (never continued).

## Selectors (all in `scripts/social/lib/browser-sites.mjs` → `SELECTORS`)

TikTok Studio (`/tiktokstudio/upload`): `[data-e2e="edit-profile-entrance"]` (own-profile proof),
`/passport/web/account/info/?aid=1988` → `data.username` (account, also right before Post),
`[data-e2e="user-post-item"]` / "Upload your first video" (profile grid loaded), "No posts yet" or
`a[href*="/video/"]` (Studio list loaded; each `@bonarealestatesa/video/<id>` link's row is that
video's text for binding — `studioRowsJs`, no class names),
`input[type="file"][accept*="video"]`, `[data-e2e="upload_status_container"]` ("Uploaded"),
`[data-e2e="caption_container"] [contenteditable="true"]` (Draft.js editor),
`[data-e2e="post_video_button"]`, `[data-e2e="discard_post_button"]`, `[role="dialog"] button`
("Discard" confirm, "Post now"); popups dismissed by button text "Cancel" (automatic content
checks) and "Got it", only inside `[role="dialog"]`, popover or tooltip containers. Captcha: `#captcha-verify-container`, `.captcha-verify-container`,
`#captcha_container`, `[class*="captcha_verify"]`, `iframe[src*="captcha"]`.

LinkedIn Page admin (`/company/145349037/admin/page-posts/published/`): `main button` with text
"Start a post", `.share-box-v2__modal`, `.share-unified-settings-entry-button` (actor = "Bona | بونا"),
`button[aria-label="Add media"]`, `#media-editor-file-selector__file-input` (multiple, JPEG/GIF),
modal button "Next", `.ql-editor` (Quill), `.share-actions__primary-action` (Post), actor proof:
`.share-unified-settings-entry-button` name + `img[src*="company-logo"]` matched against the admin
rail's logo and `a[href*="/company/145349037/admin/settings"]`,
`button[aria-label="Dismiss"]` + `.artdeco-modal--layer-confirmation` "Discard",
toast `a[href*="/feed/update/"]`; post elements `[data-urn], [data-id], [data-activity-urn]`.

Typing goes through `Input.insertText` line by line with Shift+Enter between lines (both editors
make paragraphs; a plain Enter would pick a hashtag suggestion). Clicks are real mouse events at
the element's centre (`Input.dispatchMouseEvent`), so React/Ember handlers fire.

## Running it by hand

```bash
cd ~/bona-publish   # or any checkout with node_modules (sharp)
node scripts/social/browser-publish.mjs tiktok   --render-only --any-time   # choose + render only, no browser
node scripts/social/browser-publish.mjs tiktok   --dry-run --any-time        # fill the real form, screenshot, DISCARD
node scripts/social/browser-publish.mjs linkedin --dry-run --any-time --kind education --shots /tmp/shots
node scripts/social/browser-publish.mjs tiktok                               # live (inside the window)
```

`--dry-run` writes nothing to the ledger. `--any-time` ignores the window and the property days
(a live run with it posts now). `--kind property|education` forces a kind (no fallback).
`BONA_DATA` moves the data directory; `BONA_CDP_URL`, `BONA_UPLOAD_DIR_WSL` / `BONA_UPLOAD_DIR_WIN` override the browser
endpoint and the staging folder (defaults: Bona's own Chrome `http://localhost:9230`, started by
`ops/systemd/bona-chrome.sh` of the same checkout).

## Install

Units: `ops/systemd/bona-browser@.service` (+ `bona-browser@.service.d/ipv4first.conf`),
`bona-browser@tiktok.timer`, `bona-browser@linkedin.timer`. They run from `~/bona-publish`
exactly like `bona-daily@` (sync to `origin/main`, `guard-main.sh`), plus `ensure-deps.sh`, which
installs `npm ci --omit=dev` when `package-lock.json` changes (sharp is needed to render) — in
`~/bona-data/.deps-build`, swapped into the tree only after it succeeded and sharp loads, with
`npm_config_cache=~/bona-data/.npm` (home is read-only in the unit). A failed install does not stop the run
(`ExecStartPre=-`): it goes on with the modules that are there, and reports it when they do not load ("Monitoring"). Photo downloads retry twice on
a network error (the media host resets connections from this box); a hash mismatch never retries. `MemoryMax=3G` for the reel's cross-fades; `/mnt/c/…/bona-social-upload` is the one
writable path outside home.

```bash
bash ~/bona-publish/ops/systemd/install-browser.sh            # install units, do not enable
(cd ~/bona-publish && node scripts/social/browser-publish.mjs tiktok --dry-run --any-time)
systemctl --user enable --now bona-browser@tiktok.timer bona-browser@linkedin.timer
systemctl --user list-timers 'bona-browser@*'
journalctl --user -u 'bona-browser@*' -o cat -f
systemctl --user stop bona-browser@tiktok.timer                 # pause one channel
```

systemd runs its own COPY of the unit, so every change to `bona-browser@.service` (or its drop-in or
timers) reaches the timers only when `install-browser.sh` is run again; the code itself goes live on
the next run, because each run syncs `~/bona-publish` to `origin/main`.

**Rolling out a change to the units** (e.g. the 2026-11-08 move to Bona's own Chrome, which added
`BONA_CDP_URL` / `BONA_CHROME_ENSURE`), in this order, after the merge:

1. Bring the publish tree to the merge first — `install-browser.sh` installs from `~/bona-publish`
   as it stands, and its guard compares it with the LOCAL `origin/main` ref without fetching:
   `bash ~/bona-publish/ops/systemd/sync-publish-tree.sh ~/bona-publish` must end "now at" (or
   "already at") `origin/main (<the merge commit>)`. Then `bash ~/bona-publish/ops/systemd/install-browser.sh`
   (without `--enable` when the timers are already on); `systemctl --user cat bona-browser@.service | grep '^Environment=BONA_'`
   must show `BONA_CDP_URL=http://localhost:9230` (and `BONA_CHROME_ENSURE`).
2. `bash ~/bona-publish/ops/systemd/bona-chrome.sh`, and a human logs in to both accounts in it
   (see "Log in" above: `bona-chrome.sh show https://www.linkedin.com/login`, the same for TikTok).
   A fresh profile is logged out, so a dry run before this fails with `not logged in`.
3. Settle any `uncertain` day (above) OUTSIDE both windows (TikTok 21:30–23:30, LinkedIn Sun–Thu
   09:00–12:00), or with both timers stopped (`systemctl --user stop bona-browser@tiktok.timer
   bona-browser@linkedin.timer`) — and in both cases only once no run is in progress:
   `systemctl --user is-active bona-browser@tiktok.service bona-browser@linkedin.service` must print
   `inactive` (or `failed`) twice; stopping a timer does not stop a run it already started, and a run
   must never be killed mid-post. Once the blocking line is settled the next in-window tick posts live.
   Then a dry run per channel and a look at its screenshots. Starting a timer again (or `enable --now`)
   after one of its times has passed since its last trigger fires that run at once (`Persistent=true`):
   inside the window it posts live right then; outside it, the run just exits `not-due`.
4. Resume the Kuma monitors (`add-browser-monitors.py --resume`).

**Rollback:** FIRST `systemctl --user disable --now bona-browser@tiktok.timer bona-browser@linkedin.timer`
(`disable`, so a WSL restart or re-login does not start them again; once the revert is pushed the next
tick would sync to the reverted code and run it under the still-new unit) and wait until
`systemctl --user is-active bona-browser@tiktok.service bona-browser@linkedin.service` prints
`inactive` (or `failed`) twice — anything else (`activating`, `deactivating`, an error) means wait.
Pause both Kuma monitors ("Bona daily post — tiktok" / "— linkedin"), or their 26 h / 76 h backstops
alert while the timers are off; the revert also removes `add-browser-monitors.py`. Then revert the merge on `main` and push; `sync-publish-tree.sh` (as in step 1,
it must end at the revert commit) and `install-browser.sh` AGAIN; `systemctl --user cat
bona-browser@.service | grep '^Environment=BONA_'` must print nothing (the old unit still names
`BONA_LOCK_FD` in its ExecStart, so a bare `grep BONA_` always prints). Without the reinstall the
installed unit keeps the new `Environment=` lines, and the reverted code still obeys them: it drives
`:9230` with `BONA_CHROME_ENSURE` pointing at the `bona-chrome.sh` the revert removed, so after the
next reboot no run can start a Chrome. With it, the reverted code drives the shared `:9222` Chrome that
LinkedIn blocks and TikTok logged out (see above) — so leave both timers disabled until a fix lands
again (`systemctl --user enable --now …` then).

Note: `marketing/daily/property-policy.json` still lists `channels: ["instagram","facebook"]`
because `property-publish.mjs` checks that list exactly; the TikTok/LinkedIn scope is this
document and the owner's 2026-10-20 instruction. The older LinkedIn rule in
`scripts/social/README.md` ("never a listing") is superseded by that instruction.
