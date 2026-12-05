// scripts/sync-listings.mjs runs in every deploy against TK's public list, and its catch-all turns
// any crash into "sync skipped" with exit code 0, so a broken branch never fails CI: it silently
// stops every status and price update. These tests run the real script in a scratch tree, with the
// TK list served as a data: URL, so its update and removal paths actually execute. (2026-10-06: the over-cap branch
// referenced an undefined variable; the first plot priced over the cap would have frozen the sync.)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fetchAllRows, MAX_PAGES, PAGE_SIZE } from '../sync-listings.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
function tree(listings) {
  // realpath: the script runs main() only when argv[1] equals its own resolved path (a symlinked tmp dir would not).
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bona-sync-')));
  // The script's whole import chain. If any of these gains an import, the tests fail with
  // ERR_MODULE_NOT_FOUND naming the missing file (every test fails): add it to this list.
  for (const f of ['scripts/sync-listings.mjs', 'scripts/curate/rules.mjs', 'src/lib/units-summary.mjs']) {
    fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  }
  fs.mkdirSync(path.join(dir, 'src/data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/data/listings.json'), JSON.stringify(listings, null, 2) + '\n');
  return dir;
}
const sync = (dir, rows) => execFileSync(process.execPath, [path.join(dir, 'scripts/sync-listings.mjs')], {
  encoding: 'utf8', env: { ...process.env, TK_PUBLIC_API: `data:application/json,${encodeURIComponent(JSON.stringify({ data: rows }))}` } });
const read = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8'));
const listing = (id, sourceRef, extra) => ({ id, slug: id.toLowerCase(), sourceRef, status: 'available', category: 'buy',
  price: { amount: 1_000_000, currency: 'SAR', from: false, onRequest: false }, virtualTourUrl: null, ...extra });

