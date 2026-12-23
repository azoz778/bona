// scripts/factsheets/build.mjs: which listings get a fact sheet, how Chrome is found and started, where photos may come
// from, what a printed file must be, and that the run never fails a site deploy. Chrome, the network and sharp are fakes:
// nothing here starts a browser or opens a connection. Fixture trees live in a temporary folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  selectListings, findChrome, chromeArgs, chromeEnv, printPdf, checkPdf, photoPlan, fetchImage, readLocalImage, sniffImage, shrinkImage, collectPhotos,
  parseArgs, run, cli, writeIntoDist, BUDGET_MS, STEP_MAX_MS, stablePdf, listedDate, pdfDate, RESERVED_SLUGS, PAGE_OVERRIDE_IDS, CHROME_ENV, FONT_DIR, MAX_PDF_BYTES, PDF_PAGES, SANDBOX_ERROR_RE,
} from '../factsheets/build.mjs';
import { FONT_FILES } from '../factsheets/template.mjs';
import { BLOCKED_BROCHURES } from '../../services/api/lib/tools.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);
const MEDIA = (n) => `https://tk-storage.azoz.uk/tk-estate-media/media/test-folder/photo-${n}.jpg`;
const THUMB = (n) => `https://tk-storage.azoz.uk/tk-estate-media/website-thumbs/photo-${n}.webp`;

function mk(id, over = {}) {
  const n = id.replace(/\D/g, '');
  return {
    id, slug: `test-home-${n}`, status: 'available', category: 'buy', type: 'villa', kind: 'house',
    title: { en: `Test Home ${n}`, ar: `منزل تجريبي ${n}` },
    location: { district: { en: 'Test District', ar: 'حي التجربة' }, city: { en: 'Jeddah', ar: 'جدة' }, country: { en: 'Saudi Arabia', ar: 'السعودية' } },
    price: { amount: 1000000, currency: 'SAR', from: false, period: null, onRequest: false },
    specs: { beds: 3, baths: 2 }, images: [], description: { en: 'A test home.', ar: 'منزل للاختبار.' },
    highlights: { en: [], ar: [] }, brochureUrl: null, licence: null, project: null, unit: null,
    ...over,
  };
}
/** A PDF as Chrome writes one, as far as checkPdf reads it: header, pages, embedded fonts, end marker. */
function fakePdf(fonts, { pages = 2, size = 3000 } = {}) {
  const body = [
    '%PDF-1.4',
    ...Array.from({ length: pages }, (_, i) => `${i + 3} 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj`),
    '2 0 obj\n<< /Type /Pages /Count 2 >>\nendobj',
    ...fonts.map((f, i) => `${i + 10} 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /AAAAA${String.fromCharCode(65 + i)}+${f} >>\nendobj`),
  ].join('\n');
  return Buffer.from(`${body}\n${' '.repeat(Math.max(0, size - body.length))}\n%%EOF\n`, 'latin1');
}
const PDF_FONTS = { en: ['Montserrat-Regular', 'Montserrat-SemiBold', 'CormorantGaramond-Medium'], ar: ['Tajawal-Regular', 'Amiri-Regular', 'Montserrat-Regular'] };

function tmpdir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'factsheets-build-test-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}
/** A repo-shaped tree: listings, site, logo, fonts (tiny stand-ins), a built dist, and site-local photos. */
function fixture(t, listings, { site = {}, dist = true } = {}) {
  const root = tmpdir(t);
  const w = (rel, data) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), data); };
  w('src/data/listings.json', JSON.stringify(listings));
  w('src/data/site.json', JSON.stringify({
    name: 'Bona', nameAr: 'بونا', legalName: 'Bona Real Estate', url: 'https://example.test', email: 'info@example.test',
    phone: { e164: '+966500000001', display: '+966 50 000 0001' }, whatsapp: { display: '+966 50 000 0001' },
    licences: { fal: '1000000001' }, advertiser: { name: { en: 'Test Broker', ar: 'وسيط' }, fal: '1000000002' }, ...site,
  }));
  w('public/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0h1v1H0z"/></svg>');
  for (const f of Object.values(FONT_FILES)) w(path.join(FONT_DIR, f), 'not a real font');
  if (dist) w('dist/index.html', '<!doctype html>');
  return root;
}
/** A Chrome stand-in: writes what `decide(args)` says to the --print-to-pdf path, then exits. */
function fakeChrome(decide = () => ({})) {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.pid = 999_999_999;
    child.stderr = new EventEmitter();
    const out = args.find((a) => a.startsWith('--print-to-pdf='))?.slice('--print-to-pdf='.length);
    const lang = /-ar\.html$/.test(args.at(-1)) ? 'ar' : 'en';
    const d = { code: 0, pdf: fakePdf(PDF_FONTS[lang]), ...decide(args, lang) };
    if (!d.hang) {
      setImmediate(() => {
        if (d.pdf && out) fs.writeFileSync(out, d.pdf);
        if (d.stderr) child.stderr.emit('data', d.stderr);
        child.emit('exit', d.code, null);
      });
    }
    return child;
  };
  return { spawnImpl, calls };
}
const imageFetch = (map) => async (url, init) => {
  assert.equal(init.redirect, 'error', 'a photo is never fetched through a redirect');
  const hit = map[url];
  if (!hit) return new Response('no', { status: 404, headers: { 'content-type': 'text/plain' } });
  return new Response(hit.body ?? JPEG, { status: hit.status ?? 200, headers: { 'content-type': hit.type ?? 'image/jpeg' } });
};
const noFetch = async () => { throw new Error('no network in this test'); };
const quiet = () => {};
const baseRun = (root, over = {}) => ({
  root, env: {}, log: quiet, fetchImpl: noFetch, loadSharp: async () => null, isRoot: () => false, findChromeImpl: () => '/opt/test/chrome', ...over,
});

