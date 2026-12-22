/** The REAL assets/inbox-tools.js run in a small fake page (fake document, fake XHR, fake timers): the page-level sequences. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../lib/dashboard/assets/inbox-tools.js'), 'utf8');

class Node_ {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.handlers = {}; this.parent = null; this.hidden = false; this.value = ''; this.style = {}; this.disabled = false; this.className = ''; this._text = ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k in this.attrs; }
  appendChild(n) { if (n.parent) n.parent.removeChild(n); n.parent = this; this.children.push(n); return n; }
  removeChild(n) { this.children = this.children.filter((c) => c !== n); n.parent = null; return n; }
  get firstChild() { return this.children[0] ?? null; }
  get lastChild() { return this.children.at(-1) ?? null; }
  set textContent(t) { this.children = []; this._text = String(t); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  addEventListener(t, f) { (this.handlers[t] ||= []).push(f); }
  fire(t, ev = {}) { for (const f of this.handlers[t] || []) f({ preventDefault() {}, ...ev }); }
  walk(f) { for (const c of this.children) { f(c); c.walk(f); } }
  querySelector(sel) { let found = null; this.walk((n) => { if (!found && n.tag === sel) found = n; }); return found; }
  closest() { return this.form ?? null; }
  click() { this.fire('click'); }
}

function page({ caption: _c } = {}) {
  const timers = [];
  const xhrs = [];
  const recorders = [];
  let reloads = 0;
  const tools = new Node_('div'); tools.attrs['data-bona-tools'] = ''; tools.attrs['data-attach'] = '';
  const form = new Node_('form'); form.attrs.action = '/v1/admin/inbox/LEAD-A/reply';
  const rev = new Node_('input'); rev.value = '4';
  const textarea = new Node_('textarea');
  tools.form = form;
  form.querySelector = (sel) => (sel === 'input[name=seen_rev]' ? rev : sel === 'textarea' ? textarea : null);
  const doc = new Node_('document');
  doc.querySelector = (sel) => (sel === '[data-bona-tools][data-attach]' ? tools : null);
  doc.createElement = (t) => new Node_(t);
  doc.createElementNS = (ns, t) => new Node_(t);
  doc.createTextNode = (t) => { const n = new Node_('#text'); n._text = t; return n; };
  doc.visibilityState = 'visible';
  class XHR {
    constructor() { this.upload = {}; this.headers = {}; xhrs.push(this); }
    open() {} setRequestHeader(k, v) { this.headers[k] = v; } send(body) { this.body = body; }
    answer(status, obj) { this.status = status; this.responseText = JSON.stringify(obj); this.onload(); }
  }
  const sandbox = {
    document: doc, XMLHttpRequest: XHR, crypto: globalThis.crypto, Uint8Array, encodeURIComponent, Number, String, Boolean, Math, Date, JSON, Object, Array, Promise,
    setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    location: { pathname: '/v1/admin/inbox/LEAD-A/reply', reload: () => { reloads += 1; } }, DOMParser: class {},
    addEventListener() {},
    Blob: class { constructor(parts, o) { this.size = parts.reduce((n, x) => n + (x.size || 0), 0); this.type = o?.type; } },
    File: class { constructor(parts, name, o) { this.size = parts.reduce((n, x) => n + (x.size || 0), 0); this.name = name; this.type = o?.type; } },
    MediaRecorder: class {
      static isTypeSupported() { return true; }
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; recorders.push(this); }
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; if (this.data) this.ondataavailable({ data: this.data }); this.onstop(); }
    },
  };
  sandbox.navigator = { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } };
  sandbox.URL = { createObjectURL: () => 'blob:x', revokeObjectURL() {} };
  sandbox.window = sandbox;
  vm.runInNewContext(SRC, sandbox, { filename: 'inbox-tools.js' });
  // find the controls the page built
  const all = [];
  tools.walk((n) => all.push(n));
  const byTag = (t) => all.filter((n) => n.tag === t);
  const inputs = byTag('input');
  const fileInput = inputs.find((n) => n.attrs.multiple !== undefined);
  const caption = inputs.find((n) => n.attrs.type === 'text');
  const msg = all.find((n) => n.attrs.role === 'status');
  const sendBtn = byTag('button').find((b) => /Send/.test(b.textContent));
  const pick = (name) => { fileInput.files = [{ name, size: 10 }]; fileInput.fire('change'); };
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
  const voiceBtn = byTag('button').find((b) => /Voice note/.test(b.textContent));
  return { recorders, voiceBtn, byTag, tools, textarea, caption, msg, sendBtn, pick, xhrs, timers, settle, reloads: () => reloads };
}

test('page: one file + caption sent cleanly: the caption is emptied, the line promises a reload, and the reload runs', async () => {
  const p = page();
  p.pick('plan.pdf');
  p.caption.value = 'Floor plan';
  p.sendBtn.click();
  await p.settle();
  assert.equal(p.xhrs[0].headers['X-Bona-Caption'], 'Floor%20plan');
  p.xhrs[0].answer(200, { ok: true, status: 'accepted', rev: 5 });
  await p.settle();
  assert.equal(p.caption.value, '');
  assert.match(p.msg.textContent, /Reloading the chat/);
  assert.equal(p.timers.length, 1);
  p.timers[0].f();
  assert.equal(p.reloads(), 1);
});

test('page: a caption changed DURING the send is new work: kept, no reload, no promise of one, a "Reload the chat" link', async () => {
  const p = page();
  p.pick('plan.pdf');
  p.caption.value = 'Floor plan';
  p.sendBtn.click();
  await p.settle();
  p.caption.value = 'something new';
  p.xhrs[0].answer(200, { ok: true, status: 'accepted', rev: 5 });
  await p.settle();
  for (const t of p.timers) t.f();
  assert.equal(p.caption.value, 'something new');
  assert.equal(p.reloads(), 0);
  assert.doesNotMatch(p.msg.textContent, /Reloading/);
  assert.ok(p.msg.querySelector('a'), 'the link is shown');
});

test('page: a second file after a clean send carries NO caption', async () => {
  const p = page();
  p.pick('plan.pdf');
  p.caption.value = 'Floor plan';
  p.sendBtn.click();
  await p.settle();
  p.xhrs[0].answer(200, { ok: true, status: 'accepted', rev: 5 });
  await p.settle();
  p.pick('photo.pdf');
  p.sendBtn.click();
  await p.settle();
  assert.equal(p.xhrs.length, 2);
  assert.equal(p.xhrs[1].headers['X-Bona-Caption'], undefined);
});

test('L2: a new recording clears the earlier preview first; when it fails, no preview stays and the page is not held for ever', async () => {
  const p = page();
  // first recording: some bytes, stopped -> a preview is open (the page is held)
  p.voiceBtn.click();
  await p.settle();
  p.recorders[0].data = { size: 100 };
  p.recorders[0].stop();
  assert.ok(p.tools.hasAttribute('data-bona-busy'), 'a preview is open: held');
  // second recording replaces it and records nothing
  p.voiceBtn.click();
  await p.settle();
  p.recorders[1].stop();
  assert.ok(!p.tools.hasAttribute('data-bona-busy'), 'the failed recording leaves no preview: not held');
  assert.match(p.msg.textContent, /Nothing was recorded/);
});
