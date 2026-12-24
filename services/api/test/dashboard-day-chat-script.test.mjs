/** The chat page's browser script (lib/dashboard/assets/day-chat.js) in a small stand-in for the page: one message per tap, and what counts as read. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { ASSETS } from '../lib/dashboard/assets.mjs';
import { TOOL_WORDS_AR } from '../lib/dashboard/day/tool-words.mjs';
import { MESSAGES as FILE_SAYS } from '../lib/dashboard/inbox-attach-routes.mjs';
import { MESSAGES as HOME_SAYS } from '../lib/dashboard/inbox-picker-routes.mjs';

const SRC = ASSETS.get('/dashboard/day-chat.js').body.toString('utf8');
const settle = async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => { setImmediate(r); }); };
const ID = 'a'.repeat(24);
const OK = { status: 200, ok: true, body: { ok: true, status: 'accepted' } };
const no = (status, error) => ({ status, ok: false, body: error ? { error } : null });

/** `answer(fields, n)` is the server's word for post n; `next` the token the next redraw brings. The box holds `text`. */
function page({ answer = () => OK, next = null, text = '', end = true, narrow = false, noForm = false, toolWords = null } = {}) {
  const on = {}; const onDoc = {}; const posts = []; const timers = []; const redraws = []; const moved = [];
  const listen = (map) => (k, f) => { (map[k] ??= []).push(f); };
  const node = (over = {}) => { const l = {}; return { hidden: false, dataset: {}, attrs: {}, children: [], l, textContent: '', addEventListener: listen(l), setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; }, appendChild(c) { this.children.push(c); }, ...over }; };
  const thread = node({ dataset: { liveToken: '7' } });
  const players = [];
  const live = node({ id: 'live', scrollHeight: 1000, clientHeight: 400, scrollTop: 0, getClientRects: () => [1], querySelector: () => thread, querySelectorAll: () => players });
  const fields = { _dash: '1', send_id: ID, seen_rev: '7', seen_ts: '5' };
  const inputs = Object.fromEntries(Object.keys(fields).map((k) => [k, { get value() { return fields[k]; }, set value(v) { fields[k] = String(v); } }]));
  const box = node({ value: text, readOnly: false, form: null, focus() { this.focused = true; } });
  const button = node({ disabled: false }); const label = node({ textContent: 'Send' });
  const say = node({ hidden: true }); const down = node({ hidden: true });
  const form = node({
    dataset: { words: JSON.stringify({ sending: 'Sending', lost: 'No answer', signedOut: 'Signed out', signIn: 'Sign in' }), ...(toolWords ? { toolWords: JSON.stringify(toolWords) } : {}) },
    matches: (s) => s === 'form[data-chat-reply]', getAttribute: () => '/v1/admin/inbox/L1/reply', requestSubmit() { submit(); },
    querySelector: (s) => (s === 'textarea' ? box : s === '[data-bona-busy]' ? (state.busy ? {} : null) : s === 'button[type=submit]' ? button : s === '[data-send-words]' ? label : inputs[/name=(\w+)/.exec(s)?.[1]] ?? null),
  });
  const state = { next, narrow, over: false, busy: false };
  const location = { pathname: '/dashboard/day/inbox/L1', search: '', hash: '', replace: (u) => { moved.push(`instead ${u}`); location.hash = u; } };
  const document = {
    visibilityState: 'visible', documentElement: { style: { setProperty() {}, removeProperty() {} } }, addEventListener: listen(onDoc), createElement: () => node(), createTextNode: (t) => ({ textContent: t }),
    getElementById: (id) => (id === 'live' ? live : null),
    querySelector: (s) => ({ '.pkr-back': state.over ? {} : null, 'form[data-chat-reply]': noForm ? null : form, '[data-chat-say]': say, '[data-chat-down]': down }[s] ?? null),
  };
  const draw = () => { if (state.next !== null) thread.dataset.liveToken = state.next; (onDoc['bona:drawn'] ?? []).forEach((f) => f({})); };
  const window = {
    addEventListener: listen(on), crypto: { getRandomValues: (a) => a.map((_, i) => { a[i] = (posts.length * 16 + i + redraws.length) % 256; return a[i]; }) }, scrollTo() {},
    matchMedia: () => ({ matches: state.narrow }), visualViewport: null,
    bonaDay: {
      post: async (action, f) => { posts.push([action, { ...f }]); const a = await answer(f, posts.length); if (a === 'none') throw new TypeError('offline'); return a; },
      redraw: async () => { redraws.push(1); draw(); }, wordsFor: (code) => `<${code}>`, toast() {},
    },
  };
  const context = { window, document, location, history: { replaceState: (_, __, u) => moved.push(u), back: () => moved.push('back') }, setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout: (n) => { if (timers[n - 1]) timers[n - 1].f = () => {}; }, JSON, Uint8Array, Number, String, Array, URLSearchParams, RegExp, MutationObserver: class { observe() {} }, Promise, Object, Boolean, Math };
  vm.runInNewContext(SRC, context, { filename: 'day-chat.js' });
  function submit() { const e = { target: form, prevented: 0, stopped: 0, preventDefault() { this.prevented += 1; }, stopPropagation() { this.stopped += 1; } }; on.submit.forEach((f) => f(e)); return e; }
  // A person who has scrolled up to read.
  if (!end) { live.scrollTop = 100; live.l.scroll.forEach((f) => f()); }
  const fire = (map, k, e = {}) => { let out = e; (map[k] ?? []).forEach((f) => { out = f(e) ?? out; }); return e; };
  return {
    posts, redraws, timers, fields, box, button, label, say, down, live, thread, players, state, document, location, moved, api: window.bonaChat, submit, draw,
    type(v) { box.value = v; fire(box.l, 'input'); }, key: (e) => { const k = { preventDefault() { this.prevented = true; }, ...e }; fire(box.l, 'keydown', k); return k; },
    scroll(top) { live.scrollTop = top; fire(live.l, 'scroll'); }, leave: () => { const e = { preventDefault() { this.asked = true; } }; fire(on, 'beforeunload', e); return Boolean(e.asked); },
    link(href) { const a = { getAttribute: () => href }; const e = { target: { closest: () => a }, stopPropagation() {}, preventDefault() { this.prevented = true; } }; fire(on, 'click', e); if (!e.prevented) { location.hash = href; fire(on, 'hashchange'); } return e; },
    media: (type, target) => fire(onDoc, type, { target }), run(ms) { timers.splice(0).filter((t) => t.ms <= ms).forEach((t) => t.f()); },
    says: () => (say.hidden ? '' : [say.textContent, ...say.children.map((c) => c.textContent)].join('')),
  };
}

