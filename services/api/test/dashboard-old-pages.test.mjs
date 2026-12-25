/**
 * The dashboard staff use today (the look `old`): every time on it is Riyadh's, and an old open tab cannot take a client back over
 * a newer move. The instant used here is half past ten in the evening in UTC: in Riyadh it is already the next day.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { leadsPage, leadDetailPage, spendPage, integrationsPage, riyadhClock, riyadhTime } from '../lib/dashboard/render.mjs';
import { threadPage } from '../lib/dashboard/render-inbox.mjs';
import { tiktokAccountsPage } from '../lib/dashboard/render-tiktok.mjs';
import { withDay, OWNER, STAFF, NOW, DAY, HOUR } from './helpers/day-harness.mjs';

const LATE = Date.parse('2026-12-24T22:30:00Z');
const RIYADH = '2026-12-25 01:30';
const UTC = '2026-12-24 22:30';
const words = (html) => html.replace(/<(style|head|script)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const LEAD = { lead_id: 'L1', name: 'Layan Bashir', phone_e164: '966500000101', stage: 'viewing', created: LATE, stage_ts: LATE, inbox_state: 'in' };

/** The page says the time `times` times on Riyadh's clock, never on UTC's, and names the clock. */
function onRiyadhClock(html, times, named = true) {
  const text = words(html);
  assert.equal(text.split(RIYADH).length - 1, times, text.slice(0, 1500));
  assert.ok(!text.includes(UTC), 'a UTC time is left');
  if (named) assert.ok(text.includes('Riyadh time'), 'the page does not say whose time it is');
}

test('a time on Riyadh’s clock, with and without its name; a missing or broken one stays a dash', () => {
  assert.equal(riyadhClock(LATE), RIYADH);
  assert.equal(riyadhTime(LATE), `${RIYADH} Riyadh time`);
  assert.equal(riyadhClock(String(LATE)), RIYADH, 'a number that came as text is not glued to the offset');
  for (const v of [null, undefined, '', 'soon', NaN, Infinity, 1e20]) { assert.equal(riyadhClock(v), '—', String(v)); assert.equal(riyadhTime(v), '—', String(v)); }
});

test('the list of leads: Created is Riyadh’s', () => {
  onRiyadhClock(leadsPage({ board: {}, counts: null, leads: [LEAD], total: 1, now: LATE + HOUR }), 1);
});

test('one lead: when it was created and every line of the journey are Riyadh’s', () => {
  onRiyadhClock(leadDetailPage({ lead: LEAD, journey: [{ ts: LATE, kind: 'stage' }, { ts: LATE, kind: 'note' }], now: LATE + HOUR }), 3);
});

test('spend: the latest imported row is Riyadh’s', () => {
  const roi = { coverage: { attributed: 0, total: 0, percent: 0 }, totals: { unknown_leads: 0 }, campaigns: [], spend_freshness: LATE };
  onRiyadhClock(spendPage({ roi, today: '2026-12-25' }), 1);
});

test('integrations: the last accepted event and the poller’s last run are Riyadh’s', () => {
  const page = (poller) => integrationsPage({ keys: [], fanout: null, retell: 'ok', poller, lastAccepted: { meta: { event_id: 'E1', ts: LATE } }, db: { ok: true } });
  onRiyadhClock(page({ lastRun: LATE, lag: 30_000, unmatched: 0 }), 2);
  onRiyadhClock(page({ lastRun: LATE, lag: null, unmatched: 0 }), 2);
  assert.doesNotMatch(page({ lastRun: null, lag: null, unmatched: 0 }), /1970/);
});

test('the chat: a message and a reply that is still on its way are Riyadh’s', () => {
  const html = threadPage({
    me: { user_id: 'U1', name: 'Owner', role: 'owner' }, lead: LEAD, users: [], sendId: 'S1', seenTs: LATE, seenRev: 1, sendingEnabled: true, canReply: true,
    messages: [{ key_id: 'K1', direction: 'in', sender_kind: 'client', text: 'hello', ts: LATE }],
    outbox: [{ send_id: 'S2', sender_kind: 'staff', user_id: 'U1', text: 'hi', status: 'sending', created: LATE }], now: LATE + HOUR,
  });
  onRiyadhClock(html, 2, false);
});

test('TikTok: both expiry times are Riyadh’s', () => {
  const state = { grantStored: true, openId: 'o', scopes: ['video.list'], expiresAt: LATE, refreshExpiresAt: LATE };
  onRiyadhClock(tiktokAccountsPage({ me: { role: 'owner' }, state }), 2);
});

/* ---------------- an old open tab ---------------- */

