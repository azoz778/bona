// The land pictures are drawn, not photographed: these tests hold what may be in them (scripts/media/land-map.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { landMapSvg, seaRings, SAFE, SCALE_BOX, STREETS, CREDIT, CREDIT_URL, W, H } from '../media/land-map.mjs';
import { drawnPlots, overpassQuery, trimOsm } from '../media/land-osm.mjs';
import { LISTINGS } from '../curate/listings.source.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const plots = drawnPlots(LISTINGS); // the curated land with a pin, sold or not: today's site has all of them
const plot = (id) => plots.find((l) => l.sourceRef === id);

// A small made-up map round a pin: one big street with both names, one lane, one coast line west of the pin (water on its right).
const osmRound = ({ lat, lng }) => ({
  roads: [
    { h: 'primary', en: 'King Road', ar: 'طريق الملك', pts: [[lng - 0.01, lat + 0.001], [lng + 0.01, lat + 0.001]] },
    { h: 'residential', en: null, ar: null, pts: [[lng - 0.001, lat - 0.01], [lng - 0.001, lat + 0.01]] },
  ],
  coast: [[[lng - 0.003, lat + 0.05], [lng - 0.003, lat - 0.05]]],
  places: [{ en: 'Al Nahda', ar: 'النهضة', at: [lng + 0.008, lat + 0.006] }],
});
const draw = (l, z) => landMapSvg(l, osmRound(l.map), z);
const texts = (svg) => [...svg.matchAll(/<text ([^>]*)>([^<]*)<\/text>/g)].map(([, a, s]) => {
  const at = (k) => a.match(new RegExp(`(?:^| )${k}="([^"]*)"`))?.[1];
  return { s, x: +at('x'), y: +at('y'), size: +at('font-size'), font: at('font-family'), anchor: at('text-anchor'), dir: at('direction'), edge: +(at('stroke-width') ?? 0), halo: at('stroke'), fill: at('fill') };
});
const isArabic = (s) => /[؀-ۿ]/.test(s);
// Room a text needs, on the wide side of what the fonts really take (Montserrat 500 digits: 0.64 em; Tajawal: 0.45 em).
const emOf = (c) => (/[.,،]/.test(c) ? 0.27 : /[ ²]/.test(c) ? 0.4 : c === 'm' ? 1 : isArabic(c) ? 0.5 : /[ijlrtf/]/.test(c) ? 0.4 : /[a-z]/.test(c) ? 0.6 : 0.66);
const span = (t) => {
  const w = [...t.s].reduce((n, c) => n + emOf(c), 0) * t.size;
  const right = t.anchor === 'middle' ? t.x + w / 2 : (t.anchor === 'end') !== (t.dir === 'rtl') ? t.x : t.x + w;
  return { ...t, left: right - w, right, top: t.y - t.size * 0.8, bottom: t.y + t.size * 0.25 };
};
const light = (hex) => { const [r, g, b] = hex.match(/\w\w/g).map((h) => { const c = parseInt(h, 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

test('Arabic text is laid out from right to left, so the number stands before the unit', () => {
  for (const z of [17, 15]) for (const t of texts(draw(plot('LND-004'), z))) assert.equal(t.dir, isArabic(t.s) ? 'rtl' : undefined, t.s);
});

test('no two texts of the plate touch, on any plot', () => {
  for (const l of plots) for (const z of [17, 15]) {
    const plate = texts(draw(l, z)).map(span).filter((t) => t.left >= SAFE.left && t.right <= SAFE.right && t.y > SAFE.bottom - 180 && t.y < SAFE.bottom);
    assert.ok(plate.length >= 4, l.sourceRef);
    for (const a of plate) for (const b of plate) if (a !== b) {
      assert.ok(a.right + 6 <= b.left || b.right + 6 <= a.left || a.bottom <= b.top || b.bottom <= a.top, `${l.sourceRef} z${z}: "${a.s}" on "${b.s}"`);
    }
  }
});

test('the area is written in even figures: Cormorant, the headline face of the site, has old-style ones', () => {
  for (const t of texts(draw(plot('LND-004'), 17))) if (/\d/.test(t.s)) assert.doesNotMatch(t.font, /Cormorant/, t.s);
});

test('the smallest street still stands out from the ground, and every text from what is behind it', () => {
  for (const z of [17, 15]) {
    const svg = draw(plot('LND-004'), z), ground = svg.match(/<rect width="1024" height="768" fill="(#\w{6})"/)[1];
    const streets = [...svg.matchAll(/<path d="[^"]*" fill="none" stroke="(#\w{6})" stroke-width="[\d.]+" stroke-linecap="round"/g)].map((m) => m[1]);
    assert.equal(streets.length, 2);
    for (const s of streets) assert.ok(contrast(s, ground) >= 1.5, `${s} on ${ground}: ${contrast(s, ground).toFixed(2)}`);
    const plate = svg.match(new RegExp(`<rect x="${SAFE.left}" [^>]*fill="(#\\w{6})"`))[1];
    for (const t of texts(svg)) {
      const inBox = [SAFE, SCALE_BOX].some((b) => t.y > SAFE.bottom - 180 && t.y < b.bottom && t.x >= b.left && t.x <= b.right);
      assert.ok(contrast(t.fill, inBox ? plate : ground) >= 4.5, `${t.s}: ${t.fill}`);
      if (!inBox) assert.ok(contrast(t.fill, t.halo) >= 4.5, `${t.s}: ${t.fill} with an edge of ${t.halo}`);
    }
  }
});

test('an Arabic name keeps a thin edge, or its letters fill up', () => {
  const names = texts(draw(plot('LND-004'), 15)).filter((t) => isArabic(t.s) && t.edge);
  assert.ok(names.length >= 1);
  for (const t of names) assert.ok(t.edge <= t.size * 0.16, `${t.s}: ${t.edge}`);
});

test('a street that the map data spells in two ways is named once', () => {
  const l = plot('LND-020'), { lat, lng } = l.map, osm = osmRound(l.map);
  osm.roads = [
    { h: 'primary', en: 'Sari Road', ar: 'طريق صاري', pts: [[lng - 0.02, lat + 0.006], [lng, lat + 0.006]] },
    { h: 'primary', en: 'Sari Street', ar: 'شارع صاري', pts: [[lng, lat + 0.006], [lng + 0.02, lat + 0.006]] },
    { h: 'primary', en: null, ar: 'شارع صاري', pts: [[lng - 0.02, lat + 0.005], [lng + 0.02, lat + 0.005]] },
  ];
  assert.deepEqual(texts(landMapSvg(l, osm, 15)).map((t) => t.s).filter((s) => /Sari|صاري/.test(s)).sort(), ['Sari Street', 'شارع صاري']);
});

test('the names in the 18 pictures: streets written out, one spelling, and none of the slips of the map data', () => {
  const osm = JSON.parse(fs.readFileSync(path.join(root, 'scripts/media/land-osm.json'), 'utf8'));
  const names = new Set(plots.flatMap((l) => [17, 15].flatMap((z) => texts(landMapSvg(l, osm, z)).map((t) => t.s))));
  assert.deepEqual([...names].filter((n) => /\bSt\.|Abd Allah|Gabar|Aamninah|(^| )امنة|شارح|الجاسد|Sari Road|طريق صاري|عبد العزيز|Al-(Shatee|Rawdah|Salamah|Nahdah|Nuzha|Zahra)|Hera'a/.test(n)), []);
  for (const want of ['King Abdulaziz Road', 'Heraa Street', 'Sari Street', 'Al Khalidiyah', 'Al Shati']) assert.ok(names.has(want), want);
});

test('no street name runs under the plate, the north arrow or the scale', () => {
  const l = plot('LND-017'), osm = osmRound(l.map), k = 360 / (2 ** 17 * 256); // degrees of longitude in one pixel at zoom 17
  const lane = (en, x, y) => ({ h: 'primary', en, ar: null, pts: [-110, 110].map((d) => [l.map.lng + (x + d - W / 2) * k, l.map.lat - (y - H / 2) * k * Math.cos((l.map.lat * Math.PI) / 180)]) });
  osm.roads = [lane('Free Road', 860, 200), lane('Scale Road', (SCALE_BOX.left + SCALE_BOX.right) / 2, (SCALE_BOX.top + SCALE_BOX.bottom) / 2), lane('Plate Road', W / 2, SAFE.bottom - 60)];
  assert.deepEqual(texts(landMapSvg(l, osm, 17)).map((x) => x.s).filter((x) => / Road$/.test(x)), ['Free Road']);
});

test('a slip road is drawn thinner than the road it joins', () => {
  const l = plot('LND-004'), { lat, lng } = l.map, osm = osmRound(l.map);
  const widthOf = (h) => +landMapSvg(l, { ...osm, roads: [{ h, en: null, ar: null, pts: [[lng - 0.001, lat], [lng + 0.001, lat]] }] }, 17).match(/stroke-width="([\d.]+)" stroke-linecap="round"/)[1];
  assert.ok(widthOf('trunk_link') <= widthOf('trunk') * 0.6);
});

test('the credit of OpenStreetMap is in every picture, inside the part that every crop shows', () => {
  for (const l of plots) for (const z of [17, 15]) for (const words of [CREDIT, CREDIT_URL]) {
    const [t] = texts(draw(l, z)).filter((x) => x.s === words).map(span);
    assert.ok(t && t.left >= SAFE.left && t.right <= SAFE.right && t.top >= SAFE.top && t.bottom <= SAFE.bottom, `${l.sourceRef} z${z}: ${words}`);
    assert.ok(t.size >= 15);
  }
});

test('the plate says what the listing says: area and place in both languages', () => {
  for (const l of plots) {
    const s = texts(draw(l, 17)).map((t) => t.s), n = l.specs.plotSqm.toLocaleString('en-US');
    for (const want of [`${n} m²`, `${n} م²`, `${l.location.district.en}, ${l.location.city.en}`, `${l.location.district.ar}، ${l.location.city.ar}`]) assert.ok(s.includes(want), `${l.sourceRef}: ${want}`);
  }
});

test('a drawn street width stands in the text of the listing, at the same side', () => {
  // Where each side is written, listing by listing. A new wording fails here: read it, then change STREETS.
  const says = {
    'LND-004': [/on two 12-metre streets to the north and east/, { N: 12, E: 12 }],
    'LND-006': [/north-facing frontage of 21\.25 metres on a 16-metre street/, { N: 16 }],
    'LND-017': [/on a 16-metre south-facing street/, { S: 16 }],
    'LND-022': [/north-facing frontage on a 30-metre street/, { N: 30 }],
    'LND-025': [/on a 16-metre south-facing street/, { S: 16 }],
  };
  assert.deepEqual(STREETS, Object.fromEntries(Object.entries(says).map(([id, [, sides]]) => [id, sides])));
  for (const [id, [words, sides]] of Object.entries(says)) {
    assert.match(plot(id).description.en.join(' '), words, id);
    const widths = texts(draw(plot(id), 17)).map((t) => t.s).filter((s) => /^\d+ m$/.test(s) && s !== '100 m').sort();
    assert.deepEqual(widths, Object.values(sides).map((w) => `${w} m`).sort(), id);
  }
  for (const l of plots.filter((p) => !STREETS[p.sourceRef])) assert.ok(!texts(draw(l, 17)).some((t) => /^\d+ m$/.test(t.s) && t.s !== '100 m'), `${l.sourceRef}: no plan without sides`);
});

test('a plot without an exact pin gets no picture: it would show more than the page does', () => {
  const l = plot('LND-004'), osm = osmRound(l.map);
  assert.throws(() => landMapSvg({ ...l, map: null, mapPrecision: null }, osm, 17), /exact pin/);
  assert.throws(() => landMapSvg({ ...l, mapPrecision: 'district' }, osm, 17), /exact pin/);
  // The plots over the price cap stand in the source without a pin: no drawing can be made of them.
  for (const u of LISTINGS.filter((x) => x.type === 'land' && !x.map)) assert.throws(() => landMapSvg(u, osm, 17), /exact pin/, u.sourceRef);
});

test('water is on the right of a coast line, islands stay land', () => {
  const west = seaRings([[[300, 900], [300, -200]].reverse()]); // drawn downwards: the right side is the west
  assert.equal(west.sea.length, 1);
  assert.ok(Math.min(...west.sea[0].map((p) => p[0])) < 0 && Math.max(...west.sea[0].map((p) => p[0])) <= 300);
  const island = [[400, 300], [400, 400], [500, 400], [500, 300], [400, 300]]; // land on the left going round
  const { sea, islands } = seaRings([[[300, -200], [300, 900]], island]);
  assert.equal(sea.length, 1);
  assert.deepEqual(islands.concat(sea).filter((r) => r.length === 5 && r[0][0] === 400).length, 1);
  assert.equal(islands.length, 1);
});

test('the map data is asked for once, for the frames of the plots only, and never for buildings', () => {
  const q = overpassQuery([{ lat: 21.6, lng: 39.1 }, { lat: 21.601, lng: 39.101 }, { lat: 21.75, lng: 39.1 }]);
  assert.equal(q.match(/way\["highway"/g).length, 2, 'frames that overlap are one question');
  assert.doesNotMatch(q, /building|landuse|natural"="tree/);
});

test('the map data keeps only what a picture can show', () => {
  const pin = { lat: 21.6, lng: 39.1 }, near = { lat: 21.6, lon: 39.1 }, far = { lat: 22.5, lon: 40 };
  const way = (tags, geometry) => ({ type: 'way', tags, geometry });
  const out = trimOsm({ osm3s: { timestamp_osm_base: '2026-12-25T07:03:00Z' }, elements: [
    way({ highway: 'primary', name: 'شارع الملك', 'name:en': 'King Street' }, [near, { lat: 21.601, lon: 39.1 }, { lat: 22, lon: 39.1 }, far]),
    way({ highway: 'residential' }, [far, { lat: 22.6, lon: 40 }]),
    way({ highway: 'service' }, [{ lat: 21.612, lon: 39.1 }, { lat: 21.613, lon: 39.1 }]), // in the wide frame only, where such roads are not drawn
    way({ building: 'yes' }, [near, { lat: 21.601, lon: 39.1 }]),
    way({ natural: 'coastline' }, [near, { lat: 21.61, lon: 39.09 }]),
    { type: 'node', lat: 21.6, lon: 39.1, tags: { place: 'suburb', name: 'الشاطئ', 'name:en': 'Al-Shatee' } },
  ] }, [pin]);
  assert.deepEqual(out.roads, [{ h: 'primary', en: 'King Street', ar: 'شارع الملك', pts: [[39.1, 21.6], [39.1, 21.601], [39.1, 22]] }]);
  assert.deepEqual(out.coast, [[[39.1, 21.6], [39.09, 21.61]]]);
  assert.deepEqual(out.places, [{ en: 'Al-Shatee', ar: 'الشاطئ', at: [39.1, 21.6] }]);
  assert.match(out.source, /openstreetmap\.org\/copyright/);
  assert.match(out.licence, /ODbL/);
  assert.equal(out.date, '2026-12-25T07:03:00Z');
});

test('the names of places outside the frames of our plots are not kept', () => {
  const node = (lat, lon, en) => ({ type: 'node', lat, lon, tags: { place: 'suburb', 'name:en': en } });
  const out = trimOsm({ osm3s: { timestamp_osm_base: 'x' }, elements: [node(21.605, 39.105, 'Inside'), node(21.7, 39.1, 'Far North'), node(21.6, 39.2, 'Far East')] }, [{ lat: 21.6, lng: 39.1 }]);
  assert.deepEqual(out.places.map((p) => p.en), ['Inside']);
  // The data file in this repo is public: it holds nothing round a plot that the site does not show.
  const osm = JSON.parse(fs.readFileSync(path.join(root, 'scripts/media/land-osm.json'), 'utf8')), k = 360 / (2 ** 15 * 256);
  const near = ([lng, lat]) => LISTINGS.some((l) => l.map && Math.abs(lng - l.map.lng) <= (W / 2 + 60) * k && Math.abs(lat - l.map.lat) <= (H / 2 + 60) * k);
  for (const p of osm.places) assert.ok(near(p.at), p.en);
  for (const r of [...osm.roads.map((x) => x.pts), ...osm.coast]) assert.ok(r.some((p, i) => near(p) || (r[i + 1] && near([(p[0] + r[i + 1][0]) / 2, (p[1] + r[i + 1][1]) / 2]))), JSON.stringify(r[0]));
});

test('the scale is as long as the ground it names, and each street bar stands at its own side of the square', () => {
  const metresBetween = (a, b) => { // haversine, not the formula of the drawing
    const rad = Math.PI / 180, s = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
    return 2 * 6371008.8 * Math.asin(Math.sqrt(s));
  };
  for (const l of plots) for (const [z, metres] of [[17, 100], [15, 500]]) {
    const svg = draw(l, z), bar = svg.match(/<path d="M([\d.]+) [\d.]+V[\d.]+H([\d.]+)V[\d.]+" fill="none"/);
    const width = (Number(bar[2]) - Number(bar[1])) / (2 ** z * 256) * 360; // pixels to degrees of longitude
    const ground = metresBetween(l.map, { lat: l.map.lat, lng: l.map.lng + width });
    assert.ok(Math.abs(ground / metres - 1) < 0.02, `${l.sourceRef} z${z}: ${metres} m is drawn ${ground.toFixed(1)} m long`);
    assert.ok(texts(svg).some((t) => t.s === `${metres} m`));
  }
  for (const [id, sides] of Object.entries(STREETS)) {
    const rects = [...draw(plot(id), 17).matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" fill="([^"]+)"/g)].map((m) => ({ x: +m[1], y: +m[2], w: +m[3], h: +m[4], fill: m[5] }));
    const mid = (r) => [r.x + r.w / 2, r.y + r.h / 2], square = rects.find((r) => r.fill === 'none'), [cx, cy] = mid(square);
    const drawnAt = rects.filter((r) => r.fill === '#c8a96a').map((r) => { const [x, y] = mid(r); return Math.abs(x - cx) > Math.abs(y - cy) ? (x > cx ? 'E' : 'W') : (y > cy ? 'S' : 'N'); });
    assert.deepEqual(drawnAt.sort(), Object.keys(sides).sort(), id);
  }
});

test('the 18 pictures on the site are the drawings of today\'s plots (else: node scripts/media/land-maps.mjs)', () => {
  const read = (p) => fs.readFileSync(path.join(root, p));
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  const osm = JSON.parse(read('scripts/media/land-osm.json')), drawn = JSON.parse(read('scripts/media/land-maps.json'));
  const files = plots.flatMap((l) => [[`${l.sourceRef}.jpg`, l, 17], [`${l.sourceRef}-z15.jpg`, l, 15]]);
  assert.ok(files.length > 0);
  assert.deepEqual(Object.keys(drawn).sort(), files.map(([f]) => f).sort());
  assert.deepEqual(fs.readdirSync(path.join(root, 'public/land')), ['map'], 'nothing beside the drawings');
  assert.deepEqual(fs.readdirSync(path.join(root, 'public/land/map')).sort(), files.map(([f]) => f).sort(), 'no other file in public/land/map');
  for (const [f, l, z] of files) {
    assert.equal(sha(landMapSvg(l, osm, z)), drawn[f].svg, `${f}: the listing, the map data or the drawing changed`);
    assert.equal(sha(read(`public/land/map/${f}`)), drawn[f].jpg, `${f}: not the file that the script wrote`);
  }
});

test('the drawing is the same on a machine that is set to Arabic', () => {
  // Street names are put in order by letter, and that order differs from language to language.
  const code = `import fs from 'node:fs'; import { createHash } from 'node:crypto'; import { landMapSvg } from './scripts/media/land-map.mjs'; import { drawnPlots } from './scripts/media/land-osm.mjs'; import { LISTINGS } from './scripts/curate/listings.source.mjs';
    const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8')), osm = read('scripts/media/land-osm.json'), out = { locale: Intl.DateTimeFormat().resolvedOptions().locale };
    for (const l of drawnPlots(LISTINGS)) for (const [z, s] of [[17, ''], [15, '-z15']])
      out[l.sourceRef + s + '.jpg'] = createHash('sha256').update(landMapSvg(l, osm, z)).digest('hex');
    console.log(JSON.stringify(out));`;
  const env = { ...process.env, LANG: 'ar_SA.UTF-8', LC_ALL: 'ar_SA.UTF-8' };
  const { locale, ...svg } = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: root, env, encoding: 'utf8' }));
  assert.match(locale, /^ar/, 'the test really runs in Arabic');
  const drawn = JSON.parse(fs.readFileSync(path.join(root, 'scripts/media/land-maps.json'), 'utf8'));
  assert.deepEqual(svg, Object.fromEntries(Object.entries(drawn).map(([f, d]) => [f, d.svg])));
});

test('every place that cuts a picture shows the plate, the credit, the scale and the north arrow whole', () => {
  // width / height of the box: card and phone gallery, wide card and gallery, chat card, cover of the fact sheet, link preview.
  for (const [place, box] of [['4:3', 4 / 3], ['3:2', 3 / 2], ['16:10', 1.6], ['fact sheet', 1024 / 546], ['link preview', 1200 / 630]]) {
    const top = (H - W / box) / 2, foot = H - top;
    for (const b of [SAFE, SCALE_BOX]) assert.ok(b.top >= top && b.bottom <= foot && b.left >= 0 && b.right <= W, `${place}: rows ${top.toFixed(0)} to ${foot.toFixed(0)}`);
  }
  // A square (the small picture of a chat app) keeps the plate; the scale is beside it.
  assert.ok(SAFE.left >= (W - H) / 2 && SAFE.right <= W - (W - H) / 2);
  assert.ok(SCALE_BOX.left > SAFE.right, 'the scale stands beside the plate, not on it');
});
