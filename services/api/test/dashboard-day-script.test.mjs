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
function page({ answer, form = {}, pulses = [] }) {
  const on = {};
  const state = { busy: false };
  const timers = [];
  const sent = [];
  const went = [];
  const element = (tag) => ({ tagName: tag.toUpperCase(), children: [], textContent: '', listeners: {}, appendChild(c) { this.children.push(c); }, addEventListener(k, f) { this.listeners[k] = f; } });
  const toast = { ...element('div'), hidden: true };
  Object.defineProperty(toast, 'textContent', { get() { return this.children.map((c) => c.textContent).join('|'); }, set() { this.children = []; } });
  const part = (id, name) => ({ id, childNodes: [], contains: () => false, closest: () => null, querySelectorAll: () => [], querySelector: (s) => (s === '[data-bona-busy]' && state.busy && (state.where ?? 'live') === name ? {} : null), replaceChildren(...n) { this.childNodes = n; this.drawn = (this.drawn ?? 0) + 1; } });
  const live = part('live', 'live');
  const side = part('side', 'side');
  const forms = [];
  const make = (over = {}) => { const button = { disabled: false }; const el = {
    dataset: { done: 'Saved it', ...form.dataset }, matches: (s) => s === 'form[data-day]', closest: () => null, contains: () => false, querySelectorAll: () => [button],
    getAttribute: () => '/v1/admin/leads/L1/task', fields: { _dash: '1', task_id: 't1', status: 'confirmed', ...over },
  }; forms.push({ el, button }); return forms.at(-1); };
  const { el, button } = make();
  const texts = { undo: 'Undo', undone: 'Undone', kept: 'Your words are still here', saved: 'Saved', generic: 'Not saved', errors: { calendar_booked: 'Move it in Google Calendar', task_changed: 'Somebody changed it', same_time: 'Another one at this hour', network: 'No answer' } };
  const document = {
    body: { className: '' },
    visibilityState: 'visible', activeElement: null, createElement: element, getElementById: (id) => ({ live, side }[id] ?? null), dispatchEvent: (e) => { events.push(e.type); },
    querySelector: (s) => (s.startsWith('meta') ? { content: JSON.stringify(texts) } : s === '[data-toast]' ? toast : s === '[data-bona-busy]' && state.busy ? {} : null), querySelectorAll: (s) => (s === '[data-again][id]' ? [side] : s === '[data-live]' ? pulses : s === 'textarea, input' ? [state.words].filter(Boolean) : []),
    addEventListener: (k, f) => { on[k] = f; },
  };
  const events = [];
  const limits = [];
  const context = {
    document, window: { addEventListener: (k, f, capture) => { if (k === 'submit') { on.submit = f; on.capture = capture; } else on[k] = f; } }, setInterval: (f, ms) => { timers.push(f); f.ms = ms; }, setTimeout: (f, ms) => { if (ms === 12000) state.stay = f; if (ms >= 15000) limits.push([f, ms]); return limits.length; }, clearTimeout() {}, AbortController, CustomEvent: class { constructor(type) { this.type = type; } }, encodeURIComponent, Promise, JSON, Date, Object, Array, String, Boolean,
    location: { pathname: '/dashboard/day', search: '', assign: (u) => went.push(u), reload: () => went.push('reload') },
    fetch: async (url, init = {}) => { sent.push([url, init]); return answer(url, init); },
    FormData: class { constructor(f) { this.f = f; } forEach(cb) { Object.entries(this.f.fields).forEach(([k, v]) => cb(v, k)); } },
    DOMParser: class { parseFromString() { return { body: { className: state.nextClass ?? '' }, getElementById: (id) => ({ childNodes: [`new ${id}`], hasAttribute: () => true }) }; } },
  };
  vm.runInNewContext(SRC, context, { filename: 'day.js' });
  const press = (target) => { const e = { target, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } }; on.submit(e); return e; };
  return { sent, went, toast, live, side, events, limits, body: document.body, stayed: () => state.stay(), api: context.window.bonaDay, button, state, timers, on, make, press, submit: async () => { const e = press(el); await settle(); return e; },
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

test('a form that always stands open: typed words hold its part of the page, sending lets go, a refusal holds again', async () => {
  let answer = refused(400, { error: 'x' });
  const p = page({ answer: (url, init) => answer(url, init) });
  const marks = new Set();
  const { el } = p.make();
  Object.assign(el, { setAttribute: (k) => marks.add(k), removeAttribute: (k) => marks.delete(k), closest: (s) => (s === '[data-bona-busy]' ? (marks.has('data-bona-busy') ? el : null) : s === 'form[data-keep]' ? el : null) });
  const type = (value) => p.on.input({ target: { value, closest: el.closest } });
  type('Wants park'); assert.ok(marks.has('data-bona-busy'));
  type('  '); assert.ok(!marks.has('data-bona-busy'), 'an empty box holds nothing');
  p.on.input({ target: { value: 'elsewhere', closest: () => null } }); assert.equal(marks.size, 0);
  type('Wants parking'); p.press(el); assert.ok(!marks.has('data-bona-busy'), 'on its way');
  await settle(); assert.ok(marks.has('data-bona-busy'), 'refused: the words are still there');
  answer = saved; p.press(el); await settle(); assert.ok(!marks.has('data-bona-busy')); assert.equal(p.live.drawn, 1);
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
  ]) {
    const p = page({ answer });
    await p.submit();
    assert.equal(p.toast.textContent, says); assert.equal(p.live.drawn, undefined); assert.equal(p.button.disabled, false);
    assert.equal(p.sent.length, 1, 'never sent again by itself');
  }
});

