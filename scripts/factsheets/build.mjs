#!/usr/bin/env node
/**
 * Fact sheets (design-bona.md §2.7, PR-5): after `npm run build`, a PDF in English and one in Arabic for each listing of
 * the public src/data/listings.json that has no brochure, printed by the machine's Chrome into
 * dist/listings/<slug>/factsheet-en.pdf and factsheet-ar.pdf. The team inbox's property picker offers such a file when
 * a HEAD on it answers (services/api/lib/property-catalog.mjs createFactsheetCheck).
 *
 *   node scripts/factsheets/build.mjs                  print into dist/ (the deploy; Chrome, photos over the network)
 *   node scripts/factsheets/build.mjs --dry-run        write the HTML of every sheet, no Chrome, no network (CI)
 *     --dist <dir>     the built site (default dist)
 *     --out <dir>      dry run: keep the HTML in <dir> (default: a temporary folder, removed at the end)
 *     --only <ids>     only these listing ids, comma separated (a local check)
 *
 * Which listings: not sold, no `brochureUrl`, not held back (BLOCKED_BROCHURES of services/api/lib/tools.mjs), not
 * withdrawn (scripts/curate/rules.mjs: its list, the review register and the intake records it catches; a register
 * that cannot be read means no sheet at all), with a valid id and slug that has a page, and not a page the site builds by hand
 * (PAGE_OVERRIDE_IDS). The data is the listings.json the site build read (after the deploy's TK sync), so the prices
 * are the published ones.
 *
 * Isolation: listing text never reaches a file path, a command line or a URL. Files are named by the validated id and
 * slug; Chrome is started with an argument array (no shell), its own temporary profile, no network (every host name
 * resolves to nothing, a dead proxy, and the page's CSP allows only file: and data:), and a time limit. Photos are
 * fetched here, by this script, only from the image addresses validate.mjs accepts (tk-storage media and thumbs over
 * https, no redirect) or read from the site's own /listings/<slug>/ and /land/ files.
 *
 * Exit status: 0 whenever it prints, whatever happens (a PDF problem must never block a site deploy; the workflow adds
 * `|| true` as well): each problem is logged with the listing id and the run goes on. A dry run exits 1 when a sheet
 * cannot be rendered (a code or data problem that CI must see). A usage error exits 2.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BLOCKED_BROCHURES } from '../../services/api/lib/tools.mjs';
import { loadRegisterWithdrawals, withdrawnAdvertising, withdrawnInboxListings } from '../curate/rules.mjs';
import { renderFactsheet, publicView, validSlug, ID_RE, LANGS, FONT_FILES, PDF_FONTS_BY_LANG } from './template.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const FONT_DIR = 'services/intake/assets/fonts';
/** Slugs that are routes of their own: src/lib/listings.ts `reservedSlugs` (kindSlug + categorySlug). Such a listing has no page. */
export const RESERVED_SLUGS = Object.freeze(['houses', 'apartments', 'land', 'buildings', 'for-sale', 'for-rent', 'off-plan', 'international']);
/** Listings whose page ListingPage.astro builds from hand-picked photos and text (the pilot): a sheet from the data would differ. */
export const PAGE_OVERRIDE_IDS = Object.freeze(['BONA-001']);
/** The image addresses scripts/curate/validate.mjs accepts (MEDIA, THUMB), and the site's own photo files. */
export const MEDIA_RE = /^https:\/\/tk-storage\.azoz\.uk\/tk-estate-media\/media\/[^/?#\\]+\/[^/?#\\]+$/;
export const THUMB_RE = /^https:\/\/tk-storage\.azoz\.uk\/tk-estate-media\/website-thumbs\/[^/?#\\]+\.webp$/;
const LOCAL_RE = /^\/(land|listings)\/[A-Za-z0-9-]+(?:\/[A-Za-z0-9-]+)?\.(jpg|webp)$/;

export const PRINT_TIMEOUT_MS = 60_000;
export const FETCH_TIMEOUT_MS = 20_000;
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
/** A photo kept as it is (no sharp): at most this big. */
export const MAX_RAW_IMAGE_BYTES = 2.5 * 1024 * 1024;
export const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const MIN_PDF_BYTES = 1024;
/** A sheet is two A4 pages (template.mjs). Another count means Chrome laid it out on other paper: not published. */
export const PDF_PAGES = 2;
/**
 * The deadline of the print run (review C2/R1): each photo fetch and each print gets at most the time left, and what would
 * pass it is not made ('time_budget'). STEP_MAX_MS is the step's hard stop: the command line ends the process then,
 * whatever still runs (sharp on a last photo, a cleanup). site.yml's job limit counts it (site-workflow.test.mjs).
 */
export const BUDGET_MS = 10 * 60_000;
export const STEP_MAX_MS = BUDGET_MS + 60_000;
export const COVER_WIDTH = 1600;
export const PHOTO_WIDTH = 900;

/**
 * The listings to make a sheet for, and why each other one is skipped.
 * @returns {{ make: object[], skip: {id: string|null, reason: string}[] }}
 */
export function selectListings(listings, { blocked = BLOCKED_BROCHURES, withdrawn = withdrawnAdvertising, overrides = PAGE_OVERRIDE_IDS } = {}) {
  const make = [];
  const skip = [];
  const slugs = new Set();
  for (const l of Array.isArray(listings) ? listings : []) {
    const id = typeof l?.id === 'string' ? l.id : null;
    const no = (reason) => skip.push({ id: id && ID_RE.test(id) ? id : null, reason });
    if (!l || typeof l !== 'object' || Array.isArray(l)) { no('not_a_listing'); continue; }
    if (!id || !ID_RE.test(id)) { no('bad_id'); continue; }
    if (!validSlug(l.slug)) { no('bad_slug'); continue; }
    if (RESERVED_SLUGS.includes(l.slug)) { no('reserved_slug'); continue; }
    if (slugs.has(l.slug)) { no('duplicate_slug'); continue; }
    slugs.add(l.slug);
    if (withdrawn(l)) { no('withdrawn'); continue; }
    if ([...blocked].includes(id)) { no('blocked'); continue; }
    if (typeof l.brochureUrl === 'string' && l.brochureUrl.trim() !== '') { no('brochure'); continue; }
    if (l.status === 'sold') { no('sold'); continue; }
    if (overrides.includes(id)) { no('page_override'); continue; }
    make.push(l);
  }
  return { make, skip };
}

/* ---- Chrome ---- */

const isExecutableFile = (p) => {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch { return false; }
};
export const CHROME_ENV = Object.freeze(['BONA_FACTSHEET_CHROME', 'CHROME_BIN', 'CHROME_PATH']);
export const CHROME_NAMES = Object.freeze(['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']);
const CHROME_FIXED = Object.freeze(['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/snap/bin/chromium']);
/** The Chrome to print with: an env var first (an absolute path), then the usual names on PATH, then the usual places; or null. */
export function findChrome({ env = process.env, isExecutable = isExecutableFile } = {}) {
  for (const k of CHROME_ENV) {
    const v = env[k];
    if (typeof v === 'string' && path.isAbsolute(v) && isExecutable(v)) return v;
  }
  const dirs = String(env.PATH ?? '').split(path.delimiter).filter((d) => d && path.isAbsolute(d));
  for (const name of CHROME_NAMES) for (const d of dirs) {
    const p = path.join(d, name);
    if (isExecutable(p)) return p;
  }
  return CHROME_FIXED.find((p) => isExecutable(p)) ?? null;
}

/** Chrome's arguments: headless print of one local page, own profile, no network, no extension, no header or footer. */
export function chromeArgs({ htmlUrl, pdfPath, profileDir, noSandbox = false }) {
  if (!String(htmlUrl).startsWith('file:///')) throw new Error('factsheets: Chrome only opens a local file');
  return [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-default-apps',
    '--disable-sync', '--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication',
    // No network: every name resolves to nothing, and anything else would go to a proxy that is not there.
    '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>',
    // The page's fonts and photos are files next to it; a file: page may read them only with this switch.
    '--allow-file-access-from-files',
    `--user-data-dir=${profileDir}`,
    '--no-pdf-header-footer', '--print-to-pdf-no-header', '--run-all-compositor-stages-before-draw', '--virtual-time-budget=15000',
    `--print-to-pdf=${pdfPath}`,
    ...(noSandbox ? ['--no-sandbox'] : []),
    htmlUrl,
  ];
}

/** Kills the process group of a child started with detached: true (Chrome's helpers with it); never another process. */
function killTree(child) {
  try {
    if (Number.isInteger(child.pid) && child.pid > 1 && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
    else child.kill('SIGKILL');
  } catch {
    try { child.kill('SIGKILL'); } catch { /* gone */ }
  }
}

/**
 * What Chrome writes when it cannot start its sandbox (no user namespaces, root, a bad setuid helper). Only such a failure
 * turns the sandbox off for the run; a timeout or a crash does not.
 */
export const SANDBOX_ERROR_RE = /no usable sandbox|without --no-sandbox|(?:setuid|suid) sandbox|sandbox helper|move to new namespace/i;

/** One print. Resolves `{ ok, reason, stderr, sandboxError }`; never rejects. */
export function printPdf({ chrome, htmlUrl, pdfPath, profileDir, noSandbox = false, timeoutMs = PRINT_TIMEOUT_MS, spawnImpl = spawn, kill = killTree, env = process.env }) {
  return new Promise((resolve) => {
    let child;
    let stderr = '';
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ...r, stderr: stderr.replace(/\s+/g, ' ').trim().slice(-300), sandboxError: !r.ok && SANDBOX_ERROR_RE.test(stderr) });
    };
    const timer = setTimeout(() => { if (child) kill(child); finish({ ok: false, reason: 'timeout' }); }, timeoutMs);
    try {
      child = spawnImpl(chrome, chromeArgs({ htmlUrl, pdfPath, profileDir, noSandbox }), {
        stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32', shell: false, env: chromeEnv(env),
      });
    } catch {
      finish({ ok: false, reason: 'spawn_error' });
      return;
    }
    child.stderr?.on?.('data', (d) => { if (stderr.length < 4096) stderr += String(d); });
    child.on('error', () => finish({ ok: false, reason: 'spawn_error' }));
    child.on('exit', (code, signal) => finish(code === 0 ? { ok: true } : { ok: false, reason: signal ? `signal_${signal}` : `exit_${code}` }));
  });
}
/** Chrome's environment: the job's, without its tokens and secrets (Chrome needs none of them). */
export function chromeEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !/TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL|AUTH/i.test(k)));
}

