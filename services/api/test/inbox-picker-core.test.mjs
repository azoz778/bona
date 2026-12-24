/**
 * The inbox Properties script (lib/dashboard/assets/inbox-picker.js): its pure rules in a bare context, and its page part against a
 * small fake document (no browser here): open, search, pick, confirm, send, retry with the SAME send id after "busy", "not sure it
 * went" never retried, a refusal makes the next try a new send, the window holds `data-bona-busy` while it is open.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../lib/dashboard/assets/inbox-picker.js');
const SRC = fs.readFileSync(FILE, 'utf8');
function load() {
  const sandbox = { module: { exports: {} }, crypto: globalThis.crypto, Uint8Array };
  vm.runInNewContext(SRC, sandbox, { filename: 'inbox-picker.js' });
  return sandbox.module.exports;
}
const core = load();
const plain = (v) => JSON.parse(JSON.stringify(v));

test('the script loads with no page and exposes the rules', () => {
  assert.equal(typeof core.sendPick, 'function');
  assert.equal(core.MAX_CAPTION, 500);
});

test('newSendId: 24 characters the server accepts, different every time', () => {
  const ids = new Set();
  for (let i = 0; i < 200; i += 1) { const id = core.newSendId(); assert.match(id, /^[A-Za-z0-9_-]{24}$/); ids.add(id); }
  assert.equal(ids.size, 200);
});

test('pdfState: held, none, brochure and fact sheet; Send PDF is allowed only when a PDF exists in that language', () => {
  assert.deepEqual(plain(core.pdfState({ held: true, pdf: { en: null, ar: null } }, 'en')), { ok: false, label: 'PDF held back', cls: 'no' });
  assert.deepEqual(plain(core.pdfState({ held: false, pdf: { en: null, ar: null } }, 'ar')), { ok: false, label: 'No PDF', cls: 'no' });
  assert.deepEqual(plain(core.pdfState({ pdf: { en: 'brochure', ar: 'brochure' } }, 'ar')), { ok: true, label: 'Brochure', cls: 'ok' });
  assert.deepEqual(plain(core.pdfState({ pdf: { en: 'factsheet', ar: null } }, 'en')), { ok: true, label: 'Fact sheet', cls: 'ok' });
  assert.equal(core.pdfState({ pdf: { en: 'brochure', ar: null } }, 'ar').ok, false);
});

test('sentLine: what, when (Riyadh day) and who; the bot and the Claude app have no name; nothing sent is an empty line', () => {
  assert.equal(core.sentLine(null), '');
  assert.equal(core.sentLine({}), '');
  assert.equal(core.dayLabel(Date.UTC(2026, 11, 12, 22, 0, 0)), '13 Dec', 'Riyadh is 3 hours ahead of UTC');
  assert.equal(core.sentLine({ pdf: { at: Date.UTC(2026, 11, 12, 10), by: 'Sara', origin: 'human', status: 'accepted' } }), 'Already sent: PDF on 12 Dec by Sara.');
  assert.equal(core.sentLine({ pdf: { at: Date.UTC(2026, 11, 12, 10), by: null, origin: 'bot', status: 'accepted' }, link: { at: Date.UTC(2026, 11, 13, 10), by: null, origin: 'mcp', status: 'uncertain' } }),
    'Already sent: PDF on 12 Dec by the AI assistant; Link (maybe) on 13 Dec by the Claude app.');
});

test('bodyFor: an id, a mode, a language and the typed words only; an untouched default sends NO caption but says what was shown; the caption is cut to 500', () => {
  const row = { id: 'BONA-W003', pdf_url: { en: 'https://x/y.pdf' }, pdf_name: { en: 'n.pdf' }, caption: { ar: 'Title\nSAR 1' }, link_text: { ar: 'Title\nhttps://x/ar' } };
  const base = { sendId: 'S'.repeat(24), row, mode: 'pdf', lang: 'ar' };
  const untouched = plain(core.bodyFor({ ...base, caption: 'Title\nSAR 1', edited: false }, '41'));
  assert.deepEqual(Object.keys(untouched).sort(), ['lang', 'listing_id', 'mode', 'seen_rev', 'send_id', 'shown']);
  assert.equal(untouched.shown, 'Title\nSAR 1');
  assert.equal(untouched.seen_rev, 41);
  const emptied = plain(core.bodyFor({ ...base, caption: '   ', edited: true }, 1));
  assert.ok(!('caption' in emptied), 'an emptied field sends none');
  const typed = plain(core.bodyFor({ ...base, caption: 'x'.repeat(700), edited: true }, 1));
  assert.equal(typed.caption.length, 500);
  assert.ok(!('shown' in typed), 'the member\'s own caption has no default to compare');
  const link = plain(core.bodyFor({ ...base, mode: 'link', caption: 'hi', edited: true }, 1));
  assert.deepEqual([link.caption, link.shown], ['hi', 'Title\nhttps://x/ar']);
  assert.ok(!JSON.stringify([untouched, typed, link]).includes('https://x/y.pdf'), 'no address, no file name');
});

test('decide: every answer code of the route maps to one action', () => {
  const d = (status, error, extra = {}) => plain(core.decide(status, { ok: false, error, message: `m-${error}`, ...extra }, 1));
  assert.equal(core.decide(200, { ok: true }, 1).kind, 'done');
  assert.equal(d(202, 'send_uncertain').kind, 'uncertain');
  assert.equal(d(429, 'busy', { retry_after_s: 3 }).kind, 'retry_same');
  assert.equal(d(429, 'busy', { retry_after_s: 3 }).waitMs, 3000);
  assert.equal(d(429, 'in_progress').kind, 'retry_same', 'still sending: wait, then the same id');
  assert.equal(plain(core.decide(429, { error: 'busy' }, 8)).keepId, true, 'busy never ends: the id is kept for the next tap');
  assert.equal(d(429, 'whatsapp_limit', { retry_after_s: 30 }).kind, 'reload', 'G1: never an automatic retry');
  assert.equal(d(429, 'whatsapp_limit', { retry_after_s: 0 }).kind, 'reload');
  assert.equal(d(503, 'send_failed').kind, 'reload', 'G1');
  assert.equal(d(429, 'picker_rate_limited').kind, 'fail');
  assert.equal(d(409, 'stale').kind, 'stale');
  for (const e of ['lid_only', 'not_found', 'replies_off', 'sending_disabled', 'bad_seen_rev', 'bad_send_id', 'forbidden']) assert.equal(d(409, e).kind, 'stop', e);
  assert.equal(d(401, 'unauthorised').message, 'Sign in again.');
  for (const e of ['no_pdf', 'pdf_held', 'unknown_listing', 'bad_text', 'bad_listing']) assert.equal(d(422, e).kind, 'fail', e);
});

test('decide: only a JSON answer of ours with a known code is definite; a proxy page, a cut body, an unknown code and a bare 5xx are LOST', () => {
  const lost = (status, body) => core.decide(status, body, 1).kind;
  for (const st of [502, 503, 504, 524, 500, 200, 400]) assert.equal(lost(st, null), 'lost', `no JSON, ${st}`);
  assert.equal(lost(200, { ok: false }), 'lost', 'a 200 without ok:true is not a success');
  assert.equal(lost(200, { ok: 'yes' }), 'lost');
  assert.equal(lost(500, { error: 'internal' }), 'lost', 'an unknown code');
  assert.equal(lost(503, { message: 'x' }), 'lost');
  assert.equal(lost(202, { ok: false }), 'lost', '202 without our code');
  assert.equal(lost(429, { error: 'weird' }), 'lost');
});

test('sendPick: a lost answer (proxy page, cut body, network, timeout) asks again with the SAME id, never a new send; after 3 it says so and keeps the id', async () => {
  const s = scripted([{ status: 502, body: null }, 'net', { status: 200, body: null }, { status: 200, body: { ok: true, rev: 7 } }]);
  const r = plain(await core.sendPick(sel(), { rev: 5 }, s.io));
  assert.equal(r.state, 'sent');
  assert.equal(new Set(s.posts.map((p) => p.send_id)).size, 1);
  const dead = scripted([{ status: 502, body: null }]);
  const x = plain(await core.sendPick(sel(), { rev: 5 }, dead.io));
  assert.deepEqual([x.state, x.keepId, x.message], ['failed', true, 'Not sure it went. Check WhatsApp before sending it again.']);
  assert.equal(new Set(dead.posts.map((p) => p.send_id)).size, 1);
  assert.equal(dead.posts.length, 4);
});

test('sendPick: the revision is taken ONLY from a 200; stale, busy, in_progress, 202 and errors never move it', async () => {
  for (const [status, error] of [[409, 'stale'], [422, 'no_pdf'], [202, 'send_uncertain']]) {
    const ctx = { rev: 5 };
    await core.sendPick(sel(), ctx, scripted([{ status, body: { ok: false, error, rev: 99 } }]).io);
    assert.equal(ctx.rev, 5, error);
  }
  const ctx = { rev: 5 };
  const s = scripted([{ status: 429, body: { ok: false, error: 'busy', rev: 99, retry_after_s: 3 } }, { status: 429, body: { ok: false, error: 'in_progress', rev: 98 } }, { status: 200, body: { ok: true, rev: 100 } }]);
  await core.sendPick(sel(), ctx, s.io);
  assert.deepEqual(s.posts.map((p) => p.seen_rev), [5, 5, 5], 'the automatic retries keep the revision the member saw');
  assert.equal(ctx.rev, 100);
});

/** sendPick against a scripted server. */
function scripted(answers) {
  const posts = [];
  const states = [];
  let i = 0;
  return {
    posts, states,
    io: {
      post: async (body) => { posts.push(plain(body)); const a = answers[Math.min(i, answers.length - 1)]; i += 1; if (a === 'net') throw new Error('network'); return a; },
      sleep: async () => {},
      onState: (s, t) => states.push([s, t]),
    },
  };
}
const sel = () => ({ sendId: 'A'.repeat(24), row: { id: 'BONA-W003' }, mode: 'pdf', lang: 'en', caption: '' });

