# Voiced Arabic videos (render and approval; no publishing yet)

PR-2 of the video plan. It renders a voiced 9:16 video from a script and records a human's
approval of that exact video. It posts nothing: publishing is a later PR (PR-3a/3b).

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
| Tests | `scripts/test/video.test.mjs` |

Kinds: `district-guide` and `buyer-answer`. A `walkthrough` (a video about one listing) is
deferred; lint refuses it with "not supported yet". `video days` (Mon, Wed, Sat) are in the
policy but nothing reads them until the publishing PR.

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
   in `say`. Lines are cached under `<out>/lines/` by (voice, model, text), so a re-render costs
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

The owner watches AND listens, then:

```bash
# 1. watch a COPY of the snapshot, not the mutable video.mp4 (for example the Desktop copy of
#    ~/bona-data/video/renders/<id>/snapshots/<sha12>.mp4)
# 2. approve by passing the copy you watched:
node scripts/social/approve-video.mjs --render ~/bona-data/video/renders/<id>/render.json \
  --watched <the copy you watched> --reviewer "<who watched and listened>"
```

`--watched <file>` (or `--mp4-sha256 <hex>`) is required. It must hash to render.json's `mp4Sha256` and to the MP4 on disk, so a re-render after you watched is refused. Every render also writes an immutable `snapshots/<sha12>.mp4`. One render at a time per folder (`render.lock`; a stale lock is deleted by hand). `render.json` is written last. It re-checks the script (lint and quotes), the caption hash and the MP4 bytes, copies the MP4 to
`~/bona-data/video/approved/<mp4Sha256>.mp4` (mode 600; back it up with the rest of `~/bona-data`),
and writes the record to `marketing/video/approvals.json`, which goes in through a PR.
x264 output is not byte-reproducible, so the approval binds the bytes: a re-render needs a new approval
(`--replace`).

`videoEligibility(id)` (used later by publication) names every reason a video cannot be used:
`not_approved`, `script_missing`, `kind_unsupported`, `script_invalid`, `quote_missing`,
`script_changed`, `caption_changed`, `voice_changed`, `policy_invalid`, `approval_expired` (90 days), `mp4_missing`, `mp4_changed`.
Editing a cited source (an FAQ answer, a district note) invalidates the video until it is approved again.

## Not here yet

Publishing to Facebook, TikTok and Instagram, walkthroughs, video days, the empty-queue alert.
`validate-approval-package.mjs` is not reused: it requires silent 6-15 s clips.
