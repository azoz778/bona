# listings.json — contract shared by all agents (do not change shape without updating every consumer)

Array of listing objects:

```jsonc
{
  "id": "BONA-001",                 // stable, unique
  "slug": "beachfront-villa-durrat-al-arous",   // URL-safe, unique, English
  "sourceRef": "DAR-01",            // TK reference (optional)
  "status": "available",            // available | reserved | sold
  "category": "buy",                // buy | rent | off-plan | international
  "type": "villa",                  // villa | apartment | penthouse | mansion | land | building | duplex
  "featured": true,                 // show on home page (aim for 6–9 featured)
  "title": { "en": "Private Beach Villa, Durrat Al Arous", "ar": "فيلا بشاطئ خاص، درة العروس" },
  "location": {
    "district": { "en": "Durrat Al Arous", "ar": "درة العروس" },
    "city": { "en": "Jeddah", "ar": "جدة" },
    "country": { "en": "Saudi Arabia", "ar": "المملكة العربية السعودية" },
    "countryCode": "SA"
  },
  "price": {
    "amount": 8000000,              // number or null
    "currency": "SAR",              // SAR | AED | EUR | USD | OMR
    "from": false,                  // true => "From SAR 1,700,000"
    "period": null,                 // null | "year" | "month" (rent)
    "onRequest": false,             // true => "Price on request" (amount may be null)
    "subsidisedAmount": 270425      // OPTIONAL — see "Two printed prices" below; omit when there is none
  },
  "specs": { "beds": 5, "baths": 6, "areaSqm": 537, "plotSqm": null, "yearBuilt": null, "floors": null },
  "images": [
    { "src": "https://tk-storage.azoz.uk/tk-estate-media/media/<folder>/<file>", "thumb": "https://tk-storage.azoz.uk/tk-estate-media/website-thumbs/<file>.webp", "alt": { "en": "...", "ar": "..." },
      "focus": { "x": 0.5, "y": 0.8 } }   // OPTIONAL — see "Photo focus points" below
  ],                                // images[0] is the hero; 4–10 images
  "description": { "en": "2–4 short paragraphs", "ar": "..." },
  "highlights": { "en": ["Private beach", "..."], "ar": ["شاطئ خاص", "..."] },
  "models": [],                     // OPTIONAL — unit models; with "amenities", "nearby", "warranties": see "Unit models" below
  "virtualTourUrl": null,
  "brochureUrl": null,
  "videos": [],                     // optional; [{ src, poster }] walkthrough clips — see "Videos" below
  "listedAt": "2026-06-01"
}
```

Rules: prices are asking prices from TK only (never an estimate — TAQEEM rule). Arabic must be real Arabic, not transliteration. Every listing needs at least 4 images with working URLs (HEAD 200).

## Two printed prices and photo focus points (2026-11-17)
- **Two printed prices** — optional `price.subsidisedAmount`: NHC-style brochures print every unit twice,
  "السعر لغير مستفيدي الدعم" (regular) and "السعر لمستفيدي الدعم" (housing-subsidy / Sakani beneficiaries).
  `amount` is the regular price and stays the headline; `subsidisedAmount` is the lower one, same currency
  and same `from`, rendered as a second line ("Sakani beneficiaries: From SAR 270,425"). Only on a sale with
  a published `amount`, and lower than it (`subsidisedPriceProblems` in `scripts/curate/rules.mjs`). The intake
  publishes it only when it is printed (TAQEEM check, like `amount`); `price <id> …` on WhatsApp clears it.
- **Photo focus points** — optional `images[].focus` `{ x, y }`, 0–1 fractions of the width and height from
  the top-left: the centre of the photo's subject. Every place the site crops a listing photo
  (`object-fit: cover`) uses it as `object-position` (`focusStyle()` in `src/lib/listings.ts`), so a tall
  façade shot in a wide frame keeps the building instead of the sky. Written by the intake's model; absent =
  centred, as before (`imageFocusProblems` in `scripts/curate/rules.mjs`).

