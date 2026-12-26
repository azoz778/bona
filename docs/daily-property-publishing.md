# Daily property posts

One Instagram post and one Facebook post at 20:30 Asia/Riyadh on each property day (Sunday,
Tuesday and Thursday since 2026-12-08), each a carousel of three to six reviewed images of one
current website property. The existing `bona-daily@instagram` and `bona-daily@facebook` timers
run it; there is no other timer. The timers still fire every day and the policy decides.

## Policy (`marketing/daily/property-policy.json`)

- **Property days:** `days: ["sun","tue","thu"]` (owner, 2026-12-08: property posts three a week;
  videos take Mon, Wed and Sat (`docs/video-publishing.md`); Friday rests; `daysNote` records it).
  On a video day Instagram and Facebook run the video path instead (`video-manual` and a video
  respectively) and log the same `Not a property day …` line first; the rest of this section is
  about Friday and any other day that is neither. The weekday is the
  Riyadh date's. On any other day every channel (Instagram, Facebook, TikTok, LinkedIn) stops
  right after its slot or window check, before the lock, the catalogue or any network call, and
  returns `off-day`; nothing is recorded and there is no education or pack fallback. The log line
  is `Not a property day (Riyadh Mon); no post` on Instagram and Facebook and
  `tiktok: not a property day (Riyadh Mon); no post` (or `linkedin: …`) on the browser channels.
  An off day still READS the channel's journal or ledger before it returns: while an earlier post
  is unsettled (intent/uncertain without a published or confirmed-not-published line, an Instagram
  container still in flight, or a torn browser ledger) the run fails as on a property day, so the
  alert stays active until someone reconciles it instead of an `off-day` up clearing it. The
  Instagram/Facebook guard itself writes nothing (the CLI creates `~/bona-data/daily/` at start,
  on any day); a blocked browser channel takes its lock and, for a torn tail, writes the same
  repair marker a property-day run would (`docs/browser-publishing.md`).
  `policyRules()` refuses anything but a non-empty, duplicate-free list of `sun`…`sat`, an explicit
  `null` included; only a policy without the `days` key posts every day.
- **Ad-licence waiver (owner, 2026-10-05).** The owner instructed daily posting of current
  Saudi website properties without per-listing REGA ad-licence numbers and accepted the stated
  exposure. `adLicence.requirement` is `"waived"` with `by` and `on`; a waiver missing either,
  or dated in the future, stops every run. Setting it back to `"required"` restores the
  licence gate exactly as it was. Every caption still carries the advertiser's name, FAL number
  and phone, and a listing's ad-licence line appears automatically once `licence.adNumber` is set.
- **Scope:** `countries: ["SA"]`, `categories: ["buy","rent","off-plan"]`. International
  listings are out.
- **Renders:** `renders: "off-plan-only"`. Developer renders may illustrate off-plan projects
  only, and the caption then says so in both languages. Ready stock needs real photographs.
