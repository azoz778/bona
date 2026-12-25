/**
 * The real browser scripts of the new look on the page the server really makes, against the real routes: a stand-in browser (mini-dom.mjs)
 * with an address, posts and readings. `open(h, cookie, path, scripts)`; `opt.wide` false is a phone.
 */
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { ASSETS } from '../../lib/dashboard/assets.mjs';
import { parse, El } from './mini-dom.mjs';

const script = (name) => ASSETS.get(`/dashboard/${name}`).body.toString('utf8');
export const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
/** Until `fn` holds, at most two seconds. */
export const until = async (fn, what) => { for (let i = 0; i < 200; i += 1) { if (fn()) return; await wait(10); } assert.fail(`never came: ${what}`); };

/** What the small page does not know and these scripts ask for: a name, a typed value beside the server's own, a class name. */
Object.defineProperties(El.prototype, {
  name: { get() { return this.attrs.get('name') ?? ''; } }, className: { get() { return this.attrs.get('class') ?? ''; }, set(v) { this.attrs.set('class', String(v)); } }, getClientRects: { value() { return [1]; } },
  defaultValue: { get() { return this.attrs.get('value') ?? ''; } },
  value: { get() { return this.typed ?? this.attrs.get('value') ?? ''; }, set(v) { if (this.tag === 'textarea' || (this.tag === 'input' && this.attrs.get('type') !== 'hidden')) this.typed = String(v); else this.attrs.set('value', String(v)); } },
  href: { get() { return this.attrs.get('href'); }, set(v) { this.attrs.set('href', String(v)); } },
  checked: { get() { return this.attrs.has('checked'); }, set(v) { if (v) this.attrs.set('checked', ''); else this.attrs.delete('checked'); } },
  open: { get() { return this.attrs.has('open'); }, set(v) { if (v) this.attrs.set('open', ''); else this.attrs.delete('open'); } },
});

export async function open(h, cookie, path, scripts, opt = {}) {
  const res = await h.get(path, cookie); const base = new URL(res.url).origin;
  const root = parse(await res.text()); const one = (id) => root.querySelector(`#${id}`);
  const heard = {}; const hear = (k, f) => { (heard[k] ??= []).push(f); };
  let at = new URL(res.url); const visits = [];
  const went = []; const posts = []; const state = { signedOut: false, hold: null, readings: 0 };
  const fire = (k, target, over = {}) => {
    const e = { target, button: 0, buttons: 1, pointerType: 'mouse', pointerId: 1, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...over };
    for (const f of heard[k] ?? []) if (!e.stopped) f(e);
    return e;
  };
  const click = (target) => { const e = fire('click', target); const b = target.closest('button'); if (!e.defaultPrevented && !e.stopped && b?.getAttribute('type') === 'submit') fire('submit', b.closest('form'), { submitter: b }); };
  El.prototype.click = function press() { click(this); };
  El.prototype.requestSubmit = function send() { fire('submit', this); };
  El.prototype.dispatchEvent = function tell(e) { fire(e.type, this); };
  const context = {
    document: { activeElement: null, visibilityState: 'visible', body: root.querySelector('body'), addEventListener: hear, dispatchEvent: (e) => fire(e.type, root), createElement: (t) => new El(t), getElementById: one,
      querySelector: (s) => (s.startsWith('meta') ? { content: root.querySelector(s).getAttribute('content') } : root.querySelector(s)), querySelectorAll: (s) => root.querySelectorAll(s),
      elementsFromPoint: (x) => { const c = root.querySelectorAll('.col')[Math.floor(x / 200)]; return c ? [c.querySelector('ul')] : []; } },
    location: { get href() { return at.href; }, get pathname() { return at.pathname; }, get search() { return at.search; }, get hash() { return at.hash; }, reload: () => went.push('reload'), assign: (u) => went.push(u) },
    history: { replaceState: (a, b, u) => { at = new URL(u, at); }, pushState: (a, b, u) => { visits.push(at.href); at = new URL(u, at); } },
    addEventListener: hear, matchMedia: () => ({ matches: opt.wide !== false }), getSelection: () => null, Event: class { constructor(t) { this.type = t; } }, CustomEvent: class { constructor(t) { this.type = t; } },
    setTimeout: (f, ms = 0) => (ms > 5000 ? 0 : setTimeout(f, ms)), clearTimeout, setInterval: () => 0, clearInterval() {}, AbortController, encodeURIComponent, Promise, JSON, Date, Object, Array, String, Boolean, Number, Math, WeakMap, URL, URLSearchParams,
    FormData: class { constructor(f) { this.f = f; } forEach(cb) { for (const i of this.f.querySelectorAll('input, textarea, select')) if (i.getAttribute('type') !== 'radio' || i.checked) cb(i.value, i.name); } },
    // One that watches a button for `disabled` (mini-dom's `watch`).
    MutationObserver: class { constructor(f) { this.f = f; } observe(e) { this.e = e; e.watch = () => this.f([], this); } disconnect() { this.e.watch = null; } },
    DOMParser: class { parseFromString(s) { const r = parse(s); return { body: r.querySelector('body'), getElementById: (id) => r.querySelector(`#${id}`) }; } },
    fetch: async (u, init = {}) => {
      if (state.signedOut) return init.method === 'POST' ? { status: 401, ok: false, json: async () => ({ error: 'unauthorized' }) } : { redirected: true, status: 200, ok: true, text: async () => '' };
      if (init.method === 'POST') { posts.push(JSON.parse(init.body)); return h.json(u, posts.at(-1), cookie); }
      state.readings += 1;
      await state.hold;
      return fetch(base + u, { headers: { ...init.headers, Cookie: cookie } });
    },
  };
  context.window = context;
  vm.createContext(context);
  for (const s of scripts) vm.runInContext(script(s), context, { filename: s });
  /** The browser's Back. */
  const back = () => { at = new URL(visits.pop()); fire('popstate', context.window); };
  return { root, one, went, posts, state, click, fire, back, address: () => at.pathname + at.search + at.hash, heard, api: context.bonaDay, toast: () => root.querySelector('[data-toast]').textContent };
}