## Unit models and the project fact lists (2026-11-17)
A development brochure prints several unit models, each with its own area, rooms, floor plan and prices.
The WhatsApp intake publishes them; all four keys are optional and left out when there is nothing to say.

```jsonc
"models": [ { "name": { "en": "Nawras 2", "ar": "نورس 2" },          // ≤ 60 characters each; at most 24 models
              "bedrooms": 3, "bathrooms": 2,                        // null, or a whole number 0–20
              "areaSqm": 105.02,                                    // null, or 10–100000 (built-up / net, not the plot)
              "rooms": { "en": ["Laundry"], "ar": ["غرفة غسيل"] },  // or null; ≤ 12 items of ≤ 40 characters
              "availability": { "en": "Buildings G–P", "ar": "المباني G–P" }, // or null; ≤ 160 characters
              "price": 419994, "subsidisedPrice": 356024,           // null = on request; in price.currency
              "floorPlan": { "src": "/listings/<slug>/plan-01.jpg", "thumb": "/listings/<slug>/plan-01-thumb.webp" } } ], // or null
"amenities":  { "en": ["Health club"], "ar": ["نادٍ صحي"] },          // ≤ 16 items
"nearby":     { "en": ["King Abdulaziz International Airport"], "ar": ["مطار الملك عبدالعزيز الدولي"] }, // ≤ 8
"warranties": { "en": ["Structure — 10 years"], "ar": ["الهيكل الإنشائي — 10 سنوات"] }      // ≤ 8
```

- One rule, `modelsProblems` in `scripts/curate/rules.mjs`, for the intake's `checkListing` and `validate.mjs`.
  Lists are bilingual with equal lengths (`bilingualListProblems`); fact-list items are at most 80 characters.
  A model carries only the fields above: the intake model's `evidence` citation is never published.
- **Prices**: printed figures only (the TAQEEM check confirms each on its page). `subsidisedPrice` (Sakani)
  needs the model's own `price`, is lower than it, and is for sales only. When any model has a price, the
  headline of a whole development is the cheapest model: `price.amount` = the lowest model `price`,
  `price.from` = true, and `price.subsidisedAmount` = the lowest model `subsidisedPrice` when that is below
  the amount, otherwise absent. A whole development is a `project` with no `unit` and two models or more
  (`headlineFollowsModels`): one specific unit, and a single property with one "model" or per-floor rows,
  keep their own price (never "From …"). Every model price is in `price.currency`. The owner's own price
  (caption at publish, or `price <id> …` on WhatsApp) clears every model price.
- **Floor plans**: `public/listings/<slug>/plan-NN.jpg` (white ground, ≤ 1600 px, q85) + `plan-NN-thumb.webp`
  (≤ 480 px), NN = the model's 1-based position when the intake wrote it; the path's slug must be the
  listing's own (`LOCAL_PLAN_SRC` / `LOCAL_PLAN_THUMB`), and one plan belongs to one model. A floor plan is
  never a gallery photo.
- Every string (model names, rooms, availability, list items) passes the same copy rules as the rest of the
  listing: no contact detail, no other agency's brand (`forbiddenHits`), no hype (`HYPE`).

## Round 2 additions (2026-09-05 17:00)
- `kind`: `"house" | "apartment" | "land" | "building"` — REQUIRED on every listing. Derived from `type`: villa/mansion/duplex/palais → house; apartment/penthouse → apartment; land → land; building → building. The site has separate Houses and Apartments sections driven by this field.
- `virtualTourUrl`: full Matterport URL (`https://my.matterport.com/show/?m=<modelId>`); the site embeds it inline. `scripts/sync-listings.mjs` also syncs this field from TK's API (`virtual_tour_url`).
- Optional `project`: `{ "name": {en,ar}, "developer": {en,ar} }` for units inside a development (e.g. Kian Residence units).
- Optional `unit`: `{ "floor": "1st" | number | null, "block": string | null, "unitRef": string | null }`.
- Optional `map`: `{ "lat": number, "lng": number }` (land plots); the images of land are map drawings centred on it.

