/* Concierge panel controller: the chat with Bona's AI assistant.

   Lifecycle: the module runs once. The controller lives in module scope and re-binds to the DOM on every
   `astro:page-load`, releasing it on `astro:before-swap` — so a conversation survives in-site navigation, while the
   per-page WhatsApp deep link is re-rendered normally.
   Chat state is mirrored into sessionStorage so a hard reload restores it too — versioned, validated on the way
   back in, and dropped after two hours (see STATE_VERSION below and docs/qa/concierge/README.md).
   The browser voice call (the old Call tab) is gone (PLAN T28): the panel head links to Bona's phone line instead. */

import { navigate } from 'astro:transitions/client';
import { postBeacon, postJson, resolveApiBase, statusOf, type Card, type ChatAction, type ChatMessageResponse, type ChatSessionResponse } from './api';
import { bubble, el, listingCard, note, type ConciergeConfig } from './render';
import { visitorAttr } from './attr';
import { createConciergeLifecycle } from './lifecycle.mjs';

type Item =
  | { t: 'agent'; text: string }
  | { t: 'user'; text: string }
  | { t: 'card'; card: Card }
  | { t: 'wa'; text: string }
  | { t: 'note'; text: string };

interface ChatState { sessionId: string | null; items: Item[]; greeted: boolean; quickUsed: boolean }

const UI_KEY = 'bona.concierge.ui';
const chatKey = (locale: string) => `bona.chat.${locale}`;

/* What is mirrored into sessionStorage. It can hold what the visitor typed — a phone number, a budget — so it is
   versioned, dropped after two hours, capped, and re-validated item by item before any of it reaches the DOM. */
const STATE_VERSION = 1;
const STATE_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_ITEMS = 60;

interface StoredChat { v: number; savedAt: number; sessionId: string | null; items: Item[]; greeted: boolean; quickUsed: boolean }

/** A stored item is only rendered if it is a shape this build knows how to render. */
function validItem(x: unknown): x is Item {
  if (!x || typeof x !== 'object') return false;
  const it = x as { t?: unknown; text?: unknown; card?: { id?: unknown; slug?: unknown } | null };
  if (it.t === 'agent' || it.t === 'user' || it.t === 'wa' || it.t === 'note') return typeof it.text === 'string';
  if (it.t === 'card') return !!it.card && typeof it.card === 'object' && typeof it.card.id === 'string' && typeof it.card.slug === 'string';
  return false;
}

const read = (key: string): unknown => {
  try { const raw = sessionStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; }
};
const write = (key: string, value: unknown) => {
  try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode / quota */ }
};
const drop = (key: string) => { try { sessionStorage.removeItem(key); } catch { /* ignore */ } };
/** One conversation can be saved under both locales (the visitor switched language mid-chat): erase both. */
const dropChats = () => { for (const l of ['en', 'ar']) drop(chatKey(l)); };

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const isSheet = () => window.matchMedia('(max-width: 639px)').matches;

/** Only ever navigate inside this site: API-supplied paths are resolved against our own origin. */
function samePath(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const url = new URL(raw, window.location.origin);
    if (url.origin !== window.location.origin) return null;
    return url.pathname + url.search + url.hash;
  } catch { return null; }
}

class Concierge {
  private cfg: ConciergeConfig | null = null;
  private root: HTMLElement | null = null;
  private q = <T extends HTMLElement = HTMLElement>(sel: string) => this.root?.querySelector<T>(sel) ?? null;

  private chat: ChatState = { sessionId: null, items: [], greeted: false, quickUsed: false };

  private open = false;
  private busy = false;
  /** Counts conversations: "New conversation" starts the next one, and work begun for an older one never writes into it. */
  private epoch = 0;
  private typing = false;
  private offline = false;
  private lastSent = '';
  private modal = false;
  private navTimer = 0;
  private off: (() => void)[] = [];

  /* ---------------------------------------------------------------- binding */

