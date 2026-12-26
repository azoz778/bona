// scripts/sync-listings.mjs runs in every deploy against TK's public list. Its catch-all used to turn
// any crash into "sync skipped" with exit code 0, so a broken branch never failed CI: it silently
// stopped every status and price update. Since 6 Dec 2026 (owner decision on PR #108, "Stop the deploy") every
// failure exits 1 and the deploy stops, but the update and removal paths still need a real run to be tested, so these
// tests run the real script in a scratch tree, with the TK list served as a data: URL or by a local HTTP fake.
// (2026-10-06: the over-cap branch referenced an undefined variable; the first plot priced over the cap would have
// frozen the sync.)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, get as httpGet } from 'node:http';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fetchAllRows, fetchJson, landCurrencyHold, MAX_PAGES, PAGE_SIZE, parsePrice, readTkPrice } from '../sync-listings.mjs';
import { LAND_PRICE_CAP, modelsProblems, SAR_RATE, subsidisedPriceProblems } from '../curate/rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
function tree(listings) {
  // realpath: the script runs main() only when argv[1] equals its own resolved path (a symlinked tmp dir would not).
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bona-sync-')));
  // The script's whole import chain. If any of these gains an import, the tests fail with
  // ERR_MODULE_NOT_FOUND naming the missing file (every test fails): add it to this list.
  for (const f of ['scripts/sync-listings.mjs', 'scripts/curate/rules.mjs', 'scripts/curate/sold.mjs', 'scripts/curate/listings.source.mjs', 'src/lib/units-summary.mjs']) {
    fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  }
  fs.mkdirSync(path.join(dir, 'src/data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/data/listings.json'), JSON.stringify(listings, null, 2) + '\n');
  return dir;
}
const dataUrl = (rows) => `data:application/json,${encodeURIComponent(JSON.stringify({ data: rows }))}`;
const sync = (dir, rows) => execFileSync(process.execPath, [path.join(dir, 'scripts/sync-listings.mjs')], {
  encoding: 'utf8', env: { ...process.env, TK_PUBLIC_API: dataUrl(rows) } });
/** The real script, whatever its exit code: { status, stdout, stderr }. */
const syncRun = (dir, api) => spawnSync(process.execPath, [path.join(dir, 'scripts/sync-listings.mjs')], {
  encoding: 'utf8', env: { ...process.env, TK_PUBLIC_API: api } });
/** What a failed run prints (stderr), whatever failed. */
const FAILED = /^sync FAILED: .*listings\.json is left as it was.*the deploy stops.*the live site stays as it was/s;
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
      { id: 'LND-1', status: 'available', price: 'SAR 55,000,000', currency: 'SAR' },
      { id: 'APT-2', status: 'sold', price: 'SAR 1,000,000', currency: 'SAR' },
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
    const out = sync(dir, [{ id: 'VIL-3', status: 'reserved', price: 'SAR 1,250,000', currency: 'SAR' }]);
    assert.doesNotMatch(out, /sync skipped|REMOVED/, out);
    const [l] = read(dir);
    assert.equal(l.status, 'reserved');
    assert.equal(l.price.amount, 1_250_000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a withheld listing is removed and the file rewritten even when TK changed nothing else', () => {
  const dir = tree([listing('BONA-002', 'VIL-2', { type: 'villa', kind: 'house' }), listing('BONA-T4', 'APT-4', { type: 'apartment', kind: 'apartment' })]);
  try {
    const out = sync(dir, [{ id: 'VIL-2', status: 'available', price: 'SAR 1,000,000', currency: 'SAR' }, { id: 'APT-4', status: 'available', price: 'SAR 1,000,000', currency: 'SAR' }]);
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
    const out = sync(dir, [{ id: 'APT-5', status: 'available', price: 'SAR 1,000,000', currency: 'SAR' }]);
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
    const out = sync(dir, [{ id: 'VIL-6', status: 'available', price: 'SAR 1,000,000', currency: 'SAR' }, { id: 'APT-7', status: 'available', price: 'SAR 1,000,000', currency: 'SAR' }]);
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
const tkRows = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `R-${from + i}`, status: 'available', price: `SAR ${(1_000_000 + from + i).toLocaleString('en-US')}`, currency: 'SAR' }));

test('fetchAllRows reads every page until a short one, asking TK for its largest page', async () => {
  const tk = tkPages(tkRows(450));
  const rows = await fetchAllRows('https://tk.example.com/api/public/properties', { fetchPage: tk.fetchPage });
  assert.equal(rows.length, 450);
  assert.deepEqual(rows.map((r) => r.id), tkRows(450).map((r) => r.id), 'every row once, in TK order');
  const pass = [{ limit: PAGE_SIZE, offset: 0 }, { limit: PAGE_SIZE, offset: 200 }, { limit: PAGE_SIZE, offset: 400 }, { limit: PAGE_SIZE, offset: 450 }];
  assert.deepEqual(tk.asked, [...pass, ...pass], 'a list of more than one page is read twice (see below), each read ending on an empty page');
  assert.equal(PAGE_SIZE, 200, "TK's MAX_LIMIT: today's ~70 rows come in one request");
  const one = tkPages(tkRows(69));
  assert.equal((await fetchAllRows('https://tk.example.com/p', { fetchPage: one.fetchPage })).length, 69);
  assert.deepEqual(one.asked, [{ limit: PAGE_SIZE, offset: 0 }, { limit: PAGE_SIZE, offset: 69 }],
    'one page of rows is one query, read once; the empty page after it confirms the end');
});

// Codex review of PR #108, round 6 (e071b73): a short page ended the read, so a page TK cut short ended it too, on both
// reads when TK cuts it the same way each time. Codex's case: offset 2 answered one row of a page of 2 (count 1), and the
// over-cap plot at offset 3 was never read: exit 0, the plot kept its committed price and its place. TK's answer has no
// total, so only an empty page shows where the list ends: after a short page the read asks for the next row (offset +
// the rows read), and that page must be empty. TK answers it { data: [], limit: 200, offset: 69, count: 0 } (checked on
// the live API 2026-12-06; its PostgREST query asks no count, so an offset past the end is an empty 200).
test('fetchAllRows: a short page must be followed by an empty one; rows after a short page fail the call', async () => {
  const api = 'https://tk.example.com/p';
  const cut = (pages) => async (url) => {
    const offset = Number(new URL(url).searchParams.get('offset'));
    const data = pages[offset] ?? [];
    return { data, limit: 2, offset, count: data.length };
  };
  const asked = [];
  const codex = cut({ 0: tkRows(2), 2: tkRows(1, 2), 3: tkRows(1, 3) });
  await assert.rejects(fetchAllRows(api, { fetchPage: async (u) => { asked.push(Number(new URL(u).searchParams.get('offset'))); return codex(u); } }),
    /^Error: TK page 3 \(offset 3\): 1 row\(s\) after a short page \(offset 2 answered 1 of 2\): TK cut a page short, or its list changed while it was read$/);
  assert.deepEqual(asked, [0, 2, 3], 'the row after the short page is asked for, and the read fails there');
  await assert.rejects(fetchAllRows(api, { fetchPage: cut({ 0: tkRows(1), 1: tkRows(1, 1) }) }), /^Error: TK page 2 \(offset 1\): 1 row\(s\) after a short page \(offset 0 answered 1 of 2\)/,
    'a first page cut short');
  const done = await fetchAllRows(api, { fetchPage: cut({ 0: tkRows(2), 2: tkRows(1, 2) }) });
  assert.deepEqual(done.map((r) => r.id), ['R-0', 'R-1', 'R-2'], 'a short page followed by an empty one is the end');
  const tk = tkPages(tkRows(69), { fail: (offset) => offset === 69 });
  await assert.rejects(fetchAllRows(api, { fetchPage: tk.fetchPage }), /^Error: TK page 2 \(offset 69\): HTTP 502$/, 'the empty page is a page: if it fails, the call fails');
  await assert.rejects(fetchAllRows(api, { fetchPage: async (u) => (new URL(u).searchParams.get('offset') === '0' ? { data: tkRows(3), limit: 200, offset: 0, count: 3 } : []) }),
    /^Error: TK page 2 \(offset 3\): a bare list/, 'and it must carry TK\'s envelope');
});

// Codex review of PR #108, round 6: TK sends `price` on every row (tk src/public-properties.js: `price: row.price ?? null`;
// 69 of 69 rows on 6 Dec 2026), null for none. A row without it is not TK's answer, and a plot on it kept its committed
// price and its place. It now fails the read like any other page that does not add up (owner decision 6 Dec 2026).
test('fetchAllRows: a row without a price field fails the call', async () => {
  const page = (data) => async (u) => {
    const offset = Number(new URL(u).searchParams.get('offset'));
    const rows = offset === 0 ? data : [];
    return { data: rows, limit: 200, offset, count: rows.length };
  };
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: page([...tkRows(2), { id: 'LND-9', status: 'available', price_text: null, currency: 'SAR' }]) }),
    /^Error: TK page 1 \(offset 0\): row LND-9 has no price field \(TK sends `price` on every row, null for none\)$/);
  await assert.rejects(fetchAllRows('data:application/json,{}', { fetchPage: async () => ({ data: [{ id: 'VIL-9', status: 'sold', currency: 'SAR' }] }) }),
    /row VIL-9 has no price field/, 'a data: source too');
  assert.equal((await fetchAllRows('https://tk.example.com/p', { fetchPage: page([{ id: 'LND-9', status: 'available', price: null, price_text: null, currency: 'SAR' }]) })).length, 1,
    'a null price is a price field: TK saying it has none');
});

// Codex review of PR #108, fix round after f99b9b2 (finding 1): pageRows checked only that a row has a `price` key, so an
// object or a Boolean there read as "no price". TK sends `price` and `price_text` as a number, a string or null (tk
// src/public-properties.js: "numeric or string price", `row.price ?? null`); anything else is not TK's answer.
test('fetchAllRows: a price or price_text that is not a number, a string or null fails the call', async () => {
  const page = (data) => async (u) => {
    const offset = Number(new URL(u).searchParams.get('offset'));
    const rows = offset === 0 ? data : [];
    return { data: rows, limit: 200, offset, count: rows.length };
  };
  for (const [row, why] of [
    [{ id: 'VIL-9', status: 'available', price: { amount: 7_150_000, currency: 'SAR' }, currency: 'SAR' }, /^Error: TK page 1 \(offset 0\): row VIL-9 has a `price` that is an object \(TK sends a number, a string or null\)$/],
    [{ id: 'LND-9', status: 'available', price: true, currency: 'SAR' }, /row LND-9 has a `price` that is a boolean/],
    [{ id: 'LND-9', status: 'available', price: false, currency: 'SAR' }, /row LND-9 has a `price` that is a boolean/],
    [{ id: 'LND-9', status: 'available', price: ['SAR 9,000,000'], currency: 'SAR' }, /row LND-9 has a `price` that is an array/],
    [{ id: 'LND-9', status: 'available', price: null, price_text: { en: 'SAR 9,000,000' }, currency: 'SAR' }, /row LND-9 has a `price_text` that is an object/],
    [{ id: 'LND-9', status: 'available', price: ' ', price_text: false, currency: 'SAR' }, /row LND-9 has a `price_text` that is a boolean/],
  ]) {
    await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: page([...tkRows(2), row]) }), why, JSON.stringify(row));
    await assert.rejects(fetchAllRows('data:application/json,{}', { fetchPage: async () => ({ data: [row] }) }), why, `a data: source too: ${JSON.stringify(row)}`);
  }
  // What TK does send: a number, a string or null in `price`; `price_text` the same, or left out.
  const ok = [{ id: 'A', price: 3_552_000 }, { id: 'B', price: 'SAR 1,000,000' }, { id: 'C', price: null }, { id: 'D', price: null, price_text: null },
    { id: 'E', price: ' ', price_text: 'SAR 2,000,000' }, { id: 'F', price: null, price_text: 2_000_000 }, { id: 'G', price: -100_000 }]
    .map((r) => ({ ...r, status: 'available', currency: 'SAR' }));
  assert.equal((await fetchAllRows('https://tk.example.com/p', { fetchPage: page(ok) })).length, ok.length);
});

// Fix round after 44a1881 (Codex finding 1, Claude should-fix): the page check took any number, so a `price` or
// `price_text` of 1e400 in TK's JSON (JSON.parse reads it as Infinity) passed every page, and the sync read it as an
// unreadable price only after the whole list was in: a plot came off and a house kept its committed price, exit 0. TK
// sends a number from its price column, never one that is not finite; like an id (isTkId), it is not TK's answer.
test('fetchAllRows: a price or price_text that is a number that is not finite fails the call, on any page', async () => {
  const twoPages = (row) => async (u) => {
    const offset = Number(new URL(u).searchParams.get('offset'));
    const rows = offset === 0 ? tkRows(2) : offset === 2 ? [row] : [];
    return { data: rows, limit: 2, offset, count: rows.length };
  };
  for (const [k, v] of [['price', Number.POSITIVE_INFINITY], ['price', Number.NEGATIVE_INFINITY], ['price', Number.NaN],
    ['price_text', Number.POSITIVE_INFINITY], ['price_text', Number.NEGATIVE_INFINITY]]) {
    const row = { id: 'LND-62', status: 'available', price: null, currency: 'SAR', [k]: v };
    const why = new RegExp(`^Error: TK page 2 \\(offset 2\\): row LND-62 has a \`${k}\` that is a number that is not finite \\(TK sends a number, a string or null\\)$`);
    await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row) }), why, `a later page: ${k} ${v}`);
    await assert.rejects(fetchAllRows('data:application/json,{}', { fetchPage: async () => ({ data: [row] }) }),
      new RegExp(`row LND-62 has a \`${k}\` that is a number that is not finite`), `a data: source: ${k} ${v}`);
  }
  // A finite number stays TK's answer, however large or small (the price rules read it).
  const ok = [{ id: 'A', price: Number.MAX_VALUE }, { id: 'B', price: -Number.MAX_VALUE }, { id: 'C', price: null, price_text: 1e300 }, { id: 'D', price: 5e-324 }]
    .map((r) => ({ ...r, status: 'available', currency: 'SAR' }));
  const onePage = async (u) => {
    const offset = Number(new URL(u).searchParams.get('offset'));
    const rows = offset === 0 ? ok : [];
    return { data: rows, limit: 200, offset, count: rows.length };
  };
  assert.equal((await fetchAllRows('https://tk.example.com/p', { fetchPage: onePage })).length, ok.length);
});

// Codex review of PR #108, fix round after 500a6c0 (finding 2): a row whose id was an array (["LND-006"]) passed, and
// String() turned it into the real plot's id, so a later page could take the plot off with exit 0. TK sends its ids as
// strings (all 69 rows on 6 Dec 2026; tk src/public-properties.js passes the column through), a number at most.
test('fetchAllRows: a row whose id is not a string or a number fails the call, on any page', async () => {
  const twoPages = (row) => async (u) => {
    const offset = Number(new URL(u).searchParams.get('offset'));
    const rows = offset === 0 ? tkRows(2) : offset === 2 ? [row] : [];
    return { data: rows, limit: 2, offset, count: rows.length };
  };
  for (const [id, kind] of [[['LND-006'], 'an array'], [{ id: 'LND-006' }, 'an object'], [true, 'a boolean'], [Number.POSITIVE_INFINITY, 'a number that is not finite']]) {
    const row = { id, status: 'available', price: null };
    const why = new RegExp(`^Error: TK page 2 \\(offset 2\\): row 1 has an id that is ${kind} \\(TK sends a string or a number\\)$`);
    await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row) }), why, `a later page: ${String(id)}`);
    await assert.rejects(fetchAllRows('data:application/json,{}', { fetchPage: async () => ({ data: [row] }) }), /row 1 has an id that is /, `a data: source: ${String(id)}`);
  }
  const ok = async (u) => {
    const offset = Number(new URL(u).searchParams.get('offset'));
    const rows = offset === 0 ? [{ id: 'LND-006', status: 'available', price: null, currency: 'SAR' }, { id: 6, status: 'sold', price: null, currency: 'SAR' }] : [];
    return { data: rows, limit: 200, offset, count: rows.length };
  };
  assert.deepEqual((await fetchAllRows('https://tk.example.com/p', { fetchPage: ok })).map((r) => r.id), ['LND-006', 6], 'a string or a number is TK\'s id');
});

// Fix round after 3c72509 (Codex finding 1, Claude must-fix 1): pageRows refused an id of "" but took "   ", a tab, a
// no-break space and U+200B. Such a row matches no listing, so a plot on it counted as "not in TK's list" and kept its
// committed price (TK said SAR 55,000,000), another row's update was applied, and the run exited 0. TK's ids are
// references (all 69 live rows on 6 Dec 2026: LND-006, VIL-012A, letters, digits and a hyphen): an id with no letter or
// digit is no id, and one with a space or an invisible character (a control or format character) anywhere is not TK's.
test('fetchAllRows: a row whose id has no letter or digit, or a space or an invisible character, fails the call, on any page', async () => {
  const twoPages = (row) => async (u) => {
    const offset = Number(new URL(u).searchParams.get('offset'));
    const rows = offset === 0 ? tkRows(2) : offset === 2 ? [row] : [];
    return { data: rows, limit: 2, offset, count: rows.length };
  };
  const row = (id) => ({ id, status: 'available', price: 'SAR 55,000,000', currency: 'SAR' });
  for (const id of ['   ', ' ', '\t', '\n', '\u00a0', '\u200b', '\u3000', '\ufeff', '\u200b\u200b', '-', '--_', '#', '\u0000']) {
    const why = /^Error: TK page 2 \(offset 2\): row 1 has no id \(".*": no letter or digit\)$/;
    await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row(id)) }), why, `a later page: ${JSON.stringify(id)}`);
    await assert.rejects(fetchAllRows('data:application/json,{}', { fetchPage: async () => ({ data: [row(id)] }) }), /row 1 has no id \(/, `a data: source: ${JSON.stringify(id)}`);
  }
  for (const id of [' LND-006', 'LND-006 ', 'LND-006\t', '\u00a0LND-006', 'LND-006\u200b', '\ufeffLND-006', 'LND-\u0000006', 'LND 006', 'LND-006\n']) {
    const why = /^Error: TK page 2 \(offset 2\): row 1 has the id ".*", with a space or an invisible character in it \(TK's ids have neither\)$/;
    await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row(id)) }), why, `a later page: ${JSON.stringify(id)}`);
    await assert.rejects(fetchAllRows('data:application/json,{}', { fetchPage: async () => ({ data: [row(id)] }) }), /row 1 has the id /, `a data: source: ${JSON.stringify(id)}`);
  }
  // The reason names what was sent, the invisible characters as escapes.
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row('\u200b')) }), /row 1 has no id \("\\u200b": no letter or digit\)$/);
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row('LND-006\u00a0')) }), /row 1 has the id "LND-006\\u00a0", /);
  const ok = async (u) => {
    const offset = Number(new URL(u).searchParams.get('offset'));
    const rows = offset === 0 ? ['LND-006', 'VIL-012A', 'ABCD-123', 'ح-١٢', 6, 0].map((id) => ({ id, status: 'available', price: null, currency: 'SAR' })) : [];
    return { data: rows, limit: 200, offset, count: rows.length };
  };
  assert.deepEqual((await fetchAllRows('https://tk.example.com/p', { fetchPage: ok })).map((r) => r.id), ['LND-006', 'VIL-012A', 'ABCD-123', 'ح-١٢', 6, 0],
    'TK\'s ids, and any other id with a letter or a digit and no space or invisible character');
});

// Fix round after ac3371e (Codex finding 1, Claude must-fix 2): ID_BLANK (spaces, controls and format characters) let
// through combining marks (U+034F combining grapheme joiner, U+FE0F variation selector, U+0301 acute accent), Hangul
// fillers (U+3164, U+FFA0, U+115F, U+1160: letters to Unicode, drawn as nothing) and U+2800 (braille blank). "LND-006"
// with one of them after it matched no listing, so the plot on that row (SAR 55m) kept its committed price and the run
// exited 0, as with U+200B before 3c72509 was fixed. Marks, default-ignorable characters and U+2800 now count as
// invisible too, and an id that is nothing else has no id.
test('fetchAllRows: an id with a combining mark, a Hangul filler or another character drawn as nothing fails the call, on any page', async () => {
  const twoPages = (row) => async (u) => {
    const offset = Number(new URL(u).searchParams.get('offset'));
    const rows = offset === 0 ? tkRows(2) : offset === 2 ? [row] : [];
    return { data: rows, limit: 2, offset, count: rows.length };
  };
  const row = (id) => ({ id, status: 'available', price: 'SAR 55,000,000', currency: 'SAR' });
  const invisible = ['\u034f', '\ufe0f', '\ufe00', '\u0301', '\u0300', '\u064b', '\u20dd', '\u3164', '\uffa0', '\u115f', '\u1160', '\u2800', '\u17b4', '\u180b',
    '\u{e0100}', '\u{e0041}', '\u{1d173}'];
  for (const c of invisible) {
    for (const id of [`LND-006${c}`, `${c}LND-006`, `LND-${c}006`]) {
      const why = /^Error: TK page 2 \(offset 2\): row 1 has the id ".*", with a space or an invisible character in it \(TK's ids have neither\)$/;
      await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row(id)) }), why, `a later page: ${JSON.stringify(id)}`);
      await assert.rejects(fetchAllRows('data:application/json,{}', { fetchPage: async () => ({ data: [row(id)] }) }), /row 1 has the id /, `a data: source: ${JSON.stringify(id)}`);
    }
    for (const id of [c, `${c}${c}`, `${c} `]) {
      const why = /^Error: TK page 2 \(offset 2\): row 1 has no id \(".*": no letter or digit\)$/;
      await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row(id)) }), why, `a later page: ${JSON.stringify(id)}`);
    }
  }
  // The reason names what was sent, the invisible characters as escapes.
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row('LND-006\u034f')) }), /row 1 has the id "LND-006\\u034f", /);
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row('LND-006\u0301')) }), /row 1 has the id "LND-006\\u0301", /);
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row('\u3164')) }), /row 1 has no id \("\\u3164": no letter or digit\)$/);
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row('LND-006\u{e0100}')) }), /row 1 has the id "LND-006\\u\{e0100\}", /);
  const ok = async (u) => {
    const offset = Number(new URL(u).searchParams.get('offset'));
    const rows = offset === 0 ? ['LND-006', 'VIL-012A', 'ABCD-123', 'ح-١٢', 'R_7.2/B', 6, 0].map((id) => ({ id, status: 'available', price: null, currency: 'SAR' })) : [];
    return { data: rows, limit: 200, offset, count: rows.length };
  };
  assert.deepEqual((await fetchAllRows('https://tk.example.com/p', { fetchPage: ok })).map((r) => r.id), ['LND-006', 'VIL-012A', 'ABCD-123', 'ح-١٢', 'R_7.2/B', 6, 0],
    'TK\'s ids still pass');
});

