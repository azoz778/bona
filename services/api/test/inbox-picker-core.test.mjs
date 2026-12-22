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
  assert.equal(d(429, 'whatsapp_limit', { retry_after_s: 30 }).kind, 'retry_new');
  assert.equal(d(429, 'whatsapp_limit', { retry_after_s: 0 }).kind, 'fail');
  assert.equal(d(429, 'picker_rate_limited').kind, 'fail');
  assert.equal(d(409, 'stale').kind, 'stale');
  for (const e of ['lid_only', 'not_found', 'replies_off', 'sending_disabled', 'bad_seen_rev', 'bad_send_id', 'forbidden']) assert.equal(d(409, e).kind, 'stop', e);
  assert.equal(d(401, 'unauthorised').message, 'Sign in again.');
  for (const e of ['no_pdf', 'pdf_held', 'unknown_listing', 'send_failed', 'bad_text', 'bad_listing']) assert.equal(d(422, e).kind, 'fail', e);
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
});

test('sendPick: "not sure it went" is never retried', async () => {
  const s = scripted([{ status: 202, body: { ok: false, error: 'send_uncertain', message: 'Not sure it went.' } }]);
  const r = plain(await core.sendPick(sel(), { rev: 1 }, s.io));
  assert.equal(r.state, 'uncertain');
  assert.equal(s.posts.length, 1);
});

test('sendPick: a refusal ends it and the caller makes a new id; a rate limit with a wait asks again as a NEW send; a dead connection keeps the id', async () => {
  const refused = scripted([{ status: 422, body: { error: 'no_pdf', message: 'no pdf' } }]);
  const a = plain(await core.sendPick(sel(), { rev: 1 }, refused.io));
  assert.deepEqual([a.state, a.keepId], ['failed', false]);
  const limit = scripted([{ status: 429, body: { error: 'whatsapp_limit', retry_after_s: 30 } }, { status: 200, body: { ok: true } }]);
  const sl = sel();
  assert.equal(plain(await core.sendPick(sl, { rev: 1 }, limit.io)).state, 'sent');
  assert.notEqual(limit.posts[0].send_id, limit.posts[1].send_id, 'nothing was sent the first time: the second try is its own send');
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

function page({ responses }) {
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
    document, window: undefined, crypto: globalThis.crypto, Uint8Array, JSON, Promise, Date, isNaN, encodeURIComponent, setTimeout, clearTimeout,
    AbortController, location: { reload: () => reloads.push(1) },
    fetch: async (url, init = {}) => {
      calls.push({ url, method: init.method ?? 'GET', headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
      const r = queue.shift();
      if (r === 'net') throw new Error('network');
      return { status: r.status, json: async () => r.body };
    },
  };
  vm.runInNewContext(SRC, sandbox, { filename: 'inbox-picker.js' });
  const byText = (root, t, tag = 'button') => root.all((n) => n.tagName === tag && n.textContent === t);
  return { tools, body, calls, reloads, byText, tick: (ms = 5) => new Promise((r) => setTimeout(r, ms)) };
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
