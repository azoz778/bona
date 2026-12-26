/*
 * The new look's shared script (2026-12-24 daybook design §3), on every page under /dashboard/day, beside app.js. The pages work
 * without it; it saves the reload. It builds no page from data: after a change, and once a minute while the page is looked at, it
 * asks the server for the same page and puts its `#live` part (and the menu's counts) in place of the old one.
 *
 *   form[data-day]      posted as JSON with `X-Bona-Dash: 1`; `data-done` is what the toast says, `data-undo` the fields that take
 *                       it back, `data-next` + `data-next-words` a link to the step that follows, `data-go` the page that opens
 *                       when it was saved. `{lead_id}` in either address (or any other key) is what the server answered.
 *   [data-again]        with an id: drawn again together with `#live`.
 *   [data-live]         the address that says what this part was drawn from (`data-live-token`): asked every 15 s while the part is on
 *                       the screen, and the page is read again when it changed.
 *   img[data-photo]     taken out when it does not load, so the quiet tile behind it shows.
 *   details.when        while one is open its part of the page is busy (`data-bona-busy`): not drawn again, and a tapped alert asks first.
 *   form[data-keep]      while words stand in it its part of the page is busy too, and leaving the page asks first.
 *   details[id]          a fold to read: open again after its part was drawn.
 *
 * For a page's own script: `window.bonaDay` = `{ post, redraw, toast, wordsFor, noticeOf }`, and the event `bona:drawn` on document after a redraw.
 */