test('a refusal because the page is older than the server: said in words, and the page is drawn again so that it shows what is true', async () => {
  const p = page({ answer: refused(409, { error: 'task_changed', stale: true }) });
  await p.submit();
  assert.equal(p.toast.textContent, 'Somebody changed it'); assert.equal(p.live.drawn, 1); assert.equal(p.button.disabled, false);
  assert.deepEqual(p.sent.map(([u]) => u), ['/v1/admin/leads/L1/task', '/dashboard/day'], 'the change itself is not sent again');
});

test('a save that went well may add a word of its own; of two saves in a row none is lost, and an unknown one says nothing', async () => {
  const said = (notice) => (url) => (url.startsWith('/v1/') ? { ok: true, status: 200, json: async () => ({ ok: true, ...(notice ? { notice } : {}) }) } : html);
  const p = page({ answer: said('same_time') }); await p.submit(); assert.equal(p.toast.textContent, 'Saved it. Another one at this hour');
  let n = 0; const two = page({ answer: (url) => { if (url.startsWith('/v1/')) n += 1; return said(n === 1 ? 'same_time' : null)(url); } });
  two.press(two.make().el); two.press(two.make({ task_id: 't2' }).el); await settle(); assert.equal(two.toast.textContent, 'Saved it. Another one at this hour');
  two.press(two.make().el); await settle(); assert.equal(two.toast.textContent, 'Saved it', 'said once');
  const back = page({ answer: said('same_time'), form: { dataset: { undo: '{"status":"requested"}' } } }); await back.submit(); back.toast.children[1].listeners.click(); await settle(); assert.equal(back.toast.textContent, 'Undone', 'Undo brings back what stood there: no news');
  for (const code of ['constructor', 'nothing_like_it', 7]) { const q = page({ answer: said(code) }); await q.submit(); assert.equal(q.toast.textContent, 'Saved it'); }
});

