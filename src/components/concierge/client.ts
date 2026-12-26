/* Concierge panel controller: the chat with Bona's AI assistant, and the website voice call.

   Lifecycle: the module runs once. The controller lives in module scope and re-binds to the DOM on every
   `astro:page-load`, releasing it on `astro:before-swap` — so a conversation (and a running voice call) survive
   in-site navigation, while the per-page WhatsApp deep link is re-rendered normally.
   Chat state is mirrored into sessionStorage so a hard reload restores it too — versioned, validated on the way
   back in, and dropped after two hours (see STATE_VERSION below and docs/qa/concierge/README.md).
   The website voice call (design 2026-12-12): when the panel first opens on a page, the API is asked whether a call
   can start (/v1/call/status); only a yes shows "Talk to our AI now" above the phone line. A call takes the chat's
   place with the call view; closing the panel or leaving the site ends it, an in-site page swap does not. */

import { navigate } from 'astro:transitions/client';
import { postBeacon, postJson, resolveApiBase, statusOf, type Card, type CallStatusResponse, type ChatAction, type ChatMessageResponse, type ChatSessionResponse } from './api';
import { bubble, el, listingCard, note, type ConciergeConfig } from './render';
import { visitorAttr } from './attr';
import { browserSupportsCall, CallSession, type CallStatus } from './call';
import { createConciergeLifecycle } from './lifecycle.mjs';

type Item =
  | { t: 'agent'; text: string }
  | { t: 'user'; text: string }
  | { t: 'card'; card: Card }
  | { t: 'wa'; text: string }
  | { t: 'note'; text: string };

interface ChatState { sessionId: string | null; items: Item[]; greeted: boolean; quickUsed: boolean }

const UI_KEY = 'bona.concierge.ui';
/* One saved chat for the tab, whatever the language of the page: a visitor who changes language mid-chat (the header's
   switch, or the assistant opening an /ar/ page) stays in the same conversation. */
const CHAT_KEY = 'bona.chat';
/* Until 22 Dec 2026 the chat was saved once per page language, and coming back to the first language put that older
   copy over the live chat. A tab can still hold such copies: savedChat() reads them one last time. */
const OLD_CHAT_KEYS = ['bona.chat.en', 'bona.chat.ar'];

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
/** Erases the saved chat, and the copies an older build left under the two language keys. */
const dropChats = () => { for (const key of [CHAT_KEY, ...OLD_CHAT_KEYS]) drop(key); };
/** When a saved copy was written; a copy that does not say never wins over another. */
const savedAtOf = (raw: unknown): number => {
  const at = raw && typeof raw === 'object' ? (raw as { savedAt?: unknown }).savedAt : null;
  return typeof at === 'number' && Number.isFinite(at) ? at : -Infinity;
};
/** The saved chat. A copy left under a language key is erased; when it is newer than the chat under CHAT_KEY (or there
    is none) it is moved there first. So the newest copy wins, and an older one never replaces it. */
