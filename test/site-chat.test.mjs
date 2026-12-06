/**
 * The website chat (the concierge: chat + browser call), checked over the BUILT site (dist/), in whichever state
 * src/data/site.json → concierge.enabled puts it. Hidden (false, 5 Dec 2026 until T28 moves it to the new brain): no
 * page carries the panel, the "Concierge" pill or an "Ask Dana" trigger, no page loads the chat's script, and every
 * page keeps the WhatsApp button on its own, raised above the cookie sheet on phones as the cluster is. Shown (true):
 * the home pages carry the panel and load the chat's script.
 *
 *   npm run build && node --test test/site-chat.test.mjs      (or: npm run test:dist)
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
assert.ok(existsSync(path.join(dist, 'index.html')), `dist/ is missing — run \`npm run build\` first (looked in ${dist})`);

const chatOn = JSON.parse(readFileSync(path.join(root, 'src/data/site.json'), 'utf8')).concierge?.enabled !== false;

function* files(dir, ext) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* files(p, ext);
    else if (e.name.endsWith(ext)) yield p;
  }
}
const pages = [...files(dist, '.html')].map((file) => ({ route: '/' + path.relative(dist, file), html: readFileSync(file, 'utf8') }));
// Pages built on the site layout (Base.astro) are the ones with the cookie sheet; the dashboard and redirects are not.
const sitePages = pages.filter((p) => p.html.includes('data-consent'));
const css = [...files(dist, '.css')].map((f) => readFileSync(f, 'utf8')).join('\n');

// The JS a page loads: its module scripts, plus every chunk they import (static or dynamic), followed through dist/_astro.
const astro = path.join(dist, '_astro');
const chunks = new Map();
const chunk = (f) => chunks.get(f) ?? chunks.set(f, readFileSync(path.join(astro, f), 'utf8')).get(f);
function loadedScripts(html) {
  const seen = new Set();
  const queue = [...html.matchAll(/<script\b[^>]*\bsrc="\/_astro\/([\w.-]+\.js)"/g)].map((m) => m[1]);
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue;
    seen.add(f);
    // (a "./x.js" string in vendor code that is not a built chunk is not an import: skip it)
    for (const m of chunk(f).matchAll(/["'`]\.\/([\w.-]+\.js)["'`]/g)) if (existsSync(path.join(astro, m[1]))) queue.push(m[1]);
  }
  return [...seen];
}
// The chat's controller (src/components/concierge/client.ts) is the only code that sets window.__bonaConcierge.
const CONTROLLER = '__bonaConcierge';

test('the site layout pages were found (en and ar)', () => {
  assert.ok(sitePages.length > 20, `${sitePages.length} pages with the site layout`);
  for (const r of ['/index.html', '/ar/index.html', '/contact/index.html', '/ar/contact/index.html']) {
    assert.ok(sitePages.some((p) => p.route === r), r);
  }
});

test('hidden: no page carries the chat panel, the Concierge pill or an "Ask Dana" trigger', { skip: chatOn && 'chat switched on in site.json' }, () => {
  for (const { route, html } of pages) {
    assert.doesNotMatch(html, /\bdata-concierge/, `${route}: no concierge root or trigger`);
    assert.doesNotMatch(html, /\bcg-(?:pill|panel|cluster)\b/, `${route}: no pill, panel or cluster`);
    assert.doesNotMatch(html, /id="concierge-panel"/, `${route}: no panel`);
  }
});

test('hidden: no page loads the chat script (the concierge controller and the call SDK it pulls in)', { skip: chatOn && 'chat switched on in site.json' }, () => {
  for (const { route, html } of sitePages) {
    const scripts = loadedScripts(html);
    assert.ok(scripts.length > 0, `${route}: loads the site's own scripts`);
    for (const f of scripts) assert.ok(!chunk(f).includes(CONTROLLER), `${route}: loads the chat controller (${f})`);
  }
  for (const { route, html } of pages) assert.ok(!html.includes(CONTROLLER), `${route}: chat controller inlined`);
});

test('hidden: every site page keeps one WhatsApp button, floating on its own above the cookie sheet', { skip: chatOn && 'chat switched on in site.json' }, () => {
  for (const { route, html } of sitePages) {
    const floats = [...html.matchAll(/<a [^>]*data-cta="float_whatsapp"[^>]*>/g)].map((m) => m[0]);
    assert.equal(floats.length, 1, `${route}: one WhatsApp float`);
    assert.match(floats[0], /href="https:\/\/wa\.me\/966576267694/, `${route}: to the Bona number`);
    assert.match(floats[0], /class="[^"]*\bwa-float\b[^"]*\bfixed\b/, `${route}: the standalone float`);
  }
  // Below 768px the open cookie sheet spans the width; the float rises by its height (--consent-lift), like .cg-cluster.
  assert.match(css, /\.wa-float\{bottom:calc\(1\.25rem \+ var\(--consent-lift,\s*0(?:px)?\)\)/, 'the float rises with the cookie sheet');
});

test('shown: the home pages carry the chat panel and its config, and load the chat script', { skip: !chatOn && 'chat switched off in site.json' }, () => {
  for (const r of ['/index.html', '/ar/index.html']) {
    const html = pages.find((p) => p.route === r)?.html ?? '';
    assert.match(html, /data-concierge data-config="/, `${r}: concierge root`);
    assert.match(html, /id="concierge-panel"/, `${r}: panel`);
    assert.ok(loadedScripts(html).some((f) => chunk(f).includes(CONTROLLER)), `${r}: chat controller script`);
  }
});
