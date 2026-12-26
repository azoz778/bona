// Finding 12 — the rules the site builder and validator enforce, and the intake's local
// mirror of them. They are now ONE definition (scripts/curate/rules.mjs) imported by both
// sides, so this file checks the definition rather than that two copies still agree.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  asciiDigits, DOMAIN_RE, FORBIDDEN, forbiddenHits, HYPE, INTAKE_ID_RE, isCalendarDate, isLocalSrc, licenceProblems, LICENCE_NUMBER_RE,
  LISTING_ID_RE, LOCAL_LAND_STILL, LOCAL_LISTING_SRC, LOCAL_LISTING_THUMB, LOCAL_LISTING_VIDEO,
  LOCAL_LISTING_VIDEO_POSTER, PHONE_RE, URL_RE, videoEntryProblems,
} from '../../../scripts/curate/rules.mjs';
import { ORDINARY_COPY } from '../../../scripts/test/ordinary-copy-fixture.mjs';
import { checkListing } from '../lib/listing.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('listing ids', () => {
  it('accepts both families, with room for the intake counter to grow', () => {
    for (const id of ['BONA-001', 'BONA-999', 'BONA-W001', 'BONA-W0123', 'BONA-W12345']) {
      assert.ok(LISTING_ID_RE.test(id), `${id} should be valid`);
    }
  });
  it('rejects everything else', () => {
    for (const id of ['BONA-1', 'BONA-W1', 'BONA-W12', 'BONA-1234', 'BONA-W123456', 'bona-001', 'BONA-W001 ', 'TK-001']) {
      assert.ok(!LISTING_ID_RE.test(id), `${id} should be rejected`);
    }
  });
  it('the intake only ever allocates the W family', () => {
    assert.ok(INTAKE_ID_RE.test('BONA-W004'));
    assert.ok(!INTAKE_ID_RE.test('BONA-004'));
  });
  it('validate.mjs uses the shared rule', () => {
    const src = fs.readFileSync(path.join(REPO, 'scripts', 'curate', 'validate.mjs'), 'utf8');
    assert.match(src, /LISTING_ID_RE\.test\(l\.id/);
    assert.match(src, /from '\.\/rules\.mjs'/);
  });
});

