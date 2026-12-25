/*
 * Listings and one home (day/pages/listings.mjs). The pages work without it: the filters have a button, the photos turn by hand or by
 * the small ones. It sends a filter when it is picked, and gives the photos their two buttons and their number.
 */
(function () {
  'use strict';
  var all = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };

  var form = document.querySelector('form[data-filters]');
  if (form) {
    all('[data-go-f]').forEach(function (b) { b.hidden = true; });
    document.addEventListener('change', function (e) { if (form.contains(e.target)) form.requestSubmit(); });
    // After Back the browser gives the fields what was picked last; the page shows what its address says.
    window.addEventListener('pageshow', function () { form.reset(); });
  }

  var strip = document.querySelector('[data-strip]');
  var small = all('a[data-to]');
  if (!strip || !small.length) return;
  var prev = document.querySelector('[data-prev]');
  var next = document.querySelector('[data-next]');
  var number = document.querySelector('[data-at]');
  var at = 0;

  function mark() {
    // Right to left the strip counts below zero.
    at = Math.min(small.length - 1, Math.round(Math.abs(strip.scrollLeft) / (strip.clientWidth || 1)));
    number.textContent = String(at + 1);
    prev.disabled = at === 0;
    next.disabled = at === small.length - 1;
    small.forEach(function (a, i) { if (i === at) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
  }
  /** `nearest`: the strip turns, the page stays where it is. */
  function show(i) {
    var photo = document.getElementById('photo-' + (i + 1));
    if (photo) photo.scrollIntoView({ block: 'nearest', inline: 'start' });
  }

  prev.hidden = false;
  next.hidden = false;
  mark();
  var due = false;
  strip.addEventListener('scroll', function () {
    if (due) return;
    due = true;
    requestAnimationFrame(function () { due = false; mark(); });
  });
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey) return;
    var a = e.target.closest('a[data-to]');
    if (a) { e.preventDefault(); show(Number(a.dataset.to)); return; }
    if (e.target.closest('[data-prev]')) show(at - 1);
    else if (e.target.closest('[data-next]')) show(at + 1);
  });
}());