test('no answer at all: it says so, never sends again by itself, and reads the page to show what is true', async () => {
  const p = page({ answer: (url) => { if (url.startsWith('/v1/')) throw new TypeError('offline'); return html; } });
  await p.submit();
  assert.equal(p.toast.textContent, 'No answer'); assert.equal(p.button.disabled, false);
  assert.deepEqual(p.sent.map(([u]) => u), ['/v1/admin/leads/L1/task', '/dashboard/day']); assert.equal(p.live.drawn, 1);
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

test('an address that does not open now never takes typed words with it: said once, asked again each minute, drawn when it is back', async () => {
  let up = false; const p = page({ answer: () => (up ? html : { ...html, ok: false, status: 404 }) });
  p.state.words = { value: 'Half a reply', defaultValue: '', closest: () => null };
  await p.api.redraw(); await settle();
  assert.deepEqual(p.went, []); assert.match(p.toast.textContent, /Your words are still here/);
  p.toast.hidden = true; await p.api.redraw(); assert.equal(p.toast.hidden, true, 'once is enough'); assert.equal(p.sent.length, 2);
  up = true; await p.api.redraw(); assert.equal(p.live.drawn, 1);
  up = false; await p.api.redraw(); assert.equal(p.toast.hidden, false, 'a new time is said again');
  p.state.words = { value: 'Typed', defaultValue: 'Typed', closest: () => null }; await p.api.redraw();
  assert.deepEqual(p.went, ['reload'], 'what the server itself wrote there is nobody’s typing');
});

test('a person who stays, asked by the browser, has a page that still works', async () => {
  let gone = true; const p = page({ answer: () => (gone ? { ...html, redirected: true } : html) });
  await p.api.redraw(); assert.deepEqual(p.went, ['reload']);
  gone = false; await p.api.redraw(); assert.equal(p.live.drawn, undefined, 'on its way out');
  p.stayed(); await p.api.redraw(); assert.equal(p.live.drawn, 1);
});

test('another kind of page at this address (the chat is back in the inbox) is opened, not drawn into this one', async () => {
  const p = page({ answer: () => html }); p.state.nextClass = 'p-chat';
  await p.api.redraw();
  assert.equal(p.live.drawn, undefined); assert.deepEqual(p.went, ['reload']);
  // A class that a browser extension put on the page's body says nothing about the page.
  const q = page({ answer: () => html }); q.state.nextClass = 'p-chat'; q.body.className = 'p-chat vsc-initialized';
  await q.api.redraw(); assert.equal(q.live.drawn, 1); q.state.nextClass = ''; await q.api.redraw(); assert.equal(q.live.drawn, 2); assert.deepEqual(q.went, []);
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

test('leaving the page: what still stood in the line goes out at once, and every save may outlive the page', async () => {
  let let1; const p = page({ answer: async (url, init) => { if (url.startsWith('/v1/') && JSON.parse(init.body).task_id === 't1') await new Promise((r) => { let1 = r; }); return saved(url); } });
  p.press(p.make().el); p.press(p.make({ task_id: 't2' }).el); p.press(p.make({ task_id: 't3' }).el); await settle();
  assert.equal(p.sent.length, 1);
  p.on.pagehide();
  const ids = () => p.sent.filter(([u]) => u.startsWith('/v1/')).map(([, i]) => JSON.parse(i.body).task_id);
  assert.deepEqual(ids(), ['t1', 't2', 't3'], 'sent while the page still lives, not after a wait');
  assert.ok(p.sent.every(([, i]) => i.keepalive === true));
  let1(); await settle();
  assert.deepEqual(ids(), ['t1', 't2', 't3'], 'and none of them twice');
});

test('a save without an answer ends after its time limit: the words say so, the page is read again, the next tap goes out', async () => {
  let hang = true;
  const p = page({ answer: (url, init) => (url.startsWith('/v1/') && hang ? new Promise((_, no) => { init.signal.addEventListener('abort', () => no(new Error('aborted'))); }) : saved(url)) });
  p.press(p.make().el); await settle();
  p.press(p.make({ task_id: 't2' }).el); await settle();
  assert.equal(p.sent.length, 1);
  const [stop, ms] = p.limits.find(([, after]) => after === 70000); assert.equal(ms, 70000);
  hang = false; stop(); await settle();
  assert.deepEqual(p.sent.filter(([u]) => u.startsWith('/v1/')).map(([, i]) => JSON.parse(i.body).task_id), ['t1', 't2']);
  assert.equal(p.toast.textContent, 'No answer'); assert.equal(p.live.drawn, 1, 'what is true now is shown');
});

test('an older reading of the page that lands late is not drawn over a newer one', async () => {
  const waits = []; const p = page({ answer: (url) => (url.startsWith('/v1/') ? { ok: true, status: 200 } : new Promise((r) => { waits.push(() => r(html)); })) });
  p.api.redraw(); await settle(); p.api.redraw(); await settle();
  waits[1](); await settle(); assert.equal(p.live.drawn, 1);
  waits[0](); await settle(); assert.equal(p.live.drawn, 1);
});

test('a part in use is left alone and the others are drawn; the rest follows when it is free', async () => {
  const p = page({ answer: saved });
  p.state.busy = true; p.state.where = 'side';
  await p.api.redraw(); await settle();
  assert.equal(p.live.drawn, 1); assert.equal(p.side.drawn, undefined);
  assert.deepEqual(p.events, ['bona:drawn'], 'a page’s own script hears of it');
  await p.close();
  assert.equal(p.side.drawn, 1);
});

test('a form may open a page when it was saved, with the id the server gave; an odd id is encoded', async () => {
  const p = page({ answer: (url) => (url.startsWith('/v1/') ? { ok: true, status: 200, json: async () => ({ ok: true, lead_id: 'a/b' }) } : html), form: { dataset: { go: '/dashboard/day/inbox/{lead_id}?ok=added' } } });
  await p.submit();
  assert.deepEqual(p.went, ['/dashboard/day/inbox/a%2Fb?ok=added']); assert.equal(p.toast.hidden, true);
  const q = page({ answer: refused(400, { error: 'x' }), form: { dataset: { go: '/dashboard/day/inbox/{lead_id}' } } });
  await q.submit();
  assert.deepEqual(q.went, []); assert.equal(q.toast.textContent, 'Not saved');
});

test('live refresh: every 15 s it asks whether the page changed, and only then reads it again', async () => {
  let token = '7';
  const el = { dataset: { live: '/v1/admin/inbox/pulse?lead=L1', liveToken: '7' }, getClientRects: () => [1] };
  const hidden = { dataset: { live: '/v1/admin/inbox/pulse', liveToken: 'x' }, getClientRects: () => [] };
  const p = page({ pulses: [el, hidden], answer: (url) => (url.startsWith('/v1/') ? { ok: true, status: 200, json: async () => ({ token }) } : html) });
  const pulse = p.timers.find((f) => f.ms === 15000);
  pulse(); await settle();
  assert.deepEqual(p.sent.map(([u]) => u), ['/v1/admin/inbox/pulse?lead=L1'], 'a list that is not on the screen is not asked for'); assert.equal(p.live.drawn, undefined);
  token = '8'; pulse(); await settle();
  assert.equal(p.live.drawn, 1);
});
