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
  return { sandbox, rev, recorders, voiceBtn, byTag, tools, textarea, caption, msg, sendBtn, pick, xhrs, timers, settle, reloads: () => reloads };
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

test('page: Enter in the caption sends the files, never the text reply of the form around it', async () => {
  const p = page();
  p.pick('plan.pdf');
  p.caption.value = 'Floor plan';
  p.textarea.value = 'a reply that is not finished';
  let stopped = 0;
  const key = (more) => p.caption.fire('keydown', { key: 'Enter', preventDefault() { stopped += 1; }, ...more });
  key({ isComposing: true });
  key({ keyCode: 229 });
  p.caption.fire('keydown', { key: 'a', preventDefault() { stopped += 1; } });
  await p.settle();
  assert.deepEqual([stopped, p.xhrs.length], [2, 0], 'the Enter that picks a word on an Arabic or phone keyboard sends nothing: no file, no form');
  key();
  await p.settle();
  assert.equal(stopped, 3, 'the form is not submitted');
  assert.equal(p.xhrs.length, 1);
  assert.equal(p.xhrs[0].headers['X-Bona-Caption'], 'Floor%20plan');
  key();
  await p.settle();
  assert.deepEqual([stopped, p.xhrs.length], [4, 1], 'Enter again while it is on its way: no submit, no second send');
  assert.equal(p.textarea.value, 'a reply that is not finished');
});

test('page: after a stale answer Enter waits, like the Send button, until the new messages are shown; the sent caption is gone', async () => {
  const p = page();
  let show;
  p.sandbox.fetch = () => new Promise((resolve) => { show = resolve; });
  p.pick('a.pdf'); p.pick('b.pdf');
  p.caption.value = 'Floor plan';
  p.sendBtn.click();
  await p.settle();
  p.xhrs[0].answer(200, { ok: true, status: 'accepted', rev: 7 });
  await p.settle();
  assert.equal(p.caption.value, '', 'the caption went with file 1: it must not go again with file 2');
  p.xhrs[1].answer(409, { ok: false, error: 'stale' });
  await p.settle();
  assert.ok(show, 'the thread is being read again');
  p.caption.fire('keydown', { key: 'Enter' });
  await p.settle();
  assert.equal(p.xhrs.length, 2, 'nothing goes before the person has seen what arrived');
  show({ ok: false });
  await p.settle();
  p.caption.fire('keydown', { key: 'Enter' });
  await p.settle();
  assert.equal(p.xhrs.length, 3);
  assert.equal(p.xhrs[2].headers['X-Bona-Caption'], undefined);
});

test('page: a file that may have gone ("not sure it went") also spends the caption', async () => {
  const p = page();
  p.sandbox.fetch = async () => ({ ok: false });
  p.pick('a.pdf'); p.pick('b.pdf');
  p.caption.value = 'Floor plan';
  p.sendBtn.click();
  await p.settle();
  p.xhrs[0].answer(202, { ok: false, error: 'send_uncertain' });
  await p.settle();
  assert.equal(p.caption.value, '');
  p.xhrs[1].answer(409, { ok: false, error: 'stale' });
  await p.settle();
  p.sendBtn.click();
  await p.settle();
  assert.equal(p.xhrs.length, 3);
  assert.equal(p.xhrs[2].headers['X-Bona-Caption'], undefined, 'the same words must not go a second time');
});

test('page: a caption whose own file was refused stays in the field, also when the next file went', async () => {
  const p = page();
  p.pick('notes.pdf'); p.pick('photo.pdf');
  p.caption.value = 'Floor plan';
  p.sendBtn.click();
  await p.settle();
  p.xhrs[0].answer(415, { ok: false, error: 'file_type' });
  await p.settle();
  assert.equal(p.xhrs[1].headers['X-Bona-Caption'], undefined, 'the words belong to file 1');
  p.xhrs[1].answer(200, { ok: true, status: 'accepted', rev: 7 });
  await p.settle();
  assert.equal(p.xhrs.length, 2);
  assert.equal(p.caption.value, 'Floor plan', 'nobody got these words: they are still there to send');
});

test('page: the next file goes on from the answer of the one before, and an old answer never moves the number back', async () => {
  const p = page();
  p.pick('a.pdf'); p.pick('b.pdf'); p.pick('c.pdf');
  p.sendBtn.click();
  await p.settle();
  p.xhrs[0].answer(200, { ok: true, status: 'accepted', rev: 7 });
  await p.settle();
  assert.equal(p.xhrs[1].headers['X-Bona-Seen-Rev'], '7');
  p.xhrs[1].answer(200, { ok: true, status: 'accepted', rev: 5 });
  await p.settle();
  assert.equal(p.xhrs[2].headers['X-Bona-Seen-Rev'], '7');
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

/* ---- the new look (2026-12-24 daybook design): `bonaChat.fresh()` shows the thread in place and gives the revision on the screen ---- */

test('new look: after the files went the thread is drawn again in place: no reload, an empty queue, and half-typed words stay', async () => {
  const p = page(); let asked = 0;
  p.sandbox.bonaChat = { fresh: async () => { asked += 1; return 9; } };
  p.textarea.value = 'half typed';
  p.pick('plan.pdf'); p.sendBtn.click(); await p.settle();
  p.xhrs[0].answer(200, { ok: true, status: 'accepted', rev: 5 }); await p.settle();
  for (const t of p.timers) t.f();
  assert.equal(asked, 1); assert.equal(p.reloads(), 0); assert.equal(p.textarea.value, 'half typed');
  assert.equal(p.tools.hasAttribute('data-bona-busy'), false); assert.equal(p.tools.querySelector('li'), null, 'what went stands in the thread now');
  p.pick('b.pdf'); p.sendBtn.click(); await p.settle();
  assert.equal(p.xhrs[1].headers['X-Bona-Seen-Rev'], '9', 'the next one is written with that thread in view');
});

test('new look: a stale answer shows the thread, takes its revision and keeps the file; a file that may have gone is said and not sent again', async () => {
  const p = page(); p.sandbox.bonaChat = { fresh: async () => 9 };
  p.pick('a.pdf'); p.sendBtn.click(); await p.settle();
  p.xhrs[0].answer(409, { ok: false, error: 'stale' }); await p.settle();
  assert.match(p.msg.textContent, /new message arrived/); assert.equal(p.xhrs.length, 1, 'never by itself');
  p.sendBtn.click(); await p.settle();
  assert.equal(p.xhrs[1].headers['X-Bona-Seen-Rev'], '9');
  p.xhrs[1].answer(202, { ok: false, error: 'send_uncertain' }); await p.settle();
  assert.match(p.msg.textContent, /Not sure it went/); assert.equal(p.xhrs.length, 2); assert.equal(p.reloads(), 0);
});

test('a text reply that moved the chat on in the meantime is known to the next file', async () => {
  const p = page(); p.pick('a.pdf');
  p.rev.value = '12'; p.sendBtn.click(); await p.settle();
  assert.equal(p.xhrs[0].headers['X-Bona-Seen-Rev'], '12');
});
