/* A browser small enough to run the website chat's controller (src/components/concierge/client.ts) under
   `node --test`: the real controller, its real page wiring (astro:page-load / astro:before-swap through lifecycle.mjs)
   and the real bubble builders (render.ts), on a fake panel, a fake sessionStorage and a fake API whose answers the
   test gives by hand. Nothing here reaches a network.

   client.ts is TypeScript, which Node runs as it is (type stripping, as for the tests that import src/lib/i18n.ts).
   Three of its imports are not files Node can load here: `astro:transitions/client` exists only in the site build, and
   `./api` (HTTP) and `./call` (WebRTC) are replaced by fakes. The resolve hook below gives each its stand-in, and adds
   the `.ts` that the site's bundler adds to `./render` and `./attr`. */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const CLIENT = new URL('../../src/components/concierge/client.ts', import.meta.url).href;
const standIn = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STAND_INS = {
  'astro:transitions/client': standIn('export const navigate = (path) => globalThis.__conciergeTest.navigate(path);'),
  './api': standIn(`
    export const postJson = (...args) => globalThis.__conciergeTest.postJson(...args);
    export const postBeacon = (...args) => globalThis.__conciergeTest.postBeacon(...args);
    export const resolveApiBase = (base) => base;
    export const statusOf = (err) => (err && typeof err.status === 'number' ? err.status : 0);`),
  './call': standIn(`
    export const browserSupportsCall = () => false;
    export class CallSession {
      state = { status: 'idle', callId: null, muted: false, startedAt: null, endedAt: null, maxSeconds: 300, cards: [], errorKind: null, endedHidden: false };
      onChange = () => {};
      get active() { return false; }
      async start() {}
      toggleMute() {}
      end() {}
      dispose() {}
    }`),
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((context.parentURL || '').split('?')[0] !== CLIENT) return nextResolve(specifier, context);
    if (STAND_INS[specifier]) return { url: STAND_INS[specifier], shortCircuit: true };
    if (specifier === './render' || specifier === './attr') return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
});

/** The parts of the panel the chat uses, by their `data-cg-…` hook in Concierge.astro. */
export const HOOKS = ['open', 'close', 'scrim', 'panel', 'new', 'retry', 'form', 'input', 'send', 'log', 'typing', 'quick', 'fallback', 'scroll'];
/** Hidden in the server-rendered markup until the controller shows them. */
export const HIDDEN_AT_FIRST = ['typing', 'quick', 'fallback'];
export const CHIP_TEXT = { en: 'Show me houses', ar: 'أرني البيوت' };

class El {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parts = {};
    this.lists = {};
    this.attrs = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.style = {};
    this.className = '';
    this.text = '';
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.scrollHeight = 0;
    const names = new Set();
    this.classList = {
      add: (...list) => { for (const n of list) names.add(n); },
      remove: (...list) => { for (const n of list) names.delete(n); },
      contains: (n) => names.has(n),
      toggle: (n, force) => { const on = force === undefined ? !names.has(n) : !!force; if (on) names.add(n); else names.delete(n); return on; },
    };
  }
  get childNodes() { return this.children; }
  get textContent() { return this.text + this.children.map((c) => c.textContent).join(''); }
  set textContent(value) { this.children = []; this.text = String(value ?? ''); }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  toggleAttribute(k, force) { const on = force === undefined ? !this.attrs.has(k) : !!force; if (on) this.attrs.set(k, ''); else this.attrs.delete(k); return on; }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  /** Runs the listeners the controller put on this element, as the browser would for that event. */
  fire(type, props = {}) {
    const event = { type, target: this, defaultPrevented: false, preventDefault() { event.defaultPrevented = true; }, stopPropagation() {}, ...props };
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    return event;
  }
  querySelector(selector) { return this.parts[selector] ?? null; }
  querySelectorAll(selector) { return this.lists[selector] ?? []; }
  closest() { return null; }
  contains() { return false; }
  focus() {}
  scrollTo() {}
}

/** One page's panel, as Concierge.astro renders it for that language (only what the chat touches). */
function makePage(locale) {
  const root = new El();
  for (const name of HOOKS) root.parts[`[data-cg-${name}]`] = new El();
  root.parts['[data-cg-pane="chat"]'] = new El();
  for (const name of HIDDEN_AT_FIRST) root.parts[`[data-cg-${name}]`].hidden = true;
  const chip = new El('button');
  chip.dataset.text = CHIP_TEXT[locale];
  root.lists['[data-cg-quick-btn]'] = [chip];
  const form = root.parts['[data-cg-form]'];
  form.requestSubmit = () => form.fire('submit');
  root.dataset.config = JSON.stringify({
    enabled: true, apiBase: 'https://api.example.test', webCall: false, locale, name: 'Bona',
    waHref: 'https://wa.example.test/966500000000?text=hello', propertiesBase: locale === 'ar' ? '/ar/properties/' : '/properties/',
    strings: { opening: 'Opening the page…', restarted: locale === 'ar' ? 'أُعيد تشغيل المساعد، ولا يتذكر رسائلك السابقة.' : 'The assistant restarted and does not remember your earlier messages.', view: 'View', you: 'You', agent: 'Bona', sqm: 'sqm', whatsapp: 'WhatsApp' },
    plurals: { bed: { en: ['bed', 'beds'], ar: {} }, bath: { en: ['bath', 'baths'], ar: {} } },
  });
  return root;
}

