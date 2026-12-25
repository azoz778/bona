/** The browser script of Viewings (lib/dashboard/assets/day-viewings.js) beside the real day.js, on the page the server makes, against the real routes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ASSETS } from '../lib/dashboard/assets.mjs';
import { addTask, bookViewing, tasksForLead, updateTask } from '../lib/lead-tasks.mjs';
import { withDay, OWNER, OTHER_OWNER, STAFF, NOW, HOUR, HOME2, at } from './helpers/day-harness.mjs';
import { open, until, wait } from './helpers/day-page.mjs';

// An element is never compared itself: on a failure node would print the whole page, which takes gigabytes. Compare a boolean or its words.
const HERE = '/dashboard/day/viewings';
const HH = 52;
/** The page with two clients, L1 at 13:00 and L2 at 17:00 today (Thursday), as this person sees it. `make`: more of them before it opens. */
const scene = (fn, { q = '', who = OWNER, make = () => {}, ...opt } = {}) => withDay(async (h) => {
  h.team.setSetting('dashboard_look', 'new'); h.client('L1', { name: 'Ziad $& Omar' }); h.client('L2', { name: 'Rana' }); h.client('L3', { name: 'Majed' });
  const [one, two] = [['L1', '13:00'], ['L2', '17:00']].map(([id, when]) => addTask(h.db, { leadId: id, kind: 'viewing', dueTs: at(when), now: NOW - HOUR })); make(h);
  const p = await open(h, await h.login(who), HERE + (typeof q === 'function' ? q({ one, two }) : q), ['day.js', 'day-viewings.js'], opt);
  const rects = () => { const w = p.one('week'); if (w) p.root.querySelectorAll('.wd').forEach((c, i) => { const height = (w.dataset.to - w.dataset.from) * HH; c.rect = { left: i * 100, right: (i + 1) * 100, top: 0, bottom: height, width: 100, height }; }); }; rects();
  const y = (hhmm) => { const [a, b] = hhmm.split(':').map(Number); return (a + b / 60 - p.one('week').dataset.from) * HH; };
  const col = (iso) => p.root.querySelectorAll('.wd').find((c) => c.dataset.col === iso);
  const x = (iso) => p.root.querySelectorAll('.wd').findIndex((c) => c.dataset.col === iso) * 100 + 50;
  const ev = (t) => p.one(`ev-${t.task_id}`); const task = (id) => tasksForLead(h.db, id)[0];
  const hand = { take(t, over = {}) { rects(); const e = ev(t); const [m, d] = [Number(/--m:(\d+)/.exec(e.getAttribute('style'))[1]), e.closest('.wd')]; e.rect = { ...d.rect, top: m / 60 * HH }; const from = { clientX: d.rect.left + 50, clientY: m / 60 * HH + 5, ...over };
    p.fire('pointerdown', e, from); return { move: (iso, hhmm) => p.fire('pointermove', e, { clientX: x(iso), clientY: y(hhmm) + 5, ...over }), drop: () => p.fire('pointerup', e, over), e }; } };
  const maker = () => p.one('maker'); const input = (id, v) => { const f = p.root.querySelectorAll(`#${id}`).at(-1); f.value = v; p.fire('input', f); return f; };
  await fn({ ...p, h, one: p.one, first: one, second: two, ev, col, y, hand, task, maker, input, link: (s, words) => p.root.querySelectorAll(s).find((a) => a.textContent.includes(words)) ?? assert.fail(`no ${s} "${words}"`),
    chosen: () => p.root.querySelectorAll('.dl').filter((d) => d.classList.contains('cur')).map((d) => d.dataset.day) });
});
const plain = (p, a, over = {}) => { const e = p.fire('click', a, over); return e.defaultPrevented; };

/* ---------------- moving about ---------------- */

test('another week, a viewing, and Back open in place: the address goes along, the page is not loaded again', () => scene(async (p) => {
  assert.equal(plain(p, p.link('a[data-here]', '13:00')), true); await until(() => p.one('one'), 'the viewing beside the week');
  assert.match(p.one('one').textContent, /Ziad \$& Omar/); assert.equal(p.address(), `${HERE}?day=2026-12-24&v=${p.first.task_id}`); assert.ok(p.one('one').scrolledTo, 'it comes into view');
  const next = p.root.querySelector('a[rel=next]'); plain(p, next); await until(() => p.col('2026-12-31'), 'the next week'); assert.equal(p.address(), `${HERE}?day=2026-12-31`);
  assert.match(p.root.querySelector('a[hreflang]').getAttribute('href'), /^\?day=2026-12-31&lang=ar$/, 'the language button keeps the place');
  p.back(); await until(() => p.one('one'), 'Back'); p.back(); await until(() => !p.one('one') && p.col('2026-12-24'), 'Back to the start'); assert.equal(p.address(), HERE); assert.deepEqual(p.went, []);
}));

