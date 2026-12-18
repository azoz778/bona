// Video scripts: shape, lint, source quotes, caption and timeline. Pure functions, no network,
// no ffmpeg. The renderer (make-video.mjs) and the approval gate (lib/video-approval.mjs) both
// build on this file, so a script that lints clean here is what a human reviews and approves.
//
// Supported kinds: `district-guide` and `buyer-answer`. `walkthrough` (a video about one listing)
// is deferred (owner 2026-12-09); lint refuses it with a clear message.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './repo-root.mjs';
import { refuseText } from './facebook.mjs';

export const VIDEO_DIR = path.join(REPO_ROOT, 'marketing', 'video');
export const KINDS = Object.freeze(['district-guide', 'buyer-answer']);
export const DEFERRED_KINDS = Object.freeze(['walkthrough']);

export const sha256 = (x) => crypto.createHash('sha256').update(x).digest('hex');

/** Stable JSON: object keys sorted at every level, so a hash does not depend on key order. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export const scriptSha256 = (script) => sha256(canonical(script));

export function loadPolicy(root = REPO_ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, 'marketing', 'video', 'policy.json'), 'utf8'));
}
export function loadScript(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// ---------- text helpers ----------
const DIGIT = /[0-9٠-٩۰-۹]/;
const URLISH = /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:gov\.sa|com|sa|uk|org|net)\b/i;
const AUTHORITY = /الهيئة|REGA|Real Estate General Authority|ناجز|Najiz|وافي|Wafi|إيجار|Ejar|زاتكا|ZATCA|وزارة|Ministry/i;
const MONEY = /\bprice|\bprices\b|\bcost\b|السعر|سعر|أسعار|ريال|ر\.س|\bSAR\b|\bAED\b|درهم|دولار|\bUSD\b|[$€]/i;
const AREA = /م²|متر مربع|أمتار مربعة|\bm²|\bm2\b|\bsqm\b|sq\.?\s?m\b|square met/i;
const BONA_ID = /\bBONA-[A-Z0-9]+/i;
const AD_LICENCE_EXPLAINED = /ترخيص (?:الإعلان|إعلان)|رخصة (?:الإعلان|إعلان)|ترخيص إعلاني|رخصة إعلانية|\bad(?:vert(?:ising)?)? licen[cs]e|licen[cs]e per ad|per-ad/i;
// Matched on flat() text: no diacritics, straight apostrophe, ASCII digits. A blocklist: the owner's
// watch-and-listen review is the real gate. The honest wording ("works through its licensed broker ...")
// must never match.
const FAL_CLAIM = new RegExp([
  'رخصة بونا', 'ترخيص بونا',
  // Arabic: "Bona (the) (real-estate) company/brokerage ... licensed", but not "Bona works through its licensed broker".
  'بونا (?!عبر )(?:(?!وسيط)\\S+ ){0,2}?(?:ال)?مرخص[ةه]',
  "Bona'?s (?:(?:FAL|REGA|brokerage|broker|real estate|company|agency|own) )*licen[cs]e",
  'Bona (?:holds|has|owns|carries|possesses|obtained|got)\\b[^.]{0,40}licen[cs]',
  // Arabic ownership wording: «بونا حاصلة على رخصة», «بونا تملك رخصة», «لدى بونا رخصة», «بونا لديها رخصة», «رخصة فال الخاصة ببونا»
  'بونا (?:\\S+ ){0,3}?(?:حاصل[ةه]|تملك|تحمل|تمتلك|لديها|عندها)(?= |$)[^.]{0,40}(?:رخص|ترخيص)',
  '(?:تحمل|تملك|تمتلك|حاصل[ةه] على|يحمل) بونا (?:\\S+ ){0,2}?(?:رخص|ترخيص)',
  '(?:لدى|عند) بونا (?:\\S+ ){0,2}?(?:رخص|ترخيص)',
  '(?:رخص[ةه]|ترخيص)(?: \\S+){0,3}? (?:الخاص[ةه]|الممنوح[ةه]|التابع[ةه]) (?:ب|ل)?بونا',
  'Bona,? (?:is|are|was|being|a|an|the) (?:\\w+ ){0,2}licen[cs]ed',
].join('|'), 'i');
const FAL_NUMBER = /1100313556/;
/** Speech: any number in any script (Devanagari ०, superscripts, fractions …), not only the ASCII and Arabic digit sets. */
const ANY_NUMBER = /\p{N}/u;
/** Speech: a letter outside the Arabic script (Latin with or without accents, Cyrillic, Devanagari …). Tatweel is Arabic by extension. */
const NON_ARABIC_LETTER = /[^\P{L}\p{Script_Extensions=Arabic}]/u;
/** A year from 2020 to 2039 standing alone in a hashtag (#جدة2026) is not a price, an id or the FAL number. */
const HASHTAG_YEAR = /(?<!\d)20[23]\d(?!\d)/g;
const BROKER_NAME = /عبدالعزيز زيدان|Abdulaziz Zaidan/;