test('selectListings: a sheet only for a listing with no brochure that has a page; each other one with its reason', () => {
  const rows = [
    mk('BONA-901'),
    mk('BONA-902', { brochureUrl: 'https://bona-real-estate.com/listings/x/brochure.pdf' }),
    mk('BONA-W011'),
    mk('BONA-903', { status: 'sold' }),
    mk('BONA-904', { slug: '../etc' }),
    mk('BONA-905', { slug: 'houses' }),
    mk('BONA-906', { slug: 'test-home-901' }),
    mk('X-1'),
    null,
    mk('BONA-001'),
    mk('BONA-907'),
    mk('BONA-908', { status: 'reserved' }),
    mk('BONA-909', { brochureUrl: '' }),
  ];
  const { make, skip } = selectListings(rows, { withdrawn: (l) => (l.id === 'BONA-907' ? { id: l.id } : null) });
  assert.deepEqual(make.map((l) => l.id), ['BONA-901', 'BONA-908', 'BONA-909']);
  assert.deepEqual(skip, [
    { id: 'BONA-902', reason: 'brochure' }, { id: 'BONA-W011', reason: 'blocked' }, { id: 'BONA-903', reason: 'sold' },
    { id: 'BONA-904', reason: 'bad_slug' }, { id: 'BONA-905', reason: 'reserved_slug' }, { id: 'BONA-906', reason: 'duplicate_slug' },
    { id: null, reason: 'bad_id' }, { id: null, reason: 'not_a_listing' }, { id: 'BONA-001', reason: 'page_override' },
    { id: 'BONA-907', reason: 'withdrawn' },
  ]);
  // The held-back brochures are the API's own list, and a held one gets no fact sheet even without its brochure.
  for (const id of BLOCKED_BROCHURES) assert.equal(selectListings([mk(id)]).skip[0].reason, 'blocked', id);
  // The real withdrawal records (rules.mjs) are the default.
  assert.equal(selectListings([mk('BONA-W009')]).skip[0].reason, 'withdrawn');
});

test('the real listings.json: every listing is made or skipped; made = no brochure, not held, not sold', () => {
  const listings = JSON.parse(fs.readFileSync(path.join(REPO, 'src/data/listings.json'), 'utf8'));
  const { make, skip } = selectListings(listings);
  assert.equal(make.length + skip.length, listings.length);
  for (const l of make) {
    assert.ok(!l.brochureUrl, `${l.id}: has a brochure`);
    assert.ok(!BLOCKED_BROCHURES.includes(l.id) && l.status !== 'sold', l.id);
  }
  for (const l of listings) {
    if (!l.brochureUrl && !BLOCKED_BROCHURES.includes(l.id) && l.status !== 'sold') assert.ok(make.includes(l), `${l.id} should get a sheet`);
  }
});