/**
 * What a printed file must be: a PDF of a sane size, exactly PDF_PAGES pages, that embeds the repo's fonts for its
 * language (proof that Chrome set the text with them and not with a font of the machine). `{ ok, reason, pages, fonts, otherFonts }`.
 */
export function checkPdf(buf, lang) {
  if (!Buffer.isBuffer(buf) || buf.subarray(0, 5).toString('latin1') !== '%PDF-') return { ok: false, reason: 'not_pdf' };
  if (buf.length < MIN_PDF_BYTES) return { ok: false, reason: 'too_small' };
  if (buf.length > MAX_PDF_BYTES) return { ok: false, reason: 'too_big' };
  const text = buf.toString('latin1');
  if (!text.slice(-2048).includes('%%EOF')) return { ok: false, reason: 'truncated' };
  const pages = (text.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length;
  if (pages !== PDF_PAGES) return { ok: false, reason: 'page_count', pages };
  const fonts = [...new Set([...text.matchAll(/\/BaseFont\s*\/([^\s/<>[\]()]+)/g)].map((m) => m[1].replace(/^[A-Z]{6}\+/, '')))];
  const need = PDF_FONTS_BY_LANG[lang] ?? [];
  const missing = need.filter((f) => !fonts.some((n) => n.toLowerCase().includes(f.toLowerCase())));
  if (missing.length) return { ok: false, reason: 'font_not_embedded', pages, fonts, missing };
  const ours = /montserrat|cormorant|tajawal|amiri/i;
  return { ok: true, pages, fonts, otherFonts: fonts.filter((n) => !ours.test(n)) };
}

/** The listing's own date (listedAt, YYYY-MM-DD) as a UTC day, or null: the sheet's only date (review R4). */
export function listedDate(listing) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(listing?.listedAt ?? ''));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const day = new Date(Date.UTC(y, mo - 1, d));
  return day.getUTCFullYear() === y && day.getUTCMonth() === mo - 1 && day.getUTCDate() === d ? day : null;
}