// The REGA licence block. Same story as videoEntryProblems: ONE definition, so a number the
// owner records from WhatsApp (`licence BONA-W003 …`) can never fail the site build later.
describe('REGA licence rules', () => {
  it('is optional — a listing with no licence is a valid listing', () => {
    assert.deepEqual(licenceProblems(null), []);
    assert.deepEqual(licenceProblems(undefined), []);
  });

  it('accepts the full block and rejects an unknown field', () => {
    assert.deepEqual(licenceProblems({ adNumber: '7200012345', adExpiry: '2027-03-01', wafiNumber: null, escrowAccount: null }), []);
    assert.match(licenceProblems({ adNumber: '7200012345', falNumber: '1100313556' })[0], /unknown field "falNumber"/);
    assert.match(licenceProblems('7200012345')[0], /must be null or/);
    assert.match(licenceProblems([])[0], /must be null or/);
  });

  it('refuses an expiry with nothing to expire', () => {
    assert.deepEqual(licenceProblems({ adExpiry: '2027-03-01' }), ['licence.adExpiry without licence.adNumber']);
  });

  // The bug this rule exists for: V8 ROLLS OVER an out-of-range day in a date-only ISO
  // string, so `Date.parse('2027-02-31')` answers the 3rd of March instead of NaN. A licence
  // line reading "valid until" a date the owner never typed is a compliance problem, not a
  // cosmetic one.
  it('only accepts a real calendar date, where Date.parse would have rolled one over', () => {
    assert.ok(!Number.isNaN(Date.parse('2027-02-31')), 'the trap: Date.parse accepts it');
    assert.equal(isCalendarDate('2027-02-31'), false);
    assert.equal(isCalendarDate('2027-02-29'), false, '2027 is not a leap year');
    assert.equal(isCalendarDate('2028-02-29'), true);
    assert.equal(isCalendarDate('2027-13-01'), false);
    assert.equal(isCalendarDate('2027-3-1'), false, 'zero-padded or not at all');
    assert.equal(isCalendarDate('2027-03-01'), true);
    assert.match(licenceProblems({ adNumber: '7200012345', adExpiry: '2027-02-31' })[0], /must be YYYY-MM-DD/);
  });

  it('knows the shape of a licence number REGA actually prints', () => {
    for (const ok of ['7200012345', 'FAL-1100313556', '7200012345/2', 'abcd']) assert.ok(LICENCE_NUMBER_RE.test(ok), ok);
    for (const bad of ['123', '7200 012 345', '7200012345#', 'x'.repeat(33)]) assert.ok(!LICENCE_NUMBER_RE.test(bad), bad);
  });

  // Review finding: `/` and `-` are in the alphabet because REGA prints them, but a number
  // made of NOTHING else is punctuation, not a licence — and it would have gone onto a page
  // as one.
  it('refuses a "number" with no digit or letter in it', () => {
    for (const bad of ['----', '////', '-/-/-/-/', '-'.repeat(32)]) assert.ok(!LICENCE_NUMBER_RE.test(bad), bad);
    assert.ok(LICENCE_NUMBER_RE.test('---7'), 'one alphanumeric is enough');
  });

  it('validate.mjs uses the shared rule rather than its own copy', () => {
    const src = fs.readFileSync(path.join(REPO, 'scripts', 'curate', 'validate.mjs'), 'utf8');
    assert.match(src, /licenceProblems\(l\.licence\)/);
  });
});

describe('site-local image paths', () => {
  it('accepts exactly the two shapes the site serves', () => {
    assert.ok(LOCAL_LAND_STILL.test('/land/map/PLOT-12.jpg'));
    assert.ok(LOCAL_LISTING_SRC.test('/listings/five-bedroom-villa/01.jpg'));
    assert.ok(LOCAL_LISTING_THUMB.test('/listings/five-bedroom-villa/01-thumb.webp'));
    assert.ok(isLocalSrc('/land/map/PLOT-12.jpg') && isLocalSrc('/listings/villa/10.jpg'));
  });

  it('rejects the shapes the old loose regex let through', () => {
    const bad = [
      '/land/PLOT-12.jpg',                     // land pictures are in land/map/
      '/land/map/sub/dir.jpg',                 // flat there
      '/land/map/plot.webp',                   // and always .jpg
      '/listings/villa/01.png',                // only jpg/webp
      '/listings/villa/cover.jpg',             // numbered files only
      '/listings/Villa/01.jpg',                // slugs are lowercase
      '/listings/villa/01-thumb.jpg',          // thumbs are webp
      '/listings/villa/a/b/01.jpg',
      '/listings/villa/01.jpg?v=2',
      '/listings/../secrets/01.jpg',
      'listings/villa/01.jpg',
    ];
    for (const s of bad) assert.ok(!isLocalSrc(s) && !LOCAL_LISTING_THUMB.test(s), `${s} should be rejected`);
  });

  it('a thumb is never accepted as a src, and vice versa', () => {
    assert.ok(!LOCAL_LISTING_SRC.test('/listings/villa/01-thumb.webp'));
    assert.ok(!LOCAL_LISTING_THUMB.test('/listings/villa/01.jpg'));
  });

  it('the intake refuses a listing the validator would refuse', () => {
    const listing = {
      id: 'BONA-W001',
      slug: 'five-bedroom-villa',
      title: { en: 'Five-Bedroom Villa', ar: 'فيلا بخمس غرف نوم' },
      price: { amount: 1, currency: 'SAR', onRequest: false, from: false, period: null },
      description: { en: 'a\n\nb', ar: 'أ\n\nب' },
      highlights: { en: ['a', 'b', 'c', 'd'], ar: ['أ', 'ب', 'ج', 'د'] },
      listedAt: '2026-09-06',
      images: new Array(4).fill(null).map((_, i) => ({
        src: `/listings/five-bedroom-villa/0${i + 1}.jpg`,
        thumb: `/listings/five-bedroom-villa/0${i + 1}-thumb.webp`,
        alt: { en: 'x', ar: 'س' },
      })),
    };
    assert.deepEqual(checkListing(listing), []);
    const broken = structuredClone(listing);
    broken.images[0].src = '/listings/five-bedroom-villa/cover.jpg';
    assert.ok(checkListing(broken).some((e) => /images\[0\]\.src/.test(e)));
    const brokenThumb = structuredClone(listing);
    brokenThumb.images[2].thumb = '/listings/five-bedroom-villa/03.webp';
    assert.ok(checkListing(brokenThumb).some((e) => /images\[2\]\.thumb/.test(e)));
  });
});