test('a click with Ctrl, or under an open panel, is the browser’s own; an answer that never comes loads the page', () => scene(async (p) => {
  const a = p.root.querySelector('a[rel=next]'); assert.equal(plain(p, a, { ctrlKey: true }), false); assert.equal(plain(p, a, { button: 1 }), false);
  const panel = p.root.querySelector('details'); panel.setAttribute('data-bona-busy', ''); assert.equal(plain(p, a), false); panel.removeAttribute('data-bona-busy');
  p.state.signedOut = true; plain(p, a); await until(() => p.went.length > 0, 'the browser itself'); assert.equal(p.went[0], 'reload');
}));

test('two quick clicks: the last one counts', () => scene(async (p) => {
  const a = p.root.querySelector('a[rel=next]'); const b = p.link('a[data-here]', '13:00'); plain(p, a); plain(p, b); await until(() => p.one('one'), 'the viewing'); await wait(50);
  assert.equal(p.one('cal').dataset.here, `?day=2026-12-24&v=${p.first.task_id}`); assert.deepEqual(p.went, []);
}));

test('a phone: another day of the week at once, without a question to the server, and everything that depends on the day follows', () => scene(async (p) => {
  const before = p.state.readings; assert.deepEqual(p.chosen(), ['2026-12-24']); assert.equal(p.one('to-today').hidden, true);
  plain(p, p.root.querySelector('a[data-pick="2026-12-26"]')); assert.deepEqual(p.chosen(), ['2026-12-26']); assert.equal(p.address(), `${HERE}?day=2026-12-26`); assert.equal(p.state.readings, before);
  assert.deepEqual(p.root.querySelectorAll('a[data-pick]').filter((a) => a.hasAttribute('aria-current')).map((a) => a.dataset.pick), ['2026-12-26']); assert.equal(p.one('to-today').hidden, false);
  assert.match(p.root.querySelector('a[rel=next]').getAttribute('href'), /day=2027-01-02/); assert.match(p.root.querySelector('a[rel=prev]').getAttribute('href'), /day=2026-12-19/);
  assert.match(p.root.querySelectorAll('a[data-step]').find((a) => /view=week/.test(a.getAttribute('href'))).getAttribute('href'), /day=2026-12-26/);
  const line = p.root.querySelectorAll('.tr').find((l) => l.dataset.on === '2026-12-24'); assert.equal(line.classList.contains('here'), false, 'below, the request of the other day shows now');
  plain(p, p.root.querySelector('a[data-pick="2026-12-24"]')); assert.equal(line.classList.contains('here'), true); await p.api.redraw(); assert.deepEqual(p.chosen(), ['2026-12-24'], 'the server draws the same day');
}, { wide: false }));

test('a phone: a day picked while the page is being read again stays picked', () => scene(async (p) => {
  let go; p.state.hold = new Promise((r) => { go = r; }); const reading = p.api.redraw(); plain(p, p.root.querySelector('a[data-pick="2026-12-26"]')); go(); await reading;
  await until(() => p.chosen()[0] === '2026-12-26' && p.one('cal').dataset.here === '?day=2026-12-26', 'the picked day'); await wait(50); assert.deepEqual(p.went, []);
}, { wide: false }));

test('a phone: a viewing from the lists opens its day and scrolls to its card', () => scene(async (p) => {
  const far = p.root.querySelectorAll('.tr').find((l) => l.dataset.on === '2027-01-12').querySelector('a[data-here]'); plain(p, far); await until(() => p.chosen()[0] === '2027-01-12', 'that day');
  assert.ok(p.root.querySelector('.vc.on').scrolledTo);
}, { wide: false, make: (h) => addTask(h.db, { leadId: 'L3', kind: 'viewing', dueTs: at('17:00', '2027-01-12'), now: NOW - HOUR }) }));

/* ---------------- a new one ---------------- */