// Codex review of PR #108, fix round after ac562cc (finding 3): pageRows checked the id, `price` and `price_text`, but the
// sync reads `status` and `currency` through String(), so a later page with the status ["sold"] and the currency ["SAR"]
// set a plot sold, applied its price and exited 0. TK sends `status` and `currency` as strings and `virtual_tour_url` as
// a string or null (tk src/public-properties.js); every field the sync reads is now checked on every page before any row
// is used, and anything else fails the call.
test('fetchAllRows: a status, currency or virtual_tour_url that is not a string or null fails the call, on any page', async () => {
  const twoPages = (row) => async (u) => {
    const offset = Number(new URL(u).searchParams.get('offset'));
    const rows = offset === 0 ? tkRows(2) : offset === 2 ? [row] : [];
    return { data: rows, limit: 2, offset, count: rows.length };
  };
  for (const [field, value, kind] of [
    ['status', ['sold'], 'an array'], ['status', { sold: true }, 'an object'], ['status', true, 'a boolean'], ['status', 1, 'a number'],
    ['currency', ['SAR'], 'an array'], ['currency', { code: 'SAR' }, 'an object'], ['currency', false, 'a boolean'], ['currency', 682, 'a number'],
    ['virtual_tour_url', ['https://my.matterport.com/show/?m=abcd1234'], 'an array'], ['virtual_tour_url', {}, 'an object'], ['virtual_tour_url', 7, 'a number'],
  ]) {
    const row = { id: 'LND-9', status: 'available', price: 'SAR 9,000,000', currency: 'SAR', [field]: value };
    const why = new RegExp(`^Error: TK page 2 \\(offset 2\\): row LND-9 has a \`${field}\` that is ${kind} \\(TK sends a string or null\\)$`);
    await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row) }), why, `a later page: ${field} ${JSON.stringify(value)}`);
    await assert.rejects(fetchAllRows('data:application/json,{}', { fetchPage: async () => ({ data: [row] }) }),
      new RegExp(`row LND-9 has a \`${field}\` that is ${kind}`), `a data: source: ${field} ${JSON.stringify(value)}`);
  }
  // What TK sends: `status` one of its three (below), `currency` a string (below), `virtual_tour_url` a string or null. A
  // fixture may leave out `virtual_tour_url` (read as no tour), never `status` or `currency`.
  const ok = [{ id: 'A', price: null, status: 'available', currency: 'SAR', virtual_tour_url: null },
    { id: 'B', price: null, status: 'sold', currency: 'GBP', virtual_tour_url: 'https://my.matterport.com/show/?m=abcd1234' },
    { id: 'C', price: null, status: 'reserved', currency: 'SAR' }, { id: 'D', price: null, status: 'Sold', currency: 'sar', virtual_tour_url: '' }];
  const one = async (u) => {
    const offset = Number(new URL(u).searchParams.get('offset'));
    const rows = offset === 0 ? ok : [];
    return { data: rows, limit: 200, offset, count: rows.length };
  };
  assert.equal((await fetchAllRows('https://tk.example.com/p', { fetchPage: one })).length, ok.length);
});

// Codex review of PR #108, fix round after 4b72bf5 (finding 1): pageRows let a row through with `currency` null (or left
// out), read as "no currency named": a plot priced with a bare number then came off the site (its cap could not be
// checked), and the run exited 0 with the updates from every page written. TK sends `currency` on every row, a string
// (tk src/public-properties.js: `row.currency || 'SAR'`; its table has no currency column), so a row without one is not
// TK's answer, and it fails the read like any other page that does not add up.
test('fetchAllRows: a row without a currency fails the call, on any page', async () => {
  const twoPages = (row) => async (u) => {
    const offset = Number(new URL(u).searchParams.get('offset'));
    const rows = offset === 0 ? tkRows(2) : offset === 2 ? [row] : [];
    return { data: rows, limit: 2, offset, count: rows.length };
  };
  const omitted = { id: 'LND-9', status: 'available', price: 9_000_000 };
  for (const row of [omitted, { ...omitted, currency: null }, { ...omitted, currency: '' }, { ...omitted, currency: '  ' }]) {
    await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row) }),
      /^Error: TK page 2 \(offset 2\): row LND-9 has no currency \(TK sends one on every row, SAR when the row names none\)$/, `a later page: ${JSON.stringify(row)}`);
    await assert.rejects(fetchAllRows('data:application/json,{}', { fetchPage: async () => ({ data: [row] }) }),
      /^Error: TK page 1 \(offset 0\): row LND-9 has no currency/, `a data: source: ${JSON.stringify(row)}`);
  }
});

// Codex review of PR #108, fix round after 90355da (finding 1), and the Claude review of 90355da (non-blocking A): a row
// without `status`, or with a status TK never sends ("unlisted"), passed every page check, and the sync then left the
// listing's status as committed: a plot TK no longer lists as available stayed available, with exit 0 and the updates
// from both pages written. "constructor" and "__proto__" read Object.prototype through STATUS_MAP, and the listing was
// written with no status or with {}. TK sends `status` on every row, one of available, sold and reserved (tk
// src/public-properties.js normalizePublicStatus: a row with any other status is dropped before it is sent), so a row
// without one of them is not TK's answer, and it fails the read like any other page that does not add up.
test('fetchAllRows: a row without a status, or with one TK never sends, fails the call, on any page', async () => {
  const twoPages = (row) => async (u) => {
    const offset = Number(new URL(u).searchParams.get('offset'));
    const rows = offset === 0 ? tkRows(2) : offset === 2 ? [row] : [];
    return { data: rows, limit: 2, offset, count: rows.length };
  };
  const omitted = { id: 'LND-9', price: 'SAR 9,000,000', currency: 'SAR' };
  for (const [row, why] of [
    [omitted, 'has no status (TK sends available, sold or reserved on every row)'],
    [{ ...omitted, status: null }, 'has no status (TK sends available, sold or reserved on every row)'],
    ...['', 'unlisted', 'rented', 'Unlisted', 'available ', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']
      .map((status) => [{ ...omitted, status }, `has the status ${JSON.stringify(status)} (TK sends available, sold or reserved)`]),
  ]) {
    const esc = why.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages(row) }),
      new RegExp(`^Error: TK page 2 \\(offset 2\\): row LND-9 ${esc}$`), `a later page: ${JSON.stringify(row)}`);
    await assert.rejects(fetchAllRows('data:application/json,{}', { fetchPage: async () => ({ data: [row] }) }),
      new RegExp(`row LND-9 ${esc}`), `a data: source: ${JSON.stringify(row)}`);
  }
  for (const status of ['available', 'sold', 'reserved', 'SOLD', 'Reserved']) {
    const rows = await fetchAllRows('https://tk.example.com/p', { fetchPage: twoPages({ ...omitted, status }) });
    assert.equal(rows.length, 3, status);
  }
});

test('fetchAllRows follows the page size TK answers with, and stops on an empty page after a full one', async () => {
  const tk = tkPages(tkRows(6), { max: 3 });
  const rows = await fetchAllRows('https://tk.example.com/api/public/properties', { fetchPage: tk.fetchPage });
  assert.deepEqual(rows.map((r) => r.id), ['R-0', 'R-1', 'R-2', 'R-3', 'R-4', 'R-5']);
  assert.deepEqual(tk.asked.map((a) => a.offset), [0, 3, 6, 0, 3, 6], 'steps by the limit TK answered (3), not the one asked for');
});

// Codex review of PR #108, round 5. TK's pages never share a row: its filters (status, requires_approval) run in the
// database query, before the offset, and the sanitizer after it drops nothing more (tk src/public-properties.js). A row
// on two pages means the list moved between two reads: an edit moves a row to the top (order=updated_at.desc), the rows
// above it shift down one, and the edited row is read on neither page. A short last page made only of such a row used to
// end the read with exit 0 (Codex: the page-one changes were written, and a plot whose over-cap price sat on the row that
// was never read kept its committed price). A row seen twice now fails the read, on a short page as on a full one.
test('fetchAllRows: a row on two pages fails the call (TK\'s list moved while it was read), on a short last page too', async () => {
  const pages = (...list) => { let i = 0; return async () => list[i++]; };
  const api = 'https://tk.example.com/p';
  await assert.rejects(fetchAllRows(api, { fetchPage: pages(
    { data: tkRows(3), limit: 3, offset: 0, count: 3 },
    { data: [...tkRows(1, 2), ...tkRows(2, 3)], limit: 3, offset: 3, count: 3 },
  ) }), /^Error: TK page 2 \(offset 3\): row R-2 was on an earlier page \(TK's list changed while it was read\)$/);
  await assert.rejects(fetchAllRows(api, { fetchPage: pages(
    { data: tkRows(3), limit: 3, offset: 0, count: 3 },
    { data: tkRows(1, 2), limit: 3, offset: 3, count: 1 },
  ) }), /^Error: TK page 2 \(offset 3\): row R-2 was on an earlier page/, 'a short last page made only of a row already read');
  await assert.rejects(fetchAllRows(api, { fetchPage: pages({ data: [...tkRows(2), tkRows(1)[0]], limit: 3, offset: 0, count: 3 }) }),
    /^Error: TK page 1 \(offset 0\): row R-0 twice on one page$/);
});

// Codex review of PR #108, round 5: a body without TK's paging fields was taken for the whole list, so a cut-down answer
// ended the read with exit 0. Over HTTP every page must now carry TK's whole envelope, { data, limit, offset, count }
// (tk src/public-properties.js always sends all four), with `limit` no larger than the page size asked for (the Claude
// review of 356ca67: a larger one was trusted). Only a source that cannot page (a data: URL in these tests) may answer
// with a bare list.
test('fetchAllRows over HTTP: a page without TK\'s envelope, or with a page size larger than asked for, fails the call', async () => {
  const one = (body) => fetchAllRows('https://tk.example.com/p', { fetchPage: async () => body });
  await assert.rejects(one(tkRows(3)), /^Error: TK page 1 \(offset 0\): a bare list, not TK's paged answer \{ data, limit, offset, count \}$/);
  await assert.rejects(one([]), /a bare list/);
  await assert.rejects(one({ data: tkRows(3) }), /^Error: TK page 1 \(offset 0\): limit undefined \(asked for 200\)$/);
  await assert.rejects(one({ data: tkRows(3), limit: 200, count: 3 }), /^Error: TK page 1 \(offset 0\): TK answered offset undefined when asked for 0$/);
  await assert.rejects(one({ data: tkRows(3), limit: 200, offset: 0 }), /^Error: TK page 1 \(offset 0\): count undefined but 3 row\(s\)$/);
  await assert.rejects(one({ data: tkRows(3), limit: 400, offset: 0, count: 3 }), /limit 400 \(asked for 200\)/);
  await assert.rejects(one({ data: tkRows(3), limit: 0, offset: 0, count: 3 }), /limit 0 \(asked for 200\)/);
  await assert.rejects(one({ data: tkRows(3), limit: '200', offset: 0, count: 3 }), /limit "200" \(asked for 200\)/);
  assert.equal((await fetchAllRows('https://tk.example.com/p', { fetchPage: tkPages(tkRows(3)).fetchPage })).length, 3);
});

// A row TK takes off its public list while the list is read (a status set to Rented, an approval flag) leaves no trace on
// the pages: the rows after it shift up one, and the row that crosses the page boundary is read on neither page. So a list
// with a full page (more than one page always has one) is read a second time, and both reads must list the same rows in
// the same order; the rows used are the second read's. One short page (69 rows of 200 on 5 Dec) comes from one query and
// is read once (the full-first-page case is the next test).
test('fetchAllRows reads a list of more than one page twice; two reads that differ fail the call', async () => {
  const rows = tkRows(7);
  let calls = 0;
  const fetchPage = async (url) => {
    const offset = Number(new URL(url).searchParams.get('offset'));
    if (++calls === 2) rows.splice(1, 1); // R-1 leaves TK's list once page 1 is read: R-3 is read on neither page
    const data = rows.slice(offset, offset + 3);
    return { data, limit: 3, offset, count: data.length };
  };
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage }),
    /^Error: TK's list changed while it was read: a second read of its 2 pages listed other rows$/);
  assert.equal(calls, 6);
  // Each answer is its own copy of the rows, as each page over HTTP is its own parsed JSON (Claude review of PR #108 at
  // c3d7f04, non-blocking: the fake handed both reads the same row objects, so the edit below reached the first read's
  // rows too, and a fetchAllRows that kept the first read's rows passed this test).
  let n = 0;
  const later = tkRows(5);
  const edits = async (url) => {
    const offset = Number(new URL(url).searchParams.get('offset'));
    if (++n === 3) later[4].price = 'SAR 9,000,000'; // a price edited between the two reads, the order the same
    const data = later.slice(offset, offset + 3).map((r) => ({ ...r }));
    return { data, limit: 3, offset, count: data.length };
  };
  const got = await fetchAllRows('https://tk.example.com/p', { fetchPage: edits });
  assert.equal(got.find((r) => r.id === 'R-4').price, 'SAR 9,000,000', 'the second read is the one used');
});

// Claude + Codex reviews of PR #108 at bef3263 (both FIX, the same item): the second read was made only when the first
// read had rows on more than one page. A full first page followed by an empty one is one page of rows, so it was read
// once; if a row on page 1 left TK's list between the two requests, the row after the page boundary shifted into page 1's
// range, which was already read, and the empty page ended the read. At TK's page size: 201 rows, a page-1 row leaves, and
// row 201 (an over-cap plot, say) is read on neither page; the sync exited 0 and the plot kept its committed price. Now
// a read with any full page (rows on a page = the page size TK answered) is read twice; only a list whose only page is
// short (69 rows of 200 today) is read once.
test('fetchAllRows: a full first page then an empty one is read twice; a page-1 row leaving between the requests fails the call', async () => {
  const api = 'https://tk.example.com/api/public/properties';
  const rows = tkRows(PAGE_SIZE + 1);
  const leaves = tkPages(rows);
  const fetchPage = async (url) => {
    if (leaves.asked.length === 1) rows.splice(5, 1); // R-5 leaves once page 1 is read: R-200 shifts to offset 199
    return leaves.fetchPage(url);
  };
  await assert.rejects(fetchAllRows(api, { fetchPage }),
    /^Error: TK's list changed while it was read: a second read of its 1 page listed other rows$/);
  assert.deepEqual(leaves.asked.map((a) => a.offset), [0, PAGE_SIZE, 0, PAGE_SIZE],
    'the first read is one full page and the empty page after it; the second read finds R-200 on page 1');
  // Controls. Nothing leaves: 201 rows (two pages of rows) and 200 rows (one full page) are each read twice and accepted.
  const stable = tkPages(tkRows(PAGE_SIZE + 1));
  assert.deepEqual((await fetchAllRows(api, { fetchPage: stable.fetchPage })).map((r) => r.id), tkRows(PAGE_SIZE + 1).map((r) => r.id));
  assert.deepEqual(stable.asked.map((a) => a.offset), [0, PAGE_SIZE, PAGE_SIZE + 1, 0, PAGE_SIZE, PAGE_SIZE + 1]);
  const full = tkPages(tkRows(PAGE_SIZE));
  assert.equal((await fetchAllRows(api, { fetchPage: full.fetchPage })).length, PAGE_SIZE);
  assert.deepEqual(full.asked.map((a) => a.offset), [0, PAGE_SIZE, 0, PAGE_SIZE], 'one full page of rows is read twice');
  // A short single page is one query: read once, as before (two requests: the page and the empty one after it).
  const short = tkPages(tkRows(69));
  assert.equal((await fetchAllRows(api, { fetchPage: short.fetchPage })).length, 69);
  assert.deepEqual(short.asked.map((a) => a.offset), [0, 69]);
  // A full page that TK answered at a smaller page size than asked for counts as full too.
  const small = tkPages(tkRows(3), { max: 3 });
  assert.equal((await fetchAllRows(api, { fetchPage: small.fetchPage })).length, 3);
  assert.deepEqual(small.asked.map((a) => a.offset), [0, 3, 0, 3], "full at TK's page size (3), not the one asked for");
});

test('fetchAllRows: a page that fails fails the call, naming the page and its offset', async () => {
  const tk = tkPages(tkRows(7), { max: 3, fail: (offset) => offset === 3 });
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: tk.fetchPage }), /^Error: TK page 2 \(offset 3\): HTTP 502$/);
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: tkPages(tkRows(7), { max: 3, fail: () => true }).fetchPage }),
    /^Error: TK page 1 \(offset 0\): HTTP 502$/);
});

test('fetchAllRows is bounded: a list longer than maxPages fails instead of paging forever', async () => {
  const endless = async (url) => {
    const offset = Number(new URL(url).searchParams.get('offset'));
    return { data: tkRows(2, offset), limit: 2, offset, count: 2 };
  };
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: endless, maxPages: 5 }), /more than 5 pages/);
  assert.ok(MAX_PAGES * PAGE_SIZE >= 2000, 'room for far more than TK lists');
});

// Codex review of PR #108, round 7 (4248deb): a valid list of exactly MAX_PAGES full pages (8,000 rows at TK's page size)
// failed. After page 40 the page limit threw before the empty page at offset 8,000 was asked for, so a list TK answered in
// full stopped the deploy (7,999 rows passed: their last page is short, and the empty page after it was asked for). The
// page after the last one allowed is now always asked for: empty, it ends the read; with rows, the list has more than
// maxPages pages and the read fails there. So one read is at most maxPages + 1 requests.
test('fetchAllRows: a list of exactly maxPages full pages ends on its empty page; a row more fails at the page past the limit', async () => {
  const api = 'https://tk.example.com/p';
  const exact = tkPages(tkRows(10), { max: 2 });
  assert.equal((await fetchAllRows(api, { fetchPage: exact.fetchPage, maxPages: 5 })).length, 10);
  const pass = [0, 2, 4, 6, 8, 10];
  assert.deepEqual(exact.asked.map((a) => a.offset), [...pass, ...pass], 'five full pages and the empty page after them, read twice');
  const over = tkPages(tkRows(11), { max: 2 });
  await assert.rejects(fetchAllRows(api, { fetchPage: over.fetchPage, maxPages: 5 }),
    /^Error: TK page 6 \(offset 10\): TK's list has more than 5 pages \(1 row\(s\) after page 5\)$/);
  assert.deepEqual(over.asked.map((a) => a.offset), pass, 'the read stops at the page past the limit');
  const short = tkPages(tkRows(9), { max: 2 });
  assert.equal((await fetchAllRows(api, { fetchPage: short.fetchPage, maxPages: 5 })).length, 9, 'a short last page at the limit, then the empty page');
  // At TK's own sizes: Codex's 8,000 rows (MAX_PAGES pages of PAGE_SIZE) pass, 8,001 fail.
  const full = tkPages(tkRows(MAX_PAGES * PAGE_SIZE));
  assert.equal((await fetchAllRows(api, { fetchPage: full.fetchPage })).length, MAX_PAGES * PAGE_SIZE);
  assert.equal(full.asked.length, 2 * (MAX_PAGES + 1), 'two reads, each MAX_PAGES pages and the empty one');
  assert.deepEqual(full.asked.at(MAX_PAGES), { limit: PAGE_SIZE, offset: MAX_PAGES * PAGE_SIZE });
  await assert.rejects(fetchAllRows(api, { fetchPage: tkPages(tkRows(MAX_PAGES * PAGE_SIZE + 1)).fetchPage }),
    new RegExp(`^Error: TK page ${MAX_PAGES + 1} \\(offset ${MAX_PAGES * PAGE_SIZE}\\): TK's list has more than ${MAX_PAGES} pages`));
});

test('fetchAllRows refuses a server that ignores the offset or repeats a page', async () => {
  const ignores = async () => ({ data: tkRows(2), limit: 2, offset: 0, count: 2 });
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: ignores }), /TK page 2 \(offset 2\): TK answered offset 0 when asked for 2/);
  const repeats = async (url) => ({ data: tkRows(2), limit: 2, offset: Number(new URL(url).searchParams.get('offset')), count: 2 });
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: repeats }), /TK page 2 \(offset 2\): row R-0 was on an earlier page/);
});

// Owner decision 6 Dec 2026 on PR #108 ("Stop the deploy"): a page sequence that does not add up is a failed read, like
// an HTTP error. TK's envelope is { data, limit, offset, count } with count = the rows on that page (tk
// src/public-properties.js), every row carries its id, and the list is never empty (69 rows on 5 Dec).
test('fetchAllRows: a page sequence that does not add up fails the call', async () => {
  const pages = (...list) => { let i = 0; return async () => list[i++]; };
  const api = 'https://tk.example.com/p';
  await assert.rejects(fetchAllRows(api, { fetchPage: pages({ data: tkRows(2), limit: 3, offset: 0, count: 3 }) }),
    /TK page 1 \(offset 0\): count 3 but 2 row\(s\)/, 'a count that is not the rows on the page');
  await assert.rejects(fetchAllRows(api, { fetchPage: pages({ data: tkRows(2), limit: 2, offset: 0, count: 2 }, { data: tkRows(2, 2), limit: 2, offset: 2, count: '2' }) }),
    /TK page 2 \(offset 2\): count "2" but 2 row\(s\)/, 'a count that is not a number');
  await assert.rejects(fetchAllRows(api, { fetchPage: pages({ data: tkRows(3), limit: 2, offset: 0, count: 3 }) }),
    /TK page 1 \(offset 0\): 3 rows on a page of 2/, 'more rows than the page size TK answered with');
  await assert.rejects(fetchAllRows(api, { fetchPage: pages({ data: [tkRows(1)[0], { status: 'available', price: 'SAR 1' }], limit: 3, offset: 0, count: 2 }) }),
    /TK page 1 \(offset 0\): row 2 has no id/, 'a row without an id');
  await assert.rejects(fetchAllRows(api, { fetchPage: pages({ data: [null], limit: 3, offset: 0, count: 1 }) }), /row 1 has no id/);
  await assert.rejects(fetchAllRows(api, { fetchPage: pages({ data: [], limit: 200, offset: 0, count: 0 }) }), /TK's list came back empty/,
    'an empty list (TK lists ~70 rows; its handler answers [] when its own query returns no array)');
  await assert.rejects(fetchAllRows('data:application/json,{}', { fetchPage: async () => [] }), /came back empty/, 'an empty bare array');
  await assert.rejects(fetchAllRows('data:application/json,{}', { fetchPage: async () => ({ data: [] }) }), /came back empty/);
});

