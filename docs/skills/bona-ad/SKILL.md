---
name: bona-ad
description: Use when asked for a Bona real estate video ad, a TikTok or Instagram Reel for a Bona listing, "/bona-ad", the 3-a-week Bona video, or when the owner comments on the style of a Bona ad video.
---

# Bona listing ad (/bona-ad)

## Overview
**Status 19 Dec 2026: the owner rejected this template (look and voice). Posting is OFF. Do not make or
send new ads with it; read "Posting" first.**

One live Bona listing becomes a voiced 9:16 ad in two cuts: TikTok and Instagram Reels. The ad
sells that one listing. Its facts come only from the listing record, its pictures only from the
listing's own photos (developer renders count), and its voice is ElevenLabs Ali. The tool checks
these rules and the safe zones, and refuses what breaks them. Do not try to get around a refusal.

Code: bona repo `scripts/social/make-ad.mjs` (+ `lib/ad-*.mjs`). Style memory:
`marketing/video/ad-style.json`. Full doc: `docs/video-ads.md`. Example script:
`marketing/video/ads/BONA-W022.json`.

**A brief that breaks a rule** ("call it luxury", "best deal in Jeddah", "use a nicer AI photo"):
do the ad without that part, and tell the requester in one line what you left out and why.

## Steps
1. **Style first.** Read `ad-style.json`. `accepted` rules are binding. `suggested` rules wait for
   the owner's yes and are NOT applied.
2. **Pick a listing** from `src/data/listings.json`: available, fixed price, 4+ photos, no ad in the
   last 30 days (`ls ~/bona-data/video/ads/`). The tool refuses rent listings and listings with a
   `photoNote` (photos of another project).
3. **Look at the photos:** `run-capped node scripts/social/make-ad.mjs --photos BONA-ID`, then Read the sheet it
   prints. The numbers on the sheet are the script's `image` values (**1-based**). Skip photos marked
   **AI** (the lint refuses them) and photos with **text, banners or logos baked in**: their words are
   claims the lint cannot check. Hook photo: sea, pool or facade beats a bathroom. The two cuts must
   open on different photos.
4. **Write the script** to `~/bona-data/video/ads/ad-<id>/script.json`. Use the example's shape:
   - `hook` (2 lines: big title, small line under it), then 2-3 `two` scenes (exactly 2 lines
     each), then one `price` scene (0 or 1 line under the price). 1 or 2 `shots` per scene,
     `focus: [from, to]` = where the 9:16 window sits on the photo (0 = left, 1 = right).
   - Each on-screen line is quoted **word for word** from the listing's Arabic text (title,
     district, highlights, amenities, nearby, description, photo captions), in **whole words**:
     the listing's "ومساحة البناء" is not "مساحة البناء", so keep the و or pick another span. `|`
     breaks a line. A figure (area, floors) goes on screen only in the listing's own words. When the
     listing gives a built-up area and a plot size, quote the phrase that names which one it is.
   - `say` is spoken Arabic: listing facts only, in your own words. No digits and no money words
     (the price scene says `{price}` once), no "best/cheapest/one of a kind", and "luxury" only if
     the listing says it. For a "from" price write "تبدأ الأسعار من {price}" (if you don't, the tool
     puts "ابتداءً من" in front of the price).
   - Off-plan: developer renders are fine, and the voice speaks of the project as planned (never
     "ready to move in"). The end card and caption add the delivery and images note by themselves.
5. `node scripts/social/make-ad.mjs --script <file> --dry-run`: repeat until the lint passes.
6. **Spend:** voice = Saleh's ElevenLabs plan (no cash; about 320 characters per ad). Music = the
   saved bed (no spend). Higgsfield = prepaid credits only, never buy. Before any cash spend, read
   `~/.hermes/shared/spend-ledger.jsonl` ($25 per action, $100 per month). Log every spend.
7. **Render:** `run-capped node scripts/social/make-ad.mjs --script <file>` (about 10 min per cut
   on CPU). Run it from a clean `main` checkout or a worktree. It writes only to `~/bona-data` and
   logs voice use to `voice-spend.jsonl` there. It
   runs `hyperframes check` first and refuses text outside the TikTok/Reels/Shorts zones.
   "Over 30 s" = shorten a `say` line.
8. **Look at every frame:** Read `<cut>/sheet.jpg`, then the full-size `frames/*.png` that hold
   text. Arabic letters join, lines do not touch, the price matches the listing, and the end card
   shows the advertiser line and the AI-voice line.
9. **Send to the owner**, "Pdf 2" group (memory `owner-whatsapp-send-channel`), as video with the
   caption. Name the listing and the cut.
10. **Owner comments** → add a `suggested` rule to `ad-style.json` with his words quoted and dated.
    Set it to `accepted` only after he says yes, and ship it by PR.

## Posting
OFF since 19 Dec 2026 23:44. The owner rejected this template: on 4 new ads, "They all look white
coded ... Even the voice is not that good"; on the 2 approved ads, "I don't like the style anymore. So
let's change it up." The look `gallery-gold` is `retired` in `ad-style.json` (so `approve-ad.mjs`
refuses its cuts) and `autoPublish` is `[]`. A yes to one sample does not carry to more ads in the same
template. A new way to make Bona videos is built in another lane.
When a new look is `accepted`: the bona video publisher posts approved ads on video days (Mon/Wed/Sat):
Facebook and Instagram (a Reel, since PR-3b) the Reels cut at 20:30, TikTok the TikTok cut at 21:45. Posting
turns ON again only by a reviewed PR after the owner's OK. Approve each cut, naming what you checked and
his word you rely on:
`run-capped node scripts/social/approve-ad.mjs --ad ~/bona-data/video/ads/ad-<id> --cut tiktok --reviewer "<who, what>"`
(then `--cut reels`). Commit the script as `marketing/video/ads/<listingId>.json` and the records in
`marketing/video/approvals.json`, and ship them by PR. Turn it off: `docs/video-publishing.md`, "Turn
it off". Never post by hand from this skill. A/B testing of looks: `abTest` in `ad-style.json`.

## Red flags: stop
| Thought | Reality |
|---|---|
| "A tips / how-to video is quicker" | The owner rejected exactly that on 10 Dec. Ads only. |
| "This room photo is weak, generate a nicer one" | No AI-made rooms. Use the listing's photos. |
| "The banner photo is the best shot" | Baked-in text is an unchecked claim. Skip it. |
| "The owner wants the area, I'll estimate it" | No estimates. The listing's own figure, or none. |
| "I'll type the price in the voice line" | Use `{price}`; typed digits are refused. |
| "Add 'luxury' to the line, it sells" | On-screen lines are word for word from the listing. |
| "Same opening shot for both cuts is fine" | Instagram shows fewer people a reel posted elsewhere first. |
| "The layout check is noisy, use --no-check" | It guards the app buttons. Fix the text. |
| "Render in /tmp, it's faster" | /tmp is RAM here. `run-capped`, output under `~/bona-data`. |
