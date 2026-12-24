/*
 * One chat in the new look (2026-12-24 daybook design), beside day.js. Without it the reply is the old page's plain form.
 *
 *   The reply      one post per tap, to the same route as the old page. The box is locked while it is on its way and is never sent again
 *                  by itself. Only an answer with a known code proves that nothing went; a dead line, a proxy's own page or a code of
 *                  500 proves nothing: the words then stay under the SAME send id, so a second tap cannot send them twice. The id is
 *                  given up only on a word of the sender itself (`SENDER`), which looks for the id first; a gate before it knows nothing.
 *   What was read  `seen_rev` says which messages the writer has seen; the server refuses a reply written over a newer one. It moves on
 *                  only when the end of the thread is on the screen: at once with an empty box, after two seconds over typed words,
 *                  and right after an answer to a send, which shows the thread again.
 *   The thread     opens at its end and stays there; a person who reads further up keeps the place and gets a button.
 *
 * For the files and homes tools: `window.bonaChat.fresh()` shows the thread as it is now and gives the revision on the screen;
 * `look()` says that nothing lies over the thread any more.
 */
(function () {
  'use strict';
  var live = document.getElementById('live');
  var day = window.bonaDay;
  if (!live || !day) return;
  var NEAR = 48;
  var READ_MS = 2000;
  var form = document.querySelector('form[data-chat-reply]');
  var say = document.querySelector('[data-chat-say]');
  var down = document.querySelector('[data-chat-down]');
  var box = form && form.querySelector('textarea');
  var button = form && form.querySelector('button[type=submit]');
  var label = form && form.querySelector('[data-send-words]');
  var field = function (name) { return form.querySelector('input[name=' + name + ']'); };
  var words = {};
  try { words = form ? JSON.parse(form.dataset.words) : {}; } catch (e) { words = {}; }
  var sendWords = label ? label.textContent : '';
  var sending = false;
  /** Refusals of the sender itself (routes.mjs, `REPLY_REFUSALS`): nothing went under this id. A code that is not here keeps the id. */
  var SENDER = ['stale', 'lid_only', 'bad_text', 'bad_send_id', 'sending_disabled', 'replies_off', 'reply_rate_limited', 'send_failed'];
  /** The words that went out under the present send id without a clear answer, or null. */
  var lost = null;
  var reading = null;

  /* ---------------- the thread ---------------- */

  var end = true;
  function nearEnd() { return live.scrollHeight - live.scrollTop - live.clientHeight < NEAR; }
  function toEnd() { live.scrollTop = live.scrollHeight; end = true; if (down) down.hidden = true; }
  function stay() { if (end) toEnd(); }
  /** The revision the thread on the page was drawn at. */
  function token() { var el = live.querySelector('[data-live-token]'); return el && /^\d+$/.test(el.dataset.liveToken) ? el.dataset.liveToken : null; }
  /** Not under the client's sheet or the homes window: what is sent from there was not written with the new message in view. */
  function onScreen() { return document.visibilityState === 'visible' && end && !document.querySelector('.pkr-back') && !(location.hash === '#side' && window.matchMedia('(max-width: 1240px)').matches); }

  /** The newest message is looked at: the next reply is written with it in view. `now`: a send was just answered. */
  function look(now) {
    clearTimeout(reading);
    if (!form) return;
    var t = token();
    if (t === null || field('seen_rev').value === t || !onScreen()) return;
    // Chosen files and a finished voice note wait for a tap on Send as typed words do.
    if (now || !(box.value.trim() || form.querySelector('[data-bona-busy]'))) { field('seen_rev').value = t; return; }
    reading = setTimeout(function () { if (onScreen() && token() === t) field('seen_rev').value = t; }, READ_MS);
  }

  var drawnAt = token();
  document.addEventListener('bona:drawn', function () {
    var t = token();
    if (end) toEnd(); else if (t !== drawnAt && down) down.hidden = false;
    drawnAt = t;
    look(false);
  });
  live.addEventListener('scroll', function () { end = nearEnd(); if (end) { if (down) down.hidden = true; look(false); } });
  live.addEventListener('load', stay, true); // a photo in the thread takes its height late
  if (down) down.addEventListener('click', function () { toEnd(); look(false); });
  document.addEventListener('visibilitychange', function () { look(false); });
  if (window.ResizeObserver) new window.ResizeObserver(stay).observe(live);
  toEnd();

  // A voice note or a video that plays is not drawn over (`data-bona-busy`, day.js).
  document.addEventListener('play', function (e) { e.target.setAttribute('data-bona-busy', ''); }, true);
  ['pause', 'ended'].forEach(function (k) { document.addEventListener(k, function (e) { e.target.removeAttribute('data-bona-busy'); }, true); });

  /** After an answer to a send: the thread as the server has it now, at its end, and that is what the next reply has seen. */
  async function fresh() {
    Array.prototype.forEach.call(live.querySelectorAll('audio, video'), function (m) { m.pause(); m.removeAttribute('data-bona-busy'); });
    await day.redraw();
    toEnd();
    look(true);
    return form ? Number(field('seen_rev').value) : null;
  }
  window.bonaChat = { fresh: fresh, look: function () { look(false); }, inWords: inWords };

  /* ---------------- the files and homes tools, in the page's language ---------------- */

  // Those two scripts also serve the old page and speak English. For Arabic the page brings a list (`data-tool-words`, tool-words.mjs):
  // whole sentences, then sentences with a name or a number in them. What has `dir=auto` is a file's or a home's own name.
  var toolWords = { exact: {}, like: [] };
  try { if (form && form.dataset.toolWords) toolWords = JSON.parse(form.dataset.toolWords); } catch (e) { /* English */ }
  function inWords(text) {
    var known = function (s) { return Object.prototype.hasOwnProperty.call(toolWords.exact, s) ? toolWords.exact[s] : null; };
    var s = String(text).trim();
    if (known(s) !== null) return known(s);
    var parts = (s.match(/[^.]+\.?/g) || []).map(function (p) { return known(p.trim()); });
    if (parts.length > 1 && parts.indexOf(null) < 0) return parts.join(' ');
    var like = toolWords.like.filter(function (l) { return new RegExp(l[0]).test(s); })[0];
    return like ? like[1].reduce(function (out, swap) { return out.replace(new RegExp(swap[0], 'g'), swap[1]); }, s) : text;
  }
  function turn(node) {
    if (node.nodeType === 3) {
      if (!node.parentElement || node.parentElement.closest('[dir=auto]')) return;
      var said = inWords(node.nodeValue);
      if (said !== node.nodeValue) node.nodeValue = said;
      return;
    }
    if (node.nodeType !== 1) return;
    ['aria-label', 'placeholder', 'title'].forEach(function (k) {
      var had = node.getAttribute(k);
      if (had !== null && inWords(had) !== had) node.setAttribute(k, inWords(had));
    });
    Array.prototype.forEach.call(node.childNodes, turn);
  }
  if (form && form.dataset.toolWords) {
    new MutationObserver(function (list) {
      list.forEach(function (m) {
        (m.type === 'childList' ? Array.prototype.slice.call(m.addedNodes) : [m.target]).forEach(function (n) {
          var el = n.nodeType === 1 ? n : n.parentElement;
          if (el && el.closest('.tools, .pkr-back')) turn(n);
        });
      });
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-label', 'placeholder', 'title'] });
  }

  /* ---------------- the reply ---------------- */

  function newId() {
    lost = null;
    field('send_id').value = Array.prototype.map.call(window.crypto.getRandomValues(new Uint8Array(12)), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  function lock(on) { sending = on; box.readOnly = on; button.disabled = on; if (label) label.textContent = on ? words.sending : sendWords; }
  function tell(text, link) {
    if (!say) return;
    say.textContent = text;
    if (link) {
      var a = document.createElement('a');
      a.href = link[0];
      a.textContent = link[1];
      say.appendChild(document.createTextNode('. '));
      say.appendChild(a);
    }
    say.hidden = !text;
  }

  async function send() {
    var text = box.value.trim();
    if (sending || !text) return;
    if (lost !== null && lost !== text) newId();
    lock(true);
    tell('');
    var out = null;
    try {
      out = await day.post(form.getAttribute('action'), { text: text, send_id: field('send_id').value, seen_rev: field('seen_rev').value, seen_ts: field('seen_ts').value });
    } catch (e) { out = null; }
    lock(false);
    if (out && out.status === 401) { tell(words.signedOut, ['/dashboard/login', words.signIn]); return; }
    var code = out && out.body && typeof out.body.error === 'string' ? out.body.error : '';
    var went = Boolean(out && out.status === 200 && out.body && out.body.ok === true);
    var unsure = Boolean(out && out.status === 202 && code);
    if (went || unsure) box.value = '';
    var known = Boolean(code && (out.status === 503 || (out.status >= 400 && out.status < 500)));
    if (went || unsure || (known && SENDER.indexOf(code) >= 0)) newId();
    else if (!known) lost = text;
    if (!went) tell(known || unsure ? day.wordsFor(code) : words.lost);
    await fresh();
  }

  if (form) {
    // On window and on the way down, as day.js does: to app.js a submit means that the page is being left.
    window.addEventListener('submit', function (e) {
      if (e.target !== form) return;
      e.preventDefault();
      e.stopPropagation();
      send();
    }, true);
    box.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.isComposing) return;
      e.preventDefault();
      send();
    });
    // A message on its way goes out even when the page is left (`keepalive`); half-typed words would be gone.
    window.addEventListener('beforeunload', function (e) { if (!sending && box.value.trim()) { e.preventDefault(); e.returnValue = ''; } });
  }

  /* ---------------- the client's sheet, the address, the keyboard of a phone ---------------- */

  var opened = false;
  function closeSide() { opened = false; history.back(); }
  window.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href^="#"]') : null;
    if (!a) return;
    e.stopPropagation(); // app.js takes every link for leaving the page
    if (a.getAttribute('href') === '#side') opened = true;
    else if (opened) { e.preventDefault(); closeSide(); }
    // It was open before this script was there: no step stays behind that the phone's Back would open again.
    else if (location.hash === '#side') { e.preventDefault(); location.replace(a.getAttribute('href')); }
  }, true);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && opened && location.hash === '#side') closeSide(); });
  window.addEventListener('hashchange', function () { if (location.hash !== '#side') { opened = false; look(false); } });

  // `?ok=` and `?error=` were said once; a reload does not say them again.
  var asked = new URLSearchParams(location.search);
  if (asked.has('ok') || asked.has('error')) {
    asked.delete('ok');
    asked.delete('error');
    history.replaceState(null, '', location.pathname + (asked.toString() ? '?' + asked : '') + location.hash);
  }

  // An open keyboard covers the page without making it smaller: the chat takes the height that is really left. Not while zoomed in.
  var seen = window.visualViewport;
  if (seen) {
    var fit = function () {
      if (seen.scale > 1.01) return;
      document.documentElement.style.setProperty('--vvh', Math.round(seen.height) + 'px');
      window.scrollTo(0, 0);
      stay();
    };
    seen.addEventListener('resize', fit);
    fit();
  }
}());