/** A local HTTP server answering every request with `handler`; resolves to its base URL and a close(). */
async function serve(handler) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/p`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

test('fetchJson: an HTTP error, a body that is not JSON, no answer in time and a refused connection all fail, each saying which', async () => {
  const html = await serve((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<html>maintenance</html>'));
  try { await assert.rejects(fetchJson(html.url), /^Error: a body that is not JSON \(24 bytes\)$/); } finally { await html.close(); }
  const down = await serve((req, res) => res.writeHead(503).end('down'));
  try { await assert.rejects(fetchJson(down.url), /^Error: HTTP 503$/); } finally { await down.close(); }
  const hang = await serve(() => {});
  try { await assert.rejects(fetchJson(hang.url, 200), /^Error: no answer within 0\.2s$/); } finally { await hang.close(); }
  const gone = await serve(() => {});
  await gone.close();
  // ECONNREFUSED on Linux; WSL's mirrored loopback answers a closed port with a reset instead.
  await assert.rejects(fetchJson(gone.url), /^Error: fetch failed \(ECONN(REFUSED|RESET)\)$/);
  const ok = await serve((req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[{"id":"A"}]}'));
  try { assert.deepEqual(await fetchJson(ok.url), { data: [{ id: 'A' }] }); } finally { await ok.close(); }
});

// Codex review of PR #108, fix round after 4b72bf5 (finding 1): fetchJson took any 2xx answer (res.ok), so a page answered
// 206 Partial Content with an empty envelope of TK's shape read as the end of the list. TK's handler answers 200 (tk
// src/public-properties.js: res.json(), and 400 or 500 for an error); any other status, a 2xx one too, is not its answer.
test('fetchJson: any status other than 200 fails, a 2xx one too', async () => {
  for (const code of [201, 202, 203, 204, 205, 206, 226]) {
    const s = await serve((req, res) => res.writeHead(code, { 'content-type': 'application/json' }).end('{"data":[],"limit":200,"offset":69,"count":0}'));
    try { await assert.rejects(fetchJson(s.url), new RegExp(`^Error: HTTP ${code}$`), String(code)); } finally { await s.close(); }
  }
});

// Fix round after ac3371e (Codex finding 2, Claude must-fix 1): fetchJson left fetch's default, redirect: 'follow', and
// checked only the last status. A later page answered 302 (or 301) to a URL that answered 200 with an empty envelope at
// the asked offset, and that read as the end of TK's list: the plot on that page (SAR 55m) kept its committed price and
// the run exited 0. TK's handler answers 200 itself (tk src/public-properties.js); a redirect is not its answer, so a
// 3xx now fails like any other status, and the URL it points to is never asked.
test('fetchJson: a redirect fails, saying its status, and its target is never asked', async () => {
  for (const code of [301, 302, 303, 307, 308]) {
    let moved = 0;
    const s = await serve((req, res) => {
      if (req.url.startsWith('/moved')) { moved++; return res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[],"limit":200,"offset":69,"count":0}'); }
      res.writeHead(code, { location: '/moved?limit=200&offset=69' }).end();
    });
    try {
      await assert.rejects(fetchJson(`${s.url}?limit=200&offset=69`), new RegExp(`^Error: HTTP ${code}$`), String(code));
      assert.equal(moved, 0, `${code}: the redirect is not followed`);
    } finally { await s.close(); }
  }
});

/** `text` as UTF-8 bytes with `bytes` in place of `marker` (which it has once). */
function spliceBytes(text, marker, bytes) {
  const parts = text.split(marker);
  assert.equal(parts.length, 2, `${marker} once`);
  return Buffer.concat([Buffer.from(parts[0]), Buffer.from(bytes), Buffer.from(parts[1])]);
}
/** An id with bytes that are not UTF-8: what res.text() read as an id with U+FFFD in it. */
const BAD_UTF8_IDS = [
  ['0xFF as the last byte of the id', [...Buffer.from('LND-6'), 0xff]],
  ['a lead byte 0xC3 cut short after the id', [...Buffer.from('LND-62'), 0xc3]],
  ['an overlong "-" (0xC0 0xAD)', [...Buffer.from('LND'), 0xc0, 0xad, ...Buffer.from('62')]],
];

// Fix round after a43b7c5 (Codex finding 2, Claude must-fix 2): fetchJson read the body with res.text(), which turns bytes
// that are not UTF-8 into U+FFFD. A later page whose plot id had such a byte gave an id that matched no listing (U+FFFD is
// a visible symbol, not in ID_BLANK), so the plot kept its committed price and the run exited 0. JSON text is UTF-8 (RFC
// 8259): a body that is not fails like a body that is not JSON.
test('fetchJson: a body that is not UTF-8 fails, saying so; UTF-8 with Arabic text parses as before', async () => {
  const page = JSON.stringify({ data: [{ id: '@ID@', status: 'available', price: 'SAR 55,000,000', currency: 'SAR' }], limit: 200, offset: 0, count: 1 });
  for (const [what, bytes] of BAD_UTF8_IDS) {
    const body = spliceBytes(page, '@ID@', bytes);
    const s = await serve((req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(body));
    try { await assert.rejects(fetchJson(s.url), new RegExp(`^Error: a body that is not UTF-8 \\(${body.length} bytes\\)$`), what); } finally { await s.close(); }
  }
  const arabic = { data: [{ id: 'LND-62', title: 'أرض سكنية في أبحر الشمالية', status: 'available', price: '٥٥٬٠٠٠٬٠٠٠ ريال', currency: 'SAR' }], limit: 200, offset: 0, count: 1 };
  const body = Buffer.from(JSON.stringify(arabic));
  assert.equal(body[0], 0x7b, 'no BOM: the body starts with "{"');
  const ok = await serve((req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(body));
  try { assert.deepEqual(await fetchJson(ok.url), arabic); } finally { await ok.close(); }
  // A UTF-8 byte order mark before the JSON is skipped, as res.text() skipped it (Claude review of 44a1881, non-blocking:
  // no test held the decoder to that).
  const bom = await serve((req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body])));
  try { assert.deepEqual(await fetchJson(bom.url), arabic); } finally { await bom.close(); }
});

// Codex review of PR #108 at c3d7f04: TK's handler answers Cache-Control: public, max-age=60 (tk
// src/public-properties.js), and fetchJson asked for no fresh answer, so a shared cache in front of TK (a CDN cache rule, a
// caching proxy) could answer the second read from the first. The two reads then list the same rows whatever TK's list
// did between them, and the change check is defeated: exit 0, an over-cap plot kept at its committed price. Live TK
// answers carry cf-cache-status DYNAMIC today (Cloudflare does not cache them), so it was not reachable on 7 Dec 2026.
// Every page request now tells fetch not to use or fill a cache (cache: 'no-store') and tells any cache on the way to ask
// TK (Cache-Control: no-cache, and Pragma: no-cache for an HTTP/1.0 cache), on every page of both reads.
test('fetchJson asks for every page of both reads fresh: cache no-store, Cache-Control and Pragma no-cache', async () => {
  const tk = tkPages(tkRows(PAGE_SIZE + 1));
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(await tk.fetchPage(String(url))),
      { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' } });
  };
  let got;
  try {
    got = await fetchAllRows('https://tk.example.com/api/public/properties'); // fetchPage: fetchJson, the script's own
  } finally { globalThis.fetch = real; }
  assert.equal(got.length, PAGE_SIZE + 1);
  assert.deepEqual(calls.map((c) => Number(new URL(c.url).searchParams.get('offset'))), [0, PAGE_SIZE, PAGE_SIZE + 1, 0, PAGE_SIZE, PAGE_SIZE + 1],
    'two reads of two pages of rows and the empty page after them');
  for (const { url, init } of calls) {
    assert.equal(init.cache, 'no-store', url);
    const h = new Headers(init.headers);
    assert.equal(h.get('cache-control'), 'no-cache', url);
    assert.equal(h.get('pragma'), 'no-cache', url);
    assert.equal(h.get('accept'), 'application/json', `${url}: the headers it sent before are still sent`);
    assert.equal(h.get('user-agent'), 'bona-sync/1.0', url);
    assert.equal(init.redirect, 'manual', url);
  }
});

/**
 * A shared HTTP cache in front of `origin` (a base URL), as a CDN cache rule or a caching proxy in front of TK would be: it
 * keeps each 200 answer by URL for the max-age of its `Cache-Control: public, max-age=N` (TK's handler sends public,
 * max-age=60) and replays it to a later request for the same URL, unless that request says no-cache (Cache-Control
 * no-cache, no-store or max-age=0, or Pragma: no-cache with no Cache-Control; RFC 9111 5.2.1, 5.4), which goes to the
 * origin and refreshes the copy. `seen` records each request: its URL, its Cache-Control and Pragma, and whether the cache
 * answered it (`replayed`). Resolves to { url (the base), seen, close() }. With `ignoreDirectives` the cache never looks at a
 * request's directives (Cloudflare's cache does not either): it replays by URL alone.
 */
async function cachingProxy(origin, { ignoreDirectives = false } = {}) {
  const kept = new Map();
  const seen = [];
  const server = createServer(async (req, res) => {
    const cc = req.headers['cache-control'];
    const directives = String(cc ?? '').toLowerCase().split(',').map((d) => d.trim());
    const fresh = !ignoreDirectives && (directives.some((d) => d === 'no-cache' || d === 'no-store' || d === 'max-age=0')
      || (cc == null && /\bno-cache\b/i.test(String(req.headers.pragma ?? ''))));
    const copy = kept.get(req.url);
    const replayed = !fresh && copy != null && Date.now() < copy.until;
    seen.push({ url: req.url, cacheControl: cc, pragma: req.headers.pragma, replayed });
    if (replayed) {
      return res.writeHead(copy.status, { ...copy.headers, age: String(Math.floor((Date.now() - copy.at) / 1000)), 'x-cache': 'HIT' }).end(copy.body);
    }
    try {
      const up = await new Promise((resolve, reject) => httpGet(new URL(req.url, origin), { agent: false }, (r) => {
        const chunks = [];
        r.on('data', (c) => chunks.push(c)).on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) })).on('error', reject);
      }).on('error', reject));
      const headers = { 'content-type': up.headers['content-type'] ?? 'application/json' };
      if (up.headers['cache-control']) headers['cache-control'] = up.headers['cache-control'];
      const maxAge = /\bpublic\b/.test(headers['cache-control'] ?? '') ? Number(/\bmax-age=(\d+)/.exec(headers['cache-control'])?.[1] ?? 0) : 0;
      if (up.status === 200 && maxAge > 0) kept.set(req.url, { status: 200, headers, body: up.body, at: Date.now(), until: Date.now() + maxAge * 1000 });
      res.writeHead(up.status, { ...headers, 'x-cache': 'MISS' }).end(up.body);
    } catch { res.writeHead(502).end('bad gateway'); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

/** TK at its page size behind `cachingProxy`: 200 rows, then plot LND-006 at SAR 55m; R-5 leaves after request 1. */
async function tkBehindCache(proxyOptions) {
  const rows = [...tkRows(PAGE_SIZE), { id: 'LND-006', status: 'available', price: 'SAR 55,000,000', currency: 'SAR' }];
  const tk = tkPages(rows);
  let requests = 0;
  const origin = await serve(async (req, res) => {
    if (++requests === 2) rows.splice(5, 1); // R-5 leaves once page 1 is answered: LND-006 shifts to offset 199
    const body = await tk.fetchPage(new URL(req.url, 'http://127.0.0.1').href);
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' }).end(JSON.stringify(body)); // TK's header
  });
  const proxy = await cachingProxy(origin.url, proxyOptions);
  return { api: `${proxy.url}/p`, asked: tk.asked, seen: proxy.seen, close: async () => { await proxy.close(); await origin.close(); } };
}

// The fake is a real cache: requests that do not say no-cache (what fetchJson sent before the fix) are answered from it,
// so the second read is the first replayed, the two agree, and the plot that moved into page 1 is read on neither. With
// fetchJson every request reaches TK, and the second read sees the change.
test('behind the cache-replay fake: requests without no-cache read a stale second read; fetchJson\'s reach TK and fail the call', async () => {
  const plain = await tkBehindCache();
  try {
    // no no-cache, and no `fresh` parameter either: this is the request fetchJson sent before the no-cache fix
    const unkeyed = (url) => { const u = new URL(url); u.searchParams.delete('fresh'); return u.href; };
    const rows = await fetchAllRows(plain.api, { fetchPage: async (url) => (await fetch(unkeyed(url))).json() });
    assert.equal(rows.length, PAGE_SIZE);
    assert.ok(!rows.some((r) => r.id === 'LND-006'), 'the plot is read on neither read');
    assert.deepEqual(plain.seen.map((s) => s.replayed), [false, false, true, true], 'the second read is the first, replayed by the cache');
    assert.deepEqual(plain.asked.map((a) => a.offset), [0, PAGE_SIZE], 'TK itself was asked for each page once');
  } finally { await plain.close(); }
  const fresh = await tkBehindCache();
  try {
    await assert.rejects(fetchAllRows(fresh.api), /^Error: TK's list changed while it was read: a second read of its 1 page listed other rows$/);
    assert.deepEqual(fresh.seen.map((s) => s.replayed), [false, false, false, false], 'the cache answered none of them');
    assert.deepEqual(fresh.asked.map((a) => a.offset), [0, PAGE_SIZE, 0, PAGE_SIZE], 'every request reached TK');
    for (const s of fresh.seen) {
      assert.equal(s.cacheControl, 'no-cache', s.url);
      assert.equal(s.pragma, 'no-cache', s.url);
    }
  } finally { await fresh.close(); }
});

// A cache that ignores request directives (Cloudflare's does) replays by URL alone, so no-cache cannot reach TK through it.
// Every page request therefore carries a parameter no earlier request had: a different URL is a different cache entry.
test('behind a cache that ignores request directives: a unique parameter on every page request still reaches TK and fails the call', async () => {
  const f = await tkBehindCache({ ignoreDirectives: true });
  try {
    await assert.rejects(fetchAllRows(f.api), /^Error: TK's list changed while it was read: a second read of its 1 page listed other rows$/);
    assert.deepEqual(f.seen.map((s) => s.replayed), [false, false, false, false], 'the cache answered none of them');
    assert.deepEqual(f.asked.map((a) => a.offset), [0, PAGE_SIZE, 0, PAGE_SIZE], 'every request reached TK');
    const fresh = f.seen.map((s) => new URL(s.url, 'http://x').searchParams.get('fresh'));
    assert.ok(fresh.every((v) => v && v.length >= 16), 'each request has a fresh parameter');
    assert.equal(new Set(fresh).size, fresh.length, 'no two requests share one');
  } finally { await f.close(); }
});

test('fetchAllRows: a source that cannot page (a data: URL) is the whole list in one request, a bare array or { data }', async () => {
  let calls = 0;
  const bare = await fetchAllRows('data:application/json,[]', { fetchPage: async () => { calls++; return tkRows(250); } });
  assert.equal(bare.length, 250);
  const asked = [];
  const data = await fetchAllRows('data:application/json,{}', { fetchPage: async (u) => { asked.push(u); return { data: tkRows(250) }; } });
  assert.equal(data.length, 250);
  assert.deepEqual(asked, ['data:application/json,{}'], 'no limit/offset glued onto a data: URL');
  assert.equal(calls, 1);
  await assert.rejects(fetchAllRows('https://tk.example.com/p', { fetchPage: async () => ({ rows: [] }) }), /unexpected payload shape/);
  await assert.rejects(fetchAllRows('data:application/json,{}', { fetchPage: async () => [...tkRows(2), tkRows(1)[0]] }), /row R-0 twice on one page/);
});

/**
 * The real script against a local fake of TK that pages by `max` (as TK would with a smaller MAX_LIMIT). `answer(offset)`
 * may replace a page's reply: a string (as UTF-8) or a Buffer (its bytes) is sent as the body as it is, anything else as
 * JSON. `code(offset)` is the HTTP status
 * of a page's reply (200, TK's, unless the test says otherwise), and `headers(offset)` any other headers it carries (a
 * `location`, say). Each of the three also gets the request's URL. `front(origin)`, if given, puts a server in front of
 * the fake (cachingProxy, say; it resolves to { url, close() }), and the script asks that server. Resolves to the exit
 * status, stdout (`out`), stderr and the offsets asked for (of the fake itself).
 */
async function syncOverHttp(dir, rows, { answer = () => null, code = () => 200, headers = () => ({}), front, ...opts } = {}) {
  const tk = tkPages(rows, opts);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const special = answer(offset, url);
    const head = { 'content-type': 'application/json', ...headers(offset, url) };
    if (special != null) {
      tk.asked.push({ limit: Number(url.searchParams.get('limit')), offset });
      return res.writeHead(code(offset, url), head).end(typeof special === 'string' || Buffer.isBuffer(special) ? special : JSON.stringify(special));
    }
    try {
      const body = await tk.fetchPage(url.href);
      res.writeHead(code(offset, url), head).end(JSON.stringify(body));
    } catch { res.writeHead(502).end('bad gateway'); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let proxy = null;
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    if (front) proxy = await front(origin);
    const api = `${proxy?.url ?? origin}/api/public/properties`;
    const run = await new Promise((resolve) => execFile(process.execPath, [path.join(dir, 'scripts/sync-listings.mjs')],
      { encoding: 'utf8', env: { ...process.env, TK_PUBLIC_API: api } },
      (err, stdout, stderr) => resolve({ status: err ? err.code : 0, out: stdout, stderr })));
    return { ...run, asked: tk.asked };
  } finally {
    await proxy?.close();
    await new Promise((r) => server.close(r));
  }
}

test('the deploy sync updates a listing that sits on a later page of TK\'s list', async () => {
  const dir = tree([listing('BONA-T8', 'VIL-8', { type: 'villa', kind: 'house' }), listing('BONA-T9', 'APT-9', { type: 'apartment', kind: 'apartment' })]);
  try {
    const rows = [...tkRows(4), { id: 'APT-9', status: 'reserved', price: 'SAR 1,100,000', currency: 'SAR' }, { id: 'VIL-8', status: 'available', price: 'SAR 7,150,000', currency: 'SAR' }];
    const { status, out, stderr, asked } = await syncOverHttp(dir, rows, { max: 2 });
    assert.equal(status, 0, stderr);
    assert.equal(stderr, '');
    assert.deepEqual(asked.map((a) => a.offset), [0, 2, 4, 6, 0, 2, 4, 6], 'pages until the empty one after the last full page, twice');
    assert.match(out, /sync: 6 API rows in 3 pages \(read twice\), 2 matched, 3 change\(s\)/, 'the empty page that ends each read is no page of the list');
    const after = Object.fromEntries(read(dir).map((l) => [l.id, l]));
    assert.equal(after['BONA-T8'].price.amount, 7_150_000, 'the last page reaches listings.json');
    assert.equal(after['BONA-T9'].status, 'reserved');
    assert.equal(after['BONA-T9'].price.amount, 1_100_000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Claude + Codex reviews of PR #108 at bef3263, through the real script (fetchAllRows above has the unit case at TK's
// page size). Page size 2; TK lists two houses, then plot BONA-046 at SAR 55,000,000. The first house leaves TK's list
// once request 1 is answered, so the plot shifts to offset 1 and the page at offset 2 is empty: the first read is one
// full page. It used to be read once (exit 0, the plot kept its committed SAR 3,816,000 and its place). The second read
// lists other rows, so the run stops: exit 1, listings.json byte for byte.
test('a row that leaves TK\'s list after a full first page stops the run: exit 1, listings.json byte for byte', async () => {
  const listings = () => [
    listing('BONA-T60', 'VIL-60', { type: 'villa', kind: 'house' }),
    listing('BONA-T61', 'VIL-61', { type: 'villa', kind: 'house' }),
    listing('BONA-046', 'LND-006', { type: 'land', kind: 'land', price: { amount: 3_816_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
  ];
  const tkList = () => [
    { id: 'VIL-60', status: 'available', price: 'SAR 2,000,000', currency: 'SAR' },
    { id: 'VIL-61', status: 'available', price: 'SAR 3,000,000', currency: 'SAR' },
    { id: 'LND-006', status: 'available', price: 'SAR 55,000,000', currency: 'SAR' },
  ];
  const dir = tree(listings());
  const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8');
  try {
    const rows = tkList();
    let requests = 0;
    const leave = () => { if (++requests === 2) rows.splice(0, 1); return null; }; // VIL-60 leaves after request 1
    const { status, out, stderr, asked } = await syncOverHttp(dir, rows, { max: 2, answer: leave });
    assert.equal(status, 1, `exit 1, not 0 (stdout: ${out})`);
    assert.deepEqual(asked.map((a) => a.offset), [0, 2, 0, 2], 'one full page and the empty one after it, read twice');
    assert.match(stderr, FAILED);
    assert.match(stderr, /^sync FAILED: TK's list changed while it was read: a second read of its 1 page listed other rows\./);
    assert.doesNotMatch(out, /^sync[ :(]/m, 'no "sync:" summary, nothing applied');
    assert.equal(fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8'), before, 'listings.json is exactly as committed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  // Control: nothing leaves. Two pages of rows, read twice; the plot is read and comes off for the cap.
  const ok = tree(listings());
  try {
    const { status, out, stderr, asked } = await syncOverHttp(ok, tkList(), { max: 2 });
    assert.equal(status, 0, stderr);
    assert.deepEqual(asked.map((a) => a.offset), [0, 2, 3, 0, 2, 3]);
    assert.match(out, /sync: 3 API rows in 2 pages \(read twice\), 3 matched/);
    assert.match(out, /BONA-046 REMOVED — land at\/above the SAR 50,000,000 cap \(55,000,000 SAR eq\.\)/);
    assert.deepEqual(read(ok).map((l) => l.id), ['BONA-T60', 'BONA-T61']);
  } finally { fs.rmSync(ok, { recursive: true, force: true }); }
  // Control: TK lists the two houses only, one full page, nothing leaves: read twice, exit 0.
  const one = tree(listings().slice(0, 2));
  try {
    const { status, out, stderr, asked } = await syncOverHttp(one, tkList().slice(0, 2), { max: 2 });
    assert.equal(status, 0, stderr);
    assert.deepEqual(asked.map((a) => a.offset), [0, 2, 0, 2]);
    assert.match(out, /sync: 2 API rows in 1 page \(read twice\), 2 matched/);
  } finally { fs.rmSync(one, { recursive: true, force: true }); }
});

// Codex review of PR #108 at c3d7f04, through the real script: TK behind a shared cache that keeps TK's answers for the
// 60 s its handler allows (Cache-Control: public, max-age=60). 201 rows at TK's page size: R-0 to R-199, then plot BONA-046
// (LND-006) at SAR 55,000,000. R-5 leaves TK's list once request 1 is answered, so the plot shifts into page 1's range and
// the page at offset 200 comes back empty: the first read is one full page, so it is read again. Before this fix the cache
// answered the second read from the first (the same 200 rows, the same empty page): the reads agreed, the run exited 0 and
// the plot kept its committed SAR 3,816,000 and its place on the site. Now every request says no-cache, the second read
// reaches TK and lists other rows, and the run stops: exit 1, listings.json byte for byte.
test('behind a shared cache, the second read still reaches TK: a page-1 row leaving after request 1 stops the run, exit 1, listings.json byte for byte', async () => {
  const listings = () => [
    listing('BONA-T70', 'R-7', { type: 'villa', kind: 'house' }),
    listing('BONA-046', 'LND-006', { type: 'land', kind: 'land', price: { amount: 3_816_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
  ];
  const tkList = () => [...tkRows(PAGE_SIZE), { id: 'LND-006', status: 'available', price: 'SAR 55,000,000', currency: 'SAR' }];
  const tkCache = () => ({ 'cache-control': 'public, max-age=60' }); // TK's handler (tk src/public-properties.js)
  let proxy;
  const front = async (origin) => (proxy = await cachingProxy(origin));
  const dir = tree(listings());
  const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8');
  try {
    const rows = tkList();
    let requests = 0;
    const leave = () => { if (++requests === 2) rows.splice(5, 1); return null; }; // R-5 leaves after request 1
    const { status, out, stderr, asked } = await syncOverHttp(dir, rows, { answer: leave, headers: tkCache, front });
    assert.equal(status, 1, `exit 1, not 0 (stdout: ${out})`);
    assert.deepEqual(asked.map((a) => a.offset), [0, PAGE_SIZE, 0, PAGE_SIZE],
      'every request reached TK: one full page and the empty page after it, read twice');
    assert.deepEqual(proxy.seen.map((s) => s.replayed), [false, false, false, false], 'the cache answered none of them');
    for (const s of proxy.seen) {
      assert.equal(s.cacheControl, 'no-cache', `${s.url}: Cache-Control`);
      assert.equal(s.pragma, 'no-cache', `${s.url}: Pragma`);
    }
    assert.match(stderr, FAILED);
    assert.match(stderr, /^sync FAILED: TK's list changed while it was read: a second read of its 1 page listed other rows\./);
    assert.doesNotMatch(out, /^sync[ :(]/m, 'no "sync:" summary, nothing applied');
    assert.equal(fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8'), before, 'listings.json is exactly as committed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  // Control: nothing leaves. 201 rows through the same kind of cache: two pages of rows and the empty page, read twice,
  // every request at TK with no-cache; the plot is read and comes off for the cap.
  const ok = tree(listings());
  try {
    const { status, out, stderr, asked } = await syncOverHttp(ok, tkList(), { headers: tkCache, front });
    assert.equal(status, 0, stderr);
    assert.deepEqual(asked.map((a) => a.offset), [0, PAGE_SIZE, PAGE_SIZE + 1, 0, PAGE_SIZE, PAGE_SIZE + 1]);
    assert.equal(proxy.seen.length, 6);
    assert.ok(proxy.seen.every((s) => !s.replayed && s.cacheControl === 'no-cache' && s.pragma === 'no-cache'), JSON.stringify(proxy.seen));
    assert.match(out, /sync: 201 API rows in 2 pages \(read twice\), 2 matched/);
    assert.match(out, /BONA-046 REMOVED — land at\/above the SAR 50,000,000 cap \(55,000,000 SAR eq\.\)/);
    assert.deepEqual(read(ok).map((l) => l.id), ['BONA-T70']);
  } finally { fs.rmSync(ok, { recursive: true, force: true }); }
});

// Owner decision 6 Dec 2026 on PR #108, "Stop the deploy": if any page of TK's list fails, the build fails and the live
// site stays as it was. (Round 1 of the review applied the pages that did arrive, "sync partial"; Codex rounds 2-4 showed
// that a listing on the missing page then kept its committed price, which may be one the live site no longer shows.)
// So nothing is applied: the run exits 1 with the reason, listings.json is not touched, and deploy.yml stops before the
// build. A plot that crossed the cap on page one comes off at the next run that reads the whole list.
test('a later page that fails stops the run: exit 1, the reason, and listings.json untouched (nothing from page one either)', async () => {
  const dir = tree([
    listing('BONA-T10', 'VIL-10', { type: 'villa', kind: 'house' }),
    listing('BONA-T11', 'LND-11', { type: 'land', kind: 'land', price: { amount: 40_000_000, currency: 'SAR', from: false, onRequest: false } }),
    listing('BONA-T12', 'VIL-12', { type: 'villa', kind: 'house' }),
  ]);
  const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8');
  try {
    const rows = [{ id: 'VIL-10', status: 'sold', price: 'SAR 2,000,000', currency: 'SAR' }, { id: 'LND-11', status: 'available', price: 'SAR 55,000,000', currency: 'SAR' },
      ...tkRows(2), { id: 'VIL-12', status: 'reserved', price: 'SAR 3,000,000', currency: 'SAR' }];
    const { status, out, stderr, asked } = await syncOverHttp(dir, rows, { max: 2, fail: (offset) => offset === 2 });
    assert.equal(status, 1, 'a non-zero exit fails the deploy step');
    assert.deepEqual(asked.map((a) => a.offset), [0, 2], 'stops at the page that failed');
    assert.match(stderr, FAILED);
    assert.match(stderr, /^sync FAILED: TK page 2 \(offset 2\): HTTP 502\./);
    assert.doesNotMatch(out, /^sync[ :(]/m, 'no "sync:" summary, no partial apply');
    assert.equal(fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8'), before, 'listings.json is exactly as committed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a first page that fails stops the run: exit 1, listings.json untouched', async () => {
  const dir = tree([listing('BONA-T13', 'VIL-13', { type: 'villa', kind: 'house' })]);
  const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8');
  try {
    const { status, stderr } = await syncOverHttp(dir, [{ id: 'VIL-13', status: 'sold', price: 'SAR 2,000,000', currency: 'SAR' }], { max: 2, fail: () => true });
    assert.equal(status, 1);
    assert.match(stderr, FAILED);
    assert.match(stderr, /TK page 1 \(offset 0\): HTTP 502/);
    assert.equal(fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8'), before);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a page that is not JSON, or whose count does not add up, stops the run the same way', async () => {
  const rows = [{ id: 'VIL-14', status: 'sold', price: 'SAR 2,000,000', currency: 'SAR' }, ...tkRows(3)];
  for (const [answer, why] of [
    [(offset) => (offset === 2 ? '<html>502 Bad Gateway</html>' : null), /TK page 2 \(offset 2\): a body that is not JSON/],
    [(offset) => (offset === 0 ? { data: rows.slice(0, 2), limit: 2, offset: 0, count: 5 } : null), /TK page 1 \(offset 0\): count 5 but 2 row\(s\)/],
    [() => ({ data: [], limit: 200, offset: 0, count: 0 }), /TK's list came back empty/],
  ]) {
    const dir = tree([listing('BONA-T14', 'VIL-14', { type: 'villa', kind: 'house' })]);
    const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8');
    try {
      const { status, stderr } = await syncOverHttp(dir, rows, { max: 2, answer });
      assert.equal(status, 1, stderr);
      assert.match(stderr, FAILED);
      assert.match(stderr, why);
      assert.equal(fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8'), before);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

// Codex review of PR #108, round 5, the CLI regression it asked for: a short second page made only of a row already read,
// or an answer without TK's paging fields, used to end the read with exit 0. The page-one changes were written, and the
// plot whose over-cap TK price was on the row never read (LND-42 here) kept its committed SAR 40m and its place.
test('a short last page of a row already read, or an answer without TK\'s envelope, stops the run: exit 1, listings.json byte for byte', async () => {
  const rows = [{ id: 'VIL-40', status: 'sold', price: 'SAR 2,000,000', currency: 'SAR' }, { id: 'APT-41', status: 'reserved', price: 'SAR 1,100,000', currency: 'SAR' },
    { id: 'LND-42', status: 'available', price: 'SAR 55,000,000', currency: 'SAR' }];
  for (const [answer, why] of [
    [(offset) => (offset === 2 ? { data: [rows[1]], limit: 2, offset: 2, count: 1 } : null), /^sync FAILED: TK page 2 \(offset 2\): row APT-41 was on an earlier page/],
    [(offset) => (offset === 0 ? { data: rows } : null), /^sync FAILED: TK page 1 \(offset 0\): limit undefined \(asked for 200\)/],
    [(offset) => (offset === 0 ? rows : null), /^sync FAILED: TK page 1 \(offset 0\): a bare list/],
  ]) {
    const dir = tree([
      listing('BONA-T40', 'VIL-40', { type: 'villa', kind: 'house' }),
      listing('BONA-T41', 'APT-41', { type: 'apartment', kind: 'apartment' }),
      listing('BONA-T42', 'LND-42', { type: 'land', kind: 'land', price: { amount: 40_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
    ]);
    const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'));
    try {
      const { status, out, stderr } = await syncOverHttp(dir, rows, { max: 2, answer });
      assert.equal(status, 1, `${why}: ${stderr}${out}`);
      assert.match(stderr, FAILED);
      assert.match(stderr, why);
      assert.doesNotMatch(out, /^sync[ :(]/m, 'no "sync:" summary, no partial apply');
      assert.ok(fs.readFileSync(path.join(dir, 'src/data/listings.json')).equals(before), 'listings.json byte for byte as committed');
      assert.deepEqual(fs.readdirSync(path.join(dir, 'src/data')), ['listings.json'], 'no temp file left behind');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

// Codex review of PR #108, round 6, the two CLI cases: a page TK cuts short the same way on both reads (offset 2 answers
// one row of 2, count 1; the over-cap plot LND-73 sits at offset 3), and a row without a `price` field (the plot kept its
// committed SAR 40m). Both used to end with exit 0 and the plot on the site.
test('a page TK cuts short, or a row without a price field, stops the run: exit 1, listings.json byte for byte', async () => {
  const rows = [{ id: 'VIL-70', status: 'sold', price: 'SAR 2,000,000', currency: 'SAR' }, { id: 'APT-71', status: 'reserved', price: 'SAR 1,100,000', currency: 'SAR' },
    { id: 'VIL-72', status: 'available', price: 'SAR 3,000,000', currency: 'SAR' }, { id: 'LND-73', status: 'available', price: 'SAR 55,000,000', currency: 'SAR' }];
  for (const [list, answer, why] of [
    [rows, (offset) => (offset === 2 ? { data: [rows[2]], limit: 2, offset: 2, count: 1 } : null),
      /^sync FAILED: TK page 3 \(offset 3\): 1 row\(s\) after a short page \(offset 2 answered 1 of 2\)/],
    [[...rows.slice(0, 3), { id: 'LND-73', status: 'available', price_text: null, currency: 'SAR' }], () => null,
      /^sync FAILED: TK page 2 \(offset 2\): row LND-73 has no price field/],
  ]) {
    const dir = tree([
      listing('BONA-T70', 'VIL-70', { type: 'villa', kind: 'house' }),
      listing('BONA-T71', 'APT-71', { type: 'apartment', kind: 'apartment' }),
      listing('BONA-T73', 'LND-73', { type: 'land', kind: 'land', price: { amount: 40_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
    ]);
    const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'));
    try {
      const { status, out, stderr } = await syncOverHttp(dir, list, { max: 2, answer });
      assert.equal(status, 1, `${why}: ${stderr}${out}`);
      assert.match(stderr, FAILED);
      assert.match(stderr, why);
      assert.doesNotMatch(out, /^sync[ :(]/m, 'no "sync:" summary, no partial apply');
      assert.ok(fs.readFileSync(path.join(dir, 'src/data/listings.json')).equals(before), 'listings.json byte for byte as committed');
      assert.deepEqual(fs.readdirSync(path.join(dir, 'src/data')), ['listings.json'], 'no temp file left behind');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('a crash stops the run too (it used to print "sync skipped" and exit 0)', () => {
  const dir = tree([]);
  try {
    fs.writeFileSync(path.join(dir, 'src/data/listings.json'), '{ not json');
    const r = syncRun(dir, dataUrl([{ id: 'VIL-1', status: 'available', price: 'SAR 1,000,000', currency: 'SAR' }]));
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /^sync FAILED: .*JSON/);
    assert.match(r.stderr, /the deploy stops/);
    assert.equal(fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8'), '{ not json');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The other half of "Stop the deploy": deploy.yml must not swallow the sync's exit code (it ran
// `node scripts/sync-listings.mjs || echo "sync skipped"` until 6 Dec 2026), and nothing after it in the build job may
// run on a failure, so the Pages artifact is never uploaded and the deploy job (needs: build) never starts.
test('deploy.yml: a failed sync fails the build job before anything is built or uploaded', () => {
  const yml = fs.readFileSync(path.join(ROOT, '.github/workflows/deploy.yml'), 'utf8');
  const jobs = yml.slice(yml.indexOf('\njobs:\n'));
  const build = jobs.slice(jobs.indexOf('\n  build:\n'), jobs.indexOf('\n  deploy:\n'));
  assert.ok(build.length > 0 && jobs.includes('\n  deploy:\n'), 'a build job and a deploy job');
  const code = build.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n'); // comments may name what they forbid
  const steps = code.split(/\n {6}- /).slice(1);
  const at = (re) => steps.findIndex((s) => re.test(s));
  const sync = at(/scripts\/sync-listings\.mjs/);
  assert.ok(sync >= 0, 'the build job runs the sync');
  assert.match(steps[sync], /\n {8}run: node scripts\/sync-listings\.mjs\s*$/, 'the step runs the sync and nothing else: no `|| ...`, no `; true`');
  for (const later of [/scripts\/curate\/validate\.mjs/, /npm run build/, /upload-pages-artifact/]) {
    assert.ok(at(later) > sync, `${later} runs after the sync`);
  }
  assert.doesNotMatch(code, /continue-on-error/, 'no step of the build job may carry on past a failure');
  assert.doesNotMatch(code, /^\s+if:/m, 'no step of the build job runs on a failure (if: always() / failure())');
  const deploy = jobs.slice(jobs.indexOf('\n  deploy:\n'));
  assert.match(deploy, /\n {4}needs: build\n/, 'the deploy job starts only after a build job that passed');
  assert.doesNotMatch(deploy.split(/\n {4}steps:\n/)[0], /\n {4}if:/, 'and it has no if: that would start it after a failed build');
});

// Codex reviews of PR #108. Round 1: TK switching a plot to "Upon Request" left the old number in place, so the plot
// stayed on the site although land without a published price is off it (rules.mjs isLandPublic). Round 2: the same for a
// plot TK sends with a null or empty price, and a house kept quoting a price TK no longer publishes (BONA-005 would have
// gone on at SAR 7,150,000). TK's rows always carry `price` (tk src/public-properties.js: `row.price ?? null`), and its
// own words for "no price" are "Upon Request" and "Price on request".
// Now: a matched row whose price is not a price (on-request words, null, empty, no figure) has no published price.
// Every kind then shows "on request" (onRequest: true, amount null: the shape of every on-request listing in the file);
// a plot without a price comes off the site, a house or an apartment stays on it. A row without a price field is not TK's
// answer and stops the run (Codex review of PR #108, round 6: a plot on such a row kept its committed price and its place).
test('a matched row TK sends without a price: a plot comes off the site, a house stays on it "on request"', () => {
  const plot = (id, ref, amount) => listing(id, ref, { type: 'land', kind: 'land', price: { amount, currency: 'SAR', from: false, period: null, onRequest: false } });
  const dir = tree([
    plot('BONA-T14', 'LND-14', 9_000_000),
    plot('BONA-T15', 'LND-15', 8_000_000),
    plot('BONA-T17', 'LND-17', 7_000_000),
    plot('BONA-T18', 'LND-18', 6_000_000),
    plot('BONA-T19', 'LND-19', 5_000_000),
    listing('BONA-T16', 'VIL-16', { type: 'villa', kind: 'house', price: { amount: 7_150_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
    listing('BONA-T20', 'APT-20', { type: 'apartment', kind: 'apartment' }),
    listing('BONA-T21', 'VIL-21', { type: 'villa', kind: 'house' }),
  ]);
  try {
    const out = sync(dir, [
      { id: 'LND-14', status: 'available', price: 'Upon Request', currency: 'SAR' },
      { id: 'LND-15', status: 'available', price: null, price_text: 'Price on request', currency: 'SAR' },
      { id: 'LND-17', status: 'available', price: null, price_text: null, currency: 'SAR' },
      { id: 'LND-18', status: 'available', price: '   ', currency: 'SAR' },
      { id: 'LND-19', status: 'available', price: 'Call the office', currency: 'SAR' },
      { id: 'VIL-16', status: 'available', price: 'Upon Request', currency: 'SAR' },
      { id: 'APT-20', status: 'available', price: null, price_text: null, currency: 'SAR' },
      { id: 'VIL-21', status: 'reserved', price: 'SAR 1,000,000', currency: 'SAR' },
    ]);
    assert.doesNotMatch(out, /sync skipped/, out);
    assert.match(out, /BONA-T14 price 9000000 -> on request/);
    assert.match(out, /BONA-T14 REMOVED — land at\/above the SAR 50,000,000 cap \(no published price\)/);
    for (const id of ['BONA-T15', 'BONA-T17', 'BONA-T18', 'BONA-T19']) assert.match(out, new RegExp(`${id} REMOVED — land at/above`), id);
    assert.match(out, /BONA-T16 price 7150000 -> on request/);
    const after = Object.fromEntries(read(dir).map((l) => [l.id, l]));
    assert.deepEqual(Object.keys(after), ['BONA-T16', 'BONA-T20', 'BONA-T21'], 'every plot without a price is off the site');
    assert.deepEqual(after['BONA-T16'].price, { amount: null, currency: 'SAR', from: false, period: null, onRequest: true },
      'the house stays on the site and quotes no price, as TK');
    assert.equal(after['BONA-T20'].price.onRequest, true, 'an apartment TK sends with a null price: on request');
    assert.equal(after['BONA-T20'].price.amount, null);
    assert.deepEqual(after['BONA-T21'].price, { amount: 1_000_000, currency: 'SAR', from: false, onRequest: false }, 'the same price: unchanged');
    assert.equal(after['BONA-T21'].status, 'reserved');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a row without a price field stops the run (a data: source too): exit 1, listings.json untouched', () => {
  const dir = tree([listing('BONA-T21', 'VIL-21', { type: 'villa', kind: 'house' }),
    listing('BONA-T22', 'LND-22', { type: 'land', kind: 'land', price: { amount: 4_000_000, currency: 'SAR', from: false, period: null, onRequest: false } })]);
  const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8');
  try {
    const r = syncRun(dir, dataUrl([{ id: 'VIL-21', status: 'reserved', price: 'SAR 1,000,000', currency: 'SAR' }, { id: 'LND-22', status: 'available', currency: 'SAR' }]));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, FAILED);
    assert.match(r.stderr, /^sync FAILED: TK page 1 \(offset 0\): row LND-22 has no price field/);
    assert.equal(fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8'), before);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, fix round after f99b9b2 (finding 1): on a later page, an object for a villa's price and a
// Boolean for a plot's exited 0: the villa went "on request" and the plot came off, from an answer TK never sends. Such a
// row stops the run, as a row without a price field does: exit 1, listings.json byte for byte.
test('a row whose price or price_text is not a number, a string or null stops the run (a later page): exit 1, listings.json byte for byte', async () => {
  const good = { 'VIL-61': { id: 'VIL-61', status: 'available', price: 'SAR 7,150,000', currency: 'SAR' }, 'LND-62': { id: 'LND-62', status: 'available', price: 'SAR 9,500,000', currency: 'SAR' } };
  for (const [bad, why] of [
    [{ 'VIL-61': { id: 'VIL-61', status: 'available', price: { amount: 7_000_000, currency: 'SAR' }, currency: 'SAR' } }, /^sync FAILED: TK page 2 \(offset 2\): row VIL-61 has a `price` that is an object/],
    [{ 'LND-62': { id: 'LND-62', status: 'available', price: true, currency: 'SAR' } }, /^sync FAILED: TK page 2 \(offset 2\): row LND-62 has a `price` that is a boolean/],
    [{ 'VIL-61': { id: 'VIL-61', status: 'available', price: { amount: 7_000_000 }, currency: 'SAR' }, 'LND-62': { id: 'LND-62', status: 'available', price: true, currency: 'SAR' } },
      /^sync FAILED: TK page 2 \(offset 2\): row VIL-61 has a `price` that is an object/],
    [{ 'LND-62': { id: 'LND-62', status: 'available', price: null, price_text: { en: 'SAR 9,500,000' }, currency: 'SAR' } }, /^sync FAILED: TK page 2 \(offset 2\): row LND-62 has a `price_text` that is an object/],
  ]) {
    const dir = tree([
      listing('BONA-T60', 'VIL-60', { type: 'villa', kind: 'house' }),
      listing('BONA-T61', 'VIL-61', { type: 'villa', kind: 'house', price: { amount: 7_150_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
      listing('BONA-T62', 'LND-62', { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
    ]);
    const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'));
    try {
      const page2 = { ...good, ...bad };
      const { status, out, stderr, asked } = await syncOverHttp(dir, [{ id: 'VIL-60', status: 'sold', price: 'SAR 2,000,000', currency: 'SAR' }, ...tkRows(1), page2['VIL-61'], page2['LND-62']], { max: 2 });
      assert.equal(status, 1, `${why}: ${stderr}${out}`);
      assert.deepEqual(asked.map((a) => a.offset), [0, 2], 'stops at the page with the row');
      assert.match(stderr, FAILED);
      assert.match(stderr, why);
      assert.doesNotMatch(out, /^sync[ :(]/m, 'no "sync:" summary, no partial apply');
      assert.ok(fs.readFileSync(path.join(dir, 'src/data/listings.json')).equals(before), 'listings.json byte for byte as committed');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

// Fix round after 44a1881 (Codex finding 1, Claude should-fix), through the real script: a later page whose JSON had
// 1e400 (or -1e400) as a plot's price, or as its price_text, exited 0 and took the plot off; 1e400 as a house's price
// exited 0 and kept its committed price. JSON.parse reads it as Infinity, a number TK never sends. Such a row stops the
// run now (owner decision 6 Dec 2026, "Stop the deploy"): exit 1, listings.json byte for byte.
test('a later page with a price or price_text that is not a finite number (1e400 in the JSON) stops the run: exit 1, listings.json byte for byte', async () => {
  const villa = { id: 'VIL-61', status: 'available', price: 'SAR 7,150,000', currency: 'SAR' };
  const plot = { id: 'LND-62', status: 'available', price: 'SAR 9,500,000', currency: 'SAR' };
  for (const [what, rows, number, why] of [
    ['a plot priced 1e400', [villa, { ...plot, price: '@N@' }], '1e400', /row LND-62 has a `price` that is a number that is not finite/],
    ['a plot priced -1e400', [villa, { ...plot, price: '@N@' }], '-1e400', /row LND-62 has a `price` that is a number that is not finite/],
    ['a plot with the price_text 1e400', [villa, { ...plot, price: null, price_text: '@N@' }], '1e400', /row LND-62 has a `price_text` that is a number that is not finite/],
    ['a house priced 1e400', [{ ...villa, price: '@N@' }, plot], '1e400', /row VIL-61 has a `price` that is a number that is not finite/],
  ]) {
    const dir = tree([
      listing('BONA-T60', 'VIL-60', { type: 'villa', kind: 'house' }),
      listing('BONA-T61', 'VIL-61', { type: 'villa', kind: 'house', price: { amount: 7_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
      listing('BONA-T62', 'LND-62', { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
    ]);
    const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'));
    try {
      const body = JSON.stringify({ data: rows, limit: 2, offset: 2, count: 2 }).replace('"@N@"', number);
      assert.ok(body.includes(`:${number},`) || body.includes(`:${number}}`), `${what}: the bare number is in the JSON`);
      const { status, out, stderr, asked } = await syncOverHttp(dir, [{ id: 'VIL-60', status: 'sold', price: 'SAR 2,000,000', currency: 'SAR' }, ...tkRows(1), villa, plot],
        { max: 2, answer: (offset) => (offset === 2 ? body : null) });
      assert.equal(status, 1, `${what}: ${stderr}${out}`);
      assert.deepEqual(asked.map((a) => a.offset), [0, 2], `${what}: stops at the page with the row`);
      assert.match(stderr, FAILED);
      assert.match(stderr, new RegExp(`^sync FAILED: TK page 2 \\(offset 2\\): ${why.source}`), what);
      assert.doesNotMatch(out, /^sync[ :(]/m, `${what}: no "sync:" summary, no partial apply`);
      assert.ok(fs.readFileSync(path.join(dir, 'src/data/listings.json')).equals(before), `${what}: listings.json byte for byte as committed`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

// Codex review of PR #108, fix round after 500a6c0 (finding 2), through the real script: a later page whose row had the
// id ["LND-62"] took the plot off and exited 0. It stops the run: exit 1, listings.json byte for byte.
test('a later page with a row whose id is an array stops the run: exit 1, listings.json byte for byte', async () => {
  const dir = tree([
    listing('BONA-T60', 'VIL-60', { type: 'villa', kind: 'house' }),
    listing('BONA-T62', 'LND-62', { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
  ]);
  const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'));
  try {
    const { status, out, stderr, asked } = await syncOverHttp(dir, [{ id: 'VIL-60', status: 'sold', price: 'SAR 2,000,000', currency: 'SAR' }, ...tkRows(1),
      { id: ['LND-62'], status: 'available', price: null, currency: 'SAR' }], { max: 2 });
    assert.equal(status, 1, stderr + out);
    assert.deepEqual(asked.map((a) => a.offset), [0, 2], 'stops at the page with the row');
    assert.match(stderr, FAILED);
    assert.match(stderr, /^sync FAILED: TK page 2 \(offset 2\): row 1 has an id that is an array \(TK sends a string or a number\)/);
    assert.doesNotMatch(out, /^sync[ :(]/m, 'no "sync:" summary, no partial apply');
    assert.ok(fs.readFileSync(path.join(dir, 'src/data/listings.json')).equals(before), 'listings.json byte for byte as committed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Fix round after 3c72509 (Codex finding 1, Claude must-fix 1), through the real script: a later page whose plot row had
// the id "   " and SAR 55,000,000 left the plot on the site at its committed price, applied the other page's update and
// exited 0. It stops the run now: exit 1, listings.json byte for byte.
test('a later page with a row whose id is blank, or has a space or an invisible character, stops the run: exit 1, listings.json byte for byte', async () => {
  for (const [id, why] of [['   ', /row 1 has no id \("\\u0020\\u0020\\u0020": no letter or digit\)/], ['\t', /row 1 has no id \("\\t": no letter or digit\)/],
    ['\u00a0', /row 1 has no id \("\\u00a0": no letter or digit\)/], ['\u200b', /row 1 has no id \("\\u200b": no letter or digit\)/],
    [' LND-62', /row 1 has the id "\\u0020LND-62", with a space or an invisible character in it/],
    ['LND-62\u200b', /row 1 has the id "LND-62\\u200b", with a space or an invisible character in it/],
    // Fix round after ac3371e (Codex finding 1, Claude must-fix 2): a combining mark or a Hangul filler after the id.
    ['LND-62\u034f', /row 1 has the id "LND-62\\u034f", with a space or an invisible character in it/],
    ['LND-62\ufe0f', /row 1 has the id "LND-62\\ufe0f", with a space or an invisible character in it/],
    ['LND-62\u0301', /row 1 has the id "LND-62\\u0301", with a space or an invisible character in it/],
    ['LND-62\u3164', /row 1 has the id "LND-62\\u3164", with a space or an invisible character in it/],
    ['LND-62\u2800', /row 1 has the id "LND-62\\u2800", with a space or an invisible character in it/],
    ['\u3164', /row 1 has no id \("\\u3164": no letter or digit\)/]]) {
    const dir = tree([
      listing('BONA-T60', 'VIL-60', { type: 'villa', kind: 'house' }),
      listing('BONA-T62', 'LND-62', { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
    ]);
    const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'));
    try {
      const { status, out, stderr, asked } = await syncOverHttp(dir, [{ id: 'VIL-60', status: 'sold', price: 'SAR 2,000,000', currency: 'SAR' }, ...tkRows(1),
        { id, status: 'available', price: 'SAR 55,000,000', currency: 'SAR' }], { max: 2 });
      assert.equal(status, 1, `${JSON.stringify(id)}: ${stderr}${out}`);
      assert.deepEqual(asked.map((a) => a.offset), [0, 2], 'stops at the page with the row');
      assert.match(stderr, FAILED);
      assert.match(stderr, new RegExp(`^sync FAILED: TK page 2 \\(offset 2\\): ${why.source}`), JSON.stringify(id));
      assert.doesNotMatch(out, /^sync[ :(]/m, 'no "sync:" summary, no partial apply');
      assert.ok(fs.readFileSync(path.join(dir, 'src/data/listings.json')).equals(before), 'listings.json byte for byte as committed');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

// Fix round after a43b7c5 (Codex finding 2, Claude must-fix 2), through the real script: a later page whose plot id had a
// byte that is not UTF-8 (0xFF, a cut 0xC3, an overlong "-") read as an id with U+FFFD in it, matched no listing, and the
// plot (SAR 55,000,000 on TK) kept its committed price: exit 0. It stops the run now (owner decision 6 Dec 2026, "Stop
// the deploy"): exit 1, listings.json byte for byte.
test('a later page whose body is not UTF-8 stops the run: exit 1, listings.json byte for byte; UTF-8 with Arabic text still syncs', async () => {
  const plot = { id: 'LND-62', status: 'available', price: 'SAR 55,000,000', currency: 'SAR' };
  const rows = [{ id: 'VIL-60', status: 'sold', price: 'SAR 2,000,000', currency: 'SAR' }, ...tkRows(1), plot];
  const fresh = () => tree([
    listing('BONA-T60', 'VIL-60', { type: 'villa', kind: 'house' }),
    listing('BONA-T62', 'LND-62', { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
  ]);
  for (const [what, bytes] of BAD_UTF8_IDS) {
    const dir = fresh();
    const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'));
    try {
      const body = spliceBytes(JSON.stringify({ data: [{ ...plot, id: '@ID@' }], limit: 2, offset: 2, count: 1 }), '@ID@', bytes);
      const { status, out, stderr, asked } = await syncOverHttp(dir, rows, { max: 2, answer: (offset) => (offset === 2 ? body : null) });
      assert.equal(status, 1, `${what}: ${stderr}${out}`);
      assert.deepEqual(asked.map((a) => a.offset), [0, 2], `${what}: stops at the page`);
      assert.match(stderr, FAILED);
      assert.match(stderr, new RegExp(`^sync FAILED: TK page 2 \\(offset 2\\): a body that is not UTF-8 \\(${body.length} bytes\\)\\.`), what);
      assert.doesNotMatch(out, /^sync[ :(]/m, `${what}: no "sync:" summary, no partial apply`);
      assert.ok(fs.readFileSync(path.join(dir, 'src/data/listings.json')).equals(before), `${what}: listings.json byte for byte as committed`);
      assert.deepEqual(fs.readdirSync(path.join(dir, 'src/data')), ['listings.json'], `${what}: no temp file left behind`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  // The same page in UTF-8 (no BOM) with Arabic text in it: read, and the plot comes off (over the cap), exit 0.
  const dir = fresh();
  try {
    const body = Buffer.from(JSON.stringify({ data: [{ ...plot, title: 'أرض سكنية في أبحر الشمالية' }], limit: 2, offset: 2, count: 1 }));
    assert.equal(body[0], 0x7b, 'no BOM: the body starts with "{"');
    const { status, out, stderr } = await syncOverHttp(dir, rows, { max: 2, answer: (offset) => (offset === 2 ? body : null) });
    assert.equal(status, 0, stderr + out);
    assert.equal(stderr, '');
    assert.match(out, /BONA-T62 REMOVED — land at\/above the SAR 50,000,000 cap/);
    assert.deepEqual(read(dir).map((l) => [l.id, l.status]), [['BONA-T60', 'sold']], 'the page-one update lands, the plot is off');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, fix round after ac562cc (finding 3), through the real script: a later page with the status
// ["sold"] and the currency ["SAR"] set the plot sold, applied its numeric price and exited 0. It stops the run now.
test('a later page whose status, currency or tour is not a string or null stops the run: exit 1, listings.json byte for byte', async () => {
  for (const [bad, why] of [
    [{ status: ['sold'], currency: ['SAR'] }, /^sync FAILED: TK page 2 \(offset 2\): row LND-62 has a `status` that is an array \(TK sends a string or null\)/],
    [{ status: 'sold', currency: ['SAR'] }, /^sync FAILED: TK page 2 \(offset 2\): row LND-62 has a `currency` that is an array/],
    [{ status: { value: 'sold' } }, /^sync FAILED: TK page 2 \(offset 2\): row LND-62 has a `status` that is an object/],
    [{ currency: { code: 'GBP' } }, /^sync FAILED: TK page 2 \(offset 2\): row LND-62 has a `currency` that is an object/],
    [{ virtual_tour_url: ['https://my.matterport.com/show/?m=abcd1234'] }, /^sync FAILED: TK page 2 \(offset 2\): row LND-62 has a `virtual_tour_url` that is an array/],
  ]) {
    const dir = tree([
      listing('BONA-T60', 'VIL-60', { type: 'villa', kind: 'house' }),
      listing('BONA-T62', 'LND-62', { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
    ]);
    const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'));
    try {
      const { status, out, stderr, asked } = await syncOverHttp(dir, [{ id: 'VIL-60', status: 'sold', price: 'SAR 2,000,000', currency: 'SAR' }, ...tkRows(1),
        { id: 'LND-62', status: 'available', price: 8_000_000, currency: 'SAR', ...bad }], { max: 2 });
      assert.equal(status, 1, `${why}: ${stderr}${out}`);
      assert.deepEqual(asked.map((a) => a.offset), [0, 2], 'stops at the page with the row');
      assert.match(stderr, FAILED);
      assert.match(stderr, why);
      assert.doesNotMatch(out, /^sync[ :(]/m, 'no "sync:" summary, no partial apply');
      assert.ok(fs.readFileSync(path.join(dir, 'src/data/listings.json')).equals(before), 'listings.json byte for byte as committed');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

// Codex review of PR #108, fix round after 90355da (finding 1): Codex's case through the real script, a page-2 row for a
// plot with its status left out or "unlisted": exit 0, the plot kept "available", and the updates from both pages were
// written. The Claude review of 90355da (non-blocking A): "constructor" and "__proto__" exited 0 and wrote the listing
// with no status, or with status {}. Each now stops the run before anything is applied.
test('a later page with a row without a status, or with one TK never sends, stops the run: exit 1, listings.json byte for byte', async () => {
  for (const [bad, why] of [
    [{}, /^sync FAILED: TK page 2 \(offset 2\): row LND-62 has no status \(TK sends available, sold or reserved on every row\)/],
    [{ status: 'unlisted' }, /^sync FAILED: TK page 2 \(offset 2\): row LND-62 has the status "unlisted" \(TK sends available, sold or reserved\)/],
    [{ status: 'constructor' }, /^sync FAILED: TK page 2 \(offset 2\): row LND-62 has the status "constructor"/],
    [{ status: '__proto__' }, /^sync FAILED: TK page 2 \(offset 2\): row LND-62 has the status "__proto__"/],
  ]) {
    const dir = tree([
      listing('BONA-T60', 'VIL-60', { type: 'villa', kind: 'house' }),
      listing('BONA-T62', 'LND-62', { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
    ]);
    const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'));
    try {
      const { status, out, stderr, asked } = await syncOverHttp(dir, [{ id: 'VIL-60', status: 'sold', price: 'SAR 2,000,000', currency: 'SAR' }, ...tkRows(1),
        { id: 'LND-62', price: 8_000_000, currency: 'SAR', ...bad }], { max: 2 });
      assert.equal(status, 1, `${why}: ${stderr}${out}`);
      assert.deepEqual(asked.map((a) => a.offset), [0, 2], 'stops at the page with the row');
      assert.match(stderr, FAILED);
      assert.match(stderr, why);
      assert.doesNotMatch(out, /^sync[ :(]/m, 'no "sync:" summary, no partial apply');
      assert.ok(fs.readFileSync(path.join(dir, 'src/data/listings.json')).equals(before), 'listings.json byte for byte as committed');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  // A source that cannot page (a data: URL) is checked the same way.
  const dir = tree([listing('BONA-T63', 'VIL-63', { type: 'villa', kind: 'house' })]);
  const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'));
  try {
    for (const status of ['constructor', '__proto__', 'unlisted']) {
      const r = syncRun(dir, dataUrl([{ id: 'VIL-63', status, price: 'SAR 1,250,000', currency: 'SAR' }]));
      assert.equal(r.status, 1, `${status}: ${r.stderr}${r.stdout}`);
      assert.match(r.stderr, new RegExp(`^sync FAILED: TK page 1 \\(offset 0\\): row VIL-63 has the status "${status}"`));
      assert.ok(fs.readFileSync(path.join(dir, 'src/data/listings.json')).equals(before), `${status}: listings.json byte for byte`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, fix round after 4b72bf5 (finding 1), through the real script: a later page answered 206 Partial
// Content with an empty envelope ended the read, so the plot at offset 2 (SAR 55m on TK, over the cap) was never read,
// and the run exited 0 with the page-1 update written; a later-page row with the currency null or left out took a plot
// priced as a bare number off the site with exit 0. Each now stops the run before anything is applied.
test('a later page answered with another status than 200, or with a row without a currency, stops the run: exit 1, listings.json byte for byte', async () => {
  const plot = { id: 'LND-62', status: 'available', price: 8_000_000, currency: 'SAR' };
  for (const [rows, opts, why] of [
    [[{ ...plot, price: 'SAR 55,000,000' }], { answer: (offset) => (offset === 2 ? { data: [], limit: 2, offset: 2, count: 0 } : null), code: (offset) => (offset === 2 ? 206 : 200) },
      /^sync FAILED: TK page 2 \(offset 2\): HTTP 206\./],
    [[plot], { code: (offset) => (offset === 2 ? 203 : 200) }, /^sync FAILED: TK page 2 \(offset 2\): HTTP 203\./],
    [[{ ...plot, currency: null }], {}, /^sync FAILED: TK page 2 \(offset 2\): row LND-62 has no currency/],
    [[(({ currency: _, ...rest }) => rest)(plot)], {}, /^sync FAILED: TK page 2 \(offset 2\): row LND-62 has no currency/],
  ]) {
    const dir = tree([
      listing('BONA-T60', 'VIL-60', { type: 'villa', kind: 'house' }),
      listing('BONA-T62', 'LND-62', { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
    ]);
    const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'));
    try {
      const { status, out, stderr, asked } = await syncOverHttp(dir, [{ id: 'VIL-60', status: 'sold', price: 'SAR 2,000,000', currency: 'SAR' }, ...tkRows(1), ...rows], { max: 2, ...opts });
      assert.equal(status, 1, `${why}: ${stderr}${out}`);
      assert.deepEqual(asked.map((a) => a.offset), [0, 2], 'stops at that page');
      assert.match(stderr, FAILED);
      assert.match(stderr, why);
      assert.doesNotMatch(out, /^sync[ :(]/m, 'no "sync:" summary, no partial apply');
      assert.ok(fs.readFileSync(path.join(dir, 'src/data/listings.json')).equals(before), 'listings.json byte for byte as committed');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

// Fix round after ac3371e (Codex finding 2, Claude must-fix 1), through the real script: page 2 answered 302 or 301 to a
// URL that answered 200 with an empty envelope at the asked offset. The read ended after page 1 ("2 API rows in 1
// page"), the page-1 update was written, the plot on page 2 (SAR 55m on TK, over the cap) kept its committed price and
// the run exited 0. It stops the run now, before anything is applied, and the redirect's target is never asked.
test('a later page answered with a redirect stops the run: exit 1, listings.json byte for byte, the redirect not followed', async () => {
  for (const code of [301, 302, 303, 307, 308]) {
    const dir = tree([
      listing('BONA-T60', 'VIL-60', { type: 'villa', kind: 'house' }),
      listing('BONA-T62', 'LND-62', { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
    ]);
    const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'));
    const moved = (url) => url.pathname === '/moved';
    let followed = 0;
    try {
      const { status, out, stderr, asked } = await syncOverHttp(dir, [{ id: 'VIL-60', status: 'sold', price: 'SAR 2,000,000', currency: 'SAR' }, ...tkRows(1),
        { id: 'LND-62', status: 'available', price: 'SAR 55,000,000', currency: 'SAR' }], {
        max: 2,
        answer: (offset, url) => (moved(url) ? (followed++, { data: [], limit: 2, offset, count: 0 }) : offset === 2 ? '' : null),
        code: (offset, url) => (!moved(url) && offset === 2 ? code : 200),
        headers: (offset, url) => (!moved(url) && offset === 2 ? { location: `/moved?limit=2&offset=${offset}` } : {}),
      });
      assert.equal(status, 1, `${code}: ${stderr}${out}`);
      assert.equal(followed, 0, `${code}: the redirect is not followed`);
      assert.deepEqual(asked.map((a) => a.offset), [0, 2], 'stops at that page');
      assert.match(stderr, FAILED);
      assert.match(stderr, new RegExp(`^sync FAILED: TK page 2 \\(offset 2\\): HTTP ${code}\\.`));
      assert.doesNotMatch(out, /^sync[ :(]/m, 'no "sync:" summary, no partial apply');
      assert.ok(fs.readFileSync(path.join(dir, 'src/data/listings.json')).equals(before), 'listings.json byte for byte as committed');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

// Claude review of 4b72bf5 (non-blocking 1): a "," or "." between the currency and a plot's figure was dropped, so
// "SAR ,500,000" and "SAR .500,000" read as SAR 500,000 and the plot stayed on the site; a separator there means digits
// are missing (SAR 1,500,000? 2,500,000?). For a plot it now makes the price unreadable, and the plot comes off.
test('a "," or "." before a plot\'s figure makes its price unreadable: the plot comes off', () => {
  for (const text of ['SAR ,500,000', 'SAR .500,000', 'SAR,500,000', 'SAR, 500,000', 'SAR .9,000,000', ',500,000', '.500000', 'Price: SAR ,500,000',
    'from SAR ,1,000,000', '£,11,000,000', '€ .500,000', 'SAR ,500,000.50', 'SAR\u00a0,500,000']) {
    assert.deepEqual(parsePrice(text, { land: true }), { unreadable: 'a "," or "." before the figure', currency: parsePrice(text).currency, currencies: parsePrice(text).currencies }, text);
    assert.equal(readTkPrice({ price: 500_000, price_text: text, currency: 'SAR' }, { land: true }).parsed.unreadable?.includes('a "," or "." before the figure'), true, `label ${text}`);
  }
  // A plot's price without one reads as before; after the figure, a "," or "." is no missing digit.
  for (const [text, amount] of [['SAR 500,000', 500_000], ['Price: SAR 2,000,000', 2_000_000], ['SAR 6,200,000 net.', 6_200_000], ['SAR 1,200,000.', 1_200_000],
    ['SAR 9,000,000, net', 9_000_000], ['9,000,000', 9_000_000]]) {
    assert.equal(parsePrice(text, { land: true })?.amount, amount, text);
  }
  const dir = tree([
    listing('BONA-T64', 'LND-64', { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
    listing('BONA-T65', 'LND-65', { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
  ]);
  try {
    const out = sync(dir, [{ id: 'LND-64', status: 'available', price: 'SAR ,500,000', currency: 'SAR' }, { id: 'LND-65', status: 'available', price: 'SAR 1,500,000', currency: 'SAR' }]);
    assert.match(out, /BONA-T64 REMOVED — land: TK's price "SAR ,500,000" cannot be read in full \(a "," or "\." before the figure\)/);
    const after = read(dir);
    assert.deepEqual(after.map((l) => l.id), ['BONA-T65']);
    assert.equal(after[0].price.amount, 1_500_000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a listing already on request stays as it is when TK still says so: no change, no rewrite', () => {
  const dir = tree([listing('BONA-T23', 'VIL-23', { type: 'villa', kind: 'house', price: { amount: null, currency: 'EUR', from: false, period: null, onRequest: true } })]);
  const before = fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8');
  try {
    const out = sync(dir, [{ id: 'VIL-23', status: 'available', price: 'Upon Request', currency: 'SAR' }]);
    assert.match(out, /1 matched, 0 change\(s\)/, out);
    assert.equal(fs.readFileSync(path.join(dir, 'src/data/listings.json'), 'utf8'), before);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a bare number from TK is a price (TK documents `price` as numeric or string), and an empty `price` falls back to `price_text`', () => {
  const dir = tree([
    listing('BONA-T24', 'VIL-24', { type: 'villa', kind: 'house' }),
    listing('BONA-T25', 'LND-25', { type: 'land', kind: 'land', price: { amount: 3_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
    listing('BONA-T26', 'APT-26', { type: 'apartment', kind: 'apartment' }),
  ]);
  try {
    const out = sync(dir, [{ id: 'VIL-24', status: 'available', price: 3_552_000, currency: 'SAR' }, { id: 'LND-25', status: 'available', price: 3_552_000, currency: 'SAR' },
      { id: 'APT-26', status: 'available', price: ' ', price_text: 'SAR 2,000,000', currency: 'SAR' }]);
    assert.doesNotMatch(out, /on request|REMOVED|sync skipped/, out);
    const after = Object.fromEntries(read(dir).map((l) => [l.id, l]));
    assert.equal(after['BONA-T24'].price.amount, 3_552_000);
    assert.equal(after['BONA-T24'].price.onRequest, false);
    assert.equal(after['BONA-T25'].price.amount, 3_552_000, 'the plot keeps its place at the new price');
    assert.equal(after['BONA-T26'].price.amount, 2_000_000, 'a blank `price` is not "no price" while `price_text` has one');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, fix round after 500a6c0 (finding 1): TK sent `price` 11000000 (a bare number, no currency),
// `price_text` "GBP 11,000,000" and its default currency SAR. The label was not read, so the plot went on the site at
// SAR 11m; GBP 11m is SAR 52.25m, over the cap. When TK sends both, the label's currency counts as the price's, and a
// plot's label must give the same figure, read for sure, or the plot comes off (the owner's land rule). A house keeps
// the figure of `price` (it has no cap), and its currency check applies as for any price.
test('when TK sends a price and a label, the label is read too: its currency counts, and a plot\'s must agree', () => {
  const plot = (id, ref) => listing(id, ref, { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } });
  const house = (id, ref) => listing(id, ref, { type: 'villa', kind: 'house' });
  const dir = tree([
    plot('BONA-T70', 'LND-70'), plot('BONA-T71', 'LND-71'), plot('BONA-T72', 'LND-72'), plot('BONA-T73', 'LND-73'),
    plot('BONA-T74', 'LND-74'), plot('BONA-T75', 'LND-75'), plot('BONA-T76', 'LND-76'),
    house('BONA-T77', 'VIL-77'), house('BONA-T78', 'VIL-78'), house('BONA-T79', 'VIL-79'),
  ]);
  try {
    const out = sync(dir, [
      { id: 'LND-70', status: 'available', price: 11_000_000, price_text: 'GBP 11,000,000', currency: 'SAR' },
      { id: 'LND-71', status: 'available', price: '11,000,000', price_text: 'GBP 11,000,000', currency: 'SAR' },
      { id: 'LND-72', status: 'available', price: 3_000_000, price_text: 'SAR 3,000,000', currency: 'SAR' },
      { id: 'LND-73', status: 'available', price: 3_000_000, price_text: 'SAR 30,000,000', currency: 'SAR' },
      { id: 'LND-74', status: 'available', price: 'SAR 3,000,000', price_text: 'GBP 3,000,000', currency: 'SAR' },
      { id: 'LND-75', status: 'available', price: 3_000_000, price_text: 'SAR 3,000 per sqm', currency: 'SAR' },
      { id: 'LND-76', status: 'available', price: 3_000_000, price_text: 'Price on request', currency: 'SAR' },
      { id: 'VIL-77', status: 'available', price: 1_250_000, price_text: 'USD 1,250,000', currency: 'SAR' },
      { id: 'VIL-78', status: 'available', price: 1_250_000, price_text: 'SAR 1,250,000 (Starting per unit)', currency: 'SAR' },
      { id: 'VIL-79', status: 'available', price: 1_250_000, price_text: 'SAR 9,999,999', currency: 'SAR' },
    ]);
    assert.match(out, /BONA-T70 currency mismatch \(API GBP vs local SAR\) — price left unchanged/);
    assert.match(out, /BONA-T70 REMOVED — land: TK asks GBP 11,000,000 \(52,250,000 SAR eq\.\), at\/above the SAR 50,000,000 cap/);
    assert.match(out, /BONA-T71 REMOVED — land: TK asks GBP 11,000,000 \(52,250,000 SAR eq\.\)/, 'a price string in no currency too');
    assert.match(out, /BONA-T73 price "3000000" \(label "SAR 30,000,000"\) cannot be read in full \(TK's label "SAR 30,000,000" gives another figure: 30,000,000\)/);
    assert.match(out, /BONA-T73 REMOVED — land: TK's price "3000000" \(label "SAR 30,000,000"\) cannot be read in full/);
    assert.match(out, /BONA-T74 REMOVED — land: TK names more than one currency \(SAR, GBP\) in "SAR 3,000,000" \(label "GBP 3,000,000"\)/);
    assert.match(out, /BONA-T75 REMOVED — land: TK's price "3000000" \(label "SAR 3,000 per sqm"\) cannot be read in full \(TK's label "SAR 3,000 per sqm" cannot be read in full: a word it does not read/);
    assert.match(out, /BONA-T76 REMOVED — land: TK's price "3000000" \(label "Price on request"\) cannot be read in full \(TK's label "Price on request" gives no price\)/);
    assert.match(out, /BONA-T77 currency mismatch \(API USD vs local SAR\) — price left unchanged/);
    assert.doesNotMatch(out, /BONA-T7[2789] REMOVED/, out);
    const after = Object.fromEntries(read(dir).map((l) => [l.id, l]));
    assert.deepEqual(Object.keys(after), ['BONA-T72', 'BONA-T77', 'BONA-T78', 'BONA-T79']);
    assert.equal(after['BONA-T72'].price.amount, 3_000_000, 'a label that agrees: the plot stays at the new price');
    assert.equal(after['BONA-T77'].price.amount, 1_000_000, 'a house priced in another currency keeps its price');
    assert.equal(after['BONA-T78'].price.amount, 1_250_000, 'TK\'s words around a house price do not stop its update');
    assert.equal(after['BONA-T79'].price.amount, 1_250_000, 'a house keeps the figure of `price`');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, fix round after ac562cc (finding 1): `price` 11000000, the label "SAR 11,000,000" and TK's
// `currency` field GBP put a plot on the site at SAR 11m: the label's currency came before the field. GBP 11m is SAR
// 52.25m, over the cap. TK's field is SAR on every row today (its default: tk src/public-properties.js), and a price or
// label that names another currency still overrides that default (Codex round 4). But a field other than SAR that
// disagrees with the currency the price or its label names is a conflict the sync cannot settle: a plot's price is
// unreadable (the plot comes off), and a house takes the field (its currency check then applies, as for any price).
test('readTkPrice: a currency field other than TK\'s default SAR that disagrees with the price\'s currency: a plot cannot be read, a house takes the field', () => {
  for (const row of [
    { price: 11_000_000, price_text: 'SAR 11,000,000', currency: 'GBP' },
    { price: '11,000,000', price_text: 'SAR 11,000,000', currency: 'GBP' },
    { price: 'SAR 11,000,000', currency: 'GBP' },
    { price: null, price_text: 'SAR 11,000,000', currency: 'GBP' },
    { price: 'EUR 11,000,000', currency: 'gbp' },
    { price: 11_000_000, price_text: '£11,000,000', currency: 'USD' },
    { price: 'SAR 11,000,000', price_text: 'GBP 11,000,000', currency: 'GBP' },
  ]) {
    const named = currenciesOf(row);
    const field = row.currency.toUpperCase();
    const plot = readTkPrice(row, { land: true }).parsed;
    assert.equal(plot?.unreadable, `TK's currency field ${field} disagrees with the currency its price names (${named})`, JSON.stringify(row));
    assert.equal('amount' in plot, false, `${JSON.stringify(row)}: no amount to misuse`);
    const house = readTkPrice(row).parsed;
    assert.equal(house.amount, 11_000_000, JSON.stringify(row));
    assert.equal(house.currency, field, `${JSON.stringify(row)}: a house takes the field`);
  }
  // No conflict: the field and the price agree, the field is TK's default SAR (a currency the price names overrides it),
  // or only one of them names a currency.
  for (const [row, currency] of [
    [{ price: 11_000_000, price_text: 'GBP 11,000,000', currency: 'GBP' }, 'GBP'],
    [{ price: 'GBP 11,000,000', currency: 'GBP' }, 'GBP'],
    [{ price: 11_000_000, currency: 'GBP' }, 'GBP'],
    [{ price: 11_000_000, price_text: '11,000,000', currency: 'GBP' }, 'GBP'],
    [{ price: 'GBP 11,000,000', currency: 'SAR' }, 'GBP'],
    [{ price: 11_000_000, price_text: 'GBP 11,000,000', currency: 'SAR' }, 'GBP'],
    [{ price: 11_000_000, price_text: 'SAR 11,000,000', currency: 'SAR' }, 'SAR'],
    [{ price: 'SAR 11,000,000', currency: 'sar' }, 'SAR'],
    [{ price: 11_000_000, currency: 'SAR' }, 'SAR'],
    [{ price: 11_000_000 }, null],
  ]) {
    for (const land of [true, false]) {
      const p = readTkPrice(row, { land }).parsed;
      assert.equal(p.unreadable, undefined, `${JSON.stringify(row)} (land: ${land})`);
      assert.deepEqual([p.amount, p.currency], [11_000_000, currency], `${JSON.stringify(row)} (land: ${land})`);
    }
  }
});
/** The currencies a test row's price and label name, as the unreadable message lists them. */
function currenciesOf(row) {
  const out = [];
  for (const v of [row.price, row.price_text]) {
    const p = typeof v === 'string' ? parsePrice(v) : null;
    for (const c of p?.currencies ?? []) if (!out.includes(c)) out.push(c);
  }
  return out.join(', ');
}

