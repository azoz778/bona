// Property posts three a week (owner 2026-12-08: Sun, Tue, Thu Riyadh; videos take Mon, Wed, Sat
// later; Friday rests). The policy's `days` is the one cadence for Instagram, Facebook, TikTok and
// LinkedIn: an off day stops every publisher before its lock, its journal or ledger, the catalogue
// and any network call, and Uptime Kuma hears `up`, not a missed post. Fixed dates and fixtures
// only; nothing here reads the listings.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../social/lib/daily-pack.mjs';
import { policyRules, STRICT_RULES, WEEKDAYS, riyadhWeekday, riyadhDayName, isPostingDay } from '../social/lib/property-daily.mjs';
import { propertyDaily } from '../social/property-publish.mjs';
import { heartbeatFor } from '../social/lib/heartbeat.mjs';
import { ledgerPath, lockPath } from '../social/lib/browser-daily.mjs';
import { run, browserBeat } from '../social/browser-publish.mjs';

const SUN = new Date('2026-12-13T17:30:00Z'); // 20:30 Riyadh, Sunday
const MON = new Date('2026-12-14T17:30:00Z'); // 20:30 Riyadh, Monday
const at = (date, hhmm) => new Date(`${date}T${hhmm}:00+03:00`); // Riyadh wall clock
const DAYS = ['sun', 'tue', 'thu'];
const advertiser = { name: { ar: 'المعلن التجريبي', en: 'Fixture advertiser' }, fal: '1100000000', phone: '+966500000000' };
const quiet = () => {};
const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('policyRules(): `days` is a non-empty, duplicate-free subset of sun…sat; missing means every day', () => {
  assert.deepEqual([...STRICT_RULES.days], [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...policyRules({}, SUN).days], [0, 1, 2, 3, 4, 5, 6], 'no `days`: all seven, so every existing fixture keeps its meaning');
  assert.deepEqual({ ...policyRules({}, SUN) }, { ...STRICT_RULES });
  assert.deepEqual([...policyRules({ days: DAYS }, SUN).days], [0, 2, 4]);
  assert.deepEqual([...policyRules({ days: ['thu', 'sun', 'tue'] }, SUN).days], [0, 2, 4], 'order does not matter');
  assert.deepEqual([...policyRules({ days: [...WEEKDAYS] }, SUN).days], [0, 1, 2, 3, 4, 5, 6]);
  assert.ok(Object.isFrozen(policyRules({ days: DAYS }, SUN).days));
  for (const days of [[], ['sunday'], ['Sun'], ['sun', 'sun'], ['sun', 'tue', 'sun'], 'sun,tue,thu', 'sun', 3, { sun: true }, [0, 2, 4], [null]])
    assert.throws(() => policyRules({ days }, SUN), /Invalid days in the property policy/, JSON.stringify(days));
});

test('riyadhWeekday(): the weekday of the Riyadh date, turning at Riyadh midnight (21:00Z)', () => {
  assert.equal(riyadhWeekday(new Date('2026-12-13T20:59:59Z')), 0, 'Sun 23:59:59 Riyadh');
  assert.equal(riyadhWeekday(new Date('2026-12-13T21:00:00Z')), 1, 'Mon 00:00 Riyadh');
  assert.equal(riyadhWeekday(new Date('2026-12-12T21:00:00Z')), 0, 'Sun 00:00 Riyadh is still Saturday in UTC');
  assert.equal(riyadhDayName(new Date('2026-12-13T21:00:00Z')), 'Mon');
  const rules = policyRules({ days: DAYS }, SUN);
  const week = ['13', '14', '15', '16', '17', '18', '19'].map(d => isPostingDay(rules, new Date(`2026-12-${d}T17:30:00Z`)));
  assert.deepEqual(week, [true, false, true, false, true, false, false], 'Sun–Sat 13–19 Dec 2026');
  assert.equal(isPostingDay(policyRules({}, SUN), MON), true, 'no `days`: every day');
});

