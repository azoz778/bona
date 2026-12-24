/**
 * A very small page to run one of our own browser scripts in: the elements of real server HTML, simple selectors (`a[data-x]`,
 * `.a.b`, `button[value=won]`, lists with a comma) and events that travel up. Only what the scripts of the new look use; no layout.
 */
const VOID = new Set(['input', 'img', 'hr', 'br', 'meta', 'link', 'path', 'circle', 'rect', 'line']);
const text = (s) => s.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

const tests = new Map();
function test(sel) {
  if (!tests.has(sel)) {
    const parts = [...sel.matchAll(/^[a-z][\w-]*|\.[\w-]+|#[\w-]+|\[([\w-]+)(?:="?([^"\]]*)"?)?\]/g)].map((m) => (e) => {
      if (m[0][0] === '.') return e.classList.contains(m[0].slice(1));
      if (m[0][0] === '#') return e.id === m[0].slice(1);
      if (m[1]) return e.attrs.has(m[1]) && (m[2] === undefined || e.attrs.get(m[1]) === m[2]);
      return e.tag === m[0];
    });
    if (!parts.length || /[\s>+~:]/.test(sel)) throw new Error(`mini-dom does not know the selector ${sel}`);
    tests.set(sel, (e) => parts.every((p) => p(e)));
  }
  return tests.get(sel);
}

export class El {
  constructor(tag, attrs = new Map()) {
    this.tag = tag; this.tagName = tag.toUpperCase(); this.attrs = attrs; this.childNodes = []; this.parentNode = null; this.style = {}; this.heard = {}; this.scrollLeft = 0;
    this.rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    const own = this;
    this.dataset = new Proxy({}, { get: (_, k) => own.attrs.get(`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`), set: (_, k, v) => { own.attrs.set(`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, String(v)); return true; } });
    this.classList = { list: () => (own.attrs.get('class') ?? '').split(/\s+/).filter(Boolean), contains(c) { return this.list().includes(c); }, add(c) { this.toggle(c, true); }, remove(c) { this.toggle(c, false); },
      toggle(c, on = !this.contains(c)) { own.attrs.set('class', [...this.list().filter((x) => x !== c), ...(on ? [c] : [])].join(' ')); } };
  }
  get id() { return this.attrs.get('id') ?? ''; }
  get value() { return this.attrs.get('value') ?? ''; } set value(v) { this.attrs.set('value', String(v)); }
  get disabled() { return this.attrs.has('disabled'); } set disabled(v) { if (v) this.attrs.set('disabled', ''); else this.attrs.delete('disabled'); this.watch?.(); }
  get hidden() { return this.attrs.has('hidden'); } set hidden(v) { if (v) this.attrs.set('hidden', ''); else this.attrs.delete('hidden'); }
  get href() { return this.attrs.get('href'); }
  get content() { const f = new El('#fragment'); f.childNodes = this.childNodes; return f; }
  get isConnected() { return this.tag === 'html' || Boolean(this.parentNode?.isConnected); }
  get nextSibling() { const l = this.parentNode?.childNodes ?? []; return l[l.indexOf(this) + 1] ?? null; }
  get textContent() { return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); } set textContent(v) { this.childNodes = [String(v)]; }
  getAttribute(k) { return this.attrs.get(k) ?? null; } setAttribute(k, v) { this.attrs.set(k, String(v)); } removeAttribute(k) { this.attrs.delete(k); } hasAttribute(k) { return this.attrs.has(k); }
  matches(sel) { return sel.split(',').some((s) => test(s.trim())(this)); }
  closest(sel) { for (let e = this; e; e = e.parentNode) if (e.matches(sel)) return e; return null; }
  contains(e) { for (let x = e; x; x = x.parentNode) if (x === this) return true; return false; }
  querySelectorAll(sel) { return this.childNodes.flatMap((c) => (typeof c === 'string' ? [] : [...(c.matches(sel) ? [c] : []), ...c.querySelectorAll(sel)])); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  remove() { if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((c) => c !== this); this.parentNode = null; }
  insertBefore(e, before) { const all = e.tag === '#fragment' ? e.childNodes : [e]; for (const c of all) { if (typeof c !== 'string') { c.remove(); c.parentNode = this; } const i = before ? this.childNodes.indexOf(before) : -1; if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c); } return e; }
  appendChild(e) { return this.insertBefore(e, null); } prepend(e) { return this.insertBefore(e, this.childNodes.find((c) => typeof c !== 'string') ?? null); }
  replaceChildren(...all) { for (const c of [...this.childNodes]) if (typeof c !== 'string') c.remove(); this.childNodes = []; all.forEach((c) => this.appendChild(c)); }
  cloneNode() { const c = new El(this.tag, new Map(this.attrs)); this.childNodes.forEach((k) => { const n = typeof k === 'string' ? k : k.cloneNode(true); if (typeof n !== 'string') n.parentNode = c; c.childNodes.push(n); }); return c; }
  getBoundingClientRect() { return this.rect; } scrollIntoView(o) { this.scrolledTo = o; } focus() { this.focused = true; } select() { this.selected = true; }
  addEventListener(k, f) { (this.heard[k] ??= []).push(f); }
  showModal() { this.attrs.set('open', ''); } close() { this.attrs.delete('open'); (this.heard.close ?? []).forEach((f) => f({ target: this })); } get open() { return this.attrs.has('open'); }
  setPointerCapture() {}
}

/** The elements of `html`; text stands in between as strings. */
export function parse(html) {
  const root = new El('html');
  let at = root;
  for (const m of html.replace(/<(style|title)[^>]*>[\s\S]*?<\/\1>/g, '').matchAll(/<!--[\s\S]*?-->|<\/([a-z][\w-]*)>|<([a-z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g)) {
    const [, end, tag, attrs, words] = m;
    if (words) { if (words.trim()) at.childNodes.push(text(words)); } else if (end) { for (let e = at; e && e !== root; e = e.parentNode) if (e.tag === end) { at = e.parentNode; break; } } else if (tag && tag !== 'html') {
      const e = new El(tag, new Map([...attrs.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map((a) => [a[1], text(a[2] ?? '')])));
      e.parentNode = at; at.childNodes.push(e);
      if (!VOID.has(tag)) at = e;
    }
  }
  return root;
}