### Round 2 as implemented (2026-09-05, data agent)
- `kind` is emitted by `scripts/curate/build.mjs` from `type` and enforced by `validate.mjs` (a `kind` that disagrees with `type` fails).
- `project`, `unit`, `map` are always present in the JSON, `null` when not applicable (consumers can test truthiness).
- **Land listings** (`kind: "land"`): `map` is REQUIRED and must be the exact plot pin (never a district-level pin); `specs.plotSqm` required; `images` may be 1–10 and each `src` may be a site-local map drawing `"/land/map/<PLOT-ID>.jpg"` (served from `public/land/map/`, `thumb: null`) drawn by `scripts/media/land-maps.mjs` from OpenStreetMap data (`scripts/media/land-osm.json`) and the listing's own facts — `images[0]` is z=17 (the streets round the plot), `images[1]` is z=15 with the suffix `-z15` (the district). Both carry the pin, the place, a scale and the credit "© OpenStreetMap contributors"; the gallery and the card write that credit beside them (`isDrawnMap` in `src/lib/listings.ts`). They show no plot outline, building or tree. A new plot, in this order: entry with its `map` and `images`, `node scripts/media/land-osm.mjs`, `node scripts/media/land-maps.mjs`, `node scripts/curate/build.mjs`. A changed area, place or pin: `land-maps.mjs` again (after `land-osm.mjs` for a pin); `scripts/test/land-map.test.mjs` fails until then. Consumers must not prefix these with a CDN host. A plot over the land cap has no pin and no picture in this repo ("Land over the cap" below). The build ships only the drawings a listing in `listings.json` names: those of a plot that is not on the site (curated but not published, or taken off by the deploy's TK sync) stay in `public/land/map/` and are left out of `dist/`, as are the `social/property/<id>/` cards of a listing not on the site (`scripts/curate/published-assets.mjs`, the `astro:build:done` hook in `astro.config.mjs`; checked by `test/published-assets.test.mjs`).
- **Image sharing**: images are unique across listings EXCEPT between listings that share the same `project.developer.en` (units of one development legitimately reuse the developer's renders). `images[0]` (the hero) is unique across the whole file, so a project's units never render identical cards.
- **Units**: `project.name` matches the parent project page's `title` when the unit belongs to that named project (Kian Residence units in Al Nahda → `kayan-residence-al-nahda`). Units in the same developer's other buildings carry their own `project.name` (e.g. "Kian Al-Masiah — Building 113, Al Nuzhah") and link by `project.developer`. `unit.unitRef` is the TK unit id (also `sourceRef`), `unit.block` the building number, `unit.floor` the floor(s) offered as a string (e.g. `"1st, 2nd or 3rd"`).
- `virtualTourUrl` must be a full `https://my.matterport.com/show/?m=<id>` URL; `scripts/sync-listings.mjs` fills it from the API when local is null and never clears a local value.
- IDs are positional (`BONA-###` = index+1 in `listings.source.mjs`): new listings are appended at the END of the array, never inserted.
- Curation helpers: `node scripts/curate/contact-sheet.mjs <gallery-folder> <out.jpg>` (labelled index sheet) and the land drawings above.

## REGA advertising compliance (2026-09-06, tracking round)
- Optional `licence`: `{ "adNumber": string|null, "adExpiry": "YYYY-MM-DD"|null, "wafiNumber": string|null, "escrowAccount": string|null } | null` — the advertisement licence REGA issues per listing on the FAL platform, and the Wafi licence / escrow account for off-plan projects. `validate.mjs` checks the shape only (strings ≤ 64 chars, `adExpiry` a date that needs an `adNumber`); whether a licence is required is the owner's call.
- Curated listings get theirs from `scripts/curate/licences.json` (keyed by id, merged by `build.mjs`); intake listings carry `licence` in their inbox JSON (the intake's `licence` / `wafi` commands). Default `null` everywhere.
- `RegaBlock.astro` renders, on every listing page, the advertiser (`site.json → advertiser`, the owner's personal FAL while the Bona CR is pursued), the advertisement licence line when `adNumber` is set, the Wafi line when `wafiNumber` is set, and a QR code of the listing URL (`src/lib/qr.ts`, no dependency; `node scripts/qr-selftest.mjs`).

## Per-unit stock — `src/data/units.json` (2026-09-08)
A project sold unit by unit needs more than one listing row: a buyer asks *which*
apartment, on which floor, facing where, and for how much. `listings.json` holds the
project (one price, `from: true`); `units.json` holds the stock behind it.

- Built by `scripts/curate/build-units.py` from the developer's own inventory
  spreadsheet. **Every field is copied from that sheet — nothing is estimated**, and a
  unit with no printed cash price is dropped rather than guessed at (TAQEEM).
- Shape: `{ listingId, project{en,ar}, developer{en,ar}, district{en,ar}, city{en,ar},
  delivery: "YYYY-MM", currency, updated: "YYYY-MM-DD", source, units: [...] }`.
  `updated` is the date **on the sheet**, not the day it was imported, so staleness is
  visible to anyone reading it.
- Each unit: `ref` (`B08-19`), `building`, `unit`, `floor{en,ar}` + `floorIndex`,
  `facing{en,ar}`, `beds`, `baths`, `maidRoom`, `class`, `type{en,ar}`, `areaSqm`,
  `roofSqm`, `feature{en,ar}` (outlook), and `price{cash,half,year,twoYear}` — the four
  payment plans the developer publishes.
- The importer **fails loudly on an unmapped Arabic value** instead of letting it
  through into an English field, and asserts no duplicate `ref` and no missing cash
  price before it writes.
- Consumers: `services/api/lib/units.mjs` (same lazy-read + mtime-reload contract as
  `inventory.mjs`) and the `search_units` concierge tool. The site does not render
  units yet — publishing them as individual listings is a separate decision, because
  111 rows would swamp `listings.json`'s 24–80 range and share one photo set.
- Today only `BONA-W014` (Darco Prime Waterfront) has a stock list. `search_units`
  returns nothing for any other listing id rather than another project's units.
- A listing with a stock list is priced by it: its page shows the sheet's "Units and prices" table
  (`ProjectDetails.astro`), and its unit `models` carry no prices. The "Residences" table
  (`UnitModels.astro`) then has no Price or Sakani column and links to the sheet's table, and
  `run-once --enrich` never writes a model price for it (`units-sheet`, `services/intake/lib/listing.mjs`
  `unitsSheetFor`). Its brochure prints the models without a price or "On request" either
  (`brochure_pdf.py --units-sheet`, passed by `services/intake/lib/brochure.mjs`).
  (2026-12-05: Darco showed the sheet's cash prices and seven "On request" rows.)

## Publication rule (owner, 2026-09-05 20:45)
Only listings whose `sourceRef` exists in TK's live public API (scripts/tk-public-properties.snapshot.json, refreshed from https://dashboard.azoz.uk/api/public/properties) AND whose API status is available are written to listings.json. `scripts/curate/build.mjs` enforces it; anything from the old TK website that is not in the live list is excluded. The daily deploy does not run build.mjs: `scripts/sync-listings.mjs` takes a curated listing (BONA-NNN with a TK `sourceRef`) off listings.json once a full read of TK's list no longer has its `sourceRef` (2026-12-22). It takes none off when more than a quarter of the listings from TK are missing at once or when listings.json would fall under 24 listings, and keeps a featured one while fewer than 6 featured would be left; each case is a warning in the run. WhatsApp intake listings (`WA-` sourceRef) are never taken off by it.

### Round 3 as implemented (2026-09-05, data agent)
- Land plots: every `available` LND in the live list that has an exact pin is published (15 plots). Pins for LND-007…024 come from the saved land-register source page `C:\Users\ASUS\TK-LAND-REGISTER-source-2026-08-25.html` (`const PROPS` lat/lng — the values `scripts/import-land-register.js` in the TK repo wrote into `properties.amenities.land`, which the register's gated `/api/public/land/details` serves). LND-004/006 keep their Google-Maps-link pins. **Skipped for lack of a pin: LND-016, LND-019, LND-021** (empty lat/lng at source → null in prod); LND-009/018 are sold.
- Land copy uses only the API `description`/`description_ar` plus the register's tiles (frontages, deeds, street widths, permitted use). LND-024 is priced per 300 sqm plot (`price.amount` = per-plot price, `specs.plotSqm` = 300).
- VIL-043 (Wadi Safar / Rayana mansions) is NOT published: only 2 tk-storage images exist (gallery folder `wadi-safar-trump-mansions-rayana-mansions`); the API/TK-page images are on `le-de.cdn-website.com`, which the MEDIA rule rejects.
- Featured = exactly 8 published listings: 5 houses, 2 apartments, 1 land plot (LND-011, on the Corniche waterfront).

## Land (owner decision 2026-09-05 21:00)
Land plots are curated (13 in listings.source.mjs) but NOT published: `LAND_PUBLIC = false` in build.mjs. Share plot details only on enquiry. The /properties/land/ route is not generated while there are no land listings.

## Land over the cap (owner decision 2026-12-06, "Remove going forward")
A plot that `rules.mjs` `isLandPublic()` keeps off the site (SAR 50,000,000 and above, or no published price) keeps its
exact pin and the pictures centred on it out of this public repo too, not only out of `listings.json`: Pages serves every
file under `public/land/` whether a page links it or not.
- In `scripts/curate/listings.source.mjs` such a plot carries `map: null` and `images: []`, and `public/land/` holds no
  picture of it. The entry itself stays (ids are positional; title, price and copy come from TK's public API).
- Since 2026-12-06 that is LND-007, LND-008, LND-010, LND-011, LND-012, LND-013 and LND-014. Their pins and stills were
  committed from 2026-09-05 (d39dc1a) to 2026-12-06 and stay in git history: there is no history rewrite.
- Their exact pins and stills live outside git, in the owner's private data: `~/bona-data/private/land-over-cap/` on the
  PC (`pins.json` + `stills/` + `stills.sha256`), made on 2026-12-06 from commit 36636a3, the last `main` commit that
  held them (it can be made again from that commit). Nothing reads that folder: bona-api only sees `listings.json`,
  which does not hold these plots, and the site build does not need them. Share plot details on enquiry, as before.
- To publish one after its price comes under the cap: in the same change, set its `map` from `pins.json`, name its two
  drawings in `images` and make them (`scripts/media/land-osm.mjs`, then `scripts/media/land-maps.mjs`). The checks below follow each plot's
  current price, so this change passes them; no check holds a named plot over the cap for good.
- Guard: `rules.mjs` `overCapLandLeaks()`. `scripts/curate/build.mjs` refuses to build (so the WhatsApp intake refuses
  to publish) and `scripts/test/land-overcap-private.test.mjs` fails (CI and the deploy run it) when an over-cap plot,
  curated or intake, carries a `map` or names a `/land/` picture, or when `public/land/` holds one that no plot under
  the cap names. The test also keeps the 7 entries above in place, with no pin and no picture while they are over the cap.

## WhatsApp intake (2026-09-05, `services/intake`)
The owner publishes a listing by dropping a property brochure PDF into a WhatsApp group whose
subject contains "Bona". `services/intake` reads it from his own Evolution instance, extracts the
text and photos, has `claude -p` write the copy and rank the photos, and writes the result into
this repo. Nothing else in the pipeline changes.

- **Where the listing lives**: `scripts/curate/inbox/<slug>.json` — one file per listing, holding
  the FINAL listing object (not a `listings.source.mjs` entry). `scripts/curate/build.mjs` appends
  every inbox file to `listings.json` **after** the TK live-list filter. Intake listings are
  owner-authored, not TK stock, so they are **exempt from the TK publication rule** above.
  `scripts/curate/inbox/_index.json` holds `{ nextSeq, listings }` — the `BONA-W###` counter.
- **`id`**: `BONA-W###` (W = WhatsApp), allocated from `_index.json` and never reused. Curated
  listings keep their positional `BONA-###`. `validate.mjs` accepts both.
- **Two intake-only fields, stripped by `build.mjs` and never present in `listings.json`**:
  - `hidden: true` — keep the listing out of the site without deleting it (`hide`/`show` commands).
  - `_intake: { source, messageId, groupJid, pdfSha256, pdfFileName, caption, model, confidence,
    warnings, images[], createdAt, site }` — provenance, so a listing can always be traced back to
    the WhatsApp message and the PDF that produced it. `warnings` is an array of **codes** from a
    fixed vocabulary (`not-enough-photos`, `price-not-printed`, `subsidised-price-not-printed`, `model-price-not-printed`, `brochure-too-large`,
    `brochure-failed`, `images-skipped`, `model-flagged`) and never free text: the model's own
    `warnings` are model output about an untrusted document, so they stay in the run's `ai.json`
    and are not committed.
  A `status: "sold"` intake listing stays published and renders with the Sold badge.
- **Images**: stored in this repo at `public/listings/<slug>/<nn>.jpg` (max 1920 px, q82, EXIF
  stripped) with `<nn>-thumb.webp` (640 px). `src` and `thumb` are therefore site-local paths, and
  `validate.mjs` accepts only the exact shapes of `rules.mjs` (`isLocalSrc`, `LOCAL_LISTING_THUMB`; the
  `/land/map/` drawings are for land only). Consumers must not prefix them with a CDN host —
  `ListingCard`, `Gallery` and `Head` already pass them through, and `lib/seo.ts::absoluteUrl`
  turns `/listings/<slug>/01.jpg` into a full `https://bona-real-estate.com/...` OG image.
  `images[0]` is the hero, exactly as for curated listings. 4–10 images; a PDF that yields fewer
  than 4 usable photographs is rejected rather than published thin.
- **`sourceRef`**: `WA-<yyyymmdd>-<6 chars of the WhatsApp message id>`. It is deliberately NOT a
  TK reference, and `build.mjs` never looks it up in the TK API.
- **`brochureUrl`**: `https://bona-real-estate.com/listings/<slug>/brochure.pdf` — the **default** for an
  intake listing, not an opt-in. The brochure at that path is not the developer's file: it is a
  bilingual A4 brochure drawn from scratch by `services/intake/brochure_pdf.py` (TK design system,
  Bona branded) out of this listing's own fields, its photos and floor plans, and `site.json` —
  closing on the listing URL, a QR of it, the enquiry details and the licence line. Nothing of the
  developer's PDF is re-published; the developer is named as text only.
  It is `null` when the owner captioned the PDF `#nobrochure`, or when the branded file could not
  be built or could not be squeezed under `BONA_MAX_BROCHURE_MB` (25 MB) — the listing then also
  carries `brochure-failed` or `brochure-too-large` in `_intake.warnings`, and `brochure <id>` in
  the WhatsApp group rebuilds it. `validate.mjs` still requires an https URL or `null`, so the
  value is absolute even though the file is site-local like the photos.
- **Price**: TAQEEM still applies, and the model's word is not enough. The number must appear in
  the PDF's text layer or in the caption (`services/intake/lib/price.mjs` allows thousands
  separators, Arabic-Indic digits and the `4.5m` / `مليون` forms); for a PDF with no text layer
  the model must cite `priceEvidence: { page, quote }` and a second `claude -p` must confirm it on
  that page image. Anything else becomes `price.onRequest = true`, `price.amount = null`. The
  intake never estimates.

## Videos (2026-09-06, `services/intake`)
A PDF never arrives with a video attached to the same WhatsApp message — a video is added to a
listing that already exists, one clip per message. Which listing is worked out for the owner, in
this order (he should never have to pick):
1. a `BONA-W###` in the caption (`video BONA-W001`, or just the id) — he said so;
2. the **burst rule** (`services/intake/lib/video.mjs::pickListingForVideo`): he drops the
   brochure and its clips in one go, so the brochure sent closest in time IS the property;
3. the **content matcher** (`services/intake/lib/video-match.mjs`), for a clip that arrives on
   its own: ffmpeg pulls 3-4 evenly spaced frames out of it and one confined `claude -p` looks
   at them beside the hero photos of the last ~15 intake listings. It attaches only at
   `BONA_VIDEO_MATCH_CONFIDENCE` (0.75) or better; below that the bot sends one line saying it
   could not tell, and never guesses.

Up to `services/intake/lib/video.mjs::MAX_VIDEOS` (4) per listing.

- `videos`: always an array on a WhatsApp-intake listing (`[]` until a video is added); optional
  and may be absent on a curated listing that predates this field. Every entry is an OBJECT:

  ```jsonc
  "videos": [
    { "src": "/listings/<slug>/v-01.mp4", "poster": "/listings/<slug>/v-01-poster.jpg" }
  ]
  ```

  `src` is a site-local clip `/listings/<slug>/v-<nn>.mp4` (numbered on its OWN sequence,
  separate from the `<nn>.jpg` photos, written to `public/listings/<slug>/` and served by
  GitHub Pages exactly like the photos) or a full `https://` URL, for a future non-intake
  source. `poster` is the frame beside it, `/listings/<slug>/v-<nn>-poster.jpg`, an https URL,
  or `null` when ffmpeg could not read one — the listing page then falls back to the hero
  photo. `scripts/curate/rules.mjs::videoEntryProblems` is the one definition of that shape;
  `validate.mjs` and the intake's own `checkListing()` both call it.
  *(Before 2026-09-06 an entry was a bare string. Nothing was ever published in that shape, so
  the bare string is no longer accepted.)*
- **Transcoded before it is committed, and given a poster.** The clip is re-encoded with the
  static ffmpeg (`BONA_FFMPEG_BIN`, `~/.local/bin/ffmpeg`) to H.264 + AAC in MP4, capped at
  1080p (long side ≤ 1920, short side ≤ 1080, aspect kept) with `-movflags +faststart` so a
  browser can start playing before the file has finished arriving; a poster frame is cut a
  second in and resized by sharp to 1600 px. If the result misses `BONA_MAX_VIDEO_MB` (25) it
  is re-encoded once at 720p/CRF 31, and if it *still* misses, the clip is **skipped with a
  reply** rather than committed: a raw phone clip in git history cannot be taken back out.
  `BONA_MAX_VIDEO_INPUT_MB` (200) caps what may be downloaded in the first place.
  `edits.addVideo()` dedupes on the sha256 of the **stored** bytes, so a replay after a crash
  finds the clip already there instead of appending a second copy.
- **Follow-up, not yet built**: even at 25 MB a video committed straight into git will bloat
  the repo as more are added — if that becomes a real problem, look at Git LFS or moving
  intake video (like intake photos today) to a real object store instead of the
  git-and-GitHub-Pages path used now.

## Map pins (2026-09-06)
Every listing that can be placed shows a map on its page. Two fields carry it, and they
always travel together — `validate.mjs` rejects a pin with no precision and a precision with
no pin:

- `map`: `{ lat, lng } | null` — the pin, rounded to 6 decimals (~0.1 m).
- `mapPrecision`: `"exact" | "district" | null`
  - **`exact`** — a pin somebody published: a land plot from the register, or a Google Maps
    link inside the owner's brochure. The page labels it *Exact location* and it is the ONLY
    kind of pin emitted as schema.org `GeoCoordinates` (`lib/seo.ts`).
  - **`district`** — a district centroid filled in by `scripts/curate/build.mjs` from
    `src/data/district-pins.json`. The page labels it *Approximate — district only* and says
    the pin marks the district, not the residence. Never published as `GeoCoordinates`: a
    centroid told to a search engine as the home's position is a false claim.
  - **`null`** — no trustworthy pin. The listing shows its district as text and no map. This
    is a correct outcome, not a gap to paper over. Four listings sit here today (Al Rayyan,
    Al-Murjan, North Riyadh, Khayala Suburb): OSM has no boundary for them and nothing else
    in our data has coordinates.

Land is unchanged and stricter than before: a land plot still needs a pin, and it must now
be `exact` — a district centroid for a plot would be worse than nothing.

### Where an exact pin comes from
A brochure practically never prints coordinates, but it very often hides a Google Maps link
behind its location page. `services/intake/extract_pdf.py` now returns the PDF's hyperlink
annotations (`links: [{page, uri}]`) and `services/intake/lib/geo.mjs` turns them into a pin:

1. Deduplicate by URI — the same link on five pages is one source, not five.
2. Follow `maps.app.goo.gl` shortlinks (max 6 per brochure, 8 s each; a dead one is skipped).
3. Parse `!3d/!4d` (the place's pin) > `?q=lat,lng` > `@lat,lng,z` (the viewport centre).
4. **Corroborate**: cluster the results and take the centroid of the largest cluster, but
   only when at least two independent links agree to within `PIN_AGREE_M` (500 m).

Step 4 is the important one. Brochures link landmarks as well as the property — one Bona
brochure links King Abdulaziz airport and a city-level view of Jeddah, and either one taken
alone would put a Jeddah townhouse 35 km from where it stands. A single uncorroborated link
is therefore refused, and the listing carries `map-unconfirmed` in `_intake.warnings`.

Four listings (BONA-W003…W006, all units in Wajhat Al-Warf) were pinned this way at
`21.338, 39.304778` — a shortlink and a place link in each brochure agreeing exactly.

### District pins
`node scripts/curate/district-pins.mjs` resolves each distinct district once against
OpenStreetMap Nominatim and writes `src/data/district-pins.json` (`--refresh` re-resolves).
The site build reads only that file — it never calls the network. Rules that keep it honest:

- Only OSM `place`/`boundary` features are accepted. A bank, a compound, a golf resort or a
  road named after the district all merely SIT in one; Nominatim returns them readily and
  pinning to them would be a lie with decimals on it.
- The result must land within 60 km of its city anchor.
- Saudi districts are queried in **Arabic first** (`النزهة، جدة`, then `حي النزهة، جدة`) —
  OSM tags them in Arabic and barely at all in English.
- A pin edited by hand keeps `"source": "manual"` and is never overwritten. Every entry
  stores `matched` (the OSM display name) so a wrong pin can be spotted by eye.

### Prices are unchanged
Nothing here loosens the TAQEEM rule. A price is still only published when the number is
printed in the brochure or typed by the owner (`services/intake/lib/price.mjs`), and the
intake never estimates. As of 2026-09-06 eight listings show *Price on request* because
their brochures genuinely print no price anywhere — verified in the text layer, in the link
annotations and by the model's own reading. Set one with `price <id> <amount> [currency]`
in the WhatsApp group.

## Photos of another project — `photoNote` (owner, 2026-10-06)

- Optional `{ en, ar }`: one sentence per language, at most 140 characters, Arabic really Arabic
  (`rules.mjs` → `photoNoteProblems`, shared by the builder and the validator). Set it only when
  the owner has confirmed the photos show something other than the listing itself, for example the
  developer's completed sister project. First use: Dari II (BONA-026), whose photos show a completed
  sister project by the same developer.
- `build.mjs` writes every image label as `<room>. <note>` instead of `<room> — <title>`, so no
  label presents the photos as the listing; `validate.mjs` fails any label without the note. It
  cannot be combined with the unit-page "Illustrative" labels (`project` + `unit`).
- Shown in the page language under the photo strip, in the lightbox, on every listing card, and on
  concierge chat cards (the page config maps slug to note; the API card is unchanged).
- Never presented as the listing's own photos where no note fits: link previews of the listing use
  the brand image, structured data declares none of its photos, and category pages take their
  preview image from a listing without a note. `llms-full.txt` carries the note.
- The social catalogue (`publicListing`) includes it whenever it is not null: it is part of the
  facts a daily-post review binds, and listings without one keep their existing `factsSha256`.
- The daily-post caption opens with it (first line of each language block), and frames default to
  photographs even when off-plan; see
  `docs/daily-property-publishing.md` for the publisher's refusals.
- `test/photo-note.test.mjs` checks every surface above on the built site.
