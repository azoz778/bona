// Pictures for the voiced videos: the brand backdrop, the title strip, one caption layer per
// line, and the end card. Every layer is a transparent 1080x1920 PNG made through Pango (the
// only way Arabic enters a video, see lib/brand.mjs); ffmpeg only moves pixels.
import {
  C, REEL, SAFE, fitText, iso, renderedContentBounds, riso, rule, shadowOf, sharp, text, wordmark,
} from './brand.mjs';
import { ctaCard, canvas } from './cards.mjs';
import { contentFitsSafeArea } from '../validate-approval-package.mjs';

export const PALETTE = {
  north: { bg: '#0f1214', bg2: '#183139', fg: '#f5f1ea', accent: '#c8a96a', muted: '#d9d0c1' },
  national: { bg: '#07583a', bg2: '#063c2a', fg: '#fffaf0', accent: '#e2c98f', muted: '#e9e2d5' },
};

/** The brand backdrop (moved here from make-approval-packages.mjs): ink gradient, drifting lines, an arch. */
export function backdrop(w, h, p, variant = 0) {
  const step = Math.round(Math.min(w, h) / 9);
  const lines = Array.from({ length: 14 }, (_, i) => {
    const y = (i * step + variant * 37) % (h + step) - step;
    return `<path d="M -80 ${y} C ${w * .28} ${y - 90}, ${w * .66} ${y + 100}, ${w + 80} ${y - 20}" fill="none" stroke="${p.accent}" stroke-opacity=".10" stroke-width="2"/>`;
  }).join('');
  const archW = Math.round(w * .58), archX = Math.round((w - archW) / 2), archTop = Math.round(h * .18);
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${p.bg}"/><stop offset="1" stop-color="${p.bg2}"/></linearGradient></defs>
    <rect width="${w}" height="${h}" fill="url(#g)"/>${lines}
    <path d="M ${archX} ${h * .82} V ${archTop + archW / 2} A ${archW / 2} ${archW / 2} 0 0 1 ${archX + archW} ${archTop + archW / 2} V ${h * .82}" fill="none" stroke="${p.accent}" stroke-opacity=".16" stroke-width="5"/>
    <circle cx="${w * .82}" cy="${h * .17}" r="${Math.round(w * .12)}" fill="none" stroke="${p.fg}" stroke-opacity=".07" stroke-width="2"/>
  </svg>`);
}

/** The backdrop as a PNG, at `scale` times the canvas (the slow zoom needs spare pixels). */
export async function backdropPng(paletteName, scale = 1) {
  const p = PALETTE[paletteName];
  if (!p) throw new Error(`unknown palette "${paletteName}"`);
  const { w, h } = REEL;
  return sharp(backdrop(w * scale, h * scale, p), { density: 72 * scale }).resize(w * scale, h * scale).png().toBuffer();
}

const USABLE_W = REEL.w - SAFE.left - SAFE.right; // 800 px
const inSafeX = (child) => Math.round(SAFE.left + (USABLE_W - child.width) / 2);

/** Wrap Latin/number runs so bidi keeps them in order inside Arabic ("rega.gov.sa", "1100313556"). */
// A run ends on a letter or digit: sentence punctuation after it ("1100313556.") stays outside the
// isolate, so bidi puts the full stop at the left end of the Arabic line, not after the number.
const LATIN_RUN = /[A-Za-z0-9](?:[A-Za-z0-9.:/_+-]*[A-Za-z0-9])?/g;
const isoLatin = (s) => String(s).replace(LATIN_RUN, (m) => iso(m));
/** A parenthetical with Arabic in it is isolated as a whole, or bidi flips its brackets around the number. */
export const isolateRuns = (s) => String(s).replace(
  /\(([^()]*[\u0600-\u06FF][^()]*)\)|[A-Za-z0-9](?:[A-Za-z0-9.:/_+-]*[A-Za-z0-9])?/g,
  (m, inner) => (inner === undefined ? iso(m) : riso(`(${isoLatin(inner).replace(/ /g, '\u00A0')})`)),
);

const clear = () => canvas(REEL.w, REEL.h);

/**
 * The strip shown for the whole video: the BONA mark and the title. Returns the PNG and the
 * bounds of what it draws (checked against the safe area by the caller).
 */
export async function chromeLayer(title, palette = PALETTE.north) {
  const mark = await wordmark({ size: 46, color: palette.fg, accent: palette.accent, arabic: false });
  const ar = await fitText({ text: isolateRuns(title.ar), face: 'ar-display', size: 66, color: palette.fg, width: USABLE_W, align: 'centre', lineHeight: 1.25 }, { maxHeight: 190, minSize: 40 });
  const en = await fitText({ text: title.en, face: 'en-display', size: 34, color: palette.muted, width: USABLE_W, align: 'centre', dir: 'ltr', lineHeight: 1.2 }, { maxHeight: 90, minSize: 22 });
  const hr = await rule(Math.round(USABLE_W * 0.22), 3, palette.accent);
  const hrW = Math.round(USABLE_W * 0.22);
  const top = SAFE.top + 14;
  let y = top;
  const layers = [{ input: mark.data, top: y, left: inSafeX(mark) }];
  y += mark.height + 56;
  layers.push({ input: await shadowOf(ar, { blur: 12, opacity: 0.8 }), top: y + 2, left: inSafeX(ar) }, { input: ar.data, top: y, left: inSafeX(ar) });
  y += ar.height + 20;
  layers.push({ input: hr, top: y, left: inSafeX({ width: hrW }) });
  y += 3 + 20;
  layers.push({ input: en.data, top: y, left: inSafeX(en) });
  const buffer = await clear().composite(layers).png().toBuffer();
  return { buffer, bounds: await renderedContentBounds(buffer), bottom: y + en.height };
}

/**
 * Height of a one-line block and the step per extra line at this size. Pango scales line_height by
 * the font's own leading (Amiri's is large), so a line count cannot be read off size x lineHeight.
 */
async function lineMetrics(size, lineHeight) {
  const h = async (t) => (await text({ text: t, face: 'ar-display', size, lineHeight })).height;
  const [one, two] = [await h('ال'), await h('ال\nال')];
  return { first: one, pitch: two - one };
}

/**
 * One caption: the Arabic line, fitted into the safe width, centred vertically around `centreY`.
 * Refuses a line that would need more than `maxLines` lines at the smallest size.
 */
export async function captionLayer(ar, { n = 0, centreY = 1000, size = 78, minSize = 52, maxLines = 3, lineHeight = 0.72, palette = PALETTE.north } = {}) {
  const img = await fitText(
    { text: isolateRuns(ar), face: 'ar-display', size, color: palette.fg, width: USABLE_W, align: 'centre', lineHeight },
    { maxHeight: (({ first, pitch }) => first + pitch * (maxLines - 1) + 6)(await lineMetrics(size, lineHeight)), minSize },
  );
  const m = await lineMetrics(img.size, lineHeight);
  const lines = 1 + Math.max(0, Math.round((img.height - m.first) / m.pitch));
  if (lines > maxLines) throw new Error(`caption ${n}: needs ${lines} lines at ${img.size}px; shorten line ${n}`);
  const top = Math.round(centreY - img.height / 2);
  const rail = await rule(Math.round(USABLE_W * 0.14), 3, palette.accent);
  const railW = Math.round(USABLE_W * 0.14);
  const layers = [
    { input: await shadowOf(img, { blur: 14, opacity: 0.85 }), top: top + 3, left: inSafeX(img) },
    { input: img.data, top, left: inSafeX(img) },
    { input: rail, top: top - 36, left: inSafeX({ width: railW }) },
  ];
  const buffer = await clear().composite(layers).png().toBuffer();
  return { buffer, bounds: await renderedContentBounds(buffer), size: img.size, lines };
}

/** Throws unless `bounds` sits inside the safe area. */
export function assertInSafeArea(label, bounds) {
  const fit = contentFitsSafeArea(bounds, SAFE, [REEL.w, REEL.h]);
  if (!fit.valid) throw new Error(`${label} leaves the safe area: ${fit.errors.join('; ')}`);
}

/**
 * The end card: the brand CTA with an explicit broker line. Never called with neither a listing
 * nor licenceLines (that path prints the {{AD_LICENCE}} placeholder).
 */
export async function endCard(policy) {
  const licenceLines = {
    ar: isolateRuns(`${policy.brokerLead.ar} ${policy.brokerPhrase.ar}`),
    en: `${policy.brokerLead.en} ${policy.brokerPhrase.en}`.replace(/\((FAL) (\d+)\)/, '($1\u00A0$2)'),
  };
  const buffer = await ctaCard(REEL.w, REEL.h, { licenceLines });
  return { buffer, licenceLines };
}

export { C };