test('a plot whose TK price crosses the land cap is removed, and the other updates still land', () => {
  const dir = tree([
    listing('BONA-T1', 'LND-1', { type: 'land', kind: 'land', price: { amount: 40_000_000, currency: 'SAR', from: false, onRequest: false } }),
    listing('BONA-T2', 'APT-2', { type: 'apartment', kind: 'apartment' }),
  ]);
  try {
    const out = sync(dir, [
      { id: 'LND-1', status: 'available', price: 'SAR 55,000,000' },
      { id: 'APT-2', status: 'sold', price: 'SAR 1,000,000' },
    ]);
    assert.doesNotMatch(out, /sync skipped/, out);
    assert.match(out, /BONA-T1 REMOVED — land at\/above the SAR 50,000,000 cap/);
    const after = read(dir);
    assert.deepEqual(after.map((l) => l.id), ['BONA-T2'], 'the over-cap plot is off the site');
    assert.equal(after[0].status, 'sold', 'and the sold flag from the same run is written');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an ordinary run updates status and price in place and removes nothing', () => {
  const dir = tree([listing('BONA-T3', 'VIL-3', { type: 'villa', kind: 'house' })]);
  try {
    const out = sync(dir, [{ id: 'VIL-3', status: 'reserved', price: 'SAR 1,250,000' }]);
    assert.doesNotMatch(out, /sync skipped|REMOVED/, out);
    const [l] = read(dir);
    assert.equal(l.status, 'reserved');
    assert.equal(l.price.amount, 1_250_000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a withheld listing is removed and the file rewritten even when TK changed nothing else', () => {
  const dir = tree([listing('BONA-002', 'VIL-2', { type: 'villa', kind: 'house' }), listing('BONA-T4', 'APT-4', { type: 'apartment', kind: 'apartment' })]);
  try {
    const out = sync(dir, [{ id: 'VIL-2', status: 'available', price: 'SAR 1,000,000' }, { id: 'APT-4', status: 'available', price: 'SAR 1,000,000' }]);
    assert.doesNotMatch(out, /sync skipped/, out);
    assert.match(out, /BONA-002 REMOVED — withheld from the public site by owner decision/);
    assert.deepEqual(read(dir).map((l) => l.id), ['BONA-T4'], 'the only change is the removal, and it is written');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// BONA-W009 (Elvira): the developer withdrew permission to advertise it. The deploy's sync edits
// listings.json in place without rebuilding, so it must drop a withdrawn listing on its own —
// whether the permanent record in rules.mjs names it or only its review-register entry is flagged.
test('a withdrawn listing (BONA-W009) is removed by the deploy sync', () => {
  const dir = tree([
    listing('BONA-W009', null, { slug: 'elvira-murjan-townhouses-in-al-murjan', type: 'villa', kind: 'house', category: 'off-plan' }),
    listing('BONA-T5', 'APT-5', { type: 'apartment', kind: 'apartment' }),
  ]);
  try {
    const out = sync(dir, [{ id: 'APT-5', status: 'available', price: 'SAR 1,000,000' }]);
    assert.doesNotMatch(out, /sync skipped/, out);
    assert.match(out, /BONA-W009 REMOVED — advertising permission withdrawn/);
    assert.deepEqual(read(dir).map((l) => l.id), ['BONA-T5']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a listing whose review-register entry carries the withdrawnAdvertising flag is removed by the deploy sync', () => {
  const dir = tree([listing('BONA-T6', 'VIL-6', { type: 'villa', kind: 'house' }), listing('BONA-T7', 'APT-7', { type: 'apartment', kind: 'apartment' })]);
  try {
    fs.mkdirSync(path.join(dir, 'marketing/daily'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'marketing/daily/property-reviews.json'), JSON.stringify({
      'BONA-T6': { status: 'withdrawn', reviewedAt: '2026-11-10T09:00:00Z', reviewer: 'test',
        withdrawnAdvertising: { at: '2026-11-10T09:00:00Z', requestedBy: 'test', reason: 'fixture', channels: ['website'] } },
    }));
    const out = sync(dir, [{ id: 'VIL-6', status: 'available', price: 'SAR 1,000,000' }, { id: 'APT-7', status: 'available', price: 'SAR 1,000,000' }]);
    assert.doesNotMatch(out, /sync skipped/, out);
    assert.match(out, /BONA-T6 REMOVED — advertising permission withdrawn/);
    assert.deepEqual(read(dir).map((l) => l.id), ['BONA-T7']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- every page of TK's list (2026-12-05) ------------------------------------------------------
// TK's public list is paged (`limit`/`offset`, 50 rows by default, at most 200 a page, `{ data, limit, offset, count }`).
// The sync used to read only the first page: with 68 rows, 18 listings never got a status or price update, and the
// site and bona-api could disagree with TK for good. fetchAllRows reads page after page until one comes back short.

/** A fake of TK's handler: `limit` clamped to `max` (TK: 200), pages sliced from `rows`, the same envelope. */
function tkPages(rows, { max = 200, fail = () => false } = {}) {
  const asked = [];
  const fetchPage = async (url) => {
    const u = new URL(url);
    const limit = Math.min(Number(u.searchParams.get('limit') ?? 50) || 50, max);
    const offset = Number(u.searchParams.get('offset') ?? 0);
    asked.push({ limit: Number(u.searchParams.get('limit')), offset });
    if (fail(offset)) throw new Error('HTTP 502');
    const data = rows.slice(offset, offset + limit);
    return { data, limit, offset, count: data.length };
  };
  return { fetchPage, asked };
}
const tkRows = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `R-${from + i}`, status: 'available', price: `SAR ${(1_000_000 + from + i).toLocaleString('en-US')}` }));

test('fetchAllRows reads every page until a short one, asking TK for its largest page', async () => {
  const tk = tkPages(tkRows(450));
  const rows = await fetchAllRows('https://tk.example.com/api/public/properties', { fetchPage: tk.fetchPage });
  assert.equal(rows.length, 450);
  assert.deepEqual(rows.map((r) => r.id), tkRows(450).map((r) => r.id), 'every row once, in TK order');
  assert.deepEqual(tk.asked, [{ limit: PAGE_SIZE, offset: 0 }, { limit: PAGE_SIZE, offset: 200 }, { limit: PAGE_SIZE, offset: 400 }]);
  assert.equal(PAGE_SIZE, 200, "TK's MAX_LIMIT: today's ~70 rows come in one request");
});

test('fetchAllRows follows the page size TK answers with, and stops on an empty page after a full one', async () => {
  const tk = tkPages(tkRows(6), { max: 3 });
  const rows = await fetchAllRows('https://tk.example.com/api/public/properties', { fetchPage: tk.fetchPage });
  assert.deepEqual(rows.map((r) => r.id), ['R-0', 'R-1', 'R-2', 'R-3', 'R-4', 'R-5']);
  assert.deepEqual(tk.asked.map((a) => a.offset), [0, 3, 6], 'steps by the limit TK answered (3), not the one asked for');
});

test('fetchAllRows keeps one row per id when pages overlap (TK filters after its offset)', async () => {
  const pages = [
    { data: tkRows(3), limit: 3, offset: 0, count: 3 },
    { data: [...tkRows(1, 2), ...tkRows(2, 3)], limit: 3, offset: 3, count: 3 },
    { data: tkRows(1, 5), limit: 3, offset: 6, count: 1 },
  ];
  let i = 0;
  const rows = await fetchAllRows('https://tk.example.com/p', { fetchPage: async () => pages[i++] });
  assert.deepEqual(rows.map((r) => r.id), ['R-0', 'R-1', 'R-2', 'R-3', 'R-4', 'R-5']);
});

test('fetchAllRows is all or nothing: a page that fails fails the whole list', async () => {
  const tk = tkPages(tkRows(7), { max: 3, fail: (offset) => offset === 3 });
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: tk.fetchPage }), /HTTP 502/);
});

test('fetchAllRows is bounded: a list longer than maxPages fails instead of paging forever', async () => {
  const endless = async (url) => {
    const offset = Number(new URL(url).searchParams.get('offset'));
    return { data: tkRows(2, offset), limit: 2, offset, count: 2 };
  };
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: endless, maxPages: 5 }), /more than 5 pages/);
  assert.ok(MAX_PAGES * PAGE_SIZE >= 2000, 'room for far more than TK lists');
});

test('fetchAllRows refuses a server that ignores the offset or repeats a page', async () => {
  const ignores = async () => ({ data: tkRows(2), limit: 2, offset: 0, count: 2 });
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: ignores }), /answered offset 0 when asked for 2/);
  const repeats = async () => ({ data: tkRows(2), limit: 2, count: 2 });
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: repeats }), /repeated/);
});

