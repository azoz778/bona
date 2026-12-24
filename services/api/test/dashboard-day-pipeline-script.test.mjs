/** The Pipeline's browser script (lib/dashboard/assets/day-pipeline.js) on the page the server really makes: what it posts, and what it leaves alone. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { ASSETS } from '../lib/dashboard/assets.mjs';
import { STAGES } from '../lib/db.mjs';
import { withDay, OWNER, HOUR, NOW } from './helpers/day-harness.mjs';
import { parse } from './helpers/mini-dom.mjs';

const SRC = ASSETS.get('/dashboard/day-pipeline.js').body.toString('utf8');

/** The page in a stand-in browser. day.js is played here: it takes the form, disables its buttons, and says later what came of it. */
function open(html, { wide = true, search = '', dialog = true } = {}) {
  const root = parse(html);
  const heard = {};
  const hear = (k, f) => { (heard[k] ??= []).push(f); };
  const one = (id) => root.querySelector(`#${id}`);
  const posts = []; const went = []; const timers = [];
  const cols = root.querySelectorAll('.col');
  // Columns of 200 px side by side: a point is over column n.
  const document = { getElementById: one, querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s), addEventListener: hear, body: root.querySelector('body'),
    elementsFromPoint: (x) => (cols[Math.floor(x / 200)] ? [cols[Math.floor(x / 200)].querySelector('ul')] : []) };
  const board = one('board'); if (board) board.rect = { left: 0, right: 800, top: 0, bottom: 600, width: 800, height: 600 };
  const sent = []; if (board) board.dispatchEvent = (e) => { sent.push(e.type); };
  if (!dialog) one('mover').showModal = undefined;
  const watchers = [];
  const event = (target, over = {}) => ({ target, button: 0, buttons: 1, pointerType: 'mouse', pointerId: 1, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...over });
  const fire = (k, target, over) => { const e = event(target, over); (heard[k] ?? []).forEach((f) => { if (!e.stopped) f(e); }); return e; };
  const click = (target, over) => {
    const e = fire('click', target, over);
    const button = target.closest('button');
    if (!e.defaultPrevented && !e.stopped && button?.getAttribute('type') === 'submit') {
      const form = button.closest('form');
      const fields = Object.fromEntries([...form.querySelectorAll('input').map((i) => [i.getAttribute('name'), i.value]), ...(button.getAttribute('name') ? [[button.getAttribute('name'), button.value]] : [])]);
      posts.push({ action: form.getAttribute('action'), fields, says: form.dataset.done, undo: form.dataset.undo, connected: form.isConnected });
      form.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      fire('submit', form, { submitter: button });
      posts.at(-1).refuse = () => { form.querySelectorAll('button').forEach((b) => { b.disabled = false; }); watchers.forEach((w) => w()); };
    }
    return e;
  };
  root.querySelectorAll('template').forEach((t) => { const clone = t.cloneNode.bind(t); t.cloneNode = clone; });
  const context = { document, window: { addEventListener: hear, matchMedia: () => ({ matches: wide }) }, location: { search }, history: { replaceState: (a, b, u) => went.push(u) },
    Event: class { constructor(type) { this.type = type; } }, setTimeout: (f) => { timers.push(f); }, setInterval: () => 1, clearInterval() {}, getSelection: () => null, encodeURIComponent, Array, String, Math,
    MutationObserver: class { constructor(f) { this.f = f; } observe() { watchers.push(() => this.f([], this)); } disconnect() { this.f = () => {}; } } };
  // A button's own click() is a click in the page.
  const proto = Object.getPrototypeOf(root); proto.click = function press() { click(this); };
  vm.runInNewContext(SRC, context, { filename: 'day-pipeline.js' });
  const drag = (id, x, { drop = true, over = {} } = {}) => { const card = root.querySelectorAll('.card').find((c) => c.dataset.lead === id); fire('pointerdown', card, { clientX: 10, clientY: 10, ...over }); fire('pointermove', card, { clientX: 30, clientY: 10, ...over }); fire('pointermove', card, { clientX: x, clientY: 40, ...over }); if (drop) fire('pointerup', card, { clientX: x, clientY: 40, ...over }); return card; };
  const x = (stage) => STAGES.indexOf(stage) * 200 + 100;
  return { root, one, sent, posts, went, timers, fire, click, drag, x, mover: one('mover'), cardsOf: (s) => one(`col-${s}`).querySelectorAll('.card').map((c) => c.dataset.lead) };
}
const scene = (fn, q = '', opts) => withDay(async (h) => {
  h.client('L1', { name: 'Tariq $& Hamdan', stage: 'viewing', stage_ts: NOW - HOUR, value_sar: 900_000, first_reply_ts: NOW - HOUR }); h.client('L/2', { name: 'Maha', stage: 'viewing', first_reply_ts: NOW - HOUR, stage_ts: NOW - 5 * HOUR }); h.client('L3', { stage: 'won', first_reply_ts: NOW - HOUR });
  const html = await (await h.get(`/dashboard/day/pipeline${q}`, await h.login(OWNER))).text();
  await fn(open(html, { search: q, ...opts }), h);
});
const moveBtn = (p, id) => p.root.querySelectorAll('a[data-move]').find((a) => a.id === `mv-${id}`);

