/**
 * T28 (PLAN T28 PR-W): the concierge panel on the BUILT site (dist/), while site.json shows the chat
 * (concierge.enabled). The panel is the chat alone, with a "Call us" link to Bona's phone line; it is nameless; and no
 * page or script asks for Retell or LiveKit. While the chat is hidden these skip (scripts/test/concierge-call-link.test.mjs
 * checks the source either way).
 *
 *   npm run build && node --test test/concierge-panel.test.mjs      (or: npm run test:dist)
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
assert.ok(existsSync(path.join(dist, 'index.html')), `dist/ is missing — run \`npm run build\` first (looked in ${dist})`);

const site = JSON.parse(readFileSync(path.join(root, 'src/data/site.json'), 'utf8'));
const shown = site.concierge?.enabled !== false;
const skip = !shown && 'the chat is hidden (site.json concierge.enabled false)';
const NAME_RE = /(?<![\p{L}])(?:dana|دانة)(?![\p{L}])/iu;
const decode = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
const page = (rel) => readFileSync(path.join(dist, rel), 'utf8');
const HOMES = [['en', 'index.html'], ['ar', 'ar/index.html']];

function* files(dir, ext) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* files(p, ext);
    else if (e.name.endsWith(ext)) yield p;
  }
}

test('the home pages carry the chat panel with a call bar (tel: link to site.phone, the number written out) and no call pane or tabs', { skip }, () => {
  for (const [locale, rel] of HOMES) {
    const html = page(rel);
    const panel = html.match(/<section id="concierge-panel"[\s\S]*?<\/section>/)?.[0] ?? '';
    assert.ok(panel, `${locale}: the panel`);
    const link = panel.match(/<a [^>]*data-cta="concierge_tel"[^>]*>([\s\S]*?)<\/a>/);
    assert.ok(link, `${locale}: the call bar`);
    assert.ok(link[0].includes(`href="tel:${site.phone.e164}"`), `${locale}: tel:${site.phone.e164}`);
    const label = link[1].match(/class="cg-call-label"[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? '';
    assert.equal(decode(label).trim(), locale === 'ar' ? 'اتصل بمساعدتنا الذكية' : 'Call our AI assistant');
    assert.ok(decode(link[1].replace(/<[^>]*>/g, '')).includes(site.phone.display), `${locale}: the number written out`);
    for (const gone of ['cg-pane-call', 'data-cg-tab', 'role="tablist"', 'data-cg-call', 'data-cg-mute']) assert.equal(html.includes(gone), false, `${locale}: ${gone}`);
  }
});

test('the panel is nameless: its data-config name is site.json concierge.name, and no name appears in it', { skip }, () => {
  for (const [locale, rel] of HOMES) {
    const html = page(rel);
    const raw = html.match(/data-concierge data-config="([^"]*)"/)?.[1];
    assert.ok(raw, `${locale}: the panel config`);
    const cfg = JSON.parse(decode(raw));
    assert.equal(cfg.name, site.concierge.name[locale]);
    assert.doesNotMatch(cfg.name, NAME_RE);
    assert.equal('micDenied' in cfg.strings || 'callFailed' in cfg.strings || 'callUnsupported' in cfg.strings, false, `${locale}: no call strings`);
    const panel = html.match(/<aside class="concierge"[\s\S]*?<\/aside>/)?.[0] ?? '';
    assert.doesNotMatch(decode(panel), NAME_RE, `${locale}: the panel markup`);
  }
});

test('no built page\'s Content-Security-Policy allows, and no built script loads, Retell or LiveKit', { skip }, () => {
  // (The owner's dashboard page still links to Retell's console: the WhatsApp legacy agent runs there until T27.)
  let pages = 0;
  for (const file of files(dist, '.html')) {
    const csp = readFileSync(file, 'utf8').match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1];
    if (!csp) continue;
    pages += 1;
    assert.doesNotMatch(decode(csp), /retellai|livekit/i, path.relative(dist, file));
  }
  assert.ok(pages > 100, `the policy is on the pages (${pages})`);
  for (const file of files(dist, '.js')) assert.doesNotMatch(readFileSync(file, 'utf8'), /retellai|livekit|retell-client/i, path.relative(dist, file));
});
