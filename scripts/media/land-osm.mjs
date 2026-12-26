#!/usr/bin/env node
/* The map data behind the land pictures: streets, coast and district names of OpenStreetMap, cut to the frames of the
   plots → scripts/media/land-osm.json. Run it only when a plot is new or its pin moves, then run land-maps.mjs.
     node scripts/media/land-osm.mjs                  one question to the public data server (its rule:
                                                      https://dev.overpass-api.de/overpass-doc/en/preface/commons.html)
     node scripts/media/land-osm.mjs --from raw.json  the same from a saved answer
   The data is © OpenStreetMap contributors, under the Open Database License (ODbL) 1.0: the pages carry the credit, and
   land-osm.json, the part of the data that the pictures are drawn from, is in this repo under the same licence.
   Never ask for buildings: the pictures show none. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LISTINGS } from '../curate/listings.source.mjs';
import { globalPx, W, H } from './land-map.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'scripts', 'media', 'land-osm.json');
const SERVER = 'https://overpass-api.de/api/interpreter';
const ROADS = 'motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|pedestrian|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';
const NEAR_ONLY = /^(service|pedestrian)$/; // land-map.mjs draws these in the close picture only
const MARGIN = 60; // pixels round a frame; more than land-map.mjs cuts the coast at

/** The plots that have a picture: land with its own pin. A pin in listings.source.mjs is always the exact one, and a plot
    over the price cap has none there (rules.mjs overCapLandLeaks). */
export const drawnPlots = (listings) => listings.filter((l) => l.type === 'land' && l.map && (l.mapPrecision ?? 'exact') === 'exact').map((l) => ({ ...l, mapPrecision: 'exact' }));

/** The box of a picture as [south, west, north, east]. */
function frameBox({ lat, lng }, z) {
  const n = 2 ** z * 256, c = globalPx(lat, lng, z);
  const back = (x, y) => [(Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI, (x / n) * 360 - 180];
  return [...back(c.x - W / 2 - MARGIN, c.y + H / 2 + MARGIN), ...back(c.x + W / 2 + MARGIN, c.y - H / 2 - MARGIN)];
}

/** One question for all plots; frames that overlap are joined, so nothing is asked twice. */
export function overpassQuery(pins) {
  const boxes = pins.map((p) => frameBox(p, 15));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (a[0] >= b[2] || b[0] >= a[2] || a[1] >= b[3] || b[1] >= a[3]) continue;
    boxes[i] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
    boxes.splice(j, 1);
    i = -1; break; // the joined box may touch an earlier one
  }
  const ask = (b) => { const at = `(${b.map((v) => v.toFixed(5)).join(',')})`; return `way["highway"~"^(${ROADS})$"]${at};way["natural"="coastline"]${at};node["place"~"^(suburb|neighbourhood|quarter|district)$"]${at};`; };
  return `[out:json][timeout:50];(${boxes.map(ask).join('')});out geom;`;
}

const round = (g) => [+g.lon.toFixed(5), +g.lat.toFixed(5)]; // about 1 m, one pixel of the close picture
const names = (t) => ({
  en: t['name:en'] || (/^[\x20-\x7e]+$/.test(t.name || '') ? t.name : null),
  ar: t['name:ar'] || (/[؀-ۿ]/.test(t.name || '') ? t.name : null),
});

/** The parts of a line that touch one of the boxes, each with the point before and after. */
function cut(geometry, boxes) {
  const parts = [];
  let on = false;
  for (let i = 1; i < geometry.length; i++) {
    const a = geometry[i - 1], b = geometry[i];
    const hit = boxes.some(([s, w, n, e]) => Math.max(a.lat, b.lat) >= s && Math.min(a.lat, b.lat) <= n && Math.max(a.lon, b.lon) >= w && Math.min(a.lon, b.lon) <= e);
    if (hit && !on) parts.push([round(a)]);
    if (hit) parts.at(-1).push(round(b));
    on = hit;
  }
  return parts;
}

/** The server's answer → what land-map.mjs draws. */
export function trimOsm(answer, pins) {
  const wide = pins.map((p) => frameBox(p, 15)), close = pins.map((p) => frameBox(p, 17));
  const ways = answer.elements.filter((e) => e.type === 'way');
  return {
    source: '© OpenStreetMap contributors, https://www.openstreetmap.org/copyright',
    licence: 'Open Database License (ODbL) 1.0, https://opendatacommons.org/licenses/odbl/1-0/',
    date: answer.osm3s.timestamp_osm_base,
    roads: ways.filter((e) => e.tags.highway).flatMap((e) => cut(e.geometry, NEAR_ONLY.test(e.tags.highway) ? close : wide).map((pts) => ({ h: e.tags.highway, ...names(e.tags), pts }))),
    coast: ways.filter((e) => e.tags.natural === 'coastline').flatMap((e) => cut(e.geometry, wide)),
    places: answer.elements.filter((e) => e.type === 'node' && e.tags?.place && wide.some(([s, w, n, east]) => e.lat >= s && e.lat <= n && e.lon >= w && e.lon <= east))
      .map((e) => ({ ...names(e.tags), at: round(e) })),
  };
}

/** One street or line in one row, so that a change of the data can be read in a diff. */
const rows = (d) => `{\n${Object.entries(d).map(([k, v]) => `${JSON.stringify(k)}: ${Array.isArray(v) ? `[\n${v.map((x) => JSON.stringify(x)).join(',\n')}\n]` : JSON.stringify(v)}`).join(',\n')}\n}\n`;

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const pins = drawnPlots(LISTINGS).map((l) => l.map);
  const from = process.argv.indexOf('--from');
  let answer;
  if (from > 0) answer = JSON.parse(fs.readFileSync(process.argv[from + 1], 'utf8'));
  else {
    const res = await fetch(SERVER, { method: 'POST', body: new URLSearchParams({ data: overpassQuery(pins) }), headers: { 'user-agent': 'land-map-drawing/1.0' }, signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`${SERVER}: HTTP ${res.status}. Try later, not again and again.`);
    answer = await res.json();
  }
  const data = trimOsm(answer, pins);
  if (!data.roads.length) throw new Error('no streets in the answer: land-osm.json stays as it is');
  fs.writeFileSync(OUT, rows(data));
  console.log(`${path.relative(ROOT, OUT)}: ${pins.length} plots, ${data.roads.length} streets, ${data.coast.length} coast lines, ${data.places.length} names, ${Math.round(fs.statSync(OUT).size / 1024)} KB, data of ${data.date}`);
}