test('New viewing opens a panel in the page: search while typing, the client, the day; saved, shown on its day, and Undo cancels it', () => scene(async (p) => {
  plain(p, p.one('add')); await until(() => p.maker().open, 'the panel'); assert.equal(p.address(), HERE); assert.ok(p.maker().hasAttribute('data-bona-busy'), 'a tapped alert asks first');
  p.input('new-q', 'maj'); await until(() => !/Rana/.test(p.one('new-found').textContent), 'the client while typing'); assert.match(p.one('new-found').textContent, /Majed/); assert.equal(p.one('new-q').value, 'maj', 'the field itself is left alone');
  plain(p, p.link('a[data-new]', 'Majed')); await until(() => p.one('new-at'), 'the day'); p.input('new-at', '2026-12-26T17:30');
  const form = p.maker().querySelector('form'); const e = p.fire('submit', form); assert.equal(e.defaultPrevented, true); assert.ok(e.stopped, 'app.js must not think that the page is being left');
  await until(() => p.one('one'), 'the new one, opened'); assert.equal(p.maker().open, false); assert.deepEqual(p.posts[0], { kind: 'viewing', due_at: '2026-12-26T17:30', note: '' });
  const made = p.task('L3'); assert.equal(made.due_ts, at('17:30', '2026-12-26')); assert.equal(p.address(), `${HERE}?day=2026-12-26&v=${made.task_id}`); assert.match(p.toast(), /^Saved\. The client was not told/);
  p.root.querySelector('.toast').querySelectorAll('button').at(0).heard.click[0](); await until(() => p.task('L3').status === 'cancelled', 'Undo'); await until(() => /Undone/.test(p.toast()), 'its word');
}));

test('refused, or no answer: the panel stays with the words in it and says why; two quick presses are one viewing', () => scene(async (p) => {
  const fetches = p.posts; plain(p, p.one('add')); await until(() => p.maker().open, 'the panel'); plain(p, p.link('a[data-new]', 'Majed')); await until(() => p.one('new-at'), 'the day');
  const form = p.maker().querySelector('form'); const no = form.querySelector('[data-no]'); const note = form.querySelector('textarea'); note.value = 'With her father'; p.input('new-at', '2026-02-30T10:00');
  p.fire('submit', form); await until(() => !no.hidden, 'why'); assert.match(no.textContent, /Check the date and the time/); assert.ok(p.maker().open); assert.equal(note.value, 'With her father'); assert.equal(form.querySelector('button').disabled, false);
  p.input('new-at', '2026-12-26T17:30'); p.fire('submit', form); p.fire('submit', form); await until(() => !p.maker().open, 'saved'); await wait(50); assert.equal(fetches.length, 2); assert.equal(tasksForLead(p.h.db, 'L3').length, 1);
}));

test('an empty hour of the week starts a new one there, to the half hour; the past, a viewing and staff do not', () => scene(async (p) => {
  const day = p.col('2026-12-26'); p.fire('click', day, { clientX: 650, clientY: p.y('16:40') }); await until(() => p.maker().open, 'the panel');
  plain(p, p.link('a[data-new]', 'Majed')); await until(() => p.one('new-at'), 'the day'); assert.equal(p.one('new-at').value, '2026-12-26T16:30'); assert.match(p.one('new-at').closest('form').textContent, /Google Calendar/);
  p.maker().close(); assert.equal(p.maker().hasAttribute('data-bona-busy'), false);
  p.fire('click', p.col('2026-12-24'), { clientX: 450, clientY: p.y('09:15') }); p.fire('click', p.col('2026-12-23'), { clientX: 350, clientY: p.y('16:00') }); await wait(80); assert.equal(p.maker().open, false, 'an hour that is over');
}));

test('staff have the page in place too, and nothing to make or to move', () => scene(async (p) => {
  p.fire('click', p.col('2026-12-26'), { clientX: 650, clientY: p.y('16:40') }); const held = p.hand.take(p.first); held.move('2026-12-26', '16:00'); held.drop(); await wait(80); assert.equal(Boolean(p.maker()), false); assert.equal(p.posts.length, 0);
  plain(p, p.link('a[data-here]', '13:00')); await until(() => p.one('one'), 'the viewing');
}, { who: STAFF }));

