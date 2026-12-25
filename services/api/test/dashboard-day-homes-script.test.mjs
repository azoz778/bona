/** The scripts of Listings and Search (assets/day-homes.js, day-search.js) on the pages the server really makes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { ASSETS } from '../lib/dashboard/assets.mjs';
import { withDay, OWNER, HOME } from './helpers/day-harness.mjs';
import { parse } from './helpers/mini-dom.mjs';

const source = (name) => ASSETS.get(`/dashboard/${name}`)?.body.toString('utf8') ?? '';

/** The page in a stand-in browser; day.js is played by `bonaDay`. */
function open(name, html, at) {
  const root = parse(html);
  const heard = {};
  const url = new URL(at, 'https://x.test');
  const log = []; let timers = []; let id = 0;
  const document = { querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s), getElementById: (i) => root.querySelector(`#${i}`), addEventListener: (k, f) => { (heard[k] ??= []).push(f); } };
  const location = { get pathname() { return url.pathname; }, get search() { return url.search; }, get href() { return url.href; }, reload: () => log.push('reload') };
  const context = { document, location, URL, URLSearchParams, Array, Math, String, Number, requestAnimationFrame: (f) => f(),
    history: { replaceState: (a, b, u) => { url.href = new URL(u, url).href; log.push(`url ${url.pathname}${url.search}`); } },
    setTimeout: (f, ms) => { id += 1; timers.push({ id, f, ms }); return id; }, clearTimeout: (n) => { timers = timers.filter((t) => t.id !== n); } };
  const page = { draws: true, toasts: [] };
  const bonaDay = { redraw: () => { log.push('redraw'); if (page.draws) (heard['bona:drawn'] ?? []).forEach((f) => f({})); return Promise.resolve(); }, toast: (words, actions) => page.toasts.push({ words, actions }) };
  context.window = { bonaDay, addEventListener: (k, f) => { (heard[`window ${k}`] ??= []).push(f); } };
  const fire = (kind, target, over = {}) => { const e = { target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...over }; (heard[kind] ?? []).forEach((f) => f(e)); return e; };
  const run = () => { const now = timers; timers = []; now.forEach((t) => t.f()); return now.map((t) => t.ms); };
  assert.ok(source(name), `${name} is served`);
  return { root, log, fire, run, page, one: (s) => root.querySelector(s), all: (s) => root.querySelectorAll(s), start: () => vm.runInNewContext(source(name), context, { filename: name }) };
}
const read = async (h, p) => (await h.get(p, await h.login(OWNER))).text();

test('search: it asks once after a pause, for the last words, and the address and the language button follow', () => withDay(async (h) => {
  const p = open('day-search.js', await read(h, '/dashboard/day/search'), '/dashboard/day/search');
  p.start();
  const field = p.one('form[data-search]').querySelector('input[name=q]');
  for (const words of ['la', 'laya', 'layan & co']) { field.value = words; p.fire('input', field); }
  assert.deepEqual(p.log, [], 'nothing while somebody types');
  assert.deepEqual(p.run().length, 1);
  assert.deepEqual(p.log, ['url /dashboard/day/search?q=layan+%26+co', 'redraw']);
  for (const a of p.all('a[hreflang]')) assert.equal(new URL(a.getAttribute('href'), 'https://x.test/dashboard/day/search').searchParams.get('q'), 'layan & co');
  p.fire('input', field); p.run();
  assert.equal(p.log.length, 2, 'the same words are not asked for again');
}));

test('search: Enter asks at once and stays on the page; an empty field clears the address', () => withDay(async (h) => {
  const p = open('day-search.js', await read(h, '/dashboard/day/search?q=layan'), '/dashboard/day/search?q=layan');
  p.start();
  const field = p.one('form[data-search]').querySelector('input[name=q]');
  field.value = 'omar'; p.fire('input', field);
  assert.equal(p.fire('submit', p.one('form[data-search]')).defaultPrevented, true);
  assert.deepEqual(p.log, ['url /dashboard/day/search?q=omar', 'redraw']);
  assert.deepEqual(p.run(), [], 'the pause is over with it');
  field.value = ' '; p.fire('input', field); p.run();
  assert.deepEqual(p.log.slice(2), ['url /dashboard/day/search', 'redraw']);
  assert.equal(p.fire('submit', p.one('form[action="/dashboard/logout"]')).defaultPrevented, false, 'another form is left alone');
}));

