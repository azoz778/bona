/** The new look's browser script (lib/dashboard/assets/day.js), run in a small stand-in for the page: what it sends and what it says. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { ASSETS } from '../lib/dashboard/assets.mjs';
import { BASE_CSS } from '../lib/dashboard/day/styles.mjs';

const SRC = ASSETS.get('/dashboard/day.js').body.toString('utf8');
const tick = () => new Promise((r) => { setImmediate(r); });
const settle = async () => { for (let i = 0; i < 12; i += 1) await tick(); };

/** A page with one toast and one form. `answer(url, init)` is the server; every request is kept in `sent`. */
function page({ answer, form = {} }) {
  const on = {};
  const state = { busy: false };
  const timers = [];
  const sent = [];
  const went = [];
  const element = (tag) => ({ tagName: tag.toUpperCase(), children: [], textContent: '', listeners: {}, appendChild(c) { this.children.push(c); }, addEventListener(k, f) { this.listeners[k] = f; } });
  const toast = { ...element('div'), hidden: true };
  Object.defineProperty(toast, 'textContent', { get() { return this.children.map((c) => c.textContent).join('|'); }, set() { this.children = []; } });
  const live = { id: 'live', childNodes: [], replaceChildren(...n) { this.childNodes = n; this.drawn = (this.drawn ?? 0) + 1; } };
  const forms = [];
  const make = (over = {}) => { const button = { disabled: false }; const el = {
    dataset: { done: 'Saved it', ...form.dataset }, matches: (s) => s === 'form[data-day]', closest: () => null, contains: () => false, querySelectorAll: () => [button],
    getAttribute: () => '/v1/admin/leads/L1/task', fields: { _dash: '1', task_id: 't1', status: 'confirmed', ...over },
  }; forms.push({ el, button }); return forms.at(-1); };
  const { el, button } = make();
  const texts = { undo: 'Undo', undone: 'Undone', saved: 'Saved', generic: 'Not saved', errors: { calendar_booked: 'Move it in Google Calendar', network: 'No answer' } };
  const document = {
    visibilityState: 'visible', activeElement: null, createElement: element, getElementById: (id) => (id === 'live' ? live : null),
    querySelector: (s) => (s.startsWith('meta') ? { content: JSON.stringify(texts) } : s === '[data-toast]' ? toast : s === '[data-bona-busy]' && state.busy ? {} : null), querySelectorAll: () => [],
    addEventListener: (k, f) => { on[k] = f; },
  };
  const context = {
    document, window: { addEventListener: (k, f, capture) => { if (k === 'submit') { on.submit = f; on.capture = capture; } } }, setInterval: (f) => { timers.push(f); }, setTimeout() {}, clearTimeout() {}, Promise, JSON, Date, Object, Array, String, Boolean,
    location: { pathname: '/dashboard/day', search: '', assign: (u) => went.push(u), reload: () => went.push('reload') },
    fetch: async (url, init = {}) => { sent.push([url, init]); return answer(url, init); },
    FormData: class { constructor(f) { this.f = f; } forEach(cb) { Object.entries(this.f.fields).forEach(([k, v]) => cb(v, k)); } },
    DOMParser: class { parseFromString() { return { getElementById: (id) => (id === 'live' ? { childNodes: ['new'] } : null) }; } },
  };
  vm.runInNewContext(SRC, context, { filename: 'day.js' });
  const press = (target) => { const e = { target, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } }; on.submit(e); return e; };
  return { sent, went, toast, live, button, state, timers, on, make, press, submit: async () => { const e = press(el); await settle(); return e; },
    close: async () => { state.busy = false; on.toggle({ target: { matches: (s) => s === 'details.when', open: false, setAttribute() {}, removeAttribute() {} } }); await settle(); } };
}
const html = { ok: true, status: 200, redirected: false, text: async () => '<p>' };
const saved = (url) => (url.startsWith('/v1/') ? { ok: true, status: 200 } : html);
const refused = (status, body) => (url) => (url.startsWith('/v1/') ? { ok: false, status, json: async () => body } : html);

test('a form goes out as JSON with the dashboard marker, then the server draws the page again and the toast says it', async () => {
  const p = page({ answer: saved });
  await p.submit();
  const [url, init] = p.sent[0];
  assert.equal(url, '/v1/admin/leads/L1/task');
  assert.equal(init.method, 'POST'); assert.equal(init.headers['X-Bona-Dash'], '1'); assert.equal(init.credentials, 'same-origin');
  assert.deepEqual(JSON.parse(init.body), { task_id: 't1', status: 'confirmed' }, 'the form marker is not a field of the JSON');
  assert.equal(p.sent[1][0], '/dashboard/day'); assert.equal(p.live.drawn, 1);
  assert.equal(p.toast.textContent, 'Saved it'); assert.equal(p.toast.hidden, false);
});

test('Undo posts the same fields with the old state over them; the next step is a link', async () => {
  const p = page({ answer: saved, form: { dataset: { undo: '{"status":"requested"}', next: '/dashboard/day/chat/L1', nextWords: 'Open the chat' } } });
  await p.submit();
  const [, undo, next] = p.toast.children;
  assert.equal(next.href, '/dashboard/day/chat/L1'); assert.equal(next.textContent, 'Open the chat');
  undo.listeners.click(); await settle();
  assert.deepEqual(JSON.parse(p.sent[2][1].body), { task_id: 't1', status: 'requested' });
  assert.equal(p.toast.textContent, 'Undone');
});