/** Strip Arabic marks and bidi controls so a phrase cannot hide behind a diacritic. */
export const flat = (s) => String(s ?? '').normalize('NFC')
  .replace(/[\u2018\u2019\u02BC\u2032]/g, "'")
  .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660))
  .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x6F0))
  .replace(/[ً-ٰٟـ​-‏‪-‮⁦-⁩]/g, '').replace(/\s+/g, ' ').trim();

/** What the voice says: `say` when present, else the on-screen line. */
export const spokenText = (line) => (typeof line.say === 'string' && line.say.trim() ? line.say : line.ar);

/** Every string that ends up on screen, in the caption or in the voice. */
export function scriptStrings(script) {
  const out = [script.title?.ar, script.title?.en, script.caption?.ar, script.caption?.en];
  for (const l of script.lines ?? []) out.push(l.ar, l.say, l.en);
  return out.filter((x) => typeof x === 'string');
}

// ---------- sources ----------
const norm = (s) => String(s).normalize('NFC').replace(/\s+/g, ' ');
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function strings(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (isObj(v)) Object.values(v).forEach((x) => strings(x, out));
  return out;
}
function findJson(node, frag) {
  const byPath = frag.split('.').reduce((cur, k) => (cur !== undefined && cur !== null ? cur[k] : undefined), node);
  if (byPath !== undefined && byPath !== node) return byPath;
  const stack = [node];
  while (stack.length) {
    const cur = stack.pop();
    if (Array.isArray(cur)) stack.push(...cur);
    else if (isObj(cur)) {
      if (cur.id === frag || cur.slug === frag || cur.faqId === frag) return cur;
      stack.push(...Object.values(cur));
    }
  }
  return undefined;
}

/**
 * Source text with JS comments removed (string literals are kept intact), so a cited entry that was
 * commented out no longer counts as present.
 */
export function stripComments(src) {
  let out = '', i = 0, q = null;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (q) {
      out += c;
      if (c === '\\') { out += n ?? ''; i += 2; continue; }
      if (c === q) q = null;
      i++;
    } else if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && n === '*') {
      const e = src.indexOf('*/', i + 2);
      i = e < 0 ? src.length : e + 2;
      out += ' ';
    } else {
      if (c === "'" || c === '"' || c === '`') q = c;
      out += c; i++;
    }
  }
  return out;
}

/**
 * The text a `ref` points at. `file#fragment`: a JSON item (by dotted key, `id` or `slug`) or, in a
 * .mjs file, the block that starts at `id: 'fragment'`, `fragment:` or `const fragment =`. A quote
 * must sit inside that block, so an edit to the cited item (not just anywhere in the file) breaks it.
 */
