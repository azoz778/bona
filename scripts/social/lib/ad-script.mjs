// Listing ads (kind "listing-ad"): the script format, its lint, and a first draft.
//
// An ad sells ONE live listing (owner 2026-12-10: "Bona videos must be ads"). The facts come
// only from that listing's record in src/data/listings.json (what the website shows), and the
// pictures only from the listing's own images: no AI-made rooms, no stock photos.
//
// Script (marketing/video/ads/<id>.json):
//   { version: 1, id: "ad-bona-w022", kind: "listing-ad", listingId: "BONA-W022", look: "gallery-gold",
//     scenes: { <name>: { type: "hook"|"two"|"price", shots: [{ image, focus: [x0, x1], zoom?: [s0, s1] }],
//                         lines: [<on-screen line>, ...], say: "<spoken Arabic>" } },
//     cuts: { tiktok: [<scene>, ...], reels: [<scene>, ...] },
//     cta: { say: "<spoken call to action>" } }
// - `image` is the 1-based index into the listing's images; `focus` is where the 9:16 window sits
//   on the photo (0 = left edge, 1 = right edge) at the start and at the end of the shot.
// - Every on-screen line must appear word for word in the listing's Arabic text (title,
//   district, highlights, amenities, nearby, description, photo captions). `|` breaks a line.
// - `say` never holds a digit: the price scene says "{price}", which becomes the listing's price
//   in words (ad-words.mjs). The end card (logo, WhatsApp, advertiser, disclosures) is not in the
//   script: it is built from site.json and the listing, so a script cannot get it wrong.
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './fonts.mjs';
import { adLicence, isSaudi, loadListings } from './listing.mjs';
import { priceWords, priceDigits, currencyLine } from './ad-words.mjs';

// The kind and the cuts are shared with the publishing path (lib/ad-approval.mjs imports nothing of the renderer).
import { AD_KIND, CUTS } from './ad-approval.mjs';
export { AD_KIND, CUTS };
export const SCENE_TYPES = Object.freeze(['hook', 'two', 'price']);
export const MAX_LINE_CHARS = 32;
export const MIN_SECONDS = 15;
export const MAX_SECONDS = 30;
// Image files made by AI tools are never used, even when a listing carries one.
export const AI_IMAGE_RE = /aiease|midjourney|dall-?e|stable-?diffusion|firefly|ai[-_]?gen/i;
const BANNED_SAY = [
  [/بونا\s+(?:مرخص|مرخّص|المرخص|حاصلة)/u, 'a licence claim for Bona (the licence is the broker\'s)'],
  [/(?:تقييم|استشارة|معاينة)\s+(?:مجان|مجّان)/u, 'a free offer from Bona'],
  [/(?<![\u0600-\u06FF])(?:فال|رخصة|ترخيص)(?![\u0600-\u06FF])/u, 'licence talk in the voice (the end card carries it)'],
  [/(?<![\u0600-\u06FF])(?:[وفبكل]|لل)?(?:ال)?(?:أفضل|أرخص)(?![\u0600-\u06FF])|لا\s+(?:مثيل|تعوض|تعوّض|يتكرر|تتكرر)/u, 'an unverifiable claim (best, cheapest, one of a kind)'],
];
// "Luxury" words only when the listing itself uses them (REGA: no claim the property cannot back).
const LUXURY_RE = /(?<![\u0600-\u06FF])(?:[وفبكل]|لل)?(?:ال)?(?:فاخر|فاخرة|فخم|فخمة|فخامة)(?![\u0600-\u06FF])/u;
// Money words belong to the price scene, where the price comes from the listing record ({price}).
const MONEY_RE = /(?<![\u0600-\u06FF])(?:[وفبكل]|لل)?(?:ال)?(?:ريال|ريالات|مليون|ملايين|مليار|دولار|يورو|درهم)(?![\u0600-\u06FF])/u;

