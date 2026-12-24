/* The inbox's Properties picker (2026-12-21 design-bona.md §2.5). Loaded only by a thread whose switch `inbox_picker` is on; without
   this file (or without script) the plain reply form works as before. No inline script: this is a same-origin file, as the CSP
   requires. Two parts: the CORE (pure rules, no page: tested in Node) and the PAGE (the button, the window, the confirm step).

   What goes out is decided by the server from the listing id alone: this page sends an id, a mode (pdf | link), a language and the
   words the member typed, never an address, a file name or a template. ONE send id per send, made when the confirm step opens and kept
   for every retry (a double tap, a lost answer, "busy", "still sending"), so the server sends it once. A definite refusal makes the
   next try a new send. "Not sure it went" (202) is never retried by this page. A WhatsApp limit or a send WhatsApp turned down stops
   the page until it is reloaded (their own outbox row moved the chat on). */
(function (root) {
  'use strict';

  /* ------------------------------------------------------------------ CORE */

  var MAX_CAPTION = 500;
  var TEXT = {
    network: 'Could not reach the server. Check the connection, then try again.',
    unauthorised: 'Sign in again.',
    list_failed: 'The list could not be loaded. Try again.',
    sending: 'Sending',
    waiting: 'No clear answer. Asking again.',
    unsure: 'Not sure it went. Check WhatsApp before sending it again.',
    still: 'Still sending. Check WhatsApp before sending it again.',
    stale: 'A new message arrived. Reload the chat, read it, then send again.',
    limit: 'WhatsApp limit reached. Nothing was sent. Wait a minute. Reload the chat, then send again.',
    limitDay: 'WhatsApp limit for today reached. Nothing was sent. Reload the chat, then send again tomorrow.',
    refused: 'Not sent. WhatsApp did not take it. Reload the chat, then send again.',
    tooMany: 'Too many requests. Wait a minute.',
    origin: 'Reload the page and sign in again.'
  };

  var ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
  /** 24 characters of A-Za-z0-9_- from the browser's random source (the server accepts 16 to 64). */
  function newSendId(cryptoObj) {
    var bytes = new Uint8Array(24);
    var c = cryptoObj || (typeof crypto !== 'undefined' ? crypto : null);
    if (c && c.getRandomValues) c.getRandomValues(bytes);
    else for (var i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    var s = '';
    for (var j = 0; j < bytes.length; j += 1) s += ALPHABET.charAt(bytes[j] & 63);
    return s;
  }

  /** What the PDF chip of a row says in one language, and whether Send PDF is allowed. */
  function pdfState(row, lang) {
    if (row.held) return { ok: false, label: 'PDF held back', cls: 'no' };
    var src = row.pdf && row.pdf[lang];
    if (!src) return { ok: false, label: 'No PDF', cls: 'no' };
    return { ok: true, label: src === 'factsheet' ? 'Fact sheet' : 'Brochure', cls: 'ok' };
  }
  /** The confirm step's line when the chosen language has no PDF (a fact sheet can be there in one language only). */
  function noPdfLine(row, lang) {
    if (row.held) return 'The PDF of this property is held back. Send the link instead.';
    return 'No PDF in ' + (lang === 'en' ? 'English' : 'Arabic') + ' for this property. Send the link instead.';
  }
  /* A list that says `warming` (fact sheets the server is still looking up) is asked for once more after this long. */
  var WARM_AGAIN_MS = 1500;

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  /** "12 Dec" in Riyadh time (UTC+3, no daylight saving). */
  function dayLabel(ms) {
    var d = new Date(Number(ms) + 3 * 3600 * 1000);
    if (isNaN(d.getTime())) return '';
    return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()];
  }
  function whoLabel(m) {
    if (m.by) return ' by ' + m.by;
    if (m.origin === 'bot') return ' by the AI assistant';
    if (m.origin === 'mcp') return ' by the Claude app';
    return '';
  }
  /** The "Already sent" line of a row, or '' (`row.sent` is `{ pdf?, link? }` from the ledger). */
  function sentLine(sent) {
    if (!sent) return '';
    var parts = [];
    ['pdf', 'link'].forEach(function (mode) {
      var m = sent[mode];
      if (!m) return;
      parts.push((mode === 'pdf' ? 'PDF' : 'Link') + (m.status === 'uncertain' ? ' (maybe)' : '') + ' on ' + dayLabel(m.at) + whoLabel(m));
    });
    return parts.length ? 'Already sent: ' + parts.join('; ') + '.' : '';
  }

  /** The JSON of one send. The caption is only what the member typed (cut to 500). */
  function bodyFor(sel, rev) {
    var b = { send_id: sel.sendId, seen_rev: Number(rev), listing_id: sel.row.id, mode: sel.mode, lang: sel.lang };
    // A caption goes only when the member wrote or changed one. The default (title and price) is built by the server from the listing
    // as it is at send time; `shown` is the text the confirm step showed, so the server can refuse when that has changed meanwhile.
    var words = sel.edited ? String(sel.caption || '').trim().slice(0, MAX_CAPTION) : '';
    if (words) b.caption = words;
    var seen = sel.mode === 'pdf' ? (sel.row.caption && sel.row.caption[sel.lang]) : (sel.row.link_text && sel.row.link_text[sel.lang]);
    if (typeof seen === 'string' && (sel.mode === 'link' || !words)) b.shown = seen.slice(0, 1500);
    return b;
  }

  /* The answers of OUR server that are a definite "no": nothing was sent. Anything else (no JSON, a proxy error page such as 502,
     a cut body, a 5xx without one of these codes, a network error, a timeout) is a LOST ANSWER: the listing may have gone, so the
     same send id asks again (the same rule as inbox-tools.js). */
  var STOP = { unauthorised: 1, forbidden: 1, not_found: 1, replies_off: 1, sending_disabled: 1, lid_only: 1, bad_seen_rev: 1, bad_send_id: 1 };
  var FAIL = {
    bad_body: 1, body_too_big: 1, bad_listing: 1, unknown_listing: 1, bad_mode: 1, bad_lang: 1, bad_text: 1, no_pdf: 1, pdf_held: 1,
    picker_rate_limited: 1, listing_changed: 1, send_id_reused: 1
  };

  /** What to do with an answer. kind: done | uncertain | lost | stale | reload | retry_same | stop | fail. */
  function decide(status, body, tries) {
    var json = body && typeof body === 'object';
    var err = json ? body.error : undefined;
    var msg = json && typeof body.message === 'string' && body.message ? body.message : 'Not sent.';
    var wait = (json && Number(body.retry_after_s) > 0 ? Number(body.retry_after_s) : 3) * 1000;
    if (status === 200 && json && body.ok === true) return { kind: 'done' };
    if (status === 202 && json && err === 'send_uncertain') return { kind: 'uncertain', message: msg };
    // A refusal code is one of ours only on an error status (4xx, 5xx): our route answers 2xx only with the two answers above, so a
    // 2xx (or a 3xx) carrying a code is a broken or forged body, a LOST answer that must not release the send id.
    if (!json || typeof err !== 'string' || !(status >= 400 && status <= 599)) return { kind: 'lost' };
    if (err === 'busy' || err === 'in_progress') {
      return tries < 8 ? { kind: 'retry_same', waitMs: wait, message: msg } : { kind: 'fail', keepId: true, message: err === 'in_progress' ? TEXT.still : msg };
    }
    // A WhatsApp limit and a send WhatsApp turned down wrote THIS page's outbox row before they were refused, and that row moved the
    // chat's revision on. The page takes a revision only from a 200 (another answer's may count messages it never showed), so any
    // next send from it, automatic or a tap, could only be refused as `stale`: nothing went, and the page asks for a reload.
    if (err === 'whatsapp_limit') return { kind: 'reload', message: body.limit === 'day' ? TEXT.limitDay : TEXT.limit, code: err };
    // keep_id: the server found NO outbox row for this send id after a throw, so nothing went and the chat did not move: the same id
    // may ask again on the next tap (the same rule as inbox-tools.js).
    if (err === 'send_failed' && body.keep_id === true) return { kind: 'fail', keepId: true, message: msg, code: err };
    if (err === 'send_failed') return { kind: 'reload', message: TEXT.refused, code: err };
    if (err === 'stale') return { kind: 'stale', message: TEXT.stale };
    // Two refusals of the dashboard itself, before this route ran, with no message of their own: its per-address limiter (the
    // thumbnails count too) and a request from another origin. Nothing went with THIS request, but an earlier try of the same id may
    // have had a lost answer, so the limit keeps the id: the next tap is the same send, never a second one.
    if (err === 'rate_limited') return { kind: 'fail', keepId: true, message: TEXT.tooMany, code: err };
    if (err === 'forbidden_origin') return { kind: 'stop', message: TEXT.origin };
    if (err === 'unauthorised') return { kind: 'stop', message: TEXT.unauthorised };
    if (STOP[err]) return { kind: 'stop', message: msg };
    if (FAIL[err]) return { kind: 'fail', message: msg, code: err };
    return { kind: 'lost' };
  }

  /**
   * Send one pick. `io.post(body)` resolves `{ status, body }` and rejects on a network error; `io.sleep(ms)`;
   * `io.onState(state, text)`. Returns `{ state: 'sent'|'uncertain'|'failed'|'stopped'|'stale'|'reload', message, keepId, code }`. The send
   * id is fixed when the confirm step opens; it is released ONLY by a definite refusal of ours (`fail`). A lost answer keeps it.
   * The revision is taken from an answer only when the listing was sent (200); never from `stale`, `busy`, `in_progress`, 202 or an error.
   */
  async function sendPick(sel, ctx, io) {
    var tries = 0;
    var lost = 0;
    for (;;) {
      tries += 1;
      io.onState('sending', '');
      var r = null;
      var d;
      try {
        r = await io.post(bodyFor(sel, ctx.rev));
        d = decide(r.status, r.body, tries);
      } catch (e) {
        d = { kind: 'lost' };
      }
      if (d.kind === 'lost') {
        lost += 1;
        if (lost > 3) { io.onState('failed', TEXT.unsure); return { state: 'failed', keepId: true, message: TEXT.unsure }; }
        io.onState('waiting', TEXT.waiting);
        await io.sleep(1500 * lost);
        continue;
      }
      var body = (r && r.body) || {};
      if (d.kind === 'done' && typeof body.rev === 'number' && body.rev > ctx.rev) ctx.rev = body.rev;
      if (d.kind === 'done') { io.onState('sent', ''); return { state: 'sent' }; }
      if (d.kind === 'uncertain') { io.onState('uncertain', d.message); return { state: 'uncertain', message: d.message }; }
      if (d.kind === 'retry_same') {
        io.onState('waiting', d.message);
        await io.sleep(d.waitMs);
        continue;
      }
      if (d.kind === 'stale') { io.onState('failed', d.message); return { state: 'stale', message: d.message }; }
      if (d.kind === 'reload') { io.onState('failed', d.message); return { state: 'reload', message: d.message, code: d.code }; }
      if (d.kind === 'stop') { io.onState('failed', d.message); return { state: 'stopped', message: d.message }; }
      io.onState('failed', d.message);
      return { state: 'failed', keepId: Boolean(d.keepId), message: d.message, code: d.code };
    }
  }

  var core = {
    MAX_CAPTION: MAX_CAPTION, TEXT: TEXT, newSendId: newSendId, pdfState: pdfState, dayLabel: dayLabel, sentLine: sentLine,
    bodyFor: bodyFor, decide: decide, sendPick: sendPick, noPdfLine: noPdfLine, WARM_AGAIN_MS: WARM_AGAIN_MS
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = core;
  if (typeof document === 'undefined') return;

  /* ------------------------------------------------------------------ PAGE */

  var tools = document.querySelector('[data-bona-tools][data-picker]');
  var form = tools && tools.closest ? tools.closest('form.reply') : null;
  if (!tools || !form) return;
  var action = form.getAttribute('action') || '';
  var idMatch = /\/inbox\/([A-Za-z0-9_-]{1,64})\/reply$/.exec(action);
  var revField = form.querySelector('input[name=seen_rev]');
  if (!idMatch || !revField) return;
  var leadId = idMatch[1];
  var postUrl = action.replace(/\/reply$/, '/property');
  var listUrl = '/v1/admin/inbox/picker?lead=' + encodeURIComponent(leadId);

  var ctx = { rev: Number(revField.value) };
  var items = [];
  var client = '';
  var lang = 'ar';
  var ledgerOk = true;
  var win = null;
  var sel = null;
  var sending = false;
  var asked = 0;
  var timer = null; // a typed search waits for a pause
  var warmTimer = null; // the one extra ask after a list that said `warming`
  var opener = null;
  var langChosen = false;
  var reloadMode = false;
  /* After a `stale` answer, a WhatsApp limit or a send WhatsApp turned down EVERY send of this page is blocked until the page is
     reloaded (kept here, not in the window: the toggle, a reopened window and a retry must all stay blocked). The page's own revision is
     the only one that lets a send through. The value is the text that says why ('' = not blocked). */
  var blocked = '';

  function el(tag, props, kids) {
    var n = document.createElement(tag);
    var k;
    if (props) for (k in props) { if (Object.prototype.hasOwnProperty.call(props, k)) { if (k === 'text') n.textContent = props[k]; else n.setAttribute(k, props[k]); } }
    if (kids) for (var i = 0; i < kids.length; i += 1) n.appendChild(kids[i]);
    return n;
  }
  function icon(path) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', path);
    svg.appendChild(p);
    return svg;
  }
  function button(label, cls, svgPath) {
    var b = el('button', { type: 'button', 'class': 'btn ' + (cls || '') });
    if (svgPath) b.appendChild(icon(svgPath));
    b.appendChild(el('span', { 'class': 'tl', text: label }));
    return b;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }

  var openBtn = button('Properties', '', 'M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z');
  openBtn.setAttribute('aria-haspopup', 'dialog');
  tools.appendChild(openBtn);
  tools.hidden = false;

  /* ---- the window ---- */

  var ui = {};
  function build() {
    ui.back = el('div', { 'class': 'pkr-back', 'data-bona-busy': '' });
    ui.box = el('div', { 'class': 'pkr', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'pkr-title' });
    ui.close = button('Close', '');
    var head = el('div', { 'class': 'pkr-head' }, [el('h2', { id: 'pkr-title', text: 'Send a property' }), ui.close]);
    ui.q = el('input', { type: 'search', placeholder: 'Search: name, area, BONA-W014, developer', 'aria-label': 'Search properties', dir: 'auto', maxlength: '80', autocomplete: 'off' });
    ui.en = el('button', { type: 'button', 'aria-pressed': 'false', text: 'EN' });
    ui.ar = el('button', { type: 'button', 'aria-pressed': 'true', text: 'AR' });
    var seg = el('div', { 'class': 'pkr-seg', role: 'group', 'aria-label': 'Language the client receives' }, [ui.en, ui.ar]);
    var bar = el('div', { 'class': 'pkr-bar' }, [ui.q, seg]);
    ui.msg = el('p', { 'class': 'pkr-msg', role: 'status', 'aria-live': 'polite' });
    ui.list = el('ul', { 'class': 'pkr-list', 'aria-label': 'Properties' });
    ui.side = el('div', { 'class': 'pkr-side' });
    var body = el('div', { 'class': 'pkr-body' }, [ui.list, ui.side]);
    [head, bar, ui.msg, body].forEach(function (n) { ui.box.appendChild(n); });
    ui.back.appendChild(ui.box);
    ui.close.addEventListener('click', closeWin);
    ui.back.addEventListener('click', function (e) { if (e.target === ui.back) closeWin(); });
    ui.en.addEventListener('click', function () { langChosen = true; setLang('en'); });
    ui.ar.addEventListener('click', function () { langChosen = true; setLang('ar'); });
    ui.q.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(load, 250); });
    ui.q.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); load(); } });
    ui.box.addEventListener('keydown', onKey);
  }
  function say(text, cls) { ui.msg.textContent = text || ''; ui.msg.className = 'pkr-msg' + (cls ? ' ' + cls : ''); ui.msg.hidden = !text; }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); closeWin(); return; }
    if (e.key !== 'Tab') return;
    var f = Array.prototype.filter.call(ui.box.querySelectorAll('button, input, textarea, a[href]'), function (n) { return !n.disabled && n.offsetParent !== null; });
    if (!f.length) return;
    var first = f[0];
    var last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  function openWin() {
    if (win) return;
    if (!ui.back) build();
    opener = document.activeElement;
    win = true;
    ui.back.setAttribute('data-bona-busy', '');
    document.body.appendChild(ui.back);
    ui.q.value = '';
    // A send whose outcome is not known stays on screen with its id: closing the window must not make a second send of it.
    if (sel && sel.locked) { showConfirm(true); drawConfirm(); } else { sel = null; showConfirm(false); }
    setLang(lang);
    say(blocked || 'Loading…', blocked ? 'bad' : '');
    clear(ui.list);
    load();
    ui.q.focus();
  }
  function closeWin() {
    if (!shut() || !root.bonaChat) return;
    if (blocked) showThread(); else root.bonaChat.look();
  }
  /** Takes the window away; false when there is none, or a send is on its way. */
  function shut() {
    if (!win || sending) return false;
    win = null;
    clearTimeout(timer);
    clearTimeout(warmTimer);
    asked += 1;
    if (!(sel && sel.locked)) sel = null;
    if (ui.back.parentNode) ui.back.parentNode.removeChild(ui.back);
    ui.back.removeAttribute('data-bona-busy');
    if (opener && opener.focus) { try { opener.focus(); } catch (e) { /* gone */ } }
    return true;
  }
  openBtn.addEventListener('click', openWin);

  /** The chat as it is now: the page again, or in the new look (day-chat.js) its thread in place, under a window that is closed. What it
      was drawn at is then the page's own revision, so a block that waited for a reload is over. */
  function again() {
    if (!root.bonaChat) { location.reload(); return; }
    sel = null;
    shut();
    showThread();
  }
  function showThread() {
    blocked = '';
    reloadMode = false;
    root.bonaChat.fresh().then(function (rev) { ctx.rev = Math.max(ctx.rev, Number(rev) || 0); });
  }

  function setLang(l) {
    // While a send's outcome is not known its language and caption stay as they were sent.
    if (sel && sel.locked) return;
    lang = l === 'en' ? 'en' : 'ar';
    ui.en.setAttribute('aria-pressed', lang === 'en' ? 'true' : 'false');
    ui.ar.setAttribute('aria-pressed', lang === 'ar' ? 'true' : 'false');
    drawList();
    if (sel && !sending) { sel.lang = lang; if (!sel.edited) sel.caption = ''; drawConfirm(); }
  }

  /* ---- the list ---- */

  /* One limit (70 s) for the whole answer, its body included: a stalled body ends as a lost answer, never as a hung window. */
  function api(url, init) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var t = ctrl ? setTimeout(function () { ctrl.abort(); }, 70000) : null;
    var opts = { credentials: 'same-origin', headers: { 'X-Bona-Dash': '1' } };
    if (init) { opts.method = init.method; opts.body = init.body; opts.headers['Content-Type'] = 'application/json'; }
    if (ctrl) opts.signal = ctrl.signal;
    var done = function () { if (t) clearTimeout(t); };
    return fetch(url, opts).then(function (res) {
      return res.json().then(function (b) { return b; }, function () { return null; }).then(function (b) { done(); return { status: res.status, body: b }; });
    }).then(function (v) { return v; }, function (e) { done(); throw e; });
  }

  /* `again`: this is the one extra ask after a list that said `warming`; it never asks once more itself. */
  function load(again) {
    var mine = (asked += 1);
    clearTimeout(warmTimer); // this list is the newer one: no extra ask is left over from an older one
    var q = ui.q.value.trim();
    api(listUrl + (q ? '&q=' + encodeURIComponent(q) : '')).then(function (r) {
      if (mine !== asked || !win) return;
      var b = r.body || {};
      if (r.status !== 200 || !b.ok) { say(b.message || TEXT.list_failed, 'bad'); clear(ui.list); return; }
      items = b.items || [];
      client = b.client || '';
      ledgerOk = b.ledger !== false;
      if (!sel && !langChosen) { langChosen = true; setLang(b.lang); }
      if (blocked) say(blocked, 'bad'); else say(ledgerOk ? '' : 'Could not check what was sent before.', ledgerOk ? '' : 'warn');
      drawList();
      refreshSel();
      // Fact sheets of these rows are still being looked up (the server asks the site a few at a time): ask once more in a moment so
      // the ones found show. The next list (a search) or closing the window cancels it; it never cancels a search that waits.
      if (again !== true && Number(b.warming) > 0) warmTimer = setTimeout(function () { load(true); }, WARM_AGAIN_MS);
    }, function () { if (mine === asked && win) { say(TEXT.network, 'bad'); } });
  }

  function chip(text, cls) { return el('span', { 'class': 'pkr-chip' + (cls ? ' ' + cls : ''), text: text }); }

  function drawList() {
    if (!ui.list) return;
    clear(ui.list);
    if (!items.length && win && !ui.msg.textContent) { ui.list.appendChild(el('li', { 'class': 'pkr-empty', text: 'No property matches.' })); return; }
    items.forEach(function (row) {
      var st = pdfState(row, lang);
      var li = el('li', { 'class': 'pkr-row' + (sel && sel.row.id === row.id ? ' sel' : '') });
      var th = el('img', { 'class': 'pkr-th', alt: '', width: '56', height: '56', loading: 'lazy' });
      if (row.thumb) th.setAttribute('src', row.thumb);
      li.appendChild(th);
      var main = el('div');
      main.appendChild(el('div', { 'class': 'pkr-tt', dir: 'auto', text: (row.title && (row.title[lang] || row.title.en)) || row.id }));
      var meta = el('div', { 'class': 'pkr-meta' });
      meta.appendChild(el('span', { dir: 'auto', text: (row.price && (row.price[lang] || row.price.en)) || '' }));
      meta.appendChild(el('span', { text: row.id }));
      if (row.status && row.status !== 'available') meta.appendChild(chip(row.status.charAt(0).toUpperCase() + row.status.slice(1), 'no'));
      meta.appendChild(chip(st.label, st.cls));
      main.appendChild(meta);
      li.appendChild(main);
      var line = sentLine(row.sent);
      if (line) li.appendChild(el('div', { 'class': 'pkr-sent', text: line }));
      var acts = el('div', { 'class': 'pkr-acts' });
      var pdfBtn = button('Send PDF', '');
      pdfBtn.disabled = !st.ok;
      if (!st.ok) pdfBtn.setAttribute('title', st.label);
      var linkBtn = button('Send link', '');
      pdfBtn.addEventListener('click', function () { pick(row, 'pdf'); });
      linkBtn.addEventListener('click', function () { pick(row, 'link'); });
      acts.appendChild(pdfBtn);
      acts.appendChild(linkBtn);
      li.appendChild(acts);
      ui.list.appendChild(li);
    });
  }

  /* ---- the confirm step ---- */

  function showConfirm(on) {
    if (!ui.box) return;
    ui.box.className = 'pkr' + (on ? ' confirming' : '');
    if (!on) clear(ui.side);
  }
  function pick(row, mode) {
    if (sending) return;
    if (blocked) { say(blocked, 'bad'); return; }
    if (sel && sel.locked) { say(TEXT.unsure, 'warn'); return; }
    // A new pick is a new send: its own id, kept until the outcome is known.
    reloadMode = false;
    sel = { row: row, mode: mode, lang: lang, caption: '', edited: false, sendId: newSendId(), done: false };
    showConfirm(true);
    drawList();
    drawConfirm();
  }
  /* A newer list has the row that is picked: the confirm step takes it (a fact sheet found meanwhile opens Send, one that is gone closes
     it). Never once the send is out, not known or ended: what was sent is what stays on screen. A row that shows the same is not drawn
     again, and what the member typed, the cursor and the focus stay where they are. */
  function refreshSel() {
    if (!sel || sel.locked || sel.done || sending || reloadMode || blocked) return;
    var row = null;
    items.forEach(function (r) { if (r.id === sel.row.id) row = r; });
    if (!row || JSON.stringify(row) === JSON.stringify(sel.row)) return;
    sel.row = row;
    var at = document.activeElement;
    var cap = at && at === ui.cap ? { from: at.selectionStart, to: at.selectionEnd } : null;
    var onGo = at && at === ui.go;
    var inside = false;
    for (var n = at; n && !inside; n = n.parentNode) inside = n === ui.side;
    drawConfirm(true);
    // The same control again; from anything else in here to Cancel, never to Send: an Enter already on its way must not send.
    if (cap) { ui.cap.focus(); ui.cap.selectionStart = cap.from; ui.cap.selectionEnd = cap.to; } else if (inside) (onGo && !ui.go.disabled ? ui.go : ui.cancel).focus();
  }
  /* `keepFocus`: drawn again by a newer list, not by the member: the focus is not taken. */
  function drawConfirm(keepFocus) {
    if (!sel) { showConfirm(false); return; }
    var row = sel.row;
    clear(ui.side);
    ui.side.appendChild(el('h3', { text: 'Send to ' + (client || 'this client') }));
    ui.side.appendChild(el('div', { dir: 'auto', 'class': 'pkr-tt', text: ((row.title && (row.title[sel.lang] || row.title.en)) || row.id) + ' (' + row.id + ')' }));
    var what;
    // A fact sheet can be there in one language only: after the toggle the chosen language may have no PDF, and then nothing is named.
    var noPdf = sel.mode === 'pdf' && !pdfState(row, sel.lang).ok;
    if (noPdf) {
      what = el('div', { 'class': 'pkr-what' }, [el('span', { text: noPdfLine(row, sel.lang) })]);
    } else if (sel.mode === 'pdf') {
      var name = (row.pdf_name && row.pdf_name[sel.lang]) || 'brochure.pdf';
      what = el('div', { 'class': 'pkr-what' }, [el('span', { text: 'PDF file: ' + name })]);
      var href = row.pdf_url && row.pdf_url[sel.lang];
      if (href && /^https:\/\//.test(href)) {
        what.appendChild(document.createTextNode(' '));
        what.appendChild(el('a', { href: href, target: '_blank', rel: 'noopener', text: 'Preview' }));
      }
    } else {
      what = el('div', { 'class': 'pkr-what', dir: 'auto', text: (row.link_text && row.link_text[sel.lang]) || '' });
    }
    ui.side.appendChild(what);
    var line = sentLine(row.sent);
    if (line) ui.side.appendChild(el('div', { 'class': 'pkr-sent', text: line + ' You may send it again.' }));
    var label = el('label', { 'for': 'pkr-cap', text: sel.mode === 'pdf' ? 'Caption under the file (emptied: the default is sent)' : 'Words before the link (optional)' });
    ui.cap = el('textarea', { id: 'pkr-cap', maxlength: String(MAX_CAPTION), dir: 'auto' });
    // Untouched, the default is only shown (a preview): it is not sent back as if the member had written it.
    ui.cap.value = sel.edited ? sel.caption : (sel.mode === 'pdf' ? ((row.caption && row.caption[sel.lang]) || '') : '');
    ui.cap.addEventListener('input', function () { sel.caption = ui.cap.value; sel.edited = true; });
    ui.side.appendChild(label);
    ui.side.appendChild(ui.cap);
    ui.status = el('p', { 'class': 'pkr-msg', role: 'status', 'aria-live': 'polite' });
    ui.side.appendChild(ui.status);
    // Drawn again (a reopened window, the language toggle): the outcome of this send stays on screen, and the button that reloads says so.
    if (sel.note) setStatus(sel.note.text, sel.note.cls);
    ui.go = button('Send', 'pri');
    ui.cancel = button(reloadMode ? 'Reload the chat' : 'Cancel', '');
    ui.go.addEventListener('click', go);
    var locked = Boolean(sel.locked);
    ui.cap.disabled = locked;
    ui.en.disabled = locked;
    ui.ar.disabled = locked;
    if (blocked || sel.done || reloadMode || noPdf) ui.go.disabled = true;
    ui.cancel.addEventListener('click', function () {
      if (sending) return;
      if (reloadMode) { again(); return; }
      // A send whose outcome is not known is never dropped from here (a new pick would be a second send): the window just closes.
      if (sel && sel.locked) { closeWin(); return; }
      sel = null; showConfirm(false); drawList();
    });
    ui.side.appendChild(el('div', { 'class': 'pkr-more' }, [ui.go, ui.cancel]));
    if (keepFocus !== true) ui.go.focus();
  }

  /** The confirm step's status line; kept on the send itself (`sel.note`) so a redraw shows it again. */
  function setStatus(text, cls) {
    if (sel) sel.note = text ? { text: text, cls: cls || '' } : null;
    if (ui.status) { ui.status.textContent = text || ''; ui.status.className = 'pkr-msg' + (cls ? ' ' + cls : ''); }
  }

  var io = {
    post: function (body) { return api(postUrl, { method: 'POST', body: JSON.stringify(body) }); },
    sleep: function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); },
    onState: function (state, text) {
      if (state === 'sending') setStatus(TEXT.sending + '…');
      else if (state === 'waiting') setStatus(text, 'warn');
      else if (state === 'failed' || state === 'uncertain') setStatus(text, state === 'failed' ? 'bad' : 'warn');
    }
  };

  function lockUi(on) {
    if (sel) sel.locked = on;
    ui.en.disabled = on;
    ui.ar.disabled = on;
    if (ui.cap) ui.cap.disabled = on;
  }
  function reloadOnly() {
    ui.go.disabled = true;
    ui.cancel.disabled = false;
    ui.cancel.lastChild.textContent = 'Reload the chat';
    reloadMode = true;
  }

  async function go() {
    // reloadMode: this send ended in "reload the chat" (a stop, not sure, stale); only a reload or a new pick goes on from here.
    if (sending || !sel || sel.done || reloadMode) return;
    if (sel.mode === 'pdf' && !pdfState(sel.row, sel.lang).ok) return; // no PDF in the chosen language: Send is off
    if (blocked) { setStatus(blocked, 'bad'); reloadOnly(); return; }
    ctx.rev = Math.max(ctx.rev, Number(revField.value) || 0); // the new look moves the form's number on by itself
    sending = true;
    // From the first try until a definite answer the language and the caption are locked: what goes is what was shown.
    lockUi(true);
    ui.go.disabled = true;
    ui.cancel.disabled = true;
    ui.close.disabled = true;
    var r = await sendPick(sel, ctx, io);
    sending = false;
    ui.close.disabled = false;
    if (r.state === 'sent') {
      sel.done = true;
      if (root.bonaChat) { again(); return; }
      setStatus('Sent. Reloading the chat.');
      setTimeout(function () { location.reload(); }, 700);
      return;
    }
    if (r.state === 'uncertain') {
      // Never retried from here: the member looks at WhatsApp, then reloads the chat.
      sel.done = true;
      reloadOnly();
      return;
    }
    if (r.state === 'stale' || r.state === 'reload') {
      // Nothing was sent, and nothing is adopted from this answer: no send from this page until it is reloaded. `reload` (a WhatsApp
      // limit, a send WhatsApp turned down): its own outbox row moved the chat on, so a retry could only be `stale`. No wait, no lock.
      blocked = r.message;
      lockUi(false);
      setStatus(r.message, 'bad');
      reloadOnly();
      return;
    }
    if (r.state === 'stopped') { lockUi(false); reloadOnly(); return; }
    if (r.keepId) {
      // No clear answer, or "busy" ran out: it may have gone. The same id and the same words stay; the next tap asks again.
      ui.go.disabled = false;
      ui.cancel.disabled = false;
      return;
    }
    // A definite refusal: nothing went, so the next try is a new send and the words are free again.
    sel.sendId = newSendId();
    lockUi(false);
    if (r.code === 'listing_changed') { sel = null; showConfirm(false); load(); say(r.message, 'warn'); return; }
    ui.go.disabled = false;
    ui.cancel.disabled = false;
  }
})(typeof window !== 'undefined' ? window : this);