export function resolveSource(ref, root = REPO_ROOT) {
  const [file, frag] = String(ref).split('#');
  const abs = path.resolve(root, file);
  if (!file || path.isAbsolute(file) || path.relative(root, abs).startsWith('..')) throw new Error(`source ref outside the repository: ${ref}`);
  if (!fs.existsSync(abs)) throw new Error(`source file missing: ${file}`);
  const body = fs.readFileSync(abs, 'utf8');
  if (!frag) return body;
  if (abs.endsWith('.json')) {
    const hit = findJson(JSON.parse(body), frag);
    if (hit === undefined) throw new Error(`source item missing: ${ref}`);
    return strings(hit).join('\n');
  }
  // A dotted ref (DISTRICT_NOTES.obhur) finds the parent block first, then the child inside it, so a
  // renamed parent or a child that moved to another object is no longer found.
  const segs = frag.split('.');
  let block = stripComments(body);
  segs.forEach((seg, i) => {
    const anchor = seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`(?:\\bid:\\s*'${anchor}'|\\b${anchor}\\s*[:=])`).exec(block);
    if (!m) throw new Error(`source item missing: ${ref}`);
    const rest = block.slice(m.index);
    const last = i === segs.length - 1;
    // A parent ends at its own closing line (column 0); the last segment at the first 2-space close.
    const end = (last ? /\n(?: {2}\}|\];|\};)/ : /\n(?:\};|\];|\})/).exec(rest);
    block = end ? rest.slice(0, end.index) : rest;
  });
  return block;
}

/** One problem string per cited quote that is no longer in its source. */
export function quoteProblems(script, root = REPO_ROOT) {
  const problems = [];
  const check = (where, sources) => {
    for (const s of sources ?? []) {
      let text;
      try { text = resolveSource(s.ref, root); } catch (e) { problems.push(`${where}: ${e.message}`); continue; }
      if (!String(s.quote ?? '').trim() || !norm(text).includes(norm(s.quote))) problems.push(`${where}: quote not found in ${s.ref}: «${String(s.quote).slice(0, 60)}»`);
    }
  };
  if (Array.isArray(script.lines)) script.lines.forEach((l, i) => check(`line ${i + 1}`, Array.isArray(l?.sources) ? l.sources : []));
  check('caption', Array.isArray(script.caption?.sources) ? script.caption.sources : []);
  return problems;
}

// ---------- lint ----------
/** Problems with the policy itself that would make every caption wrong. */
export function policyProblems(policy, site) {
  const out = [];
  if (!Array.isArray(policy.tts?.allowed) || !policy.tts.allowed.length) out.push('policy.tts.allowed must list at least one engine');
  if (!policy.tts?.voiceId || !policy.tts?.model) out.push('policy.tts needs voiceId and model (the pinned voice)');
  if (!policy.brokerPhrase?.ar || !policy.brokerPhrase?.en) out.push('policy.brokerPhrase needs ar and en');
  else {
    for (const lang of ['ar', 'en']) {
      const p = policy.brokerPhrase[lang];
      if (!p.includes(site.licences.fal)) out.push(`policy.brokerPhrase.${lang} must carry the FAL number`);
      if (!p.includes(site.advertiser.name[lang])) out.push(`policy.brokerPhrase.${lang} must name the broker (${site.advertiser.name[lang]})`);
    }
  }
  for (const lang of ['ar', 'en']) {
    const line = flat(`${policy.brokerLead?.[lang] ?? ''} ${policy.brokerPhrase?.[lang] ?? ''}.`);
    if (FAL_CLAIM.test(line)) out.push(`policy broker line (${lang}) claims Bona holds a licence`);
  }
  if (!policy.disclosure?.ar || !policy.disclosure?.en) out.push('policy.disclosure needs ar and en');
  return out;
}

/**
 * Everything that must hold before a script is rendered or approved. Returns an array of
 * problems (empty = clean). `quotes: true` also checks every cited quote against its source.
 */
