import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, redacted, siteDefaults, siteNumbers, SITE_FILE } from '../lib/config.mjs';
import { DEFAULT_ORIGINS } from '../lib/cors.mjs';

/** A throwaway site.json with whatever shape the test needs. */
function siteFile(contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bona-site-'));
  const file = path.join(dir, 'site.json');
  fs.writeFileSync(file, typeof contents === 'string' ? contents : JSON.stringify(contents));
  return { file, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('both domains are read out of src/data/site.json, not written down a second time', () => {
  const { file, cleanup } = siteFile({ url: 'https://example.test/', concierge: { apiBase: 'https://api.example.test/' } });
  assert.deepEqual(siteDefaults(file), { siteUrl: 'https://example.test', publicApi: 'https://api.example.test' });
  cleanup();
});

test('the repo\'s own site.json is readable and carries both — this is the live default', () => {
  const live = siteDefaults();
  assert.equal(live.siteUrl, JSON.parse(fs.readFileSync(SITE_FILE, 'utf8')).url.replace(/\/+$/, ''));
  assert.match(live.siteUrl, /^https:\/\//);
  assert.match(live.publicApi, /^https:\/\//);
});

test('anything that is not an http(s) URL is not a domain, and falls through', () => {
  for (const bad of [{}, { url: 42 }, { url: 'bona-real-estate.com' }, { url: 'javascript:alert(1)' }, 'not json at all']) {
    const { file, cleanup } = siteFile(bad);
    assert.deepEqual(siteDefaults(file), { siteUrl: null, publicApi: null }, JSON.stringify(bad));
    cleanup();
  }
  assert.deepEqual(siteDefaults('/nonexistent/site.json'), { siteUrl: null, publicApi: null });
});

test('the environment still wins over site.json, and a literal is only the last resort', () => {
  const env = { BONA_SITE: 'https://staging.example.test/', BONA_PUBLIC_API: 'https://api.staging.example.test' };
  const cfg = loadConfig({ env, ids: {} });
  assert.equal(cfg.siteUrl, 'https://staging.example.test');
  assert.equal(cfg.publicApi, 'https://api.staging.example.test');
});

test('the site\'s own origin is always allowed, whatever the allowlist says', () => {
  // Browser routes are origin-checked fail-closed, so a domain move that outran
  // BONA_CORS_ORIGINS would 403 every event, every enquiry and the whole concierge.
  const cfg = loadConfig({ env: { BONA_SITE: 'https://brand-new.test', BONA_CORS_ORIGINS: 'https://somewhere.else' }, ids: {} });
  assert.deepEqual(cfg.origins, ['https://somewhere.else', 'https://brand-new.test']);

  const dflt = loadConfig({ env: {}, ids: {} });
  for (const o of DEFAULT_ORIGINS) assert.ok(dflt.origins.includes(o), o);
  assert.ok(dflt.origins.includes(siteDefaults().siteUrl));
  assert.equal(new Set(dflt.origins).size, dflt.origins.length, 'no duplicate origins');
});

test('the WhatsApp poller reads every 20 s by default, and the environment still wins', () => {
  // The inbox (2026-09-27 design §4.3, P2-11): a staff member waits at most one interval
  // to see a client's message. The VPS env file pins its own value, which still wins.
  assert.equal(loadConfig({ env: {}, ids: {} }).waPollMs, 20_000);
  assert.equal(loadConfig({ env: { BONA_WA_POLL_MS: '45000' }, ids: {} }).waPollMs, 45_000);
});

test('VAPID keys come from the env; the subject defaults to the site; redacted() says only whether keys exist', () => {
  const cfg = loadConfig({ env: { BONA_VAPID_PUBLIC: ' PUB ', BONA_VAPID_PRIVATE: 'PRIV' }, ids: {} });
  assert.equal(cfg.vapidPublic, 'PUB');
  assert.equal(cfg.vapidPrivate, 'PRIV');
  assert.equal(cfg.vapidSubject, cfg.siteUrl);
  assert.equal(loadConfig({ env: { BONA_VAPID_SUBJECT: 'mailto:ops@example.com' }, ids: {} }).vapidSubject, 'mailto:ops@example.com');
  const r = redacted(cfg);
  assert.equal(r.hasVapid, true);
  assert.doesNotMatch(JSON.stringify(r), /PUB|PRIV/);
  assert.equal(redacted(loadConfig({ env: {}, ids: {} })).hasVapid, false);
  assert.doesNotMatch(JSON.stringify(redacted(loadConfig({ env: { BONA_VAPID_PUBLIC: 'P', BONA_VAPID_PRIVATE: 'K', BONA_VAPID_SUBJECT: 'mailto:ops@example.com' }, ids: {} }))), /ops@example/);
  assert.equal(redacted(loadConfig({ env: { BONA_VAPID_PUBLIC: 'P' }, ids: {} })).hasVapid, false);
});

test('the WhatsApp chat agent id comes from the env, else ids.json, and never falls back to the site agent', () => {
  const base = { env: { BONA_RETELL_CHAT_AGENT_ID: 'agent_site_env' }, ids: { chatAgentId: 'agent_site', voiceAgentId: 'agent_voice' } };
  assert.equal(loadConfig(base).waChatAgentId, null, 'the web prompt must never answer WhatsApp');
  assert.equal(loadConfig({ ...base, ids: { ...base.ids, waChatAgentId: 'agent_wa' } }).waChatAgentId, 'agent_wa');
  assert.equal(loadConfig({ env: { BONA_RETELL_WA_CHAT_AGENT_ID: 'agent_env' }, ids: { waChatAgentId: 'agent_wa' } }).waChatAgentId, 'agent_env');
  const cfg = loadConfig({ env: { RETELL_API_KEY: 'secret' }, ids: { waChatAgentId: 'agent_wa' } });
  assert.equal(redacted(cfg).waChatAgentId, 'agent_wa');
  assert.doesNotMatch(JSON.stringify(redacted(cfg)), /secret/);
});

/* ---------------- the automation knobs (PLAN T04, DESIGN §5.2; brain/DESIGN-brain.md §2) ---------------- */

const cfgOf = (env) => loadConfig({ env, ids: {} });

test('BONA_WA_LINKED_AT parses an ISO instant with an offset; anything else is null (the strictest warm-up tier)', () => {
  assert.equal(cfgOf({ BONA_WA_LINKED_AT: '2026-11-26T05:25:00+03:00' }).waLinkedAt, Date.UTC(2026, 10, 26, 2, 25));
  assert.equal(cfgOf({ BONA_WA_LINKED_AT: '2026-11-26T02:25:00Z' }).waLinkedAt, Date.UTC(2026, 10, 26, 2, 25));
  assert.equal(cfgOf({ BONA_WA_LINKED_AT: '2026-11-26T05:25+03:00' }).waLinkedAt, Date.UTC(2026, 10, 26, 2, 25));
  assert.equal(cfgOf({ BONA_WA_LINKED_AT: '2026-11-26T05:25:00.250-01:30' }).waLinkedAt, Date.UTC(2026, 10, 26, 6, 55, 0, 250));
  assert.equal(cfgOf({ BONA_WA_LINKED_AT: ' 2026-11-26T05:25:00+03:00 ' }).waLinkedAt, Date.UTC(2026, 10, 26, 2, 25), 'surrounding blanks are trimmed');
  assert.equal(cfgOf({}).waLinkedAt, null, 'unset');
  for (const bad of [
    '', 'yes', '1795659900000', '2026-11-26', '2026-11-26T05:25:00', // no offset: local time would be a guess
    '2026-02-30T05:25:00+03:00', '2026-11-31T05:25:00+03:00', '2026-13-01T05:25:00+03:00', // no such day
    '2026-11-26T24:00:00+03:00', '2026-11-26T05:60:00+03:00', '2026-11-26T05:25:60+03:00',
    '2026-11-26T05:25:00+15:00', '2026-11-26T05:25:00+03:60', '2026-11-26 05:25:00+03:00', '2026-11-26T05:25:00+0300',
  ]) {
    assert.equal(cfgOf({ BONA_WA_LINKED_AT: bad }).waLinkedAt, null, JSON.stringify(bad));
  }
});

test('BONA_DANA_TURNS_MONTH_ALERT defaults to 1500 and takes only a positive whole number', () => {
  assert.equal(cfgOf({}).danaTurnsMonthAlert, 1500);
  assert.equal(cfgOf({ BONA_DANA_TURNS_MONTH_ALERT: '2000' }).danaTurnsMonthAlert, 2000);
  // Bona Reach: the need reads a plan may make (lib/reach/need.mjs), 200 unless set to a positive count.
  assert.equal(cfgOf({}).reachNeedPerRun, 200);
  assert.equal(cfgOf({ BONA_REACH_NEED_PER_RUN: '50' }).reachNeedPerRun, 50);
  assert.equal(cfgOf({ BONA_REACH_NEED_PER_RUN: '-3' }).reachNeedPerRun, 200);
  // Bona Reach test-numbers mode (lib/reach/index.mjs normalises them, and a list of nothing valid writes to nobody).
  assert.equal(cfgOf({}).reachTestPhones, null);
  // Present at all is test mode (PR 134 r1): empty or only commas is a list of nobody, never the live TK list.
  assert.deepEqual(cfgOf({ BONA_REACH_TEST_PHONES: ' , ' }).reachTestPhones, []);
  assert.deepEqual(cfgOf({ BONA_REACH_TEST_PHONES: '' }).reachTestPhones, []);
  assert.deepEqual(cfgOf({ BONA_REACH_TEST_PHONES: '0500000001, +966 50 000 0002' }).reachTestPhones, ['0500000001', '+966 50 000 0002']);
  assert.equal(redacted(cfgOf({ BONA_REACH_TEST_PHONES: '0500000001,0500000002' })).reachTestPhoneCount, 2, 'the count only, never a phone');
  assert.equal(JSON.stringify(redacted(cfgOf({ BONA_REACH_TEST_PHONES: '0500000001' }))).includes('0500000001'), false);
  for (const bad of ['', 'lots', '0', '-5', '1.5', '1e3', '0x10', ' ']) {
    assert.equal(cfgOf({ BONA_DANA_TURNS_MONTH_ALERT: bad }).danaTurnsMonthAlert, 1500, JSON.stringify(bad));
  }
});

test('BONA_WA_PERSONAL_INSTANCES defaults to abdulaziz-personal, which stays in the list whatever the env names', () => {
  assert.deepEqual(cfgOf({}).waPersonalInstances, ['abdulaziz-personal']);
  assert.deepEqual(cfgOf({ BONA_WA_PERSONAL_INSTANCES: '' }).waPersonalInstances, ['abdulaziz-personal']);
  assert.deepEqual(cfgOf({ BONA_WA_PERSONAL_INSTANCES: 'abdulaziz-personal' }).waPersonalInstances, ['abdulaziz-personal']);
  assert.deepEqual(cfgOf({ BONA_WA_PERSONAL_INSTANCES: ' other-one , second_2 ' }).waPersonalInstances, ['abdulaziz-personal', 'other-one', 'second_2']);
  assert.deepEqual(cfgOf({ BONA_WA_PERSONAL_INSTANCES: 'ok,bad name,also/bad,,' }).waPersonalInstances, ['abdulaziz-personal', 'ok'], 'a name that is not an instance name is dropped');
});

test('the calendar and Kuma keys come from the env only; redacted() says only whether they are set', () => {
  const empty = cfgOf({});
  assert.equal(empty.gcalSaFile, '');
  assert.equal(empty.gcalCalendarId, '');
  assert.deepEqual(empty.gcalExtraBusyIds, []);
  assert.equal(empty.kumaWaLinkPush, '');
  const env = {
    BONA_GCAL_SA_FILE: ' /home/tester/.secrets/sa.json ',
    BONA_GCAL_CALENDAR_ID: 'owner-calendar@example.com',
    BONA_GCAL_EXTRA_BUSY_IDS: 'family@example.com, ,other@example.com',
    BONA_KUMA_WA_LINK_PUSH: 'https://kuma.example.com/api/push/SECRETPUSH',
  };
  const cfg = cfgOf(env);
  assert.equal(cfg.gcalSaFile, '/home/tester/.secrets/sa.json');
  assert.equal(cfg.gcalCalendarId, 'owner-calendar@example.com');
  assert.deepEqual(cfg.gcalExtraBusyIds, ['family@example.com', 'other@example.com']);
  assert.equal(cfg.kumaWaLinkPush, 'https://kuma.example.com/api/push/SECRETPUSH');
  const r = redacted(cfg);
  assert.equal(r.hasGcalSaFile, true);
  assert.equal(r.hasGcalCalendarId, true);
  assert.equal(r.gcalExtraBusyCount, 2);
  assert.equal(r.hasKumaWaLinkPush, true);
  const printed = JSON.stringify(r);
  for (const v of ['sa.json', 'owner-calendar', 'family@', 'other@', 'SECRETPUSH', 'kuma.example']) assert.doesNotMatch(printed, new RegExp(v), v);
  const off = redacted(empty);
  assert.equal(off.hasGcalSaFile, false);
  assert.equal(off.hasGcalCalendarId, false);
  assert.equal(off.gcalExtraBusyCount, 0);
  assert.equal(off.hasKumaWaLinkPush, false);
});

test('the brain knobs default to gpt-5.6-sol / gpt-6.1-terra / gpt-6.1-terra / answer / 40 / 20 / 300', () => {
  const cfg = cfgOf({});
  assert.equal(cfg.brainModel, 'gpt-5.6-sol');
  assert.equal(cfg.brainBackupModel, 'gpt-6.1-terra');
  assert.equal(cfg.brainClassifyModel, 'gpt-6.1-terra');
  assert.equal(cfg.brainBackupMode, 'answer');
  assert.equal(cfg.brainMonthAlertUsd, 40);
  assert.equal(cfg.brainDayStopUsd, 20);
  assert.equal(cfg.brainMonthStopUsd, 300);
});

test('the brain knobs follow the env (bona-vps.env), so T26 can swap the models and T18.0 can set the $50 month stop', () => {
  const cfg = cfgOf({
    BONA_BRAIN_MODEL: 'gpt-6.1-terra', BONA_BRAIN_BACKUP_MODEL: 'gpt-5.6-sol', BONA_BRAIN_CLASSIFY_MODEL: 'gpt-5.6-sol',
    BONA_BRAIN_BACKUP_MODE: 'handover', BONA_BRAIN_MONTH_ALERT_USD: '32.5', BONA_BRAIN_DAY_STOP_USD: '10', BONA_BRAIN_MONTH_STOP_USD: '50',
  });
  assert.equal(cfg.brainModel, 'gpt-6.1-terra');
  assert.equal(cfg.brainBackupModel, 'gpt-5.6-sol');
  assert.equal(cfg.brainClassifyModel, 'gpt-5.6-sol');
  assert.equal(cfg.brainBackupMode, 'handover');
  assert.equal(cfg.brainMonthAlertUsd, 32.5);
  assert.equal(cfg.brainDayStopUsd, 10);
  assert.equal(cfg.brainMonthStopUsd, 50);
  assert.equal(cfgOf({ BONA_BRAIN_BACKUP_MODE: ' Answer ' }).brainBackupMode, 'answer', 'case and blanks do not matter');
});

test('a brain $ knob that is not a plain positive number falls back to its default', () => {
  for (const bad of ['', ' ', 'twenty', '20usd', '$20', '-5', '0', '1e3', '0x10', 'NaN', 'Infinity', '20,5']) {
    const cfg = cfgOf({ BONA_BRAIN_MONTH_ALERT_USD: bad, BONA_BRAIN_DAY_STOP_USD: bad, BONA_BRAIN_MONTH_STOP_USD: bad });
    assert.equal(cfg.brainMonthAlertUsd, 40, `alert ${JSON.stringify(bad)}`);
    assert.equal(cfg.brainDayStopUsd, 20, `day ${JSON.stringify(bad)}`);
    assert.equal(cfg.brainMonthStopUsd, 300, `month ${JSON.stringify(bad)}`);
  }
});

test('a brain model name that is not a plain model id falls back to its default; an unknown backup mode fails safe to handover', () => {
  for (const bad of ['', ' ', 'gpt 5', 'gpt-5.6-sol;rm', '../x', 'x'.repeat(65)]) {
    const cfg = cfgOf({ BONA_BRAIN_MODEL: bad, BONA_BRAIN_BACKUP_MODEL: bad, BONA_BRAIN_CLASSIFY_MODEL: bad });
    assert.equal(cfg.brainModel, 'gpt-5.6-sol', JSON.stringify(bad));
    assert.equal(cfg.brainBackupModel, 'gpt-6.1-terra', JSON.stringify(bad));
    assert.equal(cfg.brainClassifyModel, 'gpt-6.1-terra', JSON.stringify(bad));
  }
  assert.equal(cfgOf({ BONA_BRAIN_BACKUP_MODE: '' }).brainBackupMode, 'answer', 'blank is unset: the default');
  for (const bad of ['handvoer', 'yes', '1', 'answer please']) {
    assert.equal(cfgOf({ BONA_BRAIN_BACKUP_MODE: bad }).brainBackupMode, 'handover', `${bad}: the backup never answers on a typo`);
  }
});

test('no config key reads OPENAI_API_KEY, ANTHROPIC_API_KEY or BONA_OPENAI_API_KEY, and cfg.env does not carry them either', () => {
  const env = {
    OPENAI_API_KEY: 'sk-generic-openai-VALUE1',
    ANTHROPIC_API_KEY: 'sk-ant-generic-VALUE2',
    BONA_OPENAI_API_KEY: 'sk-bona-brain-VALUE3',
    BONA_ANTHROPIC_API_KEY: 'sk-ant-bona-VALUE4',
    OPENAI_ORG_ID: 'org-VALUE5',
    EVOLUTION_API_URL: 'https://evo.example.com',
  };
  const cfg = cfgOf(env);
  const all = JSON.stringify(cfg);
  for (const v of ['VALUE1', 'VALUE2', 'VALUE3', 'VALUE4', 'VALUE5']) assert.doesNotMatch(all, new RegExp(v), v);
  for (const k of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'BONA_OPENAI_API_KEY', 'BONA_ANTHROPIC_API_KEY', 'OPENAI_ORG_ID']) {
    assert.equal(Object.hasOwn(cfg.env, k), false, `cfg.env.${k}`);
  }
  assert.equal(cfg.env.EVOLUTION_API_URL, 'https://evo.example.com', 'every other key still reaches the modules that read cfg.env');
  assert.ok(Object.hasOwn(env, 'OPENAI_API_KEY'), 'the env object handed in is not mutated');
  assert.doesNotMatch(JSON.stringify(redacted(cfg)), /VALUE\d/);
});

test('redacted() prints the brain knobs and the warm-up anchor, which are not secrets', () => {
  const r = redacted(cfgOf({ BONA_WA_LINKED_AT: '2026-11-26T05:25:00+03:00' }));
  assert.equal(r.brainModel, 'gpt-5.6-sol');
  assert.equal(r.brainBackupModel, 'gpt-6.1-terra');
  assert.equal(r.brainClassifyModel, 'gpt-6.1-terra');
  assert.equal(r.brainBackupMode, 'answer');
  assert.equal(r.brainMonthAlertUsd, 40);
  assert.equal(r.brainDayStopUsd, 20);
  assert.equal(r.brainMonthStopUsd, 300);
  assert.equal(r.waLinkedAt, Date.UTC(2026, 10, 26, 2, 25));
  assert.equal(r.danaTurnsMonthAlert, 1500);
  assert.deepEqual(r.waPersonalInstances, ['abdulaziz-personal']);
});

/* ---------------- T28: the website chat's switch (PR-W lands inert) ---------------- */

test('BONA_WEB_CHAT_BRAIN (T28): only an exact "1" puts the website chat on the brain; unset or anything else is off', () => {
  assert.equal(cfgOf({}).webChatBrain, false, 'unset: today\'s Retell path, byte for byte');
  assert.equal(cfgOf({ BONA_WEB_CHAT_BRAIN: '1' }).webChatBrain, true);
  for (const v of ['', '0', 'true', 'TRUE', 'yes', 'on', ' 1', '1 ', '01', '2', 'one']) {
    assert.equal(cfgOf({ BONA_WEB_CHAT_BRAIN: v }).webChatBrain, false, JSON.stringify(v));
  }
  assert.equal(redacted(cfgOf({ BONA_WEB_CHAT_BRAIN: '1' })).webChatBrain, true, 'redacted() says whether it is on (not a secret)');
  assert.equal(redacted(cfgOf({})).webChatBrain, false);
});

/* ---------------- The daily prune of old events (audit bona.u09.ops.1): off by default ---------------- */

test('BONA_EVENTS_PRUNE: only an exact "1" lets the upkeep delete old rows; unset or anything else only counts them', () => {
  assert.equal(cfgOf({}).eventsPrune, false, 'unset: nothing is deleted');
  assert.equal(cfgOf({ BONA_EVENTS_PRUNE: '1' }).eventsPrune, true);
  for (const v of ['', '0', 'true', 'TRUE', 'yes', 'on', ' 1', '1 ', '01', '2']) {
    assert.equal(cfgOf({ BONA_EVENTS_PRUNE: v }).eventsPrune, false, JSON.stringify(v));
  }
  assert.equal(redacted(cfgOf({ BONA_EVENTS_PRUNE: '1' })).eventsPrune, true, 'the start-up line says whether it is on');
  assert.equal(redacted(cfgOf({})).eventsPrune, false);
});

test('siteNumbers() (T28 r1, r2): Bona\'s own numbers from site.json (phone, WhatsApp, the licensed advertiser\'s phone) as E.164 digits; the literal only when the file says none', () => {
  assert.deepEqual(siteNumbers(), ['966576267694', '966593296933'], 'the repo\'s own site.json: Bona\'s number and the licensed advertiser\'s (T28 r2)');
  const { file, cleanup } = siteFile({ phone: { e164: '+966 12 000 0001' }, whatsapp: { e164: '+966500000002', wa: '966500000002' } });
  assert.deepEqual(siteNumbers(file), ['966120000001', '966500000002']);
  cleanup();
  // T28 r2 (Claude note): the licensed advertiser's number (site.json advertiser.phone, on social posts) is Bona's too.
  const adv = siteFile({ phone: { e164: '+966120000001' }, whatsapp: { e164: '+966120000001' }, advertiser: { phone: '+966 50 000 0003' } });
  assert.deepEqual(siteNumbers(adv.file), ['966120000001', '966500000003']);
  adv.cleanup();
  const empty = siteFile({ url: 'https://example.test/' });
  assert.deepEqual(siteNumbers(empty.file), ['966576267694']);
  empty.cleanup();
  assert.deepEqual(siteNumbers('/nonexistent/site.json'), ['966576267694']);
});

/* ---------------- Website voice call (12 Dec 2026): off by default ---------------- */

test('website voice call: off by default, only an exact 1 is on; limits default to the owner\'s choices', () => {
  const off = loadConfig({ env: {}, ids: {} });
  assert.equal(off.webCall, false);
  assert.equal(off.webCallMinPerDay, 120);
  assert.equal(off.webCallMaxS, 300);
  assert.equal(off.webCallMaxLive, 3);
  assert.equal(off.webCallModel, 'gpt-realtime-2.1');
  assert.equal(off.webCallVoice, 'marin');
  assert.equal(off.webCallEffort, 'none');
  for (const v of ['', '0', 'true', 'TRUE', 'yes', 'on', ' 1', '1 ', '01']) {
    assert.equal(loadConfig({ env: { BONA_WEB_CALL: v }, ids: {} }).webCall, false, JSON.stringify(v));
  }
  const on = loadConfig({ env: { BONA_WEB_CALL: '1', BONA_WEB_CALL_MIN_PER_DAY: '30', BONA_WEB_CALL_MAX_S: '180', BONA_WEB_CALL_MAX_LIVE: '2' }, ids: {} });
  assert.deepEqual([on.webCall, on.webCallMinPerDay, on.webCallMaxS, on.webCallMaxLive], [true, 30, 180, 2]);
  // A bad number falls back to the default, never to 0 or NaN (0 minutes would look like "used up" for ever).
  for (const v of ['x', '0', '-5', '1.5', '']) {
    assert.equal(loadConfig({ env: { BONA_WEB_CALL_MIN_PER_DAY: v }, ids: {} }).webCallMinPerDay, 120, JSON.stringify(v));
  }
  const tuned = loadConfig({ env: { BONA_WEB_CALL_MODEL: 'gpt-realtime-3', BONA_WEB_CALL_VOICE: 'cedar', BONA_WEB_CALL_EFFORT: 'low' }, ids: {} });
  assert.deepEqual([tuned.webCallModel, tuned.webCallVoice, tuned.webCallEffort], ['gpt-realtime-3', 'cedar', 'low']);
  assert.equal(loadConfig({ env: { BONA_WEB_CALL_MODEL: 'bad model!' }, ids: {} }).webCallModel, 'gpt-realtime-2.1', 'a garbled id is never sent');
  const r = redacted(on);
  assert.equal(r.webCall, true, 'redacted() says whether it is on (not a secret)');
  assert.deepEqual([r.webCallMinPerDay, r.webCallMaxS, r.webCallMaxLive, r.webCallModel], [30, 180, 2, 'gpt-realtime-2.1']);
});

// The Call button (2026-12-18 design 4.1): BONA_DIAL_KEY signs the dial tickets Bona's desk on the PC checks.
test('BONA_DIAL_KEY: 32+ characters and no other env value = the key; else null, with a reason and never the value', () => {
  const key = 'd'.repeat(32);
  assert.equal(cfgOf({ BONA_DIAL_KEY: key }).dialKey, key);
  assert.equal(cfgOf({ BONA_DIAL_KEY: key }).dialKeyProblem, null);
  assert.equal(cfgOf({}).dialKey, null, 'unset = off');
  assert.equal(cfgOf({}).dialKeyProblem, null, 'unset is the normal off state, no warning');
  assert.equal(cfgOf({ BONA_DIAL_KEY: '' }).dialKey, null);
  assert.equal(cfgOf({ BONA_DIAL_KEY: 'd'.repeat(31) }).dialKey, null);
  assert.equal(cfgOf({ BONA_DIAL_KEY: 'd'.repeat(31) }).dialKeyProblem, 'short');
  for (const other of ['BONA_CALLS_UPLOAD_SECRET', 'BONA_SWITCHES_TOKEN', 'BONA_INQUIRY_READ_SECRET', 'BONA_TOOL_TOKEN', 'BONA_VAPID_PRIVATE']) {
    const cfg = cfgOf({ BONA_DIAL_KEY: key, [other]: key });
    assert.equal(cfg.dialKey, null, `the same value as ${other} is refused`);
    assert.equal(cfg.dialKeyProblem, 'reused', other);
  }
  assert.equal(cfgOf({ BONA_DIAL_KEY: key, BONA_SWITCHES_TOKEN: 'e'.repeat(32) }).dialKey, key, 'a different token is fine');
  const r = redacted(cfgOf({ BONA_DIAL_KEY: key }));
  assert.equal(r.dialKey, true);
  assert.equal(r.dialKeyProblem, null);
  assert.equal(redacted(cfgOf({ BONA_DIAL_KEY: 'd'.repeat(31) })).dialKeyProblem, 'short');
  assert.equal(redacted(cfgOf({})).dialKey, false);
  assert.doesNotMatch(JSON.stringify(redacted(cfgOf({ BONA_DIAL_KEY: key }))), /dddd/);
});

test('BONA_DESK_ORIGIN: Bona\'s phone page; an https origin only, anything else is the default', () => {
  assert.equal(cfgOf({}).deskOrigin, 'https://call.bona-real-estate.com');
  assert.equal(cfgOf({ BONA_DESK_ORIGIN: 'https://desk.example.test' }).deskOrigin, 'https://desk.example.test');
  assert.equal(cfgOf({ BONA_DESK_ORIGIN: 'https://desk.example.test/' }).deskOrigin, 'https://desk.example.test');
  for (const bad of ['http://desk.example.test', 'javascript:alert(1)', 'https://desk.example.test/path', 'https://desk.example.test/?q=1',
    'https://desk.example.test/#x', 'https://user@desk.example.test', 'not a url', '']) {
    assert.equal(cfgOf({ BONA_DESK_ORIGIN: bad }).deskOrigin, 'https://call.bona-real-estate.com', bad);
  }
  assert.equal(redacted(cfgOf({})).deskOrigin, 'https://call.bona-real-estate.com', 'not a secret');
});