describe('site-local video paths', () => {
  it('accepts /listings/<slug>/v-nn.mp4', () => {
    assert.ok(LOCAL_LISTING_VIDEO.test('/listings/five-bedroom-villa/v-01.mp4'));
    assert.ok(LOCAL_LISTING_VIDEO.test('/listings/five-bedroom-villa/v-123.mp4'));
  });

  it('rejects a photo\'s shape and anything not the exact video shape', () => {
    for (const s of [
      '/listings/villa/01.jpg',           // a photo, not a video
      '/listings/villa/v-01.mp4?x=1',
      '/listings/villa/v-01.mov',         // only mp4
      '/listings/villa/01.mp4',           // missing the v- prefix
      '/listings/Villa/v-01.mp4',         // slugs are lowercase
      'listings/villa/v-01.mp4',
      '/listings/villa/v-01-poster.jpg',  // the poster is not the clip
    ]) assert.ok(!LOCAL_LISTING_VIDEO.test(s), `${s} should be rejected`);
  });

  it('accepts /listings/<slug>/v-nn-poster.jpg and nothing near it', () => {
    assert.ok(LOCAL_LISTING_VIDEO_POSTER.test('/listings/five-bedroom-villa/v-01-poster.jpg'));
    assert.ok(LOCAL_LISTING_VIDEO_POSTER.test('/listings/five-bedroom-villa/v-123-poster.jpg'));
    for (const s of [
      '/listings/villa/v-01.jpg',
      '/listings/villa/v-01-poster.webp',
      '/listings/villa/01-poster.jpg',
      '/listings/villa/v-01-poster.jpg?x=1',
    ]) assert.ok(!LOCAL_LISTING_VIDEO_POSTER.test(s), `${s} should be rejected`);
  });

  // ONE definition of a `videos[]` entry, called by BOTH scripts/curate/validate.mjs and the
  // intake's own checkListing(): the intake can never write a video shape the build refuses.
  it('videoEntryProblems accepts { src, poster } and refuses the pre-2026-09-06 bare string', () => {
    assert.deepEqual(videoEntryProblems({ src: '/listings/villa/v-01.mp4', poster: '/listings/villa/v-01-poster.jpg' }, 0), []);
    assert.deepEqual(videoEntryProblems({ src: '/listings/villa/v-02.mp4', poster: null }, 0), [], 'no poster is allowed — the page falls back to the hero');
    assert.deepEqual(videoEntryProblems({ src: 'https://cdn.example.com/a.mp4', poster: 'https://cdn.example.com/a.jpg' }, 0), []);
    assert.match(videoEntryProblems('/listings/villa/v-01.mp4', 0)[0], /must be \{ src, poster \}/);
    assert.match(videoEntryProblems({ src: '/listings/villa/01.jpg' }, 3)[0], /videos\[3\]\.src/);
    assert.match(videoEntryProblems({ src: '/listings/villa/v-01.mp4', poster: '/listings/villa/01.jpg' }, 1)[0], /videos\[1\]\.poster/);
    assert.deepEqual(videoEntryProblems(null, 0).length, 1);
  });

  // checkListing() (services/intake) mirrors validate.mjs (scripts/curate) — a listing the
  // intake would publish must never then fail the site build.
  it('checkListing accepts a listing with videos and refuses a bad one', () => {
    const base = {
      id: 'BONA-W001', slug: 'five-bedroom-villa',
      title: { en: 'Five-Bedroom Villa', ar: 'فيلا بخمس غرف نوم' },
      price: { amount: 1, currency: 'SAR', onRequest: false, from: false, period: null },
      description: { en: 'a\n\nb', ar: 'أ\n\nب' },
      highlights: { en: ['a', 'b', 'c', 'd'], ar: ['أ', 'ب', 'ج', 'د'] },
      listedAt: '2026-09-06',
      images: new Array(4).fill(null).map((_, i) => ({
        src: `/listings/five-bedroom-villa/0${i + 1}.jpg`,
        thumb: `/listings/five-bedroom-villa/0${i + 1}-thumb.webp`,
        alt: { en: 'x', ar: 'س' },
      })),
    };
    assert.deepEqual(checkListing({ ...base, videos: [] }), [], 'empty videos array is fine');
    assert.deepEqual(checkListing({ ...base, videos: [{ src: '/listings/five-bedroom-villa/v-01.mp4', poster: '/listings/five-bedroom-villa/v-01-poster.jpg' }] }), []);
    assert.deepEqual(checkListing({ ...base, videos: [{ src: '/listings/five-bedroom-villa/v-01.mp4', poster: null }] }), []);
    assert.deepEqual(checkListing(base), [], 'no videos key at all is also fine (curated listings predate the field)');
    assert.ok(checkListing({ ...base, videos: 'not-an-array' }).some((e) => /videos must be an array/.test(e)));
    assert.ok(checkListing({ ...base, videos: [{ src: '/listings/five-bedroom-villa/01.jpg' }] }).some((e) => /videos\[0\]\.src/.test(e)));
    assert.ok(checkListing({ ...base, videos: ['/listings/five-bedroom-villa/v-01.mp4'] }).some((e) => /must be \{ src, poster \}/.test(e)), 'the bare string shape is gone');
  });
});