export function scriptProblems(script, { policy = loadPolicy(), root = REPO_ROOT, quotes = true } = {}) {
  const p = [];
  const need = (cond, msg) => { if (!cond) p.push(msg); };
  need(script && typeof script === 'object', 'script is not an object');
  if (!script || typeof script !== 'object') return p;
  need(script.version === 1, 'version must be 1');
  need(/^v-[a-z0-9-]+$/.test(script.id ?? ''), 'id must look like v-some-name');
  if (script.kind === 'walkthrough') {
    p.push('kind "walkthrough" is not supported yet (deferred by the owner); use district-guide or buyer-answer');
    return p;
  }
  need(KINDS.includes(script.kind), `kind must be one of ${KINDS.join(', ')}`);
  need(script.listingId === null || script.listingId === undefined, 'listingId must be null for this kind (no property may appear)');
  need(script.title?.ar && script.title?.en, 'title needs ar and en');
  need(Array.isArray(script.lines) && script.lines.length >= 3 && script.lines.length <= 10, 'lines: 3 to 10 lines expected');
  need(script.caption?.ar && script.caption?.en, 'caption needs ar and en');
  need(Array.isArray(script.caption?.hashtags) && script.caption.hashtags.length > 0 && script.caption.hashtags.every((h) => /^#\S+$/.test(h)), 'caption.hashtags must be a non-empty list of #tags');
  for (const h of script.caption?.hashtags ?? []) {
    const f = flat(String(h).normalize('NFKC'));
    if (BONA_ID.test(f.replace(/^#/, '')) || FAL_NUMBER.test(f) || /\d{3,}/.test(f.replace(HASHTAG_YEAR, '')) || /\d+[km]\b/i.test(f) || MONEY.test(f)) p.push(`hashtag ${h}: an id, a price-like number or the FAL number`);
  }
  need(Array.isArray(script.background) && script.background.length > 0, 'background must list at least one brand backdrop');
  const v = script.voice ?? {};
  if (!policy.tts?.allowed?.includes(v.engine)) p.push(`voice.engine "${v.engine}" is not allowed (policy.tts.allowed: ${(policy.tts?.allowed ?? []).join(', ')})`);
  if (v.voiceId !== policy.tts?.voiceId) p.push(`voice.voiceId must be the policy voice (${policy.tts?.voiceId})`);
  if (v.model !== policy.tts?.model) p.push(`voice.model must be the policy model (${policy.tts?.model})`);
  if (!Array.isArray(script.lines)) return p;

  const texts = [];
  script.lines.forEach((l, i) => {
    const n = i + 1;
    need(typeof l.ar === 'string' && l.ar.trim(), `line ${n}: ar is empty`);
    need(typeof l.en === 'string' && l.en.trim(), `line ${n}: en gloss is empty`);
    if (typeof l.ar !== 'string') return;
    const speech = spokenText(l).normalize('NFKC');
    if (ANY_NUMBER.test(speech)) p.push(`line ${n}: the voice text has a digit; write the number in Arabic words in "say"`);
    if (URLISH.test(speech)) p.push(`line ${n}: the voice text has a URL; the voice never speaks one (use "say")`);
    if (NON_ARABIC_LETTER.test(speech)) p.push(`line ${n}: the voice text has Latin letters or another non-Arabic script (a URL, id or name); use "say"`);
    const shown = `${l.ar}\n${l.say ?? ''}\n${l.en ?? ''}`;
    if ((DIGIT.test(shown) || URLISH.test(shown) || AUTHORITY.test(shown)) && !(Array.isArray(l.sources) && l.sources.length)) {
      p.push(`line ${n}: has a digit, a URL or an authority name and needs a source`);
    }
    for (const s of l.sources ?? []) need(s && typeof s.ref === 'string' && typeof s.quote === 'string' && s.quote.trim(), `line ${n}: each source needs ref and quote`);
    // Pango mis-mirrors a bracket that opens a wrapped Arabic line (seen in the 2026-12-09 render:
    // the opening bracket faced away from its text). On-screen Arabic uses commas instead.
    if (/[()\[\]]/.test(l.ar)) p.push(`line ${n}: brackets in on-screen Arabic render the wrong way round after a line wrap; use a comma`);
    texts.push([`line ${n}`, l.ar], [`line ${n} say`, l.say], [`line ${n} en`, l.en]);
  });
  if (script.caption) {
    const c = `${script.caption.ar}\n${script.caption.en}`;
    if ((DIGIT.test(c) || URLISH.test(c) || AUTHORITY.test(c)) && !(Array.isArray(script.caption.sources) && script.caption.sources.length)) {
      p.push('caption: has a digit, a URL or an authority name and needs sources');
    }
    for (const s of script.caption.sources ?? []) need(s && typeof s.ref === 'string' && typeof s.quote === 'string' && s.quote.trim(), 'caption: each source needs ref and quote');
    texts.push(['caption ar', script.caption.ar], ['caption en', script.caption.en]);
  }
  if (typeof script.title?.ar === 'string' && /[()\[\]]/.test(script.title.ar)) p.push('title ar: brackets in on-screen Arabic render the wrong way round after a line wrap; use a comma');
  texts.push(['title ar', script.title?.ar], ['title en', script.title?.en]);

  for (const [where, t] of texts) {
    if (typeof t !== 'string') continue;
    const f = flat(t);
    const why = refuseText(t);
    if (why) p.push(`${where}: ${why}`);
    if (/\{\{|\}\}|\[add number before publishing\]|\[يُضاف قبل النشر\]/.test(t)) p.push(`${where}: placeholder text`);
    if (FAL_CLAIM.test(f)) p.push(`${where}: claims Bona holds a licence; the licence is the broker's (say "through its licensed broker ...")`);
    if (FAL_NUMBER.test(f) && !BROKER_NAME.test(f)) p.push(`${where}: names the FAL number without the broker's name`);
    if (BONA_ID.test(f) || /\/properties\//i.test(f)) p.push(`${where}: names a listing (id or page); this kind may not show a property`);
    if (MONEY.test(f)) p.push(`${where}: price or currency; this kind carries none`);
    if (AREA.test(f)) p.push(`${where}: a floor-area figure; this kind carries none`);
    if (AD_LICENCE_EXPLAINED.test(f)) p.push(`${where}: explains per-advert licences; that contradicts the owner's waiver (2026-10-05)`);
  }
  if (p.length === 0 || script.caption?.ar) {
    try {
      const c = composeCaption(script, policy);
      for (const lang of ['ar', 'en']) {
        const f = flat(c[lang]);
        if (FAL_CLAIM.test(f)) p.push(`composed caption ${lang}: claims Bona holds a licence`);
        if (FAL_NUMBER.test(f) && !BROKER_NAME.test(f)) p.push(`composed caption ${lang}: names the FAL number without the broker's name`);
      }
    } catch { /* a malformed policy is reported by policyProblems */ }
  }
  if (quotes) p.push(...quoteProblems(script, root));
  return p;
}

// ---------- caption ----------
/**
 * The caption that is posted and approved: the script's own words, the broker line, then the
 * AI-voice line (the last words, owner rule 2026-12-09). Hashtags travel separately.
 */
export function composeCaption(script, policy) {
  const build = (lang) => [
    script.caption[lang].trim(),
    `${policy.brokerLead[lang]} ${policy.brokerPhrase[lang]}.`,
    policy.disclosure[lang],
  ].join('\n\n');
  return { ar: build('ar'), en: build('en'), hashtags: [...script.caption.hashtags] };
}
export const captionSha256 = (caption) => sha256(canonical(caption));

// ---------- timeline ----------
export const LEAD = 0.3;
export const GAP = 0.25;
export const END_CARD = 2.5;

/**
 * Windows from the measured line durations (seconds). Caption i is on screen exactly while
 * line i plays; the first line starts after LEAD, lines are LEAD-separated by GAP, and the end
 * card follows the last line. Refuses anything outside [min, max] seconds.
 */
export function timeline(durations, { lead = LEAD, gap = GAP, endCard = END_CARD, min = 15, max = 30 } = {}) {
  if (!durations.length || durations.some((d) => !(d > 0))) throw new Error('timeline needs one positive duration per line');
  const lines = [];
  let t = lead;
  durations.forEach((d, i) => {
    lines.push({ index: i + 1, start: round3(t), end: round3(t + d) });
    t += d + (i < durations.length - 1 ? gap : 0);
  });
  const voiceEnd = round3(t);
  const total = round3(voiceEnd + endCard);
  if (total > max) {
    const longest = durations.indexOf(Math.max(...durations)) + 1;
    throw new Error(`video would be ${total.toFixed(1)} s, over ${max} s: shorten line ${longest}`);
  }
  if (total < min) throw new Error(`video would be ${total.toFixed(1)} s, under ${min} s: add or lengthen a line`);
  return { lines, voiceEnd, endCardStart: voiceEnd, total };
}
const round3 = (x) => Math.round(x * 1000) / 1000;