test('one tap, one message: a second tap while it is on its way does nothing; then the box is empty and the thread is read again', async () => {
  let arrive; const p = page({ text: 'Here it is', next: '8', answer: () => new Promise((r) => { arrive = () => r(OK); }) });
  const e = p.submit();
  assert.equal(e.prevented, 1); assert.equal(e.stopped, 1, 'the old page’s script would think the page is being left');
  p.submit(); p.key({ key: 'Enter', ctrlKey: true });
  assert.equal(p.posts.length, 1); assert.equal(p.box.readOnly, true); assert.equal(p.button.disabled, true); assert.equal(p.label.textContent, 'Sending');
  assert.deepEqual(p.posts[0], ['/v1/admin/inbox/L1/reply', { text: 'Here it is', send_id: ID, seen_rev: '7', seen_ts: '5' }]);
  arrive(); await settle();
  assert.equal(p.box.value, ''); assert.equal(p.box.readOnly, false); assert.equal(p.button.disabled, false); assert.equal(p.label.textContent, 'Send');
  assert.match(p.fields.send_id, /^[0-9a-f]{24}$/); assert.notEqual(p.fields.send_id, ID, 'the next message is a new one');
  assert.equal(p.redraws.length, 1); assert.equal(p.fields.seen_rev, '8'); assert.equal(p.says(), '');
});

