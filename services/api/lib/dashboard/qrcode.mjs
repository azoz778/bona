/**
 * A small QR Code encoder (ISO/IEC 18004), vendored so the API needs no npm package for it. The dashboard shows a
 * QR code for the easy sign-in link; the link is a secret, so it is drawn here and never sent to a QR web service.
 *
 * Scope on purpose: byte mode only (the text is read as UTF-8 bytes), error correction level M only, versions 1 to 10
 * (the smallest that fits; v10-M holds 213 bytes, longer input throws a RangeError). Pure functions, no I/O.
 *
 * - `qrMatrix(text, { mask })` -> `{ version, mask, size, get(x, y) }`, `get` is true for a dark module. A given
 *   `mask` (0-7) is used as it is; without one the mask with the lowest penalty is taken (the standard four rules,
 *   ties go to the lowest mask number).
 * - `qrSvg(text, { margin })` -> an SVG string: a white square and one black path. The input text only becomes
 *   modules; nothing of it is ever written into the SVG as text or as an attribute.
 * - `qrDataUrl(text)` -> the SVG as a `data:image/svg+xml;base64,...` URL, for an <img src>.
 *
 * Checked module for module against the python `segno` library (test/fixtures/qr-vectors.json).
 */

// Error correction level M, versions 1-10: [EC codewords per block, [blocks, data codewords per block] groups].
const BLOCKS = [
  null,
  [10, [[1, 16]]],
  [16, [[1, 28]]],
  [26, [[1, 44]]],
  [18, [[2, 32]]],
  [24, [[2, 43]]],
  [16, [[4, 27]]],
  [18, [[4, 31]]],
  [22, [[2, 38], [2, 39]]],
  [22, [[3, 36], [2, 37]]],
  [26, [[4, 43], [1, 44]]],
];
// Centres of the alignment patterns (v2 and up); the same list is used for rows and columns.
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const MAX_VERSION = 10;
const FORMAT_MASK = 0x5412;
const FORMAT_POLY = 0x537; // BCH(15,5)
const VERSION_POLY = 0x1f25; // BCH(18,6)

/** Data codewords a version holds (all blocks together). */
function dataCodewords(version) {
  return BLOCKS[version][1].reduce((sum, [n, k]) => sum + n * k, 0);
}

// --- Reed-Solomon over GF(256), primitive polynomial 0x11D -------------------------------------------------------

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

/** The generator polynomial of degree `n` (coefficients without the leading 1, highest power first). */
function rsGenerator(n) {
  let poly = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly.slice(1);
}

/** The `n` error correction codewords of `data`. */
function rsRemainder(data, n) {
  const gen = rsGenerator(n);
  const rem = new Array(n).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem.shift();
    rem.push(0);
    for (let i = 0; i < n; i++) rem[i] ^= gfMul(gen[i], factor);
  }
  return rem;
}

// --- Data bits and codewords -------------------------------------------------------------------------------------

/** The final codeword sequence (data and EC blocks interleaved) for `bytes` at `version`. */
function buildCodewords(bytes, version) {
  const capacity = dataCodewords(version);
  const bits = [];
  const push = (value, count) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4); // byte mode
  push(bytes.length, version < 10 ? 8 : 16); // character count
  for (const b of bytes) push(b, 8);
  push(0, Math.min(4, capacity * 8 - bits.length)); // terminator
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  }
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  // Cut into blocks (the shorter group first), add EC to each, then interleave.
  const [ecLen, groups] = BLOCKS[version];
  const blocks = [];
  let at = 0;
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i++) {
      const part = data.slice(at, at + size);
      at += size;
      blocks.push({ data: part, ec: rsRemainder(part, ecLen) });
    }
  }
  const out = [];
  const longest = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < longest; i++) for (const b of blocks) if (i < b.data.length) out.push(b.data[i]);
  for (let i = 0; i < ecLen; i++) for (const b of blocks) out.push(b.ec[i]);
  return out;
}

