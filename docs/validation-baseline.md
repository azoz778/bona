# Bona validation baseline

_Written 2026-12-01, baseline re-recorded 2026-12-08 (ATO-78), brought up to date 2026-12-11 (the PR check moved
to our own Git server on 10 Dec; the WhatsApp assistant went live on 11 Dec). What the three parts of Bona are, where
each boundary lies, which checks run deterministically on a laptop with no account and no production data, and
which do not._

## 1. The one command

```bash
npm ci              # once per checkout: the only step that needs the network
npm run validate    # the full baseline, exit 0 = green (about 4-6 minutes on a laptop)
```

`npm run validate` is `scripts/ci/validate-baseline.mjs`. It runs the checks of the PR check, in the same order, plus
an offline smoke of one path per boundary (the deploy's build job runs a subset of the same checks, plus the TK
listings sync). The PR check is the job `ci` of
`.forgejo/workflows/ci.yml`, on our own Git server (Forgejo) since 10 Dec 2026 (#130). `.github/workflows/ci.yml`
is still in the tree, but GitHub now holds only a copy of `main` and gets no pull requests, so it no longer runs.

It needs Node 24+, `npm ci` done, and `python3` on PATH. Every step runs with `HOME` pointed at an empty directory
of the runner's own, `~/.cache/bona-validate-home-*` (deleted at the end; not under `/tmp`, which is RAM on the dev
PC and which the video scripts refuse), and without the caller's `BONA_*` variables, so no `~/.secrets/*.env` is
readable even on a PC that has them and the result is the one a clean machine gets. uv keeps using the caller's
package cache (`UV_CACHE_DIR`), so the intake's Python wheels are fetched once, not on every run. It opens no
account, and outside the checkout it writes only that directory and the temporary folders the tests make and
delete.