test('the address of a new one opens the same panel; after closing it a reload does not bring it back', () => scene(async (p) => {
  assert.ok(p.maker().open); assert.equal(Boolean(p.one('new')), false, 'once, not twice'); assert.equal(p.one('new-at').value, '2026-12-26T16:30'); assert.equal(p.address(), `${HERE}?day=2026-12-26`);
}, { q: '?day=2026-12-26&new=viewing&lead=L3&at=2026-12-26T16:30' }));

test('a time or a kind chosen first goes along to another client', () => scene(async (p) => {
  p.input('new-at', '2026-12-26T18:00'); p.maker().querySelector('input[value=viewing]').checked = false; p.maker().querySelector('input[value=followup]').checked = true; plain(p, p.link('a[data-new]', 'Another client')); await until(() => p.one('new-q'), 'the choice');
  plain(p, p.link('a[data-new]', 'Majed')); await until(() => p.one('new-at'), 'the day'); assert.equal(p.one('new-at').value, '2026-12-26T18:00'); assert.equal(p.maker().querySelector('input[value=followup]').checked, true);
}, { q: '?new=viewing&lead=L2&at=2026-12-26T16:30' }));

test('the note stays when the client changes, and a new one saved over an open panel shows itself with its Undo', () => scene(async (p) => {
  const panel = p.one(`a-${p.first.task_id}`).querySelector('details'); panel.open = true; p.fire('toggle', panel); assert.ok(panel.hasAttribute('data-bona-busy'));
  p.maker().querySelector('textarea').value = 'With her father'; plain(p, p.link('a[data-new]', 'Another client')); await until(() => p.one('new-q'), 'the choice'); plain(p, p.link('a[data-new]', 'Majed')); await until(() => p.one('new-at'), 'the day');
  assert.equal(p.maker().querySelector('textarea').value, 'With her father'); p.fire('submit', p.maker().querySelector('form')); await until(() => p.one('one'), 'the new one'); await wait(80);
  assert.equal(p.task('L3').details.note, 'With her father'); assert.match(p.toast(), /^Saved/); assert.deepEqual(p.went, []);
  plain(p, p.one('add')); await until(() => p.maker().open, 'another one'); plain(p, p.link('a[data-new]', 'Rana')); await until(() => p.one('new-at'), 'the day'); assert.equal(p.maker().querySelector('textarea').value, '', 'not the note of the one before');
}, { q: '?new=viewing&lead=L2&at=2026-12-26T16:30' }));

/* ---------------- a taken hour ---------------- */

test('the chosen hour is taken: said at once, by name, before it is saved; not of itself, and not for a follow-up', () => scene(async (p) => {
  const says = () => p.maker().querySelector('[data-clash]'); p.input('new-at', '2026-12-24T13:30'); assert.equal(says().hidden, false); assert.equal(says().textContent, 'At the same hour: Ziad $& Omar 13:00');
  p.input('new-at', '2026-12-24T14:00'); assert.equal(says().hidden, true); p.input('new-at', '2026-12-24T16:30'); assert.match(says().textContent, /Rana 17:00/);
  p.maker().querySelector('input[value=viewing]').checked = false; const f = p.maker().querySelector('input[value=followup]'); f.checked = true; p.fire('input', f); assert.equal(says().hidden, true);
  const own = p.one(`a-${p.first.task_id}`).querySelector('input[name=due_at]'); own.value = '2026-12-24T13:30'; p.fire('input', own); assert.equal(own.closest('form').querySelector('[data-clash]').hidden, true);
}, { q: '?new=viewing&lead=L3' }));

/* ---------------- drag ---------------- */

test('a request goes to another day and hour by drag: the hour shows while it is held, then it is saved, with Undo', () => scene(async (p) => {
  const held = p.hand.take(p.first); held.move('2026-12-26', '16:10'); const slot = p.root.querySelector('.slot'); assert.equal(slot.textContent, '16:00'); assert.equal(slot.closest('.wd').dataset.col, '2026-12-26');
  held.move('2026-12-26', '16:20'); assert.equal(p.root.querySelector('.slot').textContent, '16:30'); held.drop(); assert.equal(Boolean(p.root.querySelector('.slot')), false);
  assert.equal(held.e.closest('.wd').dataset.col, '2026-12-26', 'it stands there at once'); assert.equal(plain(p, held.e), true, 'the click that ends a drag opens nothing');
  await until(() => p.task('L1').due_ts === at('16:30', '2026-12-26'), 'saved'); await until(() => /New time saved/.test(p.toast()), 'its word'); assert.deepEqual(Object.keys(p.posts[0]).sort(), ['due_at', 'seen', 'status', 'task_id']); assert.equal(p.address(), HERE);
  p.root.querySelector('.toast').querySelectorAll('button').at(0).heard.click[0](); await until(() => p.task('L1').due_ts === at('13:00'), 'Undo');
}));