(function () {
  'use strict';
  var EVERY_MS = 60000;
  var PULSE_MS = 15000;
  /** No answer for this long counts as none: a post waits longer than the server's own 45 s for WhatsApp, a read does not. */
  var POST_MS = 70000;
  var READ_MS = 20000;
  var TOAST_MS = 7000;
  var STAY_MS = 12000;
  var words = {};
  try { words = JSON.parse(document.querySelector('meta[name="bona-day-texts"]').content) || {}; } catch (e) { words = {}; }
  var toastEl = document.querySelector('[data-toast]');
  var toastTimer = null;
  /** Posts not answered yet, the line they stand in, and the refusal the toast has to say at the end. */
  var waiting = 0;
  var line = Promise.resolve();
  var queue = [];
  var trouble = '';
  /** What a save that went well has to add (`notice` in the answer): said with the last of the line. */
  var aside = '';
  /** What this page's own saves made of a task: `task_id seen` → its state after the save. The second of two quick changes by one person starts
      from there; somebody else's change in between is still found by the server. */
  var own = {};
  function seenNow(fields) {
    var seen = fields.seen;
    while (Object.prototype.hasOwnProperty.call(own, fields.task_id + ' ' + seen)) seen = own[fields.task_id + ' ' + seen];
    return seen === fields.seen ? fields : Object.assign({}, fields, { seen: seen });
  }
  function learn(fields, body) {
    var now = body && body.task ? String(body.task.updated) : '';
    if (fields.seen && now && Number(now) > Number(fields.seen)) own[fields.task_id + ' ' + fields.seen] = now;
  }
  /** The page shows something older than the server has. */
  var due = false;
  var drawnAt = Date.now();
  var leaving = false;
  // What still stands in the line goes out now: later there is no page to send it.
  window.addEventListener('pagehide', function () {
    leaving = true;
    queue.splice(0).forEach(function (job) { job.sent = true; ask(job.action, seenNow(job.fields)).catch(function () {}); });
  });
  window.addEventListener('pageshow', function () { leaving = false; });
  /** Leaves this page by `go`. The browser may ask first (typed words): who stays has a page that works on. */
  function leave(go) { leaving = true; go(); setTimeout(function () { leaving = false; }, STAY_MS); }

  /* ---------------- the server ---------------- */

  /** One request with a time limit that holds until its body is read: a line that hangs must not hold the next tap. */
  async function timed(url, init, ms, read) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, ms);
    try { return await read(await fetch(url, Object.assign({ credentials: 'same-origin', signal: ctrl.signal }, init))); } finally { clearTimeout(timer); }
  }

  /** One post as JSON: `{ status, ok, body }`; throws when there was no answer. `keepalive`: it is not cut off when the page is left. */
  function ask(action, fields) {
    return timed(action, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Bona-Dash': '1' }, body: JSON.stringify(fields) }, POST_MS, async function (res) {
      var body = null;
      try { body = await res.json(); } catch (e) { /* an answer without a code */ }
      return { status: res.status, ok: res.ok, body: body };
    });
  }

  /** The words for a refusal's code; `network` when there was no answer at all. */
  function wordsFor(code) {
    return (words.errors && Object.prototype.hasOwnProperty.call(words.errors, code) && words.errors[code]) || words.generic || 'Not saved';
  }

  /** The words for an answer's `notice`, '' for a code without words of its own. */
  function noticeOf(body) { var code = String((body && body.notice) || ''); return words.errors && Object.prototype.hasOwnProperty.call(words.errors, code) ? words.errors[code] : ''; }

  /* ---------------- toast ---------------- */

  function hideToast() { if (toastEl) { toastEl.hidden = true; toastEl.textContent = ''; } }

  /** `action`: `{ words, run }` or `{ words, href }`. Built from text only, never from an HTML string. */
  function toast(text, actions) {
    if (!toastEl) return;
    clearTimeout(toastTimer);
    toastEl.textContent = '';
    var span = document.createElement('span');
    span.textContent = text;
    toastEl.appendChild(span);
    (actions || []).forEach(function (a) {
      var el = document.createElement(a.href ? 'a' : 'button');
      el.className = 'btn';
      el.textContent = a.words;
      if (a.href) el.href = a.href;
      else { el.type = 'button'; el.addEventListener('click', function () { hideToast(); a.run(); }); }
      toastEl.appendChild(el);
    });
    toastEl.hidden = false;
    toastTimer = setTimeout(hideToast, TOAST_MS);
  }

  /* ---------------- the page, drawn again by the server ---------------- */

  /** Something is open or being typed in this part, or this part stands in one that is busy (the board, while a card is in the hand). */
  function inUse(part) {
    var el = document.activeElement;
    return Boolean(part.closest('[data-bona-busy]') || part.querySelector('[data-bona-busy]') || (el && part.contains(el) && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)));
  }
  function parts() { return [document.getElementById('live')].concat(Array.prototype.slice.call(document.querySelectorAll('[data-again][id]'))).filter(Boolean); }
  /** Nothing can be drawn now: every part is in use, or the page is being left. */
  function held() { return leaving || parts().every(inUse); }

  /** Words somebody typed here: not what the server wrote into the field, nor what is left in a panel that was closed. */
  function typed() {
    return Array.prototype.some.call(document.querySelectorAll('textarea, input'), function (el) {
      var panel = el.closest('dialog');
      return el.value !== el.defaultValue && el.value.trim() !== '' && (!panel || panel.open);
    });
  }
  var told = false;
  /** This address now shows something else: opened by the browser itself, but never over typed words. Those stay, that is said once, and
      the next reading asks again: after a restart of the server a chat does not open for a moment. */
  function elsewhere() {
    if (leaving || document.querySelector('[data-bona-busy]')) return;
    if (!typed()) { leave(function () { location.reload(); }); return; }
    if (!told) toast(words.kept);
    told = true;
  }

  var readings = 0;
  /** The parts the last reading had to leave: a new one is worth it only when one of them is free. */
  var owed = [];
  /** Reads this page again and draws every part that is not in use; for the others it only remembers that they are due: see `settle`. */
  async function redraw() {
    due = true;
    owed = [];
    if (held()) return;
    var mine = (readings += 1);
    var next;
    try {
      next = await timed(location.pathname + location.search, { headers: { Accept: 'text/html' } }, READ_MS, async function (res) {
        // Signed out, or the look was changed back: the browser itself opens what the server answers now.
        if (res.redirected || res.status === 404) return 'gone';
        return res.ok ? new DOMParser().parseFromString(await res.text(), 'text/html') : null;
      });
    } catch (e) { return; }
    if (next === 'gone') { elsewhere(); return; }
    // A form may have been sent, or a newer reading begun, while this answer was on its way: it is then too old to draw.
    if (!next || leaving || waiting > 0 || mine !== readings || !next.getElementById('live')) return;
    // Another kind of page (a chat that is back in the inbox): its parts do not fit into this one. Only the server's own class counts:
    // a browser extension may have put one on this body.
    if (next.body.className && (' ' + document.body.className + ' ').indexOf(' ' + next.body.className + ' ') < 0) { elsewhere(); return; }
    told = false;
    var focus = document.activeElement && document.activeElement.id;
    var left = [];
    parts().forEach(function (el) {
      if (inUse(el)) { left.push(el.id); return; }
      var made = next.getElementById(el.id);
      if (!made) return;
      // What somebody opened to read (a fold with an id) is open again afterwards.
      var folds = Array.prototype.filter.call(el.querySelectorAll('details[id]'), function (d) { return d.open; }).map(function (d) { return d.id; });
      el.replaceChildren.apply(el, Array.prototype.slice.call(made.childNodes));
      // A part that is now drawn only once (a recording that has come: its player) is left alone from here on.
      if (el.id !== 'live' && !made.hasAttribute('data-again')) el.removeAttribute('data-again');
      folds.forEach(function (id) { var d = document.getElementById(id); if (d) d.open = true; });
    });
    owed = left;
    due = left.length > 0;
    drawnAt = Date.now();
    if (focus && document.getElementById(focus)) document.getElementById(focus).focus({ preventScroll: true });
    photos();
    document.dispatchEvent(new CustomEvent('bona:drawn'));
  }

  /** What had to wait for an open panel or a field is drawn as soon as nothing holds the page any more. */
  function settle() {
    var free = !owed.length || owed.some(function (id) { var el = document.getElementById(id); return el && !inUse(el); });
    if (due && free && waiting === 0 && !held()) redraw();
  }
  function look() { if (document.visibilityState === 'visible' && waiting === 0 && (due || Date.now() - drawnAt >= EVERY_MS - 1000)) redraw(); }
  setInterval(look, EVERY_MS);
  document.addEventListener('visibilitychange', look);
  document.addEventListener('focusout', function () { setTimeout(settle, 0); });

  var asking = false;
  /** What app.js does for the old pages (`data-pulse`), without a reload: a part on the screen that is no longer what the server has. */
  async function pulse() {
    if (asking || leaving || waiting > 0 || document.visibilityState !== 'visible') return;
    asking = true;
    var changed = false;
    try {
      var on = Array.prototype.filter.call(document.querySelectorAll('[data-live]'), function (el) { return el.getClientRects().length > 0; });
      for (var i = 0; i < on.length && !changed; i += 1) {
        var token = await timed(on[i].dataset.live, { headers: { Accept: 'application/json' } }, READ_MS, async function (res) { return res.ok ? (await res.json()).token : null; });
        changed = typeof token === 'string' && token !== on[i].dataset.liveToken;
      }
    } catch (e) { /* offline for a moment: the next one asks again */ }
    asking = false;
    if (changed) redraw();
  }
  setInterval(pulse, PULSE_MS);
  document.addEventListener('visibilitychange', pulse);

  /* ---------------- forms ---------------- */

  /** An address of ours from the page, with what the server answered (`{lead_id}`, `{left}`) in its place. */
  function filled(href, body) { return href.replace(/\{([a-z_]+)\}/g, function (all, key) { return encodeURIComponent(String(body && Object.prototype.hasOwnProperty.call(body, key) && body[key] !== null ? body[key] : '')); }); }

  /**
   * Forms go out one after the other, never thrown away: two quick taps are two saves. The page is drawn once, after the last of
   * them, and the toast speaks then; when one of them was refused, it says that and not that another one was saved.
   */
  function send(action, fields, said, refused) {
    var job = { action: action, fields: fields, sent: false, keeps: Boolean(said.keeps) };
    queue.push(job);
    waiting += 1;
    line = line.then(async function () {
      queue = queue.filter(function (j) { return j !== job; });
      var why = '';
      var out = null;
      if (!job.sent) {
        var now = seenNow(fields);
        try { out = await ask(action, now); } catch (e) { why = wordsFor('network'); }
        if (out && out.ok) learn(now, out.body);
        if (out && !out.ok && out.status !== 401) why = wordsFor(String((out.body && out.body.error) || ''));
      }
      waiting -= 1;
      if (job.sent) { due = true; return; }
      // Signed out while words stand in a box that keeps them, or were just sent from it: they stay, to be copied. Else the login opens.
      if (out && out.status === 401 && (said.keeps || queue.some(function (j) { return j.keeps; }) || document.querySelector('form[data-keep][data-bona-busy]'))) { trouble = aside = ''; if (refused) refused(); toast(words.signedOut, [{ words: words.signIn, href: '/dashboard/login' }]); return; }
      if (out && out.status === 401) { leave(function () { location.assign('/dashboard/login'); }); return; }
      var stale = Boolean(out && out.body && out.body.stale === true);
      if (why && refused) refused(stale);
      if (!why && said.keeps) said.keeps();
      if (why) trouble = why;
      if (!why && !said.back) aside = noticeOf(out.body) || aside;
      // Without an answer it may have been saved, and `stale` says that this page is older than the server: it shows what is true.
      if (!why || !out || stale) due = true;
      if (waiting > 0) return;
      var says = trouble;
      var more = aside ? '. ' + aside : '';
      trouble = aside = '';
      if (!says && said.go) { leave(function () { location.assign(filled(said.go, out.body)); }); return; }
      if (due) await redraw();
      if (says) toast(says); else toast(said.done + more, (said.actions || []).map(function (a) { return a.href ? { words: a.words, href: filled(a.href, out.body) } : { words: a.words, run: function () { a.run(out.body); } }; }));
    }).catch(function () { /* one broken step never holds the line */ });
  }

  // On window and on the way down, so before app.js on the document: to app.js a submit means that the page is being left, and a
  // tapped alert would then no longer open its chat. A page's own script that must see these forms listens on window too.
  window.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form || !form.matches || !form.matches('form[data-day]') || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    var action = form.getAttribute('action');
    var fields = {};
    new FormData(form).forEach(function (v, k) { if (k !== '_dash' && typeof v === 'string') fields[k] = v; });
    if (e.submitter && e.submitter.name) fields[e.submitter.name] = e.submitter.value;
    var actions = [];
    var undo = null;
    try { undo = form.dataset.undo ? JSON.parse(form.dataset.undo) : null; } catch (err) { undo = null; }
    // `seen` is what the server answered to this very save: Undo never writes over what somebody else did since.
    if (undo) actions.push({ words: words.undo, run: function (body) { send(action, Object.assign({}, fields, undo, fields.seen && body && body.task ? { seen: String(body.task.updated) } : {}), { done: words.undone, back: true }); } });
    if (form.dataset.next) actions.push({ words: form.dataset.nextWords, href: form.dataset.next });
    var buttons = Array.prototype.slice.call(form.querySelectorAll('button'));
    buttons.forEach(function (b) { b.disabled = true; });
    // This form's own panel and field hold the page no longer: what was typed here is on its way.
    var panel = form.closest('[data-bona-busy]');
    if (panel) panel.removeAttribute('data-bona-busy');
    if (document.activeElement && form.contains(document.activeElement)) document.activeElement.blur();
    /** The box of a form that always stands open: what was saved leaves it, what was typed meanwhile stays and can be saved too. */
    function saved() {
      var left = false;
      form.querySelectorAll('textarea, input').forEach(function (el) {
        if (el.name && el.value === fields[el.name]) el.value = el.defaultValue;
        if (el.value !== el.defaultValue && el.value.trim()) left = true;
      });
      buttons.forEach(function (b) { b.disabled = false; });
      if (!left) form.removeAttribute('data-bona-busy');
    }
    send(action, fields, { done: form.dataset.done || words.saved, actions: actions, go: form.dataset.go, keeps: form.matches('form[data-keep]') ? saved : null }, function (stale) {
      buttons.forEach(function (b) { b.disabled = false; });
      // Older than the server: the open panel is drawn again too, with what is true now.
      if (panel && !stale && (panel === form || panel.open)) panel.setAttribute('data-bona-busy', '');
    });
  }, true);

  /* ---------------- small things ---------------- */

  function dropPhoto(img) { if (img && img.matches && img.matches('img[data-photo]')) img.remove(); }
  /** A photo that failed before this script ran, or came with a redraw. */
  function photos() { document.querySelectorAll('img[data-photo]').forEach(function (img) { if (img.complete && img.naturalWidth === 0) dropPhoto(img); }); }
  document.addEventListener('error', function (e) { dropPhoto(e.target); }, true);

  // A form that always stands open: words typed into it hold its part of the page as an open panel does.
  document.addEventListener('input', function (e) {
    var form = e.target && e.target.closest ? e.target.closest('form[data-keep]') : null;
    if (!form) return;
    if (String(e.target.value || '').trim()) { form.setAttribute('data-bona-busy', ''); return; }
    form.removeAttribute('data-bona-busy');
    settle();
  });

  // It asks on our own way out too: the words would be gone all the same.
  window.addEventListener('beforeunload', function (e) { if (document.querySelector('form[data-keep][data-bona-busy]')) { e.preventDefault(); e.returnValue = ''; } });

  // `toggle` does not bubble; it is caught on its way down.
  document.addEventListener('toggle', function (e) {
    var d = e.target;
    if (!d.matches || !d.matches('details.when')) return;
    if (d.open) { d.setAttribute('data-bona-busy', ''); return; }
    d.removeAttribute('data-bona-busy');
    settle();
  }, true);

  var sheet = document.querySelector('.sheet-d');
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !sheet || !sheet.open) return;
    sheet.open = false;
    sheet.querySelector('summary').focus();
  });

  window.bonaDay = { post: ask, redraw: redraw, toast: toast, wordsFor: wordsFor, noticeOf: noticeOf };
}());
