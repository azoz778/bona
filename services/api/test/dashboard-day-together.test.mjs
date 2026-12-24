/**
 * Two scripts on one page: day.js, which draws the parts of the page again, and day-pipeline.js, which has a card in its hand. Both are
 * the real ones, on the page the server really makes, against the real routes. Each has its own tests; here only what they owe each other.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { ASSETS } from '../lib/dashboard/assets.mjs';
import { STAGES } from '../lib/db.mjs';
import { withDay, OWNER, HOUR, NOW } from './helpers/day-harness.mjs';
import { parse, El } from './helpers/mini-dom.mjs';

const script = (name) => ASSETS.get(`/dashboard/${name}`).body.toString('utf8');
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
/** Until `fn` holds, at most two seconds. */
const until = async (fn, what) => { for (let i = 0; i < 200; i += 1) { if (fn()) return; await wait(10); } assert.fail(`never came: ${what}`); };

/** What the small page does not know and these scripts ask for: a name, a typed value beside the server's own, a class name. */
Object.defineProperties(El.prototype, {
  name: { get() { return this.attrs.get('name') ?? ''; } }, className: { get() { return this.attrs.get('class') ?? ''; } }, getClientRects: { value() { return [1]; } },
  defaultValue: { get() { return this.attrs.get('value') ?? ''; } },
  value: { get() { return this.typed ?? this.attrs.get('value') ?? ''; }, set(v) { if (this.tag === 'input' && this.attrs.get('type') !== 'hidden') this.typed = String(v); else this.attrs.set('value', String(v)); } },
});

async function board(h, cookie) {
  const res = await h.get('/dashboard/day/pipeline', cookie); const base = new URL(res.url).origin;
  const root = parse(await res.text()); const one = (id) => root.querySelector(`#${id}`);
  const heard = {}; const hear = (k, f) => { (heard[k] ??= []).push(f); };
  const went = []; const posts = []; const state = { signedOut: false, hold: null };
  const fire = (k, target, over = {}) => {
    const e = { target, button: 0, buttons: 1, pointerType: 'mouse', pointerId: 1, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...over };
    for (const f of heard[k] ?? []) if (!e.stopped) f(e);
    return e;
  };
  const click = (target) => { const e = fire('click', target); const b = target.closest('button'); if (!e.defaultPrevented && !e.stopped && b?.getAttribute('type') === 'submit') fire('submit', b.closest('form'), { submitter: b }); };
  El.prototype.click = function press() { click(this); };
  one('board').rect = { left: 0, right: 1600, top: 0, bottom: 600, width: 1600, height: 600 };
  one('board').dispatchEvent = (e) => fire(e.type, one('board'));
  const context = {
    document: { activeElement: null, visibilityState: 'visible', body: root.querySelector('body'), addEventListener: hear, dispatchEvent: (e) => fire(e.type, root), createElement: (t) => new El(t), getElementById: one,
      querySelector: (s) => (s.startsWith('meta') ? { content: root.querySelector(s).getAttribute('content') } : root.querySelector(s)), querySelectorAll: (s) => root.querySelectorAll(s),
      elementsFromPoint: (x) => { const c = root.querySelectorAll('.col')[Math.floor(x / 200)]; return c ? [c.querySelector('ul')] : []; } },
    location: { pathname: '/dashboard/day/pipeline', search: '', reload: () => went.push('reload'), assign: (u) => went.push(u) }, history: { replaceState() {} },
    addEventListener: hear, matchMedia: () => ({ matches: true }), getSelection: () => null, Event: class { constructor(t) { this.type = t; } }, CustomEvent: class { constructor(t) { this.type = t; } },
    setTimeout: (f, ms = 0) => (ms > 5000 ? 0 : setTimeout(f, ms)), clearTimeout, setInterval: () => 0, clearInterval() {}, AbortController, encodeURIComponent, Promise, JSON, Date, Object, Array, String, Boolean, Math, WeakMap,
    FormData: class { constructor(f) { this.f = f; } forEach(cb) { for (const i of this.f.querySelectorAll('input')) cb(i.value, i.name); } },
    MutationObserver: class { observe() {} disconnect() {} },
    DOMParser: class { parseFromString(s) { const r = parse(s); return { body: r.querySelector('body'), getElementById: (id) => r.querySelector(`#${id}`) }; } },
    fetch: async (u, init = {}) => {
      if (state.signedOut) return { redirected: true, status: 200, ok: true, text: async () => '' };
      if (init.method === 'POST') { posts.push(JSON.parse(init.body)); return h.json(u, posts.at(-1), cookie); }
      await state.hold;
      return fetch(base + u, { headers: { ...init.headers, Cookie: cookie } });
    },
  };
  context.window = context;
  vm.createContext(context);
  for (const s of ['day.js', 'day-pipeline.js']) vm.runInContext(script(s), context, { filename: s });
  const cardOf = (id) => root.querySelectorAll('.card').find((c) => c.dataset.lead === id && !c.classList.contains('ghost'));
  const x = (stage) => STAGES.indexOf(stage) * 200 + 100; let card = null;
  return { root, one, went, posts, state, click, api: context.bonaDay, cardOf, stageOf: (id) => cardOf(id)?.closest('.col')?.dataset.stage, toast: () => root.querySelector('[data-toast]').textContent,
    take(id) { card = cardOf(id); fire('pointerdown', card, { clientX: 10, clientY: 10 }); fire('pointermove', card, { clientX: 30, clientY: 10 }); },
    drop(stage) { fire('pointermove', card, { clientX: x(stage), clientY: 40 }); fire('pointerup', card, { clientX: x(stage), clientY: 40 }); } };
}
const scene = (fn) => withDay(async (h) => {
  h.client('L1', { name: 'Tariq', stage: 'viewing', stage_ts: NOW - HOUR, first_reply_ts: NOW - HOUR, value_sar: 900_000 }); h.client('L2', { name: 'Maha', stage: 'viewing', stage_ts: NOW - HOUR, first_reply_ts: NOW - HOUR });
  await fn(h, await board(h, await h.login(OWNER)));
});