test('search: an answer that got lost is said, and Enter or the button asks for the same words again', () => withDay(async (h) => {
  const p = open('day-search.js', await read(h, '/dashboard/day/search?q=layan'), '/dashboard/day/search?q=layan');
  p.start();
  const form = p.one('form[data-search]'); const field = form.querySelector('input[name=q]');
  p.page.draws = false;
  field.value = 'omar'; p.fire('input', field); p.run();
  await new Promise((r) => { setImmediate(r); }); p.run();
  assert.deepEqual(p.page.toasts.map((x) => [x.words, [...x.actions].map((a) => a.words)]), [['No answer from the server', ['Try again']]]);
  p.fire('submit', form);
  assert.equal(p.log.filter((x) => x === 'redraw').length, 2, 'the same words, asked again');
  p.page.toasts[0].actions[0].run();
  assert.equal(p.log.at(-1), 'reload', 'a real load: signed out meanwhile, it leads to the login');
  const box = p.one('.toast'); box.hidden = false; box.textContent = 'No answer from the serverTry again';
  p.page.draws = true; p.fire('submit', form);
  await new Promise((r) => { setImmediate(r); }); p.page.toasts.length = 0; p.run();
  assert.deepEqual(p.page.toasts, [], 'nothing is said when the answer came');
  assert.equal(box.hidden, true, 'and the words about the lost one go');
  box.hidden = false; box.textContent = 'Saved'; p.fire('submit', form);
  assert.equal(box.hidden, false, 'other words stay');
}));

test('search: words typed before the script was there are asked for when it starts', () => withDay(async (h) => {
  const p = open('day-search.js', await read(h, '/dashboard/day/search'), '/dashboard/day/search');
  p.one('form[data-search]').querySelector('input[name=q]').value = 'omar';
  p.start();
  assert.deepEqual(p.log, ['url /dashboard/day/search?q=omar', 'redraw']);
  const same = open('day-search.js', await read(h, '/dashboard/day/search?q=layan'), '/dashboard/day/search?q=layan');
  same.start();
  assert.deepEqual(same.log, [], 'the page already shows these');
}));

test('listings: after Back the fields say what the page shows', () => withDay(async (h) => {
  const p = open('day-homes.js', await read(h, '/dashboard/day/listings'), '/dashboard/day/listings');
  const form = p.one('form[data-filters]');
  assert.equal(form.getAttribute('autocomplete'), 'off');
  let reset = 0; form.reset = () => { reset += 1; };
  p.start(); p.fire('window pageshow', null);
  assert.equal(reset, 1);
}));

test('listings: a filter is sent when it is picked, and the button is only for a page without a script', () => withDay(async (h) => {
  const p = open('day-homes.js', await read(h, '/dashboard/day/listings'), '/dashboard/day/listings');
  p.start();
  const form = p.one('form[data-filters]');
  let sent = 0; form.requestSubmit = () => { sent += 1; };
  assert.equal(p.one('[data-go-f]').hidden, true);
  p.fire('change', p.one('select[name=d]'));
  assert.equal(sent, 1);
}));

test('the photos of a home: the buttons turn one photo, stop at both ends, and the small ones lead to theirs', () => withDay(async (h) => {
  const p = open('day-homes.js', await read(h, `/dashboard/day/listings/${HOME.id}`), `/dashboard/day/listings/${HOME.id}`);
  const strip = p.one('[data-strip]'); const photos = p.all('.ph').filter((e) => e.id.startsWith('photo-'));
  strip.clientWidth = 500;
  let shown = 0; const went = [];
  photos.forEach((el, i) => { el.scrollIntoView = (o) => { went.push([i, o.block]); shown = i; strip.scrollLeft = i * 500; p.stripScroll(); }; });
  strip.addEventListener = (k, f) => { if (k === 'scroll') p.stripScroll = f; };
  p.start();
  const [prev, next] = [p.one('[data-prev]'), p.one('[data-next]')];
  assert.deepEqual([prev.hidden, next.hidden, prev.disabled, next.disabled], [false, false, true, false]);
  p.fire('click', next);
  assert.deepEqual([shown, p.one('[data-at]').textContent, prev.disabled], [1, '2', false]);
  const last = p.all('a[data-to]').at(-1);
  assert.equal(p.fire('click', last).defaultPrevented, true, 'the page itself does not jump');
  assert.equal(shown, photos.length - 1);
  assert.equal(next.disabled, true);
  assert.deepEqual(p.all('a[aria-current]').filter((a) => a.dataset.to).map((a) => a.dataset.to), [String(photos.length - 1)]);
  strip.scrollLeft = -500; p.stripScroll();
  assert.equal(p.one('[data-at]').textContent, '2', 'right to left the strip counts below zero');
  assert.ok(went.every(([, block]) => block === 'nearest'));
}));