test('the committed policy posts properties on Sun, Tue and Thu, with the owner decision beside it', () => {
  const policy = JSON.parse(fs.readFileSync(path.join(ROOT, 'marketing/daily/property-policy.json'), 'utf8'));
  assert.deepEqual(policy.days, DAYS);
  assert.match(policy.daysNote, /^Owner 2026-12-08: .*Sun, Tue, Thu.*Friday rests/);
  assert.deepEqual([...policyRules(policy, SUN).days], [0, 2, 4]);
});

// ------------------------------------------------------------------ Instagram / Facebook: propertyDaily()
function dailyRoot(days = DAYS) {
  const dir = tmp('bona-cadence-'), root = path.join(dir, 'repo'), data = path.join(dir, 'data');
  fs.mkdirSync(path.join(root, 'marketing/daily'), { recursive: true });
  fs.writeFileSync(path.join(root, 'marketing/daily/property-policy.json'), JSON.stringify({ version: 1, mode: 'property-photography', time: '20:30', timezone: 'Asia/Riyadh',
    ...(days ? { days } : {}), repeatDays: 14, catalogueUrl: 'https://bona-real-estate.com/social-catalogue.json', channels: ['instagram', 'facebook'] }));
  fs.writeFileSync(path.join(root, 'marketing/daily/property-reviews.json'), '{}\n');
  return { dir, root, data, env: { BONA_DATA: data } };
}