test('Move opens the panel for that client: their name, the other stages, and one tap posts it', () => scene((p) => {
  const e = p.click(moveBtn(p, 'L/2'));
  assert.equal(e.defaultPrevented, true); assert.equal(p.mover.open, true); assert.equal(p.mover.hasAttribute('data-bona-busy'), true, 'nothing is drawn over an open panel');
  assert.match(p.mover.querySelector('h2').textContent, /Maha/);
  assert.deepEqual(p.mover.querySelectorAll('.to').map((b) => b.textContent), ['New', 'Contacted', 'Qualified', 'Offer', 'Negotiation', 'Won', 'Lost']);
  p.click(p.mover.querySelectorAll('.to').find((b) => b.value === 'offer'));
  const { action, fields, says, undo, connected } = p.posts[0];
  assert.deepEqual([action, fields, says, undo, connected], ['/v1/admin/leads/L%2F2/stage', { _dash: '1', back: 'day', from: 'viewing', stage: 'offer' }, 'Maha moved to Offer', '{"undo":"1"}', true]);
  assert.equal(p.mover.open, false); assert.equal(p.mover.hasAttribute('data-bona-busy'), false);
}));

test('Won asks for the value first, with the present one filled in; nothing is posted before', () => scene((p) => {
  p.click(moveBtn(p, 'L1'));
  p.click(p.mover.querySelector('[data-won]'));
  assert.equal(p.posts.length, 0); assert.equal(p.mover.querySelector('.to-l').hidden, true); assert.equal(p.mover.querySelector('.won-f').hidden, false);
  const input = p.mover.querySelector('input[name=value_sar]');
  assert.equal(input.value, '900000'); assert.equal(input.focused, true);
  input.value = '950000'; p.click(p.mover.querySelector('.won-f').querySelector('button'));
  assert.deepEqual(p.posts[0].fields, { _dash: '1', back: 'day', from: 'viewing', stage: 'won', value_sar: '950000' });
  assert.equal(p.posts[0].says, 'Tariq $& Hamdan moved to Won', 'a name is put in as it is');
}));

test('a client who is won already has no Won in the panel, and the panel is new for each client', () => scene((p) => {
  p.click(moveBtn(p, 'L1')); p.click(p.mover.querySelector('[data-won]')); p.click(p.mover.querySelector('[data-close]'));
  assert.equal(p.mover.open, false); assert.equal(p.posts.length, 0);
  p.click(moveBtn(p, 'L3'));
  assert.equal(p.mover.querySelector('[data-won]'), null); assert.equal(p.mover.querySelector('.won-f'), null); assert.equal(p.mover.querySelector('.to-l').hidden, false);
}));

test('a click with Ctrl, or a browser without <dialog>: the link opens the page with the panel, as without the script', () => scene(async (p) => {
  assert.equal(p.click(moveBtn(p, 'L1'), { ctrlKey: true }).defaultPrevented, false); assert.equal(p.mover.open, false);
  await scene((q) => { assert.equal(q.click(moveBtn(q, 'L1')).defaultPrevented, false); }, '', { dialog: false });
}));