const stageForm = (html) => /<form[^>]*action="\/v1\/admin\/leads\/L1\/stage">([\s\S]*?)<\/form>/.exec(html)?.[1] ?? '';
/** What a browser sends when the person picks `stage` in the form as it was drawn. */
const sent = (form, stage) => ({ ...Object.fromEntries([...form.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)].map((m) => [m[1], m[2]])), stage, note: '' });
const open = async (h, cookie, q = '') => { const res = await h.get(`/dashboard/leads/L1${q}`, cookie); assert.equal(res.status, 200); return res.text(); };
const queued = (h) => h.db.db.prepare('SELECT COUNT(*) AS n FROM fanout').get().n;

test('a tab that was open before somebody else moved the client changes nothing, queues nothing, and says so', () => withDay(async (h) => {
  h.client('L1', { stage: 'contacted', stage_ts: NOW - DAY });
  const [owner, staff] = [await h.login(OWNER), await h.login(STAFF)];
  const oldTab = stageForm(await open(h, staff));
  assert.equal((await h.form('/v1/admin/leads/L1/stage', sent(stageForm(await open(h, owner)), 'offer'), owner)).headers.get('location'), '/dashboard/leads/L1?ok=stage');
  const before = [h.db.getLead('L1'), h.db.stageHistory('L1'), queued(h)];

  const res = await h.form('/v1/admin/leads/L1/stage', { ...sent(oldTab, 'qualified'), value_sar: '900000', note: 'from the old tab' }, staff);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/dashboard/leads/L1?error=moved_since');
  assert.deepEqual([h.db.getLead('L1'), h.db.stageHistory('L1'), queued(h)], before);

  const html = await open(h, staff, '?error=moved_since');
  const said = /<div class="err">([^<]*)<\/div>/.exec(html)?.[1] ?? '';
  assert.match(said, /^Not saved: .*stage changed after you opened the page/);
  assert.match(stageForm(html), /<option value="offer" selected>/, 'the form shows the stage of now');
  assert.equal((await h.form('/v1/admin/leads/L1/stage', sent(stageForm(html), 'qualified'), staff)).headers.get('location'), '/dashboard/leads/L1?ok=stage', 'from the fresh page it goes through');
  assert.equal(h.db.getLead('L1').stage, 'qualified');
}));

test('a value or a note alone is saved while the stage stands, and refused from a tab that shows an older stage', () => withDay(async (h) => {
  h.client('L1', { stage: 'offer' });
  const owner = await h.login(OWNER);
  const form = stageForm(await open(h, owner));
  assert.equal((await h.form('/v1/admin/leads/L1/stage', { ...sent(form, 'offer'), value_sar: '900000' }, owner)).headers.get('location'), '/dashboard/leads/L1?ok=stage');
  assert.equal(h.db.getLead('L1').value_sar, 900_000);
  h.db.setStage('L1', 'won', { actor: 'claude:x', now: NOW + 1 });
  assert.equal((await h.form('/v1/admin/leads/L1/stage', { ...sent(form, 'offer'), value_sar: '1' }, owner)).headers.get('location'), '/dashboard/leads/L1?error=moved_since');
  assert.deepEqual([h.db.getLead('L1').stage, h.db.getLead('L1').value_sar], ['won', 900_000]);
}));

test('the same form sent twice (a double tap) says it is saved, both times, and is written once', () => withDay(async (h) => {
  h.client('L1', { stage: 'contacted' });
  const owner = await h.login(OWNER);
  const fields = { ...sent(stageForm(await open(h, owner)), 'won'), value_sar: '900000', note: 'Signed today' };
  const twice = () => h.form('/v1/admin/leads/L1/stage', fields, owner).then((r) => r.headers.get('location'));
  assert.equal(await twice(), '/dashboard/leads/L1?ok=stage');
  const before = [h.db.getLead('L1'), h.db.stageHistory('L1'), queued(h)];
  assert.equal(await twice(), '/dashboard/leads/L1?ok=stage');
  assert.deepEqual([h.db.getLead('L1'), h.db.stageHistory('L1'), queued(h)], before);

  for (const [other, why] of [[{ note: 'Another note' }, 'a new note'], [{ value_sar: '1' }, 'another value'], [{ stage: 'lost' }, 'another stage']]) {
    assert.equal((await h.form('/v1/admin/leads/L1/stage', { ...fields, ...other }, owner)).headers.get('location'), '/dashboard/leads/L1?error=moved_since', `${why} is not lost in silence`);
    assert.deepEqual([h.db.getLead('L1'), h.db.stageHistory('L1'), queued(h)], before, why);
  }
}));