test('fetchAllRows: a bare array, or a source that cannot page (a data: URL), is the whole list in one request', async () => {
  let calls = 0;
  const bare = await fetchAllRows('https://tk.example.com/p', { fetchPage: async () => { calls++; return tkRows(250); } });
  assert.equal(bare.length, 250);
  const asked = [];
  const data = await fetchAllRows('data:application/json,{}', { fetchPage: async (u) => { asked.push(u); return { data: tkRows(250) }; } });
  assert.equal(data.length, 250);
  assert.deepEqual(asked, ['data:application/json,{}'], 'no limit/offset glued onto a data: URL');
  assert.equal(calls, 1);
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: async () => ({ rows: [] }) }), /unexpected payload shape/);
});

/** The real script against a local fake of TK that pages by 2 (as TK would with a smaller MAX_LIMIT). */
async function syncOverHttp(dir, rows, opts) {
  const tk = tkPages(rows, opts);
  const server = createServer(async (req, res) => {
    try {
      const body = await tk.fetchPage(new URL(req.url, 'http://127.0.0.1').href);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    } catch { res.writeHead(502).end('bad gateway'); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const api = `http://127.0.0.1:${server.address().port}/api/public/properties`;
    const out = await new Promise((resolve, reject) => execFile(process.execPath, [path.join(dir, 'scripts/sync-listings.mjs')],
      { encoding: 'utf8', env: { ...process.env, TK_PUBLIC_API: api } }, (err, stdout) => (err ? reject(err) : resolve(stdout))));
    return { out, asked: tk.asked };
  } finally { await new Promise((r) => server.close(r)); }
}

test('the deploy sync updates a listing that sits on a later page of TK\'s list', async () => {
  const dir = tree([listing('BONA-T8', 'VIL-8', { type: 'villa', kind: 'house' }), listing('BONA-T9', 'APT-9', { type: 'apartment', kind: 'apartment' })]);
  try {
    const rows = [...tkRows(4), { id: 'APT-9', status: 'reserved', price: 'SAR 1,100,000' }, { id: 'VIL-8', status: 'available', price: 'SAR 7,150,000' }];
    const { out, asked } = await syncOverHttp(dir, rows, { max: 2 });
    assert.doesNotMatch(out, /sync skipped/, out);
    assert.deepEqual(asked.map((a) => a.offset), [0, 2, 4, 6], 'pages until the empty one after the last full page');
    assert.match(out, /sync: 6 API rows in 4 pages, 2 matched, 3 change\(s\)/);
    const after = Object.fromEntries(read(dir).map((l) => [l.id, l]));
    assert.equal(after['BONA-T8'].price.amount, 7_150_000, 'the last page reaches listings.json');
    assert.equal(after['BONA-T9'].status, 'reserved');
    assert.equal(after['BONA-T9'].price.amount, 1_100_000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a later page that fails skips the whole run: listings.json is not touched with half a list', async () => {
  const dir = tree([listing('BONA-T10', 'VIL-10', { type: 'villa', kind: 'house' })]);
  const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8');
  try {
    const rows = [{ id: 'VIL-10', status: 'sold', price: 'SAR 2,000,000' }, ...tkRows(3)];
    const { out } = await syncOverHttp(dir, rows, { max: 2, fail: (offset) => offset === 2 });
    assert.match(out, /sync skipped: HTTP 502/);
    assert.equal(fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8'), before, 'page 1 alone is not applied');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