  bind(root: HTMLElement) {
    this.root = root;
    try { this.cfg = JSON.parse(root.dataset.config || '{}') as ConciergeConfig; } catch { return; }
    if (!this.cfg?.enabled) return;
    this.cfg.apiBase = resolveApiBase(this.cfg.apiBase);

    const on = <K extends keyof HTMLElementEventMap>(target: EventTarget | null, type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      if (!target) return;
      target.addEventListener(type, fn as EventListener, opts);
      this.off.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };

    on(this.q('[data-cg-open]'), 'click', () => this.setOpen(true));
    on(this.q('[data-cg-close]'), 'click', () => this.setOpen(false));
    on(this.q('[data-cg-scrim]'), 'click', () => this.setOpen(false));
    this.root.querySelectorAll<HTMLButtonElement>('[data-cg-quick-btn]').forEach(btn =>
      on(btn, 'click', () => { this.hideQuick(); void this.send(btn.dataset.text || btn.textContent || ''); }));
    on(this.q('[data-cg-new]'), 'click', () => void this.reset());
    on(this.q('[data-cg-retry]'), 'click', () => void this.retry());

    const form = this.q<HTMLFormElement>('[data-cg-form]');
    const input = this.q<HTMLTextAreaElement>('[data-cg-input]');
    on(form, 'submit', e => { e.preventDefault(); const v = input?.value ?? ''; if (input) { input.value = ''; this.grow(input); } void this.send(v); });
    on(input, 'keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form?.requestSubmit(); }
    });
    on(input, 'input', () => input && this.grow(input));

    on(this.q('[data-cg-panel]'), 'keydown', e => {
      if (e.key === 'Escape') { e.stopPropagation(); this.setOpen(false); }
      // Only the mobile sheet is modal. The desktop drawer sits beside the page, so Tab is free to leave it.
      else if (e.key === 'Tab' && this.modal) this.trap(e);
    });

    // Modality follows the viewport: keep it right if the panel is open while the window is resized or rotated.
    const mq = window.matchMedia('(max-width: 639px)');
    const onViewport = () => { if (this.open) { if (mq.matches) this.takeModal(); else this.releaseModal(); } };
    mq.addEventListener('change', onViewport);
    this.off.push(() => mq.removeEventListener('change', onViewport));

    // Page-level triggers ("Ask the AI assistant" links). Re-queried per page. A `data-concierge-tab` an old page may
    // still carry is ignored: there is only the chat.
    document.querySelectorAll<HTMLElement>('[data-concierge-trigger]').forEach(trigger =>
      on(trigger, 'click', e => {
        e.preventDefault();
        this.setOpen(true, trigger.dataset.conciergeMessage);
      }));