test('a card dragged to another column is posted there and stands there at once; refused, it goes back to its place', () => scene((p) => {
  assert.deepEqual(p.cardsOf('viewing'), ['L1', 'L/2']);
  p.drag('L1', p.x('offer'));
  assert.deepEqual(p.posts[0].fields, { _dash: '1', back: 'day', from: 'viewing', stage: 'offer' }); assert.equal(p.posts[0].says, 'Tariq $& Hamdan moved to Offer');
  assert.deepEqual([p.cardsOf('viewing'), p.cardsOf('offer')], [['L/2'], ['L1']]); assert.equal(p.mover.open, false);
  assert.equal(p.root.querySelector('.ghost'), null); assert.equal(p.root.querySelectorAll('[data-bona-busy]').length, 0);
  p.posts[0].refuse();
  assert.deepEqual([p.cardsOf('viewing'), p.cardsOf('offer')], [['L1', 'L/2'], []]);
}));

test('dragged onto Won: the value is asked, and the card stays until it is answered', () => scene((p) => {
  p.drag('L1', p.x('won'));
  assert.equal(p.posts.length, 0); assert.equal(p.mover.open, true); assert.equal(p.mover.querySelector('.won-f').hidden, false); assert.deepEqual(p.cardsOf('viewing'), ['L1', 'L/2']);
}));

test('a card moved twice before the page is drawn again: the second post knows where the first one put it; refused, it stands where the server drew it', () => scene((p) => {
  p.drag('L1', p.x('offer')); p.drag('L1', p.x('lost'));
  assert.deepEqual(p.posts.map((x) => [x.fields.from, x.fields.stage]), [['viewing', 'offer'], ['offer', 'lost']]);
  // day.js answers in the order of the posts.
  for (const post of p.posts) { post.refuse(); assert.deepEqual(p.cardsOf('viewing'), ['L1', 'L/2']); assert.equal(p.root.querySelectorAll('.card').find((c) => c.dataset.lead === 'L1').dataset.stage, 'viewing'); }
}));

test('a move by the panel shows at once too, and the next one starts from there; in the list the card stays in its place', async () => {
  await scene((p) => {
    const go = (stage) => { p.click(moveBtn(p, 'L1')); p.click(p.mover.querySelectorAll('.to').find((b) => b.value === stage)); };
    go('offer'); assert.deepEqual(p.cardsOf('offer'), ['L1']); go('lost');
    assert.deepEqual(p.posts.map((x) => [x.fields.from, x.fields.stage]), [['viewing', 'offer'], ['offer', 'lost']]); assert.deepEqual(p.cardsOf('lost'), ['L1']);
    p.click(moveBtn(p, 'L/2')); p.click(p.mover.querySelector('[data-won]')); p.click(p.mover.querySelector('.won-f').querySelector('button')); assert.deepEqual(p.cardsOf('won'), ['L/2', 'L3']);
    p.posts[2].refuse(); assert.deepEqual(p.cardsOf('won'), ['L3']);
  }, '', { wide: false });
  await scene((p) => {
    const order = () => p.root.querySelectorAll('.card').map((c) => c.dataset.lead).join(); const was = order();
    p.click(moveBtn(p, 'L1')); p.click(p.mover.querySelectorAll('.to').find((b) => b.value === 'offer')); assert.equal(order(), was);
    p.click(moveBtn(p, 'L1')); assert.ok(!p.mover.querySelectorAll('.to').some((b) => b.value === 'offer'), 'the panel knows the new stage');
  }, '?list=1');
});

test('the end of a drag lets day.js draw what had to wait; a drag whose end was never seen is over at the next move of the mouse', () => scene((p) => {
  p.drag('L1', p.x('viewing')); assert.deepEqual(p.sent, ['focusout']);
  const card = p.drag('L1', p.x('offer'), { drop: false });
  p.fire('pointermove', card, { clientX: p.x('lost'), clientY: 9, buttons: 0 }); p.fire('pointerup', card, { clientX: p.x('lost'), clientY: 9 });
  assert.equal(p.posts.length, 0); assert.equal(p.root.querySelector('.ghost'), null); assert.equal(p.root.querySelectorAll('[data-bona-busy]').length, 0);
}));

test('a card the page has drawn again between the press and the first move is not taken up', () => scene((p) => {
  const card = p.root.querySelector('.card'); p.fire('pointerdown', card, { clientX: 10, clientY: 10 }); card.remove();
  p.fire('pointermove', p.root, { clientX: 60, clientY: 10 }); assert.equal(p.root.querySelector('.ghost'), null); assert.equal(p.one('board').hasAttribute('data-bona-busy'), false);
}));

