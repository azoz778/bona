/*
 * The Pipeline's own script (day/pages/pipeline.mjs), beside day.js. The page works without it: "Move" is a link that opens the
 * page with the panel, and the phone's switch is eight links. The script
 *   - opens that panel (`#mover`, filled from the pattern `#mover-t`) on the card, without a visit to the server;
 *   - moves a card by drag, with a mouse or a pen; on a touch screen the button does the same job;
 *   - changes the stage of the phone's view in place.
 * It posts nothing itself: every move is the panel's own form, pressed by a person or after a drop, and day.js sends it, says what
 * came of it and offers Undo. "Won" always asks for the value first.
 */
(function () {
  'use strict';
  var DRAG_PX = 6;
  var EDGE_PX = 64;
  var mover = document.getElementById('mover');
  var pattern = document.getElementById('mover-t');
  var board = document.getElementById('board');
  if (!mover || !pattern) return;

  function each(list, fn) { Array.prototype.slice.call(list).forEach(fn); }
  function wide() { return window.matchMedia('(min-width: 761px)').matches; }

  /* ---------------- the panel ---------------- */

  /** The panel for this card, not opened yet. Everything of the client goes in as text or as a value. */
  function fill(card) {
    var d = card.dataset;
    mover.replaceChildren(pattern.content.cloneNode(true));
    each(mover.querySelectorAll('[data-name]'), function (el) { el.textContent = d.name; });
    each(mover.querySelectorAll('form'), function (f) { f.setAttribute('action', f.getAttribute('action').replace(':id', function () { return encodeURIComponent(d.lead); })); });
    each(mover.querySelectorAll('input[name=from]'), function (i) { i.value = d.stage; });
    each(mover.querySelectorAll('input[name=value_sar]'), function (i) { i.value = d.value; });
    each(mover.querySelectorAll('[data-says]'), function (b) { b.dataset.says = b.dataset.says.replace('{name}', function () { return d.name; }); });
    var won = mover.querySelector('.won-f');
    won.hidden = true;
    if (d.stage === 'won') { won.remove(); mover.querySelector('[data-won]').remove(); }
    var own = stageButton(d.stage);
    if (own) own.remove();
  }
  function stageButton(stage) {
    return Array.prototype.slice.call(mover.querySelectorAll('button[name=stage]')).find(function (b) { return b.value === stage; }) || null;
  }
  function show() { mover.setAttribute('data-bona-busy', ''); mover.showModal(); }
  /** Not busy first: day.js draws what had to wait as soon as the focus leaves the panel. */
  function hide() { mover.removeAttribute('data-bona-busy'); if (mover.open) mover.close(); }
  function askValue() {
    var form = mover.querySelector('.won-f');
    mover.querySelector('.to-l').hidden = true;
    form.hidden = false;
    var field = form.querySelector('input[name=value_sar]');
    field.focus();
    field.select();
  }
  mover.addEventListener('cancel', function () { mover.removeAttribute('data-bona-busy'); });
  mover.addEventListener('close', function () { mover.removeAttribute('data-bona-busy'); });
  // After day.js, which listens on window too and was there first: the form's fields are read by now.
  window.addEventListener('submit', function (e) {
    if (e.target.matches('form[data-day]')) moved(e.target, e.submitter);
    if (mover.contains(e.target)) hide();
    // The panel the server drew for an opened "Move" link has done its work; its address would only bring it back.
    var drawn = document.getElementById('move');
    if (drawn && drawn.contains(e.target)) { drawn.remove(); keepStage(); }
  }, true);

  /** Card → the stage and the place the server drew it with. A redraw makes new cards, and with them this is forgotten. */
  var drawnAt = new WeakMap();
  /**
   * A move is on its way: the card stands in its new column at once, and the next move starts from there. When the server refuses,
   * the card goes back to where it was drawn, also after two moves in a row: then either both were refused, or day.js draws again.
   */
  function moved(form, submitter) {
    var card = Array.prototype.slice.call(document.querySelectorAll('.card')).find(function (c) { return form.getAttribute('action') === '/v1/admin/leads/' + encodeURIComponent(c.dataset.lead) + '/stage'; });
    var fixed = form.querySelector('input[name=stage]');
    var stage = fixed ? fixed.value : submitter && submitter.value;
    if (!card || !stage) return;
    if (!drawnAt.has(card)) drawnAt.set(card, { stage: card.dataset.stage, home: card.parentNode, next: card.nextSibling });
    var was = drawnAt.get(card);
    var col = document.getElementById('col-' + stage);
    if (col) col.querySelector('ul').prepend(card);
    card.dataset.stage = stage;
    // day.js disables the buttons of a form it sends, and enables them again only when the move was refused.
    var button = form.querySelector('button');
    new MutationObserver(function (seen, me) {
      if (button.disabled) return;
      me.disconnect();
      card.dataset.stage = was.stage;
      if (col && was.home.isConnected) was.home.insertBefore(card, was.next && was.next.parentNode === was.home ? was.next : null);
    }).observe(button, { attributes: true, attributeFilter: ['disabled'] });
  }

  /* ---------------- clicks ---------------- */

  /** Set while the click that ends a drag is still to come. */
  var dropped = false;
  // On window and on the way down: to app.js a click on a link that nobody stopped means that the page is being left.
  window.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (dropped && board && board.contains(t)) { e.preventDefault(); e.stopPropagation(); return; }
    if (t === mover || t.closest('[data-close]')) { hide(); return; }
    if (t.closest('[data-won]')) { askValue(); return; }
    var says = t.closest('button[data-says]');
    if (says) { says.closest('form').dataset.done = says.dataset.says; return; }
    if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    var move = t.closest('a[data-move]');
    if (move && mover.showModal) { e.preventDefault(); fill(move.closest('[data-lead]')); show(); return; }
    var tab = t.closest('#stages') && t.closest('a[data-stage]');
    if (tab) { e.preventDefault(); pick(tab); }
  }, true);

  /** The phone's view of one stage. The address keeps it, so the page day.js reads again is the same one. */
  function pick(tab) {
    each(document.querySelectorAll('.col'), function (c) { c.classList.toggle('cur', c.dataset.stage === tab.dataset.stage); });
    each(document.getElementById('stages').querySelectorAll('a'), function (a) { if (a.dataset.stage === tab.dataset.stage) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
    history.replaceState(null, '', tab.getAttribute('href'));
  }

  /** Writes the shown stage into the address: day.js draws the phone's switch from it, and must not mark another one than the column shown. */
  function keepStage() {
    var tab = Array.prototype.slice.call(document.querySelectorAll('a[data-stage]')).find(function (a) { return a.hasAttribute('aria-current'); });
    if (tab) history.replaceState(null, '', tab.getAttribute('href'));
  }

  if (!board) return;
  var named = /[?&]stage=/.test(location.search);
  if (!named && !wide()) keepStage();
  if (named && wide()) {
    var asked = document.querySelector('.col.cur');
    if (asked) asked.scrollIntoView({ inline: 'start', block: 'nearest' });
  }

  /* ---------------- drag ---------------- */

  var drag = null;

  function lift(e) {
    var box = drag.card.getBoundingClientRect();
    drag.ghost = drag.card.cloneNode(true);
    drag.ghost.classList.add('ghost');
    each(drag.ghost.querySelectorAll('[id]'), function (el) { el.removeAttribute('id'); });
    drag.ghost.style.width = box.width + 'px';
    drag.left = box.left;
    drag.top = box.top;
    document.body.appendChild(drag.ghost);
    drag.card.classList.add('lifted');
    document.body.classList.add('dragging');
    // Nothing is drawn again while a card is in the hand.
    board.setAttribute('data-bona-busy', '');
    try { drag.card.setPointerCapture(e.pointerId); } catch (err) { /* the pointer is gone already: pointerup ends it */ }
    var chosen = getSelection();
    if (chosen) chosen.removeAllRanges();
    // The board runs on while the card is held at its edge.
    drag.run = setInterval(function () {
      var b = board.getBoundingClientRect();
      if (drag.x > b.right - EDGE_PX) board.scrollLeft += 12; else if (drag.x < b.left + EDGE_PX) board.scrollLeft -= 12; else return;
      over();
    }, 16);
  }
  /** Marks the column under the pointer. */
  function over() {
    var at = document.elementsFromPoint(drag.x, drag.y).map(function (el) { return el.closest('.col'); }).find(Boolean) || null;
    if (at === drag.over) return;
    if (drag.over) drag.over.classList.remove('over');
    if (at) at.classList.add('over');
    drag.over = at;
  }
  /** The hand is empty again; gives back what was in it. */
  function letGo() {
    var d = drag;
    drag = null;
    if (!d || !d.ghost) return null;
    clearInterval(d.run);
    d.ghost.remove();
    d.card.classList.remove('lifted');
    document.body.classList.remove('dragging');
    if (d.over) d.over.classList.remove('over');
    board.removeAttribute('data-bona-busy');
    // day.js draws what had to wait when a field is left; the hand is one more.
    board.dispatchEvent(new Event('focusout', { bubbles: true }));
    dropped = true;
    setTimeout(function () { dropped = false; }, 50);
    return d;
  }

  /** A card let go over a column: the same as a tap in the panel. */
  function drop(card, col) {
    fill(card);
    if (col.dataset.stage === 'won') { show(); askValue(); } else stageButton(col.dataset.stage).click();
  }

  document.addEventListener('pointerdown', function (e) {
    if (drag || e.button || e.pointerType === 'touch' || !wide()) return;
    var card = e.target.closest('.card');
    if (card && board.contains(card) && !e.target.closest('.ft')) drag = { card: card, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, ghost: null, over: null };
  });
  document.addEventListener('pointermove', function (e) {
    if (!drag) return;
    // Let go where nobody saw it (another window, a locked screen), or the card was drawn anew under the finger.
    if (!e.buttons || !drag.card.isConnected) { letGo(); return; }
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.ghost) { if (Math.abs(drag.x - drag.x0) + Math.abs(drag.y - drag.y0) < DRAG_PX) return; lift(e); }
    drag.ghost.style.transform = 'translate(' + (drag.left + drag.x - drag.x0) + 'px,' + (drag.top + drag.y - drag.y0) + 'px)';
    over();
  });
  document.addEventListener('pointerup', function () {
    var d = letGo();
    if (d && d.over && d.over.dataset.stage !== d.card.dataset.stage) drop(d.card, d.over);
  });
  document.addEventListener('pointercancel', letGo);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && drag) letGo(); });
  // The browser's own drag of a link or a photo would take the pointer away.
  board.addEventListener('dragstart', function (e) { e.preventDefault(); });
}());