test('a second card is in the hand when the answer to the first one is drawn: it stays in the hand, and both moves are saved', () => scene(async (h, p) => {
  let answer; p.state.hold = new Promise((r) => { answer = r; });
  p.take('L1'); p.drop('offer'); await until(() => p.posts.length === 1, 'the first move');
  p.take('L2'); const held = p.cardOf('L2');
  answer(); await until(() => /Offer/.test(p.toast()), 'the word on the first move');
  assert.equal(held.isConnected, true, 'the board is not drawn over the hand');
  p.drop('contacted'); await until(() => p.posts.length === 2, 'the second move');
  await until(() => p.stageOf('L1') === 'offer' && p.stageOf('L2') === 'contacted', 'both cards in their new columns');
  assert.equal(h.db.getLead('L1').stage, 'offer'); assert.equal(h.db.getLead('L2').stage, 'contacted'); assert.deepEqual(p.went, []);
}));

test('the value that Move itself filled in is nobody’s typing: once the panel is closed, a page whose sign-in has ended opens the login', () => scene(async (h, p) => {
  p.click(p.one('mv-L1')); p.click(p.one('mover').querySelector('[data-won]')); assert.equal(p.one('mover').querySelector('input[name=value_sar]').value, '900000');
  p.state.signedOut = true;
  await p.api.redraw(); assert.deepEqual(p.went, [], 'not under an open panel');
  p.click(p.one('mover').querySelectorAll('button').find((b) => b.hasAttribute('data-close')));
  await p.api.redraw(); await until(() => p.went.length > 0, 'the login');
  assert.deepEqual(p.went, ['reload']);
}));