/** What one entry of the chat log shows: "user: …", "agent: …" or "note: …". */
function line(node) {
  const who = /cg-msg-(agent|user)/.exec(node.className);
  if (who) return `${who[1]}: ${node.children.find((c) => c.className === 'cg-bubble')?.textContent}`;
  if (node.className === 'cg-note') return `note: ${node.textContent}`;
  return node.className;
}

/** Lets every promise chain that is ready run to its end. */
export const settle = () => new Promise((resolve) => setImmediate(resolve));

let tabs = 0;

/**
 * Opens a document of the site in a tab and loads the chat's controller into it (a new copy for every call, as a new
 * document gets). Give the `storage` of an earlier chat to make it the same tab after a full reload.
 * @param {{ locale?: 'en'|'ar', pathname?: string, storage?: Map<string, string> }} [o]
 */
export async function startChat({ locale = 'en', pathname = '/', storage = new Map() } = {}) {
  const api = {
    /** Every POST of the chat, oldest first. A request waits until the test answers it. */
    calls: [],
    beacons: [],
    navigated: [],
    postJson: (base, path, body) => new Promise((resolve, reject) => { api.calls.push({ path, body, resolve, reject, answered: false }); }),
    postBeacon: (base, path, body) => { api.beacons.push({ path, body }); },
    navigate: (path) => { api.navigated.push(path); },
  };
  const sessionStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
    removeItem: (k) => { storage.delete(k); },
  };
  const pageEvents = new Map();
  let root = makePage(locale);
  const document = {
    body: new El('body'),
    activeElement: null,
    addEventListener: (type, fn) => { pageEvents.set(type, [...(pageEvents.get(type) ?? []), fn]); },
    querySelector: (selector) => (selector === '[data-concierge]' ? root : null),
    querySelectorAll: () => [],
    createElement: (tag) => new El(tag),
    createElementNS: (ns, tag) => new El(tag),
  };
  const window = {
    location: { origin: 'https://bona.example.test', hostname: 'bona.example.test', pathname, search: '' },
    // Reduced motion: the panel's focus timer is then 0 ms, so no test waits on an animation.
    matchMedia: (query) => ({ matches: query.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id),
  };
  globalThis.__conciergeTest = api;
  globalThis.window = window;
  globalThis.document = document;
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  Object.defineProperty(globalThis, 'sessionStorage', { value: sessionStorage, configurable: true, writable: true });

  await import(`${CLIENT}?tab=${++tabs}`);
  const page = (type) => { for (const fn of pageEvents.get(type) ?? []) fn(); };
  page('astro:page-load');

  const part = (name) => root.parts[`[data-cg-${name}]`];
  const chat = {
    api,
    storage,
    get input() { return part('input'); },
    get sendButton() { return part('send'); },
    get quick() { return part('quick'); },
    /** The chat log as the visitor reads it. */
    log: () => part('log').children.map(line),
    /** What sessionStorage holds under `key`, parsed (null: nothing). */
    saved: (key) => (storage.has(key) ? JSON.parse(storage.get(key)) : null),
    /** Every saved copy of the chat, whatever its key. */
    savedChats: () => [...storage.keys()].filter((k) => k.startsWith('bona.chat')).map((k) => JSON.parse(storage.get(k))),
    /** The visitor taps the pill. */
    open: () => { part('open').fire('click'); },
    type: (text) => { part('input').value = text; part('input').fire('input'); },
    /** Enter in the text box. */
    enter: () => { part('input').fire('keydown', { key: 'Enter', shiftKey: false, isComposing: false }); },
    /** Types a message and presses Enter. */
    say: (text) => { chat.type(text); chat.enter(); },
    /** The visitor taps the quick-reply chip. */
    tapChip: () => { root.lists['[data-cg-quick-btn]'][0].fire('click'); },
    newConversation: () => { part('new').fire('click'); },
    /** "Try again" on the offline card. */
    retry: () => { part('retry').fire('click'); },
    /** The requests that still wait for an answer. */
    waiting: () => api.calls.filter((c) => !c.answered),
    /** The API answers the oldest waiting request. */
    answer: async (value) => {
      const call = api.calls.find((c) => !c.answered);
      assert.ok(call, 'a request is waiting for an answer');
      call.answered = true;
      call.resolve(value);
      await settle();
    },
    /** The oldest waiting request fails (no `status`: the API cannot be reached). */
    fail: async (error = new Error('network')) => {
      const call = api.calls.find((c) => !c.answered);
      assert.ok(call, 'a request is waiting for an answer');
      call.answered = true;
      call.reject(error);
      await settle();
    },
    /** An in-site page change (the header's language switch, a link, Back): the old page lets go, the new one binds. */
    goTo: (next) => {
      page('astro:before-swap');
      root = makePage(next.locale);
      window.location.pathname = next.pathname;
      page('astro:page-load');
    },
  };
  return chat;
}