/** Strip diacritics, tatweel and punctuation, collapse spaces: the form both sides are compared in. */
export function norm(s) {
  return String(s ?? '')
    .replace(/[ً-ْٰـ]/g, '')
    .replace(/[‎‏⁦-⁩]/g, '')
    .replace(/[،؛؟,.:;!?«»"'()[\]\-–—·|/…]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every Arabic text of the listing that an on-screen line may quote. */
export function listingTexts(l) {
  const a = (o) => (o && typeof o.ar === 'string' ? [o.ar] : []);
  const list = (o) => (Array.isArray(o?.ar) ? o.ar : []);
  return [
    ...a(l.title), ...a(l.location?.district), ...a(l.location?.city),
    ...list(l.highlights), ...list(l.amenities), ...list(l.nearby),
    ...a(l.description).flatMap((d) => d.split(/\n+/)),
    ...(l.images ?? []).flatMap((im) => a(im.alt)),
  ].filter((x) => x.trim());
}

/** True when `line` (minus its `|` breaks) is quoted word for word from one listing text. */
export function quotedFromListing(line, l) {
  const n = norm(String(line).replace(/\|/g, ' '));
  if (!n) return false;
  const padded = ` ${n} `;
  return listingTexts(l).some((t) => ` ${norm(t)} `.includes(padded));
}

/** Why this listing cannot have an ad yet ([] when it can). */
export function listingProblems(l) {
  const p = [];
  if (!l) return ['listing not found in src/data/listings.json (only live website listings get ads)'];
  if (l.status !== 'available') p.push(`listing status is ${l.status}, not available`);
  const pr = l.price ?? {};
  if (pr.onRequest || !Number.isSafeInteger(pr.amount) || pr.amount <= 0) p.push('listing has no fixed price (the ad shows one)');
  else if (!currencyLine(pr)) p.push(`unknown currency ${pr.currency}`);
  const usable = (l.images ?? []).filter((im) => im?.src && !AI_IMAGE_RE.test(im.src));
  if (usable.length < 4) p.push(`only ${usable.length} usable photos; an ad needs at least 4`);
  if (adLicence(l).blocked && !isSaudi(l)) p.push('listing country is unknown');
  if (l.category === 'rent') p.push('rent listings are not supported yet (the ad has no rental period)');
  // A photo note (owner-confirmed: photos of another project, or visualisations) means the photos are not plain
  // pictures of this property; a video would show them as if they were. Pick another listing.
  if (l.photoNote != null) p.push('the listing has a photo note (its photos are not plain pictures of this property)');
  return p;
}

/** Everything wrong with an ad script (an empty array means it may be rendered). */
export function adScriptProblems(s, l) {
  const p = [];
  if (!s || typeof s !== 'object') return ['script is not an object'];
  if (s.version !== 1) p.push('version must be 1');
  if (s.kind !== AD_KIND) p.push(`kind must be "${AD_KIND}"`);
  if (typeof s.id !== 'string' || !/^ad-[a-z0-9-]+$/.test(s.id)) p.push('id must look like ad-<lowercase-words>');
  if (!l || s.listingId !== l.id) p.push('listingId does not match the listing');
  p.push(...listingProblems(l));
  if (p.length && !l) return p;
  const scenes = s.scenes && typeof s.scenes === 'object' ? s.scenes : {};
  const nImages = l.images?.length ?? 0;
  for (const [name, sc] of Object.entries(scenes)) {
    const at = `scene ${name}`;
    if (!/^[a-z][a-z0-9-]{0,30}$/.test(name) || name === 'cta') { p.push(`${at}: a scene name is lowercase letters, digits and - (not "cta")`); continue; }
    if (!SCENE_TYPES.includes(sc?.type)) { p.push(`${at}: type must be one of ${SCENE_TYPES.join(', ')}`); continue; }
    if (!Array.isArray(sc.shots) || sc.shots.length < 1 || sc.shots.length > 2) p.push(`${at}: 1 or 2 shots`);
    for (const [i, sh] of (sc.shots ?? []).entries()) {
      if (!Number.isInteger(sh?.image) || sh.image < 1 || sh.image > nImages) { p.push(`${at} shot ${i + 1}: image must be 1..${nImages}`); continue; }
      if (AI_IMAGE_RE.test(l.images[sh.image - 1].src)) p.push(`${at} shot ${i + 1}: image ${sh.image} was made with an AI tool`);
      const okPair = (v, lo, hi) => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && x >= lo && x <= hi);
      if (!okPair(sh.focus, 0, 1)) p.push(`${at} shot ${i + 1}: focus must be [x0, x1] between 0 and 1`);
      if (sh.zoom !== undefined && !okPair(sh.zoom, 1, 1.25)) p.push(`${at} shot ${i + 1}: zoom must be [s0, s1] between 1 and 1.25`);
    }
    const lines = Array.isArray(sc.lines) ? sc.lines : [];
    const want = sc.type === 'price' ? [0, 1] : [2, 2];
    if (lines.length < want[0] || lines.length > want[1]) p.push(`${at}: ${sc.type} takes ${want[0] === want[1] ? want[0] : `${want[0]}-${want[1]}`} lines`);
    for (const line of lines) {
      if (typeof line !== 'string' || !line.trim()) { p.push(`${at}: empty line`); continue; }
      for (const part of line.split('|')) if ([...part.trim()].length > MAX_LINE_CHARS) p.push(`${at}: "${part.trim()}" is over ${MAX_LINE_CHARS} characters; break it with |`);
      if (!quotedFromListing(line, l)) p.push(`${at}: "${line}" is not word for word in the listing's Arabic text`);
    }
    p.push(...sayProblems(sc.say, at, { price: sc.type === 'price' }), ...claimProblems(sc.say, at, l, sc.type === 'price'));
  }
  p.push(...sayProblems(s.cta?.say, 'cta', { price: false }), ...claimProblems(s.cta?.say, 'cta', l, false));
  const cuts = s.cuts && typeof s.cuts === 'object' ? s.cuts : {};
  for (const c of CUTS) {
    const list = cuts[c];
    if (!Array.isArray(list) || list.length < 3) { p.push(`cut ${c}: at least 3 scenes`); continue; }
    for (const name of list) if (!scenes[name]) p.push(`cut ${c}: no scene "${name}"`);
    if (scenes[list[0]]?.type !== 'hook') p.push(`cut ${c}: the first scene must be a hook`);
    if (list.filter((n) => scenes[n]?.type === 'price').length !== 1) p.push(`cut ${c}: exactly one price scene`);
    if (new Set(list).size !== list.length) p.push(`cut ${c}: a scene is used twice`);
  }
  for (const extra of Object.keys(cuts)) if (!CUTS.includes(extra)) p.push(`unknown cut "${extra}"`);
  const hook = (c) => scenes[cuts[c]?.[0]];
  if (hook('tiktok') && hook('reels') && hook('tiktok').shots?.[0]?.image === hook('reels').shots?.[0]?.image) {
    p.push('the TikTok and Reels cuts must open on different photos (Instagram shows fewer people a reel posted elsewhere first)');
  }
  return p;
}

function sayProblems(say, at, { price }) {
  const p = [];
  if (typeof say !== 'string' || !say.trim()) return [`${at}: say is empty`];
  if (/[0-9٠-٩۰-۹]/.test(say)) p.push(`${at}: say has a digit; write numbers in words (the price is "{price}")`);
  if (/[A-Za-z]/.test(say.replace(/\{price\}/g, ''))) p.push(`${at}: say has Latin letters (the voice reads Arabic only)`);
  if (/https?:|www\.|@/.test(say)) p.push(`${at}: say has a link or handle`);
  for (const [re, why] of BANNED_SAY) if (re.test(say)) p.push(`${at}: say has ${why}`);
  const n = (say.match(/\{price\}/g) ?? []).length;
  if (price && n !== 1) p.push(`${at}: the price scene says {price} exactly once`);
  if (!price && n) p.push(`${at}: only the price scene may say {price}`);
  return p;
}

/** Claims the listing must back: "luxury" only in its own words, money only in the price scene. */
function claimProblems(say, at, l, price) {
  if (typeof say !== 'string') return [];
  const p = [];
  if (LUXURY_RE.test(say) && !listingTexts(l).some((t) => LUXURY_RE.test(t))) p.push(`${at}: say calls it luxury, but the listing's own text does not`);
  if (MONEY_RE.test(say.replace(/\{price\}/g, '')) && !price) p.push(`${at}: say talks money outside the price scene (the price scene says {price})`);
  else if (MONEY_RE.test(say.replace(/\{price\}/g, ''))) p.push(`${at}: say has money words besides {price} (it already says the currency)`);
  return p;
}

// A "from" price is said as one: "... من {price}" stays, anything else gets "ابتداءً من" in front of the price.
const FROM_BEFORE_RE = /(?<![\u0600-\u06FF])(?:من|ابتداءً|ابتداء)[\s:،]*$/u;
/** The text the voice speaks for a scene: "{price}" -> the listing's price in words ("from" prices say so). */
export const spoken = (say, l) => say.replace('{price}', (_m, at, all) =>
  (l.price?.from && !FROM_BEFORE_RE.test(all.slice(0, at)) ? 'ابتداءً من ' : '') + priceWords(l.price));

/** The listing for an ad script, from the live site data. */
export function listingFor(s, listings = loadListings()) {
  return listings.find((x) => x.id === s?.listingId) ?? null;
}

/** Read and parse a script file. */
export const readAdScript = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Absolute local path for a listing image that lives in the repo (`/listings/...`), else null. */
export function localImagePath(src) {
  if (typeof src !== 'string' || !src.startsWith('/')) return null;
  const p = path.join(REPO_ROOT, 'public', src);
  return p.startsWith(path.join(REPO_ROOT, 'public') + path.sep) ? p : null;
}

/** Hosts a listing photo may be downloaded from (the listing's own media). */
export const IMAGE_HOSTS = Object.freeze(['tk-storage.azoz.uk', 'bona-real-estate.com']);

/** On-screen price parts for the price scene. */
export function priceParts(l) {
  return { label: l.price.from ? 'ابتداءً من' : 'السعر', digits: priceDigits(l.price), currency: currencyLine(l.price) };
}
