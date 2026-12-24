/* The inbox's Attach and Voice note tools (2026-12-21 design-bona.md §2.5). Loaded only by a thread whose switch `inbox_attach` is
   on; without this file (or without script) the plain reply form works as before. No inline script: this is a same-origin file,
   as the CSP requires. Two parts: the CORE (pure rules, no page: tested in Node) and the PAGE (the buttons, the queue, the recorder).

   One send id per file, made when the file is queued and kept for every retry of that file (a double tap, a lost answer, a
   "busy"), so the server sends it once. A definite refusal makes the next try a new send. "Not sure it went" (202) is never
   retried by this page. */
(function (root) {
  'use strict';

  /* ------------------------------------------------------------------ CORE */

  var MAX_BYTES = 25 * 1024 * 1024;
  var MAX_VOICE_BYTES = 12 * 1024 * 1024;
  var MAX_FILES = 6;
  var MAX_CAPTION = 500;
  var MAX_SECONDS = 300;
  var EXT = {
    jpg: 1, jpeg: 1, png: 1, webp: 1, gif: 1, heic: 1, mp4: 1, '3gp': 1, mov: 1,
    pdf: 1, doc: 1, docx: 1, xls: 1, xlsx: 1, ppt: 1, pptx: 1, txt: 1, csv: 1,
    ogg: 1, webm: 1, m4a: 1, mp3: 1, aac: 1, wav: 1, opus: 1
  };
  var AUDIO_EXT = { ogg: 1, webm: 1, m4a: 1, mp3: 1, aac: 1, wav: 1, opus: 1 };
  var TEXT = {
    too_big: 'File too large (max 25 MB).',
    type: 'This file type cannot be sent.',
    empty: 'The file is empty.',
    too_many: 'At most 6 files at a time.',
    network: 'Could not reach the server. Check the connection, then try again.',
    voice_caption: 'A caption cannot go with a voice note.',
    mic: 'Microphone not available. Pick an audio file instead.',
    unauthorised: 'Sign in again.',
    unsure: 'Not sure it went. Check WhatsApp before sending it again.',
    still: 'Still sending. Check WhatsApp before sending it again.',
    stale: 'A new message arrived. Read it, then send again.'
  };

  function extOf(name) {
    var m = /\.([A-Za-z0-9]{1,5})$/.exec(String(name || ''));
    return m ? m[1].toLowerCase() : '';
  }
  function isAudioName(name) { return Boolean(AUDIO_EXT[extOf(name)]); }

  function formatSize(n) {
    n = Number(n);
    if (!isFinite(n) || n < 0) return '';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return Math.round(n) + ' B';
  }

  /** `null` when the file may be queued, else the words to show. The server decides the type again from the bytes. */
  function checkFile(file, kind) {
    if (!file || typeof file.size !== 'number') return TEXT.type;
    if (file.size === 0) return TEXT.empty;
    if (file.size > (kind === 'voice' ? MAX_VOICE_BYTES : MAX_BYTES)) return TEXT.too_big;
    if (kind !== 'voice' && !EXT[extOf(file.name)]) return TEXT.type;
    return null;
  }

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

  /** The headers of one upload. Text is URI-encoded; Content-Type is left to the browser (the server never reads it). */
  function headersFor(item, rev) {
    var h = {
      'X-Bona-Dash': '1',
      'X-Bona-Send-Id': item.sendId,
      'X-Bona-Seen-Rev': String(rev),
      'X-Bona-File-Name': encodeURIComponent(String(item.name || 'file').slice(0, 120))
    };
    if (item.kind === 'voice') {
      h['X-Bona-Kind'] = 'voice';
      if (item.duration) h['X-Bona-Duration'] = String(Math.round(item.duration));
    } else if (item.caption) {
      h['X-Bona-Caption'] = encodeURIComponent(String(item.caption).slice(0, MAX_CAPTION));
    }
    return h;
  }

  /* The answers of OUR server that are a definite "no": the file was not sent. Anything else (no JSON, a proxy error page, a 5xx
     without one of these codes, a network error, a timeout) is a LOST ANSWER: the file may have gone, so the same send id asks again. */
  var STOP = { unauthorised: 1, forbidden: 1, not_found: 1, replies_off: 1, sending_disabled: 1, lid_only: 1, bad_seen_rev: 1, bad_send_id: 1 };
  var FAIL = {
    bad_text: 1, voice_caption: 1, length_required: 1, empty_file: 1, file_too_big: 1, file_type: 1, voice_unavailable: 1,
    voice_failed: 1, voice_too_big: 1, bad_name: 1, file_missing: 1, send_failed: 1, upload_aborted: 1
  };

  /** What to do with an answer. kind: done | uncertain | lost | stale | retry_same | retry_new | stop (whole batch) | fail (this file). */
  function decide(status, body, tries) {
    var json = body && typeof body === 'object';
    var err = json ? body.error : undefined;
    var msg = json && typeof body.message === 'string' && body.message ? body.message : 'Not sent.';
    var wait = (json && Number(body.retry_after_s) > 0 ? Number(body.retry_after_s) : 3) * 1000;
    if (status === 200 && json && body.ok === true) return { kind: 'done' };
    if (status === 202 && json && err === 'send_uncertain') return { kind: 'uncertain', message: msg };
    if (!json || typeof err !== 'string') return { kind: 'lost' };
    if (err === 'busy' || err === 'attach_rate_limited' || err === 'in_progress') {
      return tries < 6 ? { kind: 'retry_same', waitMs: wait, message: msg } : { kind: 'fail', keepId: true, message: err === 'in_progress' ? TEXT.still : msg };
    }
    if (err === 'whatsapp_limit') {
      return Number(body.retry_after_s) > 0 && tries < 4 ? { kind: 'retry_new', waitMs: wait, message: msg } : { kind: 'fail', message: msg };
    }
    if (err === 'stale') return { kind: 'stale', message: TEXT.stale };
    if (err === 'unauthorised') return { kind: 'stop', message: TEXT.unauthorised };
    if (STOP[err]) return { kind: 'stop', message: msg };
    // keep_id: the server found no outbox row for this id, so nothing went and the same id may ask again.
    if (FAIL[err]) return { kind: 'fail', keepId: err === 'send_failed' && json && body.keep_id === true, message: msg };
    return { kind: 'lost' };
  }

  /** The revision a thread page was drawn at (the reply form's hidden `seen_rev`), or null. */
  function parseRev(html) {
    var m = /<input[^>]*\bname="seen_rev"[^>]*>/.exec(String(html || ''));
    var v = m ? /\bvalue="(\d{1,15})"/.exec(m[0]) : null;
    return v ? Number(v[1]) : null;
  }

  /** The chat's own thread address (GET) from the reply form's action (POST /v1/admin/inbox/ID/reply), or null. */
  function threadUrl(action) {
    var m = /^\/v1\/admin\/inbox\/([A-Za-z0-9_-]{1,64})\/reply$/.exec(String(action || ''));
    return m ? '/dashboard/inbox/' + m[1] : null;
  }

  /** How many items still wait to be sent (queued or refused and still listed). */
  function leftToSend(items) {
    var n = 0;
    for (var i = 0; i < items.length; i += 1) { if (items[i].state === 'queued' || items[i].state === 'failed') n += 1; }
    return n;
  }

  /** The caption after a file was removed: with no file left the caption row is hidden, so its text must not stay as a draft. */
  function captionAfterRemove(remaining, value) { return remaining > 0 ? value : ''; }

  /** The line shown when the whole queue is finished (nothing left to send): "Sent" only when nothing is unsure. */
  function finishLine(items, canReload) {
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].state === 'uncertain') return { text: TEXT.unsure, bad: true, delayMs: 4000 };
    }
    // The line promises a reload only when one will come.
    return { text: canReload === false ? 'Sent.' : 'Sent. Reloading the chat.', bad: false, delayMs: 700 };
  }

  /** The caption field after a send: the text that was just sent is emptied, but only if the field still holds exactly it. */
  function captionAfterSend(sent, current) {
    return sent !== '' && String(current).trim() === sent ? '' : current;
  }

  /**
   * May the timed reload after a finished send go ahead? Only when nothing new was started in the meantime: no file waiting or refused,
   * no recording or open preview, no caption and no reply text typed. `st` = { items, recording, preview, caption, reply }.
   */
  function mayReload(st) {
    var items = st.items || [];
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].state !== 'sent' && items[i].state !== 'uncertain') return false;
    }
    if (st.recording || st.preview) return false;
    return String(st.caption || '').trim() === '' && String(st.reply || '').trim() === '';
  }

  /**
   * "Busy" = at least one item is queued, uploading, waiting for a retry or failed-but-still-listed; a batch whose items are all
   * sent or unsure is finished. Computed from the items, never kept as a flag.
   */
  function isBusy(items, recording, preview) {
    if (recording || preview) return true;
    for (var i = 0; i < items.length; i += 1) {
      var st = items[i].state;
      if (st !== 'sent' && st !== 'uncertain') return true;
    }
    return false;
  }

  /**
   * Send one queued item. `io.upload(item, headers)` resolves `{ status, body }` and rejects on a network error; `io.sleep(ms)`;
   * `io.onState(item, state, text, pct)`. Returns `{ state: 'sent'|'uncertain'|'failed'|'stopped'|'stale' }`. The send id is
   * fixed when the item is made; it is released ONLY by a definite refusal of ours (`fail`, `retry_new`). A lost answer keeps it.
   * The revision is taken from an answer only when the file was sent; a `stale` answer never moves it.
   */
  async function sendItem(item, ctx, io) {
    var tries = 0;
    var lost = 0;
    for (;;) {
      tries += 1;
      io.onState(item, 'uploading', '', 0);
      var r = null;
      var d;
      try {
        r = await io.upload(item, headersFor(item, ctx.rev));
        d = decide(r.status, r.body, tries);
      } catch (e) {
        d = { kind: 'lost' };
      }
      if (d.kind === 'lost') {
        lost += 1;
        if (lost > 3) { io.onState(item, 'failed', TEXT.unsure, 0); return { state: 'failed', keepId: true }; }
        io.onState(item, 'waiting', 'No clear answer. Asking again.', 0);
        await io.sleep(1500 * lost);
        continue;
      }
      var body = (r && r.body) || {};
      if (d.kind === 'done' && typeof body.rev === 'number' && body.rev > ctx.rev) ctx.rev = body.rev;
      if (d.kind === 'done') { io.onState(item, 'sent', '', 100); return { state: 'sent' }; }
      if (d.kind === 'uncertain') { io.onState(item, 'uncertain', d.message, 100); return { state: 'uncertain' }; }
      if (d.kind === 'retry_same' || d.kind === 'retry_new') {
        io.onState(item, 'waiting', d.message, 0);
        await io.sleep(d.waitMs);
        if (d.kind === 'retry_new') item.sendId = newSendId();
        continue;
      }
      if (d.kind === 'stale') { io.onState(item, 'failed', d.message, 0); return { state: 'stale', message: d.message }; }
      if (d.kind === 'stop') { io.onState(item, 'failed', d.message, 0); return { state: 'stopped', message: d.message }; }
      // A definite refusal: the next try of this file is a new send, except when nothing was decided ("busy" ran out of tries).
      io.onState(item, 'failed', d.message, 0);
      return { state: 'failed', keepId: Boolean(d.keepId) };
    }
  }

  /** The first of these the browser's recorder can make; '' lets the browser choose. */
  function pickMime(Recorder) {
    var list = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
    if (!Recorder || typeof Recorder.isTypeSupported !== 'function') return '';
    for (var i = 0; i < list.length; i += 1) { try { if (Recorder.isTypeSupported(list[i])) return list[i]; } catch (e) { /* next */ } }
    return '';
  }
  function extForMime(mime) {
    if (/ogg/.test(mime)) return 'ogg';
    if (/mp4|aac|m4a/.test(mime)) return 'm4a';
    return 'webm';
  }
  /** Stop every track of a stream (a stream is the microphone: its light goes off). */
  function stopStream(stream) {
    if (!stream || typeof stream.getTracks !== 'function') return;
    stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) { /* gone */ } });
  }

  /**
   * The microphone's one-at-a-time rule. `begin()` gives a token for the tap that may ask for the microphone, or null while another
   * tap is still waiting for the prompt or a recording runs. `arrived(token, stream)` says whether the stream may be used: a stream
   * that comes after Cancel / pagehide is stopped on the spot. `cancel()` marks the waiting tap cancelled; the gate stays closed
   * until its stream arrives or fails, so a second tap never opens a second prompt.
   */
  function micGate() {
    var g = { acquiring: null, current: null };
    g.begin = function () {
      if (g.acquiring || g.current) return null;
      g.acquiring = { cancelled: false };
      return g.acquiring;
    };
    g.arrived = function (token, stream) {
      if (g.acquiring === token) g.acquiring = null;
      if (token.cancelled) { stopStream(stream); return false; }
      return true;
    };
    g.failed = function (token) { if (g.acquiring === token) g.acquiring = null; };
    g.cancel = function () { if (g.acquiring) g.acquiring.cancelled = true; };
    return g;
  }

  function clock(seconds) {
    var s = Math.max(0, Math.floor(seconds));
    return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
  }

  var core = {
    MAX_BYTES: MAX_BYTES, MAX_FILES: MAX_FILES, MAX_CAPTION: MAX_CAPTION, MAX_SECONDS: MAX_SECONDS, TEXT: TEXT,
    extOf: extOf, isAudioName: isAudioName, formatSize: formatSize, checkFile: checkFile, newSendId: newSendId,
    headersFor: headersFor, decide: decide, sendItem: sendItem, parseRev: parseRev, finishLine: finishLine, captionAfterSend: captionAfterSend, mayReload: mayReload, threadUrl: threadUrl, captionAfterRemove: captionAfterRemove, leftToSend: leftToSend, isBusy: isBusy, micGate: micGate, stopStream: stopStream, pickMime: pickMime, extForMime: extForMime, clock: clock
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = core;
  if (typeof document === 'undefined') return;

  /* ------------------------------------------------------------------ PAGE */

  var tools = document.querySelector('[data-bona-tools][data-attach]');
  var form = tools && tools.closest ? tools.closest('form.reply') : null;
  if (!tools || !form) return;
  var action = form.getAttribute('action') || '';
  var url = action.replace(/\/reply$/, '/attach');
  var revField = form.querySelector('input[name=seen_rev]');
  var textarea = form.querySelector('textarea');
  if (!/\/attach$/.test(url) || !revField) return;

  var ctx = { rev: Number(revField.value) };
  var queue = [];
  var sending = false;
  var recording = null;
  var preview = null;
  var mic = micGate();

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
    // Only a button with an icon may lose its words on a narrow phone (class `ico`); its name stays for a screen reader.
    var b = el('button', { type: 'button', 'class': 'btn ' + (cls || '') + (svgPath ? ' ico' : '') });
    if (svgPath) { b.setAttribute('aria-label', label); b.appendChild(icon(svgPath)); }
    b.appendChild(el('span', { 'class': 'tl', text: label }));
    return b;
  }

  var attachBtn = button('Attach', '', 'M21 12.5l-8.5 8.5a5.5 5.5 0 01-7.8-7.8l9-9a3.7 3.7 0 015.2 5.2l-9 9a1.8 1.8 0 01-2.6-2.6l8-8');
  var voiceBtn = button('Voice note', '', 'M12 3a3 3 0 00-3 3v6a3 3 0 006 0V6a3 3 0 00-3-3zM6 11a6 6 0 0012 0M12 17v4');
  var fileInput = el('input', { type: 'file', multiple: '', hidden: '', 'aria-label': 'Choose files' });
  var audioInput = el('input', { type: 'file', accept: 'audio/*', hidden: '', 'aria-label': 'Choose an audio file' });
  var list = el('ul', { 'class': 'tq', 'aria-label': 'Files to send' });
  var caption = el('input', { type: 'text', maxlength: String(MAX_CAPTION), placeholder: 'Caption for the first file (optional)', 'aria-label': 'Caption', dir: 'auto' });
  var sendBtn = button('Send', 'pri');
  var clearBtn = button('Clear', '');
  var msg = el('p', { 'class': 'tmsg', role: 'status', 'aria-live': 'polite' });
  var recRow = el('div', { 'class': 'rec' });
  var row = el('div', { 'class': 'tqrow' });
  [caption, sendBtn, clearBtn].forEach(function (n) { row.appendChild(n); });
  caption.style.flex = '1 1 200px';
  [attachBtn, voiceBtn, fileInput, audioInput, list, row, recRow, msg].forEach(function (n) { tools.appendChild(n); });
  row.hidden = true;
  recRow.hidden = true;
  tools.hidden = false;

  function say(text, bad) { msg.textContent = text || ''; msg.className = 'tmsg' + (bad ? ' bad' : ''); msg.hidden = !text; }
  say('');
  function refreshBusy() {
    var busy = sending || isBusy(queue, recording, preview);
    if (busy) tools.setAttribute('data-bona-busy', ''); else tools.removeAttribute('data-bona-busy');
  }
  function stateWord(s) {
    return { queued: 'Ready', uploading: 'Sending', waiting: 'Waiting', sent: 'Sent', uncertain: 'Not sure it went. Check WhatsApp.', failed: 'Not sent' }[s] || '';
  }

  function draw() {
    while (list.firstChild) list.removeChild(list.firstChild);
    queue.forEach(function (it) {
      var li = el('li');
      li.appendChild(el('span', { 'class': 'nm', dir: 'auto', text: it.name }));
      li.appendChild(el('span', { 'class': 'sz', text: formatSize(it.file.size) }));
      li.appendChild(el('span', { 'class': 'stt' + (it.state === 'failed' ? ' bad' : it.state === 'uncertain' || it.state === 'waiting' ? ' warn' : ''), text: it.text || stateWord(it.state) }));
      if (it.state === 'uploading') li.appendChild(el('progress', { max: '100', value: String(it.pct || 0) }));
      if (!sending && (it.state === 'queued' || it.state === 'failed')) {
        var rm = button('Remove', '');
        rm.setAttribute('aria-label', 'Remove ' + it.name);
        rm.addEventListener('click', function () { queue.splice(queue.indexOf(it), 1); caption.value = captionAfterRemove(leftToSend(queue), caption.value); draw(); });
        li.appendChild(rm);
      }
      list.appendChild(li);
    });
    row.hidden = queue.length === 0;
    var todo = queue.filter(function (i) { return i.state === 'queued' || i.state === 'failed'; }).length;
    sendBtn.lastChild.textContent = todo > 1 ? 'Send ' + todo + ' files' : 'Send';
    sendBtn.disabled = sending || todo === 0;
    clearBtn.disabled = sending;
    attachBtn.disabled = sending;
    voiceBtn.disabled = sending || recording !== null;
    refreshBusy();
  }

  function add(files, kind) {
    var problems = [];
    Array.prototype.forEach.call(files, function (f) {
      if (queue.length >= MAX_FILES) { if (problems.indexOf(TEXT.too_many) < 0) problems.push(TEXT.too_many); return; }
      var why = checkFile(f, kind);
      if (why) { problems.push(f.name + ': ' + why); return; }
      queue.push({
        file: f, name: f.name || (kind === 'voice' ? 'voice-note' : 'file'), kind: kind === 'voice' || isAudioName(f.name) ? 'voice' : 'file',
        sendId: newSendId(), state: 'queued', text: '', pct: 0, caption: '', duration: 0
      });
    });
    say(problems.join(' '), problems.length > 0);
    draw();
  }

  function upload(item, headers) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open('POST', url);
      x.withCredentials = true;
      x.timeout = 5 * 60 * 1000;
      Object.keys(headers).forEach(function (k) { x.setRequestHeader(k, headers[k]); });
      x.upload.onprogress = function (e) {
        if (e.lengthComputable) { item.pct = Math.round((e.loaded / e.total) * 100); draw(); }
      };
      x.onload = function () {
        var body = null;
        try { body = JSON.parse(x.responseText); } catch (e) { body = null; }
        resolve({ status: x.status, body: body });
      };
      x.onerror = function () { reject(new Error('network')); };
      x.ontimeout = function () { reject(new Error('timeout')); };
      x.onabort = function () { reject(new Error('abort')); };
      x.send(item.file);
    });
  }
  var io = {
    upload: upload,
    sleep: function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); },
    onState: function (item, state, text, pct) { item.state = state; item.text = text; item.pct = pct; draw(); }
  };

  /* A stale answer: show the person what arrived (the thread part of a fresh page, put in place; the files stay in the queue) and take
     the revision of THAT page. The next tap on Send is theirs; nothing is adopted from the refused answer. */
  async function refreshThread() {
    try {
      // The new look (day-chat.js) draws its thread in place and says which revision is on the screen.
      if (root.bonaChat) { ctx.rev = Math.max(ctx.rev, Number(await root.bonaChat.fresh()) || 0); return; }
      var back = threadUrl(action);
      if (!back) return;
      var res = await fetch(back, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
      if (!res.ok) return;
      var html = await res.text();
      var rev = parseRev(html);
      var doc = new DOMParser().parseFromString(html, 'text/html');
      var fresh = doc.querySelector('[data-pulse]');
      var here = document.querySelector('[data-pulse]');
      if (rev === null || !fresh || !here) return;
      var kids = Array.prototype.slice.call(fresh.childNodes).map(function (n) { return document.importNode(n, true); });
      here.replaceChildren.apply(here, kids);
      if (fresh.getAttribute('data-pulse-token')) here.setAttribute('data-pulse-token', fresh.getAttribute('data-pulse-token'));
      ctx.rev = rev;
      revField.value = String(rev);
    } catch (e) { /* the message tells them to reload */ }
  }

  async function sendAll() {
    if (sending) return;
    var text = caption.value.trim();
    var todo = queue.filter(function (i) { return i.state === 'queued' || i.state === 'failed'; });
    if (!todo.length) return;
    // The caption belongs to the first file that can carry one (a voice note cannot).
    var carrier = todo.filter(function (i) { return i.kind !== 'voice'; })[0];
    if (text && !carrier) { say(TEXT.voice_caption, true); return; }
    todo.forEach(function (i) { i.caption = i === carrier ? text : ''; });
    // The reply form's number moves on by itself in the new look (a text reply, a message that was read).
    ctx.rev = Math.max(ctx.rev, Number(revField.value) || 0);
    sending = true;
    say('');
    draw();
    var stopped = null;
    var stale = false;
    for (var n = 0; n < todo.length; n += 1) {
      var r = await sendItem(todo[n], ctx, io);
      if (r.state === 'failed' && !r.keepId) todo[n].sendId = newSendId();
      // A caption that went is spent, also when the batch stops later: it must not ride under the next file. One typed or changed meanwhile stays.
      if (todo[n] === carrier && (r.state === 'sent' || r.state === 'uncertain')) caption.value = captionAfterSend(text, caption.value);
      if (r.state === 'stopped') { stopped = r.message; break; }
      if (r.state === 'stale') { stopped = r.message; stale = true; break; }
    }
    sending = false;
    if (stale || root.bonaChat) await refreshThread();
    var left = queue.filter(function (i) { return i.state !== 'sent' && i.state !== 'uncertain'; });
    if (stopped) say(stopped, true);
    draw();
    if (!left.length) {
      var calm = function () { return mayReload({ items: queue, recording: recording, preview: preview, caption: caption.value, reply: textarea ? textarea.value : '' }); };
      var fin = finishLine(queue, calm());
      if (root.bonaChat) {
        // In place, without a reload: what went stands in the thread now, what was added meanwhile stays here.
        queue = queue.filter(function (i) { return i.state !== 'sent' && i.state !== 'uncertain'; });
        say(fin.bad ? fin.text : '', fin.bad);
        draw();
        return;
      }
      say(fin.text, fin.bad);
      tools.removeAttribute('data-bona-busy');
      var holdLink = function () {
        var back = threadUrl(action);
        if (back && !msg.querySelector('a')) { msg.appendChild(document.createTextNode(' ')); msg.appendChild(el('a', { href: back, text: 'Reload the chat' })); msg.hidden = false; }
      };
      if (!calm()) holdLink();
      setTimeout(function () {
        if (calm()) { location.reload(); return; }
        // Something new was started: keep it, and let the member reload by hand.
        if (!fin.bad) say('Sent.', false);
        holdLink();
        refreshBusy();
      }, fin.delayMs);
    } else if (!stopped) {
      say('Some files were not sent. Remove them or send them again.', true);
    }
  }

  attachBtn.addEventListener('click', function () { fileInput.value = ''; fileInput.click(); });
  fileInput.addEventListener('change', function () { add(fileInput.files, 'file'); fileInput.value = ''; });
  audioInput.addEventListener('change', function () { add(audioInput.files, 'voice'); audioInput.value = ''; });
  sendBtn.addEventListener('click', sendAll);
  // The caption is a field of the reply form: without this, Enter (or Go on a phone) submits the TEXT reply and drops the files.
  caption.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    // Not for the Enter that ends a word of a keyboard's own suggestion box, and only when a tap on Send would send too.
    if (e.isComposing || e.keyCode === 229 || sendBtn.disabled) return;
    sendAll();
  });
  clearBtn.addEventListener('click', function () { queue = []; caption.value = ''; say(''); draw(); });
  if (textarea) {
    textarea.addEventListener('paste', function (e) {
      var files = e.clipboardData && e.clipboardData.files;
      if (files && files.length) { e.preventDefault(); add(files, 'file'); }
    });
  }
  form.addEventListener('dragover', function (e) { if (e.dataTransfer && e.dataTransfer.types && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') >= 0) e.preventDefault(); });
  form.addEventListener('drop', function (e) {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) { e.preventDefault(); add(e.dataTransfer.files, 'file'); }
  });

  /* ---- voice note ---- */

  function releaseMic() {
    if (recording && recording.stream) recording.stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) { /* gone */ } });
  }
  function showRec(parts) {
    while (recRow.firstChild) recRow.removeChild(recRow.firstChild);
    parts.forEach(function (p) { recRow.appendChild(p); });
    recRow.hidden = parts.length === 0;
    draw();
  }
  function cancelRecording() {
    mic.cancel();
    if (recording) {
      recording.cancelled = true;
      clearInterval(recording.timer);
      try { if (recording.rec.state !== 'inactive') recording.rec.stop(); } catch (e) { /* already stopped */ }
      releaseMic();
      recording = null;
    }
    if (preview && preview.url) { try { URL.revokeObjectURL(preview.url); } catch (e) { /* none */ } }
    preview = null;
    showRec([]);
  }
  function micFallback(reason) {
    say(reason || TEXT.mic, true);
    audioInput.click();
  }
  async function startRecording() {
    if (recording || sending) return;
    var token = mic.begin();
    if (!token) return; // another tap is waiting for the microphone prompt
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof root.MediaRecorder === 'undefined') { mic.failed(token); micFallback(); return; }
    var stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { mic.failed(token); micFallback(); return; }
    // A stream that arrives after Cancel or after the page was hidden is stopped at once.
    if (!mic.arrived(token, stream)) return;
    var mime = pickMime(root.MediaRecorder);
    var rec;
    try { rec = mime ? new root.MediaRecorder(stream, { mimeType: mime }) : new root.MediaRecorder(stream); } catch (e) {
      stopStream(stream);
      micFallback();
      return;
    }
    // A new recording replaces the earlier preview: drop its flag and its object URL first, so a failed take leaves "no preview".
    if (preview) {
      if (preview.url) { try { URL.revokeObjectURL(preview.url); } catch (e) { /* none */ } }
      preview = null;
    }
    var chunks = [];
    var started = Date.now();
    var me = { rec: rec, stream: stream, cancelled: false, timer: null };
    recording = me;
    var timeEl = el('span', { 'class': 'tm', text: '0:00' });
    var stopBtn = button('Stop', 'pri');
    var cancelBtn = button('Cancel', '');
    rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onstop = function () {
      var secs = (Date.now() - started) / 1000;
      // This recorder's OWN stream and timer; the shared state only when this recording is still the current one.
      clearInterval(me.timer);
      stopStream(stream);
      if (recording !== me) return;
      recording = null;
      if (me.cancelled) { draw(); return; }
      var type = (rec.mimeType || mime || 'audio/webm').split(';')[0];
      var blob = new Blob(chunks, { type: type });
      if (!blob.size) { showRec([]); say('Nothing was recorded.', true); return; }
      var file = new File([blob], 'voice-note.' + extForMime(type), { type: type });
      var why = checkFile(file, 'voice');
      if (why) { showRec([]); say(why, true); return; }
      var objectUrl = URL.createObjectURL(blob);
      preview = { url: objectUrl };
      var audio = el('audio', { controls: '', src: objectUrl, preload: 'metadata' });
      var go = button('Send voice note', 'pri');
      var discard = button('Discard', '');
      discard.addEventListener('click', cancelRecording);
      go.addEventListener('click', function () {
        queue.push({ file: file, name: file.name, kind: 'voice', sendId: newSendId(), state: 'queued', text: '', pct: 0, caption: '', duration: secs });
        URL.revokeObjectURL(objectUrl);
        preview = null;
        showRec([]);
        sendAll();
      });
      showRec([el('span', { 'class': 'tm', text: clock(secs) }), audio, go, discard]);
    };
    stopBtn.addEventListener('click', function () { try { rec.stop(); } catch (e) { /* stopped */ } });
    cancelBtn.addEventListener('click', cancelRecording);
    me.timer = setInterval(function () {
      var s = (Date.now() - started) / 1000;
      timeEl.textContent = clock(s);
      if (s >= MAX_SECONDS) { try { rec.stop(); } catch (e) { /* stopped */ } }
    }, 250);
    showRec([el('span', { 'class': 'tm', text: 'Recording' }), timeEl, stopBtn, cancelBtn]);
    say('');
    try { rec.start(250); } catch (e) { cancelRecording(); micFallback(); }
  }
  voiceBtn.addEventListener('click', startRecording);
  // The microphone goes back whenever the page goes away or is hidden mid-recording.
  root.addEventListener('pagehide', cancelRecording);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden' && recording) cancelRecording(); });
  draw();
})(typeof window !== 'undefined' ? window : this);