describe('copy rules', () => {
  it('catch any telephone number, Saudi or international', () => {
    for (const n of ['+966 55 123 4567', '+966551234567', '0551234567', '05 51 23 45 67', '+44 20 7946 0958', '+1 415 555 2671']) {
      assert.ok(PHONE_RE.test(`ring ${n}`), `${n} must be caught`);
      assert.ok(FORBIDDEN.some((re) => re.test(`ring ${n}`)));
    }
  });

  it('leave real listing copy alone (the shared ORDINARY_COPY list)', () => {
    for (const s of ORDINARY_COPY) {
      assert.deepEqual(forbiddenHits(s), [], `${s} is not a contact detail or another brand`);
      assert.ok(!HYPE.test(s), s);
    }
  });

  it('catch contact numbers written in Arabic-Indic or Persian digits', () => {
    for (const s of ['الرقم الموحد ٩٢٠٠٠١٢٣٤', 'جوال ٠٥٥١٢٣٤٥٦٧', 'هاتف ٠١٢٦٦٠١٢٣٤', 'الرقم المجاني ٨٠٠١٢٤٤٤٤٤', '۰۵۵۱۲۳۴۵۶۷']) {
      assert.ok(forbiddenHits(s).length > 0, `${s} must be caught`);
    }
  });

  it('asciiDigits: one normaliser for Arabic-Indic and Persian digits and the Arabic number separators', () => {
    assert.equal(asciiDigits('٠١٢٣٤٥٦٧٨٩ ۰۱۲۳۴۵۶۷۸۹'), '0123456789 0123456789');
    assert.equal(asciiDigits('١٬٢٥٠٬٠٠٠ و ٤٫٥'), '1,250,000 و 4.5');
    assert.equal(asciiDigits('No digits، here'), 'No digits، here', 'the Arabic comma between words is punctuation, not a number separator');
    assert.equal(asciiDigits(null), '');
    assert.equal(asciiDigits(905), '905');
  });

  it('domains: the TLD is lowercase, and .ae .co .io .info .me count too', () => {
    for (const s of ['visit acme.sa', 'acme.com', 'ACME.com', 'acme.ae', 'acme.co', 'acme.io', 'acme.info', 'acme.me', 'sales.acme.com.sa']) {
      assert.ok(DOMAIN_RE.test(s), `${s} must be caught`);
    }
    for (const s of ['3 bedrooms.Net area 180 m²', 'St.Regis', 'K.S.A', 'Phase 2.0', 'the co-op']) assert.ok(!DOMAIN_RE.test(s), `${s} is not a domain`);
    assert.ok(URL_RE.test('WWW.ACME.COM'), 'an upper-case address is still caught by the www. rule');
    assert.ok(forbiddenHits('see WWW.ACME.COM').length > 0);
  });

  it('domains: an ALL-CAPS TLD counts too; a mixed-case one is a missing space', () => {
    for (const s of ['EXAMPLE.COM', 'call ACME-HOMES.SA', 'visit Acme.COM.SA', 'ACME.AE', 'sales.ACME.NET', 'acme.CO']) {
      assert.ok(DOMAIN_RE.test(s), `${s} must be caught`);
    }
    for (const s of ['3 bedrooms.Net area 180 m²', 'Pool.Com munal', 'K.S.A', 'U.S.A', 'A.COM']) assert.ok(!DOMAIN_RE.test(s), `${s} is not a domain`);
  });

  it('domains: the label before the dot starts with a letter and has 2+ characters', () => {
    for (const s of ['Building 2.co-working', 'Tower 9.com', 'Phase 2.CO', 'x.com']) assert.ok(!DOMAIN_RE.test(s), `${s} is not a domain`);
    for (const s of ['b2.com', 'acme2.sa', 'ab.io']) assert.ok(DOMAIN_RE.test(s), `${s} must be caught`);
  });

  it('domains: a word glued to a lower-case TLD is caught, even when it was only a missing space (decided 2026-11-17)', () => {
    // "more.info", "Bldg.me", "apt.io" read as addresses, and a listing never needs them: the copy
    // is rewritten with the space. Recorded here so the choice is deliberate, not an accident.
    for (const s of ['for more.info call us', 'Bldg.me', 'apt.io']) assert.ok(DOMAIN_RE.test(s), `${s} is treated as a domain`);
  });

  it('forbiddenHits reports the text as written, not the ASCII digits it tested', () => {
    assert.deepEqual(forbiddenHits('جوال ٠٥٥١٢٣٤٥٦٧'), ['٠٥٥١٢٣٤٥٦٧']);
    assert.deepEqual(forbiddenHits('هاتف ۰۱۲۶۶۰۱۲۳۴ للحجز'), ['۰۱۲۶۶۰۱۲۳۴']);
    assert.deepEqual(forbiddenHits('ring 0551234567'), ['0551234567']);
  });

  it('forbiddenHits never throws: odd text is clean, odd rules fall back to FORBIDDEN', () => {
    for (const t of [null, undefined, {}, [], Object.create(null), Symbol('x'), () => 1, true]) assert.deepEqual(forbiddenHits(t), [], String(typeof t));
    assert.deepEqual(forbiddenHits(966551234567).length > 0, true, 'a number is read as its digits');
    for (const rules of [null, undefined, 'FORBIDDEN', {}, 3]) assert.ok(forbiddenHits('ring 0551234567', rules).length > 0, `rules=${String(rules)} still tests FORBIDDEN`);
    assert.deepEqual(forbiddenHits('a 0551234567', [null, 'x', { test: () => true }, /\d{10}/]), ['0551234567'], 'entries that are not a RegExp are skipped');
    const g = /\d{10}/g;
    assert.deepEqual([forbiddenHits('a 0551234567', [g]), forbiddenHits('a 0551234567', [g])], [['0551234567'], ['0551234567']], 'a global rule gives the same answer every time');
  });

  it('still catch the old brand', () => {
    assert.ok(FORBIDDEN.some((re) => re.test('Marketed by TK Estates')));
    assert.ok(FORBIDDEN.some((re) => re.test('see tk-estates.com')));
  });
});

