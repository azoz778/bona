#!/usr/bin/env node
/* Draws the pictures of the land plots → public/land/map/<PLOT-ID>.jpg (zoom 17) and <PLOT-ID>-z15.jpg (zoom 15), 1024x768,
   for every curated land plot with a pin (scripts/curate/listings.source.mjs). What may be in a picture: land-map.mjs. The
   map data: land-osm.mjs.
     node scripts/media/land-maps.mjs            all plots (a few seconds, no network)
     node scripts/media/land-maps.mjs LND-004    only these plots
   Run it after a change of a plot's area, place name, pin or street text; scripts/test/land-map.test.mjs fails until you
   do. For a new plot run it before scripts/curate/build.mjs, which wants the pictures to be there. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { LISTINGS } from '../curate/listings.source.mjs';
import { landMapSvg, W, H } from './land-map.mjs';
import { drawnPlots } from './land-osm.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'public', 'land', 'map');
const RECORD = path.join(ROOT, 'scripts', 'media', 'land-maps.json');
const FONTS = path.join(ROOT, 'services', 'intake', 'assets', 'fonts'); // Montserrat and Tajawal as TTF: sharp cannot read the site's woff2 files
const sha = (b) => createHash('sha256').update(b).digest('hex');

const only = process.argv.slice(2);
const all = drawnPlots(LISTINGS);
const unknown = only.filter((id) => !all.some((l) => l.sourceRef === id));
if (unknown.length) { console.error(`no curated land plot with a pin: ${unknown.join(', ')}`); process.exit(1); }
const osm = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'media', 'land-osm.json'), 'utf8'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'land-fonts-'));
try {
  fs.writeFileSync(path.join(tmp, 'fonts.conf'), `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${FONTS}</dir><cachedir>${tmp}/cache</cachedir></fontconfig>`);
  process.env.FONTCONFIG_FILE = path.join(tmp, 'fonts.conf'); // read when sharp loads, so sharp comes after it
  const { default: sharp } = await import('sharp');
  fs.mkdirSync(OUT, { recursive: true });
  const record = fs.existsSync(RECORD) ? JSON.parse(fs.readFileSync(RECORD, 'utf8')) : {};
  for (const l of all.filter((p) => !only.length || only.includes(p.sourceRef))) for (const [z, suffix] of [[17, ''], [15, '-z15']]) {
    const file = `${l.sourceRef}${suffix}.jpg`, svg = landMapSvg(l, osm, z);
    const jpg = await sharp(Buffer.from(svg), { density: 144 }).resize(W, H).jpeg({ quality: 88, mozjpeg: true }).toBuffer();
    fs.writeFileSync(path.join(OUT, file), jpg);
    record[file] = { svg: sha(svg), jpg: sha(jpg) };
    console.log(`public/land/map/${file} ${Math.round(jpg.length / 1024)} KB`);
  }
  const files = all.flatMap((l) => [`${l.sourceRef}.jpg`, `${l.sourceRef}-z15.jpg`]);
  fs.writeFileSync(RECORD, `${JSON.stringify(Object.fromEntries(files.filter((f) => record[f]).map((f) => [f, record[f]])), null, 1)}\n`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
