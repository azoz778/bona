# Listing ads (/bona-ad): one live listing, two cuts

A listing ad is a voiced 9:16 video that sells ONE live Bona listing. It is made in two cuts:
TikTok and Instagram Reels, each opening on a different photo. Owner rules behind it: Bona videos
must be ads (2026-12-10), ElevenLabs voice Ali (2026-12-09), real pictures only (2026-11-27),
two cuts, then A/B testing of looks (2026-12-16).

Posting is OFF since 19 Dec 2026 23:44. The first ad (BONA-W022) posted on Facebook and TikTok on
19 Dec; that night the owner rejected this ad style, look and voice ("They all look white coded ...
Even the voice is not that good"; "I don't like the style anymore. So let's change it up."). The look
`gallery-gold` is `retired` in `ad-style.json`, so `approve-ad.mjs` refuses its cuts, and the video
policy's `autoPublish` is `[]`. A new way to make Bona videos is built in another lane. When a new
look is accepted: approve each cut with `approve-ad.mjs`, ship the record by PR, and turn posting on
by a reviewed PR after the owner's OK: `docs/video-publishing.md`, "Listing ads" and "Turn it off".

## Pieces

| Piece | File |
|---|---|
| Command | `scripts/social/make-ad.mjs` |
| Script lint, listing gate, quotes | `scripts/social/lib/ad-script.mjs` |
| HyperFrames project (scenes, end card) | `scripts/social/lib/ad-hyperframes.mjs` |
| Price in Arabic words (the voice never reads digits) | `scripts/social/lib/ad-words.mjs` |
| Style memory (looks, rules, A/B record) | `marketing/video/ad-style.json` |
| Example script | `marketing/video/ads/BONA-W022.json` |
| Skill for Claude sessions | `docs/skills/bona-ad/SKILL.md` (copy to `~/.claude/skills/bona-ad/`) |
| Tests | `scripts/test/ad.test.mjs` |

## The script

```json
{ "version": 1, "id": "ad-bona-w022", "kind": "listing-ad", "listingId": "BONA-W022", "look": "gallery-gold",
  "scenes": { "pool": { "type": "two", "shots": [{ "image": 4, "focus": [0.5, 0.6] }],
                        "lines": ["مسبح خاص", "بين المنزل والبحر"], "say": "مسبح خاص، بين المنزل والبحر." }, "...": {} },
  "cuts": { "tiktok": ["hook-tiktok", "pool", "garden", "inside", "price-tiktok"], "reels": ["hook-reels", "..."] },
  "cta": { "say": "احجز معاينتك الآن على واتساب." } }
```

The lint (`adScriptProblems`) refuses:
- an on-screen line that is not word for word in the listing's Arabic text: title, district,
  highlights, amenities, nearby, description and photo captions (`|` only breaks a line);
- a digit, Latin letters, a link, licence talk, a Bona licence claim or a free offer in `say`;
- "best / cheapest / one of a kind" in `say` or the call to action, and "luxury" words the listing
  itself does not use;
- a price scene without `{price}`, `{price}` anywhere else, and money words outside it. `{price}`
  becomes the listing's price in words ("from" prices get «ابتداءً من» unless the line already says
  «من» before it), and the on-screen digits come from the listing record;
- an image that is not one of the listing's own, or a file made with an AI tool (`aiease`, ...);
- cuts that do not open with a hook, do not have exactly one price scene, or open on the same photo;
- a listing that is not live, has no fixed price, has fewer than 4 photos, is for rent (no rental
  period yet) or has a `photoNote` (photos of another project).

The end card is not in the script. It is built from `src/data/site.json` and the listing: logo,
"تواصل معنا على واتساب", the WhatsApp number, the advertiser line (Abdulaziz Zaidan, FAL
1100313556), the REGA ad-licence number when the listing has a valid one (owner waiver of
2026-10-05 otherwise), the asking-price note (off-plan: plus delivery, specs and images per the
developer), and «التعليق الصوتي مُولَّد آلياً.».

## Render

```bash
run-capped node scripts/social/make-ad.mjs --photos BONA-W022   # numbered photo sheet (whole photos) for picking shots
node scripts/social/make-ad.mjs --script ~/bona-data/video/ads/ad-<id>/script.json --dry-run   # lint + voice text
run-capped node scripts/social/make-ad.mjs --script ~/bona-data/video/ads/ad-<id>/script.json  # both cuts
# --cut tiktok|reels   --out DIR (not under /tmp)   --music FILE   --key-file FILE
```

Needs a HyperFrames runtime outside the repo (CI never installs it):
`npm install --prefix ~/.local/share/bona-ad hyperframes@0.10.29 gsap@3.12.2`
(override with `BONA_HYPERFRAMES_BIN` / `BONA_GSAP_JS`). The project has no network URL: GSAP,
fonts, logo, photos and audio are copied into it. HyperFrames runs with its telemetry off and
without our keys or tokens in its environment. Before the render, `hyperframes check` must pass:
no error and no text outside the TikTok, Reels or Shorts safe zones (`check.json` per cut).

Output, `~/bona-data/video/ads/<id>/`: `lines/` (the voice cache; one ElevenLabs call per
distinct text, then the look's tempo and the edge silences trimmed), `photos/`, and per cut
`video.mp4` (H.264 1080x1920, AAC, -14 LUFS), `frames/*.png` (frame 0, every scene, the end
card), `sheet.jpg`, `caption.txt`, `hashtags.txt`, `check.json` and `render.json` (hashes,
times, voice text, checks). `voice-spend.jsonl` gets one line per run (characters sent).
Length is 15-30 s; past that the command refuses and names the cut.

Spend: about 320 voice characters per new ad on the ElevenLabs plan (no cash). The music bed
(`~/bona-data/video/music/bona-ad-bed-1.mp3`, 4.66 prepaid Higgsfield credits on 2026-12-18)
is reused by every ad.

## Style memory

`ad-style.json → looks` drive the render (colours, type sizes, scrim, voice tempo, music).
`rules` are for whoever writes a script. An owner comment on a video becomes a `suggested` rule
with his words quoted. It is applied only after he says yes, and then it ships by PR.
`abTest` records the look of each posted ad, so looks can be compared once posting is on.

## Undo

To stop posting: `docs/video-publishing.md`, "Turn it off". The renderer itself runs only by hand.
Renders under `~/bona-data/video/ads/` and the approved copies under `~/bona-data/video/approved/`
can be deleted by hand once no approval names them.