describe('localFilesOf', () => {
  it('lists every site-local file a listing points at, with the field that names it', () => {
    const l = {
      images: [{ src: '/listings/a/01.jpg', thumb: '/listings/a/01-thumb.webp' }, { src: 'https://cdn.example/x.jpg', thumb: null }],
      videos: [{ src: '/listings/a/v-01.mp4', poster: '/listings/a/v-01-poster.jpg' }, { src: 'https://cdn.example/v.mp4', poster: null }],
      models: [
        { floorPlan: { src: '/listings/a/plan-01.jpg', thumb: '/listings/a/plan-01-thumb.webp' } },
        { floorPlan: null }, null, {},
      ],
    };
    assert.deepEqual(localFilesOf(l), [
      { field: 'images[0].src', path: '/listings/a/01.jpg' },
      { field: 'images[0].thumb', path: '/listings/a/01-thumb.webp' },
      { field: 'videos[0].src', path: '/listings/a/v-01.mp4' },
      { field: 'videos[0].poster', path: '/listings/a/v-01-poster.jpg' },
      { field: 'models[0].floorPlan.src', path: '/listings/a/plan-01.jpg' },
      { field: 'models[0].floorPlan.thumb', path: '/listings/a/plan-01-thumb.webp' },
    ]);
  });
  it('copes with a listing that has none of them, or is not one', () => {
    for (const l of [{}, null, undefined, { images: 'x', videos: {}, models: 3 }]) assert.deepEqual(localFilesOf(l), []);
  });
});

