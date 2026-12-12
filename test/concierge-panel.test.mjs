/**
 * The concierge panel on the BUILT site (dist/), while site.json shows the chat (concierge.enabled). Under the panel
 * head: Bona's phone line (a tel: link), and, while site.json concierge.webCall is on, the hidden "Talk to our AI now"
 * button the client shows once the API says a call can start (the website voice call, design 2026-12-12), with the
 * call view that replaces the chat during a call. The panel is nameless, and no page or script asks for Retell or
 * LiveKit, or opens a data channel. While the chat is hidden these skip (scripts/test/concierge-call-link.test.mjs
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
const talkOn = shown && site.concierge?.webCall === true;
const skipTalk = !talkOn && 'the talk button is off (site.json concierge.webCall) or the chat is hidden';
const NAME_RE = /(?<![\p{L}])(?:dana|دانة)(?![\p{L}])/iu;
const decode = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
const page = (rel) => readFileSync(path.join(dist, rel), 'utf8');
const HOMES = [['en', 'index.html'], ['ar', 'ar/index.html']];
const text = (html) => decode(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
const panelOf = (html) => html.match(/<section id="concierge-panel"[\s\S]*?<\/section>/)?.[0] ?? '';

function* files(dir, ext) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* files(p, ext);
    else if (e.name.endsWith(ext)) yield p;
  }
}

test('the home pages carry the chat panel with a call bar (tel: link to site.phone, the number written out) and no old call pane or tabs', { skip }, () => {
  for (const [locale, rel] of HOMES) {
    const html = page(rel);
    const panel = panelOf(html);
    assert.ok(panel, `${locale}: the panel`);
    const link = panel.match(/<a [^>]*data-cta="concierge_tel"[^>]*>([\s\S]*?)<\/a>/);
    assert.ok(link, `${locale}: the call bar`);
    assert.equal((panel.match(/data-cta="concierge_tel"/g) ?? []).length, 1, `${locale}: one call bar`);
    assert.ok(link[0].includes(`href="tel:${site.phone.e164}"`), `${locale}: tel:${site.phone.e164}`);
    const label = link[1].match(/class="cg-call-label"[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? '';
    assert.equal(decode(label).trim(), locale === 'ar' ? 'اتصل بمساعدتنا الذكية' : 'Call our AI assistant');
    assert.ok(decode(link[1].replace(/<[^>]*>/g, '')).includes(site.phone.display), `${locale}: the number written out`);
    for (const gone of ['cg-pane-call', 'data-cg-tab', 'role="tablist"', 'data-cg-mentioned', 'data-cg-captions', 'data-cg-call-start']) assert.equal(html.includes(gone), false, `${locale}: ${gone}`);
  }
});

test('the talk button: hidden in the built page, above the phone line, which carries the "or call" line', { skip: skipTalk }, () => {
  for (const [locale, rel] of HOMES) {
    const panel = panelOf(page(rel));
    const talk = panel.match(/<button [^>]*data-cg-talk[^>]*>([\s\S]*?)<\/button>/);
    assert.ok(talk, `${locale}: the talk button`);
    const open = talk[0].match(/^<button [^>]*>/)[0];
    assert.match(open, /type="button"/);
    assert.match(open, /\shidden[\s>]/, `${locale}: hidden until the API says yes`);
    assert.match(open, /data-cta="concierge_webcall"/);
    assert.equal(text(talk[1].match(/class="cg-call-label"[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? ''), locale === 'ar' ? 'تحدّث مع مساعدتنا الآن' : 'Talk to our AI now');
    assert.equal(text(talk[1].match(/class="cg-call-note"[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? ''), locale === 'ar' ? 'من متصفحك' : 'in your browser');
    const link = panel.match(/<a [^>]*data-cta="concierge_tel"[^>]*>([\s\S]*?)<\/a>/);
    assert.ok(panel.indexOf(talk[0]) < panel.indexOf(link[0]), `${locale}: the talk button comes first`);
    // <span class="cg-call-or">or call <span dir="ltr">+966 …</span></span>
    const or = link[1].match(/<span class="cg-call-or"[^>]*>([\s\S]*?<\/span>)\s*<\/span>/)?.[1] ?? '';
    assert.equal(text(or), `${locale === 'ar' ? 'أو اتصل على' : 'or call'} ${site.phone.display}`, `${locale}: the "or call" line`);
  }
});

test('the call view: hidden, a live status, a timer, Mute (a toggle), End, the cards and the phone number when it fails', { skip: skipTalk }, () => {
  for (const [locale, rel] of HOMES) {
    const panel = panelOf(page(rel));
    const at = panel.search(/<div [^>]*data-cg-callview/);
    assert.ok(at > panel.indexOf('id="cg-pane-chat"'), `${locale}: the call view, after the chat pane`);
    const view = panel.slice(at);
    assert.match(view.match(/^<div [^>]*>/)[0], /\shidden[\s>]/, `${locale}: hidden`);
    assert.match(view, /<p [^>]*role="status"[^>]*data-cg-call-announce|<p [^>]*data-cg-call-announce[^>]*role="status"/, `${locale}: the live region`);
    const mute = view.match(/<button [^>]*data-cg-mute[^>]*>([\s\S]*?)<\/button>/);
    assert.ok(mute && /aria-pressed="false"/.test(mute[0]), `${locale}: Mute with aria-pressed`);
    assert.equal(text(mute[1]), locale === 'ar' ? 'كتم' : 'Mute');
    const end = view.match(/<button [^>]*data-cg-end[^>]*>([\s\S]*?)<\/button>/);
    assert.equal(text(end?.[1] ?? ''), locale === 'ar' ? 'إنهاء المكالمة' : 'End call');
    assert.match(view, /data-cg-call-cards/);
    const error = view.match(/<p [^>]*data-cg-call-error[\s\S]*?<\/p>/)?.[0] ?? '';
    assert.ok(error.includes(`href="tel:${site.phone.e164}"`) && error.includes('data-cta="concierge_webcall_tel"'), `${locale}: the phone number in the error line`);
    const status = view.match(/<p [^>]*data-cg-call-status[^>]*>/)?.[0] ?? '';
    for (const [state, en, ar] of [['connecting', 'Connecting…', 'جارٍ الاتصال…'], ['live', 'Listening', 'أسمعك'], ['speaking', 'Speaking', 'أتكلم'], ['ended', 'Call ended', 'انتهت المكالمة']]) {
      assert.ok(decode(status).includes(`data-${state}="${locale === 'ar' ? ar : en}"`), `${locale}: data-${state}`);
    }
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
    assert.equal(cfg.webCall, site.concierge.webCall === true, `${locale}: webCall follows site.json`);
    assert.equal('micDenied' in cfg.strings || 'callFailed' in cfg.strings || 'callUnsupported' in cfg.strings, false, `${locale}: no old call strings`);
    const panel = html.match(/<aside class="concierge"[\s\S]*?<\/aside>/)?.[0] ?? '';
    assert.doesNotMatch(decode(panel), NAME_RE, `${locale}: the panel markup`);
  }
});

test('no built page\'s Content-Security-Policy allows, and no built script loads, Retell or LiveKit; no script opens a data channel', { skip }, () => {
  // (The owner's dashboard page still links to Retell's console: the WhatsApp legacy agent runs there until T27.)
  let pages = 0;
  for (const file of files(dist, '.html')) {
    const csp = readFileSync(file, 'utf8').match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1];
    if (!csp) continue;
    pages += 1;
    assert.doesNotMatch(decode(csp), /retellai|livekit/i, path.relative(dist, file));
  }
  assert.ok(pages > 100, `the policy is on the pages (${pages})`);
  let controller = 0;
  for (const file of files(dist, '.js')) {
    const js = readFileSync(file, 'utf8');
    assert.doesNotMatch(js, /retellai|livekit|retell-client/i, path.relative(dist, file));
    assert.doesNotMatch(js, /createDataChannel/, path.relative(dist, file));
    if (js.includes('__bonaConcierge')) {
      controller += 1;
      if (talkOn) assert.ok(js.includes('/v1/call/start') && js.includes('/v1/call/status'), `${path.relative(dist, file)}: the call routes`);
      assert.doesNotMatch(js, /\/v1\/call\/token|Authorization/, path.relative(dist, file));
    }
  }
  assert.ok(controller >= 1, 'the chat controller script is built');
});
