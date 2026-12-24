#!/usr/bin/env node
/**
 * The middle sizes of the listing photos on TK's storage (24 Dec 2026).
 *
 *   node scripts/media/storage-pictures.mjs             make and upload what is missing, write the list
 *   node scripts/media/storage-pictures.mjs --dry-run   say what is missing, change nothing
 *
 * Beside website-thumbs/<name>.webp (400 px) it puts <name>-800, -1200, -1440, -1600 and -2560.webp, for the first photo
 * of a listing also <name>-phone.webp (the cut for the home hero on a phone), and writes the real widths
 * to src/data/storage-pictures.json, which src/lib/pictures.mjs reads. TK's site makes the 800 and the 1200 file in the
 * same place under the same name, so a file that is there is measured and used, NEVER written again.
 * Run it by hand after new TK listings arrive: until then their photos keep the thumbnail and the JPEG.
 * Needs TK_STORAGE_USER and TK_STORAGE_PASS in the environment (never in this public repo).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { middle } from './build-pictures.mjs';
import { WIDTHS, cutSize, quality, storedName } from '../../src/lib/pictures.mjs';

const HOST = 'https://tk-storage.azoz.uk', THUMBS = '/tk-estate-media/website-thumbs/';

/** Every photo on the storage that has a thumbnail there, each once. `first` = the first photo of a listing, centred. */
export function photosOf(listings) {
  const out = new Map();
  for (const l of listings) for (const [i, img] of (l.images ?? []).entries()) {
    if (!img.src?.startsWith(`${HOST}/`) || !img.thumb?.startsWith(HOST + THUMBS)) continue;
    const name = storedName(img), first = (i === 0 && !img.focus) || Boolean(out.get(name)?.first);
    out.set(name, { name, src: img.src, thumb: img.thumb, first });
  }
  return [...out.values()];
}
const size = async (buf) => { const { autoOrient } = await sharp(buf).metadata(); return { w: autoOrient.width, h: autoOrient.height }; };

/** Completes the files of each photo that is not complete in `before`. `io` = { get(url), exists(url), put(url, body) }. */
export async function completePhotos(photos, before, io, dry = false) {
  const known = {}, failed = [], queue = [...photos];
  const one = async ({ name, src, thumb, first }) => {
    const b = before[name];
    if (b && WIDTHS.every((w) => b.variants[w]) && (b.phone || !first || !cutSize(b.original))) { known[name] = before[name]; return; }
    const url = (w) => thumb.replace(/\.webp$/, `-${w}.webp`);
    const have = new Map();
    const ask = first ? [...WIDTHS, 'phone'] : WIDTHS;
    for (const w of ask) have.set(w, await io.exists(url(w)));
    if (dry) { console.log(`${name}: missing ${ask.filter((w) => !have.get(w)).join(', ') || 'nothing'}`); return; }
    const photo = await io.get(src), original = await size(photo), variants = {};
    for (const w of WIDTHS) {
      let file;
      if (have.get(w)) file = await io.get(url(w));
      else {
        file = await sharp(photo).rotate().resize({ width: w, withoutEnlargement: true }).webp({ quality: quality(w), effort: 4 }).toBuffer();
        await io.put(url(w), file);
      }
      variants[w] = (await size(file)).w;
    }
    known[name] = { original, variants };
    const cut = first && cutSize(original);
    if (cut) {
      const file = have.get('phone') ? await io.get(url('phone')) : await middle(sharp(photo).rotate(), original.w, cut).webp({ quality: 82, effort: 4 }).toBuffer();
      if (!have.get('phone')) await io.put(url('phone'), file);
      known[name].phone = (await size(file)).w;
    }
  };
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) { const p = queue.shift(); try { await one(p); } catch (e) { failed.push(`${p.name}: ${e.message}`); } }
  }));
  return { known: Object.fromEntries(Object.keys(known).sort().map((k) => [k, known[k]])), failed };
}

/* The storage. Cloudflare in front of it keeps a 404 for 4 hours, so a question about a file that may be missing goes
   with a throw-away query and never to the address the site will use. */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0 Safari/537.36';
const read = (url, headers = {}) => fetch(`${url}?cb=${crypto.randomBytes(6).toString('hex')}`, { headers: { 'user-agent': UA, ...headers } });
async function exists(url) {
  const res = await read(url, { range: 'bytes=0-0' });
  await res.arrayBuffer();
  if (res.status === 200 || res.status === 206) return true;
  if (res.status === 404) return false;
  throw new Error(`${url} -> ${res.status}`); // not "missing": do not write on a storage that does not answer
}
async function get(url) {
  const res = await read(url);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
/** A signed S3 PUT (SigV4, path style). `if-none-match: *` makes the storage itself refuse to write over a file. */
async function put(url, body) {
  const hash = (b) => crypto.createHash('sha256').update(b).digest('hex'), mac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
  const u = new URL(url), at = new Date().toISOString().replace(/[:-]|\.\d{3}/g, ''), scope = `${at.slice(0, 8)}/us-east-1/s3/aws4_request`;
  const headers = { 'content-type': 'image/webp', host: u.host, 'if-none-match': '*', 'x-amz-content-sha256': hash(body), 'x-amz-date': at };
  const names = Object.keys(headers).join(';');
  const request = ['PUT', u.pathname, '', ...Object.entries(headers).map(([k, v]) => `${k}:${v}`), '', names, hash(body)].join('\n');
  const key = scope.split('/').reduce(mac, `AWS4${process.env.TK_STORAGE_PASS}`);
  const signature = mac(key, ['AWS4-HMAC-SHA256', at, scope, hash(request)].join('\n')).toString('hex');
  const res = await fetch(url, { method: 'PUT', body, headers: { ...headers, 'user-agent': UA, authorization: `AWS4-HMAC-SHA256 Credential=${process.env.TK_STORAGE_USER}/${scope}, SignedHeaders=${names}, Signature=${signature}` } });
  if (!res.ok) throw new Error(`PUT ${url} -> ${res.status} ${(await res.text()).match(/<Code>([^<]+)/)?.[1] ?? ''}`);
  if (!(await exists(url))) throw new Error(`PUT ${url}: not readable after the upload`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dry = process.argv.includes('--dry-run'), file = fileURLToPath(new URL('../../src/data/storage-pictures.json', import.meta.url));
  if (!dry && !(process.env.TK_STORAGE_USER && process.env.TK_STORAGE_PASS)) { console.error('TK_STORAGE_USER and TK_STORAGE_PASS are not set'); process.exit(2); }
  const photos = photosOf(JSON.parse(fs.readFileSync(new URL('../../src/data/listings.json', import.meta.url), 'utf8')));
  const { known, failed } = await completePhotos(photos, JSON.parse(fs.readFileSync(file, 'utf8')), { get, exists, put }, dry);
  if (!dry) fs.writeFileSync(file, `${JSON.stringify(known, null, 1)}\n`);
  console.log(`${photos.length} photos on the storage, ${Object.keys(known).length} complete, ${failed.length} failed`);
  for (const f of failed) console.error(f);
  process.exit(failed.length ? 1 : 0);
}