describe('build.mjs', () => {
  const src = fs.readFileSync(path.join(REPO, 'scripts', 'curate', 'build.mjs'), 'utf8');
  it('stats every site-local file (image src + thumb, video + poster, floor plan + thumb) in BOTH loops', () => {
    assert.equal((src.match(/for \(const f of localFilesOf\((?:clean|l)\)\)/g) || []).length, 2, 'the inbox loop and the published loop');
    assert.doesNotMatch(src, /for \(const field of \['src', 'thumb'\]\)/, 'no hand-written per-field loop left to fall out of step with localFilesOf');
  });
  it('validate.mjs --head stats the same files', () => {
    const v = fs.readFileSync(path.join(REPO, 'scripts', 'curate', 'validate.mjs'), 'utf8');
    const head = v.slice(v.indexOf('async function headCheck()'), v.indexOf('if (HEAD) await headCheck();'));
    assert.match(head, /localFilesOf\(/);
  });
  it('reports the published set, not the pre-filter candidate list', () => {
    const line = /console\.log\(`wrote \$\{[^`]*`\)/.exec(src);
    assert.ok(line, 'summary line not found');
    assert.ok(!/\bout\.length\b/.test(line[0]), 'the summary must not count the dropped listings');
    assert.match(line[0], /published\.length/);
  });
});

// ---- withholding listings ----------------------------------------------------------------
// Owner decision 2026-09-08: two named homes are off the public site. This replaced a
// SAR 10,000,000 house cap the same day — the owner meant to remove two listings once, not
// to install a standing rule that would hide every future luxury home.
import { localFilesOf, WITHHELD_LISTINGS, sarAmount, isPublishable } from '../../../scripts/curate/rules.mjs';

describe('sarAmount', () => {
  it('passes a SAR price straight through', () => {
    assert.equal(sarAmount({ amount: 18_000_000, currency: 'SAR' }), 18_000_000);
  });

  it('converts other currencies so one cap can govern them all', () => {
    // Palais Rose is priced in euro; SAR 10m must mean the same line for it.
    assert.ok(sarAmount({ amount: 38_000_000, currency: 'EUR' }) > 100_000_000);
    assert.equal(sarAmount({ amount: 1_000_000, currency: 'AED' }), 1_020_000);
  });

  it('is null when there is no number to compare', () => {
    assert.equal(sarAmount({ amount: null, currency: 'SAR', onRequest: true }), null);
    assert.equal(sarAmount(null), null);
    assert.equal(sarAmount({ amount: 0, currency: 'SAR' }), null);
  });

  it('annualises a monthly rent before comparing', () => {
    assert.equal(sarAmount({ amount: 100_000, currency: 'SAR', period: 'month' }), 1_200_000);
  });
});

describe('isPublishable', () => {
  it('withholds exactly the listings the owner named', () => {
    assert.equal(isPublishable({ id: 'BONA-002' }), false);
    assert.equal(isPublishable({ id: 'BONA-028' }), false);
  });

  it('publishes an expensive house — price is no longer a reason to hide one', () => {
    // The regression this guards: a SAR 10m cap silently suppressed the most valuable stock
    // of a LUXURY brand, forever, including anything the WhatsApp intake published later.
    assert.equal(isPublishable({ id: 'BONA-101', kind: 'house', price: { amount: 45_000_000, currency: 'SAR' } }), true);
    assert.equal(isPublishable({ id: 'BONA-W042', kind: 'house', price: { amount: 38_000_000, currency: 'EUR' } }), true);
  });

  it('publishes a house whose price we do not know', () => {
    assert.equal(isPublishable({ id: 'BONA-102', kind: 'house', price: { amount: null, currency: 'SAR', onRequest: true } }), true);
  });

  it('leaves every other kind alone — land has its own, separate cap in build.mjs', () => {
    assert.equal(isPublishable({ id: 'BONA-103', kind: 'land', price: { amount: 10_200_000, currency: 'SAR' } }), true);
    assert.equal(isPublishable({ id: 'BONA-104', kind: 'apartment', price: { amount: 50_000_000, currency: 'SAR' } }), true);
  });

  it('survives a listing with no id rather than throwing', () => {
    assert.equal(isPublishable({}), true);
    assert.equal(isPublishable(null), true);
  });

  it('names the two withheld listings and nothing else', () => {
    assert.deepEqual([...WITHHELD_LISTINGS].sort(), ['BONA-002', 'BONA-028']);
  });
});

describe('sarAmount — cases the Codex review found', () => {
  it('treats an on-request price as unknown even when a stale number sits beside it', () => {
    // buildListing's `price.amount = price.amount ?? null` is a no-op, so an AI result of
    // { onRequest: true, amount: 12000000 } survives intact. onRequest is the owner's word
    // that the price is not published; a number next to it is not a price we may act on.
    assert.equal(sarAmount({ amount: 12_000_000, currency: 'SAR', onRequest: true }), null);
  });

  it('still reads a real price when onRequest is false or absent', () => {
    assert.equal(sarAmount({ amount: 12_000_000, currency: 'SAR', onRequest: false }), 12_000_000);
    assert.equal(sarAmount({ amount: 12_000_000, currency: 'SAR' }), 12_000_000);
  });

  it('refuses to guess at a currency it does not know', () => {
    // Silently treating KWD as SAR would under-count a price by ~12x wherever one is compared.
    assert.throws(() => sarAmount({ amount: 1_000_000, currency: 'KWD' }), /currency/i);
  });
});