test('nothing but spaces is not sent', async () => {
  const p = page({ text: '  \n ' }); p.submit(); await settle(); assert.equal(p.posts.length, 0);
});

test('a client wrote meanwhile: nothing went, the words stay, the new message is shown, and the next tap may send', async () => {
  const p = page({ text: 'Half typed', next: '9', end: false, answer: () => no(409, 'stale') });
  p.submit(); await settle();
  assert.equal(p.box.value, 'Half typed'); assert.equal(p.says(), '<stale>'); assert.equal(p.redraws.length, 1);
  assert.equal(p.live.scrollTop, p.live.scrollHeight, 'the message it is about is on the screen');
  assert.equal(p.fields.seen_rev, '9'); assert.equal(p.posts.length, 1, 'never sent again by itself');
});

test('refused by WhatsApp or by a limit: the words stay, and the next try is a new message', async () => {
  for (const [status, code] of [[503, 'send_failed'], [429, 'reply_rate_limited'], [400, 'bad_text']]) {
    const p = page({ text: 'Words', next: '8', answer: () => no(status, code) });
    p.submit(); await settle();
    assert.equal(p.box.value, 'Words'); assert.equal(p.says(), `<${code}>`); assert.notEqual(p.fields.send_id, ID); assert.equal(p.fields.seen_rev, '8'); assert.equal(p.posts.length, 1);
  }
});

test('not sure it went: said, the words are not kept for a second send, and nothing is sent again', async () => {
  const p = page({ text: 'Perhaps', next: '8', answer: () => ({ status: 202, ok: true, body: { ok: false, error: 'send_uncertain' } }) });
  p.submit(); await settle(); p.run(1e9); await settle();
  assert.equal(p.box.value, ''); assert.equal(p.says(), '<send_uncertain>'); assert.equal(p.posts.length, 1); assert.notEqual(p.fields.send_id, ID);
});

test('no clear answer (a dead line, a proxy’s own page, an answer without a code): the same words go under the same id, other words under a new one', async () => {
  for (const lost of ['none', no(502), no(504), no(503), no(500, 'internal'), no(429), { status: 200, ok: true, body: null }]) {
    const p = page({ text: 'Words', answer: (f, n) => (n === 1 ? lost : OK) });
    p.submit(); await settle(); p.run(1e9); await settle();
    assert.equal(p.posts.length, 1, 'never by itself'); assert.equal(p.box.value, 'Words'); assert.equal(p.says(), 'No answer'); assert.equal(p.redraws.length, 1, 'the page shows what is true');
    assert.equal(p.fields.send_id, ID);
    p.submit(); await settle();
    assert.equal(p.posts[1][1].send_id, ID); assert.equal(p.box.value, ''); assert.notEqual(p.fields.send_id, ID);
    const q = page({ text: 'Words', answer: (f, n) => (n === 1 ? lost : OK) });
    q.submit(); await settle(); q.type('Other words'); q.submit(); await settle();
    assert.notEqual(q.posts[1][1].send_id, ID, 'under the old id the server would answer for the old words'); assert.equal(q.posts[1][1].text, 'Other words');
  }
});

test('signed out: the words stay, with a link to sign in', async () => {
  const p = page({ text: 'Words', answer: () => no(401, 'unauthorised') });
  p.submit(); await settle();
  assert.equal(p.box.value, 'Words'); assert.match(p.says(), /Signed out.*Sign in/); assert.equal(p.say.children.at(-1).href, '/dashboard/login'); assert.equal(p.redraws.length, 0);
});