// --- The grid ----------------------------------------------------------------------------------------------------

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** The 15 format bits (EC level M = 00, plus the mask number), BCH-protected and XORed with 0x5412. */
function formatBits(mask) {
  let rem = mask; // data = 00 + 3 mask bits
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * FORMAT_POLY);
  return ((mask << 10) | rem) ^ FORMAT_MASK;
}

/** The 18 version bits (version 7 and up), BCH(18,6)-protected. */
function versionBits(version) {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * VERSION_POLY);
  return (version << 12) | rem;
}

/**
 * Draws one symbol. Returns `{ dark, size }`: `dark` is an array of rows of booleans. `fn` marks the function
 * modules (finders, timing, alignment, format, version) that data and masks must not touch.
 */
function draw(version, codewords, mask, withInfo = true) {
  const size = version * 4 + 17;
  const dark = Array.from({ length: size }, () => new Array(size).fill(false));
  const fn = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, v) => {
    dark[y][x] = v;
    fn[y][x] = true;
  };

  // Timing patterns.
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  // Three finder patterns with their light separators.
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const ring = Math.max(Math.abs(dx), Math.abs(dy)); // 0-1 dark core, 2 light, 3 dark, 4 separator
        set(x, y, ring !== 2 && ring !== 4);
      }
    }
  }
  // Alignment patterns (not on a finder).
  const pos = ALIGN[version];
  for (const cy of pos) {
    for (const cx of pos) {
      const onFinder = (cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6);
      if (onFinder) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }
  // Reserve the format and version areas (real values are written last), and the always-dark module.
  for (let i = 0; i < 9; i++) {
    fn[8][i] = true;
    fn[i][8] = true;
  }
  for (let i = 0; i < 8; i++) {
    fn[8][size - 1 - i] = true;
    fn[size - 1 - i][8] = true;
  }
  if (version >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        fn[i][size - 11 + j] = true;
        fn[size - 11 + j][i] = true;
      }
    }
  }
  set(8, size - 8, true);

  // Data: zigzag over two-column strips from the right, upward then downward, skipping the timing column.
  const bits = [];
  for (const cw of codewords) for (let i = 7; i >= 0; i--) bits.push((cw >>> i) & 1);
  let n = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - v : v; // strips alternate up and down
        if (fn[y][x]) continue;
        // Bits beyond the codewords (the 0-7 remainder bits) stay light before masking.
        dark[y][x] = n < bits.length ? bits[n] === 1 : false;
        n++;
      }
    }
  }
  // Mask the data modules.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) if (!fn[y][x] && MASKS[mask](x, y)) dark[y][x] = !dark[y][x];
  }
  if (!withInfo) {
    dark[size - 8][8] = false; // for scoring: the format and version areas and the dark module are still light
    return { dark, size };
  }
  // Format bits (two copies) and version bits (two copies).
  const f = formatBits(mask);
  const fb = (i) => ((f >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) dark[i][8] = fb(i);
  dark[7][8] = fb(6);
  dark[8][8] = fb(7);
  dark[8][7] = fb(8);
  for (let i = 9; i < 15; i++) dark[8][14 - i] = fb(i);
  for (let i = 0; i < 8; i++) dark[8][size - 1 - i] = fb(i);
  for (let i = 8; i < 15; i++) dark[size - 15 + i][8] = fb(i);
  if (version >= 7) {
    const v = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = ((v >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      dark[b][a] = bit;
      dark[a][b] = bit;
    }
  }
  return { dark, size };
}

/** Penalty score of a drawn symbol by the four standard rules. */
function penalty({ dark, size }) {
  let score = 0;
  const lines = [];
  for (let i = 0; i < size; i++) {
    lines.push(dark[i].map((d) => (d ? '1' : '0')).join(''));
    lines.push(dark.map((row) => (row[i] ? '1' : '0')).join(''));
  }
  for (const line of lines) {
    // Rule 1: a run of five or more equal modules costs 3 + (length - 5).
    for (let i = 0; i < size; ) {
      let j = i;
      while (j < size && line[j] === line[i]) j++;
      if (j - i >= 5) score += 3 + (j - i - 5);
      i = j;
    }
    // Rule 3: dark-light-dark-dark-dark-light-dark with four light modules before or after it costs 40. The edge of
    // the symbol counts as light (the quiet zone), and a match is not counted twice by an overlapping one.
    for (let at = line.indexOf('1011101'); at !== -1; ) {
      const lightBefore = !line.slice(Math.max(at - 4, 0), at).includes('1');
      const lightAfter = !line.slice(at + 7, at + 11).includes('1');
      if (lightBefore || lightAfter) score += 40;
      at = line.indexOf('1011101', lightBefore || lightAfter ? at + 7 : at + 4);
    }
  }
  // Rule 2: every 2x2 block of one colour costs 3.
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = dark[y][x];
      if (c === dark[y][x + 1] && c === dark[y + 1][x] && c === dark[y + 1][x + 1]) score += 3;
    }
  }
  // Rule 4: 10 points for every full 5% the dark share is away from 50%.
  let count = 0;
  for (const row of dark) for (const d of row) if (d) count++;
  score += 10 * Math.floor(Math.abs((count * 100) / (size * size) - 50) / 5);
  return score;
}