- **Plot cards:** `cards: "land-only"` (owner, 2026-10-21). A land listing has only two 1024x768
  pictures, too small to post as photographs, so it may post a branded card set instead:
  (a) the plot picture fitted whole (scaled down, never up), labelled as what it is, with its source,
  the title and place. Our own map drawing (`/land/map/`): «خريطة مرسومة، الموقع تقريبي» / "Map drawing,
  approximate location" and the credit "© OpenStreetMap contributors". A satellite still: «صورة جوية،
  الموقع تقريبي» / "Satellite view, approximate" with the imagery source;
  (b) a facts card: the plot area, the asking price when the caption shows one, then the listing's
  highlights in both languages (frontage, street widths, orientation, a price per square metre
  only when a highlight states it; nothing computed, missing fields simply absent); (c) the area
  picture with the district, city and country. Every word comes from the listing's public facts,
  which `factsSha256` binds, so a changed fact invalidates the cards with the review. A card is a
  frame of kind `card` (`card`: `map` | `satellite` | `facts` | `location`; a card with a picture names
  its `source` picture and hash) hosted like a padded frame; any other listing type with a card is
  refused (`card_not_allowed`). A set shows two drawings or two stills, never one of each. The caption
  closes with «الخرائط مرسومة والموقع عليها تقريبي. البطاقات معدّة من بيانات الإعلان.» / "The maps are
  drawings and the location on them is approximate. The cards are made from the listing details."
  (satellite stills: «الصور الجوية تقريبية، والبطاقات معدّة من بيانات الإعلان.» / "Satellite views are
  approximate; the cards are made from the listing details.") and never calls them photographs.
  TikTok's reel shows each card whole on 9:16 with no motion and no hook or lower third
  (`make-reel.mjs --fit pad --plain`); LinkedIn re-encodes them.
  The facts card is refused when any Arabic and English pair (title, district, city, every
  highlight) carries different numbers (Arabic-Indic digits and ٬/٫ are normalised before any
  parsing), when an Arabic highlight states different typed facts from its English (a rate per m²
  is not a per-plot price, an area is not a length) or cannot be read, when a
  numeric highlight is not one of the forms it can read (price per m²/sqm, price per plot, total
  price, area, "A m by B m", a length in metres), or when a stated area, dimensions (2%), price per
  m² (1%), total price or per-plot price contradicts the listing. The price line carries the
  listing's own qualification: «ابتداءً من» / "From", a rental period (year or month; any other
  period is refused), "per plot" when a highlight prices the plot; none when the price is on request.
  A set is all cards or none (`mixed_cards_and_photos`).
  **`maps`** (default `false`): `true` lets the sets made from our own map drawings out; without it
  they are refused (`map_cards_off`), by the approve script too. It is `false` until the owner has
  approved the new cards of BONA-046, 047 and 055 to 060. The change that carries the approved cards
  turns it on. Until then no plot is posted: the approvals of October cover the earlier pictures only.
  **`satellite`** (default `true`; `false` in the repository since 2026-12-25: no new post shows
  satellite imagery): `false` refuses every set with a satellite still (`satellite_imagery_off`). A
  drawing is not satellite imagery, so this switch neither allows nor stops the map cards.
  While it is `false`, `--cards BONA-ID` (no pictures) makes a two-card set: the facts card and a
  text-only location card, captioned «البطاقات معدّة من بيانات الإعلان.» / "The cards are made from the
  listing details." Two cards are allowed for that set only.