function savedChat(): unknown {
  let newest = read(CHAT_KEY);
  let moved = false;
  for (const key of OLD_CHAT_KEYS) {
    const old = read(key);
    drop(key);
    if (savedAtOf(old) > savedAtOf(newest)) { newest = old; moved = true; }
  }
  if (moved) write(CHAT_KEY, newest);
  return newest;
}

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** 83 -> "1:23". */
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.max(0, Math.floor(seconds % 60))).padStart(2, '0')}`;
/** After a call ends, the call view goes back to the chat on its own after this long (an error stays until Back). */
const BACK_AFTER_MS = 1500;
/** The browser's microphone question still open after this long: the status line asks the visitor to allow it. */
const PERMISSION_HINT_MS = 2000;
/** The call's live region is written this long after a change of state (review 148 #9): see paintCall. */
const ANNOUNCE_DELAY_MS = 150;
/** A touch screen: focusing the chat's text box there opens the keyboard over the chat. */
const touchScreen = () => window.matchMedia('(pointer: coarse)').matches;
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
  private call = new CallSession();

  private open = false;
  /** Can a voice call start? Asked once per page view, when the panel first opens; only 'yes' shows the talk button. */
  private talk: 'unknown' | 'asking' | 'yes' | 'no' = 'unknown';
  /** What the panel shows under the bar: the chat, or the call view. */
  private view: 'chat' | 'call' = 'chat';
  /** The call state the last render saw: the end of a call is acted on once. */
  private seen: CallStatus = 'idle';
  private announced = '';
  private announceTimer = 0;
  private ticker = 0;
  private backTimer = 0;
  private permissionTimer = 0;
  private permissionHint = false;
  /** The call view's "Call ended" notes, read at bind: a call can end during an in-site page swap, while no page is
      bound and the markup they live in is gone (review 148 #8). */
  private endNotes: { ended?: string; endedHidden?: string } = {};
  private busy = false;
  /** Counts conversations: "New conversation" starts the next one, and work begun for an older one never writes into it. */
  private epoch = 0;
  private typing = false;
  private offline = false;
  private lastSent = '';
  private modal = false;
  private navTimer = 0;
  private off: (() => void)[] = [];

  constructor() {
    this.call.onChange = () => this.renderCall();
  }

  /* ---------------------------------------------------------------- binding */

  bind(root: HTMLElement) {
    this.root = root;
    try { this.cfg = JSON.parse(root.dataset.config || '{}') as ConciergeConfig; } catch { return; }
    if (!this.cfg?.enabled) return;
    this.cfg.apiBase = resolveApiBase(this.cfg.apiBase);
    const status = this.q('[data-cg-call-status]');
    this.endNotes = { ended: status?.dataset.ended, endedHidden: status?.dataset.endedHidden };

    const on = <K extends keyof HTMLElementEventMap>(target: EventTarget | null, type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      if (!target) return;
      target.addEventListener(type, fn as EventListener, opts);
      this.off.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };

    on(this.q('[data-cg-open]'), 'click', () => this.setOpen(true));
    on(this.q('[data-cg-close]'), 'click', () => this.setOpen(false));
    on(this.q('[data-cg-scrim]'), 'click', () => this.setOpen(false));
    // send() hides the chips itself once it has taken the text. Hiding them here first marked them used for good when
    // send() then refused the text (a reply or the greeting still on its way), and the chip was lost.
    this.root.querySelectorAll<HTMLButtonElement>('[data-cg-quick-btn]').forEach(btn =>
      on(btn, 'click', () => { this.send(btn.dataset.text || btn.textContent || ''); }));
    on(this.q('[data-cg-new]'), 'click', () => void this.reset());
    on(this.q('[data-cg-retry]'), 'click', () => void this.retry());
    on(this.q('[data-cg-talk]'), 'click', () => this.startTalk());
    on(this.q('[data-cg-mute]'), 'click', () => this.call.toggleMute());
    on(this.q('[data-cg-end]'), 'click', () => this.call.end());
    on(this.q('[data-cg-back]'), 'click', () => this.backToChat(true));
    // A new page view asks the API again (a call slot may have freed up, or the day's minutes run out).
    if (this.talk !== 'asking') this.talk = 'unknown';

    const form = this.q<HTMLFormElement>('[data-cg-form]');
    const input = this.q<HTMLTextAreaElement>('[data-cg-input]');
    // The text box is emptied only when send() took the text: while a reply (or the greeting) is on its way the text
    // stays in the box. Enter comes through here too (requestSubmit), and a disabled Send button does not stop Enter.
    on(form, 'submit', e => { e.preventDefault(); if (input && this.send(input.value)) { input.value = ''; this.grow(input); } });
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
    // A call still running (an in-site page swap) comes back on the call view, with its End and Mute in view.
    this.view = this.call.active ? 'call' : 'chat';
    this.applyView();
    this.renderCall();
    if (ui?.open || this.call.active) this.setOpen(true, undefined, false);
  }

  /** sessionStorage is not trusted: another version, older than two hours, or a malformed item and it is dropped. */
  private loadChat() {
    const key = CHAT_KEY;
    const raw = savedChat() as Partial<StoredChat> | null;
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
    write(CHAT_KEY, payload);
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
        const target = this.q<HTMLElement>(this.view === 'call' ? '[data-cg-end]' : '[data-cg-input]');
        window.setTimeout(() => (target ?? panel).focus({ preventScroll: true }), reduced() ? 0 : 220);
      } else {
        panel.focus({ preventScroll: true });
      }
      this.askTalk();
      void this.ensureSession();
      this.scrollLog(false);
    } else {
      // Once the panel is shut there is no visible way to stop a call, so closing is what stops it.
      if (this.call.active) this.call.end();
      if (this.view === 'call') this.backToChat(false);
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

  /** Takes the text and sends it. false = not taken (no text, or a reply or the greeting is still on its way): nothing
      was shown or sent, so the caller keeps what the visitor typed. The answer is known at once; the reply comes later. */
  private send(raw: string): boolean {
    const text = (raw || '').trim();
    if (!text || !this.cfg || this.busy) return false;
    void this.deliver(text);
    return true;
  }

  /** `again`: a second try of a message the chat already shows. */
  private async deliver(text: string, again = false) {
    this.hideQuick();
    this.lastSent = text;
    if (!again) this.push({ t: 'user', text });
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
        // The new session has no memory of this chat: tell the visitor once, in the chat, before the reply.
        this.push({ t: 'note', text: this.cfg!.strings.restarted });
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
    if (this.lastSent && !this.busy) void this.deliver(this.lastSent, true);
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

  /* -------------------------------------------------------------------- call */

  /** Asks the API, once per page view, whether a call can start. Only an explicit yes shows the talk button; no
      answer, an error, or a browser without WebRTC or a microphone API keeps the phone bar as it is. */
  private askTalk() {
    if (!this.cfg || !this.cfg.webCall || this.talk !== 'unknown' || !browserSupportsCall()) return;
    if (!this.q('[data-cg-talk]')) return;
    this.talk = 'asking';
    postJson<CallStatusResponse>(this.cfg.apiBase, '/v1/call/status', {}, 5000)
      .then((res) => { this.talk = res?.available === true ? 'yes' : 'no'; })
      .catch(() => { this.talk = 'no'; })
      .finally(() => this.renderBar());
  }

  /** The bar under the head: the phone line alone, or the talk button with the phone line as its second line. During a
      call the call view has its own controls, and the bar steps aside. */
  private renderBar() {
    const bar = this.q('[data-cg-bar]');
    const talk = this.q<HTMLButtonElement>('[data-cg-talk]');
    const on = this.talk === 'yes' && !!talk;
    if (talk) talk.hidden = !on;
    if (bar) {
      bar.classList.toggle('is-talk', on);
      bar.hidden = this.view === 'call';
    }
  }

  /** Shows the chat or the call view (the bar steps aside during a call). */
  private applyView() {
    const callView = this.q('[data-cg-callview]');
    const onCall = this.view === 'call' && !!callView;
    const chat = this.q('[data-cg-pane="chat"]');
    if (chat) chat.hidden = onCall;
    if (callView) callView.hidden = !onCall;
    this.renderBar();
  }

  private startTalk() {
    if (!this.cfg || !this.q('[data-cg-callview]')) return;
    this.clearBack();
    this.view = 'call';
    this.applyView();
    if (!this.call.active) void this.call.start(this.cfg.apiBase, this.cfg.locale, window.location.pathname);
    // The talk button has just gone: keep the focus in the panel, on End (or on Back when it could not even start).
    this.focusCall();
  }

  private focusCall() {
    const end = this.q<HTMLButtonElement>('[data-cg-end]');
    const back = this.q<HTMLButtonElement>('[data-cg-back]');
    const target = this.call.active ? end : back;
    if (target && !target.closest('[hidden]')) target.focus({ preventScroll: true });
  }

  /** From the call view back to the chat (never while a call runs: its End and Mute must stay in view). */
  private backToChat(focus: boolean) {
    this.clearBack();
    if (this.call.active || this.view !== 'call') return;
    const panel = this.q('[data-cg-panel]');
    const active = document.activeElement;
    const hadFocus = !!panel && (panel.contains(active) || active === document.body || !active);
    this.view = 'chat';
    this.applyView();
    this.scrollLog(false);
    // On a touch screen the panel takes the focus, not the text box: that would open the keyboard over the chat.
    if (focus && this.open && hadFocus) this.q<HTMLElement>(touchScreen() ? '[data-cg-panel]' : '[data-cg-input]')?.focus({ preventScroll: true });
  }

  private clearBack() {
    if (this.backTimer) { window.clearTimeout(this.backTimer); this.backTimer = 0; }
  }

  /** The call is over: what it showed stays in the chat (a note and the homes' cards), and the view goes back to the
      chat after a moment. A call that never connected leaves nothing behind. */
  private afterCall() {
    const s = this.call.state;
    if (s.status === 'ended' && s.startedAt) {
      const ended = this.endNotes[s.endedHidden ? 'endedHidden' : 'ended'];
      if (ended) this.push({ t: 'note', text: ended });
      for (const card of s.cards) this.push({ t: 'card', card });
    }
    if (s.status === 'error' && s.errorKind === 'busy') this.talk = 'no';
    // End and Mute have just gone: a focus that was on them moves to Back to chat, not to the page.
    const view = this.q('[data-cg-callview]');
    const active = document.activeElement;
    if (view && (!active || active === document.body || view.contains(active))) this.focusCall();
    if (s.status === 'ended' && this.view === 'call') {
      this.clearBack();
      this.backTimer = window.setTimeout(() => { this.backTimer = 0; this.backToChat(true); }, BACK_AFTER_MS);
    }
  }

  private renderCall() {
    const s = this.call.state;
    const was = this.seen;
    this.seen = s.status;
    const justEnded = (was === 'permission' || was === 'connecting' || was === 'live' || was === 'speaking') && !this.call.active;
    // Waiting on the browser's microphone question: "Connecting…" first (a remembered permission answers at once),
    // then, if the question is still open, "Allow the microphone to start the call" (phones, live test 12 Dec).
    if (s.status === 'permission' && was !== 'permission') {
      this.permissionHint = false;
      if (this.permissionTimer) window.clearTimeout(this.permissionTimer);
      this.permissionTimer = window.setTimeout(() => {
        this.permissionTimer = 0;
        if (this.call.state.status !== 'permission') return;
        this.permissionHint = true;
        const v = this.q('[data-cg-callview]');
        if (this.root && this.cfg && v) this.paintCall(v);
      }, PERMISSION_HINT_MS);
    } else if (s.status !== 'permission') {
      if (this.permissionTimer) { window.clearTimeout(this.permissionTimer); this.permissionTimer = 0; }
      this.permissionHint = false;
    }
    if (this.call.active && s.startedAt) this.startTicker(); else this.stopTicker();

    const view = this.q('[data-cg-callview]');
    if (this.root && this.cfg && view) this.paintCall(view);
    if (justEnded) this.afterCall();
  }

  private paintCall(view: HTMLElement) {
    const s = this.call.state;
    view.setAttribute('data-state', s.status);

    // permission reads as connecting until the browser's microphone question has been open PERMISSION_HINT_MS.
    const key = s.status === 'permission' ? (this.permissionHint ? 'permission' : 'connecting')
      : s.status === 'ended' && s.endedHidden ? 'endedHidden' : s.status;
    const status = this.q('[data-cg-call-status]');
    if (status) {
      status.textContent = status.dataset[key] ?? '';
      status.hidden = s.status === 'error' || s.status === 'idle';
    }
    const orb = this.q('[data-cg-orb]');
    orb?.classList.toggle('is-speaking', s.status === 'speaking');
    orb?.classList.toggle('is-live', s.status === 'live' || s.status === 'speaking');

    const errorLine = this.q('[data-cg-call-error]');
    const kind = s.errorKind === 'mic' ? 'mic' : s.errorKind === 'busy' ? 'busy' : 'failed';
    const errorText = s.status === 'error' ? (errorLine?.dataset[kind] ?? '') : '';
    if (errorLine) {
      const textEl = errorLine.querySelector<HTMLElement>('[data-cg-call-error-text]');
      if (textEl) textEl.textContent = errorText;
      errorLine.hidden = !errorText;
    }

    // The live region speaks on a change of state, not on every turn between Listening and Speaking (that would talk
    // over the assistant).
    const say = s.status === 'error' ? `${errorText} ${errorLine?.querySelector('a')?.textContent ?? ''}`.trim()
      : s.status === 'idle' ? ''
      : (status?.dataset[s.status === 'speaking' ? 'live' : key] ?? '');
    const announce = this.q('[data-cg-call-announce]');
    if (announce && say !== this.announced) {
      this.announced = say;
      // On a later task, not this one (review 148 #9): the call view, and this live region in it, is unhidden in the same
      // task as the first status ("Connecting…"), and screen readers skip a change to a region that has only just
      // appeared. A newer state replaces one still waiting.
      if (this.announceTimer) window.clearTimeout(this.announceTimer);
      this.announceTimer = window.setTimeout(() => {
        this.announceTimer = 0;
        const region = this.q('[data-cg-call-announce]');
        if (region) region.textContent = say;
      }, ANNOUNCE_DELAY_MS);
    }

    const actions = this.q('[data-cg-call-actions]');
    if (actions) actions.hidden = !this.call.active;
    const mute = this.q<HTMLButtonElement>('[data-cg-mute]');
    if (mute) {
      mute.setAttribute('aria-pressed', String(s.muted));
      mute.disabled = s.status === 'permission';
    }
    const back = this.q<HTMLButtonElement>('[data-cg-back]');
    if (back) back.hidden = this.call.active || s.status === 'idle';

    const timer = this.q('[data-cg-call-timer]');
    if (timer) {
      timer.hidden = !s.startedAt || s.status === 'error';
      if (!timer.hidden) this.paintTimer();
    }

    const list = this.q('[data-cg-call-cards]');
    if (list && this.cfg) {
      // Re-render on the set of ids, not the count: two different homes are both "one card".
      const sig = s.cards.map((c) => c.id).join('|');
      if (list.dataset.sig !== sig) {
        list.dataset.sig = sig;
        list.textContent = '';
        for (const card of s.cards) list.append(listingCard(card, this.cfg));
      }
    }
  }

  /** Only the values change: the visually hidden "Call time:" label in the markup survives every tick. */
  private paintTimer() {
    const s = this.call.state;
    const value = this.q('[data-cg-call-timer-value]');
    const max = this.q('[data-cg-call-max]');
    if (s.startedAt && value) {
      const end = this.call.active ? Date.now() : (s.endedAt ?? Date.now());
      value.textContent = clock(Math.min(s.maxSeconds, Math.max(0, (end - s.startedAt) / 1000)));
    }
    if (max) max.textContent = ` / ${clock(s.maxSeconds)}`;
  }

  private startTicker() {
    if (this.ticker) return;
    this.ticker = window.setInterval(() => this.paintTimer(), 1000);
  }

  private stopTicker() {
    if (this.ticker) { window.clearInterval(this.ticker); this.ticker = 0; }
  }

  /** The page itself is going away (close, reload, real navigation): leave nothing running. */
  dispose() {
    if (this.navTimer) { window.clearTimeout(this.navTimer); this.navTimer = 0; }
    this.clearBack();
    this.stopTicker();
    this.call.dispose();
    // After the call's own end, whose last paint queues one more announcement.
    if (this.announceTimer) { window.clearTimeout(this.announceTimer); this.announceTimer = 0; }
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