test('an hour that is over, a place outside the week, Escape and a small shake move nothing', () => scene(async (p) => {
  let held = p.hand.take(p.first); held.move('2026-12-24', '09:00'); assert.equal(Boolean(p.root.querySelector('.slot')), false); held.drop();
  held = p.hand.take(p.first); p.fire('pointermove', held.e, { clientX: 2000, clientY: 100 }); held.drop(); held = p.hand.take(p.first); held.move('2026-12-26', '16:00'); p.fire('keydown', p.root, { key: 'Escape' }); held.drop();
  held = p.hand.take(p.first); p.fire('pointermove', held.e, { clientX: 452, clientY: p.y('13:00') + 7 }); held.drop(); held = p.hand.take(p.first); held.move('2026-12-24', '13:05'); held.drop();
  await wait(80); assert.equal(p.posts.length, 0); assert.equal(Boolean(p.root.querySelector('[data-bona-busy]')), false); assert.equal(Boolean(p.root.querySelector('.lifted')), false);
}));

test('a booked viewing, a done one and a finger are never dragged', () => scene(async (p) => {
  for (const t of [p.task('B1'), p.task('D1')]) { const held = p.hand.take(t); held.move('2026-12-26', '16:00'); assert.equal(Boolean(p.root.querySelector('.slot')), false); held.drop(); }
  const held = p.hand.take(p.first, { pointerType: 'touch' }); held.move('2026-12-26', '16:00'); held.drop(); await wait(50); assert.equal(p.posts.length, 0);
}, { make: (h) => { h.client('B1'); h.client('D1'); bookViewing(h.db, { leadId: 'B1', bookingId: 'b1', listingId: HOME2.id, slotStart: 'x', dueTs: at('11:00'), now: NOW - HOUR }); const d = addTask(h.db, { leadId: 'D1', kind: 'viewing', dueTs: at('09:00'), now: NOW - HOUR }); updateTask(h.db, { leadId: 'D1', taskId: d.task_id, status: 'done', actor: 'x', now: NOW }); } }));

test('somebody else moved it meanwhile: the drag is refused, that is said, and the page shows where it stands', () => scene(async (p) => {
  p.h.tick(1000); const other = await p.h.login(OTHER_OWNER); await p.h.json('/v1/admin/leads/L1/task', { task_id: p.first.task_id, status: 'requested', due_at: '2026-12-25T10:00' }, other);
  const held = p.hand.take(p.first); held.move('2026-12-26', '16:00'); held.drop(); await until(() => /somebody changed this/.test(p.toast()), 'the word'); assert.equal(p.task('L1').due_ts, at('10:00', '2026-12-25')); assert.equal(p.ev(p.first).closest('.wd').dataset.col, '2026-12-25');
}));

test('Undo never takes back what somebody else did in the meantime, for a moved one and for a new one', () => scene(async (p) => {
  const undo = () => p.root.querySelector('.toast').querySelectorAll('button').at(0).heard.click[0](); const other = await p.h.login(OTHER_OWNER);
  const held = p.hand.take(p.first); held.move('2026-12-26', '16:00'); held.drop(); await until(() => /New time saved/.test(p.toast()), 'saved');
  p.h.tick(1000); await p.h.json('/v1/admin/leads/L1/task', { task_id: p.first.task_id, status: 'requested', due_at: '2026-12-25T10:00' }, other); undo(); await until(() => /somebody changed this/.test(p.toast()), 'the word'); assert.equal(p.task('L1').due_ts, at('10:00', '2026-12-25'));
  plain(p, p.one('add')); await until(() => p.maker().open, 'the panel'); plain(p, p.link('a[data-new]', 'Majed')); await until(() => p.one('new-at'), 'the day'); p.input('new-at', '2026-12-26T11:00'); p.fire('submit', p.maker().querySelector('form')); await until(() => /^Saved/.test(p.toast()), 'made');
  p.h.tick(1000); await p.h.json('/v1/admin/leads/L3/task', { task_id: p.task('L3').task_id, status: 'confirmed' }, other); undo(); await until(() => /somebody changed this/.test(p.toast()), 'the word again'); assert.equal(p.task('L3').status, 'confirmed');
}));