- **Spacing:** listings whose reviews share an image (BONA-W003/W004/W005's Malfa renders) are one
  family, and all plot-card listings are one family. A candidate whose family was published on that
  channel the previous Riyadh day is passed over when another candidate is eligible.
- **Media fallback, before intent only:** network errors and timeouts on an image are retried twice
  (short backoff, IPv4 first) first. When the chosen listing's reviewed media is still unavailable
  (HTTP error, or the network after the retries) or its hash differs (a deploy not yet live, a re-cropped photo),
  the run logs it, appends `{"status":"media-fallback",…}` to `~/bona-data/daily/alerts.jsonl` and
  tries the next candidate, up to three. Nothing falls back once the intent record is written.
- **Reviews** stay valid for `reviewValidDays` (90) while the listing facts, the advertiser and
  the caption are unchanged; any change invalidates a review at once.
- **Rotation:** one property per channel per property day. Never-posted listings go first (a newly
  approved listing is next on every channel), then the one posted least recently on that channel.
  A listing repeats on a channel after `repeatDays` (14) Riyadh calendar days: posted on the 6th,
  it may return on the 20th. `repeatDays` is the one interval for Instagram, Facebook, TikTok and LinkedIn;
  `policyRules()` refuses a value outside 14–90 (14 is the Instagram publisher's duplicate window).
- **Repeats look different.** A repeat carries the same reviewed caption (its `captionSha256` still
  binds it) and the same approved frames, under another cover and in another order: the reviewed
  order the first time, then each approved frame as the cover in turn with the rest following,
  then the same covers with the rest reversed. The sequence starts at how many times the listing
  has been published on that channel and takes the first order whose image sequence differs from
  the one it was last posted with there (the last `published` line's `images`, else its
  `frameOrder`, else the reviewed order), so a re-review that adds or removes frames never repeats
  the last post. Orders whose frames would not all sit within 15% of the new cover's aspect are
  never used, so Instagram's crop stays small; the reviewed order always qualifies. No frame is
  ever added. The order used is logged (`Frames for BONA-… on instagram: 2,3,1`) and written as
  `frameOrder` (1-based review positions) and `images` (URLs) on the journal's `intent` and
  `published` lines.
- **Duplicate guard.** The same images in the same order with the same caption as a post published
  in the last 14×24 hours never goes out. Instagram: publish.mjs's own content-hash check against
  `ig/published.jsonl` (`skipped:duplicate`). Facebook: the same hash, kept on the `published`
  lines of `fb/published.jsonl`. A live run that hits it records `confirmed-not-published` and fails
  with an alert ("Instagram post not sent (… skipped:duplicate)" / "Facebook post not sent: same
  images and caption as …"); a dry run says "would repeat …". When no
  property is eligible the run falls through to an approved reviewed pack in `marketing/daily/`
  if one is due; otherwise it records a skip. Runs before 20:30 or from 23:00 do nothing, and
  there is no backfill.

## Admitting properties (`marketing/daily/property-reviews.json`)

1. **Draft:** `node scripts/social/draft-property-reviews.mjs --out NEW_DIR` (or add
   `--ids BONA-001,BONA-022`). It reads the live catalogue, downloads up to ten images for each
   in-scope listing that is not currently eligible (no review yet, or one that has expired or no
   longer matches), keeps the ones that meet the publisher's rules (JPEG, at most 8 MB, at least
   1080×720, aspect 0.8–1.91), and writes one contact sheet per listing plus `drafts.json` with a
   caption preview. It never writes the register and never uploads.
2. **Look** at every contact sheet, and at full frames where detail matters. Leave out other
   brokers' watermarks, people, price or text banners, floor plans, duplicates and anything that
   does not show this property. Put the strongest frame first.
3. **Approve:** `node scripts/social/approve-property-review.mjs --drafts NEW_DIR/drafts.json --reviewer "<who looked>" --select BONA-022:1,3,4 --select BONA-001:2,5,1,7`.
   Frames default to `render` for off-plan listings and `photograph` otherwise, and always to
   `photograph` for a listing with a `photoNote` (photos of another project, see below); a `p`
   or `r` suffix overrides one frame. Selected frames must sit within 15% of the first frame's aspect
   ratio because Instagram crops a carousel to its first frame. The script re-reads the live
   catalogue, refuses anything changed since drafting or not eligible, and leaves an identical,
   still-valid review untouched; an expired one is renewed.
   **Plot cards:** `--cards BONA-046:1,2` (the plot picture, then the area picture, by website index;
   the draft lists a land listing's pictures under `stills` and on its contact sheet) renders the
   set with `lib/property-cards.mjs` and approves it without any `--select`. Map drawings need
   `maps: true` in the policy, satellite stills `satellite: true`; `--cards BONA-046` alone makes the set
   without pictures while `satellite` is `false`. It is refused when
   the plot area is missing, the highlights do not pair up in the two languages, a stated area or
   price per square metre contradicts the listing (more than 1% from the asking price), or any
   card text fails the caption refusal. Look at the three cards before committing them.
   **Padded frames (owner, 2026-10-21):** add `--pad BONA-014` to publish every selected frame of
   that listing padded to 4:5 instead (`"fit": "pad-4x5"` on each frame). The script renders each
   frame whole and centred on a 1080x1350 ink canvas above a small BONA mark (no crop, no stretch,
   a brochure's white margin trimmed; `lib/property-media.mjs padFrame()`, deterministic) and writes
   it to `public/social/property/<id>/pad-<source sha8>-<sha12>.jpg`, which the site serves at
   `https://bona-real-estate.com/social/property/<id>/…`: Instagram fetches carousel images from a
   public URL and the publisher uploads nothing, the same path as the reviewed daily pack's cards.
   The frame keeps its source `url`/`sha256`/size and gains `media` {url, sha256, 1080, 1350}. Every
   slide is then 4:5, so frames of mixed aspect can share a carousel, and a portrait source down
   to 9:16 (0.56) may be approved; the draft keeps such a frame and marks it `padOnly` (`PAD ONLY`
   on the contact sheet), and approving it without `--pad` is refused. The size floor (1080x720)
   and the 8 MB limit still apply to the source. Before publication every channel downloads the
   source and the padded file and checks both hashes; Instagram and Facebook post the padded file,
   TikTok's reel pads each source photo to 9:16 (`make-reel.mjs --fit pad`) and LinkedIn re-encodes
   the padded files without a second mark. `--local-public public` (draft and approve) reads the
   site's own images from the repository instead of the live site, for images committed but not yet
   deployed; the publishers always check the live bytes.
4. **Commit** the register through a PR, with any `public/social/property/` files it names. The
   publisher reads the register from `origin/main`; until the site deploy has served the new files a
   run stops before any record ("Reviewed source photo unavailable" or "changed since visual review").

Disclosures written with every review: when the caption shows a price, that prices are asking
prices and may change; for ready stock, that details, condition and services are confirmed at
viewing; for off-plan instead, that delivery dates and specifications are per the developer.
Off-plan captions ask about availability and details and never offer a viewing. Nothing else
is claimed.

When a listing's photos show another project, the listing carries a `photoNote` (see
`src/data/LISTING-SCHEMA.md`), for example Dari II (BONA-026): "Photos show a completed sister
project by the same developer, not Dari II." The caption then opens with that sentence: it is
the first line of each language block, and the Arabic block is the first thing a feed preview
shows. The note
is part of the reviewed facts. Frames of such a listing default to photographs even when it is
off-plan; the publisher refuses one marked as a render (`photo_note_conflicts_with_renders`), a
malformed note (`photo_note_malformed`) and a caption without the note
(`photo_note_not_in_caption`).

**Withdrawn advertising.** When a developer withdraws the permission to advertise a project, its
register entry becomes a tombstone: `status: "withdrawn"`, a `withdrawnAdvertising` flag (`at`,
`requestedBy`, `reason`, `channels`, `removed` posts; optionally `slug`, `names`, `pdfSha256` to
catch a re-import), and no `photos`. `scripts/curate/rules.mjs` `WITHDRAWN_ADVERTISING` holds the
permanent records (BONA-W009, Elvira Murjan, since 2026-10-20). Either one takes the listing off
src/data/listings.json (build, validate, the deploy's sync) and off every channel:
`eligibility()` answers `marketing_permission_withdrawn` and `chooseProperty()` (Instagram,
Facebook, TikTok, LinkedIn) skips it, the draft script never drafts it, and the approve script
refuses `--select` and `--cards` for it and leaves the tombstone alone. Putting one back needs an
explicit owner decision that the developer's permission is renewed.

## Publication safety

- Each channel re-checks the account identity, downloads the reviewed images and compares their
  SHA-256 with the review, and re-reads the live catalogue just before upload. Any change stops
  that run. Just before the `intent` record the slot is checked again on the real clock, so a run
  whose preflight ends at or after 23:00 records nothing and posts nothing.
- A per-channel lock, the existing ledgers and a durable `intent` record prevent duplicates.
- A failure that provably sent nothing is recorded as `confirmed-not-published` automatically,
  and the next run retries. On Instagram that means no `publishing` or `published` line for the
  day's id in `~/bona-data/ig/published.jsonl`: the publisher writes the `publishing` line before
  `media_publish`, the only call that makes a post visible. A missing Instagram ledger file is
  treated as unknown, so the attempt stays `uncertain`. On Facebook it means a failure before the
  Page feed request, when only unpublished photo uploads were made (the Page token is fetched
  before the `intent` record, so failing to get it records no intent and sends nothing). Such a
  run still fails and alerts ("Instagram post not sent …" or "Facebook post not sent …"). Only an
  unknown outcome records `uncertain`, which stops automatic retries on that channel until it is
  reconciled.
- **Reconciling an uncertain attempt.** An `intent` or `uncertain` line in
  `~/bona-data/daily/property.jsonl` that no later line settles keeps that channel blocked.
  Settle it by appending lines, never by deleting any:
  1. Work only while no run holds `~/bona-data/daily/.property-<channel>.lock`. The file names the
     run's process id; an `intent` under a live run is an attempt still in progress.
  2. Look for the post with an authenticated API read of the account's Instagram media or the
     Page's Facebook posts that covers the attempt time, and match it on caption and images. Only
     such a read shows the post is absent: a failed or partial query is not absence, and a wrong
     `confirmed-not-published` lets a later run post again, as soon as the same evening.
  3. Append one line to `property.jsonl`, with `date`, `id` and `listingId` copied from the
     attempt's `intent` line. If the post exists:
     `{"channel":"instagram","date":"YYYY-MM-DD","id":"bona-daily-ig-YYYY-MM-DD","listingId":"BONA-…","status":"published","mediaId":"…","permalink":"…","evidence":"<what was checked>","at":"<publication time, ISO>"}`
     or
     `{"channel":"facebook","date":"YYYY-MM-DD","id":"bona-daily-fb-YYYY-MM-DD","listingId":"BONA-…","status":"published","postId":"…","evidence":"<what was checked>","at":"<publication time, ISO>"}`.
     Its `at` is the provider's publication time; the repeat interval (`repeatDays`) counts from its Riyadh date. If
     the post is absent:
     `{"channel":"instagram","date":"YYYY-MM-DD","id":"bona-daily-ig-YYYY-MM-DD","listingId":"BONA-…","status":"confirmed-not-published","evidence":"<what was checked>","at":"<now, ISO>"}`
     or
     `{"channel":"facebook","date":"YYYY-MM-DD","id":"bona-daily-fb-YYYY-MM-DD","listingId":"BONA-…","status":"confirmed-not-published","evidence":"<what was checked>","at":"<now, ISO>"}`.
     Only a line written after the attempt settles it. A hand-written `published` line must carry
     `listingId` (the repeat interval and rotation read it) and, if known, the `frameOrder` that
     was posted (else the next repeat assumes the reviewed order).
  4. If the post exists, also append the same `published` line to `~/bona-data/ig/published.jsonl`
     or `~/bona-data/fb/published.jsonl`, unless that ledger already has a `published` line for
     the id; Instagram stays blocked without it. If it is absent and
     `~/bona-data/ig/published.jsonl` has a `publishing` line for the id, append
     `{"id":"bona-daily-ig-YYYY-MM-DD","date":"YYYY-MM-DD","status":"error","detail":"<what was checked>","ts":"<now, ISO>"}`
     after it. Without that line Instagram stays blocked; with it, that date stays closed and
     Instagram posts again from the next day's slot.

## Monitoring

- `~/bona-data/daily/heartbeat-instagram.url` and `heartbeat-facebook.url` (mode 600, outside the
  repo) hold the Uptime Kuma push URLs of the monitors "Bona daily post — instagram" and
  "Bona daily post — facebook". A confirmed or already-recorded publication pushes `up`, and so
  does every run on a day that is not a property day (`off-day`), unless an earlier post is
  still unsettled: then the off-day run fails as a property-day run would (alert line, `down` at
  the 22:30 and 22:45 runs) until it is reconciled. On a property day the
  22:30 and 22:45 runs push `down` with the reason when the day still has no post, which reaches
  the owner's Telegram through the existing Kuma notification. The monitors also go down after
  26 hours without a push. A missing URL file or a failed push is logged and never fails a run.
- This job loads no npm package, so it posts also when `~/bona-publish/node_modules` is empty, and its unit needs no
  `ensure-deps.sh`. `scripts/test/publish-modules.test.mjs` goes red when a package enters its path.
- The Codex app automations `bona-daily-publishing-checks` (20:45, 21:45, 22:45) and
  `bona-weekly-social-replenishment` (Thursdays 10:00) also inspect this pipeline and report into
  their Codex chat. They are not part of this repository. Since 2026-12-08 the daily check must
  expect property posts on Sun, Tue and Thu only; on the other days no post is the normal result.

## Verification

```bash
( set -a; . ~/.secrets/bona-meta-graph.env; set +a; cd ~/bona-publish &&
  BONA_DAILY_TEST_NOW="$(TZ=Asia/Riyadh date +%F)T17:30:00Z" node scripts/social/daily-publish.mjs instagram --dry-run )
```

simulates today's 20:30 Riyadh slot (17:30Z) in the publisher's checkout with read-only provider
calls; run it again with `facebook`. The subshell keeps the Meta token out of your shell. A slot
that will post prints `Ready after read-only preflight: <entry id>, <listing id>; no post`. Also
normal: `Daily slot already published` once today's post is recorded, or, with no eligible
property, the skip JSON, then `No eligible property today; checking the reviewed daily pack.` and
`No daily content due …` (on a pack day, the pack's `Validated …; no publish` line instead).
On a day that is not a property day (Mon, Wed, Fri, Sat) it prints
`Not a property day (Riyadh Mon); no post` (with that day's name) and exits 0.
Anything else means the slot would not post.

Runtime evidence: `~/bona-data/daily/property.jsonl`, `~/bona-data/ig/published.jsonl`,
`~/bona-data/fb/published.jsonl`, `~/bona-data/daily/alerts.jsonl`.

## Rollback

Set `adLicence.requirement` to `"required"` (or revert the waiver commit). The register is inert
under a licence requirement. Published posts and ledgers are untouched.

Back to a property post every day: delete the `days` key (and `daysNote`) from the policy; do not
set it to `null`, which stops every run. Since PR-3a the video days come first: on Mon, Wed and Sat
no property is posted whatever this policy says, and `scripts/test/video-publish.test.mjs` fails
while a property day is also a video day. So revert PR-3a first (`docs/video-publishing.md`,
Rollback), then delete `days`. From the next merged commit Instagram, Facebook and TikTok post on
all seven days again, and LinkedIn on its own Sun–Thu days.

Regulatory note: Articles 3, 5 and 6 of https://www.uqn.gov.sa/decisions-and-regulations/authorities/4000857
(checked 2 October 2026) are why the licence gate was built; the waiver above is the owner's
recorded business decision.