/** A PDF date string for that day, as Chrome (Skia) writes one: D:YYYYMMDDHHmmSS+00'00' (no day: 1 January 2000). */
export function pdfDate(date) {
  const d = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date(Date.UTC(2000, 0, 1));
  const p2 = (n) => String(n).padStart(2, '0');
  return `D:${String(d.getUTCFullYear()).padStart(4, '0')}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}000000+00'00'`;
}

const PDF_INFO_DATE_RE = /\/(CreationDate|ModDate)(\s*)\(([^()\\]{0,64})\)/g;
const PDF_ID_RE = /\/ID(\s*)\[(\s*<[0-9A-Fa-f]*>\s*<[0-9A-Fa-f]*>\s*)\]/g;
/**
 * The same sheet as the same bytes (review R4): Chrome writes the time of the print into the PDF's /CreationDate and
 * /ModDate (and Skia a document /ID, for PDF/A only). The dates become the listing's day and the ID zeros, each value at
 * its own length, so every byte offset of the file (xref, startxref) stays right. A file this cannot keep at its length
 * is returned as Chrome wrote it.
 */
export function stablePdf(buf, date) {
  if (!Buffer.isBuffer(buf)) return buf;
  const text = buf.toString('latin1');
  const fixed = pdfDate(date);
  const out = text
    .replace(PDF_INFO_DATE_RE, (m, key, sp, value) => `/${key}${sp}(${value.length === fixed.length ? fixed : value.replace(/[0-9]/g, '0')})`)
    .replace(PDF_ID_RE, (m, sp, inner) => `/ID${sp}[${inner.replace(/[0-9A-Fa-f]/g, '0')}]`);
  return out.length === text.length ? Buffer.from(out, 'latin1') : buf;
}