// Codex review of PR #108, fix round after ac562cc (finding 2): the label "(SAR 11,000,000)", an accounting negative,
// read as 11,000,000 and so confirmed the numeric price 11000000. For a plot a bracket now makes the price, or its label,
// unreadable (the owner's land rule: a plot stays on only when its price is read for sure). A house reads as before.
// Claude review of ac562cc (non-blocking 1): no test pinned that a plot's label is read strictly when `price` is null or
// blank and only `price_text` is sent; a plot reading it like a house's passed every test.
test('a plot\'s price or label in brackets cannot be read; a label sent alone is read as strictly as a price', () => {
  for (const text of ['(SAR 11,000,000)', 'SAR (11,000,000)', '(11,000,000)', '( SAR 11,000,000 )', 'SAR 11,000,000)', '(SAR 11,000,000',
    'SAR 1,000,000 (Starting)', '(SAR) 11,000,000', '(£11,000,000)']) {
    const p = parsePrice(text, { land: true });
    assert.match(p?.unreadable ?? '', /^a sign it does not read \([()]( [()])?\)$/, text);
    assert.equal('amount' in p, false, `${text}: no amount to misuse`);
    assert.equal(typeof parsePrice(text)?.amount, 'number', `${text}: a house reads it as before`);
  }
  const label = readTkPrice({ price: 11_000_000, price_text: '(SAR 11,000,000)', currency: 'SAR' }, { land: true }).parsed;
  assert.equal(label.unreadable, 'TK\'s label "(SAR 11,000,000)" cannot be read in full: a sign it does not read (( ))');
  assert.equal('amount' in label, false);
  assert.equal(readTkPrice({ price: 11_000_000, price_text: '(SAR 11,000,000)', currency: 'SAR' }).parsed.amount, 11_000_000, 'a house keeps the figure of `price`');
  // `price` null or blank: the label alone is the price, and a plot reads it with the plot's rules.
  for (const price of [null, '', '   ']) {
    for (const [text, why] of [
      ['SAR 4,500 per sqm', /^a word it does not read \(per, sqm\)$/], ['kwd 5,000,000', /^a word it does not read \(kwd\)$/],
      ['40,000,000 dollars', /^a word it does not read \(dollars\)$/], ['SR 4,000,000', /^a word it does not read \(SR\)$/],
      ['ＳＡＲ 4,000,000', /^a word it does not read \(ＳＡＲ\)$/], ['SAR 4,000,000‏', /^a sign it does not read \(U\+200F\)$/],
      ['(SAR 4,000,000)', /^a sign it does not read \(\( \)\)$/], ['SAR 4,000,000+', /^a sign it does not read \(\+\)$/],
    ]) {
      const row = { price, price_text: text, currency: 'SAR' };
      const plot = readTkPrice(row, { land: true }).parsed;
      assert.match(plot?.unreadable ?? '', why, `${JSON.stringify(row)} (a plot)`);
      assert.equal('amount' in plot, false, `${JSON.stringify(row)}: no amount to misuse`);
      assert.equal(typeof readTkPrice(row).parsed?.amount, 'number', `${JSON.stringify(row)}: a house reads it`);
    }
    assert.deepEqual(readTkPrice({ price, price_text: 'SAR 4,000,000', currency: 'SAR' }, { land: true }).parsed, { amount: 4_000_000, currency: 'SAR', currencies: ['SAR'] });
  }
});