    this.restore();
  }

  unbind() {
    if (this.navTimer) { window.clearTimeout(this.navTimer); this.navTimer = 0; }
    this.releaseModal();
    for (const fn of this.off) fn();
    this.off = [];
    this.root = null;
  }

  /* ------------------------------------------------------------------ open */

  private restore() {
    const ui = read(UI_KEY) as { open?: boolean } | null;
    this.loadChat();
    this.renderChat();
    if (ui?.open) this.setOpen(true, undefined, false);
  }

  /** sessionStorage is not trusted: another version, older than two hours, or a malformed item and it is dropped. */
  private loadChat() {
    const key = chatKey(this.cfg!.locale);
    const raw = read(key) as Partial<StoredChat> | null;
    const fresh = !!raw && typeof raw === 'object' && raw.v === STATE_VERSION
      && typeof raw.savedAt === 'number' && Number.isFinite(raw.savedAt)
      && Date.now() - raw.savedAt <= STATE_TTL_MS && Array.isArray(raw.items);
    if (!fresh) {
      // Expired (or unreadable): the copy in memory from an earlier page of this tab goes with it.
      if (raw) {
        drop(key);
        this.epoch += 1;
        this.chat = { sessionId: null, items: [], greeted: false, quickUsed: false };
      }
      return;
    }
    this.chat = {
      sessionId: typeof raw!.sessionId === 'string' ? raw!.sessionId : null,
      items: (raw!.items as unknown[]).filter(validItem).slice(-MAX_ITEMS),
      greeted: !!raw!.greeted,
      quickUsed: !!raw!.quickUsed,
    };
  }

  private persistUi() { write(UI_KEY, { open: this.open }); }
  private persistChat() {
    if (this.chat.items.length > MAX_ITEMS) this.chat.items = this.chat.items.slice(-MAX_ITEMS);
    const payload: StoredChat = { v: STATE_VERSION, savedAt: Date.now(), ...this.chat };
    write(chatKey(this.cfg!.locale), payload);
  }

  setOpen(open: boolean, prefill?: string, focus = true) {
    if (!this.cfg?.enabled || !this.root) return;
    const panel = this.q('[data-cg-panel]');
    const scrim = this.q('[data-cg-scrim]');
    const opener = this.q<HTMLButtonElement>('[data-cg-open]');
    if (!panel || !opener) return;

    this.open = open;
    this.root.classList.toggle('is-open', open);
    if (!focus) panel.classList.add('cg-no-anim');
    panel.classList.toggle('is-open', open);
    panel.toggleAttribute('inert', !open);
    panel.setAttribute('aria-hidden', String(!open));
    scrim?.classList.toggle('is-open', open);
    opener.setAttribute('aria-expanded', String(open));
    if (!focus) requestAnimationFrame(() => panel.classList.remove('cg-no-anim'));

    if (open) {
      // A visitor opening the panel is a journey event; a panel restored after a page swap (focus=false) is not.
      if (focus) { try { (window as { bonaTrack?: (e: string, p?: Record<string, unknown>) => unknown }).bonaTrack?.('concierge_open', { tab: 'chat' }); } catch { /* ignore */ } }
      if (isSheet()) this.takeModal(); else this.releaseModal();
      if (prefill) {
        const input = this.q<HTMLTextAreaElement>('[data-cg-input]');
        if (input) { input.value = prefill; this.grow(input); }
      }
      if (focus) {
        const target = this.q<HTMLElement>('[data-cg-input]');
        window.setTimeout(() => (target ?? panel).focus({ preventScroll: true }), reduced() ? 0 : 220);
      } else {
        panel.focus({ preventScroll: true });
      }
      void this.ensureSession();
      this.scrollLog(false);
    } else {
      this.releaseModal();
      if (focus) opener.focus({ preventScroll: true });
    }
    this.persistUi();
  }

  /* --------------------------------------------------------- modal plumbing */

  private takeModal() {
    if (this.modal) return;
    this.modal = true;
    document.body.classList.add('concierge-open');
    this.q('[data-cg-panel]')?.setAttribute('aria-modal', 'true');
    for (const sel of ['main', 'footer', '[data-header]', '[data-drawer]']) document.querySelector(sel)?.setAttribute('inert', '');
  }

  private releaseModal() {
    if (!this.modal) return;
    this.modal = false;
    document.body.classList.remove('concierge-open');
    this.q('[data-cg-panel]')?.removeAttribute('aria-modal');
    for (const sel of ['main', 'footer', '[data-header]', '[data-drawer]']) document.querySelector(sel)?.removeAttribute('inert');
  }

  private trap(e: KeyboardEvent) {
    const panel = this.q('[data-cg-panel]');
    if (!panel) return;
    const items = Array.from(panel.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])'
    )).filter(n => !n.hasAttribute('hidden') && n.offsetParent !== null && n.tabIndex !== -1);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (e.shiftKey && (active === first || active === panel)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  }

  /* -------------------------------------------------------------------- chat */

  /** Opens a chat session. `announce` false is a silent re-open (an expired session) — no second greeting bubble. */
  private async openSession(announce: boolean) {
    const cfg = this.cfg!;
    const epoch = this.epoch;
    // `attr` (C4) is the only addition to the session body; it is omitted entirely when the attribution script is absent.
    const res = await postJson<ChatSessionResponse>(cfg.apiBase, '/v1/chat/session', { locale: cfg.locale, page: window.location.pathname, attr: visitorAttr() }, 15000);
    // The visitor chose "New conversation" while this session was opening: it belongs to the old one, so end it.
    if (epoch !== this.epoch) {
      if (res?.sessionId) postBeacon(cfg.apiBase, '/v1/chat/end', { sessionId: res.sessionId });
      return;
    }
    this.chat.sessionId = res?.sessionId || null;
    this.chat.greeted = true;
    if (announce && res?.greeting) this.push({ t: 'agent', text: res.greeting });
    else this.persistChat();
  }

  private postMessage(text: string): Promise<ChatMessageResponse> {
    const cfg = this.cfg!;
    return postJson<ChatMessageResponse>(cfg.apiBase, '/v1/chat/message', {
      sessionId: this.chat.sessionId, text, locale: cfg.locale, page: window.location.pathname,
    }, 30000);
  }

  private async ensureSession() {
    if (!this.cfg || this.chat.greeted || this.busy) return;
    const epoch = this.epoch;
    this.busy = true;
    this.setTyping(true);
    try {
      await this.openSession(true);
      if (epoch !== this.epoch) return;
      this.setOffline(false);
      if (!this.chat.quickUsed) this.showQuick();
    } catch {
      if (epoch === this.epoch) this.setOffline(true);
    } finally {
      this.setTyping(false);
      this.busy = false;
      if (epoch !== this.epoch) void this.ensureSession();
    }
  }

  private async send(raw: string) {
    const text = (raw || '').trim();
    if (!text || !this.cfg || this.busy) return;
    this.hideQuick();
    this.lastSent = text;
    this.push({ t: 'user', text });
    const epoch = this.epoch;
    this.busy = true;
    this.setTyping(true);
    this.setOffline(false);
    try {
      if (!this.chat.sessionId) await this.openSession(false);
      if (epoch !== this.epoch) return;
      let res: ChatMessageResponse;
      try {
        res = await this.postMessage(text);
      } catch (err) {
        // 404 = the server no longer knows this session (expired, or restarted). Open a fresh one, send once more,
        // and only fall through to the offline card if that fails too.
        if (statusOf(err) !== 404 || epoch !== this.epoch) throw err;
        this.chat.sessionId = null;
        this.chat.greeted = false;
        await this.openSession(false);
        if (epoch !== this.epoch) return;
        res = await this.postMessage(text);
      }
      // The visitor chose "New conversation" while this reply was on its way: it belongs to the old one.
      if (epoch !== this.epoch) return;
      for (const m of res?.messages ?? []) if (m?.text) this.push({ t: 'agent', text: m.text });
      for (const a of res?.actions ?? []) this.action(a);
    } catch {
      if (epoch === this.epoch) this.setOffline(true);
    } finally {
      this.setTyping(false);
      this.busy = false;
      if (epoch !== this.epoch) void this.ensureSession();
    }
  }

  private action(a: ChatAction) {
    if (!a || !this.cfg) return;
    if (a.type === 'show_listing' && a.listing?.id) { this.push({ t: 'card', card: a.listing }); return; }
    if (a.type === 'whatsapp') { this.push({ t: 'wa', text: a.message || '' }); return; }
    if (a.type === 'navigate') {
      const path = samePath(a.path);
      if (!path || path === window.location.pathname) return;
      this.push({ t: 'note', text: this.cfg.strings.opening });
      this.persistUi();
      if (this.navTimer) window.clearTimeout(this.navTimer);
      this.navTimer = window.setTimeout(() => {
        try { navigate(path); } catch { window.location.assign(path); }
      }, 600);
    }
  }

  private async retry() {
    this.setOffline(false);
    if (!this.chat.greeted) { await this.ensureSession(); return; }
    if (this.lastSent) { const t = this.lastSent; this.lastSent = ''; await this.send(t); }
  }

  private async reset() {
    if (!this.cfg) return;
    this.epoch += 1;
    if (this.chat.sessionId) postBeacon(this.cfg.apiBase, '/v1/chat/end', { sessionId: this.chat.sessionId });
    this.chat = { sessionId: null, items: [], greeted: false, quickUsed: false };
    dropChats();
    this.renderChat();
    this.setOffline(false);
    await this.ensureSession();
    this.q<HTMLTextAreaElement>('[data-cg-input]')?.focus({ preventScroll: true });
  }

  private push(item: Item) {
    this.chat.items.push(item);
    this.persistChat();
    const log = this.q('[data-cg-log]');
    if (log) { log.append(this.node(item)); this.scrollLog(true); }
  }

  private node(item: Item): HTMLElement {
    const c = this.cfg!;
    if (item.t === 'agent') return bubble('agent', item.text, c.strings.agent);
    if (item.t === 'user') return bubble('user', item.text, c.strings.you);
    if (item.t === 'card') return listingCard(item.card, c);
    if (item.t === 'note') return note(item.text);
    const wrap = el('div', 'cg-action');
    const a = el('a', 'cg-wa-btn', c.strings.whatsapp);
    a.href = item.text ? `${c.waHref.split('?')[0]}?text=${encodeURIComponent(item.text)}` : c.waHref;
    a.target = '_blank';
    a.rel = 'noopener';
    a.dataset.cta = 'concierge_whatsapp';
    wrap.append(a);
    return wrap;
  }

  private renderChat() {
    const log = this.q('[data-cg-log]');
    if (!log) return;
    log.textContent = '';
    for (const item of this.chat.items) log.append(this.node(item));
    if (this.chat.greeted && !this.chat.quickUsed) this.showQuick(); else this.hideQuick(false);
    this.scrollLog(false);
  }

  private showQuick() { const q = this.q('[data-cg-quick]'); if (q) q.hidden = false; }
  private hideQuick(persist = true) {
    const q = this.q('[data-cg-quick]');
    if (q) q.hidden = true;
    if (persist && !this.chat.quickUsed) { this.chat.quickUsed = true; this.persistChat(); }
  }

  private setTyping(on: boolean) {
    const t = this.q('[data-cg-typing]');
    if (t) t.hidden = !on;
    this.typing = on;
    this.updateComposer();
    if (on) this.scrollLog(true);
  }

  private setOffline(on: boolean) {
    this.offline = on;
    const f = this.q('[data-cg-fallback]');
    if (f) f.hidden = !on;
    this.updateComposer();
    if (on) this.scrollLog(true);
  }

  /** The composer is dead while the assistant is typing, and while the API is unreachable. */
  private updateComposer() {
    const send = this.q<HTMLButtonElement>('[data-cg-send]');
    const input = this.q<HTMLTextAreaElement>('[data-cg-input]');
    const off = this.offline;
    if (send) send.disabled = this.typing || off;
    if (input) input.disabled = off;
    this.q('[data-cg-pane="chat"]')?.classList.toggle('is-offline', off);
  }

  private scrollLog(smooth: boolean) {
    const s = this.q('[data-cg-scroll]');
    if (!s) return;
    const go = () => s.scrollTo({ top: s.scrollHeight, behavior: smooth && !reduced() ? 'smooth' : 'auto' });
    requestAnimationFrame(go);
  }

  private grow(input: HTMLTextAreaElement) {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
  }

  /** The page itself is going away (close, reload, real navigation): leave nothing running. */
  dispose() {
    if (this.navTimer) { window.clearTimeout(this.navTimer); this.navTimer = 0; }
  }
}

/* ------------------------------------------------------------------ lifecycle */

declare global { interface Window { __bonaConcierge?: Concierge } }

const widget = window.__bonaConcierge ?? (window.__bonaConcierge = new Concierge());
const lifecycle = createConciergeLifecycle<HTMLElement>({
  findRoot: () => document.querySelector<HTMLElement>('[data-concierge]'),
  bind: root => widget.bind(root),
  unbind: () => widget.unbind(),
  dispose: () => widget.dispose(),
});

document.addEventListener('astro:page-load', lifecycle.pageLoad);
/* An in-site swap keeps the conversation: the controller re-binds on the next page and re-opens the panel if it was open. */
document.addEventListener('astro:before-swap', lifecycle.beforeSwap);
window.addEventListener('pagehide', lifecycle.pageHide);