test('RESERVED_SLUGS and PAGE_OVERRIDE_IDS follow the site source (listings.ts, ListingPage.astro)', () => {
  const lib = fs.readFileSync(path.join(REPO, 'src/lib/listings.ts'), 'utf8');
  const kindSlug = lib.match(/export const kindSlug[^{]*\{([^}]*)\}/)[1];
  const categorySlug = lib.match(/export const categorySlug[^{]*\{([^}]*)\}/)[1];
  const values = [...`${kindSlug},${categorySlug}`.matchAll(/:\s*'([a-z-]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...values].sort(), [...RESERVED_SLUGS].sort());
  assert.match(lib, /reservedSlugs = new Set<string>\(\[\.\.\.Object\.values\(kindSlug\), \.\.\.Object\.values\(categorySlug\)\]\)/);
  const page = fs.readFileSync(path.join(REPO, 'src/components/pages/ListingPage.astro'), 'utf8');
  assert.deepEqual([...page.matchAll(/sourceListing\.id === '([^']+)'/g)].map((m) => m[1]), [...PAGE_OVERRIDE_IDS]);
});

test('findChrome: an env var first (absolute paths only), then the usual names on PATH, then the usual places, else null', () => {
  const exe = (list) => (p) => list.includes(p);
  assert.deepEqual(CHROME_ENV, ['BONA_FACTSHEET_CHROME', 'CHROME_BIN', 'CHROME_PATH']);
  assert.equal(findChrome({ env: { BONA_FACTSHEET_CHROME: '/x/chrome', CHROME_BIN: '/y/chrome', PATH: '/usr/bin' }, isExecutable: exe(['/x/chrome', '/y/chrome', '/usr/bin/google-chrome']) }), '/x/chrome');
  assert.equal(findChrome({ env: { BONA_FACTSHEET_CHROME: 'chrome', CHROME_BIN: '/y/chrome' }, isExecutable: exe(['chrome', '/y/chrome']) }), '/y/chrome', 'a relative path is not looked up');
  assert.equal(findChrome({ env: { PATH: ['/a', 'rel', '/usr/bin'].join(path.delimiter) }, isExecutable: exe(['/usr/bin/chromium', '/usr/bin/google-chrome', 'rel/google-chrome-stable']) }), '/usr/bin/google-chrome');
  assert.equal(findChrome({ env: { PATH: '/a' }, isExecutable: exe(['/opt/google/chrome/chrome']) }), '/opt/google/chrome/chrome');
  assert.equal(findChrome({ env: { PATH: '/a' }, isExecutable: () => false }), null);
});

test('chromeArgs: one argument array (no shell), own profile, no network, no header, the local page last', () => {
  const args = chromeArgs({ htmlUrl: 'file:///w/html/a%20b-en.html', pdfPath: '/w/pdf/a b"; rm -x.pdf', profileDir: '/w/profile' });
  assert.ok(args.includes('--print-to-pdf=/w/pdf/a b"; rm -x.pdf'), 'a path with spaces and quotes stays one argument');
  for (const a of ['--headless=new', '--user-data-dir=/w/profile', '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9',
    '--proxy-bypass-list=<-loopback>', '--allow-file-access-from-files', '--no-pdf-header-footer', '--disable-extensions']) assert.ok(args.includes(a), a);
  assert.equal(args.at(-1), 'file:///w/html/a%20b-en.html');
  assert.equal(args.includes('--no-sandbox'), false);
  assert.ok(chromeArgs({ htmlUrl: 'file:///a.html', pdfPath: '/p', profileDir: '/d', noSandbox: true }).includes('--no-sandbox'));
  assert.ok(!args.some((a) => /remote-debugging|--user-agent|--load-extension/.test(a)));
  assert.throws(() => chromeArgs({ htmlUrl: 'https://example.test/', pdfPath: '/p', profileDir: '/d' }), /local file/);
  assert.deepEqual(Object.keys(chromeEnv({ PATH: '/bin', GITHUB_TOKEN: 'x', FORGEJO_TOKEN: 'x', BONA_SITE_KUMA_PUSH_URL: 'k', NPM_AUTH: 'a', MY_SECRET: 's', API_KEY: 'k', HOME: '/h' })).sort(),
    ['BONA_SITE_KUMA_PUSH_URL', 'HOME', 'PATH'].sort());
});

test('printPdf: ok on exit 0; the reason on a failure, a spawn error or a hang (the process group is killed)', async () => {
  const base = { chrome: '/c', htmlUrl: 'file:///a-en.html', pdfPath: '/p.pdf', profileDir: '/d' };
  const ok = fakeChrome(() => ({ pdf: null }));
  assert.deepEqual(await printPdf({ ...base, spawnImpl: ok.spawnImpl, env: { PATH: '/bin', GITHUB_TOKEN: 't' } }), { ok: true, stderr: '', sandboxError: false });
  assert.equal(ok.calls[0].opts.shell, false);
  assert.equal('GITHUB_TOKEN' in ok.calls[0].opts.env, false, 'no job token for Chrome');
  const bad = fakeChrome(() => ({ code: 1, pdf: null, stderr: 'boom' }));
  assert.deepEqual(await printPdf({ ...base, spawnImpl: bad.spawnImpl }), { ok: false, reason: 'exit_1', stderr: 'boom', sandboxError: false });
  const sb = fakeChrome(() => ({ code: 1, pdf: null, stderr: '[0101/000000.000:FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox! Update your kernel' }));
  assert.equal((await printPdf({ ...base, spawnImpl: sb.spawnImpl })).sandboxError, true);
  assert.equal(SANDBOX_ERROR_RE.test('Running as root without --no-sandbox is not supported.'), true);
  assert.equal(SANDBOX_ERROR_RE.test('GPU process exited unexpectedly'), false);
  assert.equal((await printPdf({ ...base, spawnImpl: () => { throw new Error('ENOENT'); } })).reason, 'spawn_error');
  const errChild = () => { const c = new EventEmitter(); c.stderr = new EventEmitter(); setImmediate(() => c.emit('error', new Error('x'))); return c; };
  assert.equal((await printPdf({ ...base, spawnImpl: errChild })).reason, 'spawn_error');
  const hang = fakeChrome(() => ({ hang: true }));
  let killed = 0;
  const r = await printPdf({ ...base, spawnImpl: hang.spawnImpl, timeoutMs: 20, kill: () => { killed += 1; } });
  assert.equal(r.reason, 'timeout');
  assert.equal(killed, 1);
});

test('checkPdf: a PDF of sane size with the repo\'s fonts for its language; anything else is refused with a reason', () => {
  const en = checkPdf(fakePdf(PDF_FONTS.en), 'en');
  assert.equal(en.ok, true);
  assert.equal(en.pages, 2);
  assert.deepEqual(en.otherFonts, []);
  assert.equal(checkPdf(fakePdf(PDF_FONTS.ar), 'ar').ok, true);
  assert.equal(checkPdf(fakePdf(['DejaVuSans', 'Montserrat-Regular']), 'ar').reason, 'font_not_embedded', 'Arabic set in a font of the machine');
  assert.equal(checkPdf(fakePdf(['Montserrat-Regular']), 'en').reason, 'font_not_embedded', 'no display face');
  assert.deepEqual(checkPdf(fakePdf([...PDF_FONTS.en, 'NotoColorEmoji']), 'en').otherFonts, ['NotoColorEmoji']);
  assert.equal(checkPdf(Buffer.from('<html>not a pdf</html>'), 'en').reason, 'not_pdf');
  assert.equal(checkPdf(Buffer.from('%PDF-1.4\n%%EOF\n'), 'en').reason, 'too_small');
  assert.equal(checkPdf(fakePdf(PDF_FONTS.en).subarray(0, 2000), 'en').reason, 'truncated');
  assert.equal(checkPdf(fakePdf(PDF_FONTS.en, { size: MAX_PDF_BYTES + 10 }), 'en').reason, 'too_big');
  assert.equal(checkPdf('not a buffer', 'en').reason, 'not_pdf');
  // Exactly two pages (review R3/C8): a sheet laid out on other paper spills over and is not published.
  assert.deepEqual(checkPdf(fakePdf(PDF_FONTS.en, { pages: 3 }), 'en'), { ok: false, reason: 'page_count', pages: 3 });
  assert.equal(checkPdf(fakePdf(PDF_FONTS.ar, { pages: 1 }), 'ar').reason, 'page_count');
  assert.equal(PDF_PAGES, 2);
});

test('photos: only the addresses validate.mjs accepts, or this listing\'s own site files; the cover prefers the big file', () => {
  const l = mk('BONA-910', {
    images: [
      { src: MEDIA(1), thumb: THUMB(1), focus: { x: 0.3, y: 0.7 } },
      { src: MEDIA(2), thumb: THUMB(2) },
      { src: 'https://evil.test/a.jpg', thumb: 'http://tk-storage.azoz.uk/tk-estate-media/website-thumbs/a.webp' },
      { src: 'https://tk-storage.azoz.uk/tk-estate-media/media/x/../../a.jpg', thumb: null },
      { src: '/listings/test-home-910/03.jpg', thumb: '/listings/test-home-910/03-thumb.webp' },
      { src: '/listings/another-home/01.jpg', thumb: null },
      { src: '/land/LND-1.jpg', thumb: null },
      { src: MEDIA(8), thumb: null },
      { src: MEDIA(9), thumb: null },
    ],
  });
  const plan = photoPlan(l);
  assert.deepEqual(plan.map((p) => p.index), [0, 1, 4, 6, 7], 'at most 5, the bad ones left out');
  assert.deepEqual(plan[0].sources, [{ kind: 'remote', url: MEDIA(1) }, { kind: 'remote', url: THUMB(1) }]);
  assert.deepEqual(plan[0].focus, { x: 0.3, y: 0.7 });
  assert.deepEqual(plan[1].sources, [{ kind: 'remote', url: THUMB(2) }, { kind: 'remote', url: MEDIA(2) }]);
  assert.deepEqual(plan[2].sources, [{ kind: 'local', rel: '/listings/test-home-910/03-thumb.webp' }, { kind: 'local', rel: '/listings/test-home-910/03.jpg' }]);
  assert.deepEqual(plan[3].sources, [{ kind: 'local', rel: '/land/LND-1.jpg' }]);
  assert.deepEqual(photoPlan(mk('BONA-911')), []);
  assert.equal(sniffImage(JPEG), 'jpg');
  assert.equal(sniffImage(Buffer.from('RIFF0000WEBPVP8 ', 'latin1')), 'webp');
  assert.equal(sniffImage(Buffer.from('<svg onload=1>   ')), null);
});

test('fetchImage: https on the photo host only, no redirect, an image type, its bytes, a size cap and a time limit', async () => {
  const ok = imageFetch({ [MEDIA(1)]: {} });
  assert.deepEqual(await fetchImage(MEDIA(1), { fetchImpl: ok }), JPEG);
  let asked = 0;
  const counting = async (...a) => { asked += 1; return ok(...a); };
  assert.equal(await fetchImage('https://evil.test/a.jpg', { fetchImpl: counting }), null);
  assert.equal(await fetchImage('http://tk-storage.azoz.uk/tk-estate-media/media/a/b.jpg', { fetchImpl: counting }), null);
  assert.equal(asked, 0, 'no request to any other host');
  assert.equal(await fetchImage(MEDIA(2), { fetchImpl: ok }), null, '404');
  assert.equal(await fetchImage(MEDIA(1), { fetchImpl: imageFetch({ [MEDIA(1)]: { type: 'text/html' } }) }), null);
  assert.equal(await fetchImage(MEDIA(1), { fetchImpl: imageFetch({ [MEDIA(1)]: { body: Buffer.from('<html>x</html> not a photo') } }) }), null, 'the bytes are no image');
  assert.equal(await fetchImage(MEDIA(1), { fetchImpl: imageFetch({ [MEDIA(1)]: { body: Buffer.concat([JPEG, Buffer.alloc(5000)]) } }), maxBytes: 1000 }), null, 'too big');
  const slow = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  assert.equal(await fetchImage(MEDIA(1), { fetchImpl: slow, timeoutMs: 20 }), null);
  assert.equal(await fetchImage(MEDIA(1), { fetchImpl: async () => { throw new Error('redirect'); } }), null);
});

test('readLocalImage: dist first, then public; never a link, never outside; shrinkImage keeps a small file or uses sharp', async (t) => {
  const d = tmpdir(t);
  const dist = path.join(d, 'dist');
  const pub = path.join(d, 'public');
  fs.mkdirSync(path.join(pub, 'listings', 'test-home-1'), { recursive: true });
  fs.mkdirSync(path.join(dist, 'listings', 'test-home-1'), { recursive: true });
  fs.writeFileSync(path.join(pub, 'listings', 'test-home-1', '01.jpg'), JPEG);
  fs.writeFileSync(path.join(d, 'outside.jpg'), JPEG);
  fs.symlinkSync(path.join(d, 'outside.jpg'), path.join(dist, 'listings', 'test-home-1', '02.jpg'));
  assert.deepEqual(readLocalImage('/listings/test-home-1/01.jpg', { distDir: dist, publicDir: pub }), JPEG);
  assert.equal(readLocalImage('/listings/test-home-1/02.jpg', { distDir: dist, publicDir: pub }), null, 'a link is not followed');
  assert.equal(readLocalImage('/listings/../outside.jpg', { distDir: dist, publicDir: pub }), null);
  assert.equal(readLocalImage('/listings/test-home-1/03.jpg', { distDir: dist, publicDir: pub }), null);
  assert.deepEqual(await shrinkImage(JPEG, { width: 900 }), { buf: JPEG, ext: 'jpg' });
  assert.equal(await shrinkImage(Buffer.concat([JPEG, Buffer.alloc(3 * 1024 * 1024)]), { width: 900 }), null, 'a big file needs sharp');
  const seen = [];
  const fakeSharp = (buf, o) => {
    seen.push(o);
    const chain = { rotate: () => chain, resize: (r) => { seen.push(r); return chain; }, jpeg: () => chain, toBuffer: async () => JPEG };
    return chain;
  };
  assert.deepEqual(await shrinkImage(Buffer.alloc(10), { width: 1600, sharp: fakeSharp }), { buf: JPEG, ext: 'jpg' });
  assert.deepEqual(seen[1], { width: 1600, withoutEnlargement: true });
  assert.ok(seen[0].limitInputPixels > 0);
});

test('parseArgs: the options, and a usage error for anything else', async () => {
  assert.deepEqual(parseArgs([]), { dryRun: false, dist: 'dist', out: null, only: null });
  assert.deepEqual(parseArgs(['--dry-run', '--out', 'x', '--only', 'bona-005, BONA-W003']), { dryRun: true, dist: 'dist', out: 'x', only: ['BONA-005', 'BONA-W003'] });
  assert.throws(() => parseArgs(['--only', '../x']), /listing ids/);
  assert.throws(() => parseArgs(['--dist']), /needs a value/);
  assert.throws(() => parseArgs(['--rm']), /unknown option/);
  assert.equal((await run({ argv: ['--nope'], log: quiet })).exitCode, 2);
});

test('dry run: the HTML of each sheet, no Chrome, no network; a sheet that cannot be rendered fails it', async (t) => {
  const rows = [mk('BONA-920'), mk('BONA-921', { brochureUrl: 'https://bona-real-estate.com/b.pdf' }), mk('BONA-922', { images: [{ src: MEDIA(1), thumb: THUMB(1) }] })];
  const root = fixture(t, rows);
  const out = path.join(tmpdir(t), 'html');
  const spawnImpl = () => { throw new Error('no Chrome in a dry run'); };
  const r = await run(baseRun(root, { argv: ['--dry-run', '--out', out], spawnImpl }));
  assert.equal(r.exitCode, 0);
  assert.deepEqual(fs.readdirSync(out).sort(), ['test-home-920-ar.html', 'test-home-920-en.html', 'test-home-922-ar.html', 'test-home-922-en.html']);
  assert.match(fs.readFileSync(path.join(out, 'test-home-922-ar.html'), 'utf8'), /<html lang="ar" dir="rtl">/);
  assert.deepEqual(r.skipped, [{ id: 'BONA-921', reason: 'brochure' }]);
  const broken = fixture(t, rows, { site: { url: 'http://example.test' } });
  const b = await run(baseRun(broken, { argv: ['--dry-run', '--out', path.join(tmpdir(t), 'h2')] }));
  assert.equal(b.exitCode, 1, 'CI must see it');
  assert.equal(b.failed.length, 4);
  const gone = await run(baseRun(fixture(t, rows), { argv: ['--dry-run'] }));
  assert.equal(gone.exitCode, 0, 'a temporary folder when no --out (and it is removed)');
});

test('print run: one PDF per language into dist/listings/<slug>/, photos fetched by the script, the work folder removed', async (t) => {
  const rows = [
    mk('BONA-930', { images: [{ src: MEDIA(1), thumb: THUMB(1), focus: { x: 0.1, y: 0.9 } }, { src: MEDIA(2), thumb: THUMB(2) }] }),
    mk('BONA-931'),
    mk('BONA-932', { brochureUrl: 'https://bona-real-estate.com/listings/x/brochure.pdf' }),
    mk('BONA-W018'),
  ];
  const root = fixture(t, rows);
  const chrome = fakeChrome();
  const events = [];
  const r = await run(baseRun(root, { spawnImpl: chrome.spawnImpl, fetchImpl: imageFetch({ [MEDIA(1)]: {}, [THUMB(2)]: {} }), log: (e) => events.push(e) }));
  assert.equal(r.exitCode, 0);
  assert.deepEqual(r.made.map((m) => `${m.id} ${m.lang}`), ['BONA-930 en', 'BONA-930 ar', 'BONA-931 en', 'BONA-931 ar']);
  for (const [slug, lang] of [['test-home-930', 'en'], ['test-home-930', 'ar'], ['test-home-931', 'en'], ['test-home-931', 'ar']]) {
    assert.deepEqual(fs.readFileSync(path.join(root, 'dist/listings', slug, `factsheet-${lang}.pdf`)), fakePdf(PDF_FONTS[lang]));
  }
  for (const slug of ['test-home-932', 'test-home-W018', 'test-home-018']) assert.equal(fs.existsSync(path.join(root, 'dist/listings', slug)), false, slug);
  assert.equal(chrome.calls.length, 4);
  const first = chrome.calls[0];
  assert.equal(first.cmd, '/opt/test/chrome');
  const htmlUrl = first.args.at(-1);
  assert.match(htmlUrl, /^file:\/\/\/.+\/html\/test-home-930-en\.html$/);
  const work = path.dirname(path.dirname(fileURLToPath(htmlUrl)));
  assert.equal(fs.existsSync(work), false, 'the work folder (html, photos, profile) is removed');
  assert.ok(first.args.includes(`--user-data-dir=${path.join(work, 'profile')}`));
  assert.ok(events.some((e) => e.evt === 'factsheet.made' && e.id === 'BONA-930' && e.photos === 2));
  assert.ok(events.some((e) => e.evt === 'factsheet.skip' && e.id === 'BONA-W018' && e.reason === 'blocked'));
  assert.ok(!events.some((e) => JSON.stringify(e).includes('Test Home')), 'the log names ids, never listing text');
});

test('print run: no Chrome, no built site, a failed print, a wrong PDF or a broken data file never fail the run', async (t) => {
  const rows = [mk('BONA-940'), mk('BONA-941'), mk('BONA-942')];
  const lines = [];
  const none = await run(baseRun(fixture(t, rows), { findChromeImpl: () => null, env: { GITHUB_ACTIONS: 'true' }, log: (l) => lines.push(l) }));
  assert.equal(none.exitCode, 0);
  assert.equal(none.made.length, 0);
  assert.ok(lines.some((l) => typeof l === 'string' && l.startsWith('::warning title=Fact sheets::no Chrome found')));
  assert.equal((await run(baseRun(fixture(t, rows, { dist: false }), { spawnImpl: fakeChrome().spawnImpl }))).exitCode, 0);

  const root = fixture(t, rows);
  const chrome = fakeChrome((args, lang) => {
    if (args.at(-1).includes('test-home-941-en')) return { code: 1, pdf: null };
    if (args.at(-1).includes('test-home-942-ar')) return { pdf: fakePdf(['DejaVuSans']) };
    if (args.at(-1).includes('test-home-940-ar')) return { pdf: fakePdf(PDF_FONTS.ar, { pages: 4 }) };
    return {};
  });
  const r = await run(baseRun(root, { spawnImpl: chrome.spawnImpl }));
  assert.equal(r.exitCode, 0);
  assert.deepEqual(r.made.map((m) => `${m.id} ${m.lang}`), ['BONA-940 en', 'BONA-941 ar', 'BONA-942 en']);
  assert.deepEqual(r.failed, [{ id: 'BONA-940', lang: 'ar', reason: 'page_count' }, { id: 'BONA-941', lang: 'en', reason: 'exit_1' }, { id: 'BONA-942', lang: 'ar', reason: 'font_not_embedded' }]);
  assert.equal(fs.existsSync(path.join(root, 'dist/listings/test-home-940/factsheet-ar.pdf')), false, 'a sheet on 4 pages is not published');
  assert.equal(fs.existsSync(path.join(root, 'dist/listings/test-home-942/factsheet-ar.pdf')), false, 'a sheet set in a font of the machine is not published');

  const corrupt = fixture(t, rows);
  fs.writeFileSync(path.join(corrupt, 'src/data/listings.json'), '{ not json');
  assert.equal((await run(baseRun(corrupt, { spawnImpl: fakeChrome().spawnImpl }))).exitCode, 0);
  assert.equal((await run(baseRun(corrupt, { argv: ['--dry-run'] }))).exitCode, 1);

  const late = await run(baseRun(fixture(t, rows), { spawnImpl: fakeChrome().spawnImpl, budgetMs: -1 }));
  assert.equal(late.exitCode, 0);
  assert.deepEqual(late.failed.map((f) => f.reason), ['time_budget', 'time_budget', 'time_budget']);
});

test('print run: photos that cannot be had skip the listing; a listing with no photo is made; --only', async (t) => {
  const rows = [mk('BONA-950', { images: [{ src: MEDIA(1), thumb: THUMB(1) }] }), mk('BONA-951')];
  const root = fixture(t, rows);
  const r = await run(baseRun(root, { spawnImpl: fakeChrome().spawnImpl, fetchImpl: imageFetch({}) }));
  assert.deepEqual(r.failed, [{ id: 'BONA-950', lang: null, reason: 'photos_unavailable' }]);
  assert.deepEqual(r.made.map((m) => m.id), ['BONA-951', 'BONA-951']);
  const only = await run(baseRun(fixture(t, rows), { argv: ['--only', 'BONA-951'], spawnImpl: fakeChrome().spawnImpl }));
  assert.deepEqual(only.made.map((m) => m.lang), ['en', 'ar']);
});

test('print run: when Chrome cannot use its sandbox, the first print says so and the run goes on without it', async (t) => {
  const rows = [mk('BONA-960'), mk('BONA-961')];
  const chrome = fakeChrome((args) => (args.includes('--no-sandbox') ? {} : { code: 1, pdf: null, stderr: 'No usable sandbox!' }));
  const events = [];
  const r = await run(baseRun(fixture(t, rows), { spawnImpl: chrome.spawnImpl, log: (e) => events.push(e) }));
  assert.equal(r.made.length, 4);
  assert.deepEqual(chrome.calls.map((c) => c.args.includes('--no-sandbox')), [false, true, true, true, true]);
  assert.ok(events.some((e) => e.evt === 'factsheet.no_sandbox'));
  const asRoot = fakeChrome();
  await run(baseRun(fixture(t, rows), { spawnImpl: asRoot.spawnImpl, isRoot: () => true }));
  assert.ok(asRoot.calls.every((c) => c.args.includes('--no-sandbox')), 'as root (the CI job) from the start');
});

test('print run: a failure that is not about the sandbox (a crash, a timeout) never turns the sandbox off (review R5)', async (t) => {
  const rows = [mk('BONA-965'), mk('BONA-966')];
  let first = true;
  const crash = fakeChrome(() => {
    if (first) { first = false; return { code: 1, pdf: null, stderr: 'GPU process exited unexpectedly' }; }
    return {};
  });
  const events = [];
  const r = await run(baseRun(fixture(t, rows), { spawnImpl: crash.spawnImpl, log: (e) => events.push(e) }));
  assert.deepEqual(r.failed, [{ id: 'BONA-965', lang: 'en', reason: 'exit_1' }]);
  assert.equal(r.made.length, 3);
  assert.ok(crash.calls.every((c) => !c.args.includes('--no-sandbox')), 'no print without the sandbox');
  assert.equal(crash.calls.length, 4, 'no second try of the failed print');
  assert.ok(!events.some((e) => e.evt === 'factsheet.no_sandbox'));
  // A sandbox error whose retry fails too: tried once, then the sandbox stays on and each print fails on its own.
  const never = fakeChrome((args) => (args.includes('--no-sandbox') ? { code: 1, pdf: null } : { code: 1, pdf: null, stderr: 'No usable sandbox!' }));
  const n = await run(baseRun(fixture(t, rows), { spawnImpl: never.spawnImpl }));
  assert.equal(n.made.length, 0);
  assert.deepEqual(never.calls.map((c) => c.args.includes('--no-sandbox')), [false, true, false, false, false]);
});

test('writeIntoDist: only factsheet-<lang>.pdf in the listing\'s own folder; a linked folder is refused', (t) => {
  const d = tmpdir(t);
  const dist = path.join(d, 'dist');
  fs.mkdirSync(path.join(dist, 'listings'), { recursive: true });
  writeIntoDist(dist, 'home-a', 'factsheet-en.pdf', Buffer.from('x'));
  assert.equal(fs.readFileSync(path.join(dist, 'listings/home-a/factsheet-en.pdf'), 'utf8'), 'x');
  assert.deepEqual(fs.readdirSync(path.join(dist, 'listings/home-a')), ['factsheet-en.pdf'], 'no temporary file left');
  assert.throws(() => writeIntoDist(dist, '../x', 'factsheet-en.pdf', Buffer.from('x')), /bad name/);
  assert.throws(() => writeIntoDist(dist, 'home-a', 'index.html', Buffer.from('x')), /bad name/);
  fs.mkdirSync(path.join(d, 'elsewhere'));
  fs.symlinkSync(path.join(d, 'elsewhere'), path.join(dist, 'listings', 'home-b'));
  assert.throws(() => writeIntoDist(dist, 'home-b', 'factsheet-en.pdf', Buffer.from('x')));
  assert.deepEqual(fs.readdirSync(path.join(d, 'elsewhere')), []);
});

test('print run: a listing the review register withdraws gets no sheet; a register that cannot be read means none at all', async (t) => {
  const rows = [mk('BONA-970'), mk('BONA-971')];
  const root = fixture(t, rows);
  fs.mkdirSync(path.join(root, 'marketing/daily'), { recursive: true });
  fs.writeFileSync(path.join(root, 'marketing/daily/property-reviews.json'), JSON.stringify({
    'BONA-971': { status: 'withdrawn', withdrawnAdvertising: { slug: 'test-home-971', at: '2026-12-01' } },
  }));
  const r = await run(baseRun(root, { spawnImpl: fakeChrome().spawnImpl }));
  assert.deepEqual(r.made.map((m) => m.id), ['BONA-970', 'BONA-970']);
  assert.deepEqual(r.skipped, [{ id: 'BONA-971', reason: 'withdrawn' }]);
  assert.equal(fs.existsSync(path.join(root, 'dist/listings/test-home-971')), false, 'what test/withdrawn-advertising.test.mjs forbids');

  const broken = fixture(t, rows);
  fs.mkdirSync(path.join(broken, 'marketing/daily'), { recursive: true });
  fs.writeFileSync(path.join(broken, 'marketing/daily/property-reviews.json'), '{ cut off');
  const b = await run(baseRun(broken, { spawnImpl: fakeChrome().spawnImpl }));
  assert.deepEqual([b.exitCode, b.made.length], [0, 0], 'a takedown never fails open, and the deploy goes on');
  assert.equal(fs.existsSync(path.join(broken, 'dist/listings')), false);
  assert.equal((await run(baseRun(broken, { argv: ['--dry-run'] }))).exitCode, 1);
});

test('fetchImage: every refused answer is aborted, so no connection is left open (review C1/R2)', async () => {
  const cases = [
    ['a 404', () => new Response('no', { status: 404, headers: { 'content-type': 'text/plain' } }), {}],
    ['not an image type', () => new Response(JPEG, { status: 200, headers: { 'content-type': 'text/html' } }), {}],
    ['declared too big', () => new Response(JPEG, { status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': '999999999' } }), {}],
    ['streamed too big', () => new Response(Buffer.concat([JPEG, Buffer.alloc(5000)]), { status: 200, headers: { 'content-type': 'image/jpeg' } }), { maxBytes: 1000 }],
    ['bytes that are no image', () => new Response(Buffer.from('<html>no photo here</html>'), { status: 200, headers: { 'content-type': 'image/jpeg' } }), {}],
  ];
  for (const [name, make, opts] of cases) {
    let signal;
    const got = await fetchImage(MEDIA(1), { ...opts, fetchImpl: async (url, init) => { signal = init.signal; return make(); } });
    assert.equal(got, null, name);
    assert.equal(signal.aborted, true, `${name}: aborted`);
  }
  let kept;
  assert.deepEqual(await fetchImage(MEDIA(1), { fetchImpl: async (url, init) => { kept = init.signal; return new Response(JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } }); } }), JPEG);
  assert.equal(kept.aborted, false, 'a photo read in full is not aborted');
});

test('cli: the run ends the process with its code, even when something is left open (review C1/R2)', async (t) => {
  const codes = [];
  assert.equal(await cli({ argv: ['--dry-run'], exit: (c) => codes.push(c), runImpl: async () => ({ exitCode: 3 }) }), 3);
  assert.deepEqual(codes, [3]);
  // A real child with a timer that never ends (preloaded): without process.exit it would never stop.
  const d = tmpdir(t);
  const keepAlive = path.join(d, 'keep-alive.mjs');
  fs.writeFileSync(keepAlive, 'setInterval(() => {}, 1000);\n');
  const script = path.join(REPO, 'scripts/factsheets/build.mjs');
  const child = (args) => spawnSync(process.execPath, ['--import', pathToFileURL(keepAlive).href, script, ...args], { encoding: 'utf8', timeout: 30_000 });
  const usage = child(['--no-such-option']);
  assert.deepEqual([usage.status, usage.signal], [2, null], usage.stderr);
  const dry = child(['--dry-run', '--only', 'BONA-005', '--out', path.join(d, 'html')]);
  assert.deepEqual([dry.status, dry.signal], [0, null], dry.stderr);
  assert.match(dry.stdout, /"evt":"factsheet\.dry_run"/);
});

test('print run: a hard deadline cuts a photo fetch and a print that hang, and nothing starts after it (review C2/R1)', async (t) => {
  // A photo host that never answers: the fetch is cut at the deadline (not after its own 20 s), the listing is not made.
  const rows = [mk('BONA-980', { images: [{ src: MEDIA(1), thumb: THUMB(1) }] }), mk('BONA-981')];
  const hang = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const chrome = fakeChrome();
  let t0 = Date.now();
  const a = await run(baseRun(fixture(t, rows), { fetchImpl: hang, spawnImpl: chrome.spawnImpl, budgetMs: 300 }));
  assert.ok(Date.now() - t0 < 5_000, `ended at the deadline, not after the fetch limit (${Date.now() - t0} ms)`);
  assert.equal(a.exitCode, 0);
  assert.deepEqual(a.failed, [{ id: 'BONA-980', lang: null, reason: 'time_budget' }, { id: 'BONA-981', lang: null, reason: 'time_budget' }]);
  assert.equal(chrome.calls.length, 0, 'no print after the deadline');

  // A Chrome that never ends: the print is killed at the deadline (not after its own 60 s).
  const stuck = fakeChrome(() => ({ hang: true }));
  let killed = 0;
  t0 = Date.now();
  const b = await run(baseRun(fixture(t, [mk('BONA-982'), mk('BONA-983')]), { spawnImpl: stuck.spawnImpl, kill: () => { killed += 1; }, budgetMs: 300 }));
  assert.ok(Date.now() - t0 < 5_000, `${Date.now() - t0} ms`);
  assert.deepEqual(b.failed.map((f) => `${f.id} ${f.lang} ${f.reason}`), ['BONA-982 en time_budget', 'BONA-982 ar time_budget', 'BONA-983 null time_budget']);
  // On a loaded runner the start of the run can take the whole 300 ms, and then no print starts at all: so at most one
  // print, and every print that started was killed (the exact counts are pinned with a clock that stands still, below).
  assert.ok(stuck.calls.length <= 1, `${stuck.calls.length} prints`);
  assert.equal(killed, stuck.calls.length);
  assert.deepEqual(b.made, []);
});

test('print run: a wait cut to the time left that runs out is the deadline, whatever the clock says then (flaky bona run 210)', async (t) => {
  // The run's clock stands still, so every check still sees 300 ms left: the worst case of a timer that ends a moment before
  // the clock reaches the deadline (a timer counts from the event loop's last tick; on a loaded runner that is ms back).
  const still = () => 1_000_000;
  const hangFetch = (seen) => (url, init) => { seen.push(url); return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))); };

  // A photo host that never answers: the first fetch is cut at the time left; no second source, no print, nothing after it.
  const rows = [mk('BONA-980', { images: [{ src: MEDIA(1), thumb: THUMB(1) }] }), mk('BONA-981')];
  const seen = [];
  const chrome = fakeChrome();
  const a = await run(baseRun(fixture(t, rows), { now: still, fetchImpl: hangFetch(seen), spawnImpl: chrome.spawnImpl, budgetMs: 300 }));
  assert.deepEqual(a.failed, [{ id: 'BONA-980', lang: null, reason: 'time_budget' }, { id: 'BONA-981', lang: null, reason: 'time_budget' }]);
  assert.deepEqual(seen, [MEDIA(1)], 'no second photo source after the deadline');
  assert.equal(chrome.calls.length, 0, 'no print after the deadline');

  // A Chrome that never ends: the print cut at the time left is time_budget (not timeout), and no print starts after it.
  const stuck = fakeChrome(() => ({ hang: true }));
  let killed = 0;
  const b = await run(baseRun(fixture(t, [mk('BONA-982'), mk('BONA-983')]), { now: still, spawnImpl: stuck.spawnImpl, kill: () => { killed += 1; }, budgetMs: 300 }));
  assert.deepEqual(b.failed.map((f) => `${f.id} ${f.lang} ${f.reason}`), ['BONA-982 en time_budget', 'BONA-982 ar time_budget', 'BONA-983 null time_budget']);
  assert.equal(killed, 1);
  assert.equal(stuck.calls.length, 1);
  assert.deepEqual(b.made, []);

  // A print that runs into its own limit (shorter than the time left) stays 'timeout', and the run goes on.
  const slow = fakeChrome(() => ({ hang: true }));
  const c = await run(baseRun(fixture(t, [mk('BONA-984')]), { now: still, spawnImpl: slow.spawnImpl, kill: () => {}, budgetMs: 300, printTimeoutMs: 30 }));
  assert.deepEqual(c.failed.map((f) => `${f.id} ${f.lang} ${f.reason}`), ['BONA-984 en timeout', 'BONA-984 ar timeout']);
  assert.equal(slow.calls.length, 2);
});

test('collectPhotos: only a fetch that runs out of a window cut to the time left is time_budget; a refusal tries the next source', async (t) => {
  const d = tmpdir(t);
  const l = mk('BONA-985', { images: [{ src: MEDIA(1), thumb: THUMB(1) }] });
  const opts = { imgDir: d, distDir: d, publicDir: d, sharp: null, timeLeft: () => 300 };
  const seen = [];
  const refused = async (url) => { seen.push(url); return new Response('no', { status: 404, headers: { 'content-type': 'text/plain' } }); };
  assert.deepEqual(await collectPhotos(l, { ...opts, fetchImpl: refused }), []);
  assert.deepEqual(seen, [MEDIA(1), THUMB(1)], 'a refused photo inside a cut window is not the deadline');

  const hang = (url, init) => { seen.push(url); return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))); };
  seen.length = 0;
  await assert.rejects(collectPhotos(l, { ...opts, fetchImpl: hang }), { code: 'time_budget' });
  assert.deepEqual(seen, [MEDIA(1)]);

  // The fetch's own limit (shorter than the time left) is not the deadline: the next source is tried.
  seen.length = 0;
  assert.deepEqual(await collectPhotos(l, { ...opts, fetchImpl: hang, fetchTimeoutMs: 20 }), []);
  assert.deepEqual(seen, [MEDIA(1), THUMB(1)]);
});

