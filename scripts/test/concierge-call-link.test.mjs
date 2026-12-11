// T28 (PLAN T28 PR-W): the concierge panel's Call tab (a browser voice call on Retell) is gone. The panel is the chat
// alone, with a "Call us" link to Bona's phone line (tel: site.phone.e164, data-cta concierge_tel), and nothing on the
// site loads or allows Retell or LiveKit any more. Source-level, so it runs whether the chat is shown or hidden
// (site.json concierge.enabled); test/concierge-panel.test.mjs checks the built pages when it is shown.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const root = new URL('../../', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, root), 'utf8');
const exists = (rel) => fs.existsSync(new URL(rel, root));
const site = JSON.parse(read('src/data/site.json'));
const NAME_RE = /(?<![\p{L}])(?:dana|دانة)(?![\p{L}])/iu;
const CONCIERGE_DIR = 'src/components/concierge/';
const conciergeFiles = () => fs.readdirSync(new URL(CONCIERGE_DIR, root)).map((f) => `${CONCIERGE_DIR}${f}`);

/** The `ui` strings of src/lib/i18n.ts whose key starts with `concierge`: { key: [en, ar] }. */
function conciergeStrings() {
  const src = read('src/lib/i18n.ts');
  const out = {};
  for (const m of src.matchAll(/^\s*(concierge\w+):\s*s\((['"])((?:\\.|(?!\2).)*)\2,\s*(['"])((?:\\.|(?!\4).)*)\4\)/gm)) out[m[1]] = [m[3], m[5]];
  return out;
}

test('the Retell browser SDK is gone: not a dependency, not in the lock file, not imported by the concierge', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const deps of [pkg.dependencies ?? {}, pkg.devDependencies ?? {}]) assert.equal(Object.keys(deps).some((d) => /retell/i.test(d)), false);
  assert.doesNotMatch(read('package-lock.json'), /retell/i, 'package-lock.json');
  assert.equal(exists(`${CONCIERGE_DIR}call.ts`), false, 'call.ts is deleted');
  for (const f of conciergeFiles()) assert.doesNotMatch(read(f), /retell|livekit|CallSession|\/v1\/call\//i, f);
});

test('the Content-Security-Policy no longer allows Retell or LiveKit', () => {
  const head = read('src/components/seo/Head.astro');
  assert.doesNotMatch(head, /retellai|livekit/i);
  assert.match(head, /connect-src 'self'/, 'the policy itself stays');
});

test('the panel is the chat alone: no tablist, no call pane, no call controls; a call bar (tel: link to site.phone) right under the panel head', () => {
  const panel = read(`${CONCIERGE_DIR}Concierge.astro`);
  for (const gone of ['role="tablist"', 'role="tab"', 'data-cg-tab', 'cg-pane-call', 'data-cg-call', 'data-cg-mute', 'data-cg-end', 'data-cg-mentioned', 'data-cg-captions', 'data-cg-timer']) {
    assert.equal(panel.includes(gone), false, gone);
  }
  // Owner 11 Dec 2026: a clear call button in the chat, not a small link. It sits between the head and the chat pane, so
  // it never scrolls away, and it writes the number out (a visitor on a computer dials it from a phone).
  const bar = panel.match(/<\/header>([\s\S]*?)<div id="cg-pane-chat"/)?.[1] ?? '';
  const link = bar.match(/<a [^>]*data-cta="concierge_tel"[^>]*>[\s\S]*?<\/a>/)?.[0] ?? '';
  assert.ok(link, 'a link with data-cta="concierge_tel" between the panel head and the chat pane');
  assert.equal((panel.match(/data-cta="concierge_tel"/g) ?? []).length, 1, 'one call link');
  assert.ok(link.includes('href={`tel:${site.phone.e164}`}'), 'its href is tel: site.phone.e164');
  assert.ok(link.includes('t(ui.conciergeCallUs, locale)'), 'its label is conciergeCallUs');
  assert.ok(link.includes('{site.phone.display}') && link.includes('t(ui.conciergeCallUsNote, locale)'), 'the number and the 24/7 note');
  assert.match(site.phone.e164, /^\+9665\d{8}$/);
  assert.ok(panel.includes('t(ui.conciergeAiNote, locale)'), 'the chat says it is an AI assistant');
  assert.equal(panel.includes('role="tabpanel"'), false);
});

test('i18n: the call bar in both languages, the voice-call strings gone, the AI note the D3 copy', () => {
  const ui = conciergeStrings();
  assert.deepEqual(ui.conciergeCallUs, ['Call our AI assistant', 'اتصل بمساعدتنا الذكية']);
  assert.deepEqual(ui.conciergeCallUsNote, ['answers 24/7', 'ترد على مدار الساعة']);
  for (const k of Object.keys(ui)) {
    assert.doesNotMatch(k, /^concierge(?:Tab|Tabs|TabChat|TabCall|Call(?!Us)\w*|MicDenied)$/, `${k} belongs to the voice call`);
  }
  assert.deepEqual(ui.conciergeAiNote, ['This is Bona’s AI assistant. Conversations may be stored for quality.', 'هذه مساعدة بونا الذكية، وتعمل بالذكاء الاصطناعي. قد تُحفظ المحادثات لأغراض الجودة.']);
});

test('nameless: site.json concierge.name and every concierge string say Bona’s AI assistant, never a personal name', () => {
  assert.deepEqual(site.concierge.name, { en: 'Bona’s AI assistant', ar: 'مساعدة بونا الذكية' });
  const ui = conciergeStrings();
  assert.ok(Object.keys(ui).length >= 20, `found the concierge strings (${Object.keys(ui).length})`);
  for (const [k, [en, ar]] of Object.entries(ui)) {
    assert.doesNotMatch(en, NAME_RE, `${k} (en)`);
    assert.doesNotMatch(ar, NAME_RE, `${k} (ar)`);
  }
  assert.doesNotMatch(read(`${CONCIERGE_DIR}Concierge.astro`), NAME_RE);
});