| Step | Boundary | What it proves |
|---|---|---|
| `site-scripts` | website | `scripts/test/*.test.mjs`: the listing rules, the sync's parsers, attribution, publishers' copy and payload shapes, this runner |
| `intake-tests` | intake | `services/intake/test/*.test.mjs`: captions, commands, the default-deny classifier, the publish order, brochure layout, recovery |
| `api-tests` | concierge | `services/api/test/*.test.mjs`: every HTTP route against a scripted Retell double, the SQLite store, leads, the dashboard, the brain on a fake model, the WhatsApp poller and sender on a fake fetch |
| `review-gate` | repo | `scripts/ci/test_*.py`: the two-model review gate that guards `main` |
| `listings` | website | `scripts/curate/validate.mjs`: `src/data/listings.json` against `LISTING-SCHEMA.md`, withdrawn advertising, forbidden copy |
| `llms` | website | `scripts/og/gen-llms.mjs` regenerates `public/llms*.txt` from the data files |
| `factsheets` | website | `scripts/factsheets/build.mjs --dry-run`: the HTML of the fact sheet of every listing without a brochure, in English and Arabic, no Chrome, no network; red when one cannot be rendered (the deploy prints them with Chrome after the build, never fatal; on our CI the site job gets that Chrome from the step before it, see §3) |
| `smoke` | concierge + intake | `scripts/ci/smoke-paths.mjs`: boots the real concierge API in-process on 127.0.0.1 with an explicit config and a scripted Retell, drives `/health`, a chat session, a chat turn, one Retell tool webhook (with and without its token) and `/v1/chat/end`; runs the intake caption and command parsers and the shared forbidden-copy rules on fixed inputs. The global fetch is replaced by one that refuses every host but the loopback |
| `build` | website | `astro build`: every static page (EN + AR) from the data files, no remote image fetch (`astro:assets` is not used) |
| `dist-tests` | website | `test/*.test.mjs` on `dist/`: JSON-LD, hreflang, units tables, the IG redirect, withdrawn pages absent, and the focused regression baseline from #83 (`test/regression-baseline.test.mjs`: Dana's lifecycle and mount, one synthetic intake fixture; alone as `npm run test:regression`, see `docs/qa/regression-baseline.md`) |
| `check-dist` | website | `scripts/ci/check-dist.mjs dist`, the check `.forgejo/workflows/site.yml` runs before it publishes: no file of the withdrawn listing BONA-W009 by the SHA-256 of its bytes (`scripts/ci/w009-denied-sha256.txt`, exactly 21 digests, else red), no file of 50 MiB or more, under 900 MiB in all, no entry named `.git`, `.gitattributes` or `.gitignore` at any depth (a file or a folder), and `dist/CNAME` a regular file of exactly `bona-real-estate.com` (one line end or none) |
| `smoke-dist` | website | `smoke-paths.mjs --dist`: the home, properties and one live listing page exist in both languages and carry the WhatsApp CTA and the hreflang pair; the home page follows the chat switch (`site.json → concierge.enabled`: Dana's mount when on, the WhatsApp float and no mount when off, as since #106) |

What the PR check does that this command does not, on purpose: it runs `npm ci`; it merges `main` into the
PR's head first (locally you test the checkout you have, so merge `main` yourself to see what CI will see); and,
because the CI job is root, it runs the bona-api suite as a normal user `tester` (one test needs a file it is not
allowed to read, and root can read every file). Run `npm run validate` as a normal user, not as root.
`scripts/test/validate-baseline.test.mjs` reads `.forgejo/workflows/ci.yml` with a YAML parser and fails when CI runs
a command that is neither a step here nor one of those setup lines, when a step's command has left CI, or when the
file uses a key or an action the test does not know (`env`, `defaults`, `shell`, a new action, …).

Variants:

```bash
npm run validate -- --quick                 # no build: suites, rules and the in-process smoke (about 2 minutes)
npm run validate -- --list                  # print the plan, run nothing
npm run validate -- --only api-tests,smoke  # a subset, in CI order
```

Exit codes: `0` every step passed; `1` a step failed (its output is on the terminal and the last line names the
`--only` that re-runs it); `2` a preflight problem (Node below 24, `npm ci` not run, `python3` missing) or a bad option.

Baseline re-recorded 2026-12-11 on this branch with `main` at `99c7def` merged in, Node v24.23.0, `uv` on PATH,
as a normal user, from a shell whose real home has secret files (the runner's own empty `HOME` keeps them
out): every step exit 0, 310 s in all, with uv's cache warm (the 2026-12-08 run on `main` `7cb1839` took 292 s).

| Suite | Tests |
|---|---|
| `scripts/test` | 608 (3 video render tests skipped, see below) |
| `services/intake/test` | 1270 |
| `services/api/test` | 2634 |
| `scripts/ci` (python) | 31 |
| `test` (on dist/) | 178 (5 skipped while the chat is off on 2026-12-11; today's count below) |
| smoke | 13 in-process + 10 on dist/ |

Four things to know when reading a run:
- The `llms` step rewrites `public/llms.txt` and `public/llms-full.txt`. A diff afterwards beyond the
  `Last generated` date means the committed copy was stale (the deploy regenerates both before every build, so the live site is right); commit the
  regenerated files or `git checkout -- public/llms*.txt`.
- Two intake tests (`brochure-pdf`, `extract-smask`) run the real Python scripts when `uv` is on PATH and are
  **skipped**, not failed, when it is not. With `uv` present and an empty cache, the first run downloads the
  pinned wheels (PyMuPDF, WeasyPrint 70.0, Pillow, segno) into uv's own cache: a package fetch, not an account.
- Three video render tests in `scripts/test/video.test.mjs` are **skipped** under the runner even where `ffmpeg`
  is installed: they look for it at `$BONA_FFMPEG_BIN` or `$HOME/.local/bin/ffmpeg`, and the runner clears both on
  purpose. Run `node --test scripts/test/video.test.mjs` from your own shell to include them.
- While `site.json → concierge.enabled` is `false` (#106), six dist tests that describe the chat when it is on are
  **skipped** with that reason (as of 22 Dec 2026: five in `test/concierge-panel.test.mjs`, two of them the talk-button
  tests of #148, and `shown: the home pages carry the chat panel` in `test/site-chat.test.mjs`; the photo-note
  chat-card test runs only for a listing with a `photoNote`, and no listing has one since 22 Dec 2026), and
  `smoke-dist` checks the off state instead (no Dana mount, the WhatsApp float). Flip the switch and the same run
  checks the on state; nothing needs editing.

## 2. The three boundaries

Bona is one public repo and three runtimes. Nothing in the repo talks to a live account on its own; each live
edge is a process or a credential that lives outside git.

| | Website | Concierge (Dana) | WhatsApp intake |
|---|---|---|---|
| **Code** | `src/`, `public/`, `scripts/curate`, `scripts/og`, `astro.config.mjs` | `services/api/` | `services/intake/`, `scripts/curate/rules.mjs` (shared) |
| **Runs where** | GitHub Actions builds `main` and publishes to GitHub Pages (`deploy.yml`); daily 06:00 Riyadh rebuild | `bona-api.service` on the VPS, behind the Cloudflare tunnel `bona` as `api.bona-real-estate.com` | `bona-intake.service` on the owner's PC (WSL), outbound only |
| **Inputs** | `src/data/*.json` (listings, units, site, about, faq, journal, privacy), `public/listings/<slug>/` media | `BONA_REPO/src/data/listings.json` + `units.json` (hot-reloaded), the browser's events and forms, Retell tool webhooks, Evolution's WhatsApp messages | a PDF the owner drops in a WhatsApp group whose name contains "Bona", plus text commands |
| **Outputs** | static HTML, sitemap, `llms.txt`, JSON-LD, the social catalogue JSON | sessions, leads and events in `bona.db` (SQLite), WhatsApp notes to the owner, Dana's WhatsApp replies to clients (live since 11 Dec 2026, below), the private dashboard | a listing JSON in `scripts/curate/inbox/`, photos and a branded brochure under `public/listings/<slug>/`, a commit pushed to `main` (the one sanctioned push to `main`, AGENTS.md rule 1), a reply in the group |
| **Deterministic locally** | the whole build and every page test | every route, the store, the brain loop and the poller, on doubles | the parsers, the classifier, the publish order, the brochure layout (`uv`), recovery; `run-once.mjs --dry-run` once a PDF and Claude are at hand |
| **Live only** | the TK listings sync (`npm run sync`, network, edits `listings.json`), IndexNow pings, Pages itself | the OpenAI brain (Dana on WhatsApp), Evolution (WhatsApp), Retell (the voice and the old chat agent; no credit since 30 Nov 2026), Google Calendar, the ad-platform fan-out, the mailbox | Evolution polling, `claude -p` (the owner's Claude subscription), `git push` |

Shared edges to keep in mind when changing one side:
- `scripts/curate/rules.mjs` is imported by the site validator **and** the intake, so a rule change moves both
  gates at once (that is the point: the intake can never publish what `validate.mjs` would reject).
- `src/data/site.json` is read by the site, by the concierge's `config.mjs` (domains, concierge `apiBase`) and by
  the brochure script. The listing id pattern, the kind map and the licences file are shared the same way.
- The concierge serves `listings.json` from its own checkout (`BONA_REPO`), so a publish by the intake is live on
  the site after the deploy (~3 min) and in Dana's inventory within 30 s of the VPS pull.

**The WhatsApp assistant answers real clients (since 11 Dec 2026, 00:09 Riyadh).** Dana answers clients who
write to Bona's own number (1:1 chats) through the brain (`services/api/lib/brain.mjs`, the OpenAI Responses API;
models set by `BONA_BRAIN_MODEL` / `BONA_BRAIN_BACKUP_MODEL`), not through Retell. Whether she is on is not in git:
rows in `bona.db` on the VPS decide it, and the owner sets them from WhatsApp (`services/api/lib/owner-test.mjs`)
or the dashboard's Team page:
- `dana_enabled` (`#dana on|off`, or the Team page) starts and stops her answers. **`#dana off` is the command that
  stops her**, with one exception: a chat an owner put under test ("Let Dana test on this chat") keeps its answers
  until that chat's test ends ("Turn Dana off for this chat"). The send-failure breaker also sets `dana_enabled` off
  by itself, and that stops the test chats too (`services/api/lib/dana-wa.mjs`, `eligible`).
- "Sending from your WhatsApp" on the Team page (`sending_enabled`) stops every message from Bona's number, hers
  included.
- `own_inbox` (`#dana live on|off`) decides whether new chats on Bona's number join the inbox. Chats that already
  joined stay with her when it goes off, so `#dana live off` does not stop her.
- `dana_brain` (`#dana brain on|off`) moves older chats from the Retell agent to the brain as well.

`/health` shows the state: `dana.enabled` and `dana.breaker` (is she answering, chats under test aside),
`dana.brainOk` (is the AI provider answering), `inbox.rule` (`own` while `own_inbox` is on and the number's identity
checked out). So:
- `npm run validate` proves her code on a fake model and a fake WhatsApp; it never shows whether she is on, and it
  never talks to her.
- A merged change to `services/api` reaches clients at the next restart of `bona-api`. That is normally
  `deploy.sh` (pull, tests, restart; `services/README.md` §6), but the 5-minute repo sync has already put the new
  files on disk, so any restart (a crash under `Restart=always`, a reboot, a restart by hand) loads them too,
  without `deploy.sh`'s tests.
- The website chat is a separate path and is still hidden (`site.json → concierge.enabled: false`, #106); with
  `BONA_WEB_CHAT_BRAIN=1` it runs on the same brain (#111).

## 3. Operational dependencies (a machine, a service or a tool, not an account)

Nothing in this list is exercised by `npm run validate`; each is where a green baseline can still meet a red
production.

| Dependency | Used by | Where it is documented |
|---|---|---|
| The VPS (`hermes-vps`), its `bona-api.service`, `/opt/bona` checkout and `deploy.sh` / `rollback.sh` | concierge | `services/README.md` §6, `services/deploy/vps/` |
| Cloudflare tunnel `bona` (`cloudflared-bona.service`) and the DNS for `api.bona-real-estate.com` | concierge | `services/README.md` §1, §6 |
| Our own Git server (Forgejo): pull requests, the PR check `ci` (`.forgejo/workflows/ci.yml`) and the merge, which happens by itself on a green `ci` and both `SHIP` verdicts for the head | all | `.forgejo/workflows/ci.yml`; `docs/auto-merge.md` still describes the GitHub set-up from before 10 Dec |
| GitHub Pages + Actions (`deploy.yml`) on GitHub's copy of `main` | website | `.github/workflows/deploy.yml` |
| The owner's PC (WSL) running `bona-intake.service`, the `~/bona-bot` publishing clone, `~/bona-data` | intake | `services/intake/README.md` "Install" |
| `uv` + Python (PyMuPDF, WeasyPrint 70.0 with system Pango, Pillow, segno) | intake (extraction, brochure) | `services/intake/README.md` "Configuration" |
| `ffmpeg` / `ffprobe` static builds | intake (video clips) | `services/intake/README.md` (`BONA_FFMPEG_BIN`) |
| `claude` CLI on the PC | intake (copy, photo rank, price confirmation, plan check) | `services/intake/lib/claude.mjs` |
| Evolution API instance (`wa-api.azoz.uk`), one WhatsApp session per instance | concierge poller/sender, intake | `services/README.md` §10 |
| `sqlite` via `node:sqlite` (Node 24), `bona.db` and its migrations | concierge | `services/api/lib/db.mjs` |
| Kuma monitors (health, WhatsApp link probe) | concierge | `services/README.md` §8 |
| The Git server's CI runner (label `ci`; the job is root, so the bona-api suite runs as user `tester`). The site job shares it: one site run at a time and none cancelled (`concurrency` in `site.yml`), and a run that waited builds the newest main (`scripts/ci/site-plan.mjs`); `scripts/test/site-queue.test.mjs` plays the queue of 23 Dec 2026 against both | PR check, the site job | `.forgejo/workflows/ci.yml`, `.forgejo/workflows/site.yml` |
| Chrome for Testing 159.0.8154.112 linux64 from `storage.googleapis.com` (size and sha256 pinned) and the Ubuntu apt mirror of the job container: the runner image has no Chrome, so the site job's step before the fact sheets fetches that build, installs its libraries inside the job container (`apt-get satisfy` of its `deb.deps`), checks `--version` and names it in `BONA_FACTSHEET_CHROME`. Never fatal: if any part fails, the run log has one `Chrome for Testing` warning and the fact sheets say `no_chrome`. A new Chrome = a new pin (version, URL, size, sha256) in the script and its test | website (fact sheets, site job) | `scripts/ci/chrome-for-testing.mjs`, `.forgejo/workflows/site.yml` |
| GitHub-hosted runners | the deploy (`deploy.yml`) | `.github/workflows/deploy.yml` |

## 4. Account-only dependencies (a credential or a console only the owner holds)

| Account | What it gates | Where the value goes | Status, as last recorded |
|---|---|---|---|
| Retell AI (`RETELL_API_KEY`, agent ids in `services/api/retell/ids.json`) | Dana's voice and the old web chat agent, prompt provisioning | `~/.secrets/retell.env` | no credit since 30 Nov 2026 (402); the website chat is hidden (#106); WhatsApp uses it only for older chats while `dana_brain` is off |
| OpenAI (the brain, `bona-brain.env`) | Dana's WhatsApp answers to clients (built in T25b, live since 11 Dec 2026); the website chat when `BONA_WEB_CHAT_BRAIN=1`; the eval (`BONA_BRAIN_EVAL=1`, never in CI) | `~/.secrets/bona-brain.env` on the VPS | live, answering clients |
| Evolution API key + a linked WhatsApp number (`bona2` on the VPS, `abdulaziz-personal` on the PC) | the poller, lead notes, login codes, Dana's replies to clients, the intake's group | `~/.secrets/evolution-api.env` | live |
| Google Calendar service account | viewing slots and bookings | `BONA_GCAL_SA_FILE`, env only (`services/README.md` §4) | VPS only; absent locally, so booking only validates |
| Meta (Pixel, Conversions API token, ad account, Page, Instagram Business) | fan-out, ad attribution, IG/FB publishing | `site.json → analytics.metaPixel`; `~/.secrets/bona-marketing.env` | CAPI token lacked a read permission at the last verifier run (`docs/checklists/NEXT-SESSION.md`) |
| GA4 (Measurement ID + MP secret), Search Console | analytics fan-out, search | `site.json → analytics.ga4`, `bona-marketing.env` | tag live; account-side ingestion needs the owner's confirmation |
| Snapchat Pixel + CAPI, TikTok Pixel | fan-out, site tags | `site.json → analytics.*`, `bona-marketing.env` | pending owner credentials |
| Our Git server (Forgejo, the owner's account) | pull requests, the PR check, merges | the owner's account | live since 10 Dec 2026 |
| GitHub (`azoz778/bona`: the copy of `main`, Pages) | deploy | the owner's account | live |
| REGA / FAL advertising licences, Wafi numbers | per-listing promotion, Aqar export | `licence <id> …` in the intake group, `scripts/curate/licences.json` | the largest compliance gap (`NEXT-SESSION.md`) |
| Cloudflare (DNS, tunnel token) | the API hostname, the `bona.sa` cutover | `~/.secrets/cloudflare.env` | live |
| The mailbox (`bona-mail.env`) | enquiry receipts | `~/.secrets/bona-mail.env` | read only by `lib/mail` (`services/README.md` §4) |

The one tool that probes these is `node scripts/marketing/verify-integrations.mjs --no-write --json --strict`;
it needs the secret files and the live site, so it is **not** part of the baseline and `--dry-run` is the only
offline mode it has.

## 5. Known gaps, and the next smallest internal milestone

Gaps the baseline does not close (each is live-account or live-ops by nature):

1. No local check that the VPS runs the commit `main` points at, or that `/health` is green after a deploy;
   `deploy.sh` prints it, a person reads it.
2. The Retell prompt reaches Retell only through `provision.mjs` (an API call with the key); a prompt edit can
   merge green and never be provisioned.
3. The brain eval (`services/api/eval/run.mjs`) decides the model on a live run (owner OK, about price SAR 8-11 a
   model); the baseline runs only its `--dry-run` shape test.
4. The intake's AI steps (`claude -p`) have no offline oracle: a prompt change is checked by the contract tests
   on the response shape and by a `--dry-run` on a real PDF, by hand.
5. The TK listings sync is fatal in the deploy (since 6 Dec 2026: a failed read exits 1 and the build job stops,
   the live site stays as it was; `scripts/test/sync-listings.test.mjs` asserts `deploy.yml` has no fallback). The
   gap is on the other side: nothing local reproduces the live TK read, so a TK outage shows up only as a red
   deploy, and recovery is a person re-running the workflow once TK answers.
6. `public/llms*.txt` can sit stale in git between deploys (see §1); harmless for the live site, confusing in a diff.
7. The marketing integrations (Meta CAPI permission, Snap, TikTok, GA4 ingestion) are owner-side; the verifier
   is the only check and needs secrets.
8. The WhatsApp assistant answers real clients, and nothing local can say whether it is on or what it answers
   today: the switches are in the VPS database, the model is live, and a merged change waits for the next
   restart of `bona-api` (§2). Its offline checks are the api suite on a fake model and the eval cases (gap 3); the go-live
   test rows on the real number were run by hand. Gap 1 matters more since then.

**Next smallest internal milestone** (no account, no production change, one PR): make the PR check
(`.forgejo/workflows/ci.yml`) run `npm run validate -- --quick` (and then the build steps) in place of its
hand-listed steps, so the PR check and the laptop run can never drift (the `STEPS` list is already checked against
that file, both ways, by `scripts/test/validate-baseline.test.mjs`; the milestone turns that check into the single
source). It has to keep the bona-api suite off root (the CI job is root): run the whole command as `tester`, or keep
that one step as it is. Second candidate, same size: a pre-commit hook or test that fails when `gen-llms.mjs` output differs from the committed
`public/llms*.txt`, closing gap 6.

After that, the first milestone that touches a live edge: a read-only `/health` and version comparison between
`main` and `api.bona-real-estate.com`, printed by a script the owner runs (gap 1). With the assistant live, it should
also print `dana.enabled`, `dana.breaker`, `dana.brainOk` and `inbox.rule`, so the same run says whether she is
answering (gap 8).