test('sendPick: "busy", "still sending" and a lost answer all ask again with the SAME send id; one success ends it', async () => {
  const s = scripted([{ status: 429, body: { error: 'busy', retry_after_s: 3 } }, 'net', { status: 429, body: { error: 'in_progress' } }, { status: 200, body: { ok: true, rev: 9 } }]);
  const ctx = { rev: 5 };
  const r = plain(await core.sendPick(sel(), ctx, s.io));
  assert.equal(r.state, 'sent');
  assert.equal(s.posts.length, 4);
  assert.equal(new Set(s.posts.map((p) => p.send_id)).size, 1, 'one send id for every try');
  assert.equal(ctx.rev, 9, 'the revision moves on from the answer');
  await core.sendPick(sel(), ctx, scripted([{ status: 200, body: { ok: true, rev: 6 } }]).io);
  assert.equal(ctx.rev, 9, 'an old answer never moves it back');
});

test('sendPick: "not sure it went" is never retried', async () => {
  const s = scripted([{ status: 202, body: { ok: false, error: 'send_uncertain', message: 'Not sure it went.' } }]);
  const r = plain(await core.sendPick(sel(), { rev: 1 }, s.io));
  assert.equal(r.state, 'uncertain');
  assert.equal(s.posts.length, 1);
});

test('sendPick: a refusal ends it and the caller makes a new id; a WhatsApp limit stops with a reload (G1); a dead connection keeps the id', async () => {
  const refused = scripted([{ status: 422, body: { error: 'no_pdf', message: 'no pdf' } }]);
  const a = plain(await core.sendPick(sel(), { rev: 1 }, refused.io));
  assert.deepEqual([a.state, a.keepId], ['failed', false]);
  const limit = scripted([{ status: 429, body: { error: 'whatsapp_limit', retry_after_s: 30 } }, { status: 200, body: { ok: true } }]);
  assert.equal(plain(await core.sendPick(sel(), { rev: 1 }, limit.io)).state, 'reload');
  assert.equal(limit.posts.length, 1, 'G1: no automatic retry, it could only be "stale"');
  const dead = scripted(['net']);
  const d = plain(await core.sendPick(sel(), { rev: 1 }, dead.io));
  assert.deepEqual([d.state, d.keepId], ['failed', true]);
  assert.equal(dead.posts.length, 4);
  const stop = scripted([{ status: 409, body: { error: 'stale', message: 'This chat has changed.' } }]);
  assert.equal(plain(await core.sendPick(sel(), { rev: 1 }, stop.io)).state, 'stale');
  const gone = scripted([{ status: 404, body: { error: 'not_found', message: 'closed' } }]);
  assert.equal(plain(await core.sendPick(sel(), { rev: 1 }, gone.io)).state, 'stopped');
});

/* ---------------- the page part, against a small fake document ---------------- */

class FakeNode {
  constructor(tag) { this.tagName = tag; this.attrs = {}; this.children = []; this.parentNode = null; this.listeners = {}; this._text = ''; this.value = ''; this.disabled = false; this.hidden = false; this.offsetParent = {}; this.className = ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; return c; }
  get firstChild() { return this.children[0] ?? null; }
  get lastChild() { return this.children.at(-1) ?? null; }
  set textContent(t) { this.children = []; this._text = String(t); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  focus() { FakeNode.active = this; }
  closest() { return this.formNode ?? null; }
  all(pred, out = []) { for (const c of this.children) { if (pred(c)) out.push(c); c.all(pred, out); } return out; }
  querySelectorAll() { return this.all((n) => ['button', 'input', 'textarea', 'a'].includes(n.tagName)); }
  fire(type, ev = {}) { for (const f of this.listeners[type] ?? []) f({ target: this, preventDefault() {}, ...ev }); }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this._text = t; } }

