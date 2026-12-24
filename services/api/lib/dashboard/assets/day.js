/*
 * The new look's shared script (2026-12-24 daybook design §3), on every page under /dashboard/day, beside app.js. The pages work
 * without it; it saves the reload. It builds no page from data: after a change, and once a minute while the page is looked at, it
 * asks the server for the same page and puts its `#live` part (and the menu's counts) in place of the old one.
 *
 *   form[data-day]      posted as JSON with `X-Bona-Dash: 1`; `data-done` is what the toast says, `data-undo` the fields that take
 *                       it back, `data-next` + `data-next-words` a link to the step that follows.
 *   [data-again]        with an id: drawn again together with `#live`.
 *   img[data-photo]     taken out when it does not load, so the quiet tile behind it shows.
 *   details.when        while one is open the page counts as busy (`data-bona-busy`): no redraw, and a tapped alert asks first.
 */
(function () {
  'use strict';
  var EVERY_MS = 60000;
  var TOAST_MS = 7000;
  var words = {};
  try { words = JSON.parse(document.querySelector('meta[name="bona-day-texts"]').content) || {}; } catch (e) { words = {}; }
  var toastEl = document.querySelector('[data-toast]');
  var toastTimer = null;
  /** Posts not answered yet, the line they stand in, and the refusal the toast has to say at the end. */
  var waiting = 0;
  var line = Promise.resolve();
  var trouble = '';
  /** The page shows something older than the server has. */
  var due = false;
  var drawnAt = Date.now();
  var leaving = false;
  window.addEventListener('pagehide', function () { leaving = true; });
  window.addEventListener('pageshow', function () { leaving = false; });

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

  /** Something is open or being typed in the part that would be drawn over. */
  function held() {
    if (leaving || document.querySelector('[data-bona-busy]')) return true;
    var el = document.activeElement;
    return Boolean(el && el.closest && el.closest('#live') && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  }

  /** Reads this page again and draws it. While something is held it only remembers that it is due: see `settle`. */
  async function redraw() {
    due = true;
    if (held()) return;
    var next;
    try {
      var res = await fetch(location.pathname + location.search, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
      // Signed out, or the look was changed back: the browser itself opens what the server answers now.
      if (res.redirected || res.status === 404) { if (!held()) { leaving = true; location.reload(); } return; }
      if (!res.ok) return;
      next = new DOMParser().parseFromString(await res.text(), 'text/html');
    } catch (e) { return; }
    // A panel may have been opened, or a form sent, while the answer was on its way: this answer is then too old to draw.
    if (held() || waiting > 0 || !next.getElementById('live')) return;
    var focus = document.activeElement && document.activeElement.id;
    [document.getElementById('live')].concat(Array.prototype.slice.call(document.querySelectorAll('[data-again][id]'))).forEach(function (el) {
      var made = el && next.getElementById(el.id);
      if (made) el.replaceChildren.apply(el, Array.prototype.slice.call(made.childNodes));
    });
    due = false;
    drawnAt = Date.now();
    if (focus && document.getElementById(focus)) document.getElementById(focus).focus({ preventScroll: true });
    photos();
  }

  /** What had to wait for an open panel or a field is drawn as soon as nothing holds the page any more. */
  function settle() { if (due && waiting === 0 && !held()) redraw(); }
  function look() { if (document.visibilityState === 'visible' && waiting === 0 && (due || Date.now() - drawnAt >= EVERY_MS - 1000)) redraw(); }
  setInterval(look, EVERY_MS);
  document.addEventListener('visibilitychange', look);
  document.addEventListener('focusout', function () { setTimeout(settle, 0); });

  /* ---------------- forms ---------------- */

  /** One post; `''` when it was saved, else the words that say why not. */
  async function post(action, fields) {
    var res = null;
    var code = 'network';
    try {
      res = await fetch(action, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Bona-Dash': '1' }, body: JSON.stringify(fields) });
      if (res.ok) return '';
      if (res.status === 401) { leaving = true; location.assign('/dashboard/login'); return null; }
      code = '';
      code = String((await res.json()).error || '');
    } catch (e) { /* no answer, or an answer without a code */ }
    return (words.errors && Object.prototype.hasOwnProperty.call(words.errors, code) && words.errors[code]) || words.generic || 'Not saved';
  }

  /**
   * Forms go out one after the other, never thrown away: two quick taps are two saves. The page is drawn once, after the last of
   * them, and the toast speaks then; when one of them was refused, it says that and not that another one was saved.
   */
  function send(action, fields, said, refused) {
    waiting += 1;
    line = line.then(async function () {
      var why = leaving ? null : await post(action, fields);
      waiting -= 1;
      if (why === null) return;
      if (why) { trouble = why; if (refused) refused(); } else { due = true; }
      if (waiting > 0) return;
      var says = trouble;
      trouble = '';
      if (due) await redraw();
      if (says) toast(says); else toast(said.done, said.actions);
    });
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
    if (undo) actions.push({ words: words.undo, run: function () { send(action, Object.assign({}, fields, undo), { done: words.undone }); } });
    if (form.dataset.next) actions.push({ words: form.dataset.nextWords, href: form.dataset.next });
    var buttons = Array.prototype.slice.call(form.querySelectorAll('button'));
    buttons.forEach(function (b) { b.disabled = true; });
    // This form's own panel and field hold the page no longer: what was typed here is on its way.
    var panel = form.closest('details[data-bona-busy]');
    if (panel) panel.removeAttribute('data-bona-busy');
    if (document.activeElement && form.contains(document.activeElement)) document.activeElement.blur();
    send(action, fields, { done: form.dataset.done || words.saved, actions: actions }, function () {
      buttons.forEach(function (b) { b.disabled = false; });
      if (panel && panel.open) panel.setAttribute('data-bona-busy', '');
    });
  }, true);

  /* ---------------- small things ---------------- */

  function dropPhoto(img) { if (img && img.matches && img.matches('img[data-photo]')) img.remove(); }
  /** A photo that failed before this script ran, or came with a redraw. */
  function photos() { document.querySelectorAll('img[data-photo]').forEach(function (img) { if (img.complete && img.naturalWidth === 0) dropPhoto(img); }); }
  document.addEventListener('error', function (e) { dropPhoto(e.target); }, true);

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
}());
