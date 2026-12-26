# Voiced Arabic videos (render, approval, posting)

PR-2 of the video plan renders a voiced 9:16 video from a script and records a human's approval
of that exact video. PR-3a posts approved videos automatically on Facebook and TikTok on the video
days (see [Posting](#posting-pr-3a)); PR-3b (21 Dec 2026) adds Instagram, as a Reel.

## What exists

| Piece | File |
|---|---|
| Policy (days, channels, 90-day validity, allowed TTS, disclosure and broker lines) | `marketing/video/policy.json` |
| Scripts | `marketing/video/scripts/<id>.json` (now: `v-buyer-broker-licence`, `v-district-north-obhur`) |
| Approvals (owner, after watching) | `marketing/video/approvals.json` (stays `{}` until the owner approves) |
| Shape, lint, quote check, caption, timeline | `scripts/social/lib/video-script.mjs` |
| TTS (ElevenLabs only) | `scripts/social/lib/tts.mjs` |
| Pictures (backdrop, title strip, captions, end card) | `scripts/social/lib/video-cards.mjs` |
| Renderer | `scripts/social/make-video.mjs` |
| Approval | `scripts/social/approve-video.mjs`, `lib/video-approval.mjs` (`videoEligibility()`) |
| Video days, the choice, the pre-post checks | `scripts/social/lib/video-daily.mjs` |
| Facebook posting (run by `daily-publish.mjs`) | `scripts/social/video-publish.mjs` |
| TikTok posting | `scripts/social/browser-publish.mjs` (`--kind video`) |
| Tests | `scripts/test/video.test.mjs`, `video-publish.test.mjs`, `video-followups.test.mjs` |

Kinds: `district-guide` and `buyer-answer`. A `walkthrough` (a video about one listing) is
deferred; lint refuses it with "not supported yet". The video days (Mon, Wed, Sat) are the
policy's `days`; the publishers read them (below).

## Render

```bash
run-capped node scripts/social/make-video.mjs --script marketing/video/scripts/v-buyer-broker-licence.json
# optional: --out <dir> (default ~/bona-data/video/renders/<id>/)  --key-file <file>  --dry-run
```

The voice is pinned in `policy.tts` (voice id and model); `--out` may not be under /tmp or /dev/shm. Always inside `run-capped` (4 GB box); output goes under `~/bona-data/video/renders/`, never `/tmp`.

1. **Lint** (`scriptProblems()`): no licence claim for Bona itself (the licence is the broker's), the
   FAL number only with the broker's name, no `{{...}}`, no "free valuation", no listing id, price,
   area figure or per-advert-licence explanation, a source on every line with a digit, a URL or an
   authority name, and every cited quote must still be in its source (`ref` = `file#item`).
2. **Voice**, one WAV per line, from the *spoken* text (`say` when present, else `ar`). The voice
   never speaks a URL, the FAL number, a phone number or an id; numbers are written in Arabic words
   in `say`. Lint refuses a number in any script (`\p{N}`: also ३ or ½) and any letter outside the
   Arabic script (Latin with accents, Cyrillic, Devanagari ...) in the spoken text. A hashtag may
   carry a year from 2020 to 2039 (`#جدة2026`); other runs of three or more digits are refused. Lines are cached under `<out>/lines/` by (voice, model, text), so a re-render costs
   nothing. ElevenLabs voice "Ali" (`MI88rOZjXbH22N8KHXUo`, `eleven_multilingual_v2`).
3. **Timeline**: 0.3 s lead, 0.25 s between lines, caption *i* on screen exactly while line *i* plays,
   2.5 s end card. Under 15 s or over 30 s is refused ("shorten line N").
4. **Pictures**: every caption is a Pango PNG (no Arabic goes to ffmpeg), checked against the safe
   area. Brand backdrop with a slow zoom, no property photographs. End card: `ctaCard()` with the
   broker line (`تعمل بونا عبر وسيطها المرخّص عبدالعزيز زيدان (رخصة فال 1100313556)`).
5. **Mux**: H.264 High, yuv420p, 30 fps, 1080x1920; AAC-LC 48 kHz 128 kbit/s; `+faststart`.
   Voice track normalised to -16 LUFS, true peak -1.5 dB (two-pass `loudnorm`).
6. **Review package** in the output folder: `video.mp4`, `voice.wav`, `sheet.jpg` (one frame per line
   plus the end card), `transcript.md` (Arabic, spoken text, gloss, sources) and `render.json`
   (every hash, durations, loudness, ffprobe).

Captions (the text a publisher will post) are the script's words, then the broker line, then the
AI-voice line, which is always last: «التعليق الصوتي مُولَّد آلياً.» / "AI-generated voice-over."
Hashtags travel separately.

## ElevenLabs key

From the environment (`ELEVENLABS_API_KEY`) or from `--key-file` (default
`~/.secrets/elevenlabs-saleh.env`, a line `ELEVENLABS_API_KEY=...`). The key is never printed,
logged or written (errors are redacted; `render.json` has no key). Spend: about 350 characters per
script. Only `elevenlabs` is allowed (`policy.tts.allowed`); any other engine throws.

## Approval

Every render writes an immutable review package, `renders/<id>/snapshots/<mp4sha12>-<manifestsha8>/`
(`video.mp4`, `render.json`, `transcript.md`; `.part` staging, never overwritten), and then the live
`render.json` last. `make-video` prints the snapshot folder and a ready review-copy name,
`<id>--<mp4sha12>-<manifestsha8>.mp4`. The manifest records the transcript's hash, and the transcript
lists the caption citations.

1. Copy `snapshots/<dir>/video.mp4` to the Desktop under the printed review-copy name.
2. The owner watches and listens to that copy.
3. Approve, naming the snapshot AND the copy:

```bash
node scripts/social/approve-video.mjs --snapshot ~/bona-data/video/renders/<id>/snapshots/<dir> \
  --watched <the copy you watched> --reviewer "<who watched and listened>"
# --mp4-sha256 <hex> may replace --watched. --snapshot is always required.
```

`--snapshot` is mandatory: a hash alone could match a newer package that has the same MP4 bytes but a
newer caption. `--watched` must hash to that snapshot's video. Every snapshot id anywhere in the copy's name must
be this snapshot's (a renamed copy such as `….mp4.mp4` or `… (1).mp4` is checked too), and a name
with `--` must be exactly `<id>--<snapshot id>.mp4` (a doubled `.mp4` is accepted); any other name
with `--` is refused. A plain name (`watched.mp4`) is bound by its bytes alone. `--watched` also refuses the live `video.mp4` and any path
that resolves to it.

The manifest is read FROM THE SNAPSHOT, not from the live `render.json`, so the approval records the
script, caption and audio hashes of the package that was watched. A later caption or citation edit
(even if it yields an identical MP4) gets a new snapshot and does not ride on an old watch; the
approval of the old package is refused because the script no longer matches, and eligibility fails on
the script or caption hash. `--watched` refuses the live `video.mp4` and any path that resolves to it.
One render at a time per folder (`render.lock`; a stale lock is deleted by hand), and approve
refuses while that folder's `render.lock` exists.

Approval re-checks the script (lint and quotes), the caption hash and the MP4 bytes, copies the MP4 to
`~/bona-data/video/approved/<mp4Sha256>.mp4` (`$BONA_DATA/video/approved` when `BONA_DATA` is set, the
folder the publishers read; mode 600, through a fresh `.part` file renamed over the path in one
step, so a link or stale file already there is replaced, never written through, and a running
publisher never sees the file missing; back it up with the rest of `~/bona-data`), and
writes the record to `marketing/video/approvals.json`, which goes in through a PR. x264 output is not
byte-reproducible, so a re-render needs a new approval (`--replace`). Re-rendering from the voice cache
adds a snapshot folder each time (about 2 MB); delete old ones by hand.

Captions are limited to 3 lines (the plan said 2): the ElevenLabs voice speaks more slowly than the
plan assumed, so lines are longer on screen, and 3 lines keeps them at a readable size.

`videoEligibility(id)` (the publishers' first check) names every reason a video cannot be used:
`not_approved`, `script_missing`, `kind_unsupported`, `script_invalid`, `quote_missing`,
`script_changed`, `caption_changed`, `voice_changed`, `policy_invalid`, `approval_expired` (90 days), `mp4_missing`, `mp4_changed`.
Editing a cited source (an FAQ answer, a district note) invalidates the video until it is approved again.

## Posting (PR-3a)

**Days.** Videos go out on the video policy's `days` (owner 2026-12-08: Mon, Wed, Sat; the Riyadh
date's weekday, as for the property days). Property posts keep Sun, Tue and Thu
(`marketing/daily/property-policy.json`); Friday rests. A test fails if a committed property day is
also a video day. On a video day no channel posts a property.

| Riyadh Mon, Wed, Sat | What happens | Timer |
|---|---|---|
| Facebook | the oldest approved video not yet posted there, as a Page Reel (Graph `/{page}/video_reels`) | `bona-daily@facebook` 20:30, then every 15 min to 22:45 |
| TikTok | the same rule, uploaded through Bona's Chrome (`browser-publish.mjs`) | `bona-browser@tiktok` 21:45, 22:15, 22:45 |
| Instagram | the same rule, as a Reel: a 1080-wide copy of the approved MP4, uploaded through the Graph API (PR-3b, below) | `bona-daily@instagram` 20:30, then every 15 min to 22:45 |
| LinkedIn | unchanged (Mon and Wed are off; Sat is not a LinkedIn day) | |

Which channels post automatically is the policy's `autoPublish`. **It is ON (`["facebook","tiktok","instagram"]`;
Instagram since PR-3b, 21 Dec 2026) again since 20 Dec 2026:** the owner OK'd the first cinematic-tour ad, BONA-W012 ("OK, post it"; docs/video-ads.md). It was OFF
from 19 Dec 2026 23:44, when the owner rejected the make-ad style ("I don't like the style anymore. So let's change
it up."; the approvals of BONA-005 and BONA-014 were taken out and the look `gallery-gold` is retired), ON on 19 Dec
2026 (BONA-W022 posted on Facebook and TikTok that evening), and OFF before that from the merge of PR-3a on 18 Dec
2026. To stop posts at once, see "Turn it off" below. A
channel in `channels` but not in `autoPublish` posts nothing on a video day and reports
`video-manual`; a hand run with `--kind video` (even with `--any-time`) is refused on it. No `autoPublish` key means nothing is automatic. Only `facebook`, `tiktok` and `instagram` are
accepted; anything else stops every run of every channel with "Invalid autoPublish".

**The choice.** Of the approvals that list the channel and were not yet published on it, the
oldest `reviewedAt` first (then the id). A published video never goes out on that channel again.
Before anything is recorded, the run checks the candidate (`checkVideo()` in `lib/video-daily.mjs`):

- `videoEligibility()`: status `approved`, within `validDays` (90) of `reviewedAt`, the script lint
  and quotes, the script, caption and voice hashes, and the approved MP4 (it must hash to
  `mp4Sha256`);
- the channel is in the approval's `channels` and in the policy's `channels`;
- the kind is in the policy's `kinds` and is the script's kind; no listing is bound;
- the MP4 has the approved size (`mp4Bytes`);
- the caption carries the broker line, and the AI-voice line is its last line, in both languages.
  The caption is checked, never rewritten.

A candidate that fails is passed over: the run logs it with its reason codes, tries the next
one, and the intent record names it in `passedOver`. If none passes, the run records
`skipped-no-approved-video` once that day (with the `refused` list) and exits 0. The heartbeat
for that is **down only on the day's last run** (Facebook: the 22:45 run; TikTok: a run that ends
at or after 22:45). Earlier runs say nothing. So the owner hears once that the queue is empty.

Immediately before the intent, on the real clock, the run checks everything again (approvals.json
is read again). It also reads the exact bytes that will be sent and checks their size and hash.
On TikTok it also checks the copy staged for the Windows Chrome. Any change stops the run with
"changed during preflight; nothing recorded or sent".

**Facebook.** `daily-publish.mjs facebook` calls `videoDaily()` (`video-publish.mjs`) before the
property path. It checks the Page identity, then the steps run in this order:

1. The Page token is fetched.
2. The checks above run again.
3. The run writes `intent` (fsync'd) to `~/bona-data/daily/video.jsonl`.
4. It posts a Page Reel in Meta's three calls (`postReel()` in `lib/facebook.mjs`, Graph v27.0):
   `/video_reels` start (gives the video id), ONE upload of the verified bytes (the approved MP4 itself) to
   `rupload.facebook.com`, and `/video_reels` finish with `is_ai_generated=true`, the caption (`ar`, `en`, the
   hashtags, blank lines between) and the Arabic title. Only the finish call makes the video visible.
5. Then it records the result:
   - `published` (with `fbVideoId`), also in `~/bona-data/fb/published.jsonl` with `kind:"video"`;
   - `confirmed-not-published` when the start or the upload failed, so the finish call was never sent (the
     next run retries with a new upload);
   - `uncertain` (with `fbVideoId`) when the finish call was sent but not answered with `success`.

The run uses a per-channel lock (`~/bona-data/daily/.video-facebook.lock`). The id is
`bona-video-fb-<date>`.

**Meta's AI label (Facebook and Instagram, since 26 Dec 2026).** Meta wants its own label on realistic video or sound
made with AI, and every approved video has an AI voice. So both posts send `is_ai_generated=true`: Instagram on the
container (`publishReel()`), Facebook on the finish call. The field is part of the one request, so a post never goes out
without it: when Instagram refuses it, the container fails (nothing recorded, the next run retries, down from 22:30);
when Facebook refuses it, the finish call fails (`uncertain`, down at once). Never take the field out to get a post
through. Read it back on Instagram with `GET /{igMediaId}?fields=is_ai_generated`; Meta documents no read for
Facebook, so look for "AI info" on the Reel. The AI-voice line in the caption stays as well. A video posted by hand
needs the label too: `facebook-post.mjs post-video` uses `/videos`, which has no such field, so never post an
AI-voiced video with it.

**Instagram install step.** The Reel run needs more memory and time than the unit template gives, so
`ops/systemd/bona-daily@instagram.service.d/ig-reel.conf` must be a drop-in of the live unit. `install-daily.sh` installs it.
Since PR 199 (22 Dec 2026) the repo's daily units match the owner PC's (node v24.23.0, the IPv4 drop-in). On a
machine whose units differ from the repo's (check `systemctl --user cat bona-daily@instagram` first), install only
the drop-in by hand:
`mkdir -p ~/.config/systemd/user/bona-daily@instagram.service.d && install -m 644 ops/systemd/bona-daily@instagram.service.d/ig-reel.conf ~/.config/systemd/user/bona-daily@instagram.service.d/ && systemctl --user daemon-reload`,
then check `systemctl --user show bona-daily@instagram -p MemoryMax -p TimeoutStartUSec` (1536M, 25 min).

**Instagram (PR-3b).** `daily-publish.mjs instagram` calls the same `videoDaily()`. Ordered on 21 Dec 2026 by the
orchestrator after the owner's "Same as you always post, you're supposed to be connected": the Reel goes through
Bona's own Graph API connection (the system user that posts the daily carousels; its token has
`instagram_content_publish`), never through a browser. It checks the Instagram identity and the 24 h publishing
quota, then:

1. **The Instagram copy** (`lib/ig-reel-copy.mjs`). The Reels API takes at most 1920 columns and 25 Mbps, and the
   approved masters are 2160x3840, so the Reel is a 1080-wide copy of the approved MP4: the same picture and sound,
   scaled (Lanczos), H.264 CRF 17 capped at 20 Mbps, AAC 128k. It is made once with `ffmpeg` (on the unit's PATH,
   `~/.local/bin`) and kept as `~/bona-data/video/ig/<approved sha256>-1080.mp4` with a `.json` sidecar; every run
   checks it (1080 wide, the same height ratio and duration, the sidecar's SHA-256) and remakes it when it fails. An
   approved MP4 already 1080 wide or less is posted as it is.
2. **The container:** `POST /{ig}/media` with `media_type=REELS`, `upload_type=resumable`, the caption,
   `share_to_feed=true` and `is_ai_generated=true`, then ONE `POST https://rupload.facebook.com/ig-api-upload/<version>/<container>` with the
   copy's bytes (the token only in its `Authorization: OAuth` header), then polls until `FINISHED` (every 10 s, up to
   10 min). Nothing is visible on Instagram yet, so a failure here records nothing; the next run (every 15 min to
   22:45) retries, and the unused container expires by itself.
3. The checks above run again (the slot on the real clock, `checkVideo()`, the approved MP4's hash, the caption).
4. The run writes `intent` (fsync'd, with `containerId` and `igCopySha256`) to `~/bona-data/daily/video.jsonl`.
5. `POST /{ig}/media_publish`, then the permalink. It records `published` (with `igMediaId`, `permalink`), or
   `uncertain` (with `containerId`) when media_publish was sent but not answered.

The caption is the one Facebook posts (`ar`, `en` when there is one, the hashtags; for a listing ad the approved
Arabic caption, then the hashtags), checked against Instagram's limits (2,200 characters, 30 hashtags), never
rewritten. The lock is `~/bona-data/daily/.video-instagram.lock`; the id is `bona-video-ig-<date>`. Nothing is written
to `~/bona-data/ig/published.jsonl` (the carousel publisher's ledger).

**TikTok.** `browser-publish.mjs tiktok` on a video day (or `--kind video --any-time` by hand)
uses the same choice and checks. There is no render and no catalogue. The approved MP4 is copied
to the run's work folder as `tiktok-<id>.mp4`, and the copy must be byte-identical. The copy staged
for the Windows Chrome must hash to the approval too.

The caption is the video's Arabic title line, unless the caption already carries it, then the
approved Arabic and English blocks, then the TikTok core tags and the script's hashtags (at most
10). The limit is 2,200 characters: tags are dropped first, then the English block; if it still
does not fit, the run stops.

The binding evidence the confirmation must see is the Arabic title. The confirmation polls
TikTok Studio for up to 10 minutes; for a property it is 6. The ledger is the usual
`~/bona-data/tiktok/published.jsonl`, `kind:"video"`, with `itemId` and `mp4Sha256`. Everything
else (intent, uncertain, the strict ledger, the runbook) is as in `docs/browser-publishing.md`.
`--kind video` is for TikTok only. A hand run whose `--kind` does not fit the day (`--kind video` on
a day that is not a video day, `--kind property` or `education` on a video day or on a day that is
not a property day), or `--kind video` while TikTok is not in `autoPublish`, posts nothing and
returns `kind-mismatch`, which sends no heartbeat; `--any-time` overrides the day, never
`autoPublish`. Just before the intent (after the upload, which can take minutes) the approval, the
MP4 hash and the caption are checked once more, and the approval must still be valid 15 minutes
later (the wait for the Post button and its checks come after). If not, the draft is discarded and
nothing is recorded (`not-due`; on the day's last run that reports down, as any day without a
post). Dry and render-only runs copy the MP4 under `~/bona-data/tiktok/dry/` and remove it when the
run ends; render-only returns no file.

**Blocking.** An `intent` or `uncertain` with nothing settling it blocks the channel on every day:

- An open Facebook or Instagram video blocks that channel's property days and rest days too.
  `daily-publish.mjs` checks `video.jsonl` before the property path.
- An open Facebook or Instagram property post blocks that channel's video day.
- TikTok has one ledger for property and video, so either one blocks both.

While a channel is blocked by an open video attempt, or on TikTok by any open post, its heartbeat
is down at once. When an open property post blocks a Facebook or Instagram video day, the run fails
as on a property day and the heartbeat goes down from 22:30 only (the property rule).

A `published` line names its video by its own `itemId` or by the `itemId` of the latest `intent`
before it with the same `id`. A published video line that names no video either way stops that
channel's video days (`uncertain`, "names no video") until its `itemId` is added, so the same video
cannot go out twice. So does a line whose `itemId` differs from that intent's (both videos count as
posted; correct the line).

### Listing ads (kind `listing-ad`)

A cinematic-tour ad (format `cinematic-tour`, the /bona-ad v2 skill) is approved with `approve-ad-v2.mjs` against its
committed manifest (docs/video-ads.md, "Cinematic tour (v2)"); its record is a `listing-ad` record like the ones below,
so everything in this section applies to it. Listing ads are held to the ad voice `policy.adTts` (Abdulrahman, owner
20 Dec 2026); a make-ad cut voiced with `tts` (Ali) is refused (`voice_changed`).

A listing ad (`make-ad.mjs`, `docs/video-ads.md`) sells one live listing, so its approval is bound
to that listing, which "walkthroughs are deferred" refuses for every other kind. Each cut is approved
on its own with `approve-ad.mjs`, for the channels it is made for: the TikTok cut for TikTok, the
Reels cut for Facebook and Instagram.

```
node scripts/social/approve-ad.mjs --ad ~/bona-data/video/ads/ad-bona-w022 --cut tiktok \
     --reviewer "<who checked every frame, and the owner's word it relies on>" [--mp4-sha256 <sha>]
```

The owner chose fully automatic approval (16 Dec 2026), so the session that made and checked the ad may
approve it. approve-ad checks the render (MP4 bytes, the layout gate, the voice), that the committed
`marketing/video/ads/<listingId>.json` is the script the cut was rendered from, the script lint against
the listing as it is now, and that the caption is still what the listing gives. It copies the MP4 to
`~/bona-data/video/approved/<mp4Sha256>.mp4`, checks that the publishers accept it, and writes the
record (id `v-ad-<listing id>-<cut>`, valid `adValidDays` = 30 days) into `approvals.json`, which ships
by PR like every approval.

At every post the publisher checks the ad again (`lib/ad-approval.mjs`): the listing is still on the
website, `available`, not rent, with no photo note, and with the same slug and price as approved; the
committed script still hashes to the approved one; the approved MP4 still hashes to the approved bytes;
and the approved Arabic caption still carries the advertiser line with the FAL number, the listing's
link and price digits, and the AI-voice line last. A failing ad is passed over (`listing_unavailable`,
`price_changed`, `listing_changed`, `listing_gone`, `script_changed`, `caption_unfit`, ...). The caption
is posted as approved (Arabic, no English block), then the hashtags. A later edit of the listing's
texts does not stop an approved ad: the lint ran when it was rendered and again when it was approved.

### Turn it off

- **At once** (no PR, both kinds of post): switch `post_facebook`, `post_tiktok` or `post_instagram` OFF on
  the Bona dashboard (`post_instagram` also stops the daily Instagram carousels). The channel then posts nothing on any day (`paused`, heartbeat up) until it is switched on.
- **Videos only:** set `"autoPublish": []` in `marketing/video/policy.json` by a reviewed PR (or remove
  one channel). Video days then report `video-manual`; property days are unchanged. Switch the
  dashboard switch on again after that PR merges.
- **One ad:** remove its record from `approvals.json` by a PR; the next one in the queue goes instead.

### Instagram by hand (only while Instagram is out of `autoPublish`)

Since PR-3b Instagram posts by itself; this is for a day when it is taken out of `autoPublish`. **Record every hand
post** with a `published` line in `~/bona-data/daily/video.jsonl` (as in "Settling an uncertain Instagram video"
below, with `"manual":true`), or the automatic run posts the same video again when Instagram is back in
`autoPublish`. The 21 Dec 2026 hand post of BONA-W012 is recorded that way.

Take the oldest approved video that lists `instagram` and has no Instagram `published` line yet
(the videos already out, hand-settled lines included, are what the automatic run counts; list them with
`node --input-type=module -e "import fs from 'node:fs'; import {publishedVideos} from './scripts/social/lib/video-daily.mjs'; const ev=fs.readFileSync(process.env.HOME+'/bona-data/daily/video.jsonl','utf8').split('\\n').filter(Boolean).map(l=>JSON.parse(l)); const r=publishedVideos(ev,'instagram'); console.log([...r.ids], r.unknown, r.conflicts)"`
from a repository checkout; skip those, and stop if `unknown` or `conflicts` is not empty): `~/bona-data/video/approved/<mp4Sha256>.mp4` (the hash is in
`marketing/video/approvals.json`). Print its caption from a repository checkout:

```bash
node --input-type=module -e "import {loadScript,loadPolicy,composeCaption} from './scripts/social/lib/video-script.mjs'; const c=composeCaption(loadScript('marketing/video/scripts/<id>.json'),loadPolicy()); console.log([c.ar,c.en,c.hashtags.join(' ')].join('\n\n'))"
```

A listing ad (`v-ad-…-reels`) has no `scripts/<id>.json`: its caption is the approved one in
`approvals.json`. First check that the approval still holds for Instagram (listing available, same
price, approval not expired): `node --input-type=module -e "import {checkVideo} from
'./scripts/social/lib/video-daily.mjs'; import {approvedDirFor} from './scripts/social/lib/video-approval.mjs';
const c=checkVideo('<id>',{channel:'instagram',approvedDir:approvedDirFor()}); console.log(c.ok ? 'OK' : c.reasons)"`
must print `OK`. Then print the caption with:

```bash
node --input-type=module -e "import fs from 'node:fs'; const a=JSON.parse(fs.readFileSync('marketing/video/approvals.json','utf8'))['<id>']; console.log([a.caption.ar,a.caption.hashtags.join(' ')].join('\n\n'))"
```

Post it as a Reel with that caption, unchanged, and with Meta's AI label on (a 1080-wide copy if the MP4 is wider, as above). The
agents' Chrome is not signed in to Meta (21 Dec 2026); the 21 Dec post went through the Graph API with the
same steps as the publisher. Then write the `published` line.

### Settling an uncertain Facebook video

The run exits 1 and the heartbeat is down ("Facebook video publication unconfirmed ... recorded
uncertain"). Wait 10 minutes: a finish call that timed out can still go through. Then look at the Page: Meta Business
Suite → Content → Reels (or the Page's Reels tab). Find a Reel with the attempt's caption posted after the `intent`
line's `at`. The `uncertain` line has its `fbVideoId`; `GET /v27.0/<fbVideoId>?fields=status` with the Page token
shows its `publishing_phase` (an upload that was never finished is not visible to anyone). Then append
ONE line to `~/bona-data/daily/video.jsonl` for the open id. Use the `date`, `id` and `itemId` of
the `intent` line:

- Live (it is never posted again on Facebook):
  `{"channel":"facebook","date":"YYYY-MM-DD","id":"bona-video-fb-YYYY-MM-DD","kind":"video","itemId":"v-…","status":"published","fbVideoId":"…","manual":true,"at":"…"}`
- Not there (the next run on a video day posts it):
  `{"channel":"facebook","date":"YYYY-MM-DD","id":"bona-video-fb-YYYY-MM-DD","kind":"video","itemId":"v-…","status":"confirmed-not-published","evidence":"checked the Page videos by hand","at":"…"}`

`at` is the current UTC time (`date -u +%FT%TZ`). A half-processed video on the Page is "live":
delete it by hand first if you want it posted again, then record `confirmed-not-published`.

### Settling an uncertain Instagram video

The run exits 1 and the heartbeat is down ("Instagram reel publication unconfirmed ... recorded uncertain with
container <id>"). Read the container (with `~/.secrets/bona-meta-graph.env` loaded; prints no token):

```bash
node --input-type=module -e "const r=await fetch('https://graph.facebook.com/v26.0/<containerId>?fields=status_code,status&access_token='+process.env.META_ACCESS_TOKEN); console.log(await r.json())"
```

- `PUBLISHED`: it is live. Find it in the account's Reels (or `GET /{ig}/media?fields=id,permalink,timestamp`) and
  append `{"channel":"instagram","date":"YYYY-MM-DD","id":"bona-video-ig-YYYY-MM-DD","kind":"video","itemId":"v-…","status":"published","igMediaId":"…","permalink":"…","manual":true,"at":"…"}`.
- `FINISHED` right after the failed run is not proof: a `media_publish` that timed out can still finish. Wait at
  least 10 minutes, read the container again and look for the Reel in `GET /{ig}/media?fields=id,permalink,timestamp`
  (a Reel posted after the `intent` line's `at`). Live: settle it as `PUBLISHED` above.
- `EXPIRED` or `ERROR`, or `FINISHED` 10 minutes later with no new Reel in the media list: it was not published. Append
  `{"channel":"instagram","date":"YYYY-MM-DD","id":"bona-video-ig-YYYY-MM-DD","kind":"video","itemId":"v-…","status":"confirmed-not-published","evidence":"container <id> status <code>","at":"…"}`;
  the next run on a video day posts it again (with a new container).

Use the `date`, `id` and `itemId` of the `intent` line; `at` is the current UTC time.

**TikTok:** settle as in `docs/browser-publishing.md` ("To unblock `uncertain`"), with the video's
Arabic title as the evidence. Use `"kind":"video","itemId":"v-…"` in the `published` line, so the
video is not posted again on TikTok.

### Rollback

- **One channel:** remove it from `autoPublish` in `marketing/video/policy.json` (a PR). From the next
  deployed commit its video days post nothing and report `video-manual` (heartbeat up). Settle any
  open attempt first, because a blocked channel stays blocked.
- **No automatic video at all, quickly:** set `"autoPublish": []` (a PR). The video policy's channels
  (Instagram, Facebook, TikTok) then report `video-manual` on video days; LinkedIn is as before, and
  nothing else changes. Prefer this to a revert.
- **Everything (code):** first settle any open video attempt (above): after the revert nothing reads
  `video.jsonl`, so an open Facebook video would stop blocking and alerting without being settled.
  Then revert the PR #127 squash commit on main (`git revert <that commit>` on a branch, through a
  PR). Video days then become the property policy's off days again (`off-day`, nothing posted). The
  ledgers, `video.jsonl` and the approvals stay as they are. That one commit also holds the PR #123
  follow-ups (the `--watched` name rule, the approved copy, `render.lock`, the speech and hashtag
  lint, step 1 of the ledger runbook) and, if PR #119 was not merged to main on its own first, the
  property cadence (Sun, Tue, Thu). The revert takes those out too: re-apply PR #119's cadence (and
  the PR #123 follow-ups) afterwards if they are wanted.
