// The concierge panel's call bar and the website voice call. T28 (PLAN T28 PR-W) took the old Retell browser call off
// the panel; the website voice call (design 2026-12-12) brings a browser call back on plain WebRTC to Bona's own API:
// no SDK, no data channel, no key in the browser. Under the panel head there is one bar: Bona's phone line (tel:
// site.phone.e164, data-cta concierge_tel), which turns into the small "or call …" line under a "Talk to our AI now"
// button while the API says a call can start (POST /v1/call/status). Nothing on the site loads or allows Retell or
// LiveKit. Source-level, so it runs whether the chat is shown or hidden (site.json concierge.enabled);
// test/concierge-panel.test.mjs checks the built pages when it is shown.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const root = new URL('../../', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, root), 'utf8');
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

/** The body of method `name` in a TypeScript class source: from its signature to the next member at the same indent. */
function method(src, name) {
  const start = src.search(new RegExp(`\\n  (?:private |public )?(?:async )?${name}\\(`));
  assert.ok(start >= 0, `${name}() is there`);
  const rest = src.slice(start + 1);
  const end = rest.slice(1).search(/\n  (?:private |public |static |get |set )?(?:async )?\w+\(.*\)\s*(?::[^{]*)?\{\n/);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

test('the Retell browser SDK stays gone: not a dependency, not in the lock file, not used by the concierge', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const deps of [pkg.dependencies ?? {}, pkg.devDependencies ?? {}]) assert.equal(Object.keys(deps).some((d) => /retell|livekit/i.test(d)), false);
  assert.doesNotMatch(read('package-lock.json'), /retell/i, 'package-lock.json');
  for (const f of conciergeFiles()) {
    assert.doesNotMatch(read(f), /retell|livekit/i, f);
    // The dead Retell web-call route: the website call starts on /v1/call/start.
    assert.doesNotMatch(read(f), /\/v1\/call\/token/, f);
  }
});

test('call.ts is a plain WebRTC call to Bona’s API: audio only, no data channel, no key, no SDK', () => {
  const call = read(`${CONCIERGE_DIR}call.ts`);
  // Only the concierge's own modules: no SDK, nothing loaded at runtime.
  for (const m of call.matchAll(/^import [^;]*from '([^']+)';/gm)) assert.match(m[1], /^\.\//, `imports ${m[1]}`);
  assert.doesNotMatch(call, /\bimport\(/, 'no lazy import');
  assert.match(call, /getUserMedia\(\{ audio: \{ echoCancellation: true, noiseSuppression: true, autoGainControl: true \} \}\)/);
  assert.match(call, /new RTCPeerConnection\(\)/);
  assert.match(call, /\.addTransceiver\(track, \{ direction: 'sendrecv'/);
  // The browser sends no events to the model: every control is on the API's sideband (design §2).
  for (const f of conciergeFiles()) assert.doesNotMatch(read(f), /createDataChannel|ondatachannel/, f);
  // Never a key in the browser, not even a short-lived one, and no direct line to OpenAI.
  for (const f of conciergeFiles()) assert.doesNotMatch(read(f), /Authorization|Bearer |\bsk-[A-Za-z0-9]|client_secret|api\.openai\.com/i, f);
  assert.match(call, /postJson<CallStartResponse>\(apiBase, '\/v1\/call\/start', \{ sdp, locale, page, attr: visitorAttr\(\) \}/);
  assert.match(call, /setRemoteDescription\(\{ type: 'answer', sdp: res\.sdp \}\)/);
  // The peer connection does not notice a server hang-up: the context poll does (`ended: true`).
  assert.match(call, /getJson<CallContextResponse>\(this\.apiBase, `\/v1\/call\/\$\{encodeURIComponent\(id\)\}\/context`/);
  assert.match(call, /ctx\?\.ended === true/);
  assert.match(call, /POLL_MS = 2000/);
  // End tells the API at once, so billing stops (a closed peer connection takes long to be noticed).
  assert.match(call, /postKeepalive\(this\.apiBase, '\/v1\/call\/end', \{ callId \}\)/);
  // A busy API (503) is told apart from a failure.
  assert.match(call, /statusOf\(err\) === 503 \? 'busy' : 'failed'/);
});

test('call.ts waits longer for /v1/call/start than the API waits on OpenAI (review 148 #1)', () => {
  const call = read(`${CONCIERGE_DIR}call.ts`);
  const page = Number(call.match(/^const START_TIMEOUT_MS = (\d+);/m)?.[1]);
  const api = Number(read('services/api/lib/webcall.mjs').match(/^export const START_TIMEOUT_MS = ([\d_]+);/m)?.[1]?.replace(/_/g, ''));
  assert.equal(page, 20000);
  assert.ok(Number.isFinite(api) && api > 0, 'the API\'s OpenAI timeout was found');
  // A page that gave up first left a call at OpenAI that greeted nobody (it had no callId to end it with).
  assert.ok(page >= api + 5000, `the page waits ${page} ms, the API ${api} ms`);
  assert.match(call, /'\/v1\/call\/start', \{[^}]*\}, START_TIMEOUT_MS\)/);
});

test('call.ts ends the call when the audio path is lost: failed (or closed) at once, disconnected after a 5 s grace (review r1 #1)', () => {
  const call = read(`${CONCIERGE_DIR}call.ts`);
  assert.match(call, /const DISCONNECT_GRACE_MS = 5000;/);
  const on = call.match(/private onConnection\(state: RTCPeerConnectionState\) \{[\s\S]*?\n  \}\n/)?.[0] ?? '';
  assert.ok(on, 'onConnection()');
  // 'disconnected' often heals by itself (a Wi-Fi blip): wait, then end the call if it did not come back.
  const disc = on.match(/state === 'disconnected'[\s\S]*?\n    \}/)?.[0] ?? '';
  assert.ok(disc, 'a disconnected branch');
  assert.match(disc, /this\.dropTimer = window\.setTimeout\(/);
  assert.match(disc, /DISCONNECT_GRACE_MS\)/);
  assert.match(disc, /this\.lost\(\)/);
  assert.match(on, /state === 'failed' \|\| state === 'closed'\) \{\s*this\.lost\(\);/);
  // Back to connected: the grace timer is off. The teardown clears it too.
  const conn = on.match(/if \(state === 'connected'\) \{[\s\S]*?\n    \}/)?.[0] ?? '';
  assert.match(conn, /clearTimeout\(this\.dropTimer\); this\.dropTimer = 0;/);
  const teardown = call.match(/private teardown\(\) \{[\s\S]*?\n  \}\n/)?.[0] ?? '';
  assert.match(teardown, /clearTimeout\(this\.dropTimer\); this\.dropTimer = 0;/);
  // A call that ran has ended (the API is told, so billing stops); one that never connected failed.
  const lost = call.match(/private lost\(\) \{[\s\S]*?\n  \}\n/)?.[0] ?? '';
  assert.match(lost, /if \(this\.state\.startedAt\) this\.finish\('ended'\);\s*else this\.finish\('error', 'failed'\);/);
  // The poll guard stays: no word from the API past the cap plus GRACE_S ends it too.
  assert.match(call, /this\.state\.maxSeconds \+ GRACE_S\) \* 1000/);
});

test('api.ts: getJson for the call context, the call types, and a keepalive POST for /v1/call/end', () => {
  const api = read(`${CONCIERGE_DIR}api.ts`);
  assert.match(api, /export function getJson<T>\(base: string, path: string, timeoutMs = \d+\): Promise<T>/);
  assert.match(api, /export interface CallStatusResponse \{ available: boolean \}/);
  assert.match(api, /export interface CallStartResponse \{ sdp: string; callId: string; maxSeconds: number \}/);
  assert.match(api, /export interface CallContextResponse \{ listings\?: Card\[\]; updatedAt\?: string; ended\?: boolean \}/);
  // A JSON beacon to the API's origin is preflighted with credentials and never sent (Chrome 158, 12 Dec 2026):
  // the call's End goes out as a keepalive fetch without credentials.
  const keep = api.match(/export function postKeepalive\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(keep, 'postKeepalive()');
  assert.match(keep, /keepalive: true/);
  assert.match(keep, /credentials: 'omit'/);
  // text/plain: a CORS simple request, so no preflight can stop the keepalive POST of a closing tab.
  assert.match(keep, /'content-type': 'text\/plain;charset=UTF-8'/);
});

test('the Content-Security-Policy does not allow Retell or LiveKit, and needs nothing new for the call', () => {
  const head = read('src/components/seo/Head.astro');
  assert.doesNotMatch(head, /retellai|livekit|openai/i);
  assert.match(head, /connect-src 'self'/, 'the policy itself stays');
});

test('the panel: one bar under the head (the talk button, then Bona’s phone line), the chat, then the call view', () => {
  const panel = read(`${CONCIERGE_DIR}Concierge.astro`);
  for (const gone of ['role="tablist"', 'role="tab"', 'role="tabpanel"', 'data-cg-tab', 'cg-pane-call', 'data-cg-mentioned', 'data-cg-captions', 'data-cg-call-start']) {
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
  // Owner 12 Dec 2026: with the talk button shown, the same link is its second line, "or call +966 …".
  assert.match(link, /t\(ui\.conciergeOrCall, locale\)\}?\s*<span dir="ltr">\{site\.phone\.display\}<\/span>/, 'the "or call" line writes the number out');
  assert.match(site.phone.e164, /^\+9665\d{8}$/);

  const talk = bar.match(/<button [^>]*data-cg-talk[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';
  assert.ok(talk, 'the talk button sits in the bar');
  assert.ok(bar.indexOf(talk) < bar.indexOf(link), 'above the phone line');
  const open = talk.match(/^<button [^>]*>/)[0];
  assert.match(open, /type="button"/);
  assert.match(open, /\shidden[\s>]/, 'hidden until the API says a call can start');
  assert.match(open, /data-cta="concierge_webcall"/);
  assert.ok(talk.includes('t(ui.conciergeTalkNow, locale)') && talk.includes('t(ui.conciergeTalkNote, locale)'), 'its label and note');
  assert.match(bar, /\{webCall && \(/, 'site.json concierge.webCall switches the talk button off');

  // The call view replaces the chat while a call runs: after the chat pane, hidden until then.
  const chatAt = panel.indexOf('<div id="cg-pane-chat"');
  const viewAt = panel.search(/<div [^>]*data-cg-callview/);
  assert.ok(viewAt > chatAt, 'the call view comes after the chat pane');
  const view = panel.slice(viewAt, panel.indexOf('</section>', viewAt));
  assert.match(view.match(/^<div [^>]*>/)[0], /\shidden[\s>]/, 'hidden until a call starts');
  assert.match(view, /data-cg-call-status/, 'the status line');
  assert.match(view, /role="status"[^>]*data-cg-call-announce|data-cg-call-announce[^>]*role="status"/, 'a live region announces the status');
  assert.match(view, /data-cg-call-timer/, 'the timer');
  const buttons = [...view.matchAll(/<button [^>]*>/g)].map((m) => m[0]);
  const mute = buttons.find((b) => b.includes('data-cg-mute')) ?? '';
  const end = buttons.find((b) => b.includes('data-cg-end')) ?? '';
  const back = buttons.find((b) => b.includes('data-cg-back')) ?? '';
  assert.ok(mute && end && back, 'Mute, End and Back to chat');
  for (const b of buttons) assert.match(b, /type="button"/, b);
  assert.match(mute, /aria-pressed="false"/, 'Mute is a toggle button');
  assert.ok(view.includes('t(ui.conciergeTalkMute, locale)') && view.includes('t(ui.conciergeTalkEnd, locale)') && view.includes('t(ui.conciergeTalkBack, locale)'));
  assert.match(view, /data-cg-call-cards/, 'the homes the AI talks about');
  // When the call cannot start the error line offers the phone number; it is not the bar's link (one concierge_tel).
  const error = view.match(/<p [^>]*data-cg-call-error[\s\S]*?<\/p>/)?.[0] ?? '';
  assert.match(error, /<a [^>]*href=\{`tel:\$\{site\.phone\.e164\}`\}[^>]*data-cta="concierge_webcall_tel"/);
  assert.ok(view.includes('t(ui.conciergeTalkRecordNote, locale)'), 'it says it is an AI and that a text record is kept');

  assert.ok(panel.includes('t(ui.conciergeAiNote, locale)'), 'the chat says it is an AI assistant');
});

test('client.ts: asks the API once per page view before it shows the talk button; closing the panel ends the call', () => {
  const src = read(`${CONCIERGE_DIR}client.ts`);
  const ask = method(src, 'askTalk');
  assert.match(ask, /this\.cfg\.webCall/, 'site.json concierge.webCall');
  assert.match(ask, /browserSupportsCall\(\)/, 'a browser without WebRTC or a microphone API keeps the phone bar');
  assert.match(ask, /postJson<CallStatusResponse>\(this\.cfg\.apiBase, '\/v1\/call\/status', \{\}/);
  assert.match(ask, /available === true/, 'only an explicit yes shows it');
  // Once the panel is shut there is no visible way to stop a call, so closing is what stops it.
  assert.match(method(src, 'setOpen'), /\} else \{\s*(?:\/\/[^\n]*\n\s*)?if \(this\.call\.active\) this\.call\.end\(\);/);
  // Leaving the site (or closing the tab) ends it too; an in-site page swap does not.
  assert.match(method(src, 'dispose'), /this\.call\.dispose\(\);/);
  assert.doesNotMatch(method(src, 'unbind'), /this\.call\.(?:end|dispose)\(/);
});

test('client.ts (phone test 12 Dec): a microphone question still open after 2 s asks the visitor to allow it; after a call a touch screen gets no keyboard', () => {
  const src = read(`${CONCIERGE_DIR}client.ts`);
  assert.match(src, /const PERMISSION_HINT_MS = 2000;/);
  const render = method(src, 'renderCall');
  assert.match(render, /s\.status === 'permission' && was !== 'permission'/, 'armed when the question opens');
  assert.match(render, /window\.setTimeout\([\s\S]*this\.permissionHint = true;[\s\S]*PERMISSION_HINT_MS\)/);
  assert.match(render, /this\.call\.state\.status !== 'permission'\) return;/, 'answered meanwhile: nothing changes');
  assert.match(method(src, 'paintCall'), /s\.status === 'permission' \? \(this\.permissionHint \? 'permission' : 'connecting'\)/);
  assert.match(read(`${CONCIERGE_DIR}Concierge.astro`), /data-permission=\{t\(ui\.conciergeTalkPermission, locale\)\}/);
  assert.match(src, /const touchScreen = \(\) => window\.matchMedia\('\(pointer: coarse\)'\)\.matches;/);
  assert.match(method(src, 'backToChat'), /touchScreen\(\) \? '\[data-cg-panel\]' : '\[data-cg-input\]'/);
});

test('call.ts (phone test 12 Dec): the screen stays on while the call runs, taken again when the page is back, let go at the end', () => {
  const src = read(`${CONCIERGE_DIR}call.ts`);
  const hold = method(src, 'holdScreen');
  assert.match(hold, /navigator\.wakeLock\.request\('screen'\)/);
  assert.match(hold, /'wakeLock' in navigator/, 'a browser without it: the call goes on');
  assert.match(hold, /document\.visibilityState !== 'visible'/);
  assert.match(hold, /if \(!this\.active \|\| this\.screenLock\) \{ void lock\.release\(\)/, 'ended meanwhile: let go at once');
  assert.match(hold, /catch \{/, 'refused: no error');
  const conn = method(src, 'onConnection');
  assert.match(conn, /'connected'[\s\S]*void this\.holdScreen\(\);[\s\S]*addEventListener\('visibilitychange', this\.onVisibility\)/);
  const down = method(src, 'teardown');
  assert.match(down, /removeEventListener\('visibilitychange', this\.onVisibility\)/);
  assert.match(down, /this\.releaseScreen\(\);/);
  assert.match(src, /private readonly onVisibility = \(\) => \{\n    if \(document\.visibilityState === 'visible'\) \{\n      this\.shownAt = Date\.now\(\);\n      void this\.holdScreen\(\);/);
  // A very fast hide and show (review 151 r2 L1): the lock the browser let go of counts as none.
  assert.match(hold, /if \(this\.screenLock\?\.released\) this\.screenLock = null;\n    if \(!this\.active \|\| this\.screenLock/);
});

test('call.ts + client.ts (13 Dec): a call that ended while the screen was off says so and how to call again; End never does', () => {
  const call = read(`${CONCIERGE_DIR}call.ts`);
  assert.match(call, /const BACK_GRACE_MS = 10000;/);
  const fin = method(call, 'finish');
  assert.match(fin, /const hidden = document\.visibilityState === 'hidden' \|\| \(this\.hiddenAt > 0 && Date\.now\(\) - this\.shownAt < BACK_GRACE_MS\);\n    this\.teardown\(\);/, 'read before teardown drops the listener');
  assert.match(fin, /endedHidden: status === 'ended' && !byVisitor && hidden/);
  assert.match(method(call, 'end'), /this\.finish\('ended', null, true, true\)/, 'End (or the panel closing) is the visitor\'s own');
  assert.match(method(call, 'start'), /this\.hiddenAt = 0;\n    this\.shownAt = 0;[\s\S]*endedHidden: false/);
  assert.match(call, /\} else \{\n      this\.hiddenAt = Date\.now\(\);/);
  // Locked during setup (Codex 153 r1 C5), and the last poll's cards kept (C6).
  assert.match(method(call, 'onConnection'), /if \(document\.visibilityState === 'hidden' && !this\.hiddenAt\) this\.hiddenAt = Date\.now\(\);/);
  assert.match(method(call, 'startPolling'), /if \(ctx\?\.ended === true\) \{ if \(ctx\.listings !== undefined\) this\.state\.cards = cards; this\.finish\('ended', null, false\); return; \}/);
  const client = read(`${CONCIERGE_DIR}client.ts`);
  assert.match(method(client, 'afterCall'), /this\.endNotes\[s\.endedHidden \? 'endedHidden' : 'ended'\]/);
  assert.match(method(client, 'paintCall'), /s\.status === 'ended' && s\.endedHidden \? 'endedHidden' : s\.status/);
  assert.match(read(`${CONCIERGE_DIR}Concierge.astro`), /data-ended-hidden=\{t\(ui\.conciergeTalkEndedHidden, locale\)\}/);
});

test('client.ts (review 148 #8): a call that ends during an in-site page swap still leaves its "Call ended" note', () => {
  const client = read(`${CONCIERGE_DIR}client.ts`);
  // The notes are read from the call view at bind, so afterCall needs no bound page (between astro:before-swap and
  // astro:page-load the root is null and every this.q() is null).
  assert.match(method(client, 'bind'), /const status = this\.q\('\[data-cg-call-status\]'\);\n\s*this\.endNotes = \{ ended: status\?\.dataset\.ended, endedHidden: status\?\.dataset\.endedHidden \};/);
  const after = method(client, 'afterCall');
  assert.match(after, /const ended = this\.endNotes\[/);
  assert.doesNotMatch(after, /this\.q\('\[data-cg-call-status\]'\)/, 'not read from the page, which may be mid-swap');
  // push() keeps the note and the cards in the stored chat even with no log on the page; the next bind shows them.
  assert.match(method(client, 'push'), /this\.chat\.items\.push\(item\);\n\s*this\.persistChat\(\);/);
  const panel = read(`${CONCIERGE_DIR}Concierge.astro`);
  assert.match(panel, /data-cg-call-status[\s\S]*?data-ended=\{t\(ui\.conciergeTalkEnded, locale\)\}/);
});

test('client.ts (review 148 #9): the live region is written after the call view is shown, so "Connecting…" is read out', () => {
  const client = read(`${CONCIERGE_DIR}client.ts`);
  assert.match(client, /const ANNOUNCE_DELAY_MS = (\d+);/);
  assert.ok(Number(client.match(/const ANNOUNCE_DELAY_MS = (\d+);/)[1]) >= 100, 'long enough for the accessibility tree to have the region');
  // startTalk unhides the view (applyView) and starts the call in one task; the first status is painted in that task.
  assert.match(method(client, 'startTalk'), /this\.applyView\(\);[\s\S]*this\.call\.start\(/);
  const paint = method(client, 'paintCall');
  const write = paint.match(/if \(announce && say !== this\.announced\) \{[\s\S]*?\n    \}\n/)?.[0] ?? '';
  assert.ok(write, 'the live region block');
  assert.match(write, /this\.announceTimer = window\.setTimeout\(\(\) => \{[\s\S]*region\.textContent = say;[\s\S]*\}, ANNOUNCE_DELAY_MS\);/);
  assert.match(write, /if \(this\.announceTimer\) window\.clearTimeout\(this\.announceTimer\);/, 'a newer state replaces one still waiting');
  assert.doesNotMatch(write, /\bannounce\.textContent =/, 'never written in the task that unhid it');
  assert.match(method(client, 'dispose'), /window\.clearTimeout\(this\.announceTimer\)/);
});

test('site.json: the talk button is on (concierge.webCall), the API decides when it shows', () => {
  assert.equal(site.concierge.webCall, true);
});

test('CSS: the call view, a focus ring that stays inside the panel, and motion only when the visitor allows it', () => {
  const css = read('src/styles/global.css');
  assert.match(css, /\.cg-callview \{/);
  assert.match(css, /\.cg-talk:focus-visible[^{]*\{[^}]*outline-offset: -3px/);
  // The speaking ring pulses only under prefers-reduced-motion: no-preference.
  const pulse = css.indexOf('@keyframes cg-pulse');
  assert.ok(pulse > 0, 'the pulse animation');
  const motionOk = css.lastIndexOf('@media (prefers-reduced-motion: no-preference)', pulse);
  assert.ok(motionOk > 0 && css.slice(motionOk, pulse).split('@media').length === 2, 'inside the no-preference block');
  assert.equal((css.match(/animation: cg-pulse/g) ?? []).length, (css.slice(motionOk).match(/animation: cg-pulse/g) ?? []).length);
});

test('i18n: the call bar and the talk strings in both languages, no old voice-call keys, the AI note the D3 copy', () => {
  const ui = conciergeStrings();
  assert.deepEqual(ui.conciergeCallUs, ['Call our AI assistant', 'اتصل بمساعدتنا الذكية']);
  assert.deepEqual(ui.conciergeCallUsNote, ['answers 24/7', 'ترد على مدار الساعة']);
  const TALK = {
    conciergeTalkNow: ['Talk to our AI now', 'تحدّث مع مساعدتنا الآن'],
    conciergeTalkNote: ['in your browser', 'من متصفحك'],
    conciergeOrCall: ['or call', 'أو اتصل على'],
    conciergeTalkConnecting: ['Connecting…', 'جارٍ الاتصال…'],
    conciergeTalkPermission: ['Allow the microphone to start the call', 'اسمح باستخدام الميكروفون لبدء المكالمة'],
    conciergeTalkListening: ['Listening', 'أسمعك'],
    conciergeTalkSpeaking: ['Speaking', 'أتكلم'],
    conciergeTalkMute: ['Mute', 'كتم'],
    conciergeTalkEnd: ['End call', 'إنهاء المكالمة'],
    conciergeTalkEnded: ['Call ended', 'انتهت المكالمة'],
    conciergeTalkEndedHidden: ['The call ended while your screen was off. Tap “Talk to our AI now” to call again.', 'انتهت المكالمة أثناء إطفاء الشاشة. اضغط «تحدّث مع مساعدتنا الآن» للاتصال من جديد.'],
    conciergeTalkMicBlocked: ['Microphone blocked. Allow it, or call us:', 'الميكروفون مقفل. اسمح به أو اتصل بنا:'],
    conciergeTalkFailed: ['Could not connect. Call us:', 'تعذّر الاتصال. اتصل بنا:'],
    conciergeTalkBusy: ['Voice calls are busy right now. Call us:', 'المكالمات الصوتية مشغولة الآن. اتصل بنا:'],
    conciergeTalkBack: ['Back to chat', 'العودة إلى المحادثة'],
    conciergeTalkRecordNote: ['AI assistant · a text record of the call is kept', 'مساعدة ذكية · نحتفظ بنص مكتوب للمكالمة'],
    conciergeTalkTime: ['Call time', 'مدة المكالمة'],
  };
  for (const [k, v] of Object.entries(TALK)) assert.deepEqual(ui[k], v, k);
  for (const k of Object.keys(ui)) {
    // The old Retell call's keys stay gone; the website call's are named conciergeTalk*.
    assert.doesNotMatch(k, /^concierge(?:Tab|Tabs|TabChat|TabCall|Call(?!Us)\w*|MicDenied)$/, `${k} belongs to the old voice call`);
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
  assert.doesNotMatch(read(`${CONCIERGE_DIR}call.ts`), NAME_RE);
});