test('propertyDaily(): an off day returns off-day before the lock, the journal, the catalogue or any network call', async t => {
  const f = dailyRoot();
  try {
    const logs = t.mock.method(console, 'log', () => {});
    const fetched = [];
    const fetchImpl = async url => { fetched.push(url); throw new Error('no network on an off day'); };
    for (const channel of ['instagram', 'facebook']) {
      assert.deepEqual(await propertyDaily(channel, { dry: true, now: MON, root: f.root, env: f.env, fetchImpl }), { status: 'off-day' });
      const live = await propertyDaily(channel, { now: MON, clock: () => MON, root: f.root, env: f.env, fetchImpl,
        legacyTimersDisabled: () => { throw new Error('not reached on an off day'); } });
      assert.deepEqual(live, { status: 'off-day' }, `${channel} live run`);
    }
    assert.deepEqual(fetched, [], 'no network call');
    assert.equal(fs.existsSync(f.data), false, 'no data directory: no lock, no journal, no alert');
    assert.ok(logs.mock.calls.some(c => c.arguments[0] === 'Not a property day (Riyadh Mon); no post'));
    // The slot check still comes first: 10:00 on an off day is "Outside daily slot".
    assert.deepEqual(await propertyDaily('instagram', { dry: true, now: at('2026-12-14', '10:00'), root: f.root, env: f.env, fetchImpl }), { status: 'not-due' });
    assert.ok(logs.mock.calls.some(c => /^Outside daily slot/.test(c.arguments[0])));
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('propertyDaily(): a property day reaches the catalogue as before; a policy without `days` posts every day', async t => {
  t.mock.method(console, 'log', () => {});
  for (const [days, now] of [[DAYS, SUN], [null, MON]]) {
    const f = dailyRoot(days);
    try {
      const fetched = [];
      const fetchImpl = async url => { fetched.push(url); return Response.json({ version: 1, generatedAt: '2026-12-13T06:00:00Z', advertiser, listings: [] }); };
      const result = await propertyDaily('instagram', { dry: true, now, root: f.root, env: f.env, fetchImpl });
      assert.equal(result.status, 'skipped-no-eligible-property', JSON.stringify(days));
      assert.deepEqual(fetched, ['https://bona-real-estate.com/social-catalogue.json']);
    } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
  }
});

// ------------------------------------------------------------------ Uptime Kuma
test('heartbeat: an off day pushes up, at the 22:30 and 22:45 Instagram/Facebook runs and at the browser channels\' last runs', () => {
  for (const hhmm of ['20:30', '22:30', '22:45']) assert.deepEqual(heartbeatFor({ status: 'off-day', now: at('2026-12-14', hhmm) }), { status: 'up', msg: 'off-day' }, hhmm);
  assert.deepEqual(heartbeatFor({ status: 'off-day', now: at('2026-12-14', '22:45'), last: true }), { status: 'up', msg: 'off-day' }, 'even when it was the day\'s last run');
  assert.equal(heartbeatFor({ status: 'off-day', now: at('2026-12-14', '22:45'), dry: true }), null);
  assert.deepEqual(browserBeat('tiktok', { result: { status: 'off-day' }, now: at('2026-12-14', '22:45'), end: at('2026-12-14', '22:45') }), { status: 'up', msg: 'off-day' });
  assert.deepEqual(browserBeat('tiktok', { result: { status: 'off-day' }, now: at('2026-12-14', '21:45'), end: at('2026-12-14', '21:46') }), { status: 'up', msg: 'off-day' });
  assert.deepEqual(browserBeat('linkedin', { result: { status: 'off-day' }, now: at('2026-12-16', '10:30'), end: at('2026-12-16', '10:31') }), { status: 'up', msg: 'off-day' });
  assert.equal(browserBeat('tiktok', { result: { status: 'off-day' }, now: at('2026-12-14', '22:45'), dry: true }), null);
  // Property days are unchanged: the last run with no post is still down.
  assert.equal(heartbeatFor({ status: 'skipped-no-eligible-property', now: at('2026-12-13', '22:30') }).status, 'down');
  assert.equal(browserBeat('tiktok', { result: { status: 'skipped-nothing-eligible' }, now: at('2026-12-13', '22:45'), end: at('2026-12-13', '22:46') }).status, 'down');
});

// ------------------------------------------------------------------ TikTok / LinkedIn: browser-publish run()
function browserSandbox() {
  const dir = tmp('bona-cadence-browser-'), root = path.join(dir, 'repo'), data = path.join(dir, 'data');
  fs.mkdirSync(path.join(root, 'marketing/daily'), { recursive: true });
  fs.writeFileSync(path.join(root, 'marketing/daily/property-policy.json'), JSON.stringify({ days: DAYS, repeatDays: 14, countries: ['SA'], categories: ['buy', 'rent', 'off-plan'],
    renders: 'off-plan-only', reviewValidDays: 90, adLicence: { requirement: 'waived', by: 'owner', on: '2026-10-05' } }));
  fs.writeFileSync(path.join(root, 'marketing/daily/property-reviews.json'), '{}\n');
  fs.writeFileSync(path.join(root, 'marketing/daily/content.json'), '[]\n');
  return { dir, root, data, env: { BONA_DATA: data } };
}
/** Fake deps: the catalogue answers with no listings; anything that would render or open the browser fails the test. */
function fakeDeps() {
  const calls = [];
  const never = name => () => { calls.push(name); throw new Error(`${name} must not run`); };
  return { calls, d: {
    fal: '1100313556',
    catalogue: async () => { calls.push('catalogue'); return { listings: [], advertiser }; },
    downloadReviewedPhotos: never('download'),
    media: { propertyReel: never('reel'), linkedinPropertyImages: never('li-encode'), educationReel: never('edu-reel'), linkedinEducationImages: never('li-edu') },
    cdp: { stageForUpload: never('stage'), unstage: () => {}, withTab: never('tab') },
    sites: {},
  } };
}

test('browser run(): an off day posts nothing on TikTok or LinkedIn (no lock, no ledger line, no catalogue); --any-time still runs', async () => {
  const sb = browserSandbox();
  try {
    const offDays = [['tiktok', '2026-12-14', '21:45'], ['tiktok', '2026-12-16', '22:45'], ['tiktok', '2026-12-18', '21:45'], ['tiktok', '2026-12-19', '22:15'],
      ['linkedin', '2026-12-14', '09:30'], ['linkedin', '2026-12-16', '10:30']];
    for (const [channel, date, hhmm] of offDays) {
      const { d, calls } = fakeDeps(), lines = [], now = at(date, hhmm);
      const r = await run(channel, { env: sb.env, root: sb.root, now, clock: () => now, log: s => lines.push(s) }, d);
      assert.deepEqual(r, { status: 'off-day' }, `${channel} ${date}`);
      assert.deepEqual(calls, [], `${channel} ${date}: no catalogue, render or browser`);
      assert.match(lines.join('\n'), new RegExp(`^${channel}: not a property day \\(Riyadh (Mon|Wed|Fri|Sat)\\); no post$`, 'm'));
      // No education fallback on an off day, and a dry or render-only run says the same.
      for (const extra of [{ kind: 'education' }, { dry: true }, { renderOnly: true }])
        assert.equal((await run(channel, { env: sb.env, root: sb.root, now, clock: () => now, log: quiet, ...extra }, d)).status, 'off-day', JSON.stringify(extra));
    }
    assert.equal(fs.existsSync(lockPath(sb.data, 'tiktok')), false, 'no lock taken');
    assert.equal(fs.existsSync(ledgerPath(sb.data, 'tiktok')), false, 'no ledger line');
    assert.equal(fs.existsSync(sb.data), false, 'nothing written under the data directory');
    // LinkedIn's own Sun–Thu rule still decides Friday and Saturday (outside its days: not-due, as before).
    assert.equal((await run('linkedin', { env: sb.env, root: sb.root, now: at('2026-12-18', '09:30'), log: quiet }, fakeDeps().d)).status, 'not-due');

    // --any-time ignores the day as it ignores the window: the run reaches the catalogue.
    const any = fakeDeps(), mon = at('2026-12-14', '21:45');
    const r = await run('tiktok', { env: sb.env, root: sb.root, now: mon, clock: () => mon, log: quiet, anyTime: true, dry: true, kind: 'property' }, any.d);
    assert.equal(r.status, 'skipped-nothing-eligible');
    assert.deepEqual(any.calls, ['catalogue']);
  } finally { fs.rmSync(sb.dir, { recursive: true, force: true }); }
});

test('browser run(): Sun, Tue and Thu are property days on both channels, as before', async () => {
  const sb = browserSandbox();
  try {
    for (const [channel, date, hhmm] of [['tiktok', '2026-12-13', '21:45'], ['tiktok', '2026-12-15', '22:15'], ['tiktok', '2026-12-17', '22:45'],
      ['linkedin', '2026-12-13', '09:30'], ['linkedin', '2026-12-15', '10:00'], ['linkedin', '2026-12-17', '10:30']]) {
      const { d, calls } = fakeDeps(), now = at(date, hhmm);
      const r = await run(channel, { env: sb.env, root: sb.root, now, clock: () => now, log: quiet, dry: true, kind: 'property' }, d);
      assert.equal(r.status, 'skipped-nothing-eligible', `${channel} ${date}`);
      assert.deepEqual(calls, ['catalogue'], `${channel} ${date}`);
    }
  } finally { fs.rmSync(sb.dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ daily-publish.mjs, as the timer runs it
test('daily-publish.mjs on an off day (committed policy): "Not a property day", exit 0, no network call', () => {
  const home = tmp('bona-cadence-home-');
  // Any fetch in the child process (catalogue, Graph, heartbeat) ends it with status 9.
  const noNetwork = 'data:text/javascript,globalThis.fetch=async()=>{process.stderr.write("NETWORK CALL\\n");process.exit(9)}';
  try {
    for (const channel of ['instagram', 'facebook']) {
      const r = spawnSync(process.execPath, ['--import', noNetwork, path.join(ROOT, 'scripts/social/daily-publish.mjs'), channel, '--dry-run'],
        { cwd: home, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, BONA_DATA: path.join(home, 'data'), BONA_DAILY_TEST_NOW: '2026-12-14T17:30:00Z' } });
      assert.equal(r.status, 0, `${channel}: ${r.stderr}`);
      assert.match(r.stdout, /^Not a property day \(Riyadh Mon\); no post$/m, channel);
      assert.doesNotMatch(r.stdout + r.stderr, /NETWORK CALL|reviewed daily pack|Ready after/, channel);
    }
    assert.deepEqual(fs.readdirSync(path.join(home, 'data', 'daily')), [], 'nothing recorded');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
