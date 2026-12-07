#!/usr/bin/env node
// Refreshes status + price.amount + virtualTourUrl in src/data/listings.json from the TK public API.
// Node 22+, ESM, no dependencies. Safe to run in CI: network failure => exit 0 ("sync skipped").
// Only listings with a `sourceRef` matching an API `id` are touched; only `status`, `price.amount`
// and `virtualTourUrl` are ever written, and the file is rewritten only if something changed.
// virtualTourUrl is filled from the API's `virtual_tour_url` only when the local value is null
// (a non-null local value is never overwritten, and an empty API value never clears ours).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLandPublic, isPublishable, LAND_PRICE_CAP, loadRegisterWithdrawals, sarAmount, withdrawnAdvertising } from './curate/rules.mjs';
import { soldInSource } from './curate/sold.mjs';

const API = process.env.TK_PUBLIC_API || 'https://dashboard.azoz.uk/api/public/properties';
const TIMEOUT_MS = 10_000;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'src', 'data', 'listings.json');

const STATUS_MAP = { available: 'available', sold: 'sold', reserved: 'reserved' };

/** "SAR 8,499,000", "starting from SAR 1,200,000", "1,450,000", "EUR 38,000,000" -> { amount, currency } ; "Upon Request" -> null */
export function parsePrice(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  if (!t || /request/i.test(t)) return null;
  const cur = (t.match(/\b(SAR|AED|EUR|USD|OMR)\b/i) || [])[1];
  const num = t.replace(/[^\d.,]/g, ' ').match(/\d[\d,]*(?:\.\d+)?/);
  if (!num) return null;
  const amount = Number(num[0].replace(/,/g, ''));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return { amount, currency: cur ? cur.toUpperCase() : null };
}

function matterportIdOf(value) {
  if (typeof value !== 'string') return null;
  try {
    const u = new URL(value.trim());
    if (!/^(my\.)?matterport\.com$/i.test(u.hostname) || !/^\/show\/?$/.test(u.pathname)) return null;
    const id = u.searchParams.get('m');
    return id && /^[A-Za-z0-9_-]{4,64}$/.test(id) ? id : null;
  } catch { return null; }
}
/** Accepts only a full https Matterport URL whose m= id parses exactly like the site's matterportId(); anything else -> null. */
export function parseTourUrl(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return v.startsWith('https://') && matterportIdOf(v) ? v : null;
}

async function fetchApi() {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(API, { signal: ac.signal, headers: { accept: 'application/json', 'user-agent': 'bona-sync/1.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const rows = Array.isArray(json) ? json : json?.data;
    if (!Array.isArray(rows)) throw new Error('unexpected payload shape');
    return rows;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  let rows;
  try {
    rows = await fetchApi();
  } catch (e) {
    console.log(`sync skipped: ${e.name === 'AbortError' ? `timeout after ${TIMEOUT_MS / 1000}s` : e.message}`);
    return 0;
  }
  const byId = new Map(rows.map((r) => [String(r.id), r]));

  let listings = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const changes = [];
  let matched = 0;
  const missing = [];

  for (const l of listings) {
    if (!l.sourceRef) continue;
    const api = byId.get(String(l.sourceRef));
    if (!api) { missing.push(l.sourceRef); continue; }
    matched++;

    const status = STATUS_MAP[String(api.status || '').toLowerCase()];
    if (status && status !== l.status) {
      changes.push(`${l.id} status ${l.status} -> ${status}`);
      l.status = status;
    }

    const parsed = parsePrice(api.price ?? api.price_text);
    const apiCurrency = (parsed && parsed.currency) || (api.currency ? String(api.currency).toUpperCase() : null);
    if (parsed && apiCurrency && apiCurrency !== l.price.currency) {
      console.log(`sync: ${l.id} currency mismatch (API ${apiCurrency} vs local ${l.price.currency}) — price left unchanged`);
    } else if (parsed && apiCurrency === l.price.currency) {
      if (l.price.amount !== parsed.amount) {
        changes.push(`${l.id} price ${l.price.amount ?? 'null'} -> ${parsed.amount}`);
        l.price.amount = parsed.amount;
      }
    }

    const tour = parseTourUrl(api.virtual_tour_url);
    if (tour && (l.virtualTourUrl === null || l.virtualTourUrl === undefined)) {
      changes.push(`${l.id} virtualTourUrl null -> ${tour}`);
      l.virtualTourUrl = tour;
    }
  }

  // Two rules, both enforced here as well as in build.mjs: land at or above SAR 50,000,000
  // (2026-09-06) stays off the public site, and homes the owner has named are withheld
  // (2026-09-08, replacing a blanket house price cap). A price rise from TK can push a plot
  // over its cap, and the daily deploy runs this script and then builds WITHOUT re-running
  // scripts/curate/build.mjs — so without this, a sync would quietly republish what the rule
  // exists to hide. (Codex review 2026-09-08: land was missing.) The same goes for a listing whose
  // advertising permission was withdrawn (rules.mjs, or a flag in the review register), and for a curated
  // listing the owner marked sold in listings.source.mjs while TK still lists it as available (sold.mjs).
  const withdrawals = loadRegisterWithdrawals(ROOT);
  const overCap = listings.filter((l) => !isPublishable(l, withdrawals) || !isLandPublic(l) || soldInSource(l));
  if (overCap.length) {
    for (const l of overCap) {
      const sar = sarAmount(l.price);
      const which = withdrawnAdvertising(l, withdrawals)
        ? 'advertising permission withdrawn'
        : soldInSource(l)
          ? `${soldInSource(l)} in scripts/curate/listings.source.mjs`
          : !isPublishable(l)
            ? 'withheld from the public site by owner decision'
            : `land at/above the SAR ${LAND_PRICE_CAP.toLocaleString('en-US')} cap (${sar === null ? 'no published price' : `${Math.round(sar).toLocaleString('en-US')} SAR eq.`})`;
      changes.push(`${l.id} REMOVED — ${which}`);
    }
    const drop = new Set(overCap.map((l) => l.id));
    listings = listings.filter((l) => !drop.has(l.id));
  }

  if (changes.length) {
    // Atomic replace: write a temp file next to the target, fsync, then rename over it.
    const tmp = `${FILE}.${process.pid}.tmp`;
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeSync(fd, JSON.stringify(listings, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, FILE);
  }
  const extra = missing.length ? `, ${missing.length} sourceRef(s) not in API: ${missing.join(' ')}` : '';
  console.log(`sync: ${rows.length} API rows, ${matched} matched, ${changes.length} change(s)${changes.length ? ' — ' + changes.join('; ') : ''}${extra}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code)).catch((e) => { console.log(`sync skipped: ${e.message}`); process.exit(0); });
}