/* ---- Photos ---- */

/**
 * Where each photo of a listing may come from, best first: up to 5 (the cover and 4), in the listing's order. The cover
 * wants the big file, the others the thumbnail. Only the addresses validate.mjs accepts; a site-local file must be under
 * this listing's own folder or /land/.
 * @returns {{ index: number, focus: object|null, sources: ({kind:'remote', url:string}|{kind:'local', rel:string})[] }[]}
 */
export function photoPlan(listing) {
  const v = publicView(listing);
  const out = [];
  for (const [index, img] of (v.images ?? []).entries()) {
    if (out.length >= 5) break;
    const order = out.length === 0 ? [img.src, img.thumb] : [img.thumb, img.src];
    const sources = [];
    for (const u of order) {
      if (typeof u !== 'string' || !u) continue;
      if (MEDIA_RE.test(u) || THUMB_RE.test(u)) sources.push({ kind: 'remote', url: u });
      else if (LOCAL_RE.test(u) && (u.startsWith('/land/') || u.startsWith(`/listings/${v.slug}/`))) sources.push({ kind: 'local', rel: u });
    }
    if (sources.length) out.push({ index, focus: img.focus ?? null, sources });
  }
  return out;
}

/** The type of an image from its first bytes (jpeg, png, webp), or null. */
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

/**
 * One photo over https (only MEDIA_RE / THUMB_RE addresses; no redirect, a time limit, a size cap), or null. Every
 * refused answer is aborted, so no connection outlives the check (review C1/R2).
 */
export async function fetchImage(url, { fetchImpl = globalThis.fetch, timeoutMs = FETCH_TIMEOUT_MS, maxBytes = MAX_IMAGE_BYTES, onTimeout } = {}) {
  if (!(MEDIA_RE.test(url) || THUMB_RE.test(url))) return null;
  const ac = new AbortController();
  const timer = setTimeout(() => { onTimeout?.(); ac.abort(); }, timeoutMs);
  let got = null;
  try {
    const res = await fetchImpl(url, { redirect: 'error', signal: ac.signal, headers: { accept: 'image/webp,image/jpeg,image/png' } });
    if (!res?.ok || res.status !== 200) return null;
    const type = String(res.headers?.get?.('content-type') ?? '').toLowerCase().split(';')[0].trim();
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) return null;
    const declared = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) return null;
    const chunks = [];
    let size = 0;
    if (res.body?.getReader) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) { ac.abort(); return null; }
        chunks.push(Buffer.from(value));
      }
    } else {
      const b = Buffer.from(await res.arrayBuffer());
      if (b.length > maxBytes) return null;
      chunks.push(b);
    }
    const buf = Buffer.concat(chunks);
    got = sniffImage(buf) ? buf : null;
    return got;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (!got) ac.abort();
  }
}

