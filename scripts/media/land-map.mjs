/* Draws the two pictures of a land plot as a map: pure functions, listing + OpenStreetMap data in, SVG text out.
   scripts/media/land-maps.mjs renders them to public/land/map/<PLOT-ID>.jpg (zoom 17) and <PLOT-ID>-z15.jpg (zoom 15).

   What is in a picture, and nothing else:
     - streets, street names, coast, district names: OpenStreetMap data (scripts/media/land-osm.json, ODbL).
     - the pin, the area, the place and the street widths: our own listing, already on the page.
   No building, tree or plot outline: we hold no outline of any plot, and a guessed one would be a claim about the deed.
   The credit is part of the picture and stays inside SAFE, the part that every crop of the site shows. On a card or a
   phone it is small there, so the pages write it beside the picture as well: isDrawnMap in src/lib/listings.ts. */

export const W = 1024;
export const H = 768;
const TILE = 256;

/** Every crop in use keeps these two boxes whole: 4:3 card, 3:2 gallery, 16:10 chat card, 1.9:1 link preview and the
    cover of the fact sheet. SAFE is in a square as well. The plate stands at the foot of SAFE, scale and north beside it. */
export const SAFE = { left: 224, right: 800, top: 120, bottom: 648 };
export const SCALE_BOX = { left: 816, right: 1000, top: 578, bottom: 648 };

export const CREDIT = '© OpenStreetMap contributors';
export const CREDIT_URL = 'openstreetmap.org/copyright';

/** Street widths in metres by the side of the plot, copied from the listing's own text (land-map.test.mjs checks each one
    against it). Only plots whose text names the side: a width without a side cannot be drawn. */
export const STREETS = {
  'LND-004': { N: 12, E: 12 },
  'LND-006': { N: 16 },
  'LND-017': { S: 16 },
  'LND-022': { N: 30 },
  'LND-025': { S: 16 },
};

/** OpenStreetMap's spelling → the spelling this site uses for the same place, and plain slips of the pen in the data. */
const SPELLING = {
  'Al-Shatee': 'Al Shati', 'Al Khalidiyyah': 'Al Khalidiyah', 'Al-Zahra': 'Al Zahra', 'Al-Rawdah': 'Al Rawdah',
  'Al-Salamah': 'Al Salamah', 'Al-Nahdah': 'Al Nahda', 'Al-Nuzha': 'Al Nuzhah', "Hera'a Street": 'Heraa Street',
  'Sari Road': 'Sari Street', 'طريق صاري': 'شارع صاري', 'Abd Allah Al Gabar Street': 'Abdullah Al-Jabbar Street',
  'Aamninah Bint Wahb Street': 'Aminah Bint Wahb Street', 'شارع امنة بنت وهب': 'شارع آمنة بنت وهب',
};
const spell = (s) => SPELLING[s] ?? s?.replace(/ St\.$/, ' Street').replace('عبد العزيز', 'عبدالعزيز');