test('what counts as read: the end of the thread on the screen, at once with an empty box, after two seconds over half-typed words', () => {
  const empty = page({ next: '8' }); empty.draw(); assert.equal(empty.fields.seen_rev, '8');
  const typed = page({ next: '8', text: 'Half' }); typed.draw(); assert.equal(typed.fields.seen_rev, '7', 'a tap in this second must still be stopped');
  typed.run(2000); assert.equal(typed.fields.seen_rev, '8');
  const up = page({ next: '8', end: false }); up.draw(); up.run(1e9);
  assert.equal(up.fields.seen_rev, '7'); assert.equal(up.down.hidden, false); assert.equal(up.live.scrollTop, 100, 'the place being read stays');
  up.scroll(600); assert.equal(up.fields.seen_rev, '8'); assert.equal(up.down.hidden, true);
  const side = page({ next: '8', narrow: true }); side.location.hash = '#side'; side.draw(); side.run(1e9); assert.equal(side.fields.seen_rev, '7', 'the client’s sheet lies over the thread');
  const away = page({ next: '8' }); away.document.visibilityState = 'hidden'; away.draw(); away.run(1e9); assert.equal(away.fields.seen_rev, '7');
});

test('a message that came while the homes window lies over the chat was not seen; it is as soon as that window is closed', () => {
  const p = page({ next: '8' }); p.state.over = true;
  p.draw(); p.run(2000); p.scroll(600); assert.equal(p.fields.seen_rev, '7', 'a home sent from the window is held back by the server');
  p.state.over = false; p.api.look(); assert.equal(p.fields.seen_rev, '8');
});

test('with chosen files or a finished voice note, and no words, a new message counts as read after two seconds, not at once', () => {
  const p = page({ next: '8' }); p.state.busy = true;
  p.draw(); assert.equal(p.fields.seen_rev, '7'); p.run(2000); assert.equal(p.fields.seen_rev, '8');
});

test('no clear answer, then turned away before the sender was asked: the id stays, so the first one cannot go twice', async () => {
  const answers = ['none', no(429, 'rate_limited'), no(403, 'forbidden_origin'), no(404, 'not_in_inbox'), no(503, 'send_failed'), OK];
  const p = page({ text: 'Here it is', answer: (f, n) => answers[n - 1] });
  for (const said of [/No answer/, /<rate_limited>/, /<forbidden_origin>/, /<not_in_inbox>/, /<send_failed>/]) { p.submit(); await settle(); assert.match(p.says(), said); assert.equal(p.box.value, 'Here it is'); }
  p.submit(); await settle();
  const ids = p.posts.map(([, f]) => f.send_id);
  assert.deepEqual(ids.slice(0, 5), Array(5).fill(ID)); assert.notEqual(ids[5], ID, 'the sender itself said that this id did not go');
});

test('at the end it stays at the end when a message comes; the page opens at the end', () => {
  const p = page({ next: '8' }); assert.equal(p.live.scrollTop, 1000); p.live.scrollHeight = 1200; p.draw(); assert.equal(p.live.scrollTop, 1200); assert.equal(p.down.hidden, true);
});

test('Ctrl or Cmd + Enter sends; Enter is a new line, and an Enter of the keyboard’s own suggestions never sends', async () => {
  const p = page({ text: 'Words' });
  p.key({ key: 'Enter' }); p.key({ key: 'Enter', ctrlKey: true, isComposing: true }); assert.equal(p.posts.length, 0);
  assert.equal(p.key({ key: 'Enter', metaKey: true }).prevented, true); await settle(); assert.equal(p.posts.length, 1);
});

test('leaving with typed words asks first; with an empty box or a message on its way it does not', async () => {
  assert.equal(page({ text: 'Half' }).leave(), true); assert.equal(page().leave(), false);
  const p = page({ text: 'Words', answer: () => new Promise(() => {}) }); p.submit(); assert.equal(p.leave(), false, 'it goes out even when the page is left');
});