test('through the real script: a currency field that disagrees, a bracketed label or a label sent alone that a plot cannot read take the plot off', () => {
  const plot = (id, ref) => listing(id, ref, { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } });
  const house = (id, ref) => listing(id, ref, { type: 'villa', kind: 'house' });
  const dir = tree([
    plot('BONA-T90', 'LND-90'), plot('BONA-T91', 'LND-91'), plot('BONA-T92', 'LND-92'), plot('BONA-T93', 'LND-93'), plot('BONA-T94', 'LND-94'),
    plot('BONA-T95', 'LND-95'), plot('BONA-T96', 'LND-96'), house('BONA-T97', 'VIL-97'), house('BONA-T98', 'VIL-98'), house('BONA-T99', 'VIL-99'),
  ]);
  try {
    const out = sync(dir, [
      { id: 'LND-90', status: 'available', price: 11_000_000, price_text: 'SAR 11,000,000', currency: 'GBP' },
      { id: 'LND-91', status: 'available', price: 'SAR 11,000,000', currency: 'GBP' },
      { id: 'LND-92', status: 'available', price: 11_000_000, price_text: '(SAR 11,000,000)', currency: 'SAR' },
      { id: 'LND-93', status: 'available', price: null, price_text: 'kwd 5,000,000', currency: 'SAR' },
      { id: 'LND-94', status: 'available', price: '', price_text: 'SAR 4,500 per sqm', currency: 'SAR' },
      { id: 'LND-95', status: 'available', price: 4_000_000, price_text: 'SAR 4,000,000', currency: 'SAR' },
      { id: 'LND-96', status: 'available', price: null, price_text: 'SAR 4,000,000', currency: 'SAR' },
      { id: 'VIL-97', status: 'available', price: 1_250_000, price_text: 'SAR 1,250,000', currency: 'GBP' },
      { id: 'VIL-98', status: 'available', price: 'SAR 1,250,000', currency: 'GBP' },
      { id: 'VIL-99', status: 'available', price: 1_250_000, price_text: '(SAR 1,250,000)', currency: 'SAR' },
    ]);
    assert.match(out, /BONA-T90 REMOVED — land: TK's price "11000000" \(label "SAR 11,000,000"\) cannot be read in full \(TK's currency field GBP disagrees with the currency its price names \(SAR\)\), so the cap cannot be checked/);
    assert.match(out, /BONA-T91 REMOVED — land: TK's price "SAR 11,000,000" cannot be read in full \(TK's currency field GBP disagrees/);
    assert.match(out, /BONA-T92 REMOVED — land: TK's price "11000000" \(label "\(SAR 11,000,000\)"\) cannot be read in full \(TK's label "\(SAR 11,000,000\)" cannot be read in full: a sign it does not read \(\( \)\)\)/);
    assert.match(out, /BONA-T93 REMOVED — land: TK's price "kwd 5,000,000" cannot be read in full \(a word it does not read \(kwd\)\)/);
    assert.match(out, /BONA-T94 REMOVED — land: TK's price "SAR 4,500 per sqm" cannot be read in full \(a word it does not read \(per, sqm\)\)/);
    assert.match(out, /BONA-T97 currency mismatch \(API GBP vs local SAR\) — price left unchanged/);
    assert.match(out, /BONA-T98 currency mismatch \(API GBP vs local SAR\) — price left unchanged/);
    const after = Object.fromEntries(read(dir).map((l) => [l.id, l]));
    assert.deepEqual(Object.keys(after), ['BONA-T95', 'BONA-T96', 'BONA-T97', 'BONA-T98', 'BONA-T99']);
    assert.equal(after['BONA-T95'].price.amount, 4_000_000, 'a label that agrees, in TK\'s currency: the plot stays at the new price');
    assert.equal(after['BONA-T96'].price.amount, 4_000_000, 'a label sent alone that a plot reads for sure: the plot stays at it');
    assert.equal(after['BONA-T97'].price.amount, 1_000_000, 'a house takes the field GBP: currency mismatch, price left unchanged');
    assert.equal(after['BONA-T98'].price.amount, 1_000_000);
    assert.equal(after['BONA-T99'].price.amount, 1_250_000, 'a house reads a bracketed label as before');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Claude review of 90355da (test gaps): these three mutations passed every test. A square, curly or angle bracket
// allowed in a plot's price (LAND_SIGNS), the currency field read without trimming it, and the land cap in
// landCurrencyHold moved from "at or above" to "above".
test('a plot\'s price in any bracket cannot be read, the currency field is trimmed, and landCurrencyHold holds a plot at the cap itself', () => {
  for (const text of ['[SAR 11,000,000]', 'SAR [11,000,000]', 'SAR 11,000,000]', '{SAR 11,000,000}', '<SAR 11,000,000>', '⟨SAR 11,000,000⟩',
    '［SAR 11,000,000］', '﴾SAR 11,000,000﴿', '「SAR 11,000,000」', '【SAR 11,000,000】']) {
    const p = parsePrice(text, { land: true });
    assert.match(p?.unreadable ?? '', /^a sign it does not read \(\S( \S)?\)$/u, text);
    assert.equal('amount' in p, false, `${text}: no amount to misuse`);
    assert.equal(parsePrice(text)?.amount, 11_000_000, `${text}: a house reads it as before`);
  }
  assert.equal(parsePrice('[SAR 11,000,000]', { land: true }).unreadable, 'a sign it does not read ([ ])');
  // TK's `currency` field, trimmed and in capitals: " SAR " is TK's SAR (the plot keeps its place at TK's figure).
  for (const [currency, code] of [[' SAR ', 'SAR'], ['sar\t', 'SAR'], [' gbp ', 'GBP'], ['\nEUR', 'EUR']]) {
    for (const land of [true, false]) {
      const p = readTkPrice({ price: 3_000_000, price_text: null, currency }, { land }).parsed;
      assert.deepEqual([p.amount, p.currency], [3_000_000, code], `${JSON.stringify(currency)} (land: ${land})`);
    }
  }
  // The cap is "at or above": a plot TK prices at exactly SAR 50,000,000 eq. in another currency than the listing's is off.
  assert.equal(landCurrencyHold(LAND_PRICE_CAP, 'SAR'), 'land: TK asks SAR 50,000,000 (50,000,000 SAR eq.), at/above the SAR 50,000,000 cap');
  assert.equal(landCurrencyHold(LAND_PRICE_CAP - 1, 'SAR'), null);
  assert.match(landCurrencyHold(4_166_667, 'SAR', 'month') ?? '', /^land: TK asks SAR 4,166,667 \(50,000,004 SAR eq\.\), at\/above/, 'a monthly rent counts for 12 months');
  assert.equal(landCurrencyHold(4_166_666, 'SAR', 'month'), null);
  const usdPlot = (id, ref) => listing(id, ref, { type: 'land', kind: 'land', price: { amount: 2_000_000, currency: 'USD', from: false, period: null, onRequest: false } });
  const dir = tree([usdPlot('BONA-T70', 'LND-70'), usdPlot('BONA-T71', 'LND-71'), usdPlot('BONA-T72', 'LND-72')]);
  try {
    const out = sync(dir, [
      { id: 'LND-70', status: 'available', price: 'SAR 50,000,000', currency: 'SAR' },
      { id: 'LND-71', status: 'available', price: 'SAR 49,999,999', currency: 'SAR' },
      { id: 'LND-72', status: 'available', price: 2_100_000, currency: ' USD ' },
    ]);
    assert.match(out, /BONA-T70 REMOVED — land: TK asks SAR 50,000,000 \(50,000,000 SAR eq\.\), at\/above the SAR 50,000,000 cap/);
    const after = Object.fromEntries(read(dir).map((l) => [l.id, l]));
    assert.deepEqual(Object.keys(after), ['BONA-T71', 'BONA-T72'], 'the plot at the cap itself is off; the one under it stays');
    assert.equal(after['BONA-T71'].price.amount, 2_000_000, 'a currency change is not applied, as before');
    assert.equal(after['BONA-T72'].price.amount, 2_100_000, 'the field " USD " is the listing\'s USD: the price is applied');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Claude review of 90355da (non-blocking D): OTHER_DIGIT saw only decimal digits (\p{Nd}), so superscript, circled or
// other number signs (\p{No}, \p{Nl}: "SAR ¹,⁵⁰⁰,⁰⁰⁰") left no figure, the price read as "no price", and a house went on
// request. Any number sign other than 0-9 now makes the price unreadable: a house keeps its price, a plot comes off.
test('superscript, circled or other number signs than 0-9 make a price unreadable: a house keeps its price, a plot comes off', () => {
  for (const text of ['SAR ¹,⁵⁰⁰,⁰⁰⁰', 'SAR ①,⑤⓪⓪,⓪⓪⓪', '¹¹,⁰⁰⁰,⁰⁰⁰', 'SAR 1,500,000²', 'SAR 450,000 per m²', 'SAR Ⅻ', 'SAR 5,000,000 ½', '₁,₅₀₀,₀₀₀']) {
    for (const land of [true, false]) {
      const p = parsePrice(text, { land });
      assert.equal(p?.unreadable, 'digits other than 0-9', `${text} (land: ${land})`);
      assert.equal('amount' in p, false, `${text}: no amount to misuse`);
    }
  }
  const dir = tree([
    listing('BONA-T73', 'VIL-73', { type: 'villa', kind: 'house', price: { amount: 7_150_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
    listing('BONA-T74', 'LND-74', { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } }),
  ]);
  try {
    const out = sync(dir, [
      { id: 'VIL-73', status: 'available', price: 'SAR ¹,⁵⁰⁰,⁰⁰⁰', currency: 'SAR' },
      { id: 'LND-74', status: 'available', price: 'SAR ①⓪,⓪⓪⓪,⓪⓪⓪', currency: 'SAR' },
    ]);
    assert.match(out, /sync: BONA-T73 price "SAR ¹,⁵⁰⁰,⁰⁰⁰" cannot be read in full \(digits other than 0-9\) — price left unchanged/);
    assert.match(out, /BONA-T74 REMOVED — land: TK's price "SAR ①⓪,⓪⓪⓪,⓪⓪⓪" cannot be read in full \(digits other than 0-9\)/);
    assert.doesNotMatch(out, /on request/, 'no price is cleared');
    const after = read(dir);
    assert.deepEqual(after.map((l) => l.id), ['BONA-T73']);
    assert.deepEqual(after[0].price, { amount: 7_150_000, currency: 'SAR', from: false, period: null, onRequest: false }, 'the house keeps its price');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, round 3: TK moving a plot's price to another currency left the old SAR figure in place
// ("currency mismatch: price left unchanged", the same rule as on main), so a plot TK now asks EUR 13,000,000 for
// (about SAR 52.6m, over the land cap) stayed on the site at its old SAR 9m. The price is still left unchanged, but a
// plot is now checked against the cap at TK's figure too: at or above it, or in a currency the cap cannot compare
// (sarAmount knows no rate, or TK named none), the plot comes off. Houses have no cap (WITHHELD_LISTINGS names them).
// (TK names a currency on every row: a row without one stops the run, pageRows; landCurrencyHold still holds a plot off
// for a figure in no named currency, checked below.)
test('a plot whose TK price comes in another currency is checked against the land cap at TK\'s figure', () => {
  const plot = (id, ref) => listing(id, ref, { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } });
  const dir = tree([
    plot('BONA-T27', 'LND-27'),
    plot('BONA-T28', 'LND-28'),
    plot('BONA-T29', 'LND-29'),
    listing('BONA-T31', 'VIL-31', { type: 'villa', kind: 'house' }),
  ]);
  try {
    const out = sync(dir, [
      { id: 'LND-27', status: 'available', price: 'EUR 13,000,000', currency: 'SAR' },
      { id: 'LND-28', status: 'available', price: 'EUR 2,000,000', currency: 'SAR' },
      { id: 'LND-29', status: 'available', price: 'KWD 1,000,000', currency: 'KWD' },
      { id: 'VIL-31', status: 'available', price: 'EUR 20,000,000', currency: 'SAR' },
    ]);
    assert.doesNotMatch(out, /sync skipped/, out);
    assert.match(out, /BONA-T27 currency mismatch \(API EUR vs local SAR\) — price left unchanged/);
    assert.match(out, /BONA-T27 REMOVED — land: TK asks EUR 13,000,000 \(52,650,000 SAR eq\.\), at\/above the SAR 50,000,000 cap/);
    assert.match(out, /BONA-T29 REMOVED — land: TK asks KWD 1,000,000 \(no SAR rate for it\)/);
    assert.equal(landCurrencyHold(3_000_000, null), 'land: TK asks 3,000,000 in no named currency');
    assert.doesNotMatch(out, /BONA-T28 REMOVED|BONA-T31 REMOVED/, out);
    const after = Object.fromEntries(read(dir).map((l) => [l.id, l]));
    assert.deepEqual(Object.keys(after), ['BONA-T28', 'BONA-T31'], 'the plots TK prices over the cap, or in a currency the cap cannot compare, are off');
    assert.equal(after['BONA-T28'].price.amount, 9_000_000, 'a plot under the cap at TK\'s figure keeps its place, price left unchanged as before');
    assert.equal(after['BONA-T28'].price.currency, 'SAR');
    assert.equal(after['BONA-T31'].price.amount, 1_000_000, 'a house: price left unchanged, as before');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, round 4: the parser knew SAR, AED, EUR, USD and OMR but not GBP, so "GBP 11,000,000" fell back
// to TK's `currency` field, which TK always sends as SAR (its table has no currency column: public-properties.js
// defaults it). A plot TK asks GBP 11m for (SAR 52.25m at SAR_RATE) went on the site at SAR 11m. The parser now reads
// every currency SAR_RATE has a rate for, from SAR_RATE itself (in any case, glued to the figure or not, before or after
// it), and €, £ and $; any other ISO 4217 code in capitals is still read as a currency (the cap has no rate for it, so a
// plot comes off). The cap then runs on the SAR value: landCurrencyHold when the currency differs from the listing's,
// isLandPublic when it is the same.
test('the price parser reads every currency SAR_RATE has a rate for, as code or symbol, and no other word', () => {
  assert.ok(Object.keys(SAR_RATE).includes('GBP'));
  for (const code of Object.keys(SAR_RATE)) {
    for (const text of [`${code} 11,000,000`, `${code.toLowerCase()} 11,000,000`, `${code}11,000,000`, `11,000,000 ${code}`, `Starting from ${code} 11,000,000 (net)`]) {
      assert.deepEqual(parsePrice(text), { amount: 11_000_000, currency: code, currencies: [code] }, text);
    }
  }
  for (const [text, code] of [['£11,000,000', 'GBP'], ['€ 13,000,000', 'EUR'], ['US$ 2,000,000', 'USD'], ['KWD 1,000,000', 'KWD'], ['1,000,000 QAR', 'QAR']]) {
    assert.deepEqual(parsePrice(text), { amount: Number(text.replace(/[^\d]/g, '')), currency: code, currencies: [code] }, text);
  }
  // Every price string on TK's live list (5 Dec 2026, 69 rows) reads as before: SAR, EUR, AED or none.
  for (const [text, amount, currency] of [
    ['SAR 550,000 (Starting)', 550_000, 'SAR'], ['From SAR 7,000,000', 7_000_000, 'SAR'], ['SAR 90,000/year', 90_000, 'SAR'],
    ['SAR 6,200,000 net', 6_200_000, 'SAR'], ['SAR 1,100,000 (Starting per unit)', 1_100_000, 'SAR'], ['starting from 1,600,000', 1_600_000, null],
    ['SAR 14,300,000 (Starting - Rayana)', 14_300_000, 'SAR'], ['AED 6,800,000 (Starting)', 6_800_000, 'AED'], ['EUR 38,000,000', 38_000_000, 'EUR'],
    ['3552000', 3_552_000, null], ['3,816,000', 3_816_000, null],
  ]) {
    assert.deepEqual(parsePrice(text), { amount, currency, currencies: currency ? [currency] : [] }, text);
  }
  for (const text of ['Upon Request', 'Price on request', '', 'Call the office']) assert.equal(parsePrice(text), null, text);
  assert.deepEqual(parsePrice('EUR 2,000,000 (SAR 8,100,000)'), { unreadable: 'more than one figure', currency: 'EUR', currencies: ['EUR', 'SAR'] },
    'two figures: the parser cannot tell which one is the price (round 5)');
  assert.deepEqual(parsePrice(3_552_000), { amount: 3_552_000, currency: null, currencies: [] });
});

// Codex review of PR #108, round 5 (and the Claude review of 356ca67): the parser took the first run of digits, so
// "GBP 11 000 000" read as GBP 11, "SAR 55m" as SAR 55, "EUR 13.000.000" as EUR 13, "55٬000٬000" as 55, and
// "SAR -100,000" as SAR 100,000. A plot over the cap written in one of these shapes went on the site at the small figure
// (the owner's land rule, 2026-09-06: at or above SAR 50m, or without a price that can be read, it is off the site).
// The parser now reads one whole figure (digits, commas in groups of three, a decimal part) or says it cannot:
// { unreadable: why }. Such a plot comes off the site; a house keeps its price, as for a currency change.
test('the price parser reads one whole figure, or says why it cannot', () => {
  for (const [text, why] of [
    ['GBP 11 000 000', 'more than one figure'], ['SAR 55 000 000', 'more than one figure'], ['EUR 13.000.000', 'more than one figure'],
    ['55٬000٬000', 'more than one figure'], ['SAR 1,000,000 - 1,500,000', 'more than one figure'], ['11,00,000', 'more than one figure'],
    ['1,2,3', 'more than one figure'], ['SAR 5,000,000 (2025)', 'more than one figure'],
    ['SAR 55m', 'a scale word after the figure'], ['SAR 55 M', 'a scale word after the figure'], ['SAR 7.5 million', 'a scale word after the figure'],
    ['55 Million SAR', 'a scale word after the figure'], ['SAR 750k', 'a scale word after the figure'], ['SAR 1.2bn', 'a scale word after the figure'],
    ['SAR 55 mn.', 'a scale word after the figure'], ['55 مليون ريال', 'a scale word after the figure'], ['500 ألف', 'a scale word after the figure'],
    ['SAR -100,000', 'a minus sign before the figure'], ['SAR −100,000', 'a minus sign before the figure'],
    // Codex review of PR #108, round 6: a space after the minus sign hid it.
    ['SAR - 100,000', 'a minus sign before the figure'], ['SAR –  100,000', 'a minus sign before the figure'], ['- 100,000', 'a minus sign before the figure'],
    ['٥٥٬٠٠٠٬٠٠٠ ريال', 'Arabic-Indic digits'], ['SAR ٥٥ مليون', 'Arabic-Indic digits'],
    ['SAR 55', 'a figure under 1,000'], ['EUR 13.000', 'a figure under 1,000'], ['SAR 7.5', 'a figure under 1,000'], [55, 'a figure under 1,000'],
    // Claude review of f99b9b2 (non-blocking 1): three digits after the point may be a thousands group ("60,000.000" for
    // 60 million), so the figure cannot be read for sure. Two (fils) or four are no such group.
    ['SAR 60,000.000', 'three digits after the decimal point'], ['SAR 60000.000', 'three digits after the decimal point'],
    ['60,000.000', 'three digits after the decimal point'], ['GBP 2,000,000.000', 'three digits after the decimal point'],
    ['SAR 9,500,000.500 (Starting)', 'three digits after the decimal point'],
    // Codex review of PR #108, fix round after f99b9b2 (finding 2): a negative number was "no price", so a house went
    // "on request" on it while the text "SAR -100,000" kept its price. Both are unreadable now.
    [-100_000, 'a negative number'], [-7_150_000, 'a negative number'], [-1, 'a negative number'], [-0.5, 'a negative number'],
    [Number.NaN, 'a number that is not finite'], [Number.POSITIVE_INFINITY, 'a number that is not finite'], [Number.NEGATIVE_INFINITY, 'a number that is not finite'],
  ]) {
    const p = parsePrice(text);
    assert.equal(p?.unreadable, why, JSON.stringify(text));
    assert.equal('amount' in p, false, `${JSON.stringify(text)}: no amount to misuse`);
  }
  assert.deepEqual(parsePrice('GBP 11 000 000'), { unreadable: 'more than one figure', currency: 'GBP', currencies: ['GBP'] });
  // A currency code is no scale word, glued to the figure or not; a period or a note after the figure is fine.
  for (const [text, amount, currency] of [
    ['11,000,000 GBP', 11_000_000, 'GBP'], ['1,000,000 BHD', 1_000_000, 'BHD'], ['1,000,000 MAD', 1_000_000, 'MAD'], ['1,000,000 KWD', 1_000_000, 'KWD'],
    ['SAR 90,000/year', 90_000, 'SAR'], ['SAR 14,300,000 (Starting - Rayana)', 14_300_000, 'SAR'], ['Villa - SAR 2,000,000', 2_000_000, 'SAR'],
    ['SAR 1,450,000.50', 1_450_000.5, 'SAR'], ['SAR 1,000', 1_000, 'SAR'], ['SAR 1,450,000.5', 1_450_000.5, 'SAR'], ['SAR 1,450,000.0000', 1_450_000, 'SAR'],
  ]) {
    assert.deepEqual(parsePrice(text), { amount, currency, currencies: [currency] }, text);
  }
  for (const text of ['SAR 0', '0', 0, -0]) assert.equal(parsePrice(text), null, `${JSON.stringify(text)}: no price, as before`);
  for (const land of [true, false]) {
    assert.deepEqual(parsePrice(-100_000, { land }), { unreadable: 'a negative number', currency: null, currencies: [] }, `land: ${land}`);
    assert.deepEqual(parsePrice('SAR 60,000.000', { land }), { unreadable: 'three digits after the decimal point', currency: 'SAR', currencies: ['SAR'] }, `land: ${land}`);
  }
});

test('a plot whose TK price cannot be read in full comes off the site; a house keeps its price', () => {
  const plot = (id, ref) => listing(id, ref, { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } });
  const shapes = ['GBP 11 000 000', 'SAR -100,000', 'SAR 55m', 'SAR 55 000 000', 'EUR 13.000.000', '55٬000٬000', '٥٥٬٠٠٠٬٠٠٠', 'SAR 55', 55];
  const dir = tree([
    ...shapes.map((_, i) => plot(`BONA-T5${i}`, `LND-5${i}`)),
    plot('BONA-T60', 'LND-60'),
    listing('BONA-T61', 'VIL-61', { type: 'villa', kind: 'house' }),
  ]);
  try {
    const out = sync(dir, [
      ...shapes.map((price, i) => ({ id: `LND-5${i}`, status: 'available', price, currency: 'SAR' })),
      { id: 'LND-60', status: 'available', price: 'SAR 9,500,000', currency: 'SAR' },
      { id: 'VIL-61', status: 'reserved', price: 'SAR 7.5M', currency: 'SAR' },
    ]);
    shapes.forEach((price, i) => {
      assert.match(out, new RegExp(`BONA-T5${i} REMOVED — land: TK's price ${JSON.stringify(String(price)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} cannot be read in full \\(`), String(price));
    });
    assert.match(out, /BONA-T50 REMOVED — land: TK's price "GBP 11 000 000" cannot be read in full \(more than one figure\), so the cap cannot be checked/);
    assert.match(out, /sync: BONA-T61 price "SAR 7\.5M" cannot be read in full \(a scale word after the figure\) — price left unchanged/);
    const after = Object.fromEntries(read(dir).map((l) => [l.id, l]));
    assert.deepEqual(Object.keys(after), ['BONA-T60', 'BONA-T61'], 'every plot whose price cannot be read is off the site');
    assert.equal(after['BONA-T60'].price.amount, 9_500_000);
    assert.equal(after['BONA-T61'].price.amount, 1_000_000, 'a house keeps its price');
    assert.equal(after['BONA-T61'].status, 'reserved', 'and its status still comes from TK');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a plot TK prices in GBP, or in any currency SAR_RATE knows, is checked against the land cap at its SAR value', () => {
  const plot = (id, ref, price = { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false }) =>
    listing(id, ref, { type: 'land', kind: 'land', price });
  const dir = tree([
    plot('BONA-T32', 'LND-32'),
    plot('BONA-T33', 'LND-33'),
    plot('BONA-T34', 'LND-34'),
    plot('BONA-T35', 'LND-35', { amount: 2_000_000, currency: 'GBP', from: false, period: null, onRequest: false }),
    plot('BONA-T36', 'LND-36'),
    plot('BONA-T37', 'LND-37'),
    plot('BONA-T39', 'LND-39'),
    listing('BONA-T38', 'VIL-38', { type: 'villa', kind: 'house' }),
  ]);
  try {
    const out = sync(dir, [
      { id: 'LND-32', status: 'available', price: 'GBP 11,000,000', currency: 'SAR' },
      { id: 'LND-33', status: 'available', price: 'GBP 2,000,000', currency: 'SAR' },
      { id: 'LND-34', status: 'available', price: '£11,000,000', currency: 'SAR' },
      { id: 'LND-35', status: 'available', price: 'GBP 11,000,000', currency: 'SAR' },
      { id: 'LND-36', status: 'available', price: 'gbp11,000,000', currency: 'SAR' },
      { id: 'LND-37', status: 'available', price: 'EUR 2,000,000 (SAR 8,100,000)', currency: 'SAR' },
      { id: 'LND-39', status: 'available', price: 'SAR 9,500,000', currency: 'SAR' },
      { id: 'VIL-38', status: 'available', price: 'GBP 11,000,000', currency: 'SAR' },
    ]);
    assert.doesNotMatch(out, /sync skipped/, out);
    assert.match(out, /BONA-T32 currency mismatch \(API GBP vs local SAR\) — price left unchanged/);
    assert.match(out, /BONA-T32 REMOVED — land: TK asks GBP 11,000,000 \(52,250,000 SAR eq\.\), at\/above the SAR 50,000,000 cap/);
    assert.match(out, /BONA-T34 REMOVED — land: TK asks GBP 11,000,000 \(52,250,000 SAR eq\.\)/);
    assert.match(out, /BONA-T35 price 2000000 -> 11000000/, 'the same currency as the listing: the price is updated');
    assert.match(out, /BONA-T35 REMOVED — land at\/above the SAR 50,000,000 cap \(52,250,000 SAR eq\.\)/, 'and the cap runs on its SAR value');
    assert.match(out, /BONA-T36 REMOVED — land: TK asks GBP 11,000,000/);
    assert.match(out, /BONA-T37 REMOVED — land: TK names more than one currency \(EUR, SAR\)/);
    assert.doesNotMatch(out, /BONA-T3[389] REMOVED/, out);
    const after = Object.fromEntries(read(dir).map((l) => [l.id, l]));
    assert.deepEqual(Object.keys(after), ['BONA-T33', 'BONA-T39', 'BONA-T38']);
    assert.deepEqual([after['BONA-T33'].price.amount, after['BONA-T33'].price.currency], [9_000_000, 'SAR'],
      'GBP 2m (SAR 9.5m) is under the cap: the plot stays, its price left unchanged as for any currency change');
    assert.equal(after['BONA-T39'].price.amount, 9_500_000);
    assert.deepEqual([after['BONA-T38'].price.amount, after['BONA-T38'].price.currency], [1_000_000, 'SAR'], 'a house: price left unchanged, no cap');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, round 6 (and the Claude review of e071b73, non-blocking 1): a plot priced "kwd 5,000,000" went
// on the site at SAR 5m. A lowercase code that SAR_RATE has no rate for is not read as a currency (lowercase "all",
// "top", "try", "mad" and "cup" are ISO codes too), so TK's `currency` field, always SAR, applied. The same for currency
// words ("13,000,000 euros"), short forms ("KD", "RO") and a price per square metre ("SAR 4,500 per sqm"; "m²" is a number sign since the Claude review of 90355da). The owner's land
// rule (2026-09-06) wants a plot off the site unless its price is read for sure, so for a plot the parser now reads only
// the figure, a currency (currenciesIn) and TK's own price words (PRICE_WORDS: "from", "starting", "net", ...); any other
// word makes the price unreadable and the plot comes off. A house is read as before: it has no cap, and a word there
// must not stop its price updates ("SAR 1,100,000 (Starting per unit)" is on TK's list).
test('for a plot, the price parser reads no word it does not know', () => {
  for (const [text, words] of [
    ['kwd 5,000,000', 'kwd'], ['13,000,000 euros', 'euros'], ['11,000,000 pounds', 'pounds'], ['2,000,000 dollars', 'dollars'],
    ['KD 1,500,000', 'KD'], ['RO 6,000,000', 'RO'], ['SAR 4,500 per square metre', 'per, square, metre'], ['SAR 4,500/sqm', 'sqm'],
    ['SAR 5,000,000 all inclusive', 'all, inclusive'], ['5,000,000 ريال', 'ريال'], ['US$ 2,000,000', 'US'],
  ]) {
    const p = parsePrice(text, { land: true });
    assert.equal(p?.unreadable, `a word it does not read (${words})`, text);
    assert.equal('amount' in p, false, `${text}: no amount to misuse`);
  }
  // Every plot price on TK's list (6 Dec 2026: bare figures, "3,816,000", "SAR 4,300,000") and the other shapes the
  // parser documents still read for a plot. ("SAR 1,000,000 (Starting)" no longer does: for a plot a bracket makes the
  // price unreadable, Codex review of PR #108, fix round after ac562cc.)
  for (const [text, amount, currency] of [
    ['3552000', 3_552_000, null], ['3,816,000', 3_816_000, null], ['SAR 4,300,000', 4_300_000, 'SAR'], [3_552_000, 3_552_000, null],
    ['Starting from SAR 1,000,000', 1_000_000, 'SAR'], ['SAR 6,200,000 net', 6_200_000, 'SAR'],
    ['from sar 2,000,000', 2_000_000, 'SAR'], ['GBP11,000,000', 11_000_000, 'GBP'], ['£11,000,000', 11_000_000, 'GBP'], ['KWD 1,000,000', 1_000_000, 'KWD'],
    ['Price: SAR 2,000,000 only', 2_000_000, 'SAR'], ['Asking SAR 2,000,000 total', 2_000_000, 'SAR'],
  ]) {
    assert.deepEqual(parsePrice(text, { land: true }), { amount, currency, currencies: currency ? [currency] : [] }, String(text));
  }
  assert.equal(parsePrice('Upon Request', { land: true }), null, 'no price is still no price');
  assert.equal(parsePrice('SAR 55m', { land: true }).unreadable, 'a scale word after the figure');
  assert.deepEqual(parsePrice('kwd 5,000,000'), { amount: 5_000_000, currency: null, currencies: [] }, 'a house: read as before');
});

test('a plot whose TK price has a word the parser does not read, or a spaced minus sign, comes off the site', () => {
  const plot = (id, ref) => listing(id, ref, { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } });
  const dir = tree([plot('BONA-T80', 'LND-80'), plot('BONA-T81', 'LND-81'), plot('BONA-T82', 'LND-82'), plot('BONA-T83', 'LND-83'), plot('BONA-T84', 'LND-84'),
    listing('BONA-T85', 'VIL-85', { type: 'villa', kind: 'house' })]);
  try {
    const out = sync(dir, [
      { id: 'LND-80', status: 'available', price: 'kwd 5,000,000', currency: 'SAR' },
      { id: 'LND-81', status: 'available', price: 'SAR - 100,000', currency: 'SAR' },
      { id: 'LND-82', status: 'available', price: '13,000,000 euros', currency: 'SAR' },
      { id: 'LND-83', status: 'available', price: 'SAR 4,500 per m²', currency: 'SAR' },
      { id: 'LND-84', status: 'available', price: 'SAR 9,500,000', currency: 'SAR' },
      { id: 'VIL-85', status: 'available', price: 'SAR 1,100,000 (Starting per unit)', currency: 'SAR' },
    ]);
    assert.match(out, /BONA-T80 REMOVED — land: TK's price "kwd 5,000,000" cannot be read in full \(a word it does not read \(kwd\)\), so the cap cannot be checked/);
    assert.match(out, /BONA-T81 REMOVED — land: TK's price "SAR - 100,000" cannot be read in full \(a minus sign before the figure\)/);
    assert.match(out, /BONA-T82 REMOVED — land: TK's price "13,000,000 euros" cannot be read in full/);
    assert.match(out, /BONA-T83 REMOVED — land: TK's price "SAR 4,500 per m²" cannot be read in full/);
    const after = Object.fromEntries(read(dir).map((l) => [l.id, l]));
    assert.deepEqual(Object.keys(after), ['BONA-T84', 'BONA-T85']);
    assert.equal(after['BONA-T84'].price.amount, 9_500_000);
    assert.equal(after['BONA-T85'].price.amount, 1_100_000, 'a house reads its words as before');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, round 7 (4248deb), in a two-page fixture: "-SAR 100,000" read as SAR 100,000 (the minus sign
// was looked for only right before the figure, and here the currency code sits between them), and "￡11,000,000" (the
// full-width pound sign) as SAR 11,000,000: a sign the parser did not map was skipped, so TK's `currency` field, always
// SAR, applied. GBP 11m is SAR 52.25m, over the land cap. Both plots went on the site. Now:
// - a currency sign other than €, £ and $ (any \p{Sc}: ￡ ＄ ﹩ ₤ ¥ ₹ ﷼ ...) makes the price unreadable, for every kind:
//   the parser cannot tell the currency and never reads it as SAR (also the Claude review of 4248deb, hardening 1);
// - a minus sign before the currency next to the figure is a minus sign too ("-SAR 100,000", "- £100,000",
//   "(−SAR 100,000)"), unless it is a dash between a word and the price ("Villa - SAR 2,000,000" on a house);
// - digits other than 0-9 (full-width "１１,０００,０００", or "５1,000,000", whose 5 the figure did not see) make it
//   unreadable, as Arabic-Indic digits do;
// - for a plot, any sign other than the figure's own (, and .), a colon and €, £ and $ makes it unreadable (a dash, a
//   plus, an invisible mark; since the fix round after ac562cc a bracket too): the owner's land rule keeps a plot off
//   unless its price is read for sure.
test('a currency sign the parser does not map, a minus before the currency, or digits other than 0-9 make a price unreadable', () => {
  for (const sign of ['￡', '＄', '﹩', '₤', '¥', '￥', '₹', '₩', '₽', '﷼', '₺', '¢']) {
    for (const text of [`${sign}11,000,000`, `${sign} 11,000,000`, `11,000,000 ${sign}`, `SAR 11,000,000 ${sign}`, `${sign}-11,000,000`]) {
      for (const land of [true, false]) {
        const p = parsePrice(text, { land });
        assert.equal(p?.unreadable, `a currency sign it does not read (${sign})`, `${text} (land: ${land})`);
        assert.equal('amount' in p, false, `${text}: no amount to misuse`);
      }
    }
  }
  for (const text of ['-SAR 100,000', '- SAR 100,000', '−SAR 100,000', '–GBP 100,000', '－SAR 100,000', '‑SAR 100,000', '—SAR 100,000',
    '(-SAR 100,000)', 'from -SAR 100,000', '-£100,000', '- £ 100,000', '-US$ 100,000', 'Price: - SAR 100,000', '-sar 100,000', '-ＳＡＲ 100,000',
    'SAR -100,000', 'SAR - 100,000', '£-100,000']) {
    for (const land of [true, false]) {
      const p = parsePrice(text, { land });
      assert.equal(p?.unreadable, 'a minus sign before the figure', `${text} (land: ${land})`);
      assert.equal('amount' in p, false, `${text}: no amount to misuse`);
    }
  }
  for (const text of ['１１,０００,０００', 'SAR １１,０００,０００', '５1,000,000', 'SAR 1,000,000５', '£ 1１,000,000']) {
    for (const land of [true, false]) {
      const p = parsePrice(text, { land });
      assert.equal(p?.unreadable, 'digits other than 0-9', `${text} (land: ${land})`);
      assert.equal('amount' in p, false, `${text}: no amount to misuse`);
    }
  }
  for (const [text, signs] of [['Price - SAR 2,000,000', '-'], ['Starting - SAR 1,000,000', '-'], ['SAR 5,000,000+', '+'], ['SAR 5,000,000 *', '*'],
    ['EUR/SAR 2,000,000', '/'], ['# SAR 2,000,000', '#'], ['SAR\u200F 5,000,000', 'U+200F'], ['SAR 5,000,000\u200B', 'U+200B'], ['* SAR 5,000,000 +', '* +']]) {
    const p = parsePrice(text, { land: true });
    assert.equal(p?.unreadable, `a sign it does not read (${signs})`, text);
    assert.equal('amount' in p, false, `${text}: no amount to misuse`);
  }
  // A house reads these as before: no cap applies, and a dash between a word and the price is no minus sign.
  for (const [text, amount, currency] of [['Villa - SAR 2,000,000', 2_000_000, 'SAR'], ['Price - SAR 2,000,000', 2_000_000, 'SAR'],
    ['SAR 5,000,000+', 5_000_000, 'SAR'], ['SAR 14,300,000 (Starting - Rayana)', 14_300_000, 'SAR'], ['SAR 90,000/year', 90_000, 'SAR']]) {
    assert.deepEqual(parsePrice(text), { amount, currency, currencies: [currency] }, text);
  }
  // A plot still reads every price shape on TK's list and its own price words, € £ $ among them.
  for (const [text, amount, currency] of [
    ['3552000', 3_552_000, null], ['3,816,000', 3_816_000, null], ['SAR 4,300,000', 4_300_000, 'SAR'],
    ['Price: SAR 2,000,000 only', 2_000_000, 'SAR'], ['SAR 1,000,000.', 1_000_000, 'SAR'], ['£11,000,000', 11_000_000, 'GBP'],
    ['€ 13,000,000', 13_000_000, 'EUR'], ['$2,000,000', 2_000_000, 'USD'], ['Starting from SAR 1,200,000', 1_200_000, 'SAR'],
  ]) {
    assert.deepEqual(parsePrice(text, { land: true }), { amount, currency, currencies: currency ? [currency] : [] }, text);
  }
});

test('a plot TK prices with a minus before the currency, or with a currency sign the parser does not map, comes off the site (two pages)', async () => {
  const plot = (id, ref) => listing(id, ref, { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } });
  const house = (id, ref) => listing(id, ref, { type: 'villa', kind: 'house' });
  const dir = tree([plot('BONA-T70', 'LND-70'), plot('BONA-T71', 'LND-71'), plot('BONA-T72', 'LND-72'), plot('BONA-T73', 'LND-73'),
    plot('BONA-T74', 'LND-74'), plot('BONA-T75', 'LND-75'), plot('BONA-T76', 'LND-76'), plot('BONA-T77', 'LND-77'), plot('BONA-T78', 'LND-78'),
    house('BONA-T79', 'VIL-79'), house('BONA-T80', 'VIL-80'), house('BONA-T81', 'VIL-81')]);
  try {
    const { status, out, stderr, asked } = await syncOverHttp(dir, [
      { id: 'LND-70', status: 'available', price: '-SAR 100,000', currency: 'SAR' },
      { id: 'LND-71', status: 'available', price: '￡11,000,000', currency: 'SAR' },
      { id: 'LND-72', status: 'available', price: '＄14,000,000', currency: 'SAR' },
      { id: 'LND-73', status: 'available', price: '₤11,000,000', currency: 'SAR' },
      { id: 'LND-74', status: 'available', price: '５1,000,000', currency: 'SAR' },
      { id: 'LND-75', status: 'available', price: 'Price - SAR 2,000,000', currency: 'SAR' },
      { id: 'LND-76', status: 'available', price: '£11,000,000', currency: 'SAR' },
      { id: 'LND-77', status: 'available', price: '£2,000,000', currency: 'SAR' },
      { id: 'LND-78', status: 'available', price: 'SAR 9,500,000', currency: 'SAR' },
      { id: 'VIL-79', status: 'reserved', price: '￡1,200,000', currency: 'SAR' },
      { id: 'VIL-80', status: 'available', price: '-SAR 100,000', currency: 'SAR' },
      { id: 'VIL-81', status: 'available', price: 'Villa - SAR 2,000,000', currency: 'SAR' },
    ], { max: 6 });
    assert.equal(status, 0, stderr);
    assert.deepEqual(asked.map((a) => a.offset), [0, 6, 12, 0, 6, 12]);
    assert.match(out, /BONA-T70 REMOVED — land: TK's price "-SAR 100,000" cannot be read in full \(a minus sign before the figure\), so the cap cannot be checked/);
    assert.match(out, /BONA-T71 REMOVED — land: TK's price "￡11,000,000" cannot be read in full \(a currency sign it does not read \(￡\)\)/);
    assert.match(out, /BONA-T72 REMOVED — land: TK's price "＄14,000,000" cannot be read in full \(a currency sign it does not read \(＄\)\)/);
    assert.match(out, /BONA-T73 REMOVED — land: TK's price "₤11,000,000" cannot be read in full \(a currency sign it does not read \(₤\)\)/);
    assert.match(out, /BONA-T74 REMOVED — land: TK's price "５1,000,000" cannot be read in full \(digits other than 0-9\)/);
    assert.match(out, /BONA-T75 REMOVED — land: TK's price "Price - SAR 2,000,000" cannot be read in full \(a sign it does not read \(-\)\)/);
    assert.match(out, /BONA-T76 REMOVED — land: TK asks GBP 11,000,000 \(52,250,000 SAR eq\.\), at\/above the SAR 50,000,000 cap/, 'the cap runs on the SAR value');
    assert.match(out, /sync: BONA-T79 price "￡1,200,000" cannot be read in full \(a currency sign it does not read \(￡\)\) — price left unchanged/);
    assert.match(out, /sync: BONA-T80 price "-SAR 100,000" cannot be read in full \(a minus sign before the figure\) — price left unchanged/);
    assert.doesNotMatch(out, /BONA-T7[78] REMOVED|BONA-T8\d REMOVED|BONA-T79 REMOVED/, out);
    const after = Object.fromEntries(read(dir).map((l) => [l.id, l]));
    assert.deepEqual(Object.keys(after), ['BONA-T77', 'BONA-T78', 'BONA-T79', 'BONA-T80', 'BONA-T81']);
    assert.deepEqual([after['BONA-T77'].price.amount, after['BONA-T77'].price.currency], [9_000_000, 'SAR'],
      '£2,000,000 (SAR 9.5m) is under the cap: the plot stays at its own price, as for any currency change');
    assert.equal(after['BONA-T78'].price.amount, 9_500_000);
    assert.deepEqual([after['BONA-T79'].price.amount, after['BONA-T79'].status], [1_000_000, 'reserved'], 'a house keeps its price; its status still comes from TK');
    assert.equal(after['BONA-T80'].price.amount, 1_000_000, 'a house never takes a negative price as a price');
    assert.equal(after['BONA-T81'].price.amount, 2_000_000, 'a dash between a word and the price is no minus sign');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, fix round after f99b9b2 (finding 2): TK's numeric price -100000 cleared a priced house to
// "on request" (a negative number read as "no price"), while the text "SAR -100,000" kept the house's price. Both forms
// are unreadable now: a house keeps its price, a plot comes off (its cap cannot be checked). Claude review of f99b9b2
// (non-blocking 1): "SAR 60,000.000" read as SAR 60,000, which may be 60 million; it is unreadable too.
test('a negative TK price, as a number or as text, or a figure with three digits after the point: a house keeps its price, a plot comes off', () => {
  const plot = (id, ref) => listing(id, ref, { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false } });
  const house = (id, ref) => listing(id, ref, { type: 'villa', kind: 'house', price: { amount: 7_150_000, currency: 'SAR', from: false, period: null, onRequest: false } });
  const dir = tree([house('BONA-T82', 'VIL-82'), house('BONA-T83', 'VIL-83'), house('BONA-T84', 'VIL-84'),
    plot('BONA-T85', 'LND-85'), plot('BONA-T86', 'LND-86'), plot('BONA-T87', 'LND-87'), plot('BONA-T88', 'LND-88')]);
  try {
    const out = sync(dir, [
      { id: 'VIL-82', status: 'reserved', price: -100_000, currency: 'SAR' },
      { id: 'VIL-83', status: 'available', price: 'SAR -100,000', currency: 'SAR' },
      { id: 'VIL-84', status: 'available', price: 'SAR 7,000,000.000', currency: 'SAR' },
      { id: 'LND-85', status: 'available', price: -100_000, currency: 'SAR' },
      { id: 'LND-86', status: 'available', price: 'SAR -100,000', currency: 'SAR' },
      { id: 'LND-87', status: 'available', price: 'SAR 60,000.000', currency: 'SAR' },
      { id: 'LND-88', status: 'available', price: 9_500_000, currency: 'SAR' },
    ]);
    assert.match(out, /sync: BONA-T82 price "-100000" cannot be read in full \(a negative number\) — price left unchanged/);
    assert.match(out, /sync: BONA-T83 price "SAR -100,000" cannot be read in full \(a minus sign before the figure\) — price left unchanged/);
    assert.match(out, /sync: BONA-T84 price "SAR 7,000,000\.000" cannot be read in full \(three digits after the decimal point\) — price left unchanged/);
    assert.match(out, /BONA-T85 REMOVED — land: TK's price "-100000" cannot be read in full \(a negative number\), so the cap cannot be checked/);
    assert.match(out, /BONA-T86 REMOVED — land: TK's price "SAR -100,000" cannot be read in full \(a minus sign before the figure\)/);
    assert.match(out, /BONA-T87 REMOVED — land: TK's price "SAR 60,000\.000" cannot be read in full \(three digits after the decimal point\)/);
    assert.doesNotMatch(out, /on request/, 'no price is cleared');
    const after = Object.fromEntries(read(dir).map((l) => [l.id, l]));
    assert.deepEqual(Object.keys(after), ['BONA-T82', 'BONA-T83', 'BONA-T84', 'BONA-T88']);
    for (const id of ['BONA-T82', 'BONA-T83', 'BONA-T84']) {
      assert.deepEqual(after[id].price, { amount: 7_150_000, currency: 'SAR', from: false, period: null, onRequest: false }, `${id} keeps its price`);
    }
    assert.equal(after['BONA-T82'].status, 'reserved', 'its status still comes from TK');
    assert.equal(after['BONA-T88'].price.amount, 9_500_000, 'a plain number is still a price');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Codex review of PR #108, round 6: a valid `price: null` from TK for a development whose unit models carry prices, with a
// Sakani price (BONA-W023 in Codex's fixture), set the headline "on request" but left the Sakani price and the priced
// models, and validate.mjs, which the deploy runs next, rejected both (rules.mjs subsidisedPriceProblems, modelsProblems):
// a valid answer from TK stopped the deploy, which no owner decision covers. The sync now applies a price only when the
// validator's price rules still pass for that listing; otherwise the price is left as it was and the run says why. A plot
// whose TK price cannot be applied comes off the site (its cap cannot be checked). W023 is not on TK's list today (its
// sourceRef is the WhatsApp intake's), so this is the fixture's TK id.
test('a TK price the validator would reject for that listing is not applied, and the deploy goes on', () => {
  // The committed development with a Sakani price and priced unit models (BONA-W023 on 6 Dec 2026), whatever its id.
  const dev = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/listings.json'), 'utf8'))
    .find((l) => l.price?.subsidisedAmount > 0 && Array.isArray(l.models) && l.models.filter((m) => m.price).length >= 2);
  assert.ok(dev, 'listings.json has a development with a Sakani price and priced unit models (BONA-W023 on 6 Dec 2026)');
  const priceProblems = (l) => [...subsidisedPriceProblems(l.price, l.category), ...modelsProblems(l)];
  assert.deepEqual(priceProblems(dev), [], `as committed, ${dev.id} passes the price rules`);
  const sakaniHouse = listing('BONA-T91', 'VIL-91', { type: 'villa', kind: 'house', price: { amount: 1_000_000, currency: 'SAR', from: false, period: null, onRequest: false, subsidisedAmount: 900_000 } });
  for (const price of [null, 'Upon Request', 'SAR 300,000']) {
    const dir = tree([{ ...structuredClone(dev), sourceRef: 'APT-90' }, structuredClone(sakaniHouse),
      listing('BONA-T92', 'LND-92', { type: 'land', kind: 'land', price: { amount: 9_000_000, currency: 'SAR', from: false, period: null, onRequest: false, subsidisedAmount: 8_000_000 } }),
      listing('BONA-T93', 'VIL-93', { type: 'villa', kind: 'house' })]);
    try {
      const r = syncRun(dir, dataUrl([{ id: 'APT-90', status: 'available', price, currency: 'SAR' }, { id: 'VIL-91', status: 'available', price, currency: 'SAR' },
        { id: 'LND-92', status: 'available', price, currency: 'SAR' }, { id: 'VIL-93', status: 'available', price: 'SAR 1,250,000', currency: 'SAR' }]));
      assert.equal(r.status, 0, r.stderr);
      const after = Object.fromEntries(read(dir).map((l) => [l.id, l]));
      assert.deepEqual(after[dev.id].price, dev.price, `${price}: ${dev.id}'s price is left as committed`);
      assert.deepEqual(priceProblems(after[dev.id]), [], `${price}: and still passes the price rules`);
      assert.match(r.stdout, new RegExp(`sync: ${dev.id} price ${dev.price.amount} -> [^—\n]*not applied: the validator would reject it \\(price\\.`), r.stdout);
      assert.deepEqual(after['BONA-T91'].price, sakaniHouse.price, `${price}: a house with a Sakani price keeps it with its price`);
      assert.ok(!after['BONA-T92'], `${price}: a plot whose TK price cannot be applied comes off`);
      assert.match(r.stdout, /BONA-T92 REMOVED — land: TK's price cannot be applied \(price\.subsidisedAmount/);
      assert.equal(after['BONA-T93'].price.amount, 1_250_000, 'the other updates of the run still land');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  const dir = tree([structuredClone(sakaniHouse)]);
  try {
    const out = sync(dir, [{ id: 'VIL-91', status: 'available', price: 'SAR 1,100,000', currency: 'SAR' }]);
    assert.match(out, /BONA-T91 price 1000000 -> 1100000/, 'a price the rules accept is applied');
    assert.equal(read(dir)[0].price.amount, 1_100_000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- a listing TK no longer lists (audit findings bona.u28.cor.1 and bona.u90.flow.2, 22 Dec 2026) -----------------
// Owner rule 2026-09-05 (src/data/LISTING-SCHEMA.md, "Publication rule"): the site shows only listings that are live in
// TK's public list. build.mjs applies it on a curate run, but the daily deploy runs only this sync, which logged a listing
// whose sourceRef TK no longer lists ("sourceRef(s) not in API") and kept it on the site, the social catalogue, the
// property posts and the assistant as available. Now a full read of TK's list takes it off, as the over-cap rows are.
// Only a curated listing from TK comes off (a BONA-NNN id with a TK sourceRef): a WhatsApp intake listing (BONA-W###,
// sourceRef WA-...) is the owner's own and stays. A read that fails or comes back empty still exits 1 and changes nothing,
// and a list that lost many rows at once, or a removal that would break validate.mjs's floors, takes nothing off and says so.
/** Real curated listings, as committed: sold.mjs and the withheld list read curated ids, so the fixture takes real ones. */
const FROM_TK = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/listings.json'), 'utf8'))
  .filter((l) => /^BONA-\d{3}$/.test(l.id)).slice(0, 8).map((l) => [l.id, l.sourceRef]);
/** 8 listings from TK (the first `featured` featured), `intake` WhatsApp listings, and one listing with no sourceRef. */
function catalogue({ featured = 7, intake = 20 } = {}) {
  const fromTk = FROM_TK.map(([id, ref], i) => listing(id, ref, { type: 'apartment', kind: 'apartment', featured: i < featured }));
  const wa = Array.from({ length: intake }, (_, i) => listing(`BONA-W9${String(i).padStart(3, '0')}`, `WA-20261222-AB${String(i).padStart(4, '0')}`,
    { type: 'apartment', kind: 'apartment', featured: false }));
  return [...fromTk, ...wa, listing('BONA-W9900', null, { type: 'villa', kind: 'house', featured: false })];
}
/** TK's list without the rows of `gone` (sourceRefs). */
const tkWithout = (...gone) => FROM_TK.filter(([, ref]) => !gone.includes(ref)).map(([, ref]) => ({ id: ref, status: 'available', price: 'SAR 1,000,000', currency: 'SAR' }));
/** The real script on a data: list, outside a CI runner unless `ci`: { status, stdout, stderr }. */
const syncCi = (dir, rows, ci = false) => spawnSync(process.execPath, [path.join(dir, 'scripts/sync-listings.mjs')], {
  encoding: 'utf8', env: { ...process.env, TK_PUBLIC_API: dataUrl(rows), GITHUB_ACTIONS: ci ? 'true' : '' } });
const ids = (ls) => ls.map((l) => l.id);

test('a listing TK no longer lists comes off the site; intake listings and a listing without a sourceRef stay', () => {
  assert.equal(FROM_TK[0][0], 'BONA-005', 'the fixture starts with BONA-005 (VIL-038), the first curated listing on 22 Dec 2026');
  const all = catalogue();
  const dir = tree(all);
  try {
    const [first, ref] = FROM_TK[0];
    const r = syncCi(dir, tkWithout(ref), true);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '', 'no warning: one of 8 is no mass drop, and 6 featured stay');
    assert.ok(!fs.existsSync(path.join(dir, '.tk-sync-held')), 'nothing was held: no mark');
    assert.match(r.stdout, new RegExp(`${first} REMOVED — not in TK's list any more \\(sourceRef ${ref}\\)`));
    assert.match(r.stdout, /, 1 change\(s\) — /);
    assert.deepEqual(ids(read(dir)), ids(all).filter((id) => id !== first), 'only that listing is off listings.json');
    for (const l of read(dir).filter((x) => x.id.startsWith('BONA-W'))) assert.ok(l.sourceRef === null || l.sourceRef.startsWith('WA-'), l.id);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an empty or unreadable TK list takes nothing off: exit 1, listings.json byte for byte', () => {
  const dir = tree(catalogue());
  const file = path.join(dir, 'src/data/listings.json');
  const before = fs.readFileSync(file, 'utf8');
  try {
    for (const api of [dataUrl([]), 'data:application/json,[]', 'data:application/json,%7Bnot%20json']) {
      const r = syncRun(dir, api);
      assert.equal(r.status, 1, `${api}: exit 1 (stdout: ${r.stdout})`);
      assert.match(r.stderr, FAILED);
      assert.doesNotMatch(r.stdout, /REMOVED/);
      assert.equal(fs.readFileSync(file, 'utf8'), before, `${api}: listings.json is exactly as committed`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('more than a quarter of the listings from TK missing at once: none comes off, the run says so, the deploy goes on', () => {
  const all = catalogue();
  const refs = FROM_TK.map(([, ref]) => ref);
  for (const gone of [refs.slice(5), refs, refs.slice(1)]) { // 3, 8 and 7 of 8
    const dir = tree(all);
    try {
      const rows = refs.length === gone.length ? [{ id: 'VIL-999', status: 'available', price: 'SAR 1,000,000', currency: 'SAR' }] : tkWithout(...gone);
      if (rows[0].id === refs[0]) rows[0].status = 'reserved';
      const r = syncCi(dir, rows, true);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, new RegExp(`^sync HOLD: ${gone.length} of the 8 listings from TK are not in TK's list, more than a quarter at once`));
      assert.match(r.stderr, /none of them is taken off the site/);
      for (const ref of gone) assert.match(r.stderr, new RegExp(`\\(${ref}\\)`), `${ref} is named`);
      assert.match(r.stdout, /^::warning title=TK sync::sync HOLD: /m, 'a warning on the CI run');
      assert.match(fs.readFileSync(path.join(dir, '.tk-sync-held'), 'utf8'), /^sync HOLD: .*\n$/, 'the mark for the Kuma message of the site job (scripts/ci/kuma-push.mjs)');
      assert.doesNotMatch(r.stdout, /REMOVED/);
      const after = read(dir);
      assert.deepEqual(ids(after), ids(all), `${gone.length} of 8: every listing stays`);
      if (rows[0].id === refs[0]) assert.equal(after[0].status, 'reserved', 'the other updates of the run still land');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  // Control: a quarter (2 of 8) is no mass drop: both come off.
  const dir = tree(all);
  try {
    const r = syncCi(dir, tkWithout(refs[6], refs[7]));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.deepEqual(ids(read(dir)), ids(all).filter((id) => id !== FROM_TK[6][0] && id !== FROM_TK[7][0]));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a featured listing TK no longer lists stays while taking it off would leave fewer than 6 featured; the rest come off', () => {
  const all = catalogue({ featured: 6 });
  const dir = tree(all);
  try {
    const r = syncCi(dir, tkWithout(FROM_TK[0][1], FROM_TK[7][1]), true);
    assert.equal(r.status, 0, `the deploy is not failed: ${r.stderr}`);
    assert.match(r.stderr, new RegExp(`^sync WARNING: ${FROM_TK[0][0]} \\(${FROM_TK[0][1]}\\) is not in TK's list but stays on the site: it is featured, and taking it off would leave 5 featured listings \\(validate\\.mjs needs 6–9\\)`));
    assert.match(r.stdout, /^::warning title=TK sync::sync WARNING: /m);
    assert.match(fs.readFileSync(path.join(dir, '.tk-sync-held'), 'utf8'), /^sync WARNING: /, 'a listing that stays although TK dropped it is marked too');
    assert.match(r.stdout, new RegExp(`${FROM_TK[7][0]} REMOVED — not in TK's list any more`), 'the listing that is not featured comes off');
    const after = read(dir);
    assert.deepEqual(ids(after), ids(all).filter((id) => id !== FROM_TK[7][0]));
    assert.equal(after.filter((l) => l.featured).length, 6);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a removal never takes listings.json under the 24 listings validate.mjs needs: none comes off, the run says so', () => {
  const small = catalogue({ intake: 15 }); // 8 + 15 + 1 = 24
  const dir = tree(small);
  try {
    const r = syncCi(dir, tkWithout(FROM_TK[7][1]));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /^sync HOLD: taking 1 off would leave 23 listings \(validate\.mjs needs at least 24\), so none of them is taken off the site/);
    assert.deepEqual(ids(read(dir)), ids(small));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const ok = catalogue({ intake: 16 }); // 25
  const dir2 = tree(ok);
  try {
    const r = syncCi(dir2, tkWithout(FROM_TK[7][1]));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.deepEqual(ids(read(dir2)), ids(ok).filter((id) => id !== FROM_TK[7][0]));
  } finally { fs.rmSync(dir2, { recursive: true, force: true }); }
});