test('a refusal is said in words, nothing is drawn again and the button works again', async () => {
  for (const [answer, says] of [
    [refused(409, { error: 'calendar_booked' }), 'Move it in Google Calendar'],
    [refused(500, {}), 'Not saved'],
    [refused(400, { error: 'constructor' }), 'Not saved'],
    [(url) => { if (url.startsWith('/v1/')) throw new TypeError('offline'); return html; }, 'No answer'],
  ]) {
    const p = page({ answer });
    await p.submit();
    assert.equal(p.toast.textContent, says); assert.equal(p.live.drawn, undefined); assert.equal(p.button.disabled, false);
    assert.equal(p.sent.length, 1, 'never sent again by itself');
  }
});

test('signed out: the login page, and no toast', async () => {
  const p = page({ answer: refused(401, { error: 'unauthorized' }) });
  await p.submit();
  assert.deepEqual(p.went, ['/dashboard/login']); assert.equal(p.toast.hidden, true);
});

test('the page opens afresh when the server now sends this address elsewhere (signed out, look changed back)', async () => {
  const p = page({ answer: (url) => (url.startsWith('/v1/') ? { ok: true, status: 200 } : { ...html, redirected: true }) });
  await p.submit();
  assert.deepEqual(p.went, ['reload']);
});

test('a time being picked in another card is never drawn over: the page is drawn when that panel closes', async () => {
  const p = page({ answer: saved });
  p.state.busy = true;
  await p.submit();
  assert.equal(p.toast.textContent, 'Saved it', 'what was saved is said at once');
  assert.equal(p.live.drawn, undefined, 'the open panel stays');
  await p.close();
  assert.equal(p.live.drawn, 1);
});

test('a panel opened while the page is being read is not drawn over either', async () => {
  let open; const p = page({ answer: async (url) => { if (!url.startsWith('/v1/')) await new Promise((r) => { open = r; }); return saved(url); } });
  await p.submit();
  p.state.busy = true; open(); await settle();
  assert.equal(p.live.drawn, undefined);
});

test('two forms one right after the other are both saved, one at a time, and the page is drawn once', async () => {
  let let1; const p = page({ answer: async (url, init) => { if (url.startsWith('/v1/') && JSON.parse(init.body).task_id === 't1') await new Promise((r) => { let1 = r; }); return saved(url); } });
  p.press(p.make().el); p.press(p.make({ task_id: 't2' }).el); await settle();
  assert.equal(p.sent.length, 1, 'the second waits for the first');
  let1(); await settle();
  assert.deepEqual(p.sent.filter(([u]) => u.startsWith('/v1/')).map(([, i]) => JSON.parse(i.body).task_id), ['t1', 't2']);
  assert.equal(p.live.drawn, 1); assert.equal(p.toast.textContent, 'Saved it');
});

test('of two forms the first one refused: that is what the toast says at the end', async () => {
  const p = page({ answer: async (url, init) => (url.startsWith('/v1/') && JSON.parse(init.body).task_id === 't1' ? { ok: false, status: 409, json: async () => ({ error: 'calendar_booked' }) } : saved(url)) });
  p.press(p.make().el); p.press(p.make({ task_id: 't2' }).el); await settle();
  assert.equal(p.sent.filter(([u]) => u.startsWith('/v1/')).length, 2);
  assert.equal(p.toast.textContent, 'Move it in Google Calendar'); assert.equal(p.live.drawn, 1);
});

test('saved, but the page could not be read again: it still says saved, and the next minute reads it', async () => {
  for (const broken of [async () => { throw new TypeError('offline'); }, async () => ({ ...html, text: async () => { throw new TypeError('cut'); } })]) {
    let down = true; const p = page({ answer: (url) => (url.startsWith('/v1/') ? { ok: true, status: 200 } : down ? broken() : html) });
    await p.submit();
    assert.equal(p.toast.textContent, 'Saved it'); assert.equal(p.live.drawn, undefined);
    down = false; p.timers[0](); await settle();
    assert.equal(p.live.drawn, 1);
  }
});

test('app.js never hears of a form that stays on the page, so a tapped alert still opens its chat', async () => {
  const p = page({ answer: saved });
  const e = await p.submit();
  assert.equal(p.on.capture, true, 'taken on window, on the way down: before app.js on the document'); assert.equal(e.stopped, true); assert.equal(e.defaultPrevented, true);
  const other = p.press({ matches: () => false });
  assert.equal(other.stopped, false); assert.equal(other.defaultPrevented, false, 'every other form goes its own way');
});

test('it never builds a page from a string', () => {
  assert.doesNotMatch(SRC, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\b|new Function/);
});

test('the phone menu lies over the bottom bar, and pressing its button does not move what is fixed inside it', () => {
  const z = (sel) => Number(new RegExp(`\\n\\s*\\${sel} \\{[^}]*z-index: (\\d+)`).exec(BASE_CSS)[1]);
  assert.ok(z('.top') > z('.tabbar'), 'the sheet stands inside .top');
  assert.doesNotMatch(BASE_CSS, /\.icon-btn:active/);
});
