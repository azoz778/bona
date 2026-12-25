/**
 * day.js, which draws the parts of a page again, on the pages the server really makes, against the real routes: the board with a card in the
 * hand (day-pipeline.js beside it), and one client with folds and a note. Each script has its own tests; here only what they owe the page.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { STAGES } from '../lib/db.mjs';
import { withDay, OWNER, HOUR, NOW } from './helpers/day-harness.mjs';
import { addTask, tasksForLead, updateTask } from '../lib/lead-tasks.mjs';
import { open, until, wait } from './helpers/day-page.mjs';

async function board(h, cookie) {
  const p = await open(h, cookie, '/dashboard/day/pipeline', ['day.js', 'day-pipeline.js']);
  const { root, one, fire } = p;
  one('board').rect = { left: 0, right: 1600, top: 0, bottom: 600, width: 1600, height: 600 };
  one('board').dispatchEvent = (e) => fire(e.type, one('board'));
  const cardOf = (id) => root.querySelectorAll('.card').find((c) => c.dataset.lead === id && !c.classList.contains('ghost'));
  const x = (stage) => STAGES.indexOf(stage) * 200 + 100; let card = null;
  return { ...p, cardOf, stageOf: (id) => cardOf(id)?.closest('.col')?.dataset.stage,
    take(id) { card = cardOf(id); fire('pointerdown', card, { clientX: 10, clientY: 10 }); fire('pointermove', card, { clientX: 30, clientY: 10 }); },
    drop(stage) { fire('pointermove', card, { clientX: x(stage), clientY: 40 }); fire('pointerup', card, { clientX: x(stage), clientY: 40 }); } };
}
const scene = (fn) => withDay(async (h) => {
  h.client('L1', { name: 'Tariq', stage: 'viewing', stage_ts: NOW - HOUR, first_reply_ts: NOW - HOUR, value_sar: 900_000 }); h.client('L2', { name: 'Maha', stage: 'viewing', stage_ts: NOW - HOUR, first_reply_ts: NOW - HOUR });
  await fn(h, await board(h, await h.login(OWNER)));
});

test('a second card is in the hand when the answer to the first one is drawn: it stays in the hand, and both moves are saved', () => scene(async (h, p) => {
  let answer; p.state.hold = new Promise((r) => { answer = r; });
  p.take('L1'); p.drop('offer'); await until(() => p.posts.length === 1, 'the first move');
  p.take('L2'); const held = p.cardOf('L2');
  answer(); await until(() => /Offer/.test(p.toast()), 'the word on the first move');
  assert.equal(held.isConnected, true, 'the board is not drawn over the hand');
  p.drop('contacted'); await until(() => p.posts.length === 2, 'the second move');
  await until(() => p.stageOf('L1') === 'offer' && p.stageOf('L2') === 'contacted', 'both cards in their new columns');
  assert.equal(h.db.getLead('L1').stage, 'offer'); assert.equal(h.db.getLead('L2').stage, 'contacted'); assert.deepEqual(p.went, []);
}));

test('the value that Move itself filled in is nobody’s typing: once the panel is closed, a page whose sign-in has ended opens the login', () => scene(async (h, p) => {
  p.click(p.one('mv-L1')); p.click(p.one('mover').querySelector('[data-won]')); assert.equal(p.one('mover').querySelector('input[name=value_sar]').value, '900000');
  p.state.signedOut = true;
  await p.api.redraw(); assert.deepEqual(p.went, [], 'not under an open panel');
  p.click(p.one('mover').querySelectorAll('button').find((b) => b.hasAttribute('data-close')));
  await p.api.redraw(); await until(() => p.went.length > 0, 'the login');
  assert.deepEqual(p.went, ['reload']);
}));

/* ---------------- one client ---------------- */

const client = (fn, more = () => {}) => withDay(async (h) => {
  h.team.setSetting('dashboard_look', 'new'); h.client('L1', { name: 'Tariq', stage: 'viewing', stage_ts: NOW - HOUR, first_reply_ts: NOW - HOUR });
  const over = addTask(h.db, { leadId: 'L1', kind: 'followup', details: { note: 'Send the plan' }, now: NOW - HOUR }); updateTask(h.db, { leadId: 'L1', taskId: over.task_id, status: 'done', actor: 'x', now: NOW }); more(h);
  const p = await open(h, await h.login(OWNER), '/dashboard/day/clients/L1', ['day.js']);
  const form = (what) => p.root.querySelectorAll('form').find((f) => f.getAttribute('action').endsWith(what));
  const type = (words) => { const box = form('/note').querySelector('textarea'); box.value = words; p.fire('input', box); return box; };
  const save = (what) => p.click(form(what).querySelectorAll('button').at(-1));
  await fn({ ...p, h, form, type, save, history: () => p.one('history').textContent });
});

test('a fold somebody opened is open after the page was drawn again; a new line above it changes nothing', () => client(async (p) => {
  for (const id of ['past', 'source']) p.one(id).open = true;
  const old = p.one('past');
  p.h.db.addTouchpoint({ lead_id: 'L1', ts: NOW, channel: 'whatsapp', event_type: 'inbound_message' });
  await p.api.redraw();
  assert.notEqual(p.one('past'), old, 'drawn again'); assert.match(p.history(), /Wrote on WhatsApp/);
  assert.deepEqual(['past', 'source'].map((id) => p.one(id).open), [true, true]);
}));