test('a voice note that plays is not drawn over; an answer of ours stops it, so the thread can be shown', async () => {
  const p = page({ text: 'Words', next: '8', answer: () => no(409, 'stale') });
  const player = { tagName: 'AUDIO', attrs: {}, paused: false, setAttribute(k) { this.attrs[k] = 1; }, removeAttribute(k) { delete this.attrs[k]; }, pause() { this.paused = true; } }; p.players.push(player);
  p.media('play', player); assert.ok('data-bona-busy' in player.attrs);
  p.media('pause', player); assert.ok(!('data-bona-busy' in player.attrs));
  p.media('play', player); p.submit(); await settle();
  assert.equal(player.paused, true); assert.ok(!('data-bona-busy' in player.attrs)); assert.equal(p.fields.seen_rev, '8');
});

test('for the files and homes tools: `fresh` shows the thread as it is now and gives the revision that is on the screen', async () => {
  const p = page({ text: 'Half', next: '9', end: false });
  assert.equal(await p.api.fresh(), 9); assert.equal(p.fields.seen_rev, '9'); assert.equal(p.redraws.length, 1); assert.equal(p.posts.length, 0);
});

test('the client’s sheet closes by going back; one that was open before the script was there leaves no step to come back to', () => {
  const p = page({ narrow: true });
  p.link('#side'); p.link('#main'); assert.deepEqual(p.moved, ['back']);
  const early = page({ narrow: true }); early.location.hash = '#side';
  assert.equal(early.link('#main').prevented, true); assert.deepEqual(early.moved, ['instead #main']);
});

test('a chat that cannot be answered has no form; the thread still opens at its end', () => {
  const p = page({ noForm: true, next: '8' }); assert.equal(p.live.scrollTop, 1000); p.draw(); assert.equal(p.leave(), false);
});

test('Arabic: every sentence the files and homes tools can say, theirs and the server’s, has its Arabic one', () => {
  const p = page({ toolWords: TOOL_WORDS_AR });
  const arabic = (text) => { const out = p.api.inWords(text); assert.match(out, /[\u0600-\u06ff]/, text); assert.doesNotMatch(out.replace(/PDF|WhatsApp|MB|BONA-W014|Sara|plan\.pdf/g, ''), /[A-Za-z]/, `${text} → ${out}`); return out; };
  const NOT_WORDS = /^(X-Bona|Content-Type|ABCDEF|Enter|Escape|Tab|Files|M\d|EN$|AR$|PDF$|DOMParser|GET$|POST$|English$|Arabic$|File$|(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$)/;
  for (const file of ['inbox-tools.js', 'inbox-picker.js']) {
    const src = fs.readFileSync(new URL(`../lib/dashboard/assets/${file}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    const said = [...src.matchAll(/'([A-Z][^'\\]*[a-z][^'\\]*)'/g)].map((m) => m[1]).filter((w) => !NOT_WORDS.test(w) && !/ $|: $/.test(w));
    assert.ok(said.length > 20, file); said.forEach(arabic);
  }
  [...Object.values(FILE_SAYS), ...Object.values(HOME_SAYS)].forEach(arabic);
  const core = createRequire(import.meta.url)('../lib/dashboard/assets/inbox-picker.js');
  if (core.sentLine) {
    arabic(`${core.sentLine({ pdf: { at: Date.UTC(2026, 11, 12, 10), by: 'Sara', status: 'accepted' }, link: { at: Date.UTC(2026, 10, 3, 10), origin: 'bot', status: 'uncertain' } })} You may send it again.`);
    arabic(core.noPdfLine({}, 'en')); arabic(core.noPdfLine({}, 'ar')); arabic(core.noPdfLine({ held: true }, 'ar'));
  }
  arabic('Send 3 files'); arabic('Send to Sara'); arabic('Remove plan.pdf'); arabic('PDF file: plan.pdf'); arabic('File too large (max 25 MB). At most 6 files at a time.');
  assert.equal(p.api.inWords('0:12'), '0:12'); assert.equal(p.api.inWords('constructor'), 'constructor'); assert.equal(page().api.inWords('Send'), 'Send', 'English: as they are');
});
