/*
 * Search while somebody types (day/pages/search.mjs). The page works without it: the form is sent. After a pause the words go into
 * the address and day.js reads the page again, so a reload, Back and the language button keep them.
 */
(function () {
  'use strict';
  var PAUSE_MS = 300;
  var form = document.querySelector('form[data-search]');
  var field = form && form.querySelector('input[name=q]');
  if (!field || !window.bonaDay) return;
  /** How long day.js may need for another reading of the same page before an answer counts as lost. */
  var LOST_MS = 1500;
  var timer = null;
  /** The words of the last question; at first those the page was drawn with (somebody may type before this script is there). */
  var asked = (new URL(location.href).searchParams.get('q') || '').trim();
  var asks = 0;
  var shown = 0;
  document.addEventListener('bona:drawn', function () {
    shown = asks;
    var said = document.querySelector('.toast');
    if (said && said.textContent.indexOf(form.dataset.lost) === 0) said.hidden = true;
  });

  /** `again`: Enter and the button ask also for words that were asked for, because their answer may be lost. */
  function ask(again) {
    clearTimeout(timer);
    var q = field.value.trim();
    if (q === asked && !again) return;
    asked = q;
    var mine = (asks += 1);
    var to = location.pathname + (q ? '?' + new URLSearchParams({ q: q }) : '');
    history.replaceState(null, '', to);
    Array.prototype.forEach.call(document.querySelectorAll('a[hreflang]'), function (a) {
      var href = new URL(a.getAttribute('href'), location.href);
      if (q) href.searchParams.set('q', q); else href.searchParams.delete('q');
      a.setAttribute('href', href.search);
    });
    Promise.resolve(window.bonaDay.redraw()).then(function () {
      if (shown >= mine) return;
      setTimeout(function () {
        if (mine !== asks || shown >= mine) return;
        // A real load, the address has the words: who was signed out meanwhile comes to the login.
        window.bonaDay.toast(form.dataset.lost, [{ words: form.dataset.retry, run: function () { location.reload(); } }]);
      }, LOST_MS);
    });
  }

  document.addEventListener('input', function (e) {
    if (e.target !== field) return;
    clearTimeout(timer);
    timer = setTimeout(function () { ask(false); }, PAUSE_MS);
  });
  document.addEventListener('submit', function (e) {
    if (e.target !== form) return;
    e.preventDefault();
    ask(true);
  });
  ask(false);
}());