/** A site-local photo file (dist first, then public), never through a link and never outside those folders; or null. */
export function readLocalImage(rel, { distDir, publicDir }) {
  if (!LOCAL_RE.test(rel)) return null;
  for (const base of [distDir, publicDir]) {
    if (!base) continue;
    const abs = path.resolve(base, `.${rel}`);
    const inside = path.relative(path.resolve(base), abs);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) continue;
    try {
      const st = fs.lstatSync(abs);
      if (!st.isFile() || st.size > MAX_IMAGE_BYTES) continue;
      const buf = fs.readFileSync(abs);
      if (sniffImage(buf)) return buf;
    } catch { /* not there */ }
  }
  return null;
}

/** A photo made small enough for the sheet: a JPEG `width` wide with sharp; without sharp, the file as it is when small. */
export async function shrinkImage(buf, { width, sharp = null }) {
  if (sharp) {
    try {
      const out = await sharp(buf, { limitInputPixels: 100_000_000, failOn: 'error' }).rotate()
        .resize({ width, withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
      return { buf: out, ext: 'jpg' };
    } catch { return null; }
  }
  const ext = sniffImage(buf);
  return ext && buf.length <= MAX_RAW_IMAGE_BYTES ? { buf, ext } : null;
}

const timeBudget = () => Object.assign(new Error('time_budget'), { code: 'time_budget' });

/**
 * The photos of one listing as files in `imgDir`: `[{ url, focus }]` (file: URLs), the cover first. Each fetch gets at
 * most `timeLeft()`; with no time left it throws an error with code 'time_budget'.
 */
export async function collectPhotos(listing, { imgDir, distDir, publicDir, fetchImpl, sharp, fetchTimeoutMs = FETCH_TIMEOUT_MS, timeLeft = () => Infinity }) {
  const out = [];
  for (const p of photoPlan(listing)) {
    for (const src of p.sources) {
      const window = Math.min(fetchTimeoutMs, timeLeft());
      if (!(window > 0)) throw timeBudget();
      let ranOut = false;
      const raw = src.kind === 'remote'
        ? await fetchImage(src.url, { fetchImpl, timeoutMs: window, onTimeout: () => { ranOut = true; } })
        : readLocalImage(src.rel, { distDir, publicDir });
      // A window cut to the time left that runs out IS the deadline, even when its timer ended a moment before the clock
      // got there (a timer counts from the event loop's last tick; flaky bona run 210). The fetch's own limit is not.
      if (!raw && ranOut && window < fetchTimeoutMs) throw timeBudget();
      if (!raw) continue;
      if (!(timeLeft() > 0)) throw timeBudget();
      const small = await shrinkImage(raw, { width: out.length === 0 ? COVER_WIDTH : PHOTO_WIDTH, sharp });
      if (!small) continue;
      const file = path.join(imgDir, `${listing.id}-${p.index}.${small.ext}`);
      fs.writeFileSync(file, small.buf);
      out.push({ url: pathToFileURL(file).href, focus: p.focus });
      break;
    }
  }
  return out;
}

/* ---- The run ---- */

export function parseArgs(argv) {
  const o = { dryRun: false, dist: 'dist', out: null, only: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => {
      const v = argv[i + 1];
      if (typeof v !== 'string' || v === '' || v.startsWith('--')) throw new Error(`${a} needs a value`);
      i += 1;
      return v;
    };
    if (a === '--dry-run') o.dryRun = true;
    else if (a === '--dist') o.dist = value();
    else if (a === '--out') o.out = value();
    else if (a === '--only') {
      o.only = value().split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
      if (!o.only.length || o.only.some((id) => !ID_RE.test(id))) throw new Error('--only takes listing ids such as BONA-005,BONA-W003');
    } else throw new Error(`unknown option ${a} (--dry-run, --dist <dir>, --out <dir>, --only <ids>)`);
  }
  return o;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** The font URLs of the template (file: URLs of the repo's fonts); throws when one is missing. */
export function fontUrls(root) {
  return Object.fromEntries(Object.entries(FONT_FILES).map(([key, file]) => {
    const abs = path.join(root, FONT_DIR, file);
    if (!fs.statSync(abs).isFile()) throw new Error(`font ${file} missing`);
    return [key, pathToFileURL(abs).href];
  }));
}

/** Writes `buf` to dist/listings/<slug>/<name> through a temporary name; refuses a linked or outside folder. */
export function writeIntoDist(distDir, slug, name, buf) {
  if (!validSlug(slug) || !/^factsheet-(en|ar)\.pdf$/.test(name)) throw new Error('bad name');
  const listingsDir = path.join(distDir, 'listings');
  const dir = path.join(listingsDir, slug);
  fs.mkdirSync(dir, { recursive: true });
  for (const d of [listingsDir, dir]) if (!fs.lstatSync(d).isDirectory()) throw new Error('not a folder');
  const real = fs.realpathSync(dir);
  const rel = path.relative(fs.realpathSync(distDir), real);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('outside dist');
  const dest = path.join(real, name);
  const tmp = `${dest}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, buf, { flag: 'w', mode: 0o644 });
  fs.renameSync(tmp, dest);
  return dest;
}

/**
 * The whole run. Every outside thing comes in, so a test runs it with fakes.
 * @returns {Promise<{ exitCode: number, made: {id,lang,bytes}[], failed: {id,lang,reason}[], skipped: {id,reason}[] }>}
 */
export async function run({
  argv = process.argv.slice(2), env = process.env, root = ROOT, now = () => Date.now(), fetchImpl = globalThis.fetch,
  spawnImpl = spawn, kill = killTree, loadSharp = defaultSharp, findChromeImpl = findChrome, log = defaultLog,
  printTimeoutMs = PRINT_TIMEOUT_MS, fetchTimeoutMs = FETCH_TIMEOUT_MS, budgetMs = BUDGET_MS,
  isRoot = () => typeof process.getuid === 'function' && process.getuid() === 0,
} = {}) {
  const made = [];
  const failed = [];
  let skipped = [];
  let opts;
  try { opts = parseArgs(argv); } catch (e) {
    log({ evt: 'factsheet.usage', error: e.message });
    return { exitCode: 2, made, failed, skipped };
  }
  const annotate = env.GITHUB_ACTIONS === 'true';
  const warn = (msg) => { if (annotate) log(`::warning title=Fact sheets::${msg}`); };
  const started = now();
  let work = null;
  let ownWork = false;
  try {
    const listings = readJson(path.join(root, 'src/data/listings.json'));
    const site = readJson(path.join(root, 'src/data/site.json'));
    const fonts = fontUrls(root);
    let logoSvg = '';
    try { logoSvg = fs.readFileSync(path.join(root, 'public/logo.svg'), 'utf8'); } catch { /* the template falls back to the name */ }
    // The withdrawals the dist test reads (test/withdrawn-advertising.test.mjs): the rules' list, the review register's
    // flags and the intake records they catch. A register or record that cannot be read throws: then no sheet at all.
    const flagged = loadRegisterWithdrawals(root);
    const withdrawals = [...flagged, ...withdrawnInboxListings(root, flagged)];
    const sel = selectListings(listings, { withdrawn: (l) => withdrawnAdvertising(l, withdrawals) });
    skipped = sel.skip;
    const make = opts.only ? sel.make.filter((l) => opts.only.includes(l.id)) : sel.make;
    for (const s of skipped) log({ evt: 'factsheet.skip', id: s.id, reason: s.reason });

    if (opts.dryRun) {
      const out = opts.out ? path.resolve(opts.out) : fs.mkdtempSync(path.join(os.tmpdir(), 'bona-factsheets-dry-'));
      ownWork = !opts.out;
      work = out;
      fs.mkdirSync(out, { recursive: true });
      for (const l of make) {
        const plan = photoPlan(l);
        if ((l.images?.length ?? 0) > 0 && plan.length === 0) log({ evt: 'factsheet.no_photo_source', id: l.id });
        const photos = plan.map((p) => ({ url: pathToFileURL(path.join(out, 'img', `${l.id}-${p.index}.jpg`)).href, focus: p.focus }));
        for (const lang of LANGS) {
          try {
            const { html } = renderFactsheet({ listing: l, lang, site, assets: { fonts, logoSvg, photos }, date: listedDate(l) });
            fs.writeFileSync(path.join(out, `${l.slug}-${lang}.html`), html);
            made.push({ id: l.id, lang, bytes: Buffer.byteLength(html) });
          } catch (e) {
            failed.push({ id: l.id, lang, reason: 'render_error' });
            log({ evt: 'factsheet.fail', id: l.id, lang, reason: 'render_error', error: String(e?.message ?? e).slice(0, 200) });
          }
        }
      }
      log({ evt: 'factsheet.dry_run', made: made.length, failed: failed.length, skipped: skipped.length, out: opts.out ? out : '(temporary)' });
      return { exitCode: failed.length ? 1 : 0, made, failed, skipped };
    }

    const distDir = path.resolve(root, opts.dist);
    if (!fs.existsSync(path.join(distDir, 'index.html'))) {
      log({ evt: 'factsheet.no_dist', dist: opts.dist });
      warn(`no built site in ${opts.dist}: no fact sheet made`);
      return { exitCode: 0, made, failed, skipped };
    }
    const chrome = findChromeImpl({ env });
    if (!chrome) {
      log({ evt: 'factsheet.no_chrome', listings: make.length });
      warn(`no Chrome found (set BONA_FACTSHEET_CHROME): no fact sheet made for ${make.length} listings`);
      return { exitCode: 0, made, failed, skipped };
    }
    const sharp = await loadSharp();
    if (!sharp) log({ evt: 'factsheet.no_sharp' });
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-factsheets-'));
    ownWork = true;
    const imgDir = path.join(work, 'img');
    const htmlDir = path.join(work, 'html');
    const pdfDir = path.join(work, 'pdf');
    const profileDir = path.join(work, 'profile');
    for (const d of [imgDir, htmlDir, pdfDir, profileDir]) fs.mkdirSync(d, { recursive: true });
    // Chrome refuses its sandbox as root (our CI job), and some machines forbid it; then a print fails with a sandbox
    // error, is printed again without the sandbox once, and the run goes on without it. Any other failure keeps it on.
    let noSandbox = isRoot() === true;
    let sandboxRetried = false;
    const fail = (id, lang, reason, extra = {}) => {
      failed.push({ id, lang, reason });
      log({ evt: 'factsheet.fail', id, lang, reason, ...extra });
      warn(`${id} ${lang}: ${reason}`);
    };

    // The hard deadline (review C2/R1): nothing starts after it, and every wait before it is cut to the time left. A wait
    // cut to the time left that runs out IS the deadline, even when its timer ended a moment before `now()` got there (a
    // timer counts from the event loop's last tick, which on a loaded runner is some ms back; flaky bona run 210): `over`
    // then ends the time left for good, so no later check races the clock.
    const deadline = started + budgetMs;
    let over = false;
    const left = () => (over ? 0 : deadline - now());
    for (const l of make) {
      if (!(left() > 0)) { fail(l.id, null, 'time_budget'); continue; }
      let photos = [];
      try {
        photos = await collectPhotos(l, { imgDir, distDir, publicDir: path.join(root, 'public'), fetchImpl, sharp, fetchTimeoutMs, timeLeft: left });
      } catch (e) {
        if (e?.code === 'time_budget') { over = true; fail(l.id, null, 'time_budget'); continue; }
        photos = [];
      }
      if (photoPlan(l).length > 0 && photos.length === 0) { fail(l.id, null, 'photos_unavailable'); continue; }
      const listed = listedDate(l);
      for (const lang of LANGS) {
        const base = `${l.slug}-${lang}`;
        const htmlFile = path.join(htmlDir, `${base}.html`);
        const pdfFile = path.join(pdfDir, `${base}.pdf`);
        try {
          const { html } = renderFactsheet({ listing: l, lang, site, assets: { fonts, logoSvg, photos }, date: listed });
          fs.writeFileSync(htmlFile, html);
        } catch (e) { fail(l.id, lang, 'render_error', { error: String(e?.message ?? e).slice(0, 200) }); continue; }
        const htmlUrl = pathToFileURL(htmlFile).href;
        if (!(left() > 0)) { fail(l.id, lang, 'time_budget'); continue; }
        const print = async (sandboxOff) => {
          const wait = Math.min(printTimeoutMs, left());
          const res = await printPdf({ chrome, htmlUrl, pdfPath: pdfFile, profileDir, noSandbox: sandboxOff, timeoutMs: Math.max(1, wait), spawnImpl, kill, env });
          if (!res.ok && res.reason === 'timeout' && wait < printTimeoutMs) over = true;
          return res;
        };
        let r = await print(noSandbox);
        if (!r.ok && r.sandboxError && !noSandbox && !sandboxRetried && left() > 0) {
          sandboxRetried = true;
          const again = await print(true);
          if (again.ok) { noSandbox = true; log({ evt: 'factsheet.no_sandbox', first: r.reason }); }
          r = again.ok ? again : r;
        }
        if (!r.ok && r.reason === 'timeout' && !(left() > 0)) r = { ...r, reason: 'time_budget' };
        if (!r.ok) { fail(l.id, lang, r.reason, { chrome: r.stderr }); continue; }
        let buf;
        try { buf = stablePdf(fs.readFileSync(pdfFile), listed); } catch { fail(l.id, lang, 'no_file'); continue; }
        const check = checkPdf(buf, lang);
        if (!check.ok) { fail(l.id, lang, check.reason, { fonts: check.fonts ?? [] }); continue; }
        if (check.otherFonts?.length) log({ evt: 'factsheet.other_fonts', id: l.id, lang, fonts: check.otherFonts });
        try {
          writeIntoDist(distDir, l.slug, `factsheet-${lang}.pdf`, buf);
        } catch (e) { fail(l.id, lang, 'write_error', { error: String(e?.message ?? e).slice(0, 200) }); continue; }
        made.push({ id: l.id, lang, bytes: buf.length });
        log({ evt: 'factsheet.made', id: l.id, lang, bytes: buf.length, pages: check.pages, photos: photos.length });
      }
    }
    log({ evt: 'factsheet.done', made: made.length, failed: failed.length, skipped: skipped.length, ms: now() - started });
    if (annotate) log(`::notice title=Fact sheets::${made.length} made, ${failed.length} failed, ${skipped.length} listings skipped`);
    return { exitCode: 0, made, failed, skipped };
  } catch (e) {
    log({ evt: 'factsheet.error', error: String(e?.message ?? e).slice(0, 300) });
    warn(`stopped: ${String(e?.message ?? e).slice(0, 200)}`);
    return { exitCode: opts?.dryRun ? 1 : 0, made, failed, skipped };
  } finally {
    if (ownWork && work) {
      try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* the runner is thrown away */ }
    }
  }
}

async function defaultSharp() {
  try { return (await import('sharp')).default; } catch { return null; }
}
function defaultLog(line) {
  process.stdout.write(`${typeof line === 'string' ? line : JSON.stringify(line)}\n`);
}

/**
 * The command line: the run, then the process ends at once with its code (review C1/R2): a connection, a timer or a
 * Chrome helper left open cannot keep the deploy step alive. The summary line is written before (stdout to a pipe or a
 * file is synchronous on Linux).
 */
export async function cli({ argv = process.argv.slice(2), exit = (code) => process.exit(code), runImpl = run, hardStopMs = STEP_MAX_MS, log = defaultLog } = {}) {
  // The step's hard stop (review C2/R1): whatever still runs then, the process ends (a real run with 0, a dry run with 1).
  const hardStop = setTimeout(() => {
    log({ evt: 'factsheet.hard_stop', ms: hardStopMs });
    exit(argv.includes('--dry-run') ? 1 : 0);
  }, hardStopMs);
  hardStop.unref?.();
  try {
    const r = await runImpl({ argv });
    exit(r.exitCode);
    return r.exitCode;
  } finally {
    clearTimeout(hardStop);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Nothing may end the run with an error status but a dry run or a usage error (see the header).
  const dry = process.argv.includes('--dry-run');
  process.on('uncaughtException', (e) => { defaultLog({ evt: 'factsheet.crash', error: String(e?.message ?? e).slice(0, 300) }); process.exit(dry ? 1 : 0); });
  process.on('unhandledRejection', (e) => { defaultLog({ evt: 'factsheet.crash', error: String(e?.message ?? e).slice(0, 300) }); process.exit(dry ? 1 : 0); });
  await cli();
}
