# Bona Calls page: every call in one list (plan, 13 Dec 2026)

Owner, 13 Dec 2026: "do the same as TK, but with the recordings and everything". Bona has no PBX (owner decision), so
"same as TK" is TK's dashboard part: one row per call, recording, transcript, summary, caller, lead, missed calls.

## Owner answers (asked once, 13 Dec 2026)
- Recordings (audio) are kept **1 year**. Call text (transcript, summary) is kept 5 years, like the WhatsApp chats.
- **Every signed-in team member** may play recordings and read transcripts. Deleting a call is the owner's.
- Past calls: the phone line's records and the website calls. **No old Retell rows.**

## 1. bona-api (this repo)
- **Migration v12** (additive; v11 code never reads it, so a code rollback still starts): table `calls`, one row
  per call, `call_id` primary key, `kind` `phone|web`, times in ms, `caller_e164` (digits, as `leads.phone_e164`;
  null when hidden or web), `end_reason`, `missed`, `language`, `lead_id` (web calls: the lead the call's
  create_lead saved), `summary`, `turns`/`details`/`listings` (JSON), `page` (web), `audio_status`, `audio_file`,
  `audio_bytes`, `audio_sha256`, `audio_at`, `received`.
- **lib/calls.mjs**: the store (validate + cap + upsert a phone record, store its audio, add a web call, list, get,
  delete one call or every call of a number, retention), no network.
- **Upload from the PC** (bona-line `call_upload.py`), off unless `BONA_CALLS_UPLOAD_SECRET` is set (then 404):
  - `POST /v1/calls` body = the `bona-call-record/1` JSON (cap 512 KiB). Idempotent by `call_id`: a resend replaces
    the text fields, never the stored audio. Answer `200 {"ok":true,"audio":"wanted"|"stored"|"none"}`.
  - `PUT /v1/calls/<call_id>/audio` body = MP3 bytes, `Content-Type: audio/mpeg` (cap 16 MiB). Only for a known phone
    call whose record does not say the caller declined recording (`audio.status` "declined" or
    `details.recording_declined` true: 409 `declined`, nothing stored). Same bytes again: 200. Answer
    `200 {"ok":true,"sha256":"<hex>","bytes":N}`.
  - Signed: `X-Bona-Timestamp: <unix seconds>` (within 300 s of the server clock) and
    `X-Bona-Signature: v1=<hex HMAC-SHA256(secret, ts + "\n" + METHOD + "\n" + path + "\n" + sha256hex(body))>`,
    compared in constant time. Bad or missing: 401 `unauthorised`, nothing read past the cap.
  - Logs carry the call id and outcome only, never a phone number or text.
- **Audio files**: `<BONA_DATA>/call-audio/<call_id>.mp3`, dir 0700, file 0600, written atomically. Never under a web
  root; served only by the signed-in route below.
- **Website calls**: `lib/webcall.mjs end()` also writes the `calls` row (kind `web`, no audio; the transcript lines
  "Visitor: ..." / "AI: ..." become turns), with the lead id that the call's `create_lead` saved (store `markLead`
  now keeps it). calls.jsonl stays as it is.
- **Backfill** `bin/calls-backfill.mjs` (one time, idempotent): the `engine: "webcall"` rows of calls.jsonl. Retell
  rows are skipped (owner). The phone calls come in through the uploader itself.
- **Dashboard** (every team member):
  - Rail entry **Calls** after Inbox. `GET /dashboard/calls?show=all|missed|phone|web&page=N`, newest first: when,
    phone or website, caller (masked in the list, as the Leads list does), duration, how it ended, the lead, the
    summary's first words, a mark when there is a recording. Missed calls are in the list (filter "Missed").
  - `GET /dashboard/calls/<id>`: the whole call: caller (full number), lead link (the web call's lead, else the lead
    with the caller's number, looked up when shown), summary, details saved, the homes asked about (links to the
    public listing pages), the audio player, the transcript (`dir="auto"`: Arabic and English).
  - `GET /dashboard/calls/<id>/audio`: signed in only (signed out: 401, no bytes), `Range` support (iPhone Safari
    plays only with it), `Cache-Control: private, no-store`. `PAGE_CSP` gains `media-src 'self'`.
  - Owner only: `POST /v1/admin/calls/<id>/delete` with `scope=call|caller` (a deletion request): the rows and their
    recordings go; audit line with the count, no number.
  - The lead page lists the lead's calls.
- **Retention** in the daily upkeep: recordings older than 365 days are deleted (`audio_status` "expired"); call rows
  older than 5 years go.
- **Privacy page** (EN + AR): names phone-call recordings, website-call text records, the 1-year audio keep.

## 2. bona-line (`~/bona-line`, branch from `bona/main`, worktree; not the live loop)
- `call_upload.py`, a one-shot run by a new user timer `bona-line-call-upload.timer` (every 2 minutes), so the live
  voice service is not restarted. For each `records/*.json` (schema `bona-call-record/1`), oldest first, at most 10
  a run: skip `audio.status` "pending"; POST the record; if the answer says audio "wanted" and `audio.status` is
  "ok", encode the WAV to MP3 (ffmpeg, mono, 16 kHz, 32 kbit/s) in a 0600 temp file and PUT it, check the sha256 the
  server returns; then write `upload: {"status":"sent","sent_at":...}` atomically.
- A declined recording: never any audio, whatever the server says.
- Local files are deleted only when upload is "sent" for 24 h (BONA_UPLOAD_KEEP_H) **and** the call alert is done
  (`alerts/<call_id>.sent` exists); then the JSON, WAV, transcript and raw tracks go (as the schema says).
- Secret and address from `~/.secrets/bona-calls-upload.env` (0600; the script reads only its two keys). No number
  or text in its log.

## 3. Tests
- api: store, migration, signature (good, bad, old, replay of another body), caps, declined, idempotent resend,
  audio Range, signed-out 401, owner-only delete, retention, web call row + lead, backfill, CSP.
- bona-line: fake HTTP server; declined never sends audio; delete rules; a failed PUT leaves "pending".
- Live: the phone records appear with sound; one S23 test call appears within minutes; a website call appears
  without audio; a signed-out request gets no audio.