/**
 * The QR symbol for `text`. Throws a RangeError when the UTF-8 bytes do not fit version 10 at level M (213 bytes).
 * @param {string} text
 * @param {{ mask?: number }} [opts] force a mask (0-7); omitted = the lowest-penalty mask
 */
export function qrMatrix(text, { mask } = {}) {
  const bytes = Buffer.from(String(text), 'utf8');
  let version = 1;
  const need = (v) => bytes.length + (v < 10 ? 2 : 3); // 4-bit mode + count + data, in whole bytes (rounded up)
  while (version <= MAX_VERSION && need(version) > dataCodewords(version)) version++;
  if (version > MAX_VERSION) throw new RangeError('text is too long for a QR code of version 10 at level M');
  if (mask !== undefined && !(Number.isInteger(mask) && mask >= 0 && mask <= 7)) {
    throw new RangeError('mask must be an integer from 0 to 7');
  }
  const codewords = buildCodewords(bytes, version);
  let best = null;
  for (const m of mask === undefined ? [0, 1, 2, 3, 4, 5, 6, 7] : [mask]) {
    // The score is taken before the format and version bits are written (as `segno` does), so the choice agrees with it.
    const score = mask === undefined ? penalty(draw(version, codewords, m, false)) : 0;
    if (best === null || score < best.score) best = { score, mask: m };
  }
  const { dark, size } = draw(version, codewords, best.mask);
  return { version, mask: best.mask, size, get: (x, y) => x >= 0 && y >= 0 && x < size && y < size && dark[y][x] };
}

/** The SVG for `text`: a white square and one black path (a run per row stretch of dark modules). */
export function qrSvg(text, { margin = 4 } = {}) {
  const qr = qrMatrix(text);
  const m = Number.isInteger(margin) && margin >= 0 ? margin : 4;
  const n = qr.size + 2 * m;
  let d = '';
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; ) {
      if (!qr.get(x, y)) {
        x++;
        continue;
      }
      let len = 1;
      while (x + len < qr.size && qr.get(x + len, y)) len++;
      d += `M${x + m} ${y + m}h${len}v1h-${len}z`;
      x += len;
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges">` +
    `<rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`
  );
}

/** The SVG as a base64 data URL, ready for an <img src>. */
export function qrDataUrl(text) {
  return 'data:image/svg+xml;base64,' + Buffer.from(qrSvg(text), 'utf8').toString('base64');
}