/** `speed`: the page's own timers run that many times faster. */
function page({ responses, speed = 1 }) {
  const form = new FakeNode('form');
  form.attrs.action = '/v1/admin/inbox/LEAD-A/reply';
  const rev = new FakeNode('input'); rev.value = '41';
  form.querySelector = (sel) => (/seen_rev/.test(sel) ? rev : null);
  const tools = new FakeNode('div'); tools.hidden = true; tools.formNode = form;
  const body = new FakeNode('body');
  FakeNode.active = null;
  const document = {
    body,
    get activeElement() { return FakeNode.active; },
    querySelector: (sel) => (/data-picker/.test(sel) ? tools : null),
    createElement: (t) => new FakeNode(t),
    createElementNS: (ns, t) => new FakeNode(t),
    createTextNode: (t) => new FakeText(t),
  };
  const calls = [];
  const queue = [...responses];
  const reloads = [];
  const sandbox = {
    document, window: undefined, crypto: globalThis.crypto, Uint8Array, JSON, Promise, Date, isNaN, encodeURIComponent, setTimeout: (f, ms) => setTimeout(f, ms / speed), clearTimeout,
    AbortController, location: { reload: () => reloads.push(1) },
    fetch: async (url, init = {}) => {
      calls.push({ url, method: init.method ?? 'GET', headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
      const r = queue.shift();
      if (r === 'net') throw new Error('network');
      if (r.gate) await r.gate;
      return { status: r.status, json: async () => r.body };
    },
  };
  vm.runInNewContext(SRC, sandbox, { filename: 'inbox-picker.js' });
  const byText = (root, t, tag = 'button') => root.all((n) => n.tagName === tag && n.textContent === t);
  return { sandbox, rev, tools, body, calls, reloads, byText, tick: (ms = 5) => new Promise((r) => setTimeout(r, ms)) };
}
const ITEMS = {
  status: 200, body: {
    ok: true, client: 'Alya Client', lang: 'ar', ledger: true, items: [
      { id: 'BONA-W003', status: 'available', title: { en: 'Maren Townhouse', ar: 'تاون هاوس مرن' }, price: { en: 'SAR 1', ar: 'SAR 1' }, thumb: '/dashboard/picker-thumb/BONA-W003', held: false,
        pdf: { en: 'brochure', ar: 'brochure' }, pdf_name: { en: 'BONA-W003-brochure.pdf', ar: 'BONA-W003-brochure.pdf' }, pdf_url: { en: 'https://bona-real-estate.com/a.pdf', ar: 'https://bona-real-estate.com/a.pdf' },
        link_text: { en: 'Maren Townhouse\nhttps://x/en', ar: 'تاون هاوس مرن\nhttps://x/ar' }, caption: { en: 'Maren Townhouse', ar: 'تاون هاوس مرن' },
        sent: { pdf: { at: Date.UTC(2026, 11, 12, 10), by: 'Sara', origin: 'human', status: 'accepted' } } },
      { id: 'BONA-W011', status: 'available', title: { en: 'Held One', ar: 'محجوز' }, price: { en: '', ar: '' }, thumb: null, held: true, pdf: { en: null, ar: null }, pdf_name: {}, pdf_url: {}, link_text: { en: 'Held One', ar: 'محجوز' }, caption: { en: '', ar: '' }, sent: null },
    ],
  },
};

test('page: the Properties button shows the tools row; clicking it opens a window that holds data-bona-busy and loads the list; Close removes both', async () => {
  const p = page({ responses: [ITEMS] });
  assert.equal(p.tools.hidden, false);
  const open = p.tools.children[0];
  assert.equal(open.textContent, 'Properties');
  open.fire('click');
  await p.tick();
  assert.equal(p.calls[0].url, '/v1/admin/inbox/picker?lead=LEAD-A');
  assert.equal(p.calls[0].headers['X-Bona-Dash'], '1');
  const back = p.body.children[0];
  assert.equal(back.getAttribute('data-bona-busy'), '', 'the live reload leaves the window alone');
  const text = back.textContent;
  assert.match(text, /تاون هاوس مرن/, 'Arabic first: the client\'s language');
  assert.match(text, /Already sent: PDF on 12 Dec by Sara\./);
  assert.match(text, /PDF held back/);
  const close = p.byText(back, 'Close')[0];
  close.fire('click');
  assert.equal(p.body.children.length, 0);
  assert.equal(back.getAttribute('data-bona-busy'), null);
});

test('page: a held listing\'s Send PDF is disabled; Send link and the English toggle work; the confirm step names the client', async () => {
  const p = page({ responses: [ITEMS] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  const pdfButtons = p.byText(back, 'Send PDF');
  assert.deepEqual(pdfButtons.map((b) => b.disabled), [false, true]);
  p.byText(back, 'EN')[0].fire('click');
  assert.match(back.textContent, /Maren Townhouse/);
  p.byText(back, 'Send link')[0].fire('click');
  assert.match(back.textContent, /Send to Alya Client/);
  assert.match(back.textContent, /https:\/\/x\/en/, 'the link text that will go');
});

test('page: Send PDF -> confirm -> Send posts the id, the mode, the language and the caption; "busy" retries with the same send id; success reloads the chat', async () => {
  const p = page({ responses: [ITEMS, { status: 429, body: { ok: false, error: 'busy', message: 'wait', retry_after_s: 0.01 } }, { status: 200, body: { ok: true, status: 'accepted', rev: 44 } }] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  p.byText(back, 'Send PDF')[0].fire('click');
  assert.match(back.textContent, /PDF file: BONA-W003-brochure\.pdf/);
  const preview = back.all((n) => n.tagName === 'a')[0];
  assert.equal(preview.getAttribute('href'), 'https://bona-real-estate.com/a.pdf');
  assert.equal(preview.getAttribute('rel'), 'noopener');
  const cap = back.all((n) => n.tagName === 'textarea')[0];
  assert.equal(cap.value, 'تاون هاوس مرن', 'prefilled with the default caption');
  cap.value = 'تفضل';
  cap.fire('input');
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(80);
  const posts = p.calls.filter((c) => c.method === 'POST');
  assert.equal(posts.length, 2);
  assert.equal(posts[0].url, '/v1/admin/inbox/LEAD-A/property');
  assert.equal(posts[0].headers['X-Bona-Dash'], '1');
  assert.equal(posts[0].headers['Content-Type'], 'application/json');
  assert.deepEqual({ ...posts[0].body, send_id: 'X' }, { send_id: 'X', seen_rev: 41, listing_id: 'BONA-W003', mode: 'pdf', lang: 'ar', caption: 'تفضل' });
  assert.equal(posts[0].body.send_id, posts[1].body.send_id, 'busy: the same id');
  assert.equal(posts[1].body.seen_rev, 41, 'busy changed no revision');
  assert.equal(p.reloads.length, 0);
  await p.tick(760);
  assert.equal(p.reloads.length, 1);
});

test('page: "not sure it went" is not retried and offers a reload; a refusal lets the member send again as a NEW send', async () => {
  const p = page({ responses: [ITEMS, { status: 202, body: { ok: false, error: 'send_uncertain', message: 'Not sure it went. Check WhatsApp before sending it again.' } }] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  p.byText(back, 'Send link')[0].fire('click');
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(20);
  assert.match(back.textContent, /Not sure it went/);
  assert.equal(p.calls.filter((c) => c.method === 'POST').length, 1);
  const go = p.byText(back, 'Send')[0];
  assert.equal(go.disabled, true, 'no second tap');
  const reload = p.byText(back, 'Reload the chat')[0];
  reload.fire('click');
  assert.equal(p.reloads.length, 1);

  const q = page({ responses: [ITEMS, { status: 422, body: { ok: false, error: 'no_pdf', message: 'This property has no PDF. Send the link instead.' } }, { status: 200, body: { ok: true } }] });
  q.tools.children[0].fire('click');
  await q.tick();
  const b2 = q.body.children[0];
  q.byText(b2, 'Send PDF')[0].fire('click');
  q.byText(b2, 'Send')[0].fire('click');
  await q.tick(20);
  assert.match(b2.textContent, /has no PDF/);
  const again = q.byText(b2, 'Send')[0];
  assert.equal(again.disabled, false);
  again.fire('click');
  await q.tick(20);
  const posts = q.calls.filter((c) => c.method === 'POST');
  assert.equal(posts.length, 2);
  assert.notEqual(posts[0].body.send_id, posts[1].body.send_id, 'a refusal for good: the next try is a new send');
});

test('page: a double tap on Send posts once while the first is out', async () => {
  const p = page({ responses: [ITEMS, { status: 200, body: { ok: true } }] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  p.byText(back, 'Send link')[0].fire('click');
  const go = p.byText(back, 'Send')[0];
  go.fire('click');
  go.fire('click');
  go.fire('click');
  await p.tick(20);
  assert.equal(p.calls.filter((c) => c.method === 'POST').length, 1);
});

test('page: a list that cannot load says so in the window', async () => {
  const p = page({ responses: [{ status: 503, body: { ok: false, error: 'list_failed', message: 'The list could not be loaded. Try again.' } }] });
  p.tools.children[0].fire('click');
  await p.tick();
  assert.match(p.body.children[0].textContent, /The list could not be loaded/);
});

/* ---- fix round 1: the sequences the reviewers probed ---- */
const keydown = (node, key) => node.fire('keydown', { key });
const busyAnswer = { status: 429, body: { ok: false, error: 'busy', message: 'wait', retry_after_s: 0.01, rev: 99 } };
const staleAnswer = { status: 409, body: { ok: false, error: 'stale', message: 'This chat has changed. Reload the page before sending.', rev: 99 } };

test('page: a proxy error page, then "stale", then another tap on Send = the same send id twice and NO third post; nothing is sent from this page again', async () => {
  const p = page({ responses: [ITEMS, { status: 502, body: null }, staleAnswer] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  p.byText(back, 'Send link')[0].fire('click');
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(1700);
  const posts = () => p.calls.filter((c) => c.method === 'POST');
  assert.equal(posts().length, 2);
  assert.equal(posts()[0].body.send_id, posts()[1].body.send_id, 'a lost answer keeps the id');
  assert.match(back.textContent, /A new message arrived/);
  const go = p.byText(back, 'Send')[0];
  assert.equal(go.disabled, true);
  go.fire('click');
  go.fire('click');
  await p.tick(20);
  assert.equal(posts().length, 2, 'blocked: no more posts');
});

test('page: after "stale" the EN/AR toggle, Escape and opening the window again can not make a send possible; only a reload does', async () => {
  const p = page({ responses: [ITEMS, staleAnswer, ITEMS] });
  p.tools.children[0].fire('click');
  await p.tick();
  let back = p.body.children[0];
  p.byText(back, 'Send PDF')[0].fire('click');
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(20);
  const posts = () => p.calls.filter((c) => c.method === 'POST');
  assert.equal(posts().length, 1);
  p.byText(back, 'EN')[0].fire('click');
  assert.equal(p.byText(back, 'Send')[0].disabled, true, 'the toggle draws no live Send button');
  keydown(back.children[0], 'Escape');
  assert.equal(p.body.children.length, 0, 'the window closed');
  p.tools.children[0].fire('click');
  await p.tick();
  back = p.body.children[0];
  assert.match(back.textContent, /A new message arrived/, 'reopening says so');
  p.byText(back, 'Send PDF')[0].fire('click');
  assert.equal(back.all((n) => n.tagName === 'textarea').length === 0 || p.byText(back, 'Send').length === 0 || p.byText(back, 'Send')[0].disabled, true, 'no pick, or a dead Send');
  for (const b of p.byText(back, 'Send')) b.fire('click');
  await p.tick(20);
  assert.equal(posts().length, 1, 'no second post');
  const rl = p.byText(back, 'Reload the chat');
  assert.equal(rl.length <= 1, true);
});

test('page: "busy" and "in_progress" answers that carry a revision never move the revision of the automatic retry', async () => {
  const p = page({ responses: [ITEMS, busyAnswer, { status: 429, body: { ok: false, error: 'in_progress', message: 'still', retry_after_s: 0.01, rev: 98 } }, { status: 200, body: { ok: true, rev: 100 } }] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  p.byText(back, 'Send link')[0].fire('click');
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(80);
  const posts = p.calls.filter((c) => c.method === 'POST');
  assert.deepEqual(posts.map((c) => c.body.seen_rev), [41, 41, 41]);
  assert.equal(new Set(posts.map((c) => c.body.send_id)).size, 1);
});

test('page: after a lost answer the language and the caption are locked and the next tap repeats the SAME send; they open again after a definite refusal', async () => {
  const lostAns = { status: 502, body: null };
  const p = page({ responses: [ITEMS, lostAns, lostAns, lostAns, lostAns, lostAns, { status: 422, body: { ok: false, error: 'no_pdf', message: 'This property has no PDF. Send the link instead.' } }] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  p.byText(back, 'Send PDF')[0].fire('click');
  const cap = () => back.all((n) => n.tagName === 'textarea')[0];
  cap().value = 'first words';
  cap().fire('input');
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(9500);
  const posts = () => p.calls.filter((c) => c.method === 'POST');
  assert.equal(posts().length, 4);
  assert.match(back.textContent, /Not sure it went/);
  assert.equal(cap().disabled, true, 'the caption is locked');
  assert.equal(p.byText(back, 'EN')[0].disabled, true, 'so is the language');
  p.byText(back, 'EN')[0].fire('click');
  assert.equal(p.byText(back, 'Send').length, 1);
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(20);
  assert.equal(posts().length, 5);
  assert.deepEqual(new Set(posts().map((c) => c.body.send_id)).size, 1);
  assert.equal(new Set(posts().map((c) => c.body.caption)).size, 1);
  assert.equal(new Set(posts().map((c) => c.body.lang)).size, 1);
}, { timeout: 20000 });

/* ---- follow-up of the picker PR (G1-G7) ---- */

test('G1: a WhatsApp limit and a send WhatsApp turned down end this page\'s sending: no automatic retry, no wait, the page asks for a reload', async () => {
  const d = (status, body) => plain(core.decide(status, body, 1));
  assert.deepEqual(d(429, { ok: false, error: 'whatsapp_limit', message: 'x', retry_after_s: 30, limit: 'minute' }), { kind: 'reload', message: core.TEXT.limit, code: 'whatsapp_limit' });
  assert.equal(d(429, { ok: false, error: 'whatsapp_limit', retry_after_s: 0, limit: 'day' }).message, core.TEXT.limitDay);
  assert.deepEqual(d(503, { ok: false, error: 'send_failed', message: 'Not sent. WhatsApp did not take it.' }), { kind: 'reload', message: core.TEXT.refused, code: 'send_failed' });
  assert.equal(core.TEXT.limit, 'WhatsApp limit reached. Nothing was sent. Wait a minute. Reload the chat, then send again.');
  assert.equal(core.TEXT.limitDay, 'WhatsApp limit for today reached. Nothing was sent. Reload the chat, then send again tomorrow.');
  assert.equal(core.TEXT.refused, 'Not sent. WhatsApp did not take it. Reload the chat, then send again.');
  for (const [ans, text] of [[{ status: 429, body: { ok: false, error: 'whatsapp_limit', retry_after_s: 30, rev: 99 } }, core.TEXT.limit], [{ status: 503, body: { ok: false, error: 'send_failed', rev: 99 } }, core.TEXT.refused]]) {
    const s = scripted([ans, { status: 200, body: { ok: true, rev: 100 } }]);
    let slept = 0;
    s.io.sleep = async () => { slept += 1; };
    const ctx = { rev: 5 };
    const r = plain(await core.sendPick(sel(), ctx, s.io));
    assert.deepEqual([r.state, r.message, s.posts.length, slept, ctx.rev], ['reload', text, 1, 0, 5], ans.body.error);
    assert.deepEqual(s.states.at(-1), ['failed', text]);
  }
});

test('G1 page: after a WhatsApp limit or a refused send there is ONE post, no lock, the window asks for a reload, and nothing is sent from this page again', async () => {
  const answers = [
    { status: 429, body: { ok: false, error: 'whatsapp_limit', message: 'WhatsApp limit reached. Wait and try again.', retry_after_s: 30, limit: 'minute', rev: 99 } },
    { status: 503, body: { ok: false, error: 'send_failed', message: 'Not sent. WhatsApp did not take it.', rev: 99 } },
  ];
  for (const ans of answers) {
    const p = page({ responses: [ITEMS, ans, ITEMS] });
    p.tools.children[0].fire('click');
    await p.tick();
    let back = p.body.children[0];
    p.byText(back, 'Send link')[0].fire('click');
    p.byText(back, 'Send')[0].fire('click');
    await p.tick(20);
    const posts = () => p.calls.filter((c) => c.method === 'POST');
    assert.equal(posts().length, 1, `${ans.body.error}: no automatic retry`);
    assert.match(back.textContent, /Reload the chat, then send again\./);
    assert.doesNotMatch(back.textContent, /A new message arrived/, 'no message arrived: the page says what happened');
    assert.equal(p.byText(back, 'Send')[0].disabled, true);
    assert.equal(p.byText(back, 'Reload the chat').length, 1, 'the reload link');
    assert.equal(p.byText(back, 'Close')[0].disabled, false, 'the window is not locked');
    assert.equal(back.all((n) => n.tagName === 'textarea')[0].disabled, false, 'nor are the words');
    keydown(back.children[0], 'Escape');
    assert.equal(p.body.children.length, 0, 'it closes at once');
    p.tools.children[0].fire('click');
    await p.tick();
    back = p.body.children[0];
    assert.match(back.textContent, /Reload the chat, then send again\./, 'reopening says so again');
    p.byText(back, 'Send link')[0].fire('click');
    for (const b of p.byText(back, 'Send')) b.fire('click');
    await p.tick(20);
    assert.equal(posts().length, 1, 'no send from this page until it is reloaded');
  }
});

test('G2: "Not sent" with keep_id (no outbox row: nothing went, the chat did not move) keeps the send id and is no reload; a plain send_failed still is', async () => {
  const kept = plain(core.decide(503, { ok: false, error: 'send_failed', message: 'Not sent. Send it again.', keep_id: true }, 1));
  assert.deepEqual(kept, { kind: 'fail', keepId: true, message: 'Not sent. Send it again.', code: 'send_failed' });
  assert.equal(plain(core.decide(503, { ok: false, error: 'send_failed', message: 'x', keep_id: 'yes' }, 1)).kind, 'reload', 'only keep_id: true');
  const s = scripted([{ status: 503, body: { ok: false, error: 'send_failed', message: 'Not sent. Send it again.', keep_id: true } }]);
  const r = plain(await core.sendPick(sel(), { rev: 5 }, s.io));
  assert.deepEqual([r.state, r.keepId, r.message, s.posts.length], ['failed', true, 'Not sent. Send it again.', 1]);
});

test('G2 page: after "Not sent" with keep_id the member can tap Send again: the SAME send id, the same words, no reload asked', async () => {
  const p = page({ responses: [ITEMS, { status: 503, body: { ok: false, error: 'send_failed', message: 'Not sent. Send it again.', keep_id: true } }, { status: 200, body: { ok: true, rev: 44 } }] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  p.byText(back, 'Send link')[0].fire('click');
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(20);
  assert.match(back.textContent, /Not sent\. Send it again\./);
  assert.equal(p.byText(back, 'Reload the chat').length, 0);
  const go = p.byText(back, 'Send')[0];
  assert.equal(go.disabled, false);
  go.fire('click');
  await p.tick(20);
  const posts = p.calls.filter((c) => c.method === 'POST');
  assert.equal(posts.length, 2);
  assert.equal(posts[0].body.send_id, posts[1].body.send_id, 'the same send');
  assert.equal(posts[1].body.seen_rev, 41);
});

test('G3: the dashboard\'s per-address limit (429 rate_limited) and a foreign origin (403 forbidden_origin) are definite answers with their own text, not 4 tries and "not sure"', async () => {
  assert.deepEqual(plain(core.decide(429, { error: 'rate_limited' }, 1)), { kind: 'fail', keepId: true, message: 'Too many requests. Wait a minute.', code: 'rate_limited' });
  assert.deepEqual(plain(core.decide(403, { error: 'forbidden_origin' }, 1)), { kind: 'stop', message: 'Reload the page and sign in again.' });
  for (const [ans, state] of [[{ status: 429, body: { error: 'rate_limited' } }, 'failed'], [{ status: 403, body: { error: 'forbidden_origin' } }, 'stopped']]) {
    const s = scripted([ans]);
    const r = plain(await core.sendPick(sel(), { rev: 1 }, s.io));
    assert.equal(r.state, state, ans.body.error);
    assert.equal(s.posts.length, 1, ans.body.error);
  }
});

test('G3 page: "Too many requests" keeps the send (the next tap repeats the SAME id); a foreign origin offers only the reload', async () => {
  const p = page({ responses: [ITEMS, { status: 429, body: { error: 'rate_limited' } }, { status: 200, body: { ok: true, rev: 44 } }] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  p.byText(back, 'Send link')[0].fire('click');
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(20);
  assert.match(back.textContent, /Too many requests\. Wait a minute\./);
  assert.doesNotMatch(back.textContent, /Not sure it went/);
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(20);
  const posts = p.calls.filter((c) => c.method === 'POST');
  assert.equal(posts.length, 2);
  assert.equal(posts[0].body.send_id, posts[1].body.send_id, 'an earlier try may have had a lost answer: never a new send here');

  const q = page({ responses: [ITEMS, { status: 403, body: { error: 'forbidden_origin' } }] });
  q.tools.children[0].fire('click');
  await q.tick();
  const b2 = q.body.children[0];
  q.byText(b2, 'Send link')[0].fire('click');
  q.byText(b2, 'Send')[0].fire('click');
  await q.tick(20);
  assert.match(b2.textContent, /Reload the page and sign in again\./);
  assert.equal(q.calls.filter((c) => c.method === 'POST').length, 1);
  assert.equal(q.byText(b2, 'Send')[0].disabled, true);
  q.byText(b2, 'Reload the chat')[0].fire('click');
  assert.equal(q.reloads.length, 1);
});

test('G4 page: a window opened again keeps its outcome: after "not sure it went" the text stays and the button that reloads says "Reload the chat", never "Cancel"', async () => {
  const p = page({ responses: [ITEMS, { status: 202, body: { ok: false, error: 'send_uncertain', message: 'Not sure it went. Check WhatsApp before sending it again.' } }, ITEMS] });
  p.tools.children[0].fire('click');
  await p.tick();
  let back = p.body.children[0];
  p.byText(back, 'Send link')[0].fire('click');
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(20);
  keydown(back.children[0], 'Escape');
  assert.equal(p.body.children.length, 0);
  p.tools.children[0].fire('click');
  await p.tick();
  back = p.body.children[0];
  assert.match(back.textContent, /Not sure it went\. Check WhatsApp before sending it again\./, 'the warning is still there');
  assert.equal(p.byText(back, 'Cancel').length, 0, 'no "Cancel" that reloads');
  assert.equal(p.byText(back, 'Send')[0].disabled, true);
  p.byText(back, 'Reload the chat')[0].fire('click');
  assert.equal(p.reloads.length, 1);
  assert.equal(p.calls.filter((c) => c.method === 'POST').length, 1);
});

test('G4 page: after "still sending" ran out the reopened window shows that text, Send repeats the SAME id, and Cancel only closes', async () => {
  const still = { status: 429, body: { ok: false, error: 'in_progress', message: 'still', retry_after_s: 0.001 } };
  const p = page({ responses: [ITEMS, ...Array(8).fill(still), ITEMS, ITEMS, { status: 200, body: { ok: true, rev: 50 } }] });
  p.tools.children[0].fire('click');
  await p.tick();
  let back = p.body.children[0];
  p.byText(back, 'Send link')[0].fire('click');
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(200);
  const posts = () => p.calls.filter((c) => c.method === 'POST');
  assert.equal(posts().length, 8);
  keydown(back.children[0], 'Escape');
  p.tools.children[0].fire('click');
  await p.tick();
  back = p.body.children[0];
  assert.match(back.textContent, /Still sending\. Check WhatsApp before sending it again\./);
  assert.equal(p.byText(back, 'Reload the chat').length, 0);
  p.byText(back, 'Cancel')[0].fire('click');
  assert.equal(p.reloads.length, 0, 'Cancel closes, it does not reload');
  assert.equal(p.body.children.length, 0);
  p.tools.children[0].fire('click');
  await p.tick();
  back = p.body.children[0];
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(20);
  assert.equal(posts().length, 9);
  assert.equal(new Set(posts().map((c) => c.body.send_id)).size, 1);
});

test('G4 page: after a stop (the chat closed) a redraw of the confirm step (the language toggle) keeps the reload label and a dead Send', async () => {
  const p = page({ responses: [ITEMS, { status: 404, body: { ok: false, error: 'not_found', message: 'This chat is not open for replies.' } }] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  p.byText(back, 'Send link')[0].fire('click');
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(20);
  p.byText(back, 'EN')[0].fire('click');
  assert.match(back.textContent, /This chat is not open for replies\./);
  assert.equal(p.byText(back, 'Cancel').length, 0);
  assert.equal(p.byText(back, 'Reload the chat').length, 1);
  assert.equal(p.byText(back, 'Send')[0].disabled, true);
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(20);
  assert.equal(p.calls.filter((c) => c.method === 'POST').length, 1);
});

test('G5: a refusal code counts only on an error status (4xx/5xx); a 2xx or 3xx without ok:true is a lost answer and the SAME id asks again', async () => {
  for (const st of [200, 201, 204, 202, 302]) {
    for (const error of ['send_failed', 'no_pdf', 'listing_changed', 'stale', 'not_found', 'busy', 'whatsapp_limit', 'rate_limited', 'forbidden_origin', 'unauthorised']) {
      assert.equal(core.decide(st, { ok: false, error, message: 'x', retry_after_s: 3, keep_id: true }, 1).kind, 'lost', `${st} ${error}`);
    }
  }
  assert.equal(core.decide(202, { ok: false, error: 'send_uncertain' }, 1).kind, 'uncertain', 'our own 202 stays "not sure"');
  assert.equal(core.decide(200, { ok: true }, 1).kind, 'done');
  assert.equal(core.decide(422, { ok: false, error: 'no_pdf' }, 1).kind, 'fail', 'a real refusal is still one');
  const s = scripted([{ status: 200, body: { ok: false, error: 'send_failed', message: 'x' } }, { status: 200, body: { ok: true, rev: 6 } }]);
  const r = plain(await core.sendPick(sel(), { rev: 5 }, s.io));
  assert.equal(r.state, 'sent');
  assert.equal(s.posts.length, 2);
  assert.equal(new Set(s.posts.map((p) => p.send_id)).size, 1, 'a 200 that says send_failed released no id');
});

/* ---- fact sheets (PR-5): a sheet may be there in one language only, and a cold server finds them a few at a time ---- */
const SHEET_EN = 'https://bona-real-estate.com/listings/contemporary-villa/factsheet-en.pdf';
const sheetRow = (pdf) => ({
  id: 'BONA-005', status: 'available', title: { en: 'Contemporary Villa', ar: 'فيلا معاصرة' }, price: { en: 'SAR 2', ar: 'SAR 2' }, thumb: null, held: false,
  pdf, pdf_name: { en: pdf.en ? 'BONA-005-fact-sheet-en.pdf' : null, ar: pdf.ar ? 'BONA-005-fact-sheet-ar.pdf' : null },
  pdf_url: { en: pdf.en ? SHEET_EN : null, ar: pdf.ar ? SHEET_EN.replace('-en.pdf', '-ar.pdf') : null },
  link_text: { en: 'Contemporary Villa\nhttps://x/en', ar: 'فيلا معاصرة\nhttps://x/ar' }, caption: { en: 'Contemporary Villa', ar: 'فيلا معاصرة' }, sent: null,
});
const sheetList = (pdf, extra = {}) => ({ status: 200, body: { ok: true, client: 'Alya Client', lang: 'en', ledger: true, items: [sheetRow(pdf)], ...extra } });

test('page: a fact-sheet row says "Fact sheet"; its confirm step names BONA-xxx-fact-sheet-<lang>.pdf with a Preview; a language with no sheet says so and Send is off', async () => {
  const p = page({ responses: [sheetList({ en: 'factsheet', ar: null }), { status: 200, body: { ok: true, status: 'accepted', rev: 42 } }] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  assert.match(back.textContent, /Fact sheet/);
  assert.equal(p.byText(back, 'Send PDF')[0].disabled, false);
  p.byText(back, 'Send PDF')[0].fire('click');
  assert.match(back.textContent, /PDF file: BONA-005-fact-sheet-en\.pdf/);
  assert.equal(back.all((n) => n.tagName === 'a')[0].getAttribute('href'), SHEET_EN);
  p.byText(back, 'AR')[0].fire('click');
  assert.match(back.textContent, /No PDF in Arabic for this property\. Send the link instead\./);
  assert.doesNotMatch(back.textContent, /PDF file:/, 'no file is named for a language that has none');
  assert.equal(p.byText(back, 'Send')[0].disabled, true, 'nothing to send in Arabic');
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(20);
  assert.equal(p.calls.filter((c) => c.method === 'POST').length, 0);
  p.byText(back, 'EN')[0].fire('click');
  assert.match(back.textContent, /PDF file: BONA-005-fact-sheet-en\.pdf/);
  const go = p.byText(back, 'Send')[0];
  assert.equal(go.disabled, false);
  go.fire('click');
  await p.tick(20);
  const posts = p.calls.filter((c) => c.method === 'POST');
  assert.deepEqual([posts.length, posts[0].body.listing_id, posts[0].body.mode, posts[0].body.lang], [1, 'BONA-005', 'pdf', 'en']);
  assert.ok(!('url' in posts[0].body) && !('file_name' in posts[0].body), 'the page names no file and no address');
});

test('page: a list whose fact sheets are still being looked up (warming) is asked for once more after a moment, and only once', async () => {
  assert.equal(core.WARM_AGAIN_MS, 1500);
  const p = page({ responses: [sheetList({ en: null, ar: null }, { warming: 2 }), sheetList({ en: 'factsheet', ar: 'factsheet' }, { warming: 1 }), sheetList({ en: 'factsheet', ar: 'factsheet' })] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  assert.match(back.textContent, /No PDF/);
  assert.equal(p.calls.length, 1);
  await p.tick(core.WARM_AGAIN_MS + 100);
  assert.equal(p.calls.length, 2, 'asked once more');
  assert.equal(p.calls[1].url, '/v1/admin/inbox/picker?lead=LEAD-A');
  assert.match(back.textContent, /Fact sheet/);
  await p.tick(core.WARM_AGAIN_MS + 100);
  assert.equal(p.calls.length, 2, 'never a second time, though it still said warming');

  const q = page({ responses: [sheetList({ en: null, ar: null }, { warming: 2 }), sheetList({ en: 'factsheet', ar: null })] });
  q.tools.children[0].fire('click');
  await q.tick();
  q.byText(q.body.children[0], 'Close')[0].fire('click');
  await q.tick(core.WARM_AGAIN_MS + 100);
  assert.equal(q.calls.length, 1, 'a closed window asks nothing more');

  const r = page({ responses: [ITEMS] });
  r.tools.children[0].fire('click');
  await r.tick(core.WARM_AGAIN_MS + 100);
  assert.equal(r.calls.length, 1, 'no warming: one list');
});

test('R1 page: a fact sheet found while the confirm step is open opens Send there too; the words typed and the cursor stay', async () => {
  const p = page({ responses: [sheetList({ en: 'factsheet', ar: null }, { warming: 1 }), sheetList({ en: 'factsheet', ar: 'factsheet' }), { status: 200, body: { ok: true, status: 'accepted', rev: 42 } }] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  p.byText(back, 'Send PDF')[0].fire('click');
  p.byText(back, 'AR')[0].fire('click');
  assert.match(back.textContent, /No PDF in Arabic/);
  const cap = back.all((n) => n.tagName === 'textarea')[0];
  cap.value = 'تفضل';
  cap.fire('input');
  cap.focus();
  cap.selectionStart = 2; cap.selectionEnd = 3;
  await p.tick(core.WARM_AGAIN_MS + 100);
  assert.equal(p.calls.length, 2, 'the one extra ask');
  assert.match(back.textContent, /PDF file: BONA-005-fact-sheet-ar\.pdf/, 'the confirm step has the new answer');
  const now_ = back.all((n) => n.tagName === 'textarea')[0];
  assert.equal(now_.value, 'تفضل', 'the words typed stay');
  assert.equal(FakeNode.active, now_, 'the cursor stays in the caption');
  assert.deepEqual([now_.selectionStart, now_.selectionEnd], [2, 3]);
  const go = p.byText(back, 'Send')[0];
  assert.equal(go.disabled, false);
  go.fire('click');
  await p.tick(20);
  const post = p.calls.filter((c) => c.method === 'POST')[0];
  assert.deepEqual([post.body.lang, post.body.caption], ['ar', 'تفضل']);
});

test('R1 page: a newer list does not take the focus from the search box, and changes nothing in a confirm step that shows the same', async () => {
  const p = page({ responses: [sheetList({ en: 'factsheet', ar: null }, { warming: 1 }), sheetList({ en: 'factsheet', ar: 'factsheet' }), sheetList({ en: 'factsheet', ar: 'factsheet' }), { status: 200, body: { ok: true, client: 'Alya Client', lang: 'en', ledger: true, items: [] } }] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  p.byText(back, 'Send PDF')[0].fire('click');
  const q = back.all((n) => n.tagName === 'input')[0];
  q.focus();
  await p.tick(core.WARM_AGAIN_MS + 100);
  assert.equal(p.calls.length, 2);
  assert.equal(FakeNode.active, q, 'the member is typing a search: the focus stays there');
  const cap = back.all((n) => n.tagName === 'textarea')[0];
  q.value = 'villa';
  q.fire('keydown', { key: 'Enter' });
  await p.tick();
  assert.equal(p.calls.length, 3);
  assert.equal(back.all((n) => n.tagName === 'textarea')[0], cap, 'the same row: the confirm step is not drawn again');
  q.value = 'nothing like it';
  q.fire('keydown', { key: 'Enter' });
  await p.tick();
  assert.match(back.textContent, /PDF file: BONA-005-fact-sheet-en\.pdf/, 'a search that hides the row leaves the pick alone');
  assert.equal(p.byText(back, 'Send')[0].disabled, false);
});

test('R1 page: a list that answers while the send is out leaves the confirm step as it was sent', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const p = page({ responses: [sheetList({ en: 'factsheet', ar: null }, { warming: 1 }), { gate, status: 200, body: { ok: true, status: 'accepted', rev: 42 } }, sheetList({ en: null, ar: null })] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  p.byText(back, 'Send PDF')[0].fire('click');
  const cap = back.all((n) => n.tagName === 'textarea')[0];
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(core.WARM_AGAIN_MS + 100);
  assert.equal(p.calls.length, 3, 'the list answered while the send was out');
  assert.equal(back.all((n) => n.tagName === 'textarea')[0], cap, 'not drawn again');
  assert.match(back.textContent, /PDF file: BONA-005-fact-sheet-en\.pdf/);
  release();
  await p.tick(20);
  assert.match(back.textContent, /Sent\. Reloading the chat\./);
});

test('R1 page: after a lost answer a newer list changes nothing either: Send again repeats the same body', async () => {
  const p = page({ speed: 50, responses: [sheetList({ en: 'factsheet', ar: null }), 'net', 'net', 'net', 'net', sheetList({ en: null, ar: null }), { status: 200, body: { ok: true, status: 'accepted', rev: 42 } }] });
  p.tools.children[0].fire('click');
  await p.tick();
  const back = p.body.children[0];
  p.byText(back, 'Send PDF')[0].fire('click');
  p.byText(back, 'Send')[0].fire('click');
  for (let i = 0; i < 100 && p.calls.length < 5; i += 1) await p.tick(10);
  await p.tick(20);
  assert.equal(p.calls.length, 5, 'one send, asked again 3 times');
  const cap = back.all((n) => n.tagName === 'textarea')[0];
  const q = back.all((n) => n.tagName === 'input')[0];
  q.value = 'BONA';
  q.fire('keydown', { key: 'Enter' });
  await p.tick(20);
  assert.equal(p.calls.length, 6, 'the newer list answered: this row has no sheet now');
  assert.equal(back.all((n) => n.tagName === 'textarea')[0], cap, 'not drawn again');
  assert.match(back.textContent, /PDF file: BONA-005-fact-sheet-en\.pdf/);
  p.byText(back, 'Send')[0].fire('click');
  await p.tick(20);
  const posts = p.calls.filter((c) => c.method === 'POST').map((c) => c.body);
  assert.equal(posts.length, 5);
  posts.forEach((b) => assert.deepEqual(b, posts[0]));
});

test('R1 page: drawn again by a newer list, the focus stays on the same control; it never moves to Send', async () => {
  const at = {
    Cancel: (p, back) => p.byText(back, 'Cancel')[0],
    Send: (p, back) => p.byText(back, 'Send')[0],
    Preview: (p, back) => p.byText(back, 'Preview', 'a')[0],
  };
  for (const [from, to] of [['Cancel', 'Cancel'], ['Send', 'Send'], ['Preview', 'Cancel']]) {
    const p = page({ speed: 50, responses: [sheetList({ en: 'factsheet', ar: null }, { warming: 1 }), sheetList({ en: 'factsheet', ar: 'factsheet' })] });
    p.tools.children[0].fire('click');
    await p.tick();
    const back = p.body.children[0];
    p.byText(back, 'Send PDF')[0].fire('click');
    const before = at[from](p, back);
    before.focus();
    await p.tick(core.WARM_AGAIN_MS / 50 + 60);
    assert.equal(p.calls.length, 2);
    assert.notEqual(at[from](p, back), before, 'drawn again');
    assert.equal(FakeNode.active, at[to](p, back), `the focus was on ${from}: now on ${to}`);
  }
});

test('R2 page: a list that says "warming" does not cancel a search still waiting for its pause; the search has its own one extra ask', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const p = page({ responses: [{ ...sheetList({ en: null, ar: null }, { warming: 2 }), gate }, sheetList({ en: null, ar: null }, { warming: 1 }), sheetList({ en: 'factsheet', ar: null }, { warming: 1 })] });
  p.tools.children[0].fire('click');
  const back = p.body.children[0];
  const q = back.all((n) => n.tagName === 'input')[0];
  q.value = 'villa';
  q.fire('input');
  release();
  await p.tick(400);
  assert.deepEqual(p.calls.map((c) => c.url.includes('&q=villa')), [false, true], 'the search went after its own 250 ms');
  await p.tick(core.WARM_AGAIN_MS + 100);
  assert.deepEqual(p.calls.map((c) => c.url.includes('&q=villa')), [false, true, true], 'one extra ask, for the search; none left over from the first list');
  await p.tick(core.WARM_AGAIN_MS + 100);
  assert.equal(p.calls.length, 3);
});

/* ---- the new look (2026-12-24 daybook design): the thread is drawn again in place ---- */

const sendFirst = async (p) => {
  p.tools.children[0].fire('click'); await p.tick();
  const back = p.body.children[0];
  p.byText(back, 'Send link')[0].fire('click'); p.byText(back, 'Send')[0].fire('click'); await p.tick(20);
  return back;
};

test('new look: a home that went closes the window and shows the thread; the page is not loaded again', async () => {
  const p = page({ responses: [ITEMS, { status: 200, body: { ok: true, status: 'accepted', rev: 44 } }] }); let asked = 0;
  p.sandbox.bonaChat = { look() {}, fresh: async () => { asked += 1; return 50; } }; p.rev.value = '43';
  await sendFirst(p); await p.tick(20);
  assert.equal(p.calls[1].body.seen_rev, 43, 'a text reply since the page was opened is known');
  assert.equal(p.body.children.length, 0); assert.equal(asked, 1); assert.equal(p.reloads.length, 0);
});

test('new look: after "a new message arrived" the button shows the thread; only then the next send goes, with that thread’s revision', async () => {
  const p = page({ responses: [ITEMS, { status: 409, body: { ok: false, error: 'stale', message: 'x' } }, ITEMS, { status: 200, body: { ok: true, status: 'accepted', rev: 51 } }] });
  p.sandbox.bonaChat = { look() {}, fresh: async () => 50 };
  const back = await sendFirst(p);
  assert.match(back.textContent, /new message arrived/); assert.equal(p.calls.filter((c) => c.method === 'POST').length, 1);
  p.byText(back, 'Reload the chat')[0].fire('click'); await p.tick();
  assert.equal(p.body.children.length, 0, 'the window no longer lies over the message'); assert.equal(p.reloads.length, 0);
  await sendFirst(p);
  assert.equal(p.calls.filter((c) => c.method === 'POST')[1].body.seen_rev, 50);
});

test('new look: closed with Close instead, it shows the thread too, and a home can go again; a window closed without that only has the chat looked at', async () => {
  const p = page({ responses: [ITEMS, { status: 409, body: { ok: false, error: 'stale', message: 'x' } }, ITEMS, { status: 200, body: { ok: true, status: 'accepted', rev: 51 } }, ITEMS] });
  let shown = 0; let looked = 0; p.sandbox.bonaChat = { look() { looked += 1; }, fresh: async () => { shown += 1; return 50; } };
  const back = await sendFirst(p);
  p.byText(back, 'Close')[0].fire('click'); await p.tick();
  assert.equal(p.body.children.length, 0); assert.deepEqual([shown, looked, p.reloads.length], [1, 0, 0]);
  await sendFirst(p); await p.tick(20);
  assert.equal(p.calls.filter((c) => c.method === 'POST')[1].body.seen_rev, 50); assert.equal(shown, 2);
  p.tools.children[0].fire('click'); await p.tick(); p.byText(p.body.children[0], 'Close')[0].fire('click'); await p.tick();
  assert.deepEqual([shown, looked], [2, 1]);
});