// Colours of the site: src/styles/global.css (@theme).
const C = {
  land: '#f5f1ea', sea: '#d9d0c1', seaLine: '#cdc3b1', coast: '#8f8676', plate: '#0f1214', hairline: '#2a2f33',
  ink: '#0f1214', name: '#5f5a53', white: '#f5f1ea', soft: '#d9d0c1', gold: '#c8a96a',
};
// Line widths are drawing widths, not street widths. [zoom 17, zoom 15, colour, label size at 17, label size at 15]
const ROAD = {
  motorway: [18, 7, '#b8934c', 19, 16], trunk: [18, 7, '#b8934c', 19, 16], primary: [16, 6, '#b8934c', 19, 16],
  secondary: [13, 4.5, '#c8a96a', 18, 15], tertiary: [10, 3, '#c4b393', 16, 0],
  unclassified: [7, 1.8, '#c9bdaa', 0, 0], residential: [7, 1.8, '#c9bdaa', 0, 0], living_street: [7, 1.8, '#c9bdaa', 0, 0],
  pedestrian: [4, 0, '#d3c9b9', 0, 0], service: [3.5, 0, '#d3c9b9', 0, 0],
};
const ORDER = ['service', 'pedestrian', 'living_street', 'residential', 'unclassified', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'];
const classOf = (h) => String(h).replace(/_link$/, '');

const SANS = "'Montserrat','Tajawal'";
const ARAB = "'Tajawal'";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const r1 = (n) => Math.round(n * 10) / 10;

/** Web Mercator pixel of a point at a zoom (the pin is the centre of the picture). */
export function globalPx(lat, lng, z) {
  const n = 2 ** z * TILE;
  const s = Math.sin((lat * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
}
export const metresPerPx = (lat, z) => (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;

/** Projector for one frame: [lng, lat] → [x, y] in the picture. */
export function framer(pin, z) {
  const c = globalPx(pin.lat, pin.lng, z);
  return ([lng, lat]) => { const p = globalPx(lat, lng, z); return [p.x - c.x + W / 2, p.y - c.y + H / 2]; };
}

const PAD = 40; // the coast is cut a little outside the picture, so its border walk never shows
const BOX = { x0: -PAD, y0: -PAD, x1: W + PAD, y1: H + PAD };

/** The part of a segment inside BOX as [t0, t1], or null (Liang–Barsky). */
function clip([ax, ay], [bx, by]) {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  for (const [p, q] of [[-dx, ax - BOX.x0], [dx, BOX.x1 - ax], [-dy, ay - BOX.y0], [dy, BOX.y1 - ay]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; } else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  return [t0, t1];
}

/** Join lines end to start, keeping their direction (OpenStreetMap: land on the left, water on the right). */
export function joinLines(lines) {
  const key = (p) => `${p[0]},${p[1]}`;
  const rest = new Set(lines.filter((l) => l.length > 1));
  const byStart = new Map([...rest].map((l) => [key(l[0]), l]));
  const byEnd = new Map([...rest].map((l) => [key(l[l.length - 1]), l]));
  const out = [];
  for (const first of rest) {
    if (!rest.delete(first)) continue;
    let line = [...first];
    for (let n; (n = byStart.get(key(line[line.length - 1]))) && rest.delete(n);) line = line.concat(n.slice(1));
    for (let p; (p = byEnd.get(key(line[0]))) && rest.delete(p);) line = p.slice(0, -1).concat(line);
    out.push(line);
  }
  return out;
}

/** Clockwise position of a border point on BOX, 0..4 (top, right, bottom, left). */
function borderPos([x, y]) {
  const w = BOX.x1 - BOX.x0, h = BOX.y1 - BOX.y0;
  const d = [Math.abs(y - BOX.y0), Math.abs(x - BOX.x1), Math.abs(y - BOX.y1), Math.abs(x - BOX.x0)];
  const side = d.indexOf(Math.min(...d));
  return side + [(x - BOX.x0) / w, (y - BOX.y0) / h, (BOX.x1 - x) / w, (BOX.y1 - y) / h][side];
}
const CORNER = [[BOX.x0, BOX.y0], [BOX.x1, BOX.y0], [BOX.x1, BOX.y1], [BOX.x0, BOX.y1]];
const area = (ring) => ring.reduce((a, [x, y], i) => { const [u, v] = ring[(i + 1) % ring.length]; return a + x * v - u * y; }, 0) / 2;

/** Sea areas of a frame from its coast lines (picture pixels). `sea` rings are water, `islands` are land inside water.
    An open line leaves the frame, and the water on its right is closed by walking the border clockwise. */
export function seaRings(coast) {
  const open = [], sea = [], islands = [];
  for (const line of joinLines(coast)) {
    const closed = line.length > 3 && line[0][0] === line[line.length - 1][0] && line[0][1] === line[line.length - 1][1];
    const parts = [];
    let cur = null;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], c = clip(a, b);
      if (!c) { cur = null; continue; }
      const at = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (!cur) { cur = { pts: [at(c[0])], enters: c[0] > 0, leaves: false }; parts.push(cur); }
      cur.pts.push(at(c[1]));
      if (c[1] < 1) { cur.leaves = true; cur = null; }
    }
    if (closed && parts.length === 1 && !parts[0].enters && !parts[0].leaves) {
      // Pixels run downwards, so a ring with land inside (land on the left) has a negative area here.
      (area(line) < 0 ? islands : sea).push(line);
      continue;
    }
    if (closed && parts.length > 1 && !parts[0].enters) { // the ring starts inside the frame: first and last part are one
      const last = parts.pop();
      parts[0] = { pts: last.pts.concat(parts[0].pts.slice(1)), enters: last.enters, leaves: parts[0].leaves };
    }
    open.push(...parts.filter((p) => p.enters && p.leaves)); // a line that ends inside the frame closes nothing
  }
  const starts = open.map((p) => borderPos(p.pts[0]));
  const used = new Set();
  for (let i = 0; i < open.length; i++) {
    if (used.has(i)) continue;
    const ring = [];
    for (let k = i; !used.has(k);) {
      used.add(k);
      ring.push(...open[k].pts);
      const from = borderPos(open[k].pts[open[k].pts.length - 1]);
      const gap = (j) => (((starts[j] - from) % 4) + 4) % 4;
      const next = open.map((_, j) => j).sort((a, b) => gap(a) - gap(b))[0];
      for (let s = Math.floor(from) + 1; s <= from + gap(next); s++) ring.push(CORNER[s % 4]);
      k = next;
    }
    sea.push(ring);
  }
  return { sea, islands };
}

const pathOf = (pts, close = false) => `M${pts.map(([x, y]) => `${r1(x)} ${r1(y)}`).join('L')}${close ? 'Z' : ''}`;
const inFrame = (pts) => {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return Math.max(...xs) > 0 && Math.min(...xs) < W && Math.max(...ys) > 0 && Math.min(...ys) < H;
};

/** Discs along a label: a cheap overlap test that also works for turned text. */
function discs(x, y, width, size, deg) {
  const a = (deg * Math.PI) / 180, n = Math.max(2, Math.ceil(width / size)), out = [];
  for (let i = 0; i <= n; i++) { const t = (i / n - 0.5) * width; out.push([x + t * Math.cos(a), y + t * Math.sin(a), size * 0.75]); }
  return out;
}
const free = (d, taken, boxes) => d.every(([x, y, r]) =>
  x - r > 10 && x + r < W - 10 && y - r > 10 && y + r < H - 10
  && boxes.every((b) => x + r < b.left || x - r > b.right || y + r < b.top || y - r > b.bottom)
  && taken.every(([u, v, s]) => Math.hypot(x - u, y - v) > r + s));

/** Where a name fits on its street: a straight stretch as long as the text, the nearest one to the pin that is free. */
function placeOnLine(lines, width, size, taken, boxes) {
  let best = null;
  for (const line of lines) {
    const at = [0];
    for (let i = 1; i < line.length; i++) at.push(at[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    const total = at[at.length - 1];
    const point = (s) => {
      let i = 1; while (i < at.length - 1 && at[i] < s) i++;
      const t = (s - at[i - 1]) / (at[i] - at[i - 1] || 1);
      return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t];
    };
    for (let s = width / 2; s <= total - width / 2; s += 12) {
      const a = point(s - width / 2), b = point(s + width / 2), m = point(s);
      const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (chord < width * 0.985) continue;
      const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2;
      if (Math.hypot(m[0] - x, m[1] - y) > size * 0.25) continue;
      let deg = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
      if (deg > 90) deg -= 180; else if (deg <= -90) deg += 180;
      const d = discs(x, y, width, size, deg);
      const far = Math.hypot(x - W / 2, y - H / 2);
      if ((!best || far < best.far) && free(d, taken, boxes)) best = { x, y, deg, far, d };
    }
  }
  return best;
}

/** In a right-to-left text the start is the right end: `anchor` below is meant by eye, left = start. */
const FLIP = { start: 'end', middle: 'middle', end: 'start' };
const isArabic = (s) => /[؀-ۿ]/.test(s);
const widthOf = (s, size) => s.length * size * (isArabic(s) ? 0.5 : 0.62);
function text(x, y, s, { size, fill = C.white, weight = 500, family, anchor = 'middle', halo, deg = 0 }) {
  const ar = isArabic(s);
  const at = deg ? ` transform="rotate(${r1(deg)} ${r1(x)} ${r1(y)})"` : '';
  // Arabic letters are joined and thin: an edge as wide as the Latin one fills them up.
  const edge = halo ? ` stroke="${halo}" stroke-width="${r1(size * (ar ? 0.14 : 0.28))}" stroke-linejoin="round" paint-order="stroke"` : '';
  return `<text x="${r1(x)}" y="${r1(y + size * 0.35)}" font-family="${family ?? (ar ? ARAB : SANS)}" font-weight="${weight}" font-size="${size}" fill="${fill}" text-anchor="${ar ? FLIP[anchor] : anchor}"${ar ? ' direction="rtl"' : ''}${edge}${at}>${esc(s)}</text>`;
}

/** The small street plan: the plot as a plain square, a bar on each side that has a street, its width in metres. */
function streetPlan(cx, cy, sides) {
  const q = 22, gap = 7, bar = 5, out = [`<rect x="${cx - q}" y="${cy - q}" width="${q * 2}" height="${q * 2}" fill="none" stroke="${C.white}" stroke-width="1.5"/>`];
  const at = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };
  for (const [side, width] of Object.entries(sides)) {
    const [dx, dy] = at[side], d = q + gap, long = q * 2 + 12;
    const x = cx + dx * d, y = cy + dy * d;
    out.push(dx ? `<rect x="${x - (dx < 0 ? bar : 0)}" y="${cy - long / 2}" width="${bar}" height="${long}" fill="${C.gold}"/>`
      : `<rect x="${cx - long / 2}" y="${y - (dy < 0 ? bar : 0)}" width="${long}" height="${bar}" fill="${C.gold}"/>`);
    out.push(text(cx + dx * (d + bar + 22), cy + dy * (d + bar + 11), `${width} m`, { size: 15, fill: C.white }));
  }
  return out.join('');
}

/** One picture as SVG. `osm` = { roads: [{ h, en, ar, pts }], coast: [pts], places: [{ en, ar, at }] }, points [lng, lat]. */
export function landMapSvg(listing, osm, z) {
  const { map: pin, mapPrecision, sourceRef: id, location: loc } = listing;
  if (!pin || mapPrecision !== 'exact') throw new Error(`${id}: a map picture needs an exact pin that the page already shows`);
  const near = z >= 17;
  const to = framer(pin, z);
  const out = [];

  const { sea, islands } = seaRings(osm.coast.map((l) => l.map(to)));
  const rings = [...sea, ...islands].map((r) => pathOf(r, true)).join('');
  if (sea.length) {
    out.push(`<path d="${rings}" fill="${C.sea}" fill-rule="evenodd"/><path d="${rings}" fill="url(#sea)" fill-rule="evenodd"/>`);
    out.push(`<path d="${osm.coast.map((l) => l.map(to)).filter(inFrame).map((l) => pathOf(l)).join('')}" fill="none" stroke="${C.coast}" stroke-width="1.5"/>`);
  }

  const roads = osm.roads.map((r) => ({ ...r, cls: classOf(r.h), link: r.h.endsWith('_link'), px: r.pts.map(to) })).filter((r) => ROAD[r.cls] && inFrame(r.px));
  for (const cls of ORDER) for (const link of [true, false]) {
    const width = r1(ROAD[cls][near ? 0 : 1] * (link ? 0.5 : 1));
    const d = roads.filter((r) => r.cls === cls && r.link === link).map((r) => pathOf(r.px)).join('');
    if (width && d) out.push(`<path d="${d}" fill="none" stroke="${ROAD[cls][2]}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`);
  }

  const sides = near ? STREETS[id] : undefined;
  const plate = { left: SAFE.left, right: SAFE.right, top: SAFE.bottom - (sides ? 172 : near ? 132 : 104), bottom: SAFE.bottom };
  const boxes = [plate, SCALE_BOX];
  const taken = [[W / 2, H / 2, 46]];

  // District names first (wide picture), then street names, the big streets before the small ones.
  if (!near) for (const p of osm.places) {
    const [x, y] = to(p.at), en = spell(p.en);
    const rows = [[en, y - 13], [p.ar, y + 13]].filter(([s]) => s);
    const d = rows.flatMap(([s, v]) => discs(x, v, widthOf(s, 20), 20, 0));
    if (!free(d, taken, boxes)) continue;
    taken.push(...d);
    for (const [s, v] of rows) out.push(text(x, v, s, { size: 20, fill: C.name, halo: C.land }));
  }
  // One street = one name, also where the data spells it in two ways or leaves one language out on a part of it.
  const named = [];
  for (const r of roads) {
    const size = ROAD[r.cls][near ? 3 : 4], en = spell(r.en), ar = spell(r.ar);
    if (!size || r.link || !(en || ar)) continue;
    const had = named.find((n) => (en && n.en ? n.en === en : ar && n.ar === ar));
    if (!had) { named.push({ en, ar, size, cls: r.cls, lines: [r.px] }); continue; }
    had.lines.push(r.px);
    had.en ??= en; had.ar ??= ar;
    if (ORDER.indexOf(r.cls) > ORDER.indexOf(had.cls)) Object.assign(had, { cls: r.cls, size });
  }
  for (const n of named.sort((a, b) => ORDER.indexOf(b.cls) - ORDER.indexOf(a.cls) || (a.en ?? a.ar).localeCompare(b.en ?? b.ar, 'en'))) {
    const lines = joinLines(n.lines);
    for (const s of [n.en, n.ar]) {
      const at = s && placeOnLine(lines, widthOf(s, n.size), n.size, taken, boxes);
      if (!at) continue;
      taken.push(...at.d);
      out.push(text(at.x, at.y, s, { size: n.size, halo: C.land, deg: at.deg, fill: C.ink }));
    }
  }

  // The pin, at the centre of the picture: the point the page's own map link opens.
  out.push(`<circle cx="${W / 2}" cy="${H / 2}" r="25" fill="${C.ink}" fill-opacity=".14" stroke="${C.ink}" stroke-width="2.5"/><circle cx="${W / 2}" cy="${H / 2}" r="9" fill="${C.ink}" stroke="${C.land}" stroke-width="2"/>`);

  // The plate: our own facts, then the credit.
  const place = (l) => `${loc.district[l]}${l === 'ar' ? '، ' : ', '}${loc.city[l]}`;
  const sqm = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(listing.specs.plotSqm);
  const L = plate.left + 24, R = plate.right - 24, foot = plate.bottom - 22;
  out.push(`<rect x="${plate.left}" y="${plate.top}" width="${plate.right - plate.left}" height="${plate.bottom - plate.top}" fill="${C.plate}" stroke="${C.hairline}"/>`);
  if (near) {
    const y = plate.top + (sides ? 48 : 34);
    const size = sides ? 26 : 36; // the street plan stands between the two
    out.push(text(L, y, `${sqm} m²`, { size, anchor: 'start' }), text(R, y, `${sqm} م²`, { size, anchor: 'end' }));
    out.push(text(L, y + 34, place('en'), { size: sides ? 16 : 17, fill: C.soft, anchor: 'start' }), text(R, y + 34, place('ar'), { size: 19, fill: C.soft, anchor: 'end' }));
    if (sides) out.push(streetPlan(W / 2, plate.top + 65, sides));
  } else {
    const room = (R - L - 24) / (widthOf(place('en'), 22) + widthOf(place('ar'), 24)); // a long place name gets smaller letters
    const size = r1(22 * Math.min(1, room));
    out.push(text(L, plate.top + 32, place('en'), { size, anchor: 'start' }), text(R, plate.top + 32, place('ar'), { size: size + 2, anchor: 'end' }));
  }
  out.push(`<path d="M${plate.left} ${plate.bottom - 44}H${plate.right}" stroke="${C.hairline}"/>`);
  out.push(text(L, foot, CREDIT, { size: 18, anchor: 'start' }), text(R, foot, CREDIT_URL, { size: 15, fill: C.soft, anchor: 'end' }));

  // Scale and north, beside the plate.
  const metres = near ? 100 : 500, len = metres / metresPerPx(pin.lat, z), b = SCALE_BOX, x0 = b.left + 18, y1 = b.top + 48, n = b.right - 24;
  out.push(`<rect x="${b.left}" y="${b.top}" width="${b.right - b.left}" height="${b.bottom - b.top}" fill="${C.plate}"/>`);
  out.push(`<path d="M${x0} ${y1 - 7}V${y1}H${r1(x0 + len)}V${y1 - 7}" fill="none" stroke="${C.gold}" stroke-width="1.5"/>`, text(x0 + len / 2, y1 - 20, `${metres} m`, { size: 15 }));
  out.push(`<path d="M${n} ${b.top + 12}l9 24l-9 -6l-9 6z" fill="${C.gold}"/>`, text(n, b.top + 52, 'N', { size: 15 }));

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs><pattern id="sea" width="8" height="8" patternUnits="userSpaceOnUse"><path d="M0 4H8" stroke="${C.seaLine}" stroke-width="1"/></pattern></defs><rect width="${W}" height="${H}" fill="${C.land}"/>${out.join('')}</svg>`;
}
