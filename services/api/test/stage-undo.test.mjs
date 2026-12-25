/**
 * Undo of a stage move from the dashboard (2026-12-24 daybook design, page Pipeline): a move waits a minute in the queue before the
 * ad platforms hear of it, and inside that minute Undo leaves everything as it was before the move.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withDay, OWNER, STAFF, NOW, DAY } from './helpers/day-harness.mjs';
import { STAGE_HOLD_MS } from '../lib/fanout.mjs';

const stageUrl = (id) => `/v1/admin/leads/${id}/stage`;
const queue = (h) => h.db.db.prepare('SELECT f.event_id, f.dest, f.status, f.last_error, f.next_at, f.ts FROM fanout f ORDER BY f.rowid').all().map((r) => ({ ...r }));
const lead = (h, id) => { const { stage, stage_ts, value_sar } = h.db.getLead(id); return { stage, stage_ts, value_sar }; };
const history = (h, id) => h.db.stageHistory(id).map((r) => r.stage);
const audited = (h) => h.db.db.prepare("SELECT target, meta FROM audit_log WHERE action IN ('stage','stage_undo') ORDER BY rowid").all().map((r) => [r.target, JSON.parse(r.meta)]);

test('a move keeps its own time on the event and is due to the ad platforms a minute later, in the store', () => withDay(async (h) => {
  h.client('L1', { stage: 'contacted' });
  const res = await h.json(stageUrl('L1'), { stage: 'won' }, await h.login(OWNER));
  assert.equal(res.status, 200);
  const { event_id: id, dests } = await res.json();
  assert.deepEqual(dests, ['meta', 'ga4', 'snap']);
  assert.equal(h.db.getEvent(id).ts, NOW);
  assert.equal(STAGE_HOLD_MS, 60_000);
  assert.deepEqual(queue(h).map((r) => [r.event_id, r.dest, r.status, r.next_at, r.ts]), ['meta', 'ga4', 'snap'].map((d) => [id, d, 'pending', NOW + 60_000, NOW]));
  assert.equal(h.db.dueFanout(NOW + 59_999).length, 0);
  assert.equal(h.db.dueFanout(NOW + 60_000).length, 3);
}));

test('Undo inside the minute: stage, its date, the value and the history are as before, nothing is left to send, and the log has both', () => withDay(async (h) => {
  h.client('L1', { stage: 'viewing', stage_ts: NOW - 5 * DAY, value_sar: 900_000 });
  h.db.setStage('L1', 'viewing', { actor: 'x', now: NOW - 5 * DAY });
  const owner = await h.login(OWNER);
  const before = lead(h, 'L1');
  const { event_id: id } = await (await h.json(stageUrl('L1'), { stage: 'won', value_sar: '3150000' }, owner)).json();
  assert.deepEqual(lead(h, 'L1'), { stage: 'won', stage_ts: NOW, value_sar: 3_150_000 });
  h.tick(20_000);
  const back = await h.json(stageUrl('L1'), { stage: 'won', value_sar: '3150000', undo: '1' }, owner);
  assert.equal(back.status, 200);
  const said = await back.json();
  assert.equal(said.ok, true); assert.equal(said.undone, true); assert.equal(said.lead.stage, 'viewing'); assert.deepEqual(said.dests, []);
  assert.deepEqual(lead(h, 'L1'), before);
  assert.deepEqual(history(h, 'L1'), ['viewing'], 'no second "viewing": the Desk counts viewings by day from this table');
  assert.deepEqual([...new Set(queue(h).map((r) => `${r.status} ${r.last_error}`))], ['skipped undone']);
  assert.equal(h.db.getEvent(id), null, 'the journey does not tell of a move that did not happen');
  assert.deepEqual(audited(h), [['L1', { stage: 'won' }], ['L1', { stage: 'viewing', from: 'won' }]]);
}));

test('Undo takes back a value that was not there before', () => withDay(async (h) => {
  h.client('L1', { stage: 'offer', value_sar: null });
  const owner = await h.login(OWNER);
  await h.json(stageUrl('L1'), { stage: 'won', value_sar: '100' }, owner);
  assert.equal((await h.json(stageUrl('L1'), { stage: 'won', undo: '1' }, owner)).status, 200);
  assert.equal(h.db.getLead('L1').value_sar, null);
}));

test('an old Undo does not take back a later correction of the value by the same person', () => withDay(async (h) => {
  h.client('L1', { stage: 'offer' });
  const owner = await h.login(OWNER);
  const first = { from: 'offer', stage: 'won', value_sar: '100' };
  await h.json(stageUrl('L1'), first, owner); await h.json(stageUrl('L1'), { stage: 'won', value_sar: '200' }, owner);
  assert.equal((await h.json(stageUrl('L1'), { ...first, undo: '1' }, owner)).status, 409);
  assert.deepEqual([h.db.getLead('L1').stage, h.db.getLead('L1').value_sar], ['won', 200]);
}));

test('Undo is refused in words, and changes nothing: too late, already sent, moved again, somebody else, twice, nothing to undo', () => withDay(async (h) => {
  const owner = await h.login(OWNER);
  h.team.setSetting('dashboard_look', 'new');
  const staff = await h.login(STAFF);
  const refused = async (id, cookie, why) => {
    const was = [lead(h, id), history(h, id), queue(h)];
    const res = await h.json(stageUrl(id), { stage: 'won', undo: '1' }, cookie);
    assert.equal(res.status, 409, why); assert.deepEqual(await res.json(), { error: 'undo_late' }, why);
    assert.deepEqual([lead(h, id), history(h, id), queue(h)], was, why);
  };
  const move = async (id, cookie = owner) => { h.client(id, { stage: 'offer' }); assert.equal((await h.json(stageUrl(id), { stage: 'won' }, cookie)).status, 200); };

  h.client('NONE', { stage: 'won' }); await refused('NONE', owner, 'nothing to undo');
  await move('SENT'); h.db.markFanout(h.db.dueFanout(NOW + DAY).at(-1).event_id, 'ga4', { status: 'sent', attempts: 1 }); await refused('SENT', owner, 'a platform has it already');
  await move('ELSE', staff); await refused('ELSE', owner, 'another person’s move');
  await move('AGAIN'); h.db.setStage('AGAIN', 'lost', { actor: 'claude:x', now: NOW + 1 }); await refused('AGAIN', owner, 'moved again since');
  await move('TWICE'); assert.equal((await h.json(stageUrl('TWICE'), { stage: 'won', undo: '1' }, owner)).status, 200); await refused('TWICE', owner, 'only once');
  await move('LATE'); h.tick(60_000); await refused('LATE', owner, 'the minute is over');
}));

test('two people on one card: who saw an older stage is told, and nothing is written over', () => withDay(async (h) => {
  h.client('L1', { stage: 'viewing' });
  const owner = await h.login(OWNER);
  const res = await h.json(stageUrl('L1'), { stage: 'offer', from: 'contacted' }, owner);
  assert.equal(res.status, 409); assert.deepEqual(await res.json(), { error: 'moved_since', stage: 'viewing' });
  assert.equal(h.db.getLead('L1').stage, 'viewing'); assert.deepEqual(queue(h), []); assert.deepEqual(history(h, 'L1'), []);
  assert.equal((await h.json(stageUrl('L1'), { stage: 'offer', from: 'viewing' }, owner)).status, 200);
  assert.equal((await h.json(stageUrl('L1'), { stage: 'won' }, owner)).status, 200, 'a caller that sends no `from` still moves it');
}));

test('staff cannot undo or move a client outside the inbox', () => withDay(async (h) => {
  h.client('OUT', { stage: 'offer', inbox_state: null });
  assert.equal((await h.json(stageUrl('OUT'), { stage: 'won' }, await h.login(OWNER))).status, 200);
  assert.equal((await h.json(stageUrl('OUT'), { stage: 'won', undo: '1' }, await h.login(STAFF))).status, 404);
  assert.equal(h.db.getLead('OUT').stage, 'won');
}));

test('after an undo the same move counts again, once', () => withDay(async (h) => {
  h.client('L1', { stage: 'offer' });
  const owner = await h.login(OWNER);
  await h.json(stageUrl('L1'), { stage: 'won' }, owner);
  await h.json(stageUrl('L1'), { stage: 'won', undo: '1' }, owner);
  await h.json(stageUrl('L1'), { stage: 'won' }, owner);
  assert.deepEqual(queue(h).map((r) => r.status), ['skipped', 'skipped', 'skipped', 'pending', 'pending', 'pending']);
}));