test('the panel of an opened Move link goes away with its move', () => scene((p) => {
  p.click(p.one('move').querySelectorAll('button').find((b) => b.value === 'offer'));
  assert.equal(p.posts[0].fields.stage, 'offer'); assert.equal(p.posts[0].says, 'Maha moved to Offer'); assert.equal(p.one('move'), null); assert.deepEqual(p.went, ['/dashboard/day/pipeline?stage=viewing']);
}, '?stage=viewing&move=L%2F2'));

test('on a phone an address without a stage gets the one that is shown, so the switch and the column agree after a redraw; a computer has no switch', async () => {
  await scene((p) => { assert.deepEqual(p.went, ['/dashboard/day/pipeline?stage=viewing']); }, '', { wide: false });
  await scene((p) => { assert.deepEqual(p.went, []); }, '?stage=won'); await scene((p) => { assert.deepEqual(p.went, []); }, '?list=1'); await scene((p) => { assert.deepEqual(p.went, []); });
});

test('no move: dropped where it was, outside, stopped with Escape, a small shake, a finger, a phone, a button', () => scene(async (p) => {
  p.drag('L1', p.x('viewing')); p.drag('L1', 99_000);
  p.drag('L1', p.x('offer'), { drop: false }); assert.ok(p.root.querySelector('.ghost')); assert.equal(p.one('board').hasAttribute('data-bona-busy'), true);
  p.fire('keydown', p.root, { key: 'Escape' }); assert.equal(p.root.querySelector('.ghost'), null); p.fire('pointerup', p.root, { clientX: p.x('offer'), clientY: 9 });
  const card = p.root.querySelector('.card');
  p.fire('pointerdown', card, { clientX: 10, clientY: 10 }); p.fire('pointermove', card, { clientX: 13, clientY: 12 }); p.fire('pointerup', card, { clientX: 13, clientY: 12 });
  p.drag('L1', p.x('offer'), { over: { pointerType: 'touch' } }); p.drag('L1', p.x('offer'), { over: { button: 2 } });
  const mv = moveBtn(p, 'L1'); p.fire('pointerdown', mv, { clientX: 1, clientY: 1 }); p.fire('pointermove', mv, { clientX: p.x('offer'), clientY: 1 }); p.fire('pointerup', mv, { clientX: p.x('offer'), clientY: 1 });
  assert.equal(p.posts.length, 0); assert.deepEqual(p.cardsOf('viewing'), ['L1', 'L/2']); assert.equal(p.root.querySelectorAll('[data-bona-busy]').length, 0); assert.equal(p.root.querySelectorAll('.lifted').length, 0);
  await scene((q) => { q.drag('L1', q.x('offer')); assert.equal(q.posts.length, 0); }, '', { wide: false });
}));

test('the click that ends a drag opens nothing; the next one works again', () => scene((p) => {
  const card = p.drag('L1', p.x('viewing'));
  assert.equal(p.click(card.querySelector('.nm')).defaultPrevented, true);
  p.timers.forEach((f) => f());
  assert.equal(p.click(card.querySelector('.nm')).defaultPrevented, false);
}));

test('the switch of the phone changes the stage in place, and keeps it in the address for the next redraw', () => scene((p) => {
  const tab = p.one('stages').querySelectorAll('a').find((a) => a.dataset.stage === 'won');
  assert.equal(p.click(tab.querySelector('b')).defaultPrevented, true);
  assert.deepEqual(p.root.querySelectorAll('.cur').map((c) => c.dataset.stage), ['won']);
  assert.deepEqual(p.one('stages').querySelectorAll('[aria-current]').map((a) => a.dataset.stage), ['won']);
  assert.equal(p.went.at(-1), '/dashboard/day/pipeline?stage=won');
}, '', { wide: false }));

test('on a computer an address with a stage shows that column; the list works with the same panel and no board', async () => {
  await scene((p) => { assert.equal(p.one('col-won').scrolledTo.inline, 'start'); }, '?stage=won');
  await scene((p) => { assert.equal(p.one('col-viewing').scrolledTo, undefined); });
  await scene((p) => { p.click(moveBtn(p, 'L1')); assert.equal(p.mover.open, true); p.drag('L1', 500); assert.equal(p.posts.length, 0); }, '?list=1');
});

test('it never builds a page from a string', () => {
  assert.doesNotMatch(SRC, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\b|new Function/);
});
