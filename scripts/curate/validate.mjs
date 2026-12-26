#!/usr/bin/env node
// Validates src/data/listings.json against src/data/LISTING-SCHEMA.md.
// Usage: node scripts/curate/validate.mjs [--head]
//   --head  also HEAD-request every remote image src/thumb (HTTP 200 required) and stat every
//           site-local file under public/ (photos, videos and posters, floor plans and their
//           thumbnails: rules.mjs localFilesOf); network, ~1 min.
// Exits 1 on any failure.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { soldInSource } from './sold.mjs';
import { forbiddenHits, HYPE, imageFocusProblems, isLandPublic, isLocalSrc, isPublishable, LAND_PRICE_CAP, faqProblems, licenceProblems, LISTING_ID_RE, loadRegisterWithdrawals, localFilesOf, LOCAL_LAND_STILL, LOCAL_LISTING_THUMB, modelsProblems, photoNoteProblems, projectFactsProblems, sarAmount, seoTitleProblems, subsidisedPriceProblems, unitsSheetProblems, videoEntryProblems, withdrawnAdvertising, withdrawnInboxListings, withdrawnNotice, WITHDRAWN_ADVERTISING } from './rules.mjs';

function matterportIdOf(value) {
  if (typeof value !== 'string') return null;
  try {
    const u = new URL(value.trim());
    if (!/^(my\.)?matterport\.com$/i.test(u.hostname) || !/^\/show\/?$/.test(u.pathname)) return null;
    const id = u.searchParams.get('m');
    return id && /^[A-Za-z0-9_-]{4,64}$/.test(id) ? id : null;
  } catch { return null; }
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILE = path.join(ROOT, 'src', 'data', 'listings.json');
const HEAD = process.argv.includes('--head');

const STATUS = new Set(['available', 'reserved', 'sold']);
const CATEGORY = new Set(['buy', 'rent', 'off-plan', 'international']);
const TYPE = new Set(['villa', 'apartment', 'penthouse', 'mansion', 'land', 'building', 'duplex']);
const KIND = new Set(['house', 'apartment', 'land', 'building']);
// kind is derived from type (schema, Round 2) — a listing whose kind disagrees with its type is an error.
const KIND_OF = JSON.parse(fs.readFileSync(new URL('../../src/data/kind-map.json', import.meta.url), 'utf8'));
const RESERVED_SLUGS = new Set(['houses', 'apartments', 'land', 'buildings', 'for-sale', 'for-rent', 'off-plan', 'international']);
const CURRENCY = new Set(['SAR', 'AED', 'EUR', 'USD', 'OMR']);
const PERIOD = new Set([null, 'year', 'month']);
const MEDIA = /^https:\/\/tk-storage\.azoz\.uk\/tk-estate-media\/media\/[^/]+\/[^/]+$/;
const THUMB = /^https:\/\/tk-storage\.azoz\.uk\/tk-estate-media\/website-thumbs\/[^/]+\.webp$/;
const ARABIC = /[؀-ۿ]/;
// The id, site-local image path, FORBIDDEN (the old brand, another agency, or a contact
// detail: phone, unified/toll-free/landline number, URL, domain, e-mail, social handle — tested
// through forbiddenHits(), which turns Arabic-Indic and Persian digits into ASCII first) and HYPE
// rules all come from ./rules.mjs, which services/intake also uses — one definition, so
// the intake can never publish something this validator would then reject.

const errors = [];
const err = (id, msg) => errors.push(`${id}: ${msg}`);

// Withdrawn advertising (rules.mjs + the review register's flags). This is the deploy's last gate
// before the build — the deploy never runs build.mjs — so it checks both halves of a takedown:
// no withdrawn listing in listings.json (below) and none of its files left under public/. The
// slugs come from the records AND from every intake record a withdrawal catches: a re-import
// caught by name under a fresh slug, or a register flag that names no slug, is tied to its
// public/listings/<slug>/ only by its inbox record.
const WITHDRAWN = loadRegisterWithdrawals(ROOT);
let inboxWithdrawn = [];
try {
  inboxWithdrawn = withdrawnInboxListings(ROOT, WITHDRAWN);
} catch (e) {
  err('inbox', e.message);
}
const withdrawnSlugs = new Map(); // slug -> id, each directory reported once
for (const w of [...WITHDRAWN_ADVERTISING, ...WITHDRAWN, ...inboxWithdrawn]) {
  if (w.slug && !withdrawnSlugs.has(w.slug)) withdrawnSlugs.set(w.slug, w.id);
}
for (const [slug, id] of withdrawnSlugs) {
  if (fs.existsSync(path.join(ROOT, 'public', 'listings', slug))) {
    err(id, `advertising permission withdrawn, but public/listings/${slug}/ is still committed — Pages would keep serving its photos and brochure; delete the directory`);
  }
}

let data;
try {
  data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
} catch (e) {
  console.error(`cannot read/parse ${FILE}: ${e.message}`);
  process.exit(1);
}
if (!Array.isArray(data)) { console.error('listings.json must be an array'); process.exit(1); }
if (data.length < 24 || data.length > 80) err('file', `expected 24–80 listings, got ${data.length}`);

const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const isNumOrNull = (v) => v === null || (typeof v === 'number' && Number.isFinite(v));
const isLoc = (v) => v && isStr(v.en) && isStr(v.ar) && ARABIC.test(v.ar);
const checkCopy = (id, label, s) => {
  for (const hit of forbiddenHits(s)) err(id, `${label} mentions a contact detail or another brand: ${hit}`);
  if (HYPE.test(s)) err(id, `${label} uses hype wording: "${s.match(HYPE)[0]}"`);
};
// Listings may share images only when they are units/pages of the same developer's project
// (developer renders are legitimately reused across units); everything else must be unique.
const shareKey = (l) => (l.project && l.project.developer && isStr(l.project.developer.en) ? `dev:${l.project.developer.en.trim().toLowerCase()}` : null);

const ids = new Set();
const slugs = new Set();
const srcs = new Map(); // src -> first listing
const heroes = new Map(); // hero src -> first listing (heroes are unique across the whole grid)

for (const l of data) {
  const id = l.id ?? '(no id)';
  if (!LISTING_ID_RE.test(l.id ?? '')) err(id, 'id must match BONA-### (curated) or BONA-W### (WhatsApp intake)');
  if (ids.has(l.id)) err(id, 'duplicate id'); ids.add(l.id);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(l.slug ?? '')) err(id, `slug must be lowercase-hyphenated: ${l.slug}`);
  if (slugs.has(l.slug)) err(id, `duplicate slug ${l.slug}`); slugs.add(l.slug);
  if (!(l.sourceRef === null || isStr(l.sourceRef))) err(id, 'sourceRef must be string or null');
  if (!STATUS.has(l.status)) err(id, `bad status ${l.status}`);
  if (!CATEGORY.has(l.category)) err(id, `bad category ${l.category}`);
  if (!TYPE.has(l.type)) err(id, `bad type ${l.type}`);
  if (!KIND_OF[l.type]) err(id, `type "${l.type}" is not in src/data/kind-map.json`);
  if (RESERVED_SLUGS.has(l.slug)) err(id, `slug "${l.slug}" collides with a section route`);
  if (!KIND.has(l.kind)) err(id, `kind is required and must be one of ${[...KIND].join('|')}, got ${l.kind}`);
  else if (KIND_OF[l.type] && KIND_OF[l.type] !== l.kind) err(id, `kind "${l.kind}" does not match type "${l.type}" (expected ${KIND_OF[l.type]})`);
  if (typeof l.featured !== 'boolean') err(id, 'featured must be boolean');
  const isLand = l.kind === 'land';

  if (!isLoc(l.title)) err(id, 'title.en/ar required (ar must be Arabic)');
  const loc = l.location ?? {};
  for (const k of ['district', 'city', 'country']) if (!isLoc(loc[k])) err(id, `location.${k}.en/ar required`);
  if (!/^[A-Z]{2}$/.test(loc.countryCode ?? '')) err(id, 'location.countryCode must be ISO-2');

  const p = l.price ?? {};
  if (!CURRENCY.has(p.currency)) err(id, `bad currency ${p.currency}`);
  if (typeof p.from !== 'boolean') err(id, 'price.from must be boolean');
  if (typeof p.onRequest !== 'boolean') err(id, 'price.onRequest must be boolean');
  if (!PERIOD.has(p.period)) err(id, `bad price.period ${p.period}`);
  if (!isNumOrNull(p.amount)) err(id, 'price.amount must be number or null');
  if (!p.onRequest && !(typeof p.amount === 'number' && p.amount > 0)) err(id, 'price.amount must be > 0 unless onRequest');
  if (l.category === 'rent' && !p.period) err(id, 'rent listings need price.period');
  if (l.category !== 'rent' && p.period) err(id, 'only rent listings may have price.period');
  for (const m of subsidisedPriceProblems(p, l.category)) err(id, m);

  const s = l.specs ?? {};
  for (const k of ['beds', 'baths', 'areaSqm', 'plotSqm', 'yearBuilt', 'floors']) if (!isNumOrNull(s[k])) err(id, `specs.${k} must be number or null`);
  if (isLand && !(typeof s.plotSqm === 'number' && s.plotSqm > 0)) err(id, 'land listings need specs.plotSqm > 0');

  const minImages = isLand ? 1 : 4;
  if (!Array.isArray(l.images) || l.images.length < minImages || l.images.length > 10) err(id, `need ${minImages}–10 images, got ${l.images?.length}`);
  for (const [i, im] of (l.images ?? []).entries()) {
    const src = im.src ?? '';
    if (isLocalSrc(src)) {
      if (LOCAL_LAND_STILL.test(src) && !isLand) err(id, `images[${i}].src uses a /land/map/ drawing on a non-land listing`);
    } else if (!MEDIA.test(src)) err(id, `images[${i}].src is not a tk-storage media URL, /land/map/<name>.jpg or /listings/<slug>/<nn>.jpg`);
    if (!(im.thumb === null || THUMB.test(im.thumb) || LOCAL_LISTING_THUMB.test(im.thumb))) err(id, `images[${i}].thumb must be null, a website-thumbs webp URL, or /listings/<slug>/<nn>-thumb.webp`);
    if (!isLoc(im.alt)) err(id, `images[${i}].alt.en/ar required`);
    for (const m of imageFocusProblems(im.focus, i)) err(id, m);
    const prev = srcs.get(src);
    if (prev && prev !== l) {
      const k = shareKey(l);
      if (!(k && k === shareKey(prev))) err(id, `images[${i}] reused from ${prev.id} (only units of the same developer may share images): ${src}`);
    } else if (prev === l) err(id, `images[${i}] duplicated within the listing: ${src}`);
    if (!prev) srcs.set(src, l);
    if (i === 0) {
      const h = heroes.get(src);
      if (h) err(id, `hero image also the hero of ${h.id} — vary heroes so the grid has no identical cards`);
      else heroes.set(src, l);
    }
  }

  if (!isLoc(l.description)) err(id, 'description.en/ar required');
  else {
    if (l.description.en.split(/\n\n+/).length < 2) err(id, 'description.en should have at least 2 paragraphs');
    if (l.description.ar.split(/\n\n+/).length < 2) err(id, 'description.ar should have at least 2 paragraphs');
  }
  const h = l.highlights ?? {};
  for (const lang of ['en', 'ar']) {
    if (!Array.isArray(h[lang]) || h[lang].length < 4 || h[lang].length > 6) err(id, `highlights.${lang} needs 4–6 items`);
    else for (const item of h[lang]) { if (!isStr(item)) err(id, `highlights.${lang} has an empty item`); if (lang === 'ar' && !ARABIC.test(item)) err(id, `highlights.ar item is not Arabic: ${item}`); }
  }
  if (Array.isArray(h.en) && Array.isArray(h.ar) && h.en.length !== h.ar.length) err(id, 'highlights.en and .ar must have the same length');

  for (const k of ['virtualTourUrl', 'brochureUrl']) if (!(l[k] === null || /^https:\/\//.test(l[k] ?? ''))) err(id, `${k} must be null or https URL`);
  if (l.virtualTourUrl && !(l.virtualTourUrl.startsWith('https://') && matterportIdOf(l.virtualTourUrl))) err(id, `virtualTourUrl must be a full Matterport URL with a valid m= id: ${l.virtualTourUrl}`);
  // Optional, like project/unit/map. WhatsApp-intake listings always carry it (as []);
  // curated listings may not have it at all yet — both are fine, only the SHAPE is checked.
  // Every entry is `{ src, poster }` (scripts/curate/rules.mjs::videoEntryProblems).
  if (l.videos !== undefined) {
    if (!Array.isArray(l.videos)) err(id, 'videos must be an array when present');
    else for (const [i, v] of l.videos.entries()) for (const problem of videoEntryProblems(v, i)) err(id, problem);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(l.listedAt ?? '') || Number.isNaN(Date.parse(l.listedAt))) err(id, `bad listedAt ${l.listedAt}`);

  // Round 2 optional objects
  if (!(l.project === null || l.project === undefined)) {
    const pr = l.project;
    if (!(pr && typeof pr === 'object' && isLoc(pr.name) && isLoc(pr.developer))) err(id, 'project must be null or { name:{en,ar}, developer:{en,ar} }');
  }
  if (!(l.unit === null || l.unit === undefined)) {
    const u = l.unit;
    const ok = u && typeof u === 'object'
      && (u.floor === null || isStr(u.floor) || (typeof u.floor === 'number' && Number.isFinite(u.floor)))
      && (u.block === null || isStr(u.block)) && (u.unitRef === null || isStr(u.unitRef));
    if (!ok) err(id, 'unit must be null or { floor: string|number|null, block: string|null, unitRef: string|null }');
  }
  if (!(l.map === null || l.map === undefined)) {
    const m = l.map;
    const ok = m && typeof m === 'object' && typeof m.lat === 'number' && typeof m.lng === 'number' && Math.abs(m.lat) <= 90 && Math.abs(m.lng) <= 180;
    if (!ok) err(id, 'map must be null or { lat, lng } numbers');
  }
  if (isLand && !(l.map && typeof l.map.lat === 'number')) err(id, 'land listings need map.lat/lng (exact plot pin)');
  // How much the pin is worth: 'exact' is the developer's / register's own pin, 'district'
  // a district centroid the site fills in so a listing still shows roughly where it is.
  // A pin with no precision would be rendered as exact, so the two travel together.
  if (!(l.mapPrecision === null || l.mapPrecision === undefined)) {
    if (!['exact', 'district'].includes(l.mapPrecision)) err(id, "mapPrecision must be null, 'exact' or 'district'");
    if (!l.map) err(id, 'mapPrecision without a map pin');
  } else if (l.map) {
    err(id, "a map pin needs mapPrecision ('exact' or 'district')");
  }
  if (isLand && l.map && l.mapPrecision !== 'exact') err(id, 'land listings need an exact plot pin, never a district centroid');
  // REGA advertising compliance (optional; shape only — whether a licence is actually required is the owner's call).
  // { adNumber, adExpiry (YYYY-MM-DD), wafiNumber, escrowAccount }, each a short string or null.
  // The rule lives in rules.mjs so the intake's `licence`/`wafi` commands check the SAME thing
  // before they commit — see services/intake/lib/edits.mjs.
  for (const problem of licenceProblems(l.licence)) err(id, problem);

  // Owner decision 2026-09-08: named listings are withheld from the public site.
  // build.mjs filters them out, but listings.json is also written by scripts/sync-listings.mjs
  // (which the daily deploy runs and which edits listings in place, without rebuilding).
  // Checking it here means a sync can never quietly republish a withheld home.
  const withdrawn = withdrawnAdvertising(l, WITHDRAWN);
  if (withdrawn) {
    err(id, `${withdrawnNotice(withdrawn)} — re-run scripts/curate/build.mjs`);
  } else if (!isPublishable(l)) {
    err(id, 'this listing is withheld from the public site by owner decision (scripts/curate/rules.mjs) — re-run scripts/curate/build.mjs');
  }
  // A curated listing the owner marked sold in listings.source.mjs (sold.mjs): the deploy's sync copies TK's
  // status, and TK may still say available, so a stale row would otherwise go back on the site.
  const sold = soldInSource(l);
  if (sold) err(id, `marked ${sold} in scripts/curate/listings.source.mjs — re-run scripts/curate/build.mjs`);
  // Same for land (owner rule 2026-09-06, cap SAR 50,000,000; a plot with no published price is
  // off-market too) — the deploy's sync can move a price, so the rule is checked here as well.
  if (!isLandPublic(l)) {
    const sar = sarAmount(l.price);
    err(id, `land is at/above the SAR ${LAND_PRICE_CAP.toLocaleString('en-US')} public-site cap (${sar === null ? 'no published price' : `${Math.round(sar).toLocaleString('en-US')} SAR eq.`}) — re-run scripts/curate/build.mjs`);
  }

  // Project-page extras (rules.mjs): optional, but whole when present.
  for (const p of [...faqProblems(l.faq), ...seoTitleProblems(l.seoTitle), ...projectFactsProblems(l.projectFacts), ...photoNoteProblems(l.photoNote)]) err(id, p);
  // Unit models + their floor plans, the amenities / nearby / warranties lists, the copy rules over
  // every string in them, and the headline price that must be the cheapest model (rules.mjs).
  for (const m of modelsProblems(l)) err(id, m);
  // A photo note is repeated in every image label, so no label can still present the photos as this listing.
  if (l.photoNote && isLoc(l.photoNote)) for (const [i, im] of (l.images ?? []).entries()) {
    if (!String(im.alt?.en ?? '').includes(l.photoNote.en) || !String(im.alt?.ar ?? '').includes(l.photoNote.ar)) err(id, `images[${i}].alt does not carry the listing's photoNote`);
  }
  const paras = (v) => (Array.isArray(v) ? v : []);
  for (const it of Array.isArray(l.faq) ? l.faq.filter((x) => x && typeof x === 'object') : []) for (const [label, str] of [['faq.q.en', it.q?.en], ['faq.q.ar', it.q?.ar], ...paras(it.a?.en).map((x) => ['faq.a.en', x]), ...paras(it.a?.ar).map((x) => ['faq.a.ar', x])]) if (isStr(str)) checkCopy(id, label, str);
  // copy hygiene
  for (const [label, str] of [['title.en', l.title?.en], ['title.ar', l.title?.ar], ['description.en', l.description?.en], ['description.ar', l.description?.ar], ['project.name.en', l.project?.name?.en], ['project.name.ar', l.project?.name?.ar], ['project.developer.en', l.project?.developer?.en], ['project.developer.ar', l.project?.developer?.ar], ['photoNote.en', l.photoNote?.en], ['photoNote.ar', l.photoNote?.ar], ...((h.en ?? []).map((x, i) => [`highlights.en[${i}]`, x])), ...((h.ar ?? []).map((x, i) => [`highlights.ar[${i}]`, x]))]) if (isStr(str)) checkCopy(id, label, str);
}

// Developer unit sheet: WARN only. An old sheet stays on the site with its date (owner decision), and an error here would
// also stop the WhatsApp intake (it runs this validator before every push) — sold/hide/price would all fail.
const UNITS_FILE = path.join(ROOT, 'src', 'data', 'units.json');
if (fs.existsSync(UNITS_FILE)) {
  const sheet = JSON.parse(fs.readFileSync(UNITS_FILE, 'utf8'));
  for (const rec of Array.isArray(sheet) ? sheet : [sheet]) {
    if (!ids.has(rec.listingId)) console.warn(`warning: units.json record ${rec.listingId} has no published listing (hidden or removed); nothing is shown`);
    for (const p of unitsSheetProblems(rec)) console.warn(`warning: ${p}`);
  }
}

const featured = data.filter((l) => l.featured).length;
if (featured < 6 || featured > 9) err('file', `expected 6–9 featured listings, got ${featured}`);

async function headCheck() {
  const all = [...new Set(data.flatMap((l) => l.images.flatMap((im) => [im.src, im.thumb].filter(Boolean))))];
  const urls = all.filter((u) => !u.startsWith('/'));
  // Every site-local file, not only the photos: a floor plan or a poster missing from public/ is the
  // same broken page (rules.mjs localFilesOf — the list build.mjs checks too).
  const local = [...new Set(data.flatMap((l) => localFilesOf(l).map((f) => f.path)))];
  for (const u of local) if (!fs.existsSync(path.join(ROOT, 'public', u))) err('head', `missing site-local file public${u}`);
  let i = 0; const bad = [];
  async function worker() {
    while (i < urls.length) {
      const u = urls[i++];
      let ok = false;
      for (let a = 0; a < 3 && !ok; a++) {
        try {
          const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15000);
          const r = await fetch(u, { method: 'HEAD', signal: ac.signal }); clearTimeout(t);
          if (r.status === 200) ok = true; else if (r.status < 500 && r.status !== 429) break;
        } catch { /* retry */ }
      }
      if (!ok) bad.push(u);
    }
  }
  await Promise.all(Array.from({ length: 12 }, worker));
  for (const u of bad) err('head', `not HTTP 200: ${u}`);
  console.log(`HEAD-checked ${urls.length} URLs (${bad.length} failures), stat-checked ${local.length} local files`);
}

if (HEAD) await headCheck();

if (errors.length) {
  console.error(`listings.json INVALID — ${errors.length} problem(s):`);
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
const imgs = data.reduce((n, l) => n + l.images.length, 0);
const byCat = data.reduce((a, l) => ((a[l.category] = (a[l.category] || 0) + 1), a), {});
const byKind = data.reduce((a, l) => ((a[l.kind] = (a[l.kind] || 0) + 1), a), {});
console.log(`listings.json OK — ${data.length} listings, ${imgs} images, ${featured} featured, ${JSON.stringify(byCat)}, kinds ${JSON.stringify(byKind)}`);