test('cli: the step\'s hard stop ends a run that does not finish, 0 for a real run and 1 for a dry run (review C2/R1)', async () => {
  assert.equal(STEP_MAX_MS, BUDGET_MS + 60_000);
  for (const [argv, want] of [[[], 0], [['--dry-run'], 1]]) {
    const codes = [];
    const events = [];
    let release;
    const pending = cli({ argv, exit: (c) => codes.push(c), log: (e) => events.push(e), hardStopMs: 30, runImpl: () => new Promise((r) => { release = r; }) });
    await new Promise((r) => setTimeout(r, 120));
    assert.deepEqual(codes, [want], 'stopped by the hard stop');
    assert.deepEqual(events, [{ evt: 'factsheet.hard_stop', ms: 30 }]);
    release({ exitCode: 0 });
    await pending;
  }
});

/** A small PDF laid out as Chrome (Skia) writes one: an Info dictionary with the print time, a real xref table, maybe an /ID. */
function pdfWithXref({ date, id = null, fonts = PDF_FONTS.en, pad = 1500 }) {
  const objs = [
    `<< /Creator (Mozilla/5.0 HeadlessChrome) /Producer (Skia/PDF m131) /CreationDate (${date}) /ModDate (${date}) >>`,
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
    '<< /Type /Page /Parent 2 0 R >>',
    '<< /Type /Page /Parent 2 0 R >>',
    ...fonts.map((f) => `<< /Type /Font /Subtype /TrueType /BaseFont /${f} >>`),
    `<< /Length ${pad} >>\nstream\n${'x'.repeat(pad)}\nendstream`,
  ];
  let body = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(body.length); body += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objs.length + 1} /Root 2 0 R /Info 1 0 R${id ? ` /ID [<${id}><${id}>]` : ''} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

