/*
 * The Viewings page's own script (day/pages/viewings.mjs), beside day.js. The page works without it: every step is a link or a form.
 *   a[data-here]     another week or viewing, in place; `a[data-pick]` another day of the phone's week, without asking the server.
 *   a[data-new]      the panel for a new one in the dialog `#maker`, with a search while somebody types; an empty hour of the week opens it too.
 *   [data-clash]     says at once when the chosen hour is taken (`data-taken` on #cal).
 *   .ev[data-move]   moved by drag, with a mouse or a pen: that viewing's own "Change time" form is filled and sent, so day.js says what
 *                    came of it and offers Undo.
 * Every time is Riyadh's, in the server's own words ("2026-12-24T16:30"). The script counts with those words and never asks the device for
 * its clock or its zone.
 */
(function () {
  'use strict';
  var HOUR = 60;
  /** What an empty hour and a drag snap to, in minutes. */
  var STEP = 30;
  var HOUR_MS = 3600000;
  var DRAG_PX = 6;
  var PAUSE_MS = 300;
  var READ_MS = 20000;
  /** How long day.js may need for another reading of the page before the browser itself loads the address. */
  var LOST_MS = 1500;
  var day = window.bonaDay;
  var maker = document.getElementById('maker');
  if (!day || !document.getElementById('cal')) return;

  function el(id) { return document.getElementById(id); }
  function each(list, fn) { Array.prototype.slice.call(list).forEach(fn); }
  function wide() { return window.matchMedia('(min-width: 761px)').matches; }
  /** "2026-12-24T16:30" as a number to compare and to count with. */
  function ms(at) { return Date.parse(at + 'Z'); }
  function plusDays(iso, n) { return new Date(ms(iso + 'T00:00') + n * 24 * HOUR_MS).toISOString().slice(0, 10); }
  function hhmm(m) { return ('0' + Math.floor(m / HOUR)).slice(-2) + ':' + ('0' + (m % HOUR)).slice(-2); }

  /* ---------------- the address ---------------- */

  /** This page's address with other parameters; '' takes one out. */
  function withParams(over) {
    var sp = new URLSearchParams(location.search);
    Object.keys(over).forEach(function (k) { if (over[k]) sp.set(k, over[k]); else sp.delete(k); });
    var q = sp.toString();
    return location.pathname + (q ? '?' + q : '');
  }
  /** Writes the address, and the frame's language links, which repeat it. */
  function keep(href, push) {
    if (push) history.pushState(null, '', href); else history.replaceState(null, '', href);
    each(document.querySelectorAll('a[hreflang]'), function (a) {
      var sp = new URLSearchParams(location.search);
      sp.set('lang', a.getAttribute('hreflang'));
      a.setAttribute('href', '?' + sp);
    });
  }

  /** On the way to another address: `{ keys, was }`, whether by keyboard and which viewing was open. */
  var going = null;
  function shown() { return el('cal') !== null && el('cal').dataset.here === location.search; }
  /** Reads the page at the address that stands there now. day.js draws it; when it cannot, the browser loads it. */
  function go(keys) {
    var trip = going = { keys: keys, was: el('one') ? el('one').dataset.task : '' };
    Promise.resolve(day.redraw()).then(function () {
      if (going === trip) setTimeout(function () { if (going === trip) location.reload(); }, LOST_MS);
    });
  }
  document.addEventListener('bona:drawn', function () {
    // A day was picked while this answer was on its way: it is the page of the old address.
    if (!going && !shown()) go(false);
    if (!going || !shown()) return;
    var trip = going;
    going = null;
    var card = wide() ? el('one') : document.querySelector('.vc.on') || el('one');
    if (card) card.scrollIntoView({ block: wide() ? 'nearest' : 'center' });
    var to = card ? card.querySelector('#one-h') || card.querySelector('.open-d') : trip.was && el('ev-' + trip.was);
    if (to && trip.keys) to.focus({ preventScroll: true });
  });
  window.addEventListener('popstate', function () { if (!shown()) go(false); });

  /** The phone's list of another day of the same week: all seven are here already. */
  function pick(iso) {
    each(document.querySelectorAll('.dl'), function (d) { d.classList.toggle('cur', d.dataset.day === iso); });
    each(document.querySelectorAll('a[data-pick]'), function (a) {
      if (a.dataset.pick === iso) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
    });
    each(document.querySelectorAll('.tr'), function (l) { if (l.dataset.on) l.classList.toggle('here', l.dataset.on === iso); });
    keep(withParams({ day: iso, v: '', 'new': '' }), false);
    each(document.querySelectorAll('a[data-step]'), function (a) {
      var sp = new URL(a.getAttribute('href'), location.href).searchParams;
      sp.set('day', plusDays(iso, Number(a.dataset.step)));
      a.setAttribute('href', location.pathname + '?' + sp);
    });
    el('to-today').hidden = iso === el('to-today').dataset.today;
    el('cal').dataset.here = location.search;
  }

  /* ---------------- the panel for a new one ---------------- */

  var asks = 0;
  /** The server's panel at this address; undefined when a newer question was asked meanwhile. Throws when there is none. */
  async function read(href) {
    var mine = (asks += 1);
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, READ_MS);
    try {
      var res = await fetch(href, { credentials: 'same-origin', headers: { Accept: 'text/html' }, signal: ctrl.signal });
      if (!res.ok || res.redirected) throw new Error('no page');
      var html = await res.text();
      if (mine !== asks) return undefined;
      var made = new DOMParser().parseFromString(html, 'text/html').getElementById('new');
      if (!made) throw new Error('no panel');
      return made;
    } finally { clearTimeout(timer); }
  }
  /** The note typed so far, while another client is chosen. */
  var noted = '';
  function fill(made) {
    maker.replaceChildren.apply(maker, Array.prototype.slice.call(made.childNodes));
    if (noted && maker.querySelector('textarea')) { maker.querySelector('textarea').value = noted; noted = ''; }
    maker.setAttribute('data-bona-busy', '');
    if (!maker.open) maker.showModal();
    // On a touch screen a focused field brings the keyboard up over the clients: the title takes the focus there.
    var field = window.matchMedia('(hover: hover)').matches && maker.querySelector('#new-q');
    (field || maker.querySelector('#new-h')).focus();
    var form = maker.querySelector('form[data-make]');
    if (form) clash(form);
  }
  /** Without an answer the link is what it is without this script: a page of its own. */
  function show(href) {
    read(href).then(function (made) { if (made) fill(made); }, function () { location.assign(href); });
  }
  function hide() { asks += 1; noted = ''; maker.removeAttribute('data-bona-busy'); if (maker.open) maker.close(); }

  var typing = null;
  function find(form) {
    clearTimeout(typing);
    var sp = new URLSearchParams();
    new FormData(form).forEach(function (v, k) { if (v) sp.set(k, v); });
    read(location.pathname + '?' + sp).then(function (made) {
      var list = made && maker.querySelector('#new-found');
      if (list) list.replaceChildren.apply(list, Array.prototype.slice.call(made.querySelector('#new-found').childNodes));
    }, function () { day.toast(day.wordsFor('network')); });
  }

  /** What was chosen in the panel goes along when the client changes. */
  function carried(href) {
    var form = maker && maker.querySelector('form[data-make]');
    if (!form) return href;
    var to = new URL(href, location.href);
    var at = form.querySelector('input[name=due_at]').value;
    if (at) to.searchParams.set('at', at);
    noted = form.querySelector('textarea').value;
    to.searchParams.set('new', isFollowUp(form) ? 'followup' : 'viewing');
    return to.pathname + to.search;
  }

  /** Saves the new one. A refusal stands in the panel, beside the words that were typed. */
  async function make(form) {
    var buttons = form.querySelectorAll('button');
    if (buttons[0].disabled) return;
    each(buttons, function (b) { b.disabled = true; });
    var action = form.getAttribute('action');
    var fields = {};
    new FormData(form).forEach(function (v, k) { if (k !== '_dash') fields[k] = v; });
    var out = null;
    try { out = await day.post(action, fields); } catch (e) { /* no answer */ }
    if (out && out.ok && out.body && out.body.task) { saved(form.dataset, action, fields.due_at.slice(0, 10), out.body); return; }
    each(buttons, function (b) { b.disabled = false; });
    var no = form.querySelector('[data-no]');
    no.textContent = out && out.status === 401 ? form.dataset.signIn : day.wordsFor(out ? String((out.body && out.body.error) || '') : 'network');
    no.hidden = false;
    // It may have been saved: the calendar behind the panel shows it.
    if (!out) day.redraw();
  }
  function saved(says, action, iso, body) {
    var id = body.task.task_id;
    var more = day.noticeOf(body);
    hide();
    // A panel left open behind this one would hold the page, and the new one could not be shown.
    each(document.querySelectorAll('details.when[open]'), function (d) { d.open = false; d.removeAttribute('data-bona-busy'); });
    keep(withParams({ day: iso, v: id, 'new': '' }), true);
    go(false);
    day.toast(says.done + (more ? '. ' + more : ''), [
      { words: says.undoWords, run: function () { undo(says, action, body.task); } },
      { words: says.chatWords, href: says.chat },
    ]);
  }
  async function undo(says, action, task) {
    var out = null;
    try { out = await day.post(action, { task_id: task.task_id, status: 'cancelled', seen: String(task.updated) }); } catch (e) { /* no answer */ }
    if (out && out.ok && location.search.indexOf(task.task_id) >= 0) keep(withParams({ v: '' }), false);
    go(false);
    day.toast(out && out.ok ? says.undone : day.wordsFor(out ? String((out.body && out.body.error) || '') : 'network'));
  }

  /* ---------------- a taken hour ---------------- */

  function isFollowUp(form) { var f = form.querySelector('input[value=followup]'); return Boolean(f && f.checked); }
  /** Two viewings within one hour of each other need one person twice. The server says it again when it is saved. */
  function clash(form) {
    var line = form.querySelector('[data-clash]');
    var field = form.querySelector('input[name=due_at]');
    var cal = el('cal');
    if (!line || !field || !cal.dataset.taken) return;
    var own = form.querySelector('input[name=task_id]');
    var who = isFollowUp(form) ? [] : JSON.parse(cal.dataset.taken).filter(function (x) { return (!own || x[2] !== own.value) && Math.abs(ms(x[0]) - ms(field.value)) < HOUR_MS; });
    line.textContent = cal.dataset.takenWords.replace('{who}', function () { return who.map(function (x) { return x[1] + ' ' + x[0].slice(11); }).join(', '); });
    line.hidden = who.length === 0;
  }
  document.addEventListener('input', function (e) {
    var form = e.target.closest('form');
    if (e.target.id === 'new-q') { clearTimeout(typing); typing = setTimeout(function () { find(form); }, PAUSE_MS); return; }
    if (form && form.querySelector('input[name=due_at]')) clash(form);
  });

  /* ---------------- clicks ---------------- */

  /** Day and hour under a point of the week, to the half hour; '' outside it and for an hour that is over. `up`: how far above the point it begins. */
  function hourAt(x, y, up) {
    var week = el('week');
    var col = Array.prototype.slice.call(document.querySelectorAll('.wd')).find(function (c) { var r = c.getBoundingClientRect(); return x >= r.left && x < r.right && y >= r.top && y < r.bottom; });
    if (!week || !col) return '';
    var box = col.getBoundingClientRect();
    var from = week.dataset.from * HOUR;
    var to = week.dataset.to * HOUR;
    var m = from + (y - up - box.top) / box.height * (to - from);
    m = Math.min(to - STEP, Math.max(from, (up ? Math.round(m / STEP) : Math.floor(m / STEP)) * STEP));
    var at = col.dataset.col + 'T' + hhmm(m);
    return at < week.dataset.now ? '' : at;
  }

  /** Set while the click that ends a drag is still to come. */
  var dropped = false;
  // On window and on the way down: to app.js a click on a link that nobody stopped means that the page is being left.
  window.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (dropped && t.closest('#week')) { e.preventDefault(); e.stopPropagation(); return; }
    if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    var note = maker && maker.querySelector('textarea');
    // Beside the panel: closed, but not over words somebody typed.
    if (maker && t === maker) { if (!note || !note.value) hide(); return; }
    if (maker && maker.open && t.closest('a[data-close]')) { e.preventDefault(); hide(); return; }
    var a = t.closest('a[data-new]');
    if (a && maker && maker.showModal) { e.preventDefault(); show(maker.contains(a) ? carried(a.getAttribute('href')) : a.getAttribute('href')); return; }
    if (t.classList.contains('wd') && t.closest('[data-make]') && maker.showModal) {
      var at = hourAt(e.clientX, e.clientY, 0);
      if (at) show(withParams({ day: at.slice(0, 10), v: '', 'new': 'viewing', at: at }));
      return;
    }
    // Something is open here (a time being picked): the link is the browser's own, which asks or leaves as it always does.
    a = document.querySelector('[data-bona-busy]') ? null : t.closest('a[data-here], a[data-pick]');
    if (!a) return;
    e.preventDefault();
    e.stopPropagation();
    if (a.dataset.pick) { pick(a.dataset.pick); return; }
    keep(a.getAttribute('href'), true);
    go(e.detail === 0);
  }, true);

  window.addEventListener('submit', function (e) {
    var form = e.target;
    if (!maker || !maker.contains(form)) return;
    e.preventDefault();
    e.stopPropagation();
    if (form.matches('[data-make]')) make(form); else find(form);
  }, true);

  /* ---------------- drag ---------------- */

  var drag = null;
  /** The hand is empty again; gives back what was in it. */
  function letGo() {
    var d = drag;
    drag = null;
    if (!d || !d.slot) return null;
    d.slot.remove();
    d.ev.classList.remove('lifted');
    document.body.classList.remove('dragging');
    var week = el('week');
    if (week) { week.removeAttribute('data-bona-busy'); week.dispatchEvent(new Event('focusout', { bubbles: true })); }
    dropped = true;
    setTimeout(function () { dropped = false; }, 50);
    return d;
  }
  function lift(e) {
    drag.slot = document.createElement('div');
    drag.slot.className = 'slot';
    drag.ev.classList.add('lifted');
    document.body.classList.add('dragging');
    // Nothing is drawn again while a viewing is in the hand.
    el('week').setAttribute('data-bona-busy', '');
    try { drag.ev.setPointerCapture(e.pointerId); } catch (err) { /* the pointer is gone already: pointerup ends it */ }
  }
  /** Puts an element of the week at this day and hour. */
  function place(node, at) {
    var col = Array.prototype.slice.call(document.querySelectorAll('.wd')).find(function (c) { return c.dataset.col === at.slice(0, 10); });
    node.setAttribute('style', '--m:' + ((ms(at) - ms(at.slice(0, 10) + 'T00:00')) / 60000 - el('week').dataset.from * HOUR) + ';--len:' + HOUR + ';--at:0;--of:1');
    if (col) col.appendChild(node);
  }
  /** The viewing's own form for its time, filled and sent. Until the answer it stands in its new place; refused, it goes back. */
  function move(ev, at) {
    var card = el('a-' + ev.dataset.task);
    var field = card && card.querySelector('input[name=due_at]');
    if (!field || field.value === at) return;
    var was = { style: ev.getAttribute('style'), col: ev.parentNode };
    var form = field.closest('form');
    var button = form.querySelector('button');
    field.value = at;
    form.requestSubmit();
    field.value = field.defaultValue;
    place(ev, at);
    // day.js disables the buttons of a form it sends, and enables them again only when it was refused.
    new MutationObserver(function (seen, me) {
      if (button.disabled) return;
      me.disconnect();
      if (!was.col.isConnected) return;
      ev.setAttribute('style', was.style);
      was.col.appendChild(ev);
    }).observe(button, { attributes: true, attributeFilter: ['disabled'] });
  }

  document.addEventListener('pointerdown', function (e) {
    var ev = !drag && !e.button && e.pointerType !== 'touch' && e.target.closest('.ev[data-move]');
    if (ev) drag = { ev: ev, x: e.clientX, y: e.clientY, up: e.clientY - ev.getBoundingClientRect().top, slot: null, at: '' };
  });
  document.addEventListener('pointermove', function (e) {
    if (!drag) return;
    // Let go where nobody saw it (another window, a locked screen), or drawn anew under the hand.
    if (!e.buttons || !drag.ev.isConnected) { letGo(); return; }
    if (!drag.slot) { if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) < DRAG_PX) return; lift(e); }
    drag.at = hourAt(e.clientX, e.clientY, drag.up);
    drag.slot.remove();
    if (!drag.at) return;
    drag.slot.textContent = drag.at.slice(11);
    place(drag.slot, drag.at);
  });
  document.addEventListener('pointerup', function () { var d = letGo(); if (d && d.at) move(d.ev, d.at); });
  document.addEventListener('pointercancel', letGo);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && drag) letGo(); });
  // The browser's own drag of a link would take the pointer away.
  document.addEventListener('dragstart', function (e) { if (e.target.closest && e.target.closest('#week')) e.preventDefault(); });

  /* ---------------- the page as it was opened ---------------- */

  var drawn = el('new');
  if (maker) {
    maker.addEventListener('close', hide);
    maker.addEventListener('cancel', hide);
  }
  if (drawn && maker && maker.showModal) {
    drawn.remove();
    fill(drawn);
    keep(withParams({ 'new': '', lead: '', at: '', q: '' }), false);
    el('cal').dataset.here = location.search;
  }
  if (!wide() && !location.hash && document.querySelector('.vc.on')) document.querySelector('.vc.on').scrollIntoView({ block: 'center' });
}());