test('while a note is half typed the other parts of the page are drawn, and the note stays', () => client(async (p) => {
  const box = p.type('Half a no');
  const panel = p.form('/stage').closest('details'); panel.open = true; p.fire('toggle', panel);
  p.form('/stage').querySelectorAll('option').forEach((o) => o.removeAttribute('selected')); Object.defineProperty(p.form('/stage').querySelector('select'), 'value', { value: 'offer' });
  p.save('/stage'); await until(() => /Stage saved/.test(p.toast()), 'the word on the stage');
  assert.match(p.one('line').textContent, /Offer/); assert.equal(p.root.querySelectorAll('[aria-current=step]').at(0)?.textContent, 'Offer');
  assert.equal(p.form('/stage').closest('details').open, false, 'a new panel with a live button');
  assert.equal(p.form('/note').querySelector('textarea'), box); assert.equal(box.value, 'Half a no');
}));

test('two notes one after the other: the saved one leaves the box, what was typed meanwhile stays, and the button lives', () => client(async (p) => {
  const box = p.type('First note'); p.save('/note');
  box.value = 'First note and more'; p.fire('input', box);
  await until(() => /Note saved/.test(p.toast()), 'the word on the note');
  assert.equal(p.form('/note').querySelector('textarea').value, 'First note and more'); assert.equal(p.form('/note').querySelector('button').disabled, false);
  p.type('Second note'); p.save('/note'); await until(() => /Second note/.test(p.history()), 'the second note in the history');
  assert.equal(p.form('/note').querySelector('textarea').value, ''); assert.deepEqual(p.posts.map((x) => x.note), ['First note', 'Second note']);
}));

test('a half-typed note does not make every change of the focus read the page again; once it is gone the page is drawn', () => client(async (p) => {
  p.type('Half a no'); await p.api.redraw(); const once = p.state.readings; assert.equal(once, 1);
  for (let i = 0; i < 5; i += 1) { p.fire('focusout', p.root); await wait(15); }
  assert.equal(p.state.readings, once);
  p.type(''); await until(() => p.state.readings === once + 1, 'the reading that was owed');
}));

test('another form pressed after the sign-in ended does not take a half-typed note away: the page stays, says it, and the button lives', () => client(async (p) => {
  const box = p.type('Half a no'); p.state.signedOut = true; p.save('/stage'); await until(() => /signed out/.test(p.toast()), 'the word on the sign-in');
  assert.deepEqual(p.went, []); assert.equal(box.value, 'Half a no'); assert.equal(p.form('/stage').querySelectorAll('button').at(-1).disabled, false);
}));

test('without words on the page a lapsed sign-in opens the login at once', () => client(async (p) => {
  p.state.signedOut = true; p.save('/stage'); await until(() => p.went.length > 0, 'the login'); assert.deepEqual(p.went, ['/dashboard/login']);
}));

test('leaving with a half-typed note is asked about, and without one it is not', () => client(async (p) => {
  const leave = () => { const e = p.fire('beforeunload', p.root); return e.defaultPrevented; };
  assert.equal(leave(), false); p.type('Half a no'); assert.equal(leave(), true); p.type(''); assert.equal(leave(), false);
}));

test('a note saved after the sign-in ended is not lost: the page says so and stays', () => client(async (p) => {
  const box = p.type('A long note'); p.state.signedOut = true; p.save('/note');
  await until(() => /signed out/.test(p.toast()), 'the word on the sign-in');
  assert.equal(box.value, 'A long note'); assert.equal(p.form('/note').querySelector('button').disabled, false); assert.deepEqual(p.went, []);
  assert.equal(p.root.querySelector('[data-toast]').querySelector('a').href, '/dashboard/login');
}));

test('the sign-in ended, and a note is saved right after another button: the note stays on the page, no login opens over it', () => client(async (p) => {
  p.type('Half a page of words'); p.state.signedOut = true; const other = p.root.querySelectorAll('form').find((f) => f.hasAttribute('data-day') && !f.getAttribute('action').endsWith('/note'));
  p.fire('submit', other); p.save('/note'); await until(() => /signed out/.test(p.toast()), 'the word'); await wait(50); assert.deepEqual(p.went, []); assert.equal(p.form('/note').querySelector('textarea').value, 'Half a page of words');
}));

/** Two saves in one line: the first is answered, then the sign-in ends, so the note behind it is not saved; then the person is signed in again. */
async function lapsed(p, first) {
  p.type('A note'); p.fire('submit', first); p.save('/note'); for (let i = 0; i < 1000 && !p.posts.length; i += 1) await Promise.resolve();
  assert.equal(p.posts.length, 1); p.state.signedOut = true; await until(() => /signed out/.test(p.toast()), 'the word'); p.state.signedOut = false;
}
test('a refusal before the sign-in ended is not said again at a later save', () => client(async (p) => {
  const bad = p.root.querySelectorAll('form').find((f) => f.hasAttribute('data-day') && f.getAttribute('action').endsWith('/task') && f.querySelector('input[name=due_at]')); bad.querySelector('input[name=due_at]').value = '2026-02-30T10:00';
  await lapsed(p, bad); p.save('/note'); await until(() => !/signed out/.test(p.toast()), 'its word'); await wait(50); assert.doesNotMatch(p.toast(), /Not saved/);
}));

test('nor is what an earlier save had to add', () => client(async (p) => {
  await lapsed(p, p.root.querySelectorAll('form').find((f) => f.hasAttribute('data-day') && f.querySelector('input[name=status]')?.value === 'confirmed'));
  assert.equal(tasksForLead(p.h.db, 'L1').find((x) => x.kind === 'viewing').status, 'confirmed'); p.save('/note'); await until(() => !/signed out/.test(p.toast()), 'its word'); await wait(50); assert.doesNotMatch(p.toast(), /same hour/);
}, (h) => { h.client('L9', { name: 'Rana' }); for (const leadId of ['L1', 'L9']) addTask(h.db, { leadId, kind: 'viewing', dueTs: NOW + 3 * HOUR, now: NOW }); }));
