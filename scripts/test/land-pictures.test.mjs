// The land plots on the site show two map drawings each (scripts/media/land-map.mjs), at an address of their own, and
// every text about them says so. The drawings themselves: land-map.test.mjs. The built pages: test/land-pictures.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { LISTINGS } from '../curate/listings.source.mjs';
import { ROOMS } from '../curate/rooms.mjs';
import { landFilesIn } from '../curate/rules.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
// Our own plots (BONA-NNN). The deploy runs this on a listings.json that the TK sync and the WhatsApp intake write: there may
// be no plot at all, and a plot from a brochure (BONA-WNNN) comes with its own photos.
const land = JSON.parse(read('src/data/listings.json')).filter((l) => l.kind === 'land' && /^BONA-\d+$/.test(l.id));
const SKY = /satellite|صورة? جوية للقطعة|صورة? جوية للمنطقة|الصور الجوية|الأقمار/i;
const pair = (ref) => [`/land/map/${ref}.jpg`, `/land/map/${ref}-z15.jpg`];

test('each plot on the site carries its two drawings, close first, 1024x768 and without a thumbnail', async () => {
  for (const l of land) {
    assert.deepEqual(l.images.map((i) => i.src), pair(l.sourceRef), l.id);
    for (const i of l.images) {
      const { width, height, format } = await sharp(path.join(root, 'public', i.src)).metadata();
      assert.deepEqual([width, height, format, i.thumb], [1024, 768, 'jpeg', null], i.src);
    }
  }
  for (const l of LISTINGS.filter((x) => x.type === 'land')) assert.deepEqual(l.images.map((i) => i.local), l.map ? pair(l.sourceRef) : [], l.sourceRef);
});

test('the label of a drawing says that it is a map, in both languages', () => {
  assert.match(ROOMS.plot_map.en, /^Map drawing/);
  assert.match(ROOMS.plot_map.ar, /^خريطة مرسومة/);
  for (const l of land) {
    assert.deepEqual(l.images.map((i) => i.alt), [ROOMS.plot_map, ROOMS.plot_map_wide].map((k) => ({ en: `${k.en} — ${l.title.en}`, ar: `${k.ar} — ${l.title.ar}` })), l.id);
  }
});

test('no text of the site or of a channel says that a plot has a satellite or an aerial picture', () => {
  assert.deepEqual(Object.keys(ROOMS).filter((k) => /satellite/.test(k)), []);
  // Only the plots of the listing data: a home may well list a satellite TV system.
  for (const l of [...land, ...LISTINGS.filter((x) => x.type === 'land')]) assert.doesNotMatch(JSON.stringify(l), SKY, l.id ?? l.sourceRef);
  for (const p of ['scripts/curate/rooms.mjs', 'scripts/curate/build.mjs', 'scripts/curate/rules.mjs', 'scripts/curate/validate.mjs',
    'scripts/curate/published-assets.mjs', 'scripts/curate/IMAGE-RUBRIC.md', 'src/data/LISTING-SCHEMA.md', 'scripts/og/gen-llms.mjs',
    'marketing/page-meta.json', 'marketing/google-business-profile.md', 'marketing/whatsapp-channel.md', 'services/intake/brochure_pdf.py', 'astro.config.mjs']) {
    assert.doesNotMatch(read(p), SKY, p);
  }
  const i18n = read('src/lib/i18n.ts').split('\n').filter((x) => /landPage/.test(x)).join('\n');
  assert.ok(i18n.includes('landPageIntro'));
  assert.doesNotMatch(i18n, /aerial|satellite|جوية/i);
});

test('nothing on the site names an address beside land/map/, and no file is left there', () => {
  assert.deepEqual(landFilesIn(path.join(root, 'public/land')).filter((f) => !/^map\/LND-\d{3}(-z15)?\.jpg$/.test(f)), []);
  for (const p of ['src/data/listings.json', 'scripts/curate/listings.source.mjs', 'public/llms.txt', 'public/llms-full.txt', 'marketing/content-calendar.md']) {
    assert.doesNotMatch(read(p), /\/land\/LND-/, p);
  }
});

test('a chat card with a drawing names OpenStreetMap; a card with a photo does not', async () => {
  // A minimal DOM: render.ts builds cards with createElement / textContent only.
  class El { constructor() { this.children = []; this.className = ''; this.textContent = ''; } append(...x) { this.children.push(...x); } setAttribute() {} }
  const before = [globalThis.document, globalThis.window];
  globalThis.document = { createElement: () => new El(), createElementNS: () => new El() };
  globalThis.window = { location: { origin: 'https://bona-real-estate.com' } };
  try {
    const { listingCard } = await import('../../src/components/concierge/render.ts');
    const cfg = { locale: 'ar', propertiesBase: '/ar/properties/', strings: { view: 'عرض', sqm: 'م²' }, plurals: {} };
    const walk = (n) => [n, ...n.children.flatMap(walk)];
    const notes = (src) => walk(listingCard({ slug: 'x', title: { en: 'X', ar: 'س' }, image: { src, thumb: src } }, cfg)).filter((n) => n.className === 'cg-card-note').map((n) => n.textContent);
    assert.deepEqual(notes('https://bona-real-estate.com/land/map/LND-004.jpg'), ['© OpenStreetMap contributors']);
    assert.deepEqual(notes('https://bona-real-estate.com/listings/villa/01.jpg'), []);
  } finally { [globalThis.document, globalThis.window] = before; }
});