test('stablePdf: the print time and a document ID become fixed values of the same length; every offset stays right (review R4)', () => {
  const day = listedDate({ listedAt: '2026-03-21' });
  const a = pdfWithXref({ date: "D:20261222012713+00'00'", id: '0123456789ABCDEF0123456789ABCDEF' });
  const b = pdfWithXref({ date: "D:20261223235959+00'00'", id: 'FEDCBA9876543210FEDCBA9876543210' });
  assert.notDeepEqual(a, b, 'two prints differ as Chrome writes them');
  const sa = stablePdf(a, day);
  assert.deepEqual(sa, stablePdf(b, day), 'and are the same bytes once made stable');
  assert.equal(sa.length, a.length);
  const text = sa.toString('latin1');
  assert.equal((text.match(/\(D:20260321000000\+00'00'\)/g) ?? []).length, 2, 'both dates are the listing\'s day');
  assert.match(text, /\/ID \[<0{32}><0{32}>\]/);
  const start = Number(text.match(/startxref\n(\d+)\n%%EOF/)[1]);
  assert.ok(text.startsWith('xref', start), 'startxref still points at the table');
  const entries = [...text.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  assert.equal(entries.length, 8);
  entries.forEach((off, i) => assert.ok(text.startsWith(`${i + 1} 0 obj`, off), `object ${i + 1} is still at its offset`));
  assert.equal(checkPdf(sa, 'en').ok, true);
  // A date in another layout keeps its length: only its digits become zeros.
  const odd = pdfWithXref({ date: 'D:2026122201Z' });
  const so = stablePdf(odd, day);
  assert.match(so.toString('latin1'), /\/CreationDate \(D:0000000000Z\)/);
  assert.equal(so.length, odd.length);
  const plain = fakePdf(PDF_FONTS.en);
  assert.deepEqual(stablePdf(plain, day), plain, 'nothing to change: the same bytes');
  assert.equal(stablePdf('not a buffer', day), 'not a buffer');
  assert.equal(pdfDate(null), "D:20000101000000+00'00'");
  assert.deepEqual([listedDate({ listedAt: '2026-02-30' }), listedDate({ listedAt: '21/03/2026' }), listedDate({})], [null, null, null]);
});

test('print run and dry run: the same listing data gives the same bytes, run after run, whatever the time (review R4)', async (t) => {
  const rows = [mk('BONA-990', { listedAt: '2026-03-21' }), mk('BONA-991')];
  let n = 0;
  // Each print has another print time and document ID, as with the real Chrome.
  const chrome = () => fakeChrome((args, lang) => {
    n += 1;
    return { pdf: pdfWithXref({ date: `D:202612${String(10 + n).padStart(2, '0')}0${n % 10}2713+00'00'`, id: String(n).padStart(32, '7'), fonts: PDF_FONTS[lang] }) };
  });
  const roots = [fixture(t, rows), fixture(t, rows)];
  const clocks = [() => Date.now(), () => Date.now() + 3 * 86_400_000];
  for (const [i, root] of roots.entries()) {
    const r = await run(baseRun(root, { spawnImpl: chrome().spawnImpl, now: clocks[i] }));
    assert.equal(r.made.length, 4);
  }
  for (const slug of ['test-home-990', 'test-home-991']) {
    for (const lang of ['en', 'ar']) {
      const [x, y] = roots.map((root) => fs.readFileSync(path.join(root, 'dist/listings', slug, `factsheet-${lang}.pdf`)));
      assert.deepEqual(x, y, `${slug} ${lang}: the same bytes`);
    }
  }
  assert.match(fs.readFileSync(path.join(roots[0], 'dist/listings/test-home-990/factsheet-en.pdf'), 'latin1'), /\/CreationDate \(D:20260321000000\+00'00'\)/);
  assert.match(fs.readFileSync(path.join(roots[0], 'dist/listings/test-home-991/factsheet-en.pdf'), 'latin1'), /\/CreationDate \(D:20000101000000\+00'00'\)/);
  // The HTML too: the listed day, not the day of the run.
  const out = path.join(tmpdir(t), 'html');
  const html = [];
  for (const now of clocks) {
    await run(baseRun(roots[0], { argv: ['--dry-run', '--out', out], now }));
    html.push(fs.readFileSync(path.join(out, 'test-home-990-en.html'), 'utf8'));
  }
  assert.equal(html[0], html[1]);
  assert.match(html[0], /Listed 21 March 2026\./);
});