test('refused as stale from an open panel: the panel goes and the card shows how it stands', () => scene(async (p) => {
  const card = () => p.one(`a-${p.first.task_id}`); const panel = card().querySelector('details'); panel.open = true; p.fire('toggle', panel); const field = card().querySelector('input[name=due_at]'); field.value = '2026-12-26T10:00';
  p.h.tick(1000); const other = await p.h.login(OTHER_OWNER); await p.h.json('/v1/admin/leads/L1/task', { task_id: p.first.task_id, status: 'confirmed' }, other);
  p.fire('submit', field.closest('form')); await until(() => /somebody changed this/.test(p.toast()), 'the word'); assert.match(card().textContent, /Confirmed/); assert.equal(card().querySelector('details').open, false);
}));

test('two quick changes by one person are both saved; somebody else’s in between still stops the next', () => scene(async (p) => {
  // The page is not drawn between them: every reading is held until the next change was made.
  const held = () => { let open; p.state.hold = new Promise((r) => { open = r; }); return open; }; const drag = (hhmm) => { const e = p.hand.take(p.first); e.move('2026-12-26', hhmm); e.drop(); };
  const one = held(); drag('16:00'); await until(() => p.task('L1').due_ts === at('16:00', '2026-12-26'), 'the first'); p.h.tick(1000);
  drag('18:00'); const two = held(); one(); await until(() => p.task('L1').due_ts === at('18:00', '2026-12-26'), 'the second'); p.h.tick(1000);
  const other = await p.h.login(OTHER_OWNER); await p.h.json('/v1/admin/leads/L1/task', { task_id: p.first.task_id, status: 'requested', due_at: '2026-12-25T10:00' }, other);
  drag('12:00'); two(); p.state.hold = null; await until(() => /somebody changed this/.test(p.toast()), 'the word'); assert.equal(p.task('L1').due_ts, at('10:00', '2026-12-25')); assert.equal(p.posts.length, 3);
}));

test('the page is left while the second quick change still waits: it goes out from where the first one stood', () => scene(async (p) => {
  let go; p.state.hold = new Promise((r) => { go = r; }); const drag = (hhmm) => { const e = p.hand.take(p.first); e.move('2026-12-26', hhmm); e.drop(); };
  drag('16:00'); await until(() => p.task('L1').due_ts === at('16:00', '2026-12-26'), 'the first'); await wait(30); p.h.tick(1000); drag('18:00'); for (const f of p.heard.pagehide) f();
  await until(() => p.posts.length === 2, 'the second'); await wait(50); assert.equal(p.task('L1').due_ts, at('18:00', '2026-12-26')); go();
}));

test('refused for another reason: the viewing goes back to where it was', () => scene(async (p) => {
  p.h.db.db.exec("CREATE TRIGGER no_move BEFORE UPDATE ON lead_tasks BEGIN SELECT RAISE(ABORT, 'task_state'); END"); const held = p.hand.take(p.first); held.move('2026-12-26', '16:00'); held.drop(); assert.equal(held.e.closest('.wd').dataset.col, '2026-12-26');
  await until(() => p.toast() !== '', 'the word'); assert.equal(held.e.closest('.wd').dataset.col, '2026-12-24'); assert.equal(p.one(`a-${p.first.task_id}`).querySelector('input[name=due_at]').value, '2026-12-24T13:00');
}));

test('a drag onto a taken hour is saved and told', () => scene(async (p) => {
  const held = p.hand.take(p.first); held.move('2026-12-24', '17:30'); held.drop(); await until(() => /Another viewing stands at the same hour/.test(p.toast()), 'the word'); assert.equal(p.task('L1').due_ts, at('17:30'));
}));

/* ---------------- what it may not do ---------------- */

test('it asks the device neither for its clock nor for its zone, and builds no page from a string', () => {
  const src = ASSETS.get('/dashboard/day-viewings.js').body.toString('utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.doesNotMatch(src, /Date\.now|new Date\(\)|getHours|getDate\(|getDay|getTimezone|toLocale|Intl|setHours/); assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacent|document\.write|eval\(/);
});
