// QR encoder: module-for-module against python `segno` vectors (fixtures/qr-vectors.json), plus the SVG shape.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { qrMatrix, qrSvg, qrDataUrl } from '../lib/dashboard/qrcode.mjs';

const vectors = JSON.parse(readFileSync(new URL('./fixtures/qr-vectors.json', import.meta.url), 'utf8'));

function rowsOf(qr) {
  const rows = [];
  for (let y = 0; y < qr.size; y++) {
    let r = '';
    for (let x = 0; x < qr.size; x++) r += qr.get(x, y) ? '1' : '0';
    rows.push(r);
  }
  return rows;
}

for (const v of vectors) {
  const label = `${v.text.length} chars${v.forced ? `, forced mask ${v.mask}` : ''}`;
  test(`matrix matches segno (${label}, v${v.version})`, () => {
    const qr = qrMatrix(v.text, v.forced ? { mask: v.mask } : {});
    assert.equal(qr.version, v.version);
    assert.equal(qr.mask, v.mask);
    assert.equal(qr.size, v.rows.length);
    assert.deepEqual(rowsOf(qr), v.rows);
  });
}

test('the vectors cover several versions and a forced mask', () => {
  assert.ok(new Set(vectors.map((v) => v.version)).size >= 6);
  assert.ok(vectors.some((v) => v.forced));
});

test('qrSvg is well formed', () => {
  const text = 'https://api.bona-real-estate.com/dashboard';
  const svg = qrSvg(text);
  const n = qrMatrix(text).size + 8;
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.endsWith('</svg>'));
  assert.equal(svg.split('<path').length - 1, 1);
  assert.ok(svg.includes(`viewBox="0 0 ${n} ${n}"`));
  assert.ok(svg.includes('shape-rendering="crispEdges"'));
  assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'));
});

test('qrSvg path covers exactly the dark modules', () => {
  const text = 'HELLO WORLD';
  const qr = qrMatrix(text);
  let dark = 0;
  for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) if (qr.get(x, y)) dark++;
  const d = /<path d="([^"]*)"/.exec(qrSvg(text))[1];
  let total = 0;
  for (const m of d.matchAll(/M\d+ \d+h(\d+)v1h-\1z/g)) total += Number(m[1]);
  assert.equal(total, dark);
});

test('qrDataUrl round-trips to qrSvg', () => {
  const url = qrDataUrl('a');
  assert.ok(url.startsWith('data:image/svg+xml;base64,'));
  assert.equal(Buffer.from(url.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8'), qrSvg('a'));
});

test('v10 holds 213 bytes, 214 throws RangeError', () => {
  assert.equal(qrMatrix('x'.repeat(213)).version, 10);
  assert.throws(() => qrMatrix('x'.repeat(214)), RangeError);
  assert.throws(() => qrSvg('x'.repeat(214)), RangeError);
});

test('input text never appears in the SVG', () => {
  const svg = qrSvg('"<>&');
  assert.ok(!svg.includes('"<>&'));
  assert.ok(!svg.includes('&'));
  assert.equal(svg.split('<').length - 1, 4); // svg, rect, path, /svg
});
